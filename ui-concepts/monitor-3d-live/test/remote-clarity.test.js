// Tests for Phase 3 remote / WSL / SSH / Dev Container host clarity:
//   - remoteLabel() mapping and sanitization (lib/view.js)
//   - MonitorView.sendHub() hostEnv payload (included when remote, omitted when local)
//   - Webview .env-badge rendering, tooltip, accessibility, and zero layout/input regression (page-chips.js + style.css)
'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { exec, execFile } = require('node:child_process');
const Module = require('node:module');
const { MonitorView, REMOTE_SETTING, checkSetting, remoteLabel, cleanHostName } = require('../lib/view.js');
const C = require('../lib/contract.js');
const { findBrowser, Harness, sleep } = require('./page-harness.js');
const S = require('./fixtures/stream/streams.js');

const temp = t => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wym-remote-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

function fakeVscode() {
  const uri = value => ({ value, fsPath: value, toString: () => value });
  const panels = [];
  class TabInputWebview { constructor(viewType) { this.viewType = viewType; } }
  const main = { viewColumn: 1, tabs: [] }, floating = { viewColumn: 2, tabs: [] };
  const tabGroups = { activeTabGroup: main, all: [main, floating] };
  return {
    panels, TabInputWebview,
    Uri: { joinPath: (base, ...parts) => uri([base.value, ...parts].join('/')) },
    ViewColumn: { Active: -1, Beside: -2, One: 1 },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    window: {
      tabGroups,
      activeColorTheme: { kind: 2 },
      createWebviewPanel(type, title, column, options) {
        const panel = {
          type, title, options, visible: true, posted: [], handlers: {},
          webview: {
            cspSource: 'https://example.invalid', options: undefined, html: '',
            asWebviewUri: u => uri('https://example.invalid/' + u.value + '/'),
            postMessage: message => { panel.posted.push(message); return Promise.resolve(true); },
            onDidReceiveMessage: fn => { panel.handlers.message = fn; }
          },
          reveal() {}, dispose() { panel.handlers.dispose(); },
          onDidChangeViewState: fn => { panel.handlers.state = fn; },
          onDidDispose: fn => { panel.handlers.dispose = fn; }
        };
        panels.push(panel);
        main.activeTab = { input: new TabInputWebview(type) };
        main.tabs = [main.activeTab];
        return panel;
      },
      showWarningMessage: async () => {}
    },
    commands: {
      executeCommand: async name => {
        if (name === 'workbench.action.moveEditorToNewWindow') {
          floating.tabs = main.tabs; floating.activeTab = main.activeTab;
          main.tabs = []; main.activeTab = undefined; tabGroups.activeTabGroup = floating;
        }
      }
    }
  };
}

function fakeContext(t) {
  const dir = temp(t);
  fs.mkdirSync(path.join(dir, 'media'));
  fs.writeFileSync(path.join(dir, 'media', 'page.html'),
    '<meta http-equiv="Content-Security-Policy" content="{{csp}}"><script nonce="{{nonce}}" src="{{base}}/page.js"></script>');
  const state = new Map();
  return {
    extensionPath: dir,
    extensionUri: { value: 'ext' },
    workspaceState: { get: key => state.get(key), update: async (key, value) => { state.set(key, value); } }
  };
}

function makeView(t, remoteName) {
  const vscode = fakeVscode(), context = fakeContext(t);
  const client = { role: 'hub', updates: [], update(change) { client.updates.push(change); } };
  const collectors = { claude: { state: 'installed', folders: 1, installed: 1 } };
  const deps = { client, folders: () => [{ path: '/home/example/proj', name: 'proj' }], collectors: () => collectors, log: () => {} };
  if (remoteName !== undefined) deps.remoteName = remoteName;
  const view = new MonitorView(vscode, context, deps);
  return { vscode, view };
}

