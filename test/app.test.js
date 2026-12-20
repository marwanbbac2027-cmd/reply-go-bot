'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { createApp, REPLY_TEXT } = require('../src/app');

const cfg = { verifyToken: 'vt', appSecret: 'secret', pageAccessToken: 'TOKEN' };

async function start(deps = {}) {
  const calls = [];
  const logs = [];
  const impl = deps.fetch || (async () => ({ ok: true, status: 200 }));
  const app = createApp(cfg, {
    fetch: async (u, o) => { calls.push({ url: u, opts: o }); return impl(u, o); },
    log: (e) => logs.push(e),
    now: deps.now,
  });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return { base, calls, logs, close: () => new Promise((r) => app.server.close(r)) };
}

const sign = (body) => 'sha256=' + crypto.createHmac('sha256', 'secret').update(body).digest('hex');
const post = (base, obj, sig) => {
  const body = JSON.stringify(obj);
  return fetch(base + '/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig === undefined ? sign(body) : sig }, body });
};
const wait = () => new Promise((r) => setTimeout(r, 50));
const evt = (mid, extra = {}) => ({ object: 'page', entry: [{ messaging: [{ sender: { id: 'U1' }, timestamp: Date.now(), message: { mid, text: 'hi' }, ...extra }] }] });

test('GET handshake returns challenge with the right token', async () => {
  const s = await start();
  const ok = await fetch(`${s.base}/webhook?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=123`);
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '123');
  const bad = await fetch(`${s.base}/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=123`);
  assert.equal(bad.status, 403);
  await s.close();
});

test('rejects missing or wrong signature, sends nothing', async () => {
  const s = await start();
  assert.equal((await post(s.base, evt('m1'), 'sha256=' + 'a'.repeat(64))).status, 403);
  assert.equal((await post(s.base, evt('m1'), '')).status, 403);
  await wait();
  assert.equal(s.calls.length, 0);
  await s.close();
});

test('replies once with the fixed text; duplicate mid is not answered twice', async () => {
  const s = await start();
  assert.equal((await post(s.base, evt('m2'))).status, 200);
  assert.equal((await post(s.base, evt('m2'))).status, 200);
  await wait();
  assert.equal(s.calls.length, 1);
  const sent = JSON.parse(s.calls[0].opts.body);
  assert.equal(sent.message.text, REPLY_TEXT);
  assert.equal(sent.recipient.id, 'U1');
  assert.equal(sent.messaging_type, 'RESPONSE');
  assert.ok(!s.calls[0].url.includes('TOKEN'), 'token must not be in the URL');
  await s.close();
});

test('ignores echoes, postbacks and receipts', async () => {
  const s = await start();
  await post(s.base, { object: 'page', entry: [{ messaging: [
    { sender: { id: 'P' }, message: { mid: 'e1', is_echo: true } },
    { sender: { id: 'U1' }, postback: { payload: 'x' } },
    { sender: { id: 'U1' }, delivery: { mids: ['a'] } },
  ] }] });
  await wait();
  assert.equal(s.calls.length, 0);
  await s.close();
});

test('skips messages older than the 24h window', async () => {
  const s = await start();
  await post(s.base, evt('old', { timestamp: Date.now() - 25 * 3600 * 1000 }));
  await wait();
  assert.equal(s.calls.length, 0);
  await s.close();
});

test('logs never contain message text or tokens; failed send can be retried', async () => {
  let n = 0;
  const s = await start({ fetch: async () => (++n === 1 ? { ok: false, status: 500 } : { ok: true, status: 200 }) });
  await post(s.base, evt('m3'));
  await wait();
  await post(s.base, evt('m3'));
  await wait();
  assert.equal(s.calls.length, 2);
  const all = JSON.stringify(s.logs);
  assert.ok(!all.includes('hi"') && !all.includes('TOKEN') && !all.includes('U1'));
  await s.close();
});

test('non-page object returns 404', async () => {
  const s = await start();
  assert.equal((await post(s.base, { object: 'user', entry: [] })).status, 404);
  await s.close();
});
