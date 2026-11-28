"""Native electronic PDF parser built on pdfplumber (MIT) and pypdfium2 (Apache-2.0/BSD).

Extracts reading-order headings, paragraphs, bordered tables (with geometric vertical merged-cell
recovery and cross-page continuation merging), embedded raster figures cropped from rendered pages,
and per-page text-layer coverage diagnostics for hybrid/scanned routing.
"""

from __future__ import annotations

import hashlib
import re
import statistics
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

import pdfplumber
import pypdfium2 as pdfium  # pyright: ignore[reportMissingTypeStubs]
from PIL import Image

from eap_api.document_parsing.base import (
    PageTextCoverage,
    ParsedDocumentResult,
    ParsedElement,
    ScannedPageRender,
)
from eap_api.document_parsing.media import (
    MAX_VISUAL_RENDER_SIDE,
    MIN_EMBEDDED_IMAGE_SIDE,
    markdown_table,
    normalize_pil_image,
)
from eap_api.document_parsing.scanned_pdf import merge_cross_page_tables

PDF_MEDIA_TYPE = "application/pdf"
PDF_IMAGE_RENDER_SCALE = 2.0
SCANNED_PAGE_MAX_SIDE = 2000
MIN_IMAGE_POINTS = 36.0
LOW_COVERAGE_CHAR_THRESHOLD = 30
HYBRID_COVERAGE_CHAR_THRESHOLD = 80
HYBRID_COVERAGE_IMAGE_RATIO = 0.45

_CJK_RANGE = r"\u4e00-\u9fff"
_CJK_INNER_NEWLINE_RE = re.compile(rf"(?<=[{_CJK_RANGE}])\n(?=[{_CJK_RANGE}])")
_CAPTION_RE = re.compile(r"^(?:图|Figure|Fig\.?)\s*[\d一二三四五六七八九十]", re.IGNORECASE)
_SECTION_HEADING_RE = re.compile(
    r"^(?:第[一二三四五六七八九十\d]+[章节部分条]"
    r"|\d+(?:\.\d+){0,3}\s+\S"
    r"|[一二三四五六七八九十]+、\S"
    r"|附\s*件\s*[\d一二三四五六七八九十：:])"
)
_LIST_START_RE = re.compile(r"^(?:[-•·▪●*]\s+|\d+[.)、]\s*|（\d+）|\(\d+\)|注[：:])")
_PAGE_NUMBER_RE = re.compile(
    r"^(?:第\s*\d+\s*页(?:\s*/\s*共\s*\d+\s*页)?|Page\s*\d+(?:\s*(?:of|/)\s*\d+)?|\d+\s*/\s*\d+|[-—–]?\s*\d+\s*[-—–]?)$",
    re.IGNORECASE,
)
_SENTENCE_END_CHARS = ("。", "；", "，", ",", ";", "：", ":")


@dataclass
class _LineBlock:
    top: float
    bottom: float
    x0: float
    x1: float
    text: str
    avg_size: float
    max_size: float
    is_bold: bool


@dataclass
class _PageItem:
    top: float
    bottom: float
    x0: float
    kind: str  # "heading" | "text" | "table" | "image"
    content: str
    x1: float = 0.0
    rows: list[list[str]] | None = None
    asset_id: str | None = None
    caption: str | None = None


def _normalize_pdf_bbox(
    page_no: int,
    x0: float,
    top: float,
    x1: float,
    bottom: float,
    page_w: float,
    page_h: float,
) -> dict[str, Any] | None:
    if page_w <= 0 or page_h <= 0:
        return None
    nx0 = round(max(0.0, min(1.0, min(x0, x1) / page_w)), 4)
    ny0 = round(max(0.0, min(1.0, min(top, bottom) / page_h)), 4)
    nx1 = round(max(0.0, min(1.0, max(x0, x1) / page_w)), 4)
    ny1 = round(max(0.0, min(1.0, max(top, bottom) / page_h)), 4)
    if nx1 - nx0 < 0.004 or ny1 - ny0 < 0.003:
        return None
    return {"page": page_no, "x0": nx0, "y0": ny0, "x1": nx1, "y1": ny1}


def _clean_cell_text(raw: str) -> str:
    text = raw.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        return ""
    text = _CJK_INNER_NEWLINE_RE.sub("", text)
    text = text.replace("\n", " ")
    return re.sub(r"[ \t]{2,}", " ", text).strip()


