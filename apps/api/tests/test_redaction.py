import json

from eap_api.redaction import redact


def test_nested_credentials_and_embedded_json_are_removed() -> None:
    value = {
        "nested": [{"apiKey": "never-save", "context_token": "never-save"}],
        "summary": '{"password":"never-save", "quantity":10}',
        "text": "Bearer abcdefghi and sk-abcdefghijkl",
    }
    result = json.dumps(redact(value))
    assert "never-save" not in result
    assert "abcdefghi" not in result
    assert "quantity" in result


def test_audit_preserves_facts_and_omits_free_text() -> None:
    result = redact(
        {
            "args": {"note": "confidential business text", "work_order_id": "WO-1"},
            "summary": '{"quantity":20,"customer":"private-name"}',
        },
        audit=True,
    )
    assert result["args"]["note"] == "[text:26]"
    assert result["args"]["work_order_id"] == "WO-1"
    assert "private-name" not in json.dumps(result)
    assert len(json.dumps(redact({"args": {"text": "x" * 9000}}))) < 2200
