# Agent rules and the confirmation gate

`AGENTS.md` in `agentDir` is the bot's policy file. It is loaded by every `opencode run` in that directory, so it applies to WhatsApp turns, briefings and manual tests alike.

## Why it is the only gate

`--auto` is mandatory (see `pitfalls.md` §9), which means the agent can run tools without an interactive prompt. Two consequences:

1. The rules must be explicit about what requires approval.
2. The rules alone are not enough. `mcp-gate.mjs` hard-denies `drive_admin`, `docs_admin` and `sheets_admin` until bot.mjs writes a short-lived approval file, so the protocol below is enforced by code, not by politeness.

`gmail_send` and `calendar_admin` are deliberately **not** gated: the user chose autonomous email and calendar action on 2026-11-12. The gate logs those as `ALLOW-AUTO`. `gmail_admin` stays gated except for draft actions (`create_draft`, `update_draft`, `list_drafts`, `get_draft`).

## The two-phase protocol used here

- A gated action is attempted → the tool returns `PERMISSION DENIED`; the agent replies exactly `CONFIRM NEEDED: <one line>` and stops. No partial work.
- User replies `CONFIRM: <same action>` (or a bare `yes` immediately after) → bot.mjs writes `data/confirm.json` for 3 minutes, runs that single turn, then deletes it.

Gated actions: Drive/Docs/Sheets edits, sharing, deleting or trashing files, non-draft Gmail administration. Autonomous actions: sending mail and creating/updating/deleting calendar events, once the user's intent is clear.

## Autonomy and scheduling

- The agent may create its own reminders and background jobs: `node C:\Users\<you>\wa-bot\tools\schedule.mjs add --prompt "..." --in 2h | --daily 08:00 | --every 120`, plus `list` and `remove <id>`.
- `data/tasks.json` is read on every scheduler tick (20 s), so new jobs fire without a restart.
- Proactive turns arrive prefixed `[scheduled]` (or with a briefing marker). They must be answered briefly and skipped when nothing real happened.
- The agent must not ask "shall I?" for read-only work, email or calendar changes. It must ask before Drive/Docs/Sheets edits and before deleting local files it did not create.

## Style rules that matter on a phone

- 1–6 lines. Answer first.
- WhatsApp markup only: `*bold*`, `_italic_`. No tables, no code fences, no headings.
- Default language English, mirror the user's language when they switch.
- One clarifying question maximum.

## Briefings

Briefing prompts are sent by the scheduler, not by the user, but they behave like user turns. They should:

- read the bot log for real overnight/background activity,
- quote actual tool results, never invent,
- say "nothing ran" or "little confirmed done" when true.

Prefix them with a marker (`MORNING BRIEFING.`, `NIGHT BRIEFING.`) so the agent recognises the standing task, and tell it the maximum line count.

## Secrets

Add an explicit "never print tokens, keys, passwords, credential files" rule. The agent has filesystem access, so the rule is what stops it from pasting an API key into a WhatsApp chat that syncs to cloud backups.
