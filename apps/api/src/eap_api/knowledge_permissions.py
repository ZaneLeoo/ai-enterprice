"""Agent knowledge bindings and authenticated source access."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field

from eap_api.config import get_settings
from eap_api.control_db import Conn, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.identity import Principal, resolve_principal
from eap_api.identity_auth import PrincipalDep
from eap_api.knowledge_retrieval import KnowledgeScope, visible_documents
from eap_api.knowledge_structure import parse_stored_positions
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


class KnowledgeSourcePosition(BaseModel):
    model_config = ConfigDict(extra="forbid")
    page: int = Field(ge=1, le=10000)
    x0: float = Field(ge=0.0, le=1.0)
    y0: float = Field(ge=0.0, le=1.0)
    x1: float = Field(ge=0.0, le=1.0)
    y1: float = Field(ge=0.0, le=1.0)


class KnowledgeSourceDetail(BaseModel):
    document_id: str
    document_title: str
    original_filename: str
    document_version: int
    ordinal: int
    start_char: int
    end_char: int
    content: str
    keywords: list[str] = Field(default_factory=lambda: list[str]())
    pages: list[int] = Field(default_factory=lambda: list[int]())
    kind: str = "text"
    asset_urls: list[str] = Field(default_factory=lambda: list[str]())
    original_url: str | None = None
    positions: list[KnowledgeSourcePosition] = Field(
        default_factory=lambda: list[KnowledgeSourcePosition]()
    )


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
) -> KnowledgeSourceDetail:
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
            "SELECT d.id AS document_id,d.title AS document_title,"
            "COALESCE(v.original_filename,d.original_filename) AS original_filename,"
            "c.document_version,c.ordinal,c.start_char,c.end_char,c.content,c.keywords,c.source_metadata "
            "FROM knowledge_chunks c JOIN knowledge_documents d ON d.tenant_id=c.tenant_id AND d.id=c.document_id "
            "AND d.active_index_job_id=c.job_id AND COALESCE(d.published_version,d.current_version)=c.document_version AND d.status='ready' "
            "JOIN knowledge_document_versions v ON v.tenant_id=c.tenant_id "
            "AND v.document_id=c.document_id AND v.version=c.document_version "
            "WHERE c.tenant_id=%s AND d.knowledge_base_id=%s AND c.job_id=%s AND c.ordinal=%s AND d.id=ANY(%s)",
            (current.identity.tenant_id, knowledge_base_id, job_id, ordinal, docs),
        )
    if row is None:
        raise ControlError(404, "knowledge_source_not_found", "来源不可访问或已失效。")
    response.headers["Cache-Control"] = "no-store"
    metadata: dict[str, Any] = row.pop("source_metadata", {}) or {}
    document_path = (
        f"/api/v1/knowledge-bases/{knowledge_base_id}/documents/{row['document_id']}"
        f"/versions/{row['document_version']}"
    )
    row.update(
        pages=metadata.get("pages", []),
        kind=metadata.get("kind", "text"),
        asset_urls=[document_path + "/assets/" + asset for asset in metadata.get("asset_ids", [])],
        original_url=document_path + "/original" if metadata else None,
        positions=parse_stored_positions(metadata.get("positions")),
    )
    return KnowledgeSourceDetail.model_validate(row)


async def authorize_document(
    conn: Conn, principal: Principal, base_id: str, document_id: str, version: int
) -> str:
    from eap_api.agent_catalog import current_agent_resources

    current = await resolve_principal(conn, principal.identity)
    reachable = await current_agent_resources(conn, current, "knowledge_base")
    if base_id not in reachable:
        raise ControlError(404, "knowledge_source_not_found", "来源不可访问或已失效。")
    row = await fetch_one(
        conn,
        "SELECT d.id FROM knowledge_documents d JOIN knowledge_bases k "
        "ON k.tenant_id=d.tenant_id AND k.id=d.knowledge_base_id "
        "WHERE d.tenant_id=%s AND d.knowledge_base_id=%s AND d.id=%s "
        "AND COALESCE(d.published_version,d.current_version)=%s AND d.status='ready' "
        "AND d.active_index_job_id IS NOT NULL AND k.enabled",
        (current.identity.tenant_id, base_id, document_id, version),
    )
    if row is None:
        raise ControlError(404, "knowledge_source_not_found", "来源不可访问或已失效。")
    return current.identity.tenant_id


@public_router.get("/{base_id}/documents/{document_id}/versions/{version}/original")
async def public_original(
    base_id: str,
    document_id: str,
    version: int,
    db: Annotated[ChatStore, Depends(get_store)],
    principal: PrincipalDep,
) -> FileResponse:
    from eap_api.knowledge_workflow import original_response

    async with db.pool.connection() as conn:
        tenant = await authorize_document(conn, principal, base_id, document_id, version)
        return await original_response(conn, tenant, base_id, document_id, version)


@public_router.get("/{base_id}/documents/{document_id}/versions/{version}/assets/{asset_id}")
async def public_asset(
    base_id: str,
    document_id: str,
    version: int,
    asset_id: str,
    db: Annotated[ChatStore, Depends(get_store)],
    principal: PrincipalDep,
) -> FileResponse:
    from eap_api.knowledge_workflow import asset_response

    async with db.pool.connection() as conn:
        tenant = await authorize_document(conn, principal, base_id, document_id, version)
        return await asset_response(
            conn, tenant, base_id, document_id, version, asset_id, published=True
        )
