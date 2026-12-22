'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../src/app');
const { createPlatform } = require('../src/platform');

const APP_SECRET = 'app-secret-for-tests';
const ENV = {
  VERIFY_TOKEN: 'vt', APP_SECRET, PAGE_ACCESS_TOKEN: 'ENV_TOKEN', ADMIN_PASSWORD: 'correct-horse-1',
  AUTO_REPLY_TEXT: 'fixed fallback', ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
};

const tmpDb = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rg-')), 'test.db');

// Boots the real app + platform on an ephemeral port with a mocked Graph API.
async function boot(opts = {}) {
  const clock = opts.clock || { t: 1_800_000_000_000 };
  const now = () => clock.t;
  const sent = []; // every Graph API call
  const graphImpl = opts.graph || (async () => ({ ok: true, status: 200, json: async () => ({}) }));
  const fetch = async (url, o) => {
    const body = o && o.body ? JSON.parse(o.body) : undefined;
    sent.push({ url, body, auth: o && o.headers && o.headers.Authorization });
    return graphImpl(url, o, body);
  };
  const logs = [];
  const env = { ...ENV, DB_PATH: opts.dbPath || ':memory:', ...(opts.env || {}) };
  const platform = createPlatform(env, { now, fetch, log: (e) => logs.push(e), sleep: async () => {}, retryBaseMs: 0, random: opts.random, tickMs: 3600_000 });
  const app = createApp(
    { verifyToken: env.VERIFY_TOKEN, appSecret: APP_SECRET, pageAccessToken: env.PAGE_ACCESS_TOKEN, replyText: env.AUTO_REPLY_TEXT, retryBaseMs: 0 },
    { fetch, now, log: (e) => logs.push(e), sleep: async () => {}, platform, dedupe: platform.store.dedupe },
  );
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const ctx = { base, app, platform, store: platform.store, sent, logs, clock, env, cookie: '', csrf: '' };

  ctx.raw = (method, p, body, headers = {}) => fetch0(base + p, {
    method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual',
  });
  ctx.login = async (password = ENV.ADMIN_PASSWORD) => {
    const r = await ctx.raw('POST', '/api/auth/login', { username: 'admin', password });
    if (r.status === 200) {
      ctx.cookie = r.headers.get('set-cookie').split(';')[0];
      ctx.csrf = (await r.json()).csrf;
    }
    return r;
  };
  // Authenticated JSON call: returns { status, body }.
  ctx.api = async (method, p, body) => {
    const r = await ctx.raw(method, '/api' + p, body, { cookie: ctx.cookie, ...(method !== 'GET' ? { 'x-csrf-token': ctx.csrf } : {}) });
    let j = null;
    try { j = await r.json(); } catch { /* none */ }
    return { status: r.status, body: j };
  };
  ctx.webhook = (obj, sig) => {
    const body = JSON.stringify(obj);
    return fetch0(base + '/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig || 'sha256=' + crypto.createHmac('sha256', APP_SECRET).update(body).digest('hex') }, body });
  };
  ctx.message = (text, { mid, psid = '1000001', page = 'PAGE1', ts } = {}) => ({
    object: 'page', entry: [{ id: page, messaging: [{ sender: { id: psid }, recipient: { id: page }, timestamp: ts || clock.t, message: { mid: mid || 'm_' + crypto.randomUUID(), text } }] }],
  });
  ctx.texts = () => sent.filter((s) => s.body && s.body.message).map((s) => s.body.message.text);
  ctx.close = async () => { await new Promise((r) => app.server.close(r)); app.server.closeAllConnections && app.server.closeAllConnections(); await platform.stop(); platform.store.db.close(); };
  return ctx;
}
const fetch0 = globalThis.fetch;

// Graph builders
const node = (key, type, config = {}, x = 0, y = 0) => ({ key, type, config, x, y });
const edge = (source, handle, target) => ({ source, handle, target });
// start -> text
const simple = (text = 'hello', startConfig = {}) => ({
  nodes: [node('s', 'start', startConfig), node('t', 'text', { text })],
  edges: [edge('s', 'out', 't')],
});
async function makeActive(ctx, name, graph, extra = {}) {
  const c = await ctx.api('POST', '/flows', { name, ...graph });
  if (c.status !== 201) throw new Error('create failed ' + JSON.stringify(c.body));
  const id = c.body.flow.id;
  const a = await ctx.api('POST', `/flows/${id}/status`, { status: 'active' });
  if (a.status !== 200) throw new Error('activate failed ' + JSON.stringify(a.body));
  return id;
}
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

module.exports = { boot, node, edge, simple, makeActive, settle, tmpDb, ENV, APP_SECRET };
