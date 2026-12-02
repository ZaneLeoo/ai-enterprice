"""Canonical Agent ownership for the published version, or the draft before publication."""

from typing import Any

from eap_api.config import get_settings

AGENT_VERSIONS_JOIN = (
    "LEFT JOIN control_agent_versions v ON v.agent_id=a.id AND v.version=a.published_version"
)
AGENT_TENANT_SQL = (
    "COALESCE(NULLIF(BTRIM(CASE WHEN a.published_version IS NULL "
    "THEN a.draft->>'knowledge_tenant_id' ELSE v.config->>'knowledge_tenant_id' END), ''), "
    "NULLIF(BTRIM(%s), ''))"
)


def agent_tenant(config: dict[str, Any]) -> str | None:
    tenant = config.get("knowledge_tenant_id") or ""
    return tenant.strip(" ") or get_settings().identity_tenant_id.strip(" ") or None
