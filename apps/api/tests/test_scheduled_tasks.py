"""Offline unit, service, RunManager, and route tests for V2-12 scheduled tasks."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError

from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.control_tools import VersionRef
from eap_api.identity import Principal
from eap_api.identity_auth import get_principal
from eap_api.main import create_app
from eap_api.run_manager import RunManager
from eap_api.schedule_service import (
    AUTO_PAUSED_MESSAGE,
    MAX_ACTIVE_SCHEDULED_TASKS_PER_USER,
    MAX_CONSECUTIVE_FAILURES,
    MAX_SCHEDULED_TASKS_PER_USER,
    ScheduledTaskCreateInput,
    ScheduledTaskUpdateInput,
    ScheduleService,
    add_months,
    compute_next_run_at,
    default_expires_on,
)
from eap_api.secret_vault import seal
from eap_api.store import ChatStore, Identity


class _FakeCursor:
    def __init__(self, rows: list[dict[str, Any]], rowcount: int = 0) -> None:
        self._rows = rows
        self.rowcount = rowcount

    async def fetchone(self) -> dict[str, Any] | None:
        return self._rows[0] if self._rows else None

    async def fetchall(self) -> list[dict[str, Any]]:
        return list(self._rows)


def _empty_rows() -> list[dict[str, Any]]:
    return []


def _unwrap_param(val: Any) -> Any:
    return getattr(val, "obj", val)


@dataclass
class _FakeScheduleDB:
    tasks: list[dict[str, Any]] = field(default_factory=_empty_rows)
    runs: list[dict[str, Any]] = field(default_factory=_empty_rows)
    sessions: list[dict[str, Any]] = field(default_factory=_empty_rows)
    messages: list[dict[str, Any]] = field(default_factory=_empty_rows)
    chat_runs: list[dict[str, Any]] = field(default_factory=_empty_rows)
    run_events: list[dict[str, Any]] = field(default_factory=_empty_rows)
    tick: int = 0

    def _next_now(self) -> datetime:
        self.tick += 1
        return datetime(2026, 11, 23, 8, 0, tzinfo=UTC) + timedelta(seconds=self.tick)

    def _enrich_task(self, row: dict[str, Any]) -> dict[str, Any]:
        run_count = sum(1 for r in self.runs if r["task_id"] == row["id"])
        return {
            **row,
            "agent_name": "通用Agent",
            "model_name": "DeepSeek" if row.get("model_id") else None,
            "run_count": run_count,
        }

    async def execute(self, sql: str, params: tuple[Any, ...] = ()) -> _FakeCursor:
        norm = " ".join(sql.split())
        now = self._next_now()

        # ScheduleService: counts
        if norm.startswith("SELECT COUNT(*) AS total,"):
            tenant_id, user_id = params
            matching = [
                t for t in self.tasks if t["tenant_id"] == tenant_id and t["user_id"] == user_id
            ]
            return _FakeCursor(
                [
                    {
                        "total": len(matching),
                        "active": sum(1 for t in matching if t["status"] == "active"),
                    }
                ]
            )

        if norm.startswith("SELECT COUNT(*) AS active FROM scheduled_tasks"):
            tenant_id, user_id, exclude_id = params
            active = sum(
                1
                for t in self.tasks
                if t["tenant_id"] == tenant_id
                and t["user_id"] == user_id
                and t["status"] == "active"
                and t["id"] != exclude_id
            )
            return _FakeCursor([{"active": active}])

        # ScheduleService: insert task
        if norm.startswith("INSERT INTO scheduled_tasks("):
            (
                task_id,
                tenant_id,
                user_id,
                name,
                prompt,
                agent_id,
                model_id,
                web_search_enabled,
                frequency,
                day_of_week,
                day_of_month,
                once_date,
                run_time,
                timezone,
                expires_on,
                next_run_at,
            ) = params
            row: dict[str, Any] = {
                "id": task_id,
                "tenant_id": tenant_id,
                "user_id": user_id,
                "name": name,
                "prompt": prompt,
                "agent_id": agent_id,
                "model_id": model_id,
                "web_search_enabled": bool(web_search_enabled),
                "frequency": frequency,
                "day_of_week": day_of_week,
                "day_of_month": day_of_month,
                "once_date": once_date,
                "run_time": run_time,
                "timezone": timezone,
                "expires_on": expires_on,
                "status": "active",
                "next_run_at": next_run_at,
                "last_run_at": None,
                "last_run_status": None,
                "last_error_code": None,
                "consecutive_failures": 0,
                "auto_paused_reason": None,
                "has_unread": False,
                "created_at": now,
                "updated_at": now,
            }
            self.tasks.append(row)
            return _FakeCursor([dict(row)], rowcount=1)

        # ScheduleService: joined select (get / list)
        if "FROM scheduled_tasks t LEFT JOIN control_agents" in norm:
            if "WHERE t.id = %s AND t.tenant_id = %s AND t.user_id = %s" in norm:
                task_id, tenant_id, user_id = params
                rows = [
                    self._enrich_task(t)
                    for t in self.tasks
                    if t["id"] == task_id
                    and t["tenant_id"] == tenant_id
                    and t["user_id"] == user_id
                ]
                return _FakeCursor(rows)
            tenant_id, user_id, limit = params
            rows = [
                self._enrich_task(t)
                for t in self.tasks
                if t["tenant_id"] == tenant_id and t["user_id"] == user_id
            ]
            rows.sort(
                key=lambda r: (r["status"] == "active", r["updated_at"], r["created_at"]),
                reverse=True,
            )
            return _FakeCursor(rows[: int(limit)])

        # ScheduleService: select for update
        if norm.startswith(
            "SELECT * FROM scheduled_tasks WHERE id=%s AND tenant_id=%s AND user_id=%s FOR UPDATE"
        ):
            task_id, tenant_id, user_id = params
            rows = [
                dict(t)
                for t in self.tasks
                if t["id"] == task_id and t["tenant_id"] == tenant_id and t["user_id"] == user_id
            ]
            return _FakeCursor(rows)

        if norm.startswith(
            "SELECT status, consecutive_failures FROM scheduled_tasks WHERE id=%s FOR UPDATE"
        ):
            (task_id,) = params
            rows = [
                {
                    "status": t["status"],
                    "consecutive_failures": t["consecutive_failures"],
                }
                for t in self.tasks
                if t["id"] == task_id
            ]
            return _FakeCursor(rows)

        # ScheduleService: poll due tasks
        if norm.startswith("SELECT * FROM scheduled_tasks WHERE status='active'"):
            ref_now, batch_size = params
            due = [
                dict(t)
                for t in self.tasks
                if t["status"] == "active"
                and t["next_run_at"] is not None
                and t["next_run_at"] <= ref_now
            ]
            due.sort(key=lambda r: r["next_run_at"])
            return _FakeCursor(due[: int(batch_size)])

        # ScheduleService: update task full
        if norm.startswith("UPDATE scheduled_tasks SET name=%s,"):
            (
                name,
                prompt,
                agent_id,
                model_id,
                web_search_enabled,
                frequency,
                day_of_week,
                day_of_month,
                once_date,
                run_time,
                timezone,
                expires_on,
                status,
                next_run_at,
                consecutive_failures,
                auto_paused_reason,
                task_id,
                tenant_id,
                user_id,
            ) = params
            for t in self.tasks:
                if t["id"] == task_id and t["tenant_id"] == tenant_id and t["user_id"] == user_id:
                    t.update(
                        {
                            "name": name,
                            "prompt": prompt,
                            "agent_id": agent_id,
                            "model_id": model_id,
                            "web_search_enabled": bool(web_search_enabled),
                            "frequency": frequency,
                            "day_of_week": day_of_week,
                            "day_of_month": day_of_month,
                            "once_date": once_date,
                            "run_time": run_time,
                            "timezone": timezone,
                            "expires_on": expires_on,
                            "status": status,
                            "next_run_at": next_run_at,
                            "consecutive_failures": consecutive_failures,
                            "auto_paused_reason": auto_paused_reason,
                            "updated_at": now,
                        }
                    )
                    return _FakeCursor([], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("DELETE FROM scheduled_tasks WHERE id=%s"):
            task_id, tenant_id, user_id = params
            before = len(self.tasks)
            self.tasks = [
                t
                for t in self.tasks
                if not (
                    t["id"] == task_id and t["tenant_id"] == tenant_id and t["user_id"] == user_id
                )
            ]
            deleted = before - len(self.tasks)
            return _FakeCursor([{"id": task_id}] if deleted else [], rowcount=deleted)

        if norm.startswith("UPDATE scheduled_tasks SET has_unread=false"):
            task_id, tenant_id, user_id = params
            for t in self.tasks:
                if t["id"] == task_id and t["tenant_id"] == tenant_id and t["user_id"] == user_id:
                    t["has_unread"] = False
                    return _FakeCursor([{"id": task_id}], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("UPDATE scheduled_tasks SET last_run_at=%s, last_run_status='queued'"):
            ref_now, task_id = params
            for t in self.tasks:
                if t["id"] == task_id:
                    t["last_run_at"] = ref_now
                    t["last_run_status"] = "queued"
                    t["updated_at"] = now
                    return _FakeCursor([], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("UPDATE scheduled_tasks SET last_run_status='running'"):
            (task_id,) = params
            for t in self.tasks:
                if t["id"] == task_id:
                    t["last_run_status"] = "running"
                    t["updated_at"] = now
                    return _FakeCursor([], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("UPDATE scheduled_tasks SET status=%s, next_run_at=%s, last_run_at="):
            next_status, next_run_at, cond1, ref_now, cond2, task_id = params
            new_run_status = "skipped_busy" if "'skipped_busy'" in norm else "queued"
            for t in self.tasks:
                if t["id"] == task_id:
                    t["status"] = next_status
                    t["next_run_at"] = next_run_at
                    if cond1:
                        t["last_run_at"] = ref_now
                    if cond2:
                        t["last_run_status"] = new_run_status
                    t["updated_at"] = now
                    return _FakeCursor([], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("UPDATE scheduled_tasks SET last_run_status='succeeded'"):
            (task_id,) = params
            for t in self.tasks:
                if t["id"] == task_id:
                    t["last_run_status"] = "succeeded"
                    t["last_error_code"] = None
                    t["consecutive_failures"] = 0
                    t["auto_paused_reason"] = None
                    t["has_unread"] = True
                    t["updated_at"] = now
                    return _FakeCursor([], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("UPDATE scheduled_tasks SET status='paused', next_run_at=NULL"):
            error_code, failures, reason, task_id = params
            for t in self.tasks:
                if t["id"] == task_id:
                    t["status"] = "paused"
                    t["next_run_at"] = None
                    t["last_run_status"] = "failed"
                    t["last_error_code"] = error_code
                    t["consecutive_failures"] = failures
                    t["auto_paused_reason"] = reason
                    t["has_unread"] = True
                    t["updated_at"] = now
                    return _FakeCursor([], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("UPDATE scheduled_tasks SET last_run_status='failed'"):
            error_code, failures, task_id = params
            for t in self.tasks:
                if t["id"] == task_id:
                    t["last_run_status"] = "failed"
                    t["last_error_code"] = error_code
                    t["consecutive_failures"] = failures
                    t["has_unread"] = True
                    t["updated_at"] = now
                    return _FakeCursor([], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("UPDATE scheduled_tasks SET last_run_status=%s, last_error_code=%s"):
            status, error_code, task_id = params
            for t in self.tasks:
                if t["id"] == task_id:
                    t["last_run_status"] = status
                    t["last_error_code"] = error_code
                    t["updated_at"] = now
                    return _FakeCursor([], rowcount=1)
            return _FakeCursor([], rowcount=0)

        # scheduled_task_runs queries
        if norm.startswith("SELECT id FROM scheduled_task_runs WHERE task_id=%s AND status IN"):
            (task_id,) = params
            rows = [
                {"id": r["id"]}
                for r in self.runs
                if r["task_id"] == task_id and r["status"] in {"queued", "running"}
            ]
            return _FakeCursor(rows[:1])

        if norm.startswith("SELECT r.* FROM scheduled_task_runs r LEFT JOIN chat_sessions"):
            task_id, tenant_id, user_id, accessible_ids, limit = params
            visible_sessions = {
                s["id"]
                for s in self.sessions
                if s["agent_id"] in accessible_ids
                and s["tenant_id"] == tenant_id
                and s["user_id"] == user_id
            }
            rows = [
                dict(r)
                for r in self.runs
                if r["task_id"] == task_id
                and r["tenant_id"] == tenant_id
                and r["user_id"] == user_id
                and (
                    r.get("session_id") in visible_sessions
                    or not (r.get("session_id") or r.get("run_id") or r.get("output_preview"))
                )
            ]
            rows.sort(key=lambda r: (r["created_at"], r["id"]), reverse=True)
            return _FakeCursor(rows[: int(limit)])

        if norm.startswith("INSERT INTO scheduled_task_runs("):
            if "'manual'" in norm:
                run_id, task_id, tenant_id, user_id, scheduled_for = params
                run_row: dict[str, Any] = {
                    "id": run_id,
                    "task_id": task_id,
                    "tenant_id": tenant_id,
                    "user_id": user_id,
                    "trigger_kind": "manual",
                    "scheduled_for": scheduled_for,
                    "session_id": None,
                    "run_id": None,
                    "status": "queued",
                    "error_code": None,
                    "error_message": None,
                    "output_preview": "",
                    "started_at": now,
                    "finished_at": None,
                    "created_at": now,
                }
                self.runs.append(run_row)
                return _FakeCursor([{"id": run_id}], rowcount=1)
            if "'skipped_busy'" in norm:
                run_id, task_id, tenant_id, user_id, scheduled_for, err_msg, finished_at = params
                for existing in self.runs:
                    if (
                        existing["task_id"] == task_id
                        and existing["scheduled_for"] == scheduled_for
                        and existing["trigger_kind"] == "scheduled"
                    ):
                        return _FakeCursor([], rowcount=0)
                run_row = {
                    "id": run_id,
                    "task_id": task_id,
                    "tenant_id": tenant_id,
                    "user_id": user_id,
                    "trigger_kind": "scheduled",
                    "scheduled_for": scheduled_for,
                    "session_id": None,
                    "run_id": None,
                    "status": "skipped_busy",
                    "error_code": "previous_run_active",
                    "error_message": err_msg,
                    "output_preview": "",
                    "started_at": now,
                    "finished_at": finished_at,
                    "created_at": now,
                }
                self.runs.append(run_row)
                return _FakeCursor([{"id": run_id}], rowcount=1)
            run_id, task_id, tenant_id, user_id, scheduled_for = params
            for existing in self.runs:
                if (
                    existing["task_id"] == task_id
                    and existing["scheduled_for"] == scheduled_for
                    and existing["trigger_kind"] == "scheduled"
                ):
                    return _FakeCursor([], rowcount=0)
            run_row = {
                "id": run_id,
                "task_id": task_id,
                "tenant_id": tenant_id,
                "user_id": user_id,
                "trigger_kind": "scheduled",
                "scheduled_for": scheduled_for,
                "session_id": None,
                "run_id": None,
                "status": "queued",
                "error_code": None,
                "error_message": None,
                "output_preview": "",
                "started_at": now,
                "finished_at": None,
                "created_at": now,
            }
            self.runs.append(run_row)
            return _FakeCursor([{"id": run_id}], rowcount=1)

        if norm.startswith("UPDATE scheduled_task_runs SET session_id=%s, run_id=%s WHERE id=%s"):
            session_id, chat_run_id, task_run_id = params
            for r in self.runs:
                if r["id"] == task_run_id:
                    r["session_id"] = session_id
                    r["run_id"] = chat_run_id
                    return _FakeCursor([dict(r)], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("UPDATE scheduled_task_runs SET status='running'"):
            (task_run_id,) = params
            for r in self.runs:
                if r["id"] == task_run_id and r["status"] == "queued":
                    r["status"] = "running"
                    return _FakeCursor([{"task_id": r["task_id"]}], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("UPDATE scheduled_task_runs SET status=%s, error_code=%s"):
            status, error_code, error_message, preview, _, task_run_id = params
            for r in self.runs:
                if r["id"] == task_run_id and r["status"] in {"queued", "running"}:
                    r["status"] = status
                    r["error_code"] = error_code
                    if error_message is not None:
                        r["error_message"] = error_message
                    if preview:
                        r["output_preview"] = preview
                    if r.get("finished_at") is None:
                        r["finished_at"] = now
                    return _FakeCursor(
                        [{"task_id": r["task_id"], "trigger_kind": r["trigger_kind"]}],
                        rowcount=1,
                    )
            return _FakeCursor([], rowcount=0)

        # ChatStore & RunStore queries
        if norm.startswith("INSERT INTO chat_sessions("):
            if "scheduled_task_id,promoted_to_history" in norm:
                (
                    session_id,
                    tenant_id,
                    user_id,
                    thread_id,
                    title,
                    agent_id,
                    project_id,
                    scheduled_task_id,
                    promoted_to_history,
                ) = params
            else:
                session_id, tenant_id, user_id, thread_id, title, agent_id, project_id = params
                scheduled_task_id = None
                promoted_to_history = True
            s_row: dict[str, Any] = {
                "id": session_id,
                "tenant_id": tenant_id,
                "user_id": user_id,
                "thread_id": thread_id,
                "title": title,
                "agent_id": agent_id,
                "project_id": project_id,
                "scheduled_task_id": scheduled_task_id,
                "promoted_to_history": promoted_to_history,
                "pinned_at": None,
                "archived_at": None,
                "created_at": now,
                "updated_at": now,
            }
            self.sessions.append(s_row)
            return _FakeCursor([dict(s_row)], rowcount=1)

        if norm.startswith("SELECT *, CASE WHEN archived_at IS NULL THEN 'regular'"):
            tenant_id, user_id, limit, offset = params
            rows = [
                {**s, "status": "regular" if s.get("archived_at") is None else "archived"}
                for s in self.sessions
                if s["tenant_id"] == tenant_id
                and s["user_id"] == user_id
                and s.get("promoted_to_history", True)
            ]
            return _FakeCursor(rows[int(offset) : int(offset) + int(limit)])

        if norm.startswith(
            "SELECT * FROM chat_sessions WHERE id=%s AND tenant_id=%s AND user_id=%s"
        ):
            session_id, tenant_id, user_id = params
            rows = [
                dict(s)
                for s in self.sessions
                if s["id"] == session_id and s["tenant_id"] == tenant_id and s["user_id"] == user_id
            ]
            return _FakeCursor(rows)

        if norm.startswith("UPDATE chat_sessions SET promoted_to_history=true WHERE id=%s"):
            (session_id,) = params
            for s in self.sessions:
                if s["id"] == session_id:
                    s["promoted_to_history"] = True
                    return _FakeCursor([], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("UPDATE chat_sessions SET updated_at=now(),title="):
            title_candidate, session_id = params
            for s in self.sessions:
                if s["id"] == session_id:
                    s["updated_at"] = now
                    if s["title"] == "新对话":
                        s["title"] = title_candidate
                    return _FakeCursor([], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("SELECT * FROM chat_runs WHERE session_id=%s AND idempotency_key=%s"):
            session_id, key = params
            rows = [
                dict(r)
                for r in self.chat_runs
                if r["session_id"] == session_id and r["idempotency_key"] == key
            ]
            return _FakeCursor(rows)

        if norm.startswith(
            "SELECT id FROM chat_runs WHERE session_id=%s AND superseded_at IS NULL"
        ):
            (session_id,) = params
            rows = [
                {"id": r["id"]}
                for r in self.chat_runs
                if r["session_id"] == session_id
                and r.get("superseded_at") is None
                and r["status"] in {"queued", "running", "waiting_input", "cancelling"}
            ]
            return _FakeCursor(rows)

        if norm.startswith("INSERT INTO chat_messages(id,session_id,run_id,role,content)"):
            msg_id, session_id, run_id, content = params
            self.messages.append(
                {
                    "id": msg_id,
                    "session_id": session_id,
                    "run_id": run_id,
                    "role": "user",
                    "content": content,
                    "superseded_at": None,
                    "created_at": now,
                }
            )
            return _FakeCursor([], rowcount=1)

        if norm.startswith("INSERT INTO chat_runs("):
            (
                run_id,
                session_id,
                key,
                fingerprint,
                effective_message,
                user_message_id,
                retry_of,
                runtime_thread_id,
                raw_snapshot,
            ) = params
            run_row = {
                "id": run_id,
                "session_id": session_id,
                "idempotency_key": key,
                "fingerprint": fingerprint,
                "input": effective_message,
                "user_message_id": user_message_id,
                "retry_of": retry_of,
                "runtime_thread_id": runtime_thread_id,
                "status": "queued",
                "snapshot": _unwrap_param(raw_snapshot),
                "seq": 0,
                "superseded_at": None,
                "created_at": now,
            }
            self.chat_runs.append(run_row)
            return _FakeCursor([dict(run_row)], rowcount=1)

        if norm.startswith("UPDATE chat_runs SET seq=seq+1 WHERE id=%s RETURNING seq"):
            (run_id,) = params
            for r in self.chat_runs:
                if r["id"] == run_id:
                    r["seq"] = int(r["seq"]) + 1
                    return _FakeCursor([{"seq": r["seq"]}], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("INSERT INTO chat_run_events(run_id,seq,kind,data)"):
            run_id, seq, kind, raw_data = params
            self.run_events.append(
                {
                    "run_id": run_id,
                    "seq": seq,
                    "kind": kind,
                    "data": _unwrap_param(raw_data),
                    "created_at": now,
                }
            )
            return _FakeCursor([], rowcount=1)

        if norm.startswith("SELECT r.* FROM chat_runs r JOIN chat_sessions s"):
            run_id, tenant_id, user_id = params
            session_ids = {
                s["id"]
                for s in self.sessions
                if s["tenant_id"] == tenant_id and s["user_id"] == user_id
            }
            rows = [
                dict(r)
                for r in self.chat_runs
                if r["id"] == run_id and r["session_id"] in session_ids
            ]
            return _FakeCursor(rows)

        raise AssertionError(f"Unexpected SQL: {norm}")

    @asynccontextmanager
    async def transaction(self) -> AsyncGenerator[_FakeScheduleDB, None]:
        yield self


class _FakePool:
    def __init__(self, db: _FakeScheduleDB) -> None:
        self.db = db

    @asynccontextmanager
    async def connection(self) -> AsyncGenerator[_FakeScheduleDB, None]:
        yield self.db


def _make_store(db: _FakeScheduleDB) -> ChatStore:
    store = ChatStore.__new__(ChatStore)
    store.pool = _FakePool(db)  # type: ignore[assignment]
    return store


def _make_principal(tenant_id: str = "t1", user_id: str = "u1") -> Principal:
    return Principal(
        identity=Identity(tenant_id=tenant_id, user_id=user_id),
        username=f"user-{user_id}",
        display_name=f"User {user_id}",
        role_ids=frozenset(),
    )


def test_recurrence_and_date_helpers() -> None:
    # add_months clamps month-end dates in leap and non-leap years
    assert add_months(date(2026, 1, 31), 1) == date(2026, 2, 28)
    assert add_months(date(2024, 1, 31), 1) == date(2024, 2, 29)
    assert add_months(date(2026, 1, 31), 3) == date(2026, 4, 30)

    # default_expires_on for all 5 frequencies
    base = date(2026, 1, 31)
    assert default_expires_on("once", base) is None
    assert default_expires_on("daily", base) == date(2026, 2, 7)
    assert default_expires_on("weekdays", base) == date(2026, 2, 14)
    assert default_expires_on("weekly", base) == date(2026, 2, 28)
    assert default_expires_on("monthly", base) == date(2026, 4, 30)

    # daily: before slot -> today; at/after slot -> tomorrow (Asia/Shanghai UTC+8)
    before_slot = datetime(2026, 11, 23, 0, 59, tzinfo=UTC)  # 08:59 CST
    next_daily = compute_next_run_at("daily", "09:00", "Asia/Shanghai", after_utc=before_slot)
    assert next_daily == datetime(2026, 11, 23, 1, 0, tzinfo=UTC)

    at_slot = datetime(2026, 11, 23, 1, 0, tzinfo=UTC)  # 09:00 CST
    next_daily_tomorrow = compute_next_run_at("daily", "09:00", "Asia/Shanghai", after_utc=at_slot)
    assert next_daily_tomorrow == datetime(2026, 11, 24, 1, 0, tzinfo=UTC)

    # weekdays: Friday after slot -> Monday; Saturday -> Monday
    fri_after = datetime(2026, 11, 20, 2, 0, tzinfo=UTC)  # Fri 10:00 CST
    assert compute_next_run_at("weekdays", "09:00", "Asia/Shanghai", after_utc=fri_after) == (
        datetime(2026, 11, 23, 1, 0, tzinfo=UTC)  # Mon 09:00 CST
    )
    sat_morning = datetime(2026, 11, 21, 0, 0, tzinfo=UTC)  # Sat 08:00 CST
    assert compute_next_run_at("weekdays", "09:00", "Asia/Shanghai", after_utc=sat_morning) == (
        datetime(2026, 11, 23, 1, 0, tzinfo=UTC)
    )

    # weekly: Mon (1) -> next Monday when passed, or same week Wednesday (3)
    mon_after = datetime(2026, 11, 23, 2, 0, tzinfo=UTC)  # Mon 10:00 CST
    assert compute_next_run_at(
        "weekly", "09:00", "Asia/Shanghai", day_of_week=1, after_utc=mon_after
    ) == datetime(2026, 11, 30, 1, 0, tzinfo=UTC)
    assert compute_next_run_at(
        "weekly", "09:00", "Asia/Shanghai", day_of_week=3, after_utc=mon_after
    ) == datetime(2026, 11, 25, 1, 0, tzinfo=UTC)

    # monthly: 31st clamps to Feb 28 (2026) and Feb 29 (2024)
    feb_2026_start = datetime(2026, 2, 1, 0, 0, tzinfo=UTC)
    assert compute_next_run_at(
        "monthly", "09:00", "Asia/Shanghai", day_of_month=31, after_utc=feb_2026_start
    ) == datetime(2026, 2, 28, 1, 0, tzinfo=UTC)
    feb_2024_start = datetime(2024, 2, 1, 0, 0, tzinfo=UTC)
    assert compute_next_run_at(
        "monthly", "09:00", "Asia/Shanghai", day_of_month=31, after_utc=feb_2024_start
    ) == datetime(2024, 2, 29, 1, 0, tzinfo=UTC)

    # once: future returns UTC datetime; past returns None
    assert compute_next_run_at(
        "once",
        "10:00",
        "Asia/Shanghai",
        once_date=date(2026, 11, 24),
        after_utc=datetime(2026, 11, 23, 1, 0, tzinfo=UTC),
    ) == datetime(2026, 11, 24, 2, 0, tzinfo=UTC)
    assert (
        compute_next_run_at(
            "once",
            "09:00",
            "Asia/Shanghai",
            once_date=date(2026, 11, 23),
            after_utc=datetime(2026, 11, 23, 1, 0, tzinfo=UTC),
        )
        is None
    )

    # expires_on: inclusive on boundary date, None when candidate > expires_on
    assert compute_next_run_at(
        "daily",
        "09:00",
        "Asia/Shanghai",
        expires_on=date(2026, 11, 23),
        after_utc=datetime(2026, 11, 23, 0, 0, tzinfo=UTC),
    ) == datetime(2026, 11, 23, 1, 0, tzinfo=UTC)
    assert (
        compute_next_run_at(
            "daily",
            "09:00",
            "Asia/Shanghai",
            expires_on=date(2026, 11, 23),
            after_utc=datetime(2026, 11, 23, 2, 0, tzinfo=UTC),
        )
        is None
    )


def test_schedule_input_validation() -> None:
    with pytest.raises(ValidationError):
        ScheduledTaskCreateInput(
            name="   ",
            prompt="hello",
            agent_id="agent-1",
            run_time="09:00",
        )
    with pytest.raises(ValidationError):
        ScheduledTaskCreateInput(
            name="每周周报",
            prompt="生成周报",
            agent_id="agent-1",
            frequency="weekly",
            run_time="09:00",
        )
    with pytest.raises(ValidationError):
        ScheduledTaskCreateInput(
            name="每月总结",
            prompt="生成月报",
            agent_id="agent-1",
            frequency="monthly",
            run_time="09:00",
        )
    with pytest.raises(ValidationError):
        ScheduledTaskCreateInput(
            name="一次性提醒",
            prompt="提醒我",
            agent_id="agent-1",
            frequency="once",
            run_time="09:00",
        )
    with pytest.raises(ValidationError):
        ScheduledTaskCreateInput(
            name="非法时间",
            prompt="test",
            agent_id="agent-1",
            run_time="25:00",
        )
    with pytest.raises(ValidationError):
        ScheduledTaskCreateInput(
            name="非法时区",
            prompt="test",
            agent_id="agent-1",
            run_time="09:00",
            timezone="Mars/Olympus",
        )


def test_schedule_service_crud_isolation_limits_and_lifecycle() -> None:
    db = _FakeScheduleDB()
    store = _make_store(db)
    submitted_calls: list[dict[str, Any]] = []
    run_seq = 0

    async def fake_submit(
        session_id: str,
        principal: Principal,
        message: str,
        key: str,
        retry_of: str | None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        nonlocal run_seq
        run_seq += 1
        submitted_calls.append(
            {
                "session_id": session_id,
                "principal": principal,
                "message": message,
                "key": key,
                "retry_of": retry_of,
                **kwargs,
            }
        )
        return {"id": f"chat-run-{run_seq}"}

    service = ScheduleService(store, submit_run=fake_submit)
    owner = _make_principal("t1", "u1")
    other_user = _make_principal("t1", "u2")
    other_tenant = _make_principal("t2", "u1")
    now = datetime(2026, 11, 23, 0, 0, tzinfo=UTC)  # 08:00 CST

    async def check() -> None:
        # 1. Create task
        created = await service.create(
            owner,
            ScheduledTaskCreateInput(
                name="  早报汇总  ",
                prompt="  汇总今日新闻  ",
                agent_id="agent-1",
                model_id="m-1",
                web_search_enabled=True,
                frequency="daily",
                run_time="09:00",
                timezone="Asia/Shanghai",
                expires_on=date(2026, 11, 30),
            ),
            now_utc=now,
        )
        assert created.name == "早报汇总"
        assert created.prompt == "汇总今日新闻"
        assert created.status == "active"
        assert created.next_run_at == datetime(2026, 11, 23, 1, 0, tzinfo=UTC)
        assert created.web_search_enabled is True

        # 2. Tenant/user isolation -> 404
        for intruder in (other_user, other_tenant):
            listed_other = await service.list(intruder.identity)
            assert listed_other.items == []
            with pytest.raises(ControlError) as err_get:
                await service.get(created.id, intruder.identity)
            assert err_get.value.status == 404
            assert err_get.value.code == "scheduled_task_not_found"

            with pytest.raises(ControlError) as err_upd:
                await service.update(created.id, intruder, ScheduledTaskUpdateInput(name="越权"))
            assert err_upd.value.status == 404

            with pytest.raises(ControlError) as err_del:
                await service.delete(created.id, intruder.identity)
            assert err_del.value.status == 404

        # 3. Pause and resume
        paused = await service.update(
            created.id, owner, ScheduledTaskUpdateInput(enabled=False), now_utc=now
        )
        assert paused.status == "paused"
        assert paused.next_run_at is None

        resumed = await service.update(
            created.id, owner, ScheduledTaskUpdateInput(enabled=True), now_utc=now
        )
        assert resumed.status == "active"
        assert resumed.next_run_at == datetime(2026, 11, 23, 1, 0, tzinfo=UTC)

        # 4. Manual trigger creates unpromoted session + queued run, busy -> 409
        manual_run = await service.trigger_manual(created.id, owner, now_utc=now)
        assert manual_run.trigger_kind == "manual"
        assert manual_run.status == "queued"
        assert manual_run.session_id is not None
        assert manual_run.run_id == "chat-run-1"
        assert len(submitted_calls) == 1
        assert submitted_calls[0]["scheduled_mode"] is True
        assert submitted_calls[0]["scheduled_task_id"] == created.id
        assert submitted_calls[0]["scheduled_task_run_id"] == manual_run.id

        # Unpromoted session is hidden from normal history listing
        sess = await store.session(manual_run.session_id, owner.identity)
        assert sess["promoted_to_history"] is False
        assert sess["scheduled_task_id"] == created.id
        assert await store.list_sessions(owner.identity) == []

        with pytest.raises(ControlError) as busy_err:
            await service.trigger_manual(created.id, owner, now_utc=now)
        assert busy_err.value.status == 409
        assert busy_err.value.code == "scheduled_task_busy"

        # 5. poll_due_tasks while active run is queued -> records skipped_busy and advances next_run_at
        due_time = datetime(2026, 11, 23, 1, 0, tzinfo=UTC)
        dispatched = await service.poll_due_tasks(now_utc=due_time)
        assert dispatched == 0
        runs = await service.list_runs(created.id, owner)
        assert any(r.status == "skipped_busy" for r in runs)
        after_skip = await service.get(created.id, owner.identity)
        assert after_skip.next_run_at == datetime(2026, 11, 24, 1, 0, tzinfo=UTC)

        # 6. sync_run_terminal: 5 consecutive failures auto-pause; success resets & sets unread
        await service.sync_run_terminal(
            manual_run.id,
            status="succeeded",
            output_text="今日新闻已完成汇总，共 5 条重点。",
        )
        after_ok = await service.get(created.id, owner.identity)
        assert after_ok.has_unread is True
        assert after_ok.consecutive_failures == 0
        assert after_ok.last_run_status == "succeeded"

        marked = await service.mark_read(created.id, owner.identity)
        assert marked.has_unread is False

        # Trigger 5 consecutive failures
        for idx in range(MAX_CONSECUTIVE_FAILURES):
            fail_run = await service.trigger_manual(
                created.id, owner, now_utc=now + timedelta(minutes=idx + 1)
            )
            await service.mark_run_running(fail_run.id)
            await service.sync_run_terminal(
                fail_run.id,
                status="failed",
                error_code="model_timeout",
                error_message="请求超时",
            )
        auto_paused = await service.get(created.id, owner.identity)
        assert auto_paused.status == "paused"
        assert auto_paused.next_run_at is None
        assert auto_paused.consecutive_failures == MAX_CONSECUTIVE_FAILURES
        assert auto_paused.auto_paused_reason == AUTO_PAUSED_MESSAGE
        assert auto_paused.has_unread is True

        # Success after re-enabling resets consecutive_failures and auto_paused_reason
        re_enabled = await service.update(
            created.id, owner, ScheduledTaskUpdateInput(enabled=True), now_utc=now
        )
        assert re_enabled.status == "active"
        assert re_enabled.consecutive_failures == 0
        assert re_enabled.auto_paused_reason is None

        recover_run = await service.trigger_manual(
            created.id, owner, now_utc=now + timedelta(minutes=10)
        )
        await service.sync_run_terminal(recover_run.id, status="succeeded", output_text="恢复成功")
        recovered = await service.get(created.id, owner.identity)
        assert recovered.consecutive_failures == 0
        assert recovered.last_run_status == "succeeded"

        # 7. poll_due_tasks transitions: once -> completed, past expires_on -> expired
        once_task = await service.create(
            owner,
            ScheduledTaskCreateInput(
                name="一次性通知",
                prompt="发送会议提醒",
                agent_id="agent-1",
                frequency="once",
                once_date=date(2026, 11, 23),
                run_time="08:30",
                timezone="Asia/Shanghai",
            ),
            now_utc=now,
        )
        expiring_task = await service.create(
            owner,
            ScheduledTaskCreateInput(
                name="即将过期任务",
                prompt="检查库存",
                agent_id="agent-1",
                frequency="daily",
                run_time="08:30",
                timezone="Asia/Shanghai",
                expires_on=date(2026, 11, 23),
            ),
            now_utc=now,
        )
        dispatched_due = await service.poll_due_tasks(
            now_utc=datetime(2026, 11, 23, 0, 30, tzinfo=UTC)
        )
        assert dispatched_due == 2
        assert (await service.get(once_task.id, owner.identity)).status == "completed"
        assert (await service.get(once_task.id, owner.identity)).next_run_at is None
        assert (await service.get(expiring_task.id, owner.identity)).status == "expired"
        assert (await service.get(expiring_task.id, owner.identity)).next_run_at is None

        # Finish active runs on once_task/expiring_task and clean up to test caps cleanly
        for t in list((await service.list(owner.identity)).items):
            await service.delete(t.id, owner.identity)

        # 8. Per-user active cap (10) and total cap (20)
        created_ids: list[str] = []
        for idx in range(MAX_ACTIVE_SCHEDULED_TASKS_PER_USER):
            item = await service.create(
                owner,
                ScheduledTaskCreateInput(
                    name=f"活跃任务-{idx}",
                    prompt="执行",
                    agent_id="agent-1",
                    run_time="09:00",
                ),
                now_utc=now,
            )
            created_ids.append(item.id)

        with pytest.raises(ControlError) as active_cap:
            await service.create(
                owner,
                ScheduledTaskCreateInput(
                    name="第11个活跃任务",
                    prompt="执行",
                    agent_id="agent-1",
                    run_time="09:00",
                ),
                now_utc=now,
            )
        assert active_cap.value.status == 422
        assert active_cap.value.code == "scheduled_task_active_limit_exceeded"

        # Pause them and create up to MAX_SCHEDULED_TASKS_PER_USER (20)
        for tid in created_ids:
            await service.update(tid, owner, ScheduledTaskUpdateInput(enabled=False), now_utc=now)
        for idx in range(MAX_ACTIVE_SCHEDULED_TASKS_PER_USER, MAX_SCHEDULED_TASKS_PER_USER):
            item = await service.create(
                owner,
                ScheduledTaskCreateInput(
                    name=f"补充任务-{idx}",
                    prompt="执行",
                    agent_id="agent-1",
                    run_time="09:00",
                ),
                now_utc=now,
            )
            await service.update(
                item.id, owner, ScheduledTaskUpdateInput(enabled=False), now_utc=now
            )

        with pytest.raises(ControlError) as total_cap:
            await service.create(
                owner,
                ScheduledTaskCreateInput(
                    name="第21个任务",
                    prompt="执行",
                    agent_id="agent-1",
                    run_time="09:00",
                ),
                now_utc=now,
            )
        assert total_cap.value.status == 422
        assert total_cap.value.code == "scheduled_task_limit_exceeded"

    with (
        patch(
            "eap_api.schedule_service.resolve_agent_for_principal",
            new=AsyncMock(return_value={"id": "agent-1", "models": ["m-1"]}),
        ),
        patch(
            "eap_api.schedule_service.select_agent_model", new=AsyncMock(return_value={"id": "m-1"})
        ),
        patch(
            "eap_api.schedule_service.resolve_principal",
            new=AsyncMock(return_value=owner),
        ),
        patch(
            "eap_api.schedule_service.accessible_agent_ids", new=AsyncMock(return_value={"agent-1"})
        ),
    ):
        asyncio.run(check())


def test_scheduled_task_routes_http_and_no_store() -> None:
    db = _FakeScheduleDB()
    store = _make_store(db)
    principal = _make_principal("t1", "u1")

    async def fake_submit(
        session_id: str,
        caller: Principal,
        message: str,
        key: str,
        retry_of: str | None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        return {"id": "chat-run-http-1"}

    service = ScheduleService(store, submit_run=fake_submit)
    app = create_app()
    app.dependency_overrides[get_principal] = lambda: principal

    with (
        patch(
            "eap_api.schedule_service.resolve_agent_for_principal",
            new=AsyncMock(return_value={"id": "agent-1", "models": ["m-1"]}),
        ),
        patch(
            "eap_api.schedule_service.select_agent_model", new=AsyncMock(return_value={"id": "m-1"})
        ),
        patch(
            "eap_api.schedule_service.accessible_agent_ids", new=AsyncMock(return_value={"agent-1"})
        ),
        TestClient(app) as client,
    ):
        # 503 when service unavailable
        unavailable = client.get("/api/v1/scheduled-tasks")
        assert unavailable.status_code == 503
        assert unavailable.headers.get("cache-control") == "no-store"

        app.state.schedules = service

        # 422 validation error on blank name / missing weekly day
        bad_name = client.post(
            "/api/v1/scheduled-tasks",
            json={"name": "   ", "prompt": "测试", "agent_id": "agent-1", "run_time": "09:00"},
        )
        assert bad_name.status_code == 422
        assert bad_name.headers.get("cache-control") == "no-store"

        bad_weekly = client.post(
            "/api/v1/scheduled-tasks",
            json={
                "name": "每周任务",
                "prompt": "测试",
                "agent_id": "agent-1",
                "frequency": "weekly",
                "run_time": "09:00",
            },
        )
        assert bad_weekly.status_code == 422

        # 201 Create
        created = client.post(
            "/api/v1/scheduled-tasks",
            json={
                "name": "每日晨报",
                "prompt": "总结昨日销售数据",
                "agent_id": "agent-1",
                "model_id": "m-1",
                "frequency": "daily",
                "run_time": "09:00",
                "timezone": "Asia/Shanghai",
                "expires_on": "2099-12-31",
            },
        )
        assert created.status_code == 201
        assert created.headers.get("cache-control") == "no-store"
        task_id = created.json()["id"]
        assert created.json()["status"] == "active"

        # 200 List
        listed = client.get("/api/v1/scheduled-tasks")
        assert listed.status_code == 200
        assert listed.headers.get("cache-control") == "no-store"
        assert listed.json()["active_count"] == 1
        assert len(listed.json()["items"]) == 1

        # 200 Get
        fetched = client.get(f"/api/v1/scheduled-tasks/{task_id}")
        assert fetched.status_code == 200
        assert fetched.headers.get("cache-control") == "no-store"
        assert fetched.json()["name"] == "每日晨报"

        # 200 Patch
        patched = client.patch(
            f"/api/v1/scheduled-tasks/{task_id}",
            json={"name": "每日晨报 V2", "enabled": False},
        )
        assert patched.status_code == 200
        assert patched.headers.get("cache-control") == "no-store"
        assert patched.json()["name"] == "每日晨报 V2"
        assert patched.json()["status"] == "paused"

        # 202 Trigger manual run
        triggered = client.post(f"/api/v1/scheduled-tasks/{task_id}/run")
        assert triggered.status_code == 202
        assert triggered.headers.get("cache-control") == "no-store"
        run_id = triggered.json()["id"]
        assert triggered.json()["trigger_kind"] == "manual"

        # 200 List runs
        runs_resp = client.get(f"/api/v1/scheduled-tasks/{task_id}/runs")
        assert runs_resp.status_code == 200
        assert runs_resp.headers.get("cache-control") == "no-store"
        assert len(runs_resp.json()) == 1

        # Mark terminal -> has_unread=True, then POST /read -> has_unread=False
        asyncio.run(service.sync_run_terminal(run_id, status="succeeded", output_text="汇总完成"))
        read_resp = client.post(f"/api/v1/scheduled-tasks/{task_id}/read")
        assert read_resp.status_code == 200
        assert read_resp.headers.get("cache-control") == "no-store"
        assert read_resp.json()["has_unread"] is False

        # 204 Delete
        deleted = client.delete(f"/api/v1/scheduled-tasks/{task_id}")
        assert deleted.status_code == 204
        assert deleted.headers.get("cache-control") == "no-store"
        assert client.get(f"/api/v1/scheduled-tasks/{task_id}").status_code == 404


def test_run_manager_scheduled_mode_strips_tools_and_followup_promotes_session() -> None:
    db = _FakeScheduleDB()
    store = _make_store(db)
    settings = Settings(
        environment="test",
        resource_key=SecretStr(Fernet.generate_key().decode("ascii")),
    )
    manager = RunManager(store, settings)
    principal = _make_principal("t1", "u1")

    encrypted_key = seal(settings, SecretStr("sk-offline-test"))
    selected_agent: dict[str, Any] = {
        "id": "agent-1",
        "version": 1,
        "config": {
            "prompt": "你是企业助手",
            "limits": {},
            "skills": [],
            "ui_components": [],
        },
        "tool_refs": [
            VersionRef(id="builtin:calculator", version=1),
            VersionRef(id="builtin:ask_user_question", version=1),
            VersionRef(id="builtin:local_workspace", version=1),
        ],
    }
    selected_model = {
        "id": "m-1",
        "version": 1,
        "encrypted_key": encrypted_key,
        "config": {
            "base_url": "https://api.deepseek.com/v1",
            "provider": "deepseek",
            "model_name": "deepseek-chat",
            "vision": False,
        },
    }

    async def check() -> None:
        session = await store.create_session(
            principal.identity,
            title="晨报 · 11-23 09:00",
            agent_id="agent-1",
            scheduled_task_id="task-1",
            promoted_to_history=False,
        )
        sid = str(session["id"])
        assert session["promoted_to_history"] is False
        assert await store.list_sessions(principal.identity) == []

        # 1. scheduled_mode=True strips builtin:ask_user_question and builtin:local_workspace
        sched_run = await manager.submit(
            sid,
            principal,
            "执行定时任务",
            "sched:run-1",
            None,
            scheduled_mode=True,
            scheduled_task_id="task-1",
            scheduled_task_run_id="task-run-1",
        )
        tool_ids = [ref["id"] for ref in sched_run["snapshot"]["tool_refs"]]
        assert tool_ids == ["builtin:calculator"]
        assert sched_run["snapshot"]["scheduled_task_id"] == "task-1"
        assert sched_run["snapshot"]["scheduled_task_run_id"] == "task-run-1"
        assert (await store.session(sid, principal.identity))["promoted_to_history"] is False

        # Finish scheduled run so a follow-up run can be submitted
        db.chat_runs[0]["status"] = "succeeded"

        # 2. Normal user follow-up (scheduled_mode=False) promotes session to history
        followup_run = await manager.submit(
            sid,
            principal,
            "请展开第二点细节",
            "user:followup-1",
            None,
            scheduled_mode=False,
        )
        followup_tool_ids = [ref["id"] for ref in followup_run["snapshot"]["tool_refs"]]
        assert "builtin:ask_user_question" in followup_tool_ids
        assert "builtin:local_workspace" not in followup_tool_ids
        assert (await store.session(sid, principal.identity))["promoted_to_history"] is True
        assert len(await store.list_sessions(principal.identity)) == 1

        await manager.close()

    with (
        patch(
            "eap_api.run_manager.resolve_agent_for_principal",
            new=AsyncMock(return_value=selected_agent),
        ),
        patch(
            "eap_api.run_manager.select_agent_model",
            new=AsyncMock(return_value=selected_model),
        ),
    ):
        asyncio.run(check())
