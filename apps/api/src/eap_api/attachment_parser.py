"""Lightweight, in-process validation, text and visual extraction for temporary chat attachments.

Supports direct Vision images, text-layer PDFs with embedded images, pure/hybrid scanned PDFs
rendered via PDFium, DOCX with in-place embedded image anchors, XLSX, PPTX, CSV/TSV, JSON and
plain text. No external Docling dependency is required.
"""

from __future__ import annotations

import csv
import hashlib
import io
import re
import stat
import struct
import zipfile
from collections import Counter
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Any, Literal
from xml.etree import ElementTree

import pypdfium2 as pdfium  # pyright: ignore[reportMissingTypeStubs]
from docx import Document
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P
from docx.table import Table
from docx.text.paragraph import Paragraph
from PIL import Image, ImageOps
from pypdf import PdfReader

from eap_api.control_errors import ControlError

AttachmentKind = Literal["image", "document", "data", "text"]
VisualItemKind = Literal["embedded_image", "scanned_page"]

MAX_IMAGE_BYTES = 10_000_000
MAX_DOCUMENT_BYTES = 20_000_000
MAX_TEXT_BYTES = 10_000_000
MAX_EXTRACTED_CHARS = 80_000
MAX_ZIP_ENTRIES = 3_000
MAX_ZIP_UNCOMPRESSED_BYTES = 80_000_000
MAX_SHEETS_PREVIEW = 6
MAX_ROWS_PER_SHEET = 60
MAX_COLS_PER_SHEET = 20
MAX_CSV_ROWS_PREVIEW = 80
SCANNED_PDF_MIN_CHARS = 10
SCANNED_PAGE_MIN_CHARS = 20

# Visual extraction thresholds (V2-23): no 4-image hard cap; filter tiny icons & watermarks.
MIN_EMBEDDED_IMAGE_SIDE = 64
MAX_VISUAL_RENDER_SIDE = 1600
MAX_DOCUMENT_VISUAL_ITEMS = 50
PDF_SCAN_RENDER_SCALE = 2.0
MAX_DECOMPRESSED_IMAGE_PIXELS = 40_000_000

_UNSAFE_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_REL_EMBED_ATTR = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed"
_REL_ID_ATTR = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"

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
class ExtractedVisualItem:
    index: int
    anchor: str
    kind: VisualItemKind
    mime_type: str
    extension: str
    data: bytes
    width: int
    height: int
    page: int | None = None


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
    embedded_images: tuple[ExtractedVisualItem, ...] = ()
    scanned_page_count: int = 0
    is_scanned_pdf: bool = False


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


def clip_extracted_text(text: str, limit: int = MAX_EXTRACTED_CHARS) -> tuple[str, bool]:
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


def _is_blank_pil_image(img: Image.Image) -> bool:
    """Detect solid white/uniform pages so blank PDF sheets do not trigger Vision calls."""
    gray = img.convert("L")
    extrema = gray.getextrema()
    low, high = extrema[0], extrema[1]
    if not isinstance(low, (int, float)) or not isinstance(high, (int, float)):
        return False
    return (float(high) - float(low)) < 8.0


def _normalize_pil_image(
    img: Image.Image,
    *,
    min_side: int = MIN_EMBEDDED_IMAGE_SIDE,
    max_side: int = MAX_VISUAL_RENDER_SIDE,
    reject_blank: bool = False,
) -> tuple[bytes, str, str, int, int] | None:
    try:
        img = ImageOps.exif_transpose(img)
    except Exception:  # noqa: BLE001, S110 -- tolerate malformed EXIF tags.
        pass
    width, height = img.size
    if width < min_side or height < min_side:
        return None
    if width * height > MAX_DECOMPRESSED_IMAGE_PIXELS:
        return None
    if reject_blank and _is_blank_pil_image(img):
        return None
    if max(width, height) > max_side:
        ratio = max_side / float(max(width, height))
        new_size = (max(1, round(width * ratio)), max(1, round(height * ratio)))
        img = img.resize(new_size, Image.Resampling.LANCZOS)  # pyright: ignore[reportUnknownMemberType]
        width, height = img.size
    if img.mode in {"RGBA", "LA"} or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        background = Image.new("RGB", rgba.size, (255, 255, 255))
        background.paste(rgba, mask=rgba.getchannel("A"))
        rgb = background
    elif img.mode != "RGB":
        rgb = img.convert("RGB")
    else:
        rgb = img
    out = io.BytesIO()
    rgb.save(out, format="JPEG", quality=86, optimize=True)
    return out.getvalue(), "image/jpeg", "jpg", width, height


