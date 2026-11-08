import pytest
from pydantic import ValidationError

from eap_api.control_ui_components import COMPONENT_SEEDS, ComponentManifest


def test_code_published_component_manifests_have_stable_renderer_and_schema() -> None:
    ids = {item[0] for item in COMPONENT_SEEDS}
    assert ids == {
        "assistant-ui:spec-sheet",
        "assistant-ui:data-table",
        "assistant-ui:timeline",
        "assistant-ui:job-progress",
        "assistant-ui:generative-ui",
        "eap:work-order-card",
    }
    assert all(item[5].fingerprint for item in COMPONENT_SEEDS)
    assert all(item[5].source_package for item in COMPONENT_SEEDS)
    work_order_schema = next(
        item[5].data_schema for item in COMPONENT_SEEDS if item[0] == "eap:work-order-card"
    )
    assert work_order_schema["required"] == ["work_order_id", "status"]
    assert "progress_percent" in work_order_schema["properties"]


def test_component_manifest_rejects_uncontrolled_renderer_names() -> None:
    with pytest.raises(ValidationError):
        ComponentManifest(
            renderer_key="arbitrary renderer",
            source_package="@eap/ui-components",
        )
