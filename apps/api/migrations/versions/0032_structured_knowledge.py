"""Editable document drafts and immutable LightRAG publication."""

from alembic import op

revision = "0032_structured_knowledge"
down_revision = "0031_remove_tool_gates"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE knowledge_bases
            ADD COLUMN analysis_model_id text REFERENCES control_models(id),
            ADD COLUMN vision_model_id text REFERENCES control_models(id),
            ADD COLUMN active_release_id text,
            ADD COLUMN release_profile text,
            ADD COLUMN release_models jsonb NOT NULL DEFAULT '{}';
        ALTER TABLE knowledge_documents ADD COLUMN published_version integer;
        ALTER TABLE knowledge_document_versions ADD COLUMN original_filename text;
        UPDATE knowledge_document_versions v SET original_filename=d.original_filename
            FROM knowledge_documents d WHERE d.tenant_id=v.tenant_id AND d.id=v.document_id;
        UPDATE knowledge_documents SET published_version=current_version
            WHERE active_index_job_id IS NOT NULL;
        ALTER TABLE knowledge_index_jobs
            ADD COLUMN engine text NOT NULL DEFAULT 'legacy'
                CHECK(engine IN ('legacy','lightrag')),
            ADD COLUMN release_id text,
            ADD COLUMN document_assets jsonb NOT NULL DEFAULT '[]';
        ALTER TABLE knowledge_chunks
            ADD COLUMN source_metadata jsonb NOT NULL DEFAULT '{}';
        CREATE TABLE knowledge_document_drafts(
            tenant_id text NOT NULL,
            document_id text NOT NULL,
            document_version integer NOT NULL,
            revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
            status text NOT NULL CHECK(status IN
                ('queued','processing','ready','publishing','published','failed','deleted')),
            parsed jsonb NOT NULL DEFAULT '{}',
            chunks jsonb NOT NULL DEFAULT '[]',
            max_chunk_chars integer NOT NULL DEFAULT 1600
                CHECK(max_chunk_chars BETWEEN 200 AND 4000),
            error_message text,
            updated_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY(tenant_id,document_id,document_version),
            FOREIGN KEY(tenant_id,document_id,document_version)
                REFERENCES knowledge_document_versions(tenant_id,document_id,version)
        );
        CREATE TABLE knowledge_processing_jobs(
            tenant_id text NOT NULL,
            id text PRIMARY KEY,
            document_id text NOT NULL,
            document_version integer NOT NULL,
            kind text NOT NULL CHECK(kind IN ('prepare','publish')),
            status text NOT NULL DEFAULT 'queued'
                CHECK(status IN ('queued','running','succeeded','failed','cancelled')),
            payload jsonb NOT NULL DEFAULT '{}',
            error_message text,
            created_at timestamptz NOT NULL DEFAULT now(),
            started_at timestamptz,
            finished_at timestamptz,
            FOREIGN KEY(tenant_id,document_id,document_version)
                REFERENCES knowledge_document_versions(tenant_id,document_id,version)
        );
        CREATE UNIQUE INDEX knowledge_processing_active
            ON knowledge_processing_jobs(tenant_id,document_id)
            WHERE status IN ('queued','running');
    """)


def downgrade() -> None:
    op.execute("""
        DELETE FROM knowledge_chunks WHERE job_id IN
            (SELECT id FROM knowledge_index_jobs WHERE engine='lightrag');
        UPDATE knowledge_documents SET active_index_job_id=NULL
            WHERE active_index_job_id IN
                (SELECT id FROM knowledge_index_jobs WHERE engine='lightrag');
        DELETE FROM knowledge_index_jobs WHERE engine='lightrag';
        DROP TABLE knowledge_processing_jobs;
        DROP TABLE knowledge_document_drafts;
        ALTER TABLE knowledge_chunks DROP COLUMN source_metadata;
        ALTER TABLE knowledge_index_jobs DROP COLUMN engine,DROP COLUMN release_id,DROP COLUMN document_assets;
        ALTER TABLE knowledge_documents DROP COLUMN published_version;
        ALTER TABLE knowledge_document_versions DROP COLUMN original_filename;
        ALTER TABLE knowledge_bases DROP COLUMN analysis_model_id,
            DROP COLUMN vision_model_id,DROP COLUMN active_release_id,
            DROP COLUMN release_profile,DROP COLUMN release_models;
    """)
