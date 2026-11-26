"""Offline validation tests for the V1 fixed evaluation datasets and runner CLI."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from typing import Any, cast

EVAL_DIR = Path(__file__).resolve().parents[3] / "tests" / "evals"
EVAL_RUNNER = EVAL_DIR / "eval_runner.py"


def test_v1_eval_runner_validate_cli_succeeds_for_all_four_suites() -> None:
    completed = subprocess.run(
        [sys.executable, str(EVAL_RUNNER), "--validate"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    assert "V1 eval datasets validated successfully." in completed.stdout

    json_block = completed.stdout.split("V1 eval datasets validated successfully.")[0].strip()
    summary = cast(dict[str, dict[str, Any]], json.loads(json_block))
    assert set(summary.keys()) == {"procurement", "knowledge", "office", "web"}
    for suite_name, info in summary.items():
        assert info["count"] > 0, f"Suite {suite_name} should not be empty"
        assert info["target"] > 0
        assert sum(info["categories"].values()) == info["count"]


def test_v1_eval_datasets_validate_all_suites_in_process() -> None:
    spec = importlib.util.spec_from_file_location("eap_v1_eval_runner", EVAL_RUNNER)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["eap_v1_eval_runner"] = module
    spec.loader.exec_module(module)

    errors, summary = module.validate_all_suites()
    assert errors == []
    assert set(summary.keys()) == {"procurement", "knowledge", "office", "web"}
    for suite_name in ("procurement", "knowledge", "office", "web"):
        cases = module.load_suite(suite_name)
        assert len(cases) == summary[suite_name]["count"]
