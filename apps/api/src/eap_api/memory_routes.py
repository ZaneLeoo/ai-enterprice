"""User-scoped personal memory CRUD and settings routes (V2-06)."""

from fastapi import APIRouter, Request

from eap_api.control_errors import ControlError
from eap_api.identity_auth import PrincipalDep
from eap_api.memory_service import (
    MemoryService,
    UserMemoryCreateInput,
    UserMemoryListView,
    UserMemorySettingsUpdateInput,
    UserMemorySettingsView,
    UserMemoryUpdateInput,
    UserMemoryView,
)

router = APIRouter(prefix="/api/v1/memories", tags=["memories"])


def _require_memories(request: Request) -> MemoryService:
    service = getattr(request.app.state, "memories", None)
    if service is None:
        raise ControlError(503, "memories_unavailable", "个人记忆服务暂不可用。")
    return service  # type: ignore[no-any-return]


@router.get("", response_model=UserMemoryListView)
async def list_memories(request: Request, principal: PrincipalDep) -> UserMemoryListView:
    return await _require_memories(request).list_memories(principal.identity)


@router.patch("/settings", response_model=UserMemorySettingsView)
async def update_memory_settings(
    payload: UserMemorySettingsUpdateInput, request: Request, principal: PrincipalDep
) -> UserMemorySettingsView:
    return await _require_memories(request).update_settings(principal.identity, payload)


@router.post("", status_code=201, response_model=UserMemoryView)
async def create_memory(
    payload: UserMemoryCreateInput, request: Request, principal: PrincipalDep
) -> UserMemoryView:
    return await _require_memories(request).create_memory(
        principal.identity, payload, source="manual"
    )


@router.patch("/{memory_id}", response_model=UserMemoryView)
async def update_memory(
    memory_id: str,
    payload: UserMemoryUpdateInput,
    request: Request,
    principal: PrincipalDep,
) -> UserMemoryView:
    return await _require_memories(request).update_memory(principal.identity, memory_id, payload)


@router.delete("/{memory_id}", status_code=204)
async def delete_memory(memory_id: str, request: Request, principal: PrincipalDep) -> None:
    await _require_memories(request).delete_memory(principal.identity, memory_id)


@router.delete("", status_code=204)
async def clear_memories(request: Request, principal: PrincipalDep) -> None:
    await _require_memories(request).clear_memories(principal.identity)
