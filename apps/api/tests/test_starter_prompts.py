"""Tests for per-Agent starter prompts configuration and public catalog projection."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient

from eap_api.admin_auth import require_admin
from eap_api.chat_contract import PublicAgentView, StarterPrompt
from eap_api.config import Settings, get_settings
from eap_api.control_agents import AgentDraft, AgentVersion
from eap_api.identity import Principal
from eap_api.identity_auth import get_principal
from eap_api.main import create_app
from eap_api.store import Identity
from eap_api.store_dependencies import get_store


class _FakeCursor:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self._rows = rows

    async def fetchone(self) -> dict[str, Any] | None:
        return self._rows[0] if self._rows else None

    async def fetchall(self) -> list[dict[str, Any]]:
        return list(self._rows)


def _unwrap_jsonb(value: Any) -> Any:
    return getattr(value, "obj", value)


@dataclass
class _FakeAgentDB:
    agents: dict[str, dict[str, Any]] = field(default_factory=dict[str, dict[str, Any]])
    versions: list[dict[str, Any]] = field(default_factory=list[dict[str, Any]])
    memberships: set[tuple[str, str, str]] = field(default_factory=set[tuple[str, str, str]])
    grants: set[tuple[str, str, str]] = field(default_factory=set[tuple[str, str, str]])
    models: dict[str, dict[str, Any]] = field(
        default_factory=lambda: {
            "model-1": {
                "id": "model-1",
                "display_name": "测试推理模型",
                "enabled": True,
                "version": 1,
                "config": {
                    "base_url": "https://api.example.com/v1",
                    "provider": "openai-compatible",
                    "model_name": "test-model",
                    "purpose": "inference",
                    "vision": False,
                },
            }
        }
    )

    def grant(self, agent_id: str) -> None:
        self.grants.add((get_settings().identity_tenant_id, "operator", agent_id))

    async def execute(self, sql: Any, params: tuple[Any, ...] = ()) -> _FakeCursor:
        text = str(sql)
        if "FROM identity_user_roles ur" in text:
            tenant, user, value = params
            roles = {r for t, u, r in self.memberships if (t, u) == (tenant, user)}
            ids = {a for t, r, a in self.grants if t == tenant and r in roles}
            if text.startswith("SELECT 1"):
                return _FakeCursor([{"granted": 1}] if value in ids else [])
            return _FakeCursor(
                [{"agent_id": a} for a in ids if self.agents[a]["published_version"] is not None]
            )

        if "INSERT INTO control_agents(" in text:
            agent_id, model_id, draft_jsonb, enabled = params
            now = datetime(2026, 11, 26, 15, 0, tzinfo=UTC)
            self.agents[agent_id] = {
                "id": agent_id,
                "draft_model_id": model_id,
                "draft": _unwrap_jsonb(draft_jsonb),
                "enabled": enabled,
                "published_version": None,
                "revision_seq": 0,
                "updated_at": now,
            }
            return _FakeCursor([])

        if "UPDATE control_agents SET draft_model_id=" in text:
            model_id, draft_jsonb, enabled, agent_id = params
            agent = self.agents.get(agent_id)
            if agent is None:
                return _FakeCursor([])
            agent["draft_model_id"] = model_id
            agent["draft"] = _unwrap_jsonb(draft_jsonb)
            agent["enabled"] = enabled
            agent["updated_at"] = datetime(2026, 11, 26, 15, 1, tzinfo=UTC)
            return _FakeCursor([dict(agent)])

        if "SELECT * FROM control_agents WHERE id=%s" in text:
            agent = self.agents.get(params[0])
            return _FakeCursor([dict(agent)] if agent else [])

        if text.startswith("SELECT a.*,v.config AS published_config"):
            agent = self.agents.get(params[0])
            if agent is None:
                return _FakeCursor([])
            config = next(
                (
                    v["config"]
                    for v in self.versions
                    if v["agent_id"] == agent["id"] and v["version"] == agent["published_version"]
                ),
                None,
            )
            return _FakeCursor([{**agent, "published_config": config}])

        if "SELECT published_version FROM control_agents WHERE id=%s" in text:
            agent = self.agents.get(params[0])
            if agent is None:
                return _FakeCursor([])
            return _FakeCursor([{"published_version": agent["published_version"]}])

        if "SELECT id FROM control_models WHERE id=ANY" in text:
            return _FakeCursor([{"id": mid} for mid in params[0] if mid in self.models])

        if (
            "FROM control_models m JOIN control_model_versions v" in text
            and "WHERE m.id=%s" in text
        ):
            model_id = params[0]
            model = self.models.get(model_id)
            return _FakeCursor([dict(model)] if model else [])

        if "INSERT INTO control_agent_versions(" in text:
            agent_id, version, model_id, model_version, config_jsonb = params
            row = {
                "agent_id": agent_id,
                "version": version,
                "model_id": model_id,
                "model_version": model_version,
                "config": _unwrap_jsonb(config_jsonb),
                "created_at": datetime(2026, 11, 26, 15, 2, tzinfo=UTC),
            }
            self.versions.append(row)
            return _FakeCursor([])

        if "UPDATE control_agents SET published_version=%s,revision_seq=%s,draft=%s" in text:
            version, revision_seq, draft_jsonb, agent_id = params
            agent = self.agents[agent_id]
            agent["published_version"] = version
            agent["revision_seq"] = revision_seq
            agent["draft"] = _unwrap_jsonb(draft_jsonb)
            return _FakeCursor([])

        if "SELECT * FROM control_agent_versions WHERE agent_id=%s AND version=%s" in text:
            agent_id, version = params
            matches = [
                dict(v)
                for v in self.versions
                if v["agent_id"] == agent_id and v["version"] == version
            ]
            return _FakeCursor(matches)

        if "SELECT a.id,v.config->>'name' AS name" in text:
            rows: list[dict[str, Any]] = []
            for agent in self.agents.values():
                if (
                    agent["id"] not in params[0]
                    or not agent["enabled"]
                    or agent["published_version"] is None
                ):
                    continue
                ver = next(
                    (
                        v
                        for v in self.versions
                        if v["agent_id"] == agent["id"]
                        and v["version"] == agent["published_version"]
                    ),
                    None,
                )
                if ver is None:
                    continue
                rows.append(
                    {
                        "id": agent["id"],
                        "name": ver["config"]["name"],
                        "description": ver["config"].get("description", ""),
                        "published_version": agent["published_version"],
                    }
                )
            rows.sort(key=lambda r: (r["name"], r["id"]))
            return _FakeCursor(rows)

        if "SELECT a.id,a.enabled,a.published_version,v.version,v.config" in text:
            version, agent_id = params
            agent = self.agents.get(agent_id)
            if agent is None:
                return _FakeCursor([])
            ver = next(
                (v for v in self.versions if v["agent_id"] == agent_id and v["version"] == version),
                None,
            )
            if ver is None:
                return _FakeCursor([])
            return _FakeCursor(
                [
                    {
                        "id": agent["id"],
                        "enabled": agent["enabled"],
                        "published_version": agent["published_version"],
                        "version": ver["version"],
                        "config": ver["config"],
                        "model_id": ver["model_id"],
                        "model_version": ver["model_version"],
                    }
                ]
            )

        if "SELECT m.id,m.display_name AS name,m.enabled,refs.version" in text:
            model_id, version = params[0], params[1]
            model = self.models.get(model_id)
            if model is None:
                return _FakeCursor([])
            return _FakeCursor(
                [
                    {
                        "id": model["id"],
                        "name": model["display_name"],
                        "enabled": model["enabled"],
                        "version": version,
                        "vision": bool(model["config"].get("vision", False)),
                    }
                ]
            )

        raise AssertionError(f"Unexpected SQL in test: {text}")


class _FakeConn:
    def __init__(self, db: _FakeAgentDB) -> None:
        self._db = db

    async def execute(self, sql: Any, params: tuple[Any, ...] = ()) -> _FakeCursor:
        return await self._db.execute(sql, params)

    @asynccontextmanager
    async def transaction(self) -> AsyncGenerator[None]:
        yield


class _FakePool:
    def __init__(self, db: _FakeAgentDB) -> None:
        self._db = db

    @asynccontextmanager
    async def connection(self) -> AsyncGenerator[_FakeConn]:
        yield _FakeConn(self._db)


class _FakeStore:
    def __init__(self, db: _FakeAgentDB) -> None:
        self.pool = _FakePool(db)


def _make_client(db: _FakeAgentDB) -> TestClient:
    app = create_app(Settings.model_construct(environment="test", chat_enabled=False))
    fake_store = _FakeStore(db)
    principal = Principal(
        identity=Identity(get_settings().identity_tenant_id, "user-1"),
        username="operator",
        display_name="操作员",
        role_ids=frozenset({"operator"}),
    )
    db.memberships.add((principal.identity.tenant_id, principal.identity.user_id, "operator"))
    app.dependency_overrides[get_store] = lambda: fake_store
    app.dependency_overrides[require_admin] = lambda: "admin"
    app.dependency_overrides[get_principal] = lambda: principal
    return TestClient(app)


def _valid_draft(starter_prompts: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    draft: dict[str, Any] = {
        "name": "生产助手",
        "description": "协助查询排程与工单",
        "prompt": "你是企业工作助手。",
        "model_id": "model-1",
    }
    if starter_prompts is not None:
        draft["starter_prompts"] = starter_prompts
    return draft


def test_draft_save_publish_and_public_catalog_uses_published_starter_prompts() -> None:
    db = _FakeAgentDB()
    v1_prompts = [
        {
            "title": "查看工单进度",
            "label": "MES · 工序与负责人",
            "prompt": "查询工单 WO-001 的进度。",
        },
        {
            "title": "排程概览",
            "prompt": "列出今日产线排程。",
        },
    ]
    v2_prompts = [
        {
            "title": "质量异常统计",
            "label": "按产线汇总",
            "prompt": "统计本周各产线的质量异常次数。",
        }
    ]

    with _make_client(db) as client:
        created = client.post(
            "/api/v1/admin/agents",
            json={"enabled": True, "draft": _valid_draft(v1_prompts)},
        )
        assert created.status_code == 201
        agent_id = created.json()["id"]
        assert created.json()["draft"]["starter_prompts"] == [
            {
                "title": "查看工单进度",
                "label": "MES · 工序与负责人",
                "prompt": "查询工单 WO-001 的进度。",
            },
            {
                "title": "排程概览",
                "label": "",
                "prompt": "列出今日产线排程。",
            },
        ]

        # Unpublished agent does not appear in public catalog.
        assert client.get("/api/v1/agents").json() == []

        published_v1 = client.post(f"/api/v1/admin/agents/{agent_id}/publish")
        assert published_v1.status_code == 201
        assert client.get("/api/v1/agents").json() == []
        db.grant(agent_id)
        assert len(published_v1.json()["config"]["starter_prompts"]) == 2

        public_v1 = client.get("/api/v1/agents")
        assert public_v1.status_code == 200
        assert public_v1.json()[0]["starter_prompts"] == [
            {
                "title": "查看工单进度",
                "label": "MES · 工序与负责人",
                "prompt": "查询工单 WO-001 的进度。",
            },
            {
                "title": "排程概览",
                "label": "",
                "prompt": "列出今日产线排程。",
            },
        ]

        # Updating draft without publishing must NOT alter public catalog starter_prompts.
        updated = client.put(
            f"/api/v1/admin/agents/{agent_id}",
            json={"enabled": True, "draft": _valid_draft(v2_prompts)},
        )
        assert updated.status_code == 200
        assert updated.json()["draft"]["starter_prompts"] == v2_prompts
        still_v1 = client.get("/api/v1/agents").json()
        assert [p["title"] for p in still_v1[0]["starter_prompts"]] == [
            "查看工单进度",
            "排程概览",
        ]

        # Publishing v2 updates public catalog.
        published_v2 = client.post(f"/api/v1/admin/agents/{agent_id}/publish")
        assert published_v2.status_code == 201
        public_v2 = client.get("/api/v1/agents").json()
        assert public_v2[0]["starter_prompts"] == v2_prompts


@pytest.mark.parametrize(
    "starter_prompts",
    [
        # Exceeds max_length=4
        [{"title": f"推荐 {i}", "prompt": f"问题 {i}"} for i in range(5)],
        # Empty / whitespace-only title
        [{"title": "", "prompt": "有效问题"}],
        [{"title": "   ", "prompt": "有效问题"}],
        # Title > 30 chars
        [{"title": "标" * 31, "prompt": "有效问题"}],
        # Label > 60 chars
        [{"title": "标题", "label": "说" * 61, "prompt": "有效问题"}],
        # Empty / whitespace-only prompt
        [{"title": "标题", "prompt": ""}],
        [{"title": "标题", "prompt": "   "}],
        # Prompt > 500 chars
        [{"title": "标题", "prompt": "问" * 501}],
        # Extra forbidden field
        [{"title": "标题", "prompt": "有效问题", "extra": "not-allowed"}],
    ],
)
def test_invalid_starter_prompts_rejected_with_422(
    starter_prompts: list[dict[str, Any]],
) -> None:
    db = _FakeAgentDB()
    with _make_client(db) as client:
        res = client.post(
            "/api/v1/admin/agents",
            json={"enabled": True, "draft": _valid_draft(starter_prompts)},
        )
        assert res.status_code == 422


def test_legacy_agent_config_without_starter_prompts_defaults_to_empty_list() -> None:
    legacy_config = {
        "name": "历史助手",
        "description": "无 starter_prompts 字段",
        "prompt": "你是企业工作助手。",
        "model_id": "model-1",
    }
    parsed_draft = AgentDraft.model_validate(legacy_config)
    assert parsed_draft.starter_prompts == []

    parsed_version = AgentVersion.model_validate(
        {
            "agent_id": "legacy-agent",
            "version": 1,
            "model_id": "model-1",
            "model_version": 1,
            "config": legacy_config,
            "created_at": "2026-11-20T00:00:00Z",
        }
    )
    assert parsed_version.config.starter_prompts == []

    parsed_public = PublicAgentView.model_validate(
        {
            "id": "legacy-agent",
            "name": "历史助手",
            "description": "无 starter_prompts 字段",
            "published_version": 1,
        }
    )
    assert parsed_public.starter_prompts == []

    db = _FakeAgentDB(
        agents={
            "legacy-agent": {
                "id": "legacy-agent",
                "draft_model_id": "model-1",
                "draft": legacy_config,
                "enabled": True,
                "published_version": 1,
                "revision_seq": 1,
                "updated_at": datetime(2026, 11, 20, 0, 0, tzinfo=UTC),
            }
        },
        versions=[
            {
                "agent_id": "legacy-agent",
                "version": 1,
                "model_id": "model-1",
                "model_version": 1,
                "config": legacy_config,
                "created_at": datetime(2026, 11, 20, 0, 0, tzinfo=UTC),
            }
        ],
    )
    db.grant("legacy-agent")
    with _make_client(db) as client:
        res = client.get("/api/v1/agents")
        assert res.status_code == 200
        assert len(res.json()) == 1
        assert res.json()[0]["starter_prompts"] == []


def test_starter_prompt_model_accepts_boundary_lengths() -> None:
    item = StarterPrompt.model_validate(
        {
            "title": "  " + ("标" * 30) + "  ",
            "label": "说" * 60,
            "prompt": "问" * 500,
        }
    )
    assert len(item.title) == 30
    assert len(item.label) == 60
    assert len(item.prompt) == 500
