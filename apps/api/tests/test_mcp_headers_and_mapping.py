"""Unit tests for MCP custom header encryption, validation, and user mapping precedence."""

import pytest
from cryptography.fernet import Fernet
from mcp.types import Tool, ToolAnnotations
from pydantic import SecretStr

from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.control_mcp import (
    ServerWrite,
    headers_value,
    normalized_default_mapped_username,
    normalized_user_mappings,
)
from eap_api.control_tools import ToolSpec
from eap_api.identity import normalize_external_username
from eap_api.mcp_catalog import (
    McpConnection,
    McpUserContext,
    approved_url,
    build_mcp_headers,
    connection,
    resolve_mapped_username,
    tool_spec,
)


def _settings() -> Settings:
    return Settings(
        resource_key=SecretStr(Fernet.generate_key().decode("ascii")),
        mcp_allowed_urls="https://mcp.example.com/api/v1/agent/mcp2",
    )


def test_headers_value_seals_custom_headers_and_rejects_reserved_names() -> None:
    settings = _settings()
    payload = ServerWrite(
        display_name="dev-mcp",
        url="https://mcp.example.com/api/v1/agent/mcp2",
        headers={"X-Agent-Tool-Key": SecretStr("agt_secret_123")},
    )
    sealed, names = headers_value(payload, settings)
    assert sealed is not None
    assert names == ["X-Agent-Tool-Key"]

    conn = connection(
        {
            "id": "srv-1",
            "url": "https://mcp.example.com/api/v1/agent/mcp2",
            "connection_version": 1,
            "encrypted_token": None,
            "encrypted_headers": sealed,
            "timeout_seconds": 45,
            "forward_user_context": True,
            "default_mapped_username": "erp_default",
            "user_mappings": {"dylan": "erp_dylan"},
        },
        settings,
    )
    assert conn.headers == {"X-Agent-Tool-Key": "agt_secret_123"}
    assert conn.timeout_seconds == 45

    for forbidden in ("Authorization", "Host", "X-EAP-Username", "X-Forwarded-For", "Cookie"):
        bad = ServerWrite(
            display_name="bad",
            url="https://mcp.example.com/api/v1/agent/mcp2",
            headers={forbidden: SecretStr("val")},
        )
        with pytest.raises(ControlError) as exc_info:
            headers_value(bad, settings)
        assert exc_info.value.code == "invalid_mcp_headers"


def test_user_mapping_precedence_and_header_injection() -> None:
    base = McpConnection(
        id="srv-1",
        url="https://mcp.example.com/api/v1/agent/mcp2",
        version=1,
        token=SecretStr("bearer-tok"),
        headers={"X-Agent-Tool-Key": "tool-key"},
        forward_user_context=True,
        default_mapped_username="fallback_erp",
        user_mappings={"alice": "erp_alice_override"},
    )
    # 1. MCP-specific user_mappings wins over user's external_username
    assert (
        resolve_mapped_username(
            base,
            McpUserContext("t1", "u1", "alice", external_username="erp_alice_profile"),
        )
        == "erp_alice_override"
    )
    # 2. User's external_username wins over MCP default_mapped_username
    assert (
        resolve_mapped_username(
            base,
            McpUserContext("t1", "u2", "bob", external_username="erp_bob_profile"),
        )
        == "erp_bob_profile"
    )
    # 3. MCP default_mapped_username wins over EAP username
    assert resolve_mapped_username(base, McpUserContext("t1", "u3", "charlie")) == "fallback_erp"
    # 4. EAP username fallback when no mapping is configured
    no_default = McpConnection(
        id="srv-2",
        url="https://mcp.example.com/api/v1/agent/mcp2",
        version=1,
        forward_user_context=True,
    )
    assert resolve_mapped_username(no_default, McpUserContext("t1", "u3", "charlie")) == "charlie"

    headers = build_mcp_headers(
        base, McpUserContext("demo-enterprise", "uid-9", "bob", external_username="erp_bob")
    )
    assert headers == {
        "X-Agent-Tool-Key": "tool-key",
        "Authorization": "Bearer bearer-tok",
        "X-EAP-Username": "erp_bob",
        "X-EAP-User-Id": "uid-9",
        "X-EAP-Tenant-Id": "demo-enterprise",
    }

    disabled = McpConnection(
        id="srv-3",
        url="https://mcp.example.com/api/v1/agent/mcp2",
        version=1,
        headers={"X-Agent-Tool-Key": "tool-key"},
        forward_user_context=False,
    )
    assert build_mcp_headers(disabled, McpUserContext("t1", "u1", "bob")) == {
        "X-Agent-Tool-Key": "tool-key"
    }


