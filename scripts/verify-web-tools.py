"""Isolated PG/Redis/HTTP/Deep Agents contracts; --live also calls paid web APIs.

Run in an API container with scripts mounted at /checks. Does not modify the
deployment's users, roles, Agent bindings or balances. Prints counts only.
"""

import asyncio
import json
import logging
import os
import sys
from functools import partial
from unittest.mock import patch
from uuid import uuid4

import httpx
import psycopg
from alembic import command
from alembic.config import Config
from cryptography.fernet import Fernet
from eap_api.agent_runtime import AgentRuntime
from eap_api.config import get_settings
from eap_api.control_errors import ControlError
from eap_api.control_tools import seed_builtin_tools
from eap_api.identity import hash_password
from check_worker import running_worker
from eap_api.main import create_app
from eap_api.store import Identity
from eap_api.tools import builtin_tools
from eap_api.web_config import WebSettings, web_settings
from eap_api.web_contract import WEB_TOOL_NAMES
from eap_api.web_search import create_web_tools
from psycopg import sql
from pydantic import SecretStr
from sqlalchemy.engine import make_url

PASSWORD = "isolated-web-test-password"
TEST_KEY = "isolated-web-provider-key"
PAGE_URL = "https://www.example.com/reference"


async def request(client, method, path, status=200, **kwargs):
    response = await client.request(method, path, **kwargs)
    assert response.status_code == status, (
        method,
        path,
        response.status_code,
        response.json().get("error", {}).get("code"),
    )
    return response.json() if response.content else None


async def finished(client, run_id):
    for _ in range(600):
        run = await request(client, "GET", f"/runs/{run_id}")
        if run["status"] in {"succeeded", "failed", "cancelled", "interrupted"}:
            return run
        await asyncio.sleep(0.05)
    raise AssertionError("Run did not finish")


