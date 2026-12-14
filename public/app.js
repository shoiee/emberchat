'use strict';
// EmberChat client — vanilla JS, incremental DOM updates (only append new messages) for zero-lag feel.
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const escLower = (s) => (s || '').toLowerCase();

const DECORATIONS = [
  ['none', 'None'], ['gold', '🟡 Gold ring'], ['rainbow', '🌈 Rainbow'], ['fire', '🔥 Fire'],
  ['ice', '❄️ Ice'], ['sparkles', '✨ Sparkles'], ['hearts', '💖 Hearts'], ['crown', '👑 Crown'],
];
const BANNERS = [['none', 'None'], ['galaxy', '🌌 Galaxy'], ['sunset', 'Sunset'], ['ocean', 'Ocean'], ['purple', 'Purple'], ['forest', 'Forest'], ['mono', 'Mono']];
const THEMES = [['galaxy', '🌌 Galaxy'], ['dark', 'Dark'], ['light', 'Light'], ['purple', 'Purple'], ['ocean', 'Ocean'], ['sunset', 'Sunset'], ['amoled', 'AMOLED Black'], ['forest', 'Forest']];
const EMOJIS = ['😀', '😂', '😍', '🤣', '😊', '🙏', '💕', '🔥', '👍', '👀', '🎉', '❤️', '✨', '💯', '😭', '🥹', '😎', '🤔', '👏', '🙌', '💀', '😴', '🤯', '🥺', '😡', '👻', '🎮', '🚀', '⭐', '💎', '🌸', '🐱', '🐶', '🍕', '⚡', '🎵', '🏆', '💤', '🫡', '😤', '🤝', '👑', '💸', '🫶', '😘', '🥰', '😇', '🤪'];
const SERVER_EMOJIS = ['🔥', '🎮', '🎨', '🎵', '⚽', '💻', '📚', '🚀', '🌸', '🐱', '👾', '🏆', '💎', '⭐', '🍕', '🎬'];
const SERVER_COLORS = ['#5865f2', '#eb459e', '#f97316', '#22c55e', '#0ea5e9', '#8b5cf6', '#facc15', '#ef4444'];

let ws = null, connected = false;
let me = null;                 // my profile object
let profiles = new Map();      // lower -> profile
let online = new Set();        // display usernames online
let servers = [];              // my servers (with history)
let allServers = [];
let groups = [];               // group DMs (with messages)
let dms = {};                  // lowerUsername -> messages[]
let friendData = { friends: [], pendingIn: [], pendingOut: [] };
let view = { kind: 'home' };   // {kind:'home'} | {kind:'friends',tab} | {kind:'dm',user} | {kind:'group',id} | {kind:'server',serverId,channelId}
let unread = new Map();        // key -> count
let typingTimers = {};
let friendTab = 'online';
let draftProfile = null;       // settings draft
let pickedServerColor = SERVER_COLORS[0];
let modState = { banned: [], timeouts: {}, bannedIPs: [], audit: [] }; // {banned:[username], timeouts:{lower:{username,expires}}, bannedIPs/audit: admin only}
let pendingImage = null;       // dataURL attached to the next message
let pendingReply = null;       // {id, from, text} quoted reply for the next message
const isBannedUser = (u) => modState.banned.some(x => escLower(x) === escLower(u));
const timeoutLeft = (u) => { const t = modState.timeouts[escLower(u)]; return t ? Math.max(0, t.expires - Date.now()) : 0; };

function profileOf(username) { return profiles.get(escLower(username)) || { username, displayName: username, bio: '', status: 'online', avatar: null, decoration: 'none', banner: 'none', color: 200 }; }
function displayName(username) { return profileOf(username).displayName || username; }
function statusLabel(p) {
  if (isBannedUser(p.username)) return '🚫 Banned';
  if (timeoutLeft(p.username) > 0) return '⏱ Timed out';
  const base = !online.has(p.username) ? 'Offline' : p.status === 'idle' ? 'Idle' : p.status === 'dnd' ? 'Do not disturb' : p.status === 'offline' ? 'Invisible' : 'Online';
  return p.customStatus ? base + ' • ' + p.customStatus : base;
}
function statusColor(p) {
  if (!online.has(p.username)) return '#80848e';
  return p.status === 'idle' ? '#f0b232' : p.status === 'dnd' ? '#f23f43' : p.status === 'offline' ? '#80848e' : '#23a55a';
}
function toast(msg, isErr) {
  const t = el('div', 'toast' + (isErr ? ' err' : ''), msg);
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), 3600);
}
function send(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }

// ---------- avatars / decorations ----------
function makeAvatar(username, size) {
  const p = profileOf(username);
  const wrap = el('div', 'avatar'); wrap.style.width = wrap.style.height = size + 'px';
  wrap.style.fontSize = Math.max(11, size * 0.42) + 'px';
  if (p.avatar) { const img = el('img'); img.src = p.avatar; img.alt = ''; wrap.appendChild(img); }
  else { wrap.style.background = `hsl(${p.color || 220} 65% 48%)`; wrap.appendChild(el('span', '', (p.displayName || username).trim().charAt(0).toUpperCase() || '?')); }
  if (p.decoration && p.decoration !== 'none') wrap.appendChild(el('span', 'deco deco-' + p.decoration));
  const dot = el('span', 'presence-dot'); dot.style.background = statusColor(p); wrap.appendChild(dot);
  return wrap;
}
function userRow(username, subText, active, onclick) {
  const p = profileOf(username);
  const li = el('li');
  const b = el('button', 'user-row' + (active ? ' active' : ''));
  b.appendChild(makeAvatar(username, 34));
  const mid = el('span'); mid.style.minWidth = '0';
  mid.appendChild(el('div', 'uname', p.displayName || username));
  mid.appendChild(el('div', 'ustatus', subText !== undefined ? subText : statusLabel(p)));
  b.appendChild(mid);
  b.addEventListener('click', onclick);
  li.appendChild(b);
  return li;
}

