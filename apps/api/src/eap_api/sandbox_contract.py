"""Code-published Python analysis sandbox tool and bounded wire contract."""

from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from typing import Any, Literal

from langchain_core.tools import BaseTool, StructuredTool
from pydantic import BaseModel, ConfigDict, Field, field_validator

from eap_api.control_errors import ControlError

SANDBOX_TOOL_ID = "builtin:run_python"
SANDBOX_TOOL_NAME = "run_python"
SANDBOX_TOOL_TIMEOUT_SECONDS = 95.0

SandboxFileKind = Literal["image", "data", "document", "text"]

SANDBOX_MIME_TYPES: dict[str, tuple[str, SandboxFileKind]] = {
    "png": ("image/png", "image"),
    "jpg": ("image/jpeg", "image"),
    "jpeg": ("image/jpeg", "image"),
    "webp": ("image/webp", "image"),
    "csv": ("text/csv", "data"),
    "xlsx": ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "data"),
    "json": ("application/json", "data"),
    "txt": ("text/plain", "text"),
    "md": ("text/markdown", "text"),
    "pdf": ("application/pdf", "document"),
    "docx": (
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "document",
    ),
    "pptx": (
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "document",
    ),
}

SANDBOX_INLINE_MIMES = frozenset(
    {
        "image/png",
        "image/jpeg",
        "image/webp",
        "application/pdf",
        "text/plain",
        "text/csv",
        "text/markdown",
        "application/json",
    }
)

SANDBOX_GUIDANCE = (
    "当用户需要精确数值计算、统计分析、数据清洗、处理表格/CSV、绘制统计图表（PNG）或编写脚本验证逻辑时，"
    "优先调用 run_python 在断网隔离的 Python 3.12 沙箱中运行代码，不要靠口算估算复杂数据。"
    "沙箱预装 pandas、numpy、matplotlib、seaborn、scipy、openpyxl、python-docx、python-pptx、Pillow、pypdf，"
    "并已自动配置好无头 Agg 后端与中文字体（Matplotlib 字体族名为 Noto Sans CJK JP，完整包含简体中文；"
    "请勿用 SimHei 或 Microsoft YaHei 覆盖 font.sans-serif，如需显式设置请使用 Noto Sans CJK JP），不可联网或 pip install。"
    "每次执行在独立容器中进行（用完即毁）；如需读取本会话已有文件，将文件 ID 传入 input_file_ids，"
    "文件会只读挂载在 /work/inputs/<文件名>。所有需要呈现给用户或供下一步继续使用的图表与数据文件，"
    "必须保存到 /work/outputs/<文件名>（不要写到其他目录），例如 plt.savefig('/work/outputs/sales_trend.png', dpi=150, bbox_inches='tight')。"
    "如果代码运行出错，请阅读返回的 stderr 报错信息修正后重试。不要编造下载链接；"
    "若用户要交付正式排版且带 PDF 预览的 Word/Excel/PPT 成品，可先用 run_python 完成精确数据计算，"
    "再调用对应的 create_document / create_spreadsheet / create_presentation 工具（它们会自动挂载本轮沙箱产出的数据文件）。"
)

sandbox_result_slot: ContextVar[dict[str, Any] | None] = ContextVar(
    "eap_sandbox_result_slot", default=None
)


class PythonSandboxInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(
        default="数据分析",
        min_length=1,
        max_length=100,
        description="本次脚本任务的简短中文标题（用于过程展示和结果说明）。",
    )
    code: str = Field(
        min_length=1,
        max_length=100_000,
        description=(
            "要执行的完整 Python 3.12 代码。输入文件在 /work/inputs/<文件名>，"
            "输出图表或数据文件请保存到 /work/outputs/<文件名>。"
        ),
    )
    input_file_ids: list[str] = Field(
        default_factory=list,
        max_length=8,
        description="可选：需要只读挂载到 /work/inputs/ 的本会话文件 ID 列表（支持沙箱前序产出或本会话产物 ID）。",
    )

    @field_validator("code")
    @classmethod
    def nonblank_code(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("执行代码不能为空")
        return value


class SandboxOutputFile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    filename: str
    extension: str
    mime_type: str
    bytes: int = Field(ge=1)
    kind: SandboxFileKind
    download_url: str
    content_url: str | None = None


class SandboxExecutionReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str
    ok: bool
    exit_code: int
    stdout: str = ""
    stderr: str = ""
    stdout_truncated: bool = False
    stderr_truncated: bool = False
    timed_out: bool = False
    duration_ms: int = Field(ge=0)
    files: list[SandboxOutputFile] = Field(default_factory=list[SandboxOutputFile])


ExecutePythonSandbox = Callable[[PythonSandboxInput, str], Awaitable[dict[str, Any]]]


def sandbox_receipt(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    try:
        return SandboxExecutionReceipt.model_validate(value).model_dump(mode="json")
    except Exception:  # noqa: BLE001 -- invalid event receipt must not break tool completion.
        return None


def sandbox_tools(execute: ExecutePythonSandbox | None = None) -> list[BaseTool]:
    from eap_api.artifact_contract import artifact_call_id

    async def invoke(**kwargs: Any) -> str:
        call_id = artifact_call_id.get()
        if execute is None or not call_id:
            raise ControlError(503, "sandbox_unavailable", "Python 数据分析沙箱尚未启用。")
        payload = PythonSandboxInput.model_validate(kwargs)
        result = await execute(payload, call_id)
        return json.dumps(result, ensure_ascii=False)

    tool = StructuredTool.from_function(
        name=SANDBOX_TOOL_NAME,
        description=(
            "在断网隔离的 Python 3.12 沙箱中执行数据分析、统计计算、表格清洗与绘图代码。"
            "预装 pandas、numpy、matplotlib、seaborn、scipy、openpyxl、python-docx、python-pptx、Pillow、pypdf 及中文字体。"
            "输入文件通过 input_file_ids 挂载到 /work/inputs/；输出的图表或结果文件保存到 /work/outputs/ 自动返回预览与下载链接。"
        ),
        args_schema=PythonSandboxInput,
        coroutine=invoke,
    )
    tool.metadata = {"eap_tool_timeout": SANDBOX_TOOL_TIMEOUT_SECONDS}
    return [tool]
