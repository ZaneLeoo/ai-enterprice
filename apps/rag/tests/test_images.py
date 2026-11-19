import asyncio
import json
from pathlib import Path
from typing import Any

import pytest

from eap_rag import main


@pytest.mark.parametrize("mode", ["missing", "generated", "failed"])
def test_image_descriptions_preserve_originals_and_report_provider_failures(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str
) -> None:
    monkeypatch.setattr(main, "ROOT", tmp_path)
    (tmp_path / "source").write_bytes(b"source")
    output = tmp_path / "parsed"
    output.mkdir()
    progress = output / "vision.json"
    raw = {
        "elements": [
            {"id": "a", "kind": "image", "content": "气路图", "asset_id": "image-1"},
            {"id": "b", "kind": "image", "content": "接线图", "asset_id": "image-2"},
        ],
        "assets": [{"id": "image-1"}, {"id": "image-2"}],
    }
    (output / "parsed.json").write_text(json.dumps(raw), encoding="utf-8")

    class Process:
        async def wait(self) -> int:
            return 0

    async def spawn(*_: Any, **__: Any) -> Process:
        return Process()

    class Vision:
        def __init__(self, *_: Any) -> None:
            pass

        async def complete(self, _: str, *, image: Path) -> str:
            expected = 0 if image.name == "image-1.png" else 1
            assert json.loads(progress.read_text(encoding="utf-8")) == {
                "completed": expected,
                "total": 2,
            }
            if mode == "failed" and image.name == "image-1.png":
                raise ValueError("private-provider-error")
            return "A → B → 排水阀。"

        async def close(self) -> None:
            pass

    monkeypatch.setattr(main.asyncio, "create_subprocess_exec", spawn)
    monkeypatch.setattr(main, "ModelClient", Vision)
    result = asyncio.run(
        main.prepare(
            {
                "source_key": "source",
                "output_key": "parsed",
                "progress_key": "parsed/vision.json",
                "filename": "manual.pdf",
                "media_type": "application/pdf",
                "providers": {"vision": None if mode == "missing" else {"model": "offline"}},
            }
        )
    )
    assert result["assets"] == raw["assets"]
    if mode == "missing":
        assert not progress.exists()
    else:
        assert json.loads(progress.read_text(encoding="utf-8")) == {"completed": 2, "total": 2}
    if mode == "generated":
        assert all(element["content"] == "A → B → 排水阀。" for element in result["elements"])
        assert result["warnings"] == []
    else:
        assert result["elements"][0]["content"] == "气路图"
        assert result["warnings"]
        assert "private-provider-error" not in json.dumps(result)
        if mode == "failed":
            assert result["elements"][1]["content"] == "A → B → 排水阀。"
