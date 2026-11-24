import asyncio
import zipfile
from io import BytesIO
from pathlib import Path

import pytest
from docx import Document
from pypdf import PdfWriter

from eap_api.control_errors import ControlError
from eap_api.knowledge_base import (
    DocumentMetadata,
    document_storage_key,
    extracted_storage_key,
    validate_document_type,
)
from eap_api.knowledge_parser import (
    MAX_DOCUMENT_BYTES,
    MAX_EXTRACTED_CHARS,
    PPTX_MEDIA_TYPE,
    XLSX_MEDIA_TYPE,
    parse_document,
)
from eap_api.knowledge_storage import KnowledgeStorage


def test_document_storage_key_is_server_owned_and_path_safe() -> None:
    assert (
        document_storage_key("demo-enterprise", "kb-1", "doc-1", 2)
        == "tenants/demo-enterprise/knowledge-bases/kb-1/documents/doc-1/v2/source"
    )
    with pytest.raises(ControlError, match="invalid_storage_scope"):
        document_storage_key("../tenant", "kb-1", "doc-1", 1)
    assert extracted_storage_key("source", "source", "source", 1) == (
        "tenants/source/knowledge-bases/source/documents/source/v1/extracted.txt"
    )


def test_document_metadata_and_supported_types() -> None:
    metadata = DocumentMetadata(
        title="MES 规范",
        original_filename="mes.md",
        media_type="text/markdown",
        size_bytes=12,
        sha256="a" * 64,
    )
    assert metadata.current_version == 1
    assert validate_document_type("application/pdf") == "application/pdf"
    assert validate_document_type(XLSX_MEDIA_TYPE) == XLSX_MEDIA_TYPE
    assert validate_document_type(PPTX_MEDIA_TYPE) == PPTX_MEDIA_TYPE
    with pytest.raises(ControlError, match="unsupported_document_type"):
        validate_document_type("application/zip")


