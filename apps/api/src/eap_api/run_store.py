"""Run transitions and idempotency are serialized by PostgreSQL row locks."""

import hashlib
import json
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import uuid4

from langchain.agents.middleware.todo import Todo
from psycopg import AsyncConnection
from psycopg.types.json import Jsonb

from eap_api.artifact_contract import FORMATS, job_receipt
from eap_api.audit import audit_run_event
from eap_api.generative_ui import has_component, presentation_result
from eap_api.interaction_contract import INTERACTION_NAMES, TodoListInput, interaction_result
from eap_api.knowledge_contract import KNOWLEDGE_TOOL_NAME, source_cards
from eap_api.redaction import redact
from eap_api.store import ChatStore, Identity, StoreError
from eap_api.usage import record_model_usage, settle_reservation
from eap_api.web_contract import WEB_TOOL_NAMES, validated_web_previews, web_source_cards

TERMINAL = frozenset({"succeeded", "failed", "cancelled", "interrupted"})
SnapshotFactory = Callable[
    [AsyncConnection[dict[str, Any]], dict[str, Any]], Awaitable[dict[str, Any]]
]


async def record(
    conn: AsyncConnection[dict[str, Any]], run_id: str, kind: str, data: dict[str, Any]
) -> None:
    cursor = await conn.execute(
        "UPDATE chat_runs SET seq=seq+1 WHERE id=%s RETURNING seq", (run_id,)
    )
    row = await cursor.fetchone()
    assert row is not None
    await conn.execute(
        "INSERT INTO chat_run_events(run_id,seq,kind,data) VALUES(%s,%s,%s,%s)",
        (run_id, row["seq"], kind, Jsonb(data)),
    )
    await audit_run_event(conn, run_id, row["seq"], kind, data)


async def cancel_pending(
    conn: AsyncConnection[dict[str, Any]], run_id: str, resolution: str
) -> None:
    cur = await conn.execute(
        "UPDATE tool_confirmations SET status=%s,decided_at=now() WHERE run_id=%s "
        "AND (status='pending' OR (status='approved' AND consumed_at IS NULL)) RETURNING *",
        (resolution, run_id),
    )
    for item in await cur.fetchall():
        info = {
            "confirmation_id": item["id"],
            "tool_call_id": item["tool_call_id"],
            "resolution": resolution,
        }
        await record(conn, run_id, f"confirmation.{resolution}", info)
        if not await tool_finished(conn, run_id, item["tool_call_id"]):
            await record(
                conn,
                run_id,
                "tool.cancelled",
                {
                    "tool_call_id": item["tool_call_id"],
                    "name": item["name"],
                    "display_name": item["display_name"],
                    "category": "tool",
                    "duration_ms": 0,
                },
            )


async def tool_finished(conn: AsyncConnection[dict[str, Any]], run_id: str, call_id: str) -> bool:
    row = await conn.execute(
        "SELECT 1 FROM chat_run_events WHERE run_id=%s AND data->>'tool_call_id'=%s "
        "AND kind IN ('tool.completed','tool.failed','tool.cancelled') LIMIT 1",
        (run_id, call_id),
    )
    return await row.fetchone() is not None


def public_run(row: dict[str, Any]) -> dict[str, Any]:
    """Hide internal dispatch ownership from the public Run contract."""
    return {key: value for key, value in row.items() if key not in {"worker_id", "lease_until"}}


async def cancel_questions(
    conn: AsyncConnection[dict[str, Any]], run_id: str, resolution: str
) -> None:
    cursor = await conn.execute(
        "UPDATE user_questions SET status=%s,decided_at=COALESCE(decided_at,now()) "
        "WHERE run_id=%s AND (status='pending' OR (status='answered' AND consumed_at IS NULL)) RETURNING id,tool_call_id",
        (resolution, run_id),
    )
    for item in await cursor.fetchall():
        await record(
            conn,
            run_id,
            "question.cancelled",
            {
                "question_id": item["id"],
                "run_id": run_id,
                "tool_call_id": item["tool_call_id"],
                "reason": resolution,
            },
        )


