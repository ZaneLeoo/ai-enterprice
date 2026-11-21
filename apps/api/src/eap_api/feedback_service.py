"""Chat message feedback collection and Admin read-only quality review (V2-07)."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal, cast
from uuid import uuid4

from psycopg import sql
from pydantic import BaseModel, ConfigDict, Field, field_validator

from eap_api.control_db import fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.redaction import redact
from eap_api.store import ChatStore, Identity

FeedbackRating = Literal["positive", "negative"]

MAX_REASON_CHARS = 60
MAX_COMMENT_CHARS = 500
MAX_PROMPT_PREVIEW_CHARS = 300
MAX_REPLY_PREVIEW_CHARS = 500


class MessageFeedbackInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rating: FeedbackRating
    reason: str = Field(default="", max_length=MAX_REASON_CHARS)
    comment: str = Field(default="", max_length=MAX_COMMENT_CHARS)

    @field_validator("reason", "comment")
    @classmethod
    def strip_text(cls, value: str) -> str:
        return " ".join(value.strip().split())


class MessageFeedbackView(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    run_id: str
    session_id: str
    rating: FeedbackRating
    reason: str = ""
    comment: str = ""
    created_at: datetime
    updated_at: datetime


class AdminFeedbackItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    tenant_id: str
    tenant_name: str = ""
    user_id: str
    username: str = ""
    display_name: str = ""
    session_id: str
    run_id: str
    rating: FeedbackRating
    reason: str = ""
    comment: str = ""
    agent_id: str | None = None
    agent_name: str = ""
    model_name: str = ""
    prompt_preview: str = ""
    reply_preview: str = ""
    created_at: datetime
    updated_at: datetime


class AdminFeedbackStats(BaseModel):
    model_config = ConfigDict(extra="forbid")
    total: int = 0
    positive: int = 0
    negative: int = 0


class AdminFeedbackPage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[AdminFeedbackItem] = Field(default_factory=list[AdminFeedbackItem])
    total: int = 0
    page: int = 1
    page_size: int = 20
    stats: AdminFeedbackStats = Field(default_factory=AdminFeedbackStats)


def _preview(text: str, limit: int) -> str:
    cleaned = " ".join(str(redact(text)).strip().split())
    if len(cleaned) <= limit:
        return cleaned
    return cleaned[: limit - 1].rstrip() + "…"


def _feedback_view(row: dict[str, Any]) -> MessageFeedbackView:
    rating: FeedbackRating = "negative" if str(row.get("rating")) == "negative" else "positive"
    return MessageFeedbackView(
        id=str(row["id"]),
        run_id=str(row["run_id"]),
        session_id=str(row["session_id"]),
        rating=rating,
        reason=str(row.get("reason") or ""),
        comment=str(row.get("comment") or ""),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def _admin_item(row: dict[str, Any]) -> AdminFeedbackItem:
    rating: FeedbackRating = "negative" if str(row.get("rating")) == "negative" else "positive"
    return AdminFeedbackItem(
        id=str(row["id"]),
        tenant_id=str(row["tenant_id"]),
        tenant_name=str(row.get("tenant_name") or ""),
        user_id=str(row["user_id"]),
        username=str(row.get("username") or ""),
        display_name=str(row.get("display_name") or ""),
        session_id=str(row["session_id"]),
        run_id=str(row["run_id"]),
        rating=rating,
        reason=str(row.get("reason") or ""),
        comment=str(row.get("comment") or ""),
        agent_id=str(row["agent_id"]) if row.get("agent_id") else None,
        agent_name=str(row.get("agent_name") or ""),
        model_name=str(row.get("model_name") or ""),
        prompt_preview=str(row.get("prompt_preview") or ""),
        reply_preview=str(row.get("reply_preview") or ""),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


class FeedbackService:
    def __init__(self, store: ChatStore) -> None:
        self.store = store

    async def upsert(
        self, identity: Identity, run_id: str, payload: MessageFeedbackInput
    ) -> MessageFeedbackView:
        async with self.store.pool.connection() as conn, conn.transaction():
            run = await fetch_one(
                conn,
                "SELECT r.id, r.session_id, r.input, r.output, r.snapshot, r.status "
                "FROM chat_runs r JOIN chat_sessions s ON s.id=r.session_id "
                "WHERE r.id=%s AND s.tenant_id=%s AND s.user_id=%s AND r.superseded_at IS NULL",
                (run_id, identity.tenant_id, identity.user_id),
            )
            if run is None:
                raise ControlError(404, "run_not_found", "运行记录不存在或无权访问。")
            raw_snapshot = run.get("snapshot")
            snapshot: dict[str, Any] = (
                cast(dict[str, Any], raw_snapshot) if isinstance(raw_snapshot, dict) else {}
            )
            agent_id = str(snapshot["agent_id"]) if snapshot.get("agent_id") else None
            agent_version: int | None = (
                int(snapshot["agent_version"])
                if isinstance(snapshot.get("agent_version"), int)
                else None
            )
            model_name = str(snapshot.get("model") or "")
            agent_name = ""
            if agent_id:
                agent_row = await fetch_one(
                    conn,
                    "SELECT COALESCE(v.config->>'name', a.draft->>'name', '') AS name "
                    "FROM control_agents a "
                    "LEFT JOIN control_agent_versions v ON v.agent_id=a.id AND v.version=%s "
                    "WHERE a.id=%s",
                    (agent_version, agent_id),
                )
                if agent_row is not None:
                    agent_name = str(agent_row.get("name") or "")

            reason = payload.reason if payload.rating == "negative" else ""
            comment = payload.comment if payload.rating == "negative" else ""
            prompt_preview = _preview(str(run.get("input") or ""), MAX_PROMPT_PREVIEW_CHARS)
            reply_preview = _preview(str(run.get("output") or ""), MAX_REPLY_PREVIEW_CHARS)

            cur = await conn.execute(
                """
                INSERT INTO message_feedback(
                    id, tenant_id, user_id, session_id, run_id, rating, reason, comment,
                    agent_id, agent_name, model_name, prompt_preview, reply_preview,
                    created_at, updated_at
                )
                VALUES(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now(), now())
                ON CONFLICT (run_id, tenant_id, user_id) DO UPDATE SET
                    rating = EXCLUDED.rating,
                    reason = EXCLUDED.reason,
                    comment = EXCLUDED.comment,
                    agent_name = COALESCE(NULLIF(EXCLUDED.agent_name, ''), message_feedback.agent_name),
                    model_name = COALESCE(NULLIF(EXCLUDED.model_name, ''), message_feedback.model_name),
                    reply_preview = COALESCE(NULLIF(EXCLUDED.reply_preview, ''), message_feedback.reply_preview),
                    updated_at = now()
                RETURNING *
                """,
                (
                    str(uuid4()),
                    identity.tenant_id,
                    identity.user_id,
                    str(run["session_id"]),
                    run_id,
                    payload.rating,
                    reason,
                    comment,
                    agent_id,
                    agent_name,
                    model_name,
                    prompt_preview,
                    reply_preview,
                ),
            )
            saved = await cur.fetchone()
        if saved is None:
            raise ControlError(500, "feedback_save_failed", "保存反馈失败。")
        return _feedback_view(saved)

    async def delete(self, identity: Identity, run_id: str) -> None:
        async with self.store.pool.connection() as conn, conn.transaction():
            await conn.execute(
                "DELETE FROM message_feedback WHERE run_id=%s AND tenant_id=%s AND user_id=%s",
                (run_id, identity.tenant_id, identity.user_id),
            )

    async def for_session(
        self, session_id: str, identity: Identity
    ) -> dict[str, MessageFeedbackView]:
        async with self.store.pool.connection() as conn:
            rows = await fetch_all(
                conn,
                "SELECT f.* FROM message_feedback f "
                "JOIN chat_runs r ON r.id=f.run_id "
                "WHERE f.session_id=%s AND f.tenant_id=%s AND f.user_id=%s "
                "AND r.superseded_at IS NULL",
                (session_id, identity.tenant_id, identity.user_id),
            )
        return {str(row["run_id"]): _feedback_view(row) for row in rows}

    async def admin_list(
        self,
        *,
        tenant_id: str | None = None,
        rating: FeedbackRating | None = None,
        q: str | None = None,
        page: int = 1,
        page_size: int = 20,
    ) -> AdminFeedbackPage:
        safe_page = max(1, page)
        safe_size = max(1, min(page_size, 100))

        base_clauses: list[sql.SQL] = []
        base_params: list[Any] = []
        if tenant_id:
            base_clauses.append(sql.SQL("f.tenant_id=%s"))
            base_params.append(tenant_id)
        if q and q.strip():
            like = f"%{q.strip()}%"
            base_clauses.append(
                sql.SQL(
                    "(f.prompt_preview ILIKE %s OR f.reply_preview ILIKE %s "
                    "OR f.reason ILIKE %s OR f.comment ILIKE %s "
                    "OR f.agent_name ILIKE %s OR f.model_name ILIKE %s "
                    "OR COALESCE(u.username, '') ILIKE %s OR COALESCE(u.display_name, '') ILIKE %s)"
                )
            )
            base_params.extend([like] * 8)

        base_where = (
            sql.SQL("WHERE ") + sql.SQL(" AND ").join(base_clauses) if base_clauses else sql.SQL("")
        )

        filtered_clauses = list(base_clauses)
        filtered_params = list(base_params)
        if rating:
            filtered_clauses.append(sql.SQL("f.rating=%s"))
            filtered_params.append(rating)
        filtered_where = (
            sql.SQL("WHERE ") + sql.SQL(" AND ").join(filtered_clauses)
            if filtered_clauses
            else sql.SQL("")
        )

        async with self.store.pool.connection() as conn:
            stats_row = await fetch_one(
                conn,
                sql.SQL(
                    """
                    SELECT
                        COUNT(*)::int AS total,
                        COUNT(*) FILTER (WHERE f.rating='positive')::int AS positive,
                        COUNT(*) FILTER (WHERE f.rating='negative')::int AS negative
                    FROM message_feedback f
                    LEFT JOIN identity_users u ON u.tenant_id=f.tenant_id AND u.id=f.user_id
                    {}
                    """
                ).format(base_where),
                tuple(base_params),
            )
            count_row = await fetch_one(
                conn,
                sql.SQL(
                    """
                    SELECT COUNT(*)::int AS total
                    FROM message_feedback f
                    LEFT JOIN identity_users u ON u.tenant_id=f.tenant_id AND u.id=f.user_id
                    {}
                    """
                ).format(filtered_where),
                tuple(filtered_params),
            )
            total = int(count_row["total"]) if count_row else 0
            max_page = max(1, (total + safe_size - 1) // safe_size)
            effective_page = min(safe_page, max_page)
            offset = (effective_page - 1) * safe_size

            rows = await fetch_all(
                conn,
                sql.SQL(
                    """
                    SELECT
                        f.*,
                        COALESCE(t.name, '') AS tenant_name,
                        COALESCE(u.username, '') AS username,
                        COALESCE(u.display_name, '') AS display_name
                    FROM message_feedback f
                    LEFT JOIN identity_tenants t ON t.id=f.tenant_id
                    LEFT JOIN identity_users u ON u.tenant_id=f.tenant_id AND u.id=f.user_id
                    {}
                    ORDER BY f.updated_at DESC, f.id DESC
                    LIMIT %s OFFSET %s
                    """
                ).format(filtered_where),
                (*filtered_params, safe_size, offset),
            )

        stats = AdminFeedbackStats(
            total=int(stats_row["total"]) if stats_row else 0,
            positive=int(stats_row["positive"]) if stats_row else 0,
            negative=int(stats_row["negative"]) if stats_row else 0,
        )
        return AdminFeedbackPage(
            items=[_admin_item(row) for row in rows],
            total=total,
            page=effective_page,
            page_size=safe_size,
            stats=stats,
        )
