'use strict';
const crypto = require('crypto');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function parseKey(raw) {
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  const b = Buffer.from(raw, 'base64');
  if (b.length === 32) return b;
  throw new Error('ENCRYPTION_KEY must be 32 bytes (64 hex chars or base64)');
}

// Secrets at rest (page tokens, waiting-run context) use AES-256-GCM.
// The key comes from ENCRYPTION_KEY; if absent it is derived from APP_SECRET
// (works, but rotating APP_SECRET then makes stored secrets unreadable).
function createCrypto({ encryptionKey, appSecret }) {
  let master;
  let derived = false;
  if (encryptionKey) master = parseKey(encryptionKey);
  else {
    if (!appSecret) throw new Error('no key material');
    master = Buffer.from(crypto.hkdfSync('sha256', appSecret, 'replygo', 'master-v1', 32));
    derived = true;
  }
  const sub = (label) => Buffer.from(crypto.hkdfSync('sha256', master, 'replygo', label, 32));
  const encKey = sub('enc-v1');
  const macKey = sub('mac-v1');

  function encrypt(plain) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', encKey, iv);
    const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
    return ['v1', iv, ct, c.getAuthTag()].map((p, i) => (i === 0 ? p : p.toString('base64url'))).join('.');
  }
  function decrypt(blob) {
    const [v, iv, ct, tag] = String(blob).split('.');
    if (v !== 'v1' || !iv || !ct || !tag) throw new Error('bad_ciphertext');
    const d = crypto.createDecipheriv('aes-256-gcm', encKey, Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
  }
  const hmac = (label, data) => crypto.createHmac('sha256', macKey).update(label + '\0' + data).digest('base64url');
  return { encrypt, decrypt, hmac, derived };
}

module.exports = { createCrypto, sha256 };
