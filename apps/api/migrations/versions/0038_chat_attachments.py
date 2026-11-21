"""Session-scoped temporary user chat attachments with draft expiry."""

from alembic import op

revision = "0038_chat_attachments"
down_revision = "0037_sandbox_files"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE chat_attachments (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          session_id TEXT REFERENCES chat_sessions(id) ON DELETE CASCADE,
          message_id TEXT REFERENCES chat_messages(id) ON DELETE CASCADE,
          run_id TEXT REFERENCES chat_runs(id) ON DELETE CASCADE,
          filename TEXT NOT NULL,
          extension TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          bytes BIGINT NOT NULL CHECK (bytes > 0),
          sha256 TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('image', 'document', 'data', 'text')),
          extracted_text TEXT NOT NULL DEFAULT '',
          extracted_chars INTEGER NOT NULL DEFAULT 0 CHECK (extracted_chars >= 0),
          truncated BOOLEAN NOT NULL DEFAULT false,
          page_count INTEGER,
          width INTEGER,
          height INTEGER,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          expires_at TIMESTAMPTZ,
          FOREIGN KEY (tenant_id, user_id) REFERENCES identity_users(tenant_id, id)
        );
        CREATE INDEX chat_attachments_session
          ON chat_attachments(session_id, created_at ASC)
          WHERE session_id IS NOT NULL;
        CREATE INDEX chat_attachments_message
          ON chat_attachments(message_id)
          WHERE message_id IS NOT NULL;
        CREATE INDEX chat_attachments_draft_expiry
          ON chat_attachments(expires_at)
          WHERE message_id IS NULL AND expires_at IS NOT NULL;
        CREATE INDEX chat_attachments_owner
          ON chat_attachments(tenant_id, user_id, created_at DESC);
    """)


def downgrade() -> None:
    op.execute("DROP TABLE chat_attachments;")
