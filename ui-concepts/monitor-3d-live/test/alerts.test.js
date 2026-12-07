'use strict';
// The editor's alerts: what the hub lists in a `workspaces` message (lib/hub-core.js), and what one window tells
// from it (lib/alerts.js). Invented sessions and paths only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHubCore } = require('../lib/hub-core.js');
const { createAlerts, sentence, SETTLE_MS } = require('../lib/alerts.js');
const contract = require('../lib/contract.js');
const { MonitorView, checkSetting, ALERT_SETTING, ALERT_CHOICES } = require('../lib/view.js');

const P = '/home/example/proj', OTHER = '/home/example/other';
const rootOf = cwd => (cwd ? { root: cwd, real: cwd, ws: contract.wsKey(cwd), name: contract.flavour(cwd).basename(cwd) } : null);
const kP = contract.wsKey(P);

function hub(opts = {}) {
  let t = 1800000000000;
  const normaliser = {
    feed(p, o) {
      const agent = p.agent || 'claude';
      const events = (p.events || []).map(e => Object.assign({ v: 1, t: o.t, agent, session: p.session, ws: contract.wsKey(p.cwd), grade: 'exact', src: 'hook:Test' }, e));
      return { agent, session: p.session, key: agent + ':' + p.session, cwd: p.cwd, root: rootOf(p.cwd), source: 'hook', events };
    },
    forget() {}
  };
  const core = createHubCore({ normaliser, now: () => t, schedule: () => () => {}, rootInfo: rootOf, epoch: 'abcd1234', ...opts });
  const sent = [];
  core.onSend = (id, message) => sent.push({ id, message });
  return { core, sent, now: () => t, tick: ms => { t += ms; }, last: id => sent.filter(x => x.id === id && x.message.type === 'workspaces').at(-1)?.message };
}

test('the hub lists waiting sessions, with why, the tool and the windows that own them; and two sessions that wrote one file', () => {
  const h = hub();
  h.core.attach({ id: 'A', app: 'Code', name: 'A', pid: 1, folders: [{ path: P, name: 'proj' }], scope: 'all' });
  h.core.ingest({ session: 's1', cwd: P, events: [{ ev: 'wait.start', why: 'permission', tool: 'Bash' }] });
  h.core.ingest({ session: 's2', cwd: OTHER, agent: 'codex', events: [{ ev: 'tool.start', call: 'c1', tool: 'Read' }] });
  h.core.ingest({ session: 's3', cwd: P, events: [{ ev: 'resource.touch', kind: 'file', op: 'write', path: 'src/app.js' }] });
  h.core.ingest({ session: 's4', cwd: P, events: [{ ev: 'resource.touch', kind: 'file', op: 'write', path: 'src/app.js' }] });
  h.core.flushWorkspaces();
  const m = h.last('A');
  assert.ok(m, 'a workspaces message went to the window');
  assert.deepEqual(m.waiting.map(w => [w.key, w.why, w.tool, w.owners]), [['claude:s1', 'permission', 'Bash', [kP]]]);
  assert.equal(m.clashes.length, 1);
  assert.deepEqual([...m.clashes[0].sessions].sort(), ['claude:s3', 'claude:s4']);
  assert.equal(m.clashes[0].path, 'src/app.js');
  assert.deepEqual(m.clashes[0].owners, [kP]);
});

