'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { openDb, migrate } = require('../src/db');
const { hashPassword, verifyPassword, createLimiter } = require('../src/auth');
const { createCrypto } = require('../src/crypto');
const { boot, node, edge, simple, makeActive, tmpDb } = require('./helpers');

test('migrations: applied once, recorded with checksum, modification detected', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
  fs.writeFileSync(path.join(dir, '001_a.sql'), 'CREATE TABLE a (x INTEGER);');
  const db = openDb(':memory:', { migrationsDir: dir });
  assert.deepEqual(db.prepare('SELECT name FROM schema_migrations').all().map((r) => r.name), ['001_a.sql']);
  assert.deepEqual(migrate(db, dir), [], 'second run applies nothing');
  fs.writeFileSync(path.join(dir, '002_b.sql'), 'CREATE TABLE b (x INTEGER);');
  assert.deepEqual(migrate(db, dir), ['002_b.sql']);
  fs.writeFileSync(path.join(dir, '001_a.sql'), 'CREATE TABLE a (x INTEGER, y INTEGER);');
  assert.throws(() => migrate(db, dir), /migration_modified/);
});

test('migrations: a failing migration rolls back completely', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
  fs.writeFileSync(path.join(dir, '001_bad.sql'), 'CREATE TABLE ok1 (x); CREATE TABLE ok1 (x);');
  assert.throws(() => openDb(':memory:', { migrationsDir: dir }), /migration_failed/);
});

test('real schema creates all required tables', () => {
  const db = openDb(':memory:');
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  for (const t of ['users', 'sessions', 'settings', 'pages', 'flows', 'flow_nodes', 'flow_edges', 'flow_runs', 'run_events', 'inbound_log', 'error_logs', 'processed_events']) assert.ok(names.includes(t), t);
});

test('passwords: scrypt hash verifies, wrong password fails, hashes are salted', () => {
  const h1 = hashPassword('correct-horse-1'); const h2 = hashPassword('correct-horse-1');
  assert.notEqual(h1, h2);
  assert.ok(verifyPassword('correct-horse-1', h1));
  assert.ok(!verifyPassword('wrong', h1));
  assert.ok(!verifyPassword('x', 'garbage'));
});

test('crypto: AES-GCM round trip, tamper detection, wrong key fails', () => {
  const a = createCrypto({ encryptionKey: 'a'.repeat(64) }); const b = createCrypto({ encryptionKey: 'b'.repeat(64) });
  const blob = a.encrypt('PAGE-TOKEN');
  assert.ok(!blob.includes('PAGE-TOKEN'));
  assert.equal(a.decrypt(blob), 'PAGE-TOKEN');
  assert.throws(() => b.decrypt(blob));
  const parts = blob.split('.'); parts[2] = Buffer.from('tampered').toString('base64url');
  assert.throws(() => a.decrypt(parts.join('.')));
  assert.throws(() => createCrypto({ encryptionKey: 'short' }));
});

test('login limiter blocks after repeated failures within the window', () => {
  let t = 0; const l = createLimiter({ limit: 3, windowMs: 1000, now: () => t });
  l.fail('ip'); l.fail('ip'); assert.ok(!l.blocked('ip')); l.fail('ip'); assert.ok(l.blocked('ip'));
  t = 2000; assert.ok(!l.blocked('ip'));
});

test('auth: every API route requires a session; login, wrong password, logout', async () => {
  const c = await boot();
  for (const [m, p] of [['GET', '/api/flows'], ['GET', '/api/stats'], ['GET', '/api/settings'], ['GET', '/api/pages'], ['GET', '/api/runs'], ['GET', '/api/errors'], ['POST', '/api/flows'], ['GET', '/api/node-types']]) {
    const r = await c.raw(m, p, m === 'POST' ? {} : undefined);
    assert.equal(r.status, 401, `${m} ${p}`);
  }
  assert.equal((await c.login('nope-nope-nope')).status, 401);
  const ok = await c.login();
  assert.equal(ok.status, 200);
  const sc = ok.headers.get('set-cookie');
  assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Lax/);
  assert.equal((await c.api('GET', '/flows')).status, 200);
  assert.equal((await c.api('POST', '/auth/logout', {})).status, 200);
  assert.equal((await c.api('GET', '/flows')).status, 401, 'session is revoked server-side');
  await c.close();
});

