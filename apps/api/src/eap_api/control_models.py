"""Versioned model settings and write-only credentials."""

import asyncio
from datetime import datetime
from time import perf_counter
from typing import Annotated, Any, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, Query, Response
from psycopg.errors import ForeignKeyViolation, UniqueViolation
from psycopg.types.json import Jsonb
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    HttpUrl,
    SecretStr,
    StringConstraints,
    ValidationError,
)

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.config import Settings, get_settings
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.embedding import embed
from eap_api.knowledge_rerank import rerank
from eap_api.model_catalog import (
    CatalogModelSpec,
    ModelCatalogStatus,
    load_catalog_snapshot,
    sync_model_catalog,
)
from eap_api.model_config import ModelPurpose, ModelSettings, load_model_settings
from eap_api.model_probe import (
    DiscoveredModel,
    DiscoveryResult,
    ModelProbeError,
    ProbeResult,
    discover_models,
    probe_model,
)
from eap_api.secret_vault import seal, unseal

SettingsDep = Annotated[Settings, Depends(get_settings)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
router = APIRouter(
    prefix=f"{ADMIN_PATH}/models", dependencies=[Depends(require_admin)], tags=["admin-models"]
)


class ModelConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_url: HttpUrl
    provider: Literal["auto", "openai-compatible", "deepseek"] = "auto"
    model_name: str = Field(min_length=1, max_length=256)
    purpose: ModelPurpose | None = None
    thinking: bool = True
    credential_name: str | None = Field(default=None, max_length=100)
    vision: bool | None = None
    context_window: int | None = Field(default=None, ge=512, le=20_000_000)
    timeout_seconds: float = Field(default=90, ge=1, le=120, allow_inf_nan=False)
    probe_max_tokens: int = Field(default=128, ge=16, le=4096)
    temperature: float | None = Field(default=None, ge=0, le=2, allow_inf_nan=False)

    def require_purpose(self, purpose: ModelPurpose) -> None:
        if self.purpose is not None and self.purpose != purpose:
            label = {"inference": "模型推理", "embedding": "Embedding", "rerank": "Rerank"}[purpose]
            raise ControlError(422, "model_purpose_mismatch", f"请选择用途为 {label} 的模型。")

    def runtime_settings(self, api_key: SecretStr, settings: Settings) -> ModelSettings:
        url = self.base_url
        hosts = {
            part.strip().lower() for part in settings.model_allowed_hosts.split(",") if part.strip()
        }
        if (
            url.scheme != "https"
            or url.host not in hosts
            or url.username
            or url.password
            or url.query
            or url.fragment
        ):
            raise ControlError(
                422, "model_endpoint_not_allowed", "请使用部署允许的 HTTPS 模型地址。"
            )
        try:
            return ModelSettings(
                base_url=url,
                provider=self.provider,
                name=self.model_name,
                api_key=api_key,
                thinking=self.thinking,
                timeout_seconds=self.timeout_seconds,
                probe_max_tokens=self.probe_max_tokens,
                temperature=self.temperature,
                vision=self.vision,
            )
        except ValidationError:
            raise ControlError(
                422, "invalid_model_config", "模型名称或 API Key 格式不正确。"
            ) from None


def retrieval_model_settings(
    settings: Settings, model: ModelSettings, purpose: Literal["embedding", "rerank"]
) -> Settings:
    return settings.model_copy(
        update={
            f"{purpose}_base_url": str(model.base_url).rstrip("/"),
            f"{purpose}_model": model.name,
            f"{purpose}_api_key": model.api_key,
        }
    )


class ModelWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: Label
    enabled: bool = True
    config: ModelConfig
    api_key: SecretStr | None = Field(default=None, max_length=4096)
    source_model_id: str | None = Field(default=None, max_length=100)


class ModelCapabilities(BaseModel):
    model_config = ConfigDict(extra="forbid")
    purpose: ModelPurpose | None = None
    vision: bool | None = None
    context_window: int | None = None
    reasoning: bool | None = None
    tool_call: bool | None = None
    max_embedding_dimension: int | None = None
    catalog_matched: bool = False


class ModelView(BaseModel):
    id: str
    display_name: str
    enabled: bool
    current_version: int
    config: ModelConfig
    capabilities: ModelCapabilities = Field(default_factory=ModelCapabilities)
    updated_at: datetime
    has_key: Literal[True] = True


SystemDefaultSlot = Literal["llm", "vision", "embedding", "rerank"]


class SystemDefaultModels(BaseModel):
    model_config = ConfigDict(extra="forbid")
    llm: str | None = Field(default=None, max_length=100)
    vision: str | None = Field(default=None, max_length=100)
    embedding: str | None = Field(default=None, max_length=100)
    rerank: str | None = Field(default=None, max_length=100)


class ModelCatalogSyncResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: ModelCatalogStatus
    updated_models: int = 0


class ModelDiscoverRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_url: HttpUrl
    provider: Literal["auto", "openai-compatible", "deepseek"] = "auto"
    api_key: SecretStr | None = Field(default=None, max_length=4096)
    source_model_id: str | None = Field(default=None, max_length=100)


class ModelTestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    purpose: ModelPurpose | None = None


def missing_model() -> ControlError:
    return ControlError(404, "model_not_found", "模型不存在。")


def _apply_catalog_defaults(cfg: ModelConfig, spec: CatalogModelSpec) -> None:
    """Materialize authoritative models.dev fields when omitted by caller."""
    if cfg.purpose is None and spec.purpose is not None:
        cfg.purpose = spec.purpose
    if cfg.context_window is None and spec.context_window is not None:
        cfg.context_window = spec.context_window
    if cfg.purpose in {"embedding", "rerank"}:
        cfg.vision = False
        cfg.thinking = False
    elif cfg.vision is None and spec.vision is not None:
        cfg.vision = spec.vision


def _build_capabilities(cfg: ModelConfig, spec: CatalogModelSpec) -> ModelCapabilities:
    is_inference = cfg.purpose == "inference"
    return ModelCapabilities(
        purpose=cfg.purpose,
        vision=cfg.vision if is_inference else (False if cfg.purpose is not None else cfg.vision),
        context_window=cfg.context_window,
        reasoning=(spec.reasoning if spec.reasoning is not None else cfg.thinking)
        if is_inference
        else None,
        tool_call=spec.tool_call if is_inference else None,
        max_embedding_dimension=spec.max_embedding_dimension
        if cfg.purpose == "embedding"
        else None,
        catalog_matched=spec.matched,
    )


def _model_view(row: dict[str, Any], spec: CatalogModelSpec) -> ModelView:
    cfg = ModelConfig.model_validate(row["config"])
    return ModelView(
        id=str(row["id"]),
        display_name=str(row["display_name"]),
        enabled=bool(row["enabled"]),
        current_version=int(row["current_version"]),
        config=cfg,
        capabilities=_build_capabilities(cfg, spec),
        updated_at=row["updated_at"],
    )


async def model_version(conn: Conn, model_id: str, version: int | None = None) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        """SELECT m.*,v.config,v.encrypted_key,v.version
        FROM control_models m JOIN control_model_versions v ON v.model_id=m.id
        WHERE m.id=%s AND v.version=COALESCE(%s,m.current_version)""",
        (model_id, version),
    )
    if row is None:
        raise missing_model()
    return row


