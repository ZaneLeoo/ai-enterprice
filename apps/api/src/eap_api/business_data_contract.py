"""Code-published schema and runtime tool for governed business data list cards."""

import json
import math
from typing import Any, Literal, cast

from langchain_core.tools import BaseTool, StructuredTool
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictFloat,
    StrictInt,
    StrictStr,
    ValidationError,
    field_validator,
    model_validator,
)

from eap_api.redaction import redact

COMPONENT_ID = "eap:business-data-card"
TOOL_ID = "builtin:present_business_data"
TOOL_NAME = "present_business_data"

BUSINESS_DATA_GUIDANCE = (
    "当展示业务查询列表、业务台账、单据明细列表或多字段核对清单时，优先调用 present_business_data "
    "渲染通用业务数据列表卡片，正文仅作简短结论概括，不要重复输出大段 Markdown 表格。"
    "参数规范：①核心汇总 KPI 放入 summary_metrics 置顶展示（最多 6 项）；"
    "②最核心的 2–4 列设 priority='primary'（且不设 combine_under），可将 1–2 个辅助描述列通过 "
    "combine_under 挂在对应主列 key 下方作为精简主视图副行，实现零横向滚动一屏概览；"
    "其余核对字段设 priority='secondary' 供用户按需点击「展开完整 N 列」查看；"
    "③若列表含可下钻的单据号/主编号列，填 drilldown_column（指向该列 key）及可选 drilldown_prompt（占位符固定写 {value}），"
    "用户点击单号即可一键查整单详情与上下游进度；"
    "④若列表记录支持后续批量动作（如未审核单据可批量审核），可填 row_selection（id_column、action_label、prompt_template 占位符固定写 {values}）开启行复选框；"
    "⑤筛选范围与计算口径填入 scope_note；无匹配数据时 rows 传 [] 并可填 empty_message。"
    "只展示已获授权查询返回的真实业务数据，不得编造记录。"
    "若需要绘制折线图、柱状图、面积图、饼图、时间线、步骤条或自由多组件看板，仍调用 present。"
)


class BusinessDataModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class DataMetric(BusinessDataModel):
    label: StrictStr = Field(min_length=1, max_length=40)
    value: StrictStr = Field(min_length=1, max_length=80)
    emphasis: bool = Field(default=False, strict=True)


