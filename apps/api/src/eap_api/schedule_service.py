"""User-scoped scheduled tasks, recurrence calculation, and worker dispatch."""

from __future__ import annotations

import calendar
import logging
import re
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Literal, cast
from uuid import uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from eap_api.agent_catalog import (
    accessible_agent_ids,
    resolve_agent_for_principal,
    select_agent_model,
)
from eap_api.control_db import Conn, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.identity import Principal, resolve_principal
from eap_api.store import ChatStore, Identity

logger = logging.getLogger("eap.schedules")

MAX_SCHEDULED_TASKS_PER_USER = 20
MAX_ACTIVE_SCHEDULED_TASKS_PER_USER = 10
MAX_CONSECUTIVE_FAILURES = 5
MAX_TASK_NAME_CHARS = 50
MAX_TASK_PROMPT_CHARS = 8_000
DEFAULT_TIMEZONE = "Asia/Shanghai"
AUTO_PAUSED_MESSAGE = f"连续执行失败 {MAX_CONSECUTIVE_FAILURES} 次已自动暂停，请检查提示词、模型或 Agent 配置后重新开启。"
RUN_TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")

ScheduleFrequency = Literal["daily", "weekdays", "weekly", "monthly", "once"]
ScheduledTaskStatus = Literal["active", "paused", "completed", "expired"]
ScheduledTaskRunStatus = Literal[
    "queued",
    "running",
    "succeeded",
    "failed",
    "cancelled",
    "interrupted",
    "skipped_busy",
]
ScheduledTriggerKind = Literal["scheduled", "manual"]

VALID_FREQUENCIES = frozenset({"daily", "weekdays", "weekly", "monthly", "once"})
VALID_TASK_STATUSES = frozenset({"active", "paused", "completed", "expired"})
VALID_RUN_STATUSES = frozenset(
    {"queued", "running", "succeeded", "failed", "cancelled", "interrupted", "skipped_busy"}
)

RunSubmitFn = Callable[..., Awaitable[dict[str, Any]]]


def parse_timezone(value: str) -> ZoneInfo:
    cleaned = value.strip() or DEFAULT_TIMEZONE
    try:
        return ZoneInfo(cleaned)
    except ZoneInfoNotFoundError as exc:
        raise ControlError(422, "invalid_timezone", f"不支持的时区：{cleaned}") from exc


def parse_run_time(value: str) -> time:
    match = RUN_TIME_RE.match(value.strip())
    if match is None:
        raise ControlError(422, "invalid_run_time", "执行时间格式必须为 HH:MM（24 小时制）。")
    return time(int(match.group(1)), int(match.group(2)))


def add_months(base: date, months: int) -> date:
    total = (base.year * 12 + (base.month - 1)) + months
    year, month_zero = divmod(total, 12)
    month = month_zero + 1
    day = min(base.day, calendar.monthrange(year, month)[1])
    return date(year, month, day)


def default_expires_on(frequency: ScheduleFrequency, base_date: date) -> date | None:
    if frequency == "once":
        return None
    if frequency == "daily":
        return base_date + timedelta(days=7)
    if frequency == "weekdays":
        return base_date + timedelta(days=14)
    if frequency == "weekly":
        return add_months(base_date, 1)
    return add_months(base_date, 3)


def _local_datetime(target_date: date, target_time: time, tz: ZoneInfo) -> datetime:
    return datetime.combine(target_date, target_time, tzinfo=tz)


def compute_next_run_at(
    frequency: ScheduleFrequency,
    run_time: str,
    timezone: str,
    *,
    day_of_week: int | None = None,
    day_of_month: int | None = None,
    once_date: date | None = None,
    expires_on: date | None = None,
    after_utc: datetime | None = None,
) -> datetime | None:
    """Compute the earliest UTC datetime strictly after ``after_utc`` matching the rule."""
    tz = parse_timezone(timezone)
    target_time = parse_run_time(run_time)
    ref_utc = (after_utc or datetime.now(UTC)).astimezone(UTC)
    ref_local = ref_utc.astimezone(tz)

    candidate: datetime | None = None
    if frequency == "once":
        if once_date is None:
            raise ControlError(422, "once_date_required", "一次性任务必须指定执行日期。")
        target = _local_datetime(once_date, target_time, tz)
        if target.astimezone(UTC) <= ref_utc:
            return None
        return target.astimezone(UTC)

    if frequency == "daily":
        today_slot = _local_datetime(ref_local.date(), target_time, tz)
        candidate = (
            today_slot
            if today_slot.astimezone(UTC) > ref_utc
            else _local_datetime(ref_local.date() + timedelta(days=1), target_time, tz)
        )
    elif frequency == "weekdays":
        probe = ref_local.date()
        for _ in range(10):
            if probe.isoweekday() <= 5:
                slot = _local_datetime(probe, target_time, tz)
                if slot.astimezone(UTC) > ref_utc:
                    candidate = slot
                    break
            probe += timedelta(days=1)
    elif frequency == "weekly":
        if day_of_week is None or not (1 <= day_of_week <= 7):
            raise ControlError(422, "day_of_week_required", "每周任务必须选择周一至周日。")
        delta = (day_of_week - ref_local.isoweekday()) % 7
        target_date = ref_local.date() + timedelta(days=delta)
        slot = _local_datetime(target_date, target_time, tz)
        if slot.astimezone(UTC) <= ref_utc:
            target_date += timedelta(days=7)
            slot = _local_datetime(target_date, target_time, tz)
        candidate = slot
    elif frequency == "monthly":
        if day_of_month is None or not (1 <= day_of_month <= 31):
            raise ControlError(422, "day_of_month_required", "每月任务必须选择 1 日至 31 日。")
        year, month = ref_local.year, ref_local.month
        for _ in range(13):
            last_day = calendar.monthrange(year, month)[1]
            target_date = date(year, month, min(day_of_month, last_day))
            slot = _local_datetime(target_date, target_time, tz)
            if slot.astimezone(UTC) > ref_utc:
                candidate = slot
                break
            if month == 12:
                year += 1
                month = 1
            else:
                month += 1

    if candidate is None:
        return None
    if expires_on is not None and candidate.date() > expires_on:
        return None
    return candidate.astimezone(UTC)


