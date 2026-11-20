"""Unit tests for desktop local workspace broker, atomic tools and Vision injection."""

from __future__ import annotations

import asyncio
import json
from typing import Any, Self, cast
from uuid import uuid4

import httpx
import pytest
from redis.asyncio import Redis

from eap_api.agent_runtime import AgentRuntime, AgentSettings
from eap_api.control_errors import ControlError
from eap_api.control_tools import BUILTIN_CONTRACTS, BUILTIN_LABELS, builtin_spec
from eap_api.events import event_sink
from eap_api.model_config import ModelSettings
from eap_api.run_store import tool_event_data
from eap_api.store import Identity
from eap_api.tools import builtin_tools
from eap_api.workspace import (
    WORKSPACE_TOOL_ID,
    WORKSPACE_TOOL_NAMES,
    WorkspaceBroker,
    WorkspaceFileChange,
    WorkspaceOutcome,
    WorkspaceResult,
    workspace_change_slot,
    workspace_runtime_tools,
)


class FakeRedis:
    """Minimal async Redis test double supporting keys, lists, pipelines and BLPOP."""

    def __init__(self) -> None:
        self.kv: dict[str, bytes] = {}
        self.lists: dict[str, list[bytes]] = {}
        self.events: dict[str, asyncio.Event] = {}

    def _event(self, key: str) -> asyncio.Event:
        return self.events.setdefault(key, asyncio.Event())

    async def set(
        self, key: str, value: str | bytes, *, ex: int | None = None, nx: bool = False
    ) -> bool:
        _ = ex
        if nx and key in self.kv:
            return False
        self.kv[key] = value.encode() if isinstance(value, str) else value
        return True

    async def get(self, key: str) -> bytes | None:
        return self.kv.get(key)

    async def getdel(self, key: str) -> bytes | None:
        return self.kv.pop(key, None)

    async def exists(self, key: str) -> int:
        return 1 if key in self.kv else 0

    async def delete(self, *keys: str) -> int:
        removed = 0
        for key in keys:
            if key in self.kv:
                del self.kv[key]
                removed += 1
            if key in self.lists:
                del self.lists[key]
                removed += 1
        return removed

    async def expire(self, key: str, seconds: int) -> bool:
        _ = (key, seconds)
        return True

    async def rpush(self, key: str, value: str | bytes) -> int:
        raw = value.encode() if isinstance(value, str) else value
        bucket = self.lists.setdefault(key, [])
        bucket.append(raw)
        self._event(key).set()
        return len(bucket)

    async def lpop(self, key: str) -> bytes | None:
        bucket = self.lists.get(key)
        if not bucket:
            return None
        item = bucket.pop(0)
        if not bucket:
            self._event(key).clear()
        return item

    async def blpop(self, keys: list[str], timeout: float = 0) -> tuple[bytes, bytes] | None:
        key = keys[0]
        item = await self.lpop(key)
        if item is not None:
            return key.encode(), item
        wait_for = 0.05 if timeout > 0 else 0.01
        try:
            await asyncio.wait_for(self._event(key).wait(), timeout=wait_for)
        except TimeoutError:
            return None
        item = await self.lpop(key)
        return (key.encode(), item) if item is not None else None

    def pipeline(self, transaction: bool = True) -> _FakePipeline:
        _ = transaction
        return _FakePipeline(self)

    async def aclose(self) -> None:
        return None


class _FakePipeline:
    def __init__(self, redis: FakeRedis) -> None:
        self.redis = redis
        self.ops: list[tuple[str, tuple[Any, ...], dict[str, Any]]] = []

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(self, *args: object) -> None:
        return None

    def set(self, *args: Any, **kwargs: Any) -> _FakePipeline:
        self.ops.append(("set", args, kwargs))
        return self

    def rpush(self, *args: Any, **kwargs: Any) -> _FakePipeline:
        self.ops.append(("rpush", args, kwargs))
        return self

    def expire(self, *args: Any, **kwargs: Any) -> _FakePipeline:
        self.ops.append(("expire", args, kwargs))
        return self

    async def execute(self) -> list[Any]:
        results: list[Any] = []
        for name, args, kwargs in self.ops:
            results.append(await getattr(self.redis, name)(*args, **kwargs))
        self.ops.clear()
        return results


