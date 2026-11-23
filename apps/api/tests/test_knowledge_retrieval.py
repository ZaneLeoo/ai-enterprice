import asyncio
from typing import Any, Self

import pytest
from cryptography.fernet import Fernet
from pydantic import SecretStr, ValidationError

from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.knowledge_context import runtime_ticket, ticket_run
from eap_api.knowledge_retrieval import (
    KnowledgeScope,
    SearchInput,
    group_parent_hits,
    search,
    search_result,
)


def test_runtime_ticket_is_scoped_and_rejects_tampering() -> None:
    settings = Settings(resource_key=SecretStr(Fernet.generate_key().decode()))
    ticket = runtime_ticket(settings, "run-id")
    assert "run-id" not in ticket
    assert ticket_run(settings, ticket) == "run-id"
    with pytest.raises(ControlError, match="knowledge_context_denied"):
        ticket_run(settings, ticket[:-5] + "wrong")
    with pytest.raises(ControlError, match="knowledge_context_denied"):
        ticket_run(settings, "x" * 2049)


def test_empty_retrieval_explicitly_reports_insufficient_sources() -> None:
    result = search_result([])
    assert result.no_answer and not result.sources and "资料不足" in result.message
    for query in ("", " ", "x" * 1001):
        with pytest.raises(ValidationError):
            SearchInput(query=query)
    with pytest.raises(ValidationError):
        SearchInput(query="工单", top_k=21)
    with pytest.raises(ValidationError):
        SearchInput(query="工单", min_score=1.1)


def _engine_row(
    doc_id: str, ordinal: int, engine_rank: int, content: str = "正文"
) -> dict[str, Any]:
    return {
        "job_id": "job-1",
        "document_id": doc_id,
        "document_version": 1,
        "ordinal": ordinal,
        "start_char": ordinal * 100,
        "end_char": (ordinal + 1) * 100,
        "content": content,
        "match_content": content,
        "keywords": [],
        "source_metadata": {"pages": [1]},
        "child_ordinal": None,
        "knowledge_base_id": "kb-1",
        "document_title": "测试文档",
        "original_filename": "manual.pdf",
        "score": None,
        "engine_rank": engine_rank,
        "vector_score": None,
        "keyword_score": None,
        "search_method": "hybrid",
        "ranking": "engine_rank",
    }


def _scored_row(
    doc_id: str, ordinal: int, score: float, ranking: str = "similarity"
) -> dict[str, Any]:
    return {
        **_engine_row(doc_id, ordinal, 0, f"片段-{ordinal}"),
        "score": score,
        "vector_score": score if ranking == "similarity" else None,
        "rerank_score": score if ranking == "rerank" else None,
        "ranking": ranking,
    }


def test_group_parent_hits_preserves_engine_rank_without_fake_scores() -> None:
    rows = [
        _engine_row("doc-z", 0, engine_rank=2, content="第三位"),
        _engine_row("doc-a", 1, engine_rank=0, content="第一位"),
        _engine_row("doc-m", 2, engine_rank=1, content="第二位"),
    ]
    grouped = group_parent_hits(rows)
    assert [row["engine_rank"] for row in grouped] == [0, 1, 2]
    assert [row["content"] for row in grouped] == ["第一位", "第二位", "第三位"]
    assert all(row["score"] is None for row in grouped)
    assert all(row["ranking"] == "engine_rank" for row in grouped)
    assert all(row["child_hits"] == [] for row in grouped)


