"""Durable user questions and a distinct active waiting_input Run state."""

from alembic import op

revision = "0025_interaction_tools"
down_revision = "0024_artifact_delivery_key"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE chat_runs DROP CONSTRAINT chat_runs_status_check;
        ALTER TABLE chat_runs ADD CONSTRAINT chat_runs_status_check CHECK (status IN
            ('queued','running','waiting_confirmation','waiting_input','cancelling',
             'succeeded','failed','cancelled','interrupted'));
        DROP INDEX one_active_run_per_session;
        CREATE UNIQUE INDEX one_active_run_per_session ON chat_runs(session_id)
            WHERE status IN ('queued','running','waiting_confirmation','waiting_input','cancelling');
        CREATE TABLE user_questions (
            id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
            tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, tool_call_id TEXT NOT NULL,
            args_hash TEXT NOT NULL, questions JSONB NOT NULL,
            answers JSONB NOT NULL DEFAULT '{}'::jsonb,
            status TEXT NOT NULL CHECK (status IN ('pending','answered','cancelled','expired')),
            decision_key TEXT, decision_hash TEXT, consumed_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            expires_at TIMESTAMPTZ NOT NULL, decided_at TIMESTAMPTZ,
            UNIQUE(run_id,tool_call_id)
        );
        CREATE INDEX question_pending ON user_questions(expires_at)
            WHERE status='pending' OR consumed_at IS NULL;
    """)


def downgrade() -> None:
    op.execute("""
        UPDATE chat_runs SET status='interrupted',finished_at=now(),error_code='migration_rollback'
            WHERE status='waiting_input';
        DROP TABLE user_questions;
        DROP INDEX one_active_run_per_session;
        CREATE UNIQUE INDEX one_active_run_per_session ON chat_runs(session_id)
            WHERE status IN ('queued','running','waiting_confirmation','cancelling');
        ALTER TABLE chat_runs DROP CONSTRAINT chat_runs_status_check;
        ALTER TABLE chat_runs ADD CONSTRAINT chat_runs_status_check CHECK (status IN
            ('queued','running','waiting_confirmation','cancelling','succeeded','failed','cancelled','interrupted'));
    """)
