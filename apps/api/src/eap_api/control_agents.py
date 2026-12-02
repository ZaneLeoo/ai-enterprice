"""Publishing is an append, never an edit to a version used by a Run."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, Response
from psycopg import sql
from psycopg.errors import ForeignKeyViolation
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, model_validator

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.agent_ownership import AGENT_TENANT_SQL, AGENT_VERSIONS_JOIN
from eap_api.agent_runtime import AgentSettings
from eap_api.chat_contract import StarterPrompt
from eap_api.config import get_settings
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import Label, ModelConfig, model_version
from eap_api.control_skills import skill_version
from eap_api.control_tools import VersionRef, active_tool, tool_row
from eap_api.control_ui_components import active_component
from eap_api.identity_admin import require_role, scoped_tenant
from eap_api.knowledge_contract import KNOWLEDGE_TOOL_ID
from eap_api.knowledge_permissions import validate_knowledge_bindings
from eap_api.pagination import CatalogQueryDep, PageView, catalog_list

ModelId = Annotated[str, Field(min_length=1, max_length=80)]

router = APIRouter(
    prefix=f"{ADMIN_PATH}/agents", dependencies=[Depends(require_admin)], tags=["admin-agents"]
)


class AgentDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Label
    description: str = Field(default="", max_length=500)
    prompt: str = Field(
        default="你是企业工作助手，请准确、简洁地用中文回答。", min_length=1, max_length=16000
    )
    model_id: ModelId
    additional_model_ids: list[ModelId] = Field(default_factory=list, max_length=19)
    limits: AgentSettings = Field(default_factory=AgentSettings)
    tools: list[VersionRef] = Field(default_factory=list[VersionRef], max_length=40)
    skills: list[VersionRef] = Field(default_factory=list[VersionRef], max_length=12)
    knowledge_bases: list[str] = Field(default_factory=list, max_length=20)
    ui_components: list[VersionRef] = Field(default_factory=list[VersionRef], max_length=40)
    starter_prompts: list[StarterPrompt] = Field(default_factory=list[StarterPrompt], max_length=4)
    knowledge_tenant_id: str | None = None

    @model_validator(mode="after")
    def unique_bindings(self) -> "AgentDraft":
        for refs in (self.tools, self.skills, self.ui_components):
            if len({ref.id for ref in refs}) != len(refs):
                raise ValueError("同一资源只能绑定一个版本")
        if len(set(self.knowledge_bases)) != len(self.knowledge_bases):
            raise ValueError("知识库不能重复绑定")
        if len({self.model_id, *self.additional_model_ids}) != 1 + len(self.additional_model_ids):
            raise ValueError("模型不能重复绑定")
        return self


class AgentWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    draft: AgentDraft
    enabled: bool = True


class AgentMetadataWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Label
    description: str = Field(default="", max_length=500)


class AgentView(AgentWrite):
    model_config = ConfigDict(extra="ignore")
    id: str
    published_version: int | None
    published_config: AgentDraft | None = None
    updated_at: datetime


class AgentVersion(BaseModel):
    agent_id: str
    version: int
    model_id: str
    model_version: int
    config: AgentDraft
    created_at: datetime


async def with_knowledge_tool(conn: Conn, draft: AgentDraft) -> AgentDraft:
    """Materialize the KB's execution dependency before pinning and authorizing it."""
    if not draft.knowledge_bases or any(ref.id == KNOWLEDGE_TOOL_ID for ref in draft.tools):
        return draft
    if len(draft.tools) >= 40:
        raise ControlError(
            409, "agent_tool_limit", "知识检索需要一个工具名额，请减少所绑定的工具后发布。"
        )
    try:
        tool = await tool_row(conn, KNOWLEDGE_TOOL_ID)
    except ControlError as exc:
        if exc.code != "tool_not_found":
            raise
        raise ControlError(
            409, "knowledge_tool_unavailable", "知识检索服务尚未注册，请先检查知识 MCP 服务。"
        ) from exc
    if tool.current_version is None:
        raise ControlError(
            409, "knowledge_tool_unavailable", "知识检索工具尚无已确认版本，请先检查工具目录。"
        )
    # validate_bindings still enforces enabled state, approved schema/connection
    # versions and tool-name uniqueness. Never enable or upgrade an explicit ref.
    return draft.model_copy(
        update={"tools": [*draft.tools, VersionRef(id=tool.id, version=tool.current_version)]}
    )


