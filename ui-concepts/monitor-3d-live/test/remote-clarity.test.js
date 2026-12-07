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
const { MonitorView, remoteLabel } = require('../lib/view.js');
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
});
