"""Isolated DB, two users, actual MCP subprocess and current knowledge policies."""

import asyncio
import hashlib
import json
import logging
import os
import secrets
import subprocess
import sys
import time
from contextlib import asynccontextmanager
from dataclasses import replace
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

import httpx
import psycopg
from alembic import command
from alembic.config import Config
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from psycopg import sql
from sqlalchemy.engine import make_url

from eap_api.admin_auth import PBKDF_ROUNDS
from eap_api.agent_catalog import resolve_agent_version_for_principal
from eap_api.config import get_settings
from eap_api.control_errors import ControlError
from eap_api.control_tools import VersionRef
from eap_api.identity import resolve_principal
from eap_api.knowledge_context import runtime_ticket
from eap_api.knowledge_contract import (
    KNOWLEDGE_MCP_URL,
    KNOWLEDGE_TOOL_ID,
    KNOWLEDGE_TOOL_NAME,
    knowledge_sources,
)
from eap_api.knowledge_index import IndexWorker
from eap_api.knowledge_retrieval import KnowledgeScope, SearchInput, search
from eap_api.main import create_app
from eap_api.mcp_catalog import mcp_session as original_session
from eap_api.run_store import RunStore
from eap_api.runtime_bindings import bound_tools
from eap_api.store import Identity

ADMIN = "/api/v1/admin"
BASE = ADMIN + "/knowledge-bases"


async def parked(_self):
    await asyncio.Event().wait()


@asynccontextmanager
async def local_mcp(target):
    # Test transport address only. Both discovery and calls use real MCP HTTP;
    # the subprocess uses this test DB, never the user's production catalog.
    actual = (
        replace(target, url="http://127.0.0.1:8011/mcp")
        if target.url == KNOWLEDGE_MCP_URL
        else target
    )
    async with original_session(actual) as client:
        yield client


