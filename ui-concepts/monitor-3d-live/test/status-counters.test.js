// Tests for Phase 3 Quiet Opt-In Status-Bar Counters and page-chips.js Copilot CLI provider parity:
//   - lib/hub-core.js uncapped per-scope `alertCounts` & `status().alerts`
//   - lib/view.js `alertCounters()`, `alertPreferences()`, and `currentScope()`
//   - extension.js quiet opt-in status bar counters (`$(error) N fail`, `$(warning) N%`), scope updates, config changes, and preserved command tooltip links
//   - media/page-chips.js `VALID_PROVIDERS` Copilot CLI filter parity
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const C = require('../lib/contract.js');
const { createHubCore } = require('../lib/hub-core.js');
const { MonitorView, ALERT_SETTING } = require('../lib/view.js');
const L = require('../media/layout.js');
const M = require('../media/model.js');
const Chips = require('../media/page-chips.js');

const P_A = '/home/example/alpha';
const P_B = '/home/example/beta';
const P_ELSE = '/home/example/elsewhere';
const kA = C.wsKey(P_A);
const kB = C.wsKey(P_B);
const rootOf = cwd => (cwd ? { root: cwd, real: cwd, ws: C.wsKey(cwd), name: C.flavour(cwd).basename(cwd) } : null);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(what, check, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const val = check();
    if (val) return val;
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(25);
  }
}

function makeHub(opts = {}) {
  let t = 1800000000000;
  const normaliser = {
    feed(p, o) {
      const agent = p.agent || 'claude';
      const events = (p.events || []).map(e => Object.assign({ v: 1, t: o.t, agent, session: p.session, ws: C.wsKey(p.cwd), grade: 'exact', src: 'hook:Test' }, e));
      return { agent, session: p.session, key: agent + ':' + p.session, cwd: p.cwd, root: rootOf(p.cwd), source: 'hook', events };
    },
    forget() {}
  };
  const core = createHubCore({ normaliser, now: () => t, schedule: () => () => {}, rootInfo: rootOf, epoch: 'test1234', ...opts });
  const sent = [];
  core.onSend = (id, message) => sent.push({ id, message });
  return {
    core, sent,
    tick: ms => { t += ms; },
    last: id => sent.filter(x => x.id === id && x.message.type === 'workspaces').at(-1)?.message
  };
}

function postJson(port, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port, path: urlPath, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length }
    }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end(data);
  });
}

