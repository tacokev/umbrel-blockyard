'use strict';
// Blockyard: a zero-dependency Minecraft server panel for umbrelOS.
// Each game server runs as its own Docker container (itzg/minecraft-server or
// itzg/minecraft-bedrock-server), managed through the Docker Engine API.

const http = require('http');
const https = require('https');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const os = require('os');
const dns = require('dns');

const PORT = +process.env.PORT || 3000;
const DATA = process.env.DATA_DIR || '/data';
const HOST_DATA = process.env.HOST_DATA_DIR || DATA; // same folder, as the Docker host sees it
const SOCK = process.env.DOCKER_SOCK || '/var/run/docker.sock';
const TZ = process.env.TZ || 'UTC';
const PUBLIC = path.join(__dirname, 'public');
const SERVERS_DIR = path.join(DATA, 'servers');
const IMPORTS_DIR = path.join(DATA, 'imports'); // uploaded world zips waiting to become servers
const BACKUPS_DIR = path.join(DATA, 'backups');
const ASSETS_DIR = path.join(DATA, 'assets');
const MAPS_DIR = path.join(DATA, 'maps');
const BACKGROUNDS_DIR = path.join(DATA, 'backgrounds');
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
function imageType(buf) { // by content, not by what the browser claims
  if (buf.length > 12) {
    if (buf.readUInt32BE(0) === 0x89504e47) return 'png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
    if (buf.toString('ascii', 0, 4) === 'GIF8') return 'gif';
    if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  }
  return null;
}
const backgroundFile = s => s.background ? path.join(BACKGROUNDS_DIR, `${s.id}.${s.background.ext}`) : null;
const NETWORK = 'blockyard'; // game servers and the panel share this network
const LIVEMAP_TYPES = ['PAPER', 'PURPUR', 'FABRIC', 'FORGE', 'NEOFORGE']; // BlueMap is available for these
const BLUEMAP_PORT = 8100;
const MODRINTH = 'https://api.modrinth.com/v2';
// Modrinth loader categories each server type can use (the image accepts a
// Paper plugin on Purpur, and a Spigot plugin on Paper).
const STORE_LOADERS = { PAPER: ['paper', 'spigot'], PURPUR: ['purpur', 'paper', 'spigot'], FABRIC: ['fabric'], FORGE: ['forge'], NEOFORGE: ['neoforge'] };
const CONFIG = path.join(DATA, 'config.json');
const PREFIX = 'blockyard-';
const JAVA_BASE_PORT = 25565, BEDROCK_BASE_PORT = 19132;
// Bedrock 1.26.50+ (NetherNet) handshakes on TCP SERVER_PORT, then moves each
// player to a UDP port from SERVER_UDP_PORTS. Ports are reused once the range
// is used up, so the range doesn't need one port per player.
const BEDROCK_UDP_BASE = 19200, BEDROCK_UDP_COUNT = 10;
const IMAGES = { java: 'itzg/minecraft-server', bedrock: 'itzg/minecraft-bedrock-server' };
const JAVA_TYPES = ['PAPER', 'VANILLA', 'FABRIC', 'PURPUR', 'FORGE', 'NEOFORGE'];
const CROSSPLAY_TYPES = ['PAPER', 'PURPUR', 'FABRIC'];
// Compare Minecraft versions such as 1.8.9, 1.21 and 26.3. LATEST is newest.
function verParts(v) { return String(v).split(/[.\-]/).map(x => parseInt(x, 10)).filter(n => !isNaN(n)); }
function versionAtLeast(v, min) {
  if (!v || /^(LATEST|SNAPSHOT)$/i.test(v)) return true;
  const a = verParts(v), b = verParts(min);
  for (let i = 0; i < Math.max(a.length, b.length); i++) { if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0); }
  return true;
}
// Geyser needs Java 17, so Minecraft 1.17 or newer. Older Paper and Purpur
// versions get ViaVersion so Geyser (which speaks the newest Java protocol)
// can still connect. Geyser for Fabric only follows the newest versions.
function crossplayAllowed(type, version) {
  if (!CROSSPLAY_TYPES.includes(type)) return false;
  if (type === 'FABRIC') return versionAtLeast(version, '26.1');
  return versionAtLeast(version, '1.17');
}
const BACKUP_EXCLUDE_DIRS = new Set(['libraries', 'versions', 'cache', '.cache', 'logs', 'crash-reports', 'debug', '.fabric', 'bundler']);

// ---------------------------------------------------------------- utilities
function httpErr(status, msg) { const e = new Error(msg); e.status = status; return e; }
function readAll(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', c => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}
const stripAnsi = s => s.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------- docker
function dockerRaw(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {};
    const req = http.request({ socketPath: SOCK, path: p, method, headers }, resolve);
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
async function docker(method, p, body) {
  const res = await dockerRaw(method, p, body);
  const text = (await readAll(res)).toString();
  if (res.statusCode >= 400) {
    let msg = text;
    try { msg = JSON.parse(text).message; } catch { /* plain text */ }
    throw httpErr(res.statusCode === 404 ? 404 : 502, msg || `Docker error ${res.statusCode}`);
  }
  try { return text ? JSON.parse(text) : null; } catch { return text; }
}
// Non-TTY attach/exec/log streams are multiplexed: 8-byte header per frame.
function demux(buf) {
  if (!buf.length || buf[0] > 2 || buf[1] || buf[2] || buf[3]) return buf.toString();
  const out = [];
  let i = 0;
  while (i + 8 <= buf.length) {
    const len = buf.readUInt32BE(i + 4);
    out.push(buf.subarray(i + 8, i + 8 + len));
    i += 8 + len;
  }
  return Buffer.concat(out).toString();
}
async function inspect(name) {
  try { return await docker('GET', `/containers/${name}/json`); } catch (e) { if (e.status === 404) return null; throw e; }
}
async function execIn(name, cmd) {
  const ex = await docker('POST', `/containers/${name}/exec`, { AttachStdout: true, AttachStderr: true, Cmd: cmd });
  const res = await dockerRaw('POST', `/exec/${ex.Id}/start`, { Detach: false, Tty: false });
  return stripAnsi(demux(await readAll(res))).trim();
}
async function pullImage(image, onProgress) {
  const [repo, tag = 'latest'] = image.split(':');
  const res = await dockerRaw('POST', `/images/create?fromImage=${encodeURIComponent(repo)}&tag=${encodeURIComponent(tag)}`);
  if (res.statusCode >= 400) throw httpErr(502, (await readAll(res)).toString() || 'Image pull failed');
  await new Promise((resolve, reject) => {
    let pending = '', error = null;
    const layers = {};
    res.on('data', chunk => {
      pending += chunk.toString();
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.error) error = ev.error;
          if (ev.id && ev.progressDetail && ev.progressDetail.total) layers[ev.id] = ev.progressDetail;
          const vals = Object.values(layers);
          const total = vals.reduce((a, l) => a + (l.total || 0), 0);
          const cur = vals.reduce((a, l) => a + (l.current || 0), 0);
          onProgress && onProgress(total ? `Downloading server image… ${Math.min(99, Math.round(cur / total * 100))}%` : `Downloading server image… ${ev.status || ''}`);
        } catch { /* partial line */ }
      }
    });
    res.on('end', () => error ? reject(httpErr(502, error)) : resolve());
    res.on('error', reject);
  });
}

// ---------------------------------------------------------------- config store
let store = { servers: [] };
let saveChain = Promise.resolve();
function loadStore() {
  try { store = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch { store = { servers: [] }; }
  if (!Array.isArray(store.servers)) store.servers = [];
}
function saveStore() {
  saveChain = saveChain.then(async () => {
    const tmp = CONFIG + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(store, null, 2));
    await fsp.rename(tmp, CONFIG);
  }).catch(e => console.error('save failed', e));
  return saveChain;
}
function getServer(id) {
  const s = store.servers.find(x => x.id === id);
  if (!s) throw httpErr(404, 'Server not found');
  return s;
}
const cname = s => PREFIX + s.id;
const serverDir = s => path.join(SERVERS_DIR, s.id);

