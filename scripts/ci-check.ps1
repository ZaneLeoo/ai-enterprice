param([switch]$IncludeE2E, [switch]$IncludeDocker)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
. (Join-Path $PSScriptRoot 'activate-tools.ps1')
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    pnpm check
    pnpm build
    if ($IncludeE2E) { pnpm test:e2e }
    if ($IncludeDocker) { & (Join-Path $PSScriptRoot 'verify-compose.ps1') }
} finally {
    Pop-Location
}
