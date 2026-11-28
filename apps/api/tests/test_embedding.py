import asyncio
from itertools import pairwise
from typing import Any
from unittest.mock import patch

import httpx
import pytest
from pydantic import SecretStr

from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.embedding import embed, profile_id, validate_vectors
from eap_api.knowledge_index import chunk_text


def test_chunks_preserve_source_offsets_and_every_character() -> None:
    text = ("工单规范。\n" * 700) + "末尾唯一标记"
    chunks = chunk_text(text)
    assert len(chunks) > 1 and chunks[-1].end == len(text)
    assert all(chunk.text == text[chunk.start : chunk.end] for chunk in chunks)
    assert chunks[0].start == 0
    assert all(b.start == a.end - 100 for a, b in pairwise(chunks))
    assert all(0 < len(chunk.text) <= 800 for chunk in chunks)
    with pytest.raises(ControlError, match="knowledge_chunks_invalid"):
        chunk_text("  \n")


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"data": []},
        {"data": [{"index": 1, "embedding": [1.0]}]},
        {"data": [{"index": 0, "embedding": [float("nan")]}]},
        {"data": [{"index": 0, "embedding": [float("inf")]}]},
        {"data": [{"index": 0, "embedding": [True]}]},
        {"data": [{"index": 0, "embedding": [0.0]}]},
        {"data": [{"index": 0, "embedding": [1.0, 2.0]}]},
    ],
)
def test_reject_malformed_vectors(payload: Any) -> None:
    with pytest.raises(ControlError, match="embedding_invalid_response"):
        validate_vectors(payload, 1, 1)


def test_vector_order_and_profile_compatibility() -> None:
    assert validate_vectors(
        {"data": [{"index": 1, "embedding": [2.0]}, {"index": 0, "embedding": [1.0]}]},
        2,
        1,
    ) == [[1.0], [2.0]]
    original = Settings()
    assert profile_id(original) != profile_id(
        original.model_copy(update={"embedding_model": "other"})
    )
    assert profile_id(original) == profile_id(
        original.model_copy(update={"embedding_api_key": SecretStr("rotated")})
    )


def test_embedding_http_contract_and_safe_errors() -> None:
    settings = Settings(embedding_api_key=SecretStr("test-secret"))

    def response(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/embeddings"
        assert request.headers["Authorization"] == "Bearer test-secret"
        return httpx.Response(200, json={"data": [{"index": 0, "embedding": [1.0] * 1024}]})

    client = httpx.AsyncClient(transport=httpx.MockTransport(response))
    with patch("eap_api.embedding.httpx.AsyncClient", return_value=client):
        assert len(asyncio.run(embed(settings, ["工单规范"]))[0]) == 1024
    client = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(401, text="test-secret"))
    )
    with (
        patch("eap_api.embedding.httpx.AsyncClient", return_value=client),
        pytest.raises(ControlError) as error,
    ):
        asyncio.run(embed(settings, ["工单规范"]))
    assert "test-secret" not in error.value.message

    client_402 = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(402, text="insufficient balance"))
    )
    with (
        patch("eap_api.embedding.httpx.AsyncClient", return_value=client_402),
        pytest.raises(ControlError) as error_402,
    ):
        asyncio.run(embed(settings, ["工单规范"]))
    assert error_402.value.status == 502
    assert error_402.value.code == "embedding_unavailable"
    assert "余额不足" in error_402.value.message

    with pytest.raises(ControlError, match="embedding_not_configured"):
        asyncio.run(embed(Settings(embedding_api_key=SecretStr("")), ["工单规范"]))
