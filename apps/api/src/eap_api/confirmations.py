"""Owner-scoped business document confirmations backed by PostgreSQL and LangGraph interrupts."""

from datetime import UTC, datetime
from typing import Any, cast
from uuid import uuid4

from langgraph.types import interrupt
from psycopg.types.json import Jsonb

from eap_api.confirmation_contract import (
    ConfirmationDecision,
    compute_batch_target_bindings,
    compute_target_binding,
    scrub_confirmation_payload,
)
from eap_api.control_db import Conn, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.redaction import redact
from eap_api.run_store import TERMINAL, record
from eap_api.store import ChatStore, Identity, StoreError
from eap_api.tool_hash import args_digest


def _normalized_selected_indices(raw_selected: Any, total_items: int) -> list[int]:
    if isinstance(raw_selected, list):
        items = cast(list[Any], raw_selected)
        return sorted({idx for idx in items if type(idx) is int and 0 <= idx < total_items})
    return list(range(total_items))


def _batch_items_from_row(row: dict[str, Any]) -> list[dict[str, Any]]:
    raw_payload = row.get("payload")
    if not isinstance(raw_payload, dict):
        return []
    payload = cast(dict[str, Any], raw_payload)
    raw_items = payload.get("batch_items")
    if not isinstance(raw_items, list):
        return []
    return [
        cast(dict[str, Any], item) for item in cast(list[Any], raw_items) if isinstance(item, dict)
    ]


def _bindings_from_row(row: dict[str, Any]) -> list[dict[str, Any]] | None:
    raw_bindings = row.get("target_bindings")
    if not isinstance(raw_bindings, list):
        return None
    return [
        cast(dict[str, Any], item)
        for item in cast(list[Any], raw_bindings)
        if isinstance(item, dict)
    ]


