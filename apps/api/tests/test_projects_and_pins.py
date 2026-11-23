"""Offline unit and route tests for V2-24 chat project folders and session pinning."""

from __future__ import annotations

import asyncio
import re
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from eap_api.control_errors import ControlError
from eap_api.identity import Principal
from eap_api.identity_auth import get_principal
from eap_api.main import create_app
from eap_api.project_service import (
    MAX_PROJECTS_PER_USER,
    ChatProjectCreateInput,
    ChatProjectUpdateInput,
    ProjectService,
    format_project_instructions_for_system_prompt,
)
from eap_api.session_routes import get_store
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


def _ilike_matches(text: str, pattern: str) -> bool:
    regex_parts = ["^"]
    idx = 0
    while idx < len(pattern):
        ch = pattern[idx]
        if ch == "\\" and idx + 1 < len(pattern):
            regex_parts.append(re.escape(pattern[idx + 1]))
            idx += 2
        elif ch == "%":
            regex_parts.append(".*")
            idx += 1
        elif ch == "_":
            regex_parts.append(".")
            idx += 1
        else:
            regex_parts.append(re.escape(ch))
            idx += 1
    regex_parts.append("$")
    return re.match("".join(regex_parts), text, re.IGNORECASE | re.DOTALL) is not None


@dataclass
class _FakeProjectAndSessionDB:
    projects: list[dict[str, Any]] = field(default_factory=_empty_rows)
    sessions: list[dict[str, Any]] = field(default_factory=_empty_rows)
    tick: int = 0

    def _next_now(self) -> datetime:
        self.tick += 1
        return datetime(2026, 11, 22, 10, 0, tzinfo=UTC) + timedelta(seconds=self.tick)

    def _session_count(self, project_id: str, tenant_id: str, user_id: str) -> int:
        return sum(
            1
            for s in self.sessions
            if s.get("project_id") == project_id
            and s["tenant_id"] == tenant_id
            and s["user_id"] == user_id
            and s.get("archived_at") is None
        )

    async def execute(self, sql: str, params: tuple[Any, ...] = ()) -> _FakeCursor:
        norm = " ".join(sql.split())
        now = self._next_now()

        # ProjectService queries
        if norm.startswith("SELECT COUNT(*) AS cnt FROM chat_projects"):
            tenant_id, user_id = params
            cnt = sum(
                1 for p in self.projects if p["tenant_id"] == tenant_id and p["user_id"] == user_id
            )
            return _FakeCursor([{"cnt": cnt}])

        if norm.startswith("INSERT INTO chat_projects("):
            project_id, tenant_id, user_id, name, description, instructions, icon, color = params
            row: dict[str, Any] = {
                "id": project_id,
                "tenant_id": tenant_id,
                "user_id": user_id,
                "name": name,
                "description": description,
                "instructions": instructions,
                "icon": icon,
                "color": color,
                "created_at": now,
                "updated_at": now,
            }
            self.projects.append(row)
            return _FakeCursor([dict(row)], rowcount=1)

        if "FROM chat_projects p LEFT JOIN chat_sessions s" in norm:
            if "WHERE p.id = %s AND p.tenant_id = %s AND p.user_id = %s" in norm:
                project_id, tenant_id, user_id = params
                rows = [
                    {**p, "session_count": self._session_count(p["id"], tenant_id, user_id)}
                    for p in self.projects
                    if p["id"] == project_id
                    and p["tenant_id"] == tenant_id
                    and p["user_id"] == user_id
                ]
                return _FakeCursor(rows)
            tenant_id, user_id, limit = params
            rows = [
                {**p, "session_count": self._session_count(p["id"], tenant_id, user_id)}
                for p in self.projects
                if p["tenant_id"] == tenant_id and p["user_id"] == user_id
            ]
            rows.sort(key=lambda r: (r["updated_at"], r["created_at"]), reverse=True)
            return _FakeCursor(rows[: int(limit)])

        if norm.startswith(
            "SELECT * FROM chat_projects WHERE id=%s AND tenant_id=%s AND user_id=%s"
        ):
            project_id, tenant_id, user_id = params
            rows = [
                dict(p)
                for p in self.projects
                if p["id"] == project_id and p["tenant_id"] == tenant_id and p["user_id"] == user_id
            ]
            return _FakeCursor(rows)

        if norm.startswith(
            "SELECT id FROM chat_projects WHERE id=%s AND tenant_id=%s AND user_id=%s"
        ):
            project_id, tenant_id, user_id = params
            rows = [
                {"id": p["id"]}
                for p in self.projects
                if p["id"] == project_id and p["tenant_id"] == tenant_id and p["user_id"] == user_id
            ]
            return _FakeCursor(rows)

        if norm.startswith("UPDATE chat_projects SET name=%s"):
            name, description, instructions, icon, color, project_id, tenant_id, user_id = params
            for p in self.projects:
                if (
                    p["id"] == project_id
                    and p["tenant_id"] == tenant_id
                    and p["user_id"] == user_id
                ):
                    p.update(
                        {
                            "name": name,
                            "description": description,
                            "instructions": instructions,
                            "icon": icon,
                            "color": color,
                            "updated_at": now,
                        }
                    )
                    return _FakeCursor([], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("UPDATE chat_projects SET updated_at=now() WHERE id=%s"):
            (project_id,) = params
            for p in self.projects:
                if p["id"] == project_id:
                    p["updated_at"] = now
                    return _FakeCursor([], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("DELETE FROM chat_projects WHERE id=%s"):
            project_id, tenant_id, user_id = params
            before = len(self.projects)
            self.projects = [
                p
                for p in self.projects
                if not (
                    p["id"] == project_id
                    and p["tenant_id"] == tenant_id
                    and p["user_id"] == user_id
                )
            ]
            return _FakeCursor([], rowcount=before - len(self.projects))

        if norm.startswith("SELECT p.id, p.name, p.instructions FROM chat_sessions s"):
            session_id, tenant_id, user_id = params
            for s in self.sessions:
                if (
                    s["id"] == session_id
                    and s["tenant_id"] == tenant_id
                    and s["user_id"] == user_id
                ):
                    pid = s.get("project_id")
                    if pid is None:
                        return _FakeCursor([])
                    for p in self.projects:
                        if (
                            p["id"] == pid
                            and p["tenant_id"] == tenant_id
                            and p["user_id"] == user_id
                        ):
                            return _FakeCursor(
                                [
                                    {
                                        "id": p["id"],
                                        "name": p["name"],
                                        "instructions": p["instructions"],
                                    }
                                ]
                            )
            return _FakeCursor([])

        # ChatStore queries
        if norm.startswith("INSERT INTO chat_sessions("):
            session_id, tenant_id, user_id, thread_id, title, agent_id, project_id = params
            s_row: dict[str, Any] = {
                "id": session_id,
                "tenant_id": tenant_id,
                "user_id": user_id,
                "thread_id": thread_id,
                "title": title,
                "agent_id": agent_id,
                "project_id": project_id,
                "pinned_at": None,
                "archived_at": None,
                "created_at": now,
                "updated_at": now,
            }
            self.sessions.append(s_row)
            return _FakeCursor([dict(s_row)], rowcount=1)

        if norm.startswith("SELECT *, CASE WHEN archived_at IS NULL THEN 'regular'"):
            if "AND title ILIKE %s" in norm:
                tenant_id, user_id, pattern, limit, offset = params
                matched = [
                    s
                    for s in self.sessions
                    if s["tenant_id"] == tenant_id
                    and s["user_id"] == user_id
                    and _ilike_matches(str(s["title"]), str(pattern))
                ]
            else:
                tenant_id, user_id, limit, offset = params
                matched = [
                    s
                    for s in self.sessions
                    if s["tenant_id"] == tenant_id and s["user_id"] == user_id
                ]
            rows = [
                {
                    **s,
                    "status": "regular" if s.get("archived_at") is None else "archived",
                }
                for s in matched
            ]

            def _pin_sort_key(row: dict[str, Any]) -> float:
                pinned_val = row.get("pinned_at")
                return pinned_val.timestamp() if isinstance(pinned_val, datetime) else float("-inf")

            rows.sort(key=lambda r: str(r["id"]), reverse=True)
            rows.sort(key=lambda r: r["updated_at"], reverse=True)
            rows.sort(key=_pin_sort_key, reverse=True)
            start = max(0, int(offset))
            end = start + max(1, min(200, int(limit)))
            return _FakeCursor(rows[start:end])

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

        if norm.startswith("UPDATE chat_sessions SET project_id=NULL WHERE project_id=%s"):
            project_id, tenant_id, user_id = params
            count = 0
            for s in self.sessions:
                if (
                    s.get("project_id") == project_id
                    and s["tenant_id"] == tenant_id
                    and s["user_id"] == user_id
                ):
                    s["project_id"] = None
                    count += 1
            return _FakeCursor([], rowcount=count)

        if norm.startswith("UPDATE chat_sessions SET title=%s, project_id=%s"):
            next_title, next_project, session_id, tenant_id, user_id = params
            for s in self.sessions:
                if (
                    s["id"] == session_id
                    and s["tenant_id"] == tenant_id
                    and s["user_id"] == user_id
                ):
                    s["title"] = next_title
                    s["project_id"] = next_project
                    if "pinned_at=COALESCE(pinned_at, now())" in norm:
                        if s.get("pinned_at") is None:
                            s["pinned_at"] = now
                    elif "pinned_at=NULL" in norm:
                        s["pinned_at"] = None
                    if "updated_at=now()" in norm:
                        s["updated_at"] = now
                    return _FakeCursor([dict(s)], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("SELECT 1 FROM chat_runs WHERE session_id=%s"):
            return _FakeCursor([])

        if norm.startswith("SELECT 1 FROM artifact_jobs WHERE session_id=%s"):
            return _FakeCursor([])

        if norm.startswith("UPDATE chat_sessions SET archived_at=now(), pinned_at=NULL"):
            (session_id,) = params
            for s in self.sessions:
                if s["id"] == session_id:
                    s["archived_at"] = now
                    s["pinned_at"] = None
                    s["updated_at"] = now
                    return _FakeCursor([dict(s)], rowcount=1)
            return _FakeCursor([], rowcount=0)

        if norm.startswith("UPDATE chat_sessions SET archived_at=NULL"):
            session_id, tenant_id, user_id = params
            for s in self.sessions:
                if (
                    s["id"] == session_id
                    and s["tenant_id"] == tenant_id
                    and s["user_id"] == user_id
                ):
                    s["archived_at"] = None
                    s["updated_at"] = now
                    return _FakeCursor([dict(s)], rowcount=1)
            return _FakeCursor([], rowcount=0)

        raise AssertionError(f"Unexpected SQL: {norm}")

    @asynccontextmanager
    async def transaction(self) -> AsyncGenerator[_FakeProjectAndSessionDB, None]:
        yield self


class _FakePool:
    def __init__(self, db: _FakeProjectAndSessionDB) -> None:
        self.db = db

    @asynccontextmanager
    async def connection(self) -> AsyncGenerator[_FakeProjectAndSessionDB, None]:
        yield self.db


def _make_store(db: _FakeProjectAndSessionDB) -> ChatStore:
    store = ChatStore.__new__(ChatStore)
    store.pool = _FakePool(db)  # type: ignore[assignment]
    return store


def test_format_project_instructions_for_system_prompt() -> None:
    assert format_project_instructions_for_system_prompt(None) == ""
    assert (
        format_project_instructions_for_system_prompt({"name": "项目A", "instructions": ""}) == ""
    )
    assert (
        format_project_instructions_for_system_prompt({"name": "项目A", "instructions": "   \n  "})
        == ""
    )

    formatted = format_project_instructions_for_system_prompt(
        {"name": "华东供应链", "instructions": "回答结论先行并使用 Markdown 表格。"}
    )
    assert "华东供应链" in formatted
    assert "回答结论先行并使用 Markdown 表格。" in formatted


def test_project_input_validation() -> None:
    with pytest.raises(ValidationError):
        ChatProjectCreateInput(name="   ")
    with pytest.raises(ValidationError):
        ChatProjectCreateInput(name="测试", icon="unknown_icon")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        ChatProjectCreateInput(name="测试", color="neon")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        ChatProjectUpdateInput(name=" \t ")

    valid = ChatProjectCreateInput(name="  Q4 营收复盘  ", icon="chart", color="emerald")
    assert valid.name == "Q4 营收复盘"
    assert valid.icon == "chart"
    assert valid.color == "emerald"


def test_project_service_crud_counts_isolation_limit_and_safe_delete() -> None:
    db = _FakeProjectAndSessionDB()
    store = _make_store(db)
    service = ProjectService(store)
    owner = Identity(tenant_id="tenant-a", user_id="user-1")
    other_user = Identity(tenant_id="tenant-a", user_id="user-2")
    other_tenant = Identity(tenant_id="tenant-b", user_id="user-1")

    async def check() -> None:
        created = await service.create(
            owner,
            ChatProjectCreateInput(
                name="  华东渠道复盘  ",
                description="  Q4 渠道总结  ",
                instructions="  结论先行，金额保留两位小数  ",
                icon="chart",
                color="emerald",
            ),
        )
        assert created.name == "华东渠道复盘"
        assert created.description == "Q4 渠道总结"
        assert created.instructions == "结论先行，金额保留两位小数"
        assert created.icon == "chart"
        assert created.color == "emerald"
        assert created.session_count == 0

        # Add two active sessions and one archived session to verify session_count excludes archived.
        s1 = await store.create_session(owner, "活跃会话 1", None, project_id=created.id)
        s2 = await store.create_session(owner, "活跃会话 2", None, project_id=created.id)
        s_arch = await store.create_session(owner, "归档会话", None, project_id=created.id)
        await store.archive_session(s_arch["id"], owner)

        listed = await service.list(owner)
        assert len(listed) == 1
        assert listed[0].session_count == 2

        # Update name, description, instructions, icon, color.
        updated = await service.update(
            created.id,
            owner,
            ChatProjectUpdateInput(
                name="华东供应链专项",
                description="更新简介",
                instructions="统一用要点列表输出",
                icon="rocket",
                color="violet",
            ),
        )
        assert updated.name == "华东供应链专项"
        assert updated.description == "更新简介"
        assert updated.instructions == "统一用要点列表输出"
        assert updated.icon == "rocket"
        assert updated.color == "violet"
        assert updated.session_count == 2

        # Partial update preserves unmodified fields.
        partial = await service.update(
            created.id,
            owner,
            ChatProjectUpdateInput(name="华东供应链专项 V2"),
        )
        assert partial.name == "华东供应链专项 V2"
        assert partial.instructions == "统一用要点列表输出"
        assert partial.icon == "rocket"

        # Tenant and user isolation -> 404 project_not_found.
        for intruder in (other_user, other_tenant):
            assert await service.list(intruder) == []
            with pytest.raises(ControlError) as err_get:
                await service.get(created.id, intruder)
            assert err_get.value.status == 404
            assert err_get.value.code == "project_not_found"

            with pytest.raises(ControlError) as err_upd:
                await service.update(created.id, intruder, ChatProjectUpdateInput(name="越权"))
            assert err_upd.value.status == 404
            assert err_upd.value.code == "project_not_found"

            with pytest.raises(ControlError) as err_del:
                await service.delete(created.id, intruder)
            assert err_del.value.status == 404
            assert err_del.value.code == "project_not_found"

        # Verify for_session returns project instructions for member session.
        proj_ctx = await service.for_session(s1["id"], owner)
        assert proj_ctx is not None
        assert proj_ctx["name"] == "华东供应链专项 V2"
        assert proj_ctx["instructions"] == "统一用要点列表输出"

        # Safe delete sets project_id=NULL and preserves sessions.
        await service.delete(created.id, owner)
        assert await service.list(owner) == []
        retained_1 = await store.session(s1["id"], owner)
        retained_2 = await store.session(s2["id"], owner)
        assert retained_1["project_id"] is None
        assert retained_2["project_id"] is None

        # Per-user project cap of 50 raises 422 project_limit_exceeded.
        for idx in range(MAX_PROJECTS_PER_USER):
            await service.create(owner, ChatProjectCreateInput(name=f"项目-{idx}"))
        with pytest.raises(ControlError) as cap_err:
            await service.create(owner, ChatProjectCreateInput(name="第 51 个项目"))
        assert cap_err.value.status == 422
        assert cap_err.value.code == "project_limit_exceeded"

    asyncio.run(check())


def test_project_routes_http_and_no_store_header() -> None:
    db = _FakeProjectAndSessionDB()
    store = _make_store(db)
    project_service = ProjectService(store)
    app = create_app()
    principal = Principal(
        identity=Identity(tenant_id="t1", user_id="u1"),
        username="dylan",
        display_name="Dylan",
        role_ids=frozenset(),
    )
    app.dependency_overrides[get_principal] = lambda: principal

    with TestClient(app) as client:
        # 503 when service unavailable
        unavailable = client.get("/api/v1/projects")
        assert unavailable.status_code == 503
        assert unavailable.headers.get("cache-control") == "no-store"

        app.state.projects = project_service

        # Blank name -> 422
        bad_name = client.post("/api/v1/projects", json={"name": "   "})
        assert bad_name.status_code == 422
        assert bad_name.headers.get("cache-control") == "no-store"

        # Invalid icon -> 422
        bad_icon = client.post("/api/v1/projects", json={"name": "项目", "icon": "invalid"})
        assert bad_icon.status_code == 422

        # Create -> 201
        created = client.post(
            "/api/v1/projects",
            json={
                "name": "供应链优化",
                "description": "华东区域",
                "instructions": "使用 Markdown 表格汇总",
                "icon": "briefcase",
                "color": "amber",
            },
        )
        assert created.status_code == 201
        assert created.headers.get("cache-control") == "no-store"
        body = created.json()
        project_id = body["id"]
        assert body["name"] == "供应链优化"
        assert body["icon"] == "briefcase"
        assert body["color"] == "amber"

        # List -> 200
        listed = client.get("/api/v1/projects")
        assert listed.status_code == 200
        assert listed.headers.get("cache-control") == "no-store"
        assert len(listed.json()) == 1

        # Get -> 200
        fetched = client.get(f"/api/v1/projects/{project_id}")
        assert fetched.status_code == 200
        assert fetched.headers.get("cache-control") == "no-store"
        assert fetched.json()["id"] == project_id

        # Patch -> 200
        patched = client.patch(
            f"/api/v1/projects/{project_id}",
            json={"name": "供应链优化 V2", "color": "rose"},
        )
        assert patched.status_code == 200
        assert patched.headers.get("cache-control") == "no-store"
        assert patched.json()["name"] == "供应链优化 V2"
        assert patched.json()["color"] == "rose"
        assert patched.json()["instructions"] == "使用 Markdown 表格汇总"

        # Delete -> 204
        deleted = client.delete(f"/api/v1/projects/{project_id}")
        assert deleted.status_code == 204
        assert deleted.headers.get("cache-control") == "no-store"

        # Get after delete -> 404
        missing = client.get(f"/api/v1/projects/{project_id}")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "project_not_found"


def test_session_routes_project_membership_pins_and_archive() -> None:
    db = _FakeProjectAndSessionDB()
    store = _make_store(db)
    project_service = ProjectService(store)
    owner = Identity(tenant_id="t1", user_id="u1")
    other = Identity(tenant_id="t1", user_id="u2")

    own_project = asyncio.run(
        project_service.create(owner, ChatProjectCreateInput(name="我的项目"))
    )
    other_project = asyncio.run(
        project_service.create(other, ChatProjectCreateInput(name="他人项目"))
    )

    app = create_app()
    principal = Principal(
        identity=owner,
        username="dylan",
        display_name="Dylan",
        role_ids=frozenset(),
    )
    app.dependency_overrides[get_store] = lambda: store
    app.dependency_overrides[get_principal] = lambda: principal

    fake_agent = {
        "id": "agent-1",
        "name": "通用助手",
        "model_id": "m-1",
    }

    with (
        patch(
            "eap_api.session_routes.resolve_agent_for_principal",
            new=AsyncMock(return_value=fake_agent),
        ),
        patch(
            "eap_api.session_routes.select_agent_model",
            new=AsyncMock(return_value="m-1"),
        ),
        TestClient(app) as client,
    ):
        # 1. Creating a session with a cross-user project fails with 404 project_not_found.
        cross = client.post(
            "/api/v1/sessions",
            json={"title": "越权会话", "agent_id": "agent-1", "project_id": other_project.id},
        )
        assert cross.status_code == 404
        assert cross.json()["error"]["code"] == "project_not_found"

        # 2. Creating a session inside own project succeeds.
        created = client.post(
            "/api/v1/sessions",
            json={"title": "项目内首条对话", "agent_id": "agent-1", "project_id": own_project.id},
        )
        assert created.status_code == 201
        sess_data = created.json()
        sid = sess_data["id"]
        assert sess_data["project_id"] == own_project.id
        assert sess_data["pinned_at"] is None

        # 3. Rename only preserves project_id.
        renamed = client.patch(f"/api/v1/sessions/{sid}", json={"title": "  新对话标题  "})
        assert renamed.status_code == 200
        assert renamed.json()["title"] == "新对话标题"
        assert renamed.json()["project_id"] == own_project.id

        # 4. Pin session (pinned=True) sets pinned_at and preserves project_id when project_id omitted.
        pinned = client.patch(f"/api/v1/sessions/{sid}", json={"pinned": True})
        assert pinned.status_code == 200
        first_pinned_at = pinned.json()["pinned_at"]
        assert first_pinned_at is not None
        assert pinned.json()["project_id"] == own_project.id

        # Re-pinning keeps existing pinned_at via COALESCE(pinned_at, now()).
        pinned_again = client.patch(f"/api/v1/sessions/{sid}", json={"pinned": True})
        assert pinned_again.status_code == 200
        assert pinned_again.json()["pinned_at"] == first_pinned_at

        # 5. Unpin session (pinned=False) clears pinned_at.
        unpinned = client.patch(f"/api/v1/sessions/{sid}", json={"pinned": False})
        assert unpinned.status_code == 200
        assert unpinned.json()["pinned_at"] is None
        assert unpinned.json()["project_id"] == own_project.id

        # 6. Remove from project (project_id=None) clears project_id.
        removed = client.patch(f"/api/v1/sessions/{sid}", json={"project_id": None})
        assert removed.status_code == 200
        assert removed.json()["project_id"] is None

        # 7. Moving to a cross-user project returns 404.
        bad_move = client.patch(f"/api/v1/sessions/{sid}", json={"project_id": other_project.id})
        assert bad_move.status_code == 404
        assert bad_move.json()["error"]["code"] == "project_not_found"

        # 8. Move back into own project and pin it.
        moved = client.patch(
            f"/api/v1/sessions/{sid}",
            json={"project_id": own_project.id, "pinned": True},
        )
        assert moved.status_code == 200
        assert moved.json()["project_id"] == own_project.id
        assert moved.json()["pinned_at"] is not None

        # 9. Archiving automatically clears pinned_at.
        archived = client.post(f"/api/v1/sessions/{sid}/archive")
        assert archived.status_code == 200
        assert archived.json()["status"] == "archived"
        assert archived.json()["pinned_at"] is None


def test_session_routes_list_pagination_search_pinned_order_and_compat() -> None:
    db = _FakeProjectAndSessionDB()
    store = _make_store(db)
    owner = Identity(tenant_id="t1", user_id="u1")
    other = Identity(tenant_id="t1", user_id="u2")

    async def seed() -> dict[str, str]:
        s1 = await store.create_session(owner, "100% 渠道_复盘", "agent-1")
        s2 = await store.create_session(owner, "华东渠道周报", "agent-1")
        s3 = await store.create_session(owner, "华南市场分析", "agent-1")
        s4 = await store.create_session(owner, "渠道预算汇总", "agent-1")
        s5 = await store.create_session(owner, "其他日常沟通", "agent-1")
        await store.create_session(other, "他人渠道机密", "agent-1")
        # Pin s2 first, then s4 so s4 has a newer pinned_at and ranks first.
        await store.update_session(s2["id"], owner, pinned=True)
        await store.update_session(s4["id"], owner, pinned=True)
        return {
            "s1": s1["id"],
            "s2": s2["id"],
            "s3": s3["id"],
            "s4": s4["id"],
            "s5": s5["id"],
        }

    ids = asyncio.run(seed())
    expected_full_order = [ids["s4"], ids["s2"], ids["s5"], ids["s3"], ids["s1"]]

    app = create_app()
    principal = Principal(
        identity=owner,
        username="dylan",
        display_name="Dylan",
        role_ids=frozenset(),
    )
    app.dependency_overrides[get_store] = lambda: store
    app.dependency_overrides[get_principal] = lambda: principal

    fake_agent = {
        "id": "agent-1",
        "name": "通用助手",
        "model_id": "m-1",
    }

    with (
        patch(
            "eap_api.session_routes.resolve_agent_for_principal",
            new=AsyncMock(return_value=fake_agent),
        ),
        TestClient(app) as client,
    ):
        # 1. Default listing without query params returns pinned first, then updated_at desc.
        default_resp = client.get("/api/v1/sessions")
        assert default_resp.status_code == 200
        assert [item["id"] for item in default_resp.json()] == expected_full_order

        # 2. Pagination with limit & offset traverses without duplicates or gaps.
        page1 = client.get("/api/v1/sessions", params={"limit": 2, "offset": 0})
        page2 = client.get("/api/v1/sessions", params={"limit": 2, "offset": 2})
        page3 = client.get("/api/v1/sessions", params={"limit": 2, "offset": 4})
        page4 = client.get("/api/v1/sessions", params={"limit": 2, "offset": 6})
        assert page1.status_code == 200
        assert [item["id"] for item in page1.json()] == expected_full_order[0:2]
        assert [item["id"] for item in page2.json()] == expected_full_order[2:4]
        assert [item["id"] for item in page3.json()] == expected_full_order[4:5]
        assert page4.json() == []

        # 3. Fuzzy title search (q) preserves pinned-first ordering and isolates tenant/user.
        q_channel = client.get("/api/v1/sessions", params={"q": "渠道"})
        assert q_channel.status_code == 200
        assert [item["id"] for item in q_channel.json()] == [ids["s4"], ids["s2"], ids["s1"]]

        # Search combined with pagination.
        q_paged = client.get("/api/v1/sessions", params={"q": "渠道", "limit": 1, "offset": 1})
        assert q_paged.status_code == 200
        assert [item["id"] for item in q_paged.json()] == [ids["s2"]]

        # Wildcard characters '%' and '_' in q are escaped literally.
        q_percent = client.get("/api/v1/sessions", params={"q": "100%"})
        assert q_percent.status_code == 200
        assert [item["id"] for item in q_percent.json()] == [ids["s1"]]

        q_underscore = client.get("/api/v1/sessions", params={"q": "渠道_复盘"})
        assert q_underscore.status_code == 200
        assert [item["id"] for item in q_underscore.json()] == [ids["s1"]]

        # Whitespace-only q falls back to default unfiltered listing.
        q_blank = client.get("/api/v1/sessions", params={"q": "   "})
        assert q_blank.status_code == 200
        assert [item["id"] for item in q_blank.json()] == expected_full_order

        # Query parameter bounds return 422.
        assert client.get("/api/v1/sessions", params={"limit": 0}).status_code == 422
        assert client.get("/api/v1/sessions", params={"limit": 201}).status_code == 422
        assert client.get("/api/v1/sessions", params={"offset": -1}).status_code == 422

    # 4. Backward compatibility: legacy store without (limit, offset, q) signature works when omitted.
    class _LegacyStore:
        async def list_sessions(self, identity: Identity) -> list[dict[str, Any]]:
            return [
                {
                    "id": "legacy-1",
                    "tenant_id": identity.tenant_id,
                    "user_id": identity.user_id,
                    "thread_id": "thread-legacy-1",
                    "title": "旧版接口兼容会话",
                    "agent_id": None,
                    "project_id": None,
                    "pinned_at": None,
                    "status": "regular",
                    "archived_at": None,
                    "created_at": "2026-11-22T09:00:00Z",
                    "updated_at": "2026-11-22T09:00:00Z",
                }
            ]

    legacy_app = create_app()
    legacy_app.dependency_overrides[get_store] = lambda: _LegacyStore()
    legacy_app.dependency_overrides[get_principal] = lambda: principal
    with TestClient(legacy_app) as legacy_client:
        compat_resp = legacy_client.get("/api/v1/sessions")
        assert compat_resp.status_code == 200
        assert [item["id"] for item in compat_resp.json()] == ["legacy-1"]
