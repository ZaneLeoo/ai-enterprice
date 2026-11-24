"""Unit tests for the unified pluggable document parsing package."""

from __future__ import annotations

import asyncio
import importlib.util
import io
import json
import zipfile
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

import httpx
import pytest
from docx import Document
from docx.shared import Inches
from PIL import Image, ImageDraw
from psycopg.types.json import Jsonb
from pypdf import PdfReader, PdfWriter

from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.document_parsing import (
    DEFAULT_REGISTRY,
    DOCX_MEDIA_TYPE,
    PDF_MEDIA_TYPE,
    PPTX_MEDIA_TYPE,
    XLSX_MEDIA_TYPE,
    NativeOfficeTextParser,
    ParsedDocumentResult,
    ParsedElement,
    ParserRegistry,
    PdfNativeParser,
    describe_image_file,
    image_description_prompt,
    inspect_pdf_coverage,
    markdown_to_elements,
    merge_cross_page_tables,
    merge_hybrid_pdf_elements,
    run_parse_subprocess,
    scanned_page_transcription_prompt,
    strip_markdown_fences,
    transcribe_scanned_page_file,
    transcribe_scanned_pages,
)
from eap_api.document_parsing.pdf_native import (
    _should_merge_cross_page_table,  # pyright: ignore[reportPrivateUsage]
)
from eap_api.document_parsing.vision import (
    _thinking_extra_fields,  # pyright: ignore[reportPrivateUsage]
)
from eap_api.knowledge_engine import freeze_models
from eap_api.knowledge_processing import KnowledgeProcessingWorker
from eap_api.knowledge_storage import KnowledgeStorage
from eap_api.store import ChatStore


def _make_png_bytes(
    width: int = 96, height: int = 96, *, color_b: tuple[int, int, int] = (20, 80, 180)
) -> bytes:
    """Create a non-blank two-tone PNG image that passes size and blank-page filters."""
    img = Image.new("RGB", (width, height), (245, 245, 245))
    draw = ImageDraw.Draw(img)
    draw.rectangle((12, 12, width - 12, height - 12), fill=color_b)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_docx_bytes(png_bytes: bytes) -> bytes:
    doc = Document()
    doc.add_heading("设备维护总则", level=1)
    doc.add_paragraph("开机前应检查润滑油压与冷却液液位。")

    table = doc.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "检查项目"
    table.cell(0, 1).text = "标准值"
    table.cell(1, 0).text = "油压"
    table.cell(1, 1).text = "0.4 MPa"

    cap_para = doc.add_paragraph("图 1 主轴结构示意图")
    cap_para.add_run().add_picture(io.BytesIO(png_bytes), width=Inches(1.5))

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def _make_multi_sheet_xlsx_bytes() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("[Content_Types].xml", "<Types/>")
        zf.writestr(
            "xl/workbook.xml",
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            "<sheets>"
            '<sheet name="参数表" sheetId="1" r:id="rId1"/>'
            '<sheet name="备件表" sheetId="2" r:id="rId2"/>'
            "</sheets></workbook>",
        )
        zf.writestr(
            "xl/_rels/workbook.xml.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>'
            '<Relationship Id="rId2" Target="worksheets/sheet2.xml"/>'
            "</Relationships>",
        )
        zf.writestr(
            "xl/sharedStrings.xml",
            '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            "<si><t>指标</t></si><si><t>数值</t></si>"
            "<si><t>转速</t></si><si><t>备件</t></si>"
            "<si><t>数量</t></si><si><t>密封圈</t></si>"
            "</sst>",
        )
        zf.writestr(
            "xl/worksheets/sheet1.xml",
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            "<sheetData>"
            '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
            '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>1500</v></c></row>'
            "</sheetData></worksheet>",
        )
        zf.writestr(
            "xl/worksheets/sheet2.xml",
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            "<sheetData>"
            '<row r="1"><c r="A1" t="s"><v>3</v></c><c r="B1" t="s"><v>4</v></c></row>'
            '<row r="2"><c r="A2" t="s"><v>5</v></c><c r="B2"><v>8</v></c></row>'
            "</sheetData></worksheet>",
        )
    return buf.getvalue()


def _make_multi_slide_pptx_bytes(png_bytes: bytes) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("[Content_Types].xml", "<Types/>")
        zf.writestr("ppt/presentation.xml", "<presentation/>")
        zf.writestr("ppt/media/image1.png", png_bytes)
        zf.writestr(
            "ppt/slides/_rels/slide1.xml.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" '
            'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" '
            'Target="../media/image1.png"/>'
            "</Relationships>",
        )
        zf.writestr(
            "ppt/slides/slide1.xml",
            '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            "<p:cSld><p:spTree>"
            "<p:sp><p:txBody><a:p><a:r><a:t>第一页运行概览</a:t></a:r></a:p></p:txBody></p:sp>"
            "<p:graphicFrame><a:graphic><a:graphicData><a:tbl>"
            "<a:tr><a:tc><a:txBody><a:p><a:r><a:t>机台</a:t></a:r></a:p></a:txBody></a:tc>"
            "<a:tc><a:txBody><a:p><a:r><a:t>状态</a:t></a:r></a:p></a:txBody></a:tc></a:tr>"
            "<a:tr><a:tc><a:txBody><a:p><a:r><a:t>CNC-01</a:t></a:r></a:p></a:txBody></a:tc>"
            "<a:tc><a:txBody><a:p><a:r><a:t>运行</a:t></a:r></a:p></a:txBody></a:tc></a:tr>"
            "</a:tbl></a:graphicData></a:graphic></p:graphicFrame>"
            '<p:pic><p:blipFill><a:blip r:embed="rId1"/></p:blipFill></p:pic>'
            "</p:spTree></p:cSld></p:sld>",
        )
        zf.writestr(
            "ppt/notesSlides/notesSlide1.xml",
            '<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
            "<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>确认冷却压力稳定</a:t></a:r></a:p>"
            "</p:txBody></p:sp></p:spTree></p:cSld></p:notes>",
        )
        zf.writestr(
            "ppt/slides/slide2.xml",
            '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
            "<p:cSld><p:spTree>"
            "<p:sp><p:txBody><a:p><a:r><a:t>第二页总结与后续计划</a:t></a:r></a:p></p:txBody></p:sp>"
            "</p:spTree></p:cSld></p:sld>",
        )
    return buf.getvalue()


