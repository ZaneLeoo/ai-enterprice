from typing import Any

import pytest

from eap_api.control_errors import ControlError
from eap_api.knowledge_workflow import DraftChunk, normalized_chunks


def test_manual_edits_use_server_owned_asset_and_page_relationships() -> None:
    draft: dict[str, Any] = {
        "parsed": {
            "elements": [
                {"id": "a", "kind": "image", "pages": [3], "asset_id": "photo"},
                {"id": "b", "kind": "text", "pages": [4]},
            ]
        }
    }
    edited = DraftChunk(
        id="edited",
        content="人工修正内容",
        element_ids=["a", "b"],
        pages=[99],
        asset_ids=["another-document-image"],
        kind="fabricated",
    )
    result = normalized_chunks(draft, [edited])
    assert result[0].pages == [3, 4]
    assert result[0].asset_ids == ["photo"]
    assert result[0].kind == "text"
    assert result[0].content == edited.content


def test_unknown_sources_duplicate_ids_and_empty_publications_fail() -> None:
    draft: dict[str, Any] = {
        "parsed": {
            "elements": [
                {"id": "a", "kind": "text", "pages": []},
            ]
        }
    }
    with pytest.raises(ControlError):
        normalized_chunks(draft, [DraftChunk(id="x", content="正文", element_ids=["other"])])
    chunk = DraftChunk(id="x", content="正文", element_ids=["a"])
    with pytest.raises(ControlError):
        normalized_chunks(draft, [chunk, chunk])
    with pytest.raises(ControlError):
        normalized_chunks(draft, [chunk.model_copy(update={"enabled": False})])
