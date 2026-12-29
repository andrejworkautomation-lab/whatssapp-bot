#!/usr/bin/env node
// One-time YouTube OAuth consent for the WhatsApp assistant.
//
//   node tools/yt-auth.mjs
//
// Starts a loopback server on 127.0.0.1:8789, prints a Google consent URL, and
// stores the refresh token in data/youtube-token.json. Re-run only if the token
// is revoked or the scopes change.
//
// Credentials: data/youtube-oauth.json  { client_id, client_secret, redirect_uri }

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DATA = path.join(ROOT, 'data');
const OAUTH_FILE = path.join(DATA, 'youtube-oauth.json');
const TOKEN_FILE = path.join(DATA, 'youtube-token.json');
const URL_FILE = path.join(DATA, 'youtube-auth-url.txt');
const PORT = 8789;

// One scope only. Google rejects `youtube` combined with previously granted
// `youtube.readonly` / `youtube.force-ssl` / `drive.file` scopes (the client is
// shared with other tools). youtube.force-ssl already covers read, upload and
// playlist changes.
const SCOPES = ['https://www.googleapis.com/auth/youtube.force-ssl'];

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

let creds;
try {
  creds = readJson(OAUTH_FILE);
} catch (e) {
  console.error(`missing ${OAUTH_FILE}: ${e.message}`);
  process.exit(2);
}
if (!creds.client_id || !creds.client_secret) {
  console.error('youtube-oauth.json needs client_id and client_secret');
  process.exit(2);
}
const redirectUri = creds.redirect_uri || `http://127.0.0.1:${PORT}/oauth2callback`;

const authUrl =
  'https://accounts.google.com/o/oauth2/v2/auth?' +
  new URLSearchParams({
    client_id: creds.client_id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
  }).toString();

fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(URL_FILE, authUrl + '\n');

console.log('Open this URL in a browser, sign in, approve:');
console.log(authUrl);
console.log('');
console.log(`Waiting for the callback on ${redirectUri} (10 min timeout)...`);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (url.pathname !== '/oauth2callback') {
    res.writeHead(404).end('not found');
    return;
  }
  const err = url.searchParams.get('error');
  const code = url.searchParams.get('code');
  if (err) {
    res.writeHead(400, { 'content-type': 'text/plain' }).end(`consent failed: ${err}`);
    console.error(`consent failed: ${err}`);
    finish(1);
    return;
  }
  if (!code) {
    res.writeHead(400, { 'content-type': 'text/plain' }).end('missing code');
    return;
  }

  try {
    const body = new URLSearchParams({
      code,
      client_id: creds.client_id,
      client_secret: creds.client_secret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    });
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error_description || json.error || `HTTP ${r.status}`);
    if (!json.refresh_token) throw new Error('no refresh_token returned; revoke access and retry');

    const token = {
      refresh_token: json.refresh_token,
      access_token: json.access_token,
      expiry: Date.now() + Number(json.expires_in || 3600) * 1000,
      scope: json.scope,
      token_type: json.token_type,
      savedAt: new Date().toISOString(),
    };
    fs.writeFileSync(TOKEN_FILE, JSON.stringify(token, null, 2));
    res
      .writeHead(200, { 'content-type': 'text/html' })
      .end('<h2>YouTube connected.</h2><p>You can close this tab and return to the bot.</p>');
    console.log(`token saved to ${TOKEN_FILE}`);
    console.log(`scopes: ${json.scope}`);
    finish(0);
  } catch (e) {
    res.writeHead(500, { 'content-type': 'text/plain' }).end(`token exchange failed: ${e.message}`);
    console.error(`token exchange failed: ${e.message}`);
    finish(1);
  }
});

function finish(code) {
  setTimeout(() => {
    server.close(() => process.exit(code));
  }, 500);
}

server.listen(PORT, '127.0.0.1', () => {
  console.log(`listening on http://127.0.0.1:${PORT}/oauth2callback`);
});

setTimeout(() => {
  console.error('timed out waiting for consent');
  finish(1);
}, 10 * 60 * 1000).unref();
