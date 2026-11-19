import asyncio
import json
from typing import Any

import httpx2 as httpx
import pytest
from openai import AsyncOpenAI

from eap_rag.models import ModelClient, ModelResponseError


@pytest.mark.parametrize("first_content", ["不完整的实体关系", None])
def test_truncated_output_retries_with_more_tokens_and_discards_partial_content(
    first_content: str | None,
) -> None:
    calls: list[dict[str, Any]] = []

    def handle(request: httpx.Request) -> httpx.Response:
        calls.append(json.loads(request.content))
        truncated = len(calls) == 1
        return completion(
            "length" if truncated else "stop", first_content if truncated else "完整结果"
        )

    async def scenario() -> None:
        model = ModelClient(
            {"base_url": "https://model.example/v1", "api_key": "offline", "model": "any-model"},
            {"model.example"},
        )
        await model.client.close()
        model.client = AsyncOpenAI(
            api_key="offline",
            base_url="https://model.example/v1",
            http_client=httpx.AsyncClient(transport=httpx.MockTransport(handle)),
        )
        try:
            result = await model.complete("提取表格关系", max_tokens=2048)
            assert result == "完整结果"
            assert [call["max_tokens"] for call in calls] == [2048, 4096]
            assert calls[0]["messages"] == calls[1]["messages"]
        finally:
            await model.close()

    asyncio.run(scenario())


@pytest.mark.parametrize(
    ("finish_reason", "content", "error_code", "expected_calls"),
    [
        ("length", "不完整结果", "model_output_truncated", 2),
        ("stop", None, "model_output_empty", 1),
    ],
)
def test_unusable_output_fails_with_a_bounded_safe_error(
    finish_reason: str, content: str | None, error_code: str, expected_calls: int
) -> None:
    budgets: list[int] = []

    def handle(request: httpx.Request) -> httpx.Response:
        budgets.append(json.loads(request.content)["max_tokens"])
        return completion(finish_reason, content)

    async def scenario() -> None:
        model = ModelClient(
            {"base_url": "https://model.example/v1", "api_key": "offline", "model": "any-model"},
            {"model.example"},
        )
        await model.client.close()
        model.client = AsyncOpenAI(
            api_key="offline",
            base_url="https://model.example/v1",
            http_client=httpx.AsyncClient(transport=httpx.MockTransport(handle)),
        )
        try:
            with pytest.raises(ModelResponseError) as captured:
                await model.complete("提取表格关系")
            assert captured.value.code == error_code
            assert len(budgets) == expected_calls
            assert budgets == [4096, 8192][:expected_calls]
            assert "不完整结果" not in str(captured.value)
        finally:
            await model.close()

    asyncio.run(scenario())


def completion(finish_reason: str, content: str | None) -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "id": "offline",
            "object": "chat.completion",
            "created": 0,
            "model": "any-model",
            "choices": [
                {
                    "index": 0,
                    "message": {"role": "assistant", "content": content},
                    "finish_reason": finish_reason,
                }
            ],
        },
    )
