"""Run tasks live independently of HTTP/SSE connections, one process per deployment."""

import asyncio
import logging
from time import perf_counter
from typing import Any, Literal, cast

from psycopg import AsyncConnection
from redis.asyncio import Redis

from eap_api.agent_catalog import (
    agent_binds,
    enabled_model_version,
    resolve_agent_for_principal,
    resolve_agent_version_for_principal,
    select_agent_model,
)
from eap_api.agent_runtime import AgentPaused, AgentRunError, AgentRuntime, AgentSettings
from eap_api.artifact_contract import FORMATS
from eap_api.artifact_service import ArtifactService
from eap_api.attachment_service import AttachmentService
from eap_api.compaction_service import (
    ContextCompactionService,
    format_summary_for_system_prompt,
)
from eap_api.config import Settings
from eap_api.confirmation_contract import (
    TOOL_ID as CONFIRMATION_TOOL_ID,
)
from eap_api.confirmation_contract import (
    ConfirmationDecision,
)
from eap_api.confirmations import ConfirmationService, decide_confirmation
from eap_api.control_db import fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import ModelConfig, resolve_system_default_model_settings
from eap_api.control_tools import VersionRef
from eap_api.events import event_sink
from eap_api.feedback_service import FeedbackService
from eap_api.identity import Principal, resolve_principal
from eap_api.interaction_contract import QuestionAnswer
from eap_api.knowledge_context import runtime_ticket
from eap_api.knowledge_contract import KNOWLEDGE_GUIDANCE, KNOWLEDGE_TOOL_ID
from eap_api.knowledge_vision_context import collect_knowledge_vision_images
from eap_api.mcp_catalog import McpUserContext
from eap_api.mcp_policy import check_mcp_scope
from eap_api.memory_service import MemoryService
from eap_api.model_catalog import estimate_run_cost_usd, load_catalog_snapshot
from eap_api.model_config import ModelSettings
from eap_api.project_service import (
    ProjectService,
    format_project_instructions_for_system_prompt,
)
from eap_api.questions import QuestionService, answer_question
from eap_api.run_store import RunStore
from eap_api.runtime_bindings import bound_tools, tool_refs_for_ui
from eap_api.sandbox_contract import SANDBOX_TOOL_ID, SANDBOX_TOOL_NAME
from eap_api.sandbox_service import SandboxService
from eap_api.schedule_service import ScheduleService
from eap_api.secret_vault import unseal
from eap_api.store import ChatStore, Identity, StoreError
from eap_api.web_contract import WEB_TOOL_IDS
from eap_api.workspace import (
    WORKSPACE_TOOL_ID,
    WorkspaceBroker,
    format_project_rules_for_system_prompt,
)


