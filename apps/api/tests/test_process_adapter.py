import asyncio
from typing import Any

import pytest

from eap_api import process_adapter
from eap_api.process_adapter import (
    TOOL_FAILURE_FALLBACK,
    ProcessAdapter,
    ToolErrorStream,
    ToolFailureState,
    emit_tool_failure,
)


def test_process_adapter_does_not_invent_commentary_for_missing_model_text(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    events: list[tuple[str, dict[str, Any]]] = []

    async def capture(kind: str, data: dict[str, Any]) -> None:
        events.append((kind, data))

    monkeypatch.setattr(process_adapter, "emit_event", capture)
    adapter = ProcessAdapter()
    asyncio.run(adapter.before_tools("tool-step", "We need query the tool and reconsider."))
    assert events == []


def test_process_adapter_prefers_model_text_then_reasoning_first_sentence(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    events: list[tuple[str, dict[str, Any]]] = []

    async def capture(kind: str, data: dict[str, Any]) -> None:
        events.append((kind, data))

    monkeypatch.setattr(process_adapter, "emit_event", capture)
    adapter = ProcessAdapter()
    asyncio.run(adapter.before_tools("text-step", "我先查询工单进度。之后再整理结果。"))
    adapter.observe_reasoning("reason-step", "先确认用户要查询工单。接着会调用工具。")
    asyncio.run(adapter.before_tools("reason-step", ""))

    assert events[0][1]["source"] == "model_commentary"
    assert events[0][1]["text"] == "我先查询工单进度。之后再整理结果。"
    assert events[1][1]["source"] == "reasoning_summary"
    assert events[1][1]["text"] == "先确认用户要查询工单"


def test_process_adapter_emits_first_reasoning_sentence_live_without_duplication(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    events: list[tuple[str, dict[str, Any]]] = []

    async def capture(kind: str, data: dict[str, Any]) -> None:
        events.append((kind, data))

    monkeypatch.setattr(process_adapter, "emit_event", capture)
    adapter = ProcessAdapter()
    adapter.observe_reasoning(
        "live-step",
        "先核对用户需要查询的工单编号与当前状态。接下来调用 MES 工单工具获取实时生产进度并整理。",
    )
    asyncio.run(adapter.maybe_emit_live_reasoning("live-step"))
    asyncio.run(adapter.before_tools("live-step", ""))

    assert len(events) == 1
    assert events[0][1] == {
        "part_id": "live-step:process",
        "text": "先核对用户需要查询的工单编号与当前状态",
        "purpose": "commentary",
        "source": "reasoning_summary",
        "stage": "before_tool",
    }


def test_tool_failure_event_is_terminally_deduplicated(monkeypatch: pytest.MonkeyPatch) -> None:
    events: list[tuple[str, dict[str, Any]]] = []

    async def capture(kind: str, data: dict[str, Any]) -> None:
        events.append((kind, data))

    monkeypatch.setattr(process_adapter, "emit_event", capture)
    state = ToolFailureState()
    info = {"tool_call_id": "calc-1", "name": "calculator", "duration_ms": 9}
    asyncio.run(emit_tool_failure(state, info, '{"error":"invalid_expression"}'))
    asyncio.run(emit_tool_failure(state, info, '{"error":"invalid_expression"}'))

    assert state.has_failure
    assert len(events) == 1
    assert events[0][1]["summary"] == '{"error":"invalid_expression"}'


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (
            '调用失败。\n```json\n{"error":"bad","nested":{"code":1}}\n```\n请重试。',
            "调用失败。\n\n请重试。",
        ),
        ('失败：{"error_code":"bad","message":"包含 } 和 \\" 引号"}请重试。', "失败：请重试。"),
        ('{"error":"bad"}', TOOL_FAILURE_FALLBACK),
        ('成功数据：```json\n{"value":180}\n```', '成功数据：```json\n{"value":180}\n```'),
        ('代码：```python\nprint("test")\n```', '代码：```python\nprint("test")\n```'),
        ("正常的 `行内代码` 与 {花括号}。", "正常的 `行内代码` 与 {花括号}。"),
    ],
)
def test_tool_error_stream_handles_every_character_boundary(text: str, expected: str) -> None:
    for split in range(len(text) + 1):
        stream = ToolErrorStream(True)
        output = stream.feed(text[:split]) + stream.feed(text[split:]) + stream.feed("", final=True)
        assert output == expected
    stream = ToolErrorStream(True)
    assert "".join(stream.feed(char) for char in text) + stream.feed("", final=True) == expected


def test_tool_error_stream_does_not_hold_prose_until_the_model_finishes() -> None:
    stream = ToolErrorStream(True)
    assert stream.feed("调用失败，") == "调用失败，"
    assert stream.feed("请检查参数。\n``") == "请检查参数。\n"
    assert stream.feed('`json\n{"err') == ""
    assert stream.feed('or":"bad"}\n```') == ""
    assert stream.feed("可以重新尝试。") == "可以重新尝试。"
