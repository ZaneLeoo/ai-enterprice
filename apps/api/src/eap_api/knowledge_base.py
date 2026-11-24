"""Knowledge-base administration and controlled document ingestion."""

import asyncio
import hashlib
import re
from datetime import datetime
from pathlib import Path
from typing import Annotated, Any, Literal, cast
from uuid import uuid4

from fastapi import APIRouter, Depends, Form, Query, Response, UploadFile
from psycopg import sql
from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationError,
    model_validator,
)

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.config import get_settings
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.knowledge_chunking import Chunk, chunk_text, chunker_fingerprint
from eap_api.knowledge_config import (
    ENGINE_UPGRADE_NOTICE,
    ChunkingConfig,
    IndexingTechnique,
    RetrievalConfig,
)
from eap_api.knowledge_index import enqueue_index
from eap_api.knowledge_models import (
    default_rerank_model_id,
    embedding_settings,
    find_model,
    normalize_retrieval_model,
)
from eap_api.knowledge_parser import (
    EXTENSION_TYPES,
    MAX_DOCUMENT_BYTES,
    MAX_EXTRACTED_CHARS,
    SUPPORTED_DOCUMENT_TYPES,
    parse_document,
    validate_document_type,
)
from eap_api.knowledge_storage import KnowledgeStorage
from eap_api.pagination import CatalogQueryDep, PageView, catalog_list
from eap_api.store import ChatStore

KnowledgeName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
]
KnowledgeDescription = Annotated[str, StringConstraints(max_length=1000)]
DocumentStatus = Literal["uploaded", "processing", "ready", "failed", "deleted"]
SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$")


class KnowledgeBaseInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: KnowledgeName
    description: KnowledgeDescription = ""
    enabled: bool = True
    chunking_config: ChunkingConfig = Field(default_factory=ChunkingConfig)
    retrieval_config: RetrievalConfig = Field(default_factory=RetrievalConfig)
    indexing_technique: IndexingTechnique = "high_quality"
    keyword_number: int = Field(default=10, ge=1, le=30)
    embedding_model_id: str | None = Field(
        default=None, min_length=1, max_length=256, pattern=r"^[^\x00]+$"
    )
    analysis_model_id: str | None = Field(default=None, min_length=1, max_length=256)
    vision_model_id: str | None = Field(default=None, min_length=1, max_length=256)

    @model_validator(mode="after")
    def compatible_mode(self) -> "KnowledgeBaseInput":
        if self.indexing_technique == "economical" and self.chunking_config.mode == "parent_child":
            raise ValueError("父子分段仅支持 high_quality 索引")
        return self


class KnowledgeBaseView(KnowledgeBaseInput):
    model_config = ConfigDict(extra="ignore")
    id: str
    tenant_id: str
    active_release_id: str | None = None
    document_count: int = 0
    indexed_document_count: int = 0
    needs_republish_count: int = 0
    created_by_user_id: str | None
    created_at: datetime
    updated_at: datetime


