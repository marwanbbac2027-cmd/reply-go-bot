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
    sleep: async () => {}, // no real retry delays in tests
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

test('a transient failure is retried internally; logs never contain message text or tokens', async () => {
  // Meta already got a 200, so it will not redeliver: the retry must happen in-process.
  let n = 0;
  const s = await start({ fetch: async () => (++n === 1 ? { ok: false, status: 500 } : { ok: true, status: 200 }) });
  await post(s.base, evt('m3'));
  await wait();
  assert.equal(s.calls.length, 2); // 1 failure + 1 successful retry
  assert.deepEqual(s.logs.map((l) => l.event).filter((e) => e !== 'ignored'), ['send_retry', 'replied']);
  const all = JSON.stringify(s.logs);
  assert.ok(!all.includes('hi"') && !all.includes('TOKEN') && !all.includes('U1'));
  await s.close();
});

test('non-page object returns 404', async () => {
  const s = await start();
  assert.equal((await post(s.base, { object: 'user', entry: [] })).status, 404);
  await s.close();
});

// ---- AUTO_REPLY_TEXT, consecutive messages, own-message guard ----
const { resolveReplyText, DEFAULT_REPLY_TEXT } = require('../src/reply-text');

async function startWith(config) {
  const calls = [];
  const logs = [];
  const app = createApp({ ...cfg, ...config }, {
    fetch: async (u, o) => { calls.push({ url: u, opts: o }); return { ok: true, status: 200 }; },
    log: (e) => logs.push(e),
    sleep: async () => {},
  });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return { base, calls, logs, close: () => new Promise((r) => app.server.close(r)) };
}

test('resolveReplyText: env value, default, whitespace, too long', () => {
  assert.deepEqual(resolveReplyText('  مرحبا  '), { text: 'مرحبا', source: 'env' });
  assert.equal(resolveReplyText(undefined).text, DEFAULT_REPLY_TEXT);
  assert.equal(resolveReplyText('   ').source, 'default');
  assert.equal(resolveReplyText('x'.repeat(2001)).source, 'default_too_long');
  assert.equal(resolveReplyText('x'.repeat(2000)).source, 'env');
});

test('uses the configured reply text for every message', async () => {
  const s = await startWith({ replyText: 'ردّي المخصص' });
  await post(s.base, evt('c1'));
  await post(s.base, evt('c2'));
  await wait();
  assert.equal(s.calls.length, 2);
  for (const c of s.calls) assert.equal(JSON.parse(c.opts.body).message.text, 'ردّي المخصص');
  await s.close();
});

test('falls back to the default reply when none is configured', async () => {
  const s = await startWith({});
  await post(s.base, evt('d1'));
  await wait();
  assert.equal(JSON.parse(s.calls[0].opts.body).message.text, DEFAULT_REPLY_TEXT);
  await s.close();
});

test('consecutive distinct messages from the same user each get their own reply', async () => {
  const s = await start();
  for (const mid of ['s1', 's2', 's3']) {
    assert.equal((await post(s.base, evt(mid, { message: { mid, text: 'مرحبا' } }))).status, 200);
  }
  await wait();
  assert.equal(s.calls.length, 3);
  const texts = s.calls.map((c) => JSON.parse(c.opts.body).message.text);
  assert.deepEqual(new Set(texts), new Set([REPLY_TEXT]));
  await s.close();
});

test('several messages in one webhook delivery are each answered once', async () => {
  const s = await start();
  const mk = (mid) => ({ sender: { id: 'U1' }, timestamp: Date.now(), message: { mid, text: 'x' } });
  await post(s.base, { object: 'page', entry: [{ id: 'PAGE', messaging: [mk('b1'), mk('b2'), mk('b2')] }] });
  await wait();
  assert.equal(s.calls.length, 2); // b1, b2; the repeated b2 is a duplicate
  await s.close();
});

test('echoes and messages from the Page itself are ignored (no reply loop)', async () => {
  const s = await start();
  await post(s.base, { object: 'page', entry: [{ id: 'PAGE', messaging: [
    { sender: { id: 'PAGE' }, recipient: { id: 'U1' }, timestamp: Date.now(), message: { mid: 'o1', text: 'x' } },
    { sender: { id: 'U1' }, recipient: { id: 'U1' }, timestamp: Date.now(), message: { mid: 'o2', text: 'x' } },
    { sender: { id: 'PAGE' }, recipient: { id: 'U1' }, message: { mid: 'o3', is_echo: true, text: 'x' } },
  ] }] });
  await wait();
  assert.equal(s.calls.length, 0);
  await s.close();
});

test('a valid message still gets a reply when entry.id is present', async () => {
  const s = await start();
  await post(s.base, { object: 'page', entry: [{ id: 'PAGE', messaging: [
    { sender: { id: 'U1' }, recipient: { id: 'PAGE' }, timestamp: Date.now(), message: { mid: 'v1', text: 'x' } },
  ] }] });
  await wait();
  assert.equal(s.calls.length, 1);
  await s.close();
});

test('signature check is still enforced with a custom reply text', async () => {
  const s = await startWith({ replyText: 'مخصص' });
  assert.equal((await post(s.base, evt('z1'), 'sha256=' + 'b'.repeat(64))).status, 403);
  assert.equal((await post(s.base, evt('z1'), '')).status, 403);
  await wait();
  assert.equal(s.calls.length, 0);
  await s.close();
});
