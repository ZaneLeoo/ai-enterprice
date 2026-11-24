"""Lightweight, in-process validation, text and visual extraction for temporary chat attachments.

Supports direct Vision images, text-layer PDFs with embedded images, pure/hybrid scanned PDFs
rendered via PDFium, DOCX with in-place embedded image anchors, XLSX, PPTX, CSV/TSV, JSON and
plain text. Shared Office/media/text parsing is provided by ``eap_doc_parser``.
"""

from __future__ import annotations

import csv
import hashlib
import io
import re
from collections import Counter
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Any, Literal

import pypdfium2 as pdfium  # pyright: ignore[reportMissingTypeStubs]
from PIL import Image
from pypdf import PdfReader

from eap_api.control_errors import ControlError
from eap_api.document_parsing import (
    MAX_DECOMPRESSED_IMAGE_PIXELS,
    MAX_DOCUMENT_BYTES,
    MAX_IMAGE_BYTES,
    MAX_TEXT_BYTES,
    MAX_VISUAL_RENDER_SIDE,
    MAX_ZIP_ENTRIES,
    MAX_ZIP_UNCOMPRESSED_BYTES,
    MIN_EMBEDDED_IMAGE_SIDE,
    DocumentParseError,
    decode_text_bytes,
    extract_docx_structured,
    extract_pptx_structured,
    extract_xlsx_structured,
    markdown_table,
    normalize_pil_image,
    normalize_visual_bytes,
    parse_image_dimensions,
    render_pdf_page_pil,
)

AttachmentKind = Literal["image", "document", "data", "text"]
VisualItemKind = Literal["embedded_image", "scanned_page"]

MAX_EXTRACTED_CHARS = 80_000
MAX_SHEETS_PREVIEW = 6
MAX_ROWS_PER_SHEET = 60
MAX_COLS_PER_SHEET = 20
MAX_CSV_ROWS_PREVIEW = 80
SCANNED_PDF_MIN_CHARS = 10
SCANNED_PAGE_MIN_CHARS = 20

# Visual extraction thresholds (V2-23): no 4-image hard cap; filter tiny icons & watermarks.
MAX_DOCUMENT_VISUAL_ITEMS = 50
PDF_SCAN_RENDER_SCALE = 2.0

_UNSAFE_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')

# extension -> (canonical mime, kind, max_bytes)
ATTACHMENT_SPECS: dict[str, tuple[str, AttachmentKind, int]] = {
    "png": ("image/png", "image", MAX_IMAGE_BYTES),
    "jpg": ("image/jpeg", "image", MAX_IMAGE_BYTES),
    "jpeg": ("image/jpeg", "image", MAX_IMAGE_BYTES),
    "webp": ("image/webp", "image", MAX_IMAGE_BYTES),
    "gif": ("image/gif", "image", MAX_IMAGE_BYTES),
    "pdf": ("application/pdf", "document", MAX_DOCUMENT_BYTES),
    "docx": (
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "document",
        MAX_DOCUMENT_BYTES,
    ),
    "pptx": (
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "document",
        MAX_DOCUMENT_BYTES,
    ),
    "xlsx": (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "data",
        MAX_DOCUMENT_BYTES,
    ),
    "csv": ("text/csv", "data", MAX_DOCUMENT_BYTES),
    "tsv": ("text/tab-separated-values", "data", MAX_DOCUMENT_BYTES),
    "json": ("application/json", "data", MAX_TEXT_BYTES),
    "txt": ("text/plain", "text", MAX_TEXT_BYTES),
    "md": ("text/markdown", "text", MAX_TEXT_BYTES),
    "yaml": ("text/yaml", "text", MAX_TEXT_BYTES),
    "yml": ("text/yaml", "text", MAX_TEXT_BYTES),
    "xml": ("application/xml", "text", MAX_TEXT_BYTES),
    "log": ("text/plain", "text", MAX_TEXT_BYTES),
}

INLINE_ATTACHMENT_MIMES = frozenset(
    {
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/gif",
        "application/pdf",
        "text/plain",
        "text/csv",
        "text/tab-separated-values",
        "text/markdown",
        "text/yaml",
        "application/json",
        "application/xml",
    }
)


@dataclass(frozen=True)
class ExtractedVisualItem:
    index: int
    anchor: str
    kind: VisualItemKind
    mime_type: str
    extension: str
    data: bytes
    width: int
    height: int
    page: int | None = None


