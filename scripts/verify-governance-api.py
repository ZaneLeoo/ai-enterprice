"""Isolated Phase 3.8 HTTP contracts with real PostgreSQL/Redis/MCP and a model stub."""

import asyncio
import json
import logging
import os
import sys
from contextlib import ExitStack
from functools import partial
from unittest.mock import patch
from uuid import uuid4

import httpx
import psycopg
from alembic import command
from alembic.config import Config
from cryptography.fernet import Fernet
from eap_api.agent_runtime import AgentRuntime
from eap_api.audit import append_audit
from eap_api.config import get_settings
from eap_api.confirmations import ConfirmationService, decide
from eap_api.control_errors import ControlError
from eap_api.identity import UserInput, create_user, hash_password
from eap_api.main import create_app
from eap_api.mcp_catalog import McpConnection
from eap_api.quotas import QuotaPolicy
from eap_api.run_store import RunStore
from eap_api.store import Identity
from psycopg import sql
from sqlalchemy.engine import make_url

PASSWORD = "governance-api-test-password"
LOCAL_MCP = "http://127.0.0.1:18013/mcp"
DECLARED_MCP = "https://governance-mcp.invalid/mcp"


async def request(client, method, path, status=200, **kwargs):
    response = await client.request(method, path, **kwargs)
    assert response.status_code == status, (
        method,
        path,
        response.status_code,
        response.text[:400],
    )
    return response.json() if response.content else None


def model_response(request):
    payload = json.loads(request.content)
    last = next(
        item["content"]
        for item in reversed(payload["messages"])
        if item["role"] == "user"
    )
    after = any(item["role"] == "tool" for item in payload["messages"])
    args = {"work_order_id": "WO-20261106-001", "note": last}
    delta = (
        {"content": "模拟操作已处理。"}
        if after
        else {
            "tool_calls": [
                {
                    "index": 0,
                    "id": "api-write-call",
                    "type": "function",
                    "function": {
                        "name": "mes_update_work_order_note",
                        "arguments": json.dumps(args, ensure_ascii=False),
                    },
                }
            ]
        }
    )
    body = ""
    for part, finish in [(delta, None), ({}, "stop" if after else "tool_calls")]:
        body += (
            "data: "
            + json.dumps(
                {
                    "id": "after-api-write" if after else "before-api-write",
                    "object": "chat.completion.chunk",
                    "model": "governance-test",
                    "created": 0,
                    "choices": [{"index": 0, "delta": part, "finish_reason": finish}],
                }
            )
            + "\n\n"
        )
    body += (
        "data: "
        + json.dumps(
            {
                "id": "usage",
                "object": "chat.completion.chunk",
                "model": "governance-test",
                "created": 0,
                "choices": [],
                "usage": {
                    "prompt_tokens": 64,
                    "completion_tokens": 16,
                    "total_tokens": 80,
                },
            }
        )
        + "\n\n"
    )
    return httpx.Response(
        200,
        headers={"content-type": "text/event-stream"},
        text=body + "data: [DONE]\n\n",
    )


async def poll_run(client, run_id, wanted):
    for _ in range(400):
        run = await request(client, "GET", f"/runs/{run_id}")
        if run["status"] in wanted:
            return run
        await asyncio.sleep(0.05)
    raise AssertionError(("run timeout", run["status"], run.get("error_code")))