// ---------- connection / auth ----------
let reconnectDelay = 1000, pendingOpen = null;
function openWs(onOpen) {
  if (ws && ws.readyState === 1) { onOpen(); return; }
  pendingOpen = onOpen;
  if (ws && ws.readyState === 0) return; // still connecting — callback fires on open
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(proto + '//' + location.host);
  ws.onopen = () => { connected = true; reconnectDelay = 1000; const cb = pendingOpen; pendingOpen = null; if (cb) cb(); };
  ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch { return; } handle(m); };
  ws.onclose = () => {
    connected = false; pendingOpen = null;
    if (me) { toast('Disconnected — reconnecting…'); const d = reconnectDelay; reconnectDelay = Math.min(reconnectDelay * 2, 8000); setTimeout(connectSaved, d); }
  };
}
function connectSaved() { openWs(() => send({ type: 'hello', token: localStorage.getItem('ember_token') || '' })); }
function auth(type, username, password) { openWs(() => send({ type, username, password })); }
function logout() {
  try { send({ type: 'logout', token: localStorage.getItem('ember_token') || '' }); } catch {}
  localStorage.removeItem('ember_token');
  location.reload();
}
function handle(m) {
  switch (m.type) {
    case 'error':
      toast(m.message, true);
      if (/Session expired/i.test(m.message)) { localStorage.removeItem('ember_token'); if (me) location.reload(); }
      break;
    case 'toast': toast(m.message); break;
    case 'mods':
      modState = { banned: m.banned || [], timeouts: m.timeouts || {}, bannedIPs: m.bannedIPs || [], audit: m.audit || [] };
      if (me) renderMeBar();
      refreshLists();
      renderMain(); // refresh header member count etc. after bans/timeouts
      break;
    case 'banned':
    case 'kicked':
      toast(m.message || 'Disconnected by the owner.', true);
      localStorage.removeItem('ember_token');
      setTimeout(() => location.reload(), 900);
      break;
    case 'snapshot': onSnapshot(m); break;
    case 'snapshotProfile': if (me) { me = m.profile; renderMeBar(); } break;
    case 'profile': {
      profiles.set(escLower(m.profile.username), m.profile);
      if (escLower(m.profile.username) === escLower(me?.username)) { me = m.profile; renderMeBar(); }
      refreshLists(); renderMessagesAuthors(); break;
    }
    case 'presence': online = new Set(m.users); refreshLists(); renderMeBar(); if (view.kind === 'friends') renderFriends(); renderMembers(); break;
    case 'friends': friendData = m; refreshLists(); if (view.kind === 'friends' || view.kind === 'home') renderFriends(); break;
    case 'servers': {
      const byId = new Map(servers.map(s => [s.id, s]));
      servers = (m.servers || []).map(u => { const ex = byId.get(u.id); return ex ? { ...ex, ...u } : { ...u, history: Object.fromEntries((u.channels || []).map(c => [c.id, []])) }; });
      allServers = m.allServers || allServers; renderRail(); renderSidebar(); break;
    }
    case 'serverMessage': {
      const s = servers.find(x => x.id === m.serverId); if (!s) break;
      if (!s.history) s.history = {};
      if (!s.history[m.channelId]) s.history[m.channelId] = [];
      if (!s.history[m.channelId].some(x => x.id === m.message.id)) s.history[m.channelId].push(m.message);
      onNewMessage('server:' + m.serverId + ':' + m.channelId, m.message, () => view.kind === 'server' && view.serverId === m.serverId && view.channelId === m.channelId);
      break;
    }
    case 'dmMessage': {
      const other = escLower(m.message.from) === escLower(me.username) ? m.to : m.message.from;
      const key = escLower(other);
      if (!dms[key]) dms[key] = [];
      if (!dms[key].some(x => x.id === m.message.id)) dms[key].push(m.message);
      onNewMessage('dm:' + key, m.message, () => view.kind === 'dm' && escLower(view.user) === key);
      refreshLists();
      break;
    }
    case 'groupMessage': {
      const g = groups.find(x => x.id === m.groupId); if (!g) break;
      if (!g.messages) g.messages = [];
      if (!g.messages.some(x => x.id === m.message.id)) g.messages.push(m.message);
      onNewMessage('group:' + m.groupId, m.message, () => view.kind === 'group' && view.id === m.groupId);
      refreshLists();
      break;
    }
    case 'groupCreated': if (!groups.some(g => g.id === m.group.id)) groups.push(m.group); refreshLists(); break;
    case 'openServer': openServer(m.serverId, m.channelId); break;
    case 'openGroup': openGroup(m.groupId); break;
    case 'messageDeleted': onMessageDeleted(m); break;
    case 'messagesPurged': {
      const ids = new Set(m.ids || []);
      const dropAll = (arr) => { if (!Array.isArray(arr)) return; for (let i = arr.length - 1; i >= 0; i--) if (ids.has(arr[i].id)) arr.splice(i, 1); };
      for (const s of servers) for (const arr of Object.values(s.history || {})) dropAll(arr);
      for (const g of groups) dropAll(g.messages);
      for (const arr of Object.values(dms)) dropAll(arr);
      for (const id of ids) document.querySelectorAll(`[data-mid="${id}"]`).forEach(n => n.remove());
      break;
    }
    case 'pinUpdated': {
      const scan2 = (arr) => (arr || []).find(x => x.id === m.messageId);
      let tgt = null;
      for (const s of servers) for (const arr of Object.values(s.history || {})) { const f = scan2(arr); if (f) tgt = f; }
      for (const g of groups) { const f = scan2(g.messages); if (f) tgt = f; }
      for (const arr of Object.values(dms)) { const f = scan2(arr); if (f) tgt = f; }
      if (tgt) { if (m.pinned) tgt.pinned = true; else delete tgt.pinned; }
      const node = document.querySelector(`[data-mid="${m.messageId}"]`);
      if (node) {
        node.querySelector('.pin-indicator')?.remove();
        if (m.pinned) node.querySelector('.meta')?.appendChild(el('span', 'pin-indicator', '📌'));
      }
      if (!$('#pinnedModal').hidden) renderPinned();
      break;
    }
    case 'reactionsUpdated': {
      let target = null;
      const scan = (arr) => { const f = (arr || []).find(x => x.id === m.messageId); if (f) target = f; };
      for (const s of servers) for (const arr of Object.values(s.history || {})) scan(arr);
      for (const g of groups) scan(g.messages);
      for (const arr of Object.values(dms)) scan(arr);
      if (target) target.reactions = m.reactions;
      const node = document.querySelector(`[data-mid="${m.messageId}"]`);
      if (node && target) {
        node.querySelector('.reactions')?.remove();
        const rp = reactionPills(target);
        if (rp) node.querySelector('.body')?.appendChild(rp);
      }
      break;
    }
    case 'accountDeleted': {
      const lower = escLower(m.username);
      profiles.delete(lower);
      online.delete(m.username);
      delete dms[lower];
      friendData.friends = friendData.friends.filter(f => escLower(f.username) !== lower);
      friendData.pendingIn = friendData.pendingIn.filter(f => escLower(f.username) !== lower);
      friendData.pendingOut = friendData.pendingOut.filter(f => escLower(f.username) !== lower);
      const scrub = (arr) => { if (Array.isArray(arr)) for (let i = arr.length - 1; i >= 0; i--) if (arr[i].from === m.username) arr.splice(i, 1); };
      for (const s of servers) { s.members = (s.members || []).filter(x => escLower(x.username || x) !== lower); for (const arr of Object.values(s.history || {})) scrub(arr); }
      groups = groups.filter(g => { g.members = (g.members || []).filter(x => escLower(x.username || x) !== lower); scrub(g.messages); return g.members.length > 0; });
      for (const arr of Object.values(dms)) scrub(arr);
      document.querySelectorAll('.msg').forEach(n => { /* nodes for deleted messages are re-rendered below */ });
      if (m.self) {
        toast('Your account was deleted. 🗑', true);
        localStorage.removeItem('ember_token');
        setTimeout(() => location.reload(), 900);
      } else {
        refreshLists();
        if (view.kind === 'dm' && escLower(view.user) === lower) openFriends('online');
        else if (view.kind !== 'friends') renderMessages();
      }
      break;
    }
    case 'typing': showTyping(m); break;
  }
}
function onSnapshot(m) {
  if (m.token) localStorage.setItem('ember_token', m.token);
  me = m.profile;
  profiles = new Map(Object.entries(m.profiles || {}));
  online = new Set(m.users || []);
  servers = m.servers || []; allServers = m.allServers || [];
  groups = m.groups || []; dms = m.dms || {};
  if (m.friends) friendData = { friends: m.friends.friends || [], pendingIn: m.friends.pendingIn || [], pendingOut: m.friends.pendingOut || [] };
  if (m.mods) modState = { banned: m.mods.banned || [], timeouts: m.mods.timeouts || {}, bannedIPs: m.mods.bannedIPs || [], audit: m.mods.audit || [] };
  const savedTheme = localStorage.getItem('ember_theme');
  applyTheme(preferredTheme(me.theme));
  $('#login').hidden = true; $('#app').hidden = false;
  renderMeBar(); renderRail();
  if (view.kind === 'home') { // on (re)connect, land in Global Chat #general
    const home = servers.find(s => s.id === 'home');
    if (home && home.channels[0]) { const ch = home.channels[0].id; view = { kind: 'server', serverId: 'home', channelId: ch }; }
  }
  renderAll();
}
function onNewMessage(key, message, isActive) {
  const mine = escLower(message.from) === escLower(me.username);
  if (isActive()) appendMessage(message);
  else if (!mine) { unread.set(key, (unread.get(key) || 0) + 1); refreshLists(); }
}
function onMessageDeleted(m) {
  const drop = (arr) => { if (!Array.isArray(arr)) return; const i = arr.findIndex(x => x.id === m.messageId); if (i >= 0) arr.splice(i, 1); };
  if (m.scope === 'server') { drop(servers.find(x => x.id === m.serverId)?.history?.[m.channelId]); }
  else if (m.scope === 'dm') { for (const key of Object.keys(dms)) drop(dms[key]); }
  else if (m.scope === 'group') { drop(groups.find(x => x.id === m.groupId)?.messages); }
  else { for (const s of servers) for (const arr of Object.values(s.history || {})) drop(arr); for (const key of Object.keys(dms)) drop(dms[key]); for (const g of groups) drop(g.messages); }
  document.querySelectorAll(`[data-mid="${m.messageId}"]`).forEach(n => n.remove());
}

// ---------- theme ----------
function applyTheme(t, explicit) {
  const theme = t || 'galaxy';
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('ember_theme', theme);
  if (explicit) localStorage.setItem('ember_theme_explicit', '1'); // user hand-picked a theme in Settings
}
function preferredTheme(profileTheme) {
  // Galaxy is the default for everyone — an old saved/profile theme only wins if the user explicitly picked one in Settings.
  return localStorage.getItem('ember_theme_explicit') ? (localStorage.getItem('ember_theme') || profileTheme || 'galaxy') : 'galaxy';
}

// ---------- rendering: rail / sidebar ----------
function renderRail() {
  const rail = $('#serverRail'); rail.innerHTML = '';
  for (const s of servers) {
    const b = el('button', 'rail-btn rail-server' + (view.kind === 'server' && view.serverId === s.id ? ' active' : ''), s.emoji || '🔥');
    b.style.background = (view.kind === 'server' && view.serverId === s.id) ? '' : s.color || 'var(--bg3)';
    b.title = s.name;
    const total = s.channels.reduce((n, c) => n + (unread.get('server:' + s.id + ':' + c.id) || 0), 0);
    if (total) b.appendChild(el('span', 'badge', total > 9 ? '9+' : String(total)));
    b.addEventListener('click', () => openServer(s.id, (s.channels.find(c => c.id === view.channelId) || s.channels[0] || {}).id));
    rail.appendChild(b);
  }
  $('#homeBtn').classList.toggle('active', view.kind !== 'server');
  let dmTotal = 0;
  for (const [k, v] of unread) if (k.startsWith('dm:') || k.startsWith('group:')) dmTotal += v;
  const hb = $('#homeBadge'); hb.hidden = !dmTotal; hb.textContent = dmTotal > 9 ? '9+' : String(dmTotal);
}
function renderSidebar() {
  const isServer = view.kind === 'server';
  $('#homePanel').hidden = isServer; $('#serverPanel').hidden = !isServer;
  $('#sideTop').textContent = isServer ? (servers.find(s => s.id === view.serverId)?.name || 'Server') : 'Direct Messages';
  const leaveBtn = $('#leaveServerBtn'); if (leaveBtn) leaveBtn.hidden = view.serverId === 'home'; // Global Chat is permanent — no Leave button there
  document.querySelectorAll('#homePanel .side-nav[data-friendtab]').forEach(b => b.classList.toggle('active', view.kind === 'friends' && b.dataset.friendtab === friendTab));
  renderGroupsAndDMs(); renderChannels(); renderMembers();
}
function renderGroupsAndDMs() {
  const q = escLower($('#friendSearch')?.value || '');
  const gl = $('#groupList'); gl.innerHTML = '';
  for (const g of groups) {
    if (q && !escLower(g.name).includes(q)) continue;
    const li = el('li');
    const b = el('button', 'user-row' + (view.kind === 'group' && view.id === g.id ? ' active' : ''));
    const av = el('div', 'avatar', '👥'); av.style.width = av.style.height = '34px'; av.style.fontSize = '16px'; av.style.background = 'var(--bg4)';
    b.appendChild(av);
    const mid = el('span'); mid.style.minWidth = '0';
    mid.appendChild(el('div', 'uname', g.name));
    mid.appendChild(el('div', 'ustatus', g.members.length + ' members'));
    b.appendChild(mid);
    const u = unread.get('group:' + g.id); if (u) b.appendChild(el('span', 'badge-dot', String(u)));
    b.addEventListener('click', () => openGroup(g.id));
    li.appendChild(b); gl.appendChild(li);
  }
  const dl = $('#dmList'); dl.innerHTML = '';
  const seen = new Set();
  const dmUsers = [...Object.keys(dms), ...friendData.friends.map(f => escLower(f.username))].filter((v, i, a) => a.indexOf(v) === i);
  for (const lower of dmUsers) {
    const p = profiles.get(lower); if (!p) continue;
    seen.add(lower);
    if (q && !escLower(p.username + ' ' + p.displayName).includes(q)) continue;
    const li = userRow(p.username, statusLabel(p), view.kind === 'dm' && escLower(view.user) === lower, () => openDM(p.username));
    const u = unread.get('dm:' + lower);
    if (u) li.querySelector('.user-row').appendChild(el('span', 'badge-dot', String(u)));
    dl.appendChild(li);
  }
  $('#friendCount').textContent = friendData.friends.length || '';
  const pc = $('#pendingCount'); pc.hidden = !friendData.pendingIn.length; pc.textContent = friendData.pendingIn.length;
  const pc2 = $('#pendingCount2'); if (pc2) { pc2.hidden = !friendData.pendingIn.length; pc2.textContent = friendData.pendingIn.length; }
}
function renderChannels() {
  const ul = $('#channelList'); if (!ul) return; ul.innerHTML = '';
  const s = servers.find(x => x.id === view.serverId); if (!s) return;
  for (const ch of s.channels) {
    const li = el('li');
    const b = el('button', 'channel-row' + (view.channelId === ch.id ? ' active' : ''));
    b.appendChild(el('span', 'hash', '#'));
    b.appendChild(el('span', '', ch.name));
    const u = unread.get('server:' + s.id + ':' + ch.id);
    if (u) b.appendChild(el('span', 'badge-dot', String(u)));
    b.addEventListener('click', () => openChannel(s.id, ch.id));
    li.appendChild(b); ul.appendChild(li);
  }
}
function renderMembers() {
  const ul = $('#memberList'); if (!ul || view.kind !== 'server') return; ul.innerHTML = '';
  const s = servers.find(x => x.id === view.serverId); if (!s) return;
  const members = [...s.members].filter(m => !isBannedUser(m.username || m)).sort((a, b) => (online.has(b) - online.has(a)) || a.localeCompare(b)); // banned users are gone from the list, not just tagged
  for (const m of members) {
    const li = userRow(m, m === s.owner ? '👑 Owner' : statusLabel(profileOf(m)), false, () => openProfile(m));
    ul.appendChild(li);
  }
}
function renderMeBar() {
  if (!me) return;
  const btn = $('#meProfileBtn'); btn.innerHTML = '';
  btn.appendChild(makeAvatar(me.username, 36));
  const mid = el('span'); mid.style.minWidth = '0';
  mid.appendChild(el('div', 'uname', me.displayName || me.username));
  mid.appendChild(el('div', 'ustatus', statusLabel(me)));
  btn.appendChild(mid);
  const mb = $('#modBtn'); if (mb) mb.hidden = !me.admin;
}
function refreshLists() { renderRail(); renderSidebar(); }
function renderAll() { renderSidebar(); renderMain(); renderFriendsHeaderCounts(); }
function renderFriendsHeaderCounts() { $('#pendingCount').hidden = !friendData.pendingIn.length; $('#pendingCount').textContent = friendData.pendingIn.length; }

