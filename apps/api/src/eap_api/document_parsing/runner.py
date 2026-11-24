"""Subprocess orchestrator for isolated, timeout- and memory-bounded document parsing."""

from __future__ import annotations

import asyncio
import json
import logging
import sys
from pathlib import Path
from typing import Any, cast

from eap_api.control_errors import ControlError
from eap_api.document_parsing.base import DEFAULT_MEMORY_LIMIT_MB

logger = logging.getLogger("eap.document_parsing")

DEFAULT_PARSE_TIMEOUT_SECONDS = 180.0


async def run_parse_subprocess(
    source: Path,
    destination: Path,
    media_type: str,
    *,
    timeout_seconds: float = DEFAULT_PARSE_TIMEOUT_SECONDS,
    memory_limit_mb: int = DEFAULT_MEMORY_LIMIT_MB,
    preferred: str | None = None,
    render_scanned_pages: bool = True,
) -> dict[str, Any]:
    """Execute native parsing in an isolated child process with timeout and memory limits."""
    destination.mkdir(parents=True, exist_ok=True)
    cmd = [
        sys.executable,
        "-m",
        "eap_api.document_parsing.parse_cli",
        str(source),
        str(destination),
        media_type,
        "--memory-limit-mb",
        str(memory_limit_mb),
    ]
    if preferred:
        cmd.extend(["--preferred", preferred])
    if not render_scanned_pages:
        cmd.append("--skip-scanned-render")

    process = await asyncio.create_subprocess_exec(
        *cmd,
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        async with asyncio.timeout(timeout_seconds):
            _, stderr_bytes = await process.communicate()
    except TimeoutError:
        process.kill()
        await process.wait()
        logger.warning("document_parse.timeout media_type=%s", media_type)
        raise ControlError(
            504,
            "document_parse_timeout",
            "文档解析超时，请检查文件体积或结构复杂度后重试。",
        ) from None
    except BaseException:
        process.kill()
        await process.wait()
        raise

    if process.returncode != 0:
        stderr_text = stderr_bytes.decode("utf-8", errors="replace").strip()
        err_preview = stderr_text[:240]
        logger.warning(
            "document_parse.failed code=%s media_type=%s detail=%s",
            process.returncode,
            media_type,
            err_preview,
        )
        if (
            process.returncode in (137, -9)
            or "document_parse_oom" in stderr_text
            or "MemoryError" in stderr_text
        ):
            raise ControlError(
                422,
                "document_parse_memory_limit",
                "文档解析内存超过安全上限，请拆分文件或降低图片分辨率后重试。",
            )
        raise ControlError(
            422,
            "document_parse_failed",
            "文档解析失败，请确认文件未损坏且格式有效后重试。",
        )

    parsed_file = destination / "parsed.json"
    if not parsed_file.is_file():
        raise ControlError(422, "document_parse_failed", "文档解析未生成有效结果，请稍后重试。")
    return cast(dict[str, Any], json.loads(parsed_file.read_text(encoding="utf-8")))


__all__ = [
    "DEFAULT_MEMORY_LIMIT_MB",
    "DEFAULT_PARSE_TIMEOUT_SECONDS",
    "run_parse_subprocess",
]