@dataclass(frozen=True)
class ParsedAttachment:
    filename: str
    extension: str
    mime_type: str
    kind: AttachmentKind
    extracted_text: str
    extracted_chars: int
    truncated: bool
    page_count: int | None = None
    width: int | None = None
    height: int | None = None
    embedded_images: tuple[ExtractedVisualItem, ...] = ()
    scanned_page_count: int = 0
    is_scanned_pdf: bool = False


def sanitize_attachment_filename(raw_name: str) -> tuple[str, str]:
    name = PurePosixPath((raw_name or "").replace("\\", "/")).name
    name = re.sub(r"\s+", " ", _UNSAFE_CHARS.sub("_", name)).strip(". ")
    if not name or "." not in name:
        raise ControlError(422, "attachment_unsupported_type", "文件名缺少有效的扩展名。")
    stem, ext = name.rsplit(".", 1)
    extension = ext.lower()
    if extension not in ATTACHMENT_SPECS:
        raise ControlError(
            422,
            "attachment_unsupported_type",
            f"暂不支持 .{extension} 格式，请上传图片（PNG/JPG/WebP/GIF）或文档表格（PDF/DOCX/XLSX/PPTX/CSV/JSON/TXT/MD）。",
        )
    clean_stem = stem.strip(". ")[:100] or "attachment"
    return f"{clean_stem}.{extension}", extension


def clip_extracted_text(text: str, limit: int = MAX_EXTRACTED_CHARS) -> tuple[str, bool]:
    cleaned = text.strip()
    if len(cleaned) <= limit:
        return cleaned, False
    return cleaned[
        :limit
    ].rstrip() + "\n…（内容较长，预览已截断；如需全量精确分析请通过沙箱读取原文件）", True


def _decode_text_bytes(data: bytes) -> str:
    try:
        return decode_text_bytes(data)
    except DocumentParseError as err:
        raise ControlError(err.status_code, err.code, err.message) from None


def _parse_image_dimensions(extension: str, data: bytes) -> tuple[int | None, int | None]:
    try:
        return parse_image_dimensions(extension, data)
    except DocumentParseError as err:
        raise ControlError(err.status_code, err.code, err.message) from None


def _normalize_pil_image(
    img: Image.Image,
    *,
    min_side: int = MIN_EMBEDDED_IMAGE_SIDE,
    max_side: int = MAX_VISUAL_RENDER_SIDE,
    reject_blank: bool = False,
) -> tuple[bytes, str, str, int, int] | None:
    return normalize_pil_image(
        img,
        min_side=min_side,
        max_side=max_side,
        reject_blank=reject_blank,
        output_format="JPEG",
    )


def _normalize_visual_bytes(
    raw: bytes,
    *,
    min_side: int = MIN_EMBEDDED_IMAGE_SIDE,
    max_side: int = MAX_VISUAL_RENDER_SIDE,
    reject_blank: bool = False,
) -> tuple[bytes, str, str, int, int] | None:
    return normalize_visual_bytes(
        raw,
        min_side=min_side,
        max_side=max_side,
        reject_blank=reject_blank,
        output_format="JPEG",
    )


def _extract_pdf_page_images(page: Any) -> list[bytes]:
    blobs: list[bytes] = []
    try:
        page_images = list(page.images)
    except Exception:  # noqa: BLE001 -- some PDF XObjects fail to decode cleanly in pypdf.
        return blobs
    for img_file in page_images:
        try:
            raw = getattr(img_file, "data", None)
            if isinstance(raw, (bytes, bytearray)) and raw:
                blobs.append(bytes(raw))
                continue
            pil_obj = getattr(img_file, "image", None)
            if isinstance(pil_obj, Image.Image):
                buf = io.BytesIO()
                pil_obj.save(buf, format="PNG")
                blobs.append(buf.getvalue())
        except Exception:  # noqa: BLE001, S112
            continue
    return blobs


def _render_pdf_page_pil(pdf_doc: Any, page_index: int) -> Image.Image | None:
    return render_pdf_page_pil(pdf_doc, page_index, PDF_SCAN_RENDER_SCALE)


