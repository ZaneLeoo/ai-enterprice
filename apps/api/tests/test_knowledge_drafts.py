from typing import Any

import pytest

from eap_api.control_errors import ControlError
from eap_api.knowledge_chunking import chunk_text
from eap_api.knowledge_config import ChunkingConfig
from eap_api.knowledge_structure import document_markdown, element_markdown, split_document
from eap_api.knowledge_workflow import (
    DraftChunk,
    KnowledgeParsedDocument,
    KnowledgeParsedElement,
    normalized_chunks,
)


def test_manual_edits_use_server_owned_asset_and_page_relationships() -> None:
    draft: dict[str, Any] = {
        "parsed": {
            "elements": [
                {"id": "a", "kind": "image", "pages": [3], "asset_id": "photo"},
                {"id": "b", "kind": "text", "pages": [4]},
            ]
        }
    }
    edited = DraftChunk(
        id="edited",
        content="人工修正内容",
        element_ids=["a", "b"],
        pages=[99],
        asset_ids=["another-document-image"],
        kind="fabricated",
    )
    result = normalized_chunks(draft, [edited])
    assert result[0].pages == [3, 4]
    assert result[0].asset_ids == ["photo"]
    assert result[0].kind == "text"
    assert result[0].content == edited.content


def test_unknown_sources_duplicate_ids_and_empty_publications_fail() -> None:
    draft: dict[str, Any] = {
        "parsed": {
            "elements": [
                {"id": "a", "kind": "text", "pages": []},
            ]
        }
    }
    with pytest.raises(ControlError):
        normalized_chunks(draft, [DraftChunk(id="x", content="正文", element_ids=["other"])])
    chunk = DraftChunk(id="x", content="正文", element_ids=["a"])
    with pytest.raises(ControlError):
        normalized_chunks(draft, [chunk, chunk])
    with pytest.raises(ControlError):
        normalized_chunks(draft, [chunk.model_copy(update={"enabled": False})])


def maintenance_document() -> KnowledgeParsedDocument:
    elements = [
        KnowledgeParsedElement(
            id="heading", kind="text", content="## 保养", heading="保养", pages=[1]
        ),
        KnowledgeParsedElement(
            id="desc",
            kind="text",
            content="下表为每日保养项目与标准。",
            heading="保养",
            pages=[1],
        ),
        KnowledgeParsedElement(
            id="table",
            kind="table",
            content="| 项目 | 标准 |\n| --- | --- |\n| 油位 | 1/2 以上 |",
            rows=[["项目", "标准"], ["油位", "1/2 以上"]],
            pages=[2],
            heading="保养",
        ),
    ]
    return KnowledgeParsedDocument(elements=elements)


def test_drafts_use_the_same_separator_rules_as_the_existing_markdown_chunker() -> None:
    document = maintenance_document()
    config = ChunkingConfig()
    chunks = split_document(document, config)
    assert [chunk.content for chunk in chunks] == [
        chunk.text
        for chunk in chunk_text(document_markdown(document), config, media_type="text/markdown")
    ]
    assert len(chunks) == 2
    assert "下表为每日保养项目与标准。" in chunks[0].content
    assert "| 项目 | 标准 |" in chunks[1].content
    assert chunks[0].element_ids == ["heading", "desc"]
    assert chunks[1].element_ids == ["table"]
    assert chunks[0].pages == [1] and chunks[1].pages == [2]


def test_removing_the_blank_separator_merges_description_and_table() -> None:
    document = maintenance_document()
    document.markdown = document_markdown(document).replace("\n\n", "\n")
    chunks = split_document(document, ChunkingConfig())
    assert len(chunks) == 1
    assert chunks[0].element_ids == ["heading", "desc", "table"]
    assert chunks[0].kind == "table" and chunks[0].pages == [1, 2]
    assert chunks[0].content == document.markdown
    normalized = normalized_chunks({"parsed": document.model_dump()}, chunks)
    assert normalized[0].content == document.markdown and normalized[0].kind == "table"


def test_heading_delimiter_does_not_publish_empty_heading_chunks() -> None:
    document = maintenance_document()
    chunks = split_document(document, ChunkingConfig(separator="##"))
    assert len(chunks) == 1
    assert chunks[0].content.startswith("## 保养\n下表为每日保养项目与标准。")
    assert chunks[0].element_ids == ["heading", "desc", "table"]
    assert chunks[0].kind == "table" and chunks[0].pages == [1, 2]


@pytest.mark.parametrize("separator", ["", "\n", "\n\n", "|", "[.*]"])
def test_custom_separator_length_overlap_and_cleanup_follow_existing_config(separator: str) -> None:
    document = maintenance_document()
    document.elements[1].content += (
        " 请参阅 https://example.com 或 reader@example.com。" + "正文 " * 80
    )
    config = ChunkingConfig(
        separator=separator, max_chunk_chars=100, chunk_overlap=25, remove_urls_emails=True
    )
    chunks = split_document(document, config)
    expected = chunk_text(document_markdown(document), config, media_type="text/markdown")
    assert [chunk.content for chunk in chunks] == [chunk.text for chunk in expected]
    assert all(len(chunk.content) <= 100 and chunk.element_ids for chunk in chunks)
    assert all("example.com" not in chunk.content for chunk in chunks)


