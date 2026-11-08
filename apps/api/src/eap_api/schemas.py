"""Public API contracts."""

from typing import Literal

from pydantic import BaseModel


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    service: Literal["eap-api"] = "eap-api"
    version: str = "0.1.0"


class ErrorDetail(BaseModel):
    code: str
    message: str
    trace_id: str | None = None
    request_id: str | None = None
    quota_scope: str | None = None
    quota_metric: str | None = None
    retry_after_seconds: int | None = None


class ErrorResponse(BaseModel):
    error: ErrorDetail
