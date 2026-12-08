'use strict';

const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const net = require('net');
const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------------------
// Configuration (all via environment variables)
// ---------------------------------------------------------------------------
const config = {
  port: parseInt(process.env.PORT || '8080', 10),
  mcHost: process.env.MC_HOST || 'localhost',
  mcPort: parseInt(process.env.MC_PORT || '25565', 10),
  // Address shown to visitors ("join at ..."). Defaults to MC_HOST.
  publicAddress: process.env.MC_PUBLIC_ADDRESS || '',
  siteTitle: process.env.SITE_TITLE || 'Minecraft Server',
  // Fallback MOTD if the server is offline (so the page still shows the version).
  fallbackMotd: process.env.MC_MOTD || '',
  uploadPassword: process.env.UPLOAD_PASSWORD || '',
  maxUploadMb: parseInt(process.env.MAX_UPLOAD_MB || '200', 10),
  allowedExtensions: (process.env.ALLOWED_EXTENSIONS || '.jar,.zip,.mrpack,.json,.yml,.yaml,.toml,.properties,.txt,.cfg,.conf')
    .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
  // Format: name:/container/path[:public], comma separated.
  // "public" folders are listed on the front page with download links for everyone.
  uploadDirs: process.env.UPLOAD_DIRS || 'plugins:/data/plugins,mods:/data/mods,downloads:/data/downloads:public',
  statusCacheSeconds: parseInt(process.env.STATUS_CACHE_SECONDS || '15', 10),
};

if (!config.publicAddress) {
  config.publicAddress = config.mcPort === 25565 ? config.mcHost : `${config.mcHost}:${config.mcPort}`;
}

const folders = config.uploadDirs.split(',').map((entry) => {
  const parts = entry.trim().split(':');
  const name = parts[0];
  const dir = parts[1];
  const isPublic = parts[2] === 'public';
  if (!name || !dir || !/^[a-z0-9_-]+$/i.test(name)) {
    throw new Error(`Invalid UPLOAD_DIRS entry: "${entry}"`);
  }
  return { name, dir: path.resolve(dir), public: isPublic };
});
const folderByName = Object.fromEntries(folders.map((f) => [f.name, f]));

for (const f of folders) {
  try {
    fs.mkdirSync(f.dir, { recursive: true });
  } catch (err) {
    console.warn(`Could not create folder ${f.dir}: ${err.message}`);
  }
}

if (!config.uploadPassword) {
  console.warn('UPLOAD_PASSWORD is not set: uploads are DISABLED.');
}

// ---------------------------------------------------------------------------
// Minecraft Server List Ping (Java Edition, 1.7+)
// https://minecraft.wiki/w/Java_Edition_protocol/Server_List_Ping
// ---------------------------------------------------------------------------
function writeVarInt(value) {
  const bytes = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    bytes.push(b);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function readVarInt(buf, offset) {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (true) {
    if (pos >= buf.length) return null; // need more data
    const b = buf[pos++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
    if (shift > 35) throw new Error('VarInt too big');
  }
  return { value: result, size: pos - offset };
}

function packet(id, payload) {
  const body = Buffer.concat([writeVarInt(id), payload]);
  return Buffer.concat([writeVarInt(body.length), body]);
}

function mcString(str) {
  const b = Buffer.from(str, 'utf8');
  return Buffer.concat([writeVarInt(b.length), b]);
}

function pingServer(host, port, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let data = Buffer.alloc(0);
    let start = 0;
    let done = false;

    const finish = (err, result) => {
      if (done) return;
      done = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(result);
    };

    socket.setTimeout(timeoutMs, () => finish(new Error('timeout')));
    socket.on('error', (err) => finish(err));

    socket.on('connect', () => {
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(port);
      const handshake = packet(0x00, Buffer.concat([
        writeVarInt(-1), // protocol -1 = "any version"
        mcString(host),
        portBuf,
        writeVarInt(1), // next state: status
      ]));
      start = Date.now();
      socket.write(handshake);
      socket.write(packet(0x00, Buffer.alloc(0))); // status request
    });

    socket.on('data', (chunk) => {
      data = Buffer.concat([data, chunk]);
      try {
        const len = readVarInt(data, 0);
        if (!len) return;
        if (data.length < len.size + len.value) return; // wait for full packet
        let off = len.size;
        const id = readVarInt(data, off);
        off += id.size;
        if (id.value !== 0x00) return finish(new Error('unexpected packet id'));
        const strLen = readVarInt(data, off);
        off += strLen.size;
        const json = data.slice(off, off + strLen.value).toString('utf8');
        finish(null, { status: JSON.parse(json), latency: Date.now() - start });
      } catch (err) {
        finish(err);
      }
    });
  });
}

// Convert a chat component (JSON text) into a legacy §-coded string so the
// front end only needs one renderer.
const COLOR_CODES = {
  black: '0', dark_blue: '1', dark_green: '2', dark_aqua: '3', dark_red: '4',
  dark_purple: '5', gold: '6', gray: '7', dark_gray: '8', blue: '9', green: 'a',
  aqua: 'b', red: 'c', light_purple: 'd', yellow: 'e', white: 'f',
};