test('CSRF: mutating requests without the token are rejected', async () => {
  const c = await boot(); await c.login();
  const r = await c.raw('POST', '/api/flows', { name: 'x' }, { cookie: c.cookie });
  assert.equal(r.status, 403);
  const bad = await c.raw('POST', '/api/flows', { name: 'x' }, { cookie: c.cookie, 'x-csrf-token': 'zzz' });
  assert.equal(bad.status, 403);
  assert.equal((await c.api('POST', '/flows', { name: 'x' })).status, 201);
  const form = await c.raw('POST', '/api/flows', undefined, { cookie: c.cookie, 'x-csrf-token': c.csrf, 'content-type': 'text/plain' });
  assert.equal(form.status, 415, 'non-JSON bodies are refused');
  await c.close();
});

test('login is rate limited after repeated failures', async () => {
  const c = await boot();
  for (let i = 0; i < 5; i++) assert.equal((await c.login('bad-password-x')).status, 401);
  assert.equal((await c.login('bad-password-x')).status, 429);
  assert.equal((await c.login()).status, 429, 'even the right password is blocked while limited');
  await c.close();
});

test('without ADMIN_PASSWORD the dashboard API answers 503 and the webhook still works', async () => {
  const c = await boot({ env: { ADMIN_PASSWORD: '' } });
  assert.equal((await c.raw('GET', '/api/flows')).status, 503);
  assert.equal((await c.webhook(c.message('hi'))).status, 200);
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(c.texts(), ['fixed fallback']);
  await c.close();
});

test('changing the password signs out other sessions and requires the current one', async () => {
  const c = await boot(); await c.login();
  const cookie1 = c.cookie, csrf1 = c.csrf;
  await c.login(); // second session
  assert.equal((await c.api('POST', '/account/password', { currentPassword: 'wrong', newPassword: 'another-long-pass' })).status, 403);
  assert.equal((await c.api('POST', '/account/password', { currentPassword: 'correct-horse-1', newPassword: 'short' })).status, 400);
  assert.equal((await c.api('POST', '/account/password', { currentPassword: 'correct-horse-1', newPassword: 'another-long-pass' })).status, 200);
  assert.equal((await c.api('GET', '/flows')).status, 200, 'current session survives');
  const old = await c.raw('GET', '/api/flows', undefined, { cookie: cookie1 });
  assert.equal(old.status, 401, 'other sessions are revoked'); void csrf1;
  assert.equal((await c.login('correct-horse-1')).status, 401);
  assert.equal((await c.login('another-long-pass')).status, 200);
  await c.close();
});

test('flows: create, read back identical structure, edit, duplicate, delete', async () => {
  const c = await boot(); await c.login();
  const g = { nodes: [node('s', 'start', {}, 10, 20), node('c', 'condition', { rules: [{ op: 'contains', value: 'مرحبا' }] }, 300, 20), node('a', 'text', { text: 'سطر 1\nسطر 2 😀' }, 600, 0)],
    edges: [edge('s', 'out', 'c'), edge('c', 'true', 'a')] };
  const cr = await c.api('POST', '/flows', { name: 'اختبار', ...g });
  assert.equal(cr.status, 201);
  const id = cr.body.flow.id;
  const got = (await c.api('GET', `/flows/${id}`)).body.flow;
  assert.equal(got.name, 'اختبار'); assert.equal(got.status, 'draft');
  assert.deepEqual(got.nodes.map((n) => [n.key, n.type, n.x, n.y]), [['s', 'start', 10, 20], ['c', 'condition', 300, 20], ['a', 'text', 600, 0]]);
  assert.equal(got.nodes[2].config.text, 'سطر 1\nسطر 2 😀');
  assert.deepEqual(got.edges.map((e) => [e.source, e.handle, e.target]), [['s', 'out', 'c'], ['c', 'true', 'a']]);
  // move a node + rename, version increments
  g.nodes[2].x = 700;
  const up = await c.api('PUT', `/flows/${id}`, { name: 'جديد', version: got.version, ...g });
  assert.equal(up.status, 200); assert.equal(up.body.flow.version, got.version + 1); assert.equal(up.body.flow.nodes[2].x, 700);
  // duplicate
  const d = await c.api('POST', `/flows/${id}/duplicate`, {});
  assert.equal(d.status, 201); assert.equal(d.body.flow.status, 'draft'); assert.equal(d.body.flow.nodes.length, 3); assert.notEqual(d.body.flow.id, id);
  // delete
  assert.equal((await c.api('DELETE', `/flows/${id}`)).status, 200);
  assert.equal((await c.api('GET', `/flows/${id}`)).status, 404);
  assert.equal(c.store.db.prepare('SELECT COUNT(*) c FROM flow_nodes WHERE flow_id = ?').get(id).c, 0, 'nodes cascade');
  await c.close();
});

