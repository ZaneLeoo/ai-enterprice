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
from langchain_core.messages import (
    AIMessageChunk,
    AnyMessage,
    HumanMessage,
    SystemMessage,
)
from langsmith import tracing_context  # pyright: ignore[reportUnknownVariableType] -- upstream Mapping
from openai import APIError, APITimeoutError, BadRequestError
from psycopg.types.json import Jsonb
from pypdf.errors import PdfReadError

from eap_api.agent_catalog import authorize_snapshot_resource
from eap_api.artifact_contract import FORMATS, MIME_TYPES, OfficeInput
from eap_api.artifact_provider import DockerProvider, ExecutionProvider
from eap_api.artifact_storage import MAX_STORAGE_BYTES, ArtifactStorage, validate_outputs
from eap_api.attachment_service import AttachmentService
from eap_api.config import Settings
from eap_api.control_db import fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import ModelConfig
from eap_api.control_tools import VersionRef, active_tool
from eap_api.document_parsing.office import (
    extract_docx_structured,
    extract_pptx_structured,
    extract_xlsx_structured,
)
from eap_api.identity import Principal, resolve_principal
from eap_api.model_adapter import create_chat_model
from eap_api.model_config import ModelSettings, load_model_settings
from eap_api.office_templates import (
    DEFAULT_OFFICE_STYLE,
    OfficeTemplateFormat,
    build_office_template_prompt_guidance,
    get_default_office_style,
)
from eap_api.sandbox_service import SandboxService
from eap_api.secret_vault import unseal
from eap_api.session_routes import ensure_session_access
from eap_api.store import ChatStore, Identity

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
FALLBACK_CODE_MAX_OUTPUT_TOKENS = 8192
CODE_GUIDANCE = """你是办公文件生成器。仅输出一份可直接运行的完整代码，用 python 或 javascript 代码围栏包裹。
根据用户完整要求和已给数据生成真正可编辑的 Office 文件；不可用整页图片冒充幻灯片/表格。
EAP 执行环境规定优先于附带格式参考：无网络、不可安装依赖、不可访问宿主或任何凭据。
预装 Python3.12、python-docx1.2、openpyxl3.1.5、python-pptx1.0.2、Pillow、pypdf、pandas、numpy、matplotlib、seaborn、scipy 与内置版式助手 eap_office_kit；
Node24、docx9.15.3、pptxgenjs4.0.1。仅这些库可用，不存在上游 scripts、markitdown、react-icons、sharp。
只写 /work/output/result.{format}；临时文件放 /work。输入文件清单见用户消息（包含修改源文件及本轮沙箱数据文件），均在 /work/inputs。
平台随后自动使用 LibreOffice 重算 Excel 公式、转换 PDF 并生成缩略图，无需你调用这些命令或上游脚本。
采用 Noto Sans CJK SC 中文字体，Word 设置东亚字体，幻灯片内容需留安全边距避免溢出。
优先使用共享版式辅助函数（如 eap_office_kit）与数据驱动循环组织章节、表格与重复元素，避免逐段/逐行复制冗长样板样式，确保完整程序、保存调用与代码围栏结尾均在输出上限内结束。
表格计算使用真实公式且无错误/外部数据源，优先使用经典兼容函数（SUM、SUMIF、SUMIFS、AVERAGE、IF、COUNTIF、ROUND 等），Excel 设置打印区域、横向和 fitToPage 避免无意义分页。
禁止宏、外部图片引用、外部数据链接、OLE 或可执行文件。图片须用本地生成/已给文件，不联网下载。
不要虚构企业数据；如请求示例，请显式标注示例。最多50个预览页，原文件不超过10MB。
修正时结合诊断重新输出完整代码。仅输出唯一一个代码围栏，不要在正文解释、不要中途重开第二个代码块，也不要输出下载链接或其他工具调用。
"""


def _is_max_tokens_bad_request(error: BaseException) -> bool:
    if not isinstance(error, BadRequestError):
        return False
    detail = str(error).lower()
    return (
        "max_tokens" in detail
        or "max_completion_tokens" in detail
        or "output tokens" in detail
        or "maximum context" in detail
    )


