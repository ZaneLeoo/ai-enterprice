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


def test_long_tool_receipts_are_bounded() -> None:
    result = redact(
        {
            "args": {"note": "confidential business text"},
            "summary": '{"customer":"private-name"}',
        }
    )
    assert result["args"]["note"] == "confidential business text"
    assert "private-name" in json.dumps(result)
    assert len(json.dumps(redact({"args": {"text": "x" * 9000}}))) < 2200
