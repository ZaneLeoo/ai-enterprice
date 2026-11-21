"""Temporary chat attachment storage, binding, multimodal assembly and cleanup."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import re
import shutil
import time
from pathlib import Path, PurePosixPath
from typing import Any, Literal, cast
from uuid import UUID, uuid4

from psycopg import AsyncConnection

from eap_api.attachment_parser import (
    INLINE_ATTACHMENT_MIMES,
    parse_attachment,
)
from eap_api.chat_contract import ChatAttachmentView
from eap_api.config import Settings
from eap_api.control_db import fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.identity import Principal
from eap_api.session_routes import ensure_session_access
from eap_api.store import ChatStore, Identity

MAX_ATTACHMENT_STORAGE_BYTES = 500_000_000
MAX_ATTACHMENTS_PER_MESSAGE = 6
MAX_IMAGES_PER_MESSAGE = 4
DRAFT_TTL_HOURS = 24
MAX_TURN_TEXT_BUDGET = 28_000
MAX_FOLLOWUP_TEXT_BUDGET = 8_000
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


def attachment_view(row: dict[str, Any]) -> ChatAttachmentView:
    file_id = str(row["id"])
    mime_type = str(row["mime_type"])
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

    async def write(self, attachment_id: str, extension: str, data: bytes) -> None:
        directory = self.directory(attachment_id)

        def save() -> None:
            directory.mkdir(parents=True, exist_ok=False)
            with (directory / f"content.{extension}").open("xb") as output:
                output.write(data)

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

    async def remove(self, attachment_id: str) -> None:
        directory = self.directory(attachment_id)
        if directory.exists():
            await asyncio.to_thread(shutil.rmtree, directory)


class AttachmentService:
    def __init__(
        self,
        store: ChatStore,
        settings: Settings,
        *,
        artifact_storage_dir: str | None = None,
    ) -> None:
        self.store = store
        self.settings = settings
        root = artifact_storage_dir or settings.artifact_storage_dir
        self.storage = AttachmentStorage(root)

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

        committed = False
        try:
            await self.storage.write(attachment_id, parsed.extension, data)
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
                        truncated, page_count, width, height, expires_at
                    )
                    VALUES(
                        %s, %s, %s, %s, %s, %s,
                        %s, %s, %s, %s, %s, %s,
                        %s, %s, %s, %s, now() + (%s * interval '1 hour')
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
            "SELECT id, session_id, message_id, kind, expires_at "
            "FROM chat_attachments "
            "WHERE id=ANY(%s) AND tenant_id=%s AND user_id=%s "
            "AND (expires_at IS NULL OR expires_at>now()) FOR UPDATE",
            (deduped, identity.tenant_id, identity.user_id),
        )
        by_id = {str(row["id"]): row for row in rows}
        image_count = 0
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
                "extracted_chars, truncated, page_count, width, height "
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

    async def build_turn_payload(
        self,
        session_id: str,
        identity: Identity,
        message: str,
        attachment_ids: list[str],
        *,
        vision_enabled: bool,
        has_sandbox: bool,
    ) -> tuple[str, list[tuple[str, str]]]:
        if not attachment_ids:
            return message, []
        async with self.store.pool.connection() as conn:
            rows = await fetch_all(
                conn,
                "SELECT id, filename, extension, mime_type, bytes, kind, extracted_text, "
                "extracted_chars, truncated, page_count, width, height "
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
            per_file_budget = max(2_000, MAX_TURN_TEXT_BUDGET // len(non_image_rows))
            for row in non_image_rows:
                meta_parts = [
                    f"文件ID: {row['id']}",
                    f"格式: {row['extension']}",
                    f"大小: {row['bytes']} 字节",
                ]
                if row.get("page_count") is not None:
                    meta_parts.append(f"页数: {row['page_count']}")
                if has_sandbox and str(row["extension"]).lower() in SANDBOX_MOUNTABLE_EXTENSIONS:
                    meta_parts.append("可传 input_file_ids 挂载到 run_python /work/inputs/")
                header = f"--- 附件：{row['filename']}（{'，'.join(meta_parts)}） ---"
                extracted = str(row.get("extracted_text") or "").strip()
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
            per_doc = max(1_200, MAX_FOLLOWUP_TEXT_BUDGET // len(earlier_docs))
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
