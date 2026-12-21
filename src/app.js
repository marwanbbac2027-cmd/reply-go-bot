'use strict';
const http = require('http');
const { verifySignature } = require('./signature');
const { Dedupe } = require('./dedupe');
const { DEFAULT_REPLY_TEXT, resolveReplyText } = require('./reply-text');

const REPLY_TEXT = DEFAULT_REPLY_TEXT;
const WINDOW_MS = 24 * 60 * 60 * 1000; // Messenger standard messaging window
const MAX_BODY = 1024 * 1024;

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

  async function sendReply(psid) {
    const res = await fetchFn(`https://graph.facebook.com/${apiVersion}/me/messages`, {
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
    });
    if (!res.ok) {
      const err = new Error(`send_api_http_${res.status}`);
      err.status = res.status;
      throw err;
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
      await sendReply(psid);
      log({ event: 'replied' });
    } catch (e) {
      dedupe.release(msg.mid); // allow a redelivery to retry
      log({ event: 'send_failed', error: e.message });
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
        for (const entry of payload.entry || []) {
          for (const ev of entry.messaging || []) {
            await handleEvent(ev, entry.id).catch((e) => log({ event: 'handler_error', error: e.message }));
          }
        }
        return;
      }

      return send(405);
    } catch (e) {
      log({ event: 'request_error', error: e.message });
      if (!res.headersSent) send(e.code === 413 ? 413 : 500);
    }
  });

  return { server, dedupe, REPLY_TEXT: replyText };
}

module.exports = { createApp, REPLY_TEXT };
