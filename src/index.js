'use strict';
const { createApp } = require('./app');

const required = ['VERIFY_TOKEN', 'APP_SECRET', 'PAGE_ACCESS_TOKEN'];
const missing = required.filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`Missing required environment variables: ${missing.join(', ')}`);
  process.exit(1);
}

const { server } = createApp({
  verifyToken: process.env.VERIFY_TOKEN,
  appSecret: process.env.APP_SECRET,
  pageAccessToken: process.env.PAGE_ACCESS_TOKEN,
  apiVersion: process.env.GRAPH_API_VERSION || 'v21.0',
});

const port = Number(process.env.PORT) || 3000;
server.listen(port, () => console.log(JSON.stringify({ event: 'listening', port })));
