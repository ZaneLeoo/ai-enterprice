"""MCP connections, staged discovery, impact review and explicit approval."""

from datetime import datetime
from typing import Any, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends
from psycopg import sql
from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.config import Settings
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import Label, SettingsDep
from eap_api.control_tools import ToolVersion, ToolView, append_tool_version, tool_row, tool_version
from eap_api.knowledge_contract import (
    KNOWLEDGE_MCP_ID,
    KNOWLEDGE_MCP_URL,
    KNOWLEDGE_TOOL_ID,
    KNOWLEDGE_TOOL_NAME,
)
from eap_api.mcp_catalog import (
    MOCK_ID,
    MOCK_TOOL,
    MOCK_TOOL_ID,
    MOCK_URL,
    McpCatalog,
    approved_url,
    connection,
    discover_catalog,
)
from eap_api.pagination import CatalogQueryDep, PageView, catalog_list
from eap_api.secret_vault import seal
from eap_api.store import ChatStore

router = APIRouter(
    prefix=f"{ADMIN_PATH}/mcp-servers", dependencies=[Depends(require_admin)], tags=["admin-mcp"]
)


class ServerWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: Label
    url: str = Field(min_length=1, max_length=512)
    enabled: bool = True
    token: SecretStr | None = Field(default=None, max_length=4096)
    clear_token: bool = False


class ServerView(BaseModel):
    id: str
    display_name: str
    url: str
    enabled: bool
    has_token: bool
    connection_version: int
    last_sync_at: datetime | None
    updated_at: datetime


class DiscoveryResult(BaseModel):
    server_name: str
    protocol_version: str
    tool_count: int


class BindingImpact(BaseModel):
    kind: Literal["agent-draft", "agent", "skill"]
    id: str
    name: str
    version: int | None
    bound_version: int
    current: bool


class ToolChange(BaseModel):
    tool: ToolView
    approved: ToolVersion | None
    observed: ToolVersion | None
    bindings: list[BindingImpact]


async def server_row(conn: Conn, server_id: str, *, lock: bool = False) -> dict[str, Any]:
    query = (
        "SELECT * FROM control_mcp_servers WHERE id=%s FOR UPDATE"
        if lock
        else "SELECT * FROM control_mcp_servers WHERE id=%s"
    )
    row = await fetch_one(conn, query, (server_id,))
    if row is None:
        raise ControlError(404, "mcp_server_not_found", "MCP Server 不存在。")
    return row


def public_server(row: dict[str, Any]) -> ServerView:
    return ServerView.model_validate({**row, "has_token": row["encrypted_token"] is not None})


def token_value(payload: ServerWrite, settings: Settings) -> bytes | None:
    if payload.token is None:
        return None
    value = payload.token.get_secret_value()
    if payload.clear_token or not value or any(not 33 <= ord(ch) <= 126 for ch in value):
        raise ControlError(422, "invalid_mcp_token", "Bearer Token 无效。")
    return seal(settings, payload.token)


def duplicate() -> ControlError:
    return ControlError(409, "mcp_server_exists", "MCP 名称或地址已注册。")


@router.get("")
async def list_servers(
    db: ControlDB, query: CatalogQueryDep
) -> list[ServerView] | PageView[ServerView]:
    async with db.pool.connection() as conn:
        return await catalog_list(
            conn,
            ServerView,
            query,
            select=sql.SQL(
                "SELECT *,encrypted_token IS NOT NULL AS has_token FROM control_mcp_servers WHERE "
                "(%s::text IS NULL OR concat_ws(' ',display_name,id,url) ILIKE '%%'||%s::text||'%%') "
                "AND (%s::boolean IS NULL OR enabled=%s::boolean)"
            ),
            params=(query.keyword, query.keyword, query.enabled, query.enabled),
            order=sql.SQL(" ORDER BY display_name,id"),
        )


@router.get("/{server_id}")
async def get_server(server_id: str, db: ControlDB) -> ServerView:
    async with db.pool.connection() as conn:
        return public_server(await server_row(conn, server_id))


@router.post("", status_code=201)
async def register_server(payload: ServerWrite, db: ControlDB, settings: SettingsDep) -> ServerView:
    url = approved_url(payload.url, settings)
    if url in {MOCK_URL, KNOWLEDGE_MCP_URL}:
        raise duplicate()
    try:
        async with db.pool.connection() as conn:
            row = await fetch_one(
                conn,
                "INSERT INTO control_mcp_servers(id,display_name,url,enabled,encrypted_token) "
                "VALUES(%s,%s,%s,%s,%s) RETURNING *",
                (
                    str(uuid4()),
                    payload.display_name,
                    url,
                    payload.enabled,
                    token_value(payload, settings),
                ),
            )
    except UniqueViolation:
        raise duplicate() from None
    assert row is not None
    return public_server(row)


