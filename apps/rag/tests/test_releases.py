import asyncio
import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from eap_rag import engine


class OfflineModel:
    def __init__(self, *_: Any) -> None:
        pass

    async def complete(self, *_: Any, **__: Any) -> str:
        return "<|COMPLETE|>"

    async def embed(self, texts: list[str], **_: Any) -> np.ndarray:
        return np.full((len(texts), 1024), 1 / 32)

    async def close(self) -> None:
        pass


def test_release_clone_preserves_sdk_data_and_retry_identity(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(engine, "ROOT", tmp_path)
    monkeypatch.setattr(engine, "ModelClient", OfflineModel)
    providers = {"analysis": {"model": "offline"}, "embedding": {"model": "offline"}}

    def request(release: str, document: str, parent: str | None = None) -> dict[str, Any]:
        return {
            "tenant_id": "test-tenant",
            "knowledge_base_id": "test-base",
            "release_id": release,
            "parent_release_id": parent,
            "profile": "offline-1024",
            "providers": providers,
            "document": {
                "document_id": document,
                "job_id": release,
                "title": document,
                "chunks": [{"content": f"{document} 的复核要求为确认电源。"}],
            },
        }

    async def scenario() -> None:
        first = request("release-a", "document-a")
        await engine.build_release(first)
        second = request("release-b", "document-b", "release-a")
        result = await engine.build_release(second)
        assert result["documents"] == {
            "document-a": "release-a",
            "document-b": "release-b",
        }
        async with engine.open_engine(
            engine.release_dir("test-tenant", "test-base", "release-b"), "release-b", providers
        ) as core:
            first_status = await core.doc_status.get_by_id("doc-document-a")
            second_status = await core.doc_status.get_by_id("doc-document-b")
            assert first_status is not None and first_status["status"] == "processed"
            assert second_status is not None and second_status["status"] == "processed"
        assert await engine.build_release(second) == result
        with pytest.raises(ValueError, match="重试内容"):
            await engine.build_release({**second, "parent_release_id": None})
        interrupted = engine.release_dir("test-tenant", "test-base", "interrupted")
        interrupted.mkdir()
        (interrupted / "build.json").write_text(
            json.dumps({"manifest": result, "document_id": "document-c"}), encoding="utf-8"
        )
        (interrupted / "partial-index.json").write_text("staged document-c", encoding="utf-8")
        removed = await engine.purge_document(
            {
                "tenant_id": "test-tenant",
                "knowledge_base_id": "test-base",
                "active_release_id": "release-b",
                "document_id": "document-c",
            }
        )
        assert removed["removed_releases"] == 1
        assert not interrupted.exists()

    asyncio.run(scenario())
