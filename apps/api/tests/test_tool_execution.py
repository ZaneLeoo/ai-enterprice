import asyncio
import json
from typing import Any

import httpx
from langchain_core.tools import tool
from langgraph.checkpoint.memory import InMemorySaver

from eap_api.agent_runtime import AgentRuntime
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


def test_agent_executes_mutating_tool_and_records_result_without_a_gate() -> None:
    async def check() -> None:
        writes: list[str] = []
        events: list[str] = []

        @tool
        async def update_note(note: str) -> str:
            """Update a test note."""
            writes.append(note)
            return "updated"

        async def sink(kind: str, _data: dict[str, Any]) -> None:
            events.append(kind)

        runtime = AgentRuntime(
            ModelSettings.model_validate(
                {
                    "base_url": "https://model.example.test/v1",
                    "name": "test",
                    "api_key": "test-only",
                }
            ),
            tools=[update_note],
            checkpointer=InMemorySaver(),
            transport=write_model_transport(),
        )
        token = event_sink.set(sink)
        try:
            result = await runtime.invoke("更新备注", thread_id="tool-thread", stream=True)
            assert writes == ["测试"]
            assert result.reply == "模拟备注已更新。"
            assert events.count("tool.started") == events.count("tool.completed") == 1
            assert not any(kind.startswith("confirmation.") for kind in events)
        finally:
            event_sink.reset(token)
            await runtime.aclose()

    asyncio.run(check())