function defaultSettings(edition) {
  return {
    motd: edition === 'java' ? 'A Blockyard Minecraft server' : 'Blockyard Bedrock server',
    gamemode: 'survival', difficulty: 'easy', maxPlayers: edition === 'java' ? 20 : 10,
    onlineMode: true, whitelist: false, viewDistance: 10, seed: '', levelType: 'normal',
    pvp: true, allowFlight: false, hardcore: false, spawnProtection: 16, allowCheats: false,
  };
}
function cleanSettings(input, prev) {
  const out = Object.assign({}, prev);
  const str = (v, max) => String(v == null ? '' : v).replace(/[\r\n]/g, ' ').slice(0, max);
  const int = (v, lo, hi, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  const pick = (v, list, d) => list.includes(v) ? v : d;
  if ('motd' in input) out.motd = str(input.motd, 120);
  if ('seed' in input) out.seed = str(input.seed, 64);
  if ('gamemode' in input) out.gamemode = pick(input.gamemode, ['survival', 'creative', 'adventure', 'spectator'], out.gamemode);
  if ('difficulty' in input) out.difficulty = pick(input.difficulty, ['peaceful', 'easy', 'normal', 'hard'], out.difficulty);
  if ('levelType' in input) out.levelType = pick(input.levelType, ['normal', 'flat', 'amplified', 'large_biomes'], out.levelType);
  if ('maxPlayers' in input) out.maxPlayers = int(input.maxPlayers, 1, 500, out.maxPlayers);
  if ('viewDistance' in input) out.viewDistance = int(input.viewDistance, 3, 32, out.viewDistance);
  if ('spawnProtection' in input) out.spawnProtection = int(input.spawnProtection, 0, 256, out.spawnProtection);
  for (const k of ['onlineMode', 'whitelist', 'pvp', 'allowFlight', 'hardcore', 'allowCheats']) if (k in input) out[k] = !!input[k];
  return out;
}

function usedPorts(exceptId) {
  const tcp = new Set(), udp = new Set();
  for (const s of store.servers) {
    if (s.id === exceptId) continue;
    if (s.edition === 'java') tcp.add(s.port); else { tcp.add(s.port); udp.add(s.port); }
    if (s.bedrockPort) { udp.add(s.bedrockPort); tcp.add(s.bedrockPort); }
    if (s.udpPorts) for (let p = s.udpPorts.start; p < s.udpPorts.start + s.udpPorts.count; p++) udp.add(p);
  }
  return { tcp, udp };
}
function allocUdpRange(exceptId) {
  const { udp } = usedPorts(exceptId);
  let start = BEDROCK_UDP_BASE;
  for (;;) {
    let free = true;
    for (let p = start; p < start + BEDROCK_UDP_COUNT; p++) if (udp.has(p)) { free = false; start = p + 1; break; }
    if (free) return { start, count: BEDROCK_UDP_COUNT };
  }
}
// Bedrock servers made before 1.0.5 have no UDP gameplay range yet.
function ensureUdpRanges() {
  let changed = false;
  for (const s of store.servers) if (s.edition === 'bedrock' && !s.udpPorts) { s.udpPorts = allocUdpRange(s.id); changed = true; }
  return changed;
}
function nextPort(set, base) { let p = base; while (set.has(p)) p++; return p; }
function validPort(p) { return Number.isInteger(p) && p >= 1024 && p <= 65535; }

// Version 1.0.0 defaulted to 25580+/19140+ to avoid Crafty Controller. Move
// servers still on those auto-picked ports to the standard Minecraft ports.
// Each moved server shows "restart to apply" until it is restarted.
function migrateLegacyPorts() {
  if (store.portsMigrated) return false;
  const legacy = (p, base) => p >= base && p < base + 50;
  const tcp = new Set(), udp = new Set();
  for (const s of store.servers) { // ports chosen by hand stay as they are
    if (s.edition === 'java' && !legacy(s.port, 25580)) tcp.add(s.port);
    if (s.edition === 'bedrock' && !legacy(s.port, 19140)) udp.add(s.port);
    if (s.bedrockPort && !legacy(s.bedrockPort, 19140)) udp.add(s.bedrockPort);
  }
  for (const s of store.servers) {
    if (s.edition === 'java' && legacy(s.port, 25580)) { s.port = nextPort(tcp, JAVA_BASE_PORT); tcp.add(s.port); }
    if (s.edition === 'bedrock' && legacy(s.port, 19140)) { s.port = nextPort(udp, BEDROCK_BASE_PORT); udp.add(s.port); }
    if (s.bedrockPort && legacy(s.bedrockPort, 19140)) { s.bedrockPort = nextPort(udp, BEDROCK_BASE_PORT); udp.add(s.bedrockPort); }
  }
  store.portsMigrated = true;
  return true;
}

// ---------------------------------------------------------------- container spec
function javaImageTag(version) {
  const m = /^1\.(\d+)(?:\.(\d+))?/.exec(version || '');
  if (!m) return 'latest';
  const minor = +m[1], patch = +(m[2] || 0);
  if (minor <= 16) return 'java8';
  if (minor < 20 || (minor === 20 && patch < 5)) return 'java17';
  return 'java21'; // 1.20.5 to 1.21.x; 26.x needs the newer Java in 'latest'
}
function imageFor(s) {
  return s.edition === 'java' ? `${IMAGES.java}:${javaImageTag(s.version)}` : `${IMAGES.bedrock}:latest`;
}
function buildSpec(s) {
  const st = s.settings;
  let env, ports = {}, bindings = {};
  if (s.edition === 'java') {
    env = {
      EULA: 'TRUE', TYPE: s.type, VERSION: s.version || 'LATEST', MEMORY: `${s.memory}M`, TZ,
      ENABLE_RCON: 'true', CREATE_CONSOLE_IN_PIPE: 'true', USE_AIKAR_FLAGS: 'true',
      // Aikar's flags turn off Java's shared performance counters; turn them
      // back on (JVM_OPTS comes after them) so the panel can read how much of
      // the heap is in use. /tmp is in memory (see Tmpfs), which is what the
      // flag was protecting against: stalls writing the file to a busy disk.
      JVM_OPTS: '-XX:-PerfDisableSharedMem',
      MOTD: st.motd, MODE: st.gamemode, DIFFICULTY: st.difficulty, MAX_PLAYERS: st.maxPlayers,
      PVP: st.pvp, ONLINE_MODE: st.onlineMode, VIEW_DISTANCE: st.viewDistance, ALLOW_FLIGHT: st.allowFlight,
      HARDCORE: st.hardcore, SPAWN_PROTECTION: st.spawnProtection, ENABLE_WHITELIST: st.whitelist,
      LEVEL_TYPE: `minecraft:${st.levelType}`, SEED: st.seed || undefined,
    };
    // Entries ending in ? are optional: if Modrinth has no build for this
    // Minecraft version the server still starts, and the console says so.
    const projects = [];
    if (s.livemap !== false && LIVEMAP_TYPES.includes(s.type)) projects.push('bluemap?');
    for (const m of s.mods || []) projects.push(m.kind === 'datapack' ? `datapack:${m.id}?` : `${m.id}?`);
    if (s.crossplay && crossplayAllowed(s.type, s.version)) {
      // Floodgate isn't published on Modrinth for Paper, so plugin servers get
      // Geyser and Floodgate from GeyserMC's own download server.
      if (s.type === 'FABRIC') projects.push('fabric-api', 'geyser?', 'floodgate?');
      else {
        env.PLUGINS = ['geyser', 'floodgate'].map(p => `https://download.geysermc.org/v2/projects/${p}/versions/latest/builds/latest/downloads/spigot`).join(',');
        if (!/^LATEST$/i.test(s.version || 'LATEST')) projects.push('viaversion?');
      }
      // Geyser uses NetherNet: Bedrock players handshake over TCP on the Bedrock
      // port, then play over UDP on the same port number. Geyser tells them which
      // address to use; inside Docker it can't see the Umbrel's addresses, so
      // patchGeyserConfig writes them (public and LAN) into Geyser's config.yml.
      // A GEYSER_* variable would override that list, so only the port is set here.
      env.GEYSER_BEDROCK_PORT = s.bedrockPort;
      for (const proto of ['tcp', 'udp']) {
        ports[`${s.bedrockPort}/${proto}`] = {};
        bindings[`${s.bedrockPort}/${proto}`] = [{ HostPort: String(s.bedrockPort) }];
      }
    }
    if (projects.length) {
      env.MODRINTH_PROJECTS = projects.join(',');
      env.MODRINTH_DOWNLOAD_DEPENDENCIES = 'required';
    }
    ports['25565/tcp'] = {};
    bindings['25565/tcp'] = [{ HostPort: String(s.port) }];
  } else {
    env = {
      EULA: 'TRUE', VERSION: s.version || 'LATEST', TZ,
      SERVER_NAME: st.motd, GAMEMODE: st.gamemode, DIFFICULTY: st.difficulty, MAX_PLAYERS: st.maxPlayers,
      ONLINE_MODE: st.onlineMode, VIEW_DISTANCE: st.viewDistance, ALLOW_CHEATS: st.allowCheats,
      ALLOW_LIST: st.whitelist, LEVEL_TYPE: st.levelType === 'flat' ? 'FLAT' : 'DEFAULT', LEVEL_SEED: st.seed || undefined,
      // The inventory add-on reports through script console output, which BDS
      // only prints to the server console when this is on.
      CONTENT_LOG_CONSOLE_OUTPUT_ENABLED: 'true',
    };
    // NetherNet: TCP handshake on SERVER_PORT, gameplay on a UDP range. The
    // server tells clients which address to use, so it must be given the
    // Umbrel's LAN address (inside Docker it only knows its container address).
    // Ports are published 1:1 so the advertised ports are the real ones.
    const r = s.udpPorts;
    const range = `${r.start}-${r.start + r.count - 1}`;
    env.SERVER_PORT = s.port;
    env.SERVER_UDP_PORTS = hostAddrs.lan ? `${hostAddrs.lan}:${range}:${range}` : range;
    ports[`${s.port}/tcp`] = {};
    bindings[`${s.port}/tcp`] = [{ HostPort: String(s.port) }];
    for (let p = r.start; p < r.start + r.count; p++) {
      ports[`${p}/udp`] = {};
      bindings[`${p}/udp`] = [{ HostPort: String(p) }];
    }
  }
  return {
    Image: imageFor(s),
    Env: Object.entries(env).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}=${v}`),
    Tty: true, OpenStdin: true,
    ExposedPorts: ports,
    Labels: { 'blockyard.server': s.id },
    HostConfig: {
      Binds: [`${HOST_DATA}/servers/${s.id}:/data`],
      PortBindings: bindings,
      RestartPolicy: { Name: s.autostart === false ? 'no' : 'unless-stopped' },
      ...(s.edition === 'java' ? { Tmpfs: { '/tmp': 'rw,exec,nosuid,nodev' } } : {}),
      NetworkMode: NETWORK,
      LogConfig: { Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '3' } },
    },
  };
}

// ---------------------------------------------------------------- lifecycle
const busy = new Map();   // id -> { state, message }
const errors = new Map(); // id -> last error message

async function ensureImage(s) {
  const image = imageFor(s);
  try { await docker('GET', `/images/${image}/json`); return; } catch (e) { if (e.status !== 404) throw e; }
  await pullImage(image, msg => busy.set(s.id, { state: 'installing', message: msg }));
}
const specHash = spec => crypto.createHash('sha1').update(JSON.stringify(spec)).digest('hex');
async function ensureContainer(s) {
  const spec = buildSpec(s);
  const hash = specHash(spec);
  spec.Labels['blockyard.hash'] = hash;
  let info = await inspect(cname(s));
  // Reuse a container only while it is healthy and running. A stopped one, or
  // one stuck restarting, is rebuilt: a start that failed (for example on a
  // port clash) can leave a container without a working network, and reusing
  // it would fail forever. The world lives outside the container.
  const healthy = info && info.State.Running && !info.State.Restarting;
  if (healthy && info.Config.Labels && info.Config.Labels['blockyard.hash'] === hash) return info;
  if (info) {
    if (info.State.Running) await docker('POST', `/containers/${cname(s)}/stop?t=60`).catch(() => {});
    await docker('DELETE', `/containers/${cname(s)}?force=true`);
  }
  await fsp.mkdir(serverDir(s), { recursive: true });
  await docker('POST', `/containers/create?name=${cname(s)}`, spec);
  return inspect(cname(s));
}
// Geyser's config is generated on its first start with port 19132. Point it at
// this server's crossplay port, now if the config exists, or once it appears.
const GEYSER_CONFIGS = ['plugins/Geyser-Spigot/config.yml', 'config/Geyser-Fabric/config.yml'];
// The addresses Geyser tells Bedrock players to use: the home's public address
// for players outside, and the Umbrel's LAN address for players at home.
function geyserAdvertise(s) {
  return [hostAddrs.public, hostAddrs.lan].filter(Boolean).map(a => `${a}:${s.bedrockPort}`);
}
async function patchGeyserConfig(s) {
  let found = false, changed = false;
  const adv = geyserAdvertise(s);
  for (const rel of GEYSER_CONFIGS) {
    const file = path.join(serverDir(s), rel);
    let text;
    try { text = await fsp.readFile(file, 'utf8'); } catch { continue; }
    found = true;
    let next = text.replace(/(^bedrock:[ \t]*\r?\n(?:(?:[ \t]+.*|[ \t]*)\r?\n)*?[ \t]+port:[ \t]*)\d+/m, `$1${s.bedrockPort}`);
    // advertise-addresses sits under bedrock.signaling (or signaling.builtin in
    // older builds); replace its value and any list items below it.
    if (adv.length) {
      next = next.replace(/^([ \t]+)advertise-addresses:[^\r\n]*\r?\n(?:\1[ \t]*-[^\r\n]*\r?\n)*/m,
        (m, ind) => `${ind}advertise-addresses: [${adv.map(a => `"${a}"`).join(', ')}]\n`);
    }
    if (next !== text) { await fsp.writeFile(file, next); changed = true; }
  }
  return { found, changed };
}
const geyserWatchers = new Set();
function watchGeyserConfig(s) {
  if (geyserWatchers.has(s.id)) return;
  geyserWatchers.add(s.id);
  (async () => {
    try {
      for (let i = 0; i < 120; i++) { // up to 10 minutes for the first start
        await sleep(5000);
        const info = await inspect(cname(s));
        if (!info || !info.State.Running) return;
        const { found, changed } = await patchGeyserConfig(s);
        if (!found) continue;
        if (changed) {
          // The server needs to finish starting before RCON answers.
          for (let j = 0; j < 60; j++) {
            const out = await rconOrCli(s, 'geyser', 'reload').catch(() => '');
            if (out && !/connection refused|failed to connect/i.test(out)) break;
            await sleep(5000);
          }
          console.log(`[${s.id}] Geyser set to port ${s.bedrockPort} (TCP + UDP), advertised as ${geyserAdvertise(s).join(', ') || 'default'}`);
        }
        return;
      }
    } finally { geyserWatchers.delete(s.id); }
  })();
}
async function startServer(s) {
  await ensureImage(s);
  await networkReady;
  if (s.edition === 'bedrock' || s.crossplay) await hostAddrsReady; // advertised address for Bedrock players
  if (s.edition === 'bedrock') {
    await ensureBedrockPack(s).catch(e => console.error(`[${s.id}] could not install inventory add-on:`, e.message));
  }
  const crossplay = s.edition === 'java' && s.crossplay && s.bedrockPort;
  if (crossplay) await patchGeyserConfig(s).catch(() => {});
  if (mapKind(s) === 'bluemap') await ensureBlueMapConfig(s).catch(e => console.error(`[${s.id}] could not prepare BlueMap:`, e.message));
  if (s.edition === 'java') await ensureServerIcon(s).catch(e => console.error(`[${s.id}] could not set the server icon:`, e.message));
  const info = await ensureContainer(s);
  if (!info.State.Running) {
    try { await docker('POST', `/containers/${cname(s)}/start`); } catch (e) {
      // Don't leave a half-set-up container behind; the next start makes a new one.
      await docker('DELETE', `/containers/${cname(s)}?force=true`).catch(() => {});
      if (/port is already allocated|address already in use/i.test(e.message)) {
        const port = (/:(\d+) failed/.exec(e.message) || [])[1];
        throw httpErr(409, `${port ? `Port ${port}` : 'A port'} is already in use, probably by another server. Give this server different ports in Settings, or stop the other server first.`);
      }
      throw e;
    }
  }
  if (crossplay) watchGeyserConfig(s);
}
async function stopServer(s) {
  const info = await inspect(cname(s));
  if (info && info.State.Running) await docker('POST', `/containers/${cname(s)}/stop?t=60`);
}
function runBusy(s, state, message, fn) {
  if (busy.has(s.id)) throw httpErr(409, `Server is busy (${busy.get(s.id).state})`);
  busy.set(s.id, { state, message });
  errors.delete(s.id);
  (async () => {
    try { await fn(); } catch (e) { console.error(`[${s.id}] ${state} failed:`, e.message); errors.set(s.id, e.message); } finally { busy.delete(s.id); }
  })();
}

async function statusOf(s) {
  const b = busy.get(s.id);
  const info = await inspect(cname(s)).catch(() => null);
  let status = 'offline', startedAt = null;
  if (info) {
    const st = info.State;
    if (st.Running) {
      startedAt = st.StartedAt;
      const health = st.Health && st.Health.Status;
      status = st.Restarting ? 'starting' : health === 'starting' ? 'starting' : 'online';
    } else if (st.Restarting) status = 'starting';
    else if (st.ExitCode && st.ExitCode !== 0 && st.ExitCode !== 143 && st.ExitCode !== 137) status = 'crashed';
  }
  // Settings are applied by recreating the container, so a running container
  // whose spec no longer matches the saved settings needs a restart.
  const needsRestart = !!(info && info.State.Running && (info.Config.Labels || {})['blockyard.hash'] !== specHash(buildSpec(s)));
  return { status: b ? b.state : status, running: !!(info && info.State.Running), statusDetail: b ? b.message : null, error: errors.get(s.id) || null, startedAt, exists: !!info, needsRestart };
}

// ---------------------------------------------------------------- stats & players
const statsCache = new Map();
async function containerStats(s) {
  const hit = statsCache.get(s.id);
  if (hit && Date.now() - hit.t < 2500) return hit.v;
  const st = await docker('GET', `/containers/${cname(s)}/stats?stream=false`);
  const cpuDelta = st.cpu_stats.cpu_usage.total_usage - (st.precpu_stats.cpu_usage ? st.precpu_stats.cpu_usage.total_usage : 0);
  const sysDelta = (st.cpu_stats.system_cpu_usage || 0) - (st.precpu_stats.system_cpu_usage || 0);
  const ms = st.memory_stats || {};
  const cache = ms.stats ? (ms.stats.inactive_file || ms.stats.total_inactive_file || ms.stats.cache || 0) : 0;
  const v = { cpu: sysDelta > 0 ? Math.max(0, cpuDelta / sysDelta * 100) : 0, mem: Math.max(0, (ms.usage || 0) - cache) };
  if (s.edition === 'java') v.heap = await javaHeapUsed(s).catch(() => null);
  statsCache.set(s.id, { t: Date.now(), v });
  return v;
}
// How much of the Java heap is in use, from the JVM's hsperfdata file
// (/tmp/hsperfdata_<user>/<pid>), the same counters jstat reads. Only live
// processes count; short-lived helper JVMs leave stale files behind.
async function javaHeapUsed(s) {
  const out = await execIn(cname(s), ['sh', '-c', 'for f in /tmp/hsperfdata_*/*; do [ -d "/proc/${f##*/}" ] && base64 -w0 "$f" && echo; done 2>/dev/null']);
  let best = null;
  for (const line of stripAnsi(out).split('\n')) {
    const t = line.trim();
    if (t.length < 100) continue;
    const used = perfHeapUsed(Buffer.from(t, 'base64'));
    if (used != null && (best == null || used > best)) best = used; // the game server is the big one
  }
  return best;
}
function perfHeapUsed(b) {
  if (b.length < 32 || b.readUInt32BE(0) !== 0xcafec0c0 || !b[7]) return null; // magic, accessible
  const le = b[4] === 1;
  const u32 = o => le ? b.readUInt32LE(o) : b.readUInt32BE(o);
  const i64 = o => Number(le ? b.readBigInt64LE(o) : b.readBigInt64BE(o));
  let off = u32(24), total = 0, found = false;
  for (let n = u32(28); n > 0 && off + 20 <= b.length; n--) {
    const len = u32(off), nameOff = u32(off + 4), type = b[off + 12], dataOff = u32(off + 16);
    if (!len) break;
    const end = b.indexOf(0, off + nameOff);
    const name = b.toString('latin1', off + nameOff, end);
    if (type === 0x4a && /^sun\.gc\.generation\.\d+\.space\.\d+\.used$/.test(name) && off + dataOff + 8 <= b.length) {
      total += i64(off + dataOff);
      found = true;
    }
    off += len;
  }
  return found ? total : null;
}
// Java: ask the server with RCON "list", which doesn't depend on how a given
// version or fork words its join messages. Cached briefly because the panel
// polls every few seconds.
const listCache = new Map();
// ---------------------------------------------------------------- RCON
// One long-lived RCON connection per Java server, over the private network.
// Running rcon-cli for every command opened a new connection each time,
// which Paper logs as "Thread RCON Client ... started / shutting down".
const net = require('net');
const rconConns = new Map();
async function rconPassword(s) {
  const t = await fsp.readFile(path.join(serverDir(s), '.rcon-cli.env'), 'utf8');
  const m = /password=(\S+)/.exec(t);
  if (!m) throw new Error('RCON password not found');
  return m[1];
}
function rconConnect(s, password) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: cname(s), port: 25575 });
    const c = { sock, buf: Buffer.alloc(0), next: 1, waiting: new Map(), queue: Promise.resolve(), dead: false };
    const fail = e => {
      c.dead = true;
      for (const w of c.waiting.values()) w.reject(e);
      c.waiting.clear();
      if (rconConns.get(s.id) === c) rconConns.delete(s.id);
    };
    const send = (id, type, body) => {
      const b = Buffer.from(body, 'utf8');
      const pkt = Buffer.alloc(14 + b.length);
      pkt.writeInt32LE(10 + b.length, 0); pkt.writeInt32LE(id, 4); pkt.writeInt32LE(type, 8); b.copy(pkt, 12);
      sock.write(pkt);
    };
    c.request = (type, body) => new Promise((res, rej) => {
      const id = c.next++;
      const timer = setTimeout(() => sock.destroy(new Error('RCON timed out')), 15000);
      c.waiting.set(id, {
        resolve: v => { clearTimeout(timer); c.waiting.delete(id); res(v); },
        reject: e => { clearTimeout(timer); rej(e); },
      });
      send(id, type, body);
    });
    sock.setTimeout(15000, () => sock.destroy(new Error('RCON timed out')));
    sock.on('data', d => {
      c.buf = Buffer.concat([c.buf, d]);
      while (c.buf.length >= 4 && c.buf.length >= 4 + c.buf.readInt32LE(0)) {
        const len = c.buf.readInt32LE(0), id = c.buf.readInt32LE(4);
        const body = c.buf.toString('utf8', 12, 4 + len - 2);
        c.buf = c.buf.subarray(4 + len);
        if (id === -1) return sock.destroy(new Error('RCON password rejected'));
        const w = c.waiting.get(id);
        if (w) w.resolve(body);
      }
    });
    sock.on('error', fail);
    sock.on('close', () => fail(new Error('RCON connection closed')));
    sock.on('connect', () => {
      sock.setTimeout(0);
      const id = c.next++;
      c.waiting.set(id, { resolve: () => { c.waiting.delete(id); resolve(c); }, reject });
      send(id, 3, password);
    });
    sock.once('error', reject);
  });
}
async function rcon(s, command) {
  let c = rconConns.get(s.id);
  if (!c || c.dead) {
    c = rconConnect(s, await rconPassword(s));
    rconConns.set(s.id, c);
    try { c = await c; rconConns.set(s.id, c); } catch (e) { rconConns.delete(s.id); throw e; }
  } else if (c.then) c = await c;
  // One command at a time on a connection.
  const run = c.queue.then(() => c.request(2, command));
  c.queue = run.catch(() => {});
  return run;
}
// Prefer the shared connection; fall back to rcon-cli inside the container.
async function rconOrCli(s, ...args) {
  try { return await rcon(s, args.join(' ')); } catch { return execIn(cname(s), ['rcon-cli', ...args]); }
}

async function javaListPlayers(s) {
  const hit = listCache.get(s.id);
  if (hit && Date.now() - hit.t < 2500) return hit.v;
  const out = stripAnsi(await rcon(s, 'list')).replace(/§./g, '');
  // "There are 2 of a max of 20 players online: Steve, Alex"
  const m = /players online:?(.*)$/is.exec(out);
  if (!m) return null;
  const v = m[1].split(',').map(x => x.trim()).filter(x => /^[\w.\-]{1,32}$/.test(x));
  listCache.set(s.id, { t: Date.now(), v });
  return v;
}
async function onlinePlayers(s, info) {
  if (!info || !info.State.Running) return [];
  if (s.edition === 'java') {
    const listed = await javaListPlayers(s).catch(() => null);
    if (listed) return listed;
  } else {
    const t = trackers.get(s.id);
    if (t && Date.now() - t.playersAt < 30000) return t.players.map(p => p.n);
  }
  const since = Math.floor(new Date(info.State.StartedAt).getTime() / 1000);
  const res = await dockerRaw('GET', `/containers/${cname(s)}/logs?stdout=1&stderr=1&since=${since}&tail=5000`);
  const text = stripAnsi((await readAll(res)).toString());
  const online = new Set();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    let m;
    if ((m = /:\s+(\.?[\w]{1,32}) joined the game/.exec(line)) || (m = /Player connected: ([^,]+),/.exec(line))) online.add(m[1]);
    else if ((m = /:\s+(\.?[\w]{1,32}) left the game/.exec(line)) || (m = /Player disconnected: ([^,]+),/.exec(line))) online.delete(m[1]);
  }
  return [...online];
}
const diskCache = new Map();
async function dirSize(dir) {
  let total = 0;
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirSize(p);
    else if (e.isFile()) { try { total += (await fsp.stat(p)).size; } catch { /* vanished */ } }
  }
  return total;
}
async function cachedDirSize(key, dir) {
  const hit = diskCache.get(key);
  if (hit && Date.now() - hit.t < 60000) return hit.v;
  const v = await dirSize(dir);
  diskCache.set(key, { t: Date.now(), v });
  return v;
}

let lastCpu = null;
async function hostCpu() {
  const line = (await fsp.readFile('/proc/stat', 'utf8')).split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
  const idle = line[3] + (line[4] || 0), total = line.reduce((a, b) => a + b, 0);
  let pct = 0;
  if (lastCpu && total > lastCpu.total) pct = (1 - (idle - lastCpu.idle) / (total - lastCpu.total)) * 100;
  lastCpu = { idle, total };
  return Math.max(0, Math.min(100, pct));
}
async function hostMem() {
  const txt = await fsp.readFile('/proc/meminfo', 'utf8');
  const get = k => { const m = new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(txt); return m ? +m[1] * 1024 : 0; };
  return { total: get('MemTotal'), available: get('MemAvailable') };
}

// The panel runs on a bridge network, so ask a throwaway host-network container
// for the Umbrel's real LAN and Tailscale addresses (to show players).
const hostAddrs = { lan: null, tailscale: null, public: null };
// The home's public IPv4 address, as Cloudflare sees it. Checked at start and
// every 30 minutes, since home connections get a new one now and then.
function detectPublicIp() {
  return new Promise(resolve => {
    const req = https.get('https://1.1.1.1/cdn-cgi/trace', { timeout: 5000 }, res => {
      readAll(res).then(b => {
        const ip = (/^ip=(\d{1,3}(?:\.\d{1,3}){3})$/m.exec(b.toString()) || [])[1] || null;
        if (ip) hostAddrs.public = ip;
        resolve(ip);
      }, () => resolve(null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}
let hostAddrsReady = Promise.resolve();
async function detectHostAddrs() {
  const name = PREFIX + 'netprobe';
  try {
    const self = await docker('GET', `/containers/${os.hostname()}/json`);
    await docker('DELETE', `/containers/${name}?force=true`).catch(() => {});
    await docker('POST', `/containers/create?name=${name}`, {
      Image: self.Config.Image,
      Cmd: ['node', '-e', 'process.stdout.write(JSON.stringify(require("os").networkInterfaces()))'],
      HostConfig: { NetworkMode: 'host' },
    });
    await docker('POST', `/containers/${name}/start`);
    await docker('POST', `/containers/${name}/wait`);
    const out = demux(await readAll(await dockerRaw('GET', `/containers/${name}/logs?stdout=1`)));
    for (const [ifname, list] of Object.entries(JSON.parse(out))) {
      for (const a of list) {
        if ((a.family !== 'IPv4' && a.family !== 4) || a.internal) continue;
        if (/^(tailscale|ts)/.test(ifname)) hostAddrs.tailscale = hostAddrs.tailscale || a.address;
        else if (/^(eth|en|wlan|wl)/.test(ifname)) hostAddrs.lan = hostAddrs.lan || a.address;
      }
    }
  } catch (e) {
    console.error('Could not detect host addresses:', e.message);
  } finally {
    await docker('DELETE', `/containers/${name}?force=true`).catch(() => {});
  }
}

// ---------------------------------------------------------------- tar backups
function tarHeader(name, size, type, mtime) {
  const h = Buffer.alloc(512);
  const oct = (n, len) => n.toString(8).padStart(len, '0') + '\0';
  h.write(name, 0, 100, 'utf8');
  h.write(oct(type === '5' ? 0o755 : 0o644, 7), 100);
  h.write(oct(0, 7), 108);
  h.write(oct(0, 7), 116);
  h.write(oct(size, 11), 124);
  h.write(oct(Math.floor(mtime), 11), 136);
  h.fill(' ', 148, 156);
  h.write(type, 156);
  h.write('ustar\0', 257);
  h.write('00', 263);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  h.write(oct(sum, 6) + ' ', 148);
  return h;
}
async function tarDir(srcDir, outFile, include) {
  const gz = zlib.createGzip({ level: 6 });
  const out = fs.createWriteStream(outFile);
  const done = new Promise((resolve, reject) => { out.on('finish', resolve); out.on('error', reject); gz.on('error', reject); });
  gz.pipe(out);
  const write = buf => new Promise(r => (gz.write(buf) ? r() : gz.once('drain', r)));
  const entry = async (name, size, type, mtime) => {
    if (Buffer.byteLength(name) > 99) {
      const nb = Buffer.from(name + '\0');
      await write(tarHeader('././@LongLink', nb.length, 'L', 0));
      await write(Buffer.concat([nb, Buffer.alloc((512 - nb.length % 512) % 512)]));
    }
    await write(tarHeader(name, size, type, mtime));
  };
  async function walk(rel) {
    const entries = await fsp.readdir(path.join(srcDir, rel), { withFileTypes: true });
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (!rel && !include(e)) continue;
      const abs = path.join(srcDir, r);
      if (e.isDirectory()) {
        await entry(r + '/', 0, '5', Date.now() / 1000);
        await walk(r);
      } else if (e.isFile()) {
        let data;
        try { data = await fsp.readFile(abs); } catch { continue; }
        const st = await fsp.stat(abs).catch(() => ({ mtimeMs: Date.now() }));
        await entry(r, data.length, '0', st.mtimeMs / 1000);
        await write(data);
        const pad = (512 - data.length % 512) % 512;
        if (pad) await write(Buffer.alloc(pad));
      }
    }
  }
  await walk('');
  await write(Buffer.alloc(1024));
  gz.end();
  await done;
}
async function untar(file, dest) {
  const str = (b, o, l) => b.toString('utf8', o, o + l).replace(/\0.*$/s, '');
  let buf = Buffer.alloc(0), cur = null, longName = null;
  const input = fs.createReadStream(file).pipe(zlib.createGunzip());
  for await (const chunk of input) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (cur) {
        if (cur.remaining > 0) {
          if (!buf.length) break;
          const n = Math.min(cur.remaining, buf.length);
          cur.parts.push(buf.subarray(0, n));
          cur.remaining -= n;
          buf = buf.subarray(n);
          if (cur.remaining > 0) break;
        }
        if (buf.length < cur.pad) break;
        buf = buf.subarray(cur.pad);
        const c = cur;
        cur = null;
        await c.done(Buffer.concat(c.parts));
        continue;
      }
      if (buf.length < 512) break;
      const h = buf.subarray(0, 512);
      buf = buf.subarray(512);
      if (h.every(b => b === 0)) continue;
      let name = str(h, 0, 100);
      const prefix = str(h, 345, 155);
      if (prefix) name = `${prefix}/${name}`;
      if (longName) { name = longName; longName = null; }
      const size = parseInt(str(h, 124, 12).trim() || '0', 8) || 0;
      const type = String.fromCharCode(h[156]);
      const base = { remaining: size, pad: (512 - size % 512) % 512, parts: [] };
      const target = path.resolve(dest, name);
      const safe = target === dest || target.startsWith(dest + path.sep);
      if (type === 'L') cur = Object.assign(base, { done: async b => { longName = b.toString().replace(/\0.*$/s, ''); } });
      else if (type === '5') { if (safe) await fsp.mkdir(target, { recursive: true }); cur = Object.assign(base, { done: async () => {} }); }
      else if ((type === '0' || type === '\0') && safe) cur = Object.assign(base, { done: async b => { await fsp.mkdir(path.dirname(target), { recursive: true }); await fsp.writeFile(target, b); } });
      else cur = Object.assign(base, { done: async () => {} });
    }
  }
}
const backupInclude = e => !(e.isDirectory() && (BACKUP_EXCLUDE_DIRS.has(e.name) || e.name.startsWith('bedrock_server')))
  && !(e.isFile() && (e.name.endsWith('.jar') || e.name.startsWith('bedrock_server') || e.name.endsWith('.zip')));
const backupDir = s => path.join(BACKUPS_DIR, s.id);

async function makeBackup(s, label) {
  await fsp.mkdir(backupDir(s), { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const name = `${stamp}${label ? '_' + label : ''}.tar.gz`;
  const info = await inspect(cname(s));
  const running = info && info.State.Running;
  if (running) {
    if (s.edition === 'java') { await rconOrCli(s, 'save-off').catch(() => {}); await rconOrCli(s, 'save-all', 'flush').catch(() => {}); await sleep(2000); }
    else { await execIn(cname(s), ['send-command', 'save', 'hold']).catch(() => {}); await sleep(4000); }
  }
  try {
    await tarDir(serverDir(s), path.join(backupDir(s), name + '.part'), backupInclude);
    await fsp.rename(path.join(backupDir(s), name + '.part'), path.join(backupDir(s), name));
  } finally {
    if (running) {
      if (s.edition === 'java') await rconOrCli(s, 'save-on').catch(() => {});
      else await execIn(cname(s), ['send-command', 'save', 'resume']).catch(() => {});
    }
  }
  return name;
}
function backupPath(s, name) {
  if (!/^[\w.-]+\.tar\.gz$/.test(name)) throw httpErr(400, 'Bad backup name');
  return path.join(backupDir(s), name);
}

// ---------------------------------------------------------------- inventories
function readProps(s) {
  return fsp.readFile(path.join(serverDir(s), 'server.properties'), 'utf8').then(text => {
    const props = {};
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*([^#!][^=]*?)\s*=\s*(.*)$/.exec(line);
      if (m) props[m[1]] = m[2];
    }
    return props;
  }, () => ({}));
}

// Java Edition NBT (big-endian, as stored in playerdata/<uuid>.dat).
function parseNbt(buf) {
  let o = 0;
  const rd = {
    1: () => buf.readInt8(o++),
    2: () => { const v = buf.readInt16BE(o); o += 2; return v; },
    3: () => { const v = buf.readInt32BE(o); o += 4; return v; },
    4: () => { const v = buf.readBigInt64BE(o); o += 8; return Number(v); },
    5: () => { const v = buf.readFloatBE(o); o += 4; return v; },
    6: () => { const v = buf.readDoubleBE(o); o += 8; return v; },
    7: () => { const n = rd[3](); const v = Array.from(buf.subarray(o, o + n), b => (b << 24) >> 24); o += n; return v; },
    8: () => { const n = buf.readUInt16BE(o); o += 2; const v = buf.toString('utf8', o, o + n); o += n; return v; },
    9: () => { const t = buf[o++]; const n = rd[3](); const a = []; for (let i = 0; i < n; i++) a.push(rd[t]()); return a; },
    10: () => { const obj = {}; for (;;) { const t = buf[o++]; if (t === 0) return obj; const k = rd[8](); obj[k] = rd[t](); } },
    11: () => { const n = rd[3](); const a = []; for (let i = 0; i < n; i++) a.push(rd[3]()); return a; },
    12: () => { const n = rd[3](); const a = []; for (let i = 0; i < n; i++) a.push(rd[4]()); return a; },
  };
  const type = buf[o++];
  rd[8](); // root name
  return rd[type]();
}
function textOf(v) { // custom names: plain text, JSON text components, or NBT compounds
  if (v == null) return null;
  if (typeof v === 'string') { try { return textOf(JSON.parse(v)); } catch { return v; } }
  if (Array.isArray(v)) return v.map(textOf).join('');
  if (typeof v === 'object') return (v.text || v.translate || '') + (Array.isArray(v.extra) ? v.extra.map(textOf).join('') : '');
  return String(v);
}
function enchList(e) {
  if (!e || typeof e !== 'object') return [];
  if (Array.isArray(e)) return e.map(x => ({ id: String(x.id), level: x.lvl })); // before 1.20.5
  const levels = e.levels && typeof e.levels === 'object' ? e.levels : e;
  return Object.entries(levels).filter(([, lvl]) => typeof lvl === 'number').map(([id, level]) => ({ id, level }));
}
function javaItem(it, slot) {
  if (!it || !it.id) return null;
  const c = it.components || {}, tag = it.tag || {};
  const out = { slot, id: it.id, count: it.count != null ? it.count : (it.Count != null ? it.Count : 1) };
  const name = textOf(c['minecraft:custom_name'] != null ? c['minecraft:custom_name'] : tag.display && tag.display.Name);
  if (name) out.name = name;
  const ench = enchList(c['minecraft:enchantments'] || tag.Enchantments).concat(enchList(c['minecraft:stored_enchantments'] || tag.StoredEnchantments));
  if (ench.length) out.enchantments = ench;
  const damage = c['minecraft:damage'] != null ? c['minecraft:damage'] : tag.Damage;
  if (damage) out.damage = damage;
  // Dyed leather armor: a number, or { rgb } in some versions; older saves keep it in display.color.
  let dye = c['minecraft:dyed_color'] != null ? c['minecraft:dyed_color'] : tag.display && tag.display.color;
  if (dye && typeof dye === 'object') dye = dye.rgb;
  if (typeof dye === 'number') out.color = dye & 0xFFFFFF;
  return out;
}
const DIMENSIONS = { 0: 'minecraft:overworld', '-1': 'minecraft:the_nether', 1: 'minecraft:the_end' };
const GAMEMODES = ['survival', 'creative', 'adventure', 'spectator'];

async function javaInventory(s, name) {
  let cache = [];
  try { cache = JSON.parse(await fsp.readFile(path.join(serverDir(s), 'usercache.json'), 'utf8')); } catch { /* none yet */ }
  const entry = Array.isArray(cache) && cache.find(e => e && e.name && e.name.toLowerCase() === name.toLowerCase());
  if (!entry || !/^[0-9a-f-]{32,36}$/i.test(entry.uuid)) throw httpErr(404, `${name} hasn't joined this server yet.`);
  const level = (await readProps(s))['level-name'] || 'world';
  // Minecraft 26.x keeps player data in players/data/; older versions in playerdata/.
  const candidates = [`${level}/players/data/${entry.uuid}.dat`, `${level}/playerdata/${entry.uuid}.dat`].map(rel => safePath(s, rel));
  const file = candidates.find(f => fs.existsSync(f)) || candidates[0];
  let live = false;
  const info = await inspect(cname(s));
  if (info && info.State.Running) {
    const online = await onlinePlayers(s, info).catch(() => []);
    if (online.some(n => n.toLowerCase() === name.toLowerCase())) {
      // Ask the server to write player data so the file is current.
      const before = await fsp.stat(file).then(st => st.mtimeMs, () => 0);
      await rconOrCli(s, 'save-all').catch(() => {});
      for (let i = 0; i < 15; i++) {
        await sleep(200);
        if (await fsp.stat(file).then(st => st.mtimeMs, () => 0) !== before) break;
      }
      live = true;
    }
  }
  let raw;
  try { raw = await fsp.readFile(file); } catch { throw httpErr(404, `No saved data for ${name} yet.`); }
  const data = parseNbt(raw[0] === 0x1f ? zlib.gunzipSync(raw) : raw);
  const savedAt = (await fsp.stat(file)).mtimeMs;
  const inventory = [], armor = {};
  const legacyArmor = { 103: 'head', 102: 'chest', 101: 'legs', 100: 'feet', '-106': 'offhand' };
  for (const it of data.Inventory || []) {
    const slot = it.Slot;
    if (legacyArmor[slot]) { const x = javaItem(it, legacyArmor[slot]); if (x) armor[legacyArmor[slot]] = x; }
    else if (slot >= 0 && slot < 36) { const x = javaItem(it, slot); if (x) inventory.push(x); }
  }
  for (const key of ['head', 'chest', 'legs', 'feet', 'offhand']) { // 1.21.5+
    const x = javaItem(data.equipment && data.equipment[key], key);
    if (x) armor[key] = x;
  }
  const ender = (data.EnderItems || []).map(it => javaItem(it, it.Slot)).filter(Boolean);
  const dim = data.Dimension;
  return {
    edition: 'java', name: entry.name, live, savedAt, inventory, armor, ender,
    stats: {
      health: data.Health, maxHealth: 20, food: data.foodLevel, xpLevel: data.XpLevel,
      dimension: typeof dim === 'string' ? dim : DIMENSIONS[dim],
      pos: Array.isArray(data.Pos) ? data.Pos.map(Math.floor) : null,
      gamemode: GAMEMODES[data.playerGameType],
    },
  };
}

// Bedrock has no command that prints an inventory, so the Blockyard add-on
// (bedrock-pack/) answers a /scriptevent with a JSON line in the console.
const PACK_SRC = path.join(__dirname, 'bedrock-pack');
const PACK_ID = '1d508c0e-83b8-4a0d-93bd-53875964000f';
const PACK_VERSION = [1, 0, 2];
async function ensureBedrockPack(s) {
  await fsp.cp(PACK_SRC, path.join(serverDir(s), 'behavior_packs', 'blockyard_inventory'), { recursive: true, force: true });
  const level = (await readProps(s))['level-name'] || 'Bedrock level';
  const worldDir = safePath(s, `worlds/${level}`);
  await fsp.mkdir(worldDir, { recursive: true });
  const file = path.join(worldDir, 'world_behavior_packs.json');
  let packs = [];
  try { packs = JSON.parse(await fsp.readFile(file, 'utf8')); } catch { /* new list */ }
  if (!Array.isArray(packs)) packs = [];
  const entry = packs.find(p => p && p.pack_id === PACK_ID);
  if (!entry) packs.push({ pack_id: PACK_ID, version: PACK_VERSION });
  else if (JSON.stringify(entry.version) !== JSON.stringify(PACK_VERSION)) entry.version = PACK_VERSION;
  else return;
  await fsp.writeFile(file, JSON.stringify(packs, null, 2));
}
async function bedrockInventory(s, name) {
  const info = await inspect(cname(s));
  if (!info || !info.State.Running) throw httpErr(409, 'Start the server to see Bedrock inventories.');
  // The add-on writes a fresh line at least every 4 minutes, so 5 minutes of logs is enough.
  const t = trackers.get(s.id);
  const known = t && t.inv.get(name.toLowerCase());
  if (known) return { edition: 'bedrock', live: true, savedAt: known.at, ender: null, ...known.data };
  const started = Math.floor(new Date(info.State.StartedAt).getTime() / 1000);
  const since = Math.max(started, Math.floor(Date.now() / 1000) - 300);
  const res = await dockerRaw('GET', `/containers/${cname(s)}/logs?stdout=1&stderr=1&since=${since}`);
  const lines = stripAnsi((await readAll(res)).toString()).split(/\r?\n/);
  const want = name.toLowerCase();
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    let at = line.indexOf('BLOCKYARD_LEFT ');
    if (at !== -1) {
      try { if (String(JSON.parse(line.slice(at + 15))).toLowerCase() === want) break; } catch { /* ignore */ }
      continue;
    }
    at = line.indexOf('BLOCKYARD_INV ');
    if (at === -1) continue;
    let data;
    try { data = JSON.parse(line.slice(at + 14)); } catch { continue; }
    if (String(data.name).toLowerCase() !== want) continue;
    const m = /^\[(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)/.exec(line.trim());
    const savedAt = m ? new Date(`${m[1]}T${m[2]}`).getTime() : Date.now();
    return { edition: 'bedrock', live: true, savedAt, ender: null, ...data };
  }
  const online = await onlinePlayers(s, info).catch(() => []);
  if (!online.some(n => n.toLowerCase() === want)) throw httpErr(404, `${name} isn't online. Bedrock inventories can only be seen while the player is online.`);
  // The add-on and its console setting are applied when the container is
  // (re)created, so an out-of-date container means the server needs a restart.
  const stale = ((info.Config.Labels || {})['blockyard.hash']) !== specHash(buildSpec(s));
  throw httpErr(504, stale
    ? 'Restart the server once to turn on inventory viewing.'
    : "Blockyard hasn't heard from its inventory add-on yet. If the player just joined, wait a few seconds and try again; otherwise check the console for errors that mention Blockyard Inventory.");
}

// ---------------------------------------------------------------- item icons
// Item icons come from the official Minecraft client, downloaded from Mojang
// onto this device the way a launcher does. Only item and block textures are
// kept, in /data/assets/<version>. Nothing is bundled with Blockyard itself.
const icons = { status: 'missing', progress: 0, version: null, error: null, dir: null };
function fetchUrl(url, onData) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': `Blockyard/${process.env.BLOCKYARD_VERSION || 'dev'} (github.com/tacokev/umbrel-blockyard)` } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return fetchUrl(new URL(res.headers.location, url).href, onData).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`Download failed (HTTP ${res.statusCode})`)); }
      onData(res, +res.headers['content-length'] || 0, resolve, reject);
    }).on('error', reject);
  });
}
const fetchJson = url => fetchUrl(url, (res, _len, resolve, reject) => readAll(res).then(b => resolve(JSON.parse(b.toString())), reject));
const fetchText = url => fetchUrl(url, (res, _len, resolve, reject) => readAll(res).then(b => resolve(b.toString()), reject));
const fetchFile = (url, dest, onProgress) => fetchUrl(url, (res, len, resolve, reject) => {
  let got = 0;
  res.on("data", c => { got += c.length; if (len && onProgress) onProgress(got / len); });
  const out = fs.createWriteStream(dest);
  res.pipe(out);
  out.on('finish', resolve);
  out.on('error', reject);
});
// The game's own assets, from Mojang's client download: textures, block and
// item models, item definitions and English names. Used to draw items and
// the inventory screen the way the game does. Never bundled with Blockyard.
const ASSET_FORMAT = 2; // bump to re-extract with a different file set
const ASSET_RE = /^assets\/minecraft\/(textures\/[a-z0-9_\/.\-]+\.png|models\/[a-z0-9_\/.\-]+\.json|items\/[a-z0-9_\/.\-]+\.json|lang\/en_us\.json)$/;
async function extractAssets(zipPath, outDir, onProgress) {
  const entries = (await readZipIndex(zipPath)).filter(e => ASSET_RE.test(e.name));
  let n = 0;
  for (const e of entries) {
    const rel = ASSET_RE.exec(e.name)[1];
    await extractZipEntry(zipPath, e, path.join(outDir, rel));
    if (++n % 200 === 0 && onProgress) onProgress(n / entries.length);
  }
  return n;
}
async function findIcons() {
  try {
    for (const v of await fsp.readdir(ASSETS_DIR)) {
      const d = path.join(ASSETS_DIR, v);
      if (fs.existsSync(path.join(d, 'complete')) && fs.existsSync(path.join(d, `format-${ASSET_FORMAT}`))) Object.assign(icons, { status: 'ready', version: v.replace(/-f\d+$/, ''), dir: d, tex: path.join(d, 'textures'), progress: 1 });
    }
  } catch { /* none yet */ }
}
async function downloadIcons() {
  if (icons.status === 'downloading' || icons.status === 'ready') return;
  Object.assign(icons, { status: 'downloading', progress: 0, error: null });
  const tmp = path.join(ASSETS_DIR, 'client.jar.part');
  try {
    await fsp.mkdir(ASSETS_DIR, { recursive: true });
    const manifest = await fetchJson('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
    const version = manifest.latest.release;
    const meta = await fetchJson(manifest.versions.find(v => v.id === version).url);
    await fetchFile(meta.downloads.client.url, tmp, f => { icons.progress = f * 0.8; });
    const dir = path.join(ASSETS_DIR, `${version}-f${ASSET_FORMAT}`);
    await fsp.rm(dir, { recursive: true, force: true });
    const n = await extractAssets(tmp, dir, f => { icons.progress = 0.8 + f * 0.2; });
    await fsp.writeFile(path.join(dir, `format-${ASSET_FORMAT}`), '');
    await fsp.writeFile(path.join(dir, 'complete'), String(n));
    // Older downloads are no longer needed.
    for (const old of await fsp.readdir(ASSETS_DIR)) if (old !== path.basename(dir) && old !== 'client.jar.part') await fsp.rm(path.join(ASSETS_DIR, old), { recursive: true, force: true });
    Object.assign(icons, { status: 'ready', version, dir, tex: path.join(dir, 'textures'), progress: 1 });
    iconCache.clear();
    console.log(`Item icons ready (${n} textures from Minecraft ${version})`);
  } catch (e) {
    console.error('Icon download failed:', e.message);
    Object.assign(icons, { status: 'error', error: e.message });
  } finally {
    await fsp.rm(tmp, { force: true });
  }
}
// Map an item id to the closest texture file. Most items have a flat item
// texture; block items fall back to a face of the block.
const iconCache = new Map();
function iconFile(id) {
  if (icons.status !== 'ready') return null;
  const name = String(id).replace(/^minecraft:/, '').toLowerCase();
  if (!/^[a-z0-9_]+$/.test(name)) return null;
  if (iconCache.has(name)) return iconCache.get(name);
  const bases = [name];
  const shape = /^(.*?)_(stairs|slab|wall|fence|fence_gate|pressure_plate|button|door|trapdoor|sign|hanging_sign)$/.exec(name);
  if (shape) bases.push(shape[1], `${shape[1]}s`, `${shape[1]}_planks`, `${shape[1]}_block`);
  if (/_wood$/.test(name)) bases.push(name.replace(/_wood$/, '_log'));
  if (/_hyphae$/.test(name)) bases.push(name.replace(/_hyphae$/, '_stem'));
  const candidates = [];
  for (const b of bases) candidates.push(`item/${b}`, `item/${b}_00`, `item/${b}_standby`, `block/${b}`, `block/${b}_front`, `block/${b}_side`, `block/${b}_top`, `block/${b}_0`);
  const hit = candidates.map(c => path.join(icons.tex, `${c}.png`)).find(f => fs.existsSync(f)) || null;
  iconCache.set(name, hit);
  return hit;
}

// ---------------------------------------------------------------- network
// A private network shared by the panel and the game servers, so the panel can
// reach BlueMap's web server inside Java containers.
async function ensureNetwork() {
  try { await docker('GET', `/networks/${NETWORK}`); } catch (e) {
    if (e.status !== 404) throw e;
    await docker('POST', '/networks/create', { Name: NETWORK, Driver: 'bridge', Labels: { 'blockyard.network': '1' } });
  }
  await docker('POST', `/networks/${NETWORK}/connect`, { Container: os.hostname() }).catch(e => {
    if (!/already exists|already connected|endpoint with name/i.test(e.message)) throw e;
  });
}
let networkReady = Promise.resolve();

// ---------------------------------------------------------------- Bedrock tracker
// Follows each running Bedrock server's console for lines from the Blockyard
// add-on: inventories, player positions and sampled terrain.
const trackers = new Map();
const mapFile = s => path.join(MAPS_DIR, `${s.id}.json`);
function lineTime(line) {
  const m = /\[(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)/.exec(line);
  return m ? new Date(`${m[1]}T${m[2]}`).getTime() : Date.now();
}
function handleTrackerLine(t, line) {
  const at = line.indexOf('BLOCKYARD_');
  if (at === -1) return;
  const sp = line.indexOf(' ', at);
  if (sp === -1) return;
  const kind = line.slice(at + 10, sp);
  let data;
  try { data = JSON.parse(line.slice(sp + 1)); } catch { return; }
  const time = lineTime(line);
  if (kind === 'INV' && data && data.name) t.inv.set(String(data.name).toLowerCase(), { data, at: time });
  else if (kind === 'LEFT') t.inv.delete(String(data).toLowerCase());
  else if (kind === 'POS' && Array.isArray(data)) { t.players = data; t.playersAt = time; }
  else if (kind === 'CHUNK' && data && Array.isArray(data.p) && Array.isArray(data.i) && data.i.length === 256) {
    t.chunks[`${data.d}:${data.x}:${data.z}`] = { p: data.p, i: data.i, h: data.h, at: time };
    t.dirty = true;
  }
}
function getTracker(s) {
  let t = trackers.get(s.id);
  if (!t) {
    t = { players: [], playersAt: 0, inv: new Map(), chunks: {}, dirty: false, streaming: false, loaded: false };
    try { t.chunks = JSON.parse(fs.readFileSync(mapFile(s), 'utf8')); } catch { /* no map yet */ }
    t.loaded = true;
    trackers.set(s.id, t);
  }
  return t;
}
async function runTracker(s) {
  const t = getTracker(s);
  if (t.streaming) return;
  const info = await inspect(cname(s));
  if (!info || !info.State.Running) return;
  t.streaming = true;
  try {
    const since = Math.floor(new Date(info.State.StartedAt).getTime() / 1000);
    const res = await dockerRaw('GET', `/containers/${cname(s)}/logs?follow=1&stdout=1&stderr=1&since=${since}`);
    let pending = '';
    res.on('data', chunk => {
      pending += info.Config.Tty ? chunk.toString() : demux(chunk);
      const lines = pending.split(/\r?\n/);
      pending = lines.pop();
      for (const l of lines) handleTrackerLine(t, stripAnsi(l));
    });
    const done = () => { t.streaming = false; };
    res.on('end', done);
    res.on('error', done);
  } catch (e) { t.streaming = false; }
}
async function saveMaps() {
  for (const s of store.servers) {
    const t = trackers.get(s.id);
    if (!t || !t.dirty) continue;
    t.dirty = false;
    await fsp.mkdir(MAPS_DIR, { recursive: true });
    await fsp.writeFile(mapFile(s) + '.tmp', JSON.stringify(t.chunks));
    await fsp.rename(mapFile(s) + '.tmp', mapFile(s));
  }
}

// ---------------------------------------------------------------- block colors
// Map colors are the average color of each block's texture (from the icons
// downloaded from Mojang), with fixed colors for biome-tinted blocks.
function pngAverage(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  let o = 8, w = 0, h = 0, depth = 8, ctype = 6, palette = null, trns = null;
  const idat = [];
  while (o + 8 <= buf.length) {
    const len = buf.readUInt32BE(o), type = buf.toString('ascii', o + 4, o + 8), data = buf.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; if (data[12]) return null; }
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    o += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!channels || !w || !h || (ctype !== 3 && depth !== 8)) return null;
  const bpp = Math.max(1, (channels * depth) >> 3), stride = Math.ceil((w * channels * depth) / 8);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(stride * h);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), cur = px.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[i] = v & 255;
    }
    prev = cur;
  }
  let R = 0, G = 0, B = 0, n = 0;
  for (let y = 0; y < Math.min(h, w); y++) { // first frame of animated textures
    for (let x = 0; x < w; x++) {
      let r, g, bl, al = 255;
      if (ctype === 6) { const i = y * stride + x * 4; r = px[i]; g = px[i + 1]; bl = px[i + 2]; al = px[i + 3]; }
      else if (ctype === 2) { const i = y * stride + x * 3; r = px[i]; g = px[i + 1]; bl = px[i + 2]; }
      else if (ctype === 4) { const i = y * stride + x * 2; r = g = bl = px[i]; al = px[i + 1]; }
      else if (ctype === 0) { r = g = bl = px[y * stride + x]; }
      else {
        const byte = px[y * stride + ((x * depth) >> 3)], shift = 8 - depth - ((x * depth) & 7), idx = (byte >> shift) & ((1 << depth) - 1);
        if (!palette || idx * 3 + 2 >= palette.length) continue;
        r = palette[idx * 3]; g = palette[idx * 3 + 1]; bl = palette[idx * 3 + 2]; al = trns && idx < trns.length ? trns[idx] : 255;
      }
      if (al < 128) continue;
      R += r; G += g; B += bl; n++;
    }
  }
  return n ? [R / n, G / n, B / n].map(Math.round) : null;
}
const FIXED_COLORS = {
  water: [52, 95, 218], flowing_water: [52, 95, 218], lava: [207, 92, 20], flowing_lava: [207, 92, 20],
  grass_block: [106, 160, 70], grass: [106, 160, 70], short_grass: [96, 150, 64], tall_grass: [96, 150, 64], fern: [88, 140, 60], large_fern: [88, 140, 60],
  vine: [70, 120, 40], lily_pad: [50, 120, 40], snow: [245, 250, 252], snow_layer: [245, 250, 252], powder_snow: [240, 245, 250],
  ice: [150, 180, 240], packed_ice: [140, 170, 230], blue_ice: [120, 160, 240], air: [0, 0, 0],
};
const colorCache = new Map();
function blockColor(id) {
  const name = String(id).replace(/^minecraft:/, '');
  if (colorCache.has(name)) return colorCache.get(name);
  let c = FIXED_COLORS[name];
  if (!c && /leaves$/.test(name)) c = /cherry/.test(name) ? [228, 170, 200] : /azalea/.test(name) ? [90, 130, 50] : [56, 118, 38];
  if (!c && icons.status === 'ready' && /^[a-z0-9_]+$/.test(name)) {
    for (const cand of [`block/${name}_top`, `block/${name}`, `block/${name.replace(/_(slab|stairs|wall|fence)$/, '')}`, `block/${name.replace(/_(slab|stairs)$/, '')}s`, `block/${name}_side`, `item/${name}`]) {
      const f = path.join(icons.tex, `${cand}.png`);
      if (fs.existsSync(f)) { try { c = pngAverage(fs.readFileSync(f)); } catch { c = null; } if (c) break; }
    }
  }
  if (!c) { // stable made-up color so unknown blocks are still distinguishable
    const hsh = crypto.createHash('md5').update(name).digest();
    c = [90 + (hsh[0] % 80), 90 + (hsh[1] % 80), 90 + (hsh[2] % 80)];
  }
  if (icons.status === 'ready') colorCache.set(name, c);
  return c;
}
function chunkPixels(ch) {
  const out = Buffer.alloc(256 * 3);
  const colors = ch.p.map(blockColor);
  for (let z = 0; z < 16; z++) {
    for (let x = 0; x < 16; x++) {
      const i = z * 16 + x;
      const c = colors[ch.i[i]] || [0, 0, 0];
      // Shade by height difference with the block to the north, like in-game maps.
      let k = 1;
      if (ch.h && z > 0) { const d = ch.h[i] - ch.h[i - 16]; k = d > 0 ? 1.12 : d < 0 ? 0.82 : 1; }
      out[i * 3] = Math.min(255, c[0] * k); out[i * 3 + 1] = Math.min(255, c[1] * k); out[i * 3 + 2] = Math.min(255, c[2] * k);
    }
  }
  return out.toString('base64');
}
function mapKind(s) {
  if (s.edition === 'bedrock') return 'bedrock';
  if (LIVEMAP_TYPES.includes(s.type)) return s.livemap === false ? 'off' : 'bluemap';
  return 'unsupported';
}
// BlueMap needs permission to download Minecraft's client resources (covered by
// the Minecraft EULA, which creating a server already accepts) before it can
// render anything. It writes its other settings with defaults on first start.
async function ensureBlueMapConfig(s) {
  const dir = path.join(serverDir(s), ['PAPER', 'PURPUR'].includes(s.type) ? 'plugins/BlueMap' : 'config/bluemap');
  const file = path.join(dir, 'core.conf');
  let text = await fsp.readFile(file, 'utf8').catch(() => null);
  if (text === null) {
    await fsp.mkdir(dir, { recursive: true });
    text = `# Written by Blockyard. BlueMap adds its other settings with their defaults.\naccept-download: true\nrender-thread-count: ${os.cpus().length >= 6 ? 2 : 1}\n`;
  } else if (/accept-download:\s*false/.test(text)) text = text.replace(/accept-download:\s*false/, 'accept-download: true');
  else return;
  await fsp.writeFile(file, text);
  // The server runs as uid 1000; let BlueMap write next to its config.
  for (let d = dir; d.startsWith(serverDir(s) + path.sep); d = path.dirname(d)) await fsp.chown(d, 1000, 1000).catch(() => {});
  await fsp.chown(file, 1000, 1000).catch(() => {});
}
function proxyLivemap(s, rest, url, req, res) {
  const headers = { accept: req.headers.accept || '*/*' };
  if (req.headers['accept-encoding']) headers['accept-encoding'] = req.headers['accept-encoding'];
  const preq = http.request({ host: cname(s), port: BLUEMAP_PORT, path: '/' + rest + url.search, method: 'GET', headers, timeout: 10000 }, pres => {
    pres.socket.setTimeout(0); // live updates stream for as long as the map is open
    const out = {};
    for (const k of ['content-type', 'content-length', 'content-encoding', 'cache-control', 'last-modified', 'etag']) if (pres.headers[k]) out[k] = pres.headers[k];
    res.writeHead(pres.statusCode, out);
    pres.pipe(res);
    req.on('close', () => pres.destroy());
  });
  preq.on('timeout', () => preq.destroy(new Error('timeout')));
  preq.on('error', () => {
    if (res.headersSent) return res.end();
    res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><body style="background:#0b0f17;color:#9aa3b8;font:15px system-ui;display:grid;place-items:center;height:100vh;margin:0;text-align:center"><div><b style="color:#e7eaf3">The live map isn\'t available yet.</b><br>BlueMap starts with the server. If you just turned it on, restart the server and give it a minute or two.</div></body>');
  });
  preq.end();
}

