"""Add user-scoped scheduled tasks and execution history for V2-12."""

from alembic import op

revision = "0047_scheduled_tasks"
down_revision = "0046_control_tool_icons"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE scheduled_tasks (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          prompt TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          model_id TEXT,
          web_search_enabled BOOLEAN NOT NULL DEFAULT false,
          frequency TEXT NOT NULL
            CHECK (frequency IN ('daily', 'weekdays', 'weekly', 'monthly', 'once')),
          day_of_week SMALLINT
            CHECK (day_of_week IS NULL OR day_of_week BETWEEN 1 AND 7),
          day_of_month SMALLINT
            CHECK (day_of_month IS NULL OR day_of_month BETWEEN 1 AND 31),
          once_date DATE,
          run_time TEXT NOT NULL,
          timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
          expires_on DATE,
          status TEXT NOT NULL DEFAULT 'active'
            CHECK (status IN ('active', 'paused', 'completed', 'expired')),
          next_run_at TIMESTAMPTZ,
          last_run_at TIMESTAMPTZ,
          last_run_status TEXT
            CHECK (
              last_run_status IS NULL
              OR last_run_status IN (
                'queued', 'running', 'succeeded', 'failed',
                'cancelled', 'interrupted', 'skipped_busy'
              )
            ),
          last_error_code TEXT,
          consecutive_failures INTEGER NOT NULL DEFAULT 0,
          auto_paused_reason TEXT,
          has_unread BOOLEAN NOT NULL DEFAULT false,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );

        CREATE INDEX idx_scheduled_tasks_owner
          ON scheduled_tasks (tenant_id, user_id, updated_at DESC);

        CREATE INDEX idx_scheduled_tasks_due
          ON scheduled_tasks (next_run_at)
          WHERE status = 'active' AND next_run_at IS NOT NULL;

        ALTER TABLE chat_sessions
          ADD COLUMN scheduled_task_id TEXT REFERENCES scheduled_tasks(id) ON DELETE SET NULL,
          ADD COLUMN promoted_to_history BOOLEAN NOT NULL DEFAULT true;

        CREATE INDEX idx_chat_sessions_history_visible
          ON chat_sessions (tenant_id, user_id, updated_at DESC)
          WHERE promoted_to_history;

        CREATE TABLE scheduled_task_runs (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
          tenant_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('scheduled', 'manual')),
          scheduled_for TIMESTAMPTZ NOT NULL,
          session_id TEXT REFERENCES chat_sessions(id) ON DELETE SET NULL,
          run_id TEXT REFERENCES chat_runs(id) ON DELETE SET NULL,
          status TEXT NOT NULL
            CHECK (
              status IN (
                'queued', 'running', 'succeeded', 'failed',
                'cancelled', 'interrupted', 'skipped_busy'
              )
            ),
          error_code TEXT,
          error_message TEXT,
          output_preview TEXT NOT NULL DEFAULT '',
          started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          finished_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );

        CREATE INDEX idx_scheduled_task_runs_task
          ON scheduled_task_runs (task_id, created_at DESC);

        CREATE INDEX idx_scheduled_task_runs_run
          ON scheduled_task_runs (run_id)
          WHERE run_id IS NOT NULL;

        CREATE UNIQUE INDEX idx_scheduled_task_runs_dedupe
          ON scheduled_task_runs (task_id, scheduled_for)
          WHERE trigger_kind = 'scheduled';
    """)


def downgrade() -> None:
    op.execute("""
        DROP TABLE scheduled_task_runs;

        DROP INDEX IF EXISTS idx_chat_sessions_history_visible;

        ALTER TABLE chat_sessions
          DROP COLUMN IF EXISTS promoted_to_history,
          DROP COLUMN IF EXISTS scheduled_task_id;

        DROP TABLE scheduled_tasks;
    """)