def _normalize_visual_bytes(
    raw: bytes,
    *,
    min_side: int = MIN_EMBEDDED_IMAGE_SIDE,
    max_side: int = MAX_VISUAL_RENDER_SIDE,
    reject_blank: bool = False,
) -> tuple[bytes, str, str, int, int] | None:
    if not raw or len(raw) > MAX_DOCUMENT_BYTES:
        return None
    prev_max = Image.MAX_IMAGE_PIXELS
    Image.MAX_IMAGE_PIXELS = MAX_DECOMPRESSED_IMAGE_PIXELS
    try:
        with Image.open(io.BytesIO(raw)) as opened:
            opened.load()
            return _normalize_pil_image(
                opened,
                min_side=min_side,
                max_side=max_side,
                reject_blank=reject_blank,
            )
    except Exception:  # noqa: BLE001 -- skip unsupported vector/corrupt embedded objects.
        return None
    finally:
        Image.MAX_IMAGE_PIXELS = prev_max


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


def _extract_pdf_page_images(page: Any) -> list[bytes]:
    blobs: list[bytes] = []
    try:
        page_images = list(page.images)
    except Exception:  # noqa: BLE001 -- some PDF XObjects fail to decode cleanly in pypdf.
        return blobs
    for img_file in page_images:
        try:
            raw = getattr(img_file, "data", None)
            if isinstance(raw, (bytes, bytearray)) and raw:
                blobs.append(bytes(raw))
                continue
            pil_obj = getattr(img_file, "image", None)
            if isinstance(pil_obj, Image.Image):
                buf = io.BytesIO()
                pil_obj.save(buf, format="PNG")
                blobs.append(buf.getvalue())
        except Exception:  # noqa: BLE001, S112
            continue
    return blobs


def _render_pdf_page_pil(pdf_doc: Any, page_index: int) -> Image.Image | None:
    page = None
    bitmap = None
    try:
        page = pdf_doc[page_index]
        bitmap = page.render(scale=PDF_SCAN_RENDER_SCALE)
        pil_img = bitmap.to_pil()
        return pil_img.copy()
    except Exception:  # noqa: BLE001
        return None
    finally:
        if bitmap is not None:
            try:
                bitmap.close()
            except Exception:  # noqa: BLE001, S110
                pass
        if page is not None:
            try:
                page.close()
            except Exception:  # noqa: BLE001, S110
                pass