async def configure(admin):
    server = await request(
        admin,
        "POST",
        "/admin/mcp-servers",
        201,
        json={"display_name": "隔离 MCP", "url": DECLARED_MCP},
    )
    await request(admin, "POST", f"/admin/mcp-servers/{server['id']}/sync")
    changes = await request(admin, "GET", f"/admin/mcp-servers/{server['id']}/changes")
    tool = next(
        item["tool"]
        for item in changes
        if item["tool"]["name"] == "mes_update_work_order_note"
    )
    tool_id = tool["id"]
    confirmed = await request(
        admin, "POST", f"/admin/mcp-servers/{server['id']}/tools/{tool_id}/confirm/1"
    )
    assert confirmed["enabled"] is False and confirmed["write_enabled"] is False
    await request(
        admin,
        "PATCH",
        f"/admin/tools/{tool_id}",
        409,
        json={"display_name": "未开放写入", "enabled": True, "write_enabled": False},
    )
    await request(
        admin,
        "PATCH",
        f"/admin/tools/{tool_id}",
        json={"display_name": "隔离备注写入", "enabled": True, "write_enabled": True},
    )
    model = await request(
        admin,
        "POST",
        "/admin/models",
        201,
        json={
            "display_name": "隔离模型",
            "api_key": "test-only-model-key",
            "config": {
                "base_url": "https://api.deepseek.com",
                "model_name": "governance-test",
            },
        },
    )
    draft = {
        "name": "隔离确认 Agent",
        "model_id": model["id"],
        "tools": [{"id": tool_id, "version": 1}],
    }
    agent = await request(admin, "POST", "/admin/agents", 201, json={"draft": draft})
    await request(admin, "POST", f"/admin/agents/{agent['id']}/publish", 201)
    role_payload = {
        "name": "隔离写入角色",
        "permissions": ["chat.use", "agent.use", "tool.use"],
        "resources": [
            {"resource_type": "agent", "resource_id": agent["id"]},
            {"resource_type": "tool", "resource_id": tool_id},
        ],
    }
    role = await request(admin, "POST", "/admin/identity/roles", 201, json=role_payload)
    users = []
    for username in ("api-owner", "api-intruder"):
        user = await request(
            admin,
            "POST",
            "/admin/identity/users",
            201,
            json={"username": username, "display_name": username, "password": PASSWORD},
        )
        await request(
            admin,
            "PUT",
            f"/admin/identity/users/{user['id']}/roles",
            204,
            json={"role_ids": [role["id"]]},
        )
        users.append(user)
    return agent, tool_id, users, role, role_payload


