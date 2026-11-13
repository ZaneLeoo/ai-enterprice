"""Remove tool write classifications and user confirmation gates."""

import hashlib
import json

from alembic import op
from sqlalchemy import text

revision = "0031_remove_tool_gates"
down_revision = "0030_agent_only_authorization"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TEMP TABLE retired_runs ON COMMIT DROP AS
            SELECT id,CASE WHEN status='waiting_confirmation' THEN 'tool_gate_removed'
                ELSE 'agent_required' END AS error_code FROM chat_runs
            WHERE status='waiting_confirmation' OR
                (status IN ('queued','running','waiting_input','cancelling')
                 AND NULLIF(snapshot->>'agent_id','') IS NULL);
        UPDATE user_questions SET status='cancelled',decided_at=COALESCE(decided_at,now())
            WHERE run_id IN (SELECT id FROM retired_runs)
            AND (status='pending' OR (status='answered' AND consumed_at IS NULL));
        WITH released AS (
            SELECT c.tenant_id,sc.scope,sc.scope_id,c.day,sum(c.reserved_tokens) AS tokens
            FROM governance_model_calls c
            CROSS JOIN LATERAL (VALUES ('tenant',c.tenant_id),('user',c.user_id),
                ('agent',c.agent_id)) sc(scope,scope_id)
            WHERE c.run_id IN (SELECT id FROM retired_runs)
                AND c.status='reserved' AND c.artifact_job_id IS NULL
            GROUP BY c.tenant_id,sc.scope,sc.scope_id,c.day
        ) UPDATE governance_counters g SET reserved_tokens=GREATEST(g.reserved_tokens-r.tokens,0)
            FROM released r WHERE g.tenant_id=r.tenant_id AND g.scope=r.scope
                AND g.scope_id=r.scope_id AND g.day=r.day;
        UPDATE governance_model_calls SET status='released'
            WHERE run_id IN (SELECT id FROM retired_runs)
                AND status='reserved' AND artifact_job_id IS NULL;
        WITH released AS (
            SELECT tenant_id,user_id,sum(GREATEST(amount-spent,0)) AS credits
            FROM usage_credit_reservations WHERE run_id IN (SELECT id FROM retired_runs)
                AND status='reserved' GROUP BY tenant_id,user_id
        ) UPDATE usage_credit_accounts a SET reserved=GREATEST(a.reserved-r.credits,0),updated_at=now()
            FROM released r WHERE a.tenant_id=r.tenant_id AND a.user_id=r.user_id;
        UPDATE usage_credit_reservations SET status='settled',settled_at=now()
            WHERE run_id IN (SELECT id FROM retired_runs) AND status='reserved';
        UPDATE chat_runs r SET status='interrupted',finished_at=now(),error_code=t.error_code,
            worker_id=NULL,lease_until=NULL,seq=r.seq+1 FROM retired_runs t WHERE r.id=t.id;
        INSERT INTO chat_run_events(run_id,seq,kind,data)
            SELECT id,seq,'run.finished',jsonb_build_object('status',status,'error_code',error_code)
            FROM chat_runs WHERE id IN (SELECT id FROM retired_runs);
        INSERT INTO audit_records(id,tenant_id,user_id,session_id,run_id,trace_id,event_seq,
            agent_id,agent_version,action,resource_type,resource_id,status,error_code)
            SELECT 'tool-gate-retired-'||r.id,s.tenant_id,s.user_id,s.id,r.id,r.trace_id,r.seq,
                r.snapshot->>'agent_id',(r.snapshot->>'agent_version')::integer,
                'run.finished','run',r.id,r.status,r.error_code
            FROM chat_runs r JOIN chat_sessions s ON s.id=r.session_id
            WHERE r.id IN (SELECT id FROM retired_runs);
        INSERT INTO chat_messages(id,session_id,run_id,role,content,status)
            SELECT 'tool-gate-retired-'||id,session_id,id,'assistant',output,'partial'
            FROM chat_runs WHERE id IN (SELECT id FROM retired_runs) AND output<>'';
        UPDATE chat_sessions SET updated_at=now() WHERE id IN
            (SELECT session_id FROM chat_runs WHERE id IN (SELECT id FROM retired_runs));
        DROP TABLE tool_confirmations;
        ALTER TABLE control_tools DROP COLUMN write_enabled;
        DROP INDEX one_active_run_per_session;
        CREATE UNIQUE INDEX one_active_run_per_session ON chat_runs(session_id)
            WHERE status IN ('queued','running','waiting_input','cancelling');
        ALTER TABLE chat_runs DROP CONSTRAINT chat_runs_status_check;
        ALTER TABLE chat_runs ADD CONSTRAINT chat_runs_status_check CHECK (status IN
            ('queued','running','waiting_input','cancelling','succeeded','failed','cancelled','interrupted'));
    """)
    conn = op.get_bind()
    rows = conn.execute(text("SELECT tool_id,version,spec FROM control_tool_versions")).mappings()
    for row in rows:
        spec = {
            key: value for key, value in row["spec"].items() if key not in {"read_only", "effect"}
        }
        # The bundled MCP changes together with this schema. Keep its existing
        # version bindings valid after removing the old confirmation contract.
        if row["tool_id"] == "mcp:mock-mes:mes_get_work_order":
            spec["description"] = "查询模拟 MES 工单和当前进度。"
        if row["tool_id"] == "mcp:mock-mes:mes_update_work_order_note":
            spec["description"] = "更新模拟 MES 工单备注。只修改模拟数据，不代表真实企业写入。"
            schema = spec["input_schema"]
            schema.get("properties", {}).pop("execution_token", None)
            schema["required"] = [
                field for field in schema.get("required", []) if field != "execution_token"
            ]
        encoded = json.dumps(spec, sort_keys=True, separators=(",", ":"))
        conn.execute(
            text(
                "UPDATE control_tool_versions SET spec=CAST(:spec AS jsonb),fingerprint=:fingerprint "
                "WHERE tool_id=:tool_id AND version=:version"
            ),
            {
                "spec": encoded,
                "fingerprint": hashlib.sha256(encoded.encode()).hexdigest(),
                "tool_id": row["tool_id"],
                "version": row["version"],
            },
        )


def downgrade() -> None:
    op.execute("""
        ALTER TABLE control_tools ADD COLUMN write_enabled BOOLEAN NOT NULL DEFAULT false;
        CREATE TABLE tool_confirmations (
            id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
            tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, tool_call_id TEXT NOT NULL,
            tool_id TEXT NOT NULL, tool_version INTEGER NOT NULL, name TEXT NOT NULL,
            display_name TEXT NOT NULL, args_hash TEXT NOT NULL, safe_args JSONB NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','expired','cancelled')),
            decision_key TEXT, decision_hash TEXT, note TEXT, capability_hash TEXT,
            execution_key TEXT NOT NULL UNIQUE, consumed_at TIMESTAMPTZ,
            execution_state TEXT CHECK (execution_state IN ('started','succeeded','unknown')),
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            expires_at TIMESTAMPTZ NOT NULL, decided_at TIMESTAMPTZ,
            UNIQUE(run_id,tool_call_id)
        );
        CREATE INDEX confirmation_pending ON tool_confirmations(expires_at) WHERE status='pending';
        DROP INDEX one_active_run_per_session;
        CREATE UNIQUE INDEX one_active_run_per_session ON chat_runs(session_id)
            WHERE status IN ('queued','running','waiting_confirmation','waiting_input','cancelling');
        ALTER TABLE chat_runs DROP CONSTRAINT chat_runs_status_check;
        ALTER TABLE chat_runs ADD CONSTRAINT chat_runs_status_check CHECK (status IN
            ('queued','running','waiting_confirmation','waiting_input','cancelling',
             'succeeded','failed','cancelled','interrupted'));
    """)