@router.put("/{server_id}")
async def update_server(
    server_id: str, payload: ServerWrite, db: ControlDB, settings: SettingsDep
) -> ServerView:
    url = approved_url(payload.url, settings)
    try:
        async with db.pool.connection() as conn, conn.transaction():
            old = await server_row(conn, server_id, lock=True)
            changed = url != old["url"] or payload.token is not None or payload.clear_token
            if server_id == MOCK_ID and changed:
                raise ControlError(
                    409, "mock_mcp_locked", "内置 Mock MCP 的地址和凭据由部署配置固定。"
                )
            if (
                url != old["url"]
                and old["encrypted_token"]
                and payload.token is None
                and not payload.clear_token
            ):
                raise ControlError(
                    422, "mcp_token_required", "地址变更时请提供新凭据，或明确清除旧凭据。"
                )
            encrypted = token_value(payload, settings) if changed else old["encrypted_token"]
            row = await fetch_one(
                conn,
                "UPDATE control_mcp_servers SET display_name=%s,url=%s,enabled=%s,encrypted_token=%s,"
                "connection_version=connection_version+%s,updated_at=now() WHERE id=%s RETURNING *",
                (payload.display_name, url, payload.enabled, encrypted, int(changed), server_id),
            )
            if changed:
                await conn.execute(
                    "UPDATE control_tools SET observed_version=NULL,updated_at=now() WHERE server_id=%s",
                    (server_id,),
                )
    except UniqueViolation:
        raise duplicate() from None
    assert row is not None
    return public_server(row)


def discovery_result(catalog: McpCatalog) -> DiscoveryResult:
    return DiscoveryResult(
        server_name=catalog.server_name,
        protocol_version=catalog.protocol_version,
        tool_count=len(catalog.tools),
    )


async def discover_server(
    db: ChatStore, server_id: str, settings: Settings
) -> tuple[dict[str, Any], McpCatalog]:
    async with db.pool.connection() as conn:
        row = await server_row(conn, server_id)
    return row, await discover_catalog(connection(row, settings))


@router.post("/{server_id}/test")
async def test_server(server_id: str, db: ControlDB, settings: SettingsDep) -> DiscoveryResult:
    _, catalog = await discover_server(db, server_id, settings)
    return discovery_result(catalog)


async def store_discovery(
    db: ChatStore,
    row: dict[str, Any],
    catalog: McpCatalog,
    *,
    bootstrap: bool = False,
) -> None:
    server_id: str = row["id"]
    async with db.pool.connection() as conn, conn.transaction():
        current = await server_row(conn, server_id, lock=True)
        if (current["connection_version"], current["sync_revision"]) != (
            row["connection_version"],
            row["sync_revision"],
        ):
            raise ControlError(409, "mcp_sync_stale", "连接或同步状态已变化，请重新发现。")
        prior = await fetch_all(
            conn,
            "SELECT * FROM control_tools WHERE server_id=%s ORDER BY id FOR UPDATE",
            (server_id,),
        )
        by_name = {tool["name"]: tool for tool in prior}
        for name, spec in sorted(catalog.tools.items()):
            tool_id = f"mcp:{server_id}:{name}"
            old = by_name.get(name)
            if old is None:
                await conn.execute(
                    "INSERT INTO control_tools(id,source,server_id,name,display_name) VALUES(%s,'mcp',%s,%s,%s)",
                    (tool_id, server_id, name, name),
                )
            latest: int = old["revision_seq"] if old else 0
            version = latest
            if (
                not latest
                or (await tool_version(conn, tool_id, latest)).fingerprint != spec.fingerprint
            ):
                version = latest + 1
                await append_tool_version(conn, tool_id, version, spec)
            if not old or old["observed_version"] != version:
                await conn.execute(
                    "UPDATE control_tools SET observed_version=%s,revision_seq=%s,updated_at=now() WHERE id=%s",
                    (version, version, tool_id),
                )
            if (
                bootstrap
                and tool_id == MOCK_TOOL_ID
                and old is None
                and set(spec.input_schema.get("required", []))
                == {"work_order_id", "tenant_id", "user_id"}
            ):
                await conn.execute(
                    "UPDATE control_tools SET current_version=%s,enabled=true,display_name='查询模拟工单',icon=COALESCE(icon,'ClipboardList') WHERE id=%s",
                    (version, tool_id),
                )
            if (
                bootstrap
                and tool_id == KNOWLEDGE_TOOL_ID
                and old is None
                and set(spec.input_schema.get("properties", {})) == {"query", "context_token"}
                and set(spec.input_schema.get("required", [])) == {"query", "context_token"}
            ):
                await conn.execute(
                    "UPDATE control_tools SET current_version=%s,enabled=true,display_name='知识检索',icon=COALESCE(icon,'BookOpenText') WHERE id=%s",
                    (version, tool_id),
                )
        for tool in prior:
            if tool["name"] not in catalog.tools and tool["observed_version"] is not None:
                await conn.execute(
                    "UPDATE control_tools SET observed_version=NULL,updated_at=now() WHERE id=%s",
                    (tool["id"],),
                )
        await conn.execute(
            "UPDATE control_mcp_servers SET sync_revision=sync_revision+1,last_sync_at=now() WHERE id=%s",
            (server_id,),
        )


