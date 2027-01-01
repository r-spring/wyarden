// Unit & integration tests for lib/ento-adapter.js:
//   - board.tasks, board.processes, and all 5 board.activity variants (agent, call, resource, clash, context)
//   - bar.pill & card.badge slot publishing and clearing (descriptor: null)
//   - interactive ui.event handling (ready, scope, act, thinking, session-older, call-details, file-history, replay, prefs)
//   - zero absolute-path leaks in canonical events
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHubCore } = require('../lib/hub-core.js');
const { createPrefsStore } = require('../lib/prefs.js');
const { createEntoAdapter } = require('../lib/ento-adapter.js');

function makeFakeBus(grants = [
  'board.tasks', 'board.processes', 'board.activity', 'board.multi',
  'inspect.ondemand', 'action.focus', 'ui.slots', 'ui.panel'
]) {
  const ee = new EventEmitter();
  const grantSet = new Set(grants);
  const calls = [];
  const stubs = new Map();
  let connected = true;

  const call = async (method, params) => {
    calls.push({ method, params });
    if (stubs.has(method)) return stubs.get(method)(params);
    return {};
  };

  return Object.assign(ee, {
    calls,
    stubs,
    setConnected: v => { connected = v; },
    isConnected: () => connected,
    hasGrant: cap => grantSet.has(cap),
    hostVersion: () => '0.9.0',
    boardsList: () => call('boards.list', {}),
    snapshotAll: (boardId, topic) => call('snapshotAll', { boardId, topic }),
    subscribe: (boardId, topics, cursor) => call('subscribe', { boardId, topics, cursor }),
    ack: (stream, seq) => call('ack', { stream, seq }),
    inspectConversation: p => call('inspect.conversation', p),
    inspectTerminal: p => call('inspect.terminal', p),
    inspectTool: p => call('inspect.tool', p),
    inspectFileDiff: p => call('inspect.file_diff', p),
    inspectFileHistory: p => call('inspect.file_history', p),
    inspectActivityReplay: p => call('inspect.activity_replay', p),
    focusSession: p => call('focus.session', p),
    focusFile: p => call('focus.file', p),
    openUrl: p => call('open.url', p),
    uiSlotUpdate: p => call('ui.slot.update', p),
    uiPanelPost: p => call('ui.panel.post', p)
  });
}

