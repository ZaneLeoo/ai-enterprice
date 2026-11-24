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
from eap_api.knowledge_chunking import Chunk, chunk_text, chunker_fingerprint
from eap_api.knowledge_config import ChunkingConfig, IndexingTechnique
from eap_api.knowledge_keyword import build_search_tokens
from eap_api.knowledge_models import embedding_settings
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
    indexing_technique: IndexingTechnique = "high_quality"
    keyword_number: int = 10
    embedding_model_id: str | None = None
    embedding_model_version: int | None = None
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
    # Caller transaction serializes upload, retry, replacement and deletion on this row.
    document = await fetch_one(
        conn,
        "SELECT d.*,k.chunking_config AS base_chunking_config,k.indexing_technique,k.keyword_number,k.embedding_model_id "
        "FROM knowledge_documents d JOIN knowledge_bases k "
        "ON k.tenant_id=d.tenant_id AND k.id=d.knowledge_base_id "
        "WHERE d.tenant_id=%s AND d.id=%s AND k.enabled FOR UPDATE OF d",
        (tenant, document_id),
    )
    if document is None or document["status"] != "ready":
        raise ControlError(409, "document_not_ready", "请选择已解析完成且知识库启用的文档。")
    if await fetch_one(
        conn,
        "SELECT 1 FROM knowledge_document_drafts WHERE tenant_id=%s AND document_id=%s",
        (tenant, document_id),
    ):
        raise ControlError(
            409, "knowledge_draft_publish_required", "请在文档工作台保存草稿并发布入库。"
        )
    active = await fetch_one(
        conn,
        "SELECT * FROM knowledge_index_jobs WHERE tenant_id=%s AND document_id=%s "
        "AND status IN ('queued','running')",
        (tenant, document_id),
    )
    if active:
        return IndexJobView.model_validate(active)
    prior = None
    if retry_of:
        prior = await fetch_one(
            conn,
            "SELECT * FROM knowledge_index_jobs WHERE tenant_id=%s AND id=%s AND document_id=%s",
            (tenant, retry_of, document_id),
        )
        if not prior or prior["status"] not in {"failed", "cancelled"}:
            raise ControlError(409, "index_not_retryable", "仅可重试失败或取消的索引任务。")
        chunking_config = (
            ChunkingConfig.model_validate(prior["chunking_config"])
            if prior.get("chunking_config")
            else ChunkingConfig(separator="", remove_extra_spaces=False)
        )
    config = chunking_config or ChunkingConfig.model_validate(document["base_chunking_config"])
    technique = document["indexing_technique"]
    number = document["keyword_number"]
    model_id = document["embedding_model_id"] if technique == "high_quality" else None
    model_version = None
    if retry_of:
        assert prior is not None
        technique, number = prior["indexing_technique"], prior["keyword_number"]
        model_id, model_version = prior["embedding_model_id"], prior["embedding_model_version"]
    if technique == "economical" and config.mode == "parent_child":
        raise ControlError(422, "knowledge_index_mode_invalid", "父子分段仅支持高质量索引。")
    resolved = settings
    if technique == "high_quality":
        resolved, model_version = await embedding_settings(conn, settings, model_id, model_version)
        require_embedding(resolved)
    row = await fetch_one(
        conn,
        "INSERT INTO knowledge_index_jobs(tenant_id,id,document_id,document_version,status,"
        "profile,model,dimensions,chunker,retry_of,chunking_config,indexing_technique,keyword_number,"
        "embedding_model_id,embedding_model_version) VALUES(%s,%s,%s,%s,'queued',%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *",
        (
            tenant,
            str(uuid4()),
            document_id,
            document["current_version"],
            profile_id(resolved) if technique == "high_quality" else "inverted-index-v1",
            resolved.embedding_model if technique == "high_quality" else "inverted_index",
            settings.embedding_dimensions,
            prior["chunker"] if prior else chunker_fingerprint(config),
            retry_of,
            Jsonb(config.model_dump()),
            technique,
            number,
            model_id,
            model_version,
        ),
    )
    assert row is not None
    return IndexJobView.model_validate(row)


