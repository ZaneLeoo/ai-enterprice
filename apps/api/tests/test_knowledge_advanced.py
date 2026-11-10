import asyncio
import json
from itertools import pairwise
from typing import Any
from unittest.mock import patch

import httpx
import pytest
from pydantic import SecretStr, ValidationError

from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.knowledge_base import ChunkPreviewInput, KnowledgeBaseInput
from eap_api.knowledge_chunking import chunk_text, chunker_fingerprint, preprocess
from eap_api.knowledge_config import ChunkingConfig, RetrievalConfig
from eap_api.knowledge_keyword import keyword_terms
from eap_api.knowledge_rerank import rerank, validate_ranking
from eap_api.knowledge_retrieval import SearchInput, effective_config


@pytest.mark.parametrize(
    "values",
    [
        {"max_chunk_chars": 99},
        {"max_chunk_chars": 4001},
        {"chunk_overlap": 1001},
        {"max_chunk_chars": 100, "chunk_overlap": 100},
        {"chunk_overlap": -1},
        {"mode": "unknown"},
        {"separator": "x" * 101},
    ],
)
def test_reject_invalid_chunking_rules(values: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        ChunkingConfig.model_validate(values)


def test_configurable_chunking_matches_preview_and_processed_offsets() -> None:
    config = ChunkingConfig(
        max_chunk_chars=140, chunk_overlap=30, separator="END", remove_urls_emails=True
    )
    text = ("工单   规范\r\n\r\n\r\n" + "流程内容" * 12 + "END\n") * 8
    text += "联系 reader@example.com 参考 https://example.org/manual"
    processed = preprocess(text, config)
    assert "example" not in processed and "   " not in processed and "\r" not in processed
    chunks = chunk_text(text, config)
    assert all(c.text == processed[c.start : c.end] and 0 < len(c.text) <= 140 for c in chunks)
    # Explicit END boundaries are independent units; short units are never merged
    # or overlapped into the next paragraph, even when below the maximum size.
    assert len(chunks) == 9
    assert all(b.start == a.end for a, b in pairwise(chunks))
    assert chunks[-1].end == len(processed)
    assert any(c.text.endswith("END") for c in chunks[:-1])
    assert chunker_fingerprint(config) == chunker_fingerprint(config.model_copy())
    assert chunker_fingerprint(config) != chunker_fingerprint(
        config.model_copy(update={"separator": ""})
    )


def test_large_overlap_always_advances_and_empty_preprocessed_text_is_rejected() -> None:
    chunks = chunk_text("段\n" * 500, ChunkingConfig(max_chunk_chars=100, chunk_overlap=99))
    assert chunks[-1].end == 1000 and len(chunks) < 1000
    with pytest.raises(ControlError, match="knowledge_chunks_invalid"):
        chunk_text("https://example.org", ChunkingConfig(remove_urls_emails=True))


def test_preview_requires_exactly_one_source_and_bounds_output() -> None:
    for values in ({}, {"text": "示例", "document_id": "doc"}, {"text": "示例", "limit": 101}):
        with pytest.raises(ValidationError):
            ChunkPreviewInput.model_validate(values)
    assert ChunkPreviewInput(document_id="doc").limit == 20


def test_saved_retrieval_policy_and_explicit_overrides_remain_distinct() -> None:
    saved = RetrievalConfig(search_method="full_text", top_k=11, score_threshold=0.8)
    plain = SearchInput(query="设备 WO-2026-001")
    assert plain.top_k is None and effective_config(saved, plain) == saved
    overridden = effective_config(
        saved,
        SearchInput(
            query="设备",
            top_k=20,
            min_score=0,
            score_threshold_enabled=False,
            search_method="hybrid",
        ),
    )
    assert overridden.top_k == 20 and overridden.score_threshold == 0
    assert not overridden.score_threshold_enabled and overridden.search_method == "hybrid"
    assert effective_config(
        saved, SearchInput(query="设备", reranking_mode="reranking_model")
    ).reranking_enable
    assert "retrieval_config" not in KnowledgeBaseInput(name="旧客户端").model_fields_set
    with pytest.raises(ControlError, match="knowledge_retrieval_config_invalid"):
        effective_config(
            RetrievalConfig(vector_weight=1, keyword_weight=0),
            SearchInput(query="x", vector_weight=0),
        )
    for values in (
        {"vector_weight": 0, "keyword_weight": 0},
        {"score_threshold": float("nan")},
        {"top_k": 21},
    ):
        with pytest.raises(ValidationError):
            RetrievalConfig.model_validate(values)


def test_chinese_terms_and_complete_identifiers_are_bounded_and_literal() -> None:
    import re

    terms = keyword_terms("查询工单 WO-2026-001 和设备 CNC_A/42")
    assert {"工单", "设备", "wo-2026-001", "cnc_a/42"} <= {term["term"] for term in terms}
    code = next(term for term in terms if term["term"] == "wo-2026-001")
    assert code["pattern"]
    assert re.search(code["pattern"], "工单 wo-2026-001，待复核")
    assert not re.search(code["pattern"], "wo-2026-0019")
    assert not re.search(code["pattern"], "xwo-2026-001")
    assert len(keyword_terms(" ".join(f"word-{n}" for n in range(1000)))) == 64


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"results": []},
        {"results": [{"index": True, "relevance_score": 0.5}]},
        {"results": [{"index": 1, "relevance_score": 0.5}]},
        {"results": [{"index": 0, "relevance_score": float("nan")}]},
        {"results": [{"index": 0, "relevance_score": 1.1}]},
        {"results": [{"index": 0, "relevance_score": True}]},
    ],
)
def test_reranker_rejects_partial_or_invalid_provider_results(payload: Any) -> None:
    with pytest.raises(ControlError, match="rerank_invalid_response"):
        validate_ranking(payload, 1)


