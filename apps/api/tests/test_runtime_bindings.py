"""Approved MCP bindings must validate the actual target immediately before call."""

import asyncio
import json
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from typing import Any

import pytest
from mcp.types import CallToolResult, TextContent

from eap_api.control_errors import ControlError
from eap_api.control_tools import ToolSpec, VersionRef
from eap_api.knowledge_contract import KNOWLEDGE_MCP_URL, KNOWLEDGE_TOOL_ID
from eap_api.mcp_catalog import McpConnection
from eap_api.runtime_bindings import remote_tool
from eap_api.store import Identity


@pytest.mark.parametrize("mode", ["generic", "drift", "disabled"])
def test_registered_mcp_target_schema_and_last_moment_disable(
    mode: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    target = McpConnection("external-server", "https://tools.example.test/mcp", 7)
    spec = ToolSpec(
        description="Look up a record",
        input_schema={
            "type": "object",
            "properties": {"record_id": {"type": "string"}},
            "required": ["record_id"],
        },
        read_only=True,
        contract="connection:7",
    )
    calls: list[dict[str, Any]] = []

    class Client:
        async def call_tool(self, name: str, arguments: dict[str, Any]) -> CallToolResult:
            calls.append({"name": name, "arguments": arguments})
            return CallToolResult(content=[TextContent(type="text", text='{"record":"ok"}')])

    @asynccontextmanager
    async def session(actual: McpConnection) -> AsyncGenerator[Any]:
        assert actual == target
        yield Client()

    async def remote(client: Any, actual: McpConnection) -> dict[str, ToolSpec]:
        assert actual == target
        return {
            "lookup": spec.model_copy(update={"description": "changed"})
            if mode == "drift"
            else spec
        }

    async def guard() -> None:
        if mode == "disabled":
            raise ControlError(409, "mcp_server_disabled", "已禁用")

    monkeypatch.setattr("eap_api.runtime_bindings.mcp_session", session)
    monkeypatch.setattr("eap_api.runtime_bindings.remote_tools", remote)
    tool = remote_tool(
        target,
        "lookup",
        VersionRef(id="mcp:external-server:lookup", version=3),
        spec.model_dump(),
        Identity(),
        guard,
    )
    if mode == "generic":
        assert asyncio.run(tool.ainvoke({"record_id": "record-123"})) == '{"record":"ok"}'
        # The generic adapter forwards its own schema, not the Mock MES schema.
        assert calls == [{"name": "lookup", "arguments": {"record_id": "record-123"}}]
    else:
        with pytest.raises(ControlError):
            asyncio.run(tool.ainvoke({"record_id": "record-123"}))
        assert calls == []


def test_remote_mcp_scope_fields_are_server_owned(monkeypatch: pytest.MonkeyPatch) -> None:
    target = McpConnection("external-server", "https://tools.example.test/mcp", 7)
    spec = ToolSpec(
        description="Scoped lookup",
        input_schema={
            "type": "object",
            "properties": {
                "record_id": {"type": "string"},
                "tenant_id": {"type": "string"},
                "user_id": {"type": "string"},
            },
            "required": ["record_id", "tenant_id", "user_id"],
        },
        read_only=True,
        contract="connection:7",
    )
    calls: list[dict[str, Any]] = []

    class Client:
        async def call_tool(self, name: str, arguments: dict[str, Any]) -> CallToolResult:
            calls.append({"name": name, "arguments": arguments})
            return CallToolResult(content=[TextContent(type="text", text="ok")])

    @asynccontextmanager
    async def session(actual: McpConnection) -> AsyncGenerator[Any]:
        assert actual == target
        yield Client()

    async def remote(client: Any, actual: McpConnection) -> dict[str, ToolSpec]:
        return {"lookup": spec}

    monkeypatch.setattr("eap_api.runtime_bindings.mcp_session", session)
    monkeypatch.setattr("eap_api.runtime_bindings.remote_tools", remote)
    tool = remote_tool(
        target,
        "lookup",
        VersionRef(id="mcp:external-server:lookup", version=3),
        spec.model_dump(),
        Identity("tenant-a", "user-a"),
        lambda: asyncio.sleep(0),
    )
    assert asyncio.run(tool.ainvoke({"record_id": "record-123"})) == "ok"
    assert calls == [
        {
            "name": "lookup",
            "arguments": {
                "record_id": "record-123",
                "tenant_id": "tenant-a",
                "user_id": "user-a",
            },
        }
    ]


def test_knowledge_runtime_ticket_is_hidden_and_injected(monkeypatch: pytest.MonkeyPatch) -> None:
    from jsonschema.exceptions import ValidationError

    target = McpConnection("knowledge", KNOWLEDGE_MCP_URL, 1)
    spec = ToolSpec(
        description="知识检索",
        input_schema={
            "type": "object",
            "properties": {"query": {"type": "string"}, "context_token": {"type": "string"}},
            "required": ["query", "context_token"],
        },
        read_only=True,
        contract="connection:1",
    )
    calls: list[dict[str, Any]] = []

    class Client:
        async def call_tool(self, name: str, arguments: dict[str, Any]) -> CallToolResult:
            calls.append(arguments)
            return CallToolResult(content=[TextContent(type="text", text="ok")])

    @asynccontextmanager
    async def session(_target: McpConnection) -> AsyncGenerator[Any]:
        yield Client()

    async def remote(_client: Any, _target: McpConnection) -> dict[str, ToolSpec]:
        return {"knowledge_search": spec}

    monkeypatch.setattr("eap_api.runtime_bindings.mcp_session", session)
    monkeypatch.setattr("eap_api.runtime_bindings.remote_tools", remote)
    tool = remote_tool(
        target,
        "knowledge_search",
        VersionRef(id=KNOWLEDGE_TOOL_ID, version=1),
        spec.model_dump(),
        Identity(),
        lambda: asyncio.sleep(0),
        knowledge_ticket="server-ticket",
    )
    assert set(tool.args) == {"query"}
    assert asyncio.run(tool.ainvoke({"query": "MES 规范"})) == "ok"
    assert calls == [{"query": "MES 规范", "context_token": "server-ticket"}]
    with pytest.raises(ValidationError):
        asyncio.run(tool.ainvoke({"query": "MES", "context_token": "model-ticket"}))
    with pytest.raises(ControlError, match="knowledge_context_denied"):
        remote_tool(
            target,
            "knowledge_search",
            VersionRef(id=KNOWLEDGE_TOOL_ID, version=1),
            spec.model_dump(),
            Identity(),
            lambda: asyncio.sleep(0),
        )


def test_knowledge_sources_keep_citation_cards_only() -> None:
    from eap_api.knowledge_contract import knowledge_sources

    summary = json.dumps(
        {
            "sources": [
                {
                    "citation_id": "KB:doc:v1:c1",
                    "url": "/api/v1/knowledge-bases/kb/sources/job/1",
                    "document_title": "电脑维修文档",
                    "document_version": 1,
                    "ordinal": 1,
                    "content": "按电源键无反应",
                    "score": 0.82,
                    "search_method": "semantic",
                    "keywords": ["电源"],
                },
                {"url": "https://example.test/leak", "document_title": "外部", "citation_id": "x"},
            ]
        }
    )
    sources = knowledge_sources("knowledge_search", summary)
    assert sources == [
        {
            "citation_id": "KB:doc:v1:c1",
            "url": "/api/v1/knowledge-bases/kb/sources/job/1",
            "document_title": "电脑维修文档",
            "document_version": 1,
            "ordinal": 1,
        }
    ]
    assert knowledge_sources("calculator", summary) == []
    assert knowledge_sources("knowledge_search", "not-json") == []
