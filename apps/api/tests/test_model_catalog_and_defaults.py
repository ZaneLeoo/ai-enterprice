"""Offline unit and route tests for V2-26 models.dev catalog, defaults, and vision guards."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from pydantic import SecretStr

from eap_api.admin_auth import require_admin
from eap_api.compaction_service import ContextCompactionService
from eap_api.config import Settings, get_settings
from eap_api.control_errors import ControlError
from eap_api.control_models import ModelConfig, ModelWrite, insert_model
from eap_api.identity import Principal
from eap_api.knowledge_engine import chat_provider
from eap_api.main import create_app
from eap_api.model_catalog import (
    clear_catalog_memory_cache,
    load_catalog_snapshot,
    normalize_models_dev_payload,
    sync_model_catalog,
)
from eap_api.model_config import ModelSettings
from eap_api.run_manager import RunManager
from eap_api.secret_vault import seal
from eap_api.store import Identity
from eap_api.store_dependencies import get_store

TEST_RESOURCE_KEY = Fernet.generate_key().decode("ascii")
TEST_API_KEY = "sk-offline-test-key"


def _make_settings() -> Settings:
    return Settings(
        environment="test",
        resource_key=SecretStr(TEST_RESOURCE_KEY),
        model_catalog_url="https://models.dev/api.json",
    )


def _sample_models_dev_payload() -> dict[str, Any]:
    return {
        "deepseek": {
            "id": "deepseek",
            "api": "https://api.deepseek.com/v1",
            "models": {
                "deepseek-chat": {
                    "id": "deepseek-chat",
                    "type": "chat",
                    "reasoning": False,
                    "tool_call": True,
                    "modalities": {"input": ["text"], "output": ["text"]},
                    "limit": {"context": 131072, "output": 8192},
                }
            },
        },
        "openai": {
            "id": "openai",
            "api": "https://api.openai.com/v1",
            "models": {
                "gpt-4o": {
                    "id": "gpt-4o",
                    "reasoning": False,
                    "tool_call": True,
                    "modalities": {"input": ["text", "image"], "output": ["text"]},
                    "limit": {"context": 128000, "output": 16384},
                },
                "text-embedding-3-large": {
                    "id": "text-embedding-3-large",
                    "type": "embedding",
                    "modalities": {"input": ["text"], "output": ["embedding"]},
                    "limit": {"context": 8191, "output": 3072},
                },
                "dall-e-3": {
                    "id": "dall-e-3",
                    "type": "image",
                    "modalities": {"input": ["text"], "output": ["image"]},
                },
                "sora-2": {
                    "id": "sora-2",
                    "type": "video",
                    "modalities": {"input": ["text"], "output": ["video"]},
                },
                "tts-1": {
                    "id": "tts-1",
                    "type": "speech",
                    "modalities": {"input": ["text"], "output": ["audio"]},
                },
                "whisper-1": {
                    "id": "whisper-1",
                    "type": "transcription",
                    "modalities": {"input": ["audio"], "output": ["text"]},
                },
                "gpt-image-1": {
                    "id": "gpt-image-1",
                    "modalities": {"input": ["text"], "output": ["image"]},
                },
            },
        },
        "siliconflow-cn": {
            "id": "siliconflow-cn",
            "api": "https://api.siliconflow.cn/v1",
            "models": {
                "BAAI/bge-reranker-v2-m3": {
                    "id": "BAAI/bge-reranker-v2-m3",
                    "type": "reranking",
                    "limit": {"context": 8192},
                }
            },
        },
    }


@pytest.fixture(autouse=True)
def _reset_catalog_cache() -> None:
    clear_catalog_memory_cache()


class _FakeCursor:
    def __init__(self, rows: list[dict[str, Any]], rowcount: int = 0) -> None:
        self._rows = rows
        self.rowcount = rowcount

    async def fetchone(self) -> dict[str, Any] | None:
        return self._rows[0] if self._rows else None

    async def fetchall(self) -> list[dict[str, Any]]:
        return list(self._rows)


def _unwrap_jsonb(value: Any) -> Any:
    return value.obj if hasattr(value, "obj") else value


def _empty_dict() -> dict[Any, Any]:
    return {}


def _empty_list() -> list[dict[str, Any]]:
    return []


@dataclass
class _FakeCatalogDB:
    settings: Settings
    catalog_cache: dict[str, dict[str, Any]] = field(default_factory=_empty_dict)
    models: dict[str, dict[str, Any]] = field(default_factory=_empty_dict)
    versions: dict[tuple[str, int], dict[str, Any]] = field(default_factory=_empty_dict)
    defaults: dict[str, str | None] | None = None
    runs: list[dict[str, Any]] = field(default_factory=_empty_list)

    def seed_model(
        self,
        model_id: str,
        display_name: str,
        config: dict[str, Any],
        *,
        enabled: bool = True,
        version: int = 1,
    ) -> None:
        now = datetime(2026, 11, 21, 12, 0, tzinfo=UTC)
        self.models[model_id] = {
            "id": model_id,
            "display_name": display_name,
            "enabled": enabled,
            "current_version": version,
            "updated_at": now,
        }
        self.versions[(model_id, version)] = {
            "model_id": model_id,
            "version": version,
            "config": config,
            "encrypted_key": seal(self.settings, SecretStr(TEST_API_KEY)),
        }

    def seed_catalog_from_payload(self, payload: dict[str, Any]) -> None:
        entries, provider_count, model_count = normalize_models_dev_payload(payload)
        self.catalog_cache["models.dev"] = {
            "id": "models.dev",
            "source_url": self.settings.model_catalog_url,
            "provider_count": provider_count,
            "model_count": model_count,
            "entries": entries,
            "synced_at": datetime(2026, 11, 21, 12, 0, tzinfo=UTC),
        }

    async def execute(self, sql: str, params: tuple[Any, ...] = ()) -> _FakeCursor:
        norm = " ".join(sql.split())
        now = datetime(2026, 11, 21, 12, 0, tzinfo=UTC)

        if norm.startswith(
            "SELECT source_url, provider_count, model_count, entries, synced_at FROM control_model_catalog_cache"
        ):
            row = self.catalog_cache.get(str(params[0]))
            return _FakeCursor([row] if row is not None else [])

        if norm.startswith("INSERT INTO control_model_catalog_cache"):
            cache_id, url, provider_count, model_count, entries = params
            row = {
                "id": str(cache_id),
                "source_url": str(url),
                "provider_count": int(provider_count),
                "model_count": int(model_count),
                "entries": _unwrap_jsonb(entries),
                "synced_at": now,
            }
            self.catalog_cache[str(cache_id)] = row
            return _FakeCursor([row], rowcount=1)

        if norm.startswith("SELECT m.id, m.current_version, v.config FROM control_models m"):
            rows: list[dict[str, Any]] = []
            for model in self.models.values():
                ver = self.versions[(model["id"], model["current_version"])]
                rows.append(
                    {
                        "id": model["id"],
                        "current_version": model["current_version"],
                        "config": ver["config"],
                    }
                )
            return _FakeCursor(rows)

        if norm.startswith(
            "UPDATE control_model_versions SET config=%s WHERE model_id=%s AND version=%s"
        ):
            cfg, model_id, version = params
            self.versions[(str(model_id), int(version))]["config"] = _unwrap_jsonb(cfg)
            return _FakeCursor([], rowcount=1)

        if norm.startswith("SELECT m.*,v.config,v.encrypted_key,v.version FROM control_models m"):
            model_id, version = params
            model = self.models.get(str(model_id))
            if model is None:
                return _FakeCursor([])
            target_ver = model["current_version"] if version is None else int(version)
            ver = self.versions.get((str(model_id), target_ver))
            if ver is None:
                return _FakeCursor([])
            return _FakeCursor([{**model, **ver}])

        if norm.startswith(
            "SELECT m.enabled,v.version,v.config,v.encrypted_key FROM control_models m"
        ):
            version, model_id = params
            model = self.models.get(str(model_id))
            if model is None:
                return _FakeCursor([])
            target_ver = model["current_version"] if version is None else int(version)
            ver = self.versions.get((str(model_id), target_ver))
            if ver is None:
                return _FakeCursor([])
            return _FakeCursor(
                [
                    {
                        "enabled": model["enabled"],
                        "version": ver["version"],
                        "config": ver["config"],
                        "encrypted_key": ver["encrypted_key"],
                    }
                ]
            )

        if norm.startswith("SELECT id FROM control_models WHERE id=%s FOR UPDATE"):
            model = self.models.get(str(params[0]))
            return _FakeCursor([{"id": model["id"]}] if model is not None else [])

        if norm.startswith("INSERT INTO control_models(id,display_name,enabled)"):
            model_id, display_name, enabled = params
            self.models[str(model_id)] = {
                "id": str(model_id),
                "display_name": str(display_name),
                "enabled": bool(enabled),
                "current_version": 1,
                "updated_at": now,
            }
            return _FakeCursor([], rowcount=1)

        if norm.startswith(
            "INSERT INTO control_model_versions(model_id,version,config,encrypted_key)"
        ):
            if len(params) == 3:
                model_id, cfg, encrypted = params
                version = 1
            else:
                model_id, version, cfg, encrypted = params
            self.versions[(str(model_id), int(version))] = {
                "model_id": str(model_id),
                "version": int(version),
                "config": _unwrap_jsonb(cfg),
                "encrypted_key": encrypted,
            }
            return _FakeCursor([], rowcount=1)

        if norm.startswith(
            "UPDATE control_models SET display_name=%s,enabled=%s,current_version=%s"
        ):
            display_name, enabled, version, model_id = params
            model = self.models[str(model_id)]
            model["display_name"] = str(display_name)
            model["enabled"] = bool(enabled)
            model["current_version"] = int(version)
            model["updated_at"] = now
            return _FakeCursor([], rowcount=1)

        if norm.startswith(
            "SELECT llm_model_id, vision_model_id, embedding_model_id, rerank_model_id FROM control_system_default_models"
        ):
            if self.defaults is None:
                return _FakeCursor([])
            return _FakeCursor([self.defaults])

        if norm.startswith("SELECT m.id, m.enabled, v.config FROM control_models m"):
            ids = set(params[0])
            rows: list[dict[str, Any]] = []
            for model_id, model in self.models.items():
                if model_id in ids:
                    ver = self.versions[(model_id, model["current_version"])]
                    rows.append(
                        {
                            "id": model_id,
                            "enabled": model["enabled"],
                            "config": ver["config"],
                        }
                    )
            return _FakeCursor(rows)

        if norm.startswith("INSERT INTO control_system_default_models"):
            llm_id, vision_id, embedding_id, rerank_id = params
            self.defaults = {
                "llm_model_id": llm_id,
                "vision_model_id": vision_id,
                "embedding_model_id": embedding_id,
                "rerank_model_id": rerank_id,
            }
            return _FakeCursor([], rowcount=1)

        if norm.startswith("SELECT snapshot FROM chat_runs"):
            return _FakeCursor([{"snapshot": r["snapshot"]} for r in self.runs])

        raise AssertionError(f"Unexpected SQL: {norm}")

    @asynccontextmanager
    async def transaction(self) -> AsyncGenerator[_FakeCatalogDB, None]:
        yield self


class _FakePool:
    def __init__(self, db: _FakeCatalogDB) -> None:
        self.db = db

    @asynccontextmanager
    async def connection(self) -> AsyncGenerator[_FakeCatalogDB, None]:
        yield self.db


class _FakeStore:
    def __init__(self, db: _FakeCatalogDB) -> None:
        self.pool = _FakePool(db)


def _mock_async_client_factory(
    monkeypatch: pytest.MonkeyPatch, transport: httpx.AsyncBaseTransport
) -> None:
    real_async_client = httpx.AsyncClient

    def make_client(*args: Any, **kwargs: Any) -> httpx.AsyncClient:
        kwargs["transport"] = transport
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr("eap_api.model_catalog.httpx.AsyncClient", make_client)


def _mock_sync_client_factory(
    monkeypatch: pytest.MonkeyPatch, transport: httpx.BaseTransport
) -> None:
    real_client = httpx.Client

    def make_client(*args: Any, **kwargs: Any) -> httpx.Client:
        kwargs["transport"] = transport
        return real_client(*args, **kwargs)

    monkeypatch.setattr("eap_api.model_probe.httpx.Client", make_client)


def test_normalize_models_dev_payload_and_exact_lookup() -> None:
    entries, provider_count, model_count = normalize_models_dev_payload(
        _sample_models_dev_payload()
    )
    assert provider_count == 3
    assert model_count == 4

    openai_models = entries["providers"]["openai"]
    assert set(openai_models.keys()) == {"gpt-4o", "text-embedding-3-large"}
    for media_id in ("dall-e-3", "sora-2", "tts-1", "whisper-1", "gpt-image-1"):
        assert media_id not in openai_models

    settings = _make_settings()
    db = _FakeCatalogDB(settings)
    db.seed_catalog_from_payload(_sample_models_dev_payload())
    snapshot = asyncio.run(load_catalog_snapshot(db, settings, auto_sync=False))  # type: ignore[arg-type]

    text_spec = snapshot.lookup("deepseek-chat", "https://api.deepseek.com/v1")
    assert text_spec.matched is True
    assert text_spec.purpose == "inference"
    assert text_spec.vision is False
    assert text_spec.context_window == 131072
    assert text_spec.reasoning is False
    assert text_spec.tool_call is True

    vision_spec = snapshot.lookup("models/gpt-4o", "https://api.openai.com/v1")
    assert vision_spec.matched is True
    assert vision_spec.purpose == "inference"
    assert vision_spec.vision is True
    assert vision_spec.context_window == 128000

    embed_spec = snapshot.lookup("text-embedding-3-large", "https://api.openai.com/v1")
    assert embed_spec.matched is True
    assert embed_spec.purpose == "embedding"
    assert embed_spec.vision is None
    assert embed_spec.context_window == 8191
    assert embed_spec.max_embedding_dimension == 3072

    rerank_spec = snapshot.lookup("BAAI/bge-reranker-v2-m3", "https://api.siliconflow.cn/v1")
    assert rerank_spec.matched is True
    assert rerank_spec.purpose == "rerank"
    assert rerank_spec.context_window == 8192

    # Unknown custom models must NEVER be guessed by name prefix/substring.
    for unknown_name in ("custom-qwen-vl-128k", "my-bge-rerank"):
        miss = snapshot.lookup(unknown_name)
        assert miss.matched is False
        assert miss.purpose is None
        assert miss.vision is None
        assert miss.context_window is None


def test_sync_model_catalog_and_route_backfill_only_null_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _make_settings()
    db = _FakeCatalogDB(settings)
    payload = _sample_models_dev_payload()

    transport = httpx.MockTransport(
        lambda request: (
            httpx.Response(200, json=payload)
            if str(request.url) == "https://models.dev/api.json"
            else httpx.Response(404)
        )
    )

    async def check_direct_sync() -> None:
        status = await sync_model_catalog(db, settings, transport=transport)  # type: ignore[arg-type]
        assert status.provider_count == 3
        assert status.model_count == 4
        assert "models.dev" in db.catalog_cache

    asyncio.run(check_direct_sync())
    clear_catalog_memory_cache()

    db.seed_model(
        "m-null",
        "自动补全模型",
        {
            "base_url": "https://api.openai.com/v1",
            "provider": "openai-compatible",
            "model_name": "gpt-4o",
            "purpose": None,
            "vision": None,
            "context_window": None,
        },
    )
    db.seed_model(
        "m-explicit",
        "管理员显式关闭视觉",
        {
            "base_url": "https://api.openai.com/v1",
            "provider": "openai-compatible",
            "model_name": "gpt-4o",
            "purpose": "inference",
            "vision": False,
            "context_window": 32768,
        },
    )
    db.seed_model(
        "m-unknown",
        "未命中目录模型",
        {
            "base_url": "https://api.openai.com/v1",
            "provider": "openai-compatible",
            "model_name": "custom-qwen-vl-128k",
            "purpose": None,
            "vision": None,
            "context_window": None,
        },
    )

    _mock_async_client_factory(monkeypatch, transport)
    app = create_app(settings)
    app.dependency_overrides[get_store] = lambda: _FakeStore(db)
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[require_admin] = lambda: "admin"

    with TestClient(app) as client:
        res = client.post("/api/v1/admin/models/catalog/sync")
        assert res.status_code == 200
        assert res.headers.get("cache-control") == "no-store"
        body = res.json()
        assert body["updated_models"] == 1
        assert body["status"]["model_count"] == 4

    null_cfg = db.versions[("m-null", 1)]["config"]
    assert null_cfg["purpose"] == "inference"
    assert null_cfg["vision"] is True
    assert null_cfg["context_window"] == 128000

    explicit_cfg = db.versions[("m-explicit", 1)]["config"]
    assert explicit_cfg["purpose"] == "inference"
    assert explicit_cfg["vision"] is False
    assert explicit_cfg["context_window"] == 32768

    unknown_cfg = db.versions[("m-unknown", 1)]["config"]
    assert unknown_cfg["purpose"] is None
    assert unknown_cfg["vision"] is None
    assert unknown_cfg["context_window"] is None


def test_insert_and_update_model_materialize_catalog_capabilities() -> None:
    settings = _make_settings()
    db = _FakeCatalogDB(settings)
    db.seed_catalog_from_payload(_sample_models_dev_payload())

    async def check_insert() -> None:
        vision_view = await insert_model(
            db,  # type: ignore[arg-type]
            ModelWrite(
                display_name="GPT-4o",
                api_key=SecretStr(TEST_API_KEY),
                config=ModelConfig(
                    base_url="https://api.openai.com/v1",  # type: ignore[arg-type]
                    model_name="gpt-4o",
                ),
            ),
            settings,
        )
        assert vision_view.config.purpose == "inference"
        assert vision_view.config.vision is True
        assert vision_view.config.context_window == 128000
        assert vision_view.capabilities.catalog_matched is True

        embed_view = await insert_model(
            db,  # type: ignore[arg-type]
            ModelWrite(
                display_name="Embedding Large",
                api_key=SecretStr(TEST_API_KEY),
                config=ModelConfig(
                    base_url="https://api.openai.com/v1",  # type: ignore[arg-type]
                    model_name="text-embedding-3-large",
                    thinking=True,
                    vision=True,
                ),
            ),
            settings,
        )
        assert embed_view.config.purpose == "embedding"
        assert embed_view.config.vision is False
        assert embed_view.config.thinking is False
        assert embed_view.config.context_window == 8191
        assert embed_view.capabilities.max_embedding_dimension == 3072

        rerank_view = await insert_model(
            db,  # type: ignore[arg-type]
            ModelWrite(
                display_name="BGE Rerank",
                api_key=SecretStr(TEST_API_KEY),
                config=ModelConfig(
                    base_url="https://api.siliconflow.cn/v1",  # type: ignore[arg-type]
                    model_name="BAAI/bge-reranker-v2-m3",
                    thinking=True,
                ),
            ),
            settings,
        )
        assert rerank_view.config.purpose == "rerank"
        assert rerank_view.config.vision is False
        assert rerank_view.config.thinking is False
        assert rerank_view.config.context_window == 8192

    asyncio.run(check_insert())

    db.seed_model(
        "m-update",
        "待更新模型",
        {
            "base_url": "https://api.openai.com/v1",
            "provider": "auto",
            "model_name": "custom-temp",
            "purpose": None,
            "vision": None,
            "context_window": None,
            "thinking": True,
        },
    )
    app = create_app(settings)
    app.dependency_overrides[get_store] = lambda: _FakeStore(db)
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[require_admin] = lambda: "admin"

    with TestClient(app) as client:
        res_vision = client.put(
            "/api/v1/admin/models/m-update",
            json={
                "display_name": "更新为 GPT-4o",
                "enabled": True,
                "config": {
                    "base_url": "https://api.openai.com/v1",
                    "model_name": "gpt-4o",
                },
            },
        )
        assert res_vision.status_code == 200
        body_vision = res_vision.json()
        assert body_vision["config"]["purpose"] == "inference"
        assert body_vision["config"]["vision"] is True
        assert body_vision["config"]["context_window"] == 128000

        res_rerank = client.put(
            "/api/v1/admin/models/m-update",
            json={
                "display_name": "更新为 Rerank",
                "enabled": True,
                "api_key": TEST_API_KEY,
                "config": {
                    "base_url": "https://api.siliconflow.cn/v1",
                    "model_name": "BAAI/bge-reranker-v2-m3",
                    "purpose": "rerank",
                    "thinking": True,
                    "vision": True,
                },
            },
        )
        assert res_rerank.status_code == 200
        body_rerank = res_rerank.json()
        assert body_rerank["config"]["purpose"] == "rerank"
        assert body_rerank["config"]["vision"] is False
        assert body_rerank["config"]["thinking"] is False
        assert body_rerank["config"]["context_window"] == 8192


def test_system_defaults_validation_and_roundtrip() -> None:
    settings = _make_settings()
    db = _FakeCatalogDB(settings)
    db.seed_model(
        "m-text",
        "纯文本模型",
        {
            "base_url": "https://api.deepseek.com/v1",
            "model_name": "deepseek-chat",
            "purpose": "inference",
            "vision": False,
        },
    )
    db.seed_model(
        "m-vision",
        "视觉模型",
        {
            "base_url": "https://api.openai.com/v1",
            "model_name": "gpt-4o",
            "purpose": "inference",
            "vision": True,
        },
    )
    db.seed_model(
        "m-embed",
        "向量模型",
        {
            "base_url": "https://api.openai.com/v1",
            "model_name": "text-embedding-3-large",
            "purpose": "embedding",
            "vision": False,
            "thinking": False,
        },
    )
    db.seed_model(
        "m-rerank",
        "重排模型",
        {
            "base_url": "https://api.siliconflow.cn/v1",
            "model_name": "BAAI/bge-reranker-v2-m3",
            "purpose": "rerank",
            "vision": False,
            "thinking": False,
        },
    )
    db.seed_model(
        "m-disabled",
        "已停用视觉模型",
        {
            "base_url": "https://api.openai.com/v1",
            "model_name": "gpt-4o",
            "purpose": "inference",
            "vision": True,
        },
        enabled=False,
    )

    app = create_app(settings)
    app.dependency_overrides[get_store] = lambda: _FakeStore(db)
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[require_admin] = lambda: "admin"

    with TestClient(app) as client:
        # Plain text inference model bound to vision slot -> 422
        r_vision = client.put("/api/v1/admin/models/defaults", json={"vision": "m-text"})
        assert r_vision.status_code == 422
        assert r_vision.json()["error"]["code"] == "model_vision_required"

        # Inference model bound to embedding/rerank slot -> 422
        r_embed = client.put("/api/v1/admin/models/defaults", json={"embedding": "m-text"})
        assert r_embed.status_code == 422
        assert r_embed.json()["error"]["code"] == "model_purpose_mismatch"

        r_rerank = client.put("/api/v1/admin/models/defaults", json={"rerank": "m-text"})
        assert r_rerank.status_code == 422
        assert r_rerank.json()["error"]["code"] == "model_purpose_mismatch"

        # Disabled model bound -> 422
        r_disabled = client.put("/api/v1/admin/models/defaults", json={"vision": "m-disabled"})
        assert r_disabled.status_code == 422
        assert r_disabled.json()["error"]["code"] == "model_disabled"

        # Valid 4-slot roundtrip
        r_save = client.put(
            "/api/v1/admin/models/defaults",
            json={
                "llm": "m-text",
                "vision": "m-vision",
                "embedding": "m-embed",
                "rerank": "m-rerank",
            },
        )
        assert r_save.status_code == 200
        assert r_save.headers.get("cache-control") == "no-store"
        assert r_save.json() == {
            "llm": "m-text",
            "vision": "m-vision",
            "embedding": "m-embed",
            "rerank": "m-rerank",
        }

        r_get = client.get("/api/v1/admin/models/defaults")
        assert r_get.status_code == 200
        assert r_get.headers.get("cache-control") == "no-store"
        assert r_get.json() == r_save.json()

        # Clear slots with None
        r_clear = client.put(
            "/api/v1/admin/models/defaults",
            json={"llm": "m-text", "vision": None, "embedding": None, "rerank": None},
        )
        assert r_clear.status_code == 200
        assert r_clear.json() == {
            "llm": "m-text",
            "vision": None,
            "embedding": None,
            "rerank": None,
        }


def test_discover_provider_models_merges_catalog_capabilities(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _make_settings()
    db = _FakeCatalogDB(settings)
    db.seed_catalog_from_payload(_sample_models_dev_payload())

    transport = httpx.MockTransport(
        lambda request: (
            httpx.Response(
                200,
                json={
                    "data": [
                        {"id": "gpt-4o", "owned_by": "openai"},
                        {"id": "text-embedding-3-large", "owned_by": "openai"},
                        {"id": "custom-unmatched-model", "owned_by": "local"},
                    ]
                },
            )
            if str(request.url) == "https://api.openai.com/v1/models"
            else httpx.Response(404)
        )
    )
    _mock_sync_client_factory(monkeypatch, transport)

    app = create_app(settings)
    app.dependency_overrides[get_store] = lambda: _FakeStore(db)
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[require_admin] = lambda: "admin"

    with TestClient(app) as client:
        res = client.post(
            "/api/v1/admin/models/discover",
            json={
                "base_url": "https://api.openai.com/v1",
                "provider": "openai-compatible",
                "api_key": TEST_API_KEY,
            },
        )
        assert res.status_code == 200
        models = {item["id"]: item for item in res.json()["models"]}

    assert models["gpt-4o"]["catalog_matched"] is True
    assert models["gpt-4o"]["purpose"] == "inference"
    assert models["gpt-4o"]["vision"] is True
    assert models["gpt-4o"]["context_length"] == 128000
    assert models["gpt-4o"]["reasoning"] is False
    assert models["gpt-4o"]["tool_call"] is True

    assert models["text-embedding-3-large"]["catalog_matched"] is True
    assert models["text-embedding-3-large"]["purpose"] == "embedding"
    assert models["text-embedding-3-large"]["vision"] is False
    assert models["text-embedding-3-large"]["context_length"] == 8191
    assert models["text-embedding-3-large"]["max_embedding_dimension"] == 3072
    assert models["text-embedding-3-large"]["reasoning"] is None
    assert models["text-embedding-3-large"]["tool_call"] is None

    assert models["custom-unmatched-model"]["catalog_matched"] is False
    assert models["custom-unmatched-model"]["purpose"] is None
    assert models["custom-unmatched-model"]["vision"] is None


def test_compaction_and_run_manager_auxiliary_model_selection() -> None:
    settings = _make_settings()
    db = _FakeCatalogDB(settings)
    db.seed_model(
        "m-default-llm",
        "系统默认 LLM",
        {
            "base_url": "https://api.deepseek.com/v1",
            "model_name": "deepseek-chat",
            "purpose": "inference",
            "vision": False,
        },
    )
    db.seed_model(
        "m-session",
        "当前会话模型",
        {
            "base_url": "https://api.openai.com/v1",
            "model_name": "gpt-4o",
            "purpose": "inference",
            "vision": True,
        },
    )
    db.runs.append({"snapshot": {"model_id": "m-session", "model_version": 1}})

    store = _FakeStore(db)
    compaction = ContextCompactionService(store, settings)  # type: ignore[arg-type]
    manager = RunManager(store, settings)  # type: ignore[arg-type]
    principal = Principal(
        identity=Identity(),
        username="dylan",
        display_name="Dylan",
        role_ids=frozenset(),
    )
    session_fallback = ModelSettings(
        base_url="https://api.openai.com/v1",  # type: ignore[arg-type]
        name="gpt-4o",
        api_key=SecretStr(TEST_API_KEY),
    )

    async def check() -> None:
        # 1. With system default LLM configured -> prefer system default LLM
        db.defaults = {
            "llm_model_id": "m-default-llm",
            "vision_model_id": None,
            "embedding_model_id": None,
            "rerank_model_id": None,
        }
        compact_model = await compaction._resolve_session_model("sess-1", principal)  # pyright: ignore[reportPrivateUsage]
        assert compact_model.name == "deepseek-chat"

        aux_model = await manager._resolve_auxiliary_model(session_fallback)  # pyright: ignore[reportPrivateUsage]
        assert aux_model.name == "deepseek-chat"

        # 2. Without system default LLM -> fall back to session model
        db.defaults = None
        compact_fallback = await compaction._resolve_session_model("sess-1", principal)  # pyright: ignore[reportPrivateUsage]
        assert compact_fallback.name == "gpt-4o"

        aux_fallback = await manager._resolve_auxiliary_model(session_fallback)  # pyright: ignore[reportPrivateUsage]
        assert aux_fallback.name == "gpt-4o"

        await manager.close()

    asyncio.run(check())


def test_knowledge_engine_chat_provider_strictly_requires_vision() -> None:
    settings = _make_settings()
    db = _FakeCatalogDB(settings)
    db.seed_model(
        "m-untyped",
        "未标注用途和视觉",
        {
            "base_url": "https://api.openai.com/v1",
            "model_name": "custom-model",
            "purpose": None,
            "vision": None,
        },
    )
    db.seed_model(
        "m-text-none",
        "推理但未标注视觉",
        {
            "base_url": "https://api.openai.com/v1",
            "model_name": "custom-text",
            "purpose": "inference",
            "vision": None,
        },
    )
    db.seed_model(
        "m-text-false",
        "明确纯文本",
        {
            "base_url": "https://api.deepseek.com/v1",
            "model_name": "deepseek-chat",
            "purpose": "inference",
            "vision": False,
        },
    )
    db.seed_model(
        "m-vision-true",
        "明确支持视觉",
        {
            "base_url": "https://api.openai.com/v1",
            "model_name": "gpt-4o",
            "purpose": "inference",
            "vision": True,
        },
    )

    async def check() -> None:
        for rejected_id in ("m-untyped", "m-text-none", "m-text-false"):
            with pytest.raises(ControlError) as exc:
                await chat_provider(db, settings, rejected_id, require_vision=True)  # type: ignore[arg-type]
            assert exc.value.status == 422
            assert exc.value.code == "model_vision_required"

        provider_cfg, version = await chat_provider(
            db,  # type: ignore[arg-type]
            settings,
            "m-vision-true",
            require_vision=True,
        )
        assert provider_cfg is not None
        assert provider_cfg["model"] == "gpt-4o"
        assert version == 1

    asyncio.run(check())
