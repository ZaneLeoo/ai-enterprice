"""Store parser output metadata for knowledge document versions."""

from alembic import op

revision = "0012_knowledge_document_content"
down_revision = "0011_knowledge_base_model"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        r"""
        ALTER TABLE knowledge_document_versions
            ADD COLUMN extracted_storage_key TEXT
                CHECK (extracted_storage_key !~ '(^/|(^|/)\.\.(/|$))'),
            ADD COLUMN extracted_char_count INTEGER CHECK (extracted_char_count >= 0),
            ADD COLUMN page_count INTEGER CHECK (page_count IS NULL OR page_count > 0);
        CREATE UNIQUE INDEX knowledge_document_extracted_key
            ON knowledge_document_versions(tenant_id,extracted_storage_key)
            WHERE extracted_storage_key IS NOT NULL;
        """
    )


def downgrade() -> None:
    op.execute(
        """
        DROP INDEX knowledge_document_extracted_key;
        ALTER TABLE knowledge_document_versions
            DROP COLUMN page_count,
            DROP COLUMN extracted_char_count,
            DROP COLUMN extracted_storage_key;
        """
    )
