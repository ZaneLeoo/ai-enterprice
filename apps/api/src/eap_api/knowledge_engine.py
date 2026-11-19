"""Private knowledge service transport and encrypted model-catalog resolution."""

from typing import Any, cast

import httpx

from eap_api.config import Settings
from eap_api.control_db import Conn, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import ModelConfig
from eap_api.embedding import require_embedding
from eap_api.knowledge_models import embedding_settings
from eap_api.secret_vault import unseal


async def call_engine(settings: Settings, path: str, payload: dict[str, Any]) -> dict[str, Any]:
    token = settings.knowledge_rag_token
    if not settings.knowledge_rag_url or not token.get_secret_value():
        raise ControlError(503, "knowledge_engine_unavailable", "知识处理服务尚未配置。")
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(1800, connect=10), follow_redirects=False, trust_env=False
        ) as client:
            response = await client.post(
                settings.knowledge_rag_url.rstrip("/") + path,
                headers={"X-EAP-RAG-Token": token.get_secret_value()},
                json=payload,
            )
        if not response.is_success:
            try:
                body = response.json()
                error: Any = (
                    cast(dict[str, Any], body).get("error") if isinstance(body, dict) else None
                )
            except ValueError:
                error = None
            model_error = (
                cast(dict[str, Any], error).get("code") if isinstance(error, dict) else None
            )
            messages = {
                "model_output_truncated": "文字分析模型输出被截断，自动重试后仍未完成。请缩小分段长度或更换文字分析模型后重试发布。",
                "model_output_empty": "文字分析模型返回了空内容，请重试发布或检查文字分析模型。",
            }
            if isinstance(model_error, str) and model_error in messages:
                raise ControlError(502, "knowledge_" + model_error, messages[model_error])
            raise ControlError(
                502, "knowledge_engine_failed", "知识处理失败，请检查解析服务与模型配置后重试。"
            )
        result: dict[str, Any] = response.json()
        return result
    except (httpx.HTTPError, ValueError):
        raise ControlError(
            503, "knowledge_engine_unavailable", "知识处理服务暂时不可用，请稍后重试。"
        ) from None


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
    # Older bindings may predate explicit capability selection in the model editor.
    if require_vision and config.purpose is not None and config.vision is not True:
        raise ControlError(422, "model_vision_required", "请选择支持图片输入的模型。")
    model = config.runtime_settings(unseal(settings, row["encrypted_key"]), settings)
    return {
        "base_url": str(model.base_url).rstrip("/"),
        "model": model.name,
        "api_key": model.api_key.get_secret_value(),
        "provider": model.resolved_provider,
        "timeout_seconds": model.timeout_seconds,
    }, row["version"]


async def providers(
    conn: Conn, settings: Settings, base: dict[str, Any], *, require_analysis: bool = False
) -> dict[str, Any]:
    analysis: dict[str, Any] | None = None
    vision: dict[str, Any] | None = None
    if require_analysis:
        analysis, _ = await chat_provider(
            conn, settings, base.get("analysis_model_id"), base.get("analysis_model_version")
        )
    else:
        vision, _ = await chat_provider(
            conn,
            settings,
            base.get("vision_model_id"),
            base.get("vision_model_version"),
            require_vision=True,
        )
    if require_analysis and analysis is None:
        raise ControlError(
            422, "knowledge_analysis_model_required", "请先配置知识库的文字分析模型。"
        )
    result: dict[str, Any] = {"analysis": analysis, "vision": vision}
    if require_analysis:
        selected, _ = await embedding_settings(
            conn, settings, base.get("embedding_model_id"), base.get("embedding_model_version")
        )
        require_embedding(selected)
        result["embedding"] = {
            "base_url": selected.embedding_base_url,
            "model": selected.embedding_model,
            "api_key": selected.embedding_api_key.get_secret_value(),
        }
    return result


async def freeze_models(
    conn: Conn, settings: Settings, base: dict[str, Any], *, publishing: bool
) -> dict[str, Any]:
    snapshot: dict[str, Any] = {}
    purpose = "analysis" if publishing else "vision"
    model_id = base.get(f"{purpose}_model_id")
    _, version = await chat_provider(conn, settings, model_id, require_vision=not publishing)
    snapshot[f"{purpose}_model_id"] = model_id
    snapshot[f"{purpose}_model_version"] = version
    if publishing:
        snapshot["embedding_model_id"] = base.get("embedding_model_id")
        _, version = await embedding_settings(conn, settings, base.get("embedding_model_id"))
        snapshot["embedding_model_version"] = version
    return snapshot
