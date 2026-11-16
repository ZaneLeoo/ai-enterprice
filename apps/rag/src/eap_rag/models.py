"""Provider-specific request handling stays inside this model adapter."""

import base64
from pathlib import Path
from typing import Any, cast
from urllib.parse import urlsplit

import numpy as np
from openai import AsyncOpenAI
from openai.types.chat import ChatCompletionMessageParam


class ModelClient:
    def __init__(self, config: dict[str, Any], allowed_hosts: set[str]) -> None:
        endpoint = urlsplit(config["base_url"])
        if endpoint.scheme != "https" or endpoint.hostname not in allowed_hosts:
            raise ValueError("模型地址不在部署允许范围内。")
        self.config = config
        self.client = AsyncOpenAI(
            base_url=config["base_url"],
            api_key=config["api_key"],
            timeout=config.get("timeout_seconds", 120),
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
        extra: dict[str, Any] = {}
        if self.config.get("provider") == "deepseek":
            extra["thinking"] = {"type": "disabled"}
        elif urlsplit(self.config["base_url"]).hostname == "api.siliconflow.cn":
            extra["enable_thinking"] = False
        response = await self.client.chat.completions.create(
            model=self.config["model"],
            messages=cast(list[ChatCompletionMessageParam], messages),
            temperature=0,
            max_tokens=4096,
            extra_body=extra or None,
        )
        choice = response.choices[0]
        if choice.finish_reason == "length" or not choice.message.content:
            raise ValueError("模型返回内容为空或被截断。")
        return choice.message.content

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
