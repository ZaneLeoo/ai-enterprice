param(
    [string]$Username = 'local-user',
    [string]$DisplayName = '本地工作助手用户',
    [SecureString]$Password
)

$ErrorActionPreference = 'Stop'
if ($Username -notmatch '^[a-z0-9][a-z0-9._-]{0,79}$') { throw '用户名须为小写字母、数字、点、下划线或连字符，且不超过 80 个字符。' }
if ($null -eq $Password) { $Password = Read-Host '设置本地 Chat 用户密码（至少 12 个字符）' -AsSecureString }
if ($Password.Length -lt 12 -or $Password.Length -gt 512) { throw '密码长度必须为 12–512 个字符。' }

$buffer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Password)
$plain = $null
try {
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($buffer)
    $payload = @{ username = $Username; display_name = $DisplayName; password = $plain } |
        ConvertTo-Json -Compress
    $payload | docker compose exec -T api /app/.venv/bin/python -m eap_api.user_bootstrap
    if ($LASTEXITCODE -ne 0) { throw '用户初始化失败，请确认 API 容器已启动且数据库迁移已完成。' }
    Write-Host "本地 Chat 用户 $Username 已启用。已授权当前已发布/启用的 Agent、Skill、Tool 和本租户知识库；受限文档仍须单独授权。"
} finally {
    if ($buffer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($buffer) }
    $plain = $null
    $payload = $null
}
