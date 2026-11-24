"""Regression contracts for separator-first splitting and Markdown extraction."""

from itertools import pairwise

import pytest

from eap_api.control_errors import ControlError
from eap_api.knowledge_chunking import chunk_text, chunker_fingerprint, preprocess
from eap_api.knowledge_config import ChunkingConfig
from eap_api.knowledge_structure import split_document
from eap_api.knowledge_workflow import KnowledgeParsedDocument, KnowledgeParsedElement


def test_whitespace_separator_merges_short_units_while_preserving_boundaries() -> None:
    text = "第一条设备流程。\n\n第二条报工流程。\n\n第三条复核流程。"
    merged = chunk_text(text)
    assert [c.text for c in merged] == [text]
    assert "".join(c.text for c in merged) == text

    hard_split_text = "第一条设备流程。第二条报工流程。第三条复核流程。"
    hard_chunks = chunk_text(hard_split_text, ChunkingConfig(separator="。"))
    assert [c.text for c in hard_chunks] == [
        "第一条设备流程。",
        "第二条报工流程。",
        "第三条复核流程。",
    ]
    assert "".join(c.text for c in hard_chunks) == hard_split_text
    assert all(b.start == a.end for a, b in pairwise(hard_chunks))


def test_overlap_only_splits_an_oversized_unit_without_crossing_hard_boundary() -> None:
    text = "短段\n\n" + "正文" * 180 + "\n\n尾段"
    config = ChunkingConfig(max_chunk_chars=100, chunk_overlap=20)
    chunks = chunk_text(text, config)
    assert chunks[0].text == "短段\n\n" and chunks[-1].text == "尾段"
    long = chunks[1:-1]
    assert long[0].start == chunks[0].end
    assert chunks[-1].start == long[-1].end
    assert all(b.start == a.end - 20 and b.start > a.start for a, b in pairwise(long))
    assert all(c.text == text[c.start : c.end] and len(c.text) <= 100 for c in chunks)
    assert chunks[-1].end == len(text)


@pytest.mark.parametrize("separator", ["[.*]", "结束", "\\n\\n", "🙂"])
def test_custom_separators_are_literal_and_kept_in_source_offsets(separator: str) -> None:
    text = separator.join(["第一段", "第二段", "第三段"])
    chunks = chunk_text(text, ChunkingConfig(separator=separator))
    assert len(chunks) == 3
    assert [c.text for c in chunks] == ["第一段" + separator, "第二段" + separator, "第三段"]
    assert all(c.text == text[c.start : c.end] for c in chunks)
    assert [c.ordinal for c in chunks] == [0, 1, 2]


def test_markdown_sections_keep_their_heading_with_body_without_kb_specific_rules() -> None:
    # Synthetic business examples only; no copy of the user's private document.
    text = "# 维修手册\r\n\r\n适用于工作站的维修知识。\r\n\r\n" + "\r\n\r\n".join(
        f"## 条目-{n:03d}：常见故障\r\n\r\n症状：设备无法启动。\r\n处理：检查供电。"
        for n in range(1, 41)
    )
    config = ChunkingConfig(max_chunk_chars=800, chunk_overlap=100)
    processed = preprocess(text, config, media_type="text/markdown")
    chunks = chunk_text(text, config, media_type="text/markdown")
    assert len(chunks) == 41
    assert chunks[0].text.startswith("# 维修手册\n适用于")
    for n, chunk in enumerate(chunks[1:], 1):
        assert chunk.text.startswith(f"## 条目-{n:03d}：常见故障\n症状：")
        assert "处理：检查供电。" in chunk.text
    assert all(c.text == processed[c.start : c.end] for c in chunks)
    assert all(b.start == a.end for a, b in pairwise(chunks))
    plain = chunk_text(text, media_type="text/plain")
    assert len(plain) == 2
    assert all(len(c.text) <= config.max_chunk_chars for c in plain)


def test_markdown_headings_are_boundaries_without_a_blank_before_the_heading() -> None:
    text = "前言。\n## 第一节\n\n第一节正文。\n## 第二节\n\n第二节正文。"
    chunks = chunk_text(text, media_type="text/markdown")
    assert [c.text for c in chunks] == [
        "前言。\n",
        "## 第一节\n第一节正文。\n",
        "## 第二节\n第二节正文。",
    ]


@pytest.mark.parametrize("separator", ["#", "##", "###", "## "])
def test_heading_separator_keeps_markdown_markers_with_their_title(separator: str) -> None:
    text = (
        "# 维修手册\n\n适用范围。\n\n"
        "## 第一章 日常保养计划\n\n每日检查油位。\n"
        "| 项目 | 标准 |\n| --- | --- |\n| 油位 | 1/2以上 |\n\n"
        "### 第二章 故障代码表\n\n先记录代码再复位。"
    )
    config = ChunkingConfig(separator=separator)
    processed = preprocess(text, config, media_type="text/markdown")
    chunks = chunk_text(text, config, media_type="text/markdown")
    assert len(chunks) == 3
    assert chunks[0].text.startswith("# 维修手册\n适用范围。")
    assert chunks[1].text.startswith("## 第一章 日常保养计划\n每日检查油位。")
    assert "| 油位 | 1/2以上 |" in chunks[1].text
    assert chunks[2].text == "### 第二章 故障代码表\n先记录代码再复位。"
    assert "".join(chunk.text for chunk in chunks) == processed
    assert all(chunk.text == processed[chunk.start : chunk.end] for chunk in chunks)


