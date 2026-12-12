// Ustawienia w wersji serwerowej: część wspólna (warsztat) i preferencje każdego użytkownika.
// Czysta logika – testowana w test/server.test.mjs.
'use strict';

/**
 * Klucze prywatne użytkownika: wygląd, język, własna wycena (stawka, marża…), dane do ofert i rachunków,
 * powiadomienia, wycena w trakcie przygotowania, kreator. Reszta (filamenty, magazyn, drukarki, zamówienia,
 * klienci, kalendarz, kolejka, skrzynka „Pobrane”, kopie) jest wspólna dla wszystkich kont.
 */
const USER_KEYS = ['language', 'appearance', 'pricing', 'business', 'slicers', 'thumbs', 'notify', 'onboardingDone', 'order', 'updates'];
const isUserKey = (k) => USER_KEYS.includes(k);

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual(a[k], b[k]));
}
const BAD_KEY = new Set(['__proto__', 'constructor', 'prototype']);
const isPlain = (v) => v && typeof v === 'object' && !Array.isArray(v);
const idArray = (v) => Array.isArray(v) && v.every((x) => isPlain(x) && x.id != null);

/** Scalanie listy rekordów z polem id: dodane, zmienione i usunięte przeze mnie nakładam na wersję serwera. */
function mergeById(base, mine, theirs) {
  const B = new Map((base || []).map((x) => [x.id, x]));
  const M = new Map(mine.map((x) => [x.id, x]));
  const out = theirs.map((x) => x);
  const pos = new Map(out.map((x, i) => [x.id, i]));
  for (const [id, m] of M) {
    const b = B.get(id);
    if (!b) { if (!pos.has(id)) { pos.set(id, out.length); out.push(m); } continue; } // nowy u mnie
    if (deepEqual(m, b)) continue; // bez zmian u mnie
    if (pos.has(id)) out[pos.get(id)] = merge3(b, m, out[pos.get(id)]); else { pos.set(id, out.length); out.push(m); }
  }
  const removed = new Set([...B.keys()].filter((id) => !M.has(id)));
  return out.filter((x) => !removed.has(x.id));
}

/**
 * Scalanie trójstronne: base – wersja, którą klient dostał, mine – po jego zmianach, theirs – aktualna na serwerze.
 * Zmiany innych osób zostają, chyba że ten sam element zmieniły obie strony (wtedy wygrywa ostatni zapis).
 */
function merge3(base, mine, theirs) {
  if (deepEqual(mine, base)) return clone(theirs);
  if (theirs === undefined || deepEqual(theirs, base)) return clone(mine);
  if (idArray(mine) && idArray(theirs) && (base === undefined || idArray(base))) return clone(mergeById(base || [], mine, theirs));
  if (isPlain(mine) && isPlain(theirs) && (base === undefined || isPlain(base))) {
    const out = {};
    for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      if (BAD_KEY.has(k)) continue;
      const b = base ? base[k] : undefined;
      if (!(k in mine) && b !== undefined) continue; // usunięte u mnie
      const v = merge3(b, mine[k], theirs[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  return clone(mine);
}

/** changes: { klucz: { base, next } } – nakłada zmiany na obiekt `current` (w miejscu); zwraca listę zmienionych kluczy. */
function applyChanges(current, changes, keyFilter = () => true) {
  const touched = [];
  for (const [k, ch] of Object.entries(changes || {})) {
    if (BAD_KEY.has(k) || !keyFilter(k) || !ch || typeof ch !== 'object') continue;
    const next = merge3(ch.base, ch.next, current[k]);
    if (!deepEqual(next, current[k])) { current[k] = next; touched.push(k); }
  }
  return touched;
}

/** Widok ustawień dla użytkownika: wspólne + jego preferencje (brakujące uzupełnione domyślnymi). */
function viewFor(shared, prefs, defaults) {
  const out = {};
  for (const [k, v] of Object.entries(shared || {})) if (!isUserKey(k)) out[k] = v;
  for (const k of USER_KEYS) {
    const d = defaults[k], p = prefs ? prefs[k] : undefined;
    out[k] = p === undefined ? clone(d) : isPlain(d) && isPlain(p) ? { ...clone(d), ...p } : p;
  }
  if (out.language === undefined) delete out.language;
  return out;
}

const pickUser = (s) => Object.fromEntries(USER_KEYS.filter((k) => s && s[k] !== undefined).map((k) => [k, clone(s[k])]));

module.exports = { USER_KEYS, isUserKey, deepEqual, merge3, mergeById, applyChanges, viewFor, pickUser };
