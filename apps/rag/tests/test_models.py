import asyncio
import json
from typing import Any

import httpx2 as httpx
import pytest
from openai import AsyncOpenAI, BadRequestError

from eap_rag.models import ModelClient, ModelResponseError, disable_thinking_extra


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


@pytest.mark.parametrize(
    ("config", "expected"),
    [
        (
            {
                "provider": "deepseek",
                "base_url": "https://proxy.example/v1",
                "model": "deepseek-chat",
            },
            {"thinking": {"type": "disabled"}},
        ),
        (
            {
                "provider": "openai",
                "base_url": "https://api.deepseek.com/v1",
                "model": "deepseek-reasoner",
            },
            {"thinking": {"type": "disabled"}},
        ),
        (
            {
                "provider": "zhipu",
                "base_url": "https://open.bigmodel.cn/api/paas/v4",
                "model": "glm-4v",
            },
            {"thinking": {"type": "disabled"}},
        ),
        (
            {"provider": "zhipu", "base_url": "https://api.z.ai/api/paas/v4", "model": "glm-4.5"},
            {"thinking": {"type": "disabled"}},
        ),
        (
            {"provider": "custom", "base_url": "https://proxy.example/v1", "model": "glm-4.5v"},
            {"thinking": {"type": "disabled"}},
        ),
        (
            {
                "provider": "siliconflow",
                "base_url": "https://api.siliconflow.cn/v1",
                "model": "zai-org/GLM-4.6V",
            },
            {"enable_thinking": False},
        ),
        (
            {
                "provider": "openai",
                "base_url": "https://proxy.example/v1",
                "model": "qwen-vl",
                "disable_thinking": True,
            },
            {"enable_thinking": False},
        ),
        (
            {
                "provider": "openai",
                "base_url": "https://proxy.example/v1",
                "model": "qwen-vl",
                "thinking": False,
            },
            {"enable_thinking": False},
        ),
        (
            {"provider": "openai", "base_url": "https://proxy.example/v1", "model": "gpt-4o"},
            {},
        ),
        (
            {
                "provider": "openai",
                "base_url": "https://api.siliconflow.cn/v1",
                "model": "qwen-vl",
                "extra_body": {"custom": 1},
            },
            {"custom": 1},
        ),
    ],
)
def test_disable_thinking_extra_matches_provider_contract(
    config: dict[str, Any], expected: dict[str, Any]
) -> None:
    assert disable_thinking_extra(config) == expected


def test_bad_request_retries_without_extra_body_and_caches_unsupported_flag() -> None:
    calls: list[dict[str, Any]] = []

    def handle(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        calls.append(body)
        if "enable_thinking" in body:
            return httpx.Response(
                400,
                json={
                    "error": {
                        "message": "Unknown parameter: enable_thinking",
                        "type": "invalid_request_error",
                    }
                },
            )
        return completion("stop", "图中有两个压力表")

    async def scenario() -> None:
        model = ModelClient(
            {
                "provider": "openai",
                "base_url": "https://api.siliconflow.cn/v1",
                "api_key": "offline",
                "model": "qwen-vl",
            },
            {"api.siliconflow.cn"},
        )
        await model.client.close()
        model.client = AsyncOpenAI(
            api_key="offline",
            base_url="https://api.siliconflow.cn/v1",
            http_client=httpx.AsyncClient(transport=httpx.MockTransport(handle)),
        )
        try:
            first = await model.complete("描述图片")
            assert first == "图中有两个压力表"
            assert "enable_thinking" in calls[0]
            assert "enable_thinking" not in calls[1]
            second = await model.complete("再次描述")
            assert second == "图中有两个压力表"
            assert len(calls) == 3
            assert "enable_thinking" not in calls[2]
        finally:
            await model.close()

    asyncio.run(scenario())


def test_bad_request_without_extra_body_propagates_immediately() -> None:
    def handle(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": {"message": "Bad prompt"}})

    async def scenario() -> None:
        model = ModelClient(
            {
                "provider": "openai",
                "base_url": "https://model.example/v1",
                "api_key": "offline",
                "model": "gpt-4o",
            },
            {"model.example"},
        )
        await model.client.close()
        model.client = AsyncOpenAI(
            api_key="offline",
            base_url="https://model.example/v1",
            http_client=httpx.AsyncClient(transport=httpx.MockTransport(handle)),
        )
        try:
            with pytest.raises(BadRequestError):
                await model.complete("测试")
        finally:
            await model.close()

    asyncio.run(scenario())
