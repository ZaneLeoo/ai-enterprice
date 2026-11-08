"""Run tasks live independently of HTTP/SSE connections, one process per deployment."""

import asyncio
from typing import Any

from psycopg import AsyncConnection

from eap_api.agent_catalog import resolve_agent_for_principal, resolve_agent_version_for_principal
from eap_api.agent_runtime import AgentRunError, AgentRuntime, AgentSettings
from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.control_models import ModelConfig
from eap_api.control_tools import VersionRef, active_tool
from eap_api.events import event_sink
from eap_api.identity import Principal, resolve_principal
from eap_api.knowledge_context import runtime_ticket
from eap_api.knowledge_contract import KNOWLEDGE_GUIDANCE, KNOWLEDGE_TOOL_ID
from eap_api.mcp_policy import check_mcp_scope
from eap_api.model_config import ModelSettings, load_model_settings
from eap_api.request_context import request_id_context, trace_id_context
from eap_api.run_store import RunStore
from eap_api.runtime_bindings import bound_tools, default_refs, default_ui_components
from eap_api.secret_vault import unseal
from eap_api.store import ChatStore, Identity, StoreError
from eap_api.usage import attach_reservation, release_unattached, reserve_start


class RunManager:
    def __init__(self, store: ChatStore, settings: Settings) -> None:
        self.store = store
        self.runs = RunStore(store)
        self.settings = settings
        self.tasks: dict[str, asyncio.Task[None]] = {}
        self.owner: AsyncConnection[dict[str, Any]] | None = None
        self.stopping = False

    async def open(self) -> None:
        self.owner = await self.store.pool.getconn()
        cur = await self.owner.execute("SELECT pg_try_advisory_lock(694230116) AS acquired")
        row = await cur.fetchone()
        if not row or not row["acquired"]:
            await self.store.pool.putconn(self.owner)
            self.owner = None
            raise RuntimeError("Only one RunManager process may own this database")
        await self.runs.recover()

    async def submit(
        self,
        session_id: str,
        principal: Principal,
        message: str,
        key: str,
        retry_of: str | None,
    ) -> dict[str, Any]:
        prepared: tuple[ModelSettings, AgentSettings] | None = None
        reserved = await reserve_start(self.store, principal.identity, key)

        async def snapshot(
            conn: AsyncConnection[dict[str, Any]], session: dict[str, Any]
        ) -> dict[str, Any]:
            nonlocal prepared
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
            prepared = (model, limits)
            return {
                "model": model.name,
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

        try:
            run, created = await self.runs.create(
                session_id, principal.identity, message, key, retry_of, snapshot
            )
        except Exception:
            if reserved:
                await release_unattached(self.store, principal.identity, key)
            raise
        if created:
            if reserved:
                await attach_reservation(self.store, principal.identity, key, run["id"])
            assert prepared is not None
            model, limits = prepared
            task = asyncio.create_task(
                self.execute(run, model, limits), name=f"eap-run-{run['id']}"
            )
            self.tasks[run["id"]] = task
            task.add_done_callback(lambda _task: self.tasks.pop(run["id"], None))
        elif reserved:
            await release_unattached(self.store, principal.identity, key)
        return await self.runs.get(run["id"], principal.identity)

    async def execute(
        self, run: dict[str, Any], model: ModelSettings, limits: AgentSettings
    ) -> None:
        runtime: AgentRuntime | None = None

        async def sink(kind: str, data: dict[str, Any]) -> None:
            await self.runs.emit(run["id"], kind, data)

        token = event_sink.set(sink)
        trace_token = trace_id_context.set(run["trace_id"])
        try:
            if not await self.runs.start(run["id"]):
                return
            async with asyncio.timeout(limits.timeout_seconds):
                snapshot = run["snapshot"]
                refs = [VersionRef.model_validate(ref) for ref in snapshot.get("tool_refs", [])]
                identity = Identity(
                    snapshot["identity"]["tenant_id"], snapshot["identity"]["user_id"]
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

                async def scope_guard(
                    tool_id: str, tool_name: str, arguments: dict[str, Any]
                ) -> None:
                    async with self.store.pool.connection() as conn:
                        current = await resolve_principal(conn, identity)
                        if not current.allows("tool", tool_id):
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
                )
                prompt = snapshot.get("prompt")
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
                )
                history = await self.runs.history(run["session_id"])
                reply = await runtime.invoke(
                    run["input"], history=history, thread_id=run["runtime_thread_id"], stream=True
                )
                await self.runs.finish(run["id"], "succeeded", final_output=reply.reply)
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
            await self.runs.finish(run["id"], "failed", error.code)
        except Exception:  # noqa: BLE001 -- persistence boundary must never leak tool/model credentials.
            await self.runs.finish(run["id"], "failed", "runtime_error")
        finally:
            event_sink.reset(token)
            trace_id_context.reset(trace_token)
            if runtime:
                await runtime.aclose()

    async def cancel(self, run_id: str, identity: Identity) -> dict[str, Any]:
        await self.runs.request_cancel(run_id, identity)
        task = self.tasks.get(run_id)
        if task:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        await self.runs.finish(run_id, "cancelled")
        return await self.runs.get(run_id, identity)

    async def close(self) -> None:
        self.stopping = True
        run_ids = list(self.tasks)
        tasks = list(self.tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        for run_id in run_ids:
            await self.runs.finish(run_id, "interrupted", "service_restarted")
        if self.owner:
            await self.owner.execute("SELECT pg_advisory_unlock(694230116)")
            await self.store.pool.putconn(self.owner)
            self.owner = None


def require_manager(value: object) -> RunManager:
    if not isinstance(value, RunManager):
        raise StoreError("chat_not_ready", 503)
    return value
