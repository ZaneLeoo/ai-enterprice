"""Keep cancellation pending until Runner acknowledges destruction; retry cleanup."""

from alembic import op

revision = "0023_artifact_cleanup"
down_revision = "0022_office_artifacts"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE artifact_jobs ADD COLUMN cleanup_pending BOOLEAN NOT NULL DEFAULT false;
        ALTER TABLE artifact_jobs ADD COLUMN generation_options JSONB NOT NULL DEFAULT
          '{"thinking": false, "max_output_tokens": 8192, "max_model_calls": 3}'::jsonb;
        ALTER TABLE artifact_jobs DROP CONSTRAINT artifact_jobs_status_check;
        ALTER TABLE artifact_jobs ADD CONSTRAINT artifact_jobs_status_check CHECK
          (status IN ('queued','generating','executing','validating','cancelling','succeeded','failed','cancelled','interrupted'));
    """)


def downgrade() -> None:
    # Roll back only after stopping the worker and clearing task containers.
    op.execute("""
        DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM artifact_jobs WHERE status='cancelling' OR cleanup_pending)
          THEN RAISE EXCEPTION 'Clear pending artifact containers before rollback'; END IF;
        END $$;
        ALTER TABLE artifact_jobs DROP CONSTRAINT artifact_jobs_status_check;
        ALTER TABLE artifact_jobs ADD CONSTRAINT artifact_jobs_status_check CHECK
          (status IN ('queued','generating','executing','validating','succeeded','failed','cancelled','interrupted'));
        ALTER TABLE artifact_jobs DROP COLUMN cleanup_pending;
        ALTER TABLE artifact_jobs DROP COLUMN generation_options;
    """)
