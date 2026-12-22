'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { runFlow } = require('../src/flow/engine');
const { normalizeConfig, startMatches } = require('../src/flow/nodes');
const { normalize, matchRule, evaluateCondition } = require('../src/flow/text');
const { validateFlow } = require('../src/flow/validate');

const n = (key, type, c) => ({ key, type, config: normalizeConfig(type, c) });
const e = (source, handle, target) => ({ source, handle, target });
const svc = (extra = {}) => { const out = { sent: [], actions: [] }; out.services = { sendText: async (t) => out.sent.push(t), action: async (a) => out.actions.push(a), random: () => 0.5, ...extra }; return out; };

test('text normalisation: case, Arabic diacritics/alef/tatweel, Latin accents', () => {
  assert.equal(normalize('  مَرْحَبًا  '), 'مرحبا');
  assert.equal(normalize('أهلاً'), normalize('اهلا'));
  assert.equal(normalize('كـــتاب'), 'كتاب');
  assert.equal(normalize('Bonjour ÉTÉ'), 'bonjour ete');
  assert.equal(normalize(null), '');
});

test('condition operators', () => {
  const m = (op, value, text) => matchRule({ op, value }, text);
  assert.ok(m('contains', 'سعر', 'ما هو السعر؟'));
  assert.ok(!m('contains', 'سعر', 'مرحبا'));
  assert.ok(m('equals', 'مرحبا', ' مَرحبا '));
  assert.ok(!m('equals', 'مرحبا', 'مرحبا بك'));
  assert.ok(m('starts_with', 'bon', 'Bonjour'));
  assert.ok(m('ends_with', 'merci', 'Un grand MERCI'));
  assert.ok(m('contains_any', 'سعر, ثمن\nprix', 'quel est le prix ?'));
  assert.ok(!m('contains_any', 'سعر, ثمن', 'hello'));
  assert.ok(m('contains_all', 'سعر, منتج', 'سعر هذا المنتج'));
  assert.ok(!m('contains_all', 'سعر, منتج', 'سعر فقط'));
  assert.ok(!m('contains', '', 'anything'), 'empty value never matches');
  assert.ok(!m('nope', 'x', 'x'), 'unknown operator never matches');
});

test('condition combine all/any; multiple rules', () => {
  const rules = [{ op: 'contains', value: 'a' }, { op: 'contains', value: 'b' }];
  assert.ok(evaluateCondition({ combine: 'all', rules }, 'ab'));
  assert.ok(!evaluateCondition({ combine: 'all', rules }, 'a'));
  assert.ok(evaluateCondition({ combine: 'any', rules }, 'a'));
  assert.ok(!evaluateCondition({ combine: 'any', rules: [] }, 'a'));
});

test('start -> text -> end executes in order and completes', async () => {
  const s = svc();
  const flow = { nodes: [n('s', 'start'), n('t', 'text', { text: 'hi' }), n('x', 'end')], edges: [e('s', 'out', 't'), e('t', 'out', 'x')] };
  const r = await runFlow(flow, { state: { text: 'q' }, services: s.services });
  assert.equal(r.status, 'completed');
  assert.deepEqual(s.sent, ['hi']);
  assert.deepEqual(r.trace.map((x) => x.node), ['s', 't', 'x']);
});

test('condition picks the true / false path', async () => {
  const flow = { nodes: [n('s', 'start'), n('c', 'condition', { rules: [{ op: 'contains', value: 'مرحبا' }] }), n('a', 'text', { text: 'A' }), n('b', 'text', { text: 'B' })],
    edges: [e('s', 'out', 'c'), e('c', 'true', 'a'), e('c', 'false', 'b')] };
  const t1 = svc(); const r1 = await runFlow(flow, { state: { text: 'مرحبا بك' }, services: t1.services });
  assert.deepEqual(t1.sent, ['A']);
  assert.ok(r1.trace.some((x) => x.outcome === 'branch:true'));
  const t2 = svc(); await runFlow(flow, { state: { text: 'شكرا' }, services: t2.services });
  assert.deepEqual(t2.sent, ['B']);
});