def _minimal_xlsx_bytes() -> bytes:
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("[Content_Types].xml", "<Types/>")
        zf.writestr(
            "xl/workbook.xml",
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            '<sheets><sheet name="库存清单" sheetId="1" r:id="rId1"/></sheets></workbook>',
        )
        zf.writestr(
            "xl/_rels/workbook.xml.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        )
        zf.writestr(
            "xl/sharedStrings.xml",
            '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            "<si><t>备件</t></si><si><t>数量</t></si><si><t>轴承</t></si></sst>",
        )
        zf.writestr(
            "xl/worksheets/sheet1.xml",
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            "<sheetData>"
            '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
            '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>12</v></c></row>'
            "</sheetData></worksheet>",
        )
    return buf.getvalue()


def _minimal_pptx_bytes() -> bytes:
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("[Content_Types].xml", "<Types/>")
        zf.writestr("ppt/presentation.xml", "<presentation/>")
        zf.writestr(
            "ppt/slides/slide1.xml",
            '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
            "<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>设备点检规范</a:t></a:r></a:p>"
            "</p:txBody></p:sp></p:spTree></p:cSld></p:sld>",
        )
        zf.writestr(
            "ppt/notesSlides/notesSlide1.xml",
            '<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
            "<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>重点关注主轴温升</a:t></a:r></a:p>"
            "</p:txBody></p:sp></p:spTree></p:cSld></p:notes>",
        )
    return buf.getvalue()


def test_parse_xlsx_and_pptx_documents() -> None:
    xlsx_parsed = parse_document("parts.xlsx", XLSX_MEDIA_TYPE, _minimal_xlsx_bytes())
    assert xlsx_parsed.media_type == XLSX_MEDIA_TYPE
    assert xlsx_parsed.page_count == 1
    assert "## 工作表：库存清单" in xlsx_parsed.text
    assert "| 轴承 | 12 |" in xlsx_parsed.text

    pptx_parsed = parse_document("deck.pptx", PPTX_MEDIA_TYPE, _minimal_pptx_bytes())
    assert pptx_parsed.media_type == PPTX_MEDIA_TYPE
    assert pptx_parsed.page_count == 1
    assert "设备点检规范" in pptx_parsed.text
    assert "备注：重点关注主轴温升" in pptx_parsed.text


def test_parse_text_and_docx_documents() -> None:
    assert parse_document("manual.txt", "text/plain", "纯文本内容".encode()).text == "纯文本内容"
    assert (
        parse_document("manual.md", "text/markdown", "# Markdown\n\n内容".encode()).text
        == "# Markdown\n\n内容"
    )
    document = Document()
    document.add_paragraph("DOCX 内容")
    table = document.add_table(rows=1, cols=2)
    table.cell(0, 0).text = "计划"
    table.cell(0, 1).text = "500"
    document.add_paragraph("已完成 320")
    buffer = BytesIO()
    document.save(buffer)
    assert (
        parse_document(
            "manual.docx",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            buffer.getvalue(),
        ).text
        == "DOCX 内容\n\n计划 | 500\n\n已完成 320"
    )


def test_parse_pdf_and_reject_mismatched_documents() -> None:
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
        b"<< /Length 49 >>\nstream\nBT /F1 12 Tf 72 720 Td (PDF parser text) Tj ET\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    pdf = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for index, obj in enumerate(objects, 1):
        offsets.append(len(pdf))
        pdf.extend(f"{index} 0 obj\n".encode())
        pdf.extend(obj)
        pdf.extend(b"\nendobj\n")
    xref = len(pdf)
    pdf.extend(f"xref\n0 {len(objects) + 1}\n".encode())
    pdf.extend(b"0000000000 65535 f \n")
    for offset in offsets[1:]:
        pdf.extend(f"{offset:010d} 00000 n \n".encode())
    pdf.extend(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    )
    parsed = parse_document("manual.pdf", "application/pdf", bytes(pdf))
    assert parsed.text == "PDF parser text" and parsed.page_count == 1
    with pytest.raises(ControlError, match="document_extension_mismatch"):
        parse_document("manual.pdf", "text/plain", b"text")


def test_reject_pdf_without_text_and_encrypted_pdf() -> None:
    writer = PdfWriter()
    writer.add_blank_page(width=300, height=300)
    buffer = BytesIO()
    writer.write(buffer)
    with pytest.raises(ControlError, match="document_no_text"):
        parse_document("scan.pdf", "application/pdf", buffer.getvalue())
    writer.encrypt("test-password")
    buffer = BytesIO()
    writer.write(buffer)
    with pytest.raises(ControlError, match="document_encrypted"):
        parse_document("locked.pdf", "application/pdf", buffer.getvalue())


@pytest.mark.parametrize(
    "extension,media_type",
    [
        ("pdf", "application/pdf"),
        ("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    ],
)
def test_reject_corrupt_documents(extension: str, media_type: str) -> None:
    with pytest.raises(ControlError, match="document_parse_failed"):
        parse_document(f"broken.{extension}", media_type, b"not a document")


def test_reject_empty_oversize_and_invalid_text() -> None:
    cases = [
        (b"", "document_empty"),
        (b"x" * (MAX_DOCUMENT_BYTES + 1), "document_upload_too_large"),
        (b"x" * (MAX_EXTRACTED_CHARS + 1), "document_text_too_large"),
        (b" \n\t", "document_no_text"),
        (b"\xff", "document_encoding_invalid"),
        (b"hello\x00", "document_encoding_invalid"),
    ]
    for data, error_code in cases:
        with pytest.raises(ControlError, match=error_code):
            parse_document("manual.txt", "text/plain", data)


def test_knowledge_storage_writes_inside_root(tmp_path: Path) -> None:
    storage = KnowledgeStorage(str(tmp_path))
    asyncio.run(storage.write("tenants/demo/source.txt", b"content"))
    assert (tmp_path / "tenants/demo/source.txt").read_bytes() == b"content"
    with pytest.raises(ControlError, match="invalid_storage_scope"):
        storage.path_for("../outside")


def test_document_cleanup_preserves_siblings_and_rejects_invalid_scopes(tmp_path: Path) -> None:
    storage = KnowledgeStorage(str(tmp_path))
    deleted = document_storage_key("tenant", "kb", "removed", 1)
    retained = document_storage_key("tenant", "kb", "retained", 1)
    asyncio.run(storage.write(deleted, b"old"))
    asyncio.run(storage.write(retained, b"keep"))
    asyncio.run(storage.remove_document("tenant", "kb", "removed"))
    asyncio.run(storage.remove_document("tenant", "kb", "removed"))
    assert not (tmp_path / deleted).exists()
    assert (tmp_path / retained).read_bytes() == b"keep"
    for scope in ("", "..", "a/b", "C:\\", "../tenant"):
        with pytest.raises(ControlError, match="invalid_storage_scope"):
            asyncio.run(storage.remove_document(scope, "kb", "retained"))
    assert (tmp_path / retained).exists()
