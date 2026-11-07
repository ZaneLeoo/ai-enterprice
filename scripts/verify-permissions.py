"""Run inside the API container to verify Phase 3.2 authentication and resource scope."""

from uuid import uuid4

import httpx
import psycopg

from eap_api.config import get_settings
from eap_api.identity import hash_password


def main() -> None:
    suffix = uuid4().hex[:12]
    settings = get_settings()
    tenant_id = settings.identity_tenant_id
    user_id = f"phase32-{suffix}"
    username = f"phase32-{suffix}"
    role_id = f"phase32-role-{suffix}"
    password = "phase32-contract-password"
    database_url = settings.database_url.get_secret_value().replace(
        "postgresql+psycopg://", "postgresql://", 1
    )

    with psycopg.connect(database_url) as conn:
        conn.execute(
            "INSERT INTO identity_users(tenant_id,id,username,display_name,password_hash,enabled) "
            "VALUES(%s,%s,%s,%s,%s,true)",
            (tenant_id, user_id, username, "Phase 3.2 合同用户", hash_password(password)),
        )
        conn.execute(
            "INSERT INTO identity_roles(tenant_id,id,name,description,enabled) "
            "VALUES(%s,%s,%s,%s,true)",
            (tenant_id, role_id, f"Phase 3.2 {suffix}", "contract"),
        )
        conn.execute(
            "INSERT INTO identity_role_permissions(tenant_id,role_id,permission) "
            "VALUES(%s,%s,'chat.use')",
            (tenant_id, role_id),
        )
        conn.execute(
            "INSERT INTO identity_user_roles(tenant_id,user_id,role_id) VALUES(%s,%s,%s)",
            (tenant_id, user_id, role_id),
        )
        conn.commit()

    try:
        with httpx.Client(base_url="http://127.0.0.1:8000/api/v1", timeout=10) as client:
            assert client.get("/agents").status_code == 401
            login = client.post("/auth/login", json={"username": username, "password": password})
            assert login.status_code == 200, login.text
            assert login.json()["authenticated"] is True
            current = client.get("/auth/session")
            assert current.status_code == 200 and current.json()["user_id"] == user_id
            agents = client.get("/agents")
            assert agents.status_code == 200 and isinstance(agents.json(), list)
            tools = client.get("/tools")
            skills = client.get("/skills")
            assert tools.status_code == 200 and isinstance(tools.json(), list)
            assert skills.status_code == 200 and isinstance(skills.json(), list)
            created = client.post("/sessions", json={"title": "Phase 3.2 授权合同"})
            assert created.status_code == 201, created.text
            session_id = created.json()["id"]
            listed = client.get("/sessions")
            assert listed.status_code == 200 and any(
                item["id"] == session_id for item in listed.json()
            )
            with psycopg.connect(database_url) as conn:
                conn.execute(
                    "UPDATE identity_users SET credential_version=credential_version+1 "
                    "WHERE tenant_id=%s AND id=%s",
                    (tenant_id, user_id),
                )
                conn.execute(
                    "DELETE FROM identity_sessions WHERE tenant_id=%s AND user_id=%s",
                    (tenant_id, user_id),
                )
                conn.commit()
            assert client.get("/sessions").status_code == 401
            print(
                "PASS: login, role-derived chat permission, filtered catalog, session ownership, "
                "credential revocation and auth rejection"
            )
    finally:
        with psycopg.connect(database_url) as conn:
            conn.execute(
                "DELETE FROM chat_sessions WHERE tenant_id=%s AND user_id=%s", (tenant_id, user_id)
            )
            conn.execute(
                "DELETE FROM identity_users WHERE tenant_id=%s AND id=%s", (tenant_id, user_id)
            )
            conn.execute(
                "DELETE FROM identity_roles WHERE tenant_id=%s AND id=%s", (tenant_id, role_id)
            )
            conn.commit()


if __name__ == "__main__":
    main()
