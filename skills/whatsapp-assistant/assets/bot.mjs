#!/usr/bin/env node
// Personal WhatsApp assistant.
// Receives self-chat messages, runs an OpenCode agent, replies on WhatsApp.
// Portable: only config paths differ if moved to a server.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import baileys from '@innovatorssoft/baileys';
import QRCode from 'qrcode';

const {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  Browsers,
  jidNormalizedUser,
  downloadMediaMessage,
} = baileys;

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const DATA = path.join(ROOT, 'data');
const AUTH = path.join(DATA, 'auth');
const AUTH_BACKUP = path.join(DATA, 'auth-backup');
const AUTH_REVOKED = path.join(DATA, 'auth-revoked.json');
const STATE_FILE = path.join(DATA, 'state.json');
const LOCK_FILE = path.join(DATA, 'bot.lock');
const HEARTBEAT_FILE = path.join(DATA, 'heartbeat.json');
const TASKS_FILE = path.join(DATA, 'tasks.json');
const PAIRING_FILE = path.join(DATA, 'pairing.txt');
const LOG_FILE = path.join(DATA, 'bot.log');
const CONFIRM_FILE = path.join(DATA, 'confirm.json');
const OUTBOX = path.join(DATA, 'outbox');
const OUTBOX_SENT = path.join(OUTBOX, 'sent');
const INBOX = path.join(DATA, 'inbox');
const TRANS = path.join(ROOT, 'tools', 'transcribe.mjs');

