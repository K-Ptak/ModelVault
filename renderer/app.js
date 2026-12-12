import { Viewer, parseModel, renderThumbnail, computeStats, extract3mfThumbnail, setModelColor, slotGeomStats, PALETTE, VIEW_PRESETS, sampleModel } from './viewer.js';
import { gcodeColorInfo, hexDist } from './mc.js';
import { T, LANG, LANGS, LOCALE, setLang } from './i18n.js';
import { dayKey, parseDay, addDays, daysBetween, monthGrid, collectEvents, byDay, attentionCount, dueNotifications, pruneSent, isDay } from './calendar.js';
import { PRINTER_LIBRARY, printerById, printerLabel, presetPrice, printerFromPreset, checkModelFit, MMU_LIBRARY, MMU_PROFILES, mmuById, mmuOptionsFor, printerSlots, checkColors, checkBatch, splitBatch, plateLayout } from './printers.js';
import { priceItems, slicerInfoFromGcode, slicerInfoFrom3mf, fmtMoney, fmtNum, fmtDuration, parseDuration } from './pricing.js';

const api = window.api;
const $ = (s) => document.querySelector(s);
/** Wersja serwerowa w przeglądarce (renderer/web-api.js). */
const WEB = api.platform === 'web';
if (WEB) document.body.classList.add('web');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const OTHER_EXT = new Set(['step', 'stp', 'scad', 'f3d', 'blend', 'bgcode', 'amf', 'fbx', 'glb', 'gltf', 'iges', 'igs', 'lys', 'chitubox', 'ctb']);

// ---------- język ----------
function applyStaticI18n() {
  document.documentElement.lang = LANG;
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = T(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => { el.title = T(el.dataset.i18nTitle); });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => { el.placeholder = T(el.dataset.i18nPlaceholder); });
}
applyStaticI18n();
async function changeLanguage(l) {
  if (!LANGS[l]) return;
  S.language = l;
  setLang(l);
  await api.setSettings(S);
  location.reload();
}

// ---------- state ----------
const ls = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
let lib = null; // { root, folders, files, meta }
const st = {
  folder: ls.get('mv.folder', ''),
  special: ls.get('mv.special', 'all'), // all | fav | todo | printed | untagged | folder
  tag: null,
  search: '',
  format: ls.get('mv.format', 'all'),
  sort: ls.get('mv.sort', 'name'),
  recursive: ls.get('mv.recursive', true),
  expanded: new Set(ls.get('mv.expanded', [])),
};
let visible = [];
const sel = new Set();
let anchor = null;
let focused = null;
const thumbs = new Map(); // rel -> url | 'none'
let viewer = null;
let viewToken = 0;
let S = null; // ustawienia aplikacji (main/settings.json)

// ---------- ustawienia ----------
let settingsT = null;
function saveSettings() { clearTimeout(settingsT); settingsT = setTimeout(() => api.setSettings(S).catch((e) => toast(e.message, true)), 300); }
const P = () => S.pricing;
const cur = () => P().currency || 'zł';
const filamentById = (id) => S.filaments.find((x) => x.id === id) || null;
const defaultFilament = () => filamentById(P().defaultFilament) || S.filaments[0] || null;
const filLabel = (fl) => fl ? `${fl.name} – ${fl.color}` : T('brak filamentu');
const thumbVer = () => S.appearance.modelColor + '|mc2';
const swatch = (fl) => `<span class="sw" style="background:${fl ? esc(fl.hex || '#888') : 'transparent'}"></span>`;

// ---------- utils ----------
const fmtSize = (b) => b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : b < 1073741824 ? `${(b / 1048576).toFixed(1)} MB` : `${(b / 1073741824).toFixed(2)} GB`;
const fmtDate = (ms) => new Date(ms).toLocaleString(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const baseName = (rel) => rel.split('/').pop();
const parentOf = (rel) => rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
const folderLabel = (rel) => rel === '' ? T('Biblioteka') : baseName(rel);
function tagColor(t) {
  let h = 0; for (const c of t) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 60% 62%)`;
}
const metaOf = (rel) => (lib && lib.meta[rel]) || {};

function toast(msg, err = false, action = null, ms = null) {
  const el = document.createElement('div');
  el.className = 'toast' + (err ? ' err' : '');
  const span = document.createElement('span');
  span.textContent = msg;
  el.appendChild(span);
  if (action) {
    const b = document.createElement('button');
    b.className = 'toast-btn'; b.textContent = action.label;
    b.onclick = () => { el.remove(); action.fn(); };
    el.appendChild(b);
  }
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), ms || (err ? 5000 : action ? 7000 : 2600));
}
async function safe(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg); return r; }
  catch (e) { toast(e.message || String(e), true); return undefined; }
}

// ---------- modal ----------
function modal(html, onReady) {
  return new Promise((resolve) => {
    const back = $('#modalBack'), box = $('#modal');
    box.innerHTML = html;
    back.hidden = false;
    const close = (v) => { back.hidden = true; box.innerHTML = ''; document.removeEventListener('keydown', key, true); resolve(v); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } };
    document.addEventListener('keydown', key, true);
    back.onmousedown = (e) => { if (e.target === back) close(null); };
    onReady(box, close);
  });
}
function promptModal(title, value = '', okLabel = 'OK', selectBase = false) {
  return modal(`<h3>${esc(title)}</h3><input class="field" id="mIn" spellcheck="false"><div class="btns"><button class="btn" id="mNo">${T('Anuluj')}</button><button class="btn primary" id="mOk">${esc(okLabel)}</button></div>`, (box, close) => {
    const inp = box.querySelector('#mIn');
    inp.value = value;
    inp.focus();
    const dot = value.lastIndexOf('.');
    if (selectBase && dot > 0) inp.setSelectionRange(0, dot); else inp.select();
    box.querySelector('#mNo').onclick = () => close(null);
    box.querySelector('#mOk').onclick = () => close(inp.value.trim() || null);
    inp.onkeydown = (e) => { if (e.key === 'Enter') close(inp.value.trim() || null); };
  });
}
function confirmModal(title, text, okLabel = T('Usuń')) {
  return modal(`<h3>${esc(title)}</h3><p>${text}</p><div class="btns"><button class="btn" id="mNo">${T('Anuluj')}</button><button class="btn primary" id="mOk">${esc(okLabel)}</button></div>`, (box, close) => {
    box.querySelector('#mOk').focus();
    box.querySelector('#mNo').onclick = () => close(false);
    box.querySelector('#mOk').onclick = () => close(true);
  });
}
function pickFolderModal(title, exclude = []) {
  const all = ['', ...lib.folders].filter((f) => !exclude.some((x) => f === x || f.startsWith(x + '/')));
  return modal(`<h3>${esc(title)}</h3><input class="field" id="mFilter" placeholder="Filtruj…" style="margin-bottom:8px"><div class="folder-pick" id="mList"></div><div class="btns"><button class="btn" id="mNo">${T('Anuluj')}</button><button class="btn primary" id="mOk">${T('Przenieś')}</button></div>`, (box, close) => {
    let chosen = null;
    const list = box.querySelector('#mList');
    const draw = (q) => {
      list.innerHTML = all.filter((f) => !q || f.toLowerCase().includes(q)).map((f) => `<div data-f="${esc(f)}" class="${f === chosen ? 'on' : ''}">${f === '' ? T('/ (główny folder)') : esc(f)}</div>`).join('');
    };
    draw('');
    const flt = box.querySelector('#mFilter');
    flt.focus();
    flt.oninput = () => draw(flt.value.toLowerCase());
    list.onclick = (e) => { const d = e.target.closest('[data-f]'); if (!d) return; chosen = d.dataset.f; draw(flt.value.toLowerCase()); };
    list.ondblclick = (e) => { const d = e.target.closest('[data-f]'); if (d) close(d.dataset.f); };
    box.querySelector('#mNo').onclick = () => close(null);
    box.querySelector('#mOk').onclick = () => close(chosen);
  });
}

// ---------- context menu ----------
function ctxMenu(x, y, items) {
  const el = $('#ctx');
  el.innerHTML = items.map((it, i) => it === '-' ? '<hr>' : `<div class="it ${it.danger ? 'danger' : ''}" data-i="${i}"><span>${esc(it.label)}</span>${it.hint ? `<small>${esc(it.hint)}</small>` : ''}</div>`).join('');
  el.hidden = false;
  const r = el.getBoundingClientRect();
  el.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  el.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
  el.onclick = (e) => { const d = e.target.closest('[data-i]'); if (!d) return; el.hidden = true; items[+d.dataset.i].action(); };
}
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#ctx')) $('#ctx').hidden = true; });

// ---------- loading ----------
async function reload() {
  const data = await safe(() => api.getLibrary());
  if (data === undefined) return;
  lib = data;
  if (lib) {
    if (st.folder && !lib.folders.includes(st.folder)) st.folder = '';
    for (const r of [...sel]) if (!lib.files.some((f) => f.rel === r)) sel.delete(r);
    if (focused && !lib.files.some((f) => f.rel === focused)) focused = null;
  }
  renderAll();
  showRecovery();
}
/** Informuje o plikach danych, które przy starcie były uszkodzone i zostały odtworzone. */
async function showRecovery() {
  let list = [];
  try { list = await api.recovery(); } catch { return; }
  for (const r of list) {
    const what = r.what === 'settings' ? T('Plik ustawień był uszkodzony') : T('Plik z tagami i notatkami biblioteki był uszkodzony');
    const how = r.from ? T('Odtworzono dane z kopii {0}.', { 0: r.from }) : T('Zaczynam od pustych danych.');
    const kept = r.brokenCopy ? ' ' + T('Uszkodzony plik zachowałem jako {0}.', { 0: baseName(r.brokenCopy.replace(/\\/g, '/')) }) : '';
    toast(`${what}. ${how}${kept}`, true, { label: 'OK', fn: () => {} }, 20000);
  }
}
let reloadTimer = null;
api.onChanged(() => { clearTimeout(reloadTimer); reloadTimer = setTimeout(reload, 150); });

function renderAll() {
  $('#libPathText').textContent = lib ? lib.root : T('Wybierz folder biblioteki…');
  $('#libPath').title = lib ? T('{0}\nKliknij, aby zmienić folder', { 0: (lib.root) }) : '';
  renderSidebar();
  renderGrid();
  renderDetail();
}

// ---------- filtering ----------
function computeVisible() {
  if (!lib) return [];
  const q = st.search.trim().toLowerCase();
  let list = lib.files.filter((f) => {
    const m = lib.meta[f.rel] || {};
    if (st.special === 'folder') {
      if (st.recursive ? !(f.dir === st.folder || (st.folder === '' ) || f.dir.startsWith(st.folder + '/')) : f.dir !== st.folder) return false;
    }
    if (st.special === 'order' && !order().items.some((i) => i.rel === f.rel)) return false;
    if (st.special === 'dups' && !dupState.byRel.has(f.rel)) return false;
    if (st.special === 'coll' && !(m.collections || []).includes(st.coll)) return false;
    if (['orders', 'stock', 'clients', 'queue', 'calendar'].includes(st.special)) return false;
    if (st.special === 'fav' && !m.favorite) return false;
    if (st.special === 'todo' && m.status !== 'todo') return false;
    if (st.special === 'printed' && m.status !== 'printed') return false;
    if (st.special === 'untagged' && m.tags && m.tags.length) return false;
    if (st.tag && !(m.tags || []).includes(st.tag)) return false;
    if (st.format !== 'all') {
      if (st.format === 'other' ? !OTHER_EXT.has(f.ext) : f.ext !== st.format) return false;
    }
    if (q) {
      const hay = `${f.rel} ${(m.tags || []).join(' ')} ${m.notes || ''} ${m.source || ''}`.toLowerCase();
      if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  const cmp = {
    name: (a, b) => a.name.localeCompare(b.name, LOCALE, { numeric: true, sensitivity: 'base' }),
    date: (a, b) => b.mtime - a.mtime,
    size: (a, b) => b.size - a.size,
    ext: (a, b) => a.ext.localeCompare(b.ext) || a.name.localeCompare(b.name, LOCALE, { numeric: true }),
  }[st.sort];
  if (st.special === 'dups') return list.sort((a, b) => dupState.byRel.get(a.rel) - dupState.byRel.get(b.rel) || a.rel.localeCompare(b.rel));
  return list.sort(cmp);
}

// ---------- sidebar ----------
function setView(patch) {
  Object.assign(st, patch);
  ls.set('mv.folder', st.folder); ls.set('mv.special', st.special);
  renderSidebar(); renderGrid();
}

function renderSidebar() {
  const sp = $('#specials');
  const tree = $('#tree');
  const tagsEl = $('#tagsList');
  if (!lib) { sp.innerHTML = ''; tree.innerHTML = `<div class="muted-note">${T('Brak biblioteki')}</div>`; tagsEl.innerHTML = ''; return; }
  const cnt = { all: lib.files.length, fav: 0, todo: 0, printed: 0, untagged: 0 };
  const tagCount = new Map();
  for (const f of lib.files) {
    const m = lib.meta[f.rel] || {};
    if (m.favorite) cnt.fav++;
    if (m.status === 'todo') cnt.todo++;
    if (m.status === 'printed') cnt.printed++;
    if (!m.tags || !m.tags.length) cnt.untagged++;
    for (const t of m.tags || []) tagCount.set(t, (tagCount.get(t) || 0) + 1);
  }
  const items = [['all', '◫', T('Wszystkie modele')], ['fav', '★', T('Ulubione')], ['todo', '◷', T('Do wydruku')], ['printed', '✓', T('Wydrukowane')], ['untagged', '◌', T('Bez tagów')], ['dups', '⧉', T('Duplikaty')]];
  const inboxRel = S.inbox && S.inbox.target;
  if (inboxRel && (S.inbox.enabled || lib.folders.includes(inboxRel))) {
    items.unshift(['inbox', '⇣', T('Do posortowania')]);
    cnt.inbox = lib.files.filter((f) => f.dir === inboxRel || f.dir.startsWith(inboxRel + '/')).length;
  }
  cnt.dups = dupState.groups ? dupState.groups.reduce((a, g) => a + g.length, 0) : '';
  sp.innerHTML = items.map(([k, ico, label]) => `<div class="nav-item ${st.special === k ? 'active' : ''}" data-sp="${k}"><span class="ico">${ico}</span>${label}<span class="count">${cnt[k]}</span></div>`).join('');
  sp.querySelectorAll('[data-sp]').forEach((el) => el.onclick = () => el.dataset.sp === 'inbox' ? setView({ special: 'folder', folder: S.inbox.target }) : setView({ special: el.dataset.sp }));
  const ibItem = sp.querySelector('[data-sp="inbox"]'); if (ibItem) { ibItem.classList.toggle('active', st.special === 'folder' && st.folder === S.inbox.target); ibItem.classList.add('inbox-item'); }
  // kolekcje
  const collEl = $('#colls');
  const ccount = new Map();
  for (const f of lib.files) for (const id of (lib.meta[f.rel] || {}).collections || []) ccount.set(id, (ccount.get(id) || 0) + 1);
  collEl.innerHTML = collections().length ? collections().map((c) => `<div class="nav-item ${st.special === 'coll' && st.coll === c.id ? 'active' : ''}" data-coll="${esc(c.id)}"><span class="cdot" style="background:${esc(c.color)}"></span>${esc(c.name)}<span class="count">${ccount.get(c.id) || 0}</span></div>`).join('') : `<div class="muted-note">${T('Przeciągnij modele na kolekcję albo użyj „+”')}</div>`;
  collEl.querySelectorAll('[data-coll]').forEach((el) => {
    const c = collections().find((x) => x.id === el.dataset.coll);
    el.onclick = () => setView({ special: 'coll', coll: c.id });
    el.oncontextmenu = (e) => { e.preventDefault(); collectionMenu(c, e.clientX, e.clientY); };
    el.addEventListener('dragover', (e) => { if (dragPayload?.kind === 'files') { e.preventDefault(); el.classList.add('drop-hover'); } });
    el.addEventListener('dragleave', () => el.classList.remove('drop-hover'));
    el.addEventListener('drop', (e) => { e.preventDefault(); el.classList.remove('drop-hover'); if (dragPayload?.kind === 'files') addToCollection(c.id, dragPayload.rels); });
  });
  $('#queueNav').classList.toggle('active', st.special === 'queue');
  $('#calendarNav').classList.toggle('active', st.special === 'calendar');
  updateBell();
  $('#clientsNav').classList.toggle('active', st.special === 'clients');
  $('#queueCount').textContent = S.orders.filter((o) => o.status === 'printing').length || '';
  $('#clientsCount').textContent = (S.clients || []).length || '';
  $('#orderNav').classList.toggle('active', st.special === 'order');
  $('#ordersNav').classList.toggle('active', st.special === 'orders');
  $('#stockNav').classList.toggle('active', st.special === 'stock');
  updateOrderCount(); updateOrdersCount(); updateStockCount();

  // drzewo
  const counts = new Map();
  for (const f of lib.files) {
    let d = f.dir;
    counts.set('', (counts.get('') || 0) + 1);
    while (d) { counts.set(d, (counts.get(d) || 0) + 1); d = parentOf(d); }
  }
  const children = new Map();
  for (const f of lib.folders) { const p = parentOf(f); if (!children.has(p)) children.set(p, []); children.get(p).push(f); }
  const row = (rel, depth) => {
    const kids = children.get(rel) || [];
    const open = rel === '' || st.expanded.has(rel);
    const active = st.special === 'folder' && st.folder === rel;
    let h = `<div class="tree-row ${active ? 'active' : ''}" data-folder="${esc(rel)}" ${rel ? 'draggable="true"' : ''}>
      <span class="caret ${kids.length ? (open ? 'open' : '') : 'none'}" data-caret>▶</span><span class="fold"></span>
      <span class="tlabel">${esc(folderLabel(rel))}</span><span class="count">${counts.get(rel) || 0}</span></div>`;
    if (kids.length && open) h += `<div class="tree-children">${kids.map((k) => row(k, depth + 1)).join('')}</div>`;
    return h;
  };
  tree.innerHTML = row('', 0);
  tree.querySelectorAll('.tree-row').forEach((el) => {
    const rel = el.dataset.folder;
    el.onclick = (e) => {
      if (e.target.dataset.caret !== undefined && rel !== '') {
        st.expanded.has(rel) ? st.expanded.delete(rel) : st.expanded.add(rel);
        ls.set('mv.expanded', [...st.expanded]);
        renderSidebar(); return;
      }
      setView({ special: 'folder', folder: rel });
    };
    el.ondblclick = () => { if (rel) { st.expanded.has(rel) ? st.expanded.delete(rel) : st.expanded.add(rel); ls.set('mv.expanded', [...st.expanded]); renderSidebar(); } };
    el.oncontextmenu = (e) => { e.preventDefault(); folderMenu(rel, e.clientX, e.clientY); };
    makeDropTarget(el, rel);
    if (rel) el.ondragstart = (e) => startDrag(e, [rel], 'folder');
  });

  // tagi
  const tags = [...tagCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], LOCALE));
  tagsEl.innerHTML = tags.length ? tags.map(([t, n]) => `<span class="tag ${st.tag === t ? 'active' : ''}" data-tag="${esc(t)}"><span class="dot" style="background:${tagColor(t)}"></span>${esc(t)} <small>${n}</small></span>`).join('')
    : `<div class="muted-note">${T('Dodaj tagi w panelu po prawej')}</div>`;
  tagsEl.querySelectorAll('[data-tag]').forEach((el) => el.onclick = () => setView({ tag: st.tag === el.dataset.tag ? null : el.dataset.tag }));
}

function folderMenu(rel, x, y) {
  const items = [
    { label: T('Nowy podfolder…'), action: () => newFolder(rel) },
  ];
  if (rel) {
    items.push({ label: T('Zmień nazwę…'), hint: 'F2', action: () => renameItem(rel, true) });
    items.push({ label: T('Przenieś do…'), action: async () => { const d = await pickFolderModal(T('Przenieś folder „{0}”', { 0: (baseName(rel)) }), [rel]); if (d !== null) await moveItems([rel], d); } });
  }
  items.push('-');
  if (!WEB) items.push({ label: T('Pokaż w Eksploratorze'), action: () => rel ? api.reveal(rel) : api.openRoot() });
  if (!rel) items.push({ label: T('Zmień folder biblioteki…'), action: chooseLibrary });
  if (rel) items.push('-', { label: T('Usuń folder (do Kosza)'), danger: true, action: () => trashItems([rel], true) });
  ctxMenu(x, y, items);
}

// ---------- drag & drop ----------
let dragPayload = null;
function startDrag(e, rels, kind) {
  dragPayload = { rels, kind };
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('application/x-modelvault', JSON.stringify(rels));
  const g = $('#dragGhost');
  g.textContent = kind === 'folder' ? `📁 ${baseName(rels[0])}` : rels.length === 1 ? baseName(rels[0]) : T('{0} pliki', { 0: (rels.length) });
  e.dataTransfer.setDragImage(g, -10, -10);
}
document.addEventListener('dragend', () => { dragPayload = null; document.querySelectorAll('.dragging').forEach((c) => c.classList.remove('dragging')); });

function makeDropTarget(el, destRel) {
  el.addEventListener('dragover', (e) => {
    const internal = e.dataTransfer.types.includes('application/x-modelvault');
    const external = e.dataTransfer.types.includes('Files');
    if (!internal && !external) return;
    e.preventDefault(); e.stopPropagation();
    e.dataTransfer.dropEffect = internal ? 'move' : 'copy';
    el.classList.add('drop-hover');
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop-hover'));
  el.addEventListener('drop', async (e) => {
    e.preventDefault(); e.stopPropagation();
    el.classList.remove('drop-hover');
    $('#dropOverlay').hidden = true;
    const raw = e.dataTransfer.getData('application/x-modelvault');
    if (raw) await moveItems(JSON.parse(raw), destRel);
    else if (e.dataTransfer.files.length) await importDropped(e.dataTransfer.files, destRel);
  });
}

async function importDropped(fileList, destRel) {
  if (WEB) {
    const files = [...fileList].filter((f) => f.size > 0 || f.type);
    if (!files.length) return toast(T('Foldery trzeba wysłać jako pliki lub archiwum ZIP'), true);
    const r = await safe(() => api.uploadFiles(files, destRel, (i, n, name) => { if (n > 1) toast(T('Wysyłam {0} z {1}: {2}', { 0: i + 1, 1: n, 2: name }), false, null, 60000); }));
    if (r) { toast(T('Wysłano {0} {1} do „{2}”', { 0: (r.length), 1: (r.length === 1 ? T('element') : T('elementy')), 2: (folderLabel(destRel)) })); await reload(); }
    return;
  }
  const paths = [...fileList].map((f) => api.pathForFile(f)).filter(Boolean);
  if (!paths.length) return;
  const r = await safe(() => api.importFiles(paths, destRel));
  if (r) { toast(T('Skopiowano {0} {1} do „{2}”', { 0: (r.length), 1: (r.length === 1 ? T('element') : T('elementy')), 2: (folderLabel(destRel)) })); await reload(); }
}

// zewnętrzne pliki upuszczone na siatkę -> bieżący folder
const mainEl = $('#main');
let dragDepth = 0;
mainEl.addEventListener('dragenter', (e) => {
  if (!lib || !e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes('application/x-modelvault')) return;
  dragDepth++;
  $('#dropTarget').textContent = folderLabel(currentDropFolder());
  $('#dropOverlay').hidden = false;
});
mainEl.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#dropOverlay').hidden = true; } });
mainEl.addEventListener('dragover', (e) => { if (lib && e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
mainEl.addEventListener('drop', async (e) => {
  e.preventDefault(); dragDepth = 0; $('#dropOverlay').hidden = true;
  if (!lib || e.dataTransfer.types.includes('application/x-modelvault')) return;
  if (e.dataTransfer.files.length) await importDropped(e.dataTransfer.files, currentDropFolder());
});
const currentDropFolder = () => st.special === 'folder' ? st.folder : '';

// ---------- operacje ----------
async function moveItems(rels, dest) {
  rels = rels.filter((r) => parentOf(r) !== dest && r !== dest);
  if (!rels.length) return;
  const moved = await safe(() => api.move(rels, dest));
  if (!moved) return;
  const wasSel = rels.filter((r) => sel.has(r));
  rels.forEach((r) => sel.delete(r));
  if (focused && rels.includes(focused)) focused = moved[rels.indexOf(focused)] || null;
  wasSel.forEach((r) => { const i = rels.indexOf(r); if (moved[i]) sel.add(moved[i]); });
  toast(T('Przeniesiono {0} → {1}', { 0: (moved.length), 1: (folderLabel(dest)) }));
  // zachowaj miniatury
  rels.forEach((r, i) => { if (thumbs.has(r) && moved[i]) thumbs.set(moved[i], thumbs.get(r)); if (moved[i]) remapOrder(r, moved[i]); });
  await reload();
}
async function renameItem(rel, isFolder) {
  const name = await promptModal(isFolder ? T('Zmień nazwę folderu') : T('Zmień nazwę pliku'), baseName(rel), T('Zmień'), !isFolder);
  if (!name || name === baseName(rel)) return;
  const nr = await safe(() => api.rename(rel, name));
  if (!nr) return;
  remapOrder(rel, nr);
  if (isFolder) {
    if (st.folder === rel || st.folder.startsWith(rel + '/')) st.folder = nr + st.folder.slice(rel.length);
    if (st.expanded.has(rel)) { st.expanded.delete(rel); st.expanded.add(nr); ls.set('mv.expanded', [...st.expanded]); }
  } else {
    if (sel.has(rel)) { sel.delete(rel); sel.add(nr); }
    if (focused === rel) focused = nr;
  }
  await reload();
}
async function newFolder(parent) {
  const name = await promptModal(T('Nowy folder w „{0}”', { 0: (folderLabel(parent)) }), '', T('Utwórz'));
  if (!name) return;
  const r = await safe(() => api.createFolder(parent, name));
  if (r) { if (parent) { st.expanded.add(parent); ls.set('mv.expanded', [...st.expanded]); } await reload(); }
}
async function trashItems(rels, isFolder) {
  if (!rels.length) return;
  const what = isFolder ? T('folder „{0}” razem z zawartością', { 0: (esc(baseName(rels[0]))) }) : rels.length === 1 ? `„${esc(baseName(rels[0]))}”` : T('{0} pliki', { 0: (rels.length) });
  if (!(await confirmModal(T('Przenieść do Kosza?'), T('Przeniesiesz {0} do Kosza systemu. Możesz to przywrócić z Kosza.', { 0: (what) }), T('Do Kosza')))) return;
  const ok = await safe(() => api.trash(rels));
  if (!ok) return;
  rels.forEach((r) => sel.delete(r));
  if (rels.includes(focused)) focused = null;
  if (isFolder && (st.folder === rels[0] || st.folder.startsWith(rels[0] + '/'))) st.folder = parentOf(rels[0]);
  toast(T('Przeniesiono do Kosza'));
  await reload();
}
async function setMeta(rel, patch) {
  const m = await safe(() => api.setMeta(rel, patch));
  if (m === undefined) return;
  if (m) lib.meta[rel] = m; else delete lib.meta[rel];
}
async function setMetaMany(rels, fn) {
  for (const r of rels) await setMeta(r, fn(metaOf(r)));
  renderSidebar(); renderGrid(); renderDetail();
}

// ---------- grid ----------
const io = new IntersectionObserver((entries) => {
  for (const en of entries) if (en.isIntersecting) { io.unobserve(en.target); requestThumb(en.target.dataset.rel, true); }
}, { root: $('#grid'), rootMargin: '300px' });

function renderGrid() {
  const grid = $('#grid'), empty = $('#empty');
  const VIEWS = ['order', 'orders', 'stock', 'clients', 'queue', 'calendar'];
  const view = (lib || st.special === 'stock' || st.special === 'clients' || st.special === 'calendar') && VIEWS.includes(st.special) ? st.special : null;
  for (const v of VIEWS) $('#' + v).hidden = view !== v;
  document.body.classList.toggle('wide-view', view === 'calendar'); // kalendarz potrzebuje miejsca – bez panelu podglądu
  grid.hidden = !!view;
  $('#crumbs').hidden = !!view && view !== 'order';
  if (view) {
    io.disconnect(); empty.hidden = true; visible = computeVisible(); renderCrumbs();
    ({ order: renderOrder, orders: renderOrders, stock: renderStock, clients: renderClients, queue: renderQueue, calendar: renderCalendar })[view]();
    return;
  }
  if (st.special === 'dups' && lib) {
    computeDups();
    if (dupState.computing || !dupState.groups) { grid.innerHTML = ''; renderCrumbs(); empty.hidden = false; empty.innerHTML = `<div><span class="spin" style="display:inline-block;width:22px;height:22px;border:2px solid var(--line-2);border-top-color:var(--accent);border-radius:50%;animation:spin .8s linear infinite"></span><br><br>${T('Porównuję zawartość plików…')}</div>`; return; }
  }
  io.disconnect();
  visible = computeVisible();
  renderCrumbs();
  if (!lib) {
    grid.innerHTML = '';
    empty.hidden = false;
    empty.innerHTML = `<div><div class="welcome-art"></div><div class="big">${T('Witaj w ModelVault')}</div>${T('Wskaż folder, w którym trzymasz modele do druku 3D.')}<br>${T('Podfoldery staną się kategoriami — wszystko dalej działa też w Eksploratorze.')}<br><button class="btn primary" id="chooseBtn">${T('Wybierz folder biblioteki')}</button></div>`;
    $('#chooseBtn').onclick = chooseLibrary;
    return;
  }
  empty.hidden = visible.length > 0;
  if (!visible.length) empty.innerHTML = st.special === 'dups' ? `<div><div class="big">${T('Brak duplikatów')}</div>${T('Nie znalazłem plików o identycznej zawartości.')}</div>` : `<div><div class="big">${T('Pusto')}</div>${st.search || st.tag || st.format !== 'all' ? T('Nic nie pasuje do filtrów.') : T('Przeciągnij tu pliki STL / 3MF / OBJ / G-code, aby je dodać.')}</div>`;
  grid.innerHTML = visible.map((f) => {
    const m = lib.meta[f.rel] || {};
    const t = thumbs.get(f.rel);
    const img = t && t !== 'none' ? `<img src="${t}" class="${f.image ? 'photo' : ''}" draggable="false">` : t === 'none' ? `<span class="ph">${esc(f.ext)}</span>` : '<span class="spin"></span>';
    const dg = st.special === 'dups' ? dupState.byRel.get(f.rel) : undefined;
    const flags = cardFlags(f, m, dg);
    const dots = (m.tags || []).slice(0, 5).map((tg) => `<i style="background:${tagColor(tg)}" title="${esc(tg)}"></i>`).join('');
    return `<div class="card ${sel.has(f.rel) ? 'sel' : ''}" data-rel="${esc(f.rel)}" draggable="true" title="${esc(f.rel)}">
      <div class="thumb">${img}<div class="badges"><span class="ext ${esc(f.ext)}">${esc(f.ext)}</span><span class="flags">${flags}</span></div></div>
      <div class="info"><div class="name">${esc(f.name.replace(/\.[^.]+$/, ''))}</div><div class="sub"><span>${fmtSize(f.size)}</span>${st.special !== 'folder' || st.recursive ? `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(f.dir ? baseName(f.dir) : '')}</span>` : ''}<span class="dots">${dots}</span></div></div>
    </div>`;
  }).join('');
  grid.querySelectorAll('.card').forEach((c) => { if (!thumbs.has(c.dataset.rel)) io.observe(c); });
}

function renderCrumbs() {
  const el = $('#crumbs');
  if (!lib) { el.innerHTML = ''; return; }
  let h = '';
  if (st.special === 'folder') {
    const parts = st.folder ? st.folder.split('/') : [];
    h += `<span class="c ${parts.length ? '' : 'cur'}" data-c="">${T('Biblioteka')}</span>`;
    parts.forEach((p, i) => { const rel = parts.slice(0, i + 1).join('/'); h += `<span class="sep">/</span><span class="c ${i === parts.length - 1 ? 'cur' : ''}" data-c="${esc(rel)}">${esc(p)}</span>`; });
    h += `<label><input type="checkbox" id="recur" ${st.recursive ? 'checked' : ''}>${T('z podfolderami')}</label>`;
  } else {
    const names = { all: T('Wszystkie modele'), fav: T('Ulubione'), todo: T('Do wydruku'), printed: T('Wydrukowane'), untagged: T('Bez tagów'), order: T('Wycena zamówienia'), dups: T('Duplikaty'), orders: T('Zamówienia'), stock: T('Magazyn'), inbox: T('Do posortowania') };
    if (st.special === 'coll') { const c = collections().find((x) => x.id === st.coll); names.coll = c ? T('Kolekcja: {0}', { 0: (c.name) }) : T('Kolekcja'); }
    h += `<span class="c cur">${names[st.special]}</span>`;
  }
  if (st.tag) h += `<span class="sep">·</span><span class="tag active" id="clearTag"><span class="dot" style="background:${tagColor(st.tag)}"></span>${esc(st.tag)} <span class="x">✕</span></span>`;
  if (st.special === 'dups' && dupState.groups) {
    const waste = dupState.groups.reduce((a, g) => a + g[0].size * (g.length - 1), 0);
    h += `<span class="sep">·</span><span class="muted-note" style="padding:0">${T('{0} grup identycznych plików · do odzyskania {1}', { 0: (dupState.groups.length), 1: (fmtSize(waste)) })}</span>`;
  }
  h += `<span class="info">${visible.length} ${visible.length === 1 ? T('model') : T('modeli')}${sel.size > 1 ? ` · ${T('zaznaczono {0}', { 0: sel.size })}` : ''}</span>`;
  el.innerHTML = h;
  el.querySelectorAll('[data-c]').forEach((c) => {
    c.onclick = () => setView({ special: 'folder', folder: c.dataset.c });
    makeDropTarget(c, c.dataset.c);
  });
  const rc = $('#recur'); if (rc) rc.onchange = () => { st.recursive = rc.checked; ls.set('mv.recursive', st.recursive); renderGrid(); };
  const ct = $('#clearTag'); if (ct) ct.onclick = () => setView({ tag: null });
}

function updateSelectionClasses() {
  document.querySelectorAll('#grid .card').forEach((c) => c.classList.toggle('sel', sel.has(c.dataset.rel)));
  const info = document.querySelector('#crumbs .info');
  if (info) info.textContent = `${visible.length} ${visible.length === 1 ? T('model') : T('modeli')}${sel.size > 1 ? ` · ${T('zaznaczono {0}', { 0: sel.size })}` : ''}`;
}

const grid = $('#grid');
grid.addEventListener('click', (e) => {
  const card = e.target.closest('.card');
  if (!card) { if (e.target === grid) { sel.clear(); focused = null; updateSelectionClasses(); renderDetail(); } return; }
  selectCard(card.dataset.rel, e);
});
grid.addEventListener('dblclick', (e) => { const card = e.target.closest('.card'); if (card) openDefault([card.dataset.rel]); });
grid.addEventListener('dragstart', (e) => {
  const card = e.target.closest('.card'); if (!card) return;
  const rel = card.dataset.rel;
  if (!sel.has(rel)) { sel.clear(); sel.add(rel); focused = rel; updateSelectionClasses(); renderDetail(); }
  document.querySelectorAll('#grid .card.sel').forEach((c) => c.classList.add('dragging'));
  startDrag(e, [...sel], 'files');
});
grid.addEventListener('contextmenu', (e) => {
  const card = e.target.closest('.card');
  e.preventDefault();
  if (!card) { if (lib) folderMenu(currentDropFolder(), e.clientX, e.clientY); return; }
  const rel = card.dataset.rel;
  if (!sel.has(rel)) { sel.clear(); sel.add(rel); focused = rel; updateSelectionClasses(); renderDetail(); }
  const rels = [...sel];
  const one = rels.length === 1;
  const items = [];
  items.push(...openMenuItems(rels));
  items.push('-');
  if (one && !WEB) items.push({ label: T('Pokaż w Eksploratorze'), action: () => api.reveal(rel) });
  if (WEB) items.push({ label: rels.length > 1 ? T('Pobierz pliki') : T('Pobierz plik'), action: () => api.download(rels) });
  items.push({ label: T('Przenieś do…'), action: async () => { const d = await pickFolderModal(one ? T('Przenieś „{0}”', { 0: (baseName(rel)) }) : T('Przenieś {0} pliki', { 0: (rels.length) })); if (d !== null) await moveItems(rels, d); } });
  if (one) items.push({ label: T('Zmień nazwę…'), hint: 'F2', action: () => renameItem(rel, false) });
  items.push('-');
  const allFav = rels.every((r) => metaOf(r).favorite);
  items.push({ label: allFav ? T('Usuń z ulubionych') : T('Dodaj do ulubionych'), hint: 'F', action: () => setMetaMany(rels, () => ({ favorite: !allFav })) });
  items.push({ label: T('Oznacz: do wydruku'), action: () => setStatus(rels, 'todo') });
  items.push({ label: T('Oznacz: wydrukowane'), action: () => setStatus(rels, 'printed') });
  items.push({ label: T('Dodaj tag…'), action: () => bulkTag(rels) });
  items.push({ label: T('Dodaj do wyceny'), action: () => addToOrder(rels) });
  items.push({ label: T('Zaplanuj druk…'), action: () => planModal(null, { rels }) });
  items.push({ label: T('Dodaj do kolekcji…'), action: () => pickCollectionModal(rels) });
  if (st.special === 'coll') items.push({ label: T('Usuń z tej kolekcji'), action: () => removeFromCollection(st.coll, rels) });
  if (one) items.push({ label: T('Odśwież miniaturę'), action: () => { thumbs.delete(rel); requestThumb(rel, true, true); } });
  items.push('-', { label: T('Usuń (do Kosza)'), hint: 'Del', danger: true, action: () => trashItems(rels, false) });
  ctxMenu(e.clientX, e.clientY, items);
});

function selectCard(rel, e) {
  if (e && (e.ctrlKey || e.metaKey)) { sel.has(rel) ? sel.delete(rel) : sel.add(rel); anchor = rel; }
  else if (e && e.shiftKey && anchor) {
    const a = visible.findIndex((f) => f.rel === anchor), b = visible.findIndex((f) => f.rel === rel);
    if (a >= 0 && b >= 0) { sel.clear(); for (let i = Math.min(a, b); i <= Math.max(a, b); i++) sel.add(visible[i].rel); }
  } else { sel.clear(); sel.add(rel); anchor = rel; }
  focused = sel.has(rel) ? rel : [...sel].pop() || null;
  updateSelectionClasses();
  renderDetail();
  document.querySelector(`#grid .card[data-rel="${CSS.escape(rel)}"]`)?.scrollIntoView({ block: 'nearest' });
}

