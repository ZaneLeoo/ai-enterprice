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
        "eap:work-order-card",
    }
    assert all(item[5].fingerprint for item in COMPONENT_SEEDS)
    assert all(item[5].source_package for item in COMPONENT_SEEDS)


def test_component_manifest_rejects_uncontrolled_renderer_names() -> None:
    with pytest.raises(ValidationError):
        ComponentManifest(
            renderer_key="arbitrary renderer",
            source_package="@eap/ui-components",
        )
