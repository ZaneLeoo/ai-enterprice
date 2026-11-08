"""Phase 3 governance contracts in a disposable database; no production writes."""

import asyncio
import json
import os
from uuid import uuid4

import psycopg
from alembic import command
from alembic.config import Config
from psycopg import sql
from psycopg.errors import RaiseException
from sqlalchemy.engine import make_url

from eap_api.config import get_settings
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
    finally:
        await store.close()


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
