"""Provider adapter boundary for chat model construction.

The Agent runtime receives one LangChain model interface. Provider-specific wire
fields, including DeepSeek's reasoning replay field, stay inside this module.
"""

from typing import Any, cast

import httpx
from langchain_core.language_models import LanguageModelInput
from langchain_core.messages import AIMessage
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


def create_chat_model(
    settings: ModelSettings,
    *,
    max_output_tokens: int,
    http_client: httpx.Client,
    http_async_client: httpx.AsyncClient,
) -> Any:
    """Build the provider model behind one stable AgentRuntime boundary."""
    deepseek = settings.resolved_provider == "deepseek"
    model_class = ThinkingDeepSeek if deepseek else ChatOpenAI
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
        extra_body={"thinking": {"type": "enabled" if settings.thinking else "disabled"}}
        if deepseek
        else None,
        verbose=False,
    )


__all__ = ["ThinkingDeepSeek", "create_chat_model"]