async def verify_api():
    settings = get_settings()
    captured_permits = []
    original_consume = ConfirmationService.consume

    async def consume_once(self, tool_id, arguments):
        permit = await original_consume(self, tool_id, arguments)
        captured_permits.append(permit)
        for changed_tool, changed_args, expected in (
            (tool_id, {**arguments, "note": "tampered"}, "write_confirmation_required"),
            ("another-tool", arguments, "write_confirmation_required"),
            (tool_id, arguments, "confirmation_already_resolved"),
        ):
            try:
                await original_consume(self, changed_tool, changed_args)
            except ControlError as exc:
                assert exc.code == expected
            else:
                raise AssertionError(
                    "capability reused or applied to changed parameters"
                )
        return permit

    def connect_local(row, _settings):
        return McpConnection(row["id"], LOCAL_MCP, row["connection_version"])

    with ExitStack() as patches:
        patches.enter_context(
            patch(
                "eap_api.run_manager.AgentRuntime",
                partial(AgentRuntime, transport=httpx.MockTransport(model_response)),
            )
        )
        # Only test transport addresses are remapped; production registry, guards,
        # schema discovery, capability consumption and MCP protocol all execute.
        patches.enter_context(patch("eap_api.control_mcp.connection", connect_local))
        patches.enter_context(
            patch("eap_api.runtime_bindings.connection", connect_local)
        )
        patches.enter_context(
            patch.object(ConfirmationService, "consume", consume_once)
        )
        app = create_app()
        async with app.router.lifespan_context(app):
            store, manager = app.state.chat_store, app.state.run_manager
            transport = httpx.ASGITransport(app=app)
            async with (
                httpx.AsyncClient(
                    transport=transport, base_url="http://test.local/api/v1", timeout=30
                ) as admin,
                httpx.AsyncClient(
                    transport=transport, base_url="http://test.local/api/v1", timeout=30
                ) as owner,
                httpx.AsyncClient(
                    transport=transport, base_url="http://test.local/api/v1", timeout=30
                ) as intruder,
            ):
                await request(owner, "GET", "/usage/me", 401)
                await request(
                    admin,
                    "POST",
                    "/admin/login",
                    json={"username": "admin", "password": PASSWORD},
                )
                agent, _tool_id, users, role, role_payload = await configure(admin)
                for client, username in (
                    (owner, "api-owner"),
                    (intruder, "api-intruder"),
                ):
                    await request(
                        client,
                        "POST",
                        "/auth/login",
                        json={"username": username, "password": PASSWORD},
                    )
                identity = Identity(settings.identity_tenant_id, users[0]["id"])

                async def pending(label):
                    session = await request(
                        owner, "POST", "/sessions", 201, json={"agent_id": agent["id"]}
                    )
                    key = uuid4().hex
                    run = await request(
                        owner,
                        "POST",
                        f"/sessions/{session['id']}/runs",
                        202,
                        headers={"Idempotency-Key": key},
                        json={"message": label},
                    )
                    run = await poll_run(
                        owner, run["id"], {"waiting_confirmation", "failed"}
                    )
                    assert run["status"] == "waiting_confirmation", run.get(
                        "error_code"
                    )
                    # Wait for the actual interrupt checkpoint and execution-time accounting.
                    task = manager.tasks.get(run["id"])
                    if task:
                        await asyncio.shield(task)
                    events = await request(
                        owner, "GET", f"/sessions/{session['id']}/transcript-events"
                    )
                    card = next(
                        item["data"]
                        for item in events
                        if item["kind"] == "confirmation.required"
                    )
                    assert (
                        card["display_name"] == "隔离备注写入"
                        and card["args"]["note"] == label
                    )
                    return session, run, card, key

                session, run, card, key = await pending("api-approved")
                async with store.pool.connection() as conn:
                    assert (
                        await (
                            await conn.execute(
                                "SELECT count(*) AS n FROM mock_mes_write_receipts"
                            )
                        ).fetchone()
                    )["n"] == 0
                for method, path in (
                    ("GET", f"/sessions/{session['id']}"),
                    ("GET", f"/runs/{run['id']}"),
                    ("GET", f"/runs/{run['id']}/events"),
                    ("GET", f"/sessions/{session['id']}/transcript-events"),
                    ("POST", f"/runs/{run['id']}/cancel"),
                ):
                    await request(intruder, method, path, 404)
                await request(
                    intruder,
                    "POST",
                    f"/confirmations/{card['confirmation_id']}/decision",
                    404,
                    headers={"Idempotency-Key": uuid4().hex},
                    json={"approved": True},
                )
                for method, path, body in (
                    ("DELETE", f"/sessions/{session['id']}", None),
                    ("POST", f"/sessions/{session['id']}/archive", None),
                    (
                        "POST",
                        f"/sessions/{session['id']}/runs",
                        {"message": "another run"},
                    ),
                ):
                    await request(
                        owner,
                        method,
                        path,
                        409,
                        headers={"Idempotency-Key": uuid4().hex},
                        json=body,
                    )
                replayed = await request(
                    owner,
                    "POST",
                    f"/sessions/{session['id']}/runs",
                    202,
                    headers={"Idempotency-Key": key},
                    json={"message": "api-approved"},
                )
                assert replayed["id"] == run["id"]
                decision_path = f"/confirmations/{card['confirmation_id']}/decision"
                decision_key = uuid4().hex
                await request(
                    owner,
                    "POST",
                    decision_path,
                    403,
                    headers={
                        "Idempotency-Key": decision_key,
                        "Origin": "https://evil.invalid",
                    },
                    json={"approved": True},
                )
                await request(
                    owner,
                    "POST",
                    decision_path,
                    422,
                    headers={"Idempotency-Key": decision_key},
                    json={"approved": True, "args": {"note": "tampered"}},
                )
                await request(
                    owner, "POST", decision_path, 422, json={"approved": True}
                )
                # Concurrent REST decisions must schedule only one native graph resume.
                decisions = await asyncio.gather(
                    *[
                        request(
                            owner,
                            "POST",
                            decision_path,
                            headers={"Idempotency-Key": decision_key},
                            json={"approved": True},
                        )
                        for _ in range(2)
                    ]
                )
                assert decisions[0] == decisions[1]
                finished = await poll_run(owner, run["id"], {"succeeded", "failed"})
                assert finished["status"] == "succeeded", finished.get("error_code")
                await request(
                    owner,
                    "POST",
                    decision_path,
                    409,
                    headers={"Idempotency-Key": decision_key},
                    json={"approved": False},
                )
                events = await request(
                    owner, "GET", f"/sessions/{session['id']}/transcript-events"
                )
                assert sum(item["kind"] == "tool.started" for item in events) == 1
                assert sum(item["kind"] == "tool.completed" for item in events) == 1
                async with store.pool.connection() as conn:
                    assert (
                        await (
                            await conn.execute(
                                "SELECT count(*) AS n FROM mock_mes_write_receipts"
                            )
                        ).fetchone()
                    )["n"] == 1
                    assert (
                        await (
                            await conn.execute(
                                "SELECT count(*) AS n FROM usage_records WHERE run_id=%s",
                                (run["id"],),
                            )
                        ).fetchone()
                    )["n"] == 2
                text = await owner.get(
                    f"/runs/{run['id']}/events", headers={"Last-Event-ID": "2"}
                )
                replay = [
                    json.loads(line[6:])
                    for line in text.text.splitlines()
                    if line.startswith("data: ")
                ]
                assert replay and all(item["seq"] > 2 for item in replay)
                assert all(item["run_id"] == run["id"] for item in replay)
                assert len({item["seq"] for item in replay}) == len(replay)
                assert captured_permits and captured_permits[0].token not in json.dumps(
                    events
                )
                assert captured_permits[0].token not in text.text
                await request(owner, "DELETE", f"/sessions/{session['id']}", 204)
                audit = await request(
                    admin, "GET", "/admin/audit", params={"run_id": run["id"]}
                )
                assert audit["total"] > 0 and all(
                    item["trace_id"] == finished["trace_id"] for item in audit["items"]
                )
                empty_page = await request(
                    admin,
                    "GET",
                    "/admin/audit",
                    params={"run_id": run["id"], "offset": 1000},
                )
                assert (
                    empty_page["items"] == [] and empty_page["total"] == audit["total"]
                )
                print(
                    "PASS: real REST login/scopes, pending activity guards, native RunManager resume, concurrent decision, single-use capability, SSE replay, retention"
                )

                for outcome in (
                    "rejected",
                    "cancelled",
                    "approved-cancelled",
                    "expired",
                    "approved-expired",
                    "revoked",
                    "restarted",
                ):
                    session, current, card, _ = await pending("api-" + outcome)
                    if outcome == "rejected":
                        await request(
                            owner,
                            "POST",
                            f"/confirmations/{card['confirmation_id']}/decision",
                            headers={"Idempotency-Key": uuid4().hex},
                            json={"approved": False},
                        )
                    elif outcome in {"cancelled", "approved-cancelled"}:
                        if outcome == "approved-cancelled":
                            await decide(
                                store,
                                identity,
                                card["confirmation_id"],
                                True,
                                None,
                                uuid4().hex,
                            )
                        await request(owner, "POST", f"/runs/{current['id']}/cancel")
                    elif outcome in {"expired", "approved-expired"}:
                        if outcome == "approved-expired":
                            await decide(
                                store,
                                identity,
                                card["confirmation_id"],
                                True,
                                None,
                                uuid4().hex,
                            )
                        async with store.pool.connection() as conn:
                            await conn.execute(
                                "UPDATE tool_confirmations SET expires_at=now()-interval '1 second' WHERE id=%s",
                                (card["confirmation_id"],),
                            )
                    elif outcome == "revoked":
                        # Revoke the user's tool grant after interruption, before approval.
                        await request(
                            admin,
                            "PUT",
                            f"/admin/identity/roles/{role['id']}",
                            json={
                                **role_payload,
                                "resources": [role_payload["resources"][0]],
                            },
                        )
                        await request(
                            owner,
                            "POST",
                            f"/confirmations/{card['confirmation_id']}/decision",
                            404,
                            headers={"Idempotency-Key": uuid4().hex},
                            json={"approved": True},
                        )
                        # Even a decision saved before revocation cannot bypass the runtime guard.
                        await manager.respond(
                            identity, card["confirmation_id"], True, None, uuid4().hex
                        )
                        task = manager.tasks.get(current["id"])
                        if task:
                            await asyncio.shield(task)
                        await request(
                            admin,
                            "PUT",
                            f"/admin/identity/roles/{role['id']}",
                            json=role_payload,
                        )
                    else:
                        await manager.runs.recover()
                    terminal = await poll_run(
                        owner,
                        current["id"],
                        {"succeeded", "failed", "cancelled", "interrupted"},
                    )
                    assert outcome == "rejected" or terminal["status"] != "succeeded"
                    assert (
                        terminal.get("error_code") == "confirmation_expired"
                        if outcome in {"expired", "approved-expired"}
                        else True
                    )
                    async with store.pool.connection() as conn:
                        receipts = await (
                            await conn.execute(
                                "SELECT count(*) AS n FROM mock_mes_write_receipts"
                            )
                        ).fetchone()
                        assert receipts["n"] == 1
                    if outcome == "revoked":
                        assert terminal["error_code"] == "resource_forbidden"
                    replay = await request(
                        owner, "GET", f"/sessions/{session['id']}/transcript-events"
                    )
                    terminals = [
                        item
                        for item in replay
                        if item["kind"]
                        in {"tool.completed", "tool.failed", "tool.cancelled"}
                    ]
                    assert len(terminals) == 1
                print(
                    "PASS: REST rejection/cancel/expiry, runtime revocation, process recovery with zero additional writes"
                )

                await tenant_and_quota_checks(store, admin, owner, users[0], agent)


