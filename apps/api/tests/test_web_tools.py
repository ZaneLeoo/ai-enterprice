"""Search contracts, provider isolation and the actual governed tool boundary."""

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from typing import Any

import httpx
import pytest
from langchain_core.messages import ToolMessage
from langchain_core.utils.function_calling import convert_to_openai_tool
from langgraph.prebuilt.tool_node import ToolCallRequest
from pydantic import SecretStr, ValidationError

from eap_api.agent_runtime import AllowedToolsMiddleware
from eap_api.control_errors import ControlError
from eap_api.control_tools import builtin_spec
from eap_api.events import event_sink
from eap_api.model_config import ModelConfigurationError, ModelSettings
from eap_api.run_store import tool_event_data
from eap_api.tools import builtin_tools
from eap_api.web_config import WebSettings, web_settings
from eap_api.web_contract import citation_id, public_web_url, web_source_cards, web_sources
from eap_api.web_search import MAX_RESPONSE_BYTES, DeepSeekWebClient, create_web_tools

TEST_KEY = "isolated-web-provider-key"
PAGE_URL = "https://www.example.com/article"
SOURCE: dict[str, object] = {
    "source_type": "url",
    "citation_id": citation_id(PAGE_URL),
    "url": PAGE_URL,
    "title": "公开资料",
    "site_name": "Example",
    "site_icon": "https://www.example.com/favicon.ico",
    "published_at": "2026-11-11T00:00:00Z",
}


def model(base_url: str, key: str = "isolated-model-key") -> ModelSettings:
    return ModelSettings.model_validate({"base_url": base_url, "api_key": key, "name": "test"})


def result(**updates: object) -> dict[str, object]:
    return {
        "title": SOURCE["title"],
        "url": PAGE_URL,
        "snippet": "短摘要",
        "summary": "公开网页的较长摘要",
        "content": "网页正文" * 2000,
        "site_name": SOURCE["site_name"],
        "site_icon": SOURCE["site_icon"],
        "date": SOURCE["published_at"],
        "rerank_score": 2.4,
        "authority": 3,
        **updates,
    }


def client(handler: Callable[[httpx.Request], httpx.Response]) -> DeepSeekWebClient:
    return DeepSeekWebClient(
        WebSettings(api_key=SecretStr(TEST_KEY)), transport=httpx.MockTransport(handler)
    )


def test_search_and_fetch_use_provider_wire_contract_and_normalized_citations() -> None:
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        assert request.headers["authorization"] == f"Bearer {TEST_KEY}"
        assert request.url.host == "api.deepseek.com"
        if request.url.path.endswith("search"):
            assert json.loads(request.content) == {
                "query": "资料 site:example.com lang:zh",
                "count": 5,
                "need_content": False,
            }
            return httpx.Response(200, json={"results": [result(), result()]})
        assert json.loads(request.content) == {"url": PAGE_URL}
        return httpx.Response(200, json={"title": "公开资料", "content": "# 正文\n" + "文" * 3000})

    async def check() -> None:
        adapter = client(respond)
        search = json.loads(await adapter.search("资料 site:example.com lang:zh"))
        assert search["sources"] == [SOURCE]
        assert search["provider"] == "deepseek" and not search["no_results"]
        assert len(search["results"]) == 1
        assert search["results"][0]["content"] == ""
        assert search["results"][0]["relevance_score"] == 2.4
        fetched = json.loads(await adapter.fetch(PAGE_URL, 1000))
        assert len(fetched["content"]) == 1000 and fetched["content_truncated"]
        assert fetched["sources"][0]["citation_id"] == SOURCE["citation_id"]
        assert [request.url.path for request in requests] == [
            "/v1/tools/search",
            "/v1/tools/fetch",
        ]

    asyncio.run(check())


def test_search_content_is_bounded_and_empty_results_are_successful() -> None:
    async def check() -> None:
        adapter = client(lambda _: httpx.Response(200, json={"results": [result()]}))
        search = json.loads(await adapter.search("公开资料", need_content=True))
        assert len(search["results"][0]["content"]) == 4000
        assert search["results"][0]["content_truncated"]
        empty = client(lambda _: httpx.Response(200, json={"results": []}))
        payload = json.loads(await empty.search("没有匹配结果"))
        assert payload["no_results"] and payload["results"] == payload["sources"] == []

    asyncio.run(check())