test('unconnected output ends the run (completed), no crash', async () => {
  const flow = { nodes: [n('s', 'start'), n('c', 'condition', { rules: [{ op: 'contains', value: 'x' }] })], edges: [e('s', 'out', 'c')] };
  const t = svc(); const r = await runFlow(flow, { state: { text: 'y' }, services: t.services });
  assert.equal(r.status, 'completed'); assert.deepEqual(t.sent, []);
});

test('delay returns waiting with the next node (does not block)', async () => {
  const flow = { nodes: [n('s', 'start'), n('d', 'delay', { seconds: 30 }), n('t', 'text', { text: 'later' })], edges: [e('s', 'out', 'd'), e('d', 'out', 't')] };
  const t = svc(); const r = await runFlow(flow, { state: { text: '' }, services: t.services });
  assert.equal(r.status, 'waiting'); assert.equal(r.resumeNode, 't'); assert.equal(r.waitMs, 30000); assert.deepEqual(t.sent, []);
  const r2 = await runFlow(flow, { startAt: 't', stepsUsed: r.steps, state: { text: '' }, services: t.services });
  assert.equal(r2.status, 'completed'); assert.deepEqual(t.sent, ['later']);
});

test('skipWaits (test mode) continues through delays', async () => {
  const flow = { nodes: [n('s', 'start'), n('d', 'delay', { seconds: 30 }), n('t', 'text', { text: 'x' })], edges: [e('s', 'out', 'd'), e('d', 'out', 't')] };
  const t = svc(); const r = await runFlow(flow, { state: { text: '' }, services: t.services, skipWaits: true });
  assert.equal(r.status, 'completed'); assert.deepEqual(t.sent, ['x']);
});

test('random honours weights (deterministic rng) and ignores zero-weight branches', async () => {
  const flow = { nodes: [n('s', 'start'), n('r', 'random', { branches: [{ id: 'b1', weight: 30 }, { id: 'b2', weight: 0 }, { id: 'b3', weight: 70 }] }), n('a', 'text', { text: 'A' }), n('b', 'text', { text: 'B' }), n('c', 'text', { text: 'C' })],
    edges: [e('s', 'out', 'r'), e('r', 'b1', 'a'), e('r', 'b2', 'b'), e('r', 'b3', 'c')] };
  const pick = async (v) => { const t = svc({ random: () => v }); await runFlow(flow, { state: { text: '' }, services: t.services }); return t.sent[0]; };
  assert.equal(await pick(0.0), 'A');
  assert.equal(await pick(0.29), 'A');
  assert.equal(await pick(0.31), 'C');
  assert.equal(await pick(0.99), 'C');
});

test('action node calls the supported Messenger sender action', async () => {
  const flow = { nodes: [n('s', 'start'), n('a', 'action', { action: 'typing_on' })], edges: [e('s', 'out', 'a')] };
  const t = svc(); await runFlow(flow, { state: { text: '' }, services: t.services });
  assert.deepEqual(t.actions, ['typing_on']);
  assert.equal(normalizeConfig('action', { action: 'rm -rf' }).action, 'typing_on', 'unknown actions are coerced');
});

test('infinite loops stop at the step limit', async () => {
  const flow = { nodes: [n('s', 'start'), n('a', 'action', {}), n('b', 'action', {})], edges: [e('s', 'out', 'a'), e('a', 'out', 'b'), e('b', 'out', 'a')] };
  const t = svc(); const r = await runFlow(flow, { state: { text: '' }, services: t.services });
  assert.equal(r.status, 'failed'); assert.equal(r.error, 'step_limit');
});

test('send errors fail the run with the error code and stop', async () => {
  const flow = { nodes: [n('s', 'start'), n('t', 'text', { text: 'a' }), n('u', 'text', { text: 'b' })], edges: [e('s', 'out', 't'), e('t', 'out', 'u')] };
  const t = svc({ sendText: async () => { const x = new Error('send_failed'); x.code = 'send_failed'; throw x; } });
  const r = await runFlow(flow, { state: { text: '' }, services: t.services });
  assert.equal(r.status, 'failed'); assert.equal(r.error, 'send_failed'); assert.equal(r.trace.length, 2);
});

