$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$envPath = Join-Path $repoRoot '.env'
if (Test-Path -LiteralPath $envPath) {
    $existing = [System.IO.File]::ReadAllText($envPath)
    if ($existing -match '(?m)^EAP_KNOWLEDGE_RAG_TOKEN=[^\r\n]+\r?$') {
        Write-Host 'Local environment is already initialized.'
        return
    }
    $knowledgeToken = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
    if ($existing -match '(?m)^EAP_KNOWLEDGE_RAG_TOKEN=\r?$') {
        $existing = $existing.Replace('EAP_KNOWLEDGE_RAG_TOKEN=', "EAP_KNOWLEDGE_RAG_TOKEN=$knowledgeToken")
    } else {
        $existing += "`nEAP_KNOWLEDGE_RAG_TOKEN=$knowledgeToken`n"
    }
    [System.IO.File]::WriteAllText($envPath, $existing, [System.Text.UTF8Encoding]::new($false))
    Write-Host 'Initialized the private knowledge-service token. The value is not displayed.'
    return
}
$password = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(24)).ToLowerInvariant()
$template = Get-Content -LiteralPath (Join-Path $repoRoot '.env.example') -Raw
$content = $template.Replace('POSTGRES_PASSWORD=', "POSTGRES_PASSWORD=$password")
$knowledgeToken = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
$content = $content.Replace('EAP_KNOWLEDGE_RAG_TOKEN=', "EAP_KNOWLEDGE_RAG_TOKEN=$knowledgeToken")
[System.IO.File]::WriteAllText($envPath, $content, [System.Text.UTF8Encoding]::new($false))
Write-Host 'Created local .env with a generated database password. The value is not displayed.'
