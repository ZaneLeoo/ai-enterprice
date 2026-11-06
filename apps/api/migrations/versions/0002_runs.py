"""Durable runs and replayable events."""

from alembic import op

revision = "0002_runs"
down_revision = "0001_sessions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE chat_runs (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES chat_sessions(id),
            idempotency_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
            input TEXT NOT NULL, user_message_id TEXT NOT NULL REFERENCES chat_messages(id),
            retry_of TEXT REFERENCES chat_runs(id), runtime_thread_id TEXT NOT NULL UNIQUE,
            status TEXT NOT NULL CHECK (status IN ('queued','running','cancelling','succeeded','failed','cancelled','interrupted')),
            output TEXT NOT NULL DEFAULT '', error_code TEXT,
            snapshot JSONB NOT NULL, seq BIGINT NOT NULL DEFAULT 0,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(), finished_at TIMESTAMPTZ,
            UNIQUE(session_id,idempotency_key)
        );
        CREATE UNIQUE INDEX one_active_run_per_session ON chat_runs(session_id)
            WHERE status IN ('queued','running','cancelling');
        CREATE INDEX chat_runs_session ON chat_runs(session_id,created_at);
        CREATE TABLE chat_run_events (
            run_id TEXT NOT NULL REFERENCES chat_runs(id), seq BIGINT NOT NULL,
            kind TEXT NOT NULL, data JSONB NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(run_id,seq)
        );
    """)


def downgrade() -> None:
    op.execute("DROP TABLE chat_run_events; DROP TABLE chat_runs;")