class DocumentMetadata(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: KnowledgeName
    original_filename: str = Field(min_length=1, max_length=255)
    media_type: str = Field(min_length=1, max_length=120)
    size_bytes: int = Field(gt=0)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    status: DocumentStatus = "uploaded"
    current_version: int = Field(default=1, gt=0)


class KnowledgeDocumentView(DocumentMetadata):
    id: str
    tenant_id: str
    knowledge_base_id: str
    storage_key: str
    extracted_storage_key: str | None
    extracted_char_count: int | None
    page_count: int | None
    owner_user_id: str | None
    created_at: datetime
    updated_at: datetime
    deleted_at: datetime | None
    last_error: str | None
    active_index_job_id: str | None = None
    index_job_id: str | None = None
    index_status: str | None = None
    index_completed_chunks: int | None = None
    index_chunk_count: int | None = None
    index_error: str | None = None
    cleanup_pending: bool = False
    published_version: int | None = None
    draft_status: str | None = None
    draft_revision: int | None = None
    needs_republish: bool = False


def document_storage_key(
    tenant_id: str, knowledge_base_id: str, document_id: str, version: int
) -> str:
    for value in (tenant_id, knowledge_base_id, document_id):
        if not SAFE_ID.fullmatch(value):
            raise ControlError(422, "invalid_storage_scope", "文档存储范围标识无效。")
    if version < 1:
        raise ControlError(422, "invalid_document_version", "文档版本必须为正整数。")
    return f"tenants/{tenant_id}/knowledge-bases/{knowledge_base_id}/documents/{document_id}/v{version}/source"


def extracted_storage_key(
    tenant_id: str, knowledge_base_id: str, document_id: str, version: int
) -> str:
    source_key = document_storage_key(tenant_id, knowledge_base_id, document_id, version)
    return source_key.removesuffix("/source") + "/extracted.txt"


def tenant_id() -> str:
    return get_settings().identity_tenant_id


def unknown_knowledge_base() -> ControlError:
    return ControlError(404, "knowledge_base_not_found", "知识库不存在。")


router = APIRouter(
    prefix=f"{ADMIN_PATH}/knowledge-bases",
    dependencies=[Depends(require_admin)],
    tags=["admin-knowledge-bases"],
)


async def recover_document_uploads(store: ChatStore) -> None:
    """Run after acquiring the single-worker lock, before accepting new uploads."""
    message = "服务重启中断了文档解析，请重新上传。"
    async with store.pool.connection() as conn, conn.transaction():
        await conn.execute(
            "UPDATE knowledge_document_versions SET status='failed',error_message=%s "
            "WHERE status='processing' AND NOT EXISTS(SELECT 1 FROM knowledge_document_drafts q "
            "WHERE q.tenant_id=knowledge_document_versions.tenant_id "
            "AND q.document_id=knowledge_document_versions.document_id "
            "AND q.document_version=knowledge_document_versions.version)",
            (message,),
        )
        await conn.execute(
            "UPDATE knowledge_documents SET status='failed',last_error=%s,updated_at=now() "
            "WHERE status='processing'",
            (message,),
        )


@router.get("")
async def list_knowledge_bases(
    db: ControlDB,
    query: CatalogQueryDep,
    indexing_technique: IndexingTechnique | None = None,
) -> list[KnowledgeBaseView] | PageView[KnowledgeBaseView]:
    async with db.pool.connection() as conn:
        return await catalog_list(
            conn,
            KnowledgeBaseView,
            query,
            select=sql.SQL(
                "SELECT k.*,COALESCE(s.document_count,0)::int AS document_count,"
                "COALESCE(s.indexed_document_count,0)::int AS indexed_document_count,"
                "COALESCE(s.needs_republish_count,0)::int AS needs_republish_count "
                "FROM knowledge_bases k "
                "LEFT JOIN LATERAL ("
                "SELECT count(*) FILTER (WHERE d.status<>'deleted') AS document_count,"
                "count(*) FILTER (WHERE d.status='ready' AND d.active_index_job_id IS NOT NULL) AS indexed_document_count,"
                "count(*) FILTER (WHERE d.status<>'deleted' AND d.active_index_job_id IS NULL "
                "AND d.last_error=%s) AS needs_republish_count "
                "FROM knowledge_documents d "
                "WHERE d.tenant_id=k.tenant_id AND d.knowledge_base_id=k.id"
                ") s ON true "
                "WHERE k.tenant_id=%s "
                "AND (%s::text IS NULL OR concat_ws(' ',k.name,k.description,k.id) ILIKE '%%'||%s::text||'%%') "
                "AND (%s::boolean IS NULL OR k.enabled=%s::boolean) "
                "AND (%s::text IS NULL OR k.indexing_technique=%s::text)"
            ),
            params=(
                ENGINE_UPGRADE_NOTICE,
                tenant_id(),
                query.keyword,
                query.keyword,
                query.enabled,
                query.enabled,
                indexing_technique,
                indexing_technique,
            ),
            order=sql.SQL(" ORDER BY k.updated_at DESC,k.id"),
        )


@router.post("", status_code=201)
async def create_knowledge_base(payload: KnowledgeBaseInput, db: ControlDB) -> KnowledgeBaseView:
    knowledge_base_id = str(uuid4())
    try:
        async with db.pool.connection() as conn, conn.transaction():
            if (
                "retrieval_config" not in payload.model_fields_set
                and payload.indexing_technique == "high_quality"
            ):
                rerank_id = await default_rerank_model_id(conn)
                if rerank_id:
                    payload.retrieval_config = payload.retrieval_config.model_copy(
                        update={
                            "search_method": "hybrid",
                            "reranking_mode": "reranking_model",
                            "reranking_enable": True,
                            "reranking_model_id": rerank_id,
                        }
                    )
            await normalize_models(conn, payload)
            row = await fetch_one(
                conn,
                "INSERT INTO knowledge_bases(tenant_id,id,name,description,enabled,chunking_config,retrieval_config,"
                "indexing_technique,keyword_number,embedding_model_id,analysis_model_id,vision_model_id) "
                "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *",
                (
                    tenant_id(),
                    knowledge_base_id,
                    payload.name,
                    payload.description,
                    payload.enabled,
                    Jsonb(payload.chunking_config.model_dump()),
                    Jsonb(payload.retrieval_config.model_dump()),
                    payload.indexing_technique,
                    payload.keyword_number,
                    payload.embedding_model_id,
                    payload.analysis_model_id,
                    payload.vision_model_id,
                ),
            )
    except UniqueViolation:
        raise ControlError(409, "knowledge_base_exists", "同名知识库已存在。") from None
    assert row is not None
    return KnowledgeBaseView.model_validate(row)


@router.get("/{knowledge_base_id}")
async def get_knowledge_base(knowledge_base_id: str, db: ControlDB) -> KnowledgeBaseView:
    async with db.pool.connection() as conn:
        row = await fetch_one(
            conn,
            "SELECT k.*,COALESCE(s.document_count,0)::int AS document_count,"
            "COALESCE(s.indexed_document_count,0)::int AS indexed_document_count,"
            "COALESCE(s.needs_republish_count,0)::int AS needs_republish_count "
            "FROM knowledge_bases k "
            "LEFT JOIN LATERAL ("
            "SELECT count(*) FILTER (WHERE d.status<>'deleted') AS document_count,"
            "count(*) FILTER (WHERE d.status='ready' AND d.active_index_job_id IS NOT NULL) AS indexed_document_count,"
            "count(*) FILTER (WHERE d.status<>'deleted' AND d.active_index_job_id IS NULL "
            "AND d.last_error=%s) AS needs_republish_count "
            "FROM knowledge_documents d "
            "WHERE d.tenant_id=k.tenant_id AND d.knowledge_base_id=k.id"
            ") s ON true "
            "WHERE k.tenant_id=%s AND k.id=%s",
            (ENGINE_UPGRADE_NOTICE, tenant_id(), knowledge_base_id),
        )
    if row is None:
        raise unknown_knowledge_base()
    return KnowledgeBaseView.model_validate(row)


@router.put("/{knowledge_base_id}")
async def update_knowledge_base(
    knowledge_base_id: str, payload: KnowledgeBaseInput, db: ControlDB
) -> KnowledgeBaseView:
    try:
        async with db.pool.connection() as conn, conn.transaction():
            old = await fetch_one(
                conn,
                "SELECT * FROM knowledge_bases WHERE tenant_id=%s AND id=%s FOR UPDATE",
                (tenant_id(), knowledge_base_id),
            )
            if not old:
                raise unknown_knowledge_base()
            fields = payload.model_fields_set
            merged = {
                key: old[key]
                for key in (
                    "chunking_config",
                    "retrieval_config",
                    "indexing_technique",
                    "keyword_number",
                    "embedding_model_id",
                    "analysis_model_id",
                    "vision_model_id",
                )
            }
            merged.update(payload.model_dump(include=fields))
            try:
                effective = KnowledgeBaseInput.model_validate({**payload.model_dump(), **merged})
            except ValueError:
                raise ControlError(
                    422,
                    "knowledge_index_mode_invalid",
                    "父子分段不能使用经济索引，请同时调整分段或索引方式。",
                ) from None
            if fields & {
                "embedding_model_id",
                "retrieval_config",
                "analysis_model_id",
                "vision_model_id",
            }:
                await normalize_models(
                    conn, effective, validate_analysis="analysis_model_id" in fields
                )
            row = await fetch_one(
                conn,
                "UPDATE knowledge_bases SET name=%s,description=%s,enabled=%s,"
                "chunking_config=%s,retrieval_config=%s,indexing_technique=%s,keyword_number=%s,"
                "embedding_model_id=%s,analysis_model_id=%s,vision_model_id=%s,updated_at=now() "
                "WHERE tenant_id=%s AND id=%s RETURNING *",
                (
                    payload.name,
                    payload.description,
                    payload.enabled,
                    Jsonb(effective.chunking_config.model_dump()),
                    Jsonb(effective.retrieval_config.model_dump()),
                    effective.indexing_technique,
                    effective.keyword_number,
                    effective.embedding_model_id,
                    effective.analysis_model_id,
                    effective.vision_model_id,
                    tenant_id(),
                    knowledge_base_id,
                ),
            )
    except UniqueViolation:
        raise ControlError(409, "knowledge_base_exists", "同名知识库已存在。") from None
    if row is None:
        raise unknown_knowledge_base()
    return KnowledgeBaseView.model_validate(row)


async def normalize_models(
    conn: Conn, payload: KnowledgeBaseInput, *, validate_analysis: bool = True
) -> None:
    settings = get_settings()
    from eap_api.knowledge_engine import chat_provider

    if validate_analysis and payload.analysis_model_id is not None:
        await chat_provider(conn, settings, payload.analysis_model_id)
    await chat_provider(conn, settings, payload.vision_model_id, require_vision=True)
    if payload.embedding_model_id:
        model_id = await find_model(conn, payload.embedding_model_id)
        if not model_id:
            raise ControlError(
                422, "embedding_model_unavailable", "指定的 Embedding 模型不在模型库中。"
            )
        await embedding_settings(conn, settings, model_id)
        payload.embedding_model_id = model_id
    payload.retrieval_config = await normalize_retrieval_model(
        conn, settings, payload.retrieval_config
    )


async def _require_knowledge_base(conn: Conn, knowledge_base_id: str) -> dict[str, object]:
    row = await fetch_one(
        conn,
        "SELECT * FROM knowledge_bases WHERE tenant_id=%s AND id=%s",
        (tenant_id(), knowledge_base_id),
    )
    if row is None:
        raise unknown_knowledge_base()
    return row


class ChunkPreviewInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    document_id: str | None = Field(default=None, min_length=1, max_length=128)
    text: str | None = Field(default=None, min_length=1, max_length=MAX_EXTRACTED_CHARS)
    chunking_config: ChunkingConfig | None = None
    limit: int = Field(default=20, ge=1, le=100)
    indexing_technique: IndexingTechnique | None = None
    keyword_number: int | None = Field(default=None, ge=1, le=30)
    media_type: Literal["text/plain", "text/markdown"] = "text/plain"

    @model_validator(mode="after")
    def one_source(self) -> "ChunkPreviewInput":
        if (self.document_id is None) == (self.text is None):
            raise ValueError("请指定 document_id 或 text，且只能指定一种")
        return self


class ChildChunkView(BaseModel):
    ordinal: int
    start_char: int
    end_char: int
    char_count: int
    content: str


class ChunkView(BaseModel):
    ordinal: int
    start_char: int
    end_char: int
    char_count: int
    content: str
    content_sha256: str | None = None
    child_chunks: list[ChildChunkView] = Field(default_factory=lambda: list[ChildChunkView]())
    keywords: list[str] = Field(default_factory=lambda: list[str]())
    pages: list[int] = Field(default_factory=lambda: list[int]())
    asset_urls: list[str] = Field(default_factory=lambda: list[str]())
    kind: str = "text"


def chunk_view(chunk: Chunk) -> ChunkView:
    return ChunkView(
        ordinal=chunk.ordinal,
        start_char=chunk.start,
        end_char=chunk.end,
        char_count=len(chunk.text),
        content=chunk.text,
        keywords=list(chunk.keywords),
        child_chunks=[
            ChildChunkView(
                ordinal=c.ordinal,
                start_char=c.start,
                end_char=c.end,
                char_count=len(c.text),
                content=c.text,
            )
            for c in chunk.child_chunks
        ],
    )


class ChunkPage(BaseModel):
    items: list[ChunkView]
    total: int
    total_chunks: int
    job_id: str | None = None
    document_version: int | None = None
    chunking_config: ChunkingConfig | None = None
    offset_basis: Literal["extracted_text", "preprocessed_text", "published_chunks"] = (
        "preprocessed_text"
    )
    indexing_technique: IndexingTechnique = "high_quality"
    keyword_number: int = 10
    chunker: str | None = None


async def build_preview(
    text: str,
    config: ChunkingConfig,
    technique: IndexingTechnique,
    number: int,
    limit: int,
    media_type: str,
    version: int | None = None,
) -> ChunkPage:
    if technique == "economical" and config.mode == "parent_child":
        raise ControlError(422, "knowledge_index_mode_invalid", "父子分段仅支持高质量索引。")
    if "\x00" in text:
        raise ControlError(422, "document_encoding_invalid", "文档包含不支持的二进制内容。")
    chunks = await asyncio.to_thread(chunk_text, text, config, number, media_type=media_type)
    return ChunkPage(
        items=[chunk_view(c) for c in chunks[:limit]],
        total=len(chunks),
        total_chunks=len(chunks),
        document_version=version,
        chunking_config=config,
        indexing_technique=technique,
        keyword_number=number,
        chunker=chunker_fingerprint(config),
    )


class TextPreviewInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=MAX_EXTRACTED_CHARS)
    media_type: Literal["text/plain", "text/markdown"] = "text/plain"
    chunking_config: ChunkingConfig = Field(default_factory=ChunkingConfig)
    indexing_technique: IndexingTechnique = "high_quality"
    keyword_number: int = Field(default=10, ge=1, le=30)
    limit: int = Field(default=20, ge=1, le=100)


