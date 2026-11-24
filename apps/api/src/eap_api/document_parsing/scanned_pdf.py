"""Structured Markdown parsing for VLM-transcribed scanned pages and hybrid page-order merging."""

from __future__ import annotations

import re

from eap_api.document_parsing.base import ParsedElement
from eap_api.document_parsing.media import markdown_table

_CODE_FENCE_START_RE = re.compile(r"^```(?:markdown|md)?\s*$", re.IGNORECASE)
_CODE_FENCE_END_RE = re.compile(r"^```\s*$")
_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
_TABLE_SEP_CELL_RE = re.compile(r"^:?-{2,}:?$")
_DATA_LIKE_TOKEN_RE = re.compile(r"(?:\d|[A-Z]{1,4}-\d|¥|￥|%|℃|MPa|kPa|N·m|mm|小时|分钟|天)")


def _is_cjk_char(ch: str) -> bool:
    return bool(ch) and "\u4e00" <= ch <= "\u9fff"


def strip_markdown_fences(text: str) -> str:
    """Strip accidental outer ```markdown ... ``` wrappers emitted by VLM responses."""
    cleaned = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    lines = cleaned.split("\n")
    if (
        len(lines) >= 2
        and _CODE_FENCE_START_RE.match(lines[0])
        and _CODE_FENCE_END_RE.match(lines[-1])
    ):
        return "\n".join(lines[1:-1]).strip()
    return cleaned


def _split_gfm_row(line: str) -> list[str] | None:
    stripped = line.strip()
    if "|" not in stripped:
        return None
    stripped = stripped.removeprefix("|")
    if stripped.endswith("|") and not stripped.endswith("\\|"):
        stripped = stripped[:-1]
    cells: list[str] = []
    buf: list[str] = []
    escaped = False
    for ch in stripped:
        if escaped:
            buf.append(ch)
            escaped = False
            continue
        if ch == "\\":
            escaped = True
            continue
        if ch == "|":
            cells.append("".join(buf).strip())
            buf.clear()
        else:
            buf.append(ch)
    if escaped:
        buf.append("\\")
    cells.append("".join(buf).strip())
    return cells if len(cells) >= 2 else None


def _is_table_separator(line: str, expected_cols: int) -> bool:
    cells = _split_gfm_row(line)
    if not cells or len(cells) != expected_cols:
        return False
    return all(bool(_TABLE_SEP_CELL_RE.match(cell.replace(" ", ""))) for cell in cells)


def markdown_to_elements(markdown_text: str, *, page_no: int) -> list[ParsedElement]:
    """Parse VLM-transcribed page Markdown into structured heading, table and text elements."""
    cleaned = strip_markdown_fences(markdown_text)
    if not cleaned:
        return []

    lines = cleaned.split("\n")
    elements: list[ParsedElement] = []
    para_lines: list[str] = []
    heading = ""
    idx = 0

    def flush_para() -> None:
        if not para_lines:
            return
        content = "\n".join(para_lines).strip()
        para_lines.clear()
        if not content:
            return
        elements.append(
            ParsedElement(
                id=f"vlm-p{page_no}-{len(elements)}",
                kind="text",
                content=content,
                pages=[page_no],
                heading=heading,
                positions=[],
            )
        )

    while idx < len(lines):
        line = lines[idx]
        stripped = line.strip()

        if not stripped:
            flush_para()
            idx += 1
            continue

        heading_match = _HEADING_RE.match(stripped)
        if heading_match:
            flush_para()
            hashes, title = heading_match.group(1), heading_match.group(2).strip()
            heading_line = f"{hashes} {title}"
            heading = heading_line
            elements.append(
                ParsedElement(
                    id=f"vlm-p{page_no}-{len(elements)}",
                    kind="text",
                    content=heading_line,
                    pages=[page_no],
                    heading=heading,
                    positions=[],
                )
            )
            idx += 1
            continue

        # Detect GFM table block: header row + separator row + 0..N body rows.
        header_cells = _split_gfm_row(stripped)
        if (
            header_cells is not None
            and idx + 1 < len(lines)
            and _is_table_separator(lines[idx + 1], len(header_cells))
        ):
            flush_para()
            col_count = len(header_cells)
            rows: list[list[str]] = [header_cells]
            idx += 2
            while idx < len(lines):
                row_line = lines[idx].strip()
                if not row_line:
                    break
                row_cells = _split_gfm_row(row_line)
                if row_cells is None:
                    break
                if len(row_cells) < col_count:
                    row_cells = [*row_cells, *([""] * (col_count - len(row_cells)))]
                elif len(row_cells) > col_count:
                    row_cells = [
                        *row_cells[: col_count - 1],
                        " ".join(row_cells[col_count - 1 :]).strip(),
                    ]
                if any(row_cells):
                    rows.append(row_cells)
                idx += 1
            elements.append(
                ParsedElement(
                    id=f"vlm-p{page_no}-{len(elements)}",
                    kind="table",
                    content=markdown_table(rows),
                    pages=[page_no],
                    heading=heading,
                    rows=rows,
                    positions=[],
                )
            )
            continue

        para_lines.append(line.rstrip())
        idx += 1

    flush_para()
    return elements


