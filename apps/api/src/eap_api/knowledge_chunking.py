"""Deterministic bounded splitting; offsets address the preprocessed text."""

import hashlib
import re
from dataclasses import dataclass, replace
from itertools import pairwise

from eap_api.control_errors import ControlError
from eap_api.knowledge_config import ChunkingConfig
from eap_api.knowledge_keyword import extract_keywords


@dataclass(frozen=True)
class Chunk:
    ordinal: int
    start: int
    end: int
    text: str
    child_chunks: tuple["Chunk", ...] = ()
    keywords: tuple[str, ...] = ()


def chunker_fingerprint(config: ChunkingConfig) -> str:
    digest = hashlib.sha256(config.model_dump_json().encode()).hexdigest()[:16]
    return f"{config.mode}:{config.max_chunk_chars}:{config.chunk_overlap}:v7:{digest}"


_ATX_HEADING_LINE = re.compile(r"^ {0,3}#{1,6}[ \t]+\S")
_ATX_HEADING_PREFIX = re.compile(r"^ {0,3}#{1,6}[ \t]+")


def _is_heading_only(section: str) -> bool:
    """Return True when a Markdown section contains only ATX heading line(s) and no body."""
    non_empty = [line for line in section.splitlines() if line.strip()]
    return bool(non_empty) and all(_ATX_HEADING_LINE.match(line) for line in non_empty)


def _leading_headings_prefix(section: str) -> int:
    """Protect leading ATX heading markers from literal custom separators (e.g. '##')."""
    offset = 0
    protected = 0
    lines = section.splitlines(keepends=True)
    for idx, line in enumerate(lines):
        if _ATX_HEADING_LINE.match(line):
            next_is_heading = idx + 1 < len(lines) and bool(_ATX_HEADING_LINE.match(lines[idx + 1]))
            if next_is_heading:
                protected = offset + len(line)
            else:
                marker = _ATX_HEADING_PREFIX.match(line)
                protected = offset + (marker.end() if marker else 0)
                break
        else:
            break
        offset += len(line)
    return protected


def _markdown_section_ranges(text: str, max_chunk_chars: int) -> list[tuple[int, int]]:
    """Split on ATX headings and merge bodyless heading-only sections forward to stay traceable."""
    starts = sorted({0, *(start for start, _ in _markdown_headings(text)), len(text)})
    raw_ranges = [(s, e) for s, e in pairwise(starts) if text[s:e].strip()]
    merged: list[tuple[int, int]] = []
    idx = 0
    while idx < len(raw_ranges):
        sec_start, sec_end = raw_ranges[idx]
        while (
            idx + 1 < len(raw_ranges)
            and _is_heading_only(text[sec_start:sec_end])
            and raw_ranges[idx + 1][1] - sec_start <= max_chunk_chars
        ):
            idx += 1
            sec_end = raw_ranges[idx][1]
        merged.append((sec_start, sec_end))
        idx += 1
    return merged


_TABLE_ROW = re.compile(r"^ {0,3}\|.*\|[ \t]*$")
_TABLE_SEP = re.compile(r"^ {0,3}\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$")


def _is_markdown_table(unit: str) -> bool:
    """Detect a Markdown table block (optionally preceded by its heading line)."""
    lines = [line for line in unit.splitlines() if line.strip()]
    if len(lines) < 2:
        return False
    if not any(_TABLE_SEP.match(line) for line in lines):
        return False
    return sum(1 for line in lines if _TABLE_ROW.match(line)) >= 2


