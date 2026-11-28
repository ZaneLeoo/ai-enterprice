"""5-dimensional LLM token usage, prompt cache hit, and TTFT accumulator for chat runs."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, cast

from langchain_core.messages import AIMessage, AIMessageChunk


def _non_negative_int(value: Any) -> int:
    if isinstance(value, bool):
        return 0
    if isinstance(value, int):
        return max(0, value)
    if isinstance(value, float) and value >= 0:
        return int(value)
    return 0


@dataclass
class UsageDelta:
    input_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    output_tokens: int = 0
    reasoning_tokens: int = 0
    total_tokens: int = 0


def extract_usage_from_message(message: Any) -> UsageDelta | None:
    """Extract normalized 5-dimensional token usage from a LangChain AIMessage or chunk.

    Supports LangChain standardized ``usage_metadata`` (OpenAI / DeepSeek / Anthropic /
    OpenAI-compatible providers) and falls back to ``response_metadata['token_usage']`` /
    ``response_metadata['usage']`` when providers emit raw wire fields such as DeepSeek's
    ``prompt_cache_hit_tokens`` or ``completion_tokens_details.reasoning_tokens``.
    """
    if not isinstance(message, (AIMessage, AIMessageChunk)):
        return None

    usage_meta = getattr(message, "usage_metadata", None)
    resp_meta_raw = getattr(message, "response_metadata", None)
    resp_meta: dict[str, Any] = (
        cast(dict[str, Any], resp_meta_raw) if isinstance(resp_meta_raw, dict) else {}
    )
    raw_token_usage = resp_meta.get("token_usage") or resp_meta.get("usage")
    wire: dict[str, Any] = (
        cast(dict[str, Any], raw_token_usage) if isinstance(raw_token_usage, dict) else {}
    )

    input_tokens = 0
    output_tokens = 0
    total_tokens = 0
    cache_read = 0
    cache_write = 0
    reasoning = 0
    found = False

    if isinstance(usage_meta, dict):
        um = cast(dict[str, Any], usage_meta)
        input_tokens = _non_negative_int(um.get("input_tokens"))
        output_tokens = _non_negative_int(um.get("output_tokens"))
        total_tokens = _non_negative_int(um.get("total_tokens"))
        in_details_raw = um.get("input_token_details")
        if isinstance(in_details_raw, dict):
            in_details = cast(dict[str, Any], in_details_raw)
            cache_read = _non_negative_int(in_details.get("cache_read"))
            cache_write = _non_negative_int(in_details.get("cache_creation"))
        out_details_raw = um.get("output_token_details")
        if isinstance(out_details_raw, dict):
            out_details = cast(dict[str, Any], out_details_raw)
            reasoning = _non_negative_int(out_details.get("reasoning"))
        if input_tokens > 0 or output_tokens > 0 or total_tokens > 0:
            found = True

    if wire:
        if not found:
            input_tokens = _non_negative_int(wire.get("prompt_tokens") or wire.get("input_tokens"))
            output_tokens = _non_negative_int(
                wire.get("completion_tokens") or wire.get("output_tokens")
            )
            total_tokens = _non_negative_int(wire.get("total_tokens"))
            if input_tokens > 0 or output_tokens > 0 or total_tokens > 0:
                found = True

        # Fill provider-specific cache / reasoning fields if LangChain did not already populate them.
        if cache_read == 0:
            prompt_details = wire.get("prompt_tokens_details")
            cached_from_details = (
                _non_negative_int(cast(dict[str, Any], prompt_details).get("cached_tokens"))
                if isinstance(prompt_details, dict)
                else 0
            )
            cache_read = max(
                cached_from_details,
                _non_negative_int(wire.get("prompt_cache_hit_tokens")),
                _non_negative_int(wire.get("cache_read_input_tokens")),
            )
        if cache_write == 0:
            prompt_details = wire.get("prompt_tokens_details")
            created_from_details = (
                _non_negative_int(cast(dict[str, Any], prompt_details).get("cache_creation_tokens"))
                if isinstance(prompt_details, dict)
                else 0
            )
            cache_write = max(
                created_from_details,
                _non_negative_int(wire.get("cache_creation_input_tokens")),
            )
        if reasoning == 0:
            comp_details = wire.get("completion_tokens_details")
            if isinstance(comp_details, dict):
                reasoning = _non_negative_int(
                    cast(dict[str, Any], comp_details).get("reasoning_tokens")
                )

    if not found:
        return None

    # Clamp cache tokens to total input_tokens so cache hit rate never exceeds 100%.
    if cache_read > input_tokens:
        input_tokens = max(input_tokens, cache_read + cache_write)
    if cache_read + cache_write > input_tokens:
        cache_write = max(0, input_tokens - cache_read)
    reasoning = min(reasoning, output_tokens)
    total_tokens = max(total_tokens, input_tokens + output_tokens)

    return UsageDelta(
        input_tokens=input_tokens,
        cache_read_tokens=cache_read,
        cache_write_tokens=cache_write,
        output_tokens=output_tokens,
        reasoning_tokens=reasoning,
        total_tokens=total_tokens,
    )


@dataclass
class RunUsageAccumulator:
    input_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    output_tokens: int = 0
    reasoning_tokens: int = 0
    total_tokens: int = 0
    model_calls: int = 0
    ttft_ms: int | None = None

    def record_call(self, message: Any) -> None:
        self.model_calls += 1
        delta = extract_usage_from_message(message)
        if delta is None:
            return
        self.input_tokens += delta.input_tokens
        self.cache_read_tokens += delta.cache_read_tokens
        self.cache_write_tokens += delta.cache_write_tokens
        self.output_tokens += delta.output_tokens
        self.reasoning_tokens += delta.reasoning_tokens
        self.total_tokens += delta.total_tokens

    def record_ttft(self, elapsed_ms: int) -> None:
        if self.ttft_ms is None and elapsed_ms >= 0:
            self.ttft_ms = elapsed_ms

    @property
    def has_token_usage(self) -> bool:
        return self.total_tokens > 0 or self.input_tokens > 0 or self.output_tokens > 0
