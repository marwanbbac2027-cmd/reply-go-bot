'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { boot, node, edge, simple, makeActive, settle, tmpDb } = require('./helpers');

const HOUR = 3600_000;
const err = (status, code) => async () => ({ ok: false, status, json: async () => ({ error: { code, message: 'SECRET MESSAGE TEXT', fbtrace_id: 'x' } }) });
const dumpDb = (c) => {
  const out = [];
  for (const { name } of c.store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) out.push(JSON.stringify(c.store.db.prepare(`SELECT * FROM "${name}"`).all()));
  return out.join('\n');
};

test('webhook -> active flow replies through the Send API with the env token', async () => {
  const c = await boot(); await c.login();
  await makeActive(c, 'f', simple('أهلاً بك'));
  assert.equal((await c.webhook(c.message('مرحبا'))).status, 200);
  await settle();
  assert.deepEqual(c.texts(), ['أهلاً بك']);
  assert.equal(c.sent[0].body.recipient.id, '1000001');
  assert.equal(c.sent[0].auth, 'Bearer ENV_TOKEN');
  assert.equal(c.store.runs.list()[0].status, 'completed');
  await c.close();
});

test('condition chooses the path from the real incoming text', async () => {
  const c = await boot(); await c.login();
  await makeActive(c, 'f', { nodes: [node('s', 'start'), node('c', 'condition', { rules: [{ op: 'contains', value: 'السعر' }] }), node('a', 'text', { text: '100 دج' }), node('b', 'text', { text: 'كيف أساعدك؟' })],
    edges: [edge('s', 'out', 'c'), edge('c', 'true', 'a'), edge('c', 'false', 'b')] });
  await c.webhook(c.message('ما هو السعر؟')); await c.webhook(c.message('مرحبا', { psid: '2000002' })); await settle();
  assert.deepEqual(c.texts(), ['100 دج', 'كيف أساعدك؟']);
  await c.close();
});

test('several flows: highest priority matching flow runs, only one; reorder changes the winner', async () => {
  const c = await boot(); await c.login();
  const a = await makeActive(c, 'A', simple('from A'));
  const b = await makeActive(c, 'B', simple('from B'));
  await c.webhook(c.message('x')); await settle();
  assert.deepEqual(c.texts(), ['from A']);
  await c.api('POST', '/flows/reorder', { ids: [b, a] });
  await c.webhook(c.message('y')); await settle();
  assert.deepEqual(c.texts(), ['from A', 'from B']);
  await c.close();
});

test('trigger filters select among flows; default flow is only the last resort', async () => {
  const c = await boot(); await c.login();
  await makeActive(c, 'price', simple('price flow', { filter: { mode: 'contains_any', value: 'سعر, prix' } }));
  const def = await makeActive(c, 'default', simple('default flow'));
  await c.api('POST', `/flows/${def}/default`, { value: true });
  await makeActive(c, 'hello', simple('hello flow', { filter: { mode: 'contains_any', value: 'مرحبا' } }));
  for (const t of ['quel prix ?', 'مرحبا', 'شيء آخر']) await c.webhook(c.message(t));
  await settle(150);
  assert.deepEqual(c.texts().sort(), ['default flow', 'hello flow', 'price flow']);
  await c.close();
});

test('no matching flow -> fixed fallback reply; fallback can be disabled; draft/paused flows never run', async () => {
  const c = await boot(); await c.login();
  const id = (await c.api('POST', '/flows', { name: 'draft', ...simple('should not send') })).body.flow.id;
  await c.webhook(c.message('a')); await settle();
  assert.deepEqual(c.texts(), ['fixed fallback']);
  assert.equal(c.store.runs.list().length, 0);
  await c.api('PUT', '/settings', { fallbackReplyText: 'نص مخصص' });
  await c.webhook(c.message('b')); await settle();
  assert.equal(c.texts().pop(), 'نص مخصص');
  await c.api('PUT', '/settings', { fallbackReplyEnabled: false });
  const n = c.sent.length;
  await c.webhook(c.message('c')); await settle();
  assert.equal(c.sent.length, n);
  void id;
  await c.close();
});