// ---------------------------------------------------------------- map sharing
// "Share map" runs a Cloudflare quick tunnel (no account needed) in its own
// container on the Blockyard network. It points straight at BlueMap's web
// server, so the public link shows the map and nothing else from the panel.
// Cloudflare picks a new random trycloudflare.com address each time the
// tunnel starts; we read the current one from the container's log.
const SHARE_IMAGE = 'cloudflare/cloudflared:latest';
const SHARE_PREFIX = 'blockyard-share-';
const SHARE_METRICS = 2000;
// Bump when the tunnel container's settings change, so running ones are rebuilt.
const SHARE_REV = '2';
const shareName = s => SHARE_PREFIX + s.id;
const shareStarting = new Set(); // ids whose image is being pulled
const shareErrors = new Map();
// A new trycloudflare.com name takes a little while to appear in public DNS.
// Anyone who opens the link before that is told it doesn't exist, and their
// device remembers that for minutes, so the link is only shown once it resolves.
const publicDns = new dns.promises.Resolver({ timeout: 3000, tries: 1 });
publicDns.setServers(['1.1.1.1', '8.8.8.8']);
const resolvedLinks = new Set();
async function linkResolves(url) {
  if (resolvedLinks.has(url)) return true;
  try {
    if ((await publicDns.resolve4(new URL(url).hostname)).length) { resolvedLinks.add(url); return true; }
  } catch { /* not published yet */ }
  return false;
}
async function startShare(s) {
  try { await docker('GET', `/images/${SHARE_IMAGE}/json`); } catch (e) { if (e.status !== 404) throw e; await pullImage(SHARE_IMAGE); }
  await networkReady;
  await docker('DELETE', `/containers/${shareName(s)}?force=true`).catch(() => {});
  await docker('POST', `/containers/create?name=${shareName(s)}`, {
    Image: SHARE_IMAGE,
    // The image's entrypoint is `cloudflared --no-autoupdate`. HTTP/2 over TCP
    // and IPv4 avoid the UDP (QUIC) and IPv6 paths, which often fail from
    // inside Docker on home networks. The metrics server reports the link and
    // whether the tunnel is connected.
    Cmd: ['tunnel', '--protocol', 'http2', '--edge-ip-version', '4', '--metrics', `0.0.0.0:${SHARE_METRICS}`,
      '--url', `http://${cname(s)}:${BLUEMAP_PORT}`],
    Tty: true,
    Labels: { 'blockyard.share': s.id, 'blockyard.share-rev': SHARE_REV },
    HostConfig: {
      NetworkMode: NETWORK,
      RestartPolicy: { Name: 'unless-stopped' },
      LogConfig: { Type: 'json-file', Config: { 'max-size': '1m', 'max-file': '1' } },
    },
  });
  await docker('POST', `/containers/${shareName(s)}/start`);
}
async function stopShare(s) {
  await docker('DELETE', `/containers/${shareName(s)}?force=true`).catch(e => { if (e.status !== 404) throw e; });
}
function shareMetric(s, p) {
  return new Promise(resolve => {
    const req = http.get({ host: shareName(s), port: SHARE_METRICS, path: p, timeout: 3000 }, res => {
      readAll(res).then(b => { try { resolve(JSON.parse(b.toString())); } catch { resolve(null); } }, () => resolve(null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}
async function shareStatus(s) {
  if (!s.mapShare) return { on: false };
  if (shareStarting.has(s.id)) return { on: true, state: 'starting' };
  if (shareErrors.has(s.id)) return { on: true, state: 'error', error: shareErrors.get(s.id) };
  const info = await inspect(shareName(s));
  if (!info) return { on: true, state: 'error', error: 'The sharing container is missing. Turn sharing off and on again.' };
  if (!info.State.Running) return { on: true, state: 'starting' };
  const startedAt = Date.parse(info.State.StartedAt) || Date.now();
  const [qt, ready] = await Promise.all([shareMetric(s, '/quicktunnel'), shareMetric(s, '/ready')]);
  let url = qt && qt.hostname ? `https://${qt.hostname}` : null;
  const connected = !!(ready && ready.readyConnections > 0);
  // Only this run's log: an older address stops working once the tunnel restarts.
  const res = await dockerRaw('GET', `/containers/${shareName(s)}/logs?stdout=1&stderr=1&since=${Math.floor(startedAt / 1000)}&tail=300`);
  const text = stripAnsi((await readAll(res)).toString());
  if (!url) url = (text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/g) || []).filter(u => !/\/\/api\./.test(u)).pop() || null;
  if (url && connected && await linkResolves(url)) return { on: true, state: 'ready', url };
  const waited = Math.round((Date.now() - startedAt) / 1000);
  const out = { on: true, state: url ? 'connecting' : 'starting', waited, restarts: info.RestartCount || 0, publishing: !!(url && connected) };
  if (/failed to (request|unmarshal) quick tunnel|429 Too Many Requests/i.test(text)) out.retrying = true;
  // After a while, show the end of the tunnel's log so the problem can be seen.
  if (waited > 40) out.log = text.split(/\r?\n/).filter(l => l.trim()).slice(-12).join('\n');
  return out;
}

// ---------------------------------------------------------------- files
function safePath(s, rel) {
  const root = serverDir(s);
  const p = path.resolve(root, '.' + path.posix.normalize('/' + (rel || '')));
  if (p !== root && !p.startsWith(root + path.sep)) throw httpErr(400, 'Bad path');
  return p;
}

// ---------------------------------------------------------------- http plumbing
const routes = [];
function route(method, pattern, fn) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, fn });
}
function send(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
  res.end(body);
}
async function readBody(req, limit = 1 << 20) {
  const chunks = [];
  let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw httpErr(413, 'Request too large'); chunks.push(c); }
  return Buffer.concat(chunks);
}
async function readJson(req) {
  const b = await readBody(req);
  if (!b.length) return {};
  try { return JSON.parse(b.toString()); } catch { throw httpErr(400, 'Invalid JSON'); }
}
function sendFile(res, file, downloadName) {
  return new Promise((resolve, reject) => {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return reject(httpErr(404, 'File not found'));
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream', 'Content-Length': st.size,
        'Content-Disposition': `attachment; filename="${downloadName.replace(/["\\\r\n]/g, '_')}"`,
      });
      fs.createReadStream(file).on('error', reject).on('end', resolve).pipe(res);
    });
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
async function serveStatic(pathname, res) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.resolve(PUBLIC, '.' + path.posix.normalize(rel));
  if (!file.startsWith(PUBLIC + path.sep)) throw httpErr(404, 'Not found');
  let data;
  try { data = await fsp.readFile(file); } catch { data = await fsp.readFile(path.join(PUBLIC, 'index.html')); return sendRaw(res, data, MIME['.html']); }
  sendRaw(res, data, MIME[path.extname(file)] || 'application/octet-stream');
}
function sendRaw(res, data, type) {
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-cache' });
  res.end(data);
}

