"""Atomic multi-scope budgets; Redis rate windows are independent of credit pricing."""

import hashlib
import json
from collections.abc import Awaitable, Callable
from decimal import Decimal
from typing import Any, Literal, cast
from uuid import uuid4

from fastapi import APIRouter, Depends
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.messages import AIMessage
from langchain_core.tools import BaseTool
from langchain_core.utils.function_calling import convert_to_openai_tool
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field
from redis.asyncio import Redis
from redis.exceptions import RedisError

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.config import Settings, get_settings
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.events import emit_event
from eap_api.model_config import ModelSettings
from eap_api.store import ChatStore, Identity
from eap_api.usage_meter import model_usage_event, reasoning_text

Scope = Literal["tenant", "user", "agent"]
router = APIRouter(
    prefix=f"{ADMIN_PATH}/quotas", dependencies=[Depends(require_admin)], tags=["admin-quotas"]
)


class QuotaPolicy(BaseModel):
    model_config = ConfigDict(extra="forbid")
    runs_per_day: int = Field(default=1000, ge=0, le=10000000)
    model_calls_per_day: int = Field(default=10000, ge=0, le=100000000)
    tokens_per_day: int = Field(default=10000000, ge=0, le=1000000000000)
    credits_per_day: Decimal | None = Field(default=None, ge=0, decimal_places=4)
    concurrent_runs: int = Field(default=10, ge=0, le=10000)
    requests_per_minute: int = Field(default=60, ge=0, le=100000)
    tool_timeout_seconds: float = Field(default=15, gt=0, le=120, allow_inf_nan=False)


def scopes(identity: Identity, agent_id: str | None) -> list[tuple[Scope, str]]:
    return [
        ("tenant", identity.tenant_id),
        ("user", identity.user_id),
        ("agent", agent_id or "_default"),
    ]


def exceeded(scope: str, metric: str) -> ControlError:
    return ControlError(
        429,
        "quota_exceeded",
        "当前用量已达到上限，请联系管理员或等待额度重置。",
        details={"quota_scope": scope, "quota_metric": metric},
    )


async def lock_budget(conn: Conn, tenant_id: str) -> None:
    await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,714))", (tenant_id,))


async def budgets(
    conn: Conn, identity: Identity, agent_id: str | None
) -> list[tuple[str, str, QuotaPolicy, dict[str, Any]]]:
    await lock_budget(conn, identity.tenant_id)
    result: list[tuple[str, str, QuotaPolicy, dict[str, Any]]] = []
    for scope, scope_id in scopes(identity, agent_id):
        policy = await fetch_one(
            conn,
            "SELECT config FROM governance_policies WHERE tenant_id=%s AND scope=%s AND scope_id=%s",
            (identity.tenant_id, scope, scope_id),
        )
        counter = await fetch_one(
            conn,
            "INSERT INTO governance_counters(tenant_id,scope,scope_id,day) VALUES(%s,%s,%s,CURRENT_DATE) "
            "ON CONFLICT(tenant_id,scope,scope_id,day) DO UPDATE SET day=EXCLUDED.day RETURNING *",
            (identity.tenant_id, scope, scope_id),
        )
        assert counter is not None
        result.append(
            (
                scope,
                scope_id,
                QuotaPolicy.model_validate(policy["config"] if policy else {}),
                counter,
            )
        )
    return result


async def admit_run(
    conn: Conn, identity: Identity, agent_id: str | None
) -> list[tuple[str, str, QuotaPolicy]]:
    current = await budgets(conn, identity, agent_id)
    for scope, scope_id, policy, counter in current:
        if counter["runs"] >= policy.runs_per_day:
            raise exceeded(scope, "runs_per_day")
        if counter["tokens"] + counter["reserved_tokens"] >= policy.tokens_per_day:
            raise exceeded(scope, "tokens_per_day")
        if counter["model_calls"] >= policy.model_calls_per_day:
            raise exceeded(scope, "model_calls_per_day")
        if policy.credits_per_day is not None and counter["credits"] >= policy.credits_per_day:
            raise exceeded(scope, "credits_per_day")
        row = await fetch_one(
            conn,
            "SELECT count(*) AS count FROM chat_runs r JOIN chat_sessions s ON s.id=r.session_id "
            "WHERE s.tenant_id=%s AND r.status IN ('queued','running','waiting_confirmation','waiting_input','cancelling') "
            "AND (%s='tenant' OR (%s='user' AND s.user_id=%s) OR (%s='agent' AND COALESCE(r.snapshot->>'agent_id','_default')=%s))",
            (identity.tenant_id, scope, scope, scope_id, scope, scope_id),
        )
        assert row is not None
        if row["count"] >= policy.concurrent_runs:
            raise exceeded(scope, "concurrent_runs")
    for scope, scope_id, _, _ in current:
        await conn.execute(
            "UPDATE governance_counters SET runs=runs+1 WHERE tenant_id=%s AND scope=%s AND scope_id=%s AND day=CURRENT_DATE",
            (identity.tenant_id, scope, scope_id),
        )
    return [(scope, scope_id, policy) for scope, scope_id, policy, _ in current]


