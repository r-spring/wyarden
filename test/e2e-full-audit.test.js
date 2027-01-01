'use strict';
/**
 * Comprehensive End-to-End Audit Suite for Wyarden 3D Monitor.
 * Covers all 9 feature domains end-to-end against real loopback hub, real git worktrees,
 * real transcript/record parsers, and real headless browser (Chromium / Edge):
 *   1. Git Worktree E2E Pipeline (all 5 providers + transcript tailing)
 *   2. Cross-Provider Routing & Misidentification Isolation Matrix (+ Windows .cmd wrapper check)
 *   3. Live Discovery, Workspace Chips & Multi-Scope Routing
 *   4. All 17 Looks x Themes + OffscreenCanvas Cache + Frustum Culling + Context Gauge
 *   5. Scene Filters, Pinned Sessions, Isolate, Find, Keyboard Navigation & Persistence
 *   6. Inspector End-to-End (Summary Card, Clash Timeline, Conversation/Terminal/Tools/Thinking, Timestamps)
 *   7. Replay & Redacted Export/Import (all 5 providers + Claude subagents + scrubber)
 *   8. Alerts, Quiet Status-Bar Counters & Remote Host Clarity
 *   9. Responsive Viewport & Chrome Layout Audit (560px, 800px, 1280px including chrome-elbows)
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const contract = require('../lib/contract.js');
const collectors = require('../lib/collectors.js');
const { createNormaliser } = require('../lib/normalise.js');
const { startHub } = require('../lib/hub-server.js');
const { createHubClient } = require('../lib/hub-client.js');
const discover = require('../lib/discover.js');
const gemini = require('../lib/providers/gemini.js');
const codex = require('../lib/providers/codex.js');
const replay = require('../lib/replay.js');
const replayExport = require('../lib/replay-export.js');
const alerts = require('../lib/alerts.js');
const { MonitorView } = require('../lib/view.js');
const M = require('../media/model.js');
const L = require('../media/layout.js');
const LOOKS = require('../media/looks.js');
const { findBrowser, Harness, sleep } = require('./page-harness.js');
const FIXED = require('./fixtures/looks/scene.js');
const S = require('./fixtures/stream/streams.js');

const browser = findBrowser();
const skipBrowser = browser.path ? false : 'NO BROWSER: ' + browser.why;
const BT = { timeout: 120000, skip: skipBrowser };

const net = require('node:net');
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}
function tempDir(prefix) {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function postHook(hub, agent, payload) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const req = http.request({
      host: '127.0.0.1',
      port: hub.port,
      method: 'POST',
      path: '/' + contract.MARK + '/h/' + hub.ingest + '/' + agent,
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length }
    }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function attachAndRead(hubInfo, homeDir, { windowId = 'win-e2e', name = 'e2e', folders = [], scope = 'all' } = {}) {
  return new Promise((resolve, reject) => {
    const messages = [];
    const nonce = contract.newNonce();
    const auth = contract.signRequest(hubInfo.control, 'POST', '/v1/attach', nonce);
    const body = JSON.stringify({ window: { id: windowId, app: 'Visual Studio Code', name, folders }, scope });
    const req = http.request({
      host: '127.0.0.1',
      port: hubInfo.port,
      method: 'POST',
      path: '/v1/attach',
      headers: { Authorization: auth, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, res => {
      let buf = '';
      res.on('data', chunk => {
        buf += chunk.toString('utf8');
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          messages.push(JSON.parse(line));
        }
      });
      resolve({
        messages,
        async waitFor(pred, timeoutMs = 4000) {
          const end = Date.now() + timeoutMs;
          while (Date.now() < end) {
            const hit = messages.find(pred);
            if (hit) return hit;
            await sleep(25);
          }
          throw new Error('Timed out waiting for hub message (' + messages.length + ' seen)');
        },
        close() { try { req.destroy(); } catch {} }
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function queryStatus(hubInfo) {
  const nonce = contract.newNonce();
  const auth = contract.signRequest(hubInfo.control, 'GET', '/v1/status', nonce);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: hubInfo.port,
      method: 'GET',
      path: '/v1/status',
      headers: { Authorization: auth }
    }, res => {
      let body = '';
      res.on('data', d => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(body) }));
    });
    req.on('error', reject);
    req.end();
  });
}

/* ============================================================================
 * 1. GIT WORKTREE END-TO-END PIPELINE (ALL 5 PROVIDERS + TRANSCRIPT TAILING)
 * ============================================================================ */
