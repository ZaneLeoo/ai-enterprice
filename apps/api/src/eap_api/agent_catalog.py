"""Runtime Agent lookup; only published versions are exposed to chat."""

from typing import Any

from eap_api.control_db import Conn, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import model_version
from eap_api.control_skills import SkillVersion, skill_version
from eap_api.control_tools import VersionRef, active_tool
from eap_api.control_ui_components import active_component
from eap_api.identity import Principal
from eap_api.knowledge_permissions import validate_knowledge_bindings


def forbidden(resource_type: str, resource_id: str) -> ControlError:
    labels = {"agent": "Agent", "skill": "Skill", "tool": "工具"}
    return ControlError(
        403,
        "resource_forbidden",
        f"当前账号没有使用{labels.get(resource_type, resource_type)} {resource_id} 的权限。",
    )


async def authorize_agent_bindings(
    conn: Conn, selected: dict[str, Any], principal: Principal
) -> None:
    if not principal.allows("agent", selected["id"]):
        raise forbidden("agent", selected["id"])
    for ref in selected["tool_refs"]:
        if not principal.allows("tool", ref.id):
            raise forbidden("tool", ref.id)
    for base in selected["config"].get("knowledge_bases", []):
        if selected["config"].get(
            "knowledge_tenant_id"
        ) != principal.identity.tenant_id or not principal.allows("knowledge_base", base):
            raise forbidden("knowledge_base", base)
    for ref in [
        VersionRef.model_validate(item) for item in selected["config"].get("ui_components", [])
    ]:
        await active_component(conn, ref.id, ref.version)
        if not principal.allows("ui_component", ref.id):
            raise forbidden("ui_component", ref.id)
    for skill in selected["skills"]:
        if not principal.allows("skill", skill.skill_id):
            raise forbidden("skill", skill.skill_id)
        for ref in skill.tools:
            if not principal.allows("tool", ref.id):
                raise forbidden("tool", ref.id)


async def public_agents(conn: Conn, principal: Principal) -> list[dict[str, Any]]:
    rows = await (
        await conn.execute(
            "SELECT a.id,v.config->>'name' AS name,v.config->>'description' AS description,"
            "a.published_version FROM control_agents a JOIN control_agent_versions v "
            "ON v.agent_id=a.id AND v.version=a.published_version WHERE a.enabled=true "
            "ORDER BY name,id"
        )
    ).fetchall()
    visible: list[dict[str, Any]] = []
    for row in rows:
        if not principal.allows("agent", row["id"]):
            continue
        try:
            selected = await resolve_agent(conn, row["id"])
            if selected is None:
                continue
            await authorize_agent_bindings(conn, selected, principal)
        except ControlError:
            continue
        visible.append(
            {
                **dict(row),
                "ui_components": selected["config"].get("ui_components", []),
            }
        )
    return visible


async def resolve_agent(conn: Conn, agent_id: str | None) -> dict[str, Any] | None:
    if agent_id is None:
        return None
    pointer = await fetch_one(
        conn, "SELECT published_version FROM control_agents WHERE id=%s FOR SHARE", (agent_id,)
    )
    if pointer is None or pointer["published_version"] is None:
        raise ControlError(409, "agent_unavailable", "请选择仍处于启用状态的已发布 Agent。")
    return await resolve_agent_version(conn, agent_id, pointer["published_version"])


async def resolve_agent_for_principal(
    conn: Conn, agent_id: str | None, principal: Principal
) -> dict[str, Any] | None:
    selected = await resolve_agent(conn, agent_id)
    if selected is None:
        return None
    await authorize_agent_bindings(conn, selected, principal)
    return selected


async def resolve_agent_version(conn: Conn, agent_id: str, version: int) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        "SELECT a.id,a.enabled,a.published_version,v.version,v.config,v.model_id,v.model_version "
        "FROM control_agents a JOIN control_agent_versions v ON v.agent_id=a.id "
        "AND v.version=%s WHERE a.id=%s FOR SHARE",
        (version, agent_id),
    )
    if row is None or not row["enabled"]:
        raise ControlError(409, "agent_unavailable", "请选择仍处于启用状态的已发布 Agent。")
    model = await model_version(conn, row["model_id"], row["model_version"])
    if not model["enabled"]:
        raise ControlError(409, "model_disabled", "Agent 所绑定的模型已禁用。")
    config = row["config"]
    if config.get("knowledge_bases"):
        await validate_knowledge_bindings(
            conn, config.get("knowledge_tenant_id", ""), config["knowledge_bases"]
        )
    refs = [VersionRef.model_validate(item) for item in config.get("tools", [])]
    for ref in refs:
        await active_tool(conn, ref)
    for ref in [VersionRef.model_validate(item) for item in config.get("ui_components", [])]:
        await active_component(conn, ref.id, ref.version)
    skills: list[SkillVersion] = []
    for ref in [VersionRef.model_validate(item) for item in config.get("skills", [])]:
        skill = await skill_version(conn, ref.id, ref.version)
        if not skill.enabled:
            raise ControlError(409, "skill_disabled", "Agent 所绑定的 Skill 已禁用。")
        if not set(skill.tools) <= set(refs):
            raise ControlError(409, "skill_tools_not_allowed", "Skill 工具不在 Agent 绑定范围内。")
        skills.append(skill)
    return {**row, "model": model, "tool_refs": refs, "skills": skills}


async def resolve_agent_version_for_principal(
    conn: Conn, agent_id: str, version: int, principal: Principal
) -> dict[str, Any]:
    selected = await resolve_agent_version(conn, agent_id, version)
    await authorize_agent_bindings(conn, selected, principal)
    return selected
