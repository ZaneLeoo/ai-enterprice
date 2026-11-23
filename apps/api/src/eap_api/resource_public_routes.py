"""Authenticated, read-only resource catalogs filtered by the current Principal."""

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from eap_api.agent_catalog import current_agent_resources
from eap_api.control_db import fetch_all
from eap_api.control_errors import ControlError
from eap_api.control_skills import skill_version
from eap_api.control_tools import VersionRef, active_tool
from eap_api.identity_auth import PrincipalDep
from eap_api.store import ChatStore
from eap_api.store_dependencies import get_store


class PublicTool(BaseModel):
    id: str
    name: str
    display_name: str
    source: str
    icon: str | None = None
    current_version: int
    updated_at: datetime


class PublicSkill(BaseModel):
    id: str
    name: str
    description: str
    current_version: int
    updated_at: datetime


tool_router = APIRouter(prefix="/api/v1/tools", tags=["tools"])
skill_router = APIRouter(prefix="/api/v1/skills", tags=["skills"])


@tool_router.get("")
async def list_public_tools(
    store: Annotated[ChatStore, Depends(get_store)], principal: PrincipalDep
) -> list[PublicTool]:
    async with store.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT * FROM control_tools WHERE enabled AND current_version IS NOT NULL "
            "AND current_version=observed_version ORDER BY source,display_name,id",
        )
        reachable = await current_agent_resources(conn, principal, "tool")
        visible: list[PublicTool] = []
        for row in rows:
            if row["id"] not in reachable:
                continue
            try:
                await active_tool(conn, VersionRef(id=row["id"], version=row["current_version"]))
            except ControlError:
                continue
            visible.append(PublicTool.model_validate(row))
        return visible


@skill_router.get("")
async def list_public_skills(
    store: Annotated[ChatStore, Depends(get_store)], principal: PrincipalDep
) -> list[PublicSkill]:
    async with store.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT s.id,s.name,v.description,s.current_version,s.updated_at "
            "FROM control_skills s JOIN control_skill_versions v "
            "ON v.skill_id=s.id AND v.version=s.current_version "
            "WHERE s.enabled ORDER BY s.name,s.id",
        )
        reachable = await current_agent_resources(conn, principal, "skill")
        visible: list[PublicSkill] = []
        for row in rows:
            if row["id"] not in reachable:
                continue
            skill = await skill_version(conn, row["id"], row["current_version"])
            try:
                for ref in skill.tools:
                    await active_tool(conn, ref)
            except ControlError:
                continue
            visible.append(PublicSkill.model_validate(row))
        return visible


__all__ = ["skill_router", "tool_router"]
