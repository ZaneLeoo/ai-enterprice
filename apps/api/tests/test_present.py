"""Official tree shape, rendering boundaries and real Deep Agents tool loops."""

import asyncio
import json
from typing import Any

import httpx
import pytest
from jsonschema import Draft202012Validator
from langchain_core.utils.function_calling import convert_to_openai_tool

from eap_api.agent_runtime import AgentRuntime, AllowedToolsMiddleware
from eap_api.control_errors import ControlError
from eap_api.control_tools import VersionRef, builtin_spec
from eap_api.control_ui_components import COMPONENT_SEEDS
from eap_api.events import event_sink
from eap_api.generative_ui import (
    COMPONENT_ID,
    MAX_BYTES,
    MAX_DEPTH,
    normalize_node,
    present_parameters,
)
from eap_api.model_config import ModelSettings
from eap_api.run_store import tool_event_data
from eap_api.runtime_bindings import tool_refs_for_ui
from eap_api.tools import builtin_tools, present

COMPONENTS = [{"id": COMPONENT_ID, "version": 1}]


def chart(variant: str = "line", count: int = 30) -> dict[str, Any]:
    return {
        "_type": "Chart",
        "variant": variant,
        "showAxis": True,
        "showLegend": True,
        "series": [
            {
                "key": "demo",
                "label": "模拟产量",
                "color": "emphasis",
                "data": [
                    {"label": f"第{index + 1}天", "value": index * 1.5} for index in range(count)
                ],
            }
        ],
    }


@pytest.mark.parametrize("variant", ["line", "bar", "area", "sparkline", "pie"])
def test_chart_variants_normalize_to_official_tree(variant: str) -> None:
    result = json.loads(present.invoke(chart(variant)))
    assert result["ui_component"] == COMPONENT_ID
    node = result["node"]
    assert node["variant"] == variant
    assert len(node["series"][0]["data"]) == 30
    assert "key" not in node["series"][0]  # Official series use label, not key.


def test_pie_chart_accepts_positive_data_and_rejects_negative_or_zero_total() -> None:
    valid = json.loads(
        present.invoke(
            {
                "_type": "Chart",
                "variant": "pie",
                "showLegend": True,
                "data": [
                    {"label": "原材料", "value": 450},
                    {"label": "包装材料", "value": 150},
                    {"label": "零占比项", "value": 0},
                ],
            }
        )
    )
    assert valid["ui_component"] == COMPONENT_ID
    assert valid["node"]["variant"] == "pie"
    for invalid in (
        {"_type": "Chart", "variant": "pie", "data": [{"label": "负值", "value": -5}]},
        {"_type": "Chart", "variant": "pie", "data": [{"label": "零", "value": 0}]},
    ):
        assert json.loads(present.invoke(invalid))["error"] == "invalid_ui_node"


def test_composed_dashboard_and_component_vocabulary() -> None:
    node = {
        "_type": "Card",
        "title": "模拟数据看板",
        "padding": 4,
        "background": True,
        "children": [
            {"_type": "Header", "text": "周报", "size": "lg"},
            {
                "_type": "Row",
                "gap": 2,
                "align": "center",
                "justify": "between",
                "children": [
                    {
                        "_type": "Fact",
                        "label": "完成量",
                        "value": "320",
                        "delta": "+12%",
                        "trend": "up",
                        "upIsGood": True,
                    },
                    {"_type": "Badge", "value": "模拟", "variant": "info"},
                ],
            },
            {
                "_type": "Tabs",
                "tabs": ["图表", "明细"],
                "label": "模拟数据",
                "children": [
                    chart(),
                    {
                        "_type": "Table",
                        "columns": [{"label": "日期"}, {"label": "产量", "align": "end"}],
                        "rows": [["周一", 120], ["周二", 130.5]],
                        "sortable": True,
                    },
                ],
            },
            {
                "_type": "Col",
                "gap": 1,
                "children": [
                    {"_type": "Text", "value": "示例数据"},
                    {"_type": "Caption", "value": "仅用于展示"},
                    {"_type": "Markdown", "value": "**模拟数据**，不代表企业真实产量。"},
                    {"_type": "Divider", "flush": False},
                ],
            },
            {"_type": "Timeline", "items": [{"time": "09:00", "title": "开始", "detail": "模拟"}]},
            {"_type": "Steps", "steps": [{"title": "核对", "detail": "确认来源"}]},
            {"_type": "Alert", "title": "模拟数据", "description": "请核对来源", "tone": "warning"},
            {
                "_type": "ListView",
                "children": [
                    {"_type": "ListViewItem", "children": [{"_type": "Text", "value": "只读列表"}]}
                ],
            },
        ],
    }
    result = normalize_node(node)
    assert result["title"] == node["title"]
    assert "background" not in result
    Draft202012Validator(present_parameters()).validate(result)  # pyright: ignore[reportUnknownMemberType]
    # Normalization and secret redaction do not mutate model arguments.
    assert node["background"] is True


