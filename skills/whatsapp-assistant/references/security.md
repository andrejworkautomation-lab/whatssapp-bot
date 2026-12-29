# Security and account hygiene

## Treat the WhatsApp session as a password

`data/auth/` holds the keys to the user's WhatsApp account.

- Keep it off cloud-synced folders (OneDrive, Dropbox, iCloud). Build the bot in e.g. `C:\Users\<you>\wa-bot`.
- Never copy it between machines; re-link instead.
- Never paste its contents anywhere; never let the agent read it into a reply.
- `data/auth-backup/` is a byte-for-byte copy of the same session. Protect it exactly like `data/auth`; never put either folder in a synced directory.
- To revoke: phone → Linked devices → log out that device, then delete `data/auth`, `data/auth-backup` and `data/auth-revoked.json`.

## Allowlist

Only accept `key.fromMe === true` and a self-chat JID (see `pitfalls.md` §4). That combination means "the owner typed this on their own account". Any other sender is ignored before the agent starts — no cost, no risk.

If a second person must ever use it, add a per-sender allowlist and a restricted `AGENTS.md`; do not simply drop the `fromMe` check.

## Session risk

Automating a personal WhatsApp account can trigger anti-spam restrictions or a ban. The user must accept this explicitly. Reduce risk:

- one instance only,
- no bulk sending, no cold outreach,
- short, human-scale replies,
- stable device name (`Browsers.windows('Chrome')`).

## Secrets in the agent's environment

The agent inherits the bot's environment. Pass only what it needs:

```js
env: { ...process.env, OPENCODE_DISABLE_AUTOUPDATE: '1', ...(apiKey ? { YOUTUBE_API_KEY: apiKey } : {}) }
```

Never inline a key in a prompt or a scheduled briefing. If a key file must exist on disk, keep it outside synced folders and tell the agent explicitly not to print it.

## Google accounts

- Credentials and refresh tokens can be revoked at any time from the provider's security page; document that path for the user.
- YouTube: `data/youtube-oauth.json` holds the OAuth client ID + secret; `data/youtube-token.json` holds the refresh token. Both are secrets. Keep them in the bot directory, never in a synced folder.
- A "testing mode" OAuth app loses refresh tokens roughly weekly. Uploads to YouTube additionally need verification for the upload scope; browser automation of the studio is the no-verification alternative but is brittle.
- Prefer the narrowest scopes. A mail-reading bot does not need full Drive.

## Confirmation gate

Enforcement is a stdio proxy, `mcp-gate.mjs`, in front of the Google Workspace MCP server. Drive, Docs and Sheets tools return `PERMISSION DENIED` until `data/confirm.json` exists, and only bot.mjs writes that file, for one confirmed turn, for 3 minutes. Read `agent-rules.md` for the user-facing protocol and `pitfalls.md` §14 for the two ways this gate can silently fail.

Email send and calendar changes are **not** gated by explicit user choice (2026-11-12). State the consequence plainly: a mistaken or manipulated autonomous send is possible, and the user's own account is the blast radius. If that risk stops being acceptable, add `gmail_send` and `calendar_admin` back to `CONFIRM_TOOLS` in `mcp-gate.mjs`; no other change is needed.

Limits worth stating aloud: the gate covers Google account changes. Local file deletion still runs through shell, which headless `--auto` permits. If the user needs that too, add explicit `deny` rules (OpenCode V2 `permissions` with `action: "shell"`) rather than relying on prompt text.

## What to tell the user plainly

- The bot can read the whole profile if configured that way; that includes private documents and credential files.
- Anything the bot prints lands in WhatsApp and can be backed up to cloud.
- The bot is only as safe as the machine it runs on: an unlocked laptop with the bot running is remote control of that account.
