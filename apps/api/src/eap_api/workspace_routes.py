"""Desktop-only local workspace lease and long-poll task endpoints."""

from uuid import UUID

from fastapi import APIRouter, Request, Response
from redis.exceptions import RedisError

from eap_api.admin_auth import check_origin
from eap_api.control_errors import ControlError
from eap_api.control_tools import VersionRef, active_tool
from eap_api.identity import Principal
from eap_api.identity_auth import PrincipalDep
from eap_api.run_manager import RunManager
from eap_api.run_routes import ManagerDep
from eap_api.session_routes import ensure_session_access
from eap_api.workspace import (
    WORKSPACE_TOOL_ID,
    WorkspaceAccess,
    WorkspaceClaimInput,
    WorkspaceProjectRulesInput,
    WorkspaceRegistration,
    WorkspaceRequest,
    WorkspaceResult,
)

router = APIRouter(prefix="/api/v1/desktop-workspaces", tags=["desktop-workspaces"])


async def task_is_current(
    manager: RunManager, principal: Principal, workspace_id: str, task: WorkspaceRequest
) -> bool:
    run = await manager.runs.get(task.run_id, principal.identity)
    await ensure_session_access(manager.store, principal, run["session_id"])
    snapshot = run["snapshot"]
    if run["status"] != "running" or snapshot.get("workspace_id") != workspace_id:
        return False
    ref = next(
        (ref for ref in snapshot.get("tool_refs", []) if ref["id"] == WORKSPACE_TOOL_ID), None
    )
    if ref is None:
        return False
    async with manager.store.pool.connection() as conn:
        await active_tool(conn, VersionRef.model_validate(ref))
    return True


@router.post("", status_code=204)
async def register_workspace(
    payload: WorkspaceRegistration, request: Request, manager: ManagerDep, principal: PrincipalDep
) -> Response:
    check_origin(request)
    await ensure_session_access(manager.store, principal, str(payload.session_id))
    try:
        await manager.workspace.register(
            principal.identity,
            str(payload.workspace_id),
            str(payload.session_id),
            payload.secret,
            project_rules=payload.project_rules,
            project_rules_filename=payload.project_rules_filename,
        )
    except RedisError:
        raise ControlError(503, "workspace_unavailable", "工作区服务不可用。") from None
    return Response(status_code=204)


@router.post("/{workspace_id}/rules", status_code=204)
async def update_workspace_rules(
    workspace_id: UUID,
    payload: WorkspaceProjectRulesInput,
    request: Request,
    manager: ManagerDep,
    principal: PrincipalDep,
) -> Response:
    check_origin(request)
    try:
        await manager.workspace.update_project_rules(
            principal.identity,
            str(workspace_id),
            payload.secret,
            project_rules=payload.project_rules,
            project_rules_filename=payload.project_rules_filename,
        )
    except RedisError:
        raise ControlError(503, "workspace_unavailable", "工作区服务不可用。") from None
    return Response(status_code=204)


@router.post("/{workspace_id}/release", status_code=204)
async def release_workspace(
    workspace_id: UUID,
    payload: WorkspaceAccess,
    request: Request,
    manager: ManagerDep,
    principal: PrincipalDep,
) -> Response:
    check_origin(request)
    try:
        await manager.workspace.release(principal.identity, str(workspace_id), payload.secret)
    except RedisError:
        raise ControlError(503, "workspace_unavailable", "工作区服务不可用。") from None
    return Response(status_code=204)


@router.post("/{workspace_id}/claim", response_model=WorkspaceRequest | None)
async def claim_workspace(
    workspace_id: UUID,
    payload: WorkspaceClaimInput,
    request: Request,
    manager: ManagerDep,
    principal: PrincipalDep,
) -> WorkspaceRequest | None:
    check_origin(request)
    try:
        task = await manager.workspace.claim(
            principal.identity,
            str(workspace_id),
            payload.secret,
            wait_seconds=payload.wait_seconds,
        )
    except RedisError:
        raise ControlError(503, "workspace_unavailable", "工作区服务不可用。") from None
    if task is None:
        return None
    if not await task_is_current(manager, principal, str(workspace_id), task):
        return None
    return task


@router.post("/{workspace_id}/tasks/{task_id}/validate", status_code=204)
async def validate_workspace_task(
    workspace_id: UUID,
    task_id: UUID,
    payload: WorkspaceAccess,
    request: Request,
    manager: ManagerDep,
    principal: PrincipalDep,
) -> Response:
    check_origin(request)
    try:
        task = await manager.workspace.heartbeat(
            principal.identity, str(workspace_id), str(task_id), payload.secret
        )
    except RedisError:
        raise ControlError(503, "workspace_unavailable", "工作区服务不可用。") from None
    if not await task_is_current(manager, principal, str(workspace_id), task):
        raise ControlError(409, "workspace_task_stopped", "该文件任务已取消或结束。")
    return Response(status_code=204)


@router.post("/{workspace_id}/tasks/{task_id}", status_code=204)
async def complete_workspace(
    workspace_id: UUID,
    task_id: UUID,
    payload: WorkspaceResult,
    request: Request,
    manager: ManagerDep,
    principal: PrincipalDep,
) -> Response:
    check_origin(request)
    try:
        task = await manager.workspace.claimed_task(
            principal.identity, str(workspace_id), str(task_id), payload.secret
        )
        if not await task_is_current(manager, principal, str(workspace_id), task):
            raise ControlError(409, "workspace_task_stopped", "该文件任务已取消或结束。")
        await manager.workspace.complete(
            principal.identity, str(workspace_id), str(task_id), payload
        )
    except RedisError:
        raise ControlError(503, "workspace_unavailable", "工作区服务不可用。") from None
    return Response(status_code=204)
