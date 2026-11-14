"""Persistent local user sessions and the authenticated principal dependency."""

import asyncio
import functools
import secrets
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr, StringConstraints

from eap_api.admin_auth import password_matches, token_digest
from eap_api.config import get_settings
from eap_api.control_errors import ControlError
from eap_api.data_access import Conn, fetch_all, fetch_one
from eap_api.identity import Principal, hash_password, resolve_principal
from eap_api.store import ChatStore, Identity, StoreError

USER_COOKIE = "eap_user_session"
USER_SESSION_SECONDS = 8 * 3600
AUTH_PATH = "/api/v1/auth"
# Bound the tenant scan so a single lookup cannot turn into an unbounded password check.
TENANT_CANDIDATE_LIMIT = 8


class UserLogin(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tenant_code: Annotated[
        str | None, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
    ] = None
    username: str = Field(min_length=1, max_length=80)
    password: SecretStr = Field(min_length=1, max_length=512)


class TenantLookup(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    password: SecretStr = Field(min_length=1, max_length=512)


class TenantChoice(BaseModel):
    code: str
    name: str


class TenantChoices(BaseModel):
    tenants: list[TenantChoice]


class UserSession(BaseModel):
    authenticated: bool
    tenant_id: str | None = None
    tenant_code: str | None = None
    user_id: str | None = None
    username: str | None = None
    display_name: str | None = None


def get_identity_store(request: Request) -> ChatStore:
    store: ChatStore | None = getattr(request.app.state, "chat_store", None)
    if store is None:
        raise StoreError("chat_not_ready", 503)
    return store


async def tenant_code(conn: Conn, tenant_id: str) -> str:
    row = await fetch_one(conn, "SELECT code FROM identity_tenants WHERE id=%s", (tenant_id,))
    return row["code"] if row is not None else tenant_id


async def get_principal(request: Request) -> Principal:
    token = request.cookies.get(USER_COOKIE)
    if not token:
        raise ControlError(401, "user_auth_required", "请先登录工作助手。")
    store = get_identity_store(request)
    token_hash = token_digest(token)
    async with store.pool.connection() as conn:
        row = await fetch_one(
            conn,
            "SELECT s.tenant_id,s.user_id FROM identity_sessions s "
            "JOIN identity_users u ON u.tenant_id=s.tenant_id AND u.id=s.user_id "
            "JOIN identity_tenants t ON t.id=s.tenant_id "
            "WHERE s.token_hash=%s AND s.expires_at>now() AND u.enabled AND t.enabled "
            "AND s.credential_version=u.credential_version",
            (token_hash,),
        )
        if row is None:
            raise ControlError(401, "user_auth_required", "登录已失效，请重新登录。")
        principal = await resolve_principal(conn, Identity(row["tenant_id"], row["user_id"]))
        request.state.principal = principal
        return principal


PrincipalDep = Annotated[Principal, Depends(get_principal)]


async def get_identity(principal: PrincipalDep) -> Identity:
    return principal.identity


IdentityDep = Annotated[Identity, Depends(get_identity)]


def require_permission(principal: Principal, permission: str) -> None:
    if permission not in principal.permissions:
        raise ControlError(403, "permission_denied", "当前账号没有执行此操作的权限。")


async def create_user_session(
    store: ChatStore, username: str, password: str, *, tenant_code: str | None = None
) -> tuple[str, Principal]:
    async with store.pool.connection() as conn:
        row = await fetch_one(
            conn,
            "SELECT u.* FROM identity_users u JOIN identity_tenants t ON t.id=u.tenant_id "
            "WHERE (t.code=%s OR t.id=%s) AND u.username=%s AND u.enabled AND t.enabled",
            (
                tenant_code if tenant_code is not None else get_settings().identity_tenant_id,
                tenant_code if tenant_code is not None else get_settings().identity_tenant_id,
                username,
            ),
        )
        if row is None or not row["password_hash"]:
            raise ControlError(401, "invalid_credentials", "账号或密码不正确。")
        valid = await asyncio.to_thread(password_matches, password, row["password_hash"])
        if not valid:
            raise ControlError(401, "invalid_credentials", "账号或密码不正确。")
        token = secrets.token_urlsafe(32)
        await conn.execute(
            "INSERT INTO identity_sessions(token_hash,tenant_id,user_id,credential_version,expires_at) "
            "VALUES(%s,%s,%s,%s,now()+(%s * interval '1 second'))",
            (
                token_digest(token),
                row["tenant_id"],
                row["id"],
                row["credential_version"],
                USER_SESSION_SECONDS,
            ),
        )
        principal = await resolve_principal(conn, Identity(row["tenant_id"], row["id"]))
        return token, principal


async def revoke_user_session(store: ChatStore, token: str | None) -> None:
    if not token:
        return
    async with store.pool.connection() as conn:
        await conn.execute(
            "DELETE FROM identity_sessions WHERE token_hash=%s", (token_digest(token),)
        )


router = APIRouter(prefix=AUTH_PATH, tags=["user-auth"])


@router.get("/session", response_model=UserSession)
async def session(request: Request) -> UserSession:
    try:
        principal = await get_principal(request)
    except ControlError as error:
        if error.status == 401:
            return UserSession(authenticated=False)
        raise
    store = get_identity_store(request)
    async with store.pool.connection() as conn:
        code = await tenant_code(conn, principal.identity.tenant_id)
    return UserSession(
        authenticated=True,
        tenant_id=principal.identity.tenant_id,
        tenant_code=code,
        user_id=principal.identity.user_id,
        username=principal.username,
        display_name=principal.display_name,
    )


@functools.lru_cache(maxsize=1)
def timing_placeholder_hash() -> str:
    """A throwaway hash used to keep failed lookups as slow as successful ones."""
    return hash_password("timing-placeholder-not-a-real-password")


async def find_user_tenants(store: ChatStore, username: str, password: str) -> list[TenantChoice]:
    async with store.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT u.password_hash,t.code,t.name FROM identity_users u "
            "JOIN identity_tenants t ON t.id=u.tenant_id "
            "WHERE u.username=%s AND u.enabled AND t.enabled AND u.password_hash IS NOT NULL "
            "ORDER BY t.code LIMIT %s",
            (username, TENANT_CANDIDATE_LIMIT),
        )
    matches = await asyncio.gather(
        *(asyncio.to_thread(password_matches, password, row["password_hash"]) for row in rows)
    )
    found = [
        TenantChoice(code=row["code"], name=row["name"])
        for row, matched in zip(rows, matches, strict=True)
        if matched
    ]
    if not found:
        await asyncio.to_thread(password_matches, password, timing_placeholder_hash())
        raise ControlError(401, "invalid_credentials", "账号或密码不正确。")
    return found


@router.post("/tenants", response_model=TenantChoices)
async def lookup_tenants(payload: TenantLookup, request: Request) -> TenantChoices:
    """List the tenants where these credentials are valid.

    Tenant codes are only revealed after the password matches an enabled account,
    so this cannot be used to enumerate usernames or tenant membership.
    """
    store = get_identity_store(request)
    tenants = await find_user_tenants(store, payload.username, payload.password.get_secret_value())
    return TenantChoices(tenants=tenants)


@router.post("/login", response_model=UserSession)
async def login(payload: UserLogin, request: Request, response: Response) -> UserSession:
    store = get_identity_store(request)
    password = payload.password.get_secret_value()
    # A local name here would shadow the tenant_code() helper used below.
    requested_tenant = payload.tenant_code
    if not requested_tenant:
        # Without a tenant code the password decides: a username may exist in several
        # tenants, so only an unambiguous match may continue.
        matches = await find_user_tenants(store, payload.username, password)
        if len(matches) > 1:
            raise ControlError(409, "tenant_required", "该账号属于多个租户，请选择租户后登录。")
        requested_tenant = matches[0].code
    token, principal = await create_user_session(
        store,
        payload.username,
        password,
        tenant_code=requested_tenant,
    )
    await revoke_user_session(store, request.cookies.get(USER_COOKIE))
    response.set_cookie(
        USER_COOKIE,
        token,
        max_age=USER_SESSION_SECONDS,
        httponly=True,
        samesite="strict",
        secure=get_settings().admin_cookie_secure,
        path="/",
    )
    async with store.pool.connection() as conn:
        code = await tenant_code(conn, principal.identity.tenant_id)
    return UserSession(
        authenticated=True,
        tenant_id=principal.identity.tenant_id,
        tenant_code=code,
        user_id=principal.identity.user_id,
        username=principal.username,
        display_name=principal.display_name,
    )


@router.post("/logout", status_code=204)
async def logout(request: Request) -> Response:
    store = get_identity_store(request)
    await revoke_user_session(store, request.cookies.get(USER_COOKIE))
    response = Response(status_code=204)
    response.delete_cookie(
        USER_COOKIE,
        path="/",
        secure=get_settings().admin_cookie_secure,
        httponly=True,
        samesite="strict",
    )
    return response


__all__ = [
    "AUTH_PATH",
    "USER_COOKIE",
    "IdentityDep",
    "PrincipalDep",
    "UserSession",
    "get_identity",
    "get_identity_store",
    "get_principal",
    "require_permission",
    "router",
]
