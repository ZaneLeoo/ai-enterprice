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
