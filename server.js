'use strict';
// EmberChat server: HTTP static files + WebSocket (built with Node built-ins only — nothing to install).
// Run: node server.js   •   Deploy server.js + public/ to Render/Railway/Fly/VPS for a public https:// link
// that works on other devices / other WiFis. Data persists to data.json locally (resets on ephemeral hosts).
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_FILE = path.join(__dirname, 'data.json');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };

// ---------------- state ----------------
let clientSeq = 0, serverSeq = 0, channelSeq = 0, groupSeq = 0, msgSeq = 0;
const clients = new Set();
const clientsByUid = new Map();
const profiles = new Map();   // lowerUsername -> profile
const servers = new Map();    // id -> {id,name,emoji,color,owner,members:Set,channels:[{id,name,topic}],history:Map channelId->[]}
const groups = new Map();     // id -> {id,name,members:Set,history:[]}
const dmHistory = new Map();  // "a|b" sorted lower -> []
const friends = new Map();    // lower -> Set(lower)
const pending = new Set();    // "fromLower|toLower"
const ADMIN_USERS = new Set(['sho']); // owner accounts (case-insensitive) — mod powers live here, server-enforced
const banned = new Set();     // lower usernames banned from logging in
const bannedIPs = new Set();  // normalized IPs banned from connecting at all (HTTP + WebSocket + login)
const audit = [];             // recent owner mod actions {ts,actor,action,target,detail} (admin-only visibility)
const timeouts = new Map();   // lower -> expiresAt ms (muted: cannot send messages)
const isAdminLower = (lower) => ADMIN_USERS.has(lower);
const DECORATIONS = ['none', 'gold', 'rainbow', 'fire', 'ice', 'sparkles', 'hearts', 'crown'];
const BANNERS = ['none', 'galaxy', 'sunset', 'ocean', 'purple', 'forest', 'mono'];
const STATUSES = ['online', 'idle', 'dnd', 'offline'];