def test_single_catalog_tool_registered_for_admin() -> None:
    registry = {item.name: item for item in builtin_tools()}
    assert "local_workspace" in registry
    assert BUILTIN_LABELS["local_workspace"] == "本地工作区"
    assert BUILTIN_CONTRACTS["local_workspace"] == "workspace:1"
    spec = builtin_spec(registry["local_workspace"])
    assert spec.contract == "workspace:1"
    for runtime_name in WORKSPACE_TOOL_NAMES:
        assert runtime_name not in registry
        assert runtime_name in BUILTIN_LABELS


def test_workspace_result_validates_image_data_url() -> None:
    secret = "s" * 44
    valid = WorkspaceResult(
        secret=secret,
        success=True,
        text="ok",
        image_data_url="data:image/png;base64,iVBORw0KGgo=",
    )
    assert valid.image_data_url is not None
    with pytest.raises(ValueError):
        WorkspaceResult(
            secret=secret,
            success=True,
            text="bad",
            image_data_url="data:image/svg+xml;base64,PHN2Zz4=",
        )


def test_broker_execute_claim_heartbeat_and_complete() -> None:
    async def run() -> None:
        redis = FakeRedis()
        broker = WorkspaceBroker(cast(Redis, redis))
        identity = Identity("t1", "u1")
        workspace_id = str(uuid4())
        session_id = str(uuid4())
        secret = "x" * 48

        await broker.register(identity, workspace_id, session_id, secret)
        with pytest.raises(ControlError) as dup:
            await broker.register(identity, workspace_id, session_id, secret)
        assert dup.value.code == "workspace_already_registered"

        async def desktop_worker() -> None:
            task = await broker.claim(identity, workspace_id, secret, wait_seconds=5)
            assert task is not None
            assert task.operation == "edit"
            assert task.old_text == "old"
            assert task.new_text == "new"
            checked = await broker.heartbeat(identity, workspace_id, str(task.task_id), secret)
            assert checked.task_id == task.task_id
            await broker.complete(
                identity,
                workspace_id,
                str(task.task_id),
                WorkspaceResult(
                    secret=secret,
                    success=True,
                    text="已编辑 notes.md",
                    change=WorkspaceFileChange(
                        path="notes.md",
                        action="edited",
                        diff="- old\n+ new",
                        bytes=12,
                    ),
                ),
            )

        worker = asyncio.create_task(desktop_worker())
        outcome = await broker.execute(
            identity,
            workspace_id,
            session_id,
            "run-1",
            "edit",
            "notes.md",
            old_text="old",
            new_text="new",
        )
        await worker
        assert outcome.text == "已编辑 notes.md"
        assert outcome.change == {
            "path": "notes.md",
            "action": "edited",
            "diff": "- old\n+ new",
            "bytes": 12,
        }

        await broker.release(identity, workspace_id, secret)
        with pytest.raises(ControlError) as offline:
            await broker.require(identity, workspace_id, session_id)
        assert offline.value.code == "workspace_offline"

    asyncio.run(run())


