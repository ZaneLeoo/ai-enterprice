"""Run tasks live independently of HTTP/SSE connections, one process per deployment."""

import asyncio
from typing import Any

from psycopg import AsyncConnection

from eap_api.agent_runtime import AgentRunError, AgentRuntime, AgentSettings
from eap_api.config import Settings
from eap_api.events import event_sink
from eap_api.mcp_client import mcp_tools
from eap_api.model_config import ModelSettings, load_model_settings
from eap_api.run_store import RunStore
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
        model = load_model_settings()
        limits = AgentSettings()
        snapshot = {
            "model": model.name,
            "provider": model.resolved_provider,
            "thinking": model.thinking if model.resolved_provider == "deepseek" else None,
            "limits": limits.model_dump(),
            "prompt_version": "p1-v1",
            "tools_version": "p1-v1",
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
                tools = builtin_tools()
                if self.settings.mcp_url:
                    tools.extend(await mcp_tools(self.settings.mcp_url))
                runtime = AgentRuntime(model, limits, tools, checkpointer=self.store.checkpointer)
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
