"""Security and lifecycle boundaries of managed Office jobs, without a model key."""

import asyncio
import hashlib
import io
import json
import stat
import zipfile
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from langchain_core.messages import ToolMessage
from langgraph.prebuilt.tool_node import ToolCallRequest
from pydantic import ValidationError
from pypdf import PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, NameObject, TextStringObject

from eap_api.agent_runtime import AllowedToolsMiddleware
from eap_api.artifact_contract import OfficeInput, artifact_call_id, job_receipt, office_tools
from eap_api.artifact_service import (
    INCREMENTAL_EDIT_GUIDANCE,
    RESOURCE_ROOT,
    ArtifactService,
    artifact_filename,
    extract_code,
)
from eap_api.artifact_storage import ArtifactStorage, validate_office, validate_outputs
from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.control_tools import builtin_spec
from eap_api.events import event_sink
from eap_api.run_manager import RunManager
from eap_api.run_store import tool_event_data
from eap_api.store import Identity


def package(extension: str, extra: dict[str, str] | None = None) -> bytes:
    stream = io.BytesIO()
    main = {"docx": "word/document.xml", "xlsx": "xl/workbook.xml", "pptx": "ppt/presentation.xml"}[
        extension
    ]
    with zipfile.ZipFile(stream, "w") as archive:
        for name, value in {
            "[Content_Types].xml": "<Types/>",
            main: "<root/>",
            **(extra or {}),
        }.items():
            archive.writestr(name, value)
    return stream.getvalue()


def test_builtin_creation_has_object_schema() -> None:
    for tool in office_tools():
        spec = builtin_spec(tool)
        assert spec.input_schema["type"] == "object"
        assert "tenant_id" not in spec.input_schema["properties"]
        assert "code" not in spec.input_schema["properties"]
        assert "image" not in spec.input_schema["properties"]


@pytest.mark.parametrize(
    ("title", "format", "expected"),
    [
        ("通知（通用草稿） .docx", "docx", "通知（通用草稿）"),
        ("草稿 .DOCX", "docx", "草稿"),
        ("季度报告  汇总", "xlsx", "季度报告 汇总"),
        ("report<1>:final", "pdf", "report_1__final"),
        (" . ", "pptx", "文件"),
    ],
)
def test_artifact_filename_keeps_names_readable(title: str, format: str, expected: str) -> None:
    assert artifact_filename(title, format) == expected


def test_file_key_defaults_to_one_delivery_and_supports_explicit_multiple_files() -> None:
    assert OfficeInput(title="报告", instructions="示例").file_key == "main"
    assert (
        OfficeInput(title="附件", instructions="示例", file_key="appendix-2").file_key
        == "appendix-2"
    )
    for key in ("", "../other", "a" * 65):
        with pytest.raises(ValidationError):
            OfficeInput(title="报告", instructions="示例", file_key=key)


def test_managed_tool_runs_under_guard_and_receipt_never_claims_file_success() -> None:
    async def check() -> None:
        captured: list[tuple[str, dict[str, Any]]] = []
        guarded = False
        job_id = str(uuid4())

        async def guard() -> None:
            nonlocal guarded
            guarded = True

        async def submit(name: str, payload: OfficeInput, call_id: str) -> dict[str, Any]:
            assert guarded and name == "create_document" and call_id == "call"
            assert payload.title == "报告"
            return {"job_id": job_id, "status": "queued"}

        async def sink(kind: str, data: dict[str, Any]) -> None:
            captured.append((kind, data))

        tool = office_tools(submit)[0]
        middleware = AllowedToolsMiddleware([tool], guard=guard)
        call = {
            "id": "call",
            "type": "tool_call",
            "name": tool.name,
            "args": {"title": "报告", "instructions": "示例"},
        }
        request = ToolCallRequest(
            tool_call=cast(Any, call), tool=tool, state={}, runtime=cast(Any, None)
        )

        async def handler(request: ToolCallRequest) -> ToolMessage:
            return ToolMessage(
                content=await tool.ainvoke(request.tool_call["args"]), tool_call_id="call"
            )

        token = event_sink.set(sink)
        try:
            await middleware.awrap_tool_call(request, handler)
        finally:
            event_sink.reset(token)
        assert artifact_call_id.get() is None
        assert [kind for kind, _ in captured] == ["tool.started", "tool.completed"]
        assert captured[-1][1]["artifact_job"] == {"job_id": job_id, "status": "queued"}
        assert "artifacts" not in captured[-1][1]

    asyncio.run(check())


