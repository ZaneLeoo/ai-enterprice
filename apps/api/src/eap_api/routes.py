"""Versioned API routes. Phase 0 includes liveness only."""

from fastapi import APIRouter

from eap_api.schemas import HealthResponse

router = APIRouter(prefix="/api/v1")


@router.get("/health", response_model=HealthResponse, tags=["health"])
def health() -> HealthResponse:
    """Report process liveness, not database or Redis readiness."""
    return HealthResponse()
