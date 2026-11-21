"""User-scoped cross-session personal memories and settings for V2-06."""

from alembic import op

revision = "0040_user_memories"
down_revision = "0039_context_compaction"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE user_memory_settings (
          tenant_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          enabled BOOLEAN NOT NULL DEFAULT true,
          auto_extract BOOLEAN NOT NULL DEFAULT true,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (tenant_id, user_id),
          FOREIGN KEY (tenant_id, user_id) REFERENCES identity_users(tenant_id, id) ON DELETE CASCADE
        );

        CREATE TABLE user_memories (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          content TEXT NOT NULL CHECK (length(trim(content)) > 0 AND length(content) <= 500),
          category TEXT NOT NULL DEFAULT 'general'
            CHECK (category IN ('preference', 'role', 'project', 'fact', 'general')),
          source TEXT NOT NULL DEFAULT 'manual'
            CHECK (source IN ('manual', 'explicit', 'auto')),
          source_session_id TEXT REFERENCES chat_sessions(id) ON DELETE SET NULL,
          normalized_key TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          FOREIGN KEY (tenant_id, user_id) REFERENCES identity_users(tenant_id, id) ON DELETE CASCADE
        );

        CREATE INDEX user_memories_owner_updated
          ON user_memories(tenant_id, user_id, updated_at DESC);
        CREATE UNIQUE INDEX user_memories_owner_normalized_key
          ON user_memories(tenant_id, user_id, normalized_key);
    """)


def downgrade() -> None:
    op.execute("""
        DROP TABLE user_memories;
        DROP TABLE user_memory_settings;
    """)