def test_job_receipt_filters_arbitrary_urls_and_replay_preserves_only_valid_metadata() -> None:
    job_id = str(uuid4())
    receipt = {"job_id": job_id, "status": "queued", "download_url": "file:///etc/passwd"}
    assert job_receipt(receipt) == {"job_id": job_id, "status": "queued"}
    assert job_receipt({**receipt, "job_id": "../../other"}) is None
    assert job_receipt({**receipt, "status": "succeeded"}) is None
    data = tool_event_data("tool.completed", {"name": "create_document", "artifact_job": receipt})
    assert data["artifact_job"] == {"job_id": job_id, "status": "queued"}
    assert "artifact_job" not in tool_event_data(
        "tool.failed", {"name": "create_document", "artifact_job": receipt}
    )


@pytest.mark.parametrize("extension", ["docx", "xlsx", "pptx"])
def test_office_packages_require_the_claimed_format(extension: str) -> None:
    assert validate_office(package(extension), cast(Any, extension)) == {"formula_count": 0}
    with pytest.raises(ValueError):
        validate_office(package(extension), "xlsx" if extension != "xlsx" else "pptx")


@pytest.mark.parametrize(
    "name,value",
    [
        ("../escape.xml", "<root/>"),
        ("word/vbaProject.bin", "malicious"),
        ("word/activeX/activeX1.xml", "<root/>"),
        ("word/document.xml", '<!DOCTYPE r [<!ENTITY x "x">]><r>&x;</r>'),
        (
            "word/_rels/document.xml.rels",
            '<Relationships><Relationship Type="image" TargetMode="External" Target="file:///etc/passwd"/></Relationships>',
        ),
        ("payload.html", "<script>alert(1)</script>"),
    ],
)
def test_hostile_office_outputs_are_rejected(name: str, value: str) -> None:
    with pytest.raises(ValueError):
        validate_office(package("docx", {name: value}), "docx")


def test_formula_cache_and_error_checks() -> None:
    prefix = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row>'
    suffix = "</row></sheetData></worksheet>"
    for value in ["<c><f>SUM(A1:A2)</f></c>", '<c t="e"><v>#REF!</v></c>']:
        with pytest.raises(ValueError):
            validate_office(
                package("xlsx", {"xl/worksheets/sheet1.xml": prefix + value + suffix}), "xlsx"
            )
    good = "<c><f>SUM(A1:A2)</f><v>60</v></c>"
    assert (
        validate_office(
            package("xlsx", {"xl/worksheets/sheet1.xml": prefix + good + suffix}), "xlsx"
        )["formula_count"]
        == 1
    )


@pytest.mark.parametrize(
    "formula",
    [
        "WEBSERVICE(&quot;https://example.com&quot;)",
        "'[external.xlsx]Sheet1'!A1",
        "cmd|' /C calc'!A0",
    ],
)
def test_active_formulas_are_rejected(formula: str) -> None:
    sheet = (
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f"<sheetData><row><c><f>{formula}</f><v>60</v></c></row></sheetData></worksheet>"
    )
    with pytest.raises(ValueError, match="External or executable"):
        validate_office(package("xlsx", {"xl/worksheets/sheet1.xml": sheet}), "xlsx")


def test_word_active_fields_are_rejected() -> None:
    xml = (
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        "<w:body><w:p><w:instrText>DDEAUTO cmd </w:instrText>"
        "<w:instrText>/c calc</w:instrText></w:p></w:body></w:document>"
    )
    with pytest.raises(ValueError, match="External or executable"):
        validate_office(package("docx", {"word/document.xml": xml}), "docx")


@pytest.mark.parametrize("scripted", [False, True])
def test_preview_allows_page_navigation_and_rejects_pdf_javascript(scripted: bool) -> None:
    writer = PdfWriter()
    page = writer.add_blank_page(width=100, height=100)
    assert page.indirect_reference is not None
    writer.root_object[NameObject("/OpenAction")] = (
        DictionaryObject(
            {
                NameObject("/S"): NameObject("/JavaScript"),
                NameObject("/JS"): TextStringObject("app.alert('untrusted');"),
            }
        )
        if scripted
        else ArrayObject([page.indirect_reference, NameObject("/Fit")])
    )
    output = io.BytesIO()
    writer.write(output)
    files = {
        "result.docx": package("docx"),
        "result.pdf": output.getvalue(),
        "thumbnail.png": b"\x89PNG\r\n\x1a\n",
    }
    if scripted:
        with pytest.raises(ValueError, match="Active PDF"):
            validate_outputs(files, "docx")
    else:
        assert validate_outputs(files, "docx")["preview_pages"] == 1


