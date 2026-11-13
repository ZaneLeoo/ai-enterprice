"""Administrator catalog for versioned, text-only skills."""

from datetime import datetime
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, Form, UploadFile
from psycopg import sql
from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, TypeAdapter, ValidationError

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_tools import VersionRef, active_tool
from eap_api.pagination import CatalogQueryDep, PageView, catalog_list
from eap_api.skill_package import MAX_UPLOAD, SkillPackage, read_skill_package

router = APIRouter(
    prefix=f"{ADMIN_PATH}/skills", dependencies=[Depends(require_admin)], tags=["admin-skills"]
)


class SkillState(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


class SkillView(BaseModel):
    id: str
    name: str
    description: str
    enabled: bool
    current_version: int
    updated_at: datetime


class SkillRevision(BaseModel):
    skill_id: str
    version: int
    description: str
    content_hash: str
    tools: list[VersionRef]
    created_at: datetime


class SkillVersion(SkillRevision):
    name: str
    enabled: bool
    documents: dict[str, str]


def unknown_skill() -> ControlError:
    return ControlError(404, "skill_not_found", "Skill 不存在。")


async def skill_version(conn: Conn, skill_id: str, version: int) -> SkillVersion:
    row = await fetch_one(
        conn,
        "SELECT s.name,s.enabled,v.* FROM control_skill_versions v JOIN control_skills s ON s.id=v.skill_id "
        "WHERE v.skill_id=%s AND v.version=%s",
        (skill_id, version),
    )
    if row is None:
        raise ControlError(404, "skill_version_not_found", "Skill 版本不存在。")
    return SkillVersion.model_validate(row)


async def skill_row(conn: Conn, skill_id: str) -> SkillView:
    row = await fetch_one(
        conn,
        "SELECT s.*,v.description FROM control_skills s JOIN control_skill_versions v "
        "ON v.skill_id=s.id AND v.version=s.current_version WHERE s.id=%s",
        (skill_id,),
    )
    if row is None:
        raise unknown_skill()
    return SkillView.model_validate(row)


async def unpack(file: UploadFile) -> SkillPackage:
    try:
        return read_skill_package(await file.read(MAX_UPLOAD + 1))
    finally:
        await file.close()


ToolRefs = Annotated[str, Form(max_length=12000)]
_refs = TypeAdapter(list[VersionRef])


async def append_skill(
    conn: Conn, skill_id: str, version: int, package: SkillPackage, raw_tools: str
) -> None:
    try:
        refs = _refs.validate_json(raw_tools)
    except ValidationError:
        raise ControlError(422, "invalid_tool_refs", "工具引用必须包含 ID 和版本。") from None
    if len(refs) > 40 or len({ref.id for ref in refs}) != len(refs):
        raise ControlError(422, "invalid_tool_refs", "工具引用不能重复或超过 40 项。")
    for ref in refs:
        await active_tool(conn, ref)
    await conn.execute(
        "INSERT INTO control_skill_versions(skill_id,version,description,documents,content_hash,tools) "
        "VALUES(%s,%s,%s,%s,%s,%s)",
        (
            skill_id,
            version,
            package.description,
            Jsonb(package.documents),
            package.content_hash,
            Jsonb([ref.model_dump() for ref in refs]),
        ),
    )


@router.get("")
async def list_skills(
    db: ControlDB, query: CatalogQueryDep
) -> list[SkillView] | PageView[SkillView]:
    async with db.pool.connection() as conn:
        return await catalog_list(
            conn,
            SkillView,
            query,
            select=sql.SQL(
                "SELECT s.*,v.description FROM control_skills s JOIN control_skill_versions v "
                "ON v.skill_id=s.id AND v.version=s.current_version WHERE "
                "(%s::text IS NULL OR concat_ws(' ',s.name,v.description,s.id) ILIKE '%%'||%s::text||'%%') "
                "AND (%s::boolean IS NULL OR s.enabled=%s::boolean)"
            ),
            params=(query.keyword, query.keyword, query.enabled, query.enabled),
            order=sql.SQL(" ORDER BY s.name,s.id"),
        )


@router.post("", status_code=201)
async def upload_skill(db: ControlDB, file: UploadFile, tools: ToolRefs = "[]") -> SkillView:
    package = await unpack(file)
    skill_id = str(uuid4())
    try:
        async with db.pool.connection() as conn, conn.transaction():
            await conn.execute(
                "INSERT INTO control_skills(id,name,current_version) VALUES(%s,%s,1)",
                (skill_id, package.name),
            )
            await append_skill(conn, skill_id, 1, package, tools)
            return await skill_row(conn, skill_id)
    except UniqueViolation:
        raise ControlError(409, "skill_name_exists", "已有同名 Skill，请上传为新版本。") from None


@router.get("/{skill_id}")
async def get_skill(skill_id: str, db: ControlDB) -> SkillView:
    async with db.pool.connection() as conn:
        return await skill_row(conn, skill_id)


@router.patch("/{skill_id}")
async def set_skill_state(skill_id: str, payload: SkillState, db: ControlDB) -> SkillView:
    async with db.pool.connection() as conn:
        await conn.execute(
            "UPDATE control_skills SET enabled=%s,updated_at=now() WHERE id=%s",
            (payload.enabled, skill_id),
        )
        return await skill_row(conn, skill_id)


@router.get("/{skill_id}/versions")
async def skill_versions(skill_id: str, db: ControlDB) -> list[SkillRevision]:
    async with db.pool.connection() as conn:
        await skill_row(conn, skill_id)
        rows = await fetch_all(
            conn,
            "SELECT skill_id,version,description,content_hash,tools,created_at FROM control_skill_versions "
            "WHERE skill_id=%s ORDER BY version DESC",
            (skill_id,),
        )
    return [SkillRevision.model_validate(row) for row in rows]


@router.get("/{skill_id}/versions/{version}")
async def get_skill_version(skill_id: str, version: int, db: ControlDB) -> SkillVersion:
    async with db.pool.connection() as conn:
        return await skill_version(conn, skill_id, version)


@router.post("/{skill_id}/versions", status_code=201)
async def upload_revision(
    skill_id: str, db: ControlDB, file: UploadFile, tools: ToolRefs = "[]"
) -> SkillVersion:
    package = await unpack(file)
    async with db.pool.connection() as conn, conn.transaction():
        row = await fetch_one(
            conn, "SELECT * FROM control_skills WHERE id=%s FOR UPDATE", (skill_id,)
        )
        if row is None:
            raise unknown_skill()
        if row["name"] != package.name:
            raise ControlError(422, "skill_name_changed", "新版本须使用相同的 Skill name。")
        version: int = row["current_version"] + 1
        await append_skill(conn, skill_id, version, package, tools)
        await conn.execute(
            "UPDATE control_skills SET current_version=%s,updated_at=now() WHERE id=%s",
            (version, skill_id),
        )
        return await skill_version(conn, skill_id, version)
