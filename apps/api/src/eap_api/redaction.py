"""Bounded JSON redaction shared by audit and user-visible tool receipts."""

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
# Audit payloads preserve operational facts, never arbitrary business prose.
AUDIT_SCALARS = frozenset(
    {
        "work_order_id",
        "expression",
        "timezone",
        "status",
        "error",
        "error_code",
        "source",
        "quantity",
        "completed",
        "progress_percent",
        "version",
        "approved",
        "resolution",
        "confirmation_id",
        "model_call_id",
        "provider",
        "model",
        "input_tokens",
        "cached_input_tokens",
        "reasoning_tokens",
        "output_tokens",
        "total_tokens",
        "credits",
        "is_estimated",
        "price_version",
        "quota_scope",
        "quota_metric",
        "retry_after_seconds",
    }
)


def redact(value: Any, *, audit: bool = False, depth: int = 0, key: str = "") -> Any:
    if SECRET_KEY.search(key):
        return "[redacted]"
    if depth >= 6:
        return "[truncated]"
    if isinstance(value, dict):
        return {
            str(k)[:100]: redact(v, audit=audit, depth=depth + 1, key=str(k))
            for k, v in list(cast(dict[str, Any], value).items())[:40]
        }
    if isinstance(value, (list, tuple)):
        return [
            redact(v, audit=audit, depth=depth + 1, key=key) for v in cast(list[Any], value)[:20]
        ]
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except (ValueError, TypeError):
            parsed = None
        if isinstance(parsed, (dict, list)):
            return redact(parsed, audit=audit, depth=depth + 1)
        if audit and key not in AUDIT_SCALARS:
            return f"[text:{len(value)}]"
        return SECRET_TEXT.sub(lambda m: (m[1] or "") + "[redacted]", value)[:2000]
    if value is None or isinstance(value, (bool, int, float)):
        return value
    return "[redacted]"
