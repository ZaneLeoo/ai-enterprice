"""Model usage, versioned prices and per-user credit reservations."""

from alembic import op

revision = "0016_usage_metering"
down_revision = "0015_ui_component_registry"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE usage_price_versions (
            provider TEXT NOT NULL,
            model_name TEXT NOT NULL,
            version INTEGER NOT NULL CHECK (version>0),
            input_price_per_million NUMERIC(14,6) NOT NULL CHECK (input_price_per_million>=0),
            cached_input_price_per_million NUMERIC(14,6) NOT NULL CHECK (cached_input_price_per_million>=0),
            reasoning_price_per_million NUMERIC(14,6) NOT NULL CHECK (reasoning_price_per_million>=0),
            output_price_per_million NUMERIC(14,6) NOT NULL CHECK (output_price_per_million>=0),
            credit_multiplier NUMERIC(14,4) NOT NULL CHECK (credit_multiplier>0),
            enabled BOOLEAN NOT NULL DEFAULT true,
            effective_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (provider,model_name,version)
        );
        CREATE INDEX usage_price_lookup
            ON usage_price_versions(provider,model_name,enabled,effective_at DESC,version DESC);

        CREATE TABLE usage_credit_accounts (
            tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            balance NUMERIC(14,4) NOT NULL DEFAULT 100.0000,
            reserved NUMERIC(14,4) NOT NULL DEFAULT 0.0000,
            monthly_limit NUMERIC(14,4) NOT NULL DEFAULT 100.0000,
            consumed NUMERIC(14,4) NOT NULL DEFAULT 0.0000,
            period_start DATE NOT NULL DEFAULT date_trunc('month',CURRENT_DATE)::date,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (tenant_id,user_id),
            FOREIGN KEY (tenant_id,user_id) REFERENCES identity_users(tenant_id,id) ON DELETE CASCADE,
            CHECK (reserved>=0), CHECK (monthly_limit>=0)
        );

        CREATE TABLE usage_credit_reservations (
            tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            idempotency_key TEXT NOT NULL,
            run_id TEXT REFERENCES chat_runs(id) ON DELETE CASCADE,
            amount NUMERIC(14,4) NOT NULL CHECK (amount>0),
            spent NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (spent>=0),
            status TEXT NOT NULL CHECK (status IN ('reserved','settled','released')),
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            settled_at TIMESTAMPTZ,
            PRIMARY KEY (tenant_id,user_id,idempotency_key)
        );
        CREATE UNIQUE INDEX usage_reservation_run
            ON usage_credit_reservations(run_id) WHERE run_id IS NOT NULL;

        CREATE TABLE usage_records (
            id TEXT PRIMARY KEY,
            run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
            model_call_id TEXT NOT NULL,
            tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            agent_id TEXT,
            provider TEXT NOT NULL,
            model_name TEXT NOT NULL,
            price_version INTEGER,
            input_tokens INTEGER NOT NULL CHECK (input_tokens>=0),
            cached_input_tokens INTEGER NOT NULL CHECK (cached_input_tokens>=0),
            reasoning_tokens INTEGER NOT NULL CHECK (reasoning_tokens>=0),
            output_tokens INTEGER NOT NULL CHECK (output_tokens>=0),
            total_tokens INTEGER NOT NULL CHECK (total_tokens>=0),
            estimated BOOLEAN NOT NULL DEFAULT false,
            cost_amount NUMERIC(14,6),
            credits NUMERIC(14,4) NOT NULL CHECK (credits>=0),
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            UNIQUE (run_id,model_call_id)
        );
        CREATE INDEX usage_records_owner ON usage_records(tenant_id,user_id,created_at DESC);
        CREATE INDEX usage_records_run ON usage_records(run_id,created_at);

        CREATE TABLE usage_credit_ledger (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            run_id TEXT REFERENCES chat_runs(id) ON DELETE CASCADE,
            usage_record_id TEXT REFERENCES usage_records(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK (kind IN ('debit','release')),
            credits NUMERIC(14,4) NOT NULL CHECK (credits>=0),
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX usage_ledger_owner ON usage_credit_ledger(tenant_id,user_id,created_at DESC);
        """
    )


def downgrade() -> None:
    op.execute(
        """
        DROP TABLE usage_credit_ledger;
        DROP TABLE usage_records;
        DROP TABLE usage_credit_reservations;
        DROP TABLE usage_credit_accounts;
        DROP TABLE usage_price_versions;
        """
    )
