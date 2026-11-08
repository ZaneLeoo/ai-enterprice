"""Provider-agnostic model usage extraction and conservative token estimates."""

import math
from collections.abc import Mapping
from typing import Any, cast

from langchain_core.messages import AIMessage


def _integer(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return max(value, 0)
    if isinstance(value, float) and math.isfinite(value):
        return max(round(value), 0)
    return None


def _nested_integer(container: object, *keys: str) -> int | None:
    current: object = container
    for key in keys:
        if not isinstance(current, Mapping):
            return None
        current = cast(Mapping[str, Any], current).get(key)
    return _integer(current)


def estimate_tokens(text: str) -> int:
    """Use a deliberately conservative provider-neutral estimate for cancellation."""
    return max(1, math.ceil(len(text) / 4)) if text else 0


def _usage_metadata(message: AIMessage) -> Mapping[str, Any]:
    value = message.usage_metadata
    return {} if value is None else value


def _response_usage(message: AIMessage) -> Mapping[str, Any]:
    metadata = cast(Mapping[str, Any], message.response_metadata)
    usage = metadata.get("token_usage") or metadata.get("usage")
    return cast(Mapping[str, Any], usage) if isinstance(usage, Mapping) else {}


def model_usage_event(
    message: AIMessage,
    *,
    model_call_id: str,
    provider: str,
    model: str,
    input_hint: str = "",
) -> dict[str, Any]:
    """Normalize LangChain/provider usage into the stable EAP event contract."""
    usage = _usage_metadata(message)
    response_usage = _response_usage(message)
    input_total = _integer(usage.get("input_tokens")) or _integer(
        response_usage.get("prompt_tokens")
    )
    output_total = _integer(usage.get("output_tokens")) or _integer(
        response_usage.get("completion_tokens")
    )
    cached_input = (
        _nested_integer(usage, "input_token_details", "cache_read")
        or _nested_integer(usage, "input_token_details", "cached_tokens")
        or _nested_integer(response_usage, "prompt_tokens_details", "cached_tokens")
        or 0
    )
    reasoning = (
        _nested_integer(usage, "output_token_details", "reasoning")
        or _nested_integer(usage, "output_token_details", "reasoning_tokens")
        or _nested_integer(response_usage, "completion_tokens_details", "reasoning_tokens")
        or 0
    )

    has_provider_usage = input_total is not None or output_total is not None
    if has_provider_usage:
        total_input = input_total or 0
        total_output = output_total or 0
        return {
            "model_call_id": model_call_id,
            "provider": provider,
            "model": model,
            "input_tokens": max(total_input - cached_input, 0),
            "cached_input_tokens": min(cached_input, total_input),
            "reasoning_tokens": min(reasoning, total_output),
            "output_tokens": max(total_output - reasoning, 0),
            "is_estimated": False,
        }

    reasoning_text = message.additional_kwargs.get("reasoning_content")
    reasoning_chars = reasoning_text if isinstance(reasoning_text, str) else ""
    output_text = str(message.text)
    estimated_input = estimate_tokens(input_hint)
    estimated_reasoning = estimate_tokens(reasoning_chars)
    estimated_output = estimate_tokens(output_text)
    return {
        "model_call_id": model_call_id,
        "provider": provider,
        "model": model,
        "input_tokens": estimated_input,
        "cached_input_tokens": 0,
        "reasoning_tokens": estimated_reasoning,
        "output_tokens": estimated_output,
        "is_estimated": True,
    }