def tool_event_data(kind: str, data: dict[str, Any]) -> dict[str, Any]:
    """Keep bounded receipts, preserving only validated rendering payloads."""
    cleaned_data = {**data}
    result = cleaned_data.pop("result", None)
    sources = cleaned_data.pop("sources", None)
    artifact_job = cleaned_data.pop("artifact_job", None)
    raw_web_previews = cleaned_data.pop("web_previews", None)
    if kind == "tool.completed" and data.get("name") in INTERACTION_NAMES:
        try:
            cleaned_data["result"] = interaction_result(str(data["name"]), result)
        except ValueError:
            pass
    if kind == "tool.completed" and data.get("name") in FORMATS:
        receipt = job_receipt(artifact_job)
        if receipt:
            cleaned_data["artifact_job"] = receipt
    if kind == "tool.completed" and data.get("name") == KNOWLEDGE_TOOL_NAME:
        cards = source_cards(sources)
        if cards:
            cleaned_data["sources"] = cards
    elif kind == "tool.completed" and data.get("name") in WEB_TOOL_NAMES:
        cards = web_source_cards(sources)
        if cards:
            cleaned_data["sources"] = cards
            urls = {card["url"] for card in cards}
            previews = [
                item for item in validated_web_previews(raw_web_previews) if item["url"] in urls
            ]
            if previews:
                cleaned_data["web_previews"] = previews
    for field in ("args", "summary"):
        if field in cleaned_data:
            cleaned = redact(cleaned_data[field])
            cleaned_data[field] = (
                json.dumps(cleaned, ensure_ascii=False)
                if field == "summary" and not isinstance(cleaned, str)
                else cleaned
            )
    if (
        kind == "tool.completed"
        and data.get("name") == "present"
        and has_component(data.get("ui_components"))
    ):
        try:
            cleaned_data["result"] = presentation_result(result)
        except ValueError:
            pass  # Never forward invalid or untrusted rendering data.
    return cleaned_data