@router.post("/chunk-preview")
async def preview_text(payload: TextPreviewInput) -> ChunkPage:
    return await build_preview(
        payload.text,
        payload.chunking_config,
        payload.indexing_technique,
        payload.keyword_number,
        payload.limit,
        payload.media_type,
    )


@router.post("/chunk-preview/file")
async def preview_file(
    file: UploadFile,
    chunking_config: Annotated[str, Form(max_length=10000)] = "{}",
    indexing_technique: Annotated[IndexingTechnique, Form()] = "high_quality",
    keyword_number: Annotated[int, Form(ge=1, le=30)] = 10,
    limit: Annotated[int, Form(ge=1, le=100)] = 20,
) -> ChunkPage:
    filename, media_type, data = await read_document_upload(file)
    try:
        config = ChunkingConfig.model_validate_json(chunking_config)
    except ValidationError:
        raise ControlError(
            422, "knowledge_chunking_config_invalid", "分段配置格式或参数无效。"
        ) from None
    parsed = await asyncio.to_thread(parse_document, filename, media_type, data)
    return await build_preview(
        parsed.text, config, indexing_technique, keyword_number, limit, parsed.media_type
    )


@router.post("/{knowledge_base_id}/chunk-preview")
async def preview_chunks(
    knowledge_base_id: str, payload: ChunkPreviewInput, db: ControlDB
) -> ChunkPage:
    key: str | None = None
    async with db.pool.connection() as conn:
        base = await _require_knowledge_base(conn, knowledge_base_id)
        config = payload.chunking_config or ChunkingConfig.model_validate(base["chunking_config"])
        technique = payload.indexing_technique or str(base["indexing_technique"])
        number = payload.keyword_number or int(str(base["keyword_number"]))
        if technique == "economical" and config.mode == "parent_child":
            raise ControlError(422, "knowledge_index_mode_invalid", "父子分段仅支持高质量索引。")
        text = payload.text
        media_type = payload.media_type
        version = None
        if payload.document_id:
            row = await fetch_one(
                conn,
                "SELECT v.extracted_storage_key,v.media_type,d.current_version FROM knowledge_documents d "
                "JOIN knowledge_document_versions v ON v.tenant_id=d.tenant_id AND v.document_id=d.id "
                "AND v.version=d.current_version WHERE d.tenant_id=%s AND d.knowledge_base_id=%s "
                "AND d.id=%s AND d.status='ready' AND v.status='ready'",
                (tenant_id(), knowledge_base_id, payload.document_id),
            )
            if not row or not row["extracted_storage_key"]:
                raise ControlError(404, "knowledge_document_not_found", "已解析文档不存在。")
            key, version = row["extracted_storage_key"], row["current_version"]
            media_type = row["media_type"]
    if text is None:
        assert key is not None
        text = await KnowledgeStorage().read_text(key)
    return await build_preview(
        text, config, cast(IndexingTechnique, technique), number, payload.limit, media_type, version
    )


