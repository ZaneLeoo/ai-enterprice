"""Shared structured parsers for DOCX, XLSX, PPTX and TXT/Markdown documents.

Reused directly by temporary chat attachments (``attachment_parser``), synchronous preview
(``knowledge_parser``) and the knowledge-base background worker (``NativeOfficeTextParser``).
"""

from __future__ import annotations

import hashlib
import io
import posixpath
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from docx import Document
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P
from docx.table import Table
from docx.text.paragraph import Paragraph

from eap_api.document_parsing.base import ParsedDocumentResult, ParsedElement
from eap_api.document_parsing.errors import DocumentParseError
from eap_api.document_parsing.media import (
    MAX_VISUAL_RENDER_SIDE,
    MIN_EMBEDDED_IMAGE_SIDE,
    decode_text_bytes,
    markdown_table,
    normalize_visual_bytes,
    open_safe_ooxml,
    safe_xml_root,
)

TEXT_MEDIA_TYPES = frozenset({"text/plain", "text/markdown"})
DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
XLSX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
PPTX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
OFFICE_MEDIA_TYPES = frozenset({DOCX_MEDIA_TYPE, XLSX_MEDIA_TYPE, PPTX_MEDIA_TYPE})
SUPPORTED_NATIVE_OFFICE_TYPES = TEXT_MEDIA_TYPES | OFFICE_MEDIA_TYPES

_REL_EMBED_ATTR = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed"
_REL_ID_ATTR = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
_A_NS = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
_XLSX_NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
_OFFICE_REL_NS = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"

_CAPTION_RE = re.compile(
    r"^(?:图|表|Figure|Fig\.?|Table)\s*[\d一二三四五六七八九十]", re.IGNORECASE
)


@dataclass(frozen=True)
class ExtractedImage:
    index: int
    mime_type: str
    extension: str
    data: bytes
    width: int
    height: int
    page: int | None = None
    caption: str | None = None


@dataclass(frozen=True)
class StructuredBlock:
    kind: Literal["text", "table", "image"]
    content: str
    heading: str = ""
    pages: tuple[int, ...] = ()
    rows: tuple[tuple[str, ...], ...] | None = None
    image_index: int | None = None
    caption: str | None = None
    in_table_cell: bool = False


@dataclass(frozen=True)
class StructuredOfficeResult:
    blocks: tuple[StructuredBlock, ...]
    images: tuple[ExtractedImage, ...] = ()
    page_count: int | None = None
    truncated: bool = False
    skipped_images: int = 0
    raw_text: str | None = None
    metadata: dict[str, Any] = field(default_factory=lambda: dict[str, Any]())


def _extract_xml_image_rids(element: Any) -> list[str]:
    rids: list[str] = []
    for node in element.iter():
        tag = str(getattr(node, "tag", ""))
        if tag.endswith("}blip") or tag == "blip":
            rid = node.get(_REL_EMBED_ATTR)
            if isinstance(rid, str) and rid:
                rids.append(rid)
        elif tag.endswith("}imagedata") or tag == "imagedata":
            rid = node.get(_REL_ID_ATTR)
            if isinstance(rid, str) and rid:
                rids.append(rid)
    return rids


def _docx_heading_prefix(style_name: str) -> str | None:
    lower = style_name.strip().lower()
    if lower in {"title", "标题"}:
        return "# "
    match = re.match(r"^heading\s*([1-6])$", lower)
    if match:
        level = int(match.group(1))
        return "#" * min(6, max(1, level)) + " "
    if lower.startswith("heading"):
        return "## "
    zh_match = re.match(r"^标题\s*([1-6])$", lower)
    if zh_match:
        level = int(zh_match.group(1))
        return "#" * min(6, max(1, level)) + " "
    return None


