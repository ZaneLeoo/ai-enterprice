"""Replaceable execution boundary. Only this provider knows the Runner HTTP API."""

import base64
import json
from typing import Any, Protocol

import httpx

from eap_api.config import Settings
from eap_api.control_errors import ControlError


class ExecutionProvider(Protocol):
    async def execute(
        self,
        job_id: str,
        language: str,
        extension: str,
        code: str,
        inputs: list[dict[str, str]],
    ) -> dict[str, Any]: ...

    async def cancel(self, job_id: str) -> None: ...


class DockerProvider:
    def __init__(self, settings: Settings) -> None:
        self.base_url = settings.artifact_runner_url.rstrip("/")
        self.token = settings.artifact_runner_token.get_secret_value()

    async def execute(
        self,
        job_id: str,
        language: str,
        extension: str,
        code: str,
        inputs: list[dict[str, str]],
    ) -> dict[str, Any]:
        try:
            async with (
                httpx.AsyncClient(timeout=280, trust_env=False, follow_redirects=False) as client,
                client.stream(
                    "POST",
                    f"{self.base_url}/jobs/{job_id}/execute",
                    headers={"Authorization": "Bearer " + self.token},
                    json={
                        "language": language,
                        "format": extension,
                        "code": code,
                        "inputs": inputs,
                    },
                ) as response,
            ):
                response.raise_for_status()
                body = bytearray()
                async for part in response.aiter_bytes():
                    body.extend(part)
                    if len(body) > 40_000_000:
                        raise ValueError("Runner response exceeded its transfer limit")
            value: dict[str, Any] = json.loads(body)
            if value.get("ok"):
                value["files"] = {
                    name: base64.b64decode(data, validate=True)
                    for name, data in value.get("files", {}).items()
                }
            return value
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            raise ControlError(502, "artifact_runner_failed", "文件执行服务暂时不可用。") from None

    async def cancel(self, job_id: str) -> None:
        try:
            async with httpx.AsyncClient(
                timeout=15, trust_env=False, follow_redirects=False
            ) as client:
                response = await client.post(
                    f"{self.base_url}/jobs/{job_id}/cancel",
                    headers={"Authorization": "Bearer " + self.token},
                )
                response.raise_for_status()
        except httpx.HTTPError:
            # The fixed container has an independent 600s lifetime. A failed
            # cancel is visible in job state; startup reaping is a second boundary.
            raise ControlError(
                503, "artifact_cancel_unavailable", "执行服务暂未确认停止，将继续清理。"
            ) from None
