"""Usage metering, versioned prices, reservations and internal credits."""

from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Any
from uuid import uuid4

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.audit import append_audit
from eap_api.config import get_settings
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.identity_auth import PrincipalDep, get_identity_store
from eap_api.store import ChatStore, Identity

public_router = APIRouter(prefix="/api/v1/usage", tags=["usage"])


def format_credits(amount: Decimal) -> str:
    """Display whole credits with thousands separators, keeping cents for small balances."""
    quantum = Decimal(1) if abs(amount) >= 10 else Decimal("0.01")
    return f"{amount.quantize(quantum, rounding=ROUND_HALF_UP):,}"


@public_router.get("/me")
async def my_usage(request: Request, principal: PrincipalDep) -> dict[str, Any]:
    store = get_identity_store(request)
    async with store.pool.connection() as conn, conn.transaction():
        account = await refresh_account(conn, principal.identity)
    available = account["balance"] - account["reserved"]
    threshold = max(Decimal(1), account["monthly_limit"] * Decimal("0.1"))
    status = (
        "exhausted" if available < MIN_START_CREDITS else "low" if available <= threshold else "ok"
    )
    return {
        "balance": str(account["balance"]),
        "reserved": str(account["reserved"]),
        "available_balance": str(available),
        "monthly_limit": str(account["monthly_limit"]),
        "consumed": str(account["consumed"]),
        "period_start": str(account["period_start"]),
        "status": status,
        "display_balance": format_credits(available),
    }


MIN_START_CREDITS = Decimal("0.0100")
FALLBACK_CREDITS_PER_THOUSAND = Decimal("1.0000")
MILLION = Decimal(1000000)
THOUSAND = Decimal(1000)

admin_router = APIRouter(
    prefix=f"{ADMIN_PATH}/usage", dependencies=[Depends(require_admin)], tags=["admin-usage"]
)


class PriceInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: str = Field(min_length=1, max_length=50)
    model_name: str = Field(min_length=1, max_length=256)
    input_price_per_million: Decimal = Field(ge=0, decimal_places=6)
    cached_input_price_per_million: Decimal = Field(ge=0, decimal_places=6)
    reasoning_price_per_million: Decimal = Field(ge=0, decimal_places=6)
    output_price_per_million: Decimal = Field(ge=0, decimal_places=6)
    credit_multiplier: Decimal = Field(default=Decimal(100), gt=0, decimal_places=4)


class PriceView(PriceInput):
    version: int
    enabled: bool
    effective_at: datetime
    created_at: datetime


class UsageRecordView(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str
    run_id: str
    model_call_id: str
    tenant_id: str
    user_id: str
    agent_id: str | None
    provider: str
    model_name: str
    price_version: int | None
    input_tokens: int
    cached_input_tokens: int
    reasoning_tokens: int
    output_tokens: int
    total_tokens: int
    estimated: bool
    cost_amount: Decimal | None
    credits: Decimal
    created_at: datetime


class UsageSummary(BaseModel):
    records: int
    input_tokens: int
    cached_input_tokens: int
    reasoning_tokens: int
    output_tokens: int
    estimated_records: int
    cost_amount: Decimal
    credits: Decimal


class DailyUsageSummary(UsageSummary):
    day: str


class CreditAccountUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    balance: Decimal | None = Field(default=None, decimal_places=4)
    monthly_limit: Decimal | None = Field(default=None, ge=0, decimal_places=4)


class CreditAccountView(BaseModel):
    tenant_id: str
    user_id: str
    balance: Decimal
    reserved: Decimal
    monthly_limit: Decimal
    consumed: Decimal
    period_start: str
    updated_at: datetime


async def refresh_account(conn: Conn, identity: Identity) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        "INSERT INTO usage_credit_accounts(tenant_id,user_id) VALUES(%s,%s) "
        "ON CONFLICT(tenant_id,user_id) DO UPDATE SET "
        "balance=CASE WHEN usage_credit_accounts.period_start < date_trunc('month',CURRENT_DATE)::date "
        "THEN usage_credit_accounts.monthly_limit ELSE usage_credit_accounts.balance END, "
        "reserved=usage_credit_accounts.reserved, "
        "consumed=CASE WHEN usage_credit_accounts.period_start < date_trunc('month',CURRENT_DATE)::date "
        "THEN 0 ELSE usage_credit_accounts.consumed END, "
        "period_start=CASE WHEN usage_credit_accounts.period_start < date_trunc('month',CURRENT_DATE)::date "
        "THEN date_trunc('month',CURRENT_DATE)::date ELSE usage_credit_accounts.period_start END, "
        "updated_at=now() RETURNING *",
        (identity.tenant_id, identity.user_id),
    )
    assert row is not None
    return row


