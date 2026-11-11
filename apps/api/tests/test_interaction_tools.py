"""Interaction contracts through the real harness with an offline model transport."""

import asyncio
import json
from typing import Any

import httpx
import pytest
from langchain_core.tools import tool
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import interrupt
from pydantic import ValidationError

from eap_api.agent_runtime import AgentPaused, AgentRuntime
from eap_api.control_errors import ControlError
from eap_api.control_tools import builtin_spec
from eap_api.events import event_sink
from eap_api.interaction_contract import (
    AskUserQuestionInput,
    QuestionAnswer,
    TodoListInput,
    interaction_tools,
)
from eap_api.model_config import ModelSettings
from eap_api.run_store import tool_event_data
from eap_api.tools import calculator
from eap_api.web_contract import web_previews

QUESTIONS: list[dict[str, Any]] = [
    {
        "id": "format",
        "header": "输出格式",
        "question": "需要哪种格式？",
        "options": [
            {"label": "表格", "description": "便于比较"},
            {"label": "文字", "description": "便于阅读"},
        ],
    },
]


def model_settings() -> ModelSettings:
    return ModelSettings.model_validate(
        {
            "base_url": "https://api.openai.com/v1",
            "provider": "openai-compatible",
            "name": "interaction-offline",
            "api_key": "offline-test-only",
        }
    )


def tool_transport(
    calls: list[tuple[str, dict[str, Any]]], payloads: list[dict[str, Any]]
) -> httpx.MockTransport:
    def handle(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        payloads.append(payload)
        after = any(item["role"] == "tool" for item in payload["messages"])
        delta = (
            {"content": "已处理用户输入。"}
            if after
            else {
                "tool_calls": [
                    {
                        "index": index,
                        "id": f"interaction-{index}",
                        "type": "function",
                        "function": {
                            "name": name,
                            "arguments": json.dumps(args, ensure_ascii=False),
                        },
                    }
                    for index, (name, args) in enumerate(calls)
                ]
            }
        )
        chunks = [
            {
                "id": "after" if after else "before",
                "object": "chat.completion.chunk",
                "created": 0,
                "model": "interaction-offline",
                "choices": [{"index": 0, "delta": part, "finish_reason": finish}],
            }
            for part, finish in [(delta, None), ({}, "stop" if after else "tool_calls")]
        ]
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            text="".join("data: " + json.dumps(chunk) + "\n\n" for chunk in chunks)
            + "data: [DONE]\n\n",
        )

    return httpx.MockTransport(handle)


@pytest.mark.parametrize(
    "todos",
    [
        [{"content": "a", "status": "in_progress"}, {"content": "b", "status": "in_progress"}],
        [{"content": "a", "status": "unknown"}],
        [{"content": " ", "status": "pending"}],
        [{"content": "a" * 301, "status": "pending"}],
        [{"content": "a", "status": "pending", "private": "x"}],
        [{"content": "a", "status": "pending"}] * 31,
    ],
)
def test_todo_bounds(todos: object) -> None:
    with pytest.raises(ValidationError):
        TodoListInput.model_validate({"todos": todos})


@pytest.mark.parametrize(
    "change",
    [
        {"questions": []},
        {"questions": QUESTIONS * 2},
        {"questions": QUESTIONS * 4},
        {"questions": [{**QUESTIONS[0], "id": "invalid id"}]},
        {"questions": [{**QUESTIONS[0], "question": "a" * 1001}]},
        {"questions": [{**QUESTIONS[0], "options": QUESTIONS[0]["options"][:1]}]},
        {"questions": [{**QUESTIONS[0], "options": QUESTIONS[0]["options"] * 3}]},
        {"questions": [{**QUESTIONS[0], "multi_select": True}]},
    ],
)
def test_question_schema_rejects_invalid_inputs(change: object) -> None:
    with pytest.raises(ValidationError):
        AskUserQuestionInput.model_validate(change)


@pytest.mark.parametrize(
    "answers",
    [
        {"format": []},
        {"format": True},
        {"format": 2},
        {"format": " "},
        {"format": "x" * 2001},
        {"unknown id": "x"},
    ],
)
def test_answers_are_bounded_nonblank_strings(answers: object) -> None:
    with pytest.raises(ValidationError):
        QuestionAnswer.model_validate({"answers": answers})


def test_answer_trim_and_cancel_contract() -> None:
    assert QuestionAnswer(answers={"format": " 自定义内容 "}).answers == {"format": "自定义内容"}
    assert QuestionAnswer(answers={}, cancelled=True).cancelled
    with pytest.raises(ValidationError):
        QuestionAnswer(answers={"format": "表格"}, cancelled=True)