test('a window tells what started since the last message, once, when it owns it or runs the hub for a session no window owns', () => {
  const next = createAlerts();
  const on = { own: 'w1', hub: false, waiting: true, clash: true };
  const wait = (key, since, owners) => ({ key, agent: 'claude', why: 'permission', tool: 'Bash', since, title: 'Fix the build', folder: 'proj', owners });
  const clash = { id: 'r:a ~ r:b', sessions: ['claude:s3', 'codex:s4'], path: 'src/app.js', owners: ['w1'] };
  assert.deepEqual(next({ waiting: [wait('claude:s1', 5, ['w1'])], clashes: [clash] }, on), [], 'not what was there when the window first heard');
  assert.deepEqual(next({ waiting: [wait('claude:s1', 5, ['w1'])], clashes: [clash] }, on), [], 'nor again');
  const told = next({ waiting: [wait('claude:s1', 5, ['w1']), wait('claude:s2', 9, ['w1']), wait('claude:s9', 9, ['w2'])], clashes: [clash] }, on);
  assert.deepEqual(told.map(a => a.key), ['claude:s2'], 'only the new one this window owns');
  assert.equal(next({ waiting: [], clashes: [] }, on).length, 0);
  assert.deepEqual(next({ waiting: [wait('claude:s1', 30, ['w1'])], clashes: [clash] }, on).map(a => a.kind), ['waiting', 'clash'],
    'waiting again, from a later moment, is new; a clash that left and came back is told again');
  const hubWindow = createAlerts(), asHub = { own: 'w2', hub: true, waiting: true, clash: true };
  hubWindow({ waiting: [], clashes: [] }, asHub);
  assert.deepEqual(hubWindow({ waiting: [wait('claude:s5', 1, [])], clashes: [] }, asHub).map(a => a.key), ['claude:s5'], 'a session no window owns: the hub\'s window');
  const off = createAlerts();
  off({ waiting: [], clashes: [] }, { ...on, waiting: false, clash: false });
  assert.deepEqual(off({ waiting: [wait('claude:s6', 1, ['w1'])], clashes: [clash] }, { ...on, waiting: false, clash: false }), [], 'off: nothing');
  assert.deepEqual(createAlerts()({ list: [] }, on), [], 'a hub before 0.6.10 sends no list: nothing');
});

test('a new hub lists again what was there, from nothing up: that is not told twice; what starts after it settles is', () => {
  let t = 1000;
  const next = createAlerts({ now: () => t });
  const on = { own: 'w1', hub: false, waiting: true, clash: true };
  const wait = (key, since) => ({ key, agent: 'claude', why: 'permission', tool: 'Bash', since, title: '', folder: '', owners: ['w1'] });
  const clash = { id: 'r:a ~ r:b', sessions: ['claude:s3', 'codex:s4'], path: 'src/app.js', owners: ['w1'] };
  next.hello();
  next({ waiting: [], clashes: [] }, on);
  t += 30000;
  assert.deepEqual(next({ waiting: [wait('claude:s1', 5)], clashes: [clash] }, on).map(a => a.kind), ['waiting', 'clash'], 'told once');
  next.hello();                                           // the hub's window closed; another window's hub starts empty
  assert.deepEqual(next({ waiting: [], clashes: [] }, on), []);
  t += 3000;
  assert.deepEqual(next({ waiting: [wait('claude:s1', 5)], clashes: [] }, on), [], 'found again');
  t += 3000;
  assert.deepEqual(next({ waiting: [wait('claude:s1', 5)], clashes: [clash] }, on), [], 'found again, later');
  t += SETTLE_MS;
  assert.deepEqual(next({ waiting: [wait('claude:s1', 5), wait('claude:s2', 40)], clashes: [clash] }, on).map(a => a.key), ['claude:s2'], 'new after it settled');
});

test('the sentences name the provider, the folder, the title and the tool, or the two writers and the file', () => {
  assert.equal(sentence({ kind: 'waiting', agent: 'claude', why: 'permission', tool: 'Bash', title: 'Fix the build', folder: 'proj' }),
    'Claude Code in proj (Fix the build) is waiting for your permission to use Bash.');
  assert.equal(sentence({ kind: 'waiting', agent: 'codex', why: 'question', tool: '', title: '', folder: '' }), 'Codex is waiting for your answer.');
  assert.equal(sentence({ kind: 'clash', sessions: ['claude:s3', 'codex:s4'], path: 'src/app.js' }), 'Claude Code and Codex both wrote src/app.js.');
  assert.equal(sentence({ kind: 'clash', sessions: ['grok:a', 'grok:b'], path: '' }), 'Two Grok Build sessions both wrote one file.');
});

