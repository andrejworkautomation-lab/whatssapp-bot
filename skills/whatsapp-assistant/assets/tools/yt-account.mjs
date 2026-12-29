#!/usr/bin/env node
// YouTube account control for the WhatsApp assistant (OAuth).
//
// Read (no approval):
//   node tools/yt-account.mjs channel
//   node tools/yt-account.mjs videos [count]
//   node tools/yt-account.mjs video <videoId>
//   node tools/yt-account.mjs playlists
//   node tools/yt-account.mjs categories
//
// Write (approval required, see below):
//   node tools/yt-account.mjs upload <file> --title "..." [--description "..."]
//        [--privacy unlisted|private|public] [--tags "a,b"] [--category 22]
//        [--thumbnail thumb.png] [--playlist PLAYLIST_ID[,ID]] [--language en]
//        [--publish-at 2026-12-01T10:00:00Z] [--license youtube|creativeCommon]
//   node tools/yt-account.mjs update <videoId> [--title ...] [--description ...]
//        [--tags "a,b"] [--privacy ...] [--category 22]
//   node tools/yt-account.mjs thumbnail <videoId> <image>
//   node tools/yt-account.mjs playlist-create "<title>" [--description "..."] [--privacy private|public|unlisted]
//   node tools/yt-account.mjs playlist-add <playlistId> <videoId>
//   node tools/yt-account.mjs delete <videoId>
//
// Write commands return PERMISSION DENIED until data/confirm.json exists with
// "youtube" in the action; bot.mjs writes it only for a turn the user confirmed.
//
// Token: data/youtube-token.json from tools/yt-auth.mjs.

import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DATA = path.join(ROOT, 'data');
const TOKEN_FILE = path.join(DATA, 'youtube-token.json');
const OAUTH_FILE = path.join(DATA, 'youtube-oauth.json');
const CONFIRM_FILE = path.join(DATA, 'confirm.json');
const CFG_FILE = path.join(ROOT, 'config.json');

const [cmd, ...rest] = process.argv.slice(2);

function die(msg, code = 1) {
  console.error(msg);
  process.exit(code);
}

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function writeJson(p, obj) {
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, p);
}

function parseFlags(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

function requireApproval(action) {
  try {
    const c = readJson(CONFIRM_FILE);
    if (!c?.until || Number(c.until) < Date.now()) return false;
    const text = String(c.action || '').toLowerCase();
    return text.includes('youtube') || text.includes(action);
  } catch {
    return false;
  }
}

function denied(action) {
  console.error(
    'PERMISSION DENIED by the safety gate. This changes the user\'s YouTube account and was not approved. ' +
      'Do not retry. Reply with exactly one line: CONFIRM NEEDED: ' +
      action,
  );
  process.exit(4);
}

// Posting policy. config.youtubePostingAutonomous = true means upload,
// thumbnail and playlist-add run without an approval token (user choice,
// 2026-11-12). Editing published content and deleting stay confirm-gated.
function cfg() {
  try {
    return readJson(CFG_FILE);
  } catch {
    return {};
  }
}
const POSTING_AUTONOMOUS = cfg().youtubePostingAutonomous === true;

function requirePostingApproval(action) {
  if (POSTING_AUTONOMOUS) return true;
  return requireApproval(action);
}

function request(method, url, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request(
      { method, hostname: u.hostname, path: u.pathname + u.search, headers },
      (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function accessToken() {
  let token;
  try {
    token = readJson(TOKEN_FILE);
  } catch (e) {
    die(`no YouTube token (${e.message}). Run: node tools/yt-auth.mjs`);
  }
  if (token.access_token && Number(token.expiry || 0) - 120000 > Date.now()) return token.access_token;

  let creds;
  try {
    creds = readJson(OAUTH_FILE);
  } catch (e) {
    die(`missing ${OAUTH_FILE}: ${e.message}`);
  }
  const body = new URLSearchParams({
    client_id: creds.client_id,
    client_secret: creds.client_secret,
    refresh_token: token.refresh_token,
    grant_type: 'refresh_token',
  }).toString();
  const r = await request('POST', 'https://oauth2.googleapis.com/token', {
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'content-length': Buffer.byteLength(body),
    },
    body,
  });
  if (r.status !== 200 || !r.json?.access_token) {
    die(`token refresh failed: ${r.json?.error_description || r.text.slice(0, 200)}`);
  }
  token.access_token = r.json.access_token;
  token.expiry = Date.now() + Number(r.json.expires_in || 3600) * 1000;
  writeJson(TOKEN_FILE, token);
  return token.access_token;
}

async function api(method, pathAndQuery, token, payload) {
  const url = `https://www.googleapis.com/youtube/v3/${pathAndQuery}`;
  const body = payload ? JSON.stringify(payload) : null;
  const r = await request(method, url, {
    headers: {
      authorization: `Bearer ${token}`,
      ...(body
        ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }
        : {}),
    },
    body,
  });
  if (r.status < 200 || r.status >= 300) {
    die(`YouTube API ${r.status}: ${r.json?.error?.message || r.text.slice(0, 300)}`);
  }
  return r.json;
}

async function channelInfo(token) {
  const j = await api('GET', 'channels?part=id,snippet,statistics&mine=true', token);
  const c = j.items?.[0];
  if (!c) die('no YouTube channel on this account');
  return c;
}

function fmtDuration(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || '');
  if (!m) return iso || '';
  const [, d, h, mi, s] = m.map((x) => Number(x || 0));
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (mi) parts.push(`${mi}m`);
  if (s) parts.push(`${s}s`);
  return parts.join(' ') || '0s';
}

function imageMime(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'application/octet-stream';
}

function videoMime(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mkv') return 'video/x-matroska';
  return 'application/octet-stream';
}

async function uploadThumbnail(videoId, file, token) {
  if (!fs.existsSync(file)) die(`thumbnail not found: ${file}`);
  const size = fs.statSync(file).size;
  const r = await request(
    'POST',
    `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`,
    {
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': imageMime(file),
        'content-length': size,
      },
      body: fs.readFileSync(file),
    },
  );
  if (r.status < 200 || r.status >= 300) {
    die(`thumbnail upload failed ${r.status}: ${r.json?.error?.message || r.text.slice(0, 300)}`);
  }
  return true;
}

