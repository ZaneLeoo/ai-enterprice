"""The platform boundary around Deep Agents; the harness owns the Agent loop."""

import asyncio
import json
from collections.abc import Awaitable, Callable, Mapping, Sequence
from time import perf_counter
from typing import Any, Literal, cast
from uuid import uuid4

import httpx
from deepagents import (
    FilesystemMiddleware,
    GeneralPurposeSubagentProfile,
    HarnessProfile,
    create_deep_agent,  # pyright: ignore[reportUnknownVariableType] -- upstream untyped Callable
    register_harness_profile,
)
from deepagents.backends import StateBackend
from deepagents.backends.utils import create_file_data
from jsonschema.exceptions import ValidationError as JsonSchemaValidationError
from langchain.agents.middleware import ModelCallLimitMiddleware
from langchain.agents.middleware.model_call_limit import ModelCallLimitExceededError
from langchain.agents.middleware.todo import Todo
from langchain.agents.middleware.types import AgentMiddleware, ModelRequest, ModelResponse
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.errors import GraphInterrupt, GraphRecursionError
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.types import Command
from langsmith import tracing_context  # pyright: ignore[reportUnknownVariableType] -- upstream Mapping
from openai import APIError, APITimeoutError
from pydantic import BaseModel, Field
from pydantic import ValidationError as PydanticValidationError
from pydantic_settings import BaseSettings, SettingsConfigDict

from eap_api.artifact_contract import ARTIFACT_GUIDANCE, FORMATS, artifact_call_id, job_receipt
from eap_api.business_data_contract import (
    BUSINESS_DATA_GUIDANCE,
    business_data_result,
    has_business_data_component,
)
from eap_api.business_data_contract import (
    COMPONENT_ID as BUSINESS_DATA_COMPONENT_ID,
)
from eap_api.business_data_contract import (
    TOOL_NAME as BUSINESS_DATA_TOOL_NAME,
)
from eap_api.business_detail_contract import (
    BUSINESS_DETAIL_GUIDANCE,
    business_detail_result,
    has_business_detail_component,
)
from eap_api.business_detail_contract import (
    COMPONENT_ID as BUSINESS_DETAIL_COMPONENT_ID,
)
from eap_api.business_detail_contract import (
    TOOL_NAME as BUSINESS_DETAIL_TOOL_NAME,
)
from eap_api.confirmation_contract import (
    CONFIRMATION_GUIDANCE,
    confirmation_result,
    has_confirmation_component,
)
from eap_api.confirmation_contract import (
    TOOL_NAME as CONFIRMATION_TOOL_NAME,
)
from eap_api.control_errors import ControlError
from eap_api.control_tools import BUILTIN_ICONS, BUILTIN_LABELS
from eap_api.events import emit_event
from eap_api.generative_ui import COMPONENT_ID as GENERATIVE_UI_ID
from eap_api.generative_ui import PRESENT_GUIDANCE, has_component, presentation_result
from eap_api.interaction_contract import (
    INTERACTION_NAMES,
    QUESTION_GUIDANCE,
    GovernedTodoMiddleware,
    interaction_result,
)
from eap_api.knowledge_contract import KNOWLEDGE_TOOL_NAME, knowledge_sources
from eap_api.model_adapter import create_chat_model
from eap_api.model_config import ModelSettings
from eap_api.process_adapter import (
    PROCESS_GUIDANCE,
    ProcessAdapter,
    ToolErrorStream,
    ToolFailureState,
    emit_tool_failure,
    redact_tool_error_json,
)
from eap_api.sandbox_contract import (
    SANDBOX_GUIDANCE,
    SANDBOX_TOOL_NAME,
    sandbox_receipt,
    sandbox_result_slot,
    tool_routing_guidance,
)
from eap_api.usage_telemetry import RunUsageAccumulator
from eap_api.web_contract import WEB_GUIDANCE, WEB_TOOL_NAMES, web_previews, web_sources
from eap_api.workspace import (
    WORKSPACE_GUIDANCE,
    WORKSPACE_TOOL_NAMES,
    workspace_change_receipt,
    workspace_change_slot,
)


class AgentSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="EAP_AGENT_", extra="ignore", frozen=True)
    max_model_calls: int = Field(default=12, ge=1, le=30)
    max_graph_steps: int = Field(default=64, ge=4, le=256)
    timeout_seconds: float = Field(default=120, ge=1, le=300, allow_inf_nan=False)
    max_output_tokens: int = Field(default=4096, ge=16, le=16384)


class AgentRunError(Exception):
    def __init__(
        self,
        code: Literal[
            "agent_timeout",
            "agent_step_limit",
            "model_unavailable",
            "empty_response",
            "output_limit",
        ],
    ) -> None:
        self.code = code
        super().__init__(code)


class AgentReply(BaseModel):
    reply: str
    model_calls: int


class AgentPaused(Exception):
    """The graph committed an interrupt checkpoint; no model/tool remains executing."""


_HIDDEN_SCOPED_FIELDS = frozenset(
    {"tenant_id", "user_id", "context_token", "idempotency_key", "agent_context_id"}
)


_EMPTY_RECOVERY_PROMPT = (
    "请基于上述工具返回结果，直接向用户输出简洁、完整的简体中文最终答复，不要返回空内容。"
)


def _is_empty_final_model_response(response: ModelResponse[Any]) -> bool:
    raw_result: Any = getattr(response, "result", None)
    if not isinstance(raw_result, list):
        return False
    result = cast(list[Any], raw_result)
    if len(result) != 1:
        return False
    message: Any = result[0]
    if not isinstance(message, AIMessage):
        return False
    if message.response_metadata.get("finish_reason") == "length":
        return False
    return not message.text.strip() and not message.tool_calls


def _format_tool_validation_error(
    error: JsonSchemaValidationError | PydanticValidationError,
) -> str:
    if isinstance(error, JsonSchemaValidationError):
        parts = [
            f"[{part}]" if isinstance(part, int) else (f".{part}" if idx > 0 else str(part))
            for idx, part in enumerate(error.absolute_path)
        ]
        location = "".join(parts) or "root"
        detail = f"工具参数校验失败（{location}）：{error.message}"
        if error.validator == "additionalProperties" and isinstance(error.schema, dict):
            raw_props = error.schema.get("properties")
            if isinstance(raw_props, dict):
                allowed = sorted(
                    str(key)
                    for key in cast(dict[str, Any], raw_props)
                    if str(key) not in _HIDDEN_SCOPED_FIELDS
                )
                if allowed:
                    detail += f"；允许的字段：{', '.join(allowed)}"
        return detail[:600]
    items: list[str] = []
    for issue in error.errors()[:4]:
        loc = ".".join(str(part) for part in issue.get("loc", ())) or "root"
        msg = str(issue.get("msg", "参数无效"))
        items.append(f"{loc}: {msg}")
    return ("工具参数校验失败：" + "；".join(items))[:600]


