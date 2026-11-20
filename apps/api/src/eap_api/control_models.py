"""Versioned model settings and write-only credentials."""

import asyncio
from datetime import datetime
from time import perf_counter
from typing import Annotated, Any, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, Response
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
from eap_api.model_config import ModelPurpose, ModelSettings, load_model_settings
from eap_api.model_probe import (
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
    timeout_seconds: float = Field(default=30, ge=1, le=120, allow_inf_nan=False)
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


class ModelView(BaseModel):
    id: str
    display_name: str
    enabled: bool
    current_version: int
    config: ModelConfig
    updated_at: datetime
    has_key: Literal[True] = True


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


async def insert_model(conn: Conn, payload: ModelWrite, settings: Settings) -> ModelView:
    api_key = payload.api_key
    if api_key is None and payload.source_model_id:
        source_row = await model_version(conn, payload.source_model_id)
        source_cfg = ModelConfig.model_validate(source_row["config"])
        if str(source_cfg.base_url).rstrip("/") == str(payload.config.base_url).rstrip("/"):
            api_key = unseal(settings, source_row["encrypted_key"])
    if api_key is None:
        raise ControlError(422, "model_key_required", "请输入模型 API Key。")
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
    return ModelView.model_validate(await model_version(conn, model_id))


def duplicate_model() -> ControlError:
    return ControlError(409, "duplicate_model_name", "已有同名模型，请使用不同的名称。")


@router.get("")
async def list_models(db: ControlDB) -> list[ModelView]:
    async with db.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            """SELECT m.*,v.config FROM control_models m
            JOIN control_model_versions v ON v.model_id=m.id AND v.version=m.current_version
            ORDER BY m.display_name""",
        )
    return [ModelView.model_validate(row) for row in rows]


@router.get("/{model_id}")
async def get_model(model_id: str, db: ControlDB) -> ModelView:
    async with db.pool.connection() as conn:
        return ModelView.model_validate(await model_version(conn, model_id))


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
            if "purpose" not in payload.config.model_fields_set:
                payload.config.purpose = old_config.purpose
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
            return ModelView.model_validate(await model_version(conn, model_id))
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
        return await asyncio.to_thread(discover_models, runtime)
    except ModelProbeError as error:
        raise ControlError(502, error.code, str(error)) from None
