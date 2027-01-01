// @ts-check
/* Wyarden 3D monitor: optional loopback-only browser server (`127.0.0.1:0`).
 *
 * Gives CLI-only Entomatica users and Windows multi-monitor users instant browser access to the
 * exact same `ento-adapter` stream and UI as the embedded Entomatica VS Code panel:
 *   - Strictly binds `127.0.0.1` on an ephemeral port (`0`), never `0.0.0.0`.
 *   - Enforces exact `Host` header validation (`127.0.0.1:<port>` / `localhost:<port>`) to prevent
 *     DNS rebinding, and rejects cross-origin `Origin` / `Sec-Fetch-Site` requests.
 *   - Per-run 256-bit hex bearer token passed in the URL fragment (`/#token=<hex>`), NEVER logged
 *     in HTTP query strings: `POST /api/ticket` (Bearer auth) mints a single-use short-lived SSE
 *     ticket for `GET /api/events?ticket=<t>`, and `POST /api/message` sends UI messages with
 *     `Authorization: Bearer <token>`.
 *   - Injects per-request CSP nonces + `<meta name="wyarden-web" content="1">` + `connect-src 'self'`
 *     into `ui/page.html` and serves `media/*` assets safely with zero path traversal.
 */
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const contract = require('./contract.js');

const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 4 * 1024 * 1024;          // supports replay import/export bundles
const TICKET_TTL_MS = 30_000;
const MAX_TICKETS = 64;
const MAX_CLIENTS = 16;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8'
};

/**
 * Render `ui/page.html` for loopback browser hosting with per-request CSP nonces and web meta flag.
 * @param {string} template
 * @param {string} nonce
 */
function renderWebHtml(template, nonce) {
  const csp = [
    "default-src 'none'",
    "script-src 'nonce-" + nonce + "'",
    "style-src 'self' 'nonce-" + nonce + "' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'"
  ].join('; ');

  let html = template
    .replace(/<meta\s+http-equiv="Content-Security-Policy"\s+content="[^"]*"\s*\/?>/i,
      '<meta http-equiv="Content-Security-Policy" content="' + csp + '">')
    .split('{{csp}}').join(csp)
    .split('{{nonce}}').join(nonce)
    .split('{{base}}/').join('/media/')
    .split('{{base}}').join('/media')
    .replace(/(href|src)="\.\.\/media\//g, '$1="/media/')
    .replace(/<script\b(?![^>]*\bnonce=)([^>]*)>/gi, '<script nonce="' + nonce + '"$1>');

  if (!html.includes('name="wyarden-web"')) {
    const metaTag = '<meta name="wyarden-web" content="1">';
    html = html.includes('</head>') ? html.replace('</head>', '  ' + metaTag + '\n</head>') : metaTag + '\n' + html;
  }
  return html;
}

/**
 * Start the loopback browser server.
 * @param {{
 *   rootDir: string,
 *   adapter: any,
 *   port?: number,
 *   token?: string,
 *   log?: (level: string, msg: string) => void
 * }} options
 */
