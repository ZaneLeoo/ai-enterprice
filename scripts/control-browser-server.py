"""Disposable browser-test API: isolated database, random admin and encryption key."""

import hashlib
import json
import os
import secrets
import signal
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from uuid import uuid4
from zipfile import ZipFile

import psycopg
import uvicorn
from alembic import command
from alembic.config import Config
from cryptography.fernet import Fernet
from psycopg import sql
from sqlalchemy.engine import make_url

from check_worker import running_worker

from eap_api.admin_auth import PBKDF_ROUNDS
from eap_api.config import get_settings
from eap_api.main import create_app


def main():
    if os.getenv("EAP_CONTROL_CHAT_PROVIDER") == "siliconflow":
        settings = get_settings()
        os.environ.update(
            EAP_MODEL_BASE_URL=str(settings.embedding_base_url),
            EAP_MODEL_API_KEY=settings.embedding_api_key.get_secret_value(),
            EAP_MODEL_NAME="Qwen/Qwen3-30B-A3B-Instruct-2507",
            EAP_MODEL_PROVIDER="openai-compatible",
            EAP_MODEL_THINKING="false",
            EAP_MODEL_ALLOWED_HOSTS=settings.model_allowed_hosts
            + ",api.siliconflow.cn",
        )
        get_settings.cache_clear()
    base = make_url(get_settings().database_url.get_secret_value())
    target = "eap_browser_check_" + uuid4().hex
    admin_url = base.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    password = secrets.token_urlsafe(24)
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF_ROUNDS).hex()
    credential_file = Path("/eap-e2e/credentials.json")
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ.update(
                EAP_ENVIRONMENT="test",
                EAP_CHAT_ENABLED="true",
                EAP_ADMIN_USERNAME="browser-admin",
                EAP_DATABASE_URL=base.set(database=target).render_as_string(
                    hide_password=False
                ),
                EAP_ADMIN_PASSWORD_HASH=f"pbkdf2-sha256${salt.hex()}${digest}",
                EAP_ADMIN_COOKIE_SECURE="false",
                EAP_RESOURCE_KEY=Fernet.generate_key().decode(),
                EAP_KNOWLEDGE_STORAGE_DIR="/eap-e2e/knowledge",
            )
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            credential_file.write_text(
                json.dumps({"username": "browser-admin", "password": password}),
                encoding="utf-8",
            )
            with ZipFile("/eap-e2e/skill.zip", "w") as archive:
                archive.writestr(
                    "browser-skill/SKILL.md",
                    "---\nname: browser-skill\ndescription: Browser acceptance procedure\n---\nRead references/check.txt only when needed.",
                )
                archive.writestr(
                    "browser-skill/references/check.txt", "browser-reference-verified"
                )
            with ZipFile("/eap-e2e/list-skill.zip", "w") as archive:
                archive.writestr(
                    "list-skill/SKILL.md",
                    "---\nname: list-skill\ndescription: Resource card acceptance\n---\nReview the configured resources.",
                )
            # Uvicorn re-raises captured signals after graceful app shutdown.
            # A Python handler lets the outer finally drop the disposable DB.
            signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
            app = create_app()
            api_lifespan = app.router.lifespan_context

            @asynccontextmanager
            async def lifespan(application):
                async with api_lifespan(application), running_worker(application):
                    yield

            app.router.lifespan_context = lifespan
            uvicorn.run(
                app,
                host="0.0.0.0",
                port=8000,
                access_log=False,
                log_level="warning",
            )
        finally:
            credential_file.unlink(missing_ok=True)
            assert target.startswith("eap_browser_check_") and len(target) == 50
            conn.execute(
                sql.SQL("DROP DATABASE IF EXISTS {}").format(sql.Identifier(target))
            )


if __name__ == "__main__":
    main()
