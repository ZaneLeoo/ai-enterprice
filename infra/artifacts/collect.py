"""Fixed collector, invoked with Python isolated mode after generation finishes."""

import base64
import json
import os
import signal
import sys
import time
from pathlib import Path

# Code may have forked background processes. Freeze all other task-UID processes,
# including newly forked children, before reading outputs. SIGSTOP cannot be caught.
# A malicious process can kill this collector, which fails this job closed; it
# cannot replace this read-only program or bypass the platform's output validation.
for _ in range(40):
    active = []
    for entry in Path("/proc").iterdir():
        # PID 1 is the immutable image's fixed sleep process, never model code;
        # namespace init ignores SIGSTOP sent from inside its own namespace.
        if not entry.name.isdigit() or int(entry.name) in {1, os.getpid()}:
            continue
        try:
            fields = dict(line.split(":", 1) for line in (entry / "status").read_text().splitlines() if ":" in line)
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

root = Path("/work/output")
expected = {"result." + sys.argv[1], "result.pdf", "thumbnail.png"}
if root.is_symlink() or {item.name for item in root.iterdir()} != expected:
    raise ValueError("Unexpected sandbox outputs")
files = {}
for name in expected:
    item = root / name
    if item.is_symlink() or not item.is_file() or not 0 < item.stat().st_size <= 12_000_000:
        raise ValueError("Linked, special or oversized output")
    files[name] = base64.b64encode(item.read_bytes()).decode()
print(json.dumps({"files": files}))
