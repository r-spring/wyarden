'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const M = require('../media/model.js');
const L = require('../media/layout.js');
const Chips = require('../media/page-chips.js');
const FIXED = require('./fixtures/looks/scene.js');
const S = require('./fixtures/stream/streams.js');
const { findBrowser, Harness, sleep } = require('./page-harness.js');

describe('scene filters and pinned sessions (unit)', () => {
  it('returns the source model untouched when no filters or pins reorder anything', () => {
    const src = FIXED.model();
    const before = src.serialize();
    assert.equal(Chips.filterModel(src, null, null), src);
    assert.equal(Chips.filterModel(src, { status: 'all', providers: [], collapseSubagents: false }, []), src);
    assert.equal(Chips.filterModel(src, { status: 'all', providers: [], collapseSubagents: false }, ['codex:looks-codex-02']), src, 'already at col 0');
    assert.equal(src.serialize(), before);
  });

  it('filters by status active (busy/waiting) and attention (waiting/failed) without mutating source model', () => {
    const src = FIXED.model();
    const before = src.serialize();

    const active = Chips.filterModel(src, { status: 'active', providers: [], collapseSubagents: false }, []);
    assert.notEqual(active, src);
    assert.deepEqual([...active.sessions.keys()].sort(), ['claude:looks-claude-01', 'codex:looks-codex-02']);
    assert.deepEqual(active.columns, ['codex:looks-codex-02', 'claude:looks-claude-01']);
    assert.equal(active.nodes.has('a:grok:looks-grok-03'), false);
    assert.equal(active.nodes.has('t:grok:looks-grok-03:list_dir'), false);
    assert.equal(active.nodes.has('r:grok:looks-grok-03:file:docs/install.md'), false);
    assert.equal(active.nodes.has('a:antigravity:looks-antigravity-04'), false);
    assert.equal(active.nodes.has('a:gemini:looks-gemini-05'), false);
    // Clash arc between codex and claude remains because both sessions survived.
    assert.equal(active.arcs.size, 1);

    // Pure attention: waiting or failed calls. Add a healthy working session to ensure healthy working is excluded by attention.
    src.apply({ v: 1, t: FIXED.T0 + 20000, seq: 999, agent: 'gemini', session: 'healthy-work', ws: 'w1', grade: 'exact', src: 'hook:PreToolUse', ev: 'turn.start', turn: 't9' });
    const before2 = src.serialize();
    const attention = Chips.filterModel(src, { status: 'attention', providers: [], collapseSubagents: false }, []);
    assert.deepEqual([...attention.sessions.keys()].sort(), ['claude:looks-claude-01', 'codex:looks-codex-02']);
    assert.equal(attention.nodes.has('a:gemini:healthy-work'), false);
    assert.equal(src.serialize(), before2, 'source model stays completely unmutated');
    // Verify original FIXED model snapshot was never altered by first pass.
    assert.equal(FIXED.model().serialize(), before);
  });

  it('filters by provider, drops orphan MCP servers/arcs, and preserves shared resources', () => {
    const src = FIXED.model();
    const before = src.serialize();

    // Codex only: m:notes stays (with usedBy scoped to codex); m:browser (claude-only) and clash arc drop.
    const codexOnly = Chips.filterModel(src, { status: 'all', providers: ['codex'], collapseSubagents: false }, []);
    assert.deepEqual([...codexOnly.sessions.keys()], ['codex:looks-codex-02']);
    assert.equal(codexOnly.nodes.has('m:notes'), true);
    assert.deepEqual([...codexOnly.nodes.get('m:notes').usedBy], ['codex:looks-codex-02']);
    assert.equal(codexOnly.nodes.has('m:browser'), false);
    assert.equal(codexOnly.arcs.size, 0);
    for (const link of codexOnly.links.values()) assert.equal(link.session, 'codex:looks-codex-02');

    // Multiple providers: grok + gemini -> zero MCP servers survive.
    const two = Chips.filterModel(src, { status: 'all', providers: ['grok', 'gemini'], collapseSubagents: false }, []);
    assert.deepEqual([...two.sessions.keys()], ['grok:looks-grok-03', 'gemini:looks-gemini-05']);
    assert.equal(two.nodes.has('m:notes'), false);
    assert.equal(two.nodes.has('m:browser'), false);
    assert.equal(two.links.size, 0);
    assert.equal(src.serialize(), before);

    // Explicit shared resource node touched by both claude and codex: filtering out claude preserves the shared resource for codex.
    const shared = M.create();
    shared.apply({ v: 1, t: 1000, agent: 'claude', session: 's1', ws: 'w1', ev: 'session.start', grade: 'exact' });
    shared.apply({ v: 1, t: 1010, agent: 'codex', session: 's2', ws: 'w1', ev: 'session.start', grade: 'exact' });
    shared.apply({ v: 1, t: 1020, agent: 'claude', session: 's1', ws: 'w1', ev: 'tool.start', call: 'c1', tool: 'Read', grade: 'exact' });
    shared.apply({ v: 1, t: 1030, agent: 'codex', session: 's2', ws: 'w1', ev: 'tool.start', call: 'c2', tool: 'Read', grade: 'exact' });
    shared.apply({ v: 1, t: 1040, agent: 'claude', session: 's1', ws: 'w1', ev: 'resource.touch', call: 'c1', kind: 'file', op: 'read', path: 'shared.txt', grade: 'exact' });
    const sharedResId = 'r:claude:s1:file:shared.txt';
    const resNode = shared.nodes.get(sharedResId);
    resNode.usedBy = new Set(['claude:s1', 'codex:s2']);
    shared.links.set('["codex:s2","c2","shared"]', { id: '["codex:s2","c2","shared"]', kind: 'touch', from: 't:codex:s2:Read', to: sharedResId, call: 'c2', session: 'codex:s2', op: 'read', what: 'shared.txt', t: 1050 });
    const onlyCodex = Chips.filterModel(shared, { status: 'all', providers: ['codex'], collapseSubagents: false }, []);
    assert.equal(onlyCodex.nodes.has(sharedResId), true, 'shared resource survives when remaining session touches it');
    assert.equal(onlyCodex.nodes.get(sharedResId).col, 0, 'shared resource moves to surviving session column');
    assert.equal(onlyCodex.links.has('["codex:s2","c2","shared"]'), true);
    assert.equal(onlyCodex.links.has('["claude:s1","c1"]'), false);
    assert.equal(shared.nodes.get(sharedResId).col, 0);
    assert.equal(shared.nodes.get(sharedResId).owner, 'claude:s1');
  });

  it('collapses subagents (including folded stacks on agent floor) while keeping parent sessions and tools', () => {
    const src = M.create();
    src.apply({ v: 1, t: 1000, agent: 'claude', session: 'p1', ws: 'w1', ev: 'session.start', grade: 'exact' });
    // Fold one subagent into k:0:agent stack to verify both extended-array and folded subagents collapse cleanly.
    for (let i = 0; i < 9; i++) {
      src.apply({ v: 1, t: 1100 + i, agent: 'claude', session: 'p1', ws: 'w1', ev: 'subagent.start', sub: 'sub-' + i, type: 'Explore', grade: 'exact' });
    }
    src.fold(src.nodes.get('s:claude:p1:sub-8'));
    src.apply({ v: 1, t: 1200, agent: 'claude', session: 'p1', ws: 'w1', ev: 'tool.start', call: 'c-sub', tool: 'Grep', by: 'sub-0', grade: 'exact' });
    src.apply({ v: 1, t: 1210, agent: 'claude', session: 'p1', ws: 'w1', ev: 'tool.start', call: 'c-main', tool: 'Read', grade: 'exact' });
    const before = src.serialize();
    assert.ok(src.nodes.has('k:0:agent'), 'source has folded subagent stack');

    const collapsed = Chips.filterModel(src, { status: 'all', providers: [], collapseSubagents: true }, []);
    assert.equal([...collapsed.nodes.values()].some(n => n.cls === 'subagent'), false);
    assert.equal(collapsed.nodes.has('k:0:agent'), false, 'agent floor stack disappears when subagents collapse');
    assert.equal(collapsed.nodes.has('a:claude:p1'), true, 'parent agent remains visible');
    assert.equal(collapsed.nodes.has('t:claude:p1:Grep'), true);
    assert.equal(collapsed.nodes.has('t:claude:p1:Read'), true);
    assert.equal(collapsed.links.has('["claude:p1","c-sub"]'), false, 'link from collapsed subagent is removed');
    assert.equal(collapsed.links.has('["claude:p1","c-main"]'), true, 'link from parent agent remains');
    assert.equal(src.serialize(), before);
  });

  it('reorders pinned sessions first in column order without mutating the source model', () => {
    const src = FIXED.model();
    src.fold(src.nodes.get('t:claude:looks-claude-01:ToolSearch'));
    const before = src.serialize();
    const pinned = ['gemini:looks-gemini-05', 'grok:looks-grok-03'];

    const reordered = Chips.filterModel(src, { status: 'all', providers: [], collapseSubagents: false }, pinned);
    // Pinned sessions first in column order (grok was col 2, gemini was col 4), then codex (0), claude (1), antigravity (3).
    assert.deepEqual(reordered.columns, [
      'grok:looks-grok-03',
      'gemini:looks-gemini-05',
      'codex:looks-codex-02',
      'claude:looks-claude-01',
      'antigravity:looks-antigravity-04'
    ]);
    assert.deepEqual([...reordered.sessions.keys()], reordered.columns);
    assert.equal(reordered.nodes.get('a:grok:looks-grok-03').col, 0);
    assert.equal(reordered.nodes.get('a:gemini:looks-gemini-05').col, 1);
    assert.equal(reordered.nodes.get('a:codex:looks-codex-02').col, 2);
    assert.equal(reordered.nodes.get('a:claude:looks-claude-01').col, 3);
    assert.equal(reordered.nodes.get('t:claude:looks-claude-01:Bash').col, 3);
    // Folded tool stack k:1:tool moves cleanly to k:3:tool.
    assert.equal(reordered.nodes.has('k:3:tool'), true);
    assert.equal(reordered.nodes.has('k:1:tool'), false);
    assert.equal(reordered.cells.has('3|tool'), true);
    assert.equal(src.serialize(), before, 'source model columns/nodes/cells are unchanged');
  });
});

