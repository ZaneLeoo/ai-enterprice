"""Approved MCP bindings must validate the actual target immediately before call."""

import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from typing import Any

import pytest
from mcp.types import CallToolResult, TextContent

from eap_api.control_errors import ControlError
from eap_api.control_tools import ToolSpec, VersionRef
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
