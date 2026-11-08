"""Durable daily counters and per-model token reservations."""

from alembic import op

revision = "0019_governance_quotas"
down_revision = "0018_tool_confirmations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE chat_runs ADD COLUMN execution_ms BIGINT NOT NULL DEFAULT 0;
        CREATE TABLE governance_policies (
            tenant_id TEXT NOT NULL, scope TEXT NOT NULL CHECK (scope IN ('tenant','user','agent')),
            scope_id TEXT NOT NULL, config JSONB NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,scope,scope_id)
        );
        CREATE TABLE governance_counters (
            tenant_id TEXT NOT NULL, scope TEXT NOT NULL, scope_id TEXT NOT NULL, day DATE NOT NULL,
            runs BIGINT NOT NULL DEFAULT 0, model_calls BIGINT NOT NULL DEFAULT 0,
            tokens BIGINT NOT NULL DEFAULT 0, reserved_tokens BIGINT NOT NULL DEFAULT 0,
            credits NUMERIC(14,4) NOT NULL DEFAULT 0,
            PRIMARY KEY(tenant_id,scope,scope_id,day), CHECK(reserved_tokens>=0)
        );
        CREATE TABLE governance_model_calls (
            id TEXT PRIMARY KEY, run_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL, agent_id TEXT NOT NULL, day DATE NOT NULL DEFAULT CURRENT_DATE,
            reserved_tokens BIGINT NOT NULL, output_budget INTEGER NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('reserved','settled','released')),
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX governance_model_run ON governance_model_calls(run_id,status);
        -- Metering and credit history survive chat deletion; chat IDs remain correlation values.
        ALTER TABLE usage_records DROP CONSTRAINT usage_records_run_id_fkey;
        ALTER TABLE usage_credit_ledger DROP CONSTRAINT usage_credit_ledger_run_id_fkey;
        ALTER TABLE usage_credit_reservations DROP CONSTRAINT usage_credit_reservations_run_id_fkey;

        -- Preserve this day's existing usage when installing the quota layer.
        INSERT INTO governance_counters(tenant_id,scope,scope_id,day,runs)
        SELECT s.tenant_id,sc.scope,sc.scope_id,r.created_at::date,count(*)
        FROM chat_runs r JOIN chat_sessions s ON s.id=r.session_id
        CROSS JOIN LATERAL (VALUES ('tenant',s.tenant_id),('user',s.user_id),
            ('agent',COALESCE(r.snapshot->>'agent_id','_default'))) sc(scope,scope_id)
        GROUP BY s.tenant_id,sc.scope,sc.scope_id,r.created_at::date;
        INSERT INTO governance_counters(tenant_id,scope,scope_id,day,model_calls,tokens,credits)
        SELECT u.tenant_id,sc.scope,sc.scope_id,u.created_at::date,count(*),sum(u.total_tokens),sum(u.credits)
        FROM usage_records u CROSS JOIN LATERAL (VALUES ('tenant',u.tenant_id),('user',u.user_id),
            ('agent',COALESCE(u.agent_id,'_default'))) sc(scope,scope_id)
        GROUP BY u.tenant_id,sc.scope,sc.scope_id,u.created_at::date
        ON CONFLICT(tenant_id,scope,scope_id,day) DO UPDATE
        SET model_calls=EXCLUDED.model_calls,tokens=EXCLUDED.tokens,credits=EXCLUDED.credits;
    """)


def downgrade() -> None:
    # NOT VALID retains historical rows whose chat was already deleted; new writes
    # follow the previous revision's schema. Never delete usage to make rollback fit.
    op.execute("""
        ALTER TABLE usage_records ADD CONSTRAINT usage_records_run_id_fkey
            FOREIGN KEY(run_id) REFERENCES chat_runs(id) ON DELETE CASCADE NOT VALID;
        ALTER TABLE usage_credit_ledger ADD CONSTRAINT usage_credit_ledger_run_id_fkey
            FOREIGN KEY(run_id) REFERENCES chat_runs(id) ON DELETE CASCADE NOT VALID;
        ALTER TABLE usage_credit_reservations ADD CONSTRAINT usage_credit_reservations_run_id_fkey
            FOREIGN KEY(run_id) REFERENCES chat_runs(id) ON DELETE CASCADE NOT VALID;
        DROP TABLE governance_model_calls; DROP TABLE governance_counters;
        DROP TABLE governance_policies; ALTER TABLE chat_runs DROP COLUMN execution_ms;
    """)