test('the alert settings: the page may set them on or off, and they are kept under wyardenMonitor.alerts', async () => {
  assert.deepEqual(checkSetting({ key: 'waiting', value: true }), { key: 'waiting', value: true });
  assert.deepEqual(checkSetting({ key: 'clash', value: false }), { key: 'clash', value: false });
  for (const bad of [{ key: 'waiting', value: 'yes' }, { key: 'clash' }, { key: 'loud', value: true }]) assert.equal(checkSetting(bad), null, JSON.stringify(bad));
  const updates = [];
  const vscode = { workspace: { getConfiguration: () => ({ update: async (k, v, target) => updates.push([k, v, target]) }) }, ConfigurationTarget: { Global: 1 } };
  await MonitorView.prototype.saveSetting.call({ vscode }, { key: 'waiting', value: true });
  await MonitorView.prototype.saveSetting.call({ vscode }, { key: 'style', value: 'age' });
  assert.deepEqual(updates, [[ALERT_SETTING + '.waiting', true, 1], ['wyardenMonitor.timestamps.style', 'age', 1]]);
});

test('hub emits highContext at >= 85 % with hysteresis down to < 70 %, and alerts deduplicate across bounces', () => {
  const h = hub();
  const next = createAlerts({ now: h.now });
  const ctx = { own: kP, hub: false, waiting: false, clash: false, context: true, failures: false, done: false };
  h.core.attach({ id: 'A', app: 'Code', name: 'A', pid: 1, folders: [{ path: P, name: 'proj' }], scope: 'all' });
  h.core.ingest({ session: 's1', cwd: P, events: [{ ev: 'session.start', title: 'Fix checkout', root: { name: 'proj' }, context: 168000, contextMax: 200000 }] });
  h.core.flushWorkspaces();
  assert.deepEqual(h.last('A').highContext, [], '84 % is below threshold');
  assert.deepEqual(next(h.last('A'), ctx), []);

  // Crosses 85 % -> emitted and alerted once.
  h.tick(2000);
  h.core.ingest({ session: 's1', cwd: P, events: [{ ev: 'session.info', context: 176000, contextMax: 200000 }] });
  h.core.flushWorkspaces();
  assert.deepEqual(h.last('A').highContext, [{
    key: 'claude:s1', agent: 'claude', context: 176000, contextMax: 200000, pct: 88,
    title: 'Fix checkout', folder: 'proj', owners: [kP]
  }]);
  assert.deepEqual(next(h.last('A'), ctx), [{
    kind: 'context', key: 'claude:s1', agent: 'claude', context: 176000, contextMax: 200000, pct: 88,
    title: 'Fix checkout', folder: 'proj'
  }]);

  // Drops to 75 % (>= 70 %) -> stays in highContext (hysteresis) and does not re-alert when rising back to 90 %.
  h.tick(2000);
  h.core.ingest({ session: 's1', cwd: P, events: [{ ev: 'session.info', context: 150000, contextMax: 200000 }] });
  h.core.flushWorkspaces();
  assert.equal(h.last('A').highContext.length, 1, '75 % stays in highContext due to hysteresis');
  assert.deepEqual(next(h.last('A'), ctx), []);
  h.tick(2000);
  h.core.ingest({ session: 's1', cwd: P, events: [{ ev: 'session.info', context: 180000, contextMax: 200000 }] });
  h.core.flushWorkspaces();
  assert.deepEqual(next(h.last('A'), ctx), [], 'bouncing back to 90 % without dropping below 70 % does not re-alert');

  // Drops below 70 % (65 %) -> clears highContext; rising back to 86 % alerts again.
  h.tick(2000);
  h.core.ingest({ session: 's1', cwd: P, events: [{ ev: 'session.info', context: 130000, contextMax: 200000 }] });
  h.core.flushWorkspaces();
  assert.deepEqual(h.last('A').highContext, [], 'below 70 % clears highContext');
  assert.deepEqual(next(h.last('A'), ctx), []);
  h.tick(2000);
  h.core.ingest({ session: 's1', cwd: P, events: [{ ev: 'session.info', context: 172000, contextMax: 200000 }] });
  h.core.flushWorkspaces();
  assert.equal(next(h.last('A'), ctx).length, 1, 'crossing >= 85 % after dropping < 70 % alerts again');
});

