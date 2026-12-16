'use strict';
/* Blockyard panel front end: vanilla JS, hash routing, no build step. */

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const S = { servers: [], system: null, stats: {}, history: {}, route: { page: 'home' }, es: null, consoleId: null, filePath: '' };

const STATUS = {
  online: 'Online', offline: 'Offline', starting: 'Starting', installing: 'Installing', stopping: 'Stopping',
  restarting: 'Restarting', crashed: 'Crashed', 'backing-up': 'Backing up', restoring: 'Restoring',
};
const TYPES = {
  PAPER: { name: 'Paper', desc: 'Fast, supports plugins. Best for most servers.', rec: true },
  VANILLA: { name: 'Vanilla', desc: 'The official server, unmodified.' },
  FABRIC: { name: 'Fabric', desc: 'Lightweight mod loader for modern mods.' },
  PURPUR: { name: 'Purpur', desc: 'Paper with extra gameplay options.' },
  FORGE: { name: 'Forge', desc: 'Classic mod loader for big modpacks.' },
  NEOFORGE: { name: 'NeoForge', desc: 'Modern successor to Forge for newer modpacks.' },
};
const CROSSPLAY = ['PAPER', 'PURPUR', 'FABRIC'];
const LIVEMAP = ['PAPER', 'PURPUR', 'FABRIC', 'FORGE', 'NEOFORGE'];
const PLUGIN_TYPES = ['PAPER', 'PURPUR'];
// Same rules as the server: compare versions like 1.8.9 and 26.3.
const verParts = v => String(v).split(/[.\-]/).map(x => parseInt(x, 10)).filter(n => !isNaN(n));
function versionAtLeast(v, min) {
  if (!v || /^(LATEST|SNAPSHOT)$/i.test(v)) return true;
  const a = verParts(v), b = verParts(min);
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return true;
}
function crossplayAllowed(type, version) {
  if (!CROSSPLAY.includes(type)) return false;
  return versionAtLeast(version, type === 'FABRIC' ? '26.1' : '1.17');
}
function crossplayNote(type, version) {
  if (!CROSSPLAY.includes(type)) return 'Available with Paper, Purpur or Fabric.';
  if (!crossplayAllowed(type, version)) return type === 'FABRIC' ? 'Crossplay on Fabric needs the latest Minecraft version.' : 'Crossplay needs Minecraft 1.17 or newer.';
  return null;
}

const ICON = {
  plus: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>',
  play: '<svg viewBox="0 0 24 24" width="15" height="15"><path d="M7 5v14l12-7z" fill="currentColor"/></svg>',
  stop: '<svg viewBox="0 0 24 24" width="15" height="15"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>',
  restart: '<svg viewBox="0 0 24 24" width="15" height="15"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  kill: '<svg viewBox="0 0 24 24" width="15" height="15"><path d="M13 2 4 14h7l-1 8 9-12h-7z" fill="currentColor"/></svg>',
  copy: '<svg viewBox="0 0 24 24" width="16" height="16"><rect x="9" y="9" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  cpu: '<svg viewBox="0 0 24 24" width="16" height="16"><rect x="6" y="6" width="12" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3" stroke="currentColor" stroke-width="2"/></svg>',
  mem: '<svg viewBox="0 0 24 24" width="16" height="16"><rect x="3" y="7" width="18" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M7 11v2M11 11v2M15 11v2M7 17v3M17 17v3" stroke="currentColor" stroke-width="2"/></svg>',
  disk: '<svg viewBox="0 0 24 24" width="16" height="16"><ellipse cx="12" cy="6" rx="8" ry="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  users: '<svg viewBox="0 0 24 24" width="16" height="16"><circle cx="9" cy="8" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M2 21c0-4 3-6 7-6s7 2 7 6M16 4a4 4 0 0 1 0 8M22 21c0-3-1.5-5-4-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  server: '<svg viewBox="0 0 24 24" width="16" height="16"><rect x="3" y="4" width="18" height="7" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><rect x="3" y="13" width="18" height="7" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M7 7.5h.01M7 16.5h.01" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>',
  clock: '<svg viewBox="0 0 24 24" width="16" height="16"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7v5l3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  folder: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" fill="#e8b04a"/></svg>',
  file: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M6 3h8l4 4v14H6z" fill="none" stroke="#8a93ab" stroke-width="1.8" stroke-linejoin="round"/><path d="M14 3v4h4" fill="none" stroke="#8a93ab" stroke-width="1.8"/></svg>',
  terminal: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M4 6l6 6-6 6M12 19h8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  map: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  gear: '<svg viewBox="0 0 24 24" width="16" height="16"><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  box: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 4 9-4M12 11v10" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  puzzle: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M10 3a2 2 0 0 1 4 0v2h4a1 1 0 0 1 1 1v4h-2a2 2 0 0 0 0 4h2v4a1 1 0 0 1-1 1h-4v-2a2 2 0 0 0-4 0v2H6a1 1 0 0 1-1-1v-4h2a2 2 0 0 0 0-4H5V6a1 1 0 0 1 1-1h4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  download: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 4v11M7 10l5 5 5-5M5 20h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  follow: '<svg viewBox="0 0 24 24" width="16" height="16"><circle cx="12" cy="12" r="3" fill="currentColor"/><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4" stroke="currentColor" stroke-width="2"/></svg>',
  x: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
  globe: '<svg viewBox="0 0 24 24" width="18" height="18"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 12h18M12 3c2.5 3 2.5 15 0 18M12 3c-2.5 3-2.5 15 0 18" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  phone: '<svg viewBox="0 0 24 24" width="18" height="18"><rect x="6" y="2" width="12" height="20" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M11 18h2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  lock: '<svg viewBox="0 0 24 24" width="18" height="18"><rect x="4" y="10" width="16" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
};

// ---------------------------------------------------------------- helpers
async function api(method, url, body, opts = {}) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    if (opts.raw) init.body = body;
    else { init.body = JSON.stringify(body); init.headers['Content-Type'] = 'application/json'; }
  }
  const res = await fetch('api/' + url, init);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}
function toast(msg, kind = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 300); }, kind === 'err' ? 6000 : 3200);
}
const fmtBytes = b => {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(b) / Math.log(1024)));
  return `${(b / 1024 ** i).toFixed(i > 1 ? 1 : 0)} ${u[i]}`;
};
const fmtMem = mb => mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 ? 1 : 0)} GB` : `${mb} MB`;
function fmtUptime(iso) {
  if (!iso) return '—';
  let s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  const d = Math.floor(s / 86400); s %= 86400;
  const h = Math.floor(s / 3600); s %= 3600;
  const m = Math.floor(s / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}
const fmtDate = ms => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const meterClass = pct => pct > 90 ? 'meter bad' : pct > 75 ? 'meter warn' : 'meter';
const host = () => (S.system && S.system.addresses && S.system.addresses.lan) || location.hostname;
const addrOf = (s, port) => `${host()}:${port || s.port}`;
const isBusy = s => ['installing', 'stopping', 'restarting', 'backing-up', 'restoring'].includes(s.status) || (s.status === 'starting' && !s.running);
const edIcon = (s, sm) => `<div class="ed-icon ${s.edition}${sm ? ' sm' : ''}">${s.edition === 'java' ? 'J' : 'B'}</div>`;
const softwareName = s => s.edition === 'java' ? (TYPES[s.type] ? TYPES[s.type].name : s.type) : 'Bedrock';
function copy(text) {
  const done = () => toast(`Copied ${text}`);
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
  else fallbackCopy(text, done);
}
function fallbackCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text; document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); done(); } catch { toast('Copy failed', 'err'); }
  ta.remove();
}
const server = id => S.servers.find(s => s.id === id);
const bgUrl = s => s.background ? `api/servers/${s.id}/background?v=${s.background.at}` : null;
const bgStyle = s => s.background ? ` style="--bg-img:url('${bgUrl(s)}')"` : '';

// ---------------------------------------------------------------- modal
function modal(html, { wide } = {}) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal${wide ? ' wide' : ''}">${html}</div>`;
  back.addEventListener('mousedown', e => { if (e.target === back) close(); });
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  function close() { back.remove(); document.removeEventListener('keydown', onKey); }
  $('#modalRoot').appendChild(back);
  $$('[data-close]', back).forEach(b => b.addEventListener('click', close));
  return { el: back, close };
}
function confirmDialog(title, text, { danger, ok = 'Confirm', extra = '' } = {}) {
  return new Promise(resolve => {
    const m = modal(`
      <div class="modal-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close>${ICON.x}</button></div>
      <div class="modal-body"><p class="muted" style="margin:0">${text}</p>${extra}</div>
      <div class="modal-foot"><span></span><div style="display:flex;gap:10px">
        <button class="btn btn-ghost" data-close>Cancel</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="cfmOk">${esc(ok)}</button></div></div>`);
    let answered = false;
    $('#cfmOk', m.el).addEventListener('click', () => { answered = true; const extraVals = {}; $$('input[type=checkbox]', m.el).forEach(c => { extraVals[c.name] = c.checked; }); m.close(); resolve(extraVals); });
    const obs = new MutationObserver(() => { if (!m.el.isConnected) { obs.disconnect(); if (!answered) resolve(null); } });
    obs.observe($('#modalRoot'), { childList: true });
  });
}

// ---------------------------------------------------------------- data refresh
async function refresh() {
  try {
    const [servers, system] = await Promise.all([api('GET', 'servers'), api('GET', 'system')]);
    S.servers = servers;
    S.system = system;
  } catch (e) { console.warn(e); }
  renderSidebar();
  const r = S.route;
  if (r.page === 'home') updateHome();
  if (r.page === 'server') {
    if (!server(r.id)) { location.hash = '#/'; return; }
    renderServerHeader();
    refreshStats(r.id);
  }
}
async function refreshStats(id) {
  try {
    const st = await api('GET', `servers/${id}/stats`);
    S.stats[id] = st;
    const h = S.history[id] || (S.history[id] = { cpu: [], mem: [] });
    h.cpu.push(st.running ? st.cpu : 0); h.mem.push(st.running ? (st.heap != null ? st.heap : st.mem) : 0);
    if (h.cpu.length > 40) { h.cpu.shift(); h.mem.shift(); }
    if (S.route.page === 'server' && S.route.id === id) { renderStats(); if (S.route.tab === 'players') renderOnlinePlayers(); }
  } catch (e) { console.warn(e); }
}

// ---------------------------------------------------------------- sidebar
function renderSidebar() {
  const r = S.route;
  $('#serverNav').innerHTML = S.servers.length ? S.servers.map(s => `
    <a class="srv-link ${r.page === 'server' && r.id === s.id ? 'active' : ''}" href="#/s/${s.id}">
      ${edIcon(s, true)}<span class="srv-name">${esc(s.name)}</span><span class="dot ${s.status}" title="${STATUS[s.status] || s.status}"></span>
    </a>`).join('') : '<div class="srv-empty">No servers yet</div>';
  $$('.nav-link').forEach(a => a.classList.toggle('active', a.dataset.nav === r.page));
  const sys = S.system;
  if (sys) {
    const memPct = (1 - sys.mem.available / sys.mem.total) * 100;
    $('#sidebarFoot').innerHTML = `
      <div style="display:flex;justify-content:space-between"><span>Umbrel memory</span><span>${fmtBytes(sys.mem.total - sys.mem.available)} / ${fmtBytes(sys.mem.total)}</span></div>
      <div class="${meterClass(memPct)}"><i style="width:${memPct.toFixed(1)}%"></i></div>
      <div>Blockyard v${esc(sys.version)} · ${esc(sys.arch)}</div>`;
  }
}

