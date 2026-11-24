"""Pluggable document parser registry inside eap_api."""

from __future__ import annotations

from pathlib import Path

from eap_api.document_parsing.base import DocumentParser, ParsedDocumentResult
from eap_api.document_parsing.office import NativeOfficeTextParser
from eap_api.document_parsing.pdf_native import PdfNativeParser


class ParserRegistry:
    """Ordered registry of pluggable document parsers."""

    def __init__(self, parsers: list[DocumentParser] | None = None) -> None:
        self._parsers: list[DocumentParser] = (
            list(parsers) if parsers is not None else [NativeOfficeTextParser(), PdfNativeParser()]
        )

    def register(self, parser: DocumentParser, *, prepend: bool = False) -> None:
        if prepend:
            self._parsers.insert(0, parser)
        else:
            self._parsers.append(parser)

    def resolve(self, media_type: str, *, preferred: str | None = None) -> DocumentParser:
        if preferred is not None:
            for parser in self._parsers:
                if parser.name == preferred and parser.supports(media_type):
                    return parser
        for parser in self._parsers:
            if parser.supports(media_type):
                return parser
        raise ValueError(f"未找到支持 {media_type} 的文档解析器。")

    def parse(
        self,
        source: Path,
        destination: Path,
        media_type: str,
        *,
        preferred: str | None = None,
        render_scanned_pages: bool = True,
    ) -> ParsedDocumentResult:
        parser = self.resolve(media_type, preferred=preferred)
        if isinstance(parser, PdfNativeParser):
            return parser.parse(
                source,
                destination,
                media_type,
                render_low_coverage_pages=render_scanned_pages,
            )
        return parser.parse(source, destination, media_type)


DEFAULT_REGISTRY = ParserRegistry()


def parse_document_native(
    source: Path,
    destination: Path,
    media_type: str,
    *,
    preferred: str | None = None,
    render_scanned_pages: bool = True,
) -> ParsedDocumentResult:
    """Parse a document via the default native pluggable registry."""
    return DEFAULT_REGISTRY.parse(
        source,
        destination,
        media_type,
        preferred=preferred,
        render_scanned_pages=render_scanned_pages,
    )


__all__ = ["DEFAULT_REGISTRY", "ParserRegistry", "parse_document_native"]
