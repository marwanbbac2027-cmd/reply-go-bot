'use strict';
// Send API retries, error classification, timeout, logging safety and shutdown.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { createApp, SEND_TIMEOUT_MS, MAX_ATTEMPTS, RETRY_BASE_MS } = require('../src/app');

const cfg = { verifyToken: 'vt', appSecret: 'secret', pageAccessToken: 'TOKEN-SECRET' };

async function start({ fetch, config = {} } = {}) {
  const calls = [];
  const logs = [];
  const delays = [];
  const impl = fetch || (async () => ({ ok: true, status: 200 }));
  const app = createApp({ ...cfg, ...config }, {
    fetch: async (u, o) => { calls.push({ url: u, opts: o }); return impl(u, o); },
    log: (e) => logs.push(e),
    sleep: async (ms) => { delays.push(ms); },
  });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return { app, base, calls, logs, delays, close: () => new Promise((r) => app.server.close(r)) };
}

const sign = (body) => 'sha256=' + crypto.createHmac('sha256', 'secret').update(body).digest('hex');
const post = (base, obj) => {
  const body = JSON.stringify(obj);
  return fetch(base + '/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(body) }, body });
};
const evt = (mid) => ({ object: 'page', entry: [{ id: 'PAGE', messaging: [{ sender: { id: 'USER-PSID' }, recipient: { id: 'PAGE' }, timestamp: Date.now(), message: { mid, text: 'نص الرسالة السرّي' } }] }] });
// Wait until a condition holds (no fixed sleeps).
async function until(cond, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 5));
  }
}
const finalEvents = (s) => s.logs.filter((l) => ['replied', 'send_failed'].includes(l.event));
const httpRes = (status, body) => ({ ok: false, status, json: async () => body });

test('constants: 10 s timeout, 3 attempts, 500 ms base delay', () => {
  assert.equal(SEND_TIMEOUT_MS, 10000);
  assert.equal(MAX_ATTEMPTS, 3);
  assert.equal(RETRY_BASE_MS, 500);
});

test('every Graph request carries an abort signal (timeout) and the token only in a header', async () => {
  const s = await start();
  await post(s.base, evt('t0'));
  await until(() => finalEvents(s).length === 1);
  assert.ok(s.calls[0].opts.signal instanceof AbortSignal);
  assert.ok(!s.calls[0].url.includes('TOKEN-SECRET'));
  await s.close();
});

test('transient HTTP 503 twice then success: 3 attempts with 500/1000 ms backoff', async () => {
  let n = 0;
  const s = await start({ fetch: async () => (++n <= 2 ? httpRes(503, { error: { code: 2 } }) : { ok: true, status: 200 }) });
  await post(s.base, evt('r1'));
  await until(() => finalEvents(s).length === 1);
  assert.equal(s.calls.length, 3);
  assert.deepEqual(s.delays, [500, 1000]);
  assert.deepEqual(s.logs.filter((l) => l.event === 'send_retry').map((l) => [l.attempt, l.status, l.code]), [[1, 503, 2], [2, 503, 2]]);
  assert.deepEqual(finalEvents(s), [{ event: 'replied', attempts: 3 }]);
  await s.close();
});

test('HTTP 429 is treated as transient and retried', async () => {
  let n = 0;
  const s = await start({ fetch: async () => (++n === 1 ? httpRes(429, { error: { code: 4 } }) : { ok: true, status: 200 }) });
  await post(s.base, evt('r2'));
  await until(() => finalEvents(s).length === 1);
  assert.equal(s.calls.length, 2);
  assert.equal(finalEvents(s)[0].event, 'replied');
  await s.close();
});

test('persistent transient failure stops at the maximum: exactly 3 attempts, then send_failed', async () => {
  const s = await start({ fetch: async () => httpRes(500, {}) });
  await post(s.base, evt('r3'));
  await until(() => finalEvents(s).length === 1);
  assert.equal(s.calls.length, 3);
  assert.deepEqual(s.delays, [500, 1000]);
  const f = finalEvents(s)[0];
  assert.deepEqual([f.event, f.error, f.transient, f.attempts, f.status], ['send_failed', 'send_api_http_500', true, 3, 500]);
  await s.close();
});

test('network failure is retried; success afterwards is logged as replied', async () => {
  let n = 0;
  const s = await start({ fetch: async () => { if (++n === 1) throw new TypeError('fetch failed'); return { ok: true, status: 200 }; } });
  await post(s.base, evt('n1'));
  await until(() => finalEvents(s).length === 1);
  assert.equal(s.calls.length, 2);
  assert.equal(s.logs.find((l) => l.event === 'send_retry').error, 'send_api_network_error');
  assert.equal(finalEvents(s)[0].event, 'replied');
  await s.close();
});

test('persistent network failure ends in send_failed after 3 attempts', async () => {
  const s = await start({ fetch: async () => { throw new TypeError('fetch failed'); } });
  await post(s.base, evt('n2'));
  await until(() => finalEvents(s).length === 1);
  assert.equal(s.calls.length, 3);
  const f = finalEvents(s)[0];
  assert.deepEqual([f.event, f.error, f.transient, f.attempts], ['send_failed', 'send_api_network_error', true, 3]);
  await s.close();
});

