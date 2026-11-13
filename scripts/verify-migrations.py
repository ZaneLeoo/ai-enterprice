"""Upgrade/downgrade in an isolated temporary database, never the user's database."""

import os
from uuid import uuid4

import psycopg
from alembic import command
from alembic.config import Config
from eap_api.config import get_settings
from psycopg import sql
from psycopg.types.json import Jsonb
from eap_api.control_tools import ToolSpec, builtin_spec
from eap_api.tools import calculator
from sqlalchemy.engine import make_url


def prepare_retired_policies(dsn):
    command.upgrade(Config("alembic.ini"), "0029_identity_organizations")
    spec = builtin_spec(calculator)
    with psycopg.connect(dsn) as check:
        check.execute("INSERT INTO control_models(id,display_name) VALUES('migration-model','Migration')")
        check.execute("INSERT INTO control_agents(id,draft_model_id,draft) VALUES('migration-agent','migration-model','{}')")
        check.execute("INSERT INTO identity_roles(tenant_id,id,name) VALUES('demo-enterprise','migration-role','Migration')")
        check.execute("INSERT INTO identity_resource_grants VALUES('demo-enterprise','migration-role','agent','migration-agent'),('demo-enterprise','migration-role','tool','builtin:calculator')")
        check.execute("INSERT INTO identity_role_permissions VALUES('demo-enterprise','migration-role','tool.use')")
        check.execute("INSERT INTO control_tools(id,source,name,display_name,enabled,current_version,observed_version,revision_seq) VALUES('builtin:calculator','builtin','calculator','Calculator',true,1,1,1)")
        check.execute("INSERT INTO control_tool_versions(tool_id,version,spec,fingerprint) VALUES('builtin:calculator',1,%s,'old')", (Jsonb({**spec.model_dump(), 'read_only': True, 'effect': 'read_only'}),))
        check.execute("INSERT INTO control_mcp_servers(id,display_name,url) VALUES('mock-mes','Migration MCP','http://mcp-mock:8010/mcp')")
        check.execute("INSERT INTO control_tools(id,source,server_id,name,display_name,current_version,observed_version,revision_seq) VALUES('mcp:mock-mes:mes_update_work_order_note','mcp','mock-mes','mes_update_work_order_note','Migration note',1,1,1)")
        legacy_mock = {
            "description": "更新模拟 MES 工单备注；必须经平台用户确认。只修改模拟数据，不代表真实企业写入。",
            "input_schema": {"type": "object", "properties": {"note": {"type": "string"}, "execution_token": {"type": "string"}}, "required": ["note", "execution_token"]},
            "output_schema": None, "contract": "connection:1", "read_only": False,
        }
        check.execute("INSERT INTO control_tool_versions(tool_id,version,spec,fingerprint) VALUES('mcp:mock-mes:mes_update_work_order_note',1,%s,'old-mock')", (Jsonb(legacy_mock),))
        check.execute("INSERT INTO chat_messages(id,session_id,role,content) VALUES('retired-message','migration-session','user','pending')")
        check.execute("INSERT INTO chat_runs(id,session_id,idempotency_key,fingerprint,input,user_message_id,runtime_thread_id,status,snapshot,trace_id) VALUES('retired-run','migration-session','retired-key','hash','pending','retired-message','retired-thread','waiting_confirmation','{}','retired-trace')")
        check.execute("INSERT INTO user_questions(id,run_id,tenant_id,user_id,tool_call_id,args_hash,questions,status,expires_at) VALUES('retired-question','retired-run','demo-enterprise','migration-user','call','hash','[]','pending',now()+interval '1 day')")
        check.execute("INSERT INTO usage_credit_accounts(tenant_id,user_id,reserved) VALUES('demo-enterprise','migration-user',6)")
        check.execute("INSERT INTO usage_credit_reservations(tenant_id,user_id,idempotency_key,run_id,amount,spent,status) VALUES('demo-enterprise','migration-user','retired-key','retired-run',10,4,'reserved')")
        check.execute("UPDATE governance_counters SET reserved_tokens=64")
        check.execute("INSERT INTO governance_model_calls(id,run_id,tenant_id,user_id,agent_id,reserved_tokens,output_budget,status) VALUES('retired-call','retired-run','demo-enterprise','migration-user','_default',64,16,'reserved')")


def check_retired_policies(dsn):
    with psycopg.connect(dsn) as check:
        assert check.execute("SELECT agent_id FROM identity_role_agents WHERE role_id='migration-role'").fetchall() == [('migration-agent',)]
        assert check.execute("SELECT count(*) FROM identity_role_permissions WHERE permission='tool.use'").fetchone()[0] == 0
        assert check.execute("SELECT to_regclass('identity_resource_grants'),to_regclass('tool_confirmations'),to_regclass('knowledge_document_user_grants'),to_regclass('knowledge_document_role_grants')").fetchone() == (None,None,None,None)
        spec, fingerprint = check.execute("SELECT spec,fingerprint FROM control_tool_versions WHERE tool_id='builtin:calculator' AND version=1").fetchone()
        expected = builtin_spec(calculator)
        assert spec == expected.model_dump() and fingerprint == expected.fingerprint
        mock_spec, mock_fingerprint = check.execute("SELECT spec,fingerprint FROM control_tool_versions WHERE tool_id='mcp:mock-mes:mes_update_work_order_note' AND version=1").fetchone()
        assert mock_spec["description"] == "更新模拟 MES 工单备注。只修改模拟数据，不代表真实企业写入。"
        assert mock_spec["input_schema"]["required"] == ["note"]
        assert set(mock_spec["input_schema"]["properties"]) == {"note"}
        assert mock_fingerprint == ToolSpec.model_validate(mock_spec).fingerprint
        assert check.execute("SELECT status,error_code FROM chat_runs WHERE id='retired-run'").fetchone() == ('interrupted','tool_gate_removed')
        assert check.execute("SELECT status FROM user_questions WHERE id='retired-question'").fetchone() == ('cancelled',)
        assert check.execute("SELECT reserved FROM usage_credit_accounts WHERE user_id='migration-user'").fetchone()[0] == 0
        assert check.execute("SELECT status FROM usage_credit_reservations WHERE run_id='retired-run'").fetchone() == ('settled',)
        assert check.execute("SELECT sum(reserved_tokens) FROM governance_counters").fetchone()[0] == 0
        assert check.execute("SELECT status FROM governance_model_calls WHERE id='retired-call'").fetchone() == ('released',)
        assert check.execute("SELECT kind FROM chat_run_events WHERE run_id='retired-run'").fetchone() == ('run.finished',)
        assert check.execute("SELECT action FROM audit_records WHERE run_id='retired-run'").fetchone() == ('run.finished',)
        check.execute("DELETE FROM chat_run_events WHERE run_id='retired-run'")
        check.execute("DELETE FROM chat_runs WHERE id='retired-run'")
        check.execute("DELETE FROM chat_messages WHERE id='retired-message'")
    print("PASS: Agent grants retained, old ACL/gate schema removed, tool version fingerprint preserved, retired Run/credits/budgets/questions finalized")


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
            prepare_retired_policies(test_dsn)
            command.upgrade(Config("alembic.ini"), "head")
            check_retired_policies(test_dsn)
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
