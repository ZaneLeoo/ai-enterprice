"""Upgrade/downgrade in an isolated temporary database, never the user's database."""

import os
from unittest.mock import patch
from uuid import uuid4

import psycopg
from alembic import command
from alembic.config import Config
from psycopg import sql
from psycopg.types.json import Jsonb
from sqlalchemy.engine import make_url

from eap_api.config import get_settings
from eap_api.control_tools import ToolSpec, builtin_spec
from eap_api.tools import calculator

LEGACY_HEAD = "0034_agent_models"
RETIRED_TABLES = (
    "usage_credit_ledger", "usage_records", "usage_credit_reservations",
    "usage_credit_accounts", "usage_price_versions", "governance_model_calls",
    "governance_counters", "governance_policies", "audit_records",
    "identity_role_permissions", "identity_permissions",
)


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


def check_governance_retirement(config, dsn):
    with psycopg.connect(dsn) as check:
        check.execute("INSERT INTO chat_sessions(id,tenant_id,user_id,thread_id,title) VALUES('kept-session','demo-enterprise','migration-user','kept-thread','Kept')")
        check.execute("INSERT INTO chat_messages(id,session_id,role,content) VALUES('kept-message','kept-session','user','fixture')")
        check.execute(
            "INSERT INTO chat_runs(id,session_id,idempotency_key,fingerprint,input,user_message_id,runtime_thread_id,status,snapshot,trace_id,execution_ms) "
            "VALUES('kept-run','kept-session','kept-key','hash','fixture','kept-message','kept-thread','succeeded',%s,'kept-trace',123)",
            (Jsonb({"agent_id": "migration-agent", "request_id": "kept-request", "price_version": 1, "credit_reservation_key": "kept-key"}),),
        )
        check.execute("INSERT INTO chat_run_events(run_id,seq,kind,data) VALUES('kept-run',1,'model.usage','{}'),('kept-run',2,'quota.exceeded','{}'),('kept-run',3,'run.finished','{\"status\":\"succeeded\"}')")
        check.execute("INSERT INTO identity_user_roles VALUES('demo-enterprise','migration-user','migration-role')")
        check.execute("INSERT INTO identity_role_permissions VALUES('demo-enterprise','migration-role','agent.use')")
        check.execute("INSERT INTO audit_records(id,request_id,trace_id,tenant_id,user_id,run_id,action,status) VALUES('kept-audit','kept-request','kept-trace','demo-enterprise','migration-user','kept-run','run.finished','succeeded')")
        check.execute(
            "INSERT INTO artifact_jobs(id,tenant_id,user_id,session_id,run_id,tool_call_id,tool_id,tool_version,format,title,instructions,status,skill_commit,sandbox_image,expires_at,file_key) "
            "VALUES('kept-job','demo-enterprise','migration-user','kept-session','kept-run','kept-call','builtin:create_document',1,'docx','report','fixture','failed','fixture','fixture',now()+interval '1 day','main')"
        )

    def check_current():
        with psycopg.connect(dsn) as check:
            assert check.execute(
                "SELECT name FROM unnest(%s::text[]) AS tables(name) WHERE to_regclass(name) IS NOT NULL",
                (list(RETIRED_TABLES),),
            ).fetchall() == []
            assert check.execute("SELECT to_regprocedure('reject_audit_mutation()')").fetchone() == (None,)
            assert check.execute("SELECT count(*) FROM information_schema.columns WHERE table_name='chat_runs' AND column_name='trace_id'").fetchone() == (0,)
            assert check.execute("SELECT snapshot,execution_ms FROM chat_runs WHERE id='kept-run'").fetchone() == (
                {"agent_id": "migration-agent", "request_id": "kept-request"}, 123,
            )
            assert check.execute("SELECT seq,kind,data FROM chat_run_events WHERE run_id='kept-run'").fetchall() == [(3, "run.finished", {"status": "succeeded"})]
            assert check.execute("SELECT content FROM chat_messages JOIN chat_sessions ON chat_sessions.id=chat_messages.session_id WHERE chat_sessions.id='kept-session'").fetchall() == [("fixture",)]
            assert check.execute("SELECT role_id FROM identity_user_roles WHERE tenant_id='demo-enterprise' AND user_id='migration-user'").fetchall() == [("migration-role",)]
            assert check.execute("SELECT file_key FROM artifact_jobs WHERE id='kept-job'").fetchone() == ("main",)

    command.upgrade(config, "head")
    check_current()
    command.downgrade(config, LEGACY_HEAD)
    with psycopg.connect(dsn) as check:
        for table in ("identity_role_agents", "identity_role_permissions", "usage_records", "audit_records"):
            assert check.execute(sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(table))).fetchone() == (0,)
        assert check.execute("SELECT execution_ms FROM chat_runs WHERE id='kept-run'").fetchone() == (123,)
    command.upgrade(config, "head")
    check_current()
    print("PASS: governance tables and events removed, membership/session/artifacts/request ID preserved, rollback and re-upgrade verified")