test('auto-reply OFF sends nothing at all (flows and fallback) and is logged', async () => {
  const c = await boot(); await c.login();
  await makeActive(c, 'f', simple('x'));
  await c.api('PUT', '/settings', { autoReplyEnabled: false });
  await c.webhook(c.message('hi')); await settle();
  assert.equal(c.sent.length, 0);
  assert.equal(c.store.stats().inbound24h.auto_reply_off, 1);
  await c.api('PUT', '/settings', { autoReplyEnabled: true });
  await c.webhook(c.message('hi again')); await settle();
  assert.equal(c.sent.length, 1);
  await c.close();
});

test('duplicate delivery of the same message id runs the flow once', async () => {
  const c = await boot(); await c.login();
  await makeActive(c, 'f', simple('once'));
  const m = c.message('hi', { mid: 'm_dup' });
  await c.webhook(m); await c.webhook(m); await c.webhook(m); await settle();
  assert.deepEqual(c.texts(), ['once']);
  assert.equal(c.store.runs.list().length, 1);
  await c.close();
});

test('duplicate protection survives a restart', async () => {
  const dbPath = tmpDb();
  let c = await boot({ dbPath }); await c.login();
  await makeActive(c, 'f', simple('once'));
  const m = c.message('hi', { mid: 'm_restart' });
  await c.webhook(m); await settle();
  await c.close();
  c = await boot({ dbPath });
  await c.webhook(m); await settle();
  assert.equal(c.sent.length, 0, 'redelivery after restart is ignored');
  await c.close();
});

test('echoes, own-page messages and out-of-window events never start flows', async () => {
  const c = await boot(); await c.login();
  await makeActive(c, 'f', simple('x'));
  await c.webhook({ object: 'page', entry: [{ id: 'PAGE1', messaging: [{ sender: { id: 'PAGE1' }, recipient: { id: '1' }, timestamp: c.clock.t, message: { mid: 'e1', text: 'echo', is_echo: true } }] }] });
  await c.webhook({ object: 'page', entry: [{ id: 'PAGE1', messaging: [{ sender: { id: 'PAGE1' }, recipient: { id: '1' }, timestamp: c.clock.t, message: { mid: 'e2', text: 'own' } }] }] });
  await c.webhook(c.message('old', { ts: c.clock.t - 25 * HOUR }));
  await settle();
  assert.equal(c.sent.length, 0); assert.equal(c.store.runs.list().length, 0);
  await c.close();
});

test('Delay: the webhook is not blocked, the run waits in the DB, then resumes when due', async () => {
  const c = await boot(); await c.login();
  await makeActive(c, 'f', { nodes: [node('s', 'start'), node('t1', 'text', { text: 'الآن' }), node('d', 'delay', { seconds: 60 }), node('t2', 'text', { text: 'بعد دقيقة' })],
    edges: [edge('s', 'out', 't1'), edge('t1', 'out', 'd'), edge('d', 'out', 't2')] });
  const r = await c.webhook(c.message('hi')); assert.equal(r.status, 200); await settle();
  assert.deepEqual(c.texts(), ['الآن']);
  let run = c.store.runs.list()[0];
  assert.equal(run.status, 'waiting'); assert.equal(run.currentNode, 't2'); assert.equal(run.resumeAt, c.clock.t + 60_000);
  await c.platform.runner.tick(); assert.deepEqual(c.texts(), ['الآن'], 'not due yet');
  c.clock.t += 59_000; await c.platform.runner.tick(); assert.equal(c.texts().length, 1);
  c.clock.t += 2_000; await c.platform.runner.tick();
  assert.deepEqual(c.texts(), ['الآن', 'بعد دقيقة']);
  run = c.store.runs.list()[0];
  assert.equal(run.status, 'completed');
  assert.equal(c.store.runs.get(run.id).ctx_enc, null, 'context erased when the run ends');
  await c.platform.runner.tick(); assert.equal(c.texts().length, 2, 'never resumed twice');
  assert.ok(c.store.runs.events(run.id).some((e) => e.outcome === 'resumed'));
  await c.close();
});