async function bulkTag(rels) {
  const t = await promptModal(T('Dodaj tag do {0} {1}', { 0: (rels.length), 1: (rels.length === 1 ? T('pliku') : T('plików')) }), '', T('Dodaj'));
  if (!t) return;
  const tags = t.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  await setMetaMany(rels, (m) => ({ tags: [...new Set([...(m.tags || []), ...tags])] }));
}

// ---------- miniatury ----------
const queue = [];
let busy = false;
function cardFlags(f, m = lib.meta[f.rel] || {}, dg = st.special === 'dups' ? dupState.byRel.get(f.rel) : undefined) {
  const col = ls.get(colorsKey(f), null);
  const nCol = col && col.slots ? col.slots.length : 1;
  const fit = fitOf(f);
  const stt = ls.get(statsKey(f), null);
  const failed = f.viewable && stt && stt.failed;
  return `${failed ? `<span class="flag err" title="${esc(T('Nie udało się odczytać pliku — może być uszkodzony') + (stt.error ? ': ' + stt.error : ''))}">!</span>` : ''}${fit && !fit.fits ? `<span class="flag big" title="${esc(fitTitle(fit))}">⤢</span>` : ''}${dg !== undefined ? `<span class="flag dup">#${dg + 1}</span>` : ''}${nCol > 1 ? `<span class="flag mc" title="${T('{0} kolory', { 0: (nCol) })}">${(col.slots.slice(0, 4).map((x, i) => `<i style="background:${esc(x.hex || PALETTE[i % PALETTE.length])}"></i>`).join(''))}</span>` : ''}${m.source ? `<span class="flag src" title="${T('Ma link do źródła')}">↗</span>` : ''}${m.favorite ? '<span class="flag fav">★</span>' : ''}${m.status === 'todo' ? '<span class="flag todo">◷</span>' : ''}${m.status === 'printed' ? '<span class="flag printed">✓</span>' : ''}`;
}
function refreshCardFlags(rel) {
  const card = document.querySelector(`#grid .card[data-rel="${CSS.escape(rel)}"] .flags`);
  const f = lib && lib.files.find((x) => x.rel === rel);
  if (card && f) card.innerHTML = cardFlags(f);
}
function setCardThumb(rel) {
  refreshCardFlags(rel);
  const ot = document.querySelector(`#order tr[data-rel="${CSS.escape(rel)}"] .o-thumb`);
  const tv = thumbs.get(rel);
  if (ot && tv && tv !== 'none') ot.innerHTML = `<img src="${tv}">`;
  const card = document.querySelector(`#grid .card[data-rel="${CSS.escape(rel)}"] .thumb`);
  if (!card) return;
  const t = thumbs.get(rel);
  const f = lib.files.find((x) => x.rel === rel);
  const old = card.querySelector('img, .ph, .spin');
  const el = t && t !== 'none' ? Object.assign(document.createElement('img'), { src: t, className: f && f.image ? 'photo' : '', draggable: false }) : Object.assign(document.createElement('span'), { className: 'ph', textContent: f ? f.ext : '' });
  old ? old.replaceWith(el) : card.prepend(el);
}
async function requestThumb(rel, priority, force = false) {
  const f = lib && lib.files.find((x) => x.rel === rel);
  if (!f) return;
  if (!force && thumbs.has(rel)) return setCardThumb(rel);
  if (f.image) {
    const url = await api.readImage(f.image).catch(() => null);
    thumbs.set(rel, url || 'none'); return setCardThumb(rel);
  }
  if (!force) {
    const cached = await api.getThumb(f.rel, f.mtime, f.size, thumbKeyFor(f)).catch(() => null);
    if (cached) { thumbs.set(rel, cached); return setCardThumb(rel); }
  }
  if (!f.viewable || f.size > 150 * 1048576) { thumbs.set(rel, 'none'); return setCardThumb(rel); }
  if (!queue.includes(rel)) priority ? queue.unshift(rel) : queue.push(rel);
  pump();
}
function gcodeThumb(buf) {
  const head = new TextDecoder().decode(buf.slice(0, Math.min(buf.byteLength, 2_000_000)));
  const re = /; thumbnail(?:_PNG)? begin (\d+)x(\d+) \d+\r?\n([\s\S]*?); thumbnail(?:_PNG)? end/g;
  let best = null, m;
  while ((m = re.exec(head))) { const area = +m[1] * +m[2]; if (!best || area > best.area) best = { area, data: m[3].replace(/[;\s]/g, '') }; }
  return best ? 'data:image/png;base64,' + best.data : null;
}
async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const rel = queue.shift();
    const f = lib && lib.files.find((x) => x.rel === rel);
    if (!f) continue;
    let url = null;
    try {
      const buf = await api.readFile(rel);
      if (f.ext === '3mf') url = extract3mfThumbnail(buf);
      if (f.ext === 'gcode') url = gcodeThumb(buf);
      if (!url) {
        await new Promise((r) => setTimeout(r, 0));
        const parsed = parseModel(f.ext, buf, parseOpts(f));
        try { storeParsedAnalysis(f, parsed); } catch (e) { console.warn(e); }
        url = renderThumbnail(parsed, 320, slotColors(f, true), thumbSpecFor(f));
      }
      if (url) api.putThumb(f.rel, f.mtime, f.size, thumbKeyFor(f), url).catch(() => {});
    } catch (e) {
      console.warn('thumb', rel, e.message);
      const prev = ls.get(statsKey(f), null);
      if (f.viewable && (!prev || prev.failed)) ls.set(statsKey(f), { failed: true, error: e.message });
    }
    thumbs.set(rel, url || 'none');
    setCardThumb(rel);
    // wymiary (obszar roboczy) i kolory dla plików z gotową miniaturą liczymy w tle
    if (f.viewable && !ls.get(statsKey(f), null)) ensureAnalysis(f).then(() => refreshCardFlags(rel));
  }
  busy = false;
}

// ---------- dane do wyceny (gramy / czas / filament / kolory) ----------
function statsKey(f) { return `mv.stats3:${f.rel}:${f.mtime}:${f.size}`; }
const slicerKey = (f) => `mv.slicer2:${f.rel}:${f.mtime}:${f.size}`;
const colorsKey = (f) => `mv.colors3:${f.rel}:${f.mtime}:${f.size}${metaOf(f.rel).splitObjects ? '|obj' : ''}`;
/** Opcje parsowania pliku: „kolory po obiektach” włączone w panelu modelu. */
const parseOpts = (f) => (metaOf(f.rel).splitObjects && f.ext === '3mf' ? { byObject: true } : {});

function nearestFilament(hex) {
  if (!hex) return null;
  let best = null, bd = Infinity;
  for (const fl of S.filaments) { if (!fl.hex) continue; const d = hexDist(hex, fl.hex); if (d < bd) { bd = d; best = fl; } }
  return bd < 180 ? best : null;
}
/** Kolory slotów do podglądu/miniatur */
function slotColors(f, forThumb = false) {
  const c = ls.get(colorsKey(f), null);
  const slots = c && c.slots && c.slots.length ? c.slots : [{}];
  const multi = slots.length > 1;
  const d = forThumb ? null : printData(f);
  return slots.map((sl, i) => {
    if (!forThumb && S.appearance.useFilamentColor && d.parts[i] && (d.parts[i].filamentSet || (multi && d.parts[i].auto)) && d.parts[i].filament?.hex) return d.parts[i].filament.hex;
    if (multi) return sl.hex || PALETTE[i % PALETTE.length];
    return S.appearance.modelColor;
  });
}

/** Liczba zmian koloru z zakresów wysokości slotów: w każdej warstwie (k kolorów) – k-1 zmian. */
function estimateChanges(slots) {
  const geo = slots.filter((s) => Number.isFinite(s.zMin) && Number.isFinite(s.zMax) && s.zMax > s.zMin);
  if (geo.length < 2) return { changes: 0, presence: slots.map(() => 0) };
  const lh = Math.max(0.05, Number(P().layerHeight) || 0.2);
  const z0 = Math.min(...geo.map((s) => s.zMin)), z1 = Math.max(...geo.map((s) => s.zMax));
  const layers = Math.min(20000, Math.ceil((z1 - z0) / lh));
  let changes = 0;
  const presence = slots.map(() => 0);
  for (let L = 0; L < layers; L++) {
    const z = z0 + (L + 0.5) * lh;
    let k = 0;
    slots.forEach((s, i) => { if (Number.isFinite(s.zMin) && z >= s.zMin && z <= s.zMax) { k++; presence[i]++; } });
    if (k > 1) changes += k - 1;
  }
  return { changes, presence };
}

/**
 * Dane do wyceny pliku. Zwraca:
 * { parts:[{slot, name, fileHex, filament, filamentSet, auto, grams, gramsSrc}], grams, minutes, gramsSrc, minutesSrc,
 *   multi, changes, purgeG, changeMin, filament (pierwszy), filamentSet }
 */
function printData(f) {
  const m = metaOf(f.rel).print || {};
  const col = ls.get(colorsKey(f), null);
  const slots = col && col.slots && col.slots.length ? col.slots : [{ key: 's0', name: '', hex: null }];
  const multi = slots.length > 1;
  const sl = ls.get(slicerKey(f), null);
  let stats = ls.get(statsKey(f), null); if (stats && stats.failed) stats = null;
  const p = P();

  // filament per slot
  const parts = slots.map((s, i) => {
    const ov = (m.slots && m.slots[i]) || {};
    const setId = ov.filamentId || (i === 0 ? m.filamentId : null);
    let filament = filamentById(setId), filamentSet = !!filament, auto = false;
    if (!filament && multi) { filament = nearestFilament(s.hex); auto = !!filament; }
    if (!filament) filament = defaultFilament();
    return { slot: i, name: s.name || (multi ? T('Kolor {0}', { 0: (i + 1) }) : ''), fileHex: s.hex || null, filament, filamentSet, auto, grams: null, gramsSrc: null, manual: ov.grams != null ? ov.grams : null };
  });
  const density = parts[0].filament ? Number(parts[0].filament.density) || 1.24 : 1.24;

  // czas / zmiany koloru
  let changes = 0, changeSrc = null, presence = slots.map(() => 1);
  if (multi) {
    if (col && Number.isFinite(col.toolChanges) && col.toolChanges > 0) { changes = col.toolChanges; changeSrc = 'G-code'; }
    else { const e = estimateChanges(slots); changes = e.changes; presence = e.presence; changeSrc = 'szacunek'; }
  }

  // gramy per slot
  const perSlot = col && col.perSlotGrams && col.perSlotGrams.some((x) => x != null) ? col.perSlotGrams : null;
  let purgeG = 0;
  if (!multi) {
    const pt = parts[0];
    if (m.grams != null) { pt.grams = m.grams; pt.gramsSrc = 'ręcznie'; }
    else if (sl && sl.grams != null) { pt.grams = sl.grams; pt.gramsSrc = sl.source; }
    else if (sl && sl.lengthMm != null) { pt.grams = sl.lengthMm * Math.PI * 0.875 * 0.875 / 1000 * density; pt.gramsSrc = sl.source; }
    else if (stats && stats.volume) { pt.grams = stats.volume * density * p.estFill; pt.gramsSrc = 'szacunek'; }
  } else {
    // udziały z geometrii
    const total = (sl && sl.grams != null) ? sl.grams : (stats && stats.volume ? stats.volume * density * p.estFill : null);
    const fromSlicerTotal = !!(sl && sl.grams != null);
    const paintG = slots.map((s, i) => (s.paintArea || 0) / 100 * (p.paintWall / 10) * (Number(parts[i].filament?.density) || density));
    const volSum = slots.reduce((a, s) => a + (s.vol || 0), 0);
    const areaSum = slots.reduce((a, s) => a + (s.area || 0), 0);
    let est = slots.map(() => 0);
    if (total != null) {
      const rest = Math.max(0, total - paintG.reduce((a, b) => a + b, 0));
      est = slots.map((s, i) => paintG[i] + (volSum > 0 ? rest * (s.vol || 0) / volSum : areaSum > 0 ? rest * (s.area || 0) / areaSum : rest / slots.length));
    }
    if (!fromSlicerTotal && !perSlot) {
      purgeG = changes * p.purgePerChange;
      const pres = presence.reduce((a, b) => a + b, 0) || 1;
      est = est.map((g, i) => g + purgeG * (presence[i] / pres));
    }
    parts.forEach((pt, i) => {
      if (pt.manual != null) { pt.grams = pt.manual; pt.gramsSrc = 'ręcznie'; }
      else if (perSlot && perSlot[i] != null) { pt.grams = perSlot[i]; pt.gramsSrc = col.perSlotSource || (sl && sl.source) || 'slicer'; }
      else if (total != null) { pt.grams = est[i]; pt.gramsSrc = fromSlicerTotal ? `${sl.source}|split` : 'szacunek'; }
    });
  }
  const has = parts.some((x) => x.grams != null);
  const grams = has ? parts.reduce((a, x) => a + (x.grams || 0), 0) : null;
  const srcs = [...new Set(parts.map((x) => x.gramsSrc).filter(Boolean))];
  const gramsSrc = srcs.length === 1 ? srcs[0] : srcs.length ? 'mieszane' : null;

  let minutes = null, minutesSrc = null;
  const changeMin = changeSrc === 'szacunek' || (changeSrc === 'G-code' && !(sl && sl.minutes != null)) ? changes * p.changeTimeSec / 60 : 0;
  if (m.minutes != null) { minutes = m.minutes; minutesSrc = 'ręcznie'; }
  else if (sl && sl.minutes != null) { minutes = sl.minutes; minutesSrc = sl.source; }
  else if (grams != null && p.estGramsPerHour > 0) { minutes = (grams - purgeG) / p.estGramsPerHour * 60 + changeMin; minutesSrc = 'szacunek'; }

  const plates = stats && stats.plates ? stats.plates.length : 1;
  return { plates, plateList: stats && stats.plates ? stats.plates : null, parts, grams, minutes, gramsSrc, minutesSrc, multi, changes, changeSrc, purgeG, changeMin: minutesSrc === 'szacunek' ? changeMin : 0, filament: parts[0].filament, filamentSet: parts[0].filamentSet };
}

// analiza w tle (dane ze slicera + objętość + kolory), po jednym pliku naraz
let analysisChain = Promise.resolve();
const analyzing = new Set();
function ensureAnalysis(f) {
  const needSl = (f.ext === 'gcode' || f.ext === '3mf') && ls.get(slicerKey(f), undefined) === undefined;
  const needSt = f.viewable && f.ext !== 'gcode' && !ls.get(statsKey(f), null);
  const needCol = f.viewable && ls.get(colorsKey(f), undefined) === undefined;
  if ((!needSl && !needSt && !needCol) || analyzing.has(f.rel) || f.size > 250 * 1048576) return Promise.resolve(false);
  analyzing.add(f.rel);
  const job = analysisChain.then(async () => {
    try {
      const buf = await api.readFile(f.rel);
      if (needSl) ls.set(slicerKey(f), (f.ext === 'gcode' ? slicerInfoFromGcode(buf) : slicerInfoFrom3mf(buf)) || null);
      if (f.ext === 'gcode') {
        if (needCol) {
          const ci = f.size < 150 * 1048576 ? gcodeColorInfo(new TextDecoder().decode(buf)) : null;
          ls.set(colorsKey(f), ci ? { slots: ci.slots, perSlotGrams: ci.perSlotGrams, perSlotSource: 'G-code', toolChanges: ci.toolChanges } : null);
        }
      } else if (needSt || needCol) {
        await new Promise((r) => setTimeout(r, 0));
        const parsed = parseModel(f.ext, buf, parseOpts(f));
        storeParsedAnalysis(f, parsed);
      }
      return true;
    } catch (e) {
      console.warn('analysis', f.rel, e);
      if (needSl && ls.get(slicerKey(f), undefined) === undefined) ls.set(slicerKey(f), null);
      if (needSt && !ls.get(statsKey(f), null)) ls.set(statsKey(f), { failed: true, error: e.message });
      if (needCol && ls.get(colorsKey(f), undefined) === undefined) ls.set(colorsKey(f), null);
      return false;
    } finally { analyzing.delete(f.rel); }
  });
  analysisChain = job.catch(() => {});
  return job;
}
function storeParsedAnalysis(f, parsed) {
  const prev = ls.get(statsKey(f), null);
  if (!prev || prev.failed) ls.set(statsKey(f), { ...computeStats(parsed.object, parsed.isGcode, parsed.zUp), plates: parsed.plates && parsed.plates.length > 1 ? parsed.plates : null });
  if (ls.get(colorsKey(f), undefined) === undefined || parsed.isGcode) {
    const slots = slotGeomStats(parsed).map((x) => ({ key: x.key, ext: x.ext ?? null, name: x.name || '', hex: x.hex || null, area: x.area, vol: x.vol, paintArea: x.paintArea || 0, zMin: x.zMin, zMax: x.zMax }));
    const info = parsed.info || {};
    ls.set(colorsKey(f), {
      slots,
      perSlotGrams: info.slice ? info.slice.perSlotGrams : info.perSlotGrams || null,
      perSlotSource: info.slice ? '3MF (slicer)' : info.perSlotGrams ? 'G-code' : null,
      toolChanges: info.toolChanges ?? null,
      objects: info.objects || null,
    });
  }
}

function filamentOptions(selId, withDefault = true, short = false) {
  const def = defaultFilament();
  return (withDefault ? `<option value="">${short ? T('Domyślny') : T('Domyślny ({0})', { 0: (esc(def ? filLabel(def) : '—')) })}</option>` : '') +
    S.filaments.map((fl) => `<option value="${esc(fl.id)}" ${fl.id === selId ? 'selected' : ''}>${esc(filLabel(fl))}${short ? '' : ` · ${fmtNum(fl.pricePerKg)} ${esc(cur())}/kg`}</option>`).join('');
}

function breakdownHtml(r, opts = {}) {
  const c = cur();
  const row = (k, sub, v, cls = '') => `<div class="br ${cls}"><span>${k}${sub ? `<small>${sub}</small>` : ''}</span><b>${fmtMoney(v, c)}</b></div>`;
  const p = P();
  return `<div class="breakdown">
    ${row(T('Filament'), `${fmtNum(r.grams, 0)} g`, r.filament)}
    ${row(T('Prąd'), `${fmtNum(r.kWh, 2)} kWh`, r.energy)}
    ${row(T('Eksploatacja drukarki'), `${fmtNum(r.hours, 2)} h`, r.wear)}
    ${row(T('Twój czas'), `${fmtNum(r.laborH, 2)} h`, r.labor)}
    ${row(T('Bufor na awarie'), `${Math.round(p.buffer * 100)}%`, r.buffer)}
    ${row(T('Koszt'), '', r.cost, 'total')}
    ${(p.margin > 0 || p.roundTo > 0) ? row(T('Cena dla klienta'), p.margin > 0 ? T('marża {0}%', { 0: (Math.round(p.margin * 100)) }) : T('zaokrąglone'), r.price, 'price') : ''}
  </div>`;
}

// ---------- zamówienie ----------
const order = () => S.order;
let orderSeq = Date.now();
function addToOrder(rels) {
  for (const rel of rels) {
    const ex = order().items.find((i) => i.rel === rel);
    if (ex) ex.qty = (Number(ex.qty) || 0) + 1;
    else order().items.push({ id: 'i' + (orderSeq++).toString(36), rel, qty: 1, copies: copiesOf((metaOf(rel).print || {}).copies) });
  }
  saveSettings();
  updateOrderCount();
  toast(rels.length === 1 ? T('Dodano „{0}” do wyceny', { 0: (baseName(rels[0])) }) : T('Dodano {0} pliki do wyceny', { 0: (rels.length) }));
  if (st.special === 'order') renderOrder();
}
function updateOrderCount() { const el = $('#orderCount'); if (el) el.textContent = order().items.reduce((a, i) => a + (Number(i.qty) || 0), 0); }
function remapOrder(oldRel, newRel) {
  let ch = false;
  for (const it of order().items) {
    if (!it.rel) continue;
    if (it.rel === oldRel) { it.rel = newRel; ch = true; }
    else if (it.rel.startsWith(oldRel + '/')) { it.rel = newRel + it.rel.slice(oldRel.length); ch = true; }
  }
  if (ch) saveSettings();
}
function orderLines() {
  return order().items.map((it) => {
    if (it.rel) {
      const f = lib && lib.files.find((x) => x.rel === it.rel);
      if (!f) return { it, missing: true, name: baseName(it.rel), grams: 0, minutes: 0, qty: 0, parts: [], filament: null };
      const d = printData(f);
      return withCopies({ it, f, name: f.name.replace(/\.[^.]+$/, ''), ...d, qty: Number(it.qty) || 0 }, it.copies);
    }
    const fl = filamentById(it.filamentId) || defaultFilament();
    return withCopies({ it, name: it.name || T('Pozycja'), grams: it.grams ?? null, minutes: it.minutes ?? null, filament: fl, filamentSet: !!filamentById(it.filamentId), gramsSrc: 'ręcznie', minutesSrc: 'ręcznie', qty: Number(it.qty) || 0, parts: [{ slot: 0, filament: fl, grams: it.grams ?? null }], multi: false }, it.copies);
  });
}
/**
 * Wiele sztuk na jednej płycie: gramy, czas i filament jednego wydruku = wartości jednej sztuki × liczba sztuk.
 * Czas obsługi i energia na start liczą się raz na wydruk (płytę), więc partia wychodzi taniej niż osobne wydruki.
 * Wartości jednej sztuki zostają w unitGrams / unitMinutes (do wyświetlania i edycji).
 */
const qtyTxt = (qty, copies) => ((copies || 1) > 1 ? ` – ${T('{0} × {1} szt.', { 0: qty, 1: copies })}` : qty > 1 ? ` ×${qty}` : '');
const copiesOf = (v) => Math.max(1, Math.min(9999, Math.round(Number(v) || 1)));
function withCopies(l, copies) {
  const c = copiesOf(copies);
  l.copies = c; l.unitGrams = l.grams; l.unitMinutes = l.minutes;
  l.pieces = l.qty * c;
  if (c > 1) {
    if (l.grams != null) l.grams *= c;
    if (l.minutes != null) l.minutes *= c;
    l.parts = l.parts.map((p) => ({ ...p, unitGrams: p.grams, grams: p.grams != null ? p.grams * c : p.grams }));
    if (l.purgeG) l.purgeG *= c;
  }
  return l;
}
/** Sprawdzenie partii dla pliku: ile sztuk zmieści się na płycie najlepszej z drukarek. */
function batchOf(f, copies) { return f && f.viewable ? checkBatch(fileStats(f), copies, myPrinters(), P().arrangeGap ?? 5) : null; }
function batchWarnText(name, b) {
  return b.tooTall || !b.capacity
    ? T('{0}: element nie mieści się na płycie {1}', { 0: name, 1: printerTitle(b.printer) })
    : T('{0}: na płycie {1} zmieści się {2} szt., a ustawiono {3} – potrzebne płyty: {4}', { 0: name, 1: printerTitle(b.printer), 2: b.capacity, 3: b.copies, 4: b.platesNeeded });
}
const lineItem = (l) => ({ parts: l.parts.map((p) => ({ grams: p.grams || 0, filament: p.filament })), minutes: l.minutes || 0, qty: l.qty, plates: l.plates || 1 });
const lineFilCost = (l) => l.parts.reduce((a, p) => a + (p.filament && p.grams ? p.grams * l.qty / 1000 * p.filament.pricePerKg : 0), 0);

function renderOrder() {
  const el = $('#order');
  const lines = orderLines();
  // dociągnij brakujące dane w tle
  lines.forEach((l) => {
    if (!l.f) return;
    ensureAnalysis(l.f).then((ch) => { if (ch && st.special === 'order') renderOrderSoon(); });
    if (!thumbs.has(l.f.rel)) requestThumb(l.f.rel, false);
  });
  const r = priceItems(lines.filter((l) => !l.missing).map(lineItem), P());
  const c = cur();
  const srcBadge = (s) => s && s !== 'ręcznie' ? `<span class="src ${s === 'szacunek' || s === 'mieszane' ? 'est' : ''}" title="${T('Źródło: {0}', { 0: (esc(srcTxt(s))) })}">${s === 'szacunek' || s === 'mieszane' ? '~' : '⚙'}</span>` : '';
  const rows = lines.map((l) => {
    const thumb = l.f && thumbs.get(l.f.rel);
    const lineCost = lineFilCost(l);
    return `<tr data-id="${esc(l.it.id)}" data-rel="${esc(l.f ? l.f.rel : '')}" class="${l.missing ? 'missing' : ''} ${l.f && sel.has(l.f.rel) ? 'sel' : ''}">
      <td class="o-thumb">${thumb && thumb !== 'none' ? `<img src="${thumb}">` : `<span>${l.f ? esc(l.f.ext) : l.missing ? '?' : '✎'}</span>`}</td>
      <td class="o-name">${l.it.rel ? `<span class="nm" data-open>${esc(l.name)}</span>${l.missing ? `<small class="warn">${T('brak pliku w bibliotece')}</small>` : `<small>${esc(l.f.dir || '/')}</small>`}`
        : `<input class="cell" data-k="name" value="${esc(l.name)}" spellcheck="false">`}</td>
      <td class="o-fil">${l.multi ? `<span class="mc-chips" data-open title="${esc(l.parts.map((p) => `${p.name}: ${filLabel(p.filament)} (${fmtNum(p.grams || 0, 1)} g)`).join('\n'))}">${l.parts.map((p) => swatch(p.filament)).join('')}<span>${T('{0} kolory', { 0: (l.parts.length) })}</span></span>`
        : `${swatch(l.filament)}<select class="cell" data-k="filamentId" title="${esc(filLabel(l.filament))}">${filamentOptions(l.filamentSet ? l.filament.id : '', true, true)}</select>`}</td>
      <td class="o-num">${l.multi ? `<span class="ro">${l.unitGrams != null ? fmtNum(l.unitGrams, 0) : '—'}</span>` : `<input class="cell num" data-k="grams" value="${l.gramsSrc === 'ręcznie' && l.unitGrams != null ? fmtNum(l.unitGrams, l.unitGrams % 1 ? 1 : 0) : ''}" placeholder="${l.unitGrams != null ? fmtNum(l.unitGrams, 0) : '—'}">`}${srcBadge(l.gramsSrc)}</td>
      <td class="o-num"><input class="cell num" data-k="minutes" value="${l.minutesSrc === 'ręcznie' && l.unitMinutes != null ? fmtDurShort(l.unitMinutes) : ''}" placeholder="${l.unitMinutes != null ? fmtDurShort(l.unitMinutes) : 'h:mm'}">${srcBadge(l.minutesSrc)}</td>
      <td class="o-qty"><input class="cell num" type="number" min="0" step="1" data-k="qty" value="${l.qty}"></td>
      <td class="o-qty o-copies">${(() => { const b = l.f ? batchOf(l.f, l.copies) : null; const over = b && !b.fits; return `<input class="cell num ${over ? 'over' : ''}" type="number" min="1" step="1" data-k="copies" value="${l.copies}" title="${b ? esc(T('Maksymalnie {0} szt. na płycie {1}', { 0: b.capacity, 1: printerTitle(b.printer) })) : T('Ile sztuk drukujesz naraz na jednej płycie')}">${l.copies > 1 || l.qty > 1 ? `<small class="${over ? 'warn' : ''}">${T('= {0} szt.', { 0: l.pieces })}</small>` : b ? `<small>max ${b.capacity}</small>` : ''}`; })()}</td>
      <td class="o-cost">${fmtMoney(lineCost, c)}</td>
      <td><button class="icon-btn" data-rm title="${T('Usuń z wyceny')}">✕</button></td>
    </tr>`;
  }).join('');
  const mats = r.byFil.filter((b) => b.grams > 0).map((b) => `<div class="br"><span>${swatch(b.filament)}${esc(b.filament ? filLabel(b.filament) : T('bez filamentu'))}<small>${fmtNum(b.grams, 0)} g</small></span><b>${fmtMoney(b.cost, c)}</b></div>`).join('') || '<div class="muted-note">—</div>';
  el.innerHTML = `
    <div class="order-head">
      <input class="order-name" id="oName" placeholder="${T('Nazwa zamówienia…')}" value="${esc(order().name || '')}" spellcheck="false">
      <select class="client-sel" id="oClient" title="${T('Klient')}">${clientOptions(order().clientId)}</select>
      <label class="deadline-in" title="${T('Termin realizacji')}">${T('Termin')} <input type="date" id="oDeadline" value="${esc(order().deadline || '')}"></label>
      <button class="btn" id="oAdd">${T('+ Pozycja ręczna')}</button>
      <button class="btn primary" id="oSave">${T('Zapisz jako zamówienie')}</button>
      <button class="btn" id="oPdf">${T('Oferta PDF')}</button>
      <button class="btn" id="oCopy">${T('Kopiuj podsumowanie')}</button>
      <button class="btn" id="oCsv">${T('Eksport CSV')}</button>
      <button class="btn danger" id="oClear">${T('Wyczyść')}</button>
    </div>
    ${lines.length ? `
    <table class="otable">
      <thead><tr><th></th><th>${T('Pozycja')}</th><th>${T('Filament')}</th><th class="r">${T('Gramy')}</th><th class="r">${T('Czas')}</th><th class="r" title="${T('Ile razy drukujesz (osobne wydruki)')}">${T('Wydruki')}</th><th class="r" title="${T('Ile sztuk drukujesz naraz na jednej płycie')}">${T('Szt. na płycie')}</th><th class="r">${T('Filament')}</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><td></td><td>${T('Razem')}</td><td></td><td class="r">${fmtNum(r.grams, 0)} g</td><td class="r">${fmtDuration(r.minutes)}</td><td class="r">${r.prints}</td><td class="r">${fmtNum(lines.reduce((a, l) => a + (l.missing ? 0 : l.pieces), 0), 0)}</td><td class="r">${fmtMoney(r.filament, c)}</td><td></td></tr></tfoot>
    </table>
    ${stockWarnings(r.byFil.map((b) => ({ filament: b.filament, grams: b.grams })))}
    ${whereList(r.byFil.map((b) => ({ filament: b.filament, grams: b.grams })))}
    ${fitWarnings(lines)}
    <div class="legend"><span class="src">⚙</span> ${T('dane ze slicera (G-code / 3MF) ·')} <span class="src est">~</span> ${T('szacunek z objętości modelu · puste pole = wartość automatyczna, wpisz liczbę, aby nadpisać')}</div>
    <div class="summary">
      <div class="scard"><h4>${T('Materiały')}</h4>${mats}</div>
      <div class="scard"><h4>${T('Koszty')}</h4>${breakdownHtml(r)}</div>
      <div class="scard big"><h4>${P().margin > 0 || P().roundTo > 0 ? T('Cena dla klienta') : T('Koszt zamówienia')}</h4>
        <div class="bigprice">${fmtMoney(P().margin > 0 || P().roundTo > 0 ? r.price : r.cost, c)}</div>
        <div class="muted-note" style="padding:0">${T('koszt własny {0} · {1} {2} · {3} druku', { 0: (fmtMoney(r.cost, c)), 1: (r.prints), 2: (r.prints === 1 ? T('wydruk') : T('wydruków')), 3: (fmtDuration(r.minutes)) })}</div>
        <button class="btn" id="oSettings" style="margin-top:12px">${T('Ustawienia wyceny…')}</button>
      </div>
    </div>` : `<div class="empty-order"><div class="big">${T('Wycena jest pusta')}</div>
      ${T('Dodaj modele z biblioteki: prawy przycisk → „Dodaj do wyceny”, przycisk w panelu modelu')}<br>${T('albo przeciągnij karty na „Wycena zamówienia” po lewej. Możesz też dodać pozycję ręcznie.')}</div>`}`;

  const findItem = (tr) => order().items.find((i) => i.id === tr.dataset.id);
  $('#oName').oninput = (e) => { order().name = e.target.value; saveSettings(); };
  $('#oAdd').onclick = () => { order().items.push({ id: 'i' + (orderSeq++).toString(36), name: T('Nowa pozycja'), qty: 1 }); saveSettings(); updateOrderCount(); renderOrder(); el.querySelector('tbody tr:last-child input[data-k="name"]')?.select(); };
  $('#oClear').onclick = async () => { if (!lines.length || await confirmModal(T('Wyczyścić wycenę?'), T('Usuniesz wszystkie pozycje z bieżącej wyceny. Pliki modeli zostaną nietknięte.'), T('Wyczyść'))) { order().items = []; order().name = ''; saveSettings(); updateOrderCount(); renderOrder(); } };
  const sv = $('#oSave'); if (sv) sv.onclick = () => saveOrderToHistory(lines, r);
  $('#oPdf').onclick = () => offerFromCurrentOrder();
  $('#oDeadline').onchange = (e) => { order().deadline = e.target.value || null; saveSettings(); };
  el.querySelectorAll('[data-split]').forEach((b) => b.onclick = () => {
    const it = order().items.find((i) => i.id === b.dataset.split); if (!it) return;
    const prev = { qty: it.qty, copies: it.copies };
    it.qty = +b.dataset.runs; it.copies = +b.dataset.per;
    saveSettings(); updateOrderCount(); renderOrder();
    toast(T('Rozłożono: {0} × {1} szt. (razem {2} szt.)', { 0: it.qty, 1: it.copies, 2: it.qty * it.copies }), false, { label: T('Cofnij'), fn: () => { Object.assign(it, prev); saveSettings(); updateOrderCount(); renderOrder(); } });
  });
  $('#oClient').onchange = async (e) => {
    if (e.target.value === '__new') { const c = await clientModal(); order().clientId = c && c !== 'deleted' ? c.id : order().clientId; }
    else order().clientId = e.target.value || null;
    saveSettings(); renderOrder();
  };
  $('#oCopy').onclick = () => api.copyText(orderSummaryText(lines, r)).then(() => toast(T('Skopiowano podsumowanie do schowka')));
  $('#oCsv').onclick = async () => { const p = await safe(() => api.saveFile(`${(order().name || T('wycena')).replace(/[\\/:*?"<>|]/g, '_')}.csv`, orderCsv(lines, r))); if (p) toast(T('Zapisano CSV')); };
  const os = $('#oSettings'); if (os) os.onclick = () => openSettings('pricing');
  el.querySelectorAll('tbody tr').forEach((tr) => {
    const it = findItem(tr);
    const line = lines.find((l) => l.it === it);
    tr.querySelector('[data-rm]').onclick = () => { order().items = order().items.filter((x) => x !== it); saveSettings(); updateOrderCount(); renderOrder(); };
    tr.querySelectorAll('[data-open]').forEach((x) => x.addEventListener('click', () => { if (line.f) { selectCard(line.f.rel); renderOrder(); } }));
    tr.querySelectorAll('.cell').forEach((inp) => {
      inp.onchange = async () => {
        const k = inp.dataset.k;
        let v = inp.value.trim();
        if (k === 'qty') { it.qty = Math.max(0, parseInt(v, 10) || 0); saveSettings(); updateOrderCount(); return renderOrder(); }
        if (k === 'copies') { it.copies = copiesOf(v); saveSettings(); return renderOrder(); }
        if (k === 'name') { it.name = v || T('Pozycja'); saveSettings(); return; }
        const val = k === 'grams' ? (v === '' ? null : parseFloat(v.replace(',', '.'))) : k === 'minutes' ? (v === '' ? null : parseDuration(v)) : (v || null);
        if ((k === 'grams' || k === 'minutes') && v !== '' && !Number.isFinite(val)) { toast(T('Nieprawidłowa wartość'), true); return renderOrder(); }
        if (it.rel) { if (line.f) await setPrintMeta(line.f.rel, { [k]: val }); }
        else { it[k] = val; saveSettings(); }
        renderOrder();
        if (line.f && focused === line.f.rel) renderDetail();
      };
    });
  });
}
let orderT = null;
function renderOrderSoon() { clearTimeout(orderT); orderT = setTimeout(() => { if (st.special === 'order' && !document.activeElement?.classList.contains('cell')) renderOrder(); }, 200); }
function fmtDurShort(min) { const m = Math.round(min); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; }

