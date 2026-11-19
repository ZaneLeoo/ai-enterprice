"""Application factory and safe error handling."""

import json
import logging
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from time import perf_counter
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException
from starlette.middleware.base import RequestResponseEndpoint
from starlette.responses import JSONResponse, Response

from eap_api.admin_auth import ADMIN_PATH, AdminAuth
from eap_api.admin_auth import protected as admin_router
from eap_api.admin_auth import router as auth_router
from eap_api.agent_public_routes import router as public_agents_router
from eap_api.agent_routes import router as agent_router
from eap_api.agent_runtime import AgentRunError, AgentRuntime
from eap_api.artifact_routes import router as artifact_router
from eap_api.audit import append_audit
from eap_api.audit import router as audit_router
from eap_api.config import Settings, get_settings
from eap_api.control_agents import router as agents_router
from eap_api.control_errors import ControlError
from eap_api.control_mcp import router as mcp_router
from eap_api.control_mcp import seed_knowledge_server, seed_mock_server
from eap_api.control_models import router as models_router
from eap_api.control_skills import router as skills_router
from eap_api.control_tools import router as tools_router
from eap_api.control_tools import seed_builtin_tools
from eap_api.control_ui_components import router as ui_components_router
from eap_api.control_ui_components import seed_ui_components
from eap_api.identity_admin import router as identity_admin_router
from eap_api.identity_auth import router as user_auth_router
from eap_api.knowledge_base import recover_document_uploads
from eap_api.knowledge_base import router as knowledge_base_router
from eap_api.knowledge_index import IndexWorker
from eap_api.knowledge_index import router as knowledge_index_router
from eap_api.knowledge_permissions import public_router as knowledge_public_router
from eap_api.knowledge_retrieval import router as knowledge_retrieval_router
from eap_api.knowledge_workflow import router as knowledge_workflow_router
from eap_api.model_config import ModelConfigurationError
from eap_api.quotas import router as quotas_router
from eap_api.request_context import request_id_context, trace_id_context
from eap_api.resource_public_routes import skill_router, tool_router
from eap_api.routes import router
from eap_api.run_manager import RunManager
from eap_api.run_routes import router as run_router
from eap_api.schemas import ErrorDetail, ErrorResponse
from eap_api.session_routes import router as session_router
from eap_api.store import ChatStore, StoreError
from eap_api.usage import admin_router as usage_admin_router
from eap_api.usage import public_router as usage_public_router

logger = logging.getLogger("eap.api")
if not logger.handlers:
    handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter("%(message)s"))
    logger.addHandler(handler)
logger.setLevel(logging.INFO)
logger.propagate = False


