"""Owner-scoped questions. PostgreSQL decisions authorize graph replay, never resume values."""

from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from langgraph.types import interrupt
from psycopg.types.json import Jsonb

from eap_api.confirmations import args_digest
from eap_api.control_db import fetch_one
from eap_api.control_errors import ControlError
from eap_api.interaction_contract import AskUserQuestionInput, QuestionAnswer
from eap_api.run_store import TERMINAL, record
from eap_api.store import ChatStore, Identity, StoreError


class QuestionService:
    def __init__(
        self, store: ChatStore, run_id: str, identity: Identity, ttl_seconds: int = 600
    ) -> None:
        self.store, self.run_id, self.identity = store, run_id, identity
        self.ttl_seconds = ttl_seconds

    async def ask(self, call_id: str, questions: list[dict[str, Any]]) -> dict[str, Any]:
        payload = AskUserQuestionInput.model_validate({"questions": questions}).model_dump(
            mode="json"
        )
        fingerprint = args_digest(payload)
        async with self.store.pool.connection() as conn, conn.transaction():
            run = await fetch_one(
                conn,
                "SELECT r.status FROM chat_runs r JOIN chat_sessions s ON s.id=r.session_id "
                "WHERE r.id=%s AND s.tenant_id=%s AND s.user_id=%s FOR UPDATE OF r",
                (self.run_id, self.identity.tenant_id, self.identity.user_id),
            )
            if not run or run["status"] not in {"running", "waiting_input"}:
                raise ControlError(409, "question_cancelled", "当前运行已停止。")
            row = await fetch_one(
                conn,
                "SELECT * FROM user_questions WHERE run_id=%s AND tool_call_id=%s",
                (self.run_id, call_id),
            )
            if row is None:
                row = await fetch_one(
                    conn,
                    "INSERT INTO user_questions(id,run_id,tenant_id,user_id,tool_call_id,args_hash,"
                    "questions,status,expires_at) VALUES(%s,%s,%s,%s,%s,%s,%s,'pending',"
                    "now()+%s*interval '1 second') RETURNING *",
                    (
                        str(uuid4()),
                        self.run_id,
                        self.identity.tenant_id,
                        self.identity.user_id,
                        call_id,
                        fingerprint,
                        Jsonb(payload["questions"]),
                        self.ttl_seconds,
                    ),
                )
                assert row is not None
                await record(
                    conn,
                    self.run_id,
                    "question.required",
                    {
                        "question_id": row["id"],
                        "run_id": self.run_id,
                        "tool_call_id": call_id,
                        "questions": row["questions"],
                    },
                )
                await conn.execute(
                    "UPDATE chat_runs SET status='waiting_input' WHERE id=%s", (self.run_id,)
                )
                await record(conn, self.run_id, "run.waiting_input", {"status": "waiting_input"})
            if row["args_hash"] != fingerprint:
                raise ControlError(
                    409, "question_parameters_changed", "提问参数已改变，请重新发起。"
                )
        # Consume the same interrupt slot during replay, then recheck durable state.
        interrupt({"question_id": row["id"]})
        async with self.store.pool.connection() as conn, conn.transaction():
            run = await fetch_one(
                conn, "SELECT status FROM chat_runs WHERE id=%s FOR UPDATE", (self.run_id,)
            )
            current = await fetch_one(
                conn, "SELECT * FROM user_questions WHERE id=%s FOR UPDATE", (row["id"],)
            )
            assert current is not None
            if not run or run["status"] != "running":
                raise ControlError(409, "question_cancelled", "当前运行已停止。")
            if current["status"] not in {"answered", "cancelled"} or current["consumed_at"]:
                raise ControlError(409, "question_already_resolved", "提问未回答或已经恢复。")
            if current["expires_at"] <= datetime.now(UTC):
                raise ControlError(409, "question_expired", "此次提问已过期。")
            await conn.execute(
                "UPDATE user_questions SET consumed_at=now() WHERE id=%s", (row["id"],)
            )
            return {
                "question_id": row["id"],
                "run_id": self.run_id,
                "status": current["status"],
                "answers": current["answers"],
            }


async def answer_question(
    store: ChatStore, identity: Identity, question_id: str, payload: QuestionAnswer, key: str
) -> dict[str, Any]:
    fingerprint = args_digest(payload.model_dump(mode="json"))
    async with store.pool.connection() as conn, conn.transaction():
        locator = await fetch_one(
            conn,
            "SELECT run_id FROM user_questions WHERE id=%s AND tenant_id=%s AND user_id=%s",
            (question_id, identity.tenant_id, identity.user_id),
        )
        if locator is None:
            raise StoreError("question_not_found", 404)
        # Lock order matches cancellation, expiry and graph execution.
        run = await fetch_one(
            conn, "SELECT status FROM chat_runs WHERE id=%s FOR UPDATE", (locator["run_id"],)
        )
        row = await fetch_one(
            conn, "SELECT * FROM user_questions WHERE id=%s FOR UPDATE", (question_id,)
        )
        assert row is not None and run is not None
        if row["decision_key"] == key:
            if row["decision_hash"] != fingerprint:
                raise ControlError(409, "idempotency_conflict", "相同幂等键的回答不一致。")
            # Return the original receipt even if cancellation/expiry later won.
            status = "cancelled" if payload.cancelled else "answered"
            return {"question_id": question_id, "run_id": row["run_id"], "status": status}
        if row["status"] == "expired" or row["expires_at"] <= datetime.now(UTC):
            raise ControlError(409, "question_expired", "此次提问已过期，请重新发起。")
        if row["status"] != "pending" or run["status"] in TERMINAL or run["status"] == "cancelling":
            raise ControlError(409, "question_already_resolved", "提问已处理或运行已结束。")
        ids = {item["id"] for item in row["questions"]}
        if not payload.cancelled and set(payload.answers) != ids:
            raise ControlError(
                422, "invalid_question_answers", "请完整回答当前问题，不得添加其他问题。"
            )
        status = "cancelled" if payload.cancelled else "answered"
        await conn.execute(
            "UPDATE user_questions SET status=%s,answers=%s,decision_key=%s,decision_hash=%s,"
            "decided_at=now() WHERE id=%s",
            (status, Jsonb(payload.answers), key, fingerprint, question_id),
        )
        event = {
            "question_id": question_id,
            "run_id": row["run_id"],
            "tool_call_id": row["tool_call_id"],
        }
        if not payload.cancelled:
            event["answers"] = payload.answers
        await record(
            conn,
            row["run_id"],
            "question.cancelled" if payload.cancelled else "question.completed",
            event,
        )
        return {"question_id": question_id, "run_id": row["run_id"], "status": status}
