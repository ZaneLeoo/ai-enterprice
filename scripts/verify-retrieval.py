"""Isolated real pgvector retrieval and independent MCP protocol contracts."""

import asyncio
import hashlib
import logging
import os
import secrets
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

import psycopg
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from psycopg import sql
from sqlalchemy.engine import make_url

from eap_api.admin_auth import PBKDF_ROUNDS
from eap_api.config import get_settings
from eap_api.knowledge_contract import KNOWLEDGE_MCP_URL
from eap_api.knowledge_index import IndexWorker
from eap_api.main import create_app
from eap_api.mcp_catalog import McpConnection, mcp_session, remote_tools

BASE = "/api/v1/admin/knowledge-bases"


async def parked(_self):
    await asyncio.Event().wait()


async def vectors(_settings, texts):
    return [[1.0] + [0.0] * 1023 for _ in texts]


async def no_match(_settings, texts):
    return [[0.0, 1.0] + [0.0] * 1022 for _ in texts]


async def verify_mcp():
    target = McpConnection("knowledge", KNOWLEDGE_MCP_URL, 1)
    async with mcp_session(target) as client:
        tools = await remote_tools(client, target)
        assert set(tools) == {"knowledge_search"} and tools["knowledge_search"].read_only
        assert set(tools["knowledge_search"].input_schema["properties"]) == {
            "query",
            "context_token",
        }
        result = await client.call_tool(
            "knowledge_search", {"query": "工单规范", "context_token": "invalid-secret"}
        )
        assert result.is_error and "invalid-secret" not in str(result)
    print(
        "PASS: actual independent MCP discovery and tool call; invalid context denied without echo"
    )


def main():
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    url = make_url(get_settings().database_url.get_secret_value())
    target = "eap_retrieval_check_" + uuid4().hex
    admin_url = url.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    password, salt = secrets.token_urlsafe(24), secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF_ROUNDS).hex()
    with psycopg.connect(admin_url, autocommit=True) as admin, TemporaryDirectory() as root:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ.update(
                EAP_ENVIRONMENT="test",
                EAP_CHAT_ENABLED="true",
                EAP_DATABASE_URL=url.set(database=target).render_as_string(hide_password=False),
                EAP_ADMIN_USERNAME="search-admin",
                EAP_ADMIN_PASSWORD_HASH=f"pbkdf2-sha256${salt.hex()}${digest}",
                EAP_KNOWLEDGE_STORAGE_DIR=root,
            )
            if "--live" not in sys.argv:
                os.environ["EAP_EMBEDDING_API_KEY"] = "offline-only"
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            with patch.object(IndexWorker, "loop", parked), TestClient(create_app()) as client:
                assert (
                    client.post(
                        "/api/v1/admin/login",
                        json={"username": "search-admin", "password": password},
                    ).status_code
                    == 200
                )
                kb = client.post(BASE, json={"name": "MES 规范"}).json()["id"]
                empty_kb = client.post(BASE, json={"name": "空知识库"}).json()["id"]
                endpoint = f"{BASE}/{kb}/documents"
                content = "# 报工差异复核规范\n报工完成后核对良品数量。数量差异超过五件时，必须提交班组长复核后才能结算。"
                doc = client.post(
                    endpoint,
                    data={"title": "MES 报工差异复核"},
                    files={"file": ("reporting.md", content.encode(), "text/markdown")},
                ).json()
                query = {"query": "报工数量差异超过五件应该由谁复核？"}
                if "--live" in sys.argv:
                    assert client.portal.call(client.app.state.index_worker.run_next)
                    found = client.post(f"{BASE}/{kb}/search", json=query)
                    assert found.status_code == 200 and not found.json()["no_answer"], found.json()
                    source = found.json()["sources"][0]
                    assert source["document_id"] == doc["id"] and source["score"] >= 0.45
                    print(
                        "PASS: real Qwen document/query embeddings and exact pgvector semantic retrieval with expected source"
                    )
                else:
                    with patch("eap_api.knowledge_index.embed", vectors):
                        assert client.portal.call(client.app.state.index_worker.run_next)
                    with patch("eap_api.knowledge_retrieval.embed", vectors):
                        source = client.post(f"{BASE}/{kb}/search", json=query).json()["sources"][0]
                assert source["document_title"] == "MES 报工差异复核"
                assert source["document_version"] == 1 and source["content"] == content
                assert source["citation_id"] == f"KB:{doc['id']}:v1:c0"
                assert source["url"].startswith("/api/v1/knowledge-bases/")
                assert not {"storage_key", "embedding", "tenant_id"}.intersection(source)
                with patch(
                    "eap_api.knowledge_retrieval.embed",
                    side_effect=AssertionError("must not call provider"),
                ):
                    result = client.post(f"{BASE}/{empty_kb}/search", json=query).json()
                    assert result["no_answer"] and not result["sources"]
                with patch("eap_api.knowledge_retrieval.embed", no_match):
                    result = client.post(
                        f"{BASE}/{kb}/search", json={**query, "min_score": 1}
                    ).json()
                    assert result["no_answer"] and not result["sources"]
                client.put(f"{BASE}/{kb}", json={"name": "MES 规范", "enabled": False})
                with patch(
                    "eap_api.knowledge_retrieval.embed",
                    side_effect=AssertionError("must not call provider"),
                ):
                    assert client.post(f"{BASE}/{kb}/search", json=query).json()["no_answer"]
                assert (
                    client.post(f"{BASE}/{kb}/search", json={"query": "x", "top_k": 21}).status_code
                    == 422
                )
                print(
                    "PASS: source version/offset/citation contract, bounded search, score threshold, empty and disabled bases"
                )
        finally:
            assert target.startswith("eap_retrieval_check_") and len(target) == 52
            admin.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))
    if "--mcp" in sys.argv:
        asyncio.run(verify_mcp())


if __name__ == "__main__":
    main()
