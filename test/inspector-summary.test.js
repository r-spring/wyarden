// Unit, DOM, and headless browser tests for media/page-inspector.js:
//   - summarizeSession(node, model, facts, content) and .inspector-summary rendering
//   - clashTimeline(fileNode, model) and .clash-timeline one-click writer jump
//   - graceful handling of partial/empty facts, content, and model data
'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const M = require('../media/model.js');
const N = require('../media/nav.js');
const MonitorPageInspector = require('../media/page-inspector.js');
const { summarizeSession, clashTimeline } = MonitorPageInspector;
const { findBrowser, Harness, sleep } = require('./page-harness.js');

const browser = findBrowser();
const skip = browser.path ? false : 'NO BROWSER: ' + browser.why + '; the inspector-summary browser tests did not run';
if (skip) console.log(skip);
const T = { timeout: 90000, skip };

function createDomStub() {
  const byId = new Map();
  const makeNode = (tag, cls = '', text = '') => {
    const attrs = new Map();
    const listeners = new Map();
    let hidden = false;
    let textContent = text == null ? '' : String(text);
    const node = {
      tagName: tag.toUpperCase(),
      className: cls,
      get classList() {
        const set = () => new Set(String(node.className || '').split(/\s+/).filter(Boolean));
        return {
          contains: name => set().has(name),
          add: (...names) => {
            const s = set();
            for (const name of names) if (name) s.add(name);
            node.className = [...s].join(' ');
          },
          remove: (...names) => {
            const s = set();
            for (const name of names) s.delete(name);
            node.className = [...s].join(' ');
          }
        };
      },
      get textContent() {
        if (node.children.length) return node.children.map(c => (typeof c === 'string' ? c : c.textContent)).join(' ');
        return textContent;
      },
      set textContent(v) {
        textContent = v == null ? '' : String(v);
        node.children = [];
      },
      get hidden() { return hidden; },
      set hidden(v) { hidden = !!v; },
      dataset: {},
      style: {},
      children: [],
      get childNodes() { return node.children; },
      get firstChild() { return node.children[0] || null; },
      get lastChild() { return node.children[node.children.length - 1] || null; },
      parentNode: null,
      parentElement: null,
      id: '',
      type: '',
      title: '',
      dateTime: '',
      disabled: false,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      click() {
        if (node.disabled) return;
        for (const fn of listeners.get('click') || []) fn({ type: 'click', target: node, currentTarget: node });
      },
      append(...kids) {
        for (const k of kids) {
          if (typeof k === 'string') {
            node.children.push({ textContent: k, children: [], parentNode: node, matches: () => false });
          } else if (k) {
            k.parentNode = node;
            k.parentElement = node;
            node.children.push(k);
          }
        }
      },
      replaceChildren(...kids) {
        node.children = [];
        node.append(...kids);
      },
      replaceWith(next) {
        if (!node.parentNode) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) {
          next.parentNode = node.parentNode;
          next.parentElement = node.parentNode;
          node.parentNode.children.splice(idx, 1, next);
        }
      },
      after(sibling) {
        if (!node.parentNode) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) {
          sibling.parentNode = node.parentNode;
          sibling.parentElement = node.parentNode;
          node.parentNode.children.splice(idx + 1, 0, sibling);
        }
      },
      contains(target) {
        let cur = target;
        while (cur) { if (cur === node) return true; cur = cur.parentNode; }
        return false;
      },
      matches(sel) {
        for (const part of sel.split(',').map(s => s.trim()).filter(Boolean)) {
          if (part === 'time.stamp') {
            if (node.tagName === 'TIME' && node.classList.contains('stamp')) return true;
          } else if (part === '.side time.stamp') {
            if (node.tagName === 'TIME' && node.classList.contains('stamp') && node.closest('.side')) return true;
          } else if (part === '[data-inspector-control]') {
            if ('inspectorControl' in node.dataset) return true;
          } else if (/^\.[a-z0-9_-]+$/i.test(part)) {
            if (node.classList.contains(part.slice(1))) return true;
          } else if (/^[a-z]+$/i.test(part)) {
            if (node.tagName === part.toUpperCase()) return true;
          }
        }
        return false;
      },
      closest(sel) {
        let cur = node;
        while (cur) { if (cur.matches && cur.matches(sel)) return cur; cur = cur.parentNode; }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = n => {
          for (const c of n.children || []) {
            if (c.matches && c.matches(sel)) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
      focus() { doc.activeElement = node; },
      getContext() {
        return { scale() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, arc() {}, fill() {}, fillRect() {} };
      }
    };
    return node;
  };
  const root = makeNode('div', 'side');
  const inspector = makeNode('section');
  inspector.id = 'inspector';
  byId.set('inspector', inspector);
  root.append(inspector);

  const doc = {
    activeElement: null,
    getElementById: id => byId.get(id) || null,
    createElement: tag => makeNode(tag),
    querySelectorAll: sel => root.querySelectorAll(sel)
  };
  return { doc, byId, makeNode, inspector };
}

function mountInspector(model, initialState = {}) {
  const { doc, byId, makeNode, inspector } = createDomStub();
  const selections = [];
  const isolatedCalls = [];
  const posted = [];
  const state = Object.assign({ selected: '', expanded: '', scope: 'all' }, initialState);
  const view = {
    isolated: null,
    visual: () => ({ mesh: 'agent', color: '#61e5f5' })
  };
  const feed = { post: m => posted.push(m) };

  const win = {
    document: doc,
    setInterval: () => 1,
    clearInterval: () => {},
    MonitorEngine: {
      PROVIDERS: { claude: 'Claude', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity', gemini: 'Gemini' },
      drawIcon() {},
      drawBadge() {}
    },
    MonitorModel: M,
    MonitorNav: N,
    MonitorLookRegistry: { swatchBack: () => '' }
  };
  win.window = win;
  const code = fs.readFileSync(path.join(__dirname, '..', 'media', 'page-inspector.js'), 'utf8');
  vm.runInNewContext(code, win, { filename: 'page-inspector.js' });

  const P = {
    $: id => byId.get(id) || null,
    el: (tag, cls, text) => makeNode(tag, cls, text),
    plural: (n, one, many) => n + ' ' + (n === 1 ? one : many),
    setText: (node, text) => { if (node.textContent !== text) node.textContent = text; },
    state,
    feed,
    view,
    collectorStep: () => 'Install collector.',
    select: (id, from) => {
      selections.push([id, from]);
      state.selected = id;
      api.renderInspector();
    },
    setIsolated: on => {
      isolatedCalls.push(on);
      if (!on) view.isolated = null;
    },
    get model() { return model; },
    applied: { themeId: 'nexus', palette: { panel: '#07121b', state: { idle: '#61e5f5', working: '#61e5f5', needs: '#ffcf5a', failed: '#cb5261', done: '#86a7b6', unclear: '#86a7b6', rest: '#86a7b6' } } },
    times: N.timeSettings({ timeZone: 'utc' })
  };
  const api = win.MonitorPageInspector(P);
  api.buildThinking();
  return { api, P, win, doc, inspector, state, view, posted, selections, isolatedCalls };
}

describe('summarizeSession unit tests', () => {
  it('computes duration, turns, calls, failure rate, subagents, context peak, and top touched files', () => {
    const t0 = 1700000000000;
    const model = M.create();
    const ev = (t, rest) => ({ v: 1, t, agent: 'claude', session: 'sess-1', ws: 'ws1', grade: 'exact', src: 'hook:PreToolUse', ...rest });

    model.apply(ev(t0, { ev: 'session.start', root: { name: 'repo' }, title: 'Refactor router', model: 'claude-opus-5-5', context: 40000, contextMax: 200000 }));
    model.apply(ev(t0 + 1000, { ev: 'turn.start', turn: 'p-1' }));

    // File touches: src/a.js x4 (2 read, 2 write), src/b.js x2 (1 read, 1 write), src/c.js x1 (read)
    // Plus a directory search on src/ (must be excluded from topFiles).
    const touchSeq = [
      ['c1', 'Read', 'read', { kind: 'file', op: 'read', path: 'src/a.js' }, true],
      ['c2', 'Read', 'read', { kind: 'file', op: 'read', path: 'src/a.js' }, true],
      ['c3', 'Edit', 'edit', { kind: 'file', op: 'write', path: 'src/a.js' }, true],
      ['c4', 'Edit', 'edit', { kind: 'file', op: 'write', path: 'src/a.js' }, false],
      ['c5', 'Read', 'read', { kind: 'file', op: 'read', path: 'src/b.js' }, true],
      ['c6', 'Write', 'edit', { kind: 'file', op: 'write', path: 'src/b.js' }, true],
      ['c7', 'Read', 'read', { kind: 'file', op: 'read', path: 'src/c.js' }, true],
      ['c8', 'Grep', 'search', { kind: 'dir', op: 'search', path: 'src/' }, true]
    ];
    touchSeq.forEach(([call, tool, cls, touch, ok], i) => {
      const start = t0 + 2000 + i * 1000;
      model.apply(ev(start, { ev: 'tool.start', call, tool, class: cls }));
      model.apply(ev(start + 100, { ev: 'resource.touch', call, ...touch }));
      model.apply(ev(start + 500, { ev: 'tool.end', call, tool, ok, ms: 500 }));
    });

    // Subagents (2) + failed MCP call + 1 still-open tool call
    model.apply(ev(t0 + 12000, { ev: 'subagent.start', sub: 'sub-1', type: 'Explore' }));
    model.apply(ev(t0 + 14000, { ev: 'subagent.stop', sub: 'sub-1', type: 'Explore', calls: 1, ms: 2000 }));
    model.apply(ev(t0 + 15000, { ev: 'subagent.start', sub: 'sub-2', type: 'Review' }));
    model.apply(ev(t0 + 20000, { ev: 'mcp.start', call: 'm1', server: 'github', tool: 'get_pr' }));
    model.apply(ev(t0 + 21000, { ev: 'mcp.end', call: 'm1', server: 'github', tool: 'get_pr', ok: false, ms: 1000, error: 'tool_error' }));
    model.apply(ev(t0 + 25000, { ev: 'tool.start', call: 'c9', tool: 'Bash', class: 'execute' }));
    model.apply(ev(t0 + 26000, { ev: 'resource.touch', call: 'c9', kind: 'file', op: 'read', path: 'src/b.js' }));
    model.apply(ev(t0 + 90000, { ev: 'turn.end', turn: 'p-1', outcome: 'done', asks: false }));

    const agentNode = model.nodes.get('a:claude:sess-1');
    const facts = { context: 90000, contextMax: 200000, contextPeak: 145000 };
    const content = {
      messages: [
        { role: 'assistant', text: 'Third reply', at: t0 + 89000 },
        { role: 'user', text: 'Turn three', at: t0 + 70000 },
        { role: 'assistant', text: 'Second reply', at: t0 + 60000 },
        { role: 'user', text: 'Turn two', at: t0 + 40000 },
        { role: 'assistant', text: 'First reply', at: t0 + 30000 },
        { role: 'user', text: 'Turn one', at: t0 + 1000 }
      ],
      commands: [],
      tools: []
    };

    const summary = summarizeSession(agentNode, model, facts, content);
    assert.equal(summary.startedAt, t0);
    assert.equal(summary.ended, false);
    assert.equal(summary.durationMs, 90000);
    assert.equal(summary.durationText, '1 min 30 s');
    assert.equal(summary.turns, 3);
    assert.equal(summary.calls, 10); // 8 finished + 1 mcp + 1 open
    assert.equal(summary.openCalls, 1);
    assert.equal(summary.failedCalls, 2); // c4 + m1
    assert.equal(summary.failureRate, 20);
    assert.equal(summary.subagents, 2);
    assert.equal(summary.context, 90000);
    assert.equal(summary.contextMax, 200000);
    assert.equal(summary.contextPeak, 145000);
    assert.equal(summary.contextRate, 45);

    // Top files: src/a.js (4), src/b.js (3, NOT 4 from open link double-count!), src/c.js (1); dir src/ excluded
    assert.deepEqual(
      summary.topFiles.map(f => [f.path, f.touches, f.reads, f.writes]),
      [
        ['src/a.js', 4, 2, 2],
        ['src/b.js', 3, 2, 1],
        ['src/c.js', 1, 1, 0]
      ]
    );

    // Ending the session locks duration at endedAt even if facts.now is later
    model.apply(ev(t0 + 125000, { ev: 'session.end', reason: 'prompt_input_exit' }));
    const endedSummary = summarizeSession(agentNode, model, { ...facts, now: t0 + 500000 }, null);
    assert.equal(endedSummary.ended, true);
    assert.equal(endedSummary.endedAt, t0 + 125000);
    assert.equal(endedSummary.durationMs, 125000);
    assert.equal(endedSummary.durationText, '2 min 5 s');
    assert.equal(endedSummary.turns, 1); // inferred from node.turn === 'p-1'
  });

  it('infers turns from node.turn safely without misparsing UUIDs, and supports link-only file touches', () => {
    const mockModel = {
      now: 65000,
      sessions: new Map([['codex:s2', { key: 'codex:s2', calls: new Map(), history: [{ call: 'x1', ok: false }, { call: 'x2', ok: true }, { call: 'x3', ok: true }], nodes: new Set() }]]),
      nodes: new Map(),
      links: new Map([
        ['l1', { kind: 'touch', session: 'codex:s2', from: 'a:codex:s2', to: 'r:codex:s2:file:a.ts', what: 'a.ts', op: 'write', t: 10000 }],
        ['l2', { kind: 'touch', session: 'codex:s2', from: 'a:codex:s2', to: 'r:codex:s2:file:a.ts', what: 'a.ts', op: 'read', t: 11000 }],
        ['l3', { kind: 'touch', session: 'codex:s2', from: 'a:codex:s2', to: 'r:codex:s2:file:b.ts', what: 'b.ts', op: 'read', t: 12000 }]
      ])
    };
    const node = { id: 'a:codex:s2', cls: 'agent', kind: 'codex', session: 's2', first: 5000, last: 65000, turn: 't-4', context: 50000 };
    const summary = summarizeSession(node, mockModel, null, null);
    assert.equal(summary.durationMs, 60000);
    assert.equal(summary.turns, 4);
    assert.equal(summary.calls, 3);
    assert.equal(summary.failedCalls, 1);
    assert.equal(summary.failureRate, 33);
    assert.equal(summary.context, 50000);
    assert.equal(summary.contextMax, null);
    assert.equal(summary.contextPeak, 50000);
    assert.equal(summary.contextRate, null);
    assert.deepEqual(summary.topFiles.map(f => [f.path, f.touches]), [['a.ts', 2], ['b.ts', 1]]);

    // UUID turn id does not become thousands of turns
    const uuidSummary = summarizeSession({ id: 'a:claude:u1', cls: 'agent', turn: 'a878a781-4e42-485a-81cc-578af20c3141' }, null, null, null);
    assert.equal(uuidSummary.turns, 1);

    // Content-only call deduplication across tools & commands
    const contentOnly = summarizeSession(
      { id: 'a:claude:c1', cls: 'agent' },
      null,
      null,
      {
        messages: [{ role: 'user', text: 'Run' }, { role: 'assistant', text: 'Ok' }],
        tools: [{ call: 'shared-1', tool: 'Bash' }, { call: 'tool-2', tool: 'Read', state: 'failed' }],
        commands: [{ call: 'shared-1', command: 'ls' }]
      }
    );
    assert.equal(contentOnly.turns, 1);
    assert.equal(contentOnly.calls, 2);
    assert.equal(contentOnly.failedCalls, 1);
    assert.equal(contentOnly.failureRate, 50);
  });

  it('handles partial, empty, zero-call, and null inputs safely without NaN or exceptions', () => {
    for (const input of [null, undefined, {}, { id: 'a:claude:empty', cls: 'agent' }]) {
      const res = summarizeSession(input, null, null, null);
      assert.equal(res.durationMs, null);
      assert.equal(res.durationText, '');
      assert.equal(res.turns, 0);
      assert.equal(res.calls, 0);
      assert.equal(res.failedCalls, 0);
      assert.equal(res.failureRate, 0);
      assert.equal(res.subagents, 0);
      assert.equal(res.context, null);
      assert.equal(res.contextMax, null);
      assert.equal(res.contextPeak, null);
      assert.equal(res.contextRate, null);
      assert.deepEqual(res.topFiles, []);
    }

    // Clock skew and invalid numbers
    const skewed = summarizeSession(
      { id: 'a:claude:skew', cls: 'agent', started: 50000, ended: 10000, calls: 0, failed: 0 },
      {},
      { context: -10, contextMax: NaN, turns: 0 },
      { messages: [], commands: [], tools: [] }
    );
    assert.equal(skewed.durationMs, 0);
    assert.equal(skewed.failureRate, 0);
    assert.equal(skewed.context, null);
    assert.equal(skewed.contextMax, null);
  });
});

describe('clashTimeline unit tests', () => {
  it('orders multi-writer events chronologically across shared files and isolates workspaces and readers', () => {
    const t0 = 1700000000000;
    const model = M.create();
    const ev = (agent, session, ws, t, rest) => ({ v: 1, t, agent, session, ws, grade: 'exact', src: 'hook:PreToolUse', ...rest });

    model.apply(ev('claude', 's1', 'ws1', t0, { ev: 'session.start', root: { name: 'shop' }, title: 'Fix checkout' }));
    model.apply(ev('codex', 's2', 'ws1', t0 + 1000, { ev: 'session.start', root: { name: 'shop' }, title: 'Add tests' }));
    model.apply(ev('grok', 's3', 'ws1', t0 + 2000, { ev: 'session.start', root: { name: 'shop' }, title: 'Inspect docs' }));
    model.apply(ev('claude', 's4', 'ws2', t0 + 3000, { ev: 'session.start', root: { name: 'other' }, title: 'Other repo' }));

    // t0 + 10_000: claude s1 writes src/shared.js
    model.apply(ev('claude', 's1', 'ws1', t0 + 10000, { ev: 'tool.start', call: 'c1', tool: 'Edit', class: 'edit' }));
    model.apply(ev('claude', 's1', 'ws1', t0 + 10100, { ev: 'resource.touch', call: 'c1', kind: 'file', op: 'write', path: 'src/shared.js' }));
    model.apply(ev('claude', 's1', 'ws1', t0 + 10500, { ev: 'tool.end', call: 'c1', tool: 'Edit', ok: true }));

    // t0 + 15_000: grok s3 ONLY READS src/shared.js (must not appear as a clash writer)
    model.apply(ev('grok', 's3', 'ws1', t0 + 15000, { ev: 'tool.start', call: 'g1', tool: 'read_file', class: 'read' }));
    model.apply(ev('grok', 's3', 'ws1', t0 + 15100, { ev: 'resource.touch', call: 'g1', kind: 'file', op: 'read', path: 'src/shared.js' }));
    model.apply(ev('grok', 's3', 'ws1', t0 + 15200, { ev: 'tool.end', call: 'g1', tool: 'read_file', ok: true }));

    // t0 + 20_000: codex s2 writes src/shared.js
    model.apply(ev('codex', 's2', 'ws1', t0 + 20000, { ev: 'tool.start', call: 'k1', tool: 'apply_patch', class: 'edit' }));
    model.apply(ev('codex', 's2', 'ws1', t0 + 20100, { ev: 'resource.touch', call: 'k1', kind: 'file', op: 'write', path: 'src/shared.js' }));
    model.apply(ev('codex', 's2', 'ws1', t0 + 20500, { ev: 'tool.end', call: 'k1', tool: 'apply_patch', ok: true }));

    // t0 + 25_000: claude s4 in ws2 writes src/shared.js (different workspace — isolated)
    model.apply(ev('claude', 's4', 'ws2', t0 + 25000, { ev: 'tool.start', call: 'o1', tool: 'Write', class: 'edit' }));
    model.apply(ev('claude', 's4', 'ws2', t0 + 25100, { ev: 'resource.touch', call: 'o1', kind: 'file', op: 'write', path: 'src/shared.js' }));
    model.apply(ev('claude', 's4', 'ws2', t0 + 25500, { ev: 'tool.end', call: 'o1', tool: 'Write', ok: true }));

    // t0 + 30_000: claude s1 writes src/shared.js again (still open link to verify deduplication)
    model.apply(ev('claude', 's1', 'ws1', t0 + 30000, { ev: 'tool.start', call: 'c2', tool: 'Write', class: 'edit' }));
    model.apply(ev('claude', 's1', 'ws1', t0 + 30100, { ev: 'resource.touch', call: 'c2', kind: 'file', op: 'write', path: 'src/shared.js' }));

    const fileA = model.nodes.get('r:claude:s1:file:src/shared.js');
    const fileB = model.nodes.get('r:codex:s2:file:src/shared.js');
    const fileOther = model.nodes.get('r:claude:s4:file:src/shared.js');

    const timelineA = clashTimeline(fileA, model);
    assert.equal(timelineA.length, 3, 'open link is deduplicated with access history');
    assert.deepEqual(
      timelineA.map(e => [e.sessionKey, e.agentId, e.label, e.providerName, e.op, e.tool, e.at]),
      [
        ['claude:s1', 'a:claude:s1', 'Fix checkout', 'Claude', 'write', 'Edit', t0 + 10100],
        ['codex:s2', 'a:codex:s2', 'Add tests', 'Codex', 'write', 'apply_patch', t0 + 20100],
        ['claude:s1', 'a:claude:s1', 'Fix checkout', 'Claude', 'write', 'Write', t0 + 30100]
      ]
    );
    assert.deepEqual(clashTimeline(fileB, model), timelineA, 'symmetric view from second writer');
    assert.deepEqual(clashTimeline(fileOther, model), [], 'single-writer file in ws2 has no clash');
  });

  it('supports synthetic model.clashes and model.links writers, and guards non-files / bare outside files', () => {
    const fileNode = { id: 'r:claude:s1:file:app.js', cls: 'resource', kind: 'file', file: true, group: 'app.js', label: 'app.js', owner: 'claude:s1' };
    const linkModel = {
      nodes: new Map([
        ['a:claude:s1', { id: 'a:claude:s1', cls: 'agent', kind: 'claude', title: 'Alpha' }],
        ['a:gemini:s2', { id: 'a:gemini:s2', cls: 'agent', kind: 'gemini', title: 'Beta' }],
        [fileNode.id, fileNode]
      ]),
      sessions: new Map([
        ['claude:s1', { key: 'claude:s1', kind: 'claude', agentId: 'a:claude:s1' }],
        ['gemini:s2', { key: 'gemini:s2', kind: 'gemini', agentId: 'a:gemini:s2' }]
      ]),
      links: new Map([
        ['k2', { to: fileNode.id, session: 'gemini:s2', op: 'edit', t: 2000, call: 'c2' }],
        ['k1', { to: fileNode.id, session: 'claude:s1', op: 'write', t: 1000, call: 'c1' }]
      ]),
      clashes: [
        { fileId: fileNode.id, session: 'claude:s1', op: 'write', t: 3000, call: 'c3' }
      ]
    };
    const timeline = clashTimeline(fileNode, linkModel);
    assert.deepEqual(
      timeline.map(e => [e.sessionKey, e.providerName, e.op, e.at]),
      [
        ['claude:s1', 'Claude', 'write', 1000],
        ['gemini:s2', 'Gemini', 'edit', 2000],
        ['claude:s1', 'Claude', 'write', 3000]
      ]
    );

    // Bare outside file (without whole path) must not falsely clash with another bare file of the same name
    const bareModel = M.create();
    bareModel.apply({ v: 1, t: 1000, agent: 'claude', session: 's1', ev: 'resource.touch', kind: 'file', op: 'write', path: { outside: true, name: 'notes.txt' }, grade: 'exact', src: 'hook:PreToolUse' });
    bareModel.apply({ v: 1, t: 2000, agent: 'codex', session: 's2', ev: 'resource.touch', kind: 'file', op: 'write', path: { outside: true, name: 'notes.txt' }, grade: 'exact', src: 'hook:PreToolUse' });
    const bareNode = bareModel.nodes.get('r:claude:s1:outside:(outside the workspace)/notes.txt');
    assert.deepEqual(clashTimeline(bareNode, bareModel), []);

    // Non-file and null inputs
    assert.deepEqual(clashTimeline(null, linkModel), []);
    assert.deepEqual(clashTimeline(fileNode, null), []);
    assert.deepEqual(clashTimeline({ id: 'a:claude:s1', cls: 'agent' }, linkModel), []);
    assert.deepEqual(clashTimeline({ id: 'r:claude:s1:file:src/', cls: 'resource', kind: 'file', group: 'src/' }, linkModel), []);
  });
});

describe('DOM rendering and graceful partial/empty states', () => {
  it('renders .inspector-summary on agents without adding buttons/inputs or displacing tabs', () => {
    const t0 = 1700000000000;
    const model = M.create();
    const ev = (t, rest) => ({ v: 1, t, agent: 'claude', session: 'dom-1', ws: 'ws1', grade: 'exact', src: 'hook:PreToolUse', ...rest });
    model.apply(ev(t0, { ev: 'session.start', root: { name: 'app' }, title: 'DOM Summary Check', context: 140000, contextMax: 200000 }));
    model.apply(ev(t0 + 1000, { ev: 'turn.start', turn: 'p-1' }));
    model.apply(ev(t0 + 2000, { ev: 'tool.start', call: 'c1', tool: 'Edit', class: 'edit' }));
    model.apply(ev(t0 + 2100, { ev: 'resource.touch', call: 'c1', kind: 'file', op: 'write', path: 'src/index.js' }));
    model.apply(ev(t0 + 2500, { ev: 'tool.end', call: 'c1', tool: 'Edit', ok: false, ms: 400 }));
    model.apply(ev(t0 + 3000, { ev: 'subagent.start', sub: 'sub-a', type: 'Explore' }));

    const m = mountInspector(model);
    m.state.selected = 'a:claude:dom-1';
    m.api.renderInspector();

    const summary = m.inspector.querySelector('.inspector-summary');
    assert.ok(summary, '.inspector-summary is rendered inside #inspector');
    assert.equal(m.inspector.querySelectorAll('input').length, 0, 'zero <input> elements');
    assert.deepEqual(
      m.inspector.querySelectorAll('button').map(b => b.textContent),
      ['Conversation', 'Terminal', 'Tool activity'],
      'tabs are intact with no extra buttons in summary'
    );

    const statOf = name => summary.querySelectorAll('.summary-item').find(el => el.dataset.stat === name)?.querySelector('.summary-value')?.textContent;
    assert.equal(statOf('duration'), '3.0 s');
    assert.equal(statOf('turns'), '1');
    assert.equal(statOf('calls'), '1');
    assert.equal(statOf('failed'), '1 (100%)');
    assert.equal(statOf('subagents'), '1');
    assert.equal(statOf('context'), '140k / 200k (70%)');
    assert.match(summary.querySelector('.summary-files').textContent, /index\.js.*×1/);

    // Preserves .activity-session identity and remembers contextPeak after compaction
    const readoutNode = m.inspector.querySelector('.activity-session');
    model.apply(ev(t0 + 10000, { ev: 'session.info', context: 45000, contextMax: 200000 }));
    m.api.renderInspector();
    assert.equal(m.inspector.querySelector('.activity-session'), readoutNode, '.activity-session node identity preserved');
    assert.equal(m.inspector.querySelector('.inspector-summary').querySelectorAll('.summary-item').find(el => el.dataset.stat === 'context').querySelector('.summary-value').textContent,
      '45k / 200k (23%) · peak 140k');

    // Partial/empty agent with no facts/content renders gracefully without NaN or undefined
    const sparse = M.create();
    sparse.apply({ v: 1, t: t0, agent: 'codex', session: 'sparse-1', ev: 'session.start', grade: 'derived', src: 'process' });
    const ms = mountInspector(sparse);
    ms.state.selected = 'a:codex:sparse-1';
    ms.api.renderInspector();
    const sparseSummary = ms.inspector.querySelector('.inspector-summary');
    assert.ok(sparseSummary);
    assert.doesNotMatch(sparseSummary.textContent, /NaN|undefined|null/);
    assert.equal(sparseSummary.querySelectorAll('.summary-item').find(el => el.dataset.stat === 'context').querySelector('.summary-value').textContent, '—');
    assert.equal(sparseSummary.querySelectorAll('.summary-item').find(el => el.dataset.stat === 'calls').querySelector('.summary-value').textContent, '0');
    assert.equal(sparseSummary.querySelector('.summary-files'), null);
  });

  it('renders .clash-timeline on clashing files with one-click session jump and omits it on single-writer files', () => {
    const t0 = 1700000000000;
    const model = M.create();
    const ev = (agent, session, ws, t, rest) => ({ v: 1, t, agent, session, ws, grade: 'exact', src: 'hook:PreToolUse', ...rest });
    model.apply(ev('claude', 'c1', 'ws1', t0, { ev: 'session.start', root: { name: 'repo' }, title: 'Writer One' }));
    model.apply(ev('codex', 'x2', 'ws1', t0 + 100, { ev: 'session.start', root: { name: 'repo' }, title: 'Writer Two' }));
    model.apply(ev('claude', 'c1', 'ws1', t0 + 1000, { ev: 'resource.touch', kind: 'file', op: 'write', path: 'shared.ts' }));
    model.apply(ev('codex', 'x2', 'ws1', t0 + 2000, { ev: 'resource.touch', kind: 'file', op: 'write', path: 'shared.ts' }));
    model.apply(ev('claude', 'c1', 'ws1', t0 + 3000, { ev: 'resource.touch', kind: 'file', op: 'write', path: 'solo.ts' }));

    const m = mountInspector(model);
    m.view.isolated = 0; // simulate isolated column 0 before jumping to column 1

    // Single-writer file has NO .clash-timeline
    m.state.selected = 'r:claude:c1:file:solo.ts';
    m.api.renderInspector();
    assert.equal(m.inspector.querySelector('.clash-timeline'), null);

    // Clashing file shows chronological writers and jumps on click
    m.state.selected = 'r:claude:c1:file:shared.ts';
    m.api.renderInspector();
    const timeline = m.inspector.querySelector('.clash-timeline');
    assert.ok(timeline);
    assert.equal(m.inspector.querySelectorAll('input').length, 0);
    const jumps = timeline.querySelectorAll('.clash-jump');
    assert.equal(jumps.length, 2);
    assert.match(jumps[0].textContent, /Claude · Writer One/);
    assert.match(jumps[1].textContent, /Codex · Writer Two/);
    assert.equal(jumps[0].querySelectorAll('time.stamp').length, 1);

    jumps[1].click();
    assert.deepEqual(m.isolatedCalls, [false], 'releases isolate when jumping to a writer in another column');
    assert.deepEqual(m.selections, [['a:codex:x2', 'scene']]);
    assert.equal(m.state.selected, 'a:codex:x2');
  });
});

describe('inspector summary & clash timeline in a headless browser', () => {
  let h;
  before(async () => { if (!skip) h = await Harness.start(browser.path); });
  after(async () => { if (h) await h.close(); });

  it('renders agent summary and file clash timeline with one-click jump, zero inputs, and zero CSP violations', T, async () => {
    await h.open({ width: 1280, height: 720 });
    const t0 = Date.now() - 90000;
    const model = M.create();
    const ev = (agent, session, t, rest) => ({ v: 1, t, agent, session, ws: 'ws1', grade: 'exact', src: 'hook:PreToolUse', ...rest });

    model.apply(ev('claude', 'br-c1', t0, { ev: 'session.start', root: { name: 'demo' }, space: 'Demo', title: 'Primary Agent', context: 60000, contextMax: 200000 }));
    model.apply(ev('codex', 'br-x2', t0 + 1000, { ev: 'session.start', root: { name: 'demo' }, space: 'Demo', title: 'Secondary Agent' }));
    model.apply(ev('claude', 'br-c1', t0 + 2000, { ev: 'turn.start', turn: 'p-1' }));
    model.apply(ev('claude', 'br-c1', t0 + 3000, { ev: 'tool.start', call: 'call-1', tool: 'Edit', class: 'edit' }));
    model.apply(ev('claude', 'br-c1', t0 + 3100, { ev: 'resource.touch', call: 'call-1', kind: 'file', op: 'write', path: 'src/clash.js' }));
    model.apply(ev('claude', 'br-c1', t0 + 3500, { ev: 'tool.end', call: 'call-1', tool: 'Edit', ok: true, ms: 500 }));
    model.apply(ev('claude', 'br-c1', t0 + 4000, { ev: 'tool.start', call: 'call-2', tool: 'Bash', class: 'execute' }));
    model.apply(ev('claude', 'br-c1', t0 + 4500, { ev: 'tool.end', call: 'call-2', tool: 'Bash', ok: false, ms: 500, error: 'tool_error' }));
    model.apply(ev('claude', 'br-c1', t0 + 5000, { ev: 'subagent.start', sub: 'br-sub-1', type: 'Reviewer' }));
    model.apply(ev('codex', 'br-x2', t0 + 6000, { ev: 'tool.start', call: 'k-1', tool: 'apply_patch', class: 'edit' }));
    model.apply(ev('codex', 'br-x2', t0 + 6100, { ev: 'resource.touch', call: 'k-1', kind: 'file', op: 'write', path: 'src/clash.js' }));
    model.apply(ev('codex', 'br-x2', t0 + 6500, { ev: 'tool.end', call: 'k-1', tool: 'apply_patch', ok: true, ms: 500 }));

    await h.deliver({ v: 1, type: 'records', scope: 'all', records: [{ ctl: 'snapshot', state: model.serialize() }] });
    await sleep(300);

    await h.eval("Monitor3D.select('a:claude:br-c1', 'scene')");
    await sleep(200);
    const agentCheck = await h.eval(`(() => {
      const box = document.getElementById('inspector');
      const summary = box.querySelector('.inspector-summary');
      const stats = Object.fromEntries([...summary.querySelectorAll('.summary-item')].map(el => [el.dataset.stat, el.querySelector('.summary-value').textContent]));
      return {
        hasSummary: !!summary,
        stats,
        files: [...summary.querySelectorAll('.summary-file')].map(el => el.textContent),
        buttons: [...box.querySelectorAll('button')].map(b => b.textContent),
        inputs: document.querySelectorAll('input:not([type=color]):not(#find-input), select, textarea, form, [contenteditable]').length,
        thinkingAfter: document.getElementById('thinking').previousElementSibling?.id,
        thinkingShown: !document.getElementById('thinking').hidden
      };
    })()`);

    assert.equal(agentCheck.hasSummary, true);
    assert.ok(agentCheck.stats.duration && agentCheck.stats.duration !== '—', 'duration is shown: ' + agentCheck.stats.duration);
    assert.equal(agentCheck.stats.turns, '1');
    assert.equal(agentCheck.stats.calls, '2');
    assert.equal(agentCheck.stats.failed, '1 (50%)');
    assert.equal(agentCheck.stats.subagents, '1');
    assert.equal(agentCheck.stats.context, '60k / 200k (30%)');
    assert.ok(agentCheck.files.some(f => f.includes('clash.js')), 'top files lists clash.js');
    assert.deepEqual(agentCheck.buttons, ['Focus in Entomatica', 'Conversation', 'Terminal', 'Tool activity']);
    assert.equal(agentCheck.inputs, 0);
    assert.equal(agentCheck.thinkingAfter, 'inspector');
    assert.equal(agentCheck.thinkingShown, true);

    // Delivering session-content updates Turns in .inspector-summary without displacing #thinking or tabs
    await h.deliver({
      v: 1, type: 'session-content', id: 'a:claude:br-c1', whole: true,
      messages: [
        { role: 'assistant', text: 'Updated.' },
        { role: 'user', text: 'Second turn.' },
        { role: 'assistant', text: 'Done.' },
        { role: 'user', text: 'First turn.' }
      ],
      commands: [], tools: []
    });
    await sleep(100);
    assert.equal(await h.eval("document.querySelector('#inspector [data-stat=\"turns\"] .summary-value').textContent"), '2');
    assert.equal(await h.eval("document.getElementById('thinking').previousElementSibling?.id"), 'inspector');

    // Selecting the clashing file shows the clash timeline in chronological order and one-click selects the second writer
    await h.eval("Monitor3D.select('r:claude:br-c1:file:src/clash.js', 'scene')");
    await sleep(200);
    const fileCheck = await h.eval(`(() => {
      const jumps = [...document.querySelectorAll('#inspector .clash-jump')];
      return jumps.map(b => ({
        target: b.dataset.sessionTarget,
        who: b.querySelector('.clash-who')?.textContent,
        op: b.querySelector('.clash-op')?.textContent,
        time: b.querySelector('time.stamp')?.dateTime || ''
      }));
    })()`);
    assert.equal(fileCheck.length, 2);
    assert.equal(fileCheck[0].target, 'a:claude:br-c1');
    assert.equal(fileCheck[1].target, 'a:codex:br-x2');
    assert.match(fileCheck[0].who, /Claude.*Primary Agent/);
    assert.match(fileCheck[1].who, /Codex.*Secondary Agent/);
    assert.ok(fileCheck[0].time && fileCheck[1].time && Date.parse(fileCheck[0].time) < Date.parse(fileCheck[1].time));

    await h.clearPosted();
    await h.eval("document.querySelectorAll('#inspector .clash-jump')[1].click()");
    await sleep(200);
    assert.equal(await h.eval('Monitor3D.state.selected'), 'a:codex:br-x2');
    const posted = await h.posted();
    assert.ok(posted.some(m => m.type === 'thinking' && m.target?.id === 'a:codex:br-x2'));
    assert.equal(posted.some(m => m.type === 'select'), false);

    assert.deepEqual(await h.eval('__m.csp'), []);
    assert.deepEqual(await h.eval('__m.errors'), []);
    assert.deepEqual(h.errors, []);
  });
});
