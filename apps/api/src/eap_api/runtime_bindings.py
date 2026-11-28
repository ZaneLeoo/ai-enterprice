"""Adapt only pinned, approved registry resources to the Deep Agents harness."""

import json
from collections.abc import Awaitable, Callable, Sequence
from copy import deepcopy
from typing import Any
from uuid import uuid4

from jsonschema import Draft202012Validator
from langchain_core.tools import BaseTool, StructuredTool
from mcp.types import TextContent

from eap_api.artifact_contract import SubmitArtifact
from eap_api.business_data_contract import (
    TOOL_ID as BUSINESS_DATA_TOOL_ID,
)
from eap_api.business_data_contract import (
    has_business_data_component,
)
from eap_api.business_detail_contract import (
    TOOL_ID as BUSINESS_DETAIL_TOOL_ID,
)
from eap_api.business_detail_contract import (
    has_business_detail_component,
)
from eap_api.config import Settings
from eap_api.confirmation_contract import (
    TOOL_ID as CONFIRMATION_TOOL_ID,
)
from eap_api.confirmation_contract import (
    RequestConfirmation,
    has_confirmation_component,
)
from eap_api.control_db import fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_tools import VersionRef, active_tool, builtin_spec
from eap_api.generative_ui import TOOL_ID as PRESENT_TOOL_ID
from eap_api.generative_ui import has_component
from eap_api.interaction_contract import AskQuestion, interaction_tools
from eap_api.knowledge_contract import KNOWLEDGE_MCP_URL, KNOWLEDGE_TOOL_ID
from eap_api.mcp_catalog import (
    McpConnection,
    McpUserContext,
    connection,
    mcp_session,
    remote_tools,
)
from eap_api.mcp_policy import check_mcp_scope
from eap_api.model_config import ModelSettings
from eap_api.sandbox_contract import ExecutePythonSandbox
from eap_api.store import ChatStore, Identity
from eap_api.tools import builtin_tools
from eap_api.workspace import (
    WORKSPACE_TOOL_ID,
    ExecuteWorkspace,
    workspace_runtime_tools,
)

MAX_MCP_TOOL_RESULT_CHARS = 48_000


def tool_refs_for_ui(
    refs: list[VersionRef], ui_components: Sequence[dict[str, Any]]
) -> list[VersionRef]:
    """Expose UI-bound tools only when this Agent version binds their governed renderer."""
    return [
        ref
        for ref in refs
        if (ref.id != PRESENT_TOOL_ID or has_component(ui_components))
        and (ref.id != CONFIRMATION_TOOL_ID or has_confirmation_component(ui_components))
        and (ref.id != BUSINESS_DATA_TOOL_ID or has_business_data_component(ui_components))
        and (ref.id != BUSINESS_DETAIL_TOOL_ID or has_business_detail_component(ui_components))
    ]


WriteExecutionGuard = Callable[[str, dict[str, Any]], Awaitable[str]]
PROTECTED_WRITE_NOTICE = (
    "\n[服务端强保护写操作：调用前必须先调用 confirm_action 展示单据卡片并传入"
    " target_tool 与完全一致的 target_arguments，获用户确认后方可调用，否则服务端直接拦截。]"
)