def test_heading_marker_protection_preserves_literal_separators_in_body_and_plain_text() -> None:
    text = "## 章节\n\n正文甲##正文乙"
    config = ChunkingConfig(separator="##")
    markdown = chunk_text(text, config, media_type="text/markdown")
    assert [chunk.text for chunk in markdown] == ["## 章节\n正文甲##", "正文乙"]
    plain = chunk_text(text, config, media_type="text/plain")
    assert [chunk.text for chunk in plain] == ["##", " 章节\n\n正文甲##", "正文乙"]


@pytest.mark.parametrize("fence", ["```", "~~~~"])
def test_code_fences_do_not_create_fake_sections_or_remove_their_blank_lines(fence: str) -> None:
    text = (
        f"## 真实标题\n\n说明。\n{fence}python\n# 代码注释\n\nprint('代码')\n{fence}\n"
        "## 下一节\n\n正文。"
    )
    config = ChunkingConfig(separator="结束", remove_extra_spaces=False)
    chunks = chunk_text(text, config, media_type="text/markdown")
    assert len(chunks) == 2
    assert "# 代码注释\n\nprint('代码')" in chunks[0].text
    assert chunks[1].text == "## 下一节\n正文。"
    assert all(c.text.startswith("## ") for c in chunks)


def test_blank_units_are_omitted_and_chunk_count_is_bounded() -> None:
    chunks = chunk_text("\n\n甲\n\n\n\n乙\n\n", ChunkingConfig(remove_extra_spaces=False))
    assert [c.text for c in chunks] == ["甲\n\n\n\n乙\n\n"]
    with pytest.raises(ControlError, match="knowledge_chunks_invalid"):
        chunk_text("甲|" * 4001, ChunkingConfig(separator="|"))


def test_legacy_jobs_keep_previous_algorithm_and_fingerprint_distinguishes_new_work() -> None:
    text = "说明。\n\n" + "\n\n".join(f"## 条目-{n}\n\n" + "故障处理流程。" * 8 for n in range(10))
    config = ChunkingConfig(max_chunk_chars=400, chunk_overlap=30)
    legacy = chunk_text(text, config, media_type="text/markdown", legacy=True)
    current = chunk_text(text, config, media_type="text/markdown")
    assert len(legacy) < len(current) == 11
    processed = preprocess(text, config, media_type="text/markdown", legacy=True)
    assert all(c.text == processed[c.start : c.end] for c in legacy)
    assert all(b.start == a.end - 30 for a, b in pairwise(legacy))
    assert ":v7:" in chunker_fingerprint(config)


def test_bodyless_markdown_heading_merges_forward_into_next_section() -> None:
    text = "## 附件：随机备件清单（第 2 页）\n\n## 一、随箱交付易损备件\n内容正文"
    for separator in ("\n\n", "##"):
        config = ChunkingConfig(separator=separator, max_chunk_chars=800)
        chunks = chunk_text(text, config, media_type="text/markdown")
        assert len(chunks) == 1
        assert "## 附件：随机备件清单（第 2 页）" in chunks[0].text
        assert "## 一、随箱交付易损备件" in chunks[0].text
        assert "内容正文" in chunks[0].text


def test_adjacent_short_whitespace_paragraphs_merge_up_to_max_chunk_chars() -> None:
    lines = [f"第{i:02d}行：主轴温度与润滑油压正常。" for i in range(1, 21)]
    text = "\n\n".join(lines)
    config = ChunkingConfig(max_chunk_chars=150, chunk_overlap=20)
    chunks = chunk_text(text, config)
    assert 1 < len(chunks) < 10
    assert all(len(c.text) <= 150 for c in chunks)
    assert "".join(c.text for c in chunks) == text
    assert all(b.start == a.end for a, b in pairwise(chunks))
    for line in lines:
        assert any(line in c.text for c in chunks)


def test_markdown_tables_remain_isolated_when_merging_short_paragraphs() -> None:
    text = (
        "第一段说明。\n\n"
        "第二段补充。\n\n"
        "| 项目 | 标准 |\n| --- | --- |\n| 油位 | 1/2以上 |\n\n"
        "第三段总结。\n\n"
        "第四段备注。"
    )
    chunks = chunk_text(text, ChunkingConfig(max_chunk_chars=800), media_type="text/markdown")
    assert [c.text for c in chunks] == [
        "第一段说明。\n\n第二段补充。\n\n",
        "| 项目 | 标准 |\n| --- | --- |\n| 油位 | 1/2以上 |\n\n",
        "第三段总结。\n\n第四段备注。",
    ]


