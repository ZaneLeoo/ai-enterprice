"""Contract tests for the intranet desktop release metadata endpoint (V2-09)."""

import pytest
from fastapi.testclient import TestClient

from eap_api.config import Settings
from eap_api.main import create_app


def test_desktop_release_default_config() -> None:
    app = create_app(Settings(chat_enabled=False))
    with TestClient(app) as client:
        response = client.get("/api/v1/desktop/release")

    assert response.status_code == 200
    assert response.headers.get("cache-control") == "no-store"
    payload = response.json()
    assert payload["latest_version"] == "0.2.0"
    assert payload["min_version"] == "0.1.0"
    assert payload["download_url"] is None
    assert payload["platform"] == "win32"
    assert isinstance(payload["release_notes"], str)
    assert payload["release_notes"].strip() != ""


def test_desktop_release_custom_config() -> None:
    custom_url = "https://intranet.example/QiHaoAI-Desktop-0.3.0-win-x64.exe"
    app = create_app(
        Settings(
            chat_enabled=False,
            desktop_latest_version="0.3.0",
            desktop_min_version="0.2.0",
            desktop_download_url=custom_url,
            desktop_release_notes="测试新版",
        )
    )
    with TestClient(app) as client:
        response = client.get("/api/v1/desktop/release")

    assert response.status_code == 200
    assert response.headers.get("cache-control") == "no-store"
    assert response.json() == {
        "latest_version": "0.3.0",
        "min_version": "0.2.0",
        "download_url": custom_url,
        "release_notes": "测试新版",
        "platform": "win32",
    }


@pytest.mark.parametrize(
    "unsafe_url",
    [
        "javascript:alert(1)",
        "file:///C:/test.exe",
        "ftp://example/a.exe",
    ],
)
def test_desktop_release_filters_non_http_download_urls(unsafe_url: str) -> None:
    app = create_app(
        Settings(
            chat_enabled=False,
            desktop_download_url=unsafe_url,
        )
    )
    with TestClient(app) as client:
        response = client.get("/api/v1/desktop/release")

    assert response.status_code == 200
    assert response.json()["download_url"] is None
