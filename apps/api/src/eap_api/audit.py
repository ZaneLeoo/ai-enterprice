"""Append-only local trace projections; chat deletion never cascades into audit."""

from datetime import datetime
from typing import Annotated, Any
from uuid import uuid4

from fastapi import APIRouter, Depends, Query
from psycopg.types.json import Jsonb

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.config import get_settings
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.redaction import redact
from eap_api.request_context import request_id_context, trace_id_context

router = APIRouter(
    prefix=f"{ADMIN_PATH}/audit", dependencies=[Depends(require_admin)], tags=["admin-audit"]
)


async def append_audit(
    conn: Conn,
    *,
    tenant_id: str,
    action: str,
    user_id: str | None = None,
    actor_name: str | None = None,
    session_id: str | None = None,
    run_id: str | None = None,
    trace_id: str | None = None,
    request_id: str | None = None,
    event_seq: int | None = None,
    agent_id: str | None = None,
    agent_version: int | None = None,
    resource_type: str | None = None,
    resource_id: str | None = None,
    data: dict[str, Any] | None = None,
) -> None:
    payload = data or {}
    await conn.execute(
        "INSERT INTO audit_records(id,tenant_id,user_id,actor_name,session_id,run_id,trace_id,"
        "request_id,event_seq,agent_id,agent_version,action,resource_type,resource_id,tool_call_id,"
        "tool_name,display_name,category,status,error_code,duration_ms,details) "
        "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) "
        "ON CONFLICT(run_id,event_seq) DO NOTHING",
        (
            str(uuid4()),
            tenant_id,
            user_id,
            actor_name,
            session_id,
            run_id,
            trace_id or trace_id_context.get(),
            request_id or request_id_context.get(),
            event_seq,
            agent_id,
            agent_version,
            action,
            resource_type,
            resource_id,
            payload.get("tool_call_id"),
            payload.get("name"),
            payload.get("display_name"),
            payload.get("category"),
            payload.get("status", action.rsplit(".", 1)[-1]),
            payload.get("error_code"),
            payload.get("duration_ms"),
            Jsonb(redact(payload, audit=True)),
        ),
    )


async def audit_run_event(
    conn: Conn, run_id: str, seq: int, kind: str, data: dict[str, Any]
) -> None:
    if not kind.startswith(
        ("run.", "tool.", "confirmation.", "question.", "permission.", "quota.")
    ):
        return
    row = await fetch_one(
        conn,
        "SELECT r.*,s.tenant_id,s.user_id FROM chat_runs r "
        "JOIN chat_sessions s ON s.id=r.session_id WHERE r.id=%s",
        (run_id,),
    )
    assert row is not None
    snap = row["snapshot"]
    await append_audit(
        conn,
        tenant_id=row["tenant_id"],
        user_id=row["user_id"],
        actor_name=snap.get("identity", {}).get("username"),
        session_id=row["session_id"],
        run_id=run_id,
        trace_id=row["trace_id"],
        request_id=snap.get("request_id"),
        event_seq=seq,
        agent_id=snap.get("agent_id"),
        agent_version=snap.get("agent_version"),
        action=kind,
        resource_type="tool" if kind.startswith("tool.") else "run",
        resource_id=data.get("name", run_id),
        data=data,
    )


@router.get("")
async def list_audit(
    db: ControlDB,
    user_id: str | None = None,
    run_id: str | None = None,
    trace_id: str | None = None,
    agent_id: str | None = None,
    tool_name: str | None = None,
    action: str | None = None,
    status: str | None = None,
    since: datetime | None = None,
    until: datetime | None = None,
    offset: Annotated[int, Query(ge=0, le=100000)] = 0,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> dict[str, Any]:
    # Single-enterprise administrator is scoped by deployment, never by client tenant_id.
    where = (
        "tenant_id=%s AND (%s::text IS NULL OR user_id=%s) AND (%s::text IS NULL OR run_id=%s) "
        "AND (%s::text IS NULL OR trace_id=%s) AND (%s::text IS NULL OR agent_id=%s) "
        "AND (%s::text IS NULL OR tool_name=%s) AND (%s::text IS NULL OR action=%s) "
        "AND (%s::text IS NULL OR status=%s) "
        "AND (%s::timestamptz IS NULL OR created_at>=%s) "
        "AND (%s::timestamptz IS NULL OR created_at<=%s)"
    )
    filters = (
        get_settings().identity_tenant_id,
        user_id,
        user_id,
        run_id,
        run_id,
        trace_id,
        trace_id,
        agent_id,
        agent_id,
        tool_name,
        tool_name,
        action,
        action,
        status,
        status,
        since,
        since,
        until,
        until,
    )
    async with db.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT *,count(*) OVER() AS total FROM audit_records WHERE " + where + " "
            "ORDER BY created_at DESC,id DESC LIMIT %s OFFSET %s",
            (*filters, limit, offset),
        )
        total = rows[0]["total"] if rows else 0
        if not rows and offset:
            count = await fetch_one(
                conn, "SELECT count(*) AS total FROM audit_records WHERE " + where, filters
            )
            assert count is not None
            total = count["total"]
    return {
        "items": [{k: v for k, v in row.items() if k != "total"} for row in rows],
        "total": total,
        "offset": offset,
        "limit": limit,
    }


@router.get("/{record_id}")
async def get_audit(record_id: str, db: ControlDB) -> dict[str, Any]:
    async with db.pool.connection() as conn:
        row = await fetch_one(
            conn,
            "SELECT * FROM audit_records WHERE id=%s AND tenant_id=%s",
            (record_id, get_settings().identity_tenant_id),
        )
    if row is None:
        raise ControlError(404, "audit_not_found", "审计记录不存在。")
    return row