def _split_markdown_table(unit: str, size: int, overlap: int) -> list[Chunk]:
    """Split an oversized Markdown table on complete row boundaries, repeating the 2-line header.

    Continuation chunks keep their true ``[start, end]`` span in the preprocessed source Markdown so
    ``split_document`` retains exact element/page provenance while prepending the header + separator
    lines to ``chunk.text``. Safely falls back to ``_split_legacy`` when the header itself leaves
    insufficient budget.
    """
    if len(unit) <= size:
        return [Chunk(0, 0, len(unit), unit)]

    line_spans: list[tuple[int, int, str]] = []
    cursor = 0
    for raw_line in unit.splitlines(keepends=True):
        line_spans.append((cursor, cursor + len(raw_line), raw_line))
        cursor += len(raw_line)

    sep_idx: int | None = None
    for idx in range(1, len(line_spans)):
        if _TABLE_SEP.match(line_spans[idx][2]) and _TABLE_ROW.match(line_spans[idx - 1][2]):
            sep_idx = idx
            break
    if sep_idx is None or sep_idx + 1 >= len(line_spans):
        return _split_legacy(unit, size, overlap, "")

    header_idx = sep_idx - 1
    header_prefix = (
        line_spans[header_idx][2].rstrip("\n") + "\n" + line_spans[sep_idx][2].rstrip("\n") + "\n"
    )
    row_budget = size - len(header_prefix)
    if row_budget < 20:
        return _split_legacy(unit, size, overlap, "")

    # Identify contiguous table body rows immediately after the separator line.
    body_end_idx = sep_idx + 1
    while body_end_idx < len(line_spans):
        line_text = line_spans[body_end_idx][2]
        if not line_text.strip() or _TABLE_ROW.match(line_text):
            body_end_idx += 1
        else:
            break
    body_rows = [
        span for span in line_spans[sep_idx + 1 : body_end_idx] if _TABLE_ROW.match(span[2])
    ]
    if not body_rows:
        return _split_legacy(unit, size, overlap, "")

    chunks: list[Chunk] = []
    prefix_start = 0
    header_end = line_spans[sep_idx][1]
    table_start = line_spans[header_idx][0]

    def _emit_chunk(start: int, end: int, text: str) -> None:
        if not text.strip():
            return
        chunks.append(Chunk(len(chunks), start, end, text))
        if len(chunks) > 4000:
            raise ControlError(422, "knowledge_chunks_invalid", "分块数量超出 4000 个限制。")

    # If leading heading/text + table header + first row exceeds size, emit leading text separately.
    first_row = body_rows[0]
    if table_start > 0 and (first_row[1] - prefix_start) > size:
        for lead_chunk in _split_legacy(unit[:table_start], size, overlap, ""):
            _emit_chunk(lead_chunk.start, lead_chunk.end, lead_chunk.text)
        prefix_start = table_start

    # Pack chunk #1 starting from prefix_start (contains original header lines verbatim).
    row_cursor = 0
    if (first_row[1] - prefix_start) <= size:
        last_end = header_end
        while row_cursor < len(body_rows) and (body_rows[row_cursor][1] - prefix_start) <= size:
            last_end = body_rows[row_cursor][1]
            row_cursor += 1
        _emit_chunk(prefix_start, last_end, unit[prefix_start:last_end])
    else:
        # Degenerate single giant first row: split it while repeating header safely.
        row_start, _row_end, row_text = first_row
        for sub in _split_legacy(row_text, row_budget, 0, ""):
            _emit_chunk(row_start + sub.start, row_start + sub.end, header_prefix + sub.text)
        row_cursor = 1

    # Pack continuation chunks #2..#N on complete row boundaries with repeated 2-line header.
    while row_cursor < len(body_rows):
        cont_start = body_rows[row_cursor][0]
        if (body_rows[row_cursor][1] - cont_start) > row_budget:
            r_start, _r_end, r_text = body_rows[row_cursor]
            for sub in _split_legacy(r_text, row_budget, 0, ""):
                _emit_chunk(r_start + sub.start, r_start + sub.end, header_prefix + sub.text)
            row_cursor += 1
            continue

        cont_end = cont_start
        while row_cursor < len(body_rows) and (body_rows[row_cursor][1] - cont_start) <= row_budget:
            cont_end = body_rows[row_cursor][1]
            row_cursor += 1
        _emit_chunk(cont_start, cont_end, header_prefix + unit[cont_start:cont_end])

    # Handle any non-table trailing text inside the same unit (without repeating table header).
    if body_end_idx < len(line_spans):
        tail_start = line_spans[body_end_idx][0]
        tail_text = unit[tail_start:]
        if tail_text.strip():
            for sub in _split_legacy(tail_text, size, overlap, ""):
                _emit_chunk(tail_start + sub.start, tail_start + sub.end, sub.text)

    return chunks or _split_legacy(unit, size, overlap, "")


def _markdown_headings(text: str) -> list[tuple[int, int]]:
    """ATX headings outside CommonMark-style fenced code, with source offsets."""
    headings: list[tuple[int, int]] = []
    fence: tuple[str, int] | None = None
    offset = 0
    for line in text.splitlines(keepends=True):
        marker = re.match(r"^ {0,3}(`{3,}|~{3,})(.*?)(?:\n|$)", line)
        if fence:
            if (
                marker
                and marker[1][0] == fence[0]
                and len(marker[1]) >= fence[1]
                and not marker[2].strip()
            ):
                fence = None
        elif marker and (marker[1][0] == "~" or "`" not in marker[2]):
            fence = marker[1][0], len(marker[1])
        elif re.match(r"^ {0,3}#{1,6}[ \t]+\S", line):
            headings.append((offset, offset + len(line)))
        offset += len(line)
    return headings


