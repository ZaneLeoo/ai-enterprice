"""Agent knowledge bindings and authenticated source access."""

from typing import Annotated

from fastapi import APIRouter, Depends, Response

from eap_api.config import get_settings
from eap_api.control_db import Conn, fetch_all, fetch_one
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


public_router = APIRouter(prefix="/api/v1/knowledge-bases", tags=["knowledge"])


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
