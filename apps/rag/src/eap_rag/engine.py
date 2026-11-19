"""Immutable LightRAG releases with an EAP-owned source map."""

import asyncio
import hashlib
import json
import logging
import os
import re
import shutil
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from lightrag import LightRAG, QueryParam
from lightrag.namespace import CONFIG_JSON_FILE_NAME
from lightrag.utils import EmbeddingFunc, sanitize_text_for_encoding
from lightrag.utils_pipeline import make_custom_chunk_id

from eap_rag.models import ModelClient, ModelResponseError

RELEASE_LOCKS: dict[str, asyncio.Lock] = {}
ROOT = Path(os.environ.get("EAP_RAG_STORAGE_DIR", "/var/lib/eap/rag")).resolve()
ALLOWED_HOSTS = set(os.environ.get("EAP_MODEL_ALLOWED_HOSTS", "").split(","))
logging.getLogger("lightrag").disabled = True
logging.getLogger("nano-vectordb").setLevel(logging.WARNING)


def release_lock(path: Path) -> asyncio.Lock:
    return RELEASE_LOCKS.setdefault(str(path), asyncio.Lock())


def release_dir(tenant: str, base: str, release: str) -> Path:
    if any(not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value) for value in (tenant, base, release)):
        raise ValueError("知识索引标识无效。")
    target = (ROOT / tenant / base / release).resolve()
    if not target.is_relative_to(ROOT):
        raise ValueError("索引路径无效。")
    return target


@asynccontextmanager
async def open_engine(
    path: Path,
    release: str,
    providers: dict[str, Any],
    model_errors: list[ModelResponseError] | None = None,
):
    text = ModelClient(providers["analysis"], ALLOWED_HOSTS)
    embedding = ModelClient(providers["embedding"], ALLOWED_HOSTS)

    async def complete(prompt, system_prompt=None, history_messages=None, **kwargs):
        try:
            return await text.complete(prompt, system_prompt, history_messages, **kwargs)
        except ModelResponseError as error:
            if model_errors is not None:
                model_errors.append(error)
            # LightRAG reconstructs callback exceptions with a chunk prefix.
            # Keep the typed cause above and let the SDK annotate a plain error.
            raise ValueError(str(error)) from error

    async def embed(texts, **kwargs):
        return await embedding.embed(texts, **kwargs)

    core = LightRAG(
        working_dir=str(path / "storage"),
        workspace=release,
        llm_model_func=complete,
        llm_model_name=providers["analysis"]["model"],
        embedding_func=EmbeddingFunc(
            embedding_dim=1024,
            max_token_size=8192,
            model_name=providers["embedding"]["model"],
            func=embed,
        ),
        entity_extract_max_gleaning=0,
        llm_model_max_async=2,
        embedding_func_max_async=2,
        embedding_batch_num=8,
        addon_params={"language": "Chinese"},
    )
    try:
        await core.initialize_storages()
        yield core
    finally:
        await core.finalize_storages()
        await text.close()
        await embedding.close()


