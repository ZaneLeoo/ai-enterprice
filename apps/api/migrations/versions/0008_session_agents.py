"""Allow each conversation to select a published Agent."""

from alembic import op

revision = "0008_session_agents"
down_revision = "0007_control_mcp"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE chat_sessions ADD COLUMN agent_id TEXT REFERENCES control_agents(id)")


def downgrade() -> None:
    op.execute("ALTER TABLE chat_sessions DROP COLUMN agent_id")
