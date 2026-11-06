param([SecureString]$Password)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$envPath = Join-Path $repoRoot '.env'
if (-not (Test-Path -LiteralPath $envPath)) {
    & (Join-Path $PSScriptRoot 'init-env.ps1')
}
if ($null -eq $Password) { $Password = Read-Host '设置本地管理员密码（至少 12 个字符）' -AsSecureString }
if ($Password.Length -lt 12 -or $Password.Length -gt 512) { throw '密码长度必须为 12–512 个字符。' }
$salt = [Security.Cryptography.RandomNumberGenerator]::GetBytes(16)
$buffer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Password)
try {
    $digest = [Security.Cryptography.Rfc2898DeriveBytes]::Pbkdf2(
        [Runtime.InteropServices.Marshal]::PtrToStringBSTR($buffer),
        $salt, 600000, [Security.Cryptography.HashAlgorithmName]::SHA256, 32
    )
} finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($buffer) }
$hash = 'pbkdf2-sha256$' + [Convert]::ToHexString($salt) + '$' + [Convert]::ToHexString($digest)
$line = "EAP_ADMIN_PASSWORD_HASH='$hash'"
$content = [IO.File]::ReadAllText($envPath)
if ($content -match '(?m)^EAP_ADMIN_PASSWORD_HASH=') {
    $content = [regex]::Replace($content, '(?m)^EAP_ADMIN_PASSWORD_HASH=.*$', [Text.RegularExpressions.MatchEvaluator]{ param($match) $line })
} else { $content = $content.TrimEnd() + [Environment]::NewLine + $line + [Environment]::NewLine }
if ($content -notmatch "(?m)^EAP_RESOURCE_KEY=[''\x22]?[A-Za-z0-9_-]{43}=[''\x22]?\s*$") {
    if ($content -match "(?m)^EAP_RESOURCE_KEY=(?!\s*$).+") {
        throw '已存在格式未知的加密密钥，请先检查 .env；脚本不会覆盖。'
    }
    $resourceKey = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).Replace('+', '-').Replace('/', '_')
    $content = [regex]::Replace($content, '(?m)^EAP_RESOURCE_KEY=\s*$(\r?\n)?', '')
    $content = $content.TrimEnd() + [Environment]::NewLine + "EAP_RESOURCE_KEY=$resourceKey" + [Environment]::NewLine
}
[IO.File]::WriteAllText($envPath, $content, [Text.UTF8Encoding]::new($false))
Write-Host '管理员密码哈希与资源加密密钥已就绪。执行 docker compose up -d api 使配置生效。'
