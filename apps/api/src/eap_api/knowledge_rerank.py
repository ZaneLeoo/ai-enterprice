"""Bounded deployment-configured /rerank client; never accepts arbitrary caller URLs."""

import asyncio
import json
import math
from typing import Any, cast
from urllib.parse import urlsplit

import httpx

from eap_api.config import Settings
from eap_api.control_errors import ControlError


def require_rerank(settings: Settings) -> None:
    try:
        parts = urlsplit(settings.rerank_base_url)
        _ = parts.port
    except ValueError:
        raise ControlError(503, "rerank_not_configured", "Rerank 地址无效。") from None
    if (
        parts.scheme != "https"
        or not parts.hostname
        or parts.username
        or parts.password
        or parts.query
        or parts.fragment
        or not settings.rerank_api_key.get_secret_value()
        or not settings.rerank_model.strip()
    ):
        raise ControlError(503, "rerank_not_configured", "Rerank 服务尚未配置。")


def validate_ranking(payload: Any, count: int) -> list[tuple[int, float]]:
    try:
        raw: Any = payload["results"]
        if not isinstance(raw, list):
            raise TypeError
        results = cast(list[Any], raw)
        if len(results) != count:
            raise ValueError
        seen: set[int] = set()
        scores: list[tuple[int, float]] = []
        for item in results:
            index, score = item["index"], item["relevance_score"]
            if (
                type(index) is not int
                or not 0 <= index < count
                or index in seen
                or isinstance(score, bool)
                or not isinstance(score, (float, int))
                or not math.isfinite(score)
                or not 0 <= score <= 1
            ):
                raise ValueError
            seen.add(index)
            scores.append((index, float(score)))
        return sorted(scores, key=lambda entry: (-entry[1], entry[0]))
    except (KeyError, TypeError, ValueError, OverflowError):
        raise ControlError(502, "rerank_invalid_response", "Rerank 返回的排序格式无效。") from None


async def rerank(
    settings: Settings, query: str, documents: list[str], model: str | None
) -> list[tuple[int, float]]:
    require_rerank(settings)
    # A KB may select the deployed model, never an arbitrary model/cost via search input.
    if model and model != settings.rerank_model:
        raise ControlError(503, "rerank_model_unavailable", "指定的 Rerank 模型尚未部署。")
    if not 1 <= len(documents) <= 60 or any(len(text) > 4000 for text in documents):
        raise ControlError(422, "rerank_input_invalid", "Rerank 输入超出限制。")
    endpoint = settings.rerank_base_url.rstrip("/")
    if not endpoint.endswith("/rerank"):
        endpoint += "/rerank"
    try:
        async with (
            asyncio.timeout(35),
            httpx.AsyncClient(timeout=30, follow_redirects=False, trust_env=False) as client,
            client.stream(
                "POST",
                endpoint,
                headers={"Authorization": "Bearer " + settings.rerank_api_key.get_secret_value()},
                json={
                    "model": settings.rerank_model,
                    "query": query,
                    "documents": documents,
                    "top_n": len(documents),
                    "return_documents": False,
                },
            ) as response,
        ):
            if not response.is_success:
                raise ControlError(502, "rerank_unavailable", "Rerank 服务请求失败。")
            body = bytearray()
            async for part in response.aiter_bytes():
                body.extend(part)
                if len(body) > 1024 * 1024:
                    raise ControlError(502, "rerank_invalid_response", "Rerank 响应超出限制。")
        return validate_ranking(json.loads(body), len(documents))
    except (httpx.HTTPError, TimeoutError, ValueError):
        raise ControlError(502, "rerank_unavailable", "Rerank 服务暂时不可用。") from None
