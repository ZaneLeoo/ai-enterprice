"""User decisions and single-use, server-only capabilities for graph interrupts."""

import hashlib
import json
import secrets
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from langgraph.types import interrupt
from psycopg.types.json import Jsonb

from eap_api.control_db import fetch_one
from eap_api.control_errors import ControlError
from eap_api.redaction import redact
from eap_api.run_store import TERMINAL, record
from eap_api.store import ChatStore, Identity, StoreError


def args_digest(args: dict[str, Any]) -> str:
    return hashlib.sha256(
        json.dumps(args, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()


@dataclass(frozen=True)
class WritePermit:
    confirmation_id: str
    tool_id: str
    token: str
    execution_key: str
    args_hash: str


write_permit: ContextVar[WritePermit | None] = ContextVar("write_permit", default=None)


class ConfirmationService:
    def __init__(
        self, store: ChatStore, run_id: str, identity: Identity, ttl_seconds: int = 600
    ) -> None:
        self.store, self.run_id, self.identity = store, run_id, identity
        self.ttl_seconds = ttl_seconds

    async def gate(self, call: dict[str, Any], info: dict[str, Any]) -> WritePermit:
        async with self.store.pool.connection() as conn, conn.transaction():
            run = await fetch_one(
                conn, "SELECT status FROM chat_runs WHERE id=%s FOR UPDATE", (self.run_id,)
            )
            if not run or run["status"] not in {"running", "waiting_confirmation"}:
                raise ControlError(409, "confirmation_cancelled", "当前运行已停止。")
            row = await fetch_one(
                conn,
                "SELECT * FROM tool_confirmations WHERE run_id=%s AND tool_call_id=%s",
                (self.run_id, call["id"]),
            )
            fingerprint = args_digest(call["args"])
            if row is None:
                row = await fetch_one(
                    conn,
                    "INSERT INTO tool_confirmations(id,run_id,tenant_id,user_id,tool_call_id,tool_id,"
                    "tool_version,name,display_name,args_hash,safe_args,status,execution_key,expires_at) "
                    "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'pending',%s,now()+%s*interval '1 second') RETURNING *",
                    (
                        str(uuid4()),
                        self.run_id,
                        self.identity.tenant_id,
                        self.identity.user_id,
                        call["id"],
                        info["tool_id"],
                        info["tool_version"],
                        call["name"],
                        info["display_name"],
                        fingerprint,
                        Jsonb(redact(call["args"])),
                        uuid4().hex,
                        self.ttl_seconds,
                    ),
                )
                assert row is not None
                await record(
                    conn, self.run_id, "tool.started", {**info, "args": redact(call["args"])}
                )
                await record(
                    conn,
                    self.run_id,
                    "confirmation.required",
                    {
                        "confirmation_id": row["id"],
                        "tool_call_id": call["id"],
                        "name": call["name"],
                        "display_name": info["display_name"],
                        "category": "tool",
                        "prompt": f"确认调用「{info['display_name']}」执行写入操作？",
                        "args": row["safe_args"],
                        "expires_at": row["expires_at"].isoformat(),
                    },
                )
                await conn.execute(
                    "UPDATE chat_runs SET status='waiting_confirmation' WHERE id=%s", (self.run_id,)
                )
                await record(
                    conn,
                    self.run_id,
                    "run.waiting_confirmation",
                    {"status": "waiting_confirmation"},
                )
            if (
                row["args_hash"] != fingerprint
                or row["tool_id"] != info["tool_id"]
                or row["tool_version"] != info["tool_version"]
            ):
                raise ControlError(
                    409,
                    "confirmation_parameters_changed",
                    "操作参数或工具版本已改变，请重新发起操作。",
                )
        # Always call interrupt again on node replay to consume the graph's resume slot.
        # Approval values from the graph are never treated as authorization; DB is authoritative.
        interrupt({"confirmation_id": row["id"]})
        async with self.store.pool.connection() as conn, conn.transaction():
            current = await fetch_one(
                conn, "SELECT * FROM tool_confirmations WHERE id=%s FOR UPDATE", (row["id"],)
            )
            assert current is not None
            if current["status"] != "approved":
                code = (
                    "confirmation_expired"
                    if current["status"] == "expired"
                    else "confirmation_rejected"
                )
                raise ControlError(409, code, "此次操作未获确认，未执行写入。")
            if current["expires_at"] <= datetime.now(UTC) or current["consumed_at"]:
                raise ControlError(
                    409, "confirmation_already_resolved", "操作凭证已过期或已使用，不能重复执行。"
                )
            capability = secrets.token_urlsafe(32)
            await conn.execute(
                "UPDATE tool_confirmations SET capability_hash=%s WHERE id=%s",
                (hashlib.sha256(capability.encode()).hexdigest(), row["id"]),
            )
            return WritePermit(
                row["id"], info["tool_id"], capability, current["execution_key"], fingerprint
            )

    async def consume(self, tool_id: str, arguments: dict[str, Any]) -> WritePermit:
        permit = write_permit.get()
        if (
            permit is None
            or permit.tool_id != tool_id
            or permit.args_hash != args_digest(arguments)
        ):
            raise ControlError(403, "write_confirmation_required", "写操作缺少匹配的用户确认。")
        async with self.store.pool.connection() as conn, conn.transaction():
            # Lock Run before confirmation everywhere, including cancel and decision.
            run = await fetch_one(
                conn, "SELECT status FROM chat_runs WHERE id=%s FOR UPDATE", (self.run_id,)
            )
            if not run or run["status"] != "running":
                raise ControlError(409, "confirmation_cancelled", "当前运行未处于可执行状态。")
            row = await fetch_one(
                conn,
                "UPDATE tool_confirmations SET consumed_at=now(),execution_state='started' "
                "WHERE id=%s AND run_id=%s AND tenant_id=%s AND user_id=%s AND status='approved' "
                "AND capability_hash=%s AND args_hash=%s AND consumed_at IS NULL AND expires_at>now() RETURNING id",
                (
                    permit.confirmation_id,
                    self.run_id,
                    self.identity.tenant_id,
                    self.identity.user_id,
                    hashlib.sha256(permit.token.encode()).hexdigest(),
                    permit.args_hash,
                ),
            )
            if row is None:
                raise ControlError(
                    409, "confirmation_already_resolved", "此次确认凭证已使用或失效。"
                )
        return permit


async def decide(
    store: ChatStore,
    identity: Identity,
    confirmation_id: str,
    approved: bool,
    note: str | None,
    key: str,
) -> dict[str, Any]:
    fingerprint = args_digest({"approved": approved, "note": note})
    async with store.pool.connection() as conn, conn.transaction():
        locator = await fetch_one(
            conn,
            "SELECT run_id FROM tool_confirmations WHERE id=%s AND tenant_id=%s AND user_id=%s",
            (confirmation_id, identity.tenant_id, identity.user_id),
        )
        if locator is None:
            raise StoreError("confirmation_not_found", 404)
        run = await fetch_one(
            conn, "SELECT status FROM chat_runs WHERE id=%s FOR UPDATE", (locator["run_id"],)
        )
        row = await fetch_one(
            conn, "SELECT * FROM tool_confirmations WHERE id=%s FOR UPDATE", (confirmation_id,)
        )
        assert row is not None and run is not None
        if row["decision_key"] == key:
            if row["decision_hash"] != fingerprint:
                raise ControlError(409, "idempotency_conflict", "相同幂等键的决定不一致。")
            return {
                "confirmation_id": confirmation_id,
                "run_id": row["run_id"],
                "status": row["status"],
            }
        if row["status"] == "expired" or row["expires_at"] <= datetime.now(UTC):
            raise ControlError(409, "confirmation_expired", "此次确认已过期，请重新发起操作。")
        if row["status"] != "pending" or run["status"] in TERMINAL or run["status"] == "cancelling":
            raise ControlError(409, "confirmation_already_resolved", "此次操作已处理或运行已结束。")
        status = "approved" if approved else "rejected"
        safe_note = str(redact(note))[:500] if note else None
        await conn.execute(
            "UPDATE tool_confirmations SET status=%s,decision_key=%s,decision_hash=%s,note=%s,decided_at=now() WHERE id=%s",
            (status, key, fingerprint, safe_note, confirmation_id),
        )
        await record(
            conn,
            row["run_id"],
            "confirmation.completed" if approved else "confirmation.rejected",
            {
                "confirmation_id": confirmation_id,
                "tool_call_id": row["tool_call_id"],
                "approved": approved,
                "note": safe_note,
            },
        )
        return {"confirmation_id": confirmation_id, "run_id": row["run_id"], "status": status}
