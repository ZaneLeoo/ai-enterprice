"""Independent MES simulator with tenant-scoped data and idempotent updates."""

import os
from typing import Any

from mcp.server.mcpserver import MCPServer
from psycopg import AsyncConnection
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from starlette.requests import Request
from starlette.responses import JSONResponse

from eap_api.config import get_settings
from eap_api.tool_hash import args_digest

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


@server.tool()
def mes_get_work_order(work_order_id: str, tenant_id: str, user_id: str) -> dict[str, Any]:
    """查询模拟 MES 工单和当前进度。"""
    if tenant_id != "demo-enterprise" or not user_id:
        return {"error": "scope_denied"}
    return WORK_ORDERS.get(work_order_id, {"error": "work_order_not_found", "source": "Mock MES"})


@server.tool()
async def mes_update_work_order_note(
    work_order_id: str,
    note: str,
    tenant_id: str,
    user_id: str,
    idempotency_key: str,
) -> dict[str, Any]:
    """更新模拟 MES 工单备注。只修改模拟数据，不代表真实企业写入。"""
    if tenant_id != "demo-enterprise" or not user_id or work_order_id not in WORK_ORDERS:
        return {"error": "scope_denied"}
    if not note.strip() or len(note) > 500:
        return {"error": "invalid_note"}
    fingerprint = args_digest({"work_order_id": work_order_id, "note": note})
    url = (
        get_settings()
        .database_url.get_secret_value()
        .replace("postgresql+psycopg://", "postgresql://", 1)
    )
    async with await AsyncConnection[dict[str, Any]].connect(url, row_factory=dict_row) as conn:
        await conn.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended(%s,0))",
            (f"mock-note:{tenant_id}:{idempotency_key}",),
        )
        receipt = await (
            await conn.execute(
                "SELECT args_hash,result FROM mock_mes_write_receipts WHERE tenant_id=%s AND execution_key=%s",
                (tenant_id, idempotency_key),
            )
        ).fetchone()
        if receipt:
            return (
                receipt["result"]
                if receipt["args_hash"] == fingerprint
                else {"error": "idempotency_conflict"}
            )
        result: dict[str, Any] = {
            "work_order_id": work_order_id,
            "status": "updated",
            "note": note,
            "source": "Mock MES",
        }
        await conn.execute(
            "INSERT INTO mock_mes_notes(tenant_id,work_order_id,note) VALUES(%s,%s,%s) "
            "ON CONFLICT(tenant_id,work_order_id) DO UPDATE SET note=EXCLUDED.note,updated_at=now()",
            (tenant_id, work_order_id, note),
        )
        await conn.execute(
            "INSERT INTO mock_mes_write_receipts(tenant_id,execution_key,args_hash,result) VALUES(%s,%s,%s,%s)",
            (tenant_id, idempotency_key, fingerprint, Jsonb(result)),
        )
        return result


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
