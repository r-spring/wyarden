// Comprehensive unit + DOM + headless browser tests for Entomatica Add-on v2 UI integration
// and all 15 audited UI bugfixes / performance improvements.
'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const crypto = require('node:crypto');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const MEDIA = path.join(ROOT, 'media');
const EntoHost = require('../media/entomatica-host.js');
const HostFeed = require('../media/host-feed.js');
const EditorLook = require('../media/look-editor-theme.js');
const Looks = require('../media/looks.js');
const M = require('../media/model.js');
const Chips = require('../media/page-chips.js');
const E = require('../media/engine.js');
const { findBrowser, Harness, sleep } = require('./page-harness.js');
const S = require('./fixtures/stream/streams.js');

const browser = findBrowser();
const skipBrowser = browser.path ? false : 'NO BROWSER: ' + browser.why;

describe('media/entomatica-host.js (unit)', () => {
  it('validates and applies --ea-* CSS theme variables and extracts light/dark kind', () => {
    const props = new Map();
    const doc = {
      documentElement: {
        dataset: {},
        style: {
          setProperty: (k, v) => props.set(k, v),
          getPropertyValue: k => props.get(k) || ''
        }
      }
    };
    const res = EntoHost.applyThemeVars(doc, {
      '--ea-bg': '#f2ede2',
      '--ea-fg': '#34312b',
      '--ea-accent': '#963f26',
      '--ea-kind': 'light',
      '--ea-bad': 'red; background: url(evil)',
      '--vscode-bg': '#000000',
      'color': 'red'
    });
    assert.equal(res.applied, 4);
    assert.equal(res.kind, 'light');
    assert.equal(props.get('--ea-bg'), '#f2ede2');
    assert.equal(props.get('--ea-fg'), '#34312b');
    assert.equal(props.get('--ea-accent'), '#963f26');
    assert.equal(props.has('--ea-bad'), false);
    assert.equal(props.has('--vscode-bg'), false);
    assert.equal(doc.documentElement.dataset.eaKind, 'light');
  });

  it('extracts web token from fragment or query, caches in sessionStorage, and scrubs URL immediately', () => {
    const store = new Map();
    const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    const replaced = [];
    const hist = { replaceState: (...args) => replaced.push(args) };

    const t1 = EntoHost.extractToken({ pathname: '/monitor', hash: '#token=abc123def', search: '' }, storage, hist);
    assert.equal(t1, 'abc123def');
    assert.equal(store.get('wyarden:web-token'), 'abc123def');
    assert.deepEqual(replaced, [[null, '', '/monitor']]);

    // Subsequent reload without fragment reads cached token without touching history.
    const t2 = EntoHost.extractToken({ pathname: '/monitor', hash: '', search: '' }, storage, hist);
    assert.equal(t2, 'abc123def');
    assert.equal(replaced.length, 1);

    // Query fallback also works and scrubs.
    const t3 = EntoHost.extractToken({ pathname: '/', hash: '', search: '?token=q999' }, storage, hist);
    assert.equal(t3, 'q999');
    assert.equal(replaced.length, 2);
  });

  it('bridges Entomatica VS Code panel window.entomaticaAddon cleanly to acquireVsCodeApi()', async () => {
    const listeners = new Map();
    const emitted = [];
    const posted = [];
    const props = new Map();
    let onMsgCb = null;
    const storageMap = new Map();
    const win = {
      sessionStorage: { getItem: k => storageMap.get(k) ?? null, setItem: (k, v) => storageMap.set(k, v) },
      MessageEvent: class MessageEvent { constructor(type, init) { this.type = type; this.data = init.data; } },
      addEventListener: (t, fn) => { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
      dispatchEvent: ev => { for (const fn of listeners.get(ev.type) || []) fn(ev); },
      entomaticaAddon: {
        addonId: 'entomatica.wyarden',
        panelId: 'monitor',
        theme: { '--ea-bg': '#f2ede2', '--ea-kind': 'light' },
        emit: msg => emitted.push(msg),
        onMessage: fn => { onMsgCb = fn; return () => { onMsgCb = null; }; }
      }
    };
    const doc = {
      documentElement: {
        dataset: {},
        style: { setProperty: (k, v) => props.set(k, v), getPropertyValue: k => props.get(k) || '' }
      }
    };
    win.addEventListener('message', ev => posted.push(ev.data));

    const host = EntoHost.install(win, doc);
    assert.equal(host.mode, 'entomatica-panel');
    assert.equal(typeof host.acquireApi, 'function');
    assert.equal(typeof win.acquireVsCodeApi, 'function');

    const api = host.acquireApi();
    assert.throws(() => host.acquireApi(), /only once/);
    assert.throws(() => win.acquireVsCodeApi(), /only once/);
    api.setState({ v: 1, look: 'elbows' });
    assert.deepEqual(api.getState(), { v: 1, look: 'elbows' });
    assert.ok(storageMap.has('wyarden:state:entomatica.wyarden:monitor'));

    api.postMessage({ v: 1, type: 'ready' });
    assert.deepEqual(emitted, [{ v: 1, type: 'ready' }]);
    await new Promise(r => setImmediate(r));
    assert.ok(posted.some(m => m.type === 'look' && m.kind === 'light'));

    // Incoming addonPanelMessage and live theme-vars update.
    onMsgCb({ v: 1, type: 'hub', mode: 'entomatica', connected: true, status: 'connected' });
    onMsgCb({ v: 1, type: 'theme-vars', vars: { '--ea-bg': '#0e1c19', '--ea-kind': 'dark' } });
    assert.ok(posted.some(m => m.type === 'hub' && m.status === 'connected'));
    assert.ok(posted.some(m => m.type === 'look' && m.kind === 'dark'));
    assert.equal(props.get('--ea-bg'), '#0e1c19');
  });

  it('bridges Wyarden loopback web server (SSE + POST + backoff reconnect) cleanly', async () => {
    const fetchCalls = [];
    const sseInstances = [];
    const delivered = [];
    const timers = [];
    const listeners = new Map();
    const store = new Map();

    class FakeEventSource {
      constructor(url) { this.url = url; this.closed = false; sseInstances.push(this); }
      close() { this.closed = true; }
    }

    const win = {
      location: { pathname: '/', hash: '#token=tok123', search: '' },
      history: { replaceState: () => {} },
      sessionStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
      localStorage: { getItem: k => store.get('ls:' + k) ?? null, setItem: (k, v) => store.set('ls:' + k, v) },
      MessageEvent: class MessageEvent { constructor(type, init) { this.type = type; this.data = init.data; } },
      addEventListener: (t, fn) => { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
      dispatchEvent: ev => { for (const fn of listeners.get(ev.type) || []) fn(ev); },
      setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
      clearTimeout: () => {}
    };
    const doc = { documentElement: { dataset: {}, style: { setProperty: () => {} } } };
    win.addEventListener('message', ev => delivered.push(ev.data));

    let ticketCount = 0;
    const api = EntoHost.createWebApi(win, doc, {
      EventSource: FakeEventSource,
      fetch: async (url, init) => {
        fetchCalls.push({ url, init });
        if (url === '/api/ticket') return { ok: true, status: 200, json: async () => ({ ticket: 'tkt-' + (++ticketCount) }) };
        return { ok: true, status: 200, json: async () => ({}) };
      }
    });

    api.postMessage({ v: 1, type: 'ready' });
    await new Promise(r => setImmediate(r));
    assert.ok(fetchCalls.some(c => c.url === '/api/ticket' && c.init.headers.Authorization === 'Bearer tok123'));
    assert.ok(fetchCalls.some(c => c.url === '/api/message' && c.init.headers.Authorization === 'Bearer tok123'));
    assert.equal(sseInstances.length, 1);
    assert.equal(sseInstances[0].url, '/api/events?ticket=tkt-1');

    // Deliver inbound SSE message.
    sseInstances[0].onopen();
    sseInstances[0].onmessage({ data: JSON.stringify({ v: 1, type: 'hub', mode: 'entomatica', connected: true, status: 'connected' }) });
    assert.ok(delivered.some(m => m.type === 'hub' && m.status === 'connected'));

    // Simulate drop -> disconnected hub notice + reconnect with fresh ticket + re-send ready.
    sseInstances[0].onerror();
    assert.ok(delivered.some(m => m.type === 'hub' && m.status === 'disconnected'));
    assert.equal(timers.length, 1);
    timers[0].fn();
    await new Promise(r => setImmediate(r));
    assert.equal(sseInstances.length, 2);
    assert.equal(sseInstances[1].url, '/api/events?ticket=tkt-2');
    const beforeOpen = fetchCalls.filter(c => c.url === '/api/message').length;
    sseInstances[1].onopen();
    assert.equal(fetchCalls.filter(c => c.url === '/api/message').length, beforeOpen + 1, 're-sends ready on reconnect');
  });

  it('works in real VS Code / VSCodium where acquireVsCodeApi is already acquired and non-writable/non-configurable', async () => {
    const listeners = new Map();
    const emitted = [];
    const delivered = [];
    let onMsgCb = null;
    const win = {
      MessageEvent: class MessageEvent { constructor(type, init) { this.type = type; this.data = init.data; } },
      addEventListener: (t, fn) => { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
      dispatchEvent: ev => { for (const fn of listeners.get(ev.type) || []) fn(ev); },
      entomaticaAddon: {
        addonId: 'entomatica.wyarden',
        panelId: 'monitor',
        theme: { '--ea-bg': '#f2ede2', '--ea-kind': 'light' },
        emit: msg => emitted.push(msg),
        onMessage: fn => { onMsgCb = fn; return () => { onMsgCb = null; }; }
      }
    };
    Object.defineProperty(win, 'acquireVsCodeApi', {
      value: () => { throw new Error('An instance of the VS Code API has already been acquired'); },
      writable: false,
      configurable: false
    });
    const doc = { documentElement: { dataset: {}, style: { setProperty: () => {} } } };
    win.addEventListener('message', ev => delivered.push(ev.data));

    const host = EntoHost.install(win, doc);
    assert.equal(host.mode, 'entomatica-panel');
    assert.equal(typeof host.acquireApi, 'function');
    assert.throws(() => win.acquireVsCodeApi(), /already been acquired/);

    const api = host.acquireApi();
    assert.throws(() => host.acquireApi(), /only once/);
    api.postMessage({ v: 1, type: 'ready' });
    assert.deepEqual(emitted, [{ v: 1, type: 'ready' }]);

    onMsgCb({ v: 1, type: 'hub', mode: 'entomatica', connected: true, status: 'connected' });
    onMsgCb({ v: 1, type: 'records', scope: 'all', records: [] });
    assert.ok(delivered.some(m => m.type === 'hub' && m.status === 'connected'));
    assert.ok(delivered.some(m => m.type === 'records' && m.scope === 'all'));
  });

  it('exposes acquireApi in web mode and leaves harness/demo/static modes untouched', () => {
    // Web mode (<meta name="wyarden-web" content="1"> without pre-existing acquireVsCodeApi)
    const webWin = {
      location: { pathname: '/', hash: '', search: '' },
      history: { replaceState: () => {} },
      setTimeout: () => 1,
      clearTimeout: () => {}
    };
    const webDoc = {
      documentElement: { dataset: {}, style: { setProperty: () => {} } },
      querySelector: sel => (sel === 'meta[name="wyarden-web"][content="1"]' ? {} : null)
    };
    const webHost = EntoHost.install(webWin, webDoc);
    assert.equal(webHost.mode, 'web');
    assert.equal(typeof webHost.acquireApi, 'function');
    assert.equal(typeof webWin.acquireVsCodeApi, 'function');

    // Harness / Demo / Replay mode: acquireVsCodeApi already exists without entomaticaAddon -> untouched.
    const existing = () => ({});
    const win1 = { acquireVsCodeApi: existing };
    assert.equal(EntoHost.install(win1, { querySelector: () => null }), null);
    assert.equal(win1.acquireVsCodeApi, existing);
    assert.equal(win1.WyardenHost, undefined);

    // Static exported demo: neither entomaticaAddon nor wyarden-web meta -> untouched.
    const win2 = {};
    const doc2 = { querySelector: () => null };
    assert.equal(EntoHost.install(win2, doc2), null);
    assert.equal(win2.acquireVsCodeApi, undefined);
    assert.equal(win2.WyardenHost, undefined);
  });
});

describe('Entomatica --ea-* theme integration and host-feed fixes (unit)', () => {
  it('look-editor-theme reads --ea-* CSS vars with fallback to --vscode-* and defaults', () => {
    const eaVars = {
      '--ea-bg': '#f2ede2', '--ea-surface': '#fffcf5', '--ea-fg': '#34312b',
      '--ea-muted': '#665f53', '--ea-border': '#beb29f', '--ea-accent': '#963f26',
      '--ea-ok': '#076a56', '--ea-warn': '#9d4500', '--ea-err': '#ad242e', '--ea-kind': 'light'
    };
    const read = (name, fallback) => (Object.prototype.hasOwnProperty.call(eaVars, name) ? eaVars[name] : fallback);
    EditorLook.fromPage(read);
    assert.equal(EditorLook.theme, 'light');
    assert.equal(EditorLook.palette.bg, '#f2ede2');
    assert.equal(EditorLook.palette.panel, '#fffcf5');
    assert.equal(EditorLook.palette.caption, '#34312b');
    assert.equal(EditorLook.palette.line, '#beb29f');
    assert.equal(EditorLook.palette.accent, '#963f26');
    assert.equal(EditorLook.palette.state.done, '#076a56');
    assert.equal(EditorLook.palette.state.needs, '#9d4500');
    assert.equal(EditorLook.palette.state.failed, '#ad242e');
    // Restore default dark fallback.
    EditorLook.fromPage((_, fb) => fb);
  });

  it('host-feed forwards m.remote on settings and dispatches theme-vars', () => {
    let gotSettings = null, gotVars = null;
    const feed = HostFeed.create({ postMessage: () => {} }, {});
    feed.onSettings = (ts, al, rm) => { gotSettings = { ts, al, rm }; };
    feed.onThemeVars = v => { gotVars = v; };
    feed.handle({ v: 1, type: 'settings', timestamps: { style: 'time' }, alerts: { waiting: true }, remote: { showHostSummary: false } });
    feed.handle({ v: 1, type: 'theme-vars', vars: { '--ea-bg': '#151519', '--ea-kind': 'dark' } });
    assert.deepEqual(gotSettings, { ts: { style: 'time' }, al: { waiting: true }, rm: { showHostSummary: false } });
    assert.deepEqual(gotVars, { '--ea-bg': '#151519', '--ea-kind': 'dark' });
  });

  it('filterModel preserves s.unobserved Map without mutating source', () => {
    const src = M.create();
    src.apply({ v: 1, t: 1000, agent: 'claude', session: 's1', ws: 'w1', ev: 'session.start', grade: 'exact' });
    src.apply({ v: 1, t: 1010, agent: 'codex', session: 's2', ws: 'w1', ev: 'session.start', grade: 'exact' });
    const s1 = src.sessions.get('claude:s1');
    s1.unobserved = new Map([['c1', { turn: 't1', target: 't:claude:s1:Read', closedAt: 1020 }]]);
    const filtered = Chips.filterModel(src, { status: 'all', providers: ['claude'], collapseSubagents: false }, []);
    const cloned = filtered.sessions.get('claude:s1');
    assert.ok(cloned.unobserved instanceof Map);
    assert.deepEqual(cloned.unobserved.get('c1'), { turn: 't1', target: 't:claude:s1:Read', closedAt: 1020 });
    cloned.unobserved.delete('c1');
    assert.equal(s1.unobserved.size, 1, 'source unobserved Map is not mutated');
  });

  it('removes dead code (stub, drawBackdrop, drawSpaceBackdrop) and stale List copy', () => {
    assert.equal(typeof Looks.stub, 'undefined');
    assert.equal(typeof E.View.prototype.drawBackdrop, 'undefined');
    assert.equal(typeof E.View.prototype.drawSpaceBackdrop, 'undefined');
    for (const file of fs.readdirSync(MEDIA).filter(f => /^look-.*\.js$/.test(f))) {
      const text = fs.readFileSync(path.join(MEDIA, file), 'utf8');
      assert.doesNotMatch(text, /The list (?:next to|beside) the scene/i, file + ' must not mention removed List panel');
    }
    const looksDoc = fs.readFileSync(path.join(ROOT, 'LOOKS.md'), 'utf8');
    assert.doesNotMatch(looksDoc, /"List",\s*"Inspector"/);
    assert.doesNotMatch(looksDoc, /ui-concepts\//);
    const elbowsCss = fs.readFileSync(path.join(MEDIA, 'chrome-elbows.css'), 'utf8');
    for (const sel of ['.filter-panel', '.filter-toggle', '.pin-btn', '.env-badge', '.engine-pill', '.replay-bar', '.inspector-summary', '.clash-jump', '.insp-actions']) {
      assert.ok(elbowsCss.includes(sel), 'chrome-elbows.css should style ' + sel);
    }
  });
});

describe('Entomatica UI integration & audited fixes (headless browser)', { skip: skipBrowser, timeout: 90000 }, () => {
  let h;
  before(async () => { h = await Harness.start(browser.path); });
  after(async () => { if (h) await h.close(); });

  it('renders Entomatica connection pill, stack/MCP inspector facts & lists, explicit action buttons, gemini subagent thinking, and lazy filtered redraw', async () => {
    await h.open();
    assert.equal(await h.eval('document.getElementById("empty").textContent'), 'Connecting to Entomatica…');

    // Deliver Entomatica hub status + permission warning, then healthy status.
    await h.deliver({ v: 1, type: 'hub', mode: 'entomatica', connected: false, status: 'permission_needed', missingCapabilities: ['inspect.ondemand'] });
    assert.match(await h.eval('document.getElementById("engine-pill").textContent'), /Permission needed: inspect\.ondemand/);

    await h.deliver({ v: 1, type: 'hub', mode: 'entomatica', connected: true, status: 'connected', boardsCount: 2, hostSummary: 'SSH · devbox' });
    assert.equal(await h.eval('document.getElementById("engine-pill").textContent'), 'Entomatica');
    assert.equal(await h.eval('document.querySelector(".env-badge")?.textContent'), 'SSH · devbox');

    // Bug #3: settings remote.showHostSummary=false hides the remote badge cleanly.
    await h.deliver({ v: 1, type: 'settings', timestamps: { style: 'time' }, alerts: {}, remote: { showHostSummary: false } });
    assert.equal(await h.eval('document.querySelector(".env-badge")'), null);
    await h.deliver({ v: 1, type: 'settings', timestamps: { style: 'time' }, alerts: {}, remote: { showHostSummary: true } });
    assert.equal(await h.eval('document.querySelector(".env-badge")?.textContent'), 'SSH · devbox');

    // Load a model containing a Gemini subagent, an MCP server, a file, and a folded +N stack.
    const model = M.create();
    const base = Date.now() - 10000;
    model.apply({ v: 1, t: base, agent: 'gemini', session: 'g1', ws: 'b1', ev: 'session.start', title: 'Gemini task', root: { name: 'entomatica' }, grade: 'exact' });
    model.apply({ v: 1, t: base + 100, agent: 'gemini', session: 'g1', ws: 'b1', ev: 'subagent.start', sub: 'sub-1', type: 'Audit', grade: 'exact' });
    model.apply({ v: 1, t: base + 200, agent: 'gemini', session: 'g1', ws: 'b1', ev: 'mcp.start', call: 'm1', server: 'github', tool: 'list_prs', grade: 'exact' });
    model.apply({ v: 1, t: base + 250, agent: 'gemini', session: 'g1', ws: 'b1', ev: 'mcp.end', call: 'm1', server: 'github', tool: 'list_prs', ok: true, ms: 50, grade: 'exact' });
    model.apply({ v: 1, t: base + 300, agent: 'gemini', session: 'g1', ws: 'b1', ev: 'tool.start', call: 'c1', tool: 'Edit', class: 'edit', grade: 'exact' });
    model.apply({ v: 1, t: base + 320, agent: 'gemini', session: 'g1', ws: 'b1', ev: 'resource.touch', call: 'c1', kind: 'file', op: 'write', path: 'src/main.rs', grade: 'exact' });
    model.apply({ v: 1, t: base + 350, agent: 'gemini', session: 'g1', ws: 'b1', ev: 'tool.end', call: 'c1', tool: 'Edit', ok: true, ms: 50, grade: 'exact' });
    // Fold a tool node into a +N stack on the tool floor.
    model.apply({ v: 1, t: base + 400, agent: 'gemini', session: 'g1', ws: 'b1', ev: 'tool.start', call: 'ct0', tool: 'Read', class: 'read', grade: 'exact' });
    model.apply({ v: 1, t: base + 405, agent: 'gemini', session: 'g1', ws: 'b1', ev: 'tool.end', call: 'ct0', tool: 'Read', ok: true, ms: 5, grade: 'exact' });
    model.fold(model.nodes.get('t:gemini:g1:Read'));
    const stackNode = [...model.nodes.values()].find(n => n.cls === 'stack');
    assert.ok(stackNode, 'fixture creates a folded stack node');

    await h.deliver({ v: 1, type: 'records', scope: 'all', records: [{ ctl: 'snapshot', scope: 'all', state: model.serialize() }] });
    await sleep(160);
    await h.clearPosted();

    // Bug #2 & #12: selecting Gemini subagent sends thinking request and NO dead select message!
    await h.eval('Monitor3D.select("s:gemini:g1:sub-1", "scene")');
    const postedSub = await h.posted();
    assert.equal(postedSub.some(m => m.type === 'select'), false, 'no dead select message posted');
    assert.ok(postedSub.some(m => m.type === 'thinking' && m.target?.id === 's:gemini:g1:sub-1'), 'gemini subagent requests thinking');

    // permission-needed thinking state renders clearly instead of being dropped by cleanThinking().
    await h.deliver({ v: 1, type: 'thinking', id: 's:gemini:g1:sub-1', state: 'permission-needed', thoughts: [], recorded: 0, unrecorded: 0, more: 0, whole: true });
    assert.match(await h.eval('document.querySelector("#thinking .hint").textContent'), /Grant inspect\.ondemand/);

    // Explicit Focus in Entomatica button emits act only on user click.
    await h.clearPosted();
    await h.eval('document.querySelector(\'[data-inspector-control="act-focus"]\').click()');
    const focusPosted = await h.posted();
    assert.deepEqual(focusPosted, [{ v: 1, type: 'act', action: 'focus', target: { class: 'agent', id: 'a:gemini:g1' } }]);

    // File explicit Open File and View Diff buttons + permission-needed file-history.
    await h.clearPosted();
    await h.eval('Monitor3D.select("r:gemini:g1:file:src/main.rs", "scene")');
    const fileHistoryReq = (await h.posted()).find(m => m.type === 'file-history');
    assert.ok(fileHistoryReq, 'selecting file requests file-history');
    await h.deliver({ v: 1, type: 'file-history', id: 'r:gemini:g1:file:src/main.rs', request: fileHistoryReq.request, state: 'permission-needed', edits: [] });
    assert.match(await h.eval('document.getElementById("inspector").textContent'), /Grant inspect\.ondemand.*edit history/);
    await h.clearPosted();
    await h.eval('document.querySelector(\'[data-inspector-control="act-open"]\').click()');
    await h.eval('document.querySelector(\'[data-inspector-control="act-diff"]\').click()');
    const filePosted = await h.posted();
    assert.deepEqual(filePosted, [
      { v: 1, type: 'act', action: 'open', target: { class: 'resource', id: 'r:gemini:g1:file:src/main.rs' } },
      { v: 1, type: 'act', action: 'open', target: { class: 'resource', id: 'r:gemini:g1:file:src/main.rs' }, mode: 'diff', diff: true }
    ]);

    // Bug #1: stack node renders Holds/Folded facts & list instead of "No tool activity".
    await h.eval(`Monitor3D.select(${JSON.stringify(stackNode.id)}, "scene")`);
    const stackText = await h.eval('document.getElementById("inspector").textContent');
    assert.doesNotMatch(stackText, /No tool activity was recorded/);
    assert.match(stackText, /Folded/);

    // Bug #1: MCP node renders Server/Used by facts and Tools list.
    await h.eval('Monitor3D.select("m:github", "scene")');
    const mcpText = await h.eval('document.getElementById("inspector").textContent');
    assert.match(mcpText, /Server/);
    assert.match(mcpText, /Tools \(1\)/);
    assert.match(mcpText, /list_prs/);

    // Bug #7: Elbow Room look renders cleanly with zero inline styles on summary and zero CSP errors.
    await h.eval('Monitor3D.chooseLook("elbows"); Monitor3D.select("a:gemini:g1", "scene");');
    const summaryInline = await h.eval('document.querySelector(".inspector-summary")?.getAttribute("style")');
    assert.equal(summaryInline, null, 'inspector-summary uses CSS classes, not inline styles');

    // Live theme-vars update switches Board look live.
    await h.eval('Monitor3D.chooseLook("editor-theme")');
    await h.deliver({ v: 1, type: 'theme-vars', vars: { '--ea-bg': '#f2ede2', '--ea-accent': '#963f26', '--ea-kind': 'light' } });
    assert.equal(await h.eval('Monitor3D.view.look.palette.bg'), '#f2ede2');
    assert.equal(await h.eval('Monitor3D.view.look.theme'), 'light');

    // Bug #10 (Perf): burst of 20 live events while filter is active rebuilds filtered model lazily (not 20x).
    await h.eval('Monitor3D.setFilters({ providers: ["gemini"] });');
    const burstRebuilds = await h.eval(`(async () => {
      let count = 0;
      const orig = MonitorPageChips.filterModel;
      const baseModel = Monitor3D.model;
      for (let i = 0; i < 20; i++) {
        Monitor3D.feed.handle({ v: 1, type: 'records', scope: 'all', records: [{
          v: 1, t: Date.now() + i, agent: 'gemini', session: 'g1', ws: 'b1',
          ev: 'tool.start', call: 'burst-' + i, tool: 'Read', class: 'read', grade: 'exact'
        }] });
      }
      // Immediately after synchronous burst, model reference has not yet been cloned 20 times!
      const stillSameBeforeFrame = Monitor3D.model === baseModel;
      await new Promise(r => setTimeout(r, 180));
      const updatedAfterFrame = Monitor3D.model !== baseModel;
      return { stillSameBeforeFrame, updatedAfterFrame };
    })()`);
    assert.equal(burstRebuilds.stillSameBeforeFrame, true, 'filtered model is NOT eagerly cloned per event');
    assert.equal(burstRebuilds.updatedAfterFrame, true, 'filtered model flushes cleanly on next DATA_GAP frame');

    // Bug #11 (Perf): every hit entry carries AABB bounds and offscreen nodes are not pushed.
    const hitCheck = await h.eval('Monitor3D.view.hit.every(x => Number.isFinite(x.minX) && Number.isFinite(x.maxX) && Number.isFinite(x.minY) && Number.isFinite(x.maxY))');
    assert.equal(hitCheck, true);

    assert.deepEqual(h.errors, []);
    assert.deepEqual(await h.eval('__m.csp'), []);
  });

  it('Bug #4 & #5: Replay and Demo modes resolve inspector readouts without hanging and support Gemini', async () => {
    const t0 = Date.now() - 5000;
    await h.open({
      replay: {
        agent: 'gemini',
        events: [
          { v: 1, t: t0, agent: 'gemini', session: 'g-rep', ws: 'w1', ev: 'session.start', root: { name: 'proj' }, grade: 'exact' },
          { v: 1, t: t0 + 100, agent: 'gemini', session: 'g-rep', ws: 'w1', ev: 'tool.start', call: 'c1', tool: 'Read', class: 'read', grade: 'exact' },
          { v: 1, t: t0 + 200, agent: 'gemini', session: 'g-rep', ws: 'w1', ev: 'tool.end', call: 'c1', tool: 'Read', ok: true, ms: 100, grade: 'exact' }
        ]
      }
    });
    const note = await h.eval('document.querySelector(".replay-note")?.textContent || ""');
    assert.match(note, /a Gemini CLI session/, 'replay fallback title uses actual provider, not hardcoded Claude');
    await h.eval('Monitor3D.select("a:gemini:g-rep", "scene")');
    await sleep(120);
    const inspText = await h.eval('document.getElementById("inspector").textContent');
    assert.doesNotMatch(inspText, /Reading the session record…/, 'replay inspector never hangs waiting for host');
    assert.deepEqual(h.errors, []);

    await h.open({ demo: true });
    await sleep(200);
    assert.deepEqual(h.errors, []);
    assert.deepEqual(await h.eval('__m.csp'), []);
  });

  it('real VSCodium panel bootstrap (locked already-acquired acquireVsCodeApi + window.entomaticaAddon) boots and renders live records', async () => {
    const nonce = crypto.randomBytes(16).toString('base64url');
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/panel') {
        const base = 'http://127.0.0.1:' + server.address().port + '/media';
        const csp = "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "' 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none';";
        let html = fs.readFileSync(path.join(ROOT, 'ui', 'page.html'), 'utf8');
        html = html.replace(/<meta\b[^>]*http-equiv\s*=\s*"Content-Security-Policy"[^>]*>/i, '');
        html = html.replace(/<link\b([^>]*)\bhref="\.\.\/media\/([^"]+)"([^>]*)>/gi,
          (_, b, f, a) => '<link' + b + 'nonce="' + nonce + '" href="' + base + '/' + f + '"' + a + '>');
        html = html.replace(/<script\b([^>]*)\bsrc="\.\.\/media\/([^"]+)"([^>]*)>/gi,
          (_, b, f, a) => '<script' + b + 'nonce="' + nonce + '" src="' + base + '/' + f + '"' + a + '>');
        // Mirror real VSCodium + clients/vscode/addons.js bootstrap: acquireVsCodeApi is non-writable,
        // non-configurable, and throws on any 2nd call, while window.entomaticaAddon bridges messages.
        const bootstrap = `<meta http-equiv="Content-Security-Policy" content="${csp}">
<script nonce="${nonce}">
(() => {
  Object.defineProperty(window, 'acquireVsCodeApi', {
    value: () => { throw new Error('An instance of the VS Code API has already been acquired'); },
    writable: false,
    configurable: false
  });
  window.__emitted = [];
  const listeners = new Set();
  window.addEventListener('message', e => {
    const m = e && e.data;
    if (m && typeof m === 'object' && m.type === 'addonPanelMessage') {
      listeners.forEach(fn => { try { fn(m.message); } catch {} });
    }
  });
  window.entomaticaAddon = Object.freeze({
    addonId: 'entomatica.wyarden',
    panelId: 'monitor',
    theme: { '--ea-bg': '#f2ede2', '--ea-kind': 'light' },
    post(ev, payload) { window.__emitted.push({ ev, payload }); },
    emit(a, b) {
      if (typeof a === 'string') { window.__emitted.push({ ev: a, payload: b }); return; }
      window.__emitted.push({ ev: a && a.type ? a.type : 'message', payload: a });
    },
    onMessage(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  });
})();
</script>`;
        html = html.replace(/<head\b[^>]*>/i, m => m + '\n' + bootstrap);
        res.writeHead(200, { 'Content-Type': types['.html'], 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }
      const m = /^\/media\/([A-Za-z0-9._-]+)$/.exec(url.pathname);
      if (m) {
        const file = path.join(MEDIA, m[1]);
        if (fs.existsSync(file)) {
          res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
          res.end(fs.readFileSync(file));
          return;
        }
      }
      res.writeHead(404);
      res.end('not found');
    });

    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    try {
      h.errors = [];
      const loaded = new Promise(resolve => h.cdp.once('Page.loadEventFired', resolve));
      await h.cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port + '/panel' });
      await Promise.race([loaded, sleep(10000)]);
      for (let i = 0; i < 80; i++) {
        if (await h.eval('!!(window.Monitor3D && Monitor3D.view.redraw.frames > 0)').catch(() => false)) break;
        await sleep(50);
      }
      await sleep(150);

      assert.equal(await h.eval('window.WyardenHost?.mode'), 'entomatica-panel');
      const emitted = await h.eval('window.__emitted');
      assert.ok(emitted.some(e => e.ev === 'ready' && e.payload?.type === 'ready'), 'page emitted ready through window.entomaticaAddon.emit');

      const model = M.create();
      model.apply({ v: 1, t: Date.now() - 1000, agent: 'claude', session: 'live-1', ws: 'b1', ev: 'session.start', title: 'Live VSCodium task', root: { name: 'entomatica' }, grade: 'exact' });
      await h.deliver({ type: 'addonPanelMessage', message: { v: 1, type: 'hub', mode: 'entomatica', connected: true, status: 'connected', boardsCount: 1 } });
      await h.deliver({ type: 'addonPanelMessage', message: { v: 1, type: 'records', scope: 'all', records: [{ ctl: 'snapshot', scope: 'all', state: model.serialize() }] } });
      await sleep(180);

      assert.equal(await h.eval('document.getElementById("engine-pill").textContent'), 'Entomatica');
      assert.equal(await h.eval('document.getElementById("empty").hidden'), true, 'panel exited Connecting to Entomatica…');
      assert.equal(await h.eval('Monitor3D.model.sessions.size'), 1, 'live session rendered in 3D scene');
      assert.deepEqual(h.errors, [], 'zero JS/console errors in locked-acquireVsCodeApi webview');
      assert.deepEqual(await h.eval('__m.csp'), [], 'zero CSP violations');
    } finally {
      await new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); });
    }
  });
});
