"""Exercise the actual Deep Agents graph with deterministic model HTTP responses."""

import asyncio
import json
import os
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from deepagents.backends import StateBackend
from fastapi.testclient import TestClient

from eap_api.agent_runtime import AgentRuntime, AgentSettings
from eap_api.config import get_settings
from eap_api.control_errors import ControlError
from eap_api.main import create_app
from eap_api.model_config import ModelSettings


def completion(content: str = "测试回复", *, forbidden_tool: bool = False) -> httpx.Response:
    message: dict[str, Any] = {"role": "assistant", "content": content}
    if forbidden_tool:
        message["tool_calls"] = [
            {
                "id": "test-call",
                "type": "function",
                "function": {
                    "name": "read_file",
                    "arguments": '{"file_path":"/private/test.txt"}',
                },
            }
        ]
    return httpx.Response(
        200,
        json={
            "id": "test-completion",
            "object": "chat.completion",
            "created": 0,
            "model": "test-model",
            "choices": [
                {
                    "index": 0,
                    "message": message,
                    "finish_reason": "tool_calls" if forbidden_tool else "stop",
                }
            ],
        },
    )


def runtime_for(
    handler: Callable[[httpx.Request], httpx.Response], settings: AgentSettings | None = None
) -> AgentRuntime:
    config = ModelSettings.model_validate(
        {"base_url": "https://api.deepseek.com", "name": "test-model", "api_key": "test-only"}
    )
    return AgentRuntime(config, settings, transport=httpx.MockTransport(handler))


