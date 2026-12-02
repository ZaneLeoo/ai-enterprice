"""Runtime Agent lookup; only published versions are exposed to chat."""

from typing import Any, Literal

from eap_api.agent_ownership import AGENT_TENANT_SQL, AGENT_VERSIONS_JOIN, agent_tenant
from eap_api.config import get_settings
from eap_api.control_db import Conn, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import model_version
from eap_api.control_skills import SkillVersion, skill_version
from eap_api.control_tools import VersionRef, active_tool
from eap_api.control_ui_components import active_component
from eap_api.identity import Principal
from eap_api.knowledge_permissions import validate_knowledge_bindings
from eap_api.web_contract import WEB_TOOL_IDS
from eap_api.workspace import WORKSPACE_TOOL_ID


def forbidden(resource_type: str, resource_id: str) -> ControlError:
    labels = {"agent": "Agent", "skill": "Skill", "tool": "工具"}
    return ControlError(
        403,
        "resource_forbidden",
        f"当前账号没有使用{labels.get(resource_type, resource_type)} {resource_id} 的权限。",
    )


def authorize_agent_bindings(selected: dict[str, Any], principal: Principal) -> None:
    if agent_tenant(selected["config"]) != principal.identity.tenant_id:
        raise forbidden("agent", selected["id"])


LIVE_ROLE_GRANTS = (
    "FROM identity_user_roles ur "
    "JOIN identity_roles r ON r.tenant_id=ur.tenant_id AND r.id=ur.role_id "
    "JOIN identity_role_agents ra ON ra.tenant_id=r.tenant_id AND ra.role_id=r.id "
)
LIVE_MEMBERSHIP = "ur.tenant_id=%s AND ur.user_id=%s AND r.enabled=true"


async def accessible_agent_ids(conn: Conn, principal: Principal) -> set[str]:
    if not principal.role_ids:
        return set()
    identity = principal.identity
    rows = await fetch_all(
        conn,
        f"SELECT DISTINCT ra.agent_id {LIVE_ROLE_GRANTS} "
        f"JOIN control_agents a ON a.id=ra.agent_id {AGENT_VERSIONS_JOIN} "
        f"WHERE {LIVE_MEMBERSHIP} AND a.enabled AND v.version IS NOT NULL "
        f"AND {AGENT_TENANT_SQL}=ur.tenant_id",
        (identity.tenant_id, identity.user_id, get_settings().identity_tenant_id),
    )
    return {row["agent_id"] for row in rows}


async def authorize_agent_role_grant(conn: Conn, agent_id: str, principal: Principal) -> None:
    if principal.role_ids:
        identity = principal.identity
        grant = await fetch_one(
            conn,
            f"SELECT 1 {LIVE_ROLE_GRANTS} WHERE {LIVE_MEMBERSHIP} AND ra.agent_id=%s LIMIT 1",
            (identity.tenant_id, identity.user_id, agent_id),
        )
        if grant is not None:
            return
    raise forbidden("agent", agent_id)


BoundResourceType = Literal["tool", "skill", "knowledge_base", "ui_component"]


def agent_binds(
    selected: dict[str, Any], resource_type: BoundResourceType, resource_id: str
) -> bool:
    """Return whether a fixed Agent version contains a resource binding.

    Member authorization is checked at the Agent boundary. This helper only
    verifies that a downstream resource belongs to the already-authorized
    pinned Agent snapshot.
    """
    config = selected["config"]
    if resource_type == "tool":
        return any(ref.id == resource_id for ref in selected["tool_refs"])
    if resource_type == "skill":
        return any(skill.skill_id == resource_id for skill in selected["skills"])
    if resource_type == "knowledge_base":
        return resource_id in config.get("knowledge_bases", [])
    if resource_type == "ui_component":
        return any(item["id"] == resource_id for item in config.get("ui_components", []))
    return False


async def authorize_snapshot_resource(
    conn: Conn,
    snapshot: dict[str, Any],
    principal: Principal,
    resource_type: BoundResourceType,
    resource_id: str,
) -> dict[str, Any]:
    """Authorize a resource through the run's Agent snapshot.

    Agent runs derive downstream access from the pinned published version.
    """
    agent_id = snapshot.get("agent_id")
    if not agent_id or snapshot.get("agent_version") is None:
        raise ControlError(403, "resource_forbidden", "运行未绑定 Agent。")
    selected = await resolve_agent_version_for_principal(
        conn, agent_id, snapshot["agent_version"], principal
    )
    if not agent_binds(selected, resource_type, resource_id):
        raise forbidden(resource_type, resource_id)
    return selected


async def current_agent_resources(
    conn: Conn, principal: Principal, resource_type: BoundResourceType
) -> set[str]:
    """Return resources reachable through currently published Agents."""
    ids = await accessible_agent_ids(conn, principal)
    resources: set[str] = set()
    for agent_id in sorted(ids):
        try:
            selected = await resolve_agent_for_principal(conn, agent_id, principal)
        except ControlError:
            continue
        config = selected["config"]
        if resource_type == "knowledge_base":
            resources.update(config.get("knowledge_bases", []))
        elif resource_type == "tool":
            resources.update(ref.id for ref in selected["tool_refs"])
        elif resource_type == "skill":
            resources.update(skill.skill_id for skill in selected["skills"])
        elif resource_type == "ui_component":
            resources.update(item["id"] for item in config.get("ui_components", []))
    return resources


