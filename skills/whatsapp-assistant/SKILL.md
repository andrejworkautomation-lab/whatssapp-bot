---
name: WhatsApp Desktop Assistant
description: Build, repair or operate a personal WhatsApp AI assistant on Windows. A Baileys daemon watches your WhatsApp self-chat, forwards each message to the OpenCode CLI agent and replies in chat, with Gmail/Calendar/Drive, local files, desktop control, scheduled briefings and confirmation gates. Use for WhatsApp pairing/QR failures, "bot online but never replies", self-chat messages being ignored, agent timeouts, always-on laptop hosting, or porting the bot to a server.
---

# WhatsApp Desktop Assistant

A personal assistant you talk to from your phone, where the brain runs on your own Windows machine.

```
phone WhatsApp (self-chat)
        │  message from yourself
        ▼
bot.mjs  ── Baileys socket, allowlisted, queued
        │  spawn CLI, stdin ignored
        ▼
opencode-cli run --format json --auto --session <id>
        │  agent with MCP tools + AGENTS.md rules
        ▼
reply chunked back into the same WhatsApp chat
```

Two processes, one conversation, no cloud.

## When to use this skill

- Setting up a WhatsApp assistant from scratch on Windows.
- A linked WhatsApp session that receives nothing, or answers nothing.
- Pairing codes / QR that expire before they can be scanned.
- "It marked my message as seen but never replied."
- Making the bot survive lid close, sleep and reboots.
- Moving the same code to a Linux VM (all logic is portable, only paths change).

## Non-negotiables (each one cost a real debugging session)

Read `references/pitfalls.md` before changing anything. The short list:

1. **Use the desktop app's CLI, not a global one.** `%APPDATA%\ai.opencode.desktop\cli\<version>\opencode-cli.exe`, highest version. Old v1 CLIs cannot see free models and reject `mcp.servers` config.
2. **`opencode run` has no `--dir`.** Select the project with `cwd`. Passing `--dir` fails with `Unrecognized flag`.
3. **Spawn with `stdio: ['ignore', 'pipe', 'pipe']`.** An open stdin pipe makes the CLI hang forever with zero output. This is the "bot online, no reply" bug.
4. **`Browsers.windows('Chrome')` + `syncFullHistory: false`.** `Browsers.macOS('Desktop')` triggers a 428 before the QR appears.
5. **Request a pairing code only after `sock.ws.isOpen`.** Earlier calls throw and the code is never issued.
6. **Self-chat arrives as `...@lid`, not your phone number.** Accept `key.remoteJid === myJid`, `key.remoteJidAlt === myJid`, or `remoteJid === sock.user.lid`. Comparing only against the phone JID silently drops every message.
7. **Headless runs need `--auto`.** Otherwise permission prompts block forever with no output. The safety gate then lives in `AGENTS.md` (see below), not in the UI.
8. **Pass `--standalone` to every `run`.** Without it the CLI talks to the OpenCode desktop background service, which can hang after a CLI upgrade: no stdout, no stderr, no exit. A private server per turn is reliable. Sessions still resume from disk.

## Quick start (Windows)

```powershell
# 1. scaffold a bot directory (outside OneDrive — credentials must not sync)
pwsh -File scripts/setup.ps1 -BotDir C:\Users\<you>\wa-bot -Phone 4219XXXXXXX

# 2. link WhatsApp (QR page refreshes itself)
node C:\Users\<you>\wa-bot\qr-server.cjs   # then open http://127.0.0.1:8788/qr.html
node C:\Users\<you>\wa-bot\bot.mjs

# 3. scan: WhatsApp > Linked devices > Link a device
# 4. message yourself "hi" — the bot must answer
```

Wait for `CONNECTED as <number>` in `data/bot.log` before scanning. The QR rotates every ~20 s; the page auto-reloads, so never screenshot a QR for later use.

## Install the dependencies

```powershell
npm install --no-audit --no-fund @innovatorssoft/baileys@7.4.9 qrcode
```

Version pin matters: 7.4.x is the tested LID-capable generation. Baileys leaks many `node` processes through MCP launchers over time — reap them periodically.

## Configure

`config.json` (see `assets/config.example.json`):

| Key | Meaning |
| --- | --- |
| `pairingNumber` | Phone in E.164 without `+`. Empty string forces QR mode. |
| `allowedNumbers` | Hard allowlist. Empty self-chat messages from anyone else are dropped. |
| `model` | `provider/model`, e.g. `opencode/minimax-m3.1-flash-free`. |
| `agentDir` | Directory holding `opencode.json` + `AGENTS.md` for the bot. Becomes `cwd`. |
| `timezone`, `quietHours` | Local time logic for proactive messages only. |
| `briefings[]` | `{id,time,prompt}` fired once per day at local `HH:MM`. |
| `startupPing` | Short message sent on connect, throttled to once per 10 min. |
| `maxReplyChars` | Chunk boundary for long answers (WhatsApp caps one message). |
| `agentTimeoutMs` | Kill the CLI after this; default 300000. |

