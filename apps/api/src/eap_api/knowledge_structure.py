"""Apply the standard chunker to parsed Markdown and retain source relationships."""

from __future__ import annotations

import hashlib
from typing import TYPE_CHECKING, Any, cast

from eap_api.control_errors import ControlError
from eap_api.knowledge_chunking import chunk_text, preprocess
from eap_api.knowledge_config import ChunkingConfig

if TYPE_CHECKING:
    from eap_api.knowledge_workflow import (
        DraftChunk,
        KnowledgeParsedDocument,
        KnowledgeParsedElement,
        KnowledgeSourceBox,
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


def merge_element_positions(group: list[KnowledgeParsedElement]) -> list[KnowledgeSourceBox]:
    """Aggregate normalized PDF bounding boxes per page, coalescing vertically adjacent blocks."""
    from eap_api.knowledge_workflow import KnowledgeSourceBox

    by_page: dict[int, list[tuple[float, float, float, float]]] = {}
    for element in group:
        for raw_item in cast(list[object], element.positions):
            if not isinstance(raw_item, dict):
                continue
            raw = cast(dict[str, Any], raw_item)
            page = raw.get("page")
            x0, y0, x1, y1 = raw.get("x0"), raw.get("y0"), raw.get("x1"), raw.get("y1")
            if (
                not isinstance(page, int)
                or isinstance(page, bool)
                or page < 1
                or not all(
                    isinstance(v, (int, float)) and not isinstance(v, bool)
                    for v in (x0, y0, x1, y1)
                )
            ):
                continue
            fx0 = max(0.0, min(1.0, float(x0)))  # type: ignore[arg-type]
            fy0 = max(0.0, min(1.0, float(y0)))  # type: ignore[arg-type]
            fx1 = max(0.0, min(1.0, float(x1)))  # type: ignore[arg-type]
            fy1 = max(0.0, min(1.0, float(y1)))  # type: ignore[arg-type]
            if fx1 <= fx0 or fy1 <= fy0:
                continue
            by_page.setdefault(page, []).append((fx0, fy0, fx1, fy1))

    merged_boxes: list[KnowledgeSourceBox] = []
    for page in sorted(by_page):
        rects = sorted(by_page[page], key=lambda item: (item[1], item[0]))
        coalesced: list[list[float]] = []
        for rx0, ry0, rx1, ry1 in rects:
            if coalesced:
                prev = coalesced[-1]
                horiz_overlap = min(prev[2], rx1) - max(prev[0], rx0)
                min_width = min(prev[2] - prev[0], rx1 - rx0)
                vert_gap = ry0 - prev[3]
                # Coalesce consecutive paragraph/heading blocks in the same column (< 3.2% page gap).
                if vert_gap <= 0.032 and horiz_overlap >= min_width * 0.35:
                    prev[0] = min(prev[0], rx0)
                    prev[1] = min(prev[1], ry0)
                    prev[2] = max(prev[2], rx1)
                    prev[3] = max(prev[3], ry1)
                    continue
            coalesced.append([rx0, ry0, rx1, ry1])
        for box in coalesced:
            if len(merged_boxes) >= 60:
                break
            merged_boxes.append(
                KnowledgeSourceBox(
                    page=page,
                    x0=round(box[0], 4),
                    y0=round(box[1], 4),
                    x1=round(box[2], 4),
                    y1=round(box[3], 4),
                )
            )
    return merged_boxes


def parse_stored_positions(raw_positions: Any) -> list[dict[str, Any]]:
    """Validate stored chunk position dicts safely; ignore malformed legacy entries."""
    if not isinstance(raw_positions, list):
        return []
    valid: list[dict[str, Any]] = []
    for raw_item in cast(list[object], raw_positions)[:200]:
        if not isinstance(raw_item, dict):
            continue
        item = cast(dict[str, Any], raw_item)
        page = item.get("page")
        x0, y0, x1, y1 = item.get("x0"), item.get("y0"), item.get("x1"), item.get("y1")
        if (
            not isinstance(page, int)
            or isinstance(page, bool)
            or page < 1
            or not all(
                isinstance(v, (int, float)) and not isinstance(v, bool) for v in (x0, y0, x1, y1)
            )
        ):
            continue
        fx0, fy0, fx1, fy1 = float(x0), float(y0), float(x1), float(y1)  # type: ignore[arg-type]
        if 0.0 <= fx0 < fx1 <= 1.0 and 0.0 <= fy0 < fy1 <= 1.0:
            valid.append(
                {
                    "page": page,
                    "x0": round(fx0, 4),
                    "y0": round(fy0, 4),
                    "x1": round(fx1, 4),
                    "y1": round(fy1, 4),
                }
            )
    return valid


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
                positions=merge_element_positions(group),
                heading=group[0].heading,
            )
        )
    return result
