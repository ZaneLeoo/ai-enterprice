"""User-scoped scheduled task CRUD, manual run trigger, and run history routes."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from starlette.responses import Response

from eap_api.control_errors import ControlError
from eap_api.identity_auth import PrincipalDep
from eap_api.schedule_service import (
    ScheduledTaskCreateInput,
    ScheduledTaskListView,
    ScheduledTaskRunView,
    ScheduledTaskUpdateInput,
    ScheduledTaskView,
    ScheduleService,
)

router = APIRouter(prefix="/api/v1/scheduled-tasks", tags=["scheduled-tasks"])


def get_schedules(request: Request) -> ScheduleService:
    service = getattr(request.app.state, "schedules", None)
    if not isinstance(service, ScheduleService):
        raise ControlError(503, "schedules_unavailable", "定时任务服务尚未就绪。")
    return service


ScheduleDep = Annotated[ScheduleService, Depends(get_schedules)]


@router.get("", response_model=ScheduledTaskListView)
async def list_scheduled_tasks(
    schedules: ScheduleDep, principal: PrincipalDep
) -> ScheduledTaskListView:
    return await schedules.list(principal.identity)


@router.post("", status_code=201, response_model=ScheduledTaskView)
async def create_scheduled_task(
    payload: ScheduledTaskCreateInput, schedules: ScheduleDep, principal: PrincipalDep
) -> ScheduledTaskView:
    return await schedules.create(principal, payload)


@router.get("/{task_id}", response_model=ScheduledTaskView)
async def get_scheduled_task(
    task_id: str, schedules: ScheduleDep, principal: PrincipalDep
) -> ScheduledTaskView:
    return await schedules.get(task_id, principal.identity)


@router.patch("/{task_id}", response_model=ScheduledTaskView)
async def update_scheduled_task(
    task_id: str,
    payload: ScheduledTaskUpdateInput,
    schedules: ScheduleDep,
    principal: PrincipalDep,
) -> ScheduledTaskView:
    return await schedules.update(task_id, principal, payload)


@router.delete("/{task_id}", status_code=204)
async def delete_scheduled_task(
    task_id: str, schedules: ScheduleDep, principal: PrincipalDep
) -> Response:
    await schedules.delete(task_id, principal.identity)
    return Response(status_code=204)


@router.post("/{task_id}/run", status_code=202, response_model=ScheduledTaskRunView)
async def trigger_scheduled_task(
    task_id: str, schedules: ScheduleDep, principal: PrincipalDep
) -> ScheduledTaskRunView:
    return await schedules.trigger_manual(task_id, principal)


@router.get("/{task_id}/runs", response_model=list[ScheduledTaskRunView])
async def list_scheduled_task_runs(
    task_id: str,
    schedules: ScheduleDep,
    principal: PrincipalDep,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> list[ScheduledTaskRunView]:
    return await schedules.list_runs(task_id, principal.identity, limit=limit)


@router.post("/{task_id}/read", response_model=ScheduledTaskView)
async def mark_scheduled_task_read(
    task_id: str, schedules: ScheduleDep, principal: PrincipalDep
) -> ScheduledTaskView:
    return await schedules.mark_read(task_id, principal.identity)