def _build_raw_pdf(pages: list[bytes]) -> bytes:
    """Build a minimal multi-page PDF from per-page content stream bytes using Helvetica."""
    # Objects: 1=Catalog, 2=Pages, 3=Font, then pairs (Page, Content)
    page_ids = [4 + idx * 2 for idx in range(len(pages))]
    kids = " ".join(f"{pid} 0 R" for pid in page_ids)
    objects: list[bytes] = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>".encode("ascii"),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    for idx, stream in enumerate(pages):
        page_id = 4 + idx * 2
        content_id = page_id + 1
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {content_id} 0 R >>".encode("ascii")
        )
        objects.append(
            f"<< /Length {len(stream)} >>\nstream\n".encode("ascii") + stream + b"\nendstream"
        )

    pdf = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj_id, obj in enumerate(objects, start=1):
        offsets.append(len(pdf))
        pdf.extend(f"{obj_id} 0 obj\n".encode("ascii"))
        pdf.extend(obj)
        pdf.extend(b"\nendobj\n")
    xref_pos = len(pdf)
    pdf.extend(f"xref\n0 {len(objects) + 1}\n".encode("ascii"))
    pdf.extend(b"0000000000 65535 f \n")
    for offset in offsets[1:]:
        pdf.extend(f"{offset:010d} 00000 n \n".encode("ascii"))
    pdf.extend(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "ascii"
        )
    )
    return bytes(pdf)


def _make_electronic_pdf_with_image(png_bytes: bytes) -> bytes:
    """Create a 1-page electronic PDF containing >= 30 text chars and an embedded raster image."""
    text_stream = (
        b"BT /F1 18 Tf 72 720 Td (Maintenance Manual Chapter One) Tj ET\n"
        b"BT /F1 11 Tf 72 680 Td "
        b"(Electronic PDF document with enough text layer coverage for native parsing.) Tj ET"
    )
    text_pdf_bytes = _build_raw_pdf([text_stream])

    img_buf = io.BytesIO()
    with Image.open(io.BytesIO(png_bytes)) as img:
        resized = img.resize((120, 120))  # pyright: ignore[reportUnknownMemberType]
        resized.save(img_buf, format="PDF", resolution=72.0)

    text_reader = PdfReader(io.BytesIO(text_pdf_bytes))
    img_reader = PdfReader(io.BytesIO(img_buf.getvalue()))
    writer = PdfWriter()
    page = writer.add_page(text_reader.pages[0])
    page.merge_page(img_reader.pages[0])

    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def _pdf_table_stream(rows: list[list[str]], *, top_y: float = 700.0) -> bytes:
    """Render a 2-column bordered table onto a PDF page using explicit line rectangles."""
    col_x = [72.0, 220.0, 420.0]
    row_h = 28.0
    parts: list[str] = ["0.8 w"]
    for r_idx, row in enumerate(rows):
        y_top = top_y - r_idx * row_h
        y_bot = y_top - row_h
        for c_idx in range(2):
            x0, x1 = col_x[c_idx], col_x[c_idx + 1]
            parts.append(f"{x0:.1f} {y_bot:.1f} {x1 - x0:.1f} {row_h:.1f} re S")
            label = row[c_idx]
            if label:
                parts.append(f"BT /F1 10 Tf {x0 + 6:.1f} {y_bot + 9:.1f} Td ({label}) Tj ET")
    return "\n".join(parts).encode("ascii")


def _make_two_page_bordered_table_pdf() -> bytes:
    page1 = _pdf_table_stream(
        [
            ["Item", "Spec"],
            ["Pump", "0.4MPa"],
        ],
        top_y=700.0,
    )
    page2 = _pdf_table_stream(
        [
            ["Item", "Spec"],
            ["Valve", "220V"],
        ],
        top_y=700.0,
    )
    return _build_raw_pdf([page1, page2])


def _make_scanned_two_page_pdf() -> bytes:
    p1 = Image.new("RGB", (600, 800), (250, 250, 250))
    ImageDraw.Draw(p1).rectangle((60, 80, 540, 720), fill=(40, 90, 160))
    p2 = Image.new("RGB", (600, 800), (250, 250, 250))
    ImageDraw.Draw(p2).rectangle((80, 100, 520, 700), fill=(160, 70, 50))
    buf = io.BytesIO()
    p1.save(buf, format="PDF", save_all=True, append_images=[p2], resolution=72.0)
    return buf.getvalue()