test('flows: optimistic locking rejects a stale save', async () => {
  const c = await boot(); await c.login();
  const id = (await c.api('POST', '/flows', { name: 'a', ...simple() })).body.flow.id;
  const v = (await c.api('GET', `/flows/${id}`)).body.flow.version;
  assert.equal((await c.api('PUT', `/flows/${id}`, { version: v, ...simple('one') })).status, 200);
  const stale = await c.api('PUT', `/flows/${id}`, { version: v, ...simple('two') });
  assert.equal(stale.status, 409); assert.equal(stale.body.error, 'version_conflict');
  await c.close();
});

test('flows: input validation (names, structure, handles, types, sizes)', async () => {
  const c = await boot(); await c.login();
  const post = (b) => c.api('POST', '/flows', b);
  assert.equal((await post({ name: '' })).status, 400);
  assert.equal((await post({ name: 'x'.repeat(81) })).status, 400);
  assert.equal((await post({ name: 5 })).status, 400);
  const bad = async (g) => { const r = await post({ name: 'x', ...g }); assert.equal(r.status, 400, JSON.stringify(r.body)); return r.body.detail; };
  assert.equal(await bad({ nodes: [node('a b', 'start')], edges: [] }), 'bad_node');
  assert.equal(await bad({ nodes: [node('a', 'evil')], edges: [] }), 'bad_node');
  assert.equal(await bad({ nodes: [node('a', 'start'), node('a', 'text')], edges: [] }), 'duplicate_node');
  assert.equal(await bad({ nodes: [node('a', 'start')], edges: [edge('a', 'out', 'zz')] }), 'bad_edge');
  assert.equal(await bad({ nodes: [node('a', 'start')], edges: [edge('a', 'out', 'a')] }), 'bad_edge');
  assert.equal(await bad({ nodes: [node('a', 'start'), node('b', 'text')], edges: [edge('a', 'nope', 'b')] }), 'bad_handle');
  assert.equal(await bad({ nodes: [node('a', 'start'), node('b', 'text')], edges: [edge('b', 'out', 'a')] }), 'edge_into_start');
  assert.equal(await bad({ nodes: [node('a', 'start'), node('b', 'text'), node('c', 'text')], edges: [edge('a', 'out', 'b'), edge('a', 'out', 'c')] }), 'duplicate_output');
  assert.equal(await bad({ nodes: new Array(501).fill(0).map((_, i) => node('n' + i, 'end')), edges: [] }), 'too_large');
  assert.equal(await bad({ nodes: 'x', edges: [] }), 'graph_missing');
  // invalid / oversize JSON bodies
  const hdr = { cookie: c.cookie, 'x-csrf-token': c.csrf, 'content-type': 'application/json' };
  const badJson = await fetch(c.base + '/api/flows', { method: 'POST', headers: hdr, body: '{not json' });
  assert.equal(badJson.status, 400);
  const big = await fetch(c.base + '/api/flows', { method: 'POST', headers: hdr, body: JSON.stringify({ name: 'x', pad: 'a'.repeat(3 * 1024 * 1024) }) }).then((r) => r.status, () => 'closed');
  assert.ok(big === 413 || big === 'closed', 'oversize body refused: ' + big);
  await c.close();
});

test('flows: 500 nodes save/load fine', async () => {
  const c = await boot(); await c.login();
  const nodes = [node('s', 'start')]; const edges = [];
  for (let i = 0; i < 499; i++) { nodes.push(node('t' + i, 'text', { text: 'x' + i }, (i % 20) * 250, Math.floor(i / 20) * 120)); edges.push(edge(i === 0 ? 's' : 't' + (i - 1), 'out', 't' + i)); }
  const r = await c.api('POST', '/flows', { name: 'big', nodes, edges });
  assert.equal(r.status, 201);
  assert.equal((await c.api('GET', `/flows/${r.body.flow.id}`)).body.flow.nodes.length, 500);
  await c.close();
});