function startWebServer({ rootDir, adapter, port = 0, token = crypto.randomBytes(32).toString('hex'), log = () => {} }) {
  const uiHtmlPath = path.join(rootDir, 'ui', 'page.html');
  const mediaDir = path.join(rootDir, 'media');
  /** @type {Map<string, number>} ticket -> expiresAt */
  const tickets = new Map();
  /** @type {Map<string, http.ServerResponse>} viewerId -> SSE response */
  const clients = new Map();
  let clientSeq = 0;

  function pruneTickets(t) {
    for (const [k, exp] of tickets) if (exp <= t) tickets.delete(k);
  }

  function validHost(req, actualPort) {
    const h = String(req.headers.host || '');
    return h === HOST + ':' + actualPort || h === 'localhost:' + actualPort;
  }

  function validSameOrigin(req, actualPort) {
    const sfs = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (sfs && sfs !== 'same-origin' && sfs !== 'none') return false;
    const origin = String(req.headers.origin || '');
    if (origin && origin !== 'http://' + HOST + ':' + actualPort && origin !== 'http://localhost:' + actualPort) {
      return false;
    }
    return true;
  }

  function hasValidBearer(req) {
    const auth = String(req.headers.authorization || '');
    if (!auth.startsWith('Bearer ')) return false;
    return contract.sameText(auth.slice(7).trim(), token);
  }

  function sendJson(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(body);
  }

  function sendText(res, code, text, contentType = 'text/plain; charset=utf-8') {
    res.writeHead(code, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(text);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      /** @type {Buffer[]} */
      const chunks = [];
      let total = 0;
      req.on('data', chunk => {
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          reject(Object.assign(new Error('Body too large'), { statusCode: 413 }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  const server = http.createServer(async (req, res) => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    if (!validHost(req, actualPort)) return sendText(res, 421, 'Invalid Host');
    if (!validSameOrigin(req, actualPort)) return sendText(res, 403, 'Cross-origin request refused');

    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://' + HOST + ':' + actualPort);
    } catch {
      return sendText(res, 400, 'Bad URL');
    }
    const pathname = parsedUrl.pathname;

    // 1. Mint a single-use SSE ticket via Bearer token
    if (pathname === '/api/ticket') {
      if (req.method !== 'POST') return sendText(res, 405, 'Method Not Allowed');
      if (!hasValidBearer(req)) return sendText(res, 401, 'Unauthorized');
      const now = Date.now();
      pruneTickets(now);
      if (tickets.size >= MAX_TICKETS) tickets.delete(tickets.keys().next().value);
      const ticket = crypto.randomBytes(24).toString('hex');
      tickets.set(ticket, now + TICKET_TTL_MS);
      return sendJson(res, 200, { ticket });
    }

    // 2. SSE stream authenticated by single-use ticket
    if (pathname === '/api/events') {
      if (req.method !== 'GET') return sendText(res, 405, 'Method Not Allowed');
      const ticket = parsedUrl.searchParams.get('ticket') || '';
      const now = Date.now();
      pruneTickets(now);
      const exp = tickets.get(ticket);
      if (!exp || exp <= now) return sendText(res, 401, 'Invalid or expired ticket');
      tickets.delete(ticket);

      if (clients.size >= MAX_CLIENTS) return sendText(res, 503, 'Too many open monitor tabs');

      const viewerId = 'web-' + (++clientSeq);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        'Connection': 'keep-alive',
        'X-Content-Type-Options': 'nosniff'
      });
      res.write('event: connected\ndata: ' + JSON.stringify({ viewerId }) + '\n\n');
      clients.set(viewerId, res);

      adapter.registerViewer(viewerId, {
        kind: 'web',
        send: message => {
          if (res.writableEnded || res.destroyed) return;
          res.write('data: ' + JSON.stringify(message) + '\n\n');
        }
      });
      // Immediately hydrate the new SSE viewer so an early `ready` POST before EventSource opens is never missed.
      adapter.handleViewerMessage(viewerId, { v: 1, type: 'ready' }).catch(err => {
        log('warn', 'initial web viewer hydrate failed: ' + (err instanceof Error ? err.message : String(err)));
      });

      const keepAlive = setInterval(() => {
        if (!res.writableEnded && !res.destroyed) res.write(': keepalive\n\n');
      }, 25_000);
      if (keepAlive.unref) keepAlive.unref();

      req.on('close', () => {
        clearInterval(keepAlive);
        clients.delete(viewerId);
        adapter.unregisterViewer(viewerId);
      });
      return;
    }

    // 3. Outbound UI messages from browser -> adapter
    if (pathname === '/api/message') {
      if (req.method !== 'POST') return sendText(res, 405, 'Method Not Allowed');
      if (!hasValidBearer(req)) return sendText(res, 401, 'Unauthorized');
      try {
        const raw = await readBody(req);
        const msg = JSON.parse(raw, (k, v) => {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') throw new Error('forbidden key');
          return v;
        });
        if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return sendText(res, 400, 'JSON object required');
        const viewerId = String(req.headers['x-wyarden-viewer'] || [...clients.keys()][0] || 'web-1');
        if (!clients.has(viewerId) && clients.size > 0) {
          // Route to first active SSE viewer if header omitted
          await adapter.handleViewerMessage([...clients.keys()][0], msg);
        } else {
          await adapter.handleViewerMessage(viewerId, msg);
        }
        return sendJson(res, 200, { ok: true });
      } catch (err) {
        const code = err && typeof err === 'object' && 'statusCode' in err ? Number(err.statusCode) : 400;
        return sendText(res, code || 400, err instanceof Error ? err.message : 'Bad Request');
      }
    }

    // 4. Static HTML and media assets (GET / HEAD only)
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method Not Allowed');
    if (pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }

    if (pathname === '/' || pathname === '/page.html' || pathname === '/ui/page.html') {
      try {
        const template = fs.readFileSync(uiHtmlPath, 'utf8');
        const nonce = crypto.randomBytes(18).toString('base64url');
        const html = renderWebHtml(template, nonce);
        res.writeHead(200, {
          'Content-Type': MIME['.html'],
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer'
        });
        return res.end(req.method === 'HEAD' ? undefined : html);
      } catch (err) {
        log('warn', 'failed to serve ui/page.html: ' + (err instanceof Error ? err.message : String(err)));
        return sendText(res, 500, 'Monitor page unavailable');
      }
    }

    const mediaMatch = /^\/media\/([A-Za-z0-9._-]+)$/.exec(pathname);
    if (mediaMatch && !mediaMatch[1].startsWith('.')) {
      const full = path.join(mediaDir, mediaMatch[1]);
      try {
        const stat = fs.lstatSync(full);
        if (stat.isFile()) {
          const ext = path.extname(full).toLowerCase();
          res.writeHead(200, {
            'Content-Type': MIME[ext] || 'application/octet-stream',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff'
          });
          return res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(full));
        }
      } catch { /* fall through to 404 */ }
    }

    return sendText(res, 404, 'Not Found');
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      const baseUrl = 'http://' + HOST + ':' + boundPort + '/';
      const url = baseUrl + '#token=' + token;
      resolve({
        server,
        port: boundPort,
        token,
        baseUrl,
        url,
        close: () => new Promise(done => {
          for (const res of clients.values()) { try { res.end(); } catch { /* ignore */ } }
          clients.clear();
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          server.close(() => done(undefined));
        })
      });
    });
  });
}

module.exports = { startWebServer, renderWebHtml, HOST };