def _extract_pdf(
    data: bytes,
) -> tuple[str, bool, int, tuple[ExtractedVisualItem, ...], int, bool]:
    if not data.startswith(b"%PDF-"):
        raise ControlError(422, "attachment_invalid_file", "PDF 文件头无效或已损坏。")
    try:
        reader = PdfReader(io.BytesIO(data))
    except Exception:  # noqa: BLE001 -- invalid PDF should return controlled 422.
        raise ControlError(
            422, "attachment_invalid_file", "PDF 文件无法解析，可能已损坏。"
        ) from None
    if reader.is_encrypted:
        raise ControlError(
            422,
            "attachment_encrypted_pdf",
            "暂不支持加密或受密码保护的 PDF，请解除密码后重新上传。",
        )
    page_count = len(reader.pages)
    if page_count == 0:
        raise ControlError(422, "attachment_invalid_file", "该 PDF 不包含任何页面。")

    raw_texts: list[str] = []
    raw_page_images: list[list[tuple[str, bytes]]] = []
    hash_page_counts: Counter[str] = Counter()
    non_ws_total = 0

    for page in reader.pages:
        try:
            text = (page.extract_text() or "").strip()
        except Exception:  # noqa: BLE001 -- tolerate broken single page stream.
            text = ""
        raw_texts.append(text)
        non_ws_total += len(re.sub(r"\s+", "", text))

        page_blobs = _extract_pdf_page_images(page)
        hashed_blobs: list[tuple[str, bytes]] = []
        page_seen_hashes: set[str] = set()
        for blob in page_blobs:
            digest = hashlib.sha256(blob).hexdigest()
            hashed_blobs.append((digest, blob))
            if digest not in page_seen_hashes:
                page_seen_hashes.add(digest)
                hash_page_counts[digest] += 1
        raw_page_images.append(hashed_blobs)

    # Repeated image across >=3 pages (and at least half of a multi-page PDF) is a watermark/header/footer.
    watermark_hashes: set[str] = set()
    if page_count >= 3:
        for digest, count in hash_page_counts.items():
            if count >= 3 and count * 2 >= page_count:
                watermark_hashes.add(digest)

    need_render = any(len(re.sub(r"\s+", "", text)) < SCANNED_PAGE_MIN_CHARS for text in raw_texts)
    pdf_doc: Any = None
    if need_render:
        try:
            pdf_doc = pdfium.PdfDocument(data)
        except Exception:  # noqa: BLE001
            pdf_doc = None

    visuals: list[ExtractedVisualItem] = []
    seen_hashes: set[str] = set()
    skipped_cap = 0
    scanned_page_count = 0
    pages_blocks: list[str] = []

    try:
        for page_idx, text in enumerate(raw_texts):
            page_num = page_idx + 1
            non_ws_page = len(re.sub(r"\s+", "", text))
            is_page_scanned = non_ws_page < SCANNED_PAGE_MIN_CHARS

            if is_page_scanned:
                normalized: tuple[bytes, str, str, int, int] | None = None
                if pdf_doc is not None:
                    rendered = _render_pdf_page_pil(pdf_doc, page_idx)
                    if rendered is not None:
                        normalized = _normalize_pil_image(
                            rendered,
                            min_side=MIN_EMBEDDED_IMAGE_SIDE,
                            max_side=MAX_VISUAL_RENDER_SIDE,
                            reject_blank=True,
                        )
                if normalized is None:
                    # Fallback: try extracting the largest embedded image on that page.
                    for digest, blob in raw_page_images[page_idx]:
                        if digest in watermark_hashes:
                            continue
                        candidate = _normalize_visual_bytes(
                            blob,
                            min_side=MIN_EMBEDDED_IMAGE_SIDE,
                            max_side=MAX_VISUAL_RENDER_SIDE,
                            reject_blank=True,
                        )
                        if candidate is not None:
                            normalized = candidate
                            break
                if normalized is None:
                    if text:
                        pages_blocks.append(f"## 第 {page_num} 页\n{text}")
                    continue

                img_bytes, mime, ext, width, height = normalized
                digest = hashlib.sha256(img_bytes).hexdigest()
                if digest in seen_hashes:
                    continue
                seen_hashes.add(digest)
                scanned_page_count += 1
                if len(visuals) < MAX_DOCUMENT_VISUAL_ITEMS:
                    idx = len(visuals) + 1
                    anchor = f"[图片 #{idx}]"
                    visuals.append(
                        ExtractedVisualItem(
                            index=idx,
                            anchor=anchor,
                            kind="scanned_page",
                            mime_type=mime,
                            extension=ext,
                            data=img_bytes,
                            width=width,
                            height=height,
                            page=page_num,
                        )
                    )
                    block_parts = [f"## 第 {page_num} 页"]
                    if text:
                        block_parts.append(text)
                    block_parts.append(anchor)
                    pages_blocks.append("\n".join(block_parts))
                else:
                    skipped_cap += 1
                    if text:
                        pages_blocks.append(f"## 第 {page_num} 页\n{text}")
                continue

            # Text page: keep full text + extract all valid non-watermark embedded images.
            anchors_for_page: list[str] = []
            for digest, blob in raw_page_images[page_idx]:
                if digest in watermark_hashes or digest in seen_hashes:
                    continue
                normalized = _normalize_visual_bytes(
                    blob,
                    min_side=MIN_EMBEDDED_IMAGE_SIDE,
                    max_side=MAX_VISUAL_RENDER_SIDE,
                    reject_blank=True,
                )
                if normalized is None:
                    continue
                seen_hashes.add(digest)
                if len(visuals) < MAX_DOCUMENT_VISUAL_ITEMS:
                    idx = len(visuals) + 1
                    anchor = f"[图片 #{idx}]"
                    img_bytes, mime, ext, width, height = normalized
                    visuals.append(
                        ExtractedVisualItem(
                            index=idx,
                            anchor=anchor,
                            kind="embedded_image",
                            mime_type=mime,
                            extension=ext,
                            data=img_bytes,
                            width=width,
                            height=height,
                            page=page_num,
                        )
                    )
                    anchors_for_page.append(anchor)
                else:
                    skipped_cap += 1

            block = f"## 第 {page_num} 页\n{text}"
            if anchors_for_page:
                block += "\n\n" + "\n".join(anchors_for_page)
            pages_blocks.append(block)
    finally:
        if pdf_doc is not None:
            try:
                pdf_doc.close()
            except Exception:  # noqa: BLE001, S110
                pass

    if non_ws_total < SCANNED_PDF_MIN_CHARS and not visuals:
        raise ControlError(
            422,
            "attachment_empty_pdf",
            "该 PDF 未检测到可识别的文字或图像内容（可能为空白页），请检查原文件后重试。",
        )

    is_scanned_pdf = non_ws_total < SCANNED_PDF_MIN_CHARS and scanned_page_count > 0
    combined = "\n\n".join(pages_blocks)
    if skipped_cap > 0:
        combined += (
            f"\n\n（注：该文档另含 {skipped_cap} 张图片/扫描页超出单次临时附件上限 "
            f"{MAX_DOCUMENT_VISUAL_ITEMS} 张，未全部展开；超长图文资料建议导入企业知识库。）"
        )
    if visuals:
        # Defer hard text clipping until after Vision transcription replaces [图片 #N] anchors.
        return (
            combined.strip(),
            False,
            page_count,
            tuple(visuals),
            scanned_page_count,
            is_scanned_pdf,
        )

    clipped, truncated = clip_extracted_text(combined)
    return clipped, truncated, page_count, (), scanned_page_count, is_scanned_pdf