test('Delay survives a service restart (state is in the database)', async () => {
  const dbPath = tmpDb();
  let c = await boot({ dbPath }); await c.login();
  await makeActive(c, 'f', { nodes: [node('s', 'start'), node('d', 'delay', { seconds: 120 }), node('t', 'text', { text: 'resumed after restart' })], edges: [edge('s', 'out', 'd'), edge('d', 'out', 't')] });
  await c.webhook(c.message('hi')); await settle();
  assert.equal(c.sent.length, 0);
  const clockT = c.clock.t;
  await c.close();
  c = await boot({ dbPath, clock: { t: clockT + 130_000 } });
  c.platform.runner.start(); await c.platform.runner.tick();
  assert.deepEqual(c.texts(), ['resumed after restart']);
  assert.equal(c.store.runs.list()[0].status, 'completed');
  await c.close();
});

test('a resumed run past the 24h messaging window is failed, not sent', async () => {
  const c = await boot(); await c.login();
  await makeActive(c, 'f', { nodes: [node('s', 'start'), node('d', 'delay', { seconds: 60 }), node('t', 'text', { text: 'late' })], edges: [edge('s', 'out', 'd'), edge('d', 'out', 't')] });
  await c.webhook(c.message('hi')); await settle();
  c.clock.t += 25 * HOUR; await c.platform.runner.tick();
  assert.equal(c.sent.length, 0);
  const run = c.store.runs.list()[0]; assert.equal(run.status, 'failed'); assert.equal(run.error, 'outside_24h_window');
  await c.close();
});

test('runs interrupted by a crash are failed on startup (at-most-once, no duplicate sends)', async () => {
  const c = await boot(); await c.login();
  const id = await makeActive(c, 'f', simple('x'));
  const flow = c.store.flows.get(id);
  const rid = c.store.runs.create({ flow, pageId: null, eventKey: 'k1', ctxEnc: c.platform.crypto.encrypt('{}') });
  c.platform.runner.start(); await c.platform.runner.stop();
  const run = c.store.runs.get(rid);
  assert.equal(run.status, 'failed'); assert.equal(run.error, 'interrupted'); assert.equal(run.ctx_enc, null);
  await c.close();
});

test('Graph errors: permanent 4xx fails the run once (no retry) with Meta codes, no content in logs', async () => {
  const c = await boot({ graph: err(400, 190) }); await c.login();
  await makeActive(c, 'f', { nodes: [node('s', 'start'), node('a', 'text', { text: 'first' }), node('b', 'text', { text: 'second' })], edges: [edge('s', 'out', 'a'), edge('a', 'out', 'b')] });
  await c.webhook(c.message('سر الرسالة')); await settle();
  assert.equal(c.sent.length, 1, 'no retry on a permanent error, flow stopped');
  const run = c.store.runs.list()[0];
  assert.equal(run.status, 'failed'); assert.equal(run.error, 'send_failed');
  const e = c.store.errors.list()[0];
  assert.equal(e.code, 'send_failed');
  assert.ok(!JSON.stringify([c.logs, c.store.errors.list(), c.store.runs.events(run.id)]).includes('SECRET MESSAGE TEXT'), 'Meta error text is never stored');
  assert.ok(c.store.runs.events(run.id).some((x) => x.detail && x.detail.includes('190')));
  await c.close();
});

test('Graph errors: 5xx is retried up to 3 attempts then fails', async () => {
  const c = await boot({ graph: err(503, 2) }); await c.login();
  await makeActive(c, 'f', simple('x'));
  await c.webhook(c.message('hi')); await settle();
  assert.equal(c.sent.length, 3);
  assert.equal(c.store.runs.list()[0].status, 'failed');
  await c.close();
});

test('a transient failure followed by success completes the run', async () => {
  let n = 0;
  const c = await boot({ graph: async () => (++n === 1 ? { ok: false, status: 500, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({}) }) }); await c.login();
  await makeActive(c, 'f', simple('x'));
  await c.webhook(c.message('hi')); await settle();
  assert.equal(c.sent.length, 2); assert.equal(c.store.runs.list()[0].status, 'completed');
  await c.close();
});

