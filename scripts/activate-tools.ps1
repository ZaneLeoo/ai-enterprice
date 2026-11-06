# Dot-source this script to add existing project-local tools to the current shell.
$repoRoot = Split-Path -Parent $PSScriptRoot
$nodeVersion = (Get-Content -LiteralPath (Join-Path $repoRoot '.node-version') -Raw).Trim()
$candidates = @(
    (Join-Path $repoRoot ".tools/node-v$nodeVersion-win-x64"),
    (Join-Path $repoRoot '.tools/pnpm/node_modules/.bin'),
    (Join-Path $repoRoot '.tools/bootstrap/Scripts')
)
$available = @($candidates | Where-Object { Test-Path -LiteralPath $_ })
if ($available.Count) { $env:PATH = ($available -join [System.IO.Path]::PathSeparator) + [System.IO.Path]::PathSeparator + $env:PATH }