def error_response(status: int, code: str, message: str) -> JSONResponse:
    payload = ErrorResponse(
        error=ErrorDetail(
            code=code,
            message=message,
            request_id=request_id_context.get(),
            trace_id=trace_id_context.get() or request_id_context.get(),
        )
    )
    return JSONResponse(status_code=status, content=payload.model_dump())


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncGenerator[None]:
        store: ChatStore | None = None
        manager: RunManager | None = None
        index_worker: IndexWorker | None = None
        try:
            if settings.chat_enabled and settings.environment != "prod":
                store = ChatStore(settings.database_url.get_secret_value())
                await store.open()
                app.state.chat_store = store
                manager = RunManager(store, settings)
                await manager.open()
                await recover_document_uploads(store)
                index_worker = IndexWorker(store, settings)
                await index_worker.open()
                app.state.index_worker = index_worker
                await seed_builtin_tools(store)
                await seed_ui_components(store)
                await seed_mock_server(store, settings)
                await seed_knowledge_server(store, settings)
                await manager.artifacts.open()
                app.state.artifacts = manager.artifacts
                app.state.run_manager = manager
            yield
        finally:
            if manager is not None:
                await manager.artifacts.close()
            if index_worker is not None:
                await index_worker.close()
            if manager is not None:
                await manager.close()
            runtime: AgentRuntime | None = getattr(app.state, "agent_runtime", None)
            if runtime is not None:
                await runtime.aclose()
            if store is not None:
                await store.close()

    app = FastAPI(
        title="EAP API",
        version="0.1.0",
        debug=False,
        lifespan=lifespan,
        docs_url="/docs" if settings.environment != "prod" else None,
        redoc_url=None,
        openapi_url="/openapi.json" if settings.environment != "prod" else None,
        responses={
            400: {"model": ErrorResponse},
            401: {"model": ErrorResponse},
            403: {"model": ErrorResponse},
            404: {"model": ErrorResponse},
            409: {"model": ErrorResponse},
            422: {"model": ErrorResponse},
            429: {"model": ErrorResponse},
            500: {"model": ErrorResponse},
            503: {"model": ErrorResponse},
        },
    )
    app.state.settings = settings
    app.state.admin_auth = AdminAuth(settings)

    @app.middleware("http")
    async def request_log(request: Request, call_next: RequestResponseEndpoint) -> Response:
        request_id = str(uuid4())
        context_token = request_id_context.set(request_id)
        started = perf_counter()
        try:
            response = await call_next(request)
        except Exception:  # noqa: BLE001 -- HTTP boundary must sanitize unexpected failures.
            # Do not log exception strings: they may contain credentials or user input.
            response = error_response(500, "internal_error", "服务暂时不可用")
        response.headers["X-Request-ID"] = request_id
        store = getattr(request.app.state, "chat_store", None)
        principal = getattr(request.state, "principal", None)
        is_config_write = (
            request.url.path.startswith(ADMIN_PATH + "/")
            and request.method in {"POST", "PUT", "PATCH", "DELETE"}
            and getattr(request.state, "admin_username", None) is not None
        )
        if store is not None and (is_config_write or response.status_code == 403):
            async with store.pool.connection() as conn:
                await append_audit(
                    conn,
                    tenant_id=principal.identity.tenant_id
                    if principal
                    else settings.identity_tenant_id,
                    user_id=principal.identity.user_id if principal else None,
                    actor_name=principal.username
                    if principal
                    else getattr(request.state, "admin_username", None),
                    request_id=request_id,
                    action="permission.denied"
                    if response.status_code == 403
                    else "configuration.changed",
                    resource_type="http",
                    resource_id=request.url.path[:300],
                    data={"status": str(response.status_code)},
                )
        request_id_context.reset(context_token)
        if request.url.path.startswith((ADMIN_PATH, "/api/v1/artifacts")):
            response.headers["Cache-Control"] = "no-store"
        logger.info(
            json.dumps(
                {
                    "event": "http.request",
                    "request_id": request_id,
                    "method": request.method,
                    "status": response.status_code,
                    "duration_ms": round((perf_counter() - started) * 1000, 2),
                }
            )
        )
        return response

    @app.exception_handler(HTTPException)
    async def http_error(_request: Request, exc: HTTPException) -> JSONResponse:
        code = "not_found" if exc.status_code == 404 else "http_error"
        message = "请求的资源不存在" if exc.status_code == 404 else "请求无法完成"
        response = error_response(exc.status_code, code, message)
        if exc.headers:
            response.headers.update(exc.headers)
        return response

    @app.exception_handler(RequestValidationError)
    async def validation_error(_request: Request, _exc: RequestValidationError) -> JSONResponse:
        return error_response(422, "validation_error", "请求参数不符合接口要求")

    @app.exception_handler(ModelConfigurationError)
    async def model_configuration_error(
        _request: Request, _exc: ModelConfigurationError
    ) -> JSONResponse:
        return error_response(503, "model_not_configured", "模型尚未配置或配置无效")

    @app.exception_handler(AgentRunError)
    async def agent_error(_request: Request, exc: AgentRunError) -> JSONResponse:
        errors = {
            "agent_timeout": (504, "本次运行超时"),
            "agent_step_limit": (422, "本次运行达到执行步数限制"),
            "model_unavailable": (502, "模型服务暂时不可用"),
            "empty_response": (502, "模型未返回有效回复"),
            "output_limit": (502, "模型已达到输出上限，回复不完整"),
        }
        status, message = errors[exc.code]
        return error_response(status, exc.code, message)

    @app.exception_handler(StoreError)
    async def store_error(_request: Request, exc: StoreError) -> JSONResponse:
        return error_response(exc.status, exc.code, "请求无法完成，请检查会话或运行状态")

    @app.exception_handler(ControlError)
    async def control_error(request: Request, exc: ControlError) -> JSONResponse:
        response = error_response(exc.status, exc.code, exc.message)
        payload = json.loads(bytes(response.body))
        for field in ("quota_scope", "quota_metric", "retry_after_seconds"):
            if field in exc.details:
                payload["error"][field] = exc.details[field]
        response = JSONResponse(status_code=exc.status, content=payload)
        if "retry_after_seconds" in exc.details:
            response.headers["Retry-After"] = str(exc.details["retry_after_seconds"])
        principal = getattr(request.state, "principal", None)
        store = getattr(request.app.state, "chat_store", None)
        if principal and store and exc.code in {"quota_exceeded", "rate_limited"}:
            async with store.pool.connection() as conn:
                await append_audit(
                    conn,
                    tenant_id=principal.identity.tenant_id,
                    user_id=principal.identity.user_id,
                    action="quota.exceeded" if exc.code == "quota_exceeded" else "rate.limited",
                    data={"error_code": exc.code, **exc.details},
                )
        return response

    app.include_router(router)
    app.include_router(public_agents_router)
    app.include_router(tool_router)
    app.include_router(skill_router)
    app.include_router(knowledge_public_router)
    if settings.environment != "prod":
        app.include_router(user_auth_router)
        app.include_router(auth_router)
        app.include_router(admin_router)
        app.include_router(identity_admin_router)
        app.include_router(knowledge_base_router)
        app.include_router(knowledge_workflow_router)
        app.include_router(knowledge_index_router)
        app.include_router(knowledge_retrieval_router)
        app.include_router(models_router)
        app.include_router(ui_components_router)
        app.include_router(usage_admin_router)
        app.include_router(audit_router)
        app.include_router(quotas_router)
        app.include_router(usage_public_router)
        app.include_router(agents_router)
        app.include_router(skills_router)
        app.include_router(tools_router)
        app.include_router(mcp_router)
        if not settings.chat_enabled:
            app.include_router(agent_router)
        app.include_router(session_router)
        app.include_router(run_router)
        app.include_router(artifact_router)
    return app
