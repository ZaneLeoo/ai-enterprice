import asyncio
import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from lightrag.utils_pipeline import make_custom_chunk_id

from eap_rag import engine
from eap_rag.models import ModelResponseError


class OfflineModel:
    def __init__(self, *_: Any) -> None:
        pass

    async def complete(self, *_: Any, **__: Any) -> str:
        return "<|COMPLETE|>"

    async def embed(self, texts: list[str], **_: Any) -> np.ndarray:
        return np.full((len(texts), 1024), 1 / 32)

    async def close(self) -> None:
        pass


def test_failed_model_output_never_publishes_and_the_release_can_be_retried(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class FailedModel(OfflineModel):
        async def complete(self, *_: Any, **__: Any) -> str:
            raise ModelResponseError("model_output_truncated")

    monkeypatch.setattr(engine, "ROOT", tmp_path)
    monkeypatch.setattr(engine, "ModelClient", FailedModel)
    request = {
        "tenant_id": "test-tenant",
        "knowledge_base_id": "test-base",
        "release_id": "retry-release",
        "profile": "offline-1024",
        "providers": {"analysis": {"model": "offline"}, "embedding": {"model": "offline"}},
        "document": {
            "document_id": "manual",
            "job_id": "retry-release",
            "title": "维修表格",
            "chunks": [{"content": "部件 A 的更换周期为每年。"}],
        },
    }

    async def scenario() -> None:
        with pytest.raises(ModelResponseError) as captured:
            await engine.build_release(request)
        assert captured.value.code == "model_output_truncated"
        release = engine.release_dir("test-tenant", "test-base", "retry-release")
        assert not (release / "manifest.json").exists()
        monkeypatch.setattr(engine, "ModelClient", OfflineModel)
        manifest = await engine.build_release(request)
        assert manifest["documents"] == {"manual": "retry-release"}
        assert len(manifest["sources"]) == 1

    asyncio.run(scenario())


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


def test_search_resolves_sanitized_chunks_in_new_and_existing_release_maps(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(engine, "ROOT", tmp_path)
    monkeypatch.setattr(engine, "ModelClient", OfflineModel)
    providers = {"analysis": {"model": "offline"}, "embedding": {"model": "offline"}}
    document = {
        "document_id": "manual",
        "job_id": "release",
        "title": "维修手册",
        "chunks": [
            {"content": "## 日常保养计划\n\n每日检查油位。\n\n"},
            {"content": "报警 A &amp; B 需要记录后复核。\n"},
        ],
    }
    request = {
        "tenant_id": "test-tenant",
        "knowledge_base_id": "test-base",
        "release_id": "release",
        "profile": "offline-1024",
        "providers": providers,
        "document": document,
    }

    async def scenario() -> None:
        manifest = await engine.build_release(request)
        root = engine.release_dir("test-tenant", "test-base", "release")
        async with engine.open_engine(root, "release", providers) as core:
            status = await core.doc_status.get_by_id("doc-manual")
            assert status is not None
            assert set(status["chunks_list"]) == set(manifest["sources"])
        query = {
            **request,
            "query": "日常保养计划是什么？",
            "top_k": 10,
            "search_method": "semantic",
        }
        matches = await engine.search_release(query)
        assert {item["ordinal"] for item in matches} == {0, 1}

        manifest["sources"] = {}
        for ordinal, chunk in enumerate(document["chunks"]):
            raw = f"文档 维修手册\n章节 \n物理页码 \n片段 {ordinal + 1}\n{chunk['content']}"
            manifest["sources"][make_custom_chunk_id("doc-manual", raw)] = {
                "document_id": "manual",
                "job_id": "release",
                "ordinal": ordinal,
            }
        (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        recovered = await engine.search_release(query)
        assert {item["ordinal"] for item in recovered} == {0, 1}
        assert all(
            item["document_id"] == "manual" and item["job_id"] == "release" for item in recovered
        )

        manifest["documents"] = {}
        (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        assert await engine.search_release(query) == []

    asyncio.run(scenario())