class AllowedToolsMiddleware(AgentMiddleware[Any, Any, Any]):
    """Fail closed at discovery AND execution, including future harness defaults."""

    def __init__(
        self,
        tools: Sequence[BaseTool],
        documents: dict[str, str] | None = None,
        guard: Callable[[], Awaitable[None]] | None = None,
        *,
        ui_components: Sequence[dict[str, Any]] = (),
        tool_timeout: float = 15,
        pending_images: list[tuple[str, str]] | None = None,
        on_knowledge_sources: Callable[[str], Awaitable[None]] | None = None,
    ) -> None:
        tools = [
            tool
            for tool in tools
            if (tool.name != "present" or has_component(ui_components))
            and (tool.name != CONFIRMATION_TOOL_NAME or has_confirmation_component(ui_components))
            and (tool.name != BUSINESS_DATA_TOOL_NAME or has_business_data_component(ui_components))
            and (
                tool.name != BUSINESS_DETAIL_TOOL_NAME
                or has_business_detail_component(ui_components)
            )
        ]
        self.documents = documents or {}
        self.allowed = frozenset(
            [*(tool.name for tool in tools), *(["read_file"] if documents else [])]
        )
        self.guard = guard
        self.failure_state = ToolFailureState()
        self.tool_timeout = tool_timeout
        self.pending_images = pending_images if pending_images is not None else []
        self.on_knowledge_sources = on_knowledge_sources
        self.usage = RunUsageAccumulator()
        self.tool_metadata = {tool.name: tool.metadata or {} for tool in tools}
        self.tool_icons = {
            tool.name: (
                str((tool.metadata or {}).get("eap_icon") or "").strip()
                or BUILTIN_ICONS.get(tool.name)
            )
            for tool in tools
        }
        self.display_names = {
            tool.name: str(
                (tool.metadata or {}).get(
                    "eap_display_name", BUILTIN_LABELS.get(tool.name, tool.name)
                )
            )
            for tool in tools
        }
        self.ui_components = [
            {"id": str(item["id"]), "version": int(item["version"])}
            for item in ui_components
            if isinstance(item.get("id"), str) and isinstance(item.get("version"), int)
        ]

    def _tool_info(self, tool_call: Mapping[str, Any]) -> dict[str, Any]:
        name = str(tool_call["name"])
        args = cast(dict[str, Any], tool_call.get("args", {}))
        file_path = args.get("file_path")
        if name == "read_file" and isinstance(file_path, str) and file_path in self.documents:
            prefix = "/skills/"
            relative = file_path[len(prefix) :] if file_path.startswith(prefix) else ""
            skill_name, separator, skill_path = relative.partition("/")
            if separator and skill_name and skill_path:
                return {
                    "category": "skill",
                    "display_name": skill_name,
                    "skill_path": skill_path,
                    "icon": "Sparkles",
                }
        icon = self.tool_icons.get(name) or BUILTIN_ICONS.get(name)
        info: dict[str, Any] = {
            "category": "tool",
            "display_name": self.display_names.get(name, BUILTIN_LABELS.get(name, name)),
        }
        if icon:
            info["icon"] = icon
        return info

    def _record_model_response_usage(self, response: ModelResponse[Any]) -> None:
        raw_result: Any = getattr(response, "result", None)
        if isinstance(raw_result, list):
            for item in cast(list[Any], raw_result):
                if isinstance(item, AIMessage):
                    self.usage.record_call(item)
                    return
        self.usage.model_calls += 1

    async def awrap_model_call(
        self,
        request: ModelRequest[Any],
        handler: Callable[[ModelRequest[Any]], Awaitable[ModelResponse[Any]]],
    ) -> ModelResponse[Any]:
        if self.guard:
            await self.guard()
        filtered = [
            tool
            for tool in request.tools
            if (tool.name if isinstance(tool, BaseTool) else tool.get("name")) in self.allowed
        ]
        if self.pending_images:
            images = self.pending_images[:4]
            self.pending_images.clear()
            blocks: list[str | dict[Any, Any]] = [
                {
                    "type": "text",
                    "text": "以下是刚读取/检索到的关联原图（"
                    + "、".join(path for path, _ in images)
                    + "），请仔细核对图中的文字、数值、部件标识或连线细节，并结合上下文与资料片段准确回答用户。",
                },
                *({"type": "image_url", "image_url": {"url": url}} for _, url in images),
            ]
            request = request.override(
                tools=filtered,
                messages=[*request.messages, HumanMessage(content=blocks)],
            )
        else:
            request = request.override(tools=filtered)
        response = await handler(request)
        self._record_model_response_usage(response)
        if _is_empty_final_model_response(response) and any(
            isinstance(item, ToolMessage) for item in request.messages
        ):
            if self.guard:
                await self.guard()
            retry_request = request.override(
                messages=[*request.messages, HumanMessage(content=_EMPTY_RECOVERY_PROMPT)]
            )
            response = await handler(retry_request)
            self._record_model_response_usage(response)
        return response

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command[Any]]],
    ) -> ToolMessage | Command[Any]:
        if request.tool_call["name"] not in self.allowed or (
            request.tool_call["name"] == "read_file"
            and request.tool_call["args"].get("file_path") not in self.documents
        ):
            return ToolMessage(
                content="工具未获准使用。",
                tool_call_id=request.tool_call["id"],
                status="error",
            )
        info = {
            "tool_call_id": request.tool_call["id"],
            "name": request.tool_call["name"],
            **self._tool_info(request.tool_call),
            "ui_components": self.ui_components,
        }
        metadata = self.tool_metadata.get(request.tool_call["name"], {})
        info.update(
            tool_id=metadata.get("eap_tool_id"), tool_version=metadata.get("eap_tool_version")
        )
        started_at = perf_counter()
        artifact_token = artifact_call_id.set(str(request.tool_call["id"]))
        change_slot: dict[str, Any] = {}
        change_token = workspace_change_slot.set(change_slot)
        sb_slot: dict[str, Any] = {}
        sb_token = sandbox_result_slot.set(sb_slot)
        raw_timeout = metadata.get("eap_tool_timeout")
        effective_timeout = (
            max(self.tool_timeout, float(raw_timeout))
            if isinstance(raw_timeout, (int, float))
            else self.tool_timeout
        )
        try:
            await emit_event("tool.started", {**info, "args": request.tool_call["args"]})
            if self.guard:
                await self.guard()
            async with asyncio.timeout(effective_timeout):
                result = await handler(request)
        except asyncio.CancelledError:
            await emit_event(
                "tool.cancelled",
                {**info, "duration_ms": round((perf_counter() - started_at) * 1000)},
            )
            raise
        except TimeoutError:
            await emit_tool_failure(
                self.failure_state,
                {
                    **info,
                    "error_code": "tool_timeout",
                    "duration_ms": round((perf_counter() - started_at) * 1000),
                },
                "工具调用超时，请稍后重试。",
            )
            return ToolMessage(
                content="工具调用超时。", tool_call_id=request.tool_call["id"], status="error"
            )
        except ControlError as error:
            await emit_tool_failure(
                self.failure_state,
                {
                    **info,
                    "error_code": error.code,
                    "duration_ms": round((perf_counter() - started_at) * 1000),
                },
                error.message,
            )
            return ToolMessage(
                content=error.message, tool_call_id=request.tool_call["id"], status="error"
            )
        except GraphInterrupt:
            raise
        except (JsonSchemaValidationError, PydanticValidationError) as error:
            detail = _format_tool_validation_error(error)
            await emit_tool_failure(
                self.failure_state,
                {
                    **info,
                    "error_code": "invalid_tool_arguments",
                    "duration_ms": round((perf_counter() - started_at) * 1000),
                },
                detail,
            )
            return ToolMessage(content=detail, tool_call_id=request.tool_call["id"], status="error")
        except Exception:  # noqa: BLE001 -- tool boundary sanitizes external failures.
            await emit_tool_failure(
                self.failure_state,
                {**info, "duration_ms": round((perf_counter() - started_at) * 1000)},
                "工具调用失败",
            )
            return ToolMessage(
                content="工具调用失败", tool_call_id=request.tool_call["id"], status="error"
            )
        finally:
            sandbox_result_slot.reset(sb_token)
            workspace_change_slot.reset(change_token)
            artifact_call_id.reset(artifact_token)
        failed = isinstance(result, ToolMessage) and result.status == "error"
        message = result if isinstance(result, ToolMessage) else None
        if isinstance(result, Command):
            update: Any = result.update
            updates = cast(dict[str, Any], update) if isinstance(update, dict) else {}
            message = next(
                (
                    item
                    for item in updates.get("messages", [])
                    if isinstance(item, ToolMessage) and item.tool_call_id == info["tool_call_id"]
                ),
                None,
            )
        summary = message.content if message is not None else "工具已完成"
        if isinstance(summary, str):
            try:
                parsed = json.loads(summary)
                failed = failed or (isinstance(parsed, dict) and "error" in parsed)
            except (ValueError, TypeError):
                pass
        terminal = {
            **info,
            "summary": str(summary)[:2000],
            "duration_ms": round((perf_counter() - started_at) * 1000),
        }
        if not failed and info["name"] in INTERACTION_NAMES and isinstance(summary, str):
            terminal["result"] = interaction_result(str(info["name"]), json.loads(summary))
        if not failed and info["name"] == CONFIRMATION_TOOL_NAME and isinstance(summary, str):
            terminal["result"] = confirmation_result(json.loads(summary))
        sources = (
            (
                knowledge_sources(str(info["name"]), summary)
                or web_sources(str(info["name"]), summary)
            )
            if not failed
            else []
        )
        if sources:
            terminal["sources"] = sources
        if (
            not failed
            and info["name"] == KNOWLEDGE_TOOL_NAME
            and isinstance(summary, str)
            and self.on_knowledge_sources is not None
        ):
            await self.on_knowledge_sources(summary)
        if not failed and info["name"] in WEB_TOOL_NAMES:
            previews = web_previews(str(info["name"]), summary)
            if previews:
                terminal["web_previews"] = previews
        if not failed and info["name"] in FORMATS and isinstance(summary, str):
            try:
                receipt = job_receipt(json.loads(summary))
            except ValueError:
                receipt = None
            if receipt:
                terminal["artifact_job"] = receipt
        if (
            not failed
            and info["name"] in WORKSPACE_TOOL_NAMES
            and isinstance(change_slot.get("change"), dict)
        ):
            receipt = workspace_change_receipt(change_slot["change"])
            if receipt:
                terminal["workspace_change"] = receipt
        if (
            not failed
            and info["name"] == SANDBOX_TOOL_NAME
            and isinstance(sb_slot.get("execution"), dict)
        ):
            sb_receipt = sandbox_receipt(sb_slot["execution"])
            if sb_receipt:
                terminal["sandbox_execution"] = sb_receipt
        if (
            not failed
            and info["name"] == "present"
            and metadata.get("eap_ui_component") == GENERATIVE_UI_ID
            and isinstance(summary, str)
        ):
            # The existing summary is deliberately short. Only this bounded,
            # validated result is suitable for a complete chart / dashboard.
            terminal["result"] = presentation_result(json.loads(summary))
        if (
            not failed
            and info["name"] == BUSINESS_DATA_TOOL_NAME
            and metadata.get("eap_ui_component") == BUSINESS_DATA_COMPONENT_ID
            and isinstance(summary, str)
        ):
            terminal["result"] = business_data_result(json.loads(summary))
        if (
            not failed
            and info["name"] == BUSINESS_DETAIL_TOOL_NAME
            and metadata.get("eap_ui_component") == BUSINESS_DETAIL_COMPONENT_ID
            and isinstance(summary, str)
        ):
            terminal["result"] = business_detail_result(json.loads(summary))
        if failed:
            await emit_tool_failure(self.failure_state, terminal, str(summary)[:2000])
        elif str(info["tool_call_id"]) not in self.failure_state.terminal_ids:
            self.failure_state.terminal_ids.add(str(info["tool_call_id"]))
            await emit_event("tool.completed", terminal)
        return result

    async def aafter_model(self, state: Any, runtime: Any) -> dict[str, Any] | None:
        """A question or confirmation suspends an entire tool turn, so reject mixed parallel batches."""
        messages = state.get("messages", [])
        last = next((item for item in reversed(messages) if isinstance(item, AIMessage)), None)
        if last is None or len(last.tool_calls) < 2:
            return None
        has_question = any(item["name"] == "ask_user_question" for item in last.tool_calls)
        has_confirmation = any(item["name"] == CONFIRMATION_TOOL_NAME for item in last.tool_calls)
        if not has_question and not has_confirmation:
            return None
        error_code = (
            "confirmation_requires_single_call"
            if has_confirmation and not has_question
            else "question_requires_single_call"
        )
        failure_text = (
            "单据确认必须单独调用，请先展示确认卡片并等待用户确认。"
            if has_confirmation and not has_question
            else "提问必须单独调用，请先向用户提问并等待回答。"
        )
        short_reply = (
            "单据确认必须单独调用。"
            if has_confirmation and not has_question
            else "提问必须单独调用。"
        )
        replies: list[ToolMessage] = []
        for call in last.tool_calls:
            info = {"tool_call_id": call["id"], "name": call["name"], **self._tool_info(call)}
            await emit_event("tool.started", {**info, "args": call["args"]})
            await emit_tool_failure(
                self.failure_state,
                {**info, "error_code": error_code, "duration_ms": 0},
                failure_text,
            )
            replies.append(
                ToolMessage(content=short_reply, tool_call_id=call["id"], status="error")
            )
        return {"messages": replies}


