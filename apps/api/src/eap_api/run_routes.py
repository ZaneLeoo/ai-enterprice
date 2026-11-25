"""SSE is a durable read cursor. It never creates or retries a Run."""

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from starlette.responses import StreamingResponse

from eap_api.admin_auth import check_origin
from eap_api.chat_contract import (
    ConfirmationDecisionResponse,
    QuestionAnswerResponse,
    RunEvent,
    RunView,
    run_event_adapter,
)
from eap_api.confirmation_contract import ConfirmationDecision
from eap_api.control_errors import ControlError
from eap_api.identity_auth import PrincipalDep, get_principal
from eap_api.interaction_contract import QuestionAnswer
from eap_api.run_manager import RunManager, require_manager
from eap_api.run_store import TERMINAL
from eap_api.session_routes import ensure_session_access
from eap_api.store import StoreError

router = APIRouter(prefix="/api/v1", tags=["runs"])


def get_manager(request: Request) -> RunManager:
    return require_manager(getattr(request.app.state, "run_manager", None))


ManagerDep = Annotated[RunManager, Depends(get_manager)]


class RunInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str = Field(min_length=1, max_length=16000)
    retry_of: str | None = None
    edit_message_id: str | None = Field(default=None, min_length=1, max_length=80)
    regenerate_run_id: str | None = Field(default=None, min_length=1, max_length=80)
    web_search_enabled: bool = Field(default=False, strict=True)
    model_id: str | None = Field(default=None, min_length=1, max_length=80)
    workspace_id: UUID | None = None
    attachment_ids: list[UUID] = Field(default_factory=list[UUID], max_length=6)

    @field_validator("message")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("消息不能为空")
        return value

    @model_validator(mode="after")
    def single_replay_mode(self) -> "RunInput":
        modes = [bool(self.retry_of), bool(self.edit_message_id), bool(self.regenerate_run_id)]
        if sum(modes) > 1:
            raise ValueError("retry_of、edit_message_id 与 regenerate_run_id 不能同时指定")
        return self