def _extract_docx(data: bytes) -> tuple[str, bool, tuple[ExtractedVisualItem, ...]]:
    try:
        structured = extract_docx_structured(
            data,
            max_images=MAX_DOCUMENT_VISUAL_ITEMS,
            image_format="JPEG",
            deduplicate_merged_table_cells=False,
            flat_headings=True,
            inline_table_image_anchors=True,
        )
    except DocumentParseError as err:
        raise ControlError(err.status_code, err.code, err.message) from None

    blocks: list[str] = []
    emitted_anchors: set[str] = set()
    for block in structured.blocks:
        if block.kind in {"text", "table"}:
            blocks.append(block.content)
            if block.kind == "table":
                for found in re.findall(r"\[图片 #\d+\]", block.content):
                    emitted_anchors.add(found)
        elif block.kind == "image" and block.image_index is not None:
            anchor = f"[图片 #{block.image_index}]"
            if block.in_table_cell and anchor in emitted_anchors:
                continue
            emitted_anchors.add(anchor)
            blocks.append(anchor)

    visuals = tuple(
        ExtractedVisualItem(
            index=img.index,
            anchor=f"[图片 #{img.index}]",
            kind="embedded_image",
            mime_type=img.mime_type,
            extension=img.extension,
            data=img.data,
            width=img.width,
            height=img.height,
            page=img.page,
        )
        for img in structured.images
    )
    combined = "\n\n".join(blocks)
    if structured.skipped_images > 0:
        combined += (
            f"\n\n（注：该文档另含 {structured.skipped_images} 张内嵌图片超出单次临时附件上限 "
            f"{MAX_DOCUMENT_VISUAL_ITEMS} 张，未全部展开；超长图文资料建议导入企业知识库。）"
        )
    if visuals:
        return combined.strip(), False, visuals
    clipped, truncated = clip_extracted_text(combined)
    return clipped, truncated, ()