def test_reranker_http_contract_uses_deployment_model_and_never_echoes_provider_error() -> None:
    settings = Settings(rerank_api_key=SecretStr("secret-rerank-test"))

    def response(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        assert (
            request.url.path == "/v1/rerank"
            and request.headers["Authorization"] == "Bearer secret-rerank-test"
        )
        assert body["documents"] == ["工单规范", "设备规范"] and body["top_n"] == 2
        assert body["model"] == "BAAI/bge-reranker-v2-m3" and not body["return_documents"]
        return httpx.Response(
            200,
            json={
                "results": [
                    {"index": 1, "relevance_score": 0.9},
                    {"index": 0, "relevance_score": 0.1},
                ]
            },
        )

    client = httpx.AsyncClient(transport=httpx.MockTransport(response))
    with patch("eap_api.knowledge_rerank.httpx.AsyncClient", return_value=client):
        assert asyncio.run(rerank(settings, "工单", ["工单规范", "设备规范"], None)) == [
            (1, 0.9),
            (0, 0.1),
        ]
    client = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(401, text="secret-rerank-test"))
    )
    with (
        patch("eap_api.knowledge_rerank.httpx.AsyncClient", return_value=client),
        pytest.raises(ControlError) as error,
    ):
        asyncio.run(rerank(settings, "工单", ["工单规范"], None))
    assert "secret" not in error.value.message
    with pytest.raises(ControlError, match="rerank_not_configured"):
        asyncio.run(rerank(Settings(rerank_api_key=SecretStr("")), "工单", ["规范"], None))
    with pytest.raises(ControlError, match="rerank_model_unavailable"):
        asyncio.run(rerank(settings, "工单", ["规范"], "not-deployed"))


def test_reranker_rejects_duplicate_indices_and_does_not_follow_redirects() -> None:
    with pytest.raises(ControlError, match="rerank_invalid_response"):
        validate_ranking(
            {
                "results": [
                    {"index": 0, "relevance_score": 0.8},
                    {"index": 0, "relevance_score": 0.7},
                ]
            },
            2,
        )
    settings = Settings(rerank_api_key=SecretStr("private-test"))
    client = httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda _: httpx.Response(302, headers={"Location": "https://untrusted.example/rerank"})
        )
    )
    with (
        patch("eap_api.knowledge_rerank.httpx.AsyncClient", return_value=client) as factory,
        pytest.raises(ControlError, match="rerank_unavailable"),
    ):
        asyncio.run(rerank(settings, "工单", ["规范"], None))
    assert factory.call_args.kwargs["follow_redirects"] is False


def test_reranker_bounds_responses_and_maps_network_timeout() -> None:
    settings = Settings(rerank_api_key=SecretStr("private-test"))
    client = httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda _: httpx.Response(200, content=b"x" * (1024 * 1024 + 1))
        )
    )
    with (
        patch("eap_api.knowledge_rerank.httpx.AsyncClient", return_value=client),
        pytest.raises(ControlError, match="rerank_invalid_response"),
    ):
        asyncio.run(rerank(settings, "工单", ["规范"], None))

    def unavailable(_request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("private-test")

    client = httpx.AsyncClient(transport=httpx.MockTransport(unavailable))
    with (
        patch("eap_api.knowledge_rerank.httpx.AsyncClient", return_value=client),
        pytest.raises(ControlError) as error,
    ):
        asyncio.run(rerank(settings, "工单", ["规范"], None))
    assert error.value.code == "rerank_unavailable" and "private-test" not in error.value.message
