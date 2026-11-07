"""Model-agnostic process events and user-facing tool-error normalization."""

import json
import re
from dataclasses import dataclass, field
from typing import Any, cast

from eap_api.events import emit_event

PROCESS_GUIDANCE = (
    "内部分析请尽量使用简洁中文，不输出英文草稿或提示词片段。"
    "涉及工具时，工具调用前只用一至两句说明意图和下一步动作，禁止自我纠结、反复假设或重复铺垫。"
    "工具参数、返回结果和错误详情已经在执行过程展示；最终回答只做自然语言总结和原因解释，"
    "不要重复粘贴原始 JSON、错误字典或完整工具返回。"
)
ERROR_DETAIL_PLACEHOLDER = "（工具错误详情已在执行过程展示。）"
_FENCED_JSON = re.compile(r"```(?:json)?\s*(\{[\s\S]*?\})\s*```", re.IGNORECASE)


def _is_error_payload(value: object) -> bool:
    if not isinstance(value, dict):
        return False
    payload = cast(dict[str, Any], value)
    return "error" in payload or "error_code" in payload or payload.get("status") == "error"


def redact_tool_error_json(text: str, enabled: bool) -> tuple[str, int]:
    """Remove raw tool error objects after the same details were shown in the process area."""
    if not enabled:
        return text, 0
    removed = 0

    def fenced(match: re.Match[str]) -> str:
        nonlocal removed
        try:
            value = json.loads(match.group(1))
        except (TypeError, ValueError):
            return match.group(0)
        if not _is_error_payload(value):
            return match.group(0)
        removed += 1
        return ERROR_DETAIL_PLACEHOLDER

    cleaned = _FENCED_JSON.sub(fenced, text)
    decoder = json.JSONDecoder()
    output: list[str] = []
    cursor = 0
    index = 0
    while index < len(cleaned):
        if cleaned[index] != "{":
            index += 1
            continue
        try:
            value, end = decoder.raw_decode(cleaned[index:])
        except (TypeError, ValueError):
            index += 1
            continue
        if not _is_error_payload(value):
            index += 1
            continue
        output.append(cleaned[cursor:index])
        output.append(ERROR_DETAIL_PLACEHOLDER)
        cursor = index + end
        index = cursor
        removed += 1
    if removed and cursor:
        output.append(cleaned[cursor:])
        cleaned = "".join(output)
        cleaned = re.sub(
            rf"(?:{re.escape(ERROR_DETAIL_PLACEHOLDER)}\s*){{2,}}",
            ERROR_DETAIL_PLACEHOLDER,
            cleaned,
        ).strip()
    return cleaned, removed


def _tool_label(name: str) -> str:
    return {
        "calculator": "计算器",
        "mes_get_work_order": "工单查询",
        "get_current_time": "时间查询",
        "knowledge_search": "知识检索",
        "read_file": "资料读取",
    }.get(name, name)


def _compact_commentary(text: str, fallback: str) -> tuple[str, str]:
    """Keep short Chinese model commentary; replace raw/rambling drafts with a stable action."""
    candidate = " ".join(text.split())
    if (
        candidate
        and len(candidate) <= 120
        and any("\u4e00" <= char <= "\u9fff" for char in candidate)
    ):
        pieces = re.split(r"(?<=[。！？!?])", candidate)
        candidate = "".join(pieces[:2]).strip()
        if candidate and len(candidate) <= 120:
            return candidate, "model_commentary"
    return fallback, "generated"


@dataclass
class ProcessAdapter:
    """Translate provider-specific reasoning into stable user-facing process steps."""

    classified: set[str] = field(default_factory=lambda: set[str]())
    after_tool_pending: bool = False
    after_tool_emitted: bool = False

    async def before_tools(self, part_id: str, text: str, names: list[str]) -> None:
        if part_id in self.classified:
            return
        self.classified.add(part_id)
        labels = "、".join(_tool_label(name) for name in names) or "工具"
        fallback = f"正在调用{labels}获取所需信息。"
        compact, source = _compact_commentary(text, fallback)
        await emit_event(
            "message.segment.completed",
            {
                "part_id": part_id,
                "text": compact,
                "purpose": "commentary",
                "source": source,
                "stage": "before_tool",
            },
        )
        self.after_tool_pending = True
        self.after_tool_emitted = False

    async def after_tools(self, part_id: str) -> None:
        if not self.after_tool_pending or self.after_tool_emitted:
            return
        self.after_tool_emitted = True
        await emit_event(
            "message.segment.completed",
            {
                "part_id": part_id,
                "text": "正在整理工具返回结果。",
                "purpose": "commentary",
                "source": "generated",
                "stage": "after_tool",
            },
        )

    async def finish_after_tools(self, part_id: str) -> None:
        if self.after_tool_pending and not self.after_tool_emitted:
            await self.after_tools(part_id)
        self.after_tool_pending = False


@dataclass
class ToolFailureState:
    terminal_ids: set[str] = field(default_factory=lambda: set[str]())
    has_failure: bool = False


async def emit_tool_failure(state: ToolFailureState, info: dict[str, Any], summary: str) -> None:
    """Persist at most one terminal failure event for one tool call."""
    tool_call_id = str(info["tool_call_id"])
    if tool_call_id in state.terminal_ids:
        return
    state.terminal_ids.add(tool_call_id)
    state.has_failure = True
    await emit_event("tool.failed", {**info, "summary": summary})


__all__ = [
    "PROCESS_GUIDANCE",
    "ProcessAdapter",
    "ToolFailureState",
    "emit_tool_failure",
    "redact_tool_error_json",
]
