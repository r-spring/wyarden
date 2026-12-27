'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const {
  createEntomaticaAdapter,
  busFilePath,
  readBusInfo,
  pipePath,
  translateBusEvent,
  MAX_FRAME_BYTES
} = require('../lib/entomatica-adapter.js');
const { createEmbeddedBridge } = require('../lib/embedded-bridge.js');
const { createHubCore, RANK } = require('../lib/hub-core.js');
const M = require('../media/model.js');

const ALL_PROC_KINDS = [
  'asks', 'provider', 'test', 'build', 'server', 'git', 'install',
  'mcp', 'browser', 'search', 'script', 'shell', 'session', 'other'
];

function makeTempEndpoint() {
  const tag = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  if (process.platform === 'win32') {
    const bare = `entomatica-bus-test-${tag}.sock`;
    return { bare, full: `\\\\.\\pipe\\${bare}`, cleanup: () => {} };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wy-bus-'));
  const sock = path.join(dir, 'bus.sock');
  return { bare: sock, full: sock, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function waitFor(pred, label, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (pred()) { resolve(undefined); return; }
      if (Date.now() > deadline) { reject(new Error('timed out waiting for ' + label)); return; }
      setTimeout(tick, 10);
    };
    tick();
  });
}

function startMockBus(token, opts = {}) {
  const ep = makeTempEndpoint();
  /** @type {net.Socket[]} */
  const sockets = [];
  /** @type {Array<Record<string, any>>} */
  const received = [];
  /** @type {Array<(msg: any, sock: net.Socket) => void>} */
  const waiters = [];

  const send = (sock, obj) => {
    if (!sock.destroyed) sock.write(JSON.stringify(obj) + '\n', 'utf8');
  };

  const server = net.createServer(sock => {
    sockets.push(sock);
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', chunk => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        received.push(msg);
        for (const fn of waiters) fn(msg, sock);

        if (msg.method === 'hello') {
          assert.equal(msg.params.protocol, 2);
          assert.equal(msg.params.token, token);
          const nonce = opts.badNonce ? 'wrong-nonce' : msg.params.nonce;
          send(sock, {
            id: msg.id,
            result: {
              protocol: 2,
              nonce,
              host_version: '2.0.0-test',
              grant_epoch: 1,
              effective_grants: ['board.tasks', 'board.processes', 'board.activity', 'action.focus', 'inspect.ondemand', 'board.multi', 'ui.slots'],
              board_scope: '*',
              data_dir: null,
              retention: 'volatile',
              boards: [{ board_id: 'main', name: 'Main Board', active: true, trusted: true, task_count: 1 }],
              ui_host: { kind: 'vscode' }
            }
          });
        } else if (msg.method === 'subscribe') {
          send(sock, {
            id: msg.id,
            result: { stream: 'st-1', board_id: msg.params.board_id, topics: msg.params.topics, grant_epoch: 1 }
          });
        } else if (msg.method === 'ack') {
          send(sock, { id: msg.id, result: { cursor: `cur-${msg.params.seq}` } });
        } else if (msg.method === 'focus.session') {
          send(sock, { id: msg.id, result: { focused: true, place: 'panel' } });
        } else if (msg.method === 'inspect.terminal') {
          send(sock, { id: msg.id, result: { lines: ['ok line 1', 'ok line 2'], redacted: true, live: true } });
        } else if (msg.method === 'boards.list') {
          send(sock, { id: msg.id, result: { boards: [{ board_id: 'main', name: 'Main Board', task_count: 1 }] } });
        } else if (msg.method === 'ui.slot.update') {
          send(sock, { id: msg.id, result: { ok: true } });
        } else if (msg.method === 'unsubscribe') {
          send(sock, { id: msg.id, result: {} });
        }
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(ep.full, () => {
      resolve({
        endpoint: ep.bare,
        fullEndpoint: ep.full,
        received,
        sockets,
        sendToAll: obj => { for (const s of sockets) send(s, obj); },
        waitForMsg: pred => new Promise((res, rej) => {
          const hit = received.find(pred);
          if (hit) { res(hit); return; }
          const timer = setTimeout(() => rej(new Error('mock bus timeout')), 2000);
          timer.unref?.();
          waiters.push(msg => {
            if (pred(msg)) { clearTimeout(timer); res(msg); }
          });
        }),
        close: () => new Promise(res => {
          for (const s of sockets) s.destroy();
          server.close(() => { ep.cleanup(); res(undefined); });
        })
      });
    });
  });
}

