"""Persistent Office jobs: trusted model orchestration, isolated code, immutable files."""

import asyncio
import base64
import hashlib
import json
import logging
import re
from collections.abc import Awaitable
from pathlib import Path
from typing import Any, cast
from uuid import uuid4
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile

import httpx
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.messages import (
    AIMessage,
    AIMessageChunk,
    AnyMessage,
    HumanMessage,
    SystemMessage,
)
from langchain_core.messages.utils import message_chunk_to_message
from langsmith import tracing_context  # pyright: ignore[reportUnknownVariableType] -- upstream Mapping
from psycopg.types.json import Jsonb
from pypdf.errors import PdfReadError

from eap_api.agent_catalog import authorize_snapshot_resource
from eap_api.artifact_contract import FORMATS, MIME_TYPES, OfficeInput
from eap_api.artifact_provider import DockerProvider, ExecutionProvider
from eap_api.artifact_storage import MAX_STORAGE_BYTES, ArtifactStorage, validate_outputs
from eap_api.audit import append_audit
from eap_api.config import Settings
from eap_api.control_db import fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import ModelConfig
from eap_api.control_tools import VersionRef, active_tool
from eap_api.events import event_sink
from eap_api.identity import Principal, resolve_principal
from eap_api.model_adapter import create_chat_model
from eap_api.model_config import ModelSettings, load_model_settings
from eap_api.quotas import QuotaRuntime, budgets, lock_budget
from eap_api.secret_vault import unseal
from eap_api.session_routes import ensure_session_access
from eap_api.store import ChatStore, Identity
from eap_api.usage import record_model_usage

_UNSAFE_FILENAME = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def artifact_filename(title: str, format: str) -> str:
    """Readable download name: safe characters, no stray space before the suffix."""
    name = re.sub(r"\s+", " ", _UNSAFE_FILENAME.sub("_", title)).strip(". ")
    if name.lower().endswith("." + format):
        name = name[: -(len(format) + 1)].rstrip(". ")
    return name or "文件"


RESOURCE_ROOT = Path(__file__).parent / "resources" / "office_skills"
TERMINAL_JOBS = frozenset({"succeeded", "failed", "cancelled", "interrupted"})
LIVE_JOBS = ("queued", "generating", "executing", "validating", "cancelling")
CODE_GUIDANCE = """你是办公文件生成器。仅输出一份可直接运行的完整代码，用 python 或 javascript 代码围栏包裹。
根据用户完整要求和已给数据生成真正可编辑的 Office 文件；不可用整页图片冒充幻灯片/表格。
EAP 执行环境规定优先于附带格式参考：无网络、不可安装依赖、不可访问宿主或任何凭据。
预装 Python3.12、python-docx1.2、openpyxl3.1.5、python-pptx1.0.2、Pillow；
Node24、docx9.15.3、pptxgenjs4.0.1。仅这些库可用，不存在上游 scripts、markitdown、pandas、react-icons、sharp。
只写 /work/output/result.{format}；临时文件放 /work。输入文件清单见用户消息，均在 /work/inputs。
平台随后自动使用 LibreOffice 重算 Excel 公式、转换 PDF 并生成缩略图，无需你调用这些命令或上游脚本。
采用 Noto Sans CJK SC 中文字体，Word 设置东亚字体，幻灯片内容需留安全边距避免溢出。
表格计算使用真实公式且无错误/外部数据源，Excel 设置打印区域、横向和 fitToPage 避免无意义分页。
禁止宏、外部图片引用、外部数据链接、OLE 或可执行文件。图片须用本地生成/已给文件，不联网下载。
不要虚构企业数据；如请求示例，请显式标注示例。最多50个预览页，原文件不超过10MB。
修正时结合诊断重新输出完整代码。仅代码，不输出解释、下载链接或其他工具调用。
"""


def extract_code(text: str) -> tuple[str, str]:
    matched = re.fullmatch(r"\s*```(python|javascript|js)\s*\n([\s\S]+?)\n```\s*", text)
    if matched is None or len(matched[2].encode()) > 100_000:
        raise ValueError("Return one complete python or javascript fenced program, under 100KB")
    return ("python" if matched[1] == "python" else "javascript", matched[2])