def _is_vertical_merged_slot(
    table: Any,
    row_idx: int,
    row_bbox: tuple[float, float, float, float],
    col_x_range: tuple[float, float] | None,
) -> bool:
    """Confirm geometrically that a ``None`` grid slot is covered by a cell starting above."""
    if row_idx == 0 or col_x_range is None:
        return False
    row_top = row_bbox[1]
    col_x0, col_x1 = col_x_range
    col_mid = (col_x0 + col_x1) / 2.0
    for cell_bbox in table.cells:
        if cell_bbox is None:
            continue
        cx0, ctop, cx1, cbottom = (float(v) for v in cell_bbox)
        if ctop < row_top - 1.5 and cbottom > row_top + 1.5 and cx0 - 1.5 <= col_mid <= cx1 + 1.5:
            return True
    return False


def _extract_table_rows(table: Any) -> list[list[str]]:
    raw_rows: list[list[str | None]] = table.extract() or []
    if not raw_rows:
        return []

    table_rows: list[Any] = list(getattr(table, "rows", []))
    num_cols = max(len(r) for r in raw_rows)
    col_x_ranges: list[tuple[float, float] | None] = [None] * num_cols
    for row_obj in table_rows:
        for c_idx, cell_bbox in enumerate(row_obj.cells):
            if c_idx < num_cols and cell_bbox is not None and col_x_ranges[c_idx] is None:
                col_x_ranges[c_idx] = (float(cell_bbox[0]), float(cell_bbox[2]))

    cleaned_rows: list[list[str]] = []
    for r_idx, raw_row in enumerate(raw_rows):
        raw_bbox = table_rows[r_idx].bbox if r_idx < len(table_rows) else None
        row_bbox = (
            (float(raw_bbox[0]), float(raw_bbox[1]), float(raw_bbox[2]), float(raw_bbox[3]))
            if raw_bbox is not None
            else None
        )
        cleaned: list[str] = []
        for c_idx in range(num_cols):
            raw_cell = raw_row[c_idx] if c_idx < len(raw_row) else ""
            if raw_cell is None:
                if (
                    row_bbox is not None
                    and cleaned_rows
                    and _is_vertical_merged_slot(table, r_idx, row_bbox, col_x_ranges[c_idx])
                ):
                    cleaned.append(cleaned_rows[-1][c_idx])
                else:
                    cleaned.append("")
            else:
                cleaned.append(_clean_cell_text(str(raw_cell)))
        if any(cleaned):
            cleaned_rows.append(cleaned)
    return cleaned_rows


def _point_in_any_bbox(
    x: float, y: float, bboxes: list[tuple[float, float, float, float]], tol: float = 2.0
) -> bool:
    for x0, top, x1, bottom in bboxes:
        if x0 - tol <= x <= x1 + tol and top - tol <= y <= bottom + tol:
            return True
    return False


def _is_cjk_char(ch: str) -> bool:
    return bool(ch) and "\u4e00" <= ch <= "\u9fff"


def _join_line_chars(chars: list[dict[str, Any]]) -> str:
    ordered = sorted(chars, key=lambda c: float(c.get("x0", 0.0)))
    parts: list[str] = []
    prev_x1: float | None = None
    prev_ch = ""
    for ch_obj in ordered:
        ch = str(ch_obj.get("text", ""))
        if not ch:
            continue
        x0 = float(ch_obj.get("x0", 0.0))
        x1 = float(ch_obj.get("x1", x0))
        size = max(4.0, float(ch_obj.get("size", 10.0)))
        if prev_x1 is not None:
            gap = x0 - prev_x1
            if ch.isspace():
                if parts and not parts[-1].endswith(" "):
                    parts.append(" ")
                prev_x1 = max(prev_x1, x1)
                prev_ch = " "
                continue
            if (
                gap > size * 0.28
                and prev_ch
                and not prev_ch.isspace()
                and not (_is_cjk_char(prev_ch) and _is_cjk_char(ch) and gap < size * 0.65)
            ):
                parts.append(" ")
        elif ch.isspace():
            continue
        parts.append(ch)
        prev_x1 = max(prev_x1, x1) if prev_x1 is not None else x1
        prev_ch = ch
    return re.sub(r"[ \t]{2,}", " ", "".join(parts)).strip()


