[CmdletBinding()]
param(
  [switch]$SkipInstall
)

$ErrorActionPreference = "Stop"
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location -LiteralPath $projectRoot

foreach ($command in @("node", "npm", "npx", "git")) {
  if (-not (Get-Command $command -ErrorAction SilentlyContinue)) {
    throw "Required command is unavailable: $command"
  }
}

if (-not $SkipInstall) {
  & npm ci --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
  & npx --no-install playwright install chromium
  if ($LASTEXITCODE -ne 0) { throw "Playwright Chromium install failed" }
}

& node scripts/ci/run-gate.mjs
if ($LASTEXITCODE -ne 0) { throw "ForgeProof gate failed" }