async function addToPlaylist(playlistId, videoId, token) {
  return api('POST', 'playlistItems?part=snippet', token, {
    snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } },
  });
}

async function upload(file, flags, token) {
  if (!file || !fs.existsSync(file)) die(`file not found: ${file}`);
  if (!requirePostingApproval('youtube upload')) denied(`youtube upload "${path.basename(file)}"`);
  const size = fs.statSync(file).size;
  const mime = videoMime(file);
  const ext = path.extname(file).toLowerCase();

  const publishAt = flags['publish-at'] ? String(flags['publish-at']) : '';
  const privacy = String(flags.privacy || (publishAt ? 'private' : 'unlisted'));

  const meta = {
    snippet: {
      title: String(flags.title || path.basename(file, ext)).slice(0, 100),
      description: String(flags.description || ''),
      categoryId: String(flags.category || '22'),
      ...(flags.language ? { defaultLanguage: String(flags.language), defaultAudioLanguage: String(flags.language) } : {}),
      ...(flags.tags ? { tags: String(flags.tags).split(',').map((t) => t.trim()).filter(Boolean) } : {}),
    },
    status: {
      privacyStatus: privacy,
      selfDeclaredMadeForKids: false,
      ...(flags.license ? { license: String(flags.license) } : {}),
      ...(publishAt ? { publishAt } : {}),
    },
  };

  const initBody = JSON.stringify(meta);
  const init = await request(
    'POST',
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json; charset=UTF-8',
        'content-length': Buffer.byteLength(initBody),
        'x-upload-content-type': mime,
        'x-upload-content-length': String(size),
      },
      body: initBody,
    },
  );
  if (init.status !== 200 || !init.headers.location) {
    die(`upload init failed ${init.status}: ${init.json?.error?.message || init.text.slice(0, 300)}`);
  }

  const result = await new Promise((resolve, reject) => {
    const u = new URL(init.headers.location);
    const req = https.request(
      {
        method: 'PUT',
        hostname: u.hostname,
        path: u.pathname + u.search,
        headers: { 'content-type': mime, 'content-length': size },
      },
      (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode, text, json });
        });
      },
    );
    req.on('error', reject);
    fs.createReadStream(file).pipe(req);
  });

  if (result.status < 200 || result.status >= 300) {
    die(`upload failed ${result.status}: ${result.json?.error?.message || result.text.slice(0, 300)}`);
  }
  const v = result.json;
  console.log(`uploaded: ${v.id}`);
  console.log(`title: ${v.snippet?.title}`);
  console.log(`privacy: ${v.status?.privacyStatus}${v.status?.publishAt ? ` publishAt=${v.status.publishAt}` : ''}`);
  console.log(`url: https://youtu.be/${v.id}`);

  if (flags.thumbnail) {
    await uploadThumbnail(v.id, String(flags.thumbnail), token);
    console.log(`thumbnail: set from ${path.basename(String(flags.thumbnail))}`);
  }

  if (flags.playlist) {
    for (const pid of String(flags.playlist).split(',').map((s) => s.trim()).filter(Boolean)) {
      await addToPlaylist(pid, v.id, token);
      console.log(`playlist: added to ${pid}`);
    }
  }
}

