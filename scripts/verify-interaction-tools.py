"""Disposable PostgreSQL/Redis, HTTP and real Deep Agents interaction checks.

Run in an API container with current API sources/migrations and /checks mounted.
Uses offline model fixtures, creates/drops its own database and unique tenant.
Only the deployment database address is inherited. No provider keys are used.
"""

import asyncio
import json
import logging
import os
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
from eap_api.control_tools import seed_builtin_tools
from eap_api.identity import hash_password
from eap_api.identity_auth import USER_COOKIE, token_digest
from eap_api.main import create_app
from eap_api.store import Identity
from psycopg import sql
from sqlalchemy.engine import make_url

PASSWORD = "isolated-interaction-test-password"
NAMES = {"ask_user_question", "write_todos"}
QUESTIONS = [
    {
        "id": "format",
        "header": "输出格式",
        "question": "需要哪种格式？",
        "options": [
            {"label": "表格", "description": "便于比较"},
            {"label": "文字", "description": "便于阅读"},
        ],
    }
]


async def request(client, method, path, status=200, **kwargs):
    response = await client.request(method, path, **kwargs)
    assert response.status_code == status, (
        method,
        path,
        response.status_code,
        response.json().get("error", {}).get("code"),
    )
    return response.json() if response.content else None


async def wait_status(client, run_id, statuses):
    for _ in range(400):
        run = await request(client, "GET", f"/runs/{run_id}")
        if run["status"] in statuses:
            return run
        assert run["status"] not in {
            "succeeded",
            "failed",
            "cancelled",
            "interrupted",
        }, run.get("error_code")
        await asyncio.sleep(0.025)
    raise AssertionError("Run did not reach expected state")


