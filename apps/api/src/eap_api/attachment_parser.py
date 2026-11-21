"""Lightweight, in-process validation and text extraction for temporary chat attachments.

No external Docling/OCR dependency: fast local parsing for text-layer PDF, DOCX,
XLSX, PPTX, CSV/TSV, JSON and plain text, plus strict magic-byte and image
dimension checks for Vision models.
"""

from __future__ import annotations

import csv
import io
import re
import stat
import struct
import zipfile
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Any, Literal
from xml.etree import ElementTree

from docx import Document
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P
from docx.table import Table
from docx.text.paragraph import Paragraph
from pypdf import PdfReader

from eap_api.control_errors import ControlError

AttachmentKind = Literal["image", "document", "data", "text"]

MAX_IMAGE_BYTES = 10_000_000
MAX_DOCUMENT_BYTES = 20_000_000
MAX_TEXT_BYTES = 10_000_000
MAX_EXTRACTED_CHARS = 32_000
MAX_ZIP_ENTRIES = 3_000
MAX_ZIP_UNCOMPRESSED_BYTES = 80_000_000
MAX_SHEETS_PREVIEW = 6
MAX_ROWS_PER_SHEET = 60
MAX_COLS_PER_SHEET = 20
MAX_CSV_ROWS_PREVIEW = 80
SCANNED_PDF_MIN_CHARS = 10

_UNSAFE_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')

# extension -> (canonical mime, kind, max_bytes)
ATTACHMENT_SPECS: dict[str, tuple[str, AttachmentKind, int]] = {
    "png": ("image/png", "image", MAX_IMAGE_BYTES),
    "jpg": ("image/jpeg", "image", MAX_IMAGE_BYTES),
    "jpeg": ("image/jpeg", "image", MAX_IMAGE_BYTES),
    "webp": ("image/webp", "image", MAX_IMAGE_BYTES),
    "gif": ("image/gif", "image", MAX_IMAGE_BYTES),
    "pdf": ("application/pdf", "document", MAX_DOCUMENT_BYTES),
    "docx": (
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "document",
        MAX_DOCUMENT_BYTES,
    ),
    "pptx": (
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "document",
        MAX_DOCUMENT_BYTES,
    ),
    "xlsx": (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "data",
        MAX_DOCUMENT_BYTES,
    ),
    "csv": ("text/csv", "data", MAX_DOCUMENT_BYTES),
    "tsv": ("text/tab-separated-values", "data", MAX_DOCUMENT_BYTES),
    "json": ("application/json", "data", MAX_TEXT_BYTES),
    "txt": ("text/plain", "text", MAX_TEXT_BYTES),
    "md": ("text/markdown", "text", MAX_TEXT_BYTES),
    "yaml": ("text/yaml", "text", MAX_TEXT_BYTES),
    "yml": ("text/yaml", "text", MAX_TEXT_BYTES),
    "xml": ("application/xml", "text", MAX_TEXT_BYTES),
    "log": ("text/plain", "text", MAX_TEXT_BYTES),
}

INLINE_ATTACHMENT_MIMES = frozenset(
    {
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/gif",
        "application/pdf",
        "text/plain",
        "text/csv",
        "text/tab-separated-values",
        "text/markdown",
        "text/yaml",
        "application/json",
        "application/xml",
    }
)


@dataclass(frozen=True)
class ParsedAttachment:
    filename: str
    extension: str
    mime_type: str
    kind: AttachmentKind
    extracted_text: str
    extracted_chars: int
    truncated: bool
    page_count: int | None = None
    width: int | None = None
    height: int | None = None


def sanitize_attachment_filename(raw_name: str) -> tuple[str, str]:
    name = PurePosixPath((raw_name or "").replace("\\", "/")).name
    name = re.sub(r"\s+", " ", _UNSAFE_CHARS.sub("_", name)).strip(". ")
    if not name or "." not in name:
        raise ControlError(422, "attachment_unsupported_type", "文件名缺少有效的扩展名。")
    stem, ext = name.rsplit(".", 1)
    extension = ext.lower()
    if extension not in ATTACHMENT_SPECS:
        raise ControlError(
            422,
            "attachment_unsupported_type",
            f"暂不支持 .{extension} 格式，请上传图片（PNG/JPG/WebP/GIF）或文档表格（PDF/DOCX/XLSX/PPTX/CSV/JSON/TXT/MD）。",
        )
    clean_stem = stem.strip(". ")[:100] or "attachment"
    return f"{clean_stem}.{extension}", extension