async function update(videoId, flags, token) {
  if (!videoId) die('usage: update <videoId> [--title ...] [--description ...] [--tags ...] [--privacy ...] [--category 22]');
  if (!requireApproval('youtube update')) denied(`youtube update ${videoId}`);

  const current = (await api('GET', `videos?part=snippet,status&id=${encodeURIComponent(videoId)}`, token)).items?.[0];
  if (!current) die(`video not found: ${videoId}`);

  const body = {
    id: videoId,
    snippet: {
      title: current.snippet.title,
      description: current.snippet.description,
      categoryId: current.snippet.categoryId,
      tags: current.snippet.tags || [],
    },
    status: {
      privacyStatus: current.status.privacyStatus,
      embeddable: current.status.embeddable,
      license: current.status.license,
      selfDeclaredMadeForKids: current.status.selfDeclaredMadeForKids,
    },
  };

  if (flags.title) body.snippet.title = String(flags.title).slice(0, 100);
  if (flags.description !== undefined) body.snippet.description = String(flags.description);
  if (flags.tags) body.snippet.tags = String(flags.tags).split(',').map((t) => t.trim()).filter(Boolean);
  if (flags.category) body.snippet.categoryId = String(flags.category);
  if (flags.privacy) body.status.privacyStatus = String(flags.privacy);
  if (flags['publish-at']) {
    body.status.privacyStatus = 'private';
    body.status.publishAt = String(flags['publish-at']);
  }

  const r = await api('PUT', 'videos?part=snippet,status', token, body);
  console.log(`updated: ${r.id}`);
  console.log(`title: ${r.snippet?.title}`);
  console.log(`privacy: ${r.status?.privacyStatus}${r.status?.publishAt ? ` publishAt=${r.status.publishAt}` : ''}`);
}