async def reserve_start_on_conn(conn: Conn, identity: Identity, idempotency_key: str) -> bool:
    account = await refresh_account(conn, identity)
    existing = await fetch_one(
        conn,
        "SELECT status FROM usage_credit_reservations WHERE tenant_id=%s AND user_id=%s AND idempotency_key=%s",
        (identity.tenant_id, identity.user_id, idempotency_key),
    )
    if existing is not None:
        return False
    if Decimal(str(account["balance"])) - Decimal(str(account["reserved"])) < MIN_START_CREDITS:
        raise ControlError(
            429,
            "quota_exceeded",
            "当前积分不足，请联系管理员。",
            details={"quota_scope": "user", "quota_metric": "credits"},
        )
    await conn.execute(
        "INSERT INTO usage_credit_reservations(tenant_id,user_id,idempotency_key,amount,status) VALUES(%s,%s,%s,%s,'reserved')",
        (identity.tenant_id, identity.user_id, idempotency_key, MIN_START_CREDITS),
    )
    await conn.execute(
        "UPDATE usage_credit_accounts SET reserved=reserved+%s,updated_at=now() WHERE tenant_id=%s AND user_id=%s",
        (MIN_START_CREDITS, identity.tenant_id, identity.user_id),
    )
    return True


async def reserve_start(store: ChatStore, identity: Identity, idempotency_key: str) -> bool:
    async with store.pool.connection() as conn, conn.transaction():
        return await reserve_start_on_conn(conn, identity, idempotency_key)


async def attach_reservation(store: ChatStore, identity: Identity, key: str, run_id: str) -> None:
    async with store.pool.connection() as conn:
        await conn.execute(
            "UPDATE usage_credit_reservations SET run_id=%s WHERE tenant_id=%s AND user_id=%s AND idempotency_key=%s",
            (run_id, identity.tenant_id, identity.user_id, key),
        )


async def release_unattached(store: ChatStore, identity: Identity, key: str) -> None:
    async with store.pool.connection() as conn, conn.transaction():
        reservation = await fetch_one(
            conn,
            "SELECT amount,status FROM usage_credit_reservations WHERE tenant_id=%s AND user_id=%s AND idempotency_key=%s FOR UPDATE",
            (identity.tenant_id, identity.user_id, key),
        )
        if reservation is None or reservation["status"] != "reserved":
            return
        await conn.execute(
            "UPDATE usage_credit_accounts SET reserved=GREATEST(reserved-%s,0),updated_at=now() WHERE tenant_id=%s AND user_id=%s",
            (reservation["amount"], identity.tenant_id, identity.user_id),
        )
        await conn.execute(
            "UPDATE usage_credit_reservations SET status='released',settled_at=now() WHERE tenant_id=%s AND user_id=%s AND idempotency_key=%s",
            (identity.tenant_id, identity.user_id, key),
        )


async def settle_reservation(conn: Conn, run_id: str) -> None:
    reservation = await fetch_one(
        conn,
        "SELECT tenant_id,user_id,amount,spent,status FROM usage_credit_reservations WHERE run_id=%s FOR UPDATE",
        (run_id,),
    )
    if reservation is None or reservation["status"] != "reserved":
        return
    await conn.execute(
        "UPDATE usage_credit_accounts SET reserved=GREATEST(reserved-%s,0),updated_at=now() WHERE tenant_id=%s AND user_id=%s",
        (
            max(reservation["amount"] - reservation["spent"], Decimal(0)),
            reservation["tenant_id"],
            reservation["user_id"],
        ),
    )
    await conn.execute(
        "UPDATE usage_credit_reservations SET status='settled',settled_at=now() WHERE run_id=%s",
        (run_id,),
    )


