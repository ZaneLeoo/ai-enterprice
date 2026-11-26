"""MCP SDK connections and schema discovery."""

import asyncio
import json
import re
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any, cast
from urllib.parse import urlsplit

import httpx2
from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError
from mcp import Client
from mcp.client.streamable_http import streamable_http_client
from mcp.types import Tool
from pydantic import SecretStr

from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.control_tools import ToolSpec
from eap_api.knowledge_contract import KNOWLEDGE_MCP_URL
from eap_api.secret_vault import unseal

MOCK_ID = "mock-mes"
MOCK_URL = "http://mcp-mock:8010/mcp"
MOCK_TOOL = "mes_get_work_order"
MOCK_TOOL_ID = f"mcp:{MOCK_ID}:{MOCK_TOOL}"
LOCAL_DEV_HTTP_HOSTS = frozenset({"localhost", "127.0.0.1", "host.docker.internal"})
TOOL_NAME = re.compile(r"[A-Za-z0-9_-]{1,64}\Z")
RESERVED = {
    "ls",
    "read_file",
    "write_file",
    "edit_file",
    "delete",
    "glob",
    "grep",
    "execute",
    "task",
    "read_skill",
}


@dataclass(frozen=True)
class McpUserContext:
    tenant_id: str
    user_id: str
    username: str
    external_username: str | None = None


@dataclass(frozen=True)
class McpConnection:
    id: str
    url: str
    version: int
    token: SecretStr | None = None
    headers: dict[str, str] = field(default_factory=lambda: dict[str, str]())
    timeout_seconds: int = 30
    forward_user_context: bool = False
    strict_user_mapping: bool = False
    default_mapped_username: str | None = None
    user_mappings: dict[str, str] = field(default_factory=lambda: dict[str, str]())


@dataclass(frozen=True)
class McpCatalog:
    server_name: str
    protocol_version: str
    tools: dict[str, ToolSpec]


def approved_url(url: str, settings: Settings) -> str:
    try:
        parts = urlsplit(url)
        _ = parts.port
    except ValueError:
        raise ControlError(422, "mcp_url_denied", "MCP 地址无效。") from None
    if url == MOCK_URL and settings.mcp_url == MOCK_URL:
        return url
    if url == KNOWLEDGE_MCP_URL and settings.knowledge_mcp_enabled:
        return url
    endpoints = {entry.strip() for entry in settings.mcp_allowed_urls.split(",") if entry.strip()}
    allowed_scheme = parts.scheme == "https" or (
        settings.environment != "prod"
        and parts.scheme == "http"
        and parts.hostname in LOCAL_DEV_HTTP_HOSTS
    )
    if (
        url not in endpoints
        or not allowed_scheme
        or not parts.hostname
        or parts.username is not None
        or parts.password is not None
        or parts.query
        or parts.fragment
        or any(ord(char) <= 32 for char in url)
    ):
        raise ControlError(422, "mcp_url_denied", "仅可使用部署白名单中的 HTTPS MCP 地址。")
    return url


def _decrypt_headers(raw: bytes | None, settings: Settings) -> dict[str, str]:
    if not raw:
        return {}
    decoded = json.loads(unseal(settings, raw).get_secret_value())
    if not isinstance(decoded, dict):
        raise ControlError(503, "credential_unavailable", "自定义请求头凭据损坏，请重新保存。")
    result: dict[str, str] = {}
    for key, value in cast(dict[Any, Any], decoded).items():
        if isinstance(key, str) and isinstance(value, str):
            result[key] = value
    return result


def resolve_mapped_username(target: McpConnection, user_context: McpUserContext) -> str:
    mapped = target.user_mappings.get(user_context.username)
    if mapped and mapped.strip():
        return mapped.strip()
    if user_context.external_username and user_context.external_username.strip():
        return user_context.external_username.strip()
    if target.strict_user_mapping:
        raise ControlError(
            403,
            "mcp_user_mapping_required",
            "当前账号未配置该 MCP 服务的外部业务用户映射，已拒绝调用，请联系管理员配置映射。",
        )
    if target.default_mapped_username and target.default_mapped_username.strip():
        return target.default_mapped_username.strip()
    return user_context.username


def connection(row: dict[str, Any], settings: Settings) -> McpConnection:
    raw_mappings = row.get("user_mappings")
    mappings: dict[str, str] = {}
    if isinstance(raw_mappings, dict):
        for k, v in cast(dict[Any, Any], raw_mappings).items():
            if isinstance(k, str) and isinstance(v, str) and k.strip() and v.strip():
                mappings[k.strip()] = v.strip()
    timeout_raw = row.get("timeout_seconds")
    timeout_seconds = (
        int(timeout_raw) if isinstance(timeout_raw, int) and 5 <= timeout_raw <= 120 else 30
    )
    default_mapped = row.get("default_mapped_username")
    return McpConnection(
        id=row["id"],
        url=approved_url(row["url"], settings),
        version=row["connection_version"],
        token=unseal(settings, row["encrypted_token"]) if row["encrypted_token"] else None,
        headers=_decrypt_headers(row.get("encrypted_headers"), settings),
        timeout_seconds=timeout_seconds,
        forward_user_context=bool(row.get("forward_user_context", False)),
        strict_user_mapping=bool(row.get("strict_user_mapping", False)),
        default_mapped_username=str(default_mapped).strip()
        if isinstance(default_mapped, str) and default_mapped.strip()
        else None,
        user_mappings=mappings,
    )


