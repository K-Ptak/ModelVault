// Wersja serwerowa: scalanie ustawień, konta, ograniczenie ścieżek i test API od logowania do pobrania pliku.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const split = require('../server/settings-split.js');
const { Users } = require('../server/users.js');
const { createServer, insideAny, webSlicers } = require('../server/index.js');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test('merge3: zmiany dwóch osób w różnych rekordach listy zostają obie', () => {
  const base = [{ id: 'a', n: 1 }, { id: 'b', n: 1 }];
  const mine = [{ id: 'a', n: 2 }, { id: 'b', n: 1 }, { id: 'c', n: 1 }];
  const theirs = [{ id: 'a', n: 1 }, { id: 'b', n: 5 }, { id: 'd', n: 1 }];
  assert.deepEqual(split.merge3(base, mine, theirs), [{ id: 'a', n: 2 }, { id: 'b', n: 5 }, { id: 'd', n: 1 }, { id: 'c', n: 1 }]);
});

test('merge3: usunięcie rekordu u mnie nie kasuje cudzej nowej pozycji', () => {
  const base = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(split.merge3(base, [{ id: 'b' }], [{ id: 'a' }, { id: 'b' }, { id: 'x' }]), [{ id: 'b' }, { id: 'x' }]);
});

test('merge3: obiekty scalane po polach, bez zmian u mnie = wersja serwera', () => {
  assert.deepEqual(split.merge3({ a: 1, b: 1 }, { a: 2, b: 1 }, { a: 1, b: 3 }), { a: 2, b: 3 });
  assert.deepEqual(split.merge3({ a: 1 }, { a: 1 }, { a: 9, z: 1 }), { a: 9, z: 1 });
  assert.equal(split.merge3(1, 2, 3), 2); // konflikt wartości prostej: ostatni zapis wygrywa
});

test('applyChanges i viewFor: preferencje użytkownika osobno od wspólnych danych', () => {
  const defaults = { appearance: { modelColor: '#f00', x: 1 }, pricing: { hourRate: 40 }, orders: [], business: { name: '' } };
  const shared = { orders: [{ id: 'o1' }], pricing: { hourRate: 999 } };
  const v = split.viewFor(shared, { pricing: { hourRate: 55 } }, defaults);
  assert.equal(v.pricing.hourRate, 55, 'pricing z preferencji, nie ze wspólnych');
  assert.deepEqual(v.appearance, { modelColor: '#f00', x: 1 });
  assert.deepEqual(v.orders, [{ id: 'o1' }]);
  const cur = { orders: [{ id: 'o1' }] };
  const touched = split.applyChanges(cur, { orders: { base: [{ id: 'o1' }], next: [{ id: 'o1' }, { id: 'o2' }] }, pricing: { base: {}, next: { hourRate: 1 } } }, (k) => !split.isUserKey(k));
  assert.deepEqual(touched, ['orders']);
  const evil = JSON.parse('{"__proto__":{"base":null,"next":{"polluted":1}},"orders":{"base":[],"next":{"__proto__":{"polluted":1}}}}');
  split.applyChanges({}, evil);
  assert.equal({}.polluted, undefined, 'bez zanieczyszczenia prototypu');
  assert.equal(cur.orders.length, 2);
});

test('Users: konto, hasło, sesja, usuwanie', () => {
  const dir = tmp('mv-users-');
  const u = new Users(dir);
  assert.throws(() => u.create({ username: 'Zły Login', password: 'secret1' }), /bad-username/);
  assert.throws(() => u.create({ username: 'ola', password: '123' }), /weak-password/);
  const ola = u.create({ username: 'Ola', password: 'secret1', displayName: 'Ola K.' });
  assert.equal(ola.username, 'ola');
  assert.throws(() => u.create({ username: 'ola', password: 'secret1' }), /user-exists/);
  assert.equal(u.verify('ola', 'zle'), null);
  assert.equal(u.verify('OLA', 'secret1').id, ola.id);
  assert.ok(!JSON.stringify(u.list()).includes('hash'), 'lista kont bez skrótów haseł');
  const t = u.startSession(ola.id);
  assert.equal(new Users(dir).session(t).user.id, ola.id, 'sesja przetrwa restart');
  assert.throws(() => u.remove(ola.id), /last-user/);
  const kuba = u.create({ username: 'kuba', password: 'secret2' });
  const t2 = u.startSession(kuba.id);
  u.setPrefs(kuba.id, { pricing: { hourRate: 70 } });
  u.remove(kuba.id);
  assert.equal(u.session(t2), null);
  assert.ok(!fs.existsSync(u.prefsFile(kuba.id)));
});