class ConfirmationService:
    def __init__(
        self, store: ChatStore, run_id: str, identity: Identity, ttl_seconds: int = 600
    ) -> None:
        self.store, self.run_id, self.identity = store, run_id, identity
        self.ttl_seconds = ttl_seconds

    async def request(self, call_id: str, raw_payload: dict[str, Any]) -> dict[str, Any]:
        target_tool_name, target_args_hash = compute_target_binding(raw_payload)
        target_bindings = compute_batch_target_bindings(raw_payload)
        payload = scrub_confirmation_payload(raw_payload)
        fingerprint = args_digest(
            {
                "payload": payload,
                "target_tool_name": target_tool_name,
                "target_args_hash": target_args_hash,
                "target_bindings": target_bindings,
            }
        )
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
                    "payload,target_tool_name,target_args_hash,target_bindings,status,expires_at) "
                    "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'pending',"
                    "now()+%s*interval '1 second') RETURNING *",
                    (
                        str(uuid4()),
                        self.run_id,
                        self.identity.tenant_id,
                        self.identity.user_id,
                        call_id,
                        fingerprint,
                        Jsonb(payload),
                        target_tool_name,
                        target_args_hash,
                        Jsonb(target_bindings) if target_bindings is not None else None,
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
            response_payload: dict[str, Any] = {
                "confirmation_id": row["id"],
                "run_id": self.run_id,
                "status": current["status"],
                "comment": current["comment"] or "",
            }
            batch_items = _batch_items_from_row(current)
            if batch_items and current["status"] == "confirmed":
                selected = _normalized_selected_indices(
                    current.get("selected_indices"), len(batch_items)
                )
                response_payload["selected_indices"] = selected
                response_payload["approved_references"] = [
                    str(
                        batch_items[idx].get("reference_id") or batch_items[idx].get("title") or idx
                    )
                    for idx in selected
                ]
            return response_payload

    async def _diagnose_missing_write_confirmation(
        self, conn: Conn, tool_name: str, call_args_hash: str
    ) -> ControlError:
        rows = await fetch_all(
            conn,
            "SELECT status, target_tool_name, target_args_hash, target_bindings, "
            "selected_indices, payload, expires_at, execution_consumed_at "
            "FROM action_confirmations "
            "WHERE run_id=%s AND tenant_id=%s AND user_id=%s "
            "AND (target_tool_name=%s OR target_bindings IS NOT NULL) "
            "ORDER BY COALESCE(decided_at, created_at) DESC",
            (self.run_id, self.identity.tenant_id, self.identity.user_id, tool_name),
        )
        now = datetime.now(UTC)

        # Check batch bindings first for exact tool + args match diagnostics.
        for row in rows:
            bindings = _bindings_from_row(row)
            if bindings is None:
                continue
            batch_items = _batch_items_from_row(row)
            selected = set(
                _normalized_selected_indices(row.get("selected_indices"), len(batch_items))
            )
            matched_bindings = [
                b
                for b in bindings
                if b.get("target_tool_name") == tool_name
                and b.get("target_args_hash") == call_args_hash
            ]
            if matched_bindings:
                if row["status"] == "cancelled":
                    return ControlError(
                        403,
                        "write_confirmation_cancelled",
                        f"用户已取消对批量写入工具 {tool_name} 的确认，禁止执行该写入操作。",
                    )
                if row["status"] == "confirmed":
                    if any(b.get("index") not in selected for b in matched_bindings):
                        return ControlError(
                            403,
                            "write_confirmation_deselected",
                            f"用户在批量确认中取消勾选了该单据，已禁止执行 {tool_name}。",
                        )
                    if all(b.get("consumed_at") is not None for b in matched_bindings):
                        return ControlError(
                            409,
                            "write_confirmation_consumed",
                            f"批量确认中该条 {tool_name} 凭据已执行核销，禁止重复写入。",
                        )
                    if row["expires_at"] <= now:
                        return ControlError(
                            409,
                            "write_confirmation_expired",
                            f"批量写入工具 {tool_name} 的确认凭据已过期，请重新发起确认。",
                        )

        single_rows = [row for row in rows if row.get("target_tool_name") == tool_name]
        exact = [row for row in single_rows if row["target_args_hash"] == call_args_hash]
        if any(row["status"] == "cancelled" for row in exact):
            return ControlError(
                403,
                "write_confirmation_cancelled",
                f"用户已取消对写入工具 {tool_name} 的确认，禁止执行该写入操作。",
            )
        if any(
            row["status"] == "confirmed" and row["execution_consumed_at"] is not None
            for row in exact
        ):
            return ControlError(
                409,
                "write_confirmation_consumed",
                f"写入工具 {tool_name} 的确认凭据已执行核销，禁止重复写入；如需再次执行请重新调用 confirm_action 确认。",
            )
        if any(row["status"] == "confirmed" and row["expires_at"] <= now for row in exact):
            return ControlError(
                409,
                "write_confirmation_expired",
                f"写入工具 {tool_name} 的确认凭据已过期，请重新调用 confirm_action 获取用户确认。",
            )
        has_active_tool_mismatch = any(
            row["status"] == "confirmed"
            and row["execution_consumed_at"] is None
            and row["expires_at"] > now
            and (
                row.get("target_tool_name") == tool_name
                or any(
                    b.get("target_tool_name") == tool_name and b.get("consumed_at") is None
                    for b in (_bindings_from_row(row) or [])
                )
            )
            for row in rows
        )
        if has_active_tool_mismatch:
            return ControlError(
                409,
                "write_confirmation_args_mismatch",
                f"服务端已拦截写入工具 {tool_name}：实际调用参数与用户确认的 target_arguments 不一致，请使用完全一致的参数重新调用 confirm_action 确认。",
            )
        return ControlError(
            403,
            "write_confirmation_required",
            f"服务端已拦截受保护的写入工具 {tool_name}：执行前必须先调用 confirm_action 展示单据卡片并传入 target_tool='{tool_name}' 及完全一致的 target_arguments，待用户点击确认后再调用。",
        )

    async def verify_write_execution(self, tool_name: str, arguments: dict[str, Any]) -> str:
        """Read-only preflight check before opening a remote MCP write session."""
        call_args_hash = args_digest(arguments)
        async with self.store.pool.connection() as conn:
            row = await fetch_one(
                conn,
                "SELECT id FROM action_confirmations "
                "WHERE run_id=%s AND tenant_id=%s AND user_id=%s "
                "AND target_tool_name=%s AND target_args_hash=%s "
                "AND status='confirmed' AND execution_consumed_at IS NULL AND expires_at > now() "
                "ORDER BY decided_at DESC LIMIT 1",
                (
                    self.run_id,
                    self.identity.tenant_id,
                    self.identity.user_id,
                    tool_name,
                    call_args_hash,
                ),
            )
            if row is not None:
                return str(row["id"])
            batch_rows = await fetch_all(
                conn,
                "SELECT id, payload, target_bindings, selected_indices FROM action_confirmations "
                "WHERE run_id=%s AND tenant_id=%s AND user_id=%s "
                "AND status='confirmed' AND target_bindings IS NOT NULL "
                "AND execution_consumed_at IS NULL AND expires_at > now() "
                "ORDER BY decided_at DESC",
                (self.run_id, self.identity.tenant_id, self.identity.user_id),
            )
            for batch in batch_rows:
                bindings = _bindings_from_row(batch)
                if bindings is None:
                    continue
                batch_items = _batch_items_from_row(batch)
                selected = set(
                    _normalized_selected_indices(batch.get("selected_indices"), len(batch_items))
                )
                for b in bindings:
                    if (
                        b.get("index") in selected
                        and b.get("target_tool_name") == tool_name
                        and b.get("target_args_hash") == call_args_hash
                        and b.get("consumed_at") is None
                    ):
                        return f"{batch['id']}:{b['index']}"
            raise await self._diagnose_missing_write_confirmation(conn, tool_name, call_args_hash)

    async def consume_write_execution(self, tool_name: str, arguments: dict[str, Any]) -> str:
        """Atomically consume one confirmed authorization immediately prior to remote write execution."""
        call_args_hash = args_digest(arguments)
        async with self.store.pool.connection() as conn, conn.transaction():
            row = await fetch_one(
                conn,
                "SELECT id FROM action_confirmations "
                "WHERE run_id=%s AND tenant_id=%s AND user_id=%s "
                "AND target_tool_name=%s AND target_args_hash=%s "
                "AND status='confirmed' AND execution_consumed_at IS NULL AND expires_at > now() "
                "ORDER BY decided_at DESC LIMIT 1 FOR UPDATE SKIP LOCKED",
                (
                    self.run_id,
                    self.identity.tenant_id,
                    self.identity.user_id,
                    tool_name,
                    call_args_hash,
                ),
            )
            if row is not None:
                await conn.execute(
                    "UPDATE action_confirmations SET execution_consumed_at=now() WHERE id=%s",
                    (row["id"],),
                )
                return str(row["id"])

            batch_rows = await fetch_all(
                conn,
                "SELECT id, payload, target_bindings, selected_indices FROM action_confirmations "
                "WHERE run_id=%s AND tenant_id=%s AND user_id=%s "
                "AND status='confirmed' AND target_bindings IS NOT NULL "
                "AND execution_consumed_at IS NULL AND expires_at > now() "
                "ORDER BY decided_at DESC FOR UPDATE",
                (self.run_id, self.identity.tenant_id, self.identity.user_id),
            )
            for batch in batch_rows:
                raw_bindings = _bindings_from_row(batch)
                if raw_bindings is None:
                    continue
                batch_items = _batch_items_from_row(batch)
                selected = set(
                    _normalized_selected_indices(batch.get("selected_indices"), len(batch_items))
                )
                updated_bindings: list[dict[str, Any]] = [dict(b) for b in raw_bindings]
                matched_idx: int | None = None
                for b in updated_bindings:
                    raw_index = b.get("index")
                    if (
                        type(raw_index) is int
                        and raw_index in selected
                        and b.get("target_tool_name") == tool_name
                        and b.get("target_args_hash") == call_args_hash
                        and b.get("consumed_at") is None
                    ):
                        b["consumed_at"] = datetime.now(UTC).isoformat()
                        matched_idx = raw_index
                        break
                if matched_idx is not None:
                    all_selected_consumed = all(
                        b.get("consumed_at") is not None
                        for b in updated_bindings
                        if b.get("index") in selected
                    )
                    await conn.execute(
                        "UPDATE action_confirmations SET target_bindings=%s,"
                        "execution_consumed_at=CASE WHEN %s THEN now() ELSE execution_consumed_at END "
                        "WHERE id=%s",
                        (Jsonb(updated_bindings), all_selected_consumed, batch["id"]),
                    )
                    return f"{batch['id']}:{matched_idx}"

            raise await self._diagnose_missing_write_confirmation(conn, tool_name, call_args_hash)


async def decide_confirmation(
    store: ChatStore,
    identity: Identity,
    confirmation_id: str,
    payload: ConfirmationDecision,
    key: str,
) -> dict[str, Any]:
    cleaned_comment = redact(payload.comment.strip()) if payload.comment else ""
    fingerprint = args_digest(
        {
            "decision": payload.decision,
            "comment": cleaned_comment,
            "selected_indices": payload.selected_indices,
        }
    )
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
                "selected_indices": row.get("selected_indices"),
            }
        if row["status"] == "expired" or row["expires_at"] <= datetime.now(UTC):
            raise ControlError(409, "confirmation_expired", "此次单据确认已过期，请重新发起。")
        if row["status"] != "pending" or run["status"] in TERMINAL or run["status"] == "cancelling":
            raise ControlError(409, "confirmation_already_resolved", "单据确认已处理或运行已结束。")

        batch_items = _batch_items_from_row(row)
        effective_selected: list[int] | None = None
        if batch_items and payload.decision == "confirmed":
            if payload.selected_indices is None:
                effective_selected = list(range(len(batch_items)))
            else:
                if not payload.selected_indices:
                    raise ControlError(
                        422, "confirmation_selection_empty", "请至少勾选一条待确认单据。"
                    )
                if any(idx < 0 or idx >= len(batch_items) for idx in payload.selected_indices):
                    raise ControlError(
                        422, "confirmation_selection_invalid", "勾选的单据索引超出有效范围。"
                    )
                effective_selected = payload.selected_indices

        status = payload.decision
        await conn.execute(
            "UPDATE action_confirmations SET status=%s,comment=%s,selected_indices=%s,"
            "decision_key=%s,decision_hash=%s,decided_at=now() WHERE id=%s",
            (
                status,
                cleaned_comment,
                Jsonb(effective_selected) if effective_selected is not None else None,
                key,
                fingerprint,
                confirmation_id,
            ),
        )
        event: dict[str, Any] = {
            "confirmation_id": confirmation_id,
            "run_id": row["run_id"],
            "tool_call_id": row["tool_call_id"],
        }
        if cleaned_comment:
            event["comment"] = cleaned_comment
        if effective_selected is not None:
            event["selected_indices"] = effective_selected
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
            "selected_indices": effective_selected,
        }