describe('remoteLabel()', () => {
  it('maps all known VS Code remoteName values to concise human labels', () => {
    assert.equal(remoteLabel('wsl'), 'WSL');
    assert.equal(remoteLabel('ssh-remote'), 'SSH');
    assert.equal(remoteLabel('dev-container'), 'Container');
    assert.equal(remoteLabel('attached-container'), 'Container');
    assert.equal(remoteLabel('codespaces'), 'Codespaces');
    assert.equal(remoteLabel('tunnel'), 'Tunnel');
    // Case-insensitive and whitespace-trimmed
    assert.equal(remoteLabel('WSL'), 'WSL');
    assert.equal(remoteLabel('  ssh-remote  '), 'SSH');
    assert.equal(remoteLabel('Dev-Container'), 'Container');
  });

  it('formats custom alphanumeric/hyphen/underscore remote names and truncates at 24 chars', () => {
    assert.equal(remoteLabel('podman-dev'), 'Remote (podman-dev)');
    assert.equal(remoteLabel('custom_host_1'), 'Remote (custom_host_1)');
    assert.equal(remoteLabel('a'.repeat(30)), 'Remote (' + 'a'.repeat(24) + ')');
    // Object.prototype keys must not return prototype methods
    assert.equal(remoteLabel('toString'), 'Remote (toString)');
    assert.equal(remoteLabel('constructor'), 'Remote (constructor)');
  });

  it('returns empty string for local, empty, non-string, or unsafe remote names', () => {
    for (const value of ['', '   ', undefined, null, 0, 42, {}, [], true]) {
      assert.equal(remoteLabel(value), '', 'expected local for ' + String(value));
    }
    for (const unsafe of ['<script>alert(1)</script>', '../etc/passwd', 'foo bar', 'wsl\nbar', 'a/b', 'host:port', '--flag', '__proto__']) {
      assert.equal(remoteLabel(unsafe), '', 'expected rejection for unsafe input ' + JSON.stringify(unsafe));
    }
  });
});

describe('MonitorView.sendHub() hostEnv propagation', () => {
  it('omits hostEnv completely on local windows (empty, undefined, or unsafe remoteName)', t => {
    for (const remoteName of [undefined, '', '   ', '../evil', '<script>']) {
      const { vscode, view } = makeView(t, remoteName);
      view.setHubState('up');
      view.show();
      const panel = vscode.panels[0];
      panel.handlers.message({ v: 1, type: 'ready' });
      const hubMsg = panel.posted.find(m => m.type === 'hub');
      assert.ok(hubMsg, 'hub message posted');
      assert.equal('hostEnv' in hubMsg, false, 'local hub message must omit hostEnv for ' + String(remoteName));
    }
  });

  it('includes sanitized hostEnv { remote, label } on remote windows', t => {
    const cases = [
      ['wsl', { remote: 'wsl', label: 'WSL' }],
      ['ssh-remote', { remote: 'ssh-remote', label: 'SSH' }],
      ['dev-container', { remote: 'dev-container', label: 'Container' }],
      ['attached-container', { remote: 'attached-container', label: 'Container' }],
      ['codespaces', { remote: 'codespaces', label: 'Codespaces' }],
      ['tunnel', { remote: 'tunnel', label: 'Tunnel' }],
      ['podman-dev', { remote: 'podman-dev', label: 'Remote (podman-dev)' }],
      ['x'.repeat(30), { remote: 'x'.repeat(24), label: 'Remote (' + 'x'.repeat(24) + ')' }]
    ];
    for (const [remoteName, expected] of cases) {
      const { vscode, view } = makeView(t, remoteName);
      view.setHubState('up');
      view.show();
      const panel = vscode.panels[0];
      panel.handlers.message({ v: 1, type: 'ready' });
      const hubMsg = panel.posted.find(m => m.type === 'hub');
      assert.deepEqual(hubMsg.hostEnv, expected, 'hostEnv for ' + remoteName);
    }
  });
});

