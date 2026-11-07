import asyncio
from typing import Any

import pytest

from eap_api import process_adapter
from eap_api.process_adapter import ProcessAdapter, ToolFailureState, emit_tool_failure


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
