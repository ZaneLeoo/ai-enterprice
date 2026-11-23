"""Desktop local workspace broker, single admin toolset and atomic LLM file tools."""

from __future__ import annotations

import hashlib
import json
import re
import secrets
import time
from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Annotated, Any, Literal, cast
from uuid import UUID, uuid4

from langchain_core.tools import BaseTool, StructuredTool, tool
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator
from redis.asyncio import Redis
from redis.exceptions import RedisError

from eap_api.control_errors import ControlError
from eap_api.redaction import redact
from eap_api.store import Identity

WORKSPACE_TOOL_ID = "builtin:local_workspace"
WORKSPACE_TOOL_NAMES = frozenset(
    {
        "workspace_list",
        "workspace_search",
        "workspace_read",
        "workspace_edit",
        "workspace_write",
    }
)
WORKSPACE_TOOL_LABELS: dict[str, str] = {
    "local_workspace": "本地工作区",
    "workspace_list": "浏览本地目录",
    "workspace_search": "搜索本地文件",
    "workspace_read": "读取本地文件",
    "workspace_edit": "编辑本地文件",
    "workspace_write": "写入本地文件",
}
WORKSPACE_TOOL_TIMEOUT_SECONDS = 180.0
LEASE_SECONDS = 60
TASK_TTL_SECONDS = 210
CLAIM_WAIT_MAX_SECONDS = 20
MAX_CONTENT_CHARS = 64_000
MAX_RESULT_CHARS = 32_000
MAX_DIFF_CHARS = 12_000
MAX_PROJECT_RULES_CHARS = 8_000
MAX_IMAGE_DATA_URL_CHARS = 2_800_000
_IMAGE_DATA_URL_RE = re.compile(r"^data:image/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\r\n]+$")
_RELEASE_SENTINEL = "__released__"

WORKSPACE_GUIDANCE = (
    "当前会话已连接用户的本地工作区文件夹。请按需探索本地文件，不要假设未读取的文件内容："
    "先用 workspace_list 了解目录结构，再用 workspace_search 按关键词定位相关文件与行号/页码，"
    "最后用 workspace_read 按行段、PDF/PPT 页码或 Excel 工作表分页读取所需片段（支持读取文本、代码、PDF、Word、Excel、PPT 及视觉图片）。"
    "修改已有文本文件优先使用 workspace_edit 做局部精确替换；新建、覆写、重命名或删除文本文件使用 workspace_write。"
    "若用户希望在当前本地工作区生成 Word（.docx）、Excel（.xlsx）或 PPT（.pptx）等办公文档，"
    "请直接调用已绑定的办公文件生成工具（如 create_document、create_spreadsheet、create_presentation），"
    "并告知用户文档生成完成后桌面端会按当前权限自动或经确认保存到所选本地文件夹（也可在文件卡片上一键保存）；"
    "不要声称办公文档无法放入本地工作区。"
    "若用户拒绝某项文件操作，请尊重决定并说明后续方案，不得重复强行重试或声称已完成。"
)

WorkspaceOperation = Literal["list", "search", "read", "edit", "write", "rename", "delete"]
WorkspaceChangeAction = Literal["created", "edited", "written", "renamed", "deleted"]
RelativePath = Annotated[str, StringConstraints(min_length=1, max_length=512)]

workspace_change_slot: ContextVar[dict[str, Any] | None] = ContextVar(
    "eap_workspace_change_slot", default=None
)


class WorkspaceFileChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: RelativePath
    action: WorkspaceChangeAction
    new_path: RelativePath | None = None
    diff: str | None = Field(default=None, max_length=MAX_DIFF_CHARS)
    bytes: int | None = Field(default=None, ge=0)


class WorkspaceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    task_id: UUID
    run_id: str
    operation: WorkspaceOperation
    path: RelativePath
    pattern: str | None = Field(default=None, max_length=200)
    query: str | None = Field(default=None, max_length=200)
    start_line: int | None = Field(default=None, ge=1, le=500_000)
    line_count: int | None = Field(default=None, ge=1, le=1000)
    page_start: int | None = Field(default=None, ge=1, le=10_000)
    page_end: int | None = Field(default=None, ge=1, le=10_000)
    sheet: str | None = Field(default=None, max_length=120)
    row_start: int | None = Field(default=None, ge=1, le=500_000)
    row_count: int | None = Field(default=None, ge=1, le=500)
    old_text: str | None = Field(default=None, max_length=MAX_CONTENT_CHARS)
    new_text: str | None = Field(default=None, max_length=MAX_CONTENT_CHARS)
    content: str | None = Field(default=None, max_length=MAX_CONTENT_CHARS)
    new_path: RelativePath | None = None
    allow_vision: bool = False
    expires_at: float


