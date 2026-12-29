# Keeps the WhatsApp bot alive. Run by a scheduled task every 5 minutes and at logon.
# Starts the bot when no bot.mjs process exists (crash, logoff, OOM, kill) and
# restarts it when the process exists but its heartbeat stopped moving (hang).
$ErrorActionPreference = 'SilentlyContinue'

$botDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$bot = Join-Path $botDir 'bot.mjs'
$log = Join-Path $botDir 'data\watchdog.log'
$lock = Join-Path $botDir 'data\bot.lock'
$heartbeat = Join-Path $botDir 'data\heartbeat.json'
$staleSeconds = 600

function Write-Log([string]$msg) {
  $line = "[$(Get-Date -Format o)] $msg"
  Add-Content -Path $log -Value $line
}

$running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like "*$bot*" }

if ($running) {
  $age = $null
  if (Test-Path $heartbeat) {
    try {
      $hb = Get-Content $heartbeat -Raw | ConvertFrom-Json
      $age = ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [int64]$hb.at) / 1000
    } catch {}
  }
  # No heartbeat file yet (fresh install) or a recent one: leave it alone.
  if ($null -eq $age -or $age -lt $staleSeconds) { exit 0 }

  Write-Log ("heartbeat stale {0:N0}s; restarting hung pid {1}" -f $age, $running.ProcessId)
  $running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Start-Sleep -Seconds 2
} else {
  Write-Log 'bot not running; starting it'
}

Remove-Item $lock -Force

Start-Process -FilePath 'node.exe' `
  -ArgumentList "`"$bot`"" `
  -WorkingDirectory $botDir `
  -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $botDir 'data\console.log') `
  -RedirectStandardError (Join-Path $botDir 'data\console.err.log')

Start-Sleep -Seconds 5
$now = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like "*$bot*" }
if ($now) { Write-Log "started pid $($now.ProcessId)" } else { Write-Log 'start failed, see console.err.log' }
