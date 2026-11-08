"""Server-owned tenant and business scope checks for MCP dispatch."""

import re
from typing import Any

from eap_api.control_errors import ControlError
from eap_api.mcp_catalog import MOCK_TOOL_ID
from eap_api.store import Identity

WORK_ORDER_ID = re.compile(r"^[A-Za-z0-9-]{1,64}$")


def check_mcp_scope(
    identity: Identity, tool_id: str, tool_name: str, arguments: dict[str, Any]
) -> None:
    """Reject model-supplied scope changes and unsupported business selectors."""
    if "tenant_id" in arguments and arguments["tenant_id"] != identity.tenant_id:
        raise ControlError(403, "mcp_scope_denied", "MCP 请求的租户范围与当前身份不一致。")
    if "user_id" in arguments and arguments["user_id"] != identity.user_id:
        raise ControlError(403, "mcp_scope_denied", "MCP 请求的用户范围与当前身份不一致。")
    if tool_id in {MOCK_TOOL_ID, "mcp:mock-mes:mes_update_work_order_note"}:
        if identity.tenant_id != "demo-enterprise":
            raise ControlError(403, "mcp_scope_denied", "当前租户不能访问 Mock MES 数据。")
        work_order_id = arguments.get("work_order_id")
        if not isinstance(work_order_id, str) or not WORK_ORDER_ID.fullmatch(work_order_id):
            raise ControlError(422, "mcp_scope_invalid", "工单标识不符合业务范围要求。")
    elif not tool_name:
        raise ControlError(409, "mcp_scope_invalid", "MCP 工具标识无效。")