class IndexWorker:
    def __init__(self, store: ChatStore, settings: Settings) -> None:
        from eap_api.knowledge_processing import KnowledgeProcessingWorker

        self.store = store
        self.settings = settings
        self.processing = KnowledgeProcessingWorker(store, settings)
        self.task: asyncio.Task[None] | None = None

    async def open(self) -> None:
        await self.processing.recover()
        # The local API owns this single index loop. Run Worker execution is locked separately.
        async with self.store.pool.connection() as conn, conn.transaction():
            await conn.execute(
                "UPDATE knowledge_index_jobs SET status='failed',error_code='index_interrupted',"
                "error_message='服务重启中断了索引任务，请重试。',finished_at=now() "
                "WHERE status='running' AND engine='legacy'"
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
        if await self.processing.run_next():
            return True
        try:
            if await self.cleanup_deleted():
                return True
        except ControlError:
            # A storage outage must not block unrelated documents from being indexed.
            logger.warning("knowledge.cleanup_pending")
        async with self.store.pool.connection() as conn, conn.transaction():
            job = await fetch_one(
                conn,
                "SELECT * FROM knowledge_index_jobs WHERE status='queued' AND engine='legacy' "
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
        await self.processing.cleanup_document(document)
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
        async with self.store.pool.connection() as conn:
            resolved, _ = await embedding_settings(
                conn, self.settings, job["embedding_model_id"], job["embedding_model_version"]
            )
        if job["indexing_technique"] == "high_quality" and job["profile"] != profile_id(resolved):
            raise ControlError(
                409, "embedding_profile_changed", "Embedding 配置已变化，请重新创建索引任务。"
            )
        scope = (job["tenant_id"], job["document_id"], job["document_version"])
        async with self.store.pool.connection() as conn:
            version = await fetch_one(
                conn,
                "SELECT extracted_storage_key,media_type FROM knowledge_document_versions "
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
        chunks = await asyncio.to_thread(
            chunk_text,
            text,
            config,
            job["keyword_number"],
            media_type=version["media_type"],
            legacy=not any(tag in job["chunker"] for tag in (":v4:", ":v5:", ":v6:", ":v7:")),
        )
        async with self.store.pool.connection() as conn:
            await conn.execute(
                "UPDATE knowledge_index_jobs SET chunk_count=%s WHERE tenant_id=%s AND id=%s",
                (len(chunks), job["tenant_id"], job["id"]),
            )
        for offset in range(0, len(chunks), BATCH_SIZE):
            batch = chunks[offset : offset + BATCH_SIZE]

            def _tokenize_batch(items: list[Chunk] = batch) -> list[tuple[str, str, list[str]]]:
                return [build_search_tokens(item.text) for item in items]

            batch_tokens = await asyncio.to_thread(_tokenize_batch)
            async with self.store.pool.connection() as conn, conn.transaction():
                await self.check_current(conn, job)
                for chunk, (head_toks, body_toks, code_toks) in zip(
                    batch, batch_tokens, strict=True
                ):
                    await conn.execute(
                        "INSERT INTO knowledge_chunks(tenant_id,job_id,document_id,document_version,"
                        "ordinal,start_char,end_char,content,content_sha256,keywords,search_tsv) "
                        "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,"
                        "setweight(to_tsvector('simple',%s),'A') "
                        "|| setweight(to_tsvector('simple',%s),'C') "
                        "|| array_to_tsvector(%s::text[]))",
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
                            list(chunk.keywords),
                            head_toks,
                            body_toks,
                            code_toks,
                        ),
                    )
            if job["indexing_technique"] == "high_quality":
                leaves: list[tuple[Chunk, Chunk | None]] = (
                    [(parent, child) for parent in batch for child in parent.child_chunks]
                    if config.mode == "parent_child"
                    else [(parent, None) for parent in batch]
                )
                for leaf_offset in range(0, len(leaves), BATCH_SIZE):
                    leaf_batch = leaves[leaf_offset : leaf_offset + BATCH_SIZE]
                    async with self.store.pool.connection() as conn:
                        resolved, _ = await embedding_settings(
                            conn,
                            self.settings,
                            job["embedding_model_id"],
                            job["embedding_model_version"],
                        )
                    # Never hold a DB connection or credential in a durable job during provider I/O.
                    vectors = await embed(
                        resolved, [(child or parent).text for parent, child in leaf_batch]
                    )
                    async with self.store.pool.connection() as conn, conn.transaction():
                        await self.check_current(conn, job)
                        await embedding_settings(
                            conn,
                            self.settings,
                            job["embedding_model_id"],
                            job["embedding_model_version"],
                        )
                        for (parent, child), vector in zip(leaf_batch, vectors, strict=True):
                            if child:
                                c_head, c_body, c_codes = build_search_tokens(child.text)
                                await conn.execute(
                                    "INSERT INTO knowledge_child_chunks(tenant_id,job_id,parent_ordinal,ordinal,start_char,end_char,content,keywords,embedding,search_tsv) "
                                    "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s::vector,"
                                    "setweight(to_tsvector('simple',%s),'A') "
                                    "|| setweight(to_tsvector('simple',%s),'C') "
                                    "|| array_to_tsvector(%s::text[]))",
                                    (
                                        job["tenant_id"],
                                        job["id"],
                                        parent.ordinal,
                                        child.ordinal,
                                        child.start,
                                        child.end,
                                        child.text,
                                        list(child.keywords),
                                        vector_literal(vector),
                                        c_head,
                                        c_body,
                                        c_codes,
                                    ),
                                )
                            else:
                                await conn.execute(
                                    "UPDATE knowledge_chunks SET embedding=%s::vector WHERE tenant_id=%s AND job_id=%s AND ordinal=%s",
                                    (
                                        vector_literal(vector),
                                        job["tenant_id"],
                                        job["id"],
                                        parent.ordinal,
                                    ),
                                )
            async with self.store.pool.connection() as conn, conn.transaction():
                await self.check_current(conn, job)
                await conn.execute(
                    "UPDATE knowledge_index_jobs SET completed_chunks=%s WHERE tenant_id=%s AND id=%s",
                    (offset + len(batch), job["tenant_id"], job["id"]),
                )
        async with self.store.pool.connection() as conn, conn.transaction():
            await self.check_current(conn, job)
            if job["indexing_technique"] == "high_quality":
                await embedding_settings(
                    conn, self.settings, job["embedding_model_id"], job["embedding_model_version"]
                )
            await conn.execute(
                "UPDATE knowledge_index_jobs SET status='succeeded',finished_at=now() "
                "WHERE tenant_id=%s AND id=%s",
                (job["tenant_id"], job["id"]),
            )
            await conn.execute(
                "UPDATE knowledge_documents SET active_index_job_id=%s,published_version=current_version,"
                "last_error=NULL,updated_at=now() "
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
