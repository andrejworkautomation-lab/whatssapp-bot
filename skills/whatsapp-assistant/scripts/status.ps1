#requires -Version 7
<#
One-screen health check: process, connection, recent activity, last error.

Example: pwsh -File status.ps1 -BotDir C:\Users\me\wa-bot -Lines 20
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$BotDir,
  [int]$Lines = 15
)

$ErrorActionPreference = 'Stop'
$BotDir = (Resolve-Path $BotDir).Path
$bot = Join-Path $BotDir 'bot.mjs'
$log = Join-Path $BotDir 'data\bot.log'
$auth = Join-Path $BotDir 'data\auth\creds.json'

$proc = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like "*$bot*" }

Write-Host '=== process ==='
if ($proc) { Write-Host ("running  PID {0}  since {1}" -f $proc.ProcessId, $proc.CreationDate) -ForegroundColor Green }
else { Write-Host 'NOT running' -ForegroundColor Red }

Write-Host "`n=== session ==="
if (Test-Path $auth) {
  $c = Get-Content $auth -Raw | ConvertFrom-Json
  # A working session can have registered=false while me.id is set: check both,
  # same rule as hasLinkedSession() in bot.mjs.
  $linked = [bool]($c.registered -or $c.me.id)
  $state = if ($linked) { 'linked' } else { 'not registered (needs linking)' }
  Write-Host "creds.json present  status=$state  me=$($c.me.id)"
} else {
  Write-Host 'no creds.json - never linked, or auth wiped'
}
$backup = Join-Path $BotDir 'data\auth-backup\creds.json'
if (Test-Path $backup) {
  $b = Get-Content $backup -Raw | ConvertFrom-Json
  $bl = [bool]($b.registered -or $b.me.id)
  Write-Host "auth-backup present  status=$(if ($bl) { 'restorable' } else { 'unregistered' })  me=$($b.me.id)"
} else {
  Write-Host 'no auth-backup - a wipe will need a fresh scan'
}
if (Test-Path (Join-Path $BotDir 'data\auth-revoked.json')) {
  Write-Host 'auth-revoked.json present - WhatsApp revoked the device, re-link required' -ForegroundColor Yellow
}

Write-Host "`n=== autonomy ==="
$hb = Join-Path $BotDir 'data\heartbeat.json'
if (Test-Path $hb) {
  try {
    $h = Get-Content $hb -Raw | ConvertFrom-Json
    $age = [math]::Round((([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [int64]$h.at) / 1000))
    $color = if ($age -gt 600) { 'Red' } elseif ($age -gt 120) { 'Yellow' } else { 'Green' }
    Write-Host "heartbeat ${age}s ago  connected=$($h.connected)" -ForegroundColor $color
  } catch { Write-Host 'heartbeat unreadable' -ForegroundColor Yellow }
} else {
  Write-Host 'no heartbeat file - old bot.mjs or never started'
}
$tasks = Join-Path $BotDir 'data\tasks.json'
if (Test-Path $tasks) {
  try { Write-Host "scheduled tasks: $((Get-Content $tasks -Raw | ConvertFrom-Json).Count)" } catch { Write-Host 'tasks.json unreadable' }
} else {
  Write-Host 'scheduled tasks: none'
}

Write-Host "`n=== cli children ==="
Get-CimInstance Win32_Process |
  Where-Object { $_.CommandLine -like '*opencode-cli.exe run*' } |
  ForEach-Object { Write-Host "run PID $($_.ProcessId) started $($_.CreationDate)" }

Write-Host "`n=== last connection ==="
if (Test-Path $log) {
  Select-String -Path $log -Pattern 'CONNECTED as|scheduler active|startup ping' |
    Select-Object -Last 3 | ForEach-Object { Write-Host $_.Line }
  Write-Host "`n=== activity (last $Lines lines) ==="
  Get-Content $log -Tail $Lines
  $err = Select-String -Path $log -Pattern 'Agent error|fatal:|send failed' | Select-Object -Last 3
  if ($err) {
    Write-Host "`n=== recent errors ===" -ForegroundColor Yellow
    $err | ForEach-Object { Write-Host $_.Line }
  }
} else {
  Write-Host 'no bot.log yet'
}