def test_markdown_headings_stay_attached_to_body_and_never_merge_across_headings() -> None:
    text = "## 第一节\n\n短正文甲。\n\n## 第二节\n\n短正文乙。\n\n### 第三节\n\n短正文丙。"
    chunks = chunk_text(text, ChunkingConfig(max_chunk_chars=800), media_type="text/markdown")
    assert [c.text for c in chunks] == [
        "## 第一节\n短正文甲。\n\n",
        "## 第二节\n短正文乙。\n\n",
        "### 第三节\n短正文丙。",
    ]


@pytest.mark.parametrize("separator", ["END", "结束", "[.*]", "##"])
def test_non_whitespace_custom_separators_remain_literal_hard_splits(separator: str) -> None:
    text = separator.join(["短甲", "短乙", "短丙"])
    chunks = chunk_text(text, ChunkingConfig(separator=separator, max_chunk_chars=800))
    assert [c.text for c in chunks] == ["短甲" + separator, "短乙" + separator, "短丙"]


def test_oversized_markdown_table_splits_on_row_boundaries_and_repeats_header() -> None:
    header = "| 编号 | 备件型号 | 保养要求 |\n| --- | --- | --- |\n"
    rows = [
        f"| R-{idx:02d} | SP-FL40U-{idx:02d} | 每班检查油位并记录扭矩 |" for idx in range(1, 16)
    ]
    table_text = header + "\n".join(rows)
    config = ChunkingConfig(max_chunk_chars=260, chunk_overlap=20)

    chunks = chunk_text(table_text, config, media_type="text/markdown")
    assert len(chunks) > 2
    assert all(len(c.text) <= 260 for c in chunks)
    # Chunk #1 preserves original 2-line header; continuation chunks repeat it.
    for idx, chunk in enumerate(chunks):
        assert chunk.text.startswith(header), f"chunk {idx} missing repeated header"
        body_lines = [line for line in chunk.text.splitlines() if line.strip()][2:]
        assert body_lines
        for line in body_lines:
            assert line.startswith("| R-") and line.endswith("|")

    # Every original body row appears intact across the split chunks.
    combined_body = "\n".join(
        line for chunk in chunks for line in chunk.text.splitlines()[2:] if line.strip()
    )
    for row in rows:
        assert row in combined_body

    # split_document() maps every continuation chunk back to the table ParsedElement & pages.
    doc = KnowledgeParsedDocument(
        elements=[
            KnowledgeParsedElement(
                id="intro",
                kind="text",
                content="设备备件清单说明如下。",
                heading="备件清单",
                pages=[3],
            ),
            KnowledgeParsedElement(
                id="tbl-1",
                kind="table",
                content=table_text,
                heading="备件清单",
                pages=[4, 5],
            ),
        ]
    )
    draft_chunks = split_document(doc, config)
    table_draft_chunks = [c for c in draft_chunks if "| 编号 | 备件型号 | 保养要求 |" in c.content]
    assert len(table_draft_chunks) == len(chunks)
    for draft_chunk in table_draft_chunks:
        assert draft_chunk.kind == "table"
        assert draft_chunk.element_ids == ["tbl-1"]
        assert draft_chunk.pages == [4, 5]


def test_markdown_table_fallback_when_header_or_single_row_exceeds_budget() -> None:
    # Case 1: Table header itself leaves < 20 chars budget -> safe fallback without infinite loop.
    wide_header = (
        "| 非常长的第一列表头名称用于超出预算检测 | 非常长的第二列表头名称用于超出预算检测 | 第三列 |\n"
        "| --- | --- | --- |\n"
    )
    wide_table = wide_header + "| 值甲 | 值乙 | 值丙 |\n| 值丁 | 值戊 | 值己 |"
    cfg_small = ChunkingConfig(max_chunk_chars=100, chunk_overlap=10)
    fallback_chunks = chunk_text(wide_table, cfg_small, media_type="text/markdown")
    assert fallback_chunks
    assert all(len(c.text) <= 100 for c in fallback_chunks)

    # Case 2: Single body row exceeds max_chunk_chars -> bounded chunks, no infinite loop.
    short_header = "| 项目 | 说明 |\n| --- | --- |\n"
    giant_row = "| A-01 | " + "长参数说明" * 45 + " |"
    giant_table = short_header + giant_row + "\n| A-02 | 正常短行 |"
    cfg_row = ChunkingConfig(max_chunk_chars=120, chunk_overlap=10)
    row_chunks = chunk_text(giant_table, cfg_row, media_type="text/markdown")
    assert len(row_chunks) >= 3
    assert all(len(c.text) <= 120 for c in row_chunks)
    assert any("| A-02 | 正常短行 |" in c.text for c in row_chunks)
