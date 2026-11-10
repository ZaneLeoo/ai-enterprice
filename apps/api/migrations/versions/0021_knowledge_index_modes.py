"""Parent/child leaves, zero-vector economical indexes and registry model bindings."""

from alembic import op

revision = "0021_knowledge_index_modes"
down_revision = "0020_knowledge_configuration"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE knowledge_bases
          ADD COLUMN indexing_technique TEXT NOT NULL DEFAULT 'high_quality'
            CHECK (indexing_technique IN ('high_quality','economical')),
          ADD COLUMN keyword_number INTEGER NOT NULL DEFAULT 10 CHECK (keyword_number BETWEEN 1 AND 30),
          ADD COLUMN embedding_model_id TEXT REFERENCES control_models(id),
          ADD COLUMN reranking_model_id TEXT GENERATED ALWAYS AS (retrieval_config->>'reranking_model_id') STORED
            REFERENCES control_models(id),
          ADD CONSTRAINT knowledge_economical_general CHECK
            (indexing_technique<>'economical' OR chunking_config->>'mode'='general');
        ALTER TABLE knowledge_index_jobs
          ADD COLUMN indexing_technique TEXT NOT NULL DEFAULT 'high_quality'
            CHECK (indexing_technique IN ('high_quality','economical')),
          ADD COLUMN keyword_number INTEGER NOT NULL DEFAULT 10 CHECK (keyword_number BETWEEN 1 AND 30),
          ADD COLUMN embedding_model_id TEXT,
          ADD COLUMN embedding_model_version INTEGER,
          ADD CONSTRAINT knowledge_index_embedding_ref FOREIGN KEY(embedding_model_id,embedding_model_version)
            REFERENCES control_model_versions(model_id,version),
          ADD CONSTRAINT knowledge_index_embedding_pair CHECK
            ((embedding_model_id IS NULL) = (embedding_model_version IS NULL));
        ALTER TABLE knowledge_chunks ALTER COLUMN embedding DROP NOT NULL,
          ADD COLUMN keywords TEXT[] NOT NULL DEFAULT '{}';
        UPDATE knowledge_bases SET chunking_config=
          '{"parent_mode": "paragraph", "parent_separator": "\\n\\n", "parent_max_chunk_chars": 1024, "child_separator": "\\n", "child_max_chunk_chars": 400}'::jsonb || chunking_config,
          retrieval_config='{"reranking_model_id": null}'::jsonb || retrieval_config;
        CREATE INDEX knowledge_keywords_gin ON knowledge_chunks USING gin(keywords);
        CREATE TABLE knowledge_child_chunks (
          tenant_id TEXT NOT NULL, job_id TEXT NOT NULL, parent_ordinal INTEGER NOT NULL,
          ordinal INTEGER NOT NULL CHECK (ordinal>=0), start_char INTEGER NOT NULL CHECK (start_char>=0),
          end_char INTEGER NOT NULL CHECK (end_char>start_char), content TEXT NOT NULL CHECK (length(content)>0),
          keywords TEXT[] NOT NULL DEFAULT '{}', embedding vector(1024) NOT NULL,
          PRIMARY KEY(tenant_id,job_id,parent_ordinal,ordinal),
          FOREIGN KEY(tenant_id,job_id,parent_ordinal)
            REFERENCES knowledge_chunks(tenant_id,job_id,ordinal) ON DELETE CASCADE
        );
    """)


def downgrade() -> None:
    # Source documents and ACL survive. New derived indexes cannot be read by the
    # old non-null vector schema, so explicitly invalidate them rather than invent vectors.
    op.execute("""
        CREATE TEMP TABLE knowledge_downgrade_jobs ON COMMIT DROP AS
          SELECT j.tenant_id,j.id FROM knowledge_index_jobs j
          WHERE j.indexing_technique='economical' OR j.chunking_config->>'mode'='parent_child'
          OR EXISTS (SELECT 1 FROM knowledge_chunks c
            WHERE c.tenant_id=j.tenant_id AND c.job_id=j.id AND c.embedding IS NULL);
        UPDATE knowledge_documents d SET active_index_job_id=NULL FROM knowledge_downgrade_jobs j
          WHERE d.tenant_id=j.tenant_id AND d.active_index_job_id=j.id;
        DELETE FROM knowledge_chunks c USING knowledge_downgrade_jobs j
          WHERE c.tenant_id=j.tenant_id AND c.job_id=j.id;
        UPDATE knowledge_index_jobs j SET status='cancelled',error_code='index_rebuild_required',
          error_message='索引模式迁移已回退，请重建通用高质量索引。',finished_at=now()
          FROM knowledge_downgrade_jobs x WHERE j.tenant_id=x.tenant_id AND j.id=x.id;
        UPDATE knowledge_bases SET chunking_config=jsonb_set(chunking_config -
          ARRAY['parent_mode','parent_separator','parent_max_chunk_chars','child_separator','child_max_chunk_chars'],
          '{mode}', '"general"'), retrieval_config=retrieval_config-'reranking_model_id';
        UPDATE knowledge_bases SET retrieval_config=jsonb_set(retrieval_config,'{search_method}','"full_text"')
          WHERE retrieval_config->>'search_method'='inverted_index';
        UPDATE knowledge_index_jobs SET chunking_config=jsonb_set(chunking_config -
          ARRAY['parent_mode','parent_separator','parent_max_chunk_chars','child_separator','child_max_chunk_chars'],
          '{mode}', '"general"') WHERE chunking_config IS NOT NULL;
        DROP TABLE knowledge_child_chunks;
        DROP INDEX knowledge_keywords_gin;
        ALTER TABLE knowledge_chunks DROP COLUMN keywords, ALTER COLUMN embedding SET NOT NULL;
        ALTER TABLE knowledge_index_jobs DROP CONSTRAINT knowledge_index_embedding_pair,
          DROP CONSTRAINT knowledge_index_embedding_ref, DROP COLUMN embedding_model_version,
          DROP COLUMN embedding_model_id, DROP COLUMN keyword_number, DROP COLUMN indexing_technique;
        ALTER TABLE knowledge_bases DROP CONSTRAINT knowledge_economical_general,
          DROP COLUMN reranking_model_id, DROP COLUMN embedding_model_id,
          DROP COLUMN keyword_number, DROP COLUMN indexing_technique;
    """)
