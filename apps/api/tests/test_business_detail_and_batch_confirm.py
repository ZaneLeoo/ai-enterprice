"""Unit and integration tests for V2-A3: Business Detail Card, BusinessDataCard v2, and Batch Confirmation."""

from __future__ import annotations

import asyncio
import copy
import json
import math
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any, cast

import pytest
from jsonschema import Draft202012Validator
from psycopg.types.json import Jsonb
from pydantic import ValidationError

from eap_api.agent_runtime import AllowedToolsMiddleware
from eap_api.business_data_contract import (
    BusinessDataCardInput,
    scrub_business_data_payload,
)
from eap_api.business_detail_contract import (
    COMPONENT_ID as DETAIL_COMPONENT_ID,
)
from eap_api.business_detail_contract import (
    TOOL_ID as DETAIL_TOOL_ID,
)
from eap_api.business_detail_contract import (
    TOOL_NAME as DETAIL_TOOL_NAME,
)
from eap_api.business_detail_contract import (
    BusinessDetailCardInput,
    business_detail_result,
    has_business_detail_component,
    present_business_detail_tool,
    scrub_business_detail_payload,
)
from eap_api.confirmation_contract import (
    MAX_BATCH_TARGET_ARGS_BYTES,
    MAX_TARGET_ARGS_BYTES,
    ConfirmActionInput,
    ConfirmationDecision,
    compute_batch_target_bindings,
    compute_target_binding,
    scrub_confirmation_payload,
)
from eap_api.confirmations import ConfirmationService, decide_confirmation
from eap_api.control_errors import ControlError
from eap_api.control_tools import VersionRef, builtin_spec
from eap_api.run_store import tool_event_data
from eap_api.runtime_bindings import tool_refs_for_ui
from eap_api.store import ChatStore, Identity
from eap_api.tool_hash import args_digest
from eap_api.tools import builtin_tools

SAMPLE_DETAIL_PAYLOAD: dict[str, Any] = {
    "document_type": "采购订单",
    "title": "原材料月度采购订单详情",
    "reference_id": "PO-20261128-001",
    "status_label": "执行中",
    "status_tone": "info",
    "subtitle": "华东区原料采购 · 一号主仓收货",
    "progress_steps": [
        {"label": "采购申请", "status": "completed", "detail": "11-24 · 已审批"},
        {"label": "采购订单", "status": "completed", "detail": "11-25 · 已下达"},
        {"label": "采购收货", "status": "active", "detail": "已收 60%"},
        {"label": "采购入库", "status": "pending", "detail": "待质检"},
    ],
    "header_fields": [
        {"label": "供应商", "value": "深圳华强电子有限公司", "emphasis": True},
        {"label": "采购员", "value": "张明"},
        {"label": "单据日期", "value": "2026-11-25"},
    ],
    "tables": [
        {
            "title": "物料明细",
            "columns": [
                {"key": "code", "label": "物料编码", "align": "start"},
                {"key": "name", "label": "物料名称", "align": "start"},
                {"key": "qty", "label": "数量", "align": "end"},
            ],
            "rows": [
                {"code": "MAT-001", "name": "工业传感器", "qty": 100},
                {"code": "MAT-002", "name": "屏蔽线缆", "qty": 50},
            ],
            "totals": [{"label": "明细行小计", "value": "2 项", "emphasis": True}],
        },
        {
            "title": "收货记录",
            "columns": [
                {"key": "receipt_no", "label": "收货单号", "align": "start"},
                {"key": "received_qty", "label": "已收数量", "align": "end"},
            ],
            "rows": [{"receipt_no": "GR-20261126-01", "received_qty": 90}],
        },
    ],
    "footer_totals": [
        {"label": "未税总额", "value": "¥4,800.88"},
        {"label": "含税总额", "value": "¥5,425.00", "emphasis": True},
    ],
    "related_docs": [
        {
            "relation": "上游申请",
            "doc_type": "采购申请单",
            "reference_id": "PR-20261124-008",
            "status": "已转单",
            "summary": "研发备料申请",
        },
        {
            "relation": "下游收货",
            "doc_type": "采购到货单",
            "reference_id": "GR-20261126-01",
            "status": "待入库",
            "prompt": "查看采购到货单 GR-20261126-01 的质检记录",
        },
    ],
    "quick_actions": [
        {"label": "查到货进度", "prompt": "查询 PO-20261128-001 的全部到货记录", "tone": "primary"},
        {"label": "导出核对单", "prompt": "导出 PO-20261128-001 对账单", "tone": "default"},
    ],
    "notes": ["按合同约定分两批交付。"],
}


