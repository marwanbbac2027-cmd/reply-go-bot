'use strict';
// Pure flow executor: no database, no network. Side effects go through `services`.
const { NODE_TYPES } = require('./nodes');

const MAX_STEPS = 50; // per run, across delays: stops infinite loops
const MAX_SENDS = 10; // messages per run

class FlowError extends Error {
  constructor(code, extra = {}) {
    super(code);
    this.code = code;
    Object.assign(this, extra);
  }
}

// flow: { nodes:[{key,type,config}], edges:[{source,handle,target}] }
// opts: { startAt, state:{text}, services, stepsUsed, maxSteps, onStep, skipWaits }
// Returns { status:'completed'|'waiting'|'failed', trace, steps, error?, resumeNode?, waitMs? }
async function runFlow(flow, opts) {
  const nodes = new Map(flow.nodes.map((n) => [n.key, n]));
  const edges = new Map(flow.edges.map((e) => [`${e.source}|${e.handle}`, e.target]));
  const maxSteps = opts.maxSteps || MAX_STEPS;
  const trace = [];
  let steps = opts.stepsUsed || 0;
  let key = opts.startAt;
  if (!key) {
    const s = flow.nodes.find((n) => n.type === 'start');
    if (!s) return { status: 'failed', error: 'no_start', trace, steps };
    key = s.key;
  }
  const fail = (error, node, extra = {}) => {
    const item = { node: node && node.key, type: node && node.type, outcome: 'error', detail: error, ...extra };
    trace.push(item);
    if (opts.onStep) opts.onStep(item);
    return { status: 'failed', error, trace, steps };
  };

  for (;;) {
    const node = nodes.get(key);
    if (!node) return fail('node_missing', { key, type: '?' });
    if (steps >= maxSteps) return fail('step_limit', node);
    steps += 1;
    const def = NODE_TYPES[node.type];
    if (!def) return fail('unknown_type', node);
    let r;
    try {
      r = await def.run(node, opts.state, opts.services);
    } catch (e) {
      return fail(e.code || e.message || 'node_error', node, e.meta || {});
    }
    const item = { node: node.key, type: node.type, outcome: r.end ? 'end' : 'ok', detail: r.detail };
    if (r.handle && node.type === 'condition') item.outcome = `branch:${r.handle}`;
    if (r.handle && node.type === 'random') item.outcome = `branch:${r.handle}`;
    if (node.type === 'text') item.outcome = 'sent';
    if (r.waitMs) item.outcome = 'waiting';
    trace.push(item);
    if (opts.onStep) opts.onStep(item);
    if (r.end) return { status: 'completed', trace, steps };
    const next = edges.get(`${node.key}|${r.handle}`);
    if (r.waitMs && !opts.skipWaits) {
      if (!next) return { status: 'completed', trace, steps };
      return { status: 'waiting', resumeNode: next, waitMs: r.waitMs, trace, steps };
    }
    if (!next) return { status: 'completed', trace, steps };
    key = next;
  }
}

module.exports = { runFlow, FlowError, MAX_STEPS, MAX_SENDS };
