"""Persist default Office document template style for V2-08."""

from alembic import op

revision = "0045_office_template_settings"
down_revision = "0044_chat_projects_and_pins"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE control_office_settings (
          id TEXT PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
          default_style TEXT NOT NULL DEFAULT 'business_blue'
            CHECK (default_style IN ('business_blue', 'minimal_mono', 'executive_report')),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );

        INSERT INTO control_office_settings (id, default_style)
        VALUES ('default', 'business_blue')
        ON CONFLICT (id) DO NOTHING;
    """)


def downgrade() -> None:
    op.execute("""
        DROP TABLE control_office_settings;
    """)
