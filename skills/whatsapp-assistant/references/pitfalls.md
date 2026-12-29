# Pitfalls, symptoms and exact fixes

Every entry below happened while building this bot. Symptom → cause → fix.

## 1. CLI version mismatch

**Symptom**
`ProviderModelNotFoundError: providerID: "opencode", modelID: "minimax-..."`, or
`Configuration is invalid ... Invalid input mcp.servers`.

**Cause** A global/legacy CLI (v1.x) was used. It does not know the free model catalogue and rejects the V2 `mcp.servers` shape.

**Fix** Resolve the CLI that ships with the desktop app, newest version:

```
%APPDATA%\ai.opencode.desktop\cli\2.2.6-x64\opencode-cli.exe
```

`bot.mjs` does this automatically: it lists `...\cli\*`, sorts semver descending, and takes the first `opencode-cli.exe`. `config.opencodeCli` overrides it.

## 2. `--dir` does not exist

**Symptom** `ERROR Unrecognized flag: --dir in command opencode run`.

**Cause** v2.2.6 removed the flag; project selection is the process working directory.

**Fix** `spawn(CLI, args, { cwd: cfg.agentDir })` and no `--dir`.

## 3. The hang: open stdin pipe

**Symptom** Log shows `agent start` and then nothing. No stdout, no stderr, no exit, until the timeout reply `⚠️ Agent error: timed out after 300s`. Antivirus is not involved; the same command typed in a terminal finishes in seconds.

**Cause** The CLI blocks when stdin is a pipe that never closes. Node's default `stdio: 'pipe'` does exactly that.

**Fix**

```js
spawn(CLI, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, cwd: cfg.agentDir })
```

**Reproduce in isolation**

```js
// pipe mode: hangs 120s+  |  ignore mode: exits in ~9s
const stdio = process.argv[2] === 'ignore' ? ['ignore', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'];
spawn(CLI, ['run', '--format', 'json', '--model', M, '--auto', 'Reply with exactly: OK'], { stdio, cwd: AGENT });
```

Always test the spawn path outside the bot before blaming WhatsApp.

## 3b. The second hang: shared background service after a CLI upgrade

**Symptom** Identical to pitfall 3, and `stdio: ['ignore','pipe','pipe']` is already in place. The same command hangs with zero stdout and zero stderr for minutes. Adding `--print-logs` shows the server booting and the MCP server connecting, then nothing.

**Cause** Without `--standalone`, `run` connects to the OpenCode desktop background service. After a CLI upgrade (seen 2.2.7 to 2.3.0) that service can stall the run forever. The CLI itself is healthy.

**Fix** Give every agent turn its own private server:

```js
const args = ['run', '--format', 'json', '--model', cfg.model, '--auto', '--standalone'];
```

**Measured** 2.3.0, same machine, same session: no `--standalone` produced no output in 180 s; with `--standalone` the turn finished in 2.5 s cold and 18 s on an existing session.

**Note** Sessions still resume, because session data lives on disk, not in the service. MCP servers are spawned per turn, so the safety gate applies as before.

## 4. Self-chat messages are invisible (LID addressing)

**Symptom** You send a message from your phone to yourself; WhatsApp shows it delivered; the bot marks it seen but never answers. The log has no `user:` line at all — sometimes not even an `upsert` line if the handler returns before logging.

**Cause** Multi-device now addresses the self-chat by a LID:

```
jid=30889992024154@lid   selfJid=421950766263@s.whatsapp.net
```

Comparing `remoteJid` to the phone-number JID drops every message.

**Fix** Capture both identities at connect and accept any of them:

```js
myJid = jidNormalizedUser(sock.user.id);
myLid = sock.user.lid ? jidNormalizedUser(sock.user.lid) : null;

const alt = m.key?.remoteJidAlt ? jidNormalizedUser(m.key.remoteJidAlt) : null;
const isSelfChat = normalized === myJid || alt === myJid || (myLid && normalized === myLid);
```

Log `id=... fromMe=... jid=... alt=...` for every message while debugging (`debugMessages: true`). Also send replies to the JID the message arrived from, falling back to `myJid`.

