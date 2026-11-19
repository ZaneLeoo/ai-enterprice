"""Offline protocol and credential-boundary tests, not live model acceptance."""

import asyncio
import json
import os
from pathlib import Path

import httpx
import pytest
from langchain_core.messages import AIMessageChunk
from pydantic import ValidationError

from eap_api.model_adapter import create_chat_model
from eap_api.model_check import main
from eap_api.model_config import ModelConfigurationError, ModelSettings, load_model_settings
from eap_api.model_probe import ModelProbeError, ProbeErrorCode, discover_models, probe_model

TEST_KEY = "offline-test-credential"


@pytest.fixture(autouse=True)
def clean_model_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    # Never let developer credentials reach tests or affect their outcomes.
    for key in os.environ:
        if key.upper().startswith("EAP_MODEL_"):
            monkeypatch.delenv(key)


@pytest.fixture
def settings(monkeypatch: pytest.MonkeyPatch) -> ModelSettings:
    monkeypatch.setenv("EAP_MODEL_BASE_URL", "https://model.example.invalid/v1/")
    monkeypatch.setenv("EAP_MODEL_NAME", "test-model")
    monkeypatch.setenv("EAP_MODEL_API_KEY", TEST_KEY)
    return load_model_settings()


def test_missing_configuration_is_explicit() -> None:
    with pytest.raises(ModelConfigurationError) as caught:
        load_model_settings()
    assert caught.value.fields == ["EAP_MODEL_API_KEY", "EAP_MODEL_BASE_URL", "EAP_MODEL_NAME"]


def test_deepseek_uses_its_documented_token_limit(
    settings: ModelSettings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("EAP_MODEL_BASE_URL", "https://api.deepseek.com/v1")
    deepseek = load_model_settings()
    assert deepseek.resolved_provider == "deepseek"

    def handle(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        assert payload["max_tokens"] == 128
        assert "max_completion_tokens" not in payload
        return httpx.Response(
            200, json={"choices": [{"message": {"role": "assistant", "content": "OK"}}]}
        )

    assert probe_model(deepseek, transport=httpx.MockTransport(handle)).status == "ok"
    monkeypatch.setenv("EAP_MODEL_PROVIDER", "openai-compatible")
    assert load_model_settings().resolved_provider == "openai-compatible"


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("BASE_URL", "file:///private/secret-value"),
        ("BASE_URL", "https://user:secret-value@example.invalid/v1"),
        ("BASE_URL", "https://example.invalid/v1?token=secret-value"),
        ("BASE_URL", "https://example.invalid/v1#secret-value"),
        ("NAME", "   "),
        ("NAME", "test\nmodel"),
        ("API_KEY", ""),
        ("API_KEY", "secret-value\n"),
        ("TIMEOUT_SECONDS", "0"),
        ("TIMEOUT_SECONDS", "nan"),
        ("PROBE_MAX_TOKENS", "0"),
    ],
)
def test_invalid_configuration_is_sanitized(
    settings: ModelSettings, monkeypatch: pytest.MonkeyPatch, field: str, value: str
) -> None:
    monkeypatch.setenv(f"EAP_MODEL_{field}", value)
    with pytest.raises(ModelConfigurationError) as caught:
        load_model_settings()
    assert caught.value.fields == [f"EAP_MODEL_{field}"]
    assert "secret-value" not in str(caught.value)
    assert TEST_KEY not in str(caught.value)


def test_credentials_are_masked_and_settings_are_immutable(settings: ModelSettings) -> None:
    assert TEST_KEY not in repr(settings)
    assert TEST_KEY not in settings.model_dump_json()
    with pytest.raises(ValidationError):
        settings.name = "another-model"  # pyright: ignore[reportAttributeAccessIssue]


def test_streaming_model_requests_include_usage(settings: ModelSettings) -> None:
    http_client = httpx.Client()
    http_async_client = httpx.AsyncClient()
    model = create_chat_model(
        settings,
        max_output_tokens=128,
        http_client=http_client,
        http_async_client=http_async_client,
    )
    assert model.stream_usage is True
    asyncio.run(http_async_client.aclose())
    http_client.close()


