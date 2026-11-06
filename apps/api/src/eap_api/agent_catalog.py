"""Runtime Agent lookup; only published versions are exposed to chat."""

from typing import Any

from eap_api.control_db import Conn, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import model_version
from eap_api.control_skills import SkillVersion, skill_version
from eap_api.control_tools import VersionRef, active_tool


async def public_agents(conn: Conn) -> list[dict[str, Any]]:
    rows = await (
        await conn.execute(
            "SELECT a.id,v.config->>'name' AS name,v.config->>'description' AS description,"
            "a.published_version FROM control_agents a JOIN control_agent_versions v "
            "ON v.agent_id=a.id AND v.version=a.published_version WHERE a.enabled=true "
            "ORDER BY name,id"
        )
    ).fetchall()
    return [dict(row) for row in rows]


async def resolve_agent(conn: Conn, agent_id: str | None) -> dict[str, Any] | None:
    if agent_id is None:
        return None
    pointer = await fetch_one(
        conn, "SELECT published_version FROM control_agents WHERE id=%s FOR SHARE", (agent_id,)
    )
    if pointer is None or pointer["published_version"] is None:
        raise ControlError(409, "agent_unavailable", "请选择仍处于启用状态的已发布 Agent。")
    return await resolve_agent_version(conn, agent_id, pointer["published_version"])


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
    refs = [VersionRef.model_validate(item) for item in config.get("tools", [])]
    for ref in refs:
        await active_tool(conn, ref)
    skills: list[SkillVersion] = []
    for ref in [VersionRef.model_validate(item) for item in config.get("skills", [])]:
        skill = await skill_version(conn, ref.id, ref.version)
        if not skill.enabled:
            raise ControlError(409, "skill_disabled", "Agent 所绑定的 Skill 已禁用。")
        if not set(skill.tools) <= set(refs):
            raise ControlError(409, "skill_tools_not_allowed", "Skill 工具不在 Agent 绑定范围内。")
        skills.append(skill)
    return {**row, "model": model, "tool_refs": refs, "skills": skills}