class ArtifactService:
    def __init__(
        self, store: ChatStore, settings: Settings, provider: ExecutionProvider | None = None
    ) -> None:
        self.store, self.settings = store, settings
        self.storage = ArtifactStorage(settings.artifact_storage_dir)
        self.provider = provider or DockerProvider(settings)
        self.loop_task: asyncio.Task[None] | None = None
        self.current: tuple[str, asyncio.Task[None]] | None = None
        self.stopping = False

    async def open(self) -> None:
        async with self.store.pool.connection() as conn, conn.transaction():
            # A process restart never silently reruns untrusted code or bills a second attempt.
            rows = await fetch_all(
                conn,
                "UPDATE artifact_jobs SET status='interrupted',error_code='service_restarted',"
                "finished_at=now(),updated_at=now(),cleanup_pending=true WHERE status=ANY(%s) RETURNING id",
                (["generating", "executing", "validating", "cancelling"],),
            )
            for row in rows:
                reservations = await fetch_all(
                    conn,
                    "SELECT * FROM governance_model_calls WHERE artifact_job_id=%s AND status='reserved'",
                    (row["id"],),
                )
                for call in reservations:
                    # Hard-kill recovery cannot know provider usage. Keep an explicit estimated
                    # accounting record rather than hide this uncertainty or rerun the request.
                    run = await fetch_one(
                        conn, "SELECT snapshot FROM chat_runs WHERE id=%s", (call["run_id"],)
                    )
                    if run:
                        await record_model_usage(
                            conn,
                            call["run_id"],
                            {
                                "model_call_id": call["id"],
                                "provider": run["snapshot"]["provider"],
                                "model": run["snapshot"]["model"],
                                "is_estimated": True,
                                "input_tokens": max(
                                    0, call["reserved_tokens"] - call["output_budget"]
                                )
                                // 4,
                                "output_tokens": call["output_budget"],
                            },
                        )
        if (
            self.settings.artifact_enabled
            and len(self.settings.artifact_runner_token.get_secret_value()) < 32
        ):
            raise RuntimeError("Office generation requires a dedicated Runner token")
        self.loop_task = asyncio.create_task(self.work(), name="eap-artifact-worker")

    async def guard(self, job: dict[str, Any]) -> Principal:
        identity = Identity(job["tenant_id"], job["user_id"])
        async with self.store.pool.connection() as conn:
            principal = await resolve_principal(conn, identity)
            row = await fetch_one(
                conn,
                "SELECT r.snapshot,j.status FROM artifact_jobs j JOIN chat_runs r ON r.id=j.run_id WHERE j.id=%s AND j.expires_at>now()",
                (job["id"],),
            )
            if row is None or row["status"] in TERMINAL_JOBS or row["status"] == "cancelling":
                raise ControlError(409, "artifact_cancelled", "生成任务已停止或过期。")
            await authorize_snapshot_resource(
                conn, row["snapshot"], principal, "tool", job["tool_id"]
            )
            await active_tool(conn, VersionRef(id=job["tool_id"], version=job["tool_version"]))
        await ensure_session_access(self.store, principal, job["session_id"])
        return principal

    async def authorize_job(self, job_id: str, principal: Principal) -> dict[str, Any]:
        async with self.store.pool.connection() as conn:
            row = await fetch_one(
                conn,
                "SELECT j.*,r.snapshot FROM artifact_jobs j JOIN chat_runs r ON r.id=j.run_id "
                "WHERE j.id=%s AND j.tenant_id=%s AND j.user_id=%s AND j.expires_at>now()",
                (job_id, principal.identity.tenant_id, principal.identity.user_id),
            )
            if row is None:
                raise ControlError(404, "artifact_not_found", "任务不存在或当前账号无权访问。")
            await authorize_snapshot_resource(
                conn, row["snapshot"], principal, "tool", row["tool_id"]
            )
            await active_tool(conn, VersionRef(id=row["tool_id"], version=row["tool_version"]))
        await ensure_session_access(self.store, principal, row["session_id"])
        return row

    async def artifact(
        self, artifact_id: str, principal: Principal, *, session_id: str | None = None
    ) -> dict[str, Any]:
        async with self.store.pool.connection() as conn:
            row = await fetch_one(
                conn,
                "SELECT a.*,j.tool_id,r.snapshot FROM artifacts a JOIN artifact_jobs j ON j.id=a.job_id "
                "JOIN chat_runs r ON r.id=j.run_id "
                "WHERE a.id=%s AND a.tenant_id=%s AND a.user_id=%s AND a.expires_at>now()",
                (artifact_id, principal.identity.tenant_id, principal.identity.user_id),
            )
            if row is None or (session_id is not None and row["session_id"] != session_id):
                raise ControlError(404, "artifact_not_found", "文件不存在或当前账号无权访问。")
            await authorize_snapshot_resource(
                conn, row["snapshot"], principal, "tool", row["tool_id"]
            )
        await ensure_session_access(self.store, principal, row["session_id"])
        return row

    async def submit(
        self, run_id: str, name: str, payload: OfficeInput, call_id: str
    ) -> dict[str, Any]:
        if not self.settings.artifact_enabled:
            raise ControlError(503, "artifact_unavailable", "文件生成服务尚未启用。")
        async with self.store.pool.connection() as conn, conn.transaction():
            run = await fetch_one(conn, "SELECT * FROM chat_runs WHERE id=%s FOR UPDATE", (run_id,))
            if run is None or run["status"] != "running":
                raise ControlError(409, "run_not_active", "本次运行已结束。")
            snap = run["snapshot"]
            identity = Identity(snap["identity"]["tenant_id"], snap["identity"]["user_id"])
            principal = await resolve_principal(conn, identity)
            tool_id = "builtin:" + name
            ref = next(
                (
                    VersionRef.model_validate(ref)
                    for ref in snap["tool_refs"]
                    if ref["id"] == tool_id
                ),
                None,
            )
            if ref is None:
                raise ControlError(403, "resource_forbidden", "文件工具未获授权。")
            await authorize_snapshot_resource(conn, snap, principal, "tool", tool_id)
            await active_tool(conn, ref)
            existing = await fetch_one(
                conn,
                "SELECT id FROM artifact_jobs WHERE run_id=%s AND tool_call_id=%s",
                (run_id, call_id),
            )
            if existing:
                return {"job_id": existing["id"], "status": "queued"}
            # The model may submit again with a new tool-call ID or slightly changed
            # title while an asynchronous job is still running. A delivery key, not
            # the generated prose, identifies the intended file within this Run.
            existing = await fetch_one(
                conn,
                "SELECT id FROM artifact_jobs WHERE run_id=%s AND tool_id=%s AND file_key=%s",
                (run_id, tool_id, payload.file_key),
            )
            if existing:
                return {
                    "job_id": existing["id"],
                    "status": "queued",
                    "reused": True,
                    "message": "这份文件已受理，沿用原任务。不要重复提交；文件卡片会更新真实状态。",
                }
            await conn.execute("SELECT pg_advisory_xact_lock(694230120)")
            await budgets(conn, identity, snap.get("agent_id"))
            counts = await fetch_one(
                conn,
                "SELECT count(*) FILTER (WHERE status=ANY(%s)) AS active, "
                "count(*) FILTER (WHERE created_at>=CURRENT_DATE) AS daily FROM artifact_jobs WHERE tenant_id=%s AND user_id=%s",
                (list(LIVE_JOBS), identity.tenant_id, identity.user_id),
            )
            queued = await fetch_one(
                conn,
                "SELECT count(*) AS count FROM artifact_jobs WHERE status=ANY(%s)",
                (list(LIVE_JOBS),),
            )
            assert counts is not None and queued is not None
            if counts["active"] >= 3 or counts["daily"] >= 20 or queued["count"] >= 20:
                raise ControlError(
                    429, "artifact_quota_exceeded", "文件任务已达上限，请等待现有任务完成。"
                )
            if payload.source_artifact_id:
                source = await self.artifact(
                    payload.source_artifact_id, principal, session_id=run["session_id"]
                )
                if source["format"] != FORMATS[name]:
                    raise ControlError(
                        422, "artifact_format_mismatch", "修改源文件的格式与目标不一致。"
                    )
            job_id = str(uuid4())
            manifest = json.loads((RESOURCE_ROOT / "upstream.json").read_text(encoding="utf-8-sig"))
            await conn.execute(
                "INSERT INTO artifact_jobs(id,tenant_id,user_id,session_id,run_id,tool_call_id,tool_id,tool_version,format,title,instructions,source_artifact_id,skill_commit,sandbox_image,expires_at,generation_options,file_key) "
                "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,now()+(%s * interval '1 day'),%s,%s)",
                (
                    job_id,
                    identity.tenant_id,
                    identity.user_id,
                    run["session_id"],
                    run_id,
                    call_id,
                    tool_id,
                    ref.version,
                    FORMATS[name],
                    payload.title,
                    payload.instructions,
                    payload.source_artifact_id,
                    manifest["commit"],
                    self.settings.artifact_sandbox_image,
                    self.settings.artifact_retention_days,
                    Jsonb(
                        {
                            "thinking": self.settings.artifact_code_thinking,
                            "max_output_tokens": 8192,
                            "max_model_calls": 3,
                        }
                    ),
                    payload.file_key,
                ),
            )
            await append_audit(
                conn,
                tenant_id=identity.tenant_id,
                user_id=identity.user_id,
                session_id=run["session_id"],
                run_id=run_id,
                action="artifact.queued",
                resource_type="artifact_job",
                resource_id=job_id,
                data={
                    "tool_call_id": call_id,
                    "format": FORMATS[name],
                    "skill_commit": manifest["commit"],
                },
            )
        return {"job_id": job_id, "status": "queued"}

    async def context(self, session_id: str, identity: Identity) -> str:
        """Give a later turn authorized file IDs, without replaying code or file bytes."""
        async with self.store.pool.connection() as conn:
            principal = await resolve_principal(conn, identity)
            rows = await fetch_all(
                conn,
                "SELECT a.id,a.filename,a.format,a.version,j.tool_id,r.snapshot FROM artifacts a "
                "JOIN artifact_jobs j ON j.id=a.job_id JOIN chat_runs r ON r.id=j.run_id "
                "WHERE a.session_id=%s AND a.tenant_id=%s AND a.user_id=%s "
                "AND a.expires_at>now() ORDER BY a.created_at DESC LIMIT 20",
                (session_id, identity.tenant_id, identity.user_id),
            )
        visible: list[dict[str, Any]] = []
        async with self.store.pool.connection() as conn:
            for row in rows:
                try:
                    await authorize_snapshot_resource(
                        conn, row["snapshot"], principal, "tool", row["tool_id"]
                    )
                except ControlError:
                    continue
                visible.append({key: row[key] for key in ("id", "filename", "format", "version")})
        return (
            "\n本会话当前可访问的已生成文件（仅元数据，修改时传 source_artifact_id）：\n"
            + json.dumps(visible, ensure_ascii=False)
            if visible
            else ""
        )

    async def state(
        self,
        job_id: str,
        status: str,
        *,
        attempt: int | None = None,
        error: str | None = None,
        previous: str | None = None,
    ) -> None:
        async with self.store.pool.connection() as conn, conn.transaction():
            job = await fetch_one(
                conn,
                "UPDATE artifact_jobs SET status=%s,attempt=COALESCE(%s,attempt),error_code=%s,updated_at=now(),"
                "finished_at=CASE WHEN %s THEN now() ELSE finished_at END WHERE id=%s AND NOT status=ANY(%s) "
                "AND (status<>'cancelling' OR %s IN ('cancelled','interrupted')) "
                "AND (%s::text IS NULL OR status=%s) RETURNING *",
                (
                    status,
                    attempt,
                    error,
                    status in TERMINAL_JOBS,
                    job_id,
                    list(TERMINAL_JOBS),
                    status,
                    previous,
                    previous,
                ),
            )
            if job:
                await append_audit(
                    conn,
                    tenant_id=job["tenant_id"],
                    user_id=job["user_id"],
                    session_id=job["session_id"],
                    run_id=job["run_id"],
                    action="artifact." + status,
                    resource_type="artifact_job",
                    resource_id=job_id,
                    data={"attempt": job["attempt"], "error_code": error},
                )

    async def work(self) -> None:
        next_cleanup = 0.0
        while True:
            try:
                if asyncio.get_running_loop().time() >= next_cleanup:
                    await self.cleanup()
                    next_cleanup = asyncio.get_running_loop().time() + 60
                async with self.store.pool.connection() as conn:
                    job = (
                        await fetch_one(
                            conn,
                            "SELECT * FROM artifact_jobs WHERE status='queued' AND expires_at>now() "
                            "AND NOT EXISTS (SELECT 1 FROM artifact_jobs WHERE cleanup_pending OR status='cancelling') "
                            "ORDER BY created_at,id LIMIT 1",
                        )
                        if self.settings.artifact_enabled
                        else None
                    )
                if job:
                    task = asyncio.create_task(self.generate(job))
                    self.current = (job["id"], task)
                    await asyncio.gather(task, return_exceptions=True)
                    self.current = None
                else:
                    await asyncio.sleep(1)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 -- worker retries without logging code or credentials.
                logging.getLogger("eap.api").warning('{"event":"artifact.worker_retry"}')
                await asyncio.sleep(1)

    async def model(self, job: dict[str, Any]) -> tuple[ModelSettings, dict[str, Any]]:
        async with self.store.pool.connection() as conn:
            run = await fetch_one(
                conn, "SELECT snapshot FROM chat_runs WHERE id=%s", (job["run_id"],)
            )
            if run is None:
                raise ControlError(404, "artifact_not_found", "运行已删除。")
            snap = run["snapshot"]
            if snap.get("model_id"):
                row = await fetch_one(
                    conn,
                    "SELECT v.config,v.encrypted_key FROM control_model_versions v JOIN control_models m ON m.id=v.model_id "
                    "WHERE v.model_id=%s AND v.version=%s AND m.enabled",
                    (snap["model_id"], snap["model_version"]),
                )
                if row is None:
                    raise ControlError(409, "model_version_unavailable", "任务模型已停用。")
                settings = ModelConfig.model_validate(row["config"]).runtime_settings(
                    unseal(self.settings, row["encrypted_key"]), self.settings
                )
            else:
                settings = load_model_settings()
                if settings.name != snap["model"] or settings.resolved_provider != snap["provider"]:
                    raise ControlError(409, "model_version_unavailable", "任务模型配置已变更。")
        return settings.model_copy(update={"timeout_seconds": 120}), snap

    async def code(
        self,
        job: dict[str, Any],
        model_settings: ModelSettings,
        snap: dict[str, Any],
        feedback: str,
        previous: str,
    ) -> tuple[str, str]:
        skill = (RESOURCE_ROOT / job["format"] / "SKILL.md").read_text(encoding="utf-8")
        system = SystemMessage(
            content=CODE_GUIDANCE.replace("{format}", job["format"]) + "\n格式参考：\n" + skill
        )
        source = (
            f"/work/inputs/{job['source_artifact_id']}.{job['format']}"
            if job.get("source_artifact_id")
            else "无"
        )
        messages: list[AnyMessage] = [
            HumanMessage(
                content=json.dumps(
                    {
                        "title": job["title"],
                        "instructions": job["instructions"],
                        "format": job["format"],
                        "input_file": source,
                        "previous_code": previous,
                        "execution_diagnostic": feedback,
                    },
                    ensure_ascii=False,
                )
            )
        ]
        quota = QuotaRuntime(
            self.store,
            job["run_id"],
            Identity(job["tenant_id"], job["user_id"]),
            snap.get("agent_id"),
            model_settings,
            8192,
            artifact_job_id=job["id"],
        )

        async def meter(kind: str, data: dict[str, Any]) -> None:
            if kind == "model.usage":
                async with self.store.pool.connection() as conn, conn.transaction():
                    await lock_budget(conn, job["tenant_id"])
                    await record_model_usage(
                        conn, job["run_id"], {**data, "artifact_job_id": job["id"]}
                    )

        token = event_sink.set(meter)
        try:
            with (
                tracing_context(enabled=False),
                httpx.Client(follow_redirects=False, trust_env=False) as sync_client,
            ):
                async with httpx.AsyncClient(
                    follow_redirects=False, trust_env=False
                ) as async_client:
                    model = create_chat_model(
                        model_settings,
                        max_output_tokens=8192,
                        http_client=sync_client,
                        http_async_client=async_client,
                    )

                    async def handler(request: ModelRequest[Any]) -> ModelResponse[Any]:
                        combined: AIMessageChunk | None = None
                        async for chunk in model.astream(
                            [system, *messages], **request.model_settings
                        ):
                            if not isinstance(chunk, AIMessageChunk):
                                continue
                            quota.observe(chunk)
                            combined = chunk if combined is None else combined + chunk
                        if combined is None:
                            raise ValueError("The model did not return code")
                        message = message_chunk_to_message(combined)
                        assert isinstance(message, AIMessage)
                        return ModelResponse(result=[message])

                    response = await quota.model_call(
                        ModelRequest(model=model, system_message=system, messages=messages), handler
                    )
            message = cast(AIMessage, response.result[0])
            if (
                message.response_metadata.get("finish_reason") == "length"
                or not message.text.strip()
            ):
                raise ControlError(
                    422,
                    "artifact_code_output_limit",
                    "生成程序未能在预算内输出，请缩短要求或更换模型后重试。",
                )
            return extract_code(message.text)
        finally:
            event_sink.reset(token)

    async def monitored(self, job: dict[str, Any], operation: Awaitable[Any]) -> Any:
        task = asyncio.ensure_future(operation)
        try:
            while not task.done():
                await asyncio.wait({task}, timeout=1)
                if not task.done():
                    await self.guard(job)
            return await task
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

    async def generate(self, job: dict[str, Any]) -> None:
        previous, feedback = "", ""
        try:
            async with asyncio.timeout(self.settings.artifact_timeout_seconds):
                await self.guard(job)
                model_settings, snap = await self.model(job)
                model_settings = model_settings.model_copy(
                    update={"thinking": job.get("generation_options", {}).get("thinking", False)}
                )
                inputs: list[dict[str, str]] = []
                if job.get("source_artifact_id"):
                    principal = await self.guard(job)
                    source = await self.artifact(
                        job["source_artifact_id"], principal, session_id=job["session_id"]
                    )
                    data = await asyncio.to_thread(
                        self.storage.file(source["id"], "result." + source["format"]).read_bytes
                    )
                    inputs.append(
                        {
                            "name": source["id"] + "." + source["format"],
                            "data": base64.b64encode(data).decode(),
                        }
                    )
                for attempt in range(1, 4):
                    await self.state(job["id"], "generating", attempt=attempt)
                    await self.guard(job)
                    try:
                        language, previous = await self.monitored(
                            job, self.code(job, model_settings, snap, feedback, previous)
                        )
                        async with self.store.pool.connection() as conn:
                            await conn.execute(
                                "UPDATE artifact_jobs SET code_sha256=%s WHERE id=%s",
                                (hashlib.sha256(previous.encode()).hexdigest(), job["id"]),
                            )
                        await self.state(job["id"], "executing")
                        outcome = await self.monitored(
                            job,
                            self.provider.execute(
                                job["id"], language, job["format"], previous, inputs
                            ),
                        )
                        if not outcome.get("ok"):
                            feedback = str(outcome.get("diagnostic", "Execution failed"))[-4000:]
                            continue
                        image_id = str(outcome.get("image_id", ""))
                        if re.fullmatch(r"sha256:[a-f0-9]{64}", image_id):
                            async with self.store.pool.connection() as conn:
                                await conn.execute(
                                    "UPDATE artifact_jobs SET sandbox_image=%s WHERE id=%s",
                                    (image_id, job["id"]),
                                )
                        await self.state(job["id"], "validating")
                        checks = await asyncio.to_thread(
                            validate_outputs, outcome["files"], job["format"]
                        )
                        await self.guard(job)
                        await self.persist(job, outcome["files"], checks)
                        return
                    except (
                        ValueError,
                        KeyError,
                        TypeError,
                        BadZipFile,
                        ParseError,
                        PdfReadError,
                    ) as error:
                        feedback = str(error)[-2000:]
                raise ControlError(
                    422, "artifact_validation_failed", "生成内容未通过校验，请简化要求后重试。"
                )
        except asyncio.CancelledError:
            await self.state(
                job["id"],
                "interrupted" if self.stopping else "cancelling",
                error="service_restarted" if self.stopping else None,
            )
            raise
        except TimeoutError:
            await self.state(job["id"], "failed", error="artifact_timeout")
        except ControlError as error:
            await self.state(
                job["id"],
                "cancelling" if error.code == "artifact_cancelled" else "failed",
                error=error.code,
            )
        except Exception:  # noqa: BLE001 -- public state must never include raw model/code failures.
            await self.state(job["id"], "failed", error="artifact_generation_failed")
        finally:
            async with self.store.pool.connection() as conn:
                await conn.execute(
                    "UPDATE artifact_jobs SET cleanup_pending=true WHERE id=%s", (job["id"],)
                )
            try:
                await self.provider.cancel(job["id"])
                async with self.store.pool.connection() as conn:
                    await conn.execute(
                        "UPDATE artifact_jobs SET cleanup_pending=false WHERE id=%s", (job["id"],)
                    )
                await self.state(job["id"], "cancelled", previous="cancelling")
            except ControlError:
                logging.getLogger("eap.api").warning('{"event":"artifact.cleanup_retry"}')

    async def persist(
        self, job: dict[str, Any], files: dict[str, bytes], checks: dict[str, Any]
    ) -> None:
        artifact_id, committed = str(uuid4()), False
        try:
            await self.storage.write(artifact_id, files)
            async with self.store.pool.connection() as conn, conn.transaction():
                # Serialize cancellation and publish; only committed, validated files are downloadable.
                current = await fetch_one(
                    conn, "SELECT status FROM artifact_jobs WHERE id=%s FOR UPDATE", (job["id"],)
                )
                if current is None or current["status"] != "validating":
                    raise ControlError(409, "artifact_cancelled", "任务已取消。")
                await lock_budget(conn, job["tenant_id"])
                size = sum(len(value) for value in files.values())
                used = await fetch_one(
                    conn,
                    "SELECT COALESCE(sum(storage_bytes),0) AS bytes FROM artifacts WHERE tenant_id=%s AND user_id=%s",
                    (job["tenant_id"], job["user_id"]),
                )
                assert used is not None
                if used["bytes"] + size > MAX_STORAGE_BYTES:
                    raise ControlError(
                        507, "artifact_storage_quota", "个人文件存储已达上限，请清理旧会话文件。"
                    )
                group_id, version = artifact_id, 1
                if job.get("source_artifact_id"):
                    source = await fetch_one(
                        conn,
                        "SELECT group_id FROM artifacts WHERE id=%s AND tenant_id=%s AND user_id=%s AND session_id=%s AND expires_at>now()",
                        (
                            job["source_artifact_id"],
                            job["tenant_id"],
                            job["user_id"],
                            job["session_id"],
                        ),
                    )
                    if source is None:
                        raise ControlError(404, "artifact_not_found", "修改源文件已删除或过期。")
                    group_id = source["group_id"]
                    latest = await fetch_one(
                        conn,
                        "SELECT MAX(version)+1 AS version FROM artifacts WHERE group_id=%s",
                        (group_id,),
                    )
                    assert latest is not None
                    version = latest["version"]
                filename = artifact_filename(job["title"], job["format"])
                data = files["result." + job["format"]]
                await conn.execute(
                    "INSERT INTO artifacts(id,job_id,tenant_id,user_id,session_id,group_id,version,parent_id,format,filename,mime_type,bytes,storage_bytes,sha256,checks,expires_at) "
                    "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                    (
                        artifact_id,
                        job["id"],
                        job["tenant_id"],
                        job["user_id"],
                        job["session_id"],
                        group_id,
                        version,
                        job.get("source_artifact_id"),
                        job["format"],
                        filename + "." + job["format"],
                        MIME_TYPES[job["format"]],
                        len(data),
                        size,
                        hashlib.sha256(data).hexdigest(),
                        Jsonb(checks),
                        job["expires_at"],
                    ),
                )
                await conn.execute(
                    "UPDATE artifact_jobs SET status='succeeded',finished_at=now(),updated_at=now() WHERE id=%s",
                    (job["id"],),
                )
                await append_audit(
                    conn,
                    tenant_id=job["tenant_id"],
                    user_id=job["user_id"],
                    session_id=job["session_id"],
                    run_id=job["run_id"],
                    action="artifact.succeeded",
                    resource_type="artifact",
                    resource_id=artifact_id,
                    data={
                        "version": version,
                        "bytes": len(data),
                        "sha256": hashlib.sha256(data).hexdigest(),
                        **checks,
                    },
                )
            committed = True
        finally:
            if not committed:
                await self.storage.remove(artifact_id)

    async def cancel(self, job_id: str) -> None:
        await self.state(job_id, "cancelling")
        async with self.store.pool.connection() as conn:
            await conn.execute(
                "UPDATE artifact_jobs SET cleanup_pending=true WHERE id=%s", (job_id,)
            )
        if self.current and self.current[0] == job_id:
            if not self.current[1].cancelling():
                self.current[1].cancel()
            await asyncio.gather(self.current[1], return_exceptions=True)
        await self.provider.cancel(job_id)
        async with self.store.pool.connection() as conn:
            await conn.execute(
                "UPDATE artifact_jobs SET cleanup_pending=false WHERE id=%s", (job_id,)
            )
        await self.state(job_id, "cancelled", previous="cancelling")

    async def cancel_run(self, run_id: str) -> None:
        async with self.store.pool.connection() as conn:
            jobs = await fetch_all(
                conn,
                "SELECT id FROM artifact_jobs WHERE run_id=%s AND status=ANY(%s)",
                (run_id, list(LIVE_JOBS)),
            )
        failure: ControlError | None = None
        for job in jobs:
            try:
                await self.cancel(job["id"])
            except ControlError as error:
                failure = error
        if failure is not None:
            raise failure

    async def cleanup(self) -> None:
        async with self.store.pool.connection() as conn:
            pending = await fetch_all(
                conn, "SELECT id FROM artifact_jobs WHERE cleanup_pending OR status='cancelling'"
            )
        for job in pending:
            try:
                await self.provider.cancel(job["id"])
                async with self.store.pool.connection() as conn:
                    await conn.execute(
                        "UPDATE artifact_jobs SET cleanup_pending=false WHERE id=%s", (job["id"],)
                    )
                await self.state(job["id"], "cancelled", previous="cancelling")
            except ControlError:
                pass  # Keep the durable cleanup marker and retry on the next sweep.
        async with self.store.pool.connection() as conn:
            expired = await fetch_all(conn, "SELECT id FROM artifacts WHERE expires_at<=now()")
            for row in expired:
                await self.storage.remove(row["id"])
            await conn.execute(
                "DELETE FROM artifact_jobs WHERE expires_at<=now() AND NOT cleanup_pending AND status=ANY(%s)",
                (list(TERMINAL_JOBS),),
            )
            await conn.execute(
                "UPDATE artifact_jobs SET status='cancelled',error_code='artifact_expired',finished_at=now() WHERE expires_at<=now() AND status='queued'"
            )
            alive = {row["id"] for row in await fetch_all(conn, "SELECT id FROM artifacts")}
        # Session deletion cascades metadata; orphan bytes are subsequently reclaimed.
        if self.storage.root.exists():
            import time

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

    async def close(self) -> None:
        self.stopping = True
        if self.loop_task:
            self.loop_task.cancel()
            await asyncio.gather(self.loop_task, return_exceptions=True)
        if self.current:
            self.current[1].cancel()
            await asyncio.gather(self.current[1], return_exceptions=True)
