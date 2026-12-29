#!/usr/bin/env node
// Instagram control for the WhatsApp bot.
//
// Read actions run freely. Publishing actions are confirm-gated: they refuse
// until data/confirm.json holds a fresh token, which bot.mjs writes only for a
// turn the user approved.
//
// The user can flip individual actions between gated and autonomous with:
//   node tools/ig.mjs policy allow post
//   node tools/ig.mjs policy require post
// and stop everything with:
//   node tools/ig.mjs policy pause
//   node tools/ig.mjs policy resume
//
// All Instagram work happens in C:\Users\smiza\instagram_automation through its
// Python CLI, which prints one JSON line per command.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'C:\\Users\\smiza\\instagram_automation';
const PY = path.join(ROOT, 'venv', 'Scripts', 'python.exe');
const DATA = 'C:\\Users\\smiza\\wa-bot\\data';
const POLICY_FILE = path.join(DATA, 'ig-policy.json');
const CONFIRM_FILE = path.join(DATA, 'confirm.json');
const GATE_LOG = path.join(DATA, 'ig-gate.log');

const READ_ACTIONS = new Set([
  'status',
  'check',
  'selftest',
  'stats',
  'activity',
  'comments',
  'analyze',
  'queue-list',
  'daemon-status',
  'policy-show',
  'login',
  'search',
  'reels',
]);

const DEFAULT_POLICY = {
  paused: false,
  autonomous: [
    'login',
    'stats',
    'activity',
    'comments',
    'analyze',
    'queue-add',
    'queue-list',
    'daemon-status',
    'policy-show',
    'policy-allow',
    'policy-require',
    'search',
    'reels',
  ],
  gated: ['post', 'reel', 'story', 'reply', 'queue-flush', 'daemon-start', 'daemon-stop', 'policy-pause'],
  note: 'Publishing and account changes wait for a user confirmation. The user may move any action to autonomous.',
};

function logGate(line) {
  try {
    fs.mkdirSync(DATA, { recursive: true });
    fs.appendFileSync(GATE_LOG, `[${new Date().toISOString()}] ${line}\n`);
  } catch {}
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function policy() {
  const raw = readJson(POLICY_FILE, null);
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_POLICY };
  return {
    ...DEFAULT_POLICY,
    ...raw,
    autonomous: Array.isArray(raw.autonomous) ? raw.autonomous : DEFAULT_POLICY.autonomous,
    gated: Array.isArray(raw.gated) ? raw.gated : DEFAULT_POLICY.gated,
  };
}

function savePolicy(next) {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(POLICY_FILE, JSON.stringify(next, null, 2));
}

function approvalFresh() {
  const token = readJson(CONFIRM_FILE, null);
  return Boolean(token && Number(token.until) > Date.now());
}

function allow(action) {
  const p = policy();
  if (action === 'policy-pause' || action === 'policy-resume' || action === 'policy-allow' || action === 'policy-require') {
    return { ok: true };
  }
  if (p.paused) {
    if (action === 'status' || action === 'policy-show' || action === 'analyze' || action === 'selftest') return { ok: true };
    return {
      ok: false,
      code: 2,
      message: 'Instagram automation is paused by the user. Do not retry. Reply: Instagram is paused. Say "resume instagram" to start again.',
    };
  }
  if (p.autonomous.includes(action) || READ_ACTIONS.has(action)) return { ok: true };
  if (p.gated.includes(action)) {
    if (approvalFresh()) return { ok: true, approved: true };
    return {
      ok: false,
      code: 2,
      message:
        'PERMISSION DENIED by the safety gate. This changes the user\'s Instagram account and was not approved. ' +
        'Do not retry. Reply with exactly one line: CONFIRM NEEDED: instagram ' + action,
    };
  }
  // Unknown action: treat as gated.
  if (approvalFresh()) return { ok: true, approved: true };
  return {
    ok: false,
    code: 2,
    message: 'PERMISSION DENIED by the safety gate. Unknown action needs approval. Reply: CONFIRM NEEDED: instagram ' + action,
  };
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

function runPython(pythonArgs, timeoutMs = 240000) {
  return new Promise((resolve) => {
    const child = spawn(PY, pythonArgs, {
      cwd: ROOT,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      resolve({ code: 124, stdout, stderr: stderr + '\ntimed out' });
    }, timeoutMs);
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: String(err.message) });
    });
  });
}

function emit(payload, code = 0) {
  process.stdout.write(JSON.stringify(payload) + '\n');
  process.exit(code);
}

function pythonEmit(result) {
  const lines = result.stdout.split(/\r?\n/).filter((line) => line.trim());
  const last = lines[lines.length - 1] || '';
  try {
    const parsed = JSON.parse(last);
    if (!parsed.ok && result.code !== 0 && !parsed.error) parsed.error = result.stderr.slice(-400);
    emit(parsed, parsed.ok ? 0 : 1);
  } catch {
    emit(
      {
        ok: result.code === 0,
        error: (result.stderr || result.stdout || 'no output').slice(-800),
      },
      result.code === 0 ? 0 : 1,
    );
  }
}

