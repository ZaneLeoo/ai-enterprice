"""Canonical sessions/messages; runtime checkpoints use the SDK's own migrations."""

from alembic import op

revision = "0001_sessions"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE chat_sessions (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
            thread_id TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX chat_sessions_owner ON chat_sessions(tenant_id, user_id, updated_at DESC);
        CREATE TABLE chat_messages (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES chat_sessions(id),
            run_id TEXT, role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
            content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'complete',
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX chat_messages_session ON chat_messages(session_id, created_at, id);
    """)


def downgrade() -> None:
    op.execute("DROP TABLE chat_messages; DROP TABLE chat_sessions;")
