"""Role grants, live membership, and revocation regressions."""

import asyncio
import os
import sys
from collections.abc import AsyncGenerator, Coroutine, Iterator
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from typing import Any, cast
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import psycopg
import pytest
from alembic import command
from alembic.config import Config
from httpx import ASGITransport, AsyncClient, Response
from psycopg import sql
from psycopg.types.json import Jsonb
from sqlalchemy.engine import make_url

from eap_api.admin_auth import require_admin
from eap_api.agent_catalog import (
    accessible_agent_ids,
    current_agent_resources,
    resolve_agent_for_principal,
    resolve_agent_version_for_principal,
)
from eap_api.config import get_settings
from eap_api.control_agents import AgentDraft, list_agents, normalize_draft_tenant
from eap_api.control_db import Conn, fetch_one
from eap_api.control_errors import ControlError
from eap_api.identity import Principal, resolve_principal
from eap_api.identity_admin import RoleAgentAssignment, grant_revision
from eap_api.identity_auth import get_principal
from eap_api.main import create_app
from eap_api.model_config import ModelSettings
from eap_api.pagination import CatalogQuery
from eap_api.run_manager import RunManager
from eap_api.schedule_service import ScheduledTaskUpdateInput, ScheduleService
from eap_api.store import ChatStore, Identity
from eap_api.store_dependencies import get_store
from eap_api.user_bootstrap import ROLE_ID, BootstrapInput, bootstrap

TENANT = "demo-enterprise"
OTHER_TENANT = "agent-test-other"
OWNER = Identity(TENANT, "operator")
ROLES = "/api/v1/admin/identity/roles"
AGENTS = "/api/v1/admin/agents"


def _run_async(coro: Coroutine[Any, Any, None]) -> None:
    if sys.platform == "win32":
        asyncio.run(coro, loop_factory=asyncio.SelectorEventLoop)
    else:
        asyncio.run(coro)


def test_assignment_body_requires_ids_and_hashes_an_empty_grant_list() -> None:
    with pytest.raises(ValueError, match="Field required"):
        RoleAgentAssignment.model_validate({"expected_revision": "revision"})
    with pytest.raises(ValueError, match="Extra inputs"):
        RoleAgentAssignment.model_validate({"agent_ids": [], "extra": True})
    assert RoleAgentAssignment(agent_ids=[]).agent_ids == []
    assert grant_revision([]) == sha256(b"").hexdigest()


def test_draft_tenant_normalizes_blank_and_rejects_foreign_values() -> None:
    draft = AgentDraft(name="Test Agent", model_id="model", knowledge_tenant_id="")
    assert normalize_draft_tenant(draft).knowledge_tenant_id is None
    with pytest.raises(ControlError, match="agent_tenant_mismatch"):
        normalize_draft_tenant(draft.model_copy(update={"knowledge_tenant_id": OTHER_TENANT}))


def test_list_agents_uses_published_name_for_tenant_keyword_search() -> None:
    @asynccontextmanager
    async def fake_connection() -> AsyncGenerator[object]:
        yield object()

    class FakePool:
        def connection(self) -> AbstractAsyncContextManager[object]:
            return fake_connection()

    class FakeStore:
        pool = FakePool()

    async def check() -> None:
        with patch("eap_api.control_agents.catalog_list", new_callable=AsyncMock) as mock_catalog:
            mock_catalog.return_value = []
            await list_agents(
                cast(ChatStore, FakeStore()),
                CatalogQuery(keyword="PublishedName"),
                tenant_id=TENANT,
            )
            tenant_call = mock_catalog.await_args
            assert tenant_call is not None
            tenant_sql = tenant_call.kwargs["select"].as_string()
            assert (
                "CASE WHEN a.published_version IS NULL "
                "THEN a.draft->>'name' ELSE v.config->>'name' END"
            ) in tenant_sql
            assert "PublishedName" in tenant_call.kwargs["params"]

            mock_catalog.reset_mock()
            await list_agents(
                cast(ChatStore, FakeStore()),
                CatalogQuery(keyword="DraftName"),
            )
            default_call = mock_catalog.await_args
            assert default_call is not None
            default_sql = default_call.kwargs["select"].as_string()
            assert "concat_ws(' ',a.draft->>'name',a.draft->>'description',a.id)" in default_sql
            assert "CASE WHEN a.published_version IS NULL THEN a.draft->>'name'" not in default_sql

    _run_async(check())


