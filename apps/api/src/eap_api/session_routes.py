"""Fixed development identity; client-controlled identity headers are not accepted."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field

from eap_api.store import ChatStore, Identity, StoreError

router = APIRouter(prefix="/api/v1/sessions", tags=["sessions"])


def get_identity() -> Identity:
    return Identity()


def get_store(request: Request) -> ChatStore:
    store: ChatStore | None = getattr(request.app.state, "chat_store", None)
    if store is None:
        raise StoreError("chat_not_ready", 503)
    return store


StoreDep = Annotated[ChatStore, Depends(get_store)]
IdentityDep = Annotated[Identity, Depends(get_identity)]


class SessionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(default="新对话", min_length=1, max_length=100)
    agent_id: str | None = Field(default=None, min_length=1, max_length=80)


class SessionTitle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=100)


@router.post("", status_code=201)
async def create_session(
    payload: SessionInput, store: StoreDep, identity: IdentityDep
) -> dict[str, Any]:
    if payload.agent_id is not None:
        from eap_api.agent_catalog import resolve_agent

        async with store.pool.connection() as conn:
            await resolve_agent(conn, payload.agent_id)
    return await store.create_session(identity, payload.title, payload.agent_id)


@router.get("")
async def list_sessions(store: StoreDep, identity: IdentityDep) -> list[dict[str, Any]]:
    return await store.list_sessions(identity)


@router.get("/{session_id}")
async def session_detail(session_id: str, store: StoreDep, identity: IdentityDep) -> dict[str, Any]:
    session = await store.session(session_id, identity)
    return {**session, "messages": await store.messages(session_id, identity)}


@router.patch("/{session_id}")
async def rename_session(
    session_id: str, payload: SessionTitle, store: StoreDep, identity: IdentityDep
) -> dict[str, Any]:
    return await store.rename_session(session_id, identity, payload.title)


@router.post("/{session_id}/archive")
async def archive_session(
    session_id: str, store: StoreDep, identity: IdentityDep
) -> dict[str, Any]:
    return await store.archive_session(session_id, identity)


@router.post("/{session_id}/unarchive")
async def unarchive_session(
    session_id: str, store: StoreDep, identity: IdentityDep
) -> dict[str, Any]:
    return await store.unarchive_session(session_id, identity)


@router.delete("/{session_id}", status_code=204)
async def delete_session(session_id: str, store: StoreDep, identity: IdentityDep) -> None:
    await store.delete_session(session_id, identity)
