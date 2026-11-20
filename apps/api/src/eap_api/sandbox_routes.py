"""Authenticated sandbox output file metadata, preview and download endpoints."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse

from eap_api.control_errors import ControlError
from eap_api.identity import Principal
from eap_api.identity_auth import PrincipalDep
from eap_api.sandbox_contract import SANDBOX_INLINE_MIMES, SandboxOutputFile
from eap_api.sandbox_service import SandboxService, sandbox_file_view

router = APIRouter(prefix="/api/v1/sandbox", tags=["sandbox"])


def service(request: Request) -> SandboxService:
    value = getattr(request.app.state, "sandbox", None)
    if not isinstance(value, SandboxService):
        raise ControlError(503, "sandbox_unavailable", "沙箱文件服务尚未启用。")
    return value


@router.get("/files/{file_id}", response_model=SandboxOutputFile)
async def get_sandbox_file(
    file_id: UUID, request: Request, principal: PrincipalDep
) -> SandboxOutputFile:
    row = await service(request).authorize_file(str(file_id), principal)
    return sandbox_file_view(row)


async def _serve_file(
    file_id: str,
    mode: Literal["download", "content"],
    request: Request,
    principal: Principal,
) -> FileResponse:
    svc = service(request)
    row = await svc.authorize_file(file_id, principal)
    mime_type = str(row["mime_type"])
    if mode == "content" and mime_type not in SANDBOX_INLINE_MIMES:
        raise ControlError(415, "sandbox_preview_unsupported", "该文件类型仅支持下载查看。")
    path = svc.storage.file(file_id, str(row["extension"]))
    media_type = (
        f"{mime_type}; charset=utf-8"
        if mime_type in {"text/plain", "text/csv", "text/markdown", "application/json"}
        else mime_type
    )
    return FileResponse(
        path,
        media_type=media_type,
        filename=str(row["filename"]),
        content_disposition_type="attachment" if mode == "download" else "inline",
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox; default-src 'none'",
            "Referrer-Policy": "no-referrer",
        },
    )


@router.get("/files/{file_id}/download")
async def download_sandbox_file(
    file_id: UUID, request: Request, principal: PrincipalDep
) -> FileResponse:
    return await _serve_file(str(file_id), "download", request, principal)


@router.get("/files/{file_id}/content")
async def content_sandbox_file(
    file_id: UUID, request: Request, principal: PrincipalDep
) -> FileResponse:
    return await _serve_file(str(file_id), "content", request, principal)