function defaultProfile(username) {
  return { username, displayName: username, bio: '', status: 'online', customStatus: '', createdAt: Date.now(), avatar: null, decoration: 'none', banner: 'none', theme: 'galaxy', color: Math.floor(Math.random() * 360), pwSalt: null, pwHash: null, lastIp: null };
}
// ---- password accounts (PBKDF2, Node built-in crypto; hashes never leave the server) ----
const sessions = new Map(); // token -> {u: lowerUsername, exp}
function hashPw(pw, salt) { return crypto.pbkdf2Sync(pw, salt, 120000, 32, 'sha256').toString('hex'); }
function setPassword(p, pw) { p.pwSalt = crypto.randomBytes(16).toString('hex'); p.pwHash = hashPw(pw, p.pwSalt); }
function verifyPw(p, pw) {
  if (!p || !p.pwHash || !p.pwSalt || typeof pw !== 'string') return false;
  const h = Buffer.from(hashPw(pw, p.pwSalt), 'hex'), o = Buffer.from(p.pwHash, 'hex');
  return h.length === o.length && crypto.timingSafeEqual(h, o);
}
// Sessions are stored HASHED (sha256 of the token) and persisted in data.json,
// so a server restart / spin-down does NOT log everyone out — devices stay signed in.
const tokenHash = (t) => crypto.createHash('sha256').update(String(t || '')).digest('hex');
function makeSession(lower) { const t = crypto.randomBytes(32).toString('hex'); sessions.set(tokenHash(t), { u: lower, exp: Date.now() + 30 * 24 * 3600e3 }); return t; }
function sessionUser(token) {
  if (!token) return null;
  const h = tokenHash(token), s = sessions.get(h);
  if (!s) return null;
  if (s.exp < Date.now()) { sessions.delete(h); return null; }
  return s.u;
}
function revokeUserSessions(lower) { for (const [h, s] of sessions) if (s.u === lower) sessions.delete(h); }
const loginAttempts = new Map();
function rateLimited(key) { const now = Date.now(), a = (loginAttempts.get(key) || []).filter(t => now - t < 60000); loginAttempts.set(key, a); return a.length >= 8; }
function noteFail(key) { const a = loginAttempts.get(key) || []; a.push(Date.now()); loginAttempts.set(key, a); }
function getProfile(lower) { return profiles.get(lower); }
function ensureProfile(username) {
  const lower = username.toLowerCase();
  if (!profiles.has(lower)) profiles.set(lower, defaultProfile(username));
  return profiles.get(lower);
}
function applyData(d) {
  d = d || {};
  try {
    for (const p of d.profiles || []) profiles.set(p.username.toLowerCase(), { ...defaultProfile(p.username), ...p });
    for (const f of d.friends || []) { // [a,b] pairs
      if (!friends.has(f[0])) friends.set(f[0], new Set());
      if (!friends.has(f[1])) friends.set(f[1], new Set());
      friends.get(f[0]).add(f[1]); friends.get(f[1]).add(f[0]);
    }
    for (const p of d.pending || []) pending.add(p);
    for (const b of d.banned || []) banned.add(String(b).toLowerCase());
    for (const ip of d.bannedIPs || []) bannedIPs.add(String(ip));
    for (const [u, exp] of Object.entries(d.timeouts || {})) if (+exp > Date.now()) timeouts.set(u.toLowerCase(), +exp);
    for (const s of d.sessions || []) if (s && s.h && s.u && +s.exp > Date.now()) sessions.set(s.h, { u: s.u, exp: +s.exp });
    for (const a of d.audit || []) if (a && a.action) audit.push(a);
    audit.splice(0, Math.max(0, audit.length - 200));
    for (const p of profiles.values()) if (!p.createdAt) p.createdAt = Date.now();
    for (const s of d.servers || []) {
      msgSeq = Math.max(msgSeq, s._msgSeq || 0);
      const hist = new Map();
      for (const [cid, msgs] of Object.entries(s.history || {})) hist.set(cid, Array.isArray(msgs) ? msgs : []);
      const chans = s.channels || [];
      for (const ch of chans) if (!hist.has(ch.id)) hist.set(ch.id, []);
      servers.set(s.id, { id: s.id, name: s.name, emoji: s.emoji, color: s.color, owner: s.owner, members: new Set(s.members || []), channels: chans, history: hist });
    }
    for (const g of d.groups || []) groups.set(g.id, { id: g.id, name: g.name, members: new Set(g.members || []), history: Array.isArray(g.history) ? g.history : [] });
    for (const [key, hist] of Object.entries(d.dmHistory || {})) dmHistory.set(key, Array.isArray(hist) ? hist : []);
    serverSeq = d.serverSeq || 0; channelSeq = d.channelSeq || 0; groupSeq = d.groupSeq || 0; msgSeq = d.msgSeq || msgSeq;
    // derive seq counters from loaded ids too (in case data.json was hand-edited)
    for (const id of servers.keys()) { const m = /^s(\d+)$/.exec(id); if (m) serverSeq = Math.max(serverSeq, +m[1]); }
    for (const s of servers.values()) for (const ch of s.channels) { const m = /^c(\d+)$/.exec(ch.id); if (m) channelSeq = Math.max(channelSeq, +m[1]); }
    for (const id of groups.keys()) { const m = /^g(\d+)$/.exec(id); if (m) groupSeq = Math.max(groupSeq, +m[1]); }
  } catch { /* first run */ }
  if (!servers.has('home')) {
    const g = { id: 'c' + (++channelSeq), name: 'general', topic: 'Welcome!' };
    const a = { id: 'c' + (++channelSeq), name: 'announcements', topic: '' };
    servers.set('home', { id: 'home', name: 'Global Chat', emoji: '🌐', color: '#8b5cf6', owner: 'system', members: new Set(), channels: [g, a], history: new Map([[g.id, []], [a.id, []]]) });
  }
  // Permanent home server: rename/migrate older saved copies (e.g. ex-"Galaxy HQ") and keep the role.
  const homeS = servers.get('home');
  if (homeS && (homeS.name !== 'Global Chat' || homeS.emoji !== '🌐')) {
    homeS.name = 'Global Chat'; homeS.emoji = '🌐';
    scheduleSave();
  }
}
function buildState() {
  return {
    profiles: [...profiles.values()], pending: [...pending],
    banned: [...banned], bannedIPs: [...bannedIPs], timeouts: Object.fromEntries(timeouts),
    sessions: [...sessions.entries()].filter(([, s]) => s.exp > Date.now()).map(([h, s]) => ({ h, u: s.u, exp: s.exp })),
    audit: audit.slice(-200),
    friends: [...friends.entries()].flatMap(([a, set]) => [...set].filter(b => a < b).map(b => [a, b])),
    servers: [...servers.values()].map(s => ({ id: s.id, name: s.name, emoji: s.emoji, color: s.color, owner: s.owner, members: [...s.members], channels: s.channels, history: Object.fromEntries(s.history) })),
    groups: [...groups.values()].map(g => ({ id: g.id, name: g.name, members: [...g.members], history: g.history })),
    dmHistory: Object.fromEntries(dmHistory),
    serverSeq, channelSeq, groupSeq, msgSeq,
  };
}
// ---- durable storage: Postgres (DATABASE_URL) if configured, else data.json on disk ----
// Render's free disk is wiped on every redeploy — a database (e.g. free Neon Postgres) survives redeploys.
let pgPool = null;
if (process.env.DATABASE_URL) {
  try {
    const { Pool } = require('pg');
    pgPool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === '0' ? false : { rejectUnauthorized: false }, max: 4 });
    pgPool.on('error', (e) => console.error('[db] pool error:', e.message));
    console.log('[db] DATABASE_URL detected — using Postgres for persistent storage');
  } catch (e) {
    console.error('[db] pg unavailable, falling back to data.json:', e.message);
    pgPool = null;
  }
}
async function initState() {
  let d = null;
  if (pgPool) {
    try {
      await pgPool.query('CREATE TABLE IF NOT EXISTS ember_state (id int PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())');
      const r = await pgPool.query('SELECT data FROM ember_state WHERE id = 1');
      if (r.rows[0]?.data) d = r.rows[0].data;
    } catch (e) { console.error('[db] load failed, using data.json:', e.message); }
  }
  if (!d) { try { d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch {} }
  applyData(d || {});
  if (pgPool && d) scheduleSave(); // make sure the DB copy exists
}
let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    let blob = '';
    try { blob = JSON.stringify(buildState()); fs.writeFile(DATA_FILE, blob, () => {}); } catch {}
    if (pgPool && blob) {
      try { await pgPool.query('INSERT INTO ember_state (id, data, updated_at) VALUES (1, $1::jsonb, now()) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()', [blob]); }
      catch (e) { console.error('[db] save failed:', e.message); }
    }
  }, 700);
}

