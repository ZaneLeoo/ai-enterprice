"""Per-run event sink; concurrent runs never share callbacks or event buffers."""

from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from typing import Any

EventSink = Callable[[str, dict[str, Any]], Awaitable[None]]
event_sink: ContextVar[EventSink | None] = ContextVar("event_sink", default=None)


async def emit_event(kind: str, data: dict[str, Any]) -> None:
    sink = event_sink.get()
    if sink is not None:
        await sink(kind, data)
