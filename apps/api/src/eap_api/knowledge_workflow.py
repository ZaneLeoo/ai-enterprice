"""Draft editing, publication requests and authenticated document assets."""

import hashlib
import re
from typing import Annotated, Any, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, Form, UploadFile
from fastapi.responses import FileResponse
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.config import get_settings
from eap_api.control_db import Conn, ControlDB, fetch_one
from eap_api.control_errors import ControlError
from eap_api.document_parsing import describe_image_file
from eap_api.embedding import profile_id, require_embedding
from eap_api.knowledge_base import (
    KnowledgeName,
    document_storage_key,
    read_document_upload,
    tenant_id,
)
from eap_api.knowledge_chunking import chunker_fingerprint
from eap_api.knowledge_chunking_recommend import (
    ChunkingRecommendationInput,
    ChunkingRecommendationView,
    recommend_chunking,
    resolve_recommendation_model,
)
from eap_api.knowledge_config import ChunkingConfig
from eap_api.knowledge_engine import freeze_models, providers
from eap_api.knowledge_models import embedding_settings
from eap_api.knowledge_storage import KnowledgeStorage
from eap_api.knowledge_structure import (
    document_markdown,
    element_markdown,
    source_kind,
    split_document,
)

router = APIRouter(
    prefix=f"{ADMIN_PATH}/knowledge-bases",
    dependencies=[Depends(require_admin)],
    tags=["admin-knowledge-workflow"],
)


class KnowledgeSourceBox(BaseModel):
    model_config = ConfigDict(extra="forbid")
    page: int = Field(ge=1, le=10000)
    x0: float = Field(ge=0.0, le=1.0)
    y0: float = Field(ge=0.0, le=1.0)
    x1: float = Field(ge=0.0, le=1.0)
    y1: float = Field(ge=0.0, le=1.0)