def test_compatible_adapter_normalizes_gateway_reasoning_and_cumulative_usage() -> None:
    http_client = httpx.Client()
    http_async_client = httpx.AsyncClient()
    model = create_chat_model(
        ModelSettings.model_validate(
            {
                "base_url": "https://api.siliconflow.cn/v1",
                "name": "gateway-model",
                "api_key": TEST_KEY,
                "thinking": False,
            }
        ),
        max_output_tokens=128,
        http_client=http_client,
        http_async_client=http_async_client,
    )
    try:
        assert model._default_params["extra_body"] == {"enable_thinking": False}
        first = model._convert_chunk_to_generation_chunk(
            {
                "choices": [
                    {
                        "delta": {"reasoning_content": "先检查", "content": "结果"},
                        "finish_reason": None,
                    }
                ],
                "usage": {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12},
            },
            AIMessageChunk,
            {},
        )
        assert first.message.additional_kwargs["reasoning_content"] == "先检查"
        assert first.message.usage_metadata is None

        final = model._convert_chunk_to_generation_chunk(
            {
                "choices": [],
                "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            },
            AIMessageChunk,
            {},
        )
        assert final.message.usage_metadata["input_tokens"] == 10
        assert final.message.usage_metadata["output_tokens"] == 5

        result = model._create_chat_result(
            {
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "content": "完成",
                            "reasoning_content": "已核对",
                        }
                    }
                ]
            }
        )
        assert result.generations[0].message.additional_kwargs["reasoning_content"] == "已核对"
    finally:
        asyncio.run(http_async_client.aclose())
        http_client.close()


def test_dotenv_is_explicit_and_environment_has_priority(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    config = tmp_path / ".env"
    config.write_text(
        "EAP_MODEL_BASE_URL=https://file.example.invalid/v1\n"
        "EAP_MODEL_NAME=file-model\n"
        f"EAP_MODEL_API_KEY={TEST_KEY}\n"
        "POSTGRES_PASSWORD=unrelated-test-value\n",
        encoding="utf-8",
    )
    monkeypatch.chdir(tmp_path)
    with pytest.raises(ModelConfigurationError):
        load_model_settings()
    assert load_model_settings(config).name == "file-model"
    monkeypatch.setenv("EAP_MODEL_NAME", "environment-model")
    assert load_model_settings(config).name == "environment-model"
    assert "EAP_MODEL_API_KEY" not in os.environ


def test_missing_dotenv_file_is_reported(tmp_path: Path) -> None:
    with pytest.raises(ModelConfigurationError) as caught:
        load_model_settings(tmp_path / "missing.env")
    assert caught.value.fields == ["env_file"]


def test_probe_sends_one_authenticated_request_and_discards_response(
    settings: ModelSettings,
) -> None:
    requests: list[httpx.Request] = []

    def handle(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        assert request.method == "POST"
        assert str(request.url) == "https://model.example.invalid/v1/chat/completions"
        assert request.headers["authorization"] == f"Bearer {TEST_KEY}"
        assert json.loads(request.content) == {
            "model": "test-model",
            "messages": [{"role": "user", "content": "Reply with OK."}],
            "max_completion_tokens": 128,
            "stream": False,
        }
        assert request.extensions["timeout"]["read"] == 30
        return httpx.Response(
            200,
            json={"choices": [{"message": {"role": "assistant", "content": TEST_KEY}}]},
        )

    result = probe_model(settings, transport=httpx.MockTransport(handle))
    assert result.status == "ok"
    assert result.latency_ms >= 0
    assert TEST_KEY not in result.model_dump_json()
    assert len(requests) == 1


def test_discover_models_parses_openai_and_gemini_lists(settings: ModelSettings) -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        assert request.method == "GET"
        assert str(request.url) == "https://model.example.invalid/v1/models"
        assert request.headers["authorization"] == f"Bearer {TEST_KEY}"
        return httpx.Response(
            200,
            json={
                "data": [
                    {"id": "deepseek-chat", "owned_by": "deepseek", "context_length": 131072},
                    {
                        "id": "deepseek-reasoner",
                        "owned_by": "deepseek",
                        "type": "chat",
                        "input_modalities": ["text"],
                    },
                    {
                        "id": "models/gemini-2.5-pro",
                        "owned_by": "google",
                        "input_token_limit": 1048576,
                        "input_modalities": ["text", "image"],
                    },
                    {"id": "deepseek-chat", "owned_by": "duplicate"},
                    {"id": "custom-alias", "model_type": "rerank"},
                    {
                        "id": "models/custom-embedding",
                        "supported_generation_methods": ["embedContent"],
                    },
                ]
            },
        )

    result = discover_models(settings, transport=httpx.MockTransport(handle))
    assert result.status == "ok"
    assert [item.id for item in result.models] == [
        "deepseek-chat",
        "deepseek-reasoner",
        "gemini-2.5-pro",
        "custom-alias",
        "custom-embedding",
    ]
    assert result.models[0].context_length == 131072
    assert result.models[0].vision is None
    assert result.models[0].purpose is None
    assert result.models[1].vision is False
    assert result.models[1].purpose == "inference"
    assert result.models[2].context_length == 1048576
    assert result.models[2].vision is True
    assert result.models[3].purpose == "rerank"
    assert result.models[4].purpose == "embedding"


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (301, "redirect_rejected"),
        (307, "redirect_rejected"),
        (400, "request_rejected"),
        (401, "authentication_failed"),
        (403, "access_denied"),
        (404, "endpoint_or_model_not_found"),
        (429, "rate_limited"),
        (500, "upstream_unavailable"),
        (503, "upstream_unavailable"),
    ],
)
@pytest.mark.parametrize("operation", ["probe", "discover"])
def test_upstream_failure_is_sanitized_without_retry_or_redirect(
    settings: ModelSettings, status: int, code: ProbeErrorCode, operation: str
) -> None:
    requests: list[httpx.Request] = []

    def handle(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            status,
            headers={"location": "https://other.example.invalid/private"},
            text=f"provider-private-response:{TEST_KEY}",
        )

    with pytest.raises(ModelProbeError) as caught:
        probe = discover_models if operation == "discover" else probe_model
        probe(settings, transport=httpx.MockTransport(handle))
    assert caught.value.code == code
    assert TEST_KEY not in str(caught.value)
    assert "provider-private-response" not in str(caught.value)
    assert len(requests) == 1


