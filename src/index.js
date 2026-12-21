'use strict';
const { createApp, DEFAULT_SHUTDOWN_GRACE_MS } = require('./app');
const { resolveReplyText } = require('./reply-text');

const required = ['VERIFY_TOKEN', 'APP_SECRET', 'PAGE_ACCESS_TOKEN'];
const missing = required.filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`Missing required environment variables: ${missing.join(', ')}`);
  process.exit(1);
}

const reply = resolveReplyText(process.env.AUTO_REPLY_TEXT);
if (reply.source === 'default_too_long') {
  console.warn(JSON.stringify({ event: 'auto_reply_text_too_long_using_default' }));
}
console.log(JSON.stringify({ event: 'reply_text', source: reply.source, length: [...reply.text].length }));

const app = createApp({
  verifyToken: process.env.VERIFY_TOKEN,
  appSecret: process.env.APP_SECRET,
  pageAccessToken: process.env.PAGE_ACCESS_TOKEN,
  apiVersion: process.env.GRAPH_API_VERSION || 'v21.0',
  replyText: process.env.AUTO_REPLY_TEXT,
});

const port = Number(process.env.PORT) || 3000;
app.server.listen(port, () => console.log(JSON.stringify({ event: 'listening', port })));

// Graceful shutdown on SIGTERM (host redeploy/stop) and SIGINT (Ctrl+C).
const graceMs = Number(process.env.SHUTDOWN_GRACE_MS) || DEFAULT_SHUTDOWN_GRACE_MS;
let stopping = false;
async function stop(signal) {
  if (stopping) return;
  stopping = true;
  console.log(JSON.stringify({ event: 'shutdown_start', signal, graceMs }));
  const hardStop = setTimeout(() => process.exit(1), graceMs + 2000); // safety net
  hardStop.unref();
  const { pending } = await app.shutdown({ graceMs });
  // Flush logs, then exit: 0 = everything finished, 1 = some events were cut off.
  process.stdout.write('', () => process.exit(pending ? 1 : 0));
}
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
