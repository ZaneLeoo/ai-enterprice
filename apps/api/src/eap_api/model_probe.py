"""A connectivity probe only, not an Agent loop or production chat adapter."""

from time import perf_counter
from typing import Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from eap_api.model_config import ModelPurpose, ModelSettings

ProbeErrorCode = Literal[
    "authentication_failed",
    "access_denied",
    "endpoint_or_model_not_found",
    "rate_limited",
    "request_rejected",
    "upstream_unavailable",
    "redirect_rejected",
    "connection_failed",
    "timeout",
    "invalid_response",
]

ERROR_MESSAGES: dict[ProbeErrorCode, str] = {
    "authentication_failed": "模型认证失败，请检查本地 API Key。",
    "access_denied": "模型服务拒绝访问，请检查模型与账号权限。",
    "endpoint_or_model_not_found": "接口或模型不存在，请检查 Base URL 与模型名。",
    "rate_limited": "模型服务限流或额度不足。",
    "request_rejected": "模型服务拒绝请求，请核对 Chat Completions 兼容性与参数。",
    "upstream_unavailable": "模型服务暂时不可用。",
    "redirect_rejected": "模型接口返回重定向，请直接配置正确的 Base URL。",
    "connection_failed": "无法连接模型服务，请检查地址、网络与证书。",
    "timeout": "模型服务响应超时。",
    "invalid_response": "模型返回格式无效或没有文本，请检查协议兼容性与输出额度。",
}


class ModelProbeError(Exception):
    def __init__(self, code: ProbeErrorCode) -> None:
        self.code = code
        super().__init__(ERROR_MESSAGES[code])


class ProbeResult(BaseModel):
    status: Literal["ok"] = "ok"
    latency_ms: int


class DiscoveredModel(BaseModel):
    id: str = Field(min_length=1, max_length=256)
    owned_by: str | None = None
    context_length: int | None = None
    vision: bool | None = None
    purpose: ModelPurpose | None = None
    reasoning: bool | None = None
    tool_call: bool | None = None
    max_embedding_dimension: int | None = None
    catalog_matched: bool = False


class DiscoveryResult(BaseModel):
    status: Literal["ok"] = "ok"
    latency_ms: int
    models: list[DiscoveredModel]


class _Message(BaseModel):
    model_config = ConfigDict(strict=True)
    role: Literal["assistant"]
    content: str = Field(min_length=1)


class _Choice(BaseModel):
    message: _Message


class _Completion(BaseModel):
    choices: list[_Choice] = Field(min_length=1)


class _RawArchitecture(BaseModel):
    modality: str | None = None
    input_modalities: list[str] | None = None


class _RawModelItem(BaseModel):
    id: str | None = None
    name: str | None = None
    owned_by: str | None = None
    context_length: int | None = None
    max_context_length: int | None = None
    input_token_limit: int | None = None
    architecture: _RawArchitecture | None = None
    supported_generation_methods: list[str] | None = None
    input_modalities: list[str] | None = None
    type: str | None = None
    model_type: str | None = None


_DISCOVERY_PURPOSES: dict[str, ModelPurpose] = {
    "chat": "inference",
    "chat-completion": "inference",
    "chat-completions": "inference",
    "embedding": "embedding",
    "embeddings": "embedding",
    "text-embedding": "embedding",
    "rerank": "rerank",
    "reranker": "rerank",
}


class _ModelsEnvelope(BaseModel):
    data: list[_RawModelItem] | None = None
    models: list[_RawModelItem] | None = None


def _raise_for_probe_status(status: int) -> None:
    code: ProbeErrorCode
    if 300 <= status < 400:
        code = "redirect_rejected"
    elif status == 401:
        code = "authentication_failed"
    elif status == 403:
        code = "access_denied"
    elif status == 404:
        code = "endpoint_or_model_not_found"
    elif status == 429:
        code = "rate_limited"
    elif status >= 500:
        code = "upstream_unavailable"
    else:
        code = "request_rejected"
    raise ModelProbeError(code)