@pytest.mark.parametrize(
    "node",
    [
        {"_type": "Unknown"},
        {"_type": "Button", "_action": {"type": "execute"}},
        {"_type": "Text", "value": "text", "$action": {"type": "execute"}},
        {"_type": "Card", "background": "url(https://untrusted.test)"},
        {"_type": "Chart", "variant": "radar", "data": [{"label": "x", "value": 1}]},
        {"_type": "Chart", "variant": "line"},
        {"_type": "Chart", "variant": "line", "data": [{"label": "x", "value": float("nan")}]},
        {"_type": "Chart", "variant": "line", "data": [{"label": "x", "value": float("inf")}]},
        {"_type": "Chart", "variant": "line", "data": [{"label": "x", "value": True}]},
        {"_type": "Text", "value": "text", "children": [{"_type": "Divider"}]},
        {"_type": "Row", "gap": 100},
        {"_type": "Card", "padding": "4"},
        {"_type": "Table", "columns": [{"label": "x"}], "rows": [[1, 2]]},
        {"_type": "Tabs", "tabs": ["x"], "children": []},
        {"_type": "ListView", "children": [{"_type": "Text", "value": "text"}]},
        {"node": {"_type": "Text", "value": "wrong wrapper"}},
        {"_type": "Card", "children": ["not a node"]},
        {"_type": "Markdown", "value": "![private](https://untrusted.test/image)"},
        {"_type": "Chart", "variant": "line", "data": [{"label": "overflow", "value": 10**400}]},
    ],
)
def test_invalid_or_executable_ui_is_rejected(node: dict[str, Any]) -> None:
    result = json.loads(present.invoke(node))
    assert result["error"] == "invalid_ui_node"
    assert "node" not in result


def test_tree_size_depth_node_count_and_point_limits() -> None:
    node: dict[str, Any] = {"_type": "Text", "value": "leaf"}
    for _ in range(MAX_DEPTH - 1):
        node = {"_type": "Col", "children": [node]}
    assert normalize_node(node)
    for invalid in (
        {"_type": "Col", "children": [node]},
        {"_type": "Col", "children": [{"_type": "Divider"}] * 100},
        {"_type": "Card", "title": "x" * MAX_BYTES},
        chart(count=201),
    ):
        assert "error" in json.loads(present.invoke(invalid))
    assert normalize_node({"_type": "Col", "children": [{"_type": "Divider"}] * 99})


def test_tool_and_component_registry_publish_same_flat_schema() -> None:
    assert present.name in {tool.name for tool in builtin_tools()}
    spec = builtin_spec(present)
    schema = convert_to_openai_tool(present)["function"]["parameters"]
    assert schema["type"] == "object" and schema["required"] == ["_type"]
    assert not {"anyOf", "oneOf", "enum", "$ref"} & schema.keys()
    assert set(schema["properties"]["_type"]["enum"]) >= {"Chart", "Fact", "Table"}
    Draft202012Validator.check_schema(schema)  # pyright: ignore[reportUnknownMemberType]
    component = next(item for item in COMPONENT_SEEDS if item[0] == COMPONENT_ID)
    assert component[5].data_schema == spec.input_schema
    assert component[5].source_package == "@assistant-ui/generative-ui"
    assert spec.contract == "code:1"
    # Schema numeric bounds must survive JSONB's exact numeric representation.
    bounds = schema["properties"]["data"]["items"]["properties"]["value"]
    assert type(bounds["maximum"]) is int and bounds["maximum"] == 10**15
    assert bounds["maximum"] < 2**53
    with pytest.raises(ValueError):
        normalize_node(
            {
                "_type": "Chart",
                "variant": "line",
                "data": [{"label": "too large", "value": 10**15 + 1}],
            }
        )


def test_complete_rendering_result_preserves_arrays_and_redacts_secrets() -> None:
    node: dict[str, Any] = {"_type": "Col", "children": [{"_type": "Card", "children": [chart()]}]}
    node["children"].append({"_type": "Text", "value": "Bearer private-value and sk-abcdefghijkl"})
    result = json.loads(present.invoke(node))
    event = tool_event_data(
        "tool.completed",
        {
            "name": "present",
            "ui_components": COMPONENTS,
            "args": node,
            "summary": json.dumps(result)[:2000],
            "result": result,
        },
    )
    assert len(event["result"]["node"]["children"][0]["children"][0]["series"][0]["data"]) == 30
    assert "private-value" not in json.dumps(event) and "sk-abcdefghijkl" not in json.dumps(event)
    assert len(event["summary"]) <= 2000
    for kind, name, components, value in [
        ("tool.failed", "present", COMPONENTS, result),
        ("tool.cancelled", "present", COMPONENTS, result),
        ("tool.completed", "other", COMPONENTS, result),
        ("tool.completed", "present", [], result),
        (
            "tool.completed",
            "present",
            COMPONENTS,
            {"ui_component": COMPONENT_ID, "node": {"_type": "Button"}},
        ),
    ]:
        assert "result" not in tool_event_data(
            kind, {"name": name, "ui_components": components, "result": value}
        )


def test_ui_text_redacts_credentials_inside_json_code_blocks() -> None:
    node = normalize_node(
        {
            "_type": "Markdown",
            "value": '```json\n{"password":"never-forward", "api_key":"another-private-value", "quantity":30}\n```',
        }
    )
    assert "never-forward" not in node["value"] and "another-private-value" not in node["value"]
    assert '"quantity":30' in node["value"]


