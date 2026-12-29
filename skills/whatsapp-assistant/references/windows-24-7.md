# Keeping it reachable on a Windows laptop

## The physical truth

- **Sleep** = RAM frozen. Nothing runs, no replies, whatever the settings say.
- **Lid closed** can still run, but only if "closing the lid" is set to *do nothing* and sleep is disabled while plugged in.
- **Shutdown / hibernate / power loss** = offline until booted.
- A closed laptop in a bag throttles and overheats; keep it on a hard surface, plugged in.

So "runs while the laptop is closed" is achievable. "Runs while it is asleep or off" is not.

## Disable sleep on AC

```powershell
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
powercfg /change monitor-timeout-ac 15   # screen may sleep, machine must not
```

Verify:

```powershell
powercfg /q SCHEME_CURRENT SUB_SLEEP STANDBYIDLE   # AC index must be 0x00000000
```

## Lid close → do nothing

```powershell
powercfg /setacvalueindex SCHEME_CURRENT 4f971e89-eebd-4455-a8de-9e59040e7347 5ca83367-6e45-459f-a27b-476b1d01c936 0
powercfg /setdcvalueindex SCHEME_CURRENT 4f971e89-eebd-4455-a8de-9e59040e7347 5ca83367-6e45-459f-a27b-476b1d01c936 0
powercfg /setactive SCHEME_CURRENT
```

`SUB_BUTTONS` = `4f971e89-...`, `LIDACTION` = `5ca83367-...`. On some builds the setting is hidden from `powercfg /q`, so the command succeeds without visible output — verify behaviourally:

1. Close the lid.
2. Message the bot from the phone.
3. If it answers, the setting applied.

If it sleeps anyway, the OEM power plan hides it: set it in Control Panel → Power Options → *Choose what closing the lid does*, or use an elevated shell.

## Auto-start at login

```powershell
$action  = New-ScheduledTaskAction -Execute 'node.exe' -Argument '"C:\Users\<you>\wa-bot\bot.mjs"' -WorkingDirectory 'C:\Users\<you>\wa-bot'
$trigger = New-ScheduledTaskTrigger -AtLogOn
Register-ScheduledTask -TaskName 'wa-bot' -Action $action -Trigger $trigger -RunLevel Limited -Force
```

Use *at logon*, not *at startup*: the session needs the desktop for GUI automation, and credentials live in the user profile.

## Liveness

- `startupPing` announces every reconnect (throttled 10 min) — silence means the process is not running.
- `data/bot.log` is the source of truth: `CONNECTED as`, `agent start`, `replied:`.
- A shared `bot.lock` prevents two instances fighting over one WhatsApp session.
- Add a watchdog task if the process must survive crashes: a 5-minute scheduled task that starts it when no `bot.mjs` process exists.

## Portability to a server

`bot.mjs` only depends on: node 20+, the OpenCode CLI, a writable data directory, and network. On Linux:

- set `opencodeCli` to the Linux binary path,
- keep `agentDir` inside the VM,
- replace the scheduled task with systemd,
- re-link WhatsApp there (never copy `data/auth`).

What you lose on a server: local files, desktop apps, screen control, and anything on the laptop while it is off. Split the design if that matters: cloud bot for mail/calendar/YouTube, laptop agent for local work.
