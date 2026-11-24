$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$envPath = Join-Path $repoRoot '.env'
if (Test-Path -LiteralPath $envPath) {
    Write-Host 'Local environment is already initialized.'
    return
}
$password = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(24)).ToLowerInvariant()
$template = Get-Content -LiteralPath (Join-Path $repoRoot '.env.example') -Raw
$content = $template.Replace('POSTGRES_PASSWORD=', "POSTGRES_PASSWORD=$password")
[System.IO.File]::WriteAllText($envPath, $content, [System.Text.UTF8Encoding]::new($false))
Write-Host 'Created local .env with a generated database password. The value is not displayed.'
