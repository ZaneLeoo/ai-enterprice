"""Knowledge binding validation, document grants and authenticated source access."""

from typing import Annotated

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, ConfigDict, Field

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.config import get_settings
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.identity import resolve_principal
from eap_api.identity_auth import PrincipalDep
from eap_api.knowledge_retrieval import KnowledgeScope, visible_documents
from eap_api.store import ChatStore
from eap_api.store_dependencies import get_store


async def validate_knowledge_bindings(conn: Conn, tenant: str, base_ids: list[str]) -> None:
    if not base_ids:
        return
    rows = await fetch_all(
        conn,
        "SELECT id FROM knowledge_bases WHERE tenant_id=%s AND id=ANY(%s) AND enabled",
        (tenant, base_ids),
    )
    if {row["id"] for row in rows} != set(base_ids):
        raise ControlError(
            409, "knowledge_binding_unavailable", "绑定的知识库不存在、已停用或属于其他企业。"
        )


class DocumentGrants(BaseModel):
    model_config = ConfigDict(extra="forbid")
    access_level: str = Field(pattern="^(tenant|restricted)$")
    user_ids: list[str] = Field(default_factory=list, max_length=100)
    role_ids: list[str] = Field(default_factory=list, max_length=100)


class BaseRoleGrants(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role_ids: list[str] = Field(default_factory=list, max_length=100)


admin_router = APIRouter(
    prefix=f"{ADMIN_PATH}/knowledge-bases", dependencies=[Depends(require_admin)]
)
public_router = APIRouter(prefix="/api/v1/knowledge-bases", tags=["knowledge"])


@admin_router.get("/{knowledge_base_id}/roles")
async def get_base_roles(knowledge_base_id: str, db: ControlDB) -> BaseRoleGrants:
    async with db.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT role_id FROM identity_resource_grants WHERE tenant_id=%s AND resource_type='knowledge_base' AND resource_id=%s ORDER BY role_id",
            (get_settings().identity_tenant_id, knowledge_base_id),
        )
    return BaseRoleGrants(role_ids=[row["role_id"] for row in rows])


@admin_router.put("/{knowledge_base_id}/roles")
async def replace_base_roles(
    knowledge_base_id: str, payload: BaseRoleGrants, db: ControlDB
) -> BaseRoleGrants:
    tenant = get_settings().identity_tenant_id
    async with db.pool.connection() as conn, conn.transaction():
        base = await fetch_one(
            conn,
            "SELECT id FROM knowledge_bases WHERE tenant_id=%s AND id=%s FOR UPDATE",
            (tenant, knowledge_base_id),
        )
        if base is None:
            raise ControlError(404, "knowledge_base_not_found", "知识库不存在。")
        roles = await fetch_all(
            conn,
            "SELECT id FROM identity_roles WHERE tenant_id=%s AND id=ANY(%s) FOR SHARE",
            (tenant, payload.role_ids),
        )
        if {row["id"] for row in roles} != set(payload.role_ids):
            raise ControlError(422, "knowledge_grant_invalid", "仅可授权本企业已存在的角色。")
        await conn.execute(
            "DELETE FROM identity_resource_grants WHERE tenant_id=%s AND resource_type='knowledge_base' AND resource_id=%s",
            (tenant, knowledge_base_id),
        )
        for role_id in sorted(set(payload.role_ids)):
            await conn.execute(
                "INSERT INTO identity_resource_grants(tenant_id,role_id,resource_type,resource_id) VALUES(%s,%s,'knowledge_base',%s)",
                (tenant, role_id, knowledge_base_id),
            )
            await conn.execute(
                "INSERT INTO identity_role_permissions(tenant_id,role_id,permission) VALUES(%s,%s,'knowledge_base.use') ON CONFLICT DO NOTHING",
                (tenant, role_id),
            )
    return BaseRoleGrants(role_ids=sorted(set(payload.role_ids)))


async def document_row(conn: Conn, kb_id: str, doc_id: str) -> dict[str, object]:
    row = await fetch_one(
        conn,
        "SELECT * FROM knowledge_documents WHERE tenant_id=%s AND knowledge_base_id=%s AND id=%s AND status<>'deleted' FOR UPDATE",
        (get_settings().identity_tenant_id, kb_id, doc_id),
    )
    if row is None:
        raise ControlError(404, "knowledge_document_not_found", "文档不存在。")
    return row


async def grants_view(conn: Conn, doc_id: str, access_level: str) -> DocumentGrants:
    tenant = get_settings().identity_tenant_id
    users = await fetch_all(
        conn,
        "SELECT user_id FROM knowledge_document_user_grants WHERE tenant_id=%s AND document_id=%s ORDER BY user_id",
        (tenant, doc_id),
    )
    roles = await fetch_all(
        conn,
        "SELECT role_id FROM knowledge_document_role_grants WHERE tenant_id=%s AND document_id=%s ORDER BY role_id",
        (tenant, doc_id),
    )
    return DocumentGrants(
        access_level=access_level,
        user_ids=[row["user_id"] for row in users],
        role_ids=[row["role_id"] for row in roles],
    )


