"""Local-only stdin bootstrap for a Chat test user and published Agents."""

import asyncio
import json
import sys
from typing import Any

from pydantic import BaseModel, ConfigDict, SecretStr

from eap_api.agent_ownership import AGENT_TENANT_SQL, AGENT_VERSIONS_JOIN
from eap_api.config import get_settings
from eap_api.control_db import fetch_one
from eap_api.identity import (
    RoleInput,
    UserInput,
    create_user,
    replace_user_roles,
    save_role,
    set_user_access,
)
from eap_api.store import ChatStore, Identity

ROLE_ID = "local-chat-user"


class BootstrapInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: str
    display_name: str
    password: str


async def bootstrap(payload: BootstrapInput) -> dict[str, Any]:
    settings = get_settings()
    tenant_id = settings.identity_tenant_id
    store = ChatStore(settings.database_url.get_secret_value())
    await store.open()
    try:
        async with store.pool.connection() as conn, conn.transaction():
            user_payload = UserInput(
                username=payload.username,
                display_name=payload.display_name,
                password=SecretStr(payload.password),
            )
            existing = await fetch_one(
                conn,
                "SELECT id FROM identity_users WHERE tenant_id=%s AND username=%s",
                (tenant_id, payload.username),
            )
            if existing is None:
                user = await create_user(
                    conn,
                    tenant_id,
                    user_payload,
                )
                user_id = user.id
            else:
                user_id = existing["id"]
                await set_user_access(
                    conn,
                    Identity(tenant_id, user_id),
                    enabled=True,
                    password=user_payload.password,
                )

            role_exists = await fetch_one(
                conn,
                "SELECT id FROM identity_roles WHERE tenant_id=%s AND id=%s",
                (tenant_id, ROLE_ID),
            )
            if role_exists is None:
                role = RoleInput(
                    name="本地 Chat 用户",
                    description="由 init-user.ps1 创建的本地测试角色",
                )
                await save_role(conn, tenant_id, ROLE_ID, role, create=True)
                await conn.execute(
                    "INSERT INTO identity_role_agents(tenant_id,role_id,agent_id) "
                    f"SELECT %s,%s,a.id FROM control_agents a {AGENT_VERSIONS_JOIN} "
                    f"WHERE a.enabled AND v.version IS NOT NULL AND {AGENT_TENANT_SQL}=%s "
                    "ON CONFLICT DO NOTHING",
                    (tenant_id, ROLE_ID, tenant_id, tenant_id),
                )
            await replace_user_roles(conn, Identity(tenant_id, user_id), [ROLE_ID])
            return {
                "username": payload.username,
                "user_id": user_id,
                "role_id": ROLE_ID,
            }
    finally:
        await store.close()


def main() -> None:
    payload = BootstrapInput.model_validate(json.load(sys.stdin))
    result = asyncio.run(bootstrap(payload))
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
