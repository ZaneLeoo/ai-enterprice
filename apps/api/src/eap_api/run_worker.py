"""Durable PostgreSQL-backed consumer for chat Runs."""

import asyncio
import logging
from typing import Any
from uuid import uuid4

from eap_api.control_errors import ControlError
from eap_api.run_manager import RunManager

logger = logging.getLogger("eap.run_worker")


class RunWorker:
    def __init__(self, manager: RunManager) -> None:
        self.manager = manager
        self.worker_id = f"run-worker-{uuid4().hex[:12]}"
        self.stopping = False

    async def run_forever(self) -> None:
        active: dict[str, asyncio.Task[None]] = {}
        schedule_task = asyncio.create_task(self._poll_schedules(), name="eap-schedule-poller")
        try:
            while not self.stopping:
                await self._maintain(active)
                while len(active) < self.manager.settings.run_worker_concurrency:
                    run = await self.manager.runs.claim_next(
                        self.worker_id,
                        lease_seconds=self.manager.settings.run_worker_lease_seconds,
                    )
                    if run is None:
                        break
                    task = asyncio.create_task(
                        self._execute(run), name=f"eap-run-worker-{run['id']}"
                    )
                    active[run["id"]] = task
                    self.manager.tasks[run["id"]] = task
                    task.add_done_callback(
                        lambda completed, run_id=run["id"]: self._forget(active, run_id, completed)
                    )
                await asyncio.sleep(self.manager.settings.run_worker_poll_seconds)
        finally:
            schedule_task.cancel()
            for task in active.values():
                task.cancel()
            await asyncio.gather(schedule_task, *active.values(), return_exceptions=True)

    async def _poll_schedules(self) -> None:
        schedules = getattr(self.manager, "schedules", None)
        if schedules is None:
            return
        poll_interval = getattr(self.manager.settings, "schedule_poll_seconds", 15.0)
        while not self.stopping:
            try:
                await schedules.poll_due_tasks()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 -- poller failure must not crash the run worker.
                logger.warning('{"event":"run_worker.schedule_poll_failed"}')
            await asyncio.sleep(poll_interval)

    async def _execute(self, run: dict[str, Any]) -> None:
        run_id = str(run["id"])
        raw_task_run_id = run.get("snapshot", {}).get("scheduled_task_run_id")
        task_run_id = (
            raw_task_run_id if isinstance(raw_task_run_id, str) and raw_task_run_id else None
        )
        schedules = getattr(self.manager, "schedules", None)
        try:
            model, limits = await self.manager.model_for_run(run)
            await self.manager.execute(
                run, model, limits, resume=bool(run.get("is_resume")), claimed=True
            )
        except ControlError as error:
            await self.manager.runs.finish(run_id, "failed", error.code)
            if task_run_id and schedules is not None:
                await schedules.sync_run_terminal(
                    task_run_id,
                    status="failed",
                    error_code=error.code,
                    error_message=error.message,
                )
        except Exception:  # noqa: BLE001 -- worker boundary must not expose credentials.
            logger.warning('{"event":"run_worker.dispatch_failed"}')
            await self.manager.runs.finish(run_id, "failed", "runtime_error")
            if task_run_id and schedules is not None:
                await schedules.sync_run_terminal(
                    task_run_id,
                    status="failed",
                    error_code="runtime_error",
                )

    async def _maintain(self, active: dict[str, asyncio.Task[None]]) -> None:
        for run_id, task in list(active.items()):
            if task.done():
                continue
            await self.manager.runs.renew_lease(
                run_id,
                self.worker_id,
                lease_seconds=self.manager.settings.run_worker_lease_seconds,
            )
            status = await self.manager.runs.status(run_id)
            if status in {"cancelling", "cancelled", "failed", "interrupted"}:
                task.cancel()

    def _forget(
        self,
        active: dict[str, asyncio.Task[None]],
        run_id: str,
        completed: asyncio.Task[None],
    ) -> None:
        if active.get(run_id) is completed:
            active.pop(run_id, None)
        if self.manager.tasks.get(run_id) is completed:
            self.manager.tasks.pop(run_id, None)


async def serve_run_worker() -> None:
    from eap_api.config import get_settings
    from eap_api.store import ChatStore

    settings = get_settings()
    store = ChatStore(settings.database_url.get_secret_value())
    await store.open()
    manager = RunManager(store, settings, process_role="worker")
    worker = RunWorker(manager)
    try:
        await manager.open()
        await worker.run_forever()
    finally:
        worker.stopping = True
        await manager.close()
        await store.close()