def test_registry_and_native_office_parser_formats(tmp_path: Path) -> None:
    parser = NativeOfficeTextParser()
    assert DEFAULT_REGISTRY.resolve("text/plain") is not None
    assert DEFAULT_REGISTRY.resolve(PDF_MEDIA_TYPE).name == "native-pdfplumber"

    with pytest.raises(ValueError, match="未找到支持"):
        DEFAULT_REGISTRY.resolve("application/x-unknown")

    class _CustomParser:
        name = "custom-md"

        def supports(self, media_type: str) -> bool:
            return media_type == "text/markdown"

        def parse(self, source: Path, destination: Path, media_type: str) -> ParsedDocumentResult:
            return ParsedDocumentResult(elements=[], parser=self.name)

    registry = ParserRegistry()
    registry.register(_CustomParser(), prepend=True)
    assert registry.resolve("text/markdown").name == "custom-md"

    # 1) TXT: UTF-8 and GBK
    utf8_src = tmp_path / "utf8.txt"
    utf8_src.write_bytes("第一段说明。\n\n第二段正文。".encode())
    utf8_res = parser.parse(utf8_src, tmp_path / "out_utf8", "text/plain")
    assert [e.content for e in utf8_res.elements] == ["第一段说明。", "第二段正文。"]

    gbk_src = tmp_path / "gbk.txt"
    gbk_src.write_bytes("设备编码：GBK测试文本".encode("gbk"))
    gbk_res = parser.parse(gbk_src, tmp_path / "out_gbk", "text/plain")
    assert gbk_res.elements[0].content == "设备编码：GBK测试文本"

    # 2) Markdown
    md_src = tmp_path / "guide.md"
    md_src.write_bytes("# 标题\n\n正文内容".encode())
    md_res = parser.parse(md_src, tmp_path / "out_md", "text/markdown")
    assert md_res.markdown == "# 标题\n\n正文内容"
    assert [e.heading for e in md_res.elements] == ["标题", "标题"]

    # 3) DOCX: heading + table without duplicate header text + embedded PNG
    png_bytes = _make_png_bytes()
    docx_src = tmp_path / "manual.docx"
    docx_src.write_bytes(_make_docx_bytes(png_bytes))
    docx_dest = tmp_path / "out_docx"
    docx_res = parser.parse(docx_src, docx_dest, DOCX_MEDIA_TYPE)
    text_contents = [e.content for e in docx_res.elements if e.kind == "text"]
    table_elements = [e for e in docx_res.elements if e.kind == "table"]
    image_elements = [e for e in docx_res.elements if e.kind == "image"]
    assert "# 设备维护总则" in text_contents
    assert not any("检查项目" in t for t in text_contents)
    assert len(table_elements) == 1
    assert table_elements[0].rows == [["检查项目", "标准值"], ["油压", "0.4 MPa"]]
    assert len(image_elements) == 1
    assert image_elements[0].caption == "图 1 主轴结构示意图"
    assert image_elements[0].asset_id == "image-1"
    assert (docx_dest / "image-1.png").is_file()

    # 4) XLSX: multi-sheet physical pages=[1] / [2]
    xlsx_src = tmp_path / "specs.xlsx"
    xlsx_src.write_bytes(_make_multi_sheet_xlsx_bytes())
    xlsx_res = parser.parse(xlsx_src, tmp_path / "out_xlsx", XLSX_MEDIA_TYPE)
    assert xlsx_res.page_count == 2
    sheet1_els = [e for e in xlsx_res.elements if e.pages == [1]]
    sheet2_els = [e for e in xlsx_res.elements if e.pages == [2]]
    assert any(e.content == "## 工作表：参数表" for e in sheet1_els)
    assert any(
        e.kind == "table" and e.rows == [["指标", "数值"], ["转速", "1500"]] for e in sheet1_els
    )
    assert any(e.content == "## 工作表：备件表" for e in sheet2_els)
    assert any(
        e.kind == "table" and e.rows == [["备件", "数量"], ["密封圈", "8"]] for e in sheet2_els
    )

    # 5) PPTX: multi-slide with table + notes + embedded image preserving pages=[1]
    pptx_src = tmp_path / "deck.pptx"
    pptx_src.write_bytes(_make_multi_slide_pptx_bytes(png_bytes))
    pptx_dest = tmp_path / "out_pptx"
    pptx_res = parser.parse(pptx_src, pptx_dest, PPTX_MEDIA_TYPE)
    assert pptx_res.page_count == 2
    slide1_els = [e for e in pptx_res.elements if e.pages == [1]]
    slide2_els = [e for e in pptx_res.elements if e.pages == [2]]
    assert any(e.kind == "text" and "第一页运行概览" in e.content for e in slide1_els)
    assert any(
        e.kind == "table" and e.rows == [["机台", "状态"], ["CNC-01", "运行"]] for e in slide1_els
    )
    assert any(e.kind == "text" and "备注：确认冷却压力稳定" in e.content for e in slide1_els)
    slide1_images = [e for e in slide1_els if e.kind == "image"]
    assert len(slide1_images) == 1
    assert slide1_images[0].asset_id == "image-1"
    assert (pptx_dest / "image-1.png").is_file()
    assert any(e.kind == "text" and "第二页总结与后续计划" in e.content for e in slide2_els)


def test_pdf_native_parser_electronic_and_scanned_coverage(tmp_path: Path) -> None:
    parser = PdfNativeParser()
    png_bytes = _make_png_bytes(120, 120)

    electronic_pdf = tmp_path / "electronic.pdf"
    electronic_pdf.write_bytes(_make_electronic_pdf_with_image(png_bytes))
    electronic_dest = tmp_path / "out_electronic"
    res = parser.parse(electronic_pdf, electronic_dest, PDF_MEDIA_TYPE)

    assert res.low_coverage_pages == []
    assert res.page_count == 1
    assert res.elements
    assert all(el.pages == [1] for el in res.elements)
    assert all(el.positions == [] for el in res.elements)
    assert any(el.kind == "text" and "Electronic PDF document" in el.content for el in res.elements)
    assert any(el.kind == "image" and el.asset_id == "image-1" for el in res.elements)
    assert (electronic_dest / "image-1.png").is_file()

    scanned_pdf = tmp_path / "scanned.pdf"
    scanned_pdf.write_bytes(_make_scanned_two_page_pdf())
    coverages = inspect_pdf_coverage(scanned_pdf)
    assert len(coverages) == 2
    assert all(cov.needs_vlm is True for cov in coverages)

    scanned_res = parser.parse(scanned_pdf, tmp_path / "out_scanned", PDF_MEDIA_TYPE)
    assert scanned_res.low_coverage_pages == [1, 2]
    assert scanned_res.elements == []


def test_cross_page_table_merging_unit_and_e2e(tmp_path: Path) -> None:
    prev_table = ParsedElement(
        id="e-0",
        kind="table",
        content="| 项目 | 说明 |\n| --- | --- |\n| 电机 | 主轴驱动 |",
        pages=[1],
        rows=[["项目", "说明"], ["电机", "主轴驱动"]],
    )

    # Case 1: Repeated header continuation
    merged_repeat, rows_repeat = _should_merge_cross_page_table(
        prev_table,
        [["项目", "说明"], ["变频器", "控制转速"]],
        prev_page=1,
        curr_page=2,
    )
    assert merged_repeat is True
    assert rows_repeat == [["项目", "说明"], ["电机", "主轴驱动"], ["变频器", "控制转速"]]

    # Case 2: Empty first column wrapped continuation row
    merged_wrap, rows_wrap = _should_merge_cross_page_table(
        prev_table,
        [["", "与冷却系统联动"], ["油泵", "提供润滑"]],
        prev_page=1,
        curr_page=2,
    )
    assert merged_wrap is True
    assert rows_wrap == [
        ["项目", "说明"],
        ["电机", "主轴驱动与冷却系统联动"],
        ["油泵", "提供润滑"],
    ]

    # Case 3: End-to-end bordered two-page continuation table keeps pages=[1, 2]
    table_pdf = tmp_path / "cross_page_table.pdf"
    table_pdf.write_bytes(_make_two_page_bordered_table_pdf())
    parsed = PdfNativeParser().parse(table_pdf, tmp_path / "out_tbl", PDF_MEDIA_TYPE)
    tables = [el for el in parsed.elements if el.kind == "table"]
    assert len(tables) == 1
    assert tables[0].pages == [1, 2]
    assert tables[0].rows == [["Item", "Spec"], ["Pump", "0.4MPa"], ["Valve", "220V"]]


