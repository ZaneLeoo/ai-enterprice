"""Add batch confirmation target bindings and selected indices to action_confirmations."""

from alembic import op

revision = "0054_batch_confirmations"
down_revision = "0053_v1_mcp_write_guards"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE action_confirmations
          ADD COLUMN IF NOT EXISTS target_bindings jsonb,
          ADD COLUMN IF NOT EXISTS selected_indices jsonb;

        CREATE INDEX IF NOT EXISTS confirmation_batch_ready
          ON action_confirmations(run_id, tenant_id, user_id)
          WHERE status='confirmed' AND target_bindings IS NOT NULL AND execution_consumed_at IS NULL;
    """)


def downgrade() -> None:
    op.execute("""
        DROP INDEX IF EXISTS confirmation_batch_ready;

        ALTER TABLE action_confirmations
          DROP COLUMN IF EXISTS selected_indices,
          DROP COLUMN IF EXISTS target_bindings;
    """)