@pytest.fixture
def role_agent_database(monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    root_url = os.environ.get("EAP_TEST_ROLE_AGENT_DATABASE_URL")
    if not root_url:
        pytest.skip("Set EAP_TEST_ROLE_AGENT_DATABASE_URL to PostgreSQL with pgvector and CREATEDB")
    database = "eap_role_agent_test_" + uuid4().hex
    root = make_url(root_url)
    admin_dsn = root.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    target = root.set(database=database, drivername="postgresql+psycopg").render_as_string(
        hide_password=False
    )
    with psycopg.connect(admin_dsn, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))
        try:
            monkeypatch.setenv("EAP_DATABASE_URL", target)
            monkeypatch.setenv("EAP_IDENTITY_TENANT_ID", TENANT)
            get_settings.cache_clear()
            api_root = Path(__file__).resolve().parents[1]
            config = Config(str(api_root / "alembic.ini"))
            config.set_main_option("script_location", str(api_root / "migrations"))
            command.upgrade(config, "head")
            yield target
        finally:
            get_settings.cache_clear()
            admin.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(database)))


async def add_agent(
    conn: Conn,
    agent_id: str,
    *,
    draft_tenant: str | None = None,
    published_tenant: str | None = None,
    published: bool = True,
    enabled: bool = True,
    broken: bool = False,
) -> None:
    draft = AgentDraft(name=f"Draft {agent_id}", model_id="model", knowledge_tenant_id=draft_tenant)
    await conn.execute(
        "INSERT INTO control_agents(id,draft_model_id,draft,enabled,published_version,revision_seq) "
        "VALUES(%s,'model',%s,%s,%s,%s)",
        (
            agent_id,
            Jsonb(draft.model_dump(mode="json")),
            enabled,
            1 if published else None,
            int(published),
        ),
    )
    if published:
        config = draft.model_copy(
            update={"name": f"Published {agent_id}", "knowledge_tenant_id": published_tenant}
        ).model_dump(mode="json")
        if broken:
            config["tools"] = [{"id": "missing:tool", "version": 1}]
        await conn.execute(
            "INSERT INTO control_agent_versions(agent_id,version,model_id,model_version,config) "
            "VALUES(%s,1,'model',1,%s)",
            (agent_id, Jsonb(config)),
        )


async def seed_identity_and_model(conn: Conn) -> None:
    await conn.execute(
        "INSERT INTO identity_tenants(id,code,name) VALUES(%s,%s,'Other enterprise')",
        (OTHER_TENANT, OTHER_TENANT),
    )
    await conn.execute(
        "INSERT INTO identity_roles(tenant_id,id,name) VALUES "
        "(%s,'primary','Primary'),(%s,'secondary','Secondary'),(%s,'primary','Other primary')",
        (TENANT, TENANT, OTHER_TENANT),
    )
    await conn.execute(
        "INSERT INTO identity_users(tenant_id,id,username,display_name,password_hash,enabled) "
        "VALUES(%s,%s,'operator','Operator','test-only',true),"
        "(%s,'colleague','colleague','Colleague',NULL,false)",
        (TENANT, OWNER.user_id, TENANT),
    )
    await conn.execute(
        "INSERT INTO identity_user_roles(tenant_id,user_id,role_id) VALUES "
        "(%s,%s,'primary'),(%s,%s,'secondary'),(%s,'colleague','primary')",
        (TENANT, OWNER.user_id, TENANT, OWNER.user_id, TENANT),
    )
    await conn.execute("INSERT INTO control_models(id,display_name) VALUES('model','Test model')")
    await conn.execute(
        "INSERT INTO control_model_versions(model_id,version,config,encrypted_key) "
        "VALUES('model',1,%s,%s)",
        (
            Jsonb(
                {
                    "base_url": "https://api.example.com/v1",
                    "provider": "openai-compatible",
                    "model_name": "test-model",
                    "purpose": "inference",
                }
            ),
            b"",
        ),
    )


@asynccontextmanager
async def scenario(dsn: str) -> AsyncGenerator[tuple[ChatStore, Principal, AsyncClient]]:
    store = ChatStore(dsn)
    await store.open()
    try:
        async with store.pool.connection() as conn:
            await seed_identity_and_model(conn)
            principal = await resolve_principal(conn, OWNER)
        app = create_app()
        app.dependency_overrides[get_store] = lambda: store
        app.dependency_overrides[require_admin] = lambda: "admin"
        app.dependency_overrides[get_principal] = lambda: principal
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            yield store, principal, client
    finally:
        await store.close()


