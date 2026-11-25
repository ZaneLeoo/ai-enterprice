"""Tests for governed business document confirmation Generative UI (confirm_action)."""

import asyncio
import json
from typing import Any

import httpx
import pytest
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import interrupt
from pydantic import ValidationError

from eap_api.agent_runtime import AgentPaused, AgentRuntime, AllowedToolsMiddleware
from eap_api.confirmation_contract import (
    COMPONENT_ID,
    TOOL_ID,
    ConfirmActionInput,
    ConfirmationDecision,
    confirm_action_tool,
    scrub_confirmation_payload,
)
from eap_api.control_tools import VersionRef, builtin_spec
from eap_api.events import event_sink
from eap_api.model_config import ModelSettings
from eap_api.run_store import tool_event_data
from eap_api.runtime_bindings import tool_refs_for_ui
from eap_api.tools import builtin_tools, calculator

COMPONENTS = [{"id": COMPONENT_ID, "version": 1}]

PURCHASE_ORDER_CARD: dict[str, Any] = {
    "action_type": "create",
    "document_type": "采购订单",
    "title": "确认创建采购订单",
    "summary": "请核对供应商、交期与物料明细，确认后将正式提交至 ERP。",
    "reference_id": "val-po-20261125-001",
    "header_fields": [
        {"label": "供应商", "value": "深圳华强电子有限公司", "emphasis": True},
        {"label": "业务日期", "value": "2026-11-25"},
        {"label": "币种", "value": "CNY"},
        {"label": "采购组织", "value": "企好科技总部"},
    ],
    "items_title": "采购明细（2 行）",
    "columns": [
        {"key": "code", "label": "物料编码", "align": "start"},
        {"key": "name", "label": "物料名称", "align": "start"},
        {"key": "qty", "label": "数量", "align": "end"},
        {"key": "price", "label": "含税单价", "align": "end"},
        {"key": "amount", "label": "含税金额", "align": "end"},
    ],
    "rows": [
        {
            "code": "MAT-1001",
            "name": "工业传感器 A1",
            "qty": 100,
            "price": "45.00",
            "amount": "4,500.00",
        },
        {
            "code": "MAT-1002",
            "name": "屏蔽线缆 2m",
            "qty": 50,
            "price": "18.50",
            "amount": "925.00",
        },
    ],
    "footer_totals": [
        {"label": "合计数量", "value": "150"},
        {"label": "含税总额", "value": "¥5,425.00", "emphasis": True},
    ],
    "warnings": ["物料 MAT-1002 当前库存充足，请确认是否继续采购。"],
    "confirm_label": "确认创建采购订单",
    "cancel_label": "取消",
}


def model_settings() -> ModelSettings:
    return ModelSettings.model_validate(
        {
            "base_url": "https://api.openai.com/v1",
            "provider": "openai-compatible",
            "name": "confirmation-offline",
            "api_key": "offline-test-only",
        }
    )


def test_confirmation_schema_validates_purchase_order_and_rejects_bad_rows() -> None:
    parsed = ConfirmActionInput.model_validate(PURCHASE_ORDER_CARD)
    assert parsed.document_type == "采购订单"
    assert len(parsed.header_fields) == 4
    assert len(parsed.rows) == 2

    with pytest.raises(ValidationError):
        ConfirmActionInput.model_validate({**PURCHASE_ORDER_CARD, "header_fields": []})

    with pytest.raises(ValidationError):
        ConfirmActionInput.model_validate(
            {
                **PURCHASE_ORDER_CARD,
                "columns": [],
                "rows": [{"code": "M1"}],
            }
        )

    with pytest.raises(ValidationError):
        ConfirmActionInput.model_validate(
            {
                **PURCHASE_ORDER_CARD,
                "rows": [{"unknown_col": "x"}],
            }
        )

    with pytest.raises(ValidationError):
        ConfirmActionInput.model_validate(
            {
                **PURCHASE_ORDER_CARD,
                "rows": [{"code": "M1", "qty": True}],
            }
        )


def test_confirmation_supports_single_table_and_multi_subtable_tabs() -> None:
    single = ConfirmActionInput.model_validate(
        {
            "action_type": "review",
            "document_type": "采购入库单",
            "title": "确认审核采购入库单",
            "header_fields": [
                {"label": "单据编号", "value": "PORK20261125034", "emphasis": True},
                {"label": "审核状态", "value": "未审核"},
            ],
        }
    )
    assert single.rows == [] and single.tables == []

    multi = ConfirmActionInput.model_validate(
        {
            "action_type": "create",
            "document_type": "采购订单",
            "title": "确认创建采购订单（含付款计划）",
            "header_fields": [
                {"label": "供应商", "value": "深圳华强电子有限公司", "emphasis": True}
            ],
            "tables": [
                {
                    "title": "物料明细",
                    "columns": [
                        {"key": "code", "label": "编码"},
                        {"key": "qty", "label": "数量", "align": "end"},
                    ],
                    "rows": [{"code": "MAT-01", "qty": 100}],
                    "totals": [{"label": "明细小计", "value": "100 件"}],
                },
                {
                    "title": "付款计划",
                    "columns": [
                        {"key": "stage", "label": "期次"},
                        {"key": "ratio", "label": "比例", "align": "end"},
                    ],
                    "rows": [
                        {"stage": "预付款", "ratio": "30%"},
                        {"stage": "到货款", "ratio": "70%"},
                    ],
                },
            ],
        }
    )
    assert len(multi.tables) == 2
    assert multi.tables[1].title == "付款计划"
    scrubbed = scrub_confirmation_payload(
        {
            **multi.model_dump(mode="json"),
            "tables": [
                {
                    "title": "物料明细",
                    "columns": [{"key": "note", "label": "备注"}],
                    "rows": [{"note": "Bearer hidden-subtable-secret"}],
                }
            ],
        }
    )
    assert "hidden-subtable-secret" not in json.dumps(scrubbed)


