"""Isolated PostgreSQL/HTTP/Deep Agents present contracts; optional live provider.

Run in an API container with this repository's scripts mounted at /checks.
Uses a uniquely named disposable DB; never changes business users or grants.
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
from psycopg import sql
from sqlalchemy.engine import make_url

from eap_api.agent_runtime import AgentRuntime
from eap_api.config import get_settings
from eap_api.control_tools import seed_builtin_tools
from eap_api.control_ui_components import seed_ui_components
from eap_api.generative_ui import COMPONENT_ID, TOOL_ID
from eap_api.identity import hash_password
from eap_api.main import create_app
from eap_api.model_config import load_model_settings

PASSWORD = "isolated-present-test-password"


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
    for _ in range(1600):
        run = await request(client, "GET", f"/runs/{run_id}")
        if run["status"] in {"succeeded", "failed", "cancelled", "interrupted"}:
            return run
        await asyncio.sleep(0.05)
    raise AssertionError("Run did not finish")


async def verify(live_model):
    ready, release = asyncio.Event(), asyncio.Event()
    state = {"exposed": [], "expected": True, "pause": False}
    node = {
        "_type": "Card",
        "title": "模拟产量",
        "children": [
            {
                "_type": "Chart",
                "variant": "line",
                "showAxis": True,
                "data": [{"label": f"第{i}天", "value": i} for i in range(30)],
            }
        ],
    }

    async def model_response(wire_request):
        payload = json.loads(wire_request.content)
        tools = [item["function"]["name"] for item in payload.get("tools", [])]
        state["exposed"].append("present" in tools)
        assert ("present" in tools) is state["expected"]
        after = any(item["role"] == "tool" for item in payload["messages"])
        # Even an invented call must fail when the tool was not advertised.
        if after:
            delta, reason = {"content": "模拟展示完成。"}, "stop"
        else:
            if state["pause"]:
                ready.set()
                await release.wait()
            delta, reason = (
                {
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": "present-contract",
                            "type": "function",
                            "function": {
                                "name": "present",
                                "arguments": json.dumps(node, ensure_ascii=False),
                            },
                        }
                    ]
                },
                "tool_calls",
            )
        chunks = []
        for part, finish in [(delta, None), ({}, reason)]:
            chunks.append(
                "data: "
                + json.dumps(
                    {
                        "id": "contract-after" if after else "contract-before",
                        "object": "chat.completion.chunk",
                        "created": 0,
                        "model": "contract",
                        "choices": [{"index": 0, "delta": part, "finish_reason": finish}],
                    }
                )
                + "\n\n"
            )
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            text="".join(chunks) + "data: [DONE]\n\n",
        )

    runtime_factory = partial(AgentRuntime, transport=httpx.MockTransport(model_response))
    with patch("eap_api.run_manager.AgentRuntime", runtime_factory):
        app = create_app()
        async with app.router.lifespan_context(app):
            transport = httpx.ASGITransport(app=app)
            async with (
                httpx.AsyncClient(
                    transport=transport, base_url="http://test.local/api/v1"
                ) as admin,
                httpx.AsyncClient(
                    transport=transport, base_url="http://test.local/api/v1"
                ) as owner,
            ):
                await request(
                    admin,
                    "POST",
                    "/admin/login",
                    json={"username": "present-admin", "password": PASSWORD},
                )
                components = await request(admin, "GET", "/admin/ui-components")
                component = next(item for item in components if item["id"] == COMPONENT_ID)
                tools = await request(admin, "GET", "/admin/tools")
                tool = next(item for item in tools if item["id"] == TOOL_ID)
                assert tool["current_version"] == component["current_version"] == 1
                versions = await request(admin, "GET", f"/admin/tools/{TOOL_ID}/versions")
                assert versions[0]["spec"]["input_schema"]["type"] == "object"
                assert versions[0]["spec"]["read_only"]
                model = await request(
                    admin,
                    "POST",
                    "/admin/models",
                    201,
                    json={
                        "display_name": "隔离模型",
                        "api_key": "offline-test-key",
                        "config": {
                            "base_url": "https://api.openai.com/v1",
                            "model_name": "contract",
                            "provider": "openai-compatible",
                        },
                    },
                )
                draft = {
                    "name": "隔离展示助手",
                    "prompt": "简洁回答。",
                    "model_id": model["id"],
                    "tools": [{"id": TOOL_ID, "version": 1}],
                    "ui_components": [{"id": COMPONENT_ID, "version": 1}],
                }
                agent = await request(admin, "POST", "/admin/agents", 201, json={"draft": draft})
                endpoint = f"/admin/agents/{agent['id']}"
                await request(admin, "POST", f"{endpoint}/publish", 201)
                grants = [
                    {"resource_type": "tool", "resource_id": TOOL_ID},
                    {"resource_type": "ui_component", "resource_id": COMPONENT_ID},
                    {"resource_type": "agent", "resource_id": agent["id"]},
                ]
                role_payload = {
                    "name": "隔离展示角色",
                    "permissions": ["chat.use", "tool.use", "ui_component.use", "agent.use"],
                    "resources": grants,
                }
                role = await request(admin, "POST", "/admin/identity/roles", 201, json=role_payload)
                user = await request(
                    admin,
                    "POST",
                    "/admin/identity/users",
                    201,
                    json={
                        "username": "present-user",
                        "display_name": "隔离用户",
                        "password": PASSWORD,
                    },
                )
                await request(
                    admin,
                    "PUT",
                    f"/admin/identity/users/{user['id']}/roles",
                    204,
                    json={"role_ids": [role["id"]]},
                )
                await request(
                    owner,
                    "POST",
                    "/auth/login",
                    json={"username": "present-user", "password": PASSWORD},
                )
                # This one-off account exercises many schema-heavy model turns.
                # Do not change deployment defaults or persistent user balances.
                await request(
                    admin,
                    "PATCH",
                    f"/admin/usage/accounts/demo-enterprise/{user['id']}",
                    json={"balance": "10000.0000"},
                )

                async def start(agent_id=None, expected=True):
                    state.update(expected=expected)
                    session = await request(
                        owner, "POST", "/sessions", 201, json={"agent_id": agent_id}
                    )
                    run = await request(
                        owner,
                        "POST",
                        f"/sessions/{session['id']}/runs",
                        202,
                        headers={"Idempotency-Key": uuid4().hex},
                        json={"message": "请随机画一个示例折线图，标明模拟数据。"},
                    )
                    return session, run

                async def check_run(agent_id=None, expected=True):
                    session, run = await start(agent_id, expected)
                    run = await finished(owner, run["id"])
                    assert run["status"] == "succeeded", run.get("error_code")
                    events = await request(
                        owner, "GET", f"/sessions/{session['id']}/transcript-events"
                    )
                    completed = [
                        item
                        for item in events
                        if item["kind"] == "tool.completed" and item["data"]["name"] == "present"
                    ]
                    assert bool(completed) is expected
                    if expected:
                        assert (
                            len(completed[0]["data"]["result"]["node"]["children"][0]["data"]) == 30
                        )
                        stream = await owner.get(f"/runs/{run['id']}/events")
                        assert stream.status_code == 200 and '"result"' in stream.text
                        again = await request(
                            owner, "GET", f"/sessions/{session['id']}/transcript-events"
                        )
                        assert events == again
                    else:
                        assert all(ref["id"] != TOOL_ID for ref in run["snapshot"]["tool_refs"])
                    return run

                await check_run()
                await check_run(agent["id"])
                print(
                    "PASS: default/custom Agent + registry schema + actual graph + full 30-point SSE and transcript replay"
                )
                for resource_type in ("ui_component", "tool"):
                    await request(
                        admin,
                        "PUT",
                        f"/admin/identity/roles/{role['id']}",
                        json={
                            **role_payload,
                            "resources": [
                                ref for ref in grants if ref["resource_type"] != resource_type
                            ],
                        },
                    )
                    await check_run(expected=False)
                await request(
                    admin,
                    "PUT",
                    f"/admin/identity/roles/{role['id']}",
                    json={
                        **role_payload,
                        "permissions": [
                            permission
                            for permission in role_payload["permissions"]
                            if permission != "ui_component.use"
                        ],
                    },
                )
                await check_run(expected=False)
                await request(
                    admin, "PUT", f"/admin/identity/roles/{role['id']}", json=role_payload
                )
                await request(
                    admin,
                    "PATCH",
                    f"/admin/ui-components/{COMPONENT_ID}",
                    json={
                        "display_name": "管理员改名",
                        "description": component["description"],
                        "enabled": False,
                    },
                )
                async with app.state.chat_store.pool.connection() as seeded_conn:
                    await seeded_conn.execute(
                        "INSERT INTO control_ui_components(id,name,display_name,source,enabled) "
                        "VALUES('assistant-ui:spec-sheet','spec_sheet','历史组件','assistant-ui',false)"
                    )
                await seed_ui_components(app.state.chat_store)
                await seed_builtin_tools(app.state.chat_store)
                legacy = next(
                    item
                    for item in await request(admin, "GET", "/admin/ui-components")
                    if item["id"] == "assistant-ui:spec-sheet"
                )
                assert legacy["display_name"] == "历史组件" and not legacy["enabled"]
                reseeded = next(
                    item
                    for item in await request(admin, "GET", "/admin/ui-components")
                    if item["id"] == COMPONENT_ID
                )
                assert (
                    not reseeded["enabled"]
                    and reseeded["display_name"] == "管理员改名"
                    and reseeded["current_version"] == 1
                )
                await check_run(expected=False)
                await request(
                    admin,
                    "PATCH",
                    f"/admin/ui-components/{COMPONENT_ID}",
                    json={
                        "display_name": component["display_name"],
                        "description": component["description"],
                        "enabled": True,
                    },
                )
                await request(
                    admin,
                    "PATCH",
                    f"/admin/tools/{TOOL_ID}",
                    json={"display_name": tool["display_name"], "enabled": False},
                )
                await check_run(expected=False)
                await request(
                    admin,
                    "PATCH",
                    f"/admin/tools/{TOOL_ID}",
                    json={"display_name": tool["display_name"], "enabled": True},
                )
                await request(
                    admin, "PUT", endpoint, json={"draft": {**draft, "ui_components": []}}
                )
                await request(admin, "POST", f"{endpoint}/publish", 201)
                await check_run(agent["id"], expected=False)
                print(
                    "PASS: component/tool grants and capability intersections, both disable switches, custom binding filter, idempotent seeding preserves admin policy"
                )

                for revoke in ("switch", "grant"):
                    state["pause"] = True
                    ready.clear()
                    release.clear()
                    session, run = await start()
                    await asyncio.wait_for(ready.wait(), 10)
                    if revoke == "switch":
                        await request(
                            admin,
                            "PATCH",
                            f"/admin/ui-components/{COMPONENT_ID}",
                            json={
                                "display_name": component["display_name"],
                                "description": component["description"],
                                "enabled": False,
                            },
                        )
                    else:
                        await request(
                            admin,
                            "PUT",
                            f"/admin/identity/roles/{role['id']}",
                            json={
                                **role_payload,
                                "resources": [
                                    ref for ref in grants if ref["resource_type"] != "ui_component"
                                ],
                            },
                        )
                    release.set()
                    result = await finished(owner, run["id"])
                    assert result["status"] == "failed" and result["error_code"] in {
                        "ui_component_unavailable",
                        "resource_forbidden",
                    }
                    transcript = await request(
                        owner, "GET", f"/sessions/{session['id']}/transcript-events"
                    )
                    assert not any(item["kind"] == "tool.completed" for item in transcript)
                    await request(
                        admin,
                        "PATCH",
                        f"/admin/ui-components/{COMPONENT_ID}",
                        json={
                            "display_name": component["display_name"],
                            "description": component["description"],
                            "enabled": True,
                        },
                    )
                    await request(
                        admin, "PUT", f"/admin/identity/roles/{role['id']}", json=role_payload
                    )
                state["pause"] = False
                print(
                    "PASS: component disabled/revoked while model streams blocks present before execution"
                )
                if live_model:
                    with (
                        patch("eap_api.run_manager.AgentRuntime", AgentRuntime),
                        patch("eap_api.run_manager.load_model_settings", return_value=live_model),
                    ):
                        session, run = await start()
                        run = await finished(owner, run["id"])
                        assert run["status"] == "succeeded", run.get("error_code")
                        events = await request(
                            owner, "GET", f"/sessions/{session['id']}/transcript-events"
                        )
                        rendered = [
                            item
                            for item in events
                            if item["kind"] == "tool.completed"
                            and item["data"].get("name") == "present"
                            and "result" in item["data"]
                        ]
                        assert rendered, (
                            "Live provider did not produce a validated present result",
                            run["output"][:300],
                            [
                                (
                                    item["kind"],
                                    item["data"].get("name"),
                                    item["data"].get("summary", "")[:600],
                                )
                                for item in events
                                if item["kind"].startswith("tool.")
                            ],
                        )

                        def has_line(tree):
                            return (
                                tree.get("_type") == "Chart"
                                and tree.get("variant") == "line"
                                or any(has_line(child) for child in tree.get("children", []))
                            )

                        assert any(has_line(item["data"]["result"]["node"]) for item in rendered)
                        print(
                            f"PASS: LIVE {live_model.resolved_provider}/{live_model.name} real tool calling + present validation + final answer"
                        )


def main():
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    base = make_url(get_settings().database_url.get_secret_value())
    live_model = load_model_settings() if "--live" in sys.argv else None
    if "--siliconflow" in sys.argv:
        settings = get_settings()
        from eap_api.model_config import ModelSettings

        live_model = ModelSettings.model_validate(
            {
                "base_url": settings.embedding_base_url,
                "api_key": settings.embedding_api_key,
                "name": "Qwen/Qwen3-30B-A3B-Instruct-2507",
                "provider": "openai-compatible",
                "thinking": False,
                "timeout_seconds": 60,
            }
        )
    target = "eap_present_" + uuid4().hex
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
        "EAP_ADMIN_USERNAME": "present-admin",
        "EAP_ADMIN_PASSWORD_HASH": hash_password(PASSWORD),
        "EAP_ADMIN_COOKIE_SECURE": "false",
        "EAP_RESOURCE_KEY": Fernet.generate_key().decode(),
        "EAP_MODEL_BASE_URL": "https://api.openai.com/v1",
        "EAP_MODEL_PROVIDER": "openai-compatible",
        "EAP_MODEL_NAME": "contract",
        "EAP_MODEL_API_KEY": "offline-test-key",
        "EAP_KNOWLEDGE_STORAGE_DIR": "/tmp/eap-present-knowledge",
    }
    previous = {key: os.environ.get(key) for key in env}
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ.update(env)
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            asyncio.run(verify(live_model))
        finally:
            for key, value in previous.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
            get_settings.cache_clear()
            assert target.startswith("eap_present_") and len(target) == 44
            conn.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


if __name__ == "__main__":
    main()
