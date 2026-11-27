"""Tests for governed business data list cards (eap:business-data-card)."""

import json
import math
from typing import Any

import pytest
from jsonschema import Draft202012Validator
from langchain_core.utils.function_calling import convert_to_openai_tool
from pydantic import ValidationError

from eap_api.agent_runtime import AllowedToolsMiddleware
from eap_api.business_data_contract import (
    COMPONENT_ID,
    TOOL_ID,
    TOOL_NAME,
    BusinessDataCardInput,
    business_data_result,
    has_business_data_component,
    present_business_data_tool,
    scrub_business_data_payload,
)
from eap_api.control_tools import VersionRef, builtin_spec
from eap_api.run_store import tool_event_data
from eap_api.runtime_bindings import tool_refs_for_ui
from eap_api.tools import builtin_tools

SAMPLE_PAYLOAD: dict[str, Any] = {
    "title": "本月采购订单执行台账",
    "subtitle": "共 2 笔主单 · 已筛选有效单据",
    "entity_badge": "采购订单",
    "summary_metrics": [
        {"label": "订单笔数", "value": "2 笔", "emphasis": False},
        {"label": "含税总额", "value": "¥38,400.00", "emphasis": True},
    ],
    "columns": [
        {"key": "order_no", "label": "单据号", "align": "start", "priority": "primary"},
        {
            "key": "delivery_date",
            "label": "交期",
            "align": "start",
            "priority": "secondary",
            "combine_under": "order_no",
        },
        {"key": "supplier", "label": "供应商", "align": "start", "priority": "primary"},
        {"key": "amount", "label": "含税金额", "align": "end", "priority": "primary"},
        {"key": "warehouse", "label": "收货仓库", "align": "start", "priority": "secondary"},
    ],
    "rows": [
        {
            "order_no": "PO-20261127-001",
            "delivery_date": "2026-12-05",
            "supplier": "华东精密制造",
            "amount": 36000,
            "warehouse": "一号主仓",
        },
        {
            "order_no": "PO-20261127-002",
            "delivery_date": "2026-12-08",
            "supplier": "深圳精工轴承",
            "amount": 2400.5,
            "warehouse": "二号备品仓",
        },
    ],
    "scope_note": "统计口径：仅含已审核且未关闭的采购订单。",
    "empty_message": "当前筛选条件下无采购订单",
}


def test_business_data_schema_validates_and_normalizes_blank_optionals() -> None:
    parsed = BusinessDataCardInput.model_validate(
        {
            **SAMPLE_PAYLOAD,
            "subtitle": "   ",
            "entity_badge": "",
            "scope_note": "  ",
            "empty_message": "\n",
            "rows": [],
            "columns": [
                {"key": "order_no", "label": "单据号", "combine_under": "   "},
            ],
        }
    )
    assert parsed.subtitle is None
    assert parsed.entity_badge is None
    assert parsed.scope_note is None
    assert parsed.empty_message is None
    assert parsed.columns[0].combine_under is None
    assert parsed.rows == []


@pytest.mark.parametrize(
    "overrides",
    [
        {"extra_field": "forbidden"},
        {
            "columns": [
                {"key": "dup", "label": "列1"},
                {"key": "dup", "label": "列2"},
            ],
            "rows": [],
        },
        {
            "columns": [{"key": "s1", "label": "辅助列", "priority": "secondary"}],
            "rows": [],
        },
        {
            "columns": [
                {"key": "a", "label": "A", "combine_under": "a"},
            ],
            "rows": [],
        },
        {
            "columns": [
                {"key": "a", "label": "A", "priority": "primary"},
                {"key": "b", "label": "B", "combine_under": "missing"},
            ],
            "rows": [],
        },
        {
            "columns": [
                {"key": "a", "label": "A", "priority": "primary"},
                {"key": "b", "label": "B", "priority": "secondary"},
                {"key": "c", "label": "C", "combine_under": "b"},
            ],
            "rows": [],
        },
        {
            "columns": [
                {"key": "a", "label": "A", "priority": "primary"},
                {"key": "b", "label": "B", "priority": "primary", "combine_under": "a"},
                {"key": "c", "label": "C", "combine_under": "b"},
            ],
            "rows": [],
        },
        {"rows": [{"unknown": "val"}]},
        {"rows": [{"order_no": True}]},
        {"rows": [{"amount": math.inf}]},
        {"rows": [{"amount": math.nan}]},
        {"rows": [{"amount": 1e16}]},
        {"rows": [{"supplier": "x" * 301}]},
    ],
)
def test_business_data_schema_rejects_invalid_structures_and_values(
    overrides: dict[str, Any],
) -> None:
    with pytest.raises(ValidationError):
        BusinessDataCardInput.model_validate({**SAMPLE_PAYLOAD, **overrides})