def test_markdown_spacing_and_repeated_element_sources_survive_rechunking() -> None:
    document = KnowledgeParsedDocument(
        elements=[
            KnowledgeParsedElement(
                id="first", kind="text", content="重复文字", heading="", pages=[1]
            ),
            KnowledgeParsedElement(
                id="second", kind="text", content="重复文字", heading="", pages=[2]
            ),
        ],
        markdown="重复文字\n\n\n\n重复文字\n",
    )
    config = ChunkingConfig(remove_extra_spaces=False)
    chunks = split_document(document, config)
    assert [chunk.element_ids for chunk in chunks] == [["first", "second"]]
    assert [chunk.pages for chunk in chunks] == [[1, 2]]
    assert document_markdown(document) == "重复文字\n\n\n\n重复文字\n"


def test_split_document_maps_merged_chunks_to_all_contributing_sources() -> None:
    document = KnowledgeParsedDocument(
        elements=[
            KnowledgeParsedElement(
                id="intro-1", kind="text", content="第一步：检查总电源。", heading="操作", pages=[1]
            ),
            KnowledgeParsedElement(
                id="img-1",
                kind="image",
                content="电源开关位置图",
                heading="操作",
                pages=[2],
                asset_id="img-a",
            ),
            KnowledgeParsedElement(
                id="intro-2",
                kind="text",
                content="第二步：确认指示灯常亮。",
                heading="操作",
                pages=[3],
            ),
            KnowledgeParsedElement(
                id="img-2",
                kind="image",
                content="指示灯面板图",
                heading="操作",
                pages=[3],
                asset_id="img-b",
            ),
            KnowledgeParsedElement(
                id="table-1",
                kind="table",
                content="| 指标 | 正常值 |\n| --- | --- |\n| 电压 | 220V |",
                rows=[["指标", "正常值"], ["电压", "220V"]],
                heading="操作",
                pages=[4],
            ),
        ]
    )
    chunks = split_document(document, ChunkingConfig(max_chunk_chars=800))
    assert len(chunks) == 2
    assert chunks[0].element_ids == ["intro-1", "img-1", "intro-2", "img-2"]
    assert chunks[0].pages == [1, 2, 3]
    assert chunks[0].asset_ids == ["img-a", "img-b"]
    assert chunks[1].kind == "table"
    assert chunks[1].element_ids == ["table-1"]
    assert chunks[1].pages == [4]
    assert chunks[1].asset_ids == []


def test_image_and_table_sources_are_retained_in_a_combined_chunk() -> None:
    document = maintenance_document()
    document.elements.append(
        KnowledgeParsedElement(
            id="image",
            kind="image",
            content="油位视窗",
            heading="保养",
            pages=[3],
            asset_id="photo",
        )
    )
    chunks = split_document(document, ChunkingConfig(separator=""))
    assert len(chunks) == 1
    assert chunks[0].asset_ids == ["photo"] and chunks[0].pages == [1, 2, 3]


def test_image_description_escapes_markdown_and_retains_assets_in_every_split() -> None:
    image = KnowledgeParsedElement(
        id="picture",
        kind="image",
        content="阀门 [A] 与 B & C\n沿 C:\\pump 方向 → 压力 2.5 MPa" * 8,
        heading="保养",
        pages=[3],
        asset_id="photo",
    )
    rendered = element_markdown(image)
    assert "&#91;A&#93;" in rendered and "&#10;" in rendered and "&#92;" in rendered
    document = KnowledgeParsedDocument(elements=[image])
    chunks = split_document(document, ChunkingConfig(max_chunk_chars=100, chunk_overlap=20))
    assert len(chunks) > 1
    assert all(chunk.asset_ids == ["photo"] and chunk.pages == [3] for chunk in chunks)
    assert [chunk.content for chunk in chunks] == [
        chunk.text
        for chunk in chunk_text(
            rendered,
            ChunkingConfig(max_chunk_chars=100, chunk_overlap=20),
            media_type="text/markdown",
        )
    ]


def test_knowledge_parsed_element_caption_default_and_serialization() -> None:
    default_el = KnowledgeParsedElement(
        id="img-default",
        kind="image",
        content="图片描述",
        heading="第一章",
        pages=[1],
        asset_id="image-1",
    )
    assert default_el.caption is None
    assert default_el.model_dump()["caption"] is None

    captioned_el = KnowledgeParsedElement(
        id="img-captioned",
        kind="image",
        content="图注说明",
        heading="第二章",
        pages=[2],
        asset_id="image-2",
        caption="图 2-1 主轴结构示意图",
    )
    dumped = captioned_el.model_dump()
    assert dumped["caption"] == "图 2-1 主轴结构示意图"
    roundtrip = KnowledgeParsedDocument.model_validate({"elements": [dumped]})
    assert roundtrip.elements[0].caption == "图 2-1 主轴结构示意图"
