"""Code-published schema and runtime tool for governed business document detail cards."""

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

COMPONENT_ID = "eap:business-detail-card"
TOOL_ID = "builtin:present_business_detail"
TOOL_NAME = "present_business_detail"

BUSINESS_DETAIL_GUIDANCE = (
    "当用户点击列表单号穿透、或要求查看某张具体单据的完整详情、明细行与上下游执行进度时，"
    "优先调用 present_business_detail 渲染通用业务单据详情卡片，正文仅作 1–2 句核心结论，不要重复输出大段字段清单或 Markdown 表格。"
    "参数规范：①document_type、title、reference_id、status_label 交代单据身份与当前状态；"
    "②progress_steps 展示单据全生命周期与上下游执行节点（status 取 completed/active/pending/blocked，detail 填比例/数量/日期）；"
    "③header_fields 展示完整主表属性，主子表填 columns+rows 或多子表页签填 tables，核心金额/数量汇总填 footer_totals；"
    "④存在来源单据或下游单据时填入 related_docs，用户点击即可继续穿透查看关联单据；"
    "⑤若存在高频后续动作（如去审核、查关联到货单、发起收货）可放入最多 3 个 quick_actions。"
    "严禁编造未经授权查询返回的真实单据字段或单号。"
)


class BusinessDetailModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class DetailField(BusinessDetailModel):
    label: StrictStr = Field(min_length=1, max_length=60)
    value: StrictStr = Field(min_length=1, max_length=300)
    emphasis: bool = Field(default=False, strict=True)


