// The live page (media/page.html and its scripts) in a real headless browser: what it posts to the
// host, what it draws and when, the workspace chips, the status line, and that it keeps the
// mock-up's promises (no frame at rest, captions that never overlap, a frame under 8 ms at about
// 200 nodes). docs/monitor-3d/05-working-mockup.md section 8 is the contract under test.
//
// Needs Edge or Chrome (WYARDEN_BROWSER overrides the search). With none, every test is SKIPPED and
// says why; none passes without having run. Screenshots go to WYARDEN_PAGE_SHOTS when it is set,
// else to a temporary folder that is removed afterwards.
'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findBrowser, Harness, sleep } = require('./page-harness.js');
const S = require('./fixtures/stream/streams.js');
const M = require('../media/model.js');
const L = require('../media/layout.js');

const browser = findBrowser();
const skip = browser.path ? false : 'NO BROWSER: ' + browser.why + '; the page tests did not run';
if (skip) console.log(skip);
const T = { timeout: 90000, skip };
const K = S.KEYS;
const measured = {};

const text = selector => `(document.querySelector(${JSON.stringify(selector)}) || {}).textContent`;
const visible = selector => `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return !!e && !e.hidden && e.getClientRects().length > 0; })()`;
/** A node whose centre is on the canvas, not under an overlay, and that picking finds there. */
const findNode = test => `(() => {
  const v = Monitor3D.view, r = v.canvas.getBoundingClientRect(), m = Monitor3D.model;
  const h = v.hit.find(h => { const n = m.nodes.get(h.id); return n && (${test})(n) && h.x > 4 && h.y > 4 && h.x < v.width - 4 && h.y < v.height - 4 && document.elementFromPoint(r.left + h.x, r.top + h.y) === v.canvas && v.pick(h.x, h.y) === h.id; });
  return h ? { id: h.id, cls: m.nodes.get(h.id).cls, x: r.left + h.x, y: r.top + h.y } : null;
})()`;
const positions = `(() => { const out = {}; for (const h of Monitor3D.view.hit) out[h.id] = [h.x, h.y]; return out; })()`;
const overlapping = `(() => { const b = Monitor3D.view.labels; let n = 0; for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) if (b[i].x < b[j].x + b[j].w && b[j].x < b[i].x + b[i].w && b[i].y < b[j].y + b[j].h && b[j].y < b[i].y + b[i].h) n++; return n; })()`;
const median = list => { const s = list.slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
/* What the scene's own canvas fills: every text and every rectangle, recorded on the page's real 2D context. */
const RECORD = `(() => {
  const ctx = Monitor3D.view.ctx;
  window.__drawn = { texts: [], rects: [] };
  if (ctx.__recording) return true;
  ctx.__recording = true;
  const fillText = ctx.fillText, fillRect = ctx.fillRect;
  ctx.fillText = function (text, x, y) { window.__drawn.texts.push({ text: String(text), x, y }); return fillText.apply(this, arguments); };
  ctx.fillRect = function (x, y, w, h) { window.__drawn.rects.push({ x, y, w, h }); return fillRect.apply(this, arguments); };
  return true;
})()`;
const CLEAR = 'window.__drawn.texts.length = 0; window.__drawn.rects.length = 0; true';
/** A point on the canvas where no node is, for the pointer to go to. */
const EMPTY_POINT = `(() => {
  const v = Monitor3D.view, r = v.canvas.getBoundingClientRect();
  for (let y = 20; y < v.height - 20; y += 17) for (let x = 20; x < v.width - 20; x += 23)
    if (!v.pick(x, y) && !v.hit.some(h => Math.hypot(h.x - x, h.y - y) < 40) && document.elementFromPoint(r.left + x, r.top + y) === v.canvas) return { x: r.left + x, y: r.top + y };
  return null;
})()`;
const hexRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('the live page in a headless browser', () => {
  let h;
  before(async () => { if (!skip) h = await Harness.start(browser.path); });
  after(async () => {
    if (h) await h.close();
    if (!skip) console.log('MEASURED ' + JSON.stringify(Object.assign({ browser: path.basename(browser.path) }, measured)));
  });

  it('1. loads with no error and no policy violation, posts one "ready", and connects to Entomatica', T, async () => {
    await h.open();
    await sleep(300);
    assert.deepEqual(h.errors, []);
    assert.deepEqual(await h.eval('__m.csp'), []);
    assert.deepEqual(await h.eval('__m.errors'), []);
    assert.deepEqual(await h.posted(), [{ v: 1, type: 'ready' }]);
    assert.equal(await h.eval(text('#empty')), 'Connecting to Entomatica…');
    assert.equal(await h.eval(visible('#empty')), true);
    assert.equal(await h.eval('document.querySelectorAll("script:not([nonce])").length'), 0, 'every script carries the nonce');
    // The page markup itself: no inline script or style, no style or "on" attribute; every file comes from ../media/.
    const source = fs.readFileSync(path.join(__dirname, '..', 'ui', 'page.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    assert.doesNotMatch(source, /<style|\sstyle\s*=|\son[a-z]+\s*=/i);
    const tags = source.match(/<script\b[^>]*>/g) || [];
    assert.equal(tags.length, 29);          // 10 of the page, entomatica-host and the engine, looks.js, themes.js, and one for each of the 17 looks
    for (const tag of tags) assert.match(tag, /^<script src="\.\.\/media\/[a-z-]+\.js">$/);
    for (const tag of source.match(/<link\b[^>]*>/g) || []) assert.match(tag, /href="\.\.\/media\/[a-z-]+\.css"/);
    assert.match(source, /<meta http-equiv="Content-Security-Policy" content="default-src 'none';/);
  });

  it('each file in a folder has a separate selectable icon and edit history', T, async () => {
    await h.open();
    const scope = S.KEYS.shop, base = { v: 1, agent: 'claude', session: 'feed-fixture', ws: 'scope-fixture', grade: 'exact', src: 'hook:test' };
    let seq = 0;
    const event = fields => ({ ...base, ...fields, t: ++seq, seq });
    const initial = event({ ev: 'resource.touch', kind: 'file', path: 'src/before.js', op: 'read' });
    await h.deliver(S.snapshotRecords(scope, S.modelOf([initial]), seq));
    await sleep(250);
    const before = await h.eval(findNode("n => n.label === 'src/before.js'"));
    await h.click(before.x, before.y);
    const beforeRequest = (await h.posted()).findLast(m => m.type === 'file-history');
    assert.equal(beforeRequest.target, before.id);
    await h.deliver({ v: 1, type: 'file-history', request: beforeRequest.request, edits: [] });
    assert.match(await h.eval(text('#inspector')), /before\.js.*No edits were recorded/);
    const call = 'fixture-edit', tool = 'Edit';
    await h.deliver(S.eventRecords(scope, [
      event({ ev: 'tool.start', call, tool }),
      event({ ev: 'resource.touch', kind: 'file', op: 'write', path: 'src/after.js', call })
    ]));
    await sleep(250);
    assert.match(await h.eval(text('#inspector')), /before\.js.*No edits were recorded/);
    const after = await h.eval(findNode("n => n.label === 'src/after.js'"));
    assert.notEqual(after.id, before.id);
    await h.click(after.x, after.y);
    const afterRequest = (await h.posted()).findLast(m => m.type === 'file-history');
    assert.equal(afterRequest.target, after.id);
    const edit = { label: 'Edited', at: Date.parse('2026-12-01T04:05:06Z'), diff: '-old code\n+new code' };
    await h.deliver({ v: 1, type: 'file-history', request: afterRequest.request, edits: [edit] });
    assert.match(await h.eval(text('#inspector')), /after\.js.*-old code\s*\+new code/);
    assert.doesNotMatch(await h.eval(text('#inspector')), /Access feed|before\.js|fixture-edit|In progress/);
    assert.equal(await h.eval("document.querySelectorAll('#inspector select').length"), 0);
    assert.equal((await h.posted()).some(m => m.type === 'call-details' && m.target), false);
    await h.eval('window.firstEdit = document.querySelector("#inspector .file-history article"); true');
    await h.deliver(S.eventRecords(scope, [event({ ev: 'resource.touch', kind: 'file', op: 'write', path: 'src/after.js', call })]));
    await sleep(250);
    const next = (await h.posted()).findLast(m => m.type === 'file-history');
    assert.notEqual(next.request, afterRequest.request);
    const added = '+one new line\n'.repeat(500);
    await h.deliver({ v: 1, type: 'file-history', request: next.request, edits: [{ label: 'Added', diff: added }, edit] });
    const history = await h.eval(`(() => {
      const [fresh, older] = document.querySelectorAll('#inspector .file-history article');
      return { kept: older === window.firstEdit, spans: fresh.querySelectorAll('.added').length, text: fresh.querySelector('.activity-diff').textContent };
    })()`);
    assert.deepEqual(history, { kept: true, spans: 1, text: added });
  });

  it('a file outside the workspace is one node for each whole path, with its edit history; one kept by name alone says so', T, async () => {
    await h.open();
    const scope = S.KEYS.shop, base = { v: 1, agent: 'claude', session: 'feed-fixture', ws: 'scope-fixture', grade: 'exact', src: 'hook:test' };
    let seq = 0;
    const event = fields => ({ ...base, ...fields, t: ++seq, seq });
    const touch = path => event({ ev: 'resource.touch', kind: 'file', op: 'write', path });
    await h.deliver(S.snapshotRecords(scope, S.modelOf([touch({ outside: true, name: 'notes.txt', path: '~/one/notes.txt' }),
      touch({ outside: true, name: 'notes.txt', path: '~/two/notes.txt' }), touch({ outside: true, name: 'bare.txt' })]), seq));
    await sleep(250);
    const one = await h.eval(findNode("n => n.label === '~/one/notes.txt'")), two = await h.eval(findNode("n => n.label === '~/two/notes.txt'"));
    assert.notEqual(one.id, two.id, 'two files with one name are two nodes');
    await h.click(one.x, one.y);
    const request = (await h.posted()).findLast(m => m.type === 'file-history');
    assert.equal(request.target, one.id);
    await h.deliver({ v: 1, type: 'file-history', request: request.request, edits: [{ label: 'Edited', at: Date.parse('2026-12-01T04:05:06Z'), diff: '-old code\n+new code' }] });
    assert.match(await h.eval(text('#inspector')), /~\/one\/notes\.txt.*-old code\s*\+new code/);
    const bare = await h.eval(findNode("n => n.label === 'bare.txt (outside the workspace)'"));
    await h.click(bare.x, bare.y);
    assert.equal((await h.posted()).findLast(m => m.type === 'file-history').target, null);
    assert.match(await h.eval(text('#inspector')), /Only its name was recorded/);
  });

  it('coalesces live bursts and keeps unchanged inspector DOM across updates', T, async () => {
    const model = M.create(), base = { v: 1, agent: 'claude', session: 'busy', ws: 'w1', grade: 'exact', src: 'hook:PreToolUse' };
    model.apply({ ...base, t: 1000, ev: 'session.start', session: 'reading' });
    model.apply({ ...base, t: 1001, ev: 'session.start' });
    model.apply({ ...base, t: 1002, ev: 'tool.start', call: 'edit', tool: 'Edit', class: 'edit' });
    const touch = { ...base, ev: 'resource.touch', call: 'edit', kind: 'file', op: 'write' };
    for (let i = 0; i < 32; i++) model.apply({ ...touch, t: 1010 + i, path: 'src/' + i + '.js' });
    await h.open();
    await h.deliver(S.snapshotRecords('all', model));
    const result = await h.eval(`(async () => {
      const { feed, view, rawModel, select } = Monitor3D, id = 'a:claude:reading';
      const settle = () => new Promise(resolve => {
        const next = () => view.redraw.reasons.size ? requestAnimationFrame(next) : resolve();
        requestAnimationFrame(next);
      });
      view.setMotion(false);
      select(id, 'scene');
      const messages = Array.from({ length: 25 }, (_, i) => ({ role: 'assistant', text: 'Reply ' + i, at: 1000 + i }));
      const content = { v: 1, type: 'session-content', id, messages, commands: [], tools: [], whole: true };
      feed.handle(content);
      await settle();
      const inspector = document.getElementById('inspector'), head = inspector.firstChild, card = inspector.querySelector('article');
      let projections = 0, created = 0, shown = view.model;
      const create = document.createElement;
      document.createElement = function(...args) { created++; return create.apply(this, args); };
      Object.defineProperty(view, 'model', { configurable: true, get: () => shown, set: m => { shown = m; projections++; } });
      const before = rawModel.counts.events, frames = view.redraw.frames, start = performance.now();
      for (let i = 0; i < 120; i++) feed.handle({ v: 1, type: 'records', scope: 'all',
        records: [{ ...${JSON.stringify(touch)}, t: 2000 + i, path: 'src/' + (i % 32) + '.js' }] });
      const ingestMs = performance.now() - start;
      await settle();
      const burst = { events: rawModel.counts.events - before, projections, frames: view.redraw.frames - frames,
        headKept: inspector.firstChild === head, created, ingestMs, grouped: shown !== rawModel };
      delete view.model; view.model = shown;
      created = 0;
      for (let i = 0; i < 10; i++) feed.handle(structuredClone(content));
      await settle();
      const repeated = { created, cardKept: card !== null && card.isConnected };
      const extra = { role: 'user', text: 'New prompt' };
      feed.handle({ ...content, messages: [extra, ...messages] });
      await settle();
      delete document.createElement;
      return { burst, repeated, updated: inspector.textContent.includes(extra.text), previousKept: !!card?.isConnected, errors: feed.errors };
    })()`);
    measured.liveBurst = result;
    assert.equal(result.errors, 0);
    assert.equal(result.burst.events, 120);
    assert.equal(result.burst.grouped, true);
    assert.equal(result.burst.projections, 1);
    assert.equal(result.burst.frames, 1);
    assert.equal(result.burst.headKept, true);
    assert.deepEqual(result.repeated, { created: 0, cardKept: true });
    assert.equal(result.updated && result.previousKept, true);
  });

  it('the earlier part of a session is read when asked for: its conversation, and the tool call before the oldest one shown', T, async () => {
    await h.open();
    await h.deliver(S.scene({ agents: 4 }).message);
    await sleep(500);
    const id = await h.eval("[...Monitor3D.model.nodes.values()].find(n => n.cls === 'agent' && n.kind === 'claude').id");
    await h.eval(`Monitor3D.select(${JSON.stringify(id)}, 'scene')`);
    await h.deliver({ v: 1, type: 'session-content', id, whole: false, start: 4096, more: true, commands: [],
      messages: [{ role: 'assistant', text: 'The newest invented reply.' }], tools: [{ call: 'toolu_new', tool: 'Read', title: 'new.txt' }] });
    const control = key => `document.querySelector('#inspector [data-inspector-control="${key}"]')`;
    const asked = async () => (await h.posted()).filter(m => m.type === 'session-older');
    assert.equal(await h.eval(control('show-older') + '.textContent'), 'Load earlier messages');
    assert.doesNotMatch(await h.eval(text('#inspector')), /most recent part/);
    await h.clearPosted();
    await h.eval(control('show-older') + '.click()');
    assert.deepEqual(await asked(), [{ v: 1, type: 'session-older' }], 'the page names nothing: it is the session being watched');
    assert.match(await h.eval(text('#inspector')), /Reading the session record/);
    await h.deliver({ v: 1, type: 'session-older', id, more: true, commands: [], messages: [{ role: 'user', text: 'An earlier invented request.' }],
      tools: [{ call: 'toolu_old', tool: 'Read', title: 'old.txt' }] });
    assert.match(await h.eval(text('#inspector')), /The newest invented reply\.[\s\S]*An earlier invented request\./);

    // Tool activity: past the oldest call that is loaded, "Earlier" reads the part before it, then steps on to its newest call.
    await h.eval(control('tools') + '.click()');
    for (let i = 0; i < 80 && await h.eval(control('earlier') + '.textContent') !== 'Load earlier'; i++) await h.eval(control('earlier') + '.click()');
    assert.equal(await h.eval(control('earlier') + '.textContent'), 'Load earlier');
    assert.equal((await h.posted()).findLast(m => m.type === 'call-details').call, 'toolu_old');
    await h.clearPosted();
    await h.eval(control('earlier') + '.click()');
    assert.equal((await asked()).length, 1);
    await h.deliver({ v: 1, type: 'session-older', id, more: false, commands: [], messages: [], tools: [{ call: 'toolu_oldest', tool: 'Read', title: 'oldest.txt' }] });
    assert.equal((await h.posted()).findLast(m => m.type === 'call-details').call, 'toolu_oldest');
    assert.equal(await h.eval(control('earlier') + '.textContent'), 'Earlier');
    assert.equal(await h.eval(control('earlier') + '.disabled'), true, 'the start of the record');
    assert.deepEqual(h.errors, []);
  });

  it('2. a snapshot of 4 agents is drawn, then 0 frames and 0 animation frames in 3 s at rest', T, async () => {
    await h.open();
    const scene = S.scene({ agents: 4 });
    await h.deliver(scene.message);
    await sleep(800);
    assert.equal(await h.eval('Monitor3D.model.sessions.size'), 4);
    assert.ok(await h.eval('Monitor3D.view.stats.nodes') >= 20, 'nodes are drawn');
    assert.equal(await h.eval(visible('#empty')), false);
    const a = await h.counters(); await sleep(3000); const b = await h.counters();
    measured.atRest = { seconds: 3, frames: b[0] - a[0], animationFrames: b[1] - a[1], strokes: b[2] - a[2] };
    assert.equal(b[0] - a[0], 0, 'frames drawn at rest');
    assert.equal(b[1] - a[1], 0, 'animation frames asked for at rest');
    assert.deepEqual(h.errors, []);
  });

  it('3. one event draws at most 2 frames (an ended call: one more for its trace), and frames stop within 1 s', T, async () => {
    await h.open();
    const scene = S.scene({ agents: 4 });
    await h.deliver(scene.message);
    await sleep(800);
    const agent = [...scene.model.sessions.values()][0];
    const base = { v: 1, agent: 'claude', session: agent.session, grade: 'exact' };
    let t = scene.model.now + 1000, seq = scene.stream.lastSeq();
    const start = { ...base, t, seq: ++seq, ev: 'tool.start', src: 'hook:PreToolUse', call: 'call_page_test_1', tool: 'Read', class: 'read' };
    let a = await h.counters();
    await h.deliver(S.eventRecords(scene.scope, [start]));
    await sleep(1000);
    let b = await h.counters();
    const startFrames = b[0] - a[0];
    await sleep(1000);
    let c = await h.counters();
    assert.ok(startFrames >= 1 && startFrames <= 2, 'frames for a call that starts: ' + startFrames);
    assert.equal(c[0] - b[0], 0, 'no frame in the second after');
    assert.equal(await h.eval(`Monitor3D.model.links.has(${JSON.stringify(JSON.stringify([agent.key, 'call_page_test_1']))})`), true);

    const end = { ...base, t: t + 120, seq: ++seq, ev: 'tool.end', src: 'hook:PostToolUse', call: 'call_page_test_1', tool: 'Read', ok: true, ms: 120, msGrade: 'exact' };
    a = await h.counters();
    await h.deliver(S.eventRecords(scene.scope, [end]));
    await sleep(1200);
    b = await h.counters();
    const endFrames = b[0] - a[0];
    await sleep(1000);
    c = await h.counters();
    assert.ok(endFrames >= 1 && endFrames <= 3, 'frames for a call that ends (2 and its 600 ms trace): ' + endFrames);
    assert.equal(c[0] - b[0], 0, 'no frame in the second after');
    assert.equal(c[1] - b[1], 0, 'no animation frame asked for in the second after');
    measured.perEvent = { callStart: startFrames, callEnd: endFrames };
  });

  it('4. a drop removes that session\'s column and moves nothing else', T, async () => {
    await h.open();
    const scene = S.scene({ agents: 4 });
    await h.deliver(scene.message);
    await sleep(800);
    const gone = [...scene.model.sessions.values()].find(s => s.col === 1);
    const before = await h.eval(positions);
    await h.deliver(S.dropRecords(scene.scope, gone.key, 'ended'));
    await sleep(600);
    const after = await h.eval(positions);
    assert.equal(await h.eval(`Monitor3D.model.sessions.has(${JSON.stringify(gone.key)})`), false);
    assert.equal(await h.eval('Monitor3D.model.columns[1]'), null);
    assert.equal(after[gone.agentId], undefined, 'its agent is no longer drawn');
    assert.equal(Object.keys(after).filter(id => id.includes(gone.key)).length, 0, 'none of its nodes is drawn');
    let compared = 0;
    for (const id of Object.keys(after)) {
      if (!before[id]) continue;
      compared++;
      assert.ok(Math.abs(before[id][0] - after[id][0]) < 0.01 && Math.abs(before[id][1] - after[id][1]) < 0.01, id + ' moved on screen');
    }
    assert.ok(compared >= 15, 'enough nodes were compared: ' + compared);
    assert.equal(await h.eval('Monitor3D.model.sessions.size'), 3);
  });

  it('5. a click selects without posting dead "select"; a double-click or Ctrl+Enter posts one "act": "open" on a file, "focus" on an agent', T, async () => {
    await h.open();
    const scene = S.scene({ agents: 4 });
    await h.deliver(scene.message);
    await sleep(800);

    const tool = await h.eval(findNode("n => n.cls === 'tool'"));
    assert.ok(tool, 'a tool to click');
    await h.clearPosted();
    await h.click(tool.x, tool.y);
    await sleep(300);
    assert.deepEqual((await h.posted()).filter(m => m.type !== 'call-details'), []);
    assert.equal(await h.eval('Monitor3D.state.selected'), tool.id);

    const file = await h.eval(findNode("n => n.cls === 'resource' && n.file"));
    assert.ok(file, 'a file resource to double-click');
    const distBefore = await h.eval('Monitor3D.view.camera.distance');
    await h.clearPosted();
    await h.dblclick(file.x, file.y);
    await sleep(450);
    let posted = await h.posted();
    const acts = posted.filter(m => m.type === 'act');
    assert.deepEqual(acts, []);
    assert.equal(await h.eval('Monitor3D.state.expanded'), file.id);
    assert.equal(await h.eval('Monitor3D.view.inspected'), file.id);
    assert.ok(await h.eval(`Monitor3D.view.camera.distance < ${distBefore}`), 'double-click zooms in on the file');
    assert.equal(await h.eval("!!document.getElementById('asset-surface') && !document.getElementById('asset-surface').hidden"), true, 'on-asset surface opens on double-click');
    assert.equal(await h.eval(text('#inspector .insp-class')), 'File');
    assert.doesNotMatch(await h.eval(text('#inspector')), /First observed|Last observed|UTC/);
    assert.equal(posted.filter(m => m.type === 'select').length, 0, 'no dead select posted');
    assert.deepEqual(posted.filter(m => m.type === 'file-history').map(m => m.target), [file.id]);
    assert.equal(posted.filter(m => !['act', 'call-details', 'file-history'].includes(m.type)).length, 0);
    // Escape zooms back out and closes the on-asset surface.
    await h.eval("document.getElementById('scene').focus()");
    await h.key('Escape', 'Escape', 27);
    await sleep(400);
    assert.equal(await h.eval('Monitor3D.view.inspected'), '');
    assert.equal(await h.eval("document.getElementById('asset-surface').hidden"), true);
    assert.ok(Math.abs((await h.eval('Monitor3D.view.camera.distance')) - distBefore) < 5, 'Escape restores camera distance');

    const agent = await h.eval(findNode("n => n.cls === 'agent'"));
    assert.ok(agent, 'an agent to double-click');
    await h.clearPosted();
    await h.dblclick(agent.x, agent.y);
    await sleep(400);
    posted = await h.posted();
    // A session is only shown: one "focus" that names its own agent node.
    const focus = [{ v: 1, type: 'act', action: 'focus', target: { class: 'agent', id: agent.id } }];
    assert.deepEqual(posted.filter(m => m.type === 'act'), focus, 'a double-click on an agent asks to show its session, once');
    assert.equal(posted.filter(m => m.type === 'select').length, 0, 'no dead select posted');
    assert.deepEqual(posted.filter(m => !['act', 'call-details', 'file-history'].includes(m.type)), [{ v: 1, type: 'thinking', target: { class: 'agent', id: agent.id }, content: true }], 'its session record is asked for once');

    await h.click(file.x, file.y);
    await sleep(200);
    await h.eval("document.getElementById('scene').focus()");
    await h.clearPosted();
    await h.key('Enter', 'Enter', 13, 2);
    await sleep(200);
    assert.deepEqual(await h.posted(), [{ v: 1, type: 'act', action: 'open', target: { class: 'resource', id: file.id } }]);
    assert.equal(await h.eval('Monitor3D.view.isolated'), null, 'Ctrl+Enter does not isolate');

    await h.eval(`Monitor3D.select(${JSON.stringify(agent.id)}, 'model')`);
    await h.eval("document.getElementById('scene').focus()");
    assert.equal(await h.eval('document.activeElement.id'), 'scene', 'the keys go to the scene');
    await h.clearPosted();
    await h.key('Enter', 'Enter', 13, 2);
    await sleep(200);
    assert.deepEqual(await h.posted(), focus, 'Ctrl+Enter on an agent asks to show its session, once');
    assert.equal(await h.eval('Monitor3D.view.isolated'), null, 'Ctrl+Enter on an agent does not isolate its column');
    // Enter alone, on the same agent and the same focus, does isolate it: the line above is not empty.
    await h.key('Enter', 'Enter', 13);
    await sleep(200);
    assert.equal(await h.eval('Monitor3D.view.isolated'), await h.eval(`Monitor3D.model.nodes.get(${JSON.stringify(agent.id)}).col`), 'Enter alone isolates the column');
    assert.deepEqual(await h.posted(), focus, 'and posts nothing');
    assert.deepEqual(h.errors, []);
  });

  it('chips show idle parent counts', T, async () => {
    await h.open();
    await h.deliver({ ...S.workspaces({ scope: K.shop }), idleByScope: { all: 1, [K.notes]: 1 } });
    assert.equal(await h.eval(`document.querySelector('[data-scope="${K.notes}"] .chip-idle').textContent`), '1 idle');
    assert.equal(await h.eval(`document.querySelector('[data-scope="${K.shop}"] .chip-idle').hidden`), true);
  });

  it('6. chips: "All boards", this board first, a click posts only "scope", aria-pressed follows host, focus survives an update', T, async () => {
    await h.open();
    await h.deliver(S.workspaces({ scope: K.shop, here: [K.docs] }));
    const labels = await h.eval("[...document.querySelectorAll('#chips .chip')].map(b => [b.dataset.scope, b.querySelector('.chip-name').textContent, b.getAttribute('aria-pressed')])");
    assert.deepEqual(labels, [['all', 'All boards', 'false'], [K.docs, 'site-docs', 'false'], [K.shop, 'demo-shop', 'true'], [K.notes, 'notes-app', 'false']]);
    assert.equal(await h.eval('document.getElementById("chips").getAttribute("role")'), 'toolbar');
    assert.ok(await h.eval('!!document.getElementById("chips").getAttribute("aria-labelledby")'), 'the toolbar has a label');
    assert.match(await h.eval(`document.querySelector('[data-scope="${K.shop}"] .chip-needs').textContent`), /needs you/);
    assert.equal(await h.eval(`document.querySelector('[data-scope="${K.notes}"]').title`), 'notes-app\nOpen in VS Code, VSCodium.');

    const at = await h.eval(`(() => { const r = document.querySelector('[data-scope="${K.notes}"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await h.clearPosted();
    await h.click(at.x, at.y);
    await sleep(200);
    assert.deepEqual(await h.posted(), [{ v: 1, type: 'scope', scope: K.notes }]);
    assert.equal(await h.eval(`document.querySelector('[data-scope="${K.notes}"] .chip-note').textContent`), 'switching…');
    assert.equal(await h.eval(`document.querySelector('[data-scope="${K.shop}"]').getAttribute('aria-pressed')`), 'true', 'nothing changes until the hub answers');

    await h.deliver(S.workspaces({ scope: K.notes, here: [K.docs] }));
    assert.equal(await h.eval(`document.querySelector('[data-scope="${K.notes}"]').getAttribute('aria-pressed')`), 'true');
    assert.equal(await h.eval(`document.querySelector('[data-scope="${K.shop}"]').getAttribute('aria-pressed')`), 'false');
    await h.deliver(S.snapshotRecords(K.notes, M.create()));
    assert.equal(await h.eval(`document.querySelector('[data-scope="${K.notes}"] .chip-note').hidden`), true, '"switching…" ends with the snapshot');

    await h.eval(`(() => { const b = document.querySelector('[data-scope="${K.docs}"]'); b.__mark = 1; b.focus(); })()`);
    await h.deliver(S.workspaces({ scope: K.notes, here: [K.docs] }));
    assert.equal(await h.eval('document.activeElement.__mark === 1 && document.activeElement.dataset.scope'), K.docs, 'an identical message rebuilds nothing');
    await h.deliver(S.workspaces({ scope: K.notes, here: [K.docs], counts: { [K.shop]: 7 } }));
    assert.equal(await h.eval('document.activeElement.__mark === 1 && document.activeElement.dataset.scope'), K.docs, 'a count update rebuilds nothing');
    assert.equal(await h.eval(`document.querySelector('[data-scope="${K.shop}"] .chip-count').textContent`), '7');
    await h.deliver(S.workspaces({ scope: K.notes, here: [K.docs], extra: 1 }));
    assert.equal(await h.eval('document.querySelectorAll("#chips .chip").length'), 5);
    assert.equal(await h.eval('document.activeElement.dataset.scope'), K.docs, 'after a real change the same chip has the focus');
    await h.key('ArrowRight', 'ArrowRight', 39);
    // Order now: All, site-docs (this window), then by name: a-rather-long-…-1, demo-shop, notes-app.
    assert.equal(await h.eval('document.activeElement.dataset.scope'), K.extra[0], 'Right moves along the toolbar');
    assert.deepEqual(h.errors, []);
  });

  it('7. a snapshot of another scope replaces the scene; a second one of the same scope keeps the camera', T, async () => {
    await h.open();
    const first = S.scene({ agents: 4, seed: 7, scope: K.shop });
    const second = S.scene({ agents: 2, seed: 11, scope: K.notes });
    await h.deliver(first.message);
    await sleep(500);
    assert.deepEqual((await h.eval('[...Monitor3D.model.sessions.keys()]')).sort(), [...first.model.sessions.keys()].sort());
    await h.deliver(second.message);
    await sleep(500);
    const keys = await h.eval('[...Monitor3D.model.sessions.keys()]');
    assert.deepEqual(keys.sort(), [...second.model.sessions.keys()].sort());
    for (const key of first.model.sessions.keys()) assert.ok(!keys.includes(key), 'gone: ' + key);
    assert.equal(await h.eval('Monitor3D.state.scope'), K.notes);
    assert.equal(await h.eval('Monitor3D.view.stats.nodes'), second.model.standing().length);
    await h.eval('Monitor3D.view.orbit(0.3, 0.1)');
    await sleep(200);
    const camera = await h.eval('JSON.stringify(Monitor3D.view.camera)');
    await h.deliver(second.message);
    await sleep(300);
    assert.equal(await h.eval('JSON.stringify(Monitor3D.view.camera)'), camera, 'a re-sent snapshot does not move the camera');
  });

  it('8. nothing live: one sentence that names the board, or says there is none at all', T, async () => {
    await h.open();
    await h.deliver(S.workspaces({ scope: K.shop }));
    await h.deliver(S.snapshotRecords(K.shop, M.create()));
    await sleep(200);
    assert.equal(await h.eval(text('#empty')), 'No live agent session on demo-shop.');
    assert.equal(await h.eval(visible('#empty')), true);
    await h.deliver(S.snapshotRecords('all', M.create()));
    await sleep(200);
    assert.equal(await h.eval(text('#empty')), 'No live agent session.');
    await h.deliver(S.scene({ agents: 1, ms: 30000, scope: 'all' }).message);
    await sleep(200);
    assert.equal(await h.eval(visible('#empty')), false, 'the sentence goes when a session is live');
  });

  it('9. no list, footer or In VS Code section, with Entomatica status still announced', T, async () => {
    await h.open();
    assert.equal(await h.eval(text('#status')), 'Connecting to Entomatica…');
    const scene = S.scene({ agents: 3, ms: 60000 });
    const sessions = scene.model.sessions.size;
    await h.deliver(S.workspaces({ hidden: 2 }));
    await h.deliver(scene.message);
    const chrome = await h.eval(`(() => {
      const nodes = [...Monitor3D.model.nodes.values()].filter(n => !n.folded);
      const inspector = document.querySelector('#inspector');
      const inspected = new Set();
      const oldSections = [];
      for (const node of nodes) {
        const kind = node.cls === 'resource' ? node.kind : node.cls;
        if (inspected.has(kind)) continue;
        Monitor3D.select(node.id, 'scene');
        inspected.add(kind);
        if (/In VS Code|What is wired now|A click selects it/.test(inspector.textContent)) oldSections.push(kind);
      }
      return { inspected: [...inspected], oldSections, listOrFooter: !!document.querySelector('#list-toggle, #twin, footer') };
    })()`);
    assert.ok(chrome.inspected.includes('tool') && chrome.inspected.includes('file'), chrome.inspected.join(', '));
    assert.deepEqual(chrome.oldSections, []);
    assert.equal(chrome.listOrFooter, false);
    await h.deliver({ v: 1, type: 'hub', mode: 'entomatica', connected: true, status: 'connected', boardsCount: 3 });
    await sleep(200);
    assert.equal(await h.eval(text('#status')), 'Connected to Entomatica (3 boards). Showing ' + sessions + ' sessions. 2 more sessions are live outside tracked boards.');
    assert.equal(await h.eval(text('#status-live')), 'Connected to Entomatica (3 boards).', 'announced: Entomatica engine status');
    await h.deliver(S.workspaces({ hidden: 1 }));
    assert.match(await h.eval(text('#status')), /1 more session is live outside tracked boards\./);
    assert.equal(await h.eval(text('#status-live')), 'Connected to Entomatica (3 boards).', 'a count change is not announced');

    await h.deliver({ v: 1, type: 'hub', mode: 'entomatica', connected: false, status: 'disconnected' });
    assert.match(await h.eval(text('#status')), /^Disconnected from Entomatica\. Reconnecting…/);
    assert.equal(await h.eval("getComputedStyle(document.getElementById('status')).clipPath"), 'inset(50%)', 'said to a screen reader, never shown: the page has no status line');
  });

  it('reports Entomatica capability requirements in the page and the selected session', T, async () => {
    await h.open();
    const model = M.create();
    model.apply({ v: 1, t: Date.now(), agent: 'codex', session: 'fixture-thread', ws: 'w1', ev: 'session.start', src: 'entomatica', grade: 'derived' });
    await h.deliver(S.snapshotRecords('all', model));
    await h.deliver({ v: 1, type: 'hub', mode: 'entomatica', connected: false, status: 'permission_needed', missingCapabilities: ['board.activity', 'inspect.ondemand'] });
    await h.eval('Monitor3D.select("a:codex:fixture-thread", "scene")');
    await h.eval("document.querySelector('[data-inspector-control=tools]').click()");
    assert.match(await h.eval(text('#status')), /Permission needed in Entomatica: board\.activity, inspect\.ondemand\./);
    assert.match(await h.eval(text('#status-live')), /Permission needed in Entomatica/);
    assert.match(await h.eval(text('#inspector')), /Grant board\.activity in Entomatica Settings → Add-ons/);
    await h.deliver({ v: 1, type: 'hub', mode: 'entomatica', connected: true, status: 'connected' });
    assert.match(await h.eval(text('#inspector')), /No tool activity was recorded for this selection\./);
  });

  it('10. the selected agent offers explicit Focus plus conversation, terminal and tool activity in the inspector', T, async () => {
    await h.open();
    await h.deliver(S.workspaces({}));
    await h.deliver(S.scene({ agents: 4 }).message);
    await h.deliver({ v: 1, type: 'hub', mode: 'entomatica', connected: true, status: 'connected' });
    await sleep(800);                 // as test 5 waits: in a cold browser the first frame is not drawn after 300 ms
    const agent = await h.eval(findNode("n => n.cls === 'agent'"));
    assert.ok(agent, 'an agent to click');
    await h.click(agent.x, agent.y);
    await sleep(200);
    assert.equal(await h.eval('document.querySelectorAll("input:not([type=color]):not(#find-input), textarea, form, [contenteditable]").length'), 0, 'nothing to type in: the only inputs are the colour pickers under the gear and the find box');
    assert.deepEqual(await h.eval("[...document.querySelectorAll('#inspector button')].map(button => button.textContent)"),
      ['Focus in Entomatica', 'Conversation', 'Terminal', 'Tool activity']);
    // The inspector has no legacy "In VS Code" section.
    assert.equal(await h.eval("[...document.querySelectorAll('#inspector h3')].filter(e => e.textContent === 'In VS Code').length + document.querySelectorAll('#inspector .actions').length"), 0);
    assert.doesNotMatch(await h.eval(text('#inspector')), /Session id|\bTurn:|UTC|Calls made/);
  });

  it('11. captions: 0 overlapping pairs after a 12-agent snapshot', T, async () => {
    await h.open();
    await h.deliver(S.scene({ agents: 12, ms: 900000 }).message);
    await sleep(600);
    await h.eval('Monitor3D.view.zoomAt(1 / 20, Monitor3D.view.width / 2, Monitor3D.view.height / 2); true');      // close enough that tools and files are named
    await sleep(300);
    const labels = await h.eval('Monitor3D.view.labels.length');
    assert.ok(labels >= 12, 'captions drawn: ' + labels);
    const pairs = await h.eval(overlapping);
    measured.captions12 = { nodes: await h.eval('Monitor3D.view.stats.nodes'), captions: labels, overlappingPairs: pairs };
    assert.equal(pairs, 0);
  });

  it('12. a frame at about 500 nodes stays inside the plan\'s budget', T, async () => {
    await h.open();
    await h.deliver(S.scene({ agents: 12, ms: 360000 }).message);
    await sleep(600);
    // With Combo 1 folder drawers active by default, the 497-node multi-file scene compacts significantly (>100 fewer nodes).
    const groupedNodes = await h.eval('Monitor3D.view.stats.nodes');
    assert.ok(groupedNodes < 400, 'Combo 1 compacts the 12-agent multi-file scene: ' + groupedNodes);
    // Disable drawer grouping to keep exercising the full ~500-node raw engine frame budget.
    await h.eval('Monitor3D.setDrawerGrouping(false)');
    await sleep(250);
    // Five frames first, not counted: the script engine compiles the drawing code on its first runs, and a cold frame is not a frame at rest.
    const ms = await h.eval(`(() => { const v = Monitor3D.view, out = []; for (let i = 0; i < 5; i++) v.draw(new Set(['input'])); for (let i = 0; i < 41; i++) { v.draw(new Set(['input'])); out.push(v.stats.ms); } return out; })()`);
    const nodes = await h.eval('Monitor3D.view.stats.nodes');
    assert.ok(nodes - groupedNodes >= 100, 'Combo 1 removed at least 100 raw file nodes: ' + nodes + ' -> ' + groupedNodes);
    measured.frame200 = { nodes, frames: ms.length, medianMs: +median(ms).toFixed(2), worstMs: +Math.max(...ms).toFixed(2) };
    assert.ok(nodes >= 450 && nodes <= 500, 'about 500 nodes: ' + nodes);
    // The plan's budget is 8 ms at 200 nodes and 16 ms at 500. The 12-agent stress fixture above exercises more nodes.
    const budget = nodes <= 200 ? 8 : 8 + (Math.min(nodes, 500) - 200) * (16 - 8) / 300;
    measured.frame200.budgetMs = +budget.toFixed(2);
    assert.ok(median(ms) < budget, 'median frame ' + median(ms).toFixed(2) + ' ms at ' + nodes + ' nodes, budget ' + budget.toFixed(2) + ' ms');
    // The same frame behind a look's backdrop at the engine's limits (1,500 segments in 10 paths, 500 dots, 40 texts), with NEXUS's
    // own meshes, and the camera turning so that every frame projects the backdrop anew. test/looks.test.js holds each look to the same.
    await h.eval(fs.readFileSync(path.join(__dirname, 'fixtures', 'looks', 'look-every-knob.js'), 'utf8'));
    await h.eval('MonitorLooks["nexus-backdrop"] = Object.assign({}, MonitorLooks.nexus, { id: "nexus-backdrop", backdrop: MonitorLooks["every-knob"].backdrop }); Monitor3D.chooseLook("nexus-backdrop")');
    await sleep(300);
    const behind = await h.eval(`(() => { const v = Monitor3D.view, out = []; for (let i = 0; i < 5; i++) v.draw(new Set(['input'])); for (let i = 0; i < 41; i++) { v.camera.yaw += .01; v.draw(new Set(['input'])); out.push(v.stats.ms); } return out; })()`);
    const backdrop = await h.eval('Monitor3D.view.backdropInfo');
    measured.frame200.backdrop = { segments: backdrop.segments, dots: backdrop.dots, texts: backdrop.texts, paths: backdrop.styles, medianMs: +median(behind).toFixed(2) };
    assert.ok(backdrop.segments >= 1000 && Object.keys(backdrop.over).length === 0 && !backdrop.error, 'a backdrop of 1,000 segments or more is drawn whole: ' + JSON.stringify(backdrop));
    assert.ok(median(behind) < budget, 'median frame behind the backdrop ' + median(behind).toFixed(2) + ' ms at ' + nodes + ' nodes, budget ' + budget.toFixed(2) + ' ms');
  });

  it('13. at 800 x 600 with 8 workspaces the chips do not cover the scene, and nothing scrolls sideways', T, async () => {
    await h.open({ width: 800, height: 600 });
    await h.deliver(S.workspaces({ extra: 5 }));
    await h.deliver(S.scene({ agents: 4 }).message);
    await h.deliver(S.hub('up', 'hub', { state: 'missing', folders: 2, installed: 0 }));
    await sleep(400);
    const box = await h.eval(`(() => {
      const rect = e => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
      const bar = document.getElementById('chips');
      // A chip scrolled out of the toolbar is clipped by it: what shows of it is its part inside the toolbar.
      const shown = [...bar.querySelectorAll('.chip')].map(c => { const a = rect(c), b = rect(bar); return { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) }; });
      const hit = [...bar.querySelectorAll('.chip')].filter(c => { const r = c.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight && c.contains(document.elementFromPoint(x, y)) && y > bar.getBoundingClientRect().bottom; }).length;
      const inner = bar.getBoundingClientRect(), half = [...bar.querySelectorAll('.chip')].filter(c => { const r = c.getBoundingClientRect(); const top = Math.max(r.top, inner.top + bar.clientTop), bottom = Math.min(r.bottom, inner.top + bar.clientTop + bar.clientHeight); return bottom > top + 0.5 && bottom - top < r.height - 0.5; }).length;
      return { canvas: rect(document.getElementById('scene')), toolbar: rect(bar), chips: shown, outsideButOnTop: hit, halfShown: half, scrolls: bar.scrollHeight > bar.clientHeight, overflow: getComputedStyle(bar).overflowY,
        width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight };
    })()`);
    const meets = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    assert.equal(box.chips.length, 9);
    assert.ok(!meets(box.toolbar, box.canvas), 'the toolbar covers the canvas');
    for (const chip of box.chips) assert.ok(chip.bottom <= chip.top || !meets(chip, box.canvas), 'a chip covers the canvas');
    assert.equal(box.outsideButOnTop, 0, 'a chip outside the toolbar is drawn over the page');
    assert.equal(box.halfShown, 0, 'a row of chips shows half cut');
    if (box.scrolls) assert.equal(box.overflow, 'auto', 'the chips that do not fit can be scrolled to');
    assert.ok(box.width <= 800 && box.height <= 600, 'the page scrolls: ' + box.width + ' x ' + box.height);
    assert.ok(box.canvas.bottom - box.canvas.top >= 300, 'the scene keeps its height: ' + (box.canvas.bottom - box.canvas.top));
    if (process.env.WYARDEN_PAGE_SHOTS) await h.screenshot(path.join(path.resolve(process.env.WYARDEN_PAGE_SHOTS), 'page-800x600.png'));
  });

  it('14. a look\'s theme follows the editor\'s light or dark until the owner picks one for that look', T, async () => {
    await h.open();
    const theme = 'document.documentElement.dataset.theme';
    await h.deliver({ v: 1, type: 'look', kind: 'light' });
    assert.deepEqual([await h.eval('Monitor3D.state.look'), await h.eval(theme)], ['nexus', 'glasshouse'], 'NEXUS in a light editor');
    assert.equal(await h.eval('document.querySelector("button[data-theme=glasshouse]").getAttribute("aria-pressed")'), 'true');
    await h.deliver({ v: 1, type: 'look', kind: 'dark' });
    assert.equal(await h.eval(theme), 'nexus');
    await h.deliver({ v: 1, type: 'look', kind: 'light' });
    await h.eval('document.getElementById("theme-name").click()');          // the theme buttons are in the list that the theme's name opens
    const at = await h.eval(`(() => { const r = document.querySelector('[data-theme=nexus]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await h.click(at.x, at.y);
    await sleep(100);
    assert.equal(await h.eval(theme), 'nexus');
    await h.deliver({ v: 1, type: 'look', kind: 'light' });
    assert.equal(await h.eval(theme), 'nexus', 'the owner\'s choice wins');
    for (const kind of ['no-such-kind', '__proto__', 'toString', 7]) await h.deliver({ v: 1, type: 'look', kind });
    assert.equal(await h.eval(theme), 'nexus');
    assert.deepEqual(h.errors, []);
    // A name every object answers to is not a look: it must neither be taken now nor be saved for the next load.
    await h.open({ state: { v: 1, look: 'constructor', themes: { constructor: 'nexus', nexus: '__proto__' } } });
    await sleep(300);
    assert.deepEqual([await h.eval('Monitor3D.state.look'), await h.eval(theme)], ['nexus', 'nexus'], 'a saved look or theme of that kind is ignored');
    assert.deepEqual(h.errors, []);
    assert.deepEqual(await h.eval('__m.errors'), []);
    assert.deepEqual((await h.posted()).filter(m => m.type === 'ready'), [{ v: 1, type: 'ready' }], 'and the page still starts');
  });

  it('15. after a reload with the saved state: the look, the pressed buttons, the camera and the selection come back', T, async () => {
    await h.open();
    const scene = S.scene({ agents: 4 });
    await h.deliver(scene.message);
    await sleep(500);
    for (const selector of ['#theme-name', '[data-theme=glasshouse]', '#spread']) {
      const at = await h.eval(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await h.click(at.x, at.y);
      await sleep(150);
    }
    const tool = await h.eval(findNode("n => n.cls === 'tool'"));
    await h.click(tool.x, tool.y);
    await h.eval('Monitor3D.view.orbit(0.25, 0.05)');
    await sleep(300);
    const states = await h.eval('window.__states');
    assert.ok(states.length > 0, 'the page saved its state');
    const saved = states[states.length - 1];
    assert.deepEqual([saved.look, saved.themes], ['nexus', { nexus: 'glasshouse' }]);
    assert.equal(saved.spread, true);
    assert.equal(saved.selected, tool.id);

    await h.open({ state: saved });
    assert.equal(await h.eval('document.documentElement.dataset.theme'), 'glasshouse', 'the theme before any snapshot');
    await h.deliver({ v: 1, type: 'look', kind: 'dark' });
    await h.deliver(scene.message);
    await sleep(400);
    assert.equal(await h.eval('document.documentElement.dataset.theme'), 'glasshouse', 'the owner\'s theme still wins');
    assert.equal(await h.eval('document.querySelector("button[data-theme=glasshouse]").getAttribute("aria-pressed")'), 'true');
    assert.equal(await h.eval('document.getElementById("spread").getAttribute("aria-pressed")'), 'true');
    assert.equal(await h.eval('Monitor3D.view.spread'), L.SPREAD);
    assert.equal(await h.eval('Monitor3D.state.selected'), tool.id);
    const camera = await h.eval('Monitor3D.view.camera');
    for (const key of ['yaw', 'pitch', 'distance']) assert.ok(Math.abs(camera[key] - saved.camera[key]) < 1e-9, 'camera ' + key);
    assert.deepEqual(h.errors, []);
  });

  it('16. a session that starts lands in view while the camera is the page\'s own; a camera the owner moved is never moved', T, async () => {
    await h.open();
    await h.deliver(S.snapshotRecords(K.shop, M.create(), 0));
    await sleep(400);
    const start = n => ({ v: 1, t: 1795689600000 + n * 1000, agent: 'claude', session: 'follow-000' + n, ws: 'w1', ev: 'session.start', grade: 'exact', src: 'hook:UserPromptSubmit', root: { name: 'folder-' + n }, seq: n });
    const inView = n => `(() => { const v = Monitor3D.view, hit = v.hit.find(x => x.id === 'a:claude:follow-000${n}'); return !!hit && hit.x > 0 && hit.y > 0 && hit.x < v.width && hit.y < v.height; })()`;
    const camera = 'JSON.stringify(Monitor3D.view.camera)';
    await h.deliver(S.eventRecords(K.shop, [start(1)]));
    await sleep(500);
    assert.equal(await h.eval(inView(1)), true, 'the first session of an empty scene is in view');
    await h.deliver(S.eventRecords(K.shop, [start(2), start(3), start(4), start(5)]));
    await sleep(500);
    for (const n of [1, 2, 3, 4, 5]) assert.equal(await h.eval(inView(n)), true, 'session ' + n + ' is in view');
    assert.equal(await h.eval('Monitor3D.view.stats.offscreen'), 0);
    // A session that leaves moves nothing: the camera stays, and so does everything still on screen.
    const framed = await h.eval(camera);
    await h.deliver(S.dropRecords(K.shop, 'claude:follow-0003', 'ended'));
    await sleep(400);
    assert.equal(await h.eval(camera), framed, 'a drop does not move the camera');
    // The owner zooms in: from now on the camera is theirs.
    await h.eval('(Monitor3D.view.zoom(0.5), 1)');
    await sleep(300);
    const theirs = await h.eval(camera);
    assert.notEqual(theirs, framed);
    await h.deliver(S.eventRecords(K.shop, [start(6), start(7)]));
    await sleep(500);
    assert.equal(await h.eval('Monitor3D.model.sessions.size'), 6);
    assert.equal(await h.eval(camera), theirs, 'a camera the owner moved stays where it is');
    // "Frame all" hands it back to the page.
    await h.eval('(document.getElementById("frame").click(), 1)');
    await sleep(300);
    await h.deliver(S.eventRecords(K.shop, [start(8), start(9)]));
    await sleep(500);
    for (const n of [1, 2, 4, 5, 6, 7, 8, 9]) assert.equal(await h.eval(inView(n)), true, 'after Frame all, session ' + n + ' is in view');
  });

  it('16b. the F and R keys hand the camera back to the page as Frame all does; R while isolated resets onto that column', T, async () => {
    await h.open();
    await h.deliver(S.snapshotRecords(K.shop, M.create(), 0));
    await sleep(400);
    const start = n => ({ v: 1, t: 1795689600000 + n * 1000, agent: 'claude', session: 'keys-000' + n, ws: 'w1', ev: 'session.start', grade: 'exact', src: 'hook:UserPromptSubmit', root: { name: 'folder-' + n }, seq: n });
    const inView = n => `(() => { const v = Monitor3D.view, hit = v.hit.find(x => x.id === 'a:claude:keys-000${n}'); return !!hit && hit.x > 0 && hit.y > 0 && hit.x < v.width && hit.y < v.height; })()`;
    const camera = 'JSON.stringify(Monitor3D.view.camera)';
    await h.deliver(S.eventRecords(K.shop, [start(1), start(2)]));
    await sleep(500);
    await h.eval("document.getElementById('scene').focus()");
    for (const [key, code, keyCode, next] of [['f', 'KeyF', 70, 3], ['r', 'KeyR', 82, 4]]) {
      await h.eval('(Monitor3D.view.orbit(0.4, 0.2), Monitor3D.view.zoom(0.5), 1)');        // the owner takes the camera
      await sleep(200);
      await h.key(key, code, keyCode);
      await sleep(300);
      const after = await h.eval(camera);
      await h.deliver(S.eventRecords(K.shop, [start(next)]));        // a new column widens the row
      await sleep(500);
      assert.notEqual(await h.eval(camera), after, 'after ' + key.toUpperCase() + ', a new column is framed in');
      assert.equal(await h.eval(inView(next)), true, 'after ' + key.toUpperCase() + ', session ' + next + ' is in view');
    }
    await h.eval("Monitor3D.select('a:claude:keys-0001', 'model')");
    await h.key('Enter', 'Enter', 13);
    await sleep(300);
    assert.equal(await h.eval('Monitor3D.view.isolated'), await h.eval("Monitor3D.model.nodes.get('a:claude:keys-0001').col"));
    await h.eval('(Monitor3D.view.orbit(0.4, 0.2), 1)');
    await h.key('r', 'KeyR', 82);
    await sleep(300);
    const reset = await h.eval(camera);
    await h.eval('(Monitor3D.view.resetCamera([Monitor3D.view.isolated]), 1)');
    assert.equal(await h.eval(camera), reset, 'R while isolated frames the isolated column alone');
    assert.deepEqual(h.errors, []);
  });

  it('16c. a snapshot does not announce again and Isolate follows its session', T, async () => {
    await h.open();
    await h.deliver(S.snapshotRecords(K.shop, M.create(), 0));
    await sleep(400);
    const t0 = 1795689600000, id = n => 'a:claude:iso-000' + n;
    const start = n => ({ v: 1, t: t0 + n * 1000, agent: 'claude', session: 'iso-000' + n, ws: 'w1', ev: 'session.start', grade: 'exact', src: 'hook:UserPromptSubmit', root: { name: 'folder-' + n }, seq: n });
    const wait = n => ({ v: 1, t: t0 + 10000 + n * 1000, agent: 'claude', session: 'iso-000' + n, ws: 'w1', ev: 'wait.start', why: 'permission', grade: 'exact', seq: 10 + n });
    const events = [start(1), start(2), start(3), wait(1), wait(2)];
    await h.deliver(S.eventRecords(K.shop, events));
    await sleep(500);
    assert.equal(await h.eval("document.documentElement.hasAttribute('aria-pressed')"), false, '<html> is not a pressed button');
    assert.match(await h.eval(text('#live')), /folder-1 needs you[\s\S]*folder-2 needs you/);
    // A reconnect's snapshot of the same scope says nothing about agents that were already waiting.
    const same = M.create();
    for (const e of events) same.apply(e);
    await h.eval("(document.getElementById('live').textContent = '', 1)");
    await h.deliver(S.snapshotRecords(K.shop, same, 1));
    await sleep(500);
    assert.doesNotMatch(await h.eval(text('#live')), /needs you/, 'no second announcement');
    // Isolate the second session; the arrows stay in its column; Tidy renumbers and Isolate follows; its drop releases it.
    await h.eval(`(Monitor3D.select('${id(2)}', 'model'), document.getElementById('scene').focus(), 1)`);
    assert.match(await h.eval(text('#inspector')), /Waiting for approval/);
    await h.deliver(S.eventRecords(K.shop, [{ ...wait(2), t: t0 + 13000, seq: 13, why: 'question' }]));
    await sleep(300);
    assert.match(await h.eval(text('#inspector')), /Waiting for your answer/);
    await h.key('Enter', 'Enter', 13);
    await sleep(300);
    assert.equal(await h.eval('Monitor3D.view.isolated'), 1);
    await h.key('ArrowRight', 'ArrowRight', 39);
    assert.equal(await h.eval('Monitor3D.state.selected'), id(2), 'Right does not walk into a hidden column');
    await h.deliver(S.dropRecords(K.shop, 'claude:iso-0001', 'ended'));
    await h.eval("(document.getElementById('tidy').click(), 1)");
    await sleep(300);
    assert.equal(await h.eval(`Monitor3D.model.nodes.get('${id(2)}').col`), 0, 'Tidy moved the session to column 0');
    assert.equal(await h.eval('Monitor3D.view.isolated'), 0, 'Isolate follows its session');
    await h.deliver(S.dropRecords(K.shop, 'claude:iso-0002', 'ended'));
    await sleep(300);
    assert.equal(await h.eval('Monitor3D.view.isolated'), null, 'Isolate is released when its session leaves');
    assert.equal(await h.eval("document.getElementById('isolate').getAttribute('aria-pressed')"), 'false');
    assert.deepEqual(h.errors, []);
  });

  it('17. in a narrow tab (beside an editor) the scene keeps the width, the inspector goes under it, and nothing scrolls sideways', T, async () => {
    await h.open({ width: 420, height: 720 });
    await h.deliver(S.workspaces());
    await h.deliver(S.scene({ agents: 4 }).message);
    await sleep(700);
    const box = selector => `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`;
    const scene = await h.eval(box('#scene')), side = await h.eval(box('.side'));
    assert.ok(scene.w >= 400, 'the scene is ' + scene.w + ' px wide');
    assert.ok(scene.h >= 300, 'the scene is ' + scene.h + ' px tall');
    assert.ok(side.y >= scene.y + scene.h - 1, 'the inspector is under the scene, not beside it');
    assert.equal(await h.eval(visible('#legend')), false, 'the legend waits for a wider tab');
    assert.equal(await h.eval(visible('#inspector')), true);
    assert.equal(await h.eval('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true, 'nothing scrolls sideways');
    assert.equal(await h.eval('Monitor3D.view.stats.offscreen'), 0, 'every session is still in view');
    const node = await h.eval(findNode('n => n.cls === "agent"'));
    assert.ok(node, 'an agent can be clicked');
    await h.click(node.x, node.y);
    await sleep(150);
    assert.equal(await h.eval('Monitor3D.state.selected'), node.id);
    assert.deepEqual(h.errors, []);
  });

  it('17b. the divider resizes the side panel by mouse and key, within limits, and the size survives a reload', T, async () => {
    const width = () => h.eval("document.querySelector('.side').offsetWidth"), height = () => h.eval("document.querySelector('.side').offsetHeight");
    const handle = () => h.eval("(() => { const r = document.getElementById('split').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
    const last = () => h.eval('window.__states.at(-1)');
    const drag = async (dx, dy) => {
      const p = await handle();
      await h.mouse('mouseMoved', p.x, p.y); await h.mouse('mousePressed', p.x, p.y, 1);
      for (let i = 1; i <= 5; i++) { await h.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + dx * i / 5, y: p.y + dy * i / 5, button: 'left', buttons: 1 }); await sleep(30); }
      await h.mouse('mouseReleased', p.x + dx, p.y + dy, 1); await sleep(80);
    };
    await h.open();
    await h.deliver(S.scene({ agents: 2 }).message);
    await sleep(300);
    const start = await width(), camera = await h.eval('JSON.stringify(Monitor3D.view.camera)');
    // Runs after the page's own observer and before the frame is shown: the scene must be drawn by then.
    await h.eval(`(() => { window.__blank = []; const c = document.getElementById('scene');
      new ResizeObserver(() => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; window.__blank.push(!d.some(v => v)); }).observe(c.parentElement); return 1; })()`);
    await drag(-150, 0);
    assert.ok(Math.abs(await width() - start - 150) <= 1, 'the panel grew with the pointer: ' + start + ' to ' + await width());
    const blank = await h.eval('window.__blank');
    assert.ok(blank.length >= 3 && !blank.includes(true), 'no step of the drag shows an empty scene: ' + blank);
    assert.equal(await h.eval('JSON.stringify(Monitor3D.view.camera)'), camera, 'the drag is not one of the scene');
    assert.equal(await h.eval('Monitor3D.view.width'), 1280 - await width());
    const kept = await last(), wide = await width();
    await h.open({ state: kept });
    assert.ok(Math.abs(await width() - wide) <= 1, 'the size is back after a reload');
    await drag(-2000, 0);
    assert.equal(await h.eval('Monitor3D.view.width'), 240, 'the scene keeps its least width');
    await drag(2000, 0);
    assert.equal(await width(), 200, 'the panel keeps its least width');
    await h.eval("(document.getElementById('split').focus(), 1)");
    await h.key('ArrowLeft', 'ArrowLeft', 37);
    await sleep(80);
    assert.ok(Math.abs(await width() - 224) <= 1);
    assert.equal(await h.eval("document.getElementById('split').getAttribute('aria-valuenow')"), String(Math.round(224 / 1280 * 100)));
    const p = await handle();
    await h.dblclick(p.x, p.y);
    await sleep(80);
    assert.equal(await width(), start, 'a double-click gives the page its own size back');
    assert.equal((await last()).sideW, null);
    await h.open({ width: 420, height: 720, state: { ...kept, sideW: 'wide' } });       // a bad value is ignored
    const low = await height();
    assert.equal(await h.eval("document.getElementById('split').getAttribute('aria-orientation')"), 'horizontal');
    await drag(0, -100);
    assert.ok(Math.abs(await height() - low - 100) <= 1, 'under the scene, the divider changes the height');
    assert.deepEqual([(await last()).sideW, (await last()).sideH > 0], [null, true]);
    await h.open({ width: 600, height: 200 });
    assert.ok(Math.abs(await height() - await h.eval("document.querySelector('.work').clientHeight") * .32) <= 1, 'a short window keeps the page\'s own share');
    assert.deepEqual(h.errors, []);
  });

  it('18. a chip per editor window (0.1.1): totals, hover text, own window first; the 0.1.0 shape still works', T, async () => {
    await h.open();
    const chip = key => `document.querySelector('[data-scope="${key}"]')`;
    const allCount = () => h.eval(`${chip('all')}.querySelector('.chip-count').textContent`);
    const allNeeds = () => h.eval(`(() => { const n = ${chip('all')}.querySelector('.chip-needs'); return n.hidden ? '' : n.textContent; })()`);
    const order = () => h.eval("[...document.querySelectorAll('#chips .chip')].map(b => b.dataset.scope)");

    // The 0.1.0 shape: no new field, so "All" sums the list.
    await h.deliver(S.workspaces({ here: [K.docs] }));
    assert.equal(await allCount(), '6');
    assert.equal(await allNeeds(), '▲ needs you');
    assert.equal(await h.eval(`${chip(K.notes)}.title`), 'notes-app\nOpen in VS Code, VSCodium.');
    assert.equal(await h.eval('document.getElementById("chips").getAttribute("aria-labelledby")'), 'scopes-name');
    assert.equal(await h.eval('document.getElementById("scopes-name").textContent'), 'Board: one for each Entomatica board');
    assert.equal(await h.eval('document.getElementById("scopes-name").firstChild.nodeValue'), 'Board', 'the visible label is "Board"');
    assert.ok(await h.eval('(() => { const r = document.querySelector("#scopes-name .sr-only").getBoundingClientRect(); return r.width <= 1 && r.height <= 1; })()'), 'the rest is for screen readers only');

    // The totals win, also a real 0; the hover text names the folders when they say more.
    await h.deliver(S.workspaces({ here: [K.docs], v011: true, total: 5, totalNeeds: 2 }));
    assert.equal(await allCount(), '5', 'total, not the sum 6');
    assert.equal(await allNeeds(), '▲ 2 need you');
    await h.deliver(S.workspaces({ here: [K.docs], v011: true, total: 0, totalNeeds: 0 }));
    assert.equal(await allCount(), '0');
    assert.equal(await allNeeds(), '', 'no mark when totalNeeds is 0');
    assert.equal(await h.eval(`${chip(K.notes)}.title`), 'notes-app\nFolders: notes-app, notes-api.\nOpen in VS Code, VSCodium.');
    assert.equal(await h.eval(`${chip(K.shop)}.title`), 'demo-shop\nOpen in VS Code.', 'one folder with the board\'s own name is not repeated');
    assert.equal(await h.eval(`${chip(K.docs)}.title`), 'site-docs\nFolders: docs-site.\nOpen in VS Code (this window).');
    assert.equal(await h.eval(`${chip('all')}.title`), 'Every live session across your Entomatica boards, each counted once');

    // Sessions outside tracked boards get an "Other" chip when present or selected.
    assert.deepEqual(await order(), ['all', K.docs, K.shop, K.notes], 'when absent: no chip');
    await h.deliver(S.workspaces({ here: [K.docs], v011: true, total: 8, totalNeeds: 2, elsewhere: { sessions: 2, needs: 1 } }));
    assert.deepEqual(await order(), ['all', K.docs, K.shop, K.notes, 'elsewhere']);
    assert.deepEqual(await h.eval(`[${chip('elsewhere')}.querySelector('.chip-name').textContent, ${chip('elsewhere')}.querySelector('.chip-count').textContent, ${chip('elsewhere')}.querySelector('.chip-needs').textContent, ${chip('elsewhere')}.title]`),
      ['Other', '2', '▲ needs you', 'Sessions running outside tracked Entomatica boards']);
    await h.clearPosted();
    await h.eval(`${chip('elsewhere')}.click()`);
    assert.deepEqual(await h.posted(), [{ v: 1, type: 'scope', scope: 'elsewhere' }]);
    await h.deliver(S.workspaces({ scope: 'elsewhere', here: [K.docs], v011: true, total: 6, totalNeeds: 1, elsewhere: { sessions: 0, needs: 0 } }));
    assert.equal(await h.eval(`${chip('elsewhere')}.getAttribute('aria-pressed')`), 'true', 'the chip of the scope shown stays, with none left');
    await h.deliver(S.snapshotRecords('elsewhere', M.create()));
    await sleep(200);
    assert.equal(await h.eval(text('#empty')), 'No live agent session outside tracked boards.');
    await h.deliver(S.workspaces({ here: [K.docs], v011: true, total: 6, totalNeeds: 1, elsewhere: { sessions: 0, needs: 0 } }));
    assert.deepEqual(await order(), ['all', K.docs, K.shop, K.notes], 'none left, and another scope shown: the chip goes');

    // `own` alone puts this window's chip first.
    await h.deliver(S.workspaces({ here: [], own: K.notes, v011: true, total: 5, totalNeeds: 1 }));
    assert.deepEqual(await order(), ['all', K.notes, K.shop, K.docs], 'All, this window (notes-app), then by name: demo-shop, site-docs');
    assert.match(await h.eval(`${chip(K.notes)}.title`), /\(this window\)\.$/);
    // When `own` is present it alone decides: a key also in `here` (this window's folder, for a 0.1.0 hub) is not this window's.
    await h.deliver(S.workspaces({ here: [K.docs], own: K.notes, v011: true, total: 5, totalNeeds: 1 }));
    assert.deepEqual(await order(), ['all', K.notes, K.shop, K.docs], '`own` wins over `here`');
    assert.doesNotMatch(await h.eval(`${chip(K.docs)}.title`), /this window/);

    // A message that differs only in `watching`, or only in the hover text, rebuilds nothing and keeps the focus.
    await h.eval(`(() => { const b = ${chip(K.shop)}; b.__mark = 1; b.focus(); })()`);
    await h.deliver(S.workspaces({ here: [], own: K.notes, v011: true, total: 5, totalNeeds: 1, watching: false }));
    assert.equal(await h.eval('document.activeElement.__mark === 1 && document.activeElement.dataset.scope'), K.shop, 'only `watching` changed');
    const other = S.workspaces({ here: [], own: K.notes, v011: true, total: 6, totalNeeds: 1, watching: false });
    other.list.find(w => w.key === K.shop).folders = ['demo-shop', 'demo-shop-api'];
    await h.deliver(other);
    assert.equal(await h.eval('document.activeElement.__mark === 1 && document.activeElement.dataset.scope'), K.shop, 'only folders and total changed');
    assert.equal(await h.eval(`${chip(K.shop)}.title`), 'demo-shop\nFolders: demo-shop, demo-shop-api.\nOpen in VS Code.');
    assert.equal(await allCount(), '6');

    // A page meeting an older hub again (a window reloaded first): back to the sums, still no error.
    await h.deliver(S.workspaces({ here: [K.docs] }));
    assert.equal(await allCount(), '6');
    assert.deepEqual(await order(), ['all', K.docs, K.shop, K.notes]);
    assert.deepEqual(h.errors, []);
  });

  it('model overview keeps a dense scene selectable by pointer and keyboard', T, async () => {
    await h.open({ width: 1800, height: 960 });
    await h.deliver(S.snapshotRecords('all', M.create()));
    await sleep(150);
    assert.equal(await h.eval(text('#empty')), 'No live agent session.');
    assert.deepEqual(await h.eval('Monitor3D.view.labels'), []);

    const m = M.create(), titles = ['Build the waterfront', 'Plot the bike route', 'Check trail access', 'Export the map'];
    const start = Date.now() - 120000;
    let seq = 0;
    for (const [i, title] of titles.entries()) {
      const agent = i ? 'codex' : 'claude', session = 'map-' + i;
      const add = e => m.apply({ v: 1, agent, session, ws: 'map', grade: 'exact', src: 'hook:test', t: start + ++seq * 500, ...e });
      add({ ev: 'session.start', title, space: 'Atlas', model: i ? 'gpt-6.3-astra' : 'claude-fable-5-2', effort: i % 2 ? 'persistent' : 'xhigh' });
      add({ ev: 'turn.start', turn: 'map' });
      add({ ev: 'tool.start', call: 'read', tool: 'Read', class: 'read' });
      for (let j = 0; j < 6; j++) add({ ev: 'resource.touch', call: 'read', kind: 'file', path: 'tiles/part-' + j + '.js', op: 'read' });
      if (i) continue;
      for (let j = 0; j < 54; j++) {
        const sub = 'worker-' + j;
        add({ ev: 'subagent.start', sub, type: 'Explore' });
        if (j % 5) add({ ev: 'subagent.stop', sub });
        else add({ ev: 'tool.start', call: sub, by: sub, tool: 'Search', class: 'search' });
      }
      add({ ev: 'mcp.start', call: 'notes', server: 'atlas', tool: 'lookup' });
    }
    await h.deliver(S.snapshotRecords('all', m, seq));
    await sleep(250);
    // View the session columns end-on, with subagents spanning the viewport.
    await h.eval(`(() => {
      const v = Monitor3D.view, ctx = v.ctx, stroke = ctx.stroke;
      window.callAlphas = [];
      ctx.stroke = function () {
        if (this.strokeStyle === v.look.palette.cls.tool) callAlphas.push(this.globalAlpha);
        return stroke.call(this);
      };
      v.setMotion(false); v.camera.yaw = 1.53; v.camera.pitch = .68; v.frame();
    })()`);
    await sleep(150);
    const named = `Monitor3D.view.labels.filter(l => ['agent', 'subagent'].includes(Monitor3D.model.nodes.get(l.id).cls))`;
    assert.deepEqual(await h.eval(named), [], 'no agent is named until it is pointed at');
    const base = await h.eval('Math.max(...callAlphas)');
    for (const [i, title] of titles.entries()) {
      const agent = await h.eval(findNode(`n => n.cls === 'agent' && n.title === ${JSON.stringify(title)}`));
      assert.ok(agent, 'reachable by pointer: ' + title);
      await h.mouse('mouseMoved', agent.x, agent.y);
      await sleep(150);
      assert.deepEqual((await h.eval(named)).map(l => l.lines.slice(0, 3)), [i ? ['GPT 6.3 Astra', i % 2 ? 'PERSISTENT' : 'XHIGH', title] : ['Fable 5.2', 'XHIGH', title]]);
      assert.equal(await h.eval(overlapping), 0);
    }
    const target = await h.eval(findNode("n => n.cls === 'agent' && n.kind === 'claude'"));
    assert.ok(target);
    await h.click(target.x, target.y);
    const away = await h.eval(EMPTY_POINT);
    await h.mouse('mouseMoved', away.x, away.y);
    await sleep(200);
    if (process.env.WYARDEN_PAGE_SHOTS) await h.screenshot(path.join(process.env.WYARDEN_PAGE_SHOTS, 'model-overview.png'));
    assert.equal(await h.eval(visible('#empty')), false);
    assert.equal(await h.eval('Monitor3D.state.selected'), target.id);
    assert.equal(await h.eval('Monitor3D.view.stats.links'), m.links.size);
    assert.ok(await h.eval('Math.max(...callAlphas)') > base, 'focused calls brighten');
    assert.equal(await h.eval(overlapping), 0);
    await h.key('f', 'KeyF', 70, 2);
    await h.cdp.send('Input.insertText', { text: 'astra xhigh' });
    await h.key('Enter', 'Enter', 13);
    assert.equal(await h.eval('Monitor3D.state.selected'), 'a:codex:map-2');
    assert.match(await h.eval(text('#live')), /GPT 6\.3 Astra · xhigh/);
    await h.key('Enter', 'Enter', 13);
    assert.equal(await h.eval('Monitor3D.view.isolated'), 2);
    await h.key('Escape', 'Escape', 27);
    assert.equal(await h.eval('Monitor3D.view.isolated'), null);
    await h.key('Escape', 'Escape', 27);
    assert.equal(await h.eval('Monitor3D.state.selected'), '');
    assert.deepEqual(h.errors, []);
    measured.modelOverview = { nodes: m.nodes.size, callsAndTouches: m.links.size, sessions: m.sessions.size };
  });

  it('19. a caption has no plate behind it: the only filled rectangle bigger than a write mark is the whole scene\'s background', T, async () => {
    await h.open();
    await h.deliver(S.scene({ agents: 4 }).message);
    await sleep(700);
    await h.eval('Monitor3D.view.zoomAt(1 / 3, Monitor3D.view.width / 2, Monitor3D.view.height / 2); true');      // close enough that tools and files are named
    await h.eval(RECORD);
    await h.eval(CLEAR + '; Monitor3D.view.redraw.request("input")');
    await sleep(250);
    const { rects } = await h.eval('window.__drawn');
    const size = await h.eval('[Monitor3D.view.width, Monitor3D.view.height]');
    const labels = await h.eval('Monitor3D.view.labels.length');
    assert.ok(labels >= 4, 'captions were drawn: ' + labels);
    const big = rects.filter(r => r.w > 6 || r.h > 6);
    assert.deepEqual(big, [{ x: 0, y: 0, w: size[0], h: size[1] }], 'one big rectangle: the background');
    // The engine also fills a 5.2 px square under a resource that was written (its "write" mark); none is a plate.
    const plates = await h.eval(`(() => { const r = window.__drawn.rects; return Monitor3D.view.labels.filter(b => r.some(q => q.x <= b.x + 1 && q.y <= b.y + 1 && q.x + q.w >= b.x + b.w - 1 && q.y + q.h >= b.y + b.h - 1 && q.w < Monitor3D.view.width)).length; })()`);
    assert.equal(plates, 0, 'no rectangle covers a caption');
    measured.captionRects = { background: 1, writeMarks: rects.length - 1 };
  });

  it('20. an agent\'s name, and its tab title directly under it, show only while the real pointer is on it', T, async () => {
    await h.open();
    await h.deliver(S.scene({ agents: 4 }).message);
    await sleep(700);
    await h.eval(RECORD);
    await h.eval(CLEAR + '; Monitor3D.view.redraw.request("input")');
    await sleep(250);
    let texts = (await h.eval('window.__drawn.texts')).map(t => t.text);
    for (const title of S.TITLES) assert.ok(!texts.some(t => t.startsWith(title.slice(0, 12))), 'at rest no title is drawn: ' + title);
    const named = `Monitor3D.view.labels.filter(l => ['agent', 'subagent'].includes(Monitor3D.model.nodes.get(l.id).cls)).map(l => l.id)`;
    assert.deepEqual(await h.eval(named), [], 'at rest no agent is named');

    const agent = await h.eval(findNode("n => n.cls === 'agent' && n.kind === 'codex' && !!n.title"));
    assert.ok(agent, 'an agent with a title to point at');
    const title = await h.eval(`Monitor3D.model.nodes.get(${JSON.stringify(agent.id)}).title`);
    let a = await h.counters();
    await h.eval(CLEAR);
    await h.mouse('mouseMoved', agent.x, agent.y);
    await sleep(400);
    let b = await h.counters();
    const drawn = await h.eval('window.__drawn.texts');
    const shown = drawn.filter(t => t.text === title);
    assert.ok(shown.length > 0, 'pointed at: the title "' + title + '" is drawn');
    const box = await h.eval(`Monitor3D.view.labels.find(l => l.id === ${JSON.stringify(agent.id)})`);
    assert.equal(box.title, title);
    const t = shown[shown.length - 1];
    assert.ok(drawn.some(n => n.text === box.lines[0] && Math.abs(n.x - t.x) < .01 && n.y < t.y), 'task sits under the model and effort');
    assert.ok(b[0] - a[0] >= 1 && b[0] - a[0] <= 2, 'frames for pointing at it: ' + (b[0] - a[0]));
    assert.equal(await h.eval(overlapping), 0, 'the title clears the other captions');

    const away = await h.eval(EMPTY_POINT);
    assert.ok(away, 'an empty point on the canvas');
    await h.eval(CLEAR);
    a = await h.counters();
    await h.mouse('mouseMoved', away.x, away.y);
    await sleep(400);
    b = await h.counters();
    texts = (await h.eval('window.__drawn.texts')).map(x => x.text);
    assert.ok(!texts.includes(title), 'the pointer left: the title is gone');
    assert.deepEqual(await h.eval(named), [], 'and so is the name');
    assert.ok(b[0] - a[0] >= 1 && b[0] - a[0] <= 2, 'frames for leaving it: ' + (b[0] - a[0]));
    await sleep(1000);
    const c = await h.counters();
    assert.equal(c[0] - b[0], 0, 'and then frames stop');
    assert.equal(c[1] - b[1], 0);
    measured.titleOnPointer = { framesOn: b[0] - a[0] };
  });

  it('21. a pointed-at agent\'s caption is its model and effort, never its provider; the folder\'s code is not drawn, and two providers have two colours', T, async () => {
    await h.open();
    const scene = S.scene({ agents: 4 });
    await h.deliver(scene.message);
    await sleep(700);
    await h.eval(RECORD);
    await h.eval(CLEAR + '; Monitor3D.view.redraw.request("input")');
    await sleep(250);
    for (const [kind, name] of [['claude', ['Opus 5.5', 'XHIGH']], ['codex', ['GPT 6.2 Astra', 'MAX']]]) {
      const agent = await h.eval(findNode(`n => n.cls === 'agent' && n.kind === '${kind}'`));
      assert.ok(agent, 'an agent to point at: ' + kind);
      await h.mouse('mouseMoved', agent.x, agent.y);
      await sleep(250);
      assert.deepEqual(await h.eval(`(Monitor3D.view.labels.find(l => l.id === ${JSON.stringify(agent.id)}) || { lines: [] }).lines.slice(0, 2)`), name, kind);
    }
    await h.mouse('mouseMoved', 1, 1);
    const texts = (await h.eval('window.__drawn.texts')).map(t => t.text);      // everything drawn so far, both captions included
    assert.ok(!texts.some(t => /^(CLAUDE|CODEX)$/i.test(t)), 'no provider is named in the scene: ' + texts.join(' | '));
    for (const code of S.FOLDERS) assert.ok(!texts.some(t => t.toLowerCase().includes(code)), 'the folder code ' + code + ' is not drawn');
    // The two providers' colours, as the look gives them, are on the canvas around each agent.
    const found = await h.eval(`(() => {
      const v = Monitor3D.view, m = Monitor3D.model, out = {};
      const ctx = v.canvas.getContext('2d'), ratio = v.ratio;
      for (const hit of v.hit) {
        const n = m.nodes.get(hit.id);
        if (!n || n.cls !== 'agent') continue;
        const color = v.colorOf(n), want = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
        const data = ctx.getImageData(Math.round((hit.x - 20) * ratio), Math.round((hit.y - 20) * ratio), Math.round(40 * ratio), Math.round(40 * ratio)).data;
        let best = 999;
        for (let i = 0; i < data.length; i += 4) best = Math.min(best, Math.hypot(data[i] - want[0], data[i + 1] - want[1], data[i + 2] - want[2]));
        out[n.kind] = Math.min(out[n.kind] === undefined ? 999 : out[n.kind], best);
      }
      return { near: out, claude: v.look.palette.provider.claude, codex: v.look.palette.provider.codex };
    })()`);
    assert.notEqual(found.claude, found.codex);
    for (const kind of ['claude', 'codex']) assert.ok(found.near[kind] < 40, kind + '\'s colour is drawn at its agent: ' + JSON.stringify(found.near));
  });

  it('22. the legend: Agent and Subagent in a neutral colour, and the four providers with live counts', T, async () => {
    await h.open();
    const scene = S.scene({ agents: 4 });
    await h.deliver(scene.message);
    await sleep(500);
    for (const [kind, look] of [['dark', 'nexus'], ['light', 'glasshouse']]) {
      await h.deliver({ v: 1, type: 'look', kind });
      await sleep(150);
      const legend = await h.eval(`(() => {
        const heads = [...document.querySelectorAll('#legend-body h3')], at = heads.findIndex(x => /^Providers/.test(x.textContent));
        const grid = heads[at] && heads[at].nextElementSibling;
        const rows = grid ? [...grid.querySelectorAll('.legend-item')].map(r => r.textContent.trim()) : [];
        const agent = document.querySelector('#legend-body .legend-item canvas'), ctx = agent.getContext('2d'), d = ctx.getImageData(0, 0, agent.width, agent.height).data;
        let best = -1, rgb = null;
        for (let i = 0; i < d.length; i += 4) if (d[i + 3] > best) { best = d[i + 3]; rgb = [d[i], d[i + 1], d[i + 2]]; }
        return { head: heads[at] ? heads[at].textContent : '', rows, firstClass: agent.parentElement.textContent.trim(), color: agent.dataset.color, rgb, providers: Monitor3D.view.look.palette.provider, muted: Monitor3D.view.look.palette.muted };
      })()`);
      assert.equal(legend.head, 'Providers (the colour of an agent and its subagents)');
      const counts = { claude: 0, codex: 0, grok: 0, antigravity: 0, gemini: 0 };
      for (const n of scene.model.nodes.values()) if (n.cls === 'agent') counts[n.kind]++;
      assert.deepEqual(legend.rows, ['Claude (' + counts.claude + ')', 'Codex (' + counts.codex + ')', 'Grok (0)', 'Antigravity (0)', 'Gemini (0)'], look);
      assert.match(legend.firstClass, /^Agent \(4\)$/);
      assert.equal(legend.color, legend.muted, look + ': the Agent entry is drawn in the look\'s muted colour');
      for (const c of Object.values(legend.providers)) assert.ok(distance(legend.rgb, hexRgb(c)) > distance(legend.rgb, hexRgb(legend.muted)), look + ': the Agent swatch is nearer muted than ' + c);
    }
  });

  it('23. each agent\'s tile is labelled with its workspace, clear of every caption; with no workspace named the floor says AGENTS', T, async () => {
    await h.open();
    const scene = S.scene({ agents: 4 });
    await h.deliver(scene.message);
    await sleep(700);
    const expected = [...scene.model.sessions.values()].map(s => scene.model.nodes.get(s.agentId).space);
    for (const [kind, look] of [['dark', 'nexus'], ['light', 'glasshouse']]) {
      await h.deliver({ v: 1, type: 'look', kind });
      await sleep(300);
      const tiles = await h.eval('Monitor3D.view.tileLabels');
      // The look's lettering (NEXUS's capitals) stays in every theme: a theme is colours only.
      assert.deepEqual(tiles.map(t => t.text).sort(), expected.map(s => s.toUpperCase()).sort(), look);
      const clash = await h.eval(`(() => {
        const t = Monitor3D.view.tileLabels, c = Monitor3D.view.labels, meets = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        let n = 0; for (let i = 0; i < t.length; i++) { for (let j = i + 1; j < t.length; j++) if (meets(t[i], t[j])) n++; for (const b of c) if (meets(t[i], b)) n++; } return n;
      })()`);
      assert.equal(clash, 0, look + ': a tile label meets another or a caption');
    }
    await h.open();
    await h.deliver(S.scene({ agents: 4, named: false }).message);
    await sleep(700);
    await h.eval(RECORD);
    await h.eval(CLEAR + '; Monitor3D.view.redraw.request("input")');
    await sleep(250);
    assert.deepEqual(await h.eval('Monitor3D.view.tileLabels'), []);
    assert.ok((await h.eval('window.__drawn.texts')).some(t => t.text === 'AGENTS'), 'the floor keeps its title');
  });

  it('24. session.info: a new tab title reaches the inspector; a new workspace name relabels the tile', T, async () => {
    await h.open();
    const scene = S.scene({ agents: 4 });
    await h.deliver(scene.message);
    await sleep(600);
    const s = [...scene.model.sessions.values()][0], agent = scene.model.nodes.get(s.agentId);
    await h.eval(`Monitor3D.select(${JSON.stringify(agent.id)}, 'model')`);
    assert.equal(await h.eval(text('#inspector h2')), agent.title);
    assert.equal(await h.eval(text('#inspector .insp-class')), 'Claude · ' + agent.space);

    const info = { v: 1, t: scene.model.now + 1000, seq: scene.stream.lastSeq() + 1, agent: 'claude', session: s.session, ev: 'session.info', grade: 'derived', src: 'sessions-file', title: 'Ship the new invoice page', space: 'Billing Desk' };
    await h.deliver(S.eventRecords(scene.scope, [info]));
    await sleep(500);
    assert.equal(await h.eval(text('#inspector h2')), 'Ship the new invoice page');
    assert.equal(await h.eval(text('#inspector .insp-class')), 'Claude · Billing Desk');
    assert.ok((await h.eval('Monitor3D.view.tileLabels.map(t => t.text)')).includes('BILLING DESK'), 'the tile is relabelled');
    assert.deepEqual(h.errors, []);
  });

  it('25. a subagent opens its parent session and a tool opens nothing', T, async () => {
    await h.open();
    const scene = S.scene({ agents: 4 });
    await h.deliver(scene.message);
    await sleep(700);
    const focus = id => [{ v: 1, type: 'act', action: 'focus', target: { class: 'agent', id } }];
    const sessionAgent = id => scene.model.sessions.get(scene.model.nodes.get(id).owner).agentId;
    const keysTo = async id => { await h.eval(`document.getElementById(${JSON.stringify(id)}).focus()`); assert.equal(await h.eval('document.activeElement.id'), id, 'the keys go to #' + id); };

    // Focus still opens the parent session, while selection reads the subagent's record.
    const sub = [...scene.model.nodes.values()].find(n => n.cls === 'subagent' && !n.folded);
    assert.ok(sub, 'the scene has a standing subagent');
    const owner = sessionAgent(sub.id);
    assert.notEqual(owner, sub.id);
    assert.equal(await h.eval(`Monitor3D.model.nodes.has(${JSON.stringify(sub.id)})`), true);
    await h.eval(`Monitor3D.select(${JSON.stringify(sub.id)}, 'model')`);
    await keysTo('scene');
    await h.clearPosted();
    await h.key('Enter', 'Enter', 13, 2);
    await sleep(200);
    assert.deepEqual(await h.posted(), focus(owner), 'Ctrl+Enter on a subagent asks to show its session, once');
    assert.equal(await h.eval('Monitor3D.view.isolated'), null, 'Ctrl+Enter does not isolate');

    const picked = await h.eval(findNode("n => n.cls === 'subagent'"));
    assert.ok(picked, 'a subagent to double-click');
    await h.clearPosted();
    await h.dblclick(picked.x, picked.y);
    await sleep(400);
    let posted = await h.posted();
    assert.deepEqual(posted.filter(m => m.type === 'act'), focus(sessionAgent(picked.id)), 'a double-click on a subagent asks to show its session, once');
    assert.ok(posted.filter(m => m.type === 'select').length <= 1, 'one select for the two clicks of a double-click');
    assert.equal(posted.filter(m => !['act', 'select', 'call-details', 'thinking'].includes(m.type)).length, 0);
    assert.doesNotMatch(await h.eval(text('#inspector')), /Started by call|UTC/);
    assert.equal(await h.eval(`document.getElementById('inspector').textContent.includes(${JSON.stringify(scene.model.nodes.get(picked.id).sub.slice(0, 6))})`), false);

    // What the page posts comes from nav.act. A subagent whose session, or whose session's agent node, is not in the model asks for nothing.
    assert.deepEqual(await h.eval(`(() => {
      const N = MonitorNav, m = Monitor3D.model, sub = m.nodes.get(${JSON.stringify(sub.id)});
      return [
        N.act(sub, m),
        N.act(Object.assign({}, sub, { owner: 'claude:no-such-session' }), m),
        N.act(sub, { sessions: new Map([[sub.owner, { agentId: 'a:claude:no-such-agent' }]]), nodes: new Map() }),
        N.act(sub, null),
        N.act(undefined, m)
      ];
    })()`), [{ action: 'focus', class: 'agent', id: owner }, null, null, null, null]);

    // A tool selects its own readout and stops the previous session watch.
    const tool = await h.eval(findNode("n => n.cls === 'tool'"));
    assert.ok(tool, 'a tool to double-click');
    await h.clearPosted();
    await h.dblclick(tool.x, tool.y);
    await sleep(400);
    assert.deepEqual((await h.posted()).filter(m => m.type !== 'call-details'), [
      { v: 1, type: 'thinking', target: null }
    ]);
    await keysTo('scene');
    await h.clearPosted();
    await h.key('Enter', 'Enter', 13, 2);
    await sleep(200);
    assert.deepEqual(await h.posted(), [], 'Ctrl+Enter on a tool asks for nothing');

    // The scene help describes Ctrl+Enter.
    assert.match(await h.eval(text('#scene-help')), /Ctrl\+Enter opens the selected file or address, or focuses the selected session in Entomatica\./);
    await h.cdp.send('Emulation.setDeviceMetricsOverride', { width: 560, height: 720, deviceScaleFactor: 1, mobile: false });
    await h.eval(`Monitor3D.select(${JSON.stringify(sub.id)}, 'scene')`);
    await h.deliver({ v: 1, type: 'session-content', id: sub.id, messages: [], tools: [],
      commands: [{ command: 'node --test review.test.js', output: 'PASS first case\nPASS second case\n2 passed, 0 failed' }] });
    await h.eval('document.querySelector("[data-inspector-control=terminal]").click()');
    const compact = await h.eval(`({
      inspector: document.getElementById('inspector').getBoundingClientRect().bottom,
      output: document.querySelector('#inspector .activity-card > :last-child pre').getBoundingClientRect().bottom,
      scene: document.getElementById('scene').clientHeight,
      width: document.documentElement.scrollWidth
    })`);
    assert.ok(compact.output <= compact.inspector, 'the command output is visible in a narrow window');
    assert.ok(compact.scene >= 300, 'the compact readout keeps the scene usable');
    assert.equal(compact.width, 560);
    assert.deepEqual(h.errors, []);
  });

  it('26. with Motion on, a frame that only moves the dots along the lines shows what a whole frame at that moment shows', T, async () => {
    await h.open({ width: 1100, height: 700, state: { v: 1, motion: true } });
    await h.deliver(S.scene({ agents: 4 }).message);
    await sleep(500);
    const out = await h.eval(`(() => {
      const v = Monitor3D.view, c = v.canvas, real = v.redraw.now, T0 = real() + 100000;
      const pixels = ctx => ctx.getImageData(0, 0, c.width, c.height).data;
      // Every line starts a pulse at T0, in a whole frame; 300 ms later a frame moves only the dots.
      v.pulses.clear(); v.seenLinks.clear();
      v.redraw.now = () => T0; v.draw(new Set(['input']));
      const layered = !!v.layers, pulses = v.pulses.size;
      v.redraw.now = () => T0 + 300; v.draw(new Set(['motion']));
      const a = pixels(c.getContext('2d')), dots = v.layers ? v.layers.shown.length : 0;
      // The whole scene at T0 + 300, drawn directly on a canvas of the layers' kind (the page's own may rasterise otherwise).
      const keep = v.layers, main = v.ctx, off = new OffscreenCanvas(c.width, c.height);
      v.layers = null; v.noLayers = true; v.ctx = off.getContext('2d');
      try { v.draw(new Set(['input'])); } finally { v.ctx = main; v.noLayers = false; v.layers = keep; v.redraw.now = real; }
      const b = pixels(off.getContext('2d'));
      let much = 0;
      for (let i = 0; i < a.length; i += 4) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 40) much++;
      return { layered, pulses, dots, much };
    })()`);
    assert.ok(out.layered && out.pulses > 0 && out.dots > 0, 'dots moved on a layered frame: ' + JSON.stringify(out));
    // A dot is now drawn over the other lines, under the nodes and captions: where two cross, a few pixels differ.
    assert.ok(out.much < 200, 'pixels that differ much from a whole frame: ' + out.much);
    assert.deepEqual(h.errors, []);
  });

  it('27. Ctrl+F finds a node by part of its name: Enter selects it, Escape closes the box and selects nothing', T, async () => {
    await h.open({ width: 1100, height: 700 });
    await h.deliver(S.scene({ agents: 4 }).message);
    await sleep(300);
    // A file that is not folded into a stack, and a part of its name that no other node holds.
    const file = await h.eval(`(() => { const nodes = [...Monitor3D.model.nodes.values()];
      for (const n of nodes) { if (n.cls !== 'resource' || !n.file || n.folded) continue;
        const part = n.label.split('/').pop().slice(0, 6).toLowerCase();
        if (part.length >= 3 && nodes.filter(m => (m.label || '').toLowerCase().includes(part)).length === 1) return { id: n.id, part }; }
      return null; })()`);
    assert.ok(file, 'a file with a part of its name no other node has');
    await h.eval('document.getElementById("scene").focus()');
    await h.key('f', 'KeyF', 70, 2);
    await sleep(100);
    assert.deepEqual(await h.eval('[document.getElementById("find").hidden, document.activeElement.id]'), [false, 'find-input'], 'Ctrl+F opens the box with the focus in it');
    await h.cdp.send('Input.insertText', { text: file.part });
    await sleep(100);
    assert.equal(await h.eval('document.querySelectorAll("#find-list [role=option]").length'), 1, 'one match');
    await h.key('Enter', 'Enter', 13);
    await sleep(200);
    assert.deepEqual(await h.eval('[Monitor3D.state.selected, document.getElementById("find").hidden, document.activeElement.id]'), [file.id, true, 'scene'],
      'Enter selects the file, closes the box and gives the scene the focus back');
    await h.key('/', 'Slash', 191);
    await sleep(100);
    await h.cdp.send('Input.insertText', { text: 'no node has this name' });
    assert.equal(await h.eval('document.querySelector("#find-list .none") !== null'), true, 'a search with no match says so');
    await h.key('Escape', 'Escape', 27);
    await sleep(100);
    assert.deepEqual(await h.eval('[Monitor3D.state.selected, document.getElementById("find").hidden]'), [file.id, true], 'Escape closes the box and keeps the selection');
    assert.deepEqual(h.errors, []);
  });

  it('28. with no session anywhere the page offers the demo; the demo tab plays invented sessions and says nothing to the host', T, async () => {
    await h.open();
    await h.deliver(S.snapshotRecords(K.shop, M.create()));
    await sleep(200);
    assert.equal(await h.eval(visible('#demo-offer')), false, 'not while one workspace is chosen');
    await h.deliver(S.snapshotRecords('all', M.create()));
    await sleep(200);
    assert.equal(await h.eval(visible('#demo-offer')), true, 'offered when nothing is live anywhere');
    await h.clearPosted();
    await h.eval('document.getElementById("demo-offer").click()');
    assert.deepEqual(await h.posted(), [{ v: 1, type: 'demo' }]);
    await h.deliver(S.scene({ agents: 1, ms: 30000, scope: 'all' }).message);
    await sleep(200);
    assert.equal(await h.eval(visible('#demo-offer')), false, 'gone when a session is live');

    await h.open({ demo: true });
    await sleep(1500);
    const demo = await h.eval(`({ sessions: Monitor3D.model.sessions.size, banner: !!document.querySelector('.demo-banner'), offer: !document.getElementById('demo-offer').hidden,
      posted: window.__posted.length, chips: document.querySelectorAll('#chips button').length })`);
    assert.ok(demo.sessions >= 3, 'the story has its sessions: ' + JSON.stringify(demo));
    assert.deepEqual([demo.banner, demo.offer, demo.posted], [true, false, 0], 'a banner, no offer inside the demo, and nothing posted to the host');
    assert.ok(demo.chips >= 3, 'the story\'s workspaces are chips');
    assert.deepEqual(h.errors, []);
  });

  it('29. a replay tab shows the whole session, steps back to nothing and forward again, and says nothing to the host', T, async () => {
    const t0 = Date.now() - 10000;
    const events = [
      { v: 1, t: t0, agent: 'claude', session: 'rep-1', ws: 'w1', ev: 'session.start', root: { name: 'demo-shop' }, grade: 'exact' },
      { v: 1, t: t0 + 100, agent: 'claude', session: 'rep-1', ws: 'w1', ev: 'tool.start', call: 'c1', tool: 'Read', class: 'read', grade: 'exact' },
      { v: 1, t: t0 + 200, agent: 'claude', session: 'rep-1', ws: 'w1', ev: 'tool.end', call: 'c1', tool: 'Read', ok: true, ms: 100, grade: 'exact' },
      { v: 1, t: t0 + 300, agent: 'claude', session: 'rep-1', ws: 'w1', ev: 'tool.start', call: 'c2', tool: 'Edit', class: 'edit', grade: 'exact' },
      { v: 1, t: t0 + 400, agent: 'claude', session: 'rep-1', ws: 'w1', ev: 'resource.touch', call: 'c2', kind: 'file', op: 'write', path: 'src/app.js', grade: 'exact' },
      { v: 1, t: t0 + 500, agent: 'claude', session: 'rep-1', ws: 'w1', ev: 'tool.end', call: 'c2', tool: 'Edit', ok: true, ms: 200, grade: 'exact' }
    ];
    await h.open({ replay: { title: 'Fix the invented bug', agent: 'claude', events, cut: false, kind: 'dark' } });
    await sleep(400);
    const n = events.length;
    const at = () => h.eval(`({ sessions: Monitor3D.model.sessions.size, tools: [...Monitor3D.model.nodes.values()].filter(x => x.cls === 'tool').length,
      slider: document.getElementById('replay-at').value, max: document.getElementById('replay-at').max, readout: document.getElementById('replay-time').textContent,
      note: document.querySelector('.replay-note').textContent, offer: !document.getElementById('demo-offer').hidden, posted: window.__posted.length })`);
    const whole = await at();
    assert.deepEqual([whole.sessions, whole.slider, whole.max, whole.offer, whole.posted], [1, String(n), String(n), false, 0], JSON.stringify(whole));
    assert.ok(whole.tools >= 2 && whole.note.includes('Fix the invented bug') && whole.readout.endsWith(n + ' of ' + n), JSON.stringify(whole));
    await h.eval('WyReplay.seek(0)');
    await sleep(200);
    assert.equal((await at()).sessions, 0, 'back to the start: nothing yet');
    await h.eval(`WyReplay.seek(${n})`);
    await sleep(200);
    assert.equal((await at()).sessions, 1, 'and forward again');
    assert.deepEqual(h.errors, []);
  });

  it('30. on-demand double-click inspection zooms in and displays exact diffs, shell commands and MCP payloads directly on the 3D asset, then clears on close', T, async () => {
    await h.open({ width: 1280, height: 720 });
    const M = require('../media/model.js'), m = M.create();
    const b = { v: 1, agent: 'claude', session: 'insp-0001', ws: 'w1', grade: 'exact', src: 'hook:PreToolUse' };
    m.apply({ ...b, t: 1000, ev: 'session.start', root: { name: 'demo' }, model: 'claude-opus-5-5' });
    m.apply({ ...b, t: 1001, ev: 'turn.start', turn: 't1' });
    m.apply({ ...b, t: 1002, ev: 'tool.start', call: 'c-edit', tool: 'Edit', class: 'edit' });
    m.apply({ ...b, t: 1003, ev: 'resource.touch', call: 'c-edit', kind: 'file', op: 'write', path: 'src/cart/total.js' });
    m.apply({ ...b, t: 1004, ev: 'tool.end', call: 'c-edit', tool: 'Edit', ok: true, ms: 42 });
    m.apply({ ...b, t: 1005, ev: 'tool.start', call: 'c-bash', tool: 'Bash', class: 'execute' });
    m.apply({ ...b, t: 1006, ev: 'tool.end', call: 'c-bash', tool: 'Bash', ok: true, ms: 310 });
    m.apply({ ...b, t: 1007, ev: 'mcp.start', call: 'c-mcp', server: 'browser', tool: 'screenshot' });
    m.apply({ ...b, t: 1008, ev: 'mcp.end', call: 'c-mcp', server: 'browser', tool: 'screenshot', ok: true, ms: 190 });
    await h.deliver({ v: 1, type: 'records', scope: K.shop, records: [{ ctl: 'snapshot', epoch: 'e1', seq: 9, scope: K.shop, state: m.serialize() }] });
    await sleep(500);

    // Single-click does NOT open the on-asset 3D surface.
    const file = await h.eval(findNode("n => n.cls === 'resource' && n.file"));
    assert.ok(file, 'file node visible');
    await h.click(file.x, file.y);
    await sleep(250);
    assert.equal(await h.eval("!document.getElementById('asset-surface') || document.getElementById('asset-surface').hidden"), true, 'single-click leaves on-asset surface closed');

    // Double-clicking the file zooms in, shows loading during zoom, and renders exact diff on the asset when delivered.
    const dist0 = await h.eval('Monitor3D.view.camera.distance');
    await h.clearPosted();
    await h.dblclick(file.x, file.y);
    await sleep(450);
    assert.ok(await h.eval(`Monitor3D.view.camera.distance < ${dist0 * .6}`), 'zoomed right in on file');
    const histReq = (await h.posted()).find(msg => msg.type === 'file-history' && msg.target === file.id);
    const reqId = histReq ? histReq.request : await h.eval('(() => { const p = window.__posted.filter(m => m.type === "file-history" && m.target); return p[p.length - 1]?.request || 1; })()');
    await h.deliver({ v: 1, type: 'file-history', request: reqId, edits: [{ label: 'Edit src/cart/total.js', at: 1004, diff: '@@ -1,2 +1,2 @@\n-const tax = 0.05;\n+const tax = 0.07;\n' }] });
    await sleep(150);
    const fileCard = await h.eval(`(() => {
      const s = document.getElementById('asset-surface');
      return { hidden: s.hidden, id: s.dataset.assetId, text: s.textContent, added: s.querySelector('.added')?.textContent, removed: s.querySelector('.removed')?.textContent, hunk: s.querySelector('.hunk')?.textContent };
    })()`);
    assert.equal(fileCard.hidden, false);
    assert.equal(fileCard.id, file.id);
    assert.match(fileCard.text, /src\/cart/);
    assert.match(fileCard.added || '', /\+const tax = 0\.07;/);
    assert.match(fileCard.removed || '', /-const tax = 0\.05;/);
    assert.match(fileCard.hunk || '', /@@ -1,2 \+1,2 @@/);

    // Close button zooms back out and completely clears on-asset DOM.
    await h.eval('document.querySelector("#asset-surface [data-surface-control=close]").click()');
    await sleep(450);
    assert.equal(await h.eval("document.getElementById('asset-surface').hidden"), true);
    assert.equal(await h.eval("document.getElementById('asset-surface').childElementCount"), 0, 'closed surface retains zero detail DOM');
    assert.ok(Math.abs((await h.eval('Monitor3D.view.camera.distance')) - dist0) < 5, 'zoomed back out to overview');

    // Double-clicking a Bash tool zooms in and renders the exact command & output directly on the 3D asset.
    const bash = await h.eval(findNode("n => n.cls === 'tool' && n.tool === 'Bash'"));
    assert.ok(bash, 'Bash tool visible');
    await h.clearPosted();
    await h.dblclick(bash.x, bash.y);
    await sleep(450);
    const callReq = (await h.posted()).find(msg => msg.type === 'call-details' && msg.target);
    assert.ok(callReq, 'call-details requested on demand');
    await h.deliver({ v: 1, type: 'call-details', request: callReq.request, presentation: { type: 'terminal', sections: [{ label: 'Command', text: 'npm test', kind: 'code' }, { label: 'Output', text: '14 passed', kind: 'code' }] } });
    await sleep(150);
    const bashText = await h.eval("document.getElementById('asset-surface').textContent");
    assert.match(bashText, /npm test/);
    assert.match(bashText, /14 passed/);

    // Close, then double-click MCP server: renders port chips + MCP payload.
    await h.eval('document.querySelector("#asset-surface [data-surface-control=close]").click()');
    await sleep(450);
    const mcp = await h.eval(findNode("n => n.cls === 'mcp'"));
    assert.ok(mcp, 'MCP server visible');
    await h.clearPosted();
    await h.dblclick(mcp.x, mcp.y);
    await sleep(450);
    const mcpReq = (await h.posted()).find(msg => msg.type === 'call-details' && msg.target);
    assert.ok(mcpReq, 'MCP call-details requested on demand');
    await h.deliver({ v: 1, type: 'call-details', request: mcpReq.request, input: '{"fullPage":true}', output: 'saved shot.png' });
    await sleep(150);
    const mcpText = await h.eval("document.getElementById('asset-surface').textContent");
    assert.match(mcpText, /screenshot · 1/);
    assert.match(mcpText, /saved shot\.png/);

    // Escape closes cleanly and leaves 0 idle frames.
    await h.eval("document.getElementById('scene').focus()");
    await h.key('Escape', 'Escape', 27);
    await sleep(450);
    const framesBefore = await h.eval('Monitor3D.view.stats.frames');
    await sleep(400);
    assert.equal(await h.eval('Monitor3D.view.stats.frames'), framesBefore, '0 frames at rest after closing on-asset inspection');
    assert.deepEqual(h.errors, []);
  });

  it('31. Combo 1 folder drawers: compacts a 20-file job into 6 active front files + drawers, click fans out in 3D, double-click inspects folder/files, and Ctrl+F auto-expands collapsed files', T, async () => {
    await h.open({ width: 1280, height: 720 });
    const M = require('../media/model.js'), m = M.create();
    const b = { v: 1, agent: 'claude', session: 'drawer-0001', ws: 'w1', grade: 'exact', src: 'hook:PreToolUse' };
    m.apply({ ...b, t: 1000, ev: 'session.start', root: { name: 'big-repo' }, model: 'claude-opus-5-5' });
    m.apply({ ...b, t: 1001, ev: 'turn.start', turn: 't1' });
    m.apply({ ...b, t: 1002, ev: 'tool.start', call: 'c1', tool: 'Edit', class: 'edit' });
    let t = 1010;
    const files = [
      ...Array.from({ length: 5 }, (_, i) => ['docs/doc-' + i + '.md', 'read']),
      ...Array.from({ length: 5 }, (_, i) => ['test/spec-' + i + '.test.js', 'read']),
      ...Array.from({ length: 5 }, (_, i) => ['src/api/handler-' + i + '.js', i === 0 ? 'write' : 'read']),
      ...Array.from({ length: 5 }, (_, i) => ['src/ui/card-' + i + '.tsx', 'write'])
    ];
    for (const [p, op] of files) m.apply({ ...b, t: t++, ev: 'resource.touch', call: 'c1', kind: 'file', op, path: p });
    m.apply({ ...b, t: t++, ev: 'tool.end', call: 'c1', ok: true, ms: 90 });
    await h.deliver({ v: 1, type: 'records', scope: K.shop, records: [{ ctl: 'snapshot', epoch: 'e1', seq: 30, scope: K.shop, state: m.serialize() }] });
    await sleep(500);

    // 20 files compacted: 6 hot front files + 3 collapsed drawers (9 standing resources total), Legend still counts all 20 files.
    const summary = await h.eval(`(() => {
      const res = Monitor3D.model.standing().filter(n => n.cls === 'resource');
      const legendFiles = [...document.querySelectorAll('#legend-body .legend-item')].find(r => r.textContent.startsWith('Files'))?.textContent;
      return { total: res.length, hot: res.filter(n => n.file).length, drawers: res.filter(n => n.drawer).map(d => d.label), legendFiles };
    })()`);
    assert.equal(summary.hot, 6);
    assert.equal(summary.drawers.length, 3, 'three collapsed folder drawers: ' + summary.drawers.join(', '));
    assert.equal(summary.total, 9);
    assert.equal(summary.legendFiles, 'Files (20)', 'legend preserves full file count across collapsed drawers');

    // Single-clicking a collapsed drawer fans its files out into the 3D scene and lists them in the inspector.
    const apiDrawer = await h.eval(findNode("n => n.drawer && n.folder === 'src/api'"));
    assert.ok(apiDrawer, 'src/api drawer visible');
    await h.click(apiDrawer.x, apiDrawer.y);
    await sleep(300);
    assert.equal(await h.eval(`Monitor3D.model.nodes.get(${JSON.stringify(apiDrawer.id)}).drawerOpen`), true, 'click expanded src/api drawer');
    assert.ok(await h.eval("Monitor3D.view.hit.some(x => x.id.endsWith('src/api/handler-0.js'))"), 'fanned-out file is pickable in 3D');
    assert.match(await h.eval(text('#inspector')), /Folder drawer.*handler-0\.js/);

    // Double-clicking a drawer zooms in, displays its files on #asset-surface, and clicking a file jumps right into its diff.
    await h.dblclick(apiDrawer.x, apiDrawer.y);
    await sleep(450);
    assert.equal(await h.eval("document.getElementById('asset-surface').dataset.assetId"), apiDrawer.id);
    assert.match(await h.eval("document.getElementById('asset-surface').textContent"), /handler-0\.js/);
    await h.clearPosted();
    await h.eval('document.querySelector("#asset-surface [data-file-id$=\\"src/api/handler-0.js\\"]").click()');
    await sleep(450);
    const targetId = 'r:claude:drawer-0001:file:src/api/handler-0.js';
    assert.equal(await h.eval("document.getElementById('asset-surface').dataset.assetId"), targetId, 'clicking file inside drawer jumps to on-asset diff');
    const histReq = (await h.posted()).find(msg => msg.type === 'file-history' && msg.target === targetId);
    assert.ok(histReq, 'file-history requested on demand when jumping into file');
    await h.deliver({ v: 1, type: 'file-history', request: histReq.request, edits: [{ label: 'Edit handler-0.js', at: 1020, diff: '-old()\n+new()\n' }] });
    await sleep(150);
    assert.match(await h.eval("document.getElementById('asset-surface').textContent"), /\+new\(\)/);

    // Close inspection, then Ctrl+F a file inside a STILL-COLLAPSED drawer (docs/doc-0.md) -> auto-expands docs drawer!
    await h.eval("document.getElementById('scene').focus()");
    await h.key('Escape', 'Escape', 27);
    await sleep(400);
    const docsId = 'r:claude:drawer-0001:file:docs/doc-0.md';
    assert.equal(await h.eval(`Monitor3D.model.nodes.get(${JSON.stringify(docsId)}).folded`), true, 'docs/doc-0.md starts collapsed');
    await h.key('f', 'KeyF', 70, 2);
    await h.eval("const i = document.getElementById('find-input'); i.value = 'doc-0.md'; i.dispatchEvent(new Event('input'));");
    await sleep(150);
    await h.key('Enter', 'Enter', 13);
    await sleep(300);
    assert.equal(await h.eval('Monitor3D.state.selected'), docsId, 'Ctrl+F selected collapsed file');
    assert.equal(await h.eval(`Monitor3D.model.nodes.get(${JSON.stringify(docsId)}).folded`), false, 'Ctrl+F auto-expanded its folder drawer');
    assert.equal(await h.eval('document.querySelectorAll("select, input:not([type=color]):not(#find-input), textarea, form, [contenteditable]").length'), 0);
    assert.deepEqual(h.errors, []);
  });

  it('screenshots of NEXUS in both its themes at 1280 x 720, with 4 agents and three workspace chips', T, async () => {
    const wanted = process.env.WYARDEN_PAGE_SHOTS, dir = wanted ? path.resolve(wanted) : fs.mkdtempSync(path.join(os.tmpdir(), 'wym-shots-'));
    fs.mkdirSync(dir, { recursive: true });
    try {
      const files = [];
      for (const [kind, look] of [['dark', 'nexus'], ['light', 'glasshouse']]) {
        await h.open({ width: 1280, height: 720 });
        await h.deliver({ v: 1, type: 'look', kind });
        await h.deliver(S.hub('up', 'hub', { state: 'missing', folders: 2, installed: 0 }));
        await h.deliver(S.workspaces({ scope: K.shop, here: [K.shop], hidden: 1 }));
        await h.deliver(S.scene({ agents: 4 }).message);
        await sleep(500);
        await h.eval("(() => { const all = [...Monitor3D.model.nodes.values()]; const n = all.find(n => n.cls === 'agent' && n.status === 'needs') || all.find(n => n.cls === 'agent' && n.open) || all.find(n => n.cls === 'agent'); Monitor3D.select(n.id, 'model'); })()");
        await sleep(400);
        assert.ok(await h.eval("Monitor3D.view.hit.some(x => Monitor3D.model.nodes.get(x.id).cls === 'subagent')"), 'a subagent is on screen');
        assert.ok(await h.eval("new Set(Monitor3D.view.hit.map(x => Monitor3D.model.nodes.get(x.id)).filter(n => n.cls === 'agent').map(n => n.kind)).size >= 2"), 'two providers are on screen');
        files.push(await h.screenshot(path.join(dir, 'page-' + look + '.png')));
        // The same scene with the real pointer on an agent that is not selected, so its tab's title shows.
        const agent = await h.eval(findNode("n => n.cls === 'agent' && !!n.title && n.id !== Monitor3D.state.selected"));
        await h.mouse('mouseMoved', agent.x, agent.y);
        await sleep(400);
        assert.ok(await h.eval(`Monitor3D.view.labels.some(l => l.id === ${JSON.stringify(agent.id)} && l.title)`), 'the title is shown');
        files.push(await h.screenshot(path.join(dir, 'page-' + look + '-pointer.png')));
        await h.mouse('mouseMoved', 1, 1);
      }
      for (const file of files) assert.ok(fs.statSync(file).size > 20000, file + ' is a real picture');
      measured.screenshots = wanted ? files : 'taken and removed (set WYARDEN_PAGE_SHOTS to keep them)';
      assert.deepEqual(h.errors, []);
    } finally {
      if (!wanted) fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
