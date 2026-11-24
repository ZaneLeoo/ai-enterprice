"""Unit tests for AI-assisted general chunking parameter recommendation."""

from __future__ import annotations

import asyncio
from typing import Any, cast

import pytest

from eap_api.config import Settings
from eap_api.control_db import Conn
from eap_api.control_errors import ControlError
from eap_api.knowledge_chunking_recommend import (
    ChunkingRecommendationView,
    analyze_document_structure,
    recommend_chunking,
    resolve_recommendation_model,
    sample_document_segments,
    sanitize_recommendation,
)


def test_analyze_document_structure_metrics() -> None:
    md = (
        "# 封面标题\n"
        "一些前言说明文字。\n\n"
        "```python\n"
        "# 这不是真实标题\n"
        "print('hello')\n"
        "---\n"
        "```\n\n"
        "| 表头1 | 表头2 |\n"
        "| --- | --- |\n"
        "| 内容1 | 内容2 |\n"
        "| 内容3 | 内容4 |\n\n"
        "---\n\n"
        "## 第一章 运维指南\n"
        "Q: 如何重启服务？\n"
        "A: 执行 systemctl restart eap。\n\n"
        "第1条 注意事项：\n"
        "请参考 https://example.com/docs 或联系 support@example.com。\n"
    )
    metrics = analyze_document_structure(md)
    assert metrics.heading_count == 2
    assert [h.text for h in metrics.headings] == ["封面标题", "第一章 运维指南"]
    assert metrics.total_chars == len(md)
    assert metrics.section_count == 2
    assert metrics.section_median_chars > 0
    assert metrics.section_p90_chars >= metrics.section_median_chars
    assert metrics.double_newline_count >= 5
    assert metrics.single_newline_count >= 1
    assert metrics.double_to_single_newline_ratio > 0
    # Table separator row '| --- | --- |' must NOT be miscounted as an HR separator.
    assert metrics.table_count == 1
    assert metrics.table_char_ratio > 0
    assert metrics.max_table_chars > 20
    assert metrics.hr_separator_count == 1
    assert metrics.faq_marker_count == 2
    assert metrics.article_clause_count >= 2
    assert metrics.url_or_email_count == 2


def test_analyze_document_structure_caps_headings_at_30() -> None:
    md = "\n\n".join(f"## 章节 {i}\n正文内容第 {i} 节。" for i in range(1, 40))
    metrics = analyze_document_structure(md)
    assert metrics.heading_count == 39
    assert len(metrics.headings) == 30
    assert metrics.headings[0].text == "章节 1"
    assert metrics.headings[-1].text == "章节 30"


def test_sample_document_segments_short_and_toc_skip() -> None:
    short_md = "这是一篇很短的测试文档，直接返回全文。"
    short_res = sample_document_segments(short_md)
    assert short_res == [("全文", short_md)]

    toc_doc = (
        "# 综合技术手册\n\n"
        "## 目录\n"
        "1.1 系统概述 .......... 3\n"
        "1.2 架构设计 .......... 10\n"
        "1.3 参数说明 .......... 18\n"
        "第二章 维护流程 .......... 25\n\n"
    )
    body_doc = "\n\n".join(
        f"### 正文小节 {i}\n这里是第 {i} 节设备操作与安全注意事项详细说明。" * 2
        for i in range(1, 55)
    )
    segments = sample_document_segments(toc_doc + body_doc)
    assert [label for label, _ in segments] == ["前段 (约15%)", "中段 (约50%)", "后段 (约85%)"]
    for _, text in segments:
        assert text
        assert "1.1 系统概述" not in text
        assert "1.2 架构设计" not in text