fs.mkdirSync(DATA, { recursive: true });

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.join(' ')}`;
  console.log(line);
  try {
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch {}
}

const noop = () => {};
const logger = {
  level: 'silent',
  child: () => logger,
  trace: noop,
  debug: noop,
  info: noop,
  warn: noop,
  error: noop,
  fatal: noop,
};

const state = loadState();
function loadState() {
  try {
    return { sessionId: null, processed: [], ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) };
  } catch {
    return { sessionId: null, processed: [] };
  }
}
function saveState() {
  state.processed = state.processed.slice(-800);
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  } catch (e) {
    log('state save failed', e.message);
  }
}

// ---------- heartbeat (read by watchdog.ps1) ----------
// The watchdog cannot see inside the process. A timestamp refreshed on the
// event loop is the difference between "running" and "alive": a hung bot keeps
// its PID and never writes, so the watchdog can restart it on its own.
function writeHeartbeat() {
  try {
    fs.writeFileSync(
      HEARTBEAT_FILE,
      JSON.stringify({
        pid: process.pid,
        at: Date.now(),
        connected: Boolean(myJid && sock?.ws?.isOpen),
        user: myJid || null,
      }),
    );
  } catch {}
}

// ---------- scheduled tasks / reminders ----------
// data/tasks.json is owned by tools/schedule.mjs and the agent. The bot reads
// it on every tick, so a task the agent creates fires without a restart.
function readTasks() {
  try {
    const arr = JSON.parse(fs.readFileSync(TASKS_FILE, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
function writeTasks(tasks) {
  try {
    const tmp = TASKS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(tasks, null, 2));
    fs.renameSync(tmp, TASKS_FILE);
  } catch (e) {
    log('tasks save failed', e.message);
  }
}

// ---------- single instance guard ----------
try {
  if (fs.existsSync(LOCK_FILE)) {
    const pid = Number(fs.readFileSync(LOCK_FILE, 'utf8').trim());
    if (pid && pid !== process.pid) {
      try {
        process.kill(pid, 0);
        log(`another bot instance is running (pid ${pid}); exiting`);
        process.exit(1);
      } catch {}
    }
  }
  fs.writeFileSync(LOCK_FILE, String(process.pid));
} catch (e) {
  log('lock failed', e.message);
}

// ---------- opencode cli discovery ----------
function findCli() {
  if (cfg.opencodeCli && fs.existsSync(cfg.opencodeCli)) return cfg.opencodeCli;
  const base = path.join(process.env.APPDATA || '', 'ai.opencode.desktop', 'cli');
  if (!fs.existsSync(base)) return 'opencode';
  const dirs = fs
    .readdirSync(base)
    .filter((d) => /^\d+\.\d+\.\d+/.test(d))
    .sort((a, b) => {
      const pa = a.split('.').map(Number);
      const pb = b.split('.').map(Number);
      for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
      return 0;
    })
    .reverse();
  for (const d of dirs) {
    const exe = path.join(base, d, 'opencode-cli.exe');
    if (fs.existsSync(exe)) return exe;
  }
  return 'opencode';
}
const CLI = findCli();

// ---------- youtube api key ----------
// Read once at startup and pass to the agent as YOUTUBE_API_KEY.
let youtubeKey = process.env.YOUTUBE_API_KEY || '';
if (!youtubeKey && cfg.youtubeKeyFile) {
  try {
    const raw = fs.readFileSync(cfg.youtubeKeyFile, 'utf8').trim();
    const line = raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))[0];
    if (line) youtubeKey = line.replace(/^[A-Z0-9_]+=/, '').trim();
  } catch {}
}

// ---------- time helpers (Europe/Bratislava by default) ----------
const TZ = cfg.timezone || 'Europe/Bratislava';
function localParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const out = {};
  for (const p of fmt.formatToParts(date)) out[p.type] = p.value;
  if (out.hour === '24') out.hour = '00';
  return out;
}
function inQuietHours(hour) {
  const q = cfg.quietHours;
  if (!q) return false;
  const h = Number(hour);
  if (q.startHour <= q.endHour) return h >= q.startHour && h < q.endHour;
  return h >= q.startHour || h < q.endHour;
}

// ---------- whatsapp ----------
let myJid = null;
let myLid = null;
let sock = null;
let pairingRequested = false;
let reconnectDelay = 2000;
let unlinkedCycles = 0;
let sentIds = new Set();

// The WhatsApp session lives on disk. Check it there, not only in the live
// socket: after a transient 408 the socket can report registered=false while
// creds.json on disk is perfectly valid. Wiping then destroys a working
// session and forces a re-scan.
function credsRegistered(dir) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dir, 'creds.json'), 'utf8'));
    return Boolean(c?.registered || c?.me?.id);
  } catch {
    return false;
  }
}
function hasLinkedSession() {
  return credsRegistered(AUTH);
}

// Keep a hot copy of the auth folder. A crash, a cleanup script or an aborted
// setup must never cost a re-link: the copy is restored on the next start.
function snapshotAuth() {
  if (!credsRegistered(AUTH)) return;
  try {
    const tmp = AUTH_BACKUP + '.tmp';
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    for (const f of fs.readdirSync(AUTH)) {
      const src = path.join(AUTH, f);
      if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(tmp, f));
    }
    fs.rmSync(AUTH_BACKUP, { recursive: true, force: true });
    fs.renameSync(tmp, AUTH_BACKUP);
  } catch (e) {
    log('auth backup failed', e.message);
  }
}

// Restore only when the live session is missing or unregistered AND WhatsApp
// has not actually revoked the device. A real 401 leaves a flag, so a dead
// session cannot bounce between restore and logout.
function restoreAuth() {
  if (credsRegistered(AUTH)) return false;
  if (fs.existsSync(AUTH_REVOKED)) return false;
  if (!credsRegistered(AUTH_BACKUP)) return false;
  try {
    fs.mkdirSync(AUTH, { recursive: true });
    for (const f of fs.readdirSync(AUTH_BACKUP)) {
      const src = path.join(AUTH_BACKUP, f);
      if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(AUTH, f));
    }
    log('auth restored from data/auth-backup');
    return true;
  } catch (e) {
    log('auth restore failed', e.message);
    return false;
  }
}
let snapshotTimer = null;
// Guards against the bot re-reading its own replies in the self-chat.
const recentSent = new Map();
function rememberSent(text) {
  recentSent.set(text.trim(), Date.now() + 120000);
}
function wasSentByBot(text) {
  const key = text.trim();
  const exp = recentSent.get(key);
  if (exp && exp > Date.now()) {
    recentSent.delete(key);
    return true;
  }
  if (exp) recentSent.delete(key);
  return false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function randomPairingCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 8; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

async function start() {
  // A crash mid-confirmation must not leave the gate open.
  clearApproval();
  restoreAuth();
  if (!snapshotTimer) {
    snapshotTimer = setInterval(snapshotAuth, 300000);
    snapshotTimer.unref?.();
  }
  const { state: authState, saveCreds } = await useMultiFileAuthState(AUTH);

  sock = makeWASocket({
    auth: authState,
    browser: Browsers.windows('Chrome'),
    syncFullHistory: false,
    markOnlineOnConnect: false,
    printQRInTerminal: false,
    defaultQueryTimeoutMs: undefined,
    logger,
  });

  sock.ev.on('creds.update', () => {
    void Promise.resolve(saveCreds()).then(snapshotAuth);
  });
  sock.ev.on('connection.update', (update) => void onConnectionUpdate(update));
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (cfg.debugMessages) log(`upsert type=${type} count=${messages?.length ?? 0}`);
    for (const m of messages ?? []) onIncoming(m);
  });
}

async function onConnectionUpdate(update) {
  const { connection, lastDisconnect, qr } = update;

  if (qr && !cfg.pairingNumber) {
    try {
      const png = path.join(DATA, `qr-${Date.now()}.png`);
      await QRCode.toFile(png, qr, { width: 720, margin: 2 });
      fs.copyFileSync(png, path.join(DATA, 'qr-current.png'));
      for (const f of fs.readdirSync(DATA)) {
        if (/^qr-\d+\.png$/.test(f) && path.join(DATA, f) !== png) {
          try {
            fs.rmSync(path.join(DATA, f));
          } catch {}
        }
      }
      fs.writeFileSync(path.join(DATA, 'qr-latest.txt'), png);
      log('QR written to ' + png);
    } catch (e) {
      log('QR write failed', e.message);
    }
  }

  const registered = sock?.authState?.creds?.registered;
  if (connection === 'connecting' && cfg.pairingNumber && !registered && !pairingRequested) {
    pairingRequested = true;
    const code = randomPairingCode();
    for (let i = 0; i < 40; i++) {
      try {
        if (sock?.ws?.isOpen) {
          const got = await sock.requestPairingCode(cfg.pairingNumber, code);
          fs.writeFileSync(PAIRING_FILE, String(got));
          log(`PAIRING CODE: ${got} (enter it in WhatsApp > Linked devices > Link with phone number)`);
          break;
        }
      } catch (e) {
        log('pairing attempt failed:', e?.message || String(e));
      }
      await sleep(500);
    }
  }

  if (connection === 'open') {
    pairingRequested = false;
    reconnectDelay = 2000;
    unlinkedCycles = 0;
    try {
      fs.rmSync(PAIRING_FILE, { force: true });
    } catch {}
    myJid = jidNormalizedUser(sock.user.id);
    myLid = sock.user.lid ? jidNormalizedUser(sock.user.lid) : null;
    log('CONNECTED as ' + myJid + (myLid ? ' lid=' + myLid : ' no-lid') + ' user=' + JSON.stringify({ id: sock.user.id, lid: sock.user.lid, name: sock.user.name }));
    snapshotAuth();
    try {
      fs.rmSync(AUTH_REVOKED, { force: true });
    } catch {}
    startScheduler();
    void announceOnline();
    return;
  }

  if (connection === 'close') {
    const code = lastDisconnect?.error?.output?.statusCode;
    const reason = lastDisconnect?.error?.message || String(code ?? '');
    log('connection closed:', reason, 'code', code);

    if (code === DisconnectReason.restartRequired) {
      log('restart required (normal after pairing)');
      setTimeout(() => void start().catch((e) => log('restart failed', e.message)), 1000);
      return;
    }

    // A session on disk outranks the in-memory flag: after a transient 408 the
    // socket can report registered=false while creds.json is still valid.
    const linked = hasLinkedSession();

    // Only a real logout revokes the session. 408 / 428 / 515 are network or
    // protocol hiccups and must NEVER delete auth.
    if (code === DisconnectReason.loggedOut) {
      // Keep the dead session for forensics instead of deleting it, and write a
      // flag so restoreAuth() does not resurrect a session WhatsApp revoked.
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      try {
        fs.renameSync(AUTH, path.join(DATA, `auth-revoked-${stamp}`));
      } catch {
        try {
          fs.rmSync(AUTH, { recursive: true, force: true });
        } catch {}
      }
      try {
        fs.writeFileSync(AUTH_REVOKED, JSON.stringify({ at: new Date().toISOString(), code }));
      } catch {}
      pairingRequested = false;
      log('SESSION REVOKED (401). WhatsApp logged this device out, so a re-link is required: scan the QR at http://127.0.0.1:8788/qr.html');
      setTimeout(() => void start().catch((e) => log('restart failed', e.message)), 3000);
      return;
    }

    if (code === DisconnectReason.connectionReplaced) {
      log('connection replaced by another session - stopping to avoid a tug of war');
      process.exit(3);
    }

    if (!linked) {
      // Never linked, or the session was revoked earlier. Keep a QR available,
      // but slow the churn down instead of burning a loop every 20 seconds.
      unlinkedCycles += 1;
      pairingRequested = false;
      const wait = Math.min(30000, 2000 * unlinkedCycles);
      log(`waiting for a QR scan (no linked session) - retry in ${Math.round(wait / 1000)}s`);
      setTimeout(() => void start().catch((e) => log('restart failed', e.message)), wait);
      return;
    }

    // Transient drop with a valid session: back off, keep the session.
    const wait = reconnectDelay;
    reconnectDelay = Math.min(60000, reconnectDelay * 2);
    log(`reconnecting in ${Math.round(wait / 1000)}s (session kept)`);
    setTimeout(() => void start().catch((e) => log('restart failed', e.message)), wait);
  }
}

// ---------- message handling ----------
const queue = [];
let running = false;

function onIncoming(m) {
  const jid = m.key?.remoteJid;
  if (cfg.debugMessages) {
    log(
      `msg id=${m.key?.id} fromMe=${m.key?.fromMe} jid=${jid} selfJid=${myJid} text=${JSON.stringify(extractText(m.message || {}).slice(0, 60))}`,
    );
  }
  if (!jid) return;
  if (!m.message) return;
  if (!m.key.fromMe) return; // only messages sent from your own account

  const normalized = jidNormalizedUser(jid);
  if (!myJid) return;

  // WhatsApp now addresses the self-chat with a LID (e.g. 3088...@lid) instead of
  // the phone-number JID. The PN shows up as remoteJidAlt on those messages.
  const alt = m.key?.remoteJidAlt ? jidNormalizedUser(m.key.remoteJidAlt) : null;
  const isSelfChat = normalized === myJid || alt === myJid || (myLid && normalized === myLid);
  if (cfg.debugMessages) log(`  self-chat=${isSelfChat} alt=${alt}`);
  if (!isSelfChat) return; // self-chat only

  if (sentIds.has(m.key.id)) return;
  if (state.processed.includes(m.key.id)) return;

  const ts = Number(m.messageTimestamp || 0) * 1000;
  if (ts && Date.now() - ts > cfg.ignoreOlderThanMinutes * 60 * 1000) return;

  // Voice notes: transcribe first, then answer the content.
  if (m.message.audioMessage) {
    state.processed.push(m.key.id);
    saveState();
    void (async () => {
      const text = await transcribeVoice(m);
      queue.push({ jid, text, id: m.key.id });
      void pump();
    })();
    return;
  }

  // Images, videos and documents: save the file and pass its path to the agent,
  // so it can post to Instagram or act on the content.
  const media = m.message.imageMessage || m.message.videoMessage || m.message.documentMessage;
  if (media) {
    state.processed.push(m.key.id);
    saveState();
    void (async () => {
      const saved = await saveIncomingMedia(m, media);
      const caption = (media.caption || '').trim();
      const text = saved
        ? `[media saved] ${saved.kind} path=${saved.file}${caption ? `\ncaption: ${caption}` : ''}`
        : `[media could not be saved]${caption ? `\ncaption: ${caption}` : ''}`;
      queue.push({ jid, text, id: m.key.id });
      void pump();
    })();
    return;
  }

  const text = extractText(m.message);
  if (!text) return;
  if (wasSentByBot(text)) return;

  state.processed.push(m.key.id);
  saveState();
  queue.push({ jid, text, id: m.key.id });
  void pump();
}

function extractText(message) {
  const m = message;
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ''
  ).trim();
}

async function pump() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const item = queue.shift();
      await handle(item);
    }
  } finally {
    running = false;
  }
}

async function handle({ jid, text, proactive }) {
  log((proactive ? 'briefing:' : 'user:'), text.slice(0, 200).replace(/\n/g, ' '));

  // ---- confirmation gate ----
  // A risky action is refused by mcp-gate.mjs until a short-lived approval file
  // exists. Only the user's own update message can create it.
  const pending = state.pending;
  const normalized = text.trim().toLowerCase();
  const isYes = /^(confirm\b|yes\b|y$|ok$|okay$|do it$)/.test(normalized);
  const isNo = /^(no\b|cancel\b|stop\b|never ?mind$)/.test(normalized);
  const pendingFresh = pending && Date.now() - Number(pending.at || 0) < 15 * 60 * 1000;

  let approved = null;
  if (pendingFresh && isYes) approved = pending;
  if (pendingFresh && isNo) {
    state.pending = null;
    saveState();
    log('pending action cancelled by user');
  }

  const prompt = approved
    ? `The user approved this exact action. Carry it out now, then report the result in one short paragraph.\nAPPROVED ACTION: ${approved.action}\n\nUser message: ${text}`
    : text;

  if (approved) writeApproval(approved.action);

  const typing = startTyping(jid);
  let ackTimer = null;
  if (cfg.ackText) {
    ackTimer = setTimeout(() => {
      void sendText(jid, cfg.ackText);
    }, Number(cfg.ackAfterMs || 12000));
  }

  const result = await runAgent(prompt);

  if (ackTimer) clearTimeout(ackTimer);
  if (typing) clearInterval(typing);
  if (approved) clearApproval();
  try {
    await sock.sendPresenceUpdate('paused', jid);
  } catch {}

  let reply;
  if (!result.ok) {
    reply = `⚠️ Agent error: ${result.error}`;
  } else if (!result.text) {
    reply = '⚠️ Agent returned no text.';
  } else {
    reply = (cfg.replyPrefix || '') + result.text;
  }

  // Remember a pending risky action so the next "yes" can authorise it.
  const asked = result.ok && /CONFIRM NEEDED:\s*(.+)/i.exec(result.text || '');
  if (asked) {
    state.pending = { action: asked[1].split('\n')[0].trim(), at: Date.now() };
    saveState();
    log('pending confirm:', state.pending.action.slice(0, 160));
  } else if (approved) {
    state.pending = null;
    saveState();
    log('approved action completed');
  }

  for (const chunk of chunkText(reply, cfg.maxReplyChars)) {
    const delivered = await sendText(jid, chunk);
    if (!delivered) break;
  }
  log('replied:', reply.slice(0, 200).replace(/\n/g, ' '));
}

async function sendText(jid, text) {
  for (const target of [jid, myJid].filter(Boolean)) {
    try {
      rememberSent(text);
      if (cfg.ackText && text === cfg.ackText) {
        const sent = await sock.sendMessage(target, { text });
        if (sent?.key?.id) sentIds.add(sent.key.id);
        return true;
      }
      const sent = await sock.sendMessage(target, { text });
      if (sent?.key?.id) sentIds.add(sent.key.id);
      return true;
    } catch (e) {
      log('send failed to', target, e.message);
    }
  }
  return false;
}

function startTyping(jid) {
  if (!cfg.typingIndicator) return null;
  const tick = () => {
    try {
      void sock.sendPresenceUpdate('composing', jid);
    } catch {}
  };
  tick();
  return setInterval(tick, 5000);
}

function writeApproval(action) {
  try {
    fs.writeFileSync(
      CONFIRM_FILE,
      JSON.stringify({ until: Date.now() + 180000, action: String(action).slice(0, 300) }),
    );
    log('approval token written (3 min)');
  } catch (e) {
    log('approval write failed', e.message);
  }
}

function clearApproval() {
  try {
    fs.rmSync(CONFIRM_FILE, { force: true });
  } catch {}
}

// ---- outbox: the agent drops files here, the bot sends them to the chat ----
function startOutbox() {
  fs.mkdirSync(OUTBOX_SENT, { recursive: true });
  setInterval(() => void flushOutbox(), 2000);
}

async function flushOutbox() {
  if (!sock || !myJid) return;
  let entries = [];
  try {
    entries = fs.readdirSync(OUTBOX, { withFileTypes: true }).filter((e) => e.isFile());
  } catch {
    return;
  }
  for (const e of entries) {
    const file = path.join(OUTBOX, e.name);
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      continue;
    }
    // Give the writer time to finish the file.
    if (Date.now() - st.mtimeMs < 1500) continue;
    const ext = path.extname(e.name).toLowerCase();
    try {
      if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
        await sock.sendMessage(myJid, { image: { url: file }, caption: '' });
      } else if (['.pdf', '.txt', '.csv', '.md'].includes(ext)) {
        const mime = { '.pdf': 'application/pdf', '.csv': 'text/csv' }[ext] || 'text/plain';
        await sock.sendMessage(myJid, { document: { url: file }, fileName: e.name, mimetype: mime });
      } else {
        continue;
      }
      fs.renameSync(file, path.join(OUTBOX_SENT, `${Date.now()}-${e.name}`));
      log('outbox sent', e.name);
    } catch (err) {
      log('outbox send failed', e.name, err.message);
    }
  }
}

// ---- incoming media: keep the file so the agent can post or inspect it ----
const MEDIA_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'application/pdf': '.pdf',
};

async function saveIncomingMedia(m, media) {
  fs.mkdirSync(INBOX, { recursive: true });
  const kind = m.message.imageMessage ? 'image' : m.message.videoMessage ? 'video' : 'document';
  let ext = '.bin';
  if (kind === 'image') ext = '.jpg';
  else if (kind === 'video') ext = '.mp4';
  else if (media.fileName && path.extname(media.fileName)) ext = path.extname(media.fileName).toLowerCase();
  else if (MEDIA_EXT[media.mimetype]) ext = MEDIA_EXT[media.mimetype];

  const file = path.join(INBOX, `${Date.now()}-${kind}${ext}`);
  try {
    const buffer = await downloadMediaMessage(m, 'buffer', {}, {
      logger,
      reuploadRequest: sock.updateMediaMessage,
    });
    fs.writeFileSync(file, buffer);
    log('media saved', kind, Math.round(buffer.length / 1024) + 'KB');
    void cleanInbox();
    return { kind, file };
  } catch (e) {
    log('media download failed', e.message);
    return null;
  }
}

function cleanInbox() {
  try {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const entry of fs.readdirSync(INBOX, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const full = path.join(INBOX, entry.name);
      try {
        if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { force: true });
      } catch {}
    }
  } catch {}
}

// ---- voice notes: offline whisper via tools/transcribe.mjs ----
async function transcribeVoice(m) {
  const file = path.join(DATA, `voice-${m.key.id}.ogg`);
  try {
    const buffer = await downloadMediaMessage(m, 'buffer', {}, {
      logger,
      reuploadRequest: sock.updateMediaMessage,
    });
    fs.writeFileSync(file, buffer);
    log('voice note downloaded', Math.round(buffer.length / 1024) + 'KB');
    const result = await runProcess(
      process.execPath,
      [TRANS, file, cfg.voiceLanguage || ''],
      Number(cfg.voiceTimeoutMs || 180000),
    );
    const text = (result.stdout || '').trim();
    if (!text) throw new Error((result.stderr || 'no speech detected').trim().slice(0, 200));
    log('voice transcribed:', text.slice(0, 120));
    return `[voice note] ${text}`;
  } catch (e) {
    log('voice transcription failed', e.message);
    return '[voice note could not be transcribed. Ask the user to type it.]';
  } finally {
    try {
      fs.rmSync(file, { force: true });
    } catch {}
  }
}

function runProcess(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      resolve({ stdout, stderr: `${stderr} timed out after ${timeoutMs}ms` });
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: e.message });
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve({ stdout, stderr });
    });
  });
}

function chunkText(text, max) {
  if (text.length <= max) return [text];
  const chunks = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

// ---------- scheduled briefings ----------
let schedulerStarted = false;

// One short ping after connecting so the user knows the bot is reachable.
// Throttled to once per 10 minutes so reconnect loops don't spam the chat.
// A longer gap (crash, watchdog restart, sleep, reboot) is reported as a
// recovery message instead, so the user knows the bot healed itself.
async function announceOnline() {
  const last = Number(state.lastConnectedAt || 0);
  state.lastConnectedAt = Date.now();
  saveState();
  const gap = last ? Date.now() - last : 0;
  const recovered = gap > 10 * 60 * 1000;

  let text = '';
  if (recovered) {
    text = cfg.recoveryText || 'Back online. Anything I missed?';
  } else if (cfg.startupPing) {
    const lastPing = Number(state.lastPingAt || 0);
    if (Date.now() - lastPing >= 10 * 60 * 1000) {
      text = cfg.startupPing;
      state.lastPingAt = Date.now();
      saveState();
    }
  }
  if (!text) return;

  try {
    rememberSent(text);
    const sent = await sock.sendMessage(myJid, { text });
    if (sent?.key?.id) sentIds.add(sent.key.id);
    log(recovered ? 'recovery message sent' : 'startup ping sent');
  } catch (e) {
    log('online message failed', e.message);
  }
}

function startScheduler() {
  if (schedulerStarted) return;
  schedulerStarted = true;
  const list = (cfg.briefings || []).filter((b) => b && b.time && b.prompt);
  log(
    'scheduler active: ' +
      list.map((b) => `${b.id}@${b.time}`).join(', ') +
      (list.length ? ' ' : '') +
      `tasks=${readTasks().length} (${TZ})`,
  );
  setInterval(checkSchedule, 20000);
  setTimeout(checkSchedule, 4000);
}

function checkSchedule() {
  if (!sock || !myJid || !sock.user) return;
  if (running || queue.length) return; // never collide with a live reply
  const p = localParts();
  const hhmm = `${p.hour}:${p.minute}`;
  const day = `${p.year}-${p.month}-${p.day}`;
  state.briefings = state.briefings || {};

  for (const b of cfg.briefings || []) {
    if (!b || !b.time || !b.prompt) continue;
    if (state.briefings[b.id] === day) continue;
    if (b.time !== hhmm) continue;
    if (inQuietHours(p.hour)) {
      log(`briefing ${b.id} skipped: quiet hours`);
      continue;
    }
    state.briefings[b.id] = day;
    saveState();
    log('briefing fired:', b.id);
    queue.push({ jid: myJid, text: b.prompt, proactive: true });
    void pump();
    return;
  }

  // Agent-created reminders and background jobs.
  const tasks = readTasks();
  if (!tasks.length) return;
  const now = Date.now();
  let changed = false;
  const keep = [];

  for (const t of tasks) {
    if (!t || !t.prompt || t.enabled === false) {
      keep.push(t);
      continue;
    }
    const quiet = inQuietHours(p.hour) && !t.ignoreQuietHours;

    if (t.at) {
      // One-shot reminder: fires once, then is dropped from the file.
      const at = typeof t.at === 'number' ? t.at : Date.parse(t.at);
      if (!Number.isFinite(at) || now < at) {
        keep.push(t);
        continue;
      }
      if (quiet) {
        keep.push(t);
        continue;
      }
      log('task fired:', t.id || '(reminder)', t.prompt.slice(0, 80));
      queue.push({ jid: myJid, text: `[scheduled] ${t.prompt}`, proactive: true });
      void pump();
      changed = true;
      continue;
    }

    if (t.time) {
      if (t.lastDay === day || t.time !== hhmm || quiet) {
        keep.push(t);
        continue;
      }
      t.lastDay = day;
      t.lastRun = now;
      keep.push(t);
      changed = true;
      log('task fired:', t.id, t.prompt.slice(0, 80));
      queue.push({ jid: myJid, text: `[scheduled] ${t.prompt}`, proactive: true });
      void pump();
      break;
    }

    if (t.everyMinutes) {
      const due = !t.lastRun || now - Number(t.lastRun) >= Number(t.everyMinutes) * 60000;
      if (!due || quiet) {
        keep.push(t);
        continue;
      }
      t.lastRun = now;
      keep.push(t);
      changed = true;
      log('task fired:', t.id, t.prompt.slice(0, 80));
      queue.push({ jid: myJid, text: `[scheduled] ${t.prompt}`, proactive: true });
      void pump();
      break;
    }

    keep.push(t);
  }

  if (changed) writeTasks(keep);
}

// ---------- agent ----------
function runAgent(text) {
  return new Promise((resolve) => {
    // v2.2.6 CLI has no --dir; the working directory selects the project.
    // --standalone: the shared background service can hang after a CLI upgrade
    // (run then blocks with zero output). A private server per turn is reliable.
    const args = ['run', '--format', 'json', '--model', cfg.model, '--auto', '--standalone'];
    if (state.sessionId) args.push('--session', state.sessionId);
    args.push(text);

    log('agent start', args.join(' ').slice(0, 300));
    const child = spawn(CLI, args, {
      cwd: cfg.agentDir,
      windowsHide: true,
      // Critical: an open stdin pipe makes the v2.2.6 CLI block forever.
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, OPENCODE_DISABLE_AUTOUPDATE: '1', ...(youtubeKey ? { YOUTUBE_API_KEY: youtubeKey } : {}) },
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish({ ok: false, error: `timed out after ${Math.round(cfg.agentTimeoutMs / 1000)}s` });
    }, cfg.agentTimeoutMs);

    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('error', (e) => finish({ ok: false, error: e.message }));
    child.on('close', (code) => {
      const parsed = parseAgentOutput(stdout);
      if (parsed.sessionId && parsed.sessionId !== state.sessionId) {
        state.sessionId = parsed.sessionId;
        saveState();
      }
      if (parsed.text) return finish({ ok: true, text: parsed.text });
      const err = stderr.trim().split('\n').slice(-3).join(' ').slice(0, 500);
      return finish({ ok: false, error: err || `exit code ${code}` });
    });
  });
}

function parseAgentOutput(stdout) {
  const byMessage = new Map();
  let sessionId = null;

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let ev;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (ev.sessionID) sessionId = ev.sessionID;
    if (ev.type === 'text' && ev.part?.text) {
      const mid = ev.part.messageID || 'unknown';
      byMessage.set(mid, (byMessage.get(mid) || '') + ev.part.text);
    }
  }

  let text = '';
  for (const value of byMessage.values()) text = value;
  return { sessionId, text: text.trim() };
}

// ---------- shutdown ----------
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
function shutdown() {
  log('shutting down');
  try {
    fs.rmSync(LOCK_FILE, { force: true });
  } catch {}
  process.exit(0);
}

start().catch((e) => {
  log('fatal:', e?.stack || e?.message || String(e));
  process.exit(1);
});

setInterval(writeHeartbeat, 30000).unref();
writeHeartbeat();
startOutbox();
