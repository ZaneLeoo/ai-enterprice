import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from langchain_core.messages import ToolMessage
from langgraph.prebuilt.tool_node import ToolCallRequest

from eap_api.agent_runtime import (
    AgentRunError,
    AgentRuntime,
    AllowedToolsMiddleware,
    redact_tool_error_json,
)
from eap_api.events import event_sink
from eap_api.model_config import ModelSettings
from eap_api.tools import calculator


@pytest.mark.parametrize("finish_reason", ["stop", "length"])
def test_model_sse_preserves_reasoning_and_authoritative_reply(finish_reason: str) -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        assert payload["stream"] is True
        assert any(
            "内部分析" in item["content"]
            and ("中文" in item["content"] or "禁止输出英文" in item["content"])
            and "草稿" in item["content"]
            for item in payload["messages"]
            if item["role"] == "system"
        )
        chunks = [
            {"role": "assistant", "reasoning_content": "模型"},
            {"reasoning_content": "推理"},
            {"content": "你"},
            {"content": "好"},
            {},
        ]
        body = ""
        for i, delta in enumerate(chunks):
            data = {
                "id": "test-stream",
                "object": "chat.completion.chunk",
                "created": 0,
                "model": "test-model",
                "choices": [
                    {
                        "index": 0,
                        "delta": delta,
                        "finish_reason": finish_reason if i == len(chunks) - 1 else None,
                    }
                ],
            }
            body += "data: " + json.dumps(data) + "\n\n"
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, text=body + "data: [DONE]\n\n"
        )

    async def check() -> None:
        settings = ModelSettings.model_validate(
            {"base_url": "https://api.deepseek.com", "name": "test-model", "api_key": "test-only"}
        )
        runtime = AgentRuntime(settings, transport=httpx.MockTransport(handle))
        events: list[tuple[str, dict[str, Any]]] = []

        async def sink(kind: str, data: dict[str, Any]) -> None:
            events.append((kind, data))

        token = event_sink.set(sink)
        try:
            if finish_reason == "length":
                with pytest.raises(AgentRunError, match="output_limit"):
                    await runtime.invoke("你好", stream=True)
                assert all(kind != "message.completed" for kind, _ in events)
            else:
                result = await runtime.invoke("你好", stream=True)
                assert result.reply == "你好"
                assert events[-1][0] == "message.completed"
                assert events[-1][1]["text"] == "你好"
                text_events = [
                    data for kind, data in events if kind in {"message.delta", "message.completed"}
                ]
                assert events[-1][1]["part_id"] == text_events[-2]["part_id"]
            assert (
                "".join(item["text"] for kind, item in events if kind == "message.delta") == "你好"
            )
            assert all(kind != "reasoning.delta" for kind, _ in events)
        finally:
            event_sink.reset(token)
            await runtime.aclose()

    asyncio.run(check())


def test_tool_loop_classifies_pre_tool_text_before_final_answer() -> None:
    calls = 0

    def handle(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        payload = json.loads(request.content)
        assert payload["stream"] is True
        if calls == 1:
            deltas: list[dict[str, Any]] = [
                {"role": "assistant", "reasoning_content": "先核对数量。"},
                {"content": "我来计算剩余数量。"},
                {
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": "calc-stream",
                            "type": "function",
                            "function": {
                                "name": "calculator",
                                "arguments": '{"expression":"500-320"}',
                            },
                        }
                    ]
                },
            ]
            finish = "tool_calls"
        else:
            assert any(item["role"] == "tool" for item in payload["messages"])
            deltas = [
                {"role": "assistant", "reasoning_content": "根据计算结果回答。"},
                {"content": "还剩 180 件。"},
            ]
            finish = "stop"
        body = ""
        for index, delta in enumerate([*deltas, {}]):
            body += (
                "data: "
                + json.dumps(
                    {
                        "id": f"model-step-{calls}",
                        "object": "chat.completion.chunk",
                        "created": 0,
                        "model": "test-model",
                        "choices": [
                            {
                                "index": 0,
                                "delta": delta,
                                "finish_reason": finish if index == len(deltas) else None,
                            }
                        ],
                    }
                )
                + "\n\n"
            )
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, text=body + "data: [DONE]\n\n"
        )

    async def check() -> None:
        registered_calculator = calculator.model_copy(
            update={"metadata": {"eap_display_name": "后台计算器"}}
        )
        runtime = AgentRuntime(
            ModelSettings.model_validate(
                {"base_url": "https://api.deepseek.com", "name": "test", "api_key": "test-only"}
            ),
            tools=[registered_calculator],
            transport=httpx.MockTransport(handle),
            ui_components=[{"id": "eap:business-action-card", "version": 2}],
        )
        events: list[tuple[str, dict[str, Any]]] = []

        async def sink(kind: str, data: dict[str, Any]) -> None:
            events.append((kind, data))

        token = event_sink.set(sink)
        try:
            result = await runtime.invoke("计划500，完成320，还剩多少？", stream=True)
            assert calls == 2
            assert result.reply == "还剩 180 件。"
            kinds = [kind for kind, _ in events]
            assert kinds.index("message.segment.completed") < kinds.index("tool.started")
            # Natural language is streamed immediately and stays in the answer;
            # it is never moved into the process block after a later tool signal.
            assert any(kind == "message.delta" for kind in kinds[: kinds.index("tool.started")])
            classified = [data for kind, data in events if kind == "message.segment.completed"]
            assert classified[0] == {
                "part_id": classified[0]["part_id"],
                "text": "先核对数量",
                "purpose": "commentary",
                "source": "reasoning_summary",
                "stage": "before_tool",
            }
            assert len(classified) == 1
            assert all(kind != "reasoning.delta" for kind, _ in events)
            assert events[-1][0] == "message.completed"
            assert events[-1][1]["part_id"] != classified[0]["part_id"]
            assert events[-1][1]["text"] == result.reply
            tool_events = [
                data
                for kind, data in events
                if kind in {"tool.completed", "tool.failed", "tool.cancelled"}
            ]
            if tool_events:
                assert all(isinstance(data["duration_ms"], int) for data in tool_events)
                assert tool_events[0]["category"] == "tool"
                assert tool_events[0]["display_name"] == "后台计算器"
                assert tool_events[0]["ui_components"] == [
                    {"id": "eap:business-action-card", "version": 2}
                ]
        finally:
            event_sink.reset(token)
            await runtime.aclose()

    asyncio.run(check())


