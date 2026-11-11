import json

from eap_api.run_store import tool_event_data
from eap_api.web_contract import validated_web_previews, web_previews


def test_web_reader_uses_returned_content_and_distinguishes_snippets() -> None:
    url = "https://docs.example.com/help"
    payload = {
        "sources": [{"url": url, "title": "Help"}],
        "results": [
            {"url": url, "summary": "Search summary", "content": ""},
            {"url": "https://other.example.com/", "content": "Uncited text"},
        ],
    }
    result = web_previews("web_search", json.dumps(payload))
    assert result == [
        {
            "url": url,
            "title": "Help",
            "content": "Search summary",
            "kind": "snippet",
            "truncated": False,
        }
    ]
    assert validated_web_previews(result) == result
    event = {
        "name": "web_search",
        "sources": payload["sources"],
        "web_previews": result,
    }
    saved = tool_event_data("tool.completed", event)
    assert saved["web_previews"] == result
    assert tool_event_data("tool.completed", saved) == saved
    assert "web_previews" not in tool_event_data("tool.failed", event)
    assert "web_previews" not in tool_event_data("tool.completed", {**event, "sources": []})
    fetched = {
        "url": url,
        "content": "Read page",
        "sources": payload["sources"],
        "content_truncated": True,
    }
    assert web_previews("web_fetch", json.dumps(fetched))[0]["kind"] == "content"
    assert web_previews("web_fetch", json.dumps(fetched))[0]["truncated"] is True
    assert web_previews("knowledge_search", json.dumps(payload)) == []
    assert web_previews("web_fetch", "not JSON") == []


def test_reading_snapshots_are_redacted_bounded_and_public() -> None:
    result = validated_web_previews(
        [
            {"url": "http://127.0.0.1/", "title": "private", "content": "private"},
            {
                "url": "https://docs.example.com/",
                "title": "safe",
                "content": "password=very-private " + "中文" * 10000,
                "kind": "content",
            },
            *[
                {
                    "url": f"https://docs.example.com/{index}",
                    "title": "safe",
                    "content": "中文" * 10000,
                }
                for index in range(30)
            ],
        ]
    )
    assert result
    assert all(str(item["url"]).startswith("https://docs.example.com/") for item in result)
    assert "very-private" not in str(result)
    assert all(len(str(item["content"])) <= 8000 for item in result)
    assert sum(len(str(item["content"]).encode()) for item in result) <= 48 * 1024
    assert result[0]["truncated"] is True
