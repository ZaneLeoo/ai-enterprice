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
    return f"{config.mode}:{config.max_chunk_chars}:{config.chunk_overlap}:v4:{digest}"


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
    text: str, size: int, overlap: int, separator: str, *, protected_prefix: int = 0
) -> list[Chunk]:
    """Honor every explicit separator; overlap applies only inside oversized units."""
    if not separator:
        return _split_legacy(text, size, overlap, "")
    chunks: list[Chunk] = []
    start = 0
    while start < len(text):
        boundary = text.find(separator, max(start, protected_prefix))
        end = boundary + len(separator) if boundary >= 0 else len(text)
        unit = text[start:end]
        if unit.strip():
            for chunk in _split_legacy(unit, size, overlap, ""):
                chunks.append(
                    replace(
                        chunk, ordinal=len(chunks), start=start + chunk.start, end=start + chunk.end
                    )
                )
                if len(chunks) > 4000:
                    raise ControlError(
                        422, "knowledge_chunks_invalid", "分块数量超出 4000 个限制。"
                    )
        start = end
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
            starts = (
                sorted({0, *(start for start, _ in _markdown_headings(text)), len(text)})
                if media_type == "text/markdown"
                else [0, len(text)]
            )
            chunks = []
            for start, end in pairwise(starts):
                if not text[start:end].strip():
                    continue
                heading_marker = (
                    re.match(r"^ {0,3}#{1,6}[ \t]+", text[start:end])
                    if media_type == "text/markdown"
                    else None
                )
                for chunk in _split(
                    text[start:end],
                    config.max_chunk_chars,
                    config.chunk_overlap,
                    config.separator,
                    protected_prefix=heading_marker.end() if heading_marker else 0,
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
