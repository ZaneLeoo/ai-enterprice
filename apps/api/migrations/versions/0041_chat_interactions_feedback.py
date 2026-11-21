"""Linear edit/regenerate superseding and message quality feedback table for V2-07."""

from alembic import op

revision = "0041_chat_interactions_feedback"
down_revision = "0040_user_memories"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE chat_runs ADD COLUMN superseded_at TIMESTAMPTZ;
        ALTER TABLE chat_messages ADD COLUMN superseded_at TIMESTAMPTZ;

        CREATE INDEX chat_runs_session_active
          ON chat_runs(session_id, created_at)
          WHERE superseded_at IS NULL;
        CREATE INDEX chat_messages_session_active
          ON chat_messages(session_id, created_at)
          WHERE superseded_at IS NULL;

        CREATE TABLE message_feedback (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
          run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
          rating TEXT NOT NULL CHECK (rating IN ('positive', 'negative')),
          reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 60),
          comment TEXT NOT NULL DEFAULT '' CHECK (length(comment) <= 500),
          agent_id TEXT,
          agent_name TEXT NOT NULL DEFAULT '',
          model_name TEXT NOT NULL DEFAULT '',
          prompt_preview TEXT NOT NULL DEFAULT '',
          reply_preview TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          UNIQUE (run_id, tenant_id, user_id),
          FOREIGN KEY (tenant_id, user_id) REFERENCES identity_users(tenant_id, id) ON DELETE CASCADE
        );

        CREATE INDEX message_feedback_admin_list
          ON message_feedback(created_at DESC, id DESC);
        CREATE INDEX message_feedback_tenant_rating
          ON message_feedback(tenant_id, rating, created_at DESC);
    """)


def downgrade() -> None:
    op.execute("""
        DROP TABLE message_feedback;
        DROP INDEX chat_messages_session_active;
        DROP INDEX chat_runs_session_active;
        ALTER TABLE chat_messages DROP COLUMN superseded_at;
        ALTER TABLE chat_runs DROP COLUMN superseded_at;
    """)
