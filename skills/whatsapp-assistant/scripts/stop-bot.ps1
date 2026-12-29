#requires -Version 7
<#
Stop every bot process for this directory and clear the lock.
Also reaps runaway opencode-cli "run" children left by a hang.

Example: pwsh -File stop-bot.ps1 -BotDir C:\Users\me\wa-bot
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$BotDir,
  [switch]$KeepCli
)

$ErrorActionPreference = 'Stop'
$BotDir = (Resolve-Path $BotDir).Path
$bot = Join-Path $BotDir 'bot.mjs'

$bots = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like "*$bot*" }
foreach ($p in $bots) {
  Write-Host "Stopping bot PID $($p.ProcessId)"
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}

if (-not $KeepCli) {
  # Only finished "run" invocations; never the shared "serve --service" process.
  Get-CimInstance Win32_Process |
    Where-Object { $_.CommandLine -like '*opencode-cli.exe run*' } |
    ForEach-Object {
      Write-Host "Stopping stuck CLI PID $($_.ProcessId)"
      Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
}

Start-Sleep -Seconds 1
$lock = Join-Path $BotDir 'data\bot.lock'
if (Test-Path $lock) { Remove-Item $lock -Force }
Write-Host 'Stopped.'
