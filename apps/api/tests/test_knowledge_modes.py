from typing import Any

import pytest
from pydantic import ValidationError

from eap_api.control_errors import ControlError
from eap_api.knowledge_base import KnowledgeBaseInput, chunk_view
from eap_api.knowledge_chunking import chunk_text, preprocess
from eap_api.knowledge_config import ChunkingConfig
from eap_api.knowledge_keyword import extract_keywords
from eap_api.knowledge_retrieval import group_parent_hits


def test_parent_child_boundaries_context_and_preview_shape() -> None:
    config = ChunkingConfig(
        mode="parent_child", parent_max_chunk_chars=220, child_max_chunk_chars=50
    )
    text = ("# 设备规范\n工单 WO-2026-088 由班组长核准。\n" * 15) + "末尾上下文"
    parents = chunk_text(text, config)
    assert len(parents) > 1 and "".join(p.text for p in parents) == preprocess(text, config)
    for parent in parents:
        assert parent.text == text[parent.start : parent.end] and len(parent.text) <= 220
        assert parent.child_chunks and "".join(c.text for c in parent.child_chunks) == parent.text
        assert [c.ordinal for c in parent.child_chunks] == list(range(len(parent.child_chunks)))
        assert all(
            len(c.text) <= 50 and text[c.start : c.end] == c.text for c in parent.child_chunks
        )
        view = chunk_view(parent)
        assert len(view.child_chunks) == len(parent.child_chunks)
        assert view.keywords and view.char_count == len(parent.text)
    assert chunk_view(chunk_text("通用段落")[0]).child_chunks == []


def test_full_document_parent_keeps_complete_context_and_rejects_truncation() -> None:
    config = ChunkingConfig(
        mode="parent_child", parent_mode="full_doc", parent_max_chunk_chars=8000
    )
    parents = chunk_text("文档上下文。" * 1000, config)
    assert len(parents) == 1 and len(parents[0].text) == 6000
    with pytest.raises(ControlError, match="knowledge_parent_too_large"):
        chunk_text("x" * 8001, config)


@pytest.mark.parametrize(
    "values",
    [
        {"parent_max_chunk_chars": 8001},
        {"child_max_chunk_chars": 49},
        {"parent_mode": "unknown"},
        {"child_separator": "\x00"},
    ],
)
def test_invalid_parent_rules_rejected(values: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        ChunkingConfig.model_validate({"mode": "parent_child", **values})


def test_economical_mode_rejects_parent_child_and_keyword_budget_is_validated() -> None:
    with pytest.raises(ValidationError):
        KnowledgeBaseInput(
            name="资料",
            indexing_technique="economical",
            chunking_config=ChunkingConfig(mode="parent_child"),
        )
    for count in (0, 31):
        with pytest.raises(ValidationError):
            KnowledgeBaseInput(name="资料", keyword_number=count)


def test_keyword_extraction_is_deterministic_and_prioritizes_whole_codes() -> None:
    texts = ["工单 WO-2026-088 核准初审，设备 WMS-A03 需要调账。", "通用流程通用流程通用流程"]
    tags = extract_keywords(texts, 5)
    assert tags == extract_keywords(texts, 5)
    assert len(tags[0]) == 5 and {"wo-2026-088", "wms-a03"} <= set(tags[0])
    assert len(set(tags[0])) == len(tags[0])


def test_parent_score_and_dimensions_follow_best_child_instead_of_averaging() -> None:
    rows: list[dict[str, Any]] = [
        {
            "job_id": "job",
            "document_id": "doc",
            "ordinal": 0,
            "content": "完整父块上下文",
            "child_ordinal": index,
            "match_content": f"命中子块{index}",
            "score": score,
            "vector_score": score,
            "keyword_score": 0.2,
            "rerank_score": None,
        }
        for index, score in enumerate([0.6, 0.9])
    ]
    rows.append(dict(rows[0], ordinal=1, child_ordinal=None, score=0.7))
    result = group_parent_hits(rows)
    assert len(result) == 2 and result[0]["score"] == result[0]["vector_score"] == 0.9
    assert (
        result[0]["content"] == "完整父块上下文"
        and result[0]["child_hits"][0]["child_ordinal"] == 1
    )
    assert len(result[0]["child_hits"]) == 2 and result[1]["child_hits"] == []