describe('Entomatica v2 manifest, adapter, hub-core rank, and embedded bridge', () => {
  it('ships a valid Manifest v2 matching the native add-on specification', () => {
    const manifestPath = path.resolve(__dirname, '..', 'manifest.json');
    const raw = fs.readFileSync(manifestPath, 'utf8');
    assert.ok(Buffer.byteLength(raw, 'utf8') <= 65536);
    const manifest = JSON.parse(raw);
    assert.equal(manifest.schema, 2);
    assert.equal(manifest.id, 'wyarden.monitor-3d');
    assert.equal(manifest.mode, 'companion');
    assert.equal(manifest.entry, undefined);
    assert.equal(manifest.ui.panels[0].entry, 'ui/page.html');
    assert.deepEqual(
      manifest.ui.slots.map(s => s.mount),
      ['bar.pill', 'card.badge', 'settings.section']
    );
    assert.equal(manifest.storage.default_retention, 'volatile');
    assert.ok(manifest.requires.includes('board.tasks'));
    assert.ok(manifest.requires.includes('board.processes'));
    assert.ok(manifest.requires.includes('board.activity'));
    assert.ok(manifest.requires.includes('action.focus'));
    assert.ok(manifest.requires.includes('ui.panel'));
  });

  it('resolves busFilePath, pipePath, and validates bus.json while rejecting symlinks', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wy-busfile-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const file = busFilePath(dir);
    assert.equal(file, path.join(dir, 'addons', 'bus.json'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ v: 2, endpoint: 'entomatica-bus-abc.sock', token: 'tok-synthetic-123' }));
    const info = readBusInfo(file);
    assert.deepEqual(info, { v: 2, endpoint: 'entomatica-bus-abc.sock', token: 'tok-synthetic-123' });

    if (process.platform === 'win32') {
      assert.equal(pipePath('entomatica-bus-abc.sock'), '\\\\.\\pipe\\entomatica-bus-abc.sock');
      assert.equal(pipePath('\\\\.\\pipe\\already-full'), '\\\\.\\pipe\\already-full');
    } else {
      assert.equal(pipePath('/tmp/entomatica.sock'), '/tmp/entomatica.sock');
    }

    const link = path.join(dir, 'addons', 'link.json');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(file, link);
      symlinkCreated = true;
    } catch {
      // Unprivileged Windows environments may disallow symlinks.
    }
    if (symlinkCreated) {
      assert.throws(() => readBusInfo(link), /regular file/);
    }
  });

  it('completes Bus v2 handshake, subscribe, streaming, delete, gap, grants.changed, ack, health, focus, and inspect', async t => {
    const token = 'tok-' + crypto.randomBytes(8).toString('hex');
    const bus = await startMockBus(token);
    t.after(() => bus.close());

    const events = [];
    const gaps = [];
    const grantChanges = [];
    const states = [];

    const adapter = createEntomaticaAdapter({
      endpoint: bus.endpoint,
      token,
      reconnectMs: 0,
      onEvent: evt => events.push(evt),
      onGap: p => gaps.push(p),
      onGrantsChanged: p => grantChanges.push(p),
      onState: s => states.push(s)
    });
    t.after(() => adapter.close());

    const hello = await adapter.connect();
    assert.equal(hello.protocol, 2);
    assert.equal(adapter.state, 'connected');
    assert.ok(states.includes('connected'));

    const sub = await adapter.subscribe('main', ['board.tasks', 'board.processes', 'board.activity']);
    assert.equal(sub.stream, 'st-1');

    // Stream task upsert (provider codex), process start, process end via op: delete, activity call/resource/clash/context.
    bus.sendToAll({
      method: 'event',
      params: {
        stream: 'st-1', seq: 1, board_id: 'main', topic: 'board.tasks', op: 'upsert', revision: 1, grant_epoch: 1,
        record: { id: 109, title: 'Bus v2 adapter', state: 'running', provider: 'codex', model: 'gpt-5', effort: 'high', attention: 'working', updated: 1766820420 }
      }
    });
    bus.sendToAll({
      method: 'event',
      params: {
        stream: 'st-1', seq: 2, board_id: 'main', topic: 'board.processes', op: 'upsert', revision: 1, grant_epoch: 1,
        record: { task_id: 109, id: 'p-1', parent: null, pid: 4242, program: 'node', kind: 'test', doing: 'Runs unit tests', command: 'node --test', state: 'running', started: 1766820420100, ended: null, exit: null, watched: true, shared: false }
      }
    });
    bus.sendToAll({
      method: 'event',
      params: {
        stream: 'st-1', seq: 3, board_id: 'main', topic: 'board.processes', op: 'delete', revision: 2, grant_epoch: 1,
        record: { task_id: 109, id: 'p-1', pid: 4242, program: 'node', kind: 'test', state: 'ended', ended: 1766820420900, exit: 0 }
      }
    });
    bus.sendToAll({
      method: 'event',
      params: {
        stream: 'st-1', seq: 4, board_id: 'main', topic: 'board.activity', op: 'upsert', revision: 1, grant_epoch: 1,
        record: { variant: 'call', task_id: 109, call_id: 'c-1', phase: 'start', kind: 'tool', name: 'Read', at: 1766820420200 }
      }
    });
    bus.sendToAll({
      method: 'event',
      params: {
        stream: 'st-1', seq: 5, board_id: 'main', topic: 'board.activity', op: 'upsert', revision: 1, grant_epoch: 1,
        record: { variant: 'clash', resource_target: 'src/index.js', task_ids: [109, 110], op: 'write', first_at: 1000, last_at: 2000 }
      }
    });
    bus.sendToAll({
      method: 'gap',
      params: { stream: 'st-1', topic: 'board.activity', reason: 'overflow', lost_estimate: 3 }
    });
    bus.sendToAll({ id: 'hb-1', method: 'health', params: {} });

    await waitFor(() => events.length >= 5 && gaps.length === 1, 'streamed events and gap');
    assert.deepEqual(
      events.map(e => e.ev),
      ['task.update', 'process.start', 'process.end', 'tool.start', 'clash.update']
    );
    assert.equal(events[1].agent, 'codex', 'process inherits provider from task');
    assert.equal(events[2].op, 'delete');
    assert.equal(events[0].src, 'entomatica');
    assert.equal(gaps[0].reason, 'overflow');

    const hbReply = await bus.waitForMsg(m => m.id === 'hb-1');
    assert.equal(hbReply.result.state, 'active');
    assert.equal(hbReply.result.accepted, 5);

    const ack = await adapter.ack('st-1', 5);
    assert.equal(ack.cursor, 'cur-5');

    const focused = await adapter.focusSession({ board_id: 'main', task_id: 109 });
    assert.deepEqual(focused, { focused: true, place: 'panel' });

    const term = await adapter.inspectTerminal({ board_id: 'main', task_id: 109, lines: 50 });
    assert.equal(term.redacted, true);
    assert.deepEqual(term.lines, ['ok line 1', 'ok line 2']);

    bus.sendToAll({
      method: 'grants.changed',
      params: { grant_epoch: 2, effective_grants: [], board_scope: null, reason: 'revoked' }
    });
    await waitFor(() => grantChanges.length === 1, 'grants.changed revoked');
    assert.equal(adapter.state, 'revoked');
    assert.equal(adapter.grantEpoch, 2);
  });

  it('rejects oversized inbound frames exceeding 262,144 bytes', async t => {
    const token = 'tok-oversize';
    const bus = await startMockBus(token);
    t.after(() => bus.close());

    const states = [];
    const adapter = createEntomaticaAdapter({
      endpoint: bus.endpoint,
      token,
      reconnectMs: 0,
      onState: s => states.push(s)
    });
    t.after(() => adapter.close());

    await adapter.connect();
    const oversized = JSON.stringify({ method: 'event', params: { pad: 'x'.repeat(MAX_FRAME_BYTES + 128) } }) + '\n';
    bus.sockets[0].write(oversized, 'utf8');

    await waitFor(() => adapter.health().dropped >= 1, 'oversized frame dropped');
    assert.match(adapter.health().last_error || '', /262144/);
    await waitFor(() => adapter.state === 'disconnected', 'disconnect after oversized frame');
  });

  it('rejects a hello handshake with mismatched nonce echo', async t => {
    const token = 'tok-badnonce';
    const bus = await startMockBus(token, { badNonce: true });
    t.after(() => bus.close());

    const adapter = createEntomaticaAdapter({ endpoint: bus.endpoint, token, reconnectMs: 0 });
    t.after(() => adapter.close());

    await assert.rejects(() => adapter.connect(), /nonce/);
  });

  it('translates all 14 Proc.kind values and validates standard activity events', () => {
    const seen = new Set();
    for (let i = 0; i < ALL_PROC_KINDS.length; i++) {
      const kind = ALL_PROC_KINDS[i];
      const [evt] = translateBusEvent({
        board_id: 'b1',
        topic: 'board.processes',
        op: 'upsert',
        record: { task_id: 7, id: `p-${i}`, pid: 100 + i, program: kind, kind, doing: `Runs ${kind}`, command: kind, state: 'running', started: 1000 + i }
      }, { seenProcesses: seen });
      assert.equal(evt.ev, 'process.start');
      assert.equal(evt.src, 'entomatica');
      assert.equal(evt.proc.kind, kind);
      const [upd] = translateBusEvent({
        board_id: 'b1',
        topic: 'board.processes',
        op: 'upsert',
        record: { task_id: 7, id: `p-${i}`, pid: 100 + i, program: kind, kind, doing: `Still ${kind}`, command: kind, state: 'running', started: 1000 + i }
      }, { seenProcesses: seen });
      assert.equal(upd.ev, 'process.update');
    }
    const [fallback] = translateBusEvent({
      board_id: 'b1',
      topic: 'board.processes',
      op: 'upsert',
      record: { task_id: 7, id: 'p-unk', pid: 999, program: 'weird', kind: 'not-a-kind', state: 'running', started: 2000 }
    });
    assert.equal(fallback.proc.kind, 'other');

    const [subStart] = translateBusEvent({
      board_id: 'b1', topic: 'board.activity', op: 'upsert',
      record: { variant: 'agent', task_id: 7, id: 'sub-1', role: 'worker', state: 'running', started: 100 }
    });
    const [subStop] = translateBusEvent({
      board_id: 'b1', topic: 'board.activity', op: 'upsert',
      record: { variant: 'agent', task_id: 7, id: 'sub-1', role: 'worker', state: 'completed', started: 100, ended: 250, steps: 3 }
    });
    const [mcpStart] = translateBusEvent({
      board_id: 'b1', topic: 'board.activity', op: 'upsert',
      record: { variant: 'call', task_id: 7, call_id: 'm1', phase: 'start', kind: 'mcp', server: 'srv', name: 'ping', at: 120 }
    });
    const [resFile] = translateBusEvent({
      board_id: 'b1', topic: 'board.activity', op: 'upsert',
      record: { variant: 'resource', task_id: 7, call_id: 'c1', kind: 'file', op: 'write', target: 'src/a.js', outside_workspace: false, at: 130 }
    });
    const [ctxInfo] = translateBusEvent({
      board_id: 'b1', topic: 'board.activity', op: 'upsert',
      record: { variant: 'context', task_id: 7, used_tokens: 50000, limit_tokens: 200000, percent: 25, cue: 'normal' }
    });
    for (const evt of [subStart, subStop, mcpStart, resFile, ctxInfo]) M.validate(evt);
    assert.equal(subStart.ev, 'subagent.start');
    assert.equal(subStop.ev, 'subagent.stop');
    assert.equal(mcpStart.ev, 'mcp.start');
    assert.equal(resFile.ev, 'resource.touch');
    assert.equal(ctxInfo.ev, 'session.info');
  });

  it('gives RANK.entomatica (4) precedence over hook (3) and forwards v2 events in hub-core', () => {
    assert.equal(RANK.entomatica, 4);
    assert.equal(RANK.hook, 3);
    assert.ok(RANK.entomatica > RANK.hook);

    const normaliser = {
      feed(p, opts) {
        return {
          agent: 'claude',
          session: p.session,
          key: 'claude:' + p.session,
          cwd: '/home/example/proj',
          root: { root: '/home/example/proj', real: '/home/example/proj', ws: 'ws0000000001', name: 'proj' },
          source: 'hook',
          events: [{ v: 1, t: opts.t, agent: 'claude', session: p.session, ws: 'ws0000000001', grade: 'exact', src: 'hook:Test', ev: 'tool.start', call: 'c1', tool: 'Read' }]
        };
      },
      forget() {}
    };
    const core = createHubCore({ normaliser, now: () => 5000 });
    const sent = [];
    core.onSend = (id, msg) => sent.push({ id, msg });
    core.attach({ id: 'w1', app: 'Code', name: 'proj', folders: [], scope: 'all' });

    core.ingest({ session: 'ent-main-109' }, { t: 5000 });
    assert.equal(core.session('claude:ent-main-109').best, 'hook');

    core.ingest({
      v: 1, t: 5100, ev: 'task.update', src: 'entomatica', grade: 'exact', op: 'upsert',
      boardId: 'main', taskId: 109, agent: 'claude', session: 'ent-main-109',
      task: { id: 109, title: 'Auth task', state: 'running', model: 'opus', effort: 'high' }
    });
    core.ingest({
      v: 1, t: 5200, ev: 'process.start', src: 'entomatica', grade: 'exact', op: 'upsert',
      boardId: 'main', taskId: 109, agent: 'claude', session: 'ent-main-109',
      proc: { id: 'p-1', pid: 42, program: 'cargo', kind: 'build', state: 'running' }
    });
    core.ingest({
      v: 1, t: 5300, ev: 'clash.update', src: 'entomatica', grade: 'exact', op: 'upsert',
      boardId: 'main', resourceTarget: 'src/lib.rs', taskIds: [109, 110], clashOp: 'write'
    });

    assert.equal(core.session('claude:ent-main-109').best, 'entomatica');
    assert.equal(core.status().sources.entomatica, 1);
    assert.equal(core.entomaticaState().tasks.length, 1);
    assert.equal(core.entomaticaState().processes.length, 1);
    assert.equal(core.entomaticaState().clashes.length, 1);

    const records = sent.filter(x => x.msg.type === 'records').flatMap(x => x.msg.records);
    assert.ok(records.some(r => r.ev === 'task.update' && r.src === 'entomatica'));
    assert.ok(records.some(r => r.ev === 'process.start' && r.proc.kind === 'build'));
    assert.ok(records.some(r => r.ev === 'clash.update' && r.resourceTarget === 'src/lib.rs'));

    core.ingest({
      v: 1, t: 5400, ev: 'process.end', src: 'entomatica', grade: 'exact', op: 'delete',
      boardId: 'main', taskId: 109, agent: 'claude', session: 'ent-main-109',
      proc: { id: 'p-1', pid: 42, program: 'cargo', kind: 'build', state: 'ended', exit: 0 }
    });
    assert.equal(core.entomaticaState().processes.length, 0);
  });

  it('forwards MonitorHostFeed callbacks cleanly in embedded-bridge', () => {
    /** @type {((msg: any) => void) | null} */
    let deliver = null;
    let detached = false;
    const emitted = [];
    const bridge = createEmbeddedBridge({
      onMessage(cb) {
        deliver = cb;
        return () => { detached = true; deliver = null; };
      },
      emit(msg) { emitted.push(msg); }
    });

    const seen = {
      events: [], snap: null, drop: null, ended: null, ws: null, hub: null,
      kind: null, themes: null, content: null, details: null, history: null, settings: null
    };
    const unsub = bridge.subscribe((ev, scope) => seen.events.push({ ev, scope }));
    bridge.onSnapshot = (state, scope) => { seen.snap = { state, scope }; };
    bridge.onDrop = (key, why, scope) => { seen.drop = { key, why, scope }; };
    bridge.onRecordsEnd = scope => { seen.ended = scope; };
    bridge.onWorkspaces = m => { seen.ws = m; };
    bridge.onHub = m => { seen.hub = m; };
    bridge.onKind = k => { seen.kind = k; };
    bridge.onThemes = th => { seen.themes = th; };
    bridge.onSessionContent = m => { seen.content = m; };
    bridge.onCallDetails = m => { seen.details = m; };
    bridge.onFileHistory = m => { seen.history = m; };
    bridge.onSettings = (ts, alerts) => { seen.settings = { ts, alerts }; };

    bridge.start();
    assert.deepEqual(emitted[0], { type: 'ready', v: 1 });

    deliver({ v: 1, type: 'records', scope: 'all', records: [
      { ctl: 'snapshot', state: '{}' },
      { ev: 'task.update', taskId: 1 },
      { ctl: 'drop', key: 'claude:s1', why: 'ended' }
    ] });
    deliver({ v: 1, type: 'workspaces', list: [{ key: 'w1' }] });
    deliver({ v: 1, type: 'hub', state: 'up' });
    deliver({ v: 1, type: 'look', kind: 'dark' });
    deliver({ v: 1, type: 'themes', themes: 'entomatica-sync' });
    deliver({ v: 1, type: 'session-content', entries: [] });
    deliver({ v: 1, type: 'call-details', call: 'c1' });
    deliver({ v: 1, type: 'file-history', edits: [] });
    deliver({ v: 1, type: 'settings', timestamps: 'short', alerts: true });

    assert.deepEqual(seen.snap, { state: '{}', scope: 'all' });
    assert.deepEqual(seen.events, [{ ev: { ev: 'task.update', taskId: 1 }, scope: 'all' }]);
    assert.deepEqual(seen.drop, { key: 'claude:s1', why: 'ended', scope: 'all' });
    assert.equal(seen.ended, 'all');
    assert.equal(seen.ws.list[0].key, 'w1');
    assert.equal(seen.hub.state, 'up');
    assert.equal(seen.kind, 'dark');
    assert.equal(seen.themes, 'entomatica-sync');
    assert.equal(seen.content.type, 'session-content');
    assert.equal(seen.details.call, 'c1');
    assert.equal(seen.history.type, 'file-history');
    assert.deepEqual(seen.settings, { ts: 'short', alerts: true });

    unsub();
    bridge.post({ type: 'focus', id: 'a:claude:s1' });
    assert.deepEqual(emitted[1], { type: 'focus', id: 'a:claude:s1', v: 1 });
    bridge.close();
    assert.equal(detached, true);
  });
});