def test_scrub_business_data_payload_redacts_all_text_fields() -> None:
    payload = {
        "title": "明细 api_key=secret-123456",
        "subtitle": "Bearer tokensecret999",
        "entity_badge": "sk-abcdefgh123456",
        "summary_metrics": [
            {"label": "sk-abcdefgh123456", "value": "Bearer supersecret123", "emphasis": True}
        ],
        "columns": [{"key": "col1", "label": "字段 sk-abcdefgh123456"}],
        "rows": [{"col1": "password=mysecretpass"}],
        "scope_note": "口径 access_token=tokensecret999",
        "empty_message": "空提示 Bearer tokensecret999",
    }
    scrubbed = scrub_business_data_payload(payload)
    encoded = json.dumps(scrubbed, ensure_ascii=False)
    assert "secret-123456" not in encoded
    assert "tokensecret999" not in encoded
    assert "sk-abcdefgh123456" not in encoded
    assert "mysecretpass" not in encoded
    assert encoded.count("[redacted]") >= 7


def test_present_business_data_tool_contract_and_result_validation() -> None:
    tool = present_business_data_tool()
    assert tool.name == TOOL_NAME
    assert tool.metadata == {"eap_ui_component": COMPONENT_ID}
    assert TOOL_NAME in {item.name for item in builtin_tools()}

    spec = builtin_spec(tool)
    assert spec.contract == "code:business_data:1"
    Draft202012Validator.check_schema(spec.input_schema)  # pyright: ignore[reportUnknownMemberType]
    openai_schema = convert_to_openai_tool(tool)["function"]["parameters"]
    assert "columns" in openai_schema["properties"]

    raw_output = tool.invoke(SAMPLE_PAYLOAD)
    parsed = json.loads(raw_output)
    assert parsed["ui_component"] == COMPONENT_ID
    assert parsed["data"]["title"] == SAMPLE_PAYLOAD["title"]

    validated = business_data_result(parsed)
    assert validated == parsed

    err_output = json.loads(tool.invoke({**SAMPLE_PAYLOAD, "columns": []}))
    assert err_output["error"] == "invalid_business_data"
    assert business_data_result(
        {"error": "invalid_business_data", "message": "Bearer tokensecret999"}
    ) == {"error": "invalid_business_data", "message": "[redacted]"}

    invalid_results: tuple[Any, ...] = (
        "not-a-dict",
        {"ui_component": "other", "data": {}},
        {"error": ""},
    )
    for bad in invalid_results:
        with pytest.raises(ValueError):
            business_data_result(bad)


def test_business_data_component_gating_and_event_forwarding() -> None:
    assert has_business_data_component([{"id": COMPONENT_ID, "version": 1}]) is True
    assert has_business_data_component([{"id": COMPONENT_ID, "version": True}]) is False
    assert has_business_data_component([{"id": COMPONENT_ID, "version": 0}]) is False
    assert has_business_data_component([{"id": "eap:business-action-card", "version": 1}]) is False

    refs = [
        VersionRef(id="builtin:calculator", version=1),
        VersionRef(id=TOOL_ID, version=1),
    ]
    assert [ref.id for ref in tool_refs_for_ui(refs, [])] == ["builtin:calculator"]
    assert [ref.id for ref in tool_refs_for_ui(refs, [{"id": COMPONENT_ID, "version": 1}])] == [
        "builtin:calculator",
        TOOL_ID,
    ]

    tool = present_business_data_tool()
    assert TOOL_NAME not in AllowedToolsMiddleware([tool]).allowed
    assert (
        TOOL_NAME
        in AllowedToolsMiddleware(
            [tool], ui_components=[{"id": COMPONENT_ID, "version": 1}]
        ).allowed
    )

    valid_result = {"ui_component": COMPONENT_ID, "data": SAMPLE_PAYLOAD}
    stripped = tool_event_data(
        "tool.completed",
        {"tool_call_id": "c1", "name": TOOL_NAME, "ui_components": [], "result": valid_result},
    )
    assert "result" not in stripped

    forwarded = tool_event_data(
        "tool.completed",
        {
            "tool_call_id": "c1",
            "name": TOOL_NAME,
            "ui_components": [{"id": COMPONENT_ID, "version": 1}],
            "result": valid_result,
        },
    )
    assert forwarded["result"]["ui_component"] == COMPONENT_ID
    assert forwarded["result"]["data"]["title"] == SAMPLE_PAYLOAD["title"]