function componentToLegacy(comp, inherited = {}) {
  if (comp == null) return '';
  if (typeof comp === 'string') return comp;
  if (Array.isArray(comp)) return comp.map((c) => componentToLegacy(c, inherited)).join('');
  const style = { ...inherited };
  for (const k of ['color', 'bold', 'italic', 'underlined', 'strikethrough', 'obfuscated']) {
    if (comp[k] !== undefined) style[k] = comp[k];
  }
  let prefix = '§r';
  if (style.color) {
    if (COLOR_CODES[style.color]) prefix += '§' + COLOR_CODES[style.color];
    else if (/^#[0-9a-f]{6}$/i.test(style.color)) prefix += '§#' + style.color.slice(1);
  }
  if (style.bold) prefix += '§l';
  if (style.italic) prefix += '§o';
  if (style.underlined) prefix += '§n';
  if (style.strikethrough) prefix += '§m';
  if (style.obfuscated) prefix += '§k';
  let out = (comp.text || comp.translate || '') ? prefix + (comp.text || comp.translate || '') : '';
  if (Array.isArray(comp.extra)) out += comp.extra.map((c) => componentToLegacy(c, style)).join('');
  return out;
}

const stripCodes = (s) => s.replace(/§#[0-9a-f]{6}/gi, '').replace(/§./g, '');

// Pull "PaperMC 1.21.11" (software + version) out of the MOTD text.
function versionFromMotd(motd) {
  const plain = stripCodes(motd);
  const m = plain.match(/([A-Za-z][A-Za-z0-9]*)?\s*(\d+\.\d+(?:\.\d+)?)/);
  if (!m) return null;
  return {
    software: m[1] || null,
    version: m[2],
    label: (m[1] ? `${m[1]} ` : '') + m[2],
  };
}

let statusCache = { at: 0, value: null };

async function getStatus() {
  const now = Date.now();
  if (statusCache.value && now - statusCache.at < config.statusCacheSeconds * 1000) {
    return statusCache.value;
  }
  let value;
  try {
    const { status, latency } = await pingServer(config.mcHost, config.mcPort);
    const motd = componentToLegacy(status.description);
    value = {
      online: true,
      motd,
      motdVersion: versionFromMotd(motd),
      serverVersion: status.version ? status.version.name : null,
      protocol: status.version ? status.version.protocol : null,
      players: {
        online: status.players ? status.players.online : 0,
        max: status.players ? status.players.max : 0,
        sample: status.players && Array.isArray(status.players.sample)
          ? status.players.sample.map((p) => p.name).filter((n) => n && !n.includes('§'))
          : [],
      },
      favicon: typeof status.favicon === 'string' && status.favicon.startsWith('data:image/png;base64,')
        ? status.favicon : null,
      latency,
    };
  } catch (err) {
    const motd = config.fallbackMotd;
    value = {
      online: false,
      error: err.code || err.message,
      motd,
      motdVersion: motd ? versionFromMotd(motd) : null,
    };
  }
  value.address = config.publicAddress;
  value.checkedAt = new Date().toISOString();
  statusCache = { at: now, value };
  return value;
}

// ---------------------------------------------------------------------------
// Auth for uploads: password -> signed token (HMAC), kept by the browser.
// ---------------------------------------------------------------------------
const tokenSecret = crypto.createHash('sha256').update('mcsite:' + config.uploadPassword).digest();
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

function makeToken() {
  const exp = Date.now() + TOKEN_TTL_MS;
  const sig = crypto.createHmac('sha256', tokenSecret).update(String(exp)).digest('hex');
  return `${exp}.${sig}`;
}

function validToken(token) {
  if (!config.uploadPassword || typeof token !== 'string') return false;
  const [exp, sig] = token.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const expected = crypto.createHmac('sha256', tokenSecret).update(exp).digest('hex');
  return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

function passwordMatches(input) {
  if (!config.uploadPassword || typeof input !== 'string') return false;
  const a = crypto.createHash('sha256').update(input).digest();
  const b = crypto.createHash('sha256').update(config.uploadPassword).digest();
  return crypto.timingSafeEqual(a, b);
}

// Very small brute-force guard: max 10 failed logins per IP per 15 minutes.
const failedLogins = new Map();
function tooManyAttempts(ip) {
  const entry = failedLogins.get(ip);
  if (!entry) return false;
  if (Date.now() - entry.first > 15 * 60 * 1000) {
    failedLogins.delete(ip);
    return false;
  }
  return entry.count >= 10;
}
function recordFailure(ip) {
  const entry = failedLogins.get(ip);
  if (!entry || Date.now() - entry.first > 15 * 60 * 1000) failedLogins.set(ip, { first: Date.now(), count: 1 });
  else entry.count++;
}

function requireAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!validToken(token)) return res.status(401).json({ error: 'Not logged in' });
  next();
}

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------
function safeFileName(name) {
  // multer gives latin1-decoded names; re-decode as UTF-8.
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  const base = path.basename(decoded).replace(/[^\w.\-+() ]/g, '_').trim();
  if (!base || base.startsWith('.')) return null;
  return base;
}

function listFolder(folder) {
  let entries;
  try {
    entries = fs.readdirSync(folder.dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && !e.name.startsWith('.'))
    .map((e) => {
      const st = fs.statSync(path.join(folder.dir, e.name));
      return { name: e.name, size: st.size, modified: st.mtime.toISOString() };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function resolveInFolder(folder, name) {
  const clean = path.basename(name);
  const full = path.join(folder.dir, clean);
  if (path.dirname(full) !== folder.dir) return null;
  return full;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const folder = folderByName[req.params.folder];
      if (!folder) return cb(new Error('Unknown folder'));
      cb(null, folder.dir);
    },
    filename: (req, file, cb) => {
      const name = safeFileName(file.originalname);
      if (!name) return cb(new Error('Invalid file name'));
      // Write to a temp name first, renamed after a successful upload.
      cb(null, `.uploading-${crypto.randomBytes(6).toString('hex')}-${name}`);
    },
  }),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 20 },
  fileFilter: (req, file, cb) => {
    const name = safeFileName(file.originalname);
    const ext = name ? path.extname(name).toLowerCase() : '';
    if (!config.allowedExtensions.includes(ext)) {
      return cb(new Error(`File type not allowed: ${ext || '(none)'}`));
    }
    cb(null, true);
  },
});

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '10kb' }));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html' }));