## Agent directory

`agent/opencode.json` — MCP servers the bot may use (Google Workspace, etc.).
`agent/AGENTS.md` — behaviour and safety, shipped as `assets/AGENTS.md`.

## Safety gate (actual enforcement, not a prompt)

Headless runs use `--auto`, so UI prompts never appear. Enforcement lives in `mcp-gate.mjs`, a stdio proxy that sits between the agent and the Google Workspace MCP server. Current policy (user choice, 2026-11-12):

- Read tools (`gmail_search`, `calendar_list_events`, `drive_list`, ...) pass through untouched.
- `gmail_send` and `calendar_admin` are **autonomous**: allowed, logged as `ALLOW-AUTO`.
- `drive_admin`, `docs_admin`, `sheets_admin` are refused unless `data/confirm.json` exists and has not expired.
- `gmail_admin` allows only `create_draft` / `update_draft` / `list_drafts` / `get_draft`; other actions are refused.
- Refusal returns `PERMISSION DENIED by the safety gate...` and is logged to `data/gate.log`.

The bot writes the token only for a turn the user confirmed (`CONFIRM: ...`, `yes`, `ok` after a `CONFIRM NEEDED:` reply), for 3 minutes, and deletes it when the turn ends. A stale token is removed on every startup.

Verified behaviour: `gate.log` shows `DENIED gmail_send` with no token and `ALLOW gmail_search` at the same time.

Two traps:

1. **`tools/call` carries the bare tool name** (`gmail_send`), not the server-qualified id. Normalise before matching or the gate silently allows everything.
2. **OpenCode keeps MCP servers alive in its background service.** After editing the gate or the MCP config, kill the running `mcp-gate.mjs` process, or your test will hit the old code and lie to you.

The gate is policy-grade, not OS-grade: the agent still has shell and filesystem access. It stops accidental and model-initiated account changes, not a determined adversary with the same user account.

YouTube is separate from the MCP gate: `tools/yt-account.mjs` checks `data/confirm.json` itself. With `config.youtubePostingAutonomous: true` the posting commands (`upload`, `thumbnail`, `playlist-add`) skip that check entirely, while `update`, `playlist-create` and `delete` keep it.

## Features in the bot loop

| Feature | How it works |
| --- | --- |
| Typing indicator | `sendPresenceUpdate('composing')` refreshed every 5 s, `paused` at the end. |
| Slow-job ack | Sends `ackText` if the agent runs longer than `ackAfterMs` (default 12 s). |
| Voice notes | Downloads the audio, runs `tools/transcribe.mjs` (local Whisper, no API key), answers the text. |
| Files and screenshots to chat | Agent drops a file in `data/outbox/`; the bot sends it within ~2 s and moves it to `outbox/sent/`. png/jpg/webp/pdf/txt/csv/md. |
| Durable memory | `agent/MEMORY.md`; `AGENTS.md` tells the agent to read it and append lasting facts. |
| Durable session | `data/auth` is mirrored to `data/auth-backup` on every connect and every creds update; startup restores the copy when the live folder is missing or unregistered. Only a real 401 (`auth-revoked.json`) needs a re-link. |
| Self-healing | `bot.mjs` writes `data/heartbeat.json` every 30 s; `watchdog.ps1` restarts the bot when the PID exists but the heartbeat is older than 10 min. Startup entry runs the watchdog at logon, the scheduled task repeats every 5 min. |
| Reminders and jobs | `tools/schedule.mjs add --prompt "..." --in 2h / --daily 08:00 / --every 120`, stored in `data/tasks.json`; the scheduler reads the file on every tick, so new jobs need no restart. The agent may create them without asking. |
| Recovery notice | A connect after a >10 min gap sends `recoveryText` instead of the startup ping, so a self-healed restart is visible in chat. |
| YouTube | `tools/yt.mjs search` (Data API v3 when a key exists, yt-dlp fallback) and `transcript`; `tools/yt-account.mjs` for full channel control: read `channel|videos|video|playlists|categories`, plus `upload` (thumbnail, playlists, publish-at), `thumbnail`, `playlist-add`, `update`, `playlist-create`, `delete`. OAuth token in `data/youtube-token.json`, scope `youtube.force-ssl`. |
| Instagram | `tools/ig.mjs` drives `C:\Users\smiza\instagram_automation` (Playwright, session login, headless afterwards). Read: `status`, `stats`, `activity`, `comments`, `analyze`. Publish: `post`, `reel`, `story`, `reply`, `queue-flush`, `daemon start|stop`. Policy in `data/ig-policy.json`: publishing is confirm-gated until the user runs `ig.mjs policy allow <action>`; `policy pause` stops everything. Incoming WhatsApp images and videos are saved to `data/inbox/` and passed to the agent as `[media saved]`. |
| Autonomous posting | `config.youtubePostingAutonomous: true` makes `upload`, `thumbnail` and `playlist-add` run with no approval token. `update`, `playlist-create` and `delete` stay confirm-gated. Set it back to `false` to re-gate posting. |

