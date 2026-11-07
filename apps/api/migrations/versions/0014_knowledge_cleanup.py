"""Persist deletion cleanup intent across storage failures and restarts."""

from alembic import op

revision = "0014_knowledge_cleanup"
down_revision = "0013_knowledge_index"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE knowledge_documents ADD COLUMN cleanup_pending BOOLEAN NOT NULL DEFAULT false"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE knowledge_documents DROP COLUMN cleanup_pending")
