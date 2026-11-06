"""Shared DB boundary for local control-plane resources."""

from typing import Annotated, Any, LiteralString

from fastapi import Depends
from psycopg import AsyncConnection

from eap_api.session_routes import get_store
from eap_api.store import ChatStore

ControlDB = Annotated[ChatStore, Depends(get_store)]
Conn = AsyncConnection[dict[str, Any]]


async def fetch_one(
    conn: Conn, query: LiteralString, params: tuple[Any, ...] = ()
) -> dict[str, Any] | None:
    return await (await conn.execute(query, params)).fetchone()


async def fetch_all(
    conn: Conn, query: LiteralString, params: tuple[Any, ...] = ()
) -> list[dict[str, Any]]:
    return await (await conn.execute(query, params)).fetchall()
