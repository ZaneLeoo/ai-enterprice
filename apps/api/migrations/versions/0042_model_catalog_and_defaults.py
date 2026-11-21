"""Persist system default models and models.dev catalog cache for V2-26."""

from alembic import op

revision = "0042_model_catalog_and_defaults"
down_revision = "0041_chat_interactions_feedback"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE control_system_default_models (
          id TEXT PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
          llm_model_id TEXT REFERENCES control_models(id) ON DELETE SET NULL,
          vision_model_id TEXT REFERENCES control_models(id) ON DELETE SET NULL,
          embedding_model_id TEXT REFERENCES control_models(id) ON DELETE SET NULL,
          rerank_model_id TEXT REFERENCES control_models(id) ON DELETE SET NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );

        INSERT INTO control_system_default_models (id)
        VALUES ('default')
        ON CONFLICT (id) DO NOTHING;

        CREATE TABLE control_model_catalog_cache (
          id TEXT PRIMARY KEY DEFAULT 'models.dev' CHECK (id = 'models.dev'),
          source_url TEXT NOT NULL,
          provider_count INTEGER NOT NULL DEFAULT 0,
          model_count INTEGER NOT NULL DEFAULT 0,
          entries JSONB NOT NULL DEFAULT '{}'::jsonb,
          synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
    """)


def downgrade() -> None:
    op.execute("""
        DROP TABLE control_model_catalog_cache;
        DROP TABLE control_system_default_models;
    """)