@pytest.mark.parametrize("mode", ["engine_rank", "rerank", "similarity"])
def test_search_threshold_skips_engine_rank_and_filters_scored_hits(
    monkeypatch: pytest.MonkeyPatch, mode: str
) -> None:
    from eap_api import knowledge_engine_retrieval, knowledge_retrieval

    class DummyConn:
        async def __aenter__(self) -> Self:
            return self

        async def __aexit__(self, *_: object) -> None:
            return None

    class DummyPool:
        def connection(self) -> DummyConn:
            return DummyConn()

    class DummyStore:
        pool = DummyPool()

    base_row = {
        "id": "kb-1",
        "retrieval_config": {
            "search_method": "hybrid",
            "top_k": 5,
            "score_threshold_enabled": True,
            "score_threshold": 0.6,
            "reranking_mode": "reranking_model" if mode == "rerank" else "weighted_score",
            "reranking_enable": mode == "rerank",
            "reranking_model": "rerank-model" if mode == "rerank" else None,
            "reranking_model_id": None,
            "vector_weight": 0.7,
            "keyword_weight": 0.3,
        },
        "indexing_technique": "high_quality",
        "embedding_model_id": None,
        "analysis_model_id": None,
        "vision_model_id": None,
        "active_release_id": "rel-1" if mode != "similarity" else None,
        "release_models": {},
    }
    version_key = ("doc-1", "job-1", 1)

    async def fake_fetch_all(_conn: Any, sql: str, _params: Any) -> list[dict[str, Any]]:
        if "FROM knowledge_bases" in sql:
            return [base_row]
        if "FROM knowledge_index_jobs" in sql:
            return (
                [{"document_id": "doc-1", "id": "job-1", "document_version": 1}]
                if mode != "similarity"
                else []
            )
        return []

    async def fake_embedding_settings(
        _conn: Any, settings: Settings, *_args: Any
    ) -> tuple[Settings, None]:
        return settings, None

    async def fake_visible_versions(*_args: Any, **_kwargs: Any) -> list[tuple[str, str, int]]:
        return [version_key]

    async def fake_current_versions(*_args: Any, **_kwargs: Any) -> set[tuple[str, str, int]]:
        return {version_key}

    async def fake_embed(_settings: Settings, texts: list[str]) -> list[list[float]]:
        return [[0.1, 0.2] for _ in texts]

    async def fake_candidates(*_args: Any, **_kwargs: Any) -> list[dict[str, Any]]:
        return [
            _scored_row("doc-1", 0, 0.85, "similarity"),
            _scored_row("doc-1", 1, 0.42, "similarity"),
        ]

    async def fake_native_candidates(*_args: Any, **_kwargs: Any) -> list[dict[str, Any]]:
        return [
            _engine_row("doc-1", 1, engine_rank=0, content="命中一"),
            _engine_row("doc-1", 2, engine_rank=1, content="命中二"),
        ]

    async def fake_rerank_settings(_conn: Any, settings: Settings, _cfg: Any) -> Settings:
        return settings

    async def fake_rerank(
        _settings: Settings, _query: str, docs: list[str], _model: str | None
    ) -> list[tuple[int, float]]:
        assert len(docs) == 2
        return [(0, 0.91), (1, 0.35)]

    monkeypatch.setattr(knowledge_retrieval, "fetch_all", fake_fetch_all)
    monkeypatch.setattr(knowledge_retrieval, "embedding_settings", fake_embedding_settings)
    monkeypatch.setattr(knowledge_retrieval, "visible_versions", fake_visible_versions)
    monkeypatch.setattr(knowledge_retrieval, "current_versions", fake_current_versions)
    monkeypatch.setattr(knowledge_retrieval, "embed", fake_embed)
    monkeypatch.setattr(knowledge_retrieval, "candidates", fake_candidates)
    monkeypatch.setattr(knowledge_engine_retrieval, "native_candidates", fake_native_candidates)
    monkeypatch.setattr(knowledge_retrieval, "rerank_settings", fake_rerank_settings)
    monkeypatch.setattr(knowledge_retrieval, "rerank", fake_rerank)

    async def load_scope() -> KnowledgeScope:
        return KnowledgeScope("tenant-a", ("kb-1",))

    result = asyncio.run(
        search(DummyStore(), Settings(), SearchInput(query="主轴报警"), load_scope)  # type: ignore[arg-type]
    )
    diag = result.diagnostics[0]
    if mode == "engine_rank":
        assert diag.threshold_applied is False
        assert [src.ordinal for src in result.sources] == [1, 2]
        assert all(src.score is None and src.ranking == "engine_rank" for src in result.sources)
    else:
        assert diag.threshold_applied is True
        assert len(result.sources) == 1
        assert result.sources[0].ranking == mode
        assert result.sources[0].score is not None and result.sources[0].score >= 0.6