// ---------------------------------------------------------------- router
function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 's' && parts[1]) return { page: 'server', id: parts[1], tab: parts[2] || 'console' };
  return { page: 'home' };
}
function onRoute() {
  const prev = S.route;
  S.route = parseRoute();
  $('#sidebar').classList.remove('open');
  if (!(prev.page === 'server' && S.route.page === 'server' && prev.id === S.route.id)) { closeConsole(); stopMap(); }
  if (S.route.page === 'server') {
    if (!server(S.route.id)) { refresh(); return; }
    if (prev.page !== 'server' || prev.id !== S.route.id) renderServerPage();
    renderTab();
  } else renderHome();
  renderSidebar();
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------- home
function renderHome() {
  $('#crumbs').innerHTML = '<b>Overview</b>';
  $('#topbarRight').innerHTML = '';
  $('#main').innerHTML = `
    <div class="page-head">
      <div><h1>Your servers</h1><p>Minecraft Java and Bedrock servers hosted on your Umbrel.</p></div>
      <button class="btn btn-primary" data-new>${ICON.plus} Create server</button>
    </div>
    <div class="stat-grid" id="homeStats"></div>
    <div id="homeServers"></div>`;
  $('[data-new]').addEventListener('click', openCreate);
  updateHome();
}
function updateHome() {
  const sys = S.system;
  const statsEl = $('#homeStats');
  if (!statsEl) return;
  if (sys) {
    const memUsed = sys.mem.total - sys.mem.available;
    const memPct = memUsed / sys.mem.total * 100;
    const diskUsed = sys.disk.total - sys.disk.free;
    const diskPct = sys.disk.total ? diskUsed / sys.disk.total * 100 : 0;
    const online = S.servers.filter(s => s.status === 'online').length;
    statsEl.innerHTML = `
      <div class="card stat"><div class="stat-label">${ICON.server} Servers online</div><div class="stat-value">${online}<small>/ ${S.servers.length}</small></div><div class="stat-sub">${S.servers.filter(s => s.edition === 'java').length} Java · ${S.servers.filter(s => s.edition === 'bedrock').length} Bedrock</div></div>
      <div class="card stat"><div class="stat-label">${ICON.cpu} CPU</div><div class="stat-value">${sys.cpu.toFixed(0)}<small>%</small></div><div class="${meterClass(sys.cpu)}"><i style="width:${sys.cpu}%"></i></div><div class="stat-sub">${sys.cpus} cores</div></div>
      <div class="card stat"><div class="stat-label">${ICON.mem} Memory</div><div class="stat-value">${fmtBytes(memUsed)}<small>/ ${fmtBytes(sys.mem.total)}</small></div><div class="${meterClass(memPct)}"><i style="width:${memPct}%"></i></div><div class="stat-sub">${fmtBytes(sys.mem.available)} available for new servers</div></div>
      <div class="card stat"><div class="stat-label">${ICON.disk} Storage</div><div class="stat-value">${fmtBytes(diskUsed)}<small>/ ${fmtBytes(sys.disk.total)}</small></div><div class="${meterClass(diskPct)}"><i style="width:${diskPct}%"></i></div><div class="stat-sub">${fmtBytes(sys.disk.free)} free</div></div>`;
  }
  const list = $('#homeServers');
  if (!S.servers.length) {
    list.innerHTML = `<div class="card empty">
      <img class="art" src="icon.svg" alt="">
      <h2>Launch your first server</h2>
      <p>Pick Java or Bedrock, choose your software, and you'll have a world ready to join in a couple of minutes.</p>
      <button class="btn btn-primary" data-new2>Create server</button></div>`;
    $('[data-new2]').addEventListener('click', openCreate);
    return;
  }
  list.innerHTML = `<div class="server-grid">${S.servers.map(s => {
    const st = S.stats[s.id];
    return `<div class="card server-card${s.background ? ' has-bg' : ''}" data-go="${s.id}"${bgStyle(s)}>
      ${s.background ? '<div class="server-card-cover"></div>' : ''}
      <div class="server-card-top">${edIcon(s)}<div class="t"><b>${esc(s.name)}</b><span>${softwareName(s)} · ${esc(s.version)}</span></div>
        <span class="pill ${s.status}"><span class="dot ${s.status}"></span>${STATUS[s.status] || s.status}</span></div>
      <div class="addr"><span>${esc(addrOf(s))}</span><button class="icon-btn" data-copy="${esc(addrOf(s))}" title="Copy address">${ICON.copy}</button></div>
      <div class="server-card-foot">
        <span style="display:flex;gap:6px;align-items:center">${ICON.users} ${st && st.running ? st.players.length : 0} / ${s.settings.maxPlayers}</span>
        ${s.edition === 'java' ? `<span style="display:flex;gap:6px;align-items:center">${ICON.mem} ${fmtMem(s.memory)}</span>` : ''}
        <span>${s.running ? `<button class="btn btn-sm btn-stop" data-power="stop" data-id="${s.id}" ${isBusy(s) ? 'disabled' : ''}>${ICON.stop} Stop</button>` : `<button class="btn btn-sm btn-start" data-power="start" data-id="${s.id}" ${isBusy(s) ? 'disabled' : ''}>${ICON.play} Start</button>`}</span>
      </div></div>`;
  }).join('')}</div>`;
  $$('[data-go]', list).forEach(c => c.addEventListener('click', e => { if (!e.target.closest('button')) location.hash = `#/s/${c.dataset.go}`; }));
  $$('[data-copy]', list).forEach(b => b.addEventListener('click', () => copy(b.dataset.copy)));
  $$('[data-power]', list).forEach(b => b.addEventListener('click', () => power(b.dataset.id, b.dataset.power)));
  S.servers.filter(s => s.running).forEach(s => { if (!S.stats[s.id] || Math.random() < 0.34) refreshStats(s.id); });
}

// ---------------------------------------------------------------- power
async function power(id, action) {
  const s = server(id);
  if (action === 'kill' && !await confirmDialog('Force kill server?', 'This cuts power to the server immediately. Anything not saved since the last autosave will be lost.', { danger: true, ok: 'Kill' })) return;
  try {
    await api('POST', `servers/${id}/power`, { action });
    toast({ start: `Starting ${s.name}…`, stop: `Stopping ${s.name}…`, restart: `Restarting ${s.name}…`, kill: `${s.name} killed` }[action]);
    setTimeout(refresh, 400);
  } catch (e) { toast(e.message, 'err'); }
}

// ---------------------------------------------------------------- server page
function renderServerPage() {
  const s = server(S.route.id);
  $('#crumbs').innerHTML = `<a href="#/">Servers</a><span>/</span><b>${esc(s.name)}</b>`;
  $('#topbarRight').innerHTML = '';
  $('#main').innerHTML = `
    <div id="srvHeader"></div>
    <div class="tabs" id="tabs"></div>
    <div id="tabBody"></div>`;
  renderServerHeader();
  refreshStats(s.id);
}
function renderServerHeader() {
  const s = server(S.route.id);
  const el = $('#srvHeader');
  if (!s || !el) return;
  $('#crumbs').innerHTML = `<a href="#/">Servers</a><span>/</span><b>${esc(s.name)}</b>`;
  const busy = isBusy(s);
  const addrs = (S.system && S.system.addresses) || {};
  const boxes = [];
  const mainLabel = s.edition === 'java' ? 'Java address' : 'Bedrock address';
  boxes.push({ icon: ICON.globe, label: `${mainLabel} (home network)`, val: addrOf(s) });
  if (s.crossplay && s.bedrockPort) boxes.push({ icon: ICON.phone, label: 'Bedrock players (crossplay)', val: addrOf(s, s.bedrockPort) });
  if (addrs.tailscale) boxes.push({ icon: ICON.lock, label: 'From anywhere (Tailscale)', val: `${addrs.tailscale}:${s.port}` });
  el.innerHTML = `
    <div class="card srv-hero ${s.edition}${s.background ? ' has-bg' : ''}"${bgStyle(s)}>
      ${edIcon(s)}
      <div class="srv-title">
        <h1>${esc(s.name)} <span class="pill ${s.status}"><span class="dot ${s.status}"></span>${STATUS[s.status] || s.status}</span></h1>
        <div class="srv-meta">
          <span class="badge badge-${s.edition}">${s.edition}</span>
          <span class="badge badge-soft">${softwareName(s)} ${esc(s.version)}</span>
          ${s.crossplay ? '<span class="badge badge-x">Crossplay</span>' : ''}
          ${s.statusDetail ? `<span><span class="spinner" style="width:11px;height:11px;vertical-align:-1px"></span> ${esc(s.statusDetail)}</span>` : ''}
        </div>
      </div>
      <div class="power">
        <button class="btn btn-start" data-p="start" ${s.running || busy ? 'disabled' : ''}>${ICON.play} Start</button>
        <button class="btn btn-restart" data-p="restart" ${!s.running || busy ? 'disabled' : ''}>${ICON.restart} Restart</button>
        <button class="btn btn-stop" data-p="stop" ${!s.running || busy ? 'disabled' : ''}>${ICON.stop} Stop</button>
        <button class="btn btn-ghost" data-p="kill" title="Force kill" ${!s.running ? 'disabled' : ''}>${ICON.kill}</button>
      </div>
    </div>
    ${s.error ? `<div class="notice err"><b>Error:</b><span class="grow">${esc(s.error)}</span></div>` : ''}
    ${s.status === 'crashed' ? '<div class="notice err"><span class="grow">The server stopped unexpectedly. Check the console for the error, then start it again.</span></div>' : ''}
    ${s.needsRestart ? `<div class="notice warn"><span class="grow">You changed settings while the server was running. Restart it to apply them.</span><button class="btn btn-sm btn-restart" data-p="restart" ${busy ? 'disabled' : ''}>Restart now</button></div>` : ''}
    ${s.edition === 'bedrock' && S.system && S.system.arch !== 'x64' ? '<div class="notice info"><span class="grow">Bedrock\'s official server is built for Intel/AMD. On this ARM device it runs through an emulator, so it can be slow. For the smoothest experience, use a Paper Java server with crossplay enabled, so Bedrock players can join it too.</span></div>' : ''}
    <div class="addr-row">${boxes.map(b => `
      <div class="card addr-box">${b.icon}<div><div class="lbl">${b.label}</div><div class="val">${esc(b.val)}</div></div>
        <button class="btn btn-sm" data-copy="${esc(b.val)}">${ICON.copy} Copy</button></div>`).join('')}
    </div>`;
  $$('[data-p]', el).forEach(b => b.addEventListener('click', () => power(s.id, b.dataset.p)));
  $$('[data-copy]', el).forEach(b => b.addEventListener('click', () => copy(b.dataset.copy)));
  const tabs = [['console', 'Console', ICON.terminal], ['players', 'Players', ICON.users], ['map', 'Live map', ICON.map]]
    .concat(s.edition === 'java' ? [['mods', PLUGIN_TYPES.includes(s.type) ? 'Plugins' : s.type === 'VANILLA' ? 'Datapacks' : 'Mods', ICON.puzzle]] : [])
    .concat([['settings', 'Settings', ICON.gear], ['files', 'Files', ICON.folder.replace(/#e8b04a/, 'currentColor').replace(/18/g, '16')], ['backups', 'Backups', ICON.box]]);
  $('#tabs').innerHTML = tabs.map(([k, n, ic]) => `<a class="tab ${S.route.tab === k ? 'active' : ''}" href="#/s/${s.id}/${k}">${ic}<span>${n}</span></a>`).join('');
  if (S.route.tab === 'players') renderOnlinePlayers();
}

function renderTab() {
  $$('#tabs .tab').forEach(t => t.classList.toggle('active', t.getAttribute('href').endsWith('/' + S.route.tab)));
  const tab = S.route.tab;
  if (tab !== 'console') closeConsole();
  stopMap();
  ({ console: tabConsole, players: tabPlayers, map: tabMap, mods: tabMods, settings: tabSettings, files: tabFiles, backups: tabBackups }[tab] || tabConsole)();
}

// ---------------------------------------------------------------- console tab
function tabConsole() {
  const s = server(S.route.id);
  $('#tabBody').innerHTML = `
    <div class="console-wrap">
      <div class="console">
        <div class="console-head"><div class="lights"><i></i><i></i><i></i></div><span>Live console</span><span style="margin-left:auto" id="conState">connecting…</span></div>
        <div class="console-out" id="conOut"></div>
        <form class="console-in" id="conForm"><span>&gt;</span><input id="conInput" autocomplete="off" spellcheck="false" placeholder="Type a command, e.g. say Hello or time set day"><button class="btn btn-sm btn-primary">Send</button></form>
      </div>
      <div class="side-stack" id="statsSide"></div>
    </div>`;
  renderStats();
  const history = [];
  let hIdx = 0;
  const input = $('#conInput');
  $('#conForm').addEventListener('submit', async e => {
    e.preventDefault();
    const cmd = input.value.trim();
    if (!cmd) return;
    history.push(cmd); hIdx = history.length; input.value = '';
    appendLine(`> ${cmd}`, 'l-cmd');
    try {
      const r = await api('POST', `servers/${s.id}/command`, { command: cmd });
      if (r.output) r.output.split('\n').forEach(l => appendLine(l, 'l-sys'));
    } catch (err) { appendLine(`[Blockyard] ${err.message}`, 'l-err'); }
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowUp' && hIdx > 0) { input.value = history[--hIdx]; e.preventDefault(); }
    if (e.key === 'ArrowDown') { hIdx = Math.min(history.length, hIdx + 1); input.value = history[hIdx] || ''; e.preventDefault(); }
  });
  openConsole(s.id);
}
function lineClass(l) {
  if (/^\[Blockyard\]/.test(l)) return 'l-sys';
  if (/(ERROR|SEVERE|Exception|FATAL|\bat [\w.$]+\()/.test(l)) return 'l-err';
  if (/WARN/.test(l)) return 'l-warn';
  if (/Done \(|Server started\.|Listening for connections/.test(l)) return 'l-done';
  if (/joined the game|left the game|Player connected|Player disconnected/.test(l)) return 'l-join';
  return '';
}
function appendLine(text, cls) {
  const out = $('#conOut');
  if (!out) return;
  const atBottom = out.scrollHeight - out.scrollTop - out.clientHeight < 40;
  const div = document.createElement('div');
  div.textContent = cls === 'l-cmd' ? text : text.replace(/^>\s*/, ''); // drop the TTY prompt
  const c = cls || lineClass(text);
  if (c) div.className = c;
  out.appendChild(div);
  while (out.childElementCount > 1500) out.firstChild.remove();
  if (atBottom) out.scrollTop = out.scrollHeight;
}
function openConsole(id) {
  closeConsole();
  S.consoleId = id;
  const out = $('#conOut');
  if (out) out.innerHTML = '';
  const es = new EventSource(`api/servers/${id}/console`);
  S.es = es;
  es.addEventListener('open', () => { const st = $('#conState'); if (st) st.innerHTML = '<span style="color:var(--accent)">● live</span>'; });
  es.addEventListener('line', e => appendLine(JSON.parse(e.data)));
  let retried = false;
  const retry = () => {
    es.close();
    if (S.es !== es || retried) return;
    retried = true;
    const st = $('#conState'); if (st) st.textContent = 'waiting for server…';
    setTimeout(() => { if (S.es === es && S.route.page === 'server' && S.route.id === id && S.route.tab === 'console') openConsole(id); }, 3000);
  };
  es.addEventListener('end', retry);
  es.addEventListener('error', retry);
}
function closeConsole() { if (S.es) { const es = S.es; S.es = null; es.close(); } }

function spark(values, max, color) {
  if (values.length < 2) return '<svg class="spark"></svg>';
  const w = 260, h = 40, m = Math.max(max, 1e-9);
  const pts = values.map((v, i) => `${(i / (values.length - 1) * w).toFixed(1)},${(h - 2 - Math.min(1, v / m) * (h - 4)).toFixed(1)}`);
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="0,${h} ${pts.join(' ')} ${w},${h}" fill="${color}" fill-opacity=".12" stroke="none"/><polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
}
function renderStats() {
  const el = $('#statsSide');
  const s = server(S.route.id);
  if (!el || !s) return;
  const st = S.stats[s.id] || { running: false, cpu: 0, mem: 0, players: [], disk: 0 };
  const h = S.history[s.id] || { cpu: [], mem: [] };
  const cores = (S.system && S.system.cpus) || 1;
  // Java servers report how much of their memory allowance the game is using
  // (the heap). If that isn't available yet, fall back to the container's
  // total, which also includes Java's own overhead (typically 15-30% more).
  const heap = st.heap != null;
  const memNow = heap ? st.heap : st.mem;
  const memMax = st.memLimit ? (heap ? st.memLimit : st.memLimit * 1.3) : (S.system ? S.system.mem.total : 1);
  const memPct = memNow / memMax * 100;
  el.innerHTML = `
    <div class="card mini-stat"><div class="row"><span>${ICON.cpu} CPU</span><b>${st.cpu.toFixed(1)}%</b></div>
      <div class="${meterClass(st.cpu)}"><i style="width:${Math.min(100, st.cpu)}%"></i></div>${spark(h.cpu, 100, '#4f8cff')}<div class="faint" style="font-size:12px">of ${cores} cores</div></div>
    <div class="card mini-stat"><div class="row"><span>${ICON.mem} Memory</span><b>${fmtBytes(memNow)}</b></div>
      <div class="${meterClass(memPct)}"><i style="width:${Math.min(100, memPct)}%"></i></div>${spark(h.mem, memMax, '#3ddc84')}<div class="faint" style="font-size:12px">${st.memLimit ? (heap ? `of ${fmtBytes(st.memLimit)}` : `${fmtBytes(st.memLimit)} for the game, plus Java's own overhead`) : 'in use'}</div></div>
    <div class="card mini-stat"><div class="row"><span>${ICON.users} Players</span><b>${st.players.length} / ${s.settings.maxPlayers}</b></div>
      <div style="font-size:13px" class="muted">${st.players.length ? st.players.map(esc).join(', ') : 'Nobody online'}</div></div>
    <div class="card mini-stat"><div class="row"><span>${ICON.clock} Uptime</span><b>${st.running ? fmtUptime(st.startedAt) : '—'}</b></div>
      <div class="row" style="margin:0"><span>${ICON.disk} Disk</span><span>${fmtBytes(st.disk)}</span></div></div>`;
}

// ---------------------------------------------------------------- players tab
function tabPlayers() {
  const s = server(S.route.id);
  const java = s.edition === 'java';
  $('#tabBody').innerHTML = `
    <div class="card settings-section"><div class="card-head"><h3>Online now</h3><span class="muted" id="onlineCount"></span></div><ul class="player-list" id="onlineList"></ul></div>
    <div class="card settings-section"><div class="card-head"><h3>Manage a player</h3></div><div class="card-pad">
      <form class="input-row" id="pForm" style="flex-wrap:wrap">
        <input class="input" id="pName" placeholder="${java ? 'Minecraft username' : 'Gamertag'}" style="flex:1;min-width:200px" required>
        <button class="btn" data-cmd="${java ? 'whitelist add' : 'allowlist add'}">Add to ${java ? 'whitelist' : 'allowlist'}</button>
        <button class="btn" data-cmd="op">Make operator</button>
        <button class="btn" data-inv>View inventory</button>
        ${java ? '<button class="btn btn-danger" data-cmd="ban">Ban</button>' : ''}
      </form>
      <p class="faint" style="margin:10px 0 0;font-size:12px">The server must be running. ${java ? 'Turn on the whitelist in Settings to allow only whitelisted players to join.' : 'Turn on the allowlist in Settings to allow only listed players to join.'}</p>
    </div></div>
    <div class="form-grid" id="lists"></div>`;
  $('#pForm [data-inv]').addEventListener('click', e => {
    e.preventDefault();
    const n = $('#pName').value.trim();
    if (!/^[\w .-]{1,32}$/.test(n)) return toast('Enter a valid player name', 'err');
    openInventory(n);
  });
  $$('#pForm [data-cmd]').forEach(b => b.addEventListener('click', e => {
    e.preventDefault();
    const n = $('#pName').value.trim();
    if (!/^[\w .-]{1,32}$/.test(n)) return toast('Enter a valid player name', 'err');
    runCmd(`${b.dataset.cmd} ${n.includes(' ') ? `"${n}"` : n}`).then(() => setTimeout(loadLists, 800));
  }));
  renderOnlinePlayers();
  loadLists();
}
async function runCmd(cmd) {
  const s = server(S.route.id);
  try {
    const r = await api('POST', `servers/${s.id}/command`, { command: cmd });
    toast(r.output || `Sent: ${cmd}`);
  } catch (e) { toast(e.message, 'err'); }
}
function renderOnlinePlayers() {
  const s = server(S.route.id);
  const el = $('#onlineList');
  if (!el || !s) return;
  const st = S.stats[s.id] || { players: [] };
  const java = s.edition === 'java';
  $('#onlineCount').textContent = `${st.players.length} / ${s.settings.maxPlayers}`;
  el.innerHTML = st.players.length ? st.players.map(p => `
    <li><div class="avatar">${java && !p.startsWith('.') ? `<img src="https://mc-heads.net/avatar/${encodeURIComponent(p)}/34" alt="" onerror="this.remove()">` : ''}${esc(p[0] === '.' ? p[1] : p[0]).toUpperCase()}</div>
      <span class="nm">${esc(p)}</span>
      <div class="player-actions">
        <button class="btn btn-sm btn-restart" data-inv="${esc(p)}">Inventory</button>
        <button class="btn btn-sm" data-a="op" data-n="${esc(p)}">Op</button>
        <button class="btn btn-sm" data-a="kick" data-n="${esc(p)}">Kick</button>
        ${java ? `<button class="btn btn-sm btn-danger" data-a="ban" data-n="${esc(p)}">Ban</button>` : ''}
      </div></li>`).join('') : `<li class="muted">${s.running ? 'Nobody is online right now.' : 'The server is offline.'}</li>`;
  $$('[data-inv]', el).forEach(b => b.addEventListener('click', () => openInventory(b.dataset.inv)));
  $$('[data-a]', el).forEach(b => b.addEventListener('click', async () => {
    const n = b.dataset.n;
    if ((b.dataset.a === 'ban' || b.dataset.a === 'kick') && !await confirmDialog(`${b.dataset.a === 'ban' ? 'Ban' : 'Kick'} ${n}?`, b.dataset.a === 'ban' ? 'They won\'t be able to rejoin until you pardon them.' : 'They can rejoin right away.', { danger: true, ok: b.dataset.a === 'ban' ? 'Ban' : 'Kick' })) return;
    runCmd(`${b.dataset.a} ${n.includes(' ') ? `"${n}"` : n}`).then(() => setTimeout(loadLists, 800));
  }));
}
async function readJsonFile(id, p) {
  try { return JSON.parse((await api('GET', `servers/${id}/file?path=${encodeURIComponent(p)}`)).content); } catch { return []; }
}
async function loadLists() {
  const s = server(S.route.id);
  const el = $('#lists');
  if (!el) return;
  const java = s.edition === 'java';
  const defs = java
    ? [['Whitelist', 'whitelist.json', 'whitelist remove'], ['Operators', 'ops.json', 'deop'], ['Banned', 'banned-players.json', 'pardon']]
    : [['Allowlist', 'allowlist.json', 'allowlist remove']];
  const lists = await Promise.all(defs.map(d => readJsonFile(s.id, d[1])));
  if (!$('#lists')) return;
  el.innerHTML = defs.map(([title, , rm], i) => {
    const names = (Array.isArray(lists[i]) ? lists[i] : []).map(x => x && x.name).filter(Boolean);
    return `<div class="card"><div class="card-head"><h3>${title}</h3><span class="muted">${names.length}</span></div>
      <ul class="player-list">${names.length ? names.map(n => `<li><span class="nm">${esc(n)}</span>${java ? `<button class="btn btn-sm btn-ghost" data-inv="${esc(n)}">Inventory</button>` : ''}<button class="btn btn-sm btn-ghost" data-rm="${esc(rm)}" data-n="${esc(n)}">Remove</button></li>`).join('') : '<li class="faint">Empty</li>'}</ul></div>`;
  }).join('');
  $$('[data-inv]', el).forEach(b => b.addEventListener('click', () => openInventory(b.dataset.inv)));
  $$('[data-rm]', el).forEach(b => b.addEventListener('click', () => runCmd(`${b.dataset.rm} ${b.dataset.n.includes(' ') ? `"${b.dataset.n}"` : b.dataset.n}`).then(() => setTimeout(loadLists, 800))));
}

// ---------------------------------------------------------------- inventory viewer
const prettyId = id => String(id || '').replace(/^minecraft:/, '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
// Drawn like the game's own inventory screen by mcrender.js, using the game's
// textures, models and font, which the panel downloads from Mojang once.
async function openInventory(name) {
  const s = server(S.route.id);
  const m = modal(`<div class="modal-head"><h2>${esc(name)}</h2><button class="icon-btn" data-close>${ICON.x}</button></div>
    <div class="modal-body" id="invBody"><div class="muted" style="display:flex;gap:10px;align-items:center"><span class="spinner"></span> Reading inventory…</div></div>`, { wide: true });
  const body = $('#invBody', m.el);
  let assets = { status: 'missing' };
  try {
    assets = await api('GET', 'icons');
    if (assets.status === 'missing' || assets.status === 'error') { await api('POST', 'icons'); assets = await api('GET', 'icons'); }
  } catch { /* shown below */ }
  let inv;
  try { inv = await api('GET', `servers/${s.id}/players/${encodeURIComponent(name)}/inventory`); } catch (e) {
    body.innerHTML = `<div class="notice ${/Restart/.test(e.message) ? 'warn' : 'err'}" style="margin:0"><span class="grow">${esc(e.message)}</span></div>`;
    return;
  }
  $('.modal-head h2', m.el).innerHTML = `${esc(inv.name || name)} <span class="badge ${inv.live ? 'badge-x' : 'badge-soft'}" style="margin-left:8px;vertical-align:3px">${inv.live ? (inv.edition === 'bedrock' ? `Live · ${new Date(inv.savedAt).toLocaleTimeString()}` : 'Live') : `Saved ${fmtDate(inv.savedAt)}`}</span>`;
  const foot = `<div class="modal-foot" style="margin:20px -24px -24px">
      <span class="faint" style="font-size:12px">${inv.edition === 'bedrock' ? 'Bedrock doesn\'t let servers read ender chests.' : inv.live ? 'Saved just now from the running server.' : 'From the last time this player\'s data was saved.'}</span>
      <button class="btn" id="invRefresh">${ICON.restart} Refresh</button></div>`;
  const bindRefresh = () => $('#invRefresh', body).addEventListener('click', () => { m.close(); openInventory(name); });

  // The game's assets download once (about 40 MB); wait for them.
  while (assets.status === 'downloading') {
    body.innerHTML = `<div class="notice info" style="margin:0"><span class="spinner" style="width:13px;height:13px"></span><span class="grow">Downloading Minecraft's textures from Mojang (one time only)… <b>${Math.round((assets.progress || 0) * 100)}%</b></span></div>`;
    await new Promise(r => setTimeout(r, 1500));
    if (!m.el.isConnected) return;
    try { assets = await api('GET', 'icons'); } catch { break; }
  }
  if (assets.status !== 'ready') {
    body.innerHTML = `<div class="notice warn" style="margin:0"><span class="grow">Couldn't download Minecraft's textures from Mojang${assets.error ? `: ${esc(assets.error)}` : ''}. Check the Umbrel's internet connection and try again.</span></div>${foot}`;
    bindRefresh();
    return;
  }

  // Render at a whole number of device pixels per GUI pixel so it stays crisp.
  const dpr = window.devicePixelRatio || 1;
  const k = Math.max(2, Math.min(8, Math.round(3 * dpr)));
  const armorItems = Object.values(inv.armor || {});
  const all = [...(inv.inventory || []), ...armorItems, ...(inv.ender || [])];
  body.innerHTML = '<div class="muted" style="display:flex;gap:10px;align-items:center"><span class="spinner"></span> Drawing…</div>';
  const icons = await MC.prepare(all, k);
  let skinUrl = null, slim = false;
  try {
    const r = await fetch(`api/servers/${s.id}/players/${encodeURIComponent(inv.name || name)}/skin`);
    if (r.ok) { slim = r.headers.get('X-Skin-Model') === 'slim'; skinUrl = URL.createObjectURL(await r.blob()); }
  } catch { /* default skin */ }
  const player = await MC.renderPlayer(skinUrl, slim, 49, 70, k, inv.armor);
  const hud = await drawHud(inv.stats || {}, k);
  if (!m.el.isConnected) return;

  const st = inv.stats || {};
  const meta = [st.gamemode ? prettyId(st.gamemode) : '', st.dimension ? prettyId(st.dimension) : '', st.pos ? `X ${st.pos[0]}  Y ${st.pos[1]}  Z ${st.pos[2]}` : ''].filter(Boolean);
  body.innerHTML = `
    <div class="mc-screen-wrap">
      ${hud ? '<canvas class="mc-screen mc-hud" id="invHud"></canvas>' : ''}
      <canvas class="mc-screen" id="invMain"></canvas>
      ${inv.ender ? '<canvas class="mc-screen" id="invEnder" style="margin-top:10px"></canvas>' : ''}
      ${meta.length ? `<div class="faint" style="font-size:12px;text-align:center;margin-top:10px">${meta.map(esc).join(' · ')}</div>` : ''}
    </div>
    <div class="mc-floattip" id="invTip"></div>
    ${foot}`;
  bindRefresh();
  if (hud) { const h = $('#invHud', body); h.width = hud.width; h.height = hud.height; h.getContext('2d').drawImage(hud, 0, 0); }
  const screens = [];
  const setup = (id, w, h, draw, slots) => {
    const c = $(id, body);
    if (!c) return;
    c.width = w * k; c.height = h * k;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    screens.push({ c, ctx, w, draw, slots, hover: null });
  };
  const L = MC.inventoryLayout(), E = MC.enderLayout();
  const bySlot = {};
  for (const it of inv.inventory || []) bySlot[it.slot] = it;
  const enderBy = {};
  for (const it of inv.ender || []) enderBy[it.slot] = it;
  setup('#invMain', L.w, L.h, (sc, t) => MC.drawInventory(sc.ctx, inv, icons, player, k, sc.hover, t),
    L.slots.map(sl => ({ ...sl, item: typeof sl.key === 'number' ? bySlot[sl.key] : (inv.armor || {})[sl.key] })));
  setup('#invEnder', E.w, E.h, (sc, t) => MC.drawEnder(sc.ctx, inv.ender, icons, k, sc.hover, t),
    E.slots.map(sl => ({ ...sl, item: enderBy[sl.key] })));
  const enchanted = all.some(it => it && it.enchantments && it.enchantments.length);
  const redraw = t => screens.forEach(sc => { sc.ctx.clearRect(0, 0, sc.c.width, sc.c.height); sc.draw(sc, t); });
  redraw(0);
  if (enchanted) { // keep the shimmer moving while the window is open
    const tick = t => { if (!m.el.isConnected) return; redraw(t); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }
  // Hover (or tap) a slot for the game's tooltip.
  const tip = $('#invTip', body);
  const hide = () => { tip.style.display = 'none'; screens.forEach(sc => { sc.hover = null; }); if (!enchanted) redraw(0); };
  for (const sc of screens) {
    const at = e => {
      const r = sc.c.getBoundingClientRect(), g = r.width / sc.w;
      const gx = (e.clientX - r.left) / g, gy = (e.clientY - r.top) / g;
      return sc.slots.find(sl => gx >= sl.x - 1 && gx < sl.x + 17 && gy >= sl.y - 1 && gy < sl.y + 17) || null;
    };
    const show = e => {
      const sl = at(e);
      screens.forEach(o => { o.hover = o === sc && sl ? sl.key : null; });
      if (sl && sl.item) {
        const g = sc.c.getBoundingClientRect().width / sc.w;
        const tk = Math.max(1, Math.round(g * dpr));
        const t = MC.renderTooltip(MC.tooltipLines(sl.item), tk);
        tip.innerHTML = '';
        t.style.width = `${t.width / dpr}px`;
        tip.appendChild(t);
        tip.style.display = 'block';
        const w = t.width / dpr, h = t.height / dpr;
        let x = e.clientX + 12, y = e.clientY - 12 - h / 2;
        if (x + w > innerWidth - 4) x = Math.max(4, e.clientX - 12 - w);
        y = Math.max(4, Math.min(innerHeight - h - 4, y));
        tip.style.left = `${x}px`; tip.style.top = `${y}px`;
      } else tip.style.display = 'none';
      if (!enchanted) redraw(0);
    };
    sc.c.addEventListener('mousemove', show);
    sc.c.addEventListener('mouseleave', hide);
    sc.c.addEventListener('click', show);
  }
  m.el.addEventListener('click', e => { if (!e.target.closest('canvas.mc-screen')) hide(); });
}
// Hearts, hunger and XP level, drawn with the game's HUD sprites (182 GUI px
// wide, like the hotbar).
async function drawHud(st, k) {
  if (st.health == null && st.food == null && st.xpLevel == null) return null;
  const sp = n => MC.image(`textures/gui/sprites/hud/${n}.png`);
  const [hc, hf, hh, fe, ff, fh] = await Promise.all(['heart/container', 'heart/full', 'heart/half', 'food_empty', 'food_full', 'food_half'].map(sp));
  await MC.loadFont();
  const c = document.createElement('canvas');
  c.width = 182 * k; c.height = 21 * k;
  const x = c.getContext('2d');
  x.imageSmoothingEnabled = false;
  const icon = (img, gx, gy) => { if (img) x.drawImage(img, gx * k, gy * k, 9 * k, 9 * k); };
  if (st.health != null) {
    const hp = Math.round(st.health), max = Math.min(20, st.maxHealth || 20);
    for (let i = 0; i < Math.ceil(max / 2); i++) {
      icon(hc, i * 8, 12);
      if (hp >= i * 2 + 2) icon(hf, i * 8, 12); else if (hp === i * 2 + 1) icon(hh, i * 8, 12);
    }
  }
  if (st.food != null) {
    for (let i = 0; i < 10; i++) {
      const gx = 182 - 9 - i * 8;
      icon(fe, gx, 12);
      if (st.food >= i * 2 + 2) icon(ff, gx, 12); else if (st.food === i * 2 + 1) icon(fh, gx, 12);
    }
  }
  if (st.xpLevel) {
    const t = String(st.xpLevel), w = MC.textWidth(t);
    const gx = Math.round((182 - w) / 2);
    // The game outlines the level in black, then draws it in green.
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) MC.drawText(x, t, gx + dx, 1 + dy, '#000000', k, { shadow: false });
    MC.drawText(x, t, gx, 1, '#80FF20', k, { shadow: false });
  }
  return c;
}

// ---------------------------------------------------------------- live map tab
const MAP = { timer: null, ro: null };
function stopMap() {
  if (MAP.timer) { clearInterval(MAP.timer); MAP.timer = null; }
  if (MAP.ro) { MAP.ro.disconnect(); MAP.ro = null; }
}
// "Share with friends": a public Cloudflare link to this server's BlueMap.
function shareMap(s) {
  const box = $('#shareBox');
  let st = null, busy = false;
  const render = () => {
    if (!box.isConnected) return stopMap();
    const on = !!(st && st.on);
    let body = '';
    if (on && st.state === 'ready') {
      body = `<div class="share-link">
          <input class="input input-sm" readonly value="${esc(st.url)}" id="shareUrl">
          <button class="btn btn-sm btn-primary" id="shareCopy">Copy link</button>
          <a class="btn btn-sm" href="${esc(st.url)}" target="_blank" rel="noopener">Open</a>
        </div>
        <p class="faint">Anyone with this link can look at the map. Nothing else in Blockyard is shared. The link changes if the Umbrel restarts or you turn sharing off and on${s.running ? '' : '. The map only loads while the server is running'}.</p>`;
    } else if (on && st.state === 'error') {
      body = `<div class="notice err" style="margin:10px 0 0"><span class="grow">Couldn't share the map: ${esc(st.error || 'unknown error')}</span></div>`;
    } else if (on) {
      const msg = st.retrying ? 'Cloudflare is busy, trying again…'
        : st.publishing ? 'Almost ready: waiting for the new link to go live…'
        : st.state === 'connecting' ? 'Connecting the link to Cloudflare…'
        : 'Creating a link… this takes a few seconds (longer the first time).';
      body = `<p class="muted"><span class="spinner"></span> ${msg}</p>`;
      if (st.log) body += `<div class="notice warn" style="margin:10px 0 0;display:block">This is taking longer than usual. The tunnel's latest messages:<pre class="share-log">${esc(st.log)}</pre></div>`;
    }
    box.innerHTML = `
      <div class="toggle-row">
        <div><b>Share with friends</b><span>Get a public link to this live map that works from anywhere, with no router setup. Powered by a free Cloudflare tunnel.</span></div>
        <label class="switch"><input type="checkbox" id="shareOn" ${on ? 'checked' : ''} ${busy || !st ? 'disabled' : ''}><i></i></label>
      </div>${body}`;
    $('#shareOn').addEventListener('change', async e => {
      busy = true; render();
      try { st = await api('POST', `servers/${s.id}/share`, { on: e.target.checked }); if (!st.on) toast('Map sharing turned off'); }
      catch (err) { toast(err.message, 'err'); }
      busy = false; render(); poll();
    });
    const c = $('#shareCopy');
    if (c) c.addEventListener('click', () => copy(st.url));
  };
  const key = x => x ? [x.on, x.state, x.url, x.retrying, x.publishing, x.log, x.error].join('|') : '';
  const load = async () => {
    const before = key(st);
    try { st = await api('GET', `servers/${s.id}/share`); } catch { /* keep the last state */ }
    // Re-draw only on a change, so a check doesn't disturb selecting the link.
    if (!busy && key(st) !== before) render();
    return st;
  };
  // Check often while the link is being made, and now and then once it's up,
  // in case the tunnel restarted and Cloudflare gave it a new address.
  const poll = () => {
    if (MAP.timer) { clearInterval(MAP.timer); MAP.timer = null; }
    if (!st || !st.on) return;
    const waiting = ['starting', 'connecting'].includes(st.state);
    MAP.timer = setInterval(async () => {
      const r = await load();
      if (!r || ['starting', 'connecting'].includes(r.state) !== waiting || !r.on) poll();
    }, waiting ? 2500 : 15000);
  };
  render();
  load().then(poll);
}
function tabMap() {
  const s = server(S.route.id);
  const java = s.edition === 'java';
  const supported = LIVEMAP.includes(s.type);
  if (java && !supported) {
    $('#tabBody').innerHTML = `<div class="card empty"><h2>Live map needs a modded server</h2><p>The live map uses BlueMap, which runs on Paper, Purpur, Fabric, Forge and NeoForge, but not on Vanilla. You can switch this server's software in Settings. Make a backup first.</p></div>`;
    return;
  }
  if (java && s.livemap === false) {
    $('#tabBody').innerHTML = `<div class="card empty"><h2>Live map is off</h2><p>Turn it on to install BlueMap, which draws a 3D map of your world that you can explore in the browser.</p><button class="btn btn-primary" id="lmOn">Turn on live map</button></div>`;
    $('#lmOn').addEventListener('click', async () => {
      try { await api('PATCH', `servers/${s.id}`, { livemap: true }); await refresh(); toast(server(s.id).running ? 'Live map turned on. Restart the server to install it.' : 'Live map turned on'); tabMap(); } catch (e) { toast(e.message, 'err'); }
    });
    return;
  }
  if (java) {
    $('#tabBody').innerHTML = `
      <div class="card map-card">
        <div class="map-toolbar">
          <span class="muted" style="font-size:13px">3D live map by BlueMap. It draws the whole world in the background, starting near spawn, so new areas appear over time.</span>
          <span class="grow"></span>
          <a class="btn btn-sm" href="api/servers/${s.id}/livemap/" target="_blank" rel="noopener">Open full screen</a>
        </div>
        <div class="map-wrap">${s.running ? `<iframe src="api/servers/${s.id}/livemap/" title="Live map" allow="fullscreen"></iframe>` : '<div class="map-empty">Start the server to see the live map.</div>'}</div>
      </div>
      ${s.needsRestart ? '<div class="notice warn" style="margin-top:16px"><span class="grow">Restart the server to finish installing the live map.</span></div>' : ''}
      <p class="faint" style="font-size:12px;margin:10px 2px 0">Drag to look around, scroll to zoom. Use the menu in the map to switch between the Overworld, Nether and End, or to a flat top-down view. BlueMap only maps versions it supports; if the map doesn't appear, the Console says why.</p>
      <div class="share-box" id="shareBox"></div>`;
    shareMap(s);
    return;
  }
  // Bedrock: drawn here from what the Blockyard add-on reports.
  $('#tabBody').innerHTML = `
    <div class="card map-card">
      <div class="map-toolbar">
        <select class="input input-sm" id="mapDim"><option value="overworld">Overworld</option><option value="the_end">The End</option></select>
        <div class="map-players" id="mapPlayers"></div>
        <span class="grow"></span>
        <span class="faint map-coords" id="mapCoords"></span>
        <div class="btn-group"><button class="btn btn-sm" id="mapOut" aria-label="Zoom out">−</button><button class="btn btn-sm" id="mapIn" aria-label="Zoom in">+</button></div>
      </div>
      <div class="map-wrap" id="mapWrap"><canvas id="mapCanvas"></canvas><div class="map-empty" id="mapEmpty"></div></div>
    </div>
    <p class="faint" style="font-size:12px;margin:10px 2px 0">The map fills in around players as they explore, about one chunk a second. The Nether isn't mapped because its roof hides everything from above.</p>`;
  const st = { chunks: new Map(), players: [], since: 0, dim: 'overworld', cx: 0, cz: 0, zoom: 4, follow: null, centered: false, total: 0 };
  const canvas = $('#mapCanvas'), wrap = $('#mapWrap'), ctx = canvas.getContext('2d');
  let W = 0, H = 0, dpr = 1;
  const resize = () => {
    dpr = window.devicePixelRatio || 1;
    W = wrap.clientWidth; H = wrap.clientHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    canvas.style.width = `${W}px`; canvas.style.height = `${H}px`;
    draw();
  };
  const toScreen = (x, z) => [(x - st.cx) * st.zoom + W / 2, (z - st.cz) * st.zoom + H / 2];
  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0b0e14';
    ctx.fillRect(0, 0, W, H);
    ctx.imageSmoothingEnabled = false;
    const size = 16 * st.zoom;
    for (const ch of st.chunks.values()) {
      const [sx, sy] = toScreen(ch.x * 16, ch.z * 16);
      if (sx > W || sy > H || sx + size < 0 || sy + size < 0) continue;
      ctx.drawImage(ch.img, sx, sy, size + 0.5, size + 0.5);
    }
    ctx.font = '600 12px -apple-system, system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const p of st.players) {
      if (p.d !== st.dim) continue;
      const [x, y] = toScreen(p.x + 0.5, p.z + 0.5);
      const a = ((p.r || 0) + 180) * Math.PI / 180;
      ctx.save(); ctx.translate(x, y); ctx.rotate(a);
      ctx.beginPath(); ctx.moveTo(0, -11); ctx.lineTo(7, 7); ctx.lineTo(0, 3); ctx.lineTo(-7, 7); ctx.closePath();
      ctx.fillStyle = st.follow === p.n ? '#3ddc84' : '#ffffff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 2; ctx.stroke(); ctx.fill();
      ctx.restore();
      const w = ctx.measureText(p.n).width + 12;
      ctx.fillStyle = 'rgba(0,0,0,.7)'; ctx.beginPath(); ctx.roundRect(x - w / 2, y - 34, w, 20, 6); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.fillText(p.n, x, y - 20);
    }
    const empty = $('#mapEmpty');
    if (empty) {
      const msg = !s.running ? 'Start the server to see the live map.'
        : !st.chunks.size && !st.players.length ? 'Waiting for players… The map is drawn around players once someone joins. If the server was updated, restart it once to load the map add-on.'
        : !st.chunks.size ? 'Drawing the area around players…' : '';
      empty.textContent = msg;
      empty.style.display = msg ? 'grid' : 'none';
    }
  }
  function renderPlayers() {
    const el = $('#mapPlayers');
    if (!el) return;
    el.innerHTML = st.players.map(p => `<button class="chip ${st.follow === p.n ? 'on' : ''}" data-n="${esc(p.n)}" title="Follow ${esc(p.n)}">${ICON.follow}${esc(p.n)}${p.d !== st.dim ? ` <span class="faint">(${esc(prettyId(p.d))})</span>` : ''}</button>`).join('');
    $$('.chip', el).forEach(b => b.addEventListener('click', () => {
      const p = st.players.find(x => x.n === b.dataset.n);
      st.follow = st.follow === b.dataset.n ? null : b.dataset.n;
      if (p && st.follow) { if (p.d !== st.dim) { st.dim = p.d; $('#mapDim').value = p.d; st.chunks.clear(); st.since = 0; } st.cx = p.x; st.cz = p.z; }
      renderPlayers(); draw();
    }));
  }
  async function poll() {
    let r;
    try { r = await api('GET', `servers/${s.id}/map?since=${st.since}&dim=${st.dim}`); } catch { return; }
    if (!$('#mapCanvas')) return;
    for (const c of r.chunks || []) {
      const bin = atob(c.c), rgba = new Uint8ClampedArray(256 * 4);
      for (let i = 0; i < 256; i++) { rgba[i * 4] = bin.charCodeAt(i * 3); rgba[i * 4 + 1] = bin.charCodeAt(i * 3 + 1); rgba[i * 4 + 2] = bin.charCodeAt(i * 3 + 2); rgba[i * 4 + 3] = 255; }
      const img = document.createElement('canvas');
      img.width = img.height = 16;
      img.getContext('2d').putImageData(new ImageData(rgba, 16, 16), 0, 0);
      st.chunks.set(`${c.x}:${c.z}`, { x: c.x, z: c.z, img });
    }
    if (r.now) st.since = r.now - 15000; // overlap a little so late lines aren't missed
    st.players = r.players || [];
    const f = st.players.find(p => p.n === st.follow);
    if (f && f.d === st.dim) { st.cx = f.x; st.cz = f.z; }
    if (!st.centered) {
      const p = st.players.find(x => x.d === st.dim);
      const c = st.chunks.values().next().value;
      if (p) { st.cx = p.x; st.cz = p.z; st.centered = true; } else if (c) { st.cx = c.x * 16 + 8; st.cz = c.z * 16 + 8; st.centered = true; }
    }
    renderPlayers();
    draw();
  }
  // pan, zoom and pinch
  const pointers = new Map();
  let pinch = null;
  canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); });
  canvas.addEventListener('pointermove', e => {
    const rect = canvas.getBoundingClientRect();
    const wx = Math.floor((e.clientX - rect.left - W / 2) / st.zoom + st.cx), wz = Math.floor((e.clientY - rect.top - H / 2) / st.zoom + st.cz);
    $('#mapCoords').textContent = `X ${wx}  Z ${wz}`;
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch) st.zoom = Math.max(0.5, Math.min(16, st.zoom * d / pinch));
      pinch = d;
    } else {
      st.cx -= (e.clientX - prev.x) / st.zoom; st.cz -= (e.clientY - prev.y) / st.zoom;
      if (st.follow) { st.follow = null; renderPlayers(); }
    }
    draw();
  });
  const up = e => { pointers.delete(e.pointerId); if (pointers.size < 2) pinch = null; };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect(), mx = e.clientX - rect.left - W / 2, my = e.clientY - rect.top - H / 2;
    const before = [mx / st.zoom + st.cx, my / st.zoom + st.cz];
    st.zoom = Math.max(0.5, Math.min(16, st.zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
    st.cx = before[0] - mx / st.zoom; st.cz = before[1] - my / st.zoom;
    draw();
  }, { passive: false });
  $('#mapIn').addEventListener('click', () => { st.zoom = Math.min(16, st.zoom * 1.5); draw(); });
  $('#mapOut').addEventListener('click', () => { st.zoom = Math.max(0.5, st.zoom / 1.5); draw(); });
  $('#mapDim').addEventListener('change', e => { st.dim = e.target.value; st.chunks.clear(); st.since = 0; st.centered = false; poll(); });
  MAP.ro = new ResizeObserver(resize);
  MAP.ro.observe(wrap);
  resize();
  poll();
  MAP.timer = setInterval(poll, 1500);
}

