"""Unit tests for temporary chat attachments parser, visual extraction, 2-layer vision lookup, and runtime."""

from __future__ import annotations

import asyncio
import io
import struct
import zipfile
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from docx import Document
from docx.shared import Inches
from PIL import Image, ImageDraw
from pydantic import SecretStr
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject, NumberObject

from eap_api.attachment_parser import ExtractedVisualItem, parse_attachment
from eap_api.attachment_service import AttachmentService, AttachmentStorage, VisualManifestItem
from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.control_models import ModelConfig
from eap_api.identity import Principal
from eap_api.model_config import ModelSettings
from eap_api.secret_vault import seal
from eap_api.store import Identity

TEST_RESOURCE_KEY = Fernet.generate_key().decode("ascii")


def _make_settings(artifact_dir: Path | None = None) -> Settings:
    return Settings(
        environment="test",
        resource_key=SecretStr(TEST_RESOURCE_KEY),
        artifact_storage_dir=str(artifact_dir) if artifact_dir else "./data/artifacts",
    )


def _make_principal() -> Principal:
    return Principal(
        identity=Identity("tenant-test", "user-test"),
        username="tester",
        display_name="Tester",
        role_ids=frozenset(),
    )


def _make_png(width: int = 32, height: int = 24) -> bytes:
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n" + struct.pack(">I", len(ihdr)) + b"IHDR" + ihdr + b"\x00\x00\x00\x00"
    )


def _make_gif(width: int = 16, height: int = 12) -> bytes:
    return b"GIF89a" + struct.pack("<HH", width, height) + b"\x00\x00\x00;"


def _make_pil_png_bytes(
    width: int, height: int, color: tuple[int, int, int], *, marker: int = 0
) -> bytes:
    img = Image.new("RGB", (width, height), color)
    draw = ImageDraw.Draw(img)
    # Draw distinct non-uniform pattern so images are non-blank and hash-distinct.
    draw.rectangle([4, 4, max(8, width - 5), max(8, height - 5)], outline=(20, 20, 20), width=3)
    draw.line(
        [(6, 6 + (marker * 7) % max(10, height - 12)), (max(10, width - 6), max(10, height - 6))],
        fill=(255, 255, 255),
        width=4,
    )
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_text_pdf(text: str) -> bytes:
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("latin-1")
    objs = [
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
        b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
        (
            b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\n"
        ),
        b"4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
        (
            f"5 0 obj << /Length {len(stream)} >> stream\n".encode("ascii")
            + stream
            + b"\nendstream endobj\n"
        ),
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets: list[int] = [0]
    for obj in objs:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode("ascii"))
    for offset in offsets[1:]:
        out.extend(f"{offset:010d} 00000 n \n".encode("ascii"))
    out.extend(
        f"trailer << /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "ascii"
        )
    )
    return bytes(out)


def _make_blank_pdf(*, encrypt: bool = False) -> bytes:
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    if encrypt:
        writer.encrypt("secret")
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def _make_scanned_pdf(pages: int = 2) -> bytes:
    images: list[Image.Image] = []
    for idx in range(pages):
        img = Image.new("RGB", (420, 320), (255, 255, 255))
        draw = ImageDraw.Draw(img)
        draw.rectangle([20, 20, 400, 300], outline=(15, 23, 42), width=4)
        draw.rectangle([45, 50 + idx * 30, 260, 120 + idx * 30], fill=(37 + idx * 40, 99, 235))
        draw.text((55, 200), f"Scanned Page {idx + 1}", fill=(0, 0, 0))
        images.append(img)
    buf = io.BytesIO()
    images[0].save(buf, format="PDF", save_all=True, append_images=images[1:])
    return buf.getvalue()


def _make_pdf_xobject(color: tuple[int, int, int], size: tuple[int, int]) -> DecodedStreamObject:
    im = Image.new("RGB", size, color)
    draw = ImageDraw.Draw(im)
    draw.rectangle([8, 8, size[0] - 8, size[1] - 8], outline=(10, 10, 10), width=4)
    draw.line([(12, 12), (size[0] - 12, size[1] - 12)], fill=(255, 255, 255), width=3)
    stream = DecodedStreamObject()
    stream.set_data(im.tobytes())
    stream[NameObject("/Type")] = NameObject("/XObject")
    stream[NameObject("/Subtype")] = NameObject("/Image")
    stream[NameObject("/Width")] = NumberObject(size[0])
    stream[NameObject("/Height")] = NumberObject(size[1])
    stream[NameObject("/ColorSpace")] = NameObject("/DeviceRGB")
    stream[NameObject("/BitsPerComponent")] = NumberObject(8)
    return stream