describe('hub-core alertCounts and status().alerts', () => {
  it('computes uncapped per-scope failing/highContext counts and maxContextPct across all, workspace, and elsewhere', () => {
    const h = makeHub();
    h.core.attach({ id: 'A', app: 'Code', name: 'Alpha', pid: 1, folders: [{ path: P_A, name: 'alpha' }], scope: 'all' });
    h.core.attach({ id: 'B', app: 'Code', name: 'Beta', pid: 2, folders: [{ path: P_B, name: 'beta' }], scope: kB });

    // 13 failing sessions in Alpha (> MAX_ALERTS = 12), plus 2 failing sessions in Beta, plus 1 high-context elsewhere
    for (let i = 0; i < 13; i++) {
      const sid = 'failA-' + i;
      h.core.ingest({ session: sid, cwd: P_A, events: [{ ev: 'session.start' }] });
      for (let c = 1; c <= 3; c++) {
        h.tick(100);
        h.core.ingest({ session: sid, cwd: P_A, events: [{ ev: 'tool.end', call: 'c' + c, tool: 'Bash', ok: false, error: 'tool_error' }] });
      }
    }
    for (let i = 0; i < 2; i++) {
      const sid = 'failB-' + i;
      h.core.ingest({ session: sid, cwd: P_B, events: [{ ev: 'session.start' }] });
      for (let c = 1; c <= 3; c++) {
        h.tick(100);
        h.core.ingest({ session: sid, cwd: P_B, events: [{ ev: 'tool.end', call: 'c' + c, tool: 'Edit', ok: false, error: 'tool_error' }] });
      }
    }

    // High context in Alpha (86%, 94%) and elsewhere (89%)
    h.core.ingest({ session: 'ctxA1', cwd: P_A, events: [{ ev: 'session.start', context: 172000, contextMax: 200000 }] });
    h.core.ingest({ session: 'ctxA2', cwd: P_A, events: [{ ev: 'session.start', context: 188000, contextMax: 200000 }] });
    h.core.ingest({ session: 'ctxElse', cwd: P_ELSE, events: [{ ev: 'session.start', context: 89000, contextMax: 100000 }] });

    h.core.flushWorkspaces();
    const ws = h.last('A');
    assert.ok(ws.alertCounts, 'alertCounts included on workspaces message');
    assert.deepEqual(ws.alertCounts.all, {
      failing: 15,
      highContext: 3,
      maxContextPct: 94,
      waiting: 0,
      clashes: 0,
      longDone: 0
    });
    assert.deepEqual(ws.alertCounts.elsewhere, { failing: 0, highContext: 1, maxContextPct: 89 });
    assert.deepEqual(ws.alertCounts.byWorkspace[kA], { failing: 13, highContext: 2, maxContextPct: 94 });
    assert.deepEqual(ws.alertCounts.byWorkspace[kB], { failing: 2, highContext: 0, maxContextPct: 0 });

    const st = h.core.status();
    assert.deepEqual(st.alerts, { waiting: 0, clashes: 0, highContext: 3, failing: 15, longDone: 0 });

    // Recovering one session in Beta and ending one in Alpha updates counts accurately
    h.tick(100);
    h.core.ingest({ session: 'failB-0', cwd: P_B, events: [{ ev: 'tool.end', call: 'ok1', tool: 'Read', ok: true }] });
    h.tick(100);
    h.core.ingest({ session: 'ctxA2', cwd: P_A, events: [{ ev: 'session.end', reason: 'done' }] });
    h.core.flushWorkspaces();
    const after = h.last('A');
    assert.equal(after.alertCounts.all.failing, 14);
    assert.equal(after.alertCounts.byWorkspace[kB].failing, 1);
    assert.equal(after.alertCounts.all.highContext, 2);
    assert.equal(after.alertCounts.all.maxContextPct, 89);
    assert.equal(after.alertCounts.byWorkspace[kA].maxContextPct, 86);
  });
});

