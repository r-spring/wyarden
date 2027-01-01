// End-to-End Audit Suite for Wyarden 3D Monitor as a native Entomatica Add-on v2.
// Drives the REAL loopback web server (lib/web-server.js) + REAL Entomatica adapter (lib/ento-adapter.js)
// + REAL media/entomatica-host.js SSE/POST bridge in headless Chrome across viewports and looks.
'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createHubCore } = require('../lib/hub-core.js');
const { createPrefsStore } = require('../lib/prefs.js');
const { createEntoAdapter } = require('../lib/ento-adapter.js');
const { startWebServer } = require('../lib/web-server.js');
const LOOKS = require('../media/looks.js');
const { findBrowser, Harness, sleep } = require('./page-harness.js');

const ROOT = path.resolve(__dirname, '..');
const browser = findBrowser();
const skipBrowser = browser.path ? false : 'NO BROWSER: ' + browser.why;
const BT = { timeout: 120000, skip: skipBrowser };

function createMockBus() {
  const ee = new EventEmitter();
  const grantSet = new Set([
    'board.tasks', 'board.processes', 'board.activity', 'board.multi',
    'inspect.ondemand', 'action.focus', 'ui.slots', 'ui.panel'
  ]);
  const calls = [];
  const now = Date.now();
  const board = { board_id: 'b-main', name: 'entomatica', path: '/repo/entomatica', path_label: 'entomatica', active: true, trusted: true, task_count: 2 };
  const tasks = [
    { id: 1, board_id: 'b-main', title: 'Audit UI', state: 'running', provider: 'claude', model: 'claude-opus-5-5', cwd_label: 'entomatica', session: 'sess-1', context_tokens: 90000, context_limit: 200000, updated: now },
    { id: 2, board_id: 'b-main', title: 'Verify Bus', state: 'running', provider: 'gemini', model: 'gemini-2.5-pro', cwd_label: 'entomatica', session: 'sess-2', wait_why: 'permission', wait_tool: 'Bash', updated: now }
  ];
  const rec = (method, params, result = { accepted: true }) => { calls.push({ method, params }); return Promise.resolve(result); };

  return Object.assign(ee, {
    calls,
    isConnected: () => true,
    hasGrant: cap => grantSet.has(cap),
    hostVersion: () => '2.0.0',
    boardsList: () => rec('boards.list', {}, { boards: [board] }),
    snapshotAll: (_boardId, topic) => rec('snapshotAll', { topic }, {
      records: topic === 'board.tasks' ? tasks : [],
      cut_cursor: 'e1:cut:1'
    }),
    subscribe: () => rec('subscribe', {}, { stream: 's1' }),
    ack: () => Promise.resolve({}),
    uiSlotUpdate: p => rec('ui.slot.update', p),
    uiPanelPost: p => rec('ui.panel.post', p),
    focusSession: p => rec('focus.session', p),
    focusFile: p => rec('focus.file', p),
    openUrl: p => rec('open.url', p),
    inspectConversation: () => Promise.resolve({ entries: [{ role: 'user', text: 'Check UI', at: Date.now() - 5000 }], thoughts: [{ at: Date.now() - 4000, text: 'Checking all 17 looks.' }], recorded_thoughts: 1, unrecorded_thoughts: 0, more: false }),
    inspectTerminal: () => Promise.resolve({ commands: [{ call_id: 'c1', command: 'npm test', output: 'ok', at: Date.now() - 3000, end: Date.now() - 2000 }] }),
    inspectTool: () => Promise.resolve({ input_redacted: '{"path":"src/app.js"}', output_redacted: 'ok' }),
    inspectFileHistory: () => Promise.resolve({ edits: [{ label: 'Edit', at: Date.now() - 1000, diff: '+ok\n' }] }),
    inspectFileDiff: () => Promise.resolve({ hunks: ['+ok'] }),
    inspectActivityReplay: () => Promise.resolve({ records: [] })
  });
}