// ---------------- helpers ----------------
const clean = (s, max) => typeof s === 'string' ? [...s.trim()].slice(0, max).join('') : '';
const validUsername = (s) => /^[A-Za-z0-9 _.-]{2,24}$/.test(s);
const slug = (s) => clean(s, 32).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'channel';
const dmKey = (a, b) => [a.toLowerCase(), b.toLowerCase()].sort().join('|');
const newMsg = (from, text, image, replyTo) => ({ id: 'm' + (++msgSeq), from, text: text.slice(0, 2000), ts: Date.now(), ...(image ? { image } : {}), ...(replyTo ? { replyTo } : {}) });
function cleanReply(r) {
  if (!r || typeof r !== 'object') return null;
  const id = clean(r.id, 24), from = clean(r.from, 24), text = clean(r.text, 160);
  return id && from ? { id, from, text } : null;
}
function recordAudit(actor, action, target, detail) {
  audit.push({ ts: Date.now(), actor, action, target: target || '', detail: detail || '' });
  if (audit.length > 200) audit.splice(0, audit.length - 200);
}
function validImage(img) {
  if (typeof img !== 'string') return false;
  if (/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/.test(img)) return img.length < 2500000;
  try {
    const u = new URL(img);
    if (u.protocol !== 'https:') return false;
    const okHost = /(^|\.)giphy\.com$|(^|\.)tenor\.com$|(^|\.)wikimedia\.org$|(^|\.)discordapp\.net$/.test(u.hostname);
    return okHost && /\.(gif|png|jpe?g|webp)$/i.test(u.pathname);
  } catch { return false; }
}
function timedOutFor(lower) { const exp = timeouts.get(lower) || 0; if (exp && exp <= Date.now()) { timeouts.delete(lower); return 0; } return Math.max(0, exp - Date.now()); }
function normIp(ip) {
  let s = String(ip || '').trim();
  if (s.startsWith('::ffff:')) s = s.slice(7);
  if (s === '::1') s = '127.0.0.1';
  return s;
}
function isValidIp(ip) {
  const s = normIp(ip);
  if (/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(s)) return s.split('.').every(n => +n <= 255);
  return /^[0-9a-fA-F:]+$/.test(s) && s.includes(':') && s.length >= 3;
}
function ipFromReq(req) {
  const xf = req?.headers?.['x-forwarded-for'];
  if (xf) return normIp(String(xf).split(',').pop()); // last hop = address seen by the edge proxy (not client-spoofable)
  const xr = req?.headers?.['x-real-ip'];
  if (xr) return normIp(xr);
  return normIp(req?.socket?.remoteAddress || '');
}
function modsPayload(forAdmin) {
  const tos = {};
  for (const [l, exp] of timeouts) if (exp > Date.now()) tos[l] = { username: getProfile(l)?.username || l, expires: exp };
  return { banned: [...banned].map(l => getProfile(l)?.username || l), timeouts: tos, ...(forAdmin ? { bannedIPs: [...bannedIPs], audit: audit.slice(-100).reverse() } : {}) };
}
function broadcastMods() {
  const base = modsPayload(false);
  for (const c of clients) if (c.username) c.send({ type: 'mods', ...(isAdminLower(c.username.toLowerCase()) ? modsPayload(true) : base) });
}
function eraseUser(tLower) { // full account erasure: profile, friends, sessions, bans/timeouts, memberships, and their messages everywhere
  const target = getProfile(tLower); if (!target) return null;
  const canonical = target.username;
  profiles.delete(tLower);
  friends.get(tLower)?.forEach(f => friends.get(f)?.delete(tLower));
  friends.delete(tLower);
  for (const k of [...pending]) { const [a, b] = k.split('|'); if (a === tLower || b === tLower) pending.delete(k); }
  banned.delete(tLower); timeouts.delete(tLower);
  const scrub = (arr) => { for (let i = arr.length - 1; i >= 0; i--) if (arr[i].from === canonical) arr.splice(i, 1); };
  for (const s of servers.values()) { s.members.delete(tLower); for (const h of s.history.values()) scrub(h); }
  for (const [gid, g] of [...groups]) { g.members.delete(tLower); scrub(g.history); if (!g.members.size) groups.delete(gid); }
  for (const key of [...dmHistory.keys()]) if (key.split('|').includes(tLower)) dmHistory.delete(key);
  revokeUserSessions(tLower);
  return canonical;
}
const pushHistory = (arr, m) => { arr.push(m); if (arr.length > 300) arr.splice(0, arr.length - 300); };
const onlineLowers = () => [...new Set([...clients].filter(c => c.username).map(c => c.username.toLowerCase()))];
const onlineNames = () => [...new Set([...clients].filter(c => c.username).map(c => c.username))];
const clientsOf = (lower) => [...clients].filter(c => c.username && c.username.toLowerCase() === lower);
const isOnline = (lower) => clientsOf(lower).length > 0;
const friendsOf = (lower) => friends.get(lower) || new Set();
const profileOut = (p) => p ? { username: p.username, displayName: p.displayName, bio: p.bio, status: p.status, customStatus: p.customStatus || '', createdAt: p.createdAt || null, avatar: p.avatar, decoration: p.decoration, banner: p.banner, theme: p.theme, color: p.color, admin: ADMIN_USERS.has(p.username.toLowerCase()), friends: [...friendsOf(p.username.toLowerCase())].map(l => getProfile(l)?.username || l) } : null;
const serverSummary = (s) => ({ id: s.id, name: s.name, emoji: s.emoji, color: s.color, owner: s.owner, members: [...s.members].map(l => getProfile(l)?.username || l), channels: s.channels });
const groupSummary = (g) => ({ id: g.id, name: g.name, members: [...g.members].map(l => getProfile(l)?.username || l) });

function sendTo(lower, obj) { for (const c of clientsOf(lower)) c.send(obj); }
function broadcastPresence() {
  const users = onlineNames();
  for (const c of clients) if (c.username) c.send({ type: 'presence', users });
}
function broadcastProfile(lower) {
  const p = profileOut(getProfile(lower)); if (!p) return;
  for (const c of clients) if (c.username) c.send({ type: 'profile', profile: p });
}
function friendsPayload(lower) {
  const out = [], pin = [], pout = [];
  for (const f of friendsOf(lower)) { const p = getProfile(f); if (p) out.push(profileOut(p)); }
  for (const k of pending) { const [a, b] = k.split('|'); if (b === lower) pin.push(profileOut(getProfile(a))); if (a === lower) pout.push(profileOut(getProfile(b))); }
  return { type: 'friends', friends: out, pendingIn: pin.filter(Boolean), pendingOut: pout.filter(Boolean) };
}
function sendFriends(lower) { sendTo(lower, friendsPayload(lower)); }
function sendServersTo(lower) {
  const mine = [...servers.values()].filter(s => s.members.has(lower)).map(serverSummary);
  sendTo(lower, { type: 'servers', servers: mine, allServers: [...servers.values()].map(serverSummary) });
}
function broadcastServers() { for (const c of clients) if (c.username) sendServersTo(c.username.toLowerCase()); }

