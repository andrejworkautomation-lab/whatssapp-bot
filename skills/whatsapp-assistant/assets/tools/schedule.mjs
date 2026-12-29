#!/usr/bin/env node
// Reminders and background jobs for the WhatsApp assistant.
// The bot reads data/tasks.json on every scheduler tick, so a change here takes
// effect without a restart.
//
//   node tools/schedule.mjs add --prompt "check the inbox" --in 30m
//   node tools/schedule.mjs add --prompt "morning sweep" --daily 08:00
//   node tools/schedule.mjs add --prompt "watch the build" --every 120
//   node tools/schedule.mjs list
//   node tools/schedule.mjs remove <id>
//
// Times are local (config.timezone is the machine's own timezone).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DATA = path.join(ROOT, 'data');
const TASKS_FILE = path.join(DATA, 'tasks.json');

function readTasks() {
  try {
    const arr = JSON.parse(fs.readFileSync(TASKS_FILE, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeTasks(tasks) {
  fs.mkdirSync(DATA, { recursive: true });
  const tmp = TASKS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(tasks, null, 2));
  fs.renameSync(tmp, TASKS_FILE);
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        out[key] = next;
        i++;
      } else {
        out[key] = true;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

function parseDuration(text) {
  const m = /^(\d+(?:\.\d+)?)\s*([smhd])$/i.exec(String(text).trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  const mult = unit === 's' ? 1000 : unit === 'm' ? 60000 : unit === 'h' ? 3600000 : 86400000;
  return Math.round(n * mult);
}

function fmt(ms) {
  return new Date(ms).toLocaleString('en-GB', { hour12: false });
}

function makeId(prompt) {
  const slug = String(prompt)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24);
  return `${slug || 'task'}-${Date.now().toString(36).slice(-4)}`;
}

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0] || 'list';

if (cmd === 'list') {
  const tasks = readTasks();
  if (!tasks.length) {
    console.log('no tasks');
    process.exit(0);
  }
  for (const t of tasks) {
    const when = t.at
      ? `at ${fmt(typeof t.at === 'number' ? t.at : Date.parse(t.at))}`
      : t.time
        ? `daily ${t.time}`
        : t.everyMinutes
          ? `every ${t.everyMinutes} min`
          : 'unscheduled';
    const state = t.enabled === false ? ' [disabled]' : '';
    console.log(`${t.id}\t${when}${state}\t${t.prompt}`);
  }
  process.exit(0);
}

if (cmd === 'remove' || cmd === 'rm') {
  const id = args._[1] || args.id;
  if (!id) {
    console.error('usage: schedule.mjs remove <id>');
    process.exit(2);
  }
  const tasks = readTasks();
  const next = tasks.filter((t) => t.id !== id);
  if (next.length === tasks.length) {
    console.error(`no task with id ${id}`);
    process.exit(1);
  }
  writeTasks(next);
  console.log(`removed ${id}`);
  process.exit(0);
}

if (cmd !== 'add') {
  console.error('usage: schedule.mjs add|list|remove ...');
  process.exit(2);
}

const prompt = args.prompt || args._.slice(1).join(' ');
if (!prompt || prompt === true) {
  console.error('add needs --prompt "what to do"');
  process.exit(2);
}

const task = {
  id: args.id || makeId(prompt),
  prompt: String(prompt),
  createdAt: Date.now(),
  enabled: true,
};

if (args.in) {
  const ms = parseDuration(args.in);
  if (!ms) {
    console.error(`bad --in value: ${args.in} (use 30m, 2h, 3d)`);
    process.exit(2);
  }
  task.at = Date.now() + ms;
} else if (args.at) {
  const parsed = Date.parse(String(args.at).replace(' ', 'T'));
  if (!Number.isFinite(parsed)) {
    console.error(`bad --at value: ${args.at} (use "2026-11-13 09:00" or ISO)`);
    process.exit(2);
  }
  task.at = parsed;
} else if (args.daily) {
  if (!/^\d{1,2}:\d{2}$/.test(String(args.daily))) {
    console.error(`bad --daily value: ${args.daily} (use HH:MM)`);
    process.exit(2);
  }
  task.time = String(args.daily);
} else if (args.every) {
  const n = Number(args.every);
  if (!Number.isFinite(n) || n < 1) {
    console.error(`bad --every value: ${args.every} (minutes, >= 1)`);
    process.exit(2);
  }
  task.everyMinutes = Math.round(n);
} else {
  console.error('add needs one of --in, --at, --daily, --every');
  process.exit(2);
}

if (args['ignore-quiet']) task.ignoreQuietHours = true;

const tasks = readTasks().filter((t) => t.id !== task.id);
tasks.push(task);
writeTasks(tasks);

const when = task.at
  ? `at ${fmt(task.at)}`
  : task.time
    ? `daily ${task.time}`
    : `every ${task.everyMinutes} min`;
console.log(`scheduled ${task.id} ${when}: ${task.prompt}`);