async def verify():
    mode = {
        "tool": "ask_user_question",
        "args": {"questions": QUESTIONS},
        "expected": NAMES,
    }
    model_requests = []

    def model_response(wire):
        payload = json.loads(wire.content)
        model_requests.append(payload)
        exposed = {tool["function"]["name"] for tool in payload.get("tools", [])}
        assert exposed & NAMES == set(mode["expected"])
        last_user = max(
            i for i, m in enumerate(payload["messages"]) if m["role"] == "user"
        )
        completed = sum(
            m["role"] == "tool" for m in payload["messages"][last_user + 1 :]
        )
        sequence = mode.get("sequence") or [(mode["tool"], mode["args"])]
        if completed >= len(sequence) or mode["tool"] is None:
            delta, finish = {"content": "已根据实际结果处理。"}, "stop"
        else:
            name, arguments = sequence[completed]
            delta, finish = (
                {
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": "planning-call"
                            if mode.get("sequence") and name == "write_todos"
                            else "interaction-call",
                            "type": "function",
                            "function": {
                                "name": name,
                                "arguments": json.dumps(arguments, ensure_ascii=False),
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
                    "id": f"model-{completed}",
                    "object": "chat.completion.chunk",
                    "created": 0,
                    "model": "contract",
                    "choices": [{"index": 0, "delta": part, "finish_reason": reason}],
                }
            )
            + "\n\n"
            for part, reason in [(delta, None), ({}, finish)]
        ]
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            text="".join(frames) + "data: [DONE]\n\n",
        )

    with patch(
        "eap_api.run_manager.AgentRuntime",
        partial(AgentRuntime, transport=httpx.MockTransport(model_response)),
    ):
        app = create_app()
        async with app.router.lifespan_context(app):
            store, manager = app.state.chat_store, app.state.run_manager
            manager.expiry_task.cancel()  # Expire deterministically below.
            await asyncio.gather(manager.expiry_task, return_exceptions=True)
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
                httpx.AsyncClient(
                    transport=transport, base_url="http://test.local/api/v1"
                ) as foreign,
            ):
                await request(
                    admin,
                    "POST",
                    "/admin/login",
                    json={"username": "interaction-admin", "password": PASSWORD},
                )
                tools = [
                    t
                    for t in await request(admin, "GET", "/admin/tools")
                    if t["name"] in NAMES
                ]
                assert len(tools) == 2 and {t["effect"] for t in tools} == {
                    "user_input",
                    "session_state",
                }
                assert all(not t["read_only"] and not t["write_enabled"] for t in tools)
                for item in tools:
                    versions = await request(
                        admin, "GET", f"/admin/tools/{item['id']}/versions"
                    )
                    assert len(versions) == 1 and versions[0]["spec"]["output_schema"]
                role_payload = {
                    "name": "交互测试",
                    "permissions": ["chat.use", "agent.use", "tool.use"],
                    "resources": [
                        {"resource_type": "tool", "resource_id": t["id"]} for t in tools
                    ],
                }
                role = await request(
                    admin, "POST", "/admin/identity/roles", 201, json=role_payload
                )
                users = []
                for name, client in [
                    ("interaction-owner", owner),
                    ("interaction-other", other),
                ]:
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
                        client,
                        "POST",
                        "/auth/login",
                        json={"username": name, "password": PASSWORD},
                    )
                identity = Identity(users[0]["tenant_id"], users[0]["id"])
                # A server-backed authenticated session in another tenant with the SAME user ID.
                async with store.pool.connection() as conn:
                    await conn.execute(
                        "INSERT INTO identity_tenants(id,name) VALUES('foreign-interaction','Foreign')"
                    )
                    await conn.execute(
                        "INSERT INTO identity_users(tenant_id,id,username,display_name,password_hash,enabled) VALUES('foreign-interaction',%s,'foreign','Foreign',%s,true)",
                        (identity.user_id, hash_password(PASSWORD)),
                    )
                    await conn.execute(
                        "INSERT INTO identity_sessions(token_hash,tenant_id,user_id,credential_version,expires_at) VALUES(%s,'foreign-interaction',%s,1,now()+interval '1 hour')",
                        (token_digest("foreign-interaction-session"), identity.user_id),
                    )
                foreign.cookies.set(USER_COOKIE, "foreign-interaction-session")

                async def start(session=None, agent_id=None):
                    if session is None:
                        session = await request(
                            owner, "POST", "/sessions", 201, json={"agent_id": agent_id}
                        )
                    run = await request(
                        owner,
                        "POST",
                        f"/sessions/{session['id']}/runs",
                        202,
                        headers={"Idempotency-Key": uuid4().hex},
                        json={"message": "处理当前任务"},
                    )
                    return session, run

                async def pending(agent_id=None):
                    session, run = await start(agent_id=agent_id)
                    await wait_status(owner, run["id"], {"waiting_input"})
                    events = await request(
                        owner, "GET", f"/sessions/{session['id']}/transcript-events"
                    )
                    required = [
                        e["data"] for e in events if e["kind"] == "question.required"
                    ]
                    assert len(required) == 1
                    assert required[0] == {
                        "question_id": required[0]["question_id"],
                        "run_id": run["id"],
                        "tool_call_id": "interaction-call",
                        "questions": QUESTIONS,
                    }
                    return session, run, required[0]["question_id"]

                async def answer(
                    question_id,
                    answers,
                    *,
                    key=None,
                    cancelled=False,
                    status=200,
                    client=None,
                ):
                    return await request(
                        client or owner,
                        "POST",
                        f"/questions/{question_id}/answer",
                        status,
                        headers={"Idempotency-Key": key or uuid4().hex},
                        json={"answers": answers, "cancelled": cancelled},
                    )

                async def transcript(session):
                    return await request(
                        owner, "GET", f"/sessions/{session['id']}/transcript-events"
                    )

                session, run, qid = await pending()
                for client in (other, foreign):
                    await answer(qid, {"format": "表格"}, status=404, client=client)
                for answers in [
                    {},
                    {"unknown": "表格"},
                    {"format": ["表格"]},
                    {"format": " "},
                    {"format": "表格", "extra": "x"},
                ]:
                    await answer(qid, answers, status=422)
                await request(
                    owner,
                    "POST",
                    f"/sessions/{session['id']}/runs",
                    409,
                    headers={"Idempotency-Key": uuid4().hex},
                    json={"message": "another"},
                )
                await request(owner, "POST", f"/sessions/{session['id']}/archive", 409)
                await request(owner, "DELETE", f"/sessions/{session['id']}", 409)
                async with store.pool.connection() as conn:
                    await conn.execute(
                        "INSERT INTO governance_policies(tenant_id,scope,scope_id,config) VALUES(%s,'user',%s,'{\"concurrent_runs\":1}'::jsonb)",
                        (identity.tenant_id, identity.user_id),
                    )
                another = await request(owner, "POST", "/sessions", 201, json={})
                await request(
                    owner,
                    "POST",
                    f"/sessions/{another['id']}/runs",
                    429,
                    headers={"Idempotency-Key": uuid4().hex},
                    json={"message": "quota"},
                )
                async with store.pool.connection() as conn:
                    await conn.execute(
                        "DELETE FROM governance_policies WHERE tenant_id=%s AND scope='user' AND scope_id=%s",
                        (identity.tenant_id, identity.user_id),
                    )
                before, key = len(model_requests), uuid4().hex
                results = await asyncio.gather(
                    *[answer(qid, {"format": " 表格 "}, key=key) for _ in range(2)]
                )
                assert (
                    results[0]
                    == results[1]
                    == {"question_id": qid, "run_id": run["id"], "status": "answered"}
                )
                await wait_status(owner, run["id"], {"succeeded"})
                assert len(model_requests) == before + 1
                await answer(qid, {"format": "文字"}, key=key, status=409)
                await answer(qid, {"format": "表格"}, status=409)
                assert await answer(qid, {"format": "表格"}, key=key) == results[0]
                events = await transcript(session)
                assert sum(e["kind"] == "tool.started" for e in events) == 1
                assert sum(e["kind"] == "tool.completed" for e in events) == 1
                assert next(
                    e["data"] for e in events if e["kind"] == "question.completed"
                ) == {
                    "question_id": qid,
                    "run_id": run["id"],
                    "answers": {"format": "表格"},
                    "tool_call_id": "interaction-call",
                }
                sse = await owner.get(f"/runs/{run['id']}/events")
                assert (
                    sse.status_code == 200
                    and '"kind": "question.required"' in sse.text
                    and '"kind": "question.completed"' in sse.text
                )
                assert events == await transcript(session)
                print(
                    "PASS: real HTTP/graph interrupt/replay, concurrent duplicate answers, owner/tenant isolation, validation, active Run and quota exclusion"
                )

                # Rebuild the Runtime after a prior state tool, preserving its
                # checkpoint and avoiding replay of that completed tool/model.
                planning = [{"content": "已记录的计划", "status": "in_progress"}]
                mode["sequence"] = [
                    ("write_todos", {"todos": planning}),
                    ("ask_user_question", {"questions": QUESTIONS}),
                ]
                before = len(model_requests)
                session, run, qid = await pending()
                assert len(model_requests) == before + 2
                assert await manager.runs.todos(session["id"], identity) == planning
                await answer(qid, {"format": "表格"})
                await wait_status(owner, run["id"], {"succeeded"})
                assert len(model_requests) == before + 3
                assert await manager.runs.todos(session["id"], identity) == planning
                events = await transcript(session)
                assert (
                    sum(
                        e["kind"] == "tool.completed"
                        and e["data"]["name"] == "write_todos"
                        for e in events
                    )
                    == 1
                )
                mode.pop("sequence")
                print(
                    "PASS: rebuilding a paused Runtime preserves preceding tool checkpoints without repeating model/tool effects"
                )

                session, run, qid = await pending()
                assert (await answer(qid, {}, cancelled=True))["status"] == "cancelled"
                await wait_status(owner, run["id"], {"succeeded"})
                events = await transcript(session)
                assert any(e["kind"] == "question.cancelled" for e in events)
                assert all(
                    e["data"]["tool_call_id"] == "interaction-call"
                    for e in events
                    if e["kind"].startswith("question.")
                )
                result = next(
                    e["data"]["result"] for e in events if e["kind"] == "tool.completed"
                )
                assert result["status"] == "cancelled" and result["answers"] == {}
                for outcome in ("stop", "expired", "restart"):
                    session, run, qid = await pending()
                    task = manager.tasks.get(run["id"])
                    if task:
                        await asyncio.shield(task)
                    before = len(model_requests)
                    if outcome == "stop":
                        await request(owner, "POST", f"/runs/{run['id']}/cancel")
                        expected = "cancelled"
                    elif outcome == "expired":
                        async with store.pool.connection() as conn:
                            await conn.execute(
                                "UPDATE user_questions SET expires_at=now()-interval '1 second' WHERE id=%s",
                                (qid,),
                            )
                        await manager.expire_once()
                        expected = "failed"
                    else:
                        await manager.runs.recover()
                        expected = "interrupted"
                    assert (await request(owner, "GET", f"/runs/{run['id']}"))[
                        "status"
                    ] == expected
                    await answer(qid, {"format": "表格"}, status=409)
                    assert len(model_requests) == before
                    events = await transcript(session)
                    assert sum(e["kind"] == "question.cancelled" for e in events) == 1
                    assert all(
                        e["data"]["tool_call_id"] == "interaction-call"
                        for e in events
                        if e["kind"].startswith("question.")
                    )
                    assert not any(e["kind"] == "tool.completed" for e in events)
                session, run, qid = await pending()
                response, stopped = await asyncio.gather(
                    owner.post(
                        f"/questions/{qid}/answer",
                        headers={"Idempotency-Key": uuid4().hex},
                        json={"answers": {"format": "自定义回答"}},
                    ),
                    owner.post(f"/runs/{run['id']}/cancel"),
                )
                assert response.status_code in (200, 409) and stopped.status_code == 200
                events = await transcript(session)
                assert sum(e["kind"] == "tool.completed" for e in events) <= 1
                assert sum(e["kind"] == "question.required" for e in events) == 1
                print(
                    "PASS: question cancellation resumes with cancelled receipt, Run Stop/expiry/restart and answer/cancel race"
                )

                no_grants = {**role_payload, "resources": []}
                await request(
                    admin, "PUT", f"/admin/identity/roles/{role['id']}", json=no_grants
                )
                await seed_builtin_tools(store)
                mode.update(tool=None, expected=set())
                session, run = await start()
                await wait_status(owner, run["id"], {"succeeded"})
                assert await request(owner, "GET", "/tools") == []
                await request(
                    admin,
                    "PUT",
                    f"/admin/identity/roles/{role['id']}",
                    json=role_payload,
                )
                mode.update(tool="ask_user_question", expected=NAMES)
                for action in ("revoke", "disable"):
                    session, run, qid = await pending()
                    if action == "revoke":
                        await request(
                            admin,
                            "PUT",
                            f"/admin/identity/roles/{role['id']}",
                            json=no_grants,
                        )
                    else:
                        await request(
                            admin,
                            "PATCH",
                            "/admin/tools/builtin:ask_user_question",
                            json={"display_name": "向用户提问", "enabled": False},
                        )
                    await answer(qid, {"format": "自由文本"})
                    done = await wait_status(owner, run["id"], {"failed"})
                    assert done["error_code"] == (
                        "resource_forbidden" if action == "revoke" else "tool_disabled"
                    )
                    assert not any(
                        e["kind"] == "tool.completed" for e in await transcript(session)
                    )
                    await request(
                        admin,
                        "PUT",
                        f"/admin/identity/roles/{role['id']}",
                        json=role_payload,
                    )
                    await request(
                        admin,
                        "PATCH",
                        "/admin/tools/builtin:ask_user_question",
                        json={"display_name": "向用户提问", "enabled": True},
                    )

                todos = [
                    {
                        "content": f"任务-{n}-" + "详细内容" * 60,
                        "status": "in_progress" if n == 0 else "pending",
                    }
                    for n in range(30)
                ]
                mode.update(tool="write_todos", args={"todos": todos}, expected=NAMES)
                session, run = await start()
                await wait_status(owner, run["id"], {"succeeded"})
                events = await transcript(session)
                assert next(
                    e["data"]["result"] for e in events if e["kind"] == "tool.completed"
                ) == {"todos": todos}
                assert await manager.runs.todos(session["id"], identity) == todos
                before = len(model_requests)
                updated = [{"content": "跨 Run 更新", "status": "completed"}]
                mode["args"] = {"todos": updated}
                _, run = await start(session)
                await wait_status(owner, run["id"], {"succeeded"})
                assert "任务-29-" in json.dumps(
                    model_requests[before]["messages"], ensure_ascii=False
                )
                assert await manager.runs.todos(session["id"], identity) == updated
                mode["args"] = {"todos": []}
                _, run = await start(session)
                await wait_status(owner, run["id"], {"succeeded"})
                assert await manager.runs.todos(session["id"], identity) == []

                model = await request(
                    admin,
                    "POST",
                    "/admin/models",
                    201,
                    json={
                        "display_name": "交互测试模型",
                        "api_key": "offline-test-model",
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
                            "name": "交互测试助手",
                            "model_id": model["id"],
                            "prompt": "准确回答。",
                            "tools": [
                                {"id": "builtin:ask_user_question", "version": 1}
                            ],
                        }
                    },
                )
                await request(
                    admin, "POST", f"/admin/agents/{agent['id']}/publish", 201
                )
                await request(
                    admin,
                    "PUT",
                    f"/admin/identity/roles/{role['id']}",
                    json={
                        **role_payload,
                        "resources": [
                            *role_payload["resources"],
                            {"resource_type": "agent", "resource_id": agent["id"]},
                        ],
                    },
                )
                mode.update(
                    tool="ask_user_question",
                    args={"questions": QUESTIONS},
                    expected={"ask_user_question"},
                )
                session, run, qid = await pending(agent_id=agent["id"])
                await answer(qid, {"format": "  自定义格式  "})
                await wait_status(owner, run["id"], {"succeeded"})
                assert not any(
                    e["kind"].startswith("confirmation.")
                    for e in await transcript(session)
                )
                audit = await request(
                    admin,
                    "GET",
                    "/admin/audit",
                    params={"action": "question.completed"},
                )
                assert audit["total"] > 0 and "自定义格式" not in json.dumps(
                    audit, ensure_ascii=False
                )
                print(
                    "PASS: registry/explicit grants, live revocation/disable, complete 30-item replay, cross-Run updates/clear, published Agent and redacted audit"
                )


