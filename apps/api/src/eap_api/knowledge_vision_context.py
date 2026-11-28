"""On-demand multimodal image verification for knowledge search hits with diagram assets."""

from __future__ import annotations

import asyncio
import base64
import json
import re
from typing import Any, cast

from eap_api.control_db import fetch_one
from eap_api.control_errors import ControlError
from eap_api.document_parsing.media import normalize_visual_bytes
from eap_api.identity import resolve_principal
from eap_api.knowledge_permissions import authorize_document
from eap_api.knowledge_storage import KnowledgeStorage
from eap_api.store import ChatStore, Identity

MAX_KNOWLEDGE_VISION_IMAGES = 3
MAX_KNOWLEDGE_VISION_SIDE = 1280
_KNOWLEDGE_ASSET_URL_RE = re.compile(
    r"^/api/v1/knowledge-bases/([A-Za-z0-9_-]+)/documents/([A-Za-z0-9_-]+)/versions/([0-9]+)/assets/([A-Za-z0-9_-]+)$"
)


def _encode_asset_data_url(raw_bytes: bytes) -> str | None:
    normalized = normalize_visual_bytes(
        raw_bytes,
        min_side=16,
        max_side=MAX_KNOWLEDGE_VISION_SIDE,
        reject_blank=False,
        output_format="JPEG",
    )
    if normalized is None:
        return None
    img_bytes, mime_type, _ext, _w, _h = normalized
    encoded = base64.b64encode(img_bytes).decode("ascii")
    return f"data:{mime_type};base64,{encoded}"


async def collect_knowledge_vision_images(
    store: ChatStore,
    identity: Identity,
    summary_json: str,
    *,
    seen_urls: set[str],
    max_images: int = MAX_KNOWLEDGE_VISION_IMAGES,
) -> list[tuple[str, str]]:
    """Load up to ``max_images`` authorized diagram assets from a ``knowledge_search`` result."""
    if max_images <= 0:
        return []
    try:
        payload_raw: object = json.loads(summary_json)
    except (TypeError, ValueError):
        return []
    if not isinstance(payload_raw, dict):
        return []
    payload = cast(dict[str, Any], payload_raw)
    if payload.get("no_answer") is True:
        return []

    raw_sources = payload.get("sources")
    if not isinstance(raw_sources, list) or not raw_sources:
        return []

    candidates: list[tuple[str, str, str, int, str, str]] = []
    for raw_source in cast(list[object], raw_sources):
        if not isinstance(raw_source, dict):
            continue
        source = cast(dict[str, Any], raw_source)
        doc_title = str(source.get("document_title") or "知识库文档").strip()[:120]
        raw_urls = source.get("asset_urls")
        if not isinstance(raw_urls, list):
            continue
        for item in cast(list[object], raw_urls):
            if not isinstance(item, str) or item in seen_urls:
                continue
            match = _KNOWLEDGE_ASSET_URL_RE.match(item)
            if match is None:
                continue
            base_id, doc_id, ver_text, asset_id = match.groups()
            seen_urls.add(item)
            candidates.append((item, doc_title, base_id, int(ver_text), doc_id, asset_id))
            if len(candidates) >= max_images:
                break
        if len(candidates) >= max_images:
            break

    if not candidates:
        return []

    storage = KnowledgeStorage()
    resolved_files: list[tuple[str, str]] = []
    async with store.pool.connection() as conn:
        principal = await resolve_principal(conn, identity)
        for _url, doc_title, base_id, version, doc_id, asset_id in candidates:
            try:
                tenant = await authorize_document(conn, principal, base_id, doc_id, version)
                active = await fetch_one(
                    conn,
                    "SELECT j.document_assets FROM knowledge_documents d "
                    "JOIN knowledge_index_jobs j ON j.tenant_id=d.tenant_id AND j.id=d.active_index_job_id "
                    "WHERE d.tenant_id=%s AND d.knowledge_base_id=%s AND d.id=%s "
                    "AND j.document_version=%s AND j.status='succeeded' AND d.status='ready'",
                    (tenant, base_id, doc_id, version),
                )
                if not active:
                    continue
                raw_assets: object = active.get("document_assets")
                if not isinstance(raw_assets, list):
                    continue
                matched: dict[str, Any] | None = None
                for raw_entry in cast(list[object], raw_assets):
                    if not isinstance(raw_entry, dict):
                        continue
                    entry = cast(dict[str, Any], raw_entry)
                    if entry.get("id") == asset_id:
                        matched = entry
                        break
                if matched is None:
                    continue
                storage_key = matched.get("storage_key")
                if not isinstance(storage_key, str) or not storage_key:
                    continue
                resolved_files.append((f"{doc_title}（附图 {asset_id}）", storage_key))
            except (ControlError, ValueError):
                continue

    results: list[tuple[str, str]] = []
    for label, storage_key in resolved_files:
        try:
            path = storage.path_for(storage_key)
            raw_bytes = await asyncio.to_thread(path.read_bytes)
            data_url = await asyncio.to_thread(_encode_asset_data_url, raw_bytes)
            if data_url:
                results.append((label, data_url))
        except (OSError, ValueError):
            continue
    return results


__all__ = [
    "MAX_KNOWLEDGE_VISION_IMAGES",
    "MAX_KNOWLEDGE_VISION_SIDE",
    "collect_knowledge_vision_images",
]
