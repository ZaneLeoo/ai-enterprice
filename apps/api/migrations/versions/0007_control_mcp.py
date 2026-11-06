"""MCP connection catalog; endpoint credentials are stored encrypted."""

from alembic import op

revision = "0007_control_mcp"
down_revision = "0006_control_tools"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE control_mcp_servers (
            id TEXT PRIMARY KEY, display_name TEXT NOT NULL UNIQUE, url TEXT NOT NULL UNIQUE,
            encrypted_token BYTEA, enabled BOOLEAN NOT NULL DEFAULT true,
            connection_version INTEGER NOT NULL DEFAULT 1, sync_revision INTEGER NOT NULL DEFAULT 0,
            last_sync_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        ALTER TABLE control_tools ADD CONSTRAINT tool_server_fk
            FOREIGN KEY(server_id) REFERENCES control_mcp_servers(id);
    """)


def downgrade() -> None:
    op.execute("""
        DELETE FROM control_tool_versions WHERE tool_id IN (SELECT id FROM control_tools WHERE source='mcp');
        DELETE FROM control_tools WHERE source='mcp';
        ALTER TABLE control_tools DROP CONSTRAINT tool_server_fk;
        DROP TABLE control_mcp_servers;
    """)
