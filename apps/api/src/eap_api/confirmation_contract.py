"""Code-published schema and runtime tool for governed business document confirmation cards."""

import json
import math
import re
from collections.abc import Awaitable, Callable
from typing import Any, Literal, cast

from langchain.tools import ToolRuntime
from langchain_core.tools import BaseTool, StructuredTool
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictFloat,
    StrictInt,
    StrictStr,
    field_validator,
    model_validator,
)

from eap_api.control_errors import ControlError
from eap_api.redaction import redact
from eap_api.tool_hash import args_digest

COMPONENT_ID = "eap:business-action-card"
TOOL_ID = "builtin:confirm_action"
TOOL_NAME = "confirm_action"
TARGET_TOOL_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,64}\Z")
MAX_TARGET_ARGS_BYTES = 8000

ActionType = Literal["create", "review", "unreview", "update", "delete", "submit"]
RequestConfirmation = Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]]

CONFIRMATION_GUIDANCE = (
    "confirm_action 用于在执行创建单据、审核、弃审、变更、作废或删除等业务写操作前，"
    "向用户展示结构化的业务单据确认卡片并等待明确确认。卡片支持三种单据结构："
    "①单表（仅填 header_fields，适用于审核/弃审/状态变更）；"
    "②主子表（header_fields + columns/rows 或单元素 tables，适用于采购订单/入库单/委外单）；"
    "③一主多子表（header_fields + 多个 tables 页签，如物料明细+付款计划/工艺路线）。"
    "调用受服务端强保护的业务写入工具前，必须同时传入 target_tool（目标写工具准确名称）和 "
    "target_arguments（后续调用该写工具时将传入的完整 JSON 参数对象），服务端会按二者哈希校验并一次性核销放行。"
    "当缺少必填业务信息或存在实体歧义需要向用户追问时，应使用 ask_user_question，不要与 confirm_action 混用。"
    "confirm_action 必须单独调用，等待确认期间停止模型和工具调度。"
    "只有当 confirm_action 返回 status='confirmed' 时才可执行正式写入工具；"
    "若返回 status='cancelled'，必须立即中止本次写入并礼貌告知用户，不得擅自重试或执行写入。"
)


class ConfirmationModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class DocumentField(ConfirmationModel):
    label: str = Field(strict=True, min_length=1, max_length=60)
    value: str = Field(strict=True, min_length=1, max_length=300)
    emphasis: bool = Field(default=False, strict=True)


class DocumentColumn(ConfirmationModel):
    key: str = Field(strict=True, pattern=r"^[A-Za-z0-9_.-]{1,48}$")
    label: str = Field(strict=True, min_length=1, max_length=60)
    align: Literal["start", "end"] = "start"


def _validate_columns_and_rows(
    columns: list[DocumentColumn],
    rows: list[dict[str, StrictStr | StrictInt | StrictFloat]],
) -> None:
    column_keys = [col.key for col in columns]
    if len(set(column_keys)) != len(column_keys):
        raise ValueError("明细列 key 不能重复")
    if rows and not columns:
        raise ValueError("提供明细行 rows 时必须同时声明 columns")
    allowed_keys = set(column_keys)
    for row in rows:
        unknown = set(row.keys()) - allowed_keys
        if unknown:
            raise ValueError(f"明细行包含未声明的列：{', '.join(sorted(unknown)[:5])}")
        for cell in row.values():
            if type(cell) is bool:
                raise ValueError("明细单元格仅支持文本或数字")
            if isinstance(cell, (int, float)):
                if not math.isfinite(float(cell)) or abs(float(cell)) > 1e15:
                    raise ValueError("明细数值超出允许范围")
            elif len(cell) > 300:
                raise ValueError("明细单元格文本不得超过 300 字符")


class DocumentTable(ConfirmationModel):
    title: str = Field(strict=True, min_length=1, max_length=80)
    columns: list[DocumentColumn] = Field(min_length=1, max_length=12)
    rows: list[dict[str, StrictStr | StrictInt | StrictFloat]] = Field(
        default_factory=lambda: list[dict[str, StrictStr | StrictInt | StrictFloat]](),
        max_length=50,
    )
    totals: list[DocumentField] = Field(default_factory=lambda: list[DocumentField](), max_length=6)

    @model_validator(mode="after")
    def validate_subtable(self) -> "DocumentTable":
        _validate_columns_and_rows(self.columns, self.rows)
        return self


