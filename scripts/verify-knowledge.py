"""Verify knowledge ingestion against an isolated PostgreSQL DB inside the API container."""

import hashlib
import logging
import os
import secrets
import sys
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

import httpx
import psycopg
from alembic import command
from alembic.config import Config
from docx import Document
from fastapi.testclient import TestClient
from psycopg import sql
from pypdf import PdfWriter
from sqlalchemy.engine import make_url

from eap_api.admin_auth import PBKDF_ROUNDS
from eap_api.config import get_settings
from eap_api.control_errors import ControlError
from eap_api.knowledge_parser import MAX_DOCUMENT_BYTES
from eap_api.main import create_app

BASE = "/api/v1/admin/knowledge-bases"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


def verify_ingestion(client: TestClient, database_url: str, root: Path) -> str:
    base = client.post(BASE, json={"name": "文档解析验证"})
    assert base.status_code == 201
    kb_id = base.json()["id"]
    endpoint = f"{BASE}/{kb_id}/documents"
    assert client.get(endpoint).json() == []

    def upload(
        filename: str, media_type: str, data: bytes, title: str = "内容解析验证"
    ) -> httpx.Response:
        return client.post(
            endpoint, data={"title": title}, files={"file": (filename, data, media_type)}
        )

    docx = Document()
    docx.add_paragraph("工单完工需要报工确认。")
    table = docx.add_table(rows=1, cols=2)
    table.cell(0, 0).text, table.cell(0, 1).text = "计划", "500"
    docx_buffer = BytesIO()
    docx.save(docx_buffer)
    writer = PdfWriter()
    page = writer.add_blank_page(width=300, height=300)
    # A real text-based PDF, produced without another runtime dependency.
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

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
    stream.set_data(b"BT /F1 12 Tf 10 100 Td (Work order reporting procedure) Tj ET")
    page[NameObject("/Contents")] = stream
    pdf_buffer = BytesIO()
    writer.write(pdf_buffer)
    sources = [
        ("manual.txt", "text/plain", "工单报工规范。".encode()),
        ("manual.MD", "application/octet-stream", "# 工单规范\n\n报工后核对数量。".encode()),
        ("manual.docx", DOCX, docx_buffer.getvalue()),
        ("manual.pdf", "application/pdf", pdf_buffer.getvalue()),
    ]
    first_id = ""
    for filename, media_type, data in sources:
        response = upload(filename, media_type, data)
        assert response.status_code == 201, response.json()
        document = response.json()
        first_id = first_id or document["id"]
        assert document["status"] == "ready" and document["access_level"] == "restricted"
        assert document["sha256"] == hashlib.sha256(data).hexdigest()
        assert (root / document["storage_key"]).read_bytes() == data
        extracted = (root / document["extracted_storage_key"]).read_text(encoding="utf-8")
        assert len(extracted) == document["extracted_char_count"] > 0
        assert client.get(f"{endpoint}/{document['id']}").json() == document

    for filename, media_type, data, status, code in [
        ("empty.txt", "text/plain", b"", 422, "document_empty"),
        (
            "large.txt",
            "text/plain",
            b"x" * (MAX_DOCUMENT_BYTES + 1),
            413,
            "document_upload_too_large",
        ),
        ("bad.zip", "application/zip", b"zip", 422, "unsupported_document_type"),
        ("bad.pdf", "text/plain", b"text", 422, "document_extension_mismatch"),
    ]:
        response = upload(filename, media_type, data)
        assert response.status_code == status and response.json()["error"]["code"] == code
    assert upload("manual.txt", "text/plain", b"text", "   ").status_code == 422
    assert len(client.get(endpoint).json()) == 4

    for filename, media_type, data in [
        ("corrupt.pdf", "application/pdf", b"broken"),
        ("corrupt.docx", DOCX, b"broken"),
        ("binary.txt", "text/plain", b"\xff"),
        ("blank.md", "text/markdown", b" \n\t"),
    ]:
        response = upload(filename, media_type, data)
        assert response.status_code == 422
        failed = next(d for d in client.get(endpoint).json() if d["original_filename"] == filename)
        assert failed["status"] == "failed" and failed["last_error"]
        assert (root / failed["storage_key"]).read_bytes() == data
        assert failed["extracted_storage_key"] is None

    with patch(
        "eap_api.knowledge_base.KnowledgeStorage.write",
        side_effect=ControlError(
            507, "knowledge_storage_unavailable", "知识库文件存储暂时不可用。"
        ),
    ):
        assert upload("storage.txt", "text/plain", b"text").status_code == 507
    failed = next(d for d in client.get(endpoint).json() if d["original_filename"] == "storage.txt")
    assert failed["status"] == "failed"

    with psycopg.connect(database_url) as conn:
        assert (
            conn.execute(
                "SELECT count(*) FROM knowledge_documents d JOIN knowledge_document_versions v "
                "ON v.tenant_id=d.tenant_id AND v.document_id=d.id WHERE d.status<>v.status"
            ).fetchone()[0]
            == 0
        )
        conn.execute(
            "ALTER TABLE knowledge_document_versions ADD CONSTRAINT test_insert_failure "
            "CHECK (size_bytes<>13)"
        )
        conn.commit()
        assert upload("rollback.txt", "text/plain", b"1234567890123").status_code == 500
        assert (
            conn.execute(
                "SELECT count(*) FROM knowledge_documents WHERE original_filename='rollback.txt'"
            ).fetchone()[0]
            == 0
        )
        conn.execute("ALTER TABLE knowledge_document_versions DROP CONSTRAINT test_insert_failure")
        conn.commit()

    assert client.get(f"{BASE}/unknown/documents").status_code == 404
    assert client.get(f"{BASE}/unknown/documents/{first_id}").status_code == 404
    assert (
        client.put(f"{BASE}/{kb_id}", json={"name": "文档解析验证", "enabled": False}).status_code
        == 200
    )
    assert upload("disabled.txt", "text/plain", b"text").status_code == 409
    print(
        "PASS: four actual file parsers, controlled source/text storage, metadata/status queries, "
        "size/type/empty validation, failed-source retention, storage failure and atomic rollback"
    )
    return kb_id