async def build_release(payload: dict[str, Any]) -> dict[str, Any]:
    tenant, base, release = (
        payload["tenant_id"],
        payload["knowledge_base_id"],
        payload["release_id"],
    )
    target = release_dir(tenant, base, release)
    async with release_lock(target):
        manifest_file = target / "manifest.json"
        plan_file = target / "build.json"
        fingerprint = hashlib.sha256(
            json.dumps(
                {
                    key: payload.get(key)
                    for key in ("profile", "parent_release_id", "document", "remove_document_id")
                },
                sort_keys=True,
                ensure_ascii=False,
            ).encode()
        ).hexdigest()
        if manifest_file.is_file():
            plan = json.loads(plan_file.read_text(encoding="utf-8"))
            if plan["fingerprint"] != fingerprint:
                raise ValueError("索引任务重试内容与原任务不一致。")
            return json.loads(manifest_file.read_text(encoding="utf-8"))
        if target.exists() and not plan_file.exists():
            # No SDK instance opens this directory until the copy plan is durable.
            assert target.is_relative_to(ROOT) and target != ROOT
            await asyncio.to_thread(shutil.rmtree, target)
        target.mkdir(parents=True, exist_ok=True)
        manifest: dict[str, Any] = {
            "release_id": release,
            "profile": payload["profile"],
            "sources": {},
            "documents": {},
        }
        parent_id = payload.get("parent_release_id")
        if plan_file.is_file():
            plan = json.loads(plan_file.read_text(encoding="utf-8"))
            if plan["fingerprint"] != fingerprint:
                raise ValueError("索引任务重试内容与原任务不一致。")
            manifest = plan["manifest"]
        elif parent_id:
            parent = release_dir(tenant, base, parent_id)
            async with release_lock(parent):
                previous = json.loads((parent / "manifest.json").read_text(encoding="utf-8"))
                if previous["profile"] == payload["profile"]:
                    await asyncio.to_thread(
                        shutil.copytree,
                        parent / "storage" / parent_id,
                        target / "storage" / release,
                        # The SDK creates a fresh configuration identity for this
                        # release's workspace. Only business data is cloned.
                        ignore=shutil.ignore_patterns("*.lock", CONFIG_JSON_FILE_NAME),
                    )
                    manifest["sources"] = previous["sources"]
                    manifest["documents"] = previous["documents"]
        if not plan_file.is_file():
            temporary_plan = plan_file.with_suffix(".tmp")
            temporary_plan.write_text(
                json.dumps(
                    {
                        "fingerprint": fingerprint,
                        "manifest": manifest,
                        "document_id": (payload.get("document") or {}).get("document_id"),
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            temporary_plan.replace(plan_file)
        document = payload.get("document")
        remove_id = payload.get("remove_document_id") or (
            document["document_id"] if document else None
        )
        model_errors: list[ModelResponseError] = []
        async with open_engine(target, release, payload["providers"], model_errors) as core:
            if remove_id and remove_id in manifest["documents"]:
                await core.adelete_by_doc_id("doc-" + remove_id, delete_llm_cache=True)
                if await core.doc_status.get_by_id("doc-" + remove_id):
                    raise ValueError("旧文档索引清理未完成。")
                manifest["documents"].pop(remove_id)
                manifest["sources"] = {
                    key: value
                    for key, value in manifest["sources"].items()
                    if value["document_id"] != remove_id
                }
            if document:
                document_id = document["document_id"]
                doc_key = "doc-" + document_id
                texts = []
                for ordinal, chunk in enumerate(document["chunks"]):
                    text = (
                        f"文档 {document['title']}\n"
                        f"章节 {chunk.get('heading', '')}\n"
                        f"物理页码 {','.join(map(str, chunk.get('pages', [])))}\n"
                        f"片段 {ordinal + 1}\n{chunk['content']}"
                    )
                    texts.append(text)
                    manifest["sources"][
                        make_custom_chunk_id(doc_key, sanitize_text_for_encoding(text))
                    ] = {
                        "document_id": document_id,
                        "job_id": document["job_id"],
                        "ordinal": ordinal,
                    }
                try:
                    await core.ainsert_custom_chunks("\n\n".join(texts), texts, doc_id=doc_key)
                except ValueError as error:
                    if model_errors:
                        raise model_errors[0] from error
                    raise
                status = await core.doc_status.get_by_id(doc_key)
                source_ids = {
                    chunk_id
                    for chunk_id, source in manifest["sources"].items()
                    if source["document_id"] == document_id
                }
                if (
                    not status
                    or status.get("status") != "processed"
                    or set(status.get("chunks_list", [])) != source_ids
                ):
                    if model_errors:
                        raise model_errors[0]
                    raise ValueError("知识索引未完整生成。")
                manifest["documents"][document_id] = document["job_id"]
        # Written after finalize_storages, so publication never observes partial stores.
        temporary = manifest_file.with_suffix(".tmp")
        temporary.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
        temporary.replace(manifest_file)
        return manifest


async def search_release(payload: dict[str, Any]) -> list[dict[str, Any]]:
    release = payload["release_id"]
    target = release_dir(payload["tenant_id"], payload["knowledge_base_id"], release)
    async with release_lock(target):
        manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
        if manifest["profile"] != payload["profile"]:
            raise ValueError("索引模型配置与查询不匹配，请重建索引。")
        async with open_engine(target, release, payload["providers"]) as core:
            response = await core.aquery_data(
                payload["query"],
                QueryParam(
                    mode="naive" if payload.get("search_method") == "semantic" else "mix",
                    top_k=15,
                    chunk_top_k=payload.get("top_k", 10),
                    max_total_tokens=9000,
                    enable_rerank=False,
                ),
            )
            result = []
            for chunk in response.get("data", {}).get("chunks", []):
                chunk_id = chunk["chunk_id"]
                source = manifest["sources"].get(chunk_id)
                if source is None:
                    stored = await core.text_chunks.get_by_id(chunk_id)
                    if stored:
                        doc_key = stored.get("full_doc_id", "")
                        document_id = doc_key.removeprefix("doc-")
                        job_id = manifest["documents"].get(document_id)
                        ordinal = stored.get("chunk_order_index")
                        if (
                            doc_key == "doc-" + document_id
                            and job_id
                            and type(ordinal) is int
                            and ordinal >= 0
                            and make_custom_chunk_id(doc_key, stored["content"]) == chunk_id
                        ):
                            source = {
                                "document_id": document_id,
                                "job_id": job_id,
                                "ordinal": ordinal,
                            }
                if source and source not in result:
                    result.append(source)
        return result


async def purge_document(payload: dict[str, Any]) -> dict[str, int]:
    active = release_dir(
        payload["tenant_id"], payload["knowledge_base_id"], payload["active_release_id"]
    )
    count = 0
    async with release_lock(active):
        active_manifest = json.loads((active / "manifest.json").read_text(encoding="utf-8"))
        if payload["document_id"] in active_manifest["documents"]:
            raise ValueError("当前索引仍包含待删除文档。")
        for candidate in active.parent.iterdir():
            manifest_file = candidate / "manifest.json"
            plan_file = candidate / "build.json"
            if candidate == active or not candidate.is_dir():
                continue
            plan = json.loads(plan_file.read_text(encoding="utf-8")) if plan_file.is_file() else {}
            manifest = (
                json.loads(manifest_file.read_text(encoding="utf-8"))
                if manifest_file.is_file()
                else plan.get("manifest", {})
            )
            if (
                payload["document_id"] in manifest.get("documents", {})
                or plan.get("document_id") == payload["document_id"]
            ):
                resolved = candidate.resolve()
                assert resolved.is_relative_to(ROOT) and resolved != ROOT
                async with release_lock(resolved):
                    await asyncio.to_thread(shutil.rmtree, resolved)
                    count += 1
    return {"removed_releases": count}
