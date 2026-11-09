"""Isolated real PG contracts for chunk configuration, lexical/hybrid search and rerank races.

Offline vectors/rerank are explicitly simulated; --live additionally probes configured providers.
"""

import asyncio
import hashlib
import logging
import os
import secrets
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

import psycopg
from alembic import command
from alembic.config import Config
from eap_api.admin_auth import PBKDF_ROUNDS
from eap_api.config import get_settings
from eap_api.knowledge_config import ChunkingConfig, RetrievalConfig
from eap_api.knowledge_index import IndexWorker
from eap_api.knowledge_retrieval import KnowledgeScope, SearchInput, search
from eap_api.main import create_app
from eap_api.store import Identity
from fastapi.testclient import TestClient
from psycopg import sql
from sqlalchemy.engine import make_url

BASE = "/api/v1/admin/knowledge-bases"


async def parked(_self):
    await asyncio.Event().wait()


async def fixed(_settings, texts):
    return [[1.0] + [0.0] * 1023 for _ in texts]


def main():
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    original = get_settings()
    url = make_url(original.database_url.get_secret_value())
    target = "eap_kb_workbench_" + uuid4().hex
    admin_url = url.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    dsn = url.set(drivername="postgresql", database=target).render_as_string(hide_password=False)
    password, salt = secrets.token_urlsafe(24), secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF_ROUNDS).hex()
    with psycopg.connect(admin_url, autocommit=True) as admin, TemporaryDirectory() as root:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ.update(
                EAP_ENVIRONMENT="test",
                EAP_CHAT_ENABLED="true",
                EAP_DATABASE_URL=url.set(database=target).render_as_string(hide_password=False),
                EAP_KNOWLEDGE_STORAGE_DIR=root,
                EAP_ADMIN_USERNAME="workbench-admin",
                EAP_ADMIN_PASSWORD_HASH=f"pbkdf2-sha256${salt.hex()}${digest}",
                EAP_EMBEDDING_API_KEY="offline-only",
                EAP_RERANK_API_KEY="",
            )
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "0019_governance_quotas")
            with psycopg.connect(dsn) as conn:
                conn.execute(
                    "INSERT INTO knowledge_bases(tenant_id,id,name) VALUES('demo-enterprise','legacy-kb','旧知识库')"
                )
            command.upgrade(Config("alembic.ini"), "head")
            with psycopg.connect(dsn) as conn:
                config = conn.execute(
                    "SELECT chunking_config,retrieval_config FROM knowledge_bases WHERE id='legacy-kb'"
                ).fetchone()
                assert config == (ChunkingConfig().model_dump(), RetrievalConfig().model_dump())
            command.downgrade(Config("alembic.ini"), "0019_governance_quotas")
            command.upgrade(Config("alembic.ini"), "head")
            print("PASS: legacy KB migration defaults and reversible upgrade preserve rows")

            with (
                patch.object(IndexWorker, "loop", parked),
                patch("eap_api.knowledge_index.embed", fixed),
                TestClient(create_app()) as client,
            ):

                def ok(response, status=200):
                    assert response.status_code == status, (response.status_code, response.json())
                    return response.json() if status != 204 else None

                assert (
                    client.post(BASE + "/missing/chunk-preview", json={"text": "示例"}).status_code
                    == 401
                )
                ok(
                    client.post(
                        "/api/v1/admin/login",
                        json={"username": "workbench-admin", "password": password},
                    )
                )
                rules = ChunkingConfig(
                    max_chunk_chars=160, chunk_overlap=30, remove_urls_emails=True
                ).model_dump()
                lexical = RetrievalConfig(
                    search_method="full_text", top_k=7, score_threshold=0.2
                ).model_dump()
                kb = ok(
                    client.post(
                        BASE,
                        json={
                            "name": "工作台合同",
                            "chunking_config": rules,
                            "retrieval_config": lexical,
                        },
                    ),
                    201,
                )["id"]
                other = ok(
                    client.post(BASE, json={"name": "另一资料库", "retrieval_config": lexical}), 201
                )["id"]
                path = f"{BASE}/{kb}"
                endpoint = path + "/documents"
                worker = client.app.state.index_worker
                store = client.app.state.chat_store

                def upload(text, title="设备流程", access="tenant", base=kb):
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

                def find(query, **overrides):
                    return ok(client.post(path + "/search", json={"query": query, **overrides}))

                text = (
                    "设备 CNC-2048 的更换流程，工单 WO-2026-001 由班组长复核。\n\n"
                    + "检查设备状态并核对报工数量。" * 15
                    + "\n\n"
                ) * 3
                text += "\n联系  reader@example.com   参考 https://example.org/manual"
                preview = ok(
                    client.post(path + "/chunk-preview", json={"text": text, "limit": 100})
                )
                assert preview["total_chunks"] > 3 and all(
                    "example" not in c["content"] for c in preview["items"]
                )
                doc = upload(text)
                docpath = f"{endpoint}/{doc['id']}"
                initial_job = ok(client.get(docpath + "/index-jobs"))[0]
                ok(
                    client.put(
                        path,
                        json={
                            "name": "工作台合同",
                            "chunking_config": {"max_chunk_chars": 240, "chunk_overlap": 20},
                        },
                    )
                )
                assert ok(client.get(path))["retrieval_config"] == lexical
                run()
                page = ok(client.get(docpath + "/chunks?limit=100"))
                assert page["job_id"] == initial_job["id"] and page["chunking_config"] == rules
                assert page["total"] == preview["total_chunks"]
                assert [c["content"] for c in page["items"]] == [
                    c["content"] for c in preview["items"]
                ]
                assert all(
                    len(c["content_sha256"]) == 64 and c["char_count"] == len(c["content"])
                    for c in page["items"]
                )
                assert (
                    ok(client.get(docpath + "/chunks?offset=1&limit=1"))["items"]
                    == page["items"][1:2]
                )
                filtered = ok(client.get(docpath + "/chunks", params={"keyword": "CNC-2048"}))
                assert 0 < filtered["total"] < page["total"]
                assert ok(client.get(docpath + "/chunks?keyword=%25"))["total"] == 0
                assert ok(client.get(docpath + "/chunks?offset=999"))["total"] == page["total"]
                assert client.get(f"{BASE}/{other}/documents/{doc['id']}/chunks").status_code == 404
                assert (
                    client.post(
                        f"{BASE}/{other}/chunk-preview", json={"document_id": doc["id"]}
                    ).status_code
                    == 404
                )
                for body in (
                    {},
                    {"text": "x", "document_id": doc["id"]},
                    {
                        "text": "x",
                        "chunking_config": {"max_chunk_chars": 100, "chunk_overlap": 100},
                    },
                ):
                    assert client.post(path + "/chunk-preview", json=body).status_code == 422
                document_preview = ok(
                    client.post(
                        path + "/chunk-preview",
                        json={"document_id": doc["id"], "chunking_config": rules, "limit": 100},
                    )
                )
                assert (
                    document_preview["items"] == preview["items"]
                    and document_preview["document_version"] == 1
                )
                new_job = ok(client.post(docpath + "/index-jobs"), 202)
                assert ok(client.get(docpath + "/chunks"))["job_id"] == initial_job["id"]
                run()
                assert ok(client.get(docpath + "/chunks"))["job_id"] == new_job["id"]
                print(
                    "PASS: configurable preview/index parity, immutable job snapshot, active-only paging and atomic rebuild"
                )

                with patch(
                    "eap_api.knowledge_retrieval.embed",
                    side_effect=AssertionError("full_text must not call embeddings"),
                ):
                    assert find("CNC-2048")["sources"][0]["keyword_score"] == 1
                    assert find("CNC-204")["no_answer"]
                    assert find("更换流程")["sources"]
                    assert find("totally-missing-code")["no_answer"]
                    assert find("CNC-2048")["diagnostics"][0]["config"]["top_k"] == 7

                # Query embeddings may be unconfigured or changed for lexical-only retrieval.
                async def scope():
                    return KnowledgeScope("demo-enterprise", (kb,))

                settings = get_settings().model_copy(update={"embedding_model": "changed-model"})
                assert client.portal.call(
                    search, store, settings, SearchInput(query="CNC-2048"), scope
                ).sources

                # More than semantic top-N decoys ensure hybrid really unions the keyword branch.
                for index in range(18):
                    upload(f"通用规范 {index}：没有该设备编码。", f"向量候选 {index}")
                    run()
                special = upload(
                    "工单 UNIQUE-2048-Z 的处理规则：先执行班组长复核。", "完整编码命中"
                )
                specialpath = f"{endpoint}/{special['id']}"
                run()
                with psycopg.connect(dsn) as conn:
                    conn.execute(
                        "UPDATE knowledge_chunks SET embedding=%s::vector WHERE document_id=%s",
                        ("[0,1," + ",".join(["0"] * 1022) + "]", special["id"]),
                    )
                with patch("eap_api.knowledge_retrieval.embed", fixed):
                    semantic = find("UNIQUE-2048-Z", search_method="semantic", top_k=1)
                    assert semantic["sources"][0]["document_id"] != special["id"]
                    hybrid = find(
                        "UNIQUE-2048-Z",
                        search_method="hybrid",
                        top_k=1,
                        vector_weight=0.2,
                        keyword_weight=0.8,
                    )
                    hit = hybrid["sources"][0]
                    assert (
                        hit["document_id"] == special["id"]
                        and hit["vector_score"] == 0
                        and hit["keyword_score"] == 1
                        and hit["score"] == 0.8
                    )
                print(
                    "PASS: full_text without provider/profile dependency, Chinese terms, exact codes and independent hybrid candidate union"
                )

                fallback = find("UNIQUE-2048-Z", reranking_mode="reranking_model")
                assert fallback["sources"][0]["document_id"] == special["id"]
                assert fallback["diagnostics"][0]["fallback_reason"] == "rerank_not_configured"

                async def ranking(_settings, _query, documents, _model):
                    return [(index, 0.91 - index / 100) for index in range(len(documents))]

                with patch("eap_api.knowledge_retrieval.rerank", ranking):
                    reranked = find("UNIQUE-2048-Z", reranking_mode="reranking_model")
                assert (
                    reranked["sources"][0]["score"]
                    == reranked["sources"][0]["rerank_score"]
                    == 0.91
                )
                assert reranked["diagnostics"][0]["reranking_applied"]

                secret = upload(
                    "UNIQUE-2048-Z 机密信息 SECRET-NEVER-SEND", "私密资料", "restricted"
                )
                run()

                async def reader_scope():
                    return KnowledgeScope(
                        "demo-enterprise", (kb,), Identity("demo-enterprise", "contract-reader")
                    )

                async def revoke_during_rerank(settings, query, documents, model):
                    assert all("SECRET-NEVER-SEND" not in content for content in documents)
                    with psycopg.connect(dsn) as conn:
                        conn.execute(
                            "UPDATE knowledge_documents SET access_level='restricted' WHERE id=%s",
                            (special["id"],),
                        )
                    return await ranking(settings, query, documents, model)

                request = SearchInput(query="UNIQUE-2048-Z", reranking_mode="reranking_model")
                with patch("eap_api.knowledge_retrieval.rerank", revoke_during_rerank):
                    assert client.portal.call(
                        search, store, get_settings(), request, reader_scope
                    ).no_answer
                with psycopg.connect(dsn) as conn:
                    conn.execute(
                        "UPDATE knowledge_documents SET access_level='tenant' WHERE id=%s",
                        (special["id"],),
                    )
                calls = 0

                async def revoke_before_rerank():
                    nonlocal calls
                    calls += 1
                    if calls == 3:
                        with psycopg.connect(dsn) as conn:
                            conn.execute(
                                "UPDATE knowledge_documents SET access_level='restricted' WHERE id=%s",
                                (special["id"],),
                            )
                    return await reader_scope()

                with patch(
                    "eap_api.knowledge_retrieval.rerank",
                    side_effect=AssertionError("revoked content sent to reranker"),
                ):
                    assert client.portal.call(
                        search, store, get_settings(), request, revoke_before_rerank
                    ).no_answer
                with psycopg.connect(dsn) as conn:
                    conn.execute(
                        "UPDATE knowledge_documents SET access_level='tenant' WHERE id=%s",
                        (special["id"],),
                    )

                async def replace_during_rerank(settings, query, documents, model):
                    updated = await asyncio.to_thread(
                        client.post,
                        specialpath + "/versions",
                        data={"title": "新编码规则", "expected_version": "1"},
                        files={
                            "file": (
                                "manual.md",
                                "UNIQUE-2048-Z 新版本由质量主管复核。".encode(),
                                "text/markdown",
                            )
                        },
                    )
                    ok(updated, 201)
                    assert await worker.run_next()
                    return await ranking(settings, query, documents, model)

                with patch("eap_api.knowledge_retrieval.rerank", replace_during_rerank):
                    assert client.portal.call(
                        search, store, get_settings(), request, reader_scope
                    ).no_answer
                print(
                    "PASS: Rerank explicit fallback/scores; restricted chunks excluded; revocation before/after I/O and version races denied"
                )

                upload("UNIQUE-2048-Z 第二知识库独立配置。", base=other)
                run()
                ok(
                    client.put(
                        path,
                        json={"name": "工作台合同", "retrieval_config": {**lexical, "top_k": 1}},
                    )
                )

                async def multiple():
                    return KnowledgeScope(
                        "demo-enterprise",
                        (kb, other),
                        Identity("demo-enterprise", "contract-reader"),
                    )

                with patch(
                    "eap_api.knowledge_retrieval.embed",
                    side_effect=AssertionError("persisted full_text ignored"),
                ):
                    multi = client.portal.call(
                        search, store, get_settings(), SearchInput(query="UNIQUE-2048-Z"), multiple
                    )
                    assert {source.knowledge_base_id for source in multi.sources} == {kb, other}
                    assert (
                        next(d for d in multi.diagnostics if d.knowledge_base_id == kb).config.top_k
                        == 1
                    )
                    assert all(d.config.search_method == "full_text" for d in multi.diagnostics)
                assert client.delete(specialpath).status_code == 204
                assert client.get(specialpath + "/chunks").status_code == 404
                assert secret["id"] != special["id"]
                print(
                    "PASS: per-KB persisted policies share Agent search path; cross-base rank merge and deleted chunk access denied"
                )

                if "--live" in sys.argv:
                    from eap_api.embedding import embed
                    from eap_api.knowledge_rerank import rerank

                    assert client.portal.call(
                        embed, original, ["设备 CNC-2048 的更换流程由班组长复核。"]
                    )
                    ranked = client.portal.call(
                        rerank,
                        original,
                        "设备更换由谁复核",
                        ["设备更换由班组长复核。", "办公用品采购每月结算。"],
                        None,
                    )
                    assert ranked[0][0] == 0 and ranked[0][1] > ranked[1][1]
                    actual = client.portal.call(
                        search,
                        store,
                        original,
                        SearchInput(
                            query="UNIQUE-2048-Z",
                            reranking_mode="reranking_model",
                            score_threshold_enabled=False,
                        ),
                        multiple,
                    )
                    assert actual.sources and all(
                        source.rerank_score is not None for source in actual.sources
                    )
                    assert any(d.reranking_applied for d in actual.diagnostics)
                    print(
                        "PASS: real configured Qwen embedding and /rerank provider response, relevant document ranked first"
                    )
        finally:
            assert target.startswith("eap_kb_workbench_") and len(target) == 49
            admin.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


if __name__ == "__main__":
    main()