async def record_model_usage(
    conn: Conn, run_id: str, data: dict[str, Any]
) -> dict[str, Any] | None:
    snapshot = await fetch_one(conn, "SELECT snapshot FROM chat_runs WHERE id=%s", (run_id,))
    if snapshot is None:
        return None
    identity = snapshot["snapshot"].get("identity", {})
    tenant_id = str(identity.get("tenant_id", ""))
    user_id = str(identity.get("user_id", ""))
    model_call_id = str(data["model_call_id"])
    existing = await fetch_one(
        conn,
        "SELECT id FROM usage_records WHERE run_id=%s AND model_call_id=%s",
        (run_id, model_call_id),
    )
    if existing is not None:
        return None
    price = await fetch_one(
        conn,
        "SELECT * FROM usage_price_versions WHERE provider=%s AND model_name=%s "
        "AND ((%s=false AND enabled AND effective_at<=now()) OR version=%s) ORDER BY version DESC LIMIT 1",
        (
            data["provider"],
            data["model"],
            "price_version" in snapshot["snapshot"],
            snapshot["snapshot"].get("price_version"),
        ),
    )
    input_tokens = int(data.get("input_tokens", 0))
    cached_input_tokens = int(data.get("cached_input_tokens", 0))
    reasoning_tokens = int(data.get("reasoning_tokens", 0))
    output_tokens = int(data.get("output_tokens", 0))
    total_tokens = input_tokens + cached_input_tokens + reasoning_tokens + output_tokens
    if price is None:
        cost_amount = None
        credits = (Decimal(total_tokens) / THOUSAND * FALLBACK_CREDITS_PER_THOUSAND).quantize(
            Decimal("0.0001")
        )
        price_version = None
    else:
        cost_amount = (
            Decimal(input_tokens) * Decimal(str(price["input_price_per_million"]))
            + Decimal(cached_input_tokens) * Decimal(str(price["cached_input_price_per_million"]))
            + Decimal(reasoning_tokens) * Decimal(str(price["reasoning_price_per_million"]))
            + Decimal(output_tokens) * Decimal(str(price["output_price_per_million"]))
        ) / MILLION
        credits = (cost_amount * Decimal(str(price["credit_multiplier"]))).quantize(
            Decimal("0.0001")
        )
        price_version = int(price["version"])
    record_id = str(uuid4())
    row = await fetch_one(
        conn,
        "INSERT INTO usage_records(id,run_id,model_call_id,tenant_id,user_id,agent_id,provider,model_name,price_version,"
        "input_tokens,cached_input_tokens,reasoning_tokens,output_tokens,total_tokens,estimated,cost_amount,credits) "
        "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *",
        (
            record_id,
            run_id,
            model_call_id,
            tenant_id,
            user_id,
            snapshot["snapshot"].get("agent_id"),
            data["provider"],
            data["model"],
            price_version,
            input_tokens,
            cached_input_tokens,
            reasoning_tokens,
            output_tokens,
            total_tokens,
            bool(data.get("is_estimated", False)),
            cost_amount,
            credits,
        ),
    )
    from eap_api.quotas import settle_model_budget

    await settle_model_budget(conn, model_call_id, total_tokens, credits)
    await refresh_account(conn, Identity(tenant_id, user_id))
    reservation = await fetch_one(
        conn,
        "SELECT amount,spent,status FROM usage_credit_reservations WHERE run_id=%s FOR UPDATE",
        (run_id,),
    )
    released = (
        min(credits, max(reservation["amount"] - reservation["spent"], Decimal(0)))
        if reservation and reservation["status"] == "reserved"
        else Decimal(0)
    )
    await conn.execute(
        "UPDATE usage_credit_accounts SET balance=balance-%s,consumed=consumed+%s,"
        "reserved=GREATEST(reserved-%s,0),updated_at=now() WHERE tenant_id=%s AND user_id=%s",
        (credits, credits, released, tenant_id, user_id),
    )
    await conn.execute(
        "UPDATE usage_credit_reservations SET spent=spent+%s WHERE run_id=%s", (released, run_id)
    )
    await conn.execute(
        "INSERT INTO usage_credit_ledger(id,tenant_id,user_id,run_id,usage_record_id,kind,credits) VALUES(%s,%s,%s,%s,%s,'debit',%s)",
        (str(uuid4()), tenant_id, user_id, run_id, record_id, credits),
    )
    await append_audit(
        conn,
        tenant_id=tenant_id,
        user_id=user_id,
        run_id=run_id,
        action="usage.debited",
        resource_type="usage",
        resource_id=record_id,
        data={**data, "credits": str(credits), "price_version": price_version},
    )
    return row


@admin_router.get("/prices")
async def list_prices(db: ControlDB) -> list[PriceView]:
    async with db.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT * FROM usage_price_versions ORDER BY provider,model_name,version DESC",
        )
    return [PriceView.model_validate(row) for row in rows]


@admin_router.post("/prices", status_code=201)
async def create_price(payload: PriceInput, db: ControlDB) -> PriceView:
    async with db.pool.connection() as conn, conn.transaction():
        row = await fetch_one(
            conn,
            "SELECT COALESCE(MAX(version),0)+1 AS version FROM usage_price_versions WHERE provider=%s AND model_name=%s",
            (payload.provider, payload.model_name),
        )
        assert row is not None
        version = int(row["version"])
        inserted = await fetch_one(
            conn,
            "INSERT INTO usage_price_versions(provider,model_name,version,input_price_per_million,cached_input_price_per_million,"
            "reasoning_price_per_million,output_price_per_million,credit_multiplier) VALUES(%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *",
            (
                payload.provider,
                payload.model_name,
                version,
                payload.input_price_per_million,
                payload.cached_input_price_per_million,
                payload.reasoning_price_per_million,
                payload.output_price_per_million,
                payload.credit_multiplier,
            ),
        )
        assert inserted is not None
        return PriceView.model_validate(inserted)


