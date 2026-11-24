"""Shared image normalization, text decoding, Markdown table and safe OOXML utilities."""

from __future__ import annotations

import io
import stat
import struct
import zipfile
from collections.abc import Sequence
from pathlib import PurePosixPath
from typing import Literal
from xml.etree import ElementTree

from PIL import Image, ImageOps

from eap_api.document_parsing.errors import DocumentParseError

MAX_IMAGE_BYTES = 10_000_000
MAX_DOCUMENT_BYTES = 20_000_000
MAX_TEXT_BYTES = 10_000_000
MAX_ZIP_ENTRIES = 3_000
MAX_ZIP_UNCOMPRESSED_BYTES = 80_000_000
MIN_EMBEDDED_IMAGE_SIDE = 64
MAX_VISUAL_RENDER_SIDE = 1600
MAX_DECOMPRESSED_IMAGE_PIXELS = 40_000_000


def markdown_table(rows: Sequence[Sequence[str]]) -> str:
    """Format a 2D cell grid as a GitHub-Flavored Markdown table."""
    if not rows:
        return ""
    width = max(len(row) for row in rows)
    if width == 0:
        return ""
    padded = [
        [
            " ".join(str(row[i] if i < len(row) else "").split()).replace("|", "\\|")
            for i in range(width)
        ]
        for row in rows
    ]
    header = "| " + " | ".join(padded[0]) + " |"
    divider = "| " + " | ".join("---" for _ in range(width)) + " |"
    body = ["| " + " | ".join(row) + " |" for row in padded[1:]]
    return "\n".join([header, divider, *body])


def decode_text_bytes(data: bytes) -> str:
    """Decode UTF-8 / GB18030 text while rejecting binary null bytes."""
    if b"\x00" in data:
        raise DocumentParseError(
            "attachment_invalid_file", "文本文件包含异常二进制空字节，无法读取。"
        )
    for encoding in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise DocumentParseError(
        "attachment_invalid_file", "无法识别该文本文件的字符编码（支持 UTF-8 / GBK）。"
    )


def parse_image_dimensions(extension: str, data: bytes) -> tuple[int | None, int | None]:
    """Validate raster image headers and extract pixel dimensions."""
    if extension == "png":
        if len(data) < 24 or not data.startswith(b"\x89PNG\r\n\x1a\n"):
            raise DocumentParseError("attachment_invalid_file", "PNG 图片格式无效或已损坏。")
        w, h = struct.unpack(">II", data[16:24])
        return w, h
    if extension in {"jpg", "jpeg"}:
        if len(data) < 4 or not data.startswith(b"\xff\xd8"):
            raise DocumentParseError("attachment_invalid_file", "JPEG 图片格式无效或已损坏。")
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
            raise DocumentParseError("attachment_invalid_file", "GIF 图片格式无效或已损坏。")
        w, h = struct.unpack("<HH", data[6:10])
        return w, h
    if extension == "webp":
        if len(data) < 30 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
            raise DocumentParseError("attachment_invalid_file", "WebP 图片格式无效或已损坏。")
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


def is_blank_pil_image(img: Image.Image) -> bool:
    """Detect solid white/uniform pages so blank sheets do not trigger Vision calls."""
    gray = img.convert("L")
    extrema = gray.getextrema()
    low, high = extrema[0], extrema[1]
    if not isinstance(low, (int, float)) or not isinstance(high, (int, float)):
        return False
    return (float(high) - float(low)) < 8.0


def normalize_pil_image(
    img: Image.Image,
    *,
    min_side: int = MIN_EMBEDDED_IMAGE_SIDE,
    max_side: int = MAX_VISUAL_RENDER_SIDE,
    reject_blank: bool = False,
    output_format: Literal["JPEG", "PNG"] = "JPEG",
) -> tuple[bytes, str, str, int, int] | None:
    """Apply EXIF orientation, size/blank filters, RGB flattening and re-encoding."""
    try:
        img = ImageOps.exif_transpose(img)
    except Exception:  # noqa: BLE001, S110 -- tolerate malformed EXIF tags.
        pass
    width, height = img.size
    if width < min_side or height < min_side:
        return None
    if width * height > MAX_DECOMPRESSED_IMAGE_PIXELS:
        return None
    if reject_blank and is_blank_pil_image(img):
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
    if output_format == "PNG":
        rgb.save(out, format="PNG", optimize=True)
        return out.getvalue(), "image/png", "png", width, height
    rgb.save(out, format="JPEG", quality=86, optimize=True)
    return out.getvalue(), "image/jpeg", "jpg", width, height


def normalize_visual_bytes(
    raw: bytes,
    *,
    min_side: int = MIN_EMBEDDED_IMAGE_SIDE,
    max_side: int = MAX_VISUAL_RENDER_SIDE,
    reject_blank: bool = False,
    output_format: Literal["JPEG", "PNG"] = "JPEG",
) -> tuple[bytes, str, str, int, int] | None:
    """Decode and normalize arbitrary embedded image bytes with decompression-bomb protection."""
    if not raw or len(raw) > MAX_DOCUMENT_BYTES:
        return None
    prev_max = Image.MAX_IMAGE_PIXELS
    Image.MAX_IMAGE_PIXELS = MAX_DECOMPRESSED_IMAGE_PIXELS
    try:
        with Image.open(io.BytesIO(raw)) as opened:
            opened.load()
            return normalize_pil_image(
                opened,
                min_side=min_side,
                max_side=max_side,
                reject_blank=reject_blank,
                output_format=output_format,
            )
    except Exception:  # noqa: BLE001 -- skip unsupported vector/corrupt embedded objects.
        return None
    finally:
        Image.MAX_IMAGE_PIXELS = prev_max


def open_safe_ooxml(
    data: bytes,
    expected_member: str,
    *,
    max_entries: int = MAX_ZIP_ENTRIES,
    max_uncompressed_bytes: int = MAX_ZIP_UNCOMPRESSED_BYTES,
) -> zipfile.ZipFile:
    """Open an OOXML zip container after validating zip-bomb, duplicate and traversal safety."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise DocumentParseError(
            "attachment_invalid_file", "Office 文件已损坏或不是有效的 OOXML 格式。"
        ) from None
    entries = archive.infolist()
    names = [item.filename for item in entries]
    if (
        not 1 <= len(entries) <= max_entries
        or len(set(names)) != len(names)
        or sum(item.file_size for item in entries) > max_uncompressed_bytes
        or expected_member not in names
    ):
        archive.close()
        raise DocumentParseError(
            "attachment_invalid_file", "Office 文件结构异常或体积超出安全上限。"
        )
    for item in entries:
        path = PurePosixPath(item.filename)
        if path.is_absolute() or ".." in path.parts or stat.S_ISLNK(item.external_attr >> 16):
            archive.close()
            raise DocumentParseError("attachment_invalid_file", "Office 文件包含不安全的路径项。")
    return archive


def safe_xml_root(raw: bytes) -> ElementTree.Element:
    """Parse XML bytes after rejecting DOCTYPE/ENTITY declarations (XXE protection)."""
    upper = raw[:2048].upper()
    if b"<!DOCTYPE" in upper or b"<!ENTITY" in upper:
        raise DocumentParseError("attachment_invalid_file", "文档 XML 包含不受支持的实体声明。")
    return ElementTree.fromstring(raw)