def _clip_text(text: str, limit: int = MAX_EXTRACTED_CHARS) -> tuple[str, bool]:
    cleaned = text.strip()
    if len(cleaned) <= limit:
        return cleaned, False
    return cleaned[
        :limit
    ].rstrip() + "\n…（内容较长，预览已截断；如需全量精确分析请通过沙箱读取原文件）", True


def _decode_text_bytes(data: bytes) -> str:
    if b"\x00" in data:
        raise ControlError(
            422, "attachment_invalid_file", "文本文件包含异常二进制空字节，无法读取。"
        )
    for encoding in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise ControlError(
        422, "attachment_invalid_file", "无法识别该文本文件的字符编码（支持 UTF-8 / GBK）。"
    )


def _parse_image_dimensions(extension: str, data: bytes) -> tuple[int | None, int | None]:
    if extension == "png":
        if len(data) < 24 or not data.startswith(b"\x89PNG\r\n\x1a\n"):
            raise ControlError(422, "attachment_invalid_file", "PNG 图片格式无效或已损坏。")
        w, h = struct.unpack(">II", data[16:24])
        return w, h
    if extension in {"jpg", "jpeg"}:
        if len(data) < 4 or not data.startswith(b"\xff\xd8"):
            raise ControlError(422, "attachment_invalid_file", "JPEG 图片格式无效或已损坏。")
        idx = 2
        while idx + 4 <= len(data):
            if data[idx] != 0xFF:
                idx += 1
                continue
            while idx < len(data) and data[idx] == 0xFF:
                idx += 1
            if idx >= len(data):
                break
            marker = data[idx]
            idx += 1
            if marker in {0xD8, 0xD9, 0x01} or 0xD0 <= marker <= 0xD7:
                continue
            if idx + 2 > len(data):
                break
            seg_len = struct.unpack(">H", data[idx : idx + 2])[0]
            if seg_len < 2 or idx + seg_len > len(data):
                break
            if marker in {
                0xC0,
                0xC1,
                0xC2,
                0xC3,
                0xC5,
                0xC6,
                0xC7,
                0xC9,
                0xCA,
                0xCB,
                0xCD,
                0xCE,
                0xCF,
            }:
                if idx + 7 <= len(data):
                    h, w = struct.unpack(">HH", data[idx + 3 : idx + 7])
                    return w, h
                break
            idx += seg_len
        return None, None
    if extension == "gif":
        if len(data) < 10 or data[:6] not in {b"GIF87a", b"GIF89a"}:
            raise ControlError(422, "attachment_invalid_file", "GIF 图片格式无效或已损坏。")
        w, h = struct.unpack("<HH", data[6:10])
        return w, h
    if extension == "webp":
        if len(data) < 30 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
            raise ControlError(422, "attachment_invalid_file", "WebP 图片格式无效或已损坏。")
        chunk = data[12:16]
        if chunk == b"VP8X" and len(data) >= 30:
            w = 1 + int.from_bytes(data[24:27], "little")
            h = 1 + int.from_bytes(data[27:30], "little")
            return w, h
        if chunk == b"VP8 " and len(data) >= 30:
            w, h = struct.unpack("<HH", data[26:30])
            return w & 0x3FFF, h & 0x3FFF
        if chunk == b"VP8L" and len(data) >= 25:
            bits = struct.unpack("<I", data[21:25])[0]
            return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
        return None, None
    return None, None


def _open_safe_ooxml(data: bytes, expected_member: str) -> zipfile.ZipFile:
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise ControlError(
            422, "attachment_invalid_file", "Office 文件已损坏或不是有效的 OOXML 格式。"
        ) from None
    entries = archive.infolist()
    names = [item.filename for item in entries]
    if (
        not 1 <= len(entries) <= MAX_ZIP_ENTRIES
        or len(set(names)) != len(names)
        or sum(item.file_size for item in entries) > MAX_ZIP_UNCOMPRESSED_BYTES
        or expected_member not in names
    ):
        archive.close()
        raise ControlError(
            422, "attachment_invalid_file", "Office 文件结构异常或体积超出安全上限。"
        )
    for item in entries:
        path = PurePosixPath(item.filename)
        if path.is_absolute() or ".." in path.parts or stat.S_ISLNK(item.external_attr >> 16):
            archive.close()
            raise ControlError(422, "attachment_invalid_file", "Office 文件包含不安全的路径项。")
    return archive