def test_presentation_text_collision_requests_repair_without_rejecting_background() -> None:
    # Regression for the live model's rate placed over the remaining-quantity box.
    def slide(second_y: int) -> str:
        return (
            '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>'
            '<p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="500" cy="500"/>'
            "</a:xfrm></p:spPr></p:sp>"
            + "".join(
                '<p:sp><p:spPr><a:xfrm><a:off x="0" y="' + str(y) + '"/>'
                '<a:ext cx="200" cy="100"/></a:xfrm></p:spPr><p:txBody>'
                "<a:p><a:r><a:t>" + text + "</a:t></a:r></a:p></p:txBody></p:sp>"
                for y, text in [(0, "180"), (second_y, "64%")]
            )
            + "</p:spTree></p:cSld></p:sld>"
        )

    with pytest.raises(ValueError, match="Overlapping text boxes"):
        validate_office(package("pptx", {"ppt/slides/slide1.xml": slide(40)}), "pptx")
    validate_office(package("pptx", {"ppt/slides/slide1.xml": slide(150)}), "pptx")


def test_symlink_in_office_package_is_rejected() -> None:
    stream = io.BytesIO(package("docx"))
    with zipfile.ZipFile(stream, "a") as archive:
        entry = zipfile.ZipInfo("word/linked")
        entry.external_attr = (stat.S_IFLNK | 0o777) << 16
        archive.writestr(entry, "/etc/passwd")
    with pytest.raises(ValueError):
        validate_office(stream.getvalue(), "docx")


def test_file_versions_cannot_be_overwritten_and_paths_cannot_escape(tmp_path: Path) -> None:
    async def check() -> None:
        storage = ArtifactStorage(str(tmp_path / "artifacts"))
        artifact_id = str(uuid4())
        await storage.write(artifact_id, {"result.docx": b"first"})
        with pytest.raises(FileExistsError):
            await storage.write(artifact_id, {"result.docx": b"replaced"})
        assert storage.file(artifact_id, "result.docx").read_bytes() == b"first"
        with pytest.raises(ValueError):
            storage.directory("../../outside")
        with pytest.raises(ControlError):
            storage.file(artifact_id, "../outside")
        await storage.remove(artifact_id)
        assert not (storage.root / artifact_id).exists()

    asyncio.run(check())


def test_internal_resources_are_pinned_unmodified_and_have_licenses() -> None:
    manifest = json.loads((RESOURCE_ROOT / "upstream.json").read_text(encoding="utf-8-sig"))
    assert len(manifest["commit"]) == 40
    for item in manifest["files"]:
        assert (
            hashlib.sha256((RESOURCE_ROOT / item["path"]).read_bytes()).hexdigest()
            == item["sha256"]
        )
    for extension in ("docx", "xlsx", "pptx"):
        assert "Apache License" in (RESOURCE_ROOT / extension / "LICENSE.txt").read_text()


def test_model_code_needs_one_bounded_program() -> None:
    assert extract_code('```python\nprint("x")\n```') == ("python", 'print("x")')
    with pytest.raises(ValueError):
        extract_code("I generated a file: /host/result.docx")
    with pytest.raises(ValueError):
        extract_code("```bash\nrm -rf /\n```")


@pytest.mark.parametrize("office_format", ["docx", "xlsx", "pptx"])
@pytest.mark.parametrize("recovers", [True, False])
def test_office_artifacts_retry_truncated_code_across_all_formats(
    monkeypatch: pytest.MonkeyPatch, office_format: str, recovers: bool
) -> None:
    async def check() -> None:
        @asynccontextmanager
        async def connection() -> AsyncGenerator[SimpleNamespace]:
            yield SimpleNamespace(execute=AsyncMock())

        store = cast(Any, SimpleNamespace(pool=SimpleNamespace(connection=connection)))
        provider = cast(Any, SimpleNamespace(execute=AsyncMock(), cancel=AsyncMock()))
        svc = ArtifactService(store, Settings(), provider)
        settings = SimpleNamespace(model_copy=Mock(return_value=object()))
        limit = ControlError(422, "artifact_code_output_limit", "输出截断")
        code = AsyncMock(side_effect=[limit, ("python", "complete code")] if recovers else limit)
        state, persist = AsyncMock(), AsyncMock()
        monkeypatch.setattr(svc, "model", AsyncMock(return_value=settings))
        monkeypatch.setattr(svc, "state", state)
        monkeypatch.setattr(svc, "guard", AsyncMock())
        monkeypatch.setattr(svc, "code", code)
        monkeypatch.setattr(svc, "persist", persist)
        monkeypatch.setattr("eap_api.artifact_service.validate_outputs", Mock(return_value={}))
        provider.execute.return_value = {"ok": True, "files": {}}
        job = {"id": "test-job", "format": office_format}
        await svc.generate(job)

        assert code.await_count == (2 if recovers else 4)
        assert "输出上限" in code.await_args_list[1].args[-2]
        assert code.await_args_list[1].args[-1] == ""
        if recovers:
            provider.execute.assert_awaited_once_with(
                "test-job", "python", office_format, "complete code", []
            )
            persist.assert_awaited_once_with(
                job,
                {
                    "source_code.json": json.dumps(
                        {"language": "python", "code": "complete code"}, ensure_ascii=False
                    ).encode("utf-8")
                },
                {},
            )
        else:
            provider.execute.assert_not_awaited()
            persist.assert_not_awaited()
            state.assert_any_await("test-job", "failed", error="artifact_code_output_limit")

    asyncio.run(check())


