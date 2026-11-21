"""Chat message feedback and Admin read-only feedback table routes (V2-07)."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.control_errors import ControlError
from eap_api.feedback_service import (
    AdminFeedbackPage,
    FeedbackRating,
    MessageFeedbackInput,
    MessageFeedbackView,
)
from eap_api.identity_auth import PrincipalDep

router = APIRouter(prefix="/api/v1/runs", tags=["feedback"])
admin_router = APIRouter(
    prefix=ADMIN_PATH,
    dependencies=[Depends(require_admin)],
    tags=["admin-feedback"],
)


def _require_feedback(request: Request) -> Any:
    service = getattr(request.app.state, "feedback", None)
    if service is None:
        raise ControlError(503, "feedback_unavailable", "回答反馈服务暂不可用。")
    return service


@router.put("/{run_id}/feedback", response_model=MessageFeedbackView)
async def submit_feedback(
    run_id: str,
    payload: MessageFeedbackInput,
    request: Request,
    principal: PrincipalDep,
) -> MessageFeedbackView:
    result: MessageFeedbackView = await _require_feedback(request).upsert(
        principal.identity, run_id, payload
    )
    return result


@router.delete("/{run_id}/feedback", status_code=204)
async def delete_feedback(
    run_id: str,
    request: Request,
    principal: PrincipalDep,
) -> None:
    await _require_feedback(request).delete(principal.identity, run_id)


@admin_router.get("/feedback", response_model=AdminFeedbackPage)
async def list_admin_feedback(
    request: Request,
    tenant_id: Annotated[str | None, Query(max_length=80)] = None,
    rating: Annotated[FeedbackRating | None, Query()] = None,
    q: Annotated[str | None, Query(max_length=120)] = None,
    page: Annotated[int, Query(ge=1, le=10000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> AdminFeedbackPage:
    result: AdminFeedbackPage = await _require_feedback(request).admin_list(
        tenant_id=tenant_id or None,
        rating=rating,
        q=q,
        page=page,
        page_size=page_size,
    )
    return result