def probe_model(
    settings: ModelSettings, *, transport: httpx.BaseTransport | None = None
) -> ProbeResult:
    """Send one fixed prompt; do not retry, follow redirects or expose response bodies."""
    started = perf_counter()
    try:
        with httpx.Client(
            timeout=settings.timeout_seconds,
            follow_redirects=False,
            transport=transport,
        ) as client:
            response = client.post(
                settings.completions_url,
                headers={"Authorization": f"Bearer {settings.api_key.get_secret_value()}"},
                json={
                    "model": settings.name,
                    "messages": [{"role": "user", "content": "Reply with OK."}],
                    (
                        "max_tokens"
                        if settings.resolved_provider == "deepseek"
                        else "max_completion_tokens"
                    ): settings.probe_max_tokens,
                    "stream": False,
                },
            )
    except httpx.TimeoutException:
        raise ModelProbeError("timeout") from None
    except httpx.RequestError:
        raise ModelProbeError("connection_failed") from None

    status = response.status_code
    if not response.is_success or 300 <= status < 400:
        _raise_for_probe_status(status)
    try:
        completion = _Completion.model_validate_json(response.content)
        if not completion.choices[0].message.content.strip():
            raise ModelProbeError("invalid_response")
    except ValidationError:
        raise ModelProbeError("invalid_response") from None
    return ProbeResult(latency_ms=round((perf_counter() - started) * 1000))


def discover_models(
    settings: ModelSettings, *, transport: httpx.BaseTransport | None = None
) -> DiscoveryResult:
    """Query upstream GET /models endpoint to discover available model IDs."""
    started = perf_counter()
    models_url = str(settings.base_url).rstrip("/") + "/models"
    secret = settings.api_key.get_secret_value()
    headers = {"Authorization": f"Bearer {secret}"}
    if settings.base_url.host == "api.anthropic.com":
        headers["x-api-key"] = secret
        headers["anthropic-version"] = "2023-06-01"
    try:
        with httpx.Client(
            timeout=min(settings.timeout_seconds, 15.0),
            follow_redirects=False,
            transport=transport,
        ) as client:
            response = client.get(
                models_url,
                headers=headers,
            )
    except httpx.TimeoutException:
        raise ModelProbeError("timeout") from None
    except httpx.RequestError:
        raise ModelProbeError("connection_failed") from None

    status = response.status_code
    if not response.is_success or 300 <= status < 400:
        _raise_for_probe_status(status)
    try:
        envelope = _ModelsEnvelope.model_validate_json(response.content)
    except ValidationError:
        raise ModelProbeError("invalid_response") from None

    raw_items = envelope.data if envelope.data is not None else (envelope.models or [])
    seen: set[str] = set()
    discovered: list[DiscoveredModel] = []
    for item in raw_items:
        raw_id = (item.id or item.name or "").strip()
        raw_id = raw_id.removeprefix("models/")
        if not raw_id or len(raw_id) > 256 or any(ord(ch) < 32 for ch in raw_id) or raw_id in seen:
            continue
        seen.add(raw_id)
        raw_ctx = item.context_length or item.max_context_length or item.input_token_limit
        context_length = (
            int(raw_ctx) if isinstance(raw_ctx, int) and 512 <= raw_ctx <= 20_000_000 else None
        )
        modalities = item.input_modalities
        if modalities is None and item.architecture is not None:
            modalities = item.architecture.input_modalities
            modality = item.architecture.modality or ""
            if modalities is None and "->" in modality:
                modalities = modality.split("->", 1)[0].split("+")
        vision = (
            any(m.strip().lower() in {"image", "vision"} for m in modalities)
            if modalities
            else None
        )
        model_type = (item.model_type or item.type or "").strip().lower().replace("_", "-")
        purpose = _DISCOVERY_PURPOSES.get(model_type)
        if purpose is None and "embedContent" in (item.supported_generation_methods or []):
            purpose = "embedding"
        discovered.append(
            DiscoveredModel(
                id=raw_id,
                owned_by=item.owned_by.strip()[:100]
                if item.owned_by and item.owned_by.strip()
                else None,
                context_length=context_length,
                vision=vision,
                purpose=purpose,
            )
        )
    if not discovered:
        raise ModelProbeError("invalid_response")
    return DiscoveryResult(
        latency_ms=round((perf_counter() - started) * 1000),
        models=discovered,
    )
