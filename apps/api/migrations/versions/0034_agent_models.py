"""Pin additional inference models to a published Agent version."""

from alembic import op

revision = "0034_agent_models"
down_revision = "0033_draft_chunk_size"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE control_agent_additional_models (
            agent_id TEXT NOT NULL, agent_version INTEGER NOT NULL,
            model_id TEXT NOT NULL, model_version INTEGER NOT NULL,
            PRIMARY KEY (agent_id, agent_version, model_id),
            FOREIGN KEY (agent_id, agent_version)
                REFERENCES control_agent_versions(agent_id, version) ON DELETE CASCADE,
            FOREIGN KEY (model_id, model_version)
                REFERENCES control_model_versions(model_id, version)
        );
        CREATE INDEX control_agent_additional_model_ref
            ON control_agent_additional_models(model_id, model_version);
    """)


def downgrade() -> None:
    op.execute("""
        DROP TABLE control_agent_additional_models;
        UPDATE control_agents SET draft=draft-'additional_model_ids';
        UPDATE control_agent_versions SET config=config-'additional_model_ids';
    """)