def test_business_detail_validation_and_blank_normalization() -> None:
    parsed = BusinessDetailCardInput.model_validate(
        {
            **SAMPLE_DETAIL_PAYLOAD,
            "status_label": "   ",
            "subtitle": "",
            "items_title": "\n",
            "progress_steps": [{"label": "下单", "status": "completed", "detail": "   "}],
            "related_docs": [
                {
                    "relation": "上游",
                    "doc_type": "申请单",
                    "reference_id": "PR-1",
                    "status": " ",
                    "summary": "",
                    "prompt": "  ",
                }
            ],
        }
    )
    assert parsed.status_label is None
    assert parsed.subtitle is None
    assert parsed.items_title is None
    assert parsed.progress_steps[0].detail is None
    assert parsed.related_docs[0].status is None
    assert parsed.related_docs[0].summary is None
    assert parsed.related_docs[0].prompt is None


@pytest.mark.parametrize(
    "overrides",
    [
        {"extra_field": "forbidden"},
        {"header_fields": []},
        {
            "columns": [
                {"key": "dup", "label": "列1"},
                {"key": "dup", "label": "列2"},
            ],
            "rows": [],
        },
        {"columns": [], "rows": [{"code": "M1"}]},
        {"columns": [{"key": "code", "label": "编码"}], "rows": [{"unknown_col": "M1"}]},
        {"columns": [{"key": "code", "label": "编码"}], "rows": [{"code": True}]},
        {"columns": [{"key": "qty", "label": "数量"}], "rows": [{"qty": math.inf}]},
        {"columns": [{"key": "qty", "label": "数量"}], "rows": [{"qty": math.nan}]},
        {"columns": [{"key": "qty", "label": "数量"}], "rows": [{"qty": 1e16}]},
        {"columns": [{"key": "code", "label": "编码"}], "rows": [{"code": "x" * 301}]},
        {
            "tables": [
                {
                    "title": "明细",
                    "columns": [{"key": "code", "label": "编码"}],
                    "rows": [{"missing_key": "bad"}],
                }
            ]
        },
        {
            "tables": [
                {
                    "title": "明细",
                    "columns": [
                        {"key": "k", "label": "A"},
                        {"key": "k", "label": "B"},
                    ],
                }
            ]
        },
        {"notes": ["   "]},
        {"notes": ["x" * 301]},
        {
            "columns": [{"key": "c", "label": "C"}],
            "rows": [{"c": "1"}] * 80,
            "tables": [
                {"title": "T1", "columns": [{"key": "c", "label": "C"}], "rows": [{"c": "1"}] * 80},
                {"title": "T2", "columns": [{"key": "c", "label": "C"}], "rows": [{"c": "1"}] * 41},
            ],
        },
    ],
)
def test_business_detail_rejects_invalid_columns_rows_and_limits(
    overrides: dict[str, Any],
) -> None:
    with pytest.raises(ValidationError):
        BusinessDetailCardInput.model_validate({**SAMPLE_DETAIL_PAYLOAD, **overrides})