class AgentRuntime:
    def __init__(
        self,
        model_settings: ModelSettings,
        settings: AgentSettings | None = None,
        tools: Sequence[BaseTool] = (),
        *,
        system_prompt: str | None = None,
        skill_documents: dict[str, str] | None = None,
        guard: Callable[[], Awaitable[None]] | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        checkpointer: BaseCheckpointSaver[Any] | None = None,
        ui_components: Sequence[dict[str, Any]] = (),
        todos: list[Todo] | None = None,
        pending_images: list[tuple[str, str]] | None = None,
        on_knowledge_sources: Callable[[str], Awaitable[None]] | None = None,
    ) -> None:
        tools = [
            tool
            for tool in tools
            if (tool.name != "present" or has_component(ui_components))
            and (tool.name != CONFIRMATION_TOOL_NAME or has_confirmation_component(ui_components))
            and (tool.name != BUSINESS_DATA_TOOL_NAME or has_business_data_component(ui_components))
            and (
                tool.name != BUSINESS_DETAIL_TOOL_NAME
                or has_business_detail_component(ui_components)
            )
        ]
        self.settings = settings or AgentSettings()
        self.model_settings = model_settings
        self.skill_documents = skill_documents or {}
        self.http_client = httpx.Client(follow_redirects=False)
        self.http_async_client = httpx.AsyncClient(follow_redirects=False, transport=transport)
        self.model = create_chat_model(
            model_settings,
            max_output_tokens=self.settings.max_output_tokens,
            http_client=self.http_client,
            http_async_client=self.http_async_client,
        )
        # A profile is required: subagents=[] alone still installs a default GP agent.
        # Profile exclusions union across registrations, so this set is constant.
        # read_file is additionally restricted per Run by AllowedToolsMiddleware.
        profile = HarnessProfile(
            base_system_prompt="",
            general_purpose_subagent=GeneralPurposeSubagentProfile(enabled=False),
            excluded_middleware=frozenset({"SummarizationMiddleware"}),
            excluded_tools=frozenset(
                {
                    "ls",
                    "write_file",
                    "edit_file",
                    "delete",
                    "glob",
                    "grep",
                    "execute",
                    "task",
                }
            ),
        )
        register_harness_profile("deepseek", profile)
        register_harness_profile("openai", profile)
        backend = StateBackend()
        system_prompt_text = system_prompt or (
            "你是企业工作助手。准确、简洁地用中文回答。只使用已提供的工具，"
            "不得声称已经执行未调用的操作。无法取得的数据应明确说明。"
        )
        if PROCESS_GUIDANCE not in system_prompt_text:
            system_prompt_text = f"{system_prompt_text}\n{PROCESS_GUIDANCE}"
        if (
            any(tool.name in WEB_TOOL_NAMES for tool in tools)
            and WEB_GUIDANCE not in system_prompt_text
        ):
            system_prompt_text = f"{system_prompt_text}\n{WEB_GUIDANCE}"
        if (
            any(tool.name == "present" for tool in tools)
            and PRESENT_GUIDANCE not in system_prompt_text
        ):
            system_prompt_text = f"{system_prompt_text}\n{PRESENT_GUIDANCE}"
        if (
            any(tool.name == BUSINESS_DATA_TOOL_NAME for tool in tools)
            and BUSINESS_DATA_GUIDANCE not in system_prompt_text
        ):
            system_prompt_text = f"{system_prompt_text}\n{BUSINESS_DATA_GUIDANCE}"
        if (
            any(tool.name == BUSINESS_DETAIL_TOOL_NAME for tool in tools)
            and BUSINESS_DETAIL_GUIDANCE not in system_prompt_text
        ):
            system_prompt_text = f"{system_prompt_text}\n{BUSINESS_DETAIL_GUIDANCE}"
        if (
            any(tool.name in FORMATS for tool in tools)
            and ARTIFACT_GUIDANCE not in system_prompt_text
        ):
            system_prompt_text = f"{system_prompt_text}\n{ARTIFACT_GUIDANCE}"
        if (
            any(tool.name == SANDBOX_TOOL_NAME for tool in tools)
            and SANDBOX_GUIDANCE not in system_prompt_text
        ):
            system_prompt_text = f"{system_prompt_text}\n{SANDBOX_GUIDANCE}"
        routing_guidance = tool_routing_guidance({tool.name for tool in tools})
        if routing_guidance and routing_guidance not in system_prompt_text:
            system_prompt_text = f"{system_prompt_text}\n{routing_guidance}"
        if any(tool.name == "ask_user_question" for tool in tools):
            system_prompt_text = f"{system_prompt_text}\n{QUESTION_GUIDANCE}"
        if (
            any(tool.name == CONFIRMATION_TOOL_NAME for tool in tools)
            and CONFIRMATION_GUIDANCE not in system_prompt_text
        ):
            system_prompt_text = f"{system_prompt_text}\n{CONFIRMATION_GUIDANCE}"
        if (
            any(tool.name in WORKSPACE_TOOL_NAMES for tool in tools)
            and WORKSPACE_GUIDANCE not in system_prompt_text
        ):
            system_prompt_text = f"{system_prompt_text}\n{WORKSPACE_GUIDANCE}"
        self.has_tools = bool(tools or self.skill_documents)
        self.tool_middleware = AllowedToolsMiddleware(
            tools,
            self.skill_documents,
            guard,
            ui_components=ui_components,
            pending_images=pending_images,
            on_knowledge_sources=on_knowledge_sources,
        )
        self.usage = self.tool_middleware.usage
        self.graph = create_deep_agent(
            model=self.model,
            tools=tools,
            backend=backend,
            subagents=[],
            skills=["/skills/"] if self.skill_documents else None,
            memory=None,
            system_prompt=system_prompt_text,
            middleware=[
                # This version requires read_file in the scaffolding. Only exact
                # paths from bound Skill versions pass our execution allowlist.
                FilesystemMiddleware(backend=backend, tools=["read_file"]),
                self.tool_middleware,
                *(
                    [GovernedTodoMiddleware(todos or [])]
                    if any(tool.name == "write_todos" for tool in tools)
                    else []
                ),
                ModelCallLimitMiddleware(
                    run_limit=self.settings.max_model_calls, exit_behavior="error"
                ),
            ],
            name="eap-default-agent",
            checkpointer=checkpointer,
        )

    async def invoke(
        self,
        message: str,
        *,
        history: list[dict[str, str]] | None = None,
        thread_id: str | None = None,
        stream: bool = False,
        resume: bool = False,
        images: Sequence[tuple[str, str]] | None = None,
    ) -> AgentReply:
        process = ProcessAdapter()
        state: Any = {}
        text_streams: dict[str, ToolErrorStream] = {}
        tool_parts: set[str] = set()
        finished_parts: set[str] = set()
        invoke_started = perf_counter()

        async def emit_text(part_id: str, text: str, *, final: bool = False) -> None:
            if part_id in finished_parts:
                return
            output = text_streams.setdefault(
                part_id, ToolErrorStream(self.tool_middleware.failure_state.has_failure)
            ).feed(text, final=final)
            if output:
                self.usage.record_ttft(round((perf_counter() - invoke_started) * 1000))
                await emit_event("message.delta", {"part_id": part_id, "text": output})
            if final:
                finished_parts.add(part_id)

        try:
            # Do not export enterprise prompts/results to hosted tracing via ambient env.
            with tracing_context(enabled=False):
                async with asyncio.timeout(self.settings.timeout_seconds):
                    config: RunnableConfig = {
                        "recursion_limit": self.settings.max_graph_steps,
                        "configurable": {"thread_id": thread_id or str(uuid4())},
                    }
                    user_turn: Any
                    if images:
                        blocks: list[str | dict[Any, Any]] = [
                            {"type": "text", "text": message},
                            *(
                                {"type": "image_url", "image_url": {"url": data_url}}
                                for _, data_url in images[:4]
                            ),
                        ]
                        user_turn = HumanMessage(content=blocks)
                    else:
                        user_turn = {"role": "user", "content": message}
                    inputs: Any = {"messages": [*(history or []), user_turn]}
                    if self.skill_documents:
                        inputs["files"] = {
                            path: create_file_data(content)
                            for path, content in self.skill_documents.items()
                        }
                    if resume:
                        saved = await self.graph.aget_state(config)  # pyright: ignore[reportUnknownMemberType]
                        inputs = Command(
                            resume={
                                item.id: True for task in saved.tasks for item in task.interrupts
                            }
                        )
                        process.classified.update(
                            item.id
                            for item in saved.values.get("messages", [])
                            if isinstance(item, AIMessage) and item.id
                        )
                    if stream:
                        async for event in self.graph.astream(  # pyright: ignore[reportUnknownMemberType] -- upstream Command generic
                            inputs, config=config, stream_mode=["messages", "values"]
                        ):
                            mode, data = cast(tuple[str, Any], event)
                            if mode == "values":
                                state = data
                                for item in state.get("messages", []):
                                    if not isinstance(item, AIMessage) or not item.id:
                                        continue
                                    reasoning = item.additional_kwargs.get("reasoning_content")
                                    if isinstance(reasoning, str) and reasoning:
                                        process.set_reasoning(item.id, reasoning)
                                    if item.tool_calls:
                                        # Previously streamed natural language stays in place.
                                        # Reclassifying it here makes the answer jump into a
                                        # collapsed process block at the end of the turn.
                                        await process.before_tools(
                                            item.id,
                                            "" if item.id in text_streams else item.text,
                                        )
                                    if item.id in text_streams:
                                        await emit_text(item.id, "", final=True)
                            elif mode == "messages":
                                chunk, metadata = data
                                if (
                                    isinstance(chunk, AIMessage)
                                    and metadata.get("langgraph_node") == "model"
                                ):
                                    part_id = chunk.id or str(
                                        metadata.get("langgraph_step", "model")
                                    )
                                    has_tool_signal = bool(
                                        chunk.tool_calls or getattr(chunk, "tool_call_chunks", None)
                                    )
                                    reasoning = chunk.additional_kwargs.get("reasoning_content")
                                    if isinstance(reasoning, str) and reasoning:
                                        process.observe_reasoning(part_id, reasoning)
                                        if self.has_tools:
                                            await process.maybe_emit_live_reasoning(part_id)
                                    else:
                                        for block in getattr(chunk, "content_blocks", ()):
                                            if not isinstance(block, dict):
                                                continue
                                            typed_block = cast(dict[str, Any], block)
                                            if typed_block.get("type") == "reasoning":
                                                thought = typed_block.get("reasoning")
                                                if isinstance(thought, str) and thought:
                                                    process.observe_reasoning(part_id, thought)
                                                    if self.has_tools:
                                                        await process.maybe_emit_live_reasoning(
                                                            part_id
                                                        )
                                    if has_tool_signal:
                                        tool_parts.add(part_id)
                                        await process.before_tools(
                                            part_id,
                                            "" if part_id in text_streams else chunk.text,
                                        )
                                    if chunk.text and part_id not in tool_parts:
                                        await emit_text(part_id, chunk.text)
                    else:
                        state = await self.graph.ainvoke(inputs, config=config)  # pyright: ignore[reportUnknownMemberType] -- upstream Command generic
                        if state.get("__interrupt__"):
                            raise AgentPaused()
        except (TimeoutError, APITimeoutError):
            raise AgentRunError("agent_timeout") from None
        except (GraphRecursionError, ModelCallLimitExceededError):
            raise AgentRunError("agent_step_limit") from None
        except APIError:
            raise AgentRunError("model_unavailable") from None
        if state.get("__interrupt__"):
            raise AgentPaused()
        messages = state["messages"]
        last = messages[-1] if messages else None
        if isinstance(last, AIMessage) and last.response_metadata.get("finish_reason") == "length":
            raise AgentRunError("output_limit")
        if not isinstance(last, AIMessage) or not last.text.strip() or last.tool_calls:
            raise AgentRunError("empty_response")
        final_text, redacted_tool_errors = redact_tool_error_json(
            last.text, self.tool_middleware.failure_state.has_failure
        )
        if stream:
            part_id = last.id or "answer"
            await emit_text(part_id, "", final=True)
            completed: dict[str, Any] = {"part_id": part_id, "text": final_text}
            if redacted_tool_errors:
                completed["redacted_tool_errors"] = redacted_tool_errors
            await emit_event("message.completed", completed)
        return AgentReply(
            reply=final_text,
            model_calls=sum(isinstance(item, AIMessage) for item in messages)
            - len(history or []) // 2,
        )

    async def aclose(self) -> None:
        await self.http_async_client.aclose()
        self.http_client.close()
