"""Adapt only pinned, approved registry resources to the Deep Agents harness."""

import json
from collections.abc import Awaitable, Callable, Sequence
from copy import deepcopy
from typing import Any

from jsonschema import Draft202012Validator
from langchain_core.tools import BaseTool, StructuredTool
from mcp.types import TextContent

from eap_api.artifact_contract import SubmitArtifact
from eap_api.config import Settings
from eap_api.confirmations import ConfirmationService
from eap_api.control_db import Conn, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_tools import VersionRef, active_tool, builtin_spec
from eap_api.control_ui_components import active_component
from eap_api.generative_ui import TOOL_ID as PRESENT_TOOL_ID
from eap_api.generative_ui import has_component
from eap_api.identity import Principal
from eap_api.interaction_contract import AskQuestion, interaction_tools
from eap_api.knowledge_contract import KNOWLEDGE_MCP_URL, KNOWLEDGE_TOOL_ID
from eap_api.mcp_catalog import (
    MOCK_TOOL_ID,
    McpConnection,
    connection,
    mcp_session,
    remote_tools,
)
from eap_api.mcp_policy import check_mcp_scope
from eap_api.model_config import ModelSettings
from eap_api.store import ChatStore, Identity
from eap_api.tools import builtin_tools


async def default_refs(
    store_conn: Conn, settings: Settings, principal: Principal | None = None
) -> list[VersionRef]:
    """The deployment Agent is subject to the same registry switches as other Agents."""
    rows = await fetch_all(
        store_conn,
        "SELECT id,current_version FROM control_tools WHERE enabled=true "
        "AND current_version=observed_version AND (source='builtin' OR id=%s) ORDER BY id",
        (MOCK_TOOL_ID if settings.mcp_url else "",),
    )
    refs: list[VersionRef] = []
    for row in rows:
        ref = VersionRef(id=row["id"], version=row["current_version"])
        if principal is not None and not principal.allows("tool", ref.id):
            continue
        try:
            await active_tool(store_conn, ref)
        except ControlError:
            continue
        refs.append(ref)
    return refs


async def default_ui_components(
    store_conn: Conn, principal: Principal | None = None
) -> list[dict[str, int | str]]:
    """Expose enabled code-published renderers to the implicit deployment Agent."""
    rows = await fetch_all(
        store_conn,
        "SELECT id,current_version FROM control_ui_components "
        "WHERE enabled=true AND current_version IS NOT NULL ORDER BY id",
    )
    refs: list[dict[str, int | str]] = []
    for row in rows:
        component_id = str(row["id"])
        version = int(row["current_version"])
        if principal is not None and not principal.allows("ui_component", component_id):
            continue
        try:
            await active_component(store_conn, component_id, version)
        except ControlError:
            continue
        refs.append({"id": component_id, "version": version})
    return refs


def tool_refs_for_ui(
    refs: list[VersionRef], ui_components: Sequence[dict[str, Any]]
) -> list[VersionRef]:
    """A tool grant alone never exposes a renderer absent from this Run."""
    return [ref for ref in refs if ref.id != PRESENT_TOOL_ID or has_component(ui_components)]


