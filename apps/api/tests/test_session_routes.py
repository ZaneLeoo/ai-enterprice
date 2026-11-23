"""Contract tests for official assistant-ui thread-list session actions."""

from dataclasses import dataclass, field
from typing import Any

from fastapi.testclient import TestClient

from eap_api.identity import Principal
from eap_api.identity_auth import get_principal
from eap_api.main import create_app
from eap_api.session_routes import get_store
from eap_api.store import Identity


@dataclass
class FakeStore:
    sessions: dict[str, dict[str, Any]] = field(
        default_factory=lambda: {
            "session-1": {
                "id": "session-1",
                "title": "原始标题",
                "status": "regular",
                "archived_at": None,
                "tenant_id": "demo-enterprise",
                "user_id": "demo-user",
                "thread_id": "thread-1",
                "agent_id": None,
                "created_at": "2026-11-16T00:00:00Z",
                "updated_at": "2026-11-16T00:00:00Z",
            }
        }
    )

    async def session(self, session_id: str, identity: Identity) -> dict[str, Any]:
        return self.sessions[session_id]

    async def messages(self, session_id: str, identity: Identity) -> list[dict[str, Any]]:
        return []

    async def rename_session(
        self, session_id: str, identity: Identity, title: str
    ) -> dict[str, Any]:
        self.sessions[session_id]["title"] = title
        return self.sessions[session_id]

    async def update_session(
        self,
        session_id: str,
        identity: Identity,
        *,
        title: str | None = None,
        pinned: bool | None = None,
        project_id: str | None = None,
        update_project: bool = False,
    ) -> dict[str, Any]:
        if title is not None:
            self.sessions[session_id]["title"] = title
        if pinned is True:
            self.sessions[session_id]["pinned_at"] = "2026-11-16T00:00:30Z"
        elif pinned is False:
            self.sessions[session_id]["pinned_at"] = None
        if update_project:
            self.sessions[session_id]["project_id"] = project_id
        return self.sessions[session_id]

    async def archive_session(self, session_id: str, identity: Identity) -> dict[str, Any]:
        self.sessions[session_id]["status"] = "archived"
        self.sessions[session_id]["archived_at"] = "2026-11-16T00:01:00Z"
        return self.sessions[session_id]

    async def unarchive_session(self, session_id: str, identity: Identity) -> dict[str, Any]:
        self.sessions[session_id]["status"] = "regular"
        self.sessions[session_id]["archived_at"] = None
        return self.sessions[session_id]

    async def delete_session(self, session_id: str, identity: Identity) -> None:
        del self.sessions[session_id]


def test_thread_list_session_actions() -> None:
    app = create_app()
    store = FakeStore()
    principal = Principal(
        identity=Identity(),
        username="operator",
        display_name="操作员",
        role_ids=frozenset(),
    )
    app.dependency_overrides[get_store] = lambda: store
    app.dependency_overrides[get_principal] = lambda: principal
    with TestClient(app) as client:
        assert (
            client.patch("/api/v1/sessions/session-1", json={"title": "新标题"}).status_code == 200
        )
        assert client.post("/api/v1/sessions/session-1/archive").status_code == 200
        assert store.sessions["session-1"]["status"] == "archived"
        assert client.post("/api/v1/sessions/session-1/unarchive").status_code == 200
        assert store.sessions["session-1"]["status"] == "regular"
        assert client.delete("/api/v1/sessions/session-1").status_code == 204
        assert "session-1" not in store.sessions