def expect_error(response: Response, status: int, code: str) -> None:
    assert response.status_code == status, response.text
    assert response.json()["error"]["code"] == code


def test_role_grants_and_agent_catalog_pagination(role_agent_database: str) -> None:
    async def check() -> None:
        async with scenario(role_agent_database) as (store, _, client):
            async with store.pool.connection() as conn:
                await add_agent(conn, "alpha", published_tenant="")
                await add_agent(conn, "draft", published=False, enabled=False)
                await add_agent(conn, "retained")
                await add_agent(conn, "foreign", draft_tenant=TENANT, published_tenant=OTHER_TENANT)
                await conn.execute(
                    "INSERT INTO identity_role_agents(tenant_id,role_id,agent_id,created_at) "
                    "VALUES(%s,'primary','retained','2000-01-01'),"
                    "(%s,'primary','draft','2000-01-01')",
                    (TENANT, TENANT),
                )
            route = f"{ROLES}/primary/agents"
            saved = (await client.get(route)).json()
            assert saved == {
                "role_id": "primary",
                "tenant_id": TENANT,
                "agent_ids": ["draft", "retained"],
                "revision": sha256(b"draft\nretained").hexdigest(),
                "eligible_agent_count": 3,
            }
            assert (
                await client.put(route, json={"expected_revision": saved["revision"]})
            ).status_code == 422
            expect_error(
                await client.put(route, json={"agent_ids": ["foreign"]}), 422, "agent_not_found"
            )
            expect_error(
                await client.put(route, json={"agent_ids": ["unknown"]}), 422, "agent_not_found"
            )
            updated = await client.put(
                route,
                json={
                    "agent_ids": ["retained", "alpha", "alpha"],
                    "expected_revision": saved["revision"],
                },
            )
            assert updated.status_code == 200, updated.text
            assert updated.json()["agent_ids"] == ["alpha", "retained"]
            assert updated.json()["revision"] == sha256(b"alpha\nretained").hexdigest()
            expect_error(
                await client.put(
                    route, json={"agent_ids": [], "expected_revision": saved["revision"]}
                ),
                409,
                "role_agents_conflict",
            )
            async with store.pool.connection() as conn:
                retained = await fetch_one(
                    conn, "SELECT created_at FROM identity_role_agents WHERE agent_id='retained'"
                )
                assert retained and retained["created_at"] == datetime(2000, 1, 1, tzinfo=UTC)
            for params in ({}, {"page": 1, "page_size": 1}):
                listing = (await client.get(ROLES, params=params)).json()
                primary = (listing["items"] if params else listing)[0]
                assert (primary["member_count"], primary["agent_count"]) == (2, 2)
                assert "agent_ids" not in primary

            for assignment, total, ids in (
                ("all", 3, {"alpha", "draft", "retained"}),
                ("assigned", 2, {"alpha", "retained"}),
                ("unassigned", 1, {"draft"}),
            ):
                seen: set[str] = set()
                for page in range(1, total + 1):
                    result = await client.get(
                        AGENTS,
                        params={
                            "tenant_id": TENANT,
                            "role_id": "primary",
                            "assignment": assignment,
                            "page": page,
                            "page_size": 1,
                        },
                    )
                    assert result.status_code == 200, result.text
                    body = result.json()
                    assert body["total"] == total and body["page"] == page
                    (item,) = body["items"]
                    agent_id = item["id"]
                    seen.add(agent_id)
                    if agent_id == "draft":
                        assert item["published_config"] is None
                    else:
                        assert item["published_config"]["name"] == f"Published {agent_id}"
                        assert item["draft"]["name"] == f"Draft {agent_id}"
                assert seen == ids
            assert {a["id"] for a in (await client.get(AGENTS)).json()} == {
                "alpha",
                "draft",
                "retained",
                "foreign",
            }
            foreign = await client.get(AGENTS, params={"tenant_id": OTHER_TENANT})
            assert [a["id"] for a in foreign.json()] == ["foreign"]
            inferred = await client.get(
                AGENTS, params={"role_id": "primary", "assignment": "assigned"}
            )
            assert {a["id"] for a in inferred.json()} == {"alpha", "retained"}
            expect_error(
                await client.get(AGENTS, params={"role_id": "missing", "assignment": "assigned"}),
                404,
                "role_not_found",
            )
            expect_error(
                await client.post(
                    AGENTS,
                    json={
                        "draft": {
                            "name": "Invalid",
                            "model_id": "model",
                            "knowledge_tenant_id": OTHER_TENANT,
                        }
                    },
                ),
                422,
                "agent_tenant_mismatch",
            )
            expect_error(
                await client.post(f"{AGENTS}/foreign/activate/1"), 422, "agent_tenant_mismatch"
            )
            cleared = await client.put(route, json={"agent_ids": []})
            assert cleared.json()["agent_ids"] == []

    _run_async(check())