// ---------------------------------------------------------------- mod store tab
const fmtCount = n => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
function tabMods() {
  const s = server(S.route.id);
  const plugins = PLUGIN_TYPES.includes(s.type);
  const vanilla = s.type === 'VANILLA';
  const st = { kind: vanilla ? 'datapack' : plugins ? 'plugin' : 'mod', q: '', offset: 0, hits: [], total: 0, loading: false, seq: 0 };
  const label = k => ({ plugin: 'Plugins', mod: 'Mods', datapack: 'Datapacks' }[k]);
  $('#tabBody').innerHTML = `
    ${vanilla ? '<div class="notice info" style="margin-bottom:16px"><span class="grow">Vanilla servers can only use datapacks. For plugins or mods, switch to Paper, Fabric or another software in Settings (make a backup first).</span></div>' : ''}
    <div class="card store-installed" id="installed"></div>
    <div class="card" style="margin-top:16px">
      <div class="store-bar">
        ${vanilla ? '' : `<div class="seg" id="kindSeg">${[plugins ? 'plugin' : 'mod', 'datapack'].map(k => `<button type="button" data-k="${k}" class="${st.kind === k ? 'on' : ''}">${label(k)}</button>`).join('')}</div>`}
        <input class="input store-search" id="storeQ" type="search" placeholder="Search Modrinth…" autocomplete="off">
      </div>
      <div class="store-meta faint" id="storeMeta"></div>
      <div class="store-grid" id="storeGrid"></div>
      <div style="text-align:center;padding:0 16px 16px"><button class="btn btn-sm" id="storeMore" hidden>Show more</button></div>
    </div>
    <p class="faint" style="font-size:12px;margin:10px 2px 0">From <a href="https://modrinth.com" target="_blank" rel="noopener" style="text-decoration:underline">Modrinth</a>. Results only show projects that support this server's Minecraft version. Installs happen when the server restarts, along with anything they need, and updates are picked up on each restart.</p>`;
  function drawInstalled() {
    const cur = server(s.id);
    const mods = cur.mods || [];
    $('#installed').innerHTML = `<div class="card-head"><h3>Installed from the store</h3>${cur.needsRestart && cur.running ? `<button class="btn btn-sm btn-restart" id="modRestart">Restart to apply</button>` : ''}</div>
      ${mods.length ? `<div class="store-list">${mods.map(m => `<div class="store-row">
        ${m.icon ? `<img src="${esc(m.icon)}" alt="" loading="lazy">` : `<span class="store-ph">${ICON.puzzle}</span>`}
        <div class="grow"><b>${esc(m.title)}</b><span class="faint">${esc(label(m.kind === 'datapack' ? 'datapack' : plugins ? 'plugin' : 'mod').replace(/s$/, ''))}</span></div>
        <a class="btn btn-sm btn-ghost" href="https://modrinth.com/project/${esc(m.slug || m.id)}" target="_blank" rel="noopener">Page</a>
        <button class="btn btn-sm btn-ghost" data-rm="${esc(m.id)}">Remove</button></div>`).join('')}</div>`
      : '<div class="card-pad faint" style="font-size:13.5px">Nothing yet. Pick something below and click Install.</div>'}`;
    $$('[data-rm]', $('#installed')).forEach(b => b.addEventListener('click', async () => {
      b.disabled = true;
      try { await api('DELETE', `servers/${s.id}/mods/${b.dataset.rm}`); await refresh(); toast(server(s.id).running ? 'Removed. It goes away when the server restarts.' : 'Removed'); drawInstalled(); drawGrid(); } catch (e) { toast(e.message, 'err'); b.disabled = false; }
    }));
    const r = $('#modRestart');
    if (r) r.addEventListener('click', () => power(s.id, 'restart'));
  }
  function drawGrid() {
    const ids = new Set((server(s.id).mods || []).map(m => m.id));
    $('#storeGrid').innerHTML = st.hits.map(h => `<div class="store-card">
      <div class="store-card-top">${h.icon ? `<img src="${esc(h.icon)}" alt="" loading="lazy">` : `<span class="store-ph">${ICON.puzzle}</span>`}
        <div class="grow" style="min-width:0"><a href="${esc(h.url)}" target="_blank" rel="noopener"><b>${esc(h.title)}</b></a><span class="faint">by ${esc(h.author)} · ${ICON.download} ${fmtCount(h.downloads)}</span></div></div>
      <p>${esc(h.description)}</p>
      ${ids.has(h.id) ? `<button class="btn btn-sm btn-ghost" data-rmh="${esc(h.id)}">Installed ✓ · Remove</button>` : `<button class="btn btn-sm btn-primary" data-add="${esc(h.id)}">Install</button>`}
    </div>`).join('') || (st.loading ? '' : '<div class="faint" style="padding:24px;grid-column:1/-1;text-align:center">Nothing found for this version.</div>');
    $$('[data-add]', $('#storeGrid')).forEach(b => b.addEventListener('click', async () => {
      b.disabled = true; b.innerHTML = '<span class="spinner"></span>';
      try {
        await api('POST', `servers/${s.id}/mods`, { id: b.dataset.add, kind: st.kind });
        await refresh();
        const t = st.hits.find(h => h.id === b.dataset.add);
        toast(server(s.id).running ? `${t ? t.title : 'Added'}: restart the server to install it` : `${t ? t.title : 'Added'}: installs when the server starts`);
        drawInstalled(); drawGrid();
      } catch (e) { toast(e.message, 'err'); b.disabled = false; b.textContent = 'Install'; }
    }));
    $$('[data-rmh]', $('#storeGrid')).forEach(b => b.addEventListener('click', async () => {
      b.disabled = true;
      try { await api('DELETE', `servers/${s.id}/mods/${b.dataset.rmh}`); await refresh(); drawInstalled(); drawGrid(); } catch (e) { toast(e.message, 'err'); b.disabled = false; }
    }));
  }
  async function load(more) {
    const seq = ++st.seq;
    st.loading = true;
    if (!more) { st.offset = 0; st.hits = []; $('#storeMeta').innerHTML = '<span class="spinner"></span> Loading…'; drawGrid(); }
    try {
      const r = await api('GET', `servers/${s.id}/store?kind=${st.kind}&q=${encodeURIComponent(st.q)}&offset=${st.offset}`);
      if (seq !== st.seq || !$('#storeGrid')) return;
      st.hits = more ? st.hits.concat(r.hits) : r.hits;
      st.total = r.total;
      st.offset = st.hits.length;
      $('#storeMeta').textContent = `${st.total.toLocaleString()} ${label(st.kind).toLowerCase()} for ${r.gameVersion ? `Minecraft ${r.gameVersion}` : 'any version (start the server once so Blockyard knows which version it runs)'}${st.q ? '' : ', most downloaded first'}`;
      $('#storeMore').hidden = st.hits.length >= st.total;
    } catch (e) {
      if (seq === st.seq && $('#storeMeta')) $('#storeMeta').textContent = e.message;
    } finally { if (seq === st.seq) { st.loading = false; if ($('#storeGrid')) drawGrid(); } }
  }
  let t;
  $('#storeQ').addEventListener('input', e => { clearTimeout(t); t = setTimeout(() => { st.q = e.target.value.trim(); load(false); }, 300); });
  $('#storeMore').addEventListener('click', () => load(true));
  $$('#kindSeg button').forEach(b => b.addEventListener('click', () => {
    st.kind = b.dataset.k;
    $$('#kindSeg button').forEach(x => x.classList.toggle('on', x === b));
    load(false);
  }));
  drawInstalled();
  load(false);
}

