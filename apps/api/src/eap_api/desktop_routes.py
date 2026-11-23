"""Lightweight intranet desktop client release manifest endpoint (V2-09)."""

from __future__ import annotations

from typing import Literal
from urllib.parse import urlparse

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict

router = APIRouter(prefix="/api/v1/desktop", tags=["desktop"])


class DesktopReleaseResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    latest_version: str
    min_version: str
    download_url: str | None = None
    release_notes: str
    platform: Literal["win32"] = "win32"


def _sanitize_download_url(raw: str) -> str | None:
    cleaned = raw.strip()
    if not cleaned:
        return None
    parsed = urlparse(cleaned)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return None
    return cleaned


@router.get("/release", response_model=DesktopReleaseResponse)
def get_desktop_release(request: Request) -> DesktopReleaseResponse:
    """Return the latest configured intranet desktop release metadata."""
    settings = request.app.state.settings
    latest = (settings.desktop_latest_version or "0.2.0").strip() or "0.2.0"
    minimum = (settings.desktop_min_version or "0.1.0").strip() or "0.1.0"
    notes = (settings.desktop_release_notes or "").strip()
    return DesktopReleaseResponse(
        latest_version=latest,
        min_version=minimum,
        download_url=_sanitize_download_url(settings.desktop_download_url or ""),
        release_notes=notes,
        platform="win32",
    )
