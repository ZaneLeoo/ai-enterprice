"""Map native graph retrieval back to EAP's active canonical evidence."""

from typing import Any, cast

from eap_api.config import Settings
from eap_api.control_db import fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.knowledge_engine import call_engine, providers
from eap_api.store import ChatStore


async def native_candidates(
    store: ChatStore,
    settings: Settings,
    tenant: str,
    base: dict[str, Any],
    versions: set[tuple[str, str, int]],
    query: str,
    profile: str,
    top_k: int,
    search_method: str,
) -> list[dict[str, Any]]:
    if not base.get("active_release_id"):
        return []
    async with store.pool.connection() as conn:
        model_config = await providers(
            conn, settings, base["release_models"], require_analysis=True
        )
    request = {
        "tenant_id": tenant,
        "knowledge_base_id": base["id"],
        "release_id": base["active_release_id"],
        "profile": profile,
        "query": query,
        "top_k": top_k,
        "search_method": search_method,
        "providers": model_config,
    }
    try:
        result = await call_engine(settings, "/search", request)
    except ControlError:
        async with store.pool.connection() as conn:
            latest = await fetch_one(
                conn,
                "SELECT active_release_id,release_models FROM knowledge_bases WHERE tenant_id=%s AND id=%s",
                (tenant, base["id"]),
            )
        if not latest or latest["active_release_id"] == request["release_id"]:
            raise
        request["release_id"] = latest["active_release_id"]
        async with store.pool.connection() as conn:
            request["providers"] = await providers(
                conn, settings, latest["release_models"], require_analysis=True
            )
        result = await call_engine(settings, "/search", request)
    items = cast(list[dict[str, Any]], result.get("items", []))
    identities: list[tuple[str, int]] = [
        (str(item["job_id"]), int(item["ordinal"])) for item in items
    ]
    if not identities:
        return []
    async with store.pool.connection() as conn:
        rows = await fetch_all(
            conn,
            "SELECT c.*,d.knowledge_base_id,d.title AS document_title,"
            "COALESCE(v.original_filename,d.original_filename) AS original_filename "
            "FROM knowledge_chunks c JOIN knowledge_documents d "
            "ON d.tenant_id=c.tenant_id AND d.id=c.document_id "
            "AND d.active_index_job_id=c.job_id "
            "JOIN knowledge_document_versions v ON v.tenant_id=c.tenant_id "
            "AND v.document_id=c.document_id AND v.version=c.document_version "
            "WHERE c.tenant_id=%s AND d.knowledge_base_id=%s AND d.status='ready' "
            "AND c.job_id=ANY(%s)",
            (tenant, base["id"], list({job for job, _ in identities})),
        )
    by_id = {(row["job_id"], row["ordinal"]): row for row in rows}
    selected: list[dict[str, Any]] = []
    for rank, identity in enumerate(identities):
        row = by_id.get(identity)
        if not row or (row["document_id"], row["job_id"], row["document_version"]) not in versions:
            continue
        selected.append(
            {
                **row,
                "score": None,
                "engine_rank": rank,
                "vector_score": None,
                "keyword_score": None,
                "child_ordinal": None,
                "match_content": row["content"],
                "search_method": search_method,
                "ranking": "engine_rank",
            }
        )
    return selected
