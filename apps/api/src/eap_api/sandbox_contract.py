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
    "当用户需要精确数值计算、统计建模、数据清洗/转换、导出数据表（CSV/XLSX/JSON）或绘制专业统计图（PNG）时，"
    "优先调用 run_python 在断网隔离的 Python 3.12 沙箱中运行代码，不要靠口算估算复杂数据。"
    "沙箱预装 pandas、numpy、matplotlib、seaborn、scipy、openpyxl、Pillow、pypdf，"
    "并已自动配置好无头 Agg 后端与中文字体（Matplotlib 字体族名为 Noto Sans CJK JP，完整包含简体中文；"
    "请勿用 SimHei 或 Microsoft YaHei 覆盖 font.sans-serif，如需显式设置请使用 Noto Sans CJK JP），不可联网或 pip install。"
    "每次执行在独立容器中进行（用完即毁）；如需读取本会话已有文件，将文件 ID 传入 input_file_ids，"
    "文件会只读挂载在 /work/inputs/<文件名>。所有需要呈现给用户或供下一步继续使用的图片或数据文件，"
    "必须保存到 /work/outputs/<文件名>（仅支持 png/jpg/webp/csv/xlsx/json/txt/md，禁止输出 docx/pptx/pdf），"
    "例如 plt.savefig('/work/outputs/sales_trend.png', dpi=150, bbox_inches='tight')。"
    "如果代码运行出错，请阅读返回的 stderr 报错信息修正后重试，不要编造下载链接。"
)


def tool_routing_guidance(tool_names: set[str]) -> str:
    """Build concise, binding-aware routing rules so overlapping tools collaborate cleanly."""
    from eap_api.artifact_contract import FORMATS

    has_python = SANDBOX_TOOL_NAME in tool_names
    has_present = "present" in tool_names
    office_tools = sorted(tool_names & set(FORMATS))
    has_office = bool(office_tools)

    rules: list[str] = []
    if has_python and has_present:
        rules.append(
            "- 常规交互看板与图表（折线图、柱状图、面积图、KPI 指标卡、汇总表格、时间线）："
            "若涉及多步计算或数据清洗，先用 run_python 算完并 print 结果（不要重复用 Matplotlib 画常规 PNG），"
            "再调用 present 渲染交互组件；若是简单或已有数据，直接调用 present。"
        )
        rules.append(
            "- 专业统计图或明确要求导出图片（相关性热力图、散点回归图、箱线图、分布直方图、双轴/多子图，"
            "或用户明确说“画成图片/PNG 导出”）：调用 run_python 绘图并保存到 /work/outputs/*.png。"
        )
    elif has_python and not has_present:
        rules.append(
            "- 图表可视化：当前未绑定交互看板工具 present，用户需要图表时直接使用 run_python 绘制高清晰度 PNG 并保存到 /work/outputs/。"
        )

    if has_python and has_office:
        doc_tools = " / ".join(
            name for name in ("create_document", "create_presentation") if name in office_tools
        )
        if doc_tools:
            rules.append(
                f"- 正式 Word / PPT 交付物：必须调用 {doc_tools}（提供专业排版与 PDF 预览），"
                "严禁用 run_python 直接生成 .docx、.pptx 或 .pdf 文件。"
                "可先用 run_python 完成统计分析并将数据文件或统计图 PNG 保存到 /work/outputs/，"
                "再调用正式文档工具（它们会自动把本轮沙箱产出挂载到 /work/inputs/）。"
            )
        if "create_spreadsheet" in office_tools:
            rules.append(
                "- Excel 交付物分工：纯数据清洗导出（CSV 或简单数据表 XLSX）可用 run_python；"
                "需要多 Sheet 模型、动态 Excel 公式与正式排版预览时调用 create_spreadsheet。"
            )
    elif has_present and has_office:
        rules.append(
            "- 界面展示与文件导出分工：仅需在对话内直观查看图表/指标/表格时用 present；"
            "用户明确要求导出可下载 Word/Excel/PPT 成品时再调用对应文档生成工具。"
        )

    if not rules:
        return ""
    return "工具协作与路由分工（严格遵守）：\n" + "\n".join(rules)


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
            "输出图表（PNG/JPG/WebP）或数据文件（CSV/XLSX/JSON/TXT/MD）请保存到 /work/outputs/<文件名>（不支持输出 docx/pptx/pdf）。"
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
            "在断网隔离的 Python 3.12 沙箱中执行精确数值计算、统计分析、数据清洗与转换，"
            "可导出数据文件（CSV/XLSX/JSON/TXT/MD）及专业统计图（PNG/JPG/WebP，如相关性热力图、散点回归、箱线图、分布直方图、双轴图或用户明确要求导出图片时）。"
            "预装 pandas、numpy、matplotlib、seaborn、scipy、openpyxl、Pillow、pypdf 及中文字体。"
            "不用于生成正式 Word/PPT 文档（请改用 create_document / create_presentation）；"
            "当已绑定界面展示工具 present 时，常规趋势折线图、柱状对比图、KPI 看板与汇总表优先在沙箱算完数据后交由 present 交互渲染，无需重复导出 PNG。"
            "输入文件通过 input_file_ids 挂载到 /work/inputs/；输出文件保存到 /work/outputs/ 自动返回预览与下载链接。"
        ),
        args_schema=PythonSandboxInput,
        coroutine=invoke,
    )
    tool.metadata = {"eap_tool_timeout": SANDBOX_TOOL_TIMEOUT_SECONDS}
    return [tool]
