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

function profileOf(username) { return profiles.get(escLower(username)) || { username, displayName: username, bio: '', status: 'online', avatar: null, decoration: 'none', banner: 'none', color: 200 }; }
function displayName(username) { return profileOf(username).displayName || username; }
function statusLabel(p) {
  if (!online.has(p.username)) return 'Offline';
  return p.status === 'idle' ? 'Idle' : p.status === 'dnd' ? 'Do not disturb' : p.status === 'offline' ? 'Invisible' : 'Online';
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
  const savedTheme = localStorage.getItem('ember_theme');
  applyTheme(savedTheme || me.theme || 'galaxy');
  $('#login').hidden = true; $('#app').hidden = false;
  renderMeBar(); renderRail();
  if (view.kind === 'home') { // on (re)connect, land in Galaxy HQ #general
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
function applyTheme(t) { document.documentElement.dataset.theme = t; localStorage.setItem('ember_theme', t); }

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
  const members = [...s.members].sort((a, b) => (online.has(b) - online.has(a)) || a.localeCompare(b));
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
  unread.delete('server:' + serverId + ':' + cid);
  setView({ kind: 'server', serverId, channelId: cid });
}
function openChannel(serverId, channelId) { unread.delete('server:' + serverId + ':' + channelId); setView({ kind: 'server', serverId, channelId }); }
function openDM(username) { unread.delete('dm:' + escLower(username)); if (!dms[escLower(username)]) dms[escLower(username)] = []; setView({ kind: 'dm', user: username }); }
function openGroup(id) { unread.delete('group:' + id); setView({ kind: 'group', id }); }
function openFriends(tab) { friendTab = tab || friendTab; setView({ kind: 'friends' }); }

// ---------- main area ----------
function currentMessages() {
  if (view.kind === 'server') { const s = servers.find(x => x.id === view.serverId); return s?.history?.[view.channelId] || []; }
  if (view.kind === 'dm') return dms[escLower(view.user)] || [];
  if (view.kind === 'group') return groups.find(g => g.id === view.id)?.messages || [];
  return [];
}
function currentTitle() {
  if (view.kind === 'server') { const s = servers.find(x => x.id === view.serverId); const c = s?.channels.find(x => x.id === view.channelId); return ['#' + (c?.name || ''), (c?.topic || s?.name || '') + ' • ' + (s?.members.length || 0) + ' members']; }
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
  for (const m of msgs) {
    const day = new Date(m.ts).toDateString();
    if (day !== lastDay) { lastDay = day; prev = null; const s = el('div', 'day-sep', new Date(m.ts).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })); box.appendChild(s); }
    box.appendChild(messageNode(m, prev));
    prev = m;
  }
  box.scrollTop = box.scrollHeight;
}
function renderMessagesAuthors() { /* display names resolve live on re-render; cheap full re-render only on profile change */ if (view.kind !== 'friends') renderMessages(); }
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
  body.appendChild(meta);
  body.appendChild(el('div', 'text', m.text));
  row.appendChild(body);
  if (mine) {
    const del = el('button', 'del', '🗑 Delete');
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
  const isMe = escLower(username) === escLower(me.username);
  const acts = el('div', 'profile-actions');
  if (!isMe) {
    const isFriend = friendData.friends.some(f => escLower(f.username) === escLower(username));
    const msg = el('button', 'btn-accent', '💬 Message'); msg.addEventListener('click', () => { closeOverlay('profilePopup'); openDM(username); }); acts.appendChild(msg);
    if (!isFriend) { const add = el('button', 'btn-ghost', '+ Add friend'); add.addEventListener('click', () => send({ type: 'friendRequest', to: username })); acts.appendChild(add); }
    else { const rem = el('button', 'btn-ghost', 'Remove friend'); rem.addEventListener('click', () => { if (confirm('Remove friend?')) { send({ type: 'friendRemove', username }); closeOverlay('profilePopup'); } }); acts.appendChild(rem); }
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
    b.addEventListener('click', () => { applyTheme(id); send({ type: 'setProfile', theme: id }); renderPickers(); });
    tp.appendChild(b);
  }
}
function renderPreview() {
  const wrap = $('#previewCard'); wrap.innerHTML = '';
  const preview = { ...draftProfile, displayName: $('#setDisplayName').value || draftProfile.username, bio: $('#setBio').value, status: $('#setStatus').value };
  const old = profiles.get(escLower(me.username));
  profiles.set(escLower(me.username), preview);
  const card = el('div', 'profile-card');
  card.appendChild(el('div', 'profile-banner banner-' + (preview.banner || 'none')));
  const body = el('div', 'profile-body');
  const row = el('div', 'profile-avatar-row'); const w = el('div'); w.appendChild(makeAvatar(me.username, 80)); w.firstChild.classList.add('big'); row.appendChild(w);
  body.appendChild(row);
  body.appendChild(el('div', 'profile-name', preview.displayName));
  body.appendChild(el('div', 'profile-username', '@' + me.username));
  if (preview.bio) { const box = el('div', 'profile-box'); box.appendChild(el('h4', '', 'About me')); box.appendChild(el('div', 'profile-bio', preview.bio)); body.appendChild(box); }
  card.appendChild(body); wrap.appendChild(card);
  if (old) profiles.set(escLower(me.username), old);
}
function saveProfileFromSettings() {
  draftProfile.displayName = $('#setDisplayName').value.trim() || me.username;
  draftProfile.bio = $('#setBio').value.trim();
  draftProfile.status = $('#setStatus').value;
  send({ type: 'setProfile', displayName: draftProfile.displayName, bio: draftProfile.bio, status: draftProfile.status, decoration: draftProfile.decoration, banner: draftProfile.banner, avatar: draftProfile.avatar });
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
  const inp = $('#msgInput'); const text = inp.value.trim(); if (!text) return;
  if (view.kind === 'server') send({ type: 'sendMessage', scope: 'server', serverId: view.serverId, channelId: view.channelId, text });
  else if (view.kind === 'dm') send({ type: 'sendMessage', scope: 'dm', to: view.user, text });
  else if (view.kind === 'group') send({ type: 'sendMessage', scope: 'group', groupId: view.id, text });
  else return;
  inp.value = ''; inp.focus();
});
$('#msgInput').addEventListener('input', maybeSendTyping);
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
  if (view.serverId === 'home') return toast('You can’t leave Ember HQ 🙂');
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
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.querySelectorAll('.overlay').forEach(o => o.hidden = true); });

// restore last username for convenience + stay logged in with the saved session token
const savedName = localStorage.getItem('ember_username');
if (savedName) $('#nameInput').value = savedName;
applyTheme(localStorage.getItem('ember_theme') || 'galaxy');
if (localStorage.getItem('ember_token')) connectSaved();
