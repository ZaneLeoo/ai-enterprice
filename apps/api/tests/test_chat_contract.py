"""The same examples exercise Python validation and generated browser validation."""

import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from eap_api.chat_contract import RunView, SessionView, run_event_adapter
from eap_api.config import Settings
from eap_api.main import create_app

EXAMPLES: list[dict[str, Any]] = json.loads(
    (Path(__file__).resolve().parents[3] / "packages/contracts/fixtures/events.json").read_text(
        encoding="utf-8"
    )
)


@pytest.mark.parametrize("body", EXAMPLES, ids=lambda body: body["kind"])
def test_shared_event_examples(body: dict[str, Any]) -> None:
    event = {
        "run_id": "run",
        "seq": 1,
        "created_at": "2026-11-16T00:00:00Z",
        **body,
    }
    parsed = run_event_adapter.validate_json(json.dumps(event))
    assert parsed.kind == body["kind"]
    assert parsed.model_dump(mode="json", exclude_unset=True)["data"] == body["data"]


@pytest.mark.parametrize(
    "body",
    [
        {"kind": "tool.completed", "data": {"name": "calculator"}},
        {"kind": "message.delta", "data": {}},
        {"kind": "message.delta", "data": {"text": 1}},
        {"kind": "run.finished", "data": {"status": "running"}},
        {"kind": "run.unknown", "data": {}},
        {"kind": "question.required", "data": {"question_id": "q"}},
        {"kind": "model.usage", "data": {"model_call_id": "call"}},
        {"kind": "message.delta", "data": {"text": "ok"}, "seq": 0},
        {"kind": "message.delta", "data": {"text": "ok"}, "seq": "1"},
        {"kind": "message.delta", "data": {"text": "ok"}, "created_at": "invalid"},
    ],
)
def test_invalid_event_is_rejected(body: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        run_event_adapter.validate_json(
            json.dumps({"run_id": "run", "seq": 1, "created_at": "2026-11-16T00:00:00Z", **body})
        )


def test_core_openapi_responses_are_explicit_and_sse_has_its_own_media_type() -> None:
    app = create_app(Settings.model_construct(environment="test", chat_enabled=False))
    paths = app.openapi()["paths"]
    for path, method, status, name in [
        ("/api/v1/sessions", "post", "201", "SessionView"),
        ("/api/v1/sessions/{session_id}", "get", "200", "SessionDetail"),
        ("/api/v1/sessions/{session_id}/runs", "post", "202", "RunView"),
        ("/api/v1/runs/{run_id}", "get", "200", "RunView"),
        ("/api/v1/runs/{run_id}/cancel", "post", "200", "RunView"),
        ("/api/v1/questions/{question_id}/answer", "post", "200", "QuestionAnswerResponse"),
    ]:
        response = paths[path][method]["responses"][status]["content"]["application/json"]
        assert response["schema"] == {"$ref": f"#/components/schemas/{name}"}
    content = paths["/api/v1/runs/{run_id}/events"]["get"]["responses"]["200"]["content"]
    assert set(content) == {"text/event-stream"}
    history = paths["/api/v1/sessions/{session_id}/transcript-events"]["get"]
    items = history["responses"]["200"]["content"]["application/json"]["schema"]["items"]
    assert items == {"$ref": "#/components/schemas/RunEvent"}
    assert (
        app.openapi()["components"]["schemas"]["RunEvent"]["discriminator"]["propertyName"]
        == "kind"
    )
    operation = paths["/api/v1/runs/{run_id}/events"]["get"]
    assert operation["x-eap-event-schema"] == items


def test_run_dto_preserves_existing_public_columns_and_hides_dispatch_ownership() -> None:
    row = {
        "id": "run",
        "session_id": "session",
        "idempotency_key": "key",
        "fingerprint": "digest",
        "input": "问题",
        "user_message_id": "message",
        "retry_of": None,
        "runtime_thread_id": "thread",
        "status": "succeeded",
        "output": "回答",
        "error_code": None,
        "snapshot": {"agent_id": "agent", "model_version": 1, "custom": {"key": "value"}},
        "seq": 3,
        "trace_id": "trace",
        "execution_ms": 10,
        "created_at": "2026-11-16T00:00:00Z",
        "finished_at": None,
        "worker_id": "worker",
        "lease_until": "2026-11-16T00:00:00Z",
    }
    result = RunView.model_validate(row).model_dump(mode="json")
    assert set(result) == set(row) - {"worker_id", "lease_until"}
    assert result["snapshot"]["custom"] == {"key": "value"}
    assert result["snapshot"]["web_search_enabled"] is False
    for key in ("idempotency_key", "fingerprint", "runtime_thread_id"):
        assert result[key] == row[key]


def test_session_archive_status_is_derived_for_all_response_endpoints() -> None:
    row = {
        "id": "session",
        "tenant_id": "tenant",
        "user_id": "user",
        "thread_id": "thread",
        "title": "会话",
        "agent_id": None,
        "created_at": "2026-11-16T00:00:00Z",
        "updated_at": "2026-11-16T00:00:00Z",
        "archived_at": "2026-11-16T00:00:00Z",
    }
    assert SessionView.model_validate(row).status == "archived"
    assert SessionView.model_validate({**row, "archived_at": None}).status == "regular"
