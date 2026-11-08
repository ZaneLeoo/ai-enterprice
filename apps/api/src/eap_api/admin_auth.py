"""Bootstrap administrator for the local console; enterprise auth follows in Phase 3."""

import asyncio
import hashlib
import hmac
import secrets
from time import monotonic
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from eap_api.config import Settings
from eap_api.control_errors import ControlError

COOKIE = "eap_admin_session"
ADMIN_PATH = "/api/v1/admin"
SESSION_SECONDS = 8 * 3600
PBKDF_ROUNDS = 600_000


def password_matches(password: str, encoded: str) -> bool:
    try:
        algorithm, salt_hex, digest_hex = encoded.split("$")
        salt, digest = bytes.fromhex(salt_hex), bytes.fromhex(digest_hex)
    except ValueError:
        return False
    if algorithm != "pbkdf2-sha256" or len(salt) != 16 or len(digest) != 32:
        return False
    actual = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF_ROUNDS)
    return hmac.compare_digest(actual, digest)


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class AdminAuth:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.sessions: dict[str, float] = {}
        self.attempts: list[float] = []

    @property
    def configured(self) -> bool:
        return bool(self.settings.admin_password_hash.get_secret_value())

    async def login(self, username: str, password: str) -> str:
        if not self.configured:
            raise ControlError(503, "admin_not_configured", "请先在服务端初始化管理员。")
        now = monotonic()
        self.attempts = [attempt for attempt in self.attempts if now - attempt < 60]
        if len(self.attempts) >= 8:
            raise ControlError(429, "login_rate_limited", "尝试次数过多，请稍后再试。")
        self.attempts.append(now)
        valid = await asyncio.to_thread(
            password_matches, password, self.settings.admin_password_hash.get_secret_value()
        )
        if not valid or not hmac.compare_digest(
            username.encode(), self.settings.admin_username.encode()
        ):
            raise ControlError(401, "invalid_credentials", "管理员账号或密码不正确。")
        self.attempts.clear()
        self.sessions = {key: expiry for key, expiry in self.sessions.items() if expiry > now}
        if len(self.sessions) >= 32:
            self.sessions.pop(next(iter(self.sessions)))
        token = secrets.token_urlsafe(32)
        self.sessions[token_digest(token)] = now + SESSION_SECONDS
        return token

    def valid(self, token: str | None) -> bool:
        if not token:
            return False
        key = token_digest(token)
        if self.sessions.get(key, 0) > monotonic():
            return True
        self.sessions.pop(key, None)
        return False

    def revoke(self, token: str | None) -> None:
        if token:
            self.sessions.pop(token_digest(token), None)


def get_auth(request: Request) -> AdminAuth:
    auth: AdminAuth = request.app.state.admin_auth
    return auth


AuthDep = Annotated[AdminAuth, Depends(get_auth)]


def check_origin(request: Request) -> None:
    if request.method in {"GET", "HEAD", "OPTIONS"}:
        return
    origin = request.headers.get("origin")
    host = request.headers.get("host")
    scheme = "https" if get_auth(request).settings.admin_cookie_secure else request.url.scheme
    if request.headers.get("sec-fetch-site") in {"cross-site", "same-site"} or (
        origin is not None and origin != f"{scheme}://{host}"
    ):
        raise ControlError(403, "invalid_origin", "此操作只能由管理后台发起。")


async def require_admin(request: Request, auth: AuthDep) -> str:
    check_origin(request)
    if not auth.valid(request.cookies.get(COOKIE)):
        raise ControlError(401, "admin_auth_required", "请登录管理后台。")
    request.state.admin_username = auth.settings.admin_username
    return auth.settings.admin_username


class AdminLogin(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: str = Field(min_length=1, max_length=80)
    password: SecretStr = Field(min_length=1, max_length=512)


class AdminSession(BaseModel):
    configured: bool
    username: str | None = None


router = APIRouter(prefix=ADMIN_PATH, tags=["admin-auth"])
protected = APIRouter(prefix=ADMIN_PATH, dependencies=[Depends(require_admin)], tags=["admin"])


@router.get("/session")
async def session(request: Request, auth: AuthDep) -> AdminSession:
    return AdminSession(
        configured=auth.configured,
        username=auth.settings.admin_username if auth.valid(request.cookies.get(COOKIE)) else None,
    )


@router.post("/login")
async def login(
    payload: AdminLogin, request: Request, response: Response, auth: AuthDep
) -> AdminSession:
    check_origin(request)
    token = await auth.login(payload.username, payload.password.get_secret_value())
    auth.revoke(request.cookies.get(COOKIE))
    response.set_cookie(
        COOKIE,
        token,
        max_age=SESSION_SECONDS,
        httponly=True,
        samesite="strict",
        secure=auth.settings.admin_cookie_secure,
        path=ADMIN_PATH,
    )
    return AdminSession(configured=True, username=auth.settings.admin_username)


@router.post("/logout", status_code=204)
async def logout(request: Request, auth: AuthDep) -> Response:
    check_origin(request)
    auth.revoke(request.cookies.get(COOKIE))
    response = Response(status_code=204)
    response.delete_cookie(
        COOKIE,
        path=ADMIN_PATH,
        secure=auth.settings.admin_cookie_secure,
        httponly=True,
        samesite="strict",
    )
    return response


@protected.get("/overview")
def overview() -> dict[str, str]:
    return {"status": "ok"}
