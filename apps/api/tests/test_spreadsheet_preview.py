"""Unit and route tests for multi-sheet XLSX preview and incremental edit context."""

from __future__ import annotations

import asyncio
import io
import json
import zipfile
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from eap_api.artifact_service import (
    ArtifactService,
    _load_source_artifact_context,  # pyright: ignore[reportPrivateUsage]
)
from eap_api.attachment_service import AttachmentService
from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.identity import Principal
from eap_api.identity_auth import get_principal
from eap_api.main import create_app
from eap_api.sandbox_service import SandboxService
from eap_api.spreadsheet_preview import (
    MAX_SPREADSHEET_PREVIEW_BYTES,
    XLSX_MEDIA_TYPE,
    build_spreadsheet_preview,
)
from eap_api.store import Identity

_XLSX_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def _build_xlsx(entries: dict[str, str | bytes]) -> bytes:
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as archive:
        for name, value in entries.items():
            archive.writestr(name, value)
    return stream.getvalue()


def _sample_multi_sheet_xlsx() -> bytes:
    workbook_xml = (
        f'<workbook xmlns="{_XLSX_NS}" xmlns:r="{_REL_NS}">'
        "<sheets>"
        '<sheet name="销售汇总" sheetId="1" r:id="rId1"/>'
        '<sheet name="隐藏表" sheetId="2" state="hidden" r:id="rId2"/>'
        '<sheet name="明细表" sheetId="3" r:id="rId3"/>'
        "</sheets>"
        "</workbook>"
    )
    rels_xml = (
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        f'<Relationship Id="rId1" Type="{_REL_NS}/worksheet" Target="worksheets/sheet1.xml"/>'
        f'<Relationship Id="rId2" Type="{_REL_NS}/worksheet" Target="worksheets/sheet2.xml"/>'
        f'<Relationship Id="rId3" Type="{_REL_NS}/worksheet" Target="worksheets/sheet3.xml"/>'
        "</Relationships>"
    )
    shared_strings_xml = (
        f'<sst xmlns="{_XLSX_NS}" count="2" uniqueCount="2">'
        "<si><t>标题合并</t></si>"
        "<si><t>华东区</t></si>"
        "</sst>"
    )
    styles_xml = (
        f'<styleSheet xmlns="{_XLSX_NS}">'
        '<numFmts count="1">'
        '<numFmt numFmtId="164" formatCode="¥#,##0.00"/>'
        "</numFmts>"
        '<cellXfs count="5">'
        '<xf numFmtId="0"/>'
        '<xf numFmtId="14"/>'
        '<xf numFmtId="10"/>'
        '<xf numFmtId="4"/>'
        '<xf numFmtId="164"/>'
        "</cellXfs>"
        "</styleSheet>"
    )
    sheet1_xml = (
        f'<worksheet xmlns="{_XLSX_NS}">'
        "<sheetData>"
        '<row r="1">'
        '<c r="A1" t="s"><v>0</v></c>'
        "</row>"
        '<row r="2">'
        '<c r="A2" t="s"><v>1</v></c>'
        '<c r="B2" t="inlineStr"><is><t>Q4 营收</t></is></c>'
        '<c r="C2" s="1"><v>46383</v></c>'
        "</row>"
        '<row r="3">'
        '<c r="A3" s="3"><v>12345.6</v></c>'
        '<c r="B3" s="2"><f>B2/100</f><v>0.256</v></c>'
        '<c r="C3" t="e"><v>#DIV/0!</v></c>'
        "</row>"
        "</sheetData>"
        '<mergeCells count="1"><mergeCell ref="A1:C1"/></mergeCells>'
        "</worksheet>"
    )
    sheet2_xml = f'<worksheet xmlns="{_XLSX_NS}"><sheetData/></worksheet>'
    sheet3_xml = (
        f'<worksheet xmlns="{_XLSX_NS}">'
        "<sheetData>"
        '<row r="1">'
        '<c r="A1" t="inlineStr"><is><t>单价</t></is></c>'
        '<c r="B1" s="4"><v>88.5</v></c>'
        "</row>"
        "</sheetData>"
        "</worksheet>"
    )
    return _build_xlsx(
        {
            "[Content_Types].xml": "<Types/>",
            "xl/workbook.xml": workbook_xml,
            "xl/_rels/workbook.xml.rels": rels_xml,
            "xl/sharedStrings.xml": shared_strings_xml,
            "xl/styles.xml": styles_xml,
            "xl/worksheets/sheet1.xml": sheet1_xml,
            "xl/worksheets/sheet2.xml": sheet2_xml,
            "xl/worksheets/sheet3.xml": sheet3_xml,
        }
    )


