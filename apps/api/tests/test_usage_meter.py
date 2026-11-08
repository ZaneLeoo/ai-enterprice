import pytest
from langchain_core.messages import AIMessage

from eap_api.usage_meter import model_usage_event


def test_usage_metadata_separates_cache_reasoning_and_output_tokens() -> None:
    event = model_usage_event(
        AIMessage(
            content="结论",
            usage_metadata={
                "input_tokens": 120,
                "output_tokens": 80,
                "total_tokens": 200,
                "input_token_details": {"cache_read": 30},
                "output_token_details": {"reasoning": 20},
            },
        ),
        model_call_id="call-1",
        provider="deepseek",
        model="test-model",
    )
    assert event == {
        "model_call_id": "call-1",
        "provider": "deepseek",
        "model": "test-model",
        "input_tokens": 90,
        "cached_input_tokens": 30,
        "reasoning_tokens": 20,
        "output_tokens": 60,
        "is_estimated": False,
    }


def test_missing_usage_is_estimated_from_input_and_generated_text() -> None:
    event = model_usage_event(
        AIMessage(content="abcd", additional_kwargs={"reasoning_content": "abcdefgh"}),
        model_call_id="call-2",
        provider="openai-compatible",
        model="test-model",
        input_hint="12345678",
    )
    assert event["is_estimated"] is True
    assert event["input_tokens"] == 2
    assert event["reasoning_tokens"] == 2
    assert event["output_tokens"] == 1


@pytest.mark.parametrize("known_input,known_output", [(120, None), (None, 0), (0, 0)])
def test_partial_usage_preserves_known_counts_and_valid_zero(
    known_input: int | None, known_output: int | None
) -> None:
    event = model_usage_event(
        AIMessage(
            content="这段正文可能已缓存",
            response_metadata={
                "token_usage": {
                    "prompt_tokens": known_input,
                    "completion_tokens": known_output,
                    "prompt_cache_hit_tokens": 20 if known_input else 0,
                }
            },
        ),
        model_call_id="partial",
        provider="deepseek",
        model="test",
        input_hint="12345678",
    )
    if known_input is not None:
        assert event["input_tokens"] + event["cached_input_tokens"] == known_input
    if known_output is not None:
        assert event["output_tokens"] == known_output
    assert event["is_estimated"] is (known_input is None or known_output is None)


def test_missing_usage_counts_chinese_reasoning_and_tool_arguments() -> None:
    event = model_usage_event(
        AIMessage(
            content="",
            content_blocks=[{"type": "reasoning", "reasoning": "先查询工单"}],
            tool_calls=[{"id": "call", "name": "lookup", "args": {"id": "工单001"}}],
        ),
        model_call_id="tool-only",
        provider="openai",
        model="test",
        input_hint="你好",
    )
    assert event["input_tokens"] == 2
    assert event["reasoning_tokens"] == 5
    assert event["output_tokens"] > 0
    assert event["is_estimated"] is True