@router.post("/questions/{question_id}/answer", response_model=QuestionAnswerResponse)
async def question_answer(
    question_id: UUID,
    payload: QuestionAnswer,
    request: Request,
    manager: ManagerDep,
    principal: PrincipalDep,
    idempotency_key: Annotated[
        str, Header(min_length=8, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    ],
) -> dict[str, Any]:
    check_origin(request)
    from eap_api.control_db import fetch_one

    async with manager.store.pool.connection() as conn:
        row = await fetch_one(
            conn,
            "SELECT run_id FROM user_questions WHERE id=%s AND tenant_id=%s AND user_id=%s",
            (str(question_id), principal.identity.tenant_id, principal.identity.user_id),
        )
    if row is None:
        raise StoreError("question_not_found", 404)
    run = await manager.runs.get(row["run_id"], principal.identity)
    await ensure_session_access(manager.store, principal, run["session_id"])
    return await manager.answer(principal.identity, str(question_id), payload, idempotency_key)


@router.post("/confirmations/{confirmation_id}/decide", response_model=ConfirmationDecisionResponse)
async def confirmation_decide(
    confirmation_id: UUID,
    payload: ConfirmationDecision,
    request: Request,
    manager: ManagerDep,
    principal: PrincipalDep,
    idempotency_key: Annotated[
        str, Header(min_length=8, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    ],
) -> dict[str, Any]:
    check_origin(request)
    from eap_api.control_db import fetch_one

    async with manager.store.pool.connection() as conn:
        row = await fetch_one(
            conn,
            "SELECT run_id FROM action_confirmations WHERE id=%s AND tenant_id=%s AND user_id=%s",
            (str(confirmation_id), principal.identity.tenant_id, principal.identity.user_id),
        )
    if row is None:
        raise StoreError("confirmation_not_found", 404)
    run = await manager.runs.get(row["run_id"], principal.identity)
    await ensure_session_access(manager.store, principal, run["session_id"])
    return await manager.decide(principal.identity, str(confirmation_id), payload, idempotency_key)


@router.post("/sessions/{session_id}/runs", status_code=202, response_model=RunView)
async def create_run(
    session_id: str,
    payload: RunInput,
    manager: ManagerDep,
    principal: PrincipalDep,
    idempotency_key: Annotated[
        str, Header(min_length=8, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    ],
) -> dict[str, Any]:
    await ensure_session_access(manager.store, principal, session_id)
    return await manager.submit(
        session_id,
        principal,
        payload.message,
        idempotency_key,
        payload.retry_of,
        web_search_enabled=payload.web_search_enabled,
        model_id=payload.model_id,
        workspace_id=str(payload.workspace_id) if payload.workspace_id is not None else None,
        attachment_ids=[str(item) for item in payload.attachment_ids],
        edit_message_id=payload.edit_message_id,
        regenerate_run_id=payload.regenerate_run_id,
    )


@router.get("/sessions/{session_id}/runs", response_model=list[RunView])
async def list_runs(
    session_id: str, manager: ManagerDep, principal: PrincipalDep
) -> list[dict[str, Any]]:
    await ensure_session_access(manager.store, principal, session_id)
    return await manager.runs.list_runs(session_id, principal.identity)


@router.get("/runs/{run_id}", response_model=RunView)
async def get_run(run_id: str, manager: ManagerDep, principal: PrincipalDep) -> dict[str, Any]:
    run = await manager.runs.get(run_id, principal.identity)
    await ensure_session_access(manager.store, principal, run["session_id"])
    return run


@router.get(
    "/sessions/{session_id}/transcript-events",
    response_model=list[RunEvent],
    response_model_exclude_unset=True,
)
async def transcript_events(
    session_id: str, manager: ManagerDep, principal: PrincipalDep
) -> list[dict[str, Any]]:
    await ensure_session_access(manager.store, principal, session_id)
    return await manager.runs.transcript_events(session_id, principal.identity)


@router.post("/runs/{run_id}/cancel", response_model=RunView)
async def cancel_run(run_id: str, manager: ManagerDep, principal: PrincipalDep) -> dict[str, Any]:
    run = await manager.runs.get(run_id, principal.identity)
    await ensure_session_access(manager.store, principal, run["session_id"])
    return await manager.cancel(run_id, principal.identity)


@router.get(
    "/runs/{run_id}/events",
    response_class=StreamingResponse,
    openapi_extra={
        "x-eap-event-name": "run_event",
        "x-eap-event-schema": {"$ref": "#/components/schemas/RunEvent"},
    },
    responses={
        200: {
            "description": "SSE run_event frames. id is the durable seq. data is a RunEvent JSON envelope.",
            "content": {"text/event-stream": {"schema": {"type": "string"}}},
        }
    },
)
async def events(
    run_id: str,
    request: Request,
    manager: ManagerDep,
    principal: PrincipalDep,
    after: Annotated[int, Query(ge=0)] = 0,
    last_event_id: Annotated[str | None, Header()] = None,
) -> StreamingResponse:
    run = await manager.runs.get(run_id, principal.identity)
    await ensure_session_access(manager.store, principal, run["session_id"])
    try:
        cursor = max(after, int(last_event_id or "0"))
    except ValueError:
        raise StoreError("invalid_event_cursor", 400) from None
    if cursor < 0 or cursor > run["seq"]:
        raise StoreError("invalid_event_cursor", 400)

    async def stream_events() -> AsyncIterator[str]:
        current = cursor
        idle = 0
        while not await request.is_disconnected():
            batch = await manager.runs.events(run_id, current)
            if batch:
                try:
                    # An already-open stream must not outlive account/resource
                    # revocation and leak subsequent content under stale grants.
                    refreshed = await get_principal(request)
                    await ensure_session_access(manager.store, refreshed, run["session_id"])
                except (ControlError, StoreError):
                    return
            for event in batch:
                current = event["seq"]
                checked = run_event_adapter.validate_python(event)
                payload = json.dumps(
                    jsonable_encoder(checked.model_dump(exclude_unset=True)), ensure_ascii=False
                )
                yield f"id: {current}\nevent: run_event\ndata: {payload}\n\n"
            state = await manager.runs.get(run_id, principal.identity)
            if state["status"] in TERMINAL and current >= state["seq"]:
                return
            idle += 1
            if idle % 40 == 0:
                yield ": heartbeat\n\n"
            await asyncio.sleep(0.25)

    return StreamingResponse(
        stream_events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
