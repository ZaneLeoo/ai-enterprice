"""Typed SQL helpers shared by identity, control-plane and runtime policies."""

from typing import Any, LiteralString

from psycopg import AsyncConnection
from psycopg.sql import SQL, Composed

Conn = AsyncConnection[dict[str, Any]]


async def fetch_one(
    conn: Conn, query: LiteralString | SQL | Composed, params: tuple[Any, ...] = ()
) -> dict[str, Any] | None:
    return await (await conn.execute(query, params)).fetchone()


async def fetch_all(
    conn: Conn, query: LiteralString | SQL | Composed, params: tuple[Any, ...] = ()
) -> list[dict[str, Any]]:
    return await (await conn.execute(query, params)).fetchall()
