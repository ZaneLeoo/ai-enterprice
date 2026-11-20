"""Remove role permissions and Agent assignments from the identity directory."""

from alembic import op

revision = "0036_retire_role_grants"
down_revision = "0035_retire_usage_governance"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        DROP TABLE identity_role_agents;
        DROP TABLE identity_role_permissions;
        DROP TABLE identity_permissions;
    """)


def downgrade() -> None:
    """Restore the old tables without deleted historical assignments."""
    op.execute("""
        CREATE TABLE identity_permissions (
            code TEXT PRIMARY KEY, description TEXT NOT NULL
        );
        INSERT INTO identity_permissions(code,description) VALUES
            ('chat.use','使用聊天与自己拥有的会话'),
            ('agent.use','使用已授权的 Agent'),
            ('console.manage','管理平台配置和本地账号'),
            ('usage.read','查询授权范围内的用量'),
            ('audit.read','查询授权范围内的审计');
        CREATE TABLE identity_role_permissions (
            tenant_id TEXT NOT NULL, role_id TEXT NOT NULL,
            permission TEXT NOT NULL REFERENCES identity_permissions(code),
            PRIMARY KEY (tenant_id,role_id,permission),
            FOREIGN KEY (tenant_id,role_id)
                REFERENCES identity_roles(tenant_id,id) ON DELETE CASCADE
        );
        CREATE TABLE identity_role_agents (
            tenant_id TEXT NOT NULL, role_id TEXT NOT NULL,
            agent_id TEXT NOT NULL REFERENCES control_agents(id) ON DELETE CASCADE,
            PRIMARY KEY (tenant_id,role_id,agent_id),
            FOREIGN KEY (tenant_id,role_id)
                REFERENCES identity_roles(tenant_id,id) ON DELETE CASCADE
        );
        CREATE INDEX identity_role_agents_lookup
            ON identity_role_agents(tenant_id,agent_id,role_id);
    """)