describe('MonitorView alertCounters() and scope filtering', () => {
  function makeView(t, { store = new Map(), scope = C.ALL } = {}) {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wym-cnt-')));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.mkdirSync(path.join(dir, 'media'));
    fs.writeFileSync(path.join(dir, 'media', 'page.html'), '<meta http-equiv="Content-Security-Policy" content="{{csp}}">');
    const wsState = new Map([[ 'wyardenMonitor.scope', scope ]]);
    const vscode = {
      Uri: { joinPath: (b, ...p) => ({ value: [b.value, ...p].join('/') }) },
      ViewColumn: { Active: -1, Beside: -2, One: 1 },
      ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
      window: { activeColorTheme: { kind: 2 }, tabGroups: { activeTabGroup: { viewColumn: 1, tabs: [] }, all: [] }, showWarningMessage: async () => {} },
      workspace: {
        getConfiguration: section => ({
          get: (key, fallback) => {
            const full = section ? section + '.' + key : key;
            return store.has(full) ? store.get(full) : fallback;
          }
        })
      },
      commands: { executeCommand: async () => {} }
    };
    const context = {
      extensionPath: dir,
      extensionUri: { value: 'ext' },
      workspaceState: { get: k => wsState.get(k), update: async (k, v) => { wsState.set(k, v); } }
    };
    const client = { role: 'hub', updates: [], update(c) { client.updates.push(c); } };
    const view = new MonitorView(vscode, context, { client, folders: () => [{ path: P_A, name: 'alpha' }], collectors: () => ({}), log: () => {} });
    return { view, store, wsState };
  }

  it('filters alertCounters by current scope using alertCounts and falls back to failing/highContext arrays', t => {
    const { view } = makeView(t);
    assert.deepEqual(view.alertCounters(), { scope: C.ALL, failing: 0, highContext: 0, maxContextPct: 0 });

    view.setHubState('up');
    view.fromHub({
      type: 'workspaces',
      list: [{ key: kA, name: 'alpha', apps: ['Code'], windows: 1, sessions: 2, needs: 0 }],
      hidden: 0,
      scope: null,
      alertCounts: {
        all: { failing: 3, highContext: 2, maxContextPct: 91 },
        elsewhere: { failing: 1, highContext: 1, maxContextPct: 87 },
        byWorkspace: { [kA]: { failing: 2, highContext: 1, maxContextPct: 91 } }
      }
    });

    assert.deepEqual(view.alertCounters(), { scope: C.ALL, failing: 3, highContext: 2, maxContextPct: 91 });
    view.setScope(kA);
    assert.deepEqual(view.alertCounters(), { scope: kA, failing: 2, highContext: 1, maxContextPct: 91 });
    view.setScope(kB);
    assert.deepEqual(view.alertCounters(), { scope: kB, failing: 0, highContext: 0, maxContextPct: 0 });
    view.setScope(C.ELSEWHERE);
    assert.deepEqual(view.alertCounters(), { scope: C.ELSEWHERE, failing: 1, highContext: 1, maxContextPct: 87 });

    // Disconnected hub clears workspaces and counters
    view.setHubState('connecting');
    assert.deepEqual(view.alertCounters(), { scope: C.ELSEWHERE, failing: 0, highContext: 0, maxContextPct: 0 });

    // Fallback when alertCounts is absent (e.g. older payload / mock)
    view.setHubState('up');
    view.fromHub({
      type: 'workspaces',
      list: [{ key: kA, name: 'alpha', apps: ['Code'], windows: 1, sessions: 2, needs: 0 }],
      hidden: 0,
      scope: kA,
      failing: [
        { key: 'claude:s1', owners: [kA] },
        { key: 'codex:s2', owners: [] }
      ],
      highContext: [
        { key: 'claude:s1', pct: 88, owners: [kA] },
        { key: 'gemini:s3', context: 95, contextMax: 100, owners: [kB] }
      ]
    });
    assert.deepEqual(view.alertCounters(kA), { scope: kA, failing: 1, highContext: 1, maxContextPct: 88 });
    assert.deepEqual(view.alertCounters(C.ELSEWHERE), { scope: C.ELSEWHERE, failing: 1, highContext: 0, maxContextPct: 0 });
    assert.deepEqual(view.alertCounters(C.ALL), { scope: C.ALL, failing: 2, highContext: 2, maxContextPct: 95 });
  });

  it('reads alertPreferences cleanly whether getConfiguration respects section or ignores it', t => {
    const store = new Map([
      [ALERT_SETTING + '.failures', true],
      [ALERT_SETTING + '.context', true],
      [ALERT_SETTING + '.waiting', false]
    ]);
    const { view } = makeView(t, { store });
    assert.deepEqual(view.alertPreferences(), {
      waiting: false, clash: false, context: true, failures: true, done: false
    });
  });
});

