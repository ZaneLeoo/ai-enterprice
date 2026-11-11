"""Isolated PG/HTTP/Deep Agents/real Docker acceptance. --live consumes model tokens.

Run in an API container with this script mounted at /checks. Only disposable test
users, balances and sessions are changed. Output files are retained under /tmp for
visual QA; credentials, generated programs and model drafts are never printed.
"""

import argparse
import asyncio
import io
import json
import logging
import os
import time
import zipfile
from contextlib import ExitStack
from functools import partial
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4
from xml.etree import ElementTree

import httpx
import psycopg
from alembic import command
from alembic.config import Config
from cryptography.fernet import Fernet
from eap_api.agent_runtime import AgentRuntime
from eap_api.artifact_contract import FORMATS
from eap_api.artifact_service import ArtifactService
from eap_api.config import get_settings
from eap_api.control_errors import ControlError
from eap_api.identity import hash_password
from eap_api.main import create_app
from eap_api.model_config import load_model_settings
from langchain_core.messages import AIMessageChunk
from psycopg import sql
from sqlalchemy.engine import make_url

PASSWORD = "isolated-office-test-password"
ISOLATION_PROBE = '''import os, socket
from pathlib import Path
assert os.getuid() == 10001
assert not Path('/var/run/docker.sock').exists()
assert not any(k.startswith('EAP_') or k.startswith('POSTGRES_') for k in os.environ)
status = Path('/proc/self/status').read_text()
assert 'NoNewPrivs:\\t1' in status and 'CapEff:\\t0000000000000000' in status
assert Path('/sys/fs/cgroup/memory.max').read_text().strip() == '805306368'
assert Path('/sys/fs/cgroup/pids.max').read_text().strip() == '64'
try:
    Path('/opt/eap/isolation-probe').write_text('untrusted')
    raise AssertionError('Root filesystem was writable')
except OSError:
    pass
try:
    socket.create_connection(('1.1.1.1', 443), timeout=0.3)
    raise AssertionError('Sandbox egress was reachable')
except OSError:
    pass
'''
PROGRAMS = {
    "docx": ISOLATION_PROBE + """from docx import Document
from docx.oxml.ns import qn
d=Document();s=d.styles['Normal'];s.font.name='Noto Sans CJK SC'
s.element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'),'Noto Sans CJK SC')
d.add_heading('生产周报 · 示例',0)
d.add_paragraph('计划500件，完成320件，剩余180件，完成率64%。')
d.save('/work/output/result.docx')
""",
    "xlsx": """from openpyxl import Workbook
from openpyxl.styles import Font
w=Workbook();s=w.active;s.title='示例'
s.append(['月份','数量']);s.append(['一月',10]);s.append(['二月',20]);s.append(['三月',30]);s.append(['合计','=SUM(B2:B4)'])
for row in s:
 for c in row:c.font=Font(name='Noto Sans CJK SC')
s.column_dimensions['A'].width=20;s.column_dimensions['B'].width=16
s.sheet_properties.pageSetUpPr.fitToPage=True;s.page_setup.fitToWidth=1;s.page_setup.fitToHeight=1
w.save('/work/output/result.xlsx')
""",
    "pptx": """const PptxGenJS=require('pptxgenjs');const p=new PptxGenJS();p.layout='LAYOUT_WIDE';
p.theme={headFontFace:'Noto Sans CJK SC',bodyFontFace:'Noto Sans CJK SC',lang:'zh-CN'};
let s=p.addSlide();s.addText('生产进度 · 示例',{x:0.6,y:0.5,w:12,h:0.8,fontSize:30,bold:true});
s.addChart(p.ChartType.bar,[{name:'数量',labels:['计划','完成','剩余'],values:[500,320,180]}],{x:1,y:1.8,w:11,h:4.6,showValue:true,showLegend:false,chartColors:['356A94']});
p.writeFile({fileName:'/work/output/result.pptx'});
""",
}
REQUESTS = {
    "docx": "生成一份中文 Word 生产周报，1页。使用示例数据：计划500件，完成320件，剩余180件，完成率64%。有标题、结论、指标表格和建议。",
    "xlsx": "生成一个中文 Excel。A1/B1为月份/数量，A2到A4为一月/二月/三月，B2到B4是10/20/30；A5为合计，B5必须使用真实公式=SUM(B2:B4)，结果60。标注示例，设置中文字体和合理列宽，打印1页。",
    "pptx": "生成一份中文 PowerPoint，2页、16:9，主题为示例生产周报。示例数据计划500、完成320、剩余180、64%。第一页标题和3个指标；第二页包含真正可编辑的原生柱状图，不能用图片替代图表。使用 Noto Sans CJK SC 字体、深蓝灰配色，版式清晰不溢出。",
}