def _sample_docx_bytes() -> bytes:
    return _build_xlsx(
        {
            "[Content_Types].xml": "<Types/>",
            "word/document.xml": "<document/>",
        }
    )


def test_build_spreadsheet_preview_parses_multi_sheet_formats_formulas_errors_and_merges() -> None:
    preview = build_spreadsheet_preview(_sample_multi_sheet_xlsx(), "经营分析.xlsx")

    assert preview.filename == "经营分析.xlsx"
    assert preview.sheet_count == 2
    assert preview.sheets_truncated is False
    assert [sheet.name for sheet in preview.sheets] == ["销售汇总", "明细表"]

    sheet1 = preview.sheets[0]
    assert sheet1.columns == ["A", "B", "C"]
    assert sheet1.total_rows == 3
    assert sheet1.total_cols == 3

    # Row 1: A1:C1 merged -> col_span=3 on A1, B1 and C1 hidden
    a1, b1, c1 = sheet1.rows[0].cells
    assert a1.value == "标题合并"
    assert a1.col_span == 3
    assert a1.row_span == 1
    assert a1.hidden is False
    assert b1.hidden is True
    assert c1.hidden is True

    # Row 2: sharedString + inlineStr + Excel date serial 46383
    a2, b2, c2 = sheet1.rows[1].cells
    assert a2.value == "华东区"
    assert a2.align == "left"
    assert b2.value == "Q4 营收"
    assert c2.value == "2026-12-27"
    assert c2.align == "left"

    # Row 3: formatted number + formula percentage + error cell
    a3, b3, c3 = sheet1.rows[2].cells
    assert a3.value == "12,345.60"
    assert a3.align == "right"
    assert b3.formula == "B2/100"
    assert b3.value == "25.60%"
    assert b3.align == "right"
    assert c3.is_error is True
    assert c3.value == "#DIV/0!"
    assert c3.align == "center"

    # Second visible sheet: custom currency format
    sheet2 = preview.sheets[1]
    assert sheet2.rows[0].cells[0].value == "单价"
    assert sheet2.rows[0].cells[1].value == "¥88.50"
    assert sheet2.rows[0].cells[1].align == "right"


def test_build_spreadsheet_preview_rejects_invalid_and_hostile_inputs() -> None:
    with pytest.raises(ControlError) as empty_exc:
        build_spreadsheet_preview(b"", "empty.xlsx")
    assert empty_exc.value.status == 422
    assert empty_exc.value.code == "spreadsheet_preview_invalid"

    with pytest.raises(ControlError) as large_exc:
        build_spreadsheet_preview(b"x" * (MAX_SPREADSHEET_PREVIEW_BYTES + 1), "huge.xlsx")
    assert large_exc.value.status == 413
    assert large_exc.value.code == "spreadsheet_preview_too_large"

    with pytest.raises(ControlError) as non_zip_exc:
        build_spreadsheet_preview(b"not-a-zip-payload", "bad.xlsx")
    assert non_zip_exc.value.status == 422
    assert non_zip_exc.value.code == "spreadsheet_preview_invalid"

    missing_wb = _build_xlsx({"[Content_Types].xml": "<Types/>"})
    with pytest.raises(ControlError) as missing_wb_exc:
        build_spreadsheet_preview(missing_wb, "missing-wb.xlsx")
    assert missing_wb_exc.value.status == 422
    assert missing_wb_exc.value.code == "spreadsheet_preview_invalid"

    xxe_xlsx = _build_xlsx(
        {
            "[Content_Types].xml": "<Types/>",
            "xl/workbook.xml": (
                '<!DOCTYPE workbook [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>'
                f'<workbook xmlns="{_XLSX_NS}"><sheets>'
                '<sheet name="S1" sheetId="1"/>'
                "</sheets></workbook>"
            ),
            "xl/worksheets/sheet1.xml": f'<worksheet xmlns="{_XLSX_NS}"><sheetData/></worksheet>',
        }
    )
    with pytest.raises(ControlError) as xxe_exc:
        build_spreadsheet_preview(xxe_xlsx, "xxe.xlsx")
    assert xxe_exc.value.status == 422
    assert xxe_exc.value.code == "spreadsheet_preview_invalid"


