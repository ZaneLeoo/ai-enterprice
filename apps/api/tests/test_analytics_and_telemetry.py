"""Unit and route tests for 5-dim token telemetry, models.dev pricing, and admin analytics."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage, AIMessageChunk, HumanMessage

from eap_api.admin_analytics import SHANGHAI_TZ
from eap_api.admin_auth import require_admin
from eap_api.config import Settings, get_settings
from eap_api.main import create_app
from eap_api.model_adapter import OpenAICompatibleChat, create_chat_model
from eap_api.model_catalog import (
    CatalogModelSpec,
    _normalize_model,  # pyright: ignore[reportPrivateUsage]
    _safe_cost_rate,  # pyright: ignore[reportPrivateUsage]
    estimate_run_cost_usd,
)
from eap_api.model_config import ModelSettings
from eap_api.store_dependencies import get_store
from eap_api.usage_telemetry import RunUsageAccumulator, extract_usage_from_message


def test_extract_usage_from_standard_langchain_metadata() -> None:
    msg = AIMessage(
        content="ok",
        usage_metadata={
            "input_tokens": 1000,
            "output_tokens": 300,
            "total_tokens": 1300,
            "input_token_details": {"cache_read": 750, "cache_creation": 150},
            "output_token_details": {"reasoning": 120},
        },
    )
    delta = extract_usage_from_message(msg)
    assert delta is not None
    assert delta.input_tokens == 1000
    assert delta.cache_read_tokens == 750
    assert delta.cache_write_tokens == 150
    assert delta.output_tokens == 300
    assert delta.reasoning_tokens == 120
    assert delta.total_tokens == 1300


def test_extract_usage_from_raw_deepseek_and_openai_response_metadata() -> None:
    deepseek_msg = AIMessage(
        content="done",
        response_metadata={
            "token_usage": {
                "prompt_tokens": 500,
                "completion_tokens": 200,
                "total_tokens": 700,
                "prompt_cache_hit_tokens": 400,
                "completion_tokens_details": {"reasoning_tokens": 80},
            }
        },
    )
    ds_delta = extract_usage_from_message(deepseek_msg)
    assert ds_delta is not None
    assert ds_delta.input_tokens == 500
    assert ds_delta.cache_read_tokens == 400
    assert ds_delta.cache_write_tokens == 0
    assert ds_delta.output_tokens == 200
    assert ds_delta.reasoning_tokens == 80
    assert ds_delta.total_tokens == 700

    openai_msg = AIMessageChunk(
        content="hi",
        response_metadata={
            "token_usage": {
                "prompt_tokens": 600,
                "completion_tokens": 100,
                "total_tokens": 700,
                "prompt_tokens_details": {"cached_tokens": 360},
            }
        },
    )
    oa_delta = extract_usage_from_message(openai_msg)
    assert oa_delta is not None
    assert oa_delta.input_tokens == 600
    assert oa_delta.cache_read_tokens == 360
    assert oa_delta.output_tokens == 100
    assert oa_delta.total_tokens == 700


def test_usage_boundary_clamping_and_accumulator() -> None:
    # cache_read + cache_write > input_tokens (cache_read <= input_tokens) -> clamp cache_write
    msg_write_overflow = AIMessage(
        content="a",
        usage_metadata={
            "input_tokens": 100,
            "output_tokens": 50,
            "total_tokens": 150,
            "input_token_details": {"cache_read": 70, "cache_creation": 60},
            "output_token_details": {"reasoning": 90},
        },
    )
    delta1 = extract_usage_from_message(msg_write_overflow)
    assert delta1 is not None
    assert delta1.input_tokens == 100
    assert delta1.cache_read_tokens == 70
    assert delta1.cache_write_tokens == 30
    assert delta1.reasoning_tokens == 50

    # cache_read > input_tokens -> expand input_tokens and adjust total_tokens
    msg_read_overflow = AIMessage(
        content="b",
        usage_metadata={
            "input_tokens": 100,
            "output_tokens": 20,
            "total_tokens": 120,
            "input_token_details": {"cache_read": 120, "cache_creation": 10},
        },
    )
    delta2 = extract_usage_from_message(msg_read_overflow)
    assert delta2 is not None
    assert delta2.input_tokens == 130
    assert delta2.cache_read_tokens == 120
    assert delta2.cache_write_tokens == 10
    assert delta2.total_tokens == 150

    # Missing usage / non-AI message returns None, while accumulator still increments model_calls
    assert extract_usage_from_message(AIMessage(content="no usage")) is None
    assert extract_usage_from_message(HumanMessage(content="user")) is None

    acc = RunUsageAccumulator()
    acc.record_call(AIMessage(content="no usage"))
    assert acc.model_calls == 1
    assert acc.has_token_usage is False
    acc.record_call(msg_write_overflow)
    assert acc.model_calls == 2
    assert acc.has_token_usage is True
    assert acc.input_tokens == 100
    assert acc.cache_read_tokens == 70
    assert acc.cache_write_tokens == 30
    assert acc.output_tokens == 50
    assert acc.reasoning_tokens == 50
    assert acc.total_tokens == 150

    # record_ttft ignores negative values and keeps only the first non-negative value
    acc.record_ttft(-10)
    assert acc.ttft_ms is None
    acc.record_ttft(0)
    assert acc.ttft_ms == 0
    acc.record_ttft(250)
    assert acc.ttft_ms == 0

    acc2 = RunUsageAccumulator()
    acc2.record_ttft(145)
    acc2.record_ttft(300)
    assert acc2.ttft_ms == 145


def test_openai_compatible_chat_captures_prompt_cache_hit_tokens_in_chunk() -> None:
    http_client = httpx.Client()
    http_async_client = httpx.AsyncClient()
    model = create_chat_model(
        ModelSettings.model_validate(
            {
                "base_url": "https://api.siliconflow.cn/v1",
                "name": "deepseek-ai/DeepSeek-V3",
                "api_key": "offline-test-credential",
                "thinking": False,
            }
        ),
        max_output_tokens=128,
        http_client=http_client,
        http_async_client=http_async_client,
    )
    assert isinstance(model, OpenAICompatibleChat)
    try:
        generation = model._convert_chunk_to_generation_chunk(  # pyright: ignore[reportPrivateUsage]
            {
                "choices": [],
                "usage": {
                    "prompt_tokens": 1000,
                    "completion_tokens": 200,
                    "total_tokens": 1200,
                    "prompt_cache_hit_tokens": 800,
                    "cache_creation_input_tokens": 50,
                },
            },
            AIMessageChunk,
            {},
        )
        assert generation is not None
        assert isinstance(generation.message, AIMessageChunk)
        um = generation.message.usage_metadata
        assert um is not None
        assert um["input_tokens"] == 1000
        assert um["output_tokens"] == 200
        in_details = um.get("input_token_details")
        assert isinstance(in_details, dict)
        assert in_details.get("cache_read") == 800
        assert in_details.get("cache_creation") == 50
    finally:
        asyncio.run(http_async_client.aclose())
        http_client.close()


def test_model_catalog_cost_normalization_validation_and_estimation() -> None:
    normalized = _normalize_model(
        {
            "id": "deepseek-flash",
            "type": "chat",
            "reasoning": True,
            "tool_call": True,
            "modalities": {"input": ["text"], "output": ["text"]},
            "limit": {"context": 131072, "output": 8192},
            "cost": {
                "input": 0.28,
                "output": 0.42,
                "cache_read": 0.028,
                "cache_write": 0.35,
            },
        }
    )
    assert normalized is not None
    assert normalized["input_cost_per_million"] == pytest.approx(0.28)
    assert normalized["output_cost_per_million"] == pytest.approx(0.42)
    assert normalized["cache_read_cost_per_million"] == pytest.approx(0.028)
    assert normalized["cache_write_cost_per_million"] == pytest.approx(0.35)

    # _safe_cost_rate rejects invalid inputs
    assert _safe_cost_rate(True) is None
    assert _safe_cost_rate(False) is None
    assert _safe_cost_rate(-0.01) is None
    assert _safe_cost_rate(float("nan")) is None
    assert _safe_cost_rate(float("inf")) is None
    assert _safe_cost_rate(10_000.01) is None
    assert _safe_cost_rate("0.28") is None
    assert _safe_cost_rate(None) is None
    assert _safe_cost_rate(0) == 0.0
    assert _safe_cost_rate(10_000) == 10_000.0

    # DeepSeek-Flash with 80% cache hit
    spec = CatalogModelSpec(
        purpose="inference",
        matched=True,
        provider_key="deepseek",
        input_cost_per_million=0.28,
        output_cost_per_million=0.42,
        cache_read_cost_per_million=0.028,
        cache_write_cost_per_million=0.28,
    )
    est_cost, saved, source = estimate_run_cost_usd(
        spec,
        input_tokens=1_000_000,
        cache_read_tokens=800_000,
        cache_write_tokens=0,
        output_tokens=100_000,
    )
    assert source == "catalog"
    # Uncached input: 200k * 0.28 / 1M = 0.056; cached: 800k * 0.028 / 1M = 0.0224; out: 100k * 0.42 / 1M = 0.042
    expected_actual = round(0.056 + 0.0224 + 0.042, 8)
    expected_baseline = round(0.28 + 0.042, 8)
    assert est_cost == pytest.approx(expected_actual)
    assert saved is not None and saved > 0
    assert saved == pytest.approx(round(expected_baseline - expected_actual, 8))

    # Unmatched / unpriced model returns (None, None, "unpriced")
    assert estimate_run_cost_usd(CatalogModelSpec(), input_tokens=1000, output_tokens=100) == (
        None,
        None,
        "unpriced",
    )
    assert estimate_run_cost_usd(
        CatalogModelSpec(matched=True, input_cost_per_million=0.5, output_cost_per_million=None),
        input_tokens=1000,
        output_tokens=100,
    ) == (None, None, "unpriced")


class _FakeCursor:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self._rows = rows

    async def fetchone(self) -> dict[str, Any] | None:
        return self._rows[0] if self._rows else None

    async def fetchall(self) -> list[dict[str, Any]]:
        return list(self._rows)


def _empty_queries() -> list[tuple[str, tuple[Any, ...]]]:
    return []


@dataclass
class _FakeAnalyticsDB:
    queries: list[tuple[str, tuple[Any, ...]]] = field(default_factory=_empty_queries)
    today_str: str = ""
    yesterday_str: str = ""

    async def execute(self, sql: str, params: tuple[Any, ...] = ()) -> _FakeCursor:
        norm = " ".join(sql.split())
        self.queries.append((norm, params))
        now = datetime(2026, 11, 28, 10, 0, tzinfo=UTC)

        if "percentile_cont(0.5)" in norm:
            return _FakeCursor(
                [
                    {
                        "total_runs": 10,
                        "succeeded_runs": 8,
                        "failed_runs": 1,
                        "cancelled_runs": 1,
                        "active_users": 4,
                        "total_sessions": 6,
                        "input_tokens": 10000,
                        "cache_read_tokens": 6000,
                        "cache_write_tokens": 500,
                        "output_tokens": 2000,
                        "reasoning_tokens": 500,
                        "total_tokens": 12000,
                        "telemetry_run_count": 9,
                        "estimated_cost_usd": 0.1234,
                        "cache_saved_usd": 0.0456,
                        "priced_run_count": 7,
                        "unpriced_run_count": 2,
                        "avg_ttft_ms": 420.4,
                        "p50_execution_ms": 1850.6,
                        "p95_execution_ms": 6420.1,
                    }
                ]
            )
        if "FROM message_feedback f WHERE" in norm and "COUNT(*)::bigint AS total" in norm:
            return _FakeCursor([{"total": 5, "positive": 4, "negative": 1}])
        if "GROUP BY day ORDER BY day ASC" in norm:
            return _FakeCursor(
                [
                    {
                        "day": self.yesterday_str,
                        "total_runs": 4,
                        "succeeded_runs": 3,
                        "failed_runs": 1,
                        "total_tokens": 5000,
                        "cache_read_tokens": 2500,
                        "estimated_cost_usd": 0.05,
                    },
                    {
                        "day": self.today_str,
                        "total_runs": 6,
                        "succeeded_runs": 5,
                        "failed_runs": 0,
                        "total_tokens": 7000,
                        "cache_read_tokens": 3500,
                        "estimated_cost_usd": 0.0734,
                    },
                ]
            )
        if (
            "FROM chat_runs r JOIN chat_sessions s ON s.id = r.session_id LEFT JOIN control_agents"
            in norm
        ):
            return _FakeCursor(
                [
                    {
                        "agent_id": "agent-1",
                        "agent_name": "生产助手",
                        "run_count": 8,
                        "succeeded_runs": 7,
                        "active_users": 3,
                        "input_tokens": 8000,
                        "cache_read_tokens": 4800,
                        "total_tokens": 9600,
                        "estimated_cost_usd": 0.1,
                        "avg_execution_ms": 1900.2,
                    }
                ]
            )
        if (
            "FROM chat_runs r JOIN chat_sessions s ON s.id = r.session_id LEFT JOIN control_models"
            in norm
        ):
            return _FakeCursor(
                [
                    {
                        "model_key": "m-1",
                        "model_name": "deepseek-flash",
                        "display_name": "DeepSeek Flash",
                        "run_count": 7,
                        "input_tokens": 8000,
                        "cache_read_tokens": 5600,
                        "cache_write_tokens": 400,
                        "output_tokens": 1600,
                        "reasoning_tokens": 400,
                        "total_tokens": 9600,
                        "estimated_cost_usd": 0.1234,
                        "cache_saved_usd": 0.0456,
                        "pricing_source": "catalog",
                    },
                    {
                        "model_key": "m-2",
                        "model_name": "internal-model",
                        "display_name": "内网模型",
                        "run_count": 2,
                        "input_tokens": 2000,
                        "cache_read_tokens": 400,
                        "cache_write_tokens": 100,
                        "output_tokens": 400,
                        "reasoning_tokens": 100,
                        "total_tokens": 2400,
                        "estimated_cost_usd": 0.0,
                        "cache_saved_usd": 0.0,
                        "pricing_source": "unpriced",
                    },
                ]
            )
        if "LEFT JOIN identity_departments d" in norm:
            return _FakeCursor(
                [
                    {
                        "department_id": "dept-1",
                        "department_name": "智能制造部",
                        "active_users": 3,
                        "run_count": 8,
                        "total_tokens": 10000,
                        "estimated_cost_usd": 0.11,
                    }
                ]
            )
        if "WHERE e.kind = 'tool.failed'" in norm:
            return _FakeCursor(
                [
                    {
                        "tool_name": "knowledge_search",
                        "display_name": "知识库检索",
                        "failed_count": 3,
                        "last_error_code": "embedding_unavailable",
                        "last_summary": "Embedding 服务超时",
                        "last_failed_at": now,
                    }
                ]
            )
        if "WHERE f.rating = 'negative'" in norm:
            return _FakeCursor(
                [
                    {
                        "id": "fb-1",
                        "run_id": "run-1",
                        "session_id": "sess-1",
                        "user_id": "u-1",
                        "username": "张工",
                        "agent_name": "生产助手",
                        "model_name": "deepseek-flash",
                        "reason": "回答不完整",
                        "comment": "缺少具体工单号",
                        "prompt_preview": "查一下今天的报警工单",
                        "reply_preview": "暂无报警信息",
                        "created_at": now,
                    }
                ]
            )
        if "FROM control_model_catalog_cache" in norm:
            return _FakeCursor([{"synced_at": now}])
        raise AssertionError(f"Unexpected SQL: {norm}")


class _FakePool:
    def __init__(self, db: _FakeAnalyticsDB) -> None:
        self._db = db

    @asynccontextmanager
    async def connection(self) -> AsyncGenerator[_FakeAnalyticsDB, None]:
        yield self._db


class _FakeStore:
    def __init__(self, db: _FakeAnalyticsDB) -> None:
        self.pool = _FakePool(db)


def test_admin_analytics_overview_route_aggregates_kpis_trend_and_tenant_filter(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now_shanghai = datetime.now(SHANGHAI_TZ)
    today_str = now_shanghai.strftime("%Y-%m-%d")
    yesterday_str = (now_shanghai - timedelta(days=1)).strftime("%Y-%m-%d")

    settings = Settings(environment="test", analytics_usd_to_cny_rate=7.25)
    monkeypatch.setattr("eap_api.admin_analytics.get_settings", lambda: settings)
    db = _FakeAnalyticsDB(today_str=today_str, yesterday_str=yesterday_str)

    app = create_app(settings)
    app.dependency_overrides[get_store] = lambda: _FakeStore(db)
    app.dependency_overrides[get_settings] = lambda: settings

    # Without admin auth override, endpoint rejects unauthenticated access.
    with TestClient(app) as unauth_client:
        denied = unauth_client.get("/api/v1/admin/analytics/overview?days=7")
        assert denied.status_code in {401, 403, 503}

    app.dependency_overrides[require_admin] = lambda: "admin"
    with TestClient(app) as client:
        res = client.get("/api/v1/admin/analytics/overview?days=7&tenant_id=tenant-a")
        assert res.status_code == 200
        body = res.json()

        assert body["days"] == 7
        assert body["tenant_id"] == "tenant-a"
        assert body["usd_to_cny_rate"] == pytest.approx(7.25)
        assert body["catalog_synced_at"] is not None

        summary = body["summary"]
        assert summary["total_runs"] == 10
        assert summary["succeeded_runs"] == 8
        assert summary["success_rate"] == pytest.approx(0.8)
        assert summary["cache_hit_rate"] == pytest.approx(0.6)
        assert summary["reasoning_ratio"] == pytest.approx(0.25)
        assert summary["positive_rate"] == pytest.approx(0.8)
        assert summary["priced_run_count"] == 7
        assert summary["unpriced_run_count"] == 2
        assert summary["avg_ttft_ms"] == 420
        assert summary["p50_execution_ms"] == 1851
        assert summary["p95_execution_ms"] == 6420

        # Gapless daily_trend has length == days, missing days filled with zeros.
        trend = body["daily_trend"]
        assert len(trend) == 7
        assert trend[-1]["date"] == today_str
        assert trend[-1]["total_runs"] == 6
        assert trend[-2]["date"] == yesterday_str
        assert trend[-2]["total_runs"] == 4
        assert trend[0]["total_runs"] == 0
        assert trend[0]["total_tokens"] == 0

        # Dimension breakdowns
        assert body["by_agent"][0]["agent_name"] == "生产助手"
        assert body["by_agent"][0]["cache_hit_rate"] == pytest.approx(0.6)
        assert body["by_model"][0]["pricing_source"] == "catalog"
        assert body["by_model"][1]["pricing_source"] == "unpriced"
        assert body["by_department"][0]["department_name"] == "智能制造部"
        assert body["top_failed_tools"][0]["tool_name"] == "knowledge_search"
        assert body["top_failed_tools"][0]["last_error_code"] == "embedding_unavailable"
        assert body["recent_negative_feedback"][0]["username"] == "张工"

        # Verify tenant_id filter was propagated to both run and feedback SQL queries
        assert any("s.tenant_id = %s" in sql and "tenant-a" in params for sql, params in db.queries)
        assert any("f.tenant_id = %s" in sql and "tenant-a" in params for sql, params in db.queries)

        # Blank tenant_id is normalized to None and omitted from WHERE clauses
        db.queries.clear()
        res_all = client.get("/api/v1/admin/analytics/overview?days=14&tenant_id=%20%20")
        assert res_all.status_code == 200
        all_body = res_all.json()
        assert all_body["tenant_id"] is None
        assert len(all_body["daily_trend"]) == 14
        assert not any("s.tenant_id = %s" in sql for sql, _ in db.queries)