@admin_router.get("/{knowledge_base_id}/documents/{document_id}/grants")
async def get_grants(knowledge_base_id: str, document_id: str, db: ControlDB) -> DocumentGrants:
    async with db.pool.connection() as conn, conn.transaction():
        row = await document_row(conn, knowledge_base_id, document_id)
        return await grants_view(conn, document_id, str(row["access_level"]))


@admin_router.put("/{knowledge_base_id}/documents/{document_id}/grants")
async def replace_grants(
    knowledge_base_id: str, document_id: str, payload: DocumentGrants, db: ControlDB
) -> DocumentGrants:
    tenant = get_settings().identity_tenant_id
    async with db.pool.connection() as conn, conn.transaction():
        await document_row(conn, knowledge_base_id, document_id)
        users = await fetch_all(
            conn,
            "SELECT id FROM identity_users WHERE tenant_id=%s AND id=ANY(%s)",
            (tenant, payload.user_ids),
        )
        roles = await fetch_all(
            conn,
            "SELECT id FROM identity_roles WHERE tenant_id=%s AND id=ANY(%s)",
            (tenant, payload.role_ids),
        )
        if {row["id"] for row in users} != set(payload.user_ids) or {
            row["id"] for row in roles
        } != set(payload.role_ids):
            raise ControlError(422, "knowledge_grant_invalid", "仅可授权本企业已存在的用户和角色。")
        await conn.execute(
            "UPDATE knowledge_documents SET access_level=%s,updated_at=now() WHERE tenant_id=%s AND id=%s",
            (payload.access_level, tenant, document_id),
        )
        await conn.execute(
            "DELETE FROM knowledge_document_user_grants WHERE tenant_id=%s AND document_id=%s",
            (tenant, document_id),
        )
        await conn.execute(
            "DELETE FROM knowledge_document_role_grants WHERE tenant_id=%s AND document_id=%s",
            (tenant, document_id),
        )
        for user_id in sorted(set(payload.user_ids)):
            await conn.execute(
                "INSERT INTO knowledge_document_user_grants(tenant_id,document_id,user_id) VALUES(%s,%s,%s)",
                (tenant, document_id, user_id),
            )
        for role_id in sorted(set(payload.role_ids)):
            await conn.execute(
                "INSERT INTO knowledge_document_role_grants(tenant_id,document_id,role_id) VALUES(%s,%s,%s)",
                (tenant, document_id, role_id),
            )
        return await grants_view(conn, document_id, payload.access_level)


@public_router.get("")
async def list_public_bases(
    db: Annotated[ChatStore, Depends(get_store)], principal: PrincipalDep
) -> list[dict[str, object]]:
    async with db.pool.connection() as conn:
        from eap_api.agent_catalog import current_agent_resources

        rows = await fetch_all(
            conn,
            "SELECT id,name,description FROM knowledge_bases WHERE tenant_id=%s AND enabled ORDER BY name,id",
            (principal.identity.tenant_id,),
        )
        reachable = await current_agent_resources(conn, principal, "knowledge_base")
    return [row for row in rows if row["id"] in reachable]


@public_router.get("/{knowledge_base_id}/sources/{job_id}/{ordinal}")
async def get_source(
    knowledge_base_id: str,
    job_id: str,
    ordinal: int,
    response: Response,
    db: Annotated[ChatStore, Depends(get_store)],
    principal: PrincipalDep,
) -> dict[str, object]:
    settings = get_settings()
    async with db.pool.connection() as conn:
        from eap_api.agent_catalog import current_agent_resources

        current = await resolve_principal(conn, principal.identity)
        reachable = await current_agent_resources(conn, current, "knowledge_base")
        if knowledge_base_id not in reachable:
            raise ControlError(404, "knowledge_source_not_found", "来源不可访问或已失效。")
        scope = KnowledgeScope(
            current.identity.tenant_id,
            (knowledge_base_id,),
            current.identity,
            tuple(current.role_ids),
        )
        docs = await visible_documents(conn, settings, scope)
        row = await fetch_one(
            conn,
            "SELECT d.id AS document_id,d.title AS document_title,d.original_filename,c.document_version,c.ordinal,c.start_char,c.end_char,c.content,c.keywords "
            "FROM knowledge_chunks c JOIN knowledge_documents d ON d.tenant_id=c.tenant_id AND d.id=c.document_id "
            "AND d.active_index_job_id=c.job_id AND d.current_version=c.document_version AND d.status='ready' "
            "WHERE c.tenant_id=%s AND d.knowledge_base_id=%s AND c.job_id=%s AND c.ordinal=%s AND d.id=ANY(%s)",
            (current.identity.tenant_id, knowledge_base_id, job_id, ordinal, docs),
        )
    if row is None:
        raise ControlError(404, "knowledge_source_not_found", "来源不可访问或已失效。")
    response.headers["Cache-Control"] = "no-store"
    return row