test('Action node sends a Messenger sender action; Random honours the rng', async () => {
  const c = await boot({ random: () => 0.9 }); await c.login();
  await makeActive(c, 'f', { nodes: [node('s', 'start'), node('a', 'action', { action: 'typing_on' }), node('r', 'random', { branches: [{ id: 'b1', weight: 50 }, { id: 'b2', weight: 50 }] }), node('x', 'text', { text: 'X' }), node('y', 'text', { text: 'Y' })],
    edges: [edge('s', 'out', 'a'), edge('a', 'out', 'r'), edge('r', 'b1', 'x'), edge('r', 'b2', 'y')] });
  await c.webhook(c.message('hi')); await settle();
  assert.equal(c.sent[0].body.sender_action, 'typing_on');
  assert.deepEqual(c.texts(), ['Y']);
  await c.close();
});

test('page-scoped flows only run for their page and use that page token', async () => {
  const c = await boot(); await c.login();
  const pa = c.store.pages.connect({ fbPageId: 'PA', name: 'A', tokenEnc: c.platform.crypto.encrypt('TOKEN_A') });
  c.store.pages.connect({ fbPageId: 'PB', name: 'B', tokenEnc: c.platform.crypto.encrypt('TOKEN_B') });
  const id = await makeActive(c, 'only A', simple('A only'));
  assert.equal((await c.api('PUT', `/flows/${id}/page`, { pageId: pa.id })).status, 200);
  await c.webhook(c.message('hi', { page: 'PA' })); await c.webhook(c.message('hi', { page: 'PB', psid: '3000003' })); await settle();
  assert.deepEqual(c.sent.map((s) => [s.body.message.text, s.auth]), [['A only', 'Bearer TOKEN_A'], ['fixed fallback', 'Bearer TOKEN_B']]);
  assert.equal((await c.api('PUT', `/flows/${id}/page`, { pageId: 9999 })).status, 400);
  await c.close();
});

test('privacy: no message text, PSID or message id is stored; waiting context is encrypted', async () => {
  const c = await boot(); await c.login();
  await makeActive(c, 'f', { nodes: [node('s', 'start'), node('c', 'condition', { rules: [{ op: 'contains', value: 'zzz' }] }), node('d', 'delay', { seconds: 30 }), node('t', 'text', { text: 'ok' })],
    edges: [edge('s', 'out', 'c'), edge('c', 'false', 'd'), edge('d', 'out', 't')] });
  await c.webhook(c.message('رقم بطاقتي 4111-SECRETTEXT', { psid: '987654321', mid: 'm_UNIQUEMID' })); await settle();
  let dump = dumpDb(c);
  for (const s of ['SECRETTEXT', '987654321', 'm_UNIQUEMID', 'بطاقتي']) assert.ok(!dump.includes(s), `waiting state leaks ${s}`);
  assert.ok(c.store.db.prepare("SELECT ctx_enc FROM flow_runs WHERE status='waiting'").get().ctx_enc.startsWith('v1.'));
  c.clock.t += 31_000; await c.platform.runner.tick();
  dump = dumpDb(c);
  for (const s of ['SECRETTEXT', '987654321', 'm_UNIQUEMID']) assert.ok(!dump.includes(s), `finished state leaks ${s}`);
  assert.ok(!JSON.stringify(c.logs).match(/SECRETTEXT|987654321/), 'logs are content free');
  await c.close();
});

test('page tokens are stored encrypted, never in plaintext', async () => {
  const c = await boot(); await c.login();
  c.store.pages.connect({ fbPageId: 'PX', name: 'X', tokenEnc: c.platform.crypto.encrypt('PLAIN_PAGE_TOKEN') });
  assert.ok(!dumpDb(c).includes('PLAIN_PAGE_TOKEN'));
  assert.equal(c.platform.runner.tokenFor(c.store.pages.byFbId('PX')), 'PLAIN_PAGE_TOKEN');
  await c.close();
});

