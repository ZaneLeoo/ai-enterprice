"""Authoritative backend model capability catalog backed by models.dev (V2-26)."""

from __future__ import annotations

import asyncio
import math
from datetime import datetime
from typing import Any, cast
from urllib.parse import urlparse

import httpx
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict

from eap_api.config import Settings
from eap_api.control_db import Conn, fetch_one
from eap_api.control_errors import ControlError
from eap_api.model_config import ModelPurpose

# Official provider host -> prioritized models.dev provider keys.
_KNOWN_HOST_PROVIDERS: dict[str, tuple[str, ...]] = {
    "api.deepseek.com": ("deepseek",),
    "dashscope.aliyuncs.com": ("alibaba-cn", "alibaba"),
    "dashscope-intl.aliyuncs.com": ("alibaba", "alibaba-cn"),
    "api.moonshot.cn": ("moonshotai-cn", "moonshotai"),
    "api.moonshot.ai": ("moonshotai", "moonshotai-cn"),
    "api.siliconflow.cn": ("siliconflow-cn", "siliconflow"),
    "api.siliconflow.com": ("siliconflow", "siliconflow-cn"),
    "open.bigmodel.cn": ("zhipuai",),
    "api.openai.com": ("openai",),
    "generativelanguage.googleapis.com": ("google",),
    "api.anthropic.com": ("anthropic",),
    "ark.cn-beijing.volces.com": ("volcengine",),
}

_CACHE_ID = "models.dev"
_sync_lock = asyncio.Lock()


class CatalogModelSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    purpose: ModelPurpose | None = None
    vision: bool | None = None
    context_window: int | None = None
    reasoning: bool | None = None
    tool_call: bool | None = None
    max_embedding_dimension: int | None = None
    input_cost_per_million: float | None = None
    output_cost_per_million: float | None = None
    cache_read_cost_per_million: float | None = None
    cache_write_cost_per_million: float | None = None
    matched: bool = False
    provider_key: str | None = None


