// Tests for Phase 2 (1.2.x) Replay Markers & Redacted `.wyarden-replay.json` Export/Import:
//   - lib/replay-export.js: extractMarkers, buildBundle, parseReplayBundle, privacy boundary
//   - lib/view.js: MonitorView.importReplay(), showReplay() exportReplay message handling, isolation
//   - package.json: wyardenMonitor.importReplay command & view/item/context ordering
//   - media/replay-host.js + media/style.css: markers DOM, prev/next stepping, zero extra <input>s, host/Blob export
'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const C = require('../lib/contract.js');
const replay = require('../lib/replay.js');
const replayExport = require('../lib/replay-export.js');
const { MonitorView } = require('../lib/view.js');
const M = require('../media/model.js');
const fx = require('./fixtures/replay-record.js');
const { findBrowser, Harness, sleep } = require('./page-harness.js');

const ROOT = path.resolve(__dirname, '..');

function tempDir(t, prefix = 'wym-rex-') {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function baseEvent(over = {}) {
  return {
    v: 1,
    t: 1700000000000,
    agent: 'claude',
    session: '11111111-2222-4333-8444-555555555555',
    ws: 'aaaaaaaaaaaa',
    ev: 'session.start',
    grade: 'derived',
    src: 'hook:SessionStart',
    ...over
  };
}

function makeRichReplayEvents() {
  const s1 = '11111111-2222-4333-8444-555555555555';
  const s2 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const t0 = 1700000000000;
  return [
    baseEvent({ t: t0, session: s1, ev: 'session.start', root: { name: 'proj' }, title: 'Investigate build' }),
    baseEvent({ t: t0 + 100, session: s1, ev: 'turn.start', turn: 'turn-1', chars: 42 }),
    baseEvent({ t: t0 + 200, session: s1, ev: 'tool.start', call: 'c-edit-1', tool: 'Edit', class: 'edit' }),
    baseEvent({ t: t0 + 250, session: s1, ev: 'resource.touch', call: 'c-edit-1', kind: 'file', op: 'write', path: 'src/app.js' }),
    baseEvent({ t: t0 + 300, session: s1, ev: 'tool.end', call: 'c-edit-1', tool: 'Edit', ok: true, ms: 100, msGrade: 'exact' }),
    baseEvent({ t: t0 + 400, session: s1, ev: 'tool.start', call: 'c-bash-1', tool: 'Bash', class: 'execute' }),
    baseEvent({ t: t0 + 500, session: s1, ev: 'wait.start', why: 'permission', tool: 'Bash' }),
    baseEvent({ t: t0 + 600, session: s1, ev: 'wait.end', why: 'permission', answer: 'allowed' }),
    baseEvent({ t: t0 + 700, session: s1, ev: 'tool.end', call: 'c-bash-1', ok: false, error: 'tool_error', ms: 300, msGrade: 'exact' }),
    baseEvent({ t: t0 + 800, session: s1, ev: 'subagent.start', sub: 'sub-1', type: 'Explore', parentCall: 'c-agent-1' }),
    baseEvent({ t: t0 + 900, session: s1, ev: 'mcp.start', call: 'c-mcp-1', server: 'docs', tool: 'search' }),
    baseEvent({ t: t0 + 1000, session: s1, ev: 'mcp.end', call: 'c-mcp-1', server: 'docs', tool: 'search', ok: false, error: 'tool_error' }),
    baseEvent({ t: t0 + 1100, session: s2, agent: 'codex', ev: 'session.start', root: { name: 'proj' } }),
    baseEvent({ t: t0 + 1200, session: s2, agent: 'codex', ev: 'tool.start', call: 'c-edit-2', tool: 'apply_patch', class: 'edit' }),
    // Same-session write does NOT clash; second-session write to src/app.js DOES clash
    baseEvent({ t: t0 + 1250, session: s1, ev: 'resource.touch', call: 'c-edit-1b', kind: 'file', op: 'write', path: 'src/app.js' }),
    baseEvent({ t: t0 + 1300, session: s2, agent: 'codex', ev: 'resource.touch', call: 'c-edit-2', kind: 'file', op: 'write', path: 'src/app.js' }),
    baseEvent({ t: t0 + 1400, session: s1, ev: 'subagent.stop', sub: 'sub-1', type: 'Explore' }),
    baseEvent({ t: t0 + 1500, session: s1, ev: 'turn.end', outcome: 'done', asks: false })
  ];
}

function fakeReplayVscode(answers = {}) {
  const calls = [];
  const panels = [];
  const uri = value => ({ scheme: 'file', value, fsPath: value, toString: () => 'file:' + value });
  return {
    calls,
    panels,
    Uri: {
      joinPath: (base, ...parts) => uri([base.value, ...parts].join('/')),
      file: p => uri(p)
    },
    ViewColumn: { Active: -1, Beside: -2, One: 1 },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    window: {
      activeColorTheme: { kind: 2 },
      showOpenDialog: async opts => { calls.push(['showOpenDialog', opts]); return answers.open; },
      showSaveDialog: async opts => { calls.push(['showSaveDialog', opts]); return answers.save; },
      showInformationMessage: async text => { calls.push(['info', text]); },
      showWarningMessage: async text => { calls.push(['warning', text]); },
      createWebviewPanel(type, title, column, options) {
        const panel = {
          type,
          title,
          column,
          options,
          posted: [],
          handlers: {},
          webview: {
            html: '',
            asWebviewUri: u => ({ toString: () => 'https://example.invalid/' + u.value + '/' }),
            postMessage: m => { panel.posted.push(m); return Promise.resolve(true); },
            onDidReceiveMessage: fn => { panel.handlers.message = fn; }
          }
        };
        panels.push(panel);
        return panel;
      }
    }
  };
}

function makeFakeView(t, answers = {}, folders = []) {
  const dir = tempDir(t, 'wym-view-');
  fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'media', 'page.html'),
    '<meta http-equiv="Content-Security-Policy" content="{{csp}}"><script nonce="{{nonce}}" src="{{base}}/page.js"></script>'
  );
  const vscode = fakeReplayVscode(answers);
  const state = new Map();
  const context = {
    extensionPath: dir,
    extensionUri: { value: 'ext' },
    workspaceState: { get: k => state.get(k), update: async (k, v) => { state.set(k, v); } }
  };
  const view = new MonitorView(vscode, context, {
    client: { role: 'hub', update() {}, resolve: async () => ({ kind: 'none' }) },
    folders: () => folders,
    collectors: () => ({}),
    log: () => {}
  });
  return { vscode, view, dir };
}

