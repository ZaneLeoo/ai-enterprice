"""Encrypted model-catalog resolution for knowledge parsing and indexing."""

from typing import Any

from eap_api.config import Settings
from eap_api.control_db import Conn, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import ModelConfig
from eap_api.embedding import require_embedding
from eap_api.knowledge_models import embedding_settings
from eap_api.secret_vault import unseal


async def chat_provider(
    conn: Conn,
    settings: Settings,
    model_id: str | None,
    version: int | None = None,
    *,
    require_vision: bool = False,
) -> tuple[dict[str, Any] | None, int | None]:
    if model_id is None:
        return None, None
    row = await fetch_one(
        conn,
        "SELECT m.enabled,v.version,v.config,v.encrypted_key FROM control_models m "
        "JOIN control_model_versions v ON v.model_id=m.id "
        "AND v.version=COALESCE(%s,m.current_version) WHERE m.id=%s",
        (version, model_id),
    )
    if not row or not row["enabled"]:
        raise ControlError(409, "knowledge_model_unavailable", "知识处理模型不存在或已停用。")
    config = ModelConfig.model_validate(row["config"])
    config.require_purpose("inference")
    if require_vision and config.vision is not True:
        raise ControlError(422, "model_vision_required", "请选择支持图片输入的模型。")
    model = config.runtime_settings(unseal(settings, row["encrypted_key"]), settings)
    return {
        "base_url": str(model.base_url).rstrip("/"),
        "model": model.name,
        "api_key": model.api_key.get_secret_value(),
        "provider": model.resolved_provider,
        "thinking": model.thinking,
        "disable_thinking": True,
        "timeout_seconds": model.timeout_seconds,
    }, row["version"]


async def providers(conn: Conn, settings: Settings, base: dict[str, Any]) -> dict[str, Any]:
    vision, _ = await chat_provider(
        conn,
        settings,
        base.get("vision_model_id"),
        base.get("vision_model_version"),
        require_vision=True,
    )
    return {"vision": vision}


async def freeze_models(
    conn: Conn, settings: Settings, base: dict[str, Any], *, publishing: bool
) -> dict[str, Any]:
    snapshot: dict[str, Any] = {}
    if publishing:
        snapshot["embedding_model_id"] = base.get("embedding_model_id")
        resolved, version = await embedding_settings(conn, settings, base.get("embedding_model_id"))
        require_embedding(resolved)
        snapshot["embedding_model_version"] = version
    else:
        model_id = base.get("vision_model_id")
        _, version = await chat_provider(conn, settings, model_id, require_vision=True)
        snapshot["vision_model_id"] = model_id
        snapshot["vision_model_version"] = version
    return snapshot
