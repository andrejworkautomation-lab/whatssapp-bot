#requires -Version 7
<#
Scaffold a WhatsApp assistant bot from the skill assets.

Example:
  pwsh -File setup.ps1 -BotDir C:\Users\me\wa-bot -Phone 421950000000
  pwsh -File setup.ps1 -BotDir C:\Users\me\wa-bot            # QR mode, no phone number
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$BotDir,
  [string]$Phone = '',
  [string]$Model = 'opencode/minimax-m3.1-flash-free',
  [string]$Timezone = 'Europe/Bratislava',
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$assets = Join-Path $PSScriptRoot '..\assets' | Resolve-Path

if ((Test-Path $BotDir) -and -not $Force) {
  $existing = Get-ChildItem $BotDir -Force -ErrorAction SilentlyContinue
  if ($existing) { throw "BotDir already exists and is not empty: $BotDir (use -Force to overwrite files)" }
}

Write-Host "Creating $BotDir"
New-Item -ItemType Directory -Force $BotDir | Out-Null
New-Item -ItemType Directory -Force (Join-Path $BotDir 'agent') | Out-Null
New-Item -ItemType Directory -Force (Join-Path $BotDir 'data') | Out-Null

Copy-Item (Join-Path $assets 'bot.mjs') $BotDir -Force
Copy-Item (Join-Path $assets 'qr-server.cjs') $BotDir -Force
Copy-Item (Join-Path $assets 'mcp-gate.mjs') $BotDir -Force
Copy-Item (Join-Path $assets 'watchdog.ps1') $BotDir -Force
Copy-Item (Join-Path $assets 'package.json') $BotDir -Force
New-Item -ItemType Directory -Force (Join-Path $BotDir 'tools') | Out-Null
Copy-Item (Join-Path $assets 'tools\*.mjs') (Join-Path $BotDir 'tools') -Force
Copy-Item (Join-Path $assets 'AGENTS.md') (Join-Path $BotDir 'agent') -Force
Copy-Item (Join-Path $assets 'opencode.json') (Join-Path $BotDir 'agent') -Force

# --- config ---
$cfg = Get-Content (Join-Path $assets 'config.example.json') -Raw | ConvertFrom-Json
$cfg.model = $Model
$cfg.timezone = $Timezone
$cfg.agentDir = Join-Path $BotDir 'agent'
if ($Phone) {
  $digits = ($Phone -replace '[^0-9]', '')
  $cfg.pairingNumber = $digits
  $cfg.allowedNumbers = @($digits)
} else {
  $cfg.pairingNumber = ''
  $cfg.allowedNumbers = @()
}
$cfg | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $BotDir 'config.json') -Encoding utf8

# --- dependencies ---
Push-Location $BotDir
try {
  Write-Host 'Installing dependencies (this takes a moment)'
  npm install --no-audit --no-fund | Out-Host
  node --check bot.mjs
} finally {
  Pop-Location
}

Write-Host ''
Write-Host 'Scaffold ready.' -ForegroundColor Green
Write-Host "  Bot:    $BotDir"
Write-Host "  Config: $(Join-Path $BotDir 'config.json')"
Write-Host ''
Write-Host 'Next:'
Write-Host "  1. node `"$BotDir\qr-server.cjs`"          # serves the live QR on http://127.0.0.1:8788/qr.html"
Write-Host "  2. node `"$BotDir\bot.mjs`"               # wait for CONNECTED in data\bot.log"
Write-Host '  3. Scan the QR: WhatsApp > Linked devices > Link a device'
Write-Host '  4. Message yourself "hi" and watch data\bot.log for user: / agent start / replied:'
Write-Host ''
Write-Host 'Before trusting it: edit agent\AGENTS.md once you know which accounts and folders it may touch.'
