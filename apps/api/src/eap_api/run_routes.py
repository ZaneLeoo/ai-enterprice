"""SSE is a durable read cursor. It never creates or retries a Run."""

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, ConfigDict, Field, field_validator
from starlette.responses import StreamingResponse

from eap_api.run_manager import RunManager, require_manager
from eap_api.run_store import TERMINAL
from eap_api.session_routes import IdentityDep
from eap_api.store import StoreError

router = APIRouter(prefix="/api/v1", tags=["runs"])


def get_manager(request: Request) -> RunManager:
    return require_manager(getattr(request.app.state, "run_manager", None))


ManagerDep = Annotated[RunManager, Depends(get_manager)]


class RunInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str = Field(min_length=1, max_length=16000)
    retry_of: str | None = None

    @field_validator("message")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("消息不能为空")
        return value


@router.post("/sessions/{session_id}/runs", status_code=202)
async def create_run(
    session_id: str,
    payload: RunInput,
    manager: ManagerDep,
    identity: IdentityDep,
    idempotency_key: Annotated[
        str, Header(min_length=8, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    ],
) -> dict[str, Any]:
    return await manager.submit(
        session_id, identity, payload.message, idempotency_key, payload.retry_of
    )


@router.get("/sessions/{session_id}/runs")
async def list_runs(
    session_id: str, manager: ManagerDep, identity: IdentityDep
) -> list[dict[str, Any]]:
    return await manager.runs.list_runs(session_id, identity)


@router.get("/runs/{run_id}")
async def get_run(run_id: str, manager: ManagerDep, identity: IdentityDep) -> dict[str, Any]:
    return await manager.runs.get(run_id, identity)


@router.get("/sessions/{session_id}/transcript-events")
async def transcript_events(
    session_id: str, manager: ManagerDep, identity: IdentityDep
) -> list[dict[str, Any]]:
    return await manager.runs.transcript_events(session_id, identity)


@router.post("/runs/{run_id}/cancel")
async def cancel_run(run_id: str, manager: ManagerDep, identity: IdentityDep) -> dict[str, Any]:
    return await manager.cancel(run_id, identity)


@router.get("/runs/{run_id}/events")
async def events(
    run_id: str,
    request: Request,
    manager: ManagerDep,
    identity: IdentityDep,
    after: Annotated[int, Query(ge=0)] = 0,
    last_event_id: Annotated[str | None, Header()] = None,
) -> StreamingResponse:
    run = await manager.runs.get(run_id, identity)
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
            for event in batch:
                current = event["seq"]
                payload = json.dumps(jsonable_encoder(event), ensure_ascii=False)
                yield f"id: {current}\nevent: run_event\ndata: {payload}\n\n"
            state = await manager.runs.get(run_id, identity)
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