test('hub tracks consecutive tool/MCP failures (>= 3), resets on ok, and emits clean metadata only', () => {
  const h = hub();
  const next = createAlerts({ now: h.now });
  const ctx = { own: kP, hub: false, waiting: false, clash: false, context: false, failures: true, done: false };
  h.core.attach({ id: 'A', app: 'Code', name: 'A', pid: 1, folders: [{ path: P, name: 'proj' }], scope: 'all' });
  h.core.ingest({ session: 's1', agent: 'codex', cwd: P, events: [{ ev: 'session.start', title: 'Fix checkout', root: { name: 'proj' } }] });
  h.core.flushWorkspaces();
  assert.deepEqual(next(h.last('A'), ctx), []);

  // Two failures -> not yet failing.
  const firstFailAt = h.now() + 1000;
  h.tick(1000);
  h.core.ingest({ session: 's1', agent: 'codex', cwd: P, events: [{ ev: 'tool.end', call: 'c1', tool: 'Bash', ok: false, error: 'tool_error' }] });
  h.tick(1000);
  h.core.ingest({ session: 's1', agent: 'codex', cwd: P, events: [{ ev: 'mcp.end', call: 'c2', server: 'db', tool: 'query', ok: false, error: 'denied' }] });
  h.core.flushWorkspaces();
  assert.deepEqual(h.last('A').failing, [], 'two failures is below threshold');

  // Interrupted or unknown calls do not increment the streak.
  h.tick(1000);
  h.core.ingest({ session: 's1', agent: 'codex', cwd: P, events: [{ ev: 'tool.end', call: 'c2b', tool: 'Bash', ok: false, error: 'interrupted', interrupted: true }] });
  h.core.ingest({ session: 's1', agent: 'codex', cwd: P, events: [{ ev: 'tool.end', call: 'c2c', tool: 'Bash', ok: null }] });
  h.core.flushWorkspaces();
  assert.deepEqual(h.last('A').failing, [], 'interrupted and unknown calls do not trigger failing');

  // Third failure -> enters failing and marks workspaces pending.
  h.tick(1000);
  h.core.ingest({ session: 's1', agent: 'codex', cwd: P, events: [{ ev: 'tool.end', call: 'c3', tool: 'Bash', ok: false, error: 'tool_error' }] });
  assert.equal(h.core.workspacesPending(), true, 'reaching 3 failures schedules workspaces flush');
  h.core.flushWorkspaces();
  assert.deepEqual(h.last('A').failing, [{
    key: 'codex:s1', agent: 'codex', count: 3, tool: 'Bash', since: firstFailAt,
    title: 'Fix checkout', folder: 'proj', owners: [kP]
  }]);
  assert.deepEqual(next(h.last('A'), ctx), [{
    kind: 'failures', key: 'codex:s1', agent: 'codex', count: 3, tool: 'Bash',
    title: 'Fix checkout', folder: 'proj'
  }]);

  // Fourth failure in same streak -> count updates, but same `since` does not spam another alert.
  h.tick(1000);
  h.core.ingest({ session: 's1', agent: 'codex', cwd: P, events: [{ ev: 'tool.end', call: 'c4', tool: 'Edit', ok: false, error: 'denied' }] });
  h.core.flushWorkspaces();
  assert.equal(h.last('A').failing[0].count, 4);
  assert.equal(h.last('A').failing[0].tool, 'Edit');
  assert.deepEqual(next(h.last('A'), ctx), [], 'continued streak does not re-alert');

  // One ok call resets streak and clears failing.
  h.tick(1000);
  h.core.ingest({ session: 's1', agent: 'codex', cwd: P, events: [{ ev: 'tool.end', call: 'c5', tool: 'Read', ok: true }] });
  assert.equal(h.core.workspacesPending(), true, 'clearing failing schedules workspaces flush');
  h.core.flushWorkspaces();
  assert.deepEqual(h.last('A').failing, []);
  assert.deepEqual(next(h.last('A'), ctx), []);

  // A new streak of 3 failures later alerts again.
  for (let i = 6; i <= 8; i++) {
    h.tick(1000);
    h.core.ingest({ session: 's1', agent: 'codex', cwd: P, events: [{ ev: 'tool.end', call: 'c' + i, tool: 'Bash', ok: false, error: 'tool_error' }] });
  }
  h.core.flushWorkspaces();
  assert.equal(next(h.last('A'), ctx).length, 1, 'new streak after ok resets and alerts again');
});

