"""Bounded OpenAI-compatible Vision description client for knowledge-base assets.

Replaces apps/rag image description calls with an in-API client enforcing SSRF allowlists,
narrowed BadRequest thinking-parameter fallback, bounded concurrency, and original caption prompts.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
from pathlib import Path
from typing import Any, cast
from urllib.parse import urlsplit

import httpx

from eap_api.config import Settings
from eap_api.control_errors import ControlError

logger = logging.getLogger("eap.document_parsing.vision")

IMAGE_DESCRIPTION_CONCURRENCY = 3
DEFAULT_VISION_MAX_TOKENS = 2048
MAX_VISION_RETRY_TOKENS = 4096

_THINKING_ERROR_HINTS = (
    "enable_thinking",
    "extra_body",
    "thinking",
    "unknown field",
    "extra inputs are not permitted",
    "unrecognized request argument",
)


def image_description_prompt(heading: str, caption: str | None) -> str:
    effective_caption = (caption or "").strip() or "文档图片"
    return (
        "描述这张文档图片中可见的文字、数量、位置、连线和箭头。"
        "只描述可见信息，未标注的设备类型、部件用途和型号不要推断。"
        "保留图中的编码与单位，使用中文，控制在600字以内。"
        f"\n所属章节 {heading}\n图注 {effective_caption}"
    )


def _thinking_extra_fields(config: dict[str, Any]) -> dict[str, Any]:
    if not (config.get("disable_thinking") and config.get("thinking")):
        return {}
    base_url = str(config.get("base_url") or "").lower()
    model = str(config.get("model") or "").lower()
    if "siliconflow" in base_url or "dashscope" in base_url or "qwen" in model:
        return {"enable_thinking": False}
    if "bigmodel" in base_url or "volces" in base_url:
        return {"thinking": {"type": "disabled"}}
    return {}


def is_thinking_extra_error(error_text: str, extra_fields: dict[str, Any]) -> bool:
    """Return True ONLY when a 400 BadRequest was caused by our thinking-disable fields."""
    if not extra_fields:
        return False
    lowered = error_text.lower()
    if any(key.lower() in lowered for key in extra_fields):
        return True
    return any(hint in lowered for hint in _THINKING_ERROR_HINTS)


def _validate_provider_url(base_url: str, settings: Settings) -> str:
    parts = urlsplit(base_url.rstrip("/"))
    hosts = {
        part.strip().lower() for part in settings.model_allowed_hosts.split(",") if part.strip()
    }
    if (
        parts.scheme != "https"
        or not parts.hostname
        or parts.hostname.lower() not in hosts
        or parts.username
        or parts.password
        or parts.query
        or parts.fragment
    ):
        raise ControlError(422, "model_endpoint_not_allowed", "请使用部署允许的 HTTPS 模型地址。")
    return base_url.rstrip("/")


def _extract_choice_text(choice: dict[str, Any]) -> str:
    message_raw = choice.get("message")
    if not isinstance(message_raw, dict):
        return ""
    message = cast(dict[str, Any], message_raw)
    content: Any = message.get("content")
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for raw_item in cast(list[Any], content):
            if isinstance(raw_item, dict):
                item = cast(dict[str, Any], raw_item)
                if item.get("type") == "text":
                    text = item.get("text")
                    if isinstance(text, str):
                        parts.append(text)
        return "".join(parts).strip()
    return ""


async def _post_vision_completion(
    client: httpx.AsyncClient,
    endpoint: str,
    api_key: str,
    payload: dict[str, Any],
    extra_fields: dict[str, Any],
) -> dict[str, Any]:
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    request_body = {**payload, **extra_fields} if extra_fields else payload
    response = await client.post(endpoint, headers=headers, json=request_body)
    if (
        response.status_code == 400
        and extra_fields
        and is_thinking_extra_error(response.text, extra_fields)
    ):
        logger.warning(
            "vision.thinking_param_rejected_retrying model=%s",
            payload.get("model"),
        )
        response = await client.post(endpoint, headers=headers, json=payload)

    if response.status_code == 400:
        raise ControlError(
            502,
            "knowledge_vision_bad_request",
            "视觉模型拒绝了当前图片请求（可能超出尺寸或上下文上限），请检查图片或视觉模型配置。",
        )
    if not response.is_success:
        raise ControlError(
            502,
            "knowledge_vision_failed",
            "视觉模型调用失败，请检查模型配置后重试。",
        )
    try:
        data: Any = response.json()
    except ValueError:
        raise ControlError(
            502, "knowledge_model_output_empty", "图片描述模型返回了无效内容，请稍后重试。"
        ) from None
    if not isinstance(data, dict):
        raise ControlError(
            502, "knowledge_model_output_empty", "图片描述模型返回了无效内容，请稍后重试。"
        )
    return cast(dict[str, Any], data)


async def describe_image_file(
    settings: Settings,
    provider_config: dict[str, Any],
    image_path: Path,
    *,
    heading: str,
    caption: str | None,
    max_tokens: int = DEFAULT_VISION_MAX_TOKENS,
    client: httpx.AsyncClient | None = None,
) -> str:
    """Call the configured OpenAI-compatible Vision model to describe one image asset."""
    base_url = _validate_provider_url(str(provider_config.get("base_url") or ""), settings)
    model_name = str(provider_config.get("model") or "").strip()
    api_key = str(provider_config.get("api_key") or "").strip()
    if not model_name or not api_key:
        raise ControlError(422, "knowledge_vision_model_required", "请先配置视觉模型。")

    raw_bytes = await asyncio.to_thread(image_path.read_bytes)
    suffix = image_path.suffix.lower()
    mime = "image/jpeg" if suffix in {".jpg", ".jpeg"} else "image/png"
    encoded = base64.b64encode(raw_bytes).decode("ascii")
    prompt = image_description_prompt(heading, caption)
    extra_fields = _thinking_extra_fields(provider_config)
    timeout = max(90.0, float(provider_config.get("timeout_seconds") or 90.0))
    endpoint = f"{base_url}/chat/completions"

    owns_client = client is None
    active_client = client or httpx.AsyncClient(
        timeout=httpx.Timeout(timeout, connect=10.0),
        follow_redirects=False,
        trust_env=False,
    )
    try:
        tokens = max_tokens
        for attempt in range(2):
            payload: dict[str, Any] = {
                "model": model_name,
                "messages": [
                    {
                        "role": "user",
                        "content": [
                            {"type": "text", "text": prompt},
                            {
                                "type": "image_url",
                                "image_url": {"url": f"data:{mime};base64,{encoded}"},
                            },
                        ],
                    }
                ],
                "max_tokens": tokens,
            }
            data = await _post_vision_completion(
                active_client, endpoint, api_key, payload, extra_fields
            )
            choices_raw = data.get("choices")
            first_raw: Any = (
                cast(list[Any], choices_raw)[0]
                if isinstance(choices_raw, list) and choices_raw
                else None
            )
            if not isinstance(first_raw, dict):
                raise ControlError(
                    502, "knowledge_model_output_empty", "图片描述模型返回了空内容，请稍后重试。"
                )
            first = cast(dict[str, Any], first_raw)
            finish_reason = str(first.get("finish_reason") or "")
            text = _extract_choice_text(first)
            if finish_reason == "length" and attempt == 0 and tokens < MAX_VISION_RETRY_TOKENS:
                tokens = min(tokens * 2, MAX_VISION_RETRY_TOKENS)
                continue
            if not text:
                raise ControlError(
                    502, "knowledge_model_output_empty", "图片描述模型返回了空内容，请稍后重试。"
                )
            return text
        raise ControlError(
            502, "knowledge_model_output_truncated", "图片描述输出被截断，请重试或更换视觉模型。"
        )
    except httpx.HTTPError:
        raise ControlError(
            502, "knowledge_vision_failed", "视觉模型请求超时或连接失败，请稍后重试。"
        ) from None
    finally:
        if owns_client:
            await active_client.aclose()


async def describe_document_images(
    settings: Settings,
    provider_config: dict[str, Any] | None,
    destination: Path,
    elements: list[dict[str, Any]],
    assets: list[dict[str, Any]],
    *,
    progress_path: Path | None = None,
) -> list[str]:
    """Populate image element descriptions concurrently with bounded parallelism and progress."""
    if not assets:
        return []
    if not provider_config:
        return ["图片已提取。配置视觉模型后可重新解析并生成图片描述。"]

    image_elements = [
        el for el in elements if el.get("kind") == "image" and el.get("asset_id") is not None
    ]
    if not image_elements:
        return []

    asset_files = {
        str(asset["id"]): str(asset.get("filename") or f"{asset['id']}.png")
        for asset in assets
        if "id" in asset
    }
    total_images = len(image_elements)
    completed_images = 0

    def report_progress() -> None:
        if progress_path is None:
            return
        tmp = progress_path.with_suffix(".tmp")
        try:
            tmp.write_text(
                json.dumps({"completed": completed_images, "total": total_images}),
                encoding="utf-8",
            )
            tmp.replace(progress_path)
        except OSError:
            logger.warning("vision.image_progress_unavailable")

    report_progress()
    semaphore = asyncio.Semaphore(IMAGE_DESCRIPTION_CONCURRENCY)
    timeout = max(90.0, float(provider_config.get("timeout_seconds") or 90.0))
    image_warnings: list[str | None] = [None] * len(image_elements)

    async with httpx.AsyncClient(
        timeout=httpx.Timeout(timeout, connect=10.0),
        follow_redirects=False,
        trust_env=False,
    ) as client:

        async def describe_one(idx: int, element: dict[str, Any]) -> None:
            nonlocal completed_images
            asset_id = str(element["asset_id"])
            filename = asset_files.get(asset_id, f"{asset_id}.png")
            image_path = destination / filename
            try:
                async with semaphore:
                    element["content"] = await describe_image_file(
                        settings,
                        provider_config,
                        image_path,
                        heading=str(element.get("heading") or ""),
                        caption=element.get("caption")
                        if isinstance(element.get("caption"), str)
                        else None,
                        client=client,
                    )
            except Exception as error:  # noqa: BLE001 -- preserve image & caption on provider error.
                logger.warning("vision.image_description_failed type=%s", type(error).__name__)
                image_warnings[idx] = (
                    f"图片 {asset_id} 描述生成失败，已保留原图与图注，请手动补充描述或点击重新生成描述。"
                )
            finally:
                completed_images += 1
                report_progress()

        await asyncio.gather(
            *(describe_one(idx, element) for idx, element in enumerate(image_elements))
        )

    return [warning for warning in image_warnings if warning is not None]


__all__ = [
    "IMAGE_DESCRIPTION_CONCURRENCY",
    "describe_document_images",
    "describe_image_file",
    "image_description_prompt",
    "is_thinking_extra_error",
]