test('permanent error (400, token expired) is NOT retried; code and subcode are logged, message text is not', async () => {
  const body = { error: { message: 'Error validating access token: SECRET-DETAIL', code: 190, error_subcode: 463, fbtrace_id: 'x' } };
  const s = await start({ fetch: async () => httpRes(400, body) });
  await post(s.base, evt('p1'));
  await until(() => finalEvents(s).length === 1);
  assert.equal(s.calls.length, 1);
  assert.equal(s.delays.length, 0);
  const f = finalEvents(s)[0];
  assert.deepEqual([f.event, f.status, f.code, f.subcode, f.transient, f.attempts], ['send_failed', 400, 190, 463, false, 1]);
  const all = JSON.stringify(s.logs);
  for (const secret of ['SECRET-DETAIL', 'TOKEN-SECRET', 'USER-PSID', 'نص الرسالة', 'fbtrace']) assert.ok(!all.includes(secret), secret);
  await s.close();
});

test('permanent 401/403 are not retried even without a readable error body', async () => {
  for (const status of [401, 403]) {
    const s = await start({ fetch: async () => ({ ok: false, status, json: async () => { throw new Error('not json'); } }) });
    await post(s.base, evt(`p-${status}`));
    await until(() => finalEvents(s).length === 1);
    assert.equal(s.calls.length, 1);
    const f = finalEvents(s)[0];
    assert.deepEqual([f.status, f.code, f.subcode, f.transient], [status, undefined, undefined, false]);
    await s.close();
  }
});

test('timeout: a hanging Graph request is aborted, classified as timeout and retried up to the maximum', async () => {
  const hang = (_u, o) => new Promise((_resolve, reject) => o.signal.addEventListener('abort', () => reject(o.signal.reason)));
  const s = await start({ fetch: hang, config: { sendTimeoutMs: 20 } });
  await post(s.base, evt('to1'));
  await until(() => finalEvents(s).length === 1);
  assert.equal(s.calls.length, 3);
  assert.ok(s.logs.filter((l) => l.event === 'send_retry').every((l) => l.error === 'send_api_timeout'));
  const f = finalEvents(s)[0];
  assert.deepEqual([f.event, f.error, f.transient], ['send_failed', 'send_api_timeout', true]);
  await s.close();
});

test('a failed event does not block later events in the same delivery', async () => {
  let first = true;
  const s = await start({ fetch: async () => { if (first) { first = false; return httpRes(400, { error: { code: 100 } }); } return { ok: true, status: 200 }; } });
  const mk = (mid) => ({ sender: { id: 'U' }, recipient: { id: 'PAGE' }, timestamp: Date.now(), message: { mid, text: 'x' } });
  await post(s.base, { object: 'page', entry: [{ id: 'PAGE', messaging: [mk('a1'), mk('a2')] }] });
  await until(() => finalEvents(s).length === 2);
  assert.deepEqual(finalEvents(s).map((l) => l.event), ['send_failed', 'replied']);
  await s.close();
});

test('shutdown: in-flight reply finishes first; new deliveries get 503; clean result', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const s = await start({ fetch: async () => { await gate; return { ok: true, status: 200 }; } });
  await post(s.base, evt('sd1'));
  await until(() => s.calls.length === 1); // reply is now in flight
  let settled = false;
  const down = s.app.shutdown({ graceMs: 2000 }).then((r) => { settled = true; return r; });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(settled, false); // waiting for the in-flight reply
  release();
  assert.deepEqual(await down, { pending: 0 });
  assert.ok(s.logs.some((l) => l.event === 'replied'));
  assert.ok(s.logs.some((l) => l.event === 'shutdown_complete' && l.pending === 0));
  assert.equal(s.app.server.listening, false);
});

test('shutdown: a delivery arriving after shutdown began is refused and never processed', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const s = await start({ fetch: async () => { await gate; return { ok: true, status: 200 }; } });
  await post(s.base, evt('sd2'));
  await until(() => s.calls.length === 1);
  const down = s.app.shutdown({ graceMs: 2000 });
  // The listening socket is closed, so a new request cannot reach the app at all.
  await assert.rejects(() => post(s.base, evt('sd3')));
  release();
  await down;
  assert.equal(s.calls.length, 1); // sd3 was never processed
});

test('shutdown: when the grace period expires the stuck event is reported as pending', async () => {
  const s = await start({ fetch: () => new Promise(() => {}) }); // never resolves
  await post(s.base, evt('sd4'));
  await until(() => s.calls.length === 1);
  const r = await s.app.shutdown({ graceMs: 50 });
  assert.deepEqual(r, { pending: 1 });
  assert.ok(s.logs.some((l) => l.event === 'shutdown_forced' && l.pending === 1));
});

test('SIGTERM: the real process stops cleanly (exit code 0) and logs the shutdown', async () => {
  const port = await new Promise((resolve) => {
    const srv = net.createServer().listen(0, () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { PATH: process.env.PATH, PORT: String(port), VERIFY_TOKEN: 'v', APP_SECRET: 's', PAGE_ACCESS_TOKEN: 'p', DB_PATH: ':memory:' },
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  await until(() => out.includes('"listening"'), 5000);
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  child.kill('SIGTERM');
  const result = await Promise.race([exited, new Promise((_r, rej) => setTimeout(() => rej(new Error('did not exit')), 8000))]);
  assert.deepEqual(result, { code: 0, signal: null });
  assert.ok(out.includes('shutdown_start') && out.includes('shutdown_complete'), out);
});
