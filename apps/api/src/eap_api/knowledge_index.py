"""Durable single-host index queue with atomic publication and explicit retries."""

import asyncio
import hashlib
import logging
from datetime import datetime
from typing import Any, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.config import Settings, get_settings
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.embedding import (
    BATCH_SIZE,
    embed,
    profile_id,
    require_embedding,
    vector_literal,
)
from eap_api.knowledge_chunking import chunk_text, chunker_fingerprint
from eap_api.knowledge_config import ChunkingConfig
from eap_api.knowledge_storage import KnowledgeStorage
from eap_api.store import ChatStore

logger = logging.getLogger("eap.index")
IndexStatus = Literal["queued", "running", "succeeded", "failed", "cancelled"]


class IndexInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chunking_config: ChunkingConfig | None = None


class IndexJobView(BaseModel):
    tenant_id: str
    id: str
    document_id: str
    document_version: int
    status: IndexStatus
    profile: str
    model: str
    dimensions: int
    chunker: str
    chunking_config: ChunkingConfig | None = None
    chunk_count: int
    completed_chunks: int
    error_code: str | None
    error_message: str | None
    retry_of: str | None
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None


async def enqueue_index(
    conn: Conn,
    settings: Settings,
    tenant: str,
    document_id: str,
    *,
    retry_of: str | None = None,
    chunking_config: ChunkingConfig | None = None,
) -> IndexJobView:
    require_embedding(settings)
    # Caller transaction serializes upload, retry, replacement and deletion on this row.
    document = await fetch_one(
        conn,
        "SELECT d.*,k.chunking_config AS base_chunking_config FROM knowledge_documents d JOIN knowledge_bases k "
        "ON k.tenant_id=d.tenant_id AND k.id=d.knowledge_base_id "
        "WHERE d.tenant_id=%s AND d.id=%s AND k.enabled FOR UPDATE OF d",
        (tenant, document_id),
    )
    if document is None or document["status"] != "ready":
        raise ControlError(409, "document_not_ready", "请选择已解析完成且知识库启用的文档。")
    active = await fetch_one(
        conn,
        "SELECT * FROM knowledge_index_jobs WHERE tenant_id=%s AND document_id=%s "
        "AND status IN ('queued','running')",
        (tenant, document_id),
    )
    if active:
        return IndexJobView.model_validate(active)
    if retry_of:
        prior = await fetch_one(
            conn,
            "SELECT * FROM knowledge_index_jobs WHERE tenant_id=%s AND id=%s AND document_id=%s",
            (tenant, retry_of, document_id),
        )
        if not prior or prior["status"] not in {"failed", "cancelled"}:
            raise ControlError(409, "index_not_retryable", "仅可重试失败或取消的索引任务。")
        if prior.get("chunking_config"):
            chunking_config = ChunkingConfig.model_validate(prior["chunking_config"])
    config = chunking_config or ChunkingConfig.model_validate(document["base_chunking_config"])
    row = await fetch_one(
        conn,
        "INSERT INTO knowledge_index_jobs(tenant_id,id,document_id,document_version,status,"
        "profile,model,dimensions,chunker,retry_of,chunking_config) VALUES(%s,%s,%s,%s,'queued',%s,%s,%s,%s,%s,%s) RETURNING *",
        (
            tenant,
            str(uuid4()),
            document_id,
            document["current_version"],
            profile_id(settings),
            settings.embedding_model,
            settings.embedding_dimensions,
            chunker_fingerprint(config),
            retry_of,
            Jsonb(config.model_dump()),
        ),
    )
    assert row is not None
    return IndexJobView.model_validate(row)


