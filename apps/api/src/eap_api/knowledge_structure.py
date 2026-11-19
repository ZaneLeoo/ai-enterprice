"""Apply the standard chunker to parsed Markdown and retain source relationships."""

from __future__ import annotations

import hashlib
from typing import TYPE_CHECKING

from eap_api.control_errors import ControlError
from eap_api.knowledge_chunking import chunk_text, preprocess
from eap_api.knowledge_config import ChunkingConfig

if TYPE_CHECKING:
    from eap_api.knowledge_workflow import (
        DraftChunk,
        KnowledgeParsedDocument,
        KnowledgeParsedElement,
    )


def element_markdown(element: KnowledgeParsedElement) -> str:
    if element.asset_id:
        escaped = "".join(
            f"&#{ord(char)};" if char in "&<>[]\\\r\n" else char for char in element.content
        )
        return f"![{escaped}]({element.asset_id})"
    return element.content


def document_markdown(document: KnowledgeParsedDocument) -> str:
    if document.markdown is not None:
        return document.markdown
    return "\n\n".join(element_markdown(element) for element in document.elements)


def source_kind(kinds: list[str]) -> str:
    if "table" in kinds:
        return "table"
    return kinds[0] if len(kinds) == 1 else "text"


def split_document(document: KnowledgeParsedDocument, config: ChunkingConfig) -> list[DraftChunk]:
    from eap_api.knowledge_workflow import DraftChunk

    if config.mode != "general":
        raise ControlError(422, "knowledge_index_mode_invalid", "文档草稿请使用通用分段。")
    markdown = document_markdown(document)
    processed = preprocess(markdown, config, media_type="text/markdown")
    spans: list[tuple[int, int, KnowledgeParsedElement]] = []
    cursor = 0
    for element in document.elements:
        content = preprocess(element_markdown(element), config, media_type="text/markdown").strip()
        if not content:
            continue
        start = processed.find(content, cursor)
        if start < 0:
            raise ControlError(
                422, "knowledge_draft_invalid", "Markdown 与文档元素不一致，请刷新后重新保存。"
            )
        cursor = start + len(content)
        spans.append((start, cursor, element))

    result: list[DraftChunk] = []
    span_index = 0
    for chunk in chunk_text(markdown, config, media_type="text/markdown"):
        while span_index < len(spans) and spans[span_index][1] <= chunk.start:
            span_index += 1
        group: list[KnowledgeParsedElement] = []
        for start, end, element in spans[span_index:]:
            if start >= chunk.end:
                break
            if end > chunk.start:
                group.append(element)
        if not group:
            raise ControlError(
                422, "knowledge_draft_invalid", "分段缺少来源元素，请检查 Markdown。"
            )
        identity = f"{chunk.ordinal}:{chunk.start}:{chunk.end}:{chunk.text}"
        result.append(
            DraftChunk(
                id="c-" + hashlib.sha256(identity.encode()).hexdigest()[:24],
                kind=source_kind([element.kind for element in group]),
                content=chunk.text,
                element_ids=[element.id for element in group],
                pages=sorted({page for element in group for page in element.pages}),
                asset_ids=list(
                    dict.fromkeys(element.asset_id for element in group if element.asset_id)
                ),
                heading=group[0].heading,
            )
        )
    return result