test('hub emits longDone for turns >= longTurnMs ending idle (not waiting), clears on next turn, and supports setLiveSessions', () => {
  const h = hub({ longTurnMs: 120000 });
  const next = createAlerts({ now: h.now });
  const ctx = { own: kP, hub: false, waiting: false, clash: false, context: false, failures: false, done: true };
  h.core.attach({ id: 'A', app: 'Code', name: 'A', pid: 1, folders: [{ path: P, name: 'proj' }], scope: 'all' });
  h.core.ingest({ session: 's1', cwd: P, events: [{ ev: 'session.start', title: 'Refactor billing', root: { name: 'proj' } }] });
  h.core.flushWorkspaces();
  assert.deepEqual(next(h.last('A'), ctx), []);

  // Short turn (60 s < 120 s) -> not emitted.
  h.tick(1000);
  h.core.ingest({ session: 's1', cwd: P, events: [{ ev: 'turn.start', turn: 't1' }] });
  h.tick(60000);
  h.core.ingest({ session: 's1', cwd: P, events: [{ ev: 'turn.end', turn: 't1', outcome: 'done', asks: false }] });
  h.core.flushWorkspaces();
  assert.deepEqual(h.last('A').longDone, [], 'short turn does not trigger longDone');

  // Long turn ending with asks: true (waiting) -> not emitted.
  h.tick(1000);
  h.core.ingest({ session: 's1', cwd: P, events: [{ ev: 'turn.start', turn: 't2' }] });
  h.tick(180000);
  h.core.ingest({ session: 's1', cwd: P, events: [{ ev: 'turn.end', turn: 't2', outcome: 'done', asks: true }] });
  h.core.flushWorkspaces();
  assert.deepEqual(h.last('A').longDone, [], 'turn ending in question/waiting does not trigger longDone');

  // Long turn (4 min) ending cleanly -> emitted and alerted once.
  h.tick(1000);
  h.core.ingest({ session: 's1', cwd: P, events: [{ ev: 'turn.start', turn: 't3' }] });
  h.tick(240000);
  const doneAt = h.now();
  h.core.ingest({ session: 's1', cwd: P, events: [{ ev: 'turn.end', turn: 't3', outcome: 'done', asks: false }] });
  h.core.flushWorkspaces();
  assert.deepEqual(h.last('A').longDone, [{
    key: 'claude:s1', agent: 'claude', at: doneAt, durationMs: 240000,
    title: 'Refactor billing', folder: 'proj', owners: [kP]
  }]);
  assert.deepEqual(next(h.last('A'), ctx), [{
    kind: 'done', key: 'claude:s1', agent: 'claude', durationMs: 240000,
    title: 'Refactor billing', folder: 'proj'
  }]);
  assert.deepEqual(next(h.last('A'), ctx), [], 'not alerted twice');

  // Starting a new turn clears longDone.
  h.tick(1000);
  h.core.ingest({ session: 's1', cwd: P, events: [{ ev: 'turn.start', turn: 't4' }] });
  h.core.flushWorkspaces();
  assert.deepEqual(h.last('A').longDone, []);

  // setLiveSessions: busy -> waiting does not trigger; busy -> idle after >= longTurnMs triggers.
  h.tick(1000);
  h.core.setLiveSessions([{ session: 's2', agent: 'claude', cwd: P, pid: 222, status: 'busy', title: 'Live task' }], h.now(), 'claude');
  h.tick(150000);
  h.core.setLiveSessions([{ session: 's2', agent: 'claude', cwd: P, pid: 222, status: 'waiting', waitingFor: 'permission', title: 'Live task' }], h.now(), 'claude');
  h.core.flushWorkspaces();
  assert.deepEqual(h.last('A').longDone, [], 'busy -> waiting does not trigger longDone');
  h.tick(1000);
  h.core.setLiveSessions([
    { session: 's2', agent: 'claude', cwd: P, pid: 222, status: 'waiting', waitingFor: 'permission', title: 'Live task' },
    { session: 's3', agent: 'claude', cwd: P, pid: 333, status: 'busy', title: 'Polled task' }
  ], h.now(), 'claude');
  h.tick(130000);
  const polledDoneAt = h.now();
  h.core.setLiveSessions([
    { session: 's2', agent: 'claude', cwd: P, pid: 222, status: 'waiting', waitingFor: 'permission', title: 'Live task' },
    { session: 's3', agent: 'claude', cwd: P, pid: 333, status: 'idle', title: 'Polled task' }
  ], h.now(), 'claude');
  h.core.flushWorkspaces();
  assert.deepEqual(h.last('A').longDone, [{
    key: 'claude:s3', agent: 'claude', at: polledDoneAt, durationMs: 130000,
    title: 'Polled task', folder: 'proj', owners: [kP]
  }]);
});

