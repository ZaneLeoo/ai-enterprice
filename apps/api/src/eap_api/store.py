"""Canonical product data and SDK checkpoints are separate PostgreSQL stores."""

from dataclasses import dataclass
from typing import Any
from uuid import uuid4

from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from psycopg import AsyncConnection
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool


@dataclass(frozen=True)
class Identity:
    tenant_id: str = "demo-enterprise"
    user_id: str = "demo-user"


class StoreError(Exception):
    def __init__(self, code: str, status: int = 409) -> None:
        self.code = code
        self.status = status
        super().__init__(code)


class ChatStore:
    def __init__(self, database_url: str) -> None:
        self.pool: AsyncConnectionPool[AsyncConnection[dict[str, Any]]] = AsyncConnectionPool(
            database_url.replace("postgresql+psycopg://", "postgresql://", 1),
            kwargs={"autocommit": True, "row_factory": dict_row, "prepare_threshold": 0},
            min_size=1,
            max_size=8,
            open=False,
            timeout=10,
        )
        self.checkpointer = AsyncPostgresSaver(self.pool)

    async def open(self) -> None:
        await self.pool.open(wait=True)
        await self.checkpointer.setup()

    async def close(self) -> None:
        await self.pool.close()

    async def create_session(
        self, identity: Identity, title: str = "新对话", agent_id: str | None = None
    ) -> dict[str, Any]:
        async with self.pool.connection() as conn:
            cursor = await conn.execute(
                "INSERT INTO chat_sessions(id,tenant_id,user_id,thread_id,title,agent_id) VALUES(%s,%s,%s,%s,%s,%s) RETURNING *",
                (str(uuid4()), identity.tenant_id, identity.user_id, str(uuid4()), title, agent_id),
            )
            row = await cursor.fetchone()
            assert row is not None
            return row

    async def list_sessions(self, identity: Identity) -> list[dict[str, Any]]:
        async with self.pool.connection() as conn:
            cursor = await conn.execute(
                "SELECT * FROM chat_sessions WHERE tenant_id=%s AND user_id=%s ORDER BY updated_at DESC LIMIT 200",
                (identity.tenant_id, identity.user_id),
            )
            return await cursor.fetchall()

    async def session(self, session_id: str, identity: Identity) -> dict[str, Any]:
        async with self.pool.connection() as conn:
            cursor = await conn.execute(
                "SELECT * FROM chat_sessions WHERE id=%s AND tenant_id=%s AND user_id=%s",
                (session_id, identity.tenant_id, identity.user_id),
            )
            row = await cursor.fetchone()
            if row is None:
                raise StoreError("session_not_found", 404)
            return row

    async def messages(self, session_id: str, identity: Identity) -> list[dict[str, Any]]:
        await self.session(session_id, identity)
        async with self.pool.connection() as conn:
            cursor = await conn.execute(
                "SELECT * FROM chat_messages WHERE session_id=%s ORDER BY created_at,id",
                (session_id,),
            )
            return await cursor.fetchall()
