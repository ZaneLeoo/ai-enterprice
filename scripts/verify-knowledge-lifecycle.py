"""Real PostgreSQL lifecycle, in-flight indexing and retrieval publication races."""

import asyncio
import hashlib
import logging
import os
import secrets
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

import psycopg
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from psycopg import sql
from sqlalchemy.engine import make_url

from eap_api.admin_auth import PBKDF_ROUNDS
from eap_api.config import get_settings
from eap_api.control_errors import ControlError
from eap_api.knowledge_index import IndexWorker
from eap_api.knowledge_retrieval import KnowledgeScope, SearchInput, search
from eap_api.knowledge_storage import KnowledgeStorage
from eap_api.main import create_app


async def parked(_self):
    await asyncio.Event().wait()


async def vectors(_settings, texts):
    return [[1.0] + [0.0] * 1023 for _ in texts]


def main():
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    url = make_url(get_settings().database_url.get_secret_value())
    target = "eap_kb_lifecycle_" + uuid4().hex
    admin_url = url.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    db_url = url.set(drivername="postgresql", database=target).render_as_string(
        hide_password=False
    )
    password, salt = secrets.token_urlsafe(24), secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF_ROUNDS).hex()
    with (
        psycopg.connect(admin_url, autocommit=True) as admin,
        TemporaryDirectory() as root,
    ):
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ.update(
                EAP_ENVIRONMENT="test",
                EAP_CHAT_ENABLED="true",
                EAP_DATABASE_URL=url.set(database=target).render_as_string(
                    hide_password=False
                ),
                EAP_ADMIN_USERNAME="lifecycle-admin",
                EAP_ADMIN_PASSWORD_HASH=f"pbkdf2-sha256${salt.hex()}${digest}",
                EAP_KNOWLEDGE_STORAGE_DIR=root,
                EAP_EMBEDDING_API_KEY="offline-only",
            )
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            with (
                patch.object(IndexWorker, "loop", parked),
                patch("eap_api.knowledge_index.embed", vectors),
                patch("eap_api.knowledge_retrieval.embed", vectors),
                TestClient(create_app()) as client,
            ):
                assert (
                    client.post(
                        "/api/v1/admin/login",
                        json={"username": "lifecycle-admin", "password": password},
                    ).status_code
                    == 200
                )
                base = "/api/v1/admin/knowledge-bases"
                kb = client.post(base, json={"name": "生命周期合同"}).json()["id"]
                endpoint = f"{base}/{kb}/documents"
                response = client.post(
                    endpoint,
                    data={"title": "报工规则", "access_level": "tenant"},
                    files={
                        "file": (
                            "rule.md",
                            "旧规则：班组长复核。".encode(),
                            "text/markdown",
                        )
                    },
                )
                assert response.status_code == 201, response.json()
                doc = response.json()
                path = f"{endpoint}/{doc['id']}"
                worker = client.app.state.index_worker
                store = client.app.state.chat_store

                def run():
                    assert client.portal.call(worker.run_next)

                def replacement(
                    version,
                    text="新规则：质量主管复核。",
                    filename="rule.md",
                    media="text/markdown",
                ):
                    return client.post(
                        path + "/versions",
                        data={"title": "报工规则", "expected_version": str(version)},
                        files={"file": (filename, text.encode(), media)},
                    )

                def count_chunks():
                    with psycopg.connect(db_url) as conn:
                        return conn.execute(
                            "SELECT count(*) FROM knowledge_chunks WHERE document_id=%s",
                            (doc["id"],),
                        ).fetchone()[0]

                run()
                assert count_chunks() == 1
                first_job = client.get(path).json()["active_index_job_id"]
                updated = replacement(1)
                assert updated.status_code == 201, updated.json()
                assert (
                    updated.json()["current_version"] == 2
                    and updated.json()["access_level"] == "tenant"
                )
                assert (
                    updated.json()["active_index_job_id"] is None
                    and count_chunks() == 0
                )
                assert replacement(1).status_code == 409
                run()
                second_job = client.get(path).json()["active_index_job_id"]
                assert second_job != first_job and count_chunks() == 1
                assert (
                    Path(root) / doc["storage_key"]
                ).exists()  # versions retained until explicit delete

                # Version changes after scoring must not return the already-scored old chunk.
                calls = 0

                async def scope():
                    nonlocal calls
                    calls += 1
                    if calls == 3:
                        result = await asyncio.to_thread(replacement, 2)
                        assert result.status_code == 201
                        assert await worker.run_next()
                    return KnowledgeScope(get_settings().identity_tenant_id, (kb,))

                found = client.portal.call(
                    search, store, get_settings(), SearchInput(query="谁复核"), scope
                )
                assert found.no_answer and not found.sources
                assert client.get(path).json()["current_version"] == 3
                print(
                    "PASS: replacement invalidates chunks, preserves ACL/history, and post-score version race is denied"
                )

                # Parsing failure creates a failed current version, without stale fallback.
                failed = replacement(3, "%PDF-broken", "broken.pdf", "application/pdf")
                assert failed.status_code == 422
                latest = client.get(path).json()
                assert latest["current_version"] == 4 and latest["status"] == "failed"
                assert latest["active_index_job_id"] is None and count_chunks() == 0
                assert replacement(4).status_code == 201
                run()

                # Delete while a reindex provider request is in flight: no republish.
                assert client.post(path + "/index-jobs").status_code == 202

                async def delete_during_embed(settings, texts):
                    result = await asyncio.to_thread(client.delete, path)
                    assert result.status_code == 204
                    return await vectors(settings, texts)

                with patch("eap_api.knowledge_index.embed", delete_during_embed):
                    run()
                assert count_chunks() == 0
                latest = client.get(path).json()
                assert latest["status"] == "deleted" and latest["cleanup_pending"]
                assert latest["active_index_job_id"] is None
                assert (
                    client.get(path + "/index-jobs").json()[0]["status"] == "cancelled"
                )
                assert client.delete(path).status_code == 204
                assert replacement(5).status_code == 404
                assert client.post(path + "/index-jobs").status_code == 409

                async def unavailable(*_args):
                    raise ControlError(
                        503, "knowledge_cleanup_unavailable", "稍后重试。"
                    )

                with patch.object(KnowledgeStorage, "remove_document", unavailable):
                    assert not client.portal.call(worker.run_next)
                assert client.get(path).json()["cleanup_pending"]
                print(
                    "PASS: deletion cancels in-flight reindex; failure retains durable file-cleanup intent"
                )

            # Restart retries file cleanup; tombstone and source-version metadata remain.
            with (
                patch.object(IndexWorker, "loop", parked),
                TestClient(create_app()) as client,
            ):
                assert client.portal.call(client.app.state.index_worker.run_next)
                with psycopg.connect(db_url) as conn:
                    assert conn.execute(
                        "SELECT status,cleanup_pending FROM knowledge_documents WHERE id=%s",
                        (doc["id"],),
                    ).fetchone() == ("deleted", False)
                    assert (
                        conn.execute(
                            "SELECT count(*) FROM knowledge_document_versions WHERE document_id=%s",
                            (doc["id"],),
                        ).fetchone()[0]
                        == 5
                    )
                assert not list(Path(root).rglob("source")) and not list(
                    Path(root).rglob("extracted.txt")
                )
                print(
                    "PASS: restart completes idempotent all-version file cleanup; metadata retained"
                )
        finally:
            assert target.startswith("eap_kb_lifecycle_") and len(target) == 49
            admin.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


main()
