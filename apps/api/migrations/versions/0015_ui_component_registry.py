"""Versioned, code-published Generative UI component registry."""

from alembic import op

revision = "0015_ui_component_registry"
down_revision = "0014_knowledge_cleanup"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE control_ui_components (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            display_name TEXT NOT NULL,
            source TEXT NOT NULL CHECK (source IN ('assistant-ui','eap')),
            description TEXT NOT NULL DEFAULT '',
            enabled BOOLEAN NOT NULL DEFAULT true,
            revision_seq INTEGER NOT NULL DEFAULT 0 CHECK (revision_seq>=0),
            current_version INTEGER,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE control_ui_component_versions (
            component_id TEXT NOT NULL REFERENCES control_ui_components(id) ON DELETE CASCADE,
            version INTEGER NOT NULL CHECK (version>0),
            manifest JSONB NOT NULL,
            fingerprint TEXT NOT NULL CHECK (length(fingerprint)=64),
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (component_id,version)
        );
        CREATE INDEX control_ui_component_enabled
            ON control_ui_components(enabled,display_name,id);
        """
    )


def downgrade() -> None:
    op.execute(
        """
        DROP TABLE control_ui_component_versions;
        DROP TABLE control_ui_components;
        """
    )