def _validate_slot_capability(slot: SystemDefaultSlot, cfg: ModelConfig, enabled: bool) -> None:
    if not enabled:
        raise ControlError(422, "model_disabled", "默认模型必须处于启用状态。")
    if slot == "llm":
        if cfg.purpose != "inference":
            raise ControlError(
                422, "model_purpose_mismatch", "系统推理与辅助模型必须为模型推理用途。"
            )
    elif slot == "vision":
        if cfg.purpose != "inference" or cfg.vision is not True:
            raise ControlError(
                422, "model_vision_required", "默认视觉解析模型必须为支持图片输入的推理模型。"
            )
    elif slot == "embedding":
        if cfg.purpose != "embedding":
            raise ControlError(422, "model_purpose_mismatch", "默认 Embedding 模型用途不匹配。")
    elif slot == "rerank" and cfg.purpose != "rerank":
        raise ControlError(422, "model_purpose_mismatch", "默认 Rerank 模型用途不匹配。")


def _slot_matches_capability(slot: SystemDefaultSlot, cfg: ModelConfig, enabled: bool) -> bool:
    if not enabled:
        return False
    if slot == "llm":
        return cfg.purpose == "inference"
    if slot == "vision":
        return cfg.purpose == "inference" and cfg.vision is True
    return cfg.purpose == slot