async function setPrintMeta(rel, patch) {
  const curP = metaOf(rel).print || {};
  await setMeta(rel, { print: { ...curP, ...patch } });
}

function orderSummaryText(lines, r) {
  const c = cur(), p = P();
  const out = [T('Wycena{0}', { 0: (order().name ? ': ' + order().name : '') }), ''];
  for (const l of lines) if (!l.missing && l.qty > 0) out.push(`• ${l.name}${qtyTxt(l.qty, l.copies)} — ${fmtNum(l.grams || 0, 0)} g, ${fmtDuration(l.minutes)} (${l.parts.map((p) => filLabel(p.filament)).filter((v, i, a) => a.indexOf(v) === i).join(' + ')})`);
  out.push('', T('Filament: {0} ({1} g)', { 0: (fmtMoney(r.filament, c)), 1: (fmtNum(r.grams, 0)) }), T('Prąd: {0} ({1} kWh)', { 0: (fmtMoney(r.energy, c)), 1: (fmtNum(r.kWh, 2)) }),
    T('Eksploatacja drukarki: {0} ({1} h)', { 0: (fmtMoney(r.wear, c)), 1: (fmtNum(r.hours, 2)) }), T('Mój czas: {0} ({1} h)', { 0: (fmtMoney(r.labor, c)), 1: (fmtNum(r.laborH, 2)) }),
    T('Bufor na awarie: {0}', { 0: (fmtMoney(r.buffer, c)) }), T('Koszt: {0}', { 0: (fmtMoney(r.cost, c)) }));
  if (p.margin > 0 || p.roundTo > 0) out.push(T('Cena dla klienta: {0}', { 0: (fmtMoney(r.price, c)) }));
  return out.join('\n');
}
function orderCsv(lines, r) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const n = (v, d = 2) => (Number(v) || 0).toFixed(d).replace('.', ',');
  const rows = [[T('Pozycja'), T('Filament'), T('Kolor'), T('Gramy'), T('Czas (min)'), T('Ile razy'), T('Koszt filamentu')].map(q).join(';')];
  for (const l of lines) if (!l.missing) for (const [pi, p] of l.parts.entries()) rows.push([q(l.name + (l.multi ? ` [${p.name}]` : '')), q(p.filament?.name), q(p.filament?.color), n(p.grams, 1), pi === 0 ? n(l.minutes, 0) : '', l.qty, n(p.filament && p.grams ? p.grams * l.qty / 1000 * p.filament.pricePerKg : 0)].join(';'));
  rows.push('', [q(T('Filament')), n(r.filament)].join(';'), [q(T('Prąd (kWh)')), n(r.kWh, 3), n(r.energy)].join(';'), [q(T('Eksploatacja (h)')), n(r.hours), n(r.wear)].join(';'),
    [q(T('Mój czas (h)')), n(r.laborH), n(r.labor)].join(';'), [q(T('Bufor')), n(P().buffer), n(r.buffer)].join(';'), [q(T('Koszt')), n(r.cost)].join(';'), [q(T('Cena dla klienta')), n(r.price)].join(';'));
  return rows.join('\r\n');
}

// ---------- magazyn filamentów ----------
const tracked = (fl) => !!fl && fl.remaining != null && Number.isFinite(Number(fl.remaining));
function stockWarnings(list) {
  const need = new Map();
  for (const x of list) if (x.filament && x.grams > 0) need.set(x.filament.id, (need.get(x.filament.id) || 0) + x.grams);
  const msgs = [];
  for (const [id, g] of need) {
    const fl = filamentById(id);
    if (!tracked(fl)) continue;
    if (fl.remaining < g) msgs.push(T('{0}: potrzeba {1} g, na stanie tylko {2} g', { 0: (filLabel(fl)), 1: (fmtNum(g, 0)), 2: (fmtNum(fl.remaining, 0)) }));
    else if (fl.remaining - g < S.stock.lowThreshold) msgs.push(T('{0}: po wydruku zostanie {1} g', { 0: (filLabel(fl)), 1: (fmtNum(fl.remaining - g, 0)) }));
  }
  return msgs.length ? `<div class="stockwarn">${msgs.map((m) => `<div>⚠ ${esc(m)}</div>`).join('')}</div>` : '';
}
// ---------- obszar roboczy drukarki ----------
const myPrinters = () => (Array.isArray(S.printers) ? S.printers : []);
const fileStats = (f) => { const s = ls.get(statsKey(f), null); return s && !s.failed ? s : null; };
/** Wynik sprawdzenia, czy model mieści się na którejś z drukarek użytkownika (null = brak danych). */
function fitOf(f) { return f && f.viewable ? checkModelFit(fileStats(f), myPrinters()) : null; }
const mm = (v) => fmtNum(v, 0);
const bedTxt = (pr) => `${mm(pr.x)} × ${mm(pr.y)} × ${mm(pr.z)} mm`;
function overTxt(o) {
  const parts = [];
  if (o.x > 0.5) parts.push(`X +${mm(o.x)}`);
  if (o.y > 0.5) parts.push(`Y +${mm(o.y)}`);
  if (o.z > 0.5) parts.push(`Z +${mm(o.z)}`);
  return parts.join(', ') + ' mm';
}
function fitTitle(fit) {
  if (!fit) return '';
  if (fit.fits) return T('Mieści się na: {0}', { 0: fit.printers.filter((r) => r.fits).map((r) => r.printer.name).join(', ') });
  return T('Większy niż obszar roboczy: {0} ({1})', { 0: fit.best.printer.name, 1: overTxt(fit.best.over) });
}
const fileColors = (f) => { const c = ls.get(colorsKey(f), null); return c && c.slots ? c.slots.length : 1; };
/** Ostrzeżenie o kolorach: null gdy wszystko OK. */
function colorIssue(f) {
  const r = checkColors(fileColors(f), myPrinters());
  if (!r || r.ok) return null;
  const n = fileColors(f);
  return r.manual
    ? T('Liczba kolorów: {0}. Żadna z Twoich drukarek nie ma AMS – kolory trzeba zmieniać ręcznie.', { 0: n })
    : T('Liczba kolorów: {0}, a najwięcej miejsc na filament ma {1} ({2}).', { 0: n, 1: printerTitle(r.best), 2: r.maxSlots });
}
function fitWarnings(lines) {
  const msgs = [];
  for (const l of lines) {
    if (!l.f || !l.qty) continue;
    const fit = fitOf(l.f);
    if (fit && !fit.fits) msgs.push(['⤢', T('{0}: większy niż obszar roboczy drukarki {1} ({2})', { 0: l.name, 1: fit.best.printer.name, 2: overTxt(fit.best.over) })]);
    const ci = colorIssue(l.f);
    if (ci) msgs.push(['◐', `${l.name} – ${ci}`]);
    const b = l.copies > 1 ? batchOf(l.f, l.copies) : null;
    if (b && !b.fits) msgs.push(['▦', batchWarnText(l.name, b), l.it.id, b]);
  }
  return msgs.length ? `<div class="stockwarn">${msgs.map(([ico, m, id, b]) => { const sp = b && b.capacity > 0 ? splitBatch(b.copies * (lines.find((x) => x.it.id === id)?.qty || 1), b.capacity) : null; return `<div>${ico} ${esc(m)}${sp ? ` <button class="toast-btn" data-split="${esc(id)}" data-runs="${sp.runs}" data-per="${sp.perRun}">${T('Rozłóż: {0} × {1} szt.', { 0: sp.runs, 1: sp.perRun })}</button>` : ''}</div>`; }).join('')}</div>` : '';
}
function plateTooBig(f, pl) {
  const fit = fitOf(f);
  return !!fit && !fit.fits && fit.printers.every((r) => r.plates.some((p) => p.id === pl.id && !p.fits));
}
function fitHtml(f) {
  if (!f.viewable) return '';
  if (!myPrinters().length) return fileStats(f) ? `<div class="fitbox muted"><span>${T('Ustaw swoją drukarkę, a sprawdzę, czy model mieści się na stole.')}</span><button class="linkbtn" id="dFitSet">${T('Ustaw drukarkę…')}</button></div>` : '';
  const fit = fitOf(f);
  if (!fit) return '';
  const rows = fit.printers.map((r) => {
    const bad = r.plates.filter((p) => !p.fits);
    const why = r.fits ? (r.plates.some((p) => p.rotated) ? T('po obróceniu o 90°') : '') : (r.plates.length > 1 ? T('za duże płyty: {0}', { 0: bad.map((p) => p.id).join(', ') }) + ' · ' : '') + overTxt(r.over);
    return `<div class="fit-row ${r.fits ? 'ok' : 'bad'}"><b>${r.fits ? '✓' : '✗'}</b><span>${esc(printerTitle(r.printer))} <small>${bedTxt(r.printer)}</small></span><em>${esc(why)}</em></div>`;
  }).join('');
  const ci = colorIssue(f);
  const cr = checkColors(fileColors(f), myPrinters());
  const colorRow = cr ? `<div class="fit-row ${ci ? 'warn' : 'ok'}"><b>${ci ? '!' : '✓'}</b><span>${ci ? esc(ci) : esc(T('Liczba kolorów: {0} – {1} zmieni je automatycznie.', { 0: fileColors(f), 1: printerTitle(cr.best) }))}</span></div>` : '';
  return `<div class="fitbox ${fit.fits ? 'ok' : 'bad'}"><div class="fit-h">${fit.fits ? T('Mieści się w obszarze roboczym') : T('Model jest większy niż obszar roboczy')}</div>${rows}${colorRow}</div>`;
}

function consume(parts, ref, label) {
  const agg = new Map();
  for (const p of parts) { if (!p.filament || !(p.grams > 0)) continue; agg.set(p.filament.id, (agg.get(p.filament.id) || 0) + p.grams); }
  const entries = [];
  for (const [id, g] of agg) {
    const fl = filamentById(id);
    if (!tracked(fl)) continue;
    fl.remaining = Math.round((Number(fl.remaining) - g) * 10) / 10;
    entries.push({ filamentId: id, grams: Math.round(g * 10) / 10 });
  }
  if (!entries.length) return null;
  const log = { id: 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), date: Date.now(), ref, label, entries, reverted: false };
  S.stockLog.unshift(log);
  S.stockLog = S.stockLog.slice(0, 400);
  saveSettings();
  toast(T('Odjęto z magazynu: {0}', { 0: (entries.map((e) => `${fmtNum(e.grams, 0)} g ${filLabel(filamentById(e.filamentId))}`).join(', ')) }), false, { label: T('Cofnij'), fn: () => revertLog(log.id) });
  updateStockCount();
  if (st.special === 'stock') renderStock();
  return log.id;
}
function revertLog(id, quiet = false) {
  const log = S.stockLog.find((l) => l.id === id);
  if (!log || log.reverted) return;
  for (const e of log.entries) { const fl = filamentById(e.filamentId); if (tracked(fl)) fl.remaining = Math.round((Number(fl.remaining) + e.grams) * 10) / 10; }
  log.reverted = true;
  saveSettings();
  if (!quiet) toast(T('Przywrócono filament do magazynu'));
  updateStockCount();
  if (st.special === 'stock') renderStock();
}
function revertByRef(ref) { const log = S.stockLog.find((l) => !l.reverted && l.ref === ref); if (log) revertLog(log.id); }
function updateStockCount() {
  const el = $('#stockCount'); if (!el || !S) return;
  const low = S.filaments.filter((fl) => tracked(fl) && fl.remaining < S.stock.lowThreshold).length;
  el.textContent = low ? `${low} ⚠` : '';
  el.classList.toggle('warn', low > 0);
}
async function setStatus(rels, status) {
  for (const rel of rels) {
    const prev = metaOf(rel).status || '';
    if (prev === status) continue;
    await setMeta(rel, { status });
    if (!S.stock.onModelPrinted) continue;
    const f = lib.files.find((x) => x.rel === rel);
    if (status === 'printed' && f) {
      const d = printData(f);
      consume(d.parts.map((p) => ({ filament: p.filament, grams: p.grams || 0 })), 'model:' + rel, f.name);
    } else if (prev === 'printed') revertByRef('model:' + rel);
  }
  renderSidebar(); renderGrid(); renderDetail();
}

// ---------- miejsce szpul w magazynie (poziomy definiuje użytkownik) ----------
/** Poziomy układu magazynu, np. Szafa → Regał → Pozycja albo Komoda → Szuflada. */
function locLevels() {
  if (!Array.isArray(S.stock.locationLevels)) S.stock.locationLevels = [];
  return S.stock.locationLevels;
}
const LOC_PRESETS = () => [
  [T('Szafa'), T('Regał'), T('Pozycja')],
  [T('Komoda'), T('Szuflada')],
  [T('Regał'), T('Półka')],
  [T('Pudełko')],
];
const locId = () => 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
/** „Szafa 1 · Regał 3 · Pozycja 5” – tylko wypełnione poziomy, w kolejności układu. */
function locText(fl) {
  const loc = (fl && fl.location) || {};
  return locLevels().filter((l) => String(loc[l.id] || '').trim()).map((l) => `${l.name} ${String(loc[l.id]).trim()}`).join(' · ');
}
/** Wartości już użyte na danym poziomie – podpowiedzi przy wpisywaniu. */
function locValues(levelId) {
  const set = new Set();
  for (const fl of S.filaments) { const v = fl.location && String(fl.location[levelId] || '').trim(); if (v) set.add(v); }
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
}
function setLevels(names) {
  S.stock.locationLevels = names.map((name) => ({ id: locId(), name }));
  saveSettings();
}
function locationModal(fl) {
  const levels = locLevels();
  if (!levels.length) return toast(T('Najpierw ustaw układ magazynu (poniżej szpul)'), true);
  const loc = fl.location || {};
  return modal(`<h3>${T('Gdzie leży: {0}', { 0: esc(filLabel(fl)) })}</h3>
    <div class="loc-form">${levels.map((l, i) => `<label class="fld-col"><span>${esc(l.name)}</span><input class="field" data-lv="${esc(l.id)}" list="locDl${i}" value="${esc(loc[l.id] || '')}" spellcheck="false" maxlength="40"><datalist id="locDl${i}">${locValues(l.id).map((v) => `<option value="${esc(v)}">`).join('')}</datalist></label>`).join('')}</div>
    <div class="btns"><button class="btn" id="lcClear">${T('Wyczyść')}</button><span style="flex:1"></span><button class="btn" id="mNo">${T('Anuluj')}</button><button class="btn primary" id="mOk">${T('Zapisz')}</button></div>`, (box, close) => {
    const inputs = [...box.querySelectorAll('[data-lv]')];
    inputs[0].focus(); inputs[0].select();
    const save = () => {
      const next = {};
      for (const i of inputs) { const v = i.value.trim(); if (v) next[i.dataset.lv] = v; }
      if (Object.keys(next).length) fl.location = next; else delete fl.location;
      saveSettings(); close(true); renderStock();
    };
    inputs.forEach((i, k) => { i.onkeydown = (e) => { if (e.key === 'Enter') { if (k < inputs.length - 1) inputs[k + 1].focus(); else save(); } }; });
    box.querySelector('#lcClear').onclick = () => inputs.forEach((i) => { i.value = ''; });
    box.querySelector('#mNo').onclick = () => close(false);
    box.querySelector('#mOk').onclick = save;
  });
}
/** Edytor układu magazynu: nazwy poziomów, kolejność, dodawanie i usuwanie. */
function locLayoutHtml() {
  const levels = locLevels();
  return `<div class="stock-settings loc-layout">
    <div class="label" style="margin-top:6px">${T('Układ magazynu')}</div>
    <p class="hint" style="margin-top:0">${T('Nazwij poziomy tak, jak trzymasz filament – np. Szafa → Regał → Pozycja albo Komoda → Szuflada. Potem przy każdej szpuli wpiszesz numery lub nazwy w przycisku „Miejsce…”.')}</p>
    ${levels.length ? `<div class="loc-levels">${levels.map((l, i) => `<div class="loc-lv" data-i="${i}">
        <span class="loc-n">${i + 1}.</span><input class="field" data-name value="${esc(l.name)}" maxlength="24" spellcheck="false">
        <button class="icon-btn" data-up title="${T('Wyżej')}" ${i ? '' : 'disabled'}>↑</button><button class="icon-btn" data-down title="${T('Niżej')}" ${i < levels.length - 1 ? '' : 'disabled'}>↓</button><button class="icon-btn" data-del title="${T('Usuń poziom')}">✕</button>
        ${i < levels.length - 1 ? '<span class="loc-arrow">→</span>' : ''}</div>`).join('')}</div>` : `<div class="loc-presets"><span class="hint" style="margin:0">${T('Gotowe układy:')}</span>${LOC_PRESETS().map((p, i) => `<button class="btn" data-preset="${i}">${esc(p.join(' → '))}</button>`).join('')}</div>`}
    ${levels.length < 6 ? `<div class="loc-add"><input class="field" id="locNew" placeholder="${T('Nowy poziom, np. Półka')}" maxlength="24" spellcheck="false"><button class="btn" id="locAdd">${T('Dodaj poziom')}</button></div>` : ''}
  </div>`;
}
function bindLocLayout(el) {
  const levels = locLevels();
  const redraw = () => { saveSettings(); renderStock(); };
  el.querySelectorAll('[data-preset]').forEach((b) => b.onclick = () => { setLevels(LOC_PRESETS()[+b.dataset.preset]); renderStock(); });
  el.querySelectorAll('.loc-lv').forEach((row) => {
    const i = +row.dataset.i;
    row.querySelector('[data-name]').onchange = (e) => { const v = e.target.value.trim(); if (v) { levels[i].name = v; redraw(); } else e.target.value = levels[i].name; };
    row.querySelector('[data-up]').onclick = () => { [levels[i - 1], levels[i]] = [levels[i], levels[i - 1]]; redraw(); };
    row.querySelector('[data-down]').onclick = () => { [levels[i + 1], levels[i]] = [levels[i], levels[i + 1]]; redraw(); };
    row.querySelector('[data-del]').onclick = async () => {
      const used = S.filaments.filter((fl) => fl.location && fl.location[levels[i].id]).length;
      if (used && !(await confirmModal(T('Usunąć poziom „{0}”?', { 0: levels[i].name }), esc(T('Liczba szpul, z których znikną wpisy tego poziomu: {0}', { 0: used }))))) return;
      const id = levels[i].id;
      levels.splice(i, 1);
      for (const fl of S.filaments) if (fl.location) { delete fl.location[id]; if (!Object.keys(fl.location).length) delete fl.location; }
      redraw();
    };
  });
  const add = el.querySelector('#locAdd');
  if (add) {
    const inp = el.querySelector('#locNew');
    const go = () => { const v = inp.value.trim(); if (!v) return inp.focus(); levels.push({ id: locId(), name: v }); redraw(); };
    add.onclick = go;
    inp.onkeydown = (e) => { if (e.key === 'Enter') go(); };
  }
}
/** Lista „skąd wziąć” dla filamentów potrzebnych do wyceny / modelu. */
function whereList(list) {
  const seen = new Set(), rows = [];
  for (const x of list) {
    const fl = x.filament;
    if (!fl || seen.has(fl.id) || !(x.grams > 0)) continue;
    seen.add(fl.id);
    const t = locText(fl);
    if (t) rows.push(`<div>${swatch(fl)}${esc(filLabel(fl))} <span class="where-loc">📍 ${esc(t)}</span></div>`);
  }
  return rows.length ? `<div class="wherelist"><div class="label" style="margin:0 0 4px">${T('Skąd wziąć filament')}</div>${rows.join('')}</div>` : '';
}
let stockQuery = '';
function renderStock() {
  const el = $('#stock');
  const c = cur();
  const value = S.filaments.reduce((a, fl) => a + (tracked(fl) ? Math.max(0, fl.remaining) / 1000 * fl.pricePerKg : 0), 0);
  const q = stockQuery.trim().toLowerCase();
  const shown = S.filaments.filter((fl) => !q || [fl.name, fl.color, fl.type, locText(fl)].join(' ').toLowerCase().includes(q));
  const hasLevels = locLevels().length > 0;
  const cards = shown.map((fl) => {
    const t = tracked(fl);
    const lt = locText(fl);
    const locLine = hasLevels ? `<div class="sp-loc ${lt ? '' : 'none'}" data-a="loc" title="${T('Zmień miejsce')}">📍 ${lt ? esc(lt) : T('miejsce nieustalone')}</div>` : '';
    const pct = t ? Math.max(0, Math.min(100, fl.remaining / (fl.spoolWeight || 1000) * 100)) : 0;
    const low = t && fl.remaining < S.stock.lowThreshold;
    return `<div class="spool ${low ? 'low' : ''}" data-id="${esc(fl.id)}">
      <div class="spool-top"><span class="disc" style="background:${esc(fl.hex || '#888')}"></span>
        <div><div class="sp-name">${esc(fl.name)}</div><div class="sp-sub">${esc(fl.color)} · ${esc(fl.type || '')} · ${fmtNum(fl.pricePerKg)} ${esc(c)}/kg</div></div></div>
      ${locLine}
      ${t ? `<div class="bar"><i style="width:${pct}%"></i></div>
        <div class="sp-nums"><b>${fmtNum(fl.remaining, 0)} g</b><span>${T('z {0} g', { 0: fmtNum(fl.spoolWeight || 1000, 0) })} · ${fmtMoney(Math.max(0, fl.remaining) / 1000 * fl.pricePerKg, c)}</span></div>
        ${low ? `<div class="sp-low">${T('Kończy się — poniżej {0} g', { 0: (fmtNum(S.stock.lowThreshold, 0)) })}</div>` : ''}
        <div class="sp-btns"><button class="btn" data-a="add">${T('+1 szpula')}</button><button class="btn" data-a="set">${T('Ustaw stan…')}</button>${hasLevels ? `<button class="btn" data-a="loc">${T('Miejsce…')}</button>` : ''}<button class="icon-btn" data-a="untrack" title="${T('Przestań śledzić')}">✕</button></div>`
      : `<div class="sp-untracked">${T('Stan nie jest śledzony')}</div><div class="sp-btns"><button class="btn primary" data-a="set">${T('Ustaw stan…')}</button><button class="btn" data-a="full">${T('Pełna szpula')}</button>${hasLevels ? `<button class="btn" data-a="loc">${T('Miejsce…')}</button>` : ''}</div>`}
    </div>`;
  }).join('');
  const logRows = S.stockLog.slice(0, 60).map((l) => `<tr class="${l.reverted ? 'reverted' : ''}">
      <td>${fmtDate(l.date)}</td><td>${esc(l.label || '')}</td>
      <td>${l.entries.map((e) => { const fl = filamentById(e.filamentId); return `${swatch(fl)}${fmtNum(e.grams, 1)} g ${esc(fl ? filLabel(fl) : T('(usunięty filament)'))}`; }).join('<br>')}</td>
      <td class="r">${l.reverted ? `<small>${T('cofnięte')}</small>` : `<button class="btn" data-undo="${esc(l.id)}">${T('Cofnij')}</button>`}</td></tr>`).join('');
  el.innerHTML = `
    <div class="order-head"><div class="vtitle">${T('Magazyn filamentów')}</div><span class="vsub">${T('wartość na stanie:')} <b>${fmtMoney(value, c)}</b></span><span style="flex:1"></span>
      <input class="field st-search" id="stSearch" type="search" placeholder="${T('Szukaj: nazwa, kolor, miejsce…')}" value="${esc(stockQuery)}" spellcheck="false">
      <button class="btn" id="stEdit">${T('Edytuj filamenty…')}</button></div>
    <div class="spools">${cards || `<div class="muted-note">${T('Brak szpul pasujących do wyszukiwania.')}</div>`}</div>
    ${locLayoutHtml()}
    <div class="stock-settings">
      <label class="check"><input type="checkbox" id="stModel" ${S.stock.onModelPrinted ? 'checked' : ''}> ${T('Odejmuj filament, gdy oznaczę model jako „Wydrukowane”')}</label>
      <label class="check">${T('Dla zamówień odejmuj filament przy statusie')}
        <select id="stOrder"><option value="printing" ${S.stock.onOrderStatus === 'printing' ? 'selected' : ''}>${T('„W druku”')}</option><option value="done" ${S.stock.onOrderStatus === 'done' ? 'selected' : ''}>${T('„Wydane”')}</option><option value="off" ${S.stock.onOrderStatus === 'off' ? 'selected' : ''}>${T('nigdy')}</option></select></label>
      <label class="check">${T('Ostrzegaj, gdy na szpuli zostaje mniej niż')} <input type="number" id="stLow" min="0" step="10" value="${S.stock.lowThreshold}" style="width:80px"> g</label>
      <p class="hint">${T('Wybierz jeden sposób: odejmowanie przy modelach albo przy zamówieniach. Przy obu naraz ten sam wydruk zostanie odjęty dwa razy.')}</p>
    </div>
    <div class="label">${T('Historia zużycia')}</div>
    ${logRows ? `<table class="otable log"><thead><tr><th>${T('Data')}</th><th>${T('Za co')}</th><th>${T('Filament')}</th><th></th></tr></thead><tbody>${logRows}</tbody></table>` : `<div class="muted-note">${T('Brak wpisów. Zużycie pojawi się po oznaczeniu modelu jako wydrukowany albo zmianie statusu zamówienia.')}</div>`}`;
  $('#stEdit').onclick = () => openSettings('filaments');
  const sq = $('#stSearch');
  sq.oninput = () => { stockQuery = sq.value; const pos = sq.selectionStart; renderStock(); const n = $('#stSearch'); n.focus(); n.setSelectionRange(pos, pos); };
  bindLocLayout(el);
  $('#stModel').onchange = (e) => { S.stock.onModelPrinted = e.target.checked; saveSettings(); };
  $('#stOrder').onchange = (e) => { S.stock.onOrderStatus = e.target.value; saveSettings(); };
  $('#stLow').onchange = (e) => { S.stock.lowThreshold = Math.max(0, parseFloat(e.target.value) || 0); saveSettings(); updateStockCount(); renderStock(); };
  el.querySelectorAll('.spool').forEach((card) => {
    const fl = filamentById(card.dataset.id);
    card.querySelectorAll('[data-a]').forEach((b) => b.onclick = async () => {
      const a = b.dataset.a;
      if (a === 'loc') return locationModal(fl);
      if (a === 'add') fl.remaining = Number(fl.remaining) + (fl.spoolWeight || 1000);
      if (a === 'full') fl.remaining = fl.spoolWeight || 1000;
      if (a === 'untrack') fl.remaining = null;
      if (a === 'set') {
        const v = await promptModal(T('Ile gramów zostało: {0}?', { 0: (filLabel(fl)) }), tracked(fl) ? String(fl.remaining) : String(fl.spoolWeight || 1000), T('Zapisz'));
        if (v == null) return;
        const n = parseFloat(v.replace(',', '.'));
        if (!Number.isFinite(n) || n < 0) return toast(T('Nieprawidłowa wartość'), true);
        fl.remaining = n;
      }
      saveSettings(); updateStockCount(); renderStock();
    });
  });
  el.querySelectorAll('[data-undo]').forEach((b) => b.onclick = () => revertLog(b.dataset.undo));
}

// ---------- historia zamówień ----------
const ORDER_STATUS = { quoted: T('Wycenione'), printing: T('W druku'), done: T('Wydane'), cancelled: T('Anulowane') };
let ordersFilter = 'all';
let ordersMonth = null;
let ordersOpen = new Set();
function nextOrderNo() {
  const y = new Date().getFullYear();
  const n = S.orders.filter((o) => o.year === y).reduce((a, o) => Math.max(a, o.seq || 0), 0) + 1;
  return { year: y, seq: n, no: `${y}/${String(n).padStart(3, '0')}` };
}
function saveOrderToHistory(lines, r) {
  const valid = lines.filter((l) => !l.missing && l.qty > 0);
  if (!valid.length) return toast(T('Wycena jest pusta'), true);
  const no = nextOrderNo();
  const o = {
    id: 'o' + Date.now().toString(36), ...no, name: order().name || T('Zamówienie {0}', { 0: (no.no) }), createdAt: Date.now(), status: 'quoted', statusAt: { quoted: Date.now() },
    clientId: order().clientId || null, clientName: (clientById(order().clientId) || {}).name || null, deadline: isDay(order().deadline) ? order().deadline : null,
    items: valid.map((l) => ({ rel: l.it.rel || null, name: l.name, qty: l.qty, copies: l.copies, minutes: l.minutes || 0, plates: l.plates || 1,
      parts: l.parts.map((p) => ({ name: p.name || '', filamentId: p.filament ? p.filament.id : null, label: filLabel(p.filament), hex: p.filament ? p.filament.hex : null, grams: p.grams || 0, pricePerKg: p.filament ? p.filament.pricePerKg : 0 })) })),
    totals: { cost: r.cost, price: r.price, grams: r.grams, minutes: r.minutes, prints: r.prints, filament: r.filament, energy: r.energy, wear: r.wear, labor: r.labor, buffer: r.buffer },
    agreedPrice: null, consumedLog: null, note: '', ...(ME ? { createdBy: ME.displayName || ME.username } : {}),
  };
  S.orders.unshift(o);
  saveSettings();
  updateOrdersCount();
  toast(T('Zapisano zamówienie {0}', { 0: (o.no) }), false, { label: T('Pokaż'), fn: () => setView({ special: 'orders' }) });
}
function setOrderStatus(o, status) {
  const prev = o.status;
  if (prev === status) return;
  o.status = status;
  o.statusAt = { ...(o.statusAt || {}), [status]: Date.now() };
  const mode = S.stock.onOrderStatus;
  const shouldConsume = mode !== 'off' && !o.consumedLog && ((mode === 'printing' && (status === 'printing' || status === 'done')) || (mode === 'done' && status === 'done'));
  if (shouldConsume) {
    const parts = [];
    for (const it of o.items) for (const p of it.parts) parts.push({ filament: filamentById(p.filamentId), grams: p.grams * it.qty });
    o.consumedLog = consume(parts, 'order:' + o.id, T('Zamówienie {0} – {1}', { 0: (o.no), 1: (o.name) })) || 'none';
  }
  if ((status === 'quoted' || status === 'cancelled') && o.consumedLog) {
    if (o.consumedLog !== 'none') revertLog(o.consumedLog);
    o.consumedLog = null;
  }
  saveSettings();
  updateOrdersCount();
}
const finalPrice = (o) => o.agreedPrice != null ? o.agreedPrice : o.totals.price;
const monthKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const monthLabel = (k) => { const [y, m] = k.split('-'); return new Date(+y, +m - 1, 1).toLocaleDateString(LOCALE, { month: 'long', year: 'numeric' }); };
function updateOrdersCount() { const el = $('#ordersCount'); if (el && S) el.textContent = S.orders.filter((o) => o.status === 'quoted' || o.status === 'printing').length || ''; }

function orderToText(o) {
  const c = cur();
  const out = [T('Zamówienie {0}: {1}', { 0: (o.no), 1: (o.name) }), ''];
  for (const it of o.items) out.push(`• ${it.name}${qtyTxt(it.qty, it.copies)} — ${fmtNum(it.parts.reduce((a, p) => a + p.grams, 0), 0)} g, ${fmtDuration(it.minutes)} (${[...new Set(it.parts.map((p) => p.label))].join(' + ')})`);
  out.push('', T('Koszt: {0}', { 0: (fmtMoney(o.totals.cost, c)) }), T('Cena: {0}', { 0: (fmtMoney(finalPrice(o), c)) }));
  return out.join('\n');
}