describe('lib/replay-export.js extractMarkers()', () => {
  it('extracts failed, wait, clash, and subagent markers with accurate 1-based step indices and labels', () => {
    const events = makeRichReplayEvents();
    const markers = replayExport.extractMarkers(events);

    assert.deepEqual(
      markers.map(m => [m.kind, m.index]),
      [
        ['wait', 7],
        ['failed', 9],
        ['subagent', 10],
        ['failed', 12],
        ['clash', 16]
      ]
    );
    assert.match(markers[0].label, /permission.*Bash/i);
    assert.match(markers[1].label, /Failed: Bash/);
    assert.match(markers[2].label, /Subagent: Explore/);
    assert.match(markers[3].label, /Failed: docs \/ search/);
    assert.match(markers[4].label, /File clash: src\/app\.js/);

    // Verify each marker.index applied through MonitorModel actually produces that state in the model
    const atFail = M.create();
    for (const e of events.slice(0, markers[1].index)) atFail.apply(e);
    const bashNode = atFail.nodes.get('t:claude:11111111-2222-4333-8444-555555555555:Bash');
    assert.equal(bashNode.status, 'failed');

    const atClash = M.create();
    for (const e of events.slice(0, markers[4].index)) atClash.apply(e);
    assert.equal(atClash.arcs.size, 1, 'model creates clash arc at clash marker index');
  });

  it('bounds markers to MAX_MARKERS while preserving high-severity markers in chronological order', () => {
    const events = [baseEvent()];
    const t0 = 1700000000000;
    for (let i = 0; i < 240; i++) {
      events.push(baseEvent({ t: t0 + i + 1, ev: 'subagent.start', sub: 'sub-' + i, type: 'Worker' }));
    }
    events.push(baseEvent({ t: t0 + 300, ev: 'tool.end', call: 'c-fail', tool: 'Bash', ok: false }));
    events.push(baseEvent({ t: t0 + 301, ev: 'wait.start', why: 'question' }));
    events.push(baseEvent({ t: t0 + 302, session: '11111111-2222-4333-8444-555555555555', ev: 'resource.touch', kind: 'file', op: 'write', path: 'shared.txt' }));
    events.push(baseEvent({ t: t0 + 303, session: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', agent: 'codex', ev: 'resource.touch', kind: 'file', op: 'write', path: 'shared.txt' }));

    const markers = replayExport.extractMarkers(events);
    assert.equal(markers.length, replayExport.MAX_MARKERS);
    assert.ok(markers.some(m => m.kind === 'failed'), 'failed marker preserved');
    assert.ok(markers.some(m => m.kind === 'wait'), 'wait marker preserved');
    assert.ok(markers.some(m => m.kind === 'clash'), 'clash marker preserved');
    for (let i = 1; i < markers.length; i++) {
      assert.ok(markers[i].index > markers[i - 1].index, 'chronological order preserved');
    }
  });
});

describe('lib/replay-export.js buildBundle() & parseReplayBundle()', () => {
  it('round-trips a real session replay and sanitizes metadata cleanly', async t => {
    const dir = tempDir(t, 'wym-rex-real-');
    const { file, session } = fx.write(dir);
    const read = await replay.readReplay(file, session);

    const bundle = replayExport.buildBundle(read.events, {
      title: '  Fix\tbug\nin\u0000prod  ',
      agent: 'claude',
      cut: false,
      exportedAt: '2026-12-07T19:00:00.000Z',
      secretPrompt: 'SHOULD_NOT_SURVIVE'
    });

    assert.equal(bundle.v, 1);
    assert.equal(bundle.kind, 'wyarden-replay');
    assert.equal(bundle.agent, 'claude');
    assert.equal(bundle.title, 'Fix bug in prod');
    assert.equal(bundle.cut, false);
    assert.equal(bundle.exportedAt, '2026-12-07T19:00:00.000Z');
    assert.equal('secretPrompt' in bundle, false);
    assert.equal(bundle.events.length, read.events.length);

    const parsed = replayExport.parseReplayBundle(JSON.stringify(bundle, null, 2));
    assert.deepEqual(parsed, bundle);
    assert.ok(!JSON.stringify(parsed).includes('SECRET'));
    assert.ok(!JSON.stringify(parsed).includes('invented prompt'));
  });

  it('strips raw prompts, commands, outputs, thinking, secrets, and unsafe URL parts on export and import', () => {
    const dirtyEvents = [
      {
        ...baseEvent({
          ev: 'session.start',
          title: 'A'.repeat(120),
          space: 'proj'
        }),
        prompt: 'RAW_PROMPT_SECRET',
        thinking: 'RAW_THINKING_SECRET',
        command: 'echo RAW_CMD_SECRET',
        output: 'RAW_OUTPUT_SECRET',
        extraNested: { apiKey: 'SECRET_KEY' }
      },
      {
        ...baseEvent({
          ev: 'tool.start',
          call: 'C:\\Users\\alice\\SECRET_CALL',
          tool: 'curl -H "Authorization: Bearer SECRET_BEARER" https://evil.example',
          class: 'execute'
        }),
        tool_input: { command: 'cat ~/.ssh/id_rsa' }
      },
      {
        ...baseEvent({
          ev: 'resource.touch',
          call: 'c-url',
          kind: 'url',
          op: 'read',
          url: 'https://user:SECRET_PASS@docs.example.com/path/page?token=SECRET_QUERY#SECRET_FRAG'
        }),
        rawBody: 'HTML_SECRET'
      },
      {
        ...baseEvent({
          ev: 'tool.end',
          call: 'c-fail',
          tool: 'Bash',
          ok: false,
          error: 'RAW_STDERR_SECRET_TOKEN'
        }),
        tool_response: { stderr: 'SECRET_STDERR' }
      },
      // Invalid events mixed into buildBundle are dropped (unknown event and >120 char session.start title)
      { v: 1, ev: 'not.a.real.event', t: 10, agent: 'claude', session: 's1', grade: 'exact' },
      baseEvent({ ev: 'session.start', title: 'Z'.repeat(150) })
    ];

    const bundle = replayExport.buildBundle(dirtyEvents, { title: 'T'.repeat(100), secretField: 'TOP_SECRET' });
    assert.equal(bundle.events.length, 4, 'invalid events dropped in buildBundle');
    assert.equal(bundle.title.length, 80, 'bundle metadata title cleaned to <= 80');
    const serialized = JSON.stringify(bundle);
    for (const secret of ['RAW_PROMPT_SECRET', 'RAW_THINKING_SECRET', 'RAW_CMD_SECRET', 'RAW_OUTPUT_SECRET', 'SECRET_KEY',
      'SECRET_CALL', 'SECRET_BEARER', 'id_rsa', 'SECRET_PASS', 'SECRET_QUERY', 'SECRET_FRAG', 'HTML_SECRET', 'RAW_STDERR_SECRET_TOKEN', 'SECRET_STDERR', 'TOP_SECRET']) {
      assert.ok(!serialized.includes(secret), 'secret leaked into bundle: ' + secret);
    }
    assert.equal(bundle.events[0].title.length, 120);
    assert.match(bundle.events[1].call, /^id-[0-9a-f]{12}$/);
    assert.match(bundle.events[1].tool, /^unnamed-[0-9a-f]{6}$/);
    assert.equal(bundle.events[2].url, 'https://docs.example.com/path/page');
    assert.equal(bundle.events[3].error, 'tool_error');

    // Also verify parseReplayBundle strips unvalidated extra fields on valid events & root
    const tamperedJson = JSON.stringify({
      v: 1,
      kind: 'wyarden-replay',
      exportedAt: '2026-12-07T19:00:00.000Z',
      title: 'Clean',
      extraMetaSecret: 'META_SECRET',
      events: [
        { ...bundle.events[0], prompt: 'IMPORTED_PROMPT_SECRET', thinking: 'IMPORTED_THINKING', command: 'IMPORTED_CMD', output: 'IMPORTED_OUT' }
      ]
    });
    const parsed = replayExport.parseReplayBundle(tamperedJson);
    const parsedJson = JSON.stringify(parsed);
    for (const s of ['META_SECRET', 'IMPORTED_PROMPT_SECRET', 'IMPORTED_THINKING', 'IMPORTED_CMD', 'IMPORTED_OUT']) {
      assert.ok(!parsedJson.includes(s), 'secret survived parseReplayBundle: ' + s);
    }
    assert.deepEqual(Object.keys(parsed).sort(), ['events', 'exportedAt', 'kind', 'title', 'v']);
  });

  it('caps bundle events at MAX_EVENTS (20000) and marks cut=true on export', () => {
    const many = [];
    for (let i = 0; i < 20050; i++) {
      many.push(baseEvent({ t: 1700000000000 + i, ev: 'turn.start', chars: i }));
    }
    const bundle = replayExport.buildBundle(many, { title: 'Long session' });
    assert.equal(bundle.events.length, replayExport.MAX_EVENTS);
    assert.equal(bundle.cut, true);
    assert.equal(bundle.events[0].chars, 50, 'keeps the most recent 20000 events');
  });

  it('rejects malformed JSON, wrong metadata, oversized payloads, prototype keys, and invalid/unsafe events on import', () => {
    assert.throws(() => replayExport.parseReplayBundle(''));
    assert.throws(() => replayExport.parseReplayBundle('[]'));
    assert.throws(() => replayExport.parseReplayBundle('"hello"'));
    assert.throws(() => replayExport.parseReplayBundle('{not json'));
    assert.throws(() => replayExport.parseReplayBundle(JSON.stringify({ v: 2, kind: 'wyarden-replay', exportedAt: '2026-12-07T00:00:00Z', events: [] })));
    assert.throws(() => replayExport.parseReplayBundle(JSON.stringify({ v: 1, kind: 'other', exportedAt: '2026-12-07T00:00:00Z', events: [] })));
    assert.throws(() => replayExport.parseReplayBundle(JSON.stringify({ v: 1, kind: 'wyarden-replay', exportedAt: 'bad-date', events: [] })));
    assert.throws(() => replayExport.parseReplayBundle(JSON.stringify({ v: 1, kind: 'wyarden-replay', exportedAt: '2026-12-07T00:00:00Z', agent: 'evil', events: [] })));

    // Prototype pollution keys at root and nested inside event
    assert.throws(() => replayExport.parseReplayBundle('{"v":1,"kind":"wyarden-replay","exportedAt":"2026-12-07T00:00:00Z","__proto__":{"polluted":true},"events":[]}'));
    assert.throws(() => replayExport.parseReplayBundle('{"v":1,"kind":"wyarden-replay","exportedAt":"2026-12-07T00:00:00Z","events":[{"v":1,"t":1,"agent":"claude","session":"s1","ws":"","ev":"session.start","grade":"exact","constructor":{"prototype":{"x":1}}}]}'));

    // Oversized byte payload and oversized event count
    const valid = replayExport.buildBundle([baseEvent()]);
    const validText = JSON.stringify(valid);
    assert.throws(() => replayExport.parseReplayBundle(validText, { maxBytes: 10 }), /exceeds/);
    const bigBundle = JSON.stringify({
      v: 1,
      kind: 'wyarden-replay',
      exportedAt: '2026-12-07T00:00:00Z',
      events: Array.from({ length: 5 }, (_, i) => baseEvent({ t: i + 1 }))
    });
    assert.throws(() => replayExport.parseReplayBundle(bigBundle, { maxEvents: 3 }), /exceeds 3 events/);

    // Invalid events rejected on import: bad Model.validate, absolute path, javascript URL, bad session
    for (const badEvent of [
      { v: 1, t: 1, agent: 'claude', session: 's1', ws: '', ev: 'unknown.ev', grade: 'exact' },
      baseEvent({ session: '/etc/passwd' }),
      baseEvent({ ws: '../escape' }),
      baseEvent({ ev: 'resource.touch', kind: 'file', op: 'read', path: '/etc/passwd' }),
      baseEvent({ ev: 'resource.touch', kind: 'file', op: 'read', path: 'C:\\Users\\bob\\secret.txt' }),
      baseEvent({ ev: 'resource.touch', kind: 'file', op: 'read', path: '../outside.js' }),
      baseEvent({ ev: 'resource.touch', kind: 'url', op: 'read', url: 'javascript:alert(1)' })
    ]) {
      const payload = JSON.stringify({ v: 1, kind: 'wyarden-replay', exportedAt: '2026-12-07T00:00:00Z', events: [badEvent] });
      assert.throws(() => replayExport.parseReplayBundle(payload), /invalid event/, 'rejected ' + JSON.stringify(badEvent));
    }
  });
});

describe('MonitorView.importReplay() & exportReplay handling', () => {
  it('importReplay() opens a valid redacted bundle in a replay tab and filters open dialog properly', async t => {
    const dir = tempDir(t, 'wym-imp-');
    const bundle = replayExport.buildBundle(makeRichReplayEvents(), { title: 'Imported Session', agent: 'claude', cut: false });
    const file = path.join(dir, 'sample.wyarden-replay.json');
    fs.writeFileSync(file, JSON.stringify(bundle, null, 2));

    const { vscode, view } = makeFakeView(t, { open: [{ scheme: 'file', fsPath: file }] });
    await view.importReplay();

    const openCall = vscode.calls.find(c => c[0] === 'showOpenDialog');
    assert.ok(openCall);
    assert.deepEqual(openCall[1].filters, { 'Wyarden Replay': ['json', 'wyarden-replay.json'] });
    assert.equal(vscode.panels.length, 1);
    assert.equal(vscode.panels[0].type, 'wyardenMonitor.replay');
    assert.match(vscode.panels[0].title, /Imported Session/);
    assert.ok(vscode.panels[0].webview.html.includes('id="replay-data"'));
    assert.ok(vscode.panels[0].webview.html.includes('replay-host.js'));
  });

  it('importReplay() handles cancellation, non-regular files, oversized files, invalid bundles, and empty events safely', async t => {
    const dir = tempDir(t, 'wym-imp-err-');
    // 1. Cancelled
    let made = makeFakeView(t, { open: undefined });
    await made.view.importReplay();
    assert.equal(made.vscode.panels.length, 0);

    // 2. Directory instead of file
    made = makeFakeView(t, { open: [{ scheme: 'file', fsPath: dir }] });
    await made.view.importReplay();
    assert.equal(made.vscode.panels.length, 0);
    assert.ok(made.vscode.calls.some(c => c[0] === 'warning'));

    // 3. Network path refused
    made = makeFakeView(t, { open: [{ scheme: 'file', fsPath: '\\\\server.invalid\\share\\a.wyarden-replay.json' }] });
    await made.view.importReplay();
    assert.equal(made.vscode.panels.length, 0);
    assert.ok(made.vscode.calls.some(c => c[0] === 'warning'));

    // 4. Prototype-polluted / invalid file
    const badFile = path.join(dir, 'bad.wyarden-replay.json');
    fs.writeFileSync(badFile, '{"v":1,"kind":"wyarden-replay","exportedAt":"2026-12-07T00:00:00Z","__proto__":{"x":1},"events":[]}');
    made = makeFakeView(t, { open: [{ scheme: 'file', fsPath: badFile }] });
    await made.view.importReplay();
    assert.equal(made.vscode.panels.length, 0);
    assert.ok(made.vscode.calls.some(c => c[0] === 'warning'));

    // 5. Empty events bundle shows info and opens no panel
    const emptyFile = path.join(dir, 'empty.wyarden-replay.json');
    fs.writeFileSync(emptyFile, JSON.stringify(replayExport.buildBundle([], { title: 'Empty' })));
    made = makeFakeView(t, { open: [{ scheme: 'file', fsPath: emptyFile }] });
    await made.view.importReplay();
    assert.equal(made.vscode.panels.length, 0);
    assert.ok(made.vscode.calls.some(c => c[0] === 'info' && /no events/i.test(c[1])));
  });

  it('showReplay() handles exportReplay message via showSaveDialog, sanitizes output, and ignores live messages', async t => {
    const dir = tempDir(t, 'wym-exp-');
    const outFile = path.join(dir, 'exported.wyarden-replay.json');
    const events = makeRichReplayEvents();
    const { vscode, view } = makeFakeView(t, { save: { scheme: 'file', fsPath: outFile } }, [{ path: dir, name: 'proj' }]);

    const panel = view.showReplay('My Replay', { events, cut: false, agent: 'claude' });
    // Non-export messages must do nothing (replay tab stays isolated)
    panel.handlers.message({ v: 1, type: 'ready' });
    panel.handlers.message({ v: 1, type: 'act', action: 'open', target: { class: 'resource', id: 'x' } });
    assert.equal(vscode.calls.length, 0);

    // Export with extra injected secrets on bundle -> stripped cleanly before writing!
    panel.handlers.message({
      v: 1,
      type: 'exportReplay',
      bundle: {
        title: 'My Replay',
        agent: 'claude',
        cut: false,
        leakedMeta: 'META_LEAK',
        events: [{ ...events[0], prompt: 'PROMPT_LEAK', command: 'CMD_LEAK' }, ...events.slice(1)]
      }
    });
    for (let i = 0; i < 100 && !vscode.calls.some(c => c[0] === 'info'); i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(fs.existsSync(outFile), 'exported replay written to disk');
    const savedText = fs.readFileSync(outFile, 'utf8');
    assert.ok(!savedText.includes('META_LEAK') && !savedText.includes('PROMPT_LEAK') && !savedText.includes('CMD_LEAK'));
    const roundTripped = replayExport.parseReplayBundle(savedText);
    assert.equal(roundTripped.events.length, events.length);
    assert.equal(roundTripped.title, 'My Replay');

    // Also works when exportReplay omits bundle (uses extension defaults)
    const outFile2 = path.join(dir, 'exported-default.wyarden-replay.json');
    const made2 = makeFakeView(t, { save: { scheme: 'file', fsPath: outFile2 } });
    const panel2 = made2.view.showReplay('Default Export', { events, cut: true, agent: 'claude' });
    panel2.handlers.message({ type: 'exportReplay' });
    for (let i = 0; i < 100 && !made2.vscode.calls.some(c => c[0] === 'info'); i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(fs.existsSync(outFile2));
    const parsed2 = replayExport.parseReplayBundle(fs.readFileSync(outFile2, 'utf8'));
    assert.equal(parsed2.cut, true);
    assert.equal(parsed2.events.length, events.length);
  });
});

describe('package.json manifest wiring for importReplay', () => {
  it('registers wyardenMonitor.importReplay command and sidebar context order without extra changes', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const cmds = pkg.contributes.commands;
    const imp = cmds.find(c => c.command === 'wyardenMonitor.importReplay');
    assert.deepEqual(imp, {
      command: 'wyardenMonitor.importReplay',
      title: 'Wyarden 3D Monitor: Import Redacted Replay…',
      icon: '$(file-code)'
    });
    const ctx = pkg.contributes.menus['view/item/context'];
    assert.deepEqual(
      ctx.find(i => i.command === 'wyardenMonitor.importReplay'),
      { command: 'wyardenMonitor.importReplay', when: 'view == wyardenMonitor.actions', group: '1_monitor@4' }
    );
    assert.deepEqual(
      ctx.find(i => i.command === 'wyardenMonitor.chooseWorkspace'),
      { command: 'wyardenMonitor.chooseWorkspace', when: 'view == wyardenMonitor.actions', group: '1_monitor@5' }
    );
  });
});

describe('replay-host.js standalone Blob export fallback (Node VM)', () => {
  it('triggers redacted Blob download when acquireVsCodeApi is absent before replay-host.js', () => {
    const events = makeRichReplayEvents();
    const dirty = [{ ...events[0], prompt: 'STANDALONE_SECRET_PROMPT', command: 'STANDALONE_SECRET_CMD' }, ...events.slice(1)];
    const created = [];
    const revoked = [];
    const clicked = [];
    const stageChildren = [];
    const makeEl = tag => {
      const node = {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        type: '',
        textContent: '',
        title: '',
        hidden: false,
        disabled: false,
        dataset: {},
        style: {},
        attrs: {},
        children: [],
        listeners: {},
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k] ?? null; },
        addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
        append(...items) { this.children.push(...items); },
        remove() {},
        click() { clicked.push({ href: this.href, download: this.download }); }
      };
      return node;
    };
    const stage = makeEl('section');
    stage.append = (...items) => stageChildren.push(...items);
    const replayDataEl = { textContent: JSON.stringify({ title: 'Standalone Replay', agent: 'claude', cut: false, events: dirty }) };
    const doc = {
      documentElement: { dataset: {} },
      body: { append() {} },
      getElementById: id => (id === 'replay-data' ? replayDataEl : null),
      querySelector: sel => (sel === '.stage' ? stage : null),
      createElement: makeEl
    };
    const windowObj = {
      MonitorModel: M,
      Monitor3D: { feed: { handle() {} } },
      matchMedia: () => ({ matches: false }),
      document: doc
    };
    class FakeBlob {
      constructor(parts, opts) { this.parts = parts; this.type = opts?.type || ''; created.push(this); }
    }
    const sandbox = {
      window: windowObj,
      document: doc,
      matchMedia: windowObj.matchMedia,
      Blob: FakeBlob,
      URL: {
        createObjectURL: blob => 'blob:mock-' + created.indexOf(blob),
        revokeObjectURL: url => revoked.push(url)
      },
      setTimeout,
      clearTimeout,
      queueMicrotask,
      console
    };
    sandbox.globalThis = sandbox;
    const src = fs.readFileSync(path.join(ROOT, 'media', 'replay-host.js'), 'utf8');
    vm.runInNewContext(src, sandbox, { filename: 'replay-host.js' });

    const api = windowObj.acquireVsCodeApi();
    api.postMessage({ type: 'ready' });
    return new Promise(resolve => setImmediate(() => {
      const bundle = windowObj.WyReplay.exportBundle();
      assert.ok(!JSON.stringify(bundle).includes('STANDALONE_SECRET_PROMPT'));
      assert.ok(!JSON.stringify(bundle).includes('STANDALONE_SECRET_CMD'));
      // Trigger clicking #replay-export via stage bar
      const bar = stageChildren.find(n => n.className === 'replay-bar');
      const controls = bar.children.find(n => n.className === 'replay-controls');
      const exportBtn = controls.children.find(n => n.id === 'replay-export');
      exportBtn.listeners.click[0]();

      assert.equal(created.length, 1);
      assert.equal(created[0].type, 'application/json');
      assert.equal(clicked.length, 1);
      assert.equal(clicked[0].download, 'standalone-replay.wyarden-replay.json');
      const parsed = replayExport.parseReplayBundle(created[0].parts.join(''));
      assert.equal(parsed.events.length, events.length);
      assert.ok(!JSON.stringify(parsed).includes('STANDALONE_SECRET_'));
      resolve();
    }));
  });
});

const browser = findBrowser();
const skip = browser.path ? false : 'NO BROWSER: ' + browser.why;
const T = { timeout: 60000, skip };

describe('replay markers & export UI in headless browser', () => {
  let h;
  before(async () => { if (!skip) h = await Harness.start(browser.path); });
  after(async () => { if (h) await h.close(); });

  it('renders interactive marker pins, steps with prev/next, adds zero <input>s, and posts redacted exportReplay', T, async () => {
    const events = makeRichReplayEvents();
    await h.open({ replay: { title: 'Browser Replay', agent: 'claude', cut: false, kind: 'dark', events } });
    await sleep(400);

    const info = await h.eval(`(() => {
      const markers = [...document.querySelectorAll('#replay-markers .replay-marker')];
      return {
        count: markers.length,
        kinds: markers.map(m => m.dataset.kind),
        indices: markers.map(m => Number(m.dataset.index)),
        tags: [...new Set(markers.map(m => m.tagName))],
        lefts: markers.map(m => m.style.left),
        hasPrev: document.getElementById('replay-prev-mark')?.tagName,
        hasNext: document.getElementById('replay-next-mark')?.tagName,
        hasExport: document.getElementById('replay-export')?.tagName,
        extraInputs: document.querySelectorAll('input:not([type=color]):not(#find-input):not(#replay-at)').length,
        posted: window.__posted.length,
        csp: __m.csp
      };
    })()`);

    assert.equal(info.count, 5);
    assert.deepEqual(info.kinds, ['wait', 'failed', 'subagent', 'failed', 'clash']);
    assert.deepEqual(info.indices, [7, 9, 10, 12, 16]);
    assert.deepEqual(info.tags, ['BUTTON']);
    assert.ok(info.lefts.every(l => /^\d+(?:\.\d+)?%$/.test(l)), 'proportional % left styles: ' + JSON.stringify(info.lefts));
    assert.equal(info.hasPrev, 'BUTTON');
    assert.equal(info.hasNext, 'BUTTON');
    assert.equal(info.hasExport, 'BUTTON');
    assert.equal(info.extraInputs, 0, 'zero new <input> elements added');
    assert.equal(info.posted, 0, 'zero messages posted to host on replay open');
    assert.deepEqual(info.csp, [], 'zero CSP violations');

    // Step backward with #replay-prev-mark from end (18 -> 16 clash)
    await h.eval('document.getElementById("replay-prev-mark").click()');
    await sleep(150);
    assert.equal(await h.eval('WyReplay.at'), 16);
    assert.equal(await h.eval('Monitor3D.model.arcs.size'), 1);

    // Click the first marker pin directly (index 7 wait)
    await h.eval('document.querySelectorAll("#replay-markers .replay-marker")[0].click()');
    await sleep(150);
    assert.equal(await h.eval('WyReplay.at'), 7);
    assert.equal(await h.eval('document.getElementById("replay-prev-mark").disabled'), true);
    assert.equal(await h.eval('document.getElementById("replay-next-mark").disabled'), false);

    // Step forward with #replay-next-mark (7 -> 9 failed)
    await h.eval('document.getElementById("replay-next-mark").click()');
    await sleep(150);
    assert.equal(await h.eval('WyReplay.at'), 9);

    // Click #replay-export -> posts redacted exportReplay bundle via hostApi
    await h.clearPosted();
    await h.eval('document.getElementById("replay-export").click()');
    await sleep(150);
    const posted = await h.posted();
    assert.equal(posted.length, 1);
    assert.equal(posted[0].v, 1);
    assert.equal(posted[0].type, 'exportReplay');
    const validated = replayExport.parseReplayBundle(JSON.stringify(posted[0].bundle));
    assert.equal(validated.events.length, events.length);
    assert.equal(validated.title, 'Browser Replay');
    assert.deepEqual(h.errors, []);
    assert.deepEqual(await h.eval('__m.csp'), []);
  });
});