async def read_system_default_models(conn: Conn) -> SystemDefaultModels:
    row = await fetch_one(
        conn,
        "SELECT llm_model_id, vision_model_id, embedding_model_id, rerank_model_id "
        "FROM control_system_default_models WHERE id='default'",
    )
    if row is None:
        return SystemDefaultModels()

    raw_slots: dict[SystemDefaultSlot, str | None] = {
        "llm": row.get("llm_model_id"),
        "vision": row.get("vision_model_id"),
        "embedding": row.get("embedding_model_id"),
        "rerank": row.get("rerank_model_id"),
    }
    ids = [mid for mid in raw_slots.values() if mid]
    if not ids:
        return SystemDefaultModels()

    model_rows = await fetch_all(
        conn,
        "SELECT m.id, m.enabled, v.config FROM control_models m "
        "JOIN control_model_versions v ON v.model_id=m.id AND v.version=m.current_version "
        "WHERE m.id = ANY(%s)",
        (ids,),
    )
    by_id = {str(item["id"]): item for item in model_rows}
    validated: dict[SystemDefaultSlot, str | None] = {}
    for slot, model_id in raw_slots.items():
        if not model_id or model_id not in by_id:
            validated[slot] = None
            continue
        item = by_id[model_id]
        cfg = ModelConfig.model_validate(item["config"])
        validated[slot] = (
            model_id if _slot_matches_capability(slot, cfg, bool(item["enabled"])) else None
        )
    return SystemDefaultModels(**validated)


async def resolve_system_default_model_settings(
    conn: Conn, settings: Settings, slot: SystemDefaultSlot
) -> ModelSettings | None:
    """Resolve decrypted ModelSettings for a configured & valid system default slot."""
    defaults = await read_system_default_models(conn)
    model_id: str | None = getattr(defaults, slot)
    if not model_id:
        return None
    try:
        row = await model_version(conn, model_id)
    except ControlError:
        return None
    cfg = ModelConfig.model_validate(row["config"])
    if not _slot_matches_capability(slot, cfg, bool(row["enabled"])):
        return None
    return cfg.runtime_settings(unseal(settings, row["encrypted_key"]), settings)


async def insert_model(conn: Conn, payload: ModelWrite, settings: Settings) -> ModelView:
    api_key = payload.api_key
    if api_key is None and payload.source_model_id:
        source_row = await model_version(conn, payload.source_model_id)
        source_cfg = ModelConfig.model_validate(source_row["config"])
        if str(source_cfg.base_url).rstrip("/") == str(payload.config.base_url).rstrip("/"):
            api_key = unseal(settings, source_row["encrypted_key"])
    if api_key is None:
        raise ControlError(422, "model_key_required", "请输入模型 API Key。")
    snapshot = await load_catalog_snapshot(conn, settings)
    spec = snapshot.lookup(payload.config.model_name, str(payload.config.base_url))
    _apply_catalog_defaults(payload.config, spec)
    payload.config.runtime_settings(api_key, settings)
    encrypted = seal(settings, api_key)
    model_id = str(uuid4())
    await conn.execute(
        "INSERT INTO control_models(id,display_name,enabled) VALUES(%s,%s,%s)",
        (model_id, payload.display_name, payload.enabled),
    )
    await conn.execute(
        "INSERT INTO control_model_versions(model_id,version,config,encrypted_key) VALUES(%s,1,%s,%s)",
        (model_id, Jsonb(payload.config.model_dump(mode="json")), encrypted),
    )
    return _model_view(await model_version(conn, model_id), spec)