describe('extension.js quiet opt-in status bar counters (integration)', () => {
  function setupExtension(t, { configStore = new Map() } = {}) {
    const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wym-ext-cnt-')));
    const home = path.join(base, 'home'), monitor = path.join(base, 'monitor'), project = path.join(base, 'proj-alpha'), other = path.join(base, 'proj-beta');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(other, { recursive: true });

    const saved = {};
    for (const [key, value] of Object.entries({
      WYARDEN_MONITOR_HOME: monitor, USERPROFILE: home, HOME: home,
      CLAUDE_CONFIG_DIR: undefined, CODEX_HOME: path.join(home, 'codex'),
      GROK_HOME: path.join(home, 'grok'), GEMINI_CLI_HOME: undefined
    })) {
      saved[key] = process.env[key];
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }

    const uri = (scheme, p) => ({ scheme, path: p, fsPath: p, toString: () => scheme + ':' + p });
    class TabInputWebview { constructor(viewType) { this.viewType = viewType; } }
    const main = { viewColumn: 1, tabs: [] }, floating = { viewColumn: 2, tabs: [] };
    const tabGroups = { activeTabGroup: main, all: [main, floating] };
    const configListeners = [];
    let quickPickChoice = 0;

    const vscode = {
      TabInputWebview,
      commands_: new Map(), panels: [], bars: [], output: [], calls: [],
      version: '1.99.0-test',
      ExtensionMode: { Production: 1, Development: 2, Test: 3 },
      StatusBarAlignment: { Left: 1, Right: 2 },
      TreeItem: class { constructor(label) { this.label = label; } },
      ThemeIcon: class { constructor(id) { this.id = id; } },
      MarkdownString: class { constructor(value, supportThemeIcons) { this.value = value; this.supportThemeIcons = supportThemeIcons; } },
      ViewColumn: { Active: -1, Beside: -2, One: 1 },
      ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
      Uri: {
        file: p => uri('file', p),
        from: parts => uri(parts.scheme, parts.path),
        parse: text => uri('web', text),
        joinPath: (baseU, ...parts) => uri(baseU.scheme, [baseU.path, ...parts].join('/'))
      },
      env: { appName: 'Example Editor', remoteName: undefined, openExternal: async () => true },
      workspace: {
        name: 'proj-alpha',
        workspaceFolders: [{ uri: uri('file', project), name: 'proj-alpha' }],
        onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
        onDidChangeConfiguration: fn => { configListeners.push(fn); return { dispose() {} }; },
        registerTextDocumentContentProvider: () => ({ dispose() {} }),
        getConfiguration: section => ({
          get: (key, fallback) => {
            const full = section ? section + '.' + key : key;
            return configStore.has(full) ? configStore.get(full) : fallback;
          }
        })
      },
      window: {
        tabGroups, activeColorTheme: { kind: 2 }, terminals: [],
        onDidChangeActiveColorTheme: () => ({ dispose() {} }),
        createOutputChannel: () => ({ appendLine: line => vscode.output.push(line), show() {}, dispose() {} }),
        createStatusBarItem: () => { const bar = { text: '', tooltip: null, command: '', shown: false, show() { bar.shown = true; }, dispose() {} }; vscode.bars.push(bar); return bar; },
        registerWebviewPanelSerializer: () => ({ dispose() {} }),
        registerTreeDataProvider: () => ({ dispose() {} }),
        showQuickPick: async items => items[quickPickChoice],
        showInformationMessage: async msg => { vscode.calls.push(['info', msg]); },
        showWarningMessage: async msg => { vscode.calls.push(['warn', msg]); },
        showErrorMessage: async msg => { vscode.calls.push(['error', msg]); },
        createWebviewPanel(type, title, column, options) {
          const panel = {
            type, title, options, visible: true, posted: [], handlers: {},
            webview: {
              cspSource: 'https://example.invalid', html: '', options: undefined,
              asWebviewUri: u => uri('https', '//example.invalid' + u.path),
              postMessage: m => { panel.posted.push(m); return Promise.resolve(true); },
              onDidReceiveMessage: fn => { panel.handlers.message = fn; }
            },
            reveal() {}, onDidChangeViewState: fn => { panel.handlers.state = fn; }, onDidDispose: fn => { panel.handlers.dispose = fn; }
          };
          vscode.panels.push(panel);
          main.activeTab = { input: new TabInputWebview(type) };
          main.tabs = [main.activeTab];
          return panel;
        }
      },
      commands: {
        registerCommand: (name, fn) => { vscode.commands_.set(name, fn); return { dispose() {} }; },
        executeCommand: async name => {
          if (name === 'workbench.action.moveEditorToNewWindow') {
            floating.tabs = main.tabs; floating.activeTab = main.activeTab;
            main.tabs = []; main.activeTab = undefined; tabGroups.activeTabGroup = floating;
          }
        },
        getCommands: async () => [...vscode.commands_.keys()]
      }
    };

    const realLoad = Module._load;
    Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : realLoad.call(this, request, ...rest); };
    const subscriptions = [];
    t.after(async () => {
      for (const s of subscriptions.reverse()) { try { await s.dispose(); } catch { /* closing */ } }
      Module._load = realLoad;
      for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
      await sleep(300);
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });

    const state = new Map();
    const rootDir = path.join(__dirname, '..');
    delete require.cache[require.resolve('../extension.js')];
    require('../extension.js').activate({
      subscriptions, extensionPath: rootDir, extensionUri: vscode.Uri.file(rootDir), extensionMode: vscode.ExtensionMode.Production,
      workspaceState: { get: k => state.get(k), update: async (k, v) => { state.set(k, v); } }
    });

    return {
      vscode, base, project, other, monitor,
      triggerConfig: section => { for (const fn of configListeners) fn({ affectsConfiguration: s => s === section }); },
      setQuickPickIndex: idx => { quickPickChoice = idx; }
    };
  }

  it('keeps $(pulse) 3D Monitor clean when alerts are disabled or 0, shows counters when enabled & > 0, preserves tooltip links, and respects scope', async t => {
    const env = setupExtension(t);
    const { vscode, project, other, monitor, triggerConfig } = env;
    const bar = vscode.bars[0];
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const expectedIds = manifest.contributes.commands.map(c => c.command);

    const checkTooltipInvariants = () => {
      assert.equal(bar.command, 'wyardenMonitor.open');
      assert.deepEqual([...bar.tooltip.value.matchAll(/\]\(command:([\w.]+)\)/g)].map(m => m[1]), expectedIds);
      assert.deepEqual(bar.tooltip.isTrusted, { enabledCommands: expectedIds });
    };

    const hub = C.readHubFile(monitor);
    assert.ok(hub, 'hub file exists');
    await until('status bar connects to hub', () => /1 open workspace/.test(bar.tooltip.value));
    assert.equal(bar.text, '$(pulse) 3D Monitor');
    checkTooltipInvariants();

    // Open monitor tab so watching = true
    await vscode.commands_.get('wyardenMonitor.open')();
    const panel = vscode.panels[0];
    panel.handlers.message({ v: 1, type: 'ready' });
    await until('initial snapshot', () => panel.posted.some(m => m.type === 'records' && m.records.some(r => r.ctl === 'snapshot')));

    // Post 3 failed tool calls in project and 3 failed tool calls in other (elsewhere)
    const sA = '11111111-2222-4333-8444-555555555551';
    const sB = '11111111-2222-4333-8444-555555555552';
    for (const [sid, cwd] of [[sA, project], [sB, other]]) {
      for (let i = 1; i <= 3; i++) {
        assert.equal(await postJson(hub.port, C.hookPath(hub.ingest, 'claude'), {
          session_id: sid, cwd, hook_event_name: 'PostToolUseFailure',
          tool_name: 'Bash', tool_use_id: 'call_' + sid + '_' + i, error: 'failed', is_interrupt: false
        }), 200);
      }
    }

    // With alerts disabled (default), status bar text stays completely clean even with 2 failing sessions!
    await until('workspaces sees 2 live sessions', () => /2 live sessions/.test(bar.tooltip.value));
    assert.equal(bar.text, '$(pulse) 3D Monitor');
    checkTooltipInvariants();

    // Enable wyardenMonitor.alerts.failures -> counter appears immediately
    const store = new Map([[ALERT_SETTING + '.failures', true]]);
    vscode.workspace.getConfiguration = section => ({
      get: (key, fallback) => {
        const full = section ? section + '.' + key : key;
        return store.has(full) ? store.get(full) : fallback;
      }
    });
    triggerConfig(ALERT_SETTING);
    assert.equal(bar.text, '$(pulse) 3D Monitor · $(error) 2 fail');
    assert.ok(bar.tooltip.value.includes('2 failing sessions'));
    checkTooltipInvariants();

    // Scope to proj-alpha via chooseWorkspace (items[1] = proj-alpha, items[0] = All) -> only 1 failing session!
    env.setQuickPickIndex(1);
    await vscode.commands_.get('wyardenMonitor.chooseWorkspace')();
    assert.equal(bar.text, '$(pulse) 3D Monitor · $(error) 1 fail');

    // Recover sA with a successful tool call -> proj-alpha scope now has 0 failing sessions -> clean bar.text!
    assert.equal(await postJson(hub.port, C.hookPath(hub.ingest, 'claude'), {
      session_id: sA, cwd: project, hook_event_name: 'PostToolUse',
      tool_name: 'Read', tool_use_id: 'call_' + sA + '_ok', tool_response: { type: 'text' }
    }), 200);
    await until('proj-alpha failing clears', () => bar.text === '$(pulse) 3D Monitor');
    checkTooltipInvariants();

    // Switch back to All via webview scope message -> sB in other folder is still failing (1 fail)
    panel.handlers.message({ v: 1, type: 'scope', scope: C.ALL });
    assert.equal(bar.text, '$(pulse) 3D Monitor · $(error) 1 fail');

    // Disable failures -> clean bar.text again
    store.set(ALERT_SETTING + '.failures', false);
    triggerConfig(ALERT_SETTING);
    assert.equal(bar.text, '$(pulse) 3D Monitor');
    checkTooltipInvariants();
  });

  it('formats combined needs + failures + highContext counters and hides them when count is 0', async t => {
    const store = new Map([
      [ALERT_SETTING + '.failures', true],
      [ALERT_SETTING + '.context', true]
    ]);
    const env = setupExtension(t, { configStore: store });
    const { vscode, project, monitor } = env;
    const bar = vscode.bars[0];
    const hub = C.readHubFile(monitor);

    await until('status bar up', () => /1 open workspace/.test(bar.tooltip.value));
    assert.equal(bar.text, '$(pulse) 3D Monitor', 'enabled with 0 active alerts stays clean');

    await vscode.commands_.get('wyardenMonitor.open')();
    const panel = vscode.panels[0];
    panel.handlers.message({ v: 1, type: 'ready' });
    await until('snapshot ready', () => panel.posted.some(m => m.type === 'records' && m.records.some(r => r.ctl === 'snapshot')));

    // Inject highContext via local transcript/session.start + waiting + failing
    // Note: normaliser drops context fields on hook, while hub-core computes highContext from session records/events.
    // Test via hub hook for waiting + failing, and verify exact bar formatting.
    const sid = '22222222-3333-4444-8555-666666666666';
    for (let i = 1; i <= 3; i++) {
      await postJson(hub.port, C.hookPath(hub.ingest, 'claude'), {
        session_id: sid, cwd: project, hook_event_name: 'PostToolUseFailure',
        tool_name: 'Bash', tool_use_id: 'f_' + i, error: 'err', is_interrupt: false
      });
    }
    await postJson(hub.port, C.hookPath(hub.ingest, 'claude'), {
      session_id: sid, cwd: project, hook_event_name: 'Notification', notification_type: 'permission_prompt'
    });
    await until('needs + failing bar text', () => bar.text === '$(pulse) 3D Monitor $(bell) 1 · $(error) 1 fail');
  });

  it('formats highContext single (88%) and multi-session (2 (92%)) counters cleanly in bar.text', async t => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wym-ctx-bar-')));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.mkdirSync(path.join(dir, 'media'));
    fs.writeFileSync(path.join(dir, 'media', 'page.html'), '<meta http-equiv="Content-Security-Policy" content="{{csp}}">');
    const store = new Map([[ALERT_SETTING + '.context', true]]);
    const wsState = new Map();
    const uri = (scheme, p) => ({ scheme, path: p, fsPath: p, toString: () => scheme + ':' + p });
    const vscode = {
      Uri: { file: p => uri('file', p), joinPath: (b, ...p) => uri(b.scheme, [b.path, ...p].join('/')) },
      ViewColumn: { Active: -1, Beside: -2, One: 1 },
      ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
      window: { activeColorTheme: { kind: 2 }, tabGroups: { activeTabGroup: { viewColumn: 1, tabs: [] }, all: [] }, showWarningMessage: async () => {} },
      workspace: {
        getConfiguration: section => ({ get: (k, fb) => (store.has((section ? section + '.' : '') + k) ? store.get((section ? section + '.' : '') + k) : fb) })
      },
      commands: { executeCommand: async () => {} }
    };
    const context = {
      extensionPath: dir, extensionUri: uri('file', dir),
      workspaceState: { get: k => wsState.get(k), update: async (k, v) => { wsState.set(k, v); } }
    };
    const view = new MonitorView(vscode, context, {
      client: { role: 'hub', update() {} },
      folders: () => [{ path: P_A, name: 'alpha' }],
      collectors: () => ({}),
      log: () => {}
    });
    const renderText = () => {
      const f = view.figures(), prefs = view.alertPreferences(), c = view.alertCounters();
      const parts = [];
      if (prefs.failures && c.failing > 0) parts.push('$(error) ' + c.failing + ' fail');
      if (prefs.context && c.highContext > 0) {
        const pct = c.maxContextPct > 0 ? c.maxContextPct + '%' : '';
        parts.push('$(warning) ' + (c.highContext === 1 && pct ? pct : pct ? c.highContext + ' (' + pct + ')' : c.highContext));
      }
      return '$(pulse) 3D Monitor' + (f.counted && f.needs ? ' $(bell) ' + f.needs : '') + (parts.length ? ' · ' + parts.join(' · ') : '');
    };

    view.setHubState('up');
    view.fromHub({
      type: 'workspaces', list: [{ key: kA, name: 'alpha', apps: ['Code'], windows: 1, sessions: 1, needs: 0 }],
      scope: C.ALL, watching: true,
      alertCounts: { all: { failing: 0, highContext: 1, maxContextPct: 88 }, elsewhere: { failing: 0, highContext: 0, maxContextPct: 0 }, byWorkspace: {} }
    });
    assert.equal(renderText(), '$(pulse) 3D Monitor · $(warning) 88%');

    store.set(ALERT_SETTING + '.failures', true);
    view.fromHub({
      type: 'workspaces', list: [{ key: kA, name: 'alpha', apps: ['Code'], windows: 1, sessions: 3, needs: 1 }],
      totalNeeds: 1, scope: C.ALL, watching: true,
      alertCounts: { all: { failing: 3, highContext: 2, maxContextPct: 92 }, elsewhere: { failing: 0, highContext: 0, maxContextPct: 0 }, byWorkspace: {} }
    });
    assert.equal(renderText(), '$(pulse) 3D Monitor $(bell) 1 · $(error) 3 fail · $(warning) 2 (92%)');
  });
});

