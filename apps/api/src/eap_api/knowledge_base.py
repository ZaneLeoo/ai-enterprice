"""Knowledge-base administration and controlled document ingestion."""

import asyncio
import hashlib
import re
from datetime import datetime
from pathlib import Path
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, Form, UploadFile
from psycopg.errors import UniqueViolation
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.config import get_settings
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.knowledge_index import enqueue_index
from eap_api.knowledge_parser import (
    EXTENSION_TYPES,
    MAX_DOCUMENT_BYTES,
    SUPPORTED_DOCUMENT_TYPES,
    parse_document,
    validate_document_type,
)
from eap_api.knowledge_storage import KnowledgeStorage
from eap_api.store import ChatStore

KnowledgeName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
]
KnowledgeDescription = Annotated[str, StringConstraints(max_length=1000)]
DocumentStatus = Literal["uploaded", "processing", "ready", "failed", "deleted"]
DocumentAccessLevel = Literal["tenant", "restricted"]
SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$")


class KnowledgeBaseInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: KnowledgeName
    description: KnowledgeDescription = ""
    enabled: bool = True


class KnowledgeBaseView(KnowledgeBaseInput):
    id: str
    tenant_id: str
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
    access_level: DocumentAccessLevel = "restricted"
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
            "WHERE status='processing'",
            (message,),
        )
        await conn.execute(
            "UPDATE knowledge_documents SET status='failed',last_error=%s,updated_at=now() "
            "WHERE status='processing'",
            (message,),
        )


@router.get("")
async def list_knowledge_bases(db: ControlDB) -> list[KnowledgeBaseView]:
    async with db.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT * FROM knowledge_bases WHERE tenant_id=%s ORDER BY updated_at DESC,id",
            (tenant_id(),),
        )
    return [KnowledgeBaseView.model_validate(row) for row in rows]