def test_sanitize_recommendation_clamps_untrusted_values() -> None:
    doc_type, reason, config = sanitize_recommendation(
        {
            "document_type": "设备运维手册",
            "reason": "包含参数表与多步排障流程，建议适当增大分段长度。",
            "mode": "parent_child",
            "separator": "\\n\\n",
            "max_chunk_chars": 99999,
            "chunk_overlap": 5000,
            "remove_extra_spaces": True,
            "remove_urls_emails": False,
        }
    )
    assert doc_type == "设备运维手册"
    assert "参数表" in reason
    assert config.mode == "general"
    assert config.max_chunk_chars == 4000
    assert config.chunk_overlap == 1000  # capped at min(1000, 4000 // 2)
    assert config.separator == "\n\n"
    assert config.remove_extra_spaces is True
    assert config.remove_urls_emails is False

    # Small max_chunk_chars clamps overlap to max_chunk_chars // 2, rejects oversized/NUL separator.
    _, _, small_cfg = sanitize_recommendation(
        {
            "max_chunk_chars": 300,
            "chunk_overlap": 250,
            "separator": "X" * 40,
            "remove_extra_spaces": False,
            "remove_urls_emails": True,
        }
    )
    assert small_cfg.mode == "general"
    assert small_cfg.max_chunk_chars == 300
    assert small_cfg.chunk_overlap == 150
    assert small_cfg.separator == "\n\n"
    assert small_cfg.remove_extra_spaces is False
    assert small_cfg.remove_urls_emails is True

    # Minimum clamp & negative overlap.
    _, _, min_cfg = sanitize_recommendation(
        {
            "max_chunk_chars": 20,
            "chunk_overlap": -50,
            "separator": "\x00",
        }
    )
    assert min_cfg.max_chunk_chars == 100
    assert min_cfg.chunk_overlap == 0
    assert min_cfg.separator == "\n\n"


def test_resolve_recommendation_model_unavailable_raises_422(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_defaults(_conn: Any) -> Any:
        from eap_api.control_models import SystemDefaultModels

        return SystemDefaultModels()

    async def fake_fetch_all(_conn: Any, _sql: str, _params: Any = None) -> list[dict[str, Any]]:
        return [
            {
                "id": "embed-1",
                "display_name": "Qwen Embedding",
                "enabled": True,
                "config": {
                    "base_url": "https://api.siliconflow.cn/v1",
                    "model_name": "Qwen/Qwen3-Embedding-4B",
                    "purpose": "embedding",
                },
                "encrypted_key": "unused",
            }
        ]

    monkeypatch.setattr(
        "eap_api.knowledge_chunking_recommend.read_system_default_models", fake_defaults
    )
    monkeypatch.setattr("eap_api.knowledge_chunking_recommend.fetch_all", fake_fetch_all)

    with pytest.raises(ControlError) as exc_info:
        asyncio.run(resolve_recommendation_model(cast(Conn, object()), Settings()))
    assert exc_info.value.status == 422
    assert exc_info.value.code == "knowledge_recommendation_model_unavailable"


def test_recommend_chunking_parses_fenced_json_and_preserves_markdown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured_messages: list[dict[str, str]] = []

    async def fake_call_llm(
        _settings: Settings,
        _provider_config: dict[str, Any],
        messages: list[dict[str, str]],
    ) -> str:
        captured_messages.extend(messages)
        return (
            "```json\n"
            '{"document_type":"规章制度","reason":"条款编号清晰且每条篇幅紧凑，建议按双换行与 650 字符切片。",'
            '"separator":"\\n\\n","max_chunk_chars":650,"chunk_overlap":80,'
            '"remove_extra_spaces":true,"remove_urls_emails":false}\n'
            "```"
        )

    monkeypatch.setattr(
        "eap_api.knowledge_chunking_recommend._call_recommendation_llm", fake_call_llm
    )

    source_md = "# 差旅制度\n\n## 第一章 总则\n第1条 本制度适用于全体员工。\n\n## 第二章 住宿标准\n| 级别 | 限额 |\n| --- | --- |\n| 一线 | 850 |\n"
    original_snapshot = str(source_md)
    result = asyncio.run(
        recommend_chunking(
            Settings(),
            {
                "base_url": "https://api.siliconflow.cn/v1",
                "model": "deepseek-ai/DeepSeek-V4.1-Flash",
                "api_key": "test-key",
                "provider": "openai-compatible",
                "disable_thinking": True,
                "timeout_seconds": 30,
            },
            model_name="硅基流动 · DeepSeek-V4.1-Flash",
            title="员工差旅与费用报销制度",
            markdown=source_md,
        )
    )

    assert source_md == original_snapshot
    assert isinstance(result, ChunkingRecommendationView)
    assert result.document_type == "规章制度"
    assert "条款" in result.reason
    assert result.model_name == "硅基流动 · DeepSeek-V4.1-Flash"
    assert result.chunking_config.mode == "general"
    assert result.chunking_config.separator == "\n\n"
    assert result.chunking_config.max_chunk_chars == 650
    assert result.chunking_config.chunk_overlap == 80
    assert result.metrics.table_count == 1
    assert result.metrics.article_clause_count >= 2
    assert len(captured_messages) == 2
    assert "全篇结构诊断" in captured_messages[1]["content"]
