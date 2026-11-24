"""Contract tests for the intranet desktop release manifest and Windows installer download."""

from pathlib import Path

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
    assert payload["latest_version"] == "0.3.0"
    assert payload["min_version"] == "0.1.0"
    assert payload["download_url"] is None
    assert payload["filename"] is None
    assert payload["file_size_bytes"] is None
    assert payload["platform"] == "win32"
    assert isinstance(payload["release_notes"], str)
    assert payload["release_notes"].strip() != ""


def test_desktop_release_custom_config() -> None:
    custom_url = "https://intranet.example/QiHaoAI-Desktop-0.4.0-win-x64.exe"
    app = create_app(
        Settings(
            chat_enabled=False,
            desktop_latest_version="0.4.0",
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
        "latest_version": "0.4.0",
        "min_version": "0.2.0",
        "download_url": custom_url,
        "filename": None,
        "file_size_bytes": None,
        "release_notes": "测试新版",
        "platform": "win32",
    }


def test_desktop_release_discovers_latest_hosted_windows_installer(tmp_path: Path) -> None:
    (tmp_path / "QiHaoAI-Desktop-0.2.0-win-x64.exe").write_bytes(b"old-installer")
    newest = tmp_path / "QiHaoAI-Desktop-0.3.1-win-x64.exe"
    newest.write_bytes(b"MZ-new-installer-payload")
    (tmp_path / "README.txt").write_text("ignore me", encoding="utf-8")

    app = create_app(
        Settings(
            chat_enabled=False,
            desktop_latest_version="0.3.0",
            desktop_installer_dir=str(tmp_path),
            desktop_release_notes="",
        )
    )
    with TestClient(app) as client:
        release_resp = client.get("/api/v1/desktop/release")
        head_resp = client.head("/api/v1/desktop/download/windows")
        download_resp = client.get("/api/v1/desktop/download/windows")

    assert head_resp.status_code == 200
    assert head_resp.headers.get("content-length") == str(len(b"MZ-new-installer-payload"))

    assert release_resp.status_code == 200
    release_payload = release_resp.json()
    assert release_payload["latest_version"] == "0.3.1"
    assert release_payload["download_url"] == "/api/v1/desktop/download/windows"
    assert release_payload["filename"] == "QiHaoAI-Desktop-0.3.1-win-x64.exe"
    assert release_payload["file_size_bytes"] == len(b"MZ-new-installer-payload")
    assert release_payload["release_notes"].strip() != ""

    assert download_resp.status_code == 200
    assert download_resp.content == b"MZ-new-installer-payload"
    assert "QiHaoAI-Desktop-0.3.1-win-x64.exe" in download_resp.headers.get(
        "content-disposition", ""
    )
    assert download_resp.headers.get("cache-control") == "no-store"
    assert download_resp.headers.get("x-content-type-options") == "nosniff"


def test_desktop_download_windows_404_when_unpublished(tmp_path: Path) -> None:
    app = create_app(Settings(chat_enabled=False, desktop_installer_dir=str(tmp_path)))
    with TestClient(app) as client:
        response = client.get("/api/v1/desktop/download/windows")

    assert response.status_code == 404


def test_desktop_download_windows_redirects_when_external_url_configured() -> None:
    custom_url = "https://intranet.example/QiHaoAI-Desktop-0.3.0-win-x64.exe"
    app = create_app(Settings(chat_enabled=False, desktop_download_url=custom_url))
    with TestClient(app) as client:
        response = client.get("/api/v1/desktop/download/windows", follow_redirects=False)

    assert response.status_code == 302
    assert response.headers.get("location") == custom_url


@pytest.mark.parametrize(
    "unsafe_url",
    [
        "javascript:alert(1)",
        "file:///C:/test.exe",
        "ftp://example/a.exe",
        "/etc/passwd",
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