def test_live_multi_role_union_and_dependency_error_precedence(role_agent_database: str) -> None:
    async def check() -> None:
        async with (
            scenario(role_agent_database) as (store, principal, client),
            store.pool.connection() as conn,
        ):
            await add_agent(conn, "shared")
            await add_agent(conn, "additional")
            await add_agent(conn, "broken", broken=True)
            for role, agent in (
                ("primary", "shared"),
                ("secondary", "shared"),
                ("secondary", "additional"),
            ):
                await conn.execute(
                    "INSERT INTO identity_role_agents(tenant_id,role_id,agent_id) VALUES(%s,%s,%s)",
                    (TENANT, role, agent),
                )
            assert await accessible_agent_ids(conn, principal) == {"shared", "additional"}
            assert {a["id"] for a in (await client.get("/api/v1/agents")).json()} == {
                "shared",
                "additional",
            }
            assert await current_agent_resources(conn, principal, "tool") == set()
            for resolve in (
                resolve_agent_for_principal(conn, "broken", principal),
                resolve_agent_version_for_principal(conn, "broken", 1, principal),
            ):
                with pytest.raises(ControlError, match="resource_forbidden"):
                    await resolve
            await conn.execute(
                "INSERT INTO identity_role_agents(tenant_id,role_id,agent_id) "
                "VALUES(%s,'secondary','broken')",
                (TENANT,),
            )
            with pytest.raises(ControlError) as dependency_failure:
                await resolve_agent_for_principal(conn, "broken", principal)
            assert dependency_failure.value.code != "resource_forbidden"
            await conn.execute(
                "DELETE FROM identity_role_agents WHERE role_id='primary' AND agent_id='shared'"
            )
            assert (await resolve_agent_for_principal(conn, "shared", principal))["id"] == "shared"
            await conn.execute(
                "UPDATE identity_roles SET enabled=false WHERE tenant_id=%s AND id='secondary'",
                (TENANT,),
            )
            assert await accessible_agent_ids(conn, principal) == set()
            with pytest.raises(ControlError, match="resource_forbidden"):
                await resolve_agent_for_principal(conn, "shared", principal)
            await conn.execute(
                "UPDATE identity_roles SET enabled=true WHERE tenant_id=%s AND id='secondary'",
                (TENANT,),
            )
            assert (await resolve_agent_version_for_principal(conn, "shared", 1, principal))[
                "id"
            ] == "shared"
            await conn.execute(
                "DELETE FROM identity_role_agents WHERE role_id='secondary' AND agent_id='shared'"
            )
            with pytest.raises(ControlError, match="resource_forbidden"):
                await resolve_agent_for_principal(conn, "shared", principal)
            no_roles = Principal(OWNER, "operator", "Operator", frozenset())
            assert await accessible_agent_ids(conn, no_roles) == set()
            with pytest.raises(ControlError, match="resource_forbidden"):
                await resolve_agent_for_principal(conn, "additional", no_roles)
            await conn.execute(
                "DELETE FROM identity_user_roles WHERE tenant_id=%s AND user_id=%s AND role_id='secondary'",
                (TENANT, OWNER.user_id),
            )
            assert await accessible_agent_ids(conn, principal) == set()
            with pytest.raises(ControlError, match="resource_forbidden"):
                await resolve_agent_for_principal(conn, "additional", principal)

    _run_async(check())


