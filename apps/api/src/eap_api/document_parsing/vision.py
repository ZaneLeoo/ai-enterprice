"""Bounded OpenAI-compatible Vision client for embedded figure descriptions & scanned-page Markdown.

Enforces SSRF allowlists, vendor-aware thinking-disable headers with narrowed BadRequest fallback,
bounded concurrency, unified atomic progress reporting, and strict anti-hallucination prompts.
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
from eap_api.document_parsing.base import ParsedElement
from eap_api.document_parsing.scanned_pdf import markdown_to_elements, strip_markdown_fences

logger = logging.getLogger("eap.document_parsing.vision")

IMAGE_DESCRIPTION_CONCURRENCY = 3
DEFAULT_VISION_MAX_TOKENS = 2048
SCANNED_PAGE_MAX_TOKENS = 4096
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


def scanned_page_transcription_prompt(page_no: int) -> str:
    return (
        f"你是企业文档高精度视觉转写助手。请将这份 PDF 第 {page_no} 页的扫描图像忠实转写为结构化 Markdown 文本。\n"
        "严格遵守以下规则：\n"
        "1. 按阅读顺序完整转写全部可见标题（使用 # / ##）、段落、编号条款、设备型号、备件编码、金额、日期、签字和印章文字。\n"
        "2. 页内表格必须输出为标准 GitHub Flavored Markdown 表格（| 列1 | 列2 | 与 | --- | --- |），保留全部行列内容。\n"
        "3. 严禁猜测、修正、补全或编造任何数字、编码、金额、日期或文字；如确有局部模糊无法辨认，如实标注 [字迹模糊]。\n"
        "4. 页内若有印章、手写批注或示意图，在对应位置按可见信息简要记录（如 `> 印章文字：...`），不要推断未标注信息。\n"
        "5. 直接输出纯净 Markdown 正文，不要使用 ```markdown 代码块包裹，不要寒暄或总结。"
    )


def _thinking_extra_fields(config: dict[str, Any]) -> dict[str, Any]:
    """Build provider-appropriate extra fields to disable thinking for knowledge Vision tasks."""
    explicit = config.get("extra_body")
    if isinstance(explicit, dict):
        return dict(cast(dict[str, Any], explicit))
    if config.get("disable_thinking") is False and config.get("thinking") is not False:
        return {}
    provider = str(config.get("provider") or "").lower()
    host = (urlsplit(str(config.get("base_url") or "")).hostname or "").lower()
    model = str(config.get("model") or "").lower()
    if provider == "deepseek" or host == "api.deepseek.com":
        return {"thinking": {"type": "disabled"}}
    if host.endswith(("bigmodel.cn", "z.ai", "volces.com")) or (
        "glm" in model and host != "api.siliconflow.cn"
    ):
        return {"thinking": {"type": "disabled"}}
    if (
        host in {"api.siliconflow.cn", "dashscope.aliyuncs.com"}
        or "qwen" in model
        or config.get("thinking") is False
        or config.get("disable_thinking") is True
    ):
        return {"enable_thinking": False}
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
    message = choice.get("message")
    if not isinstance(message, dict):
        return ""
    message_dict = cast(dict[str, Any], message)
    content: Any = message_dict.get("content")
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for item in cast(list[Any], content):
            if isinstance(item, dict):
                item_dict = cast(dict[str, Any], item)
                if item_dict.get("type") == "text":
                    text = item_dict.get("text")
                    if isinstance(text, str):
                        parts.append(text)
        return "".join(parts).strip()
    return ""


thinking_extra_fields = _thinking_extra_fields
validate_provider_url = _validate_provider_url
extract_choice_text = _extract_choice_text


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


async def _complete_vision_prompt(
    settings: Settings,
    provider_config: dict[str, Any],
    image_path: Path,
    *,
    prompt: str,
    max_tokens: int,
    client: httpx.AsyncClient | None = None,
) -> str:
    base_url = _validate_provider_url(str(provider_config.get("base_url") or ""), settings)
    model_name = str(provider_config.get("model") or "").strip()
    api_key = str(provider_config.get("api_key") or "").strip()
    if not model_name or not api_key:
        raise ControlError(422, "knowledge_vision_model_required", "请先配置视觉模型。")

    raw_bytes = await asyncio.to_thread(image_path.read_bytes)
    suffix = image_path.suffix.lower()
    mime = "image/jpeg" if suffix in {".jpg", ".jpeg"} else "image/png"
    encoded = base64.b64encode(raw_bytes).decode("ascii")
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
                "temperature": 0,
                "max_tokens": tokens,
            }
            data = await _post_vision_completion(
                active_client, endpoint, api_key, payload, extra_fields
            )
            choices_raw: Any = data.get("choices")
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
    """Call the configured OpenAI-compatible Vision model to describe one embedded figure."""
    return await _complete_vision_prompt(
        settings,
        provider_config,
        image_path,
        prompt=image_description_prompt(heading, caption),
        max_tokens=max_tokens,
        client=client,
    )


async def transcribe_scanned_page_file(
    settings: Settings,
    provider_config: dict[str, Any],
    image_path: Path,
    *,
    page_no: int,
    max_tokens: int = SCANNED_PAGE_MAX_TOKENS,
    client: httpx.AsyncClient | None = None,
) -> str:
    """Call the configured Vision model to transcribe one rendered scanned PDF page to Markdown."""
    raw = await _complete_vision_prompt(
        settings,
        provider_config,
        image_path,
        prompt=scanned_page_transcription_prompt(page_no),
        max_tokens=max_tokens,
        client=client,
    )
    return strip_markdown_fences(raw)


def _write_progress(progress_path: Path | None, completed: int, total: int) -> None:
    if progress_path is None or total <= 0:
        return
    tmp = progress_path.with_suffix(".tmp")
    try:
        tmp.write_text(
            json.dumps({"completed": completed, "total": total}),
            encoding="utf-8",
        )
        tmp.replace(progress_path)
    except OSError:
        logger.warning("vision.image_progress_unavailable")


async def transcribe_scanned_pages(
    settings: Settings,
    provider_config: dict[str, Any],
    destination: Path,
    scanned_pages: list[dict[str, Any]],
    *,
    progress_path: Path | None = None,
    total_override: int | None = None,
) -> tuple[dict[int, list[ParsedElement]], list[str]]:
    """Concurrently transcribe rendered scanned PDF pages via VLM into structured elements."""
    if not scanned_pages:
        return {}, []

    total = total_override if total_override is not None else len(scanned_pages)
    completed = 0
    _write_progress(progress_path, completed, total)

    semaphore = asyncio.Semaphore(IMAGE_DESCRIPTION_CONCURRENCY)
    timeout = max(90.0, float(provider_config.get("timeout_seconds") or 90.0))
    elements_by_page: dict[int, list[ParsedElement]] = {}
    warnings_by_idx: list[str | None] = [None] * len(scanned_pages)

    async with httpx.AsyncClient(
        timeout=httpx.Timeout(timeout, connect=10.0),
        follow_redirects=False,
        trust_env=False,
    ) as client:

        async def transcribe_one(idx: int, page_info: dict[str, Any]) -> None:
            nonlocal completed
            page_no = int(page_info["page_no"])
            filename = str(page_info["filename"])
            image_path = destination / filename
            try:
                async with semaphore:
                    md = await transcribe_scanned_page_file(
                        settings,
                        provider_config,
                        image_path,
                        page_no=page_no,
                        client=client,
                    )
                page_elements = markdown_to_elements(md, page_no=page_no)
                if page_elements:
                    elements_by_page[page_no] = page_elements
                else:
                    warnings_by_idx[idx] = f"第 {page_no} 页扫描页未识别到有效文字内容。"
            except Exception as error:  # noqa: BLE001 -- degrade gracefully per page.
                logger.warning(
                    "vision.scanned_page_failed page=%s type=%s", page_no, type(error).__name__
                )
                warnings_by_idx[idx] = f"第 {page_no} 页扫描页视觉转写失败，请检查视觉模型后重试。"
            finally:
                completed += 1
                _write_progress(progress_path, completed, total)

        await asyncio.gather(*(transcribe_one(idx, info) for idx, info in enumerate(scanned_pages)))

    warnings = [w for w in warnings_by_idx if w is not None]
    return elements_by_page, warnings


async def describe_document_images(
    settings: Settings,
    provider_config: dict[str, Any] | None,
    destination: Path,
    elements: list[dict[str, Any]],
    assets: list[dict[str, Any]],
    *,
    progress_path: Path | None = None,
    initial_completed: int = 0,
    total_override: int | None = None,
) -> list[str]:
    """Populate image element descriptions concurrently with bounded parallelism and progress."""
    if not assets:
        return []
    if not provider_config:
        return [
            f"文档包含 {len(assets)} 张内嵌图片，当前知识库未配置视觉模型，已保留原图与图注；如需自动生成图片描述，请先在知识库设置中配置视觉模型后重新解析。"
        ]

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
    total_images = total_override if total_override is not None else len(image_elements)
    completed_images = initial_completed
    _write_progress(progress_path, completed_images, total_images)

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
                _write_progress(progress_path, completed_images, total_images)

        await asyncio.gather(
            *(describe_one(idx, element) for idx, element in enumerate(image_elements))
        )

    return [warning for warning in image_warnings if warning is not None]


__all__ = [
    "IMAGE_DESCRIPTION_CONCURRENCY",
    "SCANNED_PAGE_MAX_TOKENS",
    "describe_document_images",
    "describe_image_file",
    "image_description_prompt",
    "is_thinking_extra_error",
    "scanned_page_transcription_prompt",
    "transcribe_scanned_page_file",
    "transcribe_scanned_pages",
]
