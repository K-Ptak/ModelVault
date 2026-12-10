#!/usr/bin/env node
// ModelVault – wersja serwerowa (self-hosting, np. homelab). Ten sam rdzeń co aplikacja desktopowa,
// interfejs w przeglądarce, konta dla kilku osób. Serwer niczego nie wymusza poza logowaniem:
// dostęp sieciowy (VPN, firewall, reverse proxy, HTTPS) zostaje w rękach administratora.
'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');
const { createBackend } = require('../core/backend');
const { Users } = require('./users');
const split = require('./settings-split');

const pkg = require('../package.json');
const RENDERER = path.join(__dirname, '..', 'renderer');
const PUBLIC = path.join(__dirname, 'public');

// ---------- konfiguracja (zmienne środowiskowe) ----------
function config(env = process.env) {
  const listSep = process.platform === 'win32' ? /[;,]/ : /[:;,]/;
  const DATA = path.resolve(env.MV_DATA || path.join(process.cwd(), 'data'));
  const roots = String(env.MV_LIBRARY_ROOTS || env.MV_LIBRARY || '/library').split(listSep).map((s) => s.trim()).filter(Boolean).map((p) => path.resolve(p));
  return {
    DATA,
    ROOTS: roots,
    INBOX: path.resolve(env.MV_INBOX || path.join(DATA, 'inbox')),
    PORT: Number(env.PORT || env.MV_PORT || 8080),
    HOST: env.HOST || env.MV_HOST || '0.0.0.0',
    TLS_CERT: env.TLS_CERT || env.MV_TLS_CERT || '',
    TLS_KEY: env.TLS_KEY || env.MV_TLS_KEY || '',
    MAX_UPLOAD: Number(env.MV_MAX_UPLOAD_MB || 1024) * 1048576,
    ADMIN_USER: env.MV_ADMIN_USER || '',
    ADMIN_PASSWORD: env.MV_ADMIN_PASSWORD || '',
  };
}