async def bound_tools(
    store: ChatStore,
    settings: Settings,
    refs: list[VersionRef],
    identity: Identity,
    guard: Callable[[], Awaitable[None]],
    scope_guard: Callable[[str, str, dict[str, Any]], Awaitable[None]] | None = None,
    knowledge_ticket: str | None = None,
    *,
    ui_components: Sequence[dict[str, Any]] = (),
    model_settings: ModelSettings | None = None,
    artifact_submit: SubmitArtifact | None = None,
    ask_question: AskQuestion | None = None,
    confirm_action: RequestConfirmation | None = None,
    verify_write: WriteExecutionGuard | None = None,
    consume_write: WriteExecutionGuard | None = None,
    sandbox_execute: ExecutePythonSandbox | None = None,
    workspace_execute: ExecuteWorkspace | None = None,
    on_workspace_image: Callable[[str, str], None] | None = None,
    mcp_user_context: McpUserContext | None = None,
) -> list[BaseTool]:
    builtins = {
        f"builtin:{tool.name}": tool
        for tool in builtin_tools(
            model_settings=model_settings,
            artifact_submit=artifact_submit,
            confirm_action=confirm_action,
            sandbox_execute=sandbox_execute,
        )
    }
    if ask_question is not None and "builtin:ask_user_question" in builtins:
        builtins["builtin:ask_user_question"] = next(
            tool for tool in interaction_tools(ask_question) if tool.name == "ask_user_question"
        )
    active_refs = tool_refs_for_ui(refs, ui_components)
    can_confirm_writes = (
        confirm_action is not None
        and verify_write is not None
        and consume_write is not None
        and any(ref.id == CONFIRMATION_TOOL_ID for ref in active_refs)
    )
    tools: list[BaseTool] = []
    async with store.pool.connection() as conn:
        for ref in active_refs:
            tool, version = await active_tool(conn, ref)
            if tool.source == "builtin":
                implementation = builtins.get(ref.id)
                if implementation is None or builtin_spec(implementation) != version.spec:
                    raise ControlError(409, "tool_version_unavailable", "内置工具版本不兼容。")
                if ref.id == WORKSPACE_TOOL_ID:
                    if workspace_execute is None:
                        continue
                    tools.extend(
                        workspace_runtime_tools(
                            workspace_execute,
                            tool_version=ref.version,
                            tool_icon=tool.icon,
                            allow_vision=bool(model_settings and model_settings.vision is True),
                            on_image=on_workspace_image,
                        )
                    )
                    continue
                implementation = implementation.model_copy(
                    update={
                        "metadata": {
                            **(implementation.metadata or {}),
                            "eap_display_name": tool.display_name,
                            "eap_tool_id": ref.id,
                            "eap_tool_version": ref.version,
                            "eap_icon": tool.icon,
                        }
                    }
                )
                tools.append(implementation)
                continue
            row = await fetch_one(
                conn, "SELECT * FROM control_mcp_servers WHERE id=%s", (tool.server_id,)
            )
            assert row is not None
            target = connection(row, settings)
            implementation = remote_tool(
                target,
                tool.name,
                ref,
                version.spec.normalized_dump(),
                identity,
                guard,
                scope_guard,
                knowledge_ticket,
                user_context=mcp_user_context,
                requires_confirmation=tool.requires_confirmation,
                verify_write=verify_write if can_confirm_writes else None,
                consume_write=consume_write if can_confirm_writes else None,
            )
            implementation.metadata = {
                **(implementation.metadata or {}),
                "eap_display_name": tool.display_name,
                "eap_tool_id": ref.id,
                "eap_tool_version": ref.version,
                "eap_icon": tool.icon,
                "eap_requires_confirmation": tool.requires_confirmation,
            }
            tools.append(implementation)
    return tools


