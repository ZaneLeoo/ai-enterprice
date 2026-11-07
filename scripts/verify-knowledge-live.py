"""Explicit paid Qwen + DeepSeek + governed MCP acceptance in a disposable database."""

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
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

import httpx
import psycopg
from alembic import command
from alembic.config import Config
from cryptography.fernet import Fernet
from eap_api.admin_auth import PBKDF_ROUNDS
from eap_api.config import get_settings
from eap_api.knowledge_contract import KNOWLEDGE_MCP_URL, KNOWLEDGE_TOOL_ID
from eap_api.knowledge_index import IndexWorker
from eap_api.main import create_app
from eap_api.mcp_catalog import mcp_session as original_session
from fastapi.testclient import TestClient
from psycopg import sql
from sqlalchemy.engine import make_url

ADMIN = "/api/v1/admin"
BASE = ADMIN + "/knowledge-bases"


async def parked(_self):
    await asyncio.Event().wait()


@asynccontextmanager
async def local_mcp(target):
    # Remap the test subprocess only; real MCP HTTP, identity ticket and providers.
    actual = (
        replace(target, url="http://127.0.0.1:8011/mcp")
        if target.url == KNOWLEDGE_MCP_URL
        else target
    )
    async with original_session(actual) as client:
        yield client


def main():
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    if "--siliconflow-chat" in sys.argv:
        # Explicit acceptance alternative; never changes the deployment's model configuration.
        settings = get_settings()
        os.environ.update(
            EAP_MODEL_BASE_URL=str(settings.embedding_base_url),
            EAP_MODEL_API_KEY=settings.embedding_api_key.get_secret_value(),
            EAP_MODEL_NAME="Qwen/Qwen3-30B-A3B-Instruct-2507",
            EAP_MODEL_PROVIDER="openai-compatible",
            EAP_MODEL_THINKING="false",
            EAP_MODEL_ALLOWED_HOSTS=settings.model_allowed_hosts
            + ",api.siliconflow.cn",
        )
        get_settings.cache_clear()
    fixtures = Path("/fixtures")
    cases = json.loads((fixtures / "evaluation.json").read_text(encoding="utf-8"))
    url = make_url(get_settings().database_url.get_secret_value())
    target = "eap_kb_live_" + uuid4().hex
    admin_url = url.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    password, salt = secrets.token_urlsafe(24), secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF_ROUNDS).hex()
    child = None
    report = {
        "kind": "synthetic-engineering-acceptance",
        "chat_model": os.environ.get("EAP_MODEL_NAME"),
        "retrieval": [],
        "runs": [],
    }
    with (
        psycopg.connect(admin_url, autocommit=True) as admin,
        TemporaryDirectory() as root,
    ):
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ.update(
                EAP_ENVIRONMENT="test",
                EAP_CHAT_ENABLED="true",
                EAP_DATABASE_URL=url.set(database=target).render_as_string(
                    hide_password=False
                ),
                EAP_ADMIN_USERNAME="live-kb-admin",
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
                    if (
                        httpx.get(
                            "http://127.0.0.1:8011/healthz", timeout=1
                        ).status_code
                        == 200
                    ):
                        break
                except httpx.HTTPError:
                    pass
                assert time.monotonic() < deadline and child.poll() is None, (
                    "test MCP start failed"
                )
                time.sleep(0.1)
            with (
                patch("eap_api.mcp_catalog.mcp_session", local_mcp),
                patch("eap_api.runtime_bindings.mcp_session", local_mcp),
                patch.object(IndexWorker, "loop", parked),
                TestClient(create_app()) as client,
            ):

                def checked(response, status=200):
                    assert response.status_code == status, (
                        response.status_code,
                        response.json().get("error"),
                    )
                    return response.json() if status != 204 else None

                checked(
                    client.post(
                        ADMIN + "/login",
                        json={"username": "live-kb-admin", "password": password},
                    )
                )
                kb = checked(client.post(BASE, json={"name": "模拟企业验收资料"}), 201)[
                    "id"
                ]
                documents = {}
                for source in sorted(fixtures.glob("*.md")):
                    doc = checked(
                        client.post(
                            f"{BASE}/{kb}/documents",
                            data={"title": source.stem, "access_level": "tenant"},
                            files={
                                "file": (
                                    source.name,
                                    source.read_bytes(),
                                    "text/markdown",
                                )
                            },
                        ),
                        201,
                    )
                    assert client.portal.call(client.app.state.index_worker.run_next)
                    detail = checked(client.get(f"{BASE}/{kb}/documents/{doc['id']}"))
                    assert detail["active_index_job_id"], "actual Qwen index failed"
                    documents[source.name] = doc
                for case in cases:
                    found = checked(
                        client.post(
                            f"{BASE}/{kb}/search", json={"query": case["query"]}
                        )
                    )
                    filenames = [
                        source["original_filename"] for source in found["sources"]
                    ]
                    ok = (
                        case["source"] in filenames
                        if case["source"]
                        else found["no_answer"]
                    )
                    report["retrieval"].append(
                        {
                            "id": case["id"],
                            "passed": ok,
                            "expected": case["source"],
                            "returned": filenames,
                            "scores": [
                                round(item["score"], 4) for item in found["sources"]
                            ],
                        }
                    )
                    assert ok, report["retrieval"][-1]
                    if case["source"]:
                        assert filenames[0] == case["source"], report["retrieval"][-1]
                        assert any(
                            case["answer_contains"] in item["content"]
                            for item in found["sources"]
                        )
                print(
                    "PASS: actual Qwen sample retrieval top-1=4/4, recall@5=4/4, unrelated no-answer=2/2"
                )

                model = checked(client.post(ADMIN + "/models/import-local"), 201)
                agent = checked(
                    client.post(
                        ADMIN + "/agents",
                        json={
                            "draft": {
                                "name": "模拟知识验收助手",
                                "model_id": model["id"],
                                "prompt": "你是企业知识助手。问题涉及制度必须先检索。简洁回答。来源使用返回 URL 的 Markdown 链接并写 v1。资料不足时明确写资料不足，不能用常识补造企业制度。",
                                "tools": [{"id": KNOWLEDGE_TOOL_ID, "version": 1}],
                                "knowledge_bases": [kb],
                            }
                        },
                    ),
                    201,
                )
                checked(client.post(f"{ADMIN}/agents/{agent['id']}/publish"), 201)
                user = checked(
                    client.post(
                        ADMIN + "/identity/users",
                        json={
                            "username": "kb-live-reader",
                            "display_name": "模拟验收读者",
                            "password": password,
                        },
                    ),
                    201,
                )
                role = checked(
                    client.post(
                        ADMIN + "/identity/roles",
                        json={
                            "name": "知识验收角色",
                            "permissions": [
                                "chat.use",
                                "agent.use",
                                "tool.use",
                                "knowledge_base.use",
                            ],
                            "resources": [
                                {"resource_type": "agent", "resource_id": agent["id"]},
                                {
                                    "resource_type": "tool",
                                    "resource_id": KNOWLEDGE_TOOL_ID,
                                },
                                {"resource_type": "knowledge_base", "resource_id": kb},
                            ],
                        },
                    ),
                    201,
                )
                checked(
                    client.put(
                        f"{ADMIN}/identity/users/{user['id']}/roles",
                        json={"role_ids": [role["id"]]},
                    ),
                    204,
                )
                checked(
                    client.post(
                        "/api/v1/auth/login",
                        json={"username": "kb-live-reader", "password": password},
                    )
                )

                def run_question(question):
                    session = checked(
                        client.post(
                            "/api/v1/sessions",
                            json={"title": "知识验收", "agent_id": agent["id"]},
                        ),
                        201,
                    )
                    run = checked(
                        client.post(
                            f"/api/v1/sessions/{session['id']}/runs",
                            json={"message": question},
                            headers={"Idempotency-Key": str(uuid4())},
                        ),
                        202,
                    )
                    deadline = time.monotonic() + 75
                    while True:
                        done = checked(client.get(f"/api/v1/runs/{run['id']}"))
                        if done["status"] in {
                            "succeeded",
                            "failed",
                            "cancelled",
                            "interrupted",
                        }:
                            break
                        assert time.monotonic() < deadline, "live Agent timed out"
                        time.sleep(0.2)
                    assert done["status"] == "succeeded", done.get("error_code")
                    events = checked(
                        client.get(
                            f"/api/v1/sessions/{session['id']}/transcript-events"
                        )
                    )
                    assert any(
                        item["kind"] == "tool.completed"
                        and item["data"].get("name") == "knowledge_search"
                        for item in events
                    ), {
                        "output": done["output"],
                        "tools": [
                            item["data"]
                            for item in events
                            if item["kind"] in {"tool.completed", "tool.failed"}
                        ],
                    }
                    assert "context_token" not in json.dumps(events), (
                        "runtime ticket leaked into events"
                    )
                    assert any(
                        item["kind"] == "message.completed"
                        and item["data"]["text"] == done["output"]
                        for item in events
                    )
                    report["runs"].append(
                        {
                            "question": question,
                            "output": done["output"],
                            "status": done["status"],
                        }
                    )
                    return done["output"], events

                question = (
                    "请调用 knowledge_search 检索并依据企业文档回答："
                    + cases[0]["query"]
                )
                output, _ = run_question(question)
                assert (
                    "班组长" in output
                    and "v1" in output
                    and f"/api/v1/knowledge-bases/{kb}/sources/" in output
                ), output
                import re

                link = re.search(r"\]\((/api/v1/knowledge-bases/[^)\s]+)\)", output)
                assert link, "missing source Markdown link"
                source_url = link.group(1)
                assert "班组长" in checked(client.get(source_url))["content"]
                print(
                    "PASS: published Agent -> actual chat model -> governed MCP -> Qwen embedding -> streamed cited answer; protected source readable"
                )

                for document in documents.values():
                    checked(
                        client.delete(f"{BASE}/{kb}/documents/{document['id']}"), 204
                    )
                assert client.get(source_url).status_code == 404
                output, events = run_question(question)
                assert "资料不足" in output and "/sources/" not in output, output
                assert any(
                    item["kind"] == "tool.completed"
                    and '"no_answer": true' in item["data"].get("summary", "")
                    for item in events
                )
                checked(client.put(f"{BASE}/{kb}/roles", json={"role_ids": []}))
                assert checked(client.get("/api/v1/knowledge-bases")) == []
                assert checked(client.get("/api/v1/agents")) == []
                assert client.get(source_url).status_code == 404
                print(
                    "PASS: actual no-answer has no fabricated citation; deleted source and revoked Agent/KB denied"
                )
                if Path("/results").is_dir():
                    Path("/results/knowledge-live.json").write_text(
                        json.dumps(report, ensure_ascii=False, indent=2),
                        encoding="utf-8",
                    )
        finally:
            if child:
                child.terminate()
                child.wait(timeout=15)
            assert target.startswith("eap_kb_live_") and len(target) == 44
            admin.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


main()
