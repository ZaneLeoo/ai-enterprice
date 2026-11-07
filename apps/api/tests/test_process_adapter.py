import asyncio
from typing import Any

import pytest

from eap_api import process_adapter
from eap_api.process_adapter import ProcessAdapter, ToolFailureState, emit_tool_failure


def test_process_adapter_generates_stable_steps_for_non_chinese_or_missing_commentary(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    events: list[tuple[str, dict[str, Any]]] = []

    async def capture(kind: str, data: dict[str, Any]) -> None:
        events.append((kind, data))

    monkeypatch.setattr(process_adapter, "emit_event", capture)
    adapter = ProcessAdapter()
    asyncio.run(
        adapter.before_tools("tool-step", "We need query the tool and reconsider.", ["calculator"])
    )
    asyncio.run(adapter.after_tools("answer-step"))

    assert events == [
        (
            "message.segment.completed",
            {
                "part_id": "tool-step",
                "text": "正在调用计算器获取所需信息。",
                "purpose": "commentary",
                "source": "generated",
                "stage": "before_tool",
            },
        ),
        (
            "message.segment.completed",
            {
                "part_id": "answer-step",
                "text": "正在整理工具返回结果。",
                "purpose": "commentary",
                "source": "generated",
                "stage": "after_tool",
            },
        ),
    ]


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
