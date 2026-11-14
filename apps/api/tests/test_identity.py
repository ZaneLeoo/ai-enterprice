"""Domain contracts; database constraints are verified by verify-identity.py."""

import asyncio
from types import SimpleNamespace
from typing import Any, cast

import pytest
from pydantic import ValidationError

from eap_api.admin_auth import password_matches
from eap_api.control_errors import ControlError
from eap_api.identity import Principal, RoleInput, UserInput, UserView, hash_password
from eap_api.identity_admin import OrganizationInput, UserProfileInput
from eap_api.identity_auth import TenantChoice, TenantLookup, UserLogin, find_user_tenants
from eap_api.store import Identity


def test_local_password_hash_is_salted_and_never_in_user_view() -> None:
    password = "identity-test-only-password"
    first, second = hash_password(password), hash_password(password)
    assert first != second
    assert password_matches(password, first)
    assert not password_matches("wrong-password", first)
    view = UserView.model_validate(
        {
            "id": "user",
            "tenant_id": "enterprise",
            "username": "operator",
            "display_name": "操作员",
            "enabled": True,
            "password_hash": first,
        }
    ).model_dump_json()
    assert password not in view and first not in view and "password_hash" not in view


@pytest.mark.parametrize(
    "field,value",
    [
        ("tenant_id", "other-enterprise"),
        ("user_id", "other-user"),
        ("roles", ["admin"]),
        ("permissions", ["console.manage"]),
    ],
)
def test_account_input_rejects_client_owned_identity_fields(field: str, value: object) -> None:
    with pytest.raises(ValidationError):
        UserInput.model_validate(
            {
                "username": "operator",
                "display_name": "操作员",
                "password": "identity-test-only-password",
                field: value,
            }
        )


def test_password_policy_applies_to_resets_and_creation() -> None:
    with pytest.raises(ControlError, match="password_length"):
        hash_password("short")
    with pytest.raises(ValidationError):
        UserInput.model_validate(
            {"username": "operator", "display_name": "操作员", "password": "short"}
        )


def test_role_assignment_grants_only_explicit_agents() -> None:
    principal = Principal(
        identity=Identity("enterprise", "user"),
        username="operator",
        display_name="操作员",
        role_ids=frozenset({"role"}),
        permissions=frozenset({"chat.use", "agent.use"}),
        agent_ids=frozenset({"allowed"}),
    )
    assert principal.allows_agent("allowed")
    assert not principal.allows_agent("other")
    with pytest.raises(ValidationError):
        RoleInput(name="role", agent_ids=["*"])
    with pytest.raises(ValidationError):
        RoleInput.model_validate({"name": "role", "resources": []})


@pytest.mark.parametrize(
    "model,field", [(OrganizationInput, "name"), (UserProfileInput, "display_name")]
)
def test_organization_and_profile_reject_blank_names(
    model: type[OrganizationInput] | type[UserProfileInput], field: str
) -> None:
    with pytest.raises(ValidationError):
        model.model_validate({field: "   "})


def test_login_accepts_tenant_selection_and_legacy_request() -> None:
    payload = {"username": "operator", "password": "identity-test-only-password"}
    assert UserLogin.model_validate(payload).tenant_code is None
    assert UserLogin.model_validate({**payload, "tenant_code": "other"}).tenant_code == "other"
    assert (
        UserLogin.model_validate({**payload, "tenant_code": "Enterprise_A"}).tenant_code
        == "Enterprise_A"
    )
    with pytest.raises(ValidationError):
        UserLogin.model_validate({**payload, "tenant_code": ""})


def test_tenant_lookup_validates_credentials_payload() -> None:
    lookup = TenantLookup.model_validate({"username": "operator", "password": "secret-value"})
    assert lookup.username == "operator"
    with pytest.raises(ValidationError):
        TenantLookup.model_validate({"username": " ", "password": "secret-value"})
    with pytest.raises(ValidationError):
        TenantLookup.model_validate({"username": "operator", "password": ""})
    with pytest.raises(ValidationError):
        TenantLookup.model_validate(
            {"username": "operator", "password": "secret-value", "tenant_code": "other"}
        )


class _Result:
    def __init__(self, rows: list[dict[str, object]]) -> None:
        self._rows = rows

    async def fetchall(self) -> list[dict[str, object]]:
        return self._rows


class _Connection:
    def __init__(self, rows: list[dict[str, object]]) -> None:
        self.rows = rows
        self.queries: list[str] = []

    async def execute(self, query: str, params: tuple[object, ...] = ()) -> _Result:
        self.queries.append(query)
        return _Result(self.rows)


class _Pool:
    def __init__(self, connection: _Connection) -> None:
        self.connection_handle = connection

    def connection(self) -> "_Context":
        return _Context(self.connection_handle)


class _Context:
    def __init__(self, connection: _Connection) -> None:
        self.connection_handle = connection

    async def __aenter__(self) -> _Connection:
        return self.connection_handle

    async def __aexit__(self, *_: object) -> None:
        return None


def test_find_user_tenants_returns_only_matching_tenants() -> None:
    password = "identity-test-only-password"
    rows: list[dict[str, object]] = [
        {"password_hash": hash_password(password), "code": "acme", "name": "Acme"},
        {"password_hash": hash_password("another-tenant-password"), "code": "beta", "name": "Beta"},
    ]
    connection = _Connection(rows)
    store = SimpleNamespace(pool=_Pool(connection))

    found = asyncio.run(find_user_tenants(cast(Any, store), "operator", password))

    assert found == [TenantChoice(code="acme", name="Acme")]
    assert "u.enabled AND t.enabled" in connection.queries[0]


def test_find_user_tenants_hides_membership_without_a_valid_password() -> None:
    connection = _Connection([])
    store = SimpleNamespace(pool=_Pool(connection))

    with pytest.raises(ControlError, match="invalid_credentials"):
        asyncio.run(find_user_tenants(cast(Any, store), "operator", "wrong-password"))
