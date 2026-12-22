'use strict';
// Wires the dashboard/flow platform together and exposes the hooks createApp() uses.
const { openDb } = require('./db');
const { createStore } = require('./store');
const { createCrypto } = require('./crypto');
const { createAuth, bootstrapAdmin } = require('./auth');
const { createMessenger } = require('./messenger');
const { createRunner } = require('./flow/runner');
const { createFacebook } = require('./facebook');
const { createApi } = require('./api');
const { resolveReplyText } = require('./reply-text');

function createPlatform(env, deps = {}) {
  const log = deps.log || (() => {});
  const now = deps.now || Date.now;
  const db = deps.db || openDb(env.DB_PATH || './data/replygo.db');
  const store = createStore(db, { now });
  const crypto = createCrypto({ encryptionKey: env.ENCRYPTION_KEY, appSecret: env.APP_SECRET });
  const admin = bootstrapAdmin(store, { username: env.ADMIN_USERNAME || 'admin', password: env.ADMIN_PASSWORD });
  const messenger = createMessenger({ fetch: deps.fetch, apiVersion: env.GRAPH_API_VERSION || 'v21.0', sleep: deps.sleep, retryBaseMs: deps.retryBaseMs, log });
  const runner = createRunner({
    store, crypto, messenger, log, now, random: deps.random,
    envToken: env.PAGE_ACCESS_TOKEN,
    envFallbackText: resolveReplyText(env.AUTO_REPLY_TEXT).text,
    tickMs: deps.tickMs,
  });
  const auth = createAuth({ store, crypto, secureCookies: env.COOKIE_SECURE === '1', now });
  const facebook = createFacebook({
    config: { appId: env.FB_APP_ID, appSecret: env.APP_SECRET, redirectUri: env.FB_REDIRECT_URI, apiVersion: env.GRAPH_API_VERSION },
    store, crypto, fetch: deps.fetch, log,
  });
  const api = createApi({
    store, auth, runner, facebook, messenger, crypto, now,
    bootstrapStatus: () => ({ envTokenConfigured: !!env.PAGE_ACCESS_TOKEN }),
  });
  let pruneTimer = null;
  return {
    store, crypto, runner, admin,
    onMessage: (m) => runner.onMessage(m),
    fallback: (p) => runner.fallback(p),
    recordFallback: (p, ok) => runner.recordFallback(p, ok),
    http: (req, res, url) => api.handle(req, res, url),
    start() {
      runner.start();
      store.prune();
      pruneTimer = setInterval(() => { try { store.prune(); } catch (e) { log({ event: 'prune_error', error: e.message }); } }, 60 * 60 * 1000);
      pruneTimer.unref();
    },
    async stop() {
      if (pruneTimer) clearInterval(pruneTimer);
      await runner.stop();
    },
  };
}

module.exports = { createPlatform };
