param(
  [string]$Origin = 'https://lvtushouji.xyz'
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$credentialPath = Join-Path $projectRoot '.local-console/cloudflare-secrets.xml'

if (-not (Test-Path -LiteralPath $credentialPath)) {
  throw 'Encrypted secret backup .local-console/cloudflare-secrets.xml not found. Run scripts/provision-cloudflare-secrets.ps1 first.'
}

$protectedValues = Import-Clixml -LiteralPath $credentialPath
$plaintextJson = ([System.Net.NetworkCredential]::new('', $protectedValues)).Password
$parsed = $plaintextJson | ConvertFrom-Json
$plaintextJson = $null

$token = $parsed.SETUP_TOKEN
if (-not $token -or $token.Length -lt 32) {
  throw 'SETUP_TOKEN is missing or invalid in .local-console/cloudflare-secrets.xml.'
}

$expires = [DateTimeOffset]::UtcNow.AddMinutes(2).ToUnixTimeMilliseconds()
$mac = [System.Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($token))
try {
  $signature = [Convert]::ToHexString($mac.ComputeHash([Text.Encoding]::UTF8.GetBytes("setup-code:$expires"))).ToLowerInvariant()
} finally {
  $mac.Dispose()
  $parsed = $null
  $token = $null
}
Start-Process -FilePath "$($Origin.TrimEnd('/'))/__setup" | Out-Null
Write-Output "Paste this temporary code into the setup form within two minutes: $expires.$signature"
Write-Output 'After setting the admin password, run: npx wrangler secret delete SETUP_TOKEN -c wrangler.production.jsonc'