class IndexWorker:
    def __init__(self, store: ChatStore, settings: Settings) -> None:
        self.store = store
        self.settings = settings
        self.task: asyncio.Task[None] | None = None

    async def open(self) -> None:
        # RunManager owns the deployment advisory lock before this is called.
        async with self.store.pool.connection() as conn, conn.transaction():
            await conn.execute(
                "UPDATE knowledge_index_jobs SET status='failed',error_code='index_interrupted',"
                "error_message='服务重启中断了索引任务，请重试。',finished_at=now() WHERE status='running'"
            )
            await conn.execute(
                "DELETE FROM knowledge_chunks c USING knowledge_index_jobs j "
                "WHERE c.tenant_id=j.tenant_id AND c.job_id=j.id AND j.status IN ('failed','cancelled')"
            )
        self.task = asyncio.create_task(self.loop(), name="eap-knowledge-index")

    async def close(self) -> None:
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)

    async def loop(self) -> None:
        while True:
            try:
                if await self.run_next():
                    continue
            except Exception:  # noqa: BLE001 -- log no document, provider body or credential.
                logger.warning("knowledge.index_queue_unavailable")
            await asyncio.sleep(2)

    async def run_next(self) -> bool:
        try:
            if await self.cleanup_deleted():
                return True
        except ControlError:
            # A storage outage must not block unrelated documents from being indexed.
            logger.warning("knowledge.cleanup_pending")
        async with self.store.pool.connection() as conn, conn.transaction():
            job = await fetch_one(
                conn,
                "SELECT * FROM knowledge_index_jobs WHERE status='queued' "
                "ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1",
            )
            if job is None:
                return False
            await conn.execute(
                "UPDATE knowledge_index_jobs SET status='running',started_at=now() "
                "WHERE tenant_id=%s AND id=%s",
                (job["tenant_id"], job["id"]),
            )
        try:
            async with asyncio.timeout(1800):
                await self.process(job)
        except asyncio.CancelledError:
            await self.fail(job, "index_interrupted", "索引任务中断，请重试。")
            raise
        except ControlError as error:
            await self.fail(job, error.code, error.message)
        except Exception:  # noqa: BLE001 -- persisted errors must not contain source or secrets.
            await self.fail(job, "index_failed", "索引生成失败，请检查服务后重试。")
        return True

    async def cleanup_deleted(self) -> bool:
        async with self.store.pool.connection() as conn:
            document = await fetch_one(
                conn,
                "SELECT tenant_id,knowledge_base_id,id FROM knowledge_documents "
                "WHERE status='deleted' AND cleanup_pending ORDER BY updated_at,id LIMIT 1",
            )
        if document is None:
            return False
        await KnowledgeStorage().remove_document(
            document["tenant_id"], document["knowledge_base_id"], document["id"]
        )
        async with self.store.pool.connection() as conn:
            await conn.execute(
                "UPDATE knowledge_documents SET cleanup_pending=false,updated_at=now() "
                "WHERE tenant_id=%s AND id=%s AND status='deleted'",
                (document["tenant_id"], document["id"]),
            )
        return True

    async def fail(self, job: dict[str, Any], code: str, message: str) -> None:
        async with self.store.pool.connection() as conn, conn.transaction():
            await conn.execute(
                "UPDATE knowledge_index_jobs SET status='failed',error_code=%s,error_message=%s,"
                "finished_at=now() WHERE tenant_id=%s AND id=%s AND status='running'",
                (code, message, job["tenant_id"], job["id"]),
            )
            await conn.execute(
                "DELETE FROM knowledge_chunks WHERE tenant_id=%s AND job_id=%s",
                (job["tenant_id"], job["id"]),
            )

    async def process(self, job: dict[str, Any]) -> None:
        if job["profile"] != profile_id(self.settings):
            raise ControlError(
                409, "embedding_profile_changed", "Embedding 配置已变化，请重新创建索引任务。"
            )
        scope = (job["tenant_id"], job["document_id"], job["document_version"])
        async with self.store.pool.connection() as conn:
            version = await fetch_one(
                conn,
                "SELECT extracted_storage_key FROM knowledge_document_versions "
                "WHERE tenant_id=%s AND document_id=%s AND version=%s AND status='ready'",
                scope,
            )
        if not version or not version["extracted_storage_key"]:
            raise ControlError(409, "document_not_ready", "文档解析内容不可用。")
        text = await KnowledgeStorage().read_text(version["extracted_storage_key"])
        config = (
            ChunkingConfig.model_validate(job["chunking_config"])
            if job.get("chunking_config")
            else ChunkingConfig(separator="", remove_extra_spaces=False)
        )
        chunks = await asyncio.to_thread(chunk_text, text, config)
        async with self.store.pool.connection() as conn:
            await conn.execute(
                "UPDATE knowledge_index_jobs SET chunk_count=%s WHERE tenant_id=%s AND id=%s",
                (len(chunks), job["tenant_id"], job["id"]),
            )
        for offset in range(0, len(chunks), BATCH_SIZE):
            batch = chunks[offset : offset + BATCH_SIZE]
            # No database connection/transaction is held during provider I/O.
            vectors = await embed(self.settings, [chunk.text for chunk in batch])
            async with self.store.pool.connection() as conn, conn.transaction():
                await self.check_current(conn, job)
                for chunk, vector in zip(batch, vectors, strict=True):
                    await conn.execute(
                        "INSERT INTO knowledge_chunks(tenant_id,job_id,document_id,document_version,"
                        "ordinal,start_char,end_char,content,content_sha256,embedding) "
                        "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::vector)",
                        (
                            job["tenant_id"],
                            job["id"],
                            job["document_id"],
                            job["document_version"],
                            chunk.ordinal,
                            chunk.start,
                            chunk.end,
                            chunk.text,
                            hashlib.sha256(chunk.text.encode()).hexdigest(),
                            vector_literal(vector),
                        ),
                    )
                await conn.execute(
                    "UPDATE knowledge_index_jobs SET completed_chunks=%s WHERE tenant_id=%s AND id=%s",
                    (offset + len(batch), job["tenant_id"], job["id"]),
                )
        async with self.store.pool.connection() as conn, conn.transaction():
            await self.check_current(conn, job)
            await conn.execute(
                "UPDATE knowledge_index_jobs SET status='succeeded',finished_at=now() "
                "WHERE tenant_id=%s AND id=%s",
                (job["tenant_id"], job["id"]),
            )
            await conn.execute(
                "UPDATE knowledge_documents SET active_index_job_id=%s,updated_at=now() "
                "WHERE tenant_id=%s AND id=%s",
                (job["id"], job["tenant_id"], job["document_id"]),
            )
            await conn.execute(
                "DELETE FROM knowledge_chunks WHERE tenant_id=%s AND document_id=%s AND job_id<>%s",
                (job["tenant_id"], job["document_id"], job["id"]),
            )

    async def check_current(self, conn: Conn, job: dict[str, Any]) -> None:
        document = await fetch_one(
            conn,
            "SELECT status,current_version FROM knowledge_documents "
            "WHERE tenant_id=%s AND id=%s FOR UPDATE",
            (job["tenant_id"], job["document_id"]),
        )
        current = await fetch_one(
            conn,
            "SELECT status FROM knowledge_index_jobs WHERE tenant_id=%s AND id=%s FOR UPDATE",
            (job["tenant_id"], job["id"]),
        )
        if (
            not document
            or document["status"] != "ready"
            or document["current_version"] != job["document_version"]
            or not current
            or current["status"] != "running"
        ):
            raise ControlError(409, "index_superseded", "文档或索引状态已变化，任务停止。")