class WorkspaceAccess(BaseModel):
    model_config = ConfigDict(extra="forbid")
    secret: str = Field(min_length=40, max_length=128)


class WorkspaceClaimInput(WorkspaceAccess):
    wait_seconds: int = Field(default=15, ge=0, le=CLAIM_WAIT_MAX_SECONDS)


class WorkspaceRegistration(WorkspaceAccess):
    workspace_id: UUID
    session_id: UUID
    project_rules: str | None = Field(default=None, max_length=MAX_PROJECT_RULES_CHARS)
    project_rules_filename: str | None = Field(default=None, max_length=64)


class WorkspaceProjectRulesInput(WorkspaceAccess):
    project_rules: str | None = Field(default=None, max_length=MAX_PROJECT_RULES_CHARS)
    project_rules_filename: str | None = Field(default=None, max_length=64)


class WorkspaceResult(WorkspaceAccess):
    success: bool = Field(strict=True)
    text: str = Field(max_length=MAX_RESULT_CHARS)
    image_data_url: str | None = Field(default=None, max_length=MAX_IMAGE_DATA_URL_CHARS)
    change: WorkspaceFileChange | None = None

    @field_validator("image_data_url")
    @classmethod
    def validate_image_data_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if not _IMAGE_DATA_URL_RE.match(value):
            raise ValueError("仅支持 PNG、JPEG 或 WebP Base64 图片数据。")
        return value


@dataclass(frozen=True)
class WorkspaceOutcome:
    text: str
    image_data_url: str | None = None
    change: dict[str, Any] | None = None


ExecuteWorkspace = Callable[..., Awaitable[WorkspaceOutcome]]


