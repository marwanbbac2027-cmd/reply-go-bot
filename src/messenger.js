'use strict';
// Messenger Send API client with a per-request timeout and bounded retries.
// Only content-free fields (status, Meta numeric codes) ever reach logs/errors.

const SEND_TIMEOUT_MS = 10 * 1000;
const MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 500;

class SendError extends Error {
  constructor(message, { kind, status, code, subcode, transient }) {
    super(message);
    this.kind = kind; // 'timeout' | 'network' | 'http'
    this.status = status;
    this.code = code;
    this.subcode = subcode;
    this.transient = transient;
  }
}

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

function createMessenger({ fetch: fetchFn, apiVersion = 'v21.0', sendTimeoutMs, maxAttempts, retryBaseMs, sleep, log = () => {} } = {}) {
  const f = fetchFn || globalThis.fetch;
  const timeout = sendTimeoutMs || SEND_TIMEOUT_MS;
  const attemptsMax = maxAttempts || MAX_ATTEMPTS;
  const base = retryBaseMs === undefined ? RETRY_BASE_MS : retryBaseMs;
  const wait = sleep || defaultSleep;

  async function once(token, body) {
    let res;
    try {
      res = await f(`https://graph.facebook.com/${apiVersion}/me/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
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
        transient: res.status >= 500 || res.status === 429,
      });
    }
  }

  async function withRetries(token, body) {
    for (let attempt = 1; ; attempt++) {
      try {
        await once(token, body);
        return attempt;
      } catch (e) {
        if (!(e instanceof SendError)) throw e;
        e.attempts = attempt;
        if (!e.transient || attempt >= attemptsMax) throw e;
        log({ event: 'send_retry', attempt, error: e.message, status: e.status, code: e.code, subcode: e.subcode });
        await wait(base * 2 ** (attempt - 1));
      }
    }
  }

  return {
    // Resolves with the attempts used; rejects with SendError.
    sendText: (token, psid, text) =>
      withRetries(token, { messaging_type: 'RESPONSE', recipient: { id: psid }, message: { text } }),
    // Sender actions: 'typing_on' | 'mark_seen'.
    sendAction: (token, psid, action) => withRetries(token, { recipient: { id: psid }, sender_action: action }),
  };
}

module.exports = { createMessenger, SendError, SEND_TIMEOUT_MS, MAX_ATTEMPTS, RETRY_BASE_MS };