def main():
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    url = make_url(get_settings().database_url.get_secret_value())
    target = "eap_kb_access_check_" + uuid4().hex
    admin_url = url.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    db_url = url.set(drivername="postgresql", database=target).render_as_string(hide_password=False)
    password, salt = secrets.token_urlsafe(24), secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF_ROUNDS).hex()
    child = None
    with (
        psycopg.connect(admin_url, autocommit=True) as admin,
        TemporaryDirectory() as root,
    ):
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ.update(
                EAP_ENVIRONMENT="test",
                EAP_CHAT_ENABLED="true",
                EAP_DATABASE_URL=url.set(database=target).render_as_string(hide_password=False),
                EAP_ADMIN_USERNAME="kb-admin",
                EAP_ADMIN_PASSWORD_HASH=f"pbkdf2-sha256${salt.hex()}${digest}",
                EAP_KNOWLEDGE_STORAGE_DIR=root,
                EAP_RESOURCE_KEY=Fernet.generate_key().decode(),
                EAP_KNOWLEDGE_MCP_ENABLED="true",
            )
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            child = subprocess.Popen(
                [sys.executable, "-m", "eap_api.mcp_knowledge"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                env={**os.environ, "MCP_HOST": "127.0.0.1"},
            )
            deadline = time.monotonic() + 15
            while True:
                try:
                    if httpx.get("http://127.0.0.1:8011/healthz", timeout=1).status_code == 200:
                        break
                except httpx.HTTPError:
                    pass
                assert time.monotonic() < deadline and child.poll() is None, (
                    "test MCP failed to start"
                )
                time.sleep(0.1)
            with (
                patch("eap_api.mcp_catalog.mcp_session", local_mcp),
                patch("eap_api.runtime_bindings.mcp_session", local_mcp),
                patch.object(IndexWorker, "loop", parked),
                TestClient(create_app()) as client,
            ):

                def check(response, status=200):
                    assert response.status_code == status, (
                        response.status_code,
                        response.json().get("error"),
                    )
                    return response.json() if status != 204 else None

                check(
                    client.post(
                        ADMIN + "/login",
                        json={"username": "kb-admin", "password": password},
                    )
                )
                kb = check(client.post(BASE, json={"name": "受控 MES 资料", "indexing_technique": "economical"}), 201)["id"]
                other_kb = check(client.post(BASE, json={"name": "未绑定资料"}), 201)["id"]
                tool = next(
                    item
                    for item in check(client.get(ADMIN + "/tools"))
                    if item["id"] == KNOWLEDGE_TOOL_ID
                )
                assert tool["enabled"] and tool["current_version"] == 1
                model = check(
                    client.post(
                        ADMIN + "/models",
                        json={
                            "display_name": "权限合同模型",
                            "api_key": "offline-contract-key",
                            "config": {
                                "base_url": "https://api.deepseek.com",
                                "model_name": "offline-contract",
                            },
                        },
                    ),
                    201,
                )
                draft = {
                    "name": "MES 知识助手",
                    "model_id": model["id"],
                    "knowledge_bases": [kb],
                }
                agent = check(client.post(ADMIN + "/agents", json={"draft": draft}), 201)
                assert agent["draft"]["tools"] == []
                tool_update = {
                    "display_name": tool["display_name"],
                    "notes": tool["notes"],
                    "enabled": False,
                }
                check(client.patch(f"{ADMIN}/tools/{KNOWLEDGE_TOOL_ID}", json=tool_update))
                denied = check(client.post(f"{ADMIN}/agents/{agent['id']}/publish"), 409)
                assert denied["error"]["code"] == "tool_disabled"
                assert (
                    check(client.get(f"{ADMIN}/agents/{agent['id']}"))["published_version"] is None
                )
                tool_update["enabled"] = True
                check(client.patch(f"{ADMIN}/tools/{KNOWLEDGE_TOOL_ID}", json=tool_update))
                published = check(client.post(f"{ADMIN}/agents/{agent['id']}/publish"), 201)
                assert published["config"]["knowledge_tenant_id"] == "demo-enterprise"
                expected_tools = [{"id": KNOWLEDGE_TOOL_ID, "version": 1}]
                assert published["config"]["tools"] == expected_tools
                assert (
                    check(client.get(f"{ADMIN}/agents/{agent['id']}"))["draft"]["tools"]
                    == expected_tools
                )
                # An explicitly selected unavailable version must not be silently upgraded.
                check(
                    client.put(
                        f"{ADMIN}/agents/{agent['id']}",
                        json={
                            "draft": {
                                **draft,
                                "tools": [{"id": KNOWLEDGE_TOOL_ID, "version": 99}],
                            }
                        },
                    )
                )
                denied = check(client.post(f"{ADMIN}/agents/{agent['id']}/publish"), 409)
                assert denied["error"]["code"] == "tool_version_unavailable"
                assert len(check(client.get(f"{ADMIN}/agents/{agent['id']}/versions"))) == 1
                check(
                    client.put(
                        f"{ADMIN}/agents/{agent['id']}",
                        json={"draft": published["config"]},
                    )
                )
                print(
                    "PASS: KB-only publication pins knowledge_search in version and draft; disabled tool and explicit unavailable versions fail closed"
                )
                user_rows, role_rows = [], []
                for name in ("reader-one", "reader-two"):
                    user = check(
                        client.post(
                            ADMIN + "/identity/users",
                            json={
                                "username": name,
                                "display_name": name,
                                "password": password,
                            },
                        ),
                        201,
                    )
                    role = check(
                        client.post(
                            ADMIN + "/identity/roles",
                            json={
                                "name": name,
                                "permissions": ["chat.use", "agent.use"],
                                "agent_ids": [agent["id"]],
                            },
                        ),
                        201,
                    )
                    check(
                        client.put(
                            f"{ADMIN}/identity/users/{user['id']}/roles",
                            json={"role_ids": [role["id"]]},
                        ),
                        204,
                    )
                    user_rows.append(user)
                    role_rows.append(role)
                # Both users have exactly one Agent assignment. Every ready document
                # in its bound KB is available through that Agent.
                docs = []
                for label in ("用户一资料", "用户二资料", "共有资料"):
                    doc = check(client.post(f"{BASE}/{kb}/documents",
                        data={"title": label}, files={"file": ("manual.md",
                        f"MES 报工差异复核规范 {label} 报工数量差异超过五件时由班组长复核。".encode(), "text/markdown")}), 201)
                    assert client.portal.call(client.app.state.index_worker.run_next)
                    docs.append(doc)
                check(client.get(f"{BASE}/{kb}/roles"), 404)
                check(client.put(f"{BASE}/{kb}/roles", json={"role_ids": []}), 404)
                check(client.get(f"{BASE}/{kb}/documents/{docs[0]['id']}/grants"), 404)
                check(client.put(f"{BASE}/{kb}/documents/{docs[0]['id']}/grants", json={}), 404)
                for doc in check(client.get(f"{BASE}/{kb}/documents")):
                    assert not {"access_level", "user_grant_count", "role_grant_count"} & doc.keys()
                store = client.app.state.chat_store
                identity = Identity("demo-enterprise", user_rows[0]["id"])

                async def scope():
                    async with store.pool.connection() as conn:
                        principal = await resolve_principal(conn, identity)
                        selected = await resolve_agent_version_for_principal(conn, agent["id"], 1, principal)
                        return KnowledgeScope(identity.tenant_id, tuple(selected["config"]["knowledge_bases"]))

                async def query(loader=scope):
                    return await search(store, get_settings(), SearchInput(query="报工差异复核", top_k=10), loader)

                result = client.portal.call(query)
                assert {source.document_id for source in result.sources} == {doc["id"] for doc in docs}
                check(client.post("/api/v1/auth/login", json={"username": "reader-one", "password": password}))
                assert {item["id"] for item in check(client.get("/api/v1/knowledge-bases"))} == {kb}
                for source in result.sources:
                    response = client.get(source.url)
                    assert check(response)["document_id"] == source.document_id
                    assert response.headers["Cache-Control"] == "no-store"
                source = result.sources[0]
                check(client.get(source.url.replace(f"/{kb}/", f"/{other_kb}/")), 404)
                # Identical resource IDs in a foreign tenant must never match the local query.
                with psycopg.connect(db_url) as conn:
                    conn.execute("INSERT INTO identity_tenants(id,code,name) VALUES('foreign','foreign','Foreign')")
                    conn.execute("INSERT INTO knowledge_bases(tenant_id,id,name,indexing_technique) VALUES('foreign',%s,'Foreign','economical')", (kb,))
                    conn.execute("INSERT INTO knowledge_documents(tenant_id,id,knowledge_base_id,title,original_filename,media_type,size_bytes,storage_key,sha256,status) "
                        "SELECT 'foreign',id,knowledge_base_id,'FOREIGN SECRET',original_filename,media_type,size_bytes,storage_key,sha256,status FROM knowledge_documents WHERE tenant_id='demo-enterprise' AND id=%s", (docs[0]["id"],))
                    conn.execute("INSERT INTO knowledge_document_versions(tenant_id,document_id,version,media_type,size_bytes,storage_key,sha256,status) "
                        "SELECT 'foreign',document_id,version,media_type,size_bytes,storage_key,sha256,status FROM knowledge_document_versions WHERE tenant_id='demo-enterprise' AND document_id=%s", (docs[0]["id"],))
                    conn.execute("INSERT INTO knowledge_index_jobs(tenant_id,id,document_id,document_version,status,profile,model,dimensions,chunker,indexing_technique) "
                        "SELECT 'foreign',id,document_id,document_version,status,profile,model,dimensions,chunker,indexing_technique FROM knowledge_index_jobs WHERE tenant_id='demo-enterprise' AND document_id=%s", (docs[0]["id"],))
                    conn.execute("INSERT INTO knowledge_chunks(tenant_id,job_id,document_id,document_version,ordinal,start_char,end_char,content,content_sha256,embedding,keywords) "
                        "SELECT 'foreign',job_id,document_id,document_version,ordinal,start_char,end_char,'FOREIGN SECRET',content_sha256,embedding,keywords FROM knowledge_chunks WHERE tenant_id='demo-enterprise' AND document_id=%s", (docs[0]["id"],))
                    conn.execute("UPDATE knowledge_documents SET active_index_job_id=(SELECT active_index_job_id FROM knowledge_documents WHERE tenant_id='demo-enterprise' AND id=%s) WHERE tenant_id='foreign' AND id=%s", (docs[0]["id"],docs[0]["id"]))
                    assert conn.execute("SELECT to_regclass('identity_resource_grants'),to_regclass('knowledge_document_user_grants'),to_regclass('knowledge_document_role_grants'),to_regclass('tool_confirmations')").fetchone() == (None,None,None,None)
                assert all(item.document_title != "FOREIGN SECRET" for item in client.portal.call(query).sources)

                async def set_agent_access(enabled):
                    async with store.pool.connection() as conn:
                        if enabled:
                            await conn.execute("INSERT INTO identity_role_agents(tenant_id,role_id,agent_id) VALUES(%s,%s,%s)", (identity.tenant_id,role_rows[0]["id"],agent["id"]))
                        else:
                            await conn.execute("DELETE FROM identity_role_agents WHERE tenant_id=%s AND role_id=%s", (identity.tenant_id,role_rows[0]["id"]))

                calls = 0
                async def revoke_after_scoring():
                    nonlocal calls
                    calls += 1
                    if calls == 3:
                        await set_agent_access(False)
                    return await scope()
                try:
                    client.portal.call(query, revoke_after_scoring)
                except ControlError as error:
                    assert error.code == "resource_forbidden"
                else:
                    raise AssertionError("revoked Agent was accepted")
                check(client.get(source.url), 404)
                client.portal.call(set_agent_access, True)
                assert len(client.portal.call(query).sources) == len(docs)
                print("PASS: Agent-derived whole-KB retrieval, source isolation, obsolete ACL routes/schema removed, immediate Agent revocation without reindex")

                async def make_run():
                    session = await store.create_session(identity, "知识 MCP 合同", agent["id"])
                    runs = RunStore(store)
                    run, _ = await runs.create(session["id"], identity, "报工差异复核", uuid4().hex, None,
                        {"agent_id": agent["id"], "agent_version": 1})
                    assert await runs.start(run["id"])
                    return run

                run = client.portal.call(make_run)
                ticket = runtime_ticket(get_settings(), run["id"])
                async def guard():
                    await scope()
                async def call_tool():
                    tools = await bound_tools(store, get_settings(), [VersionRef(id=KNOWLEDGE_TOOL_ID, version=1)],
                        identity, guard, knowledge_ticket=ticket)
                    assert set(tools[0].args) == {"query"}
                    return await tools[0].ainvoke({"query": "报工差异复核"})
                actual = json.loads(client.portal.call(call_tool))
                assert actual["sources"] and all(item["document_id"] in {doc["id"] for doc in docs} for item in actual["sources"])
                assert ticket not in json.dumps(actual)
                cards = knowledge_sources(KNOWLEDGE_TOOL_NAME, json.dumps(actual))
                assert cards and all("content" not in card for card in cards)
                client.portal.call(RunStore(store).emit, run["id"], "tool.completed", {
                    "tool_call_id": "citation-check", "name": KNOWLEDGE_TOOL_NAME, "category": "tool", "sources": cards})
                replay = check(client.get(f"/api/v1/sessions/{run['session_id']}/transcript-events"))
                assert next(item for item in replay if item["kind"] == "tool.completed")["data"]["sources"] == cards
                assert check(client.get(cards[0]["url"]))["document_id"] in {doc["id"] for doc in docs}
                client.portal.call(RunStore(store).finish, run["id"], "succeeded")
                try:
                    client.portal.call(call_tool)
                except ControlError as error:
                    assert error.code == "mcp_tool_failed"
                else:
                    raise AssertionError("finished runtime ticket accepted")
                client.portal.call(set_agent_access, False)
                assert check(client.get("/api/v1/agents")) == []
                assert check(client.get("/api/v1/knowledge-bases")) == []
                check(client.get(cards[0]["url"]), 404)
                check(client.post("/api/v1/auth/logout"), 204)
                check(client.get(cards[0]["url"]), 401)
                print("PASS: real MCP knowledge binding, server-owned scope, source cards, finished Run rejection and Agent revocation")
        finally:
            if child:
                child.terminate()
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=10)
            assert target.startswith("eap_kb_access_check_") and len(target) == 52
            admin.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


if __name__ == "__main__":
    main()
