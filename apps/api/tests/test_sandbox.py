"""Security, validation and tool contract tests for the unified Python analysis sandbox."""

import asyncio
import importlib.util
import io
import json
import zipfile
from pathlib import Path
from typing import Any
from unittest.mock import Mock
from uuid import uuid4

import pytest
from langchain_core.messages import ToolMessage
from langgraph.prebuilt.tool_node import ToolCallRequest
from pydantic import ValidationError

from eap_api.agent_runtime import AllowedToolsMiddleware
from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.control_tools import builtin_spec
from eap_api.events import event_sink
from eap_api.sandbox_contract import (
    SANDBOX_TOOL_TIMEOUT_SECONDS,
    PythonSandboxInput,
    SandboxExecutionReceipt,
    SandboxOutputFile,
    sandbox_result_slot,
    sandbox_tools,
    tool_routing_guidance,
)
from eap_api.sandbox_service import (
    SandboxFileStorage,
    SandboxService,
    build_skipped_output_notice,
    sanitize_output_filename,
    validate_sandbox_output,
)


def _xlsx_bytes(extra: dict[str, str] | None = None) -> bytes:
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as archive:
        for name, value in {
            "[Content_Types].xml": "<Types/>",
            "xl/workbook.xml": "<workbook/>",
            **(extra or {}),
        }.items():
            archive.writestr(name, value)
    return stream.getvalue()


def test_sandbox_tool_spec_and_input_validation() -> None:
    tools = sandbox_tools()
    assert len(tools) == 1
    tool = tools[0]
    spec = builtin_spec(tool)
    assert tool.name == "run_python"
    assert spec.contract == "sandbox:1"
    assert spec.input_schema["type"] == "object"
    assert "code" in spec.input_schema["properties"]
    assert "input_file_ids" in spec.input_schema["properties"]
    assert (tool.metadata or {}).get("eap_tool_timeout") == SANDBOX_TOOL_TIMEOUT_SECONDS

    valid = PythonSandboxInput(title="月度统计", code="print(1 + 1)")
    assert valid.input_file_ids == []

    with pytest.raises(ValidationError):
        PythonSandboxInput(code="   ")

    with pytest.raises(ValidationError):
        PythonSandboxInput(code="print(1)", input_file_ids=[str(uuid4()) for _ in range(9)])


def test_validate_sandbox_output_accepts_safe_types() -> None:
    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
    jpg = b"\xff\xd8\xff\xe0" + b"\x00" * 16
    webp = b"RIFF\x10\x00\x00\x00WEBP" + b"\x00" * 16

    assert validate_sandbox_output("销售趋势.png", png) == (
        "销售趋势.png",
        "png",
        "image/png",
        "image",
    )
    assert validate_sandbox_output("chart.JPG", jpg) == ("chart.jpg", "jpg", "image/jpeg", "image")
    assert validate_sandbox_output("chart.webp", webp) == (
        "chart.webp",
        "webp",
        "image/webp",
        "image",
    )
    assert validate_sandbox_output("cleaned.csv", "部门,总额\n研发,100\n".encode()) == (
        "cleaned.csv",
        "csv",
        "text/csv",
        "data",
    )
    assert validate_sandbox_output("summary.json", b'{"total": 100}') == (
        "summary.json",
        "json",
        "application/json",
        "data",
    )
    assert validate_sandbox_output("report.xlsx", _xlsx_bytes())[1:] == (
        "xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "data",
    )


def test_validate_sandbox_output_rejects_dangerous_and_formal_doc_outputs() -> None:
    with pytest.raises(ValueError, match="Unsupported output extension"):
        validate_sandbox_output("chart.svg", b"<svg onload=alert(1)/>")

    for doc_name in ("report.docx", "slides.pptx", "summary.pdf"):
        with pytest.raises(ValueError, match="Unsupported output extension"):
            validate_sandbox_output(doc_name, b"placeholder")

    with pytest.raises(ValueError, match="Invalid PNG"):
        validate_sandbox_output("fake.png", b"not-a-png")

    with pytest.raises(ValueError, match="Unsafe Office package"):
        validate_sandbox_output("macro.xlsx", _xlsx_bytes({"xl/vbaProject.bin": "macro"}))

    with pytest.raises(ValueError, match="External or executable formulas"):
        validate_sandbox_output(
            "formula.xlsx",
            _xlsx_bytes(
                {
                    "xl/worksheets/sheet1.xml": (
                        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                        '<sheetData><row><c r="A1"><f>WEBSERVICE("http://127.0.0.1")</f></c></row></sheetData>'
                        "</worksheet>"
                    )
                }
            ),
        )

    with pytest.raises(ValueError, match="null bytes"):
        validate_sandbox_output("bad.csv", b"a,b\x00,c")

    # Traversal prefixes are stripped down to safe basename
    assert sanitize_output_filename("../../etc/chart.png") == ("chart.png", "png")


def test_sandbox_file_storage_isolation(tmp_path: Path) -> None:
    async def check() -> None:
        storage = SandboxFileStorage(str(tmp_path))
        file_id = str(uuid4())
        payload = b"\x89PNG\r\n\x1a\nhello"
        await storage.write(file_id, "png", payload)
        saved = storage.file(file_id, "png")
        assert saved.read_bytes() == payload
        with pytest.raises(ValueError):
            storage.file("../escape", "png")
        with pytest.raises(ControlError):
            storage.file(file_id, "../png")
        await storage.remove(file_id)
        with pytest.raises(ControlError):
            storage.file(file_id, "png")

    asyncio.run(check())


