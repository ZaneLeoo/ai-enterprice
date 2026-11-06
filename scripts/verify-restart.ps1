# Requires a running development Compose stack. Restarts only the local API.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repoRoot
try {
    $metadata = @'
import asyncio,json
from uuid import uuid4
from eap_api.config import get_settings
from eap_api.store import ChatStore,Identity
from eap_api.run_store import RunStore
async def main():
    store=ChatStore(get_settings().database_url.get_secret_value());await store.open()
    runs=RunStore(store);identity=Identity()
    session=await store.create_session(identity,'服务重启验收')
    complete,_=await runs.create(session['id'],identity,'已完成的测试输入',str(uuid4()),None,{})
    await runs.start(complete['id']);await runs.emit(complete['id'],'message.delta',{'text':'已完成结果保留'})
    await runs.finish(complete['id'],'succeeded')
    pending,_=await runs.create(session['id'],identity,'未完成的测试输入',str(uuid4()),None,{})
    await runs.start(pending['id']);await runs.emit(pending['id'],'message.delta',{'text':'已产生的部分内容'})
    await runs.emit(pending['id'],'tool.completed',{'tool_call_id':'restart-check','name':'calculator','summary':'300'})
    print(json.dumps({'session_id':session['id'],'complete_id':complete['id'],'pending_id':pending['id']}))
    await store.close()
asyncio.run(main())
'@ | docker compose exec -T api /app/.venv/bin/python - | ConvertFrom-Json
    docker compose restart api
    docker compose up -d --wait --wait-timeout 120 api
    $baseUrl = 'http://127.0.0.1:8000/api/v1'
    $complete = Invoke-RestMethod "$baseUrl/runs/$($metadata.complete_id)"
    $interrupted = Invoke-RestMethod "$baseUrl/runs/$($metadata.pending_id)"
    if ($complete.status -ne 'succeeded' -or $complete.output -ne '已完成结果保留') { throw 'Completed result was not preserved.' }
    if ($interrupted.status -ne 'interrupted' -or $interrupted.output -ne '已产生的部分内容') { throw 'Interrupted run was not recovered truthfully.' }
    $events = Invoke-WebRequest "$baseUrl/runs/$($metadata.pending_id)/events"
    if (-not $events.Content.Contains('tool.completed') -or -not $events.Content.Contains('service_restarted')) { throw 'Durable tool results or restart event missing.' }
    $messages = (Invoke-RestMethod "$baseUrl/sessions/$($metadata.session_id)").messages
    if ($messages.Count -ne 4) { throw 'Canonical message count mismatch.' }
    # Check a previously completed real model session too, when the live check ran.
    if (Test-Path -LiteralPath '.local/live-session.json') {
        $live = Get-Content -Raw '.local/live-session.json' | ConvertFrom-Json
        $restored = Invoke-RestMethod "$baseUrl/sessions/$($live.session_id)"
        if ($restored.messages.Count -ne $live.message_count) { throw 'Live model messages changed after restart.' }
        $followup = Invoke-RestMethod "$baseUrl/runs/$($live.followup_id)"
        if ($followup.status -ne 'succeeded' -or -not $followup.output.Contains('180')) { throw 'Live model result not preserved.' }
    }
    Write-Host 'PASS: restart retained completed/live messages and tool events; unfinished run marked interrupted with partial output.'
} finally { Pop-Location }