def duplicate_model() -> ControlError:
    return ControlError(409, "duplicate_model_name", "已有同名模型，请使用不同的名称。")


@router.get("")
async def list_models(db: ControlDB, settings: SettingsDep) -> list[ModelView]:
    async with db.pool.connection() as conn:
        snapshot = await load_catalog_snapshot(conn, settings)
        rows = await fetch_all(
            conn,
            """SELECT m.*,v.config FROM control_models m
            JOIN control_model_versions v ON v.model_id=m.id AND v.version=m.current_version
            ORDER BY m.display_name""",
        )
    views: list[ModelView] = []
    for row in rows:
        cfg = ModelConfig.model_validate(row["config"])
        spec = snapshot.lookup(cfg.model_name, str(cfg.base_url))
        views.append(_model_view(row, spec))
    return views


@router.get("/defaults")
async def get_default_models(db: ControlDB, response: Response) -> SystemDefaultModels:
    response.headers["Cache-Control"] = "no-store"
    async with db.pool.connection() as conn:
        return await read_system_default_models(conn)


@router.put("/defaults")
async def update_default_models(
    payload: SystemDefaultModels, db: ControlDB, response: Response
) -> SystemDefaultModels:
    response.headers["Cache-Control"] = "no-store"
    async with db.pool.connection() as conn, conn.transaction():
        slots: tuple[tuple[SystemDefaultSlot, str | None], ...] = (
            ("llm", payload.llm),
            ("vision", payload.vision),
            ("embedding", payload.embedding),
            ("rerank", payload.rerank),
        )
        for slot, model_id in slots:
            if not model_id:
                continue
            row = await model_version(conn, model_id)
            cfg = ModelConfig.model_validate(row["config"])
            _validate_slot_capability(slot, cfg, bool(row["enabled"]))

        await conn.execute(
            """INSERT INTO control_system_default_models
            (id, llm_model_id, vision_model_id, embedding_model_id, rerank_model_id, updated_at)
            VALUES ('default', %s, %s, %s, %s, now())
            ON CONFLICT (id) DO UPDATE SET
              llm_model_id = EXCLUDED.llm_model_id,
              vision_model_id = EXCLUDED.vision_model_id,
              embedding_model_id = EXCLUDED.embedding_model_id,
              rerank_model_id = EXCLUDED.rerank_model_id,
              updated_at = now()""",
            (payload.llm, payload.vision, payload.embedding, payload.rerank),
        )
        return await read_system_default_models(conn)


@router.get("/catalog/status")
async def get_model_catalog_status(
    db: ControlDB, settings: SettingsDep, response: Response
) -> ModelCatalogStatus:
    response.headers["Cache-Control"] = "no-store"
    async with db.pool.connection() as conn:
        snapshot = await load_catalog_snapshot(conn, settings)
        return snapshot.status()


@router.get("/catalog/lookup")
async def lookup_model_catalog(
    db: ControlDB,
    settings: SettingsDep,
    response: Response,
    model_name: Annotated[str, Query(min_length=1, max_length=256)],
    base_url: Annotated[str | None, Query(max_length=512)] = None,
) -> CatalogModelSpec:
    response.headers["Cache-Control"] = "no-store"
    async with db.pool.connection() as conn:
        snapshot = await load_catalog_snapshot(conn, settings)
        return snapshot.lookup(model_name, base_url)