async def public_agents(conn: Conn, principal: Principal) -> list[dict[str, Any]]:
    ids = await accessible_agent_ids(conn, principal)
    if not ids:
        return []
    rows = await fetch_all(
        conn,
        "SELECT a.id,v.config->>'name' AS name,v.config->>'description' AS description,"
        "a.published_version FROM control_agents a JOIN control_agent_versions v "
        "ON v.agent_id=a.id AND v.version=a.published_version WHERE a.enabled=true "
        "AND a.id=ANY(%s) ORDER BY name,id",
        (sorted(ids),),
    )
    visible: list[dict[str, Any]] = []
    for row in rows:
        try:
            selected = await resolve_agent_version_for_principal(
                conn, row["id"], row["published_version"], principal
            )
        except ControlError:
            continue
        models = [
            {"id": model["id"], "name": model["name"], "vision": bool(model.get("vision"))}
            for model in await published_models(conn, selected)
            if model["enabled"]
        ]
        if not models:
            continue
        visible.append(
            {
                **dict(row),
                "models": models,
                "ui_components": selected["config"].get("ui_components", []),
                "starter_prompts": selected["config"].get("starter_prompts") or [],
                "web_search_available": any(
                    ref.id in WEB_TOOL_IDS for ref in selected["tool_refs"]
                ),
                "local_workspace_available": any(
                    ref.id == WORKSPACE_TOOL_ID for ref in selected["tool_refs"]
                ),
            }
        )
    return visible


async def published_models(conn: Conn, agent: dict[str, Any]) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """SELECT m.id,m.display_name AS name,m.enabled,refs.version,
        COALESCE((v.config->>'vision')::boolean, false) AS vision
        FROM (
            SELECT %s::text AS model_id,%s::integer AS version,0 AS priority
            UNION ALL
            SELECT model_id,model_version,1 FROM control_agent_additional_models
            WHERE agent_id=%s AND agent_version=%s
        ) refs
        JOIN control_models m ON m.id=refs.model_id
        JOIN control_model_versions v ON v.model_id=refs.model_id AND v.version=refs.version
        ORDER BY refs.priority,m.display_name,m.id""",
        (agent["model_id"], agent["model_version"], agent["id"], agent["version"]),
    )


async def select_agent_model(
    conn: Conn, agent: dict[str, Any], model_id: str | None = None
) -> dict[str, Any]:
    models = await published_models(conn, agent)
    if model_id is None:
        binding = next((model for model in models if model["enabled"]), None)
    else:
        binding = next((model for model in models if model["id"] == model_id), None)
        if binding is None:
            raise ControlError(409, "agent_model_unbound", "该模型不在 Agent 当前发布版本中。")
    if binding is None or not binding["enabled"]:
        raise ControlError(409, "model_disabled", "所选模型已禁用，请选择可用模型。")
    return await enabled_model_version(conn, binding["id"], binding["version"])


async def enabled_model_version(conn: Conn, model_id: str, version: int) -> dict[str, Any]:
    model = await model_version(conn, model_id, version)
    if not model["enabled"]:
        raise ControlError(409, "model_disabled", "所选模型已禁用，请选择可用模型。")
    return model


async def agent_pointer(conn: Conn, agent_id: str, principal: Principal) -> int:
    await authorize_agent_role_grant(conn, agent_id, principal)
    pointer = await fetch_one(
        conn, "SELECT published_version FROM control_agents WHERE id=%s FOR SHARE", (agent_id,)
    )
    if pointer is None or pointer["published_version"] is None:
        raise ControlError(409, "agent_unavailable", "请选择仍处于启用状态的已发布 Agent。")
    return pointer["published_version"]


async def resolve_agent_for_principal(
    conn: Conn, agent_id: str | None, principal: Principal
) -> dict[str, Any]:
    if agent_id is None:
        raise ControlError(403, "agent_required", "请选择已发布的 Agent。")
    version = await agent_pointer(conn, agent_id, principal)
    row = await agent_version_row(conn, agent_id, version)
    authorize_agent_bindings(row, principal)
    return await validate_agent_dependencies(conn, row)


async def agent_version_row(conn: Conn, agent_id: str, version: int) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        "SELECT a.id,a.enabled,a.published_version,v.version,v.config,v.model_id,v.model_version "
        "FROM control_agents a JOIN control_agent_versions v ON v.agent_id=a.id "
        "AND v.version=%s WHERE a.id=%s FOR SHARE",
        (version, agent_id),
    )
    if row is None or not row["enabled"]:
        raise ControlError(409, "agent_unavailable", "请选择仍处于启用状态的已发布 Agent。")
    return row


async def validate_agent_dependencies(conn: Conn, row: dict[str, Any]) -> dict[str, Any]:
    config = row["config"]
    if config.get("knowledge_bases"):
        await validate_knowledge_bindings(
            conn, agent_tenant(config) or "", config["knowledge_bases"]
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
    return {**row, "tool_refs": refs, "skills": skills}


async def resolve_agent_version_for_principal(
    conn: Conn, agent_id: str, version: int, principal: Principal
) -> dict[str, Any]:
    published_version = await agent_pointer(conn, agent_id, principal)
    published = await agent_version_row(conn, agent_id, published_version)
    authorize_agent_bindings(published, principal)
    row = (
        published
        if version == published_version
        else await agent_version_row(conn, agent_id, version)
    )
    authorize_agent_bindings(row, principal)
    return await validate_agent_dependencies(conn, row)