@admin_router.get("/records")
async def list_usage_records(
    db: ControlDB, limit: Annotated[int, Query(ge=1, le=500)] = 200
) -> list[UsageRecordView]:
    async with db.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT * FROM usage_records WHERE tenant_id=%s ORDER BY created_at DESC LIMIT %s",
            (get_settings().identity_tenant_id, limit),
        )
    return [UsageRecordView.model_validate(row) for row in rows]


@admin_router.get("/accounts")
async def list_credit_accounts(db: ControlDB) -> list[CreditAccountView]:
    async with db.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT tenant_id,user_id,balance,reserved,monthly_limit,consumed,period_start::text,updated_at "
            "FROM usage_credit_accounts WHERE tenant_id=%s ORDER BY user_id",
            (get_settings().identity_tenant_id,),
        )
    return [CreditAccountView.model_validate(row) for row in rows]


@admin_router.patch("/accounts/{tenant_id}/{user_id}")
async def update_credit_account(
    tenant_id: str, user_id: str, payload: CreditAccountUpdate, db: ControlDB
) -> CreditAccountView:
    if tenant_id != get_settings().identity_tenant_id:
        raise ControlError(404, "user_not_found", "账号不存在。")
    async with db.pool.connection() as conn, conn.transaction():
        user = await fetch_one(
            conn, "SELECT id FROM identity_users WHERE tenant_id=%s AND id=%s", (tenant_id, user_id)
        )
        if user is None:
            raise ControlError(404, "user_not_found", "账号不存在。")
        account = await fetch_one(
            conn,
            "SELECT * FROM usage_credit_accounts WHERE tenant_id=%s AND user_id=%s FOR UPDATE",
            (tenant_id, user_id),
        )
        if account is None:
            account = await fetch_one(
                conn,
                "INSERT INTO usage_credit_accounts(tenant_id,user_id) VALUES(%s,%s) RETURNING *",
                (tenant_id, user_id),
            )
        assert account is not None
        updated = await fetch_one(
            conn,
            "UPDATE usage_credit_accounts SET balance=COALESCE(%s,balance),monthly_limit=COALESCE(%s,monthly_limit),updated_at=now() "
            "WHERE tenant_id=%s AND user_id=%s RETURNING tenant_id,user_id,balance,reserved,monthly_limit,consumed,period_start::text,updated_at",
            (payload.balance, payload.monthly_limit, tenant_id, user_id),
        )
        assert updated is not None
        return CreditAccountView.model_validate(updated)


@admin_router.get("/summary")
async def usage_summary(db: ControlDB) -> UsageSummary:
    async with db.pool.connection() as conn:
        row = await fetch_one(
            conn,
            "SELECT COUNT(*) AS records,COALESCE(SUM(input_tokens),0) AS input_tokens,"
            "COALESCE(SUM(cached_input_tokens),0) AS cached_input_tokens,COALESCE(SUM(reasoning_tokens),0) AS reasoning_tokens,"
            "COALESCE(SUM(output_tokens),0) AS output_tokens,COUNT(*) FILTER (WHERE estimated) AS estimated_records,"
            "COALESCE(SUM(cost_amount),0) AS cost_amount,COALESCE(SUM(credits),0) AS credits FROM usage_records WHERE tenant_id=%s",
            (get_settings().identity_tenant_id,),
        )
    assert row is not None
    return UsageSummary.model_validate(row)


@admin_router.get("/summary/daily")
async def daily_usage_summary(db: ControlDB) -> list[DailyUsageSummary]:
    async with db.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT to_char(created_at::date,'YYYY-MM-DD') AS day,COUNT(*) AS records,"
            "COALESCE(SUM(input_tokens),0) AS input_tokens,COALESCE(SUM(cached_input_tokens),0) AS cached_input_tokens,"
            "COALESCE(SUM(reasoning_tokens),0) AS reasoning_tokens,COALESCE(SUM(output_tokens),0) AS output_tokens,"
            "COUNT(*) FILTER (WHERE estimated) AS estimated_records,COALESCE(SUM(cost_amount),0) AS cost_amount,"
            "COALESCE(SUM(credits),0) AS credits FROM usage_records WHERE tenant_id=%s GROUP BY created_at::date ORDER BY created_at::date DESC",
            (get_settings().identity_tenant_id,),
        )
    return [DailyUsageSummary.model_validate(row) for row in rows]


__all__ = [
    "admin_router",
    "attach_reservation",
    "record_model_usage",
    "release_unattached",
    "reserve_start",
    "settle_reservation",
]
