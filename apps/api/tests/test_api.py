"""Contract checks for the foundation API."""

from fastapi import FastAPI
from fastapi.testclient import TestClient

from eap_api.main import create_app


def test_health_contract() -> None:
    with TestClient(create_app()) as client:
        response = client.get("/api/v1/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "eap-api", "version": "0.1.0"}
    assert response.headers["x-request-id"]


def test_readiness_contract_without_optional_chat() -> None:
    with TestClient(create_app()) as client:
        response = client.get("/api/v1/ready")
    assert response.status_code == 200
    assert response.json() == {
        "status": "ready",
        "service": "eap-api",
        "version": "0.1.0",
        "checks": {"application": "ok"},
    }


def test_unknown_route_has_safe_error() -> None:
    with TestClient(create_app()) as client:
        response = client.get("/missing?token=secret-value")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"
    assert "secret-value" not in response.text


def add_test_routes(app: FastAPI) -> None:
    @app.get("/test/number")
    def number(value: int) -> int:
        return value

    @app.get("/test/failure")
    def failure() -> None:
        raise RuntimeError("secret-credential")


def test_invalid_input_is_not_echoed() -> None:
    app = create_app()
    add_test_routes(app)
    with TestClient(app) as client:
        response = client.get("/test/number?value=secret-input")
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"
    assert "secret-input" not in response.text


def test_internal_error_is_sanitized() -> None:
    app = create_app()
    add_test_routes(app)
    with TestClient(app) as client:
        response = client.get("/test/failure")
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "internal_error"
    assert "secret-credential" not in response.text
    assert response.headers["x-request-id"]


def test_openapi_exposes_health_and_error_contracts() -> None:
    schema = create_app().openapi()
    assert "/api/v1/health" in schema["paths"]
    assert "/api/v1/ready" in schema["paths"]
    assert "ErrorResponse" in schema["components"]["schemas"]