def test_broker_rejects_image_when_vision_disabled() -> None:
    async def run() -> None:
        redis = FakeRedis()
        broker = WorkspaceBroker(cast(Redis, redis))
        identity = Identity("t1", "u1")
        workspace_id = str(uuid4())
        session_id = str(uuid4())
        secret = "y" * 48
        await broker.register(identity, workspace_id, session_id, secret)

        exec_task = asyncio.create_task(
            broker.execute(
                identity,
                workspace_id,
                session_id,
                "run-2",
                "read",
                "chart.png",
                allow_vision=False,
            )
        )
        await asyncio.sleep(0.02)
        task = await broker.claim(identity, workspace_id, secret, wait_seconds=2)
        assert task is not None
        assert task.allow_vision is False
        with pytest.raises(ControlError) as err:
            await broker.complete(
                identity,
                workspace_id,
                str(task.task_id),
                WorkspaceResult(
                    secret=secret,
                    success=True,
                    text="chart",
                    image_data_url="data:image/png;base64,AAAA",
                ),
            )
        assert err.value.code == "model_vision_required"
        await broker.complete(
            identity,
            workspace_id,
            str(task.task_id),
            WorkspaceResult(secret=secret, success=False, text="当前模型不支持图片输入"),
        )
        with pytest.raises(ControlError) as rejected:
            await exec_task
        assert rejected.value.code == "workspace_operation_rejected"

    asyncio.run(run())


def test_runtime_tools_expand_five_atomic_tools_and_record_change() -> None:
    async def run() -> None:
        calls: list[tuple[str, str, dict[str, Any]]] = []
        images: list[tuple[str, str]] = []

        async def fake_execute(op: str, path: str, **kwargs: Any) -> WorkspaceOutcome:
            calls.append((op, path, kwargs))
            if op == "read":
                return WorkspaceOutcome(
                    text="已加载图片 diagram.png (800x600)",
                    image_data_url="data:image/png;base64,AAAA",
                )
            if op == "edit":
                return WorkspaceOutcome(
                    text="已编辑 a.md",
                    change={"path": "a.md", "action": "edited", "diff": "- a\n+ b", "bytes": 4},
                )
            return WorkspaceOutcome(text="ok")

        tools = workspace_runtime_tools(
            fake_execute,
            tool_version=2,
            allow_vision=True,
            on_image=lambda p, u: images.append((p, u)),
        )
        by_name = {item.name: item for item in tools}
        assert set(by_name) == WORKSPACE_TOOL_NAMES
        for item in tools:
            assert item.metadata is not None
            assert item.metadata["eap_tool_id"] == WORKSPACE_TOOL_ID
            assert item.metadata["eap_tool_version"] == 2

        read_text = await by_name["workspace_read"].ainvoke({"path": "diagram.png"})
        assert "diagram.png" in read_text
        assert images == [("diagram.png", "data:image/png;base64,AAAA")]

        slot: dict[str, Any] = {}
        token = workspace_change_slot.set(slot)
        try:
            await by_name["workspace_edit"].ainvoke(
                {"path": "a.md", "old_text": "a", "new_text": "b"}
            )
        finally:
            workspace_change_slot.reset(token)
        assert slot["change"]["path"] == "a.md"
        assert slot["change"]["action"] == "edited"

        with pytest.raises(ControlError) as missing_content:
            await by_name["workspace_write"].ainvoke({"path": "b.md", "action": "write"})
        assert missing_content.value.code == "workspace_invalid_content"

    asyncio.run(run())


