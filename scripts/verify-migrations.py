"""Upgrade/downgrade in an isolated temporary database, never the user's database."""

import os
from uuid import uuid4

import psycopg
from alembic import command
from alembic.config import Config
from eap_api.config import get_settings
from psycopg import sql
from sqlalchemy.engine import make_url


def main():
    original = get_settings().database_url.get_secret_value()
    target = "eap_migration_check_" + uuid4().hex
    url = make_url(original)
    admin = url.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    with psycopg.connect(admin, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ["EAP_DATABASE_URL"] = url.set(database=target).render_as_string(
                hide_password=False
            )
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "0018_tool_confirmations")
            test_dsn = url.set(
                drivername="postgresql", database=target
            ).render_as_string(hide_password=False)
            with psycopg.connect(test_dsn) as check:
                check.execute(
                    "INSERT INTO identity_users(tenant_id,id,username,display_name) VALUES('demo-enterprise','migration-user','migration-user','Migration')"
                )
                check.execute(
                    "INSERT INTO chat_sessions(id,tenant_id,user_id,thread_id,title) VALUES('migration-session','demo-enterprise','migration-user','migration-thread','Migration')"
                )
                check.execute(
                    "INSERT INTO chat_messages(id,session_id,role,content) VALUES('migration-message','migration-session','user','fixture')"
                )
                check.execute(
                    "INSERT INTO chat_runs(id,session_id,idempotency_key,fingerprint,input,user_message_id,runtime_thread_id,status,snapshot,trace_id) "
                    "VALUES('migration-run','migration-session','key','hash','fixture','migration-message','migration-runtime','succeeded','{}','migration-trace')"
                )
                check.execute(
                    "INSERT INTO usage_records(id,run_id,model_call_id,tenant_id,user_id,provider,model_name,input_tokens,cached_input_tokens,reasoning_tokens,output_tokens,total_tokens,credits) "
                    "VALUES('migration-usage','migration-run','call','demo-enterprise','migration-user','test','test',2,0,0,1,3,0.0010)"
                )
            command.upgrade(Config("alembic.ini"), "0023_artifact_cleanup")
            with psycopg.connect(test_dsn) as check:
                for index in range(2):
                    check.execute(
                        "INSERT INTO artifact_jobs(id,tenant_id,user_id,session_id,run_id,tool_call_id,tool_id,tool_version,format,title,instructions,status,skill_commit,sandbox_image,expires_at) "
                        "VALUES(%s,'demo-enterprise','migration-user','migration-session','migration-run',%s,'builtin:create_document',1,'docx','report','fixture','failed','fixture','fixture',now()+interval '1 day')",
                        (str(uuid4()), f"legacy-call-{index}"),
                    )
            command.upgrade(Config("alembic.ini"), "head")
            with psycopg.connect(test_dsn) as check:
                keys = check.execute("SELECT file_key FROM artifact_jobs").fetchall()
                assert len(keys) == 2 and len(set(keys)) == 2
            command.downgrade(Config("alembic.ini"), "0023_artifact_cleanup")
            command.upgrade(Config("alembic.ini"), "head")
            with psycopg.connect(test_dsn) as check:
                rows = check.execute(
                    "SELECT runs,model_calls,tokens FROM governance_counters"
                ).fetchall()
                assert len(rows) == 3 and all(row == (1, 1, 3) for row in rows)
                check.execute("DELETE FROM chat_runs WHERE id='migration-run'")
                check.execute("DELETE FROM chat_messages WHERE id='migration-message'")
                check.execute("DELETE FROM chat_sessions WHERE id='migration-session'")
                assert (
                    check.execute("SELECT count(*) FROM usage_records").fetchone()[0]
                    == 1
                )
            command.downgrade(Config("alembic.ini"), "0018_tool_confirmations")
            command.upgrade(Config("alembic.ini"), "head")
            with psycopg.connect(test_dsn) as check:
                assert (
                    check.execute("SELECT count(*) FROM usage_records").fetchone()[0]
                    == 1
                )
                assert (
                    check.execute(
                        "SELECT sum(tokens) FROM governance_counters"
                    ).fetchone()[0]
                    == 9
                )
            command.downgrade(Config("alembic.ini"), "base")
            command.upgrade(Config("alembic.ini"), "head")
            print(
                "PASS: isolated PostgreSQL usage backfill, deletion-safe rollback/re-upgrade, full upgrade -> downgrade -> upgrade"
            )
        finally:
            os.environ["EAP_DATABASE_URL"] = original
            get_settings.cache_clear()
            assert target.startswith("eap_migration_check_") and len(target) == 52
            conn.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


main()
