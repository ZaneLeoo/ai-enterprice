"""Run tasks live independently of HTTP/SSE connections, one process per deployment."""

import asyncio
import hashlib
import logging
from time import perf_counter
from typing import Any, Literal

from psycopg import AsyncConnection

from eap_api.agent_catalog import (
    agent_binds,
    resolve_agent_for_principal,
    resolve_agent_version_for_principal,
)
from eap_api.agent_runtime import AgentPaused, AgentRunError, AgentRuntime, AgentSettings
from eap_api.artifact_contract import FORMATS
from eap_api.artifact_service import ArtifactService
from eap_api.config import Settings
from eap_api.confirmations import ConfirmationService, decide
from eap_api.control_db import fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import ModelConfig
from eap_api.control_tools import VersionRef, active_tool
from eap_api.control_ui_components import active_component
from eap_api.events import event_sink
from eap_api.identity import Principal, resolve_principal
from eap_api.interaction_contract import QuestionAnswer
from eap_api.knowledge_context import runtime_ticket
from eap_api.knowledge_contract import KNOWLEDGE_GUIDANCE, KNOWLEDGE_TOOL_ID
from eap_api.mcp_policy import check_mcp_scope
from eap_api.model_config import ModelSettings, load_model_settings
from eap_api.questions import QuestionService, answer_question
from eap_api.quotas import QuotaRuntime, RateLimiter, admit_run
from eap_api.request_context import request_id_context, trace_id_context
from eap_api.run_store import RunStore
from eap_api.runtime_bindings import (
    bound_tools,
    default_refs,
    default_ui_components,
    tool_refs_for_ui,
)
from eap_api.secret_vault import unseal
from eap_api.store import ChatStore, Identity, StoreError
from eap_api.usage import reserve_start_on_conn


