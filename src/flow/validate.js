'use strict';
const { NODE_TYPES } = require('./nodes');

// Structure of a flow: nodes [{key,type,config}], edges [{key,source,handle,target}].
// Returns { errors, warnings } of { code, node?, handle? }. Errors block activation.
function validateFlow(flow) {
  const errors = [];
  const warnings = [];
  const nodes = new Map(flow.nodes.map((n) => [n.key, n]));
  const starts = flow.nodes.filter((n) => n.type === 'start');
  if (starts.length === 0) errors.push({ code: 'no_start' });
  if (starts.length > 1) for (const s of starts) errors.push({ code: 'multiple_starts', node: s.key });

  for (const n of flow.nodes) {
    const def = NODE_TYPES[n.type];
    if (!def) { errors.push({ code: 'unknown_type', node: n.key }); continue; }
    for (const code of def.check(n.config)) errors.push({ code, node: n.key });
  }

  const out = new Map(); // "key|handle" -> target
  const adj = new Map();
  for (const e of flow.edges) {
    out.set(`${e.source}|${e.handle}`, e.target);
    if (!adj.has(e.source)) adj.set(e.source, []);
    adj.get(e.source).push(e.target);
  }

  // Reachability + cycles from the (single) start.
  const start = starts.length === 1 ? starts[0].key : null;
  const reach = new Set();
  if (start) {
    const color = new Map(); // 1 = visiting, 2 = done
    let cyclic = false;
    const dfs = (k) => {
      color.set(k, 1);
      reach.add(k);
      for (const t of adj.get(k) || []) {
        if (!nodes.has(t)) continue;
        if (color.get(t) === 1) cyclic = true;
        else if (!color.has(t)) dfs(t);
      }
      color.set(k, 2);
    };
    dfs(start);
    if (cyclic) errors.push({ code: 'cycle' });
    if (!(adj.get(start) || []).length) errors.push({ code: 'flow_empty', node: start });
  }

  for (const n of flow.nodes) {
    if (start && !reach.has(n.key)) warnings.push({ code: 'node_unreachable', node: n.key });
    const def = NODE_TYPES[n.type];
    if (!def || (start && !reach.has(n.key))) continue;
    for (const h of def.handles(n.config)) {
      if (!out.has(`${n.key}|${h}`)) {
        // An unconnected output simply ends the flow: flagged so it is a conscious choice.
        if (!(n.type === 'start' && !(adj.get(n.key) || []).length)) warnings.push({ code: 'output_unconnected', node: n.key, handle: h });
      }
    }
  }
  return { errors, warnings, ok: errors.length === 0 };
}

module.exports = { validateFlow };
