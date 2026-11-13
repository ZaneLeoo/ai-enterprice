"""Local identity directory; all lookups are scoped by server-owned tenant IDs."""

import asyncio
import hashlib
import secrets
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated
from uuid import uuid4

from psycopg.errors import IntegrityError, UniqueViolation
from pydantic import BaseModel, ConfigDict, Field, SecretStr, StringConstraints

from eap_api.admin_auth import PBKDF_ROUNDS
from eap_api.control_errors import ControlError
from eap_api.data_access import Conn, fetch_all, fetch_one
from eap_api.store import Identity

Username = Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9._-]{0,79}$")]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
TenantCode = Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9._-]{0,79}$")]
AgentId = Annotated[str, StringConstraints(min_length=1, max_length=80, pattern=r"^[^*]+$")]


class DirectoryInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: TenantCode
    name: Label
    description: str = Field(default="", max_length=500)
    enabled: bool = True


class DirectoryView(BaseModel):
    id: str
    code: str
    name: str
    description: str = ""
    enabled: bool
    member_count: int = 0
    department_count: int = 0
    role_count: int = 0
    organization_count: int = 0
    created_at: str | None = None
    updated_at: str | None = None


class UserInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: Username
    display_name: Label
    password: SecretStr = Field(min_length=12, max_length=512)
    department_id: str | None = Field(default=None, min_length=1, max_length=80)


class UserView(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str
    tenant_id: str
    username: str
    display_name: str
    enabled: bool
    role_ids: list[str] = Field(default_factory=list)
    department_id: str | None = None
    department_code: str | None = None
    department_name: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class DepartmentInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9._-]{0,79}$")]
    name: Label
    parent_id: str | None = Field(default=None, min_length=1, max_length=80)
    enabled: bool = True
    organization_id: str | None = Field(default=None, min_length=1, max_length=80)


class DepartmentView(BaseModel):
    id: str
    tenant_id: str
    code: str
    name: str
    parent_id: str | None = None
    enabled: bool
    member_count: int = 0
    organization_id: str | None = None
    organization_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class RoleInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Label
    description: str = Field(default="", max_length=500)
    enabled: bool = True
    permissions: list[str] = Field(default_factory=list, max_length=50)
    agent_ids: list[AgentId] = Field(default_factory=list, max_length=500)


@dataclass(frozen=True)
class Principal:
    identity: Identity
    username: str
    display_name: str
    role_ids: frozenset[str]
    permissions: frozenset[str]
    agent_ids: frozenset[str]

    def allows_agent(self, agent_id: str) -> bool:
        # Agent is the only member-facing resource boundary. Tools, Skills,
        # knowledge bases and UI components are inherited from the selected
        # Agent version and never appear in a role grant.
        return "agent.use" in self.permissions and agent_id in self.agent_ids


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
            if payload.department_id:
                department = await fetch_one(
                    conn,
                    "SELECT id FROM identity_departments WHERE tenant_id=%s AND id=%s FOR KEY SHARE",
                    (tenant_id, payload.department_id),
                )
                if department is None:
                    raise ControlError(422, "department_not_found", "只能选择本组织内的部门。")
            row = await fetch_one(
                conn,
                "INSERT INTO identity_users(tenant_id,id,username,display_name,password_hash,"
                "department_id,enabled) VALUES(%s,%s,%s,%s,%s,%s,true) RETURNING *",
                (
                    tenant_id,
                    str(uuid4()),
                    payload.username,
                    payload.display_name,
                    password_hash,
                    payload.department_id,
                ),
            )
    except UniqueViolation:
        raise ControlError(409, "username_exists", "此账号名称已存在。") from None
    assert row is not None
    return UserView.model_validate(row)


async def save_user_profile(
    conn: Conn, identity: Identity, *, display_name: str, department_id: str | None
) -> None:
    async with conn.transaction():
        if department_id:
            department = await fetch_one(
                conn,
                "SELECT id FROM identity_departments WHERE tenant_id=%s AND id=%s FOR KEY SHARE",
                (identity.tenant_id, department_id),
            )
            if department is None:
                raise ControlError(422, "department_not_found", "只能选择本组织内的部门。")
        row = await fetch_one(
            conn,
            "UPDATE identity_users SET display_name=%s,department_id=%s,updated_at=now() "
            "WHERE tenant_id=%s AND id=%s RETURNING id",
            (display_name, department_id, identity.tenant_id, identity.user_id),
        )
        if row is None:
            raise ControlError(404, "user_not_found", "账号不存在。")


