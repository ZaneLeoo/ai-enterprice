import asyncio

import pytest

from eap_api import mcp_client
from eap_api.mcp_mock import mes_get_work_order


def test_mock_work_order_scope_and_not_found() -> None:
    assert (
        mes_get_work_order("WO-20261106-001", "demo-enterprise", "demo-user")["progress_percent"]
        == 64
    )
    assert mes_get_work_order("WO-20261106-001", "other", "demo-user")["error"] == "scope_denied"
    assert (
        mes_get_work_order("WO-20261106-001", "demo-enterprise", "other-user")["progress_percent"]
        == 64
    )
    assert (
        mes_get_work_order("missing", "demo-enterprise", "demo-user")["error"]
        == "work_order_not_found"
    )


def test_changed_mcp_schema_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    async def changed(url: str) -> dict[str, dict[str, object]]:
        return {"mes_get_work_order": {"required": ["arbitrary_url"]}}

    monkeypatch.setattr(mcp_client, "discover", changed)
    with pytest.raises(ValueError, match="approved"):
        asyncio.run(mcp_client.mcp_tools("http://unused.invalid/mcp"))