def summarize_output(text: str, max_chars: int = 240) -> str:
    collapsed = " ".join(text.split())
    if len(collapsed) <= max_chars:
        return collapsed
    return collapsed[: max_chars - 1].rstrip() + "…"


class ScheduledTaskView(BaseModel):
    id: str
    name: str
    prompt: str
    agent_id: str
    agent_name: str | None = None
    model_id: str | None = None
    model_name: str | None = None
    web_search_enabled: bool = False
    frequency: ScheduleFrequency
    day_of_week: int | None = None
    day_of_month: int | None = None
    once_date: date | None = None
    run_time: str
    timezone: str = DEFAULT_TIMEZONE
    expires_on: date | None = None
    status: ScheduledTaskStatus
    next_run_at: datetime | None = None
    last_run_at: datetime | None = None
    last_run_status: ScheduledTaskRunStatus | None = None
    last_error_code: str | None = None
    consecutive_failures: int = 0
    auto_paused_reason: str | None = None
    has_unread: bool = False
    run_count: int = Field(default=0, ge=0)
    created_at: datetime
    updated_at: datetime


class ScheduledTaskListView(BaseModel):
    items: list[ScheduledTaskView]
    unread_count: int = Field(default=0, ge=0)
    active_count: int = Field(default=0, ge=0)
    max_tasks: int = MAX_SCHEDULED_TASKS_PER_USER
    max_active: int = MAX_ACTIVE_SCHEDULED_TASKS_PER_USER


class ScheduledTaskRunView(BaseModel):
    id: str
    task_id: str
    trigger_kind: ScheduledTriggerKind
    scheduled_for: datetime
    session_id: str | None = None
    run_id: str | None = None
    status: ScheduledTaskRunStatus
    error_code: str | None = None
    error_message: str | None = None
    output_preview: str = ""
    started_at: datetime
    finished_at: datetime | None = None
    created_at: datetime


class ScheduledTaskCreateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=MAX_TASK_NAME_CHARS)
    prompt: str = Field(min_length=1, max_length=MAX_TASK_PROMPT_CHARS)
    agent_id: str = Field(min_length=1, max_length=80)
    model_id: str | None = Field(default=None, min_length=1, max_length=80)
    web_search_enabled: bool = False
    frequency: ScheduleFrequency = "daily"
    day_of_week: int | None = Field(default=None, ge=1, le=7)
    day_of_month: int | None = Field(default=None, ge=1, le=31)
    once_date: date | None = None
    run_time: str = Field(min_length=5, max_length=5)
    timezone: str = Field(default=DEFAULT_TIMEZONE, min_length=1, max_length=64)
    expires_on: date | None = None

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("任务名称不能为空")
        return trimmed

    @field_validator("prompt")
    @classmethod
    def clean_prompt(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("任务提示词不能为空")
        return trimmed

    @field_validator("run_time")
    @classmethod
    def clean_run_time(cls, value: str) -> str:
        trimmed = value.strip()
        if RUN_TIME_RE.match(trimmed) is None:
            raise ValueError("执行时间格式必须为 HH:MM")
        return trimmed

    @field_validator("timezone")
    @classmethod
    def clean_timezone(cls, value: str) -> str:
        trimmed = value.strip() or DEFAULT_TIMEZONE
        try:
            ZoneInfo(trimmed)
        except ZoneInfoNotFoundError as exc:
            raise ValueError("不支持的时区") from exc
        return trimmed

    @model_validator(mode="after")
    def validate_schedule_fields(self) -> ScheduledTaskCreateInput:
        if self.frequency == "weekly" and self.day_of_week is None:
            raise ValueError("每周任务必须选择星期几")
        if self.frequency == "monthly" and self.day_of_month is None:
            raise ValueError("每月任务必须选择日期")
        if self.frequency == "once" and self.once_date is None:
            raise ValueError("一次性任务必须选择执行日期")
        return self


class ScheduledTaskUpdateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=MAX_TASK_NAME_CHARS)
    prompt: str | None = Field(default=None, min_length=1, max_length=MAX_TASK_PROMPT_CHARS)
    agent_id: str | None = Field(default=None, min_length=1, max_length=80)
    model_id: str | None = Field(default=None, min_length=1, max_length=80)
    web_search_enabled: bool | None = None
    frequency: ScheduleFrequency | None = None
    day_of_week: int | None = Field(default=None, ge=1, le=7)
    day_of_month: int | None = Field(default=None, ge=1, le=31)
    once_date: date | None = None
    run_time: str | None = Field(default=None, min_length=5, max_length=5)
    timezone: str | None = Field(default=None, min_length=1, max_length=64)
    expires_on: date | None = None
    enabled: bool | None = None

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("任务名称不能为空")
        return trimmed

    @field_validator("prompt")
    @classmethod
    def clean_prompt(cls, value: str | None) -> str | None:
        if value is None:
            return None
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("任务提示词不能为空")
        return trimmed

    @field_validator("run_time")
    @classmethod
    def clean_run_time(cls, value: str | None) -> str | None:
        if value is None:
            return None
        trimmed = value.strip()
        if RUN_TIME_RE.match(trimmed) is None:
            raise ValueError("执行时间格式必须为 HH:MM")
        return trimmed

    @field_validator("timezone")
    @classmethod
    def clean_timezone(cls, value: str | None) -> str | None:
        if value is None:
            return None
        trimmed = value.strip()
        try:
            ZoneInfo(trimmed)
        except ZoneInfoNotFoundError as exc:
            raise ValueError("不支持的时区") from exc
        return trimmed


