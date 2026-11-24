"""Resolve knowledge providers from the encrypted model catalog, without leaking keys."""

from typing import Literal

from eap_api.config import Settings
from eap_api.control_db import Conn, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import ModelConfig, retrieval_model_settings
from eap_api.knowledge_config import RetrievalConfig
from eap_api.secret_vault import unseal

Purpose = Literal["embedding", "rerank"]


async def find_model(conn: Conn, value: str) -> str | None:
    exact = await fetch_one(conn, "SELECT id FROM control_models WHERE id=%s", (value,))
    if exact:
        return exact["id"]
    rows = await fetch_all(
        conn,
        "SELECT m.id FROM control_models m JOIN control_model_versions v "
        "ON v.model_id=m.id AND v.version=m.current_version "
        "WHERE m.display_name=%s OR v.config->>'model_name'=%s ORDER BY m.id",
        (value, value),
    )
    if len(rows) > 1:
        raise ControlError(
            422, "knowledge_model_ambiguous", "存在多个同名模型，请使用模型库 ID 绑定。"
        )
    return rows[0]["id"] if rows else None


async def catalog_settings(
    conn: Conn,
    settings: Settings,
    model_id: str,
    purpose: Purpose,
    version: int | None = None,
) -> tuple[Settings, int]:
    row = await fetch_one(
        conn,
        "SELECT m.enabled,v.version,v.config,v.encrypted_key FROM control_models m "
        "JOIN control_model_versions v ON v.model_id=m.id "
        "AND v.version=COALESCE(%s,m.current_version) WHERE m.id=%s FOR SHARE OF m",
        (version, model_id),
    )
    if not row or not row["enabled"]:
        raise ControlError(409, f"{purpose}_model_unavailable", "绑定的知识模型不存在或已停用。")
    config = ModelConfig.model_validate(row["config"])
    config.require_purpose(purpose)
    key = unseal(settings, row["encrypted_key"])
    # Reuse existing HTTPS allowlist and credential validation for every external call.
    model = config.runtime_settings(key, settings)
    return retrieval_model_settings(settings, model, purpose), row["version"]


async def embedding_settings(
    conn: Conn,
    settings: Settings,
    model_id: str | None,
    version: int | None = None,
) -> tuple[Settings, int | None]:
    if model_id is None:
        return settings, None
    return await catalog_settings(conn, settings, model_id, "embedding", version)


async def normalize_retrieval_model(
    conn: Conn, settings: Settings, config: RetrievalConfig
) -> RetrievalConfig:
    model_id = config.reranking_model_id
    if model_id is None and config.reranking_model:
        model_id = await find_model(conn, config.reranking_model)
    if model_id:
        await catalog_settings(conn, settings, model_id, "rerank")
        return config.model_copy(update={"reranking_model_id": model_id})
    return config


async def default_rerank_model_id(conn: Conn) -> str | None:
    row = await fetch_one(
        conn,
        "SELECT m.id FROM control_models m JOIN control_model_versions v "
        "ON v.model_id=m.id AND v.version=m.current_version "
        "WHERE m.enabled AND v.config->>'purpose'='rerank' ORDER BY m.created_at, m.id LIMIT 1",
    )
    return str(row["id"]) if row else None


async def rerank_settings(conn: Conn, settings: Settings, config: RetrievalConfig) -> Settings:
    model_id = config.reranking_model_id
    if model_id is None and config.reranking_model:
        model_id = await find_model(conn, config.reranking_model)
    if model_id is None and not settings.rerank_api_key.get_secret_value():
        model_id = await default_rerank_model_id(conn)
    if model_id:
        selected, _ = await catalog_settings(conn, settings, model_id, "rerank")
        return selected
    return settings