@pytest.mark.parametrize(
    ("exception", "code"),
    [(httpx.ReadTimeout, "timeout"), (httpx.ConnectError, "connection_failed")],
)
@pytest.mark.parametrize("operation", ["probe", "discover"])
def test_transport_errors_are_sanitized(
    settings: ModelSettings,
    exception: type[httpx.RequestError],
    code: ProbeErrorCode,
    operation: str,
) -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        raise exception(TEST_KEY, request=request)

    with pytest.raises(ModelProbeError) as caught:
        probe = discover_models if operation == "discover" else probe_model
        probe(settings, transport=httpx.MockTransport(handle))
    assert caught.value.code == code
    assert TEST_KEY not in str(caught.value)


@pytest.mark.parametrize(
    "body",
    [
        "not-json-private-value",
        "{}",
        '{"choices": []}',
        '{"choices": [{"message": {"role": "assistant", "content": null}}]}',
        '{"choices": [{"message": {"role": "assistant", "content": "  "}}]}',
        '{"choices": [{"message": {"role": "assistant", "content": 123}}]}',
    ],
)
@pytest.mark.parametrize("operation", ["probe", "discover"])
def test_invalid_success_response_is_not_accepted(
    settings: ModelSettings, body: str, operation: str
) -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=body)

    with pytest.raises(ModelProbeError) as caught:
        probe = discover_models if operation == "discover" else probe_model
        probe(settings, transport=httpx.MockTransport(handle))
    assert caught.value.code == "invalid_response"
    assert "private-value" not in str(caught.value)


def test_cli_missing_config_exits_two(capsys: pytest.CaptureFixture[str]) -> None:
    assert main([]) == 2
    assert json.loads(capsys.readouterr().out)["error"] == "model_configuration_error"


def test_cli_config_only_makes_no_request(
    settings: ModelSettings, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def fail_if_called(settings: ModelSettings) -> None:
        pytest.fail("config-only must not call a model")

    monkeypatch.setattr("eap_api.model_check.probe_model", fail_if_called)
    assert main(["--config-only"]) == 0
    assert json.loads(capsys.readouterr().out) == {"status": "configured", "connected": False}


def test_cli_failure_exits_three_without_leaking_details(
    settings: ModelSettings, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def fail(settings: ModelSettings) -> None:
        raise ModelProbeError("authentication_failed")

    monkeypatch.setattr("eap_api.model_check.probe_model", fail)
    assert main([]) == 3
    output = capsys.readouterr().out
    assert json.loads(output)["error"] == "authentication_failed"
    assert TEST_KEY not in output
