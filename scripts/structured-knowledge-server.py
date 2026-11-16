"""Disposable HTTP API, real model catalog and isolated knowledge MCP for acceptance."""

import hashlib
import json
import os
from pathlib import Path
import secrets
import signal
import subprocess
import sys
import time
from contextlib import asynccontextmanager
from dataclasses import replace
from uuid import uuid4

import httpx
import psycopg
from psycopg import sql
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from sqlalchemy.engine import make_url
from alembic import command
from alembic.config import Config
import uvicorn

from check_worker import running_worker
from eap_api.admin_auth import PBKDF_ROUNDS
from eap_api.config import get_settings
from eap_api.main import create_app
import eap_api.mcp_catalog as mcp_catalog
import eap_api.runtime_bindings as runtime_bindings


def main():
    original = get_settings()
    url = make_url(original.database_url.get_secret_value())
    admin_url = url.set(drivername="postgresql", database="postgres").render_as_string(hide_password=False)
    target = "eap_structured_" + uuid4().hex
    root = Path("/eap-e2e")
    root.mkdir(parents=True, exist_ok=True)
    credentials = root / "credentials.json"
    with psycopg.connect(
        url.set(drivername="postgresql").render_as_string(hide_password=False),
        row_factory=dict_row,
    ) as source:
        models = source.execute("SELECT * FROM control_models").fetchall()
        versions = source.execute("SELECT * FROM control_model_versions").fetchall()
    password, salt = secrets.token_urlsafe(24), secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF_ROUNDS).hex()
    child = None
    with psycopg.connect(admin_url, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ.update(
                EAP_ENVIRONMENT="test", EAP_CHAT_ENABLED="true",
                EAP_ADMIN_USERNAME="structured-admin",
                EAP_ADMIN_PASSWORD_HASH=f"pbkdf2-sha256${salt.hex()}${digest}",
                EAP_ADMIN_COOKIE_SECURE="false",
                EAP_DATABASE_URL=url.set(database=target).render_as_string(hide_password=False),
            )
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            with psycopg.connect(
                url.set(drivername="postgresql", database=target).render_as_string(hide_password=False)
            ) as conn:
                for model in models:
                    conn.execute(
                        "INSERT INTO control_models(id,display_name,enabled,current_version) VALUES(%s,%s,%s,%s)",
                        (model["id"], model["display_name"], model["enabled"], model["current_version"]),
                    )
                for version in versions:
                    conn.execute(
                        "INSERT INTO control_model_versions(model_id,version,config,encrypted_key) VALUES(%s,%s,%s,%s)",
                        (version["model_id"], version["version"], Jsonb(version["config"]), version["encrypted_key"]),
                    )
            credentials.write_text(
                json.dumps({"username": "structured-admin", "password": password}), encoding="utf-8"
            )
            child_env = {
                **os.environ, "MCP_HOST": "127.0.0.1",
            }
            child = subprocess.Popen(
                [sys.executable, "-m", "eap_api.mcp_knowledge"], env=child_env,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
            deadline = time.monotonic() + 30
            while True:
                try:
                    if httpx.get("http://127.0.0.1:8011/healthz").status_code == 200:
                        break
                except httpx.HTTPError:
                    pass
                if time.monotonic() > deadline or child.poll() is not None:
                    raise RuntimeError("Isolated knowledge MCP did not start.")
                time.sleep(0.1)

            original_session = mcp_catalog.mcp_session

            @asynccontextmanager
            async def local_session(connection):
                actual = (
                    replace(connection, url="http://127.0.0.1:8011/mcp")
                    if connection.url == "http://mcp-knowledge:8011/mcp" else connection
                )
                async with original_session(actual) as client:
                    yield client

            mcp_catalog.mcp_session = local_session
            runtime_bindings.mcp_session = local_session
            app = create_app()
            original_lifespan = app.router.lifespan_context

            @asynccontextmanager
            async def lifespan(application):
                async with original_lifespan(application), running_worker(application):
                    yield

            app.router.lifespan_context = lifespan
            signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
            uvicorn.run(app, host="0.0.0.0", port=8000, access_log=False, log_level="warning")
        finally:
            credentials.unlink(missing_ok=True)
            if child is not None:
                child.terminate()
                child.wait(timeout=15)
            assert target.startswith("eap_structured_") and len(target) == 47
            with psycopg.connect(
                url.set(drivername="postgresql", database=target).render_as_string(hide_password=False)
            ) as cleanup:
                base_ids = [row[0] for row in cleanup.execute("SELECT id FROM knowledge_bases")]
            (root / f"resources-{target}.json").write_text(
                json.dumps({"tenant_id": original.identity_tenant_id, "knowledge_base_ids": base_ids}),
                encoding="utf-8",
            )
            admin.execute(
                sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(target))
            )


if __name__ == "__main__":
    main()
