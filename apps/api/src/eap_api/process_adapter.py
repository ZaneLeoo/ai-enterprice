"""Model-agnostic process events and user-facing tool-error normalization."""

import json
import re
from dataclasses import dataclass, field
from typing import Any, cast

from eap_api.events import emit_event

PROCESS_GUIDANCE = (
    "内部分析第一句话直接概括本次意图，使用简洁中文，不输出英文草稿或提示词片段。"
    "调用工具前优先用一句不超过 60 字的自然中文说明即将执行的动作；禁止自我纠结、反复假设或重复铺垫。"
    "工具参数、返回结果和错误详情已经在执行过程展示；最终回答只做自然语言总结和原因解释，"
    "不要重复粘贴原始 JSON、错误字典或完整工具返回。"
)
TOOL_FAILURE_FALLBACK = "工具调用失败，请检查执行详情后重试。"
_FENCED_JSON = re.compile(r"```(?:json)?\s*(\{[\s\S]*?\})\s*```", re.IGNORECASE)


def _is_error_payload(value: object) -> bool:
    if not isinstance(value, dict):
        return False
    payload = cast(dict[str, Any], value)
    return "error" in payload or "error_code" in payload or payload.get("status") == "error"


def redact_tool_error_json(text: str, enabled: bool) -> tuple[str, int]:
    """Silently remove redundant tool error objects from the final answer."""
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
        return ""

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
        cursor = index + end
        index = cursor
        removed += 1
    if removed:
        output.append(cleaned[cursor:])
        cleaned = "".join(output)
        cleaned = re.sub(r"\n\s*\n\s*\n+", "\n\n", cleaned).strip()
        if not cleaned:
            cleaned = TOOL_FAILURE_FALLBACK
    return cleaned, removed


@dataclass
class ToolErrorStream:
    """Stream prose while withholding only possibly redundant JSON/code blocks.

    A provider may split JSON keys, fences and string escapes across chunks.
    Never expose a candidate before deciding whether it is a tool error.
    """

    enabled: bool
    pending: str = ""
    removed: int = 0
    has_text: bool = False

    def feed(self, text: str, *, final: bool = False) -> str:
        if not self.enabled:
            return text
        self.pending += text
        output: list[str] = []
        while self.pending:
            marker = re.search(r"[\{`]", self.pending)
            if marker is None:
                output.append(self.pending)
                self.pending = ""
                break
            if marker.start():
                output.append(self.pending[: marker.start()])
                self.pending = self.pending[marker.start() :]
            if self.pending.startswith("`"):
                if len(self.pending) < 3 and not final:
                    break
                if not self.pending.startswith("```"):
                    output.append(self.pending[0])
                    self.pending = self.pending[1:]
                    continue
                end = self.pending.find("```", 3)
                if end < 0:
                    if not final:
                        break
                    # An interrupted error fence must not leak its JSON either.
                    candidate = self.pending + "\n```"
                    cleaned, removed = redact_tool_error_json(candidate, True)
                    output.append(self.pending if not removed else "")
                    self.removed += removed
                    self.pending = ""
                    break
                candidate = self.pending[: end + 3]
                cleaned, removed = redact_tool_error_json(candidate, True)
                output.append(cleaned if not removed else "")
                self.removed += removed
                self.pending = self.pending[end + 3 :]
            else:
                try:
                    value, end = json.JSONDecoder().raw_decode(self.pending)
                except ValueError:
                    if not final:
                        break
                    output.append(self.pending)
                    self.pending = ""
                    break
                if _is_error_payload(value):
                    self.removed += 1
                else:
                    output.append(self.pending[:end])
                self.pending = self.pending[end:]
        result = "".join(output)
        self.has_text = self.has_text or bool(result.strip())
        if final and self.removed and not self.has_text:
            return TOOL_FAILURE_FALLBACK
        return result


def _first_sentences(text: str, limit: int) -> str | None:
    candidate = " ".join(text.split())
    if not candidate or not any("\u4e00" <= char <= "\u9fff" for char in candidate):
        return None
    pieces = re.split(r"(?<=[。！？!?])", candidate)
    result = "".join(pieces[:2]).strip()
    if not result:
        result = candidate
    return result[:limit].strip() or None


def _first_reasoning_sentence(text: str) -> str | None:
    first_line = re.split(r"[\r\n。！？!?]", text, maxsplit=1)[0]
    return _first_sentences(first_line, 80)


@dataclass
class ProcessAdapter:
    """Convert model/tool turns into standard process events without inventing actions."""

    classified: set[str] = field(default_factory=lambda: set[str]())
    reasoning_by_part: dict[str, str] = field(default_factory=lambda: dict[str, str]())
    live_reasoning_parts: set[str] = field(default_factory=lambda: set[str]())

    def observe_reasoning(self, part_id: str, text: str) -> None:
        self.reasoning_by_part[part_id] = self.reasoning_by_part.get(part_id, "") + text

    def set_reasoning(self, part_id: str, text: str) -> None:
        self.reasoning_by_part.setdefault(part_id, text)

    async def maybe_emit_live_reasoning(self, part_id: str) -> None:
        if part_id in self.classified or part_id in self.live_reasoning_parts:
            return
        raw = self.reasoning_by_part.get(part_id, "")
        if len(raw.strip()) < 40:
            return
        parts = re.split(r"[\r\n。！？!?]", raw, maxsplit=1)
        if len(parts) < 2 or len(parts[1].strip()) < 8:
            return
        summary = _first_reasoning_sentence(raw)
        if summary is None:
            return
        self.live_reasoning_parts.add(part_id)
        self.classified.add(part_id)
        await emit_event(
            "message.segment.completed",
            {
                "part_id": f"{part_id}:process",
                "text": summary,
                "purpose": "commentary",
                "source": "reasoning_summary",
                "stage": "before_tool",
            },
        )

    async def before_tools(self, part_id: str, text: str) -> None:
        if part_id in self.classified:
            return
        self.classified.add(part_id)
        commentary = _first_sentences(text, 100)
        source = "model_commentary"
        if commentary is None:
            if part_id in self.live_reasoning_parts:
                return
            commentary = _first_reasoning_sentence(self.reasoning_by_part.get(part_id, ""))
            source = "reasoning_summary"
        if commentary is None:
            return
        await emit_event(
            "message.segment.completed",
            {
                "part_id": f"{part_id}:process",
                "text": commentary,
                "purpose": "commentary",
                "source": source,
                "stage": "before_tool",
            },
        )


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
    "TOOL_FAILURE_FALLBACK",
    "ProcessAdapter",
    "ToolErrorStream",
    "ToolFailureState",
    "emit_tool_failure",
    "redact_tool_error_json",
]
