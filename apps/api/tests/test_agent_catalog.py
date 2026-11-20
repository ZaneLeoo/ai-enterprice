"""Agent-level authorization contracts."""

from types import SimpleNamespace
from typing import Any

import pytest

from eap_api.agent_catalog import agent_binds, authorize_agent_bindings
from eap_api.config import get_settings
from eap_api.control_errors import ControlError
from eap_api.control_tools import VersionRef
from eap_api.identity import Principal
from eap_api.store import Identity


def test_agent_scope_covers_published_dependencies() -> None:
    principal = Principal(
        identity=Identity("enterprise", "user"),
        username="operator",
        display_name="操作员",
        role_ids=frozenset(),
    )
    selected: dict[str, Any] = {
        "id": "agent-1",
        "tool_refs": [VersionRef(id="builtin:lookup", version=1)],
        "skills": [SimpleNamespace(skill_id="skill-1", tools=[])],
        "config": {
            "knowledge_bases": ["kb-1"],
            "knowledge_tenant_id": "enterprise",
            "ui_components": [{"id": "component-1", "version": 1}],
        },
    }

    authorize_agent_bindings(selected, principal)

    assert agent_binds(selected, "tool", "builtin:lookup")
    assert agent_binds(selected, "skill", "skill-1")
    assert agent_binds(selected, "knowledge_base", "kb-1")
    assert agent_binds(selected, "ui_component", "component-1")
    assert not agent_binds(selected, "tool", "builtin:other")
    selected["config"]["knowledge_tenant_id"] = "another-enterprise"
    with pytest.raises(ControlError, match="resource_forbidden"):
        authorize_agent_bindings(selected, principal)


def test_agent_without_knowledge_is_scoped_to_deployment_tenant() -> None:
    selected = {"id": "agent-1", "config": {"knowledge_tenant_id": None}}
    tenant_id = get_settings().identity_tenant_id
    authorize_agent_bindings(
        selected, Principal(Identity(tenant_id, "user"), "user", "用户", frozenset())
    )
    with pytest.raises(ControlError, match="resource_forbidden"):
        authorize_agent_bindings(
            selected,
            Principal(Identity(f"{tenant_id}-other", "user"), "user", "用户", frozenset()),
        )
