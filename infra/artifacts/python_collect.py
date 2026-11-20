"""Fixed collector for Python analysis outputs, run in isolated mode after execution."""

import base64
import json
import os
import re
import signal
import time
from pathlib import Path

ALLOWED_EXTENSIONS = frozenset(
    {"png", "jpg", "jpeg", "webp", "csv", "xlsx", "json", "txt", "md", "pdf", "docx", "pptx"}
)
MAX_FILES = 8
MAX_FILE_BYTES = 10_000_000
MAX_TOTAL_BYTES = 25_000_000
SAFE_NAME_RE = re.compile(r"^[^/\\\x00-\x1f]{1,140}$")

# Freeze all other task-UID processes before reading outputs (same guard as collect.py).
for _ in range(40):
    active = []
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit() or int(entry.name) in {1, os.getpid()}:
            continue
        try:
            fields = dict(
                line.split(":", 1) for line in (entry / "status").read_text().splitlines() if ":" in line
            )
            if int(fields["Uid"].split()[0]) == 10001 and fields["State"].strip()[0] not in {"T", "Z"}:
                active.append(int(entry.name))
        except (FileNotFoundError, ProcessLookupError):
            continue
    if not active:
        break
    for pid in active:
        try:
            os.kill(pid, signal.SIGSTOP)
        except ProcessLookupError:
            pass
    time.sleep(0.05)
else:
    raise ValueError("Could not quiesce task processes")

root = Path("/work/outputs")
if root.is_symlink():
    raise ValueError("Outputs directory must not be a symlink")

files: list[dict[str, str]] = []
skipped: list[str] = []
total_bytes = 0

if root.is_dir():
    entries = sorted(root.iterdir(), key=lambda item: item.name)
    for item in entries:
        if item.is_symlink() or not item.is_file():
            skipped.append(item.name)
            continue
        if not SAFE_NAME_RE.match(item.name) or item.name.startswith("."):
            skipped.append(item.name)
            continue
        extension = item.suffix.lstrip(".").lower()
        if extension not in ALLOWED_EXTENSIONS:
            skipped.append(item.name)
            continue
        size = item.stat().st_size
        if size <= 0 or size > MAX_FILE_BYTES:
            skipped.append(item.name)
            continue
        if len(files) >= MAX_FILES or total_bytes + size > MAX_TOTAL_BYTES:
            skipped.append(item.name)
            continue
        total_bytes += size
        files.append({"name": item.name, "data": base64.b64encode(item.read_bytes()).decode()})

print(json.dumps({"files": files, "skipped": skipped}, ensure_ascii=False))
