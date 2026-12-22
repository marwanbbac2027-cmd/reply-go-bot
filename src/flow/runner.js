'use strict';
// Connects Messenger events to flows: chooses the flow, persists run state,
// resumes Delay nodes from the database (survives restarts).
const { runFlow, FlowError, MAX_SENDS } = require('./engine');
const { startMatches } = require('./nodes');
const { sha256 } = require('../crypto');
const { SendError } = require('../messenger');
const { resolveReplyText } = require('../reply-text');

const WINDOW_MS = 24 * 60 * 60 * 1000;

function createRunner({ store, crypto, messenger, log = () => {}, now = Date.now, random = Math.random, envToken, envFallbackText, tickMs = 1000 }) {
  let timer = null;
  let ticking = false;
  const active = new Set(); // promises of runs currently executing

  function tokenFor(pageRow) {
    if (pageRow && pageRow.status === 'connected' && pageRow.token_enc) {
      try { return crypto.decrypt(pageRow.token_enc); } catch { return null; }
    }
    return envToken || null;
  }

  function sendServices(token, ctx, run, counters) {
    const wrap = async (fn) => {
      if (counters.sends >= MAX_SENDS) throw new FlowError('send_limit');
      counters.sends += 1;
      try {
        await fn();
      } catch (e) {
        if (e instanceof SendError) {
          throw new FlowError('send_failed', { meta: { detail: [e.kind, e.status, e.code, e.subcode].filter((x) => x != null).join(':') } });
        }
        throw e;
      }
    };
    return {
      sendText: (text) => wrap(() => messenger.sendText(token, ctx.psid, text)),
      action: (a) => wrap(() => messenger.sendAction(token, ctx.psid, a)),
      random,
    };
  }

  // Executes (or continues) a run. `startAt` is null for a fresh run.
  async function execute(run, flow, ctx, startAt) {
    const page = run.page_id ? store.pages.byId(run.page_id) : null;
    const token = tokenFor(page);
    if (!token) return finish(run, 'failed', 'no_page_token', ctx);
    const counters = { sends: run.sends };
    const res = await runFlow(flow, {
      startAt,
      state: { text: ctx.text },
      stepsUsed: run.steps,
      services: sendServices(token, ctx, run, counters),
      onStep: (s) => store.runs.addEvent(run.id, s),
    });
    if (res.status === 'waiting') {
      store.runs.update(run.id, { status: 'waiting', currentNode: res.resumeNode, resumeAt: now() + res.waitMs, steps: res.steps, sends: counters.sends });
      return res;
    }
    store.runs.update(run.id, { steps: res.steps, sends: counters.sends });
    return finish(run, res.status, res.error, ctx);
  }

  function finish(run, status, error, ctx) {
    store.runs.update(run.id, { status, error: error || null, ctxEnc: null, currentNode: null, resumeAt: null, finishedAt: now() });
    if (status === 'failed') {
      store.errors.add('flow_run', error || 'unknown', `run=${run.id} flow=${run.flow_id}`);
      log({ event: 'flow_failed', run: run.id, error });
    } else log({ event: 'flow_completed', run: run.id });
    return { status, error };
  }

  async function onMessage({ pageId, psid, mid, text, timestamp }) {
    const settings = store.settings.all();
    const page = (pageId && store.pages.byFbId(pageId)) || null;
    if (page) store.pages.touch(page.id);
    if (!settings.autoReplyEnabled) {
      store.inbound.add('auto_reply_off', page && page.id);
      return { handled: true, reason: 'auto_reply_off' };
    }
    const candidates = store.flows.activeFor(page && page.id);
    const flow = candidates.find((f) => {
      const s = f.nodes.find((n) => n.type === 'start');
      return s && startMatches(s.config, text);
    });
    if (!flow) {
      store.inbound.add('no_match', page && page.id);
      return { handled: false };
    }
    if (!tokenFor(page)) {
      store.inbound.add('no_token', page && page.id, flow.id);
      store.errors.add('runner', 'no_page_token', `flow=${flow.id}`);
      return { handled: true, reason: 'no_page_token' };
    }
    const ctxEnc = crypto.encrypt(JSON.stringify({ psid, text, ts: timestamp }));
    const runId = store.runs.create({ flow, pageId: page && page.id, eventKey: sha256(`mid:${mid}`), ctxEnc });
    if (runId === null) return { handled: true, reason: 'duplicate_run' };
    store.inbound.add('flow_run', page && page.id, flow.id);
    const run = store.runs.get(runId);
    const p = execute(run, flow, { psid, text, ts: timestamp }, null).catch((e) => {
      finish(run, 'failed', 'internal_error', null);
      log({ event: 'runner_error', error: e.message });
    });
    active.add(p);
    p.finally(() => active.delete(p));
    await p;
    return { handled: true, reason: 'flow', runId };
  }

  async function resumeOne(row) {
    let ctx;
    try { ctx = JSON.parse(crypto.decrypt(row.ctx_enc)); } catch { return finish(row, 'failed', 'context_unreadable'); }
    if (now() - ctx.ts > WINDOW_MS) return finish(row, 'failed', 'outside_24h_window');
    const flow = row.flow_id ? store.flows.get(row.flow_id) : null;
    if (!flow) return finish(row, 'failed', 'flow_deleted');
    store.runs.addEvent(row.id, { node: row.current_node, outcome: 'resumed' });
    return execute(row, flow, ctx, row.current_node);
  }

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      for (let row = store.runs.claimDue(); row; row = store.runs.claimDue()) {
        const p = resumeOne(row).catch((e) => {
          finish(row, 'failed', 'internal_error');
          log({ event: 'runner_error', error: e.message });
        });
        active.add(p);
        p.finally(() => active.delete(p));
        await p;
      }
    } finally {
      ticking = false;
    }
  }

  function start() {
    const n = store.runs.failInterrupted();
    if (n) log({ event: 'runs_interrupted', count: n });
    timer = setInterval(() => tick().catch((e) => log({ event: 'tick_error', error: e.message })), tickMs);
    timer.unref();
  }
  async function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    await Promise.allSettled([...active]);
  }

  // Fallback (fixed reply) when no flow matched.
  function fallback(pageId) {
    const s = store.settings.all();
    const page = (pageId && store.pages.byFbId(pageId)) || null;
    const text = s.fallbackReplyText ? resolveReplyText(s.fallbackReplyText).text : envFallbackText;
    return { enabled: s.fallbackReplyEnabled && s.autoReplyEnabled, token: tokenFor(page), text };
  }
  function recordFallback(pageId, ok) {
    const page = (pageId && store.pages.byFbId(pageId)) || null;
    store.inbound.add(ok ? 'fallback_sent' : 'fallback_failed', page && page.id);
  }

  return { onMessage, tick, start, stop, fallback, recordFallback, tokenFor };
}

module.exports = { createRunner };
