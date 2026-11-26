"""Add server-side write confirmation guard and strict MCP user mapping."""

from alembic import op

revision = "0053_v1_mcp_write_guards"
down_revision = "0052_action_confirmations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE control_tools
          ADD COLUMN IF NOT EXISTS requires_confirmation boolean NOT NULL DEFAULT false;

        ALTER TABLE control_mcp_servers
          ADD COLUMN IF NOT EXISTS strict_user_mapping boolean NOT NULL DEFAULT false;

        ALTER TABLE action_confirmations
          ADD COLUMN IF NOT EXISTS target_tool_name text,
          ADD COLUMN IF NOT EXISTS target_args_hash text,
          ADD COLUMN IF NOT EXISTS execution_consumed_at timestamptz;

        CREATE INDEX IF NOT EXISTS confirmation_exec_ready
          ON action_confirmations(run_id, target_tool_name, target_args_hash)
          WHERE status='confirmed' AND execution_consumed_at IS NULL;
    """)


def downgrade() -> None:
    op.execute("""
        DROP INDEX IF EXISTS confirmation_exec_ready;

        ALTER TABLE action_confirmations
          DROP COLUMN IF EXISTS execution_consumed_at,
          DROP COLUMN IF EXISTS target_args_hash,
          DROP COLUMN IF EXISTS target_tool_name;

        ALTER TABLE control_mcp_servers
          DROP COLUMN IF EXISTS strict_user_mapping;

        ALTER TABLE control_tools
          DROP COLUMN IF EXISTS requires_confirmation;
    """)
