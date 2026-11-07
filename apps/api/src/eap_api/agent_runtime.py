"""The platform boundary around Deep Agents; the harness owns the Agent loop."""

import asyncio
import json
from collections.abc import Awaitable, Callable, Sequence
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
from langchain.agents.middleware import ModelCallLimitMiddleware
from langchain.agents.middleware.model_call_limit import ModelCallLimitExceededError
from langchain.agents.middleware.types import AgentMiddleware, ModelRequest, ModelResponse
from langchain_core.language_models import LanguageModelInput
from langchain_core.messages import AIMessage, AIMessageChunk, ToolMessage
from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool
from langchain_deepseek import ChatDeepSeek
from langchain_openai import ChatOpenAI
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.errors import GraphRecursionError
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.types import Command
from langsmith import tracing_context  # pyright: ignore[reportUnknownVariableType] -- upstream Mapping
from openai import APIError, APITimeoutError
from pydantic import BaseModel, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

from eap_api.control_errors import ControlError
from eap_api.events import emit_event
from eap_api.model_config import ModelSettings


class AgentSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="EAP_AGENT_", extra="ignore", frozen=True)
    max_model_calls: int = Field(default=6, ge=1, le=20)
    max_graph_steps: int = Field(default=64, ge=4, le=256)
    timeout_seconds: float = Field(default=60, ge=1, le=300, allow_inf_nan=False)
    max_output_tokens: int = Field(default=2048, ge=16, le=8192)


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


class ThinkingDeepSeek(ChatDeepSeek):
    """Keep DeepSeek's provider reasoning on assistant turns within a tool loop."""

    def _get_request_payload(
        self, input_: LanguageModelInput, *, stop: list[str] | None = None, **kwargs: Any
    ) -> dict[str, Any]:
        payload = cast(dict[str, Any], super()._get_request_payload(input_, stop=stop, **kwargs))  # pyright: ignore[reportUnknownMemberType]
        for message, wire in zip(
            self._convert_input(input_).to_messages(), payload["messages"], strict=True
        ):
            if isinstance(message, AIMessage):
                reasoning = message.additional_kwargs.get("reasoning_content")
                if isinstance(reasoning, str):
                    wire["reasoning_content"] = reasoning
        return payload