test('stats and logs reflect real activity', async () => {
  const c = await boot(); await c.login();
  await makeActive(c, 'f', simple('x'));
  await c.webhook(c.message('a')); await settle();
  const s = (await c.api('GET', '/stats')).body;
  assert.equal(s.inboundTotal24h, 1); assert.equal(s.runs24h.completed, 1); assert.equal(s.flows.active, 1); assert.ok(s.lastInboundAt);
  const runs = (await c.api('GET', '/runs')).body.runs; assert.equal(runs.length, 1);
  const ev = (await c.api('GET', `/runs/${runs[0].id}/events`)).body.events; assert.deepEqual(ev.map((e) => e.outcome), ['ok', 'sent']);
  assert.equal((await c.api('GET', '/runs/99999/events')).status, 404);
  await c.close();
});

test('Facebook OAuth (mocked Graph): login URL, state check, page list, encrypted connect, disconnect', async () => {
  const graph = async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/oauth/access_token')) return { ok: true, status: 200, json: async () => ({ access_token: u.searchParams.get('fb_exchange_token') ? 'LONG_USER' : 'SHORT_USER' }) };
    if (u.pathname.endsWith('/me/accounts')) return { ok: true, status: 200, json: async () => ({ data: [{ id: '111', name: 'Mon Magasin', access_token: 'PAGE_TOKEN_111' }, { id: '222', name: 'متجر', access_token: 'PAGE_TOKEN_222' }] }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const c = await boot({ graph, env: { FB_APP_ID: 'APPID', FB_REDIRECT_URI: 'https://x.test/api/facebook/callback' } }); await c.login();
  const auth = { cookie: c.cookie };
  const lg = await c.raw('GET', '/api/facebook/login', undefined, auth);
  assert.equal(lg.status, 302);
  const loc = new URL(lg.headers.get('location'));
  assert.equal(loc.host, 'www.facebook.com'); assert.equal(loc.searchParams.get('client_id'), 'APPID');
  assert.match(loc.searchParams.get('scope'), /pages_messaging/);
  assert.ok(!loc.toString().includes('app-secret-for-tests'));
  const state = loc.searchParams.get('state');
  assert.equal((await c.raw('GET', '/api/facebook/login')).status, 401, 'login redirect needs a dashboard session');
  const bad = await c.raw('GET', '/api/facebook/callback?code=abc&state=forged', undefined, auth);
  assert.match(bad.headers.get('location'), /oauth=bad_state/);
  const den = await c.raw('GET', '/api/facebook/callback?error=access_denied', undefined, auth);
  assert.match(den.headers.get('location'), /oauth=denied/);
  const ok = await c.raw('GET', `/api/facebook/callback?code=abc&state=${state}`, undefined, auth);
  assert.match(ok.headers.get('location'), /oauth=ok/);
  assert.match((await c.raw('GET', `/api/facebook/callback?code=abc&state=${state}`, undefined, auth)).headers.get('location'), /bad_state/, 'state is single-use');
  const pend = (await c.api('GET', '/facebook/pending')).body;
  assert.deepEqual(pend.pages, [{ id: '111', name: 'Mon Magasin' }, { id: '222', name: 'متجر' }]);
  assert.ok(!JSON.stringify(pend).includes('PAGE_TOKEN'));
  assert.equal((await c.api('POST', '/facebook/connect', { fbPageId: '999' })).status, 404);
  const conn = await c.api('POST', '/facebook/connect', { fbPageId: '222' });
  assert.equal(conn.status, 200); assert.equal(conn.body.page.hasToken, true);
  assert.ok(!dumpDb(c).includes('PAGE_TOKEN_222') && !dumpDb(c).includes('PAGE_TOKEN_111'));
  const pageId = conn.body.page.id;
  await c.webhook(c.message('hi', { page: '222' })); await settle();
  assert.equal(c.sent.filter((s) => s.body).pop().auth, 'Bearer PAGE_TOKEN_222', 'connected page token is used for replies');
  assert.equal((await c.api('DELETE', `/pages/${pageId}`)).status, 200);
  assert.equal(c.store.pages.byId(pageId).token_enc, null); assert.equal(c.store.pages.byId(pageId).status, 'disconnected');
  await c.close();
});

test('Facebook login is refused when OAuth is not configured', async () => {
  const c = await boot(); await c.login();
  assert.equal((await c.api('GET', '/facebook/login')).status, 409);
  assert.equal((await c.api('GET', '/pages')).body.facebook.configured, false);
  await c.close();
});
