"""Managed Office generation jobs and immutable, owner-scoped output versions."""

from alembic import op

revision = "0022_office_artifacts"
down_revision = "0021_knowledge_index_modes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE artifact_jobs (
          id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
          session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
          run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
          tool_call_id TEXT NOT NULL, tool_id TEXT NOT NULL, tool_version INTEGER NOT NULL,
          format TEXT NOT NULL CHECK (format IN ('docx','xlsx','pptx')),
          title TEXT NOT NULL, instructions TEXT NOT NULL, source_artifact_id TEXT,
          status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN
            ('queued','generating','executing','validating','succeeded','failed','cancelled','interrupted')),
          attempt INTEGER NOT NULL DEFAULT 0, error_code TEXT,
          skill_commit TEXT NOT NULL, sandbox_image TEXT NOT NULL, code_sha256 TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          finished_at TIMESTAMPTZ, expires_at TIMESTAMPTZ NOT NULL,
          UNIQUE(run_id,tool_call_id), FOREIGN KEY (tenant_id,user_id) REFERENCES identity_users(tenant_id,id)
        );
        CREATE INDEX artifact_jobs_queue ON artifact_jobs(status,created_at);
        CREATE INDEX artifact_jobs_owner ON artifact_jobs(tenant_id,user_id,created_at);
        ALTER TABLE governance_model_calls ADD COLUMN artifact_job_id TEXT
          REFERENCES artifact_jobs(id) ON DELETE SET NULL;
        CREATE TABLE artifacts (
          id TEXT PRIMARY KEY, job_id TEXT NOT NULL UNIQUE REFERENCES artifact_jobs(id) ON DELETE CASCADE,
          tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
          group_id TEXT NOT NULL, version INTEGER NOT NULL CHECK (version>0), parent_id TEXT,
          format TEXT NOT NULL, filename TEXT NOT NULL, mime_type TEXT NOT NULL,
          bytes BIGINT NOT NULL CHECK(bytes>0), storage_bytes BIGINT NOT NULL CHECK(storage_bytes>0),
          sha256 TEXT NOT NULL, checks JSONB NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL,
          UNIQUE(group_id,version), FOREIGN KEY (tenant_id,user_id) REFERENCES identity_users(tenant_id,id)
        );
    """)


def downgrade() -> None:
    op.execute(
        "DROP TABLE artifacts; ALTER TABLE governance_model_calls DROP COLUMN artifact_job_id; DROP TABLE artifact_jobs;"
    )