def test_business_detail_redaction_tool_execution_and_ui_gating() -> None:
    secret_payload: dict[str, Any] = {
        "document_type": "订单 api_key=secret-123456",
        "title": "标题 Bearer tokensecret999",
        "reference_id": "PO-sk-abcdefgh123456",
        "status_label": "password=mysecretpass",
        "subtitle": "access_token=tokensecret999",
        "items_title": "明细 Bearer tokensecret999",
        "progress_steps": [
            {
                "label": "步骤 api_key=secret-123456",
                "status": "completed",
                "detail": "Bearer tokensecret999",
            }
        ],
        "header_fields": [{"label": "sk-abcdefgh123456", "value": "Bearer tokensecret999"}],
        "columns": [{"key": "c1", "label": "列 api_key=secret-123456"}],
        "rows": [{"c1": "password=mysecretpass"}],
        "tables": [
            {
                "title": "子表 Bearer tokensecret999",
                "columns": [{"key": "k1", "label": "sk-abcdefgh123456"}],
                "rows": [{"k1": "api_key=secret-123456"}],
                "totals": [{"label": "小计", "value": "Bearer tokensecret999"}],
            }
        ],
        "footer_totals": [{"label": "合计", "value": "password=mysecretpass"}],
        "related_docs": [
            {
                "relation": "上游 sk-abcdefgh123456",
                "doc_type": "申请 Bearer tokensecret999",
                "reference_id": "PR-api_key=secret-123456",
                "status": "password=mysecretpass",
                "summary": "access_token=tokensecret999",
                "prompt": "查询 Bearer tokensecret999",
            }
        ],
        "quick_actions": [
            {"label": "动作 sk-abcdefgh123456", "prompt": "执行 password=mysecretpass"}
        ],
        "notes": ["备注 Bearer tokensecret999"],
    }
    scrubbed = scrub_business_detail_payload(secret_payload)
    encoded = json.dumps(scrubbed, ensure_ascii=False)
    for leaked in ("secret-123456", "tokensecret999", "sk-abcdefgh123456", "mysecretpass"):
        assert leaked not in encoded
    assert encoded.count("[redacted]") >= 15

    tool = present_business_detail_tool()
    assert tool.name == DETAIL_TOOL_NAME
    assert tool.metadata == {"eap_ui_component": DETAIL_COMPONENT_ID}
    assert DETAIL_TOOL_NAME in {item.name for item in builtin_tools()}

    spec = builtin_spec(tool)
    assert spec.contract == "code:business_detail:1"
    Draft202012Validator.check_schema(spec.input_schema)  # pyright: ignore[reportUnknownMemberType]

    ok_output = json.loads(tool.invoke(SAMPLE_DETAIL_PAYLOAD))
    assert ok_output["ui_component"] == DETAIL_COMPONENT_ID
    assert ok_output["data"]["reference_id"] == "PO-20261128-001"
    assert business_detail_result(ok_output) == ok_output

    err_output = json.loads(tool.invoke({**SAMPLE_DETAIL_PAYLOAD, "header_fields": []}))
    assert err_output["error"] == "invalid_business_detail"
    assert business_detail_result(
        {"error": "invalid_business_detail", "message": "Bearer tokensecret999"}
    ) == {"error": "invalid_business_detail", "message": "[redacted]"}

    bad_results: tuple[Any, ...] = (
        "not-a-dict",
        {"ui_component": "other", "data": {}},
        {"error": ""},
    )
    for bad in bad_results:
        with pytest.raises(ValueError):
            business_detail_result(bad)

    assert has_business_detail_component([{"id": DETAIL_COMPONENT_ID, "version": 1}]) is True
    assert has_business_detail_component([{"id": DETAIL_COMPONENT_ID, "version": 0}]) is False
    assert has_business_detail_component([{"id": DETAIL_COMPONENT_ID, "version": True}]) is False

    refs = [
        VersionRef(id="builtin:calculator", version=1),
        VersionRef(id=DETAIL_TOOL_ID, version=1),
    ]
    assert [ref.id for ref in tool_refs_for_ui(refs, [])] == ["builtin:calculator"]
    assert [
        ref.id for ref in tool_refs_for_ui(refs, [{"id": DETAIL_COMPONENT_ID, "version": 1}])
    ] == ["builtin:calculator", DETAIL_TOOL_ID]

    assert DETAIL_TOOL_NAME not in AllowedToolsMiddleware([tool]).allowed
    assert (
        DETAIL_TOOL_NAME
        in AllowedToolsMiddleware(
            [tool], ui_components=[{"id": DETAIL_COMPONENT_ID, "version": 1}]
        ).allowed
    )

    stripped = tool_event_data(
        "tool.completed",
        {"tool_call_id": "c1", "name": DETAIL_TOOL_NAME, "ui_components": [], "result": ok_output},
    )
    assert "result" not in stripped

    forwarded = tool_event_data(
        "tool.completed",
        {
            "tool_call_id": "c1",
            "name": DETAIL_TOOL_NAME,
            "ui_components": [{"id": DETAIL_COMPONENT_ID, "version": 1}],
            "result": ok_output,
        },
    )
    assert forwarded["result"]["ui_component"] == DETAIL_COMPONENT_ID


