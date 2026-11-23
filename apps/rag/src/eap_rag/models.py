"""Provider-specific request handling stays inside this model adapter."""

import base64
import logging
from pathlib import Path
from typing import Any, Literal, cast
from urllib.parse import urlsplit

import numpy as np
from openai import AsyncOpenAI, BadRequestError
from openai.types.chat import ChatCompletionMessageParam

logger = logging.getLogger("eap.rag")


def disable_thinking_extra(config: dict[str, Any]) -> dict[str, Any]:
    """Build provider-appropriate extra_body to disable thinking for RAG tasks."""
    explicit = config.get("extra_body")
    if isinstance(explicit, dict):
        return dict(explicit)
    provider = str(config.get("provider") or "").lower()
    host = (urlsplit(config["base_url"]).hostname or "").lower()
    model_name = str(config.get("model") or "").lower()
    if provider == "deepseek" or host == "api.deepseek.com":
        return {"thinking": {"type": "disabled"}}
    if host.endswith(("bigmodel.cn", "z.ai", "volces.com")) or (
        "glm" in model_name and host != "api.siliconflow.cn"
    ):
        return {"thinking": {"type": "disabled"}}
    if (
        host in {"api.siliconflow.cn", "dashscope.aliyuncs.com"}
        or config.get("thinking") is False
        or config.get("disable_thinking") is True
    ):
        return {"enable_thinking": False}
    return {}


class ModelResponseError(ValueError):
    def __init__(self, code: Literal["model_output_truncated", "model_output_empty"]) -> None:
        self.code = code
        super().__init__(
            "模型输出达到长度上限，重试后仍未完整返回。"
            if code == "model_output_truncated"
            else "模型返回内容为空。"
        )


class ModelClient:
    def __init__(self, config: dict[str, Any], allowed_hosts: set[str]) -> None:
        endpoint = urlsplit(config["base_url"])
        if endpoint.scheme != "https" or endpoint.hostname not in allowed_hosts:
            raise ValueError("模型地址不在部署允许范围内。")
        self.config = config
        self._thinking_extra_supported = True
        self.client = AsyncOpenAI(
            base_url=config["base_url"],
            api_key=config["api_key"],
            timeout=max(float(config.get("timeout_seconds") or 120), 60.0),
            max_retries=1,
        )

    async def close(self) -> None:
        await self.client.close()

    async def complete(
        self,
        prompt: str,
        system_prompt: str | None = None,
        history_messages: list[dict[str, Any]] | None = None,
        image: Path | None = None,
        **kwargs: Any,
    ) -> str:
        messages: list[dict[str, Any]] = []
        if system_prompt:
            messages.append({"role": "system", "content": system_prompt})
        messages.extend(history_messages or [])
        content: Any = prompt
        if image is not None:
            content = [
                {"type": "text", "text": prompt},
                {
                    "type": "image_url",
                    "image_url": {
                        "url": "data:image/png;base64,"
                        + base64.b64encode(image.read_bytes()).decode("ascii")
                    },
                },
            ]
        messages.append({"role": "user", "content": content})
        extra = disable_thinking_extra(self.config) if self._thinking_extra_supported else {}
        max_tokens = int(kwargs.get("max_tokens") or 4096)
        for attempt in range(2):
            try:
                response = await self.client.chat.completions.create(
                    model=self.config["model"],
                    messages=cast(list[ChatCompletionMessageParam], messages),
                    temperature=0,
                    max_tokens=max_tokens,
                    extra_body=extra or None,
                )
            except BadRequestError:
                if not extra:
                    raise
                logger.warning(
                    "rag.thinking_extra_rejected provider=%s", self.config.get("provider")
                )
                self._thinking_extra_supported = False
                extra = {}
                response = await self.client.chat.completions.create(
                    model=self.config["model"],
                    messages=cast(list[ChatCompletionMessageParam], messages),
                    temperature=0,
                    max_tokens=max_tokens,
                    extra_body=None,
                )
            choice = response.choices[0]
            if choice.finish_reason != "length":
                if not choice.message.content:
                    raise ModelResponseError("model_output_empty")
                return choice.message.content
            logger.warning(
                "rag.model_output_truncated max_tokens=%s completion_tokens=%s attempt=%s",
                max_tokens,
                response.usage.completion_tokens if response.usage else None,
                attempt + 1,
            )
            max_tokens *= 2
        raise ModelResponseError("model_output_truncated")

    async def embed(self, texts: list[str], **kwargs: Any) -> np.ndarray:
        response = await self.client.embeddings.create(
            model=self.config["model"],
            input=texts,
            dimensions=1024,
            encoding_format="float",
        )
        vectors = np.asarray(
            [item.embedding for item in sorted(response.data, key=lambda item: item.index)]
        )
        if vectors.shape != (len(texts), 1024) or not np.isfinite(vectors).all():
            raise ValueError("Embedding 返回格式无效。")
        return vectors