class RunStore:
    def __init__(self, store: ChatStore) -> None:
        self.store = store

    async def create(
        self,
        session_id: str,
        identity: Identity,
        message: str,
        key: str,
        retry_of: str | None,
        snapshot: dict[str, Any] | SnapshotFactory,
    ) -> tuple[dict[str, Any], bool]:
        fingerprint = hashlib.sha256(
            json.dumps([message, retry_of], ensure_ascii=False).encode()
        ).hexdigest()
        async with self.store.pool.connection() as conn, conn.transaction():
            cur = await conn.execute(
                "SELECT * FROM chat_sessions WHERE id=%s AND tenant_id=%s AND user_id=%s FOR UPDATE",
                (session_id, identity.tenant_id, identity.user_id),
            )
            session = await cur.fetchone()
            if session is None:
                raise StoreError("session_not_found", 404)
            cur = await conn.execute(
                "SELECT * FROM chat_runs WHERE session_id=%s AND idempotency_key=%s",
                (session_id, key),
            )
            existing = await cur.fetchone()
            if existing:
                if existing["fingerprint"] != fingerprint:
                    raise StoreError("idempotency_conflict")
                return existing, False
            cur = await conn.execute(
                "SELECT id FROM chat_runs WHERE session_id=%s AND status IN ('queued','running','waiting_confirmation','waiting_input','cancelling')",
                (session_id,),
            )
            if await cur.fetchone():
                raise StoreError("session_busy")
            user_message_id = str(uuid4())
            if retry_of:
                cur = await conn.execute(
                    "SELECT * FROM chat_runs WHERE id=%s AND session_id=%s", (retry_of, session_id)
                )
                previous = await cur.fetchone()
                if (
                    not previous
                    or previous["status"] not in {"failed", "cancelled", "interrupted"}
                    or previous["input"] != message
                ):
                    raise StoreError("retry_not_allowed")
                cur = await conn.execute(
                    "SELECT 1 FROM tool_confirmations WHERE run_id=%s AND consumed_at IS NOT NULL LIMIT 1",
                    (retry_of,),
                )
                if await cur.fetchone():
                    raise StoreError("write_result_requires_review")
                user_message_id = previous["user_message_id"]
            # Resolve only a NEW Run, under the session lock. Replays must keep
            # working even after an administrator changes or disables resources.
            resolved = await snapshot(conn, session) if callable(snapshot) else snapshot
            run_id = str(uuid4())
            if not retry_of:
                await conn.execute(
                    "INSERT INTO chat_messages(id,session_id,run_id,role,content) VALUES(%s,%s,%s,'user',%s)",
                    (user_message_id, session_id, run_id, message),
                )
            cur = await conn.execute(
                """INSERT INTO chat_runs(id,session_id,idempotency_key,fingerprint,input,user_message_id,retry_of,runtime_thread_id,status,snapshot,trace_id)
                VALUES(%s,%s,%s,%s,%s,%s,%s,%s,'queued',%s,%s) RETURNING *""",
                (
                    run_id,
                    session_id,
                    key,
                    fingerprint,
                    message,
                    user_message_id,
                    retry_of,
                    f"{session['thread_id']}:{run_id}",
                    Jsonb(resolved),
                    uuid4().hex,
                ),
            )
            run = await cur.fetchone()
            assert run is not None
            if resolved.get("credit_reservation_key"):
                await conn.execute(
                    "UPDATE usage_credit_reservations SET run_id=%s WHERE tenant_id=%s AND user_id=%s AND idempotency_key=%s",
                    (
                        run_id,
                        identity.tenant_id,
                        identity.user_id,
                        resolved["credit_reservation_key"],
                    ),
                )
            await record(conn, run_id, "run.queued", {"status": "queued"})
            await conn.execute(
                "UPDATE chat_sessions SET updated_at=now(),title=CASE WHEN title='新对话' THEN %s ELSE title END WHERE id=%s",
                (message[:40], session_id),
            )
            return run, True

    async def get(self, run_id: str, identity: Identity) -> dict[str, Any]:
        async with self.store.pool.connection() as conn:
            cur = await conn.execute(
                "SELECT r.* FROM chat_runs r JOIN chat_sessions s ON s.id=r.session_id WHERE r.id=%s AND s.tenant_id=%s AND s.user_id=%s",
                (run_id, identity.tenant_id, identity.user_id),
            )
            row = await cur.fetchone()
            if row is None:
                raise StoreError("run_not_found", 404)
            return public_run(row)

    async def list_runs(self, session_id: str, identity: Identity) -> list[dict[str, Any]]:
        await self.store.session(session_id, identity)
        async with self.store.pool.connection() as conn:
            cur = await conn.execute(
                "SELECT * FROM chat_runs WHERE session_id=%s ORDER BY created_at", (session_id,)
            )
            return [public_run(row) for row in await cur.fetchall()]

    async def start(self, run_id: str, *, resume: bool = False) -> bool:
        async with self.store.pool.connection() as conn, conn.transaction():
            cur = await conn.execute(
                "UPDATE chat_runs SET status='running' WHERE id=%s AND status=ANY(%s) "
                "AND NOT EXISTS(SELECT 1 FROM tool_confirmations WHERE run_id=%s AND status='pending') "
                "AND NOT EXISTS(SELECT 1 FROM user_questions WHERE run_id=%s AND status='pending') RETURNING id",
                (
                    run_id,
                    ["waiting_confirmation", "waiting_input"] if resume else ["queued"],
                    run_id,
                    run_id,
                ),
            )
            if not await cur.fetchone():
                return False
            await record(
                conn, run_id, "run.resumed" if resume else "run.started", {"status": "running"}
            )
            return True

    async def queue_resume(self, run_id: str) -> bool:
        """Put an answered or approved Run back into the durable dispatch queue."""
        async with self.store.pool.connection() as conn, conn.transaction():
            cur = await conn.execute(
                "UPDATE chat_runs SET status='queued',worker_id=NULL,lease_until=NULL "
                "WHERE id=%s AND status IN ('waiting_confirmation','waiting_input') RETURNING id",
                (run_id,),
            )
            if not await cur.fetchone():
                return False
            await record(conn, run_id, "run.queued", {"status": "queued", "resume": True})
            return True

    async def claim_next(self, worker_id: str, *, lease_seconds: int = 60) -> dict[str, Any] | None:
        """Atomically claim one queued Run and record its execution start."""
        async with self.store.pool.connection() as conn, conn.transaction():
            cur = await conn.execute(
                """
                WITH candidate AS (
                    SELECT r.id,
                           EXISTS(
                               SELECT 1 FROM chat_run_events e
                               WHERE e.run_id=r.id
                                 AND e.kind IN ('run.waiting_confirmation','run.waiting_input')
                           ) AS is_resume
                    FROM chat_runs r
                    WHERE r.status='queued'
                    ORDER BY r.created_at,r.id
                    FOR UPDATE SKIP LOCKED
                    LIMIT 1
                )
                UPDATE chat_runs r
                SET status='running',worker_id=%s,
                    lease_until=now()+(%s * interval '1 second')
                FROM candidate
                WHERE r.id=candidate.id
                RETURNING r.*,candidate.is_resume
                """,
                (worker_id, lease_seconds),
            )
            row = await cur.fetchone()
            if row is None:
                return None
            claimed = dict(row)
            is_resume = bool(claimed.pop("is_resume", False))
            await record(
                conn,
                claimed["id"],
                "run.resumed" if is_resume else "run.started",
                {"status": "running", "worker_id": worker_id},
            )
            return claimed

    async def renew_lease(self, run_id: str, worker_id: str, *, lease_seconds: int = 60) -> bool:
        async with self.store.pool.connection() as conn:
            cur = await conn.execute(
                "UPDATE chat_runs SET lease_until=now()+(%s * interval '1 second') "
                "WHERE id=%s AND status='running' AND worker_id=%s RETURNING id",
                (lease_seconds, run_id, worker_id),
            )
            return await cur.fetchone() is not None

    async def status(self, run_id: str) -> str | None:
        async with self.store.pool.connection() as conn:
            cur = await conn.execute("SELECT status FROM chat_runs WHERE id=%s", (run_id,))
            row = await cur.fetchone()
            return row["status"] if row else None

    async def emit(self, run_id: str, kind: str, data: dict[str, Any]) -> None:
        if kind.startswith("tool."):
            data = tool_event_data(kind, data)
        async with self.store.pool.connection() as conn, conn.transaction():
            cur = await conn.execute(
                "SELECT status FROM chat_runs WHERE id=%s FOR UPDATE", (run_id,)
            )
            row = await cur.fetchone()
            if not row or row["status"] in TERMINAL:
                return
            if kind == "tool.started":
                started = await conn.execute(
                    "SELECT 1 FROM chat_run_events WHERE run_id=%s AND kind='tool.started' "
                    "AND data->>'tool_call_id'=%s LIMIT 1",
                    (run_id, str(data.get("tool_call_id", ""))),
                )
                if await started.fetchone():
                    return
            if kind in {"tool.completed", "tool.failed", "tool.cancelled"} and await tool_finished(
                conn, run_id, str(data.get("tool_call_id", ""))
            ):
                return
            if kind == "message.delta":
                await conn.execute(
                    "UPDATE chat_runs SET output=output || %s WHERE id=%s", (data["text"], run_id)
                )
            elif kind == "message.completed":
                await conn.execute(
                    "UPDATE chat_runs SET output=%s WHERE id=%s", (data["text"], run_id)
                )
            elif kind == "model.usage":
                await record_model_usage(conn, run_id, data)
            if kind in {"tool.completed", "tool.failed", "tool.cancelled"}:
                await conn.execute(
                    "UPDATE tool_confirmations SET execution_state=%s WHERE run_id=%s AND tool_call_id=%s AND consumed_at IS NOT NULL",
                    (
                        "succeeded" if kind == "tool.completed" else "unknown",
                        run_id,
                        data.get("tool_call_id"),
                    ),
                )
            await record(conn, run_id, kind, data)

    async def finish(
        self,
        run_id: str,
        status: str,
        error_code: str | None = None,
        final_output: str | None = None,
        *,
        expire_pending: bool = False,
        expire_question: bool = False,
    ) -> None:
        async with self.store.pool.connection() as conn, conn.transaction():
            cur = await conn.execute("SELECT * FROM chat_runs WHERE id=%s FOR UPDATE", (run_id,))
            row = await cur.fetchone()
            if not row or row["status"] in TERMINAL:
                return
            if expire_pending:
                # Recheck under the same Run lock as decisions. A stale worker
                # candidate must not terminate a newly approved/resumed operation.
                pending = await conn.execute(
                    "SELECT 1 FROM tool_confirmations WHERE run_id=%s AND expires_at<=now() "
                    "AND (status='pending' OR (status='approved' AND consumed_at IS NULL)) LIMIT 1",
                    (run_id,),
                )
                if not await pending.fetchone():
                    return
            if expire_question:
                pending = await conn.execute(
                    "SELECT 1 FROM user_questions WHERE run_id=%s AND expires_at<=now() "
                    "AND (status='pending' OR (status IN ('answered','cancelled') AND consumed_at IS NULL)) LIMIT 1",
                    (run_id,),
                )
                if not await pending.fetchone():
                    return
            if row["status"] == "cancelling":
                status = "cancelled"
            await cancel_pending(conn, run_id, "expired" if expire_pending else "cancelled")
            await cancel_questions(conn, run_id, "expired" if expire_question else "cancelled")
            await conn.execute(
                "UPDATE tool_confirmations SET execution_state='unknown' WHERE run_id=%s AND execution_state='started'",
                (run_id,),
            )
            starts = await conn.execute(
                "SELECT DISTINCT ON(data->>'tool_call_id') data FROM chat_run_events "
                "WHERE run_id=%s AND kind='tool.started'",
                (run_id,),
            )
            for start in await starts.fetchall():
                info = start["data"]
                if not await tool_finished(conn, run_id, info["tool_call_id"]):
                    await record(
                        conn,
                        run_id,
                        "tool.cancelled",
                        {
                            key: value
                            for key, value in {**info, "duration_ms": 0}.items()
                            if key != "args"
                        },
                    )
            output = (
                final_output
                if status == "succeeded" and final_output is not None
                else row["output"]
            )
            await conn.execute(
                "UPDATE chat_runs SET status=%s,error_code=%s,output=%s,finished_at=now(),"
                "worker_id=NULL,lease_until=NULL WHERE id=%s",
                (status, error_code, output, run_id),
            )
            if output:
                await conn.execute(
                    "INSERT INTO chat_messages(id,session_id,run_id,role,content,status) VALUES(%s,%s,%s,'assistant',%s,%s)",
                    (
                        str(uuid4()),
                        row["session_id"],
                        run_id,
                        output,
                        "complete" if status == "succeeded" else "partial",
                    ),
                )
            await record(conn, run_id, "run.finished", {"status": status, "error_code": error_code})
            from eap_api.quotas import release_run_budgets

            await release_run_budgets(conn, run_id)
            await settle_reservation(conn, run_id)
            await conn.execute(
                "UPDATE chat_sessions SET updated_at=now() WHERE id=%s", (row["session_id"],)
            )

    async def request_cancel(self, run_id: str, identity: Identity) -> None:
        await self.get(run_id, identity)
        async with self.store.pool.connection() as conn, conn.transaction():
            cur = await conn.execute(
                "UPDATE chat_runs SET status='cancelling' WHERE id=%s AND status IN ('queued','running','waiting_confirmation','waiting_input') RETURNING id",
                (run_id,),
            )
            if await cur.fetchone():
                await cancel_pending(conn, run_id, "cancelled")
                await cancel_questions(conn, run_id, "cancelled")
                await record(conn, run_id, "run.cancelling", {"status": "cancelling"})

    async def events(self, run_id: str, after: int) -> list[dict[str, Any]]:
        async with self.store.pool.connection() as conn:
            cur = await conn.execute(
                "SELECT * FROM chat_run_events WHERE run_id=%s AND seq>%s ORDER BY seq LIMIT 200",
                (run_id, after),
            )
            return await cur.fetchall()

    async def transcript_events(self, session_id: str, identity: Identity) -> list[dict[str, Any]]:
        await self.store.session(session_id, identity)
        async with self.store.pool.connection() as conn:
            cur = await conn.execute(
                """SELECT e.* FROM chat_run_events e JOIN chat_runs r ON r.id=e.run_id
                WHERE r.session_id=%s AND (e.kind LIKE 'tool.%%'
                OR e.kind LIKE 'confirmation.%%'
                OR e.kind LIKE 'question.%%'
                OR e.kind IN ('message.delta','message.segment.completed','message.completed'))
                ORDER BY r.created_at,e.seq""",
                (session_id,),
            )
            return await cur.fetchall()

    async def recover(self) -> None:
        async with self.store.pool.connection() as conn:
            cur = await conn.execute(
                "SELECT id FROM chat_runs WHERE status IN ('queued','running','waiting_confirmation','waiting_input','cancelling')"
            )
            rows = await cur.fetchall()
        for row in rows:
            await self.finish(row["id"], "interrupted", "service_restarted")

    async def recover_worker(self) -> None:
        """Finish work interrupted by a Worker restart and leave queued work available."""
        async with self.store.pool.connection() as conn:
            cur = await conn.execute(
                "SELECT id FROM chat_runs WHERE status IN ('running','cancelling')"
            )
            rows = await cur.fetchall()
        for row in rows:
            await self.finish(row["id"], "interrupted", "worker_restarted")

    async def todos(
        self, session_id: str, identity: Identity, *, exclude_run_id: str | None = None
    ) -> list[Todo]:
        """Read the latest planning checkpoint, including committed sibling-tool writes."""
        await self.store.session(session_id, identity)
        async with self.store.pool.connection() as conn:
            cursor = await conn.execute(
                "SELECT runtime_thread_id FROM chat_runs WHERE session_id=%s "
                "AND id<>%s ORDER BY created_at DESC",
                (session_id, exclude_run_id or ""),
            )
            rows = await cursor.fetchall()
        for row in rows:
            saved = await self.store.checkpointer.aget_tuple(
                {"configurable": {"thread_id": row["runtime_thread_id"]}}
            )
            if saved is None:
                continue
            raw = saved.checkpoint["channel_values"].get("todos")
            for _task, channel, value in saved.pending_writes or []:
                if channel == "todos":
                    raw = value
            if raw is not None:
                payload = TodoListInput.model_validate({"todos": raw})
                return [Todo(content=item.content, status=item.status) for item in payload.todos]
        return []

    async def history(self, session_id: str) -> list[dict[str, str]]:
        async with self.store.pool.connection() as conn:
            cur = await conn.execute(
                "SELECT input,output FROM chat_runs WHERE session_id=%s AND status='succeeded' ORDER BY created_at DESC LIMIT 12",
                (session_id,),
            )
            rows = await cur.fetchall()
        messages: list[dict[str, str]] = []
        budget = 24000
        for row in rows:
            size = len(row["input"]) + len(row["output"])
            if size > budget:
                break
            messages[0:0] = [
                {"role": "user", "content": row["input"]},
                {"role": "assistant", "content": row["output"]},
            ]
            budget -= size
        return messages