def test_schema_is_stable_object_and_contains_no_credentials_or_endpoint_arguments() -> None:
    registry = {item.name: item for item in builtin_tools()}
    bound = create_web_tools(configured=WebSettings(api_key=SecretStr(TEST_KEY)))
    for item in bound:
        spec = builtin_spec(item)
        assert spec == builtin_spec(registry[item.name]) and spec.read_only
        schema = convert_to_openai_tool(item)["function"]["parameters"]
        assert schema["type"] == "object" and spec.input_schema["additionalProperties"] is False
        assert not {"oneOf", "anyOf", "$ref"} & schema.keys()
        assert TEST_KEY not in json.dumps(schema)
        assert not {"api_key", "base_url", "tenant_id", "user_id"} & schema["properties"].keys()


@pytest.mark.parametrize(
    "arguments",
    [
        {"query": " "},
        {"query": "字" * 129},
        {"query": "公开资料", "count": 11},
        {"query": "公开资料", "count": True},
        {"query": "公开资料", "need_content": "true"},
        {"query": "公开资料", "api_key": "model-supplied"},
    ],
)
def test_search_rejects_invalid_or_model_supplied_configuration(arguments: dict[str, Any]) -> None:
    calls: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, json={"results": []})

    tool = create_web_tools(
        configured=WebSettings(api_key=SecretStr(TEST_KEY)), transport=httpx.MockTransport(respond)
    )[0]
    with pytest.raises(ValidationError):
        asyncio.run(tool.ainvoke(arguments))
    assert not calls


@pytest.mark.parametrize(
    "url",
    [
        "file:///etc/passwd",
        "javascript:alert(1)",
        "http://localhost/page",
        "http://127.0.0.1/page",
        "http://127.1/page",
        "http://0177.0.0.1/page",
        "http://2130706433/page",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]/",
        "http://[::ffff:127.0.0.1]/",
        "https://internal.local/page",
        "https://host.internal/page",
        "https://intranet/page",
        "https://user:password@example.com/page",
        "https://example.com:8080/page",
        "https://example.com/?api_key=private",
        "https://example.com/?access_token=private",
        "https://example.com/\r\nHeader:value",
        "https://example.com\\@127.0.0.1/",
    ],
)
def test_private_executable_or_credential_urls_never_reach_fetch(url: str) -> None:
    calls: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, json={"title": "x", "content": "x"})

    tool = create_web_tools(
        configured=WebSettings(api_key=SecretStr(TEST_KEY)), transport=httpx.MockTransport(respond)
    )[1]
    with pytest.raises(ValidationError):
        asyncio.run(tool.ainvoke({"url": url}))
    assert not calls


def test_dedicated_key_then_official_agent_key_then_official_deployment_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    empty = WebSettings(api_key=SecretStr(""))
    dedicated = WebSettings(api_key=SecretStr(TEST_KEY))
    official = model("https://api.deepseek.com/v1")
    other = model("https://api.siliconflow.cn/v1", "other-provider-key")
    monkeypatch.setattr("eap_api.web_config.load_model_settings", lambda: official)
    assert web_settings(other, dedicated).api_key.get_secret_value() == TEST_KEY
    assert web_settings(official, empty).api_key == official.api_key
    assert web_settings(other, empty).api_key == official.api_key
    monkeypatch.setattr("eap_api.web_config.load_model_settings", lambda: other)
    for candidate in (
        other,
        model("http://api.deepseek.com"),
        model("https://api.deepseek.com:8443"),
        model("https://api.deepseek.com.example.com"),
    ):
        with pytest.raises(ControlError, match="web_not_configured"):
            web_settings(candidate, empty)

    def missing() -> ModelSettings:
        raise ModelConfigurationError(["EAP_MODEL_API_KEY"])

    monkeypatch.setattr("eap_api.web_config.load_model_settings", missing)
    with pytest.raises(ControlError, match="web_not_configured"):
        web_settings(None, empty)
    monkeypatch.setenv("EAP_WEB_API_KEY", "invalid\r\nkey")
    with pytest.raises(ControlError) as error:
        web_settings()
    assert "invalid" not in error.value.message


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (400, "web_request_rejected"),
        (401, "web_access_denied"),
        (402, "web_balance_insufficient"),
        (403, "web_access_denied"),
        (404, "web_page_unavailable"),
        (429, "web_rate_limited"),
        (500, "web_unavailable"),
        (504, "web_timeout"),
        (302, "web_unavailable"),
    ],
)
def test_provider_failures_are_sanitized_without_retries_or_redirects(
    status: int, code: str
) -> None:
    calls: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(
            status,
            json={"error": {"message": TEST_KEY}},
            headers={"location": "https://other.example.com/steal"},
        )

    with pytest.raises(ControlError) as error:
        asyncio.run(client(respond).search("公开资料"))
    assert error.value.code == code and TEST_KEY not in error.value.message
    assert len(calls) == 1