describe('scene filters UI (DOM stub)', () => {
  it('creates buttons only (zero inputs/selects) and toggles filters & pins cleanly', () => {
    function makeNode(tag, cls = '', text = '') {
      const attrs = new Map();
      const listeners = new Map();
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
        prepend(...kids) { node.replaceChildren(...kids, ...node.children); },
        insertBefore(k, ref) { k.parentElement = k.parentNode = node; const i = node.children.indexOf(ref); if (i >= 0) node.children.splice(i, 0, k); else node.children.push(k); },
        replaceChildren(...kids) { node.children = []; node.append(...kids); },
        remove() { if (node.parentElement) { const i = node.parentElement.children.indexOf(node); if (i >= 0) node.parentElement.children.splice(i, 1); node.parentElement = node.parentNode = null; } },
        classList: { contains: c => node.className.split(/\s+/).includes(c) },
        matches(sel) {
          if (sel === 'button[data-filter-status]') return node.tagName === 'BUTTON' && 'filterStatus' in node.dataset;
          if (sel === 'button[data-filter-provider]') return node.tagName === 'BUTTON' && 'filterProvider' in node.dataset;
          if (sel === 'button[data-filter-provider]:not([data-filter-provider="all"])') return node.tagName === 'BUTTON' && 'filterProvider' in node.dataset && node.dataset.filterProvider !== 'all';
          if (sel === 'button[data-filter-subagents]') return node.tagName === 'BUTTON' && 'filterSubagents' in node.dataset;
          if (sel === '.chip' || sel === '.chip-idle') return node.classList.contains(sel.slice(1));
          return false;
        },
        closest(sel) { let c = node; while (c) { if (c.matches(sel)) return c; c = c.parentElement; } return null; },
        querySelectorAll(sel) {
          const out = [];
          const walk = n => { for (const c of n.children) { if (c.matches(sel) || (sel === 'input, select, textarea, form' && ['INPUT', 'SELECT', 'TEXTAREA', 'FORM'].includes(c.tagName))) out.push(c); walk(c); } };
          walk(node);
          return out;
        },
        querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
        contains(t) { let c = t; while (c) { if (c === node) return true; c = c.parentElement; } return false; },
        focus() {}, getBoundingClientRect: () => ({ left: 0, top: 0, right: 500, bottom: 70, width: 60, height: 24 })
      };
      return node;
    }
    const scopes = makeNode('div', 'scopes');
    const chips = makeNode('div'); chips.id = 'chips';
    const body = makeNode('body');
    body.append(scopes);
    scopes.append(chips);
    const doc = { body, documentElement: body, createElement: tag => makeNode(tag), addEventListener() {}, activeElement: null };
    const win = { document: doc, innerWidth: 800, MonitorLayout: L, MonitorModel: M };
    win.window = win;
    const code = fs.readFileSync(path.join(__dirname, '..', 'media', 'page-chips.js'), 'utf8');
    vm.runInNewContext(code, win, { filename: 'page-chips.js' });

    const raw = FIXED.model();
    const state = { selected: 'a:grok:looks-grok-03', filters: { status: 'all', providers: [], collapseSubagents: false }, pinned: [], workspaces: null, scope: 'all', chipsSignature: '' };
    const filterCalls = [], pinCalls = [];
    const api = win.MonitorPageChips({
      el: (tag, cls, text) => makeNode(tag, cls, text),
      plural: (n, one, many) => n + ' ' + (n === 1 ? one : many),
      setText: (n, t) => { n.textContent = t; },
      state,
      feed: { post() {} },
      chips,
      ELSEWHERE: 'elsewhere',
      rawModel: raw,
      model: raw,
      select() {},
      setFilters(patch) { Object.assign(state.filters, patch); filterCalls.push(patch); api.renderFilters(); },
      resetFilters() { state.filters = { status: 'all', providers: [], collapseSubagents: false }; api.renderFilters(); },
      togglePin(key) { pinCalls.push(key); state.pinned.push(key); api.renderFilters(); }
    });
    api.renderFilters();

    assert.equal(body.querySelectorAll('input, select, textarea, form').length, 0, 'zero inputs/selects/forms created');
    const toggle = scopes.children.at(-1).children.find(c => c.id === 'filter-toggle');
    const pinBtn = scopes.children.at(-1).children.find(c => c.id === 'pin-selected');
    assert.ok(toggle && pinBtn);
    assert.equal(pinBtn.hidden, false);
    assert.equal(pinBtn.textContent, 'Pin');
    pinBtn.dispatch('click');
    assert.deepEqual(pinCalls, ['grok:looks-grok-03']);
    assert.equal(pinBtn.textContent, 'Pinned');

    toggle.dispatch('click');
    const panel = body.children.find(c => c.id === 'filter-panel');
    assert.equal(panel.hidden, false);
    assert.deepEqual(panel.querySelectorAll('.chip-idle').map(b => b.parentElement.dataset.selectSession).sort(),
      ['antigravity:looks-antigravity-04', 'gemini:looks-gemini-05']);
    const activeBtn = panel.querySelectorAll('button[data-filter-status]').find(b => b.dataset.filterStatus === 'active');
    activeBtn.parentElement.dispatch('click', { target: activeBtn });
    assert.deepEqual(JSON.parse(JSON.stringify(filterCalls)), [{ status: 'active' }]);
    assert.equal(toggle.children.find(c => c.className === 'filter-badge').textContent, '1');
    assert.equal(toggle.children.find(c => c.className === 'filter-badge').hidden, false);
  });
});

