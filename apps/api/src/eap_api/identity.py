"""Local identity directory; all lookups are scoped by server-owned tenant IDs."""

import asyncio
import hashlib
import secrets
from dataclasses import dataclass
from typing import Annotated, Literal
from uuid import uuid4

from psycopg.errors import UniqueViolation
from pydantic import BaseModel, ConfigDict, Field, SecretStr, StringConstraints

from eap_api.admin_auth import PBKDF_ROUNDS
from eap_api.control_errors import ControlError
from eap_api.data_access import Conn, fetch_all, fetch_one
from eap_api.store import Identity

Username = Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9._-]{0,79}$")]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
ResourceType = Literal["agent", "skill", "tool", "knowledge_base", "ui_component"]


class UserInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: Username
    display_name: Label
    password: SecretStr = Field(min_length=12, max_length=512)


class UserView(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str
    tenant_id: str
    username: str
    display_name: str
    enabled: bool
    role_ids: list[str] = Field(default_factory=list)


class ResourceGrant(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    resource_type: ResourceType
    resource_id: str = Field(min_length=1, max_length=220, pattern=r"^[^*]+$")


class RoleInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Label
    description: str = Field(default="", max_length=500)
    enabled: bool = True
    permissions: list[str] = Field(default_factory=list, max_length=50)
    resources: list[ResourceGrant] = Field(default_factory=list[ResourceGrant], max_length=500)


@dataclass(frozen=True)
class Principal:
    identity: Identity
    username: str
    display_name: str
    role_ids: frozenset[str]
    permissions: frozenset[str]
    resources: frozenset[tuple[ResourceType, str]]

    def allows(self, resource_type: ResourceType, resource_id: str) -> bool:
        # Capability and resource grants must both exist, with no implicit
        # wildcard or administrative bypass for enterprise business resources.
        return (
            f"{resource_type}.use" in self.permissions
            and (resource_type, resource_id) in self.resources
        )


def hash_password(password: str) -> str:
    if not 12 <= len(password) <= 512:
        raise ControlError(422, "password_length", "密码长度须为 12–512 个字符。")
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF_ROUNDS)
    return f"pbkdf2-sha256${salt.hex()}${digest.hex()}"


async def create_user(conn: Conn, tenant_id: str, payload: UserInput) -> UserView:
    password_hash = await asyncio.to_thread(hash_password, payload.password.get_secret_value())
    try:
        async with conn.transaction():
            row = await fetch_one(
                conn,
                "INSERT INTO identity_users(tenant_id,id,username,display_name,password_hash,enabled) "
                "VALUES(%s,%s,%s,%s,%s,true) RETURNING *",
                (tenant_id, str(uuid4()), payload.username, payload.display_name, password_hash),
            )
    except UniqueViolation:
        raise ControlError(409, "username_exists", "此账号名称已存在。") from None
    assert row is not None
    return UserView.model_validate(row)


async def replace_user_roles(conn: Conn, identity: Identity, role_ids: list[str]) -> None:
    async with conn.transaction():
        user = await fetch_one(
            conn,
            "SELECT id FROM identity_users WHERE tenant_id=%s AND id=%s FOR UPDATE",
            (identity.tenant_id, identity.user_id),
        )
        if user is None:
            raise ControlError(404, "user_not_found", "账号不存在。")
        roles = await fetch_all(
            conn,
            "SELECT id FROM identity_roles WHERE tenant_id=%s AND id=ANY(%s) FOR SHARE",
            (identity.tenant_id, role_ids),
        )
        if {row["id"] for row in roles} != set(role_ids):
            raise ControlError(422, "role_not_found", "只能分配本企业存在的角色。")
        await conn.execute(
            "DELETE FROM identity_user_roles WHERE tenant_id=%s AND user_id=%s",
            (identity.tenant_id, identity.user_id),
        )
        for role_id in sorted(set(role_ids)):
            await conn.execute(
                "INSERT INTO identity_user_roles(tenant_id,user_id,role_id) VALUES(%s,%s,%s)",
                (identity.tenant_id, identity.user_id, role_id),
            )


async def save_role(
    conn: Conn, tenant_id: str, role_id: str, payload: RoleInput, *, create: bool = False
) -> None:
    async with conn.transaction():
        known = await fetch_all(conn, "SELECT code FROM identity_permissions")
        if not set(payload.permissions) <= {item["code"] for item in known}:
            raise ControlError(422, "unknown_permission", "包含未登记的权限点。")
        if create:
            await conn.execute(
                "INSERT INTO identity_roles(tenant_id,id,name,description,enabled) "
                "VALUES(%s,%s,%s,%s,%s)",
                (tenant_id, role_id, payload.name, payload.description, payload.enabled),
            )
        else:
            row = await fetch_one(
                conn,
                "UPDATE identity_roles SET name=%s,description=%s,enabled=%s,updated_at=now() "
                "WHERE tenant_id=%s AND id=%s RETURNING id",
                (payload.name, payload.description, payload.enabled, tenant_id, role_id),
            )
            if row is None:
                raise ControlError(404, "role_not_found", "角色不存在。")
        await conn.execute(
            "DELETE FROM identity_role_permissions WHERE tenant_id=%s AND role_id=%s",
            (tenant_id, role_id),
        )
        await conn.execute(
            "DELETE FROM identity_resource_grants WHERE tenant_id=%s AND role_id=%s",
            (tenant_id, role_id),
        )
        for permission in sorted(set(payload.permissions)):
            await conn.execute(
                "INSERT INTO identity_role_permissions(tenant_id,role_id,permission) "
                "VALUES(%s,%s,%s)",
                (tenant_id, role_id, permission),
            )
        for grant in set(payload.resources):
            await conn.execute(
                "INSERT INTO identity_resource_grants(tenant_id,role_id,resource_type,resource_id) "
                "VALUES(%s,%s,%s,%s)",
                (tenant_id, role_id, grant.resource_type, grant.resource_id),
            )


async def resolve_principal(conn: Conn, identity: Identity) -> Principal:
    user = await fetch_one(
        conn,
        "SELECT u.* FROM identity_users u JOIN identity_tenants t ON t.id=u.tenant_id "
        "WHERE u.tenant_id=%s AND u.id=%s AND u.enabled AND t.enabled",
        (identity.tenant_id, identity.user_id),
    )
    if user is None:
        raise ControlError(401, "identity_unavailable", "账号不可用，请重新登录。")
    roles = await fetch_all(
        conn,
        "SELECT r.id FROM identity_user_roles ur JOIN identity_roles r "
        "ON r.tenant_id=ur.tenant_id AND r.id=ur.role_id "
        "WHERE ur.tenant_id=%s AND ur.user_id=%s AND r.enabled",
        (identity.tenant_id, identity.user_id),
    )
    role_ids = [row["id"] for row in roles]
    permissions = await fetch_all(
        conn,
        "SELECT DISTINCT permission FROM identity_role_permissions "
        "WHERE tenant_id=%s AND role_id=ANY(%s)",
        (identity.tenant_id, role_ids),
    )
    grants = await fetch_all(
        conn,
        "SELECT DISTINCT resource_type,resource_id FROM identity_resource_grants "
        "WHERE tenant_id=%s AND role_id=ANY(%s)",
        (identity.tenant_id, role_ids),
    )
    return Principal(
        identity=identity,
        username=user["username"],
        display_name=user["display_name"],
        role_ids=frozenset(role_ids),
        permissions=frozenset(row["permission"] for row in permissions),
        resources=frozenset((row["resource_type"], row["resource_id"]) for row in grants),
    )


async def set_user_access(
    conn: Conn, identity: Identity, *, enabled: bool, password: SecretStr | None = None
) -> None:
    password_hash = (
        await asyncio.to_thread(hash_password, password.get_secret_value())
        if password is not None
        else None
    )
    async with conn.transaction():
        existing = await fetch_one(
            conn,
            "SELECT password_hash FROM identity_users WHERE tenant_id=%s AND id=%s FOR UPDATE",
            (identity.tenant_id, identity.user_id),
        )
        if existing is None:
            raise ControlError(404, "user_not_found", "账号不存在。")
        if enabled and not (password_hash or existing["password_hash"]):
            raise ControlError(409, "password_required", "启用历史账号前须先设置密码。")
        row = await fetch_one(
            conn,
            "UPDATE identity_users SET enabled=%s,password_hash=COALESCE(%s,password_hash),"
            "credential_version=credential_version+1,updated_at=now() "
            "WHERE tenant_id=%s AND id=%s RETURNING id",
            (enabled, password_hash, identity.tenant_id, identity.user_id),
        )
        if row is None:
            raise ControlError(404, "user_not_found", "账号不存在。")
        await conn.execute(
            "DELETE FROM identity_sessions WHERE tenant_id=%s AND user_id=%s",
            (identity.tenant_id, identity.user_id),
        )