def _extract_lines_outside_tables(
    page: Any,
    table_bboxes: list[tuple[float, float, float, float]],
) -> list[_LineBlock]:
    page_height = max(1.0, float(page.height))
    kept_chars: list[dict[str, Any]] = []
    for ch in page.chars:
        cx = (float(ch.get("x0", 0.0)) + float(ch.get("x1", 0.0))) / 2.0
        cy = (float(ch.get("top", 0.0)) + float(ch.get("bottom", 0.0))) / 2.0
        if _point_in_any_bbox(cx, cy, table_bboxes):
            continue
        kept_chars.append(ch)

    if not kept_chars:
        return []

    kept_chars.sort(key=lambda c: (float(c.get("top", 0.0)), float(c.get("x0", 0.0))))
    line_groups: list[list[dict[str, Any]]] = []
    for ch in kept_chars:
        ch_top = float(ch.get("top", 0.0))
        ch_bottom = float(ch.get("bottom", ch_top))
        ch_mid = (ch_top + ch_bottom) / 2.0
        placed = False
        if line_groups:
            last = line_groups[-1]
            last_top = min(float(c.get("top", 0.0)) for c in last)
            last_bottom = max(float(c.get("bottom", 0.0)) for c in last)
            last_mid = (last_top + last_bottom) / 2.0
            tol = max(3.0, min(ch_bottom - ch_top, last_bottom - last_top) * 0.55)
            if abs(ch_mid - last_mid) <= tol:
                last.append(ch)
                placed = True
        if not placed:
            line_groups.append([ch])

    lines: list[_LineBlock] = []
    for group in line_groups:
        text = _join_line_chars(group)
        if not text:
            continue
        top = min(float(c.get("top", 0.0)) for c in group)
        bottom = max(float(c.get("bottom", 0.0)) for c in group)
        x0 = min(float(c.get("x0", 0.0)) for c in group)
        x1 = max(float(c.get("x1", 0.0)) for c in group)
        if (top <= page_height * 0.07 or bottom >= page_height * 0.93) and _PAGE_NUMBER_RE.match(
            text
        ):
            continue
        non_ws = [c for c in group if str(c.get("text", "")).strip()]
        sizes = [float(c.get("size", 10.0)) for c in non_ws] or [10.0]
        bold_count = sum(
            1
            for c in non_ws
            if any(
                token in str(c.get("fontname", "")).lower()
                for token in ("bold", "heavy", "black", "demi", "medi", "semibold")
            )
        )
        is_bold = bool(non_ws) and (bold_count / len(non_ws)) >= 0.6
        lines.append(
            _LineBlock(
                top=top,
                bottom=bottom,
                x0=x0,
                x1=x1,
                text=text,
                avg_size=sum(sizes) / len(sizes),
                max_size=max(sizes),
                is_bold=is_bold,
            )
        )
    lines.sort(key=lambda item: (item.top, item.x0))
    return lines


def _classify_heading(line: _LineBlock, body_font_size: float) -> str | None:
    text = line.text.strip()
    if not text or len(text) > 90:
        return None
    if _CAPTION_RE.match(text):
        return None
    if text.endswith(_SENTENCE_END_CHARS):
        return None
    ratio = line.avg_size / max(1.0, body_font_size)
    if ratio >= 1.42:
        return "# "
    if ratio >= 1.16:
        return "## "
    if _SECTION_HEADING_RE.match(text) and (line.is_bold or ratio >= 1.05):
        return "## "
    return None


