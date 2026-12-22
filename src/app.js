'use strict';
const http = require('http');
const { verifySignature } = require('./signature');
const { Dedupe } = require('./dedupe');
const { DEFAULT_REPLY_TEXT, resolveReplyText } = require('./reply-text');
const { createMessenger, SEND_TIMEOUT_MS, MAX_ATTEMPTS, RETRY_BASE_MS } = require('./messenger');

const REPLY_TEXT = DEFAULT_REPLY_TEXT;
const WINDOW_MS = 24 * 60 * 60 * 1000; // Messenger standard messaging window
const MAX_BODY = 1024 * 1024;

const DEFAULT_SHUTDOWN_GRACE_MS = 8 * 1000;

function defaultLog(entry) {
  // Structured, content-free logging: never include message text or tokens.
  console.log(JSON.stringify({ t: new Date().toISOString(), ...entry }));
}

function createApp(config, deps = {}) {
  const { verifyToken, appSecret, pageAccessToken, apiVersion = 'v21.0' } = config;
  // Same fixed reply for every eligible message; configurable via AUTO_REPLY_TEXT.
  const replyText = resolveReplyText(config.replyText).text;
  const log = deps.log || defaultLog;
  const fetchFn = deps.fetch || globalThis.fetch;
  const now = deps.now || Date.now;
  const dedupe = deps.dedupe || new Dedupe({ now });
  const messenger = createMessenger({
    fetch: fetchFn,
    apiVersion,
    sendTimeoutMs: config.sendTimeoutMs,
    maxAttempts: config.maxAttempts,
    retryBaseMs: config.retryBaseMs,
    sleep: deps.sleep,
    log,
  });
  // Optional platform (flows + dashboard). Without it the bot behaves exactly as before.
  const platform = deps.platform || null;
  const inflight = new Set(); // event batches still being processed
  let draining = false;
  let shutdownPromise = null;

  async function handleEvent(ev, pageId) {
    const msg = ev && ev.message;
    if (!msg) {
      log({ event: 'ignored', reason: ev && ev.postback ? 'postback' : 'not_a_message' });
      return;
    }
    if (msg.is_echo) return log({ event: 'ignored', reason: 'echo' });
    const psid = ev.sender && ev.sender.id;
    if (!psid || !msg.mid) return log({ event: 'ignored', reason: 'missing_ids' });
    // Never answer the Page itself (prevents reply loops even if is_echo is absent).
    if ((pageId && psid === String(pageId)) || (ev.recipient && ev.recipient.id === psid)) {
      return log({ event: 'ignored', reason: 'own_message' });
    }
    if (typeof ev.timestamp === 'number' && now() - ev.timestamp > WINDOW_MS) {
      return log({ event: 'skipped', reason: 'outside_24h_window' });
    }
    if (!dedupe.claim(msg.mid)) return log({ event: 'skipped', reason: 'duplicate' });
    let token = pageAccessToken;
    let text = replyText;
    if (platform) {
      // Flow engine first; the fixed reply below is only the fallback.
      let r;
      try {
        r = await platform.onMessage({
          pageId: pageId == null ? null : String(pageId),
          psid,
          mid: msg.mid,
          text: typeof msg.text === 'string' ? msg.text : '',
          timestamp: typeof ev.timestamp === 'number' ? ev.timestamp : now(),
        });
      } catch (e) {
        log({ event: 'platform_error', error: e.message });
        r = { handled: true };
      }
      if (r.handled) return log({ event: 'flow_handled', reason: r.reason });
      const fb = platform.fallback(pageId == null ? null : String(pageId));
      if (!fb.enabled) return log({ event: 'skipped', reason: 'no_flow_match' });
      if (fb.token) token = fb.token;
      if (fb.text) text = fb.text;
    }
    try {
      const attempts = await messenger.sendText(token, psid, text);
      if (platform) platform.recordFallback(pageId == null ? null : String(pageId), true);
      log({ event: 'replied', attempts });
    } catch (e) {
      // Meta was already answered with 200, so it will NOT redeliver this event:
      // a reply that still fails after the bounded retries is lost. The id is
      // released only so that an unexpected later duplicate delivery could retry.
      dedupe.release(msg.mid);
      if (platform) platform.recordFallback(pageId == null ? null : String(pageId), false);
      log({
        event: 'send_failed',
        error: e.message,
        transient: e.transient,
        attempts: e.attempts,
        status: e.status,
        code: e.code,
        subcode: e.subcode,
      });
    }
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(Object.assign(new Error('too_large'), { code: 413 }));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (code, body = '') => {
      res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(body);
    };

    try {
      if (req.method === 'GET' && url.pathname === '/') return send(200, 'ok');
      if (platform && (await platform.http(req, res, url))) return;

      if (url.pathname !== '/webhook') return send(404);

      if (req.method === 'GET') {
        const mode = url.searchParams.get('hub.mode');
        const token = url.searchParams.get('hub.verify_token');
        const challenge = url.searchParams.get('hub.challenge');
        if (mode === 'subscribe' && verifyToken && token === verifyToken && challenge !== null) {
          log({ event: 'webhook_verified' });
          return send(200, challenge);
        }
        log({ event: 'webhook_verify_rejected' });
        return send(403);
      }

      if (req.method === 'POST') {
        if (draining) {
          // Shutting down: refuse new deliveries so Meta retries them later.
          res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' });
          return res.end();
        }
        const raw = await readBody(req);
        if (!verifySignature(raw, req.headers['x-hub-signature-256'], appSecret)) {
          log({ event: 'bad_signature' });
          return send(403);
        }
        let payload;
        try {
          payload = JSON.parse(raw.toString('utf8'));
        } catch {
          return send(400);
        }
        if (payload.object !== 'page') return send(404);
        send(200, 'EVENT_RECEIVED'); // acknowledge fast; process afterwards
        const work = (async () => {
          for (const entry of payload.entry || []) {
            for (const ev of entry.messaging || []) {
              await handleEvent(ev, entry.id).catch((e) => log({ event: 'handler_error', error: e.message }));
            }
          }
        })();
        inflight.add(work);
        const done = () => inflight.delete(work);
        work.then(done, done);
        await work;
        return;
      }

      return send(405);
    } catch (e) {
      log({ event: 'request_error', error: e.message });
      if (!res.headersSent) send(e.code === 413 ? 413 : 500);
    }
  });

  // Graceful shutdown: stop taking new webhook deliveries (503), let in-flight
  // events finish (bounded by graceMs), then close idle connections.
  // Resolves with { pending } = events still unfinished when the grace expired.
  function shutdown({ graceMs = DEFAULT_SHUTDOWN_GRACE_MS } = {}) {
    if (shutdownPromise) return shutdownPromise;
    draining = true;
    shutdownPromise = (async () => {
      server.close();
      if (server.closeIdleConnections) server.closeIdleConnections();
      let timer;
      const grace = new Promise((resolve) => { timer = setTimeout(resolve, graceMs); });
      const drained = Promise.allSettled([...inflight]);
      await Promise.race([drained, grace]);
      clearTimeout(timer);
      const pending = inflight.size;
      if (server.closeIdleConnections) server.closeIdleConnections();
      if (pending && server.closeAllConnections) server.closeAllConnections();
      log({ event: pending ? 'shutdown_forced' : 'shutdown_complete', pending });
      return { pending };
    })();
    return shutdownPromise;
  }

  return { server, dedupe, REPLY_TEXT: replyText, shutdown, messenger };
}

module.exports = {
  createApp,
  REPLY_TEXT,
  SEND_TIMEOUT_MS,
  MAX_ATTEMPTS,
  RETRY_BASE_MS,
  DEFAULT_SHUTDOWN_GRACE_MS,
};