const browser = findBrowser();
const skip = browser.path ? false : 'NO BROWSER: ' + browser.why + '; the scene filter browser tests did not run';
if (skip) console.log(skip);
const T = { timeout: 60000, skip };

describe('scene filters and pinned sessions in headless browser', () => {
  let h;
  before(async () => { if (!skip) h = await Harness.start(browser.path); });
  after(async () => { if (h) await h.close(); });

  it('filters by status, provider, and subagents cleanly, keeps zero new inputs, and aligns Ctrl+F', T, async () => {
    await h.open({ width: 1100, height: 700 });
    for (const m of FIXED.around()) await h.deliver(m);
    await h.deliver(FIXED.message());
    await sleep(400);

    assert.equal(await h.eval("document.querySelectorAll('select, input:not([type=color]):not(#find-input), textarea, form, [contenteditable]').length"), 0);
    assert.equal(await h.eval('Monitor3D.model.sessions.size'), 5);

    // Open Filter popover
    await h.eval('document.getElementById("filter-toggle").click()');
    await sleep(100);
    assert.deepEqual(await h.eval("[document.getElementById('filter-toggle').getAttribute('aria-expanded'), document.getElementById('filter-panel').hidden, document.getElementById('filter-reset').hidden]"), ['true', false, true]);
    assert.equal(await h.eval("document.querySelectorAll('select, input:not([type=color]):not(#find-input), textarea, form, [contenteditable]').length"), 0);

    // Status: Active -> claude (working) + codex (needs)
    await h.eval('document.querySelector("#filter-panel button[data-filter-status=active]").click()');
    await sleep(250);
    assert.deepEqual(await h.eval('[...Monitor3D.model.sessions.keys()].sort()'), ['claude:looks-claude-01', 'codex:looks-codex-02']);
    assert.equal(await h.eval('Monitor3D.rawModel.sessions.size'), 5, 'rawModel stays untouched');
    assert.deepEqual(await h.eval("[document.querySelector('#filter-toggle .filter-badge').hidden, document.querySelector('#filter-toggle .filter-badge').textContent, document.getElementById('filter-reset').hidden]"), [false, '1', false]);

    // Status: Attention -> codex (needs) + claude (failed)
    await h.eval('document.querySelector("#filter-panel button[data-filter-status=attention]").click()');
    await sleep(250);
    assert.deepEqual(await h.eval('[...Monitor3D.model.sessions.keys()].sort()'), ['claude:looks-claude-01', 'codex:looks-codex-02']);

    // Add provider filter: Claude + Gemini -> combined with Attention leaves only Claude
    await h.eval('document.querySelector("#filter-panel button[data-filter-provider=claude]").click()');
    await h.eval('document.querySelector("#filter-panel button[data-filter-provider=gemini]").click()');
    await sleep(250);
    assert.deepEqual(await h.eval('[...Monitor3D.model.sessions.keys()]'), ['claude:looks-claude-01']);
    assert.equal(await h.eval("document.querySelector('#filter-toggle .filter-badge').textContent"), '3');

    // Ctrl+F only finds nodes in the filtered model (not hidden Grok/Gemini files)
    await h.eval('document.getElementById("scene").focus()');
    await h.key('f', 'KeyF', 70, 2);
    await sleep(100);
    await h.cdp.send('Input.insertText', { text: 'birds' });
    await sleep(100);
    assert.equal(await h.eval('document.querySelector("#find-list .none") !== null'), true, 'hidden session file not matched in find');
    await h.key('Escape', 'Escape', 27);

    // Zero-match filter shows clear filtered empty state and hides demo-offer
    await h.eval('document.getElementById("filter-toggle").click()');
    await h.eval('document.querySelector("#filter-panel button[data-filter-provider=claude]").click()'); // leaves only gemini + attention -> 0 matches
    await sleep(250);
    assert.equal(await h.eval('Monitor3D.model.sessions.size'), 0);
    assert.equal(await h.eval('document.getElementById("empty").textContent'), 'No sessions match the active filters.');
    assert.equal(await h.eval('document.getElementById("empty").hidden'), false);
    assert.equal(await h.eval('document.getElementById("demo-offer").hidden'), true);

    // Reset filters restores all 5 sessions
    await h.eval('document.getElementById("filter-reset").click()');
    await sleep(250);
    assert.equal(await h.eval('Monitor3D.model.sessions.size'), 5);
    assert.equal(await h.eval('document.getElementById("empty").hidden'), true);
    assert.deepEqual(await h.eval("[document.querySelector('#filter-toggle .filter-badge').hidden, document.getElementById('filter-reset').hidden]"), [true, true]);

    // Collapse subagents hides subagent nodes while keeping parent session & tools
    await h.eval('document.querySelector("#filter-panel button[data-filter-subagents=collapse]").click()');
    await sleep(250);
    assert.equal(await h.eval("[...Monitor3D.model.nodes.values()].filter(n => n.cls === 'subagent').length"), 0);
    assert.equal(await h.eval("[...Monitor3D.rawModel.nodes.values()].filter(n => n.cls === 'subagent').length"), 2);
    assert.equal(await h.eval('Monitor3D.model.nodes.has("a:claude:looks-claude-01")'), true);
    assert.equal(await h.eval("Monitor3D.view.hit.some(x => Monitor3D.model.nodes.get(x.id)?.cls === 'subagent')"), false);

    assert.deepEqual(h.errors, []);
    assert.deepEqual(await h.eval('__m.csp'), []);
  });

  it('pins sessions to the front columns and persists pinned sessions & filters across reload', T, async () => {
    await h.open({ width: 1100, height: 700 });
    for (const m of FIXED.around()) await h.deliver(m);
    await h.deliver(FIXED.message());
    await sleep(400);

    // Select Gemini agent (originally column 4)
    await h.eval('Monitor3D.select("a:gemini:looks-gemini-05", "scene")');
    await sleep(150);
    assert.deepEqual(await h.eval("(() => { const b = document.getElementById('pin-selected'); return { hidden: b.hidden, text: b.textContent, pressed: b.getAttribute('aria-pressed'), isPinBtn: b.classList.contains('pin-btn') }; })()"),
      { hidden: false, text: 'Pin', pressed: 'false', isPinBtn: true });

    await h.eval('document.getElementById("pin-selected").click()');
    await sleep(300);
    assert.deepEqual(await h.eval("(() => { const b = document.getElementById('pin-selected'); return { text: b.textContent, pressed: b.getAttribute('aria-pressed'), firstCol: Monitor3D.model.columns[0], rawCol4: Monitor3D.rawModel.columns[4], nodeCol: Monitor3D.model.nodes.get('a:gemini:looks-gemini-05').col }; })()"),
      { text: 'Pinned', pressed: 'true', firstCol: 'gemini:looks-gemini-05', rawCol4: 'gemini:looks-gemini-05', nodeCol: 0 });

    // Also enable Collapse subagents, then verify state persisted and survives full reload
    await h.eval('document.getElementById("filter-toggle").click()');
    await h.eval('document.querySelector("#filter-panel button[data-filter-subagents=collapse]").click()');
    await sleep(200);
    const saved = await h.eval('window.__states.at(-1)');
    assert.deepEqual(saved.pinned, ['gemini:looks-gemini-05']);
    assert.equal(saved.filters.collapseSubagents, true);

    await h.open({ width: 1100, height: 700, state: saved });
    for (const m of FIXED.around()) await h.deliver(m);
    await h.deliver(FIXED.message());
    await sleep(400);

    assert.equal(await h.eval('Monitor3D.model.columns[0]'), 'gemini:looks-gemini-05');
    assert.equal(await h.eval('Monitor3D.model.nodes.get("a:gemini:looks-gemini-05").col'), 0);
    assert.equal(await h.eval("[...Monitor3D.model.nodes.values()].filter(n => n.cls === 'subagent').length"), 0);
    assert.equal(await h.eval("document.querySelector('#filter-toggle .filter-badge').textContent"), '1');
    assert.equal(await h.eval('document.getElementById("pin-selected").textContent'), 'Pinned');
    assert.equal(await h.eval('document.getElementById("pin-selected").getAttribute("aria-pressed")'), 'true');

    // Unpin via the popover session row pin-btn
    await h.eval('document.getElementById("filter-toggle").click()');
    await sleep(100);
    await h.eval('document.querySelector("#filter-sessions button.pin-btn[data-pin-session=\'gemini:looks-gemini-05\']").click()');
    await sleep(250);
    assert.equal(await h.eval('Monitor3D.model.columns[4]'), 'gemini:looks-gemini-05');
    assert.equal(await h.eval('document.getElementById("pin-selected").textContent'), 'Pin');
    assert.deepEqual(h.errors, []);
  });

  for (const width of [560, 800]) {
    it('keeps bars single-line with zero wrapping or overflow at ' + width + ' x 600 (NEXUS and Elbow Room)', T, async () => {
      for (const theme of ['nexus', 'elbows']) {
        await h.open({ width, height: 600 });
        await h.deliver(S.workspaces({ extra: 5 }));
        await h.deliver(FIXED.message());
        if (theme === 'elbows') await h.eval('Monitor3D.chooseTheme("elbows")');
        await h.eval('Monitor3D.select("a:codex:looks-codex-02", "scene")');
        await h.eval('Monitor3D.setFilters({ status: "active" })');
        await sleep(300);

        const metrics = await h.eval(`(() => {
          const bar = document.querySelector('.bar').getBoundingClientRect();
          const scopes = document.querySelector('.scopes').getBoundingClientRect();
          const filterBtn = document.getElementById('filter-toggle');
          const pinBtn = document.getElementById('pin-selected');
          const lookL = document.querySelector('#look-name .look-label');
          const themeL = document.querySelector('#theme-name .look-label');
          const inputs = document.querySelectorAll('select, input:not([type=color]):not(#find-input), textarea, form, [contenteditable]').length;
          return {
            barH: bar.height, scopesH: scopes.height,
            filterRects: filterBtn.getClientRects().length, filterH: filterBtn.getBoundingClientRect().height,
            pinRects: pinBtn.getClientRects().length, pinH: pinBtn.getBoundingClientRect().height,
            lookCut: lookL.scrollWidth > lookL.clientWidth, themeCut: themeL.scrollWidth > themeL.clientWidth,
            scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight,
            inputs
          };
        })()`);
        assert.equal(metrics.inputs, 0, theme + ' at ' + width + ': zero new inputs');
        assert.ok(metrics.barH <= 40, theme + ' at ' + width + ': bar stays single-line (' + metrics.barH + 'px)');
        assert.equal(metrics.lookCut, false, theme + ' at ' + width + ': look name not cut');
        assert.equal(metrics.themeCut, false, theme + ' at ' + width + ': theme name not cut');
        assert.equal(metrics.filterRects, 1, theme + ' at ' + width + ': filter button single box');
        assert.equal(metrics.filterH, 26, theme + ' at ' + width + ': filter button matches 26px bar height');
        assert.equal(metrics.pinRects, 1, theme + ' at ' + width + ': pin button single box');
        assert.equal(metrics.pinH, 24, theme + ' at ' + width + ': pin button 24px tall');
        assert.ok(metrics.scrollW <= width && metrics.scrollH <= 600, theme + ' at ' + width + ': no overflow (' + metrics.scrollW + 'x' + metrics.scrollH + ')');

        // Open filter popover and ensure it stays within the viewport bounds
        await h.eval('document.getElementById("filter-toggle").click()');
        await sleep(100);
        const pop = await h.eval(`(() => { const r = document.getElementById('filter-panel').getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`);
        assert.ok(pop.left >= 0 && pop.top >= 0 && pop.right <= width && pop.bottom <= 600, theme + ' at ' + width + ': popover inside viewport ' + JSON.stringify(pop));
        assert.deepEqual(h.errors, []);
        assert.deepEqual(await h.eval('__m.csp'), []);
      }
    });
  }
});