test('new alerts obey settle suppression, ownership routing, and default-off compatibility', () => {
  let t = 1000;
  const next = createAlerts({ now: () => t });
  const allOn = { own: 'w1', hub: false, waiting: true, clash: true, context: true, failures: true, done: true };
  const legacyCtx = { own: 'w1', hub: false, waiting: true, clash: true };
  const hc = (key, owners) => ({ key, agent: 'claude', context: 176000, contextMax: 200000, pct: 88, title: '', folder: 'app', owners });
  const fl = (key, since, owners) => ({ key, agent: 'codex', count: 3, tool: 'Bash', since, title: '', folder: 'app', owners });
  const ld = (key, at, owners) => ({ key, agent: 'claude', at, durationMs: 240000, title: '', folder: 'app', owners });

  // Omitted flags default to false (100% compatible with callers that only pass waiting/clash).
  const legacy = createAlerts();
  legacy({ waiting: [], clashes: [], highContext: [], failing: [], longDone: [] }, legacyCtx);
  assert.deepEqual(legacy({
    waiting: [], clashes: [],
    highContext: [hc('claude:s1', ['w1'])], failing: [fl('codex:s2', 10, ['w1'])], longDone: [ld('claude:s3', 20, ['w1'])]
  }, legacyCtx), [], 'omitted context/failures/done flags default to false');

  // Settle suppression on hub handover.
  next.hello();
  next({ waiting: [], clashes: [], highContext: [], failing: [], longDone: [] }, allOn);
  t += SETTLE_MS + 1000;
  assert.deepEqual(next({
    waiting: [], clashes: [],
    highContext: [hc('claude:s1', ['w1'])],
    failing: [fl('codex:s2', 10, ['w1'])],
    longDone: [ld('claude:s3', 20, ['w1'])]
  }, allOn).map(a => a.kind), ['context', 'failures', 'done']);

  next.hello(); // handover: hub restarts empty then rebuilds
  assert.deepEqual(next({ waiting: [], clashes: [], highContext: [], failing: [], longDone: [] }, allOn), []);
  t += 3000;
  assert.deepEqual(next({
    waiting: [], clashes: [],
    highContext: [hc('claude:s1', ['w1'])],
    failing: [fl('codex:s2', 10, ['w1'])],
    longDone: [ld('claude:s3', 20, ['w1'])]
  }, allOn), [], 're-discovered during settle is not told twice');
  t += SETTLE_MS;
  assert.deepEqual(next({
    waiting: [], clashes: [],
    highContext: [hc('claude:s1', ['w1']), hc('claude:s4', ['w2'])],
    failing: [fl('codex:s2', 10, ['w1']), fl('codex:s5', 50, ['w1'])],
    longDone: [ld('claude:s3', 20, ['w1']), ld('claude:s6', 60, [])]
  }, allOn).map(a => a.key), ['codex:s5'], 'after settle: only new alert owned by w1 (not w2, not unowned on non-hub)');

  // Unowned alerts go to hub window only.
  const hubWin = createAlerts(), asHub = { own: 'w2', hub: true, waiting: false, clash: false, context: true, failures: true, done: true };
  hubWin({ waiting: [], clashes: [], highContext: [], failing: [], longDone: [] }, asHub);
  assert.deepEqual(hubWin({
    waiting: [], clashes: [],
    highContext: [hc('claude:u1', [])], failing: [fl('codex:u2', 1, [])], longDone: [ld('claude:u3', 2, [])]
  }, asHub).map(a => a.kind), ['context', 'failures', 'done']);
});