describe('page-chips.js .env-badge DOM behavior (Node mock)', () => {
  function createMockDom() {
    class FakeNode {
      constructor(tag) {
        this.tagName = tag.toUpperCase();
        this.className = '';
        this.textContent = '';
        this.title = '';
        this.hidden = false;
        this.dataset = {};
        this.attrs = new Map();
        this.children = [];
        this.parentElement = null;
      }
      get nextSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx >= 0 && idx + 1 < this.parentElement.children.length ? this.parentElement.children[idx + 1] : null;
      }
      setAttribute(name, value) { this.attrs.set(name, String(value)); }
      getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
      removeAttribute(name) { this.attrs.delete(name); }
      addEventListener() {}
      contains(node) {
        if (node === this) return true;
        return this.children.some(c => c.contains(node));
      }
      append(...nodes) {
        for (const n of nodes) this.appendChild(n);
      }
      appendChild(node) {
        if (node.parentElement) node.remove();
        node.parentElement = this;
        this.children.push(node);
        return node;
      }
      insertBefore(node, ref) {
        if (node.parentElement) node.remove();
        node.parentElement = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx < 0) this.children.push(node);
        else this.children.splice(idx, 0, node);
        return node;
      }
      replaceChildren(...nodes) {
        for (const c of this.children) c.parentElement = null;
        this.children = [];
        this.append(...nodes);
      }
      remove() {
        if (!this.parentElement) return;
        const idx = this.parentElement.children.indexOf(this);
        if (idx >= 0) this.parentElement.children.splice(idx, 1);
        this.parentElement = null;
      }
      querySelectorAll(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : '';
        const out = [];
        const walk = node => {
          for (const c of node.children) {
            if (cls && c.className.split(/\s+/).includes(cls)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      }
    }
    const scopes = new FakeNode('div');
    scopes.className = 'scopes';
    const chips = new FakeNode('div');
    const help = new FakeNode('p');
    scopes.append(chips, help);
    const document = {
      activeElement: null,
      createElement: tag => new FakeNode(tag)
    };
    const sandbox = { window: {}, document, setTimeout, clearTimeout };
    const src = fs.readFileSync(path.join(__dirname, '..', 'media', 'page-chips.js'), 'utf8');
    vm.runInNewContext(src, sandbox, { filename: 'page-chips.js' });
    const state = { workspaces: null, hub: null, scope: 'all', pending: '', pendingTimer: null, chipsSignature: '' };
    const el = (tag, cls, text) => {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text != null) node.textContent = text;
      return node;
    };
    const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    const api = sandbox.window.MonitorPageChips({
      el, plural: (n, a, b) => n + ' ' + (n === 1 ? a : b), setText, state,
      feed: { post() {} }, chips, ELSEWHERE: 'elsewhere'
    });
    return { scopes, chips, state, api };
  }

  it('omits .env-badge when local, renders pill beside chips when remote, and removes it if cleared', () => {
    const { scopes, chips, state, api } = createMockDom();
    state.hub = { type: 'hub', state: 'up', role: 'hub', collectors: {} };
    api.renderChips();
    api.renderEnvBadge();
    assert.equal(scopes.querySelectorAll('.env-badge').length, 0, 'no badge on local window');

    state.hub = { type: 'hub', state: 'up', role: 'hub', collectors: {}, hostEnv: { remote: 'wsl', label: 'WSL' } };
    api.renderEnvBadge();
    const badges = scopes.querySelectorAll('.env-badge');
    assert.equal(badges.length, 1);
    const badge = badges[0];
    assert.equal(badge.tagName, 'SPAN', 'not an input element');
    assert.equal(badge.parentElement, scopes, 'placed beside #chips in .scopes');
    assert.equal(chips.nextSibling, badge, 'inserted right after #chips');
    assert.equal(badge.textContent, 'WSL');
    const expectedTip = 'Running in WSL — shows sessions on this remote host. Local editor windows use a separate hub.';
    assert.equal(badge.title, expectedTip);
    assert.equal(badge.getAttribute('aria-label'), expectedTip);

    // Workspace chip rebuilds do not remove or duplicate the badge
    state.workspaces = { list: [{ key: 'aaaaaaaaaaaa', name: 'proj', apps: ['VS Code'], windows: 1, sessions: 1, needs: 0 }], scope: 'all', here: ['aaaaaaaaaaaa'] };
    api.renderChips();
    assert.equal(scopes.querySelectorAll('.env-badge').length, 1);
    assert.equal(chips.querySelectorAll('.env-badge').length, 0, 'kept outside toolbar #chips');

    // Updating remote label updates text and tooltip in place
    state.hub = { type: 'hub', state: 'up', role: 'hub', collectors: {}, hostEnv: { remote: 'ssh-remote', label: 'SSH' } };
    api.renderEnvBadge();
    assert.equal(scopes.querySelectorAll('.env-badge').length, 1);
    assert.equal(badge.textContent, 'SSH');
    assert.match(badge.title, /^Running in SSH — shows sessions on this remote host\./);

    // Returning to local removes the badge completely
    state.hub = { type: 'hub', state: 'up', role: 'hub', collectors: {} };
    api.renderEnvBadge();
    assert.equal(scopes.querySelectorAll('.env-badge').length, 0);
  });

  it('shows compact hostSummary details in .env-badge when enabled and omits them when showHostSummary is false', () => {
    const { scopes, state, api } = createMockDom();
    state.workspaces = {
      list: [
        { key: 'aaaaaaaaaaaa', name: 'proj', apps: ['VS Code'], windows: 1, sessions: 1, needs: 0 },
        { key: 'bbbbbbbbbbbb', name: 'docs', apps: ['VS Code'], windows: 1, sessions: 0, needs: 0 }
      ],
      scope: 'all', here: ['aaaaaaaaaaaa']
    };
    state.hub = {
      type: 'hub', state: 'up', role: 'hub', collectors: {},
      hostEnv: { remote: 'wsl', label: 'WSL' },
      hostSummary: { hubHost: 'dev-box', remoteName: 'wsl', label: 'WSL', role: 'hub', workspaces: 2, hostInfo: 'linux/x64' }
    };
    api.renderEnvBadge();
    const badge = scopes.querySelectorAll('.env-badge')[0];
    assert.ok(badge);
    assert.equal(badge.textContent, 'WSL · dev-box');
    assert.ok(badge.title.includes('host: dev-box'));
    assert.ok(badge.title.includes('remote: wsl'));
    assert.ok(badge.title.includes('role: hub'));
    assert.ok(badge.title.includes('2 workspaces'));
    assert.ok(badge.title.includes('linux/x64'));

    // Disabling via remote setting omits extra summary detail while keeping remote pill visible
    state.remote = { showHostSummary: false };
    api.renderEnvBadge();
    assert.equal(badge.textContent, 'WSL');
    assert.equal(badge.title, 'Running in WSL — shows sessions on this remote host. Local editor windows use a separate hub.');

    // Re-enabling restores compact detail
    state.remote = { showHostSummary: true };
    api.renderEnvBadge();
    assert.equal(badge.textContent, 'WSL · dev-box');
  });
});

