'use strict';
const crypto = require('crypto');

// Verifies Meta's X-Hub-Signature-256 header against the RAW request body.
function verifySignature(rawBody, header, appSecret) {
  if (!appSecret || typeof header !== 'string' || !header.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest();
  let given;
  try {
    given = Buffer.from(header.slice(7), 'hex');
  } catch {
    return false;
  }
  if (given.length !== expected.length) return false;
  return crypto.timingSafeEqual(given, expected);
}

module.exports = { verifySignature };
