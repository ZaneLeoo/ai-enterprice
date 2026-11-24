"""Drop retired LightRAG release columns from knowledge_bases."""

from alembic import op

revision = "0050_drop_legacy_release_columns"
down_revision = "0049_cleanup_lightrag_indexes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE knowledge_bases
          DROP COLUMN IF EXISTS active_release_id,
          DROP COLUMN IF EXISTS release_profile,
          DROP COLUMN IF EXISTS release_models;
    """)


def downgrade() -> None:
    op.execute("""
        ALTER TABLE knowledge_bases
          ADD COLUMN IF NOT EXISTS active_release_id text,
          ADD COLUMN IF NOT EXISTS release_profile text,
          ADD COLUMN IF NOT EXISTS release_models jsonb NOT NULL DEFAULT '{}'::jsonb;
    """)
