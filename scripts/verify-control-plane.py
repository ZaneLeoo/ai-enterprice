"""Run inside API container. Creates and drops only a uniquely named test DB."""

import hashlib
import json
import logging
import os
import secrets
import sys
import time
from threading import Event
from io import BytesIO
from unittest.mock import patch
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

import psycopg
import httpx
from alembic import command
from alembic.config import Config
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from psycopg import sql
from sqlalchemy.engine import make_url

from eap_api.admin_auth import PBKDF_ROUNDS
from eap_api.config import get_settings
from eap_api.control_errors import ControlError
from eap_api.agent_runtime import AgentRuntime
from eap_api.main import create_app
from eap_api.mcp_catalog import MOCK_ID, MOCK_TOOL, MOCK_TOOL_ID, McpCatalog
from eap_api.model_probe import ProbeResult

ADMIN = "/api/v1/admin"


def check(response, status=200):
    assert response.status_code == status, (
        response.request.method, response.request.url.path, response.status_code,
        response.json().get("error", {}).get("code") if response.status_code >= 400 else None,
    )
    return response.json() if status != 204 else None


def verify_models(client, database_url):
    payload = {
        "display_name": "模型契约测试", "api_key": "offline-test-secret",
        "config": {"base_url": "https://api.deepseek.com", "model_name": "mock-only"},
    }
    model = check(client.post(f"{ADMIN}/models", json=payload), 201)
    endpoint = f"{ADMIN}/models/{model['id']}"
    assert model["current_version"] == 1 and model["has_key"]
    assert "api_key" not in model and "encrypted_key" not in model
    with psycopg.connect(database_url) as conn:
        encrypted = conn.execute("SELECT encrypted_key FROM control_model_versions").fetchone()[0]
        assert payload["api_key"].encode() not in encrypted
        assert Fernet(os.environ["EAP_RESOURCE_KEY"].encode()).decrypt(encrypted) == payload["api_key"].encode()
    assert check(client.get(endpoint)) == model
    check(client.post(f"{ADMIN}/models", json=payload), 409)
    changed = {"display_name": model["display_name"], "config": {**model["config"], "model_name": "mock-v2"}}
    assert check(client.put(endpoint, json=changed))["current_version"] == 2
    bad_url = {**changed, "api_key": payload["api_key"], "config": {**changed["config"], "base_url": "http://169.254.169.254"}}
    check(client.put(endpoint, json=bad_url), 422)
    with patch("eap_api.control_models.probe_model", return_value=ProbeResult(latency_ms=1)) as probe:
        check(client.post(f"{endpoint}/test"))
        settings = probe.call_args.args[0]
        assert settings.api_key.get_secret_value() == payload["api_key"] and settings.name == "mock-v2"
    check(client.delete(endpoint), 204)
    check(client.get(endpoint), 404)
    if "--live" in sys.argv:
        imported = check(client.post(f"{ADMIN}/models/import-local"), 201)
        check(client.post(f"{ADMIN}/models/{imported['id']}/test"))
        print("PASS: imported real local model, live connectivity with encrypted credential")
    print("PASS: model CRUD, encrypted storage, revision isolation, URL allowlist, sanitized API")


def verify_agents(client):
    model = check(client.post(f"{ADMIN}/models", json={
        "display_name": "发布验证模型", "api_key": "offline-test-secret",
        "config": {"base_url": "https://api.deepseek.com", "model_name": "mock-only"},
    }), 201)
    draft = {"name": "发布验证助手", "prompt": "回复第一版", "model_id": model["id"]}
    agent = check(client.post(f"{ADMIN}/agents", json={"draft": draft}), 201)
    endpoint = f"{ADMIN}/agents/{agent['id']}"
    assert agent["published_version"] is None
    first = check(client.post(f"{endpoint}/publish"), 201)
    assert first["config"]["prompt"] == "回复第一版" and first["model_version"] == 1
    check(client.put(endpoint, json={"draft": {**draft, "prompt": "回复第二版"}}))
    assert check(client.get(f"{endpoint}/versions")) == [first]
    second = check(client.post(f"{endpoint}/publish"), 201)
    assert second["version"] == 2 and second["config"]["prompt"] == "回复第二版"
    rolled_back = check(client.post(f"{endpoint}/activate/1"))
    assert rolled_back["published_version"] == 1 and rolled_back["draft"]["prompt"] == "回复第二版"
    assert check(client.get(f"{endpoint}/versions")) == [second, first]
    assert check(client.post(f"{endpoint}/publish"), 201)["version"] == 3
    check(client.delete(f"{ADMIN}/models/{model['id']}"), 409)
    check(client.delete(endpoint), 409)
    check(client.put(f"{ADMIN}/models/{model['id']}", json={
        "display_name": model["display_name"], "config": model["config"], "enabled": False,
    }))
    check(client.post(f"{endpoint}/publish"), 409)
    print("PASS: draft isolation, immutable publications, rollback pointer and resource reference protection")

    return model, endpoint, draft


