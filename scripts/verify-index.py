"""Real PostgreSQL/pgvector index contracts; --live also calls configured embeddings."""

import asyncio
import hashlib
import logging
import os
import secrets
import sys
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
from eap_api.main import create_app

BASE = "/api/v1/admin/knowledge-bases"


async def parked(_self: IndexWorker) -> None:
    await asyncio.Event().wait()


async def fixed_vectors(_settings, texts):
    return [[1.0] + [0.0] * 1023 for _ in texts]


def main() -> None:
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    url = make_url(get_settings().database_url.get_secret_value())
    target = "eap_index_check_" + uuid4().hex
    admin_url = url.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    db_url = url.set(drivername="postgresql", database=target).render_as_string(hide_password=False)
    password, salt = secrets.token_urlsafe(24), secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF_ROUNDS).hex()
    with psycopg.connect(admin_url, autocommit=True) as admin, TemporaryDirectory() as root:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ.update(
                EAP_ENVIRONMENT="test",
                EAP_CHAT_ENABLED="true",
                EAP_DATABASE_URL=url.set(database=target).render_as_string(hide_password=False),
                EAP_ADMIN_USERNAME="index-admin",
                EAP_ADMIN_PASSWORD_HASH=f"pbkdf2-sha256${salt.hex()}${digest}",
                EAP_KNOWLEDGE_STORAGE_DIR=root,
            )
            # Offline contracts require a configured but never transmitted placeholder.
            if "--live" not in sys.argv:
                os.environ["EAP_EMBEDDING_API_KEY"] = "offline-only"
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            login = {"username": "index-admin", "password": password}
            with patch.object(IndexWorker, "loop", parked), TestClient(create_app()) as client:
                assert client.get(BASE).status_code == 401
                assert client.post("/api/v1/admin/login", json=login).status_code == 200
                kb = client.post(BASE, json={"name": "向量索引验证"}).json()["id"]
                endpoint = f"{BASE}/{kb}/documents"
                text = "# MES 报工规范\n报工完成后核对良品数量，差异超过五件需提交班组长复核。\n"

                def upload(content):
                    response = client.post(
                        endpoint,
                        data={"title": "报工规范"},
                        files={"file": ("manual.md", content.encode(), "text/markdown")},
                    )
                    assert response.status_code == 201, response.json()
                    return response.json()

                def jobs(doc):
                    return client.get(f"{endpoint}/{doc['id']}/index-jobs").json()

                def run():
                    assert client.portal.call(client.app.state.index_worker.run_next)

                document = upload(text)
                job = jobs(document)[0]
                assert job["status"] == "queued" and job["document_version"] == 1
                # Repeated index requests coalesce while one job is active.
                assert (
                    client.post(f"{endpoint}/{document['id']}/index-jobs").json()["id"] == job["id"]
                )
                if "--live" in sys.argv:
                    run()
                    assert jobs(document)[0]["status"] == "succeeded", jobs(document)
                    print("PASS: real configured Qwen embeddings persisted as pgvector(1024)")
                else:
                    with patch("eap_api.knowledge_index.embed", fixed_vectors):
                        run()
                with psycopg.connect(db_url) as conn:
                    row = conn.execute(
                        "SELECT d.active_index_job_id,c.document_version,vector_dims(c.embedding),c.content,c.start_char,c.end_char FROM knowledge_documents d JOIN knowledge_chunks c ON c.tenant_id=d.tenant_id AND c.job_id=d.active_index_job_id WHERE d.id=%s",
                        (document["id"],),
                    ).fetchone()
                    assert row[:3] == (job["id"], 1, 1024) and text[row[4] : row[5]] == row[3]

                long_doc = upload("工单报工核对规范。\n" * 1000)
                attempt = 0

                async def fail_second_batch(settings, texts):
                    nonlocal attempt
                    attempt += 1
                    if attempt == 2:
                        raise ControlError(
                            502, "embedding_unavailable", "Embedding 服务暂时不可用。"
                        )
                    return await fixed_vectors(settings, texts)

                with patch("eap_api.knowledge_index.embed", fail_second_batch):
                    run()
                failed = jobs(long_doc)[0]
                assert failed["status"] == "failed" and failed["completed_chunks"] == 8
                with psycopg.connect(db_url) as conn:
                    assert (
                        conn.execute(
                            "SELECT count(*) FROM knowledge_chunks WHERE job_id=%s", (failed["id"],)
                        ).fetchone()[0]
                        == 0
                    )
                    assert (
                        conn.execute(
                            "SELECT active_index_job_id FROM knowledge_documents WHERE id=%s",
                            (long_doc["id"],),
                        ).fetchone()[0]
                        is None
                    )
                retried = client.post(
                    f"{endpoint}/{long_doc['id']}/index-jobs/{failed['id']}/retry"
                )
                assert retried.status_code == 202 and retried.json()["retry_of"] == failed["id"]
                with patch("eap_api.knowledge_index.embed", fixed_vectors):
                    run()
                success = jobs(long_doc)[0]
                assert (
                    success["status"] == "succeeded"
                    and success["chunk_count"] == success["completed_chunks"] > 8
                )
                assert (
                    client.post(
                        f"{endpoint}/{long_doc['id']}/index-jobs/{success['id']}/retry"
                    ).status_code
                    == 409
                )
                print(
                    "PASS: durable queue, coalescing, version/offset trace, multi-batch atomic publication, failed partial cleanup and explicit retry"
                )

                # A provider-profile change cannot publish incompatible vectors.
                changed = upload(text)
                with psycopg.connect(db_url) as conn:
                    conn.execute(
                        "UPDATE knowledge_index_jobs SET profile='old-profile' WHERE document_id=%s",
                        (changed["id"],),
                    )
                run()
                assert jobs(changed)[0]["error_code"] == "embedding_profile_changed"
                # Simulate a terminated worker with a persisted running job.
                client.post(f"{endpoint}/{changed['id']}/index-jobs")
                with psycopg.connect(db_url) as conn:
                    conn.execute(
                        "UPDATE knowledge_index_jobs SET status='running' WHERE document_id=%s AND status='queued'",
                        (changed["id"],),
                    )
            with patch.object(IndexWorker, "loop", parked), TestClient(create_app()) as client:
                assert client.post("/api/v1/admin/login", json=login).status_code == 200
                latest = client.get(f"{endpoint}/{changed['id']}/index-jobs").json()[0]
                assert latest["status"] == "failed" and latest["error_code"] == "index_interrupted"
                assert (
                    client.get(f"{endpoint}/{document['id']}").json()["active_index_job_id"]
                    == job["id"]
                )
                assert (Path(root) / document["extracted_storage_key"]).exists()
            print(
                "PASS: profile incompatibility rejected, interrupted jobs recovered and published index survived restart"
            )
        finally:
            assert target.startswith("eap_index_check_") and len(target) == 48
            admin.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


if __name__ == "__main__":
    main()