@pytest.mark.parametrize(
    "payload",
    [
        [],
        {},
        {"results": "invalid"},
        {"results": [{"url": PAGE_URL}]},
        {"results": [result(url="http://127.0.0.1/")]},
        {"results": [result(rerank_score=float("nan"))]},
    ],
)
def test_malformed_provider_results_are_not_reported_as_no_results(payload: Any) -> None:
    def respond(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=json.dumps(payload))

    with pytest.raises(ControlError, match="web_invalid_response"):
        asyncio.run(client(respond).search("公开资料"))


def test_response_limits_and_provider_credential_echo_are_safe() -> None:
    oversized = client(lambda _: httpx.Response(200, content=b"x" * (MAX_RESPONSE_BYTES + 1)))
    with pytest.raises(ControlError, match="web_invalid_response"):
        asyncio.run(oversized.search("公开资料"))
    echo = client(
        lambda _: httpx.Response(
            200,
            json={"results": [result(title=TEST_KEY, summary=TEST_KEY + " Bearer private-value")]},
        )
    )
    output = asyncio.run(echo.search("公开资料"))
    assert TEST_KEY not in output and "private-value" not in output


@pytest.mark.parametrize("error_type", [httpx.ConnectError, httpx.ReadTimeout])
def test_transport_failures_never_expose_exception_details(
    error_type: type[httpx.HTTPError],
) -> None:
    def respond(_: httpx.Request) -> httpx.Response:
        raise error_type(TEST_KEY)

    with pytest.raises(ControlError) as error:
        asyncio.run(client(respond).search("公开资料"))
    assert error.value.code == (
        "web_timeout" if error_type is httpx.ReadTimeout else "web_unavailable"
    )
    assert TEST_KEY not in error.value.message


