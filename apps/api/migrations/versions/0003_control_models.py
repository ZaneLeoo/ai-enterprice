"""Model registry and immutable credential/config revisions."""

from alembic import op

revision = "0003_control_models"
down_revision = "0002_runs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE control_models (
            id TEXT PRIMARY KEY, display_name TEXT NOT NULL UNIQUE,
            enabled BOOLEAN NOT NULL DEFAULT true, current_version INTEGER NOT NULL DEFAULT 1,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE control_model_versions (
            model_id TEXT NOT NULL REFERENCES control_models(id) ON DELETE CASCADE,
            version INTEGER NOT NULL, config JSONB NOT NULL, encrypted_key BYTEA NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(model_id,version)
        );
    """)


def downgrade() -> None:
    op.execute("DROP TABLE control_model_versions; DROP TABLE control_models;")