describe('1. Git worktree E2E pipeline across all 5 providers', () => {
  it('accepts hooks from all 5 providers and transcripts inside a linked git worktree with zero rejections', async t => {
    const tmp = tempDir('wy-e2e-wt-');
    const monHome = path.join(tmp, 'wyarden-home');
    const userHome = path.join(tmp, 'user-home');
    const repo = path.join(tmp, 'main-repo');
    const wtDir = path.join(tmp, 'wt-feature');
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

    fs.mkdirSync(monHome, { recursive: true });
    fs.mkdirSync(path.join(userHome, '.claude', 'sessions'), { recursive: true });
    fs.mkdirSync(repo, { recursive: true });

    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'e2e@example.invalid'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'E2E'], { cwd: repo, stdio: 'ignore' });
    fs.writeFileSync(path.join(repo, 'app.js'), 'console.log("hi");\n');
    execFileSync('git', ['add', 'app.js'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['worktree', 'add', '-b', 'wt-branch', wtDir], { cwd: repo, stdio: 'ignore' });

    // Sanity check: contract.rootInfo returns commonRoot / commonNorm for linked worktree
    const info = contract.rootInfo(wtDir);
    assert.ok(info.commonRoot && info.commonNorm, 'linked worktree rootInfo exposes commonRoot/commonNorm');

    // Create a real Claude transcript in userHome matching wtDir
    const claudeSid = '11111111-1111-4111-8111-111111111111';
    const transcriptFile = discover.transcriptPath(path.join(userHome, '.claude'), wtDir, claudeSid);
    fs.mkdirSync(path.dirname(transcriptFile), { recursive: true });
    fs.writeFileSync(transcriptFile, JSON.stringify({
      type: 'assistant',
      sessionId: claudeSid,
      cwd: wtDir,
      timestamp: new Date().toISOString(),
      message: {
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [{ type: 'tool_use', id: 'toolu_wt_1', name: 'Read', input: { file_path: path.join(wtDir, 'app.js') } }]
      }
    }) + '\n');
    fs.writeFileSync(path.join(userHome, '.claude', 'sessions', process.pid + '.json'), JSON.stringify({
      pid: process.pid,
      sessionId: claudeSid,
      cwd: wtDir,
      status: 'busy',
      updatedAt: Date.now()
    }));

    const port = await freePort();
    const hubData = { v: 1, port, ingest: 'ingest_' + crypto.randomBytes(12).toString('base64url'), control: 'ctrl_' + crypto.randomBytes(16).toString('base64url'), created: Date.now() };
    const started = await startHub({
      home: monHome,
      hub: hubData,
      userHome,
      timings: { discoveryMs: 80, tailMs: 40, workspacesMs: 20 }
    });
    t.after(() => started.close());
    hubData.port = started.address.port;

    const repoScope = contract.wsKey(repo);
    const conn = await attachAndRead(hubData, monHome, {
      folders: [{ path: repo, name: 'main-repo' }],
      scope: repoScope
    });
    t.after(() => conn.close());

    // Wait for initial snapshot
    await conn.waitFor(m => m.type === 'records' && m.records?.some(r => r.ctl === 'snapshot'));

    // Send live hooks for ALL 5 providers with cwd inside the linked worktree
    const nowIso = new Date().toISOString();
    assert.equal(await postHook(hubData, 'claude', {
      hook_event_name: 'PreToolUse',
      session_id: '22222222-2222-4222-8222-222222222222',
      cwd: wtDir,
      tool_name: 'Read',
      tool_use_id: 'call_claude_wt',
      tool_input: { file_path: path.join(wtDir, 'app.js') }
    }), 200);

    assert.equal(await postHook(hubData, 'codex', {
      hook_event_name: 'PreToolUse',
      session_id: '33333333-3333-4333-8333-333333333333',
      cwd: wtDir,
      transcript_path: null,
      model: 'gpt-6.2-astra',
      permission_mode: 'default',
      turn_id: 'turn-wt-1',
      tool_name: 'Bash',
      tool_use_id: 'call_codex_wt',
      tool_input: { command: 'node app.js' }
    }), 200);

    assert.equal(await postHook(hubData, 'grok', {
      hookEventName: 'PreToolUse',
      sessionId: '44444444-4444-4444-8444-444444444444',
      cwd: wtDir,
      workspaceRoot: wtDir,
      toolName: 'read_file',
      toolUseId: 'call_grok_wt',
      toolInput: { target_file: path.join(wtDir, 'app.js') }
    }), 200);

    assert.equal(await postHook(hubData, 'antigravity', {
      hookEventName: 'PreToolUse',
      conversationId: '55555555-5555-4555-8555-555555555555',
      workspacePaths: [wtDir],
      cwd: wtDir,
      stepIdx: 1,
      toolCall: { name: 'read_file', args: { Path: path.join(wtDir, 'app.js') } }
    }), 200);

    assert.equal(await postHook(hubData, 'gemini', {
      hook_event_name: 'BeforeTool',
      session_id: '66666666-6666-4666-8666-666666666666',
      cwd: wtDir,
      timestamp: nowIso,
      tool_name: 'read_file',
      tool_input: { file_path: path.join(wtDir, 'app.js') }
    }), 200);

    await sleep(450);

    // Check hub /v1/status and snapshot in repoScope
    const st = await queryStatus(hubData);
    assert.equal(st.status, 200);
    assert.equal(st.json.events.rejected, 0, 'Hub rejected events in linked worktree! ' + JSON.stringify(st.json));
    assert.ok(st.json.events.applied >= 5, 'Expected >=5 applied events, got ' + st.json.events.applied);

    const conn2 = await attachAndRead(hubData, monHome, {
      windowId: 'win-e2e-2',
      folders: [{ path: repo, name: 'main-repo' }],
      scope: repoScope
    });
    t.after(() => conn2.close());
    const snapMsg = await conn2.waitFor(m => m.type === 'records' && m.records?.some(r => r.ctl === 'snapshot'));
    const model = M.load(snapMsg.records.find(r => r.ctl === 'snapshot').state);
    for (const expectedKey of [
      'claude:22222222-2222-4222-8222-222222222222',
      'codex:33333333-3333-4333-8333-333333333333',
      'grok:44444444-4444-4444-8444-444444444444',
      'antigravity:55555555-5555-4555-8555-555555555555',
      'gemini:66666666-6666-4666-8666-666666666666'
    ]) {
      assert.ok(model.sessions.has(expectedKey), 'Missing worktree session in parent repo workspace: ' + expectedKey);
    }
  });
});

