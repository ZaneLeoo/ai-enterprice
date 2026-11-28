"""Versioned tool inventory. Only code and MCP discovery can add identities."""

import hashlib
import json
from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends
from jsonschema import Draft202012Validator
from langchain_core.tools import BaseTool
from psycopg import sql
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.confirmation_contract import (
    TOOL_NAME as CONFIRMATION_TOOL_NAME,
)
from eap_api.confirmation_contract import (
    ConfirmActionResult,
)
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import Label
from eap_api.interaction_contract import INTERACTION_NAMES, QuestionResult, TodoListInput
from eap_api.pagination import CatalogQueryDep, PageView, catalog_list
from eap_api.store import ChatStore
from eap_api.tools import builtin_tools
from eap_api.workspace import WORKSPACE_TOOL_LABELS

router = APIRouter(
    prefix=f"{ADMIN_PATH}/tools", dependencies=[Depends(require_admin)], tags=["admin-tools"]
)


class VersionRef(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    id: str = Field(min_length=1, max_length=220)
    version: int = Field(ge=1)


class ToolSpec(BaseModel):
    description: str
    input_schema: dict[str, Any]
    output_schema: dict[str, Any] | None = None
    annotations: dict[str, bool] | None = None
    contract: str

    @property
    def write_hint(self) -> bool:
        if not self.annotations:
            return False
        return (
            self.annotations.get("read_only_hint") is False
            or self.annotations.get("destructive_hint") is True
        )

    def normalized_dump(self) -> dict[str, Any]:
        data = self.model_dump(mode="json")
        if data.get("annotations") is None:
            data.pop("annotations", None)
        return data

    @property
    def fingerprint(self) -> str:
        encoded = json.dumps(self.normalized_dump(), sort_keys=True, separators=(",", ":")).encode()
        return hashlib.sha256(encoded).hexdigest()


class ToolUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: Label
    notes: str = Field(default="", max_length=500)
    enabled: bool
    icon: str | None = Field(default=None, max_length=80)
    requires_confirmation: bool | None = None


class ToolView(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str
    name: str
    display_name: Label
    notes: str = Field(default="", max_length=500)
    enabled: bool
    icon: str | None = Field(default=None, max_length=80)
    source: Literal["builtin", "mcp"]
    server_id: str | None
    current_version: int | None
    observed_version: int | None
    requires_confirmation: bool = False
    annotations: dict[str, bool] | None = None
    description: str = ""
    input_schema: dict[str, Any] = Field(default_factory=dict)
    updated_at: datetime


class ToolVersion(BaseModel):
    tool_id: str
    version: int
    spec: ToolSpec
    fingerprint: str
    created_at: datetime


async def tool_row(conn: Conn, tool_id: str) -> ToolView:
    row = await fetch_one(
        conn,
        """SELECT t.*,
            COALESCE(v.spec->>'description', '') AS description,
            COALESCE(v.spec->'input_schema', '{}'::jsonb) AS input_schema,
            v.spec->'annotations' AS annotations
        FROM control_tools t
        LEFT JOIN control_tool_versions v
          ON v.tool_id = t.id AND v.version = COALESCE(t.current_version, t.observed_version)
        WHERE t.id = %s""",
        (tool_id,),
    )
    if row is None:
        raise ControlError(404, "tool_not_found", "工具不存在。")
    return ToolView.model_validate(row)


async def tool_version(conn: Conn, tool_id: str, version: int) -> ToolVersion:
    row = await fetch_one(
        conn,
        "SELECT * FROM control_tool_versions WHERE tool_id=%s AND version=%s",
        (tool_id, version),
    )
    if row is None:
        raise ControlError(404, "tool_version_not_found", "工具版本不存在。")
    return ToolVersion.model_validate(row)


async def active_tool(conn: Conn, ref: VersionRef) -> tuple[ToolView, ToolVersion]:
    tool = await tool_row(conn, ref.id)
    if not tool.enabled:
        raise ControlError(409, "tool_disabled", f"工具 {tool.display_name} 已禁用。")
    if tool.current_version != ref.version or tool.observed_version != ref.version:
        raise ControlError(
            409,
            "tool_version_unavailable",
            f"工具 {tool.display_name} 的绑定版本不可用，请确认后重新绑定。",
        )
    version = await tool_version(conn, ref.id, ref.version)
    if tool.server_id is not None:
        server = await fetch_one(
            conn,
            "SELECT enabled,connection_version FROM control_mcp_servers WHERE id=%s",
            (tool.server_id,),
        )
        if server is None or not server["enabled"]:
            raise ControlError(
                409, "mcp_server_disabled", f"工具 {tool.display_name} 的 MCP Server 已禁用。"
            )
        if version.spec.contract != f"connection:{server['connection_version']}":
            raise ControlError(
                409, "tool_version_unavailable", "MCP 连接配置已变更，请重新发现并绑定。"
            )
    return tool, version


async def append_tool_version(conn: Conn, tool_id: str, version: int, spec: ToolSpec) -> None:
    await conn.execute(
        "INSERT INTO control_tool_versions(tool_id,version,spec,fingerprint) VALUES(%s,%s,%s,%s)",
        (tool_id, version, Jsonb(spec.normalized_dump()), spec.fingerprint),
    )


BUILTIN_LABELS = {
    "calculator": "计算器",
    "get_current_time": "当前时间",
    "present": "界面与图表展示",
    "present_business_data": "业务数据列表卡片",
    "present_business_detail": "业务单据详情卡片",
    "web_search": "网络搜索",
    "web_fetch": "网页读取",
    "create_document": "生成 Word 文档",
    "create_spreadsheet": "生成 Excel 表格",
    "create_presentation": "生成 PowerPoint 幻灯片",
    "run_python": "Python 数据分析沙箱",
    "ask_user_question": "向用户提问",
    "confirm_action": "业务单据确认",
    "write_todos": "更新任务清单",
    **WORKSPACE_TOOL_LABELS,
}
BUILTIN_ICONS: dict[str, str] = {
    "calculator": "Calculator",
    "get_current_time": "Clock",
    "present": "ChartColumn",
    "present_business_data": "Table2",
    "present_business_detail": "FileSearch",
    "web_search": "Search",
    "web_fetch": "Globe",
    "create_document": "FileText",
    "create_spreadsheet": "FileSpreadsheet",
    "create_presentation": "Presentation",
    "run_python": "CodeXml",
    "ask_user_question": "MessageCircleQuestion",
    "confirm_action": "FileCheck2",
    "write_todos": "ListTodo",
    "local_workspace": "FolderOpen",
    "workspace_list": "FolderOpen",
    "workspace_search": "FileSearch",
    "workspace_read": "FileCode",
    "workspace_edit": "FileCode",
    "workspace_write": "FileCode",
}
# Bump the corresponding contract when changing a tool's implementation.
BUILTIN_CONTRACTS = {
    "calculator": "code:1",
    "get_current_time": "code:1",
    "present": "code:1",
    "present_business_data": "code:business_data:2",
    "present_business_detail": "code:business_detail:1",
    "web_search": "code:1",
    "web_fetch": "code:1",
    "create_document": "artifact:1",
    "create_spreadsheet": "artifact:1",
    "create_presentation": "artifact:1",
    "run_python": "sandbox:1",
    "ask_user_question": "code:user_input:1",
    "confirm_action": "code:user_confirmation:3",
    "write_todos": "code:session_state:1",
    "local_workspace": "workspace:1",
}


def builtin_spec(tool: BaseTool) -> ToolSpec:
    if isinstance(tool.args_schema, dict):
        # Code-owned flat schemas can hide injected runtime arguments while
        # implementations perform their stricter validation at execution.
        input_schema = tool.args_schema
        Draft202012Validator.check_schema(input_schema)  # pyright: ignore[reportUnknownMemberType]
    else:
        schema = tool.get_input_schema()
        if not issubclass(schema, BaseModel):
            raise TypeError("Builtin tools must use Pydantic v2 or JSON input schemas")
        input_schema = schema.model_json_schema()
    return ToolSpec(
        description=tool.description,
        input_schema=input_schema,
        output_schema=(
            (TodoListInput if tool.name == "write_todos" else QuestionResult).model_json_schema()
            if tool.name in INTERACTION_NAMES
            else ConfirmActionResult.model_json_schema()
            if tool.name == CONFIRMATION_TOOL_NAME
            else None
        ),
        contract=BUILTIN_CONTRACTS[tool.name],
    )


async def seed_builtin_tools(store: ChatStore) -> None:
    async with store.pool.connection() as conn, conn.transaction():
        for tool in builtin_tools():
            tool_id = f"builtin:{tool.name}"
            spec = builtin_spec(tool)
            default_icon = BUILTIN_ICONS.get(tool.name)
            await conn.execute(
                "INSERT INTO control_tools(id,source,name,display_name,icon,enabled) VALUES(%s,'builtin',%s,%s,%s,true) "
                "ON CONFLICT(id) DO UPDATE SET icon = COALESCE(control_tools.icon, EXCLUDED.icon)",
                (tool_id, tool.name, BUILTIN_LABELS[tool.name], default_icon),
            )
            row = await fetch_one(
                conn, "SELECT revision_seq FROM control_tools WHERE id=%s FOR UPDATE", (tool_id,)
            )
            assert row is not None
            latest: int = row["revision_seq"]
            if (
                latest
                and (await tool_version(conn, tool_id, latest)).fingerprint == spec.fingerprint
            ):
                continue
            version = latest + 1
            await append_tool_version(conn, tool_id, version, spec)
            await conn.execute(
                "UPDATE control_tools SET revision_seq=%s,current_version=%s,observed_version=%s,updated_at=now() WHERE id=%s",
                (version, version, version, tool_id),
            )


@router.get("")
async def list_tools(
    db: ControlDB, query: CatalogQueryDep, source: Literal["builtin", "mcp"] | None = None
) -> list[ToolView] | PageView[ToolView]:
    async with db.pool.connection() as conn:
        return await catalog_list(
            conn,
            ToolView,
            query,
            select=sql.SQL("""SELECT t.*,
                COALESCE(v.spec->>'description', '') AS description,
                COALESCE(v.spec->'input_schema', '{}'::jsonb) AS input_schema,
                v.spec->'annotations' AS annotations
            FROM control_tools t
            LEFT JOIN control_tool_versions v
              ON v.tool_id = t.id AND v.version = COALESCE(t.current_version, t.observed_version)
            WHERE (%s::text IS NULL OR concat_ws(' ',t.display_name,t.name,t.notes,t.id,COALESCE(v.spec->>'description','')) ILIKE '%%'||%s::text||'%%')
            AND (%s::boolean IS NULL OR t.enabled=%s::boolean)
            AND (%s::text IS NULL OR t.source=%s::text)"""),
            params=(query.keyword, query.keyword, query.enabled, query.enabled, source, source),
            order=sql.SQL(" ORDER BY t.source,t.display_name,t.id"),
        )


@router.get("/{tool_id}")
async def get_tool(tool_id: str, db: ControlDB) -> ToolView:
    async with db.pool.connection() as conn:
        return await tool_row(conn, tool_id)


@router.patch("/{tool_id}")
async def update_tool(tool_id: str, payload: ToolUpdate, db: ControlDB) -> ToolView:
    async with db.pool.connection() as conn, conn.transaction():
        await conn.execute("SELECT id FROM control_tools WHERE id=%s FOR UPDATE", (tool_id,))
        tool = await tool_row(conn, tool_id)
        if payload.enabled and (
            tool.current_version is None or tool.current_version != tool.observed_version
        ):
            raise ControlError(409, "tool_pending_confirmation", "请先确认当前发现的工具版本。")
        next_icon = (
            ((payload.icon or "").strip() or None)
            if "icon" in payload.model_fields_set
            else tool.icon
        )
        next_requires_confirmation = (
            bool(payload.requires_confirmation)
            if "requires_confirmation" in payload.model_fields_set
            and payload.requires_confirmation is not None
            else tool.requires_confirmation
        )
        if tool.source == "builtin" and next_requires_confirmation:
            raise ControlError(
                422, "builtin_confirmation_unsupported", "内置工具不支持开启 MCP 写操作拦截开关。"
            )
        await conn.execute(
            "UPDATE control_tools SET display_name=%s,notes=%s,enabled=%s,icon=%s,"
            "requires_confirmation=%s,updated_at=now() WHERE id=%s",
            (
                payload.display_name,
                payload.notes,
                payload.enabled,
                next_icon,
                next_requires_confirmation,
                tool_id,
            ),
        )
        return await tool_row(conn, tool_id)


@router.get("/{tool_id}/versions")
async def list_versions(tool_id: str, db: ControlDB) -> list[ToolVersion]:
    async with db.pool.connection() as conn:
        await tool_row(conn, tool_id)
        rows = await fetch_all(
            conn,
            "SELECT * FROM control_tool_versions WHERE tool_id=%s ORDER BY version DESC",
            (tool_id,),
        )
    return [ToolVersion.model_validate(row) for row in rows]
