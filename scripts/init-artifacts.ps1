param([switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$artifactRepo = Split-Path -Parent $PSScriptRoot
$artifactEnv = Join-Path $artifactRepo '.env'
if (-not (Test-Path -LiteralPath $artifactEnv)) { & (Join-Path $PSScriptRoot 'init-env.ps1') }
$artifactContent = [System.IO.File]::ReadAllText($artifactEnv)
if ($artifactContent -notmatch '(?m)^EAP_ARTIFACT_RUNNER_TOKEN=.{32,}\r?$') {
    $artifactToken = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
    if ($artifactContent -match '(?m)^EAP_ARTIFACT_RUNNER_TOKEN=.*$') {
        $artifactContent = [regex]::Replace($artifactContent, '(?m)^EAP_ARTIFACT_RUNNER_TOKEN=.*$', "EAP_ARTIFACT_RUNNER_TOKEN=$artifactToken")
    } else { $artifactContent += "`nEAP_ARTIFACT_RUNNER_TOKEN=$artifactToken`n" }
}
if ($artifactContent -match '(?m)^EAP_ARTIFACT_ENABLED=.*$') {
    $artifactContent = [regex]::Replace($artifactContent, '(?m)^EAP_ARTIFACT_ENABLED=.*$', 'EAP_ARTIFACT_ENABLED=true')
} else { $artifactContent += "`nEAP_ARTIFACT_ENABLED=true`n" }
[System.IO.File]::WriteAllText($artifactEnv, $artifactContent, [System.Text.UTF8Encoding]::new($false))
Push-Location $artifactRepo
try {
    if (-not $SkipBuild) { docker compose --profile sandbox-image --profile sandbox build sandbox sandbox-runner api }
    docker compose --profile sandbox up -d --force-recreate --remove-orphans sandbox-runner api worker
    Write-Host 'Unified sandbox image and private sandbox-runner configured. No credentials were displayed.'
} finally { Pop-Location }