async def bound_tools(
    store: ChatStore,
    settings: Settings,
    refs: list[VersionRef],
    identity: Identity,
    guard: Callable[[], Awaitable[None]],
    scope_guard: Callable[[str, str, dict[str, Any]], Awaitable[None]] | None = None,
    knowledge_ticket: str | None = None,
    confirmations: ConfirmationService | None = None,
    *,
    ui_components: Sequence[dict[str, Any]] = (),
    model_settings: ModelSettings | None = None,
    artifact_submit: SubmitArtifact | None = None,
    ask_question: AskQuestion | None = None,
) -> list[BaseTool]:
    builtins = {
        f"builtin:{tool.name}": tool
        for tool in builtin_tools(
            model_settings=model_settings,
            artifact_submit=artifact_submit,
        )
    }
    if ask_question is not None and "builtin:ask_user_question" in builtins:
        builtins["builtin:ask_user_question"] = next(
            tool for tool in interaction_tools(ask_question) if tool.name == "ask_user_question"
        )
    tools: list[BaseTool] = []
    async with store.pool.connection() as conn:
        for ref in tool_refs_for_ui(refs, ui_components):
            tool, version = await active_tool(conn, ref)
            if tool.source == "builtin":
                implementation = builtins.get(ref.id)
                if implementation is None or builtin_spec(implementation) != version.spec:
                    raise ControlError(409, "tool_version_unavailable", "内置工具版本不兼容。")
                implementation = implementation.model_copy(
                    update={
                        "metadata": {
                            **(implementation.metadata or {}),
                            "eap_display_name": tool.display_name,
                            "eap_tool_id": ref.id,
                            "eap_tool_version": ref.version,
                            "eap_read_only": version.spec.read_only,
                            "eap_effect": version.spec.effect,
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
                version.spec.model_dump(),
                identity,
                guard,
                scope_guard,
                knowledge_ticket,
                confirmations,
            )
            implementation.metadata = {
                **(implementation.metadata or {}),
                "eap_display_name": tool.display_name,
                "eap_tool_id": ref.id,
                "eap_tool_version": ref.version,
                "eap_read_only": version.spec.read_only,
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
    confirmations: ConfirmationService | None = None,
) -> BaseTool:
    schema = deepcopy(spec["input_schema"])
    scoped_fields = {
        field for field in ("tenant_id", "user_id") if field in schema.get("properties", {})
    }
    if ref.id == KNOWLEDGE_TOOL_ID and target.url == KNOWLEDGE_MCP_URL:
        if not knowledge_ticket:
            raise ControlError(403, "knowledge_context_denied", "知识检索缺少运行凭证。")
        scoped_fields.add("context_token")
    if not spec["read_only"]:
        if confirmations is None or "idempotency_key" not in schema.get("properties", {}):
            raise ControlError(
                403, "write_confirmation_required", "写工具缺少服务端确认或幂等执行契约。"
            )
        scoped_fields.add("idempotency_key")
        if "execution_token" in schema.get("properties", {}):
            scoped_fields.add("execution_token")
    for field in scoped_fields:
        schema.get("properties", {}).pop(field, None)
    schema["required"] = [
        field for field in schema.get("required", []) if field not in scoped_fields
    ]
    # Model-supplied tenant/user values are never accepted for any remote MCP tool.
    schema["additionalProperties"] = False

    async def invoke(**kwargs: Any) -> str:
        Draft202012Validator(schema).validate(kwargs)  # pyright: ignore[reportUnknownMemberType] -- upstream validator signature
        arguments = {**kwargs}
        if "tenant_id" in scoped_fields:
            arguments["tenant_id"] = identity.tenant_id
        if "user_id" in scoped_fields:
            arguments["user_id"] = identity.user_id
        if "context_token" in scoped_fields:
            arguments["context_token"] = knowledge_ticket
        async with mcp_session(target) as client:
            observed = (await remote_tools(client, target)).get(name)
            if observed is None or observed.model_dump() != spec:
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
            if not spec["read_only"]:
                assert confirmations is not None
                permit = await confirmations.consume(ref.id, kwargs)
                arguments["idempotency_key"] = permit.execution_key
                if "execution_token" in scoped_fields:
                    arguments["execution_token"] = permit.token
            Draft202012Validator(spec["input_schema"]).validate(arguments)  # pyright: ignore[reportUnknownMemberType]
            result = await client.call_tool(name, arguments)
            if result.is_error:
                raise ControlError(502, "mcp_tool_failed", "MCP 工具调用失败。")
            if spec["output_schema"] is not None and result.structured_content is not None:
                Draft202012Validator(spec["output_schema"]).validate(result.structured_content)  # pyright: ignore[reportUnknownMemberType]
            text = "\n".join(item.text for item in result.content if isinstance(item, TextContent))
            if not text and result.structured_content is not None:
                text = json.dumps(result.structured_content, ensure_ascii=False)
            if len(text) > 12000:
                raise ControlError(502, "mcp_result_too_large", "MCP 工具结果超出大小限制。")
            return text

    return StructuredTool.from_function(
        name=name,
        description=spec["description"],
        args_schema=schema,
        coroutine=invoke,
    )