// ---------- navigation ----------
function setView(v) {
  view = v;
  if (window.innerWidth <= 760) $('#sidebar').classList.remove('open');
  renderRail(); renderSidebar(); renderMain();
}
function openServer(serverId, channelId) {
  const s = servers.find(x => x.id === serverId); if (!s) return;
  const cid = channelId && s.channels.some(c => c.id === channelId) ? channelId : s.channels[0]?.id;
  const n = unread.get('server:' + serverId + ':' + cid) || 0;
  unread.delete('server:' + serverId + ':' + cid);
  setView({ kind: 'server', serverId, channelId: cid, unreadCount: n });
}
function openChannel(serverId, channelId) { const n = unread.get('server:' + serverId + ':' + channelId) || 0; unread.delete('server:' + serverId + ':' + channelId); setView({ kind: 'server', serverId, channelId, unreadCount: n }); }
function openDM(username) { const n = unread.get('dm:' + escLower(username)) || 0; unread.delete('dm:' + escLower(username)); if (!dms[escLower(username)]) dms[escLower(username)] = []; setView({ kind: 'dm', user: username, unreadCount: n }); }
function openGroup(id) { const n = unread.get('group:' + id) || 0; unread.delete('group:' + id); setView({ kind: 'group', id, unreadCount: n }); }
function openFriends(tab) { friendTab = tab || friendTab; setView({ kind: 'friends' }); }

// ---------- main area ----------
function currentMessages() {
  if (view.kind === 'server') { const s = servers.find(x => x.id === view.serverId); return s?.history?.[view.channelId] || []; }
  if (view.kind === 'dm') return dms[escLower(view.user)] || [];
  if (view.kind === 'group') return groups.find(g => g.id === view.id)?.messages || [];
  return [];
}
function currentTitle() {
  if (view.kind === 'server') { const s = servers.find(x => x.id === view.serverId); const c = s?.channels.find(x => x.id === view.channelId); return ['#' + (c?.name || ''), (c?.topic || s?.name || '') + ' • ' + (s?.members.filter(m => !isBannedUser(m.username || m)).length || 0) + ' members']; }
  if (view.kind === 'dm') { const p = profileOf(view.user); return [p.displayName || view.user, '@' + view.user + ' • ' + statusLabel(p)]; }
  if (view.kind === 'group') { const g = groups.find(x => x.id === view.id); return [g?.name || 'Group chat', (g?.members.length || 0) + ' members']; }
  return ['Friends', ''];
}
function renderMain() {
  const isFriends = view.kind === 'friends';
  $('#friendsView').hidden = !isFriends; $('#chatView').hidden = isFriends;
  document.querySelectorAll('#friendsTabs button').forEach(b => b.classList.toggle('active', b.dataset.friendtab === friendTab));
  $('#addFriendBox').hidden = friendTab !== 'add';
  const [title, sub] = currentTitle();
  $('#chatTitle').textContent = isFriends ? 'Friends' : title;
  $('#chatSub').textContent = isFriends ? 'Add friends, accept requests, or message them' : sub;
  const ha = $('#headerActions'); ha.innerHTML = '';
  if (!isFriends) {
    const sb = el('button', '', '🔎 Search'); sb.addEventListener('click', toggleSearchPanel); ha.appendChild(sb);
    const pb = el('button', '', '📌 Pins'); pb.addEventListener('click', openPinned); ha.appendChild(pb);
  }
  const otherUser = view.kind === 'dm' ? view.user : null;
  if (otherUser) {
    const b1 = el('button', '', '👤 Profile'); b1.addEventListener('click', () => openProfile(otherUser)); ha.appendChild(b1);
    const isFriend = friendData.friends.some(f => escLower(f.username) === escLower(otherUser));
    if (!isFriend) { const b2 = el('button', '', '+ Add friend'); b2.addEventListener('click', () => send({ type: 'friendRequest', to: otherUser })); ha.appendChild(b2); }
  }
  if (view.kind === 'group') {
    const g = groups.find(x => x.id === view.id);
    const b1 = el('button', '', '👥 Members'); b1.addEventListener('click', () => {
      const names = (g?.members || []).map(m => displayName(m) + ' (@' + m + ')').join('\n');
      toast(names || 'No members');
    }); ha.appendChild(b1);
  }
  if (isFriends) renderFriends(); else renderMessages();
  const inp = $('#msgInput');
  inp.placeholder = view.kind === 'server' ? 'Message #' + (servers.find(s => s.id === view.serverId)?.channels.find(c => c.id === view.channelId)?.name || '') + '…' : 'Message…';
  setTimeout(() => inp.focus(), 30);
}
function renderFriends() {
  const ul = $('#friendsList'); ul.innerHTML = '';
  $('#addFriendBox').hidden = friendTab !== 'add';
  document.querySelectorAll('#friendsTabs button').forEach(b => b.classList.toggle('active', b.dataset.friendtab === friendTab));
  const hint = $('#friendsHint');
  const row = (p, acts) => {
    const li = el('li', 'friend-row');
    li.appendChild(makeAvatar(p.username, 42));
    const info = el('div', 'info');
    info.appendChild(el('div', 'uname', (p.displayName || p.username) + '  '));
    info.children[0].appendChild(el('span', 'ustatus', '@' + p.username + ' • ' + statusLabel(p) + (p.bio ? ' • ' + p.bio : '')));
    li.appendChild(info);
    const a = el('div', 'acts');
    for (const [label, title, fn, txt] of acts) { const b = el('button', txt ? 'txt' : '', label); b.title = title; b.addEventListener('click', fn); a.appendChild(b); }
    li.appendChild(a); return li;
  };
  if (friendTab === 'online') {
    const list = friendData.friends.filter(f => online.has(f.username));
    hint.textContent = list.length ? '' : 'No friends online right now. Share your username with friends so they can add you!';
    for (const f of list) ul.appendChild(row(f, [['💬', 'Message', () => openDM(f.username)], ['👤', 'Profile', () => openProfile(f.username)]]));
  } else if (friendTab === 'all') {
    hint.textContent = friendData.friends.length ? '' : 'You have no friends yet — use “Add Friend” and type someone’s username.';
    [...friendData.friends].sort((a, b) => a.username.localeCompare(b.username)).forEach(f =>
      ul.appendChild(row(f, [['💬', 'Message', () => openDM(f.username)], ['👤', 'Profile', () => openProfile(f.username)], ['✕', 'Remove friend', () => { if (confirm('Remove ' + f.username + ' as a friend?')) send({ type: 'friendRemove', username: f.username }); }]])));
  } else if (friendTab === 'pending') {
    hint.textContent = !friendData.pendingIn.length && !friendData.pendingOut.length ? 'No pending requests.' : '';
    for (const f of friendData.pendingIn) ul.appendChild(row(f, [['✓ Accept', 'Accept', () => send({ type: 'friendAccept', from: f.username }), true], ['✕ Decline', 'Decline', () => send({ type: 'friendDecline', from: f.username }), true]]));
    for (const f of friendData.pendingOut) ul.appendChild(row(f, [['Sent…', 'Waiting for them to accept', () => {}, true]]));
  }
}
function fmtTime(ts) { const d = new Date(ts); return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
function renderMessages() {
  const box = $('#messages'); box.innerHTML = '';
  const msgs = currentMessages();
  if (!msgs.length) {
    const e = el('div', 'empty'); e.appendChild(el('div', 'big', '🌌')); e.appendChild(el('div')); e.lastChild.textContent = 'No messages yet — say hi from orbit!';
    box.appendChild(e); return;
  }
  let lastDay = '', prev = null;
  const unreadFrom = view.unreadCount > 0 ? Math.max(0, msgs.length - view.unreadCount) : -1;
  msgs.forEach((m, idx) => {
    const day = new Date(m.ts).toDateString();
    if (day !== lastDay) { lastDay = day; prev = null; const s = el('div', 'day-sep', new Date(m.ts).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })); box.appendChild(s); }
    if (idx === unreadFrom && idx > 0) box.appendChild(el('div', 'unread-div', '✦ NEW'));
    box.appendChild(messageNode(m, prev));
    prev = m;
  });
  view.unreadCount = 0;
  box.scrollTop = box.scrollHeight;
}
function renderMessagesAuthors() { /* display names resolve live on re-render; cheap full re-render only on profile change */ if (view.kind !== 'friends') renderMessages(); }

