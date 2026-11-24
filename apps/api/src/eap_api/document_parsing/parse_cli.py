"""Isolated child-process CLI entrypoint for safe document parsing.

Runs inside a dedicated subprocess with POSIX virtual-memory limits (RLIMIT_AS) so malformed or
pathological documents cannot crash or OOM the background worker.
"""

from __future__ import annotations

import argparse
import importlib
import json
import sys
from pathlib import Path
from typing import Any

from eap_api.document_parsing.base import DEFAULT_MEMORY_LIMIT_MB
from eap_api.document_parsing.registry import parse_document_native

MAX_EXTRACTED_CHARS = 2_000_000


def _apply_memory_limit(memory_limit_mb: int) -> None:
    if memory_limit_mb <= 0:
        return
    try:
        resource: Any = importlib.import_module("resource")
    except ImportError:
        return
    limit_bytes = memory_limit_mb * 1024 * 1024
    rlimit_as: Any = getattr(resource, "RLIMIT_AS", None)
    if rlimit_as is None:
        return
    try:
        rlim_infinity = int(getattr(resource, "RLIM_INFINITY", -1))
        soft_val, hard_val = resource.getrlimit(rlimit_as)
        soft = int(soft_val)
        hard = int(hard_val)
        target_soft = limit_bytes if hard in (-1, rlim_infinity) else min(limit_bytes, hard)
        target_hard = target_soft if hard in (-1, rlim_infinity) else min(limit_bytes, hard)
        if soft in (-1, rlim_infinity) or target_soft < soft:
            resource.setrlimit(rlimit_as, (target_soft, target_hard))
    except (OSError, ValueError):
        pass


def parse_to_directory(
    source: Path,
    destination: Path,
    media_type: str,
    *,
    preferred: str | None = None,
    memory_limit_mb: int = DEFAULT_MEMORY_LIMIT_MB,
    render_scanned_pages: bool = True,
) -> dict[str, object]:
    _apply_memory_limit(memory_limit_mb)
    destination.mkdir(parents=True, exist_ok=True)
    parsed = parse_document_native(
        source,
        destination,
        media_type,
        preferred=preferred,
        render_scanned_pages=render_scanned_pages,
    )

    if sum(len(element.content) for element in parsed.elements) > MAX_EXTRACTED_CHARS:
        raise ValueError("文档解析结果超过大小限制。")

    result: dict[str, object] = {
        "elements": [element.model_dump() for element in parsed.elements],
        "assets": parsed.assets,
        "page_count": parsed.page_count,
        "parser": parsed.parser,
    }
    if parsed.markdown is not None:
        result["markdown"] = parsed.markdown
    if parsed.page_coverage:
        result["page_coverage"] = [cov.model_dump() for cov in parsed.page_coverage]
        result["low_coverage_pages"] = parsed.low_coverage_pages
    if parsed.scanned_pages:
        result["scanned_pages"] = [page.model_dump() for page in parsed.scanned_pages]
    if parsed.warnings:
        result["warnings"] = list(parsed.warnings)

    (destination / "raw.json").write_text(
        json.dumps(parsed.raw, ensure_ascii=False), encoding="utf-8"
    )
    (destination / "parsed.json").write_text(
        json.dumps(result, ensure_ascii=False), encoding="utf-8"
    )
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Isolated EAP native document parser")
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("media_type", type=str)
    parser.add_argument("--memory-limit-mb", type=int, default=DEFAULT_MEMORY_LIMIT_MB)
    parser.add_argument("--preferred", type=str, default=None)
    parser.add_argument("--skip-scanned-render", action="store_true", default=False)
    args = parser.parse_args(argv)
    try:
        parse_to_directory(
            args.source,
            args.destination,
            args.media_type,
            preferred=args.preferred,
            memory_limit_mb=args.memory_limit_mb,
            render_scanned_pages=not args.skip_scanned_render,
        )
    except MemoryError:
        print("document_parse_oom", file=sys.stderr)
        return 137
    except Exception as exc:  # noqa: BLE001
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