@router.post("/catalog/sync")
async def sync_model_catalog_endpoint(
    db: ControlDB, settings: SettingsDep, response: Response
) -> ModelCatalogSyncResult:
    """Refresh models.dev cache and backfill ONLY NULL capability fields on current models."""
    response.headers["Cache-Control"] = "no-store"
    async with db.pool.connection() as conn, conn.transaction():
        status = await sync_model_catalog(conn, settings)
        snapshot = await load_catalog_snapshot(conn, settings, auto_sync=False)
        rows = await fetch_all(
            conn,
            "SELECT m.id, m.current_version, v.config "
            "FROM control_models m JOIN control_model_versions v "
            "ON v.model_id=m.id AND v.version=m.current_version FOR UPDATE OF m",
        )
        updated = 0
        for row in rows:
            cfg = ModelConfig.model_validate(row["config"])
            before = cfg.model_dump(mode="json")
            spec = snapshot.lookup(cfg.model_name, str(cfg.base_url))
            if not spec.matched:
                continue
            _apply_catalog_defaults(cfg, spec)
            after = cfg.model_dump(mode="json")
            if after != before:
                await conn.execute(
                    "UPDATE control_model_versions SET config=%s WHERE model_id=%s AND version=%s",
                    (Jsonb(after), row["id"], row["current_version"]),
                )
                updated += 1
        return ModelCatalogSyncResult(status=status, updated_models=updated)


@router.get("/{model_id}")
async def get_model(model_id: str, db: ControlDB, settings: SettingsDep) -> ModelView:
    async with db.pool.connection() as conn:
        snapshot = await load_catalog_snapshot(conn, settings)
        row = await model_version(conn, model_id)
        cfg = ModelConfig.model_validate(row["config"])
        return _model_view(row, snapshot.lookup(cfg.model_name, str(cfg.base_url)))


@router.post("", status_code=201)
async def create_model(payload: ModelWrite, db: ControlDB, settings: SettingsDep) -> ModelView:
    try:
        async with db.pool.connection() as conn, conn.transaction():
            return await insert_model(conn, payload, settings)
    except UniqueViolation:
        raise duplicate_model() from None


@router.post("/import-local", status_code=201)
async def import_local_model(db: ControlDB, settings: SettingsDep) -> ModelView:
    model = load_model_settings()
    return await create_model(
        ModelWrite(
            display_name=f"本机 · {model.name}"[:100],
            api_key=model.api_key,
            config=ModelConfig(
                base_url=model.base_url,
                model_name=model.name,
                provider=model.provider,
                purpose="inference",
                thinking=model.thinking,
                timeout_seconds=model.timeout_seconds,
                probe_max_tokens=model.probe_max_tokens,
                temperature=model.temperature,
            ),
        ),
        db,
        settings,
    )


@router.put("/{model_id}")
async def update_model(
    model_id: str, payload: ModelWrite, db: ControlDB, settings: SettingsDep
) -> ModelView:
    try:
        async with db.pool.connection() as conn, conn.transaction():
            await conn.execute("SELECT id FROM control_models WHERE id=%s FOR UPDATE", (model_id,))
            old = await model_version(conn, model_id)
            old_config = ModelConfig.model_validate(old["config"])
            snapshot = await load_catalog_snapshot(conn, settings)
            spec = snapshot.lookup(payload.config.model_name, str(payload.config.base_url))
            if "purpose" not in payload.config.model_fields_set:
                payload.config.purpose = old_config.purpose
            _apply_catalog_defaults(payload.config, spec)
            config = payload.config.model_dump(mode="json")
            version: int = old["current_version"]
            if payload.api_key is not None or config != old_config.model_dump(mode="json"):
                if payload.api_key is None and any(
                    config[key] != old["config"][key] for key in ("base_url", "provider")
                ):
                    raise ControlError(
                        422, "model_key_required", "更改模型地址或供应商时，请重新输入 API Key。"
                    )
                key = payload.api_key or unseal(settings, old["encrypted_key"])
                payload.config.runtime_settings(key, settings)
                encrypted = (
                    seal(settings, key) if payload.api_key is not None else old["encrypted_key"]
                )
                version += 1
                await conn.execute(
                    "INSERT INTO control_model_versions(model_id,version,config,encrypted_key) VALUES(%s,%s,%s,%s)",
                    (model_id, version, Jsonb(config), encrypted),
                )
            await conn.execute(
                "UPDATE control_models SET display_name=%s,enabled=%s,current_version=%s,updated_at=now() WHERE id=%s",
                (payload.display_name, payload.enabled, version, model_id),
            )
            return _model_view(await model_version(conn, model_id), spec)
    except UniqueViolation:
        raise duplicate_model() from None