def _group_lines_to_items(
    lines: list[_LineBlock],
    body_font_size: float,
    table_bboxes: list[tuple[float, float, float, float]],
) -> list[_PageItem]:
    items: list[_PageItem] = []
    para_lines: list[_LineBlock] = []

    def flush_para() -> None:
        if not para_lines:
            return
        merged = ""
        for seg in para_lines:
            part = seg.text.strip()
            if not merged:
                merged = part
            elif _is_cjk_char(merged[-1]) and _is_cjk_char(part[0]):
                merged += part
            else:
                merged += " " + part
        items.append(
            _PageItem(
                top=para_lines[0].top,
                bottom=para_lines[-1].bottom,
                x0=min(seg.x0 for seg in para_lines),
                x1=max(seg.x1 for seg in para_lines),
                kind="text",
                content=merged,
            )
        )
        para_lines.clear()

    def table_between(prev_bottom: float, next_top: float) -> bool:
        for _, t_top, _, t_bottom in table_bboxes:
            if t_top >= prev_bottom - 2.0 and t_bottom <= next_top + 2.0:
                return True
        return False

    for line in lines:
        heading_prefix = _classify_heading(line, body_font_size)
        if heading_prefix is not None:
            flush_para()
            heading_text = line.text.strip()
            if (
                items
                and items[-1].kind == "heading"
                and items[-1].content.startswith(heading_prefix)
                and not table_between(items[-1].bottom, line.top)
            ):
                prev_item = items[-1]
                prev_h = max(8.0, prev_item.bottom - prev_item.top, line.bottom - line.top)
                if (line.top - prev_item.bottom) <= prev_h * 0.9:
                    prev_body = prev_item.content[len(heading_prefix) :]
                    if (
                        prev_body
                        and heading_text
                        and _is_cjk_char(prev_body[-1])
                        and _is_cjk_char(heading_text[0])
                    ):
                        prev_item.content = f"{heading_prefix}{prev_body}{heading_text}"
                    else:
                        prev_item.content = f"{heading_prefix}{prev_body} {heading_text}".strip()
                    prev_item.bottom = max(prev_item.bottom, line.bottom)
                    prev_item.x0 = min(prev_item.x0, line.x0)
                    prev_item.x1 = max(prev_item.x1, line.x1)
                    continue
            items.append(
                _PageItem(
                    top=line.top,
                    bottom=line.bottom,
                    x0=line.x0,
                    x1=line.x1,
                    kind="heading",
                    content=f"{heading_prefix}{heading_text}",
                )
            )
            continue

        if not para_lines:
            para_lines.append(line)
            continue

        prev = para_lines[-1]
        line_h = max(8.0, prev.bottom - prev.top, line.bottom - line.top)
        v_gap = line.top - prev.bottom
        if (
            v_gap > line_h * 0.9
            or table_between(prev.bottom, line.top)
            or _LIST_START_RE.match(line.text)
            or _CAPTION_RE.match(line.text)
            or _CAPTION_RE.match(prev.text)
        ):
            flush_para()
        para_lines.append(line)

    flush_para()
    return items


def _image_signature(img: dict[str, Any]) -> tuple[float, float, float, float, object]:
    srcsize = img.get("srcsize")
    norm_srcsize: object = (
        tuple(cast(list[Any] | tuple[Any, ...], srcsize))
        if isinstance(srcsize, (list, tuple))
        else None
    )
    return (
        round(float(img.get("x0", 0.0)), 1),
        round(float(img.get("top", 0.0)), 1),
        round(float(img.get("width", 0.0)), 1),
        round(float(img.get("height", 0.0)), 1),
        norm_srcsize,
    )


def _compute_page_coverage(page: Any, page_no: int) -> PageTextCoverage:
    page_area = max(1.0, float(page.width) * float(page.height))
    non_ws_chars = sum(1 for ch in page.chars if str(ch.get("text", "")).strip())
    images: list[dict[str, Any]] = list(page.images)
    img_area = 0.0
    for img in images:
        x0 = max(0.0, float(img.get("x0", 0.0)))
        x1 = min(float(page.width), float(img.get("x1", 0.0)))
        top = max(0.0, float(img.get("top", 0.0)))
        bottom = min(float(page.height), float(img.get("bottom", 0.0)))
        if x1 > x0 and bottom > top:
            img_area += (x1 - x0) * (bottom - top)
    image_area_ratio = min(1.0, img_area / page_area)
    vector_count = len(page.lines) + len(page.curves) + len(page.rects)
    has_visual_content = len(images) > 0 or vector_count > 10
    needs_vlm = has_visual_content and (
        non_ws_chars < LOW_COVERAGE_CHAR_THRESHOLD
        or (
            non_ws_chars < HYBRID_COVERAGE_CHAR_THRESHOLD
            and image_area_ratio >= HYBRID_COVERAGE_IMAGE_RATIO
        )
    )
    return PageTextCoverage(
        page_no=page_no,
        char_count=non_ws_chars,
        image_count=len(images),
        image_area_ratio=round(image_area_ratio, 4),
        needs_vlm=needs_vlm,
    )