def task_view(row: dict[str, Any]) -> ScheduledTaskView:
    raw_freq = str(row.get("frequency") or "daily")
    freq: ScheduleFrequency = (
        cast(ScheduleFrequency, raw_freq) if raw_freq in VALID_FREQUENCIES else "daily"
    )
    raw_status = str(row.get("status") or "paused")
    status: ScheduledTaskStatus = (
        cast(ScheduledTaskStatus, raw_status) if raw_status in VALID_TASK_STATUSES else "paused"
    )
    raw_last_status = row.get("last_run_status")
    last_run_status: ScheduledTaskRunStatus | None = (
        cast(ScheduledTaskRunStatus, str(raw_last_status))
        if isinstance(raw_last_status, str) and raw_last_status in VALID_RUN_STATUSES
        else None
    )
    return ScheduledTaskView(
        id=str(row["id"]),
        name=str(row["name"]),
        prompt=str(row["prompt"]),
        agent_id=str(row["agent_id"]),
        agent_name=str(row["agent_name"]) if row.get("agent_name") else None,
        model_id=str(row["model_id"]) if row.get("model_id") else None,
        model_name=str(row["model_name"]) if row.get("model_name") else None,
        web_search_enabled=bool(row.get("web_search_enabled", False)),
        frequency=freq,
        day_of_week=int(row["day_of_week"]) if row.get("day_of_week") is not None else None,
        day_of_month=int(row["day_of_month"]) if row.get("day_of_month") is not None else None,
        once_date=row.get("once_date"),
        run_time=str(row["run_time"]),
        timezone=str(row.get("timezone") or DEFAULT_TIMEZONE),
        expires_on=row.get("expires_on"),
        status=status,
        next_run_at=row.get("next_run_at"),
        last_run_at=row.get("last_run_at"),
        last_run_status=last_run_status,
        last_error_code=str(row["last_error_code"]) if row.get("last_error_code") else None,
        consecutive_failures=int(row.get("consecutive_failures") or 0),
        auto_paused_reason=str(row["auto_paused_reason"])
        if row.get("auto_paused_reason")
        else None,
        has_unread=bool(row.get("has_unread", False)),
        run_count=int(row.get("run_count") or 0),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def task_run_view(row: dict[str, Any]) -> ScheduledTaskRunView:
    raw_status = str(row.get("status") or "failed")
    status: ScheduledTaskRunStatus = (
        cast(ScheduledTaskRunStatus, raw_status) if raw_status in VALID_RUN_STATUSES else "failed"
    )
    raw_kind = str(row.get("trigger_kind") or "scheduled")
    trigger_kind: ScheduledTriggerKind = "manual" if raw_kind == "manual" else "scheduled"
    return ScheduledTaskRunView(
        id=str(row["id"]),
        task_id=str(row["task_id"]),
        trigger_kind=trigger_kind,
        scheduled_for=row["scheduled_for"],
        session_id=str(row["session_id"]) if row.get("session_id") else None,
        run_id=str(row["run_id"]) if row.get("run_id") else None,
        status=status,
        error_code=str(row["error_code"]) if row.get("error_code") else None,
        error_message=str(row["error_message"]) if row.get("error_message") else None,
        output_preview=str(row.get("output_preview") or ""),
        started_at=row["started_at"],
        finished_at=row.get("finished_at"),
        created_at=row["created_at"],
    )


def _normalize_schedule_params(
    frequency: ScheduleFrequency,
    day_of_week: int | None,
    day_of_month: int | None,
    once_date: date | None,
    expires_on: date | None,
) -> tuple[int | None, int | None, date | None, date | None]:
    if frequency == "daily" or frequency == "weekdays":
        return None, None, None, expires_on
    if frequency == "weekly":
        if day_of_week is None:
            raise ControlError(422, "day_of_week_required", "每周任务必须选择周一至周日。")
        return day_of_week, None, None, expires_on
    if frequency == "monthly":
        if day_of_month is None:
            raise ControlError(422, "day_of_month_required", "每月任务必须选择 1 日至 31 日。")
        return None, day_of_month, None, expires_on
    if once_date is None:
        raise ControlError(422, "once_date_required", "一次性任务必须指定执行日期。")
    return None, None, once_date, None


def _session_title(name: str, when_utc: datetime, timezone: str) -> str:
    try:
        tz = ZoneInfo(timezone)
    except ZoneInfoNotFoundError:
        tz = ZoneInfo(DEFAULT_TIMEZONE)
    local_label = when_utc.astimezone(tz).strftime("%m-%d %H:%M")
    prefix = name.strip()[:72] or "定时任务"
    return f"{prefix} · {local_label}"[:100]


_TASK_SELECT_SQL = """
    SELECT t.*,
           COALESCE(av.config->>'name', a.draft->>'name') AS agent_name,
           COALESCE(m.display_name, m.id) AS model_name,
           (SELECT COUNT(*) FROM scheduled_task_runs r WHERE r.task_id = t.id) AS run_count
    FROM scheduled_tasks t
    LEFT JOIN control_agents a ON a.id = t.agent_id
    LEFT JOIN control_agent_versions av
      ON av.agent_id = a.id AND av.version = a.published_version
    LEFT JOIN control_models m ON m.id = t.model_id
"""


class ScheduleService:
    def __init__(self, store: ChatStore, *, submit_run: RunSubmitFn | None = None) -> None:
        self.store = store
        self._submit_run = submit_run

    def bind_submit(self, submit_run: RunSubmitFn) -> None:
        self._submit_run = submit_run

    async def _validate_agent_and_model(
        self, conn: Conn, principal: Principal, agent_id: str, model_id: str | None
    ) -> None:
        selected = await resolve_agent_for_principal(conn, agent_id, principal)
        await select_agent_model(conn, selected, model_id)

    async def list(self, identity: Identity) -> ScheduledTaskListView:
        async with self.store.pool.connection() as conn:
            rows = await fetch_all(
                conn,
                _TASK_SELECT_SQL
                + """
                WHERE t.tenant_id = %s AND t.user_id = %s
                ORDER BY (t.status = 'active') DESC, t.updated_at DESC, t.created_at DESC
                LIMIT %s
                """,
                (identity.tenant_id, identity.user_id, MAX_SCHEDULED_TASKS_PER_USER),
            )
        items = [task_view(row) for row in rows]
        return ScheduledTaskListView(
            items=items,
            unread_count=sum(1 for item in items if item.has_unread),
            active_count=sum(1 for item in items if item.status == "active"),
        )

    async def get(self, task_id: str, identity: Identity) -> ScheduledTaskView:
        async with self.store.pool.connection() as conn:
            row = await fetch_one(
                conn,
                _TASK_SELECT_SQL
                + """
                WHERE t.id = %s AND t.tenant_id = %s AND t.user_id = %s
                """,
                (task_id, identity.tenant_id, identity.user_id),
            )
        if row is None:
            raise ControlError(404, "scheduled_task_not_found", "定时任务不存在或无权访问。")
        return task_view(row)

    async def create(
        self,
        principal: Principal,
        payload: ScheduledTaskCreateInput,
        *,
        now_utc: datetime | None = None,
    ) -> ScheduledTaskView:
        ref_now = now_utc or datetime.now(UTC)
        day_of_week, day_of_month, once_date, expires_on = _normalize_schedule_params(
            payload.frequency,
            payload.day_of_week,
            payload.day_of_month,
            payload.once_date,
            payload.expires_on,
        )
        next_run_at = compute_next_run_at(
            payload.frequency,
            payload.run_time,
            payload.timezone,
            day_of_week=day_of_week,
            day_of_month=day_of_month,
            once_date=once_date,
            expires_on=expires_on,
            after_utc=ref_now,
        )
        if next_run_at is None:
            if payload.frequency == "once":
                raise ControlError(
                    422, "schedule_time_in_past", "一次性任务的执行时间必须晚于当前时间。"
                )
            raise ControlError(422, "schedule_expired", "过期时间必须晚于下一次执行时间。")

        identity = principal.identity
        async with self.store.pool.connection() as conn, conn.transaction():
            await self._validate_agent_and_model(
                conn, principal, payload.agent_id, payload.model_id
            )
            counts = await fetch_one(
                conn,
                """
                SELECT COUNT(*) AS total,
                       COUNT(*) FILTER (WHERE status = 'active') AS active
                FROM scheduled_tasks
                WHERE tenant_id = %s AND user_id = %s
                """,
                (identity.tenant_id, identity.user_id),
            )
            if counts is not None and int(counts["total"]) >= MAX_SCHEDULED_TASKS_PER_USER:
                raise ControlError(
                    422,
                    "scheduled_task_limit_exceeded",
                    f"个人最多可创建 {MAX_SCHEDULED_TASKS_PER_USER} 个定时任务，请先清理旧任务。",
                )
            if counts is not None and int(counts["active"]) >= MAX_ACTIVE_SCHEDULED_TASKS_PER_USER:
                raise ControlError(
                    422,
                    "scheduled_task_active_limit_exceeded",
                    f"同时启用的定时任务最多 {MAX_ACTIVE_SCHEDULED_TASKS_PER_USER} 个，请先暂停部分任务。",
                )
            task_id = str(uuid4())
            await conn.execute(
                """
                INSERT INTO scheduled_tasks(
                    id, tenant_id, user_id, name, prompt, agent_id, model_id,
                    web_search_enabled, frequency, day_of_week, day_of_month, once_date,
                    run_time, timezone, expires_on, status, next_run_at
                )
                VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'active',%s)
                """,
                (
                    task_id,
                    identity.tenant_id,
                    identity.user_id,
                    payload.name,
                    payload.prompt,
                    payload.agent_id,
                    payload.model_id,
                    payload.web_search_enabled,
                    payload.frequency,
                    day_of_week,
                    day_of_month,
                    once_date,
                    payload.run_time,
                    payload.timezone,
                    expires_on,
                    next_run_at,
                ),
            )
        return await self.get(task_id, identity)

    async def update(
        self,
        task_id: str,
        principal: Principal,
        payload: ScheduledTaskUpdateInput,
        *,
        now_utc: datetime | None = None,
    ) -> ScheduledTaskView:
        ref_now = now_utc or datetime.now(UTC)
        fields = payload.model_fields_set
        identity = principal.identity

        async with self.store.pool.connection() as conn, conn.transaction():
            current = await fetch_one(
                conn,
                "SELECT * FROM scheduled_tasks WHERE id=%s AND tenant_id=%s AND user_id=%s FOR UPDATE",
                (task_id, identity.tenant_id, identity.user_id),
            )
            if current is None:
                raise ControlError(404, "scheduled_task_not_found", "定时任务不存在或无权访问。")

            name = (
                payload.name if "name" in fields and payload.name is not None else current["name"]
            )
            prompt = (
                payload.prompt
                if "prompt" in fields and payload.prompt is not None
                else current["prompt"]
            )
            agent_id = (
                payload.agent_id
                if "agent_id" in fields and payload.agent_id is not None
                else current["agent_id"]
            )
            model_id = payload.model_id if "model_id" in fields else current.get("model_id")
            web_search_enabled = (
                payload.web_search_enabled
                if "web_search_enabled" in fields and payload.web_search_enabled is not None
                else bool(current.get("web_search_enabled", False))
            )
            frequency: ScheduleFrequency = (
                payload.frequency
                if "frequency" in fields and payload.frequency is not None
                else cast(ScheduleFrequency, current["frequency"])
            )
            day_of_week = (
                payload.day_of_week if "day_of_week" in fields else current.get("day_of_week")
            )
            day_of_month = (
                payload.day_of_month if "day_of_month" in fields else current.get("day_of_month")
            )
            once_date = payload.once_date if "once_date" in fields else current.get("once_date")
            run_time = (
                payload.run_time
                if "run_time" in fields and payload.run_time is not None
                else str(current["run_time"])
            )
            timezone = (
                payload.timezone
                if "timezone" in fields and payload.timezone is not None
                else str(current["timezone"])
            )
            expires_on = payload.expires_on if "expires_on" in fields else current.get("expires_on")
            day_of_week, day_of_month, once_date, expires_on = _normalize_schedule_params(
                frequency, day_of_week, day_of_month, once_date, expires_on
            )

            if "agent_id" in fields or "model_id" in fields or payload.enabled is True:
                await self._validate_agent_and_model(conn, principal, agent_id, model_id)

            current_status = str(current["status"])
            if "enabled" in fields and payload.enabled is not None:
                want_active = payload.enabled
            else:
                want_active = current_status == "active"

            schedule_changed = bool(
                fields
                & {
                    "frequency",
                    "day_of_week",
                    "day_of_month",
                    "once_date",
                    "run_time",
                    "timezone",
                    "expires_on",
                }
            )

            next_status: ScheduledTaskStatus
            next_run_at: datetime | None
            consecutive_failures = int(current.get("consecutive_failures") or 0)
            auto_paused_reason = current.get("auto_paused_reason")

            if want_active:
                if current_status != "active":
                    active_row = await fetch_one(
                        conn,
                        """
                        SELECT COUNT(*) AS active
                        FROM scheduled_tasks
                        WHERE tenant_id=%s AND user_id=%s AND status='active' AND id<>%s
                        """,
                        (identity.tenant_id, identity.user_id, task_id),
                    )
                    if (
                        active_row is not None
                        and int(active_row["active"]) >= MAX_ACTIVE_SCHEDULED_TASKS_PER_USER
                    ):
                        raise ControlError(
                            422,
                            "scheduled_task_active_limit_exceeded",
                            f"同时启用的定时任务最多 {MAX_ACTIVE_SCHEDULED_TASKS_PER_USER} 个，请先暂停部分任务。",
                        )
                next_run_at = compute_next_run_at(
                    frequency,
                    run_time,
                    timezone,
                    day_of_week=day_of_week,
                    day_of_month=day_of_month,
                    once_date=once_date,
                    expires_on=expires_on,
                    after_utc=ref_now,
                )
                if next_run_at is None:
                    if frequency == "once":
                        raise ControlError(
                            422,
                            "schedule_time_in_past",
                            "一次性任务的执行时间必须晚于当前时间，请更新执行时间后再开启。",
                        )
                    raise ControlError(
                        422,
                        "schedule_expired",
                        "过期时间已过，请延长过期时间后再开启。",
                    )
                next_status = "active"
                if current_status != "active" or schedule_changed:
                    consecutive_failures = 0
                    auto_paused_reason = None
            else:
                if "enabled" in fields and payload.enabled is False:
                    next_status = "paused"
                    auto_paused_reason = None
                elif current_status in {"completed", "expired"} and not schedule_changed:
                    next_status = cast(ScheduledTaskStatus, current_status)
                else:
                    next_status = "paused"
                next_run_at = None

            await conn.execute(
                """
                UPDATE scheduled_tasks
                SET name=%s, prompt=%s, agent_id=%s, model_id=%s, web_search_enabled=%s,
                    frequency=%s, day_of_week=%s, day_of_month=%s, once_date=%s,
                    run_time=%s, timezone=%s, expires_on=%s, status=%s, next_run_at=%s,
                    consecutive_failures=%s, auto_paused_reason=%s, updated_at=now()
                WHERE id=%s AND tenant_id=%s AND user_id=%s
                """,
                (
                    name,
                    prompt,
                    agent_id,
                    model_id,
                    web_search_enabled,
                    frequency,
                    day_of_week,
                    day_of_month,
                    once_date,
                    run_time,
                    timezone,
                    expires_on,
                    next_status,
                    next_run_at,
                    consecutive_failures,
                    auto_paused_reason,
                    task_id,
                    identity.tenant_id,
                    identity.user_id,
                ),
            )
        return await self.get(task_id, identity)

    async def delete(self, task_id: str, identity: Identity) -> None:
        async with self.store.pool.connection() as conn, conn.transaction():
            cur = await conn.execute(
                "DELETE FROM scheduled_tasks WHERE id=%s AND tenant_id=%s AND user_id=%s RETURNING id",
                (task_id, identity.tenant_id, identity.user_id),
            )
            if await cur.fetchone() is None:
                raise ControlError(404, "scheduled_task_not_found", "定时任务不存在或无权访问。")

    async def mark_read(self, task_id: str, identity: Identity) -> ScheduledTaskView:
        async with self.store.pool.connection() as conn:
            cur = await conn.execute(
                "UPDATE scheduled_tasks SET has_unread=false WHERE id=%s AND tenant_id=%s AND user_id=%s RETURNING id",
                (task_id, identity.tenant_id, identity.user_id),
            )
            if await cur.fetchone() is None:
                raise ControlError(404, "scheduled_task_not_found", "定时任务不存在或无权访问。")
        return await self.get(task_id, identity)

    async def list_runs(
        self, task_id: str, principal: Principal, *, limit: int = 50
    ) -> list[ScheduledTaskRunView]:
        safe_limit = max(1, min(100, limit))
        identity = principal.identity
        task = await self.get(task_id, identity)
        async with self.store.pool.connection() as conn:
            await resolve_agent_for_principal(conn, task.agent_id, principal)
            accessible_ids = await accessible_agent_ids(conn, principal)
            rows = await fetch_all(
                conn,
                """
                SELECT r.* FROM scheduled_task_runs r
                LEFT JOIN chat_sessions s ON s.id=r.session_id
                    AND s.tenant_id=r.tenant_id AND s.user_id=r.user_id
                WHERE r.task_id=%s AND r.tenant_id=%s AND r.user_id=%s
                AND (s.agent_id=ANY(%s)
                     OR (r.session_id IS NULL AND r.run_id IS NULL AND r.output_preview=''))
                ORDER BY r.created_at DESC, r.id DESC
                LIMIT %s
                """,
                (task_id, identity.tenant_id, identity.user_id, sorted(accessible_ids), safe_limit),
            )
        return [task_run_view(row) for row in rows]

    async def trigger_manual(
        self, task_id: str, principal: Principal, *, now_utc: datetime | None = None
    ) -> ScheduledTaskRunView:
        if self._submit_run is None:
            raise ControlError(503, "schedules_unavailable", "定时任务调度服务尚未就绪。")
        ref_now = now_utc or datetime.now(UTC)
        identity = principal.identity

        async with self.store.pool.connection() as conn, conn.transaction():
            task = await fetch_one(
                conn,
                "SELECT * FROM scheduled_tasks WHERE id=%s AND tenant_id=%s AND user_id=%s FOR UPDATE",
                (task_id, identity.tenant_id, identity.user_id),
            )
            if task is None:
                raise ControlError(404, "scheduled_task_not_found", "定时任务不存在或无权访问。")
            busy = await fetch_one(
                conn,
                "SELECT id FROM scheduled_task_runs WHERE task_id=%s AND status IN ('queued','running') LIMIT 1",
                (task_id,),
            )
            if busy is not None:
                raise ControlError(
                    409, "scheduled_task_busy", "该定时任务正在执行中，请等待当前运行完成。"
                )
            await self._validate_agent_and_model(
                conn, principal, str(task["agent_id"]), task.get("model_id")
            )
            task_run_id = str(uuid4())
            await conn.execute(
                """
                INSERT INTO scheduled_task_runs(
                    id, task_id, tenant_id, user_id, trigger_kind, scheduled_for, status
                )
                VALUES(%s,%s,%s,%s,'manual',%s,'queued')
                """,
                (task_run_id, task_id, identity.tenant_id, identity.user_id, ref_now),
            )
            await conn.execute(
                "UPDATE scheduled_tasks SET last_run_at=%s, last_run_status='queued', updated_at=now() WHERE id=%s",
                (ref_now, task_id),
            )

        return await self._dispatch_claimed_run(task_run_id, task, principal, ref_now)

    async def poll_due_tasks(self, *, now_utc: datetime | None = None, batch_size: int = 10) -> int:
        """Atomically claim due tasks and dispatch Runs through RunManager.submit."""
        if self._submit_run is None:
            return 0
        ref_now = now_utc or datetime.now(UTC)
        claimed: list[tuple[str, dict[str, Any], datetime]] = []

        async with self.store.pool.connection() as conn, conn.transaction():
            due_rows = await fetch_all(
                conn,
                """
                SELECT * FROM scheduled_tasks
                WHERE status='active' AND next_run_at IS NOT NULL AND next_run_at <= %s
                ORDER BY next_run_at ASC
                LIMIT %s
                FOR UPDATE SKIP LOCKED
                """,
                (ref_now, batch_size),
            )
            for task in due_rows:
                task_id = str(task["id"])
                scheduled_for: datetime = task["next_run_at"]
                freq = cast(ScheduleFrequency, str(task["frequency"]))
                after_anchor = max(ref_now, scheduled_for)
                if freq == "once":
                    next_status: ScheduledTaskStatus = "completed"
                    next_run_at: datetime | None = None
                else:
                    next_run_at = compute_next_run_at(
                        freq,
                        str(task["run_time"]),
                        str(task.get("timezone") or DEFAULT_TIMEZONE),
                        day_of_week=task.get("day_of_week"),
                        day_of_month=task.get("day_of_month"),
                        once_date=task.get("once_date"),
                        expires_on=task.get("expires_on"),
                        after_utc=after_anchor,
                    )
                    next_status = "active" if next_run_at is not None else "expired"

                busy = await fetch_one(
                    conn,
                    "SELECT id FROM scheduled_task_runs WHERE task_id=%s AND status IN ('queued','running') LIMIT 1",
                    (task_id,),
                )
                task_run_id = str(uuid4())
                if busy is not None:
                    cur = await conn.execute(
                        """
                        INSERT INTO scheduled_task_runs(
                            id, task_id, tenant_id, user_id, trigger_kind, scheduled_for,
                            status, error_code, error_message, finished_at
                        )
                        VALUES(%s,%s,%s,%s,'scheduled',%s,'skipped_busy','previous_run_active',%s,%s)
                        ON CONFLICT (task_id, scheduled_for) WHERE trigger_kind = 'scheduled'
                        DO NOTHING
                        RETURNING id
                        """,
                        (
                            task_run_id,
                            task_id,
                            task["tenant_id"],
                            task["user_id"],
                            scheduled_for,
                            "上一轮执行尚未完成，已跳过本次触发。",
                            ref_now,
                        ),
                    )
                    inserted = await cur.fetchone()
                    await conn.execute(
                        """
                        UPDATE scheduled_tasks
                        SET status=%s, next_run_at=%s,
                            last_run_at=CASE WHEN %s THEN %s ELSE last_run_at END,
                            last_run_status=CASE WHEN %s THEN 'skipped_busy' ELSE last_run_status END,
                            updated_at=now()
                        WHERE id=%s
                        """,
                        (
                            next_status,
                            next_run_at,
                            inserted is not None,
                            ref_now,
                            inserted is not None,
                            task_id,
                        ),
                    )
                    continue

                cur = await conn.execute(
                    """
                    INSERT INTO scheduled_task_runs(
                        id, task_id, tenant_id, user_id, trigger_kind, scheduled_for, status
                    )
                    VALUES(%s,%s,%s,%s,'scheduled',%s,'queued')
                    ON CONFLICT (task_id, scheduled_for) WHERE trigger_kind = 'scheduled'
                    DO NOTHING
                    RETURNING id
                    """,
                    (
                        task_run_id,
                        task_id,
                        task["tenant_id"],
                        task["user_id"],
                        scheduled_for,
                    ),
                )
                inserted = await cur.fetchone()
                await conn.execute(
                    """
                    UPDATE scheduled_tasks
                    SET status=%s, next_run_at=%s,
                        last_run_at=CASE WHEN %s THEN %s ELSE last_run_at END,
                        last_run_status=CASE WHEN %s THEN 'queued' ELSE last_run_status END,
                        updated_at=now()
                    WHERE id=%s
                    """,
                    (
                        next_status,
                        next_run_at,
                        inserted is not None,
                        ref_now,
                        inserted is not None,
                        task_id,
                    ),
                )
                if inserted is not None:
                    claimed.append((task_run_id, dict(task), scheduled_for))

        dispatched = 0
        for task_run_id, task, scheduled_for in claimed:
            identity = Identity(str(task["tenant_id"]), str(task["user_id"]))
            try:
                async with self.store.pool.connection() as conn:
                    principal = await resolve_principal(conn, identity)
                    await resolve_agent_for_principal(conn, str(task["agent_id"]), principal)
                await self._dispatch_claimed_run(task_run_id, task, principal, scheduled_for)
                dispatched += 1
            except ControlError as error:
                await self.sync_run_terminal(
                    task_run_id,
                    status="failed",
                    error_code=error.code,
                    error_message=error.message,
                )
            except Exception:  # noqa: BLE001 -- poller must isolate single-task errors.
                logger.warning('{"event":"scheduled_task.dispatch_failed"}')
                await self.sync_run_terminal(
                    task_run_id,
                    status="failed",
                    error_code="dispatch_failed",
                    error_message="定时任务派发失败，请稍后重试。",
                )
        return dispatched

    async def _dispatch_claimed_run(
        self,
        task_run_id: str,
        task: dict[str, Any],
        principal: Principal,
        scheduled_for: datetime,
    ) -> ScheduledTaskRunView:
        assert self._submit_run is not None
        task_id = str(task["id"])
        title = _session_title(
            str(task["name"]),
            scheduled_for,
            str(task.get("timezone") or DEFAULT_TIMEZONE),
        )
        try:
            session = await self.store.create_session(
                principal.identity,
                title=title,
                agent_id=str(task["agent_id"]),
                scheduled_task_id=task_id,
                promoted_to_history=False,
            )
            run = await self._submit_run(
                str(session["id"]),
                principal,
                str(task["prompt"]),
                f"sched:{task_run_id}",
                None,
                web_search_enabled=bool(task.get("web_search_enabled", False)),
                model_id=str(task["model_id"]) if task.get("model_id") else None,
                scheduled_mode=True,
                scheduled_task_id=task_id,
                scheduled_task_run_id=task_run_id,
            )
        except ControlError as error:
            await self.sync_run_terminal(
                task_run_id,
                status="failed",
                error_code=error.code,
                error_message=error.message,
            )
            raise
        except Exception:
            await self.sync_run_terminal(
                task_run_id,
                status="failed",
                error_code="dispatch_failed",
                error_message="定时任务派发失败，请检查配置。",
            )
            raise

        async with self.store.pool.connection() as conn:
            row = await fetch_one(
                conn,
                """
                UPDATE scheduled_task_runs
                SET session_id=%s, run_id=%s
                WHERE id=%s
                RETURNING *
                """,
                (str(session["id"]), str(run["id"]), task_run_id),
            )
        assert row is not None
        return task_run_view(row)

    async def mark_run_running(self, task_run_id: str) -> None:
        async with self.store.pool.connection() as conn, conn.transaction():
            row = await fetch_one(
                conn,
                """
                UPDATE scheduled_task_runs
                SET status='running'
                WHERE id=%s AND status='queued'
                RETURNING task_id
                """,
                (task_run_id,),
            )
            if row is not None:
                await conn.execute(
                    "UPDATE scheduled_tasks SET last_run_status='running', updated_at=now() WHERE id=%s",
                    (row["task_id"],),
                )

    async def sync_run_terminal(
        self,
        task_run_id: str,
        *,
        status: Literal["succeeded", "failed", "cancelled", "interrupted"],
        error_code: str | None = None,
        error_message: str | None = None,
        output_text: str = "",
    ) -> None:
        preview = summarize_output(output_text) if output_text else ""
        async with self.store.pool.connection() as conn, conn.transaction():
            run_row = await fetch_one(
                conn,
                """
                UPDATE scheduled_task_runs
                SET status=%s,
                    error_code=%s,
                    error_message=COALESCE(%s, error_message),
                    output_preview=CASE WHEN %s <> '' THEN %s ELSE output_preview END,
                    finished_at=COALESCE(finished_at, now())
                WHERE id=%s AND status IN ('queued', 'running')
                RETURNING task_id, trigger_kind
                """,
                (status, error_code, error_message, preview, preview, task_run_id),
            )
            if run_row is None:
                return
            task_id = str(run_row["task_id"])
            task_row = await fetch_one(
                conn,
                "SELECT status, consecutive_failures FROM scheduled_tasks WHERE id=%s FOR UPDATE",
                (task_id,),
            )
            if task_row is None:
                return

            if status == "succeeded":
                await conn.execute(
                    """
                    UPDATE scheduled_tasks
                    SET last_run_status='succeeded',
                        last_error_code=NULL,
                        consecutive_failures=0,
                        auto_paused_reason=NULL,
                        has_unread=true,
                        updated_at=now()
                    WHERE id=%s
                    """,
                    (task_id,),
                )
            elif status == "failed":
                failures = int(task_row.get("consecutive_failures") or 0) + 1
                should_pause = (
                    failures >= MAX_CONSECUTIVE_FAILURES and str(task_row["status"]) == "active"
                )
                if should_pause:
                    await conn.execute(
                        """
                        UPDATE scheduled_tasks
                        SET status='paused',
                            next_run_at=NULL,
                            last_run_status='failed',
                            last_error_code=%s,
                            consecutive_failures=%s,
                            auto_paused_reason=%s,
                            has_unread=true,
                            updated_at=now()
                        WHERE id=%s
                        """,
                        (error_code, failures, AUTO_PAUSED_MESSAGE, task_id),
                    )
                else:
                    await conn.execute(
                        """
                        UPDATE scheduled_tasks
                        SET last_run_status='failed',
                            last_error_code=%s,
                            consecutive_failures=%s,
                            has_unread=true,
                            updated_at=now()
                        WHERE id=%s
                        """,
                        (error_code, failures, task_id),
                    )
            else:
                await conn.execute(
                    """
                    UPDATE scheduled_tasks
                    SET last_run_status=%s,
                        last_error_code=%s,
                        updated_at=now()
                    WHERE id=%s
                    """,
                    (status, error_code, task_id),
                )

    async def reconcile_interrupted_runs(self) -> None:
        """Sync any active scheduled_task_runs whose underlying chat_runs are already terminal."""
        async with self.store.pool.connection() as conn:
            stale_rows = await fetch_all(
                conn,
                """
                SELECT tr.id, r.status AS run_status, r.error_code, r.output
                FROM scheduled_task_runs tr
                LEFT JOIN chat_runs r ON r.id = tr.run_id
                WHERE tr.status IN ('queued', 'running')
                  AND (
                    (tr.run_id IS NULL AND tr.created_at < now() - interval '30 seconds')
                    OR (tr.run_id IS NOT NULL AND r.id IS NULL)
                    OR r.status IN ('succeeded', 'failed', 'cancelled', 'interrupted')
                  )
                """,
            )
        for row in stale_rows:
            raw_status = row.get("run_status")
            if raw_status in {"succeeded", "failed", "cancelled", "interrupted"}:
                terminal = cast(
                    Literal["succeeded", "failed", "cancelled", "interrupted"], raw_status
                )
            else:
                terminal = "interrupted"
            await self.sync_run_terminal(
                str(row["id"]),
                status=terminal,
                error_code=str(row["error_code"]) if row.get("error_code") else "worker_restarted",
                output_text=str(row.get("output") or ""),
            )
