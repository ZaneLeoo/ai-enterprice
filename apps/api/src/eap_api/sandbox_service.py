"""Isolated Python analysis sandbox orchestration, output validation and file storage."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import re
import shutil
import stat
import time
import zipfile
from collections.abc import Awaitable, Callable
from pathlib import Path, PurePosixPath
from time import perf_counter
from typing import Any, cast
from uuid import UUID, uuid4
from xml.etree import ElementTree

from pypdf import PdfReader

from eap_api.agent_catalog import authorize_snapshot_resource
from eap_api.artifact_provider import DockerProvider, PythonExecutionProvider
from eap_api.artifact_storage import MAX_STORAGE_BYTES
from eap_api.config import Settings
from eap_api.control_db import fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_tools import VersionRef, active_tool
from eap_api.identity import Principal, resolve_principal
from eap_api.sandbox_contract import (
    SANDBOX_INLINE_MIMES,
    SANDBOX_MIME_TYPES,
    SANDBOX_TOOL_ID,
    PythonSandboxInput,
    SandboxExecutionReceipt,
    SandboxFileKind,
    SandboxOutputFile,
    sandbox_result_slot,
)
from eap_api.session_routes import ensure_session_access
from eap_api.store import ChatStore, Identity

MAX_SANDBOX_FILE_BYTES = 10_000_000
MAX_SANDBOX_INPUT_BYTES = 15_000_000
MAX_SANDBOX_TOTAL_INPUT_BYTES = 35_000_000
MAX_STDOUT_RETURN_CHARS = 12_000
MAX_STDERR_RETURN_CHARS = 4_000
_UNSAFE_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')

ExtraInputResolver = Callable[[str, Principal, str], Awaitable[tuple[str, bytes] | None]]


def sanitize_output_filename(raw_name: str) -> tuple[str, str]:
    name = PurePosixPath(raw_name.replace("\\", "/")).name
    name = re.sub(r"\s+", " ", _UNSAFE_CHARS.sub("_", name)).strip(". ")
    if not name or "." not in name:
        raise ValueError("Invalid output filename")
    stem, ext = name.rsplit(".", 1)
    extension = ext.lower()
    if extension not in SANDBOX_MIME_TYPES:
        raise ValueError(f"Unsupported output extension: {extension}")
    clean_stem = stem.strip(". ")[:100] or "output"
    return f"{clean_stem}.{extension}", extension


def _validate_pdf_safe(data: bytes) -> None:
    if not data.startswith(b"%PDF-"):
        raise ValueError("Invalid PDF header")
    reader = PdfReader(io.BytesIO(data))
    if reader.is_encrypted or not 1 <= len(reader.pages) <= 200:
        raise ValueError("PDF must be unencrypted and contain 1 to 200 pages")
    root = cast(Any, reader.trailer["/Root"])
    names = root.get("/Names", {})
    if hasattr(names, "get_object"):
        names = names.get_object()
    opening = root.get("/OpenAction")
    if hasattr(opening, "get_object"):
        opening = opening.get_object()
    if (
        opening is not None
        and not isinstance(opening, list)
        and (
            not isinstance(opening, dict)
            or cast(dict[str, Any], opening).get("/S") != "/GoTo"
            or "/Next" in opening
        )
    ):
        raise ValueError("Active PDF open action is not allowed")
    if any(key in root for key in ("/AA", "/AcroForm")) or any(
        key in names for key in ("/JavaScript", "/EmbeddedFiles")
    ):
        raise ValueError("Active PDF content is not allowed")
    for page in reader.pages:
        if "/AA" in page:
            raise ValueError("Active PDF page action is not allowed")
        for ref in page.get("/Annots", []):
            annot = ref.get_object()
            action = annot.get("/A")
            if action:
                action = action.get_object()
                if (
                    action.get("/S") not in {"/GoTo", "/URI"}
                    or "/Next" in action
                    or (
                        action.get("/S") == "/URI"
                        and not str(action.get("/URI", "")).startswith(("https://", "http://"))
                    )
                ):
                    raise ValueError("Unsafe PDF annotation action")
            if "/AA" in annot or annot.get("/Subtype") in {
                "/FileAttachment",
                "/RichMedia",
                "/Screen",
                "/Widget",
            }:
                raise ValueError("Unsafe PDF annotation subtype")


def _validate_ooxml_safe(data: bytes, extension: str) -> None:
    expected = {
        "docx": "word/document.xml",
        "xlsx": "xl/workbook.xml",
        "pptx": "ppt/presentation.xml",
    }
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        names = [item.filename for item in entries]
        if (
            not 1 <= len(entries) <= 3000
            or len(set(names)) != len(names)
            or sum(item.file_size for item in entries) > 60_000_000
            or "[Content_Types].xml" not in names
            or expected[extension] not in names
        ):
            raise ValueError("Invalid Office package")
        for item in entries:
            path = PurePosixPath(item.filename)
            lower = item.filename.lower()
            if (
                path.is_absolute()
                or ".." in path.parts
                or "\\" in lower
                or stat.S_ISLNK(item.external_attr >> 16)
                or item.flag_bits & 1
                or any(
                    part in lower
                    for part in ("vbaproject", "activex", "externallinks", "oleobject")
                )
                or lower.endswith((".exe", ".dll", ".js", ".vbs", ".html"))
                or (lower.endswith(".bin") and "/printersettings/" not in lower)
                or item.file_size > 15_000_000
            ):
                raise ValueError("Unsafe Office package member")
            if lower.endswith((".xml", ".rels")):
                xml = archive.read(item)
                if lower == "[content_types].xml" and b"macroenabled" in xml.lower():
                    raise ValueError("Macro-enabled Office packages are not allowed")
                if b"<!DOCTYPE" in xml.upper() or b"<!ENTITY" in xml.upper():
                    raise ValueError("Unsupported XML declaration")
                tree = ElementTree.fromstring(xml)
                if lower.endswith(".rels"):
                    for rel in tree:
                        if rel.get("TargetMode", "").lower() == "external" and not (
                            rel.get("Type", "").endswith("/hyperlink")
                            and rel.get("Target", "").startswith(("https://", "http://"))
                        ):
                            raise ValueError("External Office dependency is not allowed")
                if extension == "xlsx" and lower.startswith("xl/worksheets/"):
                    ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
                    for cell in tree.iter(ns + "c"):
                        if cell.find(ns + "f") is not None:
                            formula = cell.findtext(ns + "f", "")
                            if re.search(
                                r"(?:\[[^\]]+\][^!]*!|\||\b(?:WEBSERVICE|RTD|CALL|EXEC|REGISTER|DDE|HYPERLINK)\s*\()",
                                formula,
                                re.IGNORECASE,
                            ):
                                raise ValueError("External or executable formulas are not allowed")


def validate_sandbox_output(raw_name: str, data: bytes) -> tuple[str, str, str, SandboxFileKind]:
    filename, extension = sanitize_output_filename(raw_name)
    if not 0 < len(data) <= MAX_SANDBOX_FILE_BYTES:
        raise ValueError("Sandbox output file is empty or exceeds size limit")
    mime_type, kind = SANDBOX_MIME_TYPES[extension]
    if extension == "png" and not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("Invalid PNG image output")
    if extension in {"jpg", "jpeg"} and not data.startswith(b"\xff\xd8\xff"):
        raise ValueError("Invalid JPEG image output")
    if extension == "webp" and (len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WEBP"):
        raise ValueError("Invalid WebP image output")
    if extension == "pdf":
        _validate_pdf_safe(data)
    if extension in {"xlsx", "docx", "pptx"}:
        _validate_ooxml_safe(data, extension)
    if extension in {"csv", "json", "txt", "md"}:
        if b"\x00" in data:
            raise ValueError("Text output contains binary null bytes")
        data.decode("utf-8")
    return filename, extension, mime_type, kind


def sandbox_file_view(row: dict[str, Any]) -> SandboxOutputFile:
    file_id = str(row["id"])
    mime_type = str(row["mime_type"])
    return SandboxOutputFile(
        id=file_id,
        filename=str(row["filename"]),
        extension=str(row["extension"]),
        mime_type=mime_type,
        bytes=int(row["bytes"]),
        kind=cast(SandboxFileKind, row["kind"]),
        download_url=f"/api/v1/sandbox/files/{file_id}/download",
        content_url=f"/api/v1/sandbox/files/{file_id}/content"
        if mime_type in SANDBOX_INLINE_MIMES
        else None,
    )


class SandboxFileStorage:
    def __init__(self, artifact_root: str) -> None:
        self.root = (Path(artifact_root).resolve() / "sandbox_files").resolve()

    def directory(self, file_id: str) -> Path:
        if str(UUID(file_id)) != file_id:
            raise ValueError("Invalid sandbox file ID")
        target = self.root / file_id
        if target.resolve() != target or self.root not in target.parents:
            raise ValueError("Sandbox storage boundary violated")
        return target

    async def write(self, file_id: str, extension: str, data: bytes) -> None:
        directory = self.directory(file_id)

        def save() -> None:
            directory.mkdir(parents=True, exist_ok=False)
            with (directory / f"content.{extension}").open("xb") as output:
                output.write(data)

        await asyncio.to_thread(save)

    def file(self, file_id: str, extension: str) -> Path:
        directory = self.directory(file_id)
        if not re.fullmatch(r"[a-z0-9]{1,8}", extension):
            raise ControlError(404, "sandbox_file_not_found", "沙箱文件不存在或已清理。")
        target = directory / f"content.{extension}"
        if (
            target.parent != directory
            or target.resolve() != target
            or not target.is_file()
            or target.is_symlink()
        ):
            raise ControlError(404, "sandbox_file_not_found", "沙箱文件不存在或已清理。")
        return target

    async def remove(self, file_id: str) -> None:
        directory = self.directory(file_id)
        if directory.exists():
            await asyncio.to_thread(shutil.rmtree, directory)


def _dedupe_input_name(desired: str, used: set[str]) -> str:
    candidate = PurePosixPath(desired.replace("\\", "/")).name
    candidate = re.sub(r"\s+", " ", _UNSAFE_CHARS.sub("_", candidate)).strip(". ")
    if "." not in candidate:
        candidate = "input.dat"
    stem, ext = candidate.rsplit(".", 1)
    stem = stem.strip(". ")[:90] or "input"
    ext = ext.lower()
    final = f"{stem}.{ext}"
    counter = 1
    while final.lower() in used:
        final = f"{stem}_{counter}.{ext}"
        counter += 1
    used.add(final.lower())
    return final


class SandboxService:
    def __init__(
        self,
        store: ChatStore,
        settings: Settings,
        *,
        artifact_storage_dir: str | None = None,
        provider: PythonExecutionProvider | None = None,
        extra_input_resolver: ExtraInputResolver | None = None,
    ) -> None:
        self.store = store
        self.settings = settings
        root = artifact_storage_dir or settings.artifact_storage_dir
        self.storage = SandboxFileStorage(root)
        self.artifact_root = Path(root).resolve()
        self.provider: PythonExecutionProvider = provider or DockerProvider(settings)
        self.extra_input_resolver = extra_input_resolver

    async def _resolve_input_file(
        self,
        file_id: str,
        principal: Principal,
        session_id: str,
    ) -> tuple[str, bytes]:
        # 1. Check sandbox_files in this session
        async with self.store.pool.connection() as conn:
            sb = await fetch_one(
                conn,
                "SELECT id,filename,extension FROM sandbox_files "
                "WHERE id=%s AND tenant_id=%s AND user_id=%s AND session_id=%s AND expires_at>now()",
                (file_id, principal.identity.tenant_id, principal.identity.user_id, session_id),
            )
        if sb is not None:
            path = self.storage.file(str(sb["id"]), str(sb["extension"]))
            data = await asyncio.to_thread(path.read_bytes)
            return str(sb["filename"]), data

        # 2. Check Office artifacts in this session
        async with self.store.pool.connection() as conn:
            art = await fetch_one(
                conn,
                "SELECT a.id,a.filename,a.format,j.tool_id,r.snapshot FROM artifacts a "
                "JOIN artifact_jobs j ON j.id=a.job_id JOIN chat_runs r ON r.id=j.run_id "
                "WHERE a.id=%s AND a.tenant_id=%s AND a.user_id=%s AND a.session_id=%s AND a.expires_at>now()",
                (file_id, principal.identity.tenant_id, principal.identity.user_id, session_id),
            )
            if art is not None:
                await authorize_snapshot_resource(
                    conn, art["snapshot"], principal, "tool", art["tool_id"]
                )
        if art is not None:
            from eap_api.artifact_storage import ArtifactStorage

            art_path = ArtifactStorage(str(self.artifact_root)).file(
                str(art["id"]), "result." + str(art["format"])
            )
            data = await asyncio.to_thread(art_path.read_bytes)
            return str(art["filename"]), data

        # 3. Extension hook for future V2-01 chat attachments
        if self.extra_input_resolver is not None:
            resolved = await self.extra_input_resolver(file_id, principal, session_id)
            if resolved is not None:
                return resolved

        raise ControlError(
            404, "sandbox_input_not_found", f"输入文件 {file_id} 不存在、已过期或无权访问。"
        )

    async def execute_python(
        self, run_id: str, payload: PythonSandboxInput, call_id: str
    ) -> dict[str, Any]:
        if not self.settings.artifact_enabled:
            raise ControlError(503, "sandbox_unavailable", "Python 数据分析沙箱尚未启用。")
        async with self.store.pool.connection() as conn:
            run = await fetch_one(conn, "SELECT * FROM chat_runs WHERE id=%s", (run_id,))
            if run is None or run["status"] != "running":
                raise ControlError(409, "run_not_active", "本次运行已结束。")
            snap = run["snapshot"]
            identity = Identity(snap["identity"]["tenant_id"], snap["identity"]["user_id"])
            principal = await resolve_principal(conn, identity)
            ref = next(
                (
                    VersionRef.model_validate(item)
                    for item in snap.get("tool_refs", [])
                    if item["id"] == SANDBOX_TOOL_ID
                ),
                None,
            )
            if ref is None:
                raise ControlError(403, "resource_forbidden", "Python 数据分析沙箱未获授权。")
            await authorize_snapshot_resource(conn, snap, principal, "tool", SANDBOX_TOOL_ID)
            await active_tool(conn, ref)
        session_id = str(run["session_id"])
        await ensure_session_access(self.store, principal, session_id)

        staged_inputs: list[dict[str, str]] = []
        used_names: set[str] = set()
        total_input_bytes = 0
        seen_ids: set[str] = set()
        for raw_id in payload.input_file_ids:
            file_id = raw_id.strip()
            if not file_id or file_id in seen_ids:
                continue
            seen_ids.add(file_id)
            filename, raw_bytes = await self._resolve_input_file(file_id, principal, session_id)
            if len(raw_bytes) > MAX_SANDBOX_INPUT_BYTES:
                raise ControlError(
                    413, "sandbox_input_too_large", f"输入文件 {filename} 超出沙箱单文件限制。"
                )
            total_input_bytes += len(raw_bytes)
            if total_input_bytes > MAX_SANDBOX_TOTAL_INPUT_BYTES:
                raise ControlError(
                    413, "sandbox_input_too_large", "本次沙箱挂载的输入文件总大小超出限制。"
                )
            safe_name = _dedupe_input_name(filename, used_names)
            staged_inputs.append({"name": safe_name, "data": base64.b64encode(raw_bytes).decode()})

        exec_id = str(uuid4())
        started = perf_counter()
        try:
            outcome = await self.provider.execute_python(exec_id, payload.code, staged_inputs)
        except asyncio.CancelledError:
            try:
                await self.provider.cancel(exec_id)
            except ControlError:
                pass
            raise
        duration_ms = round((perf_counter() - started) * 1000)

        saved_files: list[SandboxOutputFile] = []
        rejected_outputs: list[str] = []
        raw_outputs_obj: Any = outcome.get("files") if outcome.get("ok") else []
        if isinstance(raw_outputs_obj, list) and raw_outputs_obj:
            raw_outputs = cast(list[Any], raw_outputs_obj)
            validated_items: list[tuple[str, str, str, SandboxFileKind, bytes]] = []
            for raw_item in raw_outputs:
                if not isinstance(raw_item, dict):
                    continue
                item = cast(dict[str, Any], raw_item)
                out_name = item.get("name")
                out_bytes = item.get("data")
                if not isinstance(out_name, str) or not isinstance(out_bytes, bytes):
                    continue
                try:
                    fname, ext, mime, kind = validate_sandbox_output(out_name, out_bytes)
                    validated_items.append((fname, ext, mime, kind, out_bytes))
                except Exception:  # noqa: BLE001 -- reject unsafe sandbox output without leaking parser internals.
                    rejected_outputs.append(str(out_name))

            if validated_items:
                saved_files = await self._persist_outputs(
                    identity=identity,
                    session_id=session_id,
                    run_id=run_id,
                    call_id=call_id,
                    items=validated_items,
                )

        stdout = str(outcome.get("stdout", ""))[:MAX_STDOUT_RETURN_CHARS]
        stderr = str(outcome.get("stderr", ""))[:MAX_STDERR_RETURN_CHARS]
        stdout_truncated = (
            bool(outcome.get("stdout_truncated", False))
            or len(str(outcome.get("stdout", ""))) > MAX_STDOUT_RETURN_CHARS
        )
        stderr_truncated = (
            bool(outcome.get("stderr_truncated", False))
            or len(str(outcome.get("stderr", ""))) > MAX_STDERR_RETURN_CHARS
        )
        if rejected_outputs:
            note = f"已忽略未通过安全校验的输出文件: {', '.join(rejected_outputs[:5])}"
            stderr = f"{stderr}\n{note}".strip() if stderr else note

        receipt = SandboxExecutionReceipt(
            title=payload.title,
            ok=bool(outcome.get("ok")),
            exit_code=int(outcome.get("exit_code", 1)),
            stdout=stdout,
            stderr=stderr,
            stdout_truncated=stdout_truncated,
            stderr_truncated=stderr_truncated,
            timed_out=bool(outcome.get("timed_out", False)),
            duration_ms=duration_ms,
            files=saved_files,
        )
        receipt_dict = receipt.model_dump(mode="json")
        slot = sandbox_result_slot.get()
        if slot is not None:
            slot["execution"] = receipt_dict
        return receipt_dict

    async def _persist_outputs(
        self,
        *,
        identity: Identity,
        session_id: str,
        run_id: str,
        call_id: str,
        items: list[tuple[str, str, str, SandboxFileKind, bytes]],
    ) -> list[SandboxOutputFile]:
        written_ids: list[str] = []
        committed = False
        try:
            prepared: list[tuple[str, str, str, str, SandboxFileKind, bytes, str]] = []
            for filename, extension, mime_type, kind, data in items:
                file_id = str(uuid4())
                await self.storage.write(file_id, extension, data)
                written_ids.append(file_id)
                prepared.append(
                    (
                        file_id,
                        filename,
                        extension,
                        mime_type,
                        kind,
                        data,
                        hashlib.sha256(data).hexdigest(),
                    )
                )

            total_new_bytes = sum(len(item[5]) for item in prepared)
            async with self.store.pool.connection() as conn, conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(694230120)")
                used_art = await fetch_one(
                    conn,
                    "SELECT COALESCE(sum(storage_bytes),0) AS bytes FROM artifacts "
                    "WHERE tenant_id=%s AND user_id=%s",
                    (identity.tenant_id, identity.user_id),
                )
                used_sb = await fetch_one(
                    conn,
                    "SELECT COALESCE(sum(bytes),0) AS bytes FROM sandbox_files "
                    "WHERE tenant_id=%s AND user_id=%s",
                    (identity.tenant_id, identity.user_id),
                )
                assert used_art is not None and used_sb is not None
                if (
                    int(used_art["bytes"]) + int(used_sb["bytes"]) + total_new_bytes
                    > MAX_STORAGE_BYTES
                ):
                    raise ControlError(
                        507,
                        "artifact_storage_quota",
                        "个人文件存储已达上限，请清理旧会话文件后重试。",
                    )
                views: list[SandboxOutputFile] = []
                for file_id, filename, extension, mime_type, kind, data, digest in prepared:
                    await conn.execute(
                        "INSERT INTO sandbox_files(id,tenant_id,user_id,session_id,run_id,tool_call_id,"
                        "tool_id,filename,extension,mime_type,bytes,sha256,kind,expires_at) "
                        "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,now()+(%s * interval '1 day'))",
                        (
                            file_id,
                            identity.tenant_id,
                            identity.user_id,
                            session_id,
                            run_id,
                            call_id,
                            SANDBOX_TOOL_ID,
                            filename,
                            extension,
                            mime_type,
                            len(data),
                            digest,
                            kind,
                            self.settings.artifact_retention_days,
                        ),
                    )
                    views.append(
                        sandbox_file_view(
                            {
                                "id": file_id,
                                "filename": filename,
                                "extension": extension,
                                "mime_type": mime_type,
                                "bytes": len(data),
                                "kind": kind,
                            }
                        )
                    )
            committed = True
            return views
        finally:
            if not committed:
                for file_id in written_ids:
                    await self.storage.remove(file_id)

    async def authorize_file(self, file_id: str, principal: Principal) -> dict[str, Any]:
        async with self.store.pool.connection() as conn:
            row = await fetch_one(
                conn,
                "SELECT f.*, r.snapshot FROM sandbox_files f "
                "JOIN chat_runs r ON r.id=f.run_id "
                "WHERE f.id=%s AND f.tenant_id=%s AND f.user_id=%s AND f.expires_at>now()",
                (file_id, principal.identity.tenant_id, principal.identity.user_id),
            )
            if row is None:
                raise ControlError(
                    404, "sandbox_file_not_found", "沙箱文件不存在或当前账号无权访问。"
                )
            await authorize_snapshot_resource(
                conn, row["snapshot"], principal, "tool", row["tool_id"]
            )
        await ensure_session_access(self.store, principal, str(row["session_id"]))
        return row

    async def context(self, session_id: str, identity: Identity) -> str:
        """Give later turns authorized sandbox output file IDs for file relay."""
        async with self.store.pool.connection() as conn:
            rows = await fetch_all(
                conn,
                "SELECT id,filename,extension,kind,bytes FROM sandbox_files "
                "WHERE session_id=%s AND tenant_id=%s AND user_id=%s AND expires_at>now() "
                "ORDER BY created_at DESC LIMIT 20",
                (session_id, identity.tenant_id, identity.user_id),
            )
        if not rows:
            return ""
        items = [
            {
                "id": str(row["id"]),
                "filename": str(row["filename"]),
                "extension": str(row["extension"]),
                "kind": str(row["kind"]),
                "bytes": int(row["bytes"]),
            }
            for row in rows
        ]
        return (
            "\n本会话当前可挂载的沙箱产出文件（仅元数据，传给 run_python 的 input_file_ids 可挂载到 /work/inputs/）：\n"
            + json.dumps(items, ensure_ascii=False)
        )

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
        """Expose recent sandbox outputs from this Run to Office artifact generation."""
        async with self.store.pool.connection() as conn:
            rows = await fetch_all(
                conn,
                "SELECT id,filename,extension,bytes FROM sandbox_files "
                "WHERE session_id=%s AND run_id=%s AND tenant_id=%s AND user_id=%s AND expires_at>now() "
                "ORDER BY created_at DESC LIMIT %s",
                (session_id, run_id, identity.tenant_id, identity.user_id, max_files),
            )
        mounted: list[dict[str, str]] = []
        total = 0
        for row in rows:
            size = int(row["bytes"])
            if total + size > max_total_bytes:
                continue
            try:
                path = self.storage.file(str(row["id"]), str(row["extension"]))
                data = await asyncio.to_thread(path.read_bytes)
            except ControlError:
                continue
            safe_name = _dedupe_input_name(str(row["filename"]), used_names)
            mounted.append({"name": safe_name, "data": base64.b64encode(data).decode()})
            total += len(data)
        return mounted

    async def cleanup(self) -> None:
        async with self.store.pool.connection() as conn:
            expired = await fetch_all(conn, "SELECT id FROM sandbox_files WHERE expires_at<=now()")
            for row in expired:
                await self.storage.remove(str(row["id"]))
            await conn.execute("DELETE FROM sandbox_files WHERE expires_at<=now()")
            alive = {
                str(row["id"]) for row in await fetch_all(conn, "SELECT id FROM sandbox_files")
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
