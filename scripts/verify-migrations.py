"""Upgrade/downgrade in an isolated temporary database, never the user's database."""

import os
from uuid import uuid4

import psycopg
from alembic import command
from alembic.config import Config
from psycopg import sql
from sqlalchemy.engine import make_url

from eap_api.config import get_settings


def main():
    original = get_settings().database_url.get_secret_value()
    target = "eap_migration_check_" + uuid4().hex
    url = make_url(original)
    admin = url.set(drivername="postgresql", database="postgres").render_as_string(hide_password=False)
    with psycopg.connect(admin, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ["EAP_DATABASE_URL"] = url.set(database=target).render_as_string(hide_password=False)
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            command.downgrade(Config("alembic.ini"), "base")
            command.upgrade(Config("alembic.ini"), "head")
            print("PASS: isolated PostgreSQL upgrade -> downgrade -> upgrade")
        finally:
            os.environ["EAP_DATABASE_URL"] = original
            get_settings.cache_clear()
            assert target.startswith("eap_migration_check_") and len(target) == 52
            conn.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


main()