## Verify before declaring success

1. `data/bot.log` contains `CONNECTED as <number>` and `lid=<id>`.
2. `startup ping sent` appears, and the message shows up in the phone chat.
3. Sending `hello` from the phone produces `user: hello` → `agent start` → `replied:` in the log within ~60 s.
4. A message from another chat is ignored (no `user:` line) — the allowlist works.
5. `getactivescheme` / power settings keep the machine awake (see `references/windows-24-7.md`).

If step 3 stalls after `agent start`, it is the stdin bug or a stalled background service, not WhatsApp. Confirm with `--print-logs`; fix with `--standalone`.

## Failure decision tree

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Unrecognized flag: --dir` | CLI version mismatch | drop `--dir`, use `cwd` |
| Nothing logged on incoming message | LID mismatch | accept `@lid` + `remoteJidAlt` + `sock.user.lid` |
| `user:` logged, no `agent start` | exception in queue | check `data/bot.log` ordering, ensure `pump()` is called |
| `agent start`, then silence | open stdin pipe, or shared background service | `stdio: ['ignore','pipe','pipe']` + `--standalone` |
| `agent error: exit code ...` | CLI crashed / bad model id | run the exact args by hand in `agentDir` |
| 428 before QR | macOS Desktop browser + full history | Windows Chrome + `syncFullHistory:false` |
| 408 after ~60 s | pairing window closed | wipe `data/auth`, request a new code |
| 401 with no session | stale unregistered creds | wipe `data/auth`, re-link |
| 515 | normal post-pair restart | reconnect, do not wipe auth |
| Replies but duplicates | echo of own message | `rememberSent()` text guard, 2 min TTL |
| `another bot instance is running` | stale `data/bot.lock` | kill node, delete lock |

## Operate

```powershell
pwsh -File scripts/status.ps1  -BotDir C:\Users\<you>\wa-bot
pwsh -File scripts/stop-bot.ps1 -BotDir C:\Users\<you>\wa-bot
pwsh -File scripts/start-bot.ps1 -BotDir C:\Users\<you>\wa-bot
```

Re-linking later: only when WhatsApp actually revoked the device (`SESSION REVOKED (401)` in the log, `data/auth-revoked.json` present). Stop the bot, delete `data/auth`, `data/auth-backup` and `data/auth-revoked.json`, start it, scan the fresh QR. For a missing or damaged auth folder, do nothing: the next start restores `data/auth-backup` and reconnects without a scan. Never copy `data/auth` between machines — WhatsApp treats it as a stolen session.

## Things to say out loud before promising anything

- The bot runs **only while the machine is powered**. Sleep = frozen RAM. "Runs with the lid closed" means sleep disabled and lid action set to *do nothing*; shutdown still means offline.
- WhatsApp automation on a personal number carries account-restriction risk. The user accepts it explicitly.
- Email sends and calendar changes now run without confirmation (user choice). A wrong-but-well-intentioned autonomous send is possible; Drive/Docs/Sheets edits stay gated. Say this out loud before promising autonomy.
- Free cloud hosts that never sleep generally require card verification. Free no-card tiers sleep, expire, or lose the session.
- YouTube uploads need a real OAuth consent (client ID + secret alone do nothing) and, in testing mode, re-consent about weekly.

## References

- `references/pitfalls.md` — every bug with symptom, cause and exact fix.
- `references/agent-rules.md` — AGENTS.md policy and confirmation-gate design.
- `references/windows-24-7.md` — power settings, lid close, auto-start, real limits.
- `references/security.md` — secrets, allowlist, session hygiene.
- `assets/` — working `bot.mjs`, `mcp-gate.mjs`, `watchdog.ps1`, `qr-server.cjs`, `opencode.json`, `AGENTS.md`, `config.example.json`, `package.json`, and `tools/` (`yt.mjs`, `transcribe.mjs`, `schedule.mjs`).
- `scripts/` — `setup.ps1`, `start-bot.ps1`, `stop-bot.ps1`, `status.ps1`, `always-on.ps1`.