async def verify():
    state = {"tool": "web_search", "expected": WEB_TOOL_NAMES, "pause": False}
    ready, release = asyncio.Event(), asyncio.Event()
    external_calls = []

    async def web_response(wire):
        external_calls.append(wire.url.path)
        assert wire.headers["authorization"] == "Bearer " + TEST_KEY
        if wire.url.path.endswith("/fetch"):
            return httpx.Response(200, json={"title": "公开资料", "content": "# 正文\n" * 1000})
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "title": "公开资料",
                        "url": PAGE_URL,
                        "snippet": "公开摘要",
                        "summary": "长摘要" * 400,
                        "content": "公开正文" * 2000,
                        "site_name": "Example",
                        "site_icon": "https://www.example.com/favicon.ico",
                        "date": "2026-11-11T00:00:00Z",
                    }
                ]
            },
        )

    def bound_builtins(*, model_settings=None, artifact_submit=None):
        ordinary = [tool for tool in builtin_tools(artifact_submit=artifact_submit) if tool.name not in WEB_TOOL_NAMES]
        return ordinary + create_web_tools(
            model_settings=model_settings,
            configured=WebSettings(api_key=SecretStr(TEST_KEY)),
            transport=httpx.MockTransport(web_response),
        )

    async def model_response(wire):
        payload = json.loads(wire.content)
        exposed = {tool["function"]["name"] for tool in payload.get("tools", [])}
        assert exposed & WEB_TOOL_NAMES == set(state["expected"])
        after = any(message["role"] == "tool" for message in payload["messages"])
        if after or state["tool"] is None:
            delta, reason = {"content": "已按实际工具结果完成回答。"}, "stop"
        else:
            if state["pause"]:
                ready.set()
                await release.wait()
            arguments = (
                {"query": "公开资料 site:example.com", "need_content": True}
                if state["tool"] == "web_search"
                else {"url": PAGE_URL}
            )
            delta, reason = (
                {
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": "web-contract-call",
                            "type": "function",
                            "function": {
                                "name": state["tool"],
                                "arguments": json.dumps(arguments),
                            },
                        }
                    ]
                },
                "tool_calls",
            )
        frames = [
            "data: "
            + json.dumps(
                {
                    "id": "model-after" if after else "model-before",
                    "object": "chat.completion.chunk",
                    "created": 0,
                    "model": "contract",
                    "choices": [{"index": 0, "delta": part, "finish_reason": finish}],
                }
            )
            + "\n\n"
            for part, finish in [(delta, None), ({}, reason)]
        ]
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            text="".join(frames) + "data: [DONE]\n\n",
        )

    runtime_factory = partial(AgentRuntime, transport=httpx.MockTransport(model_response))
    with (
        patch("eap_api.run_manager.AgentRuntime", runtime_factory),
        patch("eap_api.runtime_bindings.builtin_tools", bound_builtins),
    ):
        app = create_app()
        async with app.router.lifespan_context(app), running_worker(app):
            transport = httpx.ASGITransport(app=app)
            async with (
                httpx.AsyncClient(
                    transport=transport, base_url="http://test.local/api/v1"
                ) as admin,
                httpx.AsyncClient(
                    transport=transport, base_url="http://test.local/api/v1"
                ) as owner,
                httpx.AsyncClient(
                    transport=transport, base_url="http://test.local/api/v1"
                ) as other,
            ):
                await request(
                    admin,
                    "POST",
                    "/admin/login",
                    json={"username": "web-admin", "password": PASSWORD},
                )
                inventory = await request(admin, "GET", "/admin/tools")
                search = next(tool for tool in inventory if tool["id"] == "builtin:web_search")
                fetch = next(tool for tool in inventory if tool["id"] == "builtin:web_fetch")
                refs = [
                    {"id": search["id"], "version": 1},
                    {"id": fetch["id"], "version": 1},
                ]
                for item in (search, fetch):
                    versions = await request(admin, "GET", f"/admin/tools/{item['id']}/versions")
                    assert len(versions) == 1
                    assert versions[0]["spec"]["input_schema"]["type"] == "object"
                    assert TEST_KEY not in json.dumps(versions)
                model = await request(
                    admin,
                    "POST",
                    "/admin/models",
                    201,
                    json={
                        "display_name": "隔离普通模型",
                        "api_key": "offline-model-key",
                        "config": {
                            "base_url": "https://api.openai.com/v1",
                            "model_name": "contract",
                        },
                    },
                )
                agent = await request(
                    admin,
                    "POST",
                    "/admin/agents",
                    201,
                    json={
                        "draft": {
                            "name": "隔离联网助手",
                            "model_id": model["id"],
                            "prompt": "准确回答。",
                            "tools": refs[:1],
                        },
                    },
                )
                await request(admin, "POST", f"/admin/agents/{agent['id']}/publish", 201)
                full_agent = await request(admin, "POST", "/admin/agents", 201, json={"draft": {
                    "name": "完整联网助手", "model_id": model["id"], "tools": refs}})
                await request(admin, "POST", f"/admin/agents/{full_agent['id']}/publish", 201)
                offline_agent = await request(admin, "POST", "/admin/agents", 201, json={"draft": {
                    "name": "普通助手", "model_id": model["id"], "tools": [
                        {"id": "builtin:calculator", "version": 1}]}})
                await request(admin, "POST", f"/admin/agents/{offline_agent['id']}/publish", 201)
                role_payload = {
                    "name": "隔离搜索角色",
                    "permissions": ["chat.use", "agent.use"],
                    "agent_ids": [agent["id"], full_agent["id"], offline_agent["id"]],
                }
                role = await request(admin, "POST", "/admin/identity/roles", 201, json=role_payload)
                users = []
                for name, user_client in (("web-user", owner), ("web-other", other)):
                    user = await request(
                        admin,
                        "POST",
                        "/admin/identity/users",
                        201,
                        json={
                            "username": name,
                            "display_name": name,
                            "password": PASSWORD,
                        },
                    )
                    users.append(user)
                    await request(
                        admin,
                        "PUT",
                        f"/admin/identity/users/{user['id']}/roles",
                        204,
                        json={"role_ids": [role["id"]]},
                    )
                    await request(
                        user_client,
                        "POST",
                        "/auth/login",
                        json={"username": name, "password": PASSWORD},
                    )

                catalog = await request(owner, "GET", "/agents")
                available = {item["id"]: item["web_search_available"] for item in catalog}
                assert available == {
                    agent["id"]: True, full_agent["id"]: True, offline_agent["id"]: False}

                async def start(agent_id=None, *, web_search_enabled=True):
                    session = await request(
                        owner, "POST", "/sessions", 201, json={"agent_id": agent_id or full_agent["id"]}
                    )
                    run = await request(
                        owner,
                        "POST",
                        f"/sessions/{session['id']}/runs",
                        202,
                        headers={"Idempotency-Key": uuid4().hex},
                        json={
                            "message": "请查询公开互联网资料。",
                            **({"web_search_enabled": web_search_enabled}
                               if web_search_enabled is not None else {}),
                        },
                    )
                    return session, run

                async def check_run(agent_id=None, expected=True, *, web_search_enabled=True):
                    session, run = await start(agent_id, web_search_enabled=web_search_enabled)
                    done = await finished(owner, run["id"])
                    assert done["status"] == "succeeded", done.get("error_code")
                    assert done["snapshot"]["web_search_enabled"] is bool(web_search_enabled)
                    events = await request(
                        owner, "GET", f"/sessions/{session['id']}/transcript-events"
                    )
                    completed = [
                        event
                        for event in events
                        if event["kind"] == "tool.completed"
                        and event["data"]["name"] == state["tool"]
                    ]
                    assert bool(completed) is expected
                    if expected:
                        data = completed[0]["data"]
                        assert len(data["summary"]) <= 2000 and data["duration_ms"] >= 0
                        assert len(data["sources"]) == 1 and data["sources"][0]["url"] == PAGE_URL
                        assert "content" not in data["sources"][0]
                        assert data["display_name"] == (
                            "网络搜索" if state["tool"] == "web_search" else "网页读取"
                        )
                        stream = await owner.get(f"/runs/{run['id']}/events")
                        assert stream.status_code == 200 and '"source_type": "url"' in stream.text
                        assert events == await request(
                            owner, "GET", f"/sessions/{session['id']}/transcript-events"
                        )
                        assert TEST_KEY not in json.dumps(events)
                        await request(
                            other,
                            "GET",
                            f"/sessions/{session['id']}/transcript-events",
                            404,
                        )
                    return session, done

                state.update(tool=None, expected=set())
                before = len(external_calls)
                off_session, off_run = await check_run(expected=False, web_search_enabled=None)
                assert not any(
                    ref["id"] in {"builtin:web_search", "builtin:web_fetch"}
                    for ref in off_run["snapshot"]["tool_refs"])
                replay = await request(owner, "POST", f"/sessions/{off_session['id']}/runs", 202,
                    headers={"Idempotency-Key": off_run["idempotency_key"]},
                    json={"message": off_run["input"], "web_search_enabled": False})
                assert replay["id"] == off_run["id"]
                conflict = await request(owner, "POST", f"/sessions/{off_session['id']}/runs", 409,
                    headers={"Idempotency-Key": off_run["idempotency_key"]},
                    json={"message": off_run["input"], "web_search_enabled": True})
                assert conflict["error"]["code"] == "idempotency_conflict"
                await request(owner, "POST", f"/sessions/{off_session['id']}/runs", 422,
                    headers={"Idempotency-Key": uuid4().hex},
                    json={"message": "非法选项", "web_search_enabled": "false"})
                await check_run(expected=False, web_search_enabled=False)
                _, ordinary = await check_run(offline_agent["id"], expected=False)
                assert [ref["id"] for ref in ordinary["snapshot"]["tool_refs"]] == ["builtin:calculator"]
                for tool_name in WEB_TOOL_NAMES:
                    state["tool"] = tool_name
                    await check_run(expected=False, web_search_enabled=False)
                assert len(external_calls) == before
                print("PASS: default-off search/fetch, persisted Run option, idempotent replay/conflict, Agent capability boundary")

                state.update(tool="web_search", expected=WEB_TOOL_NAMES)
                await check_run()
                state["tool"] = "web_fetch"
                await check_run()
                state.update(tool="web_search", expected={"web_search"})
                await check_run(agent["id"])
                state["tool"] = "web_fetch"
                before = len(external_calls)
                await check_run(agent["id"], expected=False)
                assert len(external_calls) == before
                print(
                    "PASS: built-in registry/schema, Agent bindings, real graph, full source SSE/replay and session isolation"
                )

                await request(admin, "PUT", f"/admin/identity/roles/{role['id']}", json={**role_payload, "agent_ids": []})
                await request(owner, "POST", "/sessions", 403, json={"agent_id": full_agent["id"]})
                await request(admin, "PUT", f"/admin/identity/roles/{role['id']}", json=role_payload)
                print("PASS: Agent authorization and unbound tool rejection")

                state.update(expected=WEB_TOOL_NAMES, pause=True)
                before = len(external_calls)
                session, run = await start()
                await asyncio.wait_for(ready.wait(), 10)
                await request(
                    admin,
                    "PATCH",
                    f"/admin/tools/{search['id']}",
                    json={"display_name": "网络搜索", "enabled": False},
                )
                release.set()
                for _ in range(200):
                    done = await app.state.run_manager.runs.get(run["id"], Identity("demo-enterprise", users[0]["id"]))
                    if done["status"] == "failed":
                        break
                    await asyncio.sleep(.05)
                await seed_builtin_tools(app.state.chat_store)
                seeded = await request(admin, "GET", f"/admin/tools/{search['id']}")
                assert not seeded["enabled"] and seeded["current_version"] == 1
                await request(admin, "PATCH", f"/admin/tools/{search['id']}", json={"display_name": "网络搜索", "enabled": True})
                assert done["status"] == "failed" and done["error_code"] == "tool_disabled"
                assert len(external_calls) == before
                events = await request(owner, "GET", f"/sessions/{session['id']}/transcript-events")
                assert not any(event["kind"] == "tool.completed" for event in events)
                audit = await request(
                    admin, "GET", "/admin/audit", params={"tool_name": "web_search"}
                )
                assert audit["total"] > 0 and TEST_KEY not in json.dumps(audit)
                print(
                    "PASS: emergency disable during model generation blocks outbound dispatch; append-only sanitized audit"
                )


