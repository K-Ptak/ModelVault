// ModelVault w przeglądarce (wersja serwerowa): ten sam interfejs `window.api` co w aplikacji desktopowej,
// ale przez HTTP do serwera. Wczytywany przed app.js tylko przez server/index.js.
(function () {
  'use strict';
  const H = { 'Content-Type': 'application/json', 'X-ModelVault': '1' };
  const toLogin = () => { location.replace('/login'); return new Promise(() => {}); };

  async function call(name, ...args) {
    const r = await fetch('/api/call', { method: 'POST', headers: H, body: JSON.stringify({ name, args }) });
    if (r.status === 401) return toLogin();
    const j = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
    if (!j.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j.data;
  }
  async function req(method, url, body, raw = false) {
    const r = await fetch(url, { method, headers: raw ? { 'X-ModelVault': '1' } : H, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    if (r.status === 401 && !url.startsWith('/api/auth/password')) return toLogin();
    const j = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
    if (!j.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { code: j.error });
    return j.data;
  }

  // ---------- pobieranie i wybór plików w przeglądarce ----------
  function downloadUrl(url, name) {
    const a = document.createElement('a'); a.href = url; if (name) a.download = name; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
  }
  function downloadBlob(blob, name) { const u = URL.createObjectURL(blob); downloadUrl(u, name); setTimeout(() => URL.revokeObjectURL(u), 60000); }
  function pickFile(accept) {
    return new Promise((resolve) => {
      const i = document.createElement('input'); i.type = 'file'; if (accept) i.accept = accept; i.style.display = 'none';
      let done = false;
      i.onchange = () => { done = true; resolve(i.files && i.files[0] ? i.files[0] : null); i.remove(); };
      window.addEventListener('focus', () => setTimeout(() => { if (!done) { resolve(null); i.remove(); } }, 1000), { once: true });
      document.body.appendChild(i); i.click();
    });
  }
  const fileToBase64 = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(f); });

  // ---------- ustawienia: wysyłamy tylko zmienione klucze (z wersją bazową), serwer scala z cudzymi zmianami ----------
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  let base = null;   // ostatnia wersja ustawień uzgodniona z serwerem
  let live = null;   // obiekt ustawień, na którym pracuje interfejs (S w app.js)
  let saving = Promise.resolve();
  const remoteCbs = [];
  function adopt(view) { base = clone(view); live = view; return view; }
  function diff(s) {
    const changes = {};
    for (const k of new Set([...Object.keys(s), ...Object.keys(base || {})])) if (!same(s[k], base ? base[k] : undefined)) changes[k] = { base: base ? base[k] : undefined, next: s[k] };
    return changes;
  }
  /** Nakłada świeżą wersję z serwera na obiekt interfejsu, nie ruszając kluczy z niezapisanymi zmianami. */
  function mergeRemote(view) {
    if (!live) return adopt(view);
    const changed = [];
    for (const k of Object.keys(view)) {
      const localDirty = !same(live[k], base ? base[k] : undefined);
      if (!localDirty && !same(live[k], view[k])) { live[k] = clone(view[k]); changed.push(k); }
    }
    base = clone(view);
    for (const k of Object.keys(base)) if (!same(live[k], base[k])) { /* zostaje lokalna zmiana do wysłania */ }
    if (changed.length) remoteCbs.forEach((cb) => { try { cb(changed); } catch (e) { console.error(e); } });
    return changed;
  }
  function setSettings(s) {
    live = s;
    saving = saving.then(async () => {
      const changes = diff(s);
      if (!Object.keys(changes).length) return true;
      const sent = clone(s);
      const view = await call('settings:set', { changes });
      base = clone(view);
      // to, co serwer dołożył od innych osób, trafia do interfejsu (o ile w międzyczasie nikt tego klucza nie edytował lokalnie)
      const changed = [];
      for (const k of Object.keys(view)) if (same(s[k], sent[k]) && !same(s[k], view[k])) { s[k] = clone(view[k]); changed.push(k); }
      if (changed.length) remoteCbs.forEach((cb) => { try { cb(changed); } catch (e) { console.error(e); } });
      return true;
    });
    return saving;
  }

  // ---------- zdarzenia z serwera (SSE) ----------
  const listeners = {};
  const on = (ch, cb) => { (listeners[ch] = listeners[ch] || []).push(cb); };
  const fire = (ch, d) => (listeners[ch] || []).forEach((cb) => { try { cb(d); } catch (e) { console.error(e); } });
  let me = null;
  let es = null;
  function connect() {
    es = new EventSource('/api/events');
    for (const ch of ['lib:changed', 'lib:switched', 'inbox:added', 'inbox:error']) es.addEventListener(ch, (e) => fire(ch, JSON.parse(e.data || 'null')));
    es.addEventListener('settings:changed', async () => {
      try { await saving; mergeRemote(await call('settings:get')); } catch (e) { console.warn(e); }
    });
    es.onerror = () => { fetch('/api/auth/me').then((r) => { if (r.status === 401) toLogin(); }).catch(() => {}); };
  }
  connect();

  // ---------- slicery: link protokołu z jednorazowym adresem pliku ----------
  const PROTO = { 'web:bambu': 'bambustudio://open?file=', 'web:orca': 'orcaslicer://open?file=', 'web:prusa': 'prusaslicer://open?file=' };
  async function openInSlicer(p, rels) {
    const links = await call('dl:sign', rels);
    if (PROTO[p]) {
      // jeden plik na raz – slicery przyjmują jeden adres w linku
      for (const l of links) { location.href = PROTO[p] + encodeURIComponent(location.origin + l.url); await new Promise((r) => setTimeout(r, 700)); }
      return true;
    }
    for (const l of links) { downloadUrl(l.url, l.rel.split('/').pop()); await new Promise((r) => setTimeout(r, 400)); }
    return true;
  }

  async function copyText(t) {
    t = String(t);
    if (navigator.clipboard && window.isSecureContext) { try { await navigator.clipboard.writeText(t); return true; } catch {} }
    const ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } finally { ta.remove(); }
    return true;
  }

  async function printHtml(html, name) {
    const url = await req('POST', '/api/print', { html });
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    f.src = url;
    document.body.appendChild(f);
    await new Promise((r) => { f.onload = r; setTimeout(r, 8000); });
    try { f.contentDocument.title = String(name || 'ModelVault').replace(/\.pdf$/i, ''); } catch {}
    try { f.contentWindow.focus(); f.contentWindow.print(); } finally { setTimeout(() => f.remove(), 60000); }
    return { printed: true, name };
  }

  window.api = {
    platform: 'web',
    web: true,
    getLibrary: () => call('lib:get'),
    chooseLibrary: async () => null, // w przeglądarce: browseServer + setLibraryRoot (okno w app.js)
    setLibraryRoot: (p) => call('lib:setRoot', p),
    browseServer: (p) => call('fs:browse', p || ''),
    mkdirServer: (parent, name) => call('fs:mkdir', parent, name),
    recentLibraries: () => call('lib:recent'),
    openLibrary: (p) => call('lib:open', p),
    forgetLibrary: (p) => call('lib:forget', p),
    readFile: async (rel) => {
      const r = await fetch('/api/file?rel=' + encodeURIComponent(rel));
      if (r.status === 401) return toLogin();
      if (!r.ok) throw new Error(await r.text().catch(() => `HTTP ${r.status}`));
      return r.arrayBuffer();
    },
    readImage: (rel) => call('image:read', rel),
    move: (rels, destDir) => call('items:move', rels, destDir),
    rename: (rel, name) => call('item:rename', rel, name),
    createFolder: (parent, name) => call('folder:create', parent, name),
    trash: (rels) => call('items:trash', rels),
    importFiles: async () => [],
    uploadFiles: async (files, destDir, onProgress) => {
      const out = [];
      let i = 0;
      for (const f of files) {
        if (onProgress) onProgress(i++, files.length, f.name);
        const rel = await req('POST', `/api/upload?dir=${encodeURIComponent(destDir || '')}&name=${encodeURIComponent(f.name)}`, f, true);
        out.push(rel);
      }
      return out;
    },
    setMeta: (rel, patch) => call('meta:set', rel, patch),
    open: (rel) => openInSlicer('download', [rel]),
    download: (rels) => openInSlicer('download', Array.isArray(rels) ? rels : [rels]),
    reveal: async () => false,
    openRoot: async () => false,
    getThumb: (rel, mtime, size, v) => call('thumb:get', rel, mtime, size, v),
    putThumb: (rel, mtime, size, v, url) => call('thumb:put', rel, mtime, size, v, url),
    clearThumbs: () => call('thumb:clear'),
    getSettings: async () => adopt(await call('settings:get')),
    setSettings,
    defaultSettings: () => call('settings:defaults'),
    onRemoteSettings: (cb) => remoteCbs.push(cb),
    hashFiles: (rels) => call('files:hash', rels),
    openExternal: async (url) => { if (!/^https?:\/\//i.test(String(url))) throw new Error('http(s)'); window.open(String(url), '_blank', 'noopener'); return true; },
    copyText,
    saveFile: async (name, content) => { downloadBlob(new Blob(['﻿' + content], { type: 'text/csv;charset=utf-8' }), name); return name; },
    pathForFile: () => null,
    onChanged: (cb) => on('lib:changed', cb),
    onLibrarySwitched: (cb) => on('lib:switched', cb),
    pickImageFor: async (rel) => {
      const f = await pickFile('image/png,image/jpeg,image/webp');
      if (!f) return null;
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      return call('image:putFor', rel, ext, await fileToBase64(f));
    },
    removeImage: (rel) => call('image:removeFor', rel),
    setCollections: (list) => call('collections:set', list),
    backupList: () => call('backup:list'),
    backupCreate: () => call('backup:create'),
    backupRestore: async (name, withLib) => adopt(await call('backup:restore', name, withLib)),
    backupExport: async () => { downloadUrl('/api/backup/export'); return 'download'; },
    backupImport: async (withLib) => {
      const f = await pickFile('.json,application/json');
      if (!f) return null;
      return adopt(await req('POST', `/api/backup/import?lib=${withLib ? 1 : 0}`, f, true));
    },
    backupOpenDir: async () => false,
    slicersDetect: () => call('slicers:detect'),
    slicersPick: async () => null,
    openInSlicer,
    inboxApply: () => call('inbox:apply'),
    inboxScanExisting: () => call('inbox:scanExisting'),
    inboxPickFolder: async () => null, // w przeglądarce: okno wyboru folderu serwera w app.js
    onInboxAdded: (cb) => on('inbox:added', cb),
    onInboxError: (cb) => on('inbox:error', cb),
    recovery: () => call('app:recovery'),
    focusWindow: async () => { try { window.focus(); } catch {} return true; },
    savePdf: (html, name) => printHtml(html, name),
    updateCheck: async () => null,
    updateDownload: async () => null,
    updateInstall: async () => null,
    appVersion: () => call('app:version'),
    onUpdate: () => {},
    // konta
    me: async () => me || (me = await req('GET', '/api/auth/me')),
    logout: async () => { try { await req('POST', '/api/auth/logout', {}); } catch {} location.replace('/login'); },
    changePassword: (oldPassword, newPassword) => req('POST', '/api/auth/password', { oldPassword, newPassword }),
    users: {
      list: () => req('GET', '/api/users'),
      create: (u) => req('POST', '/api/users', u),
      remove: (id) => req('DELETE', `/api/users/${encodeURIComponent(id)}`),
      setPassword: (id, password) => req('POST', `/api/users/${encodeURIComponent(id)}/password`, { password }),
      rename: (id, displayName) => req('POST', `/api/users/${encodeURIComponent(id)}/rename`, { displayName }),
    },
  };
})();
