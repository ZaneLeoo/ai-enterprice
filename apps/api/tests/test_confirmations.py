import asyncio
import json
from typing import Any

import httpx
import pytest
from langchain_core.tools import tool
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import interrupt

from eap_api.agent_runtime import AgentPaused, AgentRuntime
from eap_api.confirmations import WritePermit, args_digest
from eap_api.events import event_sink
from eap_api.model_config import ModelSettings


def write_model_transport() -> httpx.MockTransport:
    def handle(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        after_tool = any(item["role"] == "tool" for item in payload["messages"])
        delta = (
            {"content": "模拟备注已更新。"}
            if after_tool
            else {
                "tool_calls": [
                    {
                        "index": 0,
                        "id": "write-test-call",
                        "type": "function",
                        "function": {"name": "update_note", "arguments": '{"note":"测试"}'},
                    }
                ]
            }
        )
        body = ""
        for part, finish in [(delta, None), ({}, "stop" if after_tool else "tool_calls")]:
            body += (
                "data: "
                + json.dumps(
                    {
                        "id": "after-write" if after_tool else "before-write",
                        "object": "chat.completion.chunk",
                        "model": "test",
                        "created": 0,
                        "choices": [{"index": 0, "delta": part, "finish_reason": finish}],
                    }
                )
                + "\n\n"
            )
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, text=body + "data: [DONE]\n\n"
        )

    return httpx.MockTransport(handle)


def test_graph_interrupt_does_not_execute_write_and_resumes_same_thread() -> None:
    async def check() -> None:
        writes: list[str] = []
        events: list[str] = []

        @tool
        async def update_note(note: str) -> str:
            """Update a test note."""
            writes.append(note)
            return "updated"

        update_note.metadata = {
            "eap_read_only": False,
            "eap_tool_id": "test-write",
            "eap_tool_version": 1,
        }

        async def gate(call: dict[str, Any], _info: dict[str, Any]) -> WritePermit:
            interrupt({"confirmation_id": "confirm-test"})
            return WritePermit(
                "confirm-test",
                "test-write",
                "test-capability",
                "test-key",
                args_digest(call["args"]),
            )

        async def sink(kind: str, _data: dict[str, Any]) -> None:
            events.append(kind)

        runtime = AgentRuntime(
            ModelSettings.model_validate(
                {"base_url": "https://api.deepseek.com", "name": "test", "api_key": "test-only"}
            ),
            tools=[update_note],
            confirmation_gate=gate,
            checkpointer=InMemorySaver(),
            transport=write_model_transport(),
        )
        token = event_sink.set(sink)
        try:
            with pytest.raises(AgentPaused):
                await runtime.invoke("更新备注", thread_id="same-thread", stream=True)
            assert writes == []
            assert "tool.completed" not in events
            result = await runtime.invoke(
                "更新备注", thread_id="same-thread", stream=True, resume=True
            )
            assert writes == ["测试"]
            assert result.reply == "模拟备注已更新。"
            assert events.count("tool.completed") == 1
        finally:
            event_sink.reset(token)
            await runtime.aclose()

    asyncio.run(check())


def test_write_without_gate_is_denied() -> None:
    async def check() -> None:
        writes: list[str] = []

        @tool
        async def update_note(note: str) -> str:
            """Update a test note."""
            writes.append(note)
            return "updated"

        update_note.metadata = {"eap_read_only": False}
        runtime = AgentRuntime(
            ModelSettings.model_validate(
                {"base_url": "https://api.deepseek.com", "name": "test", "api_key": "test-only"}
            ),
            tools=[update_note],
            transport=write_model_transport(),
        )
        try:
            await runtime.invoke("更新备注", stream=True)
            assert writes == []
        finally:
            await runtime.aclose()

    asyncio.run(check())
