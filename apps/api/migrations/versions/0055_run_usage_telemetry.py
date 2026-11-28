"""Add 5-dimensional token usage, cache hit, cost snapshot, and TTFT telemetry to chat_runs."""

from alembic import op

revision = "0055_run_usage_telemetry"
down_revision = "0054_batch_confirmations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE chat_runs
          ADD COLUMN IF NOT EXISTS input_tokens bigint,
          ADD COLUMN IF NOT EXISTS cache_read_tokens bigint,
          ADD COLUMN IF NOT EXISTS cache_write_tokens bigint,
          ADD COLUMN IF NOT EXISTS output_tokens bigint,
          ADD COLUMN IF NOT EXISTS reasoning_tokens bigint,
          ADD COLUMN IF NOT EXISTS total_tokens bigint,
          ADD COLUMN IF NOT EXISTS model_calls integer,
          ADD COLUMN IF NOT EXISTS ttft_ms integer,
          ADD COLUMN IF NOT EXISTS estimated_cost_usd double precision,
          ADD COLUMN IF NOT EXISTS cache_saved_usd double precision,
          ADD COLUMN IF NOT EXISTS pricing_source text,
          ADD COLUMN IF NOT EXISTS model_id text,
          ADD COLUMN IF NOT EXISTS model_name text,
          ADD COLUMN IF NOT EXISTS agent_id text;

        CREATE INDEX IF NOT EXISTS chat_runs_analytics_idx
          ON chat_runs(created_at DESC, status)
          WHERE superseded_at IS NULL;
    """)


def downgrade() -> None:
    op.execute("""
        DROP INDEX IF EXISTS chat_runs_analytics_idx;

        ALTER TABLE chat_runs
          DROP COLUMN IF EXISTS agent_id,
          DROP COLUMN IF EXISTS model_name,
          DROP COLUMN IF EXISTS model_id,
          DROP COLUMN IF EXISTS pricing_source,
          DROP COLUMN IF EXISTS cache_saved_usd,
          DROP COLUMN IF EXISTS estimated_cost_usd,
          DROP COLUMN IF EXISTS ttft_ms,
          DROP COLUMN IF EXISTS model_calls,
          DROP COLUMN IF EXISTS total_tokens,
          DROP COLUMN IF EXISTS reasoning_tokens,
          DROP COLUMN IF EXISTS output_tokens,
          DROP COLUMN IF EXISTS cache_write_tokens,
          DROP COLUMN IF EXISTS cache_read_tokens,
          DROP COLUMN IF EXISTS input_tokens;
    """)
