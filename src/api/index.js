'use strict';
const { normalizeConfig, describeTypes, NODE_TYPES } = require('../flow/nodes');
const { validateFlow } = require('../flow/validate');
const { runFlow } = require('../flow/engine');
const { serveStatic } = require('./static');

const KEY_RE = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_NODES = 500;
const MAX_EDGES = 1000;
const MAX_JSON = 2 * 1024 * 1024;
const STATUSES = ['draft', 'active', 'paused'];

class ApiError extends Error {
  constructor(status, code, extra) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const cleanName = (v) => {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > 80) throw new ApiError(400, 'invalid_name');
  return v.trim();
};

// Validates STRUCTURE only (types, keys, handles, sizes); content problems are reported by validateFlow.
function parseGraph(body) {
  if (!Array.isArray(body.nodes) || !Array.isArray(body.edges)) throw new ApiError(400, 'invalid_flow', { detail: 'graph_missing' });
  if (body.nodes.length > MAX_NODES || body.edges.length > MAX_EDGES) throw new ApiError(400, 'invalid_flow', { detail: 'too_large' });
  const nodes = [];
  const byKey = new Map();
  for (const n of body.nodes) {
    if (!isObj(n) || !KEY_RE.test(n.key || '') || !NODE_TYPES[n.type]) throw new ApiError(400, 'invalid_flow', { detail: 'bad_node' });
    if (byKey.has(n.key)) throw new ApiError(400, 'invalid_flow', { detail: 'duplicate_node' });
    const clamp = (v) => (Number.isFinite(Number(v)) ? Math.max(-100000, Math.min(100000, Number(v))) : 0);
    const node = { key: n.key, type: n.type, label: typeof n.label === 'string' ? n.label.slice(0, 60) : '', config: normalizeConfig(n.type, n.config), x: clamp(n.x), y: clamp(n.y) };
    byKey.set(n.key, node);
    nodes.push(node);
  }
  const edges = [];
  const used = new Set();
  for (const e of body.edges) {
    if (!isObj(e)) throw new ApiError(400, 'invalid_flow', { detail: 'bad_edge' });
    const src = byKey.get(e.source);
    const dst = byKey.get(e.target);
    const handle = typeof e.handle === 'string' ? e.handle : 'out';
    if (!src || !dst || src === dst) throw new ApiError(400, 'invalid_flow', { detail: 'bad_edge' });
    if (!NODE_TYPES[dst.type].inputs) throw new ApiError(400, 'invalid_flow', { detail: 'edge_into_start' });
    if (!NODE_TYPES[src.type].handles(src.config).includes(handle)) throw new ApiError(400, 'invalid_flow', { detail: 'bad_handle' });
    const slot = `${src.key}|${handle}`;
    if (used.has(slot)) throw new ApiError(400, 'invalid_flow', { detail: 'duplicate_output' });
    used.add(slot);
    edges.push({ key: `${src.key}:${handle}`, source: src.key, handle, target: dst.key });
  }
  return { nodes, edges };
}

const defaultGraph = () => ({
  nodes: [{ key: 'start', type: 'start', label: '', config: normalizeConfig('start', {}), x: 80, y: 120 }],
  edges: [],
});

