'use strict';

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// MOTD rendering: turns "§a§lHello §bWorld" into coloured spans.
// ---------------------------------------------------------------------------
const MC_COLORS = {
  0: '#000000', 1: '#0000aa', 2: '#00aa00', 3: '#00aaaa', 4: '#aa0000', 5: '#aa00aa',
  6: '#ffaa00', 7: '#aaaaaa', 8: '#555555', 9: '#5555ff', a: '#55ff55', b: '#55ffff',
  c: '#ff5555', d: '#ff55ff', e: '#ffff55', f: '#ffffff',
};

function renderMotd(text, target) {
  target.textContent = '';
  let style = {};
  let buffer = '';

  const flush = () => {
    if (!buffer) return;
    const span = document.createElement('span');
    span.textContent = buffer;
    if (style.color) span.style.color = style.color;
    const cls = [];
    if (style.bold) cls.push('b');
    if (style.italic) cls.push('i');
    if (style.underline) cls.push('u');
    if (style.strike) cls.push('s');
    if (cls.length) span.className = cls.join(' ');
    target.appendChild(span);
    buffer = '';
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '§' && i + 1 < text.length) {
      const code = text[i + 1].toLowerCase();
      // Hex colour from JSON components: §#rrggbb
      if (code === '#' && /^[0-9a-f]{6}$/i.test(text.slice(i + 2, i + 8))) {
        flush();
        style = { color: '#' + text.slice(i + 2, i + 8) };
        i += 7;
        continue;
      }
      flush();
      if (MC_COLORS[code]) style = { color: MC_COLORS[code] }; // colour resets formatting
      else if (code === 'l') style.bold = true;
      else if (code === 'o') style.italic = true;
      else if (code === 'n') style.underline = true;
      else if (code === 'm') style.strike = true;
      else if (code === 'r') style = {};
      // §k (obfuscated) is ignored
      i++;
      continue;
    }
    buffer += ch;
  }
  flush();
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------
let siteConfig = null;

async function loadStatus() {
  let s;
  try {
    s = await (await fetch('api/status')).json();
  } catch {
    return;
  }

  const badge = $('state-badge');
  badge.classList.toggle('online', s.online);
  badge.classList.toggle('offline', !s.online);
  $('state-text').textContent = s.online ? 'Online' : 'Offline';

  if (s.motd) renderMotd(s.motd, $('motd'));
  else $('motd').textContent = s.online ? '' : 'Server is offline';

  const vb = $('version-badge');
  if (s.motdVersion) {
    vb.textContent = s.motdVersion.label;
    vb.hidden = false;
  } else {
    vb.hidden = true;
  }

  $('address').textContent = s.address;
  $('players').textContent = s.online ? `${s.players.online} / ${s.players.max}` : '—';
  $('server-version').textContent = s.online && s.serverVersion ? s.serverVersion : '—';
  $('latency').textContent = s.online ? `${s.latency} ms` : '—';

  const fav = $('favicon');
  if (s.favicon) { fav.src = s.favicon; fav.hidden = false; } else fav.hidden = true;

  const pl = $('player-list');
  pl.textContent = '';
  if (s.online && s.players.sample.length) {
    for (const name of s.players.sample) {
      const tag = document.createElement('span');
      const img = document.createElement('img');
      img.src = `https://mc-heads.net/avatar/${encodeURIComponent(name)}/16`;
      img.alt = '';
      img.loading = 'lazy';
      img.onerror = () => img.remove();
      tag.append(img, document.createTextNode(name));
      pl.appendChild(tag);
    }
    pl.hidden = false;
  } else {
    pl.hidden = true;
  }

  $('checked-at').textContent = 'Last checked ' + new Date(s.checkedAt).toLocaleTimeString();
}