/** Czy ścieżka leży w jednym z dozwolonych folderów (lub jest nim). */
function insideAny(p, roots) {
  const abs = path.resolve(p);
  return roots.some((r) => { const rel = path.relative(r, abs); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
};

// Kanały, które w przeglądarce nie mają sensu albo dawałyby dostęp do dowolnych plików serwera.
const BLOCKED = new Set(['lib:choose', 'shell:open', 'shell:reveal', 'shell:openRoot', 'clipboard:write', 'file:save', 'file:read', 'image:pickFor',
  'backup:export', 'backup:import', 'backup:openDir', 'slicers:pick', 'slicers:open', 'inbox:pickFolder', 'files:import']);

// Slicery w przeglądarce: otwieranie przez link protokołu (aplikacja slicera pobiera plik z serwera) albo zwykłe pobranie.
const WEB_SLICERS = [
  { id: 'bambu', name: 'Bambu Studio', path: 'web:bambu' },
  { id: 'orca', name: 'OrcaSlicer', path: 'web:orca' },
  { id: 'prusa', name: 'PrusaSlicer', path: 'web:prusa' },
];
function webSlicers(cur) {
  const old = (cur && Array.isArray(cur.list) ? cur.list : []);
  const list = WEB_SLICERS.map((s) => { const o = old.find((x) => x.id === s.id); return { ...s, enabled: o ? o.enabled !== false : true, available: true, custom: false }; });
  const def = cur && (cur.default === 'system' || list.some((x) => x.id === cur.default && x.enabled)) ? cur.default : 'system';
  return { list, default: def };
}

async function createServer(opts = {}) {
  const C = { ...config(), ...opts };
  await fsp.mkdir(C.DATA, { recursive: true });
  await fsp.mkdir(C.INBOX, { recursive: true }).catch(() => {});
  const users = new Users(C.DATA);
  const als = new AsyncLocalStorage();
  const ctx = () => als.getStore() || {};
  const clients = new Set(); // połączenia SSE: { res, userId }

  function broadcast(ch, data, filter = () => true) {
    const line = `event: ${ch}\ndata: ${JSON.stringify(data === undefined ? null : data)}\n\n`;
    for (const c of clients) if (filter(c)) { try { c.res.write(line); } catch {} }
  }

  // „Kosz” na serwerze: usunięte elementy lądują w <dane>/trash/<data>/, skąd administrator może je odzyskać.
  async function trashItem(abs) {
    const d = new Date(), z = (n) => String(n).padStart(2, '0');
    const dir = path.join(C.DATA, 'trash', `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`);
    await fsp.mkdir(dir, { recursive: true });
    let dst = path.join(dir, path.basename(abs));
    for (let i = 2; fs.existsSync(dst); i++) dst = path.join(dir, `${path.basename(abs)} (${i})`);
    try { await fsp.rename(abs, dst); } catch (e) {
      if (e.code !== 'EXDEV') throw e;
      await fsp.cp(abs, dst, { recursive: true }); await fsp.rm(abs, { recursive: true, force: true });
    }
  }

  const B = createBackend({
    app: { getPath: (n) => (n === 'downloads' ? C.INBOX : C.DATA), getVersion: () => pkg.version, isPackaged: true },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
    shell: { openPath: async () => 'not available', showItemInFolder() {}, trashItem, openExternal: async () => {} },
    clipboard: { writeText() {} },
    win: () => null,
    emit: (ch, data) => broadcast(ch, data),
    lang: () => ctx().lang,
    backupExtra: () => ({ prefs: users.allPrefs() }),
    restoreExtra: (data) => {
      const p = data.extra && data.extra.prefs;
      if (p && typeof p === 'object') { for (const [id, v] of Object.entries(p)) if (users.byId(id) && v && typeof v === 'object') users.setPrefs(id, split.pickUser(v)); }
      else if (ctx().user && data.settings) users.setPrefs(ctx().user.id, { ...users.prefs(ctx().user.id), ...split.pickUser(data.settings) }); // kopia z wersji desktopowej
    },
  });
  B.loadConfig();
  B.loadSettings();
  const allowedRoots = () => [...C.ROOTS, C.INBOX];
  if (!B.settings.inbox.folders || !B.settings.inbox.folders.every((f) => insideAny(f, allowedRoots()))) { B.settings.inbox.folders = [C.INBOX]; B.saveSettings(); }
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  const startRoot = B.config.root && isDir(B.config.root) && insideAny(B.config.root, C.ROOTS) ? B.config.root : C.ROOTS.find(isDir);
  if (B.config.recent) { B.config.recent = B.config.recent.filter((p) => insideAny(p, C.ROOTS)); }
  if (startRoot) await B.setRoot(startRoot); else B.startInbox();
  const backupTimer = setInterval(() => B.maybeAutoBackup(), 3600 * 1000); backupTimer.unref();
  setTimeout(() => B.maybeAutoBackup(), 60 * 1000).unref();

  // pierwszy administrator ze zmiennych środowiskowych (np. docker-compose)
  if (!users.count && C.ADMIN_USER && C.ADMIN_PASSWORD) {
    try { users.create({ username: C.ADMIN_USER, password: C.ADMIN_PASSWORD }); console.log(`[ModelVault] utworzono konto ${C.ADMIN_USER}`); } catch (e) { console.warn('[ModelVault] konto z MV_ADMIN_USER:', e.message); }
  }

  // ---------- ustawienia: wspólne + prywatne ----------
  const viewOf = (uid) => split.viewFor(B.settings, users.prefs(uid), B.DEFAULT_SETTINGS);
  function setSettingsFor(uid, payload) {
    const changes = payload && payload.changes;
    if (!changes || typeof changes !== 'object') throw new Error('bad request');
    // śledzone foldery skrzynki tylko w dozwolonych miejscach serwera
    if (changes.inbox && changes.inbox.next && Array.isArray(changes.inbox.next.folders)) changes.inbox.next.folders = changes.inbox.next.folders.filter((f) => typeof f === 'string' && path.isAbsolute(f) && insideAny(f, allowedRoots()));
    delete changes.version;
    const before = { processed: B.settings.inbox.processed, last: B.settings.backup.last };
    const shared = split.applyChanges(B.settings, changes, (k) => !split.isUserKey(k) && Object.prototype.hasOwnProperty.call(B.DEFAULT_SETTINGS, k));
    B.settings.inbox.processed = before.processed; B.settings.backup.last = before.last; // prowadzone przez serwer
    if (shared.length) B.saveSettings();
    const mine = split.pickUser(viewOf(uid));
    const own = split.applyChanges(mine, changes, split.isUserKey);
    if (own.length) users.setPrefs(uid, mine);
    if (shared.length) broadcast('settings:changed', { by: uid, keys: shared });
    if (own.length) broadcast('settings:changed', { by: uid, keys: own }, (c) => c.userId === uid);
    return viewOf(uid);
  }

  // ---------- jednorazowe linki (slicer pobiera plik bez ciasteczka) i wydruk PDF ----------
  const tokens = new Map(); // token -> { kind, rel|html, exp }
  const fails = new Map(); // ip -> { n, until } – proste spowolnienie zgadywania haseł
  const newToken = (v, ttl) => { const t = crypto.randomBytes(24).toString('base64url'); tokens.set(t, { ...v, exp: Date.now() + ttl }); return t; };
  const takeToken = (t, kind) => { const v = tokens.get(t); if (!v || v.kind !== kind || v.exp < Date.now()) { tokens.delete(t); return null; } return v; };
  setInterval(() => { const n = Date.now(); for (const [t, v] of tokens) if (v.exp < n) tokens.delete(t); for (const [ip, f] of fails) if (f.until < n) fails.delete(ip); }, 60000).unref();

  const overrides = {
    'settings:get': () => viewOf(ctx().user.id),
    'settings:set': (payload) => setSettingsFor(ctx().user.id, payload),
    'backup:restore': async (name, withLib) => { await B.handlers['backup:restore'](name, withLib); broadcast('settings:changed', { by: ctx().user.id, keys: ['*'] }); return viewOf(ctx().user.id); },
    'slicers:detect': () => { const uid = ctx().user.id; const p = users.prefs(uid); p.slicers = webSlicers(viewOf(uid).slicers); users.setPrefs(uid, p); return p.slicers; },
    'app:version': () => ({ version: pkg.version, updater: false, web: true }),
    'app:focus': () => true,
    'lib:recent': async () => (await B.handlers['lib:recent']()).filter((r) => insideAny(r.path, C.ROOTS)),
    'lib:setRoot': async (p) => {
      if (typeof p !== 'string' || !path.isAbsolute(p) || !insideAny(p, C.ROOTS)) throw new Error(B.mt('Ścieżka poza biblioteką'));
      if (!isDir(p)) throw new Error(B.mt('Folder biblioteki nie istnieje'));
      await B.setRoot(path.resolve(p));
      broadcast('lib:switched', { by: ctx().user.id });
      return B.scan();
    },
    'lib:open': async (p) => { const r = await B.handlers['lib:open'](p); broadcast('lib:switched', { by: ctx().user.id }); return r; },
    'fs:browse': async (p) => {
      const roots = allowedRoots().filter(isDir);
      if (!p) return { path: null, parent: null, roots, dirs: roots.map((r) => ({ name: r, path: r })) };
      if (!path.isAbsolute(p) || !insideAny(p, roots)) throw new Error(B.mt('Ścieżka poza biblioteką'));
      const abs = path.resolve(p);
      let ents = []; try { ents = await fsp.readdir(abs, { withFileTypes: true }); } catch {}
      const dirs = ents.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => ({ name: e.name, path: path.join(abs, e.name) })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
      const atRoot = roots.some((r) => path.resolve(r) === abs);
      return { path: abs, parent: atRoot ? '' : path.dirname(abs), roots, dirs };
    },
    'fs:mkdir': async (parent, name) => {
      name = String(name || '').trim();
      if (!name || /[\\/:*?"<>|]/.test(name) || name === '.' || name === '..') throw new Error(B.mt('Niedozwolona nazwa'));
      if (!path.isAbsolute(parent) || !insideAny(parent, C.ROOTS)) throw new Error(B.mt('Ścieżka poza biblioteką'));
      const p = path.join(path.resolve(parent), name);
      await fsp.mkdir(p);
      return p;
    },
    'dl:sign': (rels) => (Array.isArray(rels) ? rels : [rels]).map((rel) => { B.toAbs(rel); return { rel, url: `/dl/${newToken({ kind: 'dl', rel }, 15 * 60000)}/${encodeURIComponent(rel.split('/').pop())}` }; }),
  };
  const call = (name, args) => {
    const fn = overrides[name] || (!BLOCKED.has(name) && B.handlers[name]);
    if (!fn) throw Object.assign(new Error(`unsupported: ${name}`), { status: 400 });
    return fn(...(Array.isArray(args) ? args : []));
  };

  // ---------- HTTP ----------
  const cookieOf = (req, name) => { const m = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`)); return m ? decodeURIComponent(m[1]) : null; };
  const isSecure = (req) => !!req.socket.encrypted || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  const sessionCookie = (req, token, maxAge) => `mv_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isSecure(req) ? '; Secure' : ''}`;
  function send(res, status, body, headers = {}) {
    const isBuf = Buffer.isBuffer(body);
    const data = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': isBuf ? 'application/octet-stream' : typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(data);
  }
  const json = (res, status, obj) => send(res, status, obj);
  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const chunks = []; let n = 0;
      req.on('data', (c) => { n += c.length; if (n > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }
  const readJson = async (req, limit = 64 * 1048576) => { const b = await readBody(req, limit); try { return b.length ? JSON.parse(b.toString('utf8')) : {}; } catch { throw Object.assign(new Error('bad json'), { status: 400 }); } };

  async function serveFile(res, abs, extraHeaders = {}) {
    let st; try { st = await fsp.stat(abs); } catch { return send(res, 404, 'Not found'); }
    if (!st.isFile()) return send(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'X-Content-Type-Options': 'nosniff', ...extraHeaders });
    fs.createReadStream(abs).pipe(res);
  }
  async function serveStatic(res, base, urlPath, extra = {}) {
    const rel = decodeURIComponent(urlPath).replace(/^\/+/, '');
    const abs = path.resolve(base, rel);
    if (!insideAny(abs, [base]) || rel.split('/').some((x) => x.startsWith('.'))) return send(res, 404, 'Not found');
    return serveFile(res, abs, { 'Cache-Control': 'no-cache', ...extra });
  }
  let indexHtml = null;
  async function serveIndex(res) {
    if (!indexHtml || process.env.MV_DEV) {
      indexHtml = (await fsp.readFile(path.join(RENDERER, 'index.html'), 'utf8'))
        .replace('<script type="importmap">', '<script src="web-api.js"></script>\n  <link rel="icon" href="icon.png">\n  <link rel="manifest" href="manifest.webmanifest">\n  <script type="importmap">');
    }
    send(res, 200, indexHtml, { 'Content-Type': 'text/html; charset=utf-8' });
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const method = req.method;
    const ip = req.socket.remoteAddress || '';

    // --- bez logowania: strona logowania, pierwsze konto, linki dla slicera ---
    if (p === '/healthz') return json(res, 200, { ok: true, version: pkg.version });
    if (p === '/login' || p === '/setup') {
      if (p === '/setup' && users.count) return send(res, 302, '', { Location: '/login' });
      if (p === '/login' && !users.count) return send(res, 302, '', { Location: '/setup' });
      return serveFile(res, path.join(PUBLIC, 'login.html'), { 'Cache-Control': 'no-cache', 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:" });
    }
    if (p.startsWith('/public/')) return serveStatic(res, PUBLIC, p.slice('/public/'.length));
    if (p === '/icon.png' || p === '/favicon.ico') return serveFile(res, path.join(RENDERER, 'icon.png'), { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=86400' });
    if (p === '/manifest.webmanifest') return send(res, 200, JSON.stringify({ name: 'ModelVault', short_name: 'ModelVault', start_url: '/', display: 'standalone', background_color: '#16181d', theme_color: '#16181d', icons: [{ src: '/icon.png', sizes: '512x512', type: 'image/png' }] }), { 'Content-Type': 'application/manifest+json' });
    if (p.startsWith('/dl/')) {
      const [, , t] = p.split('/');
      const v = takeToken(t, 'dl');
      if (!v) return send(res, 410, 'Link expired');
      let abs; try { abs = B.toAbs(v.rel); } catch { return send(res, 404, 'Not found'); }
      const name = v.rel.split('/').pop();
      return serveFile(res, abs, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, 'Cache-Control': 'no-store' });
    }

    if (p === '/api/auth/state') return json(res, 200, { needsSetup: !users.count, version: pkg.version });
    if (p === '/api/auth/login' && method === 'POST') {
      const f = fails.get(ip);
      if (f && f.n >= 8 && f.until > Date.now()) return json(res, 429, { ok: false, error: 'too-many' });
      const { username, password } = await readJson(req, 16384);
      const u = users.verify(username, password);
      if (!u) {
        const cur = fails.get(ip) || { n: 0, until: 0 };
        cur.n = cur.until < Date.now() ? 1 : cur.n + 1; cur.until = Date.now() + 15 * 60000; fails.set(ip, cur);
        await new Promise((r) => setTimeout(r, 400));
        return json(res, 401, { ok: false, error: 'bad-login' });
      }
      fails.delete(ip);
      const token = users.startSession(u.id, { ua: req.headers['user-agent'] });
      res.setHeader('Set-Cookie', sessionCookie(req, token, 30 * 86400));
      return json(res, 200, { ok: true, data: u });
    }
    if (p === '/api/auth/setup' && method === 'POST') {
      if (users.count) return json(res, 403, { ok: false, error: 'already-set-up' });
      const b = await readJson(req, 16384);
      try {
        const u = users.create(b);
        const token = users.startSession(u.id, { ua: req.headers['user-agent'] });
        res.setHeader('Set-Cookie', sessionCookie(req, token, 30 * 86400));
        return json(res, 200, { ok: true, data: u });
      } catch (e) { return json(res, 400, { ok: false, error: e.code || e.message }); }
    }

    // --- dalej tylko po zalogowaniu ---
    const sess = users.session(cookieOf(req, 'mv_session'));
    if (!sess) {
      if (p.startsWith('/api/')) return json(res, 401, { ok: false, error: 'auth' });
      return send(res, 302, '', { Location: users.count ? '/login' : '/setup' });
    }
    // żądania zmieniające dane muszą przyjść ze skryptu tej strony (nagłówek, którego zwykły formularz z innej witryny nie ustawi)
    if (method !== 'GET' && method !== 'HEAD' && req.headers['x-modelvault'] !== '1') return json(res, 403, { ok: false, error: 'csrf' });
    const me = sess.user;
    const lang = (users.prefs(me.id).language) || 'pl';

    return als.run({ user: me, lang, token: sess.token }, async () => {
      if (p === '/api/call' && method === 'POST') {
        const { name, args } = await readJson(req);
        try { return json(res, 200, { ok: true, data: await call(String(name), args) }); }
        catch (e) { return json(res, e.status || 200, { ok: false, error: e.message || String(e) }); }
      }
      if (p === '/api/auth/me') return json(res, 200, { ok: true, data: me });
      if (p === '/api/auth/logout' && method === 'POST') { users.endSession(sess.token); res.setHeader('Set-Cookie', sessionCookie(req, '', 0)); return json(res, 200, { ok: true }); }
      if (p === '/api/auth/password' && method === 'POST') {
        const { oldPassword, newPassword } = await readJson(req, 16384);
        if (!users.verify(me.username, oldPassword)) return json(res, 400, { ok: false, error: 'bad-password' });
        try { users.setPassword(me.id, newPassword); users.endSessionsOf(me.id, sess.token); return json(res, 200, { ok: true }); }
        catch (e) { return json(res, 400, { ok: false, error: e.code || e.message }); }
      }
      if (p === '/api/users' && method === 'GET') return json(res, 200, { ok: true, data: users.list() });
      if (p === '/api/users' && method === 'POST') {
        try { return json(res, 200, { ok: true, data: users.create(await readJson(req, 16384)) }); } catch (e) { return json(res, 400, { ok: false, error: e.code || e.message }); }
      }
      const um = p.match(/^\/api\/users\/([\w-]+)(?:\/(password|rename))?$/);
      if (um) {
        try {
          if (method === 'DELETE' && !um[2]) { if (um[1] === me.id) throw Object.assign(new Error('self'), { code: 'self' }); users.remove(um[1]); return json(res, 200, { ok: true }); }
          if (method === 'POST' && um[2] === 'password') { users.setPassword(um[1], (await readJson(req, 16384)).password); if (um[1] !== me.id) users.endSessionsOf(um[1]); return json(res, 200, { ok: true }); }
          if (method === 'POST' && um[2] === 'rename') return json(res, 200, { ok: true, data: users.rename(um[1], (await readJson(req, 16384)).displayName) });
        } catch (e) { return json(res, 400, { ok: false, error: e.code || e.message }); }
      }
      if (p === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write(`retry: 3000\n\n`);
        const c = { res, userId: me.id };
        clients.add(c);
        const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
        req.on('close', () => { clearInterval(ping); clients.delete(c); });
        return;
      }
      if (p === '/api/file' && method === 'GET') {
        let abs; try { abs = B.toAbs(url.searchParams.get('rel') || ''); } catch (e) { return send(res, 400, e.message); }
        const dl = url.searchParams.get('download');
        return serveFile(res, abs, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', ...(dl ? { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(abs))}` } : {}) });
      }
      if (p === '/api/upload' && method === 'POST') {
        if (!B.root) return json(res, 400, { ok: false, error: 'no library' });
        const buf = await readBody(req, C.MAX_UPLOAD);
        try { return json(res, 200, { ok: true, data: await B.importBuffer(url.searchParams.get('dir') || '', url.searchParams.get('name') || '', buf) }); }
        catch (e) { return json(res, 400, { ok: false, error: e.message }); }
      }
      if (p === '/api/backup/export' && method === 'GET') {
        await B.flushMeta();
        const data = { ...B.exportData(), extra: { prefs: users.allPrefs() } };
        const name = `ModelVault-${B.mt('kopia')}-${new Date().toISOString().slice(0, 10)}.json`;
        return send(res, 200, JSON.stringify(data, null, 1), { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` });
      }
      if (p === '/api/backup/import' && method === 'POST') {
        const data = await readJson(req, 256 * 1048576);
        try {
          await B.createBackup('przed importem');
          await B.applyBackupData(data, url.searchParams.get('lib') === '1');
          broadcast('settings:changed', { by: me.id, keys: ['*'] });
          return json(res, 200, { ok: true, data: viewOf(me.id) });
        } catch (e) { return json(res, 400, { ok: false, error: e.message }); }
      }
      if (p === '/api/print' && method === 'POST') {
        const { html } = await readJson(req, 64 * 1048576);
        return json(res, 200, { ok: true, data: `/print/${newToken({ kind: 'print', html: String(html || ''), uid: me.id }, 10 * 60000)}` });
      }
      if (p.startsWith('/print/')) {
        const v = takeToken(p.split('/')[2], 'print');
        if (!v || v.uid !== me.id) return send(res, 410, 'Expired');
        return send(res, 200, v.html, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; img-src data: blob: 'self'; style-src 'unsafe-inline'; font-src data:" });
      }
      if (p.startsWith('/api/')) return json(res, 404, { ok: false, error: 'not found' });

      // --- interfejs ---
      if (method !== 'GET' && method !== 'HEAD') return send(res, 405, 'Method not allowed');
      if (p === '/' || p === '/index.html') return serveIndex(res);
      if (p === '/web-api.js') return serveFile(res, path.join(RENDERER, 'web-api.js'), { 'Cache-Control': 'no-cache' });
      return serveStatic(res, RENDERER, p);
    });
  }

  const listener = (req, res) => {
    handle(req, res).catch((e) => {
      if (!res.headersSent) json(res, e.status || 500, { ok: false, error: e.status ? e.message : 'server error' });
      if (!e.status) console.error('[ModelVault]', req.method, req.url, e);
    });
  };
  const tls = C.TLS_CERT && C.TLS_KEY;
  const server = tls ? https.createServer({ cert: fs.readFileSync(C.TLS_CERT), key: fs.readFileSync(C.TLS_KEY) }, listener) : http.createServer(listener);
  server.requestTimeout = 0; // duże pliki przy wolnym łączu
  async function close() {
    clearInterval(backupTimer);
    for (const c of clients) { try { c.res.end(); } catch {} }
    await B.flushMeta();
    B.stop();
    users.saveSessions(true);
    await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); });
  }
  return { server, C, B, users, tls: !!tls, close, listen: () => new Promise((r) => server.listen(C.PORT, C.HOST, () => r(server.address()))) };
}

module.exports = { createServer, config, insideAny, webSlicers };

if (require.main === module) {
  createServer().then(async (s) => {
    const a = await s.listen();
    console.log(`[ModelVault ${pkg.version}] serwer: ${s.tls ? 'https' : 'http'}://${a.address === '0.0.0.0' || a.address === '::' ? 'localhost' : a.address}:${a.port}`);
    console.log(`[ModelVault] dane: ${s.C.DATA} · biblioteki: ${s.C.ROOTS.join(', ')} · skrzynka: ${s.C.INBOX}`);
    if (!s.users.count) console.log('[ModelVault] brak kont – otwórz stronę w przeglądarce i utwórz pierwsze konto');
    const stop = async () => { await s.close().catch(() => {}); process.exit(0); };
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
  }).catch((e) => { console.error(e); process.exit(1); });
}
