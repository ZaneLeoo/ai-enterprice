"""Durable structured-document preparation and PostgreSQL publication on the single index loop."""

import asyncio
import hashlib
from typing import Any, cast

from psycopg.types.json import Jsonb

from eap_api.config import Settings
from eap_api.control_db import fetch_one
from eap_api.control_errors import ControlError
from eap_api.document_parsing import (
    ParsedElement,
    describe_document_images,
    merge_hybrid_pdf_elements,
    run_parse_subprocess,
    transcribe_scanned_pages,
)
from eap_api.embedding import (
    BATCH_SIZE,
    MAX_INPUT_CHARS,
    embed,
    require_embedding,
    vector_literal,
)
from eap_api.knowledge_config import ChunkingConfig
from eap_api.knowledge_engine import providers
from eap_api.knowledge_keyword import build_search_tokens, extract_keywords
from eap_api.knowledge_models import embedding_settings
from eap_api.knowledge_storage import KnowledgeStorage
from eap_api.knowledge_structure import document_markdown, split_document
from eap_api.knowledge_workflow import (
    KnowledgeParsedDocument,
    image_progress_key,
    prepare_directory,
)
from eap_api.store import ChatStore


class KnowledgeProcessingWorker:
    def __init__(self, store: ChatStore, settings: Settings) -> None:
        self.store, self.settings = store, settings

    async def recover(self) -> None:
        async with self.store.pool.connection() as conn, conn.transaction():
            await conn.execute(
                "UPDATE knowledge_processing_jobs SET status='queued',started_at=NULL "
                "WHERE status='running'"
            )
            await conn.execute(
                "UPDATE knowledge_index_jobs SET status='queued',started_at=NULL "
                "WHERE engine='postgres' AND status='running'"
            )

    async def run_next(self) -> bool:
        async with self.store.pool.connection() as conn, conn.transaction():
            job = await fetch_one(
                conn,
                "SELECT * FROM knowledge_processing_jobs WHERE status='queued' "
                "ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1",
            )
            if job is None:
                return False
            started = await fetch_one(
                conn,
                "UPDATE knowledge_processing_jobs SET status='running',started_at=now() "
                "WHERE id=%s RETURNING started_at",
                (job["id"],),
            )
            assert started is not None
            job["started_at"] = started["started_at"]
        try:
            async with asyncio.timeout(2400):
                if job["kind"] == "prepare":
                    await self.prepare(job)
                else:
                    await self.publish(job)
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 -- persist safe errors and keep the durable queue alive.
            message = (
                error.message
                if isinstance(error, ControlError)
                else "文档处理失败，请检查模型配置与处理服务后重试。"
            )
            async with self.store.pool.connection() as conn, conn.transaction():
                await conn.execute(
                    "UPDATE knowledge_processing_jobs SET status='failed',error_message=%s,finished_at=now() "
                    "WHERE id=%s AND status='running'",
                    (message, job["id"]),
                )
                await conn.execute(
                    "UPDATE knowledge_index_jobs SET status='failed',error_message=%s,finished_at=now() "
                    "WHERE id=%s AND status IN ('queued','running')",
                    (message, job["id"]),
                )
                await conn.execute(
                    "UPDATE knowledge_document_drafts SET status='failed',error_message=%s,updated_at=now() "
                    "WHERE tenant_id=%s AND document_id=%s AND document_version=%s AND status<>'deleted' "
                    "AND EXISTS(SELECT 1 FROM knowledge_processing_jobs WHERE id=%s AND status='failed')",
                    (
                        message,
                        job["tenant_id"],
                        job["document_id"],
                        job["document_version"],
                        job["id"],
                    ),
                )
        return True

    async def context(self, job: dict[str, Any]) -> dict[str, Any]:
        async with self.store.pool.connection() as conn:
            row = await fetch_one(
                conn,
                "SELECT d.*,k.enabled AS base_enabled,k.vision_model_id,"
                "k.embedding_model_id,k.chunking_config,k.keyword_number,"
                "v.storage_key AS version_storage_key,v.media_type,"
                "COALESCE(v.original_filename,d.original_filename) AS original_filename "
                "FROM knowledge_documents d JOIN knowledge_bases k "
                "ON k.tenant_id=d.tenant_id AND k.id=d.knowledge_base_id "
                "JOIN knowledge_document_versions v ON v.tenant_id=d.tenant_id AND v.document_id=d.id "
                "AND v.version=%s WHERE d.tenant_id=%s AND d.id=%s",
                (job["document_version"], job["tenant_id"], job["document_id"]),
            )
            if not row or not row["base_enabled"] or row["status"] == "deleted":
                raise ControlError(
                    409, "knowledge_processing_superseded", "文档已删除或知识库已停用。"
                )
            if row["current_version"] != job["document_version"]:
                raise ControlError(409, "knowledge_processing_superseded", "文档版本已变化。")
            if job["kind"] == "prepare":
                row["providers"] = await providers(
                    conn,
                    self.settings,
                    job["payload"].get("models", row),
                )
            else:
                row["providers"] = {}
        return row

    async def prepare(self, job: dict[str, Any]) -> None:
        document = await self.context(job)
        source_key = document["version_storage_key"]
        output_key = prepare_directory(source_key, job["id"])
        async with self.store.pool.connection() as conn:
            await conn.execute(
                "UPDATE knowledge_document_drafts SET status='processing',error_message=NULL,updated_at=now() "
                "WHERE tenant_id=%s AND document_id=%s AND document_version=%s",
                (job["tenant_id"], job["document_id"], job["document_version"]),
            )
        storage = KnowledgeStorage()
        source_path = storage.path_for(source_key)
        destination_path = storage.path_for(output_key)
        progress_key = image_progress_key(source_key, job["id"], str(job["started_at"].timestamp()))
        progress_path = storage.path_for(progress_key)
        vision_config = document["providers"].get("vision")

        result = await run_parse_subprocess(
            source_path,
            destination_path,
            document["media_type"],
            render_scanned_pages=bool(vision_config),
        )
        warnings: list[str] = list(result.get("warnings") or [])
        low_coverage_pages: list[int] = [
            int(p) for p in cast(list[Any], result.get("low_coverage_pages") or [])
        ]
        scanned_pages: list[dict[str, Any]] = list(result.get("scanned_pages") or [])
        assets: list[dict[str, Any]] = list(result.get("assets") or [])
        native_raw_elements: list[dict[str, Any]] = list(result.get("elements") or [])
        total_vision_tasks = (len(scanned_pages) + len(assets)) if vision_config else 0

        if low_coverage_pages and not vision_config:
            if not native_raw_elements:
                raise ControlError(
                    422,
                    "knowledge_vision_model_required",
                    "检测到扫描件 PDF，当前知识库未配置视觉模型，为保证表格与版面识别准确度，请先在知识库设置中配置视觉模型后重新解析。",
                )
            page_list = "、".join(str(p) for p in low_coverage_pages)
            warnings.append(
                f"检测到第 {page_list} 页为扫描页，当前知识库未配置视觉模型，已保留其余电子页正文与表格；如需识别扫描页内容，请先在知识库设置中配置视觉模型后重新解析。"
            )
        elif vision_config and scanned_pages:
            scanned_by_page, scan_warnings = await transcribe_scanned_pages(
                self.settings,
                vision_config,
                destination_path,
                scanned_pages,
                progress_path=progress_path,
                total_override=total_vision_tasks or None,
            )
            warnings.extend(scan_warnings)
            native_elements = [ParsedElement.model_validate(el) for el in native_raw_elements]
            merged_elements = merge_hybrid_pdf_elements(
                native_elements,
                scanned_by_page,
                page_count=int(result.get("page_count") or 0),
            )
            result["elements"] = [el.model_dump() for el in merged_elements]
            result["parser"] = "hybrid-pdfplumber-vlm" if native_elements else "pdf-vlm"

        if assets:
            image_warnings = await describe_document_images(
                self.settings,
                vision_config,
                destination_path,
                result.get("elements", []),
                assets,
                progress_path=progress_path,
                initial_completed=len(scanned_pages) if vision_config else 0,
                total_override=total_vision_tasks or None,
            )
            warnings.extend(image_warnings)

        result["warnings"] = warnings
        await self.context(job)
        if not result.get("elements"):
            raise ControlError(
                422,
                "document_no_text",
                "文档未解析出可检索内容，请确认原文件非空白页后重试。",
            )
        for asset in result["assets"]:
            asset["storage_key"] = output_key + "/" + asset.pop("filename")
        parsed = KnowledgeParsedDocument.model_validate(result)
        config = ChunkingConfig.model_validate(
            job["payload"].get("chunking_config")
            or {**document["chunking_config"], "max_chunk_chars": job["payload"]["max_chunk_chars"]}
        )
        parsed.markdown = document_markdown(parsed)
        parsed.chunking_config = config
        chunks = split_document(parsed, config)
        text = parsed.markdown
        extracted_key = output_key + "/extracted.txt"
        await KnowledgeStorage().write(extracted_key, text.encode("utf-8"))
        async with self.store.pool.connection() as conn, conn.transaction():
            current = await fetch_one(
                conn,
                "SELECT status,current_version FROM knowledge_documents "
                "WHERE tenant_id=%s AND id=%s FOR UPDATE",
                (job["tenant_id"], job["document_id"]),
            )
            if (
                not current
                or current["status"] == "deleted"
                or current["current_version"] != job["document_version"]
            ):
                raise ControlError(409, "knowledge_processing_superseded", "文档版本已变化。")
            await conn.execute(
                "UPDATE knowledge_document_drafts SET status='ready',parsed=%s,chunks=%s,"
                "revision=revision+1,error_message=NULL,updated_at=now() "
                "WHERE tenant_id=%s AND document_id=%s AND document_version=%s",
                (
                    Jsonb(parsed.model_dump()),
                    Jsonb([chunk.model_dump() for chunk in chunks]),
                    job["tenant_id"],
                    job["document_id"],
                    job["document_version"],
                ),
            )
            await conn.execute(
                "UPDATE knowledge_document_versions SET status='ready',extracted_storage_key=%s,"
                "extracted_char_count=%s,page_count=%s WHERE tenant_id=%s AND document_id=%s AND version=%s",
                (
                    extracted_key,
                    len(text),
                    result["page_count"],
                    job["tenant_id"],
                    job["document_id"],
                    job["document_version"],
                ),
            )
            await conn.execute(
                "UPDATE knowledge_documents SET status='ready',last_error=NULL,updated_at=now() "
                "WHERE tenant_id=%s AND id=%s",
                (job["tenant_id"], job["document_id"]),
            )
            await conn.execute(
                "UPDATE knowledge_processing_jobs SET status='succeeded',finished_at=now() WHERE id=%s",
                (job["id"],),
            )

    async def publish(self, job: dict[str, Any]) -> None:
        document = await self.context(job)
        raw_chunks = cast(list[dict[str, Any]], job["payload"].get("chunks") or [])
        if not raw_chunks:
            raise ControlError(422, "knowledge_chunks_invalid", "至少保留一个有效分段后再发布。")

        models_snapshot = cast(dict[str, Any], job["payload"].get("models") or {})
        embed_model_id = models_snapshot.get("embedding_model_id", document["embedding_model_id"])
        embed_model_version = models_snapshot.get("embedding_model_version")
        keyword_number = int(
            job["payload"].get("keyword_number") or document.get("keyword_number") or 10
        )

        async with self.store.pool.connection() as conn:
            await conn.execute(
                "UPDATE knowledge_index_jobs SET status='running',started_at=now(),completed_chunks=0 "
                "WHERE id=%s",
                (job["id"],),
            )
            resolved_embed, _ = await embedding_settings(
                conn, self.settings, embed_model_id, embed_model_version
            )
            require_embedding(resolved_embed)

        contents = [str(chunk["content"]) for chunk in raw_chunks]
        embed_inputs = [
            (
                f"{heading}\n{content}"
                if (heading := str(chunk.get("heading") or "").strip()) and heading not in content
                else content
            )
            for chunk, content in zip(raw_chunks, contents, strict=True)
        ]
        keywords = await asyncio.to_thread(extract_keywords, contents, keyword_number)
        search_tokens = await asyncio.to_thread(
            lambda: [
                build_search_tokens(str(chunk["content"]), str(chunk.get("heading") or ""))
                for chunk in raw_chunks
            ]
        )

        # Batch-embed chunks without holding DB connections during external HTTP I/O.
        vectors: list[list[float]] = []
        for offset in range(0, len(raw_chunks), BATCH_SIZE):
            batch_texts = [
                text[:MAX_INPUT_CHARS] for text in embed_inputs[offset : offset + BATCH_SIZE]
            ]
            async with self.store.pool.connection() as conn:
                resolved_embed, _ = await embedding_settings(
                    conn, self.settings, embed_model_id, embed_model_version
                )
                require_embedding(resolved_embed)
            batch_vectors = await embed(resolved_embed, batch_texts)
            vectors.extend(batch_vectors)
            async with self.store.pool.connection() as conn:
                await conn.execute(
                    "UPDATE knowledge_index_jobs SET completed_chunks=%s "
                    "WHERE tenant_id=%s AND id=%s AND status='running'",
                    (len(vectors), job["tenant_id"], job["id"]),
                )

        await self.context(job)
        async with self.store.pool.connection() as conn, conn.transaction():
            base = await fetch_one(
                conn,
                "SELECT enabled FROM knowledge_bases WHERE tenant_id=%s AND id=%s FOR SHARE",
                (job["tenant_id"], document["knowledge_base_id"]),
            )
            current = await fetch_one(
                conn,
                "SELECT status,current_version FROM knowledge_documents "
                "WHERE tenant_id=%s AND id=%s FOR UPDATE",
                (job["tenant_id"], document["id"]),
            )
            draft = await fetch_one(
                conn,
                "SELECT revision,status FROM knowledge_document_drafts "
                "WHERE tenant_id=%s AND document_id=%s AND document_version=%s FOR UPDATE",
                (job["tenant_id"], document["id"], job["document_version"]),
            )
            if (
                not base
                or not base["enabled"]
                or not current
                or current["status"] == "deleted"
                or current["current_version"] != job["document_version"]
                or not draft
                or draft["revision"] != job["payload"]["revision"]
                or draft["status"] != "publishing"
            ):
                raise ControlError(
                    409, "knowledge_publish_superseded", "草稿或发布状态已变化，请重新发布。"
                )

            await conn.execute(
                "DELETE FROM knowledge_chunks WHERE tenant_id=%s AND job_id=%s",
                (job["tenant_id"], job["id"]),
            )
            char_offset = 0
            for ordinal, (chunk, vector, kw, (head_toks, body_toks, code_toks)) in enumerate(
                zip(raw_chunks, vectors, keywords, search_tokens, strict=True)
            ):
                content = str(chunk["content"])
                await conn.execute(
                    "INSERT INTO knowledge_chunks(tenant_id,job_id,document_id,document_version,"
                    "ordinal,start_char,end_char,content,content_sha256,embedding,keywords,"
                    "search_tsv,source_metadata) "
                    "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::vector,%s,"
                    "setweight(to_tsvector('simple',%s),'A') "
                    "|| setweight(to_tsvector('simple',%s),'C') "
                    "|| array_to_tsvector(%s::text[]),%s)",
                    (
                        job["tenant_id"],
                        job["id"],
                        document["id"],
                        job["document_version"],
                        ordinal,
                        char_offset,
                        char_offset + len(content),
                        content,
                        hashlib.sha256(content.encode()).hexdigest(),
                        vector_literal(vector),
                        kw,
                        head_toks,
                        body_toks,
                        code_toks,
                        Jsonb({key: value for key, value in chunk.items() if key != "content"}),
                    ),
                )
                char_offset += len(content) + 2

            await conn.execute(
                "UPDATE knowledge_index_jobs SET status='succeeded',completed_chunks=chunk_count,"
                "finished_at=now() WHERE id=%s",
                (job["id"],),
            )
            await conn.execute(
                "UPDATE knowledge_documents SET active_index_job_id=%s,published_version=%s,"
                "status='ready',last_error=NULL,updated_at=now() WHERE tenant_id=%s AND id=%s",
                (job["id"], job["document_version"], job["tenant_id"], document["id"]),
            )
            await conn.execute(
                "DELETE FROM knowledge_chunks WHERE tenant_id=%s AND document_id=%s AND job_id<>%s",
                (job["tenant_id"], document["id"], job["id"]),
            )
            await conn.execute(
                "UPDATE knowledge_document_drafts SET status='published',error_message=NULL,updated_at=now() "
                "WHERE tenant_id=%s AND document_id=%s AND document_version=%s",
                (job["tenant_id"], document["id"], job["document_version"]),
            )
            await conn.execute(
                "UPDATE knowledge_processing_jobs SET status='succeeded',finished_at=now() WHERE id=%s",
                (job["id"],),
            )

    async def cleanup_document(self, _document: dict[str, Any]) -> None:
        """PostgreSQL chunks are removed on delete; no external RAG service cleanup is needed."""
        return
