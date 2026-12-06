'use strict';
// The editor's alerts: what the hub lists in a `workspaces` message (lib/hub-core.js), and what one window tells
// from it (lib/alerts.js). Invented sessions and paths only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHubCore } = require('../lib/hub-core.js');
const { createAlerts, sentence, SETTLE_MS } = require('../lib/alerts.js');
const contract = require('../lib/contract.js');
const { MonitorView, checkSetting, ALERT_SETTING } = require('../lib/view.js');

const P = '/home/example/proj', OTHER = '/home/example/other';
const rootOf = cwd => (cwd ? { root: cwd, real: cwd, ws: contract.wsKey(cwd), name: contract.flavour(cwd).basename(cwd) } : null);
const kP = contract.wsKey(P);

function hub() {
  let t = 1800000000000;
  const normaliser = {
    feed(p, opts) {
      const agent = p.agent || 'claude';
      const events = (p.events || []).map(e => Object.assign({ v: 1, t: opts.t, agent, session: p.session, ws: contract.wsKey(p.cwd), grade: 'exact', src: 'hook:Test' }, e));
      return { agent, session: p.session, key: agent + ':' + p.session, cwd: p.cwd, root: rootOf(p.cwd), source: 'hook', events };
    },
    forget() {}
  };
  const core = createHubCore({ normaliser, now: () => t, schedule: () => () => {}, rootInfo: rootOf, epoch: 'abcd1234' });
  const sent = [];
  core.onSend = (id, message) => sent.push({ id, message });
  return { core, sent, tick: ms => { t += ms; }, last: id => sent.filter(x => x.id === id && x.message.type === 'workspaces').at(-1)?.message };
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