def _safe_xml_root(raw: bytes) -> ElementTree.Element:
    upper = raw[:2048].upper()
    if b"<!DOCTYPE" in upper or b"<!ENTITY" in upper:
        raise ControlError(422, "attachment_invalid_file", "文档 XML 包含不受支持的实体声明。")
    return ElementTree.fromstring(raw)


def _extract_pdf(data: bytes) -> tuple[str, bool, int]:
    if not data.startswith(b"%PDF-"):
        raise ControlError(422, "attachment_invalid_file", "PDF 文件头无效或已损坏。")
    try:
        reader = PdfReader(io.BytesIO(data))
    except Exception:  # noqa: BLE001 -- invalid PDF should return controlled 422.
        raise ControlError(
            422, "attachment_invalid_file", "PDF 文件无法解析，可能已损坏。"
        ) from None
    if reader.is_encrypted:
        raise ControlError(
            422,
            "attachment_encrypted_pdf",
            "暂不支持加密或受密码保护的 PDF，请解除密码后重新上传。",
        )
    page_count = len(reader.pages)
    if page_count == 0:
        raise ControlError(422, "attachment_invalid_file", "该 PDF 不包含任何页面。")

    pages_text: list[str] = []
    non_ws_total = 0
    accumulated = 0
    truncated = False
    for index, page in enumerate(reader.pages, start=1):
        try:
            text = (page.extract_text() or "").strip()
        except Exception:  # noqa: BLE001 -- tolerate broken single page stream.
            text = ""
        if text:
            non_ws_total += len(re.sub(r"\s+", "", text))
            if not truncated:
                block = f"## 第 {index} 页\n{text}"
                if accumulated + len(block) > MAX_EXTRACTED_CHARS:
                    remaining = max(0, MAX_EXTRACTED_CHARS - accumulated)
                    if remaining > 40:
                        pages_text.append(block[:remaining].rstrip())
                    truncated = True
                else:
                    pages_text.append(block)
                    accumulated += len(block) + 2

    if non_ws_total < SCANNED_PDF_MIN_CHARS:
        raise ControlError(
            422,
            "attachment_scanned_pdf",
            "该 PDF 为纯扫描件（未检测到可提取文字），当前版本暂不支持 OCR 识别，请上传文字版 PDF 或截图后切换视觉模型提问。",
        )

    combined = "\n\n".join(pages_text)
    if truncated:
        combined += (
            f"\n\n…（共 {page_count} 页，文本预览已截断；如需精确处理全本请调用沙箱读取原文件）"
        )
    return combined, truncated, page_count


def _extract_docx(data: bytes) -> tuple[str, bool]:
    with _open_safe_ooxml(data, "word/document.xml"):
        pass
    try:
        doc = Document(io.BytesIO(data))
    except Exception:  # noqa: BLE001
        raise ControlError(
            422, "attachment_invalid_file", "Word 文档无法解析，可能已损坏。"
        ) from None

    blocks: list[str] = []
    element: Any = doc.element
    for child in list(element.body.iterchildren()):
        if isinstance(child, CT_P):
            para = Paragraph(child, doc)
            text = para.text.strip()
            if text:
                style_name = (para.style.name if para.style else "") or ""
                if style_name.startswith("Heading"):
                    blocks.append(f"## {text}")
                else:
                    blocks.append(text)
        elif isinstance(child, CT_Tbl):
            table = Table(child, doc)
            rows_md: list[str] = []
            for row_idx, row in enumerate(table.rows):
                cells = [cell.text.replace("\n", " ").strip() for cell in row.cells]
                if not any(cells):
                    continue
                rows_md.append("| " + " | ".join(cells) + " |")
                if row_idx == 0:
                    rows_md.append("| " + " | ".join("---" for _ in cells) + " |")
            if rows_md:
                blocks.append("\n".join(rows_md))

    return _clip_text("\n\n".join(blocks))


def _col_ref_to_index(cell_ref: str) -> int:
    col = 0
    for ch in cell_ref:
        if "A" <= ch <= "Z":
            col = col * 26 + (ord(ch) - ord("A") + 1)
        elif "a" <= ch <= "z":
            col = col * 26 + (ord(ch) - ord("a") + 1)
        else:
            break
    return max(0, col - 1)


