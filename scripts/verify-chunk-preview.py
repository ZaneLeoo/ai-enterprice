"""Real PostgreSQL/HTTP contracts for shared file previews and versioned splitting.

No provider I/O. Optional --document PATH reads a user's local Markdown read-only.
"""

import argparse
import asyncio
import hashlib
import json
import logging
import os
import secrets
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

import psycopg
from alembic import command
from alembic.config import Config
from docx import Document
from eap_api.admin_auth import PBKDF_ROUNDS
from eap_api.config import get_settings
from eap_api.knowledge_chunking import chunk_text
from eap_api.knowledge_config import ChunkingConfig
from eap_api.knowledge_index import IndexWorker
from eap_api.knowledge_parser import MAX_DOCUMENT_BYTES, parse_document
from eap_api.main import create_app
from fastapi.testclient import TestClient
from psycopg import sql
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from sqlalchemy.engine import make_url

BASE = "/api/v1/admin/knowledge-bases"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


async def parked(_self):
    await asyncio.Event().wait()


def binary_documents():
    docx = Document()
    docx.add_paragraph("实际文档正文，禁止使用示例替代。")
    docx.add_paragraph("第二段设备 WO-003 的恢复流程。")
    docx_buffer = BytesIO()
    docx.save(docx_buffer)
    writer = PdfWriter()
    page = writer.add_blank_page(width=300, height=300)
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    page[NameObject("/Resources")] = DictionaryObject(
        {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
    )
    stream = DecodedStreamObject()
    stream.set_data(b"BT /F1 12 Tf 10 100 Td (Actual PDF repair content WO-004) Tj ET")
    page[NameObject("/Contents")] = stream
    pdf_buffer = BytesIO()
    writer.write(pdf_buffer)
    return [
        ("manual.docx", DOCX, docx_buffer.getvalue()),
        ("manual.pdf", "application/pdf", pdf_buffer.getvalue()),
    ]


def multipart(source):
    filename, media_type, content = source
    return filename, content, media_type


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--document", type=Path)
    args = parser.parse_args()
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    url = make_url(get_settings().database_url.get_secret_value())
    target = "eap_chunk_check_" + uuid4().hex
    admin_url = url.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    dsn = url.set(drivername="postgresql", database=target).render_as_string(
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
                EAP_ADMIN_USERNAME="preview-admin",
                EAP_ADMIN_PASSWORD_HASH=f"pbkdf2-sha256${salt.hex()}${digest}",
                EAP_KNOWLEDGE_STORAGE_DIR=root,
                EAP_EMBEDDING_API_KEY="",
                EAP_RERANK_API_KEY="",
            )
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            with (
                patch.object(IndexWorker, "loop", parked),
                patch(
                    "eap_api.knowledge_index.embed",
                    side_effect=AssertionError("external I/O"),
                ),
                TestClient(create_app()) as client,
            ):

                def ok(response, status=200):
                    assert response.status_code == status, (
                        response.status_code,
                        response.json(),
                    )
                    return response.json() if status != 204 else None

                assert (
                    client.post(
                        BASE + "/chunk-preview", json={"text": "正文"}
                    ).status_code
                    == 401
                )
                assert (
                    client.post(
                        BASE + "/chunk-preview/file",
                        files={"file": ("a.md", b"text", "text/markdown")},
                    ).status_code
                    == 401
                )
                ok(
                    client.post(
                        "/api/v1/admin/login",
                        json={"username": "preview-admin", "password": password},
                    )
                )
                rules = ChunkingConfig(
                    max_chunk_chars=800, chunk_overlap=100
                ).model_dump()

                def preview_file(filename, media_type, data, config=rules):
                    return client.post(
                        BASE + "/chunk-preview/file",
                        files={"file": (filename, data, media_type)},
                        data={"chunking_config": json.dumps(config), "limit": "100"},
                    )

                def footprint():
                    with psycopg.connect(dsn) as conn:
                        return [
                            conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
                            for table in (
                                "knowledge_bases",
                                "knowledge_documents",
                                "knowledge_index_jobs",
                                "knowledge_chunks",
                            )
                        ], sorted(
                            str(p.relative_to(root))
                            for p in Path(root).rglob("*")
                            if p.is_file()
                        )

                before = footprint()
                markdown = "# 维修手册\r\n\r\n使用说明。\r\n\r\n" + "\r\n\r\n".join(
                    f"## 条目-{n:03d}\r\n\r\n症状：故障。\r\n方案：检查设备。"
                    for n in range(1, 41)
                )
                sources = [
                    ("manual.md", "text/markdown", markdown.encode()),
                    ("manual.txt", "text/plain", "第一条\n\n第二条\n\n第三条".encode()),
                    *binary_documents(),
                ]
                if args.document:
                    sources.append(
                        ("user-manual.md", "text/markdown", args.document.read_bytes())
                    )
                previews = [ok(preview_file(*source)) for source in sources]
                assert (
                    previews[0]["total_chunks"] == 41
                    and previews[1]["total_chunks"] == 3
                )
                text_page = ok(
                    client.post(
                        BASE + "/chunk-preview",
                        json={
                            "text": parse_document(*sources[0]).text,
                            "media_type": "text/markdown",
                            "limit": 100,
                        },
                    )
                )
                assert text_page["items"] == previews[0]["items"]
                assert all(":v4:" in p["chunker"] for p in previews)
                assert footprint() == before, "standalone preview persisted data"
                for filename, media, content, status in [
                    ("a.zip", "application/zip", b"x", 422),
                    ("a.md", "text/plain", b"x", 422),
                    ("a.md", "text/markdown", b"\x00", 422),
                    ("a.md", "text/markdown", b"\xff", 422),
                    ("a.pdf", "application/pdf", b"broken", 422),
                    ("a.md", "text/markdown", b"", 422),
                    ("a.md", "text/markdown", b"x" * (MAX_DOCUMENT_BYTES + 1), 413),
                ]:
                    assert preview_file(filename, media, content).status_code == status
                assert (
                    preview_file(
                        *sources[0], config={"max_chunk_chars": 99}
                    ).status_code
                    == 422
                )
                assert (
                    client.post(
                        BASE + "/chunk-preview/file",
                        files={"file": multipart(sources[0])},
                        data={"chunking_config": "{broken"},
                    ).json()["error"]["code"]
                    == "knowledge_chunking_config_invalid"
                )
                assert (
                    client.post(
                        BASE + "/chunk-preview", json={"text": "\x00"}
                    ).status_code
                    == 422
                )
                assert (
                    client.post(
                        BASE + "/chunk-preview",
                        json={
                            "text": "文本",
                            "indexing_technique": "economical",
                            "chunking_config": {"mode": "parent_child"},
                        },
                    ).status_code
                    == 422
                )
                assert (
                    client.post(
                        BASE + "/chunk-preview", json={"text": "a", "limit": 101}
                    ).status_code
                    == 422
                )
                assert footprint() == before
                print(
                    "PASS: authenticated real file previews for MD/TXT/DOCX/PDF, validation, zero DB/storage/provider writes"
                )

                kb = ok(
                    client.post(
                        BASE,
                        json={
                            "name": "预览索引一致性",
                            "indexing_technique": "economical",
                        },
                    ),
                    201,
                )["id"]
                worker = client.app.state.index_worker
                for source, preview in zip(sources, previews, strict=True):
                    doc = ok(
                        client.post(
                            f"{BASE}/{kb}/documents",
                            files={"file": multipart(source)},
                            data={"title": "一致性验证"},
                        ),
                        201,
                    )
                    assert client.portal.call(worker.run_next)
                    path = f"{BASE}/{kb}/documents/{doc['id']}"
                    stored = ok(
                        client.post(
                            f"{BASE}/{kb}/chunk-preview",
                            json={"document_id": doc["id"], "limit": 100},
                        )
                    )
                    page = ok(client.get(path + "/chunks?limit=100"))
                    assert page["chunker"] == stored["chunker"] == preview["chunker"]
                    assert page["total_chunks"] == preview["total_chunks"]
                    assert stored["items"] == preview["items"]
                    assert [
                        {**item, "content_sha256": None} for item in page["items"]
                    ] == preview["items"]
                print(
                    "PASS: preview → upload → published index parity in all four formats (content, offsets, keywords, count, fingerprint)"
                )
                if args.document:
                    print(
                        f"PASS: user Markdown read-only regression: {previews[-1]['total_chunks']} chunks"
                    )

                # Simulate a pre-fix queued v3 job. It must retain old rules, even
                # after code upgrade and subsequent changes to the KB settings.
                legacy_doc = ok(
                    client.post(
                        f"{BASE}/{kb}/documents",
                        files={"file": multipart(sources[0])},
                        data={"title": "旧任务冻结规则"},
                    ),
                    201,
                )
                docpath = f"{BASE}/{kb}/documents/{legacy_doc['id']}"
                job = ok(client.get(docpath + "/index-jobs"))[0]
                old_fingerprint = job["chunker"].replace(":v4:", ":v3:")
                with psycopg.connect(dsn) as conn:
                    conn.execute(
                        "UPDATE knowledge_index_jobs SET chunker=%s WHERE id=%s",
                        (old_fingerprint, job["id"]),
                    )
                assert client.portal.call(worker.run_next)
                old_page = ok(client.get(docpath + "/chunks?limit=100"))
                expected = chunk_text(
                    parse_document(*sources[0]).text,
                    media_type="text/markdown",
                    legacy=True,
                )
                assert [c["content"] for c in old_page["items"]] == [
                    c.text for c in expected
                ]
                assert old_page["chunker"] == old_fingerprint and old_page["total"] < 41
                with psycopg.connect(dsn) as conn:
                    conn.execute(
                        "UPDATE knowledge_index_jobs SET status='failed' WHERE id=%s",
                        (job["id"],),
                    )
                    conn.execute(
                        "DELETE FROM knowledge_chunks WHERE job_id=%s", (job["id"],)
                    )
                ok(
                    client.put(
                        f"{BASE}/{kb}",
                        json={
                            "name": "新规则",
                            "chunking_config": {
                                "max_chunk_chars": 1024,
                                "chunk_overlap": 50,
                            },
                        },
                    )
                )
                retry = ok(client.post(docpath + f"/index-jobs/{job['id']}/retry"), 202)
                assert (
                    retry["chunker"] == old_fingerprint
                    and retry["chunking_config"] == rules
                )
                assert client.portal.call(worker.run_next)
                assert (
                    ok(client.get(docpath + "/chunks?limit=100"))["items"]
                    == old_page["items"]
                )
                rebuild = ok(client.post(docpath + "/index-jobs"), 202)
                assert (
                    ":v4:" in rebuild["chunker"]
                    and rebuild["chunking_config"]["max_chunk_chars"] == 1024
                )
                assert client.portal.call(worker.run_next)
                rebuilt = ok(client.get(docpath + "/chunks?limit=100"))
                assert (
                    rebuilt["total_chunks"] == 41
                    and rebuilt["chunker"] != old_fingerprint
                )
                print(
                    "PASS: legacy v3 queued jobs and retries keep original rules; explicit rebuild publishes v4 atomically"
                )
                oldest = ok(
                    client.post(
                        f"{BASE}/{kb}/documents",
                        files={"file": multipart(sources[0])},
                        data={"title": "无快照旧任务"},
                    ),
                    201,
                )
                oldest_path = f"{BASE}/{kb}/documents/{oldest['id']}"
                oldest_job = ok(client.get(oldest_path + "/index-jobs"))[0]
                with psycopg.connect(dsn) as conn:
                    conn.execute(
                        "UPDATE knowledge_index_jobs SET status='failed',chunker='char-800-overlap-100-v1',chunking_config=NULL WHERE id=%s",
                        (oldest_job["id"],),
                    )
                oldest_retry = ok(
                    client.post(oldest_path + f"/index-jobs/{oldest_job['id']}/retry"),
                    202,
                )
                assert oldest_retry["chunker"] == "char-800-overlap-100-v1"
                original_rules = ChunkingConfig(separator="", remove_extra_spaces=False)
                assert oldest_retry["chunking_config"] == original_rules.model_dump()
                assert client.portal.call(worker.run_next)
                assert [
                    c["content"]
                    for c in ok(client.get(oldest_path + "/chunks?limit=100"))["items"]
                ] == [
                    c.text
                    for c in chunk_text(
                        parse_document(*sources[0]).text, original_rules, legacy=True
                    )
                ]
                print(
                    "PASS: pre-configuration retries preserve original v1 rules rather than current KB defaults"
                )
        finally:
            assert (
                target.startswith("eap_chunk_check_")
                and len(target) == len("eap_chunk_check_") + 32
            )
            admin.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


if __name__ == "__main__":
    main()
