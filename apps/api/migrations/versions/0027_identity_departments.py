"""Add tenant-scoped department hierarchy and user department membership."""

from alembic import op

revision = "0027_identity_departments"
down_revision = "0026_run_worker_dispatch"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE identity_departments (
            tenant_id TEXT NOT NULL REFERENCES identity_tenants(id) ON DELETE CASCADE,
            id TEXT NOT NULL,
            code TEXT NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
            name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
            parent_id TEXT,
            enabled BOOLEAN NOT NULL DEFAULT true,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (tenant_id,id),
            UNIQUE (tenant_id,code),
            FOREIGN KEY (tenant_id,parent_id)
                REFERENCES identity_departments(tenant_id,id)
                ON DELETE RESTRICT
        );
        CREATE INDEX identity_departments_parent
            ON identity_departments(tenant_id,parent_id,name);
        ALTER TABLE identity_users ADD COLUMN department_id TEXT;
        ALTER TABLE identity_users ADD CONSTRAINT identity_users_department_fkey
            FOREIGN KEY (tenant_id,department_id)
            REFERENCES identity_departments(tenant_id,id)
            ON DELETE RESTRICT;
        CREATE INDEX identity_users_department
            ON identity_users(tenant_id,department_id,display_name);
    """)


def downgrade() -> None:
    op.execute("""
        DROP INDEX identity_users_department;
        ALTER TABLE identity_users DROP CONSTRAINT identity_users_department_fkey;
        ALTER TABLE identity_users DROP COLUMN department_id;
        DROP INDEX identity_departments_parent;
        DROP TABLE identity_departments;
    """)