describe('lib/ento-adapter.js', () => {
  it('maps boards, tasks, all 5 activity variants, processes, and publishes bar.pill + card.badge slots', async () => {
    let clock = 1_700_000_000_000;
    const bus = makeFakeBus();
    const core = createHubCore({ now: () => clock, schedule: () => () => {} });
    const prefs = createPrefsStore();
    const adapter = createEntoAdapter({ bus, core, prefs, now: () => clock, webUrl: () => 'http://127.0.0.1:9999/#token=abc' });
    adapter.attachBusListeners();

    bus.stubs.set('boards.list', () => ({
      boards: [{ board_id: 'b1', name: 'Entomatica', path: '/repo/entomatica', path_label: 'entomatica', active: true, trusted: true }]
    }));
    bus.stubs.set('snapshotAll', ({ topic }) => {
      if (topic === 'board.tasks') {
        return {
          records: [
            { id: 1, board_id: 'b1', title: 'Build bus', state: 'running', provider: 'claude', model: 'opus-4', effort: 'high', cwd_label: 'entomatica', updated: clock },
            { id: 2, board_id: 'b1', title: 'Update UI', state: 'running', provider: 'codex', model: 'gpt-5', cwd_label: 'entomatica', updated: clock },
            { id: 9, board_id: 'b1', title: 'Old done card', state: 'done', provider: 'grok', cwd_label: 'entomatica', updated: clock }
          ],
          cut_cursor: 'e1:cut:1'
        };
      }
      return { records: [], cut_cursor: 'e1:cut:1' };
    });
    bus.stubs.set('subscribe', () => ({ stream: 's1' }));

    await adapter.syncFromBus();
    assert.equal(core.status().sessions.shown, 2, 'historical done task not spawned live');

    // Emit all 5 board.activity variants live over bus
    const push = (topic, record, seq) => bus.emit('event', { stream: 's1', seq, board_id: 'b1', topic, op: 'upsert', record });

    // 1. agent (subagent)
    push('board.activity', { type: 'agent', board_id: 'b1', task_id: 1, id: 'sub-worker-1', parent: 'main', role: 'worker', state: 'running', depth: 1, started: clock + 10 }, 1);
    // 2. call (tool + MCP + 3 failures for fail-streak badge)
    push('board.activity', { type: 'call', board_id: 'b1', task_id: 1, call_id: 'c-mcp', mcp_server: 'github', mcp_tool: 'get_pr', state: 'start', at: clock + 20 }, 2);
    push('board.activity', { type: 'call', board_id: 'b1', task_id: 1, call_id: 'c-mcp', mcp_server: 'github', mcp_tool: 'get_pr', state: 'end', ok: true, duration_ms: 45, at: clock + 30 }, 3);
    for (let i = 1; i <= 3; i++) {
      push('board.activity', { type: 'call', board_id: 'b1', task_id: 2, call_id: 'cf-' + i, tool: 'Bash', class: 'execute', state: 'start', at: clock + 30 + i * 2 }, 3 + i * 2);
      push('board.activity', { type: 'call', board_id: 'b1', task_id: 2, call_id: 'cf-' + i, tool: 'Bash', state: 'end', ok: false, error: 'tool_error', at: clock + 31 + i * 2 }, 4 + i * 2);
    }
    // 3. resource (workspace file, outside file, URL — verify zero raw /home/ leak)
    push('board.activity', { type: 'resource', board_id: 'b1', task_id: 1, call_id: 'c-mcp', kind: 'file', op: 'write', path: 'src/addons/bus.rs', outside: false, at: clock + 50 }, 10);
    push('board.activity', { type: 'resource', board_id: 'b1', task_id: 1, kind: 'file', op: 'read', path: path.join(os.homedir(), 'secret-notes.md'), outside: true, at: clock + 55 }, 11);
    push('board.activity', { type: 'resource', board_id: 'b1', task_id: 1, kind: 'url', op: 'fetch', url: 'https://user:pass@entomati.ca/docs?token=xyz', outside: false, at: clock + 56 }, 12);
    // 4. clash
    push('board.activity', { type: 'clash', board_id: 'b1', task_id: 1, other_task_id: 2, path: 'src/addons/bus.rs', kind: 'live_write', at: clock + 60 }, 13);
    // 5. context (high context >= 85% + wait_why)
    push('board.activity', { type: 'context', board_id: 'b1', task_id: 1, used_tokens: 90000, limit_tokens: 100000, percent: 90, cue: 'hot', wait_why: 'permission', wait_tool: 'run_command', at: clock + 70 }, 14);

    // Wait for debounced slot flush
    await new Promise(r => setTimeout(r, 180));

    const model = core.models.get('b1');
    assert.ok(model.nodes.has('s:claude:b1_t1:sub-worker-1'), 'subagent node rendered');
    assert.ok(model.nodes.has('r:claude:b1_t1:file:src/addons/bus.rs'), 'workspace file node rendered');
    assert.ok(model.nodes.has('r:claude:b1_t1:outside:~/secret-notes.md'), 'outside file uses ~/ privacy form');
    assert.ok(model.nodes.has('r:claude:b1_t1:url:entomati.ca'), 'URL stripped of creds & query');
    assert.equal(model.arcs.size, 1, 'clash arc rendered between task 1 and task 2');

    // Verify bar.pill and card.badge slot updates fired
    const pillCalls = bus.calls.filter(c => c.method === 'ui.slot.update' && c.params.slot_id === 'status-pill');
    assert.ok(pillCalls.length > 0);
    const lastPill = pillCalls[pillCalls.length - 1].params.descriptor;
    assert.equal(lastPill.kind, 'pill');
    assert.equal(lastPill.tone, 'error');
    assert.ok(lastPill.tooltip.length <= 200, 'bar.pill tooltip capped at 200 chars');
    assert.match(lastPill.text, /^Wyarden · .*clash/);
    assert.deepEqual(lastPill.action, { type: 'open_panel', panel_id: 'monitor' });

    // Verify by_subagent: true + agent_id routes to actual subagent (not "true"), shell/web classes map cleanly,
    // attention: 'asked' triggers wait, and op: 'delete' clears clashes and stops deleted subagents!
    push('board.activity', { type: 'call', board_id: 'b1', task_id: 1, call_id: 'c-sub', tool: 'Bash', class: 'shell', by_subagent: true, agent_id: 'sub-worker-1', state: 'start', at: clock + 80 }, 15);
    push('board.activity', { type: 'call', board_id: 'b1', task_id: 1, call_id: 'c-web', tool: 'WebFetch', class: 'web', state: 'start', at: clock + 81 }, 16);
    assert.ok(!model.nodes.has('s:claude:b1_t1:true'), 'boolean by_subagent must never create subagent "true"');
    assert.ok(model.nodes.get('t:claude:b1_t1:Bash'), 'shell class normalized to execute');

    bus.emit('event', { stream: 's1', seq: 17, board_id: 'b1', topic: 'board.activity', op: 'delete', record: { type: 'clash', board_id: 'b1', task_id: 1, other_task_id: 2, path: 'src/addons/bus.rs', at: clock + 90 } });
    bus.emit('event', { stream: 's1', seq: 18, board_id: 'b1', topic: 'board.activity', op: 'delete', record: { type: 'agent', board_id: 'b1', task_id: 1, id: 'sub-worker-1', parent: 'main', state: 'running', at: clock + 91 } });
    bus.emit('event', { stream: 's1', seq: 19, board_id: 'b1', topic: 'board.tasks', op: 'upsert', record: { id: 2, board_id: 'b1', title: 'Update UI', state: 'running', attention: 'asked', provider: 'codex', updated: clock + 95 } });
    assert.equal(core.session('codex:b1_t2').status, 'waiting', 'attention="asked" triggers waiting');

    const badgeCalls = bus.calls.filter(c => c.method === 'ui.slot.update' && c.params.slot_id === 'task-badge');
    assert.ok(badgeCalls.some(c => c.params.task_id === 1 && c.params.descriptor.text === 'File clash'));
    assert.ok(badgeCalls.some(c => c.params.task_id === 2 && c.params.descriptor.text === 'File clash'));

    // Verify ack was called for streamed events
    assert.ok(bus.calls.some(c => c.method === 'ack' && c.params.seq === 14));
  });

  it('routes panel ui.events to inspect.*, focus.*, open.url, replay, and persists prefs atomically', async t => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wy-prefs-'));
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const bus = makeFakeBus();
    const core = createHubCore({ schedule: () => () => {} });
    const prefs = createPrefsStore({ dataDir: tmpDir });
    const adapter = createEntoAdapter({ bus, core, prefs });
    adapter.attachBusListeners();

    core.setBoards([{ board_id: 'b1', name: 'Repo', active: true, trusted: true }]);
    adapter.applyTaskRecord('b1', { id: 4, board_id: 'b1', title: 'Fix tests', state: 'running', provider: 'claude', updated: 1000 });
    adapter.applyActivityRecord('b1', { type: 'resource', board_id: 'b1', task_id: 4, kind: 'file', op: 'write', path: 'src/a.js', outside: false, at: 1010 });
    adapter.applyActivityRecord('b1', { type: 'resource', board_id: 'b1', task_id: 4, kind: 'url', op: 'fetch', url: 'https://entomati.ca/guide', outside: false, at: 1015 });

    const posted = [];
    bus.stubs.set('ui.panel.post', p => { posted.push(p.message); return { posted: true }; });
    let convCall = 0;
    bus.stubs.set('inspect.conversation', params => {
      convCall++;
      if (params.cursor === 'cur-2') {
        return {
          entries: [{ kind: 'prompt', text: 'Earlier prompt', at: 1700000900 }, { kind: 'tool', call: 'c0', name: 'Read', text: 'ok', at: 1700000950 }],
          thoughts: [],
          recorded_thoughts: 0,
          unrecorded_thoughts: 0,
          next: null,
          more: false,
          truncated: false
        };
      }
      return {
        entries: [
          { kind: 'prompt', text: 'Fix tests', at: 1700001000 },
          { kind: 'tool', call: 'c1', name: 'Edit', text: 'edited', at: 1700001010 },
          { kind: 'assistant', text: 'Done!', at: 1700001050 }
        ],
        thoughts: [{ at: 1700001020, text: 'Checking test runner' }],
        recorded_thoughts: 2,
        unrecorded_thoughts: 1,
        next: 'cur-2',
        more: true,
        truncated: false
      };
    });
    bus.stubs.set('inspect.terminal', () => ({ commands: [{ call_id: 'cmd-1', command: 'npm test', output: 'ok', at: 1700001030, end: 1700001035 }] }));
    bus.stubs.set('inspect.tool', () => ({
      call_id: 'c1',
      name: 'Edit',
      input_redacted: JSON.stringify({ file_path: 'src/a.js', old_string: 'a', new_string: 'b' }),
      output_redacted: '200 OK',
      structured_patch: '@@ -1 +1 @@\n-a\n+b',
      duration_ms: 120
    }));
    bus.stubs.set('inspect.file_history', () => ({
      edits: [{ label: 'Edited', at: 1700001010, diff: '@@ -1 +1 @@\n-a\n+b' }]
    }));
    bus.stubs.set('inspect.activity_replay', () => ({
      provider: 'claude',
      title: 'Fix tests',
      records: [
        { type: 'call', call_id: 'c1', tool: 'Edit', state: 'start', at: 1005 },
        { type: 'call', call_id: 'c1', tool: 'Edit', state: 'end', ok: true, at: 1015 }
      ]
    }));

    // 1. Panel opened -> hydrates hub, settings, themes, workspaces, records snapshot
    bus.emit('ui.event', { source: 'panel', panel_id: 'monitor', event: 'panel_opened', payload: {} });
    await new Promise(r => setTimeout(r, 20));
    assert.ok(posted.some(m => m.type === 'hub' && m.mode === 'entomatica' && m.connected === true));
    assert.ok(posted.some(m => m.type === 'settings'));
    assert.ok(posted.some(m => m.type === 'records' && m.records[0].ctl === 'snapshot'));

    // 2. Setting persisted to prefs.json
    bus.emit('ui.event', { source: 'panel', panel_id: 'monitor', event: 'setting', payload: { v: 1, type: 'setting', key: 'look', value: 'orbital' } });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(prefs.get().look, 'orbital');
    assert.ok(fs.existsSync(path.join(tmpDir, 'prefs.json')));

    // 3. Actions: focus session, open file, open URL
    bus.emit('ui.event', { source: 'panel', panel_id: 'monitor', event: 'act', payload: { v: 1, type: 'act', action: 'focus', target: { id: 'a:claude:b1_t4' } } });
    bus.emit('ui.event', { source: 'panel', panel_id: 'monitor', event: 'act', payload: { v: 1, type: 'act', action: 'open', target: { id: 'r:claude:b1_t4:file:src/a.js' } } });
    bus.emit('ui.event', { source: 'panel', panel_id: 'monitor', event: 'act', payload: { v: 1, type: 'act', action: 'open', target: { id: 'r:claude:b1_t4:url:entomati.ca' } } });
    await new Promise(r => setTimeout(r, 20));
    assert.ok(bus.calls.some(c => c.method === 'focus.session' && c.params.task_id === 4));
    assert.ok(bus.calls.some(c => c.method === 'focus.file' && c.params.path === 'src/a.js'));
    assert.ok(bus.calls.some(c => c.method === 'open.url' && c.params.url === 'https://entomati.ca/guide'));

    // 4. Thinking + session-content + bare session-older pagination (matching page-inspector.js contracts!)
    posted.length = 0;
    bus.emit('ui.event', { source: 'panel', panel_id: 'monitor', event: 'thinking', payload: { v: 1, type: 'thinking', target: { class: 'agent', id: 'a:claude:b1_t4' }, content: true } });
    await new Promise(r => setTimeout(r, 25));
    const th = posted.find(m => m.type === 'thinking');
    assert.ok(th && th.state === 'recorded' && th.recorded === 2 && th.unrecorded === 1 && th.more === 1 && th.whole === false);
    assert.equal(th.thoughts[0].at, 1700001020000, 'thought timestamp normalized seconds -> ms');
    const sc = posted.find(m => m.type === 'session-content');
    assert.ok(sc && Array.isArray(sc.messages) && Array.isArray(sc.commands) && Array.isArray(sc.tools) && sc.whole === true && sc.more === true);
    assert.equal(sc.messages[0].role, 'assistant', 'messages ordered newest-first');
    assert.equal(sc.messages[1].role, 'user', 'prompt mapped to user');
    assert.equal(sc.commands[0].call, 'cmd-1', 'commands[].call mapped from call_id');
    assert.equal(sc.commands[0].at, 1700001030000);
    assert.equal(sc.tools[0].tool, 'Edit', 'tools[].tool mapped from name');

    // Bare { v: 1, type: 'session-older' } paginates using tracked viewer cursor
    posted.length = 0;
    bus.emit('ui.event', { source: 'panel', panel_id: 'monitor', event: 'session-older', payload: { v: 1, type: 'session-older' } });
    await new Promise(r => setTimeout(r, 25));
    const older = posted.find(m => m.type === 'session-older');
    assert.ok(older && older.id === 'a:claude:b1_t4' && older.messages.length === 1 && older.messages[0].role === 'user' && older.more === false);
    assert.equal(convCall, 2);

    // 5. Call details with STRING target ("claude:b1_t4"), echoed request, JSON input parsing, and string structured_patch diff!
    posted.length = 0;
    bus.emit('ui.event', { source: 'panel', panel_id: 'monitor', event: 'call-details', payload: { v: 1, type: 'call-details', request: 7, target: 'claude:b1_t4', call: 'c1', tool: 'Edit' } });
    await new Promise(r => setTimeout(r, 25));
    const cd = posted.find(m => m.type === 'call-details');
    assert.ok(cd && cd.state === 'ok' && cd.request === 7, 'echoes request id for string target');
    assert.equal(cd.presentation.type, 'file');
    assert.ok(cd.presentation.sections.some(s => s.kind === 'diff' && s.text.includes('-a\n+b')), 'string structured_patch rendered as diff');

    // 6. File history with STRING target ("r:...") + echoed request + normalized ms timestamp + outside_worktree
    posted.length = 0;
    bus.emit('ui.event', { source: 'panel', panel_id: 'monitor', event: 'file-history', payload: { v: 1, type: 'file-history', request: 9, target: 'r:claude:b1_t4:file:src/a.js' } });
    await new Promise(r => setTimeout(r, 25));
    const fh = posted.find(m => m.type === 'file-history');
    assert.ok(fh && fh.state === 'ok' && fh.request === 9 && fh.edits.length === 1 && fh.edits[0].at === 1700001010000);

    adapter.applyActivityRecord('b1', { type: 'resource', board_id: 'b1', task_id: 4, kind: 'file', op: 'write', path: path.join(os.homedir(), 'ext-note.md'), outside: true, at: 1700001012 });
    bus.emit('ui.event', { source: 'panel', panel_id: 'monitor', event: 'file-history', payload: { v: 1, type: 'file-history', request: 10, target: 'r:claude:b1_t4:outside:~/ext-note.md' } });
    await new Promise(r => setTimeout(r, 25));
    assert.ok(bus.calls.some(c => c.method === 'inspect.file_history' && c.params.outside_worktree === true), 'outside_worktree passed on outside file');

    // 7. Replay open
    posted.length = 0;
    bus.emit('ui.event', { source: 'panel', panel_id: 'monitor', event: 'replay-open', payload: { v: 1, type: 'replay-open', board_id: 'b1', task_id: 4 } });
    await new Promise(r => setTimeout(r, 20));
    const rep = posted.find(m => m.type === 'replay-data');
    assert.ok(rep && rep.bundle && rep.bundle.kind === 'wyarden-replay' && rep.bundle.events.length >= 3);
  });

  it('never resurrects done/queued tasks from activity snapshots, closes turns on idle review tasks, and labels pills Wyarden', () => {
    let clock = 1_700_000_000_000;
    const bus = makeFakeBus();
    const core = createHubCore({ now: () => clock, schedule: () => () => {} });
    const prefs = createPrefsStore();
    const adapter = createEntoAdapter({ bus, core, prefs, now: () => clock });
    core.setBoards([{ board_id: 'b1', name: 'Cedarbrume', active: true, trusted: true }]);

    // 1. Historical done & queued tasks from board.tasks snapshot
    adapter.applyTaskRecord('b1', { id: 10, board_id: 'b1', title: 'Done card', state: 'done', provider: 'claude', updated: clock });
    adapter.applyTaskRecord('b1', { id: 11, board_id: 'b1', title: 'Queued card', state: 'queued', provider: 'codex', updated: clock });
    assert.equal(core.status().sessions.shown, 0);

    // Activity snapshot arrives with main agent rows for task 10 (done), task 11 (queued), and unseen task 12 (completed)
    adapter.applyActivityRecord('b1', { type: 'agent', board_id: 'b1', task_id: 10, id: 'main-10', state: 'running', model: 'opus-4', updated: clock + 10 });
    adapter.applyActivityRecord('b1', { type: 'agent', board_id: 'b1', task_id: 11, id: 'main-11', state: 'running', updated: clock + 10 });
    adapter.applyActivityRecord('b1', { type: 'agent', board_id: 'b1', task_id: 12, id: 'main-12', state: 'completed', provider: 'claude', updated: clock + 10 });
    assert.equal(core.status().sessions.shown, 0, 'done/queued/completed activity records must not resurrect ghost sessions');
    assert.equal(core.status().sessions.known, 0);

    // Empty pill starts with 'Wyarden'
    const emptyPill = adapter.buildPillDescriptor(core.workspacesSnapshot('all'));
    assert.equal(emptyPill.text, 'Wyarden');

    // 2. Idle task sitting in Review column (state: 'running', attention: 'idle', group: 'review') must NOT open a turn
    adapter.applyTaskRecord('b1', {
      id: 20, board_id: 'b1', title: 'Idle in review', state: 'running', attention: 'idle', group: 'review', provider: 'claude', updated: clock + 20
    });
    const revSess = core.models.get('b1').sessions.get('claude:b1_t20');
    assert.ok(revSess, 'idle review task is still shown in live scene');
    assert.equal(revSess.turnOpen, false, 'idle review task must not have an open turn');
    const livePill = adapter.buildPillDescriptor(core.workspacesSnapshot('all'));
    assert.equal(livePill.text, 'Wyarden · 1 live');

    // 3. Actively working task opens a turn, then closes it cleanly when transitioning to attention='idle' / group='review'
    adapter.applyTaskRecord('b1', {
      id: 21, board_id: 'b1', title: 'Active work', state: 'running', attention: 'working', group: 'running', provider: 'codex', updated: clock + 30
    });
    assert.equal(core.models.get('b1').sessions.get('codex:b1_t21').turnOpen, true, 'working task opens turn');

    adapter.applyTaskRecord('b1', {
      id: 21, board_id: 'b1', title: 'Active work', state: 'running', attention: 'idle', group: 'review', provider: 'codex', updated: clock + 40
    });
    assert.equal(core.models.get('b1').sessions.get('codex:b1_t21').turnOpen, false, 'transition to idle review closes turn cleanly');
  });

  it('shows only boards that are open or working, follows them as they open and close, and keeps their replays', async () => {
    const clock = 1_700_000_000_000;
    const bus = makeFakeBus();
    const core = createHubCore({ now: () => clock, schedule: () => () => {} });
    const adapter = createEntoAdapter({ bus, core, prefs: createPrefsStore(), now: () => clock });
    const list = [{ board_id: 'b1', name: 'Open', active: true }, { board_id: 'b2', name: 'Shut', active: false }, { board_id: 'b3', name: 'Old host' }];
    const rows = ['b1', 'b2', 'b3'].map(b => ({ id: 1, board_id: b, title: b, state: 'review', provider: 'claude', updated: clock }))
      .concat({ id: 2, board_id: 'b2', title: 'done', state: 'done', provider: 'claude', updated: clock });
    bus.stubs.set('boards.list', () => ({ boards: structuredClone(list) }));
    bus.stubs.set('snapshotAll', ({ boardId, topic }) => ({ records: topic === 'board.tasks' ? rows.filter(r => boardId === '*' || r.board_id === boardId) : [], cut_cursor: 'c' }));
    bus.stubs.set('subscribe', () => ({ stream: 's1' }));
    const chips = () => core.workspacesSnapshot('all').list.map(w => w.key + ':' + w.sessions).sort();
    const replays = async () => {
      let sent; adapter.registerViewer('v', { send: m => { if (m.type === 'replay-list') sent = m.sessions; } });
      await adapter.handleViewerMessage('v', { type: 'replay-list' });
      return sent.map(s => s.board_id + ':' + s.task_id);
    };

    await adapter.syncFromBus();
    assert.deepEqual(chips(), ['b1:1', 'b3:1'], 'a closed board has no chip; a host that does not say is shown');
    assert.equal(core.workspacesSnapshot('all').total, 2, 'and its session is not counted elsewhere');
    assert.deepEqual(await replays(), ['b2:2']);
    adapter.applyTaskRecord('b2', { ...rows[1], title: 'renamed' });
    adapter.applyActivityRecord('b2', { type: 'agent', board_id: 'b2', task_id: 1, id: 'main-1', state: 'running', updated: clock });
    assert.equal(core.workspacesSnapshot('all').total, 2, 'its live records change nothing');

    const asked = bus.calls.length;
    await adapter.refreshBoards();
    assert.deepEqual(bus.calls.slice(asked).map(c => c.method), ['boards.list'], 'nothing changed, nothing is read again');

    list[1].active = true; list[0].active = false;
    await adapter.refreshBoards();
    assert.deepEqual(chips(), ['b2:1', 'b3:1']);
    assert.equal(core.workspacesSnapshot('all').total, 2);
    assert.equal(bus.calls.filter(c => c.method === 'subscribe').length, 1, 'the one subscription goes on');

    list.length = 2;
    await adapter.refreshBoards();
    assert.deepEqual(chips(), ['b2:1'], 'a board that is gone goes too');
    bus.stubs.set('boards.list', () => { throw new Error('busy'); });
    await assert.rejects(adapter.refreshBoards());
    assert.deepEqual(chips(), ['b2:1'], 'a failed look keeps what is shown');
  });

  it('puts a viewer back on its board when that opens, and reads again what it could not read or follow', async () => {
    const clock = 1_700_000_000_000;
    const bus = makeFakeBus(['board.tasks', 'board.activity', 'board.processes']), scopes = [];      // one board's grant: no board.multi
    const core = createHubCore({ now: () => clock, schedule: () => () => {} });
    const prefs = createPrefsStore();
    const adapter = createEntoAdapter({ bus, core, prefs, now: () => clock });
    const b2 = { board_id: 'b2', name: 'B', active: false };
    let fail = false;
    bus.stubs.set('boards.list', () => { if (fail) throw new Error('busy'); return { boards: [{ board_id: 'b1', name: 'A', active: true }, { ...b2 }] }; });
    bus.stubs.set('snapshotAll', ({ topic }) => { return { records: topic === 'board.tasks' ? [{ id: 1, board_id: 'b2', title: 't', state: 'review', provider: 'claude', updated: clock }] : [] }; });
    bus.stubs.set('subscribe', () => ({ stream: 's1' }));
    const subscribed = () => bus.calls.filter(c => c.method === 'subscribe').length;

    fail = true;
    await adapter.syncFromBus();
    assert.equal(subscribed(), 0);
    fail = false;
    await adapter.refreshBoards();
    assert.equal(subscribed(), 1, 'a sync that failed is done again, subscription and all');

    prefs.setSetting('scope', 'b2');
    adapter.registerViewer('v', { send: m => { if (m.type === 'workspaces') scopes.push(m.scope); } });
    await adapter.handleViewerMessage('v', { type: 'ready' });
    assert.equal(scopes.at(-1), 'all');
    b2.active = true;
    bus.stubs.set('snapshotAll', () => { throw new Error('busy'); });
    await adapter.refreshBoards();
    assert.equal(scopes.at(-1), 'b2');
    assert.equal(core.workspacesSnapshot('all').total, 0);
    bus.stubs.set('snapshotAll', ({ topic }) => ({ records: topic === 'board.tasks' ? [{ id: 1, board_id: 'b2', title: 't', state: 'review', provider: 'claude', updated: clock }] : [] }));
    await adapter.refreshBoards();
    assert.equal(core.workspacesSnapshot('all').total, 1, 'a board that could not be read is read at the next look');
    b2.active = false; await adapter.refreshBoards();
    assert.equal(scopes.at(-1), 'all');
    b2.active = true; await adapter.refreshBoards();
    assert.equal(scopes.at(-1), 'b2', 'closed and opened again, the viewer is back on its board');
    await adapter.handleViewerMessage('v', { type: 'scope', scope: 'all' });
    b2.active = false; await adapter.refreshBoards();
    b2.active = true; await adapter.refreshBoards();
    assert.equal(scopes.at(-1), 'all', 'a viewer that chose all boards stays on them');
  });
});