Verification: `sock.user` at connect looks like
`{"id":"421950766263:2@s.whatsapp.net","lid":"30889992024154:2@lid","name":"..."}`.

## 5. 428 before the QR appears

**Symptom** First connection attempt fails with `Connection Terminated code 428`, often before any `qr` event.

**Cause** `browser: Browsers.macOS('Desktop')` combined with `syncFullHistory: true`.

**Fix**

```js
makeWASocket({ browser: Browsers.windows('Chrome'), syncFullHistory: false, markOnlineOnConnect: false })
```

## 6. Pairing codes that never get issued

**Symptom** No code file, or codes that expire instantly.

**Cause** `requestPairingCode()` called before the socket is open, plus requesting the code in the `qr` event instead of on connect.

**Fix** Poll for the socket, request once, write the code to disk:

```js
for (let i = 0; i < 40; i++) {
  if (sock?.ws?.isOpen) {
    const code = await sock.requestPairingCode(cfg.pairingNumber, randomCode());
    fs.writeFileSync(PAIRING_FILE, code);
    break;
  }
  await sleep(500);
}
```

Codes live ~60 s. If the user cannot type fast enough, switch to QR: set `pairingNumber: ""`, write each `qr` event to `qr-current.png`, and serve an auto-refreshing page from `qr-server.cjs`. Never hand someone a saved screenshot of a QR.

## 7. Connection closes with 408 / 401 / 515 / 428

| Code | Meaning | Action |
| --- | --- | --- |
| 408 | pairing/QR window ended, or connection lost | unregistered session → wipe `data/auth` and re-link; registered → just reconnect |
| 401 | unregistered stale creds | wipe `data/auth`, re-link |
| 515 | restart required right after pairing | reconnect, keep auth |
| 428 | terminated before QR | see fix 5 |
| 440 | another session took over | stop the duplicate instance |

Never blindly `process.exit()` on close; reconnect with backoff, and wipe auth only when `creds.registered === false`.

## 8. Bot answers its own reply

**Symptom** Endless loop of the same text.

**Cause** In the self-chat your own sent messages also arrive with `fromMe: true`.

**Fix** Remember what you sent for ~2 minutes and skip it, plus track sent message IDs:

```js
const recentSent = new Map();          // text -> expiry
function rememberSent(t) { recentSent.set(t.trim(), Date.now() + 120000); }
function wasSentByBot(t) {
  const exp = recentSent.get(t.trim());
  if (exp && exp > Date.now()) { recentSent.delete(t.trim()); return true; }
  return false;
}
```

## 9. Headless permission prompts

**Symptom** `--format json` run never finishes when a tool needs approval.

**Cause** Interactive approval cannot be answered in a spawned process.

**Fix** Pass `--auto` and enforce the risky-action gate in `AGENTS.md` (`CONFIRM NEEDED: ...`). Treat this as policy, not a sandbox.

## 10. Duplicate instances / stale lock

**Symptom** `another bot instance is running (pid ...)` immediately on start, even though nothing answers.

**Fix**

```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*bot.mjs*' } | Stop-Process -Force
Remove-Item <BotDir>\data\bot.lock -Force
```

The PID check uses `process.kill(pid, 0)`; a reused PID keeps the lock alive.

## 11. Noisy or missing logs

Baileys logs a lot. Replace its logger with a no-op object (`level: 'silent'`, all methods noop) and keep your own append-only `data/bot.log`. Every line is timestamped UTC — the agent reads this file for briefings, so keep it human-readable.

## 12. The bot deletes its own working session (worst bug in this project)

**Symptom** The bot answered for hours or a day, then went silent. `data/bot.log` shows
`connection closed: Connection was lost code 408` immediately followed by
`restarting pairing with a fresh code`, then endless `QR written ...` lines. `data/auth` is now empty, so re-linking is the only recovery and every message sent meanwhile is lost.

