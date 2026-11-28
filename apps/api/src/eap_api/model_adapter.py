"""Provider adapter boundary for chat model construction.

The Agent runtime receives one LangChain model interface. Provider-specific wire
fields, including DeepSeek's reasoning replay field, stay inside this module.
"""

from typing import Any, cast

import httpx
from langchain_core.language_models import LanguageModelInput
from langchain_core.messages import AIMessage, AIMessageChunk
from langchain_core.outputs import ChatGenerationChunk, ChatResult
from langchain_deepseek import ChatDeepSeek
from langchain_openai import ChatOpenAI

from eap_api.model_config import ModelSettings


class ThinkingDeepSeek(ChatDeepSeek):
    """Keep provider reasoning on assistant turns when a tool loop is replayed."""

    def _get_request_payload(
        self, input_: LanguageModelInput, *, stop: list[str] | None = None, **kwargs: Any
    ) -> dict[str, Any]:
        payload = cast(
            dict[str, Any],
            super()._get_request_payload(input_, stop=stop, **kwargs),  # pyright: ignore[reportUnknownMemberType]
        )
        for message, wire in zip(
            self._convert_input(input_).to_messages(), payload["messages"], strict=True
        ):
            if isinstance(message, AIMessage):
                reasoning = message.additional_kwargs.get("reasoning_content")
                if isinstance(reasoning, str):
                    wire["reasoning_content"] = reasoning
        return payload


class OpenAICompatibleChat(ChatOpenAI):
    """Normalize common OpenAI-compatible extensions at the adapter boundary.

    The runtime only sees LangChain messages. Some compatible gateways return
    reasoning in ``reasoning_content``.
    """

    def _convert_chunk_to_generation_chunk(
        self,
        chunk: dict[str, Any],
        default_chunk_class: type,
        base_generation_info: dict[str, Any] | None,
    ) -> ChatGenerationChunk | None:
        generation = super()._convert_chunk_to_generation_chunk(  # pyright: ignore[reportUnknownMemberType]
            chunk, default_chunk_class, base_generation_info
        )
        if generation is None:
            return None

        choices = cast(list[dict[str, Any]], chunk.get("choices") or [])
        raw_delta = choices[0].get("delta") if choices else None
        delta = cast(dict[str, Any], raw_delta) if isinstance(raw_delta, dict) else None
        message = generation.message
        if isinstance(message, AIMessageChunk):
            if isinstance(delta, dict):
                reasoning = delta.get("reasoning_content") or delta.get("reasoning")
                if isinstance(reasoning, str):
                    message.additional_kwargs["reasoning_content"] = reasoning
            raw_usage = chunk.get("usage")
            if isinstance(raw_usage, dict):
                usage_dict = cast(dict[str, Any], raw_usage)
                cache_hit = usage_dict.get("prompt_cache_hit_tokens")
                if not isinstance(cache_hit, int):
                    cache_hit = usage_dict.get("cache_read_input_tokens")
                cache_write = usage_dict.get("cache_creation_input_tokens")
                if (isinstance(cache_hit, int) and cache_hit > 0) or (
                    isinstance(cache_write, int) and cache_write > 0
                ):
                    um_raw = message.usage_metadata
                    um: dict[str, Any] = (
                        dict(cast(dict[str, Any], um_raw)) if isinstance(um_raw, dict) else {}
                    )
                    in_details_raw = um.get("input_token_details")
                    in_details: dict[str, Any] = (
                        dict(cast(dict[str, Any], in_details_raw))
                        if isinstance(in_details_raw, dict)
                        else {}
                    )
                    if (
                        isinstance(cache_hit, int)
                        and cache_hit > 0
                        and "cache_read" not in in_details
                    ):
                        in_details["cache_read"] = cache_hit
                    if (
                        isinstance(cache_write, int)
                        and cache_write > 0
                        and "cache_creation" not in in_details
                    ):
                        in_details["cache_creation"] = cache_write
                    um["input_token_details"] = in_details
                    message.usage_metadata = cast(Any, um)

        return generation

    def _create_chat_result(
        self, response: Any, generation_info: dict[str, Any] | None = None
    ) -> ChatResult:
        result = super()._create_chat_result(  # pyright: ignore[reportUnknownMemberType]
            response, generation_info
        )
        response_dict = cast(
            dict[str, Any], response if isinstance(response, dict) else response.model_dump()
        )
        choices = cast(list[dict[str, Any]], response_dict.get("choices") or [])
        for generation, choice in zip(result.generations, choices, strict=False):
            raw_value = choice.get("message")
            raw_message = cast(dict[str, Any], raw_value) if isinstance(raw_value, dict) else {}
            reasoning = raw_message.get("reasoning_content") or raw_message.get("reasoning")
            if isinstance(reasoning, str) and isinstance(generation.message, AIMessage):
                generation.message.additional_kwargs["reasoning_content"] = reasoning
        return result


def _thinking_body(settings: ModelSettings) -> dict[str, Any] | None:
    """Translate the semantic thinking switch into endpoint parameters.

    Model names never select an adapter.  Native DeepSeek and SiliconFlow use
    their documented request fields.  Unknown OpenAI-compatible endpoints keep
    the standard request shape until an explicit endpoint profile is added.
    """
    if settings.resolved_provider == "deepseek":
        return {"thinking": {"type": "enabled" if settings.thinking else "disabled"}}
    if settings.base_url.host == "api.siliconflow.cn":
        return {"enable_thinking": settings.thinking}
    return None


def create_chat_model(
    settings: ModelSettings,
    *,
    max_output_tokens: int,
    http_client: httpx.Client,
    http_async_client: httpx.AsyncClient,
) -> Any:
    """Build the provider model behind one stable AgentRuntime boundary."""
    deepseek = settings.resolved_provider == "deepseek"
    model_class = ThinkingDeepSeek if deepseek else OpenAICompatibleChat
    return model_class(
        model=settings.name,
        api_key=settings.api_key,
        base_url=str(settings.base_url),
        timeout=settings.timeout_seconds,
        max_retries=0,
        stream_usage=True,
        max_tokens=max_output_tokens,  # pyright: ignore[reportCallIssue] -- both providers accept this alias
        temperature=settings.temperature,
        http_client=http_client,
        http_async_client=http_async_client,
        use_responses_api=False,
        extra_body=_thinking_body(settings),
        verbose=False,
    )


__all__ = ["OpenAICompatibleChat", "ThinkingDeepSeek", "create_chat_model"]
