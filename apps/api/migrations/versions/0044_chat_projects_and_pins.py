"""Add chat_projects folders and session pinning / project membership columns."""

from alembic import op

revision = "0044_chat_projects_and_pins"
down_revision = "0043_attachment_visual_parsing"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE chat_projects (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          instructions TEXT NOT NULL DEFAULT '',
          icon TEXT NOT NULL DEFAULT 'folder',
          color TEXT NOT NULL DEFAULT 'blue',
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          FOREIGN KEY (tenant_id, user_id) REFERENCES identity_users(tenant_id, id)
        );
        CREATE INDEX chat_projects_owner
          ON chat_projects(tenant_id, user_id, updated_at DESC);

        ALTER TABLE chat_sessions
          ADD COLUMN project_id TEXT REFERENCES chat_projects(id) ON DELETE SET NULL,
          ADD COLUMN pinned_at TIMESTAMPTZ;

        CREATE INDEX chat_sessions_project
          ON chat_sessions(tenant_id, user_id, project_id, updated_at DESC)
          WHERE project_id IS NOT NULL;
        CREATE INDEX chat_sessions_pinned
          ON chat_sessions(tenant_id, user_id, pinned_at DESC)
          WHERE pinned_at IS NOT NULL;
    """)


def downgrade() -> None:
    op.execute("""
        DROP INDEX IF EXISTS chat_sessions_pinned;
        DROP INDEX IF EXISTS chat_sessions_project;
        ALTER TABLE chat_sessions
          DROP COLUMN IF EXISTS pinned_at,
          DROP COLUMN IF EXISTS project_id;
        DROP TABLE IF EXISTS chat_projects;
    """)