async def tenant_and_quota_checks(store, admin, owner, user, agent):
    async with store.pool.connection() as conn:
        await conn.execute(
            "INSERT INTO identity_tenants(id,name) VALUES('other-enterprise','Other')"
        )
        other = await create_user(
            conn,
            "other-enterprise",
            UserInput(username="other-user", display_name="Other", password=PASSWORD),
        )
        await append_audit(
            conn, tenant_id="other-enterprise", user_id=other.id, action="other.test"
        )
        await conn.execute(
            "INSERT INTO usage_credit_accounts(tenant_id,user_id,balance) VALUES('other-enterprise',%s,333)",
            (other.id,),
        )
        foreign_session = await store.create_session(
            Identity("other-enterprise", other.id)
        )
        foreign_run, _ = await RunStore(store).create(
            foreign_session["id"],
            Identity("other-enterprise", other.id),
            "private",
            uuid4().hex,
            None,
            {"identity": {"tenant_id": "other-enterprise", "user_id": other.id}},
        )
    foreign_runs = RunStore(store)
    await foreign_runs.start(foreign_run["id"])
    await foreign_runs.emit(
        foreign_run["id"],
        "model.usage",
        {
            "model_call_id": "other-tenant-call",
            "provider": "test",
            "model": "test",
            "input_tokens": 1,
            "cached_input_tokens": 0,
            "reasoning_tokens": 0,
            "output_tokens": 1,
            "is_estimated": False,
        },
    )
    await foreign_runs.finish(foreign_run["id"], "succeeded")
    await request(owner, "GET", f"/sessions/{foreign_session['id']}", 404)
    await request(owner, "GET", f"/runs/{foreign_run['id']}", 404)
    audit = await request(admin, "GET", "/admin/audit")
    assert all(item["tenant_id"] == "demo-enterprise" for item in audit["items"])
    accounts = await request(admin, "GET", "/admin/usage/accounts")
    assert all(item["tenant_id"] == "demo-enterprise" for item in accounts)
    records = await request(admin, "GET", "/admin/usage/records")
    assert all(item["tenant_id"] == "demo-enterprise" for item in records)
    summary = await request(admin, "GET", "/admin/usage/summary")
    daily = await request(admin, "GET", "/admin/usage/summary/daily")
    assert summary["records"] == len(records) == sum(day["records"] for day in daily)
    await request(
        admin,
        "PATCH",
        f"/admin/usage/accounts/other-enterprise/{other.id}",
        404,
        json={"balance": "999"},
    )
    await request(
        admin,
        "PUT",
        f"/admin/quotas/user/{other.id}",
        404,
        json=QuotaPolicy().model_dump(mode="json"),
    )
    usage = await request(owner, "GET", "/usage/me")
    assert isinstance(usage["balance"], str) and usage["status"] in {
        "ok",
        "low",
        "exhausted",
    }
    # Set a hard zero Token limit, then verify denial before any model request.
    await request(
        admin,
        "PUT",
        f"/admin/quotas/user/{user['id']}",
        json=QuotaPolicy(tokens_per_day=0).model_dump(mode="json"),
    )
    session = await request(
        owner, "POST", "/sessions", 201, json={"agent_id": agent["id"]}
    )
    response = await owner.post(
        f"/sessions/{session['id']}/runs",
        headers={"Idempotency-Key": uuid4().hex},
        json={"message": "blocked"},
    )
    assert (
        response.status_code == 429
        and response.json()["error"]["quota_metric"] == "tokens_per_day"
    )
    await request(
        admin,
        "PUT",
        f"/admin/quotas/user/{user['id']}",
        json=QuotaPolicy().model_dump(mode="json"),
    )
    await request(
        admin,
        "PUT",
        f"/admin/quotas/agent/{agent['id']}",
        json=QuotaPolicy(model_calls_per_day=0).model_dump(mode="json"),
    )
    response = await owner.post(
        f"/sessions/{session['id']}/runs",
        headers={"Idempotency-Key": uuid4().hex},
        json={"message": "agent blocked"},
    )
    assert (
        response.status_code == 429
        and response.json()["error"]["quota_scope"] == "agent"
    )
    await request(
        admin,
        "PUT",
        f"/admin/quotas/agent/{agent['id']}",
        json=QuotaPolicy().model_dump(mode="json"),
    )
    await request(
        admin,
        "PUT",
        "/admin/quotas/tenant/demo-enterprise",
        json=QuotaPolicy(concurrent_runs=0).model_dump(mode="json"),
    )
    response = await owner.post(
        f"/sessions/{session['id']}/runs",
        headers={"Idempotency-Key": uuid4().hex},
        json={"message": "tenant blocked"},
    )
    assert (
        response.status_code == 429
        and response.json()["error"]["quota_scope"] == "tenant"
    )
    await request(
        admin,
        "PUT",
        "/admin/quotas/tenant/demo-enterprise",
        json=QuotaPolicy().model_dump(mode="json"),
    )
    await request(
        admin,
        "PATCH",
        f"/admin/usage/accounts/demo-enterprise/{user['id']}",
        json={"balance": "0.0000"},
    )
    exhausted = await request(owner, "GET", "/usage/me")
    assert exhausted["status"] == "exhausted"
    await request(
        owner,
        "POST",
        f"/sessions/{session['id']}/runs",
        429,
        headers={"Idempotency-Key": uuid4().hex},
        json={"message": "no credits"},
    )
    await request(
        admin,
        "PUT",
        f"/admin/quotas/user/{user['id']}",
        json=QuotaPolicy(requests_per_minute=0).model_dump(mode="json"),
    )
    response = await owner.post(
        f"/sessions/{session['id']}/runs",
        headers={"Idempotency-Key": uuid4().hex},
        json={"message": "rate blocked"},
    )
    assert (
        response.status_code == 429
        and response.json()["error"]["code"] == "rate_limited"
    )
    assert int(response.headers["Retry-After"]) > 0
    print(
        "PASS: cross-tenant session/run/audit/account/quota isolation, credit precision/status, hard HTTP quota denial"
    )


