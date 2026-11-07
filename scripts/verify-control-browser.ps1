param([string]$Spec = '', [switch]$SiliconFlowChat)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
. (Join-Path $PSScriptRoot 'activate-tools.ps1')
$repoRoot = Split-Path -Parent $PSScriptRoot
$testName = 'eap-control-browser-' + [guid]::NewGuid().ToString('N')
$testDir = Join-Path $repoRoot ('.local/' + $testName)
New-Item -ItemType Directory -Path $testDir -Force | Out-Null
Push-Location $repoRoot
try {
    $testContainerArgs = @()
    if ($SiliconFlowChat) { $testContainerArgs += @('-e', 'EAP_CONTROL_CHAT_PROVIDER=siliconflow') }
    docker compose run --rm -d --no-deps --name $testName -p '127.0.0.1:18000:8000' `
        @testContainerArgs -v "${PSScriptRoot}:/checks:ro" -v "${testDir}:/eap-e2e" api `
        /app/.venv/bin/python /checks/control-browser-server.py | Out-Null
    $ready = $false
    for ($attempt = 0; $attempt -lt 45; $attempt++) {
        try {
            $session = Invoke-RestMethod 'http://127.0.0.1:18000/api/v1/admin/session' -TimeoutSec 2
            if ($session.configured) { $ready = $true; break }
        } catch { }
        Start-Sleep -Seconds 1
    }
    if (-not $ready) { throw 'Disposable browser-test API did not become ready.' }
    $env:EAP_API_PROXY = 'http://127.0.0.1:18000'
    $env:EAP_CONTROL_CREDENTIALS = Join-Path $testDir 'credentials.json'
    $testArgs = @('exec', 'playwright', 'test', '--config', 'playwright.control.config.ts')
    if ($Spec) { $testArgs += $Spec }
    & pnpm @testArgs
} finally {
    docker stop --time 15 $testName | Out-Null
    Remove-Item Env:EAP_API_PROXY -ErrorAction SilentlyContinue
    Remove-Item Env:EAP_CONTROL_CREDENTIALS -ErrorAction SilentlyContinue
    $credentialPath = Join-Path $testDir 'credentials.json'
    if (Test-Path -LiteralPath $credentialPath) { Remove-Item -LiteralPath $credentialPath }
    Pop-Location
}