def test_sandbox_middleware_emits_execution_receipt_on_tool_completed() -> None:
    async def check() -> None:
        captured: list[tuple[str, dict[str, Any]]] = []
        file_id = str(uuid4())
        receipt = SandboxExecutionReceipt(
            title="销售趋势图",
            ok=True,
            exit_code=0,
            stdout="total=360",
            stderr="",
            duration_ms=420,
            files=[
                SandboxOutputFile(
                    id=file_id,
                    filename="trend.png",
                    extension="png",
                    mime_type="image/png",
                    bytes=1024,
                    kind="image",
                    download_url=f"/api/v1/sandbox/files/{file_id}/download",
                    content_url=f"/api/v1/sandbox/files/{file_id}/content",
                )
            ],
        ).model_dump(mode="json")

        async def fake_execute(_payload: PythonSandboxInput, _call_id: str) -> dict[str, Any]:
            slot = sandbox_result_slot.get()
            assert slot is not None
            slot["execution"] = receipt
            return receipt

        tools = sandbox_tools(fake_execute)
        middleware = AllowedToolsMiddleware(tools)

        async def sink(kind: str, data: dict[str, Any]) -> None:
            captured.append((kind, data))

        token = event_sink.set(sink)
        try:
            call_id = "call_sb_1"
            request = ToolCallRequest(
                tool_call={
                    "id": call_id,
                    "name": "run_python",
                    "args": {"title": "销售趋势图", "code": "print('total=360')"},
                    "type": "tool_call",
                },
                tool=tools[0],
                state={},
                runtime=Mock(),
            )

            async def handler(req: ToolCallRequest) -> ToolMessage:
                assert req.tool is not None
                out = await req.tool.ainvoke(req.tool_call["args"])
                return ToolMessage(content=str(out), tool_call_id=call_id)

            msg = await middleware.awrap_tool_call(request, handler)
            assert isinstance(msg, ToolMessage)
            assert json.loads(str(msg.content))["stdout"] == "total=360"
        finally:
            event_sink.reset(token)

        completed = next(data for kind, data in captured if kind == "tool.completed")
        assert completed["sandbox_execution"]["title"] == "销售趋势图"
        assert completed["sandbox_execution"]["files"][0]["id"] == file_id

    asyncio.run(check())


def test_sandbox_service_disabled_fails_closed(tmp_path: Path) -> None:
    async def check() -> None:
        settings = Settings(artifact_enabled=False, artifact_storage_dir=str(tmp_path))
        svc = SandboxService(Mock(), settings)
        with pytest.raises(ControlError) as exc_info:
            await svc.execute_python(
                str(uuid4()),
                PythonSandboxInput(title="测试", code="print(1)"),
                "call-1",
            )
        assert exc_info.value.code == "sandbox_unavailable"

    asyncio.run(check())


def test_runner_safe_filename_rules() -> None:
    runner_path = Path(__file__).resolve().parents[3] / "infra" / "artifacts" / "runner.py"
    spec = importlib.util.spec_from_file_location("eap_test_runner", runner_path)
    assert spec is not None and spec.loader is not None
    runner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner)

    assert runner.LABEL.startswith("eap.sandbox-runner=")
    assert runner.container_name(str(uuid4())).startswith("eap-sandbox-")
    assert (
        runner.safe_filename("销售数据_2026.xlsx", runner.INPUT_EXTENSIONS) == "销售数据_2026.xlsx"
    )
    assert runner.safe_filename("trend.png", runner.PYTHON_OUTPUT_EXTENSIONS) == "trend.png"
    assert runner.safe_filename("brief.docx", runner.INPUT_EXTENSIONS) == "brief.docx"
    assert runner.safe_filename("deck.pptx", runner.INPUT_EXTENSIONS) == "deck.pptx"
    assert runner.safe_filename("spec.pdf", runner.INPUT_EXTENSIONS) == "spec.pdf"
    for blocked_out in ("report.docx", "slides.pptx", "report.pdf", "plot.svg"):
        with pytest.raises(ValueError):
            runner.safe_filename(blocked_out, runner.PYTHON_OUTPUT_EXTENSIONS)
    for bad in ("../a.csv", "sub/a.csv", ".env", "run.exe", "plot.svg", "a\\b.csv", "noext"):
        with pytest.raises(ValueError):
            runner.safe_filename(bad, runner.INPUT_EXTENSIONS)


def test_skipped_output_notice_guides_office_tools() -> None:
    pptx_hint = build_skipped_output_notice(["q3_deck.pptx"], [])
    assert "create_presentation" in pptx_hint
    assert "create_document" not in pptx_hint
    assert "q3_deck.pptx" in pptx_hint

    mixed_hint = build_skipped_output_notice(["report.docx", "bad.svg"], ["report.docx"])
    assert "create_document" in mixed_hint
    assert "bad.svg" in mixed_hint
    assert mixed_hint.count("report.docx") == 1

    assert build_skipped_output_notice([], []) == ""


def test_tool_routing_guidance_adapts_to_bound_tools() -> None:
    full = tool_routing_guidance(
        {
            "run_python",
            "present",
            "create_document",
            "create_presentation",
            "create_spreadsheet",
        }
    )
    assert "present" in full
    assert "不要重复用 Matplotlib" in full
    assert "create_document / create_presentation" in full
    assert "create_spreadsheet" in full

    python_only = tool_routing_guidance({"run_python"})
    assert "未绑定交互看板工具 present" in python_only
    assert "create_document" not in python_only

    present_and_office = tool_routing_guidance({"present", "create_document"})
    assert "界面展示与文件导出分工" in present_and_office

    assert tool_routing_guidance({"get_current_time"}) == ""