// ---------- images & GIFs ----------
function extractImageUrl(text) {
  if (!text) return null;
  const m = text.match(/https?:\/\/[^\s]+/i); if (!m) return null;
  const u = m[0].replace(/[)]+$/, '');
  return /\.(gif|png|jpe?g|webp)(\?.*)?$/i.test(u) ? u : null;
}
function readFileDataURL(file) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); }); }
async function processImageFile(file) {
  if (!file || !file.type.startsWith('image/')) return toast('That is not an image.', true);
  if (file.type === 'image/gif') { // keep the animation, just cap the size (bigger GIFs: use the GIF picker / paste a Tenor link — those stream by URL)
    if (file.size > 1850000) return toast('GIF file too large — pick one under ~1.8MB, or use the GIF picker / paste a Tenor link.', true);
    pendingImage = await readFileDataURL(file); showAttachPreview(); return;
  }
  try {
    const url = URL.createObjectURL(file), img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    let out = '';
    for (const [dim, q] of [[1600, .85], [1280, .82], [1000, .78], [760, .72], [540, .68]]) { // shrink only until it fits the bigger cap
      const scale = Math.min(1, dim / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * scale)); c.height = Math.max(1, Math.round(img.height * scale));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      out = c.toDataURL('image/jpeg', q);
      if (out.length < 2400000) break;
    }
    URL.revokeObjectURL(url);
    if (out.length >= 2500000) return toast('Image too large even after compressing — try a smaller one.', true);
    pendingImage = out; showAttachPreview();
  } catch { toast('Could not read that image.', true); }
}
function showAttachPreview() {
  const box = $('#attachPreview'); if (!box) return;
  box.innerHTML = ''; box.hidden = !pendingImage;
  if (!pendingImage) return;
  const img = el('img', 'thumb'); img.src = pendingImage; box.appendChild(img);
  box.appendChild(el('span', 'hint', 'Attached — add a caption or press Send'));
  const b = el('button', '', '✕ Remove');
  b.addEventListener('click', () => { pendingImage = null; showAttachPreview(); const f = $('#imageFile'); if (f) f.value = ''; });
  box.appendChild(b);
}
async function loadGifs(q) { // backed by our server's /gifsearch (Tenor search, no API key needed)
  const box = $('#gifResults'); if (!box) return;
  box.innerHTML = ''; box.appendChild(el('p', 'hint', q ? 'Searching Tenor…' : 'Loading GIFs…'));
  try {
    const r = await fetch('/gifsearch?q=' + encodeURIComponent(q || 'funny'));
    if (!r.ok) throw new Error('bad status');
    const gifs = (await r.json()).gifs || [];
    box.innerHTML = '';
    if (!gifs.length) { box.appendChild(el('p', 'hint', 'No GIFs found — try another search, or paste a GIF link in chat.')); return; }
    for (const url of gifs) {
      const img = el('img'); img.src = url; img.alt = 'GIF'; img.loading = 'lazy';
      img.addEventListener('click', () => {
        if (view.kind === 'friends' || view.kind === 'home') return toast('Open a chat first, then pick a GIF.', true);
        pendingImage = url; showAttachPreview(); $('#gifPicker').hidden = true; $('#msgInput').focus();
      });
      box.appendChild(img);
    }
  } catch {
    box.innerHTML = '';
    box.appendChild(el('p', 'hint', 'GIF search is unavailable right now 😢 You can still paste a GIF link (e.g. from tenor.com) straight into chat and it will play.'));
  }
}

// ---------- mod panel (owner only; server enforces) ----------
function modAct(action, username, minutes, ip) { send({ type: 'modAction', action, username, ...(minutes ? { minutes } : {}), ...(ip ? { ip } : {}) }); }
// Discord-style slash commands typed in chat: /timeout @user 43m · /ban @user · /unban @user · /untimeout @user · /kick @user · /help
function parseDuration(s) {
  if (!s) return null;
  const str = String(s).toLowerCase().trim();
  const re = /(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)/g;
  let total = 0, m, matched = false;
  while ((m = re.exec(str))) {
    matched = true;
    const n = +m[1], u = m[2][0];
    total += n * (u === 's' ? 1 / 60 : u === 'm' ? 1 : u === 'h' ? 60 : 1440);
  }
  if (!matched || str.replace(re, '').trim()) return null;
  return total > 0 && total <= 43200 ? total : null;
}
function handleSlashCommand(text) {
  // Usernames may contain spaces: /timeout @Mary Jane 43m — the target is everything
  // between the command and the FINAL duration token; for other commands it's the rest of the line.
  const body = text.slice(1).trim();
  const sp = body.indexOf(' ');
  const cmd = (sp === -1 ? body : body.slice(0, sp)).toLowerCase();
  const rest = sp === -1 ? '' : body.slice(sp).trim();
  if (cmd === 'help') {
    toast('⌨️ Commands: /timeout @user name 43m · /untimeout @user name · /ban @user name · /unban @user name · /kick @user name · /purge 93 · /deleteaccount @user name · /audit · /ipban @user name (or /ipban 1.2.3.4) · /unbanip — durations: 90s, 43m, 1h, 1h30m, 2d. Mod commands are owner-only. Tip: paste a GIF/image link and it plays inline.');
    return true;
  }
  if (!['timeout', 'untimeout', 'ban', 'unban', 'kick', 'purge', 'deleteaccount', 'ipban', 'unbanip', 'audit'].includes(cmd)) return false;
  if (!me || !me.admin) { toast('Only the owner (Sho) can use mod commands. 🛡️', true); return true; }
  if (cmd === 'audit') { openAudit(); return true; }
  if (cmd === 'purge') {
    const count = Math.floor(+rest);
    if (!rest || !Number.isFinite(count) || count < 1 || count > 500) { toast('Usage: /purge 93 — deletes the last 93 messages in this chat (1–500).', true); return true; }
    if (view.kind === 'server') send({ type: 'purgeMessages', scope: 'server', serverId: view.serverId, channelId: view.channelId, count });
    else if (view.kind === 'dm') send({ type: 'purgeMessages', scope: 'dm', to: view.user, count });
    else if (view.kind === 'group') send({ type: 'purgeMessages', scope: 'group', groupId: view.id, count });
    else toast('Open a chat first, then /purge.', true);
    return true;
  }
  if (cmd === 'deleteaccount') {
    const username = rest.replace(/^@/, '').trim();
    if (!username) { toast('Usage: /deleteaccount @username', true); return true; }
    if (confirm('🗑 Permanently delete the account "' + username + '"? Their profile, friends, and messages will be erased. This cannot be undone.')) send({ type: 'deleteAccount', username });
    return true;
  }
  if (cmd === 'ipban' || cmd === 'unbanip') {
    const arg = rest.replace(/^@/, '').trim();
    if (!arg) { toast('Usage: /' + cmd + ' @username — or /' + cmd + ' 1.2.3.4', true); return true; }
    const isIp = /^(\d{1,3}\.){3}\d{1,3}$/.test(arg) || (arg.includes(':') && /^[0-9a-fA-F:]+$/.test(arg));
    modAct(cmd, isIp ? undefined : arg, null, isIp ? arg : undefined);
    return true;
  }
  if (cmd === 'timeout') {
    const m = rest.match(/^(.*?)\s+(\S+)$/);
    const username = m ? m[1].trim().replace(/^@/, '') : '';
    const mins = m ? parseDuration(m[2]) : null;
    if (!username || mins == null) { toast('Usage: /timeout @username 43m — e.g. /timeout @Mary Jane 43m (durations: 90s, 43m, 1h, 2d)', true); return true; }
    modAct('timeout', username, mins);
    return true;
  }
  const username = rest.replace(/^@/, '').trim();
  if (!username) { toast('Usage: /' + cmd + ' @username', true); return true; }
  modAct(cmd, username);
  return true;
}
// ---------- reactions ----------
function reactionPills(m) {
  if (!m.reactions?.length) return null;
  const box = el('div', 'reactions');
  for (const r of m.reactions) {
    const mine = me && r.users.some(u => escLower(u) === escLower(me.username));
    const b = el('button', 'reaction' + (mine ? ' mine-react' : ''), r.emoji + ' ' + r.users.length);
    b.title = 'React with ' + r.emoji;
    b.addEventListener('click', () => sendReaction(m, r.emoji));
    box.appendChild(b);
  }
  return box;
}
function sendScoped(type, extra) {
  const base = { type, ...extra };
  if (view.kind === 'server') send({ ...base, scope: 'server', serverId: view.serverId, channelId: view.channelId });
  else if (view.kind === 'dm') send({ ...base, scope: 'dm', to: view.user });
  else if (view.kind === 'group') send({ ...base, scope: 'group', groupId: view.id });
}
function sendReaction(m, emoji) { sendScoped('toggleReaction', { messageId: m.id, emoji }); }
function openReactionMenu(m, row) {
  document.querySelectorAll('.react-menu').forEach(n => n.remove());
  const menu = el('div', 'react-menu');
  for (const emoji of ['❤️', '🔥', '😂', '😮', '👏', '🚀', '👀']) {
    const b = el('button', '', emoji);
    b.addEventListener('click', (e) => { e.stopPropagation(); menu.remove(); sendReaction(m, emoji); });
    menu.appendChild(b);
  }
  row.appendChild(menu);
  setTimeout(() => document.addEventListener('pointerdown', function onDoc(e) {
    if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('pointerdown', onDoc); }
  }), 0);
}