def test_run_parse_subprocess_success_corrupt_and_timeout(tmp_path: Path) -> None:
    docx_src = tmp_path / "ok.docx"
    docx_src.write_bytes(_make_docx_bytes(_make_png_bytes()))
    docx_dest = tmp_path / "sub_docx"
    result = asyncio.run(run_parse_subprocess(docx_src, docx_dest, DOCX_MEDIA_TYPE))
    assert result["parser"] == "native-office-docx"
    assert (docx_dest / "parsed.json").is_file()
    persisted = json.loads((docx_dest / "parsed.json").read_text(encoding="utf-8"))
    assert len(persisted["elements"]) == len(result["elements"])

    pdf_src = tmp_path / "ok.pdf"
    pdf_src.write_bytes(_make_electronic_pdf_with_image(_make_png_bytes(120, 120)))
    pdf_dest = tmp_path / "sub_pdf"
    pdf_result = asyncio.run(run_parse_subprocess(pdf_src, pdf_dest, PDF_MEDIA_TYPE))
    assert pdf_result["parser"] == "native-pdfplumber"
    assert pdf_result["low_coverage_pages"] == []
    assert (pdf_dest / "parsed.json").is_file()

    corrupt_pdf = tmp_path / "corrupt.pdf"
    corrupt_pdf.write_bytes(b"%PDF-1.4\nnot a valid pdf body")
    with pytest.raises(ControlError) as corrupt_exc:
        asyncio.run(run_parse_subprocess(corrupt_pdf, tmp_path / "sub_corrupt", PDF_MEDIA_TYPE))
    assert corrupt_exc.value.status == 422
    assert corrupt_exc.value.code == "document_parse_failed"

    with pytest.raises(ControlError) as timeout_exc:
        asyncio.run(
            run_parse_subprocess(
                pdf_src,
                tmp_path / "sub_timeout",
                PDF_MEDIA_TYPE,
                timeout_seconds=0.001,
            )
        )
    assert timeout_exc.value.status == 504
    assert timeout_exc.value.code == "document_parse_timeout"


def test_vision_thinking_retry_only_on_thinking_error(tmp_path: Path) -> None:
    settings = Settings(model_allowed_hosts="api.siliconflow.cn,api.openai.com")
    image_path = tmp_path / "diagram.png"
    image_path.write_bytes(_make_png_bytes())
    provider_config: dict[str, Any] = {
        "base_url": "https://api.siliconflow.cn/v1",
        "model": "Qwen/Qwen2.5-VL-72B-Instruct",
        "api_key": "sk-vision-test",
        "thinking": True,
        "disable_thinking": True,
    }

    calls: list[dict[str, Any]] = []

    def handler_retry(request: httpx.Request) -> httpx.Response:
        body: dict[str, Any] = json.loads(request.content.decode("utf-8"))
        calls.append(body)
        if len(calls) == 1:
            assert body.get("enable_thinking") is False
            return httpx.Response(
                400,
                json={"error": {"message": "Extra inputs are not permitted: enable_thinking"}},
            )
        assert "enable_thinking" not in body
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "主轴电机面板图"}, "finish_reason": "stop"}]},
        )

    async def run_retry() -> str:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler_retry)) as client:
            return await describe_image_file(
                settings,
                provider_config,
                image_path,
                heading="第一章",
                caption="图 1-1 主轴面板",
                client=client,
            )

    description = asyncio.run(run_retry())
    assert description == "主轴电机面板图"
    assert len(calls) == 2


@pytest.mark.parametrize("error_msg", ["image too large", "context_length_exceeded"])
def test_vision_non_thinking_bad_request_does_not_retry(tmp_path: Path, error_msg: str) -> None:
    settings = Settings(model_allowed_hosts="api.siliconflow.cn,api.openai.com")
    image_path = tmp_path / "diagram.png"
    image_path.write_bytes(_make_png_bytes())
    provider_config: dict[str, Any] = {
        "base_url": "https://api.siliconflow.cn/v1",
        "model": "Qwen/Qwen2.5-VL-72B-Instruct",
        "api_key": "sk-vision-test",
        "thinking": True,
        "disable_thinking": True,
    }

    request_count = 0

    def handler_fail(_request: httpx.Request) -> httpx.Response:
        nonlocal request_count
        request_count += 1
        return httpx.Response(400, json={"error": {"message": error_msg}})

    async def run_fail() -> str:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler_fail)) as client:
            return await describe_image_file(
                settings,
                provider_config,
                image_path,
                heading="第一章",
                caption=None,
                client=client,
            )

    with pytest.raises(ControlError) as exc_info:
        asyncio.run(run_fail())
    assert exc_info.value.status == 502
    assert exc_info.value.code == "knowledge_vision_bad_request"
    assert request_count == 1


def test_vision_prompt_caption_and_ssrf_validation(tmp_path: Path) -> None:
    prompt_with_caption = image_description_prompt("第二章 保养", "图 2-3 油位窗口")
    assert "所属章节 第二章 保养" in prompt_with_caption
    assert "图注 图 2-3 油位窗口" in prompt_with_caption

    prompt_fallback = image_description_prompt("第二章 保养", None)
    assert "图注 文档图片" in prompt_fallback
    assert "图注 文档图片" in image_description_prompt("第二章 保养", "   ")

    settings = Settings(model_allowed_hosts="api.siliconflow.cn")
    image_path = tmp_path / "diagram.png"
    image_path.write_bytes(_make_png_bytes())

    for bad_url in ("http://api.siliconflow.cn/v1", "https://evil.example.com/v1"):
        with pytest.raises(ControlError) as exc_info:
            asyncio.run(
                describe_image_file(
                    settings,
                    {
                        "base_url": bad_url,
                        "model": "gpt-4o",
                        "api_key": "sk-test",
                    },
                    image_path,
                    heading="第一章",
                    caption=None,
                )
            )
        assert exc_info.value.status == 422
        assert exc_info.value.code == "model_endpoint_not_allowed"


def test_thinking_extra_fields_all_branches() -> None:
    assert _thinking_extra_fields(
        {
            "base_url": "https://api.siliconflow.cn/v1",
            "model": "zai-org/GLM-5.3-Flash",
            "thinking": False,
            "disable_thinking": True,
        }
    ) == {"enable_thinking": False}

    for host in ("open.bigmodel.cn", "api.z.ai", "ark.cn-beijing.volces.com"):
        assert _thinking_extra_fields(
            {
                "base_url": f"https://{host}/v1",
                "model": "custom-vision",
                "thinking": False,
            }
        ) == {"thinking": {"type": "disabled"}}

    assert _thinking_extra_fields(
        {
            "base_url": "https://gateway.example.com/v1",
            "model": "glm-4v",
            "thinking": False,
        }
    ) == {"thinking": {"type": "disabled"}}

    assert _thinking_extra_fields(
        {
            "provider": "deepseek",
            "base_url": "https://gateway.example.com/v1",
            "model": "deepseek-vl2",
            "thinking": False,
        }
    ) == {"thinking": {"type": "disabled"}}

    assert _thinking_extra_fields(
        {
            "base_url": "https://api.deepseek.com/v1",
            "model": "deepseek-chat",
            "disable_thinking": True,
        }
    ) == {"thinking": {"type": "disabled"}}

    assert (
        _thinking_extra_fields(
            {
                "base_url": "https://api.siliconflow.cn/v1",
                "model": "Qwen/Qwen2.5-VL-72B-Instruct",
                "disable_thinking": False,
                "thinking": True,
            }
        )
        == {}
    )


