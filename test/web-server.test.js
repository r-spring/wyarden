// Tests for lib/web-server.js: loopback-only binding, Host/Origin/Sec-Fetch-Site guards,
// Bearer token + single-use SSE ticket auth, dynamic CSP nonce injection, and message routing.
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { startWebServer } = require('../lib/web-server.js');

const ROOT = path.resolve(__dirname, '..');

function request(port, method, reqPath, headers = {}, body = undefined) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

describe('lib/web-server.js (loopback browser monitor server)', () => {
  it('enforces loopback Host, rejects cross-origin headers, injects CSP nonces, and authenticates SSE + POST', async t => {
    const viewerMessages = [];
    const registered = new Map();
    const fakeAdapter = {
      registerViewer: (id, sink) => registered.set(id, sink),
      unregisterViewer: id => registered.delete(id),
      handleViewerMessage: async (id, msg) => {
        viewerMessages.push({ id, msg });
        const sink = registered.get(id);
        if (sink && msg.type === 'ready') sink.send({ v: 1, type: 'hub', mode: 'entomatica', connected: true });
      }
    };

    const web = await startWebServer({ rootDir: ROOT, adapter: fakeAdapter });
    t.after(() => web.close());

    assert.equal(web.server.address().address, '127.0.0.1');
    assert.ok(web.url.includes('#token=' + web.token));

    // 1. Bad Host header rejected (DNS rebinding guard)
    const badHost = await request(web.port, 'GET', '/', { Host: 'evil.example.com:' + web.port });
    assert.equal(badHost.status, 421);

    // 2. Cross-origin Origin / Sec-Fetch-Site rejected
    const badOrigin = await request(web.port, 'GET', '/', { Host: '127.0.0.1:' + web.port, Origin: 'https://evil.example.com' });
    assert.equal(badOrigin.status, 403);
    const badSfs = await request(web.port, 'GET', '/', { Host: '127.0.0.1:' + web.port, 'Sec-Fetch-Site': 'cross-site' });
    assert.equal(badSfs.status, 403);

    // 3. GET / serves ui/page.html with nonce CSP, connect-src 'self', and wyarden-web meta tag
    const page = await request(web.port, 'GET', '/', { Host: '127.0.0.1:' + web.port });
    assert.equal(page.status, 200);
    assert.match(page.body, /<meta name="wyarden-web" content="1">/);
    assert.match(page.body, /connect-src 'self'/);
    assert.doesNotMatch(page.body, /\{\{nonce\}\}|\{\{csp\}\}|\{\{base\}\}/);

    // 4. Media path traversal blocked, valid media asset served
    const traversal = await request(web.port, 'GET', '/media/..%2Fpackage.json', { Host: '127.0.0.1:' + web.port });
    assert.equal(traversal.status, 404);
    const modelJs = await request(web.port, 'GET', '/media/model.js', { Host: '127.0.0.1:' + web.port });
    assert.equal(modelJs.status, 200);

    // 5. Unauthenticated /api/ticket and /api/message rejected (401)
    assert.equal((await request(web.port, 'POST', '/api/ticket', { Host: '127.0.0.1:' + web.port })).status, 401);
    assert.equal((await request(web.port, 'POST', '/api/message', { Host: '127.0.0.1:' + web.port }, '{}')).status, 401);

    // 6. Mint single-use SSE ticket with valid Bearer token
    const tickRes = await request(web.port, 'POST', '/api/ticket', {
      Host: '127.0.0.1:' + web.port,
      Authorization: 'Bearer ' + web.token
    });
    assert.equal(tickRes.status, 200);
    const { ticket } = JSON.parse(tickRes.body);
    assert.ok(typeof ticket === 'string' && ticket.length >= 32);

    // 7. Connect SSE with ticket and verify immediate hydrate + connected event
    const sseChunks = [];
    const sseReq = http.request({
      host: '127.0.0.1',
      port: web.port,
      method: 'GET',
      path: '/api/events?ticket=' + encodeURIComponent(ticket),
      headers: { Host: '127.0.0.1:' + web.port }
    });
    const sseConnected = new Promise(resolve => {
      sseReq.on('response', res => {
        assert.equal(res.statusCode, 200);
        res.on('data', chunk => {
          sseChunks.push(chunk.toString('utf8'));
          if (sseChunks.join('').includes('"type":"hub"')) resolve(undefined);
        });
      });
    });
    sseReq.end();
    await sseConnected;

    // 8. Reusing the same single-use ticket fails (401)
    const reuse = await request(web.port, 'GET', '/api/events?ticket=' + encodeURIComponent(ticket), {
      Host: '127.0.0.1:' + web.port
    });
    assert.equal(reuse.status, 401);

    // 9. Authenticated POST /api/message forwards cleanly; prototype-pollution JSON rejected (400)
    const okPost = await request(web.port, 'POST', '/api/message', {
      Host: '127.0.0.1:' + web.port,
      Authorization: 'Bearer ' + web.token,
      'Content-Type': 'application/json'
    }, JSON.stringify({ v: 1, type: 'scope', scope: 'all' }));
    assert.equal(okPost.status, 200);
    assert.ok(viewerMessages.some(m => m.msg.type === 'scope' && m.msg.scope === 'all'));

    const polluted = await request(web.port, 'POST', '/api/message', {
      Host: '127.0.0.1:' + web.port,
      Authorization: 'Bearer ' + web.token,
      'Content-Type': 'application/json'
    }, '{"__proto__":{"pwn":true}}');
    assert.equal(polluted.status, 400);

    sseReq.destroy();
  });
});