describe('wyardenMonitor.remote.showHostSummary across manifest, MonitorView, and extension Status/tooltip', () => {
  it('defines wyardenMonitor.remote.showHostSummary (default true) in package.json and round-trips through MonitorView', async t => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const prop = manifest.contributes.configuration.properties['wyardenMonitor.remote.showHostSummary'];
    assert.ok(prop, 'manifest defines wyardenMonitor.remote.showHostSummary');
    assert.equal(prop.type, 'boolean');
    assert.equal(prop.default, true);
    assert.equal(prop.scope, 'application');

    assert.deepEqual(checkSetting({ key: 'showHostSummary', value: true }), { key: 'showHostSummary', value: true });
    assert.deepEqual(checkSetting({ key: 'showHostSummary', value: false }), { key: 'showHostSummary', value: false });
    assert.equal(checkSetting({ key: 'showHostSummary', value: 'yes' }), null);

    // Unsafe host names are rejected cleanly
    assert.equal(cleanHostName('dev-box_01.local'), 'dev-box_01.local');
    for (const bad of ['', '   ', '../evil', '<script>', 'a b', 'host/path', 'a..b', null]) {
      assert.equal(cleanHostName(bad), '', 'expected cleanHostName to reject ' + String(bad));
    }

    const store = new Map([[REMOTE_SETTING + '.showHostSummary', true]]);
    const vscode = fakeVscode();
    vscode.ConfigurationTarget = { Global: 1 };
    vscode.workspace = {
      getConfiguration: () => ({
        get: k => store.get(k),
        update: async (k, v) => { store.set(k, v); }
      })
    };
    const context = fakeContext(t);
    const client = { role: 'hub', updates: [], update(change) { client.updates.push(change); } };
    const view = new MonitorView(vscode, context, {
      client,
      folders: () => [{ path: '/home/example/proj', name: 'proj' }],
      collectors: () => ({}),
      remoteName: 'ssh-remote',
      hubHost: 'remote-box-01',
      hostInfo: 'linux/x64',
      log: () => {}
    });
    view.setHubState('up');
    view.fromHub({ type: 'workspaces', list: [{ key: 'aaaaaaaaaaaa', name: 'proj', apps: ['Code'], windows: 1, sessions: 1, needs: 0 }], hidden: 0, scope: 'all', total: 1, totalNeeds: 0, watching: true });
    view.show();
    const panel = vscode.panels[0];
    panel.handlers.message({ v: 1, type: 'ready' });

    const settingsMsg = panel.posted.find(m => m.type === 'settings');
    assert.deepEqual(settingsMsg.remote, { showHostSummary: true });
    const hubMsgOn = [...panel.posted].reverse().find(m => m.type === 'hub');
    assert.deepEqual(hubMsgOn.hostSummary, {
      role: 'hub',
      workspaces: 1,
      hubHost: 'remote-box-01',
      remoteName: 'ssh-remote',
      label: 'SSH',
      hostInfo: 'linux/x64'
    });

    // Updating showHostSummary to false via page setting message persists and omits hostSummary
    panel.handlers.message({ v: 1, type: 'setting', key: 'showHostSummary', value: false });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(store.get(REMOTE_SETTING + '.showHostSummary'), false);
    const settingsOff = [...panel.posted].reverse().find(m => m.type === 'settings');
    assert.deepEqual(settingsOff.remote, { showHostSummary: false });
    const hubMsgOff = [...panel.posted].reverse().find(m => m.type === 'hub');
    assert.equal('hostSummary' in hubMsgOff, false, 'hostSummary omitted when showHostSummary is false');
  });

  it('surfaces or omits host summary details in Status command output and remote status bar tooltip', async t => {
    const base = temp(t);
    const home = path.join(base, 'home'), monitor = path.join(base, 'monitor'), project = path.join(base, 'proj');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(project, { recursive: true });

    const saved = {};
    for (const [key, value] of Object.entries({
      WYARDEN_MONITOR_HOME: monitor, USERPROFILE: home, HOME: home,
      CLAUDE_CONFIG_DIR: undefined, CODEX_HOME: path.join(home, 'codex'),
      GROK_HOME: path.join(home, 'grok'), GEMINI_CLI_HOME: undefined
    })) {
      saved[key] = process.env[key];
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }

    const configValues = new Map([['wyardenMonitor.remote.showHostSummary', true]]);
    const configListeners = [];
    const uri = (scheme, p) => ({ scheme, path: p, fsPath: p, toString: () => scheme + ':' + p });
    const vscode = fakeVscode();
    vscode.version = '1.99.0-test';
    vscode.ExtensionMode = { Production: 1, Development: 2, Test: 3 };
    vscode.StatusBarAlignment = { Left: 1, Right: 2 };
    vscode.TreeItem = class { constructor(label) { this.label = label; } };
    vscode.ThemeIcon = class { constructor(id) { this.id = id; } };
    vscode.MarkdownString = class { constructor(value, supportThemeIcons) { this.value = value; this.supportThemeIcons = supportThemeIcons; } };
    vscode.Uri = { ...vscode.Uri, file: p => uri('file', p), from: parts => uri(parts.scheme, parts.path) };
    vscode.env = { appName: 'VS Code Remote', remoteName: 'wsl', openExternal: async () => true };
    vscode.commands_ = new Map();
    vscode.commands = {
      ...vscode.commands,
      registerCommand: (name, fn) => { vscode.commands_.set(name, fn); return { dispose() {} }; },
      getCommands: async () => [...vscode.commands_.keys()]
    };
    vscode.bars = [];
    vscode.output = [];
    vscode.window = {
      ...vscode.window,
      createOutputChannel: () => ({ appendLine: line => vscode.output.push(line), show() {}, dispose() {} }),
      createStatusBarItem: () => { const bar = { text: '', tooltip: null, command: '', shown: false, show() { bar.shown = true; }, dispose() {} }; vscode.bars.push(bar); return bar; },
      registerWebviewPanelSerializer: () => ({ dispose() {} }),
      registerTreeDataProvider: () => ({ dispose() {} }),
      onDidChangeActiveColorTheme: () => ({ dispose() {} }),
      showInformationMessage: async () => {},
      showErrorMessage: async () => {}
    };
    vscode.workspace = {
      name: 'proj',
      workspaceFolders: [{ uri: uri('file', project), name: 'proj' }],
      onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
      onDidChangeConfiguration: fn => { configListeners.push(fn); return { dispose() {} }; },
      registerTextDocumentContentProvider: () => ({ dispose() {} }),
      getConfiguration: section => ({
        get: (key, fallback) => {
          const full = section ? section + '.' + key : key;
          return configValues.has(full) ? configValues.get(full) : fallback;
        }
      })
    };

    const realLoad = Module._load;
    Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : realLoad.call(this, request, ...rest); };
    const subscriptions = [];
    t.after(async () => {
      for (const s of subscriptions.reverse()) { try { await s.dispose(); } catch { /* closing */ } }
      Module._load = realLoad;
      for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
      await sleep(300);
    });

    const state = new Map();
    const rootDir = path.join(__dirname, '..');
    delete require.cache[require.resolve('../extension.js')];
    require('../extension.js').activate({
      subscriptions,
      extensionPath: rootDir,
      extensionUri: vscode.Uri.file(rootDir),
      extensionMode: vscode.ExtensionMode.Production,
      workspaceState: { get: k => state.get(k), update: async (k, v) => { state.set(k, v); } }
    });

    const barTip = () => ((vscode.bars[0] && vscode.bars[0].tooltip && vscode.bars[0].tooltip.value) || '').split('\n\n---\n\n')[0];
    for (let i = 0; i < 100 && !barTip().includes('1 open workspace'); i++) await sleep(25);
    const tipOn = barTip();
    assert.ok(tipOn.startsWith('[WSL] '), tipOn);
    assert.ok(tipOn.includes('host: '), tipOn);
    assert.ok(tipOn.includes('remote: wsl'), tipOn);
    assert.ok(tipOn.includes('role: hub'), tipOn);
    assert.ok(tipOn.includes('1 workspace'), tipOn);

    await vscode.commands_.get('wyardenMonitor.status')();
    const statusOn = vscode.output.join('\n');
    assert.match(statusOn, /Host environment: WSL \(wsl\) —/);
    assert.match(statusOn, /Host summary: hubHost=.*remote=wsl \(WSL\), role=hub, workspaces=1/);

    // Disable showHostSummary and trigger configuration change
    configValues.set('wyardenMonitor.remote.showHostSummary', false);
    for (const fn of configListeners) fn({ affectsConfiguration: s => s === 'wyardenMonitor.remote' || s === 'wyardenMonitor.remote.showHostSummary' });

    const tipOff = barTip();
    assert.ok(tipOff.startsWith('[WSL] '), tipOff);
    assert.equal(tipOff.includes('host: '), false, 'tooltip omits extra host summary when showHostSummary is false');

    vscode.output.length = 0;
    await vscode.commands_.get('wyardenMonitor.status')();
    const statusOff = vscode.output.join('\n');
    assert.match(statusOff, /Host environment: WSL \(wsl\)/);
    assert.equal(statusOff.includes('Host summary:'), false, 'Status output omits Host summary when showHostSummary is false');
  });
});