def _output_limit_retry_feedback(fmt: str) -> str:
    if fmt == "pptx":
        return (
            "上次未能在输出上限内完成。请从头用共享版式函数和数据循环生成更短的完整程序。"
            "保留所需页数、内容和原生图表，省略重复样式和装饰。"
        )
    return (
        "上次未能在输出上限内完成。请从头用共享样式函数（优先复用 eap_office_kit）和数据驱动循环"
        "生成更紧凑的完整程序：保留用户要求的全部章节、核心结论、表格与公式，精炼重复长段落与样板样式代码，"
        "确保完整写出文件保存调用与闭合代码围栏。"
    )


PRESENTATION_GUIDANCE = """生成多页 PPT 时，用共用函数处理标题、页眉页脚、文字和指标卡，用数组和循环处理重复内容。
表格和图表共用一份数据，不逐页复制样式与坐标。省略注释和多余装饰，保留用户要求的页数、内容和可编辑图表。
使用原生图表标准接口，例如 PptxGenJS 的 addChart 与 ChartType.line 或 ChartType.bar（柱状图使用 barDir: "col"）。
卡片/横幅/区块底板矩形须保持纯背景无文字，所有标题、标签、指标数字与正文均放入互不重叠的独立文本框；图表区与注释/页脚严格分栏留白，避免任何文本框边界相交。
16:9 画布（13.333×7.5in）须严守垂直分区：正文与卡片严格控制在 y<=6.65in，页脚与模拟数据标注合并在同一单行（y=7.05..7.35in），不要上下叠加两个底部文本框；KPI 指标卡的大数字与说明文字须放入同一个多段落文本框（add_paragraph），勿拆成上下紧贴的两个文本框。
使用 python-pptx 时注意：cell.merge() 返回 None（合并后对左上角 cell 赋值）；折线图数据点标记用 series.marker.style / series.marker.format.fill，不存在 series.marker_format，柱状图 BarSeries 无 marker 属性；访问 chart.plots[1] 前须检查 len(chart.plots) > 1。
为代码围栏结尾和文件保存调用留出输出空间。
"""

INCREMENTAL_EDIT_GUIDANCE = """当前任务是基于既有办公文件的【局部增量修改】（原文件已挂载在 input_file）。
必须严格遵守以下增量修改铁律：
1. 完整保留未修改部分：原文件中用户未明确要求删除或重写的章节、段落、表格、工作表（Sheet）、幻灯片页面、计算公式及整体配色版式必须 100% 保留，严禁擅自丢弃其他工作表或幻灯片。
2. 优先定点演进：
   - 若 payload 中提供了 source_previous_code（上一版成功生成程序），请直接在该完整程序基础上仅对用户要求变更的位置做最小化精准修改，保留其余全部生成逻辑并输出完整可运行程序写到 /work/output/result.{format}；
   - 若无 source_previous_code（历史存量文件），请用 python-docx / openpyxl / python-pptx 直接读取 input_file（参考 source_structure_summary 定位目标工作表/段落/页面），完成定点修改后保存到 /work/output/result.{format}。
3. 修改后的文件仍须通过全部质量校验（Excel 真实公式无报错、PPT 16:9 文本框不重叠、字体与页数合规）。
"""


def _summarize_source_artifact(data: bytes, fmt: str) -> str:
    """Build a bounded structural outline of the source Office file for safe incremental edits."""
    try:
        if fmt == "xlsx":
            res = extract_xlsx_structured(
                data, max_sheets=15, max_rows_per_sheet=12, max_cols_per_sheet=20
            )
        elif fmt == "pptx":
            res = extract_pptx_structured(data, extract_images=False)
        else:
            res = extract_docx_structured(data, max_images=0)
    except Exception:  # noqa: BLE001 -- structural summary is best-effort context.
        return ""
    lines: list[str] = []
    total = 0
    for block in res.blocks:
        snippet = block.content.strip()
        if not snippet:
            continue
        if len(snippet) > 400:
            snippet = snippet[:400] + "…"
        if total + len(snippet) > 3600:
            lines.append("…（其余结构已省略，详见 input_file）")
            break
        lines.append(snippet)
        total += len(snippet)
    return "\n".join(lines)