def test_external_username_and_mapping_validation() -> None:
    assert normalize_external_username("  Admin_01@corp.cn ") == "Admin_01@corp.cn"
    assert normalize_external_username("   ") is None
    assert normalized_default_mapped_username("") is None
    assert normalized_user_mappings({" dylan ": " erp_admin ", "": ""}) == {"dylan": "erp_admin"}
    with pytest.raises(ControlError):
        normalize_external_username("bad user!")
    with pytest.raises(ControlError):
        normalized_user_mappings({"ok": "bad\nheader"})


def test_remote_tool_hides_required_agent_context_id_and_injects_empty_string(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio
    from collections.abc import AsyncGenerator
    from contextlib import asynccontextmanager
    from typing import Any

    from mcp.types import CallToolResult, TextContent

    from eap_api.control_tools import ToolSpec, VersionRef
    from eap_api.runtime_bindings import remote_tool
    from eap_api.store import Identity

    captured: list[tuple[str, dict[str, Any]]] = []
    remote_schema: dict[str, Any] = {
        "type": "object",
        "properties": {
            "agent_context_id": {"type": "string"},
            "page_index": {"type": "integer"},
        },
        "required": ["agent_context_id"],
    }
    spec_obj = ToolSpec(
        description="YS query",
        input_schema=remote_schema,
        output_schema=None,
        contract="connection:1",
    )

    class FakeClient:
        async def call_tool(self, name: str, arguments: dict[str, Any]) -> CallToolResult:
            captured.append((name, dict(arguments)))
            return CallToolResult(
                is_error=False,
                structured_content={"ok": True},
                content=[TextContent(type="text", text='{"ok": true}')],
            )

    @asynccontextmanager
    async def fake_session(*_args: Any, **_kwargs: Any) -> AsyncGenerator[FakeClient]:
        yield FakeClient()

    async def fake_remote_tools(*_args: Any, **_kwargs: Any) -> dict[str, ToolSpec]:
        return {"ys_asset_card_query_list": spec_obj}

    async def noop_guard() -> None:
        return None

    monkeypatch.setattr("eap_api.runtime_bindings.mcp_session", fake_session)
    monkeypatch.setattr("eap_api.runtime_bindings.remote_tools", fake_remote_tools)

    target = McpConnection(
        id="ys-1",
        url="https://mcp.example.com/ys-mcp",
        version=1,
        forward_user_context=True,
    )
    tool = remote_tool(
        target,
        "ys_asset_card_query_list",
        VersionRef(id="mcp:ys-1:ys_asset_card_query_list", version=1),
        spec_obj.model_dump(),
        Identity("t1", "u1"),
        noop_guard,
        user_context=McpUserContext("t1", "u1", "dylan", external_username="dylan"),
    )
    assert isinstance(tool.args_schema, dict)
    assert "agent_context_id" not in tool.args_schema.get("properties", {})
    assert "agent_context_id" not in tool.args_schema.get("required", [])

    asyncio.run(tool.ainvoke({"page_index": 1}))
    assert captured == [("ys_asset_card_query_list", {"page_index": 1, "agent_context_id": ""})]


def test_remote_tools_supports_over_100_tools() -> None:
    import asyncio
    from types import SimpleNamespace
    from typing import Any

    from eap_api.mcp_catalog import remote_tools

    fake_tools = [
        SimpleNamespace(
            name=f"ys_tool_{i}",
            description=f"tool {i}",
            input_schema={"type": "object", "properties": {}},
            output_schema=None,
        )
        for i in range(130)
    ]

    class FakeClient:
        async def list_tools(self, **_kwargs: Any) -> Any:
            return SimpleNamespace(tools=fake_tools, next_cursor=None)

    target = McpConnection(id="ys-1", url="https://mcp.example.com/ys-mcp", version=1)
    result = asyncio.run(remote_tools(FakeClient(), target))  # type: ignore[arg-type]
    assert len(result) == 130


def test_strict_user_mapping_blocks_fallbacks() -> None:
    settings = _settings()
    strict_conn = connection(
        {
            "id": "srv-strict",
            "url": "https://mcp.example.com/api/v1/agent/mcp2",
            "connection_version": 2,
            "encrypted_token": None,
            "encrypted_headers": None,
            "forward_user_context": True,
            "strict_user_mapping": True,
            "default_mapped_username": "erp_shared_fallback",
            "user_mappings": {"alice": "erp_alice"},
        },
        settings,
    )
    assert strict_conn.strict_user_mapping is True

    # 1. Explicit per-server user_mappings passes
    assert (
        resolve_mapped_username(
            strict_conn,
            McpUserContext("t1", "u1", "alice"),
        )
        == "erp_alice"
    )
    # 2. User profile external_username passes
    assert (
        resolve_mapped_username(
            strict_conn,
            McpUserContext("t1", "u2", "bob", external_username="erp_bob"),
        )
        == "erp_bob"
    )
    # 3. Unmapped user refuses default_mapped_username and bare username fallback
    for ctx in (
        McpUserContext("t1", "u3", "charlie"),
        McpUserContext("t1", "u3", "charlie", external_username="   "),
    ):
        with pytest.raises(ControlError) as exc_info:
            resolve_mapped_username(strict_conn, ctx)
        assert exc_info.value.status == 403
        assert exc_info.value.code == "mcp_user_mapping_required"

        with pytest.raises(ControlError) as hdr_exc:
            build_mcp_headers(strict_conn, ctx)
        assert hdr_exc.value.status == 403
        assert hdr_exc.value.code == "mcp_user_mapping_required"


def test_tool_spec_extracts_annotations_and_keeps_legacy_compatibility() -> None:
    from typing import Any

    target = McpConnection(id="srv-1", url="https://mcp.example.com/api/v1/agent/mcp2", version=1)
    schema: dict[str, Any] = {"type": "object", "properties": {"id": {"type": "string"}}}

    write_tool = Tool(
        name="create_po",
        description="Create PO",
        input_schema=schema,
        annotations=ToolAnnotations(read_only_hint=False, destructive_hint=False),
    )
    write_spec = tool_spec(target, write_tool)
    assert write_spec.annotations == {"read_only_hint": False, "destructive_hint": False}
    assert write_spec.write_hint is True
    assert write_spec.normalized_dump()["annotations"] == {
        "read_only_hint": False,
        "destructive_hint": False,
    }

    destructive_spec = tool_spec(
        target,
        Tool(
            name="delete_po",
            description="Delete PO",
            input_schema=schema,
            annotations=ToolAnnotations(destructive_hint=True),
        ),
    )
    assert destructive_spec.write_hint is True

    readonly_spec = tool_spec(
        target,
        Tool(
            name="query_po",
            description="Query PO",
            input_schema=schema,
            annotations=ToolAnnotations(read_only_hint=True, idempotent_hint=True),
        ),
    )
    assert readonly_spec.annotations == {"read_only_hint": True, "idempotent_hint": True}
    assert readonly_spec.write_hint is False

    plain_spec = tool_spec(
        target,
        Tool(name="legacy_po", description="Legacy PO", input_schema=schema, annotations=None),
    )
    assert plain_spec.annotations is None
    assert plain_spec.write_hint is False
    assert "annotations" not in plain_spec.normalized_dump()
    legacy_spec = ToolSpec(
        description="Legacy PO",
        input_schema=schema,
        output_schema=None,
        contract="connection:1",
    )
    assert plain_spec.normalized_dump() == legacy_spec.normalized_dump()
    assert plain_spec.fingerprint == legacy_spec.fingerprint


def test_approved_url_allows_local_http_only_in_non_prod_when_allowlisted() -> None:
    local_url = "http://host.docker.internal:9934/api/v1/agent/mcp2"
    external_http = "http://mcp.example.com/api/v1/agent/mcp2"
    dev_settings = Settings(
        environment="dev",
        resource_key=SecretStr(Fernet.generate_key().decode("ascii")),
        mcp_allowed_urls=f"{local_url},{external_http}",
    )
    assert approved_url(local_url, dev_settings) == local_url

    with pytest.raises(ControlError) as ext_exc:
        approved_url(external_http, dev_settings)
    assert ext_exc.value.code == "mcp_url_denied"

    prod_settings = Settings(
        environment="prod",
        resource_key=SecretStr(Fernet.generate_key().decode("ascii")),
        mcp_allowed_urls=local_url,
    )
    with pytest.raises(ControlError) as prod_exc:
        approved_url(local_url, prod_settings)
    assert prod_exc.value.code == "mcp_url_denied"
