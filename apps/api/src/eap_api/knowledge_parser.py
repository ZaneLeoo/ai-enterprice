"""Bounded text extraction and type validation for knowledge document formats."""

import re
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from zipfile import BadZipFile, ZipFile

from pypdf import PdfReader

from eap_api.control_errors import ControlError
from eap_api.document_parsing import (
    DocumentParseError,
    extract_docx_structured,
    extract_pptx_structured,
    extract_xlsx_structured,
)

DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
XLSX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
PPTX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation"

SUPPORTED_DOCUMENT_TYPES = frozenset(
    {
        "application/pdf",
        DOCX_MEDIA_TYPE,
        XLSX_MEDIA_TYPE,
        PPTX_MEDIA_TYPE,
        "text/plain",
        "text/markdown",
    }
)


def validate_document_type(media_type: str) -> str:
    if media_type not in SUPPORTED_DOCUMENT_TYPES:
        raise ControlError(
            422,
            "unsupported_document_type",
            "仅支持 PDF、DOCX、XLSX、PPTX、TXT 和 Markdown 文档。",
        )
    return media_type


MAX_DOCUMENT_BYTES = 20 * 1024 * 1024
MAX_EXTRACTED_CHARS = 2_000_000
MAX_DOCX_EXPANDED_BYTES = 64 * 1024 * 1024
EXTENSION_TYPES = {
    ".pdf": "application/pdf",
    ".docx": DOCX_MEDIA_TYPE,
    ".xlsx": XLSX_MEDIA_TYPE,
    ".pptx": PPTX_MEDIA_TYPE,
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".markdown": "text/markdown",
}


@dataclass(frozen=True)
class ParsedDocument:
    text: str
    media_type: str
    page_count: int | None


def _clean_text(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    if not text:
        raise ControlError(
            422,
            "document_no_text",
            "文档未解析出可检索文本，请提供文本型文档；扫描件暂不支持 OCR。",
        )
    if len(text) > MAX_EXTRACTED_CHARS:
        raise ControlError(413, "document_text_too_large", "文档解析后的文本超过大小限制。")
    return text


def _parse_text(data: bytes) -> str:
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ControlError(
            422, "document_encoding_invalid", "TXT 或 Markdown 必须使用 UTF-8 编码。"
        ) from None
    if "\0" in text:
        raise ControlError(422, "document_encoding_invalid", "文档包含不支持的二进制内容。")
    return _clean_text(text)


def _check_ooxml_expanded_limit(data: bytes, label: str) -> None:
    try:
        with ZipFile(BytesIO(data)) as archive:
            if sum(item.file_size for item in archive.infolist()) > MAX_DOCX_EXPANDED_BYTES:
                raise ControlError(
                    413, "document_expanded_too_large", f"{label} 解压后超过大小限制。"
                )
    except BadZipFile:
        raise ControlError(422, "document_parse_failed", f"{label} 文档解析失败。") from None


def _parse_docx(data: bytes) -> str:
    _check_ooxml_expanded_limit(data, "DOCX")
    try:
        structured = extract_docx_structured(data, max_images=0)
    except DocumentParseError:
        raise ControlError(422, "document_parse_failed", "DOCX 文档解析失败。") from None
    except Exception:  # noqa: BLE001 -- parser errors are converted to a safe API error.
        raise ControlError(422, "document_parse_failed", "DOCX 文档解析失败。") from None
    blocks: list[str] = []
    for block in structured.blocks:
        if block.kind == "table" and block.rows:
            for row in block.rows:
                if any(row):
                    blocks.append(" | ".join(row))
        elif block.kind == "text" and block.content.strip():
            blocks.append(block.content.strip())
    return _clean_text("\n\n".join(blocks))


def _parse_xlsx(data: bytes) -> tuple[str, int | None]:
    _check_ooxml_expanded_limit(data, "XLSX")
    try:
        structured = extract_xlsx_structured(data)
    except DocumentParseError:
        raise ControlError(422, "document_parse_failed", "XLSX 文档解析失败。") from None
    except Exception:  # noqa: BLE001
        raise ControlError(422, "document_parse_failed", "XLSX 文档解析失败。") from None
    parts = [block.content.strip() for block in structured.blocks if block.content.strip()]
    return _clean_text("\n\n".join(parts)), structured.page_count


def _parse_pptx(data: bytes) -> tuple[str, int | None]:
    _check_ooxml_expanded_limit(data, "PPTX")
    try:
        structured = extract_pptx_structured(data, extract_images=False)
    except DocumentParseError:
        raise ControlError(422, "document_parse_failed", "PPTX 文档解析失败。") from None
    except Exception:  # noqa: BLE001
        raise ControlError(422, "document_parse_failed", "PPTX 文档解析失败。") from None
    parts = [block.content.strip() for block in structured.blocks if block.content.strip()]
    return _clean_text("\n\n".join(parts)), structured.page_count


def _parse_pdf(data: bytes) -> tuple[str, int]:
    try:
        reader = PdfReader(BytesIO(data), strict=False)
        if reader.is_encrypted:
            raise ControlError(422, "document_encrypted", "暂不支持加密 PDF。")
        pages: list[str] = []
        char_count = 0
        for page in reader.pages:
            text = page.extract_text() or ""
            char_count += len(text)
            if char_count > MAX_EXTRACTED_CHARS:
                raise ControlError(413, "document_text_too_large", "文档解析后的文本超过大小限制。")
            pages.append(text)
    except ControlError:
        raise
    except Exception:  # noqa: BLE001 -- parser errors are converted to a safe API error.
        raise ControlError(422, "document_parse_failed", "PDF 文档解析失败。") from None
    return _clean_text("\n\n".join(pages)), len(pages)


def parse_document(filename: str, media_type: str, data: bytes) -> ParsedDocument:
    if not data:
        raise ControlError(422, "document_empty", "文档不能为空。")
    if len(data) > MAX_DOCUMENT_BYTES:
        raise ControlError(413, "document_upload_too_large", "单个知识库文档不得超过 20 MiB。")
    media_type = validate_document_type(media_type)
    extension = Path(filename).suffix.casefold()
    expected = EXTENSION_TYPES.get(extension)
    if expected is None or expected != media_type:
        raise ControlError(422, "document_extension_mismatch", "文件扩展名与文档类型不匹配。")
    if media_type in {"text/plain", "text/markdown"}:
        return ParsedDocument(_parse_text(data), media_type, None)
    if media_type == DOCX_MEDIA_TYPE:
        return ParsedDocument(_parse_docx(data), media_type, None)
    if media_type == XLSX_MEDIA_TYPE:
        text, pages = _parse_xlsx(data)
        return ParsedDocument(text, media_type, pages)
    if media_type == PPTX_MEDIA_TYPE:
        text, pages = _parse_pptx(data)
        return ParsedDocument(text, media_type, pages)
    text, pages = _parse_pdf(data)
    return ParsedDocument(text, media_type, pages)


__all__ = [
    "DOCX_MEDIA_TYPE",
    "EXTENSION_TYPES",
    "MAX_DOCUMENT_BYTES",
    "MAX_EXTRACTED_CHARS",
    "PPTX_MEDIA_TYPE",
    "SUPPORTED_DOCUMENT_TYPES",
    "XLSX_MEDIA_TYPE",
    "ParsedDocument",
    "parse_document",
    "validate_document_type",
]
