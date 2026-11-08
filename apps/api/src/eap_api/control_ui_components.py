"""Code-published Generative UI registry; administrators configure policy only."""

import hashlib
import json
from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import Label
from eap_api.generative_ui import COMPONENT_ID, present_parameters
from eap_api.store import ChatStore

ComponentSource = Literal["assistant-ui", "eap"]


class ComponentManifest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    renderer_key: str = Field(min_length=1, max_length=120, pattern=r"^[a-z0-9][a-z0-9._-]*$")
    data_schema: dict[str, Any] = Field(default_factory=dict)
    interactive: bool = False
    source_package: str = Field(min_length=1, max_length=180)

    @property
    def fingerprint(self) -> str:
        encoded = json.dumps(
            self.model_dump(mode="json"), sort_keys=True, separators=(",", ":")
        ).encode()
        return hashlib.sha256(encoded).hexdigest()


class ComponentUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: Label
    description: str = Field(default="", max_length=500)
    enabled: bool


class ComponentView(ComponentUpdate):
    model_config = ConfigDict(extra="ignore")
    id: str
    name: str
    source: ComponentSource
    current_version: int | None
    updated_at: datetime


class ComponentVersion(BaseModel):
    component_id: str
    version: int
    manifest: ComponentManifest
    fingerprint: str
    created_at: datetime


router = APIRouter(
    prefix=f"{ADMIN_PATH}/ui-components",
    dependencies=[Depends(require_admin)],
    tags=["admin-ui-components"],
)


def missing_component() -> ControlError:
    return ControlError(404, "ui_component_not_found", "界面组件不存在。")


async def component_row(conn: Conn, component_id: str) -> ComponentView:
    row = await fetch_one(conn, "SELECT * FROM control_ui_components WHERE id=%s", (component_id,))
    if row is None:
        raise missing_component()
    return ComponentView.model_validate(row)


async def active_component(conn: Conn, component_id: str, version: int) -> ComponentVersion:
    component = await fetch_one(
        conn,
        "SELECT enabled,current_version FROM control_ui_components WHERE id=%s",
        (component_id,),
    )
    if component is None:
        raise missing_component()
    if not component["enabled"] or component["current_version"] != version:
        raise ControlError(409, "ui_component_unavailable", "界面组件版本不可用。")
    row = await fetch_one(
        conn,
        "SELECT * FROM control_ui_component_versions WHERE component_id=%s AND version=%s",
        (component_id, version),
    )
    if row is None:
        raise ControlError(409, "ui_component_unavailable", "界面组件版本不可用。")
    return ComponentVersion.model_validate(row)


async def list_component_versions(conn: Conn, component_id: str) -> list[ComponentVersion]:
    await component_row(conn, component_id)
    rows = await fetch_all(
        conn,
        "SELECT * FROM control_ui_component_versions WHERE component_id=%s ORDER BY version DESC",
        (component_id,),
    )
    return [ComponentVersion.model_validate(row) for row in rows]


@router.get("")
async def list_components(db: ControlDB) -> list[ComponentView]:
    async with db.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT * FROM control_ui_components ORDER BY source,display_name,id",
        )
    return [ComponentView.model_validate(row) for row in rows]


@router.get("/{component_id}/versions")
async def get_component_versions(component_id: str, db: ControlDB) -> list[ComponentVersion]:
    async with db.pool.connection() as conn:
        return await list_component_versions(conn, component_id)


@router.patch("/{component_id}")
async def update_component(
    component_id: str, payload: ComponentUpdate, db: ControlDB
) -> ComponentView:
    async with db.pool.connection() as conn, conn.transaction():
        current = await component_row(conn, component_id)
        if payload.enabled and current.current_version is None:
            raise ControlError(409, "ui_component_unavailable", "组件尚未发布可用版本。")
        row = await fetch_one(
            conn,
            "UPDATE control_ui_components SET display_name=%s,description=%s,enabled=%s,updated_at=now() "
            "WHERE id=%s RETURNING *",
            (payload.display_name, payload.description, payload.enabled, component_id),
        )
        assert row is not None
        return ComponentView.model_validate(row)


