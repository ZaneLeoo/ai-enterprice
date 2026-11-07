"""Knowledge-base metadata contracts and the administrator metadata API."""

import re
from datetime import datetime
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends
from psycopg.errors import UniqueViolation
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.config import get_settings
from eap_api.control_db import ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError

KnowledgeName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
]
KnowledgeDescription = Annotated[str, StringConstraints(max_length=1000)]
DocumentStatus = Literal["uploaded", "processing", "ready", "failed", "deleted"]
DocumentAccessLevel = Literal["tenant", "restricted"]
SUPPORTED_DOCUMENT_TYPES = frozenset(
    {
        "application/pdf",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "text/plain",
        "text/markdown",
    }
)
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


def validate_document_type(media_type: str) -> str:
    if media_type not in SUPPORTED_DOCUMENT_TYPES:
        raise ControlError(
            422, "unsupported_document_type", "仅支持 PDF、DOCX、TXT 和 Markdown 文档。"
        )
    return media_type


def document_storage_key(
    tenant_id: str, knowledge_base_id: str, document_id: str, version: int
) -> str:
    for value in (tenant_id, knowledge_base_id, document_id):
        if not SAFE_ID.fullmatch(value):
            raise ControlError(422, "invalid_storage_scope", "文档存储范围标识无效。")
    if version < 1:
        raise ControlError(422, "invalid_document_version", "文档版本必须为正整数。")
    return f"tenants/{tenant_id}/knowledge-bases/{knowledge_base_id}/documents/{document_id}/v{version}/source"


def tenant_id() -> str:
    return get_settings().identity_tenant_id


def unknown_knowledge_base() -> ControlError:
    return ControlError(404, "knowledge_base_not_found", "知识库不存在。")


router = APIRouter(
    prefix=f"{ADMIN_PATH}/knowledge-bases",
    dependencies=[Depends(require_admin)],
    tags=["admin-knowledge-bases"],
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


__all__ = [
    "SUPPORTED_DOCUMENT_TYPES",
    "DocumentAccessLevel",
    "DocumentMetadata",
    "DocumentStatus",
    "KnowledgeBaseInput",
    "KnowledgeBaseView",
    "document_storage_key",
    "router",
    "validate_document_type",
]