def check_role_agent_permissions(config, dsn):
    previous = "0055_run_usage_telemetry"
    revision = "0056_role_agent_permissions"
    default_tenant, other_tenant = "demo-enterprise", "migration-other"
    command.downgrade(config, previous)
    with psycopg.connect(dsn) as check:
        check.execute(
            "INSERT INTO identity_tenants(id,code,name) VALUES(%s,%s,'Other tenant')",
            (other_tenant, other_tenant),
        )
        for tenant in (default_tenant, other_tenant):
            check.execute(
                "INSERT INTO identity_roles(tenant_id,id,name,enabled) "
                "VALUES(%s,'backfill-enabled','Backfill enabled',true),"
                "(%s,'backfill-disabled','Backfill disabled',false)",
                (tenant, tenant),
            )
        check.execute(
            "INSERT INTO control_model_versions(model_id,version,config,encrypted_key) "
            "VALUES('migration-model',1,'{}',%s)",
            (b"",),
        )
        for agent, published_tenant, enabled, published in (
            ("backfill-default", None, True, True),
            ("backfill-blank", "", True, True),
            ("backfill-other", other_tenant, True, True),
            ("backfill-disabled", other_tenant, False, True),
            ("backfill-draft", other_tenant, True, False),
        ):
            check.execute(
                "INSERT INTO control_agents(id,draft_model_id,draft,enabled,published_version,revision_seq) "
                "VALUES(%s,'migration-model',%s,%s,%s,%s)",
                (
                    agent, Jsonb({"knowledge_tenant_id": default_tenant}), enabled,
                    1 if published else None, int(published),
                ),
            )
            if published:
                check.execute(
                    "INSERT INTO control_agent_versions(agent_id,version,model_id,model_version,config) "
                    "VALUES(%s,1,'migration-model',1,%s)",
                    (agent, Jsonb({"knowledge_tenant_id": published_tenant})),
                )

    def upgrade_and_check(configured_tenant, expected):
        with patch.dict(os.environ, EAP_IDENTITY_TENANT_ID=configured_tenant):
            get_settings.cache_clear()
            try:
                command.upgrade(config, revision)
            finally:
                get_settings.cache_clear()
        with psycopg.connect(dsn) as check:
            assert set(check.execute(
                "SELECT tenant_id,role_id,agent_id FROM identity_role_agents "
                "WHERE role_id LIKE 'backfill-%'"
            ).fetchall()) == expected
            assert check.execute(
                "SELECT count(*) FROM pg_indexes WHERE tablename='identity_role_agents' "
                "AND indexname IN ('identity_role_agents_lookup','identity_role_agents_agent_idx')"
            ).fetchone() == (2,)

    other_grant = (other_tenant, "backfill-enabled", "backfill-other")
    upgrade_and_check(f" {default_tenant} ", {
        other_grant,
        (default_tenant, "backfill-enabled", "backfill-default"),
        (default_tenant, "backfill-enabled", "backfill-blank"),
    })
    command.downgrade(config, previous)
    with psycopg.connect(dsn) as check:
        assert check.execute(
            "SELECT to_regclass('identity_role_agents'),to_regclass('identity_role_agents_lookup'),"
            "to_regclass('identity_role_agents_agent_idx')"
        ).fetchone() == (None, None, None)
        assert check.execute(
            "SELECT count(*) FROM control_agent_versions WHERE agent_id LIKE 'backfill-%'"
        ).fetchone() == (4,)
    upgrade_and_check("", {other_grant})
    print("PASS: 0055 -> 0056 -> 0055 -> 0056 with published ownership and empty tenant fallback")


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
            command.upgrade(Config("alembic.ini"), LEGACY_HEAD)
            check_retired_policies(test_dsn)
            with psycopg.connect(test_dsn) as check:
                keys = check.execute("SELECT file_key FROM artifact_jobs").fetchall()
                assert len(keys) == 2 and len(set(keys)) == 2
            command.downgrade(Config("alembic.ini"), "0023_artifact_cleanup")
            command.upgrade(Config("alembic.ini"), LEGACY_HEAD)
            with psycopg.connect(test_dsn) as check:
                rows = check.execute(
                    "SELECT runs,model_calls,tokens FROM governance_counters"
                ).fetchall()
                assert len(rows) == 3 and all(row == (1, 1, 3) for row in rows)
                check.execute("DELETE FROM chat_runs WHERE id='migration-run'")
                check.execute("DELETE FROM chat_messages WHERE id='migration-message'")
                check.execute("DELETE FROM chat_sessions WHERE id='migration-session'")
                assert check.execute("SELECT count(*) FROM usage_records").fetchone() == (1,)
            command.downgrade(Config("alembic.ini"), "0018_tool_confirmations")
            command.upgrade(Config("alembic.ini"), LEGACY_HEAD)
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
            check_governance_retirement(Config("alembic.ini"), test_dsn)
            check_role_agent_permissions(Config("alembic.ini"), test_dsn)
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
