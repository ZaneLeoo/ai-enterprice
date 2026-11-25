"""Unit tests for MCP custom header encryption, validation, and user mapping precedence."""

import pytest
from cryptography.fernet import Fernet
from pydantic import SecretStr

from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.control_mcp import (
    ServerWrite,
    headers_value,
    normalized_default_mapped_username,
    normalized_user_mappings,
)
from eap_api.identity import normalize_external_username
from eap_api.mcp_catalog import (
    McpConnection,
    McpUserContext,
    build_mcp_headers,
    connection,
    resolve_mapped_username,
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