def _extract_xlsx(data: bytes) -> tuple[str, bool]:
    try:
        structured = extract_xlsx_structured(
            data,
            max_sheets=MAX_SHEETS_PREVIEW,
            max_rows_per_sheet=MAX_ROWS_PER_SHEET,
            max_cols_per_sheet=MAX_COLS_PER_SHEET,
        )
    except DocumentParseError as err:
        raise ControlError(err.status_code, err.code, err.message) from None

    sheet_meta_list: list[dict[str, Any]] = structured.metadata.get("sheets", [])
    by_sheet: dict[int, list[str]] = {}
    for block in structured.blocks:
        sheet_idx = block.pages[0] if block.pages else 0
        if block.kind == "text" and block.content.startswith("## 工作表："):
            continue
        by_sheet.setdefault(sheet_idx, []).append(block.content)

    sections: list[str] = []
    for meta in sheet_meta_list:
        sheet_idx = int(meta["sheet_index"])
        header = (
            f"## 工作表：{meta['name']}（共 {meta['total_rows']} 行，"
            f"预览前 {meta['extracted_rows']} 行）"
        )
        body_parts = by_sheet.get(sheet_idx, [])
        body = "\n".join(body_parts) if body_parts else "（空表）"
        sections.append(f"{header}\n{body}")

    clipped, was_clipped = clip_extracted_text("\n\n".join(sections))
    return clipped, structured.truncated or was_clipped


def _extract_pptx(data: bytes) -> tuple[str, bool, int]:
    try:
        structured = extract_pptx_structured(data, extract_images=False)
    except DocumentParseError as err:
        raise ControlError(err.status_code, err.code, err.message) from None

    page_count = structured.page_count or 0
    slide_bodies: dict[int, list[str]] = {}
    slide_notes: dict[int, list[str]] = {}
    for block in structured.blocks:
        slide_idx = block.pages[0] if block.pages else 1
        if block.kind == "text" and block.content.startswith("## 第 "):
            continue
        if block.kind == "text" and block.content.startswith("备注："):
            slide_notes.setdefault(slide_idx, []).append(block.content)
        else:
            slide_bodies.setdefault(slide_idx, []).append(block.content)

    sections: list[str] = []
    for idx in range(1, page_count + 1):
        bodies = slide_bodies.get(idx, [])
        notes = slide_notes.get(idx, [])
        block_text = f"## 第 {idx} 页\n" + ("\n".join(bodies) if bodies else "（无文字）")
        if notes:
            block_text += "\n" + "\n".join(notes)
        sections.append(block_text)

    clipped, truncated = clip_extracted_text("\n\n".join(sections))
    return clipped, truncated, page_count


def _extract_delimited(data: bytes, delimiter: str) -> tuple[str, bool]:
    text = _decode_text_bytes(data)
    reader = csv.reader(io.StringIO(text), delimiter=delimiter)
    rows: list[list[str]] = []
    total_rows = 0
    truncated = False
    for row in reader:
        total_rows += 1
        if len(rows) < MAX_CSV_ROWS_PREVIEW:
            if len(row) > MAX_COLS_PER_SHEET:
                truncated = True
            rows.append([cell.replace("\n", " ").strip() for cell in row[:MAX_COLS_PER_SHEET]])
    if total_rows > MAX_CSV_ROWS_PREVIEW:
        truncated = True
    if not rows:
        return "", False
    max_cols = max(len(r) for r in rows)
    padded_rows = [[r[i] if i < len(r) else "" for i in range(max_cols)] for r in rows]
    table_md = markdown_table(padded_rows)
    header_line = f"共 {total_rows} 行，预览前 {len(rows)} 行："
    clipped, was_clipped = clip_extracted_text(f"{header_line}\n{table_md}")
    return clipped, truncated or was_clipped