def inspect_pdf_coverage(source: Path) -> list[PageTextCoverage]:
    """Inspect per-page text layer coverage for any PDF without rendering pages."""
    coverages: list[PageTextCoverage] = []
    with pdfplumber.open(source) as pdf:
        for page_no, page in enumerate(pdf.pages, start=1):
            coverages.append(_compute_page_coverage(page, page_no))
    return coverages


def render_pdf_page_pil(
    pdf_doc: Any, page_index: int, scale: float = PDF_IMAGE_RENDER_SCALE
) -> Image.Image | None:
    page: Any = None
    bitmap: Any = None
    try:
        page = pdf_doc[page_index]
        bitmap = page.render(scale=scale)
        pil_img: Image.Image = bitmap.to_pil()
        return pil_img.copy()
    except Exception:  # noqa: BLE001
        return None
    finally:
        if bitmap is not None:
            try:
                bitmap.close()
            except Exception:  # noqa: BLE001, S110
                pass
        if page is not None:
            try:
                page.close()
            except Exception:  # noqa: BLE001, S110
                pass


def _find_adjacent_caption(
    img_top: float,
    img_bottom: float,
    text_items: list[_PageItem],
) -> str | None:
    best_caption: str | None = None
    best_dist = 48.0
    for item in text_items:
        if item.kind != "text":
            continue
        text = item.content.strip()
        if not _CAPTION_RE.match(text):
            continue
        if item.top >= img_bottom - 4.0:
            dist = item.top - img_bottom
        elif img_top >= item.bottom - 4.0:
            dist = (img_top - item.bottom) + 8.0
        else:
            continue
        if dist < best_dist:
            best_dist = dist
            best_caption = text
    return best_caption


def _should_merge_cross_page_table(
    prev_element: ParsedElement,
    new_rows: list[list[str]],
    *,
    prev_page: int,
    curr_page: int,
) -> tuple[bool, list[list[str]]]:
    """Merge continuation tables split across consecutive pages."""
    return merge_cross_page_tables(
        prev_element,
        new_rows,
        prev_page=prev_page,
        curr_page=curr_page,
        allow_headerless_continuation=False,
    )