@router.post("", status_code=201)
async def create_knowledge_base(payload: KnowledgeBaseInput, db: ControlDB) -> KnowledgeBaseView:
    knowledge_base_id = str(uuid4())
    try:
        async with db.pool.connection() as conn:
            row = await fetch_one(
                conn,
                "INSERT INTO knowledge_bases(tenant_id,id,name,description,enabled) "
                "VALUES(%s,%s,%s,%s,%s) RETURNING *",
                (
                    tenant_id(),
                    knowledge_base_id,
                    payload.name,
                    payload.description,
                    payload.enabled,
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
            "SELECT * FROM knowledge_bases WHERE tenant_id=%s AND id=%s",
            (tenant_id(), knowledge_base_id),
        )
    if row is None:
        raise unknown_knowledge_base()
    return KnowledgeBaseView.model_validate(row)


@router.put("/{knowledge_base_id}")
async def update_knowledge_base(
    knowledge_base_id: str, payload: KnowledgeBaseInput, db: ControlDB
) -> KnowledgeBaseView:
    try:
        async with db.pool.connection() as conn:
            row = await fetch_one(
                conn,
                "UPDATE knowledge_bases SET name=%s,description=%s,enabled=%s,updated_at=now() "
                "WHERE tenant_id=%s AND id=%s RETURNING *",
                (
                    payload.name,
                    payload.description,
                    payload.enabled,
                    tenant_id(),
                    knowledge_base_id,
                ),
            )
    except UniqueViolation:
        raise ControlError(409, "knowledge_base_exists", "同名知识库已存在。") from None
    if row is None:
        raise unknown_knowledge_base()
    return KnowledgeBaseView.model_validate(row)


async def _require_knowledge_base(conn: Conn, knowledge_base_id: str) -> dict[str, object]:
    row = await fetch_one(
        conn,
        "SELECT * FROM knowledge_bases WHERE tenant_id=%s AND id=%s",
        (tenant_id(), knowledge_base_id),
    )
    if row is None:
        raise unknown_knowledge_base()
    return row


@router.get("/{knowledge_base_id}/documents")
async def list_documents(knowledge_base_id: str, db: ControlDB) -> list[KnowledgeDocumentView]:
    async with db.pool.connection() as conn:
        await _require_knowledge_base(conn, knowledge_base_id)
        rows = await fetch_all(
            conn,
            "SELECT d.*,v.extracted_storage_key,v.extracted_char_count,v.page_count,"
            "j.id AS index_job_id,j.status AS index_status,j.completed_chunks AS index_completed_chunks,"
            "j.chunk_count AS index_chunk_count,j.error_message AS index_error "
            "FROM knowledge_documents d JOIN knowledge_document_versions v "
            "ON v.tenant_id=d.tenant_id AND v.document_id=d.id AND v.version=d.current_version "
            "LEFT JOIN LATERAL (SELECT * FROM knowledge_index_jobs j WHERE j.tenant_id=d.tenant_id "
            "AND j.document_id=d.id ORDER BY j.created_at DESC,j.id DESC LIMIT 1) j ON true "
            "WHERE d.tenant_id=%s AND d.knowledge_base_id=%s ORDER BY d.created_at DESC,d.id",
            (tenant_id(), knowledge_base_id),
        )
    return [KnowledgeDocumentView.model_validate(row) for row in rows]


@router.get("/{knowledge_base_id}/documents/{document_id}")
async def get_document(
    knowledge_base_id: str, document_id: str, db: ControlDB
) -> KnowledgeDocumentView:
    async with db.pool.connection() as conn:
        row = await fetch_one(
            conn,
            "SELECT d.*,v.extracted_storage_key,v.extracted_char_count,v.page_count "
            "FROM knowledge_documents d JOIN knowledge_document_versions v "
            "ON v.tenant_id=d.tenant_id AND v.document_id=d.id AND v.version=d.current_version "
            "WHERE d.tenant_id=%s AND d.knowledge_base_id=%s AND d.id=%s",
            (tenant_id(), knowledge_base_id, document_id),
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
    access_level: Annotated[DocumentAccessLevel, Form()] = "restricted",
) -> KnowledgeDocumentView:
    filename = (file.filename or "").strip()
    if not filename or len(filename) > 255:
        raise ControlError(422, "document_filename_invalid", "文档文件名须为 1 至 255 个字符。")
    extension = Path(filename).suffix.casefold()
    expected_type = EXTENSION_TYPES.get(extension)
    content_type = (file.content_type or "").split(";", 1)[0].strip().lower()
    if expected_type is None:
        raise ControlError(
            422, "unsupported_document_type", "仅支持 PDF、DOCX、TXT 和 Markdown 文档。"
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
    digest = hashlib.sha256(data).hexdigest()
    document_id = str(uuid4())
    version = 1
    source_key = document_storage_key(tenant_id(), knowledge_base_id, document_id, version)
    extracted_key = extracted_storage_key(tenant_id(), knowledge_base_id, document_id, version)
    storage = KnowledgeStorage()
    inserted = False
    try:
        async with db.pool.connection() as conn, conn.transaction():
            base = await _require_knowledge_base(conn, knowledge_base_id)
            if not base["enabled"]:
                raise ControlError(409, "knowledge_base_disabled", "知识库已停用。")
            await conn.execute(
                "INSERT INTO knowledge_documents(tenant_id,id,knowledge_base_id,title,original_filename,"
                "media_type,size_bytes,storage_key,sha256,status,access_level,current_version) "
                "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,'processing',%s,1)",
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
                    access_level,
                ),
            )
            await conn.execute(
                "INSERT INTO knowledge_document_versions(tenant_id,document_id,version,media_type,"
                "size_bytes,storage_key,sha256,status) VALUES(%s,%s,1,%s,%s,%s,%s,'processing')",
                (tenant_id(), document_id, media_type, len(data), source_key, digest),
            )
        inserted = True
        await storage.write(source_key, data)
        parsed = await asyncio.to_thread(parse_document, filename, media_type, data)
        await storage.write(extracted_key, parsed.text.encode("utf-8"))
        async with db.pool.connection() as conn, conn.transaction():
            await conn.execute(
                "UPDATE knowledge_document_versions SET status='ready',extracted_storage_key=%s,"
                "extracted_char_count=%s,page_count=%s WHERE tenant_id=%s AND document_id=%s AND version=1",
                (extracted_key, len(parsed.text), parsed.page_count, tenant_id(), document_id),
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
                "FROM knowledge_document_versions WHERE tenant_id=%s AND document_id=%s AND version=1",
                (tenant_id(), document_id),
            )
            assert version_row is not None
            settings = get_settings()
            if settings.embedding_api_key.get_secret_value():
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
                    "WHERE tenant_id=%s AND document_id=%s AND version=1",
                    (error.message, tenant_id(), document_id),
                )
        raise


__all__ = [
    "SUPPORTED_DOCUMENT_TYPES",
    "DocumentAccessLevel",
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
