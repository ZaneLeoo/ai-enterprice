"""Unit tests for V2-01 temporary chat attachments parser, storage, and multimodal runtime."""

from __future__ import annotations

import asyncio
import io
import struct
import zipfile
from pathlib import Path
from typing import Any

import pytest
from docx import Document
from pypdf import PdfWriter

from eap_api.attachment_parser import parse_attachment
from eap_api.attachment_service import AttachmentStorage
from eap_api.control_errors import ControlError


def _make_png(width: int = 32, height: int = 24) -> bytes:
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n" + struct.pack(">I", len(ihdr)) + b"IHDR" + ihdr + b"\x00\x00\x00\x00"
    )


def _make_gif(width: int = 16, height: int = 12) -> bytes:
    return b"GIF89a" + struct.pack("<HH", width, height) + b"\x00\x00\x00;"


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
    assert "Quarterly Revenue Summary 2026" in parsed.extracted_text

    with pytest.raises(ControlError) as scanned:
        parse_attachment("scan.pdf", _make_blank_pdf())
    assert scanned.value.code == "attachment_scanned_pdf"
    assert "扫描件" in scanned.value.message

    with pytest.raises(ControlError) as encrypted:
        parse_attachment("locked.pdf", _make_blank_pdf(encrypt=True))
    assert encrypted.value.code == "attachment_encrypted_pdf"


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


def test_attachment_storage_isolation(tmp_path: Path) -> None:
    async def check() -> None:
        storage = AttachmentStorage(str(tmp_path))
        att_id = "11111111-1111-4111-8111-111111111111"
        await storage.write(att_id, "png", _make_png())
        saved = storage.file(att_id, "png")
        assert saved.read_bytes().startswith(b"\x89PNG")
        with pytest.raises(ValueError):
            storage.file("../escape", "png")
        await storage.remove(att_id)
        with pytest.raises(ControlError) as missing:
            storage.file(att_id, "png")
        assert missing.value.code == "attachment_not_found"

    asyncio.run(check())


def test_agent_runtime_invoke_passes_multimodal_images() -> None:
    from unittest.mock import AsyncMock

    from langchain_core.messages import AIMessage, HumanMessage

    from eap_api.agent_runtime import AgentRuntime
    from eap_api.model_config import ModelSettings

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