function createApi({ store, auth, runner, facebook, messenger, crypto: c, bootstrapStatus, now = Date.now }) {
  function readJson(req, max = MAX_JSON) {
    return new Promise((resolve, reject) => {
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return reject(new ApiError(415, 'json_required'));
      const chunks = [];
      let size = 0;
      req.on('data', (d) => {
        size += d.length;
        if (size > max) { reject(new ApiError(413, 'too_large')); req.destroy(); return; }
        chunks.push(d);
      });
      req.on('end', () => {
        try {
          const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          if (!isObj(v)) throw new Error();
          resolve(v);
        } catch { reject(new ApiError(400, 'invalid_json')); }
      });
      req.on('error', reject);
    });
  }

  const flowView = (f) => ({ id: f.id, name: f.name, status: f.status, priority: f.priority, isDefault: f.isDefault, pageId: f.pageId, version: f.version, updatedAt: f.updatedAt, createdAt: f.createdAt });
  const withGraph = (f) => ({ ...flowView(f), nodes: f.nodes, edges: f.edges });

  function activationWarnings(flow) {
    const startOf = (f) => f.nodes.find((n) => n.type === 'start');
    const mineAny = startOf(flow).config.filter.mode === 'any';
    return store.flows.list()
      .filter((o) => o.status === 'active' && o.id !== flow.id && (o.pageId === flow.pageId || o.pageId == null || flow.pageId == null))
      .map((o) => store.flows.get(o.id))
      .filter((o) => mineAny && startOf(o).config.filter.mode === 'any')
      .map((o) => ({ code: 'overlaps_with', flowId: o.id, name: o.name, priority: o.priority }));
  }

  // Simulation: nothing is sent to Facebook.
  async function simulate(graph, text) {
    const replies = [];
    const actions = [];
    const start = graph.nodes.find((n) => n.type === 'start');
    const res = await runFlow(graph, {
      state: { text },
      skipWaits: true,
      services: {
        sendText: async (t) => { replies.push(t); },
        action: async (a) => { actions.push(a); },
        random: Math.random,
      },
    });
    const { startMatches } = require('../flow/nodes');
    return { status: res.status, error: res.error, trace: res.trace, replies, actions, triggerMatches: !!start && startMatches(start.config, text) };
  }

  // routes: [method, regex, handler(ctx) -> body]; ctx = { req, body, params, session, url, ip }
  const routes = [];
  const R = (method, re, fn, opts = {}) => routes.push({ method, re, fn, ...opts });

  R('POST', /^\/api\/auth\/login$/, async ({ body, ip, res }) => {
    const r = auth.login(body.username, body.password, ip);
    if (r.error === 'rate_limited') throw new ApiError(429, 'rate_limited');
    if (r.error) throw new ApiError(401, 'invalid_credentials');
    res.setHeader('Set-Cookie', auth.cookie(r.token));
    return { user: r.user, csrf: auth.csrfFor(r.token) };
  }, { public: true, json: true });
  R('GET', /^\/api\/auth\/me$/, ({ session }) => ({ user: session.user, csrf: session.csrf }));
  R('POST', /^\/api\/auth\/logout$/, ({ session, res }) => {
    auth.logout(session.token);
    res.setHeader('Set-Cookie', auth.clearCookie());
    return { ok: true };
  });
  R('POST', /^\/api\/account\/password$/, ({ body, session }) => {
    const r = auth.changePassword(session, body.currentPassword, body.newPassword);
    if (r.error === 'invalid_credentials') throw new ApiError(403, 'invalid_credentials');
    if (r.error) throw new ApiError(400, r.error);
    return { ok: true };
  }, { json: true });

  R('GET', /^\/api\/node-types$/, () => ({ types: describeTypes() }));
  R('GET', /^\/api\/stats$/, () => store.stats());

  R('GET', /^\/api\/settings$/, () => store.settings.all());
  R('PUT', /^\/api\/settings$/, ({ body }) => {
    const out = {};
    for (const k of ['autoReplyEnabled', 'fallbackReplyEnabled']) if (k in body) {
      if (typeof body[k] !== 'boolean') throw new ApiError(400, 'invalid_setting', { field: k });
      out[k] = body[k];
    }
    if ('fallbackReplyText' in body) {
      if (typeof body.fallbackReplyText !== 'string' || [...body.fallbackReplyText].length > 2000) throw new ApiError(400, 'invalid_setting', { field: 'fallbackReplyText' });
      out.fallbackReplyText = body.fallbackReplyText;
    }
    store.tx(() => { for (const [k, v] of Object.entries(out)) store.settings.set(k, v); });
    return store.settings.all();
  }, { json: true });

  // ---- flows ----
  R('GET', /^\/api\/flows$/, () => ({ flows: store.flows.list() }));
  R('POST', /^\/api\/flows$/, ({ body }) => {
    const name = cleanName(body.name);
    const graph = body.nodes ? parseGraph(body) : defaultGraph();
    const id = store.flows.create({ name, ...graph });
    return { flow: withGraph(store.flows.get(id)) };
  }, { json: true, status: 201 });
  R('POST', /^\/api\/flows\/reorder$/, ({ body }) => {
    const ids = body.ids;
    const known = store.flows.list().map((f) => f.id).sort((a, b) => a - b);
    if (!Array.isArray(ids) || [...ids].sort((a, b) => a - b).join() !== known.join()) throw new ApiError(400, 'invalid_order');
    store.flows.reorder(ids);
    return { flows: store.flows.list() };
  }, { json: true });
  R('GET', /^\/api\/flows\/(\d+)$/, ({ params }) => {
    const f = store.flows.get(Number(params[0]));
    if (!f) throw new ApiError(404, 'not_found');
    return { flow: withGraph(f), validation: validateFlow(f) };
  });
  R('PUT', /^\/api\/flows\/(\d+)$/, ({ params, body }) => {
    const id = Number(params[0]);
    const cur = store.flows.get(id);
    if (!cur) throw new ApiError(404, 'not_found');
    const name = 'name' in body ? cleanName(body.name) : cur.name;
    const graph = parseGraph(body);
    const version = Number.isInteger(body.version) ? body.version : undefined;
    const r = store.flows.save(id, { name, ...graph, version });
    if (r.error === 'version_conflict') throw new ApiError(409, 'version_conflict', { version: r.version });
    // An active flow that was saved into an invalid state is paused, never left half-broken.
    const saved = store.flows.get(id);
    let paused = false;
    if (saved.status === 'active' && !validateFlow(saved).ok) { store.flows.setStatus(id, 'paused'); paused = true; }
    const f = store.flows.get(id);
    return { flow: withGraph(f), validation: validateFlow(f), paused };
  }, { json: true });
  R('DELETE', /^\/api\/flows\/(\d+)$/, ({ params }) => {
    if (!store.flows.remove(Number(params[0]))) throw new ApiError(404, 'not_found');
    return { ok: true };
  });
  R('POST', /^\/api\/flows\/(\d+)\/duplicate$/, ({ params }) => {
    const f = store.flows.get(Number(params[0]));
    if (!f) throw new ApiError(404, 'not_found');
    const id = store.flows.create({ name: `${f.name} (copy)`.slice(0, 80), nodes: f.nodes, edges: f.edges, pageId: f.pageId });
    return { flow: withGraph(store.flows.get(id)) };
  }, { status: 201 });
  R('POST', /^\/api\/flows\/(\d+)\/status$/, ({ params, body }) => {
    const id = Number(params[0]);
    const f = store.flows.get(id);
    if (!f) throw new ApiError(404, 'not_found');
    if (!STATUSES.includes(body.status)) throw new ApiError(400, 'invalid_status');
    let warnings = [];
    if (body.status === 'active') {
      const v = validateFlow(f);
      if (!v.ok) throw new ApiError(422, 'flow_invalid', { errors: v.errors });
      warnings = activationWarnings(f);
    }
    store.flows.setStatus(id, body.status);
    return { flow: flowView(store.flows.get(id)), warnings };
  }, { json: true });
  R('POST', /^\/api\/flows\/(\d+)\/default$/, ({ params, body }) => {
    if (typeof body.value !== 'boolean') throw new ApiError(400, 'invalid_value');
    if (!store.flows.setDefault(Number(params[0]), body.value)) throw new ApiError(404, 'not_found');
    return { flows: store.flows.list() };
  }, { json: true });
  R('PUT', /^\/api\/flows\/(\d+)\/page$/, ({ params, body }) => {
    const pageId = body.pageId === null ? null : Number(body.pageId);
    if (pageId !== null && !(Number.isInteger(pageId) && store.pages.byId(pageId))) throw new ApiError(400, 'invalid_page');
    if (!store.flows.setPage(Number(params[0]), pageId)) throw new ApiError(404, 'not_found');
    return { flow: flowView(store.flows.get(Number(params[0]))) };
  }, { json: true });
  R('POST', /^\/api\/flows\/validate$/, ({ body }) => {
    const graph = parseGraph(body);
    return validateFlow(graph);
  }, { json: true });
  R('POST', /^\/api\/flows\/(\d+)\/test$/, async ({ params, body }) => {
    const f = store.flows.get(Number(params[0]));
    if (!f) throw new ApiError(404, 'not_found');
    if (typeof body.text !== 'string' || body.text.length > 2000) throw new ApiError(400, 'invalid_text');
    const graph = body.nodes ? parseGraph(body) : f; // unsaved editor state may be tested too
    return { ...(await simulate(graph, body.text)), validation: validateFlow(graph) };
  }, { json: true });

  // ---- runs / errors ----
  R('GET', /^\/api\/runs$/, ({ url }) => {
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
    const status = url.searchParams.get('status');
    return { runs: store.runs.list({ limit, status: ['running', 'waiting', 'completed', 'failed'].includes(status) ? status : undefined }) };
  });
  R('GET', /^\/api\/runs\/(\d+)\/events$/, ({ params }) => {
    if (!store.runs.get(Number(params[0]))) throw new ApiError(404, 'not_found');
    return { events: store.runs.events(Number(params[0])) };
  });
  R('GET', /^\/api\/errors$/, () => ({ errors: store.errors.list(100) }));

  // ---- pages / facebook ----
  R('GET', /^\/api\/pages$/, () => ({
    pages: store.pages.list().map(store.pages.view),
    facebook: { configured: facebook.configured() },
    webhook: bootstrapStatus(),
  }));
  R('DELETE', /^\/api\/pages\/(\d+)$/, ({ params }) => {
    const id = Number(params[0]);
    if (!store.pages.byId(id)) throw new ApiError(404, 'not_found');
    store.pages.disconnect(id);
    return { ok: true };
  });
  R('POST', /^\/api\/pages\/(\d+)\/test-send$/, async ({ params, body }) => {
    const page = store.pages.byId(Number(params[0]));
    if (!page) throw new ApiError(404, 'not_found');
    if (body.confirm !== true) throw new ApiError(400, 'confirmation_required');
    if (typeof body.psid !== 'string' || !/^\d{5,30}$/.test(body.psid)) throw new ApiError(400, 'invalid_psid');
    if (typeof body.text !== 'string' || !body.text.trim() || [...body.text].length > 2000) throw new ApiError(400, 'invalid_text');
    const token = runner.tokenFor(page);
    if (!token) throw new ApiError(409, 'no_page_token');
    try {
      await messenger.sendText(token, body.psid, body.text);
    } catch (e) {
      throw new ApiError(502, 'send_failed', { status: e.status, code: e.code, subcode: e.subcode });
    }
    return { ok: true };
  }, { json: true });
  R('GET', /^\/api\/facebook\/pending$/, () => ({ pages: facebook.pendingPublic() }));
  R('POST', /^\/api\/facebook\/connect$/, ({ body }) => {
    if (typeof body.fbPageId !== 'string') throw new ApiError(400, 'invalid_page');
    const row = facebook.connect(body.fbPageId);
    if (!row) throw new ApiError(404, 'page_not_pending');
    return { page: store.pages.view(row) };
  }, { json: true });
  // Browser navigations (top-level GET) — validated by the one-time `state`.
  R('GET', /^\/api\/facebook\/login$/, ({ res }) => {
    const u = facebook.loginUrl();
    if (!u) throw new ApiError(409, 'facebook_not_configured');
    res.writeHead(302, { Location: u, 'Cache-Control': 'no-store' });
    res.end();
    return undefined;
  });
  R('GET', /^\/api\/facebook\/callback$/, async ({ url, res }) => {
    const r = await facebook.handleCallback({ code: url.searchParams.get('code'), state: url.searchParams.get('state'), error: url.searchParams.get('error') });
    res.writeHead(302, { Location: `/app/#/facebook?oauth=${r.ok ? 'ok' : r.error}`, 'Cache-Control': 'no-store' });
    res.end();
    return undefined;
  });

  function send(res, status, obj) {
    const data = JSON.stringify(obj);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(data);
  }

  // Returns true when the request was handled here.
  async function handle(req, res, url) {
    if (serveStatic(req, res, url.pathname)) return true;
    if (!url.pathname.startsWith('/api/')) return false;
    try {
      if (store.users.count() === 0) throw new ApiError(503, 'setup_required');
      const route = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
      if (!route) throw new ApiError(404, 'not_found');
      let session = null;
      if (!route.public) {
        session = auth.fromRequest(req);
        if (!session) throw new ApiError(401, 'unauthorized');
        if (req.method !== 'GET' && !auth.csrfOk(req, session)) throw new ApiError(403, 'csrf');
      }
      const body = route.json ? await readJson(req) : {};
      const ip = req.socket.remoteAddress || '';
      const params = url.pathname.match(route.re).slice(1);
      const out = await route.fn({ req, res, url, body, params, session, ip });
      if (!res.headersSent) send(res, route.status || 200, out);
    } catch (e) {
      if (res.headersSent) return true;
      if (e instanceof ApiError) send(res, e.status, { error: e.code, ...(e.extra || {}) });
      else {
        store.errors.add('api', 'internal_error', e.message);
        send(res, 500, { error: 'internal_error' });
      }
    }
    return true;
  }

  return { handle, simulate };
}

module.exports = { createApi, ApiError, parseGraph };