async def run_with_mcp():
    env = {**os.environ, "MCP_HOST": "127.0.0.1", "MCP_PORT": "18013"}
    server = await asyncio.create_subprocess_exec(
        sys.executable,
        "-m",
        "eap_api.mcp_mock",
        env=env,
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        async with httpx.AsyncClient() as client:
            for _ in range(100):
                try:
                    if (
                        await client.get("http://127.0.0.1:18013/healthz")
                    ).status_code == 200:
                        break
                except httpx.ConnectError:
                    pass
                await asyncio.sleep(0.1)
            else:
                raise AssertionError("temporary MCP server did not start")
        await verify_api()
    finally:
        server.terminate()
        await asyncio.wait_for(server.wait(), 10)


def main():
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    original = get_settings().database_url.get_secret_value()
    base = make_url(original)
    target = "eap_governance_api_" + uuid4().hex
    admin_url = base.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    env = {
        "EAP_DATABASE_URL": base.set(database=target).render_as_string(
            hide_password=False
        ),
        "EAP_ENVIRONMENT": "test",
        "EAP_CHAT_ENABLED": "true",
        "EAP_MCP_URL": "",
        "EAP_KNOWLEDGE_MCP_ENABLED": "false",
        "EAP_IDENTITY_TENANT_ID": "demo-enterprise",
        "EAP_ADMIN_USERNAME": "admin",
        "EAP_ADMIN_PASSWORD_HASH": hash_password(PASSWORD),
        "EAP_ADMIN_COOKIE_SECURE": "false",
        "EAP_RESOURCE_KEY": Fernet.generate_key().decode(),
        "EAP_MCP_ALLOWED_URLS": DECLARED_MCP,
    }
    previous = {key: os.environ.get(key) for key in env}
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ.update(env)
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            asyncio.run(run_with_mcp())
        finally:
            for key, value in previous.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
            get_settings.cache_clear()
            assert (
                target.startswith("eap_governance_api_")
                and len(target) == len("eap_governance_api_") + 32
            )
            conn.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


if __name__ == "__main__":
    main()
