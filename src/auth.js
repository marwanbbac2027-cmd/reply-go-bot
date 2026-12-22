'use strict';
const crypto = require('crypto');
const { sha256 } = require('./crypto');

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const COOKIE = 'rg_session';
const MIN_PASSWORD = 10;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('base64')}$${h.toString('base64')}`;
}
function verifyPassword(pw, stored) {
  const [alg, s, h] = String(stored).split('$');
  if (alg !== 'scrypt' || !s || !h) return false;
  const want = Buffer.from(h, 'base64');
  const got = crypto.scryptSync(pw, Buffer.from(s, 'base64'), want.length);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Failed-login limiter: max `limit` failures per key within windowMs.
function createLimiter({ limit = 5, windowMs = 15 * 60 * 1000, now = Date.now } = {}) {
  const m = new Map();
  const live = (k) => (m.get(k) || []).filter((t) => now() - t < windowMs);
  return {
    blocked: (k) => live(k).length >= limit,
    fail(k) {
      m.set(k, [...live(k), now()]);
      if (m.size > 5000) m.delete(m.keys().next().value);
    },
    reset: (k) => m.delete(k),
  };
}

function createAuth({ store, crypto: c, secureCookies = false, now = Date.now }) {
  const limiter = createLimiter({ now });
  const globalLimiter = createLimiter({ limit: 50, now });

  function login(username, password, ip) {
    if (limiter.blocked(ip) || globalLimiter.blocked('*')) return { error: 'rate_limited' };
    const u = store.users.byName(String(username || ''));
    // Always run scrypt so that unknown users and wrong passwords take similar time.
    const ok = u ? verifyPassword(String(password || ''), u.password_hash) : (verifyPassword('x', 'scrypt$AAAA$AAAA'), false);
    if (!ok) { limiter.fail(ip); globalLimiter.fail('*'); return { error: 'invalid_credentials' }; }
    limiter.reset(ip);
    const token = crypto.randomBytes(32).toString('base64url');
    store.sessions.create(u.id, sha256(token), SESSION_TTL_MS);
    return { token, user: { id: u.id, username: u.username } };
  }

  const csrfFor = (token) => c.hmac('csrf', token);
  function cookie(token) {
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}${secureCookies ? '; Secure' : ''}`;
  }
  const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureCookies ? '; Secure' : ''}`;

  // Returns { user, token, csrf } or null.
  function fromRequest(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (!token) return null;
    const s = store.sessions.find(sha256(token));
    if (!s) return null;
    store.sessions.touch(s.id);
    return { user: { id: s.user_id, username: s.username }, token, csrf: csrfFor(token) };
  }
  function csrfOk(req, session) {
    const h = String(req.headers['x-csrf-token'] || '');
    const a = Buffer.from(h);
    const b = Buffer.from(session.csrf);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  function logout(token) { store.sessions.remove(sha256(token)); }

  function changePassword(session, current, next) {
    const u = store.users.byName(session.user.username);
    if (!verifyPassword(String(current || ''), u.password_hash)) return { error: 'invalid_credentials' };
    if (typeof next !== 'string' || next.length < MIN_PASSWORD || next.length > 200) return { error: 'weak_password' };
    store.users.setPassword(u.id, hashPassword(next));
    store.sessions.removeForUser(u.id, sha256(session.token)); // other devices are signed out
    return { ok: true };
  }

  return { login, logout, fromRequest, csrfOk, cookie, clearCookie, changePassword, csrfFor };
}

// Creates/updates the single admin from env. Returns 'created' | 'updated' | 'unchanged' | 'missing'.
function bootstrapAdmin(store, { username = 'admin', password }) {
  if (!password) return store.users.count() ? 'unchanged' : 'missing';
  if (password.length < MIN_PASSWORD) throw new Error(`ADMIN_PASSWORD must be at least ${MIN_PASSWORD} characters`);
  const u = store.users.byName(username);
  store.users.removeOthers(username); // single-admin system
  if (u && verifyPassword(password, u.password_hash)) return 'unchanged';
  store.users.upsert(username, hashPassword(password));
  return u ? 'updated' : 'created';
}

module.exports = { createAuth, bootstrapAdmin, hashPassword, verifyPassword, createLimiter, MIN_PASSWORD, parseCookies };