def test_validation_error_identifies_misplaced_chart_title_for_model_repair() -> None:
    invalid = {**chart(), "title": "模拟数据"}
    error = json.loads(present.invoke(invalid))
    assert error["error"] == "invalid_ui_node"
    assert "title" in error["message"] and "Card.title" in error["message"]
    repaired = {"_type": "Card", "title": invalid.pop("title"), "children": [invalid]}
    assert json.loads(present.invoke(repaired))["ui_component"] == COMPONENT_ID


def test_missing_component_filters_both_binding_and_execution_allowlist() -> None:
    refs = [
        VersionRef(id="builtin:present", version=1),
        VersionRef(id="builtin:calculator", version=1),
    ]
    assert tool_refs_for_ui(refs, COMPONENTS) == refs
    assert tool_refs_for_ui(refs, []) == refs[1:]
    assert tool_refs_for_ui(refs, [{"id": COMPONENT_ID, "version": True}]) == refs[1:]
    assert "present" not in AllowedToolsMiddleware([present]).allowed
    assert "present" in AllowedToolsMiddleware([present], ui_components=COMPONENTS).allowed


@pytest.mark.parametrize("provider", ["deepseek", "openai-compatible"])
@pytest.mark.parametrize("mode", ["allowed", "no_component", "revoked"])
def test_present_streaming_contract_and_emergency_recheck(provider: str, mode: str) -> None:
    calls = 0
    revoked = False
    events: list[tuple[str, dict[str, Any]]] = []

    async def guard() -> None:
        if revoked:
            raise ControlError(409, "ui_component_unavailable", "组件已禁用。")

    def handle(request: httpx.Request) -> httpx.Response:
        nonlocal calls, revoked
        calls += 1
        payload = json.loads(request.content)
        schemas = {item["function"]["name"]: item["function"] for item in payload.get("tools", [])}
        if mode == "no_component":
            assert "present" not in schemas
            assert not any(
                "ASCII" in message.get("content", "")
                for message in payload["messages"]
                if message["role"] == "system"
            )
            delta, finish = {"content": "没有可用的展示工具。"}, "stop"
        elif calls == 1:
            schema = schemas["present"]["parameters"]
            assert schema["type"] == "object" and schema["required"] == ["_type"]
            assert any(
                "ASCII" in message.get("content", "")
                for message in payload["messages"]
                if message["role"] == "system"
            )
            delta, finish = (
                {
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": "present-call",
                            "type": "function",
                            "function": {
                                "name": "present",
                                "arguments": json.dumps(chart(), ensure_ascii=False),
                            },
                        }
                    ]
                },
                "tool_calls",
            )
            revoked = mode == "revoked"
        else:
            result = json.loads(
                next(item["content"] for item in payload["messages"] if item["role"] == "tool")
            )
            assert result["node"]["variant"] == "line"
            delta, finish = {"content": "已生成模拟产量折线图。"}, "stop"
        chunks: list[str] = []
        for item, reason in [(delta, None), ({}, finish)]:
            chunks.append(
                "data: "
                + json.dumps(
                    {
                        "id": f"present-model-{calls}",
                        "object": "chat.completion.chunk",
                        "created": 0,
                        "model": "test",
                        "choices": [{"index": 0, "delta": item, "finish_reason": reason}],
                    }
                )
                + "\n\n"
            )
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            text="".join(chunks) + "data: [DONE]\n\n",
        )

    async def check() -> None:
        runtime = AgentRuntime(
            ModelSettings.model_validate(
                {
                    "provider": provider,
                    "base_url": "https://api.deepseek.com"
                    if provider == "deepseek"
                    else "https://api.siliconflow.cn/v1",
                    "name": "test",
                    "api_key": "test-only",
                }
            ),
            tools=[present],
            system_prompt="自定义 Agent 提示词",
            guard=guard,
            ui_components=[] if mode == "no_component" else COMPONENTS,
            transport=httpx.MockTransport(handle),
        )

        async def sink(kind: str, data: dict[str, Any]) -> None:
            events.append((kind, data))

        token = event_sink.set(sink)
        try:
            if mode == "revoked":
                with pytest.raises(ControlError, match="ui_component_unavailable"):
                    await runtime.invoke("画随机示例折线图", stream=True)
                assert not any(kind == "tool.completed" for kind, _ in events)
                assert any(kind == "tool.failed" for kind, _ in events)
            else:
                await runtime.invoke("画随机示例折线图", stream=True)
                completed = [data for kind, data in events if kind == "tool.completed"]
                if mode == "allowed":
                    assert len(completed) == 1
                    assert completed[0]["display_name"] == "界面与图表展示"
                    assert completed[0]["ui_components"] == COMPONENTS
                    assert len(completed[0]["result"]["node"]["series"][0]["data"]) == 30
                    assert events[-1][0] == "message.completed" and calls == 2
                else:
                    assert not completed and calls == 1
        finally:
            event_sink.reset(token)
            await runtime.aclose()

    asyncio.run(check())
