"""Temporary chat attachment storage, binding, visual transcription, multimodal assembly and cleanup."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import re
import shutil
import time
from collections.abc import Awaitable, Callable
from pathlib import Path, PurePosixPath
from typing import Any, Literal, cast
from uuid import UUID, uuid4

import httpx
from langchain_core.messages import AIMessage, HumanMessage
from langsmith import tracing_context  # pyright: ignore[reportUnknownVariableType] -- upstream Mapping
from psycopg import AsyncConnection

from eap_api.attachment_parser import (
    INLINE_ATTACHMENT_MIMES,
    ExtractedVisualItem,
    clip_extracted_text,
    parse_attachment,
)
from eap_api.chat_contract import ChatAttachmentView
from eap_api.config import Settings
from eap_api.control_db import fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import resolve_system_default_model_settings
from eap_api.identity import Principal
from eap_api.model_adapter import create_chat_model
from eap_api.model_config import ModelSettings
from eap_api.session_routes import ensure_session_access
from eap_api.store import ChatStore, Identity

logger = logging.getLogger(__name__)

MAX_ATTACHMENT_STORAGE_BYTES = 500_000_000
MAX_ATTACHMENTS_PER_MESSAGE = 6
MAX_IMAGES_PER_MESSAGE = 4
DRAFT_TTL_HOURS = 24
MAX_TURN_TEXT_BUDGET = 48_000
MAX_FOLLOWUP_TEXT_BUDGET = 10_000
VISION_TRANSCRIBE_CONCURRENCY = 4
VISION_TRANSCRIBE_TIMEOUT_MIN = 45.0
VISION_TRANSCRIBE_TIMEOUT_MAX = 90.0
VISION_MAX_CHARS_PER_ITEM = 3_000

_UNSAFE_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
SANDBOX_MOUNTABLE_EXTENSIONS = frozenset(
    {
        "docx",
        "xlsx",
        "pptx",
        "csv",
        "tsv",
        "json",
        "txt",
        "md",
        "yaml",
        "yml",
        "xml",
        "log",
        "pdf",
        "png",
        "jpg",
        "jpeg",
        "webp",
        "gif",
    }
)

EMBEDDED_IMAGE_SYSTEM_PROMPT = (
    "你是企业文档视觉解析助手。请忠实、准确、精炼地转写这张文档内嵌图片中的全部有效信息，供下游文字模型完整理解文档。\n"
    "要求：\n"
    "1. 完整提取图中所有可见文字、标题、编号、公式、指标数值、单位与图例。\n"
    "2. 若为数据图表，列出坐标轴含义、图例系列、关键数值点与趋势结论。\n"
    "3. 若为表格或截图，尽量用简洁 Markdown 表格还原行列结构。\n"
    "4. 若为流程图、架构图或实物示意图，简明描述核心节点、连接关系与标注文字。\n"
    "5. 严禁臆测图中不存在的文字或数字；直接输出解析正文，不要寒暄。"
)

SCANNED_PAGE_SYSTEM_PROMPT = (
    "你是企业扫描件文档高精度转写助手。请将这一整页扫描图像忠实转写为结构化 Markdown 文本，供下游模型完整阅读。\n"
    "要求：\n"
    "1. 按阅读顺序完整转写所有标题、段落、编号条款、金额、日期、印章或签字可见文字。\n"
    "2. 扫描页中的表格请准确转写为 Markdown 表格，保留全部行列数值。\n"
    "3. 若页内包含配图、曲线图、二维码或示意图，在对应位置简要说明其关键内容与标注。\n"
    "4. 严禁编造模糊不清的内容（如确实无法辨认请标注[字迹模糊]）；直接输出转写内容，不要寒暄。"
)

VisualStatus = Literal["none", "pending", "completed", "skipped", "partial"]
VisualManifestItem = dict[str, Any]
VisualTranscriber = Callable[
    [ModelSettings, list[VisualManifestItem], "AttachmentStorage", str],
    Awaitable[dict[int, str | None]],
]
ProgressCallback = Callable[[str], Awaitable[None]]


def attachment_view(row: dict[str, Any]) -> ChatAttachmentView:
    file_id = str(row["id"])
    mime_type = str(row["mime_type"])
    raw_status = str(row.get("vision_status") or "none")
    vision_status: VisualStatus = (
        cast(VisualStatus, raw_status)
        if raw_status in {"none", "pending", "completed", "skipped", "partial"}
        else "none"
    )
    return ChatAttachmentView(
        id=file_id,
        filename=str(row["filename"]),
        extension=str(row["extension"]),
        mime_type=mime_type,
        bytes=int(row["bytes"]),
        kind=cast(Literal["image", "document", "data", "text"], row["kind"]),
        extracted_chars=int(row.get("extracted_chars", 0)),
        truncated=bool(row.get("truncated", False)),
        page_count=int(row["page_count"]) if row.get("page_count") is not None else None,
        width=int(row["width"]) if row.get("width") is not None else None,
        height=int(row["height"]) if row.get("height") is not None else None,
        embedded_image_count=int(row.get("embedded_image_count") or 0),
        scanned_page_count=int(row.get("scanned_page_count") or 0),
        is_scanned_pdf=bool(row.get("is_scanned_pdf", False)),
        vision_status=vision_status,
        download_url=f"/api/v1/attachments/{file_id}/download",
        content_url=f"/api/v1/attachments/{file_id}/content"
        if mime_type in INLINE_ATTACHMENT_MIMES
        else None,
    )


def _dedupe_mount_name(desired: str, used: set[str]) -> str:
    candidate = PurePosixPath(desired.replace("\\", "/")).name
    candidate = re.sub(r"\s+", " ", _UNSAFE_CHARS.sub("_", candidate)).strip(". ")
    if "." not in candidate:
        candidate = "attachment.dat"
    stem, ext = candidate.rsplit(".", 1)
    stem = stem.strip(". ")[:90] or "attachment"
    ext = ext.lower()
    final = f"{stem}.{ext}"
    counter = 1
    while final.lower() in used:
        final = f"{stem}_{counter}.{ext}"
        counter += 1
    used.add(final.lower())
    return final


class AttachmentStorage:
    def __init__(self, artifact_root: str) -> None:
        self.root = (Path(artifact_root).resolve() / "chat_attachments").resolve()

    def directory(self, attachment_id: str) -> Path:
        if str(UUID(attachment_id)) != attachment_id:
            raise ValueError("Invalid attachment ID")
        target = self.root / attachment_id
        if target.resolve() != target or self.root not in target.parents:
            raise ValueError("Attachment storage boundary violated")
        return target

    async def write(
        self,
        attachment_id: str,
        extension: str,
        data: bytes,
        visuals: tuple[ExtractedVisualItem, ...] = (),
    ) -> None:
        directory = self.directory(attachment_id)

        def save() -> None:
            directory.mkdir(parents=True, exist_ok=False)
            with (directory / f"content.{extension}").open("xb") as output:
                output.write(data)
            if visuals:
                visuals_dir = directory / "visuals"
                visuals_dir.mkdir(parents=True, exist_ok=False)
                manifest: list[VisualManifestItem] = []
                for item in visuals:
                    fname = f"img_{item.index:03d}.{item.extension}"
                    with (visuals_dir / fname).open("xb") as v_out:
                        v_out.write(item.data)
                    manifest.append(
                        {
                            "index": item.index,
                            "anchor": item.anchor,
                            "kind": item.kind,
                            "filename": fname,
                            "mime_type": item.mime_type,
                            "width": item.width,
                            "height": item.height,
                            "page": item.page,
                        }
                    )
                (visuals_dir / "manifest.json").write_text(
                    json.dumps(manifest, ensure_ascii=False), encoding="utf-8"
                )

        await asyncio.to_thread(save)

    def file(self, attachment_id: str, extension: str) -> Path:
        directory = self.directory(attachment_id)
        if not re.fullmatch(r"[a-z0-9]{1,8}", extension):
            raise ControlError(404, "attachment_not_found", "附件不存在或已清理。")
        target = directory / f"content.{extension}"
        if (
            target.parent != directory
            or target.resolve() != target
            or not target.is_file()
            or target.is_symlink()
        ):
            raise ControlError(404, "attachment_not_found", "附件不存在或已清理。")
        return target

    def read_visual_manifest(self, attachment_id: str) -> list[VisualManifestItem]:
        directory = self.directory(attachment_id)
        manifest_path = directory / "visuals" / "manifest.json"
        if not manifest_path.is_file() or manifest_path.is_symlink():
            return []
        try:
            raw = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return []
        if not isinstance(raw, list):
            return []
        return [item for item in cast(list[Any], raw) if isinstance(item, dict)]

    def read_visual_bytes(self, attachment_id: str, filename: str) -> bytes:
        directory = self.directory(attachment_id)
        if not re.fullmatch(r"img_\d{3}\.(jpg|jpeg|png|webp)", filename):
            raise ValueError("Invalid visual filename")
        visuals_dir = (directory / "visuals").resolve()
        target = (visuals_dir / filename).resolve()
        if target.parent != visuals_dir or not target.is_file() or target.is_symlink():
            raise FileNotFoundError(filename)
        return target.read_bytes()

    async def remove(self, attachment_id: str) -> None:
        directory = self.directory(attachment_id)
        if directory.exists():
            await asyncio.to_thread(shutil.rmtree, directory)


_MISSING_IMAGE_REFUSAL_RE = re.compile(
    r"(未检测到.{0,8}(图像|图片|扫描)|未附带.{0,8}(图像|图片|文档)|没有附带.{0,8}(图像|图片)|"
    r"未收到.{0,8}(图像|图片)|没有提供.{0,8}(图像|图片)|无法看到.{0,8}(图像|图片)|"
    r"请上传.{0,12}(图像|图片|扫描)|no image (was )?(provided|attached|detected))",
    re.IGNORECASE,
)


def _looks_like_missing_image_refusal(text: str) -> bool:
    """Detect intermittent VLM false-negative replies claiming no image was attached."""
    stripped = text.strip()
    if not stripped:
        return True
    return bool(_MISSING_IMAGE_REFUSAL_RE.search(stripped[:260]))


async def default_transcribe_visuals(
    model_settings: ModelSettings,
    manifest: list[VisualManifestItem],
    storage: AttachmentStorage,
    attachment_id: str,
) -> dict[int, str | None]:
    """Concurrently transcribe extracted embedded images and scanned PDF pages via Vision model."""
    if not manifest:
        return {}
    per_item_timeout = min(
        VISION_TRANSCRIBE_TIMEOUT_MAX,
        max(VISION_TRANSCRIBE_TIMEOUT_MIN, float(model_settings.timeout_seconds)),
    )
    vision_settings = model_settings.model_copy(
        update={
            "thinking": False,
            "temperature": 0.0,
            "timeout_seconds": per_item_timeout,
        }
    )
    semaphore = asyncio.Semaphore(VISION_TRANSCRIBE_CONCURRENCY)
    results: dict[int, str | None] = {}

    with (
        tracing_context(enabled=False),
        httpx.Client(follow_redirects=False, trust_env=False) as sync_client,
    ):
        async with httpx.AsyncClient(follow_redirects=False, trust_env=False) as async_client:
            chat_model = create_chat_model(
                vision_settings,
                max_output_tokens=1600,
                http_client=sync_client,
                http_async_client=async_client,
            )

            async def transcribe_one(item: VisualManifestItem) -> None:
                index = int(item["index"])
                kind = str(item.get("kind") or "embedded_image")
                page = item.get("page")
                fname = str(item.get("filename") or "")
                mime = str(item.get("mime_type") or "image/jpeg")
                async with semaphore:
                    try:
                        img_bytes = await asyncio.to_thread(
                            storage.read_visual_bytes, attachment_id, fname
                        )
                        b64 = base64.b64encode(img_bytes).decode()
                        data_url = f"data:{mime};base64,{b64}"
                        if kind == "scanned_page":
                            page_hint = f"第 {page} 页" if page is not None else "本页"
                            prompt_text = (
                                f"{SCANNED_PAGE_SYSTEM_PROMPT}\n\n"
                                f"请完整转写上方附带图片（扫描文档{page_hint}）中的全部文字、表格与图示内容。"
                            )
                        else:
                            page_hint = f"（位于第 {page} 页）" if page is not None else ""
                            prompt_text = (
                                f"{EMBEDDED_IMAGE_SYSTEM_PROMPT}\n\n"
                                f"请准确解析上方附带图片（文档内嵌图片 #{index}{page_hint}）的核心信息与全部可见文字/数值。"
                            )
                        message = HumanMessage(
                            content=[
                                {"type": "image_url", "image_url": {"url": data_url}},
                                {"type": "text", "text": prompt_text},
                            ]
                        )
                        final_text: str | None = None
                        for attempt in range(2):
                            async with asyncio.timeout(per_item_timeout):
                                response = await chat_model.ainvoke([message])
                            if isinstance(response, AIMessage):
                                candidate = response.text.strip()
                                if candidate and not _looks_like_missing_image_refusal(candidate):
                                    final_text = candidate[:VISION_MAX_CHARS_PER_ITEM].strip()
                                    break
                            if attempt == 0:
                                logger.info(
                                    "Retrying visual transcription for attachment %s image #%d after empty/refusal output",
                                    attachment_id,
                                    index,
                                )
                                await asyncio.sleep(0.8)
                        results[index] = final_text
                    except Exception:
                        logger.warning(
                            "Visual transcription failed for attachment %s image #%d",
                            attachment_id,
                            index,
                            exc_info=True,
                        )
                        results[index] = None

            await asyncio.gather(*(transcribe_one(item) for item in manifest))

    return results


def substitute_visual_anchors(
    base_text: str,
    manifest: list[VisualManifestItem],
    descriptions: dict[int, str | None],
    *,
    missing_vision_note: str | None = None,
) -> str:
    """Replace [图片 #N] anchors in-place while preserving exact paragraph/page ordering."""
    result = base_text
    for item in manifest:
        index = int(item["index"])
        anchor = str(item.get("anchor") or f"[图片 #{index}]")
        kind = str(item.get("kind") or "embedded_image")
        page = item.get("page")
        if missing_vision_note is not None:
            replacement = f"【图片 #{index}：{missing_vision_note}】"
        else:
            desc = (descriptions.get(index) or "").strip()
            if desc:
                if kind == "scanned_page":
                    page_tag = f"第 {page} 页扫描转写" if page is not None else f"扫描页 #{index}"
                    replacement = f"[视觉解析 · {page_tag}]\n{desc}"
                else:
                    page_tag = f"（第 {page} 页）" if page is not None else ""
                    quoted = "\n".join(f"> {line}" for line in desc.splitlines())
                    replacement = f"> **[图片 #{index}{page_tag} 视觉解析]**\n{quoted}"
            else:
                replacement = f"【图片 #{index}：视觉解析失败，原图仍保留于附件原件中】"

        if anchor in result:
            result = result.replace(anchor, replacement, 1)
        else:
            result = f"{result}\n\n{replacement}".strip()
    return result


class AttachmentService:
    def __init__(
        self,
        store: ChatStore,
        settings: Settings,
        *,
        artifact_storage_dir: str | None = None,
        visual_transcriber: VisualTranscriber | None = None,
    ) -> None:
        self.store = store
        self.settings = settings
        root = artifact_storage_dir or settings.artifact_storage_dir
        self.storage = AttachmentStorage(root)
        self.visual_transcriber: VisualTranscriber = (
            visual_transcriber or default_transcribe_visuals
        )
        self._transcribe_locks: dict[str, asyncio.Lock] = {}

    def _lock_for(self, attachment_id: str) -> asyncio.Lock:
        lock = self._transcribe_locks.get(attachment_id)
        if lock is None:
            lock = asyncio.Lock()
            self._transcribe_locks[attachment_id] = lock
        return lock

    async def resolve_vision_model(
        self,
        conn: AsyncConnection[dict[str, Any]],
        current_model: ModelSettings | None,
    ) -> ModelSettings | None:
        """Strictly 2-layer lookup: (1) backend system default vision model -> (2) current run model if vision=True."""
        default_vision = await resolve_system_default_model_settings(conn, self.settings, "vision")
        if default_vision is not None and default_vision.vision:
            return default_vision
        if current_model is not None and current_model.vision:
            return current_model
        return None

    async def upload(
        self,
        principal: Principal,
        raw_filename: str,
        data: bytes,
        *,
        session_id: str | None = None,
    ) -> ChatAttachmentView:
        if session_id is not None:
            await ensure_session_access(self.store, principal, session_id)
        parsed = await asyncio.to_thread(parse_attachment, raw_filename, data)
        attachment_id = str(uuid4())
        digest = hashlib.sha256(data).hexdigest()
        embedded_count = len(parsed.embedded_images)
        vision_status: VisualStatus = "pending" if embedded_count > 0 else "none"

        committed = False
        try:
            await self.storage.write(
                attachment_id,
                parsed.extension,
                data,
                visuals=parsed.embedded_images,
            )
            async with self.store.pool.connection() as conn, conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(694230121)")
                used = await fetch_one(
                    conn,
                    "SELECT COALESCE(sum(bytes), 0) AS bytes FROM chat_attachments "
                    "WHERE tenant_id=%s AND user_id=%s AND (expires_at IS NULL OR expires_at>now())",
                    (principal.identity.tenant_id, principal.identity.user_id),
                )
                assert used is not None
                if int(used["bytes"]) + len(data) > MAX_ATTACHMENT_STORAGE_BYTES:
                    raise ControlError(
                        507,
                        "attachment_storage_quota",
                        "个人会话附件存储已达上限，请删除旧会话后重试。",
                    )
                cur = await conn.execute(
                    """
                    INSERT INTO chat_attachments(
                        id, tenant_id, user_id, session_id, filename, extension,
                        mime_type, bytes, sha256, kind, extracted_text, extracted_chars,
                        truncated, page_count, width, height,
                        embedded_image_count, scanned_page_count, is_scanned_pdf, vision_status,
                        expires_at
                    )
                    VALUES(
                        %s, %s, %s, %s, %s, %s,
                        %s, %s, %s, %s, %s, %s,
                        %s, %s, %s, %s,
                        %s, %s, %s, %s,
                        now() + (%s * interval '1 hour')
                    )
                    RETURNING *
                    """,
                    (
                        attachment_id,
                        principal.identity.tenant_id,
                        principal.identity.user_id,
                        session_id,
                        parsed.filename,
                        parsed.extension,
                        parsed.mime_type,
                        len(data),
                        digest,
                        parsed.kind,
                        parsed.extracted_text,
                        parsed.extracted_chars,
                        parsed.truncated,
                        parsed.page_count,
                        parsed.width,
                        parsed.height,
                        embedded_count,
                        parsed.scanned_page_count,
                        parsed.is_scanned_pdf,
                        vision_status,
                        DRAFT_TTL_HOURS,
                    ),
                )
                row = await cur.fetchone()
                assert row is not None
            committed = True
            return attachment_view(row)
        finally:
            if not committed:
                await self.storage.remove(attachment_id)

    async def delete_draft(self, attachment_id: str, principal: Principal) -> None:
        async with self.store.pool.connection() as conn, conn.transaction():
            row = await fetch_one(
                conn,
                "SELECT id, message_id FROM chat_attachments "
                "WHERE id=%s AND tenant_id=%s AND user_id=%s FOR UPDATE",
                (attachment_id, principal.identity.tenant_id, principal.identity.user_id),
            )
            if row is None:
                raise ControlError(404, "attachment_not_found", "附件不存在或已删除。")
            if row["message_id"] is not None:
                raise ControlError(409, "attachment_already_sent", "已发送的消息附件不可单独删除。")
            await conn.execute("DELETE FROM chat_attachments WHERE id=%s", (attachment_id,))
        await self.storage.remove(attachment_id)

    async def authorize_file(self, attachment_id: str, principal: Principal) -> dict[str, Any]:
        async with self.store.pool.connection() as conn:
            row = await fetch_one(
                conn,
                "SELECT * FROM chat_attachments "
                "WHERE id=%s AND tenant_id=%s AND user_id=%s "
                "AND (expires_at IS NULL OR expires_at>now())",
                (attachment_id, principal.identity.tenant_id, principal.identity.user_id),
            )
        if row is None:
            raise ControlError(404, "attachment_not_found", "附件不存在、已过期或无权访问。")
        if row["session_id"] is not None:
            await ensure_session_access(self.store, principal, str(row["session_id"]))
        return row

    async def validate_for_run(
        self,
        conn: AsyncConnection[dict[str, Any]],
        identity: Identity,
        session_id: str,
        attachment_ids: list[str],
        *,
        vision_enabled: bool,
        retry_user_message_id: str | None = None,
    ) -> list[str]:
        deduped = list(dict.fromkeys(item.strip() for item in attachment_ids if item.strip()))
        if not deduped:
            return []
        if len(deduped) > MAX_ATTACHMENTS_PER_MESSAGE:
            raise ControlError(
                422,
                "attachment_limit_exceeded",
                f"单条消息最多附加 {MAX_ATTACHMENTS_PER_MESSAGE} 个文件。",
            )
        rows = await fetch_all(
            conn,
            "SELECT id, session_id, message_id, kind, expires_at, is_scanned_pdf, vision_status "
            "FROM chat_attachments "
            "WHERE id=ANY(%s) AND tenant_id=%s AND user_id=%s "
            "AND (expires_at IS NULL OR expires_at>now()) FOR UPDATE",
            (deduped, identity.tenant_id, identity.user_id),
        )
        by_id = {str(row["id"]): row for row in rows}
        image_count = 0
        has_pending_scanned_pdf = False
        for item_id in deduped:
            row = by_id.get(item_id)
            if row is None:
                raise ControlError(
                    404, "attachment_not_found", "部分附件不存在、已过期或无权访问，请重新上传。"
                )
            bound_msg = row["message_id"]
            if bound_msg is not None and bound_msg != retry_user_message_id:
                raise ControlError(
                    409, "attachment_already_bound", "附件已绑定至其他消息，请重新上传。"
                )
            bound_session = row["session_id"]
            if bound_session is not None and str(bound_session) != session_id:
                raise ControlError(
                    409, "attachment_session_mismatch", "附件属于其他会话，请重新上传。"
                )
            if row["kind"] == "image":
                image_count += 1
            if (
                bool(row.get("is_scanned_pdf"))
                and str(row.get("vision_status") or "none") == "pending"
            ):
                has_pending_scanned_pdf = True

        if image_count > MAX_IMAGES_PER_MESSAGE:
            raise ControlError(
                422,
                "attachment_limit_exceeded",
                f"单条消息最多附加 {MAX_IMAGES_PER_MESSAGE} 张图片。",
            )
        if image_count > 0 and not vision_enabled:
            raise ControlError(
                422,
                "model_vision_required",
                "当前推理模型不支持图片输入，请在输入框右下角切换视觉模型后再发送图片。",
            )
        if has_pending_scanned_pdf and not vision_enabled:
            default_vision = await resolve_system_default_model_settings(
                conn, self.settings, "vision"
            )
            if default_vision is None or not default_vision.vision:
                raise ControlError(
                    422,
                    "model_vision_required",
                    "该 PDF 为纯扫描件，当前未配置「默认视觉解析模型」且当前对话模型不支持视觉，请在管理后台配置默认视觉模型或切换视觉模型后再发送。",
                )
        return deduped

    async def bind_to_message(
        self,
        conn: AsyncConnection[dict[str, Any]],
        session_id: str,
        message_id: str,
        run_id: str,
        attachment_ids: list[str],
    ) -> None:
        if not attachment_ids:
            return
        await conn.execute(
            "UPDATE chat_attachments "
            "SET session_id=%s, message_id=%s, run_id=%s, expires_at=NULL "
            "WHERE id=ANY(%s) AND message_id IS NULL",
            (session_id, message_id, run_id, attachment_ids),
        )

    async def for_session_messages(
        self, session_id: str, identity: Identity
    ) -> dict[str, list[dict[str, Any]]]:
        async with self.store.pool.connection() as conn:
            rows = await fetch_all(
                conn,
                "SELECT id, message_id, filename, extension, mime_type, bytes, kind, "
                "extracted_chars, truncated, page_count, width, height, "
                "embedded_image_count, scanned_page_count, is_scanned_pdf, vision_status "
                "FROM chat_attachments "
                "WHERE session_id=%s AND tenant_id=%s AND user_id=%s AND message_id IS NOT NULL "
                "ORDER BY created_at ASC, id ASC",
                (session_id, identity.tenant_id, identity.user_id),
            )
        grouped: dict[str, list[dict[str, Any]]] = {}
        for row in rows:
            mid = str(row["message_id"])
            grouped.setdefault(mid, []).append(attachment_view(row).model_dump(mode="json"))
        return grouped

    async def _ensure_visual_transcription(
        self,
        row: dict[str, Any],
        *,
        current_model: ModelSettings | None,
        on_progress: ProgressCallback | None = None,
    ) -> tuple[str, bool]:
        """Ensure pending embedded images / scanned PDF pages are transcribed into extracted_text."""
        att_id = str(row["id"])
        status = str(row.get("vision_status") or "none")
        embedded_count = int(row.get("embedded_image_count") or 0)
        if status != "pending" or embedded_count <= 0:
            return str(row.get("extracted_text") or ""), bool(row.get("truncated", False))

        async with self._lock_for(att_id):
            async with self.store.pool.connection() as conn:
                latest = await fetch_one(
                    conn,
                    "SELECT extracted_text, truncated, vision_status, is_scanned_pdf, "
                    "embedded_image_count, scanned_page_count, filename "
                    "FROM chat_attachments WHERE id=%s",
                    (att_id,),
                )
                if latest is None:
                    return str(row.get("extracted_text") or ""), bool(row.get("truncated", False))
                if str(latest.get("vision_status") or "none") != "pending":
                    return str(latest.get("extracted_text") or ""), bool(
                        latest.get("truncated", False)
                    )
                vision_model = await self.resolve_vision_model(conn, current_model)

            manifest = await asyncio.to_thread(self.storage.read_visual_manifest, att_id)
            raw_text = str(latest.get("extracted_text") or "")
            if not manifest:
                clipped, was_clipped = clip_extracted_text(raw_text)
                async with self.store.pool.connection() as conn, conn.transaction():
                    await conn.execute(
                        "UPDATE chat_attachments "
                        "SET extracted_text=%s, extracted_chars=%s, truncated=%s, vision_status='skipped' "
                        "WHERE id=%s",
                        (clipped, len(clipped), was_clipped, att_id),
                    )
                return clipped, was_clipped

            if vision_model is None:
                if bool(latest.get("is_scanned_pdf")):
                    raise ControlError(
                        422,
                        "model_vision_required",
                        "该 PDF 为纯扫描件，当前未配置「默认视觉解析模型」且当前对话模型不支持视觉，请在管理后台配置默认视觉模型或切换视觉模型后再发送。",
                    )
                annotated = substitute_visual_anchors(
                    raw_text,
                    manifest,
                    {},
                    missing_vision_note="未解析（未配置后台默认视觉解析模型且当前对话模型不支持视觉）",
                )
                clipped, was_clipped = clip_extracted_text(annotated)
                return clipped, was_clipped

            if on_progress is not None:
                scanned_count = int(latest.get("scanned_page_count") or 0)
                if bool(latest.get("is_scanned_pdf")):
                    label = f"{scanned_count or len(manifest)} 页扫描件"
                else:
                    label = f"{len(manifest)} 张文档内嵌图片"
                await on_progress(
                    f"正在使用视觉模型「{vision_model.name}」并发解析《{latest['filename']}》中的 {label}…"
                )

            descriptions = await self.visual_transcriber(
                vision_model, manifest, self.storage, att_id
            )
            succeeded = sum(
                1 for item in manifest if (descriptions.get(int(item["index"])) or "").strip()
            )
            next_status: VisualStatus = (
                "completed"
                if succeeded == len(manifest)
                else ("partial" if succeeded > 0 else "skipped")
            )
            merged = substitute_visual_anchors(raw_text, manifest, descriptions)
            clipped, was_clipped = clip_extracted_text(merged)

            async with self.store.pool.connection() as conn, conn.transaction():
                await conn.execute(
                    "UPDATE chat_attachments "
                    "SET extracted_text=%s, extracted_chars=%s, truncated=%s, "
                    "vision_status=%s, vision_model_name=%s "
                    "WHERE id=%s",
                    (clipped, len(clipped), was_clipped, next_status, vision_model.name, att_id),
                )
            return clipped, was_clipped

    async def build_turn_payload(
        self,
        session_id: str,
        identity: Identity,
        message: str,
        attachment_ids: list[str],
        *,
        vision_enabled: bool,
        has_sandbox: bool,
        current_model: ModelSettings | None = None,
        on_progress: ProgressCallback | None = None,
    ) -> tuple[str, list[tuple[str, str]]]:
        if not attachment_ids:
            return message, []
        async with self.store.pool.connection() as conn:
            rows = await fetch_all(
                conn,
                "SELECT id, filename, extension, mime_type, bytes, kind, extracted_text, "
                "extracted_chars, truncated, page_count, width, height, "
                "embedded_image_count, scanned_page_count, is_scanned_pdf, vision_status "
                "FROM chat_attachments "
                "WHERE id=ANY(%s) AND session_id=%s AND tenant_id=%s AND user_id=%s",
                (attachment_ids, session_id, identity.tenant_id, identity.user_id),
            )
        by_id = {str(row["id"]): row for row in rows}
        ordered = [by_id[item_id] for item_id in attachment_ids if item_id in by_id]
        if not ordered:
            return message, []

        images: list[tuple[str, str]] = []
        non_image_rows = [row for row in ordered if row["kind"] != "image"]
        image_rows = [row for row in ordered if row["kind"] == "image"]

        if image_rows and not vision_enabled:
            raise ControlError(
                422,
                "model_vision_required",
                "当前推理模型不支持图片输入，请切换视觉模型后重试。",
            )

        for row in image_rows[:MAX_IMAGES_PER_MESSAGE]:
            path = self.storage.file(str(row["id"]), str(row["extension"]))
            raw_bytes = await asyncio.to_thread(path.read_bytes)
            encoded = base64.b64encode(raw_bytes).decode()
            data_url = f"data:{row['mime_type']};base64,{encoded}"
            images.append((str(row["filename"]), data_url))

        blocks: list[str] = []
        if image_rows:
            names = "、".join(
                f"{row['filename']}（ID: {row['id']}）"
                for row in image_rows[:MAX_IMAGES_PER_MESSAGE]
            )
            blocks.append(f"[本轮用户附带了图片：{names}，请直接观察附带图片内容并回答。]")

        if non_image_rows:
            per_file_budget = max(4_000, MAX_TURN_TEXT_BUDGET // len(non_image_rows))
            for row in non_image_rows:
                extracted_raw, _was_truncated = await self._ensure_visual_transcription(
                    row, current_model=current_model, on_progress=on_progress
                )
                meta_parts = [
                    f"文件ID: {row['id']}",
                    f"格式: {row['extension']}",
                    f"大小: {row['bytes']} 字节",
                ]
                if row.get("page_count") is not None:
                    meta_parts.append(f"页数: {row['page_count']}")
                embedded_count = int(row.get("embedded_image_count") or 0)
                if bool(row.get("is_scanned_pdf")):
                    meta_parts.append(f"扫描件已视觉直读 {embedded_count} 页")
                elif embedded_count > 0:
                    meta_parts.append(f"含 {embedded_count} 张内嵌图片已视觉解析回填")
                if has_sandbox and str(row["extension"]).lower() in SANDBOX_MOUNTABLE_EXTENSIONS:
                    meta_parts.append("可传 input_file_ids 挂载到 run_python /work/inputs/")
                header = f"--- 附件：{row['filename']}（{'，'.join(meta_parts)}） ---"
                extracted = extracted_raw.strip()
                if len(extracted) > per_file_budget:
                    extracted = (
                        extracted[:per_file_budget].rstrip()
                        + "\n…（本轮多附件上下文已截断，精确全量分析请调用 run_python 挂载该文件 ID）"
                    )
                if not extracted:
                    extracted = "（未提取到正文内容，可调用 run_python 挂载原文件进一步读取。）"
                blocks.append(f"{header}\n{extracted}")

        if not blocks:
            return message, images
        augmented = f"{message}\n\n" + "\n\n".join(blocks)
        return augmented, images

    async def context(
        self,
        session_id: str,
        identity: Identity,
        *,
        has_sandbox: bool,
        exclude_ids: set[str] | None = None,
    ) -> str:
        """Provide metadata (and bounded text recall) for session attachments in follow-up turns."""
        async with self.store.pool.connection() as conn:
            rows = await fetch_all(
                conn,
                "SELECT id, filename, extension, kind, bytes, extracted_text, truncated "
                "FROM chat_attachments "
                "WHERE session_id=%s AND tenant_id=%s AND user_id=%s AND message_id IS NOT NULL "
                "ORDER BY created_at DESC LIMIT 20",
                (session_id, identity.tenant_id, identity.user_id),
            )
        if not rows:
            return ""
        parts: list[str] = []
        if has_sandbox:
            mountable = [
                {
                    "id": str(row["id"]),
                    "filename": str(row["filename"]),
                    "extension": str(row["extension"]),
                    "kind": str(row["kind"]),
                    "bytes": int(row["bytes"]),
                }
                for row in rows
                if str(row["extension"]).lower() in SANDBOX_MOUNTABLE_EXTENSIONS
            ]
            if mountable:
                parts.append(
                    "本会话用户已上传的原始附件（传入 run_python 的 input_file_ids 可只读挂载到 /work/inputs/ 做精确计算或清洗，"
                    "切勿仅凭截断预览估算全表数值）：\n" + json.dumps(mountable, ensure_ascii=False)
                )

        excluded = exclude_ids or set()
        earlier_docs = [
            row
            for row in rows
            if str(row["id"]) not in excluded
            and row["kind"] != "image"
            and str(row.get("extracted_text") or "").strip()
        ][:4]
        if earlier_docs:
            per_doc = max(1_500, MAX_FOLLOWUP_TEXT_BUDGET // len(earlier_docs))
            excerpts: list[str] = []
            for row in earlier_docs:
                text = str(row["extracted_text"]).strip()
                snippet = text[:per_doc] + ("…" if len(text) > per_doc else "")
                excerpts.append(
                    f"【历史上传附件：{row['filename']}（ID: {row['id']}）】\n{snippet}"
                )
            parts.append("本会话先前上传的文档摘要（供追问参考）：\n" + "\n\n".join(excerpts))

        return ("\n" + "\n\n".join(parts)) if parts else ""

    async def resolve_for_sandbox(
        self, file_id: str, principal: Principal, session_id: str
    ) -> tuple[str, bytes] | None:
        async with self.store.pool.connection() as conn:
            row = await fetch_one(
                conn,
                "SELECT id, filename, extension FROM chat_attachments "
                "WHERE id=%s AND tenant_id=%s AND user_id=%s AND session_id=%s "
                "AND message_id IS NOT NULL",
                (file_id, principal.identity.tenant_id, principal.identity.user_id, session_id),
            )
        if row is None:
            return None
        ext = str(row["extension"]).lower()
        if ext not in SANDBOX_MOUNTABLE_EXTENSIONS:
            return None
        path = self.storage.file(str(row["id"]), ext)
        data = await asyncio.to_thread(path.read_bytes)
        return str(row["filename"]), data

    async def recent_run_inputs(
        self,
        session_id: str,
        run_id: str,
        identity: Identity,
        *,
        used_names: set[str],
        max_files: int = 4,
        max_total_bytes: int = 12_000_000,
    ) -> list[dict[str, str]]:
        """Auto-mount current-run user attachments into Office artifact generation sandboxes."""
        async with self.store.pool.connection() as conn:
            rows = await fetch_all(
                conn,
                "SELECT id, filename, extension, bytes FROM chat_attachments "
                "WHERE session_id=%s AND run_id=%s AND tenant_id=%s AND user_id=%s "
                "AND message_id IS NOT NULL ORDER BY created_at ASC LIMIT %s",
                (session_id, run_id, identity.tenant_id, identity.user_id, max_files),
            )
        mounted: list[dict[str, str]] = []
        total = 0
        for row in rows:
            ext = str(row["extension"]).lower()
            if ext not in SANDBOX_MOUNTABLE_EXTENSIONS:
                continue
            size = int(row["bytes"])
            if total + size > max_total_bytes:
                continue
            try:
                path = self.storage.file(str(row["id"]), ext)
                data = await asyncio.to_thread(path.read_bytes)
            except ControlError:
                continue
            safe_name = _dedupe_mount_name(str(row["filename"]), used_names)
            mounted.append({"name": safe_name, "data": base64.b64encode(data).decode()})
            total += len(data)
        return mounted

    async def cleanup(self) -> None:
        async with self.store.pool.connection() as conn:
            expired = await fetch_all(
                conn,
                "SELECT id FROM chat_attachments WHERE message_id IS NULL AND expires_at<=now()",
            )
            for row in expired:
                await self.storage.remove(str(row["id"]))
            await conn.execute(
                "DELETE FROM chat_attachments WHERE message_id IS NULL AND expires_at<=now()"
            )
            alive = {
                str(row["id"]) for row in await fetch_all(conn, "SELECT id FROM chat_attachments")
            }
        if self.storage.root.exists():
            for directory in self.storage.root.iterdir():
                if (
                    directory.is_dir()
                    and not directory.is_symlink()
                    and directory.name not in alive
                    and time.time() - directory.stat().st_mtime > 60
                ):
                    try:
                        await self.storage.remove(directory.name)
                    except ValueError:
                        continue