async def verify_live(configured):
    tools = {tool.name: tool for tool in create_web_tools(configured=configured)}
    try:
        search = json.loads(
            await tools["web_search"].ainvoke(
                {"query": "DeepSeek 搜索 API site:api-docs.deepseek.com", "count": 3}
            )
        )
        assert search["results"] and search["sources"]
        fetched = json.loads(
            await tools["web_fetch"].ainvoke(
                {
                    "url": "https://api-docs.deepseek.com/zh-cn/guides/search/",
                    "max_chars": 4000,
                }
            )
        )
        assert fetched["content"] and fetched["sources"]
        print(
            json.dumps(
                {
                    "live_provider": "deepseek",
                    "search_results": len(search["results"]),
                    "source_icons": sum(
                        bool(source.get("site_icon")) for source in search["sources"]
                    ),
                    "fetch_chars": len(fetched["content"]),
                    "fetch_truncated": fetched["content_truncated"],
                }
            )
        )
    except ControlError as error:
        raise SystemExit("LIVE web check failed: " + error.code) from None


def main():
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    base = make_url(get_settings().database_url.get_secret_value())
    live = web_settings() if "--live" in sys.argv else None
    target = "eap_web_" + uuid4().hex
    admin_url = base.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    env = {
        "EAP_DATABASE_URL": base.set(database=target).render_as_string(hide_password=False),
        "EAP_ENVIRONMENT": "test",
        "EAP_CHAT_ENABLED": "true",
        "EAP_MCP_URL": "",
        "EAP_KNOWLEDGE_MCP_ENABLED": "false",
        "EAP_IDENTITY_TENANT_ID": "demo-enterprise",
        "EAP_ADMIN_USERNAME": "web-admin",
        "EAP_ADMIN_PASSWORD_HASH": hash_password(PASSWORD),
        "EAP_ADMIN_COOKIE_SECURE": "false",
        "EAP_RESOURCE_KEY": Fernet.generate_key().decode(),
        "EAP_MODEL_BASE_URL": "https://api.openai.com/v1",
        "EAP_MODEL_PROVIDER": "openai-compatible",
        "EAP_MODEL_NAME": "contract",
        "EAP_MODEL_API_KEY": "offline-model-key",
        "EAP_KNOWLEDGE_STORAGE_DIR": "/tmp/eap-web-knowledge",
    }
    previous = {key: os.environ.get(key) for key in env}
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ.update(env)
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            asyncio.run(verify())
            if live:
                asyncio.run(verify_live(live))
        finally:
            for key, value in previous.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
            get_settings.cache_clear()
            assert target.startswith("eap_web_") and len(target) == 40
            conn.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


if __name__ == "__main__":
    main()
