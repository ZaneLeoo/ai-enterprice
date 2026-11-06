"""Chat-facing Agent catalog; prompts and credentials never leave the server."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends

from eap_api.agent_catalog import public_agents
from eap_api.session_routes import get_store
from eap_api.store import ChatStore

router = APIRouter(prefix="/api/v1/agents", tags=["agents"])


@router.get("")
async def list_public_agents(
    store: Annotated[ChatStore, Depends(get_store)],
) -> list[dict[str, Any]]:
    async with store.pool.connection() as conn:
        return await public_agents(conn)
