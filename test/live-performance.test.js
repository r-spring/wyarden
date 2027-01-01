'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../media/model.js');
const H = require('../media/host-feed.js');
const E = require('../media/engine.js');
const nexus = require('../media/look-nexus.js');
const { createHubCore } = require('../lib/hub-core.js');
const { createMockCanvas } = require('../tools/bench.js');

const base = { v: 1, agent: 'claude', session: 'live-files', ws: 'w1', grade: 'exact', src: 'hook:PreToolUse' };
const key = base.agent + ':' + base.session;
const file = (i, t, op = 'read') => ({ ...base, t, ev: 'resource.touch', call: 'c', kind: 'file', op, path: 'src/' + i + '.js' });

test('the hub retains the same files and history as the page without collecting redraw queues', () => {
  const timers = new Set();
  const core = createHubCore({
    now: () => 24,
    schedule(fn) { timers.add(fn); return () => timers.delete(fn); }
  });
  const records = [];
  core.setBoards([{ board_id: base.ws, name: 'One', active: true, trusted: true }]);
  core.attachViewer('view', 'all');
  core.onSend = (_, msg) => { if (msg.type === 'records') records.push(...msg.records); };
  const events = [{ ...base, t: 1, ev: 'session.start' }, { ...base, t: 2, ev: 'tool.start', tool: 'Read', call: 'c' }];
  for (let i = 0; i < 12; i++) events.push(file(i, 10 + i));
  events.push(file(3, 20, 'write'), file(4, 13, 'search'), { ...file(0, 22), path: { name: 'outside.js' } },
    { ...base, ev: 'tool.end', t: 23, call: 'c', tool: 'Read', ok: true });
  for (const e of events) core.ingestEvent(base.ws, e);
  assert.equal(records.length, events.length);
  const page = M.create(), feed = H.create({ postMessage() {} }, { window: {} });
  const refreshes = [];
  feed.subscribe(e => page.apply(e));
  feed.onDrop = id => page.drop(id);
  feed.onRecordsEnd = () => refreshes.push(page.nodes.size);
  const message = { v: 1, type: 'records', scope: 'all', records };
  feed.handle(message);
  assert.deepEqual(refreshes, [page.nodes.size]);
  assert.equal(page.sessions.get(key).history.length, 1);
  assert.ok(page.takeClosed().length);
  const ids = page.cell(0, 'resource').slots;
  assert.equal(ids[8], null);
  assert.deepEqual(ids.slice(1, 4).map(id => page.nodes.get(id).short), ['11.js', '3.js', '10.js']);
  for (const model of [core.models.get('all'), core.models.get(base.ws)]) {
    assert.equal(model.serialize(), page.serialize());
    assert.equal(model.nodes.get(ids[2]).members.get('3.js').writes, 1);
    assert.equal(model.takeClosed().length, 0);
    const copy = M.load(model.serialize());
    assert.equal(copy.serialize(), page.serialize());
    assert.equal(copy.takeChanges().ids.size, page.nodes.size);
  }
  records.length = 0;
  core.ingestEvent(base.ws, { ...base, t: 24, ev: 'session.end' });
  for (const fn of timers) fn();
  feed.handle(message);
  assert.equal(feed.errors, 0);
  assert.equal(refreshes.length, 2);
  assert.equal(page.nodes.size, 0);
  for (const model of core.models.values()) {
    assert.equal(model.nodes.size, 0);
    assert.equal(model.changed.size, 0);
  }
});

test('live data backs off for slow frames while input bypasses the delay', () => {
  let now = 0, delay, cost = 3;
  const frames = [];
  const redraw = new E.Redraw(() => { now += cost; }, {
    now: () => now, raf: fn => frames.push(fn), setTimeout: (_, ms) => { delay = ms; return 1; }
  });
  redraw.request('data');
  frames.shift()();
  redraw.request('data');
  assert.ok(delay > 0 && delay <= 50);
  assert.equal(frames.length, 0);
  redraw.request('input');
  cost = 60;
  frames.shift()();
  assert.equal(redraw.gap, 100);
});

test('motion frames leave pending scene changes together until the data deadline', () => {
  const frames = [], seen = [];
  let now = 0, projections = 0, timer;
  const redraw = new E.Redraw(reasons => seen.push([...reasons]), {
    now: () => now, raf: fn => frames.push(fn), setTimeout: fn => { timer = fn; return 1; }
  }, () => { projections++; redraw.request('input'); });
  redraw.request('data');
  frames.shift()();
  assert.equal(frames.length, 0, 'camera fitting is part of the data frame');
  now += 1;
  redraw.request('motion');
  redraw.request('data');
  redraw.request('decay');
  frames.shift()();
  assert.equal(projections, 1);
  now += redraw.gap;
  timer();
  frames.shift()();
  assert.equal(projections, 2);
  assert.deepEqual(seen, [['data', 'input'], ['motion'], ['data', 'decay', 'input']]);
  assert.equal(frames.length, 0);
});

test('full-resolution motion buffers live only while a dot is travelling', () => {
  let now = 0;
  const model = M.create(), canvas = createMockCanvas();
  const old = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    constructor(w, h) { Object.assign(this, createMockCanvas(), { width: w, height: h }); }
  };
  try {
    const view = new E.View(canvas, { model, look: nexus, env: { now: () => now, raf() {}, setTimeout: () => 1 } });
    view.setSize(1280, 720, 2);
    view.setMotion(true);
    model.apply({ ...base, t: 1, ev: 'session.start' });
    view.frame();
    view.draw(new Set(['input']));
    assert.equal(view.layers, null);
    model.apply({ ...base, t: 2, ev: 'tool.start', tool: 'Read', call: 'c' });
    view.draw(new Set(['data']));
    const { under, over } = view.layers;
    assert.equal(under.canvas.width, 2560);
    assert.equal(over.canvas.height, 1440);
    now += E.GLOW_MS + 1;
    view.draw(new Set(['motion']));
    assert.equal(view.layers, null);
    assert.equal(under.canvas.width + over.canvas.width, 0);
    assert.equal(model.links.size, 1);
    view.draw(new Set(['input']));
    assert.equal(view.layers, null);
  } finally {
    if (old === undefined) delete globalThis.OffscreenCanvas; else globalThis.OffscreenCanvas = old;
  }
});
