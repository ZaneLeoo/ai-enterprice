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
        self,
        identity: Identity,
        title: str = "新对话",
        agent_id: str | None = None,
        *,
        project_id: str | None = None,
        scheduled_task_id: str | None = None,
        promoted_to_history: bool = True,
    ) -> dict[str, Any]:
        async with self.pool.connection() as conn, conn.transaction():
            if project_id is not None:
                pcur = await conn.execute(
                    "SELECT id FROM chat_projects WHERE id=%s AND tenant_id=%s AND user_id=%s",
                    (project_id, identity.tenant_id, identity.user_id),
                )
                if await pcur.fetchone() is None:
                    raise StoreError("project_not_found", 404)
            if scheduled_task_id is None and promoted_to_history:
                cursor = await conn.execute(
                    "INSERT INTO chat_sessions(id,tenant_id,user_id,thread_id,title,agent_id,project_id) "
                    "VALUES(%s,%s,%s,%s,%s,%s,%s) RETURNING *",
                    (
                        str(uuid4()),
                        identity.tenant_id,
                        identity.user_id,
                        str(uuid4()),
                        title,
                        agent_id,
                        project_id,
                    ),
                )
            else:
                cursor = await conn.execute(
                    "INSERT INTO chat_sessions("
                    "id,tenant_id,user_id,thread_id,title,agent_id,project_id,"
                    "scheduled_task_id,promoted_to_history) "
                    "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *",
                    (
                        str(uuid4()),
                        identity.tenant_id,
                        identity.user_id,
                        str(uuid4()),
                        title,
                        agent_id,
                        project_id,
                        scheduled_task_id,
                        promoted_to_history,
                    ),
                )
            row = await cursor.fetchone()
            assert row is not None
            if project_id is not None:
                await conn.execute(
                    "UPDATE chat_projects SET updated_at=now() WHERE id=%s",
                    (project_id,),
                )
            return row

    async def promote_session(self, session_id: str, identity: Identity) -> None:
        async with self.pool.connection() as conn:
            await conn.execute(
                "UPDATE chat_sessions SET promoted_to_history=true "
                "WHERE id=%s AND tenant_id=%s AND user_id=%s AND NOT promoted_to_history",
                (session_id, identity.tenant_id, identity.user_id),
            )

    async def list_sessions(
        self,
        identity: Identity,
        *,
        limit: int = 200,
        offset: int = 0,
        q: str | None = None,
    ) -> list[dict[str, Any]]:
        safe_limit = max(1, min(200, limit))
        safe_offset = max(0, offset)
        clean_q = (q or "").strip()
        async with self.pool.connection() as conn:
            if clean_q:
                escaped = clean_q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
                pattern = f"%{escaped}%"
                cursor = await conn.execute(
                    "SELECT *, CASE WHEN archived_at IS NULL THEN 'regular' ELSE 'archived' END AS status "
                    "FROM chat_sessions WHERE tenant_id=%s AND user_id=%s AND promoted_to_history AND title ILIKE %s ESCAPE '\\' "
                    "ORDER BY (pinned_at IS NULL), pinned_at DESC NULLS LAST, updated_at DESC, id DESC "
                    "LIMIT %s OFFSET %s",
                    (identity.tenant_id, identity.user_id, pattern, safe_limit, safe_offset),
                )
            else:
                cursor = await conn.execute(
                    "SELECT *, CASE WHEN archived_at IS NULL THEN 'regular' ELSE 'archived' END AS status "
                    "FROM chat_sessions WHERE tenant_id=%s AND user_id=%s AND promoted_to_history "
                    "ORDER BY (pinned_at IS NULL), pinned_at DESC NULLS LAST, updated_at DESC, id DESC "
                    "LIMIT %s OFFSET %s",
                    (identity.tenant_id, identity.user_id, safe_limit, safe_offset),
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
                "SELECT * FROM chat_messages "
                "WHERE session_id=%s AND superseded_at IS NULL "
                "ORDER BY created_at,id",
                (session_id,),
            )
            return await cursor.fetchall()

    async def rename_session(
        self, session_id: str, identity: Identity, title: str
    ) -> dict[str, Any]:
        return await self.update_session(session_id, identity, title=title)

    async def update_session(
        self,
        session_id: str,
        identity: Identity,
        *,
        title: str | None = None,
        pinned: bool | None = None,
        project_id: str | None = None,
        update_project: bool = False,
    ) -> dict[str, Any]:
        async with self.pool.connection() as conn, conn.transaction():
            current = await self._session_for_update(conn, session_id, identity)
            if update_project and project_id is not None:
                pcur = await conn.execute(
                    "SELECT id FROM chat_projects WHERE id=%s AND tenant_id=%s AND user_id=%s",
                    (project_id, identity.tenant_id, identity.user_id),
                )
                if await pcur.fetchone() is None:
                    raise StoreError("project_not_found", 404)
            next_title = title.strip() if title is not None else str(current["title"])
            next_project = project_id if update_project else current.get("project_id")
            if pinned is True:
                pin_expr = "COALESCE(pinned_at, now())"
            elif pinned is False:
                pin_expr = "NULL"
            else:
                pin_expr = "pinned_at"
            touch_updated = "now()" if title is not None else "updated_at"
            promote_expr = (
                "true"
                if (
                    pinned is True
                    or title is not None
                    or (update_project and next_project is not None)
                )
                else "promoted_to_history"
            )
            cursor = await conn.execute(
                f"UPDATE chat_sessions SET title=%s, project_id=%s, pinned_at={pin_expr}, "
                f"promoted_to_history={promote_expr}, updated_at={touch_updated} "
                "WHERE id=%s AND tenant_id=%s AND user_id=%s RETURNING *",
                (next_title, next_project, session_id, identity.tenant_id, identity.user_id),
            )
            row = await cursor.fetchone()
            assert row is not None
            if update_project and next_project is not None:
                await conn.execute(
                    "UPDATE chat_projects SET updated_at=now() WHERE id=%s",
                    (next_project,),
                )
            return row

    async def archive_session(self, session_id: str, identity: Identity) -> dict[str, Any]:
        async with self.pool.connection() as conn, conn.transaction():
            await self._session_for_update(conn, session_id, identity)
            await self._ensure_no_active_run(conn, session_id)
            cursor = await conn.execute(
                "UPDATE chat_sessions SET archived_at=now(), pinned_at=NULL, updated_at=now() "
                "WHERE id=%s RETURNING *",
                (session_id,),
            )
            updated = await cursor.fetchone()
            assert updated is not None
            return updated

    async def unarchive_session(self, session_id: str, identity: Identity) -> dict[str, Any]:
        async with self.pool.connection() as conn:
            cursor = await conn.execute(
                "UPDATE chat_sessions SET archived_at=NULL,updated_at=now() "
                "WHERE id=%s AND tenant_id=%s AND user_id=%s RETURNING *",
                (session_id, identity.tenant_id, identity.user_id),
            )
            row = await cursor.fetchone()
            if row is None:
                raise StoreError("session_not_found", 404)
            return row

    async def delete_session(self, session_id: str, identity: Identity) -> None:
        async with self.pool.connection() as conn, conn.transaction():
            await self._session_for_update(conn, session_id, identity)
            await self._ensure_no_active_run(conn, session_id)
            cursor = await conn.execute(
                "SELECT id,runtime_thread_id FROM chat_runs WHERE session_id=%s",
                (session_id,),
            )
            runs = await cursor.fetchall()
            run_ids = [row["id"] for row in runs]
            thread_ids = [row["runtime_thread_id"] for row in runs]
            if run_ids:
                await conn.execute("DELETE FROM chat_run_events WHERE run_id=ANY(%s)", (run_ids,))
                await conn.execute(
                    "DELETE FROM checkpoint_writes WHERE thread_id=ANY(%s)", (thread_ids,)
                )
                await conn.execute(
                    "DELETE FROM checkpoint_blobs WHERE thread_id=ANY(%s)", (thread_ids,)
                )
                await conn.execute("DELETE FROM checkpoints WHERE thread_id=ANY(%s)", (thread_ids,))
            await conn.execute("DELETE FROM chat_runs WHERE session_id=%s", (session_id,))
            await conn.execute("DELETE FROM chat_messages WHERE session_id=%s", (session_id,))
            await conn.execute("DELETE FROM chat_sessions WHERE id=%s", (session_id,))

    async def _session_for_update(
        self, conn: AsyncConnection[dict[str, Any]], session_id: str, identity: Identity
    ) -> dict[str, Any]:
        cursor = await conn.execute(
            "SELECT * FROM chat_sessions WHERE id=%s AND tenant_id=%s AND user_id=%s FOR UPDATE",
            (session_id, identity.tenant_id, identity.user_id),
        )
        row = await cursor.fetchone()
        if row is None:
            raise StoreError("session_not_found", 404)
        return row

    async def _ensure_no_active_run(
        self, conn: AsyncConnection[dict[str, Any]], session_id: str
    ) -> None:
        cursor = await conn.execute(
            "SELECT 1 FROM chat_runs WHERE session_id=%s "
            "AND status IN ('queued','running','waiting_input','cancelling') LIMIT 1",
            (session_id,),
        )
        if await cursor.fetchone() is not None:
            raise StoreError("session_busy", 409)
        cursor = await conn.execute(
            "SELECT 1 FROM artifact_jobs WHERE session_id=%s AND (status IN ('queued','generating','executing','validating','cancelling') OR cleanup_pending) LIMIT 1",
            (session_id,),
        )
        if await cursor.fetchone() is not None:
            raise StoreError("session_busy", 409)