async def save_department(
    conn: Conn,
    tenant_id: str,
    department_id: str,
    payload: DepartmentInput,
    *,
    create: bool = False,
) -> None:
    async with conn.transaction():
        # Serialize hierarchy edits within a tenant so concurrent moves cannot
        # each validate an old tree and introduce a cycle together.
        tenant = await fetch_one(
            conn, "SELECT id FROM identity_tenants WHERE id=%s FOR NO KEY UPDATE", (tenant_id,)
        )
        if tenant is None:
            raise ControlError(404, "organization_not_found", "组织不存在。")
        organization_id = payload.organization_id or tenant_id
        organization = await fetch_one(
            conn,
            "SELECT id FROM identity_organizations WHERE tenant_id=%s AND id=%s",
            (tenant_id, organization_id),
        )
        if organization is None:
            raise ControlError(422, "organization_not_found", "请选择本租户内的组织。")
        duplicate = await fetch_one(
            conn,
            "SELECT id FROM identity_departments WHERE tenant_id=%s AND organization_id=%s AND code=%s AND id<>%s",
            (tenant_id, organization_id, payload.code, department_id),
        )
        if duplicate is not None:
            raise ControlError(409, "department_code_exists", "本组织内已存在此部门编码。")
        if payload.parent_id == department_id:
            raise ControlError(422, "department_cycle", "部门不能把自己设为上级。")
        if payload.parent_id:
            parent = await fetch_one(
                conn,
                "SELECT id FROM identity_departments WHERE tenant_id=%s AND organization_id=%s AND id=%s",
                (tenant_id, organization_id, payload.parent_id),
            )
            if parent is None:
                raise ControlError(422, "parent_department_not_found", "上级部门不存在。")
            if not create:
                cycle = await fetch_one(
                    conn,
                    """
                    WITH RECURSIVE descendants AS (
                        SELECT id FROM identity_departments WHERE tenant_id=%s AND id=%s
                        UNION
                        SELECT d.id FROM identity_departments d
                        JOIN descendants x ON d.parent_id=x.id AND d.tenant_id=%s
                    )
                    SELECT id FROM descendants WHERE id=%s
                    """,
                    (tenant_id, department_id, tenant_id, payload.parent_id),
                )
                if cycle is not None:
                    raise ControlError(422, "department_cycle", "不能把下级部门设为上级。")
        if create:
            await conn.execute(
                "INSERT INTO identity_departments(tenant_id,id,organization_id,code,name,parent_id,enabled) "
                "VALUES(%s,%s,%s,%s,%s,%s,%s)",
                (
                    tenant_id,
                    department_id,
                    organization_id,
                    payload.code,
                    payload.name,
                    payload.parent_id,
                    payload.enabled,
                ),
            )
        else:
            row = await fetch_one(
                conn,
                "UPDATE identity_departments SET organization_id=%s,code=%s,name=%s,parent_id=%s,enabled=%s,"
                "updated_at=now() WHERE tenant_id=%s AND id=%s RETURNING id",
                (
                    organization_id,
                    payload.code,
                    payload.name,
                    payload.parent_id,
                    payload.enabled,
                    tenant_id,
                    department_id,
                ),
            )
            if row is None:
                raise ControlError(404, "department_not_found", "部门不存在。")


