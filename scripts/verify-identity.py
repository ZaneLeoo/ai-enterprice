"""Phase 3.1 data model checks in a disposable PostgreSQL database."""

import asyncio
import os
from uuid import uuid4

import psycopg
from alembic import command
from alembic.config import Config
from eap_api.admin_auth import password_matches
from eap_api.config import get_settings
from eap_api.control_errors import ControlError
from eap_api.identity import (
    DepartmentInput,
    RoleInput,
    UserInput,
    create_user,
    delete_department,
    replace_user_roles,
    resolve_principal,
    save_department,
    save_role,
    save_user_profile,
    set_user_access,
)
from eap_api.identity_admin import list_departments, list_users
from eap_api.identity_auth import create_user_session, revoke_user_session
from eap_api.store import ChatStore, Identity
from psycopg import sql
from psycopg.errors import ForeignKeyViolation
from pydantic import SecretStr
from sqlalchemy.engine import make_url


async def verify_departments(store, identity, other_identity):
    tenant = identity.tenant_id
    async with store.pool.connection() as conn:
        root = DepartmentInput(code="production", name="生产部")
        await save_department(conn, tenant, "root", root, create=True)
        child = DepartmentInput(code="line", name="车间", parent_id="root")
        await save_department(conn, tenant, "child", child, create=True)
        # Hierarchy serialization must permit concurrent foreign-key references
        # to the same tenant while another transaction creates a member.
        async with conn.transaction():
            await save_department(conn, tenant, "root", root)
            async with (
                store.pool.connection() as member_conn,
                member_conn.transaction(),
            ):
                await member_conn.execute("SET LOCAL lock_timeout = '2s'")
                temporary = await create_user(
                    member_conn,
                    tenant,
                    UserInput(
                        username="concurrent-member",
                        display_name="并发人员",
                        password="identity-test-only-password",
                        department_id="child",
                    ),
                )
                await member_conn.execute(
                    "DELETE FROM identity_users WHERE tenant_id=%s AND id=%s",
                    (tenant, temporary.id),
                )
        await save_department(conn, other_identity.tenant_id, "root", root, create=True)
        await save_department(
            conn, other_identity.tenant_id, "other-only", child, create=True
        )
        for department_id, payload, code in [
            (
                "root",
                root.model_copy(update={"parent_id": "child"}),
                "department_cycle",
            ),
            ("root", root.model_copy(update={"parent_id": "root"}), "department_cycle"),
            (
                "root",
                root.model_copy(update={"parent_id": "other-only"}),
                "parent_department_not_found",
            ),
            (
                "root",
                root.model_copy(update={"code": "line"}),
                "department_code_exists",
            ),
        ]:
            try:
                await save_department(conn, tenant, department_id, payload)
            except ControlError as error:
                assert error.code == code
            else:
                raise AssertionError(f"invalid department update accepted: {code}")
        try:
            await save_user_profile(
                conn, identity, display_name="越界", department_id="other-only"
            )
        except ControlError as error:
            assert error.code == "department_not_found"
        else:
            raise AssertionError("cross-tenant user department accepted")
        try:
            async with conn.transaction():
                await conn.execute(
                    "UPDATE identity_users SET department_id='other-only' "
                    "WHERE tenant_id=%s AND id=%s",
                    (tenant, identity.user_id),
                )
        except ForeignKeyViolation:
            pass
        else:
            raise AssertionError("database accepted cross-tenant department membership")
        roles = (await resolve_principal(conn, identity)).role_ids
        await save_user_profile(
            conn, identity, display_name="计划员", department_id="child"
        )
        assert (await resolve_principal(conn, identity)).role_ids == roles
        for department_id in ["root", "child"]:
            try:
                await delete_department(conn, tenant, department_id)
            except ControlError as error:
                assert error.code == "department_in_use"
            else:
                raise AssertionError("occupied department deleted")
        await save_department(
            conn, tenant, "left", root.model_copy(update={"code": "left"}), create=True
        )
        await save_department(
            conn,
            tenant,
            "right",
            root.model_copy(update={"code": "right"}),
            create=True,
        )

    users = await list_users(store)
    member = next(user for user in users if user.id == identity.user_id)
    assert member.department_id == "child" and member.department_name == "车间"
    assert member.display_name == "计划员"
    departments = await list_departments(store)
    assert (
        next(
            department for department in departments if department.id == "child"
        ).member_count
        == 1
    )
    assert all(department.tenant_id == tenant for department in departments)

    async def move(department_id, parent_id):
        async with store.pool.connection() as conn:
            await save_department(
                conn,
                tenant,
                department_id,
                root.model_copy(update={"code": department_id, "parent_id": parent_id}),
            )

    results = await asyncio.gather(
        move("left", "right"), move("right", "left"), return_exceptions=True
    )
    assert sum(result is None for result in results) == 1
    assert (
        sum(
            isinstance(result, ControlError) and result.code == "department_cycle"
            for result in results
        )
        == 1
    )

    for expected_tenant in [tenant, other_identity.tenant_id]:
        token, principal = await create_user_session(
            store,
            "operator",
            "identity-test-only-password",
            tenant_code=expected_tenant,
        )
        assert principal.identity.tenant_id == expected_tenant
        await revoke_user_session(store, token)
    try:
        await create_user_session(
            store, "operator", "identity-test-only-password", tenant_code="missing"
        )
    except ControlError as error:
        assert error.code == "invalid_credentials"
    else:
        raise AssertionError("unknown tenant login accepted")

    async with store.pool.connection() as conn:
        await save_user_profile(
            conn, identity, display_name="计划员", department_id=None
        )
        await delete_department(conn, tenant, "child")
        await delete_department(conn, tenant, "root")
        assert (await resolve_principal(conn, identity)).role_ids == roles
    print(
        "PASS: department hierarchy, duplicate/cycle rejection, concurrent moves, tenant FKs, member listing and tenant login"
    )


