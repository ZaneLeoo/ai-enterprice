"""Authenticated job progress and downloads. Historical messages grant no access."""

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.responses import FileResponse, StreamingResponse

from eap_api.admin_auth import check_origin
from eap_api.artifact_service import TERMINAL_JOBS, ArtifactService
from eap_api.control_db import fetch_one
from eap_api.control_errors import ControlError
from eap_api.identity import Principal
from eap_api.identity_auth import PrincipalDep, get_principal
from eap_api.spreadsheet_preview import SpreadsheetPreviewView, build_spreadsheet_preview

router = APIRouter(prefix="/api/v1/artifacts", tags=["artifacts"])


def service(request: Request) -> ArtifactService:
    value = getattr(request.app.state, "artifacts", None)
    if not isinstance(value, ArtifactService):
        raise ControlError(503, "artifact_unavailable", "文件服务尚未启用。")
    return value


def pdf_download_filename(filename: str) -> str:
    stem = filename.rsplit(".", 1)[0] if "." in filename else filename
    cleaned = stem.strip(". ") or "文档"
    return f"{cleaned}.pdf"


def artifact_view(row: dict[str, Any]) -> dict[str, Any]:
    artifact_id = row["id"]
    return {
        **{
            key: row[key]
            for key in (
                "id",
                "filename",
                "mime_type",
                "bytes",
                "sha256",
                "version",
                "parent_id",
                "created_at",
                "expires_at",
                "checks",
            )
        },
        "download_url": f"/api/v1/artifacts/{artifact_id}/download",
        "pdf_download_url": f"/api/v1/artifacts/{artifact_id}/download-pdf",
        "preview_url": f"/api/v1/artifacts/{artifact_id}/preview",
        "thumbnail_url": f"/api/v1/artifacts/{artifact_id}/thumbnail",
    }


async def job_view(svc: ArtifactService, job_id: str, principal: Principal) -> dict[str, Any]:
    row = await svc.authorize_job(job_id, principal)
    async with svc.store.pool.connection() as conn:
        artifact = await fetch_one(
            conn, "SELECT * FROM artifacts WHERE job_id=%s AND expires_at>now()", (job_id,)
        )
    return {
        **{
            key: row[key]
            for key in (
                "id",
                "status",
                "title",
                "format",
                "attempt",
                "error_code",
                "created_at",
                "updated_at",
                "finished_at",
                "expires_at",
            )
        },
        "artifact": artifact_view(artifact) if artifact else None,
    }


@router.get("/jobs/{job_id}")
async def get_job(job_id: UUID, request: Request, principal: PrincipalDep) -> dict[str, Any]:
    request.state.artifact_no_store = True
    return await job_view(service(request), str(job_id), principal)


@router.get("/jobs/{job_id}/events")
async def job_events(job_id: UUID, request: Request, principal: PrincipalDep) -> StreamingResponse:
    svc = service(request)
    await job_view(svc, str(job_id), principal)

    async def events() -> AsyncIterator[str]:
        previous = ""
        while not await request.is_disconnected():
            try:
                # Recheck session expiry, credential rotation, roles and grants after every wait.
                current = await get_principal(request)
                value = await job_view(svc, str(job_id), current)
            except ControlError:
                yield "event: access.revoked\ndata: {}\n\n"
                return
            encoded = json.dumps(jsonable_encoder(value), ensure_ascii=False)
            if encoded != previous:
                yield f"event: job.updated\ndata: {encoded}\n\n"
                previous = encoded
            else:
                yield ": keepalive\n\n"
            if value["status"] in TERMINAL_JOBS:
                return
            await asyncio.sleep(1)

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@router.post("/jobs/{job_id}/cancel")
async def cancel_job(job_id: UUID, request: Request, principal: PrincipalDep) -> dict[str, Any]:
    check_origin(request)
    svc = service(request)
    job = await job_view(svc, str(job_id), principal)
    if job["status"] not in TERMINAL_JOBS:
        await svc.cancel(str(job_id))
    return await job_view(svc, str(job_id), principal)


@router.get("/{artifact_id}")
async def get_artifact(
    artifact_id: UUID, request: Request, principal: PrincipalDep
) -> dict[str, Any]:
    row = await service(request).artifact(str(artifact_id), principal)
    return artifact_view(row)


async def file_response(
    artifact_id: str,
    kind: Literal["download", "download_pdf", "preview", "thumbnail"],
    request: Request,
    principal: Principal,
) -> FileResponse:
    svc = service(request)
    row = await svc.artifact(artifact_id, principal)
    name = (
        "result." + row["format"]
        if kind == "download"
        else "result.pdf"
        if kind in {"preview", "download_pdf"}
        else "thumbnail.png"
    )
    mime_type = (
        row["mime_type"]
        if kind == "download"
        else "application/pdf"
        if kind in {"preview", "download_pdf"}
        else "image/png"
    )
    download_name = (
        row["filename"]
        if kind == "download"
        else pdf_download_filename(str(row["filename"]))
        if kind == "download_pdf"
        else name
    )
    path = svc.storage.file(artifact_id, name)
    return FileResponse(
        path,
        media_type=mime_type,
        filename=download_name,
        content_disposition_type="attachment" if kind in {"download", "download_pdf"} else "inline",
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox; default-src 'none'",
            "Referrer-Policy": "no-referrer",
        },
    )


@router.get("/{artifact_id}/download")
async def download(artifact_id: UUID, request: Request, principal: PrincipalDep) -> FileResponse:
    return await file_response(str(artifact_id), "download", request, principal)


@router.get("/{artifact_id}/download-pdf")
async def download_pdf(
    artifact_id: UUID, request: Request, principal: PrincipalDep
) -> FileResponse:
    return await file_response(str(artifact_id), "download_pdf", request, principal)


@router.get("/{artifact_id}/preview")
async def preview(artifact_id: UUID, request: Request, principal: PrincipalDep) -> FileResponse:
    return await file_response(str(artifact_id), "preview", request, principal)


@router.get("/{artifact_id}/spreadsheet", response_model=SpreadsheetPreviewView)
async def spreadsheet_preview(
    artifact_id: UUID, request: Request, response: Response, principal: PrincipalDep
) -> SpreadsheetPreviewView:
    svc = service(request)
    row = await svc.artifact(str(artifact_id), principal)
    if row["format"] != "xlsx":
        raise ControlError(
            415, "spreadsheet_preview_unsupported", "仅 Excel 工作簿支持表格视图预览。"
        )
    path = svc.storage.file(str(artifact_id), "result.xlsx")
    data = await asyncio.to_thread(path.read_bytes)
    response.headers["Cache-Control"] = "no-store"
    return await asyncio.to_thread(build_spreadsheet_preview, data, str(row["filename"]))


@router.get("/{artifact_id}/thumbnail")
async def thumbnail(artifact_id: UUID, request: Request, principal: PrincipalDep) -> FileResponse:
    return await file_response(str(artifact_id), "thumbnail", request, principal)
