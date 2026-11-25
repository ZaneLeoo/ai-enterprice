"""Durable business action confirmation records for governed ERP confirmation cards."""

from alembic import op

revision = "0052_action_confirmations"
down_revision = "0051_mcp_headers_user_mapping"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE IF NOT EXISTS action_confirmations (
            id TEXT PRIMARY KEY,
            run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
            tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            tool_call_id TEXT NOT NULL,
            args_hash TEXT NOT NULL,
            payload JSONB NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('pending','confirmed','cancelled','expired')),
            comment TEXT NOT NULL DEFAULT '',
            decision_key TEXT,
            decision_hash TEXT,
            consumed_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            expires_at TIMESTAMPTZ NOT NULL,
            decided_at TIMESTAMPTZ,
            UNIQUE(run_id, tool_call_id)
        );
        CREATE INDEX IF NOT EXISTS confirmation_pending ON action_confirmations(expires_at)
            WHERE status='pending' OR consumed_at IS NULL;
    """)


def downgrade() -> None:
    op.execute("""
        DROP INDEX IF EXISTS confirmation_pending;
        DROP TABLE IF EXISTS action_confirmations;
    """)