def _make_multipage_pdf_with_watermark_and_charts() -> bytes:
    writer = PdfWriter()
    watermark_ref = writer._add_object(_make_pdf_xobject((230, 230, 230), (140, 100)))  # pyright: ignore[reportPrivateUsage]
    chart1_ref = writer._add_object(_make_pdf_xobject((30, 120, 210), (180, 120)))  # pyright: ignore[reportPrivateUsage]
    chart2_ref = writer._add_object(_make_pdf_xobject((220, 70, 50), (180, 120)))  # pyright: ignore[reportPrivateUsage]
    font_obj = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    font_ref = writer._add_object(font_obj)  # pyright: ignore[reportPrivateUsage]

    for page_idx in range(3):
        page = writer.add_blank_page(width=612, height=792)
        xobjs = DictionaryObject({NameObject("/ImWm"): watermark_ref})
        content = (
            f"BT /F1 12 Tf 72 720 Td (Page {page_idx + 1} quarterly operations summary text) Tj ET\n"
            "q 140 0 0 100 50 560 cm /ImWm Do Q\n"
        )
        if page_idx == 0:
            xobjs[NameObject("/ImChart1")] = chart1_ref
            content += "q 180 0 0 120 50 320 cm /ImChart1 Do Q\n"
        elif page_idx == 2:
            xobjs[NameObject("/ImChart2")] = chart2_ref
            content += "q 180 0 0 120 50 320 cm /ImChart2 Do Q\n"

        page[NameObject("/Resources")] = DictionaryObject(
            {
                NameObject("/Font"): DictionaryObject({NameObject("/F1"): font_ref}),
                NameObject("/XObject"): xobjs,
            }
        )
        cstream = DecodedStreamObject()
        cstream.set_data(content.encode("ascii"))
        page[NameObject("/Contents")] = writer._add_object(cstream)  # pyright: ignore[reportPrivateUsage]

    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def _make_docx() -> bytes:
    doc = Document()
    doc.add_heading("季度复盘", level=1)
    doc.add_paragraph("本季度研发交付达成率 98%。")
    table = doc.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "区域"
    table.cell(0, 1).text = "营收"
    table.cell(1, 0).text = "华东"
    table.cell(1, 1).text = "420万"
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def _make_docx_with_six_valid_images_plus_icon_and_duplicate() -> bytes:
    doc = Document()
    doc.add_heading("图文年度报告", level=1)

    img_blobs = [
        _make_pil_png_bytes(160, 110, (220, 60, 60), marker=1),
        _make_pil_png_bytes(150, 100, (60, 180, 90), marker=2),
        _make_pil_png_bytes(140, 120, (50, 110, 220), marker=3),
        _make_pil_png_bytes(170, 95, (230, 160, 40), marker=4),
        _make_pil_png_bytes(130, 130, (150, 60, 200), marker=5),
        _make_pil_png_bytes(180, 100, (40, 180, 190), marker=6),
    ]
    tiny_icon = _make_pil_png_bytes(32, 32, (200, 200, 200), marker=9)

    p1 = doc.add_paragraph("第一段说明：")
    p1.add_run().add_picture(io.BytesIO(img_blobs[0]), width=Inches(1.5))

    p_icon = doc.add_paragraph("小图标段落：")
    p_icon.add_run().add_picture(io.BytesIO(tiny_icon), width=Inches(0.3))

    p2 = doc.add_paragraph("第二段说明：")
    p2.add_run().add_picture(io.BytesIO(img_blobs[1]), width=Inches(1.5))

    table = doc.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "项目"
    table.cell(0, 1).text = "图示"
    table.cell(1, 0).text = "表格图A"
    table.cell(1, 0).paragraphs[0].add_run().add_picture(
        io.BytesIO(img_blobs[2]), width=Inches(1.2)
    )
    table.cell(1, 1).text = "表格图B"
    table.cell(1, 1).paragraphs[0].add_run().add_picture(
        io.BytesIO(img_blobs[3]), width=Inches(1.2)
    )

    p_dup = doc.add_paragraph("重复引用首图：")
    p_dup.add_run().add_picture(io.BytesIO(img_blobs[0]), width=Inches(1.5))

    p5 = doc.add_paragraph("第五张核心图：")
    p5.add_run().add_picture(io.BytesIO(img_blobs[4]), width=Inches(1.5))

    p6 = doc.add_paragraph("第六张核心图：")
    p6.add_run().add_picture(io.BytesIO(img_blobs[5]), width=Inches(1.5))

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def _make_xlsx() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("[Content_Types].xml", "<Types/>")
        zf.writestr(
            "xl/workbook.xml",
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            '<sheets><sheet name="销售明细" sheetId="1" r:id="rId1"/></sheets></workbook>',
        )
        zf.writestr(
            "xl/_rels/workbook.xml.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        )
        zf.writestr(
            "xl/sharedStrings.xml",
            '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            "<si><t>部门</t></si><si><t>营收</t></si><si><t>华南</t></si></sst>",
        )
        zf.writestr(
            "xl/worksheets/sheet1.xml",
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            "<sheetData>"
            '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
            '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>360</v></c></row>'
            "</sheetData></worksheet>",
        )
    return buf.getvalue()


def _make_pptx() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("[Content_Types].xml", "<Types/>")
        zf.writestr("ppt/presentation.xml", "<presentation/>")
        zf.writestr(
            "ppt/slides/slide1.xml",
            '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
            "<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>经营汇报封面</a:t></a:r></a:p>"
            "</p:txBody></p:sp></p:spTree></p:cSld></p:sld>",
        )
        zf.writestr(
            "ppt/notesSlides/notesSlide1.xml",
            '<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
            "<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>开场强调利润增长</a:t></a:r></a:p>"
            "</p:txBody></p:sp></p:spTree></p:cSld></p:notes>",
        )
    return buf.getvalue()


class _FakeCursor:
    def __init__(self, rows: list[dict[str, Any]], rowcount: int = 0) -> None:
        self._rows = rows
        self.rowcount = rowcount

    async def fetchone(self) -> dict[str, Any] | None:
        return dict(self._rows[0]) if self._rows else None

    async def fetchall(self) -> list[dict[str, Any]]:
        return [dict(item) for item in self._rows]


class _FakeAttachmentDB:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.models: dict[str, dict[str, Any]] = {}
        self.defaults: dict[str, str | None] = {
            "llm_model_id": None,
            "vision_model_id": None,
            "embedding_model_id": None,
            "rerank_model_id": None,
        }
        self.attachments: dict[str, dict[str, Any]] = {}

    def seed_model(
        self, model_id: str, name: str, *, vision: bool, enabled: bool = True
    ) -> ModelSettings:
        cfg = ModelConfig(
            provider="openai-compatible",
            base_url="https://api.openai.com/v1",  # type: ignore[arg-type]
            model_name=name,
            purpose="inference",
            vision=vision,
            thinking=False,
        )
        secret = SecretStr("sk-offline-vision-test")
        encrypted_key = seal(self.settings, secret)
        self.models[model_id] = {
            "id": model_id,
            "display_name": name,
            "enabled": enabled,
            "current_version": 1,
            "version": 1,
            "config": cfg.model_dump(mode="json"),
            "encrypted_key": encrypted_key,
        }
        return cfg.runtime_settings(secret, self.settings)

    async def execute(self, query: str, params: tuple[Any, ...] = ()) -> _FakeCursor:
        norm = " ".join(query.split())

        if norm.startswith("SELECT pg_advisory_xact_lock"):
            return _FakeCursor([])

        if norm.startswith("SELECT llm_model_id, vision_model_id"):
            return _FakeCursor([self.defaults])

        if norm.startswith("SELECT m.id, m.enabled, v.config FROM control_models"):
            ids = set(params[0] or [])
            rows = [
                {"id": m["id"], "enabled": m["enabled"], "config": m["config"]}
                for m in self.models.values()
                if m["id"] in ids
            ]
            return _FakeCursor(rows)

        if norm.startswith("SELECT m.*,v.config,v.encrypted_key,v.version FROM control_models"):
            model_id = str(params[0])
            row = self.models.get(model_id)
            return _FakeCursor([row] if row else [])

        if norm.startswith("SELECT COALESCE(sum(bytes), 0) AS bytes FROM chat_attachments"):
            tenant_id, user_id = params
            total = sum(
                int(row["bytes"])
                for row in self.attachments.values()
                if row["tenant_id"] == tenant_id and row["user_id"] == user_id
            )
            return _FakeCursor([{"bytes": total}])

        if norm.startswith("INSERT INTO chat_attachments("):
            (
                att_id,
                tenant_id,
                user_id,
                session_id,
                filename,
                extension,
                mime_type,
                size_bytes,
                sha256,
                kind,
                extracted_text,
                extracted_chars,
                truncated,
                page_count,
                width,
                height,
                embedded_image_count,
                scanned_page_count,
                is_scanned_pdf,
                vision_status,
                _ttl_hours,
            ) = params
            row = {
                "id": att_id,
                "tenant_id": tenant_id,
                "user_id": user_id,
                "session_id": session_id,
                "message_id": None,
                "run_id": None,
                "filename": filename,
                "extension": extension,
                "mime_type": mime_type,
                "bytes": size_bytes,
                "sha256": sha256,
                "kind": kind,
                "extracted_text": extracted_text,
                "extracted_chars": extracted_chars,
                "truncated": truncated,
                "page_count": page_count,
                "width": width,
                "height": height,
                "embedded_image_count": embedded_image_count,
                "scanned_page_count": scanned_page_count,
                "is_scanned_pdf": is_scanned_pdf,
                "vision_status": vision_status,
                "vision_model_name": None,
                "expires_at": "future",
            }
            self.attachments[att_id] = row
            return _FakeCursor([row], rowcount=1)

        if "FROM chat_attachments WHERE id=ANY(%s) AND tenant_id=%s AND user_id=%s" in norm:
            ids, tenant_id, user_id = params
            id_set = set(ids or [])
            rows = [
                row
                for row in self.attachments.values()
                if row["id"] in id_set
                and row["tenant_id"] == tenant_id
                and row["user_id"] == user_id
            ]
            return _FakeCursor(rows)

        if (
            "FROM chat_attachments WHERE id=ANY(%s) AND session_id=%s AND tenant_id=%s AND user_id=%s"
            in norm
        ):
            ids, session_id, tenant_id, user_id = params
            id_set = set(ids or [])
            rows = [
                row
                for row in self.attachments.values()
                if row["id"] in id_set
                and row["session_id"] == session_id
                and row["tenant_id"] == tenant_id
                and row["user_id"] == user_id
            ]
            return _FakeCursor(rows)

        if (
            norm.startswith("SELECT extracted_text, truncated, vision_status, is_scanned_pdf")
            and "FROM chat_attachments WHERE id=%s" in norm
        ):
            att_id = str(params[0])
            row = self.attachments.get(att_id)
            return _FakeCursor([row] if row else [])

        if norm.startswith(
            "UPDATE chat_attachments SET extracted_text=%s, extracted_chars=%s, truncated=%s, "
            "vision_status=%s, vision_model_name=%s WHERE id=%s"
        ):
            extracted_text, extracted_chars, truncated, vision_status, model_name, att_id = params
            row = self.attachments[str(att_id)]
            row["extracted_text"] = extracted_text
            row["extracted_chars"] = extracted_chars
            row["truncated"] = truncated
            row["vision_status"] = vision_status
            row["vision_model_name"] = model_name
            return _FakeCursor([], rowcount=1)

        if norm.startswith(
            "UPDATE chat_attachments SET extracted_text=%s, extracted_chars=%s, truncated=%s, "
            "vision_status='skipped' WHERE id=%s"
        ):
            extracted_text, extracted_chars, truncated, att_id = params
            row = self.attachments[str(att_id)]
            row["extracted_text"] = extracted_text
            row["extracted_chars"] = extracted_chars
            row["truncated"] = truncated
            row["vision_status"] = "skipped"
            return _FakeCursor([], rowcount=1)

        raise AssertionError(f"Unexpected SQL: {norm}")

    @asynccontextmanager
    async def transaction(self) -> AsyncGenerator[_FakeAttachmentDB, None]:
        yield self


class _FakePool:
    def __init__(self, db: _FakeAttachmentDB) -> None:
        self.db = db

    @asynccontextmanager
    async def connection(self) -> AsyncGenerator[_FakeAttachmentDB, None]:
        yield self.db


class _FakeStore:
    def __init__(self, db: _FakeAttachmentDB) -> None:
        self.pool = _FakePool(db)


def test_parse_images_and_rejects_bad_magic() -> None:
    png = parse_attachment("screenshot.png", _make_png(1280, 720))
    assert png.kind == "image"
    assert png.mime_type == "image/png"
    assert (png.width, png.height) == (1280, 720)

    gif = parse_attachment("anim.gif", _make_gif(64, 48))
    assert gif.kind == "image"
    assert (gif.width, gif.height) == (64, 48)

    with pytest.raises(ControlError) as exc:
        parse_attachment("fake.png", b"not-a-png-header")
    assert exc.value.code == "attachment_invalid_file"

    with pytest.raises(ControlError) as exc2:
        parse_attachment("payload.svg", b"<svg onload=alert(1)/>")
    assert exc2.value.code == "attachment_unsupported_type"


def test_parse_pdf_text_scanned_and_encrypted() -> None:
    parsed = parse_attachment("manual.pdf", _make_text_pdf("Quarterly Revenue Summary 2026"))
    assert parsed.kind == "document"
    assert parsed.page_count == 1
    assert parsed.is_scanned_pdf is False
    assert parsed.embedded_images == ()
    assert "Quarterly Revenue Summary 2026" in parsed.extracted_text

    with pytest.raises(ControlError) as empty_pdf:
        parse_attachment("blank.pdf", _make_blank_pdf())
    assert empty_pdf.value.code == "attachment_empty_pdf"

    with pytest.raises(ControlError) as encrypted:
        parse_attachment("locked.pdf", _make_blank_pdf(encrypt=True))
    assert encrypted.value.code == "attachment_encrypted_pdf"


def test_parse_docx_extracts_all_embedded_images_without_four_cap() -> None:
    raw_docx = _make_docx_with_six_valid_images_plus_icon_and_duplicate()
    parsed = parse_attachment("annual_report.docx", raw_docx)

    assert parsed.kind == "document"
    assert len(parsed.embedded_images) == 6
    assert [item.index for item in parsed.embedded_images] == [1, 2, 3, 4, 5, 6]
    assert [item.anchor for item in parsed.embedded_images] == [
        f"[图片 #{idx}]" for idx in range(1, 7)
    ]
    assert all(item.kind == "embedded_image" for item in parsed.embedded_images)
    assert all(item.width >= 64 and item.height >= 64 for item in parsed.embedded_images)

    positions = [parsed.extracted_text.index(f"[图片 #{idx}]") for idx in range(1, 7)]
    assert positions == sorted(positions)
    assert parsed.extracted_text.index("表格图A") < positions[2] < positions[3]
    assert parsed.extracted_text.index("第五张核心图") < positions[4] < positions[5]


def test_parse_scanned_pdf_renders_pages_via_pdfium() -> None:
    parsed = parse_attachment("scanned_contract.pdf", _make_scanned_pdf(pages=2))

    assert parsed.kind == "document"
    assert parsed.page_count == 2
    assert parsed.is_scanned_pdf is True
    assert parsed.scanned_page_count == 2
    assert len(parsed.embedded_images) == 2
    assert all(item.kind == "scanned_page" for item in parsed.embedded_images)
    assert [item.page for item in parsed.embedded_images] == [1, 2]
    assert "## 第 1 页" in parsed.extracted_text
    assert "[图片 #1]" in parsed.extracted_text
    assert "## 第 2 页" in parsed.extracted_text
    assert "[图片 #2]" in parsed.extracted_text
    assert parsed.extracted_text.index("## 第 1 页") < parsed.extracted_text.index("[图片 #1]")
    assert parsed.extracted_text.index("[图片 #1]") < parsed.extracted_text.index("## 第 2 页")
    assert parsed.extracted_text.index("## 第 2 页") < parsed.extracted_text.index("[图片 #2]")


def test_parse_pdf_filters_repeated_watermark_and_keeps_valid_embedded_images() -> None:
    parsed = parse_attachment("ops_report.pdf", _make_multipage_pdf_with_watermark_and_charts())

    assert parsed.kind == "document"
    assert parsed.page_count == 3
    assert parsed.is_scanned_pdf is False
    assert parsed.scanned_page_count == 0
    assert len(parsed.embedded_images) == 2
    assert all(item.kind == "embedded_image" for item in parsed.embedded_images)
    assert [item.page for item in parsed.embedded_images] == [1, 3]
    assert "[图片 #1]" in parsed.extracted_text
    assert "[图片 #2]" in parsed.extracted_text
    assert parsed.extracted_text.index("## 第 1 页") < parsed.extracted_text.index("[图片 #1]")
    assert parsed.extracted_text.index("[图片 #1]") < parsed.extracted_text.index("## 第 2 页")
    assert parsed.extracted_text.index("## 第 3 页") < parsed.extracted_text.index("[图片 #2]")


def test_parse_office_csv_and_text_formats() -> None:
    docx_res = parse_attachment("季度复盘.docx", _make_docx())
    assert docx_res.kind == "document"
    assert "## 季度复盘" in docx_res.extracted_text
    assert "| 华东 | 420万 |" in docx_res.extracted_text

    xlsx_res = parse_attachment("sales.xlsx", _make_xlsx())
    assert xlsx_res.kind == "data"
    assert "工作表：销售明细" in xlsx_res.extracted_text
    assert "| 华南 | 360 |" in xlsx_res.extracted_text

    pptx_res = parse_attachment("deck.pptx", _make_pptx())
    assert pptx_res.kind == "document"
    assert pptx_res.page_count == 1
    assert "经营汇报封面" in pptx_res.extracted_text
    assert "开场强调利润增长" in pptx_res.extracted_text

    csv_gbk = "部门,人数\n研发,42\n".encode("gb18030")
    csv_res = parse_attachment("team.csv", csv_gbk)
    assert csv_res.kind == "data"
    assert "| 研发 | 42 |" in csv_res.extracted_text

    md_res = parse_attachment("notes.md", "# 标题\n正文内容".encode())
    assert md_res.kind == "text"
    assert "正文内容" in md_res.extracted_text


def test_parse_rejects_xxe_and_traversal() -> None:
    bad_xlsx = io.BytesIO()
    with zipfile.ZipFile(bad_xlsx, "w") as zf:
        zf.writestr("xl/workbook.xml", '<!DOCTYPE foo [<!ENTITY xxe "bad">]><workbook/>')
    with pytest.raises(ControlError) as exc:
        parse_attachment("evil.xlsx", bad_xlsx.getvalue())
    assert exc.value.code == "attachment_invalid_file"

    clean = parse_attachment("../../secret/notes.txt", b"safe text")
    assert clean.filename == "notes.txt"


def test_attachment_storage_isolation_and_visual_manifest(tmp_path: Path) -> None:
    async def check() -> None:
        storage = AttachmentStorage(str(tmp_path))
        att_id = "11111111-1111-4111-8111-111111111111"
        visuals = (
            ExtractedVisualItem(
                index=1,
                anchor="[图片 #1]",
                kind="embedded_image",
                mime_type="image/jpeg",
                extension="jpg",
                data=b"\xff\xd8\xff\xe0visual-1",
                width=160,
                height=120,
                page=1,
            ),
            ExtractedVisualItem(
                index=2,
                anchor="[图片 #2]",
                kind="scanned_page",
                mime_type="image/jpeg",
                extension="jpg",
                data=b"\xff\xd8\xff\xe0visual-2",
                width=200,
                height=150,
                page=2,
            ),
        )
        await storage.write(att_id, "docx", b"docx-bytes", visuals=visuals)
        saved = storage.file(att_id, "docx")
        assert saved.read_bytes() == b"docx-bytes"

        manifest = storage.read_visual_manifest(att_id)
        assert len(manifest) == 2
        assert manifest[0]["filename"] == "img_001.jpg"
        assert manifest[1]["kind"] == "scanned_page"
        assert storage.read_visual_bytes(att_id, "img_001.jpg") == b"\xff\xd8\xff\xe0visual-1"
        assert storage.read_visual_bytes(att_id, "img_002.jpg") == b"\xff\xd8\xff\xe0visual-2"

        with pytest.raises(ValueError):
            storage.file("../escape", "docx")
        with pytest.raises(ValueError):
            storage.read_visual_bytes(att_id, "../secret.jpg")

        await storage.remove(att_id)
        assert not (storage.directory(att_id)).exists()
        assert storage.read_visual_manifest(att_id) == []
        with pytest.raises(FileNotFoundError):
            storage.read_visual_bytes(att_id, "img_001.jpg")
        with pytest.raises(ControlError) as missing:
            storage.file(att_id, "docx")
        assert missing.value.code == "attachment_not_found"

    asyncio.run(check())


def test_resolve_vision_model_strict_two_layers(tmp_path: Path) -> None:
    async def check() -> None:
        settings = _make_settings(tmp_path)
        db = _FakeAttachmentDB(settings)
        store = _FakeStore(db)
        service = AttachmentService(store, settings)  # type: ignore[arg-type]

        default_vision_id = str(uuid4())
        unrelated_vision_id = str(uuid4())
        default_vision = db.seed_model(default_vision_id, "qwen-vl-default", vision=True)
        db.seed_model(unrelated_vision_id, "gpt-4o-unrelated", vision=True)

        text_only_current = ModelSettings(
            base_url="https://api.openai.com/v1",  # type: ignore[arg-type]
            name="deepseek-chat",
            api_key="sk-text",  # type: ignore[arg-type]
            vision=False,
        )
        vision_current = ModelSettings(
            base_url="https://api.openai.com/v1",  # type: ignore[arg-type]
            name="gpt-4o-session",
            api_key="sk-vision",  # type: ignore[arg-type]
            vision=True,
        )

        # Layer 1 configured -> always wins even when current session model is text-only.
        db.defaults["vision_model_id"] = default_vision_id
        resolved_1 = await service.resolve_vision_model(db, text_only_current)  # type: ignore[arg-type]
        assert resolved_1 is not None
        assert resolved_1.name == default_vision.name

        # Layer 1 not configured + current model supports vision -> returns layer 2 (current model).
        db.defaults["vision_model_id"] = None
        resolved_2 = await service.resolve_vision_model(db, vision_current)  # type: ignore[arg-type]
        assert resolved_2 is not None
        assert resolved_2.name == "gpt-4o-session"

        # Layer 1 not configured + current model is text-only -> returns None (never picks unrelated model).
        resolved_3 = await service.resolve_vision_model(db, text_only_current)  # type: ignore[arg-type]
        assert resolved_3 is None

    asyncio.run(check())


def test_scanned_pdf_guard_and_concurrent_visual_transcription_cache(tmp_path: Path) -> None:
    async def check() -> None:
        settings = _make_settings(tmp_path)
        db = _FakeAttachmentDB(settings)
        store = _FakeStore(db)
        principal = _make_principal()
        session_id = str(uuid4())
        text_only_model = ModelSettings(
            base_url="https://api.openai.com/v1",  # type: ignore[arg-type]
            name="deepseek-chat",
            api_key="sk-text",  # type: ignore[arg-type]
            vision=False,
        )

        transcribe_calls = 0
        progress_notes: list[str] = []

        async def fake_transcriber(
            vision_model: ModelSettings,
            manifest: list[VisualManifestItem],
            storage: AttachmentStorage,
            att_id: str,
        ) -> dict[int, str | None]:
            nonlocal transcribe_calls
            transcribe_calls += 1
            assert vision_model.vision is True
            assert len(manifest) == 6
            # Verify visual bytes are readable from storage during transcription.
            for item in manifest:
                raw_img = storage.read_visual_bytes(att_id, str(item["filename"]))
                assert len(raw_img) > 0
            return {
                int(item["index"]): f"第{item['index']}张图表指标为 {100 + int(item['index'])}"
                for item in manifest
            }

        async def record_progress(note: str) -> None:
            progress_notes.append(note)

        service = AttachmentService(
            store,  # type: ignore[arg-type]
            settings,
            visual_transcriber=fake_transcriber,
        )

        # 1) Pure scanned PDF pre-send guard: blocks when neither layer 1 nor layer 2 has vision.
        scan_view = await service.upload(principal, "scan.pdf", _make_scanned_pdf(pages=2))
        assert scan_view.is_scanned_pdf is True
        assert scan_view.scanned_page_count == 2
        assert scan_view.embedded_image_count == 2
        assert scan_view.vision_status == "pending"
        db.attachments[scan_view.id]["session_id"] = session_id

        with pytest.raises(ControlError) as blocked:
            await service.validate_for_run(
                db,  # type: ignore[arg-type]
                principal.identity,
                session_id,
                [scan_view.id],
                vision_enabled=False,
            )
        assert blocked.value.status == 422
        assert blocked.value.code == "model_vision_required"

        # Configure Layer 1 backend default vision model -> allows text-only current model!
        default_vision_id = str(uuid4())
        db.seed_model(default_vision_id, "qwen-vl-backend", vision=True)
        db.defaults["vision_model_id"] = default_vision_id
        allowed_ids = await service.validate_for_run(
            db,  # type: ignore[arg-type]
            principal.identity,
            session_id,
            [scan_view.id],
            vision_enabled=False,
        )
        assert allowed_ids == [scan_view.id]

        # 2) 6-image DOCX concurrent transcription, in-place anchor backfill & DB cache reuse.
        docx_view = await service.upload(
            principal,
            "report.docx",
            _make_docx_with_six_valid_images_plus_icon_and_duplicate(),
        )
        assert docx_view.embedded_image_count == 6
        assert docx_view.vision_status == "pending"
        db.attachments[docx_view.id]["session_id"] = session_id

        payload_1, images_1 = await service.build_turn_payload(
            session_id,
            principal.identity,
            "请总结这份图文报告",
            [docx_view.id],
            vision_enabled=False,
            has_sandbox=False,
            current_model=text_only_model,
            on_progress=record_progress,
        )
        assert images_1 == []
        assert transcribe_calls == 1
        assert any(
            "qwen-vl-backend" in note and "6 张文档内嵌图片" in note for note in progress_notes
        )
        for idx in range(1, 7):
            assert f"[图片 #{idx}]" not in payload_1
            assert f"第{idx}张图表指标为 {100 + idx}" in payload_1
        parsed_positions = [
            payload_1.index(f"第{idx}张图表指标为 {100 + idx}") for idx in range(1, 7)
        ]
        assert parsed_positions == sorted(parsed_positions)

        stored_row = db.attachments[docx_view.id]
        assert stored_row["vision_status"] == "completed"
        assert stored_row["vision_model_name"] == "qwen-vl-backend"
        assert "[图片 #1]" not in str(stored_row["extracted_text"])

        # Second turn reuses cached extracted_text in DB without re-invoking visual_transcriber.
        payload_2, _ = await service.build_turn_payload(
            session_id,
            principal.identity,
            "追问细节",
            [docx_view.id],
            vision_enabled=False,
            has_sandbox=False,
            current_model=text_only_model,
        )
        assert transcribe_calls == 1
        assert "第6张图表指标为 106" in payload_2

        # 3) Partial failure resilience -> vision_status == 'partial'.
        async def partial_transcriber(
            _model: ModelSettings,
            _manifest: list[VisualManifestItem],
            _storage: AttachmentStorage,
            _att_id: str,
        ) -> dict[int, str | None]:
            return {1: "第一页合同主体条款", 2: None}

        partial_service = AttachmentService(
            store,  # type: ignore[arg-type]
            settings,
            visual_transcriber=partial_transcriber,
        )
        partial_payload, _ = await partial_service.build_turn_payload(
            session_id,
            principal.identity,
            "检查合同",
            [scan_view.id],
            vision_enabled=False,
            has_sandbox=False,
            current_model=text_only_model,
        )
        assert db.attachments[scan_view.id]["vision_status"] == "partial"
        assert "第一页合同主体条款" in partial_payload
        assert "【图片 #2：视觉解析失败，原图仍保留于附件原件中】" in partial_payload

        # 4) Hybrid text DOCX without any vision model -> graceful degradation, never blocks reading.
        db.defaults["vision_model_id"] = None
        hybrid_view = await partial_service.upload(
            principal,
            "hybrid.docx",
            _make_docx_with_six_valid_images_plus_icon_and_duplicate(),
        )
        db.attachments[hybrid_view.id]["session_id"] = session_id
        validated = await partial_service.validate_for_run(
            db,  # type: ignore[arg-type]
            principal.identity,
            session_id,
            [hybrid_view.id],
            vision_enabled=False,
        )
        assert validated == [hybrid_view.id]
        hybrid_payload, _ = await partial_service.build_turn_payload(
            session_id,
            principal.identity,
            "阅读文字部分",
            [hybrid_view.id],
            vision_enabled=False,
            has_sandbox=False,
            current_model=text_only_model,
        )
        assert "图文年度报告" in hybrid_payload
        assert "未配置后台默认视觉解析模型且当前对话模型不支持视觉" in hybrid_payload

    asyncio.run(check())


def test_agent_runtime_invoke_passes_multimodal_images() -> None:
    from unittest.mock import AsyncMock

    from langchain_core.messages import AIMessage, HumanMessage

    from eap_api.agent_runtime import AgentRuntime

    async def check() -> None:
        settings = ModelSettings(
            base_url="https://api.openai.com/v1",  # type: ignore[arg-type]
            name="vision-model",
            api_key="sk-test",  # type: ignore[arg-type]
            vision=True,
        )
        runtime = AgentRuntime(settings)
        captured: dict[str, Any] = {}

        async def fake_ainvoke(inputs: Any, config: Any = None) -> dict[str, Any]:
            captured["inputs"] = inputs
            return {"messages": [AIMessage(content="图片显示一条柱状图。")]}

        runtime.graph.ainvoke = AsyncMock(side_effect=fake_ainvoke)  # type: ignore[method-assign]
        try:
            reply = await runtime.invoke(
                "图里画了什么？",
                images=[("shot.png", "data:image/png;base64,AAAA")],
            )
            assert "柱状图" in reply.reply
            msgs = captured["inputs"]["messages"]
            assert isinstance(msgs[-1], HumanMessage)
            content = msgs[-1].content
            assert isinstance(content, list)
            assert content[0] == {"type": "text", "text": "图里画了什么？"}
            assert content[1] == {
                "type": "image_url",
                "image_url": {"url": "data:image/png;base64,AAAA"},
            }
        finally:
            await runtime.aclose()

    asyncio.run(check())
