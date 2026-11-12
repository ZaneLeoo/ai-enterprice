"""Persist the worker lease used to dispatch chat Runs."""

from alembic import op

revision = "0026_run_worker_dispatch"
down_revision = "0025_interaction_tools"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE chat_runs
            ADD COLUMN worker_id TEXT,
            ADD COLUMN lease_until TIMESTAMPTZ;
        CREATE INDEX chat_runs_worker_queue ON chat_runs(created_at,id)
            WHERE status='queued';
        CREATE INDEX chat_runs_worker_lease ON chat_runs(lease_until)
            WHERE status='running' AND lease_until IS NOT NULL;
    """)


def downgrade() -> None:
    op.execute("""
        DROP INDEX chat_runs_worker_lease;
        DROP INDEX chat_runs_worker_queue;
        ALTER TABLE chat_runs
            DROP COLUMN lease_until,
            DROP COLUMN worker_id;
    """)