def remote_tool(
    target: McpConnection,
    name: str,
    ref: VersionRef,
    spec: dict[str, Any],
    identity: Identity,
    guard: Callable[[], Awaitable[None]],
    scope_guard: Callable[[str, str, dict[str, Any]], Awaitable[None]] | None = None,
    knowledge_ticket: str | None = None,
    *,
    user_context: McpUserContext | None = None,
    requires_confirmation: bool = False,
    verify_write: WriteExecutionGuard | None = None,
    consume_write: WriteExecutionGuard | None = None,
) -> BaseTool:
    schema = deepcopy(spec["input_schema"])
    remote_required = set(schema.get("required", []))
    scoped_fields = {
        field for field in ("tenant_id", "user_id") if field in schema.get("properties", {})
    }
    inject_empty_agent_context_id = False
    if target.forward_user_context and "agent_context_id" in schema.get("properties", {}):
        scoped_fields.add("agent_context_id")
        inject_empty_agent_context_id = "agent_context_id" in remote_required
    if ref.id == KNOWLEDGE_TOOL_ID and target.url == KNOWLEDGE_MCP_URL:
        if not knowledge_ticket:
            raise ControlError(403, "knowledge_context_denied", "知识检索缺少运行凭证。")
        scoped_fields.add("context_token")
    if "idempotency_key" in schema.get("properties", {}):
        scoped_fields.add("idempotency_key")
    for field in scoped_fields:
        schema.get("properties", {}).pop(field, None)
    schema["required"] = [
        field for field in schema.get("required", []) if field not in scoped_fields
    ]
    # Model-supplied tenant/user values are never accepted for any remote MCP tool.
    schema["additionalProperties"] = False
    expected_spec = {k: v for k, v in spec.items() if not (k == "annotations" and v is None)}

    async def invoke(**kwargs: Any) -> str:
        Draft202012Validator(schema).validate(kwargs)  # pyright: ignore[reportUnknownMemberType] -- upstream validator signature
        if requires_confirmation:
            if verify_write is None or consume_write is None:
                raise ControlError(
                    403,
                    "write_confirmation_unavailable",
                    f"工具 {name} 为受保护写操作，需要用户确认；当前运行未绑定 confirm_action 或处于非交互模式，已禁止执行。",
                )
            await verify_write(name, kwargs)
        arguments = {**kwargs}
        if "tenant_id" in scoped_fields:
            arguments["tenant_id"] = identity.tenant_id
        if "user_id" in scoped_fields:
            arguments["user_id"] = identity.user_id
        if inject_empty_agent_context_id:
            arguments["agent_context_id"] = ""
        if "context_token" in scoped_fields:
            arguments["context_token"] = knowledge_ticket
        async with mcp_session(target, user_context=user_context) as client:
            observed = (await remote_tools(client, target)).get(name)
            if observed is None or observed.normalized_dump() != expected_spec:
                raise ControlError(
                    409, "tool_version_unavailable", "远端工具已变化，请在后台刷新并重新绑定。"
                )
            # Discovery is remote I/O; recheck emergency switches after it and
            # immediately before issuing the operation on the same MCP session.
            await guard()
            if scope_guard is not None:
                await scope_guard(ref.id, name, arguments)
            else:
                check_mcp_scope(identity, ref.id, name, arguments)
            if "idempotency_key" in scoped_fields:
                arguments["idempotency_key"] = uuid4().hex
            Draft202012Validator(spec["input_schema"]).validate(arguments)  # pyright: ignore[reportUnknownMemberType]
            if requires_confirmation:
                assert consume_write is not None
                await consume_write(name, kwargs)
            result = await client.call_tool(name, arguments)
            if result.is_error:
                detail = "\n".join(
                    item.text for item in result.content if isinstance(item, TextContent)
                ).strip()
                if not detail and result.structured_content is not None:
                    detail = json.dumps(result.structured_content, ensure_ascii=False)
                detail = detail[:1000]
                raise ControlError(
                    502,
                    "mcp_tool_failed",
                    f"MCP 工具调用失败：{detail}" if detail else "MCP 工具调用失败。",
                )
            if spec["output_schema"] is not None and result.structured_content is not None:
                Draft202012Validator(spec["output_schema"]).validate(result.structured_content)  # pyright: ignore[reportUnknownMemberType]
            text = "\n".join(item.text for item in result.content if isinstance(item, TextContent))
            if not text and result.structured_content is not None:
                text = json.dumps(result.structured_content, ensure_ascii=False)
            if len(text) > MAX_MCP_TOOL_RESULT_CHARS:
                raise ControlError(502, "mcp_result_too_large", "MCP 工具结果超出大小限制。")
            return text

    description = spec["description"]
    if requires_confirmation:
        description = f"{description}{PROTECTED_WRITE_NOTICE}"

    return StructuredTool.from_function(
        name=name,
        description=description,
        args_schema=schema,
        coroutine=invoke,
    )