def test_scanned_page_transcription_prompt_and_single_page_vlm(tmp_path: Path) -> None:
    prompt = scanned_page_transcription_prompt(3)
    assert "第 3 页" in prompt
    assert "严禁猜测、修正、补全或编造任何数字、编码、金额、日期或文字" in prompt
    assert "[字迹模糊]" in prompt
    assert "GitHub Flavored Markdown" in prompt

    settings = Settings(model_allowed_hosts="api.siliconflow.cn")
    page_img = tmp_path / "page-1.png"
    page_img.write_bytes(_make_png_bytes())
    provider_config: dict[str, Any] = {
        "base_url": "https://api.siliconflow.cn/v1",
        "model": "zai-org/GLM-5.3-Flash",
        "api_key": "sk-vlm-test",
        "thinking": False,
        "disable_thinking": True,
    }

    captured_requests: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body: dict[str, Any] = json.loads(request.content.decode("utf-8"))
        captured_requests.append(body)
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": (
                                "```markdown\n"
                                "# 第一章 检修规范\n\n"
                                "| 备件编码 | 金额 |\n"
                                "| --- | --- |\n"
                                "| SP-1024 | ¥1200 |\n"
                                "```"
                            )
                        },
                        "finish_reason": "stop",
                    }
                ]
            },
        )

    async def run() -> str:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await transcribe_scanned_page_file(
                settings,
                provider_config,
                page_img,
                page_no=1,
                client=client,
            )

    markdown = asyncio.run(run())
    assert not markdown.startswith("```")
    assert not markdown.endswith("```")
    assert "# 第一章 检修规范" in markdown
    assert "| SP-1024 | ¥1200 |" in markdown
    assert len(captured_requests) == 1
    assert captured_requests[0]["temperature"] == 0
    assert captured_requests[0]["enable_thinking"] is False


def test_transcribe_scanned_pages_concurrency_progress_and_elements(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = Settings(model_allowed_hosts="open.bigmodel.cn")
    (tmp_path / "page-1.png").write_bytes(_make_png_bytes())
    (tmp_path / "page-2.png").write_bytes(_make_png_bytes(color_b=(180, 50, 40)))
    progress_path = tmp_path / "progress.json"

    provider_config: dict[str, Any] = {
        "base_url": "https://open.bigmodel.cn/api/paas/v4",
        "model": "glm-4v-plus",
        "api_key": "sk-zhipu-test",
        "thinking": False,
        "disable_thinking": True,
    }

    def handler(request: httpx.Request) -> httpx.Response:
        body: dict[str, Any] = json.loads(request.content.decode("utf-8"))
        assert body.get("thinking") == {"type": "disabled"}
        assert body.get("temperature") == 0
        prompt_text = str(body["messages"][0]["content"][0]["text"])
        if "第 1 页" in prompt_text:
            content = (
                "```markdown\n"
                "# 设备台账\n\n"
                "| 编号 | 名称 |\n"
                "| --- | --- |\n"
                "| EQ-01 | 主轴电机 |\n"
                "```"
            )
        else:
            content = "| 编号 | 名称 |\n| --- | --- |\n| EQ-02 | 冷却水泵 |\n\n本页签字确认无误。"
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": content}, "finish_reason": "stop"}]},
        )

    real_async_client = httpx.AsyncClient
    transport = httpx.MockTransport(handler)

    def make_mock_client(**_kwargs: Any) -> httpx.AsyncClient:
        return real_async_client(transport=transport)

    monkeypatch.setattr(
        "eap_api.document_parsing.vision.httpx.AsyncClient",
        make_mock_client,
    )

    elements_by_page, warnings = asyncio.run(
        transcribe_scanned_pages(
            settings,
            provider_config,
            tmp_path,
            [
                {"page_no": 1, "filename": "page-1.png", "width": 96, "height": 96},
                {"page_no": 2, "filename": "page-2.png", "width": 96, "height": 96},
            ],
            progress_path=progress_path,
        )
    )

    assert warnings == []
    assert set(elements_by_page.keys()) == {1, 2}
    assert all(el.pages == [1] for el in elements_by_page[1])
    assert all(el.pages == [2] for el in elements_by_page[2])
    p1_tables = [el for el in elements_by_page[1] if el.kind == "table"]
    p2_tables = [el for el in elements_by_page[2] if el.kind == "table"]
    assert len(p1_tables) == 1
    assert p1_tables[0].rows == [["编号", "名称"], ["EQ-01", "主轴电机"]]
    assert len(p2_tables) == 1
    assert p2_tables[0].rows == [["编号", "名称"], ["EQ-02", "冷却水泵"]]
    assert json.loads(progress_path.read_text(encoding="utf-8")) == {
        "completed": 2,
        "total": 2,
    }


