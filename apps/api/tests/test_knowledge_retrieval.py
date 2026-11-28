import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from typing import Any, Self

import pytest
from cryptography.fernet import Fernet
from pydantic import SecretStr, ValidationError

from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.knowledge_config import RetrievalConfig
from eap_api.knowledge_context import runtime_ticket, ticket_run
from eap_api.knowledge_retrieval import (
    KnowledgeScope,
    SearchInput,
    candidates,
    effective_config,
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


def _scored_row(
    doc_id: str,
    ordinal: int,
    score: float,
    ranking: str = "similarity",
    *,
    content: str | None = None,
    child_ordinal: int | None = None,
    match_content: str | None = None,
) -> dict[str, Any]:
    text = content or f"片段-{ordinal}"
    return {
        "job_id": "job-1",
        "document_id": doc_id,
        "document_version": 1,
        "ordinal": ordinal,
        "start_char": ordinal * 100,
        "end_char": (ordinal + 1) * 100,
        "content": text,
        "match_content": match_content or text,
        "keywords": ["err-409"],
        "source_metadata": {"pages": [1]},
        "child_ordinal": child_ordinal,
        "knowledge_base_id": "kb-1",
        "document_title": "测试文档",
        "original_filename": "manual.pdf",
        "score": score,
        "vector_score": score if ranking == "similarity" else None,
        "keyword_score": 0.5 if ranking == "similarity" else None,
        "rerank_score": score if ranking == "rerank" else None,
        "search_method": "hybrid",
        "ranking": ranking,
    }


def test_group_parent_hits_sorts_by_real_float_scores_and_collects_children() -> None:
    rows = [
        _scored_row("doc-z", 0, 0.41, content="低分父块"),
        _scored_row(
            "doc-a",
            1,
            0.72,
            content="高分父块",
            child_ordinal=0,
            match_content="子块零",
        ),
        _scored_row(
            "doc-a",
            1,
            0.91,
            content="高分父块",
            child_ordinal=2,
            match_content="子块二",
        ),
        _scored_row("doc-m", 2, 0.85, content="中分父块"),
    ]
    grouped = group_parent_hits(rows)
    assert [row["document_id"] for row in grouped] == ["doc-a", "doc-m", "doc-z"]
    assert [row["score"] for row in grouped] == [0.91, 0.85, 0.41]
    assert [c["child_ordinal"] for c in grouped[0]["child_hits"]] == [2, 0]
    assert grouped[1]["child_hits"] == []


@pytest.mark.parametrize("mode", ["rerank", "similarity"])
@pytest.mark.parametrize("all_below_threshold", [False, True])
def test_search_strictly_applies_score_threshold_for_rerank_and_similarity(
    monkeypatch: pytest.MonkeyPatch, mode: str, all_below_threshold: bool
) -> None:
    from eap_api import knowledge_retrieval

    class DummyConn:
        async def __aenter__(self) -> Self:
            return self

        async def __aexit__(self, *_: object) -> None:
            return None

        @asynccontextmanager
        async def transaction(self) -> AsyncGenerator[Self, None]:
            yield self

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
    }
    version_key = ("doc-1", "job-1", 1)

    async def fake_fetch_all(_conn: Any, sql: str, _params: Any) -> list[dict[str, Any]]:
        if "FROM knowledge_bases" in sql:
            return [base_row]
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
        if all_below_threshold:
            return [
                _scored_row("doc-1", 0, 0.55, "similarity"),
                _scored_row("doc-1", 1, 0.32, "similarity"),
            ]
        return [
            _scored_row("doc-1", 0, 0.85, "similarity"),
            _scored_row("doc-1", 1, 0.42, "similarity"),
        ]

    async def fake_rerank_settings(_conn: Any, settings: Settings, _cfg: Any) -> Settings:
        return settings

    async def fake_rerank(
        _settings: Settings, _query: str, docs: list[str], _model: str | None
    ) -> list[tuple[int, float]]:
        assert len(docs) == 2
        if all_below_threshold:
            return [(0, 0.51), (1, 0.24)]
        return [(0, 0.91), (1, 0.35)]

    monkeypatch.setattr(knowledge_retrieval, "fetch_all", fake_fetch_all)
    monkeypatch.setattr(knowledge_retrieval, "embedding_settings", fake_embedding_settings)
    monkeypatch.setattr(knowledge_retrieval, "visible_versions", fake_visible_versions)
    monkeypatch.setattr(knowledge_retrieval, "current_versions", fake_current_versions)
    monkeypatch.setattr(knowledge_retrieval, "embed", fake_embed)
    monkeypatch.setattr(knowledge_retrieval, "candidates", fake_candidates)
    monkeypatch.setattr(knowledge_retrieval, "rerank_settings", fake_rerank_settings)
    monkeypatch.setattr(knowledge_retrieval, "rerank", fake_rerank)

    async def load_scope() -> KnowledgeScope:
        return KnowledgeScope("tenant-a", ("kb-1",))

    result = asyncio.run(
        search(DummyStore(), Settings(), SearchInput(query="主轴报警"), load_scope)  # type: ignore[arg-type]
    )
    diag = result.diagnostics[0]
    assert diag.threshold_applied is True
    if all_below_threshold:
        assert result.no_answer is True
        assert result.sources == []
    else:
        assert result.no_answer is False
        assert len(result.sources) == 1
        assert result.sources[0].ranking == mode
        assert result.sources[0].score is not None and result.sources[0].score >= 0.6