def extract_docx_structured(
    data: bytes,
    *,
    max_images: int | None = None,
    image_format: Literal["JPEG", "PNG"] = "PNG",
    deduplicate_merged_table_cells: bool = False,
    flat_headings: bool = False,
    inline_table_image_anchors: bool = False,
) -> StructuredOfficeResult:
    """Parse DOCX in reading order with heading hierarchy, clean tables, and embedded images."""
    with open_safe_ooxml(data, "word/document.xml"):
        pass
    try:
        doc = Document(io.BytesIO(data))
    except Exception:  # noqa: BLE001
        raise DocumentParseError(
            "attachment_invalid_file", "Word 文档无法解析，可能已损坏。"
        ) from None

    blocks: list[StructuredBlock] = []
    images: list[ExtractedImage] = []
    seen_hashes: set[str] = set()
    skipped_images = 0
    heading = ""
    rels = doc.part.rels

    def collect_images(xml_node: Any, caption: str | None = None) -> list[ExtractedImage]:
        nonlocal skipped_images
        found: list[ExtractedImage] = []
        for rid in _extract_xml_image_rids(xml_node):
            rel = rels.get(rid)
            if rel is None or rel.is_external:
                continue
            try:
                blob = rel.target_part.blob
            except Exception:  # noqa: BLE001, S112
                continue
            raw_bytes = bytes(blob)
            if not raw_bytes:
                continue
            digest = hashlib.sha256(raw_bytes).hexdigest()
            if digest in seen_hashes:
                continue
            normalized = normalize_visual_bytes(
                raw_bytes,
                min_side=MIN_EMBEDDED_IMAGE_SIDE,
                max_side=MAX_VISUAL_RENDER_SIDE,
                reject_blank=False,
                output_format=image_format,
            )
            if normalized is None:
                continue
            seen_hashes.add(digest)
            if max_images is not None and len(images) >= max_images:
                skipped_images += 1
                continue
            idx = len(images) + 1
            img_bytes, mime, ext, width, height = normalized
            extracted = ExtractedImage(
                index=idx,
                mime_type=mime,
                extension=ext,
                data=img_bytes,
                width=width,
                height=height,
                page=None,
                caption=caption,
            )
            images.append(extracted)
            found.append(extracted)
        return found

    element: Any = doc.element
    for child in list(element.body.iterchildren()):
        if isinstance(child, CT_P):
            para = Paragraph(child, doc)
            text = para.text.strip()
            style_name = (para.style.name if para.style else "") or ""
            if not text:
                prefix = None
            elif flat_headings:
                prefix = "## " if style_name.startswith("Heading") else None
            else:
                prefix = _docx_heading_prefix(style_name)
            caption_hint = text if text and _CAPTION_RE.match(text) else None
            para_images = collect_images(child, caption=caption_hint)
            if text:
                rendered = f"{prefix}{text}" if prefix else text
                if prefix:
                    heading = rendered
                blocks.append(StructuredBlock(kind="text", content=rendered, heading=heading))
            for img in para_images:
                blocks.append(
                    StructuredBlock(
                        kind="image",
                        content=img.caption or "文档图片",
                        heading=heading,
                        image_index=img.index,
                        caption=img.caption,
                    )
                )
        elif isinstance(child, CT_Tbl):
            table = Table(child, doc)
            rows: list[list[str]] = []
            seen_tcs: set[Any] = set()
            table_images: list[ExtractedImage] = []
            for row in table.rows:
                row_values: list[str] = []
                row_seen_tcs: set[Any] = set()
                for cell in row.cells:
                    tc: Any = cell._tc  # pyright: ignore[reportPrivateUsage]
                    if deduplicate_merged_table_cells and tc in row_seen_tcs:
                        row_values.append("")
                        continue
                    row_seen_tcs.add(tc)
                    cell_text = cell.text.replace("\r\n", " ").replace("\n", " ").strip()
                    if tc not in seen_tcs:
                        seen_tcs.add(tc)
                        cell_imgs = collect_images(tc)
                        if cell_imgs:
                            table_images.extend(cell_imgs)
                            if inline_table_image_anchors:
                                anchors = " ".join(f"[图片 #{img.index}]" for img in cell_imgs)
                                cell_text = f"{cell_text} {anchors}".strip()
                    row_values.append(cell_text)
                if any(row_values):
                    rows.append(row_values)
            if rows:
                blocks.append(
                    StructuredBlock(
                        kind="table",
                        content=markdown_table(rows),
                        heading=heading,
                        rows=tuple(tuple(r) for r in rows),
                    )
                )
            for img in table_images:
                blocks.append(
                    StructuredBlock(
                        kind="image",
                        content=img.caption or "文档图片",
                        heading=heading,
                        image_index=img.index,
                        caption=img.caption,
                        in_table_cell=True,
                    )
                )

    return StructuredOfficeResult(
        blocks=tuple(blocks),
        images=tuple(images),
        page_count=None,
        truncated=False,
        skipped_images=skipped_images,
        metadata={"format": "docx", "image_count": len(images)},
    )