@router.get("/{knowledge_base_id}/documents/{document_id}/chunks")
async def list_document_chunks(
    knowledge_base_id: str,
    document_id: str,
    db: ControlDB,
    keyword: Annotated[str | None, Query(max_length=200, pattern=r"^[^\x00]*$")] = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> ChunkPage:
    async with db.pool.connection() as conn, conn.transaction():
        # Keep one published job selected throughout count+page; never show partial jobs.
        document = await fetch_one(
            conn,
            "SELECT active_index_job_id,COALESCE(published_version,current_version) AS current_version "
            "FROM knowledge_documents "
            "WHERE tenant_id=%s AND knowledge_base_id=%s AND id=%s AND status<>'deleted' FOR SHARE",
            (tenant_id(), knowledge_base_id, document_id),
        )
        if not document:
            raise ControlError(404, "knowledge_document_not_found", "文档不存在。")
        job_id = document["active_index_job_id"]
        job = await fetch_one(
            conn,
            "SELECT chunker,chunking_config,indexing_technique,keyword_number,engine FROM knowledge_index_jobs "
            "WHERE tenant_id=%s AND id=%s AND status='succeeded'",
            (tenant_id(), job_id),
        )
        params = (tenant_id(), job_id, keyword or "")
        condition = "tenant_id=%s AND job_id=%s AND strpos(lower(content),lower(%s))>0"
        count = await fetch_one(
            conn, "SELECT count(*) AS total FROM knowledge_chunks WHERE " + condition, params
        )
        rows = await fetch_all(
            conn,
            "SELECT ordinal,start_char,end_char,length(content) AS char_count,"
            "content,content_sha256,keywords,source_metadata FROM knowledge_chunks WHERE "
            + condition
            + " ORDER BY ordinal OFFSET %s LIMIT %s",
            (*params, offset, limit),
        )
        children = await fetch_all(
            conn,
            "SELECT parent_ordinal,ordinal,start_char,end_char,length(content) AS char_count,content "
            "FROM knowledge_child_chunks WHERE tenant_id=%s AND job_id=%s AND parent_ordinal=ANY(%s) "
            "ORDER BY parent_ordinal,ordinal",
            (tenant_id(), job_id, [row["ordinal"] for row in rows]),
        )
        for row in rows:
            row["child_chunks"] = [
                child for child in children if child["parent_ordinal"] == row["ordinal"]
            ]
            metadata: dict[str, Any] = row.get("source_metadata") or {}
            row["pages"] = metadata.get("pages", [])
            row["kind"] = metadata.get("kind", "text")
            asset_path = (
                f"{ADMIN_PATH}/knowledge-bases/{knowledge_base_id}/documents/{document_id}"
                f"/versions/{document['current_version']}/assets/"
            )
            row["asset_urls"] = [
                asset_path + asset + "?published=true" for asset in metadata.get("asset_ids", [])
            ]
    total = count["total"] if count else 0
    return ChunkPage(
        items=[ChunkView.model_validate(row) for row in rows],
        total=total,
        total_chunks=total,
        job_id=job_id,
        document_version=document["current_version"],
        chunking_config=ChunkingConfig.model_validate(job["chunking_config"])
        if job and job["chunking_config"]
        else None,
        offset_basis="published_chunks"
        if job and job["engine"] == "postgres"
        else "preprocessed_text"
        if job and job["chunking_config"]
        else "extracted_text",
        indexing_technique=job["indexing_technique"] if job else "high_quality",
        keyword_number=job["keyword_number"] if job else 10,
        chunker=job["chunker"] if job else None,
    )


@router.get("/{knowledge_base_id}/documents")
async def list_documents(knowledge_base_id: str, db: ControlDB) -> list[KnowledgeDocumentView]:
    async with db.pool.connection() as conn:
        await _require_knowledge_base(conn, knowledge_base_id)
        rows = await fetch_all(
            conn,
            "SELECT d.*,v.extracted_storage_key,v.extracted_char_count,v.page_count,"
            "j.id AS index_job_id,j.status AS index_status,j.completed_chunks AS index_completed_chunks,"
            "j.chunk_count AS index_chunk_count,j.error_message AS index_error,"
            "q.status AS draft_status,q.revision AS draft_revision,"
            "COALESCE(d.status<>'deleted' AND d.active_index_job_id IS NULL "
            "AND d.last_error=%s,false) AS needs_republish "
            "FROM knowledge_documents d JOIN knowledge_document_versions v "
            "ON v.tenant_id=d.tenant_id AND v.document_id=d.id AND v.version=d.current_version "
            "LEFT JOIN knowledge_document_drafts q ON q.tenant_id=d.tenant_id "
            "AND q.document_id=d.id AND q.document_version=d.current_version "
            "LEFT JOIN LATERAL (SELECT * FROM knowledge_index_jobs j WHERE j.tenant_id=d.tenant_id "
            "AND j.document_id=d.id ORDER BY j.created_at DESC,j.id DESC LIMIT 1) j ON true "
            "WHERE d.tenant_id=%s AND d.knowledge_base_id=%s ORDER BY d.created_at DESC,d.id",
            (ENGINE_UPGRADE_NOTICE, tenant_id(), knowledge_base_id),
        )
    return [KnowledgeDocumentView.model_validate(row) for row in rows]


@router.get("/{knowledge_base_id}/documents/{document_id}")
async def get_document(
    knowledge_base_id: str, document_id: str, db: ControlDB
) -> KnowledgeDocumentView:
    async with db.pool.connection() as conn:
        row = await fetch_one(
            conn,
            "SELECT d.*,v.extracted_storage_key,v.extracted_char_count,v.page_count,"
            "q.status AS draft_status,q.revision AS draft_revision,"
            "j.id AS index_job_id,j.status AS index_status,j.completed_chunks AS index_completed_chunks,"
            "j.chunk_count AS index_chunk_count,j.error_message AS index_error,"
            "COALESCE(d.status<>'deleted' AND d.active_index_job_id IS NULL "
            "AND d.last_error=%s,false) AS needs_republish "
            "FROM knowledge_documents d JOIN knowledge_document_versions v "
            "ON v.tenant_id=d.tenant_id AND v.document_id=d.id AND v.version=d.current_version "
            "LEFT JOIN knowledge_document_drafts q ON q.tenant_id=d.tenant_id "
            "AND q.document_id=d.id AND q.document_version=d.current_version "
            "LEFT JOIN LATERAL (SELECT * FROM knowledge_index_jobs j WHERE j.tenant_id=d.tenant_id "
            "AND j.document_id=d.id ORDER BY j.created_at DESC,j.id DESC LIMIT 1) j ON true "
            "WHERE d.tenant_id=%s AND d.knowledge_base_id=%s AND d.id=%s",
            (ENGINE_UPGRADE_NOTICE, tenant_id(), knowledge_base_id, document_id),
        )
    if row is None:
        raise ControlError(404, "knowledge_document_not_found", "文档不存在。")
    return KnowledgeDocumentView.model_validate(row)


@router.post("/{knowledge_base_id}/documents", status_code=201)
async def upload_document(
    knowledge_base_id: str,
    db: ControlDB,
    file: UploadFile,
    title: Annotated[KnowledgeName, Form()],
) -> KnowledgeDocumentView:
    return await ingest_document(knowledge_base_id, db, file, title)


@router.post("/{knowledge_base_id}/documents/{document_id}/versions", status_code=201)
async def replace_document(
    knowledge_base_id: str,
    document_id: str,
    db: ControlDB,
    file: UploadFile,
    title: Annotated[KnowledgeName, Form()],
    expected_version: Annotated[int, Form(gt=0)],
) -> KnowledgeDocumentView:
    return await ingest_document(knowledge_base_id, db, file, title, document_id, expected_version)


async def invalidate_indexes(conn: Conn, document_id: str) -> None:
    # Call under the document row lock, matching IndexWorker.check_current lock order.
    await conn.execute(
        "UPDATE knowledge_documents SET active_index_job_id=NULL WHERE tenant_id=%s AND id=%s",
        (tenant_id(), document_id),
    )
    await conn.execute(
        "UPDATE knowledge_index_jobs SET status='cancelled',error_code='index_superseded',"
        "error_message='文档已更新或删除，任务停止。',finished_at=now() "
        "WHERE tenant_id=%s AND document_id=%s AND status IN ('queued','running')",
        (tenant_id(), document_id),
    )
    await conn.execute(
        "DELETE FROM knowledge_chunks WHERE tenant_id=%s AND document_id=%s",
        (tenant_id(), document_id),
    )


@router.delete("/{knowledge_base_id}/documents/{document_id}", status_code=204)
async def delete_document(knowledge_base_id: str, document_id: str, db: ControlDB) -> Response:
    async with db.pool.connection() as conn, conn.transaction():
        document = await fetch_one(
            conn,
            "SELECT * FROM knowledge_documents WHERE tenant_id=%s AND knowledge_base_id=%s "
            "AND id=%s FOR UPDATE",
            (tenant_id(), knowledge_base_id, document_id),
        )
        if document is None:
            raise ControlError(404, "knowledge_document_not_found", "文档不存在。")
        if document["status"] == "deleted":
            return Response(status_code=204)
        if document["status"] == "processing":
            raise ControlError(409, "document_processing", "文档正在解析，请稍后重试。")
        if await fetch_one(
            conn,
            "SELECT 1 FROM knowledge_processing_jobs WHERE tenant_id=%s AND document_id=%s "
            "AND status IN ('queued','running')",
            (tenant_id(), document_id),
        ):
            raise ControlError(409, "document_processing", "文档正在处理，请稍后重试。")
        await invalidate_indexes(conn, document_id)
        await conn.execute(
            "UPDATE knowledge_documents SET status='deleted',deleted_at=now(),updated_at=now(),"
            "cleanup_pending=true WHERE tenant_id=%s AND id=%s",
            (tenant_id(), document_id),
        )
        await conn.execute(
            "UPDATE knowledge_document_versions SET status='deleted' WHERE tenant_id=%s AND document_id=%s",
            (tenant_id(), document_id),
        )
        await conn.execute(
            "UPDATE knowledge_document_drafts SET status='deleted' WHERE tenant_id=%s AND document_id=%s",
            (tenant_id(), document_id),
        )
    return Response(status_code=204)


async def read_document_upload(file: UploadFile) -> tuple[str, str, bytes]:
    filename = (file.filename or "").strip()
    if not filename or len(filename) > 255:
        raise ControlError(422, "document_filename_invalid", "文档文件名须为 1 至 255 个字符。")
    extension = Path(filename).suffix.casefold()
    expected_type = EXTENSION_TYPES.get(extension)
    content_type = (file.content_type or "").split(";", 1)[0].strip().lower()
    if expected_type is None:
        raise ControlError(
            422,
            "unsupported_document_type",
            "仅支持 PDF、DOCX、XLSX、PPTX、TXT 和 Markdown 文档。",
        )
    media_type = expected_type if content_type in {"", "application/octet-stream"} else content_type
    if media_type != expected_type:
        raise ControlError(422, "document_extension_mismatch", "文件扩展名与文档类型不匹配。")
    try:
        data = await file.read(MAX_DOCUMENT_BYTES + 1)
    finally:
        await file.close()
    if not data:
        raise ControlError(422, "document_empty", "文档不能为空。")
    if len(data) > MAX_DOCUMENT_BYTES:
        raise ControlError(413, "document_upload_too_large", "单个知识库文档不得超过 20 MiB。")
    return filename, media_type, data


async def ingest_document(
    knowledge_base_id: str,
    db: ChatStore,
    file: UploadFile,
    title: str,
    replacing_id: str | None = None,
    expected_version: int | None = None,
) -> KnowledgeDocumentView:
    filename, media_type, data = await read_document_upload(file)
    digest = hashlib.sha256(data).hexdigest()
    document_id = replacing_id or str(uuid4())
    version = 1
    storage = KnowledgeStorage()
    inserted = False
    try:
        async with db.pool.connection() as conn, conn.transaction():
            base = await _require_knowledge_base(conn, knowledge_base_id)
            if not base["enabled"]:
                raise ControlError(409, "knowledge_base_disabled", "知识库已停用。")
            if replacing_id:
                prior = await fetch_one(
                    conn,
                    "SELECT * FROM knowledge_documents WHERE tenant_id=%s AND knowledge_base_id=%s "
                    "AND id=%s AND status<>'deleted' FOR UPDATE",
                    (tenant_id(), knowledge_base_id, document_id),
                )
                if prior is None:
                    raise ControlError(404, "knowledge_document_not_found", "文档不存在。")
                if prior["current_version"] != expected_version or prior["status"] == "processing":
                    raise ControlError(
                        409, "document_version_conflict", "文档已变化或正在解析，请刷新后重试。"
                    )
                version = prior["current_version"] + 1
                await invalidate_indexes(conn, document_id)
            source_key = document_storage_key(tenant_id(), knowledge_base_id, document_id, version)
            extracted_key = extracted_storage_key(
                tenant_id(), knowledge_base_id, document_id, version
            )
            if replacing_id:
                await conn.execute(
                    "UPDATE knowledge_documents SET title=%s,original_filename=%s,media_type=%s,"
                    "size_bytes=%s,storage_key=%s,sha256=%s,status='processing',current_version=%s,"
                    "last_error=NULL,updated_at=now() WHERE tenant_id=%s AND id=%s",
                    (
                        title.strip(),
                        filename,
                        media_type,
                        len(data),
                        source_key,
                        digest,
                        version,
                        tenant_id(),
                        document_id,
                    ),
                )
            else:
                await conn.execute(
                    "INSERT INTO knowledge_documents(tenant_id,id,knowledge_base_id,title,original_filename,"
                    "media_type,size_bytes,storage_key,sha256,status,current_version) "
                    "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,'processing',1)",
                    (
                        tenant_id(),
                        document_id,
                        knowledge_base_id,
                        title.strip(),
                        filename,
                        media_type,
                        len(data),
                        source_key,
                        digest,
                    ),
                )
            await conn.execute(
                "INSERT INTO knowledge_document_versions(tenant_id,document_id,version,media_type,"
                "size_bytes,storage_key,sha256,status) VALUES(%s,%s,%s,%s,%s,%s,%s,'processing')",
                (tenant_id(), document_id, version, media_type, len(data), source_key, digest),
            )
        inserted = True
        await storage.write(source_key, data)
        parsed = await asyncio.to_thread(parse_document, filename, media_type, data)
        await storage.write(extracted_key, parsed.text.encode("utf-8"))
        async with db.pool.connection() as conn, conn.transaction():
            await conn.execute(
                "UPDATE knowledge_document_versions SET status='ready',extracted_storage_key=%s,"
                "extracted_char_count=%s,page_count=%s WHERE tenant_id=%s AND document_id=%s AND version=%s",
                (
                    extracted_key,
                    len(parsed.text),
                    parsed.page_count,
                    tenant_id(),
                    document_id,
                    version,
                ),
            )
            row = await fetch_one(
                conn,
                "UPDATE knowledge_documents SET status='ready',updated_at=now() "
                "WHERE tenant_id=%s AND id=%s RETURNING *",
                (tenant_id(), document_id),
            )
            assert row is not None
            version_row = await fetch_one(
                conn,
                "SELECT extracted_storage_key,extracted_char_count,page_count "
                "FROM knowledge_document_versions WHERE tenant_id=%s AND document_id=%s AND version=%s",
                (tenant_id(), document_id, version),
            )
            assert version_row is not None
            settings = get_settings()
            current_base = await _require_knowledge_base(conn, knowledge_base_id)
            if (
                current_base["indexing_technique"] == "economical"
                or current_base["embedding_model_id"]
                or settings.embedding_api_key.get_secret_value()
            ):
                await enqueue_index(conn, settings, tenant_id(), document_id)
            return KnowledgeDocumentView.model_validate({**row, **version_row})
    except ControlError as error:
        if inserted:
            async with db.pool.connection() as conn, conn.transaction():
                await conn.execute(
                    "UPDATE knowledge_documents SET status='failed',last_error=%s,updated_at=now() "
                    "WHERE tenant_id=%s AND id=%s",
                    (error.message, tenant_id(), document_id),
                )
                await conn.execute(
                    "UPDATE knowledge_document_versions SET status='failed',error_message=%s "
                    "WHERE tenant_id=%s AND document_id=%s AND version=%s",
                    (error.message, tenant_id(), document_id, version),
                )
        raise


__all__ = [
    "SUPPORTED_DOCUMENT_TYPES",
    "DocumentMetadata",
    "DocumentStatus",
    "KnowledgeBaseInput",
    "KnowledgeBaseView",
    "KnowledgeDocumentView",
    "document_storage_key",
    "extracted_storage_key",
    "router",
    "validate_document_type",
]
