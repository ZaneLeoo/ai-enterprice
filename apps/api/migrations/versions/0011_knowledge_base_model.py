"""Knowledge-base, document-version and document-grant metadata."""

from alembic import op

revision = "0011_knowledge_base_model"
down_revision = "0010_identity_model"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        r"""
        CREATE TABLE knowledge_bases (
            tenant_id TEXT NOT NULL REFERENCES identity_tenants(id),
            id TEXT NOT NULL,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            enabled BOOLEAN NOT NULL DEFAULT true,
            created_by_user_id TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (tenant_id,id),
            UNIQUE (tenant_id,name),
            FOREIGN KEY (tenant_id,created_by_user_id)
                REFERENCES identity_users(tenant_id,id)
        );

        CREATE TABLE knowledge_documents (
            tenant_id TEXT NOT NULL,
            id TEXT NOT NULL,
            knowledge_base_id TEXT NOT NULL,
            title TEXT NOT NULL,
            original_filename TEXT NOT NULL,
            media_type TEXT NOT NULL,
            size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
            storage_key TEXT NOT NULL,
            sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
            status TEXT NOT NULL CHECK (status IN ('uploaded','processing','ready','failed','deleted')),
            access_level TEXT NOT NULL DEFAULT 'restricted'
                CHECK (access_level IN ('tenant','restricted')),
            owner_user_id TEXT,
            current_version INTEGER NOT NULL DEFAULT 1 CHECK (current_version > 0),
            last_error TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            deleted_at TIMESTAMPTZ,
            PRIMARY KEY (tenant_id,id),
            UNIQUE (tenant_id,storage_key),
            FOREIGN KEY (tenant_id,knowledge_base_id)
                REFERENCES knowledge_bases(tenant_id,id) ON DELETE CASCADE,
            FOREIGN KEY (tenant_id,owner_user_id)
                REFERENCES identity_users(tenant_id,id),
            CHECK (storage_key !~ '(^/|(^|/)\.\.(/|$))')
        );
        CREATE INDEX knowledge_document_lookup
            ON knowledge_documents(tenant_id,knowledge_base_id,status,updated_at DESC);

        CREATE TABLE knowledge_document_versions (
            tenant_id TEXT NOT NULL,
            document_id TEXT NOT NULL,
            version INTEGER NOT NULL CHECK (version > 0),
            media_type TEXT NOT NULL,
            size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
            storage_key TEXT NOT NULL,
            sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
            status TEXT NOT NULL CHECK (status IN ('uploaded','processing','ready','failed','deleted')),
            error_message TEXT,
            uploaded_by_user_id TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (tenant_id,document_id,version),
            UNIQUE (tenant_id,storage_key),
            FOREIGN KEY (tenant_id,document_id)
                REFERENCES knowledge_documents(tenant_id,id) ON DELETE CASCADE,
            FOREIGN KEY (tenant_id,uploaded_by_user_id)
                REFERENCES identity_users(tenant_id,id),
            CHECK (storage_key !~ '(^/|(^|/)\.\.(/|$))')
        );

        CREATE TABLE knowledge_document_user_grants (
            tenant_id TEXT NOT NULL,
            document_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (tenant_id,document_id,user_id),
            FOREIGN KEY (tenant_id,document_id)
                REFERENCES knowledge_documents(tenant_id,id) ON DELETE CASCADE,
            FOREIGN KEY (tenant_id,user_id)
                REFERENCES identity_users(tenant_id,id) ON DELETE CASCADE
        );

        CREATE TABLE knowledge_document_role_grants (
            tenant_id TEXT NOT NULL,
            document_id TEXT NOT NULL,
            role_id TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (tenant_id,document_id,role_id),
            FOREIGN KEY (tenant_id,document_id)
                REFERENCES knowledge_documents(tenant_id,id) ON DELETE CASCADE,
            FOREIGN KEY (tenant_id,role_id)
                REFERENCES identity_roles(tenant_id,id) ON DELETE CASCADE
        );
        """
    )


def downgrade() -> None:
    op.execute(
        """
        DROP TABLE knowledge_document_role_grants;
        DROP TABLE knowledge_document_user_grants;
        DROP TABLE knowledge_document_versions;
        DROP TABLE knowledge_documents;
        DROP TABLE knowledge_bases;
        """
    )