// ---------- replies, search, pins, audit (remake features) ----------
function startReply(m) {
  pendingReply = { id: m.id, from: m.from, text: (m.text || (m.image ? '[image]' : '')).slice(0, 140) };
  showReplyBanner();
  $('#msgInput').focus();
}
function showReplyBanner() {
  const box = $('#replyBanner'); if (!box) return;
  box.innerHTML = ''; box.hidden = !pendingReply;
  if (!pendingReply) return;
  const s = el('span', '', '↩ Replying to @' + pendingReply.from + ': ' + pendingReply.text);
  box.appendChild(s);
  const b = el('button', '', '✕ Cancel');
  b.addEventListener('click', () => { pendingReply = null; showReplyBanner(); });
  box.appendChild(b);
}
function highlightMessage(id) {
  const node = document.querySelector(`[data-mid="${id}"]`);
  if (!node) { toast('That message is not loaded here — it may be older than the loaded history.'); return; }
  node.scrollIntoView({ block: 'center', behavior: 'smooth' });
  node.classList.remove('flash'); void node.offsetWidth; node.classList.add('flash');
  setTimeout(() => node.classList.remove('flash'), 1800);
}
function allConversations() {
  const out = [];
  for (const s of servers) for (const ch of s.channels || []) out.push({ label: '#' + ch.name + ' · ' + s.name, messages: s.history?.[ch.id] || [], go: () => openChannel(s.id, ch.id) });
  for (const g of groups) out.push({ label: g.name, messages: g.messages || [], go: () => openGroup(g.id) });
  for (const [lower, arr] of Object.entries(dms)) { const p = profiles.get(lower); out.push({ label: 'DM · ' + (p ? (p.displayName || p.username) : lower), messages: arr, go: () => openDM(p ? p.username : lower) }); }
  return out;
}
function toggleSearchPanel(force) {
  const p = $('#searchPanel'); if (!p) return;
  p.hidden = typeof force === 'boolean' ? force : !p.hidden;
  if (!p.hidden) { renderSearchResults($('#msgSearchInput').value || ''); setTimeout(() => $('#msgSearchInput').focus(), 30); }
}
function renderSearchResults(q) {
  const box = $('#msgSearchResults'); if (!box) return;
  box.innerHTML = '';
  const query = escLower(q || '').trim();
  if (!query) { box.appendChild(el('p', 'hint', 'Type to search every server, DM and group you can see.')); return; }
  let count = 0;
  for (const conv of allConversations()) {
    for (const m of conv.messages) {
      if (!escLower(m.text || '').includes(query) && !escLower(m.from).includes(query)) continue;
      count++;
      if (count > 40) break;
      const b = el('button', 'search-item');
      const meta = el('div', 's-meta', displayName(m.from) + ' · ' + fmtTime(m.ts) + ' · ' + conv.label);
      const txt = el('div', 's-text', (m.text || '[image]').slice(0, 180));
      b.appendChild(meta); b.appendChild(txt);
      b.addEventListener('click', () => { toggleSearchPanel(true); conv.go(); setTimeout(() => highlightMessage(m.id), 120); });
      box.appendChild(b);
    }
    if (count > 40) break;
  }
  if (!count) box.appendChild(el('p', 'hint', 'No messages match “' + q + '”.'));
}
function openPinned() {
  if (view.kind === 'friends' || view.kind === 'home') return toast('Open a chat first — pins live inside conversations.', true);
  renderPinned();
  $('#pinnedModal').hidden = false;
}
function renderPinned() {
  const box = $('#pinnedList'); if (!box) return;
  box.innerHTML = '';
  const pinned = currentMessages().filter(m => m.pinned);
  if (!pinned.length) { box.appendChild(el('p', 'hint', 'Nothing pinned here yet. Hover a message and hit 📌 to pin it for everyone in this chat.')); return; }
  for (const m of pinned) {
    const b = el('button', 'pinned-item');
    b.appendChild(el('div', 's-meta', displayName(m.from) + ' · ' + fmtTime(m.ts) + ' · 📌'));
    b.appendChild(el('div', 's-text', (m.text || '[image]').slice(0, 220)));
    b.addEventListener('click', () => { $('#pinnedModal').hidden = true; highlightMessage(m.id); });
    box.appendChild(b);
  }
}
function openAudit() {
  if (!me || !me.admin) return toast('Audit log is owner-only. 🛡️', true);
  renderAudit();
  $('#auditModal').hidden = false;
}
function renderAudit() {
  const box = $('#auditList'); if (!box) return;
  box.innerHTML = '';
  const rows = modState.audit || [];
  if (!rows.length) { box.appendChild(el('p', 'hint', 'No mod actions recorded yet. Bans, timeouts, purges, IP bans and deletions will appear here.')); return; }
  for (const a of rows) {
    const row = el('div', 'audit-row');
    row.appendChild(el('time', '', new Date(a.ts).toLocaleString()));
    row.appendChild(el('span', 'a-act', a.action));
    row.appendChild(el('span', '', a.actor + ' → ' + (a.target || '') + (a.detail ? ' · ' + a.detail : '')));
    box.appendChild(row);
  }
}
let audioCtx = null;
function blip() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'sine'; o.frequency.value = 660;
    g.gain.setValueAtTime(0.0001, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.08, audioCtx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.16);
    o.connect(g).connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + 0.18);
  } catch {}
}

// ---------- Ctrl+K quick switcher ----------
let paletteItems = [], paletteIndex = 0;
function openPalette() {
  if (!me) return;
  $('#paletteModal').hidden = false;
  const inp = $('#paletteInput'); inp.value = '';
  renderPalette('');
  setTimeout(() => inp.focus(), 30);
}
function closePalette() { $('#paletteModal').hidden = true; }
function setPaletteIndex(i) {
  paletteIndex = Math.max(0, Math.min(i, paletteItems.length - 1));
  document.querySelectorAll('.pal-item').forEach((n, j) => n.classList.toggle('sel', j === paletteIndex));
  const sel = document.querySelector('.pal-item.sel');
  if (sel) sel.scrollIntoView({ block: 'nearest' });
}
function renderPalette(q) {
  const box = $('#paletteResults'); if (!box) return;
  box.innerHTML = '';
  const query = escLower(q || '');
  const items = [];
  for (const s of servers) {
    items.push({ icon: s.emoji || '🌐', label: s.name, sub: 'Server', run: () => openServer(s.id, s.channels[0]?.id) });
    for (const ch of s.channels || []) items.push({ icon: '#', label: ch.name, sub: 'in ' + s.name, run: () => openChannel(s.id, ch.id) });
  }
  for (const g of groups) items.push({ icon: '👥', label: g.name, sub: 'Group chat', run: () => openGroup(g.id) });
  const dmNames = new Set([...Object.keys(dms), ...friendData.friends.map(f => escLower(f.username))]);
  for (const lower of dmNames) {
    const p = profiles.get(lower);
    if (p) items.push({ icon: '💬', label: p.displayName || p.username, sub: '@' + p.username + (online.has(p.username) ? ' • online' : ''), run: () => openDM(p.username) });
  }
  items.push({ icon: '👥', label: 'Friends', sub: 'See your friends list', run: () => openFriends('online') });
  const filtered = query ? items.filter(i => escLower(i.label + ' ' + i.sub).includes(query)) : items;
  paletteItems = filtered; paletteIndex = 0;
  if (!filtered.length) { box.appendChild(el('p', 'hint', 'No matches — try a server, channel or friend name.')); return; }
  filtered.slice(0, 30).forEach((it, i) => {
    const b = el('button', 'pal-item' + (i === 0 ? ' sel' : ''));
    b.appendChild(el('span', 'pal-icon', it.icon));
    const mid = el('span', 'pal-mid');
    mid.appendChild(el('div', 'pal-label', it.label));
    mid.appendChild(el('div', 'pal-sub', it.sub));
    b.appendChild(mid);
    b.addEventListener('click', () => { closePalette(); it.run(); });
    b.addEventListener('mouseenter', () => setPaletteIndex(i));
    box.appendChild(b);
  });
}
function activatePalette() {
  const it = paletteItems[paletteIndex];
  if (it) { closePalette(); it.run(); }
}