def test_total_provider_deadline_closes_a_stalled_response_body() -> None:
    closed = False

    class Body(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            yield b'{"results":['
            await asyncio.Event().wait()

        async def aclose(self) -> None:
            nonlocal closed
            closed = True

    adapter = DeepSeekWebClient(
        WebSettings(api_key=SecretStr(TEST_KEY), timeout_seconds=1),
        transport=httpx.MockTransport(lambda _: httpx.Response(200, stream=Body())),
    )
    with pytest.raises(ControlError, match="web_timeout"):
        asyncio.run(adapter.search("公开资料"))
    assert closed


@pytest.mark.parametrize(
    "payload", [{}, {"title": "标题", "content": ""}, {"title": None, "content": "正文"}]
)
def test_fetch_rejects_missing_or_unreadable_content(payload: dict[str, Any]) -> None:
    adapter = client(lambda _: httpx.Response(200, json=payload))
    with pytest.raises(ControlError, match="web_invalid_response"):
        asyncio.run(adapter.fetch(PAGE_URL))


def test_fetch_without_a_title_uses_the_actual_domain() -> None:
    adapter = client(lambda _: httpx.Response(200, json={"title": "  ", "content": "# 正文"}))
    payload = json.loads(asyncio.run(adapter.fetch(PAGE_URL)))
    assert payload["title"] == payload["sources"][0]["title"] == "www.example.com"


def test_web_citations_are_deduplicated_separate_from_kb_and_only_on_success() -> None:
    raw = {**SOURCE, "content": "never-persist", "api_key": TEST_KEY}
    assert web_source_cards([raw, raw, {**raw, "url": "javascript:alert(1)"}]) == [SOURCE]
    assert web_sources("web_search", json.dumps({"sources": [raw]})) == [SOURCE]
    assert web_sources("web_fetch", json.dumps({"sources": [raw]})) == [SOURCE]
    for kind, name in (
        ("tool.failed", "web_search"),
        ("tool.cancelled", "web_fetch"),
        ("tool.completed", "calculator"),
        ("tool.completed", "knowledge_search"),
    ):
        assert "sources" not in tool_event_data(kind, {"name": name, "sources": [raw]})
    for name in ("web_search", "web_fetch"):
        event = tool_event_data("tool.completed", {"name": name, "sources": [raw]})
        assert event["sources"] == [SOURCE]
    many = [{**SOURCE, "url": f"https://example.com/{index}"} for index in range(30)]
    assert len(web_source_cards(many)) == 20
    assert public_web_url(PAGE_URL) == PAGE_URL


@pytest.mark.parametrize("mode", ["success", "revoked", "denied", "failed", "cancelled", "timeout"])
def test_governed_tool_events_keep_sources_and_close_each_terminal_once(mode: str) -> None:
    async def check() -> None:
        requests: list[httpx.Request] = []
        events: list[tuple[str, dict[str, Any]]] = []
        entered = asyncio.Event()
        stopped = asyncio.Event()

        async def respond(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            entered.set()
            if mode in ("cancelled", "timeout"):
                try:
                    await asyncio.Event().wait()
                finally:
                    stopped.set()
            return httpx.Response(
                401 if mode == "failed" else 200,
                json={"results": [result(summary="摘要" * 2000)]},
            )

        async def guard() -> None:
            if mode == "revoked":
                raise ControlError(403, "resource_forbidden", "已撤销工具权限。")

        async def sink(kind: str, data: dict[str, Any]) -> None:
            events.append((kind, tool_event_data(kind, data)))

        async def timeout() -> float:
            return 0.02 if mode == "timeout" else 15

        web_tool = create_web_tools(
            configured=WebSettings(api_key=SecretStr(TEST_KEY)),
            transport=httpx.MockTransport(respond),
        )[0]
        middleware = AllowedToolsMiddleware(
            [] if mode == "denied" else [web_tool], guard=guard, tool_timeout=timeout
        )
        request = ToolCallRequest(
            tool_call={"name": "web_search", "args": {"query": "公开资料"}, "id": "web-call"},
            tool=web_tool,
            state={},
            runtime=None,  # type: ignore[arg-type]
        )

        async def handler(call: ToolCallRequest) -> ToolMessage:
            return ToolMessage(
                content=await web_tool.ainvoke(call.tool_call["args"]), tool_call_id="web-call"
            )

        token = event_sink.set(sink)
        try:
            task = asyncio.create_task(middleware.awrap_tool_call(request, handler))
            if mode == "cancelled":
                await asyncio.wait_for(entered.wait(), 1)
                task.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await task
            else:
                await task
        finally:
            event_sink.reset(token)
        if mode == "denied":
            assert not events and not requests
            return
        terminal = [(kind, data) for kind, data in events if kind != "tool.started"]
        assert len(terminal) == 1
        kind, data = terminal[0]
        assert data["display_name"] == "网络搜索" and data["category"] == "tool"
        assert data["duration_ms"] >= 0 and data["tool_call_id"] == "web-call"
        if mode == "success":
            assert kind == "tool.completed" and data["sources"] == [SOURCE]
            assert len(data["summary"]) <= 2000
        else:
            assert "sources" not in data
            assert kind == ("tool.cancelled" if mode == "cancelled" else "tool.failed")
            if mode == "revoked":
                assert not requests and data["error_code"] == "resource_forbidden"
            if mode == "failed":
                assert data["error_code"] == "web_access_denied"
            if mode == "timeout":
                assert data["error_code"] == "tool_timeout"
        if mode in ("cancelled", "timeout"):
            assert stopped.is_set()

    asyncio.run(check())