def main():
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    base = make_url(get_settings().database_url.get_secret_value())
    target, tenant = "eap_interaction_" + uuid4().hex, "interaction-" + uuid4().hex
    admin_url = base.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    test_url = base.set(database=target).render_as_string(hide_password=False)
    os.environ.update(
        {
            "EAP_DATABASE_URL": test_url,
            "EAP_ENVIRONMENT": "test",
            "EAP_CHAT_ENABLED": "true",
            "EAP_MCP_URL": "",
            "EAP_KNOWLEDGE_MCP_ENABLED": "false",
            "EAP_ARTIFACT_ENABLED": "false",
            "EAP_IDENTITY_TENANT_ID": tenant,
            "EAP_ADMIN_USERNAME": "interaction-admin",
            "EAP_ADMIN_PASSWORD_HASH": hash_password(PASSWORD),
            "EAP_ADMIN_COOKIE_SECURE": "false",
            "EAP_RESOURCE_KEY": Fernet.generate_key().decode(),
            "EAP_MODEL_BASE_URL": "https://api.openai.com/v1",
            "EAP_MODEL_PROVIDER": "openai-compatible",
            "EAP_MODEL_NAME": "contract",
            "EAP_MODEL_API_KEY": "offline-test-model",
        }
    )
    get_settings.cache_clear()
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            command.upgrade(Config("alembic.ini"), "head")
            with psycopg.connect(
                test_url.replace("postgresql+psycopg://", "postgresql://"),
                autocommit=True,
            ) as test_conn:
                test_conn.execute(
                    "INSERT INTO identity_tenants(id,name) VALUES(%s,'Interaction tests')",
                    (tenant,),
                )
            asyncio.run(verify())
            command.downgrade(Config("alembic.ini"), "0024_artifact_delivery_key")
            command.upgrade(Config("alembic.ini"), "head")
            print("PASS: migration upgrade/downgrade/upgrade")
        finally:
            assert target.startswith("eap_interaction_") and len(target) == 48
            conn.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


if __name__ == "__main__":
    main()