@router.delete("/{model_id}", status_code=204)
async def delete_model(model_id: str, db: ControlDB) -> Response:
    try:
        async with db.pool.connection() as conn:
            if not await fetch_one(
                conn, "DELETE FROM control_models WHERE id=%s RETURNING id", (model_id,)
            ):
                raise missing_model()
    except ForeignKeyViolation:
        raise ControlError(
            409, "model_in_use", "模型已被 Agent、知识库或历史索引引用，可以禁用，但不能删除。"
        ) from None
    return Response(status_code=204)


@router.post("/{model_id}/test")
async def test_model_connection(
    model_id: str, db: ControlDB, settings: SettingsDep, payload: ModelTestRequest | None = None
) -> ProbeResult:
    async with db.pool.connection() as conn:
        row = await model_version(conn, model_id)
    config = ModelConfig.model_validate(row["config"])
    purpose = config.purpose or (payload.purpose if payload else None)
    if purpose is None:
        raise ControlError(422, "model_purpose_required", "请先在模型库中配置用途。")
    model = config.runtime_settings(unseal(settings, row["encrypted_key"]), settings)
    if purpose == "embedding":
        started = perf_counter()
        await embed(retrieval_model_settings(settings, model, "embedding"), ["连接测试"])
        return ProbeResult(latency_ms=round((perf_counter() - started) * 1000))
    if purpose == "rerank":
        started = perf_counter()
        await rerank(
            retrieval_model_settings(settings, model, "rerank"),
            "连接测试",
            ["连接测试", "知识库检索"],
            model.name,
        )
        return ProbeResult(latency_ms=round((perf_counter() - started) * 1000))
    try:
        return await asyncio.to_thread(probe_model, model)
    except ModelProbeError as error:
        raise ControlError(502, error.code, str(error)) from None


@router.post("/discover")
async def discover_provider_models(
    payload: ModelDiscoverRequest, db: ControlDB, settings: SettingsDep
) -> DiscoveryResult:
    api_key = payload.api_key
    if api_key is None:
        if not payload.source_model_id:
            raise ControlError(422, "model_key_required", "请输入模型 API Key。")
        async with db.pool.connection() as conn:
            row = await model_version(conn, payload.source_model_id)
        stored_config = ModelConfig.model_validate(row["config"])
        if str(stored_config.base_url).rstrip("/") != str(payload.base_url).rstrip("/"):
            raise ControlError(422, "model_key_required", "更改模型地址时，请重新输入 API Key。")
        api_key = unseal(settings, row["encrypted_key"])

    probe_cfg = ModelConfig(
        base_url=payload.base_url,
        provider=payload.provider,
        model_name="model-discovery",
    )
    runtime = probe_cfg.runtime_settings(api_key, settings)
    try:
        result = await asyncio.to_thread(discover_models, runtime)
    except ModelProbeError as error:
        raise ControlError(502, error.code, str(error)) from None

    async with db.pool.connection() as conn:
        snapshot = await load_catalog_snapshot(conn, settings)

    base_url_str = str(payload.base_url)
    enriched: list[DiscoveredModel] = []
    for item in result.models:
        spec = snapshot.lookup(item.id, base_url_str)
        purpose = item.purpose or spec.purpose
        vision = (
            False
            if purpose in {"embedding", "rerank"}
            else (item.vision if item.vision is not None else spec.vision)
        )
        enriched.append(
            DiscoveredModel(
                id=item.id,
                owned_by=item.owned_by,
                context_length=item.context_length or spec.context_window,
                vision=vision,
                purpose=purpose,
                reasoning=spec.reasoning if purpose == "inference" else None,
                tool_call=spec.tool_call if purpose == "inference" else None,
                max_embedding_dimension=(
                    spec.max_embedding_dimension if purpose == "embedding" else None
                ),
                catalog_matched=spec.matched,
            )
        )
    return DiscoveryResult(latency_ms=result.latency_ms, models=enriched)
