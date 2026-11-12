"""Domain contracts; database constraints are verified by verify-identity.py."""

import pytest
from pydantic import ValidationError

from eap_api.admin_auth import password_matches
from eap_api.control_errors import ControlError
from eap_api.identity import Principal, ResourceGrant, UserInput, UserView, hash_password
from eap_api.identity_admin import OrganizationInput, UserProfileInput
from eap_api.identity_auth import UserLogin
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


def test_resource_use_requires_capability_and_explicit_grant() -> None:
    principal = Principal(
        identity=Identity("enterprise", "user"),
        username="operator",
        display_name="操作员",
        role_ids=frozenset({"role"}),
        permissions=frozenset({"console.manage", "agent.use"}),
        resources=frozenset({("agent", "allowed"), ("tool", "no-capability")}),
    )
    assert principal.allows("agent", "allowed")
    assert not principal.allows("agent", "other")
    assert not principal.allows("tool", "no-capability")
    assert not principal.allows("knowledge_base", "future")
    with pytest.raises(ValidationError):
        ResourceGrant(resource_type="agent", resource_id="*")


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