class RunManager:
    def __init__(
        self,
        store: ChatStore,
        settings: Settings,
        *,
        process_role: Literal["api", "worker"] = "api",
    ) -> None:
        self.store = store
        self.runs = RunStore(store)
        self.settings = settings
        self.process_role = process_role
        self.tasks: dict[str, asyncio.Task[None]] = {}
        self.compaction_tasks: set[asyncio.Task[None]] = set()
        self.owner: AsyncConnection[dict[str, Any]] | None = None
        self.stopping = False
        self.expiry_task: asyncio.Task[None] | None = None
        self.compaction = ContextCompactionService(store, settings)
        self.memories = MemoryService(store, settings)
        self.projects = ProjectService(store)
        self.schedules = ScheduleService(store, submit_run=self.submit)
        self.feedback = FeedbackService(store)
        self.attachments = AttachmentService(store, settings)
        self.sandbox = SandboxService(
            store, settings, extra_input_resolver=self.attachments.resolve_for_sandbox
        )
        self.artifacts = ArtifactService(
            store, settings, sandbox=self.sandbox, attachments=self.attachments
        )
        self.workspace = WorkspaceBroker(
            Redis.from_url(settings.redis_url.get_secret_value())  # pyright: ignore[reportUnknownMemberType]
        )

    async def open(self) -> None:
        if self.process_role == "worker":
            self.owner = await self.store.pool.getconn()
            cur = await self.owner.execute("SELECT pg_try_advisory_lock(694230116) AS acquired")
            row = await cur.fetchone()
            if not row or not row["acquired"]:
                await self.store.pool.putconn(self.owner)
                self.owner = None
                raise RuntimeError("Only one Run Worker process may own this database")
            await self.runs.recover_worker()
            await self.schedules.reconcile_interrupted_runs()
        else:
            # The API serves multiple HTTP instances in the future. It does not own the
            # execution lock and never marks a Worker-owned Run as interrupted.
            self.expiry_task = asyncio.create_task(self.expire_questions())

    async def submit(
        self,
        session_id: str,
        principal: Principal,
        message: str,
        key: str,
        retry_of: str | None,
        *,
        web_search_enabled: bool = False,
        model_id: str | None = None,
        workspace_id: str | None = None,
        attachment_ids: list[str] | None = None,
        edit_message_id: str | None = None,
        regenerate_run_id: str | None = None,
        scheduled_mode: bool = False,
        scheduled_task_id: str | None = None,
        scheduled_task_run_id: str | None = None,
    ) -> dict[str, Any]:
        resolved_vision: list[bool] = [False]

        async def snapshot(
            conn: AsyncConnection[dict[str, Any]], session: dict[str, Any]
        ) -> dict[str, Any]:
            if not scheduled_mode and session.get("promoted_to_history") is False:
                await conn.execute(
                    "UPDATE chat_sessions SET promoted_to_history=true WHERE id=%s",
                    (session_id,),
                )
            selected = await resolve_agent_for_principal(conn, session.get("agent_id"), principal)
            model_row = await select_agent_model(conn, selected, model_id)
            model = ModelConfig.model_validate(model_row["config"]).runtime_settings(
                unseal(self.settings, model_row["encrypted_key"]), self.settings
            )
            resolved_vision[0] = bool(model.vision)
            limits = AgentSettings.model_validate(selected["config"].get("limits", {}))
            refs = selected["tool_refs"]
            ui_components = selected["config"].get("ui_components", [])
            refs = tool_refs_for_ui(refs, ui_components)
            if not web_search_enabled:
                refs = [ref for ref in refs if ref.id not in WEB_TOOL_IDS]
            if scheduled_mode:
                refs = [
                    ref
                    for ref in refs
                    if ref.id
                    not in {WORKSPACE_TOOL_ID, "builtin:ask_user_question", CONFIRMATION_TOOL_ID}
                ]
            elif workspace_id is not None:
                if not any(ref.id == WORKSPACE_TOOL_ID for ref in refs):
                    raise ControlError(
                        403,
                        "workspace_not_bound",
                        "当前 Agent 未绑定本地工作区工具，请在管理后台配置后使用。",
                    )
                await self.workspace.require(principal.identity, workspace_id, session_id)
            else:
                refs = [ref for ref in refs if ref.id != WORKSPACE_TOOL_ID]
            snap: dict[str, Any] = {
                "model": model.name,
                "provider": model.resolved_provider,
                "thinking": model.thinking if model.resolved_provider == "deepseek" else None,
                "limits": limits.model_dump(),
                "prompt": selected["config"]["prompt"],
                "agent_id": selected["id"],
                "agent_version": selected["version"],
                "model_id": model_row["id"],
                "model_version": model_row["version"],
                "tool_refs": [ref.model_dump() for ref in refs],
                "skill_refs": selected["config"].get("skills", []),
                "ui_components": ui_components,
                "identity": {
                    "tenant_id": principal.identity.tenant_id,
                    "user_id": principal.identity.user_id,
                    "username": principal.username,
                    "external_username": principal.external_username,
                },
            }
            if scheduled_task_id:
                snap["scheduled_task_id"] = scheduled_task_id
            if scheduled_task_run_id:
                snap["scheduled_task_run_id"] = scheduled_task_run_id
            return snap

        async def prepare_attachments(
            conn: AsyncConnection[dict[str, Any]],
            _resolved: dict[str, Any],
            ids: list[str],
            retry_user_message_id: str | None,
        ) -> list[str]:
            return await self.attachments.validate_for_run(
                conn,
                principal.identity,
                session_id,
                ids,
                vision_enabled=resolved_vision[0],
                retry_user_message_id=retry_user_message_id,
            )

        async def bind_attachments(
            conn: AsyncConnection[dict[str, Any]],
            user_message_id: str,
            run_id: str,
            ids: list[str],
        ) -> None:
            await self.attachments.bind_to_message(conn, session_id, user_message_id, run_id, ids)

        run, _created = await self.runs.create(
            session_id,
            principal.identity,
            message,
            key,
            retry_of,
            snapshot,
            web_search_enabled=web_search_enabled,
            model_id=model_id,
            workspace_id=workspace_id,
            attachment_ids=attachment_ids,
            edit_message_id=edit_message_id,
            regenerate_run_id=regenerate_run_id,
            invalidate_summary=lambda conn, sid, pivot_at: self.compaction.invalidate(
                conn, sid, from_created_at=pivot_at
            ),
            prepare_attachments=prepare_attachments,
            bind_attachments=bind_attachments,
        )
        return await self.runs.get(run["id"], principal.identity)

    async def model_for_run(self, run: dict[str, Any]) -> tuple[ModelSettings, AgentSettings]:
        snapshot = run["snapshot"]
        if not snapshot.get("agent_id") or not snapshot.get("model_id"):
            raise ControlError(409, "agent_required", "请选择已授权的 Agent 创建新对话。")
        async with self.store.pool.connection() as conn:
            row = await enabled_model_version(conn, snapshot["model_id"], snapshot["model_version"])
        model = ModelConfig.model_validate(row["config"]).runtime_settings(
            unseal(self.settings, row["encrypted_key"]), self.settings
        )
        return model, AgentSettings.model_validate(snapshot["limits"])

    async def execute(
        self,
        run: dict[str, Any],
        model: ModelSettings,
        limits: AgentSettings,
        *,
        resume: bool = False,
        claimed: bool = False,
    ) -> None:
        runtime: AgentRuntime | None = None
        started_at = perf_counter()

        async def sink(kind: str, data: dict[str, Any]) -> None:
            await self.runs.emit(run["id"], kind, data)

        token = event_sink.set(sink)
        raw_task_run_id = run.get("snapshot", {}).get("scheduled_task_run_id")
        scheduled_task_run_id = (
            raw_task_run_id if isinstance(raw_task_run_id, str) and raw_task_run_id else None
        )
        schedules: ScheduleService | None = getattr(self, "schedules", None)
        try:
            if claimed and await self.runs.status(run["id"]) != "running":
                return
            if not claimed and not await self.runs.start(run["id"], resume=resume):
                return
            if scheduled_task_run_id and schedules is not None:
                await schedules.mark_run_running(scheduled_task_run_id)
            snapshot = run["snapshot"]
            workspace_id = (
                str(snapshot["workspace_id"])
                if isinstance(snapshot.get("workspace_id"), str) and snapshot.get("workspace_id")
                else None
            )
            refs = [VersionRef.model_validate(ref) for ref in snapshot.get("tool_refs", [])]
            has_sandbox = any(ref.id == SANDBOX_TOOL_ID for ref in refs)
            has_attachments = bool(snapshot.get("attachment_ids"))
            base_timeout = (
                max(limits.timeout_seconds, 240.0)
                if workspace_id or has_attachments
                else max(limits.timeout_seconds, 180.0)
                if has_sandbox
                else limits.timeout_seconds
            )
            remaining = base_timeout - run.get("execution_ms", 0) / 1000
            async with asyncio.timeout(max(0.001, remaining)):
                identity = Identity(
                    snapshot["identity"]["tenant_id"], snapshot["identity"]["user_id"]
                )
                questions = QuestionService(self.store, run["id"], identity)
                confirmations = ConfirmationService(self.store, run["id"], identity)
                pending_images: list[tuple[str, str]] = []

                def record_workspace_image(path: str, data_url: str) -> None:
                    if len(pending_images) < 4:
                        pending_images.append((path, data_url))

                async def workspace_execute(
                    operation: Any,
                    path: str,
                    **kwargs: Any,
                ) -> Any:
                    assert workspace_id is not None
                    return await self.workspace.execute(
                        identity,
                        workspace_id,
                        run["session_id"],
                        run["id"],
                        operation,
                        path,
                        **kwargs,
                    )

                async def guard() -> None:
                    async with self.store.pool.connection() as conn:
                        current = await resolve_principal(conn, identity)
                        await resolve_agent_version_for_principal(
                            conn,
                            snapshot["agent_id"],
                            snapshot["agent_version"],
                            current,
                        )
                        await enabled_model_version(
                            conn, snapshot["model_id"], snapshot["model_version"]
                        )

                async def scope_guard(
                    tool_id: str, tool_name: str, arguments: dict[str, Any]
                ) -> None:
                    async with self.store.pool.connection() as conn:
                        current = await resolve_principal(conn, identity)
                        selected = await resolve_agent_version_for_principal(
                            conn,
                            snapshot["agent_id"],
                            snapshot["agent_version"],
                            current,
                        )
                        if not agent_binds(selected, "tool", tool_id):
                            raise ControlError(
                                403,
                                "resource_forbidden",
                                f"当前 Agent 未绑定工具 {tool_id}。",
                            )
                        check_mcp_scope(identity, tool_id, tool_name, arguments)

                await guard()
                documents: dict[str, str] = {}
                raw_snap_identity = snapshot.get("identity")
                snap_identity = (
                    cast(dict[str, Any], raw_snap_identity)
                    if isinstance(raw_snap_identity, dict)
                    else {}
                )
                mcp_user_context: McpUserContext | None = None
                if snap_identity.get("username"):
                    mcp_user_context = McpUserContext(
                        tenant_id=identity.tenant_id,
                        user_id=identity.user_id,
                        username=str(snap_identity["username"]),
                        external_username=str(snap_identity["external_username"])
                        if snap_identity.get("external_username")
                        else None,
                    )
                if snapshot.get("agent_id"):
                    async with self.store.pool.connection() as conn:
                        current = await resolve_principal(conn, identity)
                        selected = await resolve_agent_version_for_principal(
                            conn,
                            snapshot["agent_id"],
                            snapshot["agent_version"],
                            current,
                        )
                    mcp_user_context = McpUserContext(
                        tenant_id=identity.tenant_id,
                        user_id=identity.user_id,
                        username=current.username,
                        external_username=current.external_username,
                    )
                    for skill in selected["skills"]:
                        for path, content in skill.documents.items():
                            documents[f"/skills/{skill.name}/{path}"] = content
                tools = await bound_tools(
                    self.store,
                    self.settings,
                    refs,
                    identity,
                    guard,
                    scope_guard,
                    runtime_ticket(self.settings, run["id"])
                    if any(ref.id == KNOWLEDGE_TOOL_ID for ref in refs)
                    else None,
                    ui_components=snapshot.get("ui_components", []),
                    model_settings=model,
                    artifact_submit=lambda name, payload, call_id: self.artifacts.submit(
                        run["id"], name, payload, call_id
                    ),
                    ask_question=None if scheduled_task_run_id else questions.ask,
                    confirm_action=None if scheduled_task_run_id else confirmations.request,
                    verify_write=None
                    if scheduled_task_run_id
                    else confirmations.verify_write_execution,
                    consume_write=None
                    if scheduled_task_run_id
                    else confirmations.consume_write_execution,
                    sandbox_execute=lambda payload, call_id: self.sandbox.execute_python(
                        run["id"], payload, call_id
                    ),
                    workspace_execute=workspace_execute if workspace_id else None,
                    on_workspace_image=record_workspace_image if workspace_id else None,
                    mcp_user_context=mcp_user_context,
                )
                prompt = snapshot.get("prompt")
                turn_attachment_ids = [
                    str(item)
                    for item in snapshot.get("attachment_ids", [])
                    if isinstance(item, str) and item.strip()
                ]
                has_python_tool = any(tool.name == SANDBOX_TOOL_NAME for tool in tools)
                uses_files = has_python_tool or any(tool.name in FORMATS for tool in tools)
                extra_context_parts: list[str] = []
                if uses_files:
                    file_context = await self.artifacts.context(run["session_id"], identity)
                    sandbox_context = await self.sandbox.context(run["session_id"], identity)
                    if file_context:
                        extra_context_parts.append(file_context)
                    if sandbox_context:
                        extra_context_parts.append(sandbox_context)
                attachment_context = await self.attachments.context(
                    run["session_id"],
                    identity,
                    has_sandbox=has_python_tool,
                    exclude_ids=set(turn_attachment_ids),
                )
                if attachment_context:
                    extra_context_parts.append(attachment_context)
                summary_row = await self.compaction.get(run["session_id"], identity)
                summary_context = format_summary_for_system_prompt(summary_row)
                if summary_context:
                    extra_context_parts.insert(0, summary_context)
                memory_context = await self.memories.prompt_context(identity)
                if memory_context:
                    extra_context_parts.insert(0, memory_context)
                project_row = await self.projects.for_session(run["session_id"], identity)
                project_context = format_project_instructions_for_system_prompt(project_row)
                if project_context:
                    extra_context_parts.insert(0, project_context)
                if workspace_id is not None:
                    project_rules = await self.workspace.project_rules(identity, workspace_id)
                    rules_context = format_project_rules_for_system_prompt(project_rules)
                    if rules_context:
                        extra_context_parts.append(rules_context)
                if extra_context_parts:
                    prompt = (prompt or "你是企业工作助手，准确、简洁地用中文回答。") + "".join(
                        extra_context_parts
                    )
                if any(ref.id == KNOWLEDGE_TOOL_ID for ref in refs):
                    prompt = (
                        (prompt or "你是企业工作助手，准确、简洁地用中文回答。")
                        + "\n"
                        + KNOWLEDGE_GUIDANCE
                    )
                seen_knowledge_assets: set[str] = set()

                async def record_knowledge_images(summary_json: str) -> None:
                    budget = 4 - len(pending_images)
                    if budget <= 0:
                        return
                    loaded = await collect_knowledge_vision_images(
                        self.store,
                        identity,
                        summary_json,
                        seen_urls=seen_knowledge_assets,
                        max_images=min(3, budget),
                    )
                    for label, data_url in loaded:
                        if len(pending_images) < 4:
                            pending_images.append((label, data_url))

                enable_kb_vision = bool(
                    model.vision is True and any(ref.id == KNOWLEDGE_TOOL_ID for ref in refs)
                )
                runtime = AgentRuntime(
                    model,
                    limits,
                    tools,
                    system_prompt=prompt,
                    skill_documents=documents,
                    guard=guard,
                    checkpointer=self.store.checkpointer,
                    ui_components=snapshot.get("ui_components", []),
                    todos=await self.runs.todos(
                        run["session_id"], identity, exclude_run_id=run["id"]
                    )
                    if not resume and any(tool.name == "write_todos" for tool in tools)
                    else None,
                    pending_images=pending_images,
                    on_knowledge_sources=record_knowledge_images if enable_kb_vision else None,
                )
                history = await self.runs.history(
                    run["session_id"],
                    after_created_at=summary_row["summarized_until_created_at"]
                    if summary_row
                    else None,
                    after_run_id=str(summary_row["summarized_until_run_id"])
                    if summary_row and summary_row.get("summarized_until_run_id")
                    else None,
                )
                turn_input = str(run["input"])
                turn_images: list[tuple[str, str]] = []
                if turn_attachment_ids and not resume:
                    progress_seq = 0

                    async def emit_visual_progress(note: str) -> None:
                        nonlocal progress_seq
                        progress_seq += 1
                        await self.runs.emit(
                            run["id"],
                            "message.segment.completed",
                            {
                                "text": note,
                                "purpose": "commentary",
                                "source": "model_commentary",
                                "stage": "before_tool",
                                "part_id": f"attachment-vision-{run['id']}-{progress_seq}",
                            },
                        )

                    turn_input, turn_images = await self.attachments.build_turn_payload(
                        run["session_id"],
                        identity,
                        turn_input,
                        turn_attachment_ids,
                        vision_enabled=bool(model.vision),
                        has_sandbox=has_python_tool,
                        current_model=model,
                        on_progress=emit_visual_progress,
                    )
                reply = await runtime.invoke(
                    turn_input,
                    history=history,
                    thread_id=run["runtime_thread_id"],
                    stream=True,
                    resume=resume,
                    images=turn_images or None,
                )
                await self.runs.finish(run["id"], "succeeded", final_output=reply.reply)
                if scheduled_task_run_id and schedules is not None:
                    await schedules.sync_run_terminal(
                        scheduled_task_run_id,
                        status="succeeded",
                        output_text=reply.reply,
                    )
                aux_model = await self._resolve_auxiliary_model(model)
                self._schedule_compaction(run["session_id"], identity, aux_model)
                if not self.stopping and not scheduled_task_run_id:
                    self.memories.schedule_turn(
                        run["session_id"], identity, aux_model, str(run["input"]), reply.reply
                    )
        except AgentPaused:
            pass
        except asyncio.CancelledError:
            terminal_status: Literal["interrupted", "cancelled"] = (
                "interrupted" if self.stopping else "cancelled"
            )
            error_code = "service_restarted" if self.stopping else None
            await self.runs.finish(run["id"], terminal_status, error_code)
            if scheduled_task_run_id and schedules is not None:
                await schedules.sync_run_terminal(
                    scheduled_task_run_id,
                    status=terminal_status,
                    error_code=error_code,
                )
        except (TimeoutError, AgentRunError) as error:
            code = error.code if isinstance(error, AgentRunError) else "agent_timeout"
            await self.runs.finish(run["id"], "failed", code)
            if scheduled_task_run_id and schedules is not None:
                await schedules.sync_run_terminal(
                    scheduled_task_run_id,
                    status="failed",
                    error_code=code,
                )
        except ControlError as error:
            await self.runs.finish(run["id"], "failed", error.code)
            if scheduled_task_run_id and schedules is not None:
                await schedules.sync_run_terminal(
                    scheduled_task_run_id,
                    status="failed",
                    error_code=error.code,
                    error_message=error.message,
                )
        except Exception:  # noqa: BLE001 -- persistence boundary must never leak tool/model credentials.
            await self.runs.finish(run["id"], "failed", "runtime_error")
            if scheduled_task_run_id and schedules is not None:
                await schedules.sync_run_terminal(
                    scheduled_task_run_id,
                    status="failed",
                    error_code="runtime_error",
                )
        finally:
            elapsed_ms = round((perf_counter() - started_at) * 1000)
            async with self.store.pool.connection() as conn:
                if runtime is not None and (
                    runtime.usage.model_calls > 0 or runtime.usage.has_token_usage
                ):
                    u = runtime.usage
                    cost_usd: float | None = None
                    saved_usd: float | None = None
                    pricing_source = "unpriced"
                    if u.has_token_usage:
                        try:
                            catalog = await load_catalog_snapshot(
                                conn, self.settings, auto_sync=False
                            )
                            spec = catalog.lookup(
                                runtime.model_settings.name, str(runtime.model_settings.base_url)
                            )
                            cost_usd, saved_usd, pricing_source = estimate_run_cost_usd(
                                spec,
                                input_tokens=u.input_tokens,
                                cache_read_tokens=u.cache_read_tokens,
                                cache_write_tokens=u.cache_write_tokens,
                                output_tokens=u.output_tokens,
                            )
                        except Exception:  # noqa: BLE001 -- telemetry pricing never breaks run persistence.
                            cost_usd, saved_usd, pricing_source = None, None, "unpriced"
                    raw_snap = run.get("snapshot")
                    snap: dict[str, Any] = (
                        cast(dict[str, Any], raw_snap) if isinstance(raw_snap, dict) else {}
                    )
                    snap_model_id = str(snap["model_id"]) if snap.get("model_id") else None
                    snap_agent_id = str(snap["agent_id"]) if snap.get("agent_id") else None
                    await conn.execute(
                        "UPDATE chat_runs SET "
                        "execution_ms=execution_ms+%s,"
                        "input_tokens=COALESCE(input_tokens,0)+%s,"
                        "cache_read_tokens=COALESCE(cache_read_tokens,0)+%s,"
                        "cache_write_tokens=COALESCE(cache_write_tokens,0)+%s,"
                        "output_tokens=COALESCE(output_tokens,0)+%s,"
                        "reasoning_tokens=COALESCE(reasoning_tokens,0)+%s,"
                        "total_tokens=COALESCE(total_tokens,0)+%s,"
                        "model_calls=COALESCE(model_calls,0)+%s,"
                        "ttft_ms=COALESCE(ttft_ms,%s),"
                        "estimated_cost_usd=CASE WHEN %s::double precision IS NOT NULL "
                        "THEN COALESCE(estimated_cost_usd,0)+%s::double precision ELSE estimated_cost_usd END,"
                        "cache_saved_usd=CASE WHEN %s::double precision IS NOT NULL "
                        "THEN COALESCE(cache_saved_usd,0)+%s::double precision ELSE cache_saved_usd END,"
                        "pricing_source=CASE WHEN %s='catalog' THEN 'catalog' ELSE COALESCE(pricing_source,%s) END,"
                        "model_id=COALESCE(model_id,%s),"
                        "model_name=COALESCE(model_name,%s),"
                        "agent_id=COALESCE(agent_id,%s) "
                        "WHERE id=%s",
                        (
                            elapsed_ms,
                            u.input_tokens,
                            u.cache_read_tokens,
                            u.cache_write_tokens,
                            u.output_tokens,
                            u.reasoning_tokens,
                            u.total_tokens,
                            u.model_calls,
                            u.ttft_ms,
                            cost_usd,
                            cost_usd,
                            saved_usd,
                            saved_usd,
                            pricing_source,
                            pricing_source,
                            snap_model_id,
                            runtime.model_settings.name,
                            snap_agent_id,
                            run["id"],
                        ),
                    )
                else:
                    await conn.execute(
                        "UPDATE chat_runs SET execution_ms=execution_ms+%s WHERE id=%s",
                        (elapsed_ms, run["id"]),
                    )
            event_sink.reset(token)
            if runtime:
                await runtime.aclose()

    async def answer(
        self, identity: Identity, question_id: str, payload: QuestionAnswer, key: str
    ) -> dict[str, Any]:
        result = await answer_question(self.store, identity, question_id, payload, key)
        await self.resume_decision(identity, result["run_id"])
        return result

    async def decide(
        self, identity: Identity, confirmation_id: str, payload: ConfirmationDecision, key: str
    ) -> dict[str, Any]:
        result = await decide_confirmation(self.store, identity, confirmation_id, payload, key)
        await self.resume_decision(identity, result["run_id"])
        return result

    async def resume_decision(self, identity: Identity, run_id: str) -> None:
        task = self.tasks.get(run_id)
        if task:
            await asyncio.shield(task)  # The interrupt checkpoint must commit before resuming.
        run = await self.runs.get(run_id, identity)
        if run["status"] == "waiting_input":
            await self.runs.queue_resume(run_id)

    async def expire_questions(self) -> None:
        while True:
            try:
                await self.expire_once()
            except Exception:  # noqa: BLE001 -- retry without logging credentials.
                logging.getLogger("eap.api").warning('{"event":"question.expiry_retry"}')
            await asyncio.sleep(1)

    async def expire_once(self) -> None:
        async with self.store.pool.connection() as conn:
            cur = await conn.execute(
                "SELECT DISTINCT q.run_id FROM user_questions q JOIN chat_runs r ON r.id=q.run_id "
                "WHERE r.status IN ('running','waiting_input') AND q.expires_at<=now() "
                "AND (q.status='pending' OR (q.status IN ('answered','cancelled') AND q.consumed_at IS NULL))"
            )
            question_runs = [row["run_id"] for row in await cur.fetchall()]
            confirm_cur = await conn.execute(
                "SELECT DISTINCT c.run_id FROM action_confirmations c JOIN chat_runs r ON r.id=c.run_id "
                "WHERE r.status IN ('running','waiting_input') AND c.expires_at<=now() "
                "AND (c.status='pending' OR (c.status IN ('confirmed','cancelled') AND c.consumed_at IS NULL))"
            )
            confirmation_runs = [row["run_id"] for row in await confirm_cur.fetchall()]
        for run_id, error_code in [
            *((run_id, "question_expired") for run_id in question_runs),
            *((run_id, "confirmation_expired") for run_id in confirmation_runs),
        ]:
            await self.runs.finish(run_id, "failed", error_code, expire_question=True)
            async with self.store.pool.connection() as conn:
                expired = await fetch_one(
                    conn,
                    "SELECT 1 FROM chat_runs WHERE id=%s AND status='failed' AND error_code=%s",
                    (run_id, error_code),
                )
            task = self.tasks.get(run_id)
            if expired and task is not None:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

    async def cancel(self, run_id: str, identity: Identity) -> dict[str, Any]:
        await self.runs.request_cancel(run_id, identity)
        task = self.tasks.get(run_id)
        if task:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        try:
            await self.artifacts.cancel_run(run_id)
        finally:
            # Runner outages leave child cleanup pending; they must not keep
            # the parent model streaming after the user has pressed Stop.
            await self.runs.finish(run_id, "cancelled")
        cancelled = await self.runs.get(run_id, identity)
        raw_task_run_id = cancelled.get("snapshot", {}).get("scheduled_task_run_id")
        schedules: ScheduleService | None = getattr(self, "schedules", None)
        if isinstance(raw_task_run_id, str) and raw_task_run_id and schedules is not None:
            await schedules.sync_run_terminal(raw_task_run_id, status="cancelled")
        return cancelled

    async def _resolve_auxiliary_model(self, fallback: ModelSettings) -> ModelSettings:
        try:
            async with self.store.pool.connection() as conn:
                default_llm = await resolve_system_default_model_settings(
                    conn, self.settings, "llm"
                )
                if default_llm is not None:
                    return default_llm
        except Exception:  # noqa: BLE001 -- auxiliary lookup failure must fall back cleanly.
            logging.getLogger("eap.api").warning('{"event":"auxiliary_model.lookup_failed"}')
        return fallback

    def _schedule_compaction(
        self, session_id: str, identity: Identity, model: ModelSettings
    ) -> None:
        if self.stopping:
            return

        async def run_compaction() -> None:
            try:
                session = await self.store.session(session_id, identity)
                async with self.store.pool.connection() as conn:
                    principal = await resolve_principal(conn, identity)
                    await resolve_agent_for_principal(conn, session.get("agent_id"), principal)
                await self.compaction.compact_session(session_id, identity, model, force=False)
            except (ControlError, StoreError):
                return
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 -- background summary must never break or log secrets.
                logging.getLogger("eap.api").warning('{"event":"compaction.background_failed"}')

        task = asyncio.create_task(run_compaction(), name=f"eap-compact-{session_id[:8]}")
        self.compaction_tasks.add(task)
        task.add_done_callback(self.compaction_tasks.discard)

    async def close(self) -> None:
        self.stopping = True
        if self.expiry_task:
            self.expiry_task.cancel()
            await asyncio.gather(self.expiry_task, return_exceptions=True)
        if self.compaction_tasks:
            pending_compactions = list(self.compaction_tasks)
            for task in pending_compactions:
                task.cancel()
            await asyncio.gather(*pending_compactions, return_exceptions=True)
        await self.memories.aclose()
        if self.process_role == "worker":
            run_ids = list(self.tasks)
            tasks = list(self.tasks.values())
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            for run_id in run_ids:
                await self.runs.finish(run_id, "interrupted", "worker_restarted")
        if self.owner:
            await self.owner.execute("SELECT pg_advisory_unlock(694230116)")
            await self.store.pool.putconn(self.owner)
            self.owner = None
        await self.workspace.aclose()


def require_manager(value: object) -> RunManager:
    if not isinstance(value, RunManager):
        raise StoreError("chat_not_ready", 503)
    return value
