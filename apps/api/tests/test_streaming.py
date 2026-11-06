import asyncio
import json
from typing import Any

import httpx

from eap_api.agent_runtime import AgentRuntime
from eap_api.events import event_sink
from eap_api.model_config import ModelSettings


def test_model_sse_is_emitted_as_text_deltas() -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        assert json.loads(request.content)["stream"] is True
        chunks = [
            {"role": "assistant", "content": "你"},
            {"content": "好", "reasoning_content": "private-reasoning"},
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
                    {"index": 0, "delta": delta, "finish_reason": "stop" if i == 2 else None}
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
        events: list[dict[str, Any]] = []

        async def sink(kind: str, data: dict[str, Any]) -> None:
            if kind == "message.delta":
                events.append(data)

        token = event_sink.set(sink)
        try:
            result = await runtime.invoke("你好", stream=True)
            assert result.reply == "你好"
            assert "".join(item["text"] for item in events) == "你好"
            assert "private-reasoning" not in json.dumps(events)
        finally:
            event_sink.reset(token)
            await runtime.aclose()

    asyncio.run(check())
