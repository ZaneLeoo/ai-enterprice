import asyncio
from typing import Any

import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import ToolMessage
from langgraph.prebuilt.tool_node import ToolCallRequest
from redis.exceptions import ConnectionError as RedisConnectionError

from eap_api.agent_runtime import AllowedToolsMiddleware
from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.events import event_sink
from eap_api.main import create_app
from eap_api.quotas import QuotaPolicy, RateLimiter
from eap_api.tools import calculator


def test_redis_failure_never_bypasses_rate_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    async def check() -> None:
        limiter = RateLimiter(Settings())

        async def disconnected(*_args: object) -> object:
            raise RedisConnectionError("secret-redis-endpoint")

        monkeypatch.setattr(limiter.client, "execute_command", disconnected)
        try:
            with pytest.raises(ControlError) as caught:
                await limiter.check("tenant", [("user", "user", QuotaPolicy())])
            assert caught.value.code == "rate_limit_unavailable"
            assert "secret-redis" not in caught.value.message
        finally:
            await limiter.close()

    asyncio.run(check())


def test_tool_timeout_emits_one_failure_and_cancels_local_handler() -> None:
    async def check() -> None:
        events: list[tuple[str, dict[str, Any]]] = []
        cancelled = False

        async def sink(kind: str, data: dict[str, Any]) -> None:
            events.append((kind, data))

        async def timeout() -> float:
            return 0.01

        async def handler(request: ToolCallRequest) -> ToolMessage:
            nonlocal cancelled
            try:
                await asyncio.sleep(5)
                return ToolMessage(content="late", tool_call_id=request.tool_call["id"])
            finally:
                cancelled = True

        middleware = AllowedToolsMiddleware([calculator], tool_timeout=timeout)
        request = ToolCallRequest(
            tool_call={
                "id": "timeout-call",
                "name": "calculator",
                "args": {"expression": "1+1"},
                "type": "tool_call",
            },
            tool=calculator,
            state={},
            runtime=None,  # type: ignore[arg-type]
        )
        token = event_sink.set(sink)
        try:
            result = await middleware.awrap_tool_call(request, handler)
            assert isinstance(result, ToolMessage) and result.status == "error"
            assert cancelled
            assert [kind for kind, _ in events] == ["tool.started", "tool.failed"]
            assert events[-1][1]["error_code"] == "tool_timeout"
            assert events[-1][1]["duration_ms"] >= 0
        finally:
            event_sink.reset(token)

    asyncio.run(check())


def test_quota_http_contract_exposes_controlled_details_and_retry_after() -> None:
    app = create_app()

    @app.get("/test/quota")
    async def rejected() -> None:
        raise ControlError(
            429,
            "rate_limited",
            "请求过于频繁。",
            details={
                "quota_scope": "user",
                "retry_after_seconds": 12,
            },
        )

    with TestClient(app) as client:
        response = client.get("/test/quota")
    assert response.status_code == 429
    assert response.headers["retry-after"] == "12"
    error = response.json()["error"]
    assert error["quota_scope"] == "user" and error["retry_after_seconds"] == 12
    assert error["trace_id"] and error["request_id"]
