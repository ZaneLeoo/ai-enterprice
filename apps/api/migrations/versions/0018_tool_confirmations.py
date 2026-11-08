"""Durable interrupt decisions, single-use execution authority and mock write receipts."""

from alembic import op

revision = "0018_tool_confirmations"
down_revision = "0017_audit_records"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE chat_runs DROP CONSTRAINT chat_runs_status_check;
        ALTER TABLE chat_runs ADD CONSTRAINT chat_runs_status_check CHECK (status IN
            ('queued','running','waiting_confirmation','cancelling','succeeded','failed','cancelled','interrupted'));
        DROP INDEX one_active_run_per_session;
        CREATE UNIQUE INDEX one_active_run_per_session ON chat_runs(session_id)
            WHERE status IN ('queued','running','waiting_confirmation','cancelling');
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
        CREATE TABLE mock_mes_write_receipts (
            tenant_id TEXT NOT NULL, execution_key TEXT NOT NULL, args_hash TEXT NOT NULL,
            result JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY(tenant_id,execution_key)
        );
        CREATE TABLE mock_mes_notes (
            tenant_id TEXT NOT NULL, work_order_id TEXT NOT NULL, note TEXT NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,work_order_id)
        );
    """)


def downgrade() -> None:
    op.execute("""
        UPDATE chat_runs SET status='interrupted',finished_at=now(),error_code='migration_rollback'
            WHERE status='waiting_confirmation';
        DROP TABLE mock_mes_notes; DROP TABLE mock_mes_write_receipts;
        DROP TABLE tool_confirmations;
        ALTER TABLE control_tools DROP COLUMN write_enabled;
        DROP INDEX one_active_run_per_session;
        CREATE UNIQUE INDEX one_active_run_per_session ON chat_runs(session_id)
            WHERE status IN ('queued','running','cancelling');
        ALTER TABLE chat_runs DROP CONSTRAINT chat_runs_status_check;
        ALTER TABLE chat_runs ADD CONSTRAINT chat_runs_status_check CHECK (status IN
            ('queued','running','cancelling','succeeded','failed','cancelled','interrupted'));
    """)