def test_code_contracts_publish_effects_and_output_schemas() -> None:
    specs = {tool.name: builtin_spec(tool) for tool in interaction_tools()}
    assert specs["write_todos"].effect == "session_state"
    assert specs["ask_user_question"].effect == "user_input"
    for spec in specs.values():
        assert spec.contract.startswith("code:") and not spec.read_only
        assert spec.output_schema is not None
        assert "runtime" not in spec.input_schema["properties"]


def test_thirty_todos_persist_in_checkpoint_and_complete_rendering_result() -> None:
    async def check() -> None:
        todos = [{"content": f"任务{n}" + "长内容" * 80, "status": "pending"} for n in range(30)]
        events: list[tuple[str, dict[str, Any]]] = []
        payloads: list[dict[str, Any]] = []
        saver = InMemorySaver()

        async def sink(kind: str, data: dict[str, Any]) -> None:
            events.append((kind, tool_event_data(kind, data) if kind.startswith("tool.") else data))

        runtime = AgentRuntime(
            model_settings(),
            tools=interaction_tools()[:1],
            checkpointer=saver,
            transport=tool_transport([("write_todos", {"todos": todos})], payloads),
        )
        token = event_sink.set(sink)
        try:
            await runtime.invoke("规划任务", thread_id="todo-thread", stream=True)
            saved = await saver.aget_tuple({"configurable": {"thread_id": "todo-thread"}})
            assert saved is not None and saved.checkpoint["channel_values"]["todos"] == todos
            completed = [data for kind, data in events if kind == "tool.completed"]
            assert completed[0]["result"] == {"todos": todos}
            assert len(completed[0]["summary"]) <= 2000
            assert all(
                "write_todos" in [tool["function"]["name"] for tool in p["tools"]] for p in payloads
            )
        finally:
            event_sink.reset(token)
            await runtime.aclose()

    asyncio.run(check())


@pytest.mark.parametrize("cancelled", [False, True])
def test_question_interrupt_commits_and_resumes_without_repeating_model_call(
    cancelled: bool,
) -> None:
    async def check() -> None:
        requests: list[dict[str, Any]] = []
        events: list[tuple[str, dict[str, Any]]] = []
        calls = 0

        async def ask(call_id: str, questions: list[dict[str, Any]]) -> dict[str, Any]:
            nonlocal calls
            calls += 1
            assert call_id == "interaction-0" and questions == QUESTIONS
            interrupt({"question_id": "question-test"})
            return {
                "question_id": "question-test",
                "run_id": "run-test",
                "status": "cancelled" if cancelled else "answered",
                "answers": {} if cancelled else {"format": "表格"},
            }

        async def sink(kind: str, data: dict[str, Any]) -> None:
            events.append((kind, data))

        runtime = AgentRuntime(
            model_settings(),
            tools=interaction_tools(ask)[1:],
            checkpointer=InMemorySaver(),
            transport=tool_transport([("ask_user_question", {"questions": QUESTIONS})], requests),
        )
        token = event_sink.set(sink)
        try:
            with pytest.raises(AgentPaused):
                await runtime.invoke("选择格式", thread_id="question-thread", stream=True)
            assert len(requests) == 1 and not any(kind == "tool.completed" for kind, _ in events)
            result = await runtime.invoke(
                "选择格式", thread_id="question-thread", stream=True, resume=True
            )
            assert result.reply == "已处理用户输入。" and len(requests) == 2 and calls == 2
            completed = [data for kind, data in events if kind == "tool.completed"]
            assert len(completed) == 1
            assert completed[0]["result"]["status"] == ("cancelled" if cancelled else "answered")
            tool_result = json.loads(
                next(m["content"] for m in requests[-1]["messages"] if m["role"] == "tool")
            )
            assert tool_result == completed[0]["result"]
        finally:
            event_sink.reset(token)
            await runtime.aclose()

    asyncio.run(check())


