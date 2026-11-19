import asyncio
from typing import Any
from unittest.mock import Mock

import httpx
import pytest
from pydantic import SecretStr

from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.knowledge_engine import call_engine


@pytest.mark.parametrize(
    ("error", "expected_code"),
    [
        ({"code": "model_output_truncated"}, "knowledge_model_output_truncated"),
        ({"code": "model_output_empty"}, "knowledge_model_output_empty"),
        ({"code": "other", "message": "private-provider-body"}, "knowledge_engine_failed"),
        ({"code": []}, "knowledge_engine_failed"),
        (["private-provider-body"], "knowledge_engine_failed"),
    ],
)
def test_processing_failure_preserves_known_causes_without_exposing_provider_bodies(
    monkeypatch: pytest.MonkeyPatch, error: Any, expected_code: str
) -> None:
    client = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(502, json={"error": error}))
    )
    monkeypatch.setattr("eap_api.knowledge_engine.httpx.AsyncClient", Mock(return_value=client))
    settings = Settings(
        knowledge_rag_url="http://rag.example",
        knowledge_rag_token=SecretStr("offline-token"),
    )
    with pytest.raises(ControlError) as captured:
        asyncio.run(call_engine(settings, "/releases", {}))
    assert captured.value.code == expected_code
    assert "private-provider-body" not in captured.value.message