def _looks_like_continuation_data_row(row: list[str], prev_header: list[str]) -> bool:
    """Distinguish a headerless continuation data row from a brand-new table header."""
    if row == prev_header:
        return False
    if any("（续）" in cell or "(续)" in cell or "续表" in cell for cell in row):
        return True
    data_cells = sum(1 for cell in row if _DATA_LIKE_TOKEN_RE.search(cell))
    return data_cells >= 1


def merge_cross_page_tables(
    prev_element: ParsedElement,
    new_rows: list[list[str]],
    *,
    prev_page: int,
    curr_page: int,
    allow_headerless_continuation: bool = False,
) -> tuple[bool, list[list[str]]]:
    """Merge continuation tables split across consecutive physical pages."""
    if (
        prev_element.kind != "table"
        or not prev_element.rows
        or not new_rows
        or curr_page != prev_page + 1
    ):
        return False, new_rows

    prev_rows = prev_element.rows
    if len(prev_rows[0]) != len(new_rows[0]):
        return False, new_rows

    # Case 1: Repeated identical header row on the following page.
    if new_rows[0] == prev_rows[0]:
        return True, [*prev_rows, *new_rows[1:]]

    # Case 2: Wrapped continuation row (empty leading cell(s), trailing overflow text).
    first_new = new_rows[0]
    if first_new[0] == "" and any(cell != "" for cell in first_new[1:]):
        merged_last = list(prev_rows[-1])
        for idx, val in enumerate(first_new):
            if not val:
                continue
            if not merged_last[idx]:
                merged_last[idx] = val
            elif _is_cjk_char(merged_last[idx][-1]) and _is_cjk_char(val[0]):
                merged_last[idx] = merged_last[idx] + val
            else:
                merged_last[idx] = merged_last[idx] + " " + val
        return True, [*prev_rows[:-1], merged_last, *new_rows[1:]]

    # Case 3: Headerless continuation table directly following a table on the prior page
    # (common when VLM transcribes page p+1 of a multi-page scanned table without repeating headers).
    if (
        allow_headerless_continuation
        and len(prev_rows) >= 2
        and _looks_like_continuation_data_row(first_new, prev_rows[0])
    ):
        return True, [*prev_rows, *new_rows]

    return False, new_rows


def merge_hybrid_pdf_elements(
    native_elements: list[ParsedElement],
    scanned_elements_by_page: dict[int, list[ParsedElement]],
    *,
    page_count: int,
) -> list[ParsedElement]:
    """Combine native electronic pages and VLM/OCR scanned pages in physical page order."""
    native_by_first_page: dict[int, list[ParsedElement]] = {}
    unpaged: list[ParsedElement] = []
    for element in native_elements:
        if element.pages:
            first_page = min(element.pages)
            native_by_first_page.setdefault(first_page, []).append(element)
        else:
            unpaged.append(element)

    max_page = max(
        [page_count, *native_by_first_page.keys(), *scanned_elements_by_page.keys()],
        default=0,
    )
    merged: list[ParsedElement] = []
    active_heading = ""

    for page_no in range(1, max_page + 1):
        if page_no in scanned_elements_by_page:
            page_els = scanned_elements_by_page[page_no]
            is_scanned_page = True
        else:
            page_els = native_by_first_page.get(page_no, [])
            is_scanned_page = False

        first_on_page = True
        for raw_el in page_els:
            el = raw_el.model_copy(deep=True)
            if el.kind == "text" and _HEADING_RE.match(el.content.strip()):
                active_heading = el.content.strip()
                el.heading = active_heading
            elif el.heading:
                active_heading = el.heading
            elif active_heading:
                el.heading = active_heading

            if first_on_page and el.kind == "table" and el.rows and merged:
                prev_el = merged[-1]
                prev_last_page = max(prev_el.pages) if prev_el.pages else -1
                did_merge, merged_rows = merge_cross_page_tables(
                    prev_el,
                    el.rows,
                    prev_page=prev_last_page,
                    curr_page=page_no,
                    allow_headerless_continuation=is_scanned_page,
                )
                if did_merge:
                    prev_el.rows = merged_rows
                    prev_el.content = markdown_table(merged_rows)
                    prev_el.pages = sorted(set(prev_el.pages + el.pages))
                    first_on_page = False
                    continue

            merged.append(el)
            first_on_page = False

    for raw_el in unpaged:
        merged.append(raw_el.model_copy(deep=True))

    for idx, el in enumerate(merged):
        el.id = f"e-{idx}"
    return merged


__all__ = [
    "markdown_to_elements",
    "merge_cross_page_tables",
    "merge_hybrid_pdf_elements",
    "strip_markdown_fences",
]
