"""Add organization profile fields and safe empty-tenant deletion."""

from alembic import op

revision = "0028_identity_admin_directories"
down_revision = "0027_identity_departments"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE identity_tenants ADD COLUMN code TEXT;
        UPDATE identity_tenants SET code=id WHERE code IS NULL;
        ALTER TABLE identity_tenants ALTER COLUMN code SET NOT NULL;
        ALTER TABLE identity_tenants ADD CONSTRAINT identity_tenants_code_check
          CHECK (code ~ '^[a-z0-9][a-z0-9._-]{0,79}$');
        ALTER TABLE identity_tenants ADD CONSTRAINT identity_tenants_code_key UNIQUE(code);
        ALTER TABLE identity_tenants ADD COLUMN description TEXT NOT NULL DEFAULT '';
        ALTER TABLE identity_tenants ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
    """)


def downgrade() -> None:
    op.execute("""
        ALTER TABLE identity_tenants DROP COLUMN description;
        ALTER TABLE identity_tenants DROP COLUMN updated_at;
        ALTER TABLE identity_tenants DROP CONSTRAINT identity_tenants_code_key;
        ALTER TABLE identity_tenants DROP CONSTRAINT identity_tenants_code_check;
        ALTER TABLE identity_tenants DROP COLUMN code;
    """)