function renderOrders() {
  const el = $('#orders');
  const c = cur();
  const months = [...new Set([monthKey(Date.now()), ...S.orders.map((o) => monthKey(o.statusAt?.done || o.createdAt))])].sort().reverse();
  if (!ordersMonth || !months.includes(ordersMonth)) ordersMonth = months[0];
  const doneIn = S.orders.filter((o) => o.status === 'done' && monthKey(o.statusAt?.done || o.createdAt) === ordersMonth);
  const sum = (arr, fn) => arr.reduce((a, o) => a + fn(o), 0);
  const revenue = sum(doneIn, finalPrice), cost = sum(doneIn, (o) => o.totals.cost);
  const list = S.orders.filter((o) => (ordersFilter === 'all' || o.status === ordersFilter) && (!ordersClient || o.clientId === ordersClient));
  const rows = list.map((o) => {
    const open = ordersOpen.has(o.id);
    const nItems = o.items.reduce((a, it) => a + it.qty, 0);
    return `<tr data-id="${esc(o.id)}" class="ord ${o.status}">
      <td class="mono"><button class="caretbtn ${open ? 'open' : ''}" data-toggle>▶</button>${esc(o.no)}</td>
      <td><input class="cell" data-k="name" value="${esc(o.name)}" spellcheck="false">${o.clientId || o.clientName ? `<small class="cl-note">${esc((clientById(o.clientId) || {}).name || o.clientName)}</small>` : ''}</td>
      <td class="mono small">${new Date(o.createdAt).toLocaleDateString(LOCALE)}</td>
      <td class="r">${nItems}</td>
      <td class="r mono">${fmtMoney(o.totals.cost, c)}</td>
      <td class="r"><input class="cell num wide" data-k="agreedPrice" value="${o.agreedPrice != null ? fmtNum(o.agreedPrice) : ''}" placeholder="${fmtNum(o.totals.price)}" title="${T('Cena uzgodniona z klientem (puste = wyliczona)')}"></td>
      <td><select class="cell status-sel ${o.status}" data-k="status">${Object.entries(ORDER_STATUS).map(([k, v]) => `<option value="${k}" ${k === o.status ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
      <td class="r nowrap"><button class="icon-btn" data-pdf title="${T('Oferta PDF')}">⎙</button><button class="icon-btn" data-load title="${T('Wczytaj do wyceny')}">↺</button><button class="icon-btn" data-copy title="${T('Kopiuj podsumowanie')}">⧉</button><button class="icon-btn" data-del title="${T('Usuń')}">✕</button></td>
    </tr>${open ? `<tr class="ord-detail"><td></td><td colspan="7">
      ${o.items.map((it) => `<div class="od-item"><b>${esc(it.name)}</b>${esc(qtyTxt(it.qty, it.copies))} <span class="mono small">${fmtDuration(it.minutes)}</span>
        <span class="od-parts">${it.parts.map((p) => `<span>${swatch({ hex: p.hex })}${esc(p.label)} ${fmtNum(p.grams, 1)} g</span>`).join('')}</span></div>`).join('')}
      <div class="od-meta">${Object.entries(o.statusAt || {}).map(([k, t]) => `${ORDER_STATUS[k]}: ${fmtDate(t)}`).join(' · ')}${o.consumedLog && o.consumedLog !== 'none' ? T(' · filament odjęty z magazynu') : ''}</div>
      <textarea class="notes" data-k="note" placeholder="${T('Notatka do zamówienia (klient, termin, adres wysyłki…)')}">${esc(o.note || '')}</textarea>
    </td></tr>` : ''}`;
  }).join('');
  el.innerHTML = `
    <div class="order-head"><div class="vtitle">${T('Zamówienia')}</div><span style="flex:1"></span>
      <select id="oMonth">${months.map((m) => `<option value="${m}" ${m === ordersMonth ? 'selected' : ''}>${monthLabel(m)}</option>`).join('')}</select></div>
    <div class="kpis">
      <div class="kpi"><span>${T('Wydane w miesiącu')}</span><b>${doneIn.length}</b></div>
      <div class="kpi"><span>${T('Przychód')}</span><b>${fmtMoney(revenue, c)}</b></div>
      <div class="kpi"><span>${T('Koszt własny')}</span><b>${fmtMoney(cost, c)}</b></div>
      <div class="kpi accent"><span>${T('Zysk')}</span><b>${fmtMoney(revenue - cost, c)}</b></div>
      <div class="kpi"><span>${T('Filament')}</span><b>${fmtNum(sum(doneIn, (o) => o.totals.grams) / 1000, 2)} kg</b></div>
      <div class="kpi"><span>${T('Czas druku')}</span><b>${fmtDuration(sum(doneIn, (o) => o.totals.minutes))}</b></div>
    </div>
    ${ordersClient ? `<div class="client-filter">${T('Klient:')} <b>${esc((clientById(ordersClient) || {}).name || '?')}</b> <button class="linkbtn" id="ocClear">${T('pokaż wszystkich')}</button></div>` : ''}
    <div class="chips">${[['all', T('Wszystkie')], ...Object.entries(ORDER_STATUS)].map(([k, v]) => `<button class="chip ${ordersFilter === k ? 'on' : ''}" data-f="${k}">${v} <small>${k === 'all' ? S.orders.length : S.orders.filter((o) => o.status === k).length}</small></button>`).join('')}</div>
    ${list.length ? `<table class="otable orders"><thead><tr><th>${T('Nr')}</th><th>${T('Nazwa')}</th><th>${T('Data')}</th><th class="r">${T('Szt.')}</th><th class="r">${T('Koszt')}</th><th class="r">${T('Cena')}</th><th>${T('Status')}</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
      : `<div class="empty-order"><div class="big">${T('Brak zamówień')}</div>${T('Przygotuj wycenę i kliknij „Zapisz jako zamówienie”.')}</div>`}
    <div class="label" style="margin-top:22px">${T('Statystyki')}</div>
    ${statsHtml()}`;
  const occ = $('#ocClear'); if (occ) occ.onclick = () => { ordersClient = null; renderOrders(); };
  $('#oMonth').onchange = (e) => { ordersMonth = e.target.value; renderOrders(); };
  el.querySelectorAll('[data-f]').forEach((b) => b.onclick = () => { ordersFilter = b.dataset.f; renderOrders(); });
  el.querySelectorAll('tr.ord').forEach((tr) => {
    const o = S.orders.find((x) => x.id === tr.dataset.id);
    tr.querySelector('[data-toggle]').onclick = () => { ordersOpen.has(o.id) ? ordersOpen.delete(o.id) : ordersOpen.add(o.id); renderOrders(); };
    tr.querySelector('[data-k="name"]').onchange = (e) => { o.name = e.target.value.trim() || o.name; saveSettings(); };
    tr.querySelector('[data-k="agreedPrice"]').onchange = (e) => {
      const v = e.target.value.trim();
      const n = v === '' ? null : parseFloat(v.replace(/\s/g, '').replace(',', '.'));
      if (v !== '' && !Number.isFinite(n)) return toast(T('Nieprawidłowa cena'), true);
      o.agreedPrice = n; saveSettings(); renderOrders();
    };
    tr.querySelector('[data-k="status"]').onchange = (e) => { setOrderStatus(o, e.target.value); renderOrders(); };
    tr.querySelector('[data-copy]').onclick = () => api.copyText(orderToText(o)).then(() => toast(T('Skopiowano')));
    tr.querySelector('[data-pdf]').onclick = () => offerFromOrder(o);
    tr.querySelector('[data-load]').onclick = () => {
      S.order = { name: o.name, clientId: o.clientId || null, items: o.items.map((it) => it.rel && lib.files.some((f) => f.rel === it.rel)
        ? { id: 'i' + (orderSeq++).toString(36), rel: it.rel, qty: it.qty, copies: it.copies || 1 }
        : { id: 'i' + (orderSeq++).toString(36), name: it.name, qty: it.qty, copies: it.copies || 1, grams: it.parts.reduce((a, p) => a + p.grams, 0) / (it.copies || 1), minutes: it.minutes / (it.copies || 1), filamentId: it.parts[0]?.filamentId || null }) };
      saveSettings(); updateOrderCount(); setView({ special: 'order' });
      toast(T('Wczytano {0} do wyceny', { 0: (o.no) }));
    };
    tr.querySelector('[data-del]').onclick = async () => {
      if (!(await confirmModal(T('Usunąć zamówienie {0}?', { 0: (o.no) }), T('Zamówienie zniknie z historii. Odjęty filament nie wróci automatycznie do magazynu; możesz to cofnąć w historii zużycia.'), T('Usuń')))) return;
      S.orders = S.orders.filter((x) => x !== o); saveSettings(); updateOrdersCount(); renderOrders();
    };
    const det = tr.nextElementSibling;
    if (det && det.classList.contains('ord-detail')) {
      const ta = det.querySelector('textarea');
      ta.oninput = () => { o.note = ta.value; saveSettings(); };
    }
  });
}

// ---------- duplikaty ----------
let dupState = { computing: false, groups: null, byRel: new Map(), key: '' };
const hashKey = (f) => `mv.hash:${f.rel}:${f.mtime}:${f.size}`;
async function computeDups() {
  if (!lib || dupState.computing) return;
  const key = lib.files.map((f) => f.rel + f.size + f.mtime).join('|');
  if (dupState.groups && dupState.key === key) return;
  dupState.computing = true;
  renderGrid();
  const bySize = new Map();
  for (const f of lib.files) { if (!f.size) continue; if (!bySize.has(f.size)) bySize.set(f.size, []); bySize.get(f.size).push(f); }
  const cand = [...bySize.values()].filter((g) => g.length > 1).flat();
  const need = cand.filter((f) => !ls.get(hashKey(f), null)).map((f) => f.rel);
  for (let i = 0; i < need.length; i += 25) {
    const res = await api.hashFiles(need.slice(i, i + 25)).catch(() => ({}));
    for (const [rel, h] of Object.entries(res)) { const f = lib.files.find((x) => x.rel === rel); if (f && h) ls.set(hashKey(f), h); }
  }
  const byHash = new Map();
  for (const f of cand) { const h = ls.get(hashKey(f), null); if (!h) continue; if (!byHash.has(h)) byHash.set(h, []); byHash.get(h).push(f); }
  const groups = [...byHash.values()].filter((g) => g.length > 1).sort((a, b) => b[0].size * b.length - a[0].size * a.length);
  dupState = { computing: false, groups, byRel: new Map(groups.flatMap((g, i) => g.map((f) => [f.rel, i]))), key };
  if (st.special === 'dups') renderGrid();
}

// ---------- slicery ----------
function slicerChoices() {
  const def = S.slicers.default;
  const list = (S.slicers.list || []).filter((x) => x.enabled && x.available);
  return list.sort((a, b) => (a.id === def ? -1 : b.id === def ? 1 : 0));
}
function defaultSlicer() { return S.slicers.default === 'system' ? null : slicerChoices()[0] || null; }
function openWith(slicer, rels) { api.openInSlicer(slicer ? slicer.path : 'system', rels).catch((e) => toast(e.message, true)); }
function openDefault(rels) { openWith(defaultSlicer(), rels); }
const openLabel = () => { const d = defaultSlicer(); return d ? T('Otwórz w {0}', { 0: (d.name) }) : WEB ? T('Pobierz') : T('Otwórz'); };
function openMenuItems(rels, includeDefault = true) {
  const d = defaultSlicer();
  const items = [];
  if (includeDefault) items.push({ label: openLabel(), hint: 'Enter', action: () => openDefault(rels) });
  for (const s of slicerChoices()) if (!d || s.id !== d.id) items.push({ label: T('Otwórz w {0}', { 0: (s.name) }), action: () => openWith(s, rels) });
  if (d) items.push({ label: WEB ? T('Pobierz plik') : T('Otwórz programem domyślnym systemu'), action: () => openWith(null, rels) });
  return items;
}

// ---------- miniatury: widok ----------
const thumbSpecFor = (f) => metaOf(f.rel).thumbView || { dir: VIEW_PRESETS[S.thumbs.preset] || VIEW_PRESETS.iso };
const thumbKeyFor = (f) => `${thumbVer()}|${metaOf(f.rel).thumbView ? JSON.stringify(metaOf(f.rel).thumbView).slice(0, 80) : S.thumbs.preset}${metaOf(f.rel).splitObjects ? '|obj' : ''}`;
async function snapThumbFromView(rel) {
  const spec = viewer && viewer.getViewSpec ? viewer.getViewSpec() : null;
  if (!spec) return toast(T('Najpierw otwórz podgląd 3D'), true);
  await setMeta(rel, { thumbView: spec });
  thumbs.delete(rel);
  requestThumb(rel, true, true);
  toast(T('Ustawiono miniaturę z bieżącego widoku'));
  renderDetail();
}

// ---------- kolekcje ----------
const collections = () => (lib && lib.collections) || [];
const COLL_COLORS = ['#f2a03d', '#6aa7ff', '#5ec48a', '#e07ab8', '#8e6cd8', '#3ec7c2', '#ef6461', '#e6c84a'];
async function saveCollections(list) { lib.collections = await api.setCollections(list); renderSidebar(); }
async function newCollection(addRels = []) {
  const name = await promptModal(T('Nowa kolekcja'), '', T('Utwórz'));
  if (!name) return null;
  const c = { id: 'c' + Date.now().toString(36), name, color: COLL_COLORS[collections().length % COLL_COLORS.length] };
  await saveCollections([...collections(), c]);
  if (addRels.length) await addToCollection(c.id, addRels);
  return c;
}
async function addToCollection(id, rels) {
  for (const r of rels) { const cur = metaOf(r).collections || []; if (!cur.includes(id)) await setMeta(r, { collections: [...cur, id] }); }
  const c = collections().find((x) => x.id === id);
  toast(T('Dodano {0} do „{1}”', { 0: (rels.length === 1 ? T('1 model') : T('{0} modele', { 0: rels.length })), 1: (c ? c.name : '') }));
  renderSidebar(); renderGrid(); renderDetail();
}
async function removeFromCollection(id, rels) {
  for (const r of rels) await setMeta(r, { collections: (metaOf(r).collections || []).filter((x) => x !== id) });
  renderSidebar(); renderGrid(); renderDetail();
}
function pickCollectionModal(rels) {
  return modal(`<h3>${T('Dodaj do kolekcji')}</h3><div class="folder-pick" id="mList">${collections().map((c) => `<div data-c="${esc(c.id)}"><span class="dot" style="background:${esc(c.color)};display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:8px"></span>${esc(c.name)}</div>`).join('') || `<div style="color:var(--dim)">${T('Brak kolekcji')}</div>`}</div>
    <div class="btns"><button class="btn" id="mNew">${T('+ Nowa kolekcja')}</button><span style="flex:1"></span><button class="btn" id="mNo">${T('Anuluj')}</button></div>`, (box, close) => {
    box.querySelector('#mList').onclick = (e) => { const d = e.target.closest('[data-c]'); if (d) { close(true); addToCollection(d.dataset.c, rels); } };
    box.querySelector('#mNew').onclick = () => { close(true); newCollection(rels); };
    box.querySelector('#mNo').onclick = () => close(null);
  });
}
function collectionMenu(c, x, y) {
  ctxMenu(x, y, [
    { label: T('Zmień nazwę…'), action: async () => { const n = await promptModal(T('Nazwa kolekcji'), c.name, T('Zapisz')); if (n) saveCollections(collections().map((k) => (k.id === c.id ? { ...k, name: n } : k))); } },
    { label: T('Zmień kolor'), action: () => saveCollections(collections().map((k) => (k.id === c.id ? { ...k, color: COLL_COLORS[(COLL_COLORS.indexOf(k.color) + 1) % COLL_COLORS.length] } : k))) },
    '-',
    { label: T('Usuń kolekcję (pliki zostają)'), danger: true, action: async () => {
      if (!(await confirmModal(T('Usunąć kolekcję „{0}”?', { 0: (esc(c.name)) }), T('Modele zostaną na swoich miejscach, zniknie tylko kolekcja.'), T('Usuń')))) return;
      for (const f of lib.files) if ((metaOf(f.rel).collections || []).includes(c.id)) await setMeta(f.rel, { collections: metaOf(f.rel).collections.filter((x) => x !== c.id) });
      if (st.special === 'coll' && st.coll === c.id) st.special = 'all';
      saveCollections(collections().filter((k) => k.id !== c.id));
      renderGrid();
    } },
  ]);
}

// ---------- klienci ----------
const clientById = (id) => (S.clients || []).find((c) => c.id === id) || null;
function clientModal(c = null) {
  const v = c || { name: '', email: '', phone: '', address: '', notes: '' };
  return modal(`<h3>${c ? T('Klient') : T('Nowy klient')}</h3>
    <div class="form">
      <label>${T('Imię i nazwisko / firma')}<input class="field" id="cName" value="${esc(v.name)}"></label>
      <div class="two"><label>E-mail<input class="field" id="cEmail" value="${esc(v.email)}"></label><label>${T('Telefon')}<input class="field" id="cPhone" value="${esc(v.phone)}"></label></div>
      <label>${T('Adres')}<input class="field" id="cAddr" value="${esc(v.address)}"></label>
      <label>${T('Notatki')}<textarea class="notes" id="cNotes">${esc(v.notes)}</textarea></label>
    </div>
    <div class="btns">${c ? `<button class="btn danger" id="cDel">${T('Usuń')}</button><span style="flex:1"></span>` : ''}<button class="btn" id="mNo">${T('Anuluj')}</button><button class="btn primary" id="mOk">${T('Zapisz')}</button></div>`, (box, close) => {
    box.querySelector('#cName').focus();
    box.querySelector('#mNo').onclick = () => close(null);
    box.querySelector('#mOk').onclick = () => {
      const name = box.querySelector('#cName').value.trim();
      if (!name) return toast(T('Podaj nazwę klienta'), true);
      const data = { name, email: box.querySelector('#cEmail').value.trim(), phone: box.querySelector('#cPhone').value.trim(), address: box.querySelector('#cAddr').value.trim(), notes: box.querySelector('#cNotes').value };
      if (c) Object.assign(c, data); else S.clients.push({ id: 'k' + Date.now().toString(36), createdAt: Date.now(), ...data });
      saveSettings(); close(c || S.clients[S.clients.length - 1]);
    };
    const del = box.querySelector('#cDel');
    if (del) del.onclick = () => { S.clients = S.clients.filter((x) => x !== c); saveSettings(); close('deleted'); };
  });
}
function clientOptions(sel) {
  return `<option value="">${T('— bez klienta —')}</option>${(S.clients || []).slice().sort((a, b) => a.name.localeCompare(b.name, LOCALE)).map((c) => `<option value="${esc(c.id)}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}<option value="__new">${T('+ Nowy klient…')}</option>`;
}
let ordersClient = null;
function renderClients() {
  const el = $('#clients');
  const c = cur();
  const rows = (S.clients || []).map((k) => {
    const os = S.orders.filter((o) => o.clientId === k.id);
    const done = os.filter((o) => o.status === 'done');
    const last = os.reduce((m, o) => Math.max(m, o.createdAt), 0);
    return { k, n: os.length, revenue: done.reduce((a, o) => a + finalPrice(o), 0), profit: done.reduce((a, o) => a + finalPrice(o) - o.totals.cost, 0), last };
  }).sort((a, b) => b.revenue - a.revenue || a.k.name.localeCompare(b.k.name, LOCALE));
  el.innerHTML = `<div class="order-head"><div class="vtitle">${T('Klienci')}</div><span class="vsub">${T('{0} w bazie', { 0: (rows.length) })}</span><span style="flex:1"></span><button class="btn primary" id="clNew">${T('+ Nowy klient')}</button></div>
    ${rows.length ? `<table class="otable"><thead><tr><th>${T('Klient')}</th><th>${T('Kontakt')}</th><th class="r">${T('Zamówienia')}</th><th class="r">${T('Przychód')}</th><th class="r">${T('Zysk')}</th><th>${T('Ostatnie')}</th><th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr data-id="${esc(r.k.id)}"><td><b>${esc(r.k.name)}</b>${r.k.notes ? `<small class="cl-note">${esc(r.k.notes.slice(0, 80))}</small>` : ''}</td>
      <td class="small">${[r.k.email, r.k.phone].filter(Boolean).map(esc).join('<br>') || '—'}</td><td class="r mono">${r.n}</td><td class="r mono">${fmtMoney(r.revenue, c)}</td><td class="r mono">${fmtMoney(r.profit, c)}</td>
      <td class="small">${r.last ? new Date(r.last).toLocaleDateString(LOCALE) : '—'}</td>
      <td class="r nowrap"><button class="btn" data-orders>${T('Zamówienia')}</button><button class="icon-btn" data-edit title="Edytuj">✎</button></td></tr>`).join('')}</tbody></table>`
      : `<div class="empty-order"><div class="big">${T('Brak klientów')}</div>${T('Dodaj klienta tutaj albo wybierz „+ Nowy klient…” w wycenie zamówienia.')}</div>`}`;
  $('#clNew').onclick = async () => { if (await clientModal()) renderClients(); };
  el.querySelectorAll('tbody tr').forEach((tr) => {
    const k = clientById(tr.dataset.id);
    tr.querySelector('[data-edit]').onclick = async () => { if (await clientModal(k)) renderClients(); };
    tr.querySelector('[data-orders]').onclick = () => { ordersClient = k.id; ordersFilter = 'all'; setView({ special: 'orders' }); };
  });
}

// ---------- oferta PDF ----------
async function ensureThumb(rel) {
  if (thumbs.has(rel) && thumbs.get(rel) !== 'none') return thumbs.get(rel);
  await requestThumb(rel, true);
  for (let i = 0; i < 60 && !thumbs.has(rel); i++) await new Promise((r) => setTimeout(r, 250));
  const t = thumbs.get(rel);
  return t && t !== 'none' ? t : null;
}
async function buildOfferHtml({ no, name, client, items, total, cost, createdAt }) {
  const b = S.business, c = cur();
  // podział ceny na pozycje proporcjonalnie do kosztu pozycji
  const costs = items.map((it) => priceItems([{ parts: it.parts, minutes: it.minutes, qty: it.qty, plates: it.plates }], P(), false).cost);
  const sumC = costs.reduce((a, x) => a + x, 0) || 1;
  let left = Math.round(total * 100);
  const prices = costs.map((x, i) => { if (i === costs.length - 1) return left / 100; const v = Math.round(total * (x / sumC) * 100); left -= v; return v / 100; });
  const thumbsHtml = await Promise.all(items.map((it) => (it.rel ? ensureThumb(it.rel) : null)));
  const date = new Date(createdAt || Date.now());
  const valid = new Date(date.getTime() + (b.validityDays || 14) * 86400000);
  const e = esc;
  return `<!DOCTYPE html><html lang="${LANG}"><head><meta charset="utf-8"><title>${T('Oferta {0}', { 0: (e(no || '')) })}</title><style>
    @page { size: A4; margin: 0; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "Segoe UI", Arial, sans-serif; color: #1d2026; font-size: 11pt; }
    .page { padding: 18mm 18mm 16mm; }
    header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #f2a03d; padding-bottom: 10mm; margin-bottom: 8mm; }
    .biz b { font-size: 16pt; display: block; margin-bottom: 2mm; }
    .biz, .meta { line-height: 1.5; font-size: 9.5pt; color: #4a505a; }
    .meta { text-align: right; }
    .meta h1 { margin: 0 0 3mm; font-size: 22pt; color: #1d2026; letter-spacing: .5px; }
    .to { margin-bottom: 8mm; font-size: 10pt; line-height: 1.5; }
    .to small { color: #8a909a; text-transform: uppercase; letter-spacing: .8px; font-size: 8pt; display: block; margin-bottom: 1mm; }
    table { width: 100%; border-collapse: collapse; }
    th { text-align: left; font-size: 8pt; text-transform: uppercase; letter-spacing: .7px; color: #8a909a; border-bottom: 1px solid #d9dce1; padding: 2mm 2mm; }
    td { border-bottom: 1px solid #eceef1; padding: 3mm 2mm; vertical-align: middle; }
    td.r, th.r { text-align: right; white-space: nowrap; }
    .th { width: 18mm; } .th img { width: 16mm; height: 16mm; object-fit: contain; background: #f4f5f7; border-radius: 2mm; display: block; }
    .th div { width: 16mm; height: 16mm; background: #f4f5f7; border-radius: 2mm; }
    .nm b { display: block; } .nm small { color: #8a909a; font-size: 8.5pt; }
    .sum { margin-top: 6mm; display: flex; justify-content: flex-end; }
    .sum div { min-width: 70mm; border-top: 2px solid #1d2026; padding-top: 3mm; display: flex; justify-content: space-between; font-size: 14pt; font-weight: 700; }
    .notes { margin-top: 10mm; font-size: 9pt; color: #4a505a; line-height: 1.6; }
    footer { margin-top: 14mm; font-size: 8.5pt; color: #8a909a; border-top: 1px solid #eceef1; padding-top: 4mm; }
  </style></head><body><div class="page">
    <header><div class="biz"><b>${e(b.name || T('Druk 3D'))}</b>${[b.address, b.email, b.phone, b.taxId ? T('NIP: {0}', { 0: b.taxId }) : ''].filter(Boolean).map(e).join('<br>')}</div>
      <div class="meta"><h1>${T('OFERTA')}</h1>${T('{0}Data: {1}', { 0: (no ? `${T('Nr {0}', { 0: (e(no)) })}<br>` : ''), 1: (date.toLocaleDateString(LOCALE)) })}<br>${T('Ważna do: {0}', { 0: (valid.toLocaleDateString(LOCALE)) })}</div></header>
    ${client ? `<div class="to"><small>${T('Dla')}</small><b>${e(client.name)}</b>${[client.address, client.email, client.phone].filter(Boolean).map((x) => '<br>' + e(x)).join('')}</div>` : ''}
    ${name ? `<div class="to"><small>${T('Dotyczy')}</small>${e(name)}</div>` : ''}
    <table><thead><tr><th></th><th>${T('Pozycja')}</th><th>${T('Materiał')}</th><th class="r">${T('Ilość')}</th>${b.showItemPrices ? `<th class="r">${T('Cena')}</th>` : ''}</tr></thead><tbody>
      ${items.map((it, i) => `<tr><td class="th">${thumbsHtml[i] ? `<img src="${thumbsHtml[i]}">` : '<div></div>'}</td>
        <td class="nm"><b>${e(it.name)}</b><small>${it.plates > 1 ? T('{0} płyty · ', { 0: (it.plates) }) : ''}${fmtNum(it.parts.reduce((a, p) => a + (p.grams || 0), 0), 0)} g · ${fmtDuration(it.minutes)}</small></td>
        <td>${[...new Set(it.parts.map((p) => p.filament ? `${p.filament.type || ''} ${p.filament.color}`.trim() : ''))].filter(Boolean).map(e).join(', ')}</td>
        <td class="r">${T('{0} szt.', { 0: (it.qty * (it.copies || 1)) })}</td>${b.showItemPrices ? `<td class="r">${fmtMoney(prices[i], c)}</td>` : ''}</tr>`).join('')}
    </tbody></table>
    <div class="sum"><div><span>${T('Razem')}</span><span>${fmtMoney(total, c)}</span></div></div>
    ${b.bank ? `<div class="notes">${T('Płatność: {0}', { 0: (e(b.bank)) })}</div>` : ''}
    <footer>${e(b.footer || '')}</footer>
  </div></body></html>`;
}
async function offerFromCurrentOrder() {
  const lines = orderLines().filter((l) => !l.missing && l.qty > 0);
  if (!lines.length) return toast(T('Wycena jest pusta'), true);
  const r = priceItems(lines.map(lineItem), P());
  const html = await buildOfferHtml({ no: null, name: order().name, client: clientById(order().clientId), items: lines.map((l) => ({ rel: l.f ? l.f.rel : null, name: l.name, qty: l.qty, copies: l.copies, minutes: l.minutes || 0, plates: l.plates || 1, parts: l.parts.map((p) => ({ grams: p.grams || 0, filament: p.filament })) })), total: P().margin > 0 || P().roundTo > 0 ? r.price : r.cost, cost: r.cost });
  const p = await safe(() => api.savePdf(html, T('Oferta - {0}.pdf', { 0: ((order().name || T('wycena')).replace(/[\\/:*?"<>|]/g, '_')) })));
  if (p) toast(WEB ? T('Otworzono okno drukowania – wybierz „Zapisz jako PDF”') : T('Zapisano ofertę PDF'));
}
async function offerFromOrder(o) {
  const html = await buildOfferHtml({ no: o.no, name: o.name, client: clientById(o.clientId) || (o.clientName ? { name: o.clientName } : null), createdAt: o.createdAt,
    items: o.items.map((it) => ({ rel: it.rel && lib && lib.files.some((f) => f.rel === it.rel) ? it.rel : null, name: it.name, qty: it.qty, copies: it.copies || 1, minutes: it.minutes, plates: it.plates || 1, parts: it.parts.map((p) => ({ grams: p.grams, filament: filamentById(p.filamentId) || { id: p.filamentId, pricePerKg: p.pricePerKg, color: p.label, type: '' } })) })),
    total: finalPrice(o), cost: o.totals.cost });
  const p = await safe(() => api.savePdf(html, T('Oferta {0} - {1}.pdf', { 0: (o.no.replace('/', '-')), 1: (o.name.replace(/[\\/:*?"<>|]/g, '_')) })));
  if (p) toast(WEB ? T('Otworzono okno drukowania – wybierz „Zapisz jako PDF”') : T('Zapisano ofertę PDF'));
}

// ---------- kolejka druku ----------
function orderPrintMinutes(o) {
  return o.items.reduce((a, it) => a + (it.minutes || 0) * it.qty, 0);
}
function schedule() {
  const q = S.queue;
  const list = S.orders.filter((o) => o.status === 'printing' || (q.includeQuoted && o.status === 'quoted'))
    .sort((a, b) => (a.queuePos ?? 1e9) - (b.queuePos ?? 1e9) || a.createdAt - b.createdAt);
  const printers = Math.max(1, q.printers | 0);
  const free = new Array(printers).fill(Date.now());
  const hpd = Math.min(24, Math.max(1, Number(q.hoursPerDay) || 24)), sh = Math.min(23, Math.max(0, Number(q.startHour) || 0));
  const align = (t) => { // przesuń start do okna pracy
    if (hpd >= 24) return t;
    const d = new Date(t), dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate(), sh).getTime(), dayEnd = dayStart + hpd * 3600000;
    if (t < dayStart) return dayStart;
    if (t >= dayEnd) return dayStart + 86400000;
    return t;
  };
  const addWork = (t, min) => { // praca tylko w oknie godzin
    let left = min * 60000; t = align(t);
    while (left > 0) {
      if (hpd >= 24) return t + left;
      const d = new Date(t), dayEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate(), sh).getTime() + hpd * 3600000;
      const chunk = Math.min(left, dayEnd - t);
      t += chunk; left -= chunk;
      if (left > 0) t = align(t + 1);
    }
    return t;
  };
  return list.map((o) => {
    let pi = 0; for (let i = 1; i < printers; i++) if (free[i] < free[pi]) pi = i;
    const plates = o.items.reduce((a, it) => a + (it.plates || 1) * it.qty, 0);
    const minutes = orderPrintMinutes(o) + plates * (P().minPerPrint || 0);
    const start = align(free[pi]);
    const end = addWork(start, minutes);
    free[pi] = end;
    const late = o.deadline ? end - new Date(o.deadline + 'T23:59:59').getTime() : -1;
    return { o, printer: pi, start, end, minutes, late };
  });
}
function renderQueue() {
  const el = $('#queue');
  const q = S.queue;
  const sch = schedule();
  const fmtDT = (t) => new Date(t).toLocaleString(LOCALE, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const t0 = Date.now(), t1 = Math.max(t0 + 7 * 86400000, ...sch.map((s) => s.end));
  const span = t1 - t0, W = 1000, rowH = 44, printers = Math.max(1, q.printers | 0);
  const days = Math.ceil(span / 86400000) + 1;
  const dayLines = Array.from({ length: days }, (_, i) => { const d = new Date(new Date(t0).setHours(0, 0, 0, 0) + i * 86400000); const x = (d.getTime() - t0) / span * W; return x >= 0 && x <= W ? `<line x1="${x}" x2="${x}" y1="0" y2="${printers * rowH + 18}" class="gl"/><text x="${x + 4}" y="${printers * rowH + 16}" class="gt">${d.toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit' })}</text>` : ''; }).join('');
  const bars = sch.map((s, i) => { const x = (s.start - t0) / span * W, w = Math.max(3, (s.end - s.start) / span * W); return `<g><rect x="${x}" y="${s.printer * rowH + 3}" width="${w}" height="${rowH - 6}" rx="4" class="gbar ${s.late > 0 ? 'late' : ''} ${s.o.status}"><title>${esc(s.o.no + ' ' + s.o.name)}</title></rect>${w > 60 ? `<text x="${x + 6}" y="${s.printer * rowH + rowH / 2 + 4}" class="bt">${esc(s.o.no)}</text>` : ''}</g>`; }).join('');
  el.innerHTML = `<div class="order-head"><div class="vtitle">${T('Kolejka druku')}</div><span class="vsub">${T('{0} zamówień · {1} pracy drukarek', { 0: (sch.length), 1: (fmtDuration(sch.reduce((a, s) => a + s.minutes, 0))) })}</span><span style="flex:1"></span></div>
    <div class="qsettings">
      <label>${T('Drukarki')} <input type="number" id="qP" min="1" max="20" value="${q.printers}"></label>
      <label>${T('Druk od')} <input type="number" id="qS" min="0" max="23" value="${q.startHour}">:00</label>
      <label>${T('przez')} <input type="number" id="qH" min="1" max="24" value="${q.hoursPerDay}"> ${T('h dziennie')}</label>
      <label class="check"><input type="checkbox" id="qQ" ${q.includeQuoted ? 'checked' : ''}> ${T('uwzględnij też „Wycenione”')}</label>
    </div>
    ${sch.length ? `<svg class="gantt" viewBox="0 0 ${W} ${printers * rowH + 22}">${dayLines}${bars}</svg>
    <table class="otable queue"><thead><tr><th></th><th>${T('Nr')}</th><th>${T('Zamówienie')}</th><th>${T('Klient')}</th><th class="r">${T('Czas')}</th><th>${T('Start')}</th><th>${T('Koniec')}</th><th>${T('Termin')}</th><th></th></tr></thead><tbody>
    ${sch.map((s, i) => `<tr data-id="${esc(s.o.id)}" class="${s.late > 0 ? 'late' : ''}"><td class="nowrap"><button class="icon-btn" data-up ${i === 0 ? 'disabled' : ''}>▲</button><button class="icon-btn" data-down ${i === sch.length - 1 ? 'disabled' : ''}>▼</button></td>
      <td class="mono">${esc(s.o.no)}</td><td>${esc(s.o.name)}${printers > 1 ? `<small class="cl-note">${T('drukarka {0}', { 0: (s.printer + 1) })}</small>` : ''}</td><td class="small">${esc((clientById(s.o.clientId) || {}).name || s.o.clientName || '')}</td>
      <td class="r mono">${fmtDuration(s.minutes)}</td><td class="small">${fmtDT(s.start)}</td><td class="small"><b>${fmtDT(s.end)}</b></td>
      <td><input type="date" class="cell date" data-deadline value="${esc(s.o.deadline || '')}"></td>
      <td class="small">${s.o.deadline ? (s.late > 0 ? `<span class="late-badge">${T('spóźnione o {0} d', { 0: (Math.ceil(s.late / 86400000)) })}</span>` : `<span class="ok-badge">${T('na czas')}</span>`) : ''}</td></tr>`).join('')}</tbody></table>
    <p class="hint">${T('Czas obejmuje druk wszystkich płyt i {0} min obsługi na płytę. Drukarka pracuje od {1}:00 przez {2} h dziennie (24 = bez przerw).', { 0: (P().minPerPrint), 1: (q.startHour), 2: (q.hoursPerDay) })}</p>`
    : `<div class="empty-order"><div class="big">${T('Kolejka jest pusta')}</div>${T('Zamówienia ze statusem „W druku” pojawią się tutaj z przewidywanym terminem ukończenia.')}</div>`}`;
  const num = (id, k, min, max) => { const i = $(id); i.onchange = () => { q[k] = Math.min(max, Math.max(min, parseInt(i.value, 10) || min)); saveSettings(); renderQueue(); }; };
  num('#qP', 'printers', 1, 20); num('#qS', 'startHour', 0, 23); num('#qH', 'hoursPerDay', 1, 24);
  $('#qQ').onchange = (e) => { q.includeQuoted = e.target.checked; saveSettings(); renderQueue(); };
  el.querySelectorAll('tbody tr').forEach((tr, i) => {
    const o = S.orders.find((x) => x.id === tr.dataset.id);
    const move = (d) => { const ids = sch.map((s) => s.o); const j = i + d; [ids[i], ids[j]] = [ids[j], ids[i]]; ids.forEach((x, k) => { x.queuePos = k; }); saveSettings(); renderQueue(); };
    tr.querySelector('[data-up]').onclick = () => move(-1);
    tr.querySelector('[data-down]').onclick = () => move(1);
    tr.querySelector('[data-deadline]').onchange = (e) => { o.deadline = e.target.value || null; saveSettings(); renderQueue(); };
  });
}

// ---------- statystyki (wykresy) ----------
function statsHtml() {
  const c = cur();
  const done = S.orders.filter((o) => o.status === 'done');
  if (!done.length) return `<div class="muted-note" style="padding:8px 0">${T('Wykresy pojawią się po pierwszym zamówieniu ze statusem „Wydane”.')}</div>`;
  const now = new Date();
  const months = Array.from({ length: 12 }, (_, i) => { const d = new Date(now.getFullYear(), now.getMonth() - 11 + i, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; });
  const agg = months.map((m) => { const os = done.filter((o) => monthKey(o.statusAt?.done || o.createdAt) === m); const rev = os.reduce((a, o) => a + finalPrice(o), 0), cost = os.reduce((a, o) => a + o.totals.cost, 0); return { m, rev, cost, profit: rev - cost }; });
  const max = Math.max(1, ...agg.map((a) => Math.max(a.rev, a.cost)));
  const W = 720, H = 190, pad = 34, bw = (W - pad) / 12;
  const y = (v) => H - 22 - (v / max) * (H - 40);
  const ticks = [0, 0.5, 1].map((t) => max * t);
  const chart = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${T('Przychód, koszt i zysk w ostatnich 12 miesiącach')}">
    ${ticks.map((t) => `<line x1="${pad}" x2="${W}" y1="${y(t)}" y2="${y(t)}" class="gl"/><text x="${pad - 4}" y="${y(t) + 3}" class="gt" text-anchor="end">${Math.round(t)}</text>`).join('')}
    ${agg.map((a, i) => { const x = pad + i * bw; const lbl = new Date(+a.m.slice(0, 4), +a.m.slice(5) - 1, 1).toLocaleDateString(LOCALE, { month: 'short' });
      return `<g><rect x="${x + bw * 0.14}" y="${y(a.rev)}" width="${bw * 0.34}" height="${H - 22 - y(a.rev)}" rx="2" class="b-rev"><title>${T('{0}: przychód {1}', { 0: (lbl), 1: (fmtMoney(a.rev, c)) })}</title></rect>
      <rect x="${x + bw * 0.52}" y="${y(a.cost)}" width="${bw * 0.34}" height="${H - 22 - y(a.cost)}" rx="2" class="b-cost"><title>${T('{0}: koszt {1}', { 0: lbl, 1: fmtMoney(a.cost, c) })}</title></rect>
      ${a.rev ? `<text x="${x + bw / 2}" y="${y(Math.max(a.rev, a.cost)) - 4}" class="gv" text-anchor="middle">${a.profit >= 0 ? '+' : ''}${Math.round(a.profit)}</text>` : ''}
      <text x="${x + bw / 2}" y="${H - 6}" class="gt" text-anchor="middle">${lbl}</text></g>`; }).join('')}
  </svg>
  <div class="legend2"><span><i class="b-rev"></i>${T('Przychód')}</span><span><i class="b-cost"></i>${T('Koszt własny')}</span><span>${T('liczba nad słupkami = zysk ({0})', { 0: (esc(c)) })}</span></div>`;
  // zysk wg kategorii (folder najwyższego poziomu) – przychód dzielony proporcjonalnie do kosztu pozycji
  const cat = new Map();
  for (const o of done) {
    const costs = o.items.map((it) => priceItems([{ parts: it.parts.map((p) => ({ grams: p.grams, filament: { id: p.filamentId, pricePerKg: p.pricePerKg } })), minutes: it.minutes, qty: it.qty, plates: it.plates || 1 }], P(), false).cost);
    const sum = costs.reduce((a, x) => a + x, 0) || 1;
    o.items.forEach((it, i) => {
      const k = it.rel ? (it.rel.includes('/') ? it.rel.split('/')[0] : T('(główny folder)')) : T('Pozycje ręczne');
      const share = costs[i] / sum;
      const e = cat.get(k) || { rev: 0, cost: 0, n: 0 };
      e.rev += finalPrice(o) * share; e.cost += o.totals.cost * share; e.n += it.qty;
      cat.set(k, e);
    });
  }
  const cats = [...cat.entries()].map(([k, v]) => ({ k, ...v, profit: v.rev - v.cost })).sort((a, b) => b.profit - a.profit);
  const cmax = Math.max(1, ...cats.map((x) => Math.abs(x.profit)));
  const catHtml = cats.map((x) => `<div class="hbar"><span class="hl" title="${esc(x.k)}">${esc(x.k)}</span><span class="ht"><i style="width:${Math.abs(x.profit) / cmax * 100}%" class="${x.profit < 0 ? 'neg' : ''}"></i></span><b>${fmtMoney(x.profit, c)}</b><small>${T('{0} szt. · marża {1}%', { 0: (x.n), 1: (x.rev ? Math.round(x.profit / x.rev * 100) : 0) })}</small></div>`).join('');
  // zużycie filamentów (wydane)
  const fil = new Map();
  for (const o of done) for (const it of o.items) for (const p of it.parts) { const e = fil.get(p.filamentId || p.label) || { label: p.label, hex: p.hex, g: 0 }; e.g += p.grams * it.qty; fil.set(p.filamentId || p.label, e); }
  const fl = [...fil.values()].sort((a, b) => b.g - a.g);
  const fmax = Math.max(1, ...fl.map((x) => x.g));
  const filHtml = fl.map((x) => `<div class="hbar"><span class="hl">${swatch({ hex: x.hex })}${esc(x.label)}</span><span class="ht"><i style="width:${x.g / fmax * 100}%;background:${esc(x.hex || 'var(--accent)')}"></i></span><b>${fmtNum(x.g / 1000, 2)} kg</b><small></small></div>`).join('');
  return `<div class="stats-grid"><div class="scard wide"><h4>${T('Ostatnie 12 miesięcy')}</h4>${chart}</div>
    <div class="scard"><h4>${T('Zysk wg kategorii (folderów)')}</h4>${catHtml}</div>
    <div class="scard"><h4>${T('Zużycie filamentów (wydane zamówienia)')}</h4>${filHtml}</div></div>`;
}

// ---------- aktualizacje ----------
let updateState = null;
function renderUpdateBanner() {
  const b = $('#updBanner');
  if (!updateState || updateState.state === 'none' || updateState.state === 'error') { b.hidden = true; return; }
  b.hidden = false;
  if (updateState.state === 'available') b.innerHTML = `${T('Dostępna nowa wersja {0}', { 0: (esc(updateState.version)) })} <button class="toast-btn" id="updGo">${updateState.manual ? T('Pobierz ze strony') : T('Pobierz')}</button><button class="icon-btn" id="updX">✕</button>`;
  if (updateState.state === 'progress') b.innerHTML = T('Pobieranie aktualizacji… {0}%', { 0: (updateState.percent) });
  if (updateState.state === 'downloaded') b.innerHTML = `${T('Aktualizacja {0} gotowa', { 0: (esc(updateState.version)) })} <button class="toast-btn" id="updInst">${T('Uruchom ponownie i zainstaluj')}</button>`;
  const g = $('#updGo'); if (g) g.onclick = () => api.updateDownload();
  const x = $('#updX'); if (x) x.onclick = () => { b.hidden = true; };
  const i = $('#updInst'); if (i) i.onclick = () => api.updateInstall();
}
api.onUpdate((d) => { updateState = d; renderUpdateBanner(); if (d.state === 'error' && d.manual) toast(T('Nie udało się sprawdzić aktualizacji'), true); });
api.onInboxError((d) => toast(d.reason === 'too-big' ? T('Archiwum {0} jest za duże po rozpakowaniu — pominięte.', { 0: d.file }) : T('Archiwum {0} jest uszkodzone — pominięte.', { 0: d.file }), true));
api.onInboxAdded((d) => {
  toast(T('Nowe w „{0}”: {1} (z {2})', { 0: (S.inbox.target), 1: (d.added.length === 1 ? baseName(d.added[0]) : d.added.length + T(' pliki')), 2: (d.file) }), false, { label: T('Pokaż'), fn: () => setView({ special: 'folder', folder: S.inbox.target }) });
});


// ---------- kalendarz ----------
const cal = { y: new Date().getFullYear(), m: new Date().getMonth() };
const plans = () => (Array.isArray(S.plans) ? S.plans : (S.plans = []));
const planById = (id) => plans().find((p) => p.id === id);
const orderById = (id) => S.orders.find((o) => o.id === id);
function calEvents() { let sch = []; try { sch = lib ? schedule() : []; } catch {} return collectEvents(S.orders, plans(), sch, dayKey(new Date())); }
const fmtDay = (k, opt = { weekday: 'short', day: 'numeric', month: 'short' }) => parseDay(k).toLocaleDateString(LOCALE, opt);
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
function evLabel(e) {
  if (e.kind === 'plan') return e.plan.title || T('Wydruk');
  return `${e.order.no} ${e.order.name}`;
}
function evChip(e) {
  const cls = e.kind === 'deadline' ? `deadline ${e.overdue ? 'overdue' : e.soon ? 'soon' : ''} ${e.active ? '' : 'inactive'}` : e.kind === 'finish' ? `finish ${e.late ? 'late' : ''}` : `plan ${e.plan.done ? 'done' : ''} ${e.overdue ? 'overdue' : ''}`;
  const ico = e.kind === 'deadline' ? '⚑' : e.kind === 'finish' ? '◷' : e.plan.done ? '✓' : '●';
  const tip = e.kind === 'deadline' ? T('Termin zamówienia {0}', { 0: evLabel(e) }) : e.kind === 'finish' ? T('Przewidywany koniec druku (kolejka): {0}, {1}', { 0: evLabel(e), 1: e.time }) : `${evLabel(e)}${e.time ? ' · ' + e.time : ''}${e.plan.note ? ' · ' + e.plan.note : ''}`;
  const drag = e.kind !== 'finish' || false;
  return `<div class="cev ${cls}" data-ev="${esc(e.id)}" ${drag && e.kind !== 'finish' ? 'draggable="true"' : ''} title="${esc(tip)}"><i>${ico}</i>${e.time && e.kind === 'plan' ? `<b>${esc(e.time)}</b> ` : ''}${esc(evLabel(e))}</div>`;
}
function renderCalendar() {
  const el = $('#calendar');
  const today = dayKey(new Date());
  const ev = calEvents(), map = byDay(ev);
  const grid = monthGrid(cal.y, cal.m);
  const wd = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(LOCALE, { weekday: 'short' }));
  const title = cap(new Date(cal.y, cal.m, 1).toLocaleDateString(LOCALE, { month: 'long', year: 'numeric' }));
  const agendaEnd = addDays(today, 14);
  const agenda = ev.filter((e) => (e.date >= today && e.date <= agendaEnd) || (e.kind === 'deadline' && e.overdue) || (e.kind === 'plan' && e.overdue));
  const aMap = byDay(agenda);
  el.innerHTML = `
    <div class="cal-head">
      <h2>${T('Kalendarz')}</h2>
      <div class="cal-nav"><button class="icon-btn" id="calPrev" title="${T('Poprzedni miesiąc')}">‹</button><b>${esc(title)}</b><button class="icon-btn" id="calNext" title="${T('Następny miesiąc')}">›</button><button class="btn small" id="calToday">${T('Dziś')}</button></div>
      <span style="flex:1"></span>
      <button class="btn primary" id="calAdd">${T('+ Zaplanuj druk')}</button>
    </div>
    <div class="cal-grid">
      ${wd.map((d) => `<div class="cal-wd">${esc(d)}</div>`).join('')}
      ${grid.map((d) => `<div class="cal-day ${d.inMonth ? '' : 'out'} ${d.key === today ? 'today' : ''} ${d.key < today ? 'past' : ''}" data-day="${d.key}">
        <div class="cd-num">${d.day}</div><div class="cd-evs">${(map.get(d.key) || []).map(evChip).join('')}</div></div>`).join('')}
    </div>
    <div class="cal-legend"><span><i class="lg deadline">⚑</i>${T('termin zamówienia')}</span><span><i class="lg plan">●</i>${T('zaplanowany druk')}</span><span><i class="lg finish">◷</i>${T('przewidywany koniec druku (kolejka)')}</span><span class="muted">${T('Kliknij dzień, aby zaplanować druk. Przeciągnij wpis, aby zmienić datę.')}</span></div>
    <div class="cal-agenda"><h4>${T('Najbliższe 14 dni')}</h4>
      ${agenda.length ? [...aMap.entries()].map(([k, list]) => `<div class="ag-day ${k < today ? 'past' : ''} ${k === today ? 'today' : ''}"><div class="ag-date">${k === today ? T('Dziś') : k === addDays(today, 1) ? T('Jutro') : esc(cap(fmtDay(k)))}${k < today ? ` <span class="late-badge">${T('po terminie')}</span>` : ''}</div><div class="ag-list">${list.map(evChip).join('')}</div></div>`).join('') : `<div class="muted-note">${T('Nic zaplanowanego. Ustaw termin zamówienia albo zaplanuj druk.')}</div>`}
    </div>`;
  $('#calPrev').onclick = () => { cal.m--; if (cal.m < 0) { cal.m = 11; cal.y--; } renderCalendar(); };
  $('#calNext').onclick = () => { cal.m++; if (cal.m > 11) { cal.m = 0; cal.y++; } renderCalendar(); };
  $('#calToday').onclick = () => { const d = new Date(); cal.y = d.getFullYear(); cal.m = d.getMonth(); renderCalendar(); };
  $('#calAdd').onclick = () => planModal(null, { date: today });
  const evById = new Map(ev.map((e) => [e.id, e]));
  el.querySelectorAll('.cal-day').forEach((c) => {
    c.onclick = (e) => { if (!e.target.closest('.cev')) planModal(null, { date: c.dataset.day }); };
    c.addEventListener('dragover', (e) => { if (calDrag) { e.preventDefault(); c.classList.add('drop-hover'); } });
    c.addEventListener('dragleave', () => c.classList.remove('drop-hover'));
    c.addEventListener('drop', (e) => { e.preventDefault(); c.classList.remove('drop-hover'); if (calDrag) moveEvent(calDrag, c.dataset.day); calDrag = null; });
  });
  el.querySelectorAll('.cev').forEach((ch) => {
    const e = evById.get(ch.dataset.ev);
    ch.onclick = (x) => { x.stopPropagation(); openEvent(e); };
    ch.addEventListener('dragstart', (x) => { calDrag = e; x.dataTransfer.setData('text/plain', e.id); x.dataTransfer.effectAllowed = 'move'; });
    ch.addEventListener('dragend', () => { calDrag = null; });
  });
}
let calDrag = null;
function calChanged() { saveSettings(); if (st.special === 'calendar') renderCalendar(); if (st.special === 'queue') renderQueue(); updateBell(); }
function moveEvent(e, day) {
  if (e.kind === 'plan') {
    const p = e.plan, prev = p.date; if (prev === day) return;
    p.date = day; calChanged();
    toast(T('Przeniesiono „{0}” na {1}', { 0: p.title, 1: fmtDay(day) }), false, { label: T('Cofnij'), fn: () => { p.date = prev; calChanged(); } });
  } else if (e.kind === 'deadline') {
    const o = e.order, prev = o.deadline; if (prev === day) return;
    o.deadline = day; calChanged();
    toast(T('Nowy termin zamówienia {0}: {1}', { 0: o.no, 1: fmtDay(day) }), false, { label: T('Cofnij'), fn: () => { o.deadline = prev; calChanged(); } });
  }
}
function openEvent(e) {
  if (!e) return;
  if (e.kind === 'plan') planModal(e.plan);
  else orderEventModal(e.order);
}
function orderEventModal(o) {
  const sch = (() => { try { return schedule().find((s) => s.o.id === o.id); } catch { return null; } })();
  const client = clientById(o.clientId) || (o.clientName ? { name: o.clientName } : null);
  const stLabel = { quoted: T('Wycenione'), printing: T('W druku'), done: T('Wydane'), cancelled: T('Anulowane') }[o.status] || o.status;
  return modal(`<h3>${T('Zamówienie {0}', { 0: esc(o.no) })}</h3>
    <div class="ev-info"><div><span>${T('Nazwa')}</span><b>${esc(o.name)}</b></div>
      ${client ? `<div><span>${T('Klient')}</span><b>${esc(client.name)}</b></div>` : ''}
      <div><span>${T('Status')}</span><b>${esc(stLabel)}</b></div>
      ${sch ? `<div><span>${T('Koniec druku (kolejka)')}</span><b class="${sch.late > 0 ? 'warn' : ''}">${esc(new Date(sch.end).toLocaleString(LOCALE, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))}${sch.late > 0 ? ' · ' + T('spóźnione o {0} d', { 0: Math.ceil(sch.late / 86400000) }) : ''}</b></div>` : ''}
      <div><span>${T('Termin')}</span><input type="date" class="field sm" id="evDl" value="${esc(o.deadline || '')}"></div></div>
    <div class="btns"><button class="btn" id="evOrders">${T('Pokaż w zamówieniach')}</button><button class="btn" id="evPlan">${T('Zaplanuj druk…')}</button><span style="flex:1"></span><button class="btn" id="evNo">${T('Zamknij')}</button><button class="btn primary" id="evOk">${T('Zapisz')}</button></div>`, (box, close) => {
    box.querySelector('#evNo').onclick = () => close(null);
    box.querySelector('#evOk').onclick = () => { const v = box.querySelector('#evDl').value; o.deadline = isDay(v) ? v : null; calChanged(); close(true); };
    box.querySelector('#evOrders').onclick = () => { close(null); setView({ special: 'orders' }); };
    box.querySelector('#evPlan').onclick = () => { close(null); planModal(null, { orderId: o.id, date: dayKey(new Date()) }); };
  });
}
/** Okno planowania druku: nowy wpis (preset: { date, rels, orderId }) albo edycja istniejącego. */
function planModal(plan, preset = {}) {
  const isNew = !plan;
  const rels = plan ? plan.rels || [] : preset.rels || [];
  const ord = orderById(plan ? plan.orderId : preset.orderId);
  const defTitle = plan ? plan.title : ord ? `${ord.no} ${ord.name}` : rels.length ? rels.map((r) => baseName(r).replace(/\.[^.]+$/, '')).slice(0, 3).join(', ') + (rels.length > 3 ? ` +${rels.length - 3}` : '') : '';
  const active = S.orders.filter((o) => ['quoted', 'printing'].includes(o.status) || o.id === (plan ? plan.orderId : preset.orderId));
  const pr = myPrinters();
  return modal(`<h3>${isNew ? T('Zaplanuj druk') : T('Zaplanowany druk')}</h3>
    <div class="plan-form">
      <label><span>${T('Co drukujesz')}</span><input class="field" id="plT" value="${esc(defTitle)}" placeholder="${T('np. {0}', { 0: T('Wazon dla klientki') })}" spellcheck="false"></label>
      <div class="row2"><label><span>${T('Dzień')}</span><input type="date" class="field" id="plD" value="${esc(plan ? plan.date : preset.date || dayKey(new Date()))}"></label>
        <label><span>${T('Godzina (opcjonalnie)')}</span><input type="time" class="field" id="plH" value="${esc(plan ? plan.time || '' : '')}"></label></div>
      <div class="row2"><label><span>${T('Zamówienie')}</span><select class="field" id="plO"><option value="">${T('— bez zamówienia —')}</option>${active.map((o) => `<option value="${esc(o.id)}" ${ord && ord.id === o.id ? 'selected' : ''}>${esc(o.no + ' ' + o.name)}</option>`).join('')}</select></label>
        ${pr.length ? `<label><span>${T('Drukarka')}</span><select class="field" id="plP"><option value="">—</option>${pr.map((x) => `<option value="${esc(x.id)}" ${plan && plan.printerId === x.id ? 'selected' : ''}>${esc(printerTitle(x))}</option>`).join('')}</select></label>` : ''}</div>
      ${rels.length ? `<div class="pl-models"><span>${T('Modele')}</span>${rels.map((r) => `<em>${esc(baseName(r))}</em>`).join('')}</div>` : ''}
      <label><span>${T('Notatka')}</span><textarea class="field" id="plN" rows="2" placeholder="${T('np. {0}', { 0: T('PETG, podpory drzewiaste') })}">${esc(plan ? plan.note || '' : '')}</textarea></label>
      ${!isNew ? `<label class="check"><input type="checkbox" id="plX" ${plan.done ? 'checked' : ''}> ${T('Wydrukowane')}</label>` : ''}
      <p class="hint">${S.notify && S.notify.enabled && S.notify.plans ? T('Przypomnę o tym wydruku o wybranej godzinie (bez godziny – o {0}:00).', { 0: S.notify.hour }) : T('Przypomnienia o zaplanowanych wydrukach są wyłączone w ustawieniach.')}</p>
    </div>
    <div class="btns">${!isNew ? `<button class="btn danger" id="plDel">${T('Usuń')}</button>` : ''}<span style="flex:1"></span><button class="btn" id="plNo">${T('Anuluj')}</button><button class="btn primary" id="plOk">${T('Zapisz')}</button></div>`, (box, close) => {
    const $b = (q) => box.querySelector(q);
    $b('#plT').focus();
    $b('#plO').onchange = (e) => { const o = orderById(e.target.value); if (o && !$b('#plT').value.trim()) $b('#plT').value = `${o.no} ${o.name}`; };
    $b('#plNo').onclick = () => close(null);
    if ($b('#plDel')) $b('#plDel').onclick = () => { S.plans = plans().filter((p) => p !== plan); calChanged(); close(true); toast(T('Usunięto z kalendarza')); };
    $b('#plOk').onclick = () => {
      const date = $b('#plD').value, title = $b('#plT').value.trim();
      if (!isDay(date)) return toast(T('Wybierz dzień'), true);
      if (!title) return toast(T('Wpisz, co drukujesz'), true);
      const data = { title, date, time: $b('#plH').value || null, orderId: $b('#plO').value || null, printerId: $b('#plP') ? $b('#plP').value || null : null, note: $b('#plN').value.trim(), rels };
      if (isNew) plans().push({ id: 'pl' + Date.now().toString(36), done: false, ...data });
      else Object.assign(plan, data, { done: $b('#plX').checked });
      calChanged(); close(true);
      if (isNew) toast(T('Zaplanowano: {0}, {1}', { 0: title, 1: fmtDay(date) + (data.time ? ' ' + data.time : '') }), false, st.special !== 'calendar' ? { label: T('Pokaż'), fn: () => { const d = parseDay(date); cal.y = d.getFullYear(); cal.m = d.getMonth(); setView({ special: 'calendar' }); } } : null);
    };
  });
}

// ---------- powiadomienia ----------
const feed = []; // powiadomienia z tej sesji (lista pod dzwonkiem)
function notifText(n) {
  const o = n.order, name = o ? `${o.no} ${o.name}` : '';
  const client = o ? (clientById(o.clientId) || {}).name || o.clientName || '' : '';
  switch (n.type) {
    case 'soon': return { title: T('Zbliża się termin: {0}', { 0: name }), body: (n.days === 1 ? T('Termin jutro ({0}).', { 0: fmtDay(o.deadline) }) : T('Termin za {0} dni ({1}).', { 0: n.days, 1: fmtDay(o.deadline) })) + (client ? ' ' + client : '') };
    case 'today': return { title: T('Dziś mija termin: {0}', { 0: name }), body: client || T('Zamówienie powinno być dziś gotowe.') };
    case 'overdue': return { title: T('Termin minął: {0}', { 0: name }), body: T('Spóźnienie: {0} d (termin {1}).', { 0: n.days, 1: fmtDay(o.deadline) }) };
    case 'queueLate': return { title: T('Zamówienie nie zdąży na termin: {0}', { 0: name }), body: T('Według kolejki druku skończy się ok. {0} d po terminie ({1}).', { 0: n.days, 1: fmtDay(o.deadline) }) };
    case 'plan': { const p = n.plan, prn = myPrinters().find((x) => x.id === p.printerId); return { title: T('Zaplanowany druk: {0}', { 0: p.title }), body: [p.time ? T('Dziś o {0}', { 0: p.time }) : T('Na dziś'), prn ? printerTitle(prn) : '', p.note || ''].filter(Boolean).join(' · ') }; }
    default: return { title: 'ModelVault', body: '' };
  }
}
function goToNotification(n) {
  api.focusWindow().catch(() => {});
  if (n.plan) { const d = parseDay(n.plan.date); cal.y = d.getFullYear(); cal.m = d.getMonth(); setView({ special: 'calendar' }); planModal(planById(n.plan.id) || n.plan); return; }
  if (n.order) { const o = orderById(n.order.id) || n.order; if (o.deadline) { const d = parseDay(o.deadline); cal.y = d.getFullYear(); cal.m = d.getMonth(); } setView({ special: 'calendar' }); orderEventModal(o); }
}
function showSystemNotification(n) {
  const { title, body } = notifText(n);
  feed.unshift({ ...n, title, body, at: Date.now() }); feed.splice(30);
  try {
    if (typeof Notification === 'undefined' || Notification.permission === 'denied') return;
    const x = new Notification(title, { body, icon: 'icon.png', tag: n.key });
    x.onclick = () => goToNotification(n);
  } catch (e) { console.warn('notify', e); }
}
function checkNotifications() {
  if (!S || !S.notify) return;
  const N = S.notify;
  if (!N.enabled) { updateBell(); return; }
  let sch = []; try { sch = lib ? schedule() : []; } catch {}
  const list = dueNotifications({ orders: S.orders, plans: plans(), schedule: sch }, Date.now(), N.sent || {}, N);
  if (list.length) {
    N.sent = N.sent || {};
    for (const n of list.slice(0, 6)) showSystemNotification(n); // nie zasypujemy przy pierwszym uruchomieniu
    for (const n of list) N.sent[n.key] = Date.now();
    N.sent = pruneSent(N.sent);
    saveSettings();
  }
  updateBell();
}
function updateBell() {
  if (!S) return;
  const today = dayKey(new Date());
  const ev = calEvents();
  const n = attentionCount(ev, today);
  const b = $('#bellBadge');
  if (b) { b.hidden = !n; b.textContent = n > 9 ? '9+' : String(n); }
  const cc = $('#calendarCount'); if (cc) { cc.textContent = n || ''; cc.classList.toggle('warn', n > 0); }
  if (!$('#bellPop').hidden) renderBellPop(ev);
}
function renderBellPop(ev = calEvents()) {
  const today = dayKey(new Date()), soonEnd = addDays(today, Math.max(2, (S.notify && S.notify.daysBefore) || 0));
  const items = ev.filter((e) => (e.kind === 'deadline' && e.active && e.date <= soonEnd) || (e.kind === 'plan' && !e.plan.done && e.date <= soonEnd) || (e.kind === 'finish' && e.late));
  const when = (e) => e.date < today ? `<span class="late-badge">${T('po terminie')}</span>` : e.date === today ? T('Dziś') : e.date === addDays(today, 1) ? T('Jutro') : esc(cap(fmtDay(e.date)));
  const what = (e) => e.kind === 'deadline' ? T('Termin: {0}', { 0: evLabel(e) }) : e.kind === 'finish' ? T('Nie zdąży na termin: {0}', { 0: evLabel(e) }) : T('Druk: {0}', { 0: evLabel(e) }) + (e.time ? ' · ' + e.time : '');
  $('#bellPop').innerHTML = `<div class="bp-head"><b>${T('Powiadomienia')}</b><button class="linkbtn" id="bpSet">${T('Ustawienia')}</button></div>
    ${items.length ? items.map((e) => `<div class="bp-it ${e.kind} ${e.overdue || e.late ? 'bad' : ''}" data-ev="${esc(e.id)}"><i>${e.kind === 'deadline' ? '⚑' : e.kind === 'finish' ? '◷' : '●'}</i><div><div>${esc(what(e))}</div><small>${when(e)}</small></div></div>`).join('') : `<div class="bp-empty">${T('Brak pilnych terminów.')}</div>`}
    ${!S.notify || !S.notify.enabled ? `<div class="bp-off">${T('Powiadomienia systemowe są wyłączone.')}</div>` : ''}
    <div class="bp-foot"><button class="btn small" id="bpCal">${T('Otwórz kalendarz')}</button></div>`;
  const byId = new Map(ev.map((e) => [e.id, e]));
  $('#bellPop').querySelectorAll('[data-ev]').forEach((it) => it.onclick = () => { $('#bellPop').hidden = true; const e = byId.get(it.dataset.ev); if (e) { const d = parseDay(e.date); cal.y = d.getFullYear(); cal.m = d.getMonth(); setView({ special: 'calendar' }); openEvent(e); } });
  $('#bpCal').onclick = () => { $('#bellPop').hidden = true; setView({ special: 'calendar' }); };
  $('#bpSet').onclick = () => { $('#bellPop').hidden = true; openSettings('notify'); };
}
$('#bellBtn').onclick = (e) => { e.stopPropagation(); const p = $('#bellPop'); p.hidden = !p.hidden; if (!p.hidden) renderBellPop(); };
document.addEventListener('mousedown', (e) => { if (!e.target.closest('.bell-wrap')) $('#bellPop').hidden = true; });
setInterval(checkNotifications, 60 * 1000);

function tabNotify(body) {
  const N = S.notify;
  const draw = () => {
    body.innerHTML = `
      <label class="check"><input type="checkbox" id="nOn" ${N.enabled ? 'checked' : ''}> <b>${T('Powiadomienia systemowe o terminach i zaplanowanych wydrukach')}</b></label>
      <div class="fields" ${N.enabled ? '' : 'style="opacity:.5;pointer-events:none"'}>
        <label class="fld"><span>${T('Przypominaj o terminie zamówienia')}</span><span class="inp"><select id="nDays">${[0, 1, 2, 3, 5, 7].map((d) => `<option value="${d}" ${+N.daysBefore === d ? 'selected' : ''}>${d === 0 ? T('tylko w dniu terminu') : d === 1 ? T('dzień wcześniej i w dniu terminu') : T('{0} dni wcześniej i w dniu terminu', { 0: d })}</option>`).join('')}</select></span></label>
        <label class="fld"><span>${T('Godzina porannych przypomnień')}</span><span class="inp"><select id="nHour">${Array.from({ length: 17 }, (_, i) => i + 5).map((h) => `<option value="${h}" ${+N.hour === h ? 'selected' : ''}>${String(h).padStart(2, '0')}:00</option>`).join('')}</select></span></label>
      </div>
      <div ${N.enabled ? '' : 'style="opacity:.5;pointer-events:none"'}>
        <label class="check"><input type="checkbox" id="nLate" ${N.overdueDaily ? 'checked' : ''}> ${T('Przypominaj codziennie o zamówieniach po terminie')}</label>
        <label class="check"><input type="checkbox" id="nQueue" ${N.queueLate ? 'checked' : ''}> ${T('Ostrzegaj, gdy według kolejki druku zamówienie nie zdąży na termin')}</label>
        <label class="check"><input type="checkbox" id="nPlans" ${N.plans ? 'checked' : ''}> ${T('Przypominaj o zaplanowanych wydrukach (o wybranej godzinie albo rano)')}</label>
      </div>
      ${WEB ? webNotifyHtml() : `<div class="label">${T('Praca w tle')}</div>
      <label class="check"><input type="checkbox" id="nBg" ${N.background ? 'checked' : ''}> ${T('Po zamknięciu okna działaj w tle (ikona w zasobniku systemowym)')}</label>
      <label class="check"><input type="checkbox" id="nAuto" ${N.autostart ? 'checked' : ''} ${N.background ? '' : 'disabled'}> ${T('Uruchamiaj ModelVault w tle przy starcie systemu')}</label>
      <p class="hint">${T('Powiadomienia działają, gdy ModelVault jest uruchomiony. Z pracą w tle i autostartem przypomnienia przyjdą nawet przy zamkniętym oknie. Zaległe przypomnienia o terminach pokażę po uruchomieniu.')}</p>`}
      <button class="btn" id="nTest">${T('Wyślij powiadomienie testowe')}</button>`;
    const bind = (id, k, num) => { body.querySelector(id).onchange = (e) => { N[k] = num ? +e.target.value : e.target.checked; if (k === 'background' && !N.background) N.autostart = false; saveSettings(); draw(); updateBell(); }; };
    bind('#nOn', 'enabled'); bind('#nDays', 'daysBefore', true); bind('#nHour', 'hour', true); bind('#nLate', 'overdueDaily'); bind('#nQueue', 'queueLate'); bind('#nPlans', 'plans'); if (!WEB) { bind('#nBg', 'background'); bind('#nAuto', 'autostart'); }
    const perm = body.querySelector('#nPerm'); if (perm) perm.onclick = async () => { try { await Notification.requestPermission(); } catch {} draw(); };
    body.querySelector('#nTest').onclick = () => {
      try { new Notification(T('ModelVault – powiadomienie testowe'), { body: T('Tak będą wyglądać przypomnienia o terminach.'), icon: 'icon.png' }); toast(T('Wysłano powiadomienie testowe')); }
      catch { toast(T('System nie pozwolił wyświetlić powiadomienia'), true); }
    };
  };
  draw();
}

// ---------- ustawienia: okno ----------
function openSettings(tab = 'appearance') {
  return modal(`<div class="settings">
    <div class="s-head"><h3>${T('Ustawienia')}</h3>
      <div class="tabs"><button data-tab="library">${T('Biblioteka')}</button><button data-tab="appearance">${T('Wygląd')}</button><button data-tab="pricing">${T('Wycena')}</button><button data-tab="filaments">${T('Filamenty')}</button><button data-tab="printers">${T('Drukarki')}</button><button data-tab="slicers">${T('Slicery')}</button><button data-tab="notify">${T('Powiadomienia')}</button><button data-tab="inbox">${T('Pobrane')}</button><button data-tab="business">${T('Oferta')}</button><button data-tab="backup">${T('Kopia')}</button>${WEB ? `<button data-tab="accounts">${T('Konta')}</button>` : ''}<button data-tab="about">${T('O programie')}</button></div></div>
    <div class="s-body" id="sBody"></div>
    <div class="btns"><button class="btn" id="sReset">${T('Przywróć domyślne')}</button><span style="flex:1"></span><button class="btn primary" id="sClose">${T('Gotowe')}</button></div>
  </div>`, (box, close) => {
    box.classList.add('wide');
    const body = box.querySelector('#sBody');
    let current = tab;
    const show = (t) => {
      current = t;
      box.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
      ({ library: tabLibrary, appearance: tabAppearance, pricing: tabPricing, filaments: tabFilaments, printers: tabPrinters, slicers: tabSlicers, notify: tabNotify, inbox: tabInbox, business: tabBusiness, backup: tabBackup, accounts: tabAccounts, about: tabAbout })[t](body);
      box.querySelector('#sReset').hidden = !['appearance', 'pricing', 'filaments'].includes(t);
    };
    box.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => show(b.dataset.tab));
    box.querySelector('#sClose').onclick = () => close(true);
    let armed = false;
    box.querySelector('#sReset').onclick = async (e) => {
      const btn = e.currentTarget;
      if (!armed) {
        armed = true; btn.textContent = T('Kliknij ponownie, aby potwierdzić');
        setTimeout(() => { armed = false; btn.textContent = T('Przywróć domyślne'); }, 3500);
        return;
      }
      armed = false; btn.textContent = T('Przywróć domyślne');
      const d = await api.defaultSettings();
      if (current === 'appearance') S.appearance = d.appearance;
      if (current === 'pricing') S.pricing = { ...d.pricing, defaultFilament: P().defaultFilament };
      if (current === 'filaments') { S.filaments = d.filaments; if (!filamentById(P().defaultFilament)) P().defaultFilament = d.pricing.defaultFilament; }
      saveSettings(); applyAppearance(current === 'appearance'); afterPricingChange();
      toast(T('Przywrócono domyślne'));
      show(current);
    };
    show(tab);
  }).then(() => { afterPricingChange(); });
}

function tabAppearance(body) {
  const a = S.appearance;
  const presets = ['#f2a03d', '#e9e9e4', '#9aa3ad', '#3f9c4f', '#4a86e8', '#d9534f', '#8e6cd8', '#2b2d31', '#d4a446', '#3ec7c2'];
  body.innerHTML = `
    <div class="label">Język · Language · Sprache</div>
    <div class="seg" id="aLang">${Object.entries(LANGS).map(([k, v]) => `<button data-l="${k}" class="${LANG === k ? 'on' : ''}">${v}</button>`).join('')}</div>
    <div class="label">${T('Kolor modelu w podglądzie i na miniaturach')}</div>
    <div class="row"><input type="color" id="aColor" value="${esc(a.modelColor)}">
      <div class="presets">${presets.map((p) => `<button class="preset ${p === a.modelColor ? 'on' : ''}" data-c="${p}" style="background:${p}" title="${p}"></button>`).join('')}</div></div>
    <label class="check"><input type="checkbox" id="aFil" ${a.useFilamentColor ? 'checked' : ''}> ${T('W podglądzie 3D używaj koloru filamentu przypisanego do modelu')}</label>
    <p class="hint">${T('Miniatury przerysują się w nowym kolorze. Miniatury z obrazków i osadzone przez slicer pozostają bez zmian.')}</p>
    <div class="label">${T('Domyślny kąt kamery na miniaturach')}</div>
    <div class="seg" id="aPreset">${[['iso', T('Izometryczny')], ['front', T('Przód')], ['side', T('Bok')], ['top', T('Góra')], ['back', T('Tył')]].map(([k, v]) => `<button data-p="${k}" class="${S.thumbs.preset === k ? 'on' : ''}">${v}</button>`).join('')}</div>
    <p class="hint">${T('Dla pojedynczego modelu ustawisz własny kąt w panelu modelu („Miniatura → Z obecnego widoku”) albo przyciskiem ◉ w podglądzie.')}</p>
    <div class="label">${T('Pamięć podręczna')}</div>
    <button class="btn" id="aClear">${T('Wyczyść i wygeneruj miniatury od nowa')}</button>`;
  const setColor = (c) => { a.modelColor = c; saveSettings(); applyAppearance(true); body.querySelectorAll('.preset').forEach((p) => p.classList.toggle('on', p.dataset.c === c)); body.querySelector('#aColor').value = c; };
  body.querySelector('#aColor').onchange = (e) => setColor(e.target.value);
  body.querySelectorAll('.preset').forEach((p) => p.onclick = () => setColor(p.dataset.c));
  body.querySelector('#aFil').onchange = (e) => { a.useFilamentColor = e.target.checked; saveSettings(); applyAppearance(false); };
  body.querySelectorAll('#aLang [data-l]').forEach((b) => b.onclick = () => { if (b.dataset.l !== LANG) changeLanguage(b.dataset.l); });
  body.querySelectorAll('#aPreset [data-p]').forEach((b) => b.onclick = () => { S.thumbs.preset = b.dataset.p; saveSettings(); body.querySelectorAll('#aPreset [data-p]').forEach((x) => x.classList.toggle('on', x === b)); applyAppearance(true); });
  body.querySelector('#aClear').onclick = async () => { await api.clearThumbs(); applyAppearance(true); toast(T('Miniatury zostaną wygenerowane ponownie')); };
}

const PRICING_FIELDS = [
  [T('Prąd'), [
    ['printerW', T('Moc drukarki w trakcie druku'), 'W'],
    ['startKWh', T('Energia na rozgrzanie i start jednego wydruku'), 'kWh'],
    ['kWhPrice', T('Cena prądu (brutto z dystrybucją)'), 'zł/kWh'],
  ]],
  [T('Drukarka'), [
    ['printerPrice', T('Cena drukarki'), 'zł'],
    ['printerLife', T('Żywotność drukarki'), 'h'],
    ['servicePerH', T('Serwis i części (dysze, PEI, pasek…)'), 'zł/h'],
  ]],
  [T('Twój czas'), [
    ['hourRate', T('Stawka za Twój czas'), 'zł/h'],
    ['minPerPrint', T('Czas na jeden wydruk (przygotowanie, zdjęcie, obróbka)'), 'min'],
    ['minPerOrder', T('Czas na całe zamówienie (kontakt, pakowanie)'), 'min'],
  ]],
  [T('Cena'), [
    ['buffer', T('Bufor na nieudane wydruki'), '%', true],
    ['margin', T('Marża (cena dla klienta)'), '%', true],
    ['roundTo', T('Zaokrąglaj cenę dla klienta w górę do'), 'zł'],
  ]],
  [T('Wydruki wielokolorowe (szacunki, gdy brak danych ze slicera)'), [
    ['purgePerChange', T('Filament zużyty na jedną zmianę koloru (purge + wieża)'), 'g'],
    ['changeTimeSec', T('Czas jednej zmiany koloru'), 's'],
    ['layerHeight', T('Wysokość warstwy (do liczenia zmian koloru)'), 'mm'],
    ['paintWall', T('Grubość malowanej warstwy koloru'), 'mm'],
  ]],
  [T('Szacunki dla plików bez danych ze slicera'), [
    ['estFill', T('Jaka część objętości modelu to plastik (ściany + wypełnienie)'), '%', true],
    ['estGramsPerHour', T('Wydajność drukarki'), 'g/h'],
  ]],
];
function tabPricing(body) {
  const p = P();
  body.innerHTML = `${PRICING_FIELDS.map(([g, fields]) => `<div class="label">${g}</div><div class="fields">${fields.map(([k, label, unit, pct]) => `
      <label class="fld"><span>${label}</span><span class="inp"><input type="number" step="any" min="0" data-k="${k}" ${pct ? 'data-pct' : ''} value="${pct ? +(p[k] * 100).toFixed(4) : p[k]}"><em>${unit === 'zł' || unit.startsWith('zł/') ? unit.replace('zł', esc(cur())) : unit}</em></span></label>`).join('')}</div>`).join('')}
    <div class="label">${T('Inne')}</div><div class="fields">
      <label class="fld"><span>${T('Domyślny filament')}</span><span class="inp"><select id="pDef">${filamentOptions(p.defaultFilament, false)}</select></span></label>
      <label class="fld"><span>${T('Waluta')}</span><span class="inp"><input id="pCur" value="${esc(p.currency)}" style="width:80px"></span></label>
    </div>`;
  body.querySelectorAll('input[data-k]').forEach((inp) => inp.oninput = () => {
    const v = parseFloat(inp.value);
    if (!Number.isFinite(v) || v < 0) return;
    p[inp.dataset.k] = inp.hasAttribute('data-pct') ? v / 100 : v;
    saveSettings();
  });
  body.querySelector('#pDef').onchange = (e) => { p.defaultFilament = e.target.value; saveSettings(); };
  body.querySelector('#pCur').oninput = (e) => { p.currency = e.target.value.trim() || 'zł'; saveSettings(); };
}

function tabFilaments(body) {
  const types = ['PLA', 'PLA+', 'PETG', 'ABS', 'ASA', 'TPU', 'PA', 'PC', 'Inny'];
  const draw = () => {
    body.innerHTML = `<p class="hint" style="margin-top:0">${T('Cena za kg służy do wyceny, gęstość do przeliczeń z objętości, a kolor do podglądu 3D i automatycznego dopasowania szpul do kolorów z pliku. Stan szpul ustawisz w widoku „Magazyn filamentów”.')}</p>
    <table class="ftable"><thead><tr><th></th><th>${T('Nazwa')}</th><th>${T('Kolor')}</th><th>${T('Typ')}</th><th class="r">${T('Cena/kg')}</th><th class="r">${T('Gęstość')}</th><th class="r" title="${T('Waga filamentu na pełnej szpuli')}">${T('Szpula (g)')}</th><th title="${T('Domyślny')}">★</th><th></th></tr></thead><tbody>
    ${S.filaments.map((fl) => `<tr data-id="${esc(fl.id)}">
      <td><input type="color" data-k="hex" value="${esc(fl.hex || '#888888')}"></td>
      <td><input data-k="name" value="${esc(fl.name)}" spellcheck="false"></td>
      <td><input data-k="color" value="${esc(fl.color)}" spellcheck="false"></td>
      <td><select data-k="type">${types.map((t) => `<option ${t === fl.type ? 'selected' : ''}>${t}</option>`).join('')}</select></td>
      <td><input data-k="pricePerKg" type="number" step="0.01" min="0" class="num" value="${fl.pricePerKg}"></td>
      <td><input data-k="density" type="number" step="0.01" min="0" class="num" value="${fl.density}"></td>
      <td><input data-k="spoolWeight" type="number" step="50" min="0" class="num" value="${fl.spoolWeight || 1000}"></td>
      <td><input type="radio" name="fdef" ${P().defaultFilament === fl.id ? 'checked' : ''} title="${T('Ustaw jako domyślny')}"></td>
      <td><button class="icon-btn" data-del title="${T('Usuń')}">✕</button></td></tr>`).join('')}
    </tbody></table>
    <button class="btn" id="fAdd" style="margin-top:10px">${T('+ Dodaj filament')}</button>`;
    body.querySelectorAll('tbody tr').forEach((tr) => {
      const fl = S.filaments.find((x) => x.id === tr.dataset.id);
      tr.querySelectorAll('[data-k]').forEach((inp) => {
        const ev = inp.type === 'color' || inp.tagName === 'SELECT' ? 'onchange' : 'oninput';
        inp[ev] = () => {
          const k = inp.dataset.k;
          fl[k] = (k === 'pricePerKg' || k === 'density' || k === 'spoolWeight') ? (parseFloat(inp.value) || 0) : inp.value;
          saveSettings();
          if (k === 'hex') applyAppearance(false);
        };
      });
      tr.querySelector('input[type=radio]').onchange = () => { P().defaultFilament = fl.id; saveSettings(); };
      tr.querySelector('[data-del]').onclick = () => {
        if (S.filaments.length <= 1) return toast(T('Musi zostać co najmniej jeden filament'), true);
        S.filaments = S.filaments.filter((x) => x !== fl);
        if (P().defaultFilament === fl.id) P().defaultFilament = S.filaments[0].id;
        saveSettings(); draw();
      };
    });
    body.querySelector('#fAdd').onclick = () => {
      S.filaments.push({ id: 'f' + Date.now().toString(36), name: T('Nowy filament'), color: T('kolor'), hex: '#888888', type: 'PLA', pricePerKg: 60, density: 1.24, spoolWeight: 1000, remaining: null });
      saveSettings(); draw();
      body.querySelector('tbody tr:last-child input[data-k="name"]')?.select();
    };
  };
  draw();
}

// ---------- ustawienia: drukarki ----------
function printerOptions(selected = '') {
  const brands = [...new Set(PRINTER_LIBRARY.map((p) => p.brand))];
  return brands.map((b) => `<optgroup label="${esc(b)}">${PRINTER_LIBRARY.filter((p) => p.brand === b).map((p) => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(printerLabel(p))} — ${p.bed.join(' × ')}</option>`).join('')}</optgroup>`).join('');
}
function printersChanged() { saveSettings(); renderGrid(); renderDetail(); if (st.special === 'order') renderOrder(); }
const mmuName = (m) => (m ? m.name || T('Inny system') : '');
/** „Bambu Lab P1S + AMS ×2” */
function printerTitle(pr) {
  const m = pr.mmu && mmuById(pr.mmu.id);
  if (!m) return pr.name;
  const units = Math.max(1, Number(pr.mmu.units) || 1);
  return `${pr.name} + ${mmuName(m)}${!m.custom && m.unitWord !== 'tools' && units > 1 ? ' ×' + units : ''}`;
}
function newPrinter(presetId) {
  const pre = printerById(presetId);
  return pre ? printerFromPreset(pre) : { id: 'pr' + Date.now().toString(36), preset: null, name: T('Moja drukarka'), x: 220, y: 220, z: 250 };
}
/** Ustawia w wycenie moc i cenę drukarki oraz typowe wartości zmian koloru dla jej systemu wielomateriałowego. */
function usePrinterInPricing(pr, quiet = false) {
  const pre = printerById(pr.preset);
  const m = pr.mmu && mmuById(pr.mmu.id);
  const p = P();
  if (pre) { p.printerW = pre.w; const pp = presetPrice(pre, cur()); if (pp) p.printerPrice = pp; }
  if (m) { const prof = MMU_PROFILES[m.kind]; p.purgePerChange = prof.purge; p.changeTimeSec = prof.changeSec; }
  saveSettings(); afterPricingChange();
  if (!quiet) toast(T('Ustawiono w wycenie: {0}', { 0: [pre ? `${pre.w} W, ${T('cena drukarki')} ${fmtMoney(presetPrice(pre, cur()) || p.printerPrice, cur())}` : '', m ? `${T('zmiana koloru')} ${fmtNum(p.purgePerChange, 1)} g / ${p.changeTimeSec} s` : ''].filter(Boolean).join(' · ') }));
}

/** Edytor listy drukarek (kreator i ustawienia). onChange(kind) – 'list' gdy zmienia się układ, 'value' przy wpisywaniu. */
function printersEditorHtml(opts = {}) {
  const list = S.printers;
  const cards = list.map((pr, k) => {
    const opt = mmuOptionsFor(pr);
    const m = pr.mmu && mmuById(pr.mmu.id);
    const units = m && !m.custom ? Math.max(1, Math.min(m.maxUnits, Number(pr.mmu.units) || 1)) : 1;
    const unitSel = m && !m.custom && m.maxUnits > 1 ? `<label class="mmu-units">${m.unitWord === 'tools' ? T('Liczba głowic') : T('Liczba jednostek')} <select data-mu="${k}">${Array.from({ length: m.maxUnits }, (_, i) => `<option ${i + 1 === units ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></label>` : '';
    const custom = m && m.custom ? `<label class="mmu-units">${T('Miejsc na filament')} <input type="number" min="2" max="64" step="1" data-ms="${k}" value="${Number(pr.mmu.slots) || 4}" style="width:60px"></label>` : '';
    const slots = printerSlots(pr);
    return `<div class="pcard" data-k="${k}">
      <div class="pc-top"><input class="pc-name" data-f="name" value="${esc(pr.name)}" spellcheck="false"><button class="icon-btn" data-del="${k}" title="${T('Usuń')}">✕</button></div>
      <div class="pc-row"><span>${T('Obszar roboczy (X × Y × Z)')}</span><span class="inp bed">${['x', 'y', 'z'].map((a) => `<input type="number" min="1" step="1" data-f="${a}" value="${pr[a]}">`).join('<i>×</i>')}<em>mm</em></span></div>
      <div class="pc-row mmu"><span>${T('System wielomateriałowy')}</span><div class="onb-chips">
        <button class="chip ${!m ? 'on' : ''}" data-mmu="" data-k="${k}">${T('Brak')}</button>
        ${opt.map((o) => `<button class="chip ${m && m.id === o.id ? 'on' : ''}" data-mmu="${o.id}" data-k="${k}">${esc(mmuName(o))}</button>`).join('')}</div></div>
      ${m ? `<div class="pc-row sub">${unitSel}${custom}<b class="slots">${T('Miejsca na filament: {0}', { 0: slots })}</b>${m.kind === 'tool' ? `<small>${T('zmieniacz głowic – prawie bez purge')}</small>` : ''}</div>` : `<div class="pc-row sub"><small>${T('Bez AMS modele wielokolorowe wymagają ręcznej zmiany filamentu (pauza na warstwie).')}</small></div>`}
      ${opts.useBtn !== false && (printerById(pr.preset) || m) ? `<div class="pc-row sub"><button class="btn small" data-use="${k}">${T('Użyj w wycenie')}</button></div>` : ''}
    </div>`;
  }).join('');
  return `<div class="pcards">${cards || `<div class="onb-path">${T('Nie dodano jeszcze żadnej drukarki — wymiary modeli nie są sprawdzane.')}</div>`}</div>
    <div class="label">${list.length ? T('Dodaj kolejną drukarkę') : T('Dodaj drukarkę')}</div>
    <div class="onb-chips">${PRINTER_LIBRARY.filter((x) => x.popular).map((x) => `<button class="chip" data-add="${x.id}">+ ${esc(printerLabel(x))}</button>`).join('')}</div>
    <div class="row onb-more"><select id="pAddSel"><option value="">${T('Inny model z biblioteki…')}</option>${printerOptions()}<option value="custom">${T('Inna drukarka (wpiszę dane sam)')}</option></select></div>`;
}
function bindPrintersEditor(root, onChange) {
  const changed = (kind) => onChange && onChange(kind);
  root.querySelectorAll('.pcard [data-f]').forEach((inp) => inp.onchange = () => {
    const pr = S.printers[+inp.closest('.pcard').dataset.k], k = inp.dataset.f;
    if (k === 'name') pr.name = inp.value.trim() || pr.name;
    else { const v = parseFloat(inp.value); if (Number.isFinite(v) && v > 0 && v < 5000) pr[k] = v; else { inp.value = pr[k]; toast(T('Nieprawidłowa wartość'), true); return; } }
    changed('value');
  });
  root.querySelectorAll('[data-del]').forEach((b) => b.onclick = () => { S.printers.splice(+b.dataset.del, 1); changed('list'); });
  root.querySelectorAll('[data-mmu]').forEach((b) => b.onclick = () => {
    const pr = S.printers[+b.dataset.k], id = b.dataset.mmu;
    const had = !!pr.mmu;
    pr.mmu = id ? { id, units: 1, ...(mmuById(id).custom ? { slots: 4 } : {}) } : null;
    // pierwszy AMS w konfiguracji: typowe wartości zmian koloru do wyceny
    if (id && !had && S.printers.filter((x) => x.mmu).length === 1) { const prof = MMU_PROFILES[mmuById(id).kind]; P().purgePerChange = prof.purge; P().changeTimeSec = prof.changeSec; }
    changed('list');
  });
  root.querySelectorAll('[data-mu]').forEach((sel) => sel.onchange = () => { S.printers[+sel.dataset.mu].mmu.units = +sel.value; changed('list'); });
  root.querySelectorAll('[data-ms]').forEach((inp) => inp.onchange = () => { const v = Math.round(+inp.value); if (v >= 2 && v <= 64) S.printers[+inp.dataset.ms].mmu.slots = v; changed('list'); });
  root.querySelectorAll('[data-use]').forEach((b) => b.onclick = () => { usePrinterInPricing(S.printers[+b.dataset.use]); changed('pricing'); });
  const add = (id) => {
    const first = !S.printers.length;
    const pr = newPrinter(id);
    S.printers.push(pr);
    if (first) usePrinterInPricing(pr, true);
    changed('list');
  };
  root.querySelectorAll('[data-add]').forEach((b) => b.onclick = () => add(b.dataset.add));
  const sel = root.querySelector('#pAddSel'); if (sel) sel.onchange = () => sel.value && add(sel.value === 'custom' ? null : sel.value);
}

function tabPrinters(body) {
  if (!Array.isArray(S.printers)) S.printers = [];
  const draw = () => {
    body.innerHTML = `<p class="hint" style="margin-top:0">${T('Obszar roboczy służy do sprawdzania, czy model zmieści się na stole. Modele większe od każdej z Twoich drukarek dostają znaczek ⤢, a w podglądzie 3D obrys obszaru roboczego robi się czerwony. Model można obrócić o 90° na stole – to też biorę pod uwagę.')}</p>
      <p class="hint">${T('System wielomateriałowy (AMS, MMU, CFS…) określa, ile kolorów drukarka zmieni sama. Modele z większą liczbą kolorów dostaną ostrzeżenie.')}</p>
      ${printersEditorHtml()}
      <p class="hint">${T('Wymiary z biblioteki pochodzą ze specyfikacji producentów. Jeśli Twoja drukarka ma inny stół (np. po modyfikacji), popraw liczby w tabeli.')}</p>
      <label class="check"><input type="checkbox" id="pVol" ${S.appearance.showBuildVolume ? 'checked' : ''}> ${T('Pokazuj obrys obszaru roboczego w podglądzie 3D')}</label>
      <div class="fields"><label class="fld"><span>${T('Odstęp między sztukami przy liczeniu, ile zmieści się na płycie')}</span><span class="inp"><input type="number" id="pGap" min="0" max="50" step="0.5" value="${P().arrangeGap ?? 5}"><em>mm</em></span></label></div>`;
    body.querySelector('#pGap').onchange = (e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v) && v >= 0 && v <= 50) { P().arrangeGap = v; printersChanged(); } else e.target.value = P().arrangeGap ?? 5; };
    bindPrintersEditor(body, (kind) => { printersChanged(); if (kind !== 'value') draw(); });
    body.querySelector('#pVol').onchange = (e) => { S.appearance.showBuildVolume = e.target.checked; saveSettings(); const f = lib && lib.files.find((x) => x.rel === focused); if (f) applyBuildVolume(f); };
  };
  draw();
}

function tabSlicers(body) {
  if (WEB) return tabSlicersWeb(body);
  const sl = S.slicers;
  const draw = () => {
    const list = sl.list || [];
    body.innerHTML = `<p class="hint" style="margin-top:0">${T('Pokazuję tylko slicery zainstalowane na tym komputerze. Domyślny slicer otwiera się po dwukliku, klawiszem Enter i przyciskiem „Otwórz”. Pozostałe są w menu ▾ i pod prawym przyciskiem.')}</p>
      <table class="ftable"><thead><tr><th title="${T('Domyślny')}">★</th><th>${T('Pokazuj')}</th><th>${T('Slicer')}</th><th>${T('Ścieżka')}</th><th></th></tr></thead><tbody>
      ${list.map((x, i) => `<tr data-i="${i}" class="${x.available ? '' : 'unavail'}"><td><input type="radio" name="sdef" ${sl.default === x.id ? 'checked' : ''} ${x.available && x.enabled ? '' : 'disabled'}></td>
        <td><input type="checkbox" data-en ${x.enabled ? 'checked' : ''}></td><td><b>${esc(x.name)}</b>${x.custom ? ` <small class="muted-note" style="padding:0">${T('(własny)')}</small>` : ''}</td>
        <td class="pathcell" title="${esc(x.path || '')}">${x.available ? esc(x.path) : `<span style="color:var(--red)">${T('nie znaleziono')}</span>`}</td>
        <td class="nowrap"><button class="btn" data-path>${T('Zmień…')}</button>${x.custom ? '<button class="icon-btn" data-del>✕</button>' : ''}</td></tr>`).join('')}
      <tr><td><input type="radio" name="sdef" ${sl.default === 'system' ? 'checked' : ''} data-system></td><td></td><td><b>${T('Program domyślny systemu')}</b></td><td class="pathcell">${T('to, co Windows otwiera dla danego typu pliku')}</td><td></td></tr>
      </tbody></table>
      <div class="btns" style="justify-content:flex-start"><button class="btn" id="sDetect">${T('Wykryj ponownie')}</button><button class="btn" id="sAdd">${T('+ Dodaj inny slicer…')}</button></div>
      ${!list.some((x) => x.available) ? `<p class="hint">${T('Nie znalazłem żadnego slicera w typowych miejscach. Dodaj go ręcznie, wskazując plik .exe.')}</p>` : ''}`;
    body.querySelectorAll('tbody tr[data-i]').forEach((tr) => {
      const x = list[+tr.dataset.i];
      tr.querySelector('input[type=radio]').onchange = () => { sl.default = x.id; saveSettings(); draw(); };
      tr.querySelector('[data-en]').onchange = (e) => { x.enabled = e.target.checked; if (!x.enabled && sl.default === x.id) { const n = list.find((y) => y.enabled && y.available); sl.default = n ? n.id : 'system'; } saveSettings(); draw(); };
      tr.querySelector('[data-path]').onclick = async () => { const p = await api.slicersPick(); if (p) { x.path = p; x.available = true; saveSettings(); draw(); } };
      const d = tr.querySelector('[data-del]'); if (d) d.onclick = () => { sl.list = list.filter((y) => y !== x); if (sl.default === x.id) sl.default = 'system'; saveSettings(); draw(); };
    });
    body.querySelector('[data-system]').onchange = () => { sl.default = 'system'; saveSettings(); draw(); };
    body.querySelector('#sDetect').onclick = async () => { await api.setSettings(S); const r = await safe(() => api.slicersDetect()); if (r) { S.slicers = r; tabSlicers(body); toast(T('Wykryto: {0}', { 0: `${r.list.filter((x) => x.available).map((x) => x.name).join(', ') || T('brak')}` })); } };
    body.querySelector('#sAdd').onclick = async () => {
      const p = await api.slicersPick(); if (!p) return;
      const name = await promptModal(T('Nazwa slicera'), baseName(p.replace(/\\/g, '/')).replace(/\.(exe|app)$/i, ''), T('Dodaj'));
      if (!name) return;
      sl.list = [...list, { id: 'custom-' + Date.now().toString(36), name, path: p, enabled: true, available: true, custom: true }];
      saveSettings(); openSettings('slicers');
    };
  };
  draw();
}
function tabInbox(body) {
  const ib = S.inbox;
  body.innerHTML = `<label class="check"><input type="checkbox" id="iEn" ${ib.enabled ? 'checked' : ''}> ${T('Śledź foldery i zbieraj nowe modele do folderu biblioteki „{0}”', { 0: (esc(ib.target)) })}</label>
    <p class="hint">${T('Nowe pliki STL, 3MF, OBJ, STEP, G-code… pobrane po włączeniu tej opcji trafią do skrzynki. Archiwa ZIP z modelami (np. z Printables) zostaną rozpakowane do osobnego folderu, a sam ZIP zostaje w Pobranych.')}</p>
    <div class="label">${T('Śledzone foldery')}</div>
    <div class="folders-list">${(ib.folders || []).map((f, i) => `<div class="frow"><span class="pathcell">${esc(f)}</span><button class="icon-btn" data-rm="${i}">✕</button></div>`).join('') || `<div class="muted-note">${T('brak')}</div>`}</div>
    <button class="btn" id="iAddF" style="margin-top:6px">${T('+ Dodaj folder…')}</button>
    <div class="label">${T('Ustawienia')}</div>
    <div class="fields">
      <label class="fld"><span>${T('Pliki z folderu')}</span><span class="inp"><select id="iMode"><option value="move" ${ib.mode === 'move' ? 'selected' : ''}>${T('przenoś do biblioteki')}</option><option value="copy" ${ib.mode === 'copy' ? 'selected' : ''}>${T('kopiuj (zostaw w Pobranych)')}</option></select></span></label>
      <label class="fld"><span>${T('Folder skrzynki w bibliotece')}</span><span class="inp"><input id="iTarget" value="${esc(ib.target)}" style="width:200px"></span></label>
      <label class="fld"><span>${T('Rozpakowuj archiwa ZIP z modelami')}</span><span class="inp"><input type="checkbox" id="iZip" ${ib.unzip ? 'checked' : ''}></span></label>
    </div>
    <button class="btn" id="iExisting" style="margin-top:12px" ${ib.enabled ? '' : 'disabled'}>${T('Zaimportuj też modele, które już są w tych folderach')}</button>`;
  const apply = async () => { saveSettings(); await api.setSettings(S); await api.inboxApply(); renderSidebar(); };
  body.querySelector('#iEn').onchange = async (e) => { ib.enabled = e.target.checked; if (ib.enabled) ib.enabledAt = Date.now(); await apply(); tabInbox(body); };
  body.querySelectorAll('[data-rm]').forEach((b) => b.onclick = async () => { ib.folders.splice(+b.dataset.rm, 1); await apply(); tabInbox(body); });
  body.querySelector('#iAddF').onclick = async () => { const p = WEB ? await serverFolderModal(T('Folder do śledzenia'), (ib.folders || [])[0] || '') : await api.inboxPickFolder(); if (p) { ib.folders = [...(ib.folders || []), p]; await apply(); tabInbox(body); } };
  body.querySelector('#iMode').onchange = async (e) => { ib.mode = e.target.value; await apply(); };
  body.querySelector('#iTarget').onchange = async (e) => { const v = e.target.value.trim().replace(/[\\:*?"<>|]/g, '_'); if (v) { ib.target = v; await apply(); } };
  body.querySelector('#iZip').onchange = async (e) => { ib.unzip = e.target.checked; await apply(); };
  body.querySelector('#iExisting').onclick = async () => { const n = await safe(() => api.inboxScanExisting()); if (n != null) toast(n ? T('Importuję {0} plików…', { 0: (n) }) : T('Nie znalazłem modeli w śledzonych folderach')); };
}
function tabBusiness(body) {
  const b = S.business;
  const f = (k, label, w = 320) => `<label class="fld"><span>${label}</span><span class="inp"><input data-k="${k}" value="${esc(b[k] || '')}" style="width:${w}px"></span></label>`;
  body.innerHTML = `<p class="hint" style="margin-top:0">${T('Te dane trafią na ofertę PDF dla klienta (przycisk „Oferta PDF” w wycenie i przy zamówieniach).')}</p>
    <div class="fields">${f('name', T('Nazwa (firma lub imię i nazwisko)'))}${f('address', T('Adres'))}${f('email', 'E-mail')}${f('phone', T('Telefon'), 200)}${f('taxId', T('NIP (opcjonalnie)'), 200)}${f('bank', T('Płatność / numer konta'), 320)}${f('footer', T('Stopka'), 320)}
      <label class="fld"><span>${T('Oferta ważna przez')}</span><span class="inp"><input type="number" data-k="validityDays" min="1" value="${b.validityDays}" style="width:80px"><em>${T('dni')}</em></span></label>
      <label class="fld"><span>${T('Pokazuj ceny poszczególnych pozycji')}</span><span class="inp"><input type="checkbox" id="bItem" ${b.showItemPrices ? 'checked' : ''}></span></label>
    </div>`;
  body.querySelectorAll('input[data-k]').forEach((i) => i.oninput = () => { b[i.dataset.k] = i.type === 'number' ? Math.max(1, parseInt(i.value, 10) || 14) : i.value; saveSettings(); });
  body.querySelector('#bItem').onchange = (e) => { b.showItemPrices = e.target.checked; saveSettings(); };
}
async function tabBackup(body) {
  const list = await api.backupList().catch(() => []);
  body.innerHTML = `<p class="hint" style="margin-top:0">${T('Kopia obejmuje ustawienia, filamenty, magazyn, klientów, historię zamówień oraz tagi i notatki bieżącej biblioteki. Same pliki modeli nie są kopiowane.')}</p>
    <label class="check"><input type="checkbox" id="bkAuto" ${S.backup.auto ? 'checked' : ''}> ${T('Automatyczna kopia raz dziennie (trzymam {0} ostatnich)', { 0: (S.backup.keep) })}</label>
    <div class="btns" style="justify-content:flex-start"><button class="btn primary" id="bkNow">${T('Zrób kopię teraz')}</button><button class="btn" id="bkExp">${T('Eksportuj do pliku…')}</button><button class="btn" id="bkImp">${T('Importuj z pliku…')}</button>${WEB ? '' : `<button class="btn" id="bkDir">${T('Otwórz folder kopii')}</button>`}</div>
    <label class="check"><input type="checkbox" id="bkLib" checked> ${T('Przy przywracaniu nadpisz też tagi i notatki bieżącej biblioteki')}</label>
    <div class="label">${T('Ostatnie kopie')}</div>
    <div class="folder-pick bk-list">${list.map((x) => { const m = x.name.match(/(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})/); return `<div class="frow"><span>${m ? `${m[3]}.${m[2]}.${m[1]} ${m[4]}:${m[5]}` : esc(x.name)}</span><small>${fmtSize(x.size)}</small><button class="btn" data-restore="${esc(x.name)}">${T('Przywróć')}</button></div>`; }).join('') || `<div class="muted-note">${T('Brak kopii')}</div>`}</div>`;
  const after = async (newS) => { if (!newS) return; S = newS; setModelColor(S.appearance.modelColor); thumbs.clear(); await reload(); toast(T('Przywrócono dane z kopii')); tabBackup(body); };
  body.querySelector('#bkAuto').onchange = (e) => { S.backup.auto = e.target.checked; saveSettings(); };
  body.querySelector('#bkNow').onclick = async () => { await api.setSettings(S); const n = await safe(() => api.backupCreate()); if (n) { toast(T('Zrobiono kopię')); tabBackup(body); } };
  body.querySelector('#bkExp').onclick = async () => { await api.setSettings(S); const p = await safe(() => api.backupExport()); if (p) toast(T('Wyeksportowano kopię')); };
  body.querySelector('#bkImp').onclick = async () => after(await safe(() => api.backupImport(body.querySelector('#bkLib').checked)));
  const bkDir = body.querySelector('#bkDir'); if (bkDir) bkDir.onclick = () => api.backupOpenDir();
  body.querySelectorAll('[data-restore]').forEach((b) => b.onclick = async (e) => {
    const btn = e.currentTarget;
    if (btn.dataset.armed !== '1') { btn.dataset.armed = '1'; btn.textContent = T('Na pewno?'); setTimeout(() => { btn.dataset.armed = ''; btn.textContent = T('Przywróć'); }, 3000); return; }
    after(await safe(() => api.backupRestore(b.dataset.restore, body.querySelector('#bkLib').checked)));
  });
}
async function tabAbout(body) {
  const v = await api.appVersion().catch(() => ({ version: '?' }));
  body.innerHTML = `<div class="about"><div class="logo big"></div><div><div class="vtitle">ModelVault ${esc(v.version)}</div><div class="vsub">${T('Menedżer biblioteki modeli 3D z wyceną wydruków')}</div></div></div>
    <div class="label">${T('Konfiguracja')}</div>
    <button class="btn" id="abOnb">${T('Uruchom kreator konfiguracji ponownie')}</button>
    <div class="label">${T('Aktualizacje')}</div>
    ${v.web ? `<p class="hint">${T('To wersja serwerowa. Aktualizujesz ją po stronie serwera, np. pobierając nowy obraz Dockera (docker compose pull && docker compose up -d).')}</p>` : v.updater ? `<label class="check"><input type="checkbox" id="upAuto" ${S.updates.auto ? 'checked' : ''}> ${T('Sprawdzaj aktualizacje przy starcie')}</label>
      <button class="btn" id="upNow">${T('Sprawdź teraz')}</button> <span class="vsub" id="upMsg"></span>${v.mode === 'manual' ? `<p class="hint">${T('W tej wersji aplikacji aktualizację pobierasz ręcznie ze strony GitHub – ModelVault powie Ci, gdy pojawi się nowa wersja.')}</p>` : ''}`
      : `<p class="hint">${T('{0} Nowe wersje znajdziesz na GitHubie w zakładce Releases.', { 0: (v.portable ? T('To wersja przenośna (ZIP) – aktualizacje automatyczne działają w wersji instalowanej.') : T('Aktualizacje automatyczne działają w zainstalowanej wersji (Windows, Linux AppImage).')) })}</p>`}`;
  body.querySelector('#abOnb').onclick = () => { $('#modalBack').hidden = true; $('#modal').innerHTML = ''; openOnboarding(); };
  const a = body.querySelector('#upAuto'); if (a) a.onchange = (e) => { S.updates.auto = e.target.checked; saveSettings(); };
  const n = body.querySelector('#upNow'); if (n) n.onclick = async () => { body.querySelector('#upMsg').textContent = T('Sprawdzam…'); await safe(() => api.updateCheck()); setTimeout(() => { const m = body.querySelector('#upMsg'); if (m) m.textContent = updateState && updateState.state === 'available' ? T('Dostępna {0}', { 0: (updateState.version) }) : updateState && updateState.state === 'none' ? T('Masz najnowszą wersję') : ''; }, 2500); };
}

// ---------- kreator pierwszego uruchomienia ----------
// Drukarki do wyboru w kreatorze: popularne jako przyciski, reszta biblioteki w liście (renderer/printers.js).
function openOnboarding() {
  if (document.getElementById('onb')) return;
  const el = document.createElement('div');
  el.id = 'onb';
  el.className = 'onb';
  document.body.appendChild(el);
  const p = P();
  const steps = ['welcome', 'library', 'slicer', 'printer', 'filaments', 'pricing', 'look', 'extras', 'done'];
  const titles = { welcome: T('Witaj'), library: T('Biblioteka'), slicer: T('Slicer'), printer: T('Drukarka i prąd'), filaments: T('Filamenty'), pricing: T('Twój czas i cena'), look: T('Wygląd'), extras: T('Automatyzacje'), done: T('Gotowe') };
  let i = 0;
  const c = () => esc(cur());
  const num = (id, val, step = 'any', w = 110) => `<input type="number" step="${step}" min="0" id="${id}" value="${val}" style="width:${w}px">`;

  function example() {
    const fl = defaultFilament();
    const r = priceItems([{ grams: 50, minutes: 180, filament: fl, qty: 1 }], P());
    return `<div class="onb-example"><div class="ex-h">${T('Przykład: model 50 g, 3 h druku{0}', { 0: (fl ? `, ${esc(filLabel(fl))}` : '') })}</div>
      <div class="ex-row"><span>${T('filament')}</span><b>${fmtMoney(r.filament, cur())}</b></div>
      <div class="ex-row"><span>${T('prąd + drukarka')}</span><b>${fmtMoney(r.energy + r.wear, cur())}</b></div>
      <div class="ex-row"><span>${T('Twój czas')}</span><b>${fmtMoney(r.labor, cur())}</b></div>
      <div class="ex-row"><span>${T('bufor')}</span><b>${fmtMoney(r.buffer, cur())}</b></div>
      <div class="ex-row tot"><span>${T('koszt własny')}</span><b>${fmtMoney(r.cost, cur())}</b></div>
      ${P().margin > 0 || P().roundTo > 0 ? `<div class="ex-row price"><span>${T('cena dla klienta')}</span><b>${fmtMoney(r.price, cur())}</b></div>` : ''}</div>`;
  }

  const body = {
    welcome: () => `<div class="onb-hero"><div class="logo big"></div><h1>${T('Witaj w ModelVault')}</h1>
      <p>${T('Skonfigurujmy kilka rzeczy, żeby wyceny od razu miały sens. To zajmie około 2 minut.')}<br>${T('Każdy krok możesz pominąć, a wszystko zmienisz później w Ustawieniach (Ctrl+,).')}</p>
      <div class="onb-langs">${Object.entries(LANGS).map(([k, v]) => `<button class="chip ${LANG === k ? 'on' : ''}" data-lang="${k}">${v}</button>`).join('')}</div></div>`,
    library: () => `<h2>${T('Gdzie trzymasz modele?')}</h2>
      <p class="lead">${T('Wskaż folder z plikami STL / 3MF / G-code. Podfoldery staną się kategoriami, a pliki zostają tam, gdzie są: możesz je dalej przenosić w Eksploratorze.')}</p>
      <div class="onb-path ${lib ? 'ok' : ''}">${lib ? `✓ ${esc(lib.root)}<small>${T('{0} modeli · {1} folderów', { 0: (lib.files.length), 1: (lib.folders.length) })}</small>` : T('Nie wybrano folderu')}</div>
      <button class="btn primary" id="oLib">${lib ? T('Zmień folder…') : T('Wybierz folder…')}</button>`,
    slicer: () => {
      const list = (S.slicers.list || []).filter((x) => x.available);
      return `<h2>${T('Którego slicera używasz?')}</h2>
      <p class="lead">${T('Domyślny slicer otwiera modele po dwukliku i klawiszem Enter. Pozostałe zaznaczone będą dostępne w menu „Otwórz w…”.')}</p>
      ${list.length ? `<div class="onb-cards">${list.map((x) => `<label class="onb-card ${S.slicers.default === x.id ? 'on' : ''}" data-def="${esc(x.id)}">
          <input type="radio" name="osl" ${S.slicers.default === x.id ? 'checked' : ''}><b>${esc(x.name)}</b><small title="${esc(x.path)}">${WEB ? T('otwiera plik z serwera przez link w przeglądarce') : esc(x.path)}</small>
          <span class="onb-show"><input type="checkbox" data-en="${esc(x.id)}" ${x.enabled ? 'checked' : ''}> ${T('pokazuj w menu')}</span></label>`).join('')}
          <label class="onb-card ${S.slicers.default === 'system' ? 'on' : ''}" data-def="system"><input type="radio" name="osl" ${S.slicers.default === 'system' ? 'checked' : ''}><b>${WEB ? T('Pobierz plik') : T('Program domyślny systemu')}</b><small>${WEB ? T('plik trafi do folderu pobranych w przeglądarce') : T('to, co Windows otwiera dla danego pliku')}</small></label></div>`
        : `<div class="onb-path">${T('Nie znalazłem slicera w typowych miejscach.')}</div>`}
      <div class="btns" style="justify-content:flex-start"><button class="btn desktop-only" id="oSlAdd">${T('+ Wskaż inny slicer (.exe)…')}</button><button class="btn desktop-only" id="oSlDet">${T('Wykryj ponownie')}</button></div>`;
    },
    printer: () => `<h2>${T('Jakie masz drukarki?')}</h2>
      <p class="lead">${T('Wybierz swoją drukarkę (możesz dodać kilka) i zaznacz, czy masz AMS lub inny system wielomateriałowy. Na tej podstawie sprawdzam, czy model zmieści się na stole i czy kolory zmienią się automatycznie, oraz liczę prąd i zużycie drukarki.')}</p>
      ${printersEditorHtml({ useBtn: false })}
      <div class="label">${T('Koszty pracy drukarki (do wyceny)')}</div>
      <div class="fields onb-fields">
        <label class="fld"><span>${T('Średni pobór mocy w trakcie druku')}</span><span class="inp">${num('oW', p.printerW, '1')}<em>W</em></span></label>
        <label class="fld"><span>${T('Cena drukarki')}</span><span class="inp">${num('oPP', p.printerPrice, '1')}<em>${c()}</em></span></label>
        <label class="fld"><span>${T('Ile godzin wytrzyma, zanim się „zwróci” (żywotność)')}</span><span class="inp">${num('oPL', p.printerLife, '100')}<em>h</em></span></label>
        <label class="fld"><span>${T('Serwis i części: dysze, płyta PEI, paski')}</span><span class="inp">${num('oSv', p.servicePerH, '0.05')}<em>${c()}/h</em></span></label>
        <label class="fld"><span>${T('Cena prądu z rachunku (brutto, z dystrybucją)')}</span><span class="inp">${num('oKwh', p.kWhPrice, '0.01')}<em>${c()}/kWh</em></span></label>
        ${S.printers.some((x) => x.mmu) ? `<label class="fld"><span>${T('Filament zużyty na jedną zmianę koloru (purge + wieża)')}</span><span class="inp">${num('oPg', p.purgePerChange, '0.1')}<em>g</em></span></label>
        <label class="fld"><span>${T('Czas jednej zmiany koloru')}</span><span class="inp">${num('oCs', p.changeTimeSec, '1')}<em>s</em></span></label>` : ''}
      </div>
      <p class="hint">${T('Pobór mocy sprawdzisz gniazdkiem z pomiarem energii. Drukarka z obudową i grzaną komorą pobiera więcej.')}${S.printers.length > 1 ? ' ' + T('Koszty liczę według pierwszej drukarki na liście.') : ''}</p>`,
    filaments: () => `<h2>${T('Twoje filamenty')}</h2>
      <p class="lead">${T('Cena za kilogram decyduje o koszcie materiału, a kolor pomaga dopasować szpule do modeli wielokolorowych. Gwiazdka oznacza filament domyślny.')}</p>
      <table class="ftable onb-ft"><thead><tr><th></th><th>${T('Nazwa')}</th><th>${T('Kolor')}</th><th>${T('Typ')}</th><th class="r">${T('Cena/kg')}</th><th title="${T('Domyślny')}">★</th><th></th></tr></thead><tbody>
      ${S.filaments.map((fl, k) => `<tr data-k="${k}"><td><input type="color" data-f="hex" value="${esc(fl.hex || '#888888')}"></td><td><input data-f="name" value="${esc(fl.name)}"></td><td><input data-f="color" value="${esc(fl.color)}"></td>
        <td><select data-f="type">${['PLA', 'PLA+', 'PETG', 'ABS', 'ASA', 'TPU', 'PA', 'PC', 'Inny'].map((t) => `<option ${t === fl.type ? 'selected' : ''}>${t}</option>`).join('')}</select></td>
        <td><input data-f="pricePerKg" type="number" step="0.01" class="num" value="${fl.pricePerKg}"></td><td><input type="radio" name="ofdef" ${p.defaultFilament === fl.id ? 'checked' : ''}></td><td><button class="icon-btn" data-del>✕</button></td></tr>`).join('')}
      </tbody></table>
      <div class="btns" style="justify-content:flex-start"><button class="btn" id="oFAdd">${T('+ Dodaj filament')}</button><button class="btn" id="oFClear">${T('Wyczyść listę i zacznij od zera')}</button></div>`,
    pricing: () => `<h2>${T('Twój czas i cena dla klienta')}</h2>
      <p class="lead">${T('Ile liczysz za swoją pracę i jaki margines bezpieczeństwa chcesz mieć. Przykład po prawej przelicza się na żywo.')}</p>
      <div class="onb-split"><div class="fields onb-fields">
        <label class="fld"><span>${T('Stawka za Twój czas')}</span><span class="inp">${num('oRate', p.hourRate, '1', 90)}<em>${c()}/h</em></span></label>
        <label class="fld"><span>${T('Czas na jeden wydruk (przygotowanie, zdjęcie z płyty, obróbka)')}</span><span class="inp">${num('oMp', p.minPerPrint, '1', 90)}<em>min</em></span></label>
        <label class="fld"><span>${T('Czas na całe zamówienie (kontakt, pakowanie)')}</span><span class="inp">${num('oMo', p.minPerOrder, '1', 90)}<em>min</em></span></label>
        <label class="fld"><span>${T('Bufor na nieudane wydruki')}</span><span class="inp">${num('oBuf', +(p.buffer * 100).toFixed(2), '1', 90)}<em>%</em></span></label>
        <label class="fld"><span>${T('Marża (zarobek ponad koszt)')}</span><span class="inp">${num('oMar', +(p.margin * 100).toFixed(2), '1', 90)}<em>%</em></span></label>
        <label class="fld"><span>${T('Zaokrąglaj cenę dla klienta w górę do')}</span><span class="inp"><select id="oRnd">${[0, 1, 5, 10].map((v) => `<option value="${v}" ${+p.roundTo === v ? 'selected' : ''}>${v ? v + ' ' + c() : T('nie zaokrąglaj')}</option>`).join('')}</select></span></label>
        <label class="fld"><span>${T('Waluta')}</span><span class="inp"><input id="oCur" value="${c()}" style="width:70px"></span></label>
      </div><div id="oEx">${example()}</div></div>
      <p class="hint">${T('Drukujesz tylko dla siebie? Ustaw stawkę i marżę na 0, a zobaczysz czysty koszt materiału, prądu i drukarki.')}</p>`,
    look: () => {
      const presets = ['#f2a03d', '#e9e9e4', '#9aa3ad', '#3f9c4f', '#4a86e8', '#d9534f', '#8e6cd8', '#2b2d31'];
      return `<h2>${T('Wygląd')}</h2>
      <p class="lead">${T('Kolor, w jakim pokazuję modele bez przypisanego filamentu, i kąt kamery na miniaturach.')}</p>
      <div class="label">${T('Kolor modelu')}</div>
      <div class="row"><input type="color" id="oCol" value="${esc(S.appearance.modelColor)}"><div class="presets">${presets.map((x) => `<button class="preset ${x === S.appearance.modelColor ? 'on' : ''}" data-c="${x}" style="background:${x}"></button>`).join('')}</div></div>
      <label class="check"><input type="checkbox" id="oFilCol" ${S.appearance.useFilamentColor ? 'checked' : ''}> ${T('Pokazuj model w kolorze przypisanego filamentu')}</label>
      <div class="label">${T('Kąt kamery na miniaturach')}</div>
      <div class="seg" id="oPre">${[['iso', T('Izometryczny')], ['front', T('Przód')], ['side', T('Bok')], ['top', T('Góra')]].map(([k, v]) => `<button data-p="${k}" class="${S.thumbs.preset === k ? 'on' : ''}">${v}</button>`).join('')}</div>
      <div class="label">${T('Podgląd')}</div>
      <div class="look-prev">${[['iso', T('Izometryczny')], ['front', T('Przód')], ['side', T('Bok')], ['top', T('Góra')]].map(([k, v]) => {
        let url = '';
        try { url = renderThumbnail(sampleModel(S.appearance.modelColor), 220, null, { dir: VIEW_PRESETS[k] }); } catch (e) { console.warn('preview', e); }
        return `<button class="lp-card ${S.thumbs.preset === k ? 'on' : ''}" data-p="${k}" title="${esc(v)}">${url ? `<img src="${url}" alt="">` : ''}<span>${esc(v)}</span></button>`;
      }).join('')}</div>
      <p class="hint">${T('Tak będą wyglądać miniatury modeli w bibliotece. Kliknij podgląd, aby wybrać kąt kamery.')}</p>`;
    },
    extras: () => `<h2>${T('Automatyzacje (opcjonalnie)')}</h2>
      <div class="onb-opt"><label class="check"><input type="checkbox" id="oInbox" ${S.inbox.enabled ? 'checked' : ''}> <b>${T('Zbieraj nowe modele z folderu Pobrane')}</b></label>
        <p class="hint">${T('Nowe pliki STL, 3MF i inne modele (także z archiwów ZIP z Printables) trafią do folderu „{0}” w bibliotece. Stamtąd przeciągasz je do kategorii.', { 0: (esc(S.inbox.target)) })}</p>
        <label class="check sub">${T('Pliki z Pobranych:')} <select id="oInMode"><option value="move" ${S.inbox.mode === 'move' ? 'selected' : ''}>${T('przenoś')}</option><option value="copy" ${S.inbox.mode === 'copy' ? 'selected' : ''}>${T('kopiuj')}</option></select></label></div>
      <div class="onb-opt"><label class="check"><input type="checkbox" id="oStock" ${S.stock.onModelPrinted ? 'checked' : ''}> <b>${T('Odejmuj filament z magazynu po oznaczeniu modelu jako „Wydrukowane”')}</b></label>
        <p class="hint">${T('Stan szpul ustawisz w widoku „Magazyn filamentów”. Każde odjęcie można cofnąć.')}</p></div>
      <div class="onb-opt"><label class="check"><input type="checkbox" id="oBk" ${S.backup.auto ? 'checked' : ''}> <b>${T('Automatyczna kopia zapasowa raz dziennie')}</b></label>
        <p class="hint">${T('Ustawienia, filamenty, klienci, zamówienia oraz tagi i notatki. Same pliki modeli nie są kopiowane.')}</p></div>`,
    done: () => {
      const d = defaultSlicer();
      return `<div class="onb-hero"><div class="onb-check">✓</div><h1>${T('Gotowe!')}</h1>
      <div class="onb-summary">
        <div><span>${T('Biblioteka')}</span><b>${lib ? esc(lib.root) : T('— (wybierzesz później)')}</b></div>
        <div><span>${T('Domyślny slicer')}</span><b>${d ? esc(d.name) : T('program domyślny systemu')}</b></div>
        <div><span>${S.printers.length > 1 ? T('Drukarki') : T('Drukarka')}</span><b>${S.printers.length ? S.printers.map((x) => esc(printerTitle(x))).join(', ') : T('własne ustawienia')} · ${P().printerW} W</b></div>
        <div><span>${T('Filamenty')}</span><b>${T('{0} w bibliotece, domyślny: {1}', { 0: (S.filaments.length), 1: (esc(filLabel(defaultFilament()))) })}</b></div>
        <div><span>${T('Twój czas')}</span><b>${T('{0} {1}/h · marża {2}%', { 0: (P().hourRate), 1: (c()), 2: (Math.round(P().margin * 100)) })}</b></div>
      </div>
      <p class="lead" style="margin-top:18px">${T('Wskazówka: dwuklik otwiera model w slicerze, a prawy przycisk pokazuje wszystkie opcje.')}<br>${T('Kreator uruchomisz ponownie w Ustawienia → O programie.')}</p></div>`;
    },
  };

  const bind = {
    welcome: () => { el.querySelectorAll('[data-lang]').forEach((b) => b.onclick = () => { if (b.dataset.lang !== LANG) changeLanguage(b.dataset.lang); }); },
    library: () => { $('#oLib').onclick = async () => { await chooseLibrary(); draw(); }; },
    slicer: () => {
      el.querySelectorAll('[data-def]').forEach((card) => card.querySelector('input[type=radio]').onchange = () => { S.slicers.default = card.dataset.def; const x = S.slicers.list.find((y) => y.id === card.dataset.def); if (x) x.enabled = true; draw(); });
      el.querySelectorAll('[data-en]').forEach((cb) => { cb.onclick = (e) => e.stopPropagation(); cb.onchange = () => { const x = S.slicers.list.find((y) => y.id === cb.dataset.en); x.enabled = cb.checked; if (!x.enabled && S.slicers.default === x.id) S.slicers.default = 'system'; draw(); }; });
      $('#oSlAdd').onclick = async () => {
        const path = await api.slicersPick(); if (!path) return;
        const name = await promptModal(T('Nazwa slicera'), baseName(path.replace(/\\/g, '/')).replace(/\.(exe|app)$/i, ''), T('Dodaj'));
        if (!name) return;
        const id = 'custom-' + Date.now().toString(36);
        S.slicers.list = [...(S.slicers.list || []), { id, name, path, enabled: true, available: true, custom: true }];
        S.slicers.default = id; draw();
      };
      $('#oSlDet').onclick = async () => { await api.setSettings(S); const r = await safe(() => api.slicersDetect()); if (r) { S.slicers = r; draw(); } };
    },
    printer: () => {
      bindPrintersEditor(el, (kind) => { if (kind !== 'value') draw(); });
      const f = (id, k) => { const e0 = $(id); if (e0) e0.oninput = (e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v) && v >= 0) p[k] = v; }; };
      f('#oW', 'printerW'); f('#oPP', 'printerPrice'); f('#oPL', 'printerLife'); f('#oSv', 'servicePerH'); f('#oKwh', 'kWhPrice'); f('#oPg', 'purgePerChange'); f('#oCs', 'changeTimeSec');
    },
    filaments: () => {
      el.querySelectorAll('tbody tr').forEach((tr) => {
        const fl = S.filaments[+tr.dataset.k];
        tr.querySelectorAll('[data-f]').forEach((inp) => {
          inp[inp.type === 'color' || inp.tagName === 'SELECT' ? 'onchange' : 'oninput'] = () => { const k = inp.dataset.f; fl[k] = k === 'pricePerKg' ? parseFloat(inp.value) || 0 : inp.value; };
        });
        tr.querySelector('input[type=radio]').onchange = () => { p.defaultFilament = fl.id; };
        tr.querySelector('[data-del]').onclick = () => { if (S.filaments.length <= 1) return toast(T('Zostaw co najmniej jeden filament'), true); S.filaments = S.filaments.filter((x) => x !== fl); if (p.defaultFilament === fl.id) p.defaultFilament = S.filaments[0].id; draw(); };
      });
      $('#oFAdd').onclick = () => { S.filaments.push({ id: 'f' + Date.now().toString(36), name: T('Nowy filament'), color: T('kolor'), hex: '#888888', type: 'PLA', pricePerKg: 70, density: 1.24, spoolWeight: 1000, remaining: null }); draw(); el.querySelector('tbody tr:last-child input[data-f="name"]')?.select(); };
      $('#oFClear').onclick = () => { const id = 'f' + Date.now().toString(36); S.filaments = [{ id, name: T('Mój filament'), color: T('biały'), hex: '#f1f1ee', type: 'PLA', pricePerKg: 70, density: 1.24, spoolWeight: 1000, remaining: null }]; p.defaultFilament = id; draw(); el.querySelector('tbody input[data-f="name"]')?.select(); };
    },
    pricing: () => {
      const upd = () => { $('#oEx').innerHTML = example(); };
      const f = (id, k, pct = false) => { $(id).oninput = (e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v) && v >= 0) { p[k] = pct ? v / 100 : v; upd(); } }; };
      f('#oRate', 'hourRate'); f('#oMp', 'minPerPrint'); f('#oMo', 'minPerOrder'); f('#oBuf', 'buffer', true); f('#oMar', 'margin', true);
      $('#oRnd').onchange = (e) => { p.roundTo = +e.target.value; upd(); };
      $('#oCur').oninput = (e) => { p.currency = e.target.value.trim() || 'zł'; upd(); };
    },
    look: () => {
      const setC = (v) => { S.appearance.modelColor = v; draw(); };
      $('#oCol').onchange = (e) => setC(e.target.value);
      el.querySelectorAll('.preset').forEach((b) => b.onclick = () => setC(b.dataset.c));
      $('#oFilCol').onchange = (e) => { S.appearance.useFilamentColor = e.target.checked; };
      el.querySelectorAll('#oPre [data-p], .look-prev [data-p]').forEach((b) => b.onclick = () => { S.thumbs.preset = b.dataset.p; draw(); });
      $('#oCol').oninput = (e) => { // podgląd koloru na żywo podczas wybierania w próbniku
        S.appearance.modelColor = e.target.value;
        el.querySelectorAll('.look-prev img').forEach((img, i) => { try { img.src = renderThumbnail(sampleModel(e.target.value), 220, null, { dir: VIEW_PRESETS[['iso', 'front', 'side', 'top'][i]] }); } catch {} });
      };
    },
    extras: () => {
      $('#oInbox').onchange = (e) => { S.inbox.enabled = e.target.checked; if (e.target.checked) S.inbox.enabledAt = Date.now(); };
      $('#oInMode').onchange = (e) => { S.inbox.mode = e.target.value; };
      $('#oStock').onchange = (e) => { S.stock.onModelPrinted = e.target.checked; };
      $('#oBk').onchange = (e) => { S.backup.auto = e.target.checked; };
    },
  };

  async function finish() {
    S.onboardingDone = true;
    S.queue.printers = Math.max(1, S.printers.length);
    await api.setSettings(S);
    await api.inboxApply().catch(() => {});
    el.remove();
    setModelColor(S.appearance.modelColor);
    thumbs.clear();
    renderAll();
    toast(T('Konfiguracja zapisana'));
  }
  function draw() {
    const s = steps[i];
    const pct = Math.round(i / (steps.length - 1) * 100);
    el.innerHTML = `<div class="onb-box">
      <div class="onb-side">${steps.map((k, j) => `<div class="onb-step ${j === i ? 'cur' : j < i ? 'done' : ''}" data-j="${j}"><span>${j < i ? '✓' : j + 1}</span>${titles[k]}</div>`).join('')}</div>
      <div class="onb-main"><div class="onb-progress"><i style="width:${pct}%"></i></div>
        <div class="onb-body">${body[s]()}</div>
        <div class="onb-nav">${i > 0 && s !== 'done' ? `<button class="btn" id="oBack">${T('← Wstecz')}</button>` : '<span></span>'}<span style="flex:1"></span>
          ${s === 'welcome' ? `<button class="btn" id="oSkipAll">${T('Pomiń konfigurację')}</button>` : ''}
          ${s !== 'done' && s !== 'welcome' ? `<button class="btn" id="oSkip">${T('Pomiń krok')}</button>` : ''}
          <button class="btn primary" id="oNext">${s === 'welcome' ? T('Zaczynamy →') : s === 'done' ? T('Przejdź do biblioteki') : T('Dalej →')}</button></div></div></div>`;
    (bind[s] || (() => {}))();
    const go = (d) => { i = Math.max(0, Math.min(steps.length - 1, i + d)); draw(); };
    const b = $('#oBack'); if (b) b.onclick = () => go(-1);
    const sk = $('#oSkip'); if (sk) sk.onclick = () => go(1);
    const sa = $('#oSkipAll'); if (sa) sa.onclick = () => finish();
    $('#oNext').onclick = () => (s === 'done' ? finish() : go(1));
    el.querySelectorAll('.onb-step').forEach((x) => x.onclick = () => { const j = +x.dataset.j; if (j <= i) { i = j; draw(); } });
  }
  (async () => {
    if (!S.slicers.list || !S.slicers.list.length) { try { await api.setSettings(S); S.slicers = await api.slicersDetect(); } catch {} }
    draw();
  })();
}

function applyAppearance(colorChanged) {
  setModelColor(S.appearance.modelColor);
  if (colorChanged) {
    // przerysuj wyrenderowane miniatury (nie te z obrazków)
    for (const [rel] of thumbs) { const f = lib && lib.files.find((x) => x.rel === rel); if (!f || !f.image) thumbs.delete(rel); }
    renderGrid();
  }
  if (viewer && viewer.holder && focused) {
    const f = lib && lib.files.find((x) => x.rel === focused);
    if (f) viewer.setSlotColors(slotColors(f));
  }
}
function afterPricingChange() {
  if (st.special === 'order') renderOrder();
  if (st.special === 'stock') renderStock();
  if (st.special === 'orders') renderOrders();
  if (sel.size === 1) renderDetail();
  renderSidebar();
}

// ---------- detail ----------

function renderDetail() {
  const body = $('#detailBody');
  if (!viewer) {
    try { viewer = new Viewer($('#viewer')); }
    catch (e) { console.warn(e); viewer = { clear() {}, show() { throw new Error(T('WebGL niedostępny na tym komputerze')); }, resetView() {}, setWireframe() {}, toggleTravel() {}, holder: null, wire: false }; }
  }
  const msg = $('#viewerMsg');
  const tools = $('#viewerTools');

  if (!lib || !sel.size) {
    viewToken++; viewer.clear(); tools.hidden = true;
    msg.innerHTML = '';
    body.innerHTML = lib ? `<div class="d-empty">${T('Wybierz model, aby zobaczyć podgląd 3D.')}<br><br>
      <span class="kbd">Ctrl</span>/<span class="kbd">Shift</span> ${T('+ klik — wiele plików')}<br>
      ${T('Przeciągnij na folder po lewej — przenieś')}<br>
      <span class="kbd">F2</span> ${T('nazwa')} · <span class="kbd">Del</span> ${T('kosz')} · <span class="kbd">F</span> ${T('ulubione')}<br>
      ${T('Dwuklik — otwórz w slicerze')}</div>` : '';
    return;
  }

  if (sel.size > 1) {
    viewToken++; viewer.clear(); tools.hidden = true;
    msg.innerHTML = `<div style="font-size:28px;color:var(--text)">${sel.size}<div style="font-size:12px;color:var(--dim)">${T('zaznaczonych plików')}</div></div>`;
    const rels = [...sel];
    const total = rels.reduce((s, r) => s + (lib.files.find((f) => f.rel === r)?.size || 0), 0);
    body.innerHTML = `<div class="d-name">${T('Zaznaczono {0} pliki', { 0: (rels.length) })}</div><div class="d-path">${T('{0} łącznie', { 0: (fmtSize(total)) })}</div>
      <div class="label">${T('Status')}</div>
      <div class="seg"><button data-st="">${T('Brak')}</button><button data-st="todo" class="b">${T('Do wydruku')}</button><button data-st="printed" class="g">${T('Wydrukowane')}</button></div>
      <div class="btns">
        <button class="btn primary" id="bOrder">${T('+ Do wyceny')}</button>
        <button class="btn" id="bTag">${T('Dodaj tag…')}</button>
        <button class="btn" id="bFav">★ ${T('Ulubione')}</button>
        <button class="btn" id="bMove">${T('Przenieś do…')}</button>
        <button class="btn danger" id="bDel">${T('Usuń')}</button>
      </div>`;
    body.querySelectorAll('[data-st]').forEach((b) => b.onclick = () => setStatus(rels, b.dataset.st));
    $('#bTag').onclick = () => bulkTag(rels);
    $('#bOrder').onclick = () => addToOrder(rels);
    $('#bFav').onclick = () => { const all = rels.every((r) => metaOf(r).favorite); setMetaMany(rels, () => ({ favorite: !all })); };
    $('#bMove').onclick = async () => { const d = await pickFolderModal(T('Przenieś {0} pliki', { 0: (rels.length) })); if (d !== null) await moveItems(rels, d); };
    $('#bDel').onclick = () => trashItems(rels, false);
    return;
  }

  const rel = focused && sel.has(focused) ? focused : [...sel][0];
  const f = lib.files.find((x) => x.rel === rel);
  if (!f) return;
  const m = lib.meta[rel] || {};
  let stats = ls.get(statsKey(f), null);
  if (stats && stats.failed) stats = null;
  const fmt = (n, d = 1) => n.toLocaleString(LOCALE, { maximumFractionDigits: d, minimumFractionDigits: d });
  const statHtml = (s) => s ? `
      ${s.plates ? (() => { const big = s.plates.reduce((m, p) => (p.x * p.y > m.x * m.y ? p : m), s.plates[0]); return `<div class="stat wide dims"><div class="k">${T('{0} płyty · największa (X × Y × Z)', { 0: (s.plates.length) })}</div><div class="v">${fmt(big.x)} × ${fmt(big.y)} × ${fmt(big.z)} mm</div></div>`; })()
        : `<div class="stat wide dims"><div class="k">${T('Wymiary (X × Y × Z)')}</div><div class="v">${fmt(s.x)} × ${fmt(s.y)} × ${fmt(s.z)} mm</div></div>`}
      ${s.volume ? `<div class="stat"><div class="k">${T('Objętość')}</div><div class="v">${fmt(s.volume, 2)} cm³</div></div>` : ''}
      ${s.tris ? `<div class="stat"><div class="k">${T('Trójkąty')}</div><div class="v">${s.tris.toLocaleString(LOCALE)}</div></div>` : ''}`
    : f.viewable ? `<div class="stat wide dims"><div class="k">${T('Wymiary')}</div><div class="v" style="color:var(--dim)">${T('liczenie…')}</div></div>` : '';
  body.innerHTML = `
    <div class="row" style="margin:0;align-items:flex-start">
      <div style="flex:1;min-width:0"><div class="d-name" id="dName" title="${T('Kliknij, aby zmienić nazwę')}">${esc(f.name)}</div>
      <div class="d-path" id="dPath" title="${T('Pokaż w Eksploratorze')}">${esc(f.dir ? f.dir + '/' : '/')}</div></div>
      <button class="star ${m.favorite ? 'on' : ''}" id="dFav" title="${T('Ulubione (F)')}">★</button>
    </div>
    <div class="stats" id="dStats">
      ${statHtml(stats)}
      <div class="stat"><div class="k">${T('Rozmiar pliku')}</div><div class="v">${fmtSize(f.size)}</div></div>
      <div class="stat wide"><div class="k">${T('Zmodyfikowano')}</div><div class="v" style="font-size:11.5px">${fmtDate(f.mtime)}</div></div>
    </div>
    ${fitHtml(f)}
    ${pricingSectionHtml(f)}
    <div class="label">${T('Status')}</div>
    <div class="seg" id="dStatus">
      <button data-st="" class="${!m.status ? 'on' : ''}">${T('Brak')}</button>
      <button data-st="todo" class="b ${m.status === 'todo' ? 'on' : ''}">${T('Do wydruku')}</button>
      <button data-st="printed" class="g ${m.status === 'printed' ? 'on' : ''}">${T('Wydrukowane')}</button>
    </div>
    <div class="label">${T('Tagi')}</div>
    <div class="tag-editor" id="dTags">
      ${(m.tags || []).map((t) => `<span class="tag"><span class="dot" style="background:${tagColor(t)}"></span>${esc(t)}<span class="x" data-rm="${esc(t)}">✕</span></span>`).join('')}
      <input id="dTagIn" placeholder="${T('dodaj tag + Enter')}" list="allTags" spellcheck="false">
    </div>
    <datalist id="allTags">${[...new Set(Object.values(lib.meta).flatMap((x) => x.tags || []))].map((t) => `<option value="${esc(t)}">`).join('')}</datalist>
    <div class="label">${T('Źródło (link do Printables, MakerWorld, Thingiverse…)')}</div>
    <div class="srcrow"><input class="field sm" id="dSrc" value="${esc(m.source || '')}" placeholder="${esc(urlFromText(m.notes) || 'https://…')}" spellcheck="false"><button class="btn" id="dSrcOpen" ${m.source || urlFromText(m.notes) ? '' : 'disabled'}>${T('Otwórz ↗')}</button></div>
    <div class="label">${T('Kolekcje')}</div>
    <div class="tag-editor colls-edit">${(m.collections || []).map((id) => collections().find((c) => c.id === id)).filter(Boolean).map((c) => `<span class="tag"><span class="dot" style="background:${esc(c.color)}"></span>${esc(c.name)}<span class="x" data-rmcoll="${esc(c.id)}">✕</span></span>`).join('')}<button class="linkbtn" id="dAddColl">${T('+ dodaj do kolekcji')}</button></div>
    <div class="label">${T('Miniatura')}</div>
    <div class="thumb-btns"><button class="btn" id="thView" title="${T('Ustaw miniaturę z bieżącego kąta kamery w podglądzie')}">${T('Z obecnego widoku')}</button><button class="btn" id="thImg" title="${T('Np. zdjęcie gotowego wydruku')}">${T('Wybierz zdjęcie…')}</button>${m.thumbView || f.image ? `<button class="btn" id="thReset">${T('Przywróć domyślną')}</button>` : ''}</div>
    <div class="label">${T('Notatki')}</div>
    <textarea class="notes" id="dNotes" placeholder="${T('np. ustawienia druku, filament, podpory, link do źródła…')}">${esc(m.notes || '')}</textarea>
    <div class="btns">
      <span class="split"><button class="btn primary" id="dOpen">${esc(openLabel())}</button>${openMenuItems([rel], false).length ? `<button class="btn primary caret" id="dOpenMore" title="${T('Inne programy')}">▾</button>` : ''}</span>
      <button class="btn" id="dReveal">${WEB ? T('Pobierz') : T('Pokaż w Eksploratorze')}</button>
      <button class="btn" id="dMove">${T('Przenieś…')}</button>
      <button class="btn danger" id="dDel">${T('Usuń')}</button>
    </div>`;

  $('#dName').onclick = () => renameItem(rel, false);
  $('#dPath').onclick = () => { if (!WEB) api.reveal(rel); };
  { const b = $('#dFitSet'); if (b) b.onclick = () => openSettings('printers'); }
  $('#dFav').onclick = () => setMetaMany([rel], (x) => ({ favorite: !x.favorite }));
  body.querySelectorAll('#dStatus [data-st]').forEach((b) => b.onclick = () => setStatus([rel], b.dataset.st));
  body.querySelectorAll('[data-rm]').forEach((x) => x.onclick = () => setMetaMany([rel], (mm) => ({ tags: (mm.tags || []).filter((t) => t !== x.dataset.rm) })));
  const tin = $('#dTagIn');
  tin.onkeydown = async (e) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      const v = tin.value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (!v.length) return;
      await setMetaMany([rel], (mm) => ({ tags: [...new Set([...(mm.tags || []), ...v])] }));
      $('#dTagIn')?.focus();
    } else if (e.key === 'Backspace' && !tin.value && (m.tags || []).length) {
      await setMetaMany([rel], (mm) => ({ tags: (mm.tags || []).slice(0, -1) }));
      $('#dTagIn')?.focus();
    }
  };
  const notes = $('#dNotes');
  let nt = null;
  const saveNotes = async () => { clearTimeout(nt); if ((metaOf(rel).notes || '') !== notes.value) { await setMeta(rel, { notes: notes.value }); renderGridSoft(); } };
  notes.oninput = () => { clearTimeout(nt); nt = setTimeout(saveNotes, 700); };
  notes.onblur = saveNotes;
  $('#dOpen').onclick = () => openDefault([rel]);
  const dom = $('#dOpenMore');
  if (dom) dom.onclick = (e) => { const r = e.currentTarget.getBoundingClientRect(); ctxMenu(r.left, r.bottom + 4, openMenuItems([rel], false)); };
  $('#thView').onclick = () => snapThumbFromView(rel);
  $('#thImg').onclick = async () => { const r = await safe(() => api.pickImageFor(rel)); if (r) { thumbs.delete(rel); toast(T('Ustawiono zdjęcie jako miniaturę')); await reload(); } };
  const thR = $('#thReset');
  if (thR) thR.onclick = async () => {
    if (f.image && !(await confirmModal(T('Usunąć obrazek miniatury?'), T('Plik {0} trafi do Kosza.', { 0: (esc(baseName(f.image))) }), T('Usuń')))) return;
    if (f.image) await safe(() => api.removeImage(f.image));
    await setMeta(rel, { thumbView: null });
    thumbs.delete(rel); await reload(); requestThumb(rel, true, true);
  };
  body.querySelectorAll('[data-rmcoll]').forEach((x) => x.onclick = () => removeFromCollection(x.dataset.rmcoll, [rel]));
  const ac = $('#dAddColl'); if (ac) ac.onclick = () => pickCollectionModal([rel]);
  const srcIn = $('#dSrc');
  srcIn.onchange = async () => {
    let v = srcIn.value.trim();
    if (v && !/^https?:\/\//i.test(v)) v = 'https://' + v;
    await setMeta(rel, { source: v });
    renderDetail(); renderGrid();
  };
  srcIn.onkeydown = (e) => { if (e.key === 'Enter') srcIn.blur(); };
  $('#dSrcOpen').onclick = () => { const u = metaOf(rel).source || urlFromText(metaOf(rel).notes); if (u) api.openExternal(u).catch((er) => toast(er.message, true)); };
  $('#dReveal').onclick = () => (WEB ? api.download([rel]) : api.reveal(rel));
  $('#dMove').onclick = async () => { const d = await pickFolderModal(T('Przenieś „{0}”', { 0: (f.name) })); if (d !== null) await moveItems([rel], d); };
  $('#dDel').onclick = () => trashItems([rel], false);
  bindPricingSection(f);
  ensureAnalysis(f).then((ch) => { if (ch && focused === rel && sel.size === 1 && !document.activeElement?.closest('#detailBody')) renderDetail(); });

  loadPreview(f);
}

function urlFromText(t) { const m = String(t || '').match(/https?:\/\/[^\s<>"']+/i); return m ? m[0] : ''; }
function perSlotFromSlicer(d) { return d.parts.every((p) => p.gramsSrc && p.gramsSrc !== 'szacunek' && p.gramsSrc !== 'ręcznie' && !String(p.gramsSrc).includes('|split')); }
function srcTxt(x) { if (!x) return ''; if (x === 'ręcznie') return T('wpisane ręcznie'); if (x === 'szacunek') return T('szacunek z objętości'); if (x === 'mieszane') return T('mieszane źródła'); if (x.endsWith('|split')) return T('z pliku {0}, podział z geometrii', { 0: x.slice(0, -6) }); return T('z pliku {0}', { 0: x }); }
/** „Każdy obiekt w innym kolorze” – dla plików 3MF z kilkoma obiektami/częściami. */
function splitToggleHtml(f) {
  if (f.ext !== '3mf') return '';
  const on = !!metaOf(f.rel).splitObjects;
  const col = ls.get(colorsKey(f), null);
  const n = col && col.objects;
  if (!on && !(n > 1)) return '';
  return `<label class="check split-obj" title="${T('Plik nie ma przypisanych różnych filamentów do obiektów – zaznacz, jeśli każdy obiekt drukujesz w innym kolorze.')}"><input type="checkbox" id="pSplit" ${on ? 'checked' : ''}> ${T('Każdy obiekt w innym kolorze')}${n > 1 ? ` <small>${T('obiekty w pliku: {0}', { 0: n })}</small>` : ''}</label>`;
}
function pricingSectionHtml(f) {
  const d = printData(f);
  const has = d.grams != null;
  const manual = metaOf(f.rel).print || {};
  const copies = copiesOf(manual.copies);
  const r = has ? priceItems([{ parts: d.parts.map((p) => ({ grams: (p.grams || 0) * copies, filament: p.filament })), minutes: (d.minutes || 0) * copies, qty: 1, plates: d.plates }], P()) : null;
  const b = batchOf(f, copies);
  const batchHtml = `<div class="prow batch"><span>${T('Sztuk na jednej płycie')}</span><input id="pCopies" class="field sm" type="number" min="1" step="1" value="${copies}">
      ${b ? `<small class="${b.fits ? 'ok' : 'bad'}">${b.tooTall || !b.capacity ? T('nie mieści się na płycie') : T('max {0} szt. ({1} × {2}) na {3}', { 0: b.capacity, 1: b.cols, 2: b.rows, 3: printerTitle(b.printer) })}</small>` : ''}</div>
    ${b && !b.fits && b.capacity > 0 ? `<div class="stockwarn">▦ ${esc(T('Ustawiono {0} szt., a na płycie zmieści się {1} – potrzebne płyty: {2}.', { 0: copies, 1: b.capacity, 2: b.platesNeeded }))}</div>` : ''}
    ${copies > 1 && has ? `<div class="phint">${esc(T('Partia {0} szt.: {1} · {2} · {3} za sztukę', { 0: copies, 1: fmtNum(r.grams, 0) + ' g', 2: fmtDuration(r.minutes), 3: fmtMoney((P().margin > 0 || P().roundTo > 0 ? r.price : r.cost) / copies, cur()) }))}</div>` : ''}`;
  const c = cur();
  let slotsHtml;
  if (!d.multi) {
    slotsHtml = `<div class="prow"><span>${T('Filament')}</span><span class="pfil">${swatch(d.filament)}<select data-slot="0">${filamentOptions(d.filamentSet ? d.filament.id : '', true)}</select></span></div>
      <div class="prow two">
        <label><span>${T('Gramy')}</span><input id="pG" class="field sm" value="${manual.grams != null ? fmtNum(manual.grams, manual.grams % 1 ? 1 : 0) : ''}" placeholder="${d.grams != null ? fmtNum(d.grams, 0) + ' g' : T('np. {0}', { 0: 74 })}"></label>
        <label><span>${T('Czas druku')}</span><input id="pT" class="field sm" value="${manual.minutes != null ? fmtDurShort(manual.minutes) : ''}" placeholder="${d.minutes != null ? fmtDurShort(d.minutes) : 'h:mm'}"></label>
      </div>`;
  } else {
    slotsHtml = `<div class="mc-head"><span>${T('{0} kolory w pliku', { 0: (d.parts.length) })}</span><small>${T('kolor z pliku → szpula')}</small></div>
      ${d.parts.map((pt) => `<div class="mc-row">
        <span class="fhex" style="background:${esc(pt.fileHex || PALETTE[pt.slot % PALETTE.length])}" title="${T('Kolor zapisany w pliku: {0}', { 0: (esc(pt.fileHex || T('brak'))) })}"></span>
        <span class="mc-name" title="${esc(pt.name)}">${esc(pt.name)}</span>
        <span class="pfil">${swatch(pt.filament)}<select data-slot="${pt.slot}">${slotFilamentOptions(pt)}</select></span>
        <input class="field sm mc-g" data-slotg="${pt.slot}" value="${pt.manual != null ? fmtNum(pt.manual, pt.manual % 1 ? 1 : 0) : ''}" placeholder="${pt.grams != null ? fmtNum(pt.grams, 1) : '—'}" title="${T('Gramy (puste = automatycznie, {0})', { 0: (esc(srcTxt(pt.gramsSrc))) })}"><em>g</em>
      </div>`).join('')}
      <div class="prow two" style="margin-top:8px">
        <label><span>${T('Razem')}</span><input class="field sm" disabled value="${d.grams != null ? fmtNum(d.grams, 1) + ' g' : '—'}"></label>
        <label><span>${T('Czas druku')}</span><input id="pT" class="field sm" value="${manual.minutes != null ? fmtDurShort(manual.minutes) : ''}" placeholder="${d.minutes != null ? fmtDurShort(d.minutes) : 'h:mm'}"></label>
      </div>
      <div class="phint">${perSlotFromSlicer(d) ? T('Gramy per kolor ze slicera (z purge i wieżą){0}', { 0: (d.changeSrc === 'G-code' ? ` ${T('· zmiany koloru:')} <b>${d.changes}</b>` : '') }) : `${T('Zmiany koloru:')} <b>${d.changes}</b> ${d.changeSrc === 'G-code' ? T('(policzone z G-code)') : d.changes ? T('(szacunek z wysokości kolorów)') : ''}${d.purgeG ? ` · purge ≈ ${fmtNum(d.purgeG, 1)} g` : ''}${d.changeMin ? T(' · +{0} na zmiany', { 0: (fmtDuration(d.changeMin)) }) : ''}`}</div>`;
  }
  const hint = [d.gramsSrc && T('gramy: {0}', { 0: srcTxt(d.gramsSrc) }), d.minutesSrc && T('czas: {0}', { 0: srcTxt(d.minutesSrc) })].filter(Boolean).join(' · ');
  const est = d.gramsSrc === 'szacunek' || d.gramsSrc === 'mieszane';
  const needParts = has ? d.parts.map((p) => ({ filament: p.filament, grams: (p.grams || 0) * copiesOf((metaOf(f.rel).print || {}).copies) })) : [];
  const stockWarn = has ? stockWarnings(needParts) + whereList(needParts) : '';
  const platesHtml = d.plates > 1 ? `<div class="plates-box"><div class="mc-head"><span>${T('{0} płyty w pliku', { 0: (d.plates) })}</span><small>${T('każda płyta = osobny wydruk')}</small></div>
      ${d.plateList.map((pl) => `<div class="plate-row ${plateTooBig(f, pl) ? 'big' : ''}" data-plate="${pl.index}" ${plateTooBig(f, pl) ? `title="${T('Ta płyta nie mieści się na żadnej z Twoich drukarek')}"` : ''}><b>${T('Płyta {0}', { 0: (pl.id) })}</b><span>${fmtNum(pl.x, 0)} × ${fmtNum(pl.y, 0)} × ${fmtNum(pl.z, 0)} mm</span><span>${pl.grams != null ? fmtNum(pl.grams, 1) + ' g' : fmtNum(pl.volume, 1) + ' cm³'}</span><span>${pl.minutes != null ? fmtDuration(pl.minutes) : ''}</span></div>`).join('')}</div>` : '';
  return `<div class="label">${T('Wycena')} <button class="linkbtn" id="pSet">${T('ustawienia')}</button></div>
    <div class="pricebox">
      ${platesHtml}
      ${splitToggleHtml(f)}
      ${slotsHtml}
      ${hint ? `<div class="phint ${est ? 'est' : ''}">${esc(hint)}${d.gramsSrc === 'szacunek' ? T(' — dla dokładnej wyceny potnij model w slicerze') : ''}</div>` : ''}
      ${batchHtml}
      ${stockWarn}
      ${has ? breakdownHtml(r) + `<div class="phint">${T('jako osobne zamówienie (z czasem na kontakt i pakowanie)')}</div>`
        : `<div class="phint">${(ls.get(statsKey(f), null) || {}).failed ? T('Nie udało się odczytać modelu, więc nie policzę objętości. Wpisz gramy i czas ze slicera.') : f.viewable && f.ext !== 'gcode' ? T('Liczenie objętości…') : T('Brak danych — wpisz gramy i czas ze slicera.')}</div>`}
      <button class="btn" id="pAdd" style="margin-top:10px;width:100%">${T('+ Dodaj do wyceny zamówienia')}</button>
    </div>`;
}
function slotFilamentOptions(pt) {
  const def = defaultFilament();
  const autoLbl = pt.auto ? `Auto: ${filLabel(pt.filament)}` : T('Domyślny ({0})', { 0: (def ? filLabel(def) : '—') });
  return `<option value="">${esc(autoLbl)}</option>` + S.filaments.map((fl) => `<option value="${esc(fl.id)}" ${pt.filamentSet && fl.id === pt.filament.id ? 'selected' : ''}>${esc(filLabel(fl))}</option>`).join('');
}
function bindPricingSection(f) {
  const rel = f.rel;
  const after = () => { renderDetail(); if (st.special === 'order') renderOrder(); };
  $('#pSet').onclick = () => openSettings('pricing');
  document.querySelectorAll('#detailBody .plate-row').forEach((row) => row.onclick = () => { const k = +row.dataset.plate; setPlateView(viewPlate === k ? null : k); });
  $('#pAdd').onclick = () => addToOrder([rel]);
  const sp = $('#pSplit');
  if (sp) sp.onchange = async () => {
    const print = { ...(metaOf(rel).print || {}) }; delete print.slots; delete print.filamentId; // przypisania szpul zależą od podziału
    await setMeta(rel, { splitObjects: sp.checked || null, print });
    thumbs.delete(rel);
    viewer.currentRel = null;
    renderDetail();
    await ensureAnalysis(f); renderDetail(); refreshCardFlags(rel);
    if (st.special === 'order') renderOrder();
    requestThumb(rel, true, true);
  };
  const pc = $('#pCopies');
  if (pc) { pc.onchange = async () => { await setPrintMeta(rel, { copies: copiesOf(pc.value) > 1 ? copiesOf(pc.value) : null }); after(); if (viewer.currentRel === f.rel + f.mtime) applyBatchView(f); }; pc.onkeydown = (e) => { if (e.key === 'Enter') pc.dispatchEvent(new Event('change')); }; }
  document.querySelectorAll('#detailBody select[data-slot]').forEach((sel) => sel.onchange = async () => {
    const i = +sel.dataset.slot, v = sel.value || null;
    const d = printData(f);
    if (!d.multi) await setPrintMeta(rel, { filamentId: v });
    else {
      const slots = [...((metaOf(rel).print || {}).slots || [])];
      slots[i] = { ...(slots[i] || {}), filamentId: v };
      await setPrintMeta(rel, { slots });
    }
    after();
  });
  document.querySelectorAll('#detailBody input[data-slotg]').forEach((inp) => {
    inp.onchange = async () => {
      const i = +inp.dataset.slotg, v = inp.value.trim();
      const val = v === '' ? null : parseFloat(v.replace(',', '.'));
      if (v !== '' && !Number.isFinite(val)) return toast(T('Nieprawidłowa wartość'), true);
      const slots = [...((metaOf(rel).print || {}).slots || [])];
      slots[i] = { ...(slots[i] || {}), grams: val };
      await setPrintMeta(rel, { slots });
      after();
    };
    inp.onkeydown = (e) => { if (e.key === 'Enter') inp.dispatchEvent(new Event('change')); };
  });
  const bindNum = (id, key, parse) => {
    const inp = $(id);
    if (!inp) return;
    inp.onchange = async () => {
      const v = inp.value.trim();
      const val = v === '' ? null : parse(v);
      if (v !== '' && !Number.isFinite(val)) { toast(T('Nieprawidłowa wartość'), true); return; }
      await setPrintMeta(rel, { [key]: val });
      inp.blur();
      after();
    };
    inp.onkeydown = (e) => { if (e.key === 'Enter') inp.dispatchEvent(new Event('change')); };
  };
  bindNum('#pG', 'grams', (v) => parseFloat(v.replace(',', '.')));
  bindNum('#pT', 'minutes', parseDuration);
}
function renderGridSoft() { /* notatki nie zmieniają kart */ }

async function loadPreview(f) {
  const token = ++viewToken;
  const msg = $('#viewerMsg');
  const tools = $('#viewerTools');
  if (viewer.currentRel === f.rel + f.mtime && viewer.holder) { viewer.setSlotColors(slotColors(f)); return; }
  viewer.clear();
  viewer.currentRel = null;
  tools.hidden = true;
  $('#vPlate').hidden = true;
  if (!f.viewable) {
    const t = thumbs.get(f.rel);
    msg.innerHTML = t && t !== 'none' ? `<img src="${t}">` : `${T('Brak podglądu 3D dla .{0}', { 0: (esc(f.ext)) })}<br>${T('Kliknij „Otwórz”, aby otworzyć w programie.')}`;
    return;
  }
  if (f.size > 250 * 1048576) { msg.innerHTML = T('Plik jest bardzo duży — podgląd pominięty.'); return; }
  msg.innerHTML = '<span class="spin" style="width:22px;height:22px;border:2px solid var(--line-2);border-top-color:var(--accent);border-radius:50%;display:inline-block;animation:spin .8s linear infinite"></span>';
  try {
    const buf = await api.readFile(f.rel);
    if (token !== viewToken) return;
    await new Promise((r) => setTimeout(r, 16));
    const parsed = parseModel(f.ext, buf, parseOpts(f));
    if (token !== viewToken) return;
    const hadColors = ls.get(colorsKey(f), undefined) !== undefined && !!(ls.get(statsKey(f), null) || parsed.isGcode);
    try { storeParsedAnalysis(f, parsed); } catch (e) { console.warn(e); }
    viewer.show(parsed);
    viewer.setSlotColors(slotColors(f));
    applyBatchView(f);
    if (parsed.warnings && parsed.warnings.length) toast(parsed.warnings.join(' '), true);
    viewPlate = null;
    const vp = $('#vPlate');
    if (parsed.plates && parsed.plates.length > 1) { vp.innerHTML = `<option value="">${T('Wszystkie płyty ({0})', { 0: (parsed.plates.length) })}</option>` + parsed.plates.map((p) => `<option value="${p.index}">${T('Płyta {0}', { 0: (p.id) })}</option>`).join(''); vp.hidden = false; }
    else vp.hidden = true;
    if (!hadColors && token === viewToken && focused === f.rel && !document.activeElement?.closest('#detailBody')) setTimeout(() => renderDetail(), 0);
    viewer.currentRel = f.rel + f.mtime;
    msg.innerHTML = '';
    tools.hidden = false;
    $('#vTravel').hidden = !parsed.isGcode;
  } catch (e) {
    if (token !== viewToken) return;
    console.warn(e);
    const t = thumbs.get(f.rel);
    msg.innerHTML = (t && t !== 'none' ? `<img src="${t}"><br>` : '') + `<span>${T('Nie udało się wczytać modelu: {0}', { 0: (esc(e.message)) })}</span>`;
    const box = $('#dStats'); box?.querySelector(".dims")?.remove();
  }
}

let viewPlate = null;
/** Partia w podglądzie 3D: przy kilku sztukach na płycie pokazuje ich rozmieszczenie na stole drukarki. */
function applyBatchView(f) {
  if (!viewer || !viewer.holder) return;
  const copies = copiesOf((metaOf(f.rel).print || {}).copies);
  const stt = fileStats(f);
  const b = copies > 1 && stt && !(stt.plates && stt.plates.length > 1) ? batchOf(f, copies) : null;
  if (!b || !b.capacity) { viewer.clearBatch(); applyBuildVolume(f); return; }
  viewer.setBuildVolume(null);
  viewer.showBatch(plateLayout({ x: stt.x, y: stt.y, z: stt.z }, b.printer, P().arrangeGap ?? 5), b.printer, copies);
}
/** Pokazuje w podglądzie obrys obszaru roboczego drukarki (czerwony, gdy model się nie mieści). */
function applyBuildVolume(f) {
  const fit = fitOf(f);
  if (!fit || !S.appearance.showBuildVolume) { viewer.setBuildVolume(null); return; }
  const r = fit.best;
  if (r.plates.length > 1 && viewPlate == null) { viewer.setBuildVolume(null); return; } // obrys ma sens dla pojedynczej płyty
  let plateOk = r.fits;
  if (viewPlate != null) { const pl = (fileStats(f).plates || []).find((p) => p.index === viewPlate); const pr = pl && r.plates.find((p) => p.id === pl.id); if (pr) plateOk = pr.fits; }
  const rot = r.plates.length === 1 ? r.plates[0].rotated : !!(r.plates.find((p) => p.id === ((fileStats(f).plates || []).find((q) => q.index === viewPlate) || {}).id) || {}).rotated;
  viewer.setBuildVolume(r.printer, plateOk, rot);
}
function setPlateView(k) {
  viewPlate = k;
  viewer.showPlate && viewer.showPlate(k);
  { const f = lib && lib.files.find((x) => x.rel === focused); if (f) applyBuildVolume(f); }
  document.querySelectorAll('#detailBody .plate-row').forEach((r) => r.classList.toggle('on', +r.dataset.plate === k));
  const ps = $('#vPlate'); if (ps) ps.value = k == null ? '' : String(k);
}
$('#vPlate').onchange = (e) => setPlateView(e.target.value === '' ? null : +e.target.value);
$('#vReset').onclick = () => viewer.resetView();
$('#vSnap').onclick = () => { if (focused) snapThumbFromView(focused); };
$('#vWire').onclick = (e) => { viewer.setWireframe(!viewer.wire); e.currentTarget.classList.toggle('on', viewer.wire); };
$('#vTravel').onclick = (e) => { viewer.toggleTravel(); e.currentTarget.classList.toggle('on'); };

// ---------- top bar ----------
function libraryLoaded(r) {
  lib = r; thumbs.clear(); sel.clear(); focused = null; st.folder = ''; st.special = 'all'; st.tag = null;
  if (viewer) { viewer.clear(); viewer.currentRel = null; }
  renderAll();
  toast(T('Otwarto bibliotekę: {0}', { 0: lib.root }));
}
async function chooseLibrary() {
  if (WEB) {
    const p = await serverFolderModal(T('Wybierz folder z modelami 3D'), lib ? lib.root : '', true);
    if (!p) return false;
    const r = await safe(() => api.setLibraryRoot(p));
    if (r) libraryLoaded(r);
    return !!r;
  }
  const r = await safe(() => api.chooseLibrary());
  if (r) libraryLoaded(r);
  return !!r;
}
async function openRecentLibrary(p) {
  const r = await safe(() => api.openLibrary(p));
  if (r) libraryLoaded(r);
  return !!r;
}
/** Menu pod przyciskiem ze ścieżką: ostatnie biblioteki, zmiana folderu, pokazanie w Eksploratorze. */
async function libraryMenu(x, y) {
  const recent = (await safe(() => api.recentLibraries())) || [];
  const others = recent.filter((r) => !r.current && r.exists);
  const items = [{ label: T('Zmień folder biblioteki…'), action: chooseLibrary }];
  if (lib && !WEB) items.push({ label: T('Pokaż w Eksploratorze'), action: () => api.openRoot() });
  if (others.length) {
    items.push('-');
    for (const r of others.slice(0, 6)) items.push({ label: r.name, hint: r.path, action: () => openRecentLibrary(r.path) });
  }
  items.push('-', { label: T('Ustawienia biblioteki…'), action: () => openSettings('library') });
  ctxMenu(x, y, items);
}
$('#libPath').onclick = (e) => { const r = e.currentTarget.getBoundingClientRect(); libraryMenu(r.left, r.bottom + 4); };

function tabLibrary(body) {
  const draw = async () => {
    const recent = (await safe(() => api.recentLibraries())) || [];
    const others = recent.filter((r) => !r.current);
    body.innerHTML = `
      <div class="label" style="margin-top:0">${T('Bieżąca biblioteka')}</div>
      <div class="lib-cur">
        <div class="lib-path">${lib ? esc(lib.root) : `<span class="muted">${T('Nie wybrano folderu')}</span>`}</div>
        ${lib ? `<div class="lib-stats">${T('{0} modeli · {1} folderów', { 0: lib.files.length, 1: (lib.folders || []).length })}</div>` : ''}
        <div class="row"><button class="btn primary" id="lbChange">${T('Zmień folder…')}</button>${lib ? `${WEB ? '' : `<button class="btn" id="lbReveal">${T('Pokaż w Eksploratorze')}</button>`}<button class="btn" id="lbReload">${T('Odśwież')}</button>` : ''}</div>
      </div>
      ${others.length ? `<div class="label">${T('Ostatnio używane')}</div>
      <div class="lib-recent">${others.map((r) => `<div class="lr-row ${r.exists ? '' : 'missing'}"><div><b>${esc(r.name)}</b><small>${esc(r.path)}${r.exists ? '' : ' · ' + T('folder nie istnieje')}</small></div>
        ${r.exists ? `<button class="btn small" data-open="${esc(r.path)}">${T('Otwórz')}</button>` : ''}<button class="icon-btn" data-forget="${esc(r.path)}" title="${T('Usuń z listy')}">✕</button></div>`).join('')}</div>` : ''}
      <p class="hint">${T('Biblioteka to zwykły folder na dysku – podfoldery są kategoriami. Tagi, notatki, kolekcje i ustawienia wydruku są zapisane w pliku .modelvault.json w tym folderze, więc po powrocie do biblioteki wszystko na Ciebie czeka. Filamenty, zamówienia i klienci są wspólne dla wszystkich bibliotek.')}</p>`;
    body.querySelector('#lbChange').onclick = async () => { if (await chooseLibrary()) draw(); };
    const rv = body.querySelector('#lbReveal'); if (rv) rv.onclick = () => api.openRoot();
    const rl = body.querySelector('#lbReload'); if (rl) rl.onclick = async () => { await reload(); draw(); toast(T('Odświeżono bibliotekę')); };
    body.querySelectorAll('[data-open]').forEach((b) => b.onclick = async () => { if (await openRecentLibrary(b.dataset.open)) draw(); });
    body.querySelectorAll('[data-forget]').forEach((b) => b.onclick = async () => { await safe(() => api.forgetLibrary(b.dataset.forget)); draw(); });
  };
  draw();
}

// ---------- wersja serwerowa (przeglądarka) ----------
let ME = null; // zalogowane konto
/** Okno nad innymi oknami (np. nad ustawieniami) – własna warstwa, nie zamyka bieżącego modala. */
function layerModal(html, onReady, wide = false) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back layer';
    back.innerHTML = `<div class="modal ${wide ? 'mid' : ''}">${html}</div>`;
    document.body.appendChild(back);
    const box = back.firstElementChild;
    const close = (v) => { back.remove(); document.removeEventListener('keydown', key, true); resolve(v); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } };
    document.addEventListener('keydown', key, true);
    back.onmousedown = (e) => { if (e.target === back) close(null); };
    onReady(box, close);
  });
}
/** Wybór folderu na serwerze – tylko w folderach udostępnionych przez administratora (MV_LIBRARY_ROOTS). */
function serverFolderModal(title, start = '', allowCreate = false) {
  return layerModal(`<h3>${esc(title)}</h3>
    <div class="sf-path" id="sfPath"></div>
    <div class="folder-pick sf-list" id="sfList"></div>
    <p class="hint" style="margin:8px 0 0">${T('Widzisz tylko foldery, które administrator udostępnił serwerowi (zmienna MV_LIBRARY_ROOTS lub wolumeny w Dockerze).')}</p>
    <div class="btns">${allowCreate ? `<button class="btn" id="sfNew" disabled>${T('Nowy folder…')}</button><span style="flex:1"></span>` : ''}<button class="btn" id="sfNo">${T('Anuluj')}</button><button class="btn primary" id="sfOk" disabled>${T('Wybierz ten folder')}</button></div>`, (box, close) => {
    let cur = null;
    const go = async (p) => {
      const r = await safe(() => api.browseServer(p));
      if (!r) { if (p) return go(''); return; }
      cur = r;
      box.querySelector('#sfPath').textContent = r.path || T('Udostępnione foldery');
      box.querySelector('#sfOk').disabled = !r.path;
      const nb = box.querySelector('#sfNew'); if (nb) nb.disabled = !r.path;
      const rows = [];
      if (r.path) rows.push(`<div data-p="${esc(r.parent || '')}">↑ ${T('wyżej')}</div>`);
      for (const d of r.dirs) rows.push(`<div data-p="${esc(d.path)}">📁 ${esc(r.path ? d.name : d.path)}</div>`);
      if (r.path && !r.dirs.length) rows.push(`<div class="muted-note" style="cursor:default">${T('brak podfolderów')}</div>`);
      if (!r.path && !r.dirs.length) rows.push(`<div class="muted-note" style="cursor:default">${T('Serwer nie ma udostępnionych folderów. Ustaw MV_LIBRARY_ROOTS albo podłącz wolumen /library.')}</div>`);
      box.querySelector('#sfList').innerHTML = rows.join('');
    };
    box.querySelector('#sfList').onclick = (e) => { const d = e.target.closest('[data-p]'); if (d) go(d.dataset.p); };
    box.querySelector('#sfNo').onclick = () => close(null);
    box.querySelector('#sfOk').onclick = () => close(cur && cur.path);
    const nb = box.querySelector('#sfNew');
    if (nb) nb.onclick = async () => {
      const name = await layerPrompt(T('Nazwa nowego folderu'), '', T('Utwórz'));
      if (!name) return;
      const p = await safe(() => api.mkdirServer(cur.path, name));
      if (p) go(p);
    };
    go(start || '');
  });
}
function layerPrompt(title, value = '', okLabel = 'OK', type = 'text') {
  return layerModal(`<h3>${esc(title)}</h3><input class="field" id="lpIn" type="${type}" spellcheck="false"><div class="btns"><button class="btn" id="lpNo">${T('Anuluj')}</button><button class="btn primary" id="lpOk">${esc(okLabel)}</button></div>`, (box, close) => {
    const inp = box.querySelector('#lpIn'); inp.value = value; inp.focus(); inp.select();
    box.querySelector('#lpNo').onclick = () => close(null);
    box.querySelector('#lpOk').onclick = () => close(inp.value.trim() || null);
    inp.onkeydown = (e) => { if (e.key === 'Enter') close(inp.value.trim() || null); };
  });
}
const accountError = (e) => ({ 'bad-username': T('Login może mieć 1–32 znaki: małe litery, cyfry, kropka, myślnik, podkreślenie.'), 'user-exists': T('Takie konto już istnieje.'), 'weak-password': T('Hasło musi mieć co najmniej 6 znaków.'), 'bad-password': T('Obecne hasło jest nieprawidłowe.'), 'last-user': T('Nie można usunąć ostatniego konta.'), self: T('Nie możesz usunąć konta, na którym jesteś zalogowany.') })[e && (e.code || e.message)] || (e && e.message) || String(e);
async function accountSafe(fn) { try { return await fn(); } catch (e) { toast(accountError(e), true); return null; } }
function passwordModal(forUser = null) {
  const self = !forUser;
  return layerModal(`<h3>${self ? T('Zmień hasło') : T('Nowe hasło dla {0}', { 0: esc(forUser.displayName) })}</h3>
    ${self ? `<label class="fld-col"><span>${T('Obecne hasło')}</span><input class="field" type="password" id="pwOld" autocomplete="current-password"></label>` : ''}
    <label class="fld-col"><span>${T('Nowe hasło')}</span><input class="field" type="password" id="pwNew" autocomplete="new-password"></label>
    <label class="fld-col"><span>${T('Powtórz nowe hasło')}</span><input class="field" type="password" id="pwNew2" autocomplete="new-password"></label>
    ${self ? `<p class="hint">${T('Pozostałe zalogowane przeglądarki zostaną wylogowane.')}</p>` : `<p class="hint">${T('Ta osoba zostanie wylogowana na wszystkich urządzeniach.')}</p>`}
    <div class="btns"><button class="btn" id="pwNo">${T('Anuluj')}</button><button class="btn primary" id="pwOk">${T('Zapisz')}</button></div>`, (box, close) => {
    box.querySelector(self ? '#pwOld' : '#pwNew').focus();
    box.querySelector('#pwNo').onclick = () => close(false);
    box.querySelector('#pwOk').onclick = async () => {
      const n = box.querySelector('#pwNew').value;
      if (n !== box.querySelector('#pwNew2').value) return toast(T('Hasła się różnią'), true);
      const ok = await accountSafe(() => (self ? api.changePassword(box.querySelector('#pwOld').value, n) : api.users.setPassword(forUser.id, n)));
      if (ok !== null) { toast(T('Zmieniono hasło')); close(true); }
    };
  });
}
function tabAccounts(body) {
  const draw = async () => {
    const list = (await accountSafe(() => api.users.list())) || [];
    body.innerHTML = `<p class="hint" style="margin-top:0">${T('Każde konto ma pełny dostęp do biblioteki, zamówień, klientów, filamentów i magazynu. Własne są: wygląd, język, wycena (stawka, marża…), dane na ofertach i rachunkach, slicery oraz powiadomienia.')}</p>
      <table class="ftable"><thead><tr><th>${T('Imię')}</th><th>${T('Login')}</th><th>${T('Utworzono')}</th><th></th></tr></thead><tbody>
      ${list.map((u) => `<tr data-id="${esc(u.id)}"><td><b>${esc(u.displayName)}</b>${ME && u.id === ME.id ? ` <small class="muted-note" style="padding:0">${T('(to Ty)')}</small>` : ''}</td><td class="mono">${esc(u.username)}</td><td>${u.createdAt ? fmtDate(u.createdAt) : ''}</td>
        <td class="nowrap"><button class="btn small" data-rn>${T('Zmień imię…')}</button><button class="btn small" data-pw>${T('Ustaw hasło…')}</button>${ME && u.id === ME.id ? '' : `<button class="icon-btn" data-del title="${T('Usuń konto')}">✕</button>`}</td></tr>`).join('')}
      </tbody></table>
      <div class="label">${T('Nowe konto')}</div>
      <div class="acc-new"><input class="field" id="anName" placeholder="${T('Imię')}" maxlength="60"><input class="field" id="anUser" placeholder="${T('Login')}" maxlength="32" autocapitalize="none" spellcheck="false"><input class="field" id="anPass" type="password" placeholder="${T('Hasło (min. 6 znaków)')}" autocomplete="new-password"><button class="btn primary" id="anAdd">${T('Dodaj konto')}</button></div>
      <p class="hint">${T('Przekaż tej osobie adres serwera, login i hasło. Hasło może potem zmienić w menu swojego konta (prawy górny róg).')}</p>`;
    body.querySelectorAll('tr[data-id]').forEach((tr) => {
      const u = list.find((x) => x.id === tr.dataset.id);
      tr.querySelector('[data-pw]').onclick = () => passwordModal(u.id === ME.id ? null : u);
      tr.querySelector('[data-rn]').onclick = async () => {
        const n = await layerPrompt(T('Imię wyświetlane'), u.displayName, T('Zapisz')); if (!n) return;
        const r = await accountSafe(() => api.users.rename(u.id, n)); if (r) { if (u.id === ME.id) { ME = r; renderUserBtn(); } draw(); }
      };
      const d = tr.querySelector('[data-del]');
      if (d) d.onclick = async (e) => {
        const btn = e.currentTarget;
        if (btn.dataset.armed !== '1') { btn.dataset.armed = '1'; btn.textContent = T('Na pewno?'); btn.classList.add('danger-armed'); setTimeout(() => { if (btn.isConnected) { btn.dataset.armed = ''; btn.textContent = '✕'; btn.classList.remove('danger-armed'); } }, 3000); return; }
        if (await accountSafe(() => api.users.remove(u.id)) !== null) { toast(T('Usunięto konto {0}', { 0: u.displayName })); draw(); }
      };
    });
    body.querySelector('#anAdd').onclick = async () => {
      const u = { displayName: body.querySelector('#anName').value.trim(), username: body.querySelector('#anUser').value.trim().toLowerCase(), password: body.querySelector('#anPass').value };
      const r = await accountSafe(() => api.users.create(u));
      if (r) { toast(T('Dodano konto {0}', { 0: r.displayName })); draw(); }
    };
  };
  draw();
}
function tabSlicersWeb(body) {
  const sl = S.slicers;
  const list = sl.list || [];
  body.innerHTML = `<p class="hint" style="margin-top:0">${T('W przeglądarce slicer dostaje jednorazowy link do pliku z serwera (działa, gdy slicer jest zainstalowany na komputerze, z którego korzystasz). „Pobierz plik” zapisuje model w folderze pobranych.')}</p>
    <table class="ftable"><thead><tr><th title="${T('Domyślny')}">★</th><th>${T('Pokazuj')}</th><th>${T('Slicer')}</th></tr></thead><tbody>
    ${list.map((x, i) => `<tr data-i="${i}"><td><input type="radio" name="sdef" ${sl.default === x.id ? 'checked' : ''} ${x.enabled ? '' : 'disabled'}></td><td><input type="checkbox" data-en ${x.enabled ? 'checked' : ''}></td><td><b>${esc(x.name)}</b></td></tr>`).join('')}
    <tr><td><input type="radio" name="sdef" ${sl.default === 'system' ? 'checked' : ''} data-system></td><td></td><td><b>${T('Pobierz plik')}</b></td></tr>
    </tbody></table>
    <p class="hint">${T('Przeglądarka za pierwszym razem zapyta, czy otworzyć aplikację slicera – zaznacz „zawsze zezwalaj” dla tego serwera.')}</p>`;
  body.querySelectorAll('tbody tr[data-i]').forEach((tr) => {
    const x = list[+tr.dataset.i];
    tr.querySelector('input[type=radio]').onchange = () => { sl.default = x.id; saveSettings(); tabSlicersWeb(body); };
    tr.querySelector('[data-en]').onchange = (e) => { x.enabled = e.target.checked; if (!x.enabled && sl.default === x.id) sl.default = 'system'; saveSettings(); tabSlicersWeb(body); };
  });
  body.querySelector('[data-system]').onchange = () => { sl.default = 'system'; saveSettings(); tabSlicersWeb(body); };
}
function webNotifyHtml() {
  const has = typeof Notification !== 'undefined';
  const perm = has ? Notification.permission : 'unsupported';
  const secure = window.isSecureContext;
  return `<div class="label">${T('Powiadomienia w przeglądarce')}</div>
    ${!secure ? `<p class="hint warn">${T('Przeglądarki pokazują powiadomienia tylko na stronach HTTPS albo pod adresem localhost. Otwórz ModelVault przez HTTPS (np. reverse proxy albo zmienne TLS_CERT i TLS_KEY), aby je włączyć. Dzwonek w aplikacji działa zawsze.')}</p>`
      : perm === 'granted' ? `<p class="hint">✓ ${T('Ta przeglądarka ma zgodę na powiadomienia.')}</p>`
      : perm === 'denied' ? `<p class="hint warn">${T('Powiadomienia są zablokowane w ustawieniach tej przeglądarki dla tej strony. Odblokuj je przy pasku adresu.')}</p>`
      : has ? `<button class="btn primary" id="nPerm">${T('Zezwól na powiadomienia w tej przeglądarce')}</button>` : `<p class="hint warn">${T('Ta przeglądarka nie obsługuje powiadomień.')}</p>`}
    <p class="hint">${T('Przypomnienia przychodzą, gdy ModelVault jest otwarty w karcie przeglądarki. Zgodę daje się osobno w każdej przeglądarce i na każdym urządzeniu.')}</p>`;
}
function renderUserBtn() {
  let b = $('#userBtn');
  if (!b) {
    b = document.createElement('button');
    b.id = 'userBtn'; b.className = 'user-btn';
    $('#settingsBtn').after(b);
    b.onclick = (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      ctxMenu(r.right - 220, r.bottom + 4, [
        { label: T('Zalogowano: {0}', { 0: ME.displayName }), hint: ME.username, action: () => {} },
        '-',
        { label: T('Zmień hasło…'), action: () => passwordModal() },
        { label: T('Konta…'), action: () => openSettings('accounts') },
        '-',
        { label: T('Wyloguj'), action: () => api.logout() },
      ]);
    };
  }
  const name = (ME && ME.displayName) || '?';
  b.title = name;
  b.innerHTML = `<span class="ub-av">${esc(name.trim().charAt(0).toUpperCase() || '?')}</span><span class="ub-name">${esc(name)}</span>`;
}
/** Odświeżenie widoku po zmianach zrobionych przez inną osobę (albo w innej karcie). */
function afterRemoteSettings(keys) {
  if (keys.includes('appearance')) setModelColor(S.appearance.modelColor);
  if (!$('#modalBack').hidden) return; // nie przerywamy edycji w otwartym oknie
  updateOrderCount(); updateOrdersCount(); updateStockCount(); updateBell();
  const v = st.special;
  if (v === 'order') renderOrder(); else if (v === 'orders') renderOrders(); else if (v === 'stock') renderStock(); else if (v === 'clients') renderClients();
  else if (v === 'calendar') renderCalendar(); else if (v === 'queue') renderQueue();
  renderSidebar();
}
async function initWeb() {
  ME = await api.me().catch(() => null);
  renderUserBtn();
  api.onRemoteSettings((keys) => afterRemoteSettings(keys));
  api.onLibrarySwitched(async () => { const r = await safe(() => api.getLibrary()); if (r && (!lib || r.root !== lib.root)) { libraryLoaded(r); } });
}
let searchT = null;
$('#search').oninput = (e) => { clearTimeout(searchT); searchT = setTimeout(() => { st.search = e.target.value; renderGrid(); }, 120); };
$('#format').value = st.format;
$('#format').onchange = (e) => { st.format = e.target.value; ls.set('mv.format', st.format); renderGrid(); };
$('#sort').value = st.sort;
$('#sort').onchange = (e) => { st.sort = e.target.value; ls.set('mv.sort', st.sort); renderGrid(); };
const zoom = $('#zoom');
zoom.value = ls.get('mv.zoom', 180);
document.documentElement.style.setProperty('--card', zoom.value + 'px');
zoom.oninput = () => { document.documentElement.style.setProperty('--card', zoom.value + 'px'); ls.set('mv.zoom', +zoom.value); };
$('#newFolderBtn').onclick = () => lib && newFolder(st.special === 'folder' ? st.folder : '');

// ---------- keyboard ----------
document.addEventListener('keydown', (e) => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || !$('#modalBack').hidden;
  if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); if ($('#modalBack').hidden) openSettings(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $('#search').focus(); $('#search').select(); return; }
  if (typing) { if (e.key === 'Escape') document.activeElement.blur(); return; }
  if (!lib) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); visible.forEach((f) => sel.add(f.rel)); updateSelectionClasses(); renderDetail(); return; }
  if (e.key === 'Escape') { sel.clear(); focused = null; updateSelectionClasses(); renderDetail(); return; }
  if (e.key === 'Delete' && sel.size) { trashItems([...sel], false); return; }
  if (e.key === 'F2' && sel.size === 1) { renameItem([...sel][0], false); return; }
  if (e.key === 'Enter' && sel.size) { openDefault([...sel]); return; }
  if (e.key.toLowerCase() === 'f' && sel.size) { const rels = [...sel]; const all = rels.every((r) => metaOf(r).favorite); setMetaMany(rels, () => ({ favorite: !all })); return; }
  if (['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key) && visible.length) {
    e.preventDefault();
    const cols = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').length);
    const cur = visible.findIndex((f) => f.rel === focused);
    const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
    const next = Math.max(0, Math.min(visible.length - 1, cur < 0 ? 0 : cur + d));
    selectCard(visible[next].rel, e.shiftKey ? { shiftKey: true } : null);
  }
});

// nawigacja do wyceny + upuszczanie kart na nią
const orderNav = $('#orderNav');
orderNav.onclick = () => lib && setView({ special: 'order' });
orderNav.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('application/x-modelvault') && dragPayload?.kind === 'files') { e.preventDefault(); orderNav.classList.add('drop-hover'); } });
orderNav.addEventListener('dragleave', () => orderNav.classList.remove('drop-hover'));
orderNav.addEventListener('drop', (e) => { e.preventDefault(); orderNav.classList.remove('drop-hover'); const raw = e.dataTransfer.getData('application/x-modelvault'); if (raw && dragPayload?.kind === 'files') addToOrder(JSON.parse(raw)); });
$('#settingsBtn').onclick = () => openSettings();
$('#ordersNav').onclick = () => lib && setView({ special: 'orders' });
$('#queueNav').onclick = () => lib && setView({ special: 'queue' });
$('#calendarNav').onclick = () => S && setView({ special: 'calendar' });
$('#clientsNav').onclick = () => S && setView({ special: 'clients' });
$('#newCollBtn').onclick = () => lib && newCollection(sel.size ? [...sel] : []);
$('#stockNav').onclick = () => S && setView({ special: 'stock' });

(async () => {
  if (WEB) await initWeb();
  S = await api.getSettings();
  if (S.language && S.language !== LANG && LANGS[S.language]) { setLang(S.language); location.reload(); return; }
  if (!S.language) {
    S.language = LANG;
    if (LANG !== 'pl' && !S.onboardingDone) {
      // pierwszy start w innym języku: domyślne wartości po polsku zamień na lokalne
      if (S.inbox.target === 'Do posortowania') S.inbox.target = T('Do posortowania');
      if (S.business.footer === 'Dziękuję za zainteresowanie!') S.business.footer = T('Dziękuję za zainteresowanie!');
      if (S.pricing.currency === 'zł') S.pricing.currency = '€';
      for (const fl of S.filaments) fl.color = T(fl.color);
    }
    api.setSettings(S).catch(() => {});
  }
  if (!S.slicers || !S.slicers.list) { try { S.slicers = await api.slicersDetect(); } catch {} }
  setModelColor(S.appearance.modelColor);
  await reload();
  if (!S.onboardingDone) openOnboarding();
  setTimeout(checkNotifications, 4000);
})();
window.__mv = { openOnboarding, st, sel, selectCard, reload, setView, openSettings, addToOrder, get lib() { return lib; }, get S() { return S; } };