// ---------------------------------------------------------------- settings tab
const sel = (name, val, opts) => `<select class="input" name="${name}">${opts.map(([v, l]) => `<option value="${v}" ${String(v) === String(val) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
const toggle = (name, val, title, desc) => `<div class="toggle-row"><div><b>${title}</b><span>${desc}</span></div><label class="switch"><input type="checkbox" name="${name}" ${val ? 'checked' : ''}><i></i></label></div>`;
function memMaxMb() { return S.system ? Math.max(1024, Math.floor((S.system.mem.total / 1048576 - 768) / 256) * 256) : 8192; }

function tabSettings() {
  const s = server(S.route.id);
  const st = s.settings;
  const java = s.edition === 'java';
  $('#tabBody').innerHTML = `
    <form id="setForm">
      <div class="card settings-section"><div class="card-head"><h3>Server</h3></div><div class="card-pad form-grid">
        <div class="field"><label>Server name</label><input class="input" name="name" value="${esc(s.name)}" maxlength="40"></div>
        <div class="field"><label>Game version</label>${versionSelect('version', java ? s.type : 'BEDROCK', s.version)}<span class="hint">${java ? 'Latest keeps you on the newest release. Moving a world to an older version can damage it, so make a backup first.' : 'Bedrock players can only join a server on the same version as their game, which updates itself, so Bedrock servers stay on the latest release.'}</span></div>
        ${java ? `<div class="field"><label>Server software</label>${sel('type', s.type, Object.entries(TYPES).map(([k, v]) => [k, v.name]))}<span class="hint">Switching software on an existing world may break plugins or mods. Make a backup first.</span></div>
        <div class="field"><label>Memory (RAM)</label><div class="range-wrap"><input type="range" name="memory" min="512" max="${memMaxMb()}" step="256" value="${s.memory}"><output>${fmtMem(s.memory)}</output></div><span class="hint">Your Umbrel has ${S.system ? fmtBytes(S.system.mem.total) : '?'} in total, shared with other apps.</span></div>` : ''}
        <div class="field full">${toggle('autostart', s.autostart !== false, 'Start automatically', 'Start this server when the Umbrel boots, and restart it if it crashes.')}</div>
        ${java ? `<div class="field full">${toggle('livemap', s.livemap !== false && LIVEMAP.includes(s.type), 'Live map', LIVEMAP.includes(s.type) ? 'Installs BlueMap, which draws a 3D map of your world for the Live map tab. Rendering uses some extra CPU in the background.' : 'Not available on Vanilla.')}</div>` : ''}
      </div></div>

      <div class="card settings-section"><div class="card-head"><h3>Network</h3></div><div class="card-pad form-grid">
        <div class="field"><label>${java ? 'Java port (TCP)' : 'Bedrock port (TCP)'}</label><input class="input" type="number" name="port" min="1024" max="65535" value="${s.port}"><span class="hint">${java ? 'Java players connect on 25565 unless you change it.' : `Bedrock players connect on 19132 unless you change it. The server also uses UDP ports ${s.udpPorts ? `${s.udpPorts.start}–${s.udpPorts.start + s.udpPorts.count - 1}` : ''} for gameplay.`} If another app on your Umbrel uses these ports, pick a different one.</span></div>
        ${java ? `<div class="field"><label>Crossplay Bedrock port (TCP + UDP)</label><input class="input" type="number" name="bedrockPort" min="1024" max="65535" value="${s.bedrockPort || ''}" placeholder="Picked automatically" ${s.crossplay ? '' : 'disabled'}><span class="hint">Bedrock players connect on 19132 unless you change it. For players outside your home, forward this port for both TCP and UDP on your router.</span></div>
        <div class="field full" id="cpField">${toggle('crossplay', s.crossplay, 'Bedrock crossplay (Geyser + Floodgate)', crossplayNote(s.type, s.version) || 'Let phone, console and Windows players join this Java server, without a Java account.')}</div>` : ''}
      </div></div>

      <div class="card settings-section"><div class="card-head"><h3>Gameplay</h3></div><div class="card-pad form-grid">
        <div class="field full"><label>${java ? 'Message of the day (MOTD)' : 'Server name shown in the server list'}</label><input class="input" name="motd" value="${esc(st.motd)}" maxlength="120"></div>
        <div class="field"><label>Game mode</label>${sel('gamemode', st.gamemode, [['survival', 'Survival'], ['creative', 'Creative'], ['adventure', 'Adventure']].concat(java ? [['spectator', 'Spectator']] : []))}</div>
        <div class="field"><label>Difficulty</label>${sel('difficulty', st.difficulty, [['peaceful', 'Peaceful'], ['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard']])}</div>
        <div class="field"><label>Max players</label><input class="input" type="number" name="maxPlayers" min="1" max="500" value="${st.maxPlayers}"></div>
        <div class="field"><label>View distance (chunks)</label><input class="input" type="number" name="viewDistance" min="3" max="32" value="${st.viewDistance}"><span class="hint">Lower is easier on a Raspberry Pi. 6–10 is a good range.</span></div>
        ${java ? `<div class="field"><label>Spawn protection radius</label><input class="input" type="number" name="spawnProtection" min="0" max="256" value="${st.spawnProtection}"></div><div></div>` : ''}
        ${java ? toggle('pvp', st.pvp, 'PvP', 'Players can damage each other.') : toggle('allowCheats', st.allowCheats, 'Allow cheats', 'Lets operators use commands like /give and /gamemode.')}
        ${toggle('whitelist', st.whitelist, java ? 'Whitelist' : 'Allowlist', 'Only listed players can join. Manage the list on the Players tab.')}
        ${toggle('onlineMode', st.onlineMode, java ? 'Online mode' : 'Xbox Live sign-in', java ? 'Check accounts with Mojang. Turn this off only for offline or LAN play.' : 'Players must be signed in to Xbox Live.')}
        ${java ? toggle('allowFlight', st.allowFlight, 'Allow flight', 'Stop players with flight mods from being kicked.') : ''}
        ${java ? toggle('hardcore', st.hardcore, 'Hardcore', 'One life. Hard difficulty is locked on.') : ''}
      </div></div>

      <div class="card settings-section"><div class="card-head"><h3>World generation</h3><span class="faint" style="font-size:12px">Only affects newly generated worlds</span></div><div class="card-pad form-grid">
        <div class="field"><label>Seed</label><input class="input" name="seed" value="${esc(st.seed)}" placeholder="Random"></div>
        <div class="field"><label>World type</label>${sel('levelType', st.levelType, java ? [['normal', 'Default'], ['flat', 'Superflat'], ['amplified', 'Amplified'], ['large_biomes', 'Large biomes']] : [['normal', 'Default'], ['flat', 'Flat']])}</div>
      </div></div>

      <div class="card settings-section"><div class="card-head"><h3>Appearance</h3></div><div class="card-pad bg-setting">
        <div class="bg-preview${s.background ? ' has-bg' : ''}"${bgStyle(s)}>${s.background ? '' : '<span class="faint">No background</span>'}</div>
        <div class="bg-copy">
          <b>Background image</b>
          <div class="muted" style="font-size:13px;margin:4px 0 12px">Shown behind this server's header and on its card on the Overview page. Use a wide image (PNG, JPEG, GIF or WebP, up to 15 MB). It's stored on your Umbrel.</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <label class="btn btn-sm btn-primary">${s.background ? 'Change image' : 'Upload image'}<input type="file" id="bgFile" accept="image/png,image/jpeg,image/gif,image/webp" hidden></label>
            ${s.background ? '<button type="button" class="btn btn-sm btn-ghost" id="bgRemove">Remove</button>' : ''}
          </div>
        </div>
      </div>
      ${java ? `<div class="card-pad bg-setting" style="border-top:1px solid var(--border)">
        <div class="mc-listing">
          <img src="api/servers/${s.id}/server-icon?v=${s.icon ? s.icon.at : 0}" alt="" width="64" height="64">
          <div><div class="mc-listing-name">${esc(s.name)}</div><div class="mc-listing-motd">${esc(st.motd || 'A Minecraft Server')}</div></div>
        </div>
        <div class="bg-copy">
          <b>Server icon</b>
          <div class="muted" style="font-size:13px;margin:4px 0 12px">The picture Java players see next to this server in their multiplayer list. Pick any image: Blockyard crops it to a square and shrinks it to the 64 × 64 pixels Minecraft needs. Players see the new icon after the server restarts.</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <label class="btn btn-sm btn-primary">Change icon<input type="file" id="iconFile" accept="image/png,image/jpeg,image/gif,image/webp" hidden></label>
            ${s.icon && s.icon.custom ? '<button type="button" class="btn btn-sm btn-ghost" id="iconReset">Use the Blockyard icon</button>' : ''}
          </div>
        </div>
      </div>` : ''}</div>

      <div class="card settings-section" style="border-color:rgba(255,92,108,.3)"><div class="card-head"><h3 style="color:#ff8c97">Danger zone</h3></div><div class="card-pad" style="display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap">
        <div><b>Delete this server</b><div class="muted" style="font-size:13px">Removes the server. You choose whether its world and backups are deleted too.</div></div>
        <button type="button" class="btn btn-danger" id="delBtn">Delete server</button>
      </div></div>

      <div class="save-bar"><button type="button" class="btn btn-ghost" id="resetBtn">Discard changes</button><button class="btn btn-primary" id="saveBtn">Save changes</button></div>
    </form>`;
  const form = $('#setForm');
  const range = $('input[name=memory]', form);
  if (range) range.addEventListener('input', () => { range.nextElementSibling.textContent = fmtMem(+range.value); });
  const cp = $('input[name=crossplay]', form);
  if (cp) cp.addEventListener('change', () => { $('input[name=bedrockPort]', form).disabled = !cp.checked; });
  fillVersions(form.elements.version);
  // Crossplay depends on the software and version picked.
  const syncCross = () => {
    if (!cp) return;
    const note = crossplayNote(form.elements.type.value, form.elements.version.value);
    cp.disabled = !!note;
    if (note) cp.checked = false;
    $('#cpField .toggle-row span').textContent = note || 'Let phone, console and Windows players join this Java server, without a Java account.';
    $('input[name=bedrockPort]', form).disabled = !cp.checked;
  };
  if (java) {
    form.elements.version.addEventListener('change', syncCross);
    form.elements.type.addEventListener('change', () => { form.elements.version.dataset.vtype = form.elements.type.value; fillVersions(form.elements.version); syncCross(); });
    syncCross();
  }
  // Show the save bar only while something differs from what's saved.
  const snap = () => JSON.stringify([...form.elements].filter(el => el.name && el.type !== 'file')
    .map(el => [el.name, el.type === 'checkbox' ? el.checked : el.value]));
  const saved = snap();
  const bar = $('.save-bar', form);
  const syncBar = () => bar.classList.toggle('show', snap() !== saved);
  form.addEventListener('input', syncBar);
  form.addEventListener('change', syncBar);
  $('#resetBtn').addEventListener('click', tabSettings);
  $('#delBtn').addEventListener('click', () => deleteServer(s));
  $('#bgFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) { toast('That image is over 15 MB. Try a smaller one.', 'err'); return; }
    try {
      toast('Uploading background…');
      await api('PUT', `servers/${s.id}/background`, file, { raw: true });
      await refresh();
      toast('Background updated');
      tabSettings();
    } catch (err) { toast(err.message, 'err'); }
  });
  // Server icon: crop the picked image to a centred square and shrink it to
  // 64x64 in halves, which keeps it sharp, then upload the PNG.
  const iconIn = $('#iconFile');
  if (iconIn) iconIn.addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const url = URL.createObjectURL(file);
      const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("That file isn't an image Blockyard can read.")); i.src = url; });
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      let c = document.createElement('canvas');
      c.width = c.height = Math.max(64, side);
      c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      while (c.width > 64) {
        const n = document.createElement('canvas');
        n.width = n.height = Math.max(64, Math.floor(c.width / 2));
        const x = n.getContext('2d');
        x.imageSmoothingQuality = 'high';
        x.drawImage(c, 0, 0, n.width, n.height);
        c = n;
      }
      const png = await new Promise(ok => c.toBlob(ok, 'image/png'));
      toast('Uploading icon…');
      await api('PUT', `servers/${s.id}/server-icon`, png, { raw: true });
      await refresh();
      toast(server(s.id).running ? 'Icon saved. Restart the server to show it.' : 'Icon saved');
      tabSettings();
    } catch (err) { toast(err.message, 'err'); }
  });
  const iconReset = $('#iconReset');
  if (iconReset) iconReset.addEventListener('click', async () => {
    try {
      await api('DELETE', `servers/${s.id}/server-icon`);
      await refresh();
      toast(server(s.id).running ? 'Back to the Blockyard icon. Restart the server to show it.' : 'Back to the Blockyard icon');
      tabSettings();
    } catch (err) { toast(err.message, 'err'); }
  });
  const bgRm = $('#bgRemove');
  if (bgRm) bgRm.addEventListener('click', async () => {
    try { await api('DELETE', `servers/${s.id}/background`); await refresh(); toast('Background removed'); tabSettings(); } catch (err) { toast(err.message, 'err'); }
  });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const f = name => form.elements[name];
    const body = {
      name: f('name').value, version: f('version').value, autostart: f('autostart').checked, port: +f('port').value,
      settings: {
        motd: f('motd').value, gamemode: f('gamemode').value, difficulty: f('difficulty').value,
        maxPlayers: +f('maxPlayers').value, viewDistance: +f('viewDistance').value,
        whitelist: f('whitelist').checked, onlineMode: f('onlineMode').checked,
        seed: f('seed').value, levelType: f('levelType').value,
      },
    };
    if (java) {
      Object.assign(body, { type: f('type').value, memory: +f('memory').value, crossplay: f('crossplay').checked, livemap: f('livemap').checked });
      if (f('crossplay').checked && f('bedrockPort').value) body.bedrockPort = +f('bedrockPort').value;
      Object.assign(body.settings, { pvp: f('pvp').checked, allowFlight: f('allowFlight').checked, hardcore: f('hardcore').checked, spawnProtection: +f('spawnProtection').value });
    } else body.settings.allowCheats = f('allowCheats').checked;
    const nv = body.version;
    if (java && nv !== s.version && nv !== 'LATEST' && (s.version === 'LATEST' || !versionAtLeast(nv, s.version))
      && !await confirmDialog(`Switch to Minecraft ${nv}?`, 'Opening a world in an older version of Minecraft than it was last played in can damage or reset parts of it. Make a backup in the Backups tab first. Plugins and mods that don\'t support this version will be skipped.', { ok: 'Switch version' })) return;
    const btn = $('#saveBtn');
    btn.disabled = true;
    try {
      const updated = await api('PATCH', `servers/${s.id}`, body);
      Object.assign(s, updated);
      toast(updated.running ? 'Saved. Restart the server to apply your changes.' : 'Settings saved');
      await refresh();
      tabSettings();
    } catch (err) { toast(err.message, 'err'); btn.disabled = false; }
  });
}
// A version dropdown: Latest first, then every release the chosen software
// has, loaded from the panel (which asks Mojang, Paper, Fabric and so on).
const VERSIONS = {};
function versionSelect(name, type, current, id = '') {
  const fixed = type === 'BEDROCK' ? [['LATEST', 'Latest release'], ['PREVIEW', 'Preview (beta)']] : [['LATEST', 'Latest release']];
  const extra = current && !fixed.some(([v]) => v === current) ? [[current, current]] : [];
  return `<select class="input" name="${name}" ${id ? `id="${id}"` : ''} data-vtype="${type}">${fixed.concat(extra).map(([v, l]) => `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
}
async function fillVersions(sel) {
  if (!sel || sel.dataset.vtype === 'BEDROCK') return;
  const type = sel.dataset.vtype;
  try { VERSIONS[type] = VERSIONS[type] || (await api('GET', `versions?type=${type}`)).versions; } catch { return; }
  if (!sel.isConnected || sel.dataset.vtype !== type) return;
  const cur = sel.value;
  const list = VERSIONS[type];
  const extra = cur !== 'LATEST' && !list.includes(cur) ? `<option value="${esc(cur)}">${esc(cur)} (not offered for ${esc(TYPES[type].name)})</option>` : '';
  sel.innerHTML = `<option value="LATEST">Latest release${list[0] ? ` (${esc(list[0])})` : ''}</option>${extra}<optgroup label="${esc(TYPES[type].name)} versions">${list.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('')}</optgroup>`;
  sel.value = cur;
}
async function deleteServer(s) {
  const r = await confirmDialog(`Delete ${s.name}?`, 'The server will be stopped and removed from Blockyard.', {
    danger: true, ok: 'Delete server',
    extra: `<label class="toggle-row" style="margin-top:16px;cursor:pointer"><div><b>Also delete the world and backups</b><span>This can't be undone.</span></div><span class="switch"><input type="checkbox" name="files"><i></i></span></label>`,
  });
  if (!r) return;
  try {
    await api('DELETE', `servers/${s.id}${r.files ? '?files=1' : ''}`);
    toast(`${s.name} deleted`);
    location.hash = '#/';
    refresh();
  } catch (e) { toast(e.message, 'err'); }
}

