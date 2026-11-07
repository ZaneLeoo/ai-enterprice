"""Bounded text extraction for the four V1 knowledge document formats."""

import re
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from zipfile import BadZipFile, ZipFile

from docx import Document
from docx.table import Table
from pypdf import PdfReader

from eap_api.control_errors import ControlError

SUPPORTED_DOCUMENT_TYPES = frozenset(
    {
        "application/pdf",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "text/plain",
        "text/markdown",
    }
)


def validate_document_type(media_type: str) -> str:
    if media_type not in SUPPORTED_DOCUMENT_TYPES:
        raise ControlError(
            422, "unsupported_document_type", "仅支持 PDF、DOCX、TXT 和 Markdown 文档。"
        )
    return media_type


MAX_DOCUMENT_BYTES = 20 * 1024 * 1024
MAX_EXTRACTED_CHARS = 2_000_000
MAX_DOCX_EXPANDED_BYTES = 64 * 1024 * 1024
EXTENSION_TYPES = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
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


def _parse_docx(data: bytes) -> str:
    try:
        with ZipFile(BytesIO(data)) as archive:
            if sum(item.file_size for item in archive.infolist()) > MAX_DOCX_EXPANDED_BYTES:
                raise ControlError(413, "document_expanded_too_large", "DOCX 解压后超过大小限制。")
    except BadZipFile:
        raise ControlError(422, "document_parse_failed", "DOCX 文档解析失败。") from None
    try:
        document = Document(BytesIO(data))
        blocks: list[str] = []
        for block in document.iter_inner_content():
            if isinstance(block, Table):
                for row in block.rows:
                    values = [cell.text.strip() for cell in row.cells]
                    if any(values):
                        blocks.append(" | ".join(values))
            elif block.text.strip():
                blocks.append(block.text.strip())
    except Exception:  # noqa: BLE001 -- parser errors are converted to a safe API error.
        raise ControlError(422, "document_parse_failed", "DOCX 文档解析失败。") from None
    return _clean_text("\n\n".join(blocks))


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
    if media_type == "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
        return ParsedDocument(_parse_docx(data), media_type, None)
    text, pages = _parse_pdf(data)
    return ParsedDocument(text, media_type, pages)


__all__ = ["MAX_DOCUMENT_BYTES", "MAX_EXTRACTED_CHARS", "ParsedDocument", "parse_document"]