test('start trigger filter', () => {
  const f = (mode, value) => normalizeConfig('start', { filter: { mode, value } });
  assert.ok(startMatches(f('any', ''), 'whatever'));
  assert.ok(startMatches(f('contains_any', 'سعر, prix'), 'quel prix'));
  assert.ok(!startMatches(f('contains_any', 'سعر'), 'مرحبا'));
  assert.ok(startMatches(f('starts_with', 'مرحبا'), 'مرحبا بكم'));
  assert.ok(startMatches(f('equals', 'hi'), 'HI'));
});

test('config normalisation clamps and cleans untrusted input', () => {
  assert.equal(normalizeConfig('text', { text: 5 }).text, '');
  assert.equal(normalizeConfig('delay', { seconds: 'abc' }).seconds, 5);
  assert.equal(normalizeConfig('condition', { rules: new Array(99).fill({ op: 'x', value: 1 }) }).rules.length, 20);
  assert.equal(normalizeConfig('condition', { rules: [{ op: 'x', value: 1 }] }).rules[0].op, 'contains');
  const r = normalizeConfig('random', { branches: [{ id: 'b1', weight: 5 }, { id: 'b1', weight: 9 }, { id: '../x', weight: 1 }, { id: 'b2', weight: 99999 }] });
  assert.deepEqual(r.branches, [{ id: 'b1', weight: 5 }, { id: 'b2', weight: 1000 }]);
  assert.throws(() => normalizeConfig('nope', {}), /unknown_node_type/);
});

test('validateFlow: errors vs warnings', () => {
  const ok = { nodes: [n('s', 'start'), n('t', 'text', { text: 'x' })], edges: [e('s', 'out', 't')] };
  assert.equal(validateFlow(ok).ok, true);
  assert.ok(validateFlow({ nodes: [n('t', 'text', { text: 'x' })], edges: [] }).errors.some((x) => x.code === 'no_start'));
  assert.ok(validateFlow({ nodes: [n('s', 'start'), n('s2', 'start')], edges: [] }).errors.some((x) => x.code === 'multiple_starts'));
  assert.ok(validateFlow({ nodes: [n('s', 'start'), n('t', 'text', { text: '' })], edges: [e('s', 'out', 't')] }).errors.some((x) => x.code === 'text_empty'));
  assert.ok(validateFlow({ nodes: [n('s', 'start')], edges: [] }).errors.some((x) => x.code === 'flow_empty'));
  const cyc = { nodes: [n('s', 'start'), n('a', 'action'), n('b', 'action')], edges: [e('s', 'out', 'a'), e('a', 'out', 'b'), e('b', 'out', 'a')] };
  assert.ok(validateFlow(cyc).errors.some((x) => x.code === 'cycle'));
  const loose = { nodes: [n('s', 'start'), n('t', 'text', { text: 'x' }), n('u', 'text', { text: 'y' })], edges: [e('s', 'out', 't')] };
  const v = validateFlow(loose);
  assert.ok(v.ok && v.warnings.some((x) => x.code === 'node_unreachable' && x.node === 'u'));
  const cond = { nodes: [n('s', 'start'), n('c', 'condition', { rules: [{ op: 'contains', value: 'a' }] }), n('t', 'text', { text: 'x' })], edges: [e('s', 'out', 'c'), e('c', 'true', 't')] };
  assert.ok(validateFlow(cond).warnings.some((x) => x.code === 'output_unconnected' && x.handle === 'false'));
  assert.ok(validateFlow({ nodes: [n('s', 'start'), n('d', 'delay', { seconds: 999999 })], edges: [e('s', 'out', 'd')] }).errors.some((x) => x.code === 'delay_out_of_range'));
});
