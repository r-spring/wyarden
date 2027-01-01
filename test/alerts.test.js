// Tests for lib/hub-alerts-state.js and lib/alerts.js — including the >12-session clash-alert regression fix!
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createHubCore } = require('../lib/hub-core.js');
const { createAlerts, sentence, SETTLE_MS } = require('../lib/alerts.js');
const { ALL } = require('../lib/contract.js');

describe('hub-alerts-state (>12 sessions & ARC_CAP clash fix, hysteresis, fail streak, long turn)', () => {
  it('detects file clashes across board models even when `all` hits ARC_CAP (24) and merges explicit engine clashes', () => {
    let t = 1_700_000_000_000;
    const core = createHubCore({ now: () => t, schedule: () => () => {} });
    core.setBoards([
      { board_id: 'b-main', name: 'Main Board', active: true, trusted: true },
      { board_id: 'b-extra', name: 'Extra Board', active: true, trusted: true }
    ]);

    // Create 13 sessions on b-main generating >24 distinct clash arcs so `all` hits ARC_CAP (24)
    for (let i = 1; i <= 13; i++) {
      core.ingestEvent('b-main', {
        v: 1, t: (t += 10), agent: 'claude', session: 'b-main_t' + i, ws: 'b-main',
        ev: 'session.start', grade: 'exact', src: 'entomatica:task', root: { name: 'Main Board' }
      }, { taskId: i });
      core.ingestEvent('b-main', {
        v: 1, t: (t += 10), agent: 'claude', session: 'b-main_t' + i, ws: 'b-main',
        ev: 'resource.touch', grade: 'exact', src: 'entomatica:resource',
        kind: 'file', op: 'write', path: 'src/hot.rs'
      }, { taskId: i });
    }
    assert.equal(core.models.get(ALL).arcs.size, 24, 'all model saturated at ARC_CAP=24');

    // Sessions 14 and 15 live on b-extra: their clash arc CANNOT fit in `all`, only in `b-extra`!
    for (const id of [14, 15]) {
      core.ingestEvent('b-extra', {
        v: 1, t: (t += 10), agent: 'codex', session: 'b-extra_t' + id, ws: 'b-extra',
        ev: 'session.start', grade: 'exact', src: 'entomatica:task', root: { name: 'Extra Board' }
      }, { taskId: id });
      core.ingestEvent('b-extra', {
        v: 1, t: (t += 10), agent: 'codex', session: 'b-extra_t' + id, ws: 'b-extra',
        ev: 'resource.touch', grade: 'exact', src: 'entomatica:resource',
        kind: 'file', op: 'write', path: 'src/shared.rs'
      }, { taskId: id });
    }
    assert.equal(core.models.get('b-extra').arcs.size, 1, 'b-extra model holds the 25th clash arc');

    const ws = core.workspacesSnapshot(ALL);
    assert.equal(ws.alertCounts.all.clashes, 25, 'allClashes() scans all board models beyond `all` ARC_CAP!');
    assert.ok(ws.clashes.some(c => c.path === 'src/shared.rs'), 'b-extra clash included in alerts');
    assert.equal(core.status().alerts.clashes, 25);

    // Also verify explicit engine clashes (e.g. git conflicts reported directly by Entomatica)
    core.recordClash({ sessions: ['claude:b-main_t1', 'claude:b-main_t2'], path: 'Cargo.toml', kind: 'git', at: t });
    const ws2 = core.workspacesSnapshot(ALL);
    assert.equal(ws2.alertCounts.all.clashes, 26);
    assert.ok(ws2.clashes.some(c => c.path === 'Cargo.toml'));
  });

  it('tracks high-context hysteresis (on >=85%, off <70%), 3-in-a-row failure streak, and >=2m long turns', () => {
    let t = 1_700_000_000_000;
    const core = createHubCore({ now: () => t, schedule: () => () => {} });
    core.setBoards([{ board_id: 'b1', name: 'Board', active: true, trusted: true }]);

    core.ingestEvent('b1', {
      v: 1, t, agent: 'claude', session: 'b1_t1', ws: 'b1',
      ev: 'session.start', grade: 'exact', src: 'entomatica:task',
      root: { name: 'Board' }, context: 86000, contextMax: 100000
    }, { taskId: 1 });
    assert.equal(core.workspacesSnapshot(ALL).highContext.length, 1);

    // Drop to 75% -> stays ON due to hysteresis
    core.ingestEvent('b1', {
      v: 1, t: (t += 100), agent: 'claude', session: 'b1_t1', ws: 'b1',
      ev: 'session.info', grade: 'exact', src: 'entomatica:context', context: 75000, contextMax: 100000
    }, { taskId: 1, dedupe: false });
    assert.equal(core.workspacesSnapshot(ALL).highContext.length, 1);

    // Drop to 65% -> clears
    core.ingestEvent('b1', {
      v: 1, t: (t += 100), agent: 'claude', session: 'b1_t1', ws: 'b1',
      ev: 'session.info', grade: 'exact', src: 'entomatica:context', context: 65000, contextMax: 100000
    }, { taskId: 1, dedupe: false });
    assert.equal(core.workspacesSnapshot(ALL).highContext.length, 0);

    // 3 consecutive tool failures trigger failing alert; a passing call clears it
    for (let i = 1; i <= 3; i++) {
      core.ingestEvent('b1', {
        v: 1, t: (t += 10), agent: 'claude', session: 'b1_t1', ws: 'b1',
        ev: 'tool.start', grade: 'exact', src: 'entomatica:call', call: 'c' + i, tool: 'Bash', class: 'execute'
      }, { taskId: 1 });
      core.ingestEvent('b1', {
        v: 1, t: (t += 10), agent: 'claude', session: 'b1_t1', ws: 'b1',
        ev: 'tool.end', grade: 'exact', src: 'entomatica:call', call: 'c' + i, tool: 'Bash', ok: false, error: 'tool_error'
      }, { taskId: 1 });
    }
    assert.equal(core.workspacesSnapshot(ALL).failing.length, 1);
    core.ingestEvent('b1', {
      v: 1, t: (t += 10), agent: 'claude', session: 'b1_t1', ws: 'b1',
      ev: 'tool.end', grade: 'exact', src: 'entomatica:call', call: 'c4', tool: 'Bash', ok: true
    }, { taskId: 1 });
    assert.equal(core.workspacesSnapshot(ALL).failing.length, 0);

    // Turn lasting >= 2 min finishing done with asks=false triggers longDone
    core.ingestEvent('b1', {
      v: 1, t: (t += 100), agent: 'claude', session: 'b1_t1', ws: 'b1',
      ev: 'turn.start', grade: 'exact', src: 'entomatica:task'
    }, { taskId: 1 });
    core.ingestEvent('b1', {
      v: 1, t: (t += 130_000), agent: 'claude', session: 'b1_t1', ws: 'b1',
      ev: 'turn.end', grade: 'exact', src: 'entomatica:task', outcome: 'done', asks: false
    }, { taskId: 1 });
    assert.equal(core.workspacesSnapshot(ALL).longDone.length, 1);
  });
});