function snapshotFor(client, token) {
  const lower = client.username.toLowerCase();
  const srv = [...servers.values()].filter(s => s.members.has(lower)).map(s => ({
    ...serverSummary(s),
    history: Object.fromEntries(s.channels.map(ch => [ch.id, (s.history.get(ch.id) || []).slice(-150)])),
  }));
  const dms = {};
  for (const [key, hist] of dmHistory) { const [a, b] = key.split('|'); if (a === lower) dms[b] = hist.slice(-150); else if (b === lower) dms[a] = hist.slice(-150); }
  const grps = [...groups.values()].filter(g => g.members.has(lower)).map(g => ({ ...groupSummary(g), messages: g.history.slice(-150) }));
  const profs = {};
  for (const p of profiles.values()) profs[p.username.toLowerCase()] = profileOut(p);
  return {
    type: 'snapshot', uid: client.id, ...(token ? { token } : {}),
    profile: profileOut(getProfile(lower)), profiles: profs,
    users: onlineNames(), servers: srv, allServers: [...servers.values()].map(serverSummary),
    groups: grps, dms,
    friends: friendsPayload(lower), mods: modsPayload(isAdminLower(lower)),
  };
}

// ---------------- WebSocket (RFC6455, minimal, built-ins only) ----------------
function sendFrame(socket, opcode, payload) {
  const len = payload.length; let header;
  if (len < 126) header = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(len, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
  if (!socket.destroyed) socket.write(Buffer.concat([header, payload]));
}

function handleWsMessage(client, text) {
  let msg; try { msg = JSON.parse(text); } catch { return; }
  const send = client.send;
  const err = (m) => send({ type: 'error', message: m });

  if (msg.type === 'register' || msg.type === 'login') {
    if (client.username) return err('Already logged in.');
    const name = clean(msg.username, 24);
    const pw = typeof msg.password === 'string' ? msg.password : '';
    if (!validUsername(name)) return err('Invalid username — use 2–24 letters/numbers, spaces, _ . -');
    if (pw.length > 200) return err('Password is too long.');
    if (msg.type === 'register' && pw.length < 6) return err('Password must be at least 6 characters.');
    const lower = name.toLowerCase();
    const key = lower + '|' + (client.ip || '');
    if (rateLimited(key)) return err('Too many attempts — wait a minute and try again.');
    let p = getProfile(lower);
    if (msg.type === 'register') {
      if (p && p.pwHash) { noteFail(key); return err('That username is taken. Switch to Log in.'); }
      if (!p) p = ensureProfile(name); // claiming a pre-auth profile keeps its friends/servers
      setPassword(p, pw);
    } else {
      if (!p || !p.pwHash) return err('No account with that username yet — Sign up first.');
      if (!verifyPw(p, pw)) { noteFail(key); return err('Wrong password.'); }
    }
    if (banned.has(lower)) { noteFail(key); return err('🚫 This account is banned from EmberChat.'); }
    if (client.ip && bannedIPs.has(client.ip)) { noteFail(key); return err('🚫 This IP address is banned from EmberChat.'); }
    if (client.ip) p.lastIp = client.ip;
    loginAttempts.delete(key);
    client.username = p.username;
    servers.get('home').members.add(lower);
    send(snapshotFor(client, makeSession(lower)));
    broadcastPresence();
    scheduleSave();
    return;
  }
  if (msg.type === 'hello') { // reconnect with a session token
    const lower = sessionUser(msg.token || '');
    if (!lower || !getProfile(lower)) return err('Session expired — please log in again.');
    if (banned.has(lower)) { sessions.delete(tokenHash(msg.token)); return err('🚫 This account is banned from EmberChat.'); }
    if (client.ip && bannedIPs.has(client.ip)) { sessions.delete(tokenHash(msg.token)); return err('🚫 This IP address is banned from EmberChat.'); }
    client.username = getProfile(lower).username;
    if (client.ip) { getProfile(lower).lastIp = client.ip; scheduleSave(); }
    servers.get('home').members.add(lower);
    send(snapshotFor(client, msg.token));
    broadcastPresence();
    return;
  }
  if (msg.type === 'logout') { if (msg.token) sessions.delete(tokenHash(msg.token)); return; }
  if (!client.username) return err('Please log in first.');
  const me = client.username, myLower = me.toLowerCase();

  switch (msg.type) {
    case 'changePassword': {
      const p = getProfile(myLower); if (!p) return;
      if (!verifyPw(p, msg.currentPassword || '')) return err('Current password is wrong.');
      const np = typeof msg.newPassword === 'string' ? msg.newPassword : '';
      if (np.length < 6) return err('New password must be at least 6 characters.');
      setPassword(p, np);
      send({ type: 'toast', message: 'Password changed 🔐' });
      scheduleSave();
      break;
    }
    case 'setProfile': {
      const p = getProfile(myLower); if (!p) return;
      if (typeof msg.displayName === 'string') p.displayName = clean(msg.displayName, 32) || p.username;
      if (typeof msg.bio === 'string') p.bio = clean(msg.bio, 160);
      if (msg.status && STATUSES.includes(msg.status)) p.status = msg.status;
      if (typeof msg.customStatus === 'string') p.customStatus = clean(msg.customStatus, 48);
      if (msg.decoration && DECORATIONS.includes(msg.decoration)) p.decoration = msg.decoration;
      if (msg.banner && BANNERS.includes(msg.banner)) p.banner = msg.banner;
      if (msg.theme && ['galaxy', 'dark', 'light', 'purple', 'ocean', 'sunset', 'amoled', 'forest'].includes(msg.theme)) p.theme = msg.theme;
      if ('avatar' in msg) {
        if (msg.avatar === null) p.avatar = null;
        else if (typeof msg.avatar === 'string' && msg.avatar.startsWith('data:image/') && msg.avatar.length < 260000) p.avatar = msg.avatar;
        else return err('Profile picture too large/invalid (use a smaller image).');
      }
      broadcastProfile(myLower);
      send({ type: 'snapshotProfile', profile: profileOut(p) });
      scheduleSave();
      break;
    }
    case 'friendRequest': {
      const to = clean(msg.to, 24).toLowerCase();
      if (!validUsername(to) || to === myLower) return err('Enter a valid username (not yourself).');
      if (!profiles.has(to)) return err('No user found with that name yet — they must join once first.');
      if (friendsOf(myLower).has(to)) return err('Already friends.');
      if (!friends.has(myLower)) friends.set(myLower, new Set());
      if (!friends.has(to)) friends.set(to, new Set());
      pending.add(myLower + '|' + to);
      sendFriends(myLower); sendFriends(to);
      send({ type: 'toast', message: 'Friend request sent to ' + getProfile(to).username });
      scheduleSave();
      break;
    }
    case 'friendAccept': case 'friendDecline': {
      const from = clean(msg.from, 24).toLowerCase();
      pending.delete(from + '|' + myLower);
      if (msg.type === 'friendAccept') {
        if (!friends.has(myLower)) friends.set(myLower, new Set());
        if (!friends.has(from)) friends.set(from, new Set());
        friends.get(myLower).add(from); friends.get(from).add(myLower);
        sendTo(from, { type: 'toast', message: getProfile(myLower).username + ' accepted your friend request!' });
      }
      sendFriends(myLower); sendFriends(from); scheduleSave();
      break;
    }
    case 'friendRemove': {
      const other = clean(msg.username, 24).toLowerCase();
      friends.get(myLower)?.delete(other); friends.get(other)?.delete(myLower);
      sendFriends(myLower); sendFriends(other); scheduleSave();
      break;
    }
    case 'createServer': {
      const name = clean(msg.name, 48).replace(/\s+/g, ' ');
      if (!name) return err('Server name is empty.');
      const emoji = clean(msg.emoji, 8) || '🔥';
      const color = /^#[0-9a-fA-F]{6}$/.test(msg.color || '') ? msg.color : '#5865f2';
      const ch = { id: 'c' + (++channelSeq), name: 'general', topic: 'Welcome to ' + name + '!' };
      const s = { id: 's' + (++serverSeq), name, emoji, color, owner: myLower, members: new Set([myLower]), channels: [ch], history: new Map([[ch.id, []]]) };
      servers.set(s.id, s);
      broadcastServers();
      send({ type: 'openServer', serverId: s.id, channelId: ch.id });
      scheduleSave();
      break;
    }
    case 'joinServer': {
      const s = servers.get(msg.serverId);
      if (!s) return err('Server not found.');
      s.members.add(myLower);
      send(snapshotFor(client)); broadcastServers(); scheduleSave();
      break;
    }
    case 'leaveServer': {
      const s = servers.get(msg.serverId);
      if (s && s.id !== 'home') { s.members.delete(myLower); send(snapshotFor(client)); scheduleSave(); }
      else if (s && s.id === 'home') err('🌐 Global Chat is permanent — everyone is always a member and can\'t leave.');
      break;
    }
    case 'createChannel': {
      const s = servers.get(msg.serverId);
      if (!s || !s.members.has(myLower)) return err('Join that server first.');
      const name = slug(msg.name);
      if (s.channels.some(c => c.name === name)) return err('Channel already exists.');
      const ch = { id: 'c' + (++channelSeq), name, topic: clean(msg.topic, 120) };
      s.channels.push(ch); s.history.set(ch.id, []);
      broadcastServers();
      send({ type: 'openServer', serverId: s.id, channelId: ch.id });
      scheduleSave();
      break;
    }
    case 'createGroupDm': {
      const members = [...new Set((Array.isArray(msg.members) ? msg.members : []).map(x => clean(x, 24).toLowerCase()).filter(x => x !== myLower && profiles.has(x)))];
      if (!members.length) return err('Pick at least one person for the group chat.');
      const name = clean(msg.name, 40) || members.map(m => getProfile(m).username).join(', ').slice(0, 40);
      const g = { id: 'g' + (++groupSeq), name, members: new Set([myLower, ...members]), history: [] };
      groups.set(g.id, g);
      for (const m of g.members) sendTo(m, { type: 'groupCreated', group: { ...groupSummary(g), messages: [] } });
      send({ type: 'openGroup', groupId: g.id });
      scheduleSave();
      break;
    }
    case 'modAction': {
      if (!isAdminLower(myLower)) return err('Only the owner can do that.');
      if (msg.action === 'ipban' || msg.action === 'unbanip') {
        const tL = clean(msg.username, 24).toLowerCase();
        const prof = tL ? getProfile(tL) : null;
        if (msg.username && !prof) return err('User not found.');
        const onlineIp = tL ? (clientsOf(tL)[0]?.ip || '') : '';
        const ip = normIp(msg.ip ? String(msg.ip) : (onlineIp || prof?.lastIp || ''));
        if (!isValidIp(ip)) return err('No IP found for that user yet (they must have logged in once), or use /ipban 1.2.3.4 directly.');
        if (msg.action === 'ipban') {
          if (ip === client.ip) return err('That is your own IP (same connection) — IP-banning it would lock you out too. Use /ban @account instead, or ban manually from a different network.');
          bannedIPs.add(ip);
          for (const c of [...clients]) if (c.ip === ip && c.id !== client.id) { c.send({ type: 'banned', message: '🚫 Your IP address was banned by the owner.' }); try { c.socket.destroy(); } catch {} }
          send({ type: 'toast', message: '🚫 IP banned ' + ip + (prof ? ' (' + prof.username + ')' : '') });
        } else {
          bannedIPs.delete(ip);
          send({ type: 'toast', message: 'IP unbanned ' + ip });
        }
        recordAudit(me, msg.action, prof ? prof.username : ip, ip);
        broadcastMods(); scheduleSave();
        break;
      }
      const tLower = clean(msg.username, 24).toLowerCase();
      const target = getProfile(tLower);
      if (!target) return err('User not found.');
      if (tLower === myLower) return err("You can't moderate yourself.");
      if (isAdminLower(tLower)) return err('That user is an admin.');
      const revokeSessions = () => revokeUserSessions(tLower);
      const disconnect = (type) => { revokeSessions(); for (const c of clientsOf(tLower)) { c.send({ type, message: type === 'banned' ? '🚫 You were banned by the owner.' : '⚠️ You were disconnected by the owner.' }); try { c.socket.destroy(); } catch {} } };
      let auditDetail = '';
      if (msg.action === 'ban') {
        banned.add(tLower); timeouts.delete(tLower);
        // Discord-style: a ban also removes them from every server/group member list (home re-joins automatically if unbanned + they log in)
        for (const sv of servers.values()) sv.members.delete(tLower);
        for (const [gid, g] of [...groups]) { g.members.delete(tLower); if (!g.members.size) groups.delete(gid); }
        disconnect('banned');
        send({ type: 'toast', message: '🚫 Banned ' + target.username });
      } else if (msg.action === 'unban') {
        banned.delete(tLower); send({ type: 'toast', message: 'Unbanned ' + target.username });
      } else if (msg.action === 'timeout') {
        const mins = +msg.minutes;
        if (!Number.isFinite(mins) || mins <= 0 || mins > 43200) return err('Usage: /timeout @user 43m — units s/m/h/d, max 30 days.');
        const label = mins < 1 ? Math.round(mins * 60) + 's' : Math.round(mins) + 'm';
        auditDetail = label; timeouts.set(tLower, Date.now() + mins * 60000);
        sendTo(tLower, { type: 'toast', message: '⏱ You are timed out for ' + label + ' by the owner.' });
        send({ type: 'toast', message: '⏱ Timed out ' + target.username + ' for ' + label });
      } else if (msg.action === 'untimeout') {
        timeouts.delete(tLower); sendTo(tLower, { type: 'toast', message: 'Your timeout was removed.' });
        send({ type: 'toast', message: 'Timeout removed for ' + target.username });
      } else if (msg.action === 'kick') {
        disconnect('kicked'); send({ type: 'toast', message: 'Kicked ' + target.username + ' (disconnected)' });
      } else return err('Unknown mod action.');
      recordAudit(me, msg.action, target.username, auditDetail);
      broadcastMods(); broadcastPresence(); scheduleSave();
      break;
    }
    case 'purgeMessages': { // owner only: /purge 93 deletes the last 93 messages in this chat
      if (!isAdminLower(myLower)) return err('Only the owner can purge messages.');
      const count = Math.floor(+msg.count);
      if (!Number.isFinite(count) || count < 1 || count > 500) return err('Usage: /purge 93 (1–500 messages).');
      let arr = null, payload = null, recipients = [];
      if (msg.scope === 'server') {
        const s = servers.get(msg.serverId); const ch = s?.channels.find(c => c.id === msg.channelId);
        if (!s || !ch || !s.members.has(myLower)) return err('Open a server channel first.');
        arr = s.history.get(ch.id); recipients = [...s.members]; payload = { scope: 'server', serverId: s.id, channelId: ch.id };
      } else if (msg.scope === 'dm') {
        const otherLower = clean(msg.to, 24).toLowerCase();
        if (!otherLower || otherLower === myLower) return err('Open a DM first.');
        arr = dmHistory.get(dmKey(me, msg.to)) || []; recipients = [myLower, otherLower]; payload = { scope: 'dm', with: getProfile(otherLower)?.username || msg.to };
      } else if (msg.scope === 'group') {
        const g = groups.get(msg.groupId);
        if (!g || !g.members.has(myLower)) return err('Open a group chat first.');
        arr = g.history; recipients = [...g.members]; payload = { scope: 'group', groupId: g.id };
      } else return err('Open a chat first, then /purge.');
      if (!arr || !arr.length) return err('No messages to purge here.');
      const removed = arr.splice(Math.max(0, arr.length - count), count);
      const ids = removed.map(x => x.id);
      for (const mem of recipients) sendTo(mem, { type: 'messagesPurged', ...payload, ids, count: ids.length });
      send({ type: 'toast', message: '🧹 Purged ' + ids.length + ' message(s)' });
      recordAudit(me, 'purge', payload.scope === 'server' ? 'server channel' : payload.scope === 'group' ? 'group chat' : 'DM with ' + (payload.with || ''), ids.length + ' messages');
      scheduleSave();
      break;
    }
    case 'deleteAccount': { // self-delete, or owner deleting someone else (server-enforced)
      const tLower = clean(msg.username, 24).toLowerCase();
      if (!tLower) return err('Usage: /deleteaccount @username');
      if (tLower !== myLower && !isAdminLower(myLower)) return err('Only the owner can delete other people\'s accounts. (You can delete your own in Settings.)');
      const canonical = eraseUser(tLower);
      if (!canonical) return err('User not found.');
      recordAudit(me, 'delete-account', canonical, '');
      for (const c of clientsOf(tLower)) { c.send({ type: 'accountDeleted', username: canonical, self: tLower === myLower }); try { c.socket.destroy(); } catch {} }
      for (const c of clients) if (c.username && c.username.toLowerCase() !== tLower) c.send({ type: 'accountDeleted', username: canonical });
      if (tLower !== myLower) send({ type: 'toast', message: '🗑 Deleted account ' + canonical });
      broadcastPresence(); broadcastMods();
      scheduleSave();
      break;
    }
    case 'sendMessage': {
      const text = clean(msg.text || '', 2000);
      let image = null;
      if (msg.image != null) {
        if (validImage(msg.image)) image = msg.image;
        else return err('Image too large or unsupported — GIFs up to ~1.8MB, photos auto-compress to ~1.8MB; or paste a Tenor/GIPHY link.');
      }
      if (!text && !image) return;
      const left = timedOutFor(myLower);
      if (left > 0) return err('⏱ You are timed out — about ' + Math.max(1, Math.ceil(left / 60000)) + ' minute(s) left.');
      const m = newMsg(me, text, image, cleanReply(msg.replyTo));
      if (msg.scope === 'server') {
        const s = servers.get(msg.serverId); const ch = s?.channels.find(c => c.id === msg.channelId);
        if (!s || !ch || !s.members.has(myLower)) return err('Join that server/channel first.');
        pushHistory(s.history.get(ch.id), m);
        for (const mem of s.members) sendTo(mem, { type: 'serverMessage', serverId: s.id, channelId: ch.id, message: m });
        scheduleSave();
      } else if (msg.scope === 'dm') {
        const to = clean(msg.to, 24).toLowerCase();
        if (!to || to === myLower) return;
        const key = dmKey(me, msg.to); if (!dmHistory.has(key)) dmHistory.set(key, []);
        pushHistory(dmHistory.get(key), m);
        const payload = { type: 'dmMessage', with: me, to: getProfile(to)?.username || msg.to, message: m };
        sendTo(to, payload); sendTo(myLower, payload);
        scheduleSave();
      } else if (msg.scope === 'group') {
        const g = groups.get(msg.groupId);
        if (!g || !g.members.has(myLower)) return err('Not in that group chat.');
        pushHistory(g.history, m);
        for (const mem of g.members) sendTo(mem, { type: 'groupMessage', groupId: g.id, message: m });
        scheduleSave();
      }
      break;
    }
    case 'togglePin': {
      let arr = null, payload = null, recipients = [];
      if (msg.scope === 'server') {
        const s = servers.get(msg.serverId); const ch = s?.channels.find(c => c.id === msg.channelId);
        if (!s || !ch || !s.members.has(myLower)) return err('Join that server/channel first.');
        arr = s.history.get(ch.id); recipients = [...s.members]; payload = { scope: 'server', serverId: s.id, channelId: ch.id };
      } else if (msg.scope === 'dm') {
        const otherLower = clean(msg.to, 24).toLowerCase();
        if (!otherLower || otherLower === myLower) return err('Bad DM.');
        arr = dmHistory.get(dmKey(me, msg.to)) || []; recipients = [myLower, otherLower]; payload = { scope: 'dm', with: getProfile(otherLower)?.username || msg.to };
      } else if (msg.scope === 'group') {
        const g = groups.get(msg.groupId);
        if (!g || !g.members.has(myLower)) return err('Not in that group chat.');
        arr = g.history; recipients = [...g.members]; payload = { scope: 'group', groupId: g.id };
      } else return err('Open a chat first.');
      const m = arr.find(x => x.id === msg.messageId);
      if (!m) return err('Message not found (it may have been purged).');
      m.pinned = !m.pinned;
      if (!m.pinned) delete m.pinned;
      for (const mem of recipients) sendTo(mem, { type: 'pinUpdated', ...payload, messageId: m.id, pinned: !!m.pinned });
      scheduleSave();
      break;
    }
    case 'toggleReaction': {
      const emoji = ['❤️', '🔥', '😂', '😮', '👏', '🚀', '👀'].includes(msg.emoji) ? msg.emoji : null;
      if (!emoji) return err('Unsupported reaction.');
      if (timedOutFor(myLower) > 0) return err('⏱ You are timed out — you can\'t react right now.');
      let arr = null, payload = null, recipients = [];
      if (msg.scope === 'server') {
        const s = servers.get(msg.serverId); const ch = s?.channels.find(c => c.id === msg.channelId);
        if (!s || !ch || !s.members.has(myLower)) return err('Join that server/channel first.');
        arr = s.history.get(ch.id); recipients = [...s.members]; payload = { scope: 'server', serverId: s.id, channelId: ch.id };
      } else if (msg.scope === 'dm') {
        const otherLower = clean(msg.to, 24).toLowerCase();
        if (!otherLower || otherLower === myLower) return err('Bad DM.');
        arr = dmHistory.get(dmKey(me, msg.to)) || []; recipients = [myLower, otherLower]; payload = { scope: 'dm', with: getProfile(otherLower)?.username || msg.to };
      } else if (msg.scope === 'group') {
        const g = groups.get(msg.groupId);
        if (!g || !g.members.has(myLower)) return err('Not in that group chat.');
        arr = g.history; recipients = [...g.members]; payload = { scope: 'group', groupId: g.id };
      } else return err('Open a chat first.');
      const m = arr.find(x => x.id === msg.messageId);
      if (!m) return err('Message not found (it may have been purged).');
      if (!Array.isArray(m.reactions)) m.reactions = [];
      let r = m.reactions.find(x => x.emoji === emoji);
      if (!r) { r = { emoji, users: [] }; m.reactions.push(r); }
      const i = r.users.indexOf(myLower);
      if (i >= 0) r.users.splice(i, 1); else r.users.push(myLower);
      if (!r.users.length) m.reactions = m.reactions.filter(x => x !== r);
      for (const mem of recipients) sendTo(mem, { type: 'reactionsUpdated', ...payload, messageId: m.id, reactions: m.reactions });
      scheduleSave();
      break;
    }
    case 'deleteMessage': {
      const id = msg.messageId;
      let deletedAuthor = null;
      const delFrom = (arr) => { const i = arr.findIndex(x => x.id === id); if (i >= 0 && (arr[i].from === me || isAdminLower(myLower))) { deletedAuthor = arr[i].from; arr.splice(i, 1); return true; } return false; };
      let done = false, payload = null;
      if (msg.scope === 'server') { const s = servers.get(msg.serverId); const h = s?.history.get(msg.channelId); if (h && delFrom(h)) { done = true; payload = { type: 'messageDeleted', scope: 'server', serverId: s.id, channelId: msg.channelId, messageId: id }; for (const mem of s.members) sendTo(mem, payload); } }
      else if (msg.scope === 'dm') { const otherLower = clean(msg.to, 24).toLowerCase(); const h = dmHistory.get(dmKey(me, otherLower)); if (h && delFrom(h)) { done = true; payload = { type: 'messageDeleted', scope: 'dm', with: otherLower, messageId: id }; sendTo(myLower, payload); sendTo(otherLower, payload); } }
      else if (msg.scope === 'group') { const g = groups.get(msg.groupId); if (g && delFrom(g.history)) { done = true; payload = { type: 'messageDeleted', scope: 'group', groupId: g.id, messageId: id }; for (const mem of g.members) sendTo(mem, payload); } }
      if (done) { if (isAdminLower(myLower) && deletedAuthor && deletedAuthor !== me) recordAudit(me, 'delete-message', deletedAuthor, id); scheduleSave(); }
      break;
    }
    case 'typing': {
      const obj = { type: 'typing', scope: msg.scope, serverId: msg.serverId, channelId: msg.channelId, groupId: msg.groupId, with: me, username: me };
      if (msg.scope === 'server') { const s = servers.get(msg.serverId); if (s) for (const mem of s.members) if (mem !== myLower) sendTo(mem, obj); }
      else if (msg.scope === 'dm') sendTo(clean(msg.to, 24).toLowerCase(), obj);
      else if (msg.scope === 'group') { const g = groups.get(msg.groupId); if (g) for (const mem of g.members) if (mem !== myLower) sendTo(mem, obj); }
      break;
    }
  }
}

function onClientClose(client) {
  clients.delete(client); clientsByUid.delete(client.id);
  if (client.username) broadcastPresence();
}
function attachWs(socket, req) {
  const client = {
    id: 'u' + (++clientSeq) + Math.random().toString(36).slice(2, 6), socket, username: null, ip: req ? ipFromReq(req) : normIp(socket.remoteAddress || ''),
    send(obj) { sendFrame(socket, 0x1, Buffer.from(JSON.stringify(obj))); },
  };
  clients.add(client); clientsByUid.set(client.id, client);
  let buf = Buffer.alloc(0), frags = null;
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (true) {
      if (buf.length < 2) return;
      const b0 = buf[0], b1 = buf[1];
      const fin = !!(b0 & 0x80), op = b0 & 0x0f, masked = !!(b1 & 0x80);
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (len > 6500000) { socket.destroy(); return; }
      let mask = null;
      if (masked) { if (buf.length < off + 4) return; mask = buf.subarray(off, off + 4); off += 4; }
      if (buf.length < off + len) return;
      const payload = Buffer.from(buf.subarray(off, off + len));
      buf = buf.subarray(off + len);
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      try {
        if (op === 0x8) { sendFrame(socket, 0x8, Buffer.alloc(0)); socket.end(); return; }
        if (op === 0x9) { sendFrame(socket, 0xA, payload); continue; }
        if (op === 0xA) continue;
        if (op === 0x1) { if (fin) handleWsMessage(client, payload.toString()); else frags = [payload]; }
        else if (op === 0x0 && frags) { frags.push(payload); if (fin) { handleWsMessage(client, Buffer.concat(frags).toString()); frags = null; } }
      } catch {}
    }
  });
  const cleanup = () => { if (clients.has(client)) onClientClose(client); };
  socket.on('close', cleanup); socket.on('error', cleanup);
}

