"""Fixed development identity; client-controlled identity headers are not accepted."""

from typing import Any

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field

from eap_api.agent_catalog import resolve_agent_for_principal, select_agent_model
from eap_api.chat_contract import ContextSummaryView, SessionDetail, SessionView
from eap_api.control_errors import ControlError
from eap_api.feedback_service import MessageFeedbackView
from eap_api.identity import Principal
from eap_api.identity_auth import PrincipalDep
from eap_api.store import ChatStore, StoreError
from eap_api.store_dependencies import StoreDep, get_store

__all__ = ["get_store", "router"]

router = APIRouter(prefix="/api/v1/sessions", tags=["sessions"])


class SessionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(default="新对话", min_length=1, max_length=100)
    agent_id: str = Field(min_length=1, max_length=80)


class SessionTitle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=100)


@router.post("", status_code=201, response_model=SessionView)
async def create_session(
    payload: SessionInput, store: StoreDep, principal: PrincipalDep
) -> dict[str, Any]:
    async with store.pool.connection() as conn:
        agent = await resolve_agent_for_principal(conn, payload.agent_id, principal)
        await select_agent_model(conn, agent)
    return await store.create_session(principal.identity, payload.title, payload.agent_id)


@router.get("", response_model=list[SessionView])
async def list_sessions(store: StoreDep, principal: PrincipalDep) -> list[dict[str, Any]]:
    sessions = await store.list_sessions(principal.identity)
    visible: list[dict[str, Any]] = []
    for session in sessions:
        try:
            await ensure_session_access(store, principal, session["id"], session=session)
        except StoreError:
            continue
        visible.append(session)
    return visible


async def ensure_session_access(
    store: ChatStore,
    principal: Principal,
    session_id: str,
    *,
    session: dict[str, Any] | None = None,
) -> dict[str, Any]:
    current = session or await store.session(session_id, principal.identity)
    if current.get("agent_id") is None:
        return current
    try:
        async with store.pool.connection() as conn:
            await resolve_agent_for_principal(conn, current["agent_id"], principal)
    except ControlError as error:
        raise StoreError("session_not_found", 404) from error
    return current


@router.get("/{session_id}", response_model=SessionDetail)
async def session_detail(
    session_id: str, request: Request, store: StoreDep, principal: PrincipalDep
) -> dict[str, Any]:
    session = await ensure_session_access(store, principal, session_id)
    messages = await store.messages(session_id, principal.identity)
    attachments_service = getattr(request.app.state, "attachments", None)
    if attachments_service is not None and messages:
        by_message = await attachments_service.for_session_messages(session_id, principal.identity)
        messages = [{**msg, "attachments": by_message.get(str(msg["id"]), [])} for msg in messages]
    compaction_service = getattr(request.app.state, "compaction", None)
    context_summary = (
        await compaction_service.get_view(session_id, principal.identity)
        if compaction_service is not None
        else None
    )
    feedback_service = getattr(request.app.state, "feedback", None)
    feedback_map: dict[str, MessageFeedbackView] = (
        await feedback_service.for_session(session_id, principal.identity)
        if feedback_service is not None
        else {}
    )
    return {
        **session,
        "messages": messages,
        "context_summary": context_summary.model_dump() if context_summary is not None else None,
        "feedback_by_run": {rid: item.model_dump() for rid, item in feedback_map.items()},
    }


@router.post("/{session_id}/compact", response_model=ContextSummaryView)
async def compact_session(
    session_id: str, request: Request, store: StoreDep, principal: PrincipalDep
) -> ContextSummaryView:
    await ensure_session_access(store, principal, session_id)
    compaction_service = getattr(request.app.state, "compaction", None)
    if compaction_service is None:
        raise ControlError(503, "compaction_unavailable", "上下文压缩服务暂不可用。")
    return await compaction_service.compact_for_principal(session_id, principal)


@router.patch("/{session_id}", response_model=SessionView)
async def rename_session(
    session_id: str, payload: SessionTitle, store: StoreDep, principal: PrincipalDep
) -> dict[str, Any]:
    await ensure_session_access(store, principal, session_id)
    return await store.rename_session(session_id, principal.identity, payload.title)


@router.post("/{session_id}/archive", response_model=SessionView)
async def archive_session(
    session_id: str, store: StoreDep, principal: PrincipalDep
) -> dict[str, Any]:
    await ensure_session_access(store, principal, session_id)
    return await store.archive_session(session_id, principal.identity)


@router.post("/{session_id}/unarchive", response_model=SessionView)
async def unarchive_session(
    session_id: str, store: StoreDep, principal: PrincipalDep
) -> dict[str, Any]:
    await ensure_session_access(store, principal, session_id)
    return await store.unarchive_session(session_id, principal.identity)


@router.delete("/{session_id}", status_code=204)
async def delete_session(session_id: str, store: StoreDep, principal: PrincipalDep) -> None:
    await ensure_session_access(store, principal, session_id)
    await store.delete_session(session_id, principal.identity)
