"""Remove usage, credits, quota policies and the independent audit trail."""

from pathlib import Path

from alembic import op
from alembic.util import load_python_file

revision = "0035_retire_usage_governance"
down_revision = "0034_agent_models"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        DELETE FROM chat_run_events WHERE kind IN ('model.usage', 'quota.exceeded');
        UPDATE chat_runs SET snapshot = snapshot - ARRAY[
            'price_version', 'credit_reservation_key'
        ] WHERE snapshot ?| ARRAY['price_version', 'credit_reservation_key'];
        ALTER TABLE chat_runs DROP COLUMN trace_id;

        DROP TABLE usage_credit_ledger;
        DROP TABLE usage_records;
        DROP TABLE usage_credit_reservations;
        DROP TABLE usage_credit_accounts;
        DROP TABLE usage_price_versions;
        DROP TABLE governance_model_calls;
        DROP TABLE governance_counters;
        DROP TABLE governance_policies;
        DROP TABLE audit_records;
        DROP FUNCTION reject_audit_mutation();
    """)


def downgrade() -> None:
    """Restore the old schema. Deleted records require the pre-upgrade backup."""
    versions = Path(__file__).parent
    op.execute("ALTER TABLE chat_runs RENAME COLUMN execution_ms TO retained_execution_ms")
    for filename in (
        "0016_usage_metering.py",
        "0017_audit_records.py",
        "0019_governance_quotas.py",
    ):
        load_python_file(versions, filename).upgrade()
    op.execute("""
        ALTER TABLE chat_runs DROP COLUMN execution_ms;
        ALTER TABLE chat_runs RENAME COLUMN retained_execution_ms TO execution_ms;
        ALTER TABLE governance_model_calls ADD COLUMN artifact_job_id TEXT
            REFERENCES artifact_jobs(id) ON DELETE SET NULL;
    """)
