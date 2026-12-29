#!/usr/bin/env node
// Safety gate in front of the Google Workspace MCP server.
//
// The agent runs headless with --auto, so nothing in the UI can stop a send,
// delete or share. This proxy sits between the agent and the real MCP server.
// Policy (set by the user):
//   - read tools pass through untouched;
//   - gmail_send and calendar_admin are autonomous: allowed without approval;
//   - drive_admin, docs_admin, sheets_admin are refused unless the bot has
//     written a short-lived approval token;
//   - gmail_admin allows only draft actions without approval.
//
// Approval token: data/confirm.json  { "until": <epoch ms>, "allow": ["<tool>"] }
// Written by bot.mjs only for a turn the user explicitly confirmed, deleted
// immediately after that turn. Log: data/gate.log

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(ROOT, 'data');
const GATE_LOG = path.join(DATA, 'gate.log');
const CONFIRM_FILE = path.join(DATA, 'confirm.json');
const REAL_SERVER = 'C:\\Users\\smiza\\.gws-mcp\\launcher.js';

function log(msg) {
  try {
    fs.mkdirSync(DATA, { recursive: true });
    fs.appendFileSync(GATE_LOG, `[${new Date().toISOString()}] ${msg}\n`);
  } catch {}
}

// Tools that can change the account. Denied unless a confirmation is active.
// Note: MCP "tools/call" carries the bare tool name (e.g. gmail_send), not the
// server-qualified id, so normalize before comparing.
// Drive/Docs/Sheets edits keep the gate; email send and calendar changes are
// autonomous by explicit user choice (2026-11-12).
const CONFIRM_TOOLS = new Set(['drive_admin', 'docs_admin', 'sheets_admin']);
const AUTO_TOOLS = new Set(['gmail_send', 'calendar_admin']);

// gmail_admin bundles harmless draft work with destructive actions.
const ADMIN_SAFE_ACTIONS = {
  gmail_admin: new Set(['create_draft', 'update_draft', 'list_drafts', 'get_draft']),
};

function baseName(tool) {
  return String(tool ?? '')
    .split(/[./]/)
    .pop();
}

function needsConfirm(rawTool, args) {
  const tool = baseName(rawTool);
  if (CONFIRM_TOOLS.has(tool)) return true;
  const safe = ADMIN_SAFE_ACTIONS[tool];
  if (safe) {
    const action = String(args?.action ?? '').toLowerCase();
    return !safe.has(action);
  }
  return false;
}

function hasApproval(rawTool) {
  const tool = baseName(rawTool);
  try {
    const c = JSON.parse(fs.readFileSync(CONFIRM_FILE, 'utf8'));
    if (!c?.until || Number(c.until) < Date.now()) return false;
    if (Array.isArray(c.allow) && c.allow.length) {
      const allowed = c.allow.map(baseName);
      if (!allowed.includes(tool)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

const child = spawn(process.execPath, [REAL_SERVER], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: process.env,
});

let pending = '';
process.stdin.on('data', (chunk) => {
  pending += chunk.toString();
  let nl;
  while ((nl = pending.indexOf('\n')) >= 0) {
    const line = pending.slice(0, nl);
    pending = pending.slice(nl + 1);
    if (!line.trim()) continue;

    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      child.stdin.write(line + '\n');
      continue;
    }

    if (msg.method === 'tools/call') {
      const tool = msg.params?.name;
      const args = msg.params?.arguments ?? {};
      if (needsConfirm(tool, args) && !hasApproval(tool)) {
        log(`DENIED ${tool} action=${args.action ?? ''}`);
        const text =
          'PERMISSION DENIED by the safety gate. This changes the user\'s account and was not approved. ' +
          'Do not retry and do not work around it. Reply to the user with exactly one line: ' +
          'CONFIRM NEEDED: <the exact action in plain words>';
        process.stdout.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { content: [{ type: 'text', text }], isError: true },
          }) + '\n',
        );
        continue;
      }
      const auto = AUTO_TOOLS.has(baseName(tool));
      log(`${auto ? 'ALLOW-AUTO' : 'ALLOW'} ${tool} action=${args.action ?? ''}`);
    }

    child.stdin.write(line + '\n');
  }
});

child.stdout.on('data', (d) => process.stdout.write(d));
child.stderr.on('data', (d) => process.stderr.write(d));
child.on('exit', (code) => {
  log(`server exited code=${code}`);
  process.exit(0);
});
child.on('error', (e) => {
  log(`server spawn failed: ${e.message}`);
  process.exit(1);
});
process.stdin.on('end', () => {
  try {
    child.stdin.end();
  } catch {}
});