class PdfNativeParser:
    """Native electronic PDF parser using pdfplumber (MIT) + pypdfium2."""

    name = "native-pdfplumber"

    def supports(self, media_type: str) -> bool:
        return media_type == PDF_MEDIA_TYPE

    def parse(
        self,
        source: Path,
        destination: Path,
        media_type: str,
        *,
        skip_pages: set[int] | None = None,
        render_low_coverage_pages: bool = True,
    ) -> ParsedDocumentResult:
        if media_type != PDF_MEDIA_TYPE:
            raise ValueError(f"Unsupported media type for PdfNativeParser: {media_type}")
        destination.mkdir(parents=True, exist_ok=True)
        skip = skip_pages or set()

        coverages: list[PageTextCoverage] = []
        elements: list[ParsedElement] = []
        assets: list[dict[str, object]] = []
        scanned_pages: list[ScannedPageRender] = []
        asset_counter = 0
        element_counter = 0
        heading = ""
        last_element_page: int | None = None

        with pdfplumber.open(source) as pdf:
            page_count = len(pdf.pages)
            all_char_sizes: list[float] = []
            sig_page_counts: Counter[tuple[float, float, float, float, object]] = Counter()

            for page_no, page in enumerate(pdf.pages, start=1):
                cov = _compute_page_coverage(page, page_no)
                coverages.append(cov)
                if not cov.needs_vlm and page_no not in skip:
                    for ch in page.chars:
                        if str(ch.get("text", "")).strip():
                            all_char_sizes.append(round(float(ch.get("size", 10.0)) * 2.0) / 2.0)
                page_sigs = {_image_signature(img) for img in page.images}
                for sig in page_sigs:
                    sig_page_counts[sig] += 1

            body_font_size = statistics.median(all_char_sizes) if all_char_sizes else 10.5
            watermark_sigs = {
                sig
                for sig, count in sig_page_counts.items()
                if page_count >= 3 and count >= 3 and count * 2 >= page_count
            }

            pdf_doc: Any = None
            try:
                for page_idx, page in enumerate(pdf.pages):
                    page_no = page_idx + 1
                    cov = coverages[page_idx]
                    if page_no in skip:
                        continue
                    if cov.needs_vlm:
                        if render_low_coverage_pages:
                            if pdf_doc is None:
                                pdf_doc = pdfium.PdfDocument(str(source))
                            rendered_scan = render_pdf_page_pil(
                                pdf_doc, page_idx, PDF_IMAGE_RENDER_SCALE
                            )
                            if rendered_scan is not None:
                                normalized_scan = normalize_pil_image(
                                    rendered_scan,
                                    min_side=MIN_EMBEDDED_IMAGE_SIDE,
                                    max_side=SCANNED_PAGE_MAX_SIDE,
                                    reject_blank=True,
                                    output_format="PNG",
                                )
                                if normalized_scan is not None:
                                    scan_bytes, _mime, _ext, scan_w, scan_h = normalized_scan
                                    scan_filename = f"page-{page_no}.png"
                                    scan_path = destination / scan_filename
                                    scan_path.write_bytes(scan_bytes)
                                    scanned_pages.append(
                                        ScannedPageRender(
                                            page_no=page_no,
                                            filename=scan_filename,
                                            width=scan_w,
                                            height=scan_h,
                                        )
                                    )
                        continue

                    page_items: list[_PageItem] = []
                    table_bboxes: list[tuple[float, float, float, float]] = []

                    for tbl in page.find_tables():
                        rows = _extract_table_rows(tbl)
                        if not rows:
                            continue
                        if len(rows) < 2 and len(rows[0]) < 2:
                            continue
                        bbox = tuple(float(v) for v in tbl.bbox)
                        table_bboxes.append((bbox[0], bbox[1], bbox[2], bbox[3]))
                        page_items.append(
                            _PageItem(
                                top=bbox[1],
                                bottom=bbox[3],
                                x0=bbox[0],
                                x1=bbox[2],
                                kind="table",
                                content=markdown_table(rows),
                                rows=rows,
                            )
                        )

                    lines = _extract_lines_outside_tables(page, table_bboxes)
                    text_items = _group_lines_to_items(lines, body_font_size, table_bboxes)
                    page_items.extend(text_items)

                    candidate_imgs: list[tuple[float, float, float, float]] = []
                    page_w = float(page.width)
                    page_h = float(page.height)
                    for img in page.images:
                        if _image_signature(img) in watermark_sigs:
                            continue
                        x0 = max(0.0, float(img.get("x0", 0.0)))
                        top = max(0.0, float(img.get("top", 0.0)))
                        x1 = min(page_w, float(img.get("x1", 0.0)))
                        bottom = min(page_h, float(img.get("bottom", 0.0)))
                        if (x1 - x0) < MIN_IMAGE_POINTS or (bottom - top) < MIN_IMAGE_POINTS:
                            continue
                        if any(
                            abs(x0 - ox0) < 3.0
                            and abs(top - otop) < 3.0
                            and abs(x1 - ox1) < 3.0
                            and abs(bottom - obottom) < 3.0
                            for ox0, otop, ox1, obottom in candidate_imgs
                        ):
                            continue
                        candidate_imgs.append((x0, top, x1, bottom))

                    if candidate_imgs:
                        if pdf_doc is None:
                            pdf_doc = pdfium.PdfDocument(str(source))
                        rendered = render_pdf_page_pil(pdf_doc, page_idx, PDF_IMAGE_RENDER_SCALE)
                        if rendered is not None:
                            page_seen_hashes: set[str] = set()
                            scale_x = rendered.width / max(1.0, page_w)
                            scale_y = rendered.height / max(1.0, page_h)
                            for x0, top, x1, bottom in candidate_imgs:
                                crop_box = (
                                    max(0, round(x0 * scale_x)),
                                    max(0, round(top * scale_y)),
                                    min(rendered.width, round(x1 * scale_x)),
                                    min(rendered.height, round(bottom * scale_y)),
                                )
                                if (
                                    crop_box[2] - crop_box[0] < MIN_EMBEDDED_IMAGE_SIDE
                                    or crop_box[3] - crop_box[1] < MIN_EMBEDDED_IMAGE_SIDE
                                ):
                                    continue
                                cropped = rendered.crop(crop_box)
                                normalized = normalize_pil_image(
                                    cropped,
                                    min_side=MIN_EMBEDDED_IMAGE_SIDE,
                                    max_side=MAX_VISUAL_RENDER_SIDE,
                                    reject_blank=True,
                                    output_format="PNG",
                                )
                                if normalized is None:
                                    continue
                                img_bytes, _mime, _ext, _w, _h = normalized
                                digest = hashlib.sha256(img_bytes).hexdigest()
                                if digest in page_seen_hashes:
                                    continue
                                page_seen_hashes.add(digest)
                                asset_counter += 1
                                asset_id = f"image-{asset_counter}"
                                filename = f"{asset_id}.png"
                                (destination / filename).write_bytes(img_bytes)
                                caption = _find_adjacent_caption(top, bottom, text_items)
                                assets.append(
                                    {
                                        "id": asset_id,
                                        "filename": filename,
                                        "media_type": "image/png",
                                        "pages": [page_no],
                                    }
                                )
                                page_items.append(
                                    _PageItem(
                                        top=top,
                                        bottom=bottom,
                                        x0=x0,
                                        x1=x1,
                                        kind="image",
                                        content=caption or "文档图片",
                                        asset_id=asset_id,
                                        caption=caption,
                                    )
                                )

                    page_items.sort(key=lambda item: (item.top, item.x0))
                    first_item_on_page = True
                    for item in page_items:
                        item_pos = _normalize_pdf_bbox(
                            page_no, item.x0, item.top, item.x1, item.bottom, page_w, page_h
                        )
                        item_positions = [item_pos] if item_pos is not None else []
                        if item.kind == "heading":
                            heading = item.content
                            elements.append(
                                ParsedElement(
                                    id=f"e-{element_counter}",
                                    kind="text",
                                    content=item.content,
                                    pages=[page_no],
                                    heading=heading,
                                    positions=item_positions,
                                )
                            )
                            element_counter += 1
                            last_element_page = page_no
                            first_item_on_page = False
                            continue

                        if (
                            item.kind == "table"
                            and item.rows is not None
                            and first_item_on_page
                            and elements
                            and last_element_page is not None
                        ):
                            merged, merged_rows = _should_merge_cross_page_table(
                                elements[-1],
                                item.rows,
                                prev_page=last_element_page,
                                curr_page=page_no,
                            )
                            if merged:
                                elements[-1].rows = merged_rows
                                elements[-1].content = markdown_table(merged_rows)
                                elements[-1].pages = sorted(set(elements[-1].pages + [page_no]))
                                if item_pos is not None:
                                    elements[-1].positions = [*elements[-1].positions, item_pos]
                                last_element_page = page_no
                                first_item_on_page = False
                                continue

                        if item.kind == "table":
                            elements.append(
                                ParsedElement(
                                    id=f"e-{element_counter}",
                                    kind="table",
                                    content=item.content,
                                    pages=[page_no],
                                    heading=heading,
                                    rows=item.rows,
                                    positions=item_positions,
                                )
                            )
                        elif item.kind == "image" and item.asset_id is not None:
                            elements.append(
                                ParsedElement(
                                    id=f"e-{element_counter}",
                                    kind="image",
                                    content=item.content,
                                    pages=[page_no],
                                    heading=heading,
                                    asset_id=item.asset_id,
                                    caption=item.caption,
                                    positions=item_positions,
                                )
                            )
                        elif item.content.strip():
                            elements.append(
                                ParsedElement(
                                    id=f"e-{element_counter}",
                                    kind="text",
                                    content=item.content,
                                    pages=[page_no],
                                    heading=heading,
                                    positions=item_positions,
                                )
                            )
                        else:
                            continue
                        element_counter += 1
                        last_element_page = page_no
                        first_item_on_page = False
            finally:
                if pdf_doc is not None:
                    try:
                        pdf_doc.close()
                    except Exception:  # noqa: BLE001, S110
                        pass

        low_coverage_pages = [cov.page_no for cov in coverages if cov.needs_vlm]
        return ParsedDocumentResult(
            elements=elements,
            assets=assets,
            page_count=page_count or None,
            parser=self.name,
            page_coverage=coverages,
            low_coverage_pages=low_coverage_pages,
            scanned_pages=scanned_pages,
            raw={
                "format": media_type,
                "parser": self.name,
                "page_count": page_count,
                "body_font_size": body_font_size,
                "text_layer_coverage": [cov.model_dump() for cov in coverages],
                "low_coverage_pages": low_coverage_pages,
                "scanned_pages": [page.model_dump() for page in scanned_pages],
            },
        )


__all__ = ["PDF_MEDIA_TYPE", "PdfNativeParser", "inspect_pdf_coverage", "render_pdf_page_pil"]