def test_markdown_to_elements_and_hybrid_pdf_merging_and_cross_page_tables() -> None:
    assert strip_markdown_fences("```md\n# 标题\n```") == "# 标题"
    assert markdown_to_elements("   \n\n", page_no=1) == []

    parsed_p2 = markdown_to_elements(
        "```markdown\n"
        "## 第二节 参数\n\n"
        "| 项目 | 指标 |\n"
        "| --- | --- |\n"
        "| 压力 | 0.6 MPa |\n\n"
        "> 印章文字：检验合格\n"
        "```",
        page_no=2,
    )
    assert [el.kind for el in parsed_p2] == ["text", "table", "text"]
    assert all(el.pages == [2] for el in parsed_p2)
    assert parsed_p2[0].content == "## 第二节 参数"
    assert parsed_p2[1].rows == [["项目", "指标"], ["压力", "0.6 MPa"]]
    assert parsed_p2[2].content == "> 印章文字：检验合格"
    assert parsed_p2[2].heading == "## 第二节 参数"

    # Cross-page helper: headerless continuation when explicitly allowed
    prev_tbl = ParsedElement(
        id="t1",
        kind="table",
        content="| 编号 | 金额 |\n| --- | --- |\n| A-01 | ¥100 |",
        pages=[1],
        rows=[["编号", "金额"], ["A-01", "¥100"]],
    )
    did_merge_hl, rows_hl = merge_cross_page_tables(
        prev_tbl,
        [["A-02", "¥200"]],
        prev_page=1,
        curr_page=2,
        allow_headerless_continuation=True,
    )
    assert did_merge_hl is True
    assert rows_hl == [["编号", "金额"], ["A-01", "¥100"], ["A-02", "¥200"]]

    # Hybrid PDF: page 1 (native) -> page 2 (scanned) -> page 3 (native)
    native_elements = [
        ParsedElement(
            id="n-0",
            kind="text",
            content="# 第一章 巡检明细",
            pages=[1],
            heading="# 第一章 巡检明细",
        ),
        ParsedElement(
            id="n-1",
            kind="table",
            content="| 编号 | 设备 |\n| --- | --- |\n| A-01 | 主轴 |",
            pages=[1],
            heading="# 第一章 巡检明细",
            rows=[["编号", "设备"], ["A-01", "主轴"]],
        ),
        ParsedElement(
            id="n-2",
            kind="text",
            content="第三页电子总结正文。",
            pages=[3],
            heading="",
        ),
    ]

    # Case A: Page 2 scanned table has repeated header + trailing paragraph inheriting heading
    scanned_repeat = {
        2: markdown_to_elements(
            "| 编号 | 设备 |\n| --- | --- |\n| A-02 | 油泵 |\n\n扫描页补充说明。",
            page_no=2,
        )
    }
    merged_repeat = merge_hybrid_pdf_elements(native_elements, scanned_repeat, page_count=3)
    assert [el.id for el in merged_repeat] == [f"e-{i}" for i in range(len(merged_repeat))]
    assert [el.kind for el in merged_repeat] == ["text", "table", "text", "text"]
    assert merged_repeat[1].pages == [1, 2]
    assert merged_repeat[1].rows == [["编号", "设备"], ["A-01", "主轴"], ["A-02", "油泵"]]
    assert merged_repeat[2].pages == [2]
    assert merged_repeat[2].heading == "# 第一章 巡检明细"
    assert merged_repeat[3].pages == [3]
    assert merged_repeat[3].heading == "# 第一章 巡检明细"

    # Case B: Page 2 scanned table is headerless continuation (first row is data row)
    scanned_headerless = {
        2: [
            ParsedElement(
                id="vlm-p2-0",
                kind="table",
                content="| A-02 | 油泵 |",
                pages=[2],
                heading="",
                rows=[["A-02", "油泵"]],
            )
        ]
    }
    merged_headerless = merge_hybrid_pdf_elements(native_elements, scanned_headerless, page_count=3)
    tables_hl = [el for el in merged_headerless if el.kind == "table"]
    assert len(tables_hl) == 1
    assert tables_hl[0].pages == [1, 2]
    assert tables_hl[0].rows == [["编号", "设备"], ["A-01", "主轴"], ["A-02", "油泵"]]

    # Negative case: separated by "## 下一章" heading on page 2 -> must NOT merge
    scanned_with_heading = {
        2: markdown_to_elements(
            "## 下一章\n\n| 编号 | 设备 |\n| --- | --- |\n| B-01 | 风机 |",
            page_no=2,
        )
    }
    merged_sep = merge_hybrid_pdf_elements(native_elements, scanned_with_heading, page_count=3)
    tables_sep = [el for el in merged_sep if el.kind == "table"]
    assert len(tables_sep) == 2
    assert tables_sep[0].pages == [1]
    assert tables_sep[1].pages == [2]
    assert tables_sep[1].heading == "## 下一章"


def test_pdf_native_and_subprocess_scanned_render_toggle(tmp_path: Path) -> None:
    scanned_pdf = tmp_path / "scanned_two.pdf"
    scanned_pdf.write_bytes(_make_scanned_two_page_pdf())

    parser = PdfNativeParser()
    dest_render = tmp_path / "native_render"
    res_render = parser.parse(scanned_pdf, dest_render, PDF_MEDIA_TYPE)
    assert res_render.low_coverage_pages == [1, 2]
    assert len(res_render.scanned_pages) == 2
    assert (dest_render / "page-1.png").is_file()
    assert (dest_render / "page-2.png").is_file()

    dest_skip = tmp_path / "native_skip"
    res_skip = parser.parse(scanned_pdf, dest_skip, PDF_MEDIA_TYPE, render_low_coverage_pages=False)
    assert res_skip.low_coverage_pages == [1, 2]
    assert res_skip.scanned_pages == []
    assert not list(dest_skip.glob("page-*.png"))

    sub_render_dest = tmp_path / "sub_render"
    sub_render = asyncio.run(run_parse_subprocess(scanned_pdf, sub_render_dest, PDF_MEDIA_TYPE))
    assert sub_render["low_coverage_pages"] == [1, 2]
    assert len(sub_render.get("scanned_pages") or []) == 2
    assert (sub_render_dest / "page-1.png").is_file()
    assert (sub_render_dest / "page-2.png").is_file()

    sub_skip_dest = tmp_path / "sub_skip"
    sub_skip = asyncio.run(
        run_parse_subprocess(scanned_pdf, sub_skip_dest, PDF_MEDIA_TYPE, render_scanned_pages=False)
    )
    assert sub_skip["low_coverage_pages"] == [1, 2]
    assert sub_skip.get("scanned_pages", []) == []
    assert not list(sub_skip_dest.glob("page-*.png"))


class _FakeKnowledgeCursor:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self._rows = rows

    async def fetchone(self) -> dict[str, Any] | None:
        return self._rows[0] if self._rows else None


class _FakeKnowledgeConn:
    def __init__(self, doc_row: dict[str, Any]) -> None:
        self.doc_row = doc_row
        self.saved_draft: dict[str, Any] | None = None

    async def execute(self, query: str, params: tuple[Any, ...] = ()) -> _FakeKnowledgeCursor:
        norm = " ".join(query.split())
        if norm.startswith("SELECT d.*,k.enabled AS base_enabled"):
            return _FakeKnowledgeCursor([self.doc_row])
        if norm.startswith("UPDATE knowledge_document_drafts SET status='processing'"):
            return _FakeKnowledgeCursor([])
        if norm.startswith("SELECT status,current_version FROM knowledge_documents"):
            return _FakeKnowledgeCursor(
                [
                    {
                        "status": self.doc_row["status"],
                        "current_version": self.doc_row["current_version"],
                    }
                ]
            )
        if norm.startswith("UPDATE knowledge_document_drafts SET status='ready'"):
            parsed_arg = params[0]
            chunks_arg = params[1]
            self.saved_draft = {
                "parsed": parsed_arg.obj if isinstance(parsed_arg, Jsonb) else parsed_arg,
                "chunks": chunks_arg.obj if isinstance(chunks_arg, Jsonb) else chunks_arg,
            }
            return _FakeKnowledgeCursor([])
        if norm.startswith(
            (
                "UPDATE knowledge_document_versions SET status='ready'",
                "UPDATE knowledge_documents SET status='ready'",
                "UPDATE knowledge_processing_jobs SET status='succeeded'",
            )
        ):
            return _FakeKnowledgeCursor([])
        raise AssertionError(f"Unexpected SQL in worker test: {norm}")

    @asynccontextmanager
    async def transaction(self) -> AsyncGenerator[_FakeKnowledgeConn, None]:
        yield self