def _extract_pdf(
    data: bytes,
) -> tuple[str, bool, int, tuple[ExtractedVisualItem, ...], int, bool]:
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

    raw_texts: list[str] = []
    raw_page_images: list[list[tuple[str, bytes]]] = []
    hash_page_counts: Counter[str] = Counter()
    non_ws_total = 0

    for page in reader.pages:
        try:
            text = (page.extract_text() or "").strip()
        except Exception:  # noqa: BLE001 -- tolerate broken single page stream.
            text = ""
        raw_texts.append(text)
        non_ws_total += len(re.sub(r"\s+", "", text))

        page_blobs = _extract_pdf_page_images(page)
        hashed_blobs: list[tuple[str, bytes]] = []
        page_seen_hashes: set[str] = set()
        for blob in page_blobs:
            digest = hashlib.sha256(blob).hexdigest()
            hashed_blobs.append((digest, blob))
            if digest not in page_seen_hashes:
                page_seen_hashes.add(digest)
                hash_page_counts[digest] += 1
        raw_page_images.append(hashed_blobs)

    # Repeated image across >=3 pages (and at least half of a multi-page PDF) is a watermark/header/footer.
    watermark_hashes: set[str] = set()
    if page_count >= 3:
        for digest, count in hash_page_counts.items():
            if count >= 3 and count * 2 >= page_count:
                watermark_hashes.add(digest)

    need_render = any(len(re.sub(r"\s+", "", text)) < SCANNED_PAGE_MIN_CHARS for text in raw_texts)
    pdf_doc: Any = None
    if need_render:
        try:
            pdf_doc = pdfium.PdfDocument(data)
        except Exception:  # noqa: BLE001
            pdf_doc = None

    visuals: list[ExtractedVisualItem] = []
    seen_hashes: set[str] = set()
    skipped_cap = 0
    scanned_page_count = 0
    pages_blocks: list[str] = []

    try:
        for page_idx, text in enumerate(raw_texts):
            page_num = page_idx + 1
            non_ws_page = len(re.sub(r"\s+", "", text))
            is_page_scanned = non_ws_page < SCANNED_PAGE_MIN_CHARS

            if is_page_scanned:
                normalized: tuple[bytes, str, str, int, int] | None = None
                if pdf_doc is not None:
                    rendered = _render_pdf_page_pil(pdf_doc, page_idx)
                    if rendered is not None:
                        normalized = _normalize_pil_image(
                            rendered,
                            min_side=MIN_EMBEDDED_IMAGE_SIDE,
                            max_side=MAX_VISUAL_RENDER_SIDE,
                            reject_blank=True,
                        )
                if normalized is None:
                    # Fallback: try extracting the largest embedded image on that page.
                    for digest, blob in raw_page_images[page_idx]:
                        if digest in watermark_hashes:
                            continue
                        candidate = _normalize_visual_bytes(
                            blob,
                            min_side=MIN_EMBEDDED_IMAGE_SIDE,
                            max_side=MAX_VISUAL_RENDER_SIDE,
                            reject_blank=True,
                        )
                        if candidate is not None:
                            normalized = candidate
                            break
                if normalized is None:
                    if text:
                        pages_blocks.append(f"## 第 {page_num} 页\n{text}")
                    continue

                img_bytes, mime, ext, width, height = normalized
                digest = hashlib.sha256(img_bytes).hexdigest()
                if digest in seen_hashes:
                    continue
                seen_hashes.add(digest)
                scanned_page_count += 1
                if len(visuals) < MAX_DOCUMENT_VISUAL_ITEMS:
                    idx = len(visuals) + 1
                    anchor = f"[图片 #{idx}]"
                    visuals.append(
                        ExtractedVisualItem(
                            index=idx,
                            anchor=anchor,
                            kind="scanned_page",
                            mime_type=mime,
                            extension=ext,
                            data=img_bytes,
                            width=width,
                            height=height,
                            page=page_num,
                        )
                    )
                    block_parts = [f"## 第 {page_num} 页"]
                    if text:
                        block_parts.append(text)
                    block_parts.append(anchor)
                    pages_blocks.append("\n".join(block_parts))
                else:
                    skipped_cap += 1
                    if text:
                        pages_blocks.append(f"## 第 {page_num} 页\n{text}")
                continue

            # Text page: keep full text + extract all valid non-watermark embedded images.
            anchors_for_page: list[str] = []
            for digest, blob in raw_page_images[page_idx]:
                if digest in watermark_hashes or digest in seen_hashes:
                    continue
                normalized = _normalize_visual_bytes(
                    blob,
                    min_side=MIN_EMBEDDED_IMAGE_SIDE,
                    max_side=MAX_VISUAL_RENDER_SIDE,
                    reject_blank=True,
                )
                if normalized is None:
                    continue
                seen_hashes.add(digest)
                if len(visuals) < MAX_DOCUMENT_VISUAL_ITEMS:
                    idx = len(visuals) + 1
                    anchor = f"[图片 #{idx}]"
                    img_bytes, mime, ext, width, height = normalized
                    visuals.append(
                        ExtractedVisualItem(
                            index=idx,
                            anchor=anchor,
                            kind="embedded_image",
                            mime_type=mime,
                            extension=ext,
                            data=img_bytes,
                            width=width,
                            height=height,
                            page=page_num,
                        )
                    )
                    anchors_for_page.append(anchor)
                else:
                    skipped_cap += 1

            block = f"## 第 {page_num} 页\n{text}"
            if anchors_for_page:
                block += "\n\n" + "\n".join(anchors_for_page)
            pages_blocks.append(block)
    finally:
        if pdf_doc is not None:
            try:
                pdf_doc.close()
            except Exception:  # noqa: BLE001, S110
                pass

    if non_ws_total < SCANNED_PDF_MIN_CHARS and not visuals:
        raise ControlError(
            422,
            "attachment_empty_pdf",
            "该 PDF 未检测到可识别的文字或图像内容（可能为空白页），请检查原文件后重试。",
        )

    is_scanned_pdf = non_ws_total < SCANNED_PDF_MIN_CHARS and scanned_page_count > 0
    combined = "\n\n".join(pages_blocks)
    if skipped_cap > 0:
        combined += (
            f"\n\n（注：该文档另含 {skipped_cap} 张图片/扫描页超出单次临时附件上限 "
            f"{MAX_DOCUMENT_VISUAL_ITEMS} 张，未全部展开；超长图文资料建议导入企业知识库。）"
        )
    if visuals:
        # Defer hard text clipping until after Vision transcription replaces [图片 #N] anchors.
        return (
            combined.strip(),
            False,
            page_count,
            tuple(visuals),
            scanned_page_count,
            is_scanned_pdf,
        )

    clipped, truncated = clip_extracted_text(combined)
    return clipped, truncated, page_count, (), scanned_page_count, is_scanned_pdf


