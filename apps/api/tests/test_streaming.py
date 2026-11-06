import asyncio
import json
from typing import Any

import httpx
import pytest

from eap_api.agent_runtime import AgentRunError, AgentRuntime
from eap_api.events import event_sink
from eap_api.model_config import ModelSettings


@pytest.mark.parametrize("finish_reason", ["stop", "length"])
def test_model_sse_preserves_reasoning_and_authoritative_reply(finish_reason: str) -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        assert json.loads(request.content)["stream"] is True
        chunks = [
            {"role": "assistant", "reasoning_content": "模型"},
            {"reasoning_content": "推理"},
            {"content": "你"},
            {"content": "好"},
            {},
        ]
        body = ""
        for i, delta in enumerate(chunks):
            data = {
                "id": "test-stream",
                "object": "chat.completion.chunk",
                "created": 0,
                "model": "test-model",
                "choices": [
                    {
                        "index": 0,
                        "delta": delta,
                        "finish_reason": finish_reason if i == len(chunks) - 1 else None,
                    }
                ],
            }
            body += "data: " + json.dumps(data) + "\n\n"
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, text=body + "data: [DONE]\n\n"
        )

    async def check() -> None:
        settings = ModelSettings.model_validate(
            {"base_url": "https://api.deepseek.com", "name": "test-model", "api_key": "test-only"}
        )
        runtime = AgentRuntime(settings, transport=httpx.MockTransport(handle))
        events: list[tuple[str, dict[str, Any]]] = []

        async def sink(kind: str, data: dict[str, Any]) -> None:
            events.append((kind, data))

        token = event_sink.set(sink)
        try:
            if finish_reason == "length":
                with pytest.raises(AgentRunError, match="output_limit"):
                    await runtime.invoke("你好", stream=True)
                assert all(kind != "message.completed" for kind, _ in events)
            else:
                result = await runtime.invoke("你好", stream=True)
                assert result.reply == "你好"
                assert events[-1][0] == "message.completed"
                assert events[-1][1]["text"] == "你好"
                assert events[-1][1]["part_id"] == events[-2][1]["part_id"]
            assert (
                "".join(item["text"] for kind, item in events if kind == "message.delta") == "你好"
            )
            assert (
                "".join(item["text"] for kind, item in events if kind == "reasoning.delta")
                == "模型推理"
            )
        finally:
            event_sink.reset(token)
            await runtime.aclose()

    asyncio.run(check())