async def delete_department(conn: Conn, tenant_id: str, department_id: str) -> None:
    async with conn.transaction():
        await conn.execute(
            "SELECT id FROM identity_tenants WHERE id=%s FOR NO KEY UPDATE", (tenant_id,)
        )
        department = await fetch_one(
            conn,
            "SELECT id FROM identity_departments WHERE tenant_id=%s AND id=%s FOR UPDATE",
            (tenant_id, department_id),
        )
        if department is None:
            raise ControlError(404, "department_not_found", "部门不存在。")
        children = await fetch_one(
            conn,
            "SELECT 1 FROM identity_departments WHERE tenant_id=%s AND parent_id=%s LIMIT 1",
            (tenant_id, department_id),
        )
        members = await fetch_one(
            conn,
            "SELECT 1 FROM identity_users WHERE tenant_id=%s AND department_id=%s LIMIT 1",
            (tenant_id, department_id),
        )
        if children or members:
            raise ControlError(409, "department_in_use", "部门仍有下级部门或人员，不能删除。")
        row = await fetch_one(
            conn,
            "DELETE FROM identity_departments WHERE tenant_id=%s AND id=%s RETURNING id",
            (tenant_id, department_id),
        )
        if row is None:
            raise ControlError(404, "department_not_found", "部门不存在。")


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
            "DELETE FROM identity_role_agents WHERE tenant_id=%s AND role_id=%s",
            (tenant_id, role_id),
        )
        for permission in sorted(set(payload.permissions)):
            await conn.execute(
                "INSERT INTO identity_role_permissions(tenant_id,role_id,permission) "
                "VALUES(%s,%s,%s)",
                (tenant_id, role_id, permission),
            )
        agent_ids = sorted(set(payload.agent_ids))
        agents = await fetch_all(
            conn,
            "SELECT id FROM control_agents WHERE id=ANY(%s)",
            (agent_ids,),
        )
        if {row["id"] for row in agents} != set(agent_ids):
            raise ControlError(422, "agent_grant_invalid", "只能分配已存在的 Agent。")
        for agent_id in agent_ids:
            await conn.execute(
                "INSERT INTO identity_role_agents(tenant_id,role_id,agent_id) VALUES(%s,%s,%s)",
                (tenant_id, role_id, agent_id),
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
        "SELECT DISTINCT agent_id FROM identity_role_agents WHERE tenant_id=%s AND role_id=ANY(%s)",
        (identity.tenant_id, role_ids),
    )
    return Principal(
        identity=identity,
        username=user["username"],
        display_name=user["display_name"],
        role_ids=frozenset(role_ids),
        permissions=frozenset(row["permission"] for row in permissions),
        agent_ids=frozenset(row["agent_id"] for row in grants),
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


async def delete_user(conn: Conn, identity: Identity) -> None:
    async with conn.transaction():
        history = await fetch_one(
            conn,
            "SELECT 1 FROM chat_sessions WHERE tenant_id=%s AND user_id=%s LIMIT 1",
            (identity.tenant_id, identity.user_id),
        )
        if history:
            raise ControlError(
                409, "user_has_history", "人员已有会话或业务记录，请停用账号以保留历史。"
            )
        row = await fetch_one(
            conn,
            "DELETE FROM identity_users WHERE tenant_id=%s AND id=%s RETURNING id",
            (identity.tenant_id, identity.user_id),
        )
        if row is None:
            raise ControlError(404, "user_not_found", "人员不存在。")


async def delete_role(conn: Conn, tenant_id: str, role_id: str) -> None:
    async with conn.transaction():
        assigned = await fetch_one(
            conn,
            "SELECT 1 FROM identity_user_roles WHERE tenant_id=%s AND role_id=%s LIMIT 1",
            (tenant_id, role_id),
        )
        if assigned:
            raise ControlError(409, "role_in_use", "角色仍分配给人员，请先解除人员角色。")
        row = await fetch_one(
            conn,
            "DELETE FROM identity_roles WHERE tenant_id=%s AND id=%s RETURNING id",
            (tenant_id, role_id),
        )
        if row is None:
            raise ControlError(404, "role_not_found", "角色不存在。")


async def save_directory(
    conn: Conn, directory_id: str, payload: DirectoryInput, *, create: bool = False
) -> None:
    try:
        if create:
            await conn.execute(
                "INSERT INTO identity_tenants(id,code,name,description,enabled) VALUES(%s,%s,%s,%s,%s)",
                (directory_id, payload.code, payload.name, payload.description, payload.enabled),
            )
        else:
            row = await fetch_one(
                conn,
                "UPDATE identity_tenants SET code=%s,name=%s,description=%s,enabled=%s,updated_at=now() "
                "WHERE id=%s RETURNING id",
                (payload.code, payload.name, payload.description, payload.enabled, directory_id),
            )
            if row is None:
                raise ControlError(404, "directory_not_found", "目录不存在。")
    except UniqueViolation:
        raise ControlError(409, "directory_code_exists", "此编码已存在。") from None


async def delete_directory(conn: Conn, directory_id: str, *, organization: bool = False) -> None:
    try:
        async with conn.transaction():
            row = await fetch_one(
                conn, "SELECT id FROM identity_tenants WHERE id=%s FOR UPDATE", (directory_id,)
            )
            if row is None:
                raise ControlError(404, "directory_not_found", "目录不存在。")
            members = await fetch_one(
                conn,
                "SELECT 1 FROM identity_users WHERE tenant_id=%s LIMIT 1",
                (directory_id,),
            )
            departments = await fetch_one(
                conn,
                "SELECT 1 FROM identity_departments WHERE tenant_id=%s LIMIT 1",
                (directory_id,),
            )
            roles = await fetch_one(
                conn,
                "SELECT 1 FROM identity_roles WHERE tenant_id=%s LIMIT 1",
                (directory_id,),
            )
            if organization and (members or departments or roles):
                raise ControlError(
                    409, "organization_in_use", "组织仍有人员、部门或角色，请先迁移数据或停用组织。"
                )
            await conn.execute("DELETE FROM identity_tenants WHERE id=%s", (directory_id,))
    except IntegrityError:
        raise ControlError(
            409, "directory_in_use", "目录仍有关联业务数据，请先停用或迁移数据。"
        ) from None
