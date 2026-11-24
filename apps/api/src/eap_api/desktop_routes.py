"""Lightweight intranet desktop client release manifest and installer distribution (V2-09+)."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, RedirectResponse, Response
from pydantic import BaseModel, ConfigDict

from eap_api.config import DEFAULT_DESKTOP_RELEASE_NOTES

router = APIRouter(prefix="/api/v1/desktop", tags=["desktop"])

WINDOWS_DOWNLOAD_PATH = "/api/v1/desktop/download/windows"
_INSTALLER_VERSION_RE = re.compile(
    r"^QiHaoAI-Desktop-(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?)-win-(?:x64|arm64|ia32)\.exe$",
    re.IGNORECASE,
)


@dataclass(frozen=True, slots=True)
class HostedInstaller:
    path: Path
    filename: str
    size_bytes: int
    version: str | None


class DesktopReleaseResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    latest_version: str
    min_version: str
    download_url: str | None = None
    filename: str | None = None
    file_size_bytes: int | None = None
    release_notes: str
    platform: Literal["win32"] = "win32"


def _semver_key(raw: str) -> tuple[int, int, int]:
    cleaned = raw.strip().lstrip("vV").split("-", 1)[0].split("+", 1)[0]
    parts = cleaned.split(".")
    nums: list[int] = []
    for part in parts[:3]:
        try:
            nums.append(max(0, int(part)))
        except ValueError:
            nums.append(0)
    while len(nums) < 3:
        nums.append(0)
    return (nums[0], nums[1], nums[2])


def _sanitize_download_url(raw: str) -> str | None:
    cleaned = raw.strip()
    if not cleaned:
        return None
    if cleaned == WINDOWS_DOWNLOAD_PATH:
        return cleaned
    parsed = urlparse(cleaned)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return None
    return cleaned


def _discover_windows_installer(installer_dir: str) -> HostedInstaller | None:
    cleaned = (installer_dir or "").strip()
    if not cleaned:
        return None
    root = Path(cleaned)
    try:
        resolved_root = root.resolve(strict=True)
    except OSError:
        return None
    if not resolved_root.is_dir():
        return None

    candidates: list[tuple[int, tuple[int, int, int], float, HostedInstaller]] = []
    try:
        entries = list(resolved_root.iterdir())
    except OSError:
        return None

    for entry in entries:
        if entry.suffix.lower() != ".exe":
            continue
        try:
            resolved = entry.resolve(strict=True)
            if not resolved.is_relative_to(resolved_root):
                continue
            info = resolved.stat()
        except OSError:
            continue
        if not resolved.is_file() or info.st_size <= 0:
            continue
        match = _INSTALLER_VERSION_RE.match(entry.name)
        version = match.group(1) if match else None
        priority = 1 if version else 0
        ver_key = _semver_key(version) if version else (0, 0, 0)
        candidates.append(
            (
                priority,
                ver_key,
                info.st_mtime,
                HostedInstaller(
                    path=resolved,
                    filename=entry.name,
                    size_bytes=info.st_size,
                    version=version,
                ),
            )
        )

    if not candidates:
        return None
    candidates.sort(key=lambda item: (item[0], item[1], item[2]), reverse=True)
    return candidates[0][3]


@router.get("/release", response_model=DesktopReleaseResponse)
def get_desktop_release(request: Request) -> DesktopReleaseResponse:
    """Return the latest configured or locally hosted intranet desktop release metadata."""
    settings = request.app.state.settings
    latest = (settings.desktop_latest_version or "0.3.0").strip() or "0.3.0"
    minimum = (settings.desktop_min_version or "0.1.0").strip() or "0.1.0"
    notes = (settings.desktop_release_notes or "").strip() or DEFAULT_DESKTOP_RELEASE_NOTES
    explicit_url = _sanitize_download_url(settings.desktop_download_url or "")

    if explicit_url:
        return DesktopReleaseResponse(
            latest_version=latest,
            min_version=minimum,
            download_url=explicit_url,
            release_notes=notes,
            platform="win32",
        )

    hosted = _discover_windows_installer(settings.desktop_installer_dir or "")
    if hosted is not None:
        effective_version = latest
        if hosted.version and _semver_key(hosted.version) >= _semver_key(latest):
            effective_version = hosted.version
        return DesktopReleaseResponse(
            latest_version=effective_version,
            min_version=minimum,
            download_url=WINDOWS_DOWNLOAD_PATH,
            filename=hosted.filename,
            file_size_bytes=hosted.size_bytes,
            release_notes=notes,
            platform="win32",
        )

    return DesktopReleaseResponse(
        latest_version=latest,
        min_version=minimum,
        download_url=None,
        release_notes=notes,
        platform="win32",
    )


@router.get(
    "/download/windows",
    response_class=Response,
    operation_id="download_windows_installer_get",
)
def download_windows_installer(request: Request) -> Response:
    """Stream the hosted Windows installer or redirect to the configured release URL."""
    settings = request.app.state.settings
    explicit_url = _sanitize_download_url(settings.desktop_download_url or "")
    if explicit_url and explicit_url != WINDOWS_DOWNLOAD_PATH:
        return RedirectResponse(
            url=explicit_url,
            status_code=302,
            headers={"Cache-Control": "no-store"},
        )

    hosted = _discover_windows_installer(settings.desktop_installer_dir or "")
    if hosted is None:
        raise HTTPException(
            status_code=404,
            detail="Windows 客户端安装包尚未发布，请联系管理员部署安装包。",
        )

    return FileResponse(
        path=hosted.path,
        media_type="application/octet-stream",
        filename=hosted.filename,
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.head(
    "/download/windows",
    response_class=Response,
    operation_id="download_windows_installer_head",
)
def head_windows_installer(request: Request) -> Response:
    """Head request for hosted Windows installer."""
    return download_windows_installer(request)
