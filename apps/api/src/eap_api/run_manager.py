"""Run tasks live independently of HTTP/SSE connections, one process per deployment."""

import asyncio
from typing import Any

from psycopg import AsyncConnection

from eap_api.agent_catalog import resolve_agent, resolve_agent_version
from eap_api.agent_runtime import AgentRunError, AgentRuntime, AgentSettings
from eap_api.config import Settings
from eap_api.control_models import ModelConfig
from eap_api.events import event_sink
from eap_api.mcp_client import mcp_tools
from eap_api.model_config import ModelSettings, load_model_settings
from eap_api.run_store import RunStore
from eap_api.secret_vault import unseal
from eap_api.store import ChatStore, Identity, StoreError
from eap_api.tools import builtin_tools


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
        self, session_id: str, identity: Identity, message: str, key: str, retry_of: str | None
    ) -> dict[str, Any]:
        async with self.store.pool.connection() as conn:
            session = await self.store.session(session_id, identity)
            selected = await resolve_agent(conn, session.get("agent_id"))
        if selected is None:
            model = load_model_settings()
            limits = AgentSettings()
            agent_id = None
            agent_version = None
            prompt = None
            tool_refs: list[dict[str, Any]] = []
        else:
            model_row = selected["model"]
            model = ModelConfig.model_validate(model_row["config"]).runtime_settings(
                unseal(self.settings, model_row["encrypted_key"]), self.settings
            )
            limits = AgentSettings.model_validate(selected["config"].get("limits", {}))
            agent_id = selected["id"]
            agent_version = selected["version"]
            prompt = selected["config"]["prompt"]
            tool_refs = [ref.model_dump() for ref in selected["tool_refs"]]
        snapshot = {
            "model": model.name,
            "provider": model.resolved_provider,
            "thinking": model.thinking if model.resolved_provider == "deepseek" else None,
            "limits": limits.model_dump(),
            "prompt": prompt,
            "agent_id": agent_id,
            "agent_version": agent_version,
            "tool_refs": tool_refs,
            "identity": {"tenant_id": identity.tenant_id, "user_id": identity.user_id},
        }
        run, created = await self.runs.create(
            session_id, identity, message, key, retry_of, snapshot
        )
        if created:
            task = asyncio.create_task(
                self.execute(run, model, limits), name=f"eap-run-{run['id']}"
            )
            self.tasks[run["id"]] = task
            task.add_done_callback(lambda _task: self.tasks.pop(run["id"], None))
        return await self.runs.get(run["id"], identity)

    async def execute(
        self, run: dict[str, Any], model: ModelSettings, limits: AgentSettings
    ) -> None:
        runtime: AgentRuntime | None = None

        async def sink(kind: str, data: dict[str, Any]) -> None:
            await self.runs.emit(run["id"], kind, data)

        token = event_sink.set(sink)
        try:
            if not await self.runs.start(run["id"]):
                return
            async with asyncio.timeout(limits.timeout_seconds):
                refs = run["snapshot"].get("tool_refs", [])
                if run["snapshot"].get("agent_id"):
                    async with self.store.pool.connection() as conn:
                        await resolve_agent_version(
                            conn, run["snapshot"]["agent_id"], run["snapshot"]["agent_version"]
                        )
                    builtin = {f"builtin:{tool.name}": tool for tool in builtin_tools()}
                    tools = [builtin[ref["id"]] for ref in refs if ref["id"] in builtin]
                    if self.settings.mcp_url and any(ref["id"].startswith("mcp:") for ref in refs):
                        discovered = await mcp_tools(self.settings.mcp_url)
                        tools.extend(
                            tool
                            for tool in discovered
                            if any(ref["id"].endswith(f":{tool.name}") for ref in refs)
                        )
                    prompt = run["snapshot"].get("prompt")
                else:
                    tools = builtin_tools()
                    if self.settings.mcp_url:
                        tools.extend(await mcp_tools(self.settings.mcp_url))
                    prompt = None
                runtime = AgentRuntime(
                    model, limits, tools, system_prompt=prompt, checkpointer=self.store.checkpointer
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
        except Exception:  # noqa: BLE001 -- persistence boundary must never leak tool/model credentials.
            await self.runs.finish(run["id"], "failed", "runtime_error")
        finally:
            event_sink.reset(token)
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