def _extract_xlsx(data: bytes) -> tuple[str, bool]:
    ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    rel_ns = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
    with _open_safe_ooxml(data, "xl/workbook.xml") as archive:
        names = set(archive.namelist())
        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in names:
            ss_root = _safe_xml_root(archive.read("xl/sharedStrings.xml"))
            for si in ss_root.findall(f"{ns}si"):
                shared_strings.append("".join(t.text or "" for t in si.iter(f"{ns}t")))

        rel_targets: dict[str, str] = {}
        if "xl/_rels/workbook.xml.rels" in names:
            rels_root = _safe_xml_root(archive.read("xl/_rels/workbook.xml.rels"))
            for rel in rels_root:
                rid = rel.get("Id")
                target = rel.get("Target")
                if rid and target:
                    normalized = target.lstrip("/")
                    if not normalized.startswith("xl/"):
                        normalized = "xl/" + normalized
                    rel_targets[rid] = normalized

        wb_root = _safe_xml_root(archive.read("xl/workbook.xml"))
        sheet_entries: list[tuple[str, str]] = []
        for idx, sheet in enumerate(wb_root.findall(f".//{ns}sheet"), start=1):
            title = sheet.get("name") or f"Sheet{idx}"
            rid = sheet.get(f"{rel_ns}id")
            target = rel_targets.get(rid or "", f"xl/worksheets/sheet{idx}.xml")
            if target in names:
                sheet_entries.append((title, target))

        sections: list[str] = []
        truncated = len(sheet_entries) > MAX_SHEETS_PREVIEW
        for sheet_name, target in sheet_entries[:MAX_SHEETS_PREVIEW]:
            sheet_root = _safe_xml_root(archive.read(target))
            rows: list[list[str]] = []
            total_rows = 0
            for row_el in sheet_root.findall(f".//{ns}sheetData/{ns}row"):
                total_rows += 1
                if len(rows) >= MAX_ROWS_PER_SHEET:
                    continue
                values: list[str] = []
                for cell in row_el.findall(f"{ns}c"):
                    ref = cell.get("r", "")
                    col_idx = _col_ref_to_index(ref) if ref else len(values)
                    if col_idx >= MAX_COLS_PER_SHEET:
                        truncated = True
                        continue
                    while len(values) < col_idx:
                        values.append("")
                    ctype = cell.get("t", "")
                    val = ""
                    if ctype == "s":
                        idx_text = cell.findtext(f"{ns}v", "")
                        if idx_text.isdigit() and int(idx_text) < len(shared_strings):
                            val = shared_strings[int(idx_text)]
                    elif ctype == "inlineStr":
                        val = "".join(t.text or "" for t in cell.iter(f"{ns}t"))
                    elif ctype == "b":
                        val = "TRUE" if cell.findtext(f"{ns}v", "") == "1" else "FALSE"
                    else:
                        val = cell.findtext(f"{ns}v", "")
                    values.append(val.replace("\n", " ").strip())
                if any(values):
                    rows.append(values)
            if total_rows > MAX_ROWS_PER_SHEET:
                truncated = True
            header = f"## 工作表：{sheet_name}（共 {total_rows} 行，预览前 {len(rows)} 行）"
            if not rows:
                sections.append(f"{header}\n（空表）")
                continue
            max_cols = min(MAX_COLS_PER_SHEET, max(len(r) for r in rows))
            table_lines: list[str] = []
            for r_idx, r in enumerate(rows):
                padded = [r[i] if i < len(r) else "" for i in range(max_cols)]
                table_lines.append("| " + " | ".join(padded) + " |")
                if r_idx == 0:
                    table_lines.append("| " + " | ".join("---" for _ in range(max_cols)) + " |")
            sections.append(header + "\n" + "\n".join(table_lines))

    clipped, was_clipped = _clip_text("\n\n".join(sections))
    return clipped, truncated or was_clipped


def _extract_pptx(data: bytes) -> tuple[str, bool, int]:
    a_ns = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
    with _open_safe_ooxml(data, "ppt/presentation.xml") as archive:
        names = set(archive.namelist())
        slides = sorted(
            (name for name in names if re.fullmatch(r"ppt/slides/slide\d+\.xml", name)),
            key=lambda p: int(re.findall(r"\d+", p)[-1]),
        )
        page_count = len(slides)
        sections: list[str] = []
        for idx, slide_path in enumerate(slides, start=1):
            root = _safe_xml_root(archive.read(slide_path))
            lines: list[str] = []
            for para in root.iter(f"{a_ns}p"):
                text = "".join(t.text or "" for t in para.iter(f"{a_ns}t")).strip()
                if text:
                    lines.append(text)
            notes_path = f"ppt/notesSlides/notesSlide{idx}.xml"
            notes_text = ""
            if notes_path in names:
                notes_root = _safe_xml_root(archive.read(notes_path))
                notes_parts = [
                    "".join(t.text or "" for t in para.iter(f"{a_ns}t")).strip()
                    for para in notes_root.iter(f"{a_ns}p")
                ]
                notes_text = " ".join(part for part in notes_parts if part and not part.isdigit())
            block = f"## 第 {idx} 页\n" + ("\n".join(lines) if lines else "（无文字）")
            if notes_text:
                block += f"\n备注：{notes_text}"
            sections.append(block)
    clipped, truncated = _clip_text("\n\n".join(sections))
    return clipped, truncated, page_count


