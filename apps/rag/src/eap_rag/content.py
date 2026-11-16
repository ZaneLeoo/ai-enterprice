"""Structure-preserving, editable document elements and chunks."""

import hashlib
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class Element(BaseModel):
    id: str
    kind: str
    content: str
    pages: list[int] = Field(default_factory=list)
    heading: str = ""
    asset_id: str | None = None
    rows: list[list[str]] | None = None
    positions: list[dict[str, Any]] = Field(default_factory=list)
    source_ref: str | None = None


class DraftChunk(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    kind: str = "text"
    content: str = Field(min_length=1, max_length=30000)
    element_ids: list[str] = Field(default_factory=list, max_length=1000)
    pages: list[int] = Field(default_factory=list)
    asset_ids: list[str] = Field(default_factory=list)
    heading: str = ""
    enabled: bool = True


def markdown_table(rows: list[list[str]]) -> str:
    def line(row: list[str]) -> str:
        return (
            "| " + " | ".join(value.replace("|", "\\|").replace("\n", " ") for value in row) + " |"
        )

    return "\n".join([line(rows[0]), line(["---"] * len(rows[0])), *map(line, rows[1:])])


def split_elements(elements: list[Element], max_chars: int = 1600) -> list[DraftChunk]:
    """Keep logical elements and repeat table headers when splitting large tables."""
    chunks: list[DraftChunk] = []
    pending: list[Element] = []

    def append(group: list[Element], content: str, part: int = 0) -> None:
        identity = "|".join(element.id for element in group) + f":{part}"
        chunks.append(
            DraftChunk(
                id="c-" + hashlib.sha256(identity.encode()).hexdigest()[:24],
                kind=group[0].kind if len(group) == 1 else "text",
                content=content,
                element_ids=[element.id for element in group],
                pages=sorted({page for element in group for page in element.pages}),
                asset_ids=[element.asset_id for element in group if element.asset_id],
                heading=group[0].heading,
            )
        )

    def flush() -> None:
        if pending:
            append(pending, "\n\n".join(element.content for element in pending))
            pending.clear()

    for element in elements:
        if not element.content.strip():
            continue
        if element.kind in {"table", "image"}:
            flush()
            if element.rows and len(element.rows) > 2 and len(element.content) > max_chars:
                batch = [element.rows[0]]
                part = 0
                for row in element.rows[1:]:
                    if len(markdown_table(batch + [row])) > max_chars and len(batch) > 1:
                        append([element], markdown_table(batch), part)
                        part += 1
                        batch = [element.rows[0]]
                    batch.append(row)
                append([element], markdown_table(batch), part)
            else:
                append([element], element.content)
            continue
        if pending and (
            pending[-1].heading != element.heading
            or sum(len(item.content) + 2 for item in pending) + len(element.content) > max_chars
        ):
            flush()
        if len(element.content) > max_chars:
            flush()
            for part, offset in enumerate(range(0, len(element.content), max_chars)):
                append([element], element.content[offset : offset + max_chars], part)
        else:
            pending.append(element)
    flush()
    if not chunks or len(chunks) > 4000:
        raise ValueError("文档没有可用切片，或切片数量超过 4000。")
    return chunks