test('insideAny i webSlicers', () => {
  assert.ok(insideAny('/library/a/b', ['/library']));
  assert.ok(insideAny('/library', ['/library']));
  assert.ok(!insideAny('/library2', ['/library']));
  assert.ok(!insideAny('/library/../etc', ['/library']));
  const w = webSlicers({ list: [{ id: 'orca', enabled: false }], default: 'orca' });
  assert.equal(w.list.find((x) => x.id === 'orca').enabled, false);
  assert.equal(w.default, 'system');
});

test('API: pierwsze konto, logowanie, ustawienia, pliki, linki slicera, blokady', async (t) => {
  const data = tmp('mv-data-'), libRoot = tmp('mv-lib-'), outside = tmp('mv-out-');
  fs.mkdirSync(path.join(libRoot, 'Figurki'));
  fs.writeFileSync(path.join(libRoot, 'Figurki', 'kostka.stl'), 'solid x\nendsolid x\n');
  fs.writeFileSync(path.join(outside, 'tajne.stl'), 'solid y\nendsolid y\n');
  const s = await createServer({ DATA: data, ROOTS: [libRoot], INBOX: path.join(data, 'inbox'), PORT: 0, HOST: '127.0.0.1', TLS_CERT: '', TLS_KEY: '', ADMIN_USER: '', ADMIN_PASSWORD: '' });
  const addr = await s.listen();
  t.after(() => s.close());
  const base = `http://127.0.0.1:${addr.port}`;
  const jar = {};
  const H = (who) => ({ 'Content-Type': 'application/json', 'X-ModelVault': '1', ...(jar[who] ? { Cookie: jar[who] } : {}) });
  const req = async (who, method, url, body, extra = {}) => {
    const r = await fetch(base + url, { method, headers: { ...H(who), ...extra }, body: body === undefined ? undefined : typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body), redirect: 'manual' });
    const c = r.headers.get('set-cookie'); if (c) jar[who] = c.split(';')[0];
    return r;
  };
  const call = async (who, name, ...args) => (await req(who, 'POST', '/api/call', { name, args })).json();

  // bez konta: przekierowanie, API zamknięte
  let r = await req('anon', 'GET', '/');
  assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/setup');
  assert.equal((await req('anon', 'POST', '/api/call', { name: 'lib:get', args: [] })).status, 401);

  // pierwsze konto → zalogowany
  r = await req('ola', 'POST', '/api/auth/setup', { username: 'ola', password: 'secret1', displayName: 'Ola' });
  assert.equal(r.status, 200);
  assert.equal((await req('x', 'POST', '/api/auth/setup', { username: 'x', password: 'secret1' })).status, 403, 'drugi setup zablokowany');
  r = await req('ola', 'GET', '/');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /web-api\.js/);

  // ochrona przed żądaniami z innych stron
  r = await fetch(base + '/api/call', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: jar.ola }, body: JSON.stringify({ name: 'lib:get', args: [] }) });
  assert.equal(r.status, 403);

  // biblioteka ustawiona automatycznie na udostępniony folder
  const lib = await call('ola', 'lib:get');
  assert.equal(lib.ok, true);
  assert.deepEqual(lib.data.files.map((f) => f.rel), ['Figurki/kostka.stl']);

  // drugie konto (dodane przez pierwsze), logowanie
  assert.equal((await req('ola', 'POST', '/api/users', { username: 'kuba', password: 'secret2', displayName: 'Kuba' })).status, 200);
  assert.equal((await req('kuba', 'POST', '/api/auth/login', { username: 'kuba', password: 'zle' })).status, 401);
  assert.equal((await req('kuba', 'POST', '/api/auth/login', { username: 'kuba', password: 'secret2' })).status, 200);

  // ustawienia: stawka prywatna, zamówienia wspólne, równoległe zmiany się scalają
  const so = (await call('ola', 'settings:get')).data;
  const sk = (await call('kuba', 'settings:get')).data;
  const o1 = { id: 'o1', no: '1/2026', name: 'Od Oli' }, o2 = { id: 'o2', no: '2/2026', name: 'Od Kuby' };
  await call('ola', 'settings:set', { changes: { pricing: { base: so.pricing, next: { ...so.pricing, hourRate: 55 } }, orders: { base: so.orders, next: [o1] }, business: { base: so.business, next: { ...so.business, name: 'Pracownia Oli' } } } });
  const after = (await call('kuba', 'settings:set', { changes: { orders: { base: sk.orders, next: [o2] } } })).data;
  assert.deepEqual(after.orders.map((o) => o.id).sort(), ['o1', 'o2'], 'zamówienia obu osób');
  assert.equal(after.pricing.hourRate, sk.pricing.hourRate, 'stawka Oli nie zmienia stawki Kuby');
  assert.equal(after.business.name, '', 'dane na ofercie są prywatne');
  assert.equal((await call('ola', 'settings:get')).data.pricing.hourRate, 55);

  // skrzynka: nie można śledzić folderów spoza udostępnionych
  const s2 = (await call('ola', 'settings:get')).data;
  const v2 = (await call('ola', 'settings:set', { changes: { inbox: { base: s2.inbox, next: { ...s2.inbox, folders: ['/etc', outside, path.join(libRoot, 'Figurki')] } } } })).data;
  assert.deepEqual(v2.inbox.folders, [path.join(libRoot, 'Figurki')]);

  // przeglądanie folderów serwera tylko w udostępnionych
  const roots = (await call('ola', 'fs:browse', '')).data;
  assert.ok(roots.dirs.some((d) => d.path === libRoot));
  assert.equal((await call('ola', 'fs:browse', outside)).ok, false);
  assert.equal((await call('ola', 'lib:setRoot', outside)).ok, false);
  // kanały desktopowe zablokowane (np. import dowolnej ścieżki serwera)
  assert.equal((await call('ola', 'files:import', [path.join(outside, 'tajne.stl')], '')).ok, false);
  assert.equal((await call('ola', 'file:read', '../' + path.basename(outside) + '/tajne.stl')).ok, false);

  // plik, wysyłanie, wyjście poza bibliotekę
  r = await req('ola', 'GET', '/api/file?rel=' + encodeURIComponent('Figurki/kostka.stl'));
  assert.equal(r.status, 200); assert.match(await r.text(), /solid x/);
  r = await req('ola', 'GET', '/api/file?rel=' + encodeURIComponent('../x'));
  assert.equal(r.status, 400);
  r = await req('ola', 'POST', '/api/upload?dir=Figurki&name=' + encodeURIComponent('../nowy.stl'), new TextEncoder().encode('solid n\nendsolid n\n'), { 'Content-Type': 'application/octet-stream' });
  const up = await r.json();
  assert.equal(up.data, 'Figurki/nowy.stl', 'nazwa oczyszczona z ../');

  // link dla slicera działa bez ciasteczka
  const link = (await call('ola', 'dl:sign', ['Figurki/kostka.stl'])).data[0];
  r = await fetch(base + link.url);
  assert.equal(r.status, 200); assert.match(r.headers.get('content-disposition'), /kostka\.stl/);

  // kosz serwera
  assert.equal((await call('ola', 'items:trash', ['Figurki/nowy.stl'])).ok, true);
  assert.ok(!fs.existsSync(path.join(libRoot, 'Figurki', 'nowy.stl')));
  assert.ok(fs.readdirSync(path.join(data, 'trash')).length === 1);

  // kopia: eksport zawiera preferencje kont
  r = await req('ola', 'GET', '/api/backup/export');
  const exp = await r.json();
  assert.equal(exp.app, 'ModelVault');
  assert.equal(Object.keys(exp.extra.prefs).length, 2);

  // wydruk oferty tylko dla autora
  const pu = (await (await req('ola', 'POST', '/api/print', { html: '<p>Oferta</p>' })).json()).data;
  assert.equal((await req('kuba', 'GET', pu)).status, 410);

  // wylogowanie
  await req('kuba', 'POST', '/api/auth/logout', {});
  assert.equal((await call('kuba', 'lib:get')).ok, false);
});