def _extract_delimited(data: bytes, delimiter: str) -> tuple[str, bool]:
    text = _decode_text_bytes(data)
    reader = csv.reader(io.StringIO(text), delimiter=delimiter)
    rows: list[list[str]] = []
    total_rows = 0
    truncated = False
    for row in reader:
        total_rows += 1
        if len(rows) < MAX_CSV_ROWS_PREVIEW:
            if len(row) > MAX_COLS_PER_SHEET:
                truncated = True
            rows.append([cell.replace("\n", " ").strip() for cell in row[:MAX_COLS_PER_SHEET]])
    if total_rows > MAX_CSV_ROWS_PREVIEW:
        truncated = True
    if not rows:
        return "", False
    max_cols = max(len(r) for r in rows)
    lines = [f"共 {total_rows} 行，预览前 {len(rows)} 行："]
    for idx, r in enumerate(rows):
        padded = [r[i] if i < len(r) else "" for i in range(max_cols)]
        lines.append("| " + " | ".join(padded) + " |")
        if idx == 0:
            lines.append("| " + " | ".join("---" for _ in range(max_cols)) + " |")
    clipped, was_clipped = _clip_text("\n".join(lines))
    return clipped, truncated or was_clipped


def parse_attachment(raw_filename: str, data: bytes) -> ParsedAttachment:
    filename, extension = sanitize_attachment_filename(raw_filename)
    mime_type, kind, max_bytes = ATTACHMENT_SPECS[extension]
    if len(data) == 0:
        raise ControlError(422, "attachment_empty", "不能上传空文件。")
    if len(data) > max_bytes:
        limit_mb = max_bytes // 1_000_000
        raise ControlError(
            413,
            "attachment_too_large",
            f"文件「{filename}」超出单文件大小上限（最大 {limit_mb} MB）。",
        )

    if kind == "image":
        width, height = _parse_image_dimensions(extension, data)
        return ParsedAttachment(
            filename=filename,
            extension=extension,
            mime_type=mime_type,
            kind="image",
            extracted_text="",
            extracted_chars=0,
            truncated=False,
            width=width,
            height=height,
        )

    if extension == "pdf":
        text, truncated, page_count = _extract_pdf(data)
        return ParsedAttachment(
            filename=filename,
            extension=extension,
            mime_type=mime_type,
            kind="document",
            extracted_text=text,
            extracted_chars=len(text),
            truncated=truncated,
            page_count=page_count,
        )

    if extension == "docx":
        text, truncated = _extract_docx(data)
        return ParsedAttachment(
            filename=filename,
            extension=extension,
            mime_type=mime_type,
            kind="document",
            extracted_text=text,
            extracted_chars=len(text),
            truncated=truncated,
        )

    if extension == "pptx":
        text, truncated, page_count = _extract_pptx(data)
        return ParsedAttachment(
            filename=filename,
            extension=extension,
            mime_type=mime_type,
            kind="document",
            extracted_text=text,
            extracted_chars=len(text),
            truncated=truncated,
            page_count=page_count,
        )

    if extension == "xlsx":
        text, truncated = _extract_xlsx(data)
        return ParsedAttachment(
            filename=filename,
            extension=extension,
            mime_type=mime_type,
            kind="data",
            extracted_text=text,
            extracted_chars=len(text),
            truncated=truncated,
        )

    if extension in {"csv", "tsv"}:
        text, truncated = _extract_delimited(data, "\t" if extension == "tsv" else ",")
        return ParsedAttachment(
            filename=filename,
            extension=extension,
            mime_type=mime_type,
            kind="data",
            extracted_text=text,
            extracted_chars=len(text),
            truncated=truncated,
        )

    # json / txt / md / yaml / yml / xml / log
    raw_text = _decode_text_bytes(data)
    text, truncated = _clip_text(raw_text)
    return ParsedAttachment(
        filename=filename,
        extension=extension,
        mime_type=mime_type,
        kind=kind,
        extracted_text=text,
        extracted_chars=len(text),
        truncated=truncated,
    )