async def validate_bindings(conn: Conn, draft: AgentDraft) -> None:
    await validate_knowledge_bindings(
        conn, get_settings().identity_tenant_id.strip(" "), draft.knowledge_bases
    )
    if draft.knowledge_bases and not any(ref.id == KNOWLEDGE_TOOL_ID for ref in draft.tools):
        raise ControlError(
            409, "knowledge_tool_required", "该发布版本缺少知识检索依赖，请重新发布 Agent。"
        )
    names: set[str] = set()
    for ref in draft.tools:
        tool, _ = await active_tool(conn, ref)
        if tool.name in names:
            raise ControlError(409, "tool_name_conflict", f"所选工具的调用名称 {tool.name} 重复。")
        names.add(tool.name)
    allowlist = set(draft.tools)
    for ref in draft.skills:
        try:
            skill = await skill_version(conn, ref.id, ref.version)
        except ControlError as exc:
            raise ControlError(409, "invalid_skill_binding", "所绑定的 Skill 版本不存在。") from exc
        if not skill.enabled:
            raise ControlError(409, "skill_disabled", f"Skill {skill.name} 已禁用。")
        if not set(skill.tools) <= allowlist:
            raise ControlError(
                409,
                "skill_tools_not_allowed",
                f"请先在 Agent 中显式绑定 Skill {skill.name} 引用的工具版本。",
            )
    for ref in draft.ui_components:
        await active_component(conn, ref.id, ref.version)


def unknown_agent() -> ControlError:
    return ControlError(404, "agent_not_found", "Agent 不存在。")


def normalize_draft_tenant(draft: AgentDraft) -> AgentDraft:
    tenant = (draft.knowledge_tenant_id or "").strip(" ") or None
    if tenant is not None and tenant != get_settings().identity_tenant_id.strip(" "):
        raise ControlError(422, "agent_tenant_mismatch", "Agent 的知识库租户与当前部署租户不一致。")
    return draft.model_copy(update={"knowledge_tenant_id": tenant})


AGENT_SELECT = (
    f"SELECT a.*,v.config AS published_config FROM control_agents a {AGENT_VERSIONS_JOIN}"
)


async def agent_row(conn: Conn, agent_id: str) -> AgentView:
    row = await fetch_one(conn, AGENT_SELECT + " WHERE a.id=%s", (agent_id,))
    if row is None:
        raise unknown_agent()
    return AgentView.model_validate(row)


async def pinned_agent(conn: Conn, agent_id: str, version: int) -> AgentVersion:
    row = await fetch_one(
        conn,
        "SELECT * FROM control_agent_versions WHERE agent_id=%s AND version=%s",
        (agent_id, version),
    )
    if row is None:
        raise ControlError(404, "agent_version_not_found", "Agent 发布版本不存在。")
    return AgentVersion.model_validate(row)