async function publicServer(s) {
  const st = await statusOf(s);
  return Object.assign({}, s, st, { image: imageFor(s), addresses: hostAddrs });
}

// ---------------------------------------------------------------- API routes
route('GET', '/api/system', async (req, res) => {
  const [cpu, mem] = await Promise.all([hostCpu(), hostMem()]);
  let disk = { total: 0, free: 0 };
  try { const st = await fsp.statfs(DATA); disk = { total: st.blocks * st.bsize, free: st.bavail * st.bsize }; } catch { /* old node */ }
  send(res, 200, { cpu, cpus: os.cpus().length, arch: process.arch, mem, disk, addresses: hostAddrs, version: process.env.BLOCKYARD_VERSION || 'dev' });
});

route('GET', '/api/servers', async (req, res) => {
  send(res, 200, await Promise.all(store.servers.map(publicServer)));
});

route('POST', '/api/servers', async (req, res) => {
  const b = await readJson(req);
  let imp = null;
  if (b.importId) {
    if (!/^[\w.\-]+$/.test(String(b.importId))) throw httpErr(400, 'Bad import');
    imp = await analyzeImport(String(b.importId)).catch(() => { throw httpErr(404, 'That upload is gone. Upload the world again.'); });
    if (imp.edition !== 'java') throw httpErr(400, 'Importing Bedrock worlds isn\'t supported yet. Java worlds can be imported, and Bedrock players can join them with crossplay.');
    b.edition = 'java';
    b.settings = Object.assign({}, imp.settings, b.settings || {});
  }
  const edition = b.edition === 'bedrock' ? 'bedrock' : 'java';
  const name = String(b.name || '').trim().slice(0, 40) || (edition === 'java' ? 'Java Server' : 'Bedrock Server');
  const type = edition === 'java' ? (JAVA_TYPES.includes(b.type) ? b.type : 'PAPER') : 'BEDROCK';
  const version = String(b.version || 'LATEST').trim().slice(0, 32) || 'LATEST';
  if (!/^[\w.\-]+$/.test(version)) throw httpErr(400, 'Version can only contain letters, numbers, dots and dashes');
  const memory = Math.max(512, Math.min(32768, parseInt(b.memory, 10) || 2048));
  const used = usedPorts();
  const crossplay = edition === 'java' && !!b.crossplay && crossplayAllowed(type, version);
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20) || 'server';
  const s = {
    id: `${slug}-${crypto.randomBytes(2).toString('hex')}`,
    name, edition, type, version, memory, crossplay,
    port: edition === 'java' ? nextPort(used.tcp, JAVA_BASE_PORT) : nextPort(used.udp, BEDROCK_BASE_PORT),
    bedrockPort: crossplay ? nextPort(used.udp, BEDROCK_BASE_PORT) : null,
    autostart: true,
    settings: cleanSettings(b.settings || {}, defaultSettings(edition)),
    createdAt: new Date().toISOString(),
  };
  if (edition === 'bedrock') s.udpPorts = allocUdpRange();
  if (imp) s.importedFrom = { world: imp.worldName, version: imp.version, at: s.createdAt };
  store.servers.push(s);
  await saveStore();
  runBusy(s, 'installing', imp ? 'Importing world…' : 'Preparing…', async () => {
    if (imp) {
      await importWorld(s, imp.id, f => { const b2 = busy.get(s.id); if (b2) b2.message = `Importing world… ${Math.floor(f * 100)}%`; });
      await fsp.rm(path.join(IMPORTS_DIR, `${imp.id}.zip`), { force: true });
      const b2 = busy.get(s.id); if (b2) b2.message = 'Starting…';
    }
    await startServer(s);
  });
  send(res, 201, await publicServer(s));
});