test('sentences for context, failures and done match expected phrasing', () => {
  assert.equal(
    sentence({ kind: 'context', agent: 'claude', folder: 'app', title: 'Fix checkout', pct: 88, context: 176000, contextMax: 200000 }),
    'Claude Code in app (Fix checkout) is using 88 % of its context (176k of 200k tokens).'
  );
  assert.equal(
    sentence({ kind: 'context', agent: 'gemini', folder: '', title: '', pct: 90, context: 900000, contextMax: 1000000 }),
    'Gemini CLI is using 90 % of its context (900k of 1M tokens).'
  );
  assert.equal(
    sentence({ kind: 'failures', agent: 'codex', folder: 'app', title: 'Fix checkout', count: 3, tool: 'Bash' }),
    'Codex in app (Fix checkout) had 3 failed tool calls in a row (last: Bash).'
  );
  assert.equal(
    sentence({ kind: 'failures', agent: 'grok', folder: '', title: '', count: 5, tool: '' }),
    'Grok Build had 5 failed tool calls in a row.'
  );
  assert.equal(
    sentence({ kind: 'done', agent: 'claude', folder: 'app', title: 'Fix checkout', durationMs: 240000 }),
    'Claude Code in app (Fix checkout) finished after 4 min.'
  );
  assert.equal(
    sentence({ kind: 'done', agent: 'antigravity', folder: 'app', title: '', durationMs: 4500000 }),
    'Antigravity in app finished after 1 hr 15 min.'
  );
});

test('MonitorView settings round-trip and package.json manifest defaults for all 5 opt-in alerts', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const props = manifest.contributes.configuration.properties;
  for (const key of ['waiting', 'clash', 'context', 'failures', 'done']) {
    const def = props[ALERT_SETTING + '.' + key];
    assert.ok(def, 'manifest defines ' + ALERT_SETTING + '.' + key);
    assert.equal(def.type, 'boolean');
    assert.equal(def.default, false, key + ' MUST be off by default');
    assert.equal(def.scope, 'application');
    assert.deepEqual(ALERT_CHOICES[key], [true, false]);
    assert.deepEqual(checkSetting({ key, value: true }), { key, value: true });
    assert.deepEqual(checkSetting({ key, value: false }), { key, value: false });
    assert.equal(checkSetting({ key, value: 1 }), null);
  }

  // Round-trip saveSetting + sendSettings.
  const store = new Map([
    [ALERT_SETTING + '.waiting', false],
    [ALERT_SETTING + '.clash', true],
    [ALERT_SETTING + '.context', true],
    [ALERT_SETTING + '.failures', false],
    [ALERT_SETTING + '.done', true]
  ]);
  const posted = [];
  const vscode = {
    workspace: {
      getConfiguration: () => ({
        get: k => store.get(k),
        update: async (k, v) => { store.set(k, v); }
      })
    },
    ConfigurationTarget: { Global: 1 }
  };
  const viewLike = { vscode, post: m => posted.push(m) };
  await MonitorView.prototype.saveSetting.call(viewLike, { key: 'context', value: true });
  await MonitorView.prototype.saveSetting.call(viewLike, { key: 'failures', value: true });
  await MonitorView.prototype.saveSetting.call(viewLike, { key: 'done', value: false });
  MonitorView.prototype.sendSettings.call(viewLike);
  assert.deepEqual(posted.at(-1), {
    type: 'settings',
    timestamps: {},
    alerts: { waiting: false, clash: true, context: true, failures: true, done: false }
  });
});