def test_business_data_v2_drilldown_row_selection_and_redaction() -> None:
    base = {
        "title": "待审核采购订单",
        "columns": [
            {"key": "order_no", "label": "单据号", "priority": "primary"},
            {"key": "supplier", "label": "供应商", "priority": "primary"},
        ],
        "rows": [{"order_no": "PO-001", "supplier": "华强电子"}],
    }

    valid = BusinessDataCardInput.model_validate(
        {
            **base,
            "drilldown_column": "order_no",
            "drilldown_prompt": "查询订单 {value} 详情",
            "row_selection": {
                "id_column": "order_no",
                "action_label": "批量审核",
                "prompt_template": "批量审核订单：{values}",
                "max_select": 10,
            },
        }
    )
    assert valid.drilldown_column == "order_no"
    assert valid.row_selection is not None
    assert valid.row_selection.id_column == "order_no"
    assert valid.row_selection.max_select == 10

    normalized = BusinessDataCardInput.model_validate(
        {
            **base,
            "drilldown_column": "   ",
            "drilldown_prompt": "",
            "row_selection": {
                "id_column": "order_no",
                "action_label": "批量审核",
                "prompt_template": "   ",
            },
        }
    )
    assert normalized.drilldown_column is None
    assert normalized.drilldown_prompt is None
    assert normalized.row_selection is not None
    assert normalized.row_selection.prompt_template is None

    with pytest.raises(ValidationError, match="drilldown_column"):
        BusinessDataCardInput.model_validate({**base, "drilldown_column": "missing_col"})

    with pytest.raises(ValidationError, match="id_column"):
        BusinessDataCardInput.model_validate(
            {
                **base,
                "row_selection": {"id_column": "missing_id", "action_label": "批量审核"},
            }
        )

    for bad_max in (0, 21, True):
        with pytest.raises(ValidationError):
            BusinessDataCardInput.model_validate(
                {
                    **base,
                    "row_selection": {
                        "id_column": "order_no",
                        "action_label": "批量审核",
                        "max_select": bad_max,
                    },
                }
            )

    scrubbed = scrub_business_data_payload(
        {
            **base,
            "drilldown_column": "order_no",
            "drilldown_prompt": "Bearer tokensecret999 {value}",
            "row_selection": {
                "id_column": "order_no",
                "action_label": "审核 sk-abcdefgh123456",
                "prompt_template": "api_key=secret-123456 {values}",
            },
        }
    )
    encoded = json.dumps(scrubbed, ensure_ascii=False)
    assert "tokensecret999" not in encoded
    assert "sk-abcdefgh123456" not in encoded
    assert "secret-123456" not in encoded


