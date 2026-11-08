"""Provider-agnostic model usage extraction and conservative token estimates."""

import json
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


def _first_known(*values: int | None) -> int | None:
    return next((value for value in values if value is not None), None)


def reasoning_text(message: AIMessage) -> str:
    native = message.additional_kwargs.get("reasoning_content")
    if isinstance(native, str):
        return native
    return "".join(
        str(block.get("reasoning", ""))
        for block in message.content_blocks
        if block.get("type") == "reasoning"
    )


def estimate_tokens(text: str) -> int:
    """Use a deliberately conservative provider-neutral estimate for cancellation."""
    ascii_chars = sum(ord(char) < 128 for char in text)
    return max(1, math.ceil(ascii_chars / 4) + len(text) - ascii_chars) if text else 0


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
    input_total = _first_known(
        _integer(usage.get("input_tokens")), _integer(response_usage.get("prompt_tokens"))
    )
    output_total = _first_known(
        _integer(usage.get("output_tokens")), _integer(response_usage.get("completion_tokens"))
    )
    cached_input = (
        _first_known(
            _nested_integer(usage, "input_token_details", "cache_read"),
            _nested_integer(usage, "input_token_details", "cached_tokens"),
            _nested_integer(response_usage, "prompt_tokens_details", "cached_tokens"),
            _integer(response_usage.get("prompt_cache_hit_tokens")),
        )
        or 0
    )
    reasoning = _first_known(
        _nested_integer(usage, "output_token_details", "reasoning"),
        _nested_integer(usage, "output_token_details", "reasoning_tokens"),
        _nested_integer(response_usage, "completion_tokens_details", "reasoning_tokens"),
    )
    estimated_reasoning = estimate_tokens(reasoning_text(message))
    generated = message.text
    if message.tool_calls or message.invalid_tool_calls:
        generated += json.dumps(
            [*message.tool_calls, *message.invalid_tool_calls], ensure_ascii=False
        )
    total_input = (
        input_total if input_total is not None else max(estimate_tokens(input_hint), cached_input)
    )
    total_output = (
        output_total
        if output_total is not None
        else (
            estimate_tokens(generated)
            + (reasoning if reasoning is not None else estimated_reasoning)
        )
    )
    # Output totals from providers already include reasoning. Missing detail is
    # billed as ordinary output rather than inventing an additional token total.
    thought_tokens = (
        min(reasoning or 0, total_output)
        if output_total is not None
        else (reasoning if reasoning is not None else estimated_reasoning)
    )
    return {
        "model_call_id": model_call_id,
        "provider": provider,
        "model": model,
        "input_tokens": max(total_input - cached_input, 0),
        "cached_input_tokens": min(cached_input, total_input),
        "reasoning_tokens": thought_tokens,
        "output_tokens": max(total_output - thought_tokens, 0),
        "is_estimated": input_total is None or output_total is None,
    }
