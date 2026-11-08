"""Phase 3 governance contracts in a disposable database; no production writes."""

import asyncio
import json
import os
import subprocess
import sys
import time
from uuid import uuid4

import httpx
import psycopg
from alembic import command
from alembic.config import Config
from psycopg import sql
from psycopg.errors import RaiseException
from sqlalchemy.engine import make_url

from eap_api.config import get_settings
from eap_api.agent_runtime import AgentPaused, AgentRuntime
from eap_api.confirmations import ConfirmationService, decide
from eap_api.events import event_sink
from eap_api.control_errors import ControlError
from eap_api.control_tools import VersionRef
from eap_api.mcp_catalog import McpConnection, mcp_session, remote_tools
from eap_api.model_config import ModelSettings
from eap_api.runtime_bindings import remote_tool
from eap_api.identity import UserInput, create_user
from eap_api.run_store import RunStore
from eap_api.store import ChatStore, Identity


async def audit_checks(store, identity):
    runs = RunStore(store)
    session = await store.create_session(identity)
    run, created = await runs.create(
        session["id"], identity, "audit fixture", uuid4().hex, None,
        {"identity": {"tenant_id": identity.tenant_id, "user_id": identity.user_id}},
    )
    assert created and run["trace_id"]
    await runs.start(run["id"])
    await runs.emit(run["id"], "tool.started", {
        "tool_call_id": "audit-tool", "name": "example", "display_name": "审计工具",
        "category": "tool", "args": {"token": "NEVER-SAVE", "note": "business text"},
    })
    await runs.emit(run["id"], "tool.completed", {
        "tool_call_id": "audit-tool", "name": "example", "category": "tool",
        "summary": '{"api_key":"NEVER-SAVE","quantity":12}', "duration_ms": 9,
    })
    await runs.finish(run["id"], "succeeded")
    events = await runs.events(run["id"], 0)
    assert "NEVER-SAVE" not in json.dumps(events, default=str)
    async with store.pool.connection() as conn:
        before = await (await conn.execute(
            "SELECT * FROM audit_records WHERE run_id=%s", (run["id"],)
        )).fetchall()
        assert len(before) == 5
        saved = json.dumps(before, default=str)
        assert "NEVER-SAVE" not in saved and "business text" not in saved
        assert run["trace_id"] in saved
        for statement in ("UPDATE audit_records SET status='tampered'", "DELETE FROM audit_records", "TRUNCATE audit_records"):
            try:
                async with conn.transaction():
                    await conn.execute(statement)
            except RaiseException:
                pass
            else:
                raise AssertionError("audit mutation was accepted")
    await store.delete_session(session["id"], identity)
    async with store.pool.connection() as conn:
        after = await (await conn.execute(
            "SELECT count(*) AS total FROM audit_records WHERE run_id=%s", (run["id"],)
        )).fetchone()
        assert after["total"] == len(before)
    print("PASS: append-only audit, trace, redaction, chat deletion retention")


async def verify(database_url):
    store = ChatStore(database_url)
    await store.open()
    try:
        async with store.pool.connection() as conn:
            user = await create_user(conn, "demo-enterprise", UserInput(
                username="governance-test", display_name="治理测试", password="governance-test-only-password"
            ))
        identity = Identity(user.tenant_id, user.id)
        await audit_checks(store, identity)
        await confirmation_checks(store, identity)
    finally:
        await store.close()


def model_transport(name, arguments):
    def handle(request):
        payload = json.loads(request.content)
        after = any(item["role"] == "tool" for item in payload["messages"])
        delta = {"content": "模拟操作已处理。"} if after else {"tool_calls": [{
            "index": 0, "id": "mock-write-call", "type": "function",
            "function": {"name": name, "arguments": json.dumps(arguments, ensure_ascii=False)}}]}
        body = ""
        for part, finish in [(delta, None), ({}, "stop" if after else "tool_calls")]:
            body += "data: " + json.dumps({"id": "after-mock-write" if after else "before-mock-write",
                "object": "chat.completion.chunk", "model": "test", "created": 0,
                "choices": [{"index": 0, "delta": part, "finish_reason": finish}]}) + "\n\n"
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, text=body + "data: [DONE]\n\n")
    return httpx.MockTransport(handle)


