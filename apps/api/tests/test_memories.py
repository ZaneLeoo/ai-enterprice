"""Unit and route tests for V2-06 cross-session personal memory and desktop AGENTS.md rules."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage

from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.identity import Principal
from eap_api.identity_auth import get_principal
from eap_api.main import create_app
from eap_api.memory_service import (
    MemoryService,
    UserMemoryCreateInput,
    UserMemoryListView,
    UserMemorySettingsUpdateInput,
    UserMemorySettingsView,
    UserMemoryUpdateInput,
    UserMemoryView,
    contains_sensitive_secret,
    default_extract_memories,
    format_memories_for_system_prompt,
    is_explicit_memory_intent,
    normalize_memory_key,
    parse_extraction_actions,
)
from eap_api.model_config import ModelSettings
from eap_api.store import Identity
from eap_api.workspace import WorkspaceBroker, format_project_rules_for_system_prompt


def _model_settings() -> ModelSettings:
    return ModelSettings(
        base_url="https://api.deepseek.com/v1",  # type: ignore[arg-type]
        name="deepseek-reasoner",
        api_key="sk-test",  # type: ignore[arg-type]
        thinking=True,
        temperature=0.7,
    )


def test_memory_helpers_parsing_and_secret_guard() -> None:
    assert normalize_memory_key("汇报：结论先行！") == normalize_memory_key("汇报 结论先行")
    assert is_explicit_memory_intent("请记住以后所有周报都用表格输出")
    assert not is_explicit_memory_intent("今天上海天气怎么样？")

    assert contains_sensitive_secret("我的密钥是 sk-1234567890abcdef")
    assert contains_sensitive_secret("密码: mySuperSecret123")
    assert not contains_sensitive_secret("负责华东区供应链运营分析，习惯结论先行")

    raw = """```json
    {
      "actions": [
        {"op": "add", "content": "汇报偏好结论先行并使用 Markdown 表格", "category": "preference"},
        {"op": "add", "content": "API key: sk-abcdefghijklmnop", "category": "fact"},
        {"op": "delete", "id": "mem-old"}
      ]
    }
    ```"""
    parsed = parse_extraction_actions(raw, explicit_intent=True)
    assert len(parsed) == 2
    assert parsed[0]["op"] == "add"
    assert parsed[0]["source"] == "explicit"
    assert parsed[0]["category"] == "preference"
    assert parsed[1] == {"op": "delete", "id": "mem-old"}


def test_format_memories_prompt_respects_master_switch() -> None:
    now = datetime(2026, 11, 21, 10, 0, tzinfo=UTC)
    item = UserMemoryView(
        id="mem-1",
        content="偏好结论先行和精简要点",
        category="preference",
        source="explicit",
        created_at=now,
        updated_at=now,
    )
    off = UserMemorySettingsView(enabled=False, auto_extract=True, updated_at=now)
    assert format_memories_for_system_prompt(off, [item]) == ""

    on = UserMemorySettingsView(enabled=True, auto_extract=True, updated_at=now)
    prompt_empty = format_memories_for_system_prompt(on, [])
    assert "跨会话个人记忆已开启" in prompt_empty
    assert "不要声称无法跨会话记住" in prompt_empty

    prompt_with_items = format_memories_for_system_prompt(on, [item])
    assert "[工作偏好] 偏好结论先行和精简要点" in prompt_with_items


def test_default_extract_memories_disables_thinking() -> None:
    captured: dict[str, Any] = {}

    class FakeModel:
        async def ainvoke(self, messages: list[Any]) -> AIMessage:
            captured["messages"] = messages
            return AIMessage(
                content='{"actions":[{"op":"add","content":"负责华东区供应链分析","category":"role","source":"auto"}]}'
            )

    def fake_create_chat_model(settings: ModelSettings, **kwargs: Any) -> FakeModel:
        captured["settings"] = settings
        captured["kwargs"] = kwargs
        return FakeModel()

    async def check() -> None:
        with patch("eap_api.memory_service.create_chat_model", side_effect=fake_create_chat_model):
            actions = await default_extract_memories(
                _model_settings(),
                [],
                [
                    (
                        "我是华东区供应链分析负责人，帮我看看 Q4 数据",
                        "好的，请问需要分析哪部分数据？",
                    )
                ],
                False,
            )
        assert len(actions) == 1
        assert actions[0]["category"] == "role"
        assert captured["settings"].thinking is False
        assert captured["settings"].temperature <= 0.15
        assert captured["kwargs"]["max_output_tokens"] == 600

    asyncio.run(check())


def _empty_memories() -> list[dict[str, Any]]:
    return []


class _FakeCursor:
    def __init__(self, rows: list[dict[str, Any]], rowcount: int = 0) -> None:
        self._rows = rows
        self.rowcount = rowcount

    async def fetchone(self) -> dict[str, Any] | None:
        return self._rows[0] if self._rows else None

    async def fetchall(self) -> list[dict[str, Any]]:
        return list(self._rows)


@dataclass
class _FakeMemoryDB:
    settings: dict[str, Any] | None = None
    memories: list[dict[str, Any]] = field(default_factory=_empty_memories)
    session_exists: bool = True

    async def execute(self, sql: str, params: tuple[Any, ...] = ()) -> _FakeCursor:
        norm = " ".join(sql.split())
        now = datetime(2026, 11, 21, 10, 0, tzinfo=UTC)
        if norm.startswith("SELECT enabled, auto_extract, updated_at FROM user_memory_settings"):
            return _FakeCursor([self.settings] if self.settings else [])
        if norm.startswith("INSERT INTO user_memory_settings"):
            _t, _u, enabled, auto_extract = params
            self.settings = {
                "enabled": enabled,
                "auto_extract": auto_extract,
                "updated_at": now,
            }
            return _FakeCursor([self.settings])
        if norm.startswith("SELECT 1 FROM chat_sessions"):
            return _FakeCursor([{"?column?": 1}] if self.session_exists else [])
        if norm.startswith("SELECT * FROM user_memories WHERE id=%s"):
            target_id = params[0]
            rows = [m for m in self.memories if m["id"] == target_id]
            return _FakeCursor(rows)
        if norm.startswith("SELECT id FROM user_memories WHERE tenant_id=%s"):
            norm_key, exclude_id = params[2], params[3]
            rows = [
                {"id": m["id"]}
                for m in self.memories
                if m["normalized_key"] == norm_key and m["id"] != exclude_id
            ]
            return _FakeCursor(rows)
        if norm.startswith("SELECT ") and "FROM user_memories" in norm:
            return _FakeCursor(list(self.memories))
        if norm.startswith("INSERT INTO user_memories"):
            (
                memory_id,
                tenant_id,
                user_id,
                content,
                category,
                source,
                source_session_id,
                normalized_key,
            ) = params
            row = {
                "id": memory_id,
                "tenant_id": tenant_id,
                "user_id": user_id,
                "content": content,
                "category": category,
                "source": source,
                "source_session_id": source_session_id,
                "normalized_key": normalized_key,
                "created_at": now,
                "updated_at": now,
            }
            self.memories.insert(0, row)
            return _FakeCursor([row], rowcount=1)
        if norm.startswith("UPDATE user_memories"):
            if "source=%s" in norm:
                content, category, source, source_session_id, normalized_key, target_id = params[:6]
                for row in self.memories:
                    if row["id"] == target_id:
                        row.update(
                            {
                                "content": content,
                                "category": category,
                                "source": source,
                                "source_session_id": source_session_id,
                                "normalized_key": normalized_key,
                                "updated_at": now,
                            }
                        )
                        return _FakeCursor([row], rowcount=1)
                return _FakeCursor([], rowcount=0)
            content, category, normalized_key, target_id = params[:4]
            for row in self.memories:
                if row["id"] == target_id:
                    row.update(
                        {
                            "content": content,
                            "category": category,
                            "normalized_key": normalized_key,
                            "updated_at": now,
                        }
                    )
                    return _FakeCursor([row], rowcount=1)
            return _FakeCursor([], rowcount=0)
        if norm.startswith("DELETE FROM user_memories WHERE id=%s"):
            target_id = params[0]
            before = len(self.memories)
            self.memories = [m for m in self.memories if m["id"] != target_id]
            return _FakeCursor([], rowcount=before - len(self.memories))
        if norm.startswith("DELETE FROM user_memories WHERE tenant_id=%s"):
            before = len(self.memories)
            self.memories.clear()
            return _FakeCursor([], rowcount=before)
        raise AssertionError(f"Unexpected SQL: {norm}")

    @asynccontextmanager
    async def transaction(self) -> AsyncGenerator[_FakeMemoryDB, None]:
        yield self


class _FakePool:
    def __init__(self, db: _FakeMemoryDB) -> None:
        self.db = db

    @asynccontextmanager
    async def connection(self) -> AsyncGenerator[_FakeMemoryDB, None]:
        yield self.db


class _FakeStore:
    def __init__(self, db: _FakeMemoryDB) -> None:
        self.pool = _FakePool(db)


def test_memory_service_crud_dedup_and_silent_extraction() -> None:
    db = _FakeMemoryDB()
    queued_actions: list[list[dict[str, Any]]] = []

    async def fake_extractor(
        _model: ModelSettings,
        _existing: list[dict[str, Any]],
        _turns: list[tuple[str, str]],
        _explicit: bool,
    ) -> list[dict[str, Any]]:
        return queued_actions.pop(0) if queued_actions else []

    service = MemoryService(
        _FakeStore(db),  # type: ignore[arg-type]
        Settings(),
        extractor=fake_extractor,
    )
    identity = Identity()
    model = _model_settings()

    async def check() -> None:
        created = await service.create_memory(
            identity,
            UserMemoryCreateInput(content="汇报偏好使用三点式结论先行格式", category="preference"),
        )
        assert created.source == "manual"
        assert created.category == "preference"

        # Duplicate rejected cleanly.
        with pytest.raises(ControlError) as dup:
            await service.create_memory(
                identity,
                UserMemoryCreateInput(
                    content="汇报偏好使用三点式结论先行格式！", category="preference"
                ),
            )
        assert dup.value.status == 409
        assert dup.value.code == "memory_duplicate"

        # Sensitive content rejected cleanly.
        with pytest.raises(ControlError) as sec:
            await service.create_memory(
                identity,
                UserMemoryCreateInput(content="密钥是 sk-1234567890abcdef"),
            )
        assert sec.value.status == 422
        assert sec.value.code == "memory_sensitive_content"

        # Silent extraction near-duplicate updates in place rather than duplicating.
        queued_actions.append(
            [
                {
                    "op": "add",
                    "content": "汇报偏好使用三点式结论先行格式并附数据表",
                    "category": "preference",
                    "source": "auto",
                },
                {
                    "op": "add",
                    "content": "长期负责华东区供应链运营分析",
                    "category": "role",
                    "source": "auto",
                },
            ]
        )
        applied = await service.extract_from_turn(
            "sess-1",
            identity,
            model,
            "我是华东区供应链运营分析负责人，平时汇报都喜欢三点式结论先行并附数据表。",
            "明白，后续将按这个风格为您整理。",
        )
        assert applied == 2
        listed = await service.list_memories(identity)
        assert len(listed.items) == 2

        # Disabling auto_extract skips silent extraction but still honors explicit remember.
        await service.update_settings(identity, UserMemorySettingsUpdateInput(auto_extract=False))
        queued_actions.append(
            [{"op": "add", "content": "不会被静默提炼", "category": "fact", "source": "auto"}]
        )
        assert (
            await service.extract_from_turn(
                "sess-1", identity, model, "顺便说下我常驻上海浦东新区办公。", "好的。"
            )
            == 0
        )
        # Explicit remember still executes!
        assert (
            await service.extract_from_turn(
                "sess-1", identity, model, "请记住我常驻上海浦东办公。", "已记住。"
            )
            == 1
        )

        # Disabling master switch stops all extraction & prompt injection.
        await service.update_settings(identity, UserMemorySettingsUpdateInput(enabled=False))
        assert await service.prompt_context(identity) == ""
        queued_actions.append(
            [{"op": "add", "content": "总开关关闭不写入", "category": "fact", "source": "explicit"}]
        )
        assert (
            await service.extract_from_turn(
                "sess-1", identity, model, "请记住总开关关闭测试。", "好的。"
            )
            == 0
        )

        # Update & delete & clear.
        updated = await service.update_memory(
            identity, created.id, UserMemoryUpdateInput(content="汇报严格采用结论先行+表格")
        )
        assert updated.content == "汇报严格采用结论先行+表格"
        await service.delete_memory(identity, created.id)
        assert await service.clear_memories(identity) >= 1
        assert (await service.list_memories(identity)).items == []

    asyncio.run(check())


def test_memory_routes_and_no_store_header() -> None:
    app = create_app()
    now = datetime(2026, 11, 21, 10, 0, tzinfo=UTC)
    item = UserMemoryView(
        id="mem-1",
        content="回答尽量简洁并附行动建议",
        category="preference",
        source="manual",
        created_at=now,
        updated_at=now,
    )
    settings_view = UserMemorySettingsView(enabled=True, auto_extract=True, updated_at=now)
    list_view = UserMemoryListView(settings=settings_view, items=[item], max_items=100)

    class _FakeRouteMemoryService:
        def __init__(self) -> None:
            self.list_memories = AsyncMock(return_value=list_view)
            self.update_settings = AsyncMock(return_value=settings_view)
            self.create_memory = AsyncMock(return_value=item)
            self.update_memory = AsyncMock(return_value=item)
            self.delete_memory = AsyncMock(return_value=None)
            self.clear_memories = AsyncMock(return_value=1)

    fake_service = _FakeRouteMemoryService()
    principal = Principal(
        identity=Identity(),
        username="dylan",
        display_name="Dylan",
        role_ids=frozenset(),
    )
    app.dependency_overrides[get_principal] = lambda: principal

    with TestClient(app) as client:
        app.state.memories = fake_service
        listed = client.get("/api/v1/memories")
        assert listed.status_code == 200
        assert listed.headers.get("cache-control") == "no-store"
        assert listed.json()["items"][0]["id"] == "mem-1"

        toggled = client.patch("/api/v1/memories/settings", json={"auto_extract": False})
        assert toggled.status_code == 200

        created = client.post(
            "/api/v1/memories",
            json={"content": "回答尽量简洁并附行动建议", "category": "preference"},
        )
        assert created.status_code == 201

        edited = client.patch("/api/v1/memories/mem-1", json={"content": "更新后的偏好"})
        assert edited.status_code == 200

        deleted = client.delete("/api/v1/memories/mem-1")
        assert deleted.status_code == 204

        cleared = client.delete("/api/v1/memories")
        assert cleared.status_code == 204


def test_workspace_project_rules_lifecycle_and_prompt() -> None:
    class _FakeRedis:
        def __init__(self) -> None:
            self.data: dict[str, bytes] = {}

        async def set(
            self, key: str, value: bytes | str, ex: int | None = None, nx: bool = False
        ) -> bool:
            if nx and key in self.data:
                return False
            self.data[key] = value.encode() if isinstance(value, str) else value
            return True

        async def get(self, key: str) -> bytes | None:
            return self.data.get(key)

        async def expire(self, _key: str, _seconds: int) -> bool:
            return True

        async def delete(self, *keys: str) -> int:
            removed = 0
            for key in keys:
                if key in self.data:
                    del self.data[key]
                    removed += 1
            return removed

        async def rpush(self, _key: str, _value: str) -> int:
            return 1

    async def check() -> None:
        broker = WorkspaceBroker(_FakeRedis())  # type: ignore[arg-type]
        identity = Identity()
        secret = "s" * 48
        await broker.register(
            identity,
            "ws-1",
            "sess-1",
            secret,
            project_rules="# 项目规范\n所有代码提交必须附带单测。",
            project_rules_filename="AGENTS.md",
        )
        loaded = await broker.project_rules(identity, "ws-1")
        assert loaded == ("AGENTS.md", "# 项目规范\n所有代码提交必须附带单测。")
        formatted = format_project_rules_for_system_prompt(loaded)
        assert "AGENTS.md" in formatted
        assert "所有代码提交必须附带单测" in formatted

        await broker.update_project_rules(
            identity,
            "ws-1",
            secret,
            project_rules="统一使用简体中文回复。",
            project_rules_filename="AGENTS.md",
        )
        assert await broker.project_rules(identity, "ws-1") == (
            "AGENTS.md",
            "统一使用简体中文回复。",
        )

        await broker.release(identity, "ws-1", secret)
        assert await broker.project_rules(identity, "ws-1") is None

    asyncio.run(check())


def test_memory_schedule_explicit_immediate_batch_and_debounce() -> None:
    db = _FakeMemoryDB()
    calls: list[tuple[list[tuple[str, str]], bool]] = []

    async def fake_extractor(
        _model: ModelSettings,
        _existing: list[dict[str, Any]],
        turns: list[tuple[str, str]],
        explicit: bool,
    ) -> list[dict[str, Any]]:
        calls.append((list(turns), explicit))
        if explicit:
            return [
                {
                    "op": "add",
                    "content": "汇报偏好使用结论先行与 Markdown 表格",
                    "category": "preference",
                    "source": "explicit",
                }
            ]
        # Return an overlapping memory on debounce to prove exact overlap is ignored.
        return [
            {
                "op": "add",
                "content": "汇报偏好使用结论先行与 Markdown 表格",
                "category": "preference",
                "source": "auto",
            }
        ]

    service = MemoryService(
        _FakeStore(db),  # type: ignore[arg-type]
        Settings(),
        extractor=fake_extractor,
        debounce_seconds=0.06,
        batch_turns=5,
    )
    identity = Identity()
    model = _model_settings()

    async def check() -> None:
        async def wait_calls(expected: int) -> None:
            for _ in range(100):
                if len(calls) >= expected:
                    return
                await asyncio.sleep(0.01)
            raise AssertionError(f"Expected {expected} extractor calls, got {len(calls)}")

        try:
            # 1. Trivial greeting is ignored (no timer, no call).
            service.schedule_turn("sess-short", identity, model, "你好", "您好！")
            await asyncio.sleep(0.1)
            assert calls == []

            # 2. Explicit intent flushes immediately without waiting for debounce.
            service.schedule_turn("sess-exp", identity, model, "请记住汇报用表格", "好的，已记住。")
            await wait_calls(1)
            assert calls[0][1] is True
            assert len(db.memories) == 1

            # 3. 5 substantive turns bundle into a single call right on turn 5 (not turns 1..4).
            for idx in range(1, 5):
                service.schedule_turn(
                    "sess-batch", identity, model, f"第 {idx} 轮正常业务讨论内容足够长", "明白"
                )
            await asyncio.sleep(0.01)
            assert len(calls) == 1  # still waiting before debounce / turn 5
            service.schedule_turn(
                "sess-batch", identity, model, "第 5 轮正常业务讨论触发批量打包", "明白"
            )
            await wait_calls(2)
            assert len(calls[1][0]) == 5
            assert calls[1][1] is False
            # Exact overlap did not add a duplicate memory!
            assert len(db.memories) == 1

            # 4. 2 turns followed by idle debounce window flush once together.
            service.schedule_turn(
                "sess-idle", identity, model, "我们正在整理华东区月度交付计划", "好的"
            )
            await asyncio.sleep(0.02)
            service.schedule_turn(
                "sess-idle", identity, model, "补充一句优先看产线良率趋势指标", "收到"
            )
            await wait_calls(3)
            assert len(calls[2][0]) == 2
            assert calls[2][1] is False
            assert len(db.memories) == 1
        finally:
            await service.aclose()

    asyncio.run(check())
