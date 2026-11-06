"""Stored, versioned instruction packages; never extract them on the host."""

from alembic import op

revision = "0005_control_skills"
down_revision = "0004_control_agents"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE control_skills (
            id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, enabled BOOLEAN NOT NULL DEFAULT true,
            current_version INTEGER NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE control_skill_versions (
            skill_id TEXT NOT NULL REFERENCES control_skills(id), version INTEGER NOT NULL,
            description TEXT NOT NULL, documents JSONB NOT NULL, content_hash TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(skill_id,version)
        );
    """)


def downgrade() -> None:
    op.execute("DROP TABLE control_skill_versions; DROP TABLE control_skills;")