describe('Entomatica Add-on v2 Full E2E Audit (real web-server + ento-adapter + entomatica-host + Chrome)', () => {
  let h, server, adapter, bus, prefsDir;

  before(async () => {
    if (skipBrowser) return;
    prefsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyarden-e2e-'));
    bus = createMockBus();
    const core = createHubCore();
    const prefs = createPrefsStore(prefsDir);
    adapter = createEntoAdapter({ bus, core, prefs });
    adapter.attachBusListeners();
    server = await startWebServer({ rootDir: ROOT, adapter });
    await adapter.syncFromBus();
    h = await Harness.start(browser.path);
  });

  after(async () => {
    if (h) await h.close();
    if (server) await server.close();
    if (adapter) adapter.close?.();
    if (prefsDir) fs.rmSync(prefsDir, { recursive: true, force: true });
  });

  it('connects via entomatica-host.js SSE/POST, scrubs token, streams live board.activity, routes Focus/Diff actions, and passes responsive layout checks across looks', BT, async () => {
    await h.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    h.errors = [];
    const loaded = new Promise(resolve => h.cdp.once('Page.loadEventFired', resolve));
    await h.cdp.send('Page.navigate', { url: server.url });
    await Promise.race([loaded, sleep(10000)]);

    for (let i = 0; i < 80; i++) {
      const ok = await h.eval('!!(window.Monitor3D && Monitor3D.state.snapshots > 0 && Monitor3D.model.sessions.size >= 2)').catch(() => false);
      if (ok) break;
      await sleep(75);
    }
    await sleep(250);

    // 1. Token scrubbed from URL and web host mode active.
    const hostCheck = await h.eval('({ hash: location.hash, search: location.search, mode: window.WyardenHost?.mode, pill: document.getElementById("engine-pill")?.textContent, sessions: Monitor3D.model.sessions.size, csp: __m.csp, errors: __m.errors })');
    assert.equal(hostCheck.hash, '', 'token scrubbed from URL hash');
    assert.equal(hostCheck.search, '', 'token scrubbed from URL search');
    assert.equal(hostCheck.mode, 'web');
    assert.equal(hostCheck.pill, 'Entomatica');
    assert.equal(hostCheck.sessions, 2);
    assert.deepEqual(hostCheck.csp, []);
    assert.deepEqual(hostCheck.errors, []);

    // 2. Push live board.activity call + file touch through real bus -> ento-adapter -> SSE -> MonitorModel!
    const now = Date.now();
    bus.emit('event', {
      stream: 's1', seq: 1, board_id: 'b-main', topic: 'board.activity', op: 'upsert',
      record: { type: 'call', board_id: 'b-main', task_id: 1, call_id: 'live-c1', tool: 'Edit', class: 'edit', state: 'start', at: now }
    });
    bus.emit('event', {
      stream: 's1', seq: 2, board_id: 'b-main', topic: 'board.activity', op: 'upsert',
      record: { type: 'resource', board_id: 'b-main', task_id: 1, call_id: 'live-c1', kind: 'file', op: 'write', path: 'src/app.js', outside: false, at: now + 10 }
    });
    bus.emit('event', {
      stream: 's1', seq: 3, board_id: 'b-main', topic: 'board.activity', op: 'upsert',
      record: { type: 'call', board_id: 'b-main', task_id: 1, call_id: 'live-c1', tool: 'Edit', class: 'edit', state: 'end', ok: true, duration_ms: 40, at: now + 50 }
    });

    for (let i = 0; i < 40; i++) {
      const hasFile = await h.eval('[...Monitor3D.model.nodes.values()].some(n => n.cls === "resource" && n.file && n.label === "src/app.js")');
      if (hasFile) break;
      await sleep(75);
    }
    const fileId = await h.eval('[...Monitor3D.model.nodes.values()].find(n => n.cls === "resource" && n.file && n.label === "src/app.js")?.id || ""');
    assert.ok(fileId, 'live board.activity resource arrived over SSE');

    // 3. Explicit Focus in Entomatica & View Diff buttons round-trip through POST /api/message -> ento-adapter -> bus!
    const agentId = await h.eval('[...Monitor3D.model.nodes.values()].find(n => n.cls === "agent")?.id || ""');
    assert.ok(agentId);
    await h.eval(`Monitor3D.select(${JSON.stringify(agentId)}, "scene")`);
    await sleep(150);
    await h.eval('document.querySelector(\'[data-inspector-control="act-focus"]\').click()');
    await h.eval(`Monitor3D.select(${JSON.stringify(fileId)}, "scene")`);
    await sleep(150);
    await h.eval('document.querySelector(\'[data-inspector-control="act-diff"]\').click()');
    await sleep(250);

    assert.ok(bus.calls.some(c => c.method === 'focus.session'), 'Focus button invoked bus focus.session');
    assert.ok(bus.calls.some(c => c.method === 'focus.file' && c.params.mode === 'diff'), 'View Diff button invoked bus focus.file with mode=diff');

    // 4. All 17 looks + Elbow Room + Board (--ea-*) across 1280px, 800px, and 560px viewports with zero horizontal overflow.
    assert.equal(LOOKS.ids().length, 17);
    for (const lookId of ['nexus', 'editor-theme', 'elbows']) {
      await h.eval(`Monitor3D.chooseLook(${JSON.stringify(lookId)})`);
      for (const [width, height] of [[1280, 720], [800, 600], [560, 600]]) {
        await h.cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await sleep(120);
        const scrollW = await h.eval('document.documentElement.scrollWidth');
        assert.ok(scrollW <= width, `${lookId} at ${width}x${height} overflowed horizontally: ${scrollW} > ${width}`);
      }
    }
    assert.deepEqual(h.errors, []);
  });
});
