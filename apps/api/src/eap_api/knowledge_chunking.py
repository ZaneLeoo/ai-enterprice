"""Deterministic bounded splitting; offsets address the preprocessed text."""

import hashlib
import re
from dataclasses import dataclass, replace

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
    return f"{config.mode}:{config.max_chunk_chars}:{config.chunk_overlap}:v3:{digest}"


def preprocess(text: str, config: ChunkingConfig) -> str:
    if config.remove_urls_emails:
        text = re.sub(r"https?://[^\s<>，。！？；、]+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}", "", text)
    if config.remove_extra_spaces:
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        text = re.sub(r"[^\S\n]+", " ", text)
        text = re.sub(r" *\n *", "\n", text)
        text = re.sub(r"\n{3,}", "\n\n", text)
    return text


def _split(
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


def chunk_text(
    text: str, config: ChunkingConfig | None = None, keyword_number: int = 10
) -> list[Chunk]:
    config = config or ChunkingConfig()
    text = preprocess(text, config)
    if config.mode == "general":
        chunks = _split(text, config.max_chunk_chars, config.chunk_overlap, config.separator)
    else:
        if config.parent_mode == "full_doc":
            if len(text) > config.parent_max_chunk_chars:
                raise ControlError(
                    422,
                    "knowledge_parent_too_large",
                    "全文父块超过配置的字符上限，请改用段落父块或提高上限。",
                )
            chunks = _split(text, config.parent_max_chunk_chars, 0, "")
        else:
            chunks = _split(
                text, config.parent_max_chunk_chars, 0, config.parent_separator, paragraph=True
            )
        parents: list[Chunk] = []
        child_count = 0
        for parent in chunks:
            children = _split(
                parent.text, config.child_max_chunk_chars, 0, config.child_separator, paragraph=True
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
