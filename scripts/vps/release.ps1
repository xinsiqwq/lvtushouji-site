#Requires -Version 7.3
param(
  [Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9.@_-]+$')][string]$Mirror,
  [Parameter(Mandatory)][string]$Message
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$previous = $env:CLOUDFLARE_CONFIG_PATH
Push-Location "$PSScriptRoot/../.."
try {
  npm run typecheck
  npm run test:unit '--' --maxWorkers=4
  $env:CLOUDFLARE_CONFIG_PATH = 'wrangler.production.jsonc'
  npm run build
  node --check (Get-Item dist/client/sandstorm/bundle-app.*.js).FullName
  $target = Get-Content dist/lvtushouji_site/wrangler.json -Raw | ConvertFrom-Json
  if ($target.name -ne 'lvtushouji-site' -or $target.d1_databases[0].database_name -ne 'lvtushouji-db') {
    throw 'Unexpected production target'
  }
  node node_modules/wrangler/bin/wrangler.js deploy --dry-run --keep-vars
  node node_modules/wrangler/bin/wrangler.js deploy --keep-vars --message $Message
  # Wait for the previous public shell to expire.
  Start-Sleep -Seconds 21
  uv run --no-project python scripts/vps/warm-release.py $Mirror
} finally {
  $env:CLOUDFLARE_CONFIG_PATH = $previous
  Pop-Location
}
