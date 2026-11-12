"""Administrator endpoints for local users, roles and resource grants."""

from uuid import uuid4

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.config import get_settings
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.identity import (
    DepartmentInput,
    DepartmentView,
    DirectoryInput,
    DirectoryView,
    Label,
    ResourceGrant,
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
from eap_api.store import Identity

router = APIRouter(
    prefix=f"{ADMIN_PATH}/identity", dependencies=[Depends(require_admin)], tags=["admin-identity"]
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
    permissions: list[str]
    resources: list[ResourceGrant]


class UserProfileInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: Label
    department_id: str | None = Field(default=None, min_length=1, max_length=80)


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


DIRECTORY_SELECT = (
    "SELECT t.id,t.code,t.name,t.description,t.enabled,"
    "(SELECT count(*)::int FROM identity_users u WHERE u.tenant_id=t.id) AS member_count,"
    "(SELECT count(*)::int FROM identity_departments d WHERE d.tenant_id=t.id) AS department_count,"
    "(SELECT count(*)::int FROM identity_roles r WHERE r.tenant_id=t.id) AS role_count "
    "FROM identity_tenants t "
)


def tenant_id() -> str:
    return get_settings().identity_tenant_id


async def role_view(conn: Conn, role_id: str) -> RoleView:
    row = await fetch_one(
        conn, "SELECT * FROM identity_roles WHERE tenant_id=%s AND id=%s", (tenant_id(), role_id)
    )
    if row is None:
        raise ControlError(404, "role_not_found", "角色不存在。")
    permissions = await fetch_all(
        conn,
        "SELECT permission FROM identity_role_permissions WHERE tenant_id=%s AND role_id=%s ORDER BY permission",
        (tenant_id(), role_id),
    )
    resources = await fetch_all(
        conn,
        "SELECT resource_type,resource_id FROM identity_resource_grants WHERE tenant_id=%s AND role_id=%s ORDER BY resource_type,resource_id",
        (tenant_id(), role_id),
    )
    return RoleView(
        id=row["id"],
        name=row["name"],
        description=row["description"],
        enabled=row["enabled"],
        permissions=[item["permission"] for item in permissions],
        resources=[ResourceGrant.model_validate(item) for item in resources],
    )


@router.get("/users")
async def list_users(db: ControlDB) -> list[UserView]:
    async with db.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT u.id,u.tenant_id,u.username,u.display_name,u.enabled,u.department_id,"
            "d.code AS department_code,d.name AS department_name,"
            "COALESCE(array_agg(ur.role_id ORDER BY ur.role_id) FILTER (WHERE ur.role_id IS NOT NULL), '{}') AS role_ids "
            "FROM identity_users u "
            "LEFT JOIN identity_departments d ON d.tenant_id=u.tenant_id AND d.id=u.department_id "
            "LEFT JOIN identity_user_roles ur ON ur.tenant_id=u.tenant_id AND ur.user_id=u.id "
            "WHERE u.tenant_id=%s GROUP BY u.tenant_id,u.id,d.code,d.name ORDER BY u.username",
            (tenant_id(),),
        )
    return [UserView.model_validate(row) for row in rows]


@router.post("/users", status_code=201)
async def add_user(payload: UserInput, db: ControlDB) -> UserView:
    async with db.pool.connection() as conn:
        return await create_user(conn, tenant_id(), payload)


@router.get("/users/{user_id}", response_model=UserView)
async def get_user(user_id: str, db: ControlDB) -> UserView:
    async with db.pool.connection() as conn:
        row = await fetch_one(
            conn,
            "SELECT u.id,u.tenant_id,u.username,u.display_name,u.enabled,u.department_id,"
            "d.code AS department_code,d.name AS department_name,"
            "COALESCE(array_agg(ur.role_id ORDER BY ur.role_id) FILTER (WHERE ur.role_id IS NOT NULL), '{}') AS role_ids "
            "FROM identity_users u "
            "LEFT JOIN identity_departments d ON d.tenant_id=u.tenant_id AND d.id=u.department_id "
            "LEFT JOIN identity_user_roles ur ON ur.tenant_id=u.tenant_id AND ur.user_id=u.id "
            "WHERE u.tenant_id=%s AND u.id=%s GROUP BY u.tenant_id,u.id,d.code,d.name",
            (tenant_id(), user_id),
        )
    if row is None:
        raise ControlError(404, "user_not_found", "人员不存在。")
    return UserView.model_validate(row)


@router.delete("/users/{user_id}", status_code=204)
async def remove_user(user_id: str, db: ControlDB) -> None:
    async with db.pool.connection() as conn:
        await delete_user(conn, Identity(tenant_id(), user_id))


@router.patch("/users/{user_id}")
async def update_user_profile(user_id: str, payload: UserProfileInput, db: ControlDB) -> None:
    async with db.pool.connection() as conn:
        await save_user_profile(
            conn,
            Identity(tenant_id(), user_id),
            display_name=payload.display_name.strip(),
            department_id=payload.department_id,
        )


@router.patch("/users/{user_id}/access", status_code=204)
async def update_user_access(user_id: str, payload: UserAccessInput, db: ControlDB) -> None:
    async with db.pool.connection() as conn:
        await set_user_access(
            conn,
            Identity(tenant_id(), user_id),
            enabled=payload.enabled,
            password=payload.password,
        )


@router.put("/users/{user_id}/roles", status_code=204)
async def update_user_roles(user_id: str, payload: RoleAssignment, db: ControlDB) -> None:
    async with db.pool.connection() as conn:
        await replace_user_roles(conn, Identity(tenant_id(), user_id), payload.role_ids)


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


@router.get("/tenants", response_model=list[DirectoryView])
async def list_tenants(db: ControlDB) -> list[DirectoryView]:
    async with db.pool.connection() as conn:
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


@router.get("/organizations", response_model=list[DirectoryView])
async def list_organizations(db: ControlDB) -> list[DirectoryView]:
    async with db.pool.connection() as conn:
        return await list_directory(conn)


@router.post("/organizations", response_model=DirectoryView, status_code=201)
async def add_organization(payload: DirectoryInput, db: ControlDB) -> DirectoryView:
    async with db.pool.connection() as conn:
        await save_directory(conn, payload.code, payload, create=True)
        return (await list_directory(conn, payload.code))[0]


@router.get("/organizations/{organization_id}", response_model=DirectoryView)
async def get_organization_by_id(organization_id: str, db: ControlDB) -> DirectoryView:
    async with db.pool.connection() as conn:
        return (await list_directory(conn, organization_id))[0]


@router.put("/organizations/{organization_id}", response_model=DirectoryView)
async def update_organization_by_id(
    organization_id: str, payload: DirectoryInput, db: ControlDB
) -> DirectoryView:
    async with db.pool.connection() as conn:
        await save_directory(conn, organization_id, payload)
        return (await list_directory(conn, organization_id))[0]


@router.delete("/organizations/{organization_id}", status_code=204)
async def remove_organization(organization_id: str, db: ControlDB) -> None:
    async with db.pool.connection() as conn:
        await delete_directory(conn, organization_id, organization=True)


@router.get("/departments", response_model=list[DepartmentView])
async def list_departments(db: ControlDB) -> list[DepartmentView]:
    async with db.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT d.*,count(u.id)::int AS member_count FROM identity_departments d "
            "LEFT JOIN identity_users u ON u.tenant_id=d.tenant_id AND u.department_id=d.id "
            "WHERE d.tenant_id=%s GROUP BY d.tenant_id,d.id ORDER BY d.parent_id NULLS FIRST,d.name,d.id",
            (tenant_id(),),
        )
    return [DepartmentView.model_validate(row) for row in rows]