def _load_source_artifact_context(
    storage: ArtifactStorage, artifact_id: str, fmt: str, data: bytes
) -> tuple[str | None, str]:
    code_text: str | None = None
    try:
        code_path = storage.directory(artifact_id) / "source_code.json"
        if code_path.is_file() and not code_path.is_symlink():
            raw = json.loads(code_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                code_val = cast(dict[str, Any], raw).get("code")
                if isinstance(code_val, str) and code_val.strip():
                    code_text = code_val
    except Exception:  # noqa: BLE001 -- fallback cleanly to binary file + structural outline.
        code_text = None
    return code_text, _summarize_source_artifact(data, fmt)


_CODE_FENCE_RE = re.compile(r"```(python|javascript|js)[ \t]*\r?\n([\s\S]*?)\r?\n```")


def extract_code(text: str) -> tuple[str, str]:
    blocks = [
        ("python" if match[1] == "python" else "javascript", match[2])
        for match in _CODE_FENCE_RE.finditer(text)
        if match[2].strip()
    ]
    if not blocks:
        raise ValueError("Return one complete python or javascript fenced program, under 100KB")
    # If the model self-corrects mid-response and emits a second fenced block, take the final block.
    language, code = blocks[-1]
    if len(code.encode()) > 100_000:
        raise ValueError("Return one complete python or javascript fenced program, under 100KB")
    return (language, code)


class ArtifactService:
    def __init__(
        self,
        store: ChatStore,
        settings: Settings,
        provider: ExecutionProvider | None = None,
        sandbox: SandboxService | None = None,
        attachments: AttachmentService | None = None,
    ) -> None:
        self.store, self.settings = store, settings
        self.storage = ArtifactStorage(settings.artifact_storage_dir)
        self.provider = provider or DockerProvider(settings)
        self.sandbox = sandbox
        self.attachments = attachments
        self.loop_task: asyncio.Task[None] | None = None
        self.current: tuple[str, asyncio.Task[None]] | None = None
        self.stopping = False

    async def open(self) -> None:
        async with self.store.pool.connection() as conn:
            await conn.execute(
                "UPDATE artifact_jobs SET status='interrupted',error_code='service_restarted',"
                "finished_at=now(),updated_at=now(),cleanup_pending=true WHERE status=ANY(%s)",
                (["generating", "executing", "validating", "cancelling"],),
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
            counts = await fetch_one(
                conn,
                "SELECT count(*) AS active FROM artifact_jobs "
                "WHERE status=ANY(%s) AND tenant_id=%s AND user_id=%s",
                (list(LIVE_JOBS), identity.tenant_id, identity.user_id),
            )
            queued = await fetch_one(
                conn,
                "SELECT count(*) AS count FROM artifact_jobs WHERE status=ANY(%s)",
                (list(LIVE_JOBS),),
            )
            assert counts is not None and queued is not None
            if counts["active"] >= 3 or queued["count"] >= 20:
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
                            "max_output_tokens": self.settings.artifact_code_max_output_tokens,
                            "max_model_calls": self.settings.artifact_code_max_attempts,
                        }
                    ),
                    payload.file_key,
                ),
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
            "\n本会话当前可访问的已生成文件（仅元数据；用户要求局部修改已有文件时必须传入最新版本的 source_artifact_id，切勿不传 ID 重新盲建）：\n"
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
        async with self.store.pool.connection() as conn:
            await conn.execute(
                "UPDATE artifact_jobs SET status=%s,attempt=COALESCE(%s,attempt),error_code=%s,updated_at=now(),"
                "finished_at=CASE WHEN %s THEN now() ELSE finished_at END WHERE id=%s AND NOT status=ANY(%s) "
                "AND (status<>'cancelling' OR %s IN ('cancelled','interrupted')) "
                "AND (%s::text IS NULL OR status=%s)",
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

    async def model(self, job: dict[str, Any]) -> ModelSettings:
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
        return settings.model_copy(update={"timeout_seconds": 120})

    async def code(
        self,
        job: dict[str, Any],
        model_settings: ModelSettings,
        feedback: str,
        previous: str,
        extra_input_paths: list[str] | None = None,
        source_previous_code: str | None = None,
        source_structure_summary: str = "",
    ) -> tuple[str, str]:
        skill = (RESOURCE_ROOT / job["format"] / "SKILL.md").read_text(encoding="utf-8")
        default_style = DEFAULT_OFFICE_STYLE
        try:
            async with self.store.pool.connection() as conn:
                default_style, _ = await get_default_office_style(conn)
        except Exception:  # noqa: BLE001 -- fallback cleanly if optional settings query fails.
            default_style = DEFAULT_OFFICE_STYLE
        fmt: OfficeTemplateFormat = job["format"]
        guidance = CODE_GUIDANCE.replace("{format}", fmt)
        if fmt == "pptx":
            guidance += PRESENTATION_GUIDANCE
        if job.get("source_artifact_id"):
            guidance += INCREMENTAL_EDIT_GUIDANCE.replace("{format}", fmt)
        template_guidance = build_office_template_prompt_guidance(default_style, fmt)
        system = SystemMessage(
            content=guidance + "\n" + template_guidance + "\n格式参考：\n" + skill
        )
        source = (
            f"/work/inputs/{job['source_artifact_id']}.{job['format']}"
            if job.get("source_artifact_id")
            else "无"
        )
        payload: dict[str, Any] = {
            "title": job["title"],
            "instructions": job["instructions"],
            "format": job["format"],
            "input_file": source,
            "previous_code": previous,
            "execution_diagnostic": feedback,
        }
        if job.get("source_artifact_id"):
            if source_previous_code:
                payload["source_previous_code"] = source_previous_code
            if source_structure_summary:
                payload["source_structure_summary"] = source_structure_summary
        if extra_input_paths:
            payload["extra_input_files"] = extra_input_paths
        raw_max_tokens = job.get("generation_options", {}).get("max_output_tokens")
        max_output_tokens = (
            int(raw_max_tokens)
            if isinstance(raw_max_tokens, int) and 4096 <= raw_max_tokens <= 65536
            else self.settings.artifact_code_max_output_tokens
        )
        messages: list[AnyMessage] = [HumanMessage(content=json.dumps(payload, ensure_ascii=False))]
        with (
            tracing_context(enabled=False),
            httpx.Client(follow_redirects=False, trust_env=False) as sync_client,
        ):
            async with httpx.AsyncClient(follow_redirects=False, trust_env=False) as async_client:

                async def stream_code(token_budget: int) -> AIMessageChunk | None:
                    model = create_chat_model(
                        model_settings,
                        max_output_tokens=token_budget,
                        http_client=sync_client,
                        http_async_client=async_client,
                    )
                    result: AIMessageChunk | None = None
                    async for chunk in model.astream([system, *messages]):
                        if isinstance(chunk, AIMessageChunk):
                            result = chunk if result is None else result + chunk
                    return result

                try:
                    combined = await stream_code(max_output_tokens)
                except BadRequestError as error:
                    if (
                        max_output_tokens <= FALLBACK_CODE_MAX_OUTPUT_TOKENS
                        or not _is_max_tokens_bad_request(error)
                    ):
                        raise
                    combined = await stream_code(FALLBACK_CODE_MAX_OUTPUT_TOKENS)
        if combined is None:
            raise ValueError("The model did not return code")
        if combined.response_metadata.get("finish_reason") == "length" or not combined.text.strip():
            raise ControlError(
                422,
                "artifact_code_output_limit",
                "生成程序未能在输出上限内完成，请缩短要求或更换模型后重试。",
            )
        return extract_code(combined.text)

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
                model_settings = await self.model(job)
                model_settings = model_settings.model_copy(
                    update={"thinking": job.get("generation_options", {}).get("thinking", False)}
                )
                inputs: list[dict[str, str]] = []
                used_input_names: set[str] = set()
                source_previous_code: str | None = None
                source_structure_summary = ""
                if job.get("source_artifact_id"):
                    principal = await self.guard(job)
                    source = await self.artifact(
                        job["source_artifact_id"], principal, session_id=job["session_id"]
                    )
                    data = await asyncio.to_thread(
                        self.storage.file(source["id"], "result." + source["format"]).read_bytes
                    )
                    source_previous_code, source_structure_summary = await asyncio.to_thread(
                        _load_source_artifact_context,
                        self.storage,
                        str(source["id"]),
                        str(source["format"]),
                        data,
                    )
                    src_name = source["id"] + "." + source["format"]
                    used_input_names.add(src_name.lower())
                    inputs.append(
                        {
                            "name": src_name,
                            "data": base64.b64encode(data).decode(),
                        }
                    )
                extra_input_paths: list[str] = []
                if self.sandbox is not None or self.attachments is not None:
                    job_identity = Identity(str(job["tenant_id"]), str(job["user_id"]))
                    if self.sandbox is not None:
                        extra_inputs = await self.sandbox.recent_run_inputs(
                            str(job["session_id"]),
                            str(job["run_id"]),
                            job_identity,
                            used_names=used_input_names,
                        )
                        inputs.extend(extra_inputs)
                        extra_input_paths.extend(
                            f"/work/inputs/{item['name']}" for item in extra_inputs
                        )
                    if self.attachments is not None and len(inputs) < 8:
                        attached_inputs = await self.attachments.recent_run_inputs(
                            str(job["session_id"]),
                            str(job["run_id"]),
                            job_identity,
                            used_names=used_input_names,
                            max_files=max(0, 8 - len(inputs)),
                        )
                        inputs.extend(attached_inputs)
                        extra_input_paths.extend(
                            f"/work/inputs/{item['name']}" for item in attached_inputs
                        )
                raw_attempts = job.get("generation_options", {}).get("max_model_calls")
                max_attempts = (
                    int(raw_attempts)
                    if isinstance(raw_attempts, int) and 1 <= raw_attempts <= 5
                    else self.settings.artifact_code_max_attempts
                )
                for attempt in range(1, max_attempts + 1):
                    await self.state(job["id"], "generating", attempt=attempt)
                    await self.guard(job)
                    try:
                        language, previous = await self.monitored(
                            job,
                            self.code(
                                job,
                                model_settings,
                                feedback,
                                previous,
                                extra_input_paths=extra_input_paths or None,
                                source_previous_code=source_previous_code,
                                source_structure_summary=source_structure_summary,
                            ),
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
                            logging.getLogger("eap.api").warning(
                                json.dumps(
                                    {
                                        "event": "artifact.attempt_retry",
                                        "job_id": job["id"],
                                        "format": job["format"],
                                        "attempt": attempt,
                                        "stage": "execute",
                                        "reason": feedback[:300],
                                    },
                                    ensure_ascii=False,
                                )
                            )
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
                        persisted_files = {
                            **outcome["files"],
                            "source_code.json": json.dumps(
                                {"language": language, "code": previous}, ensure_ascii=False
                            ).encode("utf-8"),
                        }
                        await self.persist(job, persisted_files, checks)
                        return
                    except ControlError as error:
                        if error.code != "artifact_code_output_limit" or attempt == max_attempts:
                            raise
                        previous = ""
                        feedback = _output_limit_retry_feedback(str(job["format"]))
                    except (APIError, APITimeoutError, httpx.HTTPError) as error:
                        logging.getLogger("eap.api").warning(
                            json.dumps(
                                {
                                    "event": "artifact.attempt_retry",
                                    "job_id": job["id"],
                                    "format": job["format"],
                                    "attempt": attempt,
                                    "stage": "model",
                                    "reason": f"{type(error).__name__}: {str(error)[:240]}",
                                },
                                ensure_ascii=False,
                            )
                        )
                        if attempt == max_attempts:
                            raise
                        await asyncio.sleep(2)
                    except (
                        ValueError,
                        KeyError,
                        TypeError,
                        BadZipFile,
                        ParseError,
                        PdfReadError,
                    ) as error:
                        feedback = str(error)[-2000:]
                        logging.getLogger("eap.api").warning(
                            json.dumps(
                                {
                                    "event": "artifact.attempt_retry",
                                    "job_id": job["id"],
                                    "format": job["format"],
                                    "attempt": attempt,
                                    "stage": "validate",
                                    "reason": feedback[:300],
                                },
                                ensure_ascii=False,
                            )
                        )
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
                await conn.execute("SELECT pg_advisory_xact_lock(694230120)")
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
                    and directory.name not in {"sandbox_files", "chat_attachments"}
                    and directory.name not in alive
                    and time.time() - directory.stat().st_mtime > 60
                ):
                    try:
                        await self.storage.remove(directory.name)
                    except ValueError:
                        continue
        if self.sandbox is not None:
            await self.sandbox.cleanup()
        if self.attachments is not None:
            await self.attachments.cleanup()

    async def close(self) -> None:
        self.stopping = True
        if self.loop_task:
            self.loop_task.cancel()
            await asyncio.gather(self.loop_task, return_exceptions=True)
        if self.current:
            self.current[1].cancel()
            await asyncio.gather(self.current[1], return_exceptions=True)
