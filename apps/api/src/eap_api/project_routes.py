"""User-scoped chat project folder CRUD routes."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from starlette.responses import Response

from eap_api.control_errors import ControlError
from eap_api.identity_auth import PrincipalDep
from eap_api.project_service import (
    ChatProjectCreateInput,
    ChatProjectUpdateInput,
    ChatProjectView,
    ProjectService,
)

router = APIRouter(prefix="/api/v1/projects", tags=["projects"])


def get_projects(request: Request) -> ProjectService:
    service = getattr(request.app.state, "projects", None)
    if not isinstance(service, ProjectService):
        raise ControlError(503, "projects_unavailable", "项目文件夹服务尚未就绪。")
    return service


ProjectDep = Annotated[ProjectService, Depends(get_projects)]


@router.get("", response_model=list[ChatProjectView])
async def list_projects(projects: ProjectDep, principal: PrincipalDep) -> list[ChatProjectView]:
    return await projects.list(principal.identity)


@router.post("", status_code=201, response_model=ChatProjectView)
async def create_project(
    payload: ChatProjectCreateInput, projects: ProjectDep, principal: PrincipalDep
) -> ChatProjectView:
    return await projects.create(principal.identity, payload)


@router.get("/{project_id}", response_model=ChatProjectView)
async def get_project(
    project_id: str, projects: ProjectDep, principal: PrincipalDep
) -> ChatProjectView:
    return await projects.get(project_id, principal.identity)


@router.patch("/{project_id}", response_model=ChatProjectView)
async def update_project(
    project_id: str,
    payload: ChatProjectUpdateInput,
    projects: ProjectDep,
    principal: PrincipalDep,
) -> ChatProjectView:
    return await projects.update(project_id, principal.identity, payload)


@router.delete("/{project_id}", status_code=204)
async def delete_project(
    project_id: str, projects: ProjectDep, principal: PrincipalDep
) -> Response:
    await projects.delete(project_id, principal.identity)
    return Response(status_code=204)
