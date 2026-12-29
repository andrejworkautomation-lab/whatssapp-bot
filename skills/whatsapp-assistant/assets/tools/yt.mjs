#!/usr/bin/env node
// YouTube helper for the WhatsApp bot. No API key, uses yt-dlp.
//
//   node yt.mjs search "<query>" [count]
//   node yt.mjs transcript "<url-or-id>" [maxChars]
//
// search  -> title | id | duration | channel, one per line
// transcript -> merged subtitle text (auto captions included), trimmed

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const YTDLP =
  process.env.YTDLP ||
  'C:\\Users\\smiza\\AppData\\Local\\Python\\bin\\yt-dlp.exe';

const [cmd, arg1, arg2] = process.argv.slice(2);

// Data API v3 key: env from bot.mjs, or the file config points at.
function apiKey() {
  if (process.env.YOUTUBE_API_KEY) return process.env.YOUTUBE_API_KEY.trim();
  try {
    return fs.readFileSync(path.join(ROOT, 'data', 'youtube-api-key.txt'), 'utf8').trim();
  } catch {
    return '';
  }
}

function isoDuration(text) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(text || '');
  if (!m) return text || '';
  const [, d, h, mi, s] = m.map((x) => Number(x || 0));
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (mi) parts.push(`${mi}m`);
  if (s) parts.push(`${s}s`);
  return parts.join(' ') || '0s';
}

async function apiSearch(query, count) {
  const key = apiKey();
  if (!key) return null;
  const searchUrl =
    'https://www.googleapis.com/youtube/v3/search?' +
    new URLSearchParams({ part: 'snippet', type: 'video', maxResults: String(count), q: query, key });
  const r = await fetch(searchUrl);
  if (!r.ok) throw new Error(`search HTTP ${r.status}`);
  const data = await r.json();
  const items = data.items || [];
  if (!items.length) return [];

  const ids = items.map((i) => i.id.videoId).filter(Boolean);
  const detailUrl =
    'https://www.googleapis.com/youtube/v3/videos?' +
    new URLSearchParams({ part: 'contentDetails', id: ids.join(','), key });
  const d = await (await fetch(detailUrl)).json();
  const durations = new Map(
    (d.items || []).map((v) => [v.id, isoDuration(v.contentDetails?.duration)]),
  );

  return items.map(
    (i) =>
      `${i.snippet.title} | ${i.id.videoId} | ${durations.get(i.id.videoId) || '?'} | ${i.snippet.channelTitle}`,
  );
}

function run(args) {
  const r = spawnSync(YTDLP, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) {
    console.error(`yt-dlp not runnable: ${r.error.message}`);
    process.exit(1);
  }
  return r;
}

if (cmd === 'search') {
  const query = (arg1 || '').trim();
  const count = Math.min(Number(arg2) || 5, 15);
  if (!query) {
    console.error('usage: yt.mjs search "<query>" [count]');
    process.exit(2);
  }

  // Data API when a key is configured: exact counts, real durations, no scraper.
  try {
    const viaApi = await apiSearch(query, count);
    if (viaApi) {
      console.log(viaApi.join('\n') || 'no results');
      process.exit(0);
    }
  } catch (e) {
    console.error(`api search failed (${e.message}); falling back to yt-dlp`);
  }

  const r = run([
    `ytsearch${count}:${query}`,
    '--flat-playlist',
    '--no-warnings',
    '--print',
    '%(title)s | %(id)s | %(duration_string)s | %(channel)s',
  ]);
  if (r.status !== 0) {
    console.error((r.stderr || '').trim().split('\n').slice(-3).join(' '));
    process.exit(1);
  }
  const lines = (r.stdout || '').trim().split('\n').filter(Boolean);
  console.log(lines.join('\n') || 'no results');
  process.exit(0);
}

if (cmd === 'transcript') {
  const target = (arg1 || '').trim();
  const maxChars = Math.min(Number(arg2) || 12000, 40000);
  if (!target) {
    console.error('usage: yt.mjs transcript "<url-or-id>" [maxChars]');
    process.exit(2);
  }
  const url = /^[a-zA-Z0-9_-]{11}$/.test(target) ? `https://www.youtube.com/watch?v=${target}` : target;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-'));
  const r = run([
    url,
    '--skip-download',
    '--write-subs',
    '--write-auto-subs',
    '--sub-langs',
    'en,en-US,en-orig,sk',
    '--sub-format',
    'vtt',
    '-o',
    path.join(dir, '%(id)s.%(ext)s'),
    '--retries',
    '2',
    '--ignore-errors',
    '--no-warnings',
  ]);
  if (r.status !== 0) {
    console.error((r.stderr || '').trim().split('\n').slice(-3).join(' '));
    process.exit(1);
  }
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.vtt'));
  if (!files.length) {
    console.error('no subtitles available for this video');
    process.exit(3);
  }
  const text = mergeVtt(fs.readFileSync(path.join(dir, files[0]), 'utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(text.slice(0, maxChars));
  process.exit(0);
}

console.error('usage: yt.mjs <search|transcript> ...');
process.exit(2);

function mergeVtt(raw) {
  const out = [];
  let last = '';
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith('WEBVTT') || t.startsWith('Kind:') || t.startsWith('Language:')) continue;
    if (/^\d+$/.test(t)) continue;
    if (t.includes('-->')) continue;
    // Auto captions repeat rolling lines; skip exact repeats and tag noise.
    const clean = t.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!clean || clean === last) continue;
    if (/^\[.*\]$/.test(clean)) continue;
    out.push(clean);
    last = clean;
  }
  return out.join(' ').replace(/\s+/g, ' ').trim();
}
