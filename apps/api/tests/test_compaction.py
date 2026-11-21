"""Unit and route tests for V2-05 rolling context compaction."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage

from eap_api.chat_contract import ContextSummaryView
from eap_api.compaction_service import (
    AUTO_TRIGGER_CHARS,
    ContextCompactionService,
    cap_compaction_batch,
    default_generate_summary,
    format_compaction_prompt,
    format_summary_for_system_prompt,
    select_turns_to_compact,
)
from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.identity import Principal
from eap_api.identity_auth import get_principal
from eap_api.main import create_app
from eap_api.model_config import ModelSettings
from eap_api.session_routes import get_store
from eap_api.store import Identity


def _turn(index: int, *, chars: int = 20) -> dict[str, Any]:
    base = datetime(2026, 11, 21, 8, 0, tzinfo=UTC) + timedelta(minutes=index)
    body = f"T{index}-" + ("数据" * max(1, chars // 4))
    return {
        "id": f"run-{index:02d}",
        "input": f"用户问题 {body}",
        "output": f"助手回答 {body}",
        "created_at": base,
    }


def _model_settings(*, thinking: bool = True) -> ModelSettings:
    return ModelSettings(
        base_url="https://api.deepseek.com/v1",  # type: ignore[arg-type]
        name="deepseek-reasoner",
        api_key="sk-test",  # type: ignore[arg-type]
        thinking=thinking,
        temperature=0.8,
    )


def test_select_turns_to_compact_thresholds_and_manual() -> None:
    short = [_turn(i) for i in range(1, 8)]
    assert select_turns_to_compact(short, force=False) == []

    eight = [_turn(i) for i in range(1, 9)]
    auto_by_turns = select_turns_to_compact(eight, force=False)
    assert [row["id"] for row in auto_by_turns] == ["run-01", "run-02"]

    bulky = [_turn(i, chars=AUTO_TRIGGER_CHARS // 4) for i in range(1, 6)]
    auto_by_chars = select_turns_to_compact(bulky, force=False)
    assert [row["id"] for row in auto_by_chars] == ["run-01", "run-02"]

    four = [_turn(i) for i in range(1, 5)]
    manual = select_turns_to_compact(four, force=True)
    assert [row["id"] for row in manual] == ["run-01", "run-02"]
    assert select_turns_to_compact(four[:2], force=True) == []


def test_cap_compaction_batch_and_prompt_merge() -> None:
    turns = [_turn(i, chars=3000) for i in range(1, 15)]
    batch = cap_compaction_batch(turns, max_chars=8_000)
    assert 1 <= len(batch) < len(turns)
    prompt = format_compaction_prompt("**已确认事实**\n- 代号：星海-778", batch)
    assert "【已有历史摘要】" in prompt
    assert "星海-778" in prompt
    assert "【新增早期对话轮次】" in prompt
    assert f"### 第 {len(batch)} 轮" in prompt


def test_default_generate_summary_disables_thinking_and_tracing() -> None:
    captured: dict[str, Any] = {}

    class FakeModel:
        async def ainvoke(self, messages: list[Any]) -> AIMessage:
            captured["messages"] = messages
            return AIMessage(content="**对话目标与背景**\n- 测试压缩摘要")

    def fake_create_chat_model(settings: ModelSettings, **kwargs: Any) -> FakeModel:
        captured["settings"] = settings
        captured["kwargs"] = kwargs
        return FakeModel()

    async def check() -> None:
        with patch(
            "eap_api.compaction_service.create_chat_model", side_effect=fake_create_chat_model
        ):
            summary = await default_generate_summary(_model_settings(thinking=True), "", [_turn(1)])
        assert "测试压缩摘要" in summary
        assert captured["settings"].thinking is False
        assert captured["settings"].temperature <= 0.2
        assert captured["kwargs"]["max_output_tokens"] == 1500

    asyncio.run(check())


class _FakeCursor:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self._rows = rows

    async def fetchone(self) -> dict[str, Any] | None:
        return self._rows[0] if self._rows else None

    async def fetchall(self) -> list[dict[str, Any]]:
        return list(self._rows)


def _empty_runs() -> list[dict[str, Any]]:
    return []


@dataclass
class _FakeMemoryDB:
    session_id: str = "sess-1"
    runs: list[dict[str, Any]] = field(default_factory=_empty_runs)
    summary_row: dict[str, Any] | None = None
    session_exists: bool = True

    async def execute(self, sql: str, params: tuple[Any, ...] = ()) -> _FakeCursor:
        normalized = " ".join(sql.split())
        if normalized.startswith("SELECT * FROM session_context_summaries"):
            return _FakeCursor([self.summary_row] if self.summary_row is not None else [])
        if normalized.startswith(
            "SELECT summarized_until_created_at FROM session_context_summaries"
        ):
            if self.summary_row is None:
                return _FakeCursor([])
            return _FakeCursor(
                [{"summarized_until_created_at": self.summary_row["summarized_until_created_at"]}]
            )
        if normalized.startswith("SELECT 1 FROM chat_sessions"):
            return _FakeCursor([{"?column?": 1}] if self.session_exists else [])
        if normalized.startswith("SELECT id, input, output, created_at FROM chat_runs"):
            if "(created_at, id)>(%s, %s)" in normalized:
                cursor_at, cursor_id = params[1], params[2]
                rows = [r for r in self.runs if (r["created_at"], r["id"]) > (cursor_at, cursor_id)]
            elif "created_at>%s" in normalized:
                cursor_at = params[1]
                rows = [r for r in self.runs if r["created_at"] > cursor_at]
            else:
                rows = list(self.runs)
            return _FakeCursor(rows)
        if normalized.startswith("INSERT INTO session_context_summaries"):
            (
                session_id,
                tenant_id,
                user_id,
                summary,
                until_run_id,
                until_created_at,
                summarized_turns,
                source_chars,
                model_name,
            ) = params
            self.summary_row = {
                "session_id": session_id,
                "tenant_id": tenant_id,
                "user_id": user_id,
                "summary": summary,
                "summarized_until_run_id": until_run_id,
                "summarized_until_created_at": until_created_at,
                "summarized_turns": summarized_turns,
                "source_chars": source_chars,
                "model_name": model_name,
                "updated_at": datetime(2026, 11, 21, 9, 0, tzinfo=UTC),
            }
            return _FakeCursor([self.summary_row])
        if normalized.startswith("DELETE FROM session_context_summaries"):
            if "summarized_until_created_at>=%s" in normalized:
                threshold = params[1]
                if self.summary_row is not None and (
                    self.summary_row["summarized_until_created_at"] is None
                    or self.summary_row["summarized_until_created_at"] >= threshold
                ):
                    self.summary_row = None
            else:
                self.summary_row = None
            return _FakeCursor([])
        raise AssertionError(f"Unexpected SQL: {normalized}")

    @asynccontextmanager
    async def transaction(self) -> AsyncGenerator[_FakeMemoryDB, None]:
        yield self


class _FakePool:
    def __init__(self, db: _FakeMemoryDB) -> None:
        self.db = db

    @asynccontextmanager
    async def connection(self) -> AsyncGenerator[_FakeMemoryDB, None]:
        yield self.db


class _FakeChatStore:
    def __init__(self, db: _FakeMemoryDB) -> None:
        self.pool = _FakePool(db)


def test_incremental_compaction_cursor_and_invalidate() -> None:
    db = _FakeMemoryDB(runs=[_turn(i) for i in range(1, 5)])
    calls: list[tuple[str, list[str]]] = []

    async def fake_generator(
        _model: ModelSettings, existing_summary: str, turns: list[dict[str, Any]]
    ) -> str:
        ids = [str(item["id"]) for item in turns]
        calls.append((existing_summary, ids))
        return f"{existing_summary + ' | ' if existing_summary else ''}汇总({','.join(ids)})"

    service = ContextCompactionService(
        _FakeChatStore(db),  # type: ignore[arg-type]
        Settings(),
        generator=fake_generator,
    )
    identity = Identity()
    model = _model_settings()

    async def check() -> None:
        first = await service.compact_session("sess-1", identity, model, force=True)
        assert first is not None
        assert first.summarized_until_run_id == "run-02"
        assert first.summarized_turns == 2
        assert first.summary == "汇总(run-01,run-02)"
        assert calls == [("", ["run-01", "run-02"])]

        # Re-running manual compact immediately with no new eligible turns returns 409.
        with pytest.raises(ControlError) as exc:
            await service.compact_session("sess-1", identity, model, force=True)
        assert exc.value.status == 409
        assert exc.value.code == "compaction_not_needed"

        # Add 2 more turns -> incremental compaction folds ONLY run-03 and run-04.
        db.runs.extend([_turn(5), _turn(6)])
        second = await service.compact_session("sess-1", identity, model, force=True)
        assert second is not None
        assert second.summarized_until_run_id == "run-04"
        assert second.summarized_turns == 4
        assert second.summary == "汇总(run-01,run-02) | 汇总(run-03,run-04)"
        assert calls[-1] == ("汇总(run-01,run-02)", ["run-03", "run-04"])

        # Prompt injection helper formats cleanly.
        prompt_block = format_summary_for_system_prompt(db.summary_row)
        assert "已提炼前 4 轮历史对话" in prompt_block
        assert "汇总(run-03,run-04)" in prompt_block

        # Reserved V2-07 invalidation hook: later timestamp preserves summary; earlier timestamp clears it.
        await service.invalidate(db, "sess-1", from_created_at=db.runs[4]["created_at"])  # type: ignore[arg-type]
        assert db.summary_row is not None
        await service.invalidate(db, "sess-1", from_created_at=db.runs[2]["created_at"])  # type: ignore[arg-type]
        assert db.summary_row is None

    asyncio.run(check())


def test_session_detail_and_manual_compact_routes() -> None:
    app = create_app()
    view = ContextSummaryView(
        summary="**已确认的关键事实与数据**\n- 项目代号：星海-778\n- 预算：385万",
        summarized_until_run_id="run-02",
        summarized_turns=2,
        source_chars=420,
        model_name="deepseek-chat",
        updated_at=datetime(2026, 11, 21, 9, 30, tzinfo=UTC),
    )

    class _FakeRouteStore:
        async def session(self, session_id: str, identity: Identity) -> dict[str, Any]:
            return {
                "id": session_id,
                "title": "长对话测试",
                "status": "regular",
                "archived_at": None,
                "tenant_id": identity.tenant_id,
                "user_id": identity.user_id,
                "thread_id": "thread-1",
                "agent_id": None,
                "created_at": "2026-11-21T08:00:00Z",
                "updated_at": "2026-11-21T09:30:00Z",
            }

        async def messages(self, _session_id: str, _identity: Identity) -> list[dict[str, Any]]:
            return []

    class _FakeCompaction:
        def __init__(self) -> None:
            self.get_view = AsyncMock(return_value=view)
            self.compact_for_principal = AsyncMock(return_value=view)

    fake_compaction = _FakeCompaction()
    principal = Principal(
        identity=Identity(),
        username="dylan",
        display_name="Dylan",
        role_ids=frozenset(),
    )
    app.dependency_overrides[get_store] = lambda: _FakeRouteStore()
    app.dependency_overrides[get_principal] = lambda: principal

    with TestClient(app) as client:
        app.state.compaction = fake_compaction
        detail = client.get("/api/v1/sessions/sess-1")
        assert detail.status_code == 200
        body = detail.json()
        assert body["context_summary"]["summarized_until_run_id"] == "run-02"
        assert body["context_summary"]["summarized_turns"] == 2
        assert "星海-778" in body["context_summary"]["summary"]

        compacted = client.post("/api/v1/sessions/sess-1/compact")
        assert compacted.status_code == 200
        assert compacted.json()["model_name"] == "deepseek-chat"
        fake_compaction.compact_for_principal.assert_awaited_once()