// ---------------------------------------------------------------- files tab
function tabFiles() {
  S.filePath = S.filePath && S.fileServer === S.route.id ? S.filePath : '';
  S.fileServer = S.route.id;
  $('#tabBody').innerHTML = `
    <div class="card">
      <div class="card-head"><div class="breadcrumb" id="fCrumb"></div>
        <div style="display:flex;gap:8px"><button class="btn btn-sm" id="fNewDir">New folder</button><button class="btn btn-sm" id="fNewFile">New file</button><label class="btn btn-sm btn-primary">Upload<input type="file" id="fUpload" multiple hidden></label></div></div>
      <table class="table"><thead><tr><th>Name</th><th class="hide-sm">Size</th><th class="hide-sm">Modified</th><th></th></tr></thead><tbody id="fBody"><tr><td colspan="4" class="muted">Loading…</td></tr></tbody></table>
    </div>`;
  $('#fNewDir').addEventListener('click', async () => {
    const n = prompt('Folder name');
    if (!n) return;
    try { await api('POST', `servers/${S.route.id}/mkdir?path=${encodeURIComponent(joinPath(S.filePath, n))}`); loadFiles(); } catch (e) { toast(e.message, 'err'); }
  });
  $('#fNewFile').addEventListener('click', () => {
    const n = prompt('File name');
    if (n) editFile(joinPath(S.filePath, n), '');
  });
  $('#fUpload').addEventListener('change', async e => {
    const files = [...e.target.files];
    for (const file of files) {
      try {
        toast(`Uploading ${file.name}…`);
        await api('PUT', `servers/${S.route.id}/file?path=${encodeURIComponent(joinPath(S.filePath, file.name))}`, file, { raw: true });
      } catch (err) { toast(`${file.name}: ${err.message}`, 'err'); }
    }
    e.target.value = '';
    if (files.length) toast(`Uploaded ${files.length} file${files.length > 1 ? 's' : ''}`);
    loadFiles();
  });
  loadFiles();
}
const joinPath = (a, b) => [a, b].filter(Boolean).join('/');
async function loadFiles() {
  const id = S.route.id;
  const p = S.filePath;
  const segs = p ? p.split('/') : [];
  $('#fCrumb').innerHTML = `<a href="#" data-p="">/data</a>${segs.map((seg, i) => `<span class="faint">/</span><a href="#" data-p="${esc(segs.slice(0, i + 1).join('/'))}">${esc(seg)}</a>`).join('')}`;
  $$('#fCrumb a').forEach(a => a.addEventListener('click', e => { e.preventDefault(); S.filePath = a.dataset.p; loadFiles(); }));
  let list;
  try { list = await api('GET', `servers/${id}/files?path=${encodeURIComponent(p)}`); } catch (e) { toast(e.message, 'err'); return; }
  const body = $('#fBody');
  if (!body) return;
  body.innerHTML = (p ? `<tr class="clickable" data-up><td colspan="4"><div class="fname">${ICON.folder} ..</div></td></tr>` : '')
    + (list.length ? list.map(f => `
      <tr class="clickable" data-name="${esc(f.name)}" data-dir="${f.dir ? 1 : 0}">
        <td><div class="fname">${f.dir ? ICON.folder : ICON.file}<span>${esc(f.name)}</span></div></td>
        <td class="muted hide-sm">${f.dir ? '—' : fmtBytes(f.size)}</td>
        <td class="muted hide-sm">${f.modified ? fmtDate(f.modified) : ''}</td>
        <td class="actions">${f.dir ? '' : `<a class="btn btn-sm btn-ghost" href="api/servers/${id}/file?download=1&path=${encodeURIComponent(joinPath(p, f.name))}" download>Download</a>`}<button class="btn btn-sm btn-ghost" data-del>Delete</button></td>
      </tr>`).join('') : '<tr><td colspan="4" class="muted">This folder is empty. Start the server once to generate its files.</td></tr>');
  const up = $('[data-up]', body);
  if (up) up.addEventListener('click', () => { S.filePath = segs.slice(0, -1).join('/'); loadFiles(); });
  $$('tr[data-name]', body).forEach(tr => tr.addEventListener('click', async e => {
    const full = joinPath(p, tr.dataset.name);
    if (e.target.closest('a')) return;
    if (e.target.closest('[data-del]')) {
      if (!await confirmDialog(`Delete ${tr.dataset.name}?`, `This permanently deletes <span class="mono">${esc(full)}</span>${tr.dataset.dir === '1' ? ' and everything in it' : ''}.`, { danger: true, ok: 'Delete' })) return;
      try { await api('DELETE', `servers/${id}/file?path=${encodeURIComponent(full)}`); loadFiles(); } catch (err) { toast(err.message, 'err'); }
      return;
    }
    if (tr.dataset.dir === '1') { S.filePath = full; loadFiles(); return; }
    try { editFile(full, (await api('GET', `servers/${id}/file?path=${encodeURIComponent(full)}`)).content); } catch (err) { toast(err.message, 'err'); }
  }));
}
function editFile(p, content) {
  const id = S.route.id;
  const m = modal(`
    <div class="modal-head"><h2 class="mono" style="font-size:15px">${esc(p)}</h2><button class="icon-btn" data-close>${ICON.x}</button></div>
    <div class="modal-body" style="padding:16px"><textarea class="input" id="edText" rows="24" spellcheck="false">${esc(content)}</textarea>
      ${/server\.properties$/.test(p) ? '<p class="faint" style="font-size:12px;margin:10px 0 0">Settings that Blockyard manages (game mode, difficulty, MOTD and others) are rewritten from the Settings tab on every restart. Change those there instead.</p>' : ''}</div>
    <div class="modal-foot"><span class="faint" style="font-size:12px">Ctrl/⌘ + S to save</span><div style="display:flex;gap:10px"><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" id="edSave">Save file</button></div></div>`, { wide: true });
  const ta = $('#edText', m.el);
  const save = async () => {
    try { await api('PUT', `servers/${id}/file?path=${encodeURIComponent(p)}`, ta.value, { raw: true }); toast('File saved'); m.close(); if ($('#fBody')) loadFiles(); } catch (e) { toast(e.message, 'err'); }
  };
  $('#edSave', m.el).addEventListener('click', save);
  ta.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); save(); }
    if (e.key === 'Tab') { e.preventDefault(); const i = ta.selectionStart; ta.setRangeText('  ', i, ta.selectionEnd, 'end'); }
  });
  ta.focus();
}

