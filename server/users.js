// Konta użytkowników i sesje logowania (wersja serwerowa).
// Hasła: scrypt z solą; sesje: losowy token w ciasteczku HttpOnly, ważny 30 dni od ostatniej aktywności.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SESSION_DAYS = 30;
const USERNAME_RE = /^[a-z0-9._-]{1,32}$/;
const MIN_PASSWORD = 6;

function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
const hashPassword = (password, salt = crypto.randomBytes(16).toString('hex')) => ({ salt, hash: crypto.scryptSync(String(password), salt, 64).toString('hex') });
function checkPassword(password, rec) {
  const h = Buffer.from(crypto.scryptSync(String(password), rec.salt, 64).toString('hex'), 'hex');
  const r = Buffer.from(rec.hash, 'hex');
  return h.length === r.length && crypto.timingSafeEqual(h, r);
}

class Users {
  constructor(dataDir) {
    this.dir = dataDir;
    this.file = path.join(dataDir, 'users.json');
    this.sessFile = path.join(dataDir, 'sessions.json');
    this.users = readJson(this.file, []);
    this.sessions = readJson(this.sessFile, {});
    this._sessSave = null;
  }
  save() { writeJson(this.file, this.users); }
  saveSessions(now = false) {
    clearTimeout(this._sessSave);
    if (now) return writeJson(this.sessFile, this.sessions);
    this._sessSave = setTimeout(() => writeJson(this.sessFile, this.sessions), 2000);
  }
  get count() { return this.users.length; }
  public(u) { return u && { id: u.id, username: u.username, displayName: u.displayName || u.username, createdAt: u.createdAt }; }
  list() { return this.users.map((u) => this.public(u)); }
  byId(id) { return this.users.find((u) => u.id === id) || null; }
  byName(name) { const n = String(name || '').trim().toLowerCase(); return this.users.find((u) => u.username === n) || null; }

  create({ username, password, displayName }) {
    const name = String(username || '').trim().toLowerCase();
    if (!USERNAME_RE.test(name)) throw Object.assign(new Error('bad-username'), { code: 'bad-username' });
    if (this.byName(name)) throw Object.assign(new Error('user-exists'), { code: 'user-exists' });
    if (String(password || '').length < MIN_PASSWORD) throw Object.assign(new Error('weak-password'), { code: 'weak-password' });
    const u = { id: 'u' + crypto.randomBytes(6).toString('hex'), username: name, displayName: String(displayName || '').trim().slice(0, 60) || name, createdAt: Date.now(), ...hashPassword(password) };
    this.users.push(u); this.save();
    return this.public(u);
  }
  verify(username, password) {
    const u = this.byName(username);
    if (!u) { hashPassword(password); return null; } // ten sam czas odpowiedzi
    return checkPassword(password, u) ? this.public(u) : null;
  }
  setPassword(id, password) {
    if (String(password || '').length < MIN_PASSWORD) throw Object.assign(new Error('weak-password'), { code: 'weak-password' });
    const u = this.byId(id); if (!u) throw Object.assign(new Error('no-user'), { code: 'no-user' });
    Object.assign(u, hashPassword(password)); this.save();
  }
  rename(id, displayName) { const u = this.byId(id); if (!u) throw Object.assign(new Error('no-user'), { code: 'no-user' }); u.displayName = String(displayName || '').trim().slice(0, 60) || u.username; this.save(); return this.public(u); }
  remove(id) {
    if (this.users.length <= 1) throw Object.assign(new Error('last-user'), { code: 'last-user' });
    this.users = this.users.filter((u) => u.id !== id); this.save();
    this.endSessionsOf(id);
    try { fs.rmSync(this.prefsFile(id), { force: true }); } catch {}
  }

  // ---------- sesje ----------
  startSession(userId, info = {}) {
    const token = crypto.randomBytes(32).toString('base64url');
    this.sessions[token] = { userId, createdAt: Date.now(), lastSeen: Date.now(), ua: String(info.ua || '').slice(0, 120) };
    this.saveSessions(true);
    return token;
  }
  session(token) {
    const s = token && Object.prototype.hasOwnProperty.call(this.sessions, token) ? this.sessions[token] : null;
    if (!s) return null;
    if (Date.now() - s.lastSeen > SESSION_DAYS * 86400000 || !this.byId(s.userId)) { delete this.sessions[token]; this.saveSessions(); return null; }
    if (Date.now() - s.lastSeen > 60000) { s.lastSeen = Date.now(); this.saveSessions(); }
    return { token, user: this.public(this.byId(s.userId)) };
  }
  endSession(token) { if (this.sessions[token]) { delete this.sessions[token]; this.saveSessions(true); } }
  endSessionsOf(userId, exceptToken = null) {
    for (const [t, s] of Object.entries(this.sessions)) if (s.userId === userId && t !== exceptToken) delete this.sessions[t];
    this.saveSessions(true);
  }

  // ---------- preferencje ----------
  prefsFile(id) { return path.join(this.dir, 'prefs', `${id}.json`); }
  prefs(id) { return readJson(this.prefsFile(id), {}); }
  setPrefs(id, p) { writeJson(this.prefsFile(id), p); }
  allPrefs() { return Object.fromEntries(this.users.map((u) => [u.id, this.prefs(u.id)])); }
}

module.exports = { Users, USERNAME_RE, MIN_PASSWORD, hashPassword, checkPassword };
