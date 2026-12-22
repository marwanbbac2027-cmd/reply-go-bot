'use strict';
// Node type registry. To add a node type, add one entry here: `normalize` coerces
// raw (untrusted) config into a clean shape, `check` returns problem codes,
// `handles` lists output handles, `run` executes it. Nothing else needs to change
// in the engine/API; the editor reads GET /api/node-types.
const { OPS, matchRule, evaluateCondition, parseList } = require('./text');

const MAX_TEXT = 2000;
const MAX_VALUE = 500;
const MAX_RULES = 20;
const MAX_DELAY_S = 23 * 3600; // stays inside Messenger's 24 h window
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const oneOf = (v, list, d) => (list.includes(v) ? v : d);
const int = (v, d) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : d);

const START_FILTERS = ['any', 'contains_any', 'contains_all', 'starts_with', 'equals'];
const ACTIONS = { typing_on: 'typing_on', mark_seen: 'mark_seen' }; // Messenger sender actions

const NODE_TYPES = {
  start: {
    inputs: false,
    handles: () => ['out'],
    defaults: () => ({ event: 'message', filter: { mode: 'any', value: '' } }),
    normalize(raw = {}) {
      const f = raw.filter || {};
      return {
        event: 'message',
        filter: { mode: oneOf(f.mode, START_FILTERS, 'any'), value: str(f.value, MAX_VALUE) },
      };
    },
    check(c) {
      const e = [];
      if (c.filter.mode !== 'any' && !c.filter.value.trim()) e.push('start_filter_empty');
      return e;
    },
    async run() {
      return { handle: 'out' };
    },
  },
  text: {
    inputs: true,
    handles: () => ['out'],
    defaults: () => ({ text: '' }),
    normalize: (raw = {}) => ({ text: str(raw.text, MAX_TEXT + 1) }),
    check(c) {
      const e = [];
      if (!c.text.trim()) e.push('text_empty');
      if ([...c.text].length > MAX_TEXT) e.push('text_too_long');
      return e;
    },
    async run(node, state, svc) {
      await svc.sendText(node.config.text);
      return { handle: 'out' };
    },
  },
  condition: {
    inputs: true,
    handles: () => ['true', 'false'],
    defaults: () => ({ combine: 'all', rules: [{ op: 'contains', value: '' }] }),
    normalize(raw = {}) {
      const rules = Array.isArray(raw.rules) ? raw.rules.slice(0, MAX_RULES) : [];
      return {
        combine: oneOf(raw.combine, ['all', 'any'], 'all'),
        rules: rules.map((r) => ({ op: oneOf(r && r.op, OPS, 'contains'), value: str(r && r.value, MAX_VALUE) })),
      };
    },
    check(c) {
      const e = [];
      if (!c.rules.length) e.push('condition_no_rules');
      else if (c.rules.some((r) => (['contains_any', 'contains_all'].includes(r.op) ? !parseList(r.value).length : !r.value.trim()))) {
        e.push('condition_rule_empty');
      }
      return e;
    },
    async run(node, state) {
      const ok = evaluateCondition(node.config, state.text);
      return { handle: ok ? 'true' : 'false', detail: ok ? 'true' : 'false' };
    },
  },
  delay: {
    inputs: true,
    handles: () => ['out'],
    defaults: () => ({ seconds: 5 }),
    normalize: (raw = {}) => ({ seconds: int(raw.seconds, 5) }),
    check: (c) => (c.seconds >= 1 && c.seconds <= MAX_DELAY_S ? [] : ['delay_out_of_range']),
    async run(node) {
      return { handle: 'out', waitMs: node.config.seconds * 1000, detail: `${node.config.seconds}s` };
    },
  },
  random: {
    inputs: true,
    handles: (c) => c.branches.map((b) => b.id),
    defaults: () => ({ branches: [{ id: 'b1', weight: 50 }, { id: 'b2', weight: 50 }] }),
    normalize(raw = {}) {
      const seen = new Set();
      const branches = [];
      for (const b of (Array.isArray(raw.branches) ? raw.branches : []).slice(0, 6)) {
        const id = b && /^b\d{1,2}$/.test(b.id) && !seen.has(b.id) ? b.id : null;
        if (!id) continue;
        seen.add(id);
        branches.push({ id, weight: Math.min(1000, Math.max(0, int(b.weight, 0))) });
      }
      return { branches };
    },
    check(c) {
      const e = [];
      if (c.branches.length < 2) e.push('random_min_branches');
      if (c.branches.reduce((a, b) => a + b.weight, 0) <= 0) e.push('random_zero_weights');
      return e;
    },
    async run(node, state, svc) {
      const bs = node.config.branches;
      const total = bs.reduce((a, b) => a + b.weight, 0);
      let r = svc.random() * total;
      let pick = bs[bs.length - 1];
      for (const b of bs) {
        if (b.weight > 0 && r < b.weight) { pick = b; break; }
        r -= b.weight;
      }
      return { handle: pick.id, detail: pick.id };
    },
  },
  action: {
    inputs: true,
    handles: () => ['out'],
    defaults: () => ({ action: 'typing_on' }),
    normalize: (raw = {}) => ({ action: oneOf(raw.action, Object.keys(ACTIONS), 'typing_on') }),
    check: () => [],
    async run(node, state, svc) {
      await svc.action(ACTIONS[node.config.action]);
      return { handle: 'out', detail: node.config.action };
    },
  },
  end: {
    inputs: true,
    handles: () => [],
    defaults: () => ({}),
    normalize: () => ({}),
    check: () => [],
    async run() {
      return { end: true };
    },
  },
};

// Cleans a node's config for its type (throws on unknown type).
function normalizeConfig(type, raw) {
  const def = NODE_TYPES[type];
  if (!def) throw new Error('unknown_node_type');
  return def.normalize(raw && typeof raw === 'object' ? raw : {});
}

// Public description for the editor (no functions).
function describeTypes() {
  return Object.entries(NODE_TYPES).map(([type, d]) => ({
    type,
    inputs: d.inputs,
    handles: d.handles(d.defaults()),
    defaults: d.defaults(),
  }));
}

// Start-node trigger check used to choose between several active flows.
function startMatches(startConfig, text) {
  const f = startConfig && startConfig.filter;
  if (!f || f.mode === 'any') return true;
  const op = f.mode;
  return matchRule({ op, value: f.value }, text);
}

module.exports = { NODE_TYPES, normalizeConfig, describeTypes, startMatches, MAX_TEXT, MAX_DELAY_S, ACTIONS };