@router.get("")
async def list_agents(
    db: ControlDB,
    query: CatalogQueryDep,
    status: Literal["published", "draft"] | None = None,
    tenant_id: str | None = None,
    role_id: str | None = None,
    assignment: Literal["all", "assigned", "unassigned"] = "all",
) -> list[AgentView] | PageView[AgentView]:
    selected_tenant = (
        scoped_tenant(tenant_id) if tenant_id is not None or role_id is not None else None
    )
    keyword_expr = (
        "concat_ws(' ',"
        "CASE WHEN a.published_version IS NULL THEN a.draft->>'name' ELSE v.config->>'name' END,"
        "CASE WHEN a.published_version IS NULL THEN a.draft->>'description' ELSE v.config->>'description' END,"
        "a.id)"
        if selected_tenant is not None
        else "concat_ws(' ',a.draft->>'name',a.draft->>'description',a.id)"
    )
    select: sql.SQL | sql.Composed = sql.SQL(
        AGENT_SELECT + " WHERE "
        f"(%s::text IS NULL OR {keyword_expr} ILIKE '%%'||%s::text||'%%') "
        "AND (%s::boolean IS NULL OR a.enabled=%s::boolean) "
        "AND (%s::text IS NULL OR (CASE WHEN a.published_version IS NULL THEN 'draft' ELSE 'published' END)=%s::text)"
    )
    params: tuple[object, ...] = (
        query.keyword,
        query.keyword,
        query.enabled,
        query.enabled,
        status,
        status,
    )
    async with db.pool.connection() as conn:
        if selected_tenant is not None:
            select += sql.SQL(f" AND {AGENT_TENANT_SQL}=%s")
            params += (get_settings().identity_tenant_id, selected_tenant)
            if role_id is not None and assignment != "all":
                await require_role(conn, selected_tenant, role_id)
                select += sql.SQL(" AND NOT " if assignment == "unassigned" else " AND ")
                select += sql.SQL(
                    "EXISTS (SELECT 1 FROM identity_role_agents ra "
                    "WHERE ra.tenant_id=%s AND ra.role_id=%s AND ra.agent_id=a.id)"
                )
                params += (selected_tenant, role_id)
        return await catalog_list(
            conn,
            AgentView,
            query,
            select=select,
            params=params,
            order=sql.SQL(" ORDER BY a.updated_at DESC,a.id"),
        )


@router.get("/{agent_id}")
async def get_agent(agent_id: str, db: ControlDB) -> AgentView:
    async with db.pool.connection() as conn:
        return await agent_row(conn, agent_id)


@router.post("", status_code=201)
async def create_agent(payload: AgentWrite, db: ControlDB) -> AgentView:
    agent_id = str(uuid4())
    draft = normalize_draft_tenant(payload.draft)
    try:
        async with db.pool.connection() as conn:
            await conn.execute(
                "INSERT INTO control_agents(id,draft_model_id,draft,enabled) VALUES(%s,%s,%s,%s)",
                (
                    agent_id,
                    draft.model_id,
                    Jsonb(draft.model_dump(mode="json")),
                    payload.enabled,
                ),
            )
            return await agent_row(conn, agent_id)
    except ForeignKeyViolation:
        raise ControlError(422, "invalid_model_binding", "请选择已注册的模型。") from None


@router.put("/{agent_id}")
async def update_agent(agent_id: str, payload: AgentWrite, db: ControlDB) -> AgentView:
    draft = normalize_draft_tenant(payload.draft)
    try:
        async with db.pool.connection() as conn:
            row = await fetch_one(
                conn,
                "UPDATE control_agents SET draft_model_id=%s,draft=%s,enabled=%s,updated_at=now() WHERE id=%s RETURNING id",
                (
                    draft.model_id,
                    Jsonb(draft.model_dump(mode="json")),
                    payload.enabled,
                    agent_id,
                ),
            )
            if row is None:
                raise unknown_agent()
            return await agent_row(conn, agent_id)
    except ForeignKeyViolation:
        raise ControlError(422, "invalid_model_binding", "请选择已注册的模型。") from None


@router.patch("/{agent_id}/metadata")
async def update_metadata(agent_id: str, payload: AgentMetadataWrite, db: ControlDB) -> AgentView:
    async with db.pool.connection() as conn, conn.transaction():
        row = await fetch_one(
            conn,
            "SELECT draft FROM control_agents WHERE id=%s FOR UPDATE",
            (agent_id,),
        )
        if row is None:
            raise unknown_agent()
        draft = normalize_draft_tenant(AgentDraft.model_validate(row["draft"]))
        await conn.execute(
            "UPDATE control_agents SET draft=draft || %s,updated_at=now() WHERE id=%s",
            (
                Jsonb({**payload.model_dump(), "knowledge_tenant_id": draft.knowledge_tenant_id}),
                agent_id,
            ),
        )
        return await agent_row(conn, agent_id)


@router.delete("/{agent_id}", status_code=204)
async def delete_draft(agent_id: str, db: ControlDB) -> Response:
    async with db.pool.connection() as conn, conn.transaction():
        row = await fetch_one(
            conn, "SELECT revision_seq FROM control_agents WHERE id=%s FOR UPDATE", (agent_id,)
        )
        if row is None:
            raise unknown_agent()
        if row["revision_seq"] != 0:
            raise ControlError(
                409, "agent_has_versions", "已有发布记录的 Agent 可以禁用，不能删除。"
            )
        await conn.execute("DELETE FROM control_agents WHERE id=%s", (agent_id,))
    return Response(status_code=204)