**Cause** The close handler gated the wipe on `sock.authState.creds.registered` read from the live socket. After a transient 408 that socket can report `registered=false` even though `data/auth/creds.json` on disk is valid and the account is still linked. The code then treats a network blip as "never paired" and runs `fs.rmSync(AUTH, {recursive:true})`.

**Fix** Decide from disk, wipe nothing on a transient drop, and keep a hot copy of the auth folder:

```js
function credsRegistered(dir) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dir, 'creds.json'), 'utf8'));
    return Boolean(c?.registered || c?.me?.id);
  } catch { return false; }
}
function hasLinkedSession() { return credsRegistered(AUTH); }

// in the close handler
if (code === DisconnectReason.loggedOut) {        // 401 only
  // keep the dead folder, flag it, do not resurrect it
  fs.renameSync(AUTH, path.join(DATA, `auth-revoked-${stamp}`));
  fs.writeFileSync(AUTH_REVOKED, JSON.stringify({ at: new Date().toISOString(), code }));
  log('SESSION REVOKED (401). Re-link required.');
  return;
}
if (!hasLinkedSession()) { /* show QR, back off 2s..30s */ return; }

// transient drop: keep the session, back off 2s -> 5s -> 15s -> 30s -> 60s
```

On every `connection === 'open'` and every `creds.update`, `snapshotAuth()` mirrors `data/auth` into `data/auth-backup` (atomic: build `.tmp`, then rename). Every `start()` calls `restoreAuth()` first: if `data/auth/creds.json` is missing or unregistered, the backup is copied back and the bot reconnects with no QR. `restoreAuth()` refuses when `data/auth-revoked.json` exists, so a genuinely revoked session cannot bounce between restore and 401; the flag is cleared on the next successful `open`. A 5-minute timer also snapshots, because pre-key rotation does not always emit `creds.update`.

Never gate a destructive auth wipe on in-memory socket state. A 408/428/515 must only ever cause a reconnect. Never delete `data/auth` while debugging; move it aside instead.

Note: Baileys often writes `registered:false` together with a valid `me.id` after a reconnect. `me.id` is the real signal; a check on `registered` alone reports a healthy session as unlinked and invites exactly the wipe described above.

**Detection** Alert when `data/auth` is empty but a `CONNECTED as` line exists in the log. That combination means "session destroyed", not "never paired". `data/auth-backup/creds.json` existing with `registered:true` means recovery is possible without a re-scan.

## 13. MCP process leakage

Each agent run may spawn `node ...launcher.js` for an MCP server. They can accumulate. Reap them periodically and never kill the `opencode-cli serve --service` process — that is the shared background service, not a run.

## 14. Safety gate that silently allows everything

**Symptom** The gate logs `ALLOW gmail_send` even though there is no approval token.

**Cause (two of them, both real)**

1. MCP `tools/call` carries the **bare** tool name: `gmail_send`, not `google-workspace.gmail_send`. A set keyed on the qualified name never matches.
2. OpenCode keeps MCP servers alive in its background service. After editing the proxy or its config, the previously spawned `mcp-gate.mjs` process keeps running the old code, so tests pass against stale logic.

**Fix** Normalise the name and kill the old proxy before testing:

```js
const baseName = (t) => String(t ?? '').split(/[./]/).pop();
const ALWAYS_CONFIRM = new Set(['gmail_send', 'calendar_admin', 'drive_admin', 'docs_admin', 'sheets_admin']);
```

```powershell
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*mcp-gate.mjs*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

Prove it both ways in one run: a read tool must log `ALLOW`, a write tool must log `DENIED`.

## 15. Whisper transcribes "you" and nothing else

**Symptom** `tools/transcribe.mjs` finishes in a second and returns one meaningless word.

**Cause** `audio-decode` returns an object with `getChannelData(i)`, not a `channelData` array. Reading `audio.channelData` yields `[]`, so the model receives pure silence.

**Fix**

```js
const channels = typeof audio.getChannelData === 'function'
  ? Array.from({ length: audio.numberOfChannels || 1 }, (_, i) => audio.getChannelData(i))
  : (audio.channelData ?? []);
```

Verify with a known WAV (Windows SAPI can synthesise one) before blaming WhatsApp.