const browser = findBrowser();
const skip = browser.path ? false : 'NO BROWSER: ' + browser.why;
const T = { timeout: 60000, skip };

describe('webview .env-badge in headless browser', () => {
  let h;
  before(async () => { if (!skip) h = await Harness.start(browser.path); });
  after(async () => { if (h) await h.close(); });

  it('omits .env-badge when local and renders compact pill without wrapping or extra inputs when remote', T, async () => {
    await h.open({ width: 800, height: 600 });
    await h.deliver(S.workspaces({ scope: 'all' }));
    await h.deliver(S.hub('up', 'hub', { state: 'installed', folders: 1, installed: 1 }));
    await sleep(250);

    // Local: badge completely absent, baseline scopes height recorded
    assert.equal(await h.eval('document.querySelectorAll(".env-badge").length'), 0, 'no .env-badge when local');
    const localHeight = await h.eval('document.querySelector(".scopes").getBoundingClientRect().height');
    const localInputs = await h.eval('document.querySelectorAll("input:not([type=color]):not(#find-input)").length');
    assert.equal(localInputs, 0);

    // Remote WSL: badge renders cleanly in .scopes without wrapping chips or adding inputs
    await h.deliver({ v: 1, type: 'hub', state: 'up', role: 'hub', collectors: { claude: { state: 'installed', folders: 1, installed: 1 } }, hostEnv: { remote: 'wsl', label: 'WSL' } });
    await sleep(200);
    const info = await h.eval(`(() => {
      const b = document.querySelector('.env-badge');
      const scopes = document.querySelector('.scopes');
      const chips = [...document.querySelectorAll('#chips .chip')];
      const tops = new Set(chips.map(c => Math.round(c.getBoundingClientRect().top)));
      return {
        exists: !!b,
        tag: b && b.tagName,
        text: b && b.textContent,
        title: b && b.title,
        aria: b && b.getAttribute('aria-label'),
        rect: b && { w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height },
        scopesHeight: scopes.getBoundingClientRect().height,
        chipRows: tops.size,
        extraInputs: document.querySelectorAll('input:not([type=color]):not(#find-input)').length,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth
      };
    })()`);
    assert.equal(info.exists, true);
    assert.equal(info.tag, 'SPAN');
    assert.equal(info.text, 'WSL');
    assert.equal(info.title, 'Running in WSL — shows sessions on this remote host. Local editor windows use a separate hub.');
    assert.equal(info.aria, info.title);
    assert.ok(info.rect.w > 0 && info.rect.h > 0 && info.rect.h <= 24, 'compact badge dimensions: ' + JSON.stringify(info.rect));
    assert.equal(info.scopesHeight, localHeight, 'scopes bar height unchanged (no wrap)');
    assert.equal(info.chipRows, 1, 'workspace chips stay on one line');
    assert.equal(info.extraInputs, 0, 'no new <input> elements');
    assert.equal(info.overflowX, false, 'no horizontal overflow');
    assert.deepEqual(h.errors, []);

    // Switch to Container, then back to local
    await h.deliver({ v: 1, type: 'hub', state: 'up', role: 'hub', collectors: {}, hostEnv: { remote: 'dev-container', label: 'Container' } });
    await sleep(100);
    assert.equal(await h.eval('document.querySelector(".env-badge").textContent'), 'Container');

    await h.deliver(S.hub('up', 'hub', { state: 'installed', folders: 1, installed: 1 }));
    await sleep(100);
    assert.equal(await h.eval('document.querySelectorAll(".env-badge").length'), 0, 'badge removed when local');
    assert.deepEqual(h.errors, []);
  });

  it('renders compact hostSummary inside .env-badge when enabled and strips it when showHostSummary is false', T, async () => {
    await h.open({ width: 800, height: 600 });
    await h.deliver(S.workspaces({ scope: 'all' }));
    const localHeight = await h.eval('document.querySelector(".scopes").getBoundingClientRect().height');

    await h.deliver({
      v: 1, type: 'hub', state: 'up', role: 'hub',
      collectors: { claude: { state: 'installed', folders: 1, installed: 1 } },
      hostEnv: { remote: 'wsl', label: 'WSL' },
      hostSummary: { hubHost: 'dev-box', remoteName: 'wsl', label: 'WSL', role: 'hub', workspaces: 2, hostInfo: 'linux/x64' }
    });
    await sleep(200);
    const onInfo = await h.eval(`(() => {
      const b = document.querySelector('.env-badge');
      const scopes = document.querySelector('.scopes');
      return {
        text: b && b.textContent,
        title: b && b.title,
        rectH: b && b.getBoundingClientRect().height,
        scopesH: scopes.getBoundingClientRect().height,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        extraInputs: document.querySelectorAll('input:not([type=color]):not(#find-input)').length
      };
    })()`);
    assert.equal(onInfo.text, 'WSL · dev-box');
    assert.ok(onInfo.title.includes('host: dev-box') && onInfo.title.includes('remote: wsl') && onInfo.title.includes('role: hub'));
    assert.ok(onInfo.rectH > 0 && onInfo.rectH <= 24);
    assert.equal(onInfo.scopesH, localHeight);
    assert.equal(onInfo.overflowX, false);
    assert.equal(onInfo.extraInputs, 0);

    // Host updates hub without hostSummary (showHostSummary = false) -> reverts cleanly to plain label & tip
    await h.deliver({
      v: 1, type: 'hub', state: 'up', role: 'hub',
      collectors: { claude: { state: 'installed', folders: 1, installed: 1 } },
      hostEnv: { remote: 'wsl', label: 'WSL' }
    });
    await sleep(150);
    assert.equal(await h.eval('document.querySelector(".env-badge").textContent'), 'WSL');
    assert.equal(await h.eval('document.querySelector(".env-badge").title'),
      'Running in WSL — shows sessions on this remote host. Local editor windows use a separate hub.');
    assert.deepEqual(h.errors, []);
  });
});
