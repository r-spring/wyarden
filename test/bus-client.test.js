// Integration tests for lib/bus-client.js against a real Unix-socket / Windows-named-pipe mock Entomatica Bus v2.
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { createBusClient, readBusDescriptor, BusError } = require('../lib/bus-client.js');

function tempEndpoint(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wy-bus-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const endpoint = process.platform === 'win32'
    ? '\\\\.\\pipe\\wyarden-test-' + process.pid + '-' + crypto.randomBytes(6).toString('hex')
    : path.join(dir, 'bus.sock');
  return { dir, endpoint };
}

function startMockBus(t, handler) {
  const { dir, endpoint } = tempEndpoint(t);
  const token = crypto.randomBytes(32).toString('hex');
  /** @type {Set<net.Socket>} */
  const sockets = new Set();
  const server = net.createServer(sock => {
    sock.on('error', () => {});
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    let buf = '';
    sock.on('data', chunk => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        const send = obj => {
          if (!sock.destroyed && sock.writable) sock.write(JSON.stringify(obj) + '\n');
        };
        handler(msg, send, sock, token);
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, () => {
      const busFile = path.join(dir, 'bus.json');
      fs.writeFileSync(busFile, JSON.stringify({ v: 2, endpoint, pid: process.pid, token }), { mode: 0o600 });
      t.after(() => {
        for (const s of sockets) s.destroy();
        server.close();
      });
      resolve({
        dir,
        endpoint,
        token,
        busFile,
        pushAll: obj => { for (const s of sockets) s.write(JSON.stringify(obj) + '\n'); },
        closeAll: () => { for (const s of sockets) s.destroy(); }
      });
    });
  });
}

describe('lib/bus-client.js (Entomatica Add-on Bus v2 SDK)', () => {
  it('reads bus.json safely and rejects missing or malformed descriptors', t => {
    const { dir } = tempEndpoint(t);
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, '{"v":2,"endpoint":"","token":"short"}');
    assert.equal(readBusDescriptor(bad), null);
    assert.equal(readBusDescriptor(path.join(dir, 'nope.json')), null);
  });

  it('completes hello handshake, paginated snapshotAll, subscribe/event/ack, health probe, ui.event, and shutdown', async t => {
    const seen = [];
    const mock = await startMockBus(t, (msg, send, _sock, token) => {
      seen.push(msg);
      if (msg.method === 'hello') {
        assert.equal(msg.params.protocol, 2);
        assert.equal(msg.params.token, token);
        assert.equal(msg.params.addon_id, 'entomatica.wyarden');
        send({
          id: msg.id,
          result: {
            protocol: 2,
            nonce: msg.params.nonce,
            host_version: '0.9.0',
            grant_epoch: 3,
            effective_grants: ['board.tasks', 'board.activity', 'board.multi', 'ui.panel', 'ui.slots'],
            board_scope: { kind: 'all' },
            data_dir: '/tmp/wyarden-data'
          }
        });
        return;
      }
      if (msg.method === 'boards.list') {
        send({ id: msg.id, result: { boards: [{ board_id: 'b1', name: 'Entomatica', active: true, trusted: true }] } });
        return;
      }
      if (msg.method === 'snapshot') {
        if (!msg.params.page) {
          send({ id: msg.id, result: { records: [{ id: 1 }], next: 'p2', cut_cursor: 'e3:cut:1', grant_epoch: 3 } });
        } else {
          send({ id: msg.id, result: { records: [{ id: 2 }], next: null, cut_cursor: 'e3:cut:2', grant_epoch: 3 } });
        }
        return;
      }
      if (msg.method === 'subscribe') {
        send({ id: msg.id, result: { stream: 's1', board_id: msg.params.board_id, topics: msg.params.topics, grant_epoch: 3 } });
        return;
      }
      if (msg.method === 'ack') {
        send({ id: msg.id, result: { cursor: 'e3:1:q' + msg.params.seq } });
        return;
      }
      if (msg.method === 'control.announce_surface') {
        send({ id: msg.id, result: { announced: true, web_url: msg.params.web_url } });
        return;
      }
      if (msg.method === 'inspect.tool') {
        send({ id: msg.id, error: { code: 'denied', retryable: false, detail: 'inspect.ondemand not granted' } });
      }
    });

    const client = createBusClient({
      addonId: 'entomatica.wyarden',
      version: '2.0.0',
      busFile: mock.busFile,
      reconnect: false
    });
    t.after(() => client.close());

    const hello = await client.start();
    assert.equal(hello.host_version, '0.9.0');
    assert.equal(client.isConnected(), true);
    assert.equal(client.hasGrant('board.tasks'), true);
    assert.equal(client.hasGrant('inspect.ondemand'), false);
    assert.equal(client.grantEpoch(), 3);

    const boards = await client.boardsList();
    assert.equal(boards.boards.length, 1);

    const snap = await client.snapshotAll('*', 'board.tasks');
    assert.deepEqual(snap.records, [{ id: 1 }, { id: 2 }]);
    assert.equal(snap.cut_cursor, 'e3:cut:2');

    const sub = await client.subscribe('*', ['board.tasks', 'board.activity'], snap.cut_cursor);
    assert.equal(sub.stream, 's1');

    // Host pushes live event + ui.event + grants.changed + health probe
    const gotEvents = [];
    const gotUi = [];
    const gotGrants = [];
    client.on('event', e => gotEvents.push(e));
    client.on('ui.event', e => gotUi.push(e));
    client.on('grants.changed', g => gotGrants.push(g));

    mock.pushAll({ method: 'event', params: { stream: 's1', seq: 1, board_id: 'b1', topic: 'board.tasks', op: 'upsert', record: { id: 3 } } });
    mock.pushAll({ method: 'ui.event', params: { source: 'panel', panel_id: 'monitor', event: 'panel_opened', payload: {} } });
    mock.pushAll({ method: 'grants.changed', params: { grant_epoch: 4, effective_grants: ['board.tasks'], board_scope: { kind: 'all' }, reason: 'updated' } });
    mock.pushAll({ id: 'hb-1', method: 'health', params: {} });

    await new Promise(r => setTimeout(r, 40));
    assert.equal(gotEvents.length, 1);
    assert.equal(gotUi.length, 1);
    assert.equal(gotGrants.length, 1);
    assert.equal(client.grantEpoch(), 4);
    assert.equal(client.hasGrant('board.activity'), false, 'revoked grant updated immediately');

    const healthReply = seen.find(m => m.id === 'hb-1');
    assert.ok(healthReply && healthReply.result.state === 'active', 'auto-replied to host health probe');

    // Surface announcement
    const ann = await client.announceSurface('http://127.0.0.1:43210/#token=abc');
    assert.equal(ann.announced, true);

    // Typed BusError on denied RPC
    await assert.rejects(
      () => client.inspectTool({ board_id: 'b1', task_id: 1, call_id: 'c1' }),
      err => err instanceof BusError && err.code === 'denied' && err.retryable === false
    );

    // Host shutdown notification closes client cleanly
    let shutdownSeen = false;
    client.on('shutdown', () => { shutdownSeen = true; });
    mock.pushAll({ id: 'sd-1', method: 'shutdown', params: { reason: 'stop' } });
    await new Promise(r => setTimeout(r, 40));
    assert.equal(shutdownSeen, true);
    assert.ok(seen.some(m => m.id === 'sd-1' && m.result));
  });
});
