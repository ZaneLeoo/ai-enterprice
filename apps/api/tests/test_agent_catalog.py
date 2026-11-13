"""Agent-level authorization contracts."""

import asyncio
from types import SimpleNamespace
from typing import Any, cast

from eap_api.agent_catalog import agent_binds, authorize_agent_bindings
from eap_api.control_tools import VersionRef
from eap_api.identity import Principal
from eap_api.store import Identity


def test_agent_grant_covers_published_dependencies() -> None:
    principal = Principal(
        identity=Identity("enterprise", "user"),
        username="operator",
        display_name="操作员",
        role_ids=frozenset({"role"}),
        permissions=frozenset({"agent.use"}),
        resources=frozenset({("agent", "agent-1")}),
    )
    selected = {
        "id": "agent-1",
        "tool_refs": [VersionRef(id="builtin:lookup", version=1)],
        "skills": [SimpleNamespace(skill_id="skill-1", tools=[])],
        "config": {
            "knowledge_bases": ["kb-1"],
            "ui_components": [{"id": "component-1", "version": 1}],
        },
    }

    asyncio.run(authorize_agent_bindings(cast(Any, None), selected, principal))

    assert agent_binds(selected, "tool", "builtin:lookup")
    assert agent_binds(selected, "skill", "skill-1")
    assert agent_binds(selected, "knowledge_base", "kb-1")
    assert agent_binds(selected, "ui_component", "component-1")
