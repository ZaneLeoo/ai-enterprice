"""Grant enabled published Agents to existing enabled roles in the owning tenant."""

from alembic import op
from sqlalchemy import String, bindparam, text

from eap_api.config import get_settings

revision = "0056_role_agent_permissions"
down_revision = "0055_run_usage_telemetry"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE identity_role_agents (
            tenant_id TEXT NOT NULL,
            role_id TEXT NOT NULL,
            agent_id TEXT NOT NULL REFERENCES control_agents(id) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (tenant_id, role_id, agent_id),
            FOREIGN KEY (tenant_id, role_id)
                REFERENCES identity_roles(tenant_id, id) ON DELETE CASCADE
        )
    """)
    op.create_index(
        "identity_role_agents_lookup", "identity_role_agents", ["tenant_id", "agent_id", "role_id"]
    )
    op.create_index("identity_role_agents_agent_idx", "identity_role_agents", ["agent_id"])
    op.execute(
        text("""
            INSERT INTO identity_role_agents(tenant_id,role_id,agent_id)
            SELECT r.tenant_id,r.id,a.id
            FROM control_agents a
            JOIN control_agent_versions v ON v.agent_id=a.id AND v.version=a.published_version
            JOIN identity_roles r ON r.tenant_id=COALESCE(
                NULLIF(TRIM(v.config->>'knowledge_tenant_id'), ''),
                NULLIF(TRIM(:default_tenant), '')
            )
            WHERE r.enabled AND a.enabled AND a.published_version IS NOT NULL
            ON CONFLICT DO NOTHING
        """).bindparams(
            bindparam("default_tenant", get_settings().identity_tenant_id, type_=String())
        )
    )


def downgrade() -> None:
    op.drop_index("identity_role_agents_agent_idx", table_name="identity_role_agents")
    op.drop_index("identity_role_agents_lookup", table_name="identity_role_agents")
    op.drop_table("identity_role_agents")