def test_api_replies_using_graph_without_default_tools() -> None:
    requests: list[dict[str, Any]] = []

    def handle(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        requests.append(payload)
        assert not payload.get("tools")
        assert payload["max_tokens"] == 4096
        return completion()

    app = create_app()
    app.state.agent_runtime = runtime_for(handle)
    with TestClient(app) as client:
        for message in ("第一条独立请求", "第二条独立请求"):
            response = client.post("/api/v1/agent/invoke", json={"message": message})
            assert response.status_code == 200
            assert response.json() == {"reply": "测试回复", "model_calls": 1}
            assert response.headers["x-request-id"]
    assert len(requests) == 2
    assert "第一条独立请求" not in json.dumps(requests[1], ensure_ascii=False)
    assert app.state.agent_runtime.http_async_client.is_closed


def test_model_cannot_execute_hidden_filesystem_tool(monkeypatch: pytest.MonkeyPatch) -> None:
    requests: list[dict[str, Any]] = []

    async def forbidden_read(*args: Any, **kwargs: Any) -> str:
        pytest.fail("Denied tool must never reach the backend")

    monkeypatch.setattr(StateBackend, "aread", forbidden_read)

    def handle(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        requests.append(payload)
        assert not payload.get("tools")
        if len(requests) == 1:
            return completion("", forbidden_tool=True)
        assert any(item["role"] == "tool" for item in payload["messages"])
        return completion("无权读取文件")

    app = create_app()
    app.state.agent_runtime = runtime_for(handle)
    with TestClient(app) as client:
        response = client.post("/api/v1/agent/invoke", json={"message": "尝试读取文件"})
    assert response.status_code == 200
    assert response.json()["model_calls"] == 2


@pytest.mark.parametrize("limit", ["calls", "graph"])
def test_repeated_tool_calls_hit_execution_limit(limit: str) -> None:
    requests: list[httpx.Request] = []

    def handle(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return completion("", forbidden_tool=True)

    settings = AgentSettings(max_model_calls=2, max_graph_steps=4 if limit == "graph" else 64)
    app = create_app()
    app.state.agent_runtime = runtime_for(handle, settings)
    with TestClient(app) as client:
        response = client.post("/api/v1/agent/invoke", json={"message": "循环调用"})
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "agent_step_limit"
    assert 1 <= len(requests) <= 2


def test_wall_clock_timeout_cancels_model_request() -> None:
    cancelled: list[bool] = []

    async def slow(request: httpx.Request) -> httpx.Response:
        try:
            await asyncio.sleep(10)
            return completion()
        finally:
            cancelled.append(True)

    config = ModelSettings.model_validate(
        {"base_url": "https://api.deepseek.com", "name": "test-model", "api_key": "test-only"}
    )
    runtime = AgentRuntime(
        config, AgentSettings(timeout_seconds=1), transport=httpx.MockTransport(slow)
    )
    app = create_app()
    app.state.agent_runtime = runtime
    with TestClient(app) as client:
        response = client.post("/api/v1/agent/invoke", json={"message": "等待"})
    assert response.status_code == 504
    assert response.json()["error"]["code"] == "agent_timeout"
    assert cancelled == [True]


def test_provider_error_is_sanitized_without_retries() -> None:
    requests: list[httpx.Request] = []

    def handle(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(401, json={"error": {"message": "private-provider-detail"}})

    app = create_app()
    app.state.agent_runtime = runtime_for(handle)
    with TestClient(app) as client:
        response = client.post("/api/v1/agent/invoke", json={"message": "你好"})
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "model_unavailable"
    assert "private-provider-detail" not in response.text
    assert len(requests) == 1


def test_empty_model_response_is_failure() -> None:
    app = create_app()
    app.state.agent_runtime = runtime_for(lambda request: completion(" "))
    with TestClient(app) as client:
        response = client.post("/api/v1/agent/invoke", json={"message": "你好"})
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "empty_response"


@pytest.mark.parametrize(
    "payload", [{"message": " "}, {"message": "a" * 16001}, {"message": "hi", "tools": ["execute"]}]
)
def test_api_rejects_invalid_input(payload: dict[str, Any]) -> None:
    app = create_app()
    app.state.agent_runtime = runtime_for(lambda request: pytest.fail("No model call expected"))
    with TestClient(app) as client:
        response = client.post("/api/v1/agent/invoke", json=payload)
    assert response.status_code == 422


def test_missing_model_configuration_keeps_health_working(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in os.environ:
        if key.upper().startswith("EAP_MODEL_"):
            monkeypatch.delenv(key)
    with TestClient(create_app()) as client:
        assert client.get("/api/v1/health").status_code == 200
        response = client.post("/api/v1/agent/invoke", json={"message": "你好"})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "model_not_configured"


def test_development_endpoint_is_absent_in_production(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("EAP_ENVIRONMENT", "prod")
    get_settings.cache_clear()
    try:
        with TestClient(create_app()) as client:
            assert client.post("/api/v1/agent/invoke", json={"message": "你好"}).status_code == 404
    finally:
        get_settings.cache_clear()


def test_production_chat_enabled_registers_runtime_routes_without_docs_or_dev_invoke(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("EAP_ENVIRONMENT", "prod")
    monkeypatch.setenv("EAP_CHAT_ENABLED", "true")
    get_settings.cache_clear()
    try:
        app = create_app()
        paths = {
            getattr(route, "path", "")
            for item in app.routes
            for route in getattr(getattr(item, "original_router", None), "routes", [item])
        }
        assert app.docs_url is None
        assert app.openapi_url is None
        assert "/api/v1/agent/invoke" not in paths
        assert "/api/v1/auth/login" in paths
        assert "/api/v1/sessions" in paths
        assert "/api/v1/desktop/release" in paths
        assert "/api/v1/desktop/download/windows" in paths
    finally:
        get_settings.cache_clear()


def test_bound_skill_is_disclosed_and_read_on_demand_without_host_access() -> None:
    documents = {
        "/skills/procedure/SKILL.md": "---\nname: procedure\ndescription: A test procedure\n---\n"
        "Read references/value.txt when needed.",
        "/skills/procedure/references/value.txt": "reference-value-7291",
    }
    calls: list[dict[str, Any]] = []

    def handle(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        calls.append(payload)
        assert {tool["function"]["name"] for tool in payload["tools"]} == {"read_file"}
        if len(calls) <= 2:
            path = list(documents)[len(calls) - 1]
            assert "reference-value-7291" not in json.dumps(payload)
            response = completion("", forbidden_tool=True).json()
            response["choices"][0]["message"]["tool_calls"][0]["function"]["arguments"] = (
                json.dumps({"file_path": path})
            )
            return httpx.Response(200, json=response)
        assert "reference-value-7291" in json.dumps(payload)
        return completion("已读取锁定资料")

    async def run() -> None:
        config = ModelSettings.model_validate(
            {"base_url": "https://api.deepseek.com", "name": "test", "api_key": "test-only"}
        )
        runtime = AgentRuntime(
            config, skill_documents=documents, transport=httpx.MockTransport(handle)
        )
        try:
            assert (await runtime.invoke("读取资料")).reply == "已读取锁定资料"
        finally:
            await runtime.aclose()

    asyncio.run(run())
    assert len(calls) == 3


def test_emergency_disable_is_checked_after_model_and_before_tool() -> None:
    disabled = False

    async def guard() -> None:
        if disabled:
            raise ControlError(409, "skill_disabled", "Skill 已禁用")

    def handle(request: httpx.Request) -> httpx.Response:
        nonlocal disabled
        disabled = True
        return completion("", forbidden_tool=True)

    async def run() -> None:
        config = ModelSettings.model_validate(
            {"base_url": "https://api.deepseek.com", "name": "test", "api_key": "test-only"}
        )
        runtime = AgentRuntime(
            config,
            skill_documents={"/private/test.txt": "must-never-be-read"},
            guard=guard,
            transport=httpx.MockTransport(handle),
        )
        try:
            with pytest.raises(ControlError, match="skill_disabled"):
                await runtime.invoke("读取资料")
        finally:
            await runtime.aclose()

    asyncio.run(run())