def _col_ref_to_index(cell_ref: str) -> int:
    col = 0
    for ch in cell_ref:
        if "A" <= ch <= "Z":
            col = col * 26 + (ord(ch) - ord("A") + 1)
        elif "a" <= ch <= "z":
            col = col * 26 + (ord(ch) - ord("a") + 1)
        else:
            break
    return max(0, col - 1)


def extract_xlsx_structured(
    data: bytes,
    *,
    max_sheets: int | None = None,
    max_rows_per_sheet: int | None = None,
    max_cols_per_sheet: int | None = None,
) -> StructuredOfficeResult:
    """Parse XLSX workbooks into per-sheet heading + table blocks, preserving sheet index as page."""
    blocks: list[StructuredBlock] = []
    sheet_summaries: list[dict[str, Any]] = []
    truncated = False

    with open_safe_ooxml(data, "xl/workbook.xml") as archive:
        names = set(archive.namelist())
        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in names:
            ss_root = safe_xml_root(archive.read("xl/sharedStrings.xml"))
            for si in ss_root.findall(f"{_XLSX_NS}si"):
                shared_strings.append("".join(t.text or "" for t in si.iter(f"{_XLSX_NS}t")))

        rel_targets: dict[str, str] = {}
        if "xl/_rels/workbook.xml.rels" in names:
            rels_root = safe_xml_root(archive.read("xl/_rels/workbook.xml.rels"))
            for rel in rels_root:
                rid = rel.get("Id")
                target = rel.get("Target")
                if rid and target:
                    normalized = target.lstrip("/")
                    if not normalized.startswith("xl/"):
                        normalized = "xl/" + normalized
                    rel_targets[rid] = normalized

        wb_root = safe_xml_root(archive.read("xl/workbook.xml"))
        sheet_entries: list[tuple[str, str]] = []
        for idx, sheet in enumerate(wb_root.findall(f".//{_XLSX_NS}sheet"), start=1):
            title = sheet.get("name") or f"Sheet{idx}"
            rid = sheet.get(f"{_OFFICE_REL_NS}id")
            target = rel_targets.get(rid or "", f"xl/worksheets/sheet{idx}.xml")
            if target in names:
                sheet_entries.append((title, target))

        if max_sheets is not None and len(sheet_entries) > max_sheets:
            truncated = True
        selected_sheets = sheet_entries[:max_sheets] if max_sheets is not None else sheet_entries

        for sheet_idx, (sheet_name, target) in enumerate(selected_sheets, start=1):
            sheet_root = safe_xml_root(archive.read(target))
            rows: list[list[str]] = []
            total_rows = 0
            for row_el in sheet_root.findall(f".//{_XLSX_NS}sheetData/{_XLSX_NS}row"):
                total_rows += 1
                if max_rows_per_sheet is not None and len(rows) >= max_rows_per_sheet:
                    continue
                values: list[str] = []
                for cell in row_el.findall(f"{_XLSX_NS}c"):
                    ref = cell.get("r", "")
                    col_idx = _col_ref_to_index(ref) if ref else len(values)
                    if max_cols_per_sheet is not None and col_idx >= max_cols_per_sheet:
                        truncated = True
                        continue
                    while len(values) < col_idx:
                        values.append("")
                    ctype = cell.get("t", "")
                    val = ""
                    if ctype == "s":
                        idx_text = cell.findtext(f"{_XLSX_NS}v", "")
                        if idx_text.isdigit() and int(idx_text) < len(shared_strings):
                            val = shared_strings[int(idx_text)]
                    elif ctype == "inlineStr":
                        val = "".join(t.text or "" for t in cell.iter(f"{_XLSX_NS}t"))
                    elif ctype == "b":
                        val = "TRUE" if cell.findtext(f"{_XLSX_NS}v", "") == "1" else "FALSE"
                    else:
                        val = cell.findtext(f"{_XLSX_NS}v", "")
                    values.append(val.replace("\r\n", " ").replace("\n", " ").strip())
                if any(values):
                    rows.append(values)

            if max_rows_per_sheet is not None and total_rows > max_rows_per_sheet:
                truncated = True

            heading_text = f"## 工作表：{sheet_name}"
            sheet_summaries.append(
                {
                    "name": sheet_name,
                    "total_rows": total_rows,
                    "extracted_rows": len(rows),
                    "sheet_index": sheet_idx,
                }
            )
            blocks.append(
                StructuredBlock(
                    kind="text",
                    content=heading_text,
                    heading=heading_text,
                    pages=(sheet_idx,),
                )
            )
            if rows:
                max_cols = max(len(r) for r in rows)
                if max_cols_per_sheet is not None:
                    max_cols = min(max_cols_per_sheet, max_cols)
                normalized_rows = [
                    [r[i] if i < len(r) else "" for i in range(max_cols)] for r in rows
                ]
                blocks.append(
                    StructuredBlock(
                        kind="table",
                        content=markdown_table(normalized_rows),
                        heading=heading_text,
                        pages=(sheet_idx,),
                        rows=tuple(tuple(r) for r in normalized_rows),
                    )
                )
            else:
                blocks.append(
                    StructuredBlock(
                        kind="text",
                        content="（空表）",
                        heading=heading_text,
                        pages=(sheet_idx,),
                    )
                )

    return StructuredOfficeResult(
        blocks=tuple(blocks),
        images=(),
        page_count=len(sheet_entries) or None,
        truncated=truncated,
        metadata={"format": "xlsx", "sheets": sheet_summaries},
    )