@router.get("/{agent_id}/versions")
async def list_versions(agent_id: str, db: ControlDB) -> list[AgentVersion]:
    async with db.pool.connection() as conn:
        await agent_row(conn, agent_id)
        rows = await fetch_all(
            conn,
            "SELECT * FROM control_agent_versions WHERE agent_id=%s ORDER BY version DESC",
            (agent_id,),
        )
    return [AgentVersion.model_validate(row) for row in rows]


@router.post("/{agent_id}/publish", status_code=201)
async def publish(agent_id: str, db: ControlDB) -> AgentVersion:
    async with db.pool.connection() as conn, conn.transaction():
        row = await fetch_one(
            conn, "SELECT * FROM control_agents WHERE id=%s FOR UPDATE", (agent_id,)
        )
        if row is None:
            raise unknown_agent()
        draft = normalize_draft_tenant(AgentDraft.model_validate(row["draft"]))
        draft = await with_knowledge_tool(conn, draft)
        if draft.knowledge_bases:
            draft = draft.model_copy(
                update={"knowledge_tenant_id": get_settings().identity_tenant_id.strip(" ") or None}
            )
        await conn.execute(
            "SELECT id FROM control_models WHERE id=ANY(%s) ORDER BY id FOR SHARE",
            ([draft.model_id, *draft.additional_model_ids],),
        )
        model_revision = await validate_inference_model(conn, draft.model_id)
        await validate_bindings(conn, draft)
        version: int = row["revision_seq"] + 1
        await conn.execute(
            "INSERT INTO control_agent_versions(agent_id,version,model_id,model_version,config) VALUES(%s,%s,%s,%s,%s)",
            (
                agent_id,
                version,
                draft.model_id,
                model_revision,
                Jsonb(draft.model_dump(mode="json")),
            ),
        )
        for model_id in draft.additional_model_ids:
            additional_version = await validate_inference_model(
                conn, model_id, require_declared=True
            )
            await conn.execute(
                "INSERT INTO control_agent_additional_models"
                "(agent_id,agent_version,model_id,model_version) VALUES(%s,%s,%s,%s)",
                (agent_id, version, model_id, additional_version),
            )
        await conn.execute(
            "UPDATE control_agents SET published_version=%s,revision_seq=%s,draft=%s,updated_at=now() WHERE id=%s",
            (version, version, Jsonb(draft.model_dump(mode="json")), agent_id),
        )
        return await pinned_agent(conn, agent_id, version)


@router.post("/{agent_id}/activate/{version}")
async def activate(agent_id: str, version: int, db: ControlDB) -> AgentView:
    async with db.pool.connection() as conn, conn.transaction():
        await conn.execute("SELECT id FROM control_agents WHERE id=%s FOR UPDATE", (agent_id,))
        candidate = await pinned_agent(conn, agent_id, version)
        config = normalize_draft_tenant(candidate.config)
        await validate_inference_model(conn, candidate.model_id, candidate.model_version)
        additional = await fetch_all(
            conn,
            "SELECT model_id,model_version FROM control_agent_additional_models "
            "WHERE agent_id=%s AND agent_version=%s",
            (agent_id, version),
        )
        for ref in additional:
            await validate_inference_model(conn, ref["model_id"], ref["model_version"])
        await validate_bindings(conn, config)
        await conn.execute(
            "UPDATE control_agents SET published_version=%s,updated_at=now() WHERE id=%s",
            (version, agent_id),
        )
        return await agent_row(conn, agent_id)


async def validate_inference_model(
    conn: Conn, model_id: str, version: int | None = None, *, require_declared: bool = False
) -> int:
    model = await model_version(conn, model_id, version)
    if not model["enabled"]:
        raise ControlError(409, "model_disabled", "所绑定的模型已禁用。")
    config = ModelConfig.model_validate(model["config"])
    config.require_purpose("inference")
    if require_declared and config.purpose is None:
        raise ControlError(422, "model_purpose_required", "请先在模型库中将模型用途设为模型推理。")
    return int(model["version"])
