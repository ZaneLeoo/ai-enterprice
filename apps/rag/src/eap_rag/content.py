"""Parsed document elements and Markdown table rendering."""

from typing import Any

from pydantic import BaseModel, Field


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


def markdown_table(rows: list[list[str]]) -> str:
    def line(row: list[str]) -> str:
        return (
            "| " + " | ".join(value.replace("|", "\\|").replace("\n", " ") for value in row) + " |"
        )

    return "\n".join([line(rows[0]), line(["---"] * len(rows[0])), *map(line, rows[1:])])
