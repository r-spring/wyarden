// Tests for lib/hub-core.js: pure per-board MonitorModel state store, scope routing,
// node target resolution, alert integration, and session lifecycle.
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createHubCore } = require('../lib/hub-core.js');
const { ALL, ELSEWHERE } = require('../lib/contract.js');

function makeCore(t0 = 1_700_000_000_000) {
  let clock = t0;
  /** @type {Array<{ fn: () => void, at: number, cancelled: boolean }>} */
  const timers = [];
  const sent = [];
  const core = createHubCore({
    now: () => clock,
    schedule: (fn, ms) => {
      const entry = { fn, at: clock + ms, cancelled: false };
      timers.push(entry);
      return () => { entry.cancelled = true; };
    },
    epoch: 'testep01'
  });
  core.onSend = (id, msg) => sent.push({ id, msg });
  return {
    core,
    sent,
    advance(ms) {
      clock += ms;
      for (const timer of timers.slice()) {
        if (!timer.cancelled && timer.at <= clock) {
          timer.cancelled = true;
          timer.fn();
        }
      }
    },
    now: () => clock
  };
}

describe('lib/hub-core.js (Entomatica per-board state store)', () => {
  it('routes events into per-board and all scopes and sends snapshots + deltas to viewers', () => {
    const { core, sent } = makeCore();
    core.setBoards([
      { board_id: 'b-alpha', name: 'Alpha Repo', path_label: 'alpha', active: true, trusted: true },
      { board_id: 'b-beta', name: 'Beta Repo', path_label: 'beta', active: true, trusted: true }
    ]);

    core.attachViewer('v-all', ALL);
    core.attachViewer('v-alpha', 'b-alpha');
    sent.length = 0;

    core.ingestEvent('b-alpha', {
      v: 1, t: 1_700_000_001_000, agent: 'claude', session: 'b-alpha_t1', ws: 'b-alpha',
      ev: 'session.start', grade: 'exact', src: 'entomatica:task',
      root: { name: 'Alpha Repo', card: '#1' }, title: 'Fix auth'
    }, { taskId: 1 });

    core.ingestEvent('b-beta', {
      v: 1, t: 1_700_000_002_000, agent: 'codex', session: 'b-beta_t2', ws: 'b-beta',
      ev: 'session.start', grade: 'exact', src: 'entomatica:task',
      root: { name: 'Beta Repo', card: '#2' }, title: 'Add tests'
    }, { taskId: 2 });

    // v-all saw both; v-alpha saw only Alpha Repo
    const allEvs = sent.filter(x => x.id === 'v-all' && x.msg.type === 'records');
    const alphaEvs = sent.filter(x => x.id === 'v-alpha' && x.msg.type === 'records');
    assert.equal(allEvs.length, 2);
    assert.equal(alphaEvs.length, 1);
    assert.equal(alphaEvs[0].msg.records[0].session, 'b-alpha_t1');

    // Switching scope sends fresh snapshot for b-beta
    sent.length = 0;
    core.setViewerScope('v-alpha', 'b-beta');
    const snap = sent.find(x => x.id === 'v-alpha' && x.msg.type === 'records' && x.msg.records[0].ctl === 'snapshot');
    assert.ok(snap);
    assert.equal(snap.msg.scope, 'b-beta');
    assert.ok(snap.msg.records[0].records || snap.msg.records[0].state);
  });

  it('resolves session, subagent, workspace file, outside file, URL, and file-history node targets', () => {
    const { core } = makeCore();
    core.setBoards([{ board_id: 'b1', name: 'Main', active: true, trusted: true }]);

    core.ingestEvent('b1', {
      v: 1, t: 1000, agent: 'antigravity', session: 'b1_t7', ws: 'b1',
      ev: 'session.start', grade: 'exact', src: 'entomatica:task', root: { name: 'Main' }
    }, { taskId: 7, rawSession: 'conv-uuid-7', pid: 4242 });

    core.ingestEvent('b1', {
      v: 1, t: 1100, agent: 'antigravity', session: 'b1_t7', ws: 'b1',
      ev: 'subagent.start', grade: 'exact', src: 'entomatica:agent', sub: 'worker_1', type: 'worker'
    }, { taskId: 7, rawSubId: 'raw-sub-uuid-99' });

    core.ingestEvent('b1', {
      v: 1, t: 1200, agent: 'antigravity', session: 'b1_t7', ws: 'b1',
      ev: 'resource.touch', grade: 'exact', src: 'entomatica:resource',
      kind: 'file', op: 'write', path: 'src/lib/core.rs'
    }, { taskId: 7 });

    core.ingestEvent('b1', {
      v: 1, t: 1250, agent: 'antigravity', session: 'b1_t7', ws: 'b1',
      ev: 'resource.touch', grade: 'exact', src: 'entomatica:resource',
      kind: 'file', op: 'read', path: { outside: true, name: 'notes.md', path: '~/notes/notes.md' }
    }, { taskId: 7 });

    core.ingestEvent('b1', {
      v: 1, t: 1300, agent: 'antigravity', session: 'b1_t7', ws: 'b1',
      ev: 'resource.touch', grade: 'exact', src: 'entomatica:resource',
      kind: 'url', op: 'read', url: 'https://entomati.ca/docs/addons'
    }, { taskId: 7 });

    const sess = core.resolve({ id: 'a:antigravity:b1_t7' }, 'b1');
    assert.equal(sess.kind, 'session');
    assert.equal(sess.boardId, 'b1');
    assert.equal(sess.taskId, 7);
    assert.equal(sess.rawSession, 'conv-uuid-7');

    const sub = core.resolve({ id: 's:antigravity:b1_t7:worker_1', class: 'subagent' }, 'b1');
    assert.equal(sub.kind, 'subagent');
    assert.equal(sub.rawSubId, 'raw-sub-uuid-99');

    const file = core.resolve({ id: 'r:antigravity:b1_t7:file:src/lib/core.rs' }, 'b1');
    assert.equal(file.kind, 'file');
    assert.equal(file.path, 'src/lib/core.rs');
    assert.equal(file.outside, false);

    const hist = core.resolve({ id: 'r:antigravity:b1_t7:file:src/lib/core.rs', class: 'file-history' }, 'b1');
    assert.equal(hist.kind, 'file-history');
    assert.equal(hist.boardId, 'b1');
    assert.equal(hist.taskId, 7);
    assert.equal(hist.path, 'src/lib/core.rs');

    const outside = core.resolve({ id: 'r:antigravity:b1_t7:outside:~/notes/notes.md' }, 'b1');
    assert.equal(outside.kind, 'file');
    assert.equal(outside.outside, true);
    assert.equal(outside.path, '~/notes/notes.md');

    const url = core.resolve({ id: 'r:antigravity:b1_t7:url:entomati.ca' }, 'b1');
    assert.equal(url.kind, 'url');
    assert.deepEqual(url.urls, ['https://entomati.ca/docs/addons']);
  });

  it('lingers ended sessions before dropping and supports board removal and silence sweeps', () => {
    const { core, advance, now } = makeCore();
    core.setBoards([{ board_id: 'b1', name: 'One', active: true, trusted: true }]);

    core.ingestEvent('b1', {
      v: 1, t: now(), agent: 'claude', session: 'b1_t1', ws: 'b1',
      ev: 'session.start', grade: 'exact', src: 'entomatica:task', root: { name: 'One' }
    }, { taskId: 1 });
    assert.equal(core.status().sessions.shown, 1);

    core.ingestEvent('b1', {
      v: 1, t: now() + 1000, agent: 'claude', session: 'b1_t1', ws: 'b1',
      ev: 'session.end', grade: 'exact', src: 'entomatica:task', reason: 'done'
    }, { taskId: 1 });
    assert.equal(core.status().sessions.known, 1, 'still lingering');
    assert.equal(core.status().sessions.shown, 0, 'ended not counted as live');

    advance(25_000);
    assert.equal(core.status().sessions.known, 0, 'forgotten after lingerMs');

    // Unowned session lands in ELSEWHERE and is swept after silentMs
    core.ingestEvent('', {
      v: 1, t: now(), agent: 'grok', session: 'free_t1', ws: '',
      ev: 'session.start', grade: 'derived', src: 'entomatica:task', root: { name: 'Loose' }
    });
    assert.equal(core.status().sessions.elsewhere, 1);
    assert.ok(core.models.get(ELSEWHERE).sessions.has('grok:free_t1'));
    core.sweep(now() + 31 * 60 * 1000);
    assert.equal(core.status().sessions.shown, 0);
  });

  /** Two boards and one viewer of everything; `say` sends one event, 100 ms after the last. */
  function told() {
    const h = makeCore();
    const boards = ['b-alpha', 'b-beta'].map(id => ({ board_id: id, name: id, active: true, trusted: true }));
    h.core.setBoards(boards);
    h.core.attachViewer('v', ALL);
    const say = (board, session, ev, extra = {}) => { h.advance(100); return h.core.ingestEvent(board, { v: 1, t: h.now(), agent: 'claude', session, ws: board, ev, grade: 'exact', src: 'entomatica:task', ...extra }); };
    const workspaces = () => { h.core.flushWorkspaces(); return h.sent.filter(x => x.msg.type === 'workspaces').pop().msg; };
    return { ...h, boards, say, workspaces };
  }

  it('counts idle parent agents for each board, without subagents, open turns and waits', () => {
    const { say, workspaces } = told();
    say('b-alpha', 's1', 'session.start'); say('b-alpha', 's1', 'subagent.start', { sub: 'a1' });
    say('b-beta', 's2', 'session.start');
    say('b-alpha', 's3', 'session.start'); say('b-alpha', 's3', 'wait.start', { why: 'permission' });
    assert.deepEqual(workspaces().idleByScope, { all: 2, elsewhere: 0, 'b-alpha': 1, 'b-beta': 1 });
    say('b-alpha', 's1', 'turn.start', { turn: 'p1' });
    assert.equal(workspaces().idleByScope.all, 1);
  });

  it('does not drop the wait.end of a second wait in the same second', () => {
    const { core, say } = told();
    say('b-alpha', 's1', 'turn.start', { turn: 't1' });
    for (let i = 0; i < 2; i++) { say('b-alpha', 's1', 'wait.start', { why: 'permission' }); say('b-alpha', 's1', 'wait.end'); }
    const node = core.models.get(ALL).nodes.get('a:claude:s1');
    assert.equal(node.status, 'working');
    assert.equal(node.wait, null);
  });

  it('tells of a clash as soon as two sessions wrote one file, and keeps an open wait when a board comes back', () => {
    const { core, say, workspaces, boards } = told();
    for (const s of ['s1', 's2']) {
      say('b-alpha', s, 'session.start');
      say('b-alpha', s, 'tool.start', { call: 'c-' + s, tool: 'Edit' });
    }
    assert.equal(workspaces().clashes.length, 0);
    for (const s of ['s1', 's2']) say('b-alpha', s, 'resource.touch', { call: 'c-' + s, kind: 'file', op: 'write', path: 'a.js' });
    assert.deepEqual(workspaces().clashes.map(c => c.path), ['a.js']);

    say('b-beta', 'late', 'turn.start', { turn: 't1' }); say('b-beta', 'late', 'wait.start', { why: 'permission' });
    core.setBoards([boards[0]]);
    core.setBoards(boards);
    assert.equal(core.models.get('b-beta').nodes.get('a:claude:late').status, 'needs');
  });
});