COMPONENT_SEEDS: tuple[tuple[str, str, str, str, str, ComponentManifest], ...] = (
    (
        COMPONENT_ID,
        "generative_ui",
        "Generative UI Vocabulary",
        "assistant-ui",
        "assistant-ui 官方 Generative UI 组件词表（支持 Chart 折线/柱状/面积图、Table、Fact、Card、Timeline、Steps、Tabs 等组合展示）。",
        ComponentManifest(
            renderer_key="assistant-ui.generative-ui",
            source_package="@assistant-ui/generative-ui",
            interactive=False,
            data_schema=present_parameters(),
        ),
    ),
    (
        "assistant-ui:spec-sheet",
        "spec_sheet",
        "Spec Sheet",
        "assistant-ui",
        "官方结构化字段展示组件。",
        ComponentManifest(
            renderer_key="assistant-ui.spec-sheet",
            source_package="@assistant-ui/react",
            data_schema={"type": "object", "additionalProperties": True},
        ),
    ),
    (
        "assistant-ui:data-table",
        "data_table",
        "Data Table",
        "assistant-ui",
        "官方表格数据展示组件。",
        ComponentManifest(
            renderer_key="assistant-ui.data-table",
            source_package="@assistant-ui/react",
            data_schema={"type": "array", "items": {"type": "object"}},
        ),
    ),
    (
        "assistant-ui:timeline",
        "timeline",
        "Timeline",
        "assistant-ui",
        "官方时间线展示组件。",
        ComponentManifest(
            renderer_key="assistant-ui.timeline",
            source_package="@assistant-ui/react",
            data_schema={"type": "array", "items": {"type": "object"}},
        ),
    ),
    (
        "assistant-ui:job-progress",
        "job_progress",
        "Job Progress",
        "assistant-ui",
        "官方任务进度展示组件。",
        ComponentManifest(
            renderer_key="assistant-ui.job-progress",
            source_package="@assistant-ui/react",
            data_schema={"type": "object", "properties": {"percent": {"type": "number"}}},
        ),
    ),
    (
        "eap:work-order-card",
        "work_order_card",
        "工单卡片",
        "eap",
        "EAP 工单进度结构化展示组件，渲染器随代码发布。",
        ComponentManifest(
            renderer_key="eap.work-order-card",
            source_package="@eap/ui-components",
            data_schema={
                "type": "object",
                "required": ["work_order_id", "status"],
                "properties": {
                    "work_order_id": {"type": "string"},
                    "status": {"type": "string"},
                    "product": {"type": "string"},
                    "quantity": {"type": "number"},
                    "completed": {"type": "number"},
                    "progress_percent": {"type": "number", "minimum": 0, "maximum": 100},
                    "line": {"type": "string"},
                    "expected_finish": {"type": "string"},
                    "source": {"type": "string"},
                },
            },
        ),
    ),
)


async def seed_ui_components(store: ChatStore) -> None:
    async with store.pool.connection() as conn, conn.transaction():
        for component_id, name, display_name, source, description, manifest in COMPONENT_SEEDS:
            await conn.execute(
                "INSERT INTO control_ui_components(id,name,display_name,source,description,enabled) "
                "VALUES(%s,%s,%s,%s,%s,true) ON CONFLICT(id) DO NOTHING",
                (component_id, name, display_name, source, description),
            )
            row = await fetch_one(
                conn,
                "SELECT revision_seq FROM control_ui_components WHERE id=%s FOR UPDATE",
                (component_id,),
            )
            assert row is not None
            latest = int(row["revision_seq"])
            if latest:
                existing = await fetch_one(
                    conn,
                    "SELECT fingerprint FROM control_ui_component_versions WHERE component_id=%s AND version=%s",
                    (component_id, latest),
                )
                if existing and existing["fingerprint"] == manifest.fingerprint:
                    continue
            version = latest + 1
            await conn.execute(
                "INSERT INTO control_ui_component_versions(component_id,version,manifest,fingerprint) "
                "VALUES(%s,%s,%s,%s)",
                (
                    component_id,
                    version,
                    Jsonb(manifest.model_dump(mode="json")),
                    manifest.fingerprint,
                ),
            )
            await conn.execute(
                "UPDATE control_ui_components SET revision_seq=%s,current_version=%s,updated_at=now() WHERE id=%s",
                (version, version, component_id),
            )


__all__ = [
    "ComponentManifest",
    "ComponentVersion",
    "ComponentView",
    "active_component",
    "router",
    "seed_ui_components",
]