def build_mcp_headers(
    target: McpConnection, user_context: McpUserContext | None = None
) -> dict[str, str]:
    headers = dict(target.headers)
    if target.token:
        headers["Authorization"] = f"Bearer {target.token.get_secret_value()}"
    if target.forward_user_context and user_context is not None:
        headers["X-EAP-Username"] = resolve_mapped_username(target, user_context)
        headers["X-EAP-User-Id"] = user_context.user_id
        headers["X-EAP-Tenant-Id"] = user_context.tenant_id
    return headers


@asynccontextmanager
async def mcp_session(
    target: McpConnection, *, user_context: McpUserContext | None = None
) -> AsyncGenerator[Client]:
    url = httpx2.URL(target.url)

    async def keep_endpoint(request: httpx2.Request) -> None:
        if request.url != url:
            raise ValueError("MCP endpoint redirects are not allowed")

    headers = build_mcp_headers(target, user_context)
    timeout = (
        max(55, target.timeout_seconds)
        if target.url == KNOWLEDGE_MCP_URL
        else target.timeout_seconds
    )
    try:
        async with (
            asyncio.timeout(timeout),
            httpx2.AsyncClient(
                headers=headers,
                trust_env=False,
                follow_redirects=False,
                event_hooks={"request": [keep_endpoint]},
                timeout=timeout - 2,
            ) as http,
            Client(
                streamable_http_client(
                    target.url, http_client=http, max_sse_event_size=1024 * 1024
                ),
                read_timeout_seconds=timeout - 2,
            ) as client,
        ):
            yield client
    except ExceptionGroup as group:
        # AnyIO wraps exceptions raised by the caller inside its task groups.
        # Preserve our safe policy errors so Run status retains the actual code.
        pending: list[Exception] = [group]
        leaves: list[Exception] = []
        while pending:
            error = pending.pop()
            if isinstance(error, ExceptionGroup):
                nested = cast(ExceptionGroup[Exception], error)
                pending.extend(nested.exceptions)
            else:
                leaves.append(error)
        if leaves and all(isinstance(error, ControlError) for error in leaves):
            raise leaves[0] from None
        raise ControlError(502, "mcp_unavailable", "MCP 连接或工具调用失败。") from None


def bounded_schema(schema: dict[str, Any]) -> None:
    if len(json.dumps(schema, allow_nan=False)) > 12000:
        raise ValueError("MCP schema too large")
    stack: list[Any] = [schema]
    while stack:
        value = stack.pop()
        if isinstance(value, dict):
            entries = cast(dict[str, Any], value)
            for key, item in entries.items():
                if key in {"$id", "$dynamicRef", "$recursiveRef"} or (
                    key == "$ref" and (not isinstance(item, str) or not item.startswith("#/"))
                ):
                    raise ValueError("Only local schema references are allowed")
                stack.append(item)
        elif isinstance(value, list):
            stack.extend(cast(list[Any], value))
    Draft202012Validator.check_schema(schema)


def tool_spec(target: McpConnection, tool: Tool) -> ToolSpec:
    if not TOOL_NAME.fullmatch(tool.name) or tool.name in RESERVED:
        raise ValueError("Unsupported MCP tool name")
    bounded_schema(tool.input_schema)
    if tool.output_schema is not None:
        bounded_schema(tool.output_schema)
    if tool.input_schema.get("type") != "object":
        raise ValueError("MCP tool input must be an object")
    annotations: dict[str, bool] | None = None
    raw_annotations = getattr(tool, "annotations", None)
    if raw_annotations is not None:
        extracted = {
            key: value
            for key, value in {
                "read_only_hint": getattr(raw_annotations, "read_only_hint", None),
                "destructive_hint": getattr(raw_annotations, "destructive_hint", None),
                "idempotent_hint": getattr(raw_annotations, "idempotent_hint", None),
                "open_world_hint": getattr(raw_annotations, "open_world_hint", None),
            }.items()
            if isinstance(value, bool)
        }
        if extracted:
            annotations = extracted
    return ToolSpec(
        description=(tool.description or tool.name)[:2000],
        input_schema=tool.input_schema,
        output_schema=tool.output_schema,
        annotations=annotations,
        contract=f"connection:{target.version}",
    )


async def remote_tools(client: Client, target: McpConnection) -> dict[str, ToolSpec]:
    cursor: str | None = None
    tools: dict[str, ToolSpec] = {}
    for _ in range(8):
        page = await client.list_tools(cursor=cursor, cache_mode="bypass")
        for tool in page.tools:
            if tool.name in tools or len(tools) >= 500:
                raise ValueError("Duplicate name or too many tools")
            tools[tool.name] = tool_spec(target, tool)
        cursor = page.next_cursor
        if not cursor:
            return tools
    raise ValueError("Too many MCP result pages")


async def discover_catalog(target: McpConnection) -> McpCatalog:
    try:
        async with mcp_session(target) as client:
            tools = await remote_tools(client, target)
            return McpCatalog(
                client.server_info.name[:120] if client.server_info else "MCP",
                client.protocol_version,
                tools,
            )
    except (ValueError, SchemaError):
        raise ControlError(
            422, "mcp_schema_invalid", "远端工具名称或 Schema 不符合登记要求。"
        ) from None
    except Exception:  # noqa: BLE001 -- never expose remote errors or credentials.
        raise ControlError(
            502, "mcp_unavailable", "MCP 连接或工具发现失败，请检查服务与凭据。"
        ) from None
