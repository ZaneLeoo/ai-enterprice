"""Fixed sandbox entry point. Never imported or executed by the platform API."""

import json
import os
import subprocess
import sys
from pathlib import Path


def run(command: list[str], seconds: int) -> None:
    # All logs stay in the isolated work disk; only a bounded diagnostic is returned.
    with Path("/tmp/task.log").open("wb") as log:
        result = subprocess.run(command, stdout=log, stderr=log, timeout=seconds, check=False)
    if result.returncode:
        with Path("/tmp/task.log").open("rb") as log:
            log.seek(max(0, os.fstat(log.fileno()).st_size - 4000))
            raise ValueError(log.read().decode("utf-8", errors="replace"))


def main() -> None:
    language, extension = sys.argv[1:]
    Path("/work/output").mkdir(exist_ok=True)
    run(
        ["python", "/work/main.py"]
        if language == "python"
        else ["node", "/work/main.cjs"],
        90,
    )
    target = Path(f"/work/output/result.{extension}")
    if not target.is_file() or target.is_symlink() or not 0 < target.stat().st_size <= 10_000_000:
        raise ValueError("Write one regular, nonempty Office file to " + str(target))
    office = [
        "libreoffice",
        "-env:UserInstallation=file:///tmp/lo-profile",
        "--headless",
        "--nologo",
        "--nodefault",
        "--norestore",
    ]
    if extension == "xlsx":
        Path("/work/recalculated").mkdir(exist_ok=True)
        run([*office, "--convert-to", "xlsx", "--outdir", "/work/recalculated", str(target)], 60)
        recalculated = Path("/work/recalculated/result.xlsx")
        if not recalculated.is_file():
            raise ValueError("Spreadsheet recalculation did not produce a workbook")
        recalculated.replace(target)
    run([*office, "--convert-to", "pdf", "--outdir", "/work/output", str(target)], 60)
    preview = Path("/work/output/result.pdf")
    if not preview.is_file():
        raise ValueError("Office conversion did not produce a PDF preview")
    run(
        ["pdftoppm", "-f", "1", "-singlefile", "-scale-to", "1000", "-png", str(preview),
         "/work/output/thumbnail"],
        30,
    )


try:
    main()
    print(json.dumps({"ok": True}))
except Exception as error:
    print(json.dumps({"ok": False, "diagnostic": str(error)[-4000:]}))
