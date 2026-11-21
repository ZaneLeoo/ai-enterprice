"""Add visual extraction and transcription metadata columns to chat_attachments."""

from alembic import op

revision = "0043_attachment_visual_parsing"
down_revision = "0042_model_catalog_and_defaults"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE chat_attachments
          ADD COLUMN embedded_image_count INTEGER NOT NULL DEFAULT 0 CHECK (embedded_image_count >= 0),
          ADD COLUMN scanned_page_count INTEGER NOT NULL DEFAULT 0 CHECK (scanned_page_count >= 0),
          ADD COLUMN is_scanned_pdf BOOLEAN NOT NULL DEFAULT false,
          ADD COLUMN vision_status TEXT NOT NULL DEFAULT 'none'
            CHECK (vision_status IN ('none', 'pending', 'completed', 'skipped', 'partial')),
          ADD COLUMN vision_model_name TEXT;
    """)


def downgrade() -> None:
    op.execute("""
        ALTER TABLE chat_attachments
          DROP COLUMN IF EXISTS vision_model_name,
          DROP COLUMN IF EXISTS vision_status,
          DROP COLUMN IF EXISTS is_scanned_pdf,
          DROP COLUMN IF EXISTS scanned_page_count,
          DROP COLUMN IF EXISTS embedded_image_count;
    """)
