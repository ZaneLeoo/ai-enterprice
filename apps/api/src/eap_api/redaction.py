"""Bounded JSON redaction for user-visible tool receipts."""

import json
import re
from typing import Any, cast

SECRET_KEY = re.compile(
    r"password|passwd|secret|token|api.?key|authorization|cookie|credential|private.?key",
    re.IGNORECASE,
)
SECRET_TEXT = re.compile(
    r"\bBearer\s+[^\s\"',;]+|\bsk-[A-Za-z0-9_-]{8,}|"
    r"((?:api[_-]?key|password|secret|access_token|context_token)\s*[:=]\s*)[^\s,;]+",
    re.IGNORECASE,
)


def redact(value: Any, *, depth: int = 0, key: str = "") -> Any:
    if SECRET_KEY.search(key):
        return "[redacted]"
    if depth >= 6:
        return "[truncated]"
    if isinstance(value, dict):
        return {
            str(k)[:100]: redact(v, depth=depth + 1, key=str(k))
            for k, v in list(cast(dict[str, Any], value).items())[:40]
        }
    if isinstance(value, (list, tuple)):
        return [redact(v, depth=depth + 1, key=key) for v in cast(list[Any], value)[:20]]
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except (ValueError, TypeError):
            parsed = None
        if isinstance(parsed, (dict, list)):
            return redact(parsed, depth=depth + 1)
        return SECRET_TEXT.sub(lambda m: (m[1] or "") + "[redacted]", value)[:2000]
    if value is None or isinstance(value, (bool, int, float)):
        return value
    return "[redacted]"
