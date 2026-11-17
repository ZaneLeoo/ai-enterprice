"""Align draft chunk length with the standard chunking settings."""

from alembic import op

revision = "0033_draft_chunk_size"
down_revision = "0032_structured_knowledge"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE knowledge_document_drafts
            DROP CONSTRAINT knowledge_document_drafts_max_chunk_chars_check;
        ALTER TABLE knowledge_document_drafts
            ADD CONSTRAINT knowledge_document_drafts_max_chunk_chars_check
            CHECK(max_chunk_chars BETWEEN 100 AND 4000);
    """)


def downgrade() -> None:
    op.execute("""
        UPDATE knowledge_document_drafts SET max_chunk_chars=200 WHERE max_chunk_chars<200;
        ALTER TABLE knowledge_document_drafts
            DROP CONSTRAINT knowledge_document_drafts_max_chunk_chars_check;
        ALTER TABLE knowledge_document_drafts
            ADD CONSTRAINT knowledge_document_drafts_max_chunk_chars_check
            CHECK(max_chunk_chars BETWEEN 200 AND 4000);
    """)
