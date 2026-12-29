#requires -Version 7
<#
Start the bot as a background process, clearing a stale lock if nothing is running.

Example: pwsh -File start-bot.ps1 -BotDir C:\Users\me\wa-bot
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$BotDir
)

$ErrorActionPreference = 'Stop'
$BotDir = (Resolve-Path $BotDir).Path
$bot = Join-Path $BotDir 'bot.mjs'
$lock = Join-Path $BotDir 'data\bot.lock'
if (-not (Test-Path $bot)) { throw "bot.mjs not found in $BotDir" }

$running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like "*$bot*" }

if ($running) {
  Write-Host "Already running: PID $($running.ProcessId)"
  exit 0
}

if (Test-Path $lock) {
  Write-Host 'Removing stale lock'
  Remove-Item $lock -Force
}

$log = Join-Path $BotDir 'data\console.log'
New-Item -ItemType Directory -Force (Join-Path $BotDir 'data') | Out-Null

Start-Process -FilePath 'node.exe' -ArgumentList @("`"$bot`"") -WorkingDirectory $BotDir `
  -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError "$log.err"

Start-Sleep -Seconds 3
$pid2 = (Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like "*$bot*" } | Select-Object -First 1).ProcessId

if ($pid2) {
  Write-Host "Started PID $pid2" -ForegroundColor Green
  Write-Host "Log: $(Join-Path $BotDir 'data\bot.log')"
} else {
  Write-Warning "Did not stay up. Check $log and $log.err"
}
