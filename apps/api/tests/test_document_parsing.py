"""Unit tests for the unified pluggable document parsing package."""

from __future__ import annotations

import asyncio
import io
import json
import zipfile
from pathlib import Path
from typing import Any

import httpx
import pytest
from docx import Document
from docx.shared import Inches
from PIL import Image, ImageDraw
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
    run_parse_subprocess,
)
from eap_api.document_parsing.pdf_native import (
    _should_merge_cross_page_table,  # pyright: ignore[reportPrivateUsage]
)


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
