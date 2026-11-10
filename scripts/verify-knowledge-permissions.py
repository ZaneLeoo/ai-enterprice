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
                kb = check(client.post(BASE, json={"name": "受控 MES 资料"}), 201)["id"]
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
                                "permissions": ["chat.use", "agent.use", "tool.use"],
                                "resources": [
                                    {
                                        "resource_type": "agent",
                                        "resource_id": agent["id"],
                                    },
                                    {
                                        "resource_type": "tool",
                                        "resource_id": KNOWLEDGE_TOOL_ID,
                                    },
                                ],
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
                check(
                    client.put(
                        f"{BASE}/{kb}/roles",
                        json={"role_ids": [role["id"] for role in role_rows]},
                    )
                )
                documents = []
                for label, access in (
                    ("用户一资料", "restricted"),
                    ("用户二资料", "restricted"),
                    ("共有资料", "tenant"),
                ):
                    content = (
                        f"# MES 报工差异复核规范\n{label}：报工数量差异超过五件时由班组长复核。"
                    )
                    document = check(
                        client.post(
                            f"{BASE}/{kb}/documents",
                            data={"title": label, "access_level": access},
                            files={"file": ("manual.md", content.encode(), "text/markdown")},
                        ),
                        201,
                    )
                    assert client.portal.call(client.app.state.index_worker.run_next)
                    documents.append(document)
                doc1, doc2, shared = documents
                for document in check(client.get(f"{BASE}/{kb}/documents")):
                    assert document["user_grant_count"] == document["role_grant_count"] == 0
                check(
                    client.put(
                        f"{BASE}/{kb}/documents/{doc1['id']}/grants",
                        json={
                            "access_level": "restricted",
                            "user_ids": [user_rows[0]["id"]],
                        },
                    )
                )
                check(
                    client.put(
                        f"{BASE}/{kb}/documents/{doc2['id']}/grants",
                        json={
                            "access_level": "restricted",
                            "role_ids": [role_rows[1]["id"]],
                        },
                    )
                )
                listed = {row["id"]: row for row in check(client.get(f"{BASE}/{kb}/documents"))}
                assert listed[doc1["id"]]["user_grant_count"] == 1
                assert listed[doc1["id"]]["role_grant_count"] == 0
                assert listed[doc2["id"]]["user_grant_count"] == 0
                assert listed[doc2["id"]]["role_grant_count"] == 1
                assert (
                    check(client.get(f"{BASE}/{kb}/documents/{doc1['id']}"))["user_grant_count"]
                    == 1
                )
                assert (
                    client.put(
                        f"{BASE}/{kb}/documents/{doc1['id']}/grants",
                        json={
                            "access_level": "tenant",
                            "user_ids": ["unknown-other-tenant"],
                        },
                    ).status_code
                    == 422
                )
                assert (
                    check(client.get(f"{BASE}/{kb}/documents/{doc1['id']}/grants"))["access_level"]
                    == "restricted"
                )
                with psycopg.connect(db_url) as conn:
                    literal = conn.execute(
                        "SELECT embedding::text FROM knowledge_chunks LIMIT 1"
                    ).fetchone()[0]
                    # Give every chunk equal similarity so only policy determines visibility.
                    conn.execute("UPDATE knowledge_chunks SET embedding=%s::vector", (literal,))
                    # Same KB/document/job IDs in another tenant must remain isolated.
                    conn.execute(
                        "INSERT INTO identity_tenants(id,name) VALUES('foreign-enterprise','隔离企业')"
                    )
                    conn.execute(
                        "INSERT INTO knowledge_bases(tenant_id,id,name) VALUES('foreign-enterprise',%s,'其他企业资料')",
                        (kb,),
                    )
                    conn.execute(
                        "INSERT INTO knowledge_documents(tenant_id,id,knowledge_base_id,title,original_filename,media_type,size_bytes,storage_key,sha256,status,access_level) SELECT 'foreign-enterprise',id,knowledge_base_id,'FOREIGN SECRET',original_filename,media_type,size_bytes,storage_key,sha256,status,'tenant' FROM knowledge_documents WHERE tenant_id='demo-enterprise' AND id=%s",
                        (doc1["id"],),
                    )
                    conn.execute(
                        "INSERT INTO knowledge_document_versions(tenant_id,document_id,version,media_type,size_bytes,storage_key,sha256,status) SELECT 'foreign-enterprise',document_id,version,media_type,size_bytes,storage_key,sha256,status FROM knowledge_document_versions WHERE tenant_id='demo-enterprise' AND document_id=%s",
                        (doc1["id"],),
                    )
                    conn.execute(
                        "INSERT INTO knowledge_index_jobs(tenant_id,id,document_id,document_version,status,profile,model,dimensions,chunker) SELECT 'foreign-enterprise',id,document_id,document_version,status,profile,model,dimensions,chunker FROM knowledge_index_jobs WHERE tenant_id='demo-enterprise' AND document_id=%s",
                        (doc1["id"],),
                    )
                    conn.execute(
                        "INSERT INTO knowledge_chunks(tenant_id,job_id,document_id,document_version,ordinal,start_char,end_char,content,content_sha256,embedding) SELECT 'foreign-enterprise',job_id,document_id,document_version,ordinal,start_char,end_char,'FOREIGN SECRET',content_sha256,embedding FROM knowledge_chunks WHERE tenant_id='demo-enterprise' AND document_id=%s",
                        (doc1["id"],),
                    )
                    conn.execute(
                        "UPDATE knowledge_documents SET active_index_job_id=(SELECT active_index_job_id FROM knowledge_documents WHERE tenant_id='demo-enterprise' AND id=%s) WHERE tenant_id='foreign-enterprise' AND id=%s",
                        (doc1["id"], doc1["id"]),
                    )
                vector = json.loads(literal)
                store = client.app.state.chat_store
                identity1 = Identity("demo-enterprise", user_rows[0]["id"])

                # Auto-binding is still explicit in the permission intersection.
                with psycopg.connect(db_url) as conn:
                    conn.execute(
                        "DELETE FROM identity_resource_grants WHERE tenant_id=%s AND role_id=%s "
                        "AND resource_type='tool' AND resource_id=%s",
                        (identity1.tenant_id, role_rows[0]["id"], KNOWLEDGE_TOOL_ID),
                    )

                async def resolve_without_tool_grant():
                    async with store.pool.connection() as conn:
                        principal = await resolve_principal(conn, identity1)
                        await resolve_agent_version_for_principal(conn, agent["id"], 1, principal)

                try:
                    client.portal.call(resolve_without_tool_grant)
                except ControlError as error:
                    assert error.status == 403
                else:
                    raise AssertionError("implicit dependency bypassed tool authorization")
                with psycopg.connect(db_url) as conn:
                    conn.execute(
                        "INSERT INTO identity_resource_grants(tenant_id,role_id,resource_type,resource_id) "
                        "VALUES(%s,%s,'tool',%s)",
                        (identity1.tenant_id, role_rows[0]["id"], KNOWLEDGE_TOOL_ID),
                    )

                async def fixed(_settings, texts):
                    return [vector for _ in texts]

                async def scope(identity=identity1):
                    async with store.pool.connection() as conn:
                        principal = await resolve_principal(conn, identity)
                        await resolve_agent_version_for_principal(conn, agent["id"], 1, principal)
                        return KnowledgeScope(
                            identity.tenant_id,
                            (kb,),
                            identity,
                            tuple(principal.role_ids),
                        )

                async def query(loader=scope):
                    return await search(
                        store,
                        get_settings(),
                        SearchInput(query="报工差异由谁复核"),
                        loader,
                    )

                with patch("eap_api.knowledge_retrieval.embed", fixed):
                    result = client.portal.call(query)
                assert {source.document_id for source in result.sources} == {
                    doc1["id"],
                    shared["id"],
                }
                assert all(source.document_title != "FOREIGN SECRET" for source in result.sources)

                async def foreign_scope():
                    return KnowledgeScope("foreign-enterprise", (kb,))

                with patch("eap_api.knowledge_retrieval.embed", fixed):
                    foreign = client.portal.call(query, foreign_scope)
                assert len(foreign.sources) == 1 and foreign.sources[0].content == "FOREIGN SECRET"
                check(
                    client.post(
                        "/api/v1/auth/login",
                        json={"username": "reader-one", "password": password},
                    )
                )
                assert {base["id"] for base in check(client.get("/api/v1/knowledge-bases"))} == {kb}
                for source in result.sources:
                    response = client.get(source.url)
                    assert check(response)["document_id"] == source.document_id
                    assert response.headers["Cache-Control"] == "no-store"
                forbidden_job = check(client.get(f"{BASE}/{kb}/documents/{doc2['id']}/index-jobs"))[
                    0
                ]["id"]
                assert (
                    client.get(
                        f"/api/v1/knowledge-bases/{kb}/sources/{forbidden_job}/0"
                    ).status_code
                    == 404
                )
                assert (
                    client.get(
                        f"/api/v1/knowledge-bases/{other_kb}/sources/{forbidden_job}/0"
                    ).status_code
                    == 404
                )

                # Change a document grant while the external query embedding is pending.
                async def revoke_during_embedding(settings, texts):
                    async with store.pool.connection() as conn:
                        await conn.execute(
                            "DELETE FROM knowledge_document_user_grants WHERE tenant_id=%s AND document_id=%s",
                            (identity1.tenant_id, doc1["id"]),
                        )
                    return await fixed(settings, texts)

                with patch("eap_api.knowledge_retrieval.embed", revoke_during_embedding):
                    revoked = client.portal.call(query)
                assert {source.document_id for source in revoked.sources} == {shared["id"]}
                scope_calls = 0

                async def revoke_after_scoring():
                    nonlocal scope_calls
                    scope_calls += 1
                    if scope_calls == 3:
                        async with store.pool.connection() as conn:
                            await conn.execute(
                                "UPDATE knowledge_documents SET access_level='restricted' WHERE tenant_id=%s AND id=%s",
                                (identity1.tenant_id, shared["id"]),
                            )
                    return await scope()

                with patch("eap_api.knowledge_retrieval.embed", fixed):
                    assert client.portal.call(query, revoke_after_scoring).no_answer
                # Grant-only changes restore retrieval on the SAME published index.
                job_before = check(client.get(f"{BASE}/{kb}/documents/{doc1['id']}"))[
                    "active_index_job_id"
                ]
                check(
                    client.put(
                        f"{BASE}/{kb}/documents/{doc1['id']}/grants",
                        json={
                            "access_level": "restricted",
                            "user_ids": [identity1.user_id],
                        },
                    )
                )
                with patch("eap_api.knowledge_retrieval.embed", fixed):
                    granted = client.portal.call(query)
                assert {source.document_id for source in granted.sources} == {doc1["id"]}
                assert (
                    check(client.get(f"{BASE}/{kb}/documents/{doc1['id']}"))["active_index_job_id"]
                    == job_before
                )
                check(
                    client.put(
                        f"{BASE}/{kb}/documents/{doc1['id']}/grants",
                        json={"access_level": "restricted"},
                    )
                )
                with patch("eap_api.knowledge_retrieval.embed", fixed):
                    assert client.portal.call(query).no_answer
                with psycopg.connect(db_url) as conn:
                    conn.execute(
                        "UPDATE knowledge_documents SET access_level='tenant' WHERE tenant_id=%s AND id=%s",
                        (identity1.tenant_id, shared["id"]),
                    )
                print(
                    "PASS: admin grant counts, empty-ACL denial, grant without reindex, immediate revoke, tool-grant intersection, tenant/source isolation and mid-query revocation"
                )

                async def make_run():
                    session = await store.create_session(identity1, "知识 MCP 合同", agent["id"])
                    runs = RunStore(store)
                    run, _ = await runs.create(
                        session["id"],
                        identity1,
                        "报工差异由谁复核",
                        uuid4().hex,
                        None,
                        {"agent_id": agent["id"], "agent_version": 1},
                    )
                    assert await runs.start(run["id"])
                    return run

                run = client.portal.call(make_run)
                ticket = runtime_ticket(get_settings(), run["id"])

                async def guard():
                    await scope()

                async def call_tool():
                    tools = await bound_tools(
                        store,
                        get_settings(),
                        [VersionRef(id=KNOWLEDGE_TOOL_ID, version=1)],
                        identity1,
                        guard,
                        knowledge_ticket=ticket,
                    )
                    assert set(tools[0].args) == {"query"}
                    return await tools[0].ainvoke({"query": "报工数量差异超过五件由谁复核？"})

                actual = json.loads(client.portal.call(call_tool))
                assert actual["sources"] and all(
                    source["document_id"] == shared["id"] for source in actual["sources"]
                )
                assert ticket not in json.dumps(actual)
                cards = knowledge_sources(KNOWLEDGE_TOOL_NAME, json.dumps(actual))
                assert cards and all("content" not in card for card in cards)
                client.portal.call(
                    RunStore(store).emit,
                    run["id"],
                    "tool.completed",
                    {
                        "tool_call_id": "citation-check",
                        "name": KNOWLEDGE_TOOL_NAME,
                        "category": "tool",
                        "display_name": "知识检索",
                        "summary": json.dumps(actual)[:2000],
                        "sources": cards,
                    },
                )
                replay = check(client.get(f"/api/v1/sessions/{run['session_id']}/transcript-events"))
                citation_event = next(item for item in replay if item["kind"] == "tool.completed")
                assert citation_event["data"]["sources"] == cards
                assert check(client.get(cards[0]["url"]))["document_id"] == shared["id"]
                # The independent MCP process must use persisted KB policy, too.
                with psycopg.connect(db_url) as conn:
                    conn.execute(
                        "UPDATE knowledge_bases SET retrieval_config=jsonb_set(retrieval_config,'{search_method}', '\"full_text\"') WHERE tenant_id=%s AND id=%s",
                        (identity1.tenant_id, kb),
                    )
                lexical = json.loads(client.portal.call(call_tool))
                assert lexical["sources"] and all(
                    source["search_method"] == "full_text"
                    and source["vector_score"] is None
                    and source["document_id"] == shared["id"]
                    for source in lexical["sources"]
                )
                assert lexical["diagnostics"][0]["config"]["search_method"] == "full_text"
                client.portal.call(RunStore(store).finish, run["id"], "succeeded")
                try:
                    client.portal.call(call_tool)
                except ControlError as error:
                    assert error.code == "mcp_tool_failed"
                else:
                    raise AssertionError("finished runtime ticket accepted")
                check(client.put(f"{BASE}/{kb}/roles", json={"role_ids": [role_rows[1]["id"]]}))
                assert check(client.get("/api/v1/agents")) == []
                assert check(client.get("/api/v1/knowledge-bases")) == []
                assert client.get(result.sources[0].url).status_code == 404
                assert client.get(cards[0]["url"]).status_code == 404
                check(client.post("/api/v1/auth/logout"), 204)
                assert client.get(cards[0]["url"]).status_code == 401
                print(
                    "PASS: actual governed MCP binding, persisted source cards, authenticated no-store details, completed-run denial and immediate KB revocation"
                )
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