def test_confirm_action_batch_validation_scrubbing_and_bindings() -> None:
    batch_payload: dict[str, Any] = {
        "action_type": "review",
        "document_type": "采购订单",
        "title": "批量审核采购订单",
        "target_tool": "review_purchase_document_v2",
        "batch_items": [
            {
                "reference_id": "PO-001",
                "title": "华强电子采购单 sk-abcdefgh123456",
                "summary": "Bearer tokensecret999",
                "fields": [{"label": "金额", "value": "api_key=secret-123456", "emphasis": True}],
                "target_arguments": {"bill_no": "PO-001", "secret": "raw-arg-secret-1"},
            },
            {
                "reference_id": "PO-002",
                "title": "精密制造采购单",
                "target_tool": "approve_special_order",
                "target_arguments": {"bill_no": "PO-002", "secret": "raw-arg-secret-2"},
            },
        ],
    }

    parsed = ConfirmActionInput.model_validate(batch_payload)
    assert len(parsed.batch_items) == 2
    assert compute_target_binding(batch_payload) == (None, None)

    bindings = compute_batch_target_bindings(batch_payload)
    assert bindings is not None
    assert len(bindings) == 2
    assert bindings[0]["index"] == 0
    assert bindings[0]["target_tool_name"] == "review_purchase_document_v2"
    assert bindings[0]["target_args_hash"] == args_digest(
        {"bill_no": "PO-001", "secret": "raw-arg-secret-1"}
    )
    assert bindings[0]["reference_id"] == "PO-001"
    assert "sk-abcdefgh123456" not in bindings[0]["title"]
    assert bindings[0]["consumed_at"] is None

    assert bindings[1]["index"] == 1
    assert bindings[1]["target_tool_name"] == "approve_special_order"
    assert bindings[1]["target_args_hash"] == args_digest(
        {"bill_no": "PO-002", "secret": "raw-arg-secret-2"}
    )

    scrubbed = scrub_confirmation_payload(batch_payload)
    assert scrubbed["target_arguments"] is None
    assert all(item["target_arguments"] is None for item in scrubbed["batch_items"])
    encoded = json.dumps(scrubbed, ensure_ascii=False)
    for leaked in ("raw-arg-secret-1", "raw-arg-secret-2", "sk-abcdefgh123456", "tokensecret999"):
        assert leaked not in encoded

    # Single-mode payload returns None from compute_batch_target_bindings.
    assert (
        compute_batch_target_bindings(
            {
                "action_type": "create",
                "document_type": "采购订单",
                "title": "单笔创建",
                "header_fields": [{"label": "供应商", "value": "华强"}],
            }
        )
        is None
    )

    # Rejects 1 batch item.
    with pytest.raises(ValidationError, match="至少需要 2 条"):
        ConfirmActionInput.model_validate(
            {**batch_payload, "batch_items": [batch_payload["batch_items"][0]]}
        )

    # Rejects top-level target_arguments in batch mode.
    with pytest.raises(ValidationError, match="分别提供 target_arguments"):
        ConfirmActionInput.model_validate({**batch_payload, "target_arguments": {"bill_no": "X"}})

    # Rejects batch item with target_arguments but no effective target_tool.
    with pytest.raises(ValidationError, match="必须指定 target_tool"):
        ConfirmActionInput.model_validate(
            {
                "action_type": "review",
                "document_type": "采购订单",
                "title": "缺少工具",
                "batch_items": [
                    {"title": "单据 1", "target_arguments": {"bill_no": "PO-1"}},
                    {"title": "单据 2"},
                ],
            }
        )

    # Rejects oversized single-item target_arguments and oversized aggregate batch target_arguments.
    with pytest.raises(ValidationError, match="上限"):
        ConfirmActionInput.model_validate(
            {
                **batch_payload,
                "batch_items": [
                    {"title": "单据 1", "target_arguments": {"blob": "a" * MAX_TARGET_ARGS_BYTES}},
                    {"title": "单据 2", "target_arguments": {"bill_no": "PO-2"}},
                ],
            }
        )

    large_chunk = "x" * (MAX_TARGET_ARGS_BYTES - 100)
    many_items = [
        {"title": f"单据 {i}", "target_arguments": {"blob": large_chunk}}
        for i in range((MAX_BATCH_TARGET_ARGS_BYTES // MAX_TARGET_ARGS_BYTES) + 2)
    ]
    with pytest.raises(ValidationError, match="总大小超出"):
        ConfirmActionInput.model_validate({**batch_payload, "batch_items": many_items})


class _PauseSignal(Exception):
    def __init__(self, confirmation_id: str) -> None:
        super().__init__(confirmation_id)
        self.confirmation_id = confirmation_id


class _FakeCursor:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self._rows = rows

    async def fetchone(self) -> dict[str, Any] | None:
        return self._rows[0] if self._rows else None

    async def fetchall(self) -> list[dict[str, Any]]:
        return list(self._rows)


def _unwrap_param(val: Any) -> Any:
    if isinstance(val, Jsonb):
        return copy.deepcopy(val.obj)
    return copy.deepcopy(val)


class _BatchConfirmDB:
    def __init__(self, run_id: str, tenant_id: str, user_id: str) -> None:
        self.sessions: list[dict[str, Any]] = [
            {"id": "sess-1", "tenant_id": tenant_id, "user_id": user_id}
        ]
        self.runs: list[dict[str, Any]] = [
            {"id": run_id, "session_id": "sess-1", "status": "running", "seq": 0}
        ]
        self.events: list[dict[str, Any]] = []
        self.confirmations: list[dict[str, Any]] = []


class _BatchConfirmConn:
    def __init__(self, db: _BatchConfirmDB) -> None:
        self.db = db

    @asynccontextmanager
    async def transaction(self) -> AsyncGenerator[None]:
        yield

    async def execute(self, query: str, params: tuple[Any, ...] = ()) -> _FakeCursor:
        norm = " ".join(query.split())
        now = datetime.now(UTC)

        if norm.startswith("SELECT r.status FROM chat_runs r JOIN chat_sessions s"):
            run_id, tenant_id, user_id = params
            for r in self.db.runs:
                if r["id"] == run_id and any(
                    s["id"] == r["session_id"]
                    and s["tenant_id"] == tenant_id
                    and s["user_id"] == user_id
                    for s in self.db.sessions
                ):
                    return _FakeCursor([{"status": r["status"]}])
            return _FakeCursor([])

        if norm.startswith("SELECT status FROM chat_runs WHERE id=%s"):
            (run_id,) = params
            return _FakeCursor([{"status": r["status"]} for r in self.db.runs if r["id"] == run_id])

        if norm.startswith("UPDATE chat_runs SET status='waiting_input'"):
            (run_id,) = params
            for r in self.db.runs:
                if r["id"] == run_id:
                    r["status"] = "waiting_input"
            return _FakeCursor([])

        if norm.startswith("UPDATE chat_runs SET seq=seq+1 WHERE id=%s RETURNING seq"):
            (run_id,) = params
            for r in self.db.runs:
                if r["id"] == run_id:
                    r["seq"] += 1
                    return _FakeCursor([{"seq": r["seq"]}])
            return _FakeCursor([])

        if norm.startswith("INSERT INTO chat_run_events"):
            run_id, seq, kind, data = params
            self.db.events.append(
                {"run_id": run_id, "seq": seq, "kind": kind, "data": _unwrap_param(data)}
            )
            return _FakeCursor([])

        if norm.startswith(
            "SELECT * FROM action_confirmations WHERE run_id=%s AND tool_call_id=%s"
        ):
            run_id, call_id = params
            return _FakeCursor(
                [
                    copy.deepcopy(row)
                    for row in self.db.confirmations
                    if row["run_id"] == run_id and row["tool_call_id"] == call_id
                ]
            )

        if norm.startswith("INSERT INTO action_confirmations"):
            (
                conf_id,
                run_id,
                tenant_id,
                user_id,
                call_id,
                args_hash,
                payload,
                target_tool_name,
                target_args_hash,
                target_bindings,
                ttl_seconds,
            ) = params
            row = {
                "id": conf_id,
                "run_id": run_id,
                "tenant_id": tenant_id,
                "user_id": user_id,
                "tool_call_id": call_id,
                "args_hash": args_hash,
                "payload": _unwrap_param(payload),
                "target_tool_name": target_tool_name,
                "target_args_hash": target_args_hash,
                "target_bindings": _unwrap_param(target_bindings),
                "selected_indices": None,
                "status": "pending",
                "comment": "",
                "decision_key": None,
                "decision_hash": None,
                "decided_at": None,
                "consumed_at": None,
                "execution_consumed_at": None,
                "created_at": now,
                "expires_at": now + timedelta(seconds=int(ttl_seconds)),
            }
            self.db.confirmations.append(row)
            return _FakeCursor([copy.deepcopy(row)])

        if norm.startswith(
            "SELECT run_id FROM action_confirmations WHERE id=%s AND tenant_id=%s AND user_id=%s"
        ):
            conf_id, tenant_id, user_id = params
            return _FakeCursor(
                [
                    {"run_id": row["run_id"]}
                    for row in self.db.confirmations
                    if row["id"] == conf_id
                    and row["tenant_id"] == tenant_id
                    and row["user_id"] == user_id
                ]
            )

        if norm.startswith("SELECT * FROM action_confirmations WHERE id=%s"):
            (conf_id,) = params
            return _FakeCursor(
                [copy.deepcopy(row) for row in self.db.confirmations if row["id"] == conf_id]
            )

        if norm.startswith(
            "UPDATE action_confirmations SET status=%s,comment=%s,selected_indices=%s"
        ):
            status, comment, selected_indices, key, fingerprint, conf_id = params
            for row in self.db.confirmations:
                if row["id"] == conf_id:
                    row["status"] = status
                    row["comment"] = comment
                    row["selected_indices"] = _unwrap_param(selected_indices)
                    row["decision_key"] = key
                    row["decision_hash"] = fingerprint
                    row["decided_at"] = now
            return _FakeCursor([])

        if norm.startswith("UPDATE action_confirmations SET consumed_at=now() WHERE id=%s"):
            (conf_id,) = params
            for row in self.db.confirmations:
                if row["id"] == conf_id:
                    row["consumed_at"] = now
            return _FakeCursor([])

        if norm.startswith("SELECT id FROM action_confirmations"):
            run_id, tenant_id, user_id, tool_name, args_hash = params
            matches = [
                row
                for row in self.db.confirmations
                if row["run_id"] == run_id
                and row["tenant_id"] == tenant_id
                and row["user_id"] == user_id
                and row["target_tool_name"] == tool_name
                and row["target_args_hash"] == args_hash
                and row["status"] == "confirmed"
                and row["execution_consumed_at"] is None
                and row["expires_at"] > now
            ]
            return _FakeCursor([{"id": matches[0]["id"]}] if matches else [])

        if norm.startswith("SELECT id, payload, target_bindings, selected_indices"):
            run_id, tenant_id, user_id = params
            matches = [
                copy.deepcopy(row)
                for row in self.db.confirmations
                if row["run_id"] == run_id
                and row["tenant_id"] == tenant_id
                and row["user_id"] == user_id
                and row["status"] == "confirmed"
                and row["target_bindings"] is not None
                and row["execution_consumed_at"] is None
                and row["expires_at"] > now
            ]
            matches.sort(
                key=lambda row: row["decided_at"] or datetime.min.replace(tzinfo=UTC),
                reverse=True,
            )
            return _FakeCursor(matches)

        if norm.startswith("UPDATE action_confirmations SET target_bindings=%s"):
            updated_bindings, all_selected_consumed, conf_id = params
            for row in self.db.confirmations:
                if row["id"] == conf_id:
                    row["target_bindings"] = _unwrap_param(updated_bindings)
                    if all_selected_consumed:
                        row["execution_consumed_at"] = now
            return _FakeCursor([])

        if norm.startswith("SELECT status, target_tool_name, target_args_hash"):
            run_id, tenant_id, user_id, tool_name = params
            matches = [
                copy.deepcopy(row)
                for row in self.db.confirmations
                if row["run_id"] == run_id
                and row["tenant_id"] == tenant_id
                and row["user_id"] == user_id
                and (row["target_tool_name"] == tool_name or row["target_bindings"] is not None)
            ]
            matches.sort(
                key=lambda row: row["decided_at"] or row["created_at"],
                reverse=True,
            )
            return _FakeCursor(matches)

        raise AssertionError(f"Unexpected SQL in batch confirmation test: {norm}")


class _BatchConfirmPool:
    def __init__(self, db: _BatchConfirmDB) -> None:
        self.db = db

    @asynccontextmanager
    async def connection(self) -> AsyncGenerator[_BatchConfirmConn]:
        yield _BatchConfirmConn(self.db)


def test_batch_confirmation_db_lifecycle_and_per_item_write_guard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def check() -> None:
        identity = Identity("t1", "u1")
        db = _BatchConfirmDB("run-batch-1", identity.tenant_id, identity.user_id)
        store = cast(ChatStore, type("FakeStore", (), {"pool": _BatchConfirmPool(db)})())
        svc = ConfirmationService(store, "run-batch-1", identity)

        item0_args = {"bill_no": "PO-001", "action": "review"}
        item1_args = {"bill_no": "PO-002", "action": "review"}
        item2_args = {"bill_no": "PO-003", "action": "review"}
        raw_payload: dict[str, Any] = {
            "action_type": "review",
            "document_type": "采购订单",
            "title": "批量审核 3 笔采购订单",
            "target_tool": "review_purchase_document_v2",
            "batch_items": [
                {"reference_id": "PO-001", "title": "华强电子", "target_arguments": item0_args},
                {"reference_id": "PO-002", "title": "精密制造", "target_arguments": item1_args},
                {"reference_id": "PO-003", "title": "精工轴承", "target_arguments": item2_args},
            ],
        }

        def pause_interrupt(value: dict[str, Any]) -> None:
            raise _PauseSignal(str(value["confirmation_id"]))

        monkeypatch.setattr("eap_api.confirmations.interrupt", pause_interrupt)

        # 1. Request pauses run and persists target_bindings with 3 items.
        with pytest.raises(_PauseSignal) as pause_exc:
            await svc.request("call-batch-1", raw_payload)
        confirmation_id = pause_exc.value.confirmation_id
        assert len(db.confirmations) == 1
        assert db.runs[0]["status"] == "waiting_input"
        assert len(db.confirmations[0]["target_bindings"]) == 3

        # 2. Empty selection fails with 422 confirmation_selection_empty.
        with pytest.raises(ControlError) as empty_exc:
            await decide_confirmation(
                store,
                identity,
                confirmation_id,
                ConfirmationDecision(decision="confirmed", selected_indices=[]),
                key="key-empty",
            )
        assert empty_exc.value.status == 422
        assert empty_exc.value.code == "confirmation_selection_empty"

        # 3. Out-of-range selection fails with 422 confirmation_selection_invalid.
        with pytest.raises(ControlError) as invalid_exc:
            await decide_confirmation(
                store,
                identity,
                confirmation_id,
                ConfirmationDecision(decision="confirmed", selected_indices=[0, 5]),
                key="key-invalid",
            )
        assert invalid_exc.value.status == 422
        assert invalid_exc.value.code == "confirmation_selection_invalid"

        # 4. Confirm with selected_indices=[0, 2] (deselecting item 1).
        decision = await decide_confirmation(
            store,
            identity,
            confirmation_id,
            ConfirmationDecision(
                decision="confirmed",
                comment="跳过第2条",
                selected_indices=[0, 2],
            ),
            key="key-confirm",
        )
        assert decision["status"] == "confirmed"
        assert decision["selected_indices"] == [0, 2]

        # 5. Resume request returns selected_indices & approved_references.
        def noop_interrupt(value: dict[str, Any]) -> dict[str, Any]:
            return value

        db.runs[0]["status"] = "running"
        monkeypatch.setattr("eap_api.confirmations.interrupt", noop_interrupt)
        resumed = await svc.request("call-batch-1", raw_payload)
        assert resumed["status"] == "confirmed"
        assert resumed["selected_indices"] == [0, 2]
        assert resumed["approved_references"] == ["PO-001", "PO-003"]

        # 6. Deselected item 1 raises 403 write_confirmation_deselected.
        with pytest.raises(ControlError) as desel_exc:
            await svc.verify_write_execution("review_purchase_document_v2", item1_args)
        assert desel_exc.value.status == 403
        assert desel_exc.value.code == "write_confirmation_deselected"

        # 7. Tampered args while active unconsumed items exist raises 409 write_confirmation_args_mismatch.
        with pytest.raises(ControlError) as mismatch_exc:
            await svc.verify_write_execution(
                "review_purchase_document_v2", {"bill_no": "PO-001", "action": "tampered"}
            )
        assert mismatch_exc.value.status == 409
        assert mismatch_exc.value.code == "write_confirmation_args_mismatch"

        # 8. Verify + consume succeed once for item 0.
        assert (
            await svc.verify_write_execution("review_purchase_document_v2", item0_args)
            == f"{confirmation_id}:0"
        )
        assert (
            await svc.consume_write_execution("review_purchase_document_v2", item0_args)
            == f"{confirmation_id}:0"
        )
        assert db.confirmations[0]["execution_consumed_at"] is None

        # 9. Duplicate consumption of item 0 raises 409 write_confirmation_consumed.
        with pytest.raises(ControlError) as dup_exc:
            await svc.consume_write_execution("review_purchase_document_v2", item0_args)
        assert dup_exc.value.status == 409
        assert dup_exc.value.code == "write_confirmation_consumed"

        # 10. Verify + consume succeed once for item 2, then marks whole row consumed.
        assert (
            await svc.verify_write_execution("review_purchase_document_v2", item2_args)
            == f"{confirmation_id}:2"
        )
        assert (
            await svc.consume_write_execution("review_purchase_document_v2", item2_args)
            == f"{confirmation_id}:2"
        )
        assert db.confirmations[0]["execution_consumed_at"] is not None

    asyncio.run(check())
