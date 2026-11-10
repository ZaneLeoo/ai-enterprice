"""Isolated PostgreSQL contracts for parent/child indexes, economical GIN and catalog models."""

import asyncio
import hashlib
import json
import logging
import os
import secrets
import subprocess
import sys
import time
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

import httpx
import psycopg
from alembic import command
from alembic.config import Config
from cryptography.fernet import Fernet
from eap_api.admin_auth import PBKDF_ROUNDS
from eap_api.config import get_settings
from eap_api.knowledge_config import ChunkingConfig
from eap_api.knowledge_context import runtime_ticket
from eap_api.knowledge_contract import KNOWLEDGE_TOOL_ID
from eap_api.knowledge_index import IndexWorker
from eap_api.knowledge_retrieval import KnowledgeScope, SearchInput, search
from eap_api.main import create_app
from eap_api.run_store import RunStore
from eap_api.store import Identity
from fastapi.testclient import TestClient
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from mcp.types import TextContent
from psycopg import sql
from sqlalchemy.engine import make_url

BASE = "/api/v1/admin/knowledge-bases"


async def parked(_self):
    await asyncio.Event().wait()


def main():
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    original = get_settings()
    url = make_url(original.database_url.get_secret_value())
    target = "eap_kb_modes_" + uuid4().hex
    admin_url = url.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    dsn = url.set(drivername="postgresql", database=target).render_as_string(hide_password=False)
    password, salt = secrets.token_urlsafe(24), secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF_ROUNDS).hex()
    child = None
    with psycopg.connect(admin_url, autocommit=True) as admin, TemporaryDirectory() as root:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ.update(
                EAP_ENVIRONMENT="test",
                EAP_CHAT_ENABLED="true",
                EAP_DATABASE_URL=url.set(database=target).render_as_string(hide_password=False),
                EAP_ADMIN_USERNAME="mode-admin",
                EAP_ADMIN_PASSWORD_HASH=f"pbkdf2-sha256${salt.hex()}${digest}",
                EAP_KNOWLEDGE_STORAGE_DIR=root,
                EAP_RESOURCE_KEY=Fernet.generate_key().decode(),
                EAP_KNOWLEDGE_MCP_ENABLED="true",
                EAP_EMBEDDING_API_KEY="",
                EAP_RERANK_API_KEY="",
                EAP_MODEL_ALLOWED_HOSTS="api.siliconflow.cn,api.deepseek.com,api.openai.com",
            )
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            calls = []
            expected_name = "Qwen/Qwen3-Embedding-4B"

            async def embed(settings, texts):
                assert settings.embedding_model == expected_name
                assert settings.embedding_api_key.get_secret_value() == "catalog-embedding-contract"
                assert settings.embedding_base_url == "https://api.siliconflow.cn/v1"
                calls.extend(texts)
                return [[1.0] + [0.0] * 1023 for _ in texts]

            async def rerank(settings, query, documents, model):
                assert settings.rerank_model == model == "Qwen/Qwen3-Reranker-4B"
                assert settings.rerank_api_key.get_secret_value() == "catalog-rerank-contract"
                assert all(len(text) <= 60 for text in documents)
                assert all("RESTRICTED-SECRET" not in text for text in documents)
                return [(index, 0.95 - index / 1000) for index in range(len(documents))]

            with patch.object(IndexWorker, "loop", parked), TestClient(create_app()) as client:

                def ok(response, status=200):
                    assert response.status_code == status, (response.status_code, response.json())
                    return response.json() if status != 204 else None

                ok(
                    client.post(
                        "/api/v1/admin/login", json={"username": "mode-admin", "password": password}
                    )
                )
                worker, store = client.app.state.index_worker, client.app.state.chat_store

                def create(body):
                    return ok(client.post(BASE, json=body), 201)

                def upload(base, text, title="索引合同", access="tenant"):
                    return ok(
                        client.post(
                            f"{BASE}/{base}/documents",
                            data={"title": title, "access_level": access},
                            files={"file": ("manual.md", text.encode(), "text/markdown")},
                        ),
                        201,
                    )

                def run():
                    assert client.portal.call(worker.run_next)

                def query(base, text="WO-2026-088", **overrides):
                    return ok(
                        client.post(f"{BASE}/{base}/search", json={"query": text, **overrides})
                    )

                def model(name, key):
                    return ok(
                        client.post(
                            "/api/v1/admin/models",
                            json={
                                "display_name": name,
                                "api_key": key,
                                "config": {
                                    "base_url": "https://api.siliconflow.cn/v1",
                                    "model_name": name,
                                },
                            },
                        ),
                        201,
                    )

                economic = create(
                    {
                        "name": "无密钥经济索引",
                        "indexing_technique": "economical",
                        "keyword_number": 8,
                        "retrieval_config": {
                            "search_method": "semantic",
                            "reranking_enable": True,
                            "reranking_mode": "reranking_model",
                        },
                    }
                )
                econ = economic["id"]
                text = "工单 WO-2026-088 核准初审与调账，设备 WMS-A03 需要现场复核。"
                preview = ok(client.post(f"{BASE}/{econ}/chunk-preview", json={"text": text}))
                with patch(
                    "eap_api.knowledge_index.embed",
                    side_effect=AssertionError("economical embeddings called"),
                ):
                    doc = upload(econ, text)
                    run()
                docpath = f"{BASE}/{econ}/documents/{doc['id']}"
                page = ok(client.get(docpath + "/chunks"))
                job = ok(client.get(docpath + "/index-jobs"))[0]
                assert (
                    job["status"] == "succeeded"
                    and job["indexing_technique"] == "economical"
                    and job["model"] == "inverted_index"
                )
                assert page["items"][0]["keywords"] == preview["items"][0]["keywords"]
                assert (
                    len(page["items"][0]["keywords"]) == 8 and not page["items"][0]["child_chunks"]
                )
                with psycopg.connect(dsn) as conn:
                    assert (
                        conn.execute(
                            "SELECT embedding FROM knowledge_chunks WHERE document_id=%s",
                            (doc["id"],),
                        ).fetchone()[0]
                        is None
                    )
                    assert (
                        conn.execute(
                            "SELECT count(*) FROM pg_indexes WHERE indexname='knowledge_keywords_gin'"
                        ).fetchone()[0]
                        == 1
                    )
                with (
                    patch(
                        "eap_api.knowledge_retrieval.embed",
                        side_effect=AssertionError("economical query embeddings called"),
                    ),
                    patch(
                        "eap_api.knowledge_retrieval.rerank",
                        side_effect=AssertionError("economical rerank called"),
                    ),
                ):
                    found = query(econ, search_method="hybrid", reranking_mode="reranking_model")
                    source = found["sources"][0]
                    assert (
                        source["keywords"] == page["items"][0]["keywords"]
                        and source["search_method"] == "inverted_index"
                    )
                    assert (
                        source["keyword_score"] == 1
                        and source["vector_score"] is None
                        and source["child_hits"] == []
                    )
                    assert not found["diagnostics"][0]["config"]["reranking_enable"]
                    assert query(econ, "WO-2026-0889")["no_answer"]
                assert (
                    client.post(
                        BASE,
                        json={
                            "name": "不兼容",
                            "indexing_technique": "economical",
                            "chunking_config": {"mode": "parent_child"},
                        },
                    ).status_code
                    == 422
                )
                assert (
                    client.put(
                        f"{BASE}/{econ}",
                        json={
                            "name": economic["name"],
                            "chunking_config": {"mode": "parent_child"},
                        },
                    ).status_code
                    == 422
                )
                ok(client.put(f"{BASE}/{econ}", json={"name": economic["name"]}))
                assert ok(client.get(f"{BASE}/{econ}"))["indexing_technique"] == "economical"
                print(
                    "PASS: no-key economical auto-index/query without external I/O, persisted keywords and GIN, mode validation and legacy PUT"
                )

                embedding = model(expected_name, "catalog-embedding-contract")
                ranking = model("Qwen/Qwen3-Reranker-4B", "catalog-rerank-contract")
                rules = ChunkingConfig(
                    mode="parent_child", parent_max_chunk_chars=240, child_max_chunk_chars=60
                ).model_dump()
                parent = create(
                    {
                        "name": "模型库父子索引",
                        "embedding_model_id": expected_name,
                        "chunking_config": rules,
                        "retrieval_config": {
                            "search_method": "hybrid",
                            "reranking_mode": "reranking_model",
                            "reranking_enable": True,
                            "reranking_model": ranking["config"]["model_name"],
                        },
                    }
                )
                kb = parent["id"]
                assert (
                    parent["embedding_model_id"] == embedding["id"]
                    and parent["retrieval_config"]["reranking_model_id"] == ranking["id"]
                )
                parent_text = (
                    "工单 WO-2026-088 由班组长复核。\n核准后才能调账，初审负责核对数据。\n" * 15
                ) + "完整父块结尾上下文。"
                preview = ok(
                    client.post(
                        f"{BASE}/{kb}/chunk-preview", json={"text": parent_text, "limit": 100}
                    )
                )
                pdoc = upload(kb, parent_text)
                ppath = f"{BASE}/{kb}/documents/{pdoc['id']}"
                queued = ok(client.get(ppath + "/index-jobs"))[0]
                assert (
                    queued["embedding_model_id"] == embedding["id"]
                    and queued["embedding_model_version"] == 1
                )
                # Model edits after enqueue must not change this job's embedding provider/version.
                changed = {**embedding["config"], "model_name": "changed-embedding-model"}
                ok(
                    client.put(
                        f"/api/v1/admin/models/{embedding['id']}",
                        json={"display_name": embedding["display_name"], "config": changed},
                    )
                )
                with patch("eap_api.knowledge_index.embed", embed):
                    run()
                chunks = ok(client.get(ppath + "/chunks?limit=100"))
                assert len(chunks["items"]) > 1 and all(
                    chunk["child_chunks"] for chunk in chunks["items"]
                )
                assert [chunk["content"] for chunk in preview["items"]] == [
                    chunk["content"] for chunk in chunks["items"]
                ]
                assert [chunk["child_chunks"] for chunk in preview["items"]] == [
                    chunk["child_chunks"] for chunk in chunks["items"]
                ]
                assert len(calls) == sum(len(chunk["child_chunks"]) for chunk in chunks["items"])
                assert all(len(text) <= 60 for text in calls)
                with psycopg.connect(dsn) as conn:
                    assert (
                        conn.execute(
                            "SELECT count(*) FROM knowledge_chunks WHERE document_id=%s AND embedding IS NOT NULL",
                            (pdoc["id"],),
                        ).fetchone()[0]
                        == 0
                    )
                    assert conn.execute(
                        "SELECT count(*) FROM knowledge_child_chunks WHERE job_id=%s",
                        (queued["id"],),
                    ).fetchone()[0] == len(calls)
                    assert (
                        conn.execute(
                            "SELECT encrypted_key FROM control_model_versions WHERE model_id=%s AND version=1",
                            (embedding["id"],),
                        ).fetchone()[0]
                        != b"catalog-embedding-contract"
                    )
                # Current model name changed: do not compare queries with the old model's vectors.
                with patch(
                    "eap_api.knowledge_retrieval.embed",
                    side_effect=AssertionError("incompatible vectors queried"),
                ):
                    assert query(kb)["no_answer"]
                ok(
                    client.put(
                        f"/api/v1/admin/models/{embedding['id']}",
                        json={
                            "display_name": embedding["display_name"],
                            "config": embedding["config"],
                        },
                    )
                )
                with (
                    patch("eap_api.knowledge_retrieval.embed", embed),
                    patch("eap_api.knowledge_retrieval.rerank", rerank),
                ):
                    found = query(kb)
                    assert found["diagnostics"][0]["reranking_applied"]
                    assert all(hit["content"] in parent_text for hit in found["sources"])
                    assert all(
                        hit["child_hits"]
                        and hit["score"] == max(child["score"] for child in hit["child_hits"])
                        for hit in found["sources"]
                    )
                    assert all(
                        hit["content"]
                        == next(
                            chunk["content"]
                            for chunk in chunks["items"]
                            if chunk["ordinal"] == hit["ordinal"]
                        )
                        for hit in found["sources"]
                    )
                    assert len(
                        {(hit["job_id"], hit["ordinal"]) for hit in found["sources"]}
                    ) == len(found["sources"])
                    lexical = query(kb, search_method="full_text", reranking_mode="weighted_score")
                    assert all(
                        hit["child_hits"] and hit["vector_score"] is None
                        for hit in lexical["sources"]
                    )
                for record in (parent, queued, found):
                    encoded = json.dumps(record)
                    assert (
                        "catalog-embedding-contract" not in encoded
                        and "catalog-rerank-contract" not in encoded
                        and "encrypted_key" not in encoded
                    )
                assert client.delete(f"/api/v1/admin/models/{embedding['id']}").status_code == 409
                assert client.delete(f"/api/v1/admin/models/{ranking['id']}").status_code == 409
                print(
                    "PASS: encrypted catalog binding by name/ID, pinned revision, child-only vectors/rerank, complete parent context and best-child aggregation"
                )

                # Disabled registry models must not silently switch to environment credentials.
                with psycopg.connect(dsn) as conn:
                    conn.execute(
                        "UPDATE control_models SET enabled=false WHERE id=%s", (embedding["id"],)
                    )
                assert client.post(f"{BASE}/{kb}/search", json={"query": "工单"}).status_code == 409
                assert (
                    client.post(
                        BASE, json={"name": "禁用绑定", "embedding_model_id": embedding["id"]}
                    ).status_code
                    == 409
                )
                with psycopg.connect(dsn) as conn:
                    conn.execute(
                        "UPDATE control_models SET enabled=true WHERE id=%s", (embedding["id"],)
                    )
                    conn.execute(
                        "UPDATE control_models SET enabled=false WHERE id=%s", (ranking["id"],)
                    )
                with (
                    patch("eap_api.knowledge_retrieval.embed", embed),
                    patch(
                        "eap_api.knowledge_retrieval.rerank",
                        side_effect=AssertionError("disabled reranker called"),
                    ),
                ):
                    fallback = query(kb)
                    assert (
                        fallback["sources"]
                        and fallback["diagnostics"][0]["fallback_reason"]
                        == "rerank_model_unavailable"
                    )
                with psycopg.connect(dsn) as conn:
                    conn.execute(
                        "UPDATE control_models SET enabled=true WHERE id=%s", (ranking["id"],)
                    )
                assert (
                    client.post(
                        BASE, json={"name": "不存在绑定", "embedding_model_id": "missing-id"}
                    ).status_code
                    == 422
                )
                assert (
                    client.post(
                        BASE,
                        json={
                            "name": "不存在精排绑定",
                            "retrieval_config": {"reranking_model_id": "missing-id"},
                        },
                    ).status_code
                    == 409
                )
                print(
                    "PASS: bound-model deletion restricted; disabled/missing explicit models fail closed with safe rerank diagnostics"
                )

                # Revocation during child embedding must discard partial children, preserve published parents.
                prior = chunks["job_id"]
                new = ok(client.post(ppath + "/index-jobs"), 202)

                async def disabled_during_embed(settings, texts):
                    with psycopg.connect(dsn) as conn:
                        conn.execute(
                            "UPDATE control_models SET enabled=false WHERE id=%s",
                            (embedding["id"],),
                        )
                    return await embed(settings, texts)

                with patch("eap_api.knowledge_index.embed", disabled_during_embed):
                    run()
                failed = ok(client.get(ppath + "/index-jobs"))[0]
                assert failed["id"] == new["id"] and failed["status"] == "failed"
                assert ok(client.get(ppath + "/chunks"))["job_id"] == prior
                with psycopg.connect(dsn) as conn:
                    assert (
                        conn.execute(
                            "SELECT count(*) FROM knowledge_child_chunks WHERE job_id=%s",
                            (new["id"],),
                        ).fetchone()[0]
                        == 0
                    )
                    assert (
                        conn.execute(
                            "SELECT count(*) FROM knowledge_chunks WHERE job_id=%s", (new["id"],)
                        ).fetchone()[0]
                        == 0
                    )
                    conn.execute(
                        "UPDATE control_models SET enabled=true WHERE id=%s", (embedding["id"],)
                    )
                retry = ok(client.post(ppath + f"/index-jobs/{new['id']}/retry"), 202)
                assert retry["embedding_model_version"] == new["embedding_model_version"]
                with patch("eap_api.knowledge_index.embed", embed):
                    run()
                assert ok(client.get(ppath + "/chunks"))["job_id"] == retry["id"]

                # Identical parent/child keys in another tenant must never join into this tenant.
                with psycopg.connect(dsn) as conn:
                    conn.execute(
                        "INSERT INTO identity_tenants(id,name) VALUES('foreign-enterprise','隔离企业')"
                    )
                    conn.execute(
                        "INSERT INTO knowledge_bases(tenant_id,id,name,chunking_config,retrieval_config) "
                        "SELECT 'foreign-enterprise',id,'其他企业父子资料',chunking_config, "
                        "jsonb_set(retrieval_config,'{reranking_enable}','false') "
                        "FROM knowledge_bases WHERE tenant_id='demo-enterprise' AND id=%s",
                        (kb,),
                    )
                    conn.execute(
                        "INSERT INTO knowledge_documents(tenant_id,id,knowledge_base_id,title,original_filename,media_type,size_bytes,storage_key,sha256,status,access_level) "
                        "SELECT 'foreign-enterprise',id,knowledge_base_id,'FOREIGN-PARENT-SECRET',original_filename,media_type,size_bytes,storage_key,sha256,status,'tenant' "
                        "FROM knowledge_documents WHERE tenant_id='demo-enterprise' AND id=%s",
                        (pdoc["id"],),
                    )
                    conn.execute(
                        "INSERT INTO knowledge_document_versions(tenant_id,document_id,version,media_type,size_bytes,storage_key,sha256,status) "
                        "SELECT 'foreign-enterprise',document_id,version,media_type,size_bytes,storage_key,sha256,status "
                        "FROM knowledge_document_versions WHERE tenant_id='demo-enterprise' AND document_id=%s",
                        (pdoc["id"],),
                    )
                    conn.execute(
                        "INSERT INTO knowledge_index_jobs(tenant_id,id,document_id,document_version,status,profile,model,dimensions,chunker,chunking_config) "
                        "SELECT 'foreign-enterprise',id,document_id,document_version,status,profile,model,dimensions,chunker,chunking_config "
                        "FROM knowledge_index_jobs WHERE tenant_id='demo-enterprise' AND id=%s",
                        (retry["id"],),
                    )
                    conn.execute(
                        "INSERT INTO knowledge_chunks(tenant_id,job_id,document_id,document_version,ordinal,start_char,end_char,content,content_sha256,keywords) "
                        "SELECT 'foreign-enterprise',job_id,document_id,document_version,ordinal,start_char,end_char,'FOREIGN-PARENT-SECRET WO-2026-088',content_sha256,keywords "
                        "FROM knowledge_chunks WHERE tenant_id='demo-enterprise' AND job_id=%s",
                        (retry["id"],),
                    )
                    conn.execute(
                        "INSERT INTO knowledge_child_chunks(tenant_id,job_id,parent_ordinal,ordinal,start_char,end_char,content,keywords,embedding) "
                        "SELECT 'foreign-enterprise',job_id,parent_ordinal,ordinal,start_char,end_char,'FOREIGN-CHILD-SECRET WO-2026-088',keywords,embedding "
                        "FROM knowledge_child_chunks WHERE tenant_id='demo-enterprise' AND job_id=%s",
                        (retry["id"],),
                    )
                    conn.execute(
                        "UPDATE knowledge_documents SET active_index_job_id=%s WHERE tenant_id='foreign-enterprise' AND id=%s",
                        (retry["id"], pdoc["id"]),
                    )

                async def foreign_scope():
                    return KnowledgeScope("foreign-enterprise", (kb,))

                with patch("eap_api.knowledge_retrieval.embed", embed):
                    local = query(kb, reranking_mode="weighted_score")
                    foreign = client.portal.call(
                        search,
                        store,
                        get_settings(),
                        SearchInput(query="WO-2026-088", search_method="full_text"),
                        foreign_scope,
                    )
                assert "FOREIGN-" not in json.dumps(local)
                assert foreign.sources and all(
                    "FOREIGN-PARENT-SECRET" in source.content
                    and source.child_hits
                    and all("FOREIGN-CHILD-SECRET" in child.content for child in source.child_hits)
                    for source in foreign.sources
                )
                print("PASS: colliding tenant/KB/document/job/parent/child IDs remain isolated")

                # Replace/delete on the second provider batch, after children have been persisted.
                for action in ("replace", "delete"):
                    racedoc = upload(kb, parent_text * 3, title=f"子块竞争-{action}")
                    racepath = f"{BASE}/{kb}/documents/{racedoc['id']}"
                    with patch("eap_api.knowledge_index.embed", embed):
                        run()
                    racejob = ok(client.post(racepath + "/index-jobs"), 202)
                    batches = 0

                    async def mutate_during_embed(
                        settings, texts, job_id=racejob["id"], change=action, path=racepath
                    ):
                        nonlocal batches
                        batches += 1
                        if batches == 2:
                            with psycopg.connect(dsn) as conn:
                                assert (
                                    conn.execute(
                                        "SELECT count(*) FROM knowledge_child_chunks WHERE tenant_id='demo-enterprise' AND job_id=%s",
                                        (job_id,),
                                    ).fetchone()[0]
                                    > 0
                                )
                            if change == "delete":
                                response = await asyncio.to_thread(client.delete, path)
                                assert response.status_code == 204
                            else:
                                response = await asyncio.to_thread(
                                    client.post,
                                    path + "/versions",
                                    data={"title": "新父块上下文", "expected_version": "1"},
                                    files={
                                        "file": (
                                            "replacement.md",
                                            "新工单 WO-2026-088 由主管复核。".encode(),
                                            "text/markdown",
                                        )
                                    },
                                )
                                assert response.status_code == 201
                        return await embed(settings, texts)

                    with patch("eap_api.knowledge_index.embed", mutate_during_embed):
                        run()
                    assert batches == 2
                    with psycopg.connect(dsn) as conn:
                        assert (
                            conn.execute(
                                "SELECT status FROM knowledge_index_jobs WHERE tenant_id='demo-enterprise' AND id=%s",
                                (racejob["id"],),
                            ).fetchone()[0]
                            == "cancelled"
                        )
                        assert (
                            conn.execute(
                                "SELECT count(*) FROM knowledge_child_chunks WHERE tenant_id='demo-enterprise' AND job_id=%s",
                                (racejob["id"],),
                            ).fetchone()[0]
                            == 0
                        )
                        assert (
                            conn.execute(
                                "SELECT count(*) FROM knowledge_chunks WHERE tenant_id='demo-enterprise' AND document_id=%s",
                                (racedoc["id"],),
                            ).fetchone()[0]
                            == 0
                        )
                    assert ok(client.get(racepath))["active_index_job_id"] is None
                    if action == "replace":
                        with patch("eap_api.knowledge_index.embed", embed):
                            run()
                        assert ok(client.get(racepath + "/chunks"))["document_version"] == 2
                        assert client.delete(racepath).status_code == 204
                    assert client.portal.call(worker.cleanup_deleted)
                print(
                    "PASS: replacement/deletion during child embedding cancels publication and cascades partial child cleanup"
                )

                restricted = upload(
                    kb, "RESTRICTED-SECRET 工单 WO-2026-088 应拒绝。", access="restricted"
                )
                with patch("eap_api.knowledge_index.embed", embed):
                    run()

                async def scope():
                    return KnowledgeScope(
                        "demo-enterprise", (kb,), Identity("demo-enterprise", "reader")
                    )

                async def revoke(settings, query_text, documents, model_name):
                    with psycopg.connect(dsn) as conn:
                        conn.execute(
                            "UPDATE knowledge_documents SET access_level='restricted' WHERE id=%s",
                            (pdoc["id"],),
                        )
                    return await rerank(settings, query_text, documents, model_name)

                with (
                    patch("eap_api.knowledge_retrieval.embed", embed),
                    patch("eap_api.knowledge_retrieval.rerank", revoke),
                ):
                    assert client.portal.call(
                        search, store, get_settings(), SearchInput(query="WO-2026-088"), scope
                    ).no_answer
                with psycopg.connect(dsn) as conn:
                    conn.execute(
                        "UPDATE knowledge_documents SET access_level='tenant' WHERE id=%s",
                        (pdoc["id"],),
                    )
                print(
                    "PASS: model disabled mid-embedding cleans partial children; retry pins revision; Rerank ACL revocation removes entire parent"
                )

                mcp_parent = kb
                if "--live" in sys.argv:
                    # Use catalog credentials exclusively: environment embeddings/rerank remain empty.
                    assert original.embedding_api_key.get_secret_value()
                    for item in (embedding, ranking):
                        ok(
                            client.put(
                                f"/api/v1/admin/models/{item['id']}",
                                json={
                                    "display_name": item["display_name"],
                                    "config": item["config"],
                                    "api_key": original.embedding_api_key.get_secret_value(),
                                },
                            )
                        )
                    live = create(
                        {
                            "name": "真实Qwen父子",
                            "embedding_model_id": embedding["id"],
                            "chunking_config": rules,
                            "retrieval_config": {
                                "search_method": "semantic",
                                "score_threshold_enabled": False,
                                "reranking_enable": True,
                                "reranking_mode": "reranking_model",
                                "reranking_model_id": ranking["id"],
                            },
                        }
                    )
                    live_doc = upload(live["id"], parent_text[:220])
                    run()
                    livepath = f"{BASE}/{live['id']}/documents/{live_doc['id']}"
                    live_job = ok(client.get(livepath + "/index-jobs"))[0]
                    assert live_job["status"] == "succeeded", live_job["error_code"]
                    live_result = query(live["id"])
                    assert (
                        live_result["sources"]
                        and live_result["diagnostics"][0]["reranking_applied"]
                    ), live_result["diagnostics"]
                    assert (
                        live_result["sources"][0]["child_hits"]
                        and live_result["sources"][0]["rerank_score"] is not None
                    )
                    print(
                        "PASS: real Qwen3 Embedding-4B + Reranker-4B from encrypted model catalog, environment keys empty, parent-context retrieval"
                    )
                    mcp_parent = live["id"]
                else:
                    # Offline child process uses lexical retrieval, never fake provider keys.
                    with psycopg.connect(dsn) as conn:
                        conn.execute(
                            "UPDATE knowledge_bases SET retrieval_config=jsonb_set( "
                            "jsonb_set(retrieval_config,'{search_method}','\"full_text\"'), "
                            "'{reranking_enable}','false') WHERE tenant_id='demo-enterprise' AND id=%s",
                            (kb,),
                        )

                # Real independent MCP + real governed runtime tickets use persisted KB defaults.
                agents = []
                for base_id in (econ, mcp_parent):
                    agent = ok(
                        client.post(
                            "/api/v1/admin/agents",
                            json={
                                "draft": {
                                    "name": "索引模式 MCP " + base_id,
                                    "model_id": embedding["id"],
                                    "tools": [{"id": KNOWLEDGE_TOOL_ID, "version": 1}],
                                    "knowledge_bases": [base_id],
                                }
                            },
                        ),
                        201,
                    )
                    ok(client.post(f"/api/v1/admin/agents/{agent['id']}/publish"), 201)
                    agents.append(agent)
                reader = ok(
                    client.post(
                        "/api/v1/admin/identity/users",
                        json={
                            "username": "mode-reader",
                            "display_name": "模式读者",
                            "password": password,
                        },
                    ),
                    201,
                )
                role = ok(
                    client.post(
                        "/api/v1/admin/identity/roles",
                        json={
                            "name": "索引模式读者",
                            "permissions": ["chat.use", "agent.use", "tool.use"],
                            "resources": [
                                *(
                                    {"resource_type": "agent", "resource_id": a["id"]}
                                    for a in agents
                                ),
                                {"resource_type": "tool", "resource_id": KNOWLEDGE_TOOL_ID},
                            ],
                        },
                    ),
                    201,
                )
                ok(
                    client.put(
                        f"/api/v1/admin/identity/users/{reader['id']}/roles",
                        json={"role_ids": [role["id"]]},
                    ),
                    204,
                )
                for base_id in (econ, mcp_parent):
                    ok(client.put(f"{BASE}/{base_id}/roles", json={"role_ids": [role["id"]]}))
                child = subprocess.Popen(
                    [sys.executable, "-m", "eap_api.mcp_knowledge"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    env={**os.environ, "MCP_HOST": "127.0.0.1"},
                )
                deadline = time.monotonic() + 15
                while True:
                    try:
                        if httpx.get("http://127.0.0.1:8011/healthz", timeout=1).status_code == 200:
                            break
                    except httpx.HTTPError:
                        pass
                    assert child.poll() is None and time.monotonic() < deadline, (
                        "test MCP startup failed"
                    )
                    time.sleep(0.1)

                async def mcp_query(agent_id):
                    identity = Identity("demo-enterprise", reader["id"])
                    session = await store.create_session(identity, "模式 MCP 合同", agent_id)
                    runs = RunStore(store)
                    active, _ = await runs.create(
                        session["id"],
                        identity,
                        "WO-2026-088",
                        uuid4().hex,
                        None,
                        {"agent_id": agent_id, "agent_version": 1},
                    )
                    assert await runs.start(active["id"])
                    async with (
                        streamable_http_client("http://127.0.0.1:8011/mcp") as streams,
                        ClientSession(*streams) as mcp,
                    ):
                        await mcp.initialize()
                        ticket = runtime_ticket(get_settings(), active["id"])
                        result = await mcp.call_tool(
                            "knowledge_search", {"query": "WO-2026-088", "context_token": ticket}
                        )
                        assert not result.is_error
                        raw = "".join(
                            part.text for part in result.content if isinstance(part, TextContent)
                        )
                        assert ticket not in raw
                        await runs.finish(active["id"], "succeeded")
                        return json.loads(raw)

                economic_mcp, parent_mcp = [client.portal.call(mcp_query, a["id"]) for a in agents]
                assert economic_mcp["sources"] and all(
                    s["search_method"] == "inverted_index"
                    and s["keywords"]
                    and s["vector_score"] is None
                    for s in economic_mcp["sources"]
                )
                assert parent_mcp["sources"] and all(s["child_hits"] for s in parent_mcp["sources"])
                assert "FOREIGN-" not in json.dumps(parent_mcp)
                if "--live" in sys.argv:
                    assert parent_mcp["diagnostics"][0]["reranking_applied"]
                print(
                    "PASS: independent MCP honors persisted economical/parent policies, runtime authorization and encrypted catalog providers"
                )

                assert client.delete(ppath).status_code == 204
                with psycopg.connect(dsn) as conn:
                    assert (
                        conn.execute(
                            "SELECT count(*) FROM knowledge_child_chunks WHERE tenant_id='demo-enterprise' AND job_id=%s",
                            (retry["id"],),
                        ).fetchone()[0]
                        == 0
                    )
                    assert (
                        conn.execute(
                            "SELECT count(*) FROM knowledge_child_chunks WHERE tenant_id='foreign-enterprise' AND job_id=%s",
                            (retry["id"],),
                        ).fetchone()[0]
                        > 0
                    )
                assert restricted["id"] != pdoc["id"]
                assert client.portal.call(worker.cleanup_deleted)

                # A crash can leave null vectors in a running general HQ job, too.
                general = create({"name": "通用索引回退", "embedding_model_id": embedding["id"]})
                general_text = "通用高质量索引中断前已发布上下文。"
                general_doc = upload(general["id"], general_text)
                general_path = f"{BASE}/{general['id']}/documents/{general_doc['id']}"
                with patch("eap_api.knowledge_index.embed", return_value=[[1.0] + [0.0] * 1023]):
                    run()
                published_general = ok(client.get(general_path + "/chunks"))["job_id"]
                interrupted_general = ok(client.post(general_path + "/index-jobs"), 202)
                with psycopg.connect(dsn) as conn:
                    conn.execute(
                        "UPDATE knowledge_index_jobs SET status='running' WHERE tenant_id='demo-enterprise' AND id=%s",
                        (interrupted_general["id"],),
                    )
                    conn.execute(
                        "INSERT INTO knowledge_chunks(tenant_id,job_id,document_id,document_version,ordinal,start_char,end_char,content,content_sha256) "
                        "VALUES('demo-enterprise',%s,%s,1,0,0,%s,%s,%s)",
                        (
                            interrupted_general["id"],
                            general_doc["id"],
                            len(general_text),
                            general_text,
                            hashlib.sha256(general_text.encode()).hexdigest(),
                        ),
                    )
                ok(
                    client.put(
                        f"{BASE}/{econ}",
                        json={
                            "name": economic["name"],
                            "retrieval_config": {"search_method": "inverted_index"},
                        },
                    )
                )

            # Test rollback with populated economical/parent indexes, preserving originals and general HQ vectors.
            command.downgrade(Config("alembic.ini"), "0020_knowledge_configuration")
            with psycopg.connect(dsn) as conn:
                assert (
                    conn.execute(
                        "SELECT active_index_job_id FROM knowledge_documents WHERE id=%s",
                        (doc["id"],),
                    ).fetchone()[0]
                    is None
                )
                assert conn.execute("SELECT count(*) FROM knowledge_documents").fetchone()[0] >= 3
                assert (
                    conn.execute(
                        "SELECT count(*) FROM knowledge_chunks WHERE embedding IS NULL"
                    ).fetchone()[0]
                    == 0
                )
                assert (
                    conn.execute(
                        "SELECT count(*) FROM knowledge_bases WHERE chunking_config->>'mode'='parent_child'"
                    ).fetchone()[0]
                    == 0
                )
                assert (
                    conn.execute(
                        "SELECT retrieval_config->>'search_method' FROM knowledge_bases WHERE tenant_id='demo-enterprise' AND id=%s",
                        (econ,),
                    ).fetchone()[0]
                    == "full_text"
                )
                assert (
                    conn.execute(
                        "SELECT active_index_job_id FROM knowledge_documents WHERE tenant_id='demo-enterprise' AND id=%s",
                        (general_doc["id"],),
                    ).fetchone()[0]
                    == published_general
                )
                assert (
                    conn.execute(
                        "SELECT count(*) FROM knowledge_chunks WHERE tenant_id='demo-enterprise' AND job_id=%s",
                        (published_general,),
                    ).fetchone()[0]
                    == 1
                )
                assert conn.execute(
                    "SELECT status,error_code FROM knowledge_index_jobs WHERE tenant_id='demo-enterprise' AND id=%s",
                    (interrupted_general["id"],),
                ).fetchone() == ("cancelled", "index_rebuild_required")
            command.upgrade(Config("alembic.ini"), "head")
            print(
                "PASS: populated mode rollback/re-upgrade preserves documents/ACL/models and explicitly invalidates incompatible derived indexes"
            )
        finally:
            if child:
                child.terminate()
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=10)
            assert target.startswith("eap_kb_modes_") and len(target) == 45
            admin.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


if __name__ == "__main__":
    main()
