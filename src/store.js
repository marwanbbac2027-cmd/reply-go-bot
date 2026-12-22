'use strict';
// All SQL lives here. Takes an opened DatabaseSync (see db.js).
const { sha256 } = require('./crypto');

const DAY = 24 * 60 * 60 * 1000;
const RETENTION_MS = 30 * DAY;

const SETTING_DEFAULTS = {
  autoReplyEnabled: true, // global kill switch: false = the bot sends nothing
  fallbackReplyEnabled: true, // fixed reply when no flow matches (legacy behaviour)
  fallbackReplyText: '', // '' = AUTO_REPLY_TEXT / built-in default
};

function createStore(db, { now = Date.now } = {}) {
  const cache = new Map();
  const q = (sql) => {
    let s = cache.get(sql);
    if (!s) { s = db.prepare(sql); cache.set(sql, s); }
    return s;
  };
  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      db.exec('COMMIT');
      return r;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };
  const t = () => now();

  // ---- users / sessions ----
  const users = {
    byName: (name) => q('SELECT * FROM users WHERE username = ?').get(name),
    byId: (id) => q('SELECT id, username FROM users WHERE id = ?').get(id),
    count: () => q('SELECT COUNT(*) c FROM users').get().c,
    removeOthers: (name) => q('DELETE FROM users WHERE username <> ?').run(name),
    upsert(username, hash) {
      const n = t();
      q(`INSERT INTO users (username, password_hash, created_at, updated_at) VALUES (?,?,?,?)
         ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash, updated_at = excluded.updated_at`)
        .run(username, hash, n, n);
    },
    setPassword(id, hash) {
      q('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, t(), id);
    },
  };

  const sessions = {
    create(userId, tokenHash, ttlMs) {
      const n = t();
      q('INSERT INTO sessions (user_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?)')
        .run(userId, tokenHash, n, n, n + ttlMs);
    },
    find(tokenHash) {
      return q(`SELECT s.id, s.user_id, s.expires_at, u.username FROM sessions s JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = ? AND s.expires_at > ?`).get(tokenHash, t());
    },
    touch: (id) => q('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(t(), id),
    remove: (tokenHash) => q('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash),
    removeForUser: (userId, exceptHash) =>
      q('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(userId, exceptHash || ''),
    prune: () => q('DELETE FROM sessions WHERE expires_at <= ?').run(t()),
  };

  // ---- settings ----
  const settings = {
    all() {
      const out = { ...SETTING_DEFAULTS };
      for (const r of q('SELECT key, value FROM settings').all()) {
        if (r.key in SETTING_DEFAULTS) {
          try { out[r.key] = JSON.parse(r.value); } catch { /* keep default */ }
        }
      }
      return out;
    },
    set(key, value) {
      if (!(key in SETTING_DEFAULTS)) throw new Error('unknown_setting');
      q(`INSERT INTO settings (key, value, updated_at) VALUES (?,?,?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
        .run(key, JSON.stringify(value), t());
    },
  };

  // ---- pages ----
  const pageView = (p) => p && {
    id: p.id, fbPageId: p.fb_page_id, name: p.name, status: p.status,
    hasToken: !!p.token_enc, connectedAt: p.connected_at, lastEventAt: p.last_event_at,
  };
  const pages = {
    list: () => q('SELECT * FROM pages ORDER BY id').all(),
    view: pageView,
    byId: (id) => q('SELECT * FROM pages WHERE id = ?').get(id),
    byFbId: (fb) => q('SELECT * FROM pages WHERE fb_page_id = ?').get(String(fb)),
    connect({ fbPageId, name, tokenEnc }) {
      const n = t();
      q(`INSERT INTO pages (fb_page_id, name, token_enc, status, connected_at, created_at, updated_at)
         VALUES (?,?,?,'connected',?,?,?)
         ON CONFLICT(fb_page_id) DO UPDATE SET name = excluded.name, token_enc = excluded.token_enc,
           status = 'connected', connected_at = excluded.connected_at, updated_at = excluded.updated_at`)
        .run(String(fbPageId), name, tokenEnc, n, n, n);
      return q('SELECT * FROM pages WHERE fb_page_id = ?').get(String(fbPageId));
    },
    disconnect(id) {
      q(`UPDATE pages SET token_enc = NULL, status = 'disconnected', updated_at = ? WHERE id = ?`).run(t(), id);
    },
    touch: (id) => q('UPDATE pages SET last_event_at = ? WHERE id = ?').run(t(), id),
  };

  // ---- flows ----
  const flowRow = (f) => f && {
    id: f.id, name: f.name, status: f.status, priority: f.priority, isDefault: !!f.is_default,
    pageId: f.page_id, version: f.version, createdAt: f.created_at, updatedAt: f.updated_at,
  };
  const loadGraph = (id) => ({
    nodes: q('SELECT * FROM flow_nodes WHERE flow_id = ? ORDER BY rowid').all(id).map((n) => ({
      key: n.node_key, type: n.type, label: n.label, config: JSON.parse(n.config), x: n.x, y: n.y,
    })),
    edges: q('SELECT * FROM flow_edges WHERE flow_id = ? ORDER BY rowid').all(id).map((e) => ({
      key: e.edge_key, source: e.source_key, handle: e.source_handle, target: e.target_key,
    })),
  });
  const writeGraph = (id, nodes, edges) => {
    q('DELETE FROM flow_edges WHERE flow_id = ?').run(id);
    q('DELETE FROM flow_nodes WHERE flow_id = ?').run(id);
    for (const n of nodes) {
      q('INSERT INTO flow_nodes (flow_id, node_key, type, label, config, x, y) VALUES (?,?,?,?,?,?,?)')
        .run(id, n.key, n.type, n.label || '', JSON.stringify(n.config), n.x, n.y);
    }
    for (const e of edges) {
      q('INSERT INTO flow_edges (flow_id, edge_key, source_key, source_handle, target_key) VALUES (?,?,?,?,?)')
        .run(id, e.key, e.source, e.handle, e.target);
    }
  };
  const flows = {
    list: () => q(`SELECT f.*, (SELECT COUNT(*) FROM flow_nodes n WHERE n.flow_id = f.id) AS node_count
                   FROM flows f ORDER BY f.priority, f.id`).all()
      .map((f) => ({ ...flowRow(f), nodeCount: f.node_count })),
    get(id) {
      const f = flowRow(q('SELECT * FROM flows WHERE id = ?').get(id));
      return f && { ...f, ...loadGraph(id) };
    },
    create({ name, nodes, edges, pageId = null }) {
      return tx(() => {
        const n = t();
        const prio = (q('SELECT COALESCE(MAX(priority), 0) m FROM flows').get().m || 0) + 10;
        const r = q(`INSERT INTO flows (name, status, priority, page_id, created_at, updated_at) VALUES (?, 'draft', ?, ?, ?, ?)`)
          .run(name, prio, pageId, n, n);
        const id = Number(r.lastInsertRowid);
        writeGraph(id, nodes, edges);
        return id;
      });
    },
    // Optimistic locking: `version` must match, otherwise another tab saved first.
    save(id, { name, nodes, edges, version }) {
      return tx(() => {
        const cur = q('SELECT version FROM flows WHERE id = ?').get(id);
        if (!cur) return { error: 'not_found' };
        if (version !== undefined && version !== cur.version) return { error: 'version_conflict', version: cur.version };
        writeGraph(id, nodes, edges);
        q('UPDATE flows SET name = ?, version = version + 1, updated_at = ? WHERE id = ?').run(name, t(), id);
        return { version: cur.version + 1 };
      });
    },
    remove: (id) => q('DELETE FROM flows WHERE id = ?').run(id).changes > 0,
    setStatus: (id, status) => q('UPDATE flows SET status = ?, updated_at = ? WHERE id = ?').run(status, t(), id).changes > 0,
    setPage: (id, pageId) => q('UPDATE flows SET page_id = ?, updated_at = ? WHERE id = ?').run(pageId, t(), id).changes > 0,
    setDefault(id, on) {
      return tx(() => {
        if (!q('SELECT 1 FROM flows WHERE id = ?').get(id)) return false;
        q('UPDATE flows SET is_default = 0 WHERE is_default = 1').run();
        if (on) q('UPDATE flows SET is_default = 1, updated_at = ? WHERE id = ?').run(t(), id);
        return true;
      });
    },
    // ids in the new order, first = highest priority
    reorder(ids) {
      return tx(() => {
        ids.forEach((id, i) => q('UPDATE flows SET priority = ? WHERE id = ?').run((i + 1) * 10, id));
      });
    },
    // Active flows usable for a page, ordered by priority; the default flow is last.
    activeFor(pageRowId) {
      return q(`SELECT * FROM flows WHERE status = 'active' AND (page_id IS NULL OR page_id = ?)
                ORDER BY is_default, priority, id`).all(pageRowId == null ? -1 : pageRowId).map((f) => ({ ...flowRow(f), ...loadGraph(f.id) }));
    },
  };

  // ---- runs ----
  const runs = {
    // Returns null when this event already has a run (exactly-once per event).
    create({ flow, pageId, eventKey, ctxEnc }) {
      try {
        const r = q(`INSERT INTO flow_runs (flow_id, flow_name, flow_version, page_id, event_key, status, ctx_enc, started_at)
                     VALUES (?,?,?,?,?,'running',?,?)`).run(flow.id, flow.name, flow.version, pageId, eventKey, ctxEnc, t());
        return Number(r.lastInsertRowid);
      } catch (e) {
        if (/UNIQUE/i.test(e.message)) return null;
        throw e;
      }
    },
    get: (id) => q('SELECT * FROM flow_runs WHERE id = ?').get(id),
    update(id, f) {
      const cols = { status: 'status', currentNode: 'current_node', resumeAt: 'resume_at', steps: 'steps', sends: 'sends', ctxEnc: 'ctx_enc', error: 'error', finishedAt: 'finished_at' };
      const sets = []; const vals = [];
      for (const [k, c] of Object.entries(cols)) if (k in f) { sets.push(`${c} = ?`); vals.push(f[k]); }
      if (sets.length) q(`UPDATE flow_runs SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
    },
    // Atomically takes a waiting run that is due (so two ticks never resume it twice).
    claimDue() {
      return tx(() => {
        const r = q(`SELECT * FROM flow_runs WHERE status = 'waiting' AND resume_at <= ? ORDER BY resume_at LIMIT 1`).get(t());
        if (!r) return null;
        q(`UPDATE flow_runs SET status = 'running' WHERE id = ?`).run(r.id);
        return { ...r, status: 'running' };
      });
    },
    // After a crash, runs stuck in 'running' may have sent part of their messages: fail them
    // (at-most-once) rather than risk duplicates.
    failInterrupted() {
      return q(`UPDATE flow_runs SET status = 'failed', error = 'interrupted', ctx_enc = NULL, finished_at = ? WHERE status = 'running'`).run(t()).changes;
    },
    list({ limit = 50, status } = {}) {
      const rows = status
        ? q('SELECT * FROM flow_runs WHERE status = ? ORDER BY id DESC LIMIT ?').all(status, limit)
        : q('SELECT * FROM flow_runs ORDER BY id DESC LIMIT ?').all(limit);
      return rows.map((r) => ({
        id: r.id, flowId: r.flow_id, flowName: r.flow_name, pageId: r.page_id, status: r.status, currentNode: r.current_node,
        resumeAt: r.resume_at, steps: r.steps, sends: r.sends, error: r.error, startedAt: r.started_at, finishedAt: r.finished_at,
      }));
    },
    addEvent: (runId, e) => q('INSERT INTO run_events (run_id, ts, node_key, node_type, outcome, detail) VALUES (?,?,?,?,?,?)')
      .run(runId, t(), e.node || null, e.type || null, e.outcome, e.detail == null ? null : String(e.detail).slice(0, 200)),
    events: (runId) => q('SELECT ts, node_key AS node, node_type AS type, outcome, detail FROM run_events WHERE run_id = ? ORDER BY id').all(runId),
  };

  // ---- inbound log / errors / stats ----
  const inbound = {
    add: (outcome, pageId = null, flowId = null) => q('INSERT INTO inbound_log (ts, page_id, flow_id, outcome) VALUES (?,?,?,?)').run(t(), pageId, flowId, outcome),
  };
  const errors = {
    add: (source, code, detail) => q('INSERT INTO error_logs (ts, source, code, detail) VALUES (?,?,?,?)').run(t(), source, code, detail == null ? null : String(detail).slice(0, 200)),
    list: (limit = 50) => q('SELECT id, ts, source, code, detail FROM error_logs ORDER BY id DESC LIMIT ?').all(limit),
  };

  function stats() {
    const since = t() - DAY;
    const by = (sql, ...a) => Object.fromEntries(q(sql).all(...a).map((r) => [r.k, r.c]));
    const flowCounts = by('SELECT status AS k, COUNT(*) c FROM flows GROUP BY status');
    const runs24 = by('SELECT status AS k, COUNT(*) c FROM flow_runs WHERE started_at > ? GROUP BY status', since);
    const inb = by('SELECT outcome AS k, COUNT(*) c FROM inbound_log WHERE ts > ? GROUP BY outcome', since);
    return {
      flows: { draft: 0, active: 0, paused: 0, ...flowCounts },
      runs24h: { running: 0, waiting: 0, completed: 0, failed: 0, ...runs24 },
      waitingNow: q(`SELECT COUNT(*) c FROM flow_runs WHERE status = 'waiting'`).get().c,
      inbound24h: inb,
      inboundTotal24h: Object.values(inb).reduce((a, b) => a + b, 0),
      lastInboundAt: q('SELECT MAX(ts) m FROM inbound_log').get().m,
      pagesConnected: q(`SELECT COUNT(*) c FROM pages WHERE status = 'connected'`).get().c,
      errors24h: q('SELECT COUNT(*) c FROM error_logs WHERE ts > ?').get(since).c,
    };
  }

  // ---- dedupe (durable; keys are hashes, never raw message ids) ----
  const processed = {
    claim(mid) {
      const n = t();
      const r = q('INSERT OR IGNORE INTO processed_events (key, expires_at) VALUES (?, ?)').run(sha256(String(mid)), n + DAY);
      return r.changes === 1;
    },
    release: (mid) => q('DELETE FROM processed_events WHERE key = ?').run(sha256(String(mid))),
    prune: () => q('DELETE FROM processed_events WHERE expires_at <= ?').run(t()),
  };

  // ---- OAuth scratch tables ----
  const oauth = {
    addState: (hash, ttl) => q('INSERT INTO oauth_states (state_hash, expires_at) VALUES (?,?)').run(hash, t() + ttl),
    takeState(hash) {
      const ok = q('SELECT 1 FROM oauth_states WHERE state_hash = ? AND expires_at > ?').get(hash, t());
      q('DELETE FROM oauth_states WHERE state_hash = ?').run(hash);
      return !!ok;
    },
    setPending(dataEnc, ttl) {
      q('DELETE FROM oauth_pending').run();
      q('INSERT INTO oauth_pending (data_enc, expires_at) VALUES (?,?)').run(dataEnc, t() + ttl);
    },
    getPending: () => q('SELECT data_enc FROM oauth_pending WHERE expires_at > ? ORDER BY id DESC LIMIT 1').get(t()),
    clearPending: () => q('DELETE FROM oauth_pending').run(),
    prune() {
      q('DELETE FROM oauth_states WHERE expires_at <= ?').run(t());
      q('DELETE FROM oauth_pending WHERE expires_at <= ?').run(t());
    },
  };

  function prune() {
    const cutoff = t() - RETENTION_MS;
    q(`DELETE FROM flow_runs WHERE status IN ('completed','failed') AND COALESCE(finished_at, started_at) < ?`).run(cutoff);
    q('DELETE FROM inbound_log WHERE ts < ?').run(cutoff);
    q('DELETE FROM error_logs WHERE ts < ?').run(cutoff);
    processed.prune();
    sessions.prune();
    oauth.prune();
  }

  // Durable duplicate guard with the same interface as Dedupe (claim/release).
  const dedupe = { claim: processed.claim, release: (mid) => { processed.release(mid); } };

  return { db, tx, users, sessions, settings, pages, flows, runs, inbound, errors, stats, processed, oauth, prune, dedupe, SETTING_DEFAULTS, RETENTION_MS };
}

module.exports = { createStore, SETTING_DEFAULTS, RETENTION_MS };