// ---------------------------------------------------------------- backups tab
function tabBackups() {
  const s = server(S.route.id);
  $('#tabBody').innerHTML = `
    <div class="card">
      <div class="card-head"><div><h3>Backups</h3><div class="faint" style="font-size:12px;margin-top:2px">Saves your worlds, configs, plugins and mods. Server software is downloaded again when needed.</div></div>
        <button class="btn btn-primary" id="bNew">Create backup</button></div>
      <table class="table"><thead><tr><th>Backup</th><th class="hide-sm">Size</th><th></th></tr></thead><tbody id="bBody"><tr><td colspan="3" class="muted">Loading…</td></tr></tbody></table>
    </div>`;
  $('#bNew').addEventListener('click', async () => {
    try { await api('POST', `servers/${s.id}/backups`); toast('Backup started'); refresh(); pollBackups(); } catch (e) { toast(e.message, 'err'); }
  });
  loadBackups();
}
function pollBackups() {
  const id = S.route.id;
  const t = setInterval(async () => {
    const s = server(id);
    if (!s || S.route.tab !== 'backups') return clearInterval(t);
    if (!['backing-up', 'restoring'].includes(s.status)) { clearInterval(t); loadBackups(); if (s.error) toast(s.error, 'err'); else toast('Done'); }
  }, 1500);
}
async function loadBackups() {
  const s = server(S.route.id);
  let list;
  try { list = await api('GET', `servers/${s.id}/backups`); } catch (e) { toast(e.message, 'err'); return; }
  const body = $('#bBody');
  if (!body) return;
  body.innerHTML = list.length ? list.map(b => `
    <tr data-b="${esc(b.name)}"><td><b>${fmtDate(b.created)}</b>${/before-restore/.test(b.name) ? ' <span class="badge badge-soft">auto · before restore</span>' : ''}<div class="faint mono" style="font-size:12px">${esc(b.name)}</div></td>
      <td class="muted hide-sm">${fmtBytes(b.size)}</td>
      <td class="actions"><a class="btn btn-sm btn-ghost" href="api/servers/${s.id}/backups/${encodeURIComponent(b.name)}" download>Download</a>
        <button class="btn btn-sm btn-restart" data-restore>Restore</button>
        <button class="btn btn-sm btn-ghost" data-del>Delete</button></td></tr>`).join('')
    : '<tr><td colspan="3" class="muted">No backups yet. Create one before big changes, like updating or switching software.</td></tr>';
  $$('tr[data-b]', body).forEach(tr => {
    const name = tr.dataset.b;
    $('[data-restore]', tr).addEventListener('click', async () => {
      if (!await confirmDialog('Restore this backup?', 'The server will stop, and its current world and settings will be replaced with this backup. A safety backup of the current state is made first.', { ok: 'Restore' })) return;
      try { await api('POST', `servers/${s.id}/backups/${encodeURIComponent(name)}/restore`); toast('Restore started'); refresh(); pollBackups(); } catch (e) { toast(e.message, 'err'); }
    });
    $('[data-del]', tr).addEventListener('click', async () => {
      if (!await confirmDialog('Delete backup?', 'This backup will be permanently deleted.', { danger: true, ok: 'Delete' })) return;
      try { await api('DELETE', `servers/${s.id}/backups/${encodeURIComponent(name)}`); loadBackups(); } catch (e) { toast(e.message, 'err'); }
    });
  });
}