def parse_attachment(raw_filename: str, data: bytes) -> ParsedAttachment:
    filename, extension = sanitize_attachment_filename(raw_filename)
    mime_type, kind, max_bytes = ATTACHMENT_SPECS[extension]
    if len(data) == 0:
        raise ControlError(422, "attachment_empty", "不能上传空文件。")
    if len(data) > max_bytes:
        limit_mb = max_bytes // 1_000_000
        raise ControlError(
            413,
            "attachment_too_large",
            f"文件「{filename}」超出单文件大小上限（最大 {limit_mb} MB）。",
        )

    if kind == "image":
        width, height = _parse_image_dimensions(extension, data)
        return ParsedAttachment(
            filename=filename,
            extension=extension,
            mime_type=mime_type,
            kind="image",
            extracted_text="",
            extracted_chars=0,
            truncated=False,
            width=width,
            height=height,
        )

    if extension == "pdf":
        text, truncated, page_count, visuals, scanned_pages, is_scanned_pdf = _extract_pdf(data)
        return ParsedAttachment(
            filename=filename,
            extension=extension,
            mime_type=mime_type,
            kind="document",
            extracted_text=text,
            extracted_chars=len(text),
            truncated=truncated,
            page_count=page_count,
            embedded_images=visuals,
            scanned_page_count=scanned_pages,
            is_scanned_pdf=is_scanned_pdf,
        )

    if extension == "docx":
        text, truncated, visuals = _extract_docx(data)
        return ParsedAttachment(
            filename=filename,
            extension=extension,
            mime_type=mime_type,
            kind="document",
            extracted_text=text,
            extracted_chars=len(text),
            truncated=truncated,
            embedded_images=visuals,
        )

    if extension == "pptx":
        text, truncated, page_count = _extract_pptx(data)
        return ParsedAttachment(
            filename=filename,
            extension=extension,
            mime_type=mime_type,
            kind="document",
            extracted_text=text,
            extracted_chars=len(text),
            truncated=truncated,
            page_count=page_count,
        )

    if extension == "xlsx":
        text, truncated = _extract_xlsx(data)
        return ParsedAttachment(
            filename=filename,
            extension=extension,
            mime_type=mime_type,
            kind="data",
            extracted_text=text,
            extracted_chars=len(text),
            truncated=truncated,
        )

    if extension in {"csv", "tsv"}:
        text, truncated = _extract_delimited(data, "\t" if extension == "tsv" else ",")
        return ParsedAttachment(
            filename=filename,
            extension=extension,
            mime_type=mime_type,
            kind="data",
            extracted_text=text,
            extracted_chars=len(text),
            truncated=truncated,
        )

    # json / txt / md / yaml / yml / xml / log
    raw_text = _decode_text_bytes(data)
    text, truncated = clip_extracted_text(raw_text)
    return ParsedAttachment(
        filename=filename,
        extension=extension,
        mime_type=mime_type,
        kind=kind,
        extracted_text=text,
        extracted_chars=len(text),
        truncated=truncated,
    )


__all__ = [
    "ATTACHMENT_SPECS",
    "INLINE_ATTACHMENT_MIMES",
    "MAX_COLS_PER_SHEET",
    "MAX_CSV_ROWS_PREVIEW",
    "MAX_DECOMPRESSED_IMAGE_PIXELS",
    "MAX_DOCUMENT_BYTES",
    "MAX_DOCUMENT_VISUAL_ITEMS",
    "MAX_EXTRACTED_CHARS",
    "MAX_IMAGE_BYTES",
    "MAX_ROWS_PER_SHEET",
    "MAX_SHEETS_PREVIEW",
    "MAX_TEXT_BYTES",
    "MAX_VISUAL_RENDER_SIDE",
    "MAX_ZIP_ENTRIES",
    "MAX_ZIP_UNCOMPRESSED_BYTES",
    "MIN_EMBEDDED_IMAGE_SIDE",
    "PDF_SCAN_RENDER_SCALE",
    "SCANNED_PAGE_MIN_CHARS",
    "SCANNED_PDF_MIN_CHARS",
    "AttachmentKind",
    "ExtractedVisualItem",
    "ParsedAttachment",
    "VisualItemKind",
    "clip_extracted_text",
    "parse_attachment",
    "sanitize_attachment_filename",
]
