"""User-scoped chat project folders with optional custom instructions."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal, cast
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, field_validator

from eap_api.control_db import fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.store import ChatStore, Identity

MAX_PROJECTS_PER_USER = 50
MAX_PROJECT_INSTRUCTIONS_CHARS = 8_000

ProjectIcon = Literal[
    "folder",
    "briefcase",
    "code",
    "chart",
    "book",
    "rocket",
    "shield",
    "sparkles",
    "write",
    "croissant",
    "computer",
    "terminal",
    "robot",
    "coin",
    "herb",
    "graduation",
    "lab",
    "joystick",
    "search",
    "verified",
    "money",
    "rainbow",
    "news",
    "lightning",
    "trophy",
    "target",
    "heart",
    "globe",
    "camera",
    "music",
    "coffee",
    "lightbulb",
]
ProjectColor = Literal["blue", "emerald", "amber", "violet", "rose", "slate"]

VALID_PROJECT_ICONS = frozenset(
    {
        "folder",
        "briefcase",
        "code",
        "chart",
        "book",
        "rocket",
        "shield",
        "sparkles",
        "write",
        "croissant",
        "computer",
        "terminal",
        "robot",
        "coin",
        "herb",
        "graduation",
        "lab",
        "joystick",
        "search",
        "verified",
        "money",
        "rainbow",
        "news",
        "lightning",
        "trophy",
        "target",
        "heart",
        "globe",
        "camera",
        "music",
        "coffee",
        "lightbulb",
    }
)
VALID_PROJECT_COLORS = frozenset({"blue", "emerald", "amber", "violet", "rose", "slate"})


class ChatProjectView(BaseModel):
    id: str
    name: str
    description: str = ""
    instructions: str = ""
    icon: ProjectIcon = "folder"
    color: ProjectColor = "blue"
    session_count: int = Field(default=0, ge=0)
    created_at: datetime
    updated_at: datetime


class ChatProjectCreateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=60)
    description: str = Field(default="", max_length=300)
    instructions: str = Field(default="", max_length=MAX_PROJECT_INSTRUCTIONS_CHARS)
    icon: ProjectIcon = "folder"
    color: ProjectColor = "blue"

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("项目名称不能为空")
        return trimmed


class ChatProjectUpdateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=60)
    description: str | None = Field(default=None, max_length=300)
    instructions: str | None = Field(default=None, max_length=MAX_PROJECT_INSTRUCTIONS_CHARS)
    icon: ProjectIcon | None = None
    color: ProjectColor | None = None

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("项目名称不能为空")
        return trimmed


def project_view(row: dict[str, Any]) -> ChatProjectView:
    raw_icon = str(row.get("icon") or "folder")
    raw_color = str(row.get("color") or "blue")
    icon: ProjectIcon = cast(ProjectIcon, raw_icon) if raw_icon in VALID_PROJECT_ICONS else "folder"
    color: ProjectColor = (
        cast(ProjectColor, raw_color) if raw_color in VALID_PROJECT_COLORS else "blue"
    )
    return ChatProjectView(
        id=str(row["id"]),
        name=str(row["name"]),
        description=str(row.get("description") or ""),
        instructions=str(row.get("instructions") or ""),
        icon=icon,
        color=color,
        session_count=int(row.get("session_count") or 0),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def format_project_instructions_for_system_prompt(project: dict[str, Any] | None) -> str:
    if not project:
        return ""
    instructions = str(project.get("instructions") or "").strip()
    if not instructions:
        return ""
    name = str(project.get("name") or "未命名项目").strip()
    clipped = instructions[:MAX_PROJECT_INSTRUCTIONS_CHARS]
    return (
        f"\n【当前项目专属指令（所属项目：{name}，请在本项目所有对话中优先遵循以下规则与背景）】\n"
        f"{clipped}\n"
    )


class ProjectService:
    def __init__(self, store: ChatStore) -> None:
        self.store = store

    async def list(self, identity: Identity) -> list[ChatProjectView]:
        async with self.store.pool.connection() as conn:
            rows = await fetch_all(
                conn,
                """
                SELECT p.*,
                       COUNT(s.id) FILTER (WHERE s.archived_at IS NULL) AS session_count
                FROM chat_projects p
                LEFT JOIN chat_sessions s
                  ON s.project_id = p.id
                 AND s.tenant_id = p.tenant_id
                 AND s.user_id = p.user_id
                WHERE p.tenant_id = %s AND p.user_id = %s
                GROUP BY p.id
                ORDER BY p.updated_at DESC, p.created_at DESC
                LIMIT %s
                """,
                (identity.tenant_id, identity.user_id, MAX_PROJECTS_PER_USER),
            )
        return [project_view(row) for row in rows]

    async def get(self, project_id: str, identity: Identity) -> ChatProjectView:
        async with self.store.pool.connection() as conn:
            row = await fetch_one(
                conn,
                """
                SELECT p.*,
                       COUNT(s.id) FILTER (WHERE s.archived_at IS NULL) AS session_count
                FROM chat_projects p
                LEFT JOIN chat_sessions s
                  ON s.project_id = p.id
                 AND s.tenant_id = p.tenant_id
                 AND s.user_id = p.user_id
                WHERE p.id = %s AND p.tenant_id = %s AND p.user_id = %s
                GROUP BY p.id
                """,
                (project_id, identity.tenant_id, identity.user_id),
            )
        if row is None:
            raise ControlError(404, "project_not_found", "项目不存在或无权访问。")
        return project_view(row)

    async def create(self, identity: Identity, payload: ChatProjectCreateInput) -> ChatProjectView:
        async with self.store.pool.connection() as conn, conn.transaction():
            existing = await fetch_one(
                conn,
                "SELECT COUNT(*) AS cnt FROM chat_projects WHERE tenant_id=%s AND user_id=%s",
                (identity.tenant_id, identity.user_id),
            )
            if existing is not None and int(existing["cnt"]) >= MAX_PROJECTS_PER_USER:
                raise ControlError(
                    422,
                    "project_limit_exceeded",
                    f"个人最多可创建 {MAX_PROJECTS_PER_USER} 个项目，请先清理不再使用的项目。",
                )
            project_id = str(uuid4())
            cur = await conn.execute(
                """
                INSERT INTO chat_projects(
                    id, tenant_id, user_id, name, description, instructions, icon, color
                )
                VALUES(%s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING *
                """,
                (
                    project_id,
                    identity.tenant_id,
                    identity.user_id,
                    payload.name,
                    payload.description.strip(),
                    payload.instructions.strip(),
                    payload.icon,
                    payload.color,
                ),
            )
            row = await cur.fetchone()
            assert row is not None
        return project_view({**row, "session_count": 0})

    async def update(
        self, project_id: str, identity: Identity, payload: ChatProjectUpdateInput
    ) -> ChatProjectView:
        fields = payload.model_fields_set
        async with self.store.pool.connection() as conn, conn.transaction():
            current = await fetch_one(
                conn,
                "SELECT * FROM chat_projects WHERE id=%s AND tenant_id=%s AND user_id=%s FOR UPDATE",
                (project_id, identity.tenant_id, identity.user_id),
            )
            if current is None:
                raise ControlError(404, "project_not_found", "项目不存在或无权访问。")
            name = (
                payload.name if "name" in fields and payload.name is not None else current["name"]
            )
            description = (
                payload.description.strip()
                if "description" in fields and payload.description is not None
                else current["description"]
            )
            instructions = (
                payload.instructions.strip()
                if "instructions" in fields and payload.instructions is not None
                else current["instructions"]
            )
            icon = (
                payload.icon if "icon" in fields and payload.icon is not None else current["icon"]
            )
            color = (
                payload.color
                if "color" in fields and payload.color is not None
                else current["color"]
            )
            await conn.execute(
                """
                UPDATE chat_projects
                SET name=%s, description=%s, instructions=%s, icon=%s, color=%s, updated_at=now()
                WHERE id=%s AND tenant_id=%s AND user_id=%s
                """,
                (
                    name,
                    description,
                    instructions,
                    icon,
                    color,
                    project_id,
                    identity.tenant_id,
                    identity.user_id,
                ),
            )
        return await self.get(project_id, identity)

    async def delete(self, project_id: str, identity: Identity) -> None:
        """Delete the project folder while safely retaining all member chats in regular history."""
        async with self.store.pool.connection() as conn, conn.transaction():
            current = await fetch_one(
                conn,
                "SELECT id FROM chat_projects WHERE id=%s AND tenant_id=%s AND user_id=%s FOR UPDATE",
                (project_id, identity.tenant_id, identity.user_id),
            )
            if current is None:
                raise ControlError(404, "project_not_found", "项目不存在或无权访问。")
            await conn.execute(
                "UPDATE chat_sessions SET project_id=NULL "
                "WHERE project_id=%s AND tenant_id=%s AND user_id=%s",
                (project_id, identity.tenant_id, identity.user_id),
            )
            await conn.execute(
                "DELETE FROM chat_projects WHERE id=%s AND tenant_id=%s AND user_id=%s",
                (project_id, identity.tenant_id, identity.user_id),
            )

    async def for_session(self, session_id: str, identity: Identity) -> dict[str, Any] | None:
        """Fetch owning project record (for injecting project instructions into RunManager)."""
        async with self.store.pool.connection() as conn:
            return await fetch_one(
                conn,
                """
                SELECT p.id, p.name, p.instructions
                FROM chat_sessions s
                JOIN chat_projects p
                  ON p.id = s.project_id
                 AND p.tenant_id = s.tenant_id
                 AND p.user_id = s.user_id
                WHERE s.id = %s AND s.tenant_id = %s AND s.user_id = %s
                """,
                (session_id, identity.tenant_id, identity.user_id),
            )