RATE_SCRIPT = """
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], 60) end
return {count, redis.call('TTL', KEYS[1])}
"""


class RateLimiter:
    def __init__(self, settings: Settings) -> None:
        self.client: Redis = Redis.from_url(  # pyright: ignore[reportUnknownMemberType] -- Redis factory kwargs are untyped.
            settings.redis_url.get_secret_value(), socket_timeout=2, socket_connect_timeout=2
        )

    async def check(self, tenant_id: str, policies: list[tuple[str, str, QuotaPolicy]]) -> None:
        for scope, scope_id, policy in policies:
            key = (
                "eap:rate:" + hashlib.sha256(f"{tenant_id}:{scope}:{scope_id}".encode()).hexdigest()
            )
            try:
                result = cast(
                    list[int],
                    await self.client.execute_command("EVAL", RATE_SCRIPT, 1, key),  # pyright: ignore[reportUnknownMemberType] -- Redis has untyped response callbacks.
                )
                count, ttl = int(result[0]), max(1, int(result[1]))
            except (RedisError, OSError, TimeoutError):
                raise ControlError(
                    503, "rate_limit_unavailable", "限流服务暂时不可用，请稍后重试。"
                ) from None
            if count > policy.requests_per_minute:
                raise ControlError(
                    429,
                    "rate_limited",
                    "请求过于频繁，请稍后重试。",
                    details={"quota_scope": scope, "retry_after_seconds": ttl},
                )

    async def close(self) -> None:
        await self.client.aclose()


async def settle_model_budget(conn: Conn, call_id: str, tokens: int, credits: Decimal) -> None:
    reservation = await fetch_one(
        conn, "SELECT * FROM governance_model_calls WHERE id=%s", (call_id,)
    )
    if not reservation or reservation["status"] != "reserved":
        return
    await lock_budget(conn, reservation["tenant_id"])
    # Recheck after the tenant lock: concurrent finalization must not debit twice.
    claimed = await fetch_one(
        conn,
        "UPDATE governance_model_calls SET status=%s WHERE id=%s AND status='reserved' RETURNING id",
        ("settled" if tokens or credits else "released", call_id),
    )
    if claimed is None:
        return
    for scope, scope_id in scopes(
        Identity(reservation["tenant_id"], reservation["user_id"]), reservation["agent_id"]
    ):
        await conn.execute(
            "UPDATE governance_counters SET tokens=tokens+%s,credits=credits+%s,"
            "reserved_tokens=GREATEST(reserved_tokens-%s,0) WHERE tenant_id=%s AND scope=%s AND scope_id=%s AND day=%s",
            (
                tokens,
                credits,
                reservation["reserved_tokens"],
                reservation["tenant_id"],
                scope,
                scope_id,
                reservation["day"],
            ),
        )


async def release_run_budgets(conn: Conn, run_id: str) -> None:
    for row in await fetch_all(
        conn,
        "SELECT id FROM governance_model_calls WHERE run_id=%s AND status='reserved' AND artifact_job_id IS NULL",
        (run_id,),
    ):
        await settle_model_budget(conn, row["id"], 0, Decimal(0))