def skill_archive(*, version="1", extra=None):
    content = BytesIO()
    with ZipFile(content, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr("check-skill/SKILL.md", "---\nname: check-skill\ndescription: Read-only check\n---\nRead references/check.txt on demand.")
        archive.writestr("check-skill/references/check.txt", f"locked-reference-v{version}")
        if extra:
            archive.writestr(*extra)
    return ("check-skill.zip", content.getvalue(), "application/zip")


def verify_skills(client, model, agent_endpoint, draft):
    skills = f"{ADMIN}/skills"
    check(client.post(skills, files={"file": skill_archive(extra=("../escape", "x"))}), 422)
    check(client.post(skills, files={"file": skill_archive(extra=("check-skill/references/code.py", "print(1)"))}), 422)
    check(client.post(skills, files={"file": skill_archive(extra=("check-skill/references/large.txt", "x" * (256 * 1024)))}), 422)
    skill = check(client.post(skills, files={"file": skill_archive()}), 201)
    endpoint = f"{skills}/{skill['id']}"
    assert check(client.get(skills)) == [skill]
    check(client.post(skills, files={"file": skill_archive()}), 409)
    check(client.put(f"{ADMIN}/models/{model['id']}", json={
        "display_name": model["display_name"], "config": model["config"], "enabled": True,
    }))
    draft = {**draft, "skills": [{"id": skill["id"], "version": 1}]}
    check(client.put(agent_endpoint, json={"draft": draft}))
    published = check(client.post(f"{agent_endpoint}/publish"), 201)
    assert published["config"]["skills"] == draft["skills"]
    first = check(client.get(f"{endpoint}/versions/1"))
    assert first["documents"]["references/check.txt"] == "locked-reference-v1"
    second = check(client.post(f"{endpoint}/versions", files={"file": skill_archive(version="2")}), 201)
    assert second["version"] == 2 and second["content_hash"] != first["content_hash"]
    assert check(client.get(f"{endpoint}/versions/1")) == first
    check(client.patch(endpoint, json={"enabled": False}))
    assert check(client.post(f"{agent_endpoint}/publish"), 409)["error"]["code"] == "skill_disabled"
    check(client.patch(endpoint, json={"enabled": True}))
    print("PASS: Skill ZIP validation, immutable documents, Agent version binding and disablement")
    return endpoint, agent_endpoint, draft


def verify_tools(client, skill_endpoint, agent_endpoint, draft):
    tools = check(client.get(f"{ADMIN}/tools"))
    assert {(tool["source"], tool["name"]) for tool in tools if tool["source"] == "builtin"} == {
        ("builtin", "calculator"), ("builtin", "get_current_time"), ("builtin", "present"),
    }
    tool = next(tool for tool in tools if tool["name"] == "calculator")
    endpoint = f"{ADMIN}/tools/{tool['id']}"
    versions = check(client.get(f"{endpoint}/versions"))
    assert len(versions) == 1 and versions[0]["spec"]["input_schema"]["required"] == ["expression"]
    ref = {"id": tool["id"], "version": tool["current_version"]}
    skill = check(client.post(
        f"{skill_endpoint}/versions", files={"file": skill_archive(version="3")}, data={"tools": json.dumps([ref])},
    ), 201)
    assert skill["tools"] == [ref]
    draft = {**draft, "skills": [{"id": skill["skill_id"], "version": skill["version"]}]}
    check(client.put(agent_endpoint, json={"draft": draft}))
    assert check(client.post(f"{agent_endpoint}/publish"), 409)["error"]["code"] == "skill_tools_not_allowed"
    check(client.put(agent_endpoint, json={"draft": {**draft, "tools": [ref]}}))
    check(client.post(f"{agent_endpoint}/publish"), 201)
    update = {"display_name": "计算器（验证）", "notes": "只读", "enabled": False}
    check(client.patch(endpoint, json=update))
    assert check(client.post(f"{agent_endpoint}/publish"), 409)["error"]["code"] == "tool_disabled"
    check(client.patch(endpoint, json={**update, "enabled": True}))
    assert check(client.get(f"{endpoint}/versions")) == versions
    print("PASS: builtin code registration, schema history, enable/disable and explicit Agent allowlist")
    return agent_endpoint, draft


def verify_mcp(client, agent_endpoint, draft):
    root = f"{ADMIN}/mcp-servers"
    endpoint = f"{root}/{MOCK_ID}"
    tool_endpoint = f"{ADMIN}/tools/{MOCK_TOOL_ID}"
    check(client.post(root, json={"display_name": "blocked", "url": "http://169.254.169.254"}), 422)
    assert check(client.get(endpoint))["has_token"] is False
    assert check(client.post(f"{endpoint}/test"))["tool_count"] == 1
    check(client.post(f"{endpoint}/sync"))
    assert check(client.get(f"{endpoint}/changes")) == []
    tool = check(client.get(tool_endpoint))
    assert tool["source"] == "mcp" and tool["current_version"] == 1 and tool["enabled"]
    before = check(client.get(f"{tool_endpoint}/versions"))[0]
    from eap_api.control_tools import ToolSpec
    changed = ToolSpec.model_validate({
        **before["spec"], "input_schema": {**before["spec"]["input_schema"], "additionalProperties": False},
    })
    ref = {"id": MOCK_TOOL_ID, "version": 1}
    draft = {**draft, "skills": [], "tools": [ref]}
    check(client.put(agent_endpoint, json={"draft": draft}))
    check(client.post(f"{agent_endpoint}/publish"), 201)
    with patch("eap_api.control_mcp.discover_catalog", side_effect=ControlError(502, "mcp_unavailable", "failed")):
        check(client.post(f"{endpoint}/sync"), 502)
    assert check(client.get(tool_endpoint)) == tool
    with patch("eap_api.control_mcp.discover_catalog", return_value=McpCatalog("Mock", "test", {MOCK_TOOL: changed})):
        check(client.post(f"{endpoint}/sync"))
        check(client.post(f"{endpoint}/sync"))
    changes = check(client.get(f"{endpoint}/changes"))
    assert len(changes) == 1 and changes[0]["approved"] == before
    assert changes[0]["observed"]["version"] == 2
    assert {binding["kind"] for binding in changes[0]["bindings"]} >= {"agent-draft", "agent"}
    assert check(client.post(f"{agent_endpoint}/publish"), 409)["error"]["code"] == "tool_version_unavailable"
    confirmation = f"{endpoint}/tools/{MOCK_TOOL_ID}/confirm"
    check(client.post(f"{confirmation}/1"), 409)
    check(client.post(f"{confirmation}/2"))
    check(client.post(f"{agent_endpoint}/publish"), 409)
    check(client.put(agent_endpoint, json={"draft": {**draft, "tools": [{**ref, "version": 2}]}}))
    check(client.post(f"{agent_endpoint}/publish"), 201)
    with patch("eap_api.control_mcp.discover_catalog", return_value=McpCatalog("Mock", "test", {})):
        check(client.post(f"{endpoint}/sync"))
    assert check(client.get(f"{endpoint}/changes"))[0]["observed"] is None
    check(client.post(f"{agent_endpoint}/publish"), 409)
    print("PASS: real MCP discovery, staged drift, impacted bindings, stale confirmation, failed sync and removal")


def verify_runtime_catalog(client, agent_endpoint):
    agent = check(client.get(agent_endpoint))
    public = check(client.get("/api/v1/agents"))
    assert any(item["id"] == agent["id"] and item["published_version"] == agent["published_version"] for item in public)
    session = check(client.post("/api/v1/sessions", json={"agent_id": agent["id"]}), 201)
    assert session["agent_id"] == agent["id"]
    check(client.put(agent_endpoint, json={"draft": agent["draft"], "enabled": False}))
    assert all(item["id"] != agent["id"] for item in check(client.get("/api/v1/agents")))
    check(client.put(agent_endpoint, json={"draft": agent["draft"], "enabled": True}))
    check(client.post("/api/v1/sessions", json={"agent_id": agent["id"]}), 201)
    print("PASS: runtime Agent catalog, published session pinning and live disablement")


def wait_run(client, run_id, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        run = check(client.get(f"/api/v1/runs/{run_id}"))
        if run["status"] in {"succeeded", "failed", "cancelled", "interrupted"}:
            return run
        time.sleep(.15)
    raise AssertionError("Run did not finish within its acceptance deadline")


def verify_dynamic_runtime(client):
    """Real graph, PostgreSQL and MCP; deterministic model HTTP, no fake Agent loop."""
    import asyncio
    tools = check(client.get(f"{ADMIN}/tools"))
    calculator = next(t for t in tools if t["id"] == "builtin:calculator")
    mock = next(t for t in tools if t["id"] == MOCK_TOOL_ID)
    skill = check(client.get(f"{ADMIN}/skills"))[0]
    model = check(client.post(f"{ADMIN}/models", json={
        "display_name": "运行时验证模型", "api_key": "offline-secret",
        "config": {"base_url": "https://api.deepseek.com", "model_name": "runtime-check"},
    }), 201)
    refs = [{"id": t["id"], "version": t["current_version"]} for t in (calculator, mock)]
    draft = {"name": "运行时验证助手", "prompt": "locked-prompt-one", "model_id": model["id"],
             "limits": {"max_model_calls": 10}, "tools": refs, "skills": [{"id": skill["id"], "version": 1}]}
    agent = check(client.post(f"{ADMIN}/agents", json={"draft": draft}), 201)
    endpoint = f"{ADMIN}/agents/{agent['id']}"
    check(client.post(f"{endpoint}/publish"), 201)
    # An unpublished rename must not leak into the public catalog.
    check(client.put(endpoint, json={"draft": {**draft, "name": "unpublished-name"}}))
    assert next(a for a in check(client.get("/api/v1/agents")) if a["id"] == agent["id"])["name"] == draft["name"]
    session = check(client.post("/api/v1/sessions", json={"agent_id": agent["id"]}), 201)
    ready, release = Event(), Event()
    calls = []
    mode = "locked"

    async def handle(request):
        payload = json.loads(request.content)
        calls.append(payload)
        if len(calls) == 1:
            ready.set()
            while not release.is_set():
                await asyncio.sleep(.02)
        index = len(calls)
        if mode == "locked":
            assert "locked-prompt-one" in json.dumps(payload)
            assert "locked-prompt-two" not in json.dumps(payload)
            sequence = [
                ("read_file", {"file_path": "/skills/check-skill/SKILL.md"}),
                ("read_file", {"file_path": "/skills/check-skill/references/check.txt"}),
                ("calculator", {"expression": "125+75"}),
                (MOCK_TOOL, {"work_order_id": "WO-20261106-001"}),
            ]
            if index == 3:
                assert "locked-reference-v1" in json.dumps(payload)
                assert "locked-reference-v4" not in json.dumps(payload)
            operation = sequence[index - 1] if index <= len(sequence) else None
        elif mode == "disable":
            operation = ("calculator", {"expression": "1+1"})
        else:
            assert "locked-prompt-two" in json.dumps(payload)
            operation = None
        message = {"role": "assistant", "content": "runtime-verified" if operation is None else ""}
        if operation:
            name, args = operation
            message["tool_calls"] = [{"id": f"call-{index}", "type": "function", "function": {
                "name": name, "arguments": json.dumps(args),
            }}]
        return httpx.Response(200, json={"id": f"completion-{index}", "object": "chat.completion", "created": 0,
            "model": "runtime-check", "choices": [{"index": 0, "message": message, "finish_reason": "tool_calls" if operation else "stop"}]})

    class VerifiedRuntime(AgentRuntime):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs, transport=httpx.MockTransport(handle))
        async def invoke(self, message, **kwargs):
            return await super().invoke(message, **{**kwargs, "stream": False})

    key = uuid4().hex
    def submit(key=key):
        return client.post(f"/api/v1/sessions/{session['id']}/runs", json={"message": "runtime check"}, headers={"Idempotency-Key": key})
    with patch("eap_api.run_manager.AgentRuntime", VerifiedRuntime):
        run = check(submit(), 202)
        assert ready.wait(10), "model did not start"
        check(client.put(endpoint, json={"draft": {**draft, "prompt": "locked-prompt-two"}}))
        check(client.post(f"{endpoint}/publish"), 201)
        check(client.post(f"{ADMIN}/skills/{skill['id']}/versions", files={"file": skill_archive(version="4")}), 201)
        release.set()
        finished = wait_run(client, run["id"])
        assert finished["status"] == "succeeded", finished["error_code"]
        assert finished["snapshot"]["agent_version"] == 1
        assert finished["snapshot"]["model_version"] == 1
        assert finished["snapshot"]["skill_refs"] == draft["skills"]
        assert "offline-secret" not in json.dumps(finished)
        events = check(client.get(f"/api/v1/sessions/{session['id']}/transcript-events"))
        assert {e["data"].get("name") for e in events if e["kind"] == "tool.completed"} >= {"calculator", MOCK_TOOL, "read_file"}
        assert any("64" in e["data"].get("summary", "") for e in events if e["data"].get("name") == MOCK_TOOL)
        check(client.put(endpoint, json={"draft": draft, "enabled": False}))
        assert check(submit(), 202)["id"] == run["id"]
        check(submit(uuid4().hex), 409)
        check(client.put(endpoint, json={"draft": draft, "enabled": True}))
        mode = "next"
        calls.clear()
        next_run = check(submit(uuid4().hex), 202)
        assert wait_run(client, next_run["id"])["status"] == "succeeded"
        mode = "disable"
        calls.clear(); ready.clear(); release.clear()
        disabled_run = check(submit(uuid4().hex), 202)
        assert ready.wait(10)
        update = {"display_name": calculator["display_name"], "notes": calculator["notes"], "enabled": False}
        check(client.patch(f"{ADMIN}/tools/{calculator['id']}", json=update))
        release.set()
        failed = wait_run(client, disabled_run["id"])
        assert failed["status"] == "failed" and failed["error_code"] == "tool_disabled"
        assert len(calls) == 1
        check(client.patch(f"{ADMIN}/tools/{calculator['id']}", json={**update, "enabled": True}))
    check(client.post("/api/v1/agent/invoke", json={"message": "bypass"}), 404)
    print("PASS: actual graph + Skill on-demand reads + registry MCP call, pinned running version, next-Run update, idempotent replay after disable, emergency tool disable, no debug bypass")


def verify_live_runtime(client):
    model = next(m for m in check(client.get(f"{ADMIN}/models")) if m["display_name"].startswith("本机 ·"))
    mock = next(t for t in check(client.get(f"{ADMIN}/tools")) if t["id"] == MOCK_TOOL_ID)
    draft = {"name": "真实模型运行验证", "model_id": model["id"],
        "prompt": "你是企业助手，按用户要求调用已提供的工具，准确说明 Mock 数据来源。",
        "tools": [{"id": mock["id"], "version": mock["current_version"]}]}
    agent = check(client.post(f"{ADMIN}/agents", json={"draft": draft}), 201)
    check(client.post(f"{ADMIN}/agents/{agent['id']}/publish"), 201)
    session = check(client.post("/api/v1/sessions", json={"agent_id": agent["id"]}), 201)
    run = check(client.post(f"/api/v1/sessions/{session['id']}/runs", headers={"Idempotency-Key": uuid4().hex},
        json={"message": "请调用工具查询 WO-20261106-001，回答完成进度和数据来源。"}), 202)
    result = wait_run(client, run["id"], 90)
    assert result["status"] == "succeeded", result["error_code"]
    assert "64" in result["output"] and "Mock" in result["output"]
    events = check(client.get(f"/api/v1/sessions/{session['id']}/transcript-events"))
    assert any(e["kind"] == "tool.completed" and e["data"].get("name") == MOCK_TOOL for e in events)
    assert any(e["kind"] == "message.completed" for e in events)
    print("PASS: live encrypted registry model + published Agent + registered MCP + final streaming response")


def main():
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    url = make_url(get_settings().database_url.get_secret_value())
    target = "eap_control_check_" + uuid4().hex
    admin_url = url.set(drivername="postgresql", database="postgres").render_as_string(hide_password=False)
    db_url = url.set(drivername="postgresql", database=target).render_as_string(hide_password=False)
    password = secrets.token_urlsafe(24)
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF_ROUNDS).hex()
    with psycopg.connect(admin_url, autocommit=True) as admin_conn:
        admin_conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ.update(
                EAP_ENVIRONMENT="test", EAP_CHAT_ENABLED="true",
                EAP_DATABASE_URL=url.set(database=target).render_as_string(hide_password=False),
                EAP_ADMIN_USERNAME="test-admin",
                EAP_ADMIN_PASSWORD_HASH=f"pbkdf2-sha256${salt.hex()}${digest}",
                EAP_ADMIN_COOKIE_SECURE="false", EAP_RESOURCE_KEY=Fernet.generate_key().decode(),
            )
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            with TestClient(create_app()) as client:
                check(client.get(f"{ADMIN}/models"), 401)
                check(client.post(f"{ADMIN}/login", json={"username": "test-admin", "password": password}))
                verify_models(client, db_url)
                agent_endpoint, draft = verify_tools(
                    client, *verify_skills(client, *verify_agents(client))
                )
                verify_runtime_catalog(client, agent_endpoint)
                verify_dynamic_runtime(client)
                if "--live" in sys.argv:
                    verify_live_runtime(client)
                verify_mcp(client, agent_endpoint, draft)
                check(client.post(f"{ADMIN}/logout"), 204)
                check(client.get(f"{ADMIN}/models"), 401)
        finally:
            assert target.startswith("eap_control_check_") and len(target) == 50
            admin_conn.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


if __name__ == "__main__":
    main()
