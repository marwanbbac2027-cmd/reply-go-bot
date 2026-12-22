'use strict';
// Official Facebook Login (OAuth 2.0 code flow) for connecting a Page.
// Page tokens never leave the backend: they are stored AES-256-GCM encrypted.
// NOTE: not verified against live Meta from this repo's tests (mocked fetch only).
const crypto = require('crypto');
const { sha256 } = require('./crypto');

const STATE_TTL = 10 * 60 * 1000;
const PENDING_TTL = 15 * 60 * 1000;
const DEFAULT_SCOPES = ['pages_show_list', 'pages_messaging'];

function createFacebook({ config, store, crypto: c, fetch: fetchFn = globalThis.fetch, log = () => {} }) {
  const v = config.apiVersion || 'v21.0';
  const scopes = config.scopes || DEFAULT_SCOPES;
  const configured = () => !!(config.appId && config.appSecret && config.redirectUri);

  function loginUrl() {
    if (!configured()) return null;
    const state = crypto.randomBytes(24).toString('base64url');
    store.oauth.addState(sha256(state), STATE_TTL);
    const p = new URLSearchParams({ client_id: config.appId, redirect_uri: config.redirectUri, state, scope: scopes.join(','), response_type: 'code' });
    return `https://www.facebook.com/${v}/dialog/oauth?${p}`;
  }

  async function graph(path, params, token) {
    const res = await fetchFn(`https://graph.facebook.com/${v}/${path}?${new URLSearchParams(params)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      let code;
      try { const e = (await res.json()).error; code = e && e.code; } catch { /* ignore */ }
      throw Object.assign(new Error('graph_error'), { status: res.status, code });
    }
    return res.json();
  }

  // Handles the redirect from Facebook. Never logs codes/tokens.
  async function handleCallback({ code, state, error }) {
    if (error) return { ok: false, error: 'denied' };
    if (!configured()) return { ok: false, error: 'not_configured' };
    if (!code || !state || !store.oauth.takeState(sha256(String(state)))) return { ok: false, error: 'bad_state' };
    try {
      const short = await graph('oauth/access_token', { client_id: config.appId, client_secret: config.appSecret, redirect_uri: config.redirectUri, code });
      let userToken = short.access_token;
      if (!userToken) return { ok: false, error: 'no_token' };
      try {
        const long = await graph('oauth/access_token', { grant_type: 'fb_exchange_token', client_id: config.appId, client_secret: config.appSecret, fb_exchange_token: userToken });
        if (long.access_token) userToken = long.access_token;
      } catch { /* the short-lived token still yields page tokens */ }
      const acc = await graph('me/accounts', { fields: 'id,name,access_token', limit: '100' }, userToken);
      const pages = (acc.data || []).filter((p) => p && p.id && p.access_token).map((p) => ({ id: String(p.id), name: String(p.name || p.id).slice(0, 120), token: p.access_token }));
      store.oauth.setPending(c.encrypt(JSON.stringify(pages)), PENDING_TTL);
      return { ok: true, count: pages.length };
    } catch (e) {
      store.errors.add('facebook_oauth', 'graph_error', `status=${e.status || ''} code=${e.code || ''}`);
      log({ event: 'oauth_failed', status: e.status, code: e.code });
      return { ok: false, error: 'graph_error' };
    }
  }

  function pending() {
    const row = store.oauth.getPending();
    if (!row) return [];
    try { return JSON.parse(c.decrypt(row.data_enc)); } catch { return []; }
  }
  const pendingPublic = () => pending().map((p) => ({ id: p.id, name: p.name }));

  function connect(fbPageId) {
    const p = pending().find((x) => x.id === String(fbPageId));
    if (!p) return null;
    const row = store.pages.connect({ fbPageId: p.id, name: p.name, tokenEnc: c.encrypt(p.token) });
    store.oauth.clearPending();
    return row;
  }

  return { configured, loginUrl, handleCallback, pendingPublic, connect };
}

module.exports = { createFacebook };