$('address').addEventListener('click', async () => {
  const btn = $('address');
  try {
    await navigator.clipboard.writeText(btn.textContent);
    const old = btn.textContent;
    btn.textContent = 'Copied!';
    setTimeout(() => { btn.textContent = old; }, 1200);
  } catch { /* clipboard not available on http */ }
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

function cell(text) {
  const td = document.createElement('td');
  if (text instanceof Node) td.appendChild(text); else td.textContent = text;
  return td;
}

// ---------------------------------------------------------------------------
// Public downloads
// ---------------------------------------------------------------------------
async function loadDownloads() {
  const publicFolders = siteConfig.folders.filter((f) => f.public);
  const wrap = $('downloads');
  wrap.textContent = '';
  let any = false;

  for (const folder of publicFolders) {
    const files = await (await fetch(`api/public/${folder.name}`)).json();
    if (!files.length) continue;
    any = true;
    const table = document.createElement('table');
    table.className = 'files';
    const tbody = document.createElement('tbody');
    for (const f of files) {
      const a = document.createElement('a');
      a.href = `download/${encodeURIComponent(folder.name)}/${encodeURIComponent(f.name)}`;
      a.textContent = f.name;
      const tr = document.createElement('tr');
      tr.append(cell(a), cell(formatSize(f.size)));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    if (publicFolders.length > 1) {
      const h = document.createElement('h3');
      h.textContent = folder.name;
      wrap.appendChild(h);
    }
    wrap.appendChild(table);
  }
  $('downloads-card').hidden = !any;
}

// ---------------------------------------------------------------------------
// Admin: login, upload, list, delete
// ---------------------------------------------------------------------------
let token = sessionStorage.getItem('token') || '';
let currentFolder = null;

function authHeaders() {
  return { Authorization: 'Bearer ' + token };
}

function showAdmin(loggedIn) {
  $('login-form').hidden = loggedIn;
  $('admin').hidden = !loggedIn;
  if (loggedIn) loadFiles();
}

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').textContent = '';
  const res = await fetch('api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: $('password').value }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    $('login-error').textContent = body.error || 'Login failed';
    return;
  }
  token = body.token;
  sessionStorage.setItem('token', token);
  $('password').value = '';
  showAdmin(true);
});

$('logout').addEventListener('click', () => {
  token = '';
  sessionStorage.removeItem('token');
  showAdmin(false);
});

function buildTabs() {
  const tabs = $('folder-tabs');
  tabs.textContent = '';
  for (const f of siteConfig.folders) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = f.name + (f.public ? ' (public)' : '');
    b.onclick = () => { currentFolder = f.name; buildTabs(); loadFiles(); };
    if (f.name === currentFolder) b.className = 'active';
    tabs.appendChild(b);
  }
}

async function loadFiles() {
  const res = await fetch(`api/files/${currentFolder}`, { headers: authHeaders() });
  if (res.status === 401) {
    token = '';
    sessionStorage.removeItem('token');
    showAdmin(false);
    return;
  }
  const files = await res.json();
  const tbody = $('file-list');
  tbody.textContent = '';
  if (!files.length) {
    const tr = document.createElement('tr');
    const td = cell('No files yet');
    td.colSpan = 4;
    td.className = 'muted';
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
  for (const f of files) {
    const del = document.createElement('button');
    del.className = 'danger';
    del.textContent = 'Delete';
    del.onclick = async () => {
      if (!confirm(`Delete ${f.name} from ${currentFolder}?`)) return;
      await fetch(`api/files/${currentFolder}/${encodeURIComponent(f.name)}`, {
        method: 'DELETE', headers: authHeaders(),
      });
      loadFiles();
      loadDownloads();
    };
    const tr = document.createElement('tr');
    tr.append(
      cell(f.name),
      cell(formatSize(f.size)),
      cell(new Date(f.modified).toLocaleString()),
      cell(del),
    );
    tbody.appendChild(tr);
  }
}

function uploadFiles(fileList) {
  if (!fileList.length) return;
  const form = new FormData();
  for (const f of fileList) form.append('files', f);

  const xhr = new XMLHttpRequest();
  xhr.open('POST', `api/files/${currentFolder}`);
  xhr.setRequestHeader('Authorization', 'Bearer ' + token);
  $('progress').hidden = false;
  $('progress-bar').style.width = '0';
  $('upload-msg').textContent = `Uploading ${fileList.length} file(s)…`;

  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) $('progress-bar').style.width = (e.loaded / e.total * 100) + '%';
  };
  xhr.onload = () => {
    $('progress').hidden = true;
    let body = {};
    try { body = JSON.parse(xhr.responseText); } catch { /* ignore */ }
    if (xhr.status === 200) {
      $('upload-msg').textContent = `Uploaded: ${body.saved.join(', ')}`;
    } else {
      $('upload-msg').textContent = 'Upload failed: ' + (body.error || xhr.status);
    }
    loadFiles();
    loadDownloads();
  };
  xhr.onerror = () => {
    $('progress').hidden = true;
    $('upload-msg').textContent = 'Upload failed: network error';
  };
  xhr.send(form);
}

const dz = $('dropzone');
dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('over'); });
dz.addEventListener('dragleave', () => dz.classList.remove('over'));
dz.addEventListener('drop', (e) => {
  e.preventDefault();
  dz.classList.remove('over');
  uploadFiles(e.dataTransfer.files);
});
$('file-input').addEventListener('change', (e) => {
  uploadFiles(e.target.files);
  e.target.value = '';
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
(async function init() {
  siteConfig = await (await fetch('api/config')).json();
  document.title = siteConfig.title;
  $('site-title').textContent = siteConfig.title;
  $('address').textContent = siteConfig.address;
  $('upload-hint').textContent =
    `Allowed: ${siteConfig.allowedExtensions.join(' ')} · max ${siteConfig.maxUploadMb} MB each`;

  if (siteConfig.uploadsEnabled && siteConfig.folders.length) {
    currentFolder = siteConfig.folders[0].name;
    buildTabs();
    $('admin-card').hidden = false;
    showAdmin(Boolean(token));
  }

  loadStatus();
  loadDownloads();
  setInterval(loadStatus, 30000);
})();