def preprocess(
    text: str, config: ChunkingConfig, *, media_type: str = "text/plain", legacy: bool = False
) -> str:
    if media_type == "text/markdown" and not legacy:
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        # A heading belongs to its body. Remove only the blank gap after headings,
        # retaining Markdown markers and code; offsets address this normalized text.
        pieces: list[str] = []
        cursor = 0
        blank_lines = re.compile(r"(?:[ \t]*\n)+")
        for _, end in _markdown_headings(text):
            gap = blank_lines.match(text, end)
            if gap:
                pieces.append(text[cursor:end])
                cursor = gap.end()
        text = "".join([*pieces, text[cursor:]])
    if config.remove_urls_emails:
        text = re.sub(r"https?://[^\s<>，。！？；、]+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}", "", text)
    if config.remove_extra_spaces:
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        text = re.sub(r"[^\S\n]+", " ", text)
        text = re.sub(r" *\n *", "\n", text)
        text = re.sub(r"\n{3,}", "\n\n", text)
    return text


def _split_legacy(
    text: str, size: int, overlap: int, separator: str, *, paragraph: bool = False
) -> list[Chunk]:
    chunks: list[Chunk] = []
    start = 0
    while start < len(text):
        end = min(start + size, len(text))
        if end < len(text):
            # A boundary must leave strictly more than the overlap, guaranteeing progress.
            lower = start + max(overlap + 1, 1 if paragraph else size * 3 // 4)
            marks = (separator,) if separator else ("\n", "。", ". ")
            boundaries = [
                (position + len(mark))
                for mark in marks
                if (position := text.rfind(mark, lower, end)) >= 0
            ]
            if boundaries:
                end = max(boundaries)
        if text[start:end].strip():
            chunks.append(Chunk(len(chunks), start, end, text[start:end]))
            if len(chunks) > 4000:
                raise ControlError(422, "knowledge_chunks_invalid", "分块数量超出 4000 个限制。")
        if end == len(text):
            break
        start = end - overlap
    if not chunks:
        raise ControlError(422, "knowledge_chunks_invalid", "预处理后的文档内容为空。")
    return chunks


def _split(
    text: str,
    size: int,
    overlap: int,
    separator: str,
    *,
    protected_prefix: int = 0,
    isolate_tables: bool = False,
) -> list[Chunk]:
    """Split on explicit separators; merge short whitespace-delimited paragraphs up to size."""
    if not separator:
        if isolate_tables and _is_markdown_table(text) and len(text) > size:
            return _split_markdown_table(text, size, overlap)
        return _split_legacy(text, size, overlap, "")

    units: list[tuple[int, int]] = []
    start = 0
    while start < len(text):
        boundary = text.find(separator, max(start, protected_prefix))
        end = boundary + len(separator) if boundary >= 0 else len(text)
        units.append((start, end))
        start = end

    merge_short = not separator.strip()
    chunks: list[Chunk] = []

    def append_chunk(chunk_start: int, chunk_end: int) -> None:
        segment = text[chunk_start:chunk_end]
        if not segment.strip():
            return
        chunks.append(Chunk(len(chunks), chunk_start, chunk_end, segment))
        if len(chunks) > 4000:
            raise ControlError(422, "knowledge_chunks_invalid", "分块数量超出 4000 个限制。")

    def emit_unit(unit_start: int, unit_end: int) -> None:
        unit = text[unit_start:unit_end]
        if not unit.strip():
            return
        sub_chunks = (
            _split_markdown_table(unit, size, overlap)
            if isolate_tables and _is_markdown_table(unit) and len(unit) > size
            else _split_legacy(unit, size, overlap, "")
        )
        for chunk in sub_chunks:
            chunks.append(
                replace(
                    chunk,
                    ordinal=len(chunks),
                    start=unit_start + chunk.start,
                    end=unit_start + chunk.end,
                )
            )
            if len(chunks) > 4000:
                raise ControlError(422, "knowledge_chunks_invalid", "分块数量超出 4000 个限制。")

    if not merge_short:
        for unit_start, unit_end in units:
            emit_unit(unit_start, unit_end)
    else:
        buf_start: int | None = None
        buf_end: int = 0

        def flush_buffer() -> None:
            nonlocal buf_start, buf_end
            if buf_start is not None:
                append_chunk(buf_start, buf_end)
                buf_start = None
                buf_end = 0

        for unit_start, unit_end in units:
            unit = text[unit_start:unit_end]
            if not unit.strip():
                continue
            is_table = isolate_tables and _is_markdown_table(unit)
            if is_table or len(unit) > size:
                flush_buffer()
                emit_unit(unit_start, unit_end)
                continue
            if buf_start is None:
                buf_start = unit_start
                buf_end = unit_end
            elif unit_end - buf_start <= size:
                buf_end = unit_end
            else:
                flush_buffer()
                buf_start = unit_start
                buf_end = unit_end
        flush_buffer()

    if not chunks:
        raise ControlError(422, "knowledge_chunks_invalid", "预处理后的文档内容为空。")
    return chunks


def chunk_text(
    text: str,
    config: ChunkingConfig | None = None,
    keyword_number: int = 10,
    *,
    media_type: str = "text/plain",
    legacy: bool = False,
) -> list[Chunk]:
    config = config or ChunkingConfig()
    text = preprocess(text, config, media_type=media_type, legacy=legacy)
    chunks: list[Chunk]
    if config.mode == "general":
        if legacy:
            chunks = _split_legacy(
                text, config.max_chunk_chars, config.chunk_overlap, config.separator
            )
        else:
            ranges = (
                _markdown_section_ranges(text, config.max_chunk_chars)
                if media_type == "text/markdown"
                else [(0, len(text))]
            )
            chunks = []
            for start, end in ranges:
                section = text[start:end]
                if not section.strip():
                    continue
                protected = (
                    _leading_headings_prefix(section) if media_type == "text/markdown" else 0
                )
                for chunk in _split(
                    section,
                    config.max_chunk_chars,
                    config.chunk_overlap,
                    config.separator,
                    protected_prefix=protected,
                    isolate_tables=media_type == "text/markdown",
                ):
                    chunks.append(
                        replace(
                            chunk,
                            ordinal=len(chunks),
                            start=start + chunk.start,
                            end=start + chunk.end,
                        )
                    )
                    if len(chunks) > 4000:
                        raise ControlError(
                            422, "knowledge_chunks_invalid", "分块数量超出 4000 个限制。"
                        )
            if not chunks:
                raise ControlError(422, "knowledge_chunks_invalid", "预处理后的文档内容为空。")
    else:
        if config.parent_mode == "full_doc":
            if len(text) > config.parent_max_chunk_chars:
                raise ControlError(
                    422,
                    "knowledge_parent_too_large",
                    "全文父块超过配置的字符上限，请改用段落父块或提高上限。",
                )
            chunks = _split_legacy(text, config.parent_max_chunk_chars, 0, "")
        else:
            chunks = (
                _split_legacy(
                    text, config.parent_max_chunk_chars, 0, config.parent_separator, paragraph=True
                )
                if legacy
                else _split(text, config.parent_max_chunk_chars, 0, config.parent_separator)
            )
        parents: list[Chunk] = []
        child_count = 0
        for parent in chunks:
            children = (
                _split_legacy(
                    parent.text,
                    config.child_max_chunk_chars,
                    0,
                    config.child_separator,
                    paragraph=True,
                )
                if legacy
                else _split(parent.text, config.child_max_chunk_chars, 0, config.child_separator)
            )
            child_count += len(children)
            if child_count > 4000:
                raise ControlError(422, "knowledge_chunks_invalid", "子块总数超出 4000 个限制。")
            parents.append(
                replace(
                    parent,
                    child_chunks=tuple(
                        replace(
                            child, start=parent.start + child.start, end=parent.start + child.end
                        )
                        for child in children
                    ),
                )
            )
        chunks = parents
    keywords = extract_keywords([chunk.text for chunk in chunks], keyword_number)
    result: list[Chunk] = []
    for chunk, tags in zip(chunks, keywords, strict=True):
        child_tags = extract_keywords([child.text for child in chunk.child_chunks], keyword_number)
        result.append(
            replace(
                chunk,
                keywords=tuple(tags),
                child_chunks=tuple(
                    replace(child, keywords=tuple(tags))
                    for child, tags in zip(chunk.child_chunks, child_tags, strict=True)
                ),
            )
        )
    return result