@router.post("/{server_id}/sync")
async def sync_server(server_id: str, db: ControlDB, settings: SettingsDep) -> DiscoveryResult:
    row, catalog = await discover_server(db, server_id, settings)
    await store_discovery(db, row, catalog)
    return discovery_result(catalog)


async def seed_mock_server(db: ChatStore, settings: Settings) -> None:
    if settings.mcp_url != MOCK_URL:
        return
    async with db.pool.connection() as conn:
        await conn.execute(
            "INSERT INTO control_mcp_servers(id,display_name,url) VALUES(%s,'Mock MES',%s) ON CONFLICT(id) DO NOTHING",
            (MOCK_ID, MOCK_URL),
        )
        row = await server_row(conn, MOCK_ID)
    if not row["sync_revision"] and row["enabled"]:
        try:
            catalog = await discover_catalog(connection(row, settings))
            if MOCK_TOOL in catalog.tools:
                await store_discovery(db, row, catalog, bootstrap=True)
        except ControlError:
            # Existing chat and admin stay available when the optional demo server is down.
            return


async def seed_knowledge_server(db: ChatStore, settings: Settings) -> None:
    if not settings.knowledge_mcp_enabled:
        return
    async with db.pool.connection() as conn:
        await conn.execute(
            "INSERT INTO control_mcp_servers(id,display_name,url) VALUES(%s,'企业知识检索',%s) "
            "ON CONFLICT(id) DO NOTHING",
            (KNOWLEDGE_MCP_ID, KNOWLEDGE_MCP_URL),
        )
        row = await server_row(conn, KNOWLEDGE_MCP_ID)
    if not row["sync_revision"] and row["enabled"]:
        try:
            catalog = await discover_catalog(connection(row, settings))
            if KNOWLEDGE_TOOL_NAME in catalog.tools:
                await store_discovery(db, row, catalog, bootstrap=True)
        except ControlError:
            return


async def affected_bindings(conn: Conn, tool_id: str) -> list[BindingImpact]:
    needle = Jsonb([{"id": tool_id}])
    rows = await fetch_all(
        conn,
        """
        SELECT 'agent-draft' AS kind,a.id,a.draft->>'name' AS name,NULL::integer AS version,
            (r->>'version')::integer AS bound_version,true AS current
        FROM control_agents a, LATERAL jsonb_array_elements(a.draft->'tools') r
        WHERE a.draft->'tools' @> %s AND r->>'id'=%s
        UNION ALL
        SELECT 'agent',a.id,v.config->>'name',v.version,(r->>'version')::integer,
            COALESCE(a.published_version=v.version,false)
        FROM control_agent_versions v JOIN control_agents a ON a.id=v.agent_id,
            LATERAL jsonb_array_elements(v.config->'tools') r
        WHERE v.config->'tools' @> %s AND r->>'id'=%s
        UNION ALL
        SELECT 'skill',s.id,s.name,v.version,(r->>'version')::integer,s.current_version=v.version
        FROM control_skill_versions v JOIN control_skills s ON s.id=v.skill_id,
            LATERAL jsonb_array_elements(v.tools) r
        WHERE v.tools @> %s AND r->>'id'=%s
        ORDER BY kind,name,version DESC
        """,
        (needle, tool_id, needle, tool_id, needle, tool_id),
    )
    return [BindingImpact.model_validate(row) for row in rows]


@router.get("/{server_id}/changes")
async def pending_changes(server_id: str, db: ControlDB) -> list[ToolChange]:
    async with db.pool.connection() as conn:
        await server_row(conn, server_id)
        rows = await fetch_all(
            conn,
            "SELECT * FROM control_tools WHERE server_id=%s AND current_version IS DISTINCT FROM observed_version ORDER BY name",
            (server_id,),
        )
        return [
            ToolChange(
                tool=ToolView.model_validate(row),
                approved=await tool_version(conn, row["id"], row["current_version"])
                if row["current_version"]
                else None,
                observed=await tool_version(conn, row["id"], row["observed_version"])
                if row["observed_version"]
                else None,
                bindings=await affected_bindings(conn, row["id"]),
            )
            for row in rows
        ]


@router.post("/{server_id}/tools/{tool_id}/confirm/{version}")
async def confirm_version(server_id: str, tool_id: str, version: int, db: ControlDB) -> ToolView:
    async with db.pool.connection() as conn, conn.transaction():
        await server_row(conn, server_id, lock=True)
        await conn.execute("SELECT id FROM control_tools WHERE id=%s FOR UPDATE", (tool_id,))
        tool = await tool_row(conn, tool_id)
        if tool.server_id != server_id or tool.observed_version != version:
            raise ControlError(409, "mcp_confirmation_stale", "仅可确认当前仍被远端发现的版本。")
        await tool_version(conn, tool_id, version)
        await conn.execute(
            "UPDATE control_tools SET current_version=%s,updated_at=now() WHERE id=%s",
            (version, tool_id),
        )
        return await tool_row(conn, tool_id)
