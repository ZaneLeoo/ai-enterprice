import asyncio
import json
from datetime import UTC, datetime

import pytest

from eap_api.events import emit_event, event_sink
from eap_api.tools import calculate, calculator, current_time


@pytest.mark.parametrize(
    ("expression", "expected"), [("(12+8)*3/2", "30"), ("0.1+0.2", "0.3"), ("-2+4", "2")]
)
def test_arithmetic(expression: str, expected: str) -> None:
    assert calculate(expression) == expected


@pytest.mark.parametrize(
    "expression",
    ["__import__('os')", "2**99999", "True+1", "[1]", "1/0", "1e99", "1+" * 101, "abs(-1)"],
)
def test_unsafe_or_excessive_expression(expression: str) -> None:
    with pytest.raises(ValueError):
        calculate(expression)


def test_tool_error_and_fixed_time() -> None:
    assert json.loads(calculator.invoke({"expression": "1/0"}))["error"] == "invalid_expression"
    result = json.loads(current_time("Asia/Shanghai", datetime(2026, 1, 1, tzinfo=UTC)))
    assert result["datetime"] == "2026-01-01T08:00:00+08:00"
    assert "error" in json.loads(current_time("invalid", datetime.now(UTC)))


def test_event_sinks_are_task_local() -> None:
    async def run() -> None:
        async def child(label: str) -> list[str]:
            captured: list[str] = []

            async def sink(kind: str, data: dict[str, object]) -> None:
                captured.append(kind)

            token = event_sink.set(sink)
            try:
                await asyncio.sleep(0)
                await emit_event(label, {})
            finally:
                event_sink.reset(token)
            return captured

        assert await asyncio.gather(child("one"), child("two")) == [["one"], ["two"]]

    asyncio.run(run())