route('GET', '/api/servers/:id', async (req, res, p) => send(res, 200, await publicServer(getServer(p.id))));

route('PATCH', '/api/servers/:id', async (req, res, p) => {
  const s = getServer(p.id);
  const b = await readJson(req);
  if ('name' in b) s.name = String(b.name).trim().slice(0, 40) || s.name;
  if ('memory' in b) s.memory = Math.max(512, Math.min(32768, parseInt(b.memory, 10) || s.memory));
  if ('version' in b) {
    const v = String(b.version).trim() || 'LATEST';
    if (!/^[\w.\-]+$/.test(v)) throw httpErr(400, 'Invalid version');
    s.version = v;
  }
  if ('type' in b && s.edition === 'java' && JAVA_TYPES.includes(b.type)) s.type = b.type;
  if ('autostart' in b) s.autostart = !!b.autostart;
  if ('livemap' in b) s.livemap = !!b.livemap;
  if (s.livemap === false && s.mapShare) { s.mapShare = false; shareErrors.delete(s.id); await stopShare(s).catch(() => {}); }
  const used = usedPorts(s.id);
  if ('port' in b) {
    const port = parseInt(b.port, 10);
    if (!validPort(port)) throw httpErr(400, 'Port must be between 1024 and 65535');
    if ((s.edition === 'java' ? used.tcp : used.udp).has(port)) throw httpErr(400, 'Another Blockyard server already uses that port');
    s.port = port;
  }
  if ('crossplay' in b) s.crossplay = s.edition === 'java' && !!b.crossplay;
  if (s.edition === 'java' && !crossplayAllowed(s.type, s.version)) s.crossplay = false;
  if (s.crossplay) {
    if ('bedrockPort' in b) {
      const bp = parseInt(b.bedrockPort, 10);
      if (!validPort(bp)) throw httpErr(400, 'Bedrock port must be between 1024 and 65535');
      if (used.udp.has(bp)) throw httpErr(400, 'Another Blockyard server already uses that Bedrock port');
      s.bedrockPort = bp;
    }
    if (!s.bedrockPort) s.bedrockPort = nextPort(used.udp, BEDROCK_BASE_PORT);
  } else s.bedrockPort = null;
  if (b.settings) s.settings = cleanSettings(b.settings, s.settings);
  await saveStore();
  send(res, 200, await publicServer(s));
});

