"""Read-only operations, 5-dim token usage, cache hit rate, cost & quality analytics API."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.config import get_settings
from eap_api.control_db import ControlDB, fetch_all, fetch_one

SHANGHAI_TZ = timezone(timedelta(hours=8))

router = APIRouter(
    prefix=f"{ADMIN_PATH}/analytics",
    dependencies=[Depends(require_admin)],
    tags=["admin-analytics"],
)


class AnalyticsSummary(BaseModel):
    total_runs: int = 0
    succeeded_runs: int = 0
    failed_runs: int = 0
    cancelled_runs: int = 0
    success_rate: float | None = None
    active_users: int = 0
    total_sessions: int = 0
    input_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    output_tokens: int = 0
    reasoning_tokens: int = 0
    total_tokens: int = 0
    telemetry_run_count: int = 0
    cache_hit_rate: float | None = None
    reasoning_ratio: float | None = None
    estimated_cost_usd: float = 0.0
    cache_saved_usd: float = 0.0
    priced_run_count: int = 0
    unpriced_run_count: int = 0
    avg_ttft_ms: int | None = None
    p50_execution_ms: int | None = None
    p95_execution_ms: int | None = None
    feedback_total: int = 0
    feedback_positive: int = 0
    feedback_negative: int = 0
    positive_rate: float | None = None


class AnalyticsDailyPoint(BaseModel):
    date: str
    total_runs: int = 0
    succeeded_runs: int = 0
    failed_runs: int = 0
    total_tokens: int = 0
    cache_read_tokens: int = 0
    estimated_cost_usd: float = 0.0


class AnalyticsAgentRow(BaseModel):
    agent_id: str
    agent_name: str
    run_count: int = 0
    succeeded_runs: int = 0
    active_users: int = 0
    input_tokens: int = 0
    cache_read_tokens: int = 0
    total_tokens: int = 0
    cache_hit_rate: float | None = None
    estimated_cost_usd: float = 0.0
    avg_execution_ms: int | None = None


class AnalyticsModelRow(BaseModel):
    model_key: str
    model_name: str
    display_name: str
    run_count: int = 0
    input_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    output_tokens: int = 0
    reasoning_tokens: int = 0
    total_tokens: int = 0
    cache_hit_rate: float | None = None
    estimated_cost_usd: float = 0.0
    cache_saved_usd: float = 0.0
    pricing_source: str = "unpriced"


class AnalyticsDepartmentRow(BaseModel):
    department_id: str
    department_name: str
    active_users: int = 0
    run_count: int = 0
    total_tokens: int = 0
    estimated_cost_usd: float = 0.0


class AnalyticsFailedToolRow(BaseModel):
    tool_name: str
    display_name: str
    failed_count: int = 0
    last_error_code: str | None = None
    last_summary: str | None = None
    last_failed_at: datetime | None = None


class AnalyticsNegativeFeedbackRow(BaseModel):
    id: str
    run_id: str
    session_id: str
    user_id: str
    username: str
    agent_name: str
    model_name: str
    reason: str
    comment: str
    prompt_preview: str
    reply_preview: str
    created_at: datetime


class AdminAnalyticsOverview(BaseModel):
    days: int
    tenant_id: str | None = None
    usd_to_cny_rate: float = 7.2
    catalog_synced_at: datetime | None = None
    summary: AnalyticsSummary
    daily_trend: list[AnalyticsDailyPoint] = Field(default_factory=list[AnalyticsDailyPoint])
    by_agent: list[AnalyticsAgentRow] = Field(default_factory=list[AnalyticsAgentRow])
    by_model: list[AnalyticsModelRow] = Field(default_factory=list[AnalyticsModelRow])
    by_department: list[AnalyticsDepartmentRow] = Field(
        default_factory=list[AnalyticsDepartmentRow]
    )
    top_failed_tools: list[AnalyticsFailedToolRow] = Field(
        default_factory=list[AnalyticsFailedToolRow]
    )
    recent_negative_feedback: list[AnalyticsNegativeFeedbackRow] = Field(
        default_factory=list[AnalyticsNegativeFeedbackRow]
    )


def _ratio(numerator: int, denominator: int) -> float | None:
    if denominator <= 0:
        return None
    return round(min(1.0, max(0.0, numerator / denominator)), 4)


def _opt_int(value: Any) -> int | None:
    if value is None:
        return None
    return round(float(value))


@router.get("/overview", response_model=AdminAnalyticsOverview)
async def get_analytics_overview(
    db: ControlDB,
    days: int = Query(default=30, ge=1, le=90),
    tenant_id: str | None = Query(default=None, max_length=128),
) -> AdminAnalyticsOverview:
    settings = get_settings()
    clean_tenant = tenant_id.strip() if tenant_id and tenant_id.strip() else None
    now_local = datetime.now(SHANGHAI_TZ)
    start_local = (now_local - timedelta(days=days - 1)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    since_utc = start_local.astimezone(UTC)

    where_runs = "r.superseded_at IS NULL AND r.created_at >= %s"
    run_params: list[Any] = [since_utc]
    if clean_tenant:
        where_runs += " AND s.tenant_id = %s"
        run_params.append(clean_tenant)

    where_fb = "f.created_at >= %s"
    fb_params: list[Any] = [since_utc]
    if clean_tenant:
        where_fb += " AND f.tenant_id = %s"
        fb_params.append(clean_tenant)

    async with db.pool.connection() as conn:
        summary_row = await fetch_one(
            conn,
            f"""
            SELECT
                COUNT(*)::bigint AS total_runs,
                COUNT(*) FILTER (WHERE r.status = 'succeeded')::bigint AS succeeded_runs,
                COUNT(*) FILTER (WHERE r.status = 'failed')::bigint AS failed_runs,
                COUNT(*) FILTER (WHERE r.status IN ('cancelled', 'interrupted'))::bigint AS cancelled_runs,
                COUNT(DISTINCT s.user_id)::bigint AS active_users,
                COUNT(DISTINCT s.id)::bigint AS total_sessions,
                COALESCE(SUM(r.input_tokens), 0)::bigint AS input_tokens,
                COALESCE(SUM(r.cache_read_tokens), 0)::bigint AS cache_read_tokens,
                COALESCE(SUM(r.cache_write_tokens), 0)::bigint AS cache_write_tokens,
                COALESCE(SUM(r.output_tokens), 0)::bigint AS output_tokens,
                COALESCE(SUM(r.reasoning_tokens), 0)::bigint AS reasoning_tokens,
                COALESCE(SUM(r.total_tokens), 0)::bigint AS total_tokens,
                COUNT(*) FILTER (WHERE r.total_tokens IS NOT NULL AND r.total_tokens > 0)::bigint AS telemetry_run_count,
                COALESCE(SUM(r.estimated_cost_usd), 0)::double precision AS estimated_cost_usd,
                COALESCE(SUM(r.cache_saved_usd), 0)::double precision AS cache_saved_usd,
                COUNT(*) FILTER (WHERE r.pricing_source = 'catalog')::bigint AS priced_run_count,
                COUNT(*) FILTER (WHERE r.total_tokens IS NOT NULL AND r.total_tokens > 0 AND COALESCE(r.pricing_source, 'unpriced') <> 'catalog')::bigint AS unpriced_run_count,
                AVG(r.ttft_ms) FILTER (WHERE r.ttft_ms IS NOT NULL AND r.ttft_ms > 0) AS avg_ttft_ms,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY r.execution_ms) FILTER (WHERE r.execution_ms > 0) AS p50_execution_ms,
                percentile_cont(0.95) WITHIN GROUP (ORDER BY r.execution_ms) FILTER (WHERE r.execution_ms > 0) AS p95_execution_ms
            FROM chat_runs r
            JOIN chat_sessions s ON s.id = r.session_id
            WHERE {where_runs}
            """,
            tuple(run_params),
        )

        fb_row = await fetch_one(
            conn,
            f"""
            SELECT
                COUNT(*)::bigint AS total,
                COUNT(*) FILTER (WHERE f.rating = 'positive')::bigint AS positive,
                COUNT(*) FILTER (WHERE f.rating = 'negative')::bigint AS negative
            FROM message_feedback f
            WHERE {where_fb}
            """,
            tuple(fb_params),
        )

        daily_rows = await fetch_all(
            conn,
            f"""
            SELECT
                to_char(r.created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS day,
                COUNT(*)::bigint AS total_runs,
                COUNT(*) FILTER (WHERE r.status = 'succeeded')::bigint AS succeeded_runs,
                COUNT(*) FILTER (WHERE r.status = 'failed')::bigint AS failed_runs,
                COALESCE(SUM(r.total_tokens), 0)::bigint AS total_tokens,
                COALESCE(SUM(r.cache_read_tokens), 0)::bigint AS cache_read_tokens,
                COALESCE(SUM(r.estimated_cost_usd), 0)::double precision AS estimated_cost_usd
            FROM chat_runs r
            JOIN chat_sessions s ON s.id = r.session_id
            WHERE {where_runs}
            GROUP BY day
            ORDER BY day ASC
            """,
            tuple(run_params),
        )

        agent_rows = await fetch_all(
            conn,
            f"""
            SELECT
                COALESCE(r.agent_id, s.agent_id, r.snapshot->>'agent_id', 'unknown') AS agent_id,
                COALESCE(
                    MAX(a.draft->>'name'),
                    '未命名 Agent'
                ) AS agent_name,
                COUNT(*)::bigint AS run_count,
                COUNT(*) FILTER (WHERE r.status = 'succeeded')::bigint AS succeeded_runs,
                COUNT(DISTINCT s.user_id)::bigint AS active_users,
                COALESCE(SUM(r.input_tokens), 0)::bigint AS input_tokens,
                COALESCE(SUM(r.cache_read_tokens), 0)::bigint AS cache_read_tokens,
                COALESCE(SUM(r.total_tokens), 0)::bigint AS total_tokens,
                COALESCE(SUM(r.estimated_cost_usd), 0)::double precision AS estimated_cost_usd,
                AVG(r.execution_ms) FILTER (WHERE r.execution_ms > 0) AS avg_execution_ms
            FROM chat_runs r
            JOIN chat_sessions s ON s.id = r.session_id
            LEFT JOIN control_agents a
              ON a.id = COALESCE(r.agent_id, s.agent_id, r.snapshot->>'agent_id')
            WHERE {where_runs}
            GROUP BY 1
            ORDER BY run_count DESC, total_tokens DESC
            LIMIT 20
            """,
            tuple(run_params),
        )

        model_rows = await fetch_all(
            conn,
            f"""
            SELECT
                COALESCE(r.model_id, r.snapshot->>'model_id', r.model_name, r.snapshot->>'model', 'unknown') AS model_key,
                COALESCE(MAX(r.model_name), MAX(r.snapshot->>'model'), '未知模型') AS model_name,
                COALESCE(MAX(m.display_name), MAX(r.model_name), MAX(r.snapshot->>'model'), '未知模型') AS display_name,
                COUNT(*)::bigint AS run_count,
                COALESCE(SUM(r.input_tokens), 0)::bigint AS input_tokens,
                COALESCE(SUM(r.cache_read_tokens), 0)::bigint AS cache_read_tokens,
                COALESCE(SUM(r.cache_write_tokens), 0)::bigint AS cache_write_tokens,
                COALESCE(SUM(r.output_tokens), 0)::bigint AS output_tokens,
                COALESCE(SUM(r.reasoning_tokens), 0)::bigint AS reasoning_tokens,
                COALESCE(SUM(r.total_tokens), 0)::bigint AS total_tokens,
                COALESCE(SUM(r.estimated_cost_usd), 0)::double precision AS estimated_cost_usd,
                COALESCE(SUM(r.cache_saved_usd), 0)::double precision AS cache_saved_usd,
                CASE
                    WHEN COUNT(*) FILTER (WHERE r.pricing_source = 'catalog') > 0 THEN 'catalog'
                    ELSE 'unpriced'
                END AS pricing_source
            FROM chat_runs r
            JOIN chat_sessions s ON s.id = r.session_id
            LEFT JOIN control_models m
              ON m.id = COALESCE(r.model_id, r.snapshot->>'model_id')
            WHERE {where_runs}
            GROUP BY 1
            ORDER BY total_tokens DESC, run_count DESC
            LIMIT 20
            """,
            tuple(run_params),
        )

        dept_rows = await fetch_all(
            conn,
            f"""
            SELECT
                COALESCE(u.department_id, 'unassigned') AS department_id,
                COALESCE(MAX(d.name), '未分配部门') AS department_name,
                COUNT(DISTINCT s.user_id)::bigint AS active_users,
                COUNT(*)::bigint AS run_count,
                COALESCE(SUM(r.total_tokens), 0)::bigint AS total_tokens,
                COALESCE(SUM(r.estimated_cost_usd), 0)::double precision AS estimated_cost_usd
            FROM chat_runs r
            JOIN chat_sessions s ON s.id = r.session_id
            LEFT JOIN identity_users u ON u.tenant_id = s.tenant_id AND u.id = s.user_id
            LEFT JOIN identity_departments d ON d.tenant_id = u.tenant_id AND d.id = u.department_id
            WHERE {where_runs}
            GROUP BY 1
            ORDER BY run_count DESC, active_users DESC
            LIMIT 20
            """,
            tuple(run_params),
        )

        failed_tool_rows = await fetch_all(
            conn,
            f"""
            SELECT
                COALESCE(e.data->>'name', 'unknown') AS tool_name,
                COALESCE(MAX(e.data->>'display_name'), COALESCE(e.data->>'name', 'unknown')) AS display_name,
                COUNT(*)::bigint AS failed_count,
                (ARRAY_AGG(e.data->>'error_code' ORDER BY e.created_at DESC))[1] AS last_error_code,
                (ARRAY_AGG(LEFT(COALESCE(e.data->>'summary', ''), 240) ORDER BY e.created_at DESC))[1] AS last_summary,
                MAX(e.created_at) AS last_failed_at
            FROM chat_run_events e
            JOIN chat_runs r ON r.id = e.run_id
            JOIN chat_sessions s ON s.id = r.session_id
            WHERE e.kind = 'tool.failed' AND {where_runs}
            GROUP BY 1
            ORDER BY failed_count DESC, last_failed_at DESC
            LIMIT 10
            """,
            tuple(run_params),
        )

        neg_fb_rows = await fetch_all(
            conn,
            f"""
            SELECT
                f.id, f.run_id, f.session_id, f.user_id,
                COALESCE(u.display_name, u.username, f.user_id) AS username,
                f.agent_name, f.model_name, f.reason, f.comment,
                f.prompt_preview, f.reply_preview, f.created_at
            FROM message_feedback f
            LEFT JOIN identity_users u ON u.tenant_id = f.tenant_id AND u.id = f.user_id
            WHERE f.rating = 'negative' AND {where_fb}
            ORDER BY f.created_at DESC
            LIMIT 10
            """,
            tuple(fb_params),
        )

        catalog_row = await fetch_one(
            conn,
            "SELECT synced_at FROM control_model_catalog_cache WHERE id = 'models.dev'",
        )

    s_row = summary_row or {}
    f_row = fb_row or {}
    total_runs = int(s_row.get("total_runs") or 0)
    succeeded_runs = int(s_row.get("succeeded_runs") or 0)
    failed_runs = int(s_row.get("failed_runs") or 0)
    cancelled_runs = int(s_row.get("cancelled_runs") or 0)
    input_tokens = int(s_row.get("input_tokens") or 0)
    cache_read_tokens = int(s_row.get("cache_read_tokens") or 0)
    cache_write_tokens = int(s_row.get("cache_write_tokens") or 0)
    output_tokens = int(s_row.get("output_tokens") or 0)
    reasoning_tokens = int(s_row.get("reasoning_tokens") or 0)
    total_tokens = int(s_row.get("total_tokens") or 0)
    fb_total = int(f_row.get("total") or 0)
    fb_pos = int(f_row.get("positive") or 0)
    fb_neg = int(f_row.get("negative") or 0)

    summary = AnalyticsSummary(
        total_runs=total_runs,
        succeeded_runs=succeeded_runs,
        failed_runs=failed_runs,
        cancelled_runs=cancelled_runs,
        success_rate=_ratio(succeeded_runs, total_runs),
        active_users=int(s_row.get("active_users") or 0),
        total_sessions=int(s_row.get("total_sessions") or 0),
        input_tokens=input_tokens,
        cache_read_tokens=cache_read_tokens,
        cache_write_tokens=cache_write_tokens,
        output_tokens=output_tokens,
        reasoning_tokens=reasoning_tokens,
        total_tokens=total_tokens,
        telemetry_run_count=int(s_row.get("telemetry_run_count") or 0),
        cache_hit_rate=_ratio(cache_read_tokens, input_tokens),
        reasoning_ratio=_ratio(reasoning_tokens, output_tokens),
        estimated_cost_usd=round(float(s_row.get("estimated_cost_usd") or 0.0), 6),
        cache_saved_usd=round(float(s_row.get("cache_saved_usd") or 0.0), 6),
        priced_run_count=int(s_row.get("priced_run_count") or 0),
        unpriced_run_count=int(s_row.get("unpriced_run_count") or 0),
        avg_ttft_ms=_opt_int(s_row.get("avg_ttft_ms")),
        p50_execution_ms=_opt_int(s_row.get("p50_execution_ms")),
        p95_execution_ms=_opt_int(s_row.get("p95_execution_ms")),
        feedback_total=fb_total,
        feedback_positive=fb_pos,
        feedback_negative=fb_neg,
        positive_rate=_ratio(fb_pos, fb_total),
    )

    daily_map = {str(row["day"]): row for row in daily_rows}
    daily_trend: list[AnalyticsDailyPoint] = []
    for offset in range(days):
        day_str = (start_local + timedelta(days=offset)).strftime("%Y-%m-%d")
        row = daily_map.get(day_str)
        if row:
            daily_trend.append(
                AnalyticsDailyPoint(
                    date=day_str,
                    total_runs=int(row["total_runs"] or 0),
                    succeeded_runs=int(row["succeeded_runs"] or 0),
                    failed_runs=int(row["failed_runs"] or 0),
                    total_tokens=int(row["total_tokens"] or 0),
                    cache_read_tokens=int(row["cache_read_tokens"] or 0),
                    estimated_cost_usd=round(float(row["estimated_cost_usd"] or 0.0), 6),
                )
            )
        else:
            daily_trend.append(AnalyticsDailyPoint(date=day_str))

    by_agent = [
        AnalyticsAgentRow(
            agent_id=str(row["agent_id"]),
            agent_name=str(row["agent_name"]),
            run_count=int(row["run_count"] or 0),
            succeeded_runs=int(row["succeeded_runs"] or 0),
            active_users=int(row["active_users"] or 0),
            input_tokens=int(row["input_tokens"] or 0),
            cache_read_tokens=int(row["cache_read_tokens"] or 0),
            total_tokens=int(row["total_tokens"] or 0),
            cache_hit_rate=_ratio(
                int(row["cache_read_tokens"] or 0), int(row["input_tokens"] or 0)
            ),
            estimated_cost_usd=round(float(row["estimated_cost_usd"] or 0.0), 6),
            avg_execution_ms=_opt_int(row.get("avg_execution_ms")),
        )
        for row in agent_rows
    ]

    by_model = [
        AnalyticsModelRow(
            model_key=str(row["model_key"]),
            model_name=str(row["model_name"]),
            display_name=str(row["display_name"]),
            run_count=int(row["run_count"] or 0),
            input_tokens=int(row["input_tokens"] or 0),
            cache_read_tokens=int(row["cache_read_tokens"] or 0),
            cache_write_tokens=int(row["cache_write_tokens"] or 0),
            output_tokens=int(row["output_tokens"] or 0),
            reasoning_tokens=int(row["reasoning_tokens"] or 0),
            total_tokens=int(row["total_tokens"] or 0),
            cache_hit_rate=_ratio(
                int(row["cache_read_tokens"] or 0), int(row["input_tokens"] or 0)
            ),
            estimated_cost_usd=round(float(row["estimated_cost_usd"] or 0.0), 6),
            cache_saved_usd=round(float(row["cache_saved_usd"] or 0.0), 6),
            pricing_source=str(row["pricing_source"] or "unpriced"),
        )
        for row in model_rows
    ]

    by_department = [
        AnalyticsDepartmentRow(
            department_id=str(row["department_id"]),
            department_name=str(row["department_name"]),
            active_users=int(row["active_users"] or 0),
            run_count=int(row["run_count"] or 0),
            total_tokens=int(row["total_tokens"] or 0),
            estimated_cost_usd=round(float(row["estimated_cost_usd"] or 0.0), 6),
        )
        for row in dept_rows
    ]

    top_failed_tools = [
        AnalyticsFailedToolRow(
            tool_name=str(row["tool_name"]),
            display_name=str(row["display_name"]),
            failed_count=int(row["failed_count"] or 0),
            last_error_code=str(row["last_error_code"]) if row.get("last_error_code") else None,
            last_summary=str(row["last_summary"]) if row.get("last_summary") else None,
            last_failed_at=row.get("last_failed_at"),
        )
        for row in failed_tool_rows
    ]

    recent_negative_feedback = [
        AnalyticsNegativeFeedbackRow(
            id=str(row["id"]),
            run_id=str(row["run_id"]),
            session_id=str(row["session_id"]),
            user_id=str(row["user_id"]),
            username=str(row["username"]),
            agent_name=str(row["agent_name"]),
            model_name=str(row["model_name"]),
            reason=str(row["reason"]),
            comment=str(row["comment"]),
            prompt_preview=str(row["prompt_preview"]),
            reply_preview=str(row["reply_preview"]),
            created_at=row["created_at"],
        )
        for row in neg_fb_rows
    ]

    return AdminAnalyticsOverview(
        days=days,
        tenant_id=clean_tenant,
        usd_to_cny_rate=settings.analytics_usd_to_cny_rate,
        catalog_synced_at=catalog_row["synced_at"] if catalog_row else None,
        summary=summary,
        daily_trend=daily_trend,
        by_agent=by_agent,
        by_model=by_model,
        by_department=by_department,
        top_failed_tools=top_failed_tools,
        recent_negative_feedback=recent_negative_feedback,
    )
