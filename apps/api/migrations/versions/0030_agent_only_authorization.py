"""Use role Agent assignments as the only member resource authorization."""

from alembic import op

revision = "0030_agent_only_authorization"
down_revision = "0029_identity_organizations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE identity_role_agents (
            tenant_id TEXT NOT NULL, role_id TEXT NOT NULL,
            agent_id TEXT NOT NULL REFERENCES control_agents(id) ON DELETE CASCADE,
            PRIMARY KEY (tenant_id,role_id,agent_id),
            FOREIGN KEY (tenant_id,role_id)
                REFERENCES identity_roles(tenant_id,id) ON DELETE CASCADE
        );
        CREATE INDEX identity_role_agents_lookup ON identity_role_agents(tenant_id,agent_id,role_id);
        INSERT INTO identity_role_agents(tenant_id,role_id,agent_id)
            SELECT g.tenant_id,g.role_id,g.resource_id FROM identity_resource_grants g
            JOIN control_agents a ON a.id=g.resource_id WHERE g.resource_type='agent';
        DROP TABLE identity_resource_grants;
        DELETE FROM identity_role_permissions
            WHERE permission IN ('tool.use','skill.use','knowledge_base.use','ui_component.use');
        DELETE FROM identity_permissions
            WHERE code IN ('tool.use','skill.use','knowledge_base.use','ui_component.use');
        DROP TABLE knowledge_document_user_grants;
        DROP TABLE knowledge_document_role_grants;
        ALTER TABLE knowledge_documents DROP COLUMN access_level;
    """)


def downgrade() -> None:
    # Removed policies cannot be reconstructed. Downgrade restores their schema
    # and keeps the Agent assignments that still exist.
    op.execute("""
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
        INSERT INTO identity_resource_grants(tenant_id,role_id,resource_type,resource_id)
            SELECT tenant_id,role_id,'agent',agent_id FROM identity_role_agents;
        DROP TABLE identity_role_agents;
        INSERT INTO identity_permissions(code,description) VALUES
            ('skill.use','使用已授权的 Skill'),
            ('tool.use','使用已授权的工具'),
            ('knowledge_base.use','检索已授权的知识库'),
            ('ui_component.use','展示已授权的业务组件');
        ALTER TABLE knowledge_documents ADD COLUMN access_level TEXT NOT NULL DEFAULT 'tenant'
            CHECK (access_level IN ('tenant','restricted'));
        CREATE TABLE knowledge_document_user_grants (
            tenant_id TEXT NOT NULL, document_id TEXT NOT NULL, user_id TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (tenant_id,document_id,user_id),
            FOREIGN KEY (tenant_id,document_id)
                REFERENCES knowledge_documents(tenant_id,id) ON DELETE CASCADE,
            FOREIGN KEY (tenant_id,user_id)
                REFERENCES identity_users(tenant_id,id) ON DELETE CASCADE
        );
        CREATE TABLE knowledge_document_role_grants (
            tenant_id TEXT NOT NULL, document_id TEXT NOT NULL, role_id TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (tenant_id,document_id,role_id),
            FOREIGN KEY (tenant_id,document_id)
                REFERENCES knowledge_documents(tenant_id,id) ON DELETE CASCADE,
            FOREIGN KEY (tenant_id,role_id)
                REFERENCES identity_roles(tenant_id,id) ON DELETE CASCADE
        );
    """)
