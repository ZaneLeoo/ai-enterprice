"""Versioned API liveness and readiness routes."""

from typing import Literal

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from eap_api.schemas import HealthResponse, ReadinessResponse

router = APIRouter(prefix="/api/v1")


@router.get("/health", response_model=HealthResponse, tags=["health"])
def health() -> HealthResponse:
    """Report process liveness without probing dependencies."""
    return HealthResponse()


@router.get(
    "/ready",
    response_model=ReadinessResponse,
    responses={503: {"model": ReadinessResponse}},
    tags=["health"],
)
def ready(request: Request) -> ReadinessResponse | JSONResponse:
    """Report whether the capabilities enabled for this process are initialized."""
    settings = request.app.state.settings
    checks: dict[str, Literal["ok", "not_ready"]] = {"application": "ok"}
    if settings.chat_enabled:
        for name, state_name in (
            ("database", "chat_store"),
            ("run_manager", "run_manager"),
            ("index_worker", "index_worker"),
        ):
            if getattr(request.app.state, state_name, None) is None:
                return JSONResponse(
                    status_code=503,
                    content={
                        "status": "not_ready",
                        "service": "eap-api",
                        "version": "0.1.0",
                        "checks": {**checks, name: "not_ready"},
                    },
                )
            checks[name] = "ok"
    return ReadinessResponse(status="ready", checks=checks)