route('DELETE', '/api/servers/:id', async (req, res, p, url) => {
  const s = getServer(p.id);
  if (busy.has(s.id)) throw httpErr(409, 'Server is busy');
  await docker('DELETE', `/containers/${cname(s)}?force=true`).catch(e => { if (e.status !== 404) throw e; });
  await stopShare(s).catch(() => {});
  if (url.searchParams.get('files') === '1') {
    await fsp.rm(serverDir(s), { recursive: true, force: true });
    await fsp.rm(backupDir(s), { recursive: true, force: true });
    if (s.background) await fsp.rm(backgroundFile(s), { force: true });
  }
  store.servers = store.servers.filter(x => x.id !== s.id);
  await saveStore();
  send(res, 200, { ok: true });
});

route('POST', '/api/servers/:id/power', async (req, res, p) => {
  const s = getServer(p.id);
  const { action } = await readJson(req);
  if (action === 'start') runBusy(s, 'starting', 'Starting…', () => startServer(s));
  else if (action === 'stop') runBusy(s, 'stopping', 'Saving world and stopping…', () => stopServer(s));
  else if (action === 'restart') runBusy(s, 'restarting', 'Restarting…', async () => { await stopServer(s); await startServer(s); });
  else if (action === 'kill') {
    busy.delete(s.id);
    await docker('POST', `/containers/${cname(s)}/kill`).catch(e => { if (e.status !== 404 && !/not running/i.test(e.message)) throw e; });
  } else throw httpErr(400, 'Unknown action');
  send(res, 202, { ok: true });
});