def test_mixed_question_batch_executes_no_siblings() -> None:
    async def check() -> None:
        called: list[str] = []
        saver = InMemorySaver()
        requests: list[dict[str, Any]] = []

        async def ask(call_id: str, questions: list[dict[str, Any]]) -> dict[str, Any]:
            called.append(call_id)
            raise AssertionError("mixed question executed")

        runtime = AgentRuntime(
            model_settings(),
            tools=[*interaction_tools(ask), calculator],
            checkpointer=saver,
            transport=tool_transport(
                [
                    ("ask_user_question", {"questions": QUESTIONS}),
                    ("write_todos", {"todos": [{"content": "不要执行", "status": "pending"}]}),
                    ("calculator", {"expression": "1+1"}),
                ],
                requests,
            ),
        )
        try:
            await runtime.invoke("混合调用", thread_id="mixed", stream=True)
            assert called == []
            saved = await saver.aget_tuple({"configurable": {"thread_id": "mixed"}})
            assert saved is not None and saved.checkpoint["channel_values"]["todos"] == []
            results = [m for m in requests[-1]["messages"] if m["role"] == "tool"]
            assert len(results) == 3 and all(m["content"] == "提问必须单独调用。" for m in results)
        finally:
            await runtime.aclose()

    asyncio.run(check())


def test_web_preview_payload_survives_runtime_and_persistence_revalidation() -> None:
    async def check() -> None:
        page = {
            "url": "https://docs.example.com/help",
            "content": "完整正文" * 1200,
            "sources": [{"url": "https://docs.example.com/help", "title": "帮助"}],
        }

        @tool
        async def web_fetch(url: str) -> str:
            """Return an offline public webpage fixture."""
            return json.dumps(page, ensure_ascii=False)

        receipts: list[dict[str, Any]] = []

        async def sink(kind: str, data: dict[str, Any]) -> None:
            if kind == "tool.completed":
                receipts.append(tool_event_data(kind, data))

        runtime = AgentRuntime(
            model_settings(),
            tools=[web_fetch],
            transport=tool_transport([("web_fetch", {"url": page["url"]})], []),
        )
        token = event_sink.set(sink)
        try:
            await runtime.invoke("读取网页", stream=True)
            assert receipts[0]["web_previews"] == web_previews("web_fetch", json.dumps(page))
            assert len(receipts[0]["web_previews"][0]["content"]) > 2000
            assert tool_event_data("tool.failed", receipts[0]).get("web_previews") is None
            assert (
                tool_event_data("tool.completed", {**receipts[0], "name": "calculator"}).get(
                    "web_previews"
                )
                is None
            )
        finally:
            event_sink.reset(token)
            await runtime.aclose()

    asyncio.run(check())


def test_parallel_todo_replacements_are_rejected_by_upstream_middleware() -> None:
    async def check() -> None:
        saver = InMemorySaver()
        requests: list[dict[str, Any]] = []
        runtime = AgentRuntime(
            model_settings(),
            tools=interaction_tools()[:1],
            checkpointer=saver,
            transport=tool_transport(
                [
                    ("write_todos", {"todos": [{"content": f"任务-{n}", "status": "pending"}]})
                    for n in range(2)
                ],
                requests,
            ),
        )
        try:
            await runtime.invoke("并行覆盖", thread_id="parallel-todos", stream=True)
            saved = await saver.aget_tuple({"configurable": {"thread_id": "parallel-todos"}})
            assert saved is not None and saved.checkpoint["channel_values"]["todos"] == []
            assert all(
                "never be called multiple times" in m["content"]
                for m in requests[-1]["messages"]
                if m["role"] == "tool"
            )
        finally:
            await runtime.aclose()

    asyncio.run(check())


def test_question_replay_rechecks_live_permissions() -> None:
    async def check() -> None:
        revoked = False
        resumed = False

        async def guard() -> None:
            if revoked:
                raise ControlError(403, "resource_forbidden", "工具权限已撤销。")

        async def ask(_call_id: str, _questions: list[dict[str, Any]]) -> dict[str, Any]:
            nonlocal resumed
            interrupt({"question_id": "question-test"})
            resumed = True
            return {
                "question_id": "question-test",
                "run_id": "run-test",
                "status": "answered",
                "answers": {"format": "表格"},
            }

        requests: list[dict[str, Any]] = []
        runtime = AgentRuntime(
            model_settings(),
            tools=interaction_tools(ask)[1:],
            guard=guard,
            checkpointer=InMemorySaver(),
            transport=tool_transport([("ask_user_question", {"questions": QUESTIONS})], requests),
        )
        try:
            with pytest.raises(AgentPaused):
                await runtime.invoke("提问", thread_id="revoked", stream=True)
            revoked = True
            with pytest.raises(ControlError, match="resource_forbidden"):
                await runtime.invoke("提问", thread_id="revoked", stream=True, resume=True)
            assert not resumed and len(requests) == 1
        finally:
            await runtime.aclose()

    asyncio.run(check())
