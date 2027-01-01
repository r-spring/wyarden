#!/usr/bin/env node
// Run once per revision with node --expose-gc tools/bench-live.js. No editor, disk data or rendering.
// Two synthetic workloads exercise the page and the session store independently. See CONTRIBUTING.md for units.
'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const v8 = require('node:v8');
const { buildSceneModel } = require('./bench.js');
const { createHubCore } = require('../lib/hub-core.js');
const M = require('../media/model.js');
const H = require('../media/host-feed.js');
const chips = require('../media/page-chips.js');

const heap = () => process.memoryUsage().heapUsed;
const allocated = () => v8.getHeapStatistics().total_allocated_bytes;
const digest = text => createHash('sha256').update(text).digest('hex');
function measure(work) {
  global.gc();
  const base = heap(), bytes = allocated(), start = performance.now();
  work();
  const ms = performance.now() - start, heapDelta = heap() - base;
  return { ms, heapDelta, allocated: bytes === undefined ? null : allocated() - bytes };
}

function calls(agent, session, start, count) {
  const common = { v: 1, agent, session, ws: 'w1', grade: 'exact', src: 'hook:PreToolUse' };
  const records = [];
  for (let i = 0; i < count; i++) {
    const call = 'live-' + i, t = start + i * 100;
    records.push({ ...common, t, ev: 'tool.start', call, tool: 'Read' },
      { ...common, t: t + 1, ev: 'resource.touch', call, kind: 'file', op: 'read', path: 'src/lib/module-' + i + '.js' },
      { ...common, t: t + 20, ev: 'tool.end', call, tool: 'Read', ok: true, ms: 20, src: 'hook:PostToolUse' });
  }
  return records;
}

function page() {
  const text = buildSceneModel(500).serialize();
  let model, shown, projections = 0;
  const filters = chips.normalizeFilters(), open = new Set();
  const project = () => {
    projections++;
    shown = chips.groupFileDrawers(chips.filterModel(model, filters, []), open);
  };
  const snapshot = measure(() => { model = M.load(text); project(); });
  assert.equal(model.serialize(), text);
  const sessions = [...model.sessions.values()];
  assert.equal(sessions.length, 12);
  const records = sessions.flatMap(s => calls(s.kind, s.session, model.now + 100, 1));
  const feed = H.create({ postMessage() {} }, { window: {} });
  // Also usable with the original feed, where the page projected after each event.
  const batched = 'onRecordsEnd' in feed;
  feed.subscribe(event => { model.apply(event); if (!batched) project(); });
  if (batched) feed.onRecordsEnd = project;
  const before = model.counts.events;
  projections = 0;
  const burst = measure(() => feed.handle({ v: 1, type: 'records', scope: 'all', records }));
  assert.equal(feed.errors, 0);
  assert.equal(model.counts.events - before, records.length);
  return { snapshot, snapshotBytes: Buffer.byteLength(text), burst, records: records.length, projections,
    nodes: model.nodes.size, standing: shown.standing().length, state: digest(shown.serialize()) };
}

// Keep 12 sessions open after 24 cohorts have run and expired. Include both hub models,
// duplicate tracking, and the last cohort's actual histories in the retained heap delta.
function hub() {
  const agent = 'claude', t = 1800000000000;
  const pending = new Set();
  const core = createHubCore({ now: () => t,
    schedule(fn) { pending.add(fn); return () => pending.delete(fn); } });
  const active = core.models.get('all');
  core.setBoards([{ board_id: 'w1', name: 'One', active: true, trusted: true }]);
  function cohort(round) {
    for (let i = 0; i < 12; i++) {
      const session = 'live-session-' + round + '-' + i;
      const common = { v: 1, agent, session, ws: 'w1', grade: 'exact', src: 'hook:SessionStart' };
      const events = [{ ...common, t, ev: 'session.start' }, ...calls(agent, session, t + 1, 36)];
      if (round < 24) events.push({ ...common, t: t + 4000, ev: 'session.end', src: 'hook:SessionEnd' });
      for (const event of events) core.ingestEvent('w1', event);
    }
    for (const fn of pending) fn();
    pending.clear();
  }
  global.gc();
  const base = heap(), start = performance.now();
  for (let i = 0; i <= 24; i++) cohort(i);
  const ms = performance.now() - start;
  global.gc();
  const retained = heap() - base;
  const { events, sessions } = core.status();
  assert.equal(events.rejected, 0);
  assert.equal(sessions.known, 12);
  assert.equal(events.applied, 24 * 12 * 110 + 12 * 109);
  return { ms, retained, events: events.applied, sessions: sessions.known, nodes: active.nodes.size,
    changedIds: active.changed.size, state: digest(active.serialize()) };
}

if (require.main === module) {
  assert.ok(global.gc, 'Pass --expose-gc to measure heap changes.');
  console.log(JSON.stringify({ node: process.version, page: page(), hub: hub() }, null, 2));
}
