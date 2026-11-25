"""Add encrypted MCP custom headers, timeout, user context forwarding and external username mapping."""

from alembic import op

revision = "0051_mcp_headers_user_mapping"
down_revision = "0050_drop_legacy_release_columns"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE control_mcp_servers
          ADD COLUMN IF NOT EXISTS encrypted_headers bytea,
          ADD COLUMN IF NOT EXISTS header_names text[] NOT NULL DEFAULT '{}',
          ADD COLUMN IF NOT EXISTS timeout_seconds integer NOT NULL DEFAULT 30
            CHECK (timeout_seconds BETWEEN 5 AND 120),
          ADD COLUMN IF NOT EXISTS forward_user_context boolean NOT NULL DEFAULT false,
          ADD COLUMN IF NOT EXISTS default_mapped_username text,
          ADD COLUMN IF NOT EXISTS user_mappings jsonb NOT NULL DEFAULT '{}'::jsonb;

        ALTER TABLE identity_users
          ADD COLUMN IF NOT EXISTS external_username text;
    """)


def downgrade() -> None:
    op.execute("""
        ALTER TABLE identity_users
          DROP COLUMN IF EXISTS external_username;

        ALTER TABLE control_mcp_servers
          DROP COLUMN IF EXISTS user_mappings,
          DROP COLUMN IF EXISTS default_mapped_username,
          DROP COLUMN IF EXISTS forward_user_context,
          DROP COLUMN IF EXISTS timeout_seconds,
          DROP COLUMN IF EXISTS header_names,
          DROP COLUMN IF EXISTS encrypted_headers;
    """)
