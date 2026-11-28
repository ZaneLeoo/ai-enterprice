"""Code-published Office tools and their bounded, provider-neutral wire contract."""

import json
from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from typing import Any, Literal, cast

from langchain_core.tools import BaseTool, StructuredTool
from pydantic import BaseModel, ConfigDict, Field

from eap_api.control_errors import ControlError

OfficeFormat = Literal["docx", "xlsx", "pptx"]
FORMATS: dict[str, OfficeFormat] = {
    "create_document": "docx",
    "create_spreadsheet": "xlsx",
    "create_presentation": "pptx",
}
MIME_TYPES = {
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}
artifact_call_id: ContextVar[str | None] = ContextVar("artifact_call_id", default=None)
SubmitArtifact = Callable[[str, "OfficeInput", str], Awaitable[dict[str, Any]]]
ARTIFACT_GUIDANCE = (
    "用户要求交付 Word、Excel 或 PowerPoint 文件时，使用对应 create_document、"
    "create_spreadsheet、create_presentation 工具。instructions 中完整传递用户要求和"
    "已授权查询取得的实际数据，示例数据必须明确标注。主聊天只提交文件内容、数据和版式需求，"
    "不编写或展开生成程序；独立后台任务负责写代码、执行和修正。工具返回的是后台任务受理回执，"
    "不是文件生成成功；告诉用户可在文件卡片查看进度，完成后下载。不要编造下载链接。"
    "同一轮同一份文件只提交一次；收到任务ID后不要因为仍在排队或生成就再次调用。"
    "file_key 是本轮同种格式文件的稳定标识，单份文件使用默认 main，重试保持相同标识；"
    "只有用户明确要求多份独立的同格式文件时才分别指定不同 file_key。"
    "当用户要求对本会话已生成的 Word、Excel 或 PowerPoint 文件做局部修改、增删行列/章节或调整某页时，"
    "必须传入目标文件最新版本的 source_artifact_id，并在 instructions 中明确指出需要修改的位置与内容；"
    "未提及的章节、工作表、幻灯片与原有数据默认完整保留，旧版本文件保持不变。"
)


class OfficeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=100)
    instructions: str = Field(min_length=1, max_length=20000)
    source_artifact_id: str | None = Field(default=None, max_length=36)
    file_key: str = Field(
        default="main",
        pattern=r"^[a-z0-9][a-z0-9_-]{0,63}$",
        description="本轮同格式文件的稳定标识；单份用 main，重复提交保持相同值，多份独立文件才用不同值。",
    )


def office_tools(submit: SubmitArtifact | None = None) -> list[BaseTool]:
    tools: list[BaseTool] = []
    labels = {"docx": "Word 文档", "xlsx": "Excel 工作簿", "pptx": "PowerPoint 演示文稿"}
    for name, extension in FORMATS.items():

        def bind(tool_name: str) -> Callable[..., Awaitable[str]]:
            async def invoke(**kwargs: Any) -> str:
                call_id = artifact_call_id.get()
                if submit is None or not call_id:
                    raise ControlError(503, "artifact_unavailable", "文件生成服务尚未启用。")
                result = await submit(tool_name, OfficeInput.model_validate(kwargs), call_id)
                return json.dumps(result, ensure_ascii=False)

            return invoke

        tools.append(
            StructuredTool.from_function(
                name=name,
                description=(
                    f"创建可下载、可编辑的 {labels[extension]}，由模型编写代码并在隔离沙箱执行。"
                    "输入标题、完整内容与版式/数据要求；修改时可指定先前产物 ID。"
                    "立即返回后台任务 ID，文件卡片展示真实进度和最终下载；不修改业务系统。"
                ),
                args_schema=OfficeInput,
                coroutine=bind(name),
            )
        )
    return tools


def job_receipt(value: Any) -> dict[str, str] | None:
    """Do not propagate arbitrary model-authored paths or URLs as file metadata."""
    from uuid import UUID

    if not isinstance(value, dict):
        return None
    value = cast(dict[str, Any], value)
    if value.get("status") != "queued":
        return None
    job_id = value.get("job_id")
    try:
        if not isinstance(job_id, str) or str(UUID(job_id)) != job_id:
            return None
    except ValueError:
        return None
    return {"job_id": job_id, "status": "queued"}