class QuotaRuntime:
    def __init__(
        self,
        store: ChatStore,
        run_id: str,
        identity: Identity,
        agent_id: str | None,
        model: ModelSettings,
        max_output_tokens: int,
        *,
        artifact_job_id: str | None = None,
    ) -> None:
        self.store, self.run_id, self.identity, self.agent_id = store, run_id, identity, agent_id
        self.model, self.max_output_tokens = model, max_output_tokens
        self.partial_text, self.partial_reasoning = "", ""
        self.artifact_job_id = artifact_job_id

    def observe(self, chunk: AIMessage) -> None:
        self.partial_text += chunk.text
        if chunk.tool_calls:
            self.partial_text += json.dumps(chunk.tool_calls, ensure_ascii=False)
        self.partial_reasoning += reasoning_text(chunk)

    async def tool_timeout(self) -> float:
        from eap_api.usage import refresh_account

        async with self.store.pool.connection() as conn, conn.transaction():
            current = await budgets(conn, self.identity, self.agent_id)
            for scope, _, policy, counter in current:
                if counter["tokens"] >= policy.tokens_per_day:
                    raise exceeded(scope, "tokens_per_day")
                if (
                    policy.credits_per_day is not None
                    and counter["credits"] >= policy.credits_per_day
                ):
                    raise exceeded(scope, "credits_per_day")
            account = await refresh_account(conn, self.identity)
            if account["balance"] <= 0:
                raise exceeded("user", "credits")
            return min(policy.tool_timeout_seconds for _, _, policy, _ in current)

    async def model_call(
        self,
        request: ModelRequest[Any],
        handler: Callable[[ModelRequest[Any]], Awaitable[ModelResponse[Any]]],
    ) -> ModelResponse[Any]:
        from eap_api.usage import refresh_account

        call_id = uuid4().hex
        self.partial_text, self.partial_reasoning = "", ""
        input_hint = json.dumps(
            [
                str(request.system_message),
                *[message.model_dump(mode="json") for message in request.messages],
                *[
                    convert_to_openai_tool(tool) if isinstance(tool, BaseTool) else tool
                    for tool in request.tools
                ],
            ],
            ensure_ascii=False,
        )
        # UTF-8 bytes + framing is a conservative provider-neutral input envelope.
        input_budget = len(input_hint.encode()) + 256
        async with self.store.pool.connection() as conn, conn.transaction():
            current = await budgets(conn, self.identity, self.agent_id)
            output_budget = self.max_output_tokens
            for scope, _, policy, counter in current:
                if counter["model_calls"] >= policy.model_calls_per_day:
                    raise exceeded(scope, "model_calls_per_day")
                if (
                    policy.credits_per_day is not None
                    and counter["credits"] >= policy.credits_per_day
                ):
                    raise exceeded(scope, "credits_per_day")
                remaining = (
                    policy.tokens_per_day
                    - counter["tokens"]
                    - counter["reserved_tokens"]
                    - input_budget
                )
                if remaining < 1:
                    raise exceeded(scope, "tokens_per_day")
                output_budget = min(output_budget, remaining)
            account = await refresh_account(conn, self.identity)
            if account["balance"] <= 0:
                raise exceeded("user", "credits")
            for scope, scope_id, _, _ in current:
                await conn.execute(
                    "UPDATE governance_counters SET model_calls=model_calls+1,reserved_tokens=reserved_tokens+%s "
                    "WHERE tenant_id=%s AND scope=%s AND scope_id=%s AND day=CURRENT_DATE",
                    (input_budget + output_budget, self.identity.tenant_id, scope, scope_id),
                )
            await conn.execute(
                "INSERT INTO governance_model_calls(id,run_id,tenant_id,user_id,agent_id,reserved_tokens,output_budget,status,artifact_job_id) "
                "VALUES(%s,%s,%s,%s,%s,%s,%s,'reserved',%s)",
                (
                    call_id,
                    self.run_id,
                    self.identity.tenant_id,
                    self.identity.user_id,
                    self.agent_id or "_default",
                    input_budget + output_budget,
                    output_budget,
                    self.artifact_job_id,
                ),
            )
        message: AIMessage | None = None
        try:
            response = await handler(
                request.override(
                    model_settings={**request.model_settings, "max_tokens": output_budget}
                )
            )
            message = next((item for item in response.result if isinstance(item, AIMessage)), None)
            return response
        finally:
            message = message or AIMessage(
                content=self.partial_text,
                additional_kwargs={"reasoning_content": self.partial_reasoning},
            )
            await emit_event(
                "model.usage",
                model_usage_event(
                    message,
                    model_call_id=call_id,
                    provider=self.model.resolved_provider,
                    model=self.model.name,
                    input_hint=input_hint,
                ),
            )


@router.get("")
async def list_policies(db: ControlDB) -> dict[str, Any]:
    async with db.pool.connection() as conn:
        policies = await fetch_all(
            conn,
            "SELECT * FROM governance_policies WHERE tenant_id=%s ORDER BY scope,scope_id",
            (get_settings().identity_tenant_id,),
        )
        counters = await fetch_all(
            conn,
            "SELECT tenant_id,scope,scope_id,day,runs,model_calls,tokens,reserved_tokens,credits::text AS credits "
            "FROM governance_counters WHERE tenant_id=%s AND day=CURRENT_DATE ORDER BY scope,scope_id",
            (get_settings().identity_tenant_id,),
        )
    return {
        "defaults": QuotaPolicy().model_dump(mode="json"),
        "items": policies,
        "counters": counters,
    }


@router.put("/{scope}/{scope_id}")
async def put_policy(
    scope: Scope, scope_id: str, payload: QuotaPolicy, db: ControlDB
) -> dict[str, Any]:
    tenant_id = get_settings().identity_tenant_id
    if len(scope_id) > 220 or (scope == "tenant" and scope_id != tenant_id):
        raise ControlError(422, "quota_scope_invalid", "配额作用域无效。")
    async with db.pool.connection() as conn, conn.transaction():
        await lock_budget(conn, tenant_id)
        if scope == "user":
            target = await fetch_one(
                conn,
                "SELECT id FROM identity_users WHERE tenant_id=%s AND id=%s",
                (tenant_id, scope_id),
            )
            if target is None:
                raise ControlError(404, "user_not_found", "账号不存在。")
        elif scope == "agent" and scope_id != "_default":
            target = await fetch_one(conn, "SELECT id FROM control_agents WHERE id=%s", (scope_id,))
            if target is None:
                raise ControlError(404, "agent_not_found", "Agent 不存在。")
        row = await fetch_one(
            conn,
            "INSERT INTO governance_policies(tenant_id,scope,scope_id,config) VALUES(%s,%s,%s,%s) "
            "ON CONFLICT(tenant_id,scope,scope_id) DO UPDATE SET config=EXCLUDED.config,updated_at=now() RETURNING *",
            (tenant_id, scope, scope_id, Jsonb(payload.model_dump(mode="json"))),
        )
    assert row is not None
    return row