function openModPanel() {
  if (!me || !me.admin) return toast('Mod panel is owner-only. 🛡️', true);
  renderModList(); $('#modModal').hidden = false;
}
function renderModList() {
  const ul = $('#modUserList'); if (!ul) return;
  ul.innerHTML = '';
  const q = escLower($('#modSearch')?.value || '');
  $('#modStatusLine').textContent = '🚫 Banned: ' + (modState.banned.join(', ') || 'none') + ' · ⏱ Timed out: ' + (Object.values(modState.timeouts).map(t => t.username).join(', ') || 'none');
  const users = [...profiles.values()].sort((a, b) => ((b.admin ? 1 : 0) - (a.admin ? 1 : 0)) || a.username.localeCompare(b.username));
  for (const p of users) {
    if (q && !escLower(p.username + ' ' + p.displayName).includes(q)) continue;
    const li = el('li', 'friend-row');
    li.appendChild(makeAvatar(p.username, 42));
    const info = el('div', 'info');
    const un = el('div', 'uname', p.displayName || p.username);
    if (p.admin) un.appendChild(el('span', 'tag-owner', '👑 OWNER'));
    else if (isBannedUser(p.username)) un.appendChild(el('span', 'tag-banned', 'BANNED'));
    else if (timeoutLeft(p.username) > 0) un.appendChild(el('span', 'tag-timeout', '⏱ ' + Math.ceil(timeoutLeft(p.username) / 60000) + 'm LEFT'));
    info.appendChild(un);
    info.appendChild(el('div', 'ustatus', '@' + p.username + ' • ' + statusLabel(p)));
    li.appendChild(info);
    if (!p.admin) {
      const acts = el('div', 'mod-acts');
      const bannedNow = isBannedUser(p.username);
      const banBtn = el('button', bannedNow ? '' : 'danger', bannedNow ? 'Unban' : '🚫 Ban');
      banBtn.addEventListener('click', () => { if (bannedNow) modAct('unban', p.username); else if (confirm('Ban ' + p.username + '? They cannot log in until you unban them.')) modAct('ban', p.username); });
      acts.appendChild(banBtn);
      if (timeoutLeft(p.username) > 0) {
        const u = el('button', '', 'Remove timeout');
        u.addEventListener('click', () => modAct('untimeout', p.username));
        acts.appendChild(u);
      } else {
        for (const mins of [10, 60, 1440]) {
          const b = el('button', '', mins === 10 ? '⏱ 10m' : mins === 60 ? '⏱ 1h' : '⏱ 1d');
          b.addEventListener('click', () => modAct('timeout', p.username, mins));
          acts.appendChild(b);
        }
      }
      const kick = el('button', '', 'Kick');
      kick.addEventListener('click', () => modAct('kick', p.username));
      acts.appendChild(kick);
      li.appendChild(acts);
    }
    ul.appendChild(li);
  }
}
function messageNode(m, prev) {
  const p = profileOf(m.from);
  const mine = me && escLower(m.from) === escLower(me.username);
  const grouped = prev && escLower(prev.from) === escLower(m.from) && (m.ts - prev.ts) < 120000;
  const row = el('div', 'msg' + (mine ? ' mine' : '') + (grouped ? ' compact' : '')); row.dataset.mid = m.id;
  const avBtn = el('button'); avBtn.appendChild(makeAvatar(m.from, 40)); avBtn.addEventListener('click', () => openProfile(m.from));
  row.appendChild(avBtn);
  const body = el('div', 'body');
  const meta = el('div', 'meta');
  const author = el('span', 'author', p.displayName || m.from);
  author.addEventListener('click', () => openProfile(m.from));
  meta.appendChild(author);
  meta.appendChild(el('time', '', fmtTime(m.ts)));
  if (m.pinned) meta.appendChild(el('span', 'pin-indicator', '📌 Pinned'));
  const reactBtn = el('button', 'react-btn', '❤️');
  reactBtn.title = 'React';
  reactBtn.addEventListener('click', (e) => { e.stopPropagation(); openReactionMenu(m, row); });
  meta.appendChild(reactBtn);
  const replyBtn = el('button', 'reply-btn', '↩');
  replyBtn.title = 'Reply to this message';
  replyBtn.addEventListener('click', () => startReply(m));
  meta.appendChild(replyBtn);
  const pinBtn = el('button', 'pin-btn', '📌');
  pinBtn.title = m.pinned ? 'Unpin this message' : 'Pin this message';
  pinBtn.addEventListener('click', () => sendScoped('togglePin', { messageId: m.id }));
  meta.appendChild(pinBtn);
  body.appendChild(meta);
  if (m.replyTo) {
    const q = el('button', 'quote-block');
    const qa = el('b', '', '@' + m.replyTo.from + ' ');
    q.appendChild(qa);
    q.appendChild(document.createTextNode((m.replyTo.text || '[image]').slice(0, 140)));
    q.addEventListener('click', () => highlightMessage(m.replyTo.id));
    body.appendChild(q);
  }
  const imgUrl = m.image || extractImageUrl(m.text);
  if (m.text && m.text.trim() !== imgUrl) body.appendChild(el('div', 'text', m.text));
  if (imgUrl) {
    const img = el('img', 'msg-image');
    img.src = imgUrl; img.alt = 'shared image'; img.loading = 'lazy';
    img.addEventListener('click', () => { $('#imgOverlayImg').src = imgUrl; $('#imgOverlay').hidden = false; });
    img.addEventListener('error', () => img.remove());
    body.appendChild(img);
  }
  const rp = reactionPills(m);
  if (rp) body.appendChild(rp);
  row.appendChild(body);
  if (mine || me?.admin) { // delete your own message — or anyone's, if you're the owner
    const del = el('button', 'del', mine ? '🗑 Delete' : '🛡️ Delete');
    del.addEventListener('click', () => {
      const base = { type: 'deleteMessage', messageId: m.id };
      if (view.kind === 'server') send({ ...base, scope: 'server', serverId: view.serverId, channelId: view.channelId });
      else if (view.kind === 'dm') send({ ...base, scope: 'dm', to: view.user });
      else if (view.kind === 'group') send({ ...base, scope: 'group', groupId: view.id });
    });
    row.appendChild(del);
  }
  return row;
}
function appendMessage(m) {
  const box = $('#messages');
  box.querySelector('.empty')?.remove();
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
  const arr = currentMessages();
  const prev = arr.length > 1 && arr[arr.length - 1].id === m.id ? arr[arr.length - 2] : null;
  if (me && escLower(m.from) !== escLower(me.username) && localStorage.getItem('ember_sound') === '1') blip();
  box.appendChild(messageNode(m, prev));
  if (nearBottom) box.scrollTop = box.scrollHeight;
}

// ---------- profile popup ----------
function openProfile(username) {
  const p = profileOf(username);
  const card = $('#profileCard'); card.innerHTML = '';
  const banner = el('div', 'profile-banner banner-' + (p.banner || 'none'));
  card.appendChild(banner);
  const body = el('div', 'profile-body');
  const row = el('div', 'profile-avatar-row');
  const avWrap = el('div', ''); avWrap.appendChild(makeAvatar(username, 92)); avWrap.firstChild.classList.add('big');
  row.appendChild(avWrap);
  body.appendChild(row);
  body.appendChild(el('div', 'profile-name', p.displayName || username));
  body.appendChild(el('div', 'profile-username', '@' + username + ' • ' + statusLabel(p)));
  if (p.bio) { const box = el('div', 'profile-box'); box.appendChild(el('h4', '', 'About me')); box.appendChild(el('div', 'profile-bio', p.bio)); body.appendChild(box); }
  if (p.customStatus) body.appendChild(el('div', 'custom-status-line', p.customStatus));
  {
    const mutualFriends = (p.friends || []).filter(u => friendData.friends.some(f => escLower(f.username) === escLower(u)));
    if (mutualFriends.length) {
      const box = el('div', 'profile-box'); box.appendChild(el('h4', '', 'Mutual friends'));
      const chips = el('div', 'mutual-chips');
      for (const u of mutualFriends.slice(0, 12)) chips.appendChild(el('span', '', u));
      box.appendChild(chips); body.appendChild(box);
    }
    const mutualServers = servers.filter(s => (s.members || []).some(x => escLower(x.username || x) === escLower(me.username)) && (s.members || []).some(x => escLower(x.username || x) === escLower(username)));
    if (mutualServers.length) {
      const box = el('div', 'profile-box'); box.appendChild(el('h4', '', 'Shared servers'));
      const chips = el('div', 'mutual-chips');
      for (const s of mutualServers.slice(0, 12)) chips.appendChild(el('span', '', (s.emoji || '🌐') + ' ' + s.name));
      box.appendChild(chips); body.appendChild(box);
    }
    if (p.createdAt) {
      const box = el('div', 'profile-box'); box.appendChild(el('h4', '', 'Member since'));
      box.appendChild(el('div', '', new Date(p.createdAt).toLocaleDateString([], { year: 'numeric', month: 'long', day: 'numeric' })));
      body.appendChild(box);
    }
  }
  const isMe = escLower(username) === escLower(me.username);
  const acts = el('div', 'profile-actions');
  if (!isMe) {
    const isFriend = friendData.friends.some(f => escLower(f.username) === escLower(username));
    const msg = el('button', 'btn-accent', '💬 Message'); msg.addEventListener('click', () => { closeOverlay('profilePopup'); openDM(username); }); acts.appendChild(msg);
    if (!isFriend) { const add = el('button', 'btn-ghost', '+ Add friend'); add.addEventListener('click', () => send({ type: 'friendRequest', to: username })); acts.appendChild(add); }
    else { const rem = el('button', 'btn-ghost', 'Remove friend'); rem.addEventListener('click', () => { if (confirm('Remove friend?')) { send({ type: 'friendRemove', username }); closeOverlay('profilePopup'); } }); acts.appendChild(rem); }
    if (me.admin && !p.admin) acts.appendChild(el('span', 'hint', '⌨️ Mod: /timeout @' + username + ' 43m · /ban @' + username + ' · /ipban @' + username));
  } else {
    const edit = el('button', 'btn-accent', '✏️ Edit profile'); edit.addEventListener('click', () => { closeOverlay('profilePopup'); openSettings(); }); acts.appendChild(edit);
  }
  body.appendChild(acts);
  card.appendChild(body);
  $('#profilePopup').hidden = false;
}
function closeOverlay(id) { document.getElementById(id).hidden = true; }

