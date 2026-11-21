"""Unit and route tests for V2-07 edit/regenerate linear rollback and message feedback."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from eap_api.admin_auth import require_admin
from eap_api.feedback_service import (
    AdminFeedbackItem,
    AdminFeedbackPage,
    AdminFeedbackStats,
    FeedbackService,
    MessageFeedbackInput,
    MessageFeedbackView,
)
from eap_api.identity import Principal
from eap_api.identity_auth import get_principal
from eap_api.main import create_app
from eap_api.run_routes import RunInput
from eap_api.run_store import RunStore
from eap_api.store import Identity


def test_run_input_rejects_conflicting_replay_modes() -> None:
    valid_edit = RunInput(message="修改后的问题", edit_message_id="msg-1")
    assert valid_edit.edit_message_id == "msg-1"

    valid_regen = RunInput(message="原问题", regenerate_run_id="run-1")
    assert valid_regen.regenerate_run_id == "run-1"

    with pytest.raises(ValidationError):
        RunInput(message="冲突测试", edit_message_id="msg-1", regenerate_run_id="run-1")

    with pytest.raises(ValidationError):
        RunInput(message="冲突测试", retry_of="run-0", regenerate_run_id="run-1")


class _FakeCursor:
    def __init__(self, rows: list[dict[str, Any]], rowcount: int = 0) -> None:
        self._rows = rows
        self.rowcount = rowcount

    async def fetchone(self) -> dict[str, Any] | None:
        return self._rows[0] if self._rows else None

    async def fetchall(self) -> list[dict[str, Any]]:
        return list(self._rows)


def _empty_list() -> list[dict[str, Any]]:
    return []


@dataclass
class _FakeRollbackDB:
    session: dict[str, Any]
    messages: list[dict[str, Any]] = field(default_factory=_empty_list)
    runs: list[dict[str, Any]] = field(default_factory=_empty_list)
    events: list[dict[str, Any]] = field(default_factory=_empty_list)

    async def execute(self, sql: str, params: tuple[Any, ...] = ()) -> _FakeCursor:
        norm = " ".join(sql.split())
        now = datetime(2026, 11, 21, 14, 0, tzinfo=UTC)
        if norm.startswith("SELECT * FROM chat_sessions"):
            return _FakeCursor([self.session])
        if norm.startswith("SELECT * FROM chat_runs WHERE session_id=%s AND idempotency_key=%s"):
            key = params[1]
            return _FakeCursor([r for r in self.runs if r["idempotency_key"] == key])
        if norm.startswith(
            "SELECT id FROM chat_runs WHERE session_id=%s AND superseded_at IS NULL"
        ):
            active = [
                r
                for r in self.runs
                if r["superseded_at"] is None
                and r["status"] in {"queued", "running", "waiting_input", "cancelling"}
            ]
            return _FakeCursor([{"id": r["id"]} for r in active])
        if norm.startswith("SELECT id, run_id, created_at FROM chat_messages"):
            msg_id = params[0]
            rows = [
                m
                for m in self.messages
                if m["id"] == msg_id and m["role"] == "user" and m["superseded_at"] is None
            ]
            return _FakeCursor(rows)
        if norm.startswith("SELECT created_at FROM chat_runs WHERE id=%s"):
            rid = params[0]
            return _FakeCursor([r for r in self.runs if r["id"] == rid])
        if norm.startswith("SELECT * FROM chat_runs WHERE id=%s AND session_id=%s"):
            rid = params[0]
            return _FakeCursor(
                [r for r in self.runs if r["id"] == rid and r["superseded_at"] is None]
            )
        if norm.startswith("UPDATE chat_runs SET superseded_at=now()"):
            target_ref, pivot_at = params[1], params[2]
            for r in self.runs:
                if r["superseded_at"] is None and (
                    r["id"] == target_ref
                    or r["user_message_id"] == target_ref
                    or r["created_at"] >= pivot_at
                ):
                    r["superseded_at"] = now
            return _FakeCursor([])
        if norm.startswith("UPDATE chat_messages SET superseded_at=now()"):
            superseded_run_ids = {r["id"] for r in self.runs if r["superseded_at"] is not None}
            if "id<>%s" in norm:
                keep_id, pivot_at = params[1], params[2]
                for m in self.messages:
                    if (
                        m["superseded_at"] is None
                        and m["id"] != keep_id
                        and (m["created_at"] >= pivot_at or m.get("run_id") in superseded_run_ids)
                    ):
                        m["superseded_at"] = now
            else:
                target_id, pivot_at = params[1], params[2]
                for m in self.messages:
                    if m["superseded_at"] is None and (
                        m["id"] == target_id
                        or m["created_at"] >= pivot_at
                        or m.get("run_id") in superseded_run_ids
                    ):
                        m["superseded_at"] = now
            return _FakeCursor([])
        if norm.startswith("INSERT INTO chat_messages"):
            mid, sid, rid, content = params
            self.messages.append(
                {
                    "id": mid,
                    "session_id": sid,
                    "run_id": rid,
                    "role": "user",
                    "content": content,
                    "status": "complete",
                    "created_at": now,
                    "superseded_at": None,
                }
            )
            return _FakeCursor([], rowcount=1)
        if norm.startswith("INSERT INTO chat_runs"):
            rid, sid, key, fp, msg, umid, retry_of, thread_id, snap = params
            row = {
                "id": rid,
                "session_id": sid,
                "idempotency_key": key,
                "fingerprint": fp,
                "input": msg,
                "user_message_id": umid,
                "retry_of": retry_of,
                "runtime_thread_id": thread_id,
                "status": "queued",
                "output": "",
                "error_code": None,
                "snapshot": snap.obj if hasattr(snap, "obj") else snap,
                "seq": 0,
                "execution_ms": 0,
                "created_at": now,
                "finished_at": None,
                "superseded_at": None,
            }
            self.runs.append(row)
            return _FakeCursor([row], rowcount=1)
        if norm.startswith("UPDATE chat_runs SET seq=seq+1"):
            rid = params[0]
            for r in self.runs:
                if r["id"] == rid:
                    r["seq"] += 1
                    return _FakeCursor([{"seq": r["seq"]}])
            raise AssertionError("run missing")
        if norm.startswith("INSERT INTO chat_run_events"):
            self.events.append({"run_id": params[0], "seq": params[1], "kind": params[2]})
            return _FakeCursor([])
        if norm.startswith("UPDATE chat_sessions SET updated_at=now()"):
            return _FakeCursor([])
        raise AssertionError(f"Unexpected SQL: {norm}")

    @asynccontextmanager
    async def transaction(self) -> AsyncGenerator[_FakeRollbackDB, None]:
        yield self


class _FakePool:
    def __init__(self, db: Any) -> None:
        self.db = db

    @asynccontextmanager
    async def connection(self) -> AsyncGenerator[Any, None]:
        yield self.db


class _FakeStore:
    def __init__(self, db: Any) -> None:
        self.pool = _FakePool(db)


def test_linear_edit_and_regenerate_supersede_and_invalidate_summary() -> None:
    t0 = datetime(2026, 11, 21, 10, 0, tzinfo=UTC)
    t1 = t0 + timedelta(minutes=1)
    t2 = t0 + timedelta(minutes=2)
    db = _FakeRollbackDB(
        session={"id": "sess-1", "thread_id": "thr-1", "title": "测试会话"},
        messages=[
            {
                "id": "u-1",
                "session_id": "sess-1",
                "run_id": "r-1",
                "role": "user",
                "content": "问题1",
                "created_at": t0,
                "superseded_at": None,
            },
            {
                "id": "a-1",
                "session_id": "sess-1",
                "run_id": "r-1",
                "role": "assistant",
                "content": "回答1",
                "created_at": t0,
                "superseded_at": None,
            },
            {
                "id": "u-2",
                "session_id": "sess-1",
                "run_id": "r-2",
                "role": "user",
                "content": "问题2",
                "created_at": t1,
                "superseded_at": None,
            },
            {
                "id": "a-2",
                "session_id": "sess-1",
                "run_id": "r-2",
                "role": "assistant",
                "content": "回答2",
                "created_at": t1,
                "superseded_at": None,
            },
            {
                "id": "u-3",
                "session_id": "sess-1",
                "run_id": "r-3",
                "role": "user",
                "content": "问题3",
                "created_at": t2,
                "superseded_at": None,
            },
            {
                "id": "a-3",
                "session_id": "sess-1",
                "run_id": "r-3",
                "role": "assistant",
                "content": "回答3",
                "created_at": t2,
                "superseded_at": None,
            },
        ],
        runs=[
            {
                "id": "r-1",
                "session_id": "sess-1",
                "idempotency_key": "k-1",
                "user_message_id": "u-1",
                "input": "问题1",
                "status": "succeeded",
                "snapshot": {},
                "seq": 1,
                "created_at": t0,
                "superseded_at": None,
            },
            {
                "id": "r-2",
                "session_id": "sess-1",
                "idempotency_key": "k-2",
                "user_message_id": "u-2",
                "input": "问题2",
                "status": "succeeded",
                "snapshot": {"attachment_ids": ["att-2"]},
                "seq": 1,
                "created_at": t1,
                "superseded_at": None,
            },
            {
                "id": "r-3",
                "session_id": "sess-1",
                "idempotency_key": "k-3",
                "user_message_id": "u-3",
                "input": "问题3",
                "status": "succeeded",
                "snapshot": {},
                "seq": 1,
                "created_at": t2,
                "superseded_at": None,
            },
        ],
    )
    store = RunStore(_FakeStore(db))  # type: ignore[arg-type]
    invalidated: list[tuple[str, datetime]] = []

    async def on_invalidate(_conn: Any, sid: str, pivot: datetime) -> None:
        invalidated.append((sid, pivot))

    async def check() -> None:
        # 1. Regenerate turn 2: preserves u-2, supersedes r-2/a-2 and turn 3, inherits attachment_ids.
        regen, created = await store.create(
            "sess-1",
            Identity(),
            "问题2",
            "idem-regen-1",
            None,
            {"model": "deepseek"},
            regenerate_run_id="r-2",
            invalidate_summary=on_invalidate,
        )
        assert created is True
        assert regen["user_message_id"] == "u-2"
        assert regen["snapshot"]["attachment_ids"] == ["att-2"]
        assert invalidated[-1] == ("sess-1", t1)
        active_msg_ids = [m["id"] for m in db.messages if m["superseded_at"] is None]
        assert active_msg_ids == ["u-1", "a-1", "u-2"]
        active_run_ids = [r["id"] for r in db.runs if r["superseded_at"] is None]
        assert active_run_ids == ["r-1", regen["id"]]

        # Mark regen finished so we can edit turn 2 cleanly.
        regen["status"] = "succeeded"

        # 2. Edit u-2: supersedes u-2 and regen run, creates a brand-new edited user message.
        edited, created2 = await store.create(
            "sess-1",
            Identity(),
            "修改后的问题2",
            "idem-edit-1",
            None,
            {"model": "deepseek"},
            edit_message_id="u-2",
            invalidate_summary=on_invalidate,
        )
        assert created2 is True
        assert edited["input"] == "修改后的问题2"
        assert edited["user_message_id"] != "u-2"
        assert invalidated[-1] == ("sess-1", t1)
        active_after_edit = [
            (m["id"], m["content"]) for m in db.messages if m["superseded_at"] is None
        ]
        assert active_after_edit == [
            ("u-1", "问题1"),
            ("a-1", "回答1"),
            (edited["user_message_id"], "修改后的问题2"),
        ]

    asyncio.run(check())


def test_feedback_service_and_routes() -> None:
    now = datetime(2026, 11, 21, 14, 0, tzinfo=UTC)

    @dataclass
    class _FakeFeedbackDB:
        row: dict[str, Any] | None = None

        async def execute(self, sql: Any, params: tuple[Any, ...] = ()) -> _FakeCursor:
            raw = sql if isinstance(sql, str) else repr(sql)
            norm = " ".join(raw.split())
            if "SELECT r.id, r.session_id" in norm:
                return _FakeCursor(
                    [
                        {
                            "id": "run-1",
                            "session_id": "sess-1",
                            "input": "请总结 Q4 销售情况",
                            "output": "Q4 总营收 1240 万。",
                            "snapshot": {
                                "agent_id": "agent-1",
                                "agent_version": 7,
                                "model": "deepseek-flash",
                            },
                            "status": "succeeded",
                        }
                    ]
                )
            if "SELECT COALESCE(v.config->>'name'" in norm:
                return _FakeCursor([{"name": "通用Agent"}])
            if "INSERT INTO message_feedback" in norm:
                (
                    fid,
                    tid,
                    uid,
                    sid,
                    rid,
                    rating,
                    reason,
                    comment,
                    aid,
                    aname,
                    mname,
                    prompt_prev,
                    reply_prev,
                ) = params
                self.row = {
                    "id": fid,
                    "tenant_id": tid,
                    "tenant_name": "测试租户",
                    "user_id": uid,
                    "username": "dylan",
                    "display_name": "林志豪",
                    "session_id": sid,
                    "run_id": rid,
                    "rating": rating,
                    "reason": reason,
                    "comment": comment,
                    "agent_id": aid,
                    "agent_name": aname,
                    "model_name": mname,
                    "prompt_preview": prompt_prev,
                    "reply_preview": reply_prev,
                    "created_at": now,
                    "updated_at": now,
                }
                return _FakeCursor([self.row], rowcount=1)
            if "SELECT f.* FROM message_feedback" in norm:
                return _FakeCursor([self.row] if self.row else [])
            if "COUNT(*) FILTER" in norm:
                total = 1 if self.row else 0
                pos = 1 if self.row and self.row["rating"] == "positive" else 0
                neg = 1 if self.row and self.row["rating"] == "negative" else 0
                return _FakeCursor([{"total": total, "positive": pos, "negative": neg}])
            if "SELECT COUNT(*)::int AS total" in norm:
                return _FakeCursor([{"total": 1 if self.row else 0}])
            if "COALESCE(t.name" in norm:
                return _FakeCursor([self.row] if self.row else [])
            if "DELETE FROM message_feedback" in norm:
                self.row = None
                return _FakeCursor([], rowcount=1)
            raise AssertionError(f"Unexpected SQL: {norm}")

        @asynccontextmanager
        async def transaction(self) -> AsyncGenerator[_FakeFeedbackDB, None]:
            yield self

    db = _FakeFeedbackDB()
    service = FeedbackService(_FakeStore(db))  # type: ignore[arg-type]

    async def check_service() -> None:
        neg = await service.upsert(
            Identity(),
            "run-1",
            MessageFeedbackInput(rating="negative", reason="遗漏重点", comment="缺少华北数据"),
        )
        assert neg.rating == "negative"
        assert neg.reason == "遗漏重点"
        assert neg.comment == "缺少华北数据"

        page = await service.admin_list(rating="negative")
        assert page.total == 1
        assert page.stats.negative == 1
        assert page.items[0].agent_name == "通用Agent"
        assert page.items[0].model_name == "deepseek-flash"

        # Switching to positive clears stale negative reason/comment.
        pos = await service.upsert(Identity(), "run-1", MessageFeedbackInput(rating="positive"))
        assert pos.rating == "positive"
        assert pos.reason == ""
        assert pos.comment == ""

        by_run = await service.for_session("sess-1", Identity())
        assert by_run["run-1"].rating == "positive"

        await service.delete(Identity(), "run-1")
        assert await service.for_session("sess-1", Identity()) == {}

    asyncio.run(check_service())

    # Route tests (user feedback + admin read-only table).
    app = create_app()
    sample_view = MessageFeedbackView(
        id="fb-1",
        run_id="run-1",
        session_id="sess-1",
        rating="negative",
        reason="不准确",
        comment="数据有偏差",
        created_at=now,
        updated_at=now,
    )
    sample_page = AdminFeedbackPage(
        items=[
            AdminFeedbackItem(
                id="fb-1",
                tenant_id="t1",
                tenant_name="测试企业",
                user_id="u1",
                username="dylan",
                display_name="林志豪",
                session_id="sess-1",
                run_id="run-1",
                rating="negative",
                reason="不准确",
                comment="数据有偏差",
                agent_id="agent-1",
                agent_name="通用Agent",
                model_name="deepseek-flash",
                prompt_preview="请汇总数据",
                reply_preview="结果如下",
                created_at=now,
                updated_at=now,
            )
        ],
        total=1,
        page=1,
        page_size=20,
        stats=AdminFeedbackStats(total=1, positive=0, negative=1),
    )

    class _FakeRouteFeedback:
        def __init__(self) -> None:
            self.upsert = AsyncMock(return_value=sample_view)
            self.delete = AsyncMock(return_value=None)
            self.admin_list = AsyncMock(return_value=sample_page)

    principal = Principal(
        identity=Identity(),
        username="dylan",
        display_name="林志豪",
        role_ids=frozenset(),
    )
    app.dependency_overrides[get_principal] = lambda: principal
    app.dependency_overrides[require_admin] = lambda: "admin"

    with TestClient(app) as client:
        app.state.feedback = _FakeRouteFeedback()
        put_res = client.put(
            "/api/v1/runs/run-1/feedback",
            json={"rating": "negative", "reason": "不准确", "comment": "数据有偏差"},
        )
        assert put_res.status_code == 200
        assert put_res.json()["reason"] == "不准确"

        del_res = client.delete("/api/v1/runs/run-1/feedback")
        assert del_res.status_code == 204

        admin_res = client.get("/api/v1/admin/feedback?rating=negative&page=1")
        assert admin_res.status_code == 200
        assert admin_res.headers.get("cache-control") == "no-store"
        body = admin_res.json()
        assert body["total"] == 1
        assert body["stats"]["negative"] == 1
        assert body["items"][0]["agent_name"] == "通用Agent"
