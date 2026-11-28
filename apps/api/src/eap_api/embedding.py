"""Bounded embeddings client. Errors never expose requests, responses or credentials."""

import hashlib
import json
import math
from typing import Any, cast
from urllib.parse import urlsplit

import httpx

from eap_api.config import Settings
from eap_api.control_errors import ControlError

# Preserve the v1 hash namespace so existing embeddings remain compatible. Actual
# splitting rules now belong exclusively to each knowledge_index_jobs snapshot.
_PROFILE_V1_MARKER = "char-800-overlap-100-v1"
BATCH_SIZE = 8
MAX_INPUT_CHARS = 4000
QUERY_INSTRUCTION = "Instruct: 根据问题检索相关企业文档段落。\nQuery: "


def profile_id(settings: Settings) -> str:
    profile = [
        settings.embedding_base_url.rstrip("/"),
        settings.embedding_model,
        settings.embedding_dimensions,
        _PROFILE_V1_MARKER,
        QUERY_INSTRUCTION,
    ]
    return hashlib.sha256(json.dumps(profile, ensure_ascii=False).encode()).hexdigest()


def require_embedding(settings: Settings) -> None:
    try:
        parts = urlsplit(settings.embedding_base_url)
        _ = parts.port
    except ValueError:
        raise ControlError(503, "embedding_not_configured", "Embedding 地址无效。") from None
    if (
        parts.scheme != "https"
        or not parts.hostname
        or parts.username
        or parts.password
        or parts.query
        or parts.fragment
        or not settings.embedding_api_key.get_secret_value()
        or not settings.embedding_model.strip()
    ):
        raise ControlError(503, "embedding_not_configured", "Embedding 服务尚未配置。")


def validate_vectors(payload: Any, count: int, dimensions: int) -> list[list[float]]:
    try:
        items = cast(list[dict[str, Any]], payload["data"])
        if len(items) != count or sorted(item["index"] for item in items) != list(range(count)):
            raise ValueError
        result: list[list[float]] = []
        for item in sorted(items, key=lambda item: item["index"]):
            raw: Any = item["embedding"]
            if not isinstance(raw, list):
                raise TypeError
            vector = cast(list[Any], raw)
            if len(vector) != dimensions:
                raise ValueError
            if any(
                isinstance(value, bool)
                or not isinstance(value, (int, float))
                or not math.isfinite(value)
                or abs(value) > 1e10
                for value in vector
            ):
                raise ValueError
            converted = [float(value) for value in vector]
            if not any(converted):
                raise ValueError
            result.append(converted)
        return result
    except (KeyError, TypeError, ValueError, OverflowError):
        raise ControlError(
            502, "embedding_invalid_response", "Embedding 返回的向量格式无效。"
        ) from None


async def embed(settings: Settings, texts: list[str]) -> list[list[float]]:
    require_embedding(settings)
    if not 1 <= len(texts) <= BATCH_SIZE or any(
        not text.strip() or len(text) > MAX_INPUT_CHARS for text in texts
    ):
        raise ControlError(422, "embedding_input_invalid", "Embedding 输入超出限制。")
    try:
        async with (
            httpx.AsyncClient(timeout=45, follow_redirects=False, trust_env=False) as client,
            client.stream(
                "POST",
                settings.embedding_base_url.rstrip("/") + "/embeddings",
                headers={
                    "Authorization": "Bearer " + settings.embedding_api_key.get_secret_value()
                },
                json={
                    "model": settings.embedding_model,
                    "dimensions": settings.embedding_dimensions,
                    "encoding_format": "float",
                    "input": texts,
                },
            ) as response,
        ):
            if not response.is_success:
                if response.status_code == 402:
                    raise ControlError(
                        502,
                        "embedding_unavailable",
                        "Embedding 服务余额不足（HTTP 402），请检查对应模型账号余额。",
                    )
                raise ControlError(
                    502,
                    "embedding_unavailable",
                    f"Embedding 服务请求失败（HTTP {response.status_code}），请稍后重试。",
                )
            body = bytearray()
            async for part in response.aiter_bytes():
                body.extend(part)
                if len(body) > 2 * 1024 * 1024:
                    raise ControlError(
                        502, "embedding_invalid_response", "Embedding 响应超出限制。"
                    )
        payload: Any = json.loads(body)
        return validate_vectors(payload, len(texts), settings.embedding_dimensions)
    except (httpx.HTTPError, ValueError):
        raise ControlError(502, "embedding_unavailable", "Embedding 服务暂时不可用。") from None


def vector_literal(vector: list[float]) -> str:
    return "[" + ",".join(str(value) for value in vector) + "]"
