"""Administrator endpoints for local users, roles and Agent assignments."""

from datetime import datetime
from hashlib import sha256
from typing import Annotated, Any, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, Query
from psycopg import sql
from psycopg.errors import ForeignKeyViolation, UniqueViolation
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.agent_ownership import AGENT_TENANT_SQL, AGENT_VERSIONS_JOIN
from eap_api.config import get_settings
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.identity import (
    DepartmentInput,
    DepartmentView,
    DirectoryInput,
    DirectoryView,
    Label,
    RoleInput,
    UserInput,
    UserView,
    create_user,
    delete_department,
    delete_directory,
    delete_role,
    delete_user,
    replace_user_roles,
    save_department,
    save_directory,
    save_role,
    save_user_profile,
    set_user_access,
)
from eap_api.pagination import PageView, created_filter, created_params, page_query
from eap_api.store import Identity

router = APIRouter(
    prefix=f"{ADMIN_PATH}/identity", dependencies=[Depends(require_admin)], tags=["admin-identity"]
)


class BatchDeleteInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ids: list[Annotated[str, Field(min_length=1, max_length=80)]] = Field(
        min_length=1, max_length=500
    )


class UserAccessInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool
    password: SecretStr | None = Field(default=None, min_length=12, max_length=512)


class RoleAssignment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role_ids: list[str] = Field(default_factory=list, max_length=50)


class RoleView(BaseModel):
    id: str
    name: str
    description: str
    enabled: bool
    member_count: int = 0
    agent_count: int = 0
    created_at: str | None = None
    updated_at: str | None = None


class RoleAgentGrantsView(BaseModel):
    role_id: str
    tenant_id: str
    agent_ids: list[str]
    revision: str
    eligible_agent_count: int


class RoleAgentAssignment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    agent_ids: list[Annotated[str, Field(min_length=1, max_length=80)]] = Field(max_length=5000)
    expected_revision: str | None = Field(default=None, max_length=128)


class UserProfileInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: Label
    department_id: str | None = Field(default=None, min_length=1, max_length=80)
    external_username: str | None = Field(default=None, max_length=80)


class OrganizationView(BaseModel):
    id: str
    code: str = ""
    name: str
    description: str = ""
    enabled: bool
    member_count: int = 0
    department_count: int = 0
    role_count: int = 0


class OrganizationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Label


class UserSaveInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: str | None = Field(default=None, min_length=1, max_length=80)
    display_name: Label
    password: SecretStr | None = Field(default=None, min_length=12, max_length=512)
    department_id: str | None = Field(default=None, min_length=1, max_length=80)
    external_username: str | None = Field(default=None, max_length=80)
    role_ids: list[str] = Field(default_factory=list, max_length=50)
    enabled: bool = True


def scoped_tenant(tenant_id: str | None) -> str:
    selected = tenant_id or globals()["tenant_id"]()
    if not selected or len(selected) > 80:
        raise ControlError(422, "invalid_tenant", "请选择有效的租户。")
    return selected


DIRECTORY_SELECT = (
    "SELECT t.id,t.code,t.name,t.description,t.enabled,"
    "(SELECT count(*)::int FROM identity_users u WHERE u.tenant_id=t.id) AS member_count,"
    "(SELECT count(*)::int FROM identity_departments d WHERE d.tenant_id=t.id) AS department_count,"
    "(SELECT count(*)::int FROM identity_roles r WHERE r.tenant_id=t.id) AS role_count,"
    "(SELECT count(*)::int FROM identity_organizations o WHERE o.tenant_id=t.id) AS organization_count,"
    "t.created_at::text,t.updated_at::text "
    "FROM identity_tenants t "
)


def tenant_id() -> str:
    return get_settings().identity_tenant_id


async def role_view(conn: Conn, role_id: str) -> RoleView:
    return await tenant_role_view(conn, tenant_id(), role_id)


async def tenant_role_view(conn: Conn, selected_tenant: str, role_id: str) -> RoleView:
    row = await fetch_one(
        conn,
        "SELECT r.*,r.created_at::text,r.updated_at::text,"
        "(SELECT count(*)::int FROM identity_user_roles ur WHERE ur.tenant_id=r.tenant_id AND ur.role_id=r.id) AS member_count,"
        "(SELECT count(*)::int FROM identity_role_agents ra WHERE ra.tenant_id=r.tenant_id AND ra.role_id=r.id) AS agent_count "
        "FROM identity_roles r WHERE r.tenant_id=%s AND r.id=%s",
        (selected_tenant, role_id),
    )
    if row is None:
        raise ControlError(404, "role_not_found", "角色不存在。")
    return RoleView.model_validate(row)


