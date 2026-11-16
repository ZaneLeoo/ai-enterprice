"""Chat-facing Agent catalog; prompts and credentials never leave the server."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends

from eap_api.agent_catalog import public_agents
from eap_api.chat_contract import PublicAgentView
from eap_api.identity_auth import PrincipalDep
from eap_api.store import ChatStore
from eap_api.store_dependencies import get_store

router = APIRouter(prefix="/api/v1/agents", tags=["agents"])


@router.get("", response_model=list[PublicAgentView])
async def list_public_agents(
    store: Annotated[ChatStore, Depends(get_store)],
    principal: PrincipalDep,
) -> list[dict[str, Any]]:
    async with store.pool.connection() as conn:
        return await public_agents(conn, principal)
