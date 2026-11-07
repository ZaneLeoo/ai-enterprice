"""Durable indexing jobs and source-versioned pgvector chunks."""

from alembic import op

revision = "0013_knowledge_index"
down_revision = "0012_knowledge_document_content"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE EXTENSION IF NOT EXISTS vector;
        CREATE TABLE knowledge_index_jobs (
            tenant_id TEXT NOT NULL,
            id TEXT NOT NULL,
            document_id TEXT NOT NULL,
            document_version INTEGER NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
            profile TEXT NOT NULL,
            model TEXT NOT NULL,
            dimensions INTEGER NOT NULL CHECK (dimensions=1024),
            chunker TEXT NOT NULL,
            chunk_count INTEGER NOT NULL DEFAULT 0 CHECK (chunk_count>=0),
            completed_chunks INTEGER NOT NULL DEFAULT 0 CHECK (completed_chunks>=0),
            error_code TEXT,
            error_message TEXT,
            retry_of TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            started_at TIMESTAMPTZ,
            finished_at TIMESTAMPTZ,
            PRIMARY KEY (tenant_id,id),
            UNIQUE (tenant_id,id,document_id,document_version),
            FOREIGN KEY (tenant_id,document_id,document_version)
                REFERENCES knowledge_document_versions(tenant_id,document_id,version) ON DELETE CASCADE,
            FOREIGN KEY (tenant_id,retry_of) REFERENCES knowledge_index_jobs(tenant_id,id)
        );
        CREATE UNIQUE INDEX knowledge_index_active
            ON knowledge_index_jobs(tenant_id,document_id) WHERE status IN ('queued','running');
        CREATE INDEX knowledge_index_queue ON knowledge_index_jobs(created_at) WHERE status='queued';
        CREATE TABLE knowledge_chunks (
            tenant_id TEXT NOT NULL,
            job_id TEXT NOT NULL,
            document_id TEXT NOT NULL,
            document_version INTEGER NOT NULL,
            ordinal INTEGER NOT NULL CHECK (ordinal>=0),
            start_char INTEGER NOT NULL CHECK (start_char>=0),
            end_char INTEGER NOT NULL CHECK (end_char>start_char),
            content TEXT NOT NULL CHECK (length(content)>0),
            content_sha256 TEXT NOT NULL,
            embedding vector(1024) NOT NULL,
            PRIMARY KEY (tenant_id,job_id,ordinal),
            FOREIGN KEY (tenant_id,job_id,document_id,document_version)
                REFERENCES knowledge_index_jobs(tenant_id,id,document_id,document_version) ON DELETE CASCADE
        );
        ALTER TABLE knowledge_documents ADD COLUMN active_index_job_id TEXT,
            ADD CONSTRAINT knowledge_active_index_fk FOREIGN KEY (tenant_id,active_index_job_id)
                REFERENCES knowledge_index_jobs(tenant_id,id);
        """
    )


def downgrade() -> None:
    op.execute(
        """
        ALTER TABLE knowledge_documents DROP COLUMN active_index_job_id;
        DROP TABLE knowledge_chunks;
        DROP TABLE knowledge_index_jobs;
        """
    )
    # Other applications may share the extension; never DROP EXTENSION CASCADE.