async def require_role(
    conn: Conn, selected_tenant: str, role_id: str, *, for_update: bool = False
) -> None:
    statement: sql.SQL | sql.Composed = sql.SQL(
        "SELECT id FROM identity_roles WHERE tenant_id=%s AND id=%s"
    )
    if for_update:
        statement += sql.SQL(" FOR UPDATE")
    if await fetch_one(conn, statement, (selected_tenant, role_id)) is None:
        raise ControlError(404, "role_not_found", "角色不存在。")


async def role_agent_ids(conn: Conn, selected_tenant: str, role_id: str) -> list[str]:
    rows = await fetch_all(
        conn,
        "SELECT agent_id FROM identity_role_agents WHERE tenant_id=%s AND role_id=%s",
        (selected_tenant, role_id),
    )
    return sorted(row["agent_id"] for row in rows)


def grant_revision(agent_ids: list[str]) -> str:
    return sha256("\n".join(agent_ids).encode()).hexdigest()


async def role_agent_grants_view(
    conn: Conn, selected_tenant: str, role_id: str, agent_ids: list[str]
) -> RoleAgentGrantsView:
    count = await fetch_one(
        conn,
        f"SELECT count(*)::int AS total FROM control_agents a {AGENT_VERSIONS_JOIN} "
        f"WHERE {AGENT_TENANT_SQL}=%s",
        (tenant_id(), selected_tenant),
    )
    assert count is not None
    return RoleAgentGrantsView(
        role_id=role_id,
        tenant_id=selected_tenant,
        agent_ids=agent_ids,
        revision=grant_revision(agent_ids),
        eligible_agent_count=count["total"],
    )


async def roles_with_counts(
    conn: Conn, selected_tenant: str, roles: list[dict[str, Any]]
) -> list[RoleView]:
    if not roles:
        return []
    role_ids = [row["id"] for row in roles]
    counts = await fetch_all(
        conn,
        """
        WITH members AS (
            SELECT role_id, count(*)::int AS member_count FROM identity_user_roles
            WHERE tenant_id=%s AND role_id=ANY(%s) GROUP BY role_id
        ), agents AS (
            SELECT role_id, count(*)::int AS agent_count FROM identity_role_agents
            WHERE tenant_id=%s AND role_id=ANY(%s) GROUP BY role_id
        )
        SELECT role_id, COALESCE(member_count,0) AS member_count,
               COALESCE(agent_count,0) AS agent_count
        FROM members FULL JOIN agents USING (role_id)
        """,
        (selected_tenant, role_ids, selected_tenant, role_ids),
    )
    by_role = {row["role_id"]: row for row in counts}
    return [RoleView.model_validate({**row, **by_role.get(row["id"], {})}) for row in roles]