def test_load_source_artifact_context_reads_code_and_degrades_gracefully(tmp_path: Path) -> None:
    from eap_api.artifact_storage import ArtifactStorage

    storage = ArtifactStorage(str(tmp_path / "artifacts"))
    xlsx_bytes = _sample_multi_sheet_xlsx()

    v1_id = str(uuid4())
    asyncio.run(storage.write(v1_id, {"result.xlsx": xlsx_bytes}))
    code_none, summary_only = _load_source_artifact_context(storage, v1_id, "xlsx", xlsx_bytes)
    assert code_none is None
    assert "销售汇总" in summary_only
    assert "明细表" in summary_only

    v2_id = str(uuid4())
    saved_code = (
        "from openpyxl import Workbook\nwb = Workbook()\nwb.save('/work/output/result.xlsx')"
    )
    asyncio.run(
        storage.write(
            v2_id,
            {
                "result.xlsx": xlsx_bytes,
                "source_code.json": json.dumps({"language": "python", "code": saved_code}).encode(
                    "utf-8"
                ),
            },
        )
    )
    loaded_code, summary_with_code = _load_source_artifact_context(
        storage, v2_id, "xlsx", xlsx_bytes
    )
    assert loaded_code == saved_code
    assert "销售汇总" in summary_with_code


