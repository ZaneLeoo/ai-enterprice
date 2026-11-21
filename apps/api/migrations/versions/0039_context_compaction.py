"""Session-scoped rolling context summary cursor for V2-05 long conversation compaction."""

from alembic import op

revision = "0039_context_compaction"
down_revision = "0038_chat_attachments"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE session_context_summaries (
          session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE,
          tenant_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          summarized_until_run_id TEXT REFERENCES chat_runs(id) ON DELETE SET NULL,
          summarized_until_created_at TIMESTAMPTZ,
          summarized_turns INTEGER NOT NULL DEFAULT 0 CHECK (summarized_turns >= 0),
          source_chars INTEGER NOT NULL DEFAULT 0 CHECK (source_chars >= 0),
          model_name TEXT NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          FOREIGN KEY (tenant_id, user_id) REFERENCES identity_users(tenant_id, id)
        );
        CREATE INDEX session_context_summaries_owner
          ON session_context_summaries(tenant_id, user_id, updated_at DESC);
    """)


def downgrade() -> None:
    op.execute("DROP TABLE session_context_summaries;")