class ConfirmActionInput(ConfirmationModel):
    action_type: ActionType = "create"
    document_type: str = Field(strict=True, min_length=1, max_length=60)
    title: str = Field(strict=True, min_length=1, max_length=120)
    summary: str | None = Field(default=None, max_length=500)
    reference_id: str | None = Field(default=None, max_length=120)
    header_fields: list[DocumentField] = Field(min_length=1, max_length=16)
    items_title: str | None = Field(default=None, max_length=80)
    columns: list[DocumentColumn] = Field(
        default_factory=lambda: list[DocumentColumn](), max_length=12
    )
    rows: list[dict[str, StrictStr | StrictInt | StrictFloat]] = Field(
        default_factory=lambda: list[dict[str, StrictStr | StrictInt | StrictFloat]](),
        max_length=50,
    )
    tables: list[DocumentTable] = Field(default_factory=lambda: list[DocumentTable](), max_length=5)
    footer_totals: list[DocumentField] = Field(
        default_factory=lambda: list[DocumentField](), max_length=6
    )
    warnings: list[str] = Field(default_factory=lambda: list[str](), max_length=10)
    confirm_label: str = Field(default="确认提交", strict=True, min_length=1, max_length=40)
    cancel_label: str = Field(default="取消", strict=True, min_length=1, max_length=40)
    target_tool: str | None = Field(
        default=None,
        max_length=64,
        description="受服务端强保护写工具的准确名称；传入后服务端将按此工具与 target_arguments 绑定放行。",
    )
    target_arguments: dict[str, Any] | None = Field(
        default=None,
        description="后续调用 target_tool 时将传入的完整参数对象；仅用于服务端签名校验，不在确认卡展示。",
    )

    @field_validator("summary", "reference_id", "items_title", "target_tool")
    @classmethod
    def blank_optional_to_none(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("target_tool")
    @classmethod
    def validate_target_tool(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if not TARGET_TOOL_PATTERN.fullmatch(value):
            raise ValueError("target_tool 名称格式无效")
        return value

    @field_validator("target_arguments")
    @classmethod
    def validate_target_arguments(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        if value is None:
            return None
        try:
            encoded = json.dumps(value, ensure_ascii=False, allow_nan=False)
        except (TypeError, ValueError) as exc:
            raise ValueError("target_arguments 必须是合法的 JSON 对象") from exc
        if len(encoded.encode("utf-8")) > MAX_TARGET_ARGS_BYTES:
            raise ValueError("target_arguments 超出允许大小上限")
        return value

    @field_validator("warnings")
    @classmethod
    def validate_warnings(cls, value: list[str]) -> list[str]:
        cleaned: list[str] = []
        for item in value:
            text = item.strip()
            if not text:
                raise ValueError("提醒内容不能为空")
            if len(text) > 300:
                raise ValueError("单条提醒不得超过 300 字符")
            cleaned.append(text)
        return cleaned

    @model_validator(mode="after")
    def validate_table_consistency(self) -> "ConfirmActionInput":
        _validate_columns_and_rows(self.columns, self.rows)
        if len(self.rows) + sum(len(table.rows) for table in self.tables) > 150:
            raise ValueError("所有明细表总行数不得超过 150 行")
        if self.target_arguments is not None and not self.target_tool:
            raise ValueError("提供 target_arguments 时必须同时指定 target_tool")
        return self


class ConfirmationDecision(ConfirmationModel):
    decision: Literal["confirmed", "cancelled"]
    comment: str = Field(default="", strict=True, max_length=500)


class ConfirmActionResult(ConfirmationModel):
    confirmation_id: str
    run_id: str
    status: Literal["confirmed", "cancelled"]
    comment: str = Field(default="", max_length=500)


def has_confirmation_component(components: Any) -> bool:
    if isinstance(components, (list, tuple)):
        for raw in cast(list[Any], components):
            if isinstance(raw, dict):
                item = cast(dict[str, Any], raw)
                version = item.get("version")
                if item.get("id") == COMPONENT_ID and type(version) is int and version >= 1:
                    return True
    return False


def compute_target_binding(payload: dict[str, Any]) -> tuple[str | None, str | None]:
    """Validate and extract canonical (target_tool, target_args_hash) binding before scrubbing."""
    validated = ConfirmActionInput.model_validate(payload)
    if not validated.target_tool:
        return None, None
    args = validated.target_arguments if validated.target_arguments is not None else {}
    return validated.target_tool, args_digest(args)


def scrub_confirmation_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Validate and redact sensitive strings before persisting or streaming confirmation cards."""
    validated = ConfirmActionInput.model_validate(payload).model_dump(mode="json")
    # Never echo raw target_arguments into UI card payloads; server stores only its hash.
    validated["target_arguments"] = None
    for field_list in ("header_fields", "footer_totals"):
        for item in validated[field_list]:
            item["label"] = redact(item["label"])
            item["value"] = redact(item["value"])
    for key in ("document_type", "title", "summary", "reference_id", "items_title"):
        if isinstance(validated.get(key), str):
            validated[key] = redact(validated[key])
    validated["warnings"] = [redact(item) for item in validated["warnings"]]
    for row in validated["rows"]:
        for key, value in list(row.items()):
            if isinstance(value, str):
                row[key] = redact(value)
    for table in validated["tables"]:
        table["title"] = redact(table["title"])
        for col in table["columns"]:
            col["label"] = redact(col["label"])
        for row in table["rows"]:
            for key, value in list(row.items()):
                if isinstance(value, str):
                    row[key] = redact(value)
        for total in table["totals"]:
            total["label"] = redact(total["label"])
            total["value"] = redact(total["value"])
    return validated


def confirmation_result(raw: object) -> dict[str, Any]:
    result = ConfirmActionResult.model_validate(raw).model_dump(mode="json")
    result["comment"] = redact(result["comment"])
    return result


def confirm_action_tool(request_confirmation: RequestConfirmation | None = None) -> BaseTool:
    async def confirm_action(
        action_type: ActionType = "create",
        document_type: str = "",
        title: str = "",
        summary: str | None = None,
        reference_id: str | None = None,
        header_fields: list[DocumentField] | None = None,
        items_title: str | None = None,
        columns: list[DocumentColumn] | None = None,
        rows: list[dict[str, str | int | float]] | None = None,
        tables: list[DocumentTable] | None = None,
        footer_totals: list[DocumentField] | None = None,
        warnings: list[str] | None = None,
        confirm_label: str = "确认提交",
        cancel_label: str = "取消",
        target_tool: str | None = None,
        target_arguments: dict[str, Any] | None = None,
        runtime: ToolRuntime[Any, Any] | None = None,
    ) -> str:
        payload = ConfirmActionInput.model_validate(
            {
                "action_type": action_type,
                "document_type": document_type,
                "title": title,
                "summary": summary,
                "reference_id": reference_id,
                "header_fields": header_fields or [],
                "items_title": items_title,
                "columns": columns or [],
                "rows": rows or [],
                "tables": tables or [],
                "footer_totals": footer_totals or [],
                "warnings": warnings or [],
                "confirm_label": confirm_label,
                "cancel_label": cancel_label,
                "target_tool": target_tool,
                "target_arguments": target_arguments,
            }
        ).model_dump(mode="json")
        if request_confirmation is None or runtime is None or runtime.tool_call_id is None:
            raise ControlError(
                409, "confirmation_context_required", "单据确认工具需要当前运行的持久化上下文。"
            )
        result = await request_confirmation(runtime.tool_call_id, payload)
        return json.dumps(result, ensure_ascii=False)

    tool = StructuredTool.from_function(
        name=TOOL_NAME,
        description=CONFIRMATION_GUIDANCE,
        coroutine=confirm_action,
        args_schema=ConfirmActionInput.model_json_schema(),
        infer_schema=False,
    )
    tool.metadata = {"eap_ui_component": COMPONENT_ID}
    return tool