@router.get("/users")
async def list_users(
    db: ControlDB,
    tenant_id: str | None = None,
    keyword: str | None = None,
    department_id: str | None = None,
    role_id: str | None = None,
    enabled: bool | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    page: int | None = None,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> list[UserView] | PageView[UserView]:
    selected_tenant = scoped_tenant(tenant_id)
    async with db.pool.connection() as conn:
        if page is not None:
            if page < 1:
                raise ControlError(422, "invalid_page", "页码必须从 1 开始。")
            filters = [
                sql.SQL("u.tenant_id=%s"),
                sql.SQL(
                    "(%s::text IS NULL OR u.username ILIKE '%%'||%s::text||'%%' OR u.display_name ILIKE '%%'||%s::text||'%%' OR COALESCE(u.external_username,'') ILIKE '%%'||%s::text||'%%')"
                ),
                sql.SQL("(%s::text IS NULL OR u.department_id=%s::text)"),
                sql.SQL("(%s::boolean IS NULL OR u.enabled=%s::boolean)"),
                sql.SQL(
                    "(%s::text IS NULL OR EXISTS (SELECT 1 FROM identity_user_roles f WHERE f.tenant_id=u.tenant_id AND f.user_id=u.id AND f.role_id=%s::text))"
                ),
            ]
            where = sql.SQL(" WHERE ") + sql.SQL(" AND ").join(filters) + created_filter("u")
            params = (
                selected_tenant,
                keyword,
                keyword,
                keyword,
                keyword,
                department_id,
                department_id,
                enabled,
                enabled,
                role_id,
                role_id,
                *created_params(created_from, created_to),
            )
            statement = (
                sql.SQL(
                    "SELECT u.id,u.tenant_id,u.username,u.display_name,u.external_username,u.enabled,u.department_id,u.created_at,u.updated_at,"
                    "d.code AS department_code,d.name AS department_name,"
                    "COALESCE(array_agg(ur.role_id ORDER BY ur.role_id) FILTER (WHERE ur.role_id IS NOT NULL), '{}') AS role_ids "
                    "FROM identity_users u "
                    "LEFT JOIN identity_departments d ON d.tenant_id=u.tenant_id AND d.id=u.department_id "
                    "LEFT JOIN identity_user_roles ur ON ur.tenant_id=u.tenant_id AND ur.user_id=u.id "
                )
                + where
                + sql.SQL(" GROUP BY u.tenant_id,u.id,d.code,d.name")
            )
            rows, total, current = await page_query(
                conn,
                select=statement,
                params=params,
                order=sql.SQL(" ORDER BY u.username,u.id"),
                page=page,
                page_size=page_size,
            )
            return PageView[UserView](
                items=[UserView.model_validate(row) for row in rows],
                total=total,
                page=current,
                page_size=page_size,
            )
        rows = await fetch_all(
            conn,
            "SELECT u.id,u.tenant_id,u.username,u.display_name,u.external_username,u.enabled,u.department_id,u.created_at,u.updated_at,"
            "d.code AS department_code,d.name AS department_name,"
            "COALESCE(array_agg(ur.role_id ORDER BY ur.role_id) FILTER (WHERE ur.role_id IS NOT NULL), '{}') AS role_ids "
            "FROM identity_users u "
            "LEFT JOIN identity_departments d ON d.tenant_id=u.tenant_id AND d.id=u.department_id "
            "LEFT JOIN identity_user_roles ur ON ur.tenant_id=u.tenant_id AND ur.user_id=u.id "
            "WHERE u.tenant_id=%s GROUP BY u.tenant_id,u.id,d.code,d.name ORDER BY u.username",
            (selected_tenant,),
        )
    return [UserView.model_validate(row) for row in rows]


@router.post("/users", status_code=201)
async def add_user(payload: UserInput, db: ControlDB) -> UserView:
    async with db.pool.connection() as conn:
        return await create_user(conn, tenant_id(), payload)


@router.post("/users/managed", response_model=UserView, status_code=201)
async def create_managed_user(
    payload: UserSaveInput, db: ControlDB, tenant_id: str | None = None
) -> UserView:
    if payload.username is None or payload.password is None:
        raise ControlError(422, "credentials_required", "新增人员必须提供账号和初始密码。")
    selected_tenant = scoped_tenant(tenant_id)
    user_input = UserInput.model_validate(
        {
            "username": payload.username,
            "display_name": payload.display_name,
            "password": payload.password,
            "department_id": payload.department_id,
            "external_username": payload.external_username,
        }
    )
    async with db.pool.connection() as conn:
        async with conn.transaction():
            created = await create_user(conn, selected_tenant, user_input)
            await replace_user_roles(conn, Identity(selected_tenant, created.id), payload.role_ids)
        return await get_user(created.id, db, tenant_id=selected_tenant)


@router.put("/users/{user_id}/managed", response_model=UserView)
async def update_managed_user(
    user_id: str, payload: UserSaveInput, db: ControlDB, tenant_id: str | None = None
) -> UserView:
    selected_tenant = scoped_tenant(tenant_id)
    identity = Identity(selected_tenant, user_id)
    async with db.pool.connection() as conn:
        async with conn.transaction():
            await save_user_profile(
                conn,
                identity,
                display_name=payload.display_name,
                department_id=payload.department_id,
                external_username=payload.external_username,
                update_external_username=True,
            )
            await replace_user_roles(conn, identity, payload.role_ids)
            await set_user_access(conn, identity, enabled=payload.enabled)
        return await get_user(user_id, db, tenant_id=selected_tenant)


@router.get("/users/{user_id}", response_model=UserView)
async def get_user(user_id: str, db: ControlDB, tenant_id: str | None = None) -> UserView:
    async with db.pool.connection() as conn:
        row = await fetch_one(
            conn,
            "SELECT u.id,u.tenant_id,u.username,u.display_name,u.external_username,u.enabled,u.department_id,u.created_at,u.updated_at,"
            "d.code AS department_code,d.name AS department_name,"
            "COALESCE(array_agg(ur.role_id ORDER BY ur.role_id) FILTER (WHERE ur.role_id IS NOT NULL), '{}') AS role_ids "
            "FROM identity_users u "
            "LEFT JOIN identity_departments d ON d.tenant_id=u.tenant_id AND d.id=u.department_id "
            "LEFT JOIN identity_user_roles ur ON ur.tenant_id=u.tenant_id AND ur.user_id=u.id "
            "WHERE u.tenant_id=%s AND u.id=%s GROUP BY u.tenant_id,u.id,d.code,d.name",
            (scoped_tenant(tenant_id), user_id),
        )
    if row is None:
        raise ControlError(404, "user_not_found", "人员不存在。")
    return UserView.model_validate(row)


@router.delete("/users/{user_id}", status_code=204)
async def remove_user(user_id: str, db: ControlDB, tenant_id: str | None = None) -> None:
    async with db.pool.connection() as conn:
        await delete_user(conn, Identity(scoped_tenant(tenant_id), user_id))


@router.patch("/users/{user_id}")
async def update_user_profile(
    user_id: str, payload: UserProfileInput, db: ControlDB, tenant_id: str | None = None
) -> None:
    async with db.pool.connection() as conn:
        await save_user_profile(
            conn,
            Identity(scoped_tenant(tenant_id), user_id),
            display_name=payload.display_name.strip(),
            department_id=payload.department_id,
            external_username=payload.external_username,
            update_external_username="external_username" in payload.model_fields_set,
        )


@router.patch("/users/{user_id}/access", status_code=204)
async def update_user_access(
    user_id: str, payload: UserAccessInput, db: ControlDB, tenant_id: str | None = None
) -> None:
    async with db.pool.connection() as conn:
        await set_user_access(
            conn,
            Identity(scoped_tenant(tenant_id), user_id),
            enabled=payload.enabled,
            password=payload.password,
        )


@router.put("/users/{user_id}/roles", status_code=204)
async def update_user_roles(
    user_id: str, payload: RoleAssignment, db: ControlDB, tenant_id: str | None = None
) -> None:
    async with db.pool.connection() as conn:
        await replace_user_roles(
            conn, Identity(scoped_tenant(tenant_id), user_id), payload.role_ids
        )


@router.get("/organization", response_model=OrganizationView)
async def get_organization(db: ControlDB) -> OrganizationView:
    async with db.pool.connection() as conn:
        row = await fetch_one(conn, DIRECTORY_SELECT + "WHERE t.id=%s", (tenant_id(),))
    if row is None:
        raise ControlError(404, "organization_not_found", "组织不存在。")
    return OrganizationView.model_validate(row)


@router.patch("/organization", response_model=OrganizationView)
async def update_organization(payload: OrganizationInput, db: ControlDB) -> OrganizationView:
    name = payload.name.strip()
    async with db.pool.connection() as conn:
        row = await fetch_one(
            conn,
            "UPDATE identity_tenants SET name=%s WHERE id=%s RETURNING id,code,name,description,enabled",
            (name, tenant_id()),
        )
    if row is None:
        raise ControlError(404, "organization_not_found", "组织不存在。")
    return OrganizationView.model_validate(row)


async def list_directory(conn: Conn, directory_id: str | None = None) -> list[DirectoryView]:
    rows = await fetch_all(
        conn,
        DIRECTORY_SELECT + "WHERE (%s::text IS NULL OR t.id=%s) ORDER BY t.name,t.id",
        (directory_id, directory_id),
    )
    if directory_id is not None and not rows:
        raise ControlError(404, "directory_not_found", "目录不存在。")
    return [DirectoryView.model_validate(row) for row in rows]


@router.get("/tenants")
async def list_tenants(
    db: ControlDB,
    keyword: str | None = None,
    enabled: bool | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    page: int | None = None,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> list[DirectoryView] | PageView[DirectoryView]:
    async with db.pool.connection() as conn:
        if page is not None:
            if page < 1:
                raise ControlError(422, "invalid_page", "页码必须从 1 开始。")
            params = (
                keyword,
                keyword,
                keyword,
                enabled,
                enabled,
                *created_params(created_from, created_to),
            )
            rows, total, current = await page_query(
                conn,
                select=sql.SQL(DIRECTORY_SELECT)
                + sql.SQL(
                    "WHERE (%s::text IS NULL OR t.name ILIKE '%%'||%s::text||'%%' OR t.code ILIKE '%%'||%s::text||'%%') "
                    "AND (%s::boolean IS NULL OR t.enabled=%s::boolean)"
                )
                + created_filter("t"),
                params=params,
                order=sql.SQL(" ORDER BY t.name,t.id"),
                page=page,
                page_size=page_size,
            )
            return PageView[DirectoryView](
                items=[DirectoryView.model_validate(row) for row in rows],
                total=total,
                page=current,
                page_size=page_size,
            )
        return await list_directory(conn)


@router.post("/tenants", response_model=DirectoryView, status_code=201)
async def add_tenant(payload: DirectoryInput, db: ControlDB) -> DirectoryView:
    async with db.pool.connection() as conn:
        await save_directory(conn, payload.code, payload, create=True)
        return (await list_directory(conn, payload.code))[0]


@router.get("/tenants/{tenant_code}", response_model=DirectoryView)
async def get_tenant(tenant_code: str, db: ControlDB) -> DirectoryView:
    async with db.pool.connection() as conn:
        return (await list_directory(conn, tenant_code))[0]


@router.put("/tenants/{tenant_code}", response_model=DirectoryView)
async def update_tenant(tenant_code: str, payload: DirectoryInput, db: ControlDB) -> DirectoryView:
    async with db.pool.connection() as conn:
        await save_directory(conn, tenant_code, payload)
        return (await list_directory(conn, tenant_code))[0]


@router.delete("/tenants/{tenant_code}", status_code=204)
async def remove_tenant(tenant_code: str, db: ControlDB) -> None:
    async with db.pool.connection() as conn:
        await delete_directory(conn, tenant_code)


ORGANIZATION_SELECT = (
    "SELECT o.id,o.code,o.name,o.description,o.enabled,"
    "(SELECT count(*)::int FROM identity_users u WHERE u.tenant_id=o.tenant_id "
    "AND u.department_id IN (SELECT id FROM identity_departments d "
    "WHERE d.tenant_id=o.tenant_id AND d.organization_id=o.id)) AS member_count,"
    "(SELECT count(*)::int FROM identity_departments d "
    "WHERE d.tenant_id=o.tenant_id AND d.organization_id=o.id) AS department_count,"
    "0::int AS role_count,o.created_at::text,o.updated_at::text "
    "FROM identity_organizations o "
)


@router.get("/organizations")
async def list_organizations(
    db: ControlDB,
    tenant_id: str | None = None,
    keyword: str | None = None,
    enabled: bool | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    page: int | None = None,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> list[DirectoryView] | PageView[DirectoryView]:
    params: tuple[object, ...] = (
        scoped_tenant(tenant_id),
        keyword,
        keyword,
        keyword,
        enabled,
        enabled,
        *created_params(created_from, created_to),
    )
    statement = (
        sql.SQL(ORGANIZATION_SELECT)
        + sql.SQL(
            "WHERE o.tenant_id=%s AND (%s::text IS NULL OR o.name ILIKE '%%'||%s::text||'%%' "
            "OR o.code ILIKE '%%'||%s::text||'%%') AND (%s::boolean IS NULL OR o.enabled=%s::boolean)"
        )
        + created_filter("o")
    )
    async with db.pool.connection() as conn:
        if page is not None:
            if page < 1:
                raise ControlError(422, "invalid_page", "页码必须从 1 开始。")
            rows, total, current = await page_query(
                conn,
                select=statement,
                params=params,
                order=sql.SQL(" ORDER BY o.name,o.id"),
                page=page,
                page_size=page_size,
            )
            return PageView[DirectoryView](
                items=[DirectoryView.model_validate(row) for row in rows],
                total=total,
                page=current,
                page_size=page_size,
            )
        rows = await fetch_all(conn, statement + sql.SQL(" ORDER BY o.name,o.id"), params)
        return [DirectoryView.model_validate(row) for row in rows]


@router.post("/organizations", response_model=DirectoryView, status_code=201)
async def add_organization(
    payload: DirectoryInput, db: ControlDB, tenant_id: str | None = None
) -> DirectoryView:
    selected_tenant = scoped_tenant(tenant_id)
    organization_id = str(uuid4())
    async with db.pool.connection() as conn:
        try:
            await conn.execute(
                "INSERT INTO identity_organizations(tenant_id,id,code,name,description,enabled) "
                "VALUES(%s,%s,%s,%s,%s,%s)",
                (
                    selected_tenant,
                    organization_id,
                    payload.code,
                    payload.name,
                    payload.description,
                    payload.enabled,
                ),
            )
        except UniqueViolation:
            raise ControlError(
                409, "organization_code_exists", "本租户内已存在此组织编码。"
            ) from None
        return await get_organization_by_id(organization_id, db, selected_tenant)


@router.get("/organizations/{organization_id}", response_model=DirectoryView)
async def get_organization_by_id(
    organization_id: str, db: ControlDB, tenant_id: str | None = None
) -> DirectoryView:
    async with db.pool.connection() as conn:
        row = await fetch_one(
            conn,
            ORGANIZATION_SELECT + "WHERE o.tenant_id=%s AND o.id=%s",
            (scoped_tenant(tenant_id), organization_id),
        )
        if row is None:
            raise ControlError(404, "organization_not_found", "组织不存在。")
        return DirectoryView.model_validate(row)


@router.put("/organizations/{organization_id}", response_model=DirectoryView)
async def update_organization_by_id(
    organization_id: str, payload: DirectoryInput, db: ControlDB, tenant_id: str | None = None
) -> DirectoryView:
    selected_tenant = scoped_tenant(tenant_id)
    async with db.pool.connection() as conn:
        try:
            row = await fetch_one(
                conn,
                "UPDATE identity_organizations SET code=%s,name=%s,description=%s,enabled=%s,updated_at=now() "
                "WHERE tenant_id=%s AND id=%s RETURNING id",
                (
                    payload.code,
                    payload.name,
                    payload.description,
                    payload.enabled,
                    selected_tenant,
                    organization_id,
                ),
            )
        except UniqueViolation:
            raise ControlError(
                409, "organization_code_exists", "本租户内已存在此组织编码。"
            ) from None
        if row is None:
            raise ControlError(404, "organization_not_found", "组织不存在。")
        return await get_organization_by_id(organization_id, db, selected_tenant)


@router.delete("/organizations/{organization_id}", status_code=204)
async def remove_organization(
    organization_id: str, db: ControlDB, tenant_id: str | None = None
) -> None:
    async with db.pool.connection() as conn:
        try:
            row = await fetch_one(
                conn,
                "DELETE FROM identity_organizations WHERE tenant_id=%s AND id=%s RETURNING id",
                (scoped_tenant(tenant_id), organization_id),
            )
        except ForeignKeyViolation:
            raise ControlError(
                409, "organization_in_use", "组织仍有部门或人员，请先迁移数据。"
            ) from None
        if row is None:
            raise ControlError(404, "organization_not_found", "组织不存在。")


DEPARTMENT_SELECT = (
    "SELECT d.*,o.name AS organization_name,d.created_at::text,d.updated_at::text,"
    "count(u.id)::int AS member_count FROM identity_departments d "
    "LEFT JOIN identity_organizations o ON o.tenant_id=d.tenant_id AND o.id=d.organization_id "
    "LEFT JOIN identity_users u ON u.tenant_id=d.tenant_id AND u.department_id=d.id "
)


@router.get("/departments")
async def list_departments(
    db: ControlDB,
    tenant_id: str | None = None,
    organization_id: str | None = None,
    keyword: str | None = None,
    enabled: bool | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    parent_id: str | None = None,
    page: int | None = None,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> list[DepartmentView] | PageView[DepartmentView]:
    selected_tenant = scoped_tenant(tenant_id)
    async with db.pool.connection() as conn:
        if page is not None:
            if page < 1:
                raise ControlError(422, "invalid_page", "页码必须从 1 开始。")
            params = (
                selected_tenant,
                organization_id,
                organization_id,
                keyword,
                keyword,
                keyword,
                enabled,
                enabled,
                parent_id,
                parent_id,
                *created_params(created_from, created_to),
            )
            statement = (
                sql.SQL(DEPARTMENT_SELECT)
                + sql.SQL(
                    "WHERE d.tenant_id=%s AND (%s::text IS NULL OR d.organization_id=%s::text) "
                    "AND (%s::text IS NULL OR d.name ILIKE '%%'||%s::text||'%%' OR d.code ILIKE '%%'||%s::text||'%%') "
                    "AND (%s::boolean IS NULL OR d.enabled=%s::boolean) AND (%s::text IS NULL OR d.parent_id=%s::text) "
                )
                + created_filter("d")
                + sql.SQL(" GROUP BY d.tenant_id,d.id,o.name")
            )
            rows, total, current = await page_query(
                conn,
                select=statement,
                params=params,
                order=sql.SQL(" ORDER BY d.parent_id NULLS FIRST,d.name,d.id"),
                page=page,
                page_size=page_size,
            )
            return PageView[DepartmentView](
                items=[DepartmentView.model_validate(row) for row in rows],
                total=total,
                page=current,
                page_size=page_size,
            )
        rows = await fetch_all(
            conn,
            DEPARTMENT_SELECT + "WHERE d.tenant_id=%s GROUP BY d.tenant_id,d.id,o.name "
            "ORDER BY d.parent_id NULLS FIRST,d.name,d.id",
            (selected_tenant,),
        )
    return [DepartmentView.model_validate(row) for row in rows]


@router.post("/departments", response_model=DepartmentView, status_code=201)
async def add_department(
    payload: DepartmentInput, db: ControlDB, tenant_id: str | None = None
) -> DepartmentView:
    selected_tenant = scoped_tenant(tenant_id)
    department_id = str(uuid4())
    async with db.pool.connection() as conn:
        await save_department(conn, selected_tenant, department_id, payload, create=True)
    return await get_department(department_id, db, selected_tenant)


@router.get("/departments/{department_id}", response_model=DepartmentView)
async def get_department(
    department_id: str, db: ControlDB, tenant_id: str | None = None
) -> DepartmentView:
    async with db.pool.connection() as conn:
        row = await fetch_one(
            conn,
            DEPARTMENT_SELECT + "WHERE d.tenant_id=%s AND d.id=%s GROUP BY d.tenant_id,d.id,o.name",
            (scoped_tenant(tenant_id), department_id),
        )
    if row is None:
        raise ControlError(404, "department_not_found", "部门不存在。")
    return DepartmentView.model_validate(row)


@router.put("/departments/{department_id}", response_model=DepartmentView)
async def update_department(
    department_id: str, payload: DepartmentInput, db: ControlDB, tenant_id: str | None = None
) -> DepartmentView:
    selected_tenant = scoped_tenant(tenant_id)
    async with db.pool.connection() as conn:
        await save_department(conn, selected_tenant, department_id, payload)
    return await get_department(department_id, db, selected_tenant)


@router.delete("/departments/{department_id}", status_code=204)
async def remove_department(
    department_id: str, db: ControlDB, tenant_id: str | None = None
) -> None:
    async with db.pool.connection() as conn:
        await delete_department(conn, scoped_tenant(tenant_id), department_id)


@router.get("/roles")
async def list_roles(
    db: ControlDB,
    tenant_id: str | None = None,
    keyword: str | None = None,
    enabled: bool | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    page: int | None = None,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> list[RoleView] | PageView[RoleView]:
    selected_tenant = scoped_tenant(tenant_id)
    async with db.pool.connection() as conn:
        if page is not None:
            if page < 1:
                raise ControlError(422, "invalid_page", "页码必须从 1 开始。")
            params = (
                selected_tenant,
                keyword,
                keyword,
                keyword,
                enabled,
                enabled,
                *created_params(created_from, created_to),
            )
            statement = sql.SQL(
                "SELECT r.id,r.name,r.description,r.enabled,r.created_at::text,r.updated_at::text "
                "FROM identity_roles r WHERE r.tenant_id=%s "
                "AND (%s::text IS NULL OR r.name ILIKE '%%'||%s::text||'%%' OR r.description ILIKE '%%'||%s::text||'%%') "
                "AND (%s::boolean IS NULL OR r.enabled=%s::boolean)"
            ) + created_filter("r")
            rows, total, current = await page_query(
                conn,
                select=statement,
                params=params,
                order=sql.SQL(" ORDER BY r.name,r.id"),
                page=page,
                page_size=page_size,
            )
            return PageView[RoleView](
                items=await roles_with_counts(conn, selected_tenant, rows),
                total=total,
                page=current,
                page_size=page_size,
            )
        rows = await fetch_all(
            conn,
            "SELECT id,name,description,enabled,created_at::text,updated_at::text "
            "FROM identity_roles WHERE tenant_id=%s ORDER BY name,id",
            (selected_tenant,),
        )
        return await roles_with_counts(conn, selected_tenant, rows)


@router.get("/roles/{role_id}", response_model=RoleView)
async def get_role(role_id: str, db: ControlDB, tenant_id: str | None = None) -> RoleView:
    async with db.pool.connection() as conn:
        return await tenant_role_view(conn, scoped_tenant(tenant_id), role_id)


@router.get("/roles/{role_id}/agents")
async def get_role_agents(
    role_id: str, db: ControlDB, tenant_id: str | None = None
) -> RoleAgentGrantsView:
    selected_tenant = scoped_tenant(tenant_id)
    async with db.pool.connection() as conn:
        await require_role(conn, selected_tenant, role_id)
        agent_ids = await role_agent_ids(conn, selected_tenant, role_id)
        return await role_agent_grants_view(conn, selected_tenant, role_id, agent_ids)


@router.put("/roles/{role_id}/agents")
async def assign_role_agents(
    role_id: str, payload: RoleAgentAssignment, db: ControlDB, tenant_id: str | None = None
) -> RoleAgentGrantsView:
    selected_tenant = scoped_tenant(tenant_id)
    requested = set(payload.agent_ids)
    async with db.pool.connection() as conn, conn.transaction():
        await require_role(conn, selected_tenant, role_id, for_update=True)
        current_ids = await role_agent_ids(conn, selected_tenant, role_id)
        if payload.expected_revision is not None and payload.expected_revision != grant_revision(
            current_ids
        ):
            raise ControlError(
                409, "role_agents_conflict", "该角色的 Agent 分配已被其他管理员修改，请刷新后重试。"
            )
        if requested:
            locked = await fetch_all(
                conn,
                "SELECT id FROM control_agents WHERE id=ANY(%s) ORDER BY id FOR SHARE",
                (sorted(requested),),
            )
            eligible = await fetch_all(
                conn,
                f"SELECT a.id FROM control_agents a {AGENT_VERSIONS_JOIN} "
                f"WHERE a.id=ANY(%s) AND {AGENT_TENANT_SQL}=%s",
                ([row["id"] for row in locked], get_settings().identity_tenant_id, selected_tenant),
            )
            if len(eligible) != len(requested):
                raise ControlError(422, "agent_not_found", "所选 Agent 不存在或不属于该租户。")
        current = set(current_ids)
        removed = sorted(current - requested)
        if removed:
            await conn.execute(
                "DELETE FROM identity_role_agents WHERE tenant_id=%s AND role_id=%s "
                "AND agent_id=ANY(%s)",
                (selected_tenant, role_id, removed),
            )
        added = sorted(requested - current)
        if added:
            await conn.execute(
                "INSERT INTO identity_role_agents(tenant_id,role_id,agent_id) "
                "SELECT %s,%s,agent_id FROM unnest(%s::text[]) AS ids(agent_id) "
                "ON CONFLICT DO NOTHING",
                (selected_tenant, role_id, added),
            )
        return await role_agent_grants_view(conn, selected_tenant, role_id, sorted(requested))


@router.post("/roles", status_code=201)
async def add_role(payload: RoleInput, db: ControlDB, tenant_id: str | None = None) -> RoleView:
    selected_tenant = scoped_tenant(tenant_id)
    role_id = str(uuid4())
    async with db.pool.connection() as conn:
        await save_role(conn, selected_tenant, role_id, payload, create=True)
        return await tenant_role_view(conn, selected_tenant, role_id)


@router.delete("/roles/{role_id}", status_code=204)
async def remove_role(role_id: str, db: ControlDB, tenant_id: str | None = None) -> None:
    async with db.pool.connection() as conn:
        await delete_role(conn, scoped_tenant(tenant_id), role_id)


@router.put("/roles/{role_id}")
async def update_role(
    role_id: str, payload: RoleInput, db: ControlDB, tenant_id: str | None = None
) -> RoleView:
    selected_tenant = scoped_tenant(tenant_id)
    async with db.pool.connection() as conn:
        await save_role(conn, selected_tenant, role_id, payload)
        return await tenant_role_view(conn, selected_tenant, role_id)


@router.post("/{resource}/batch-delete", status_code=204)
async def batch_delete(
    resource: Literal["tenants", "organizations", "departments", "users", "roles"],
    payload: BatchDeleteInput,
    db: ControlDB,
    tenant_id: str | None = None,
) -> None:
    selected_tenant = scoped_tenant(tenant_id)
    ids = sorted(set(payload.ids))
    try:
        async with db.pool.connection() as conn, conn.transaction():
            if resource == "departments":
                rows = await fetch_all(
                    conn,
                    "WITH RECURSIVE tree AS ("
                    "SELECT id,0 AS depth FROM identity_departments WHERE tenant_id=%s AND parent_id IS NULL "
                    "UNION ALL SELECT d.id,t.depth+1 FROM identity_departments d JOIN tree t ON d.parent_id=t.id "
                    "WHERE d.tenant_id=%s) SELECT id FROM tree WHERE id=ANY(%s) ORDER BY depth DESC,id",
                    (selected_tenant, selected_tenant, ids),
                )
                if {row["id"] for row in rows} != set(ids):
                    raise ControlError(404, "department_not_found", "所选部门不存在。")
                ids = [row["id"] for row in rows]
            for item_id in ids:
                if resource == "users":
                    await delete_user(conn, Identity(selected_tenant, item_id))
                elif resource == "roles":
                    await delete_role(conn, selected_tenant, item_id)
                elif resource == "departments":
                    await delete_department(conn, selected_tenant, item_id)
                elif resource == "tenants":
                    await delete_directory(conn, item_id)
                else:
                    row = await fetch_one(
                        conn,
                        "DELETE FROM identity_organizations WHERE tenant_id=%s AND id=%s RETURNING id",
                        (selected_tenant, item_id),
                    )
                    if row is None:
                        raise ControlError(404, "organization_not_found", "所选组织不存在。")
    except ForeignKeyViolation:
        raise ControlError(
            409, "identity_in_use", "所选记录仍有关联业务数据，请先处理关联。整批删除已回滚。"
        ) from None
