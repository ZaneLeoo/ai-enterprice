"""Run transitions and idempotency are serialized by PostgreSQL row locks."""

import hashlib
import json
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from langchain.agents.middleware.todo import Todo
from psycopg import AsyncConnection
from psycopg.types.json import Jsonb

from eap_api.artifact_contract import FORMATS, job_receipt
from eap_api.business_data_contract import (
    TOOL_NAME as BUSINESS_DATA_TOOL_NAME,
)
from eap_api.business_data_contract import (
    business_data_result,
    has_business_data_component,
)
from eap_api.business_detail_contract import (
    TOOL_NAME as BUSINESS_DETAIL_TOOL_NAME,
)
from eap_api.business_detail_contract import (
    business_detail_result,
    has_business_detail_component,
)
from eap_api.chat_contract import run_event_adapter
from eap_api.confirmation_contract import (
    TOOL_NAME as CONFIRMATION_TOOL_NAME,
)
from eap_api.confirmation_contract import (
    confirmation_result,
)
from eap_api.generative_ui import has_component, presentation_result
from eap_api.interaction_contract import INTERACTION_NAMES, TodoListInput, interaction_result
from eap_api.knowledge_contract import KNOWLEDGE_TOOL_NAME, source_cards
from eap_api.redaction import redact
from eap_api.store import ChatStore, Identity, StoreError
from eap_api.web_contract import WEB_TOOL_NAMES, validated_web_previews, web_source_cards
from eap_api.workspace import WORKSPACE_TOOL_NAMES, workspace_change_receipt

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
    run_event_adapter.validate_python(
        {
            "run_id": run_id,
            "seq": row["seq"],
            "kind": kind,
            "data": data,
            "created_at": datetime.now(UTC),
        }
    )
    await conn.execute(
        "INSERT INTO chat_run_events(run_id,seq,kind,data) VALUES(%s,%s,%s,%s)",
        (run_id, row["seq"], kind, Jsonb(data)),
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
    confirm_cursor = await conn.execute(
        "UPDATE action_confirmations SET status=%s,decided_at=COALESCE(decided_at,now()) "
        "WHERE run_id=%s AND (status='pending' OR (status='confirmed' AND consumed_at IS NULL)) RETURNING id,tool_call_id",
        (resolution, run_id),
    )
    for item in await confirm_cursor.fetchall():
        await record(
            conn,
            run_id,
            "confirmation.cancelled",
            {
                "confirmation_id": item["id"],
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
    raw_workspace_change = cleaned_data.pop("workspace_change", None)
    if kind == "tool.completed" and data.get("name") in WORKSPACE_TOOL_NAMES:
        change = workspace_change_receipt(raw_workspace_change)
        if change:
            cleaned_data["workspace_change"] = change
    if kind == "tool.completed" and data.get("name") in INTERACTION_NAMES:
        try:
            cleaned_data["result"] = interaction_result(str(data["name"]), result)
        except ValueError:
            pass
    if kind == "tool.completed" and data.get("name") == CONFIRMATION_TOOL_NAME:
        try:
            cleaned_data["result"] = confirmation_result(result)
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
    if (
        kind == "tool.completed"
        and data.get("name") == BUSINESS_DATA_TOOL_NAME
        and has_business_data_component(data.get("ui_components"))
    ):
        try:
            cleaned_data["result"] = business_data_result(result)
        except ValueError:
            pass
    if (
        kind == "tool.completed"
        and data.get("name") == BUSINESS_DETAIL_TOOL_NAME
        and has_business_detail_component(data.get("ui_components"))
    ):
        try:
            cleaned_data["result"] = business_detail_result(result)
        except ValueError:
            pass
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
        *,
        web_search_enabled: bool = False,
        model_id: str | None = None,
        workspace_id: str | None = None,
        attachment_ids: list[str] | None = None,
        edit_message_id: str | None = None,
        regenerate_run_id: str | None = None,
        invalidate_summary: Callable[
            [AsyncConnection[dict[str, Any]], str, datetime], Awaitable[None]
        ]
        | None = None,
        prepare_attachments: Callable[
            [AsyncConnection[dict[str, Any]], dict[str, Any], list[str], str | None],
            Awaitable[list[str]],
        ]
        | None = None,
        bind_attachments: Callable[
            [AsyncConnection[dict[str, Any]], str, str, list[str]], Awaitable[None]
        ]
        | None = None,
    ) -> tuple[dict[str, Any], bool]:
        request: list[Any] = [message, retry_of]
        if model_id is not None:
            request.append(model_id)
        if attachment_ids:
            request.append(list(attachment_ids))
        if edit_message_id is not None:
            request.append({"edit": edit_message_id})
        if regenerate_run_id is not None:
            request.append({"regenerate": regenerate_run_id})
        fingerprint = hashlib.sha256(json.dumps(request, ensure_ascii=False).encode()).hexdigest()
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
                if (
                    existing["fingerprint"] != fingerprint
                    or existing["snapshot"].get("web_search_enabled", False) != web_search_enabled
                    or existing["snapshot"].get("workspace_id") != workspace_id
                ):
                    raise StoreError("idempotency_conflict")
                return existing, False
            cur = await conn.execute(
                "SELECT id FROM chat_runs WHERE session_id=%s AND superseded_at IS NULL "
                "AND status IN ('queued','running','waiting_input','cancelling')",
                (session_id,),
            )
            if await cur.fetchone():
                raise StoreError("session_busy")
            user_message_id = str(uuid4())
            retry_user_message_id: str | None = None
            effective_message = message
            effective_attachments = list(attachment_ids or [])
            reuse_user_message = False
            if retry_of:
                cur = await conn.execute(
                    "SELECT * FROM chat_runs WHERE id=%s AND session_id=%s AND superseded_at IS NULL",
                    (retry_of, session_id),
                )
                previous = await cur.fetchone()
                if (
                    not previous
                    or previous["status"] not in {"failed", "cancelled", "interrupted"}
                    or previous["input"] != message
                ):
                    raise StoreError("retry_not_allowed")
                user_message_id = previous["user_message_id"]
                retry_user_message_id = user_message_id
                reuse_user_message = True
                if not effective_attachments and previous["snapshot"].get("attachment_ids"):
                    effective_attachments = [
                        str(item) for item in previous["snapshot"]["attachment_ids"]
                    ]
            elif edit_message_id:
                cur = await conn.execute(
                    "SELECT id, run_id, created_at FROM chat_messages "
                    "WHERE id=%s AND session_id=%s AND role='user' AND superseded_at IS NULL",
                    (edit_message_id, session_id),
                )
                target_msg = await cur.fetchone()
                if target_msg is None:
                    raise StoreError("message_not_found", 404)
                pivot_at: datetime = target_msg["created_at"]
                if target_msg.get("run_id"):
                    rcur = await conn.execute(
                        "SELECT created_at FROM chat_runs WHERE id=%s AND session_id=%s",
                        (target_msg["run_id"], session_id),
                    )
                    linked_run = await rcur.fetchone()
                    if linked_run is not None and linked_run["created_at"] < pivot_at:
                        pivot_at = linked_run["created_at"]
                await conn.execute(
                    "UPDATE chat_runs SET superseded_at=now() "
                    "WHERE session_id=%s AND superseded_at IS NULL "
                    "AND (user_message_id=%s OR created_at>=%s)",
                    (session_id, edit_message_id, pivot_at),
                )
                await conn.execute(
                    "UPDATE chat_messages SET superseded_at=now() "
                    "WHERE session_id=%s AND superseded_at IS NULL "
                    "AND (id=%s OR created_at>=%s OR run_id IN ("
                    "SELECT id FROM chat_runs WHERE session_id=%s AND superseded_at IS NOT NULL))",
                    (session_id, edit_message_id, pivot_at, session_id),
                )
                if invalidate_summary is not None:
                    await invalidate_summary(conn, session_id, pivot_at)
            elif regenerate_run_id:
                cur = await conn.execute(
                    "SELECT * FROM chat_runs "
                    "WHERE id=%s AND session_id=%s AND superseded_at IS NULL",
                    (regenerate_run_id, session_id),
                )
                target_run = await cur.fetchone()
                if target_run is None:
                    raise StoreError("run_not_found", 404)
                user_message_id = str(target_run["user_message_id"])
                retry_user_message_id = user_message_id
                reuse_user_message = True
                effective_message = str(target_run["input"])
                if not effective_attachments and target_run["snapshot"].get("attachment_ids"):
                    effective_attachments = [
                        str(item) for item in target_run["snapshot"]["attachment_ids"]
                    ]
                pivot_at = target_run["created_at"]
                await conn.execute(
                    "UPDATE chat_runs SET superseded_at=now() "
                    "WHERE session_id=%s AND superseded_at IS NULL "
                    "AND (id=%s OR created_at>=%s)",
                    (session_id, regenerate_run_id, pivot_at),
                )
                await conn.execute(
                    "UPDATE chat_messages SET superseded_at=now() "
                    "WHERE session_id=%s AND superseded_at IS NULL "
                    "AND id<>%s AND (created_at>=%s OR run_id IN ("
                    "SELECT id FROM chat_runs WHERE session_id=%s AND superseded_at IS NOT NULL))",
                    (session_id, user_message_id, pivot_at, session_id),
                )
                if invalidate_summary is not None:
                    await invalidate_summary(conn, session_id, pivot_at)
            # Resolve only a NEW Run, under the session lock. Replays must keep
            # working even after an administrator changes or disables resources.
            resolved = await snapshot(conn, session) if callable(snapshot) else snapshot
            resolved = {**resolved, "web_search_enabled": web_search_enabled}
            if workspace_id is not None:
                resolved["workspace_id"] = workspace_id
            if effective_attachments:
                if prepare_attachments is not None:
                    effective_attachments = await prepare_attachments(
                        conn, resolved, effective_attachments, retry_user_message_id
                    )
                resolved["attachment_ids"] = effective_attachments
            run_id = str(uuid4())
            if not reuse_user_message:
                await conn.execute(
                    "INSERT INTO chat_messages(id,session_id,run_id,role,content) VALUES(%s,%s,%s,'user',%s)",
                    (user_message_id, session_id, run_id, effective_message),
                )
            cur = await conn.execute(
                """INSERT INTO chat_runs(id,session_id,idempotency_key,fingerprint,input,user_message_id,retry_of,runtime_thread_id,status,snapshot)
                VALUES(%s,%s,%s,%s,%s,%s,%s,%s,'queued',%s) RETURNING *""",
                (
                    run_id,
                    session_id,
                    key,
                    fingerprint,
                    effective_message,
                    user_message_id,
                    retry_of,
                    f"{session['thread_id']}:{run_id}",
                    Jsonb(resolved),
                ),
            )
            run = await cur.fetchone()
            assert run is not None
            if effective_attachments and bind_attachments is not None:
                await bind_attachments(conn, user_message_id, run_id, effective_attachments)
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
                "SELECT * FROM chat_runs WHERE session_id=%s AND superseded_at IS NULL ORDER BY created_at",
                (session_id,),
            )
            return [public_run(row) for row in await cur.fetchall()]

    async def start(self, run_id: str, *, resume: bool = False) -> bool:
        async with self.store.pool.connection() as conn, conn.transaction():
            cur = await conn.execute(
                "UPDATE chat_runs SET status='running' WHERE id=%s AND status=ANY(%s) "
                "AND NOT EXISTS(SELECT 1 FROM user_questions WHERE run_id=%s AND status='pending') "
                "AND NOT EXISTS(SELECT 1 FROM action_confirmations WHERE run_id=%s AND status='pending') RETURNING id",
                (
                    run_id,
                    ["waiting_input"] if resume else ["queued"],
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
        """Put a Run with an answered question back into the durable dispatch queue."""
        async with self.store.pool.connection() as conn, conn.transaction():
            cur = await conn.execute(
                "UPDATE chat_runs SET status='queued',worker_id=NULL,lease_until=NULL "
                "WHERE id=%s AND status='waiting_input' RETURNING id",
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
                               AND e.kind='run.waiting_input'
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
            is_resume = bool(claimed["is_resume"])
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
            await record(conn, run_id, kind, data)

    async def finish(
        self,
        run_id: str,
        status: str,
        error_code: str | None = None,
        final_output: str | None = None,
        *,
        expire_question: bool = False,
    ) -> None:
        async with self.store.pool.connection() as conn, conn.transaction():
            cur = await conn.execute("SELECT * FROM chat_runs WHERE id=%s FOR UPDATE", (run_id,))
            row = await cur.fetchone()
            if not row or row["status"] in TERMINAL:
                return
            if expire_question:
                pending = await conn.execute(
                    "SELECT 1 FROM user_questions WHERE run_id=%s AND expires_at<=now() "
                    "AND (status='pending' OR (status IN ('answered','cancelled') AND consumed_at IS NULL)) "
                    "UNION ALL "
                    "SELECT 1 FROM action_confirmations WHERE run_id=%s AND expires_at<=now() "
                    "AND (status='pending' OR (status IN ('confirmed','cancelled') AND consumed_at IS NULL)) "
                    "LIMIT 1",
                    (run_id, run_id),
                )
                if not await pending.fetchone():
                    return
            if row["status"] == "cancelling":
                status = "cancelled"
            await cancel_questions(conn, run_id, "expired" if expire_question else "cancelled")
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
            await conn.execute(
                "UPDATE chat_sessions SET updated_at=now() WHERE id=%s", (row["session_id"],)
            )

    async def request_cancel(self, run_id: str, identity: Identity) -> None:
        await self.get(run_id, identity)
        async with self.store.pool.connection() as conn, conn.transaction():
            cur = await conn.execute(
                "UPDATE chat_runs SET status='cancelling' WHERE id=%s AND status IN ('queued','running','waiting_input') RETURNING id",
                (run_id,),
            )
            if await cur.fetchone():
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
                WHERE r.session_id=%s AND r.superseded_at IS NULL AND (e.kind LIKE 'tool.%%'
                OR e.kind LIKE 'question.%%'
                OR e.kind LIKE 'confirmation.%%'
                OR e.kind IN ('message.delta','message.segment.completed','message.completed'))
                ORDER BY r.created_at,e.seq""",
                (session_id,),
            )
            return await cur.fetchall()

    async def recover(self) -> None:
        async with self.store.pool.connection() as conn:
            cur = await conn.execute(
                "SELECT id FROM chat_runs WHERE status IN ('queued','running','waiting_input','cancelling')"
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
                "AND superseded_at IS NULL AND id<>%s ORDER BY created_at DESC",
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

    async def history(
        self,
        session_id: str,
        *,
        after_created_at: datetime | None = None,
        after_run_id: str | None = None,
    ) -> list[dict[str, str]]:
        async with self.store.pool.connection() as conn:
            if after_created_at is not None and after_run_id is not None:
                cur = await conn.execute(
                    "SELECT input,output FROM chat_runs "
                    "WHERE session_id=%s AND status='succeeded' AND superseded_at IS NULL "
                    "AND (created_at, id)>(%s, %s) "
                    "ORDER BY created_at DESC, id DESC LIMIT 12",
                    (session_id, after_created_at, after_run_id),
                )
            elif after_created_at is not None:
                cur = await conn.execute(
                    "SELECT input,output FROM chat_runs "
                    "WHERE session_id=%s AND status='succeeded' AND superseded_at IS NULL "
                    "AND created_at>%s "
                    "ORDER BY created_at DESC, id DESC LIMIT 12",
                    (session_id, after_created_at),
                )
            else:
                cur = await conn.execute(
                    "SELECT input,output FROM chat_runs "
                    "WHERE session_id=%s AND status='succeeded' AND superseded_at IS NULL "
                    "ORDER BY created_at DESC, id DESC LIMIT 12",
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