function spawnDetached(pythonArgs) {
  const child = spawn(PY, pythonArgs, {
    cwd: ROOT,
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  child.unref();
  return child.pid;
}

function pythonArgsFor(action, p) {
  const base = ['-m', 'instagram_automation.cli', '--json'];
  switch (action) {
    case 'status':
      return [...base, 'check'];
    case 'check':
    case 'selftest':
      return [...base, action];
    case 'stats':
      return [...base, 'stats', '--posts', String(p.posts || 12)];
    case 'activity':
      return [...base, 'activity'];
    case 'comments':
      return [...base, 'comments-check', '--posts', String(p.posts || 3)];
    case 'analyze':
      return [...base, 'analyze', '--days', String(p.days || 7)];
    case 'search':
      if (!p.query) return null;
      return [...base, 'search', '--query', String(p.query), '--limit', String(p.limit || 10)];
    case 'reels':
      if (!p.hashtag) return null;
      return [...base, 'reels', '--hashtag', String(p.hashtag), '--limit', String(p.limit || 12)];
    case 'post': {
      const images = [].concat(p.image || []);
      if (!images.length) return null;
      const args = [...base, 'post'];
      for (const image of images) args.push('--image', image);
      args.push('--caption', String(p.caption || ''));
      return args;
    }
    case 'reel':
      if (!p.video) return null;
      return [...base, 'reel', '--video', String(p.video), '--caption', String(p.caption || '')];
    case 'story': {
      if (!p.image) return null;
      const args = [...base, 'story', '--image', String(p.image)];
      for (const tag of [].concat(p.hashtag || [])) args.push('--hashtag', String(tag));
      for (const mention of [].concat(p.mention || [])) args.push('--mention', String(mention));
      if (p.link) args.push('--link', String(p.link));
      return args;
    }
    case 'reply':
      if (!p['media-id'] || !p.text) return null;
      return [
        ...base,
        'reply',
        '--media-id', String(p['media-id']),
        '--text', String(p.text),
        ...(p.author ? ['--author', String(p.author)] : []),
      ];
    case 'queue-add': {
      const paths = [].concat(p.path || []);
      if (!paths.length) return null;
      const args = [...base, 'queue-add', '--type', String(p.type || 'feed')];
      for (const item of paths) args.push('--path', item);
      args.push('--caption', String(p.caption || ''));
      for (const tag of [].concat(p.hashtag || [])) args.push('--hashtag', String(tag));
      return args;
    }
    case 'queue-list':
      return [...base, 'queue-list'];
    case 'queue-flush':
      return [...base, 'queue-flush', '--type', String(p.type || 'feed'), '--limit', String(p.limit || 1)];
    case 'daemon-status':
      return [...base, 'daemon', 'status'];
    default:
      return null;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const command = argv.shift() || 'status';
  const { positional, flags } = parseArgs(argv);

  // ---- policy management (allowed while paused) ----
  if (command === 'policy') {
    const sub = positional[0] || 'show';
    const p = policy();
    if (sub === 'show') emit({ ok: true, policy: p });
    const target = positional[1];
    if ((sub === 'allow' || sub === 'require') && target) {
      const next = { ...p };
      next.autonomous = next.autonomous.filter((item) => item !== target);
      next.gated = next.gated.filter((item) => item !== target);
      if (sub === 'allow') next.autonomous.push(target);
      else next.gated.push(target);
      savePolicy(next);
      logGate(`${sub === 'allow' ? 'AUTONOMOUS' : 'GATED'} ${target}`);
      emit({ ok: true, policy: next });
    }
    if (sub === 'pause') {
      savePolicy({ ...p, paused: true });
      logGate('PAUSED');
      emit({ ok: true, paused: true });
    }
    if (sub === 'resume') {
      savePolicy({ ...p, paused: false });
      logGate('RESUMED');
      emit({ ok: true, paused: false });
    }
    emit({ ok: false, error: 'usage: policy show|pause|resume|allow <action>|require <action>' }, 1);
  }

  const gate = allow(command);
  if (!gate.ok) {
    logGate(`DENIED ${command}`);
    emit({ ok: false, error: gate.message, confirm_needed: true }, gate.code);
  }
  logGate(`${gate.approved ? 'ALLOW-AUTO' : 'ALLOW'} ${command}`);

  if (command === 'status') {
    const result = await runPython(['-m', 'instagram_automation.cli', '--json', 'selftest'], 120000);
    const lines = result.stdout.split(/\r?\n/).filter(Boolean);
    let probe = {};
    try {
      probe = JSON.parse(lines[lines.length - 1] || '{}');
    } catch {}
    emit({ ok: Boolean(probe.ok), instagram: probe, policy: policy() });
  }

  if (command === 'login') {
    const pid = spawnDetached(['-m', 'instagram_automation.cli', 'login']);
    emit({
      ok: true,
      started: true,
      pid,
      note: 'A visible browser opens on the laptop. Log in there, including 2FA. The session is saved when Instagram stops showing the login form.',
    });
  }

  if (command === 'daemon' || command === 'daemon-start' || command === 'daemon-stop') {
    const sub = command === 'daemon' ? positional[0] || 'status' : command.replace('daemon-', '');
    if (sub === 'start') {
      const pid = spawnDetached(['-m', 'instagram_automation.cli', 'daemon', 'start']);
      emit({ ok: true, started: true, pid });
    }
    if (sub === 'stop') {
      pythonEmit(await runPython(['-m', 'instagram_automation.cli', '--json', 'daemon', 'stop'], 60000));
    }
    pythonEmit(await runPython(['-m', 'instagram_automation.cli', '--json', 'daemon', 'status'], 60000));
  }

  const pythonArgs = pythonArgsFor(command, flags);
  if (!pythonArgs) {
    emit({ ok: false, error: `usage error for ${command}. Check the flags.` }, 1);
  }
  const timeout = ['post', 'reel', 'story', 'queue-flush'].includes(command) ? 900000 : 240000;
  pythonEmit(await runPython(pythonArgs, timeout));
}

main().catch((err) => emit({ ok: false, error: String(err && err.message ? err.message : err) }, 1));
