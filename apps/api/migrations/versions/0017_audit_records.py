"""Independent append-only audit trail and durable local trace identifiers."""

from alembic import op

revision = "0017_audit_records"
down_revision = "0016_usage_metering"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE chat_runs ADD COLUMN trace_id TEXT;
        UPDATE chat_runs SET trace_id=replace(id,'-','');
        ALTER TABLE chat_runs ALTER COLUMN trace_id SET NOT NULL;
        CREATE TABLE audit_records (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT,
            actor_name TEXT, session_id TEXT, run_id TEXT, trace_id TEXT,
            request_id TEXT, event_seq BIGINT, agent_id TEXT, agent_version INTEGER,
            action TEXT NOT NULL, resource_type TEXT, resource_id TEXT,
            tool_call_id TEXT, tool_name TEXT, display_name TEXT, category TEXT,
            status TEXT, error_code TEXT, duration_ms BIGINT,
            details JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            UNIQUE(run_id,event_seq)
        );
        CREATE INDEX audit_tenant_time ON audit_records(tenant_id,created_at DESC,id DESC);
        CREATE INDEX audit_run ON audit_records(tenant_id,run_id,event_seq);
        CREATE INDEX audit_trace ON audit_records(tenant_id,trace_id);
        CREATE FUNCTION reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'audit_records is append-only'; END $$;
        CREATE TRIGGER audit_no_mutation BEFORE UPDATE OR DELETE ON audit_records
            FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();
        CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit_records
            FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_mutation();
    """)


def downgrade() -> None:
    op.execute("""
        DROP TABLE audit_records;
        DROP FUNCTION reject_audit_mutation();
        ALTER TABLE chat_runs DROP COLUMN trace_id;
    """)
