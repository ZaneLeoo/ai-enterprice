"""Unit tests for server-enforced MCP write confirmation guards and single-use consumption."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any, cast

import pytest
from mcp.types import CallToolResult, TextContent
from pydantic import ValidationError

from eap_api.confirmation_contract import (
    MAX_TARGET_ARGS_BYTES,
    ConfirmActionInput,
    compute_target_binding,
    scrub_confirmation_payload,
)
from eap_api.confirmations import ConfirmationService
from eap_api.control_errors import ControlError
from eap_api.control_tools import ToolSpec, VersionRef
from eap_api.mcp_catalog import McpConnection
from eap_api.runtime_bindings import remote_tool
from eap_api.store import ChatStore, Identity
from eap_api.tool_hash import args_digest

BASE_CARD: dict[str, Any] = {
    "action_type": "create",
    "document_type": "采购订单",
    "title": "确认创建采购订单",
    "header_fields": [{"label": "供应商", "value": "深圳华强电子", "emphasis": True}],
}


def _spec() -> ToolSpec:
    return ToolSpec(
        description="Create purchase order",
        input_schema={
            "type": "object",
            "properties": {
                "supplier_code": {"type": "string"},
                "amount": {"type": "number"},
            },
            "required": ["supplier_code", "amount"],
        },
        annotations={"read_only_hint": False, "destructive_hint": False},
        contract="connection:1",
    )


def _connection() -> McpConnection:
    return McpConnection(
        id="dev-mcp",
        url="https://mcp.example.com/api/v1/agent/mcp2",
        version=1,
    )


def test_confirm_action_target_binding_validates_hashes_and_scrubs() -> None:
    args = {"supplier_code": "SUP-001", "amount": 5425.0, "secret_note": "Bearer raw-secret-token"}
    payload = {
        **BASE_CARD,
        "target_tool": "create_purchase_order",
        "target_arguments": args,
    }

    parsed = ConfirmActionInput.model_validate(payload)
    assert parsed.target_tool == "create_purchase_order"
    assert parsed.target_arguments == args

    tool_name, args_hash = compute_target_binding(payload)
    assert tool_name == "create_purchase_order"
    assert args_hash == args_digest(args)

    # Empty target_arguments defaults to {} hash when target_tool is supplied.
    only_tool = {**BASE_CARD, "target_tool": "delete_draft"}
    assert compute_target_binding(only_tool) == ("delete_draft", args_digest({}))
    assert compute_target_binding(BASE_CARD) == (None, None)

    # Scrubbing must strip target_arguments completely so secrets never reach UI/SSE payloads.
    scrubbed = scrub_confirmation_payload(payload)
    assert scrubbed["target_tool"] == "create_purchase_order"
    assert scrubbed["target_arguments"] is None
    assert "raw-secret-token" not in json.dumps(scrubbed, ensure_ascii=False)
    assert "SUP-001" not in json.dumps(scrubbed, ensure_ascii=False)

    # Validation errors on missing target_tool, malformed name, or oversized args.
    with pytest.raises(ValidationError, match="target_tool"):
        ConfirmActionInput.model_validate({**BASE_CARD, "target_arguments": {"x": 1}})

    with pytest.raises(ValidationError):
        ConfirmActionInput.model_validate({**BASE_CARD, "target_tool": "bad tool name!"})

    with pytest.raises(ValidationError, match="上限"):
        ConfirmActionInput.model_validate(
            {
                **BASE_CARD,
                "target_tool": "create_purchase_order",
                "target_arguments": {"blob": "x" * (MAX_TARGET_ARGS_BYTES + 100)},
            }
        )


def test_remote_tool_write_guard_enforces_preflight_and_single_use(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def check() -> None:
        spec = _spec()
        target = _connection()
        ref = VersionRef(id="mcp:dev-mcp:create_purchase_order", version=1)
        identity = Identity("t1", "u1")

        sessions_opened = 0
        remote_calls: list[tuple[str, dict[str, Any]]] = []

        class FakeClient:
            async def call_tool(self, name: str, arguments: dict[str, Any]) -> CallToolResult:
                remote_calls.append((name, dict(arguments)))
                return CallToolResult(
                    is_error=False,
                    content=[TextContent(type="text", text='{"order_no":"PO-100"}')],
                )

        @asynccontextmanager
        async def fake_session(*_args: Any, **_kwargs: Any) -> AsyncGenerator[FakeClient]:
            nonlocal sessions_opened
            sessions_opened += 1
            yield FakeClient()

        async def fake_remote_tools(*_args: Any, **_kwargs: Any) -> dict[str, ToolSpec]:
            return {"create_purchase_order": spec}

        async def noop_guard() -> None:
            return None

        monkeypatch.setattr("eap_api.runtime_bindings.mcp_session", fake_session)
        monkeypatch.setattr("eap_api.runtime_bindings.remote_tools", fake_remote_tools)

        # 1. Unbound / scheduled task (verify_write=None) -> 403 write_confirmation_unavailable
        unbound_tool = remote_tool(
            target,
            "create_purchase_order",
            ref,
            spec.normalized_dump(),
            identity,
            noop_guard,
            requires_confirmation=True,
            verify_write=None,
            consume_write=None,
        )
        with pytest.raises(ControlError) as unbound_exc:
            await unbound_tool.ainvoke({"supplier_code": "S1", "amount": 100})
        assert unbound_exc.value.status == 403
        assert unbound_exc.value.code == "write_confirmation_unavailable"
        assert sessions_opened == 0
        assert remote_calls == []

        # Stateful fake confirmation store for verify/consume lifecycle checks.
        approved_args_hash: str | None = None
        consumed = False
        events: list[str] = []

        async def verify_write(name: str, args: dict[str, Any]) -> str:
            events.append(f"verify:{name}")
            if approved_args_hash is None:
                raise ControlError(403, "write_confirmation_required", "需要先确认")
            if consumed:
                raise ControlError(409, "write_confirmation_consumed", "已核销")
            if args_digest(args) != approved_args_hash:
                raise ControlError(409, "write_confirmation_args_mismatch", "参数不一致")
            return "conf-1"

        async def consume_write(name: str, args: dict[str, Any]) -> str:
            nonlocal consumed
            events.append(f"consume:{name}")
            if consumed:
                raise ControlError(409, "write_confirmation_consumed", "已核销")
            if args_digest(args) != approved_args_hash:
                raise ControlError(409, "write_confirmation_args_mismatch", "参数不一致")
            consumed = True
            return "conf-1"

        guarded_tool = remote_tool(
            target,
            "create_purchase_order",
            ref,
            spec.normalized_dump(),
            identity,
            noop_guard,
            requires_confirmation=True,
            verify_write=verify_write,
            consume_write=consume_write,
        )

        # 2. Direct call without confirmation -> intercepted before opening mcp_session
        with pytest.raises(ControlError) as req_exc:
            await guarded_tool.ainvoke({"supplier_code": "S1", "amount": 100})
        assert req_exc.value.status == 403
        assert req_exc.value.code == "write_confirmation_required"
        assert sessions_opened == 0
        assert remote_calls == []

        # 3. Confirmed for S1/100, then invoked with tampered amount 999 -> intercepted before session
        approved_args_hash = args_digest({"supplier_code": "S1", "amount": 100})
        with pytest.raises(ControlError) as mismatch_exc:
            await guarded_tool.ainvoke({"supplier_code": "S1", "amount": 999})
        assert mismatch_exc.value.status == 409
        assert mismatch_exc.value.code == "write_confirmation_args_mismatch"
        assert sessions_opened == 0
        assert remote_calls == []

        # 4. Confirmed call with matching arguments -> verifies, opens session, consumes, calls once
        result = await guarded_tool.ainvoke({"supplier_code": "S1", "amount": 100})
        assert "PO-100" in result
        assert sessions_opened == 1
        assert remote_calls == [("create_purchase_order", {"supplier_code": "S1", "amount": 100})]
        assert events[-2:] == ["verify:create_purchase_order", "consume:create_purchase_order"]

        # 5. Repeat call reuses nothing -> intercepted at verify without opening mcp_session
        with pytest.raises(ControlError) as repeat_exc:
            await guarded_tool.ainvoke({"supplier_code": "S1", "amount": 100})
        assert repeat_exc.value.status == 409
        assert repeat_exc.value.code == "write_confirmation_consumed"
        assert sessions_opened == 1
        assert len(remote_calls) == 1

    asyncio.run(check())


class _FakeCursor:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self._rows = rows

    async def fetchone(self) -> dict[str, Any] | None:
        return self._rows[0] if self._rows else None

    async def fetchall(self) -> list[dict[str, Any]]:
        return list(self._rows)


class _FakeConn:
    def __init__(self, table: list[dict[str, Any]]) -> None:
        self.table = table

    @asynccontextmanager
    async def transaction(self) -> AsyncGenerator[None]:
        yield

    async def execute(self, query: str, params: tuple[Any, ...] = ()) -> _FakeCursor:
        now = datetime.now(UTC)
        if query.startswith("SELECT id FROM action_confirmations"):
            run_id, tenant_id, user_id, tool_name, args_hash = params
            matches = [
                row
                for row in self.table
                if row["run_id"] == run_id
                and row["tenant_id"] == tenant_id
                and row["user_id"] == user_id
                and row["target_tool_name"] == tool_name
                and row["target_args_hash"] == args_hash
                and row["status"] == "confirmed"
                and row["execution_consumed_at"] is None
                and row["expires_at"] > now
            ]
            matches.sort(
                key=lambda row: row["decided_at"] or datetime.min.replace(tzinfo=UTC),
                reverse=True,
            )
            return _FakeCursor([{"id": matches[0]["id"]}] if matches else [])
        if query.startswith("SELECT id, payload, target_bindings, selected_indices"):
            run_id, tenant_id, user_id = params
            matches = [
                dict(row)
                for row in self.table
                if row["run_id"] == run_id
                and row["tenant_id"] == tenant_id
                and row["user_id"] == user_id
                and row["status"] == "confirmed"
                and row.get("target_bindings") is not None
                and row["execution_consumed_at"] is None
                and row["expires_at"] > now
            ]
            matches.sort(
                key=lambda row: row["decided_at"] or datetime.min.replace(tzinfo=UTC),
                reverse=True,
            )
            return _FakeCursor(matches)
        if query.startswith("SELECT status, target_tool_name, target_args_hash"):
            run_id, tenant_id, user_id, tool_name = params
            matches = [
                dict(row)
                for row in self.table
                if row["run_id"] == run_id
                and row["tenant_id"] == tenant_id
                and row["user_id"] == user_id
                and (
                    row.get("target_tool_name") == tool_name
                    or row.get("target_bindings") is not None
                )
            ]
            matches.sort(
                key=lambda row: row["decided_at"] or row["created_at"],
                reverse=True,
            )
            return _FakeCursor(matches)
        if query.startswith("UPDATE action_confirmations SET execution_consumed_at=now()"):
            (conf_id,) = params
            for row in self.table:
                if row["id"] == conf_id:
                    row["execution_consumed_at"] = now
            return _FakeCursor([])
        raise AssertionError(f"Unexpected SQL in test: {query}")


class _FakePool:
    def __init__(self, table: list[dict[str, Any]]) -> None:
        self.table = table

    @asynccontextmanager
    async def connection(self) -> AsyncGenerator[_FakeConn]:
        yield _FakeConn(self.table)


def test_confirmation_service_verify_and_consume_branches() -> None:
    async def check() -> None:
        table: list[dict[str, Any]] = []
        store = cast(ChatStore, type("FakeStore", (), {"pool": _FakePool(table)})())
        svc = ConfirmationService(store, "run-1", Identity("t1", "u1"))
        args = {"supplier": "SUP-1", "qty": 10}
        other_args = {"supplier": "SUP-1", "qty": 99}
        args_hash = args_digest(args)
        now = datetime.now(UTC)

        # 1. No confirmation row -> write_confirmation_required
        with pytest.raises(ControlError) as exc_req:
            await svc.verify_write_execution("create_po", args)
        assert exc_req.value.code == "write_confirmation_required"

        # 2. Cancelled confirmation -> write_confirmation_cancelled
        table.append(
            {
                "id": "conf-cancelled",
                "run_id": "run-1",
                "tenant_id": "t1",
                "user_id": "u1",
                "target_tool_name": "create_po",
                "target_args_hash": args_hash,
                "status": "cancelled",
                "expires_at": now + timedelta(minutes=5),
                "execution_consumed_at": None,
                "decided_at": now - timedelta(seconds=30),
                "created_at": now - timedelta(seconds=40),
            }
        )
        with pytest.raises(ControlError) as exc_cancel:
            await svc.verify_write_execution("create_po", args)
        assert exc_cancel.value.status == 403
        assert exc_cancel.value.code == "write_confirmation_cancelled"

        # 3. Expired confirmation (without active confirmed row) -> write_confirmation_expired
        table.clear()
        table.append(
            {
                "id": "conf-expired",
                "run_id": "run-1",
                "tenant_id": "t1",
                "user_id": "u1",
                "target_tool_name": "create_po",
                "target_args_hash": args_hash,
                "status": "confirmed",
                "expires_at": now - timedelta(seconds=1),
                "execution_consumed_at": None,
                "decided_at": now - timedelta(minutes=11),
                "created_at": now - timedelta(minutes=12),
            }
        )
        with pytest.raises(ControlError) as exc_exp:
            await svc.verify_write_execution("create_po", args)
        assert exc_exp.value.status == 409
        assert exc_exp.value.code == "write_confirmation_expired"

        # 4. Active confirmed row: args_mismatch vs verify (non-consuming) vs consume vs consumed
        table.clear()
        table.append(
            {
                "id": "conf-ok",
                "run_id": "run-1",
                "tenant_id": "t1",
                "user_id": "u1",
                "target_tool_name": "create_po",
                "target_args_hash": args_hash,
                "status": "confirmed",
                "expires_at": now + timedelta(minutes=5),
                "execution_consumed_at": None,
                "decided_at": now,
                "created_at": now - timedelta(seconds=10),
            }
        )
        with pytest.raises(ControlError) as exc_mismatch:
            await svc.verify_write_execution("create_po", other_args)
        assert exc_mismatch.value.status == 409
        assert exc_mismatch.value.code == "write_confirmation_args_mismatch"

        assert await svc.verify_write_execution("create_po", args) == "conf-ok"
        assert table[0]["execution_consumed_at"] is None

        assert await svc.consume_write_execution("create_po", args) == "conf-ok"
        assert table[0]["execution_consumed_at"] is not None

        with pytest.raises(ControlError) as exc_consumed:
            await svc.consume_write_execution("create_po", args)
        assert exc_consumed.value.status == 409
        assert exc_consumed.value.code == "write_confirmation_consumed"

    asyncio.run(check())
