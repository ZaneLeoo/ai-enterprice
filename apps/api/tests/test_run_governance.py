import asyncio
import logging
from types import SimpleNamespace
from typing import Any, cast

import pytest
from starlette.requests import Request

from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.identity import Principal
from eap_api.run_manager import RunManager
from eap_api.run_routes import events
from eap_api.store import ChatStore, Identity


def test_open_sse_stream_rechecks_permissions_before_next_batch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def check() -> None:
        principal = Principal(
            Identity("tenant", "user"), "user", "User", frozenset(), frozenset(), frozenset()
        )
        auth_checks, batches = 0, 0

        async def authorize(_request: Request) -> Principal:
            nonlocal auth_checks
            auth_checks += 1
            if auth_checks > 1:
                raise ControlError(401, "user_auth_required", "登录失效。")
            return principal

        async def access(*_args: object) -> dict[str, Any]:
            return {}

        async def disconnected() -> bool:
            return False

        async def get_run(*_args: object) -> dict[str, Any]:
            return {"id": "run", "session_id": "session", "status": "running", "seq": 2}

        async def batch(*_args: object) -> list[dict[str, Any]]:
            nonlocal batches
            batches += 1
            return [
                {
                    "run_id": "run",
                    "seq": batches,
                    "kind": "message.delta",
                    "data": {"text": "visible" if batches == 1 else "private-after-revocation"},
                    "created_at": "2026-11-16T00:00:00Z",
                }
            ]

        monkeypatch.setattr("eap_api.run_routes.get_principal", authorize)
        monkeypatch.setattr("eap_api.run_routes.ensure_session_access", access)
        manager = cast(
            RunManager, SimpleNamespace(store=None, runs=SimpleNamespace(get=get_run, events=batch))
        )
        request = cast(Request, SimpleNamespace(headers={}, is_disconnected=disconnected))
        response = await events("run", request, manager, principal, after=0, last_event_id=None)
        chunks = [chunk async for chunk in response.body_iterator]
        assert len(chunks) == 1 and "visible" in str(chunks[0])
        assert "private-after-revocation" not in str(chunks)
        assert auth_checks == 2

    asyncio.run(check())


def test_expiry_worker_retries_transient_failure_without_leaking_details(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(logging.getLogger("eap.api"), "propagate", True)

    async def check() -> None:
        attempts = 0
        manager = RunManager(cast(ChatStore, SimpleNamespace()), Settings())

        async def expire_once() -> None:
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise RuntimeError("secret-database-endpoint")
            raise asyncio.CancelledError()

        monkeypatch.setattr(manager, "expire_once", expire_once)
        try:
            with pytest.raises(asyncio.CancelledError):
                await manager.expire_questions()
            assert attempts == 2
            assert "question.expiry_retry" in caplog.text
            assert "secret-database" not in caplog.text
        finally:
            await manager.rate_limiter.close()

    asyncio.run(check())