def test_candidates_enables_hnsw_iterative_scan_and_uses_gin_tsvector_cte(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from eap_api import knowledge_retrieval

    executed_sql: list[str] = []
    captured_sql: list[str] = []

    class FakeConn:
        async def execute(self, sql: str, _params: Any = ()) -> None:
            executed_sql.append(" ".join(sql.split()))

    async def fake_fetch_all(_conn: Any, sql: str, _params: Any) -> list[dict[str, Any]]:
        captured_sql.append(" ".join(sql.split()))
        return [
            {
                "job_id": "job-1",
                "document_id": "doc-1",
                "document_version": 1,
                "ordinal": 0,
                "start_char": 0,
                "end_char": 120,
                "content": "主轴报警 ERR-409 处理步骤",
                "keywords": ["err-409"],
                "source_metadata": {"pages": [1]},
                "child_ordinal": None,
                "match_content": "主轴报警 ERR-409 处理步骤",
                "knowledge_base_id": "kb-1",
                "document_title": "维修手册",
                "original_filename": "manual.pdf",
                "vector_score": 0.80,
                "keyword_score": 0.60,
            }
        ]

    monkeypatch.setattr(knowledge_retrieval, "fetch_all", fake_fetch_all)

    cfg = RetrievalConfig(search_method="hybrid", vector_weight=0.7, keyword_weight=0.3)
    rows = asyncio.run(
        candidates(
            FakeConn(),  # type: ignore[arg-type]
            "tenant-a",
            "kb-1",
            {("doc-1", "job-1", 1)},
            cfg,
            "主轴报警 ERR-409",
            [0.25, 0.75],
        )
    )

    assert "SELECT '[0]'::vector(1)" in executed_sql
    assert "SET LOCAL hnsw.iterative_scan = relaxed_order" in executed_sql
    assert len(captured_sql) == 1
    sql = captured_sql[0]
    assert "<=>" in sql
    assert "search_tsv @@ %s::tsquery" in sql
    assert "ts_rank(c.search_tsv,%s::tsquery)" in sql
    assert "@@ t.lexeme_query::tsquery" in sql
    assert "to_tsquery(" not in sql
    assert "strpos" not in sql.lower()
    assert "~*" not in sql

    assert len(rows) == 1
    assert rows[0]["keyword_score"] == pytest.approx(0.60)
    assert rows[0]["score"] == pytest.approx(0.7 * 0.80 + 0.3 * 0.60)
    assert rows[0]["ranking"] == "similarity"


def test_effective_config_enables_reranking_model_mode_and_preserves_model_id() -> None:
    saved = RetrievalConfig(
        search_method="hybrid",
        reranking_mode="weighted_score",
        reranking_enable=False,
        reranking_model_id=None,
    )
    merged = effective_config(
        saved,
        SearchInput(query="主轴报警", reranking_enable=True, reranking_model_id="rerank-qwen"),
    )
    assert merged.reranking_enable is True
    assert merged.reranking_mode == "reranking_model"
    assert merged.reranking_model_id == "rerank-qwen"


def _setup_no_versions_search(
    monkeypatch: pytest.MonkeyPatch, upgrade_count: int
) -> tuple[Any, Settings, Any]:
    from eap_api import knowledge_retrieval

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
        "retrieval_config": RetrievalConfig().model_dump(),
        "indexing_technique": "high_quality",
        "embedding_model_id": None,
    }

    async def fake_fetch_all(_conn: Any, sql: str, _params: Any) -> list[dict[str, Any]]:
        if "FROM knowledge_bases" in sql:
            return [base_row]
        return []

    async def fake_fetch_one(_conn: Any, sql: str, _params: Any) -> dict[str, Any] | None:
        if "FROM knowledge_documents" in sql:
            return {"cnt": upgrade_count}
        return None

    async def fake_embedding_settings(
        _conn: Any, settings: Settings, *_args: Any
    ) -> tuple[Settings, None]:
        return settings, None

    async def fake_visible_versions(*_args: Any, **_kwargs: Any) -> list[tuple[str, str, int]]:
        return []

    monkeypatch.setattr(knowledge_retrieval, "fetch_all", fake_fetch_all)
    monkeypatch.setattr(knowledge_retrieval, "fetch_one", fake_fetch_one)
    monkeypatch.setattr(knowledge_retrieval, "embedding_settings", fake_embedding_settings)
    monkeypatch.setattr(knowledge_retrieval, "visible_versions", fake_visible_versions)

    async def load_scope() -> KnowledgeScope:
        return KnowledgeScope("tenant-a", ("kb-1",))

    return DummyStore(), Settings(), load_scope