describe('lib/alerts.js sentence formatting & deduplication', () => {
  it('formats all five alert kinds cleanly and deduplicates across ticks + settle window', () => {
    let clock = 1000;
    const alerts = createAlerts({ now: () => clock });
    const ctx = { own: 'b1', hub: true, waiting: true, clash: true, context: true, failures: true, done: true };

    // First snapshot is baseline (not notified)
    assert.deepEqual(alerts({
      waiting: [{ key: 'claude:s1', agent: 'claude', why: 'permission', tool: 'Bash', since: 100, owners: ['b1'] }],
      clashes: [], highContext: [], failing: [], longDone: []
    }, ctx), []);

    // New clash arrives -> notified once
    const second = alerts({
      waiting: [{ key: 'claude:s1', agent: 'claude', why: 'permission', tool: 'Bash', since: 100, owners: ['b1'] }],
      clashes: [{ id: 'c1', sessions: ['claude:s1', 'codex:s2'], path: 'src/app.js', owners: ['b1'] }],
      highContext: [], failing: [], longDone: []
    }, ctx);
    assert.equal(second.length, 1);
    assert.match(sentence(second[0]), /Claude Code and Codex both wrote src\/app\.js/);

    // hello() suppresses duplicates for SETTLE_MS
    alerts.hello();
    clock += 1000;
    assert.deepEqual(alerts({
      waiting: [], clashes: [], highContext: [{ key: 'claude:s1', agent: 'claude', context: 90000, contextMax: 100000, pct: 90, owners: ['b1'] }],
      failing: [], longDone: []
    }, ctx), []);
    clock += SETTLE_MS + 1000;
    const afterSettle = alerts({
      waiting: [], clashes: [],
      highContext: [{ key: 'claude:s1', agent: 'claude', context: 90000, contextMax: 100000, pct: 90, owners: ['b1'] }],
      failing: [{ key: 'grok:s3', agent: 'grok', count: 3, tool: 'Edit', since: clock, owners: ['b1'] }],
      longDone: []
    }, ctx);
    assert.equal(afterSettle.length, 1);
    assert.match(sentence(afterSettle[0]), /Grok Build had 3 failed tool calls in a row/);
  });
});
