import json
from pathlib import Path

from docx import Document

from eap_rag.parse_cli import parse


def test_parse_docx_extracts_single_table_without_duplicate_text_elements(tmp_path: Path) -> None:
    source = tmp_path / "manual.docx"
    destination = tmp_path / "parsed"

    doc = Document()
    doc.add_heading("设备点检操作规范", level=1)
    doc.add_paragraph("开机前须核对主轴与液压参数。")

    headers = ["编号", "检查项目", "标准范围", "点检频次", "责任人"]
    rows_data = [
        ["CHK-01", "主轴温度", "20-45℃", "每班一次", "操作员"],
        ["CHK-02", "液压油位", "1/2-3/4", "每日一次", "保全员"],
    ]
    table = doc.add_table(rows=3, cols=5)
    for col_idx, text in enumerate(headers):
        table.cell(0, col_idx).text = text
    for row_idx, row_values in enumerate(rows_data, start=1):
        for col_idx, text in enumerate(row_values):
            table.cell(row_idx, col_idx).text = text
    doc.save(str(source))

    parse(
        source,
        destination,
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )

    parsed = json.loads((destination / "parsed.json").read_text(encoding="utf-8"))
    elements = parsed["elements"]
    tables = [element for element in elements if element["kind"] == "table"]
    texts = [element for element in elements if element["kind"] == "text"]

    assert len(tables) == 1
    assert tables[0]["rows"] == [headers, *rows_data]

    table_cells = {cell for row in [headers, *rows_data] for cell in row}
    assert all(element["content"].strip() not in table_cells for element in texts)
    assert any("设备点检操作规范" in element["content"] for element in texts)
    assert any("开机前须核对主轴与液压参数。" in element["content"] for element in texts)
