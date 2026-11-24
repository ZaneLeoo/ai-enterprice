"""Add PostgreSQL unified search tsvector GIN and pgvector HNSW indexes."""

from alembic import op

revision = "0048_knowledge_pg_unified_search"
down_revision = "0047_scheduled_tasks"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE knowledge_index_jobs
          DROP CONSTRAINT IF EXISTS knowledge_index_jobs_engine_check;
        ALTER TABLE knowledge_index_jobs
          ADD CONSTRAINT knowledge_index_jobs_engine_check
          CHECK (engine IN ('legacy', 'postgres', 'lightrag'));

        ALTER TABLE knowledge_chunks
          ADD COLUMN IF NOT EXISTS search_tsv tsvector;
        ALTER TABLE knowledge_child_chunks
          ADD COLUMN IF NOT EXISTS search_tsv tsvector;

        UPDATE knowledge_chunks
        SET search_tsv = to_tsvector('simple', content)
        WHERE search_tsv IS NULL;

        UPDATE knowledge_child_chunks
        SET search_tsv = to_tsvector('simple', content)
        WHERE search_tsv IS NULL;

        CREATE INDEX IF NOT EXISTS knowledge_chunks_search_tsv_gin
          ON knowledge_chunks USING gin (search_tsv);
        CREATE INDEX IF NOT EXISTS knowledge_child_chunks_search_tsv_gin
          ON knowledge_child_chunks USING gin (search_tsv);

        CREATE INDEX IF NOT EXISTS knowledge_chunks_embedding_hnsw
          ON knowledge_chunks USING hnsw (embedding vector_cosine_ops)
          WITH (m = 16, ef_construction = 64);
        CREATE INDEX IF NOT EXISTS knowledge_child_chunks_embedding_hnsw
          ON knowledge_child_chunks USING hnsw (embedding vector_cosine_ops)
          WITH (m = 16, ef_construction = 64);
    """)


def downgrade() -> None:
    op.execute("""
        DROP INDEX IF EXISTS knowledge_child_chunks_embedding_hnsw;
        DROP INDEX IF EXISTS knowledge_chunks_embedding_hnsw;
        DROP INDEX IF EXISTS knowledge_child_chunks_search_tsv_gin;
        DROP INDEX IF EXISTS knowledge_chunks_search_tsv_gin;

        ALTER TABLE knowledge_child_chunks
          DROP COLUMN IF EXISTS search_tsv;
        ALTER TABLE knowledge_chunks
          DROP COLUMN IF EXISTS search_tsv;

        UPDATE knowledge_index_jobs SET engine = 'legacy' WHERE engine = 'postgres';
        ALTER TABLE knowledge_index_jobs
          DROP CONSTRAINT IF EXISTS knowledge_index_jobs_engine_check;
        ALTER TABLE knowledge_index_jobs
          ADD CONSTRAINT knowledge_index_jobs_engine_check
          CHECK (engine IN ('legacy', 'lightrag'));
    """)