test('activation: invalid flows cannot be activated; valid ones can; invalid save pauses an active flow', async () => {
  const c = await boot(); await c.login();
  const bad = (await c.api('POST', '/flows', { name: 'bad', nodes: [node('s', 'start'), node('t', 'text', { text: '' })], edges: [edge('s', 'out', 't')] })).body.flow.id;
  const r = await c.api('POST', `/flows/${bad}/status`, { status: 'active' });
  assert.equal(r.status, 422); assert.equal(r.body.error, 'flow_invalid'); assert.ok(r.body.errors.some((e) => e.code === 'text_empty'));
  const id = await makeActive(c, 'good', simple());
  assert.equal(c.store.flows.get(id).status, 'active');
  const v = c.store.flows.get(id).version;
  const sv = await c.api('PUT', `/flows/${id}`, { version: v, ...simple('') });
  assert.equal(sv.body.paused, true); assert.equal(c.store.flows.get(id).status, 'paused');
  assert.equal((await c.api('POST', `/flows/${id}/status`, { status: 'bogus' })).status, 400);
  await c.close();
});

test('priority: reorder, default flow (single), overlap warning', async () => {
  const c = await boot(); await c.login();
  const a = await makeActive(c, 'A', simple('a')); const b = await makeActive(c, 'B', simple('b'));
  const act = await c.api('POST', `/flows/${(await c.api('POST', '/flows', { name: 'C', ...simple('c') })).body.flow.id}/status`, { status: 'active' });
  assert.ok(act.body.warnings.some((w) => w.code === 'overlaps_with'), 'two catch-all flows warn about overlap');
  const list = (await c.api('GET', '/flows')).body.flows;
  assert.deepEqual(list.map((f) => f.name), ['A', 'B', 'C']);
  const ids = list.map((f) => f.id).reverse();
  assert.equal((await c.api('POST', '/flows/reorder', { ids })).status, 200);
  assert.deepEqual((await c.api('GET', '/flows')).body.flows.map((f) => f.name), ['C', 'B', 'A']);
  assert.equal((await c.api('POST', '/flows/reorder', { ids: [a] })).status, 400);
  await c.api('POST', `/flows/${a}/default`, { value: true });
  await c.api('POST', `/flows/${b}/default`, { value: true });
  assert.deepEqual((await c.api('GET', '/flows')).body.flows.filter((f) => f.isDefault).map((f) => f.name), ['B']);
  await c.close();
});

test('settings API: validation and persistence', async () => {
  const c = await boot(); await c.login();
  assert.deepEqual((await c.api('GET', '/settings')).body, { autoReplyEnabled: true, fallbackReplyEnabled: true, fallbackReplyText: '' });
  assert.equal((await c.api('PUT', '/settings', { autoReplyEnabled: 'yes' })).status, 400);
  assert.equal((await c.api('PUT', '/settings', { fallbackReplyText: 'x'.repeat(2001) })).status, 400);
  const r = await c.api('PUT', '/settings', { autoReplyEnabled: false, fallbackReplyText: 'سلام' });
  assert.equal(r.body.autoReplyEnabled, false); assert.equal(r.body.fallbackReplyText, 'سلام');
  assert.equal((await c.api('PUT', '/settings', { evil: 1 })).status, 200); // unknown keys ignored
  assert.equal((await c.api('GET', '/settings')).body.autoReplyEnabled, false);
  await c.close();
});

test('test mode simulates (trace, branch, replies, delay skipped) and never calls Facebook', async () => {
  const c = await boot(); await c.login();
  const g = { nodes: [node('s', 'start'), node('c', 'condition', { rules: [{ op: 'contains', value: 'سعر' }] }), node('d', 'delay', { seconds: 600 }), node('a', 'text', { text: 'السعر 100' }), node('b', 'text', { text: 'لا' })],
    edges: [edge('s', 'out', 'c'), edge('c', 'true', 'd'), edge('d', 'out', 'a'), edge('c', 'false', 'b')] };
  const id = (await c.api('POST', '/flows', { name: 't', ...g })).body.flow.id;
  const r1 = (await c.api('POST', `/flows/${id}/test`, { text: 'ما السعر؟' })).body;
  assert.equal(r1.status, 'completed'); assert.deepEqual(r1.replies, ['السعر 100']);
  assert.deepEqual(r1.trace.map((t) => t.outcome), ['ok', 'branch:true', 'waiting', 'sent']);
  const r2 = (await c.api('POST', `/flows/${id}/test`, { text: 'مرحبا' })).body;
  assert.deepEqual(r2.replies, ['لا']); assert.ok(r2.trace.some((t) => t.outcome === 'branch:false'));
  // unsaved editor state can be tested too
  const r3 = (await c.api('POST', `/flows/${id}/test`, { text: 'x', ...simple('من المحرر') })).body;
  assert.deepEqual(r3.replies, ['من المحرر']);
  assert.equal(c.sent.length, 0, 'no Graph API call was made');
  assert.equal((await c.api('POST', `/flows/${id}/test`, { text: 5 })).status, 400);
  await c.close();
});