route('POST', '/api/servers/:id/command', async (req, res, p) => {
  const s = getServer(p.id);
  const command = String((await readJson(req)).command || '').replace(/^\//, '').trim();
  if (!command) throw httpErr(400, 'Command is empty');
  if (command.length > 1000 || /[\r\n]/.test(command)) throw httpErr(400, 'Invalid command');
  const info = await inspect(cname(s));
  if (!info || !info.State.Running) throw httpErr(409, 'Server is not running');
  const output = s.edition === 'java'
    ? await rconOrCli(s, command)
    : await execIn(cname(s), ['send-command', ...command.split(/\s+/)]);
  send(res, 200, { output });
});

route('GET', '/api/servers/:id/console', async (req, res, p) => {
  const s = getServer(p.id);
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const info = await inspect(cname(s));
  if (!info) { emit('line', '[Blockyard] This server has not been started yet. Press Start to install and launch it.'); emit('end', {}); return res.end(); }
  const tty = info.Config.Tty;
  const logs = await dockerRaw('GET', `/containers/${cname(s)}/logs?follow=1&stdout=1&stderr=1&tail=400`);
  let pending = '';
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  logs.on('data', chunk => {
    pending += tty ? chunk.toString() : demux(chunk);
    const lines = pending.split(/\r?\n/);
    pending = lines.pop();
    for (const l of lines) if (!/BLOCKYARD_(INV|LEFT|POS|CHUNK) |Thread RCON Client .* (started|shutting down)/.test(l)) emit('line', stripAnsi(l).replace(/\r/g, ''));
  });
  const finish = () => { clearInterval(ping); if (pending) emit('line', stripAnsi(pending)); emit('end', {}); res.end(); };
  logs.on('end', finish);
  logs.on('error', finish);
  req.on('close', () => { clearInterval(ping); logs.destroy(); });
});

route('GET', '/api/servers/:id/stats', async (req, res, p) => {
  const s = getServer(p.id);
  const info = await inspect(cname(s)).catch(() => null);
  const running = !!(info && info.State.Running);
  const [stats, players, disk] = await Promise.all([
    running ? containerStats(s).catch(() => null) : null,
    running ? onlinePlayers(s, info).catch(() => []) : [],
    cachedDirSize(s.id, serverDir(s)),
  ]);
  send(res, 200, {
    running, cpu: stats ? stats.cpu : 0, mem: stats ? stats.mem : 0, heap: stats && stats.heap != null ? stats.heap : null,
    memLimit: s.edition === 'java' ? s.memory * 1024 * 1024 : null,
    players, maxPlayers: s.settings.maxPlayers, disk,
    startedAt: running ? info.State.StartedAt : null,
  });
});

route('GET', '/api/icons', async (req, res) => send(res, 200, { status: icons.status, progress: icons.progress, version: icons.version, error: icons.error }));
route('POST', '/api/icons', async (req, res) => { downloadIcons(); send(res, 202, { ok: true }); });
// The game's assets, as extracted above: /api/mc/asset/textures/block/stone.png
async function serveAsset(rel, res) {
  if (icons.status !== 'ready') throw httpErr(404, 'Game assets not downloaded yet');
  if (!/^(textures|models|items|lang)\/[a-z0-9_\/.\-]+\.(png|json)$/.test(rel) || rel.includes('..')) throw httpErr(400, 'Bad path');
  const data = await fsp.readFile(path.join(icons.dir, rel)).catch(() => { throw httpErr(404, 'Not found'); });
  res.writeHead(200, { 'Content-Type': rel.endsWith('.png') ? 'image/png' : 'application/json', 'Content-Length': data.length, 'Cache-Control': 'private, max-age=86400' });
  res.end(data);
}

// A player's skin for the inventory view: Java players from Mojang, Bedrock
// players who joined through Geyser from GeyserMC. Cached for a day.
const SKINS_DIR = path.join(DATA, 'skins');
async function playerUuid(s, name) {
  try {
    const cache = JSON.parse(await fsp.readFile(path.join(serverDir(s), 'usercache.json'), 'utf8'));
    const hit = cache.find(e => e.name && e.name.toLowerCase() === String(name).toLowerCase());
    if (hit) return hit.uuid;
  } catch { /* no cache */ }
  return null;
}
route('GET', '/api/servers/:id/players/:name/skin', async (req, res, p) => {
  const s = getServer(p.id);
  const uuid = s.edition === 'java' ? await playerUuid(s, decodeURIComponent(p.name)) : null;
  if (!uuid || !/^[0-9a-f-]{32,36}$/i.test(uuid)) throw httpErr(404, 'No skin');
  const file = path.join(SKINS_DIR, `${uuid}.png`), meta = path.join(SKINS_DIR, `${uuid}.json`);
  let info = null;
  try {
    const st = await fsp.stat(file);
    if (Date.now() - st.mtimeMs < 86400e3) info = JSON.parse(await fsp.readFile(meta, 'utf8'));
  } catch { /* not cached */ }
  if (!info) {
    let url = null, slim = false;
    const hex = uuid.replace(/-/g, '');
    if (/^0{16}/.test(hex)) { // Floodgate: a Bedrock player; the rest of the id is their Xbox user id
      const xuid = BigInt('0x' + hex.slice(16)).toString();
      const g = await fetchJson(`https://api.geysermc.org/v2/skin/${xuid}`).catch(() => null);
      if (g && g.texture_id) url = `https://textures.minecraft.net/texture/${g.texture_id}`; // GeyserMC doesn't say if the arms are slim
    } else {
      const prof = await fetchJson(`https://sessionserver.mojang.com/session/minecraft/profile/${hex}`).catch(() => null);
      const prop = prof && (prof.properties || []).find(x => x.name === 'textures');
      if (prop) {
        const t = JSON.parse(Buffer.from(prop.value, 'base64').toString('utf8')).textures || {};
        if (t.SKIN) { url = t.SKIN.url; slim = !!(t.SKIN.metadata && t.SKIN.metadata.model === 'slim'); }
      }
    }
    if (!url || !/^https?:\/\/textures\.minecraft\.net\//.test(url)) throw httpErr(404, 'No skin');
    await fsp.mkdir(SKINS_DIR, { recursive: true });
    await fetchFile(url.replace(/^http:/, 'https:'), file);
    info = { slim };
    await fsp.writeFile(meta, JSON.stringify(info));
  }
  const data = await fsp.readFile(file);
  res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': data.length, 'Cache-Control': 'private, max-age=3600', 'X-Skin-Model': info.slim ? 'slim' : 'wide' });
  res.end(data);
});

route('GET', '/api/icon', async (req, res, p, url) => {
  const file = iconFile(url.searchParams.get('id') || '');
  if (!file) throw httpErr(404, 'No icon');
  const data = await fsp.readFile(file);
  res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': data.length, 'Cache-Control': 'public, max-age=604800' });
  res.end(data);
});

// The picture Java players see next to the server in their server list: a
// 64x64 PNG named server-icon.png in the server folder, read when the server
// starts. Servers get the Blockyard logo until the owner picks their own;
// an icon that came with an imported world is kept.
const DEFAULT_ICON = path.join(__dirname, 'default-server-icon.png');
const serverIconFile = s => path.join(serverDir(s), 'server-icon.png');
async function writeServerIcon(s, data) {
  await fsp.mkdir(serverDir(s), { recursive: true });
  await fsp.writeFile(serverIconFile(s), data);
  await fsp.chown(serverIconFile(s), 1000, 1000).catch(() => {});
}
async function ensureServerIcon(s) {
  const cur = await fsp.readFile(serverIconFile(s)).catch(() => null);
  if (!cur) {
    await writeServerIcon(s, await fsp.readFile(DEFAULT_ICON));
    if (!s.icon || s.icon.custom) { s.icon = { custom: false, at: Date.now() }; await saveStore(); }
  } else if (!s.icon) { // first time we look: remember whether it's ours
    s.icon = { custom: !cur.equals(await fsp.readFile(DEFAULT_ICON)), at: Date.now() };
    await saveStore();
  }
}
const pngSize = b => (b.length > 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('latin1', 12, 16) === 'IHDR' ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null);
route('GET', '/api/servers/:id/server-icon', async (req, res, p) => {
  const s = getServer(p.id);
  if (s.edition !== 'java') throw httpErr(404, 'Bedrock servers have no server icon');
  const data = await fsp.readFile(serverIconFile(s)).catch(() => fsp.readFile(DEFAULT_ICON));
  res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': data.length, 'Cache-Control': 'private, max-age=31536000' });
  res.end(data);
});
route('PUT', '/api/servers/:id/server-icon', async (req, res, p) => {
  const s = getServer(p.id);
  if (s.edition !== 'java') throw httpErr(400, 'Bedrock servers have no server icon');
  const data = await readBody(req, 512 * 1024);
  const size = pngSize(data);
  if (!size) throw httpErr(415, 'The server icon must be a PNG image.');
  if (size[0] !== 64 || size[1] !== 64) throw httpErr(400, 'The server icon must be exactly 64 by 64 pixels.');
  await writeServerIcon(s, data);
  s.icon = { custom: true, at: Date.now() };
  await saveStore();
  send(res, 200, await publicServer(s));
});
route('DELETE', '/api/servers/:id/server-icon', async (req, res, p) => {
  const s = getServer(p.id);
  if (s.edition !== 'java') throw httpErr(400, 'Bedrock servers have no server icon');
  await writeServerIcon(s, await fsp.readFile(DEFAULT_ICON));
  s.icon = { custom: false, at: Date.now() };
  await saveStore();
  send(res, 200, await publicServer(s));
});

// Custom background image for a server, uploaded by the owner.
route('GET', '/api/servers/:id/background', async (req, res, p) => {
  const s = getServer(p.id);
  if (!s.background) throw httpErr(404, 'No background');
  const data = await fsp.readFile(backgroundFile(s)).catch(() => { throw httpErr(404, 'No background'); });
  res.writeHead(200, { 'Content-Type': IMAGE_TYPES[s.background.ext], 'Content-Length': data.length, 'Cache-Control': 'private, max-age=31536000' });
  res.end(data);
});
route('PUT', '/api/servers/:id/background', async (req, res, p) => {
  const s = getServer(p.id);
  const data = await readBody(req, 15 * 1024 * 1024);
  const ext = imageType(data);
  if (!ext) throw httpErr(415, 'Use a PNG, JPEG, GIF or WebP image.');
  await fsp.mkdir(BACKGROUNDS_DIR, { recursive: true });
  if (s.background) await fsp.rm(backgroundFile(s), { force: true });
  s.background = { ext, at: Date.now() };
  await fsp.writeFile(backgroundFile(s), data);
  await saveStore();
  send(res, 200, await publicServer(s));
});
route('DELETE', '/api/servers/:id/background', async (req, res, p) => {
  const s = getServer(p.id);
  if (s.background) await fsp.rm(backgroundFile(s), { force: true });
  delete s.background;
  await saveStore();
  send(res, 200, await publicServer(s));
});

// ---------------------------------------------------------------- world import
// A world arrives as a zip: just a world folder, a whole server folder, or an
// export from another panel. Blockyard finds the world in it by its level.dat
// and copies the world plus the server's player lists into a new server.
async function readZipIndex(file) {
  const fh = await fsp.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw httpErr(400, 'That file isn\'t a zip archive.');
    let cdSize = tail.readUInt32LE(eocd + 12), cdOff = tail.readUInt32LE(eocd + 16);
    if (cdOff === 0xffffffff || cdSize === 0xffffffff) { // ZIP64 (archives over 4 GB)
      const loc = eocd - 20;
      if (loc < 0 || tail.readUInt32LE(loc) !== 0x07064b50) throw httpErr(400, 'Unsupported zip archive.');
      const z = Buffer.alloc(56);
      await fh.read(z, 0, 56, Number(tail.readBigUInt64LE(loc + 8)));
      cdSize = Number(z.readBigUInt64LE(40)); cdOff = Number(z.readBigUInt64LE(48));
    }
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOff);
    const entries = [];
    for (let p = 0; p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50;) {
      const nameLen = cd.readUInt16LE(p + 28), extraLen = cd.readUInt16LE(p + 30), commentLen = cd.readUInt16LE(p + 32);
      const e = {
        name: cd.toString('utf8', p + 46, p + 46 + nameLen).replace(/\\/g, '/'),
        method: cd.readUInt16LE(p + 10), csize: cd.readUInt32LE(p + 20), usize: cd.readUInt32LE(p + 24), offset: cd.readUInt32LE(p + 42),
      };
      // ZIP64 sizes and offsets live in extra field 0x0001, in this order.
      for (let x = p + 46 + nameLen; x + 4 <= p + 46 + nameLen + extraLen;) {
        const id = cd.readUInt16LE(x), len = cd.readUInt16LE(x + 2);
        if (id === 1) {
          let q = x + 4;
          for (const k of ['usize', 'csize', 'offset']) if (e[k] === 0xffffffff && q + 8 <= x + 4 + len) { e[k] = Number(cd.readBigUInt64LE(q)); q += 8; }
        }
        x += 4 + len;
      }
      entries.push(e);
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  } finally { await fh.close(); }
}
async function readZipEntry(file, e) {
  const fh = await fsp.open(file, 'r');
  try {
    const lh = Buffer.alloc(30);
    await fh.read(lh, 0, 30, e.offset);
    const data = Buffer.alloc(e.csize);
    await fh.read(data, 0, e.csize, e.offset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28));
    return e.method === 8 ? zlib.inflateRawSync(data) : data;
  } finally { await fh.close(); }
}
async function extractZipEntry(file, e, dest) {
  const fh = await fsp.open(file, 'r');
  const lh = Buffer.alloc(30);
  try { await fh.read(lh, 0, 30, e.offset); } finally { await fh.close(); }
  const start = e.offset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const src = e.csize ? fs.createReadStream(file, { start, end: start + e.csize - 1 }) : require('stream').Readable.from([]);
  const steps = [src];
  if (e.method === 8) steps.push(zlib.createInflateRaw());
  else if (e.method !== 0) throw new Error(`Unsupported compression in ${e.name}`);
  steps.push(fs.createWriteStream(dest));
  await require('stream/promises').pipeline(...steps);
}
const ROOT_FILES = ['whitelist.json', 'ops.json', 'banned-players.json', 'banned-ips.json', 'usercache.json', 'server-icon.png'];
const importCache = new Map();
async function analyzeImport(id) {
  const file = path.join(IMPORTS_DIR, `${id}.zip`);
  const st = await fsp.stat(file);
  const hit = importCache.get(id);
  if (hit && hit.mtime === st.mtimeMs) return hit.v;
  const entries = await readZipIndex(file);
  // The world is the folder with a level.dat and the most files under it,
  // ignoring trash folders and the separate Nether/End folders Paper makes.
  const counts = new Map();
  for (const e of entries) {
    if (/(^|\/)\.trash\//.test(e.name) || !/(^|\/)level\.dat$/.test(e.name)) continue;
    const dir = e.name.slice(0, -'level.dat'.length);
    if (/_(nether|the_end)\/$/.test(dir)) continue;
    counts.set(dir, entries.filter(x => x.name.startsWith(dir)).length);
  }
  if (!counts.size) throw httpErr(400, 'No Minecraft world found in that zip. It needs a world folder with a level.dat file in it.');
  const worldDir = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const has = sub => entries.some(x => x.name.startsWith(worldDir + sub));
  const edition = has('db/') ? 'bedrock' : 'java';
  const rootDir = worldDir.replace(/[^/]+\/$/, '');
  const worldBase = worldDir.slice(rootDir.length, -1);
  let version = null, worldName = worldBase || 'world';
  try {
    const lvl = parseNbt(zlib.gunzipSync(await readZipEntry(file, entries.find(x => x.name === worldDir + 'level.dat'))));
    const d = lvl.Data || lvl[''] && lvl[''].Data || {};
    if (d.Version && d.Version.Name) version = String(d.Version.Name);
    if (d.LevelName) worldName = String(d.LevelName);
  } catch { /* fine without */ }
  let settings = {}, props = null;
  const pe = worldDir && entries.find(x => x.name === rootDir + 'server.properties');
  if (pe) {
    props = {};
    for (const line of (await readZipEntry(file, pe)).toString('utf8').split(/\r?\n/)) {
      const m = /^\s*([^#!][^=]*?)\s*=\s*(.*)$/.exec(line);
      if (m) props[m[1]] = m[2];
    }
    const b = v => v === 'true';
    settings = {
      motd: props.motd, gamemode: props.gamemode, difficulty: props.difficulty, maxPlayers: props['max-players'],
      viewDistance: props['view-distance'], spawnProtection: props['spawn-protection'],
      onlineMode: b(props['online-mode']), whitelist: b(props['white-list']), pvp: b(props.pvp),
      allowFlight: b(props['allow-flight']), hardcore: b(props.hardcore),
    };
    for (const k of Object.keys(settings)) if (settings[k] === undefined || (typeof settings[k] === 'boolean' && props[{ onlineMode: 'online-mode', whitelist: 'white-list', pvp: 'pvp', allowFlight: 'allow-flight', hardcore: 'hardcore' }[k]] === undefined)) delete settings[k];
  }
  let whitelisted = 0;
  const wl = entries.find(x => x.name === rootDir + 'whitelist.json');
  if (wl) try { whitelisted = JSON.parse((await readZipEntry(file, wl)).toString('utf8')).length; } catch { /* ignore */ }
  const extra = ['_nether', '_the_end'].filter(sfx => entries.some(x => x.name.startsWith(`${rootDir}${worldBase}${sfx}/`) && !/(^|\/)\.trash\//.test(x.name)));
  const bytes = entries.filter(x => x.name.startsWith(worldDir) || extra.some(sfx => x.name.startsWith(`${rootDir}${worldBase}${sfx}/`))).reduce((n, x) => n + x.usize, 0);
  const v = { id, size: st.size, edition, worldDir, rootDir, worldBase, extra, worldName, version, settings, whitelisted, worldBytes: bytes, uploadedAt: st.mtime.toISOString() };
  importCache.set(id, { mtime: st.mtimeMs, v });
  return v;
}
async function chownTree(dir) {
  await fsp.chown(dir, 1000, 1000).catch(() => {});
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await chownTree(p); else await fsp.chown(p, 1000, 1000).catch(() => {});
  }
}
async function importWorld(s, id, progress) {
  const file = path.join(IMPORTS_DIR, `${id}.zip`);
  const a = await analyzeImport(id);
  const entries = await readZipIndex(file);
  const dir = serverDir(s);
  const jobs = [];
  const map = (prefix, target) => {
    for (const e of entries) {
      if (!e.name.startsWith(prefix) || e.name.endsWith('/')) continue;
      const rel = e.name.slice(prefix.length);
      if (rel === 'session.lock' || /^level-?\d+\.dat$|^level\d+\.dat$/.test(rel)) continue; // locks and empty temp files
      const dest = path.resolve(dir, target, rel);
      if (!dest.startsWith(path.join(dir, target) + path.sep)) continue; // ignore paths that escape
      jobs.push([e, dest]);
    }
  };
  map(a.worldDir, 'world');
  for (const sfx of a.extra) map(`${a.rootDir}${a.worldBase}${sfx}/`, `world${sfx}`);
  for (const f of ROOT_FILES) {
    const e = entries.find(x => x.name === a.rootDir + f);
    if (e) jobs.push([e, path.join(dir, f)]);
  }
  const total = jobs.reduce((n, [e]) => n + e.usize, 0) || 1;
  let done = 0;
  for (const [e, dest] of jobs) {
    await extractZipEntry(file, e, dest);
    done += e.usize;
    progress(done / total);
  }
  await chownTree(dir);
}
route('GET', '/api/imports', async (req, res) => {
  await fsp.mkdir(IMPORTS_DIR, { recursive: true });
  const out = [];
  for (const f of await fsp.readdir(IMPORTS_DIR)) {
    const m = /^(.+)\.zip$/.exec(f);
    if (!m || f.endsWith('.part')) continue;
    try { out.push(await analyzeImport(m[1])); } catch (e) { out.push({ id: m[1], error: e.message }); }
  }
  send(res, 200, out);
});
route('PUT', '/api/imports', async (req, res, p, url) => {
  await fsp.mkdir(IMPORTS_DIR, { recursive: true });
  const base = String(url.searchParams.get('name') || 'world').replace(/\.zip$/i, '').replace(/[^\w.\-]+/g, '-').slice(0, 40) || 'world';
  const id = `${base}-${crypto.randomBytes(3).toString('hex')}`;
  const tmp = path.join(IMPORTS_DIR, `${id}.zip.part`), file = path.join(IMPORTS_DIR, `${id}.zip`);
  try {
    await require('stream/promises').pipeline(req, fs.createWriteStream(tmp));
    await fsp.rename(tmp, file);
    const a = await analyzeImport(id);
    send(res, 200, a);
  } catch (e) {
    await fsp.rm(tmp, { force: true }); await fsp.rm(file, { force: true });
    throw e.status ? e : httpErr(400, `Upload failed: ${e.message}`);
  }
});
route('DELETE', '/api/imports/:iid', async (req, res, p) => {
  if (!/^[\w.\-]+$/.test(p.iid)) throw httpErr(400, 'Bad id');
  await fsp.rm(path.join(IMPORTS_DIR, `${p.iid}.zip`), { force: true });
  send(res, 200, { ok: true });
});

// ---------------------------------------------------------------- versions
// Release versions each server type can run, newest first, cached for an hour.
const versionCache = new Map();
const byVersionDesc = (a, b) => { const x = verParts(a), y = verParts(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0); return 0; };
async function mojangReleases() {
  const m = await fetchJson('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
  return m.versions.filter(v => v.type === 'release').map(v => v.id);
}
async function versionsFor(type) {
  const hit = versionCache.get(type);
  if (hit && Date.now() - hit.at < 3600e3) return hit.list;
  let list;
  if (type === 'PAPER') {
    const d = await fetchJson('https://fill.papermc.io/v3/projects/paper');
    list = Object.values(d.versions).flat().filter(v => !/-/.test(v));
  } else if (type === 'PURPUR') {
    list = (await fetchJson('https://api.purpurmc.org/v2/purpur')).versions;
  } else if (type === 'FABRIC') {
    list = (await fetchJson('https://meta.fabricmc.net/v2/versions/game')).filter(v => v.stable).map(v => v.version);
  } else if (type === 'FORGE') {
    list = [...new Set(Object.keys((await fetchJson('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json')).promos).map(k => k.replace(/-(latest|recommended)$/, '')))];
  } else if (type === 'NEOFORGE') {
    // NeoForge numbers its builds after the Minecraft version: 21.1.x is 1.21.1, 26.3.x is 26.3.
    const xml = await fetchText('https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml');
    const have = new Set([...xml.matchAll(/<version>(\d+)\.(\d+)\./g)].map(m => `${m[1]}.${m[2]}`));
    list = (await mojangReleases()).filter(v => {
      const p = verParts(v);
      return p[0] === 1 ? have.has(`${p[1]}.${p[2] || 0}`) : have.has(`${p[0]}.${p[1] || 0}`);
    });
  } else if (type === 'BEDROCK') {
    list = [];
  } else list = await mojangReleases();
  list = [...new Set(list)].sort(byVersionDesc);
  versionCache.set(type, { at: Date.now(), list });
  return list;
}
route('GET', '/api/versions', async (req, res, p, url) => {
  const type = String(url.searchParams.get('type') || 'VANILLA').toUpperCase();
  if (!JAVA_TYPES.includes(type) && type !== 'BEDROCK') throw httpErr(400, 'Unknown server type');
  try { send(res, 200, { type, versions: await versionsFor(type) }); } catch (e) { throw httpErr(502, `Couldn't load the version list: ${e.message}`); }
});

// ---------------------------------------------------------------- mod store
// Mods, plugins and datapacks from Modrinth. Installing adds the project to
// the server's list; the server image downloads it (and anything it needs)
// on the next start, and removes it again once it's taken off the list.
async function gameVersionOf(s) {
  if (s.version && !/^(LATEST|SNAPSHOT)$/i.test(s.version)) return s.version;
  try {
    const fh = await fsp.open(path.join(serverDir(s), 'logs/latest.log'));
    try {
      const { buffer, bytesRead } = await fh.read(Buffer.alloc(65536), 0, 65536, 0);
      const m = /Starting minecraft server version (\S+)/.exec(buffer.toString('utf8', 0, bytesRead));
      if (m) return m[1];
    } finally { await fh.close(); }
  } catch { /* never started */ }
  return null;
}
function storeKinds(s) {
  if (s.edition !== 'java') return [];
  const kinds = [];
  if (STORE_LOADERS[s.type]) kinds.push(['PAPER', 'PURPUR'].includes(s.type) ? 'plugin' : 'mod');
  kinds.push('datapack');
  return kinds;
}
route('GET', '/api/servers/:id/store', async (req, res, p, url) => {
  const s = getServer(p.id);
  const kinds = storeKinds(s);
  if (!kinds.length) throw httpErr(400, 'Bedrock servers use add-ons, which Modrinth doesn\'t have.');
  const kind = kinds.includes(url.searchParams.get('kind')) ? url.searchParams.get('kind') : kinds[0];
  const q = String(url.searchParams.get('q') || '').slice(0, 100);
  const offset = Math.max(0, Math.min(1000, parseInt(url.searchParams.get('offset'), 10) || 0));
  const gameVersion = await gameVersionOf(s);
  const facets = [kind === 'datapack' ? ['categories:datapack'] : STORE_LOADERS[s.type].map(l => `categories:${l}`)];
  if (kind !== 'datapack') facets.push(['server_side:required', 'server_side:optional']);
  if (gameVersion) facets.push([`versions:${gameVersion}`]);
  const qs = new URLSearchParams({ query: q, facets: JSON.stringify(facets), limit: '20', offset: String(offset), index: q ? 'relevance' : 'downloads' });
  let d;
  try { d = await fetchJson(`${MODRINTH}/search?${qs}`); } catch (e) { throw httpErr(502, `Couldn't reach Modrinth: ${e.message}`); }
  const installed = new Set((s.mods || []).map(m => m.id));
  send(res, 200, {
    kind, kinds, gameVersion, total: d.total_hits, offset,
    hits: d.hits.map(h => ({
      id: h.project_id, slug: h.slug, title: h.title, description: h.description, author: h.author,
      icon: h.icon_url || null, downloads: h.downloads, categories: h.display_categories || [],
      url: `https://modrinth.com/${h.project_type}/${h.slug}`, installed: installed.has(h.project_id),
    })),
  });
});
route('POST', '/api/servers/:id/mods', async (req, res, p) => {
  const s = getServer(p.id);
  const b = await readJson(req);
  const kinds = storeKinds(s);
  if (!kinds.includes(b.kind)) throw httpErr(400, 'This server can\'t use that kind of project');
  if (!/^[A-Za-z0-9]{8}$/.test(String(b.id || ''))) throw httpErr(400, 'Invalid project');
  // Look the project up ourselves rather than trusting the browser's copy.
  let proj;
  try { proj = await fetchJson(`${MODRINTH}/project/${b.id}`); } catch { throw httpErr(404, 'That project isn\'t on Modrinth'); }
  s.mods = (s.mods || []).filter(m => m.id !== proj.id);
  s.mods.push({ id: proj.id, slug: proj.slug, title: String(proj.title).slice(0, 80), icon: proj.icon_url || null, kind: b.kind, addedAt: new Date().toISOString() });
  await saveStore();
  send(res, 200, await publicServer(s));
});
route('DELETE', '/api/servers/:id/mods/:mid', async (req, res, p) => {
  const s = getServer(p.id);
  s.mods = (s.mods || []).filter(m => m.id !== p.mid);
  await saveStore();
  send(res, 200, await publicServer(s));
});

route('GET', '/api/servers/:id/map', async (req, res, p, url) => {
  const s = getServer(p.id);
  const kind = mapKind(s);
  if (kind !== 'bedrock') return send(res, 200, { kind });
  const t = getTracker(s);
  const since = +url.searchParams.get('since') || 0;
  const dim = (url.searchParams.get('dim') || 'overworld').replace(/[^a-z_]/g, '');
  const chunks = [];
  for (const [key, ch] of Object.entries(t.chunks)) {
    if (ch.at <= since) continue;
    const [d, x, z] = key.split(':');
    if (d !== dim) continue;
    chunks.push({ x: +x, z: +z, c: chunkPixels(ch) });
  }
  const fresh = Date.now() - t.playersAt < 30000;
  send(res, 200, { kind, now: Date.now(), chunks, players: fresh ? t.players : [], iconsReady: icons.status === 'ready', total: Object.keys(t.chunks).length });
});

route('GET', '/api/servers/:id/share', async (req, res, p) => send(res, 200, await shareStatus(getServer(p.id))));
route('POST', '/api/servers/:id/share', async (req, res, p) => {
  const s = getServer(p.id);
  const on = !!(await readJson(req)).on;
  if (on && mapKind(s) !== 'bluemap') throw httpErr(400, 'Only the BlueMap live map on Java servers can be shared');
  shareErrors.delete(s.id);
  s.mapShare = on;
  await saveStore();
  if (!on) { await stopShare(s); return send(res, 200, { on: false }); }
  if (!shareStarting.has(s.id)) {
    shareStarting.add(s.id);
    startShare(s).catch(e => { console.error(`[${s.id}] could not share the map:`, e.message); shareErrors.set(s.id, e.message); })
      .finally(() => shareStarting.delete(s.id));
  }
  send(res, 202, { on: true, state: 'starting' });
});

route('GET', '/api/servers/:id/players/:name/inventory', async (req, res, p) => {
  const s = getServer(p.id);
  const name = p.name.trim();
  if (!/^[\w .-]{1,32}$/.test(name)) throw httpErr(400, 'Invalid player name');
  send(res, 200, s.edition === 'java' ? await javaInventory(s, name) : await bedrockInventory(s, name));
});

// files
route('GET', '/api/servers/:id/files', async (req, res, p, url) => {
  const s = getServer(p.id);
  const dir = safePath(s, url.searchParams.get('path'));
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { entries = []; }
  const out = await Promise.all(entries.map(async e => {
    const st = await fsp.stat(path.join(dir, e.name)).catch(() => null);
    return { name: e.name, dir: e.isDirectory(), size: st ? st.size : 0, modified: st ? st.mtimeMs : 0 };
  }));
  out.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
  send(res, 200, out);
});
route('GET', '/api/servers/:id/file', async (req, res, p, url) => {
  const s = getServer(p.id);
  const file = safePath(s, url.searchParams.get('path'));
  if (url.searchParams.get('download') === '1') return sendFile(res, file, path.basename(file));
  const st = await fsp.stat(file).catch(() => null);
  if (!st || !st.isFile()) throw httpErr(404, 'File not found');
  if (st.size > 2 * 1024 * 1024) throw httpErr(413, 'File is too large to edit here; download it instead');
  const data = await fsp.readFile(file);
  if (data.subarray(0, 8000).includes(0)) throw httpErr(415, 'This is a binary file; download it instead');
  send(res, 200, { content: data.toString('utf8') });
});
route('PUT', '/api/servers/:id/file', async (req, res, p, url) => {
  const s = getServer(p.id);
  const file = safePath(s, url.searchParams.get('path'));
  if (file === serverDir(s)) throw httpErr(400, 'Bad path');
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.blockyard-upload';
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(tmp);
    req.pipe(out);
    out.on('finish', resolve);
    out.on('error', reject);
    req.on('error', reject);
  });
  await fsp.rename(tmp, file);
  diskCache.delete(s.id);
  send(res, 200, { ok: true });
});
route('DELETE', '/api/servers/:id/file', async (req, res, p, url) => {
  const s = getServer(p.id);
  const file = safePath(s, url.searchParams.get('path'));
  if (file === serverDir(s)) throw httpErr(400, 'Refusing to delete the server folder');
  await fsp.rm(file, { recursive: true, force: true });
  diskCache.delete(s.id);
  send(res, 200, { ok: true });
});
route('POST', '/api/servers/:id/mkdir', async (req, res, p, url) => {
  const s = getServer(p.id);
  await fsp.mkdir(safePath(s, url.searchParams.get('path')), { recursive: true });
  send(res, 200, { ok: true });
});

// backups
route('GET', '/api/servers/:id/backups', async (req, res, p) => {
  const s = getServer(p.id);
  let names = [];
  try { names = (await fsp.readdir(backupDir(s))).filter(n => n.endsWith('.tar.gz')); } catch { /* none yet */ }
  const list = await Promise.all(names.map(async n => {
    const st = await fsp.stat(path.join(backupDir(s), n));
    return { name: n, size: st.size, created: st.mtimeMs };
  }));
  list.sort((a, b) => b.created - a.created);
  send(res, 200, list);
});
route('POST', '/api/servers/:id/backups', async (req, res, p) => {
  const s = getServer(p.id);
  runBusy(s, 'backing-up', 'Creating backup…', () => makeBackup(s));
  send(res, 202, { ok: true });
});
route('GET', '/api/servers/:id/backups/:name', async (req, res, p) => {
  const s = getServer(p.id);
  await sendFile(res, backupPath(s, p.name), `${s.id}_${p.name}`);
});
route('DELETE', '/api/servers/:id/backups/:name', async (req, res, p) => {
  const s = getServer(p.id);
  await fsp.rm(backupPath(s, p.name), { force: true });
  send(res, 200, { ok: true });
});
route('POST', '/api/servers/:id/backups/:name/restore', async (req, res, p) => {
  const s = getServer(p.id);
  const file = backupPath(s, p.name);
  if (!fs.existsSync(file)) throw httpErr(404, 'Backup not found');
  runBusy(s, 'restoring', 'Restoring backup…', async () => {
    const info = await inspect(cname(s));
    const wasRunning = info && info.State.Running;
    busy.set(s.id, { state: 'restoring', message: 'Stopping server…' });
    await stopServer(s);
    busy.set(s.id, { state: 'restoring', message: 'Saving a safety backup of the current world…' });
    await makeBackup(s, 'before-restore');
    busy.set(s.id, { state: 'restoring', message: 'Restoring files…' });
    const dir = serverDir(s);
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      if (backupInclude(e)) await fsp.rm(path.join(dir, e.name), { recursive: true, force: true });
    }
    await untar(file, dir);
    diskCache.delete(s.id);
    if (wasRunning) { busy.set(s.id, { state: 'restoring', message: 'Starting server…' }); await startServer(s); }
  });
  send(res, 202, { ok: true });
});

// ---------------------------------------------------------------- boot
async function main() {
  await fsp.mkdir(SERVERS_DIR, { recursive: true });
  await fsp.mkdir(BACKUPS_DIR, { recursive: true });
  loadStore();
  await findIcons();
  const migrated = migrateLegacyPorts();
  if (ensureUdpRanges() || migrated) await saveStore();
  hostCpu().catch(() => {});
  hostAddrsReady = Promise.all([detectHostAddrs(), detectPublicIp()]);
  // If the public address changes, tell Geyser on running crossplay servers.
  setInterval(async () => {
    const before = hostAddrs.public;
    if (!(await detectPublicIp()) || hostAddrs.public === before) return;
    console.log(`Public address is now ${hostAddrs.public}`);
    for (const s of store.servers) {
      if (!(s.edition === 'java' && s.crossplay && s.bedrockPort)) continue;
      const info = await inspect(cname(s)).catch(() => null);
      if (!info || !info.State.Running) continue;
      const { changed } = await patchGeyserConfig(s).catch(() => ({}));
      if (changed) await rconOrCli(s, 'geyser', 'reload').catch(() => {});
    }
  }, 30 * 60 * 1000);
  networkReady = ensureNetwork().catch(e => console.error('Could not set up the Blockyard network:', e.message));
  // Shared maps restart by themselves (unless-stopped); bring back any whose container is gone.
  for (const s of store.servers) {
    if (!s.mapShare) continue;
    inspect(shareName(s)).then(info => {
      if (info && info.Config.Labels && info.Config.Labels['blockyard.share-rev'] === SHARE_REV) return;
      shareStarting.add(s.id);
      return startShare(s).catch(e => shareErrors.set(s.id, e.message)).finally(() => shareStarting.delete(s.id));
    }).catch(() => {});
  }
  setInterval(() => {
    for (const s of store.servers) if (s.edition === 'bedrock') runTracker(s).catch(() => {});
    saveMaps().catch(e => console.error('Saving maps failed:', e.message));
  }, 5000);
  http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/mc/asset/') && req.method === 'GET') return await serveAsset(decodeURIComponent(url.pathname.slice('/api/mc/asset/'.length)), res);
      const lm = /^\/api\/servers\/([^/]+)\/livemap(\/.*)?$/.exec(url.pathname);
      if (lm && req.method === 'GET') {
        const s = getServer(decodeURIComponent(lm[1]));
        if (!lm[2]) { res.writeHead(302, { Location: `${url.pathname}/` }); return res.end(); }
        return proxyLivemap(s, lm[2].slice(1), url, req, res);
      }
      if (url.pathname.startsWith('/api/')) {
        for (const r of routes) {
          if (r.method !== req.method) continue;
          const m = r.re.exec(url.pathname);
          if (!m) continue;
          const params = {};
          r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
          return await r.fn(req, res, params, url);
        }
        throw httpErr(404, 'Not found');
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw httpErr(405, 'Method not allowed');
      await serveStatic(url.pathname, res);
    } catch (e) {
      if (!e.status) console.error(e);
      if (!res.headersSent) send(res, e.status || 500, { error: e.message });
      else res.end();
    }
  }).listen(PORT, () => console.log(`Blockyard panel listening on :${PORT}`));
}
main().catch(e => { console.error(e); process.exit(1); });
