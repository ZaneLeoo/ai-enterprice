param([ValidateSet('dev', 'test', 'prod')][string]$Environment = 'dev')

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repoRoot
try {
    # Capture resolved configuration; never print it because it contains credentials.
    $config = docker compose config --format json | ConvertFrom-Json
    if ($config.name -ne "eap-$Environment") { throw 'Unexpected Compose project name.' }
    $expected = @('admin', 'api', 'chat', 'mcp-knowledge', 'mcp-mock', 'postgres', 'rag', 'redis', 'worker')
    $actual = @($config.services.PSObject.Properties.Name | Sort-Object)
    if (Compare-Object $expected $actual) { throw 'Unexpected Compose service set.' }
    if ($config.services.api.environment.EAP_MODEL_ALLOWED_HOSTS -ne
        $config.services.'mcp-knowledge'.environment.EAP_MODEL_ALLOWED_HOSTS -or
        $config.services.api.environment.EAP_MODEL_ALLOWED_HOSTS -ne
        $config.services.rag.environment.EAP_MODEL_ALLOWED_HOSTS) {
        throw 'API, knowledge MCP and RAG must share the model host allowlist.'
    }
    if (-not $config.services.rag.environment.EAP_RAG_TOKEN -or
        $config.services.rag.environment.EAP_RAG_TOKEN -ne
        $config.services.api.environment.EAP_KNOWLEDGE_RAG_TOKEN) {
        throw 'RAG and API must share the dedicated service token.'
    }
    foreach ($service in $config.services.PSObject.Properties) {
        if ($service.Value.container_name) { throw 'Fixed container_name is forbidden.' }
        foreach ($port in $service.Value.ports) {
            if ($port.host_ip -ne '127.0.0.1') { throw 'Published ports must use loopback.' }
        }
    }
    if ($config.services.postgres.ports -or $config.services.redis.ports) {
        throw 'Database ports must not be published.'
    }
    $containers = @(docker compose --profile artifacts ps --format json | ForEach-Object { $_ | ConvertFrom-Json })
    $expectedCount = if ($config.services.api.environment.EAP_ARTIFACT_ENABLED -eq 'true') { 10 } else { 9 }
    if ($containers.Count -ne $expectedCount) { throw "Expected $expectedCount running containers." }
    foreach ($container in $containers) {
        if ($container.State -ne 'running' -or $container.Health -ne 'healthy') {
            throw "Container is not healthy: $($container.Service)"
        }
    }
    docker network inspect "$($config.name)_default" --format '{{.Name}}'
    docker volume inspect "$($config.name)_postgres-data" "$($config.name)_redis-data" "$($config.name)_knowledge-data" "$($config.name)_rag-data" "$($config.name)_rag-models" --format '{{.Name}}'
    foreach ($service in @('admin', 'chat', 'api')) {
        $port = $config.services.$service.ports[0].published
        $path = if ($service -eq 'api') { '/api/v1/ready' } else { '/' }
        $response = Invoke-WebRequest "http://127.0.0.1:$port$path" -UseBasicParsing
        if ($response.StatusCode -ne 200) { throw "HTTP check failed: $service" }
        Write-Host "$service HTTP 200"
    }
    $databaseCheck = @'
from sqlalchemy import create_engine, text
from eap_api.config import get_settings

engine = create_engine(get_settings().database_url.get_secret_value())
connection = engine.connect()
assert connection.execute(text("SELECT 1")).scalar() == 1
connection.close()
engine.dispose()
print("API to PostgreSQL connection OK")
'@
    $databaseCheck | docker compose exec -T api /app/.venv/bin/python -
    if ($LASTEXITCODE -ne 0) { throw 'API to PostgreSQL connection check failed.' }
    docker compose exec -T redis redis-cli ping
    Write-Host 'Compose names, loopback bindings, volumes, health and database connection verified.'
} finally {
    Pop-Location
}