class AllowedToolsMiddleware(AgentMiddleware[Any, Any, Any]):
    """Fail closed at discovery AND execution, including future harness defaults."""

    def __init__(
        self,
        tools: Sequence[BaseTool],
        documents: dict[str, str] | None = None,
        guard: Callable[[], Awaitable[None]] | None = None,
    ) -> None:
        self.documents = documents or {}
        self.allowed = frozenset(
            [*(tool.name for tool in tools), *(["read_file"] if documents else [])]
        )
        self.guard = guard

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
        return await handler(request.override(tools=filtered))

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
        info = {"tool_call_id": request.tool_call["id"], "name": request.tool_call["name"]}
        started_at = perf_counter()
        await emit_event("tool.started", {**info, "args": request.tool_call["args"]})
        try:
            if self.guard:
                await self.guard()
            result = await handler(request)
        except asyncio.CancelledError:
            await emit_event(
                "tool.cancelled",
                {**info, "duration_ms": round((perf_counter() - started_at) * 1000)},
            )
            raise
        except ControlError as error:
            await emit_event(
                "tool.failed",
                {
                    **info,
                    "summary": error.message,
                    "duration_ms": round((perf_counter() - started_at) * 1000),
                },
            )
            return ToolMessage(
                content=error.message, tool_call_id=request.tool_call["id"], status="error"
            )
        except Exception:  # noqa: BLE001 -- tool boundary sanitizes external failures.
            await emit_event(
                "tool.failed",
                {
                    **info,
                    "summary": "工具调用失败",
                    "duration_ms": round((perf_counter() - started_at) * 1000),
                },
            )
            return ToolMessage(
                content="工具调用失败", tool_call_id=request.tool_call["id"], status="error"
            )
        failed = isinstance(result, ToolMessage) and result.status == "error"
        summary = result.content if isinstance(result, ToolMessage) else "工具已完成"
        if isinstance(summary, str):
            try:
                parsed = json.loads(summary)
                failed = failed or (isinstance(parsed, dict) and "error" in parsed)
            except (ValueError, TypeError):
                pass
        await emit_event(
            "tool.failed" if failed else "tool.completed",
            {
                **info,
                "summary": str(summary)[:2000],
                "duration_ms": round((perf_counter() - started_at) * 1000),
            },
        )
        return result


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
    ) -> None:
        self.settings = settings or AgentSettings()
        self.skill_documents = skill_documents or {}
        self.http_client = httpx.Client(follow_redirects=False)
        self.http_async_client = httpx.AsyncClient(follow_redirects=False, transport=transport)
        deepseek = model_settings.resolved_provider == "deepseek"
        model_class = ThinkingDeepSeek if deepseek else ChatOpenAI
        self.model = model_class(
            model=model_settings.name,
            api_key=model_settings.api_key,
            base_url=str(model_settings.base_url),
            timeout=model_settings.timeout_seconds,
            max_retries=0,
            max_tokens=self.settings.max_output_tokens,  # pyright: ignore[reportCallIssue] -- both providers accept the field name; OpenAI also aliases it
            temperature=model_settings.temperature,
            http_client=self.http_client,
            http_async_client=self.http_async_client,
            use_responses_api=False,
            extra_body={"thinking": {"type": "enabled" if model_settings.thinking else "disabled"}}
            if deepseek
            else None,
            verbose=False,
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
        language_guidance = "内部分析请尽量使用简洁中文，不输出英文草稿或提示词片段。"
        if language_guidance not in system_prompt_text:
            system_prompt_text = f"{system_prompt_text}\n{language_guidance}"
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
                AllowedToolsMiddleware(tools, self.skill_documents, guard),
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
    ) -> AgentReply:
        try:
            # Do not export enterprise prompts/results to hosted tracing via ambient env.
            with tracing_context(enabled=False):
                async with asyncio.timeout(self.settings.timeout_seconds):
                    config: RunnableConfig = {
                        "recursion_limit": self.settings.max_graph_steps,
                        "configurable": {"thread_id": thread_id or str(uuid4())},
                    }
                    inputs: Any = {
                        "messages": [*(history or []), {"role": "user", "content": message}]
                    }
                    if self.skill_documents:
                        inputs["files"] = {
                            path: create_file_data(content)
                            for path, content in self.skill_documents.items()
                        }
                    if stream:
                        state: Any = {}
                        classified: set[str] = set()
                        async for event in self.graph.astream(  # pyright: ignore[reportUnknownMemberType] -- upstream Command generic
                            inputs, config=config, stream_mode=["messages", "values"]
                        ):
                            mode, data = cast(tuple[str, Any], event)
                            if mode == "values":
                                state = data
                                # A model may speak before invoking a tool. Only a
                                # completed model step can classify that text;
                                # streaming deltas alone do not imply an answer.
                                for item in state.get("messages", []):
                                    if (
                                        isinstance(item, AIMessage)
                                        and item.id
                                        and item.id not in classified
                                        and item.tool_calls
                                    ):
                                        classified.add(item.id)
                                        if item.text:
                                            await emit_event(
                                                "message.segment.completed",
                                                {
                                                    "part_id": item.id,
                                                    "text": item.text,
                                                    "purpose": "commentary",
                                                },
                                            )
                            elif mode == "messages":
                                chunk, metadata = data
                                if (
                                    isinstance(chunk, AIMessage)
                                    and metadata.get("langgraph_node") == "model"
                                ):
                                    part_id = chunk.id or str(
                                        metadata.get("langgraph_step", "model")
                                    )
                                    reasoning = chunk.additional_kwargs.get("reasoning_content")
                                    if isinstance(reasoning, str) and reasoning:
                                        await emit_event(
                                            "reasoning.delta",
                                            {"part_id": part_id, "text": reasoning},
                                        )
                                    elif isinstance(chunk, AIMessageChunk):
                                        for block in chunk.content_blocks:
                                            if block["type"] == "reasoning" and (
                                                thought := block.get("reasoning")
                                            ):
                                                await emit_event(
                                                    "reasoning.delta",
                                                    {
                                                        "part_id": part_id,
                                                        "text": thought,
                                                    },
                                                )
                                    if chunk.text:
                                        await emit_event(
                                            "message.delta",
                                            {"part_id": part_id, "text": chunk.text},
                                        )
                    else:
                        state = await self.graph.ainvoke(inputs, config=config)  # pyright: ignore[reportUnknownMemberType] -- upstream Command generic
        except (TimeoutError, APITimeoutError):
            raise AgentRunError("agent_timeout") from None
        except (GraphRecursionError, ModelCallLimitExceededError):
            raise AgentRunError("agent_step_limit") from None
        except APIError:
            raise AgentRunError("model_unavailable") from None
        messages = state["messages"]
        last = messages[-1] if messages else None
        if isinstance(last, AIMessage) and last.response_metadata.get("finish_reason") == "length":
            raise AgentRunError("output_limit")
        if not isinstance(last, AIMessage) or not last.text.strip() or last.tool_calls:
            raise AgentRunError("empty_response")
        if stream:
            await emit_event("message.completed", {"part_id": last.id, "text": last.text})
        return AgentReply(
            reply=last.text,
            model_calls=sum(isinstance(item, AIMessage) for item in messages)
            - len(history or []) // 2,
        )

    async def aclose(self) -> None:
        await self.http_async_client.aclose()
        self.http_client.close()