class ModelCatalogStatus(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_url: str
    provider_count: int = 0
    model_count: int = 0
    synced_at: datetime | None = None


class _CatalogSnapshot:
    def __init__(
        self,
        *,
        source_url: str,
        provider_count: int,
        model_count: int,
        synced_at: datetime | None,
        providers: dict[str, dict[str, dict[str, Any]]],
        by_host: dict[str, list[str]],
    ) -> None:
        self.source_url = source_url
        self.provider_count = provider_count
        self.model_count = model_count
        self.synced_at = synced_at
        self.providers = providers
        self.by_host = by_host
        self._by_id: dict[str, tuple[str, dict[str, Any]] | None] = {}
        for provider_key, models in providers.items():
            for model_id, spec in models.items():
                existing = self._by_id.get(model_id)
                if model_id not in self._by_id:
                    self._by_id[model_id] = (provider_key, spec)
                elif existing is not None:
                    prev_spec = existing[1]
                    if prev_spec.get("purpose") != spec.get("purpose") or prev_spec.get(
                        "vision"
                    ) != spec.get("vision"):
                        # Ambiguous across unrelated providers; do not guess.
                        self._by_id[model_id] = None

    def status(self) -> ModelCatalogStatus:
        return ModelCatalogStatus(
            source_url=self.source_url,
            provider_count=self.provider_count,
            model_count=self.model_count,
            synced_at=self.synced_at,
        )

    def lookup(self, model_name: str, base_url: str | None = None) -> CatalogModelSpec:
        """Exact lookup against models.dev catalog without heuristic name guessing."""
        key = (model_name or "").strip().lower().removeprefix("models/")
        if not key:
            return CatalogModelSpec()

        host = _extract_host(base_url)
        candidate_providers: list[str] = []
        if host:
            if host in _KNOWN_HOST_PROVIDERS:
                candidate_providers.extend(_KNOWN_HOST_PROVIDERS[host])
            elif host.endswith(".volces.com"):
                candidate_providers.append("volcengine")
            for dynamic_provider in self.by_host.get(host, []):
                if dynamic_provider not in candidate_providers:
                    candidate_providers.append(dynamic_provider)

        for provider_key in candidate_providers:
            entry = self.providers.get(provider_key, {}).get(key)
            if entry is not None:
                return _to_spec(entry, provider_key)

        unambiguous = self._by_id.get(key)
        if unambiguous is not None:
            provider_key, entry = unambiguous
            return _to_spec(entry, provider_key)

        return CatalogModelSpec()


_cached_snapshot: _CatalogSnapshot | None = None


def clear_catalog_memory_cache() -> None:
    """Reset in-memory catalog cache (used in tests)."""
    global _cached_snapshot
    _cached_snapshot = None


def _extract_host(url: str | None) -> str:
    if not url:
        return ""
    try:
        return (urlparse(url.strip()).hostname or "").lower()
    except ValueError:
        return ""


def _safe_cost_rate(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    rate = float(value)
    if not math.isfinite(rate) or rate < 0 or rate > 10_000:
        return None
    return rate


def estimate_run_cost_usd(
    spec: CatalogModelSpec,
    *,
    input_tokens: int,
    cache_read_tokens: int = 0,
    cache_write_tokens: int = 0,
    output_tokens: int = 0,
) -> tuple[float | None, float | None, str]:
    """Compute (estimated_cost_usd, cache_saved_usd, pricing_source) from models.dev rates."""
    if (
        not spec.matched
        or spec.input_cost_per_million is None
        or spec.output_cost_per_million is None
    ):
        return None, None, "unpriced"

    p_in = spec.input_cost_per_million
    p_out = spec.output_cost_per_million
    p_cache_read = (
        spec.cache_read_cost_per_million if spec.cache_read_cost_per_million is not None else p_in
    )
    p_cache_write = (
        spec.cache_write_cost_per_million if spec.cache_write_cost_per_million is not None else p_in
    )

    clamped_in = max(0, input_tokens)
    clamped_read = min(clamped_in, max(0, cache_read_tokens))
    clamped_write = min(max(0, clamped_in - clamped_read), max(0, cache_write_tokens))
    uncached_in = max(0, clamped_in - clamped_read - clamped_write)
    clamped_out = max(0, output_tokens)

    actual_usd = (
        uncached_in * p_in
        + clamped_read * p_cache_read
        + clamped_write * p_cache_write
        + clamped_out * p_out
    ) / 1_000_000.0
    baseline_usd = (clamped_in * p_in + clamped_out * p_out) / 1_000_000.0
    saved_usd = max(0.0, baseline_usd - actual_usd)
    return round(actual_usd, 8), round(saved_usd, 8), "catalog"


def _to_spec(entry: dict[str, Any], provider_key: str) -> CatalogModelSpec:
    return CatalogModelSpec(
        purpose=entry.get("purpose"),
        vision=entry.get("vision"),
        context_window=entry.get("context_window"),
        reasoning=entry.get("reasoning"),
        tool_call=entry.get("tool_call"),
        max_embedding_dimension=entry.get("max_embedding_dimension"),
        input_cost_per_million=_safe_cost_rate(entry.get("input_cost_per_million")),
        output_cost_per_million=_safe_cost_rate(entry.get("output_cost_per_million")),
        cache_read_cost_per_million=_safe_cost_rate(entry.get("cache_read_cost_per_million")),
        cache_write_cost_per_million=_safe_cost_rate(entry.get("cache_write_cost_per_million")),
        matched=True,
        provider_key=provider_key,
    )


def _normalize_model(raw: dict[str, Any]) -> dict[str, Any] | None:
    raw_type = str(raw.get("type") or "").strip().lower()
    modalities_raw = raw.get("modalities")
    inputs: set[str] = set()
    outputs: set[str] = set()
    if isinstance(modalities_raw, dict):
        modalities = cast(dict[str, Any], modalities_raw)
        raw_in = modalities.get("input")
        raw_out = modalities.get("output")
        if isinstance(raw_in, list):
            inputs = {
                item.strip().lower() for item in cast(list[Any], raw_in) if isinstance(item, str)
            }
        if isinstance(raw_out, list):
            outputs = {
                item.strip().lower() for item in cast(list[Any], raw_out) if isinstance(item, str)
            }

    purpose: ModelPurpose | None
    if raw_type == "embedding":
        purpose = "embedding"
    elif raw_type in {"rerank", "reranking"}:
        purpose = "rerank"
    elif raw_type in {"", "chat"} and (not outputs or "text" in outputs):
        purpose = "inference"
    else:
        return None

    limit_raw = raw.get("limit")
    context_window: int | None = None
    max_embedding_dimension: int | None = None
    if isinstance(limit_raw, dict):
        limit = cast(dict[str, Any], limit_raw)
        ctx = limit.get("context")
        if isinstance(ctx, int) and not isinstance(ctx, bool) and 512 <= ctx <= 20_000_000:
            context_window = ctx
        if purpose == "embedding":
            dim = limit.get("output")
            if isinstance(dim, int) and not isinstance(dim, bool) and 64 <= dim <= 65536:
                max_embedding_dimension = dim

    vision: bool | None = None
    reasoning: bool | None = None
    tool_call: bool | None = None
    if purpose == "inference":
        if inputs:
            vision = "image" in inputs
        raw_reasoning = raw.get("reasoning")
        if isinstance(raw_reasoning, bool):
            reasoning = raw_reasoning
        raw_tool_call = raw.get("tool_call")
        if isinstance(raw_tool_call, bool):
            tool_call = raw_tool_call

    cost_raw = raw.get("cost")
    input_cost: float | None = None
    output_cost: float | None = None
    cache_read_cost: float | None = None
    cache_write_cost: float | None = None
    if isinstance(cost_raw, dict):
        cost_map = cast(dict[str, Any], cost_raw)
        input_cost = _safe_cost_rate(cost_map.get("input"))
        output_cost = _safe_cost_rate(cost_map.get("output"))
        cache_read_cost = _safe_cost_rate(cost_map.get("cache_read"))
        cache_write_cost = _safe_cost_rate(cost_map.get("cache_write"))

    return {
        "purpose": purpose,
        "vision": vision,
        "context_window": context_window,
        "reasoning": reasoning,
        "tool_call": tool_call,
        "max_embedding_dimension": max_embedding_dimension,
        "input_cost_per_million": input_cost,
        "output_cost_per_million": output_cost,
        "cache_read_cost_per_million": cache_read_cost,
        "cache_write_cost_per_million": cache_write_cost,
    }


def normalize_models_dev_payload(raw: Any) -> tuple[dict[str, Any], int, int]:
    """Extract compact provider/model index from raw models.dev/api.json payload."""
    if not isinstance(raw, dict):
        raise ControlError(502, "model_catalog_invalid", "models.dev 返回的数据格式无效。")

    raw_dict = cast(dict[Any, Any], raw)
    providers: dict[str, dict[str, dict[str, Any]]] = {}
    by_host: dict[str, list[str]] = {}
    total_models = 0

    for provider_key, provider_val in raw_dict.items():
        if not isinstance(provider_key, str) or not isinstance(provider_val, dict):
            continue
        provider_map = cast(dict[str, Any], provider_val)
        raw_models = provider_map.get("models")
        if not isinstance(raw_models, dict):
            continue
        models_map = cast(dict[Any, Any], raw_models)
        normalized_models: dict[str, dict[str, Any]] = {}
        for model_key, model_val in models_map.items():
            if not isinstance(model_key, str) or not isinstance(model_val, dict):
                continue
            model_dict = cast(dict[str, Any], model_val)
            spec = _normalize_model(model_dict)
            if spec is None:
                continue
            canonical_id = str(model_dict.get("id") or model_key).strip().lower()
            if not canonical_id:
                continue
            normalized_models[canonical_id] = spec
            key_lower = model_key.strip().lower()
            if key_lower and key_lower != canonical_id:
                normalized_models[key_lower] = spec
        if not normalized_models:
            continue
        pkey = provider_key.strip().lower()
        providers[pkey] = normalized_models
        total_models += len(normalized_models)
        api_url = provider_map.get("api")
        if isinstance(api_url, str):
            host = _extract_host(api_url)
            if host:
                by_host.setdefault(host, [])
                if pkey not in by_host[host]:
                    by_host[host].append(pkey)

    if not providers:
        raise ControlError(502, "model_catalog_invalid", "models.dev 未包含有效的模型目录数据。")
    return {"providers": providers, "by_host": by_host}, len(providers), total_models


def _snapshot_from_row(row: dict[str, Any]) -> _CatalogSnapshot:
    raw_entries = row.get("entries")
    entries: dict[str, Any] = (
        cast(dict[str, Any], raw_entries) if isinstance(raw_entries, dict) else {}
    )
    raw_providers = entries.get("providers")
    providers: dict[str, dict[str, dict[str, Any]]] = (
        cast(dict[str, dict[str, dict[str, Any]]], raw_providers)
        if isinstance(raw_providers, dict)
        else {}
    )
    raw_by_host = entries.get("by_host")
    by_host: dict[str, list[str]] = (
        cast(dict[str, list[str]], raw_by_host) if isinstance(raw_by_host, dict) else {}
    )
    return _CatalogSnapshot(
        source_url=str(row.get("source_url") or ""),
        provider_count=int(row.get("provider_count") or 0),
        model_count=int(row.get("model_count") or 0),
        synced_at=row.get("synced_at"),
        providers=providers,
        by_host=by_host,
    )


async def load_catalog_snapshot(
    conn: Conn, settings: Settings, *, auto_sync: bool = True
) -> _CatalogSnapshot:
    """Return cached models.dev snapshot; loads from DB and optionally auto-syncs once."""
    global _cached_snapshot
    if _cached_snapshot is not None:
        return _cached_snapshot

    row = await fetch_one(
        conn,
        "SELECT source_url, provider_count, model_count, entries, synced_at "
        "FROM control_model_catalog_cache WHERE id=%s",
        (_CACHE_ID,),
    )
    if row is not None:
        _cached_snapshot = _snapshot_from_row(row)
        return _cached_snapshot

    if auto_sync and settings.environment != "test" and settings.model_catalog_url.strip():
        try:
            await sync_model_catalog(conn, settings)
            if _cached_snapshot is not None:
                return _cached_snapshot
        except ControlError:
            pass

    return _CatalogSnapshot(
        source_url=settings.model_catalog_url,
        provider_count=0,
        model_count=0,
        synced_at=None,
        providers={},
        by_host={},
    )


async def sync_model_catalog(
    conn: Conn,
    settings: Settings,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> ModelCatalogStatus:
    """Fetch fresh models.dev/api.json, persist to PostgreSQL cache, and refresh memory."""
    global _cached_snapshot
    url = settings.model_catalog_url.strip()
    if not url:
        raise ControlError(422, "model_catalog_disabled", "未配置 models.dev 能力库地址。")
    parsed = urlparse(url)
    if parsed.scheme != "https" and transport is None:
        raise ControlError(422, "model_catalog_invalid_url", "模型能力库地址必须使用 HTTPS。")

    async with _sync_lock:
        try:
            async with httpx.AsyncClient(
                timeout=settings.model_catalog_timeout_seconds,
                follow_redirects=True,
                transport=transport,
            ) as client:
                response = await client.get(url)
        except httpx.TimeoutException:
            raise ControlError(
                504, "model_catalog_timeout", "拉取 models.dev 能力库超时。"
            ) from None
        except httpx.RequestError:
            raise ControlError(
                502, "model_catalog_unreachable", "无法连接 models.dev 能力库，请检查网络。"
            ) from None

        if not response.is_success:
            raise ControlError(
                502,
                "model_catalog_unreachable",
                f"拉取 models.dev 能力库失败（HTTP {response.status_code}）。",
            )

        try:
            raw_payload = response.json()
        except ValueError:
            raise ControlError(
                502, "model_catalog_invalid", "models.dev 返回的 JSON 无法解析。"
            ) from None

        entries, provider_count, model_count = normalize_models_dev_payload(raw_payload)
        row = await fetch_one(
            conn,
            "INSERT INTO control_model_catalog_cache "
            "(id, source_url, provider_count, model_count, entries, synced_at) "
            "VALUES (%s, %s, %s, %s, %s, now()) "
            "ON CONFLICT (id) DO UPDATE SET "
            "source_url=EXCLUDED.source_url, "
            "provider_count=EXCLUDED.provider_count, "
            "model_count=EXCLUDED.model_count, "
            "entries=EXCLUDED.entries, "
            "synced_at=now() "
            "RETURNING source_url, provider_count, model_count, entries, synced_at",
            (_CACHE_ID, url, provider_count, model_count, Jsonb(entries)),
        )
        assert row is not None
        snapshot = _snapshot_from_row(row)
        _cached_snapshot = snapshot
        return snapshot.status()