// ---------- settings ----------
function openSettings() {
  draftProfile = { ...me };
  $('#setDisplayName').value = me.displayName || me.username;
  $('#setUsername').value = me.username;
  $('#setStatus').value = me.status || 'online';
  $('#setBio').value = me.bio || '';
  $('#setCustomStatus').value = me.customStatus || '';
  const st = $('#soundToggle'); if (st) st.checked = localStorage.getItem('ember_sound') === '1';
  renderPickers(); renderPreview();
  $('#settingsModal').hidden = false;
}
function renderPickers() {
  const dp = $('#decorationPicker'); dp.innerHTML = '';
  for (const [id, label] of DECORATIONS) {
    const b = el('button', (draftProfile.decoration === id ? 'selected' : ''), label);
    b.addEventListener('click', () => { draftProfile.decoration = id; renderPickers(); renderPreview(); });
    dp.appendChild(b);
  }
  const bp = $('#bannerPicker'); bp.innerHTML = '';
  for (const [id, label] of BANNERS) {
    const b = el('button', 'banner-' + id + (draftProfile.banner === id ? ' selected' : ''), label);
    b.style.color = id === 'none' ? '' : '#fff';
    b.addEventListener('click', () => { draftProfile.banner = id; renderPickers(); renderPreview(); });
    bp.appendChild(b);
  }
  const tp = $('#themePicker'); tp.innerHTML = '';
  for (const [id, label] of THEMES) {
    const b = el('button', 'theme-card theme-' + id + (document.documentElement.dataset.theme === id ? ' selected' : ''), label);
    b.addEventListener('click', () => { applyTheme(id, true); send({ type: 'setProfile', theme: id }); renderPickers(); });
    tp.appendChild(b);
  }
}
function renderPreview() {
  const wrap = $('#previewCard'); wrap.innerHTML = '';
  const preview = { ...draftProfile, displayName: $('#setDisplayName').value || draftProfile.username, bio: $('#setBio').value, status: $('#setStatus').value, customStatus: $('#setCustomStatus').value };
  const old = profiles.get(escLower(me.username));
  profiles.set(escLower(me.username), preview);
  const card = el('div', 'profile-card');
  card.appendChild(el('div', 'profile-banner banner-' + (preview.banner || 'none')));
  const body = el('div', 'profile-body');
  const row = el('div', 'profile-avatar-row'); const w = el('div'); w.appendChild(makeAvatar(me.username, 80)); w.firstChild.classList.add('big'); row.appendChild(w);
  body.appendChild(row);
  body.appendChild(el('div', 'profile-name', preview.displayName));
  body.appendChild(el('div', 'profile-username', '@' + me.username));
  if (preview.customStatus) body.appendChild(el('div', 'custom-status-line', preview.customStatus));
  if (preview.bio) { const box = el('div', 'profile-box'); box.appendChild(el('h4', '', 'About me')); box.appendChild(el('div', 'profile-bio', preview.bio)); body.appendChild(box); }
  card.appendChild(body); wrap.appendChild(card);
  if (old) profiles.set(escLower(me.username), old);
}
function saveProfileFromSettings() {
  draftProfile.displayName = $('#setDisplayName').value.trim() || me.username;
  draftProfile.bio = $('#setBio').value.trim();
  draftProfile.status = $('#setStatus').value;
  draftProfile.customStatus = $('#setCustomStatus').value.trim();
  send({ type: 'setProfile', displayName: draftProfile.displayName, bio: draftProfile.bio, status: draftProfile.status, customStatus: draftProfile.customStatus, decoration: draftProfile.decoration, banner: draftProfile.banner, avatar: draftProfile.avatar });
  toast('Profile saved!');
  closeOverlay('settingsModal');
}
async function handleAvatarFile(file) {
  if (!file) return;
  try {
    const url = URL.createObjectURL(file);
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    const size = 160, c = document.createElement('canvas'); c.width = c.height = size;
    const ctx = c.getContext('2d');
    const s = Math.min(img.width, img.height);
    ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
    URL.revokeObjectURL(url);
    draftProfile.avatar = c.toDataURL('image/jpeg', 0.82);
    const old = profiles.get(escLower(me.username));
    profiles.set(escLower(me.username), { ...me, avatar: draftProfile.avatar });
    renderPreview();
    if (old) profiles.set(escLower(me.username), old);
    toast('Picture ready — click “Save profile”');
  } catch { toast('Could not read that image.', true); }
}

// ---------- typing ----------
let lastTypingSent = 0;
function maybeSendTyping() {
  const now = Date.now(); if (now - lastTypingSent < 1800) return; lastTypingSent = now;
  if (view.kind === 'server') send({ type: 'typing', scope: 'server', serverId: view.serverId, channelId: view.channelId });
  else if (view.kind === 'dm') send({ type: 'typing', scope: 'dm', to: view.user });
  else if (view.kind === 'group') send({ type: 'typing', scope: 'group', groupId: view.id });
}
function showTyping(m) {
  const active =
    (m.scope === 'server' && view.kind === 'server' && view.serverId === m.serverId && view.channelId === m.channelId) ||
    (m.scope === 'dm' && view.kind === 'dm' && escLower(view.user) === escLower(m.username)) ||
    (m.scope === 'group' && view.kind === 'group' && view.id === m.groupId);
  if (!active) return;
  const bar = $('#typingBar');
  bar.textContent = displayName(m.username) + ' is typing…';
  clearTimeout(typingTimers[m.username]);
  typingTimers[m.username] = setTimeout(() => { if (bar.textContent.includes(displayName(m.username))) bar.textContent = ''; }, 2600);
}

// ---------- server / group modals ----------
function renderJoinServers() {
  const ul = $('#joinServerList'); ul.innerHTML = '';
  const mine = new Set(servers.map(s => s.id));
  const list = allServers.filter(s => !mine.has(s.id));
  if (!list.length) { ul.appendChild(el('li', 'hint', 'No other public servers yet — create one above!')); return; }
  for (const s of list) {
    const li = el('li');
    const b = el('button', 'user-row');
    const av = el('div', 'avatar', s.emoji || '🔥'); av.style.cssText = `width:36px;height:36px;background:${s.color || 'var(--bg4)'}`;
    b.appendChild(av);
    const mid = el('span'); mid.appendChild(el('div', 'uname', s.name)); mid.appendChild(el('div', 'ustatus', s.members.length + ' members'));
    b.appendChild(mid);
    const join = el('span', 'pill', 'Join'); b.appendChild(join);
    b.addEventListener('click', () => { send({ type: 'joinServer', serverId: s.id }); closeOverlay('serverModal'); });
    li.appendChild(b); ul.appendChild(li);
  }
}
function renderGroupPicker() {
  const box = $('#groupMemberPick'); box.innerHTML = '';
  const people = [...friendData.friends];
  for (const f of online) { const p = profileOf(f); if (!people.some(x => escLower(x.username) === escLower(f)) && escLower(f) !== escLower(me.username)) people.push(p); }
  if (!people.length) { box.appendChild(el('p', 'hint', 'Add a friend first (or wait for someone to come online), then you can make a group chat.')); return; }
  for (const p of people) {
    const label = el('label', 'check-row');
    const cb = el('input'); cb.type = 'checkbox'; cb.value = p.username;
    label.appendChild(cb); label.appendChild(makeAvatar(p.username, 32)); label.appendChild(el('span', '', (p.displayName || p.username) + ' (@' + p.username + ')'));
    box.appendChild(label);
  }
}

