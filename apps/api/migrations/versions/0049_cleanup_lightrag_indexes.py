"""Clean up legacy LightRAG indexes and mark affected documents for PostgreSQL republish."""

from alembic import op

revision = "0049_cleanup_lightrag_indexes"
down_revision = "0048_knowledge_pg_unified_search"
branch_labels = None
depends_on = None

ENGINE_UPGRADE_NOTICE = "检索引擎已升级至 PostgreSQL，请重新发布或重新上传文档。"


def upgrade() -> None:
    op.execute(f"""
        CREATE TEMP TABLE _lightrag_affected_docs ON COMMIT DROP AS
        SELECT DISTINCT d.tenant_id, d.id AS document_id, d.current_version
        FROM knowledge_documents d
        JOIN knowledge_index_jobs j
          ON j.tenant_id = d.tenant_id AND j.id = d.active_index_job_id
        WHERE j.engine = 'lightrag' AND d.status <> 'deleted';

        UPDATE knowledge_documents d
        SET active_index_job_id = NULL,
            published_version = NULL,
            last_error = '{ENGINE_UPGRADE_NOTICE}',
            updated_at = now()
        FROM _lightrag_affected_docs a
        WHERE d.tenant_id = a.tenant_id AND d.id = a.document_id;

        UPDATE knowledge_documents d
        SET active_index_job_id = NULL,
            published_version = NULL
        FROM knowledge_index_jobs j
        WHERE j.tenant_id = d.tenant_id
          AND j.id = d.active_index_job_id
          AND j.engine = 'lightrag';

        UPDATE knowledge_document_drafts dr
        SET status = 'ready',
            error_message = '{ENGINE_UPGRADE_NOTICE}',
            updated_at = now()
        FROM _lightrag_affected_docs a
        WHERE dr.tenant_id = a.tenant_id
          AND dr.document_id = a.document_id
          AND dr.document_version = a.current_version
          AND dr.status <> 'deleted'
          AND jsonb_typeof(dr.chunks) = 'array'
          AND jsonb_array_length(dr.chunks) > 0;

        UPDATE knowledge_index_jobs
        SET retry_of = NULL
        WHERE retry_of IN (SELECT id FROM knowledge_index_jobs WHERE engine = 'lightrag');

        DELETE FROM knowledge_chunks c
        USING knowledge_index_jobs j
        WHERE c.tenant_id = j.tenant_id
          AND c.job_id = j.id
          AND j.engine = 'lightrag';

        DELETE FROM knowledge_index_jobs
        WHERE engine = 'lightrag';

        ALTER TABLE knowledge_index_jobs
          DROP CONSTRAINT IF EXISTS knowledge_index_jobs_engine_check;
        ALTER TABLE knowledge_index_jobs
          ADD CONSTRAINT knowledge_index_jobs_engine_check
          CHECK (engine IN ('legacy', 'postgres'));

        UPDATE knowledge_bases
        SET active_release_id = NULL,
            release_profile = NULL,
            release_models = '{{}}'::jsonb
        WHERE active_release_id IS NOT NULL
           OR release_profile IS NOT NULL
           OR release_models <> '{{}}'::jsonb;
    """)


def downgrade() -> None:
    # Deleted LightRAG rows are intentionally not migrated or resurrected; only relax the check.
    op.execute("""
        ALTER TABLE knowledge_index_jobs
          DROP CONSTRAINT IF EXISTS knowledge_index_jobs_engine_check;
        ALTER TABLE knowledge_index_jobs
          ADD CONSTRAINT knowledge_index_jobs_engine_check
          CHECK (engine IN ('legacy', 'postgres', 'lightrag'));
    """)