async def verify(database_url):
    store = ChatStore(database_url)
    await store.open()
    try:
        async with store.pool.connection() as conn:
            await conn.execute(
                "INSERT INTO identity_tenants(id,code,name) VALUES('other','other','其他企业')"
            )
            await conn.execute("INSERT INTO identity_organizations(tenant_id,id,code,name) VALUES('other','other','other','其他企业')")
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
            await conn.execute("INSERT INTO control_models(id,display_name) VALUES('identity-model','Identity')")
            await conn.execute("INSERT INTO control_agents(id,draft_model_id,draft) VALUES('mes-agent','identity-model','{}')")
            role = RoleInput.model_validate(
                {
                    "name": "工单查询",
                    "permissions": ["chat.use", "agent.use"],
                    "agent_ids": ["mes-agent"],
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
            assert allowed.allows_agent("mes-agent")
            assert not allowed.allows_agent("another-agent")
            assert not (await resolve_principal(conn, other_identity)).allows_agent("mes-agent")
            try:
                await replace_user_roles(conn, identity, ["other-only"])
            except ControlError as error:
                assert error.code == "role_not_found"
            else:
                raise AssertionError("cross-tenant role assignment accepted")
            assert (await resolve_principal(conn, identity)).allows_agent("mes-agent")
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
                        agent_ids=[],
                    ),
                )
            except ControlError as error:
                assert error.code == "unknown_permission"
            else:
                raise AssertionError("unknown permission accepted")
            assert (await resolve_principal(conn, identity)).allows_agent("mes-agent")
            await save_role(
                conn,
                "demo-enterprise",
                "operator",
                role.model_copy(update={"enabled": False}),
            )
            assert not (await resolve_principal(conn, identity)).permissions
            await save_role(conn, "demo-enterprise", "operator", role)
            await verify_departments(store, identity, other_identity)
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
            assert (await resolve_principal(conn, identity)).allows_agent("mes-agent")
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
            command.downgrade(config, "0026_run_worker_dispatch")
            command.upgrade(config, "head")
            with psycopg.connect(
                test_url.replace("postgresql+psycopg://", "postgresql://")
            ) as check:
                assert (
                    check.execute(
                        "SELECT count(*) FROM identity_departments"
                    ).fetchone()[0]
                    == 0
                )
                assert check.execute(
                    "SELECT display_name,department_id FROM identity_users WHERE tenant_id='demo-enterprise' AND username='operator'"
                ).fetchone() == ("计划员", None)
            print(
                "PASS: department migration downgrade -> upgrade preserved existing users"
            )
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