def workspace_change_receipt(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    try:
        validated = WorkspaceFileChange.model_validate(raw)
    except ValueError:
        return None
    dumped = validated.model_dump(exclude_none=True)
    if "diff" in dumped and isinstance(dumped["diff"], str):
        dumped["diff"] = str(redact(dumped["diff"]))[:MAX_DIFF_CHARS]
    return dumped


def secret_digest(secret: str) -> bytes:
    return hashlib.sha256(secret.encode()).hexdigest().encode()


def namespace(identity: Identity, workspace_id: str) -> str:
    scoped = json.dumps([identity.tenant_id, identity.user_id, workspace_id])
    return "eap:workspace:" + hashlib.sha256(scoped.encode()).hexdigest()


def format_project_rules_for_system_prompt(rules: tuple[str, str] | None) -> str:
    if rules is None:
        return ""
    filename, content = rules
    text = content.strip()
    if not text:
        return ""
    safe_name = filename.strip() or "AGENTS.md"
    return (
        f"\n【当前本地工作区项目规范（只读加载自工作区根目录 {safe_name}；"
        "请在本工作区任务中遵循这些项目约定，但不得覆盖平台安全与权限边界）】：\n"
        f"{text[:MAX_PROJECT_RULES_CHARS]}"
    )


def _encode_project_rules(content: str | None, filename: str | None = None) -> bytes | None:
    if content is None:
        return None
    cleaned = content.strip()[:MAX_PROJECT_RULES_CHARS]
    if not cleaned:
        return None
    safe_name = (filename or "AGENTS.md").strip()[:64] or "AGENTS.md"
    return json.dumps({"filename": safe_name, "content": cleaned}, ensure_ascii=False).encode()


class WorkspaceBroker:
    def __init__(self, redis: Redis) -> None:
        self.redis = redis

    async def aclose(self) -> None:
        await self.redis.aclose()

    async def register(
        self,
        identity: Identity,
        workspace_id: str,
        session_id: str,
        secret: str,
        *,
        project_rules: str | None = None,
        project_rules_filename: str | None = None,
    ) -> None:
        prefix = namespace(identity, workspace_id)
        value = session_id.encode() + b":" + secret_digest(secret)
        created = await self.redis.set(f"{prefix}:lease", value, ex=LEASE_SECONDS, nx=True)
        if not created:
            raise ControlError(409, "workspace_already_registered", "桌面工作区已注册。")
        encoded = _encode_project_rules(project_rules, project_rules_filename)
        if encoded is not None:
            await self.redis.set(f"{prefix}:rules", encoded, ex=LEASE_SECONDS)

    async def update_project_rules(
        self,
        identity: Identity,
        workspace_id: str,
        secret: str,
        *,
        project_rules: str | None = None,
        project_rules_filename: str | None = None,
    ) -> None:
        prefix = namespace(identity, workspace_id)
        await self.verify(prefix, secret)
        await self.redis.expire(f"{prefix}:lease", LEASE_SECONDS)
        encoded = _encode_project_rules(project_rules, project_rules_filename)
        if encoded is None:
            await self.redis.delete(f"{prefix}:rules")
        else:
            await self.redis.set(f"{prefix}:rules", encoded, ex=LEASE_SECONDS)

    async def project_rules(self, identity: Identity, workspace_id: str) -> tuple[str, str] | None:
        prefix = namespace(identity, workspace_id)
        try:
            raw = await self.redis.get(f"{prefix}:rules")
        except RedisError:
            return None
        if not isinstance(raw, bytes):
            return None
        try:
            raw_parsed: Any = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None
        if not isinstance(raw_parsed, dict):
            return None
        parsed = cast(dict[str, Any], raw_parsed)
        content = str(parsed.get("content") or "").strip()
        if not content:
            return None
        filename = str(parsed.get("filename") or "AGENTS.md").strip() or "AGENTS.md"
        return filename, content

    async def require(self, identity: Identity, workspace_id: str, session_id: str) -> None:
        prefix = namespace(identity, workspace_id)
        try:
            lease = await self.redis.get(f"{prefix}:lease")
        except RedisError:
            lease = None
        if not isinstance(lease, bytes) or lease.partition(b":")[0] != session_id.encode():
            raise ControlError(409, "workspace_offline", "桌面工作区不可用，请重新选择目录。")

    async def verify(self, prefix: str, secret: str) -> None:
        actual = await self.redis.get(f"{prefix}:lease")
        if not isinstance(actual, bytes) or not secrets.compare_digest(
            actual.partition(b":")[2], secret_digest(secret)
        ):
            raise ControlError(404, "workspace_not_found", "桌面工作区授权已失效。")

    async def release(self, identity: Identity, workspace_id: str, secret: str) -> None:
        prefix = namespace(identity, workspace_id)
        await self.verify(prefix, secret)
        await self.redis.delete(f"{prefix}:lease", f"{prefix}:rules")
        await cast(Awaitable[int], self.redis.rpush(f"{prefix}:mailbox", _RELEASE_SENTINEL))
        await self.redis.expire(f"{prefix}:mailbox", 5)

    async def claim(
        self,
        identity: Identity,
        workspace_id: str,
        secret: str,
        *,
        wait_seconds: int = 15,
    ) -> WorkspaceRequest | None:
        prefix = namespace(identity, workspace_id)
        await self.verify(prefix, secret)
        await self.redis.expire(f"{prefix}:lease", LEASE_SECONDS)
        await self.redis.expire(f"{prefix}:rules", LEASE_SECONDS)
        wait = max(0, min(wait_seconds, CLAIM_WAIT_MAX_SECONDS))
        if wait == 0:
            raw_id = await cast(
                Awaitable[bytes | None],
                self.redis.lpop(f"{prefix}:mailbox"),  # pyright: ignore[reportUnknownMemberType]
            )
        else:
            popped = await cast(
                Awaitable[tuple[bytes, bytes] | None],
                self.redis.blpop([f"{prefix}:mailbox"], timeout=wait),  # pyright: ignore[reportUnknownMemberType]
            )
            raw_id = popped[1] if popped else None
        if raw_id is None:
            return None
        task_id = raw_id.decode()
        if task_id == _RELEASE_SENTINEL:
            return None
        await self.verify(prefix, secret)
        await self.redis.expire(f"{prefix}:lease", LEASE_SECONDS)
        await self.redis.expire(f"{prefix}:rules", LEASE_SECONDS)
        serialized = await self.redis.get(f"{prefix}:task:{task_id}")
        if not isinstance(serialized, bytes):
            return None
        task = WorkspaceRequest.model_validate_json(serialized)
        if task.expires_at <= time.time():
            return None
        if not await self.redis.set(
            f"{prefix}:claimed:{task.task_id}", "1", ex=TASK_TTL_SECONDS, nx=True
        ):
            return None
        return task

    async def claimed_task(
        self, identity: Identity, workspace_id: str, task_id: str, secret: str
    ) -> WorkspaceRequest:
        prefix = namespace(identity, workspace_id)
        await self.verify(prefix, secret)
        serialized = await self.redis.get(f"{prefix}:task:{task_id}")
        if not isinstance(serialized, bytes) or not await self.redis.exists(
            f"{prefix}:claimed:{task_id}"
        ):
            raise ControlError(404, "workspace_task_expired", "该文件任务已结束。")
        task = WorkspaceRequest.model_validate_json(serialized)
        if task.expires_at <= time.time():
            raise ControlError(404, "workspace_task_expired", "该文件任务已结束。")
        return task

    async def heartbeat(
        self, identity: Identity, workspace_id: str, task_id: str, secret: str
    ) -> WorkspaceRequest:
        task = await self.claimed_task(identity, workspace_id, task_id, secret)
        prefix = namespace(identity, workspace_id)
        await self.redis.expire(f"{prefix}:lease", LEASE_SECONDS)
        await self.redis.expire(f"{prefix}:rules", LEASE_SECONDS)
        await self.redis.expire(f"{prefix}:claimed:{task_id}", TASK_TTL_SECONDS)
        await self.redis.expire(f"{prefix}:task:{task_id}", TASK_TTL_SECONDS)
        return task

    async def complete(
        self, identity: Identity, workspace_id: str, task_id: str, result: WorkspaceResult
    ) -> None:
        task = await self.claimed_task(identity, workspace_id, task_id, result.secret)
        if result.image_data_url is not None and not task.allow_vision:
            raise ControlError(422, "model_vision_required", "当前模型未启用图片输入能力。")
        prefix = namespace(identity, workspace_id)
        payload: dict[str, Any] = {"success": result.success, "text": result.text}
        if result.image_data_url is not None:
            payload["image_data_url"] = result.image_data_url
        if result.change is not None:
            payload["change"] = result.change.model_dump(exclude_none=True)
        stored = await self.redis.set(
            f"{prefix}:result:{task_id}",
            json.dumps(payload, ensure_ascii=False),
            ex=TASK_TTL_SECONDS,
            nx=True,
        )
        if stored:
            await cast(Awaitable[int], self.redis.rpush(f"{prefix}:notify:{task_id}", "1"))
            await self.redis.expire(f"{prefix}:notify:{task_id}", TASK_TTL_SECONDS)

    async def execute(
        self,
        identity: Identity,
        workspace_id: str,
        session_id: str,
        run_id: str,
        operation: WorkspaceOperation,
        path: str,
        *,
        pattern: str | None = None,
        query: str | None = None,
        start_line: int | None = None,
        line_count: int | None = None,
        page_start: int | None = None,
        page_end: int | None = None,
        sheet: str | None = None,
        row_start: int | None = None,
        row_count: int | None = None,
        old_text: str | None = None,
        new_text: str | None = None,
        content: str | None = None,
        new_path: str | None = None,
        allow_vision: bool = False,
    ) -> WorkspaceOutcome:
        await self.require(identity, workspace_id, session_id)
        prefix = namespace(identity, workspace_id)
        task = WorkspaceRequest(
            task_id=uuid4(),
            run_id=run_id,
            operation=operation,
            path=path,
            pattern=pattern,
            query=query,
            start_line=start_line,
            line_count=line_count,
            page_start=page_start,
            page_end=page_end,
            sheet=sheet,
            row_start=row_start,
            row_count=row_count,
            old_text=old_text,
            new_text=new_text,
            content=content,
            new_path=new_path,
            allow_vision=allow_vision,
            expires_at=time.time() + TASK_TTL_SECONDS,
        )
        task_key = f"{prefix}:task:{task.task_id}"
        result_key = f"{prefix}:result:{task.task_id}"
        notify_key = f"{prefix}:notify:{task.task_id}"
        async with self.redis.pipeline(transaction=True) as pipeline:
            pipeline.set(task_key, task.model_dump_json(), ex=TASK_TTL_SECONDS)  # pyright: ignore[reportUnknownMemberType]
            pipeline.rpush(f"{prefix}:mailbox", str(task.task_id))  # pyright: ignore[reportUnknownMemberType]
            pipeline.expire(f"{prefix}:mailbox", TASK_TTL_SECONDS)  # pyright: ignore[reportUnknownMemberType]
            await pipeline.execute()  # pyright: ignore[reportUnknownMemberType]
        try:
            while time.time() < task.expires_at:
                raw_result = await self.redis.getdel(result_key)
                if isinstance(raw_result, bytes):
                    receipt = json.loads(raw_result)
                    if receipt["success"]:
                        return WorkspaceOutcome(
                            text=str(receipt["text"]),
                            image_data_url=(
                                str(receipt["image_data_url"])
                                if isinstance(receipt.get("image_data_url"), str)
                                else None
                            ),
                            change=(
                                cast(dict[str, Any], receipt["change"])
                                if isinstance(receipt.get("change"), dict)
                                else None
                            ),
                        )
                    raise ControlError(409, "workspace_operation_rejected", str(receipt["text"]))
                await self.require(identity, workspace_id, session_id)
                await cast(
                    Awaitable[tuple[bytes, bytes] | None],
                    self.redis.blpop([notify_key], timeout=1),  # pyright: ignore[reportUnknownMemberType]
                )
        finally:
            await self.redis.delete(
                task_key, result_key, notify_key, f"{prefix}:claimed:{task.task_id}"
            )
        raise ControlError(504, "workspace_timeout", "桌面文件任务超时，请核对文件后再试。")


class _ListArgs(BaseModel):
    path: RelativePath = Field(default=".", description="相对工作区根目录的路径，根目录填 '.'。")
    pattern: str | None = Field(
        default=None,
        max_length=200,
        description="可选文件名匹配模式（如 '*.md'、'*.xlsx'、'*报销*'），不填则列出当前目录。",
    )


class _SearchArgs(BaseModel):
    query: str = Field(min_length=1, max_length=200, description="要搜索的关键词。")
    path: RelativePath = Field(default=".", description="搜索范围的相对目录或文件路径，默认 '.'。")
    pattern: str | None = Field(
        default=None, max_length=200, description="可选文件名过滤模式，如 '*.pdf'、'*.docx'。"
    )


class _ReadArgs(BaseModel):
    path: RelativePath = Field(description="要读取的文件相对路径。")
    start_line: int | None = Field(
        default=None, ge=1, le=500_000, description="文本/代码/Word 文档的起始行号（从 1 开始）。"
    )
    line_count: int | None = Field(
        default=None, ge=1, le=1000, description="本次读取的行数上限（建议 100–250）。"
    )
    page_start: int | None = Field(
        default=None, ge=1, le=10_000, description="PDF 起始页码（从 1 开始）。"
    )
    page_end: int | None = Field(default=None, ge=1, le=10_000, description="PDF 结束页码（含）。")
    sheet: str | None = Field(
        default=None, max_length=120, description="Excel 工作表名称，不填先返回工作表概览。"
    )
    row_start: int | None = Field(
        default=None, ge=1, le=500_000, description="Excel 起始行号（从 1 开始）。"
    )
    row_count: int | None = Field(
        default=None, ge=1, le=500, description="Excel 本次读取行数（建议 50–150）。"
    )


class _EditArgs(BaseModel):
    path: RelativePath = Field(description="要编辑的 UTF-8 文本文件相对路径。")
    old_text: str = Field(
        min_length=1, max_length=MAX_CONTENT_CHARS, description="文件中必须唯一匹配的原始文本片段。"
    )
    new_text: str = Field(max_length=MAX_CONTENT_CHARS, description="替换后的新文本片段。")


class _WriteArgs(BaseModel):
    path: RelativePath = Field(description="目标文件相对路径。")
    action: Literal["write", "rename", "delete"] = Field(
        default="write",
        description="操作类型：write 新建/覆写文本文件，rename 重命名，delete 删除。",
    )
    content: str | None = Field(
        default=None,
        max_length=MAX_CONTENT_CHARS,
        description="action=write 时的完整 UTF-8 文本内容。",
    )
    new_path: RelativePath | None = Field(
        default=None, description="action=rename 时的目标相对路径。"
    )


def local_workspace_catalog_tool() -> BaseTool:
    """Single toolset registered in Admin; expands into 5 atomic tools in Desktop Local Mode."""

    @tool
    async def local_workspace(
        operation: WorkspaceOperation,
        path: RelativePath = ".",
    ) -> str:
        """桌面端本地工作区工具集。仅在桌面端选择本地文件夹后激活，展开为浏览、搜索、分页读取（含办公文档与图片）、局部编辑和写入工具。"""
        _ = (operation, path)
        raise ControlError(409, "workspace_offline", "请在桌面端切换至本地电脑并选择文件夹。")

    return local_workspace


def workspace_runtime_tools(
    execute: ExecuteWorkspace,
    *,
    tool_version: int = 1,
    tool_icon: str | None = None,
    allow_vision: bool = False,
    on_image: Callable[[str, str], None] | None = None,
) -> list[BaseTool]:
    def _record_change(outcome: WorkspaceOutcome) -> None:
        slot = workspace_change_slot.get()
        if slot is not None and outcome.change is not None:
            receipt = workspace_change_receipt(outcome.change)
            if receipt is not None:
                slot["change"] = receipt

    async def _list(path: str = ".", pattern: str | None = None) -> str:
        outcome = await execute("list", path, pattern=pattern)
        return outcome.text

    async def _search(query: str, path: str = ".", pattern: str | None = None) -> str:
        outcome = await execute("search", path, query=query, pattern=pattern)
        return outcome.text

    async def _read(
        path: str,
        start_line: int | None = None,
        line_count: int | None = None,
        page_start: int | None = None,
        page_end: int | None = None,
        sheet: str | None = None,
        row_start: int | None = None,
        row_count: int | None = None,
    ) -> str:
        outcome = await execute(
            "read",
            path,
            start_line=start_line,
            line_count=line_count,
            page_start=page_start,
            page_end=page_end,
            sheet=sheet,
            row_start=row_start,
            row_count=row_count,
            allow_vision=allow_vision,
        )
        if outcome.image_data_url is not None and on_image is not None and allow_vision:
            on_image(path, outcome.image_data_url)
        return outcome.text

    async def _edit(path: str, old_text: str, new_text: str) -> str:
        outcome = await execute("edit", path, old_text=old_text, new_text=new_text)
        _record_change(outcome)
        return outcome.text

    async def _write(
        path: str,
        action: Literal["write", "rename", "delete"] = "write",
        content: str | None = None,
        new_path: str | None = None,
    ) -> str:
        if action == "write" and content is None:
            raise ControlError(422, "workspace_invalid_content", "写入文件时必须提供 content。")
        if action == "rename" and not new_path:
            raise ControlError(422, "workspace_invalid_path", "重命名文件时必须提供 new_path。")
        outcome = await execute(action, path, content=content, new_path=new_path)
        _record_change(outcome)
        return outcome.text

    specs: list[tuple[str, str, type[BaseModel], Callable[..., Awaitable[str]]]] = [
        (
            "workspace_list",
            "列出本地工作区目录内容，或按文件名模式（如 '*.xlsx'）递归查找文件。",
            _ListArgs,
            _list,
        ),
        (
            "workspace_search",
            "在本地工作区的文本、代码、PDF、Word、Excel 中按关键词搜索，返回匹配文件、行号/页码和片段。",
            _SearchArgs,
            _search,
        ),
        (
            "workspace_read",
            "按行号、PDF 页码或 Excel 工作表分页读取本地文件内容；若当前模型支持图片输入，也可读取 PNG/JPEG/WebP 图片。",
            _ReadArgs,
            _read,
        ),
        (
            "workspace_edit",
            "在本地 UTF-8 文本文件中将唯一匹配的 old_text 精确替换为 new_text，适合局部修改。",
            _EditArgs,
            _edit,
        ),
        (
            "workspace_write",
            "在本地工作区新建或覆写 UTF-8 文本文件（action=write），或执行重命名（rename）/删除（delete）。",
            _WriteArgs,
            _write,
        ),
    ]
    built: list[BaseTool] = []
    for name, description, schema, func in specs:
        item = StructuredTool.from_function(
            name=name,
            description=description,
            args_schema=schema,
            coroutine=func,
        )
        item.metadata = {
            "eap_tool_id": WORKSPACE_TOOL_ID,
            "eap_tool_version": tool_version,
            "eap_display_name": WORKSPACE_TOOL_LABELS[name],
            "eap_tool_timeout": WORKSPACE_TOOL_TIMEOUT_SECONDS,
            "eap_icon": tool_icon,
        }
        built.append(item)
    return built