class RunManager:
    def __init__(
        self,
        store: ChatStore,
        settings: Settings,
        *,
        process_role: Literal["api", "worker"] = "api",
    ) -> None:
        self.store = store
        self.runs = RunStore(store)
        self.settings = settings
        self.process_role = process_role
        self.tasks: dict[str, asyncio.Task[None]] = {}
        self.owner: AsyncConnection[dict[str, Any]] | None = None
        self.stopping = False
        self.rate_limiter = RateLimiter(settings)
        self.expiry_task: asyncio.Task[None] | None = None
        self.artifacts = ArtifactService(store, settings)

    async def open(self) -> None:
        if self.process_role == "worker":
            self.owner = await self.store.pool.getconn()
            cur = await self.owner.execute("SELECT pg_try_advisory_lock(694230116) AS acquired")
            row = await cur.fetchone()
            if not row or not row["acquired"]:
                await self.store.pool.putconn(self.owner)
                self.owner = None
                raise RuntimeError("Only one Run Worker process may own this database")
            await self.runs.recover_worker()
        else:
            # The API serves multiple HTTP instances in the future. It does not own the
            # execution lock and never marks a Worker-owned Run as interrupted.
            self.expiry_task = asyncio.create_task(self.expire_confirmations())

    async def submit(
        self,
        session_id: str,
        principal: Principal,
        message: str,
        key: str,
        retry_of: str | None,
    ) -> dict[str, Any]:
        reservation_key = hashlib.sha256(f"{session_id}:{key}".encode()).hexdigest()

        async def snapshot(
            conn: AsyncConnection[dict[str, Any]], session: dict[str, Any]
        ) -> dict[str, Any]:
            selected = await resolve_agent_for_principal(conn, session.get("agent_id"), principal)
            if selected is None:
                model = load_model_settings()
                limits = AgentSettings()
                refs = await default_refs(conn, self.settings, principal)
                ui_components = await default_ui_components(conn, principal)
            else:
                model_row = selected["model"]
                model = ModelConfig.model_validate(model_row["config"]).runtime_settings(
                    unseal(self.settings, model_row["encrypted_key"]), self.settings
                )
                limits = AgentSettings.model_validate(selected["config"].get("limits", {}))
                refs = selected["tool_refs"]
                ui_components = selected["config"].get("ui_components", [])
            refs = tool_refs_for_ui(refs, ui_components)
            policies = await admit_run(
                conn, principal.identity, selected["id"] if selected else None
            )
            await self.rate_limiter.check(principal.identity.tenant_id, policies)
            await reserve_start_on_conn(conn, principal.identity, reservation_key)
            price = await fetch_one(
                conn,
                "SELECT version FROM usage_price_versions WHERE provider=%s AND model_name=%s AND enabled AND effective_at<=now() ORDER BY version DESC LIMIT 1",
                (model.resolved_provider, model.name),
            )
            return {
                "model": model.name,
                "price_version": price["version"] if price else None,
                "credit_reservation_key": reservation_key,
                "provider": model.resolved_provider,
                "thinking": model.thinking if model.resolved_provider == "deepseek" else None,
                "limits": limits.model_dump(),
                "prompt": selected["config"]["prompt"] if selected else None,
                "agent_id": selected["id"] if selected else None,
                "agent_version": selected["version"] if selected else None,
                "model_id": selected["model_id"] if selected else None,
                "model_version": selected["model_version"] if selected else None,
                "tool_refs": [ref.model_dump() for ref in refs],
                "skill_refs": selected["config"].get("skills", []) if selected else [],
                "ui_components": ui_components,
                "request_id": request_id_context.get(),
                "identity": {
                    "tenant_id": principal.identity.tenant_id,
                    "user_id": principal.identity.user_id,
                    "username": principal.username,
                },
            }

        run, _created = await self.runs.create(
            session_id, principal.identity, message, key, retry_of, snapshot
        )
        return await self.runs.get(run["id"], principal.identity)

    async def model_for_run(self, run: dict[str, Any]) -> tuple[ModelSettings, AgentSettings]:
        snapshot = run["snapshot"]
        if snapshot.get("model_id"):
            async with self.store.pool.connection() as conn:
                row = await fetch_one(
                    conn,
                    "SELECT config,encrypted_key FROM control_model_versions "
                    "WHERE model_id=%s AND version=%s",
                    (snapshot["model_id"], snapshot["model_version"]),
                )
            if row is None:
                raise ControlError(409, "model_version_unavailable", "原运行模型版本不可用。")
            model = ModelConfig.model_validate(row["config"]).runtime_settings(
                unseal(self.settings, row["encrypted_key"]), self.settings
            )
        else:
            model = load_model_settings()
        return model, AgentSettings.model_validate(snapshot["limits"])

    async def execute(
        self,
        run: dict[str, Any],
        model: ModelSettings,
        limits: AgentSettings,
        *,
        resume: bool = False,
        claimed: bool = False,
    ) -> None:
        runtime: AgentRuntime | None = None
        started_at = perf_counter()

        async def sink(kind: str, data: dict[str, Any]) -> None:
            await self.runs.emit(run["id"], kind, data)

        token = event_sink.set(sink)
        trace_token = trace_id_context.set(run["trace_id"])
        try:
            if claimed and await self.runs.status(run["id"]) != "running":
                return
            if not claimed and not await self.runs.start(run["id"], resume=resume):
                return
            remaining = limits.timeout_seconds - run.get("execution_ms", 0) / 1000
            async with asyncio.timeout(max(0.001, remaining)):
                snapshot = run["snapshot"]
                refs = [VersionRef.model_validate(ref) for ref in snapshot.get("tool_refs", [])]
                identity = Identity(
                    snapshot["identity"]["tenant_id"], snapshot["identity"]["user_id"]
                )
                confirmations = ConfirmationService(self.store, run["id"], identity)
                questions = QuestionService(self.store, run["id"], identity)
                quota = QuotaRuntime(
                    self.store,
                    run["id"],
                    identity,
                    snapshot.get("agent_id"),
                    model,
                    limits.max_output_tokens,
                )

                async def guard() -> None:
                    async with self.store.pool.connection() as conn:
                        current = await resolve_principal(conn, identity)
                        if snapshot.get("agent_id"):
                            await resolve_agent_version_for_principal(
                                conn,
                                snapshot["agent_id"],
                                snapshot["agent_version"],
                                current,
                            )
                        else:
                            for ref in refs:
                                if not current.allows("tool", ref.id):
                                    raise ControlError(
                                        403,
                                        "resource_forbidden",
                                        f"当前账号没有使用工具 {ref.id} 的权限。",
                                    )
                                await active_tool(conn, ref)
                            for component in snapshot.get("ui_components", []):
                                if not current.allows("ui_component", component["id"]):
                                    raise ControlError(
                                        403,
                                        "resource_forbidden",
                                        "当前账号没有使用该界面组件的权限。",
                                    )
                                await active_component(conn, component["id"], component["version"])
                    # Also runs after remote discovery, immediately before MCP
                    # dispatch, so a concurrent debit/revocation takes effect.
                    await quota.tool_timeout()

                async def scope_guard(
                    tool_id: str, tool_name: str, arguments: dict[str, Any]
                ) -> None:
                    async with self.store.pool.connection() as conn:
                        current = await resolve_principal(conn, identity)
                        if snapshot.get("agent_id"):
                            selected = await resolve_agent_version_for_principal(
                                conn,
                                snapshot["agent_id"],
                                snapshot["agent_version"],
                                current,
                            )
                            if not agent_binds(selected, "tool", tool_id):
                                raise ControlError(
                                    403,
                                    "resource_forbidden",
                                    f"当前 Agent 未绑定工具 {tool_id}。",
                                )
                        elif not current.allows("tool", tool_id):
                            raise ControlError(
                                403,
                                "resource_forbidden",
                                f"当前账号没有使用工具 {tool_id} 的权限。",
                            )
                        check_mcp_scope(identity, tool_id, tool_name, arguments)

                await guard()
                documents: dict[str, str] = {}
                if snapshot.get("agent_id"):
                    async with self.store.pool.connection() as conn:
                        current = await resolve_principal(conn, identity)
                        selected = await resolve_agent_version_for_principal(
                            conn,
                            snapshot["agent_id"],
                            snapshot["agent_version"],
                            current,
                        )
                    for skill in selected["skills"]:
                        for path, content in skill.documents.items():
                            documents[f"/skills/{skill.name}/{path}"] = content
                tools = await bound_tools(
                    self.store,
                    self.settings,
                    refs,
                    identity,
                    guard,
                    scope_guard,
                    runtime_ticket(self.settings, run["id"])
                    if any(ref.id == KNOWLEDGE_TOOL_ID for ref in refs)
                    else None,
                    confirmations,
                    ui_components=snapshot.get("ui_components", []),
                    model_settings=model,
                    artifact_submit=lambda name, payload, call_id: self.artifacts.submit(
                        run["id"], name, payload, call_id
                    ),
                    ask_question=questions.ask,
                )
                prompt = snapshot.get("prompt")
                if any(tool.name in FORMATS for tool in tools):
                    file_context = await self.artifacts.context(run["session_id"], identity)
                    if file_context:
                        prompt = (
                            prompt or "你是企业工作助手，准确、简洁地用中文回答。"
                        ) + file_context
                if any(ref.id == KNOWLEDGE_TOOL_ID for ref in refs):
                    prompt = (
                        (prompt or "你是企业工作助手，准确、简洁地用中文回答。")
                        + "\n"
                        + KNOWLEDGE_GUIDANCE
                    )
                runtime = AgentRuntime(
                    model,
                    limits,
                    tools,
                    system_prompt=prompt,
                    skill_documents=documents,
                    guard=guard,
                    checkpointer=self.store.checkpointer,
                    ui_components=snapshot.get("ui_components", []),
                    confirmation_gate=confirmations.gate,
                    model_gate=quota.model_call,
                    usage_observer=quota.observe,
                    tool_timeout=quota.tool_timeout,
                    todos=await self.runs.todos(
                        run["session_id"], identity, exclude_run_id=run["id"]
                    )
                    if not resume and any(tool.name == "write_todos" for tool in tools)
                    else None,
                )
                history = await self.runs.history(run["session_id"])
                reply = await runtime.invoke(
                    run["input"],
                    history=history,
                    thread_id=run["runtime_thread_id"],
                    stream=True,
                    resume=resume,
                )
                await self.runs.finish(run["id"], "succeeded", final_output=reply.reply)
        except AgentPaused:
            pass
        except asyncio.CancelledError:
            await self.runs.finish(
                run["id"],
                "interrupted" if self.stopping else "cancelled",
                "service_restarted" if self.stopping else None,
            )
        except (TimeoutError, AgentRunError) as error:
            code = error.code if isinstance(error, AgentRunError) else "agent_timeout"
            await self.runs.finish(run["id"], "failed", code)
        except ControlError as error:
            if error.code == "quota_exceeded":
                await self.runs.emit(
                    run["id"], "quota.exceeded", {"error_code": error.code, **error.details}
                )
            await self.runs.finish(run["id"], "failed", error.code)
        except Exception:  # noqa: BLE001 -- persistence boundary must never leak tool/model credentials.
            await self.runs.finish(run["id"], "failed", "runtime_error")
        finally:
            async with self.store.pool.connection() as conn:
                await conn.execute(
                    "UPDATE chat_runs SET execution_ms=execution_ms+%s WHERE id=%s",
                    (round((perf_counter() - started_at) * 1000), run["id"]),
                )
            event_sink.reset(token)
            trace_id_context.reset(trace_token)
            if runtime:
                await runtime.aclose()

    async def respond(
        self, identity: Identity, confirmation_id: str, approved: bool, note: str | None, key: str
    ) -> dict[str, Any]:
        result = await decide(self.store, identity, confirmation_id, approved, note, key)
        await self.resume_decision(identity, result["run_id"])
        return result

    async def answer(
        self, identity: Identity, question_id: str, payload: QuestionAnswer, key: str
    ) -> dict[str, Any]:
        result = await answer_question(self.store, identity, question_id, payload, key)
        await self.resume_decision(identity, result["run_id"])
        return result

    async def resume_decision(self, identity: Identity, run_id: str) -> None:
        task = self.tasks.get(run_id)
        if task:
            await asyncio.shield(task)  # The interrupt checkpoint must commit before resuming.
        run = await self.runs.get(run_id, identity)
        if run["status"] in {"waiting_confirmation", "waiting_input"}:
            await self.runs.queue_resume(run_id)

    async def expire_confirmations(self) -> None:
        while True:
            try:
                await self.expire_once()
            except Exception:  # noqa: BLE001 -- background recovery retries without logging credentials.
                logging.getLogger("eap.api").warning('{"event":"confirmation.expiry_retry"}')
            await asyncio.sleep(1)

    async def expire_once(self) -> None:
        async with self.store.pool.connection() as conn:
            cur = await conn.execute(
                "SELECT DISTINCT run_id FROM tool_confirmations WHERE expires_at<=now() "
                "AND (status='pending' OR (status='approved' AND consumed_at IS NULL))"
            )
            run_ids = [row["run_id"] for row in await cur.fetchall()]
        for run_id in run_ids:
            await self.runs.finish(run_id, "failed", "confirmation_expired", expire_pending=True)
        async with self.store.pool.connection() as conn:
            cur = await conn.execute(
                "SELECT DISTINCT q.run_id FROM user_questions q JOIN chat_runs r ON r.id=q.run_id "
                "WHERE r.status IN ('running','waiting_input') AND q.expires_at<=now() "
                "AND (q.status='pending' OR (q.status IN ('answered','cancelled') AND q.consumed_at IS NULL))"
            )
            question_runs = [row["run_id"] for row in await cur.fetchall()]
        for run_id in question_runs:
            await self.runs.finish(run_id, "failed", "question_expired", expire_question=True)
            async with self.store.pool.connection() as conn:
                expired = await fetch_one(
                    conn,
                    "SELECT 1 FROM chat_runs WHERE id=%s AND status='failed' AND error_code='question_expired'",
                    (run_id,),
                )
            task = self.tasks.get(run_id)
            if expired and task is not None:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

    async def cancel(self, run_id: str, identity: Identity) -> dict[str, Any]:
        await self.runs.request_cancel(run_id, identity)
        task = self.tasks.get(run_id)
        if task:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        try:
            await self.artifacts.cancel_run(run_id)
        finally:
            # Runner outages leave child cleanup pending; they must not keep
            # the parent model streaming after the user has pressed Stop.
            await self.runs.finish(run_id, "cancelled")
        return await self.runs.get(run_id, identity)

    async def close(self) -> None:
        self.stopping = True
        if self.expiry_task:
            self.expiry_task.cancel()
            await asyncio.gather(self.expiry_task, return_exceptions=True)
        if self.process_role == "worker":
            run_ids = list(self.tasks)
            tasks = list(self.tasks.values())
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            for run_id in run_ids:
                await self.runs.finish(run_id, "interrupted", "worker_restarted")
        await self.rate_limiter.close()
        if self.owner:
            await self.owner.execute("SELECT pg_advisory_unlock(694230116)")
            await self.store.pool.putconn(self.owner)
            self.owner = None


def require_manager(value: object) -> RunManager:
    if not isinstance(value, RunManager):
        raise StoreError("chat_not_ready", 503)
    return value
