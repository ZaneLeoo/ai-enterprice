"""Trusted, private Docker broker. The API and task containers have no Docker socket.

The request cannot choose an image, command, mounts, environment, or Docker flags.
Only the Runner receives the administrative socket. No third-party dependencies.
"""

import base64
import hmac
import io
import json
import os
import subprocess
import tarfile
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from uuid import UUID

TOKEN = os.environ.get("EAP_ARTIFACT_RUNNER_TOKEN", "")
IMAGE = os.environ.get("EAP_ARTIFACT_SANDBOX_IMAGE", "eap/office-sandbox:dev")
IMAGE_ID = IMAGE
NAMESPACE = os.environ.get("EAP_ARTIFACT_RUNNER_NAMESPACE", "eap-dev")
LABEL = "eap.office-runner=" + NAMESPACE
SLOTS = threading.BoundedSemaphore(1)
MAX_TRANSFER = 40_000_000
CANCELLED: dict[str, float] = {}
STATE_LOCK = threading.Lock()


def check_cancelled(job_id: str) -> None:
    with STATE_LOCK:
        if job_id in CANCELLED:
            raise ValueError("Task was cancelled")


def docker(args: list[str], *, payload: bytes | None = None, timeout: int = 30,
           cap: int = 64000) -> bytes:
    with tempfile.TemporaryFile() as log:
        process = subprocess.Popen(["docker", *args], stdin=subprocess.PIPE if payload else None,
                                   stdout=log, stderr=log)
        try:
            if payload:
                assert process.stdin is not None
                process.stdin.write(payload)
                process.stdin.close()
            deadline = time.monotonic() + timeout
            while process.poll() is None:
                if time.monotonic() > deadline or os.fstat(log.fileno()).st_size > cap:
                    raise ValueError("Sandbox command exceeded its time or output budget")
                time.sleep(0.05)
            if os.fstat(log.fileno()).st_size > cap:
                raise ValueError("Sandbox output exceeded its transfer budget")
            log.seek(0)
            result = log.read(cap)
            if process.returncode:
                raise ValueError("Sandbox operation failed at " + args[0] + ": " + result.decode(errors="replace")[-1000:])
            return result
        finally:
            if process.poll() is None:
                process.kill()
            process.wait()


def container_name(job_id: str) -> str:
    return "eap-office-" + str(UUID(job_id))


def remove(job_id: str) -> None:
    name = container_name(job_id)
    inspected = subprocess.run(
        ["docker", "inspect", "--format", '{{index .Config.Labels "eap.office-runner"}}', name],
        capture_output=True, timeout=10, check=False,
    )
    if inspected.returncode == 0 and inspected.stdout.decode().strip() == NAMESPACE:
        docker(["rm", "--force", name])


def stage(name: str, request: dict) -> None:
    source = request["code"]
    if not isinstance(source, str) or len(source.encode()) > 100_000:
        raise ValueError("Code exceeds the allowed size")
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w") as archive:
        entries = [("main.py" if request["language"] == "python" else "main.cjs", source.encode())]
        inputs = request.get("inputs", [])
        if not isinstance(inputs, list) or len(inputs) > 3:
            raise ValueError("Too many inputs")
        for item in inputs:
            filename = item["name"]
            # Names originate in the platform, but this boundary independently checks them.
            stem, extension = filename.rsplit(".", 1)
            if str(UUID(stem)) != stem or extension not in {"docx", "xlsx", "pptx"}:
                raise ValueError("Invalid input file")
            data = base64.b64decode(item["data"], validate=True)
            if len(data) > 10_000_000:
                raise ValueError("Input is too large")
            entries.append(("inputs/" + filename, data))
        for filename, data in entries:
            entry = tarfile.TarInfo(filename)
            entry.size, entry.uid, entry.gid, entry.mode = len(data), 10001, 10001, 0o600
            archive.addfile(entry, io.BytesIO(data))
    # Docker's archive upload endpoint cannot write a read-only root even when
    # the target is tmpfs. Stage via a fixed stdin-only program, as task UID.
    unpack = ("import sys,tarfile;from pathlib import Path;"
              "t=tarfile.open(fileobj=sys.stdin.buffer,mode='r|');"
              "[(lambda p,m:(p.parent.mkdir(parents=True,exist_ok=True),"
              "p.write_bytes(t.extractfile(m).read())))(Path('/work')/m.name,m) for m in t]")
    docker(["exec", "-i", name, "python", "-I", "-c", unpack], payload=stream.getvalue())