test('page-settings.js renders the 3 new alert controls as segmented buttons (no inputs) and posts setting changes', () => {
  // Minimal DOM stub just enough to mount MonitorPageSettings and exercise the alert toggles.
  function makeNode(tag, cls = '', text = '') {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: tag.toUpperCase(), className: cls, textContent: text, hidden: false,
      dataset: {}, children: [], parentNode: null, id: '', type: '', value: '',
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      addEventListener(type, fn) { (listeners.get(type) || listeners.set(type, []).get(type)).push(fn); },
      dispatch(type, event) { for (const fn of listeners.get(type) || []) fn(event); },
      append(...kids) { for (const k of kids) { k.parentNode = node; node.children.push(k); } },
      insertBefore(kid, ref) { kid.parentNode = node; const i = node.children.indexOf(ref); if (i >= 0) node.children.splice(i, 0, kid); else node.children.push(kid); },
      matches(sel) {
        if (sel === '.setting-all') return node.className.split(/\s+/).includes('setting-all');
        if (sel === '.setting') return node.className.split(/\s+/).includes('setting');
        if (sel === '.group-name') return node.className.split(/\s+/).includes('group-name');
        if (sel === '.colour-group') return node.className.split(/\s+/).includes('colour-group');
        if (sel === 'button[data-setting]') return node.tagName === 'BUTTON' && 'setting' in node.dataset;
        const m = /^button\[data-setting="([^"]+)"\]$/.exec(sel);
        if (m) return node.tagName === 'BUTTON' && node.dataset.setting === m[1];
        if (sel === 'input[data-colour]') return node.tagName === 'INPUT' && 'colour' in node.dataset;
        return false;
      },
      closest(sel) { let cur = node; while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentNode; } return null; },
      querySelectorAll(sel) {
        const out = [];
        const walk = n => { for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); } };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
      contains(target) { let cur = target; while (cur) { if (cur === node) return true; cur = cur.parentNode; } return false; },
      focus() {}, getContext() { return null; }
    };
    return node;
  }
  const byId = new Map();
  const reg = (id, tag = 'div', cls = '') => { const n = makeNode(tag, cls); n.id = id; byId.set(id, n); return n; };
  const panel = reg('settings-panel');
  const allRow = makeNode('div', 'setting setting-all');
  panel.append(allRow);
  for (const id of ['settings', 'settings-theme-edit', 'theme-colours', 'theme-pickers', 'theme-reset', 'theme-file', 'settings-all', 'settings-example', 'setting-theme', 'live']) reg(id);

  const posted = [];
  const feed = { post: m => posted.push(m), onSettings: null };
  const doc = {
    getElementById: id => byId.get(id),
    createElement: tag => makeNode(tag),
    addEventListener() {}
  };
  const win = {
    document: doc,
    MonitorEngine: { PROVIDERS: {} },
    MonitorModel: { STATES: {} },
    MonitorNav: { timeSettings: v => v || { style: 'off' }, when: () => '' },
    MonitorThemes: { GROUP_KEYS: { provider: [], state: [] } }
  };
  win.window = win;
  const code = fs.readFileSync(path.join(__dirname, '..', 'media', 'page-settings.js'), 'utf8');
  vm.runInNewContext(code, win, { filename: 'page-settings.js' });
  win.MonitorPageSettings({
    $: id => byId.get(id),
    el: (tag, cls, text) => makeNode(tag, cls, text),
    setText: (n, t) => { n.textContent = t; },
    state: { own: null },
    feed,
    SHIPPED: new Map(),
    refreshLook() {},
    editThemeFile() {},
    tick() {},
    times: { style: 'off' },
    themes: new Map([['nexus', { edited: false }]]),
    applied: { themeId: 'nexus', themeName: 'Nexus', palette: {} }
  });

  // Verify the 3 new alerts are rendered before .setting-all using buttons only (no <input>).
  const settingButtons = panel.querySelectorAll('button[data-setting]');
  assert.deepEqual(settingButtons.map(b => [b.dataset.setting, b.dataset.value]), [
    ['context', 'true'], ['context', 'false'],
    ['failures', 'true'], ['failures', 'false'],
    ['done', 'true'], ['done', 'false']
  ]);
  const allInputsInRows = panel.children.filter(c => c.matches('.setting')).flatMap(r => r.querySelectorAll('input[data-colour]'));
  assert.equal(allInputsInRows.length, 0);
  assert.equal(panel.children.at(-1), allRow, 'new alert rows appear before .setting-all');

  // Receiving settings updates aria-pressed; clicking a button posts { type: 'setting', key, value }.
  feed.onSettings({ style: 'off' }, { context: true, failures: false, done: true });
  assert.equal(settingButtons.find(b => b.dataset.setting === 'context' && b.dataset.value === 'true').getAttribute('aria-pressed'), 'true');
  assert.equal(settingButtons.find(b => b.dataset.setting === 'failures' && b.dataset.value === 'false').getAttribute('aria-pressed'), 'true');
  assert.equal(settingButtons.find(b => b.dataset.setting === 'done' && b.dataset.value === 'true').getAttribute('aria-pressed'), 'true');

  const enableFailures = settingButtons.find(b => b.dataset.setting === 'failures' && b.dataset.value === 'true');
  panel.dispatch('click', { target: enableFailures });
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ type: 'setting', key: 'failures', value: true }]);
});