def test_live_reasoning_summary_does_not_hold_the_final_answer() -> None:
    """A reasoning summary must not keep the answer buffered until the run ends."""

    def handle(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        assert payload["stream"] is True
        chunks = [
            {
                "role": "assistant",
                "reasoning_content": "用户要一段简洁的中文说明并按段落逐步阅读。先确认不需要调用检索或计算工具，然后直接组织并回答问题。",
            },
            {"content": "这是"},
            {"content": "逐段"},
            {"content": "回答。"},
            {},
        ]
        body = ""
        for index, delta in enumerate(chunks):
            body += (
                "data: "
                + json.dumps(
                    {
                        "id": "reasoning-then-answer",
                        "object": "chat.completion.chunk",
                        "created": 0,
                        "model": "test-model",
                        "choices": [
                            {
                                "index": 0,
                                "delta": delta,
                                "finish_reason": "stop" if index == len(chunks) - 1 else None,
                            }
                        ],
                    }
                )
                + "\n\n"
            )
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, text=body + "data: [DONE]\n\n"
        )

    async def check() -> None:
        runtime = AgentRuntime(
            ModelSettings.model_validate(
                {
                    "base_url": "https://api.deepseek.com",
                    "name": "test",
                    "api_key": "test-only",
                }
            ),
            tools=[calculator],
            transport=httpx.MockTransport(handle),
        )
        events: list[tuple[str, dict[str, Any]]] = []

        async def sink(kind: str, data: dict[str, Any]) -> None:
            events.append((kind, data))

        token = event_sink.set(sink)
        try:
            result = await runtime.invoke("写一段说明", stream=True)
            assert result.reply == "这是逐段回答。"
            deltas = [data["text"] for kind, data in events if kind == "message.delta"]
            assert deltas == ["这是", "逐段", "回答。"]
            commentary = [data for kind, data in events if kind == "message.segment.completed"]
            assert len(commentary) == 1
            assert commentary[0]["part_id"] != events[-1][1]["part_id"]
            assert events[-1][0] == "message.completed"
        finally:
            event_sink.reset(token)
            await runtime.aclose()

    asyncio.run(check())


@pytest.mark.parametrize("provider", ["deepseek", "openai-compatible"])
def test_answer_reaches_event_sink_before_provider_continues(provider: str) -> None:
    async def check() -> None:
        first_delta = asyncio.Event()
        done = False

        class ControlledStream(httpx.AsyncByteStream):
            async def __aiter__(self) -> AsyncIterator[bytes]:
                nonlocal done
                for text in ["第一段", "第二段", "第三段"]:
                    data = {
                        "id": "live-answer",
                        "object": "chat.completion.chunk",
                        "created": 0,
                        "model": "test-model",
                        "choices": [
                            {"index": 0, "delta": {"content": text}, "finish_reason": None}
                        ],
                    }
                    yield ("data: " + json.dumps(data) + "\n\n").encode()
                    # The upstream cannot finish before the first delta is delivered.
                    await asyncio.wait_for(first_delta.wait(), timeout=2)
                done = True
                yield b'data: {"id":"live-answer","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'

        def handle(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200, headers={"content-type": "text/event-stream"}, stream=ControlledStream()
            )

        runtime = AgentRuntime(
            ModelSettings.model_validate(
                {
                    "provider": provider,
                    "base_url": "https://api.deepseek.com"
                    if provider == "deepseek"
                    else "https://openai.example/v1",
                    "name": "test-model",
                    "api_key": "test-only",
                }
            ),
            tools=[calculator],
            transport=httpx.MockTransport(handle),
        )
        events: list[str] = []

        async def sink(kind: str, data: dict[str, Any]) -> None:
            if kind == "message.delta":
                if not events:
                    assert not done
                events.append(data["text"])
                first_delta.set()

        token = event_sink.set(sink)
        try:
            reply = await runtime.invoke("写三段话", stream=True)
            assert events == ["第一段", "第二段", "第三段"]
            assert reply.reply == "第一段第二段第三段"
        finally:
            event_sink.reset(token)
            await runtime.aclose()

    asyncio.run(check())


