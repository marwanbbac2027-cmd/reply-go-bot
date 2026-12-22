'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon' };

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

// Serves /app/* from public/. Returns true when handled.
function serveStatic(req, res, pathname) {
  if (pathname === '/dashboard' || pathname === '/app') {
    res.writeHead(302, { Location: '/app/' });
    res.end();
    return true;
  }
  if (!pathname.startsWith('/app/')) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405); res.end();
    return true;
  }
  let rel = pathname.slice(5) || 'index.html';
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(ROOT, rel);
  if (!file.startsWith(ROOT + path.sep) || !TYPES[path.extname(file)]) {
    res.writeHead(404); res.end();
    return true;
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)],
      'Cache-Control': 'no-cache',
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
  return true;
}

module.exports = { serveStatic };