// ---------------- HTTP ----------------
const server = http.createServer((req, res) => {
  let urlPath = (req.url || '/').split('?')[0];
  try { urlPath = decodeURIComponent(urlPath); } catch { urlPath = '/'; }
  if (urlPath === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, users: onlineNames().length })); }
  if (bannedIPs.has(ipFromReq(req))) { res.writeHead(403, { 'Content-Type': 'text/plain' }); return res.end('🚫 This IP address is banned from EmberChat.'); }
  if (urlPath === '/gifsearch') { // Tenor GIF picker backend: fetch tenor.com search results server-side (no API key needed)
    let q = 'funny';
    try { q = new URL(req.url, 'http://x').searchParams.get('q') || 'funny'; } catch {}
    const slug = q.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'funny';
    const done = (gifs) => { if (!res.writableEnded) { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ gifs })); } };
    const up = https.get('https://tenor.com/search/' + slug + '-gifs', { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, timeout: 9000 }, (upRes) => {
      let body = '', size = 0;
      upRes.on('data', (chunk) => { size += chunk.length; if (size <= 700000) body += chunk; });
      upRes.on('end', () => {
        const found = [...new Set(body.match(/https:\/\/media\.tenor\.com\/[^"'\s\\]+?\.gif/g) || [])];
        done(found.slice(0, 24));
      });
    });
    up.on('error', () => done([]));
    up.on('timeout', () => { up.destroy(); done([]); });
    return;
  }
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});
server.on('upgrade', (req, socket) => {
  if (bannedIPs.has(ipFromReq(req))) { socket.destroy(); return; }
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  attachWs(socket, req);
});
setInterval(() => { for (const c of clients) sendFrame(c.socket, 0x9, Buffer.alloc(0)); }, 25000).unref();
function startServer() {
  server.listen(PORT, HOST, () => {
    console.log('EmberChat listening on port ' + PORT + (pgPool ? ' [Postgres storage]' : ' [data.json storage]'));
    console.log('  This computer:   http://localhost:' + PORT);
    for (const list of Object.values(os.networkInterfaces()))
      for (const i of list || []) if (i.family === 'IPv4' && !i.internal) console.log('  Same Wi-Fi:      http://' + i.address + ':' + PORT);
    console.log('  Other WiFis:     deploy to Render/Railway/Fly (see README) then share the https:// link.');
  });
}
initState().then(startServer).catch((e) => { console.error('[db] init failed, starting with local data.json:', e.message); startServer(); });
