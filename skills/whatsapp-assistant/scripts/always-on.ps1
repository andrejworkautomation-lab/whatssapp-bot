#requires -Version 7
<#
Make the machine keep the bot alive with the lid closed, and start it at logon.

Example:
  pwsh -File always-on.ps1 -BotDir C:\Users\me\wa-bot
  pwsh -File always-on.ps1 -BotDir C:\Users\me\wa-bot -SkipTask -Undo

What this does NOT do: run while asleep, hibernated or powered off. Nothing can.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$BotDir,
  [string]$TaskName = 'wa-bot',
  [switch]$SkipTask,
  [switch]$Undo
)

$ErrorActionPreference = 'Continue'
$BotDir = (Resolve-Path $BotDir).Path
$bot = Join-Path $BotDir 'bot.mjs'

# --- power plan ---
$lidSub = '4f971e89-eebd-4455-a8de-9e59040e7347'
$lidSet = '5ca83367-6e45-459f-a27b-476b1d01c936'

if ($Undo) {
  Write-Host 'Restoring sane defaults (sleep 20 min on AC, lid = sleep)'
  powercfg /change standby-timeout-ac 20
  powercfg /setacvalueindex SCHEME_CURRENT $lidSub $lidSet 1
  powercfg /setdcvalueindex SCHEME_CURRENT $lidSub $lidSet 1
  powercfg /setactive SCHEME_CURRENT
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host 'Reverted.'
  exit 0
}

Write-Host 'Disabling sleep on AC (monitor may still sleep)'
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
powercfg /change monitor-timeout-ac 15

Write-Host 'Setting lid close to "do nothing"'
powercfg /setacvalueindex SCHEME_CURRENT $lidSub $lidSet 0
powercfg /setdcvalueindex SCHEME_CURRENT $lidSub $lidSet 0
powercfg /setactive SCHEME_CURRENT

$sleep = (powercfg /q SCHEME_CURRENT SUB_SLEEP STANDBYIDLE | Select-String 'Current AC')
Write-Host "  $($sleep.Line.Trim())"
Write-Host '  Lid action is hidden on some builds - verify by closing the lid and messaging the bot.'

if (-not $SkipTask) {
  Write-Host "Registering scheduled task '$TaskName' at logon"
  $action = New-ScheduledTaskAction -Execute 'node.exe' -Argument "`"$bot`"" -WorkingDirectory $BotDir
  $trigger = New-ScheduledTaskTrigger -AtLogOn
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -RunLevel Limited -Force | Out-Null
  Write-Host "  Task registered. Test with: Start-ScheduledTask -TaskName $TaskName"
}

Write-Host ''
Write-Host 'Done. Reality check:' -ForegroundColor Green
Write-Host '  plugged in + lid closed  -> runs'
Write-Host '  asleep / hibernated      -> frozen, offline'
Write-Host '  shut down / power cut    -> offline until logon'