def _resolve_zip_relative(base_dir: str, target: str) -> str:
    if target.startswith("/"):
        return target.lstrip("/")
    return posixpath.normpath(posixpath.join(base_dir, target))


def extract_pptx_structured(
    data: bytes,
    *,
    extract_images: bool = True,
    max_images: int | None = None,
    image_format: Literal["JPEG", "PNG"] = "PNG",
) -> StructuredOfficeResult:
    """Parse PPTX slides into ordered heading, prose, table, notes and image blocks."""
    blocks: list[StructuredBlock] = []
    images: list[ExtractedImage] = []
    seen_hashes: set[str] = set()
    skipped_images = 0

    with open_safe_ooxml(data, "ppt/presentation.xml") as archive:
        names = set(archive.namelist())
        slides = sorted(
            (name for name in names if re.fullmatch(r"ppt/slides/slide\d+\.xml", name)),
            key=lambda p: int(re.findall(r"\d+", p)[-1]),
        )
        page_count = len(slides)

        for idx, slide_path in enumerate(slides, start=1):
            root = safe_xml_root(archive.read(slide_path))
            heading_text = f"## 第 {idx} 页"
            blocks.append(
                StructuredBlock(
                    kind="text",
                    content=heading_text,
                    heading=heading_text,
                    pages=(idx,),
                )
            )

            table_elements: list[Any] = list(root.iter(f"{_A_NS}tbl"))
            table_para_ids: set[int] = set()
            for tbl in table_elements:
                for para in tbl.iter(f"{_A_NS}p"):
                    table_para_ids.add(id(para))

            lines: list[str] = []
            for para in root.iter(f"{_A_NS}p"):
                if id(para) in table_para_ids:
                    continue
                text = "".join(t.text or "" for t in para.iter(f"{_A_NS}t")).strip()
                if text:
                    lines.append(text)
            if lines:
                blocks.append(
                    StructuredBlock(
                        kind="text",
                        content="\n".join(lines),
                        heading=heading_text,
                        pages=(idx,),
                    )
                )

            for tbl in table_elements:
                rows: list[list[str]] = []
                for tr in tbl.findall(f"{_A_NS}tr"):
                    row_vals: list[str] = []
                    for tc in tr.findall(f"{_A_NS}tc"):
                        cell_parts = [
                            "".join(t.text or "" for t in para.iter(f"{_A_NS}t")).strip()
                            for para in tc.iter(f"{_A_NS}p")
                        ]
                        row_vals.append(" ".join(p for p in cell_parts if p))
                    if any(row_vals):
                        rows.append(row_vals)
                if rows:
                    blocks.append(
                        StructuredBlock(
                            kind="table",
                            content=markdown_table(rows),
                            heading=heading_text,
                            pages=(idx,),
                            rows=tuple(tuple(r) for r in rows),
                        )
                    )

            if extract_images:
                rels_path = f"ppt/slides/_rels/slide{idx}.xml.rels"
                if rels_path in names:
                    rels_root = safe_xml_root(archive.read(rels_path))
                    rel_map = {
                        rel.get("Id", ""): rel.get("Target", "")
                        for rel in rels_root
                        if rel.get("TargetMode", "") != "External"
                    }
                    for rid in _extract_xml_image_rids(root):
                        target = rel_map.get(rid)
                        if not target:
                            continue
                        media_path = _resolve_zip_relative("ppt/slides", target)
                        if media_path not in names:
                            continue
                        raw_bytes = archive.read(media_path)
                        if not raw_bytes:
                            continue
                        digest = hashlib.sha256(raw_bytes).hexdigest()
                        if digest in seen_hashes:
                            continue
                        normalized = normalize_visual_bytes(
                            raw_bytes,
                            min_side=MIN_EMBEDDED_IMAGE_SIDE,
                            max_side=MAX_VISUAL_RENDER_SIDE,
                            reject_blank=True,
                            output_format=image_format,
                        )
                        if normalized is None:
                            continue
                        seen_hashes.add(digest)
                        if max_images is not None and len(images) >= max_images:
                            skipped_images += 1
                            continue
                        img_idx = len(images) + 1
                        img_bytes, mime, ext, width, height = normalized
                        images.append(
                            ExtractedImage(
                                index=img_idx,
                                mime_type=mime,
                                extension=ext,
                                data=img_bytes,
                                width=width,
                                height=height,
                                page=idx,
                            )
                        )
                        blocks.append(
                            StructuredBlock(
                                kind="image",
                                content="文档图片",
                                heading=heading_text,
                                pages=(idx,),
                                image_index=img_idx,
                            )
                        )

            notes_path = f"ppt/notesSlides/notesSlide{idx}.xml"
            if notes_path in names:
                notes_root = safe_xml_root(archive.read(notes_path))
                notes_parts = [
                    "".join(t.text or "" for t in para.iter(f"{_A_NS}t")).strip()
                    for para in notes_root.iter(f"{_A_NS}p")
                ]
                notes_text = " ".join(part for part in notes_parts if part and not part.isdigit())
                if notes_text:
                    blocks.append(
                        StructuredBlock(
                            kind="text",
                            content=f"备注：{notes_text}",
                            heading=heading_text,
                            pages=(idx,),
                        )
                    )

    return StructuredOfficeResult(
        blocks=tuple(blocks),
        images=tuple(images),
        page_count=page_count or None,
        truncated=False,
        skipped_images=skipped_images,
        metadata={"format": "pptx", "slide_count": page_count, "image_count": len(images)},
    )


