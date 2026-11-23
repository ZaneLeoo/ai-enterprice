import asyncio
import json
from pathlib import Path
from typing import Any

import pytest
from fastapi import HTTPException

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


def test_image_descriptions_use_bounded_concurrency_and_deterministic_warnings(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(main, "ROOT", tmp_path)
    (tmp_path / "source").write_bytes(b"source")
    output = tmp_path / "parsed"
    output.mkdir()
    progress = output / "vision.json"
    count = 5
    raw = {
        "elements": [
            {"id": f"el-{i}", "kind": "image", "content": f"原图注-{i}", "asset_id": f"image-{i}"}
            for i in range(1, count + 1)
        ],
        "assets": [{"id": f"image-{i}"} for i in range(1, count + 1)],
    }
    (output / "parsed.json").write_text(json.dumps(raw), encoding="utf-8")

    class Process:
        async def wait(self) -> int:
            return 0

    async def spawn(*_: Any, **__: Any) -> Process:
        return Process()

    in_flight = 0
    max_in_flight = 0

    class Vision:
        def __init__(self, *_: Any) -> None:
            pass

        async def complete(self, _: str, *, image: Path) -> str:
            nonlocal in_flight, max_in_flight
            in_flight += 1
            max_in_flight = max(max_in_flight, in_flight)
            try:
                # Fail image-4 earlier than image-2 to verify deterministic warning order.
                if image.name == "image-4.png":
                    await asyncio.sleep(0.01)
                    raise ValueError("fail-4")
                if image.name == "image-2.png":
                    await asyncio.sleep(0.04)
                    raise ValueError("fail-2")
                await asyncio.sleep(0.03)
                return f"已描述-{image.stem}"
            finally:
                in_flight -= 1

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
                "providers": {"vision": {"model": "offline"}},
            }
        )
    )

    assert 1 < max_in_flight <= 3
    assert json.loads(progress.read_text(encoding="utf-8")) == {"completed": count, "total": count}
    assert result["warnings"] == [
        "图片 image-2 描述生成失败，已保留原图与图注，请手动补充描述或点击重新生成描述。",
        "图片 image-4 描述生成失败，已保留原图与图注，请手动补充描述或点击重新生成描述。",
    ]
    assert [el["content"] for el in result["elements"]] == [
        "已描述-image-1",
        "原图注-2",
        "已描述-image-3",
        "原图注-4",
        "已描述-image-5",
    ]


def test_describe_image_endpoint_returns_description_and_validates_inputs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(main, "ROOT", tmp_path)
    asset = tmp_path / "doc" / "image-1.png"
    asset.parent.mkdir(parents=True)
    asset.write_bytes(b"png-bytes")

    calls: list[dict[str, Any]] = []

    class Vision:
        def __init__(self, config: dict[str, Any], allowed_hosts: set[str]) -> None:
            calls.append({"config": config, "allowed_hosts": allowed_hosts})

        async def complete(self, prompt: str, *, image: Path) -> str:
            calls.append({"prompt": prompt, "image": image})
            return "红色急停按钮位于控制面板右下角。"

        async def close(self) -> None:
            calls.append({"closed": True})

    monkeypatch.setattr(main, "ModelClient", Vision)

    res = asyncio.run(
        main.describe_image(
            {
                "asset_key": "doc/image-1.png",
                "heading": "安全面板",
                "caption": "控制面板",
                "providers": {"vision": {"model": "qwen-vl"}},
            }
        )
    )
    assert res == {"description": "红色急停按钮位于控制面板右下角。"}
    assert calls[1]["image"] == asset
    assert "安全面板" in calls[1]["prompt"]
    assert "控制面板" in calls[1]["prompt"]
    assert calls[2] == {"closed": True}

    with pytest.raises(HTTPException) as missing_img:
        asyncio.run(
            main.describe_image(
                {"asset_key": "doc/missing.png", "providers": {"vision": {"model": "qwen-vl"}}}
            )
        )
    assert missing_img.value.status_code == 404

    with pytest.raises(HTTPException) as missing_vision:
        asyncio.run(main.describe_image({"asset_key": "doc/image-1.png", "providers": {}}))
    assert missing_vision.value.status_code == 422