@router.post("/departments", response_model=DepartmentView, status_code=201)
async def add_department(payload: DepartmentInput, db: ControlDB) -> DepartmentView:
    department_id = str(uuid4())
    async with db.pool.connection() as conn:
        await save_department(conn, tenant_id(), department_id, payload, create=True)
        row = await fetch_one(
            conn,
            "SELECT d.*,0::int AS member_count FROM identity_departments d WHERE d.tenant_id=%s AND d.id=%s",
            (tenant_id(), department_id),
        )
    assert row is not None
    return DepartmentView.model_validate(row)


@router.get("/departments/{department_id}", response_model=DepartmentView)
async def get_department(department_id: str, db: ControlDB) -> DepartmentView:
    async with db.pool.connection() as conn:
        row = await fetch_one(
            conn,
            "SELECT d.*,count(u.id)::int AS member_count FROM identity_departments d "
            "LEFT JOIN identity_users u ON u.tenant_id=d.tenant_id AND u.department_id=d.id "
            "WHERE d.tenant_id=%s AND d.id=%s GROUP BY d.tenant_id,d.id",
            (tenant_id(), department_id),
        )
    if row is None:
        raise ControlError(404, "department_not_found", "部门不存在。")
    return DepartmentView.model_validate(row)


@router.put("/departments/{department_id}", response_model=DepartmentView)
async def update_department(
    department_id: str, payload: DepartmentInput, db: ControlDB
) -> DepartmentView:
    async with db.pool.connection() as conn:
        await save_department(conn, tenant_id(), department_id, payload)
        row = await fetch_one(
            conn,
            "SELECT d.*,count(u.id)::int AS member_count FROM identity_departments d "
            "LEFT JOIN identity_users u ON u.tenant_id=d.tenant_id AND u.department_id=d.id "
            "WHERE d.tenant_id=%s AND d.id=%s GROUP BY d.tenant_id,d.id",
            (tenant_id(), department_id),
        )
    assert row is not None
    return DepartmentView.model_validate(row)


@router.delete("/departments/{department_id}", status_code=204)
async def remove_department(department_id: str, db: ControlDB) -> None:
    async with db.pool.connection() as conn:
        await delete_department(conn, tenant_id(), department_id)


@router.get("/roles")
async def list_roles(db: ControlDB) -> list[RoleView]:
    async with db.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT id FROM identity_roles WHERE tenant_id=%s ORDER BY name,id",
            (tenant_id(),),
        )
        return [await role_view(conn, row["id"]) for row in rows]


@router.get("/roles/{role_id}", response_model=RoleView)
async def get_role(role_id: str, db: ControlDB) -> RoleView:
    async with db.pool.connection() as conn:
        return await role_view(conn, role_id)


@router.post("/roles", status_code=201)
async def add_role(payload: RoleInput, db: ControlDB) -> RoleView:
    role_id = str(uuid4())
    async with db.pool.connection() as conn:
        await save_role(conn, tenant_id(), role_id, payload, create=True)
        return await role_view(conn, role_id)


@router.delete("/roles/{role_id}", status_code=204)
async def remove_role(role_id: str, db: ControlDB) -> None:
    async with db.pool.connection() as conn:
        await delete_role(conn, tenant_id(), role_id)


@router.put("/roles/{role_id}")
async def update_role(role_id: str, payload: RoleInput, db: ControlDB) -> RoleView:
    async with db.pool.connection() as conn:
        await save_role(conn, tenant_id(), role_id, payload)
        return await role_view(conn, role_id)