def test_runtime_injects_vision_human_message_and_emits_workspace_change() -> None:
    payloads: list[dict[str, Any]] = []
    emitted: list[tuple[str, dict[str, Any]]] = []
    step = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal step
        body = json.loads(request.content.decode())
        payloads.append(body)
        step += 1
        if step == 1:
            return httpx.Response(
                200,
                json={
                    "id": "cmpl-1",
                    "object": "chat.completion",
                    "created": 1,
                    "model": "vision-model",
                    "choices": [
                        {
                            "index": 0,
                            "finish_reason": "tool_calls",
                            "message": {
                                "role": "assistant",
                                "content": "",
                                "tool_calls": [
                                    {
                                        "id": "call-read-img",
                                        "type": "function",
                                        "function": {
                                            "name": "workspace_read",
                                            "arguments": json.dumps({"path": "demo.png"}),
                                        },
                                    }
                                ],
                            },
                        }
                    ],
                },
            )
        if step == 2:
            return httpx.Response(
                200,
                json={
                    "id": "cmpl-2",
                    "object": "chat.completion",
                    "created": 2,
                    "model": "vision-model",
                    "choices": [
                        {
                            "index": 0,
                            "finish_reason": "tool_calls",
                            "message": {
                                "role": "assistant",
                                "content": "",
                                "tool_calls": [
                                    {
                                        "id": "call-edit-1",
                                        "type": "function",
                                        "function": {
                                            "name": "workspace_edit",
                                            "arguments": json.dumps(
                                                {
                                                    "path": "summary.md",
                                                    "old_text": "待补充",
                                                    "new_text": "图中有三条折线",
                                                }
                                            ),
                                        },
                                    }
                                ],
                            },
                        }
                    ],
                },
            )
        return httpx.Response(
            200,
            json={
                "id": "cmpl-3",
                "object": "chat.completion",
                "created": 3,
                "model": "vision-model",
                "choices": [
                    {
                        "index": 0,
                        "finish_reason": "stop",
                        "message": {"role": "assistant", "content": "已看图并更新 summary.md。"},
                    }
                ],
            },
        )

    async def run() -> None:
        pending_images: list[tuple[str, str]] = []

        async def fake_execute(op: str, path: str, **kwargs: Any) -> WorkspaceOutcome:
            _ = kwargs
            if op == "read":
                return WorkspaceOutcome(
                    text="已加载图片 demo.png (640x480)",
                    image_data_url="data:image/png;base64,iVBORw0KGgo=",
                )
            return WorkspaceOutcome(
                text="已更新 summary.md",
                change={
                    "path": path,
                    "action": "edited",
                    "diff": "- 待补充\n+ 图中有三条折线",
                    "bytes": 32,
                },
            )

        tools = workspace_runtime_tools(
            fake_execute,
            allow_vision=True,
            on_image=lambda p, u: pending_images.append((p, u)),
        )
        model = ModelSettings(
            base_url="https://api.openai.com/v1",  # type: ignore[arg-type]
            provider="openai-compatible",
            name="vision-model",
            api_key="sk-test-1234",  # type: ignore[arg-type]
            vision=True,
        )
        runtime = AgentRuntime(
            model,
            AgentSettings(max_model_calls=6, max_graph_steps=30, timeout_seconds=30),
            tools,
            transport=httpx.MockTransport(handler),
            pending_images=pending_images,
        )

        async def sink(kind: str, data: dict[str, Any]) -> None:
            emitted.append((kind, data))

        token = event_sink.set(sink)
        try:
            reply = await runtime.invoke("看下 demo.png 并更新 summary.md", stream=False)
        finally:
            event_sink.reset(token)
            await runtime.aclose()

        assert "summary.md" in reply.reply
        # Second LLM request carries the injected image_url block as a user message,
        # while the tool message stays clean text without base64 bloat.
        second_messages = payloads[1]["messages"]
        assert any(
            msg["role"] == "user"
            and isinstance(msg["content"], list)
            and any(part.get("type") == "image_url" for part in msg["content"])
            for msg in second_messages
        )
        tool_msgs = [msg for msg in second_messages if msg["role"] == "tool"]
        assert tool_msgs and "base64" not in str(tool_msgs[0]["content"])

        completed = [
            data
            for kind, data in emitted
            if kind == "tool.completed" and data["name"] == "workspace_edit"
        ]
        assert len(completed) == 1
        assert completed[0]["workspace_change"]["path"] == "summary.md"
        assert completed[0]["workspace_change"]["action"] == "edited"
        persisted = tool_event_data("tool.completed", completed[0])
        assert persisted["workspace_change"]["diff"] == "- 待补充\n+ 图中有三条折线"

    asyncio.run(run())