class _FakeKnowledgePool:
    def __init__(self, conn: _FakeKnowledgeConn) -> None:
        self._conn = conn

    @asynccontextmanager
    async def connection(self) -> AsyncGenerator[_FakeKnowledgeConn, None]:
        yield self._conn


class _FakeKnowledgeStore:
    def __init__(self, conn: _FakeKnowledgeConn) -> None:
        self.pool = _FakeKnowledgePool(conn)


def _make_twelve_page_hybrid_pdf() -> bytes:
    text_stream = (
        b"BT /F1 16 Tf 72 720 Td (Electronic Manual Page) Tj ET\n"
        b"BT /F1 11 Tf 72 680 Td "
        b"(Sufficient electronic text layer coverage for native pdfplumber extraction.) Tj ET"
    )
    electronic_reader = PdfReader(io.BytesIO(_build_raw_pdf([text_stream] * 11)))
    scanned_reader = PdfReader(io.BytesIO(_make_scanned_two_page_pdf()))
    writer = PdfWriter()
    for page in electronic_reader.pages:
        writer.add_page(page)
    writer.add_page(scanned_reader.pages[0])
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def test_knowledge_worker_prepare_without_vision_model(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = KnowledgeStorage(str(tmp_path))
    monkeypatch.setattr("eap_api.knowledge_processing.KnowledgeStorage", lambda: storage)

    async def forbid_call_engine(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
        raise AssertionError("call_engine must not be called in prepare()")

    monkeypatch.setattr("eap_api.knowledge_engine.call_engine", forbid_call_engine)
    settings = Settings()

    def build_job_and_conn(
        source_key: str, job_id: str
    ) -> tuple[dict[str, Any], _FakeKnowledgeConn]:
        doc_row: dict[str, Any] = {
            "id": "doc-1",
            "tenant_id": "t-1",
            "knowledge_base_id": "kb-1",
            "status": "ready",
            "current_version": 1,
            "base_enabled": True,
            "analysis_model_id": None,
            "vision_model_id": None,
            "embedding_model_id": None,
            "active_release_id": None,
            "chunking_config": {},
            "version_storage_key": source_key,
            "media_type": PDF_MEDIA_TYPE,
            "original_filename": "manual.pdf",
        }
        job: dict[str, Any] = {
            "id": job_id,
            "kind": "prepare",
            "tenant_id": "t-1",
            "document_id": "doc-1",
            "document_version": 1,
            "started_at": datetime(2026, 11, 24, tzinfo=UTC),
            "payload": {"max_chunk_chars": 1600},
        }
        return job, _FakeKnowledgeConn(doc_row)

    # Case 1: Pure scanned PDF + vision=None -> 422 knowledge_vision_model_required
    scanned_key = "tenants/t-1/knowledge-bases/kb-1/documents/doc-1/v1/source"
    storage.path_for(scanned_key).parent.mkdir(parents=True, exist_ok=True)
    storage.path_for(scanned_key).write_bytes(_make_scanned_two_page_pdf())
    scanned_job, scanned_conn = build_job_and_conn(scanned_key, "job-scan")
    worker_scan = KnowledgeProcessingWorker(
        cast(ChatStore, _FakeKnowledgeStore(scanned_conn)), settings
    )

    with pytest.raises(ControlError) as exc_info:
        asyncio.run(worker_scan.prepare(scanned_job))
    assert exc_info.value.status == 422
    assert exc_info.value.code == "knowledge_vision_model_required"
    assert "检测到扫描件 PDF" in exc_info.value.message

    # Case 2: 12-page hybrid PDF (pages 1-11 electronic, page 12 scanned) + vision=None
    hybrid_key = "tenants/t-1/knowledge-bases/kb-1/documents/doc-2/v1/source"
    storage.path_for(hybrid_key).parent.mkdir(parents=True, exist_ok=True)
    storage.path_for(hybrid_key).write_bytes(_make_twelve_page_hybrid_pdf())
    hybrid_job, hybrid_conn = build_job_and_conn(hybrid_key, "job-hybrid")
    worker_hybrid = KnowledgeProcessingWorker(
        cast(ChatStore, _FakeKnowledgeStore(hybrid_conn)), settings
    )

    asyncio.run(worker_hybrid.prepare(hybrid_job))
    assert hybrid_conn.saved_draft is not None
    saved_parsed = cast(dict[str, Any], hybrid_conn.saved_draft["parsed"])
    assert saved_parsed["elements"]
    assert any("第 12 页" in w for w in saved_parsed["warnings"])
    assert hybrid_conn.saved_draft["chunks"]


def test_freeze_models_publishing_ignores_analysis_model(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def forbid_chat_provider(*_args: Any, **_kwargs: Any) -> tuple[Any, Any]:
        raise AssertionError("chat_provider must not be called when publishing=True")

    async def fake_embedding_settings(
        _conn: Any, settings: Settings, model_id: str | None, _version: int | None = None
    ) -> tuple[Settings, int]:
        assert model_id == "embed-model-1"
        return settings.model_copy(
            update={
                "embedding_base_url": "https://embed.example/v1",
                "embedding_model": "text-embedding-3-small",
            }
        ), 3

    def noop_require_embedding(_settings: Settings) -> None:
        return

    monkeypatch.setattr("eap_api.knowledge_engine.chat_provider", forbid_chat_provider)
    monkeypatch.setattr("eap_api.knowledge_engine.embedding_settings", fake_embedding_settings)
    monkeypatch.setattr("eap_api.knowledge_engine.require_embedding", noop_require_embedding)

    snapshot = asyncio.run(
        freeze_models(
            cast(Any, object()),
            Settings(),
            {"embedding_model_id": "embed-model-1", "analysis_model_id": None},
            publishing=True,
        )
    )
    assert snapshot == {"embedding_model_id": "embed-model-1", "embedding_model_version": 3}


def test_knowledge_worker_publish_indexes_postgresql_in_batches_without_rag_or_analysis(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class _PublishConn:
        def __init__(self) -> None:
            self.inserted_chunks: list[tuple[Any, ...]] = []
            self.activated_doc: tuple[Any, ...] | None = None
            self.completed_progress: list[int] = []
            self.in_transaction = False
            self.transactional_ops: list[str] = []
            self.executed_sql: list[str] = []

        async def execute(self, query: str, params: tuple[Any, ...] = ()) -> _FakeKnowledgeCursor:
            norm = " ".join(query.split())
            self.executed_sql.append(norm)
            if self.in_transaction:
                self.transactional_ops.append(norm.split()[0])
            if norm.startswith("SELECT d.*,k.enabled AS base_enabled"):
                return _FakeKnowledgeCursor(
                    [
                        {
                            "id": "doc-1",
                            "tenant_id": "t-1",
                            "knowledge_base_id": "kb-1",
                            "status": "ready",
                            "current_version": 2,
                            "base_enabled": True,
                            "vision_model_id": None,
                            "embedding_model_id": "embed-1",
                            "chunking_config": {},
                            "keyword_number": 8,
                            "version_storage_key": "tenants/t-1/doc-1/v2/source",
                            "media_type": PDF_MEDIA_TYPE,
                            "original_filename": "manual.pdf",
                        }
                    ]
                )
            if norm.startswith("UPDATE knowledge_index_jobs SET status='running'"):
                return _FakeKnowledgeCursor([])
            if norm.startswith("UPDATE knowledge_index_jobs SET completed_chunks=%s"):
                self.completed_progress.append(int(params[0]))
                return _FakeKnowledgeCursor([])
            if norm.startswith("SELECT enabled FROM knowledge_bases"):
                return _FakeKnowledgeCursor([{"enabled": True}])
            if norm.startswith("SELECT status,current_version FROM knowledge_documents"):
                return _FakeKnowledgeCursor([{"status": "ready", "current_version": 2}])
            if norm.startswith("SELECT revision,status FROM knowledge_document_drafts"):
                return _FakeKnowledgeCursor([{"revision": 4, "status": "publishing"}])
            if norm.startswith("DELETE FROM knowledge_chunks"):
                return _FakeKnowledgeCursor([])
            if norm.startswith("INSERT INTO knowledge_chunks"):
                self.inserted_chunks.append(params)
                return _FakeKnowledgeCursor([])
            if norm.startswith("UPDATE knowledge_documents SET active_index_job_id=%s"):
                self.activated_doc = params
                return _FakeKnowledgeCursor([])
            if norm.startswith(
                (
                    "UPDATE knowledge_index_jobs SET status='succeeded'",
                    "UPDATE knowledge_document_drafts SET status='published'",
                    "UPDATE knowledge_processing_jobs SET status='succeeded'",
                )
            ):
                return _FakeKnowledgeCursor([])
            raise AssertionError(f"Unexpected SQL in publish() test: {norm}")

        @asynccontextmanager
        async def transaction(self) -> AsyncGenerator[_PublishConn, None]:
            self.in_transaction = True
            try:
                yield self
            finally:
                self.in_transaction = False

    class _PublishPool:
        def __init__(self, conn: _PublishConn) -> None:
            self._conn = conn

        @asynccontextmanager
        async def connection(self) -> AsyncGenerator[_PublishConn, None]:
            yield self._conn

    class _PublishStore:
        def __init__(self, conn: _PublishConn) -> None:
            self.pool = _PublishPool(conn)

    embed_batches: list[list[str]] = []

    async def fake_embedding_settings(
        _conn: Any, settings: Settings, _model_id: str | None, _version: int | None = None
    ) -> tuple[Settings, int]:
        return settings, 1

    async def fake_embed(_settings: Settings, texts: list[str]) -> list[list[float]]:
        embed_batches.append(list(texts))
        return [[0.1, 0.2, 0.3] for _ in texts]

    async def forbid_call_engine(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
        raise AssertionError("call_engine must not be called in publish()")

    def noop_require_embedding(_settings: Settings) -> None:
        return

    monkeypatch.setattr("eap_api.knowledge_processing.BATCH_SIZE", 2)
    monkeypatch.setattr("eap_api.knowledge_processing.embedding_settings", fake_embedding_settings)
    monkeypatch.setattr("eap_api.knowledge_processing.require_embedding", noop_require_embedding)
    monkeypatch.setattr("eap_api.knowledge_processing.embed", fake_embed)
    monkeypatch.setattr("eap_api.knowledge_engine.call_engine", forbid_call_engine)

    conn = _PublishConn()
    worker = KnowledgeProcessingWorker(cast(ChatStore, _PublishStore(conn)), Settings())
    publish_job: dict[str, Any] = {
        "id": "job-pub-1",
        "kind": "publish",
        "tenant_id": "t-1",
        "document_id": "doc-1",
        "document_version": 2,
        "payload": {
            "revision": 4,
            "keyword_number": 6,
            "models": {"embedding_model_id": "embed-1", "embedding_model_version": 1},
            "chunks": [
                {"id": "c-1", "heading": "主轴报警", "content": "出现 ERR-409 时检查主轴冷却。"},
                {"id": "c-2", "heading": "备件型号", "content": "更换 SP-FL40U 滤芯并复位。"},
                {"id": "c-3", "heading": "验收标准", "content": "记录 186,500.00 小时寿命。"},
            ],
        },
    }

    asyncio.run(worker.publish(publish_job))

    assert [len(batch) for batch in embed_batches] == [2, 1]
    assert conn.completed_progress == [2, 3]
    assert len(conn.inserted_chunks) == 3
    # Verify embedding, keywords, and search_tsv tokens (head_toks, body_toks, code_toks) are written.
    first = conn.inserted_chunks[0]
    assert first[9] == "[0.1,0.2,0.3]"
    assert first[10]  # keywords list
    assert "主轴" in first[11]  # heading_prose
    assert "冷却" in first[12]  # body_prose
    assert "err-409" in first[13]  # intact_codes
    assert conn.activated_doc == ("job-pub-1", 2, "t-1", "doc-1")
    assert "INSERT" in conn.transactional_ops and "UPDATE" in conn.transactional_ops
    assert any(
        sql.startswith("UPDATE knowledge_documents SET active_index_job_id=%s")
        and "last_error=NULL" in sql
        for sql in conn.executed_sql
    )
    assert any(
        sql.startswith("UPDATE knowledge_document_drafts SET status='published'")
        and "error_message=NULL" in sql
        for sql in conn.executed_sql
    )


def test_migration_0049_cleanup_lightrag_indexes_metadata() -> None:
    from eap_api.knowledge_config import ENGINE_UPGRADE_NOTICE

    migration_path = (
        Path(__file__).resolve().parents[1]
        / "migrations"
        / "versions"
        / "0049_cleanup_lightrag_indexes.py"
    )
    spec = importlib.util.spec_from_file_location("migration_0049", migration_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    assert module.revision == "0049_cleanup_lightrag_indexes"
    assert module.down_revision == "0048_knowledge_pg_unified_search"
    assert module.ENGINE_UPGRADE_NOTICE == ENGINE_UPGRADE_NOTICE
