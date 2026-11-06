"""MCP discovery and calls; endpoint and scope are server-owned, never model inputs."""

import asyncio
import json
from typing import Any

from langchain_core.tools import BaseTool, StructuredTool
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from mcp.types import TextContent
from pydantic import BaseModel, Field


class WorkOrderInput(BaseModel):
    work_order_id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9-]+$")


async def discover(url: str) -> dict[str, dict[str, Any]]:
    async with asyncio.timeout(15):
        async with streamable_http_client(url) as streams, ClientSession(*streams) as session:
            await session.initialize()
            result = await session.list_tools()
            return {item.name: item.input_schema for item in result.tools}


async def call_work_order(url: str, work_order_id: str) -> str:
    async with asyncio.timeout(15):
        async with streamable_http_client(url) as streams, ClientSession(*streams) as session:
            await session.initialize()
            result = await session.call_tool(
                "mes_get_work_order",
                {
                    "work_order_id": work_order_id,
                    "tenant_id": "demo-enterprise",
                    "user_id": "demo-user",
                },
            )
            if result.is_error:
                return json.dumps({"error": "mcp_tool_failed"})
            text = "\n".join(item.text for item in result.content if isinstance(item, TextContent))
            if len(text) > 12000:
                return json.dumps({"error": "mcp_result_too_large"})
            return text


async def mcp_tools(url: str) -> list[BaseTool]:
    schemas = await discover(url)
    schema = schemas.get("mes_get_work_order", {})
    if set(schema.get("required", [])) != {"work_order_id", "tenant_id", "user_id"}:
        raise ValueError("MCP tool schema does not match the approved read-only contract")

    async def lookup(work_order_id: str) -> str:
        return await call_work_order(url, work_order_id)

    return [
        StructuredTool.from_function(
            name="mes_get_work_order",
            description="查询 Mock MES 模拟工单详情、完成数量和进度。演示工单 WO-20261106-001、WO-20261106-002。只读，结果必须说明来自模拟数据。",
            coroutine=lookup,
            args_schema=WorkOrderInput,
        )
    ]
