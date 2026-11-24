"""Pluggable document parser protocol and normalized element/result models."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Literal, Protocol, runtime_checkable

from pydantic import BaseModel, Field

DEFAULT_MEMORY_LIMIT_MB = 1536


class ParsedElement(BaseModel):
    """Canonical structured element matching KnowledgeParsedElement schema."""

    id: str
    kind: Literal["text", "table", "image"]
    content: str = ""
    pages: list[int] = Field(default_factory=lambda: list[int]())
    heading: str = ""
    asset_id: str | None = None
    caption: str | None = None
    rows: list[list[str]] | None = None
    positions: list[dict[str, Any]] = Field(default_factory=lambda: list[dict[str, Any]]())
    source_ref: str | None = None


class PageTextCoverage(BaseModel):
    """Per-page text layer diagnostic used to separate electronic vs scanned PDF pages."""

    page_no: int = Field(ge=1)
    char_count: int = Field(ge=0)
    image_count: int = Field(ge=0)
    image_area_ratio: float = Field(ge=0.0, le=1.0)
    needs_vlm: bool = False


class ScannedPageRender(BaseModel):
    """Rendered PNG metadata for a low-coverage/scanned PDF page awaiting VLM or OCR."""

    page_no: int = Field(ge=1)
    filename: str
    width: int = Field(ge=1)
    height: int = Field(ge=1)


class ParsedDocumentResult(BaseModel):
    """Unified output emitted by pluggable parsers and consumed by the background worker."""

    elements: list[ParsedElement]
    assets: list[dict[str, object]] = Field(default_factory=lambda: list[dict[str, object]]())
    page_count: int | None = None
    parser: str
    markdown: str | None = None
    raw: dict[str, Any] = Field(default_factory=lambda: dict[str, Any]())
    page_coverage: list[PageTextCoverage] = Field(default_factory=lambda: list[PageTextCoverage]())
    low_coverage_pages: list[int] = Field(default_factory=lambda: list[int]())
    scanned_pages: list[ScannedPageRender] = Field(
        default_factory=lambda: list[ScannedPageRender]()
    )
    warnings: list[str] = Field(default_factory=lambda: list[str]())


@runtime_checkable
class DocumentParser(Protocol):
    """Contract every knowledge-base document parser backend must satisfy."""

    name: str

    def supports(self, media_type: str) -> bool:
        """Return True if this parser handles the given canonical MIME type."""
        ...

    def parse(self, source: Path, destination: Path, media_type: str) -> ParsedDocumentResult:
        """Parse ``source`` and write any extracted image assets into ``destination``."""
        ...


__all__ = [
    "DEFAULT_MEMORY_LIMIT_MB",
    "DocumentParser",
    "PageTextCoverage",
    "ParsedDocumentResult",
    "ParsedElement",
    "ScannedPageRender",
]
