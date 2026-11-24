"""Independent, read-only MCP knowledge service; no model-supplied scope selectors."""

import json
import os
from typing import Any

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from starlette.requests import Request
from starlette.responses import JSONResponse

from eap_api.config import get_settings
from eap_api.control_errors import ControlError
from eap_api.knowledge_context import run_scope
from eap_api.knowledge_retrieval import (
    KnowledgeScope,
    KnowledgeSource,
    SearchInput,
    SearchResult,
    search,
)
from eap_api.store import ChatStore

server: MCPServer[Any] = MCPServer("EAP Knowledge", log_level="CRITICAL")

# Stay strictly below runtime_bindings' 12000-char ceiling using MCPServer's indented JSON wire size.
MCP_RESULT_MAX_CHARS = 11_000
_MIN_CONTENT_CHARS = 120


def _wire_length(payload: dict[str, Any]) -> int:
    return len(json.dumps(payload, indent=2, ensure_ascii=False))


def _compact_source(source: KnowledgeSource, content: str | None = None) -> dict[str, Any]:
    item: dict[str, Any] = {
        "citation_id": source.citation_id,
        "document_title": source.document_title,
        "original_filename": source.original_filename,
        "document_version": source.document_version,
        "ordinal": source.ordinal,
        "url": source.url,
        "content": source.content if content is None else content,
    }
    if source.heading:
        item["heading"] = source.heading
    if source.pages:
        item["pages"] = source.pages
    if source.asset_urls:
        item["asset_urls"] = source.asset_urls
    return item


def _truncate_text(text: str, limit: int) -> str:
    if limit <= 0:
        return ""
    if len(text) <= limit:
        return text
    if limit == 1:
        return "…"
    return text[: limit - 1].rstrip() + "…"


def _water_fill_budgets(lengths: list[int], total_budget: int) -> list[int]:
    """Distribute character budget fairly across sources so shorter hits keep full text."""
    n = len(lengths)
    if n == 0 or total_budget <= 0:
        return [0] * n
    allocations = [0] * n
    remaining_indices = sorted(range(n), key=lambda idx: lengths[idx])
    remaining_budget = total_budget
    for pos, idx in enumerate(remaining_indices):
        slots = n - pos
        fair_share = remaining_budget // slots
        if lengths[idx] <= fair_share:
            allocations[idx] = lengths[idx]
            remaining_budget -= lengths[idx]
        else:
            for rem_pos, rem_idx in enumerate(remaining_indices[pos:]):
                rem_slots = n - (pos + rem_pos)
                share = remaining_budget // rem_slots
                allocations[rem_idx] = share
                remaining_budget -= share
            break
    return allocations


def compact_search_payload(
    result: SearchResult, *, max_chars: int = MCP_RESULT_MAX_CHARS
) -> dict[str, Any]:
    """Return a compact, citation-complete payload bounded under runtime_bindings' 12000-char limit."""
    base: dict[str, Any] = {
        "sources": [_compact_source(source) for source in result.sources],
        "no_answer": result.no_answer,
        "message": result.message,
    }
    if _wire_length(base) <= max_chars:
        return base

    # result.sources is already rank-interleaved across bound knowledge bases, so
    # trimming tail items preserves top-ranked coverage from every bound KB.
    retained = list(result.sources)
    truncated = False
    while retained:
        skeleton: dict[str, Any] = {
            "sources": [_compact_source(source, "") for source in retained],
            "no_answer": result.no_answer,
            "message": result.message,
            "truncated": True,
        }
        available = max_chars - _wire_length(skeleton)
        if available >= len(retained) * _MIN_CONTENT_CHARS or len(retained) == 1:
            break
        retained.pop()
        truncated = True

    if not retained:
        return {
            "sources": [],
            "no_answer": result.no_answer,
            "message": result.message,
            "truncated": True,
        }

    # Account conservatively for JSON escaping overhead (newlines/quotes) before exact fine-tuning.
    skeleton_len = _wire_length(
        {
            "sources": [_compact_source(source, "") for source in retained],
            "no_answer": result.no_answer,
            "message": result.message,
            "truncated": True,
        }
    )
    budget = max(0, max_chars - skeleton_len)
    lengths = [len(source.content) for source in retained]
    allocations = _water_fill_budgets(lengths, budget)
    items = [
        _compact_source(source, _truncate_text(source.content, limit))
        for source, limit in zip(retained, allocations, strict=True)
    ]
    truncated = truncated or any(
        len(item["content"]) < len(source.content)
        for item, source in zip(items, retained, strict=True)
    )
    payload: dict[str, Any] = {
        "sources": items,
        "no_answer": result.no_answer,
        "message": result.message,
    }
    if truncated:
        payload["truncated"] = True

    # Exact verification loop against JSON-escaped wire length (handles \n, \", etc.).
    while _wire_length(payload) > max_chars and items:
        overflow = _wire_length(payload) - max_chars
        longest_idx = max(range(len(items)), key=lambda idx: len(items[idx]["content"]))
        current = items[longest_idx]["content"]
        if len(current) <= _MIN_CONTENT_CHARS and len(items) > 1:
            items.pop()
            payload["truncated"] = True
            continue
        shrink = max(overflow, 16)
        next_limit = max(0, len(current) - shrink)
        if next_limit == 0 and len(items) > 1:
            items.pop()
            payload["truncated"] = True
            continue
        if next_limit == 0:
            items[longest_idx]["content"] = ""
            payload["truncated"] = True
            break
        items[longest_idx]["content"] = _truncate_text(current, next_limit)
        payload["truncated"] = True

    return payload


@server.tool()
async def knowledge_search(query: str, context_token: str) -> dict[str, Any]:
    """检索当前 Agent 和用户获准访问的企业知识。返回来源标题、版本、片段和引用链接；无结果时明确报告资料不足。"""
    settings = get_settings()
    store = ChatStore(settings.database_url.get_secret_value())
    try:
        async with store.pool:

            async def load_scope() -> KnowledgeScope:
                return await run_scope(store, settings, context_token)

            result = await search(store, settings, SearchInput(query=query), load_scope)
            return compact_search_payload(result)
    except ControlError as error:
        raise ToolError(error.message) from None
    except Exception:  # noqa: BLE001 -- do not propagate SDK/database/provider errors.
        raise ToolError("知识检索暂时不可用。") from None


@server.custom_route("/healthz", methods=["GET"])
async def health(_request: Request) -> JSONResponse:
    return JSONResponse({"status": "ok", "service": "mcp-knowledge"})


if __name__ == "__main__":
    server.run(
        "streamable-http",
        host=os.getenv("MCP_HOST", "127.0.0.1"),
        port=8011,
        stateless_http=True,
        json_response=True,
    )
