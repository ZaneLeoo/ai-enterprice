import pytest
from pydantic import ValidationError

from eap_api.control_ui_components import COMPONENT_SEEDS, ComponentManifest


def test_code_published_component_manifests_have_stable_renderer_and_schema() -> None:
    ids = {item[0] for item in COMPONENT_SEEDS}
    assert ids == {
        "assistant-ui:generative-ui",
        "eap:business-action-card",
        "eap:business-data-card",
    }
    assert all(item[5].fingerprint for item in COMPONENT_SEEDS)
    assert all(item[5].source_package for item in COMPONENT_SEEDS)
    business_card_schema = next(
        item[5].data_schema for item in COMPONENT_SEEDS if item[0] == "eap:business-action-card"
    )
    assert "action_type" in business_card_schema["properties"]
    assert "header_fields" in business_card_schema["properties"]
    assert set(business_card_schema["required"]) >= {"document_type", "title", "header_fields"}

    business_data_schema = next(
        item[5].data_schema for item in COMPONENT_SEEDS if item[0] == "eap:business-data-card"
    )
    assert "columns" in business_data_schema["properties"]
    assert "rows" in business_data_schema["properties"]
    assert "summary_metrics" in business_data_schema["properties"]
    assert set(business_data_schema["required"]) >= {"title", "columns", "rows"}


def test_component_manifest_rejects_uncontrolled_renderer_names() -> None:
    with pytest.raises(ValidationError):
        ComponentManifest(
            renderer_key="arbitrary renderer",
            source_package="@eap/ui-components",
        )
