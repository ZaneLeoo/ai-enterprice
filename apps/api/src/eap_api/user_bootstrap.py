"""Local-only stdin bootstrap for a Chat test user and current read-only resources."""

import asyncio
import json
import sys
from typing import Any

from pydantic import BaseModel, ConfigDict, SecretStr

from eap_api.config import get_settings
from eap_api.control_db import fetch_all, fetch_one
from eap_api.identity import (
    ResourceGrant,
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
        async with store.pool.connection() as conn:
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

            agents = await fetch_all(
                conn,
                "SELECT id FROM control_agents WHERE enabled AND published_version IS NOT NULL",
            )
            skills = await fetch_all(conn, "SELECT id FROM control_skills WHERE enabled")
            tools = await fetch_all(
                conn,
                "SELECT id FROM control_tools WHERE enabled AND current_version IS NOT NULL "
                "AND current_version=observed_version",
            )
            knowledge = await fetch_all(
                conn, "SELECT id FROM knowledge_bases WHERE tenant_id=%s AND enabled", (tenant_id,)
            )
            components = await fetch_all(
                conn,
                "SELECT id FROM control_ui_components WHERE enabled AND current_version IS NOT NULL",
            )
            resources = [
                *(ResourceGrant(resource_type="agent", resource_id=row["id"]) for row in agents),
                *(ResourceGrant(resource_type="skill", resource_id=row["id"]) for row in skills),
                *(ResourceGrant(resource_type="tool", resource_id=row["id"]) for row in tools),
                *(
                    ResourceGrant(resource_type="knowledge_base", resource_id=row["id"])
                    for row in knowledge
                ),
                *(
                    ResourceGrant(resource_type="ui_component", resource_id=row["id"])
                    for row in components
                ),
            ]
            role = RoleInput(
                name="本地 Chat 用户",
                description="由 init-user.ps1 创建的本地测试角色",
                permissions=[
                    "chat.use",
                    "agent.use",
                    "skill.use",
                    "tool.use",
                    "knowledge_base.use",
                    "ui_component.use",
                ],
                resources=resources,
            )
            role_exists = await fetch_one(
                conn,
                "SELECT id FROM identity_roles WHERE tenant_id=%s AND id=%s",
                (tenant_id, ROLE_ID),
            )
            await save_role(conn, tenant_id, ROLE_ID, role, create=role_exists is None)
            await replace_user_roles(conn, Identity(tenant_id, user_id), [ROLE_ID])
            return {
                "username": payload.username,
                "user_id": user_id,
                "role_id": ROLE_ID,
                "agents": len(agents),
                "skills": len(skills),
                "tools": len(tools),
                "knowledge_bases": len(knowledge),
                "ui_components": len(components),
            }
    finally:
        await store.close()


def main() -> None:
    payload = BootstrapInput.model_validate(json.load(sys.stdin))
    result = asyncio.run(bootstrap(payload))
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