class DataColumn(BusinessDataModel):
    key: StrictStr = Field(pattern=r"^[A-Za-z0-9_.-]{1,48}$")
    label: StrictStr = Field(min_length=1, max_length=60)
    align: Literal["start", "end"] = "start"
    priority: Literal["primary", "secondary"] = "primary"
    combine_under: StrictStr | None = None

    @field_validator("combine_under")
    @classmethod
    def blank_combine_under_to_none(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class DataRowSelection(BusinessDataModel):
    id_column: StrictStr = Field(pattern=r"^[A-Za-z0-9_.-]{1,48}$")
    action_label: StrictStr = Field(min_length=1, max_length=30)
    prompt_template: str | None = Field(default=None, max_length=300)
    max_select: int = Field(default=20, ge=1, le=20, strict=True)

    @field_validator("prompt_template")
    @classmethod
    def blank_prompt_to_none(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class BusinessDataCardInput(BusinessDataModel):
    title: StrictStr = Field(min_length=1, max_length=120)
    subtitle: str | None = Field(default=None, max_length=200)
    entity_badge: str | None = Field(default=None, max_length=40)
    summary_metrics: list[DataMetric] = Field(default_factory=list[DataMetric], max_length=6)
    columns: list[DataColumn] = Field(min_length=1, max_length=16)
    rows: list[dict[str, StrictStr | StrictInt | StrictFloat]] = Field(default=..., max_length=100)
    drilldown_column: StrictStr | None = None
    drilldown_prompt: str | None = Field(default=None, max_length=240)
    row_selection: DataRowSelection | None = None
    scope_note: str | None = Field(default=None, max_length=500)
    empty_message: str | None = Field(default=None, max_length=200)

    @field_validator(
        "subtitle",
        "entity_badge",
        "drilldown_column",
        "drilldown_prompt",
        "scope_note",
        "empty_message",
    )
    @classmethod
    def blank_optional_to_none(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @model_validator(mode="after")
    def validate_columns_and_rows(self) -> "BusinessDataCardInput":
        keys = [col.key for col in self.columns]
        if len(set(keys)) != len(keys):
            raise ValueError("列表列 key 不能重复")
        cols_by_key = {col.key: col for col in self.columns}
        primary_standalone = [
            col for col in self.columns if col.priority == "primary" and col.combine_under is None
        ]
        if not primary_standalone:
            raise ValueError("至少需要 1 个独立主列（priority='primary' 且未设置 combine_under）")
        for col in self.columns:
            if col.combine_under is None:
                continue
            if col.combine_under == col.key:
                raise ValueError(f"列 {col.key} 的 combine_under 不能指向自身")
            target = cols_by_key.get(col.combine_under)
            if target is None:
                raise ValueError(f"列 {col.key} 的 combine_under 目标列 {col.combine_under} 不存在")
            if target.priority != "primary" or target.combine_under is not None:
                raise ValueError(
                    f"列 {col.key} 的 combine_under 必须指向独立主列（priority='primary' 且无 combine_under）"
                )
        allowed_keys = set(keys)
        if self.drilldown_column is not None and self.drilldown_column not in allowed_keys:
            raise ValueError(f"drilldown_column 指定的列 {self.drilldown_column} 不存在")
        if self.row_selection is not None and self.row_selection.id_column not in allowed_keys:
            raise ValueError(
                f"row_selection.id_column 指定的列 {self.row_selection.id_column} 不存在"
            )
        for row in self.rows:
            unknown = set(row.keys()) - allowed_keys
            if unknown:
                raise ValueError(f"数据行包含未声明的列：{', '.join(sorted(unknown)[:5])}")
            for cell in row.values():
                if type(cell) is bool:
                    raise ValueError("数据单元格仅支持文本或有限数值，禁止布尔值")
                if isinstance(cell, (int, float)):
                    if not math.isfinite(float(cell)) or abs(float(cell)) > 1e15:
                        raise ValueError("数据单元格数值必须有限且绝对值不超过 1e15")
                elif len(cell) > 300:
                    raise ValueError("数据单元格文本不得超过 300 字符")
        return self


def has_business_data_component(components: Any) -> bool:
    if isinstance(components, (list, tuple)):
        for raw in cast(list[Any], components):
            if isinstance(raw, dict):
                item = cast(dict[str, Any], raw)
                version = item.get("version")
                if item.get("id") == COMPONENT_ID and type(version) is int and version >= 1:
                    return True
    return False


def _redact_text(value: str) -> str:
    cleaned = redact(value)
    if isinstance(cleaned, str):
        return cleaned
    return json.dumps(cleaned, ensure_ascii=False)[:2000]


def scrub_business_data_payload(raw: dict[str, Any]) -> dict[str, Any]:
    """Validate and redact sensitive strings before persisting or streaming data cards."""
    validated = BusinessDataCardInput.model_validate(raw).model_dump(mode="json")
    for key in (
        "title",
        "subtitle",
        "entity_badge",
        "drilldown_prompt",
        "scope_note",
        "empty_message",
    ):
        if isinstance(validated.get(key), str):
            validated[key] = _redact_text(validated[key])
    row_sel = validated.get("row_selection")
    if isinstance(row_sel, dict):
        row_sel_dict = cast(dict[str, Any], row_sel)
        row_sel_dict["action_label"] = _redact_text(str(row_sel_dict["action_label"]))
        if isinstance(row_sel_dict.get("prompt_template"), str):
            row_sel_dict["prompt_template"] = _redact_text(str(row_sel_dict["prompt_template"]))
    for metric in validated["summary_metrics"]:
        metric["label"] = _redact_text(metric["label"])
        metric["value"] = _redact_text(metric["value"])
    for col in validated["columns"]:
        col["label"] = _redact_text(col["label"])
    for row in validated["rows"]:
        for key, value in list(row.items()):
            if isinstance(value, str):
                row[key] = _redact_text(value)
    return validated


def business_data_result(raw: Any) -> dict[str, Any]:
    """Validate structured present_business_data result before streaming or persistence."""
    if not isinstance(raw, dict):
        raise ValueError("不是受支持的 present_business_data 结果。")  # noqa: TRY004 -- uniform ValueError validation contract
    payload = cast(dict[str, Any], raw)
    if "error" in payload:
        error_code = payload.get("error")
        if not isinstance(error_code, str) or not error_code.strip():
            raise ValueError("无效的 present_business_data 错误结果。")
        result: dict[str, Any] = {"error": _redact_text(error_code.strip())[:80]}
        message = payload.get("message")
        if isinstance(message, str) and message.strip():
            result["message"] = _redact_text(message.strip())[:500]
        return result
    if payload.get("ui_component") != COMPONENT_ID or not isinstance(payload.get("data"), dict):
        raise ValueError("不是受支持的 present_business_data 结果。")
    return {
        "ui_component": COMPONENT_ID,
        "data": scrub_business_data_payload(cast(dict[str, Any], payload["data"])),
    }


def present_business_data_tool() -> BaseTool:
    def present_business_data(**kwargs: Any) -> str:
        try:
            scrubbed = scrub_business_data_payload(kwargs)
            result: dict[str, Any] = {"ui_component": COMPONENT_ID, "data": scrubbed}
        except (ValueError, ValidationError) as exc:
            result = {"error": "invalid_business_data", "message": str(exc)}
        return json.dumps(result, ensure_ascii=False, allow_nan=False)

    tool = StructuredTool.from_function(
        name=TOOL_NAME,
        description=BUSINESS_DATA_GUIDANCE,
        func=present_business_data,
        args_schema=BusinessDataCardInput.model_json_schema(),
        infer_schema=False,
    )
    tool.metadata = {"eap_ui_component": COMPONENT_ID}
    return tool
