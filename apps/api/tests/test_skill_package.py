"""Regressions for actionable Skill upload errors reported during Phase 2 acceptance."""

from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile

import pytest
import yaml

from eap_api.control_errors import ControlError
from eap_api.skill_package import read_skill_package


def skill_zip(name: object, description: object, folder: str = "") -> bytes:
    buffer = BytesIO()
    header = yaml.safe_dump({"name": name, "description": description})
    with ZipFile(buffer, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr(f"{folder}SKILL.md", f"---\n{header}---\nFollow the procedure.")
    return buffer.getvalue()


def test_folder_mismatch_identifies_both_names_and_the_fix() -> None:
    with pytest.raises(ControlError) as caught:
        read_skill_package(skill_zip("hey-greeting", "Greeting procedure", "nihao-skill/"))
    error = caught.value
    assert error.status == 422 and error.code == "invalid_skill_package"
    assert "nihao-skill" in error.message and "hey-greeting" in error.message
    assert "请将顶层目录改为" in error.message
    assert "description" not in error.message


@pytest.mark.parametrize("name", ["Hey-Greeting", "hey--greeting", "x" * 65])
def test_invalid_name_is_reported_separately(name: str) -> None:
    with pytest.raises(ControlError) as caught:
        read_skill_package(skill_zip(name, "Greeting procedure"))
    assert "name" in caught.value.message
    assert "description" not in caught.value.message


@pytest.mark.parametrize("description", [None, "  ", "x" * 1025])
def test_invalid_description_is_reported_separately(description: str | None) -> None:
    with pytest.raises(ControlError) as caught:
        read_skill_package(skill_zip("hey-greeting", description))
    assert "description" in caught.value.message
    assert "name" not in caught.value.message


@pytest.mark.parametrize("folder", ["", "hey-greeting/"])
def test_valid_root_and_matching_folder_are_still_accepted(folder: str) -> None:
    skill = read_skill_package(skill_zip("hey-greeting", "Greeting procedure", folder))
    assert skill.name == "hey-greeting"
    assert skill.documents["SKILL.md"].endswith("Follow the procedure.")