class DetailProgressStep(BusinessDetailModel):
    label: StrictStr = Field(min_length=1, max_length=40)
    status: Literal["completed", "active", "pending", "blocked"] = "pending"
    detail: str | None = Field(default=None, max_length=80)

    @field_validator("detail")
    @classmethod
    def blank_detail_to_none(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class DetailColumn(BusinessDetailModel):
    key: StrictStr = Field(pattern=r"^[A-Za-z0-9_.-]{1,48}$")
    label: StrictStr = Field(min_length=1, max_length=60)
    align: Literal["start", "end"] = "start"


def _validate_detail_columns_and_rows(
    columns: list[DetailColumn],
    rows: list[dict[str, StrictStr | StrictInt | StrictFloat]],
) -> None:
    keys = [col.key for col in columns]
    if len(set(keys)) != len(keys):
        raise ValueError("明细列 key 不能重复")
    if rows and not columns:
        raise ValueError("提供明细行 rows 时必须同时声明 columns")
    allowed = set(keys)
    for row in rows:
        unknown = set(row.keys()) - allowed
        if unknown:
            raise ValueError(f"明细行包含未声明的列：{', '.join(sorted(unknown)[:5])}")
        for cell in row.values():
            if type(cell) is bool:
                raise ValueError("明细单元格仅支持文本或有限数值，禁止布尔值")
            if isinstance(cell, (int, float)):
                if not math.isfinite(float(cell)) or abs(float(cell)) > 1e15:
                    raise ValueError("明细数值超出允许范围")
            elif len(cell) > 300:
                raise ValueError("明细单元格文本不得超过 300 字符")


class DetailTable(BusinessDetailModel):
    title: StrictStr = Field(min_length=1, max_length=80)
    columns: list[DetailColumn] = Field(min_length=1, max_length=12)
    rows: list[dict[str, StrictStr | StrictInt | StrictFloat]] = Field(
        default_factory=lambda: list[dict[str, StrictStr | StrictInt | StrictFloat]](),
        max_length=80,
    )
    totals: list[DetailField] = Field(default_factory=list[DetailField], max_length=6)

    @model_validator(mode="after")
    def validate_table(self) -> "DetailTable":
        _validate_detail_columns_and_rows(self.columns, self.rows)
        return self


class DetailRelatedDoc(BusinessDetailModel):
    relation: StrictStr = Field(min_length=1, max_length=30)
    doc_type: StrictStr = Field(min_length=1, max_length=40)
    reference_id: StrictStr = Field(min_length=1, max_length=120)
    status: str | None = Field(default=None, max_length=40)
    summary: str | None = Field(default=None, max_length=140)
    prompt: str | None = Field(default=None, max_length=240)

    @field_validator("status", "summary", "prompt")
    @classmethod
    def blank_optional_to_none(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class DetailQuickAction(BusinessDetailModel):
    label: StrictStr = Field(min_length=1, max_length=30)
    prompt: StrictStr = Field(min_length=1, max_length=240)
    tone: Literal["primary", "default"] = "default"


class BusinessDetailCardInput(BusinessDetailModel):
    document_type: StrictStr = Field(min_length=1, max_length=60)
    title: StrictStr = Field(min_length=1, max_length=120)
    reference_id: StrictStr = Field(min_length=1, max_length=120)
    status_label: str | None = Field(default=None, max_length=40)
    status_tone: Literal["neutral", "info", "success", "warning", "danger"] = "neutral"
    subtitle: str | None = Field(default=None, max_length=200)
    progress_steps: list[DetailProgressStep] = Field(
        default_factory=list[DetailProgressStep], max_length=8
    )
    header_fields: list[DetailField] = Field(min_length=1, max_length=20)
    items_title: str | None = Field(default=None, max_length=80)
    columns: list[DetailColumn] = Field(default_factory=list[DetailColumn], max_length=12)
    rows: list[dict[str, StrictStr | StrictInt | StrictFloat]] = Field(
        default_factory=lambda: list[dict[str, StrictStr | StrictInt | StrictFloat]](),
        max_length=80,
    )
    tables: list[DetailTable] = Field(default_factory=list[DetailTable], max_length=5)
    footer_totals: list[DetailField] = Field(default_factory=list[DetailField], max_length=6)
    related_docs: list[DetailRelatedDoc] = Field(
        default_factory=list[DetailRelatedDoc], max_length=12
    )
    quick_actions: list[DetailQuickAction] = Field(
        default_factory=list[DetailQuickAction], max_length=3
    )
    notes: list[StrictStr] = Field(default_factory=list[StrictStr], max_length=6)

    @field_validator("status_label", "subtitle", "items_title")
    @classmethod
    def blank_optional_to_none(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("notes")
    @classmethod
    def validate_notes(cls, value: list[str]) -> list[str]:
        cleaned: list[str] = []
        for item in value:
            text = item.strip()
            if not text:
                raise ValueError("备注条目不能为空")
            if len(text) > 300:
                raise ValueError("单条备注不得超过 300 字符")
            cleaned.append(text)
        return cleaned

    @model_validator(mode="after")
    def validate_detail_tables(self) -> "BusinessDetailCardInput":
        _validate_detail_columns_and_rows(self.columns, self.rows)
        if len(self.rows) + sum(len(t.rows) for t in self.tables) > 200:
            raise ValueError("所有明细表总行数不得超过 200 行")
        return self


def has_business_detail_component(components: Any) -> bool:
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


def scrub_business_detail_payload(raw: dict[str, Any]) -> dict[str, Any]:
    """Validate and redact sensitive strings before persisting or streaming detail cards."""
    validated = BusinessDetailCardInput.model_validate(raw).model_dump(mode="json")
    for key in (
        "document_type",
        "title",
        "reference_id",
        "status_label",
        "subtitle",
        "items_title",
    ):
        if isinstance(validated.get(key), str):
            validated[key] = _redact_text(validated[key])
    for step in validated["progress_steps"]:
        step["label"] = _redact_text(step["label"])
        if isinstance(step.get("detail"), str):
            step["detail"] = _redact_text(step["detail"])
    for field_list in ("header_fields", "footer_totals"):
        for item in validated[field_list]:
            item["label"] = _redact_text(item["label"])
            item["value"] = _redact_text(item["value"])
    for col in validated["columns"]:
        col["label"] = _redact_text(col["label"])
    for row in validated["rows"]:
        for key, val in list(row.items()):
            if isinstance(val, str):
                row[key] = _redact_text(val)
    for table in validated["tables"]:
        table["title"] = _redact_text(table["title"])
        for col in table["columns"]:
            col["label"] = _redact_text(col["label"])
        for row in table["rows"]:
            for key, val in list(row.items()):
                if isinstance(val, str):
                    row[key] = _redact_text(val)
        for total in table["totals"]:
            total["label"] = _redact_text(total["label"])
            total["value"] = _redact_text(total["value"])
    for doc in validated["related_docs"]:
        for key in ("relation", "doc_type", "reference_id", "status", "summary", "prompt"):
            if isinstance(doc.get(key), str):
                doc[key] = _redact_text(doc[key])
    for action in validated["quick_actions"]:
        action["label"] = _redact_text(action["label"])
        action["prompt"] = _redact_text(action["prompt"])
    validated["notes"] = [_redact_text(note) for note in validated["notes"]]
    return validated


def business_detail_result(raw: Any) -> dict[str, Any]:
    """Validate structured present_business_detail result before streaming or persistence."""
    if not isinstance(raw, dict):
        raise ValueError("不是受支持的 present_business_detail 结果。")  # noqa: TRY004
    payload = cast(dict[str, Any], raw)
    if "error" in payload:
        error_code = payload.get("error")
        if not isinstance(error_code, str) or not error_code.strip():
            raise ValueError("无效的 present_business_detail 错误结果。")
        result: dict[str, Any] = {"error": _redact_text(error_code.strip())[:80]}
        message = payload.get("message")
        if isinstance(message, str) and message.strip():
            result["message"] = _redact_text(message.strip())[:500]
        return result
    if payload.get("ui_component") != COMPONENT_ID or not isinstance(payload.get("data"), dict):
        raise ValueError("不是受支持的 present_business_detail 结果。")
    return {
        "ui_component": COMPONENT_ID,
        "data": scrub_business_detail_payload(cast(dict[str, Any], payload["data"])),
    }


def present_business_detail_tool() -> BaseTool:
    def present_business_detail(**kwargs: Any) -> str:
        try:
            scrubbed = scrub_business_detail_payload(kwargs)
            result: dict[str, Any] = {"ui_component": COMPONENT_ID, "data": scrubbed}
        except (ValueError, ValidationError) as exc:
            result = {"error": "invalid_business_detail", "message": str(exc)}
        return json.dumps(result, ensure_ascii=False, allow_nan=False)

    tool = StructuredTool.from_function(
        name=TOOL_NAME,
        description=BUSINESS_DETAIL_GUIDANCE,
        func=present_business_detail,
        args_schema=BusinessDetailCardInput.model_json_schema(),
        infer_schema=False,
    )
    tool.metadata = {"eap_ui_component": COMPONENT_ID}
    return tool
