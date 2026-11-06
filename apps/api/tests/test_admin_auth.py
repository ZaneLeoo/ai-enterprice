import hashlib

from fastapi.testclient import TestClient
from pydantic import SecretStr

from eap_api.admin_auth import PBKDF_ROUNDS, AdminAuth
from eap_api.config import Settings
from eap_api.main import create_app

PATH = "/api/v1/admin"


def test_bootstrap_session_is_required_expiring_and_revocable() -> None:
    password = "test-only-admin-password"
    salt = bytes(range(16))
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF_ROUNDS).hex()
    settings = Settings(admin_password_hash=SecretStr(f"pbkdf2-sha256${salt.hex()}${digest}"))
    app = create_app()
    auth = AdminAuth(settings)
    app.state.admin_auth = auth
    with TestClient(app) as client:
        assert client.get(f"{PATH}/overview").status_code == 401
        login = {"username": "admin", "password": password}
        assert (
            client.post(
                f"{PATH}/login", json=login, headers={"Origin": "http://other.test"}
            ).status_code
            == 403
        )
        assert client.post(f"{PATH}/login", json={**login, "password": "wrong"}).status_code == 401
        response = client.post(f"{PATH}/login", json=login, headers={"Origin": "http://testserver"})
        assert response.status_code == 200
        assert password not in response.text and digest not in response.text
        assert "HttpOnly" in response.headers["Set-Cookie"]
        assert "SameSite=strict" in response.headers["Set-Cookie"]
        assert client.get(f"{PATH}/overview").status_code == 200
        assert (
            client.post(f"{PATH}/logout", headers={"Origin": "http://testserver:8081"}).status_code
            == 403
        )
        assert client.post(f"{PATH}/logout").status_code == 204
        assert client.get(f"{PATH}/overview").status_code == 401
        assert client.post(f"{PATH}/login", json=login).status_code == 200
        for key in auth.sessions:
            auth.sessions[key] = 0
        assert client.get(f"{PATH}/overview").status_code == 401


def test_admin_has_no_default_password() -> None:
    app = create_app()
    app.state.admin_auth = AdminAuth(Settings(admin_password_hash=SecretStr("")))
    with TestClient(app) as client:
        assert client.get(f"{PATH}/session").json() == {"configured": False, "username": None}
        assert (
            client.post(
                f"{PATH}/login", json={"username": "admin", "password": "admin"}
            ).status_code
            == 503
        )
