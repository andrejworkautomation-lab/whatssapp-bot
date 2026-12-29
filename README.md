# WhatsApp assistant skill

A portable OpenCode skill that builds and repairs a personal WhatsApp AI assistant on Windows: a Baileys daemon in the phone chat, the OpenCode CLI agent as the brain.

```
skills/
└── whatsapp-assistant/
    ├── SKILL.md              # the skill itself (workflow + non-negotiables)
    ├── assets/               # working files it copies from
    │   ├── bot.mjs
    │   ├── mcp-gate.mjs      # safety gate proxy in front of Google Workspace MCP
    │   ├── qr-server.cjs
    │   ├── watchdog.ps1      # scheduled task that restarts the bot
    │   ├── package.json
    │   ├── config.example.json
    │   ├── opencode.json
    │   ├── AGENTS.md
    │   └── tools/
    │       ├── yt.mjs        # YouTube search (Data API v3 / yt-dlp) + transcript
    │       ├── yt-auth.mjs   # one-time OAuth consent for the YouTube account
    │       ├── yt-account.mjs # channel/videos/playlists + gated upload/playlist-add
    │       ├── transcribe.mjs # local Whisper voice-note transcription
    │       └── schedule.mjs  # reminders + background jobs (data/tasks.json)
    ├── references/
    │   ├── pitfalls.md       # symptom → cause → fix for every bug hit
    │   ├── agent-rules.md    # confirmation gate, briefing prompts
    │   ├── windows-24-7.md   # lid close, sleep, auto-start, real limits
    │   └── security.md       # session hygiene, allowlist, secrets
    └── scripts/
        ├── setup.ps1         # scaffold + npm install + config
        ├── start-bot.ps1     # start hidden, clear stale lock
        ├── stop-bot.ps1      # stop bot + reap stuck CLI runs
        ├── status.ps1        # one-screen health check
        └── always-on.ps1     # power plan, lid action, logon task
```

## Register it with OpenCode

Add the `skills` source to the global config (`%USERPROFILE%\.config\opencode\opencode.json`):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "skills": ["C:/Users/smiza/OneDrive/Desktop/wahtssap bot/skills"]
}
```

Or copy the folder into the global skills directory:

```powershell
Copy-Item -Recurse "$PWD\skills\whatsapp-assistant" "$env:USERPROFILE\.config\opencode\skills\"
```

Skill ID: `whatsapp-assistant`. Load it with `@whatsapp-assistant` or let the model pick it up from the description.

## Use it

```powershell
pwsh -File "skills\whatsapp-assistant\scripts\setup.ps1" -BotDir C:\Users\you\wa-bot -Phone 421900000000
node C:\Users\you\wa-bot\qr-server.cjs
node C:\Users\you\wa-bot\bot.mjs
```

Then open <http://127.0.0.1:8788/qr.html>, scan with WhatsApp → Linked devices, and message yourself `hi`.

## What is already running on this machine

- Live bot: `C:\Users\smiza\wa-bot` (same code as `assets/bot.mjs`).
- Logs: `C:\Users\smiza\wa-bot\data\bot.log`.
- Session backup: `C:\Users\smiza\wa-bot\data\auth-backup` — restored automatically when `data/auth` is missing. Only a real WhatsApp logout (`data/auth-revoked.json`) needs a new scan.
- Self-healing: `data/heartbeat.json` every 30 s, `watchdog.ps1` restarts a hung bot, startup shortcut plus a 5-minute scheduled task keep it up.
- Autonomy: email send and calendar changes run without confirmation; Drive/Docs/Sheets edits still need `CONFIRM NEEDED`. The agent can create its own reminders and jobs with `tools\schedule.mjs`.
- YouTube: API key in `data\youtube-api-key.txt`, OAuth client in `data\youtube-oauth.json`, refresh token in `data\youtube-token.json` (scope `youtube.force-ssl`). `tools\yt-account.mjs` matches the `youtube-automation` project's account control: upload with metadata/thumbnail/playlists/schedule, update, delete, playlist create/add, channel/video/playlist reads.
- Posting is autonomous: `config.json` has `youtubePostingAutonomous: true`, so `upload`, `thumbnail` and `playlist-add` run with no confirmation. `update`, `playlist-create` and `delete` still need a `CONFIRM NEEDED` answer. Flip the flag to `false` to re-gate posting. The originals in `Desktop\claude info` are still secrets — delete them once you are happy with the copies.
- Health: `pwsh -File "skills\whatsapp-assistant\scripts\status.ps1" -BotDir C:\Users\smiza\wa-bot`.

The skill is a template. Your live bot has its own `config.json` with your number, model, briefings and agent directory — do not overwrite it with `setup.ps1` unless you mean to rebuild from scratch.