def main() -> None:
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    url = make_url(get_settings().database_url.get_secret_value())
    target = "eap_knowledge_check_" + uuid4().hex
    admin_url = url.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    db_url = url.set(drivername="postgresql", database=target).render_as_string(hide_password=False)
    password, salt = secrets.token_urlsafe(24), secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF_ROUNDS).hex()
    with psycopg.connect(admin_url, autocommit=True) as conn, TemporaryDirectory() as root:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ.update(
                EAP_ENVIRONMENT="test",
                EAP_CHAT_ENABLED="true",
                EAP_DATABASE_URL=url.set(database=target).render_as_string(hide_password=False),
                EAP_ADMIN_USERNAME="test-admin",
                EAP_ADMIN_PASSWORD_HASH=f"pbkdf2-sha256${salt.hex()}${digest}",
                EAP_KNOWLEDGE_STORAGE_DIR=root,
                EAP_EMBEDDING_API_KEY="",
            )
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            login = {"username": "test-admin", "password": password}
            with TestClient(create_app()) as client:
                assert client.get(BASE).status_code == 401
                assert (
                    client.post(
                        f"{BASE}/unknown/documents",
                        data={"title": "test"},
                        files={"file": ("test.txt", b"secret", "text/plain")},
                    ).status_code
                    == 401
                )
                assert client.post("/api/v1/admin/login", json=login).status_code == 200
                kb_id = verify_ingestion(client, db_url, Path(root))
            with psycopg.connect(db_url) as test_conn:
                interrupted_id = test_conn.execute(
                    "UPDATE knowledge_documents SET status='processing',last_error=NULL "
                    "WHERE original_filename='storage.txt' RETURNING id"
                ).fetchone()[0]
                test_conn.execute(
                    "UPDATE knowledge_document_versions SET status='processing',error_message=NULL "
                    "WHERE document_id=%s",
                    (interrupted_id,),
                )
                test_conn.commit()
            with TestClient(create_app()) as client:
                assert client.post("/api/v1/admin/login", json=login).status_code == 200
                documents = client.get(f"{BASE}/{kb_id}/documents").json()
                assert len(documents) == 9 and sum(d["status"] == "ready" for d in documents) == 4
                assert all(
                    (Path(root) / d["storage_key"]).exists()
                    for d in documents
                    if d["status"] == "ready"
                )
                interrupted = next(d for d in documents if d["id"] == interrupted_id)
                assert interrupted["status"] == "failed" and "重启" in interrupted["last_error"]
                with psycopg.connect(db_url) as test_conn:
                    assert (
                        test_conn.execute(
                            "SELECT status FROM knowledge_document_versions WHERE document_id=%s",
                            (interrupted_id,),
                        ).fetchone()[0]
                        == "failed"
                    )
            print("PASS: administrator protection and DB/files retained across application restart")
            print(
                "PASS: interrupted parsing recovered to consistent failed document/version status"
            )
        finally:
            assert target.startswith("eap_knowledge_check_") and len(target) == 52
            conn.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))

    if "--proxy" in sys.argv:
        with httpx.Client(timeout=30) as client:
            response = client.post(
                f"http://admin:8080{BASE}/unknown/documents",
                data={"title": "代理大小验证"},
                files={"file": ("large.txt", b"x" * MAX_DOCUMENT_BYTES, "text/plain")},
            )
            assert response.status_code == 401
            assert response.json()["error"]["code"] == "admin_auth_required"
            assert response.headers.get("x-request-id")
            assert client.get(f"http://chat:8080{BASE}").status_code == 404
        print("PASS: 20 MiB multipart passed administrator Nginx to authenticated API boundary")


if __name__ == "__main__":
    main()
