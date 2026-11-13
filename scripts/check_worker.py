"""Run the real queue consumer alongside an isolated HTTP acceptance app."""

import asyncio
from contextlib import asynccontextmanager

from eap_api.run_worker import RunWorker


@asynccontextmanager
async def running_worker(app):
    worker = RunWorker(app.state.run_manager)
    task = asyncio.create_task(worker.run_forever())
    try:
        yield worker
    finally:
        worker.stopping = True
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
