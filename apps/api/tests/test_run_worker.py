"""Dispatch preserves the question checkpoint resume flag across the queue."""

import asyncio
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock

import pytest

from eap_api.run_manager import RunManager
from eap_api.run_worker import RunWorker


@pytest.mark.parametrize("resume", [False, True])
def test_worker_dispatches_claimed_runs_with_checkpoint_resume(resume: bool) -> None:
    async def check() -> None:
        execute = AsyncMock()
        manager = cast(
            RunManager,
            SimpleNamespace(
                model_for_run=AsyncMock(return_value=("model", "limits")),
                execute=execute,
            ),
        )
        run = {"id": "run", "is_resume": resume}
        await RunWorker(manager)._execute(run)  # pyright: ignore[reportPrivateUsage] -- dispatch boundary regression
        execute.assert_awaited_once_with(run, "model", "limits", resume=resume, claimed=True)

    asyncio.run(check())
