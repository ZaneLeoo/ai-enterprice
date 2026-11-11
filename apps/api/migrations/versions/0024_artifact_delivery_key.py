"""Deduplicate one intended file across different model tool-call IDs."""

from alembic import op

revision = "0024_artifact_delivery_key"
down_revision = "0023_artifact_cleanup"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Preserve every historical job, including duplicates already created by a
    # model. Never delete files or cancel work as a side effect of upgrading.
    op.execute("""
        ALTER TABLE artifact_jobs ADD COLUMN file_key TEXT;
        UPDATE artifact_jobs SET file_key='legacy-' || id;
        ALTER TABLE artifact_jobs ALTER COLUMN file_key SET NOT NULL;
        ALTER TABLE artifact_jobs ALTER COLUMN file_key SET DEFAULT 'main';
        ALTER TABLE artifact_jobs ADD CONSTRAINT artifact_delivery_key
          UNIQUE(run_id,tool_id,file_key);
    """)


def downgrade() -> None:
    op.execute("ALTER TABLE artifact_jobs DROP COLUMN file_key")