// ---------- events ----------
let authMode = 'login';
function setAuthMode(mode) {
  authMode = mode;
  $('#loginTabBtn').classList.toggle('active', mode === 'login');
  $('#signupTabBtn').classList.toggle('active', mode === 'register');
  $('#confirmRow').hidden = mode !== 'register';
  $('#authSubmitBtn').textContent = mode === 'register' ? 'Create account' : 'Log in';
  $('#pwInput').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
  $('#loginHint').textContent = mode === 'register'
    ? 'Create your account — your password keeps your username yours. 6+ characters.'
    : 'Welcome back 👋 Your username is how friends find you.';
}
$('#loginTabBtn').addEventListener('click', () => setAuthMode('login'));
$('#signupTabBtn').addEventListener('click', () => setAuthMode('register'));
$('#loginForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('#nameInput').value.trim();
  const pw = $('#pwInput').value;
  if (!name || !pw) return;
  if (authMode === 'register') {
    if (pw.length < 6) return toast('Password must be at least 6 characters.', true);
    if (pw !== $('#confirmPwInput').value) return toast('Passwords do not match.', true);
  }
  localStorage.setItem('ember_username', name);
  auth(authMode, name, pw);
});
$('#logoutBtn').addEventListener('click', logout);
$('#changePwBtn').addEventListener('click', () => {
  const cur = $('#currentPwInput').value, np = $('#newPwInput').value;
  if (!cur || !np) return toast('Fill in both password fields.', true);
  if (np.length < 6) return toast('New password must be at least 6 characters.', true);
  send({ type: 'changePassword', currentPassword: cur, newPassword: np });
  $('#currentPwInput').value = ''; $('#newPwInput').value = '';
});
$('#deleteAccountBtn').addEventListener('click', () => {
  if (!me) return;
  if (confirm('🗑 Permanently delete your EmberChat account?\n\nYour profile, friends, and messages will be erased. This cannot be undone.')) {
    send({ type: 'deleteAccount', username: me.username });
  }
});
$('#homeBtn').addEventListener('click', () => openFriends(friendTab));
document.querySelectorAll('#homePanel .side-nav[data-friendtab]').forEach(b => b.addEventListener('click', () => openFriends(b.dataset.friendtab)));
$('#addFriendNav').addEventListener('click', () => openFriends('add'));
document.querySelectorAll('#friendsTabs button').forEach(b => b.addEventListener('click', () => { friendTab = b.dataset.friendtab; renderMain(); }));
$('#friendSearch').addEventListener('input', renderGroupsAndDMs);
$('#menuBtn').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
$('#addFriendForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('#addFriendInput').value.trim(); if (!v) return;
  send({ type: 'friendRequest', to: v });
  $('#addFriendInput').value = '';
  friendTab = 'pending'; renderMain();
});
$('#sendForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const inp = $('#msgInput'); const text = inp.value.trim();
  if (!text && !pendingImage) return;
  if (!pendingImage && text.startsWith('/') && handleSlashCommand(text)) { inp.value = ''; inp.focus(); return; }
  const payload = { type: 'sendMessage', text };
  if (pendingImage) payload.image = pendingImage;
  if (pendingReply) payload.replyTo = pendingReply;
  if (view.kind === 'server') send({ ...payload, scope: 'server', serverId: view.serverId, channelId: view.channelId });
  else if (view.kind === 'dm') send({ ...payload, scope: 'dm', to: view.user });
  else if (view.kind === 'group') send({ ...payload, scope: 'group', groupId: view.id });
  else return;
  pendingImage = null; showAttachPreview();
  pendingReply = null; showReplyBanner();
  const f = $('#imageFile'); if (f) f.value = '';
  inp.value = ''; inp.focus();
});
$('#imageBtn').addEventListener('click', () => $('#imageFile').click());
$('#imageFile').addEventListener('change', (e) => { processImageFile(e.target.files[0]); });
const chatViewEl = $('#chatView');
chatViewEl.addEventListener('dragover', (e) => e.preventDefault());
chatViewEl.addEventListener('drop', (e) => {
  e.preventDefault();
  const file = [...(e.dataTransfer?.files || [])].find(f => f.type.startsWith('image/'));
  if (file) processImageFile(file);
});
document.addEventListener('paste', (e) => {
  if ($('#app').hidden || view.kind === 'friends' || view.kind === 'home') return;
  const file = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith('image/'));
  if (file) { e.preventDefault(); processImageFile(file); }
});
$('#imgOverlay').addEventListener('click', () => { $('#imgOverlay').hidden = true; });
let gifTimer = null, gifLoaded = false;
$('#gifBtn').addEventListener('click', () => {
  const p = $('#gifPicker'); p.hidden = !p.hidden;
  if (!p.hidden) { $('#emojiPicker').hidden = true; if (!gifLoaded) { gifLoaded = true; loadGifs(''); } setTimeout(() => $('#gifSearch').focus(), 50); }
});
$('#gifCloseBtn').addEventListener('click', () => { $('#gifPicker').hidden = true; });
$('#gifSearch').addEventListener('input', (e) => {
  clearTimeout(gifTimer);
  gifTimer = setTimeout(() => loadGifs(e.target.value.trim()), 450);
});
// (no mod panel — moderation is done with chat slash commands, see handleSlashCommand)
$('#msgInput').addEventListener('input', maybeSendTyping);
$('#msgSearchInput').addEventListener('input', (e) => renderSearchResults(e.target.value));
$('#messages').addEventListener('scroll', () => {
  const b = $('#messages');
  $('#jumpBtn').hidden = (b.scrollHeight - b.scrollTop - b.clientHeight) < 260;
}, { passive: true });
$('#jumpBtn').addEventListener('click', () => {
  const b = $('#messages');
  b.scrollTo({ top: b.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
});
$('#setCustomStatus').addEventListener('input', renderPreview);
$('#soundToggle').addEventListener('change', (e) => {
  localStorage.setItem('ember_sound', e.target.checked ? '1' : '0');
  if (e.target.checked) blip();
});
$('#emojiBtn').addEventListener('click', () => {
  const p = $('#emojiPicker'); p.hidden = !p.hidden;
  if (!p.hidden && !p.children.length) for (const em of EMOJIS) { const b = el('button', '', em); b.addEventListener('click', () => { $('#msgInput').value += em; $('#msgInput').focus(); }); p.appendChild(b); }
});
$('#meProfileBtn').addEventListener('click', () => me && openProfile(me.username));
$('#settingsBtn').addEventListener('click', openSettings);
$('#themeBtn').addEventListener('click', openSettings);
$('#saveProfileBtn').addEventListener('click', saveProfileFromSettings);
$('#setDisplayName').addEventListener('input', renderPreview);
$('#setBio').addEventListener('input', renderPreview);
$('#setStatus').addEventListener('change', renderPreview);
$('#uploadAvatarBtn').addEventListener('click', () => $('#avatarFile').click());
$('#avatarFile').addEventListener('change', (e) => handleAvatarFile(e.target.files[0]));
$('#removeAvatarBtn').addEventListener('click', () => { draftProfile.avatar = null; const old = profiles.get(escLower(me.username)); profiles.set(escLower(me.username), { ...me, avatar: null }); renderPreview(); if (old) profiles.set(escLower(me.username), old); });
$('#addServerBtn').addEventListener('click', () => {
  renderJoinServers();
  const ec = $('#emojiChoices'); ec.innerHTML = '';
  for (const em of SERVER_EMOJIS) { const b = el('button', '', em); b.addEventListener('click', () => { $('#newServerEmoji').value = em; }); ec.appendChild(b); }
  const cc = $('#colorChoices'); cc.innerHTML = '';
  for (const c of SERVER_COLORS) { const b = el('button', (pickedServerColor === c ? 'selected' : ''), '●'); b.style.color = c; b.addEventListener('click', () => { pickedServerColor = c; document.querySelectorAll('#colorChoices button').forEach(x => x.classList.remove('selected')); b.classList.add('selected'); }); cc.appendChild(b); }
  $('#serverModal').hidden = false;
});
$('#createServerBtn').addEventListener('click', () => {
  const name = $('#newServerName').value.trim(); if (!name) return toast('Give your server a name.', true);
  send({ type: 'createServer', name, emoji: $('#newServerEmoji').value.trim() || '🔥', color: pickedServerColor });
  $('#newServerName').value = ''; closeOverlay('serverModal');
});
$('#newServerName').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#createServerBtn').click(); });
$('#newChannelBtn').addEventListener('click', () => { $('#channelModal').hidden = false; setTimeout(() => $('#newChannelName').focus(), 40); });
$('#createChannelBtn').addEventListener('click', () => {
  const name = $('#newChannelName').value.trim(); if (!name) return toast('Channel name is empty.', true);
  send({ type: 'createChannel', serverId: view.serverId, name });
  $('#newChannelName').value = ''; closeOverlay('channelModal');
});
$('#leaveServerBtn').addEventListener('click', () => {
  if (view.serverId === 'home') return toast('🌐 Global Chat is permanent — you can’t leave it.');
  if (confirm('Leave this server?')) { const id = view.serverId; send({ type: 'leaveServer', serverId: id }); setTimeout(() => openFriends('online'), 120); }
});
$('#newGroupBtn').addEventListener('click', () => { renderGroupPicker(); $('#groupModal').hidden = false; });
$('#createGroupBtn').addEventListener('click', () => {
  const members = [...document.querySelectorAll('#groupMemberPick input:checked')].map(i => i.value);
  if (!members.length) return toast('Pick at least one person.', true);
  send({ type: 'createGroupDm', name: $('#newGroupName').value.trim(), members });
  $('#newGroupName').value = ''; closeOverlay('groupModal');
});
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => closeOverlay(b.dataset.close)));
document.querySelectorAll('.overlay').forEach(o => o.addEventListener('click', (e) => { if (e.target === o) o.hidden = true; }));
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
  if (e.key === '?' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) { e.preventDefault(); $('#shortcutsModal').hidden = false; }
  if (e.key === 'Escape') document.querySelectorAll('.overlay').forEach(o => o.hidden = true);
});
$('#paletteInput').addEventListener('input', (e) => renderPalette(e.target.value));
$('#paletteInput').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); setPaletteIndex(paletteIndex + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); setPaletteIndex(paletteIndex - 1); }
  else if (e.key === 'Enter') { e.preventDefault(); activatePalette(); }
});

// ---------- animated canvas starfield (galaxy theme; pauses when hidden / reduced-motion) ----------
(function initStarfield() {
  const cv = $('#starCanvas'); if (!cv) return;
  const ctx = cv.getContext('2d');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let W = 0, H = 0, stars = [], shoots = [], raf = null, tx = 0, ty = 0, px = 0, py = 0, lastShoot = 0;
  const COLORS = ['#ffffff', '#c4b5fd', '#a5f3fc', '#f9a8d4', '#fde68a'];
  function resize() {
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    W = innerWidth; H = innerHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = W < 700 ? 80 : 140;
    stars = Array.from({ length: n }, () => ({ x: Math.random() * W, y: Math.random() * H, r: Math.random() * 1.5 + .3, depth: Math.random() * .85 + .15, tw: Math.random() * 6.28, sp: Math.random() * .02 + .004, c: COLORS[(Math.random() * COLORS.length) | 0] }));
  }
  function draw(now) {
    ctx.clearRect(0, 0, W, H);
    px += (tx - px) * .045; py += (ty - py) * .045;
    for (const s of stars) {
      s.y += s.sp * s.depth * 3; s.tw += .02;
      if (s.y > H + 2) { s.y = -2; s.x = Math.random() * W; }
      const a = .35 + .55 * Math.abs(Math.sin(s.tw));
      ctx.globalAlpha = a;
      ctx.fillStyle = s.c;
      ctx.beginPath();
      ctx.arc(s.x + px * s.depth * 14, s.y + py * s.depth * 14, s.r, 0, 6.283);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (now - lastShoot > 7000 && Math.random() < .004) {
      shoots.push({ x: W * (.65 + Math.random() * .3), y: H * Math.random() * .3, vx: -(5 + Math.random() * 4), vy: 2.5 + Math.random() * 1.5, life: 1 });
      lastShoot = now;
    }
    shoots = shoots.filter(sh => sh.life > 0);
    for (const sh of shoots) {
      sh.x += sh.vx; sh.y += sh.vy; sh.life -= .016;
      const grad = ctx.createLinearGradient(sh.x, sh.y, sh.x - sh.vx * 14, sh.y - sh.vy * 14);
      grad.addColorStop(0, 'rgba(255,255,255,' + Math.max(0, sh.life) + ')');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.strokeStyle = grad; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(sh.x, sh.y); ctx.lineTo(sh.x - sh.vx * 14, sh.y - sh.vy * 14); ctx.stroke();
    }
  }
  function loop(now) {
    if (document.documentElement.dataset.theme === 'galaxy' && !document.hidden) draw(now || 0);
    raf = requestAnimationFrame(loop);
  }
  resize();
  addEventListener('resize', resize);
  addEventListener('pointermove', (e) => { tx = e.clientX / innerWidth - .5; ty = e.clientY / innerHeight - .5; }, { passive: true });
  if (reduced) { draw(0); }
  else { raf = requestAnimationFrame(loop); }
})();

// restore last username for convenience + stay logged in with the saved session token
const savedName = localStorage.getItem('ember_username');
if (savedName) $('#nameInput').value = savedName;
applyTheme(preferredTheme());
if (localStorage.getItem('ember_token')) connectSaved();