def extract_text_structured(data: bytes, media_type: str = "text/plain") -> StructuredOfficeResult:
    """Decode plain text or Markdown and split paragraphs while preserving headings."""
    text = decode_text_bytes(data)
    blocks: list[StructuredBlock] = []
    heading = ""
    for paragraph in text.replace("\r\n", "\n").replace("\r", "\n").split("\n\n"):
        if not paragraph.strip():
            continue
        if paragraph.lstrip().startswith("#"):
            heading = paragraph.splitlines()[0].lstrip("# ").strip()
        blocks.append(StructuredBlock(kind="text", content=paragraph, heading=heading))
    return StructuredOfficeResult(
        blocks=tuple(blocks),
        images=(),
        page_count=None,
        raw_text=text,
        metadata={"format": media_type},
    )


class NativeOfficeTextParser:
    """Pluggable native parser for DOCX, XLSX, PPTX, TXT and Markdown."""

    name = "native-office"

    def supports(self, media_type: str) -> bool:
        return media_type in SUPPORTED_NATIVE_OFFICE_TYPES

    def parse(self, source: Path, destination: Path, media_type: str) -> ParsedDocumentResult:
        destination.mkdir(parents=True, exist_ok=True)
        data = source.read_bytes()

        if media_type in TEXT_MEDIA_TYPES:
            structured = extract_text_structured(data, media_type=media_type)
            parser_name = "native-text"
        elif media_type == DOCX_MEDIA_TYPE:
            structured = extract_docx_structured(
                data,
                image_format="PNG",
                deduplicate_merged_table_cells=False,
                flat_headings=False,
                inline_table_image_anchors=False,
            )
            parser_name = "native-office-docx"
        elif media_type == XLSX_MEDIA_TYPE:
            structured = extract_xlsx_structured(data)
            parser_name = "native-office-xlsx"
        elif media_type == PPTX_MEDIA_TYPE:
            structured = extract_pptx_structured(data, extract_images=True, image_format="PNG")
            parser_name = "native-office-pptx"
        else:
            raise ValueError(f"Unsupported media type for NativeOfficeTextParser: {media_type}")

        assets: list[dict[str, object]] = []
        image_asset_ids: dict[int, str] = {}
        for img in structured.images:
            asset_id = f"image-{img.index}"
            filename = f"{asset_id}.png"
            (destination / filename).write_bytes(img.data)
            image_asset_ids[img.index] = asset_id
            assets.append(
                {
                    "id": asset_id,
                    "filename": filename,
                    "media_type": "image/png",
                    "pages": [img.page] if img.page is not None else [],
                }
            )

        elements: list[ParsedElement] = []
        for idx, block in enumerate(structured.blocks):
            if block.kind == "image":
                if block.image_index is None or block.image_index not in image_asset_ids:
                    continue
                asset_id = image_asset_ids[block.image_index]
                elements.append(
                    ParsedElement(
                        id=f"e-{idx}",
                        kind="image",
                        content=block.caption or "文档图片",
                        pages=list(block.pages),
                        heading=block.heading,
                        asset_id=asset_id,
                        caption=block.caption,
                        positions=[],
                    )
                )
            elif block.kind == "table":
                rows = [list(row) for row in block.rows] if block.rows else None
                elements.append(
                    ParsedElement(
                        id=f"e-{idx}",
                        kind="table",
                        content=block.content,
                        pages=list(block.pages),
                        heading=block.heading,
                        rows=rows,
                        positions=[],
                    )
                )
            else:
                if not block.content.strip():
                    continue
                elements.append(
                    ParsedElement(
                        id=f"e-{idx}",
                        kind="text",
                        content=block.content,
                        pages=list(block.pages),
                        heading=block.heading,
                        positions=[],
                    )
                )

        raw: dict[str, Any] = {
            "format": media_type,
            "parser": parser_name,
            "metadata": structured.metadata,
        }
        if structured.raw_text is not None:
            raw["text"] = structured.raw_text

        return ParsedDocumentResult(
            elements=elements,
            assets=assets,
            page_count=structured.page_count,
            parser=parser_name,
            markdown=structured.raw_text if media_type in TEXT_MEDIA_TYPES else None,
            raw=raw,
        )
