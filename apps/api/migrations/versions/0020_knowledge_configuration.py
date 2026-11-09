"""Persist KB strategies and immutable per-index chunking snapshots."""

from alembic import op

revision = "0020_knowledge_configuration"
down_revision = "0019_governance_quotas"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(r"""
        ALTER TABLE knowledge_bases
          ADD COLUMN chunking_config JSONB NOT NULL DEFAULT
          '{"mode": "general", "separator": "\n\n", "max_chunk_chars": 800, "chunk_overlap": 100, "remove_extra_spaces": true, "remove_urls_emails": false}'::jsonb,
          ADD COLUMN retrieval_config JSONB NOT NULL DEFAULT
          '{"search_method": "hybrid", "top_k": 5, "score_threshold_enabled": true, "score_threshold": 0.45, "reranking_mode": "weighted_score", "vector_weight": 0.7, "keyword_weight": 0.3, "reranking_enable": false, "reranking_model": null}'::jsonb;
        ALTER TABLE knowledge_index_jobs ADD COLUMN chunking_config JSONB;
    """)


def downgrade() -> None:
    op.execute("""
        ALTER TABLE knowledge_index_jobs DROP COLUMN chunking_config;
        ALTER TABLE knowledge_bases DROP COLUMN retrieval_config, DROP COLUMN chunking_config;
    """)