def execute(job_id: str, request: dict) -> dict:
    if request.get("format") not in {"docx", "xlsx", "pptx"} or request.get("language") not in {
        "python", "javascript"
    }:
        raise ValueError("Unsupported format or language")
    name = container_name(job_id)
    check_cancelled(job_id)
    remove(job_id)
    try:
        docker([
            "create", "--name", name, "--label", LABEL,
            "--network", "none", "--read-only", "--cap-drop", "ALL",
            "--security-opt", "no-new-privileges:true", "--pids-limit", "64",
            "--memory", "768m", "--memory-swap", "768m", "--cpus", "1",
            "--ulimit", "fsize=33554432:33554432", "--ulimit", "nofile=256:256",
            "--user", "10001:10001", "--workdir", "/work",
            "--tmpfs", "/work:rw,nosuid,nodev,size=100m,mode=1777",
            "--tmpfs", "/tmp:rw,nosuid,nodev,size=128m,mode=1777",
            IMAGE_ID,
        ])
        check_cancelled(job_id)
        docker(["start", name])
        check_cancelled(job_id)
        stage(name, request)
        check_cancelled(job_id)
        outcome = docker(["exec", name, "python", "-I", "/opt/eap/task.py",
                          request["language"], request["format"]], timeout=260)
        parsed = json.loads(outcome)
        if not parsed.get("ok"):
            return {"ok": False, "diagnostic": str(parsed.get("diagnostic", ""))[-4000:]}
        packed = docker(["exec", name, "python", "-I", "/opt/eap/collect.py", request["format"]], cap=MAX_TRANSFER)
        expected = {"result." + request["format"], "result.pdf", "thumbnail.png"}
        files: dict[str, str] = {}
        for filename, encoded in json.loads(packed)["files"].items():
            if filename not in expected or not isinstance(encoded, str) or len(base64.b64decode(encoded, validate=True)) > 12_000_000:
                raise ValueError("Unexpected or oversized output file")
            files[filename] = encoded
        if set(files) != expected:
            raise ValueError("The required Office output and previews are incomplete")
        return {"ok": True, "files": files, "image_id": IMAGE_ID}
    finally:
        remove(job_id)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args: object) -> None:
        pass  # Never log request bodies, generated code or credentials.

    def reply(self, status: int, value: dict) -> None:
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self) -> None:
        self.reply(200 if self.path == "/healthz" else 404, {"status": "ok"})

    def do_POST(self) -> None:
        if not TOKEN or not hmac.compare_digest(self.headers.get("Authorization", ""), "Bearer " + TOKEN):
            self.reply(401, {"error": "unauthorized"})
            return
        elements = self.path.strip("/").split("/")
        if len(elements) != 3 or elements[0] != "jobs" or elements[2] not in {"execute", "cancel"}:
            self.reply(404, {"error": "not_found"})
            return
        try:
            job_id = str(UUID(elements[1]))
            if elements[2] == "cancel":
                with STATE_LOCK:
                    for expired in list(CANCELLED):
                        if time.monotonic() - CANCELLED[expired] > 3600:
                            del CANCELLED[expired]
                    CANCELLED[job_id] = time.monotonic()
                remove(job_id)
                self.reply(200, {"cancelled": True})
                return
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= MAX_TRANSFER:
                self.reply(413, {"error": "request_size"})
                return
            if not SLOTS.acquire(blocking=False):
                self.reply(429, {"error": "runner_busy"})
                return
            try:
                request = json.loads(self.rfile.read(length))
                self.reply(200, execute(job_id, request))
            finally:
                SLOTS.release()
        except Exception:
            self.reply(422, {"ok": False, "diagnostic": "Sandbox execution or output validation failed"})


if __name__ == "__main__":
    if len(TOKEN) < 32:
        raise SystemExit("Configure a dedicated EAP_ARTIFACT_RUNNER_TOKEN of at least 32 characters")
    IMAGE_ID = docker(["image", "inspect", "--format", "{{.Id}}", IMAGE]).decode().strip()
    # Remove only this Runner's abandoned containers after a restart; never unrelated workloads.
    for abandoned in docker(["ps", "-aq", "--filter", "label=" + LABEL]).decode().split():
        docker(["rm", "--force", abandoned])
    ThreadingHTTPServer(("0.0.0.0", 8030), Handler).serve_forever()
