"""Phase 3.1 data model checks in a disposable PostgreSQL database."""

import asyncio
import os
from uuid import uuid4

import psycopg
from alembic import command
from alembic.config import Config
from psycopg import sql
from psycopg.errors import ForeignKeyViolation
from pydantic import SecretStr
from sqlalchemy.engine import make_url

from eap_api.admin_auth import password_matches
from eap_api.config import get_settings
from eap_api.control_errors import ControlError
from eap_api.identity import (
    RoleInput,
    UserInput,
    create_user,
    replace_user_roles,
    resolve_principal,
    save_role,
    set_user_access,
)
from eap_api.store import ChatStore, Identity


async def verify(database_url):
    store = ChatStore(database_url)
    await store.open()
    try:
        async with store.pool.connection() as conn:
            await conn.execute(
                "INSERT INTO identity_tenants(id,name) VALUES('other','其他企业')"
            )
            payload = UserInput(
                username="operator",
                display_name="操作员",
                password="identity-test-only-password",
            )
            user = await create_user(conn, "demo-enterprise", payload)
            other = await create_user(conn, "other", payload)
            identity = Identity(user.tenant_id, user.id)
            other_identity = Identity(other.tenant_id, other.id)
            row = await (
                await conn.execute(
                    "SELECT password_hash FROM identity_users WHERE tenant_id=%s AND id=%s",
                    (identity.tenant_id, identity.user_id),
                )
            ).fetchone()
            assert password_matches(
                payload.password.get_secret_value(), row["password_hash"]
            )
            assert "password" not in user.model_dump_json()
            assert not (await resolve_principal(conn, identity)).permissions
            role = RoleInput.model_validate(
                {
                    "name": "工单查询",
                    "permissions": ["chat.use", "agent.use", "tool.use"],
                    "resources": [
                        {"resource_type": "agent", "resource_id": "mes-agent"},
                        {"resource_type": "tool", "resource_id": "mes-tool"},
                    ],
                }
            )
            # Identical role IDs in different tenants must remain separate.
            await save_role(conn, "demo-enterprise", "operator", role, create=True)
            await save_role(
                conn, "other", "operator", RoleInput(name="无资源角色"), create=True
            )
            await save_role(conn, "other", "other-only", role, create=True)
            await replace_user_roles(conn, identity, ["operator"])
            await replace_user_roles(conn, other_identity, ["operator"])
            allowed = await resolve_principal(conn, identity)
            assert allowed.allows("agent", "mes-agent") and allowed.allows(
                "tool", "mes-tool"
            )
            assert not allowed.allows("agent", "another-agent")
            assert not (await resolve_principal(conn, other_identity)).allows(
                "tool", "mes-tool"
            )
            try:
                await replace_user_roles(conn, identity, ["other-only"])
            except ControlError as error:
                assert error.code == "role_not_found"
            else:
                raise AssertionError("cross-tenant role assignment accepted")
            assert (await resolve_principal(conn, identity)).allows(
                "agent", "mes-agent"
            )
            # The composite FK also rejects crossing tenants outside the service.
            try:
                async with conn.transaction():
                    await conn.execute(
                        "INSERT INTO identity_user_roles(tenant_id,user_id,role_id) VALUES(%s,%s,%s)",
                        ("other", identity.user_id, "operator"),
                    )
            except ForeignKeyViolation:
                pass
            else:
                raise AssertionError("database accepted cross-tenant role membership")
            try:
                await save_role(
                    conn,
                    "demo-enterprise",
                    "operator",
                    RoleInput(
                        name="invalid",
                        permissions=["arbitrary.permission"],
                        resources=[],
                    ),
                )
            except ControlError as error:
                assert error.code == "unknown_permission"
            else:
                raise AssertionError("unknown permission accepted")
            assert (await resolve_principal(conn, identity)).allows(
                "agent", "mes-agent"
            )
            await save_role(
                conn,
                "demo-enterprise",
                "operator",
                role.model_copy(update={"enabled": False}),
            )
            assert not (await resolve_principal(conn, identity)).permissions
            await save_role(conn, "demo-enterprise", "operator", role)
            await conn.execute(
                "INSERT INTO identity_sessions(token_hash,tenant_id,user_id,credential_version,expires_at) "
                "VALUES(%s,%s,%s,1,now()+interval '1 hour')",
                ("f" * 64, identity.tenant_id, identity.user_id),
            )
            await set_user_access(conn, identity, enabled=False)
            try:
                await resolve_principal(conn, identity)
            except ControlError as error:
                assert error.code == "identity_unavailable"
            else:
                raise AssertionError("disabled user accepted")
            count = await (
                await conn.execute("SELECT count(*) AS n FROM identity_sessions")
            ).fetchone()
            assert count["n"] == 0
            await set_user_access(
                conn,
                identity,
                enabled=True,
                password=SecretStr("reset-test-only-password"),
            )
            assert (await resolve_principal(conn, identity)).allows(
                "agent", "mes-agent"
            )
            await conn.execute(
                "UPDATE identity_tenants SET enabled=false WHERE id='demo-enterprise'"
            )
            try:
                await resolve_principal(conn, identity)
            except ControlError as error:
                assert error.code == "identity_unavailable"
            else:
                raise AssertionError("disabled tenant accepted")
        print(
            "PASS: salted accounts, default deny, capability/resource intersection, tenant FKs, atomic role updates, revocation"
        )
    finally:
        await store.close()


def main():
    original = get_settings().database_url.get_secret_value()
    base = make_url(original)
    target = "eap_identity_check_" + uuid4().hex
    admin_url = base.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )
    test_url = base.set(database=target).render_as_string(hide_password=False)
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ["EAP_DATABASE_URL"] = test_url
            get_settings.cache_clear()
            config = Config("alembic.ini")
            command.upgrade(config, "0009_session_lifecycle")
            # Existing chats retain their owner IDs; migration creates disabled
            # placeholders without a usable password or automatic role grants.
            with psycopg.connect(
                test_url.replace("postgresql+psycopg://", "postgresql://")
            ) as fixture:
                fixture.execute(
                    "INSERT INTO chat_sessions(id,tenant_id,user_id,thread_id,title) "
                    "VALUES('legacy','demo-enterprise','demo-user','legacy-thread','历史会话')"
                )
            command.upgrade(config, "head")
            with psycopg.connect(
                test_url.replace("postgresql+psycopg://", "postgresql://")
            ) as check:
                assert check.execute(
                    "SELECT enabled,password_hash FROM identity_users WHERE id='demo-user'"
                ).fetchone() == (False, None)
                assert (
                    check.execute(
                        "SELECT user_id FROM chat_sessions WHERE id='legacy'"
                    ).fetchone()[0]
                    == "demo-user"
                )
            asyncio.run(verify(test_url))
            command.downgrade(config, "0009_session_lifecycle")
            command.upgrade(config, "head")
            print(
                "PASS: legacy ownership preserved; identity migration upgrade -> downgrade -> upgrade"
            )
        finally:
            os.environ["EAP_DATABASE_URL"] = original
            get_settings.cache_clear()
            assert target.startswith("eap_identity_check_") and len(target) == 51
            conn.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


if __name__ == "__main__":
    main()
