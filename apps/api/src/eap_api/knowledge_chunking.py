"""Deterministic bounded splitting; offsets address the preprocessed text."""

import hashlib
import re
from dataclasses import dataclass

from eap_api.control_errors import ControlError
from eap_api.knowledge_config import ChunkingConfig


@dataclass(frozen=True)
class Chunk:
    ordinal: int
    start: int
    end: int
    text: str


def chunker_fingerprint(config: ChunkingConfig) -> str:
    digest = hashlib.sha256(config.model_dump_json().encode()).hexdigest()[:16]
    return f"general:{config.max_chunk_chars}:{config.chunk_overlap}:v2:{digest}"


def preprocess(text: str, config: ChunkingConfig) -> str:
    if config.remove_urls_emails:
        text = re.sub(r"https?://[^\s<>，。！？；、]+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}", "", text)
    if config.remove_extra_spaces:
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        text = re.sub(r"[^\S\n]+", " ", text)
        text = re.sub(r" *\n *", "\n", text)
        text = re.sub(r"\n{3,}", "\n\n", text)
    return text


def chunk_text(text: str, config: ChunkingConfig | None = None) -> list[Chunk]:
    config = config or ChunkingConfig()
    text = preprocess(text, config)
    chunks: list[Chunk] = []
    start = 0
    while start < len(text):
        end = min(start + config.max_chunk_chars, len(text))
        if end < len(text):
            # A boundary must leave strictly more than the overlap, guaranteeing progress.
            lower = start + max(config.chunk_overlap + 1, config.max_chunk_chars * 3 // 4)
            marks = (config.separator,) if config.separator else ("\n", "。", ". ")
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
        start = end - config.chunk_overlap
    if not chunks:
        raise ControlError(422, "knowledge_chunks_invalid", "预处理后的文档内容为空。")
    return chunks
