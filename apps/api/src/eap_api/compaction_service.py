"""Rolling incremental context compaction for long chat sessions (V2-05).

Original messages and runs remain intact in PostgreSQL. Only turns strictly
before the recent verbatim window are incrementally folded into a structured
Chinese summary using the session's active model with thinking disabled.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any

import httpx
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from langsmith import tracing_context  # pyright: ignore[reportUnknownVariableType] -- upstream Mapping
from psycopg import AsyncConnection

from eap_api.agent_catalog import (
    enabled_model_version,
    resolve_agent_for_principal,
    select_agent_model,
)
from eap_api.chat_contract import ContextSummaryView
from eap_api.config import Settings
from eap_api.control_db import fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import ModelConfig, resolve_system_default_model_settings
from eap_api.identity import Principal
from eap_api.model_adapter import create_chat_model
from eap_api.model_config import ModelSettings
from eap_api.secret_vault import unseal
from eap_api.store import ChatStore, Identity

logger = logging.getLogger("eap.compaction")

AUTO_KEEP_RECENT_TURNS = 6
MANUAL_KEEP_RECENT_TURNS = 2
AUTO_TRIGGER_TURNS = 8
AUTO_TRIGGER_CHARS = 16_000
MIN_TURNS_TO_COMPACT = 2
MAX_CHUNK_INPUT_CHARS = 36_000
MAX_SUMMARY_CHARS = 3_500
COMPACTION_TIMEOUT_SECONDS = 45.0

COMPACTION_SYSTEM_PROMPT = (
    "你是企业对话上下文压缩助手。请将【已有历史摘要】（若有）与【新增早期对话轮次】合并更新为一份精炼、准确、结构化的中文滚动摘要，"
    "用于帮助主助手在后续长对话中保持记忆，同时避免消耗过多上下文窗口。\n"
    "请严格遵守以下规则：\n"
    "1. 只输出摘要正文，不要输出寒暄、解释或元说明。\n"
    "2. 保留精确的业务事实：数字、金额、比例、日期、文件名、工单/文件 ID、决策结论与用户明确偏好，严禁编造或篡改数据。\n"
    "3. 去掉寒暄、重复推理过程与冗长原始表格全文，仅保留关键汇总与结构线索。\n"
    "4. 固定使用以下简明小节（无内容的小节可省略）：\n"
    "   - **对话目标与背景**\n"
    "   - **已确认的关键事实与数据**\n"
    "   - **已达成结论与决策**\n"
    "   - **待办与未决问题**\n"
    "5. 总长度控制在 1200 字以内。"
)

SummaryGenerator = Callable[[ModelSettings, str, list[dict[str, Any]]], Awaitable[str]]


def _format_turn_block(index: int, turn: dict[str, Any]) -> str:
    user_text = str(turn.get("input") or "").strip()
    assistant_text = str(turn.get("output") or "").strip()
    if len(user_text) > 2_500:
        user_text = user_text[:2_500].rstrip() + "…"
    if len(assistant_text) > 4_000:
        assistant_text = assistant_text[:4_000].rstrip() + "…"
    return f"### 第 {index} 轮\n用户：{user_text}\n助手：{assistant_text}"


def cap_compaction_batch(
    turns: list[dict[str, Any]],
    *,
    max_chars: int = MAX_CHUNK_INPUT_CHARS,
) -> list[dict[str, Any]]:
    """Keep the oldest prefix of turns whose formatted prompt fits within max_chars."""
    batch: list[dict[str, Any]] = []
    used_chars = 0
    for index, turn in enumerate(turns, start=1):
        block = _format_turn_block(index, turn)
        if used_chars + len(block) > max_chars and batch:
            break
        batch.append(turn)
        used_chars += len(block)
    return batch


def format_compaction_prompt(existing_summary: str, turns: list[dict[str, Any]]) -> str:
    """Build bounded incremental prompt for rolling summary generation."""
    parts: list[str] = []
    if existing_summary.strip():
        parts.append(f"【已有历史摘要】\n{existing_summary.strip()}")
    else:
        parts.append("【已有历史摘要】\n（无，这是首次压缩）")

    turn_blocks = [
        _format_turn_block(index, turn)
        for index, turn in enumerate(cap_compaction_batch(turns), start=1)
    ]
    parts.append("【新增早期对话轮次】\n" + "\n\n".join(turn_blocks))
    return "\n\n".join(parts)


def select_turns_to_compact(
    unsummarized_runs: list[dict[str, Any]],
    *,
    force: bool,
    keep_recent_turns: int | None = None,
) -> list[dict[str, Any]]:
    """Return the oldest prefix of unsummarized succeeded runs eligible for compaction."""
    if force:
        keep = max(
            1, keep_recent_turns if keep_recent_turns is not None else MANUAL_KEEP_RECENT_TURNS
        )
        if len(unsummarized_runs) <= keep:
            return []
        return unsummarized_runs[:-keep]

    keep = max(1, keep_recent_turns if keep_recent_turns is not None else AUTO_KEEP_RECENT_TURNS)
    if len(unsummarized_runs) >= AUTO_TRIGGER_TURNS and len(unsummarized_runs) > keep:
        candidates = unsummarized_runs[:-keep]
        return candidates if len(candidates) >= MIN_TURNS_TO_COMPACT else []

    total_chars = sum(
        len(str(row.get("input") or "")) + len(str(row.get("output") or ""))
        for row in unsummarized_runs
    )
    if total_chars >= AUTO_TRIGGER_CHARS and len(unsummarized_runs) >= MIN_TURNS_TO_COMPACT + 2:
        char_keep = min(keep, 4, len(unsummarized_runs) - MIN_TURNS_TO_COMPACT)
        candidates = unsummarized_runs[:-char_keep]
        return candidates if len(candidates) >= MIN_TURNS_TO_COMPACT else []
    return []


def summary_view(row: dict[str, Any] | None) -> ContextSummaryView | None:
    if row is None or not str(row.get("summary") or "").strip():
        return None
    return ContextSummaryView(
        summary=str(row["summary"]),
        summarized_until_run_id=str(row["summarized_until_run_id"])
        if row.get("summarized_until_run_id")
        else None,
        summarized_turns=int(row.get("summarized_turns", 0)),
        source_chars=int(row.get("source_chars", 0)),
        model_name=str(row.get("model_name", "")),
        updated_at=row["updated_at"],
    )


def format_summary_for_system_prompt(row: dict[str, Any] | None) -> str:
    if row is None:
        return ""
    text = str(row.get("summary") or "").strip()
    if not text:
        return ""
    turns = int(row.get("summarized_turns", 0))
    header = (
        f"\n【早期对话压缩摘要（已提炼前 {turns} 轮历史对话，最近轮次见下方对话原文；"
        "原始消息均完整保留，请结合摘要与最近原文作答）】：\n"
    )
    return header + text


async def default_generate_summary(
    model_settings: ModelSettings,
    existing_summary: str,
    turns: list[dict[str, Any]],
) -> str:
    # Always disable thinking and use low temperature for fast, concise rolling summaries.
    compact_model_settings = model_settings.model_copy(
        update={
            "thinking": False,
            "temperature": 0.1
            if model_settings.temperature is None
            else min(0.2, model_settings.temperature),
            "timeout_seconds": min(model_settings.timeout_seconds, COMPACTION_TIMEOUT_SECONDS),
        }
    )
    prompt = format_compaction_prompt(existing_summary, turns)
    with (
        tracing_context(enabled=False),
        httpx.Client(follow_redirects=False, trust_env=False) as sync_client,
    ):
        async with httpx.AsyncClient(follow_redirects=False, trust_env=False) as async_client:
            model = create_chat_model(
                compact_model_settings,
                max_output_tokens=1500,
                http_client=sync_client,
                http_async_client=async_client,
            )
            async with asyncio.timeout(COMPACTION_TIMEOUT_SECONDS):
                response = await model.ainvoke(
                    [
                        SystemMessage(content=COMPACTION_SYSTEM_PROMPT),
                        HumanMessage(content=prompt),
                    ]
                )
    if not isinstance(response, AIMessage):
        raise TypeError("Compaction model returned an unexpected message type")
    text = response.text.strip()
    if not text:
        raise ValueError("Compaction model returned an empty summary")
    return text[:MAX_SUMMARY_CHARS].strip()


class ContextCompactionService:
    def __init__(
        self,
        store: ChatStore,
        settings: Settings,
        *,
        generator: SummaryGenerator | None = None,
    ) -> None:
        self.store = store
        self.settings = settings
        self.generator: SummaryGenerator = generator or default_generate_summary
        self._locks: dict[str, asyncio.Lock] = {}

    def _lock_for(self, session_id: str) -> asyncio.Lock:
        lock = self._locks.get(session_id)
        if lock is None:
            lock = asyncio.Lock()
            self._locks[session_id] = lock
        return lock

    async def get(self, session_id: str, identity: Identity) -> dict[str, Any] | None:
        async with self.store.pool.connection() as conn:
            return await fetch_one(
                conn,
                "SELECT * FROM session_context_summaries "
                "WHERE session_id=%s AND tenant_id=%s AND user_id=%s",
                (session_id, identity.tenant_id, identity.user_id),
            )

    async def get_view(self, session_id: str, identity: Identity) -> ContextSummaryView | None:
        return summary_view(await self.get(session_id, identity))

    async def invalidate(
        self,
        conn: AsyncConnection[dict[str, Any]],
        session_id: str,
        *,
        from_created_at: datetime | None = None,
    ) -> None:
        """Reset stored summary when earlier turns change (reserved hook for V2-07 edit/reload)."""
        if from_created_at is None:
            await conn.execute(
                "DELETE FROM session_context_summaries WHERE session_id=%s", (session_id,)
            )
            return
        await conn.execute(
            "DELETE FROM session_context_summaries "
            "WHERE session_id=%s AND (summarized_until_created_at IS NULL OR summarized_until_created_at>=%s)",
            (session_id, from_created_at),
        )

    async def _resolve_session_model(self, session_id: str, principal: Principal) -> ModelSettings:
        async with self.store.pool.connection() as conn:
            system_default = await resolve_system_default_model_settings(conn, self.settings, "llm")
            if system_default is not None:
                return system_default
            latest_run = await fetch_one(
                conn,
                "SELECT snapshot FROM chat_runs "
                "WHERE session_id=%s AND status='succeeded' AND superseded_at IS NULL "
                "ORDER BY created_at DESC LIMIT 1",
                (session_id,),
            )
            if (
                latest_run is not None
                and latest_run["snapshot"].get("model_id")
                and latest_run["snapshot"].get("model_version")
            ):
                try:
                    row = await enabled_model_version(
                        conn,
                        str(latest_run["snapshot"]["model_id"]),
                        int(latest_run["snapshot"]["model_version"]),
                    )
                    return ModelConfig.model_validate(row["config"]).runtime_settings(
                        unseal(self.settings, row["encrypted_key"]), self.settings
                    )
                except ControlError:
                    pass
            session = await fetch_one(
                conn,
                "SELECT agent_id FROM chat_sessions WHERE id=%s AND tenant_id=%s AND user_id=%s",
                (session_id, principal.identity.tenant_id, principal.identity.user_id),
            )
            if session is None:
                raise ControlError(404, "session_not_found", "会话不存在或无权访问。")
            agent = await resolve_agent_for_principal(conn, session.get("agent_id"), principal)
            row = await select_agent_model(conn, agent)
            return ModelConfig.model_validate(row["config"]).runtime_settings(
                unseal(self.settings, row["encrypted_key"]), self.settings
            )

    async def compact_session(
        self,
        session_id: str,
        identity: Identity,
        model_settings: ModelSettings,
        *,
        force: bool = False,
        keep_recent_turns: int | None = None,
    ) -> ContextSummaryView | None:
        lock = self._lock_for(session_id)
        if not force and lock.locked():
            return None
        async with lock:
            async with self.store.pool.connection() as conn:
                existing = await fetch_one(
                    conn,
                    "SELECT * FROM session_context_summaries "
                    "WHERE session_id=%s AND tenant_id=%s AND user_id=%s",
                    (session_id, identity.tenant_id, identity.user_id),
                )
                cursor_at = existing["summarized_until_created_at"] if existing else None
                cursor_run_id = (
                    str(existing["summarized_until_run_id"])
                    if existing and existing.get("summarized_until_run_id")
                    else None
                )
                if cursor_at is not None and cursor_run_id is not None:
                    unsummarized = await fetch_all(
                        conn,
                        "SELECT id, input, output, created_at FROM chat_runs "
                        "WHERE session_id=%s AND status='succeeded' AND superseded_at IS NULL "
                        "AND (created_at, id)>(%s, %s) "
                        "ORDER BY created_at ASC, id ASC",
                        (session_id, cursor_at, cursor_run_id),
                    )
                elif cursor_at is not None:
                    unsummarized = await fetch_all(
                        conn,
                        "SELECT id, input, output, created_at FROM chat_runs "
                        "WHERE session_id=%s AND status='succeeded' AND superseded_at IS NULL "
                        "AND created_at>%s "
                        "ORDER BY created_at ASC, id ASC",
                        (session_id, cursor_at),
                    )
                else:
                    unsummarized = await fetch_all(
                        conn,
                        "SELECT id, input, output, created_at FROM chat_runs "
                        "WHERE session_id=%s AND status='succeeded' AND superseded_at IS NULL "
                        "ORDER BY created_at ASC, id ASC",
                        (session_id,),
                    )

            to_compact = cap_compaction_batch(
                select_turns_to_compact(
                    unsummarized,
                    force=force,
                    keep_recent_turns=keep_recent_turns,
                )
            )
            if not to_compact:
                if force:
                    raise ControlError(
                        409,
                        "compaction_not_needed",
                        "当前对话轮次较少或已是最新压缩状态，暂无需压缩。",
                    )
                return None

            existing_text = str(existing["summary"]) if existing else ""
            existing_turns = int(existing["summarized_turns"]) if existing else 0
            existing_chars = int(existing["source_chars"]) if existing else 0
            added_chars = sum(
                len(str(row.get("input") or "")) + len(str(row.get("output") or ""))
                for row in to_compact
            )
            new_summary = await self.generator(model_settings, existing_text, to_compact)
            last_row = to_compact[-1]
            new_turns = existing_turns + len(to_compact)
            new_chars = existing_chars + added_chars

            async with self.store.pool.connection() as conn, conn.transaction():
                session_exists = await fetch_one(
                    conn,
                    "SELECT 1 FROM chat_sessions WHERE id=%s FOR SHARE",
                    (session_id,),
                )
                if session_exists is None:
                    return None
                # Re-check cursor under transaction lock so concurrent invalidation/compaction never regresses.
                current = await fetch_one(
                    conn,
                    "SELECT summarized_until_created_at FROM session_context_summaries "
                    "WHERE session_id=%s FOR UPDATE",
                    (session_id,),
                )
                current_cursor = current["summarized_until_created_at"] if current else None
                if current_cursor != cursor_at:
                    return summary_view(
                        await fetch_one(
                            conn,
                            "SELECT * FROM session_context_summaries WHERE session_id=%s",
                            (session_id,),
                        )
                    )
                cur = await conn.execute(
                    """
                    INSERT INTO session_context_summaries(
                        session_id, tenant_id, user_id, summary,
                        summarized_until_run_id, summarized_until_created_at,
                        summarized_turns, source_chars, model_name, updated_at
                    )
                    VALUES(%s, %s, %s, %s, %s, %s, %s, %s, %s, now())
                    ON CONFLICT (session_id) DO UPDATE SET
                        summary = EXCLUDED.summary,
                        summarized_until_run_id = EXCLUDED.summarized_until_run_id,
                        summarized_until_created_at = EXCLUDED.summarized_until_created_at,
                        summarized_turns = EXCLUDED.summarized_turns,
                        source_chars = EXCLUDED.source_chars,
                        model_name = EXCLUDED.model_name,
                        updated_at = now()
                    RETURNING *
                    """,
                    (
                        session_id,
                        identity.tenant_id,
                        identity.user_id,
                        new_summary,
                        str(last_row["id"]),
                        last_row["created_at"],
                        new_turns,
                        new_chars,
                        model_settings.name,
                    ),
                )
                saved = await cur.fetchone()
            return summary_view(saved)

    async def compact_for_principal(
        self, session_id: str, principal: Principal
    ) -> ContextSummaryView:
        async with self.store.pool.connection() as conn:
            active = await fetch_one(
                conn,
                "SELECT 1 FROM chat_runs WHERE session_id=%s "
                "AND status IN ('queued','running','waiting_input','cancelling') LIMIT 1",
                (session_id,),
            )
        if active is not None:
            raise ControlError(409, "session_busy", "当前会话正在生成回答，请稍后再压缩上下文。")
        model = await self._resolve_session_model(session_id, principal)
        try:
            view = await self.compact_session(
                session_id,
                principal.identity,
                model,
                force=True,
                keep_recent_turns=MANUAL_KEEP_RECENT_TURNS,
            )
        except ControlError:
            raise
        except Exception:  # noqa: BLE001 -- do not leak upstream model internals.
            logger.warning('{"event":"compaction.manual_failed"}')
            raise ControlError(
                502, "compaction_failed", "上下文摘要生成失败，请稍后重试。"
            ) from None
        if view is None:
            raise ControlError(
                409,
                "compaction_not_needed",
                "当前对话轮次较少或已是最新压缩状态，暂无需压缩。",
            )
        return view
