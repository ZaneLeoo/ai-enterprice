"""Agent drafts, immutable published versions and active version pointer."""

from alembic import op

revision = "0004_control_agents"
down_revision = "0003_control_models"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE control_agents (
            id TEXT PRIMARY KEY, draft_model_id TEXT NOT NULL REFERENCES control_models(id),
            draft JSONB NOT NULL, enabled BOOLEAN NOT NULL DEFAULT true,
            published_version INTEGER, revision_seq INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE control_agent_versions (
            agent_id TEXT NOT NULL REFERENCES control_agents(id), version INTEGER NOT NULL,
            model_id TEXT NOT NULL, model_version INTEGER NOT NULL, config JSONB NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(agent_id,version),
            FOREIGN KEY(model_id,model_version) REFERENCES control_model_versions(model_id,version)
        );
    """)


def downgrade() -> None:
    op.execute("DROP TABLE control_agent_versions; DROP TABLE control_agents;")