async def request(client, method, path, status=200, **kwargs):
    response = await client.request(method, path, **kwargs)
    assert response.status_code == status, (method, path, response.status_code, response.json().get("error", {}).get("code"))
    return response.json() if response.content else None


async def finished(client, run_id):
    for _ in range(500):
        run = await request(client, "GET", f"/runs/{run_id}")
        if run["status"] in {"succeeded", "failed", "interrupted", "cancelled"}:
            return run
        await asyncio.sleep(0.15)
    raise AssertionError("Parent Run did not finish")


async def verify(live, output, formats):
    state = {"format": "docx", "source": None, "cancel": False, "stream_cancel": False, "multiple": False}
    streamed = asyncio.Event()

    async def parent_model(wire):
        payload = json.loads(wire.content)
        after = any(message["role"] == "tool" for message in payload["messages"])
        if after:
            delta, reason = {"content": "文件任务已受理，请在卡片查看进度。"}, "stop"
        else:
            name = next(name for name, extension in FORMATS.items() if extension == state["format"])
            args = {"title": "示例生产周报", "instructions": REQUESTS[state["format"]] + (" CANCEL_CONTRACT" if state["cancel"] else ""), "source_artifact_id": state["source"]}
            calls = [{"index": 0, "id": "office-contract-call", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}]
            # A different call ID and slightly changed generated prose must not
            # create another file. Explicitly different delivery keys still may.
            repeated_args = {**args, "title": args["title"] + "（补充）", "instructions": args["instructions"] + " 保留中文标题。"}
            calls.append({"index": 1, "id": "office-duplicate-call", "type": "function", "function": {"name": name, "arguments": json.dumps(repeated_args)}})
            if state["multiple"]:
                calls.append({"index": 2, "id": "office-appendix-call", "type": "function", "function": {"name": name, "arguments": json.dumps({**args, "title": "独立附件", "file_key": "appendix"})}})
            delta = {"tool_calls": calls}
            reason = "tool_calls"
        frames = ["data: " + json.dumps({"id": "after" if after else "before", "object": "chat.completion.chunk", "created": 0, "model": "contract", "choices": [{"index": 0, "delta": part, "finish_reason": finish}]}) + "\n\n" for part, finish in [(delta, None), ({}, reason)]]
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, text="".join(frames) + "data: [DONE]\n\n")

    class CodeModel:
        async def astream(self, messages, **_kwargs):
            payload = json.loads(messages[1].content)
            if state["stream_cancel"]:
                yield AIMessageChunk(content="```python\n# partial code received before cancellation\n")
                streamed.set()
                await asyncio.sleep(120)
            extension = payload["format"]
            code = PROGRAMS[extension]
            if extension == "pptx" and not payload["execution_diagnostic"]:
                code = code.replace("p.writeFile", "s.addText('intentional collision',{x:0.6,y:0.5,w:12,h:0.8});p.writeFile")
            if "CANCEL_CONTRACT" in payload["instructions"]:
                code = "import time\ntime.sleep(120)\n" + PROGRAMS["docx"]
                language = "python"
            else:
                language = "javascript" if extension == "pptx" else "python"
            yield AIMessageChunk(content=f"```{language}\n{code}\n```", usage_metadata={"input_tokens": 100, "output_tokens": 60, "total_tokens": 160})

    with ExitStack() as patches:
        if not live:
            patches.enter_context(patch("eap_api.run_manager.AgentRuntime", partial(AgentRuntime, transport=httpx.MockTransport(parent_model))))
            patches.enter_context(patch("eap_api.artifact_service.create_chat_model", lambda *_args, **_kwargs: CodeModel()))
        app = create_app()
        async with app.router.lifespan_context(app):
            transport = httpx.ASGITransport(app=app)
            async with (httpx.AsyncClient(transport=transport, base_url="http://test.local/api/v1") as admin,
                        httpx.AsyncClient(transport=transport, base_url="http://test.local/api/v1") as owner,
                        httpx.AsyncClient(transport=transport, base_url="http://test.local/api/v1") as other):
                await request(admin, "POST", "/admin/login", json={"username": "office-admin", "password": PASSWORD})
                inventory = await request(admin, "GET", "/admin/tools")
                tools = [item for item in inventory if item["name"] in FORMATS]
                assert len(tools) == 3 and all(item["effect"] == "artifact_create" and not item["read_only"] for item in tools)
                refs = [{"id": item["id"], "version": item["current_version"]} for item in tools]
                model_settings = load_model_settings()
                model = await request(admin, "POST", "/admin/models", 201, json={"display_name": "Office验收模型", "api_key": model_settings.api_key.get_secret_value(), "config": {"base_url": str(model_settings.base_url), "model_name": model_settings.name, "provider": model_settings.provider, "thinking": model_settings.thinking}})
                agent = await request(admin, "POST", "/admin/agents", 201, json={"draft": {"name": "Office隔离验收", "model_id": model["id"], "prompt": "按要求生成文件，准确使用可用文件工具。", "tools": refs, "limits": {"max_output_tokens": 4096, "timeout_seconds": 120}}})
                await request(admin, "POST", f"/admin/agents/{agent['id']}/publish", 201)
                role_payload = {"name": "Office验收角色", "permissions": ["chat.use", "agent.use", "tool.use"], "resources": [{"resource_type": "tool", "resource_id": ref["id"]} for ref in refs] + [{"resource_type": "agent", "resource_id": agent["id"]}]}
                role = await request(admin, "POST", "/admin/identity/roles", 201, json=role_payload)
                for username, client in (("office-owner", owner), ("office-other", other)):
                    user = await request(admin, "POST", "/admin/identity/users", 201, json={"username": username, "display_name": username, "password": PASSWORD})
                    await request(admin, "PUT", f"/admin/identity/users/{user['id']}/roles", 204, json={"role_ids": [role["id"]]})
                    await request(client, "POST", "/auth/login", json={"username": username, "password": PASSWORD})
                sessions, artifacts = [], []

                async def start(extension, session=None):
                    state["format"] = extension
                    session = session or await request(owner, "POST", "/sessions", 201, json={"agent_id": agent["id"]})
                    headers = {"Idempotency-Key": uuid4().hex}
                    payload = {"message": REQUESTS[extension] + (" 修改刚才的文件，保留旧版本。" if state["source"] else "")}
                    run = await request(owner, "POST", f"/sessions/{session['id']}/runs", 202, headers=headers, json=payload)
                    repeated = await request(owner, "POST", f"/sessions/{session['id']}/runs", 202, headers=headers, json=payload)
                    assert run["id"] == repeated["id"]
                    done = await finished(owner, run["id"])
                    assert done["status"] == "succeeded", done.get("error_code")
                    events = await request(owner, "GET", f"/sessions/{session['id']}/transcript-events")
                    receipts = [event["data"]["artifact_job"] for event in events if event["run_id"] == run["id"] and "artifact_job" in event["data"]]
                    assert len(receipts) >= 1, "Expected real Tool Calling job receipt"
                    if not live:
                        expected = 2 if state["multiple"] else 1
                        assert len(receipts) == (3 if state["multiple"] else 2)
                        assert len({item["job_id"] for item in receipts}) == expected, "Different call IDs must reuse the delivery"
                        async with app.state.chat_store.pool.connection() as conn:
                            count = await (await conn.execute("SELECT count(*) AS n FROM artifact_jobs WHERE run_id=%s", (run["id"],))).fetchone()
                            assert count["n"] == expected
                    return session, run, receipts[0]["job_id"]

                async def wait_job(job_id, statuses=None):
                    deadline = time.monotonic() + 650
                    while time.monotonic() < deadline:
                        job = await request(owner, "GET", f"/artifacts/jobs/{job_id}")
                        if job["status"] in (statuses or {"succeeded", "failed", "cancelled", "interrupted"}):
                            return job
                        await asyncio.sleep(0.3)
                    raise AssertionError("Generation job did not finish")

                for extension in formats:
                    started = time.monotonic()
                    session, run, job_id = await start(extension)
                    job = await wait_job(job_id)
                    assert job["status"] == "succeeded", (extension, job["error_code"], job["attempt"])
                    if not live and extension == "pptx":
                        assert job["attempt"] == 2, "Known layout collision must enter code repair"
                    artifact = job["artifact"]
                    assert artifact and artifact["version"] == 1
                    original = await owner.get(artifact["download_url"].removeprefix("/api/v1"))
                    assert original.status_code == 200 and original.content.startswith(b"PK")
                    assert original.headers["cache-control"] == "no-store" and "attachment" in original.headers["content-disposition"]
                    preview = await owner.get(artifact["preview_url"].removeprefix("/api/v1"))
                    assert preview.content.startswith(b"%PDF-") and preview.headers["content-security-policy"].startswith("sandbox")
                    thumbnail = await owner.get(artifact["thumbnail_url"].removeprefix("/api/v1"))
                    assert thumbnail.content.startswith(b"\x89PNG")
                    for path in (f"/artifacts/jobs/{job_id}", artifact["download_url"].removeprefix("/api/v1"), artifact["preview_url"].removeprefix("/api/v1")):
                        await request(other, "GET", path, 404)
                    with zipfile.ZipFile(io.BytesIO(original.content)) as archive:
                        if extension == "xlsx":
                            ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
                            sheet = ElementTree.fromstring(archive.read("xl/worksheets/sheet1.xml"))
                            cell = sheet.find(".//s:c[@r='B5']", ns)
                            assert cell is not None and cell.find("s:f", ns) is not None and float(cell.find("s:v", ns).text) == 60
                        if extension == "pptx":
                            assert any(name.startswith("ppt/charts/chart") and name.endswith(".xml") for name in archive.namelist())
                            assert b"<a:t>" in archive.read("ppt/slides/slide1.xml")
                    destination = output / extension
                    destination.mkdir(parents=True, exist_ok=True)
                    (destination / ("result." + extension)).write_bytes(original.content)
                    (destination / "preview.pdf").write_bytes(preview.content)
                    (destination / "thumbnail.png").write_bytes(thumbnail.content)
                    stream = await owner.get(f"/artifacts/jobs/{job_id}/events")
                    assert "job.updated" in stream.text and '"status": "succeeded"' in stream.text
                    async with app.state.chat_store.pool.connection() as conn:
                        rows = await conn.execute("SELECT estimated,total_tokens FROM usage_records WHERE model_call_id IN (SELECT id FROM governance_model_calls WHERE artifact_job_id=%s)", (job_id,))
                        usage = await rows.fetchall()
                        assert usage and all(item["total_tokens"] > 0 for item in usage)
                    print(json.dumps({"format": extension, "live_model": live, "seconds": round(time.monotonic() - started, 2), "attempts": job["attempt"], "generation_calls": len(usage), "tokens": sum(item["total_tokens"] for item in usage), "checks": artifact["checks"]}, ensure_ascii=False), flush=True)
                    sessions.append(session)
                    artifacts.append(artifact)

                if not live:
                    state["multiple"] = True
                    _, multiple_run, _ = await start("docx")
                    async with app.state.chat_store.pool.connection() as conn:
                        rows = await (await conn.execute("SELECT id FROM artifact_jobs WHERE run_id=%s", (multiple_run["id"],))).fetchall()
                    for row in rows:
                        assert (await wait_job(row["id"]))["status"] == "succeeded"
                    state["multiple"] = False
                    state["source"] = artifacts[0]["id"]
                    _, _, edited_id = await start("docx", sessions[0])
                    edited = await wait_job(edited_id)
                    assert edited["status"] == "succeeded" and edited["artifact"]["version"] == 2
                    assert edited["artifact"]["parent_id"] == artifacts[0]["id"]
                    old = await request(owner, "GET", f"/artifacts/{artifacts[0]['id']}")
                    assert old["sha256"] == artifacts[0]["sha256"]
                    state["source"], state["cancel"] = None, True
                    cancelled_session, _, cancelled_id = await start("docx")
                    await wait_job(cancelled_id, {"executing"})
                    await request(owner, "DELETE", f"/sessions/{cancelled_session['id']}", 409)
                    cancelled = await request(owner, "POST", f"/artifacts/jobs/{cancelled_id}/cancel")
                    assert cancelled["status"] == "cancelled" and cancelled["artifact"] is None
                    await request(owner, "POST", f"/artifacts/jobs/{cancelled_id}/cancel")
                    await request(owner, "DELETE", f"/sessions/{cancelled_session['id']}", 204)
                    # A lost Runner acknowledgement must not advertise cancellation or
                    # permit deletion until a durable cleanup retry destroys the task.
                    pending_session, _, pending_id = await start("docx")
                    await wait_job(pending_id, {"executing"})
                    svc = app.state.artifacts
                    with patch.object(svc.provider, "cancel", side_effect=ControlError(503, "artifact_cancel_unavailable", "test unavailable")):
                        await request(owner, "POST", f"/artifacts/jobs/{pending_id}/cancel", 503)
                    await svc.state(pending_id, "generating")
                    pending = await request(owner, "GET", f"/artifacts/jobs/{pending_id}")
                    assert pending["status"] == "cancelling"
                    await request(owner, "DELETE", f"/sessions/{pending_session['id']}", 409)
                    await svc.cleanup()
                    assert (await request(owner, "GET", f"/artifacts/jobs/{pending_id}"))["status"] == "cancelled"
                    await request(owner, "DELETE", f"/sessions/{pending_session['id']}", 204)

                    # Stop during streaming: retain estimated partial usage, release the
                    # child reservation, and do not depend on the parent's terminal chunk.
                    state["cancel"], state["stream_cancel"] = False, True
                    _, stream_run, stream_id = await start("docx")
                    await asyncio.wait_for(streamed.wait(), 20)
                    await request(owner, "POST", f"/artifacts/jobs/{stream_id}/cancel")
                    async with app.state.chat_store.pool.connection() as conn:
                        usage = await (await conn.execute("SELECT estimated,total_tokens FROM usage_records WHERE model_call_id IN (SELECT id FROM governance_model_calls WHERE artifact_job_id=%s)", (stream_id,))).fetchall()
                        assert len(usage) == 1 and usage[0]["estimated"] and usage[0]["total_tokens"] > 0
                        reserved = await (await conn.execute("SELECT count(*) AS n FROM governance_model_calls WHERE run_id=%s AND status='reserved'", (stream_run["id"],))).fetchone()
                        assert reserved["n"] == 0

                    # Simulate process loss with an in-flight call after stopping the
                    # worker. Startup marks it interrupted, meters uncertainty and reaps
                    # cleanup before accepting another task; it never reruns the model.
                    await svc.close()
                    async with app.state.chat_store.pool.connection() as conn:
                        await conn.execute("UPDATE artifact_jobs SET status='executing',error_code=NULL,cleanup_pending=true WHERE id=%s", (stream_id,))
                        await conn.execute("UPDATE governance_model_calls SET status='reserved' WHERE artifact_job_id=%s", (stream_id,))
                        await conn.execute("DELETE FROM usage_records WHERE model_call_id IN (SELECT id FROM governance_model_calls WHERE artifact_job_id=%s)", (stream_id,))
                    restarted = ArtifactService(app.state.chat_store, get_settings(), svc.provider)
                    await restarted.open()
                    try:
                        await restarted.cleanup()
                        recovered = await request(owner, "GET", f"/artifacts/jobs/{stream_id}")
                        assert recovered["status"] == "interrupted" and recovered["error_code"] == "service_restarted"
                        async with app.state.chat_store.pool.connection() as conn:
                            row = await (await conn.execute("SELECT cleanup_pending FROM artifact_jobs WHERE id=%s", (stream_id,))).fetchone()
                            assert not row["cleanup_pending"]
                            rows = await (await conn.execute("SELECT estimated FROM usage_records WHERE model_call_id IN (SELECT id FROM governance_model_calls WHERE artifact_job_id=%s)", (stream_id,))).fetchall()
                            assert len(rows) == 1 and rows[0]["estimated"]
                    finally:
                        await restarted.close()
                    # Revoked grants cannot turn a historical card into a durable file credential.
                    role_payload["resources"] = [{"resource_type": "agent", "resource_id": agent["id"]}]
                    await request(admin, "PUT", f"/admin/identity/roles/{role['id']}", json=role_payload)
                    await request(owner, "GET", artifacts[0]["download_url"].removeprefix("/api/v1"), 404)
                    print("PASS: runtime sandbox isolation, idempotency, immutable revision, cancellation, durable cleanup retry, streamed cancellation usage, restart recovery, busy-session protection, owner isolation and permission recheck", flush=True)
                await request(owner, "POST", "/auth/logout", 204)
                await request(owner, "GET", artifacts[0]["download_url"].removeprefix("/api/v1"), 401)
                print("PASS: real task containers, authorized Office/PDF/PNG downloads, replay, independent model metering and logout", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true")
    parser.add_argument("--format", choices=("docx", "xlsx", "pptx"), help="Only with --live; retry one format")
    options = parser.parse_args()
    if options.format and not options.live:
        parser.error("--format requires --live; contract acceptance covers all formats")
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    base = make_url(get_settings().database_url.get_secret_value())
    live = options.live
    target = "eap_office_" + uuid4().hex
    admin_url = base.set(drivername="postgresql", database="postgres").render_as_string(hide_password=False)
    output = Path("/tmp/office-acceptance-live" if live else "/tmp/office-acceptance-contract")
    env = {"EAP_DATABASE_URL": base.set(database=target).render_as_string(hide_password=False), "EAP_ENVIRONMENT": "test", "EAP_CHAT_ENABLED": "true", "EAP_MCP_URL": "", "EAP_KNOWLEDGE_MCP_ENABLED": "false", "EAP_ADMIN_USERNAME": "office-admin", "EAP_ADMIN_PASSWORD_HASH": hash_password(PASSWORD), "EAP_ADMIN_COOKIE_SECURE": "false", "EAP_RESOURCE_KEY": Fernet.generate_key().decode(), "EAP_ARTIFACT_ENABLED": "true", "EAP_ARTIFACT_STORAGE_DIR": "/tmp/" + target, "EAP_KNOWLEDGE_STORAGE_DIR": "/tmp/" + target + "-knowledge"}
    if not live:
        env.update({"EAP_MODEL_BASE_URL": "https://api.openai.com/v1", "EAP_MODEL_PROVIDER": "openai-compatible", "EAP_MODEL_NAME": "contract", "EAP_MODEL_API_KEY": "offline-office-key"})
    previous = {key: os.environ.get(key) for key in env}
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target)))
        try:
            os.environ.update(env)
            get_settings.cache_clear()
            command.upgrade(Config("alembic.ini"), "head")
            asyncio.run(verify(live, output, (options.format,) if options.format else ("docx", "xlsx", "pptx")))
        finally:
            for key, value in previous.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
            get_settings.cache_clear()
            assert target.startswith("eap_office_") and len(target) == 43
            conn.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(target)))


if __name__ == "__main__":
    main()
