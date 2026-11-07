"""Encrypted, short-lived runtime tickets; scope is always reloaded from the database."""

import json
from typing import Any

from cryptography.fernet import InvalidToken
from pydantic import SecretStr

from eap_api.agent_catalog import resolve_agent_version_for_principal
from eap_api.config import Settings
from eap_api.control_db import fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_tools import VersionRef, active_tool
from eap_api.identity import resolve_principal
from eap_api.knowledge_retrieval import KnowledgeScope
from eap_api.secret_vault import cipher, seal
from eap_api.store import ChatStore, Identity

KNOWLEDGE_MCP_ID = "knowledge"
KNOWLEDGE_MCP_URL = "http://mcp-knowledge:8011/mcp"
KNOWLEDGE_TOOL_NAME = "knowledge_search"
KNOWLEDGE_TOOL_ID = f"mcp:{KNOWLEDGE_MCP_ID}:{KNOWLEDGE_TOOL_NAME}"


def runtime_ticket(settings: Settings, run_id: str) -> str:
    return seal(
        settings, SecretStr(json.dumps({"purpose": "knowledge-search-v1", "run_id": run_id}))
    ).decode("ascii")


def ticket_run(settings: Settings, ticket: str) -> str:
    try:
        if len(ticket) > 2048:
            raise ValueError
        payload: Any = json.loads(cipher(settings).decrypt(ticket.encode("ascii"), ttl=900))
        if payload["purpose"] != "knowledge-search-v1" or not isinstance(payload["run_id"], str):
            raise ValueError
        return payload["run_id"]
    except (InvalidToken, UnicodeError, ValueError, KeyError, TypeError):
        raise ControlError(
            403, "knowledge_context_denied", "知识检索运行凭证无效或已到期。"
        ) from None


async def run_scope(store: ChatStore, settings: Settings, ticket: str) -> KnowledgeScope:
    run_id = ticket_run(settings, ticket)
    async with store.pool.connection() as conn:
        row = await fetch_one(
            conn,
            "SELECT r.snapshot,s.tenant_id,s.user_id FROM chat_runs r "
            "JOIN chat_sessions s ON s.id=r.session_id WHERE r.id=%s AND r.status='running'",
            (run_id,),
        )
        if row is None or not row["snapshot"].get("agent_id"):
            raise ControlError(
                403, "knowledge_context_denied", "知识检索仅允许活动 Agent 运行调用。"
            )
        identity = Identity(row["tenant_id"], row["user_id"])
        principal = await resolve_principal(conn, identity)
        selected = await resolve_agent_version_for_principal(
            conn,
            row["snapshot"]["agent_id"],
            row["snapshot"]["agent_version"],
            principal,
        )
        refs = selected["tool_refs"]
        ref = next((ref for ref in refs if ref.id == KNOWLEDGE_TOOL_ID), None)
        if ref is None or not principal.allows("tool", KNOWLEDGE_TOOL_ID):
            raise ControlError(403, "knowledge_context_denied", "Agent 未获知识检索工具授权。")
        await active_tool(conn, VersionRef.model_validate(ref))
        bases: list[str] = selected["config"].get("knowledge_bases", [])
        allowed = tuple(base for base in bases if principal.allows("knowledge_base", base))
        return KnowledgeScope(identity.tenant_id, allowed, identity, tuple(principal.role_ids))
