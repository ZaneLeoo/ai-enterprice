"""Tenant-scoped local accounts, roles, permissions and explicit resource grants."""

from alembic import op

revision = "0010_identity_model"
down_revision = "0009_session_lifecycle"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE identity_tenants (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled BOOLEAN NOT NULL DEFAULT true,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE identity_users (
            tenant_id TEXT NOT NULL REFERENCES identity_tenants(id), id TEXT NOT NULL,
            username TEXT NOT NULL CHECK (username ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
            display_name TEXT NOT NULL, password_hash TEXT,
            enabled BOOLEAN NOT NULL DEFAULT false,
            credential_version INTEGER NOT NULL DEFAULT 1 CHECK (credential_version>0),
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,username),
            CHECK (NOT enabled OR password_hash IS NOT NULL)
        );
        CREATE TABLE identity_roles (
            tenant_id TEXT NOT NULL REFERENCES identity_tenants(id), id TEXT NOT NULL,
            name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
            enabled BOOLEAN NOT NULL DEFAULT true,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,name)
        );
        CREATE TABLE identity_permissions (
            code TEXT PRIMARY KEY, description TEXT NOT NULL
        );
        INSERT INTO identity_permissions(code,description) VALUES
            ('chat.use','使用聊天与自己拥有的会话'),
            ('agent.use','使用已授权的 Agent'),
            ('skill.use','使用已授权的 Skill'),
            ('tool.use','使用已授权的工具'),
            ('knowledge_base.use','检索已授权的知识库'),
            ('ui_component.use','展示已授权的业务组件'),
            ('console.manage','管理平台配置和本地账号'),
            ('usage.read','查询授权范围内的用量'),
            ('audit.read','查询授权范围内的审计');
        CREATE TABLE identity_user_roles (
            tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, role_id TEXT NOT NULL,
            PRIMARY KEY (tenant_id,user_id,role_id),
            FOREIGN KEY (tenant_id,user_id) REFERENCES identity_users(tenant_id,id) ON DELETE CASCADE,
            FOREIGN KEY (tenant_id,role_id) REFERENCES identity_roles(tenant_id,id) ON DELETE CASCADE
        );
        CREATE TABLE identity_role_permissions (
            tenant_id TEXT NOT NULL, role_id TEXT NOT NULL,
            permission TEXT NOT NULL REFERENCES identity_permissions(code),
            PRIMARY KEY (tenant_id,role_id,permission),
            FOREIGN KEY (tenant_id,role_id) REFERENCES identity_roles(tenant_id,id) ON DELETE CASCADE
        );
        CREATE TABLE identity_resource_grants (
            tenant_id TEXT NOT NULL, role_id TEXT NOT NULL,
            resource_type TEXT NOT NULL CHECK (resource_type IN
                ('agent','skill','tool','knowledge_base','ui_component')),
            resource_id TEXT NOT NULL CHECK
                (length(resource_id) BETWEEN 1 AND 220 AND position('*' IN resource_id)=0),
            PRIMARY KEY (tenant_id,role_id,resource_type,resource_id),
            FOREIGN KEY (tenant_id,role_id) REFERENCES identity_roles(tenant_id,id) ON DELETE CASCADE
        );
        CREATE INDEX identity_grant_lookup
            ON identity_resource_grants(tenant_id,resource_type,resource_id,role_id);
        CREATE TABLE identity_sessions (
            token_hash TEXT PRIMARY KEY CHECK (length(token_hash)=64),
            tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
            credential_version INTEGER NOT NULL CHECK (credential_version>0),
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL,
            FOREIGN KEY (tenant_id,user_id) REFERENCES identity_users(tenant_id,id) ON DELETE CASCADE
        );
        CREATE INDEX identity_session_owner ON identity_sessions(tenant_id,user_id);
        CREATE INDEX identity_session_expiry ON identity_sessions(expires_at);
        INSERT INTO identity_tenants(id,name) VALUES ('demo-enterprise','本地企业');
        INSERT INTO identity_tenants(id,name)
            SELECT DISTINCT tenant_id,tenant_id FROM chat_sessions ON CONFLICT DO NOTHING;
        INSERT INTO identity_users(tenant_id,id,username,display_name)
            SELECT DISTINCT tenant_id,user_id,'legacy-' || md5(user_id),'历史会话所有者'
            FROM chat_sessions ON CONFLICT DO NOTHING;
    """)


def downgrade() -> None:
    op.execute("""
        DROP TABLE identity_sessions;
        DROP TABLE identity_resource_grants;
        DROP TABLE identity_role_permissions;
        DROP TABLE identity_user_roles;
        DROP TABLE identity_permissions;
        DROP TABLE identity_roles;
        DROP TABLE identity_users;
        DROP TABLE identity_tenants;
    """)