async def confirmation_checks(store, identity):
    env = {**os.environ, "MCP_HOST": "127.0.0.1", "MCP_PORT": "18012"}
    server = subprocess.Popen([sys.executable, "-m", "eap_api.mcp_mock"], env=env,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        async with httpx.AsyncClient() as client:
            for _ in range(100):
                try:
                    if (await client.get("http://127.0.0.1:18012/healthz")).status_code == 200:
                        break
                except httpx.ConnectError:
                    pass
                await asyncio.sleep(.1)
            else:
                raise AssertionError("temporary MCP server did not start")
        target = McpConnection("mock-mes", "http://127.0.0.1:18012/mcp", 1)
        async with mcp_session(target) as client:
            spec = (await remote_tools(client, target))["mes_update_work_order_note"].model_dump()
        assert spec["read_only"] is False
        for outcome in ("approved", "rejected", "cancelled", "expired"):
            runs = RunStore(store)
            session = await store.create_session(identity)
            run, _ = await runs.create(session["id"], identity, "write fixture", uuid4().hex, None,
                {"identity": {"tenant_id": identity.tenant_id, "user_id": identity.user_id}})
            await runs.start(run["id"])
            service = ConfirmationService(store, run["id"], identity)
            args = {"work_order_id": "WO-20261106-001", "note": "governance-" + outcome}
            async def guard():
                pass
            implementation = remote_tool(target, "mes_update_work_order_note",
                VersionRef(id="mcp:mock-mes:mes_update_work_order_note", version=1), spec,
                identity, guard, confirmations=service)
            implementation.metadata = {"eap_tool_id": "mcp:mock-mes:mes_update_work_order_note",
                "eap_tool_version": 1, "eap_read_only": False, "eap_display_name": "模拟备注更新"}
            model = ModelSettings.model_validate({"base_url": "https://api.deepseek.com", "name": "test", "api_key": "test-only"})
            def runtime():
                return AgentRuntime(model, tools=[implementation], confirmation_gate=service.gate,
                    checkpointer=store.checkpointer, transport=model_transport(implementation.name, args))
            async def sink(kind, data):
                await runs.emit(run["id"], kind, data)
            sink_token = event_sink.set(sink)
            agent = runtime()
            try:
                try:
                    await implementation.ainvoke(args)
                except ControlError as exc:
                    assert exc.code == "write_confirmation_required"
                else:
                    raise AssertionError("write bypass accepted")
                try:
                    await agent.invoke("更新模拟备注", thread_id=run["runtime_thread_id"], stream=True)
                except AgentPaused:
                    pass
                else:
                    raise AssertionError("write did not interrupt")
                await agent.aclose()
                async with store.pool.connection() as conn:
                    confirmation = await (await conn.execute("SELECT * FROM tool_confirmations WHERE run_id=%s", (run["id"],))).fetchone()
                    count = await (await conn.execute("SELECT count(*) AS total FROM mock_mes_write_receipts")).fetchone()
                    assert count["total"] == (1 if outcome != "approved" else 0)
                assert (await runs.get(run["id"], identity))["status"] == "waiting_confirmation"
                try:
                    await store.archive_session(session["id"], identity)
                except Exception as exc:
                    assert str(exc) == "session_busy"
                else:
                    raise AssertionError("pending write could be archived")
                if outcome in {"cancelled", "expired"}:
                    if outcome == "cancelled":
                        await runs.request_cancel(run["id"], identity)
                    else:
                        from eap_api.run_store import cancel_pending
                        async with store.pool.connection() as conn, conn.transaction():
                            await cancel_pending(conn, run["id"], "expired")
                    await runs.finish(run["id"], "cancelled" if outcome == "cancelled" else "failed")
                else:
                    decision_key = uuid4().hex
                    results = await asyncio.gather(*[decide(store, identity, confirmation["id"], outcome=="approved", None, decision_key) for _ in range(2)])
                    assert results[0] == results[1]
                    try:
                        await decide(store, identity, confirmation["id"], outcome!="approved", None, decision_key)
                    except ControlError as exc:
                        assert exc.code == "idempotency_conflict"
                    else:
                        raise AssertionError("changed decision accepted")
                    assert await runs.start(run["id"], resume=True)
                    agent = runtime()
                    reply = await agent.invoke("更新模拟备注", thread_id=run["runtime_thread_id"], stream=True, resume=True)
                    await runs.finish(run["id"], "succeeded", final_output=reply.reply)
                replay = await runs.transcript_events(session["id"], identity)
                assert sum(item["kind"] == "tool.started" for item in replay) == 1
                expected = "completed" if outcome == "approved" else outcome
                assert any(item["kind"] == "confirmation."+expected for item in replay)
            finally:
                event_sink.reset(sink_token)
                await agent.aclose()
        print("PASS: PostgreSQL graph interrupt/resume, real MCP write, decision idempotency, rejection/cancel/expiry/replay")
    finally:
        server.terminate()
        server.wait(timeout=10)


def main():
    original = get_settings().database_url.get_secret_value()
    base = make_url(original)
    target = "eap_governance_check_" + uuid4().hex
    admin_url = base.set(drivername="postgresql", database="postgres").render_as_string(hide_password=False)
    test_url = base.set(database=target).render_as_string(hide_password=False)
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ["EAP_DATABASE_URL"] = test_url
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            asyncio.run(verify(test_url))
        finally:
            os.environ["EAP_DATABASE_URL"] = original
            get_settings.cache_clear()
            assert target.startswith("eap_governance_check_") and len(target) == 53
            conn.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


if __name__ == "__main__":
    main()
