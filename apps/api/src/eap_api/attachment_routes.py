"""Authorized temporary chat attachment upload, draft delete, preview and download routes."""

from __future__ import annotations

import asyncio
from typing import Annotated
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from starlette.responses import FileResponse, Response

from eap_api.attachment_parser import INLINE_ATTACHMENT_MIMES, MAX_DOCUMENT_BYTES
from eap_api.attachment_service import AttachmentService
from eap_api.chat_contract import ChatAttachmentView
from eap_api.control_errors import ControlError
from eap_api.identity_auth import PrincipalDep
from eap_api.spreadsheet_preview import (
    XLSX_MEDIA_TYPE,
    SpreadsheetPreviewView,
    build_spreadsheet_preview,
)

router = APIRouter(prefix="/api/v1/attachments", tags=["attachments"])


def get_attachments(request: Request) -> AttachmentService:
    service = getattr(request.app.state, "attachments", None)
    if not isinstance(service, AttachmentService):
        raise ControlError(503, "attachments_unavailable", "会话附件服务尚未就绪。")
    return service


AttachmentDep = Annotated[AttachmentService, Depends(get_attachments)]


def _content_disposition(kind: str, filename: str) -> str:
    ascii_name = (
        "".join(
            ch if 32 <= ord(ch) < 127 and ch not in {'"', "\\", ";"} else "_" for ch in filename
        )
        or "attachment"
    )
    return f"{kind}; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(filename)}"


@router.post("", status_code=201, response_model=ChatAttachmentView)
async def upload_attachment(
    attachments: AttachmentDep,
    principal: PrincipalDep,
    file: Annotated[UploadFile, File(...)],
    session_id: Annotated[str | None, Form()] = None,
) -> ChatAttachmentView:
    raw_name = file.filename or "attachment"
    chunks: list[bytes] = []
    total = 0
    cap = MAX_DOCUMENT_BYTES + 1
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > cap:
            raise ControlError(
                413, "attachment_too_large", "上传文件超出单文件最大体积限制（20 MB）。"
            )
        chunks.append(chunk)
    data = b"".join(chunks)
    clean_session = (
        session_id.strip() if isinstance(session_id, str) and session_id.strip() else None
    )
    return await attachments.upload(principal, raw_name, data, session_id=clean_session)


@router.delete("/{attachment_id}", status_code=204)
async def delete_draft_attachment(
    attachment_id: UUID,
    attachments: AttachmentDep,
    principal: PrincipalDep,
) -> Response:
    await attachments.delete_draft(str(attachment_id), principal)
    return Response(status_code=204)


@router.get("/{attachment_id}/download")
async def download_attachment(
    attachment_id: UUID,
    attachments: AttachmentDep,
    principal: PrincipalDep,
) -> FileResponse:
    row = await attachments.authorize_file(str(attachment_id), principal)
    path = attachments.storage.file(str(row["id"]), str(row["extension"]))
    return FileResponse(
        path,
        media_type=str(row["mime_type"]),
        headers={
            "Content-Disposition": _content_disposition("attachment", str(row["filename"])),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/{attachment_id}/content")
async def inline_attachment_content(
    attachment_id: UUID,
    attachments: AttachmentDep,
    principal: PrincipalDep,
) -> FileResponse:
    row = await attachments.authorize_file(str(attachment_id), principal)
    mime_type = str(row["mime_type"])
    if mime_type not in INLINE_ATTACHMENT_MIMES:
        raise ControlError(
            415, "attachment_preview_unsupported", "该文件类型不支持直接预览，请下载查看。"
        )
    path = attachments.storage.file(str(row["id"]), str(row["extension"]))
    headers = {
        "Content-Disposition": _content_disposition("inline", str(row["filename"])),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
    }
    if not mime_type.startswith("image/") and mime_type != "application/pdf":
        headers["Content-Security-Policy"] = "default-src 'none'; sandbox"
    return FileResponse(path, media_type=mime_type, headers=headers)


@router.get("/{attachment_id}/spreadsheet", response_model=SpreadsheetPreviewView)
async def attachment_spreadsheet_preview(
    attachment_id: UUID,
    response: Response,
    attachments: AttachmentDep,
    principal: PrincipalDep,
) -> SpreadsheetPreviewView:
    row = await attachments.authorize_file(str(attachment_id), principal)
    mime_type = str(row["mime_type"])
    ext = str(row["extension"]).lower().lstrip(".")
    if mime_type != XLSX_MEDIA_TYPE and ext != "xlsx":
        raise ControlError(
            415, "spreadsheet_preview_unsupported", "仅 Excel 工作簿支持表格视图预览。"
        )
    path = attachments.storage.file(str(row["id"]), str(row["extension"]))
    data = await asyncio.to_thread(path.read_bytes)
    response.headers["Cache-Control"] = "no-store"
    return await asyncio.to_thread(build_spreadsheet_preview, data, str(row["filename"]))
