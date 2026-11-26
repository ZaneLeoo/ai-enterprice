"""Replaceable execution boundary. Only this provider knows the Runner HTTP API."""

import base64
import json
from typing import Any, Protocol, cast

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


class PythonExecutionProvider(Protocol):
    async def execute_python(
        self,
        exec_id: str,
        code: str,
        inputs: list[dict[str, str]],
    ) -> dict[str, Any]: ...

    async def cancel(self, job_id: str) -> None: ...


class DockerProvider:
    def __init__(self, settings: Settings) -> None:
        self.base_url = settings.artifact_runner_url.rstrip("/")
        self.token = settings.artifact_runner_token.get_secret_value()

    async def _post_execute(
        self,
        job_id: str,
        payload: dict[str, Any],
        *,
        timeout: float,
    ) -> dict[str, Any]:
        try:
            async with (
                httpx.AsyncClient(
                    timeout=timeout, trust_env=False, follow_redirects=False
                ) as client,
                client.stream(
                    "POST",
                    f"{self.base_url}/jobs/{job_id}/execute",
                    headers={"Authorization": "Bearer " + self.token},
                    json=payload,
                ) as response,
            ):
                if response.status_code == 429:
                    raise ControlError(429, "sandbox_busy", "沙箱正在执行其他任务，请稍后重试。")
                if response.status_code != 422:
                    response.raise_for_status()
                body = bytearray()
                async for part in response.aiter_bytes():
                    body.extend(part)
                    if len(body) > 40_000_000:
                        raise ValueError("Runner response exceeded its transfer limit")
            parsed_raw = json.loads(body)
            if not isinstance(parsed_raw, dict):
                raise TypeError("Runner returned an unexpected payload")
            parsed = cast(dict[str, Any], parsed_raw)
            if response.status_code == 422 and parsed.get("ok") is not False:
                raise ValueError("Runner returned an unexpected 422 payload")
            return parsed
        except ControlError:
            raise
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            raise ControlError(502, "artifact_runner_failed", "沙箱执行服务暂时不可用。") from None

    async def execute(
        self,
        job_id: str,
        language: str,
        extension: str,
        code: str,
        inputs: list[dict[str, str]],
    ) -> dict[str, Any]:
        value = await self._post_execute(
            job_id,
            {
                "mode": "office",
                "language": language,
                "format": extension,
                "code": code,
                "inputs": inputs,
            },
            timeout=280,
        )
        if value.get("ok"):
            value["files"] = {
                name: base64.b64decode(data, validate=True)
                for name, data in value.get("files", {}).items()
            }
        return value

    async def execute_python(
        self,
        exec_id: str,
        code: str,
        inputs: list[dict[str, str]],
    ) -> dict[str, Any]:
        value = await self._post_execute(
            exec_id,
            {
                "mode": "python",
                "language": "python",
                "code": code,
                "inputs": inputs,
            },
            timeout=95,
        )
        decoded_files: list[dict[str, Any]] = []
        for raw_item in value.get("files", []):
            if not isinstance(raw_item, dict):
                continue
            item = cast(dict[str, Any], raw_item)
            name = item.get("name")
            encoded = item.get("data")
            if isinstance(name, str) and isinstance(encoded, str):
                decoded_files.append(
                    {"name": name, "data": base64.b64decode(encoded, validate=True)}
                )
        value["files"] = decoded_files
        return value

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
