"""Administrator endpoints for local users, roles and resource grants."""

from uuid import uuid4

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.config import get_settings
from eap_api.control_db import Conn, ControlDB, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.identity import (
    ResourceGrant,
    RoleInput,
    UserInput,
    UserView,
    create_user,
    replace_user_roles,
    save_role,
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
            "SELECT u.id,u.tenant_id,u.username,u.display_name,u.enabled,"
            "COALESCE(array_agg(ur.role_id ORDER BY ur.role_id) FILTER (WHERE ur.role_id IS NOT NULL), '{}') AS role_ids "
            "FROM identity_users u "
            "LEFT JOIN identity_user_roles ur ON ur.tenant_id=u.tenant_id AND ur.user_id=u.id "
            "WHERE u.tenant_id=%s GROUP BY u.tenant_id,u.id ORDER BY u.username",
            (tenant_id(),),
        )
    return [UserView.model_validate(row) for row in rows]


@router.post("/users", status_code=201)
async def add_user(payload: UserInput, db: ControlDB) -> UserView:
    async with db.pool.connection() as conn:
        return await create_user(conn, tenant_id(), payload)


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


@router.get("/roles")
async def list_roles(db: ControlDB) -> list[RoleView]:
    async with db.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT id FROM identity_roles WHERE tenant_id=%s ORDER BY name,id",
            (tenant_id(),),
        )
        return [await role_view(conn, row["id"]) for row in rows]


@router.post("/roles", status_code=201)
async def add_role(payload: RoleInput, db: ControlDB) -> RoleView:
    role_id = str(uuid4())
    async with db.pool.connection() as conn:
        await save_role(conn, tenant_id(), role_id, payload, create=True)
        return await role_view(conn, role_id)


@router.put("/roles/{role_id}")
async def update_role(role_id: str, payload: RoleInput, db: ControlDB) -> RoleView:
    async with db.pool.connection() as conn:
        await save_role(conn, tenant_id(), role_id, payload)
        return await role_view(conn, role_id)