// ---------------------------------------------------------------- create wizard
function openCreate() {
  const arm = S.system && S.system.arch !== 'x64';
  const availMb = S.system ? S.system.mem.available / 1048576 : 4096;
  const w = { step: 1, edition: 'java', type: 'PAPER', name: '', version: 'LATEST', memory: Math.max(1024, Math.min(4096, Math.floor(availMb * 0.6 / 256) * 256)), crossplay: true, gamemode: 'survival', difficulty: 'easy' };
  const m = modal('<div id="wiz"></div>', { wide: true });
  const root = $('#wiz', m.el);
  function draw() {
    const stepper = `<div class="steps"><span class="${w.step === 1 ? 'on' : ''}">1 · Edition</span><span>›</span><span class="${w.step === 2 ? 'on' : ''}">2 · Configure</span></div>`;
    if (w.step === 1) {
      root.innerHTML = `
        <div class="modal-head"><div><h2>Create a server</h2>${stepper}</div><button class="icon-btn" data-x>${ICON.x}</button></div>
        <div class="modal-body"><div class="choice-grid">
          <button class="choice ${w.edition === 'java' ? 'selected' : ''}" data-ed="java">
            <div class="ed-icon java">J</div><b>Java Edition</b><p>For PC, Mac and Linux players. Supports plugins and mods with Paper, Fabric and Forge. Add crossplay to let Bedrock players join too.</p>
            <span class="tag badge badge-x">Recommended</span></button>
          <button class="choice ${w.edition === 'bedrock' ? 'selected' : ''}" data-ed="bedrock">
            <div class="ed-icon bedrock">B</div><b>Bedrock Edition</b><p>The official Bedrock server, for phones, tablets, Xbox, PlayStation, Switch and Windows players.</p>
            ${arm ? '<span class="tag badge badge-soft">Emulated on ARM</span>' : ''}</button>
        </div>
        <button class="import-link" data-import>${ICON.box}<span><b>Import an existing world</b><span>Upload a zip of a Java world or a whole server folder, from your computer or another host.</span></span><span class="grow"></span>›</button>
        ${arm ? '<div class="notice info" style="margin:18px 0 0"><span class="grow">Your Umbrel has an ARM processor. The official Bedrock server only runs through an emulator here, which is slower. A Java server with crossplay gives Bedrock players a smoother game.</span></div>' : ''}
        </div>
        <div class="modal-foot"><span></span><button class="btn btn-primary" data-next>Continue</button></div>`;
      $$('[data-ed]', root).forEach(b => b.addEventListener('click', () => { w.edition = b.dataset.ed; draw(); }));
      $('[data-next]', root).addEventListener('click', () => { w.imp = null; w.step = 2; draw(); });
      $('[data-import]', root).addEventListener('click', () => { w.step = 'import'; draw(); });
    } else if (w.step === 'import') {
      root.innerHTML = `
        <div class="modal-head"><div><h2>Import a world</h2><div class="steps"><span class="on">1 · Upload</span><span>›</span><span>2 · Configure</span></div></div><button class="icon-btn" data-x>${ICON.x}</button></div>
        <div class="modal-body">
          <label class="drop" id="drop">
            <input type="file" id="impFile" accept=".zip,application/zip" hidden>
            ${ICON.box}<b>Choose a .zip file</b><span class="faint">or drop it here. A world folder, a whole server folder, or a backup from another host all work. Blockyard finds the world inside.</span>
          </label>
          <div id="impProgress" hidden><div class="row" style="display:flex;justify-content:space-between;font-size:13px;margin:16px 0 6px"><span id="impLabel">Uploading…</span><span id="impPct"></span></div><div class="meter"><i id="impBar" style="width:0%"></i></div></div>
          <div id="impList"></div>
          <p class="faint" style="font-size:12px;margin:16px 0 0">Java worlds only for now. Bedrock players can still join an imported Java world with crossplay. The zip is stored on your Umbrel until the server is created.</p>
        </div>
        <div class="modal-foot"><button class="btn btn-ghost" data-back>Back</button><span></span></div>`;
      $('[data-back]', root).addEventListener('click', () => { w.step = 1; draw(); });
      const useImport = imp => {
        w.imp = imp; w.edition = 'java'; w.type = 'PAPER'; w.version = 'LATEST'; w.crossplay = true;
        w.name = w.name || (imp.id.replace(/-[0-9a-f]{6}$/, '').replace(/[-_]+/g, ' ').replace(/\bworld\b/i, '').trim() || imp.worldName);
        if (imp.settings.gamemode) w.gamemode = imp.settings.gamemode;
        if (imp.settings.difficulty) w.difficulty = imp.settings.difficulty;
        w.step = 2; draw();
      };
      const list = async () => {
        let items = [];
        try { items = (await api('GET', 'imports')).filter(x => !x.error); } catch { /* none */ }
        const el = $('#impList', root);
        if (!el || !items.length) return;
        el.innerHTML = `<div class="faint" style="font-size:12px;margin:18px 0 8px;text-transform:uppercase;letter-spacing:.06em">Already uploaded</div>` + items.map(x => `
          <div class="store-row" style="border:1px solid var(--border);border-radius:9px;margin-bottom:8px"><span class="store-ph">${ICON.box}</span>
            <div class="grow"><b>${esc(x.id)}</b><span class="faint">${x.edition === 'java' ? 'Java' : 'Bedrock'} world${x.version ? `, Minecraft ${esc(x.version)}` : ''} · ${fmtBytes(x.worldBytes)}</span></div>
            <button class="btn btn-sm btn-ghost" data-del="${esc(x.id)}">Delete</button><button class="btn btn-sm btn-primary" data-use="${esc(x.id)}" ${x.edition === 'java' ? '' : 'disabled'}>Use</button></div>`).join('');
        $$('[data-use]', el).forEach(b => b.addEventListener('click', () => useImport(items.find(x => x.id === b.dataset.use))));
        $$('[data-del]', el).forEach(b => b.addEventListener('click', async () => { await api('DELETE', `imports/${b.dataset.del}`).catch(() => {}); el.innerHTML = ''; list(); }));
      };
      list();
      const upload = file => {
        if (!/\.zip$/i.test(file.name)) { toast('Choose a .zip file', 'err'); return; }
        $('#drop', root).hidden = true;
        $('#impProgress', root).hidden = false;
        const xhr = new XMLHttpRequest();
        xhr.open('PUT', `api/imports?name=${encodeURIComponent(file.name)}`);
        xhr.upload.onprogress = e => {
          if (!e.lengthComputable) return;
          const f = e.loaded / e.total;
          $('#impBar', root).style.width = `${f * 100}%`;
          $('#impPct', root).textContent = `${fmtBytes(e.loaded)} of ${fmtBytes(e.total)}`;
          if (f >= 1) $('#impLabel', root).textContent = 'Checking the world…';
        };
        xhr.onload = () => {
          let r = {};
          try { r = JSON.parse(xhr.responseText); } catch { /* not json */ }
          if (xhr.status >= 200 && xhr.status < 300) {
            if (r.edition !== 'java') { toast('That\'s a Bedrock world. Importing Bedrock worlds isn\'t supported yet.', 'err'); w.step = 'import'; draw(); return; }
            useImport(r);
          } else { toast(r.error || `Upload failed (HTTP ${xhr.status})`, 'err'); draw(); }
        };
        xhr.onerror = () => { toast('Upload failed. Check your connection and try again.', 'err'); draw(); };
        xhr.send(file);
      };
      $('#impFile', root).addEventListener('change', e => { if (e.target.files[0]) upload(e.target.files[0]); });
      const drop = $('#drop', root);
      drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
      drop.addEventListener('dragleave', () => drop.classList.remove('over'));
      drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) upload(e.dataTransfer.files[0]); });
    } else {
      const java = w.edition === 'java';
      root.innerHTML = `
        <div class="modal-head"><div><h2>${java ? 'Java' : 'Bedrock'} server</h2>${stepper}</div><button class="icon-btn" data-x>${ICON.x}</button></div>
        <div class="modal-body">
          ${w.imp ? `<div class="notice info" style="margin:0 0 18px"><span class="grow">Importing <b>${esc(w.imp.worldName)}</b>${w.imp.version ? ` from Minecraft ${esc(w.imp.version)}` : ''} (${fmtBytes(w.imp.worldBytes)})${w.imp.whitelisted ? `, with its whitelist of ${w.imp.whitelisted} players` : ''}${Object.keys(w.imp.settings).length ? ' and the settings from its server.properties' : ''}. The world is upgraded to the version you pick when the server first starts.</span></div>` : ''}
          <div class="form-grid">
            <div class="field full"><label>Server name</label><input class="input" id="wName" maxlength="40" placeholder="${java ? 'Survival World' : 'Bedrock World'}" value="${esc(w.name)}"></div>
            ${java ? `<div class="field full"><label>Software</label><div class="choice-grid three">${Object.entries(TYPES).map(([k, t]) => `
              <button class="choice choice-sm ${w.type === k ? 'selected' : ''}" data-type="${k}"><b>${t.name}${t.rec ? ' <span class="badge badge-x" style="margin-left:4px">Best</span>' : ''}</b><p>${t.desc}</p></button>`).join('')}</div></div>` : ''}
            <div class="field"><label>Version</label>${versionSelect('wVer', java ? w.type : 'BEDROCK', w.version, 'wVer')}<span class="hint">${java ? 'Pick an older version to play classic Minecraft. Plugins and mods are limited on very old versions.' : 'Bedrock players can only join servers on the same version as their game, so Bedrock servers use the latest release.'}</span></div>
            ${java ? `<div class="field"><label>Memory (RAM)</label><div class="range-wrap"><input type="range" id="wMem" min="512" max="${memMaxMb()}" step="256" value="${w.memory}"><output>${fmtMem(w.memory)}</output></div><span class="hint">${S.system ? fmtBytes(S.system.mem.available) : '?'} free right now. 2 GB is plenty for a few friends.</span></div>` : '<div></div>'}
            <div class="field"><label>Game mode</label>${sel('wGm', w.gamemode, [['survival', 'Survival'], ['creative', 'Creative'], ['adventure', 'Adventure']])}</div>
            <div class="field"><label>Difficulty</label>${sel('wDiff', w.difficulty, [['peaceful', 'Peaceful'], ['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard']])}</div>
            ${java ? `<div class="field full">${!crossplayNote(w.type, w.version)
              ? toggle('wCross', w.crossplay, 'Bedrock crossplay', 'Installs Geyser and Floodgate, so phone, console and Windows players can join this Java server.')
              : `<div class="toggle-row"><div><b>Bedrock crossplay</b><span>${crossplayNote(w.type, w.version)}</span></div></div>`}</div>` : ''}
          </div>
          <p class="faint" style="font-size:12px;margin:18px 0 0">By creating a server you agree to the <a href="https://www.minecraft.net/eula" target="_blank" rel="noopener" style="text-decoration:underline">Minecraft EULA</a>. The first start downloads the server, which can take a few minutes.</p>
        </div>
        <div class="modal-foot"><button class="btn btn-ghost" data-back>Back</button><button class="btn btn-primary" data-create>${w.imp ? 'Import &amp; start' : 'Create &amp; start'}</button></div>`;
      const sync = () => {
        w.name = $('#wName', root).value;
        w.version = $('#wVer', root).value;
        w.gamemode = $('[name=wGm]', root).value;
        w.difficulty = $('[name=wDiff]', root).value;
        const mem = $('#wMem', root); if (mem) w.memory = +mem.value;
        const cx = $('[name=wCross]', root); if (cx) w.crossplay = cx.checked;
      };
      $$('[data-type]', root).forEach(b => b.addEventListener('click', () => {
        sync(); w.type = b.dataset.type;
        if (VERSIONS[w.type] && w.version !== 'LATEST' && !VERSIONS[w.type].includes(w.version)) w.version = 'LATEST';
        draw();
      }));
      fillVersions($('#wVer', root));
      $('#wVer', root).addEventListener('change', () => { sync(); draw(); });
      const mem = $('#wMem', root);
      if (mem) mem.addEventListener('input', () => { mem.nextElementSibling.textContent = fmtMem(+mem.value); });
      $('[data-back]', root).addEventListener('click', () => { sync(); w.step = w.imp ? 'import' : 1; draw(); });
      $('[data-create]', root).addEventListener('click', async e => {
        sync();
        if (w.imp && w.imp.version && w.version !== 'LATEST' && !versionAtLeast(w.version, w.imp.version)
          && !await confirmDialog(`Open this world in Minecraft ${w.version}?`, `It was last played in ${w.imp.version}. Opening a world in an older version can damage or reset parts of it.`, { ok: 'Use this version' })) return;
        e.target.disabled = true;
        e.target.innerHTML = '<span class="spinner"></span> Creating…';
        try {
          const s = await api('POST', 'servers', {
            name: w.name, edition: w.edition, type: w.type, version: w.version || 'LATEST', memory: w.memory,
            crossplay: java && crossplayAllowed(w.type, w.version) && w.crossplay,
            settings: { gamemode: w.gamemode, difficulty: w.difficulty },
            importId: w.imp ? w.imp.id : undefined,
          });
          m.close();
          toast(w.imp ? `${s.name} created. Importing the world now…` : `${s.name} created. Installing now…`);
          await refresh();
          location.hash = `#/s/${s.id}/console`;
        } catch (err) { toast(err.message, 'err'); e.target.disabled = false; e.target.textContent = 'Create & start'; }
      });
      setTimeout(() => $('#wName', root).focus(), 50);
    }
    $('[data-x]', root).addEventListener('click', m.close);
  }
  draw();
}

// ---------------------------------------------------------------- boot
$('#newServerBtn').addEventListener('click', openCreate);
$('#menuBtn').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
window.addEventListener('hashchange', onRoute);
refresh().then(onRoute);
setInterval(refresh, 3000);
