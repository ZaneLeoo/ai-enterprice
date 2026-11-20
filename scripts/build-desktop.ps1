param(
  [string]$ChatUrl = "http://127.0.0.1:8081"
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repoRoot
try {
  . ./scripts/activate-tools.ps1
  $env:EAP_CHAT_URL = $ChatUrl
  Write-Host "Building 企好AI Windows x64 installer targeting $ChatUrl ..."
  pnpm --filter @eap/desktop package:win
  $exe = Get-ChildItem "apps/desktop/dist" -Filter "QiHaoAI-Desktop-*.exe" |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
  if (-not $exe) {
    throw "Installer artifact was not found under apps/desktop/dist."
  }
  Write-Host "Built installer: $($exe.FullName) ($([Math]::Round($exe.Length / 1MB, 1)) MB)"
} finally {
  Pop-Location
}
