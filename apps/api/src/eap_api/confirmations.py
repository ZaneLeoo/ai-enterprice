"""Owner-scoped business document confirmations backed by PostgreSQL and LangGraph interrupts."""

from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from langgraph.types import interrupt
from psycopg.types.json import Jsonb

from eap_api.confirmation_contract import ConfirmationDecision, scrub_confirmation_payload
from eap_api.control_db import fetch_one
from eap_api.control_errors import ControlError
from eap_api.redaction import redact
from eap_api.run_store import TERMINAL, record
from eap_api.store import ChatStore, Identity, StoreError
from eap_api.tool_hash import args_digest


class ConfirmationService:
    def __init__(
        self, store: ChatStore, run_id: str, identity: Identity, ttl_seconds: int = 600
    ) -> None:
        self.store, self.run_id, self.identity = store, run_id, identity
        self.ttl_seconds = ttl_seconds

    async def request(self, call_id: str, raw_payload: dict[str, Any]) -> dict[str, Any]:
        payload = scrub_confirmation_payload(raw_payload)
        fingerprint = args_digest(payload)
        async with self.store.pool.connection() as conn, conn.transaction():
            run = await fetch_one(
                conn,
                "SELECT r.status FROM chat_runs r JOIN chat_sessions s ON s.id=r.session_id "
                "WHERE r.id=%s AND s.tenant_id=%s AND s.user_id=%s FOR UPDATE OF r",
                (self.run_id, self.identity.tenant_id, self.identity.user_id),
            )
            if not run or run["status"] not in {"running", "waiting_input"}:
                raise ControlError(409, "confirmation_cancelled", "当前运行已停止。")
            row = await fetch_one(
                conn,
                "SELECT * FROM action_confirmations WHERE run_id=%s AND tool_call_id=%s",
                (self.run_id, call_id),
            )
            if row is None:
                row = await fetch_one(
                    conn,
                    "INSERT INTO action_confirmations(id,run_id,tenant_id,user_id,tool_call_id,args_hash,"
                    "payload,status,expires_at) VALUES(%s,%s,%s,%s,%s,%s,%s,'pending',"
                    "now()+%s*interval '1 second') RETURNING *",
                    (
                        str(uuid4()),
                        self.run_id,
                        self.identity.tenant_id,
                        self.identity.user_id,
                        call_id,
                        fingerprint,
                        Jsonb(payload),
                        self.ttl_seconds,
                    ),
                )
                assert row is not None
                await record(
                    conn,
                    self.run_id,
                    "confirmation.required",
                    {
                        "confirmation_id": row["id"],
                        "run_id": self.run_id,
                        "tool_call_id": call_id,
                        "payload": row["payload"],
                    },
                )
                await conn.execute(
                    "UPDATE chat_runs SET status='waiting_input' WHERE id=%s", (self.run_id,)
                )
                await record(conn, self.run_id, "run.waiting_input", {"status": "waiting_input"})
            if row["args_hash"] != fingerprint:
                raise ControlError(
                    409, "confirmation_parameters_changed", "单据确认参数已改变，请重新发起。"
                )
        interrupt({"confirmation_id": row["id"]})
        async with self.store.pool.connection() as conn, conn.transaction():
            run = await fetch_one(
                conn, "SELECT status FROM chat_runs WHERE id=%s FOR UPDATE", (self.run_id,)
            )
            current = await fetch_one(
                conn, "SELECT * FROM action_confirmations WHERE id=%s FOR UPDATE", (row["id"],)
            )
            assert current is not None
            if not run or run["status"] != "running":
                raise ControlError(409, "confirmation_cancelled", "当前运行已停止。")
            if current["status"] not in {"confirmed", "cancelled"} or current["consumed_at"]:
                raise ControlError(
                    409, "confirmation_already_resolved", "单据确认未完成或已经恢复。"
                )
            if current["expires_at"] <= datetime.now(UTC):
                raise ControlError(409, "confirmation_expired", "此次单据确认已过期。")
            await conn.execute(
                "UPDATE action_confirmations SET consumed_at=now() WHERE id=%s", (row["id"],)
            )
            return {
                "confirmation_id": row["id"],
                "run_id": self.run_id,
                "status": current["status"],
                "comment": current["comment"] or "",
            }


async def decide_confirmation(
    store: ChatStore,
    identity: Identity,
    confirmation_id: str,
    payload: ConfirmationDecision,
    key: str,
) -> dict[str, Any]:
    cleaned_comment = redact(payload.comment.strip()) if payload.comment else ""
    fingerprint = args_digest({"decision": payload.decision, "comment": cleaned_comment})
    async with store.pool.connection() as conn, conn.transaction():
        locator = await fetch_one(
            conn,
            "SELECT run_id FROM action_confirmations WHERE id=%s AND tenant_id=%s AND user_id=%s",
            (confirmation_id, identity.tenant_id, identity.user_id),
        )
        if locator is None:
            raise StoreError("confirmation_not_found", 404)
        run = await fetch_one(
            conn, "SELECT status FROM chat_runs WHERE id=%s FOR UPDATE", (locator["run_id"],)
        )
        row = await fetch_one(
            conn, "SELECT * FROM action_confirmations WHERE id=%s FOR UPDATE", (confirmation_id,)
        )
        assert row is not None and run is not None
        if row["decision_key"] == key:
            if row["decision_hash"] != fingerprint:
                raise ControlError(409, "idempotency_conflict", "相同幂等键的确认决策不一致。")
            return {
                "confirmation_id": confirmation_id,
                "run_id": row["run_id"],
                "status": payload.decision,
            }
        if row["status"] == "expired" or row["expires_at"] <= datetime.now(UTC):
            raise ControlError(409, "confirmation_expired", "此次单据确认已过期，请重新发起。")
        if row["status"] != "pending" or run["status"] in TERMINAL or run["status"] == "cancelling":
            raise ControlError(409, "confirmation_already_resolved", "单据确认已处理或运行已结束。")
        status = payload.decision
        await conn.execute(
            "UPDATE action_confirmations SET status=%s,comment=%s,decision_key=%s,decision_hash=%s,"
            "decided_at=now() WHERE id=%s",
            (status, cleaned_comment, key, fingerprint, confirmation_id),
        )
        event: dict[str, Any] = {
            "confirmation_id": confirmation_id,
            "run_id": row["run_id"],
            "tool_call_id": row["tool_call_id"],
        }
        if cleaned_comment:
            event["comment"] = cleaned_comment
        await record(
            conn,
            row["run_id"],
            "confirmation.completed" if status == "confirmed" else "confirmation.cancelled",
            event,
        )
        return {
            "confirmation_id": confirmation_id,
            "run_id": row["run_id"],
            "status": status,
        }
