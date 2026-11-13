"""Stable hashes used only for tool receipt deduplication."""

import hashlib
import json
from typing import Any


def args_digest(args: dict[str, Any]) -> str:
    return hashlib.sha256(
        json.dumps(args, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()
