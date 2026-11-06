"""Unified code-registered and remotely discovered tool inventory."""

from alembic import op

revision = "0006_control_tools"
down_revision = "0005_control_skills"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE control_tools (
            id TEXT PRIMARY KEY, source TEXT NOT NULL CHECK(source IN ('builtin','mcp')),
            server_id TEXT, name TEXT NOT NULL, display_name TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
            enabled BOOLEAN NOT NULL DEFAULT false, current_version INTEGER, observed_version INTEGER,
            revision_seq INTEGER NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            CHECK((source='mcp') = (server_id IS NOT NULL)), UNIQUE(server_id,name)
        );
        CREATE TABLE control_tool_versions (
            tool_id TEXT NOT NULL REFERENCES control_tools(id), version INTEGER NOT NULL,
            spec JSONB NOT NULL, fingerprint TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(tool_id,version)
        );
        ALTER TABLE control_skill_versions ADD COLUMN tools JSONB NOT NULL DEFAULT '[]'::jsonb;
    """)


def downgrade() -> None:
    op.execute("""
        ALTER TABLE control_skill_versions DROP COLUMN tools;
        DROP TABLE control_tool_versions;
        DROP TABLE control_tools;
    """)