class DraftChunk(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    kind: str = Field(default="text", max_length=30)
    content: str = Field(min_length=1, max_length=30000)
    element_ids: list[str] = Field(default_factory=list, max_length=1000)
    pages: list[int] = Field(default_factory=lambda: list[int](), max_length=2000)
    asset_ids: list[str] = Field(default_factory=list, max_length=1000)
    positions: list[KnowledgeSourceBox] = Field(
        default_factory=lambda: list[KnowledgeSourceBox](), max_length=200
    )
    heading: str = Field(default="", max_length=1000)
    enabled: bool = True


class KnowledgeParsedElement(BaseModel):
    id: str
    kind: Literal["text", "table", "image"]
    content: str
    heading: str
    pages: list[int]
    asset_id: str | None = None
    caption: str | None = None
    rows: list[list[str]] | None = None
    positions: list[dict[str, Any]] = Field(default_factory=lambda: list[dict[str, Any]]())
    source_ref: str | None = None


class KnowledgeParsedAsset(BaseModel):
    id: str
    media_type: str
    storage_key: str
    pages: list[int]


class KnowledgeParsedDocument(BaseModel):
    elements: list[KnowledgeParsedElement] = Field(
        default_factory=lambda: list[KnowledgeParsedElement]()
    )
    assets: list[KnowledgeParsedAsset] = Field(default_factory=lambda: list[KnowledgeParsedAsset]())
    page_count: int | None = None
    parser: str | None = None
    markdown: str | None = Field(default=None, max_length=2_000_000)
    chunking_config: ChunkingConfig | None = None
    warnings: list[str] = Field(default_factory=list)


class KnowledgeImageProgress(BaseModel):
    completed: int = Field(ge=0)
    total: int = Field(gt=0)


class KnowledgeDraftJob(BaseModel):
    kind: Literal["prepare", "publish"]
    status: Literal["queued", "running", "succeeded", "failed", "cancelled"]
    images: KnowledgeImageProgress | None = None


class KnowledgeDraftView(BaseModel):
    document_id: str
    document_version: int
    revision: int
    status: Literal["queued", "processing", "ready", "publishing", "published", "failed", "deleted"]
    parsed: KnowledgeParsedDocument
    chunks: list[DraftChunk]
    max_chunk_chars: int
    error_message: str | None
    published_version: int | None
    active_version: int | None = None
    job: KnowledgeDraftJob | None = None
    original_filename: str
    media_type: str


class DraftEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(gt=0)
    chunks: list[DraftChunk] = Field(min_length=1, max_length=4000)


class DraftPrepare(BaseModel):
    model_config = ConfigDict(extra="forbid")
    max_chunk_chars: int = Field(default=1600, ge=100, le=4000)
    expected_revision: int = Field(gt=0)


class DraftPublish(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(gt=0)


class DraftImageDescribe(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(gt=0)


class DraftContentEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(gt=0)
    max_chunk_chars: int = Field(ge=100, le=4000)
    chunking_config: ChunkingConfig | None = None
    markdown: str | None = Field(default=None, max_length=2_000_000)
    elements: list[KnowledgeParsedElement] = Field(min_length=1, max_length=10000)


async def require_document(conn: Conn, base_id: str, document_id: str) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        "SELECT d.*,k.enabled AS base_enabled,k.analysis_model_id,k.vision_model_id,"
        "k.embedding_model_id,k.chunking_config,k.keyword_number "
        "FROM knowledge_documents d JOIN knowledge_bases k "
        "ON k.tenant_id=d.tenant_id AND k.id=d.knowledge_base_id "
        "WHERE d.tenant_id=%s AND d.knowledge_base_id=%s AND d.id=%s "
        "AND d.status<>'deleted' FOR UPDATE OF d",
        (tenant_id(), base_id, document_id),
    )
    if row is None:
        raise ControlError(404, "knowledge_document_not_found", "文档不存在。")
    return row


async def require_draft(
    conn: Conn, document: dict[str, Any], revision: int | None = None
) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        "SELECT * FROM knowledge_document_drafts WHERE tenant_id=%s AND document_id=%s "
        "AND document_version=%s FOR UPDATE",
        (tenant_id(), document["id"], document["current_version"]),
    )
    if row is None:
        raise ControlError(404, "knowledge_draft_not_found", "文档尚无结构化草稿，请先解析。")
    if revision is not None and row["revision"] != revision:
        raise ControlError(409, "knowledge_draft_changed", "草稿已变化，请刷新后重试。")
    return row


async def enqueue(conn: Conn, document: dict[str, Any], kind: str, payload: dict[str, Any]) -> str:
    if not document["base_enabled"]:
        raise ControlError(409, "knowledge_base_disabled", "知识库已停用。")
    if await fetch_one(
        conn,
        "SELECT id FROM knowledge_processing_jobs WHERE tenant_id=%s AND document_id=%s "
        "AND status IN ('queued','running')",
        (tenant_id(), document["id"]),
    ):
        raise ControlError(409, "knowledge_processing", "文档已有处理中任务，请稍后重试。")
    job_id = str(uuid4())
    if kind == "prepare":
        config = ChunkingConfig.model_validate(
            {**document["chunking_config"], "max_chunk_chars": payload["max_chunk_chars"]}
        )
        payload["chunking_config"] = config.model_dump()
    payload["models"] = await freeze_models(
        conn, get_settings(), document, publishing=kind == "publish"
    )
    await conn.execute(
        "INSERT INTO knowledge_processing_jobs(tenant_id,id,document_id,document_version,kind,payload) "
        "VALUES(%s,%s,%s,%s,%s,%s)",
        (
            tenant_id(),
            job_id,
            document["id"],
            document["current_version"],
            kind,
            Jsonb(payload),
        ),
    )
    return job_id


@router.post("/{base_id}/document-drafts", status_code=201)
async def upload_draft(
    base_id: str,
    db: ControlDB,
    file: UploadFile,
    title: Annotated[KnowledgeName, Form()],
    document_id: Annotated[str | None, Form()] = None,
    expected_version: Annotated[int | None, Form(gt=0)] = None,
    max_chunk_chars: Annotated[int | None, Form(ge=100, le=4000)] = None,
) -> dict[str, Any]:
    filename, media_type, data = await read_document_upload(file)
    document_id = document_id or str(uuid4())
    storage = KnowledgeStorage()
    async with db.pool.connection() as conn, conn.transaction():
        base = await fetch_one(
            conn,
            "SELECT * FROM knowledge_bases WHERE tenant_id=%s AND id=%s FOR SHARE",
            (tenant_id(), base_id),
        )
        if base is None or not base["enabled"]:
            raise ControlError(404, "knowledge_base_not_found", "可用知识库不存在。")
        if max_chunk_chars is None:
            max_chunk_chars = ChunkingConfig.model_validate(base["chunking_config"]).max_chunk_chars
        prior = await fetch_one(
            conn,
            "SELECT * FROM knowledge_documents WHERE tenant_id=%s AND id=%s FOR UPDATE",
            (tenant_id(), document_id),
        )
        if prior and (
            prior["knowledge_base_id"] != base_id
            or prior["status"] == "deleted"
            or prior["current_version"] != expected_version
        ):
            raise ControlError(409, "document_version_conflict", "文档已变化，请刷新后重试。")
        version = prior["current_version"] + 1 if prior else 1
        key = document_storage_key(tenant_id(), base_id, document_id, version)
        # Atomic filesystem replacement finishes before the durable parse request is visible.
        await storage.write(key, data)
        digest = hashlib.sha256(data).hexdigest()
        if prior:
            await conn.execute(
                "UPDATE knowledge_index_jobs SET status='cancelled',error_code='index_superseded',"
                "error_message='新的文档草稿已上传。',finished_at=now() "
                "WHERE tenant_id=%s AND document_id=%s AND engine='legacy' "
                "AND status IN ('queued','running')",
                (tenant_id(), document_id),
            )
            await conn.execute(
                "UPDATE knowledge_documents SET current_version=%s,original_filename=%s,"
                "media_type=%s,size_bytes=%s,storage_key=%s,sha256=%s,title=%s,last_error=NULL,"
                "updated_at=now() WHERE tenant_id=%s AND id=%s",
                (
                    version,
                    filename,
                    media_type,
                    len(data),
                    key,
                    digest,
                    title,
                    tenant_id(),
                    document_id,
                ),
            )
        else:
            await conn.execute(
                "INSERT INTO knowledge_documents(tenant_id,id,knowledge_base_id,title,original_filename,"
                "media_type,size_bytes,storage_key,sha256,status,current_version) "
                "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,'uploaded',1)",
                (
                    tenant_id(),
                    document_id,
                    base_id,
                    title,
                    filename,
                    media_type,
                    len(data),
                    key,
                    digest,
                ),
            )
        await conn.execute(
            "INSERT INTO knowledge_document_versions(tenant_id,document_id,version,media_type,"
            "size_bytes,storage_key,sha256,status,original_filename) VALUES(%s,%s,%s,%s,%s,%s,%s,'processing',%s)",
            (tenant_id(), document_id, version, media_type, len(data), key, digest, filename),
        )
        await conn.execute(
            "INSERT INTO knowledge_document_drafts(tenant_id,document_id,document_version,status,max_chunk_chars) "
            "VALUES(%s,%s,%s,'queued',%s)",
            (tenant_id(), document_id, version, max_chunk_chars),
        )
        document = await require_document(conn, base_id, document_id)
        await enqueue(conn, document, "prepare", {"max_chunk_chars": max_chunk_chars})
    return {"id": document_id, "current_version": version, "draft_status": "queued"}


def prepare_directory(source_key: str, job_id: str) -> str:
    return f"{source_key.removesuffix('/source')}/parses/{job_id}"


def image_progress_key(source_key: str, job_id: str, attempt: str) -> str:
    return f"{prepare_directory(source_key, job_id)}/vision-{attempt}.json"


@router.get("/{base_id}/documents/{document_id}/draft")
async def get_draft(base_id: str, document_id: str, db: ControlDB) -> KnowledgeDraftView:
    async with db.pool.connection() as conn, conn.transaction():
        document = await require_document(conn, base_id, document_id)
        draft = await require_draft(conn, document)
        latest_job = await fetch_one(
            conn,
            "SELECT id,kind,status,started_at FROM knowledge_processing_jobs "
            "WHERE tenant_id=%s AND document_id=%s AND document_version=%s "
            "ORDER BY created_at DESC,id DESC LIMIT 1",
            (tenant_id(), document_id, document["current_version"]),
        )
    job = KnowledgeDraftJob.model_validate(latest_job) if latest_job else None
    if latest_job and job and job.kind == "prepare" and job.status == "running":
        key = image_progress_key(
            document["storage_key"], latest_job["id"], str(latest_job["started_at"].timestamp())
        )
        try:
            images = KnowledgeImageProgress.model_validate_json(
                await KnowledgeStorage().read_text(key)
            )
            if images.completed <= images.total:
                job.images = images
        except (ControlError, ValidationError):
            pass
    return KnowledgeDraftView.model_validate(
        {
            **draft,
            "published_version": document["published_version"],
            "active_version": (
                document["published_version"]
                if document["base_enabled"]
                and document["active_index_job_id"]
                and document["status"] == "ready"
                else None
            ),
            "job": job,
            "original_filename": document["original_filename"],
            "media_type": document["media_type"],
        }
    )


def normalized_chunks(draft: dict[str, Any], chunks: list[DraftChunk]) -> list[DraftChunk]:
    elements = {element["id"]: element for element in draft["parsed"].get("elements", [])}
    if (
        len({chunk.id for chunk in chunks}) != len(chunks)
        or not any(c.enabled for c in chunks)
        or sum(len(chunk.content) for chunk in chunks) > 2_000_000
    ):
        raise ControlError(422, "knowledge_draft_invalid", "切片标识重复或没有启用的切片。")
    result: list[DraftChunk] = []
    for chunk in chunks:
        if (
            not chunk.element_ids
            or not chunk.content.strip()
            or any(key not in elements for key in chunk.element_ids)
        ):
            raise ControlError(422, "knowledge_draft_invalid", "切片内容及来源元素无效。")
        group = [elements[key] for key in chunk.element_ids]
        result.append(
            chunk.model_copy(
                update={
                    "pages": sorted(
                        {page for element in group for page in element.get("pages", [])}
                    ),
                    "asset_ids": list(
                        dict.fromkeys(
                            element["asset_id"] for element in group if element.get("asset_id")
                        )
                    ),
                    "kind": source_kind([item["kind"] for item in group]),
                }
            )
        )
    return result


@router.put("/{base_id}/documents/{document_id}/draft/content")
async def save_draft_content(
    base_id: str, document_id: str, payload: DraftContentEdit, db: ControlDB
) -> KnowledgeDraftView:
    async with db.pool.connection() as conn, conn.transaction():
        document = await require_document(conn, base_id, document_id)
        draft = await require_draft(conn, document, payload.expected_revision)
        if draft["status"] not in {"ready", "published", "failed"}:
            raise ControlError(409, "knowledge_draft_busy", "请等待文档处理完成后再编辑。")
        parsed = KnowledgeParsedDocument.model_validate(draft["parsed"])
        if len({element.id for element in payload.elements}) != len(payload.elements):
            raise ControlError(422, "knowledge_draft_invalid", "文档元素标识重复。")
        assets = {asset.id: asset for asset in parsed.assets}
        for element in payload.elements:
            if element.asset_id is not None and element.asset_id not in assets:
                raise ControlError(422, "knowledge_draft_invalid", "文档图片来源无效。")
        if sum(len(element.content) for element in payload.elements) > 2_000_000:
            raise ControlError(413, "document_text_too_large", "文档解析结果超过大小限制。")
        config = payload.chunking_config or ChunkingConfig.model_validate(
            {**document["chunking_config"], "max_chunk_chars": payload.max_chunk_chars}
        )
        if config.max_chunk_chars != payload.max_chunk_chars:
            raise ControlError(422, "knowledge_draft_invalid", "分段长度与配置不一致。")
        if payload.markdown is not None or payload.elements != parsed.elements:
            parsed.markdown = payload.markdown
        parsed.elements = payload.elements
        parsed.markdown = document_markdown(parsed)
        parsed.chunking_config = config
        chunks = split_document(parsed, config)
        await conn.execute(
            "UPDATE knowledge_document_drafts SET parsed=%s,chunks=%s,revision=revision+1,"
            "status='ready',max_chunk_chars=%s,error_message=NULL,updated_at=now() "
            "WHERE tenant_id=%s AND document_id=%s AND document_version=%s",
            (
                Jsonb(parsed.model_dump()),
                Jsonb([chunk.model_dump() for chunk in chunks]),
                payload.max_chunk_chars,
                tenant_id(),
                document_id,
                document["current_version"],
            ),
        )
        text = parsed.markdown
        storage_key = document["storage_key"].removesuffix("/source") + "/extracted.txt"
        await KnowledgeStorage().write(storage_key, text.encode("utf-8"))
        await conn.execute(
            "UPDATE knowledge_document_versions SET extracted_storage_key=%s,extracted_char_count=%s "
            "WHERE tenant_id=%s AND document_id=%s AND version=%s",
            (
                storage_key,
                len(text),
                tenant_id(),
                document_id,
                document["current_version"],
            ),
        )
    return await get_draft(base_id, document_id, db)


def _replace_image_markdown(markdown: str, asset_id: str, replacement: str) -> str | None:
    pattern = re.compile(rf"!\[[^\]]*\]\({re.escape(asset_id)}\)")
    updated, count = pattern.subn(lambda _match: replacement, markdown, count=1)
    return updated if count > 0 else None


@router.post("/{base_id}/documents/{document_id}/draft/images/{asset_id}/describe")
async def describe_draft_image(
    base_id: str,
    document_id: str,
    asset_id: str,
    payload: DraftImageDescribe,
    db: ControlDB,
) -> KnowledgeDraftView:
    settings = get_settings()
    async with db.pool.connection() as conn, conn.transaction():
        document = await require_document(conn, base_id, document_id)
        draft = await require_draft(conn, document, payload.expected_revision)
        if draft["status"] not in {"ready", "published", "failed"}:
            raise ControlError(
                409, "knowledge_draft_busy", "请等待文档处理完成后再重新生成图片描述。"
            )
        parsed = KnowledgeParsedDocument.model_validate(draft["parsed"])
        asset = next((item for item in parsed.assets if item.id == asset_id), None)
        if asset is None:
            raise ControlError(404, "knowledge_asset_not_found", "文档图片不存在。")
        element = next((item for item in parsed.elements if item.asset_id == asset_id), None)
        if element is None:
            raise ControlError(
                422, "knowledge_draft_invalid", "该图片已从当前文档内容中移除，无法生成描述。"
            )
        provider_cfg = await providers(conn, settings, document)
        if not provider_cfg.get("vision"):
            raise ControlError(
                422, "knowledge_vision_model_required", "请先为知识库配置图片描述模型。"
            )
        asset_key = asset.storage_key
        heading = element.heading
        caption = element.caption or "文档图片"

    asset_path = KnowledgeStorage().path_for(asset_key)
    description = await describe_image_file(
        settings,
        provider_cfg["vision"],
        asset_path,
        heading=heading,
        caption=caption,
    )

    async with db.pool.connection() as conn, conn.transaction():
        document = await require_document(conn, base_id, document_id)
        draft = await require_draft(conn, document, payload.expected_revision)
        if draft["status"] not in {"ready", "published", "failed"}:
            raise ControlError(409, "knowledge_draft_busy", "请等待文档处理完成后再保存图片描述。")
        parsed = KnowledgeParsedDocument.model_validate(draft["parsed"])
        target = next((item for item in parsed.elements if item.asset_id == asset_id), None)
        if target is None:
            raise ControlError(422, "knowledge_draft_invalid", "该图片已从当前文档内容中移除。")
        target.content = description
        if sum(len(item.content) for item in parsed.elements) > 2_000_000:
            raise ControlError(413, "document_text_too_large", "文档解析结果超过大小限制。")
        if parsed.markdown is not None:
            replaced = _replace_image_markdown(parsed.markdown, asset_id, element_markdown(target))
            if replaced is None:
                raise ControlError(
                    422, "knowledge_draft_invalid", "Markdown 中未找到对应图片，请刷新后重试。"
                )
            parsed.markdown = replaced
        else:
            parsed.markdown = document_markdown(parsed)
        parsed.warnings = [
            warning for warning in parsed.warnings if f"图片 {asset_id} " not in warning
        ]
        config = parsed.chunking_config or ChunkingConfig.model_validate(
            {**document["chunking_config"], "max_chunk_chars": draft["max_chunk_chars"]}
        )
        parsed.chunking_config = config
        chunks = split_document(parsed, config)
        await conn.execute(
            "UPDATE knowledge_document_drafts SET parsed=%s,chunks=%s,revision=revision+1,"
            "status='ready',error_message=NULL,updated_at=now() "
            "WHERE tenant_id=%s AND document_id=%s AND document_version=%s",
            (
                Jsonb(parsed.model_dump()),
                Jsonb([chunk.model_dump() for chunk in chunks]),
                tenant_id(),
                document_id,
                document["current_version"],
            ),
        )
        text = parsed.markdown
        storage_key = document["storage_key"].removesuffix("/source") + "/extracted.txt"
        await KnowledgeStorage().write(storage_key, text.encode("utf-8"))
        await conn.execute(
            "UPDATE knowledge_document_versions SET extracted_storage_key=%s,extracted_char_count=%s "
            "WHERE tenant_id=%s AND document_id=%s AND version=%s",
            (
                storage_key,
                len(text),
                tenant_id(),
                document_id,
                document["current_version"],
            ),
        )
    return await get_draft(base_id, document_id, db)


@router.put("/{base_id}/documents/{document_id}/draft")
async def save_draft(
    base_id: str, document_id: str, payload: DraftEdit, db: ControlDB
) -> KnowledgeDraftView:
    async with db.pool.connection() as conn, conn.transaction():
        document = await require_document(conn, base_id, document_id)
        draft = await require_draft(conn, document, payload.expected_revision)
        if draft["status"] not in {"ready", "published", "failed"}:
            raise ControlError(409, "knowledge_draft_busy", "请等待文档处理完成后再编辑。")
        chunks = normalized_chunks(draft, payload.chunks)
        await conn.execute(
            "UPDATE knowledge_document_drafts SET chunks=%s,revision=revision+1,status='ready',"
            "error_message=NULL,updated_at=now() WHERE tenant_id=%s AND document_id=%s AND document_version=%s",
            (
                Jsonb([chunk.model_dump() for chunk in chunks]),
                tenant_id(),
                document_id,
                document["current_version"],
            ),
        )
    return await get_draft(base_id, document_id, db)


@router.post("/{base_id}/documents/{document_id}/prepare", status_code=202)
async def reprepare(
    base_id: str, document_id: str, payload: DraftPrepare, db: ControlDB
) -> dict[str, str]:
    async with db.pool.connection() as conn, conn.transaction():
        document = await require_document(conn, base_id, document_id)
        await require_draft(conn, document, payload.expected_revision)
        job_id = await enqueue(
            conn, document, "prepare", {"max_chunk_chars": payload.max_chunk_chars}
        )
        await conn.execute(
            "UPDATE knowledge_document_drafts SET status='queued',max_chunk_chars=%s,updated_at=now() "
            "WHERE tenant_id=%s AND document_id=%s AND document_version=%s",
            (payload.max_chunk_chars, tenant_id(), document_id, document["current_version"]),
        )
    return {"job_id": job_id}


@router.post("/{base_id}/documents/{document_id}/publish", status_code=202)
async def publish_draft(
    base_id: str, document_id: str, payload: DraftPublish, db: ControlDB
) -> dict[str, str]:
    settings = get_settings()
    async with db.pool.connection() as conn, conn.transaction():
        document = await require_document(conn, base_id, document_id)
        draft = await require_draft(conn, document, payload.expected_revision)
        if draft["status"] not in {"ready", "published", "failed"} or not draft["chunks"]:
            raise ControlError(409, "knowledge_draft_not_ready", "请先完成解析并保存草稿。")
        selected, model_version = await embedding_settings(
            conn, settings, document["embedding_model_id"]
        )
        require_embedding(selected)
        chunks = [
            chunk.model_dump()
            for chunk in normalized_chunks(
                draft, [DraftChunk.model_validate(item) for item in draft["chunks"]]
            )
            if chunk.enabled
        ]
        config = ChunkingConfig.model_validate(
            draft["parsed"].get("chunking_config")
            or {**document["chunking_config"], "max_chunk_chars": draft["max_chunk_chars"]}
        )
        job_id = await enqueue(
            conn,
            document,
            "publish",
            {
                "revision": draft["revision"],
                "chunks": chunks,
                "profile": profile_id(selected),
                "keyword_number": int(document.get("keyword_number") or 10),
            },
        )
        await conn.execute(
            "INSERT INTO knowledge_index_jobs(tenant_id,id,document_id,document_version,status,"
            "profile,model,dimensions,chunker,indexing_technique,keyword_number,"
            "embedding_model_id,embedding_model_version,engine,release_id,chunk_count,document_assets,chunking_config) "
            "VALUES(%s,%s,%s,%s,'queued',%s,%s,%s,%s,'high_quality',%s,"
            "%s,%s,'postgres',NULL,%s,%s,%s)",
            (
                tenant_id(),
                job_id,
                document_id,
                document["current_version"],
                profile_id(selected),
                selected.embedding_model,
                selected.embedding_dimensions,
                chunker_fingerprint(config),
                int(document.get("keyword_number") or 10),
                document["embedding_model_id"],
                model_version,
                len(chunks),
                Jsonb(draft["parsed"].get("assets", [])),
                Jsonb(config.model_dump()),
            ),
        )
        await conn.execute(
            "UPDATE knowledge_documents SET last_error=NULL,updated_at=now() "
            "WHERE tenant_id=%s AND id=%s",
            (tenant_id(), document_id),
        )
        await conn.execute(
            "UPDATE knowledge_document_drafts SET status='publishing',error_message=NULL,updated_at=now() "
            "WHERE tenant_id=%s AND document_id=%s AND document_version=%s",
            (tenant_id(), document_id, document["current_version"]),
        )
    return {"job_id": job_id}


async def original_response(
    conn: Conn, tenant: str, base_id: str, document_id: str, version: int
) -> FileResponse:
    row = await fetch_one(
        conn,
        "SELECT v.storage_key,v.media_type,COALESCE(v.original_filename,d.original_filename) AS original_filename "
        "FROM knowledge_document_versions v "
        "JOIN knowledge_documents d ON d.tenant_id=v.tenant_id AND d.id=v.document_id "
        "WHERE d.tenant_id=%s AND d.knowledge_base_id=%s AND d.id=%s "
        "AND v.version=%s AND d.status<>'deleted'",
        (tenant, base_id, document_id, version),
    )
    if row is None:
        raise ControlError(404, "knowledge_document_not_found", "原文不存在。")
    return FileResponse(
        KnowledgeStorage().path_for(row["storage_key"]),
        media_type="text/plain" if row["media_type"] == "text/markdown" else row["media_type"],
        filename=row["original_filename"],
        content_disposition_type="inline",
        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
    )


async def asset_response(
    conn: Conn,
    tenant: str,
    base_id: str,
    document_id: str,
    version: int,
    asset_id: str,
    *,
    published: bool = False,
) -> FileResponse:
    row = await fetch_one(
        conn,
        "SELECT q.parsed FROM knowledge_document_drafts q JOIN knowledge_documents d "
        "ON d.tenant_id=q.tenant_id AND d.id=q.document_id "
        "WHERE d.tenant_id=%s AND d.knowledge_base_id=%s AND d.id=%s "
        "AND q.document_version=%s AND d.status<>'deleted'",
        (tenant, base_id, document_id, version),
    )
    if published:
        active = await fetch_one(
            conn,
            "SELECT j.document_assets FROM knowledge_documents d JOIN knowledge_index_jobs j "
            "ON j.tenant_id=d.tenant_id AND j.id=d.active_index_job_id "
            "WHERE d.tenant_id=%s AND d.knowledge_base_id=%s AND d.id=%s "
            "AND j.document_version=%s AND j.status='succeeded' AND d.status='ready'",
            (tenant, base_id, document_id, version),
        )
        row = {"parsed": {"assets": active["document_assets"]}} if active else None
    asset = next(
        (
            item
            for item in (row or {}).get("parsed", {}).get("assets", [])
            if item["id"] == asset_id
        ),
        None,
    )
    if asset is None:
        raise ControlError(404, "knowledge_asset_not_found", "文档图片不存在。")
    return FileResponse(
        KnowledgeStorage().path_for(asset["storage_key"]),
        media_type=asset["media_type"],
        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.get("/{base_id}/documents/{document_id}/versions/{version}/original")
async def admin_original(
    base_id: str, document_id: str, version: int, db: ControlDB
) -> FileResponse:
    async with db.pool.connection() as conn:
        return await original_response(conn, tenant_id(), base_id, document_id, version)


@router.get("/{base_id}/documents/{document_id}/versions/{version}/assets/{asset_id}")
async def admin_asset(
    base_id: str,
    document_id: str,
    version: int,
    asset_id: str,
    db: ControlDB,
    published: bool = False,
) -> FileResponse:
    async with db.pool.connection() as conn:
        return await asset_response(
            conn, tenant_id(), base_id, document_id, version, asset_id, published=published
        )


@router.post("/{base_id}/documents/{document_id}/chunking-recommendation")
async def recommend_document_chunking(
    base_id: str,
    document_id: str,
    payload: ChunkingRecommendationInput,
    db: ControlDB,
) -> ChunkingRecommendationView:
    settings = get_settings()
    extracted_key: str | None = None
    source_markdown = (payload.markdown or "").strip()

    async with db.pool.connection() as conn:
        document = await fetch_one(
            conn,
            "SELECT d.id, d.title, d.current_version, v.extracted_storage_key "
            "FROM knowledge_documents d "
            "LEFT JOIN knowledge_document_versions v "
            "ON v.tenant_id=d.tenant_id AND v.document_id=d.id AND v.version=d.current_version "
            "WHERE d.tenant_id=%s AND d.knowledge_base_id=%s AND d.id=%s AND d.status<>'deleted'",
            (tenant_id(), base_id, document_id),
        )
        if document is None:
            raise ControlError(404, "knowledge_document_not_found", "文档不存在。")

        if not source_markdown:
            draft = await fetch_one(
                conn,
                "SELECT status, parsed FROM knowledge_document_drafts "
                "WHERE tenant_id=%s AND document_id=%s AND document_version=%s",
                (tenant_id(), document_id, document["current_version"]),
            )
            if draft is not None:
                if draft["status"] in {"queued", "processing"}:
                    raise ControlError(
                        409, "knowledge_draft_not_ready", "请等待文档解析完成后使用。"
                    )
                if draft.get("parsed"):
                    parsed = KnowledgeParsedDocument.model_validate(draft["parsed"])
                    source_markdown = (parsed.markdown or document_markdown(parsed)).strip()
            if not source_markdown:
                extracted_key = document.get("extracted_storage_key")
                if not extracted_key:
                    raise ControlError(
                        409, "knowledge_draft_not_ready", "请等待文档解析完成后使用。"
                    )

        provider_config, model_name = await resolve_recommendation_model(
            conn, settings, payload.model_id
        )

    if not source_markdown and extracted_key:
        try:
            source_markdown = (
                KnowledgeStorage()
                .path_for(extracted_key)
                .read_text(encoding="utf-8", errors="ignore")
            ).strip()
        except OSError:
            source_markdown = ""

    if not source_markdown:
        raise ControlError(409, "knowledge_draft_not_ready", "请等待文档解析完成后使用。")

    return await recommend_chunking(
        settings,
        provider_config,
        model_name=model_name,
        title=str(document["title"]),
        markdown=source_markdown,
    )