def test_search_returns_clear_upgrade_no_answer_when_only_upgraded_docs_exist(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from eap_api.mcp_knowledge import compact_search_payload

    store, settings, load_scope = _setup_no_versions_search(monkeypatch, upgrade_count=2)
    result = asyncio.run(search(store, settings, SearchInput(query="主轴报警"), load_scope))
    assert result.no_answer is True
    assert result.sources == []
    assert "检索引擎已升级至 PostgreSQL" in result.message
    assert "重新发布" in result.message

    compact = compact_search_payload(result)
    assert compact["no_answer"] is True
    assert compact["sources"] == []
    assert compact["message"] == result.message


def test_search_returns_standard_no_answer_when_no_upgraded_docs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store, settings, load_scope = _setup_no_versions_search(monkeypatch, upgrade_count=0)
    result = asyncio.run(search(store, settings, SearchInput(query="主轴报警"), load_scope))
    assert result.no_answer is True
    assert result.sources == []
    assert result.message == search_result([]).message


def test_heading_propagation_and_mcp_compact_source() -> None:
    from eap_api.knowledge_retrieval import KnowledgeSource
    from eap_api.mcp_knowledge import _compact_source  # pyright: ignore[reportPrivateUsage]

    source = KnowledgeSource(
        citation_id="cite-1",
        knowledge_base_id="kb-1",
        document_id="doc-1",
        document_title="设备手册",
        original_filename="manual.pdf",
        document_version=1,
        job_id="job-1",
        ordinal=1,
        start_char=0,
        end_char=100,
        content="出现 ERR-512 时检查冷却液流量。",
        score=0.95,
        url="http://localhost/doc",
        heading="10 维修记录 SR-026（扫描附件）",
        pages=[12],
    )
    assert source.heading == "10 维修记录 SR-026（扫描附件）"

    compact_with_heading = _compact_source(source)
    assert compact_with_heading["heading"] == "10 维修记录 SR-026（扫描附件）"

    source_no_heading = KnowledgeSource(
        citation_id="cite-2",
        knowledge_base_id="kb-1",
        document_id="doc-1",
        document_title="设备手册",
        original_filename="manual.pdf",
        document_version=1,
        job_id="job-1",
        ordinal=2,
        start_char=101,
        end_char=200,
        content="无标题段落内容。",
        score=0.90,
        url="http://localhost/doc",
    )
    assert not source_no_heading.heading
    compact_no_heading = _compact_source(source_no_heading)
    assert "heading" not in compact_no_heading


@pytest.mark.parametrize("search_method", ["hybrid", "semantic"])
def test_search_falls_back_to_full_text_when_embedding_unavailable(
    monkeypatch: pytest.MonkeyPatch, search_method: str
) -> None:
    from eap_api import knowledge_retrieval

    class DummyConn:
        async def __aenter__(self) -> Self:
            return self

        async def __aexit__(self, *_: object) -> None:
            return None

        @asynccontextmanager
        async def transaction(self) -> AsyncGenerator[Self, None]:
            yield self

    class DummyPool:
        def connection(self) -> DummyConn:
            return DummyConn()

    class DummyStore:
        pool = DummyPool()

    base_row = {
        "id": "kb-1",
        "retrieval_config": {
            "search_method": search_method,
            "top_k": 5,
            "score_threshold_enabled": False,
            "score_threshold": 0.0,
            "reranking_mode": "weighted_score",
            "reranking_enable": False,
            "reranking_model": None,
            "reranking_model_id": None,
            "vector_weight": 0.7,
            "keyword_weight": 0.3,
        },
        "indexing_technique": "high_quality",
        "embedding_model_id": None,
    }
    version_key = ("doc-1", "job-1", 1)
    captured_calls: list[tuple[str, list[float] | None]] = []

    async def fake_fetch_all(_conn: Any, sql: str, _params: Any) -> list[dict[str, Any]]:
        if "FROM knowledge_bases" in sql:
            return [base_row]
        return []

    async def fake_embedding_settings(
        _conn: Any, settings: Settings, *_args: Any
    ) -> tuple[Settings, None]:
        return settings, None

    async def fake_visible_versions(*_args: Any, **_kwargs: Any) -> list[tuple[str, str, int]]:
        return [version_key]

    async def fake_current_versions(*_args: Any, **_kwargs: Any) -> set[tuple[str, str, int]]:
        return {version_key}

    async def fake_embed(_settings: Settings, _texts: list[str]) -> list[list[float]]:
        raise ControlError(
            502,
            "embedding_unavailable",
            "Embedding 服务余额不足（HTTP 402），请检查对应模型账号余额。",
        )

    async def fake_candidates(
        _conn: Any,
        _tenant: str,
        _base_id: str,
        _versions: Any,
        config: RetrievalConfig,
        _query: str,
        vector: list[float] | None,
    ) -> list[dict[str, Any]]:
        captured_calls.append((config.search_method, vector))
        row = _scored_row("doc-1", 0, 0.82, "similarity", content="关键词命中：ERR-409 排查")
        row["search_method"] = config.search_method
        row["vector_score"] = None
        row["keyword_score"] = 0.82
        return [row]

    monkeypatch.setattr(knowledge_retrieval, "fetch_all", fake_fetch_all)
    monkeypatch.setattr(knowledge_retrieval, "embedding_settings", fake_embedding_settings)
    monkeypatch.setattr(knowledge_retrieval, "visible_versions", fake_visible_versions)
    monkeypatch.setattr(knowledge_retrieval, "current_versions", fake_current_versions)
    monkeypatch.setattr(knowledge_retrieval, "embed", fake_embed)
    monkeypatch.setattr(knowledge_retrieval, "candidates", fake_candidates)

    async def load_scope() -> KnowledgeScope:
        return KnowledgeScope("tenant-a", ("kb-1",))

    result = asyncio.run(
        search(DummyStore(), Settings(), SearchInput(query="ERR-409"), load_scope)  # type: ignore[arg-type]
    )
    assert captured_calls == [("full_text", None)]
    assert result.no_answer is False
    assert len(result.sources) == 1
    assert result.sources[0].content == "关键词命中：ERR-409 排查"
    assert result.diagnostics[0].fallback_reason == "embedding_unavailable"
    assert result.diagnostics[0].config.search_method == "full_text"
    assert "已自动降级为关键词检索" in result.message

    # Also verify empty lexical hit keeps fallback diagnostic and message
    async def fake_empty_candidates(
        _conn: Any,
        _tenant: str,
        _base_id: str,
        _versions: Any,
        config: RetrievalConfig,
        _query: str,
        vector: list[float] | None,
    ) -> list[dict[str, Any]]:
        assert config.search_method == "full_text"
        assert vector is None
        return []

    monkeypatch.setattr(knowledge_retrieval, "candidates", fake_empty_candidates)
    empty_result = asyncio.run(
        search(DummyStore(), Settings(), SearchInput(query="未命中关键词"), load_scope)  # type: ignore[arg-type]
    )
    assert empty_result.no_answer is True
    assert empty_result.sources == []
    assert empty_result.diagnostics[0].fallback_reason == "embedding_unavailable"
    assert "已自动降级为关键词检索" in empty_result.message

    # Also verify simultaneous rerank failure preserves embedding_unavailable prefix and notice
    async def fake_fetch_all_with_rerank(
        _conn: Any, _sql: str, _params: Any
    ) -> list[dict[str, Any]]:
        return [
            {
                "id": "kb-1",
                "indexing_technique": "high_quality",
                "embedding_model_id": "emb-1",
                "embedding_model_version": 1,
                "retrieval_config": {
                    "search_method": search_method,
                    "top_k": 5,
                    "reranking_enable": True,
                    "reranking_mode": "reranking_model",
                    "reranking_model_id": "rerank-1",
                },
            }
        ]

    async def fake_rerank_settings(_conn: Any, settings: Settings, _config: Any) -> Settings:
        return settings

    async def fake_rerank(
        _settings: Settings, _query: str, _docs: list[str], _model: str | None = None
    ) -> list[tuple[int, float]]:
        raise ControlError(502, "rerank_unavailable", "Rerank 服务余额不足（HTTP 402）。")

    monkeypatch.setattr(knowledge_retrieval, "fetch_all", fake_fetch_all_with_rerank)
    monkeypatch.setattr(knowledge_retrieval, "candidates", fake_candidates)
    monkeypatch.setattr(knowledge_retrieval, "rerank_settings", fake_rerank_settings)
    monkeypatch.setattr(knowledge_retrieval, "rerank", fake_rerank)
    both_failed = asyncio.run(
        search(DummyStore(), Settings(), SearchInput(query="ERR-409"), load_scope)  # type: ignore[arg-type]
    )
    assert both_failed.no_answer is False
    assert both_failed.diagnostics[0].fallback_reason == "embedding_unavailable,rerank_unavailable"
    assert "已自动降级为关键词检索" in both_failed.message