def test_artifact_code_falls_back_to_8192_when_gateway_rejects_larger_max_tokens(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import httpx
    from langchain_core.messages import AIMessageChunk
    from openai import BadRequestError

    async def check() -> None:
        @asynccontextmanager
        async def connection() -> AsyncGenerator[SimpleNamespace]:
            yield SimpleNamespace(execute=AsyncMock())

        store = cast(Any, SimpleNamespace(pool=SimpleNamespace(connection=connection)))
        provider = cast(Any, SimpleNamespace(execute=AsyncMock(), cancel=AsyncMock()))
        svc = ArtifactService(store, Settings(artifact_code_max_output_tokens=16384), provider)
        requested_budgets: list[int] = []

        class FakeModel:
            def __init__(self, budget: int) -> None:
                self.budget = budget

            async def astream(self, _messages: Any) -> AsyncGenerator[AIMessageChunk]:
                requested_budgets.append(self.budget)
                if self.budget > 8192:
                    req = httpx.Request("POST", "https://api.example.com/v1/chat/completions")
                    resp = httpx.Response(400, request=req)
                    raise BadRequestError(
                        "max_tokens must be <= 8192", response=cast(Any, resp), body=None
                    )
                yield AIMessageChunk(
                    content="```python\nprint('ok')\n```",
                    response_metadata={"finish_reason": "stop"},
                )

        def fake_create_chat_model(_ms: Any, *, max_output_tokens: int, **_kw: Any) -> FakeModel:
            return FakeModel(max_output_tokens)

        monkeypatch.setattr(
            "eap_api.artifact_service.create_chat_model",
            fake_create_chat_model,
        )
        monkeypatch.setattr(
            "eap_api.artifact_service.get_default_office_style",
            AsyncMock(return_value=("executive_blue", False)),
        )

        lang, code = await svc.code(
            {
                "id": "job-1",
                "format": "docx",
                "title": "调研报告",
                "instructions": "生成一份报告",
                "generation_options": {"max_output_tokens": 16384},
            },
            cast(Any, SimpleNamespace()),
            "",
            "",
        )
        assert (lang, code) == ("python", "print('ok')")
        assert requested_budgets == [16384, 8192]

    asyncio.run(check())


def test_docker_provider_returns_422_diagnostic_for_retry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import httpx

    from eap_api.artifact_provider import DockerProvider

    async def check() -> None:
        transport = httpx.MockTransport(
            lambda _request: httpx.Response(
                422,
                json={
                    "ok": False,
                    "diagnostic": "Sandbox command exceeded its time or output budget",
                },
            )
        )
        real_client = httpx.AsyncClient

        def fake_async_client(**kw: Any) -> httpx.AsyncClient:
            return real_client(transport=transport, **kw)

        monkeypatch.setattr(
            "eap_api.artifact_provider.httpx.AsyncClient",
            fake_async_client,
        )
        provider = DockerProvider(
            Settings(
                artifact_runner_url="http://sandbox-runner:8030",
                artifact_runner_token="x" * 40,  # type: ignore[arg-type]
            )
        )
        outcome = await provider.execute(
            "00000000-0000-0000-0000-000000000001", "python", "docx", "x", []
        )
        assert outcome == {
            "ok": False,
            "diagnostic": "Sandbox command exceeded its time or output budget",
        }

    asyncio.run(check())


def test_revocation_interrupts_an_active_external_operation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def check() -> None:
        stopped = False
        svc = ArtifactService(cast(Any, None), Settings())

        async def revoked(_job: dict[str, Any]) -> Any:
            raise ControlError(403, "resource_forbidden", "撤权")

        async def external() -> None:
            nonlocal stopped
            try:
                await asyncio.sleep(10)
            finally:
                stopped = True

        monkeypatch.setattr(svc, "guard", revoked)
        with pytest.raises(ControlError):
            await svc.monitored({}, external())
        assert stopped

    asyncio.run(check())


def test_runner_outage_cannot_keep_the_parent_model_running(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def check() -> None:
        manager = RunManager(cast(Any, None), Settings())
        finished = AsyncMock()
        manager.runs = cast(Any, SimpleNamespace(request_cancel=AsyncMock(), finish=finished))
        monkeypatch.setattr(
            manager.artifacts,
            "cancel_run",
            AsyncMock(side_effect=ControlError(503, "artifact_cancel_unavailable", "pending")),
        )
        task = asyncio.create_task(asyncio.sleep(10))
        manager.tasks["run"] = cast(Any, task)
        try:
            with pytest.raises(ControlError, match="artifact_cancel_unavailable"):
                await manager.cancel("run", Identity("tenant", "user"))
            assert task.cancelled()
            finished.assert_awaited_once_with("run", "cancelled")
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    asyncio.run(check())


@pytest.mark.parametrize(
    ("filename", "expected"),
    [
        ("采购报告.docx", "采购报告.pdf"),
        ("月度汇总.xlsx", "月度汇总.pdf"),
        ("汇报材料.pptx", "汇报材料.pdf"),
        ("无后缀文件", "无后缀文件.pdf"),
        (".hidden", "文档.pdf"),
        (" . ", "文档.pdf"),
    ],
)
def test_pdf_download_filename_rewrites_extension(filename: str, expected: str) -> None:
    from eap_api.artifact_routes import pdf_download_filename

    assert pdf_download_filename(filename) == expected


def test_download_pdf_route_serves_pdf_with_security_headers_and_authz(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from fastapi.testclient import TestClient

    from eap_api.artifact_routes import artifact_view
    from eap_api.identity import Principal
    from eap_api.identity_auth import get_principal
    from eap_api.main import create_app

    artifact_id = str(uuid4())
    other_artifact_id = str(uuid4())
    settings = Settings(environment="test", artifact_storage_dir=str(tmp_path / "artifacts"))
    svc = ArtifactService(cast(Any, SimpleNamespace()), settings)
    pdf_bytes = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"
    asyncio.run(
        svc.storage.write(
            artifact_id,
            {"result.docx": package("docx"), "result.pdf": pdf_bytes},
        )
    )

    owner = Principal(
        identity=Identity("tenant-a", "user-a"),
        username="alice",
        display_name="Alice",
        role_ids=frozenset(),
    )
    row: dict[str, Any] = {
        "id": artifact_id,
        "filename": "采购分析报告.docx",
        "mime_type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "bytes": 128,
        "sha256": "0" * 64,
        "version": 1,
        "parent_id": None,
        "created_at": "2026-11-25T00:00:00Z",
        "expires_at": "2026-12-25T00:00:00Z",
        "checks": {},
        "format": "docx",
    }
    view = artifact_view(row)
    assert view["pdf_download_url"] == f"/api/v1/artifacts/{artifact_id}/download-pdf"

    async def fake_artifact(target_id: str, principal: Principal, **_kw: Any) -> dict[str, Any]:
        if target_id == artifact_id and principal.identity == owner.identity:
            return row
        raise ControlError(404, "artifact_not_found", "文件不存在或当前账号无权访问。")

    monkeypatch.setattr(svc, "artifact", fake_artifact)

    # 1. Unauthenticated request returns 401
    unauth_app = create_app(settings)
    with TestClient(unauth_app) as unauth_client:
        unauth_app.state.artifacts = svc
        res_unauth = unauth_client.get(f"/api/v1/artifacts/{artifact_id}/download-pdf")
        assert res_unauth.status_code == 401

    # 2. Authenticated owner gets 200 application/pdf attachment with security headers
    app = create_app(settings)
    app.dependency_overrides[get_principal] = lambda: owner
    with TestClient(app) as client:
        app.state.artifacts = svc
        res_ok = client.get(f"/api/v1/artifacts/{artifact_id}/download-pdf")
        assert res_ok.status_code == 200
        assert res_ok.headers["content-type"].startswith("application/pdf")
        disposition = res_ok.headers.get("content-disposition", "")
        assert disposition.startswith("attachment;")
        assert ".pdf" in disposition.lower()
        assert res_ok.headers.get("cache-control") == "no-store"
        assert res_ok.headers.get("x-content-type-options") == "nosniff"
        assert res_ok.headers.get("content-security-policy") == "sandbox; default-src 'none'"
        assert res_ok.headers.get("referrer-policy") == "no-referrer"
        assert res_ok.content == pdf_bytes

        # 3. Missing or unauthorized artifact returns 404
        res_missing = client.get(f"/api/v1/artifacts/{other_artifact_id}/download-pdf")
        assert res_missing.status_code == 404


def test_extract_code_picks_final_fenced_block_when_model_self_corrects() -> None:
    first_code = "print('draft')"
    final_code = "from docx import Document\nprint('final')"
    response_text = (
        "先生成初版脚本如下：\n"
        f"```python\n{first_code}\n```\n"
        "修正参数表布局后重新输出完整可运行代码：\n"
        f"```python\n{final_code}\n```\n"
        "以上代码已处理表格列宽与字体。"
    )
    lang, code = extract_code(response_text)
    assert lang == "python"
    assert code == final_code
    assert "修正参数表" not in code
    assert "draft" not in code

    with pytest.raises(ValueError):
        extract_code("没有代码围栏的普通说明文本")
    with pytest.raises(ValueError):
        extract_code(f"```python\n{'x' * 100_001}\n```")


def test_validate_office_xlsx_reports_exact_error_cell_and_formula() -> None:
    sheet_xml = (
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<sheetData><row><c r="D5" t="e"><f>SUMIF(A1:A5)</f><v>#VALUE!</v></c></row></sheetData>'
        "</worksheet>"
    )
    xlsx_bytes = package("xlsx", {"xl/worksheets/sheet1.xml": sheet_xml})
    with pytest.raises(ValueError) as exc_info:
        validate_office(xlsx_bytes, "xlsx")
    msg = str(exc_info.value)
    assert "sheet1.xml!D5" in msg
    assert "SUMIF(A1:A5)" in msg
    assert "#VALUE!" in msg


def test_validate_office_pptx_aggregates_overlaps_across_multiple_slides() -> None:
    def overlapping_slide(label_a: str, label_b: str) -> str:
        return (
            '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>'
            '<p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="1828800" cy="914400"/>'
            f"</a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>{label_a}</a:t></a:r></a:p></p:txBody></p:sp>"
            '<p:sp><p:spPr><a:xfrm><a:off x="1371600" y="1143000"/><a:ext cx="1828800" cy="914400"/>'
            f"</a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>{label_b}</a:t></a:r></a:p></p:txBody></p:sp>"
            "</p:spTree></p:cSld></p:sld>"
        )

    pptx_bytes = package(
        "pptx",
        {
            "ppt/slides/slide2.xml": overlapping_slide("趋势图标题", "同比+12%"),
            "ppt/slides/slide5.xml": overlapping_slide("品类占比", "合计100%"),
        },
    )
    with pytest.raises(ValueError) as exc_info:
        validate_office(pptx_bytes, "pptx")
    msg = str(exc_info.value)
    assert "Overlapping text boxes" in msg
    assert "slide2.xml" in msg
    assert "slide5.xml" in msg
    assert "x=1.00..3.00" in msg

    # Minor footer padding graze (0.09in on 0.30in footer = 30% <= 35%) should not false-positive
    footer_graze = (
        '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>'
        '<p:sp><p:spPr><a:xfrm><a:off x="822960" y="6099048"/><a:ext cx="10543032" cy="384048"/>'
        "</a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>评级依据说明</a:t></a:r></a:p></p:txBody></p:sp>"
        '<p:sp><p:spPr><a:xfrm><a:off x="548640" y="6400800"/><a:ext cx="11091672" cy="274320"/>'
        "</a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>数据为模拟示例</a:t></a:r></a:p></p:txBody></p:sp>"
        "</p:spTree></p:cSld></p:sld>"
    )
    validate_office(package("pptx", {"ppt/slides/slide5.xml": footer_graze}), "pptx")


def test_office_artifacts_retry_transient_model_gateway_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import httpx

    async def check() -> None:
        @asynccontextmanager
        async def connection() -> AsyncGenerator[SimpleNamespace]:
            yield SimpleNamespace(execute=AsyncMock())

        store = cast(Any, SimpleNamespace(pool=SimpleNamespace(connection=connection)))
        provider = cast(Any, SimpleNamespace(execute=AsyncMock(), cancel=AsyncMock()))
        svc = ArtifactService(store, Settings(), provider)
        settings = SimpleNamespace(model_copy=Mock(return_value=object()))
        code = AsyncMock(side_effect=[httpx.ConnectError("upstream 502"), ("python", "ok_code")])
        state, persist = AsyncMock(), AsyncMock()
        monkeypatch.setattr(svc, "model", AsyncMock(return_value=settings))
        monkeypatch.setattr(svc, "state", state)
        monkeypatch.setattr(svc, "guard", AsyncMock())
        monkeypatch.setattr(svc, "code", code)
        monkeypatch.setattr(svc, "persist", persist)
        monkeypatch.setattr("eap_api.artifact_service.validate_outputs", Mock(return_value={}))
        monkeypatch.setattr("eap_api.artifact_service.asyncio.sleep", AsyncMock())
        provider.execute.return_value = {"ok": True, "files": {}}
        job = {"id": "retry-gateway-job", "format": "docx"}
        await svc.generate(job)

        assert code.await_count == 2
        provider.execute.assert_awaited_once_with(
            "retry-gateway-job", "python", "docx", "ok_code", []
        )
        persist.assert_awaited_once_with(
            job,
            {
                "source_code.json": json.dumps(
                    {"language": "python", "code": "ok_code"}, ensure_ascii=False
                ).encode("utf-8")
            },
            {},
        )

    asyncio.run(check())


def test_validate_office_xlsx_allows_empty_string_formula_cache_but_rejects_missing_or_numeric_empty() -> (
    None
):
    prefix = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row>'
    suffix = "</row></sheetData></worksheet>"

    empty_str_cell = '<c r="A1" t="str"><f>IF(B1&gt;0,"Y","")</f><v/></c>'
    result = validate_office(
        package("xlsx", {"xl/worksheets/sheet1.xml": prefix + empty_str_cell + suffix}), "xlsx"
    )
    assert result["formula_count"] == 1

    for cell_xml, expected_ref in (
        ('<c r="A1" t="str"><f>IF(B1&gt;0,"Y","")</f></c>', "sheet1.xml!A1"),
        ('<c r="A2"><f>SUM(B1:B2)</f><v/></c>', "sheet1.xml!A2"),
    ):
        with pytest.raises(ValueError, match="Formula value is missing after recalculation") as exc:
            validate_office(
                package("xlsx", {"xl/worksheets/sheet1.xml": prefix + cell_xml + suffix}), "xlsx"
            )
        assert expected_ref in str(exc.value)


def test_artifact_generate_persists_source_code_and_passes_incremental_context_for_v2(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import base64

    xlsx_bytes = package(
        "xlsx",
        {
            "xl/workbook.xml": (
                '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                '<sheets><sheet name="销售汇总" sheetId="1" r:id="rId1"/></sheets></workbook>'
            ),
            "xl/_rels/workbook.xml.rels": (
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rId1" '
                'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
                'Target="worksheets/sheet1.xml"/></Relationships>'
            ),
            "xl/worksheets/sheet1.xml": (
                '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                '<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>区域</t></is></c></row>'
                "</sheetData></worksheet>"
            ),
        },
    )

    async def check() -> None:
        @asynccontextmanager
        async def connection() -> AsyncGenerator[SimpleNamespace]:
            yield SimpleNamespace(execute=AsyncMock())

        store = cast(Any, SimpleNamespace(pool=SimpleNamespace(connection=connection)))
        provider = cast(Any, SimpleNamespace(execute=AsyncMock(), cancel=AsyncMock()))
        settings = Settings(artifact_storage_dir=str(tmp_path / "artifacts"))
        svc = ArtifactService(store, settings, provider)
        model_settings = SimpleNamespace(model_copy=Mock(return_value=object()))
        v1_code = "from openpyxl import Workbook\n# v1 script"
        v2_code = "from openpyxl import Workbook\n# v2 script"
        v1_id = str(uuid4())
        v2_id = str(uuid4())
        written_ids: list[str] = []

        async def fake_persist(
            job: dict[str, Any], files: dict[str, bytes], _checks: dict[str, Any]
        ) -> None:
            target_id = v1_id if job["id"] == "job-v1" else v2_id
            written_ids.append(target_id)
            await svc.storage.write(target_id, files)

        code_mock = AsyncMock(side_effect=[("python", v1_code), ("python", v2_code)])
        monkeypatch.setattr(svc, "model", AsyncMock(return_value=model_settings))
        monkeypatch.setattr(svc, "state", AsyncMock())
        monkeypatch.setattr(
            svc,
            "guard",
            AsyncMock(
                return_value=SimpleNamespace(
                    identity=Identity("tenant-a", "user-a"),
                )
            ),
        )
        monkeypatch.setattr(svc, "code", code_mock)
        monkeypatch.setattr(svc, "persist", AsyncMock(side_effect=fake_persist))
        monkeypatch.setattr("eap_api.artifact_service.validate_outputs", Mock(return_value={}))
        provider.execute.return_value = {"ok": True, "files": {"result.xlsx": xlsx_bytes}}

        # 1. Generate v1 and verify source_code.json is persisted on disk
        await svc.generate(
            {
                "id": "job-v1",
                "format": "xlsx",
                "tenant_id": "tenant-a",
                "user_id": "user-a",
                "session_id": "sess-1",
            }
        )
        source_code_file = svc.storage.directory(v1_id) / "source_code.json"
        assert source_code_file.is_file()
        assert json.loads(source_code_file.read_text(encoding="utf-8")) == {
            "language": "python",
            "code": v1_code,
        }

        # 2. Generate v2 referencing source_artifact_id=v1_id and verify code() receives context
        monkeypatch.setattr(
            svc,
            "artifact",
            AsyncMock(return_value={"id": v1_id, "format": "xlsx"}),
        )
        await svc.generate(
            {
                "id": "job-v2",
                "format": "xlsx",
                "tenant_id": "tenant-a",
                "user_id": "user-a",
                "session_id": "sess-1",
                "source_artifact_id": v1_id,
            }
        )
        assert written_ids == [v1_id, v2_id]
        v2_call_kwargs = code_mock.await_args_list[1].kwargs
        assert v2_call_kwargs["source_previous_code"] == v1_code
        assert "销售汇总" in v2_call_kwargs["source_structure_summary"]
        execute_inputs = provider.execute.await_args_list[1].args[4]
        assert execute_inputs == [
            {"name": f"{v1_id}.xlsx", "data": base64.b64encode(xlsx_bytes).decode()}
        ]

    asyncio.run(check())


def test_artifact_code_injects_incremental_guidance_and_previous_code_into_prompt(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from langchain_core.messages import AIMessageChunk

    async def check() -> None:
        @asynccontextmanager
        async def connection() -> AsyncGenerator[SimpleNamespace]:
            yield SimpleNamespace(execute=AsyncMock())

        store = cast(Any, SimpleNamespace(pool=SimpleNamespace(connection=connection)))
        provider = cast(Any, SimpleNamespace(execute=AsyncMock(), cancel=AsyncMock()))
        svc = ArtifactService(store, Settings(), provider)
        captured_messages: list[Any] = []

        class FakeModel:
            async def astream(self, messages: Any) -> AsyncGenerator[AIMessageChunk]:
                captured_messages.extend(messages)
                yield AIMessageChunk(
                    content="```python\nprint('v2')\n```",
                    response_metadata={"finish_reason": "stop"},
                )

        def fake_create_chat_model(*_args: Any, **_kw: Any) -> FakeModel:
            return FakeModel()

        monkeypatch.setattr(
            "eap_api.artifact_service.create_chat_model",
            fake_create_chat_model,
        )
        monkeypatch.setattr(
            "eap_api.artifact_service.get_default_office_style",
            AsyncMock(return_value=("executive_blue", False)),
        )

        src_id = str(uuid4())
        prev_code = "print('v1')"
        summary = "## 销售汇总\n| 区域 |"
        lang, code = await svc.code(
            {
                "id": "job-v2",
                "format": "xlsx",
                "title": "销售报表",
                "instructions": "新增合计行",
                "source_artifact_id": src_id,
            },
            cast(Any, SimpleNamespace()),
            "",
            "",
            source_previous_code=prev_code,
            source_structure_summary=summary,
        )
        assert (lang, code) == ("python", "print('v2')")
        assert len(captured_messages) == 2
        system_msg, human_msg = captured_messages
        assert INCREMENTAL_EDIT_GUIDANCE.replace("{format}", "xlsx") in str(system_msg.content)
        payload = json.loads(str(human_msg.content))
        assert payload["input_file"] == f"/work/inputs/{src_id}.xlsx"
        assert payload["source_previous_code"] == prev_code
        assert payload["source_structure_summary"] == summary

    asyncio.run(check())