app.get('/api/config', (req, res) => {
  res.json({
    title: config.siteTitle,
    address: config.publicAddress,
    uploadsEnabled: Boolean(config.uploadPassword),
    maxUploadMb: config.maxUploadMb,
    allowedExtensions: config.allowedExtensions,
    folders: folders.map((f) => ({ name: f.name, public: f.public })),
  });
});

app.get('/api/status', async (req, res) => {
  res.json(await getStatus());
});

// Public folders: anyone can list and download.
app.get('/api/public/:folder', (req, res) => {
  const folder = folderByName[req.params.folder];
  if (!folder || !folder.public) return res.status(404).json({ error: 'Not found' });
  res.json(listFolder(folder));
});

app.get('/download/:folder/:name', (req, res) => {
  const folder = folderByName[req.params.folder];
  if (!folder || !folder.public) return res.status(404).send('Not found');
  const full = resolveInFolder(folder, req.params.name);
  if (!full || !fs.existsSync(full)) return res.status(404).send('Not found');
  res.download(full);
});

app.post('/api/login', (req, res) => {
  const ip = req.ip;
  if (!config.uploadPassword) return res.status(403).json({ error: 'Uploads are disabled' });
  if (tooManyAttempts(ip)) return res.status(429).json({ error: 'Too many attempts, try again later' });
  if (!passwordMatches(req.body && req.body.password)) {
    recordFailure(ip);
    return res.status(401).json({ error: 'Wrong password' });
  }
  failedLogins.delete(ip);
  res.json({ token: makeToken() });
});

app.get('/api/files/:folder', requireAuth, (req, res) => {
  const folder = folderByName[req.params.folder];
  if (!folder) return res.status(404).json({ error: 'Unknown folder' });
  res.json(listFolder(folder));
});

app.post('/api/files/:folder', requireAuth, (req, res) => {
  if (!folderByName[req.params.folder]) return res.status(404).json({ error: 'Unknown folder' });
  upload.array('files')(req, res, (err) => {
    const files = req.files || [];
    if (err) {
      for (const f of files) fs.rm(f.path, { force: true }, () => {});
      return res.status(400).json({ error: err.message });
    }
    const folder = folderByName[req.params.folder];
    const saved = [];
    for (const f of files) {
      const finalName = safeFileName(f.originalname);
      fs.renameSync(f.path, path.join(folder.dir, finalName));
      saved.push(finalName);
    }
    console.log(`Uploaded to ${folder.name}: ${saved.join(', ')} (from ${req.ip})`);
    res.json({ saved });
  });
});

app.delete('/api/files/:folder/:name', requireAuth, (req, res) => {
  const folder = folderByName[req.params.folder];
  if (!folder) return res.status(404).json({ error: 'Unknown folder' });
  const full = resolveInFolder(folder, req.params.name);
  if (!full || !fs.existsSync(full)) return res.status(404).json({ error: 'File not found' });
  fs.unlinkSync(full);
  console.log(`Deleted from ${folder.name}: ${path.basename(full)} (from ${req.ip})`);
  res.json({ deleted: path.basename(full) });
});

// Clean up half-finished uploads left from a crash.
for (const f of folders) {
  try {
    for (const name of fs.readdirSync(f.dir)) {
      if (name.startsWith('.uploading-')) fs.rmSync(path.join(f.dir, name), { force: true });
    }
  } catch { /* folder may not exist */ }
}

app.listen(config.port, () => {
  console.log(`Site running on port ${config.port}, watching ${config.mcHost}:${config.mcPort}`);
  console.log(`Folders: ${folders.map((f) => `${f.name} -> ${f.dir}${f.public ? ' (public)' : ''}`).join(', ')}`);
});