def test_revocation_filters_sessions_and_skips_background_work(role_agent_database: str) -> None:
    async def check() -> None:
        async with scenario(role_agent_database) as (store, principal, client):
            async with store.pool.connection() as conn:
                await add_agent(conn, "visible")
                await add_agent(conn, "revoked")
                await conn.execute(
                    "INSERT INTO identity_role_agents(tenant_id,role_id,agent_id) "
                    "VALUES(%s,'primary','visible'),(%s,'primary','revoked')",
                    (TENANT, TENANT),
                )
            legacy = await store.create_session(OWNER, "Daily legacy")
            visible = await store.create_session(OWNER, "Daily visible", "visible")
            revoked = await store.create_session(OWNER, "Daily revoked", "revoked")
            await store.update_session(revoked["id"], OWNER, pinned=True)
            now = datetime(2026, 12, 2, 1, tzinfo=UTC)
            async with store.pool.connection() as conn:
                await conn.execute(
                    "INSERT INTO scheduled_tasks(id,tenant_id,user_id,name,prompt,agent_id,"
                    "frequency,run_time,timezone,status,next_run_at) "
                    "VALUES('task',%s,%s,'Daily task','Daily prompt','revoked',"
                    "'daily','09:00','Asia/Shanghai','active',%s)",
                    (TENANT, OWNER.user_id, now),
                )
            assert (await client.get("/api/v1/sessions", params={"limit": 1})).json()[0][
                "id"
            ] == revoked["id"]
            await client.put(f"{ROLES}/primary/agents", json={"agent_ids": ["visible"]})
            for offset, session in enumerate((visible, legacy)):
                result = await client.get(
                    "/api/v1/sessions", params={"limit": 1, "offset": offset, "q": "Daily"}
                )
                assert [s["id"] for s in result.json()] == [session["id"]]
            assert (await client.get(f"/api/v1/sessions/{revoked['id']}")).status_code == 404

            manager = RunManager(store, get_settings())
            try:
                with patch.object(
                    manager.compaction, "compact_session", new_callable=AsyncMock
                ) as compact:
                    manager._schedule_compaction(  # pyright: ignore[reportPrivateUsage]
                        revoked["id"], OWNER, ModelSettings.model_construct()
                    )
                    await asyncio.gather(*manager.compaction_tasks)
                    compact.assert_not_awaited()
            finally:
                await manager.close()

            submit = AsyncMock()
            schedules = ScheduleService(store, submit_run=submit)
            assert await schedules.poll_due_tasks(now_utc=now) == 0
            submit.assert_not_awaited()
            async with store.pool.connection() as conn:
                run = await fetch_one(
                    conn, "SELECT * FROM scheduled_task_runs WHERE task_id='task'"
                )
                assert run and (run["status"], run["error_code"]) == (
                    "failed",
                    "resource_forbidden",
                )
                assert run["session_id"] is None
                assert (
                    await fetch_one(
                        conn, "SELECT id FROM chat_sessions WHERE scheduled_task_id='task'"
                    )
                    is None
                )
            with pytest.raises(ControlError, match="resource_forbidden"):
                await schedules.list_runs("task", principal)
            paused = await schedules.update(
                "task", principal, ScheduledTaskUpdateInput(enabled=False), now_utc=now
            )
            assert paused.status == "paused"
            await schedules.delete("task", OWNER)

    _run_async(check())


def test_bootstrap_seeds_only_the_new_role(role_agent_database: str) -> None:
    async def check() -> None:
        async with scenario(role_agent_database) as (store, _, _client):
            async with store.pool.connection() as conn:
                await add_agent(conn, "seeded")
                await add_agent(conn, "draft", published=False)
                await add_agent(conn, "disabled", enabled=False)
                await add_agent(conn, "foreign", published_tenant=OTHER_TENANT)
            payload = BootstrapInput(
                username="bootstrap-test", display_name="Bootstrap", password="test-password-only"
            )
            first = await bootstrap(payload)
            identity = Identity(TENANT, first["user_id"])
            async with store.pool.connection() as conn:
                principal = await resolve_principal(conn, identity)
                assert await accessible_agent_ids(conn, principal) == {"seeded"}
                await conn.execute("DELETE FROM identity_role_agents WHERE role_id=%s", (ROLE_ID,))
                await add_agent(conn, "later")
            second = await bootstrap(payload)
            assert second["user_id"] == first["user_id"]
            async with store.pool.connection() as conn:
                assert await accessible_agent_ids(conn, principal) == set()
                assert (
                    await fetch_one(
                        conn,
                        "SELECT agent_id FROM identity_role_agents WHERE role_id=%s",
                        (ROLE_ID,),
                    )
                    is None
                )

    _run_async(check())
