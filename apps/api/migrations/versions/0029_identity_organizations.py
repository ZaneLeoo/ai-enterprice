"""Separate organizations from tenant security boundaries."""

from alembic import op

revision = "0029_identity_organizations"
down_revision = "0028_identity_admin_directories"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE identity_organizations (
            tenant_id TEXT NOT NULL REFERENCES identity_tenants(id) ON DELETE CASCADE,
            id TEXT NOT NULL,
            code TEXT NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
            name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
            description TEXT NOT NULL DEFAULT '',
            enabled BOOLEAN NOT NULL DEFAULT true,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (tenant_id,id),
            UNIQUE (tenant_id,code)
        );
        INSERT INTO identity_organizations(tenant_id,id,code,name,description,enabled)
            SELECT id,id,code,name,description,enabled FROM identity_tenants;
        ALTER TABLE identity_departments ADD COLUMN organization_id TEXT;
        UPDATE identity_departments d SET organization_id=d.tenant_id;
        ALTER TABLE identity_departments ALTER COLUMN organization_id SET NOT NULL;
        ALTER TABLE identity_departments ADD CONSTRAINT identity_departments_organization_fkey
            FOREIGN KEY (tenant_id,organization_id)
            REFERENCES identity_organizations(tenant_id,id) ON DELETE RESTRICT;
        ALTER TABLE identity_departments DROP CONSTRAINT IF EXISTS identity_departments_code_key;
        ALTER TABLE identity_departments DROP CONSTRAINT IF EXISTS identity_departments_tenant_id_code_key;
        ALTER TABLE identity_departments ADD CONSTRAINT identity_departments_org_code_key
            UNIQUE (tenant_id,organization_id,code);
        CREATE INDEX identity_organizations_tenant ON identity_organizations(tenant_id,name,id);
        CREATE INDEX identity_departments_organization
            ON identity_departments(tenant_id,organization_id,parent_id,name);
    """)


def downgrade() -> None:
    op.execute("""
        DROP INDEX identity_departments_organization;
        ALTER TABLE identity_departments DROP CONSTRAINT identity_departments_org_code_key;
        ALTER TABLE identity_departments ADD CONSTRAINT identity_departments_code_key
            UNIQUE (tenant_id,code);
        ALTER TABLE identity_departments DROP CONSTRAINT identity_departments_organization_fkey;
        ALTER TABLE identity_departments DROP COLUMN organization_id;
        DROP INDEX identity_organizations_tenant;
        DROP TABLE identity_organizations;
    """)