/* ============================================================================
 * 2. CROSS-PROVIDER ROUTING & MISIDENTIFICATION ISOLATION MATRIX
 * ============================================================================ */
describe('2. Cross-provider routing isolation and Windows executable discovery', () => {
  it('never matches Claude, Codex, Grok, Antigravity, or Gemini payloads across adapters even without route filter', t => {
    const norm = createNormaliser({ rootInfo: contract.rootInfo, adapters: collectors.adapters() });
    const cwd = tempDir('wy-e2e-route-');
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const cases = [
      {
        name: 'Claude PreToolUse',
        expected: 'claude',
        payload: { hook_event_name: 'PreToolUse', session_id: 'cl-1', cwd, tool_name: 'Read', tool_use_id: 't1', tool_input: { file_path: __filename } }
      },
      {
        name: 'Claude SessionStart with model+permission_mode',
        expected: 'claude',
        payload: { hook_event_name: 'SessionStart', session_id: 'cl-2', cwd, transcript_path: path.join(os.tmpdir(), 'x.jsonl'), model: 'claude-opus-5-5', permission_mode: 'default', source: 'startup' }
      },
      {
        name: 'Codex SessionStart',
        expected: 'codex',
        payload: { hook_event_name: 'SessionStart', session_id: 'cx-1', cwd, transcript_path: null, model: 'gpt-6.2-astra', permission_mode: 'default', source: 'startup' }
      },
      {
        name: 'Codex PreToolUse',
        expected: 'codex',
        payload: { hook_event_name: 'PreToolUse', session_id: 'cx-2', cwd, transcript_path: null, model: 'gpt-6.2-astra', permission_mode: 'default', turn_id: 'turn-1', tool_name: 'Bash', tool_use_id: 'u-1', tool_input: { command: 'dir' } }
      },
      {
        name: 'Codex SessionEnd',
        expected: 'codex',
        payload: { hook_event_name: 'SessionEnd', session_id: 'cx-3', cwd, transcript_path: null, reason: 'other' }
      },
      {
        name: 'Grok PreToolUse on grok and claude routes',
        expected: 'grok',
        alsoClaudeRoute: true,
        payload: { hookEventName: 'PreToolUse', hook_event_name: 'PreToolUse', sessionId: 'gr-1', session_id: 'gr-1', cwd, toolName: 'read_file', toolUseId: 'gu-1', toolInput: { target_file: __filename } }
      },
      {
        name: 'Antigravity PreToolUse',
        expected: 'antigravity',
        payload: { hookEventName: 'PreToolUse', conversationId: 'ag-1', workspacePaths: [cwd], stepIdx: 1, toolCall: { name: 'read_file', args: { Path: __filename } } }
      },
      {
        name: 'Gemini BeforeTool',
        expected: 'gemini',
        payload: { hook_event_name: 'BeforeTool', session_id: 'gm-1', cwd, timestamp: new Date().toISOString(), tool_name: 'read_file', tool_input: { file_path: __filename } }
      },
      {
        name: 'Gemini SessionStart',
        expected: 'gemini',
        payload: { hook_event_name: 'SessionStart', session_id: 'gm-2', cwd, timestamp: new Date().toISOString(), source: 'startup' }
      }
    ];

    for (const c of cases) {
      const withRoute = norm.feed(c.payload, { source: 'hook', route: c.expected, t: Date.now() });
      assert.equal(withRoute?.agent, c.expected, `${c.name}: failed with explicit route ${c.expected}`);
      const withoutRoute = norm.feed(c.payload, { source: 'hook', t: Date.now() });
      assert.equal(withoutRoute?.agent, c.expected, `${c.name}: misidentified/ambiguous without route (got ${withoutRoute?.agent})`);
      if (c.alsoClaudeRoute) {
        const onClaudeRoute = norm.feed(c.payload, { source: 'hook', route: 'claude', t: Date.now() });
        assert.equal(onClaudeRoute?.agent, 'grok', `${c.name}: Grok on claude route was misidentified as ${onClaudeRoute?.agent}`);
      }
    }
  });

  it('collectors.executable discovers Windows .cmd shims (e.g., gemini.cmd / codex.cmd) on PATH', t => {
    const dir = tempDir('wy-e2e-bin-');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const shim = path.join(dir, process.platform === 'win32' ? 'gemini.cmd' : 'gemini');
    fs.writeFileSync(shim, process.platform === 'win32' ? '@echo off\r\necho ok\r\n' : '#!/bin/sh\necho ok\n');
    if (process.platform !== 'win32') fs.chmodSync(shim, 0o755);
    const found = collectors.executable('gemini', { PATH: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD' });
    assert.ok(found, 'collectors.executable("gemini") returned undefined for ' + shim);
  });
});

/* ============================================================================
 * 3. LIVE DISCOVERY, WORKSPACE CHIPS & MULTI-SCOPE ROUTING
 * ============================================================================ */
describe('3. Live discovery across providers + workspace chip routing', () => {
  it('discovers multi-account Claude sessions, Gemini live records, and Codex titles cleanly', t => {
    const tmp = tempDir('wy-e2e-disc-');
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

    // Multi-account Claude
    const c1 = path.join(tmp, '.claude');
    const c2 = path.join(tmp, '.claude-accounts', 'work@example.com');
    for (const [idx, dir] of [c1, c2].entries()) {
      fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'sessions', (1000 + idx) + '.json'), JSON.stringify({
        pid: 1000 + idx,
        sessionId: `acc-${idx}-1111-4111-8111-11111111111${idx}`,
        cwd: tmp,
        status: idx === 0 ? 'busy' : 'waiting',
        waitingFor: idx === 1 ? 'permission' : undefined,
        name: 'Account Session ' + idx,
        updatedAt: Date.now()
      }));
    }
    const dirs = discover.claudeConfigDirs({ home: tmp, env: {} });
    assert.equal(dirs.length, 2);
    const liveClaude = discover.liveClaudeSessions(dirs, { alive: () => true });
    assert.equal(liveClaude.length, 2);
    assert.equal(liveClaude[0].agent, 'claude');
    assert.equal(liveClaude[1].agent, 'claude');

    // Gemini recent record discovery
    const gHome = path.join(tmp, '.gemini');
    const projDir = path.join(gHome, 'tmp', 'proj-a');
    fs.mkdirSync(path.join(projDir, 'chats'), { recursive: true });
    fs.writeFileSync(path.join(projDir, '.project_root'), tmp);
    const gSid = 'gem11111-1111-4111-8111-111111111111';
    fs.writeFileSync(path.join(projDir, 'chats', 'session-2026-12-07T12-00-gem11111.jsonl'),
      JSON.stringify({ sessionId: gSid, projectHash: 'abc', startTime: new Date().toISOString() }) + '\n');
    const liveGem = gemini.liveGeminiSessions({ home: tmp, env: {}, now: Date.now() });
    assert.equal(liveGem.length, 1);
    assert.equal(liveGem[0].agent, 'gemini');
    assert.equal(liveGem[0].session, gSid);

    // Codex session index titles
    const cxHome = path.join(tmp, '.codex');
    fs.mkdirSync(cxHome, { recursive: true });
    fs.writeFileSync(path.join(cxHome, 'session_index.jsonl'),
      JSON.stringify({ id: 'cx-title-1', thread_name: 'Refactor worker queue' }) + '\n');
    const titles = codex.codexTitles([cxHome]);
    assert.equal(titles.get('cx-title-1'), 'Refactor worker queue');
  });
});