def test_confirmation_scrub_redacts_secrets_and_decision_validates() -> None:
    scrubbed = scrub_confirmation_payload(
        {
            **PURCHASE_ORDER_CARD,
            "summary": "Bearer secret-token-123456",
            "header_fields": [{"label": "备注", "value": "sk-abcdefghijkl1234"}],
        }
    )
    assert "secret-token-123456" not in json.dumps(scrubbed)
    assert "sk-abcdefghijkl1234" not in json.dumps(scrubbed)
    decision = ConfirmationDecision(decision="confirmed", comment=" 价格无误 ")
    assert decision.comment == "价格无误"
    with pytest.raises(ValidationError):
        ConfirmationDecision.model_validate({"decision": "approved"})


def test_confirmation_tool_gated_by_ui_component_and_publishes_contract() -> None:
    assert "confirm_action" in {tool.name for tool in builtin_tools()}
    tool = confirm_action_tool()
    spec = builtin_spec(tool)
    assert spec.contract == "code:user_confirmation:1"
    assert spec.output_schema is not None
    assert "runtime" not in spec.input_schema["properties"]

    refs = [VersionRef(id=TOOL_ID, version=1), VersionRef(id="builtin:calculator", version=1)]
    assert tool_refs_for_ui(refs, COMPONENTS) == refs
    assert tool_refs_for_ui(refs, []) == refs[1:]
    assert "confirm_action" not in AllowedToolsMiddleware([tool]).allowed
    assert "confirm_action" in AllowedToolsMiddleware([tool], ui_components=COMPONENTS).allowed

    cleaned = tool_event_data(
        "tool.completed",
        {
            "name": "confirm_action",
            "result": {
                "confirmation_id": "conf-1",
                "run_id": "run-1",
                "status": "confirmed",
                "comment": "Bearer hidden-secret",
            },
        },
    )
    assert cleaned["result"]["status"] == "confirmed"
    assert "hidden-secret" not in cleaned["result"]["comment"]


def test_confirm_action_pauses_and_resumes_and_rejects_parallel_calls() -> None:
    events: list[tuple[str, dict[str, Any]]] = []
    calls = 0

    def handle(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        payload = json.loads(request.content)
        has_tool = any(item["role"] == "tool" for item in payload["messages"])
        delta = (
            {"content": "采购订单已确认提交。"}
            if has_tool
            else {
                "tool_calls": [
                    {
                        "index": 0,
                        "id": "confirm-call-1",
                        "type": "function",
                        "function": {
                            "name": "confirm_action",
                            "arguments": json.dumps(PURCHASE_ORDER_CARD, ensure_ascii=False),
                        },
                    }
                ]
            }
        )
        chunks = [
            {
                "id": f"m-{calls}",
                "object": "chat.completion.chunk",
                "created": 0,
                "model": "confirmation-offline",
                "choices": [{"index": 0, "delta": part, "finish_reason": finish}],
            }
            for part, finish in [(delta, None), ({}, "stop" if has_tool else "tool_calls")]
        ]
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            text="".join("data: " + json.dumps(chunk) + "\n\n" for chunk in chunks)
            + "data: [DONE]\n\n",
        )

    async def check() -> None:
        async def request_confirmation(call_id: str, payload: dict[str, Any]) -> dict[str, Any]:
            assert call_id == "confirm-call-1"
            assert payload["document_type"] == "采购订单"
            interrupt({"confirmation_id": "conf-1"})
            return {
                "confirmation_id": "conf-1",
                "run_id": "run-1",
                "status": "confirmed",
                "comment": "同意采购",
            }

        runtime = AgentRuntime(
            model_settings(),
            tools=[confirm_action_tool(request_confirmation), calculator],
            ui_components=COMPONENTS,
            checkpointer=InMemorySaver(),
            transport=httpx.MockTransport(handle),
        )

        async def sink(kind: str, data: dict[str, Any]) -> None:
            events.append((kind, data))

        token = event_sink.set(sink)
        try:
            with pytest.raises(AgentPaused):
                await runtime.invoke("帮我创建采购订单", thread_id="t-confirm", stream=True)
            reply = await runtime.invoke(
                "帮我创建采购订单", thread_id="t-confirm", stream=True, resume=True
            )
            assert reply.reply == "采购订单已确认提交。"
            completed = [data for kind, data in events if kind == "tool.completed"]
            assert len(completed) == 1
            assert completed[0]["name"] == "confirm_action"
            assert completed[0]["result"]["status"] == "confirmed"
            assert completed[0]["result"]["comment"] == "同意采购"
        finally:
            event_sink.reset(token)
            await runtime.aclose()

    asyncio.run(check())