def test_spreadsheet_routes_serve_xlsx_and_reject_non_xlsx_with_415(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    owner = Principal(
        identity=Identity("tenant-a", "user-a"),
        username="alice",
        display_name="Alice",
        role_ids=frozenset(),
    )
    settings = Settings(environment="test", artifact_storage_dir=str(tmp_path / "artifacts"))
    xlsx_bytes = _sample_multi_sheet_xlsx()
    docx_bytes = _sample_docx_bytes()

    artifact_xlsx_id = str(uuid4())
    artifact_docx_id = str(uuid4())
    attachment_xlsx_id = str(uuid4())
    attachment_docx_id = str(uuid4())
    sandbox_xlsx_id = str(uuid4())
    sandbox_csv_id = str(uuid4())

    artifact_svc = ArtifactService(cast(Any, SimpleNamespace()), settings)
    attachment_svc = AttachmentService(cast(Any, SimpleNamespace()), settings)
    sandbox_svc = SandboxService(cast(Any, SimpleNamespace()), settings)

    asyncio.run(artifact_svc.storage.write(artifact_xlsx_id, {"result.xlsx": xlsx_bytes}))
    asyncio.run(artifact_svc.storage.write(artifact_docx_id, {"result.docx": docx_bytes}))
    asyncio.run(attachment_svc.storage.write(attachment_xlsx_id, "xlsx", xlsx_bytes))
    asyncio.run(attachment_svc.storage.write(attachment_docx_id, "docx", docx_bytes))
    asyncio.run(sandbox_svc.storage.write(sandbox_xlsx_id, "xlsx", xlsx_bytes))
    asyncio.run(sandbox_svc.storage.write(sandbox_csv_id, "csv", b"col1,col2\n1,2\n"))

    async def fake_artifact(target_id: str, _principal: Principal, **_kw: Any) -> dict[str, Any]:
        if target_id == artifact_xlsx_id:
            return {"id": artifact_xlsx_id, "format": "xlsx", "filename": "预算汇总.xlsx"}
        if target_id == artifact_docx_id:
            return {"id": artifact_docx_id, "format": "docx", "filename": "分析报告.docx"}
        raise ControlError(404, "artifact_not_found", "not found")

    async def fake_attachment(target_id: str, _principal: Principal) -> dict[str, Any]:
        if target_id == attachment_xlsx_id:
            return {
                "id": attachment_xlsx_id,
                "extension": "xlsx",
                "mime_type": XLSX_MEDIA_TYPE,
                "filename": "报价单.xlsx",
            }
        if target_id == attachment_docx_id:
            return {
                "id": attachment_docx_id,
                "extension": "docx",
                "mime_type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                "filename": "需求.docx",
            }
        raise ControlError(404, "attachment_not_found", "not found")

    async def fake_sandbox(target_id: str, _principal: Principal) -> dict[str, Any]:
        if target_id == sandbox_xlsx_id:
            return {
                "id": sandbox_xlsx_id,
                "extension": "xlsx",
                "mime_type": XLSX_MEDIA_TYPE,
                "filename": "清洗结果.xlsx",
            }
        if target_id == sandbox_csv_id:
            return {
                "id": sandbox_csv_id,
                "extension": "csv",
                "mime_type": "text/csv",
                "filename": "数据.csv",
            }
        raise ControlError(404, "sandbox_file_not_found", "not found")

    monkeypatch.setattr(artifact_svc, "artifact", fake_artifact)
    monkeypatch.setattr(attachment_svc, "authorize_file", fake_attachment)
    monkeypatch.setattr(sandbox_svc, "authorize_file", fake_sandbox)

    app = create_app(settings)
    app.dependency_overrides[get_principal] = lambda: owner
    with TestClient(app) as client:
        app.state.artifacts = artifact_svc
        app.state.attachments = attachment_svc
        app.state.sandbox = sandbox_svc

        # 1. Artifact /spreadsheet: 200 for xlsx, 415 for docx
        res_art = client.get(f"/api/v1/artifacts/{artifact_xlsx_id}/spreadsheet")
        assert res_art.status_code == 200
        assert res_art.headers.get("cache-control") == "no-store"
        body_art = res_art.json()
        assert body_art["filename"] == "预算汇总.xlsx"
        assert body_art["sheet_count"] == 2
        assert [s["name"] for s in body_art["sheets"]] == ["销售汇总", "明细表"]

        res_art_docx = client.get(f"/api/v1/artifacts/{artifact_docx_id}/spreadsheet")
        assert res_art_docx.status_code == 415
        assert res_art_docx.json()["error"]["code"] == "spreadsheet_preview_unsupported"

        # 2. Attachment /spreadsheet: 200 for xlsx, 415 for docx
        res_att = client.get(f"/api/v1/attachments/{attachment_xlsx_id}/spreadsheet")
        assert res_att.status_code == 200
        assert res_att.headers.get("cache-control") == "no-store"
        assert res_att.json()["filename"] == "报价单.xlsx"

        res_att_docx = client.get(f"/api/v1/attachments/{attachment_docx_id}/spreadsheet")
        assert res_att_docx.status_code == 415
        assert res_att_docx.json()["error"]["code"] == "spreadsheet_preview_unsupported"

        # 3. Sandbox /spreadsheet: 200 for xlsx, 415 for csv
        res_sbx = client.get(f"/api/v1/sandbox/files/{sandbox_xlsx_id}/spreadsheet")
        assert res_sbx.status_code == 200
        assert res_sbx.headers.get("cache-control") == "no-store"
        assert res_sbx.json()["filename"] == "清洗结果.xlsx"

        res_sbx_csv = client.get(f"/api/v1/sandbox/files/{sandbox_csv_id}/spreadsheet")
        assert res_sbx_csv.status_code == 415
        assert res_sbx_csv.json()["error"]["code"] == "spreadsheet_preview_unsupported"
