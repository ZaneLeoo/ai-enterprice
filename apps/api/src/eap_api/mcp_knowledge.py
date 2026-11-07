"""Independent, read-only MCP knowledge service; no model-supplied scope selectors."""

import os
from typing import Any

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations
from starlette.requests import Request
from starlette.responses import JSONResponse

from eap_api.config import get_settings
from eap_api.control_errors import ControlError
from eap_api.knowledge_context import run_scope
from eap_api.knowledge_retrieval import KnowledgeScope, SearchInput, search
from eap_api.store import ChatStore

server: MCPServer[Any] = MCPServer("EAP Knowledge", log_level="CRITICAL")


@server.tool(annotations=ToolAnnotations(read_only_hint=True, destructive_hint=False))
async def knowledge_search(query: str, context_token: str) -> dict[str, Any]:
    """检索当前 Agent 和用户获准访问的企业知识。返回来源标题、版本、片段和引用链接；无结果时明确报告资料不足。"""
    settings = get_settings()
    store = ChatStore(settings.database_url.get_secret_value())
    try:
        async with store.pool:

            async def load_scope() -> KnowledgeScope:
                return await run_scope(store, settings, context_token)

            result = await search(store, settings, SearchInput(query=query), load_scope)
            return result.model_dump(mode="json")
    except ControlError as error:
        raise ToolError(error.message) from None
    except Exception:  # noqa: BLE001 -- do not propagate SDK/database/provider errors.
        raise ToolError("知识检索暂时不可用。") from None


@server.custom_route("/healthz", methods=["GET"])
async def health(_request: Request) -> JSONResponse:
    return JSONResponse({"status": "ok", "service": "mcp-knowledge"})


if __name__ == "__main__":
    server.run(
        "streamable-http",
        host=os.getenv("MCP_HOST", "127.0.0.1"),
        port=8011,
        stateless_http=True,
        json_response=True,
    )
