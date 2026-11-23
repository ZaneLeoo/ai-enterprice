"""Fixed development identity; client-controlled identity headers are not accepted."""

from typing import Annotated, Any

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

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
    project_id: str | None = Field(default=None, min_length=1, max_length=80)


class SessionPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, min_length=1, max_length=100)
    pinned: bool | None = None
    project_id: str | None = Field(default=None, min_length=1, max_length=80)

    @field_validator("title")
    @classmethod
    def clean_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("会话标题不能为空")
        return trimmed


@router.post("", status_code=201, response_model=SessionView)
async def create_session(
    payload: SessionInput, store: StoreDep, principal: PrincipalDep
) -> dict[str, Any]:
    async with store.pool.connection() as conn:
        agent = await resolve_agent_for_principal(conn, payload.agent_id, principal)
        await select_agent_model(conn, agent)
    return await store.create_session(
        principal.identity,
        payload.title,
        payload.agent_id,
        project_id=payload.project_id,
    )


@router.get("", response_model=list[SessionView])
async def list_sessions(
    store: StoreDep,
    principal: PrincipalDep,
    limit: Annotated[int | None, Query(ge=1, le=200)] = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    q: Annotated[str | None, Query(max_length=100)] = None,
) -> list[dict[str, Any]]:
    effective_limit = 200 if limit is None else limit
    if limit is None and offset == 0 and not (q and q.strip()):
        sessions = await store.list_sessions(principal.identity)
    else:
        sessions = await store.list_sessions(
            principal.identity, limit=effective_limit, offset=offset, q=q
        )
    visible: list[dict[str, Any]] = []
    agent_access_cache: dict[str, bool] = {}
    for session in sessions:
        agent_id = session.get("agent_id")
        if isinstance(agent_id, str) and agent_id in agent_access_cache:
            if agent_access_cache[agent_id]:
                visible.append(session)
            continue
        try:
            await ensure_session_access(store, principal, session["id"], session=session)
        except StoreError:
            if isinstance(agent_id, str):
                agent_access_cache[agent_id] = False
            continue
        if isinstance(agent_id, str):
            agent_access_cache[agent_id] = True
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
async def update_session(
    session_id: str, payload: SessionPatch, store: StoreDep, principal: PrincipalDep
) -> dict[str, Any]:
    await ensure_session_access(store, principal, session_id)
    fields = payload.model_fields_set
    return await store.update_session(
        session_id,
        principal.identity,
        title=payload.title if "title" in fields else None,
        pinned=payload.pinned if "pinned" in fields else None,
        project_id=payload.project_id if "project_id" in fields else None,
        update_project="project_id" in fields,
    )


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