test('test-send to Facebook needs explicit confirmation and valid input', async () => {
  const c = await boot(); await c.login();
  const page = c.store.pages.connect({ fbPageId: 'P9', name: 'Page 9', tokenEnc: c.platform.crypto.encrypt('PAGE_TOKEN_9') });
  const u = `/pages/${page.id}/test-send`;
  assert.equal((await c.api('POST', u, { psid: '12345678', text: 'hi' })).status, 400);
  assert.equal((await c.api('POST', u, { psid: 'abc', text: 'hi', confirm: true })).status, 400);
  assert.equal((await c.api('POST', u, { psid: '12345678', text: '', confirm: true })).status, 400);
  assert.equal(c.sent.length, 0);
  assert.equal((await c.api('POST', u, { psid: '12345678', text: 'hi', confirm: true })).status, 200);
  assert.equal(c.sent.length, 1); assert.equal(c.sent[0].auth, 'Bearer PAGE_TOKEN_9');
  await c.close();
});

test('no secret ever appears in API responses or the static frontend', async () => {
  const c = await boot(); await c.login();
  const page = c.store.pages.connect({ fbPageId: 'P1', name: 'P', tokenEnc: c.platform.crypto.encrypt('SUPER_SECRET_PAGE_TOKEN') });
  const bodies = [];
  for (const p of ['/pages', '/settings', '/stats', '/flows', '/errors', '/runs', '/facebook/pending', '/auth/me']) bodies.push(JSON.stringify((await c.api('GET', p)).body));
  for (const f of ['index.html', 'styles.css', 'js/main.js', 'js/editor.js', 'js/api.js', 'js/i18n.js', 'js/dom.js']) bodies.push(await (await c.raw('GET', '/app/' + f)).text());
  const all = bodies.join('\n');
  for (const s of ['SUPER_SECRET_PAGE_TOKEN', 'ENV_TOKEN', 'app-secret-for-tests', 'correct-horse-1', c.env.ENCRYPTION_KEY, 'token_enc', 'password_hash']) assert.ok(!all.includes(s), `leaked: ${s}`);
  const pg = (await c.api('GET', '/pages')).body.pages[0];
  assert.equal(pg.hasToken, true); assert.ok(!('token' in pg) && !('tokenEnc' in pg)); void page;
  await c.close();
});

test('static frontend: served with CSP, no traversal, unknown paths 404', async () => {
  const c = await boot();
  const r = await c.raw('GET', '/app/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal((await c.raw('GET', '/app/js/main.js')).status, 200);
  assert.equal((await c.raw('GET', '/app/..%2f..%2fpackage.json')).status, 404);
  assert.equal((await c.raw('GET', '/app/../package.json')).status, 404);
  assert.equal((await c.raw('GET', '/app/nope.js')).status, 404);
  assert.equal((await c.raw('GET', '/')).status, 200, 'health check intact');
  await c.close();
});

test('data persists across a restart (file database)', async () => {
  const dbPath = tmpDb();
  let c = await boot({ dbPath }); await c.login();
  const id = (await c.api('POST', '/flows', { name: 'باقٍ', ...simple('persisted') })).body.flow.id;
  await c.api('PUT', '/settings', { autoReplyEnabled: false });
  await c.close();
  c = await boot({ dbPath });
  await c.login();
  const f = (await c.api('GET', `/flows/${id}`)).body.flow;
  assert.equal(f.name, 'باقٍ'); assert.equal(f.nodes.find((n) => n.type === 'text').config.text, 'persisted');
  assert.equal((await c.api('GET', '/settings')).body.autoReplyEnabled, false);
  await c.close();
});
