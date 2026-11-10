"""Keep citation metadata independent from truncated tool debugging summaries."""

import asyncio
import json
from typing import Any

from langchain_core.messages import ToolMessage
from langgraph.prebuilt.tool_node import ToolCallRequest

from eap_api.agent_runtime import AllowedToolsMiddleware
from eap_api.events import event_sink
from eap_api.knowledge_contract import knowledge_sources
from eap_api.run_store import tool_event_data
from eap_api.tools import calculator

SOURCE = {
    "citation_id": "KB:doc:v2:c0",
    "url": "/api/v1/knowledge-bases/kb/sources/job/0",
    "document_title": "维修手册",
    "original_filename": "manual.md",
    "document_version": 2,
    "ordinal": 0,
}


def test_citations_survive_summary_truncation_and_event_storage() -> None:
    async def check() -> None:
        tool = calculator.model_copy(update={"name": "knowledge_search"})
        middleware = AllowedToolsMiddleware([tool])
        events: list[tuple[str, dict[str, Any]]] = []

        async def sink(kind: str, data: dict[str, Any]) -> None:
            events.append((kind, tool_event_data(kind, data)))

        async def handler(_request: ToolCallRequest) -> ToolMessage:
            payload = {"sources": [{**SOURCE, "content": "文档内容" * 2000}, SOURCE]}
            return ToolMessage(content=json.dumps(payload), tool_call_id="search")

        request = ToolCallRequest(
            tool_call={"name": "knowledge_search", "args": {}, "id": "search", "type": "tool_call"},
            tool=tool,
            state={},
            runtime=None,  # type: ignore[arg-type]
        )
        token = event_sink.set(sink)
        try:
            await middleware.awrap_tool_call(request, handler)
        finally:
            event_sink.reset(token)
        assert events[-1][0] == "tool.completed"
        assert events[-1][1]["sources"] == [SOURCE]
        assert len(events[-1][1]["summary"]) <= 2000
        assert "content" not in events[-1][1]["sources"][0]

    asyncio.run(check())


def test_citation_pointers_are_local_bounded_and_only_on_completed_searches() -> None:
    for url in [
        "https://other.test/api/v1/knowledge-bases/kb/sources/job/0",
        "/api/v1/knowledge-bases/kb/sources/../0",
        "/api/v1/knowledge-bases/kb/sources/%2e%2e/0",
        "/api/v1/knowledge-bases/kb/sources/job/0?secret=value",
        "/api/v1/knowledge-bases/kb/documents/doc",
    ]:
        assert (
            knowledge_sources("knowledge_search", json.dumps({"sources": [{**SOURCE, "url": url}]}))
            == []
        )
    for kind, name in [("tool.failed", "knowledge_search"), ("tool.completed", "calculator")]:
        assert "sources" not in tool_event_data(kind, {"name": name, "sources": [SOURCE]})
    payload = [dict(SOURCE, url=f"/api/v1/knowledge-bases/kb/sources/job/{n}") for n in range(40)]
    assert len(knowledge_sources("knowledge_search", json.dumps({"sources": payload}))) == 20