router = APIRouter(prefix=f"{ADMIN_PATH}/knowledge-bases", dependencies=[Depends(require_admin)])


async def require_document(conn: Conn, knowledge_base_id: str, document_id: str) -> None:
    row = await fetch_one(
        conn,
        "SELECT id FROM knowledge_documents WHERE tenant_id=%s AND knowledge_base_id=%s AND id=%s",
        (get_settings().identity_tenant_id, knowledge_base_id, document_id),
    )
    if row is None:
        raise ControlError(404, "knowledge_document_not_found", "文档不存在。")


@router.get("/{knowledge_base_id}/documents/{document_id}/index-jobs")
async def list_jobs(knowledge_base_id: str, document_id: str, db: ControlDB) -> list[IndexJobView]:
    async with db.pool.connection() as conn:
        await require_document(conn, knowledge_base_id, document_id)
        rows = await fetch_all(
            conn,
            "SELECT * FROM knowledge_index_jobs WHERE tenant_id=%s AND document_id=%s "
            "ORDER BY created_at DESC,id LIMIT 100",
            (get_settings().identity_tenant_id, document_id),
        )
    return [IndexJobView.model_validate(row) for row in rows]


@router.post("/{knowledge_base_id}/documents/{document_id}/index-jobs", status_code=202)
async def create_job(
    knowledge_base_id: str, document_id: str, db: ControlDB, payload: "IndexInput | None" = None
) -> IndexJobView:
    settings = get_settings()
    async with db.pool.connection() as conn, conn.transaction():
        await require_document(conn, knowledge_base_id, document_id)
        return await enqueue_index(
            conn,
            settings,
            settings.identity_tenant_id,
            document_id,
            chunking_config=payload.chunking_config if payload else None,
        )


@router.post(
    "/{knowledge_base_id}/documents/{document_id}/index-jobs/{job_id}/retry", status_code=202
)
async def retry_job(
    knowledge_base_id: str, document_id: str, job_id: str, db: ControlDB
) -> IndexJobView:
    settings = get_settings()
    async with db.pool.connection() as conn, conn.transaction():
        await require_document(conn, knowledge_base_id, document_id)
        return await enqueue_index(
            conn, settings, settings.identity_tenant_id, document_id, retry_of=job_id
        )