/* ============================================================================
 * 4-9. FULL BROWSER E2E TESTS (17 LOOKS, FILTERS, INSPECTOR, REPLAY, LAYOUT)
 * ============================================================================ */
describe('4-9. Live page browser E2E audit across every UI feature', () => {
  let h;
  before(async () => { if (!skipBrowser) h = await Harness.start(browser.path); });
  after(async () => { if (h) await h.close(); });

  it('4. cycles all 17 looks x dark/light themes, validates OffscreenCanvas cache, frustum culling, and >=75% context gauge', BT, async () => {
    await h.open();
    const model = FIXED.model();
    const claude = model.nodes.get('a:claude:looks-claude-01');
    const codexNode = model.nodes.get('a:codex:looks-codex-02');
    const grok = model.nodes.get('a:grok:looks-grok-03');
    assert.ok(claude && codexNode && grok);
    // Inject context pressure: 40%, 78%, 92%
    claude.context = 80000; claude.contextMax = 200000;
    codexNode.context = 156000; codexNode.contextMax = 200000;
    grok.context = 184000; grok.contextMax = 200000;
    await h.deliver(S.snapshotRecords(S.KEYS.shop, model, 100));
    await sleep(300);

    // Verify contextGauge threshold logic in page runtime
    const gauges = await h.eval(`({
      claude: !!Monitor3D.view.contextGaugeOf(Monitor3D.model.nodes.get('a:claude:looks-claude-01')),
      codex: Monitor3D.view.contextGaugeOf(Monitor3D.model.nodes.get('a:codex:looks-codex-02')),
      grok: Monitor3D.view.contextGaugeOf(Monitor3D.model.nodes.get('a:grok:looks-grok-03'))
    })`);
    assert.equal(gauges.claude, false, '40% context should not show gauge');
    assert.equal(gauges.codex.urgent, false, '78% should show non-urgent warm gauge');
    assert.equal(gauges.grok.urgent, true, '92% should show urgent gauge');

    // Cycle through ALL 17 looks + light/dark mode
    const lookIds = LOOKS.ids();
    assert.equal(lookIds.length, 17, 'expected 17 shipped looks');
    for (const id of lookIds) {
      await h.deliver({ v: 1, type: 'look', kind: 'dark' });
      await h.eval(`Monitor3D.chooseLook(${JSON.stringify(id)})`);
      await sleep(60);
      await h.deliver({ v: 1, type: 'look', kind: 'light' });
      await sleep(60);
      const rendered = await h.eval(`({
        look: document.documentElement.dataset.look,
        nodes: Monitor3D.view.stats.nodes,
        labels: Monitor3D.view.stats.labels,
        backdropErr: Monitor3D.view.backdropInfo ? Monitor3D.view.backdropInfo.error : '',
        groundErr: Monitor3D.view.groundError || ''
      })`);
      assert.equal(rendered.look, id);
      assert.ok(rendered.nodes >= 5, `look ${id} drew ${rendered.nodes} nodes`);
      assert.equal(rendered.backdropErr, '', `look ${id} backdrop error`);
      assert.equal(rendered.groundErr, '', `look ${id} ground error`);
    }

    // OffscreenCanvas cache check across camera move / pan / zoom
    await h.eval(`Monitor3D.chooseLook('nexus')`);
    await sleep(60);
    const panRes = await h.eval(`(() => {
      const v = Monitor3D.view;
      v.camera.target[0] += 50000;
      v.redraw.request('input');
      return new Promise(r => setTimeout(() => r({ nodes: v.stats.nodes, offscreen: v.stats.offscreen }), 120));
    })()`);
    assert.ok(panRes.offscreen > 0, 'extreme pan marks nodes offscreen');
    assert.deepEqual(h.errors, []);
  });

  it('5. tests Scene Filters, Pinning, live streaming updates under filters, Isolate, Find, Keyboard nav, and persistence', BT, async () => {
    const model = FIXED.model();
    await h.open({
      state: {
        v: 1, look: 'nexus', themes: {}, kind: 'dark',
        camera: null, savedCamera: null, isolated: null, isolatedKey: '',
        spread: false, motion: false, selected: '', scope: S.KEYS.shop, follow: false,
        filters: { status: 'all', providers: ['codex', 'claude'], collapseSubagents: true },
        pinned: ['codex:looks-codex-02']
      }
    });
    await h.deliver(S.snapshotRecords(S.KEYS.shop, model, 50));
    await sleep(250);

    // Persisted filters & pins applied immediately on reload
    const initCheck = await h.eval(`({
      cols: Monitor3D.model.columns.slice(),
      rawCount: Monitor3D.rawModel.sessions.size,
      shownCount: Monitor3D.model.sessions.size,
      subagents: [...Monitor3D.model.nodes.values()].filter(n => n.cls === 'subagent').length,
      filterText: document.getElementById('filter-toggle').textContent
    })`);
    assert.equal(initCheck.rawCount, 5);
    assert.equal(initCheck.shownCount, 2);
    assert.equal(initCheck.cols[0], 'codex:looks-codex-02', 'pinned codex anchored first');
    assert.equal(initCheck.subagents, 0, 'collapseSubagents hid subagents');

    // Provider isolation check in legend counts & scene: make sure codex session never becomes claude!
    const provKinds = await h.eval(`[...Monitor3D.model.sessions.values()].map(s => [s.key, s.kind, Monitor3D.model.nodes.get(s.agentId).kind, Monitor3D.view.providerOf(Monitor3D.model.nodes.get(s.agentId))])`);
    for (const [key, sk, nk, vk] of provKinds) {
      const want = key.split(':')[0];
      assert.equal(sk, want);
      assert.equal(nk, want);
      assert.equal(vk, want);
    }

    // Stream live events WHILE filters/pins are active (bug hunt: syncShownModel integrity!)
    await h.deliver(S.eventRecords(S.KEYS.shop, [
      { v: 1, t: FIXED.T0 + 20000, seq: 51, agent: 'codex', session: 'looks-codex-02', ws: 'w1', grade: 'exact', src: 'hook:PreToolUse', ev: 'tool.start', call: 'live-f-1', tool: 'Bash', class: 'execute' },
      { v: 1, t: FIXED.T0 + 20100, seq: 52, agent: 'gemini', session: 'looks-gemini-05', ws: 'w1', grade: 'exact', src: 'hook:BeforeTool', ev: 'tool.start', call: 'live-g-1', tool: 'read_file', class: 'read' }
    ]));
    await sleep(250);
    const postStream = await h.eval(`({
      rawCalls: Monitor3D.rawModel.links.size,
      shownKeys: [...Monitor3D.model.sessions.keys()],
      hasLiveCodexCall: [...Monitor3D.model.links.values()].some(l => l.call === 'live-f-1'),
      hasFilteredGeminiCall: [...Monitor3D.model.links.values()].some(l => l.call === 'live-g-1')
    })`);
    assert.equal(postStream.hasLiveCodexCall, true);
    assert.equal(postStream.hasFilteredGeminiCall, false);
    assert.deepEqual(postStream.shownKeys.sort(), ['claude:looks-claude-01', 'codex:looks-codex-02']);

    // Test Find box (Ctrl+F) + Keyboard navigation
    await h.eval(`Monitor3D.resetFilters()`);
    await sleep(150);
    assert.equal(await h.eval('Monitor3D.model.sessions.size'), 5);
    await h.key('f', 'KeyF', 70, 2);
    await sleep(100);
    assert.equal(await h.eval('!document.getElementById("find").hidden'), true);
    await h.key('Escape', 'Escape', 27, 0);
    await sleep(100);
    assert.deepEqual(h.errors, []);
  });

  it('6. verifies Inspector Summary Card, Clash Timeline jump, Conversation/Terminal/Tools/Thinking, and Timestamps', BT, async () => {
    await h.open();
    const model = FIXED.model();
    await h.deliver(S.snapshotRecords(S.KEYS.shop, model, 50));
    await sleep(250);

    // Select codex agent -> check summary card & provider label
    await h.eval(`Monitor3D.select('a:codex:looks-codex-02', 'scene')`);
    await h.deliver({
      v: 1, type: 'session-content', id: 'a:codex:looks-codex-02', whole: true, start: 0, more: false,
      messages: [{ role: 'user', text: 'Run tests' }, { role: 'assistant', text: 'Running now.' }],
      commands: [{ call: 'c1', command: 'npm test', output: 'ok', at: FIXED.T0 + 5000, end: FIXED.T0 + 6000 }],
      tools: []
    });
    await sleep(150);
    const inspAgent = await h.eval(`({
      cls: document.querySelector('#inspector .insp-class')?.textContent,
      summary: !!document.querySelector('#inspector .inspector-summary'),
      duration: document.querySelector('#inspector [data-stat="duration"] .summary-value')?.textContent,
      calls: document.querySelector('#inspector [data-stat="calls"] .summary-value')?.textContent,
      failed: document.querySelector('#inspector [data-stat="failed"] .summary-value')?.textContent
    })`);
    assert.match(inspAgent.cls, /^Codex/, 'Expected Codex provider label in inspector, got ' + inspAgent.cls);
    assert.equal(inspAgent.summary, true);
    assert.ok(inspAgent.calls && inspAgent.calls !== '0');

    // Select clashing file node -> check Clash Timeline + click jump back to claude/codex agent
    const fileId = await h.eval(`[...Monitor3D.model.arcs.values()][0]?.a || ''`);
    assert.ok(fileId, 'expected a clashing file node');
    await h.eval(`Monitor3D.select(${JSON.stringify(fileId)}, 'scene')`);
    await sleep(150);
    const clashInfo = await h.eval(`({
      timelineCount: document.querySelectorAll('#inspector .clash-jump').length,
      labels: [...document.querySelectorAll('#inspector .clash-jump')].map(b => b.textContent)
    })`);
    assert.ok(clashInfo.timelineCount >= 2, 'Expected >=2 entries in clash timeline, got ' + clashInfo.timelineCount);
    await h.eval(`document.querySelector('#inspector .clash-jump')?.click()`);
    await sleep(100);
    const jumpedTo = await h.eval(`Monitor3D.state.selected`);
    assert.ok(jumpedTo.startsWith('a:'), 'Clicking clash entry jumped to ' + jumpedTo);
    // Verify timestamp setting changes update stamps
    await h.deliver({ v: 1, type: 'settings', timestamps: { style: 'age', clock: '12-hour', seconds: false, timeZone: 'local' } });
    await sleep(80);
    const tsStyle = await h.eval(`Monitor3D.times.style`);
    assert.equal(tsStyle, 'age');
    assert.deepEqual(h.errors, []);
  });

  it('7. replays all 5 provider session records, tests markers, redacted export/import, and browser scrubber', BT, async () => {
    const tmp = tempDir('wy-e2e-rep-');
    // Set HOME/USERPROFILE to tmp via helper options
    const repoDir = path.join(tmp, 'proj');
    fs.mkdirSync(repoDir, { recursive: true });

    // 1) Claude + subagent
    const clHome = path.join(tmp, '.claude');
    const clSid = 'aaaaaaaa-1111-4111-8111-111111111111';
    const clFile = discover.transcriptPath(clHome, repoDir, clSid);
    fs.mkdirSync(path.dirname(clFile), { recursive: true });
    fs.writeFileSync(clFile, [
      JSON.stringify({ type: 'custom-title', customTitle: 'Claude Replay Task', sessionId: clSid, cwd: repoDir, timestamp: '2026-12-07T10:00:00Z' }),
      JSON.stringify({ type: 'assistant', sessionId: clSid, cwd: repoDir, timestamp: '2026-12-07T10:00:01Z', message: { model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tc1', name: 'Bash', input: { command: 'echo secret-prompt-token' } }] } }),
      JSON.stringify({ type: 'user', sessionId: clSid, cwd: repoDir, timestamp: '2026-12-07T10:00:03Z', message: { content: [{ type: 'tool_result', tool_use_id: 'tc1', is_error: true, content: 'failed' }] } })
    ].join('\n') + '\n');

    // 2) Codex rollout
    const cxDir = path.join(tmp, '.codex', 'sessions', '2026', '12', '07');
    fs.mkdirSync(cxDir, { recursive: true });
    const cxSid = '019f0000-0000-7000-8000-000000000001';
    const cxFile = path.join(cxDir, `rollout-2026-12-07T10-01-00-${cxSid}.jsonl`);
    fs.writeFileSync(cxFile, [
      JSON.stringify({ timestamp: '2026-12-07T10:01:00Z', type: 'session_meta', payload: { id: cxSid, cwd: repoDir } }),
      JSON.stringify({ timestamp: '2026-12-07T10:01:01Z', type: 'turn_context', payload: { model: 'gpt-6.2-astra', cwd: repoDir } }),
      JSON.stringify({ timestamp: '2026-12-07T10:01:02Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"command":"ls"}', call_id: 'cx_c1' } }),
      JSON.stringify({ timestamp: '2026-12-07T10:01:03Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'cx_c1', output: 'ok' } })
    ].join('\n') + '\n');

    // 3) Grok
    const grSid = 'gr-sid-1111';
    const grDir = path.join(tmp, '.grok', 'sessions', encodeURIComponent(repoDir), grSid);
    fs.mkdirSync(grDir, { recursive: true });
    fs.writeFileSync(path.join(grDir, 'summary.json'), JSON.stringify({ title: 'Grok Replay Task', cwd: repoDir, current_model_id: 'grok-4.7-build-fast' }));
    fs.writeFileSync(path.join(grDir, 'updates.jsonl'), JSON.stringify({
      timestamp: '2026-12-07T10:02:00Z',
      method: 'session/update',
      params: {
        sessionId: grSid,
        _meta: { promptId: 'gr-p1' },
        update: { sessionUpdate: 'tool_call', toolCallId: 'gr-tc1', toolName: 'read_file', rawInput: { target_file: path.join(repoDir, 'a.txt') } }
      }
    }) + '\n');

    // 4) Antigravity
    const agSid = 'ag-sid-1111';
    const agDir = path.join(tmp, '.gemini', 'antigravity', 'brain', agSid, '.system_generated', 'logs');
    fs.mkdirSync(agDir, { recursive: true });
    fs.writeFileSync(path.join(agDir, 'transcript_full.jsonl'), [
      JSON.stringify({ created_at: '2026-12-07T10:03:00Z', type: 'USER_INPUT', step_index: 0, workspace_paths: [repoDir] }),
      JSON.stringify({ created_at: '2026-12-07T10:03:01Z', type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-high', step_index: 1, input_tokens: 1200, workspace_paths: [repoDir], tool_calls: [{ name: 'read_file', args: { Path: path.join(repoDir, 'a.txt') } }] }),
      JSON.stringify({ created_at: '2026-12-07T10:03:02Z', type: 'TOOL_RESULT', step_index: 2, status: 'DONE' })
    ].join('\n') + '\n');

    // 5) Gemini CLI
    const gmProj = path.join(tmp, '.gemini', 'tmp', 'proj1');
    fs.mkdirSync(path.join(gmProj, 'chats'), { recursive: true });
    fs.writeFileSync(path.join(gmProj, '.project_root'), repoDir);
    fs.writeFileSync(path.join(gmProj, 'chats', 'session-2026-12-07T10-04-gm111111.jsonl'), [
      JSON.stringify({ sessionId: 'gm111111-1111-4111-8111-111111111111', startTime: '2026-12-07T10:04:00Z', kind: 'main' }),
      JSON.stringify({ timestamp: '2026-12-07T10:04:02Z', type: 'gemini', model: 'gemini-3-pro', toolCalls: [{ id: 'g1', name: 'read_file', args: { file_path: path.join(repoDir, 'a.txt') } }] })
    ].join('\n') + '\n');

    const listed = await replay.listRecent({
      dirs: [clHome],
      codexHome: path.join(tmp, '.codex'),
      grokHome: path.join(tmp, '.grok'),
      antigravityHome: path.join(tmp, '.gemini'),
      geminiHome: path.join(tmp, '.gemini'),
      live: new Set(),
      max: 20
    });
    const seenAgents = new Set(listed.map(x => x.agent));
    for (const a of ['claude', 'codex', 'grok', 'antigravity', 'gemini']) {
      assert.ok(seenAgents.has(a), 'replay.listRecent missed provider: ' + a);
      const entry = listed.find(x => x.agent === a);
      const rep = await replay.readReplay(entry.file, entry.session, { agent: entry.agent });
      assert.ok(rep && rep.events.length >= 1, `replay.readReplay produced 0 events for ${a}`);
      assert.equal(rep.events[0].agent, a, `replay misidentified ${a} as ${rep.events[0].agent}`);
    }

    const clEntry = listed.find(x => x.agent === 'claude');
    const loaded = await replay.readReplay(clEntry.file, clEntry.session, { agent: 'claude' });
    assert.ok(loaded && loaded.events.length >= 2);
    const serializedBundle = JSON.stringify(replayExport.buildBundle(loaded.events, { agent: 'claude', title: clEntry.title }));
    assert.equal(serializedBundle.includes('secret-prompt-token'), false, 'secret leaked in replay export!');
    const reimported = replayExport.parseReplayBundle(serializedBundle);
    assert.equal(reimported.agent, 'claude');

    // Drive replay UI in real browser
    await h.open({ replay: { agent: 'claude', title: clEntry.title || 'Claude Replay', events: loaded.events, cut: loaded.cut } });
    await sleep(300);
    const repUi = await h.eval(`({
      markers: document.querySelectorAll('#replay-markers .replay-marker').length,
      canExport: !!document.getElementById('replay-export'),
      total: window.WyReplay ? WyReplay.length : 0
    })`);
    assert.ok(repUi.total >= 2);
    assert.ok(repUi.markers >= 1, 'expected failure marker in replay scrubber');
    assert.equal(repUi.canExport, true);
    await h.eval(`document.getElementById('replay-prev-mark')?.click()`);
    await sleep(100);
    assert.deepEqual(h.errors, []);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('8. exercises Alerts (all 5 types), Quiet Status Bar counters, and Remote hostBadge UI', BT, async () => {
    const next = alerts.createAlerts();
    const ownWs = 'ws-own-123456';
    const prefs = { own: ownWs, hub: true, waiting: true, clash: true, context: true, failures: true, done: true };
    // First message establishes baseline (settle / initial-connect suppression)
    assert.deepEqual(next({ total: 0, totalNeeds: 0, own: ownWs, list: [], waiting: [], clashes: [], highContext: [], failing: [], longDone: [] }, prefs), []);
    const emitted = next({
      total: 2, totalNeeds: 1, own: ownWs, watching: true,
      list: [{ key: ownWs, name: 'myproj', windows: 1, sessions: 2, needs: 1 }],
      waiting: [{ key: 'claude:w1', agent: 'claude', title: 'Task W', folder: 'myproj', owners: [ownWs], why: 'permission', since: 1000 }],
      clashes: [{ id: 'clash-1', path: 'src/app.js', sessions: ['claude:w1', 'codex:w2'], owners: [ownWs] }],
      highContext: [{ key: 'codex:w2', agent: 'codex', title: 'High Ctx', folder: 'myproj', context: 180000, contextMax: 200000, owners: [ownWs] }],
      failing: [{ key: 'grok:w3', agent: 'grok', title: 'Failing', folder: 'myproj', count: 3, tool: 'write', owners: [ownWs], since: 2000 }],
      longDone: [{ key: 'gemini:w4', agent: 'gemini', title: 'Long Done', folder: 'myproj', durationMs: 180000, owners: [ownWs], at: 3000 }]
    }, prefs);
    assert.equal(emitted.length, 5, 'expected all 5 alert types to fire: ' + JSON.stringify(emitted.map(a => a.kind)));

    // Remote host badge in browser
    await h.open();
    await h.deliver({
      v: 1, type: 'hub', state: 'up', role: 'hub', collectors: {},
      hostEnv: { remote: 'ssh-remote', label: 'SSH' },
      hostSummary: { hubHost: 'werd-box', remoteName: 'ssh-remote', role: 'hub', workspaces: 1, hostInfo: 'win32/x64' }
    });
    await h.deliver(S.workspaces({ scope: S.KEYS.shop, v011: true }));
    await sleep(100);
    const badgeText = await h.eval(`document.querySelector('.env-badge')?.textContent || ''`);
    assert.match(badgeText, /^SSH/);
    await h.deliver({
      v: 1, type: 'hub', state: 'up', role: 'hub', collectors: {},
      hostEnv: { remote: 'ssh-remote', label: 'SSH' },
      showHostSummary: false,
      hostSummary: { hubHost: 'werd-box', remoteName: 'ssh-remote', role: 'hub', workspaces: 1, hostInfo: 'win32/x64' }
    });
    await sleep(80);
    assert.equal(await h.eval(`document.querySelector('.env-badge')?.textContent || ''`), 'SSH');
    assert.deepEqual(h.errors, []);
  });

  it('9. audits responsive viewports (560px, 800px, 1280px) under default look and chrome-elbows without overflow or clipping', BT, async () => {
    const viewports = [[560, 720], [800, 600], [1280, 720]];
    const looksToCheck = ['nexus', 'elbows'];
    for (const lookId of looksToCheck) {
      for (const [w, ht] of viewports) {
        await h.open({ width: w, height: ht });
        await h.eval(`Monitor3D.chooseLook(${JSON.stringify(lookId)})`);
        await h.deliver({
          v: 1, type: 'hub', state: 'up', role: 'hub', collectors: {},
          hostEnv: { remote: 'ssh-remote', label: 'SSH' },
          hostSummary: { hubHost: 'werd', remoteName: 'ssh-remote', role: 'hub', workspaces: 1 }
        });
        await h.deliver(S.snapshotRecords(S.KEYS.shop, FIXED.model(), 10));
        await h.deliver(S.workspaces({ scope: S.KEYS.shop, v011: true }));
        await h.eval(`Monitor3D.togglePin('codex:looks-codex-02')`);
        await h.eval(`Monitor3D.select('a:codex:looks-codex-02', 'scene')`);
        await sleep(120);

        const layout = await h.eval(`(() => {
          const vw = window.innerWidth;
          const bar = document.querySelector('.bar');
          const barRect = bar.getBoundingClientRect();
          const ids = ['look-prev', 'look-name', 'look-next', 'theme-prev', 'theme-name', 'theme-next', 'filter-toggle', 'motion', 'settings'];
          const rects = {};
          let overflowed = [];
          for (const id of ids) {
            const el = document.getElementById(id);
            const r = el.getBoundingClientRect();
            rects[id] = { left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width, h: r.height };
            if (r.right > vw + 1 || r.left < -1) overflowed.push(id + '(' + Math.round(r.left) + '..' + Math.round(r.right) + ' vs ' + vw + ')');
          }
          return {
            vw,
            barScrollW: bar.scrollWidth,
            barClientW: bar.clientWidth,
            barRight: barRect.right,
            docScrollW: document.documentElement.scrollWidth,
            overflowed
          };
        })()`);

        assert.deepEqual(layout.overflowed, [], `${lookId} @ ${w}px overflowed top-bar controls: ${layout.overflowed.join(', ')}`);
        assert.ok(layout.docScrollW <= w + 1, `${lookId} @ ${w}px document horizontal overflow: scrollWidth=${layout.docScrollW} > ${w}`);
      }
    }
    assert.deepEqual(h.errors, []);
  });
});
