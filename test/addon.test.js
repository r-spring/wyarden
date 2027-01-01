// End-to-end smoke test for addon.js (Entomatica Add-on v2 entrypoint):
// boots startAddon() against a mock Entomatica Bus v2, verifies surface announcement,
// live task ingest, loopback browser serving, and graceful stop.
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { startAddon } = require('../addon.js');

describe('addon.js (Entomatica Add-on v2 runtime)', () => {
  it('boots against mock bus, announces loopback browser surface, ingests snapshots, and stops cleanly', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wy-addon-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const endpoint = process.platform === 'win32'
      ? '\\\\.\\pipe\\wyarden-addon-test-' + process.pid + '-' + crypto.randomBytes(6).toString('hex')
      : path.join(dir, 'bus.sock');
    const token = crypto.randomBytes(32).toString('hex');
    const announcedUrls = [];

    const server = net.createServer(sock => {
      sock.on('error', () => {});
      let buf = '';
      sock.on('data', chunk => {
        buf += chunk.toString('utf8');
        let nl;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const msg = JSON.parse(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
          const send = o => {
            if (!sock.destroyed && sock.writable) sock.write(JSON.stringify(o) + '\n');
          };
          if (msg.method === 'hello') {
            send({
              id: msg.id,
              result: {
                protocol: 2,
                nonce: msg.params.nonce,
                host_version: '0.9.0',
                grant_epoch: 1,
                effective_grants: ['board.tasks', 'board.activity', 'board.multi', 'ui.panel', 'ui.slots'],
                board_scope: { kind: 'all' },
                data_dir: dir
              }
            });
          } else if (msg.method === 'boards.list') {
            send({ id: msg.id, result: { boards: [{ board_id: 'b1', name: 'Demo Board', active: true, trusted: true }] } });
          } else if (msg.method === 'snapshot') {
            const records = msg.params.topic === 'board.tasks'
              ? [{ id: 1, board_id: 'b1', title: 'Live Task', state: 'running', provider: 'claude', updated: Date.now() }]
              : [];
            send({ id: msg.id, result: { records, next: null, cut_cursor: 'e1:cut:1', grant_epoch: 1 } });
          } else if (msg.method === 'subscribe') {
            send({ id: msg.id, result: { stream: 's1', board_id: '*', topics: msg.params.topics, grant_epoch: 1 } });
          } else if (msg.method === 'control.announce_surface') {
            announcedUrls.push(msg.params.web_url);
            send({ id: msg.id, result: { announced: true, web_url: msg.params.web_url } });
          } else if (msg.method === 'ui.slot.update') {
            send({ id: msg.id, result: { updated: true } });
          } else {
            send({ id: msg.id, result: {} });
          }
        }
      });
    });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(endpoint, () => resolve(undefined));
    });
    t.after(() => server.close());

    const busFile = path.join(dir, 'bus.json');
    fs.writeFileSync(busFile, JSON.stringify({ v: 2, endpoint, pid: process.pid, token }), { mode: 0o600 });

    const runtime = await startAddon({
      env: { ...process.env, ENTOMATICA_ADDON_BUS: busFile, ENTOMATICA_ADDON_DATA_DIR: dir },
      web: true,
      reconnect: false,
      log: () => {}
    });
    t.after(() => runtime.stop());

    // Wait briefly for initial sync + surface announcement
    for (let i = 0; i < 40 && announcedUrls.length === 0; i++) {
      await new Promise(r => setTimeout(r, 25));
    }

    assert.ok(runtime.webServer && runtime.webServer.port > 0);
    assert.ok(announcedUrls.length >= 1 && announcedUrls[0].startsWith('http://127.0.0.1:'));
    assert.equal(runtime.core.status().sessions.shown, 1);

    // Fetch / from loopback server
    const status = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: runtime.webServer.port, path: '/' }, res => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
    assert.equal(status, 200);

    await runtime.stop();
    assert.equal(announcedUrls[announcedUrls.length - 1], null, 'clears announced web_url on stop');
  });
});