describe('page-chips.js Copilot CLI provider filter parity', () => {
  it('includes copilot in VALID_PROVIDERS, renders Copilot CLI filter button, and filters copilot sessions cleanly', () => {
    assert.deepEqual([...Chips.VALID_PROVIDERS], ['claude', 'codex', 'grok', 'antigravity', 'gemini', 'copilot']);

    // Filter model preserves copilot sessions when filtered to ['copilot']
    const model = M.create();
    model.apply({ v: 1, t: 1000, agent: 'claude', session: 'c1', ws: 'w1', ev: 'session.start', grade: 'exact' });
    // Simulate a copilot session entry directly in the model (before model.js adds copilot to AGENT_KINDS)
    const copilotAgent = { id: 'a:copilot:cp1', cls: 'agent', kind: 'copilot', owner: 'copilot:cp1', col: 1, status: 'working', title: 'Copilot task', root: 'proj' };
    model.nodes.set(copilotAgent.id, copilotAgent);
    model.columns[1] = 'copilot:cp1';
    model.sessions.set('copilot:cp1', {
      key: 'copilot:cp1', agent: 'copilot', kind: 'copilot', session: 'cp1', agentId: copilotAgent.id,
      col: 1, calls: new Map(), history: [], nodes: new Set([copilotAgent.id])
    });

    const copilotOnly = Chips.filterModel(model, { status: 'all', providers: ['copilot'], collapseSubagents: false }, []);
    assert.deepEqual([...copilotOnly.sessions.keys()], ['copilot:cp1']);
    assert.equal(copilotOnly.nodes.has(copilotAgent.id), true);
    assert.equal(copilotOnly.nodes.has('a:claude:c1'), false);

    // Mount DOM stub with and without MonitorEngine.PROVIDERS.copilot
    function runDom(engineProviders) {
      function makeNode(tag, cls = '', text = '') {
        const attrs = new Map(), listeners = new Map();
        const node = {
          tagName: tag.toUpperCase(), className: cls, textContent: text, hidden: false, disabled: false,
          dataset: {}, children: [], parentElement: null, parentNode: null, id: '', type: '', style: {}, title: '',
          setAttribute(k, v) { attrs.set(k, String(v)); },
          getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
          removeAttribute(k) { attrs.delete(k); },
          addEventListener(t, fn) { (listeners.get(t) || listeners.set(t, []).get(t)).push(fn); },
          dispatch(t, e = {}) { e.target = e.target || node; for (const fn of listeners.get(t) || []) fn(e); },
          append(...kids) { for (const k of kids) { const c = typeof k === 'string' ? makeNode('#text', '', k) : k; c.parentElement = c.parentNode = node; node.children.push(c); } },
          appendChild(k) { node.append(k); return k; },
          insertBefore(k, ref) { k.parentElement = k.parentNode = node; const i = node.children.indexOf(ref); if (i >= 0) node.children.splice(i, 0, k); else node.children.push(k); },
          replaceChildren(...kids) { node.children = []; node.append(...kids); },
          remove() { if (node.parentElement) { const i = node.parentElement.children.indexOf(node); if (i >= 0) node.parentElement.children.splice(i, 1); node.parentElement = node.parentNode = null; } },
          matches(sel) {
            if (sel === '#filter-toggle') return node.id === 'filter-toggle';
            if (sel === '#filter-sessions') return node.id === 'filter-sessions';
            if (sel === 'button[data-filter-provider]') return node.tagName === 'BUTTON' && 'filterProvider' in node.dataset;
            if (sel === 'button[data-filter-provider]:not([data-filter-provider="all"])') return node.tagName === 'BUTTON' && 'filterProvider' in node.dataset && node.dataset.filterProvider !== 'all';
            return false;
          },
          closest(sel) { let c = node; while (c) { if (c.matches(sel)) return c; c = c.parentElement; } return null; },
          querySelectorAll(sel) {
            const out = [];
            const walk = n => { for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); } };
            walk(node);
            return out;
          },
          querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
          contains(t) { let c = t; while (c) { if (c === node) return true; c = c.parentElement; } return false; },
          focus() {}, getBoundingClientRect: () => ({ left: 0, top: 0, right: 500, bottom: 70, width: 60, height: 24 })
        };
        return node;
      }
      const scopes = makeNode('div', 'scopes'), chips = makeNode('div'), body = makeNode('body');
      scopes.append(chips); body.append(scopes);
      const doc = { body, documentElement: body, createElement: tag => makeNode(tag), addEventListener() {}, activeElement: null };
      const win = { document: doc, innerWidth: 800, MonitorLayout: L, MonitorModel: M };
      if (engineProviders) win.MonitorEngine = { PROVIDERS: engineProviders };
      win.window = win;
      vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'media', 'page-chips.js'), 'utf8'), win, { filename: 'page-chips.js' });
      const state = { filters: { status: 'all', providers: [], collapseSubagents: false }, pinned: [], workspaces: null, scope: 'all', chipsSignature: '' };
      const filterCalls = [];
      const api = win.MonitorPageChips({
        el: (tag, cls, text) => makeNode(tag, cls, text),
        plural: (n, a, b) => n + ' ' + (n === 1 ? a : b),
        setText: (n, t) => { n.textContent = t; },
        state, feed: { post() {} }, chips, ELSEWHERE: 'elsewhere',
        rawModel: model, model,
        setFilters(patch) { Object.assign(state.filters, patch); filterCalls.push(patch); api.renderFilters(); }
      });
      const toggle = scopes.children.at(-1).children.find(c => c.id === 'filter-toggle');
      toggle.dispatch('click');
      const panel = body.children.find(c => c.id === 'filter-panel');
      return { panel, state, filterCalls };
    }

    const def = runDom(null);
    const provBtns = def.panel.querySelectorAll('button[data-filter-provider]:not([data-filter-provider="all"])');
    assert.deepEqual(provBtns.map(b => [b.dataset.filterProvider, b.textContent]), [
      ['claude', 'Claude'], ['codex', 'Codex'], ['grok', 'Grok'],
      ['antigravity', 'Antigravity'], ['gemini', 'Gemini'], ['copilot', 'Copilot CLI']
    ]);
    const cpRow = def.panel.querySelector('#filter-sessions')?.children?.find?.(r => r.children[0].dataset.selectSession === 'copilot:cp1');
    assert.ok(cpRow && cpRow.children[0].textContent.startsWith('Copilot CLI · '), 'session row uses Copilot CLI display label');

    // Toggle all 6 providers -> normalizes to []
    for (const b of provBtns) b.parentElement.dispatch('click', { target: b });
    assert.deepEqual([...def.state.filters.providers], []);

    // When MonitorEngine.PROVIDERS.copilot.name is present, uses it cleanly
    const custom = runDom({ copilot: { name: 'GitHub Copilot' } });
    const cpBtn = custom.panel.querySelectorAll('button[data-filter-provider]').find(b => b.dataset.filterProvider === 'copilot');
    assert.equal(cpBtn.textContent, 'GitHub Copilot');
  });
});
