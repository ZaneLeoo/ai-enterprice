"""Fixed Python analysis sandbox entry point. Never imported by the platform API."""

import json
import os
import subprocess
from pathlib import Path

MAX_STDOUT_BYTES = 32_000
MAX_STDERR_BYTES = 16_000
TIMEOUT_SECONDS = 60


def read_bounded(path: Path, limit: int) -> tuple[str, bool]:
    if not path.is_file():
        return "", False
    size = path.stat().st_size
    truncated = size > limit
    with path.open("rb") as handle:
        data = handle.read(limit)
    return data.decode("utf-8", errors="replace"), truncated


def main() -> dict[str, object]:
    Path("/work/inputs").mkdir(parents=True, exist_ok=True)
    Path("/work/outputs").mkdir(parents=True, exist_ok=True)
    mpl_dir = Path("/tmp/matplotlib")
    mpl_dir.mkdir(parents=True, exist_ok=True)
    # Zero startup cost for non-plotting scripts; instant CJK chart rendering when matplotlib is imported.
    # Debian's NotoSansCJK-Regular.ttc registers as "Noto Sans CJK JP" in matplotlib (contains full SC glyphs).
    (mpl_dir / "matplotlibrc").write_text(
        "backend: Agg\n"
        "font.sans-serif: Noto Sans CJK JP, Noto Serif CJK JP, DejaVu Sans\n"
        "axes.unicode_minus: False\n",
        encoding="utf-8",
    )

    env = {
        **os.environ,
        "HOME": "/tmp",
        "MPLBACKEND": "Agg",
        "MPLCONFIGDIR": str(mpl_dir),
        "XDG_CACHE_HOME": "/tmp/.cache",
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONUNBUFFERED": "1",
        "OPENBLAS_NUM_THREADS": "1",
        "OMP_NUM_THREADS": "1",
    }
    stdout_path = Path("/tmp/py_stdout.log")
    stderr_path = Path("/tmp/py_stderr.log")
    timed_out = False
    exit_code = -1
    with stdout_path.open("wb") as out_file, stderr_path.open("wb") as err_file:
        try:
            completed = subprocess.run(
                ["python", "/work/main.py"],
                cwd="/work",
                stdout=out_file,
                stderr=err_file,
                timeout=TIMEOUT_SECONDS,
                check=False,
                env=env,
            )
            exit_code = completed.returncode
        except subprocess.TimeoutExpired:
            timed_out = True
            exit_code = 124

    stdout, stdout_truncated = read_bounded(stdout_path, MAX_STDOUT_BYTES)
    stderr, stderr_truncated = read_bounded(stderr_path, MAX_STDERR_BYTES)
    if timed_out:
        notice = f"Execution timed out after {TIMEOUT_SECONDS} seconds."
        stderr = f"{stderr}\n{notice}".strip() if stderr else notice

    return {
        "ok": exit_code == 0 and not timed_out,
        "exit_code": exit_code,
        "stdout": stdout,
        "stderr": stderr,
        "stdout_truncated": stdout_truncated,
        "stderr_truncated": stderr_truncated,
        "timed_out": timed_out,
    }


if __name__ == "__main__":
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except Exception as error:
        print(
            json.dumps(
                {
                    "ok": False,
                    "exit_code": 1,
                    "stdout": "",
                    "stderr": str(error)[-4000:],
                    "stdout_truncated": False,
                    "stderr_truncated": False,
                    "timed_out": False,
                },
                ensure_ascii=False,
            )
        )
