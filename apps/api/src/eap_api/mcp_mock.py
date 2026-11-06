"""Independent read-only MES simulator using the real MCP protocol."""

import os
from typing import Any

from mcp.server.mcpserver import MCPServer
from mcp.types import ToolAnnotations
from starlette.requests import Request
from starlette.responses import JSONResponse

server: MCPServer[Any] = MCPServer("EAP Mock MES", log_level="WARNING")
WORK_ORDERS = {
    "WO-20261106-001": {
        "work_order_id": "WO-20261106-001",
        "product": "精密轴承 A型",
        "status": "生产中",
        "quantity": 500,
        "completed": 320,
        "progress_percent": 64,
        "line": "A-02",
        "expected_finish": "2026-11-07 18:00",
        "source": "Mock MES",
    },
    "WO-20261106-002": {
        "work_order_id": "WO-20261106-002",
        "product": "齿轮组件 B型",
        "status": "待排产",
        "quantity": 200,
        "completed": 0,
        "progress_percent": 0,
        "line": "B-01",
        "expected_finish": "2026-11-09 18:00",
        "source": "Mock MES",
    },
}


@server.tool(annotations=ToolAnnotations(read_only_hint=True, destructive_hint=False))
def mes_get_work_order(work_order_id: str, tenant_id: str, user_id: str) -> dict[str, Any]:
    """查询模拟 MES 工单和当前进度，只读。"""
    if tenant_id != "demo-enterprise" or user_id != "demo-user":
        return {"error": "scope_denied"}
    return WORK_ORDERS.get(work_order_id, {"error": "work_order_not_found", "source": "Mock MES"})


@server.custom_route("/healthz", methods=["GET"])
async def health(_request: Request) -> JSONResponse:
    return JSONResponse({"status": "ok", "service": "mcp-mock"})


if __name__ == "__main__":
    server.run(
        "streamable-http",
        host=os.getenv("MCP_HOST", "127.0.0.1"),
        port=int(os.getenv("MCP_PORT", "8010")),
        stateless_http=True,
        json_response=True,
    )