async function main() {
  const token = await accessToken();

  if (cmd === 'channel') {
    const c = await channelInfo(token);
    console.log(`channel: ${c.snippet.title}`);
    console.log(`id: ${c.id}`);
    console.log(`subs: ${c.statistics.subscriberCount ?? 'hidden'}`);
    console.log(`videos: ${c.statistics.videoCount}`);
    console.log(`views: ${c.statistics.viewCount}`);
    return;
  }

  if (cmd === 'videos' || cmd === 'list-videos') {
    const count = Math.min(Number(rest[0]) || 10, 50);
    const c = await channelInfo(token);
    const uploads = 'UU' + c.id.slice(2);
    const j = await api(
      'GET',
      `playlistItems?part=snippet,contentDetails&maxResults=${count}&playlistId=${uploads}`,
      token,
    );
    const items = j.items || [];
    if (!items.length) {
      console.log('no uploads');
      return;
    }
    const ids = items.map((i) => i.contentDetails.videoId).join(',');
    const d = await api('GET', `videos?part=contentDetails,statistics&id=${ids}`, token);
    const byId = new Map((d.items || []).map((v) => [v.id, v]));
    for (const i of items) {
      const id = i.contentDetails.videoId;
      const v = byId.get(id) || {};
      const pub = String(i.snippet.publishedAt || '').slice(0, 10);
      console.log(
        `${i.snippet.title} | ${id} | ${pub} | ${fmtDuration(v.contentDetails?.duration)} | views ${v.statistics?.viewCount ?? '?'}`,
      );
    }
    return;
  }

  if (cmd === 'video') {
    const id = rest[0];
    if (!id) die('usage: video <videoId>');
    const v = (await api('GET', `videos?part=snippet,status,statistics,contentDetails&id=${encodeURIComponent(id)}`, token)).items?.[0];
    if (!v) die(`video not found: ${id}`);
    console.log(`title: ${v.snippet.title}`);
    console.log(`id: ${v.id}`);
    console.log(`privacy: ${v.status?.privacyStatus}${v.status?.publishAt ? ` publishAt=${v.status.publishAt}` : ''}`);
    console.log(`duration: ${fmtDuration(v.contentDetails?.duration)}`);
    console.log(`views: ${v.statistics?.viewCount ?? '?'} likes: ${v.statistics?.likeCount ?? '?'} comments: ${v.statistics?.commentCount ?? '?'}`);
    console.log(`tags: ${(v.snippet.tags || []).join(', ') || 'none'}`);
    console.log(`description: ${String(v.snippet.description || '').slice(0, 500)}`);
    return;
  }

  if (cmd === 'playlists') {
    const j = await api('GET', 'playlists?part=snippet,contentDetails&mine=true&maxResults=25', token);
    const items = j.items || [];
    if (!items.length) {
      console.log('no playlists');
      return;
    }
    for (const p of items) {
      console.log(`${p.snippet.title} | ${p.id} | ${p.contentDetails?.itemCount ?? '?'} items`);
    }
    return;
  }

  if (cmd === 'categories') {
    const j = await api('GET', 'videoCategories?part=snippet&regionCode=US', token);
    for (const c of j.items || []) console.log(`${c.id} | ${c.snippet.title}`);
    return;
  }

  if (cmd === 'upload') {
    const { flags, positional } = parseFlags(rest);
    await upload(positional[0], flags, token);
    return;
  }

  if (cmd === 'update') {
    const { flags, positional } = parseFlags(rest);
    await update(positional[0], flags, token);
    return;
  }

  if (cmd === 'thumbnail') {
    const { positional } = parseFlags(rest);
    const [videoId, file] = positional;
    if (!videoId || !file) die('usage: thumbnail <videoId> <image>');
    if (!requirePostingApproval('youtube thumbnail')) denied(`youtube thumbnail ${videoId}`);
    await uploadThumbnail(videoId, file, token);
    console.log(`thumbnail set for ${videoId}`);
    return;
  }

  if (cmd === 'playlist-create') {
    const { flags, positional } = parseFlags(rest);
    const title = positional[0];
    if (!title) die('usage: playlist-create "<title>" [--description ...] [--privacy ...]');
    if (!requireApproval('youtube playlist')) denied(`youtube playlist create "${title}"`);
    const r = await api('POST', 'playlists?part=snippet,status', token, {
      snippet: { title: String(title), description: String(flags.description || '') },
      status: { privacyStatus: String(flags.privacy || 'private') },
    });
    console.log(`playlist created: ${r.snippet?.title} | ${r.id}`);
    return;
  }

  if (cmd === 'playlist-add') {
    const { positional } = parseFlags(rest);
    const [playlistId, videoId] = positional;
    if (!playlistId || !videoId) die('usage: playlist-add <playlistId> <videoId>');
    if (!requirePostingApproval('youtube playlist add')) denied(`youtube playlist add ${videoId} to ${playlistId}`);
    const r = await addToPlaylist(playlistId, videoId, token);
    console.log(`added ${videoId} to ${playlistId} (item ${r.id})`);
    return;
  }

  if (cmd === 'delete') {
    const id = rest[0];
    if (!id) die('usage: delete <videoId>');
    if (!requireApproval('youtube delete')) denied(`youtube delete ${id}`);
    await api('DELETE', `videos?id=${encodeURIComponent(id)}`, token);
    console.log(`deleted: ${id}`);
    return;
  }

  die(
    'usage: yt-account.mjs channel | videos [count] | video <id> | playlists | categories | upload <file> [flags] | update <id> [flags] | thumbnail <id> <img> | playlist-create <title> | playlist-add <pid> <vid> | delete <id>',
    2,
  );
}

main().catch((e) => die(e?.stack || e?.message || String(e)));