def _extract_xml_image_rids(element: Any) -> list[str]:
    rids: list[str] = []
    for node in element.iter():
        tag = str(getattr(node, "tag", ""))
        if tag.endswith("}blip") or tag == "blip":
            rid = node.get(_REL_EMBED_ATTR)
            if isinstance(rid, str) and rid:
                rids.append(rid)
        elif tag.endswith("}imagedata") or tag == "imagedata":
            rid = node.get(_REL_ID_ATTR)
            if isinstance(rid, str) and rid:
                rids.append(rid)
    return rids


def _extract_docx(data: bytes) -> tuple[str, bool, tuple[ExtractedVisualItem, ...]]:
    with _open_safe_ooxml(data, "word/document.xml"):
        pass
    try:
        doc = Document(io.BytesIO(data))
    except Exception:  # noqa: BLE001
        raise ControlError(
            422, "attachment_invalid_file", "Word 文档无法解析，可能已损坏。"
        ) from None

    blocks: list[str] = []
    visuals: list[ExtractedVisualItem] = []
    seen_hashes: set[str] = set()
    skipped_cap = 0
    rels = doc.part.rels

    def collect_anchors(xml_node: Any) -> list[str]:
        nonlocal skipped_cap
        anchors: list[str] = []
        for rid in _extract_xml_image_rids(xml_node):
            rel = rels.get(rid)
            if rel is None or rel.is_external:
                continue
            try:
                blob = rel.target_part.blob
            except Exception:  # noqa: BLE001, S112
                continue
            raw_bytes = bytes(blob)
            if not raw_bytes:
                continue
            digest = hashlib.sha256(raw_bytes).hexdigest()
            if digest in seen_hashes:
                continue
            normalized = _normalize_visual_bytes(
                raw_bytes,
                min_side=MIN_EMBEDDED_IMAGE_SIDE,
                max_side=MAX_VISUAL_RENDER_SIDE,
                reject_blank=False,
            )
            if normalized is None:
                continue
            seen_hashes.add(digest)
            if len(visuals) < MAX_DOCUMENT_VISUAL_ITEMS:
                idx = len(visuals) + 1
                anchor = f"[图片 #{idx}]"
                img_bytes, mime, ext, width, height = normalized
                visuals.append(
                    ExtractedVisualItem(
                        index=idx,
                        anchor=anchor,
                        kind="embedded_image",
                        mime_type=mime,
                        extension=ext,
                        data=img_bytes,
                        width=width,
                        height=height,
                    )
                )
                anchors.append(anchor)
            else:
                skipped_cap += 1
        return anchors

    element: Any = doc.element
    for child in list(element.body.iterchildren()):
        if isinstance(child, CT_P):
            para = Paragraph(child, doc)
            text = para.text.strip()
            anchors = collect_anchors(child)
            parts: list[str] = []
            if text:
                style_name = (para.style.name if para.style else "") or ""
                if style_name.startswith("Heading"):
                    parts.append(f"## {text}")
                else:
                    parts.append(text)
            if anchors:
                parts.extend(anchors)
            if parts:
                blocks.append("\n".join(parts))
        elif isinstance(child, CT_Tbl):
            table = Table(child, doc)
            rows_md: list[str] = []
            seen_tc_ids: set[int] = set()
            table_anchors: list[str] = []
            for row_idx, row in enumerate(table.rows):
                cells: list[str] = []
                for cell in row.cells:
                    cell_text = cell.text.replace("\n", " ").strip()
                    tc_id = id(cell._tc)  # pyright: ignore[reportPrivateUsage]
                    if tc_id not in seen_tc_ids:
                        seen_tc_ids.add(tc_id)
                        cell_anchors = collect_anchors(cell._tc)  # pyright: ignore[reportPrivateUsage]
                        if cell_anchors:
                            table_anchors.extend(cell_anchors)
                            joined = " ".join(cell_anchors)
                            cell_text = f"{cell_text} {joined}".strip()
                    cells.append(cell_text)
                if not any(cells):
                    continue
                rows_md.append("| " + " | ".join(cells) + " |")
                if row_idx == 0:
                    rows_md.append("| " + " | ".join("---" for _ in cells) + " |")
            if rows_md:
                blocks.append("\n".join(rows_md))
            elif table_anchors:
                blocks.append("\n".join(table_anchors))

    combined = "\n\n".join(blocks)
    if skipped_cap > 0:
        combined += (
            f"\n\n（注：该文档另含 {skipped_cap} 张内嵌图片超出单次临时附件上限 "
            f"{MAX_DOCUMENT_VISUAL_ITEMS} 张，未全部展开；超长图文资料建议导入企业知识库。）"
        )
    if visuals:
        return combined.strip(), False, tuple(visuals)
    clipped, truncated = clip_extracted_text(combined)
    return clipped, truncated, ()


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

    clipped, was_clipped = clip_extracted_text("\n\n".join(sections))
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
    clipped, truncated = clip_extracted_text("\n\n".join(sections))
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
    clipped, was_clipped = clip_extracted_text("\n".join(lines))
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
        text, truncated, page_count, visuals, scanned_pages, is_scanned_pdf = _extract_pdf(data)
        return ParsedAttachment(
            filename=filename,
            extension=extension,
            mime_type=mime_type,
            kind="document",
            extracted_text=text,
            extracted_chars=len(text),
            truncated=truncated,
            page_count=page_count,
            embedded_images=visuals,
            scanned_page_count=scanned_pages,
            is_scanned_pdf=is_scanned_pdf,
        )

    if extension == "docx":
        text, truncated, visuals = _extract_docx(data)
        return ParsedAttachment(
            filename=filename,
            extension=extension,
            mime_type=mime_type,
            kind="document",
            extracted_text=text,
            extracted_chars=len(text),
            truncated=truncated,
            embedded_images=visuals,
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
    text, truncated = clip_extracted_text(raw_text)
    return ParsedAttachment(
        filename=filename,
        extension=extension,
        mime_type=mime_type,
        kind=kind,
        extracted_text=text,
        extracted_chars=len(text),
        truncated=truncated,
    )
