'use strict';
const http = require('http');
const { verifySignature } = require('./signature');
const { Dedupe } = require('./dedupe');
const { DEFAULT_REPLY_TEXT, resolveReplyText } = require('./reply-text');

const REPLY_TEXT = DEFAULT_REPLY_TEXT;
const WINDOW_MS = 24 * 60 * 60 * 1000; // Messenger standard messaging window
const MAX_BODY = 1024 * 1024;

// Send API resilience (fixed, documented in README).
const SEND_TIMEOUT_MS = 10 * 1000; // per Graph API request
const MAX_ATTEMPTS = 3; // 1 try + up to 2 retries, transient errors only
const RETRY_BASE_MS = 500; // delays: 500 ms, then 1000 ms
const DEFAULT_SHUTDOWN_GRACE_MS = 8 * 1000;

// Error from one Send API attempt. Carries only safe, content-free fields.
class SendError extends Error {
  constructor(message, { kind, status, code, subcode, transient }) {
    super(message);
    this.kind = kind; // 'timeout' | 'network' | 'http'
    this.status = status;
    this.code = code; // Meta error.code
    this.subcode = subcode; // Meta error.error_subcode
    this.transient = transient;
  }
}

// Reads ONLY numeric error.code / error.error_subcode from a Graph error body.
// The message text and everything else in the body are deliberately ignored.
async function readMetaError(res) {
  try {
    if (typeof res.json !== 'function') return {};
    const e = (await res.json()).error;
    return {
      code: Number.isInteger(e && e.code) ? e.code : undefined,
      subcode: Number.isInteger(e && e.error_subcode) ? e.error_subcode : undefined,
    };
  } catch {
    return {};
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
  const sleep = deps.sleep || defaultSleep;
  const sendTimeoutMs = config.sendTimeoutMs || SEND_TIMEOUT_MS;
  const maxAttempts = config.maxAttempts || MAX_ATTEMPTS;
  const retryBaseMs = config.retryBaseMs === undefined ? RETRY_BASE_MS : config.retryBaseMs;
  const inflight = new Set(); // event batches still being processed
  let draining = false;
  let shutdownPromise = null;

  // One Send API attempt. Throws SendError (never leaks message text or tokens).
  async function sendOnce(psid) {
    let res;
    try {
      res = await fetchFn(`https://graph.facebook.com/${apiVersion}/me/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${pageAccessToken}`,
        },
        body: JSON.stringify({
          messaging_type: 'RESPONSE',
          recipient: { id: psid },
          message: { text: replyText },
        }),
        signal: AbortSignal.timeout(sendTimeoutMs),
      });
    } catch (e) {
      const timedOut = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
      throw new SendError(timedOut ? 'send_api_timeout' : 'send_api_network_error', {
        kind: timedOut ? 'timeout' : 'network',
        transient: true,
      });
    }
    if (!res.ok) {
      const meta = await readMetaError(res);
      throw new SendError(`send_api_http_${res.status}`, {
        kind: 'http',
        status: res.status,
        ...meta,
        // Only server-side/rate-limit statuses are retried; 4xx (bad/expired token,
        // outside the messaging window, permissions...) are permanent.
        transient: res.status >= 500 || res.status === 429,
      });
    }
  }

  // Sends with bounded retries. Returns the number of attempts used on success.
  async function sendReply(psid) {
    for (let attempt = 1; ; attempt++) {
      try {
        await sendOnce(psid);
        return attempt;
      } catch (e) {
        if (!(e instanceof SendError)) throw e;
        e.attempts = attempt;
        if (!e.transient || attempt >= maxAttempts) throw e;
        log({
          event: 'send_retry',
          attempt,
          error: e.message,
          status: e.status,
          code: e.code,
          subcode: e.subcode,
        });
        await sleep(retryBaseMs * 2 ** (attempt - 1));
      }
    }
  }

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
    try {
      const attempts = await sendReply(psid);
      log({ event: 'replied', attempts });
    } catch (e) {
      // Meta was already answered with 200, so it will NOT redeliver this event:
      // a reply that still fails after the bounded retries is lost. The id is
      // released only so that an unexpected later duplicate delivery could retry.
      dedupe.release(msg.mid);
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

  return { server, dedupe, REPLY_TEXT: replyText, shutdown };
}

module.exports = {
  createApp,
  REPLY_TEXT,
  SEND_TIMEOUT_MS,
  MAX_ATTEMPTS,
  RETRY_BASE_MS,
  DEFAULT_SHUTDOWN_GRACE_MS,
};
