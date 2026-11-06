"""Archive state for user-managed chat sessions."""

from alembic import op

revision = "0009_session_lifecycle"
down_revision = "0008_session_agents"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE chat_sessions ADD COLUMN archived_at TIMESTAMPTZ")
    op.execute(
        "CREATE INDEX chat_sessions_archived_owner "
        "ON chat_sessions(tenant_id,user_id,archived_at,updated_at DESC)"
    )


def downgrade() -> None:
    op.execute("DROP INDEX chat_sessions_archived_owner")
    op.execute("ALTER TABLE chat_sessions DROP COLUMN archived_at")