def test_skill_document_tool_events_have_explicit_skill_metadata() -> None:
    async def check() -> None:
        middleware = AllowedToolsMiddleware(
            [],
            {"/skills/browser-skill/references/guide.md": "说明"},
        )
        events: list[tuple[str, dict[str, Any]]] = []

        async def sink(kind: str, data: dict[str, Any]) -> None:
            events.append((kind, data))

        async def handler(_request: ToolCallRequest) -> ToolMessage:
            return ToolMessage(content="说明", tool_call_id="skill-read")

        request = ToolCallRequest(
            tool_call={
                "name": "read_file",
                "args": {"file_path": "/skills/browser-skill/references/guide.md"},
                "id": "skill-read",
                "type": "tool_call",
            },
            tool=None,
            state={},
            runtime=None,  # type: ignore[arg-type]
        )
        token = event_sink.set(sink)
        try:
            await middleware.awrap_tool_call(request, handler)
        finally:
            event_sink.reset(token)
        assert [kind for kind, _ in events] == ["tool.started", "tool.completed"]
        for _, data in events:
            assert data["category"] == "skill"
            assert data["display_name"] == "browser-skill"
            assert data["skill_path"] == "references/guide.md"
            assert data["name"] == "read_file"

    asyncio.run(check())


def test_process_adapter_replaces_missing_or_rambling_commentary() -> None:
    assert redact_tool_error_json("正常回答", False) == ("正常回答", 0)
    cleaned, count = redact_tool_error_json(
        '工具失败：\n```json\n{"error":"invalid_expression","message":"除零"}\n```',
        True,
    )
    assert count == 1
    assert "invalid_expression" not in cleaned
    assert cleaned == "工具失败："


def test_failed_tool_json_is_removed_from_authoritative_answer() -> None:
    calls = 0

    def handle(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        payload = json.loads(request.content)
        if calls == 1:
            deltas: list[dict[str, Any]] = [
                {
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": "failed-calculation",
                            "type": "function",
                            "function": {
                                "name": "calculator",
                                "arguments": '{"expression":"1/0"}',
                            },
                        }
                    ]
                }
            ]
            finish = "tool_calls"
        else:
            assert any(item["role"] == "tool" for item in payload["messages"])
            deltas = [
                {"content": "计算器调用失败。"},
                {"content": "\n```j"},
                {"content": 'son\n{"err'},
                {"content": 'or":"invalid_expression","message":"除零"}\n```'},
            ]
            finish = "stop"
        body = ""
        for index, delta in enumerate([*deltas, {}]):
            body += (
                "data: "
                + json.dumps(
                    {
                        "id": f"failure-step-{calls}",
                        "object": "chat.completion.chunk",
                        "created": 0,
                        "model": "test-model",
                        "choices": [
                            {
                                "index": 0,
                                "delta": delta,
                                "finish_reason": finish if index == len(deltas) else None,
                            }
                        ],
                    }
                )
                + "\n\n"
            )
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, text=body + "data: [DONE]\n\n"
        )

    async def check() -> None:
        runtime = AgentRuntime(
            ModelSettings.model_validate(
                {"base_url": "https://api.deepseek.com", "name": "test", "api_key": "test-only"}
            ),
            tools=[calculator],
            transport=httpx.MockTransport(handle),
        )
        events: list[tuple[str, dict[str, Any]]] = []

        async def sink(kind: str, data: dict[str, Any]) -> None:
            events.append((kind, data))

        token = event_sink.set(sink)
        try:
            result = await runtime.invoke("计算 1/0", stream=True)
            assert "invalid_expression" not in result.reply
            assert result.reply == "计算器调用失败。"
            failures = [data for kind, data in events if kind == "tool.failed"]
            assert len(failures) == 1
            completed = [data for kind, data in events if kind == "message.completed"]
            assert completed[0]["redacted_tool_errors"] == 1
            streamed = "".join(data["text"] for kind, data in events if kind == "message.delta")
            assert "invalid_expression" not in streamed
            assert streamed.strip() == result.reply
        finally:
            event_sink.reset(token)
            await runtime.aclose()

    asyncio.run(check())
