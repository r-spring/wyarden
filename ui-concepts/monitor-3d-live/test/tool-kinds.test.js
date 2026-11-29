'use strict';
// Each kind of tool call has its own shape and colour in every look, and failed calls are kept and listed (owner, 2026-11-29).

const assert = require('node:assert/strict');
const test = require('node:test');
const M = require('../media/model.js');
const E = require('../media/engine.js');
const Nav = require('../media/nav.js');
const nexus = require('../media/look-nexus.js');

const base = { v: 1, agent: 'claude', session: 'kinds-0001', ws: 'w1', grade: 'exact', src: 'hook:PreToolUse' };
const eye = { look: nexus, colorOf: E.View.prototype.colorOf, providerOf: E.View.prototype.providerOf };

test('a tool kind: its own mesh and colour; an unknown kind keeps the look\'s tool', () => {
  const kinds = Object.keys(E.TOOL_KINDS), seen = new Set(), colours = new Set();
  for (const kind of kinds) {
    const v = E.View.prototype.visual.call(eye, { cls: 'tool', toolClass: kind, status: 'rest' });
    assert.equal(v.mesh, 'tool.' + kind);
    const mesh = E.View.prototype.meshFor.call({ look: nexus, meshes: new Map() }, v.mesh);
    assert.ok(mesh.vertices.length <= 120 && mesh.height <= 80 && mesh.vertices.every(p => Math.hypot(p[0], p[2]) <= 31 && p[1] >= 0), kind + ' fits a slot');
    seen.add(JSON.stringify(mesh.vertices)); colours.add(v.color);
  }
  assert.equal(seen.size, kinds.length, 'every kind has its own shape');
  assert.equal(colours.size, kinds.length, 'every kind has its own colour');
  for (const other of ['other', 'constructor', undefined]) {
    const v = E.View.prototype.visual.call(eye, { cls: 'tool', toolClass: other, status: 'rest' });
    assert.deepEqual([v.mesh, v.color], ['tool', nexus.palette.cls.tool], String(other));
  }
});

test('failed calls are kept past the history, survive a snapshot, and are listed on the tool and its agent', () => {
  const model = M.create();
  model.apply({ ...base, t: 1000, ev: 'session.start' });
  model.apply({ ...base, t: 1001, ev: 'tool.start', call: 'bad', tool: 'Read', class: 'read' });
  model.apply({ ...base, t: 1002, ev: 'resource.touch', call: 'bad', kind: 'file', op: 'read', path: 'src/missing.js' });
  model.apply({ ...base, t: 1003, ev: 'tool.end', call: 'bad', ok: false, error: 'tool_error', ms: 7 });
  for (let i = 0; i < 60; i++) {         // more than the history keeps
    model.apply({ ...base, t: 2000 + i, ev: 'tool.start', call: 'ok-' + i, tool: 'Bash', class: 'execute' });
    model.apply({ ...base, t: 2000 + i, ev: 'tool.end', call: 'ok-' + i, ok: true });
  }
  const loaded = M.load(model.serialize());
  for (const m of [model, loaded]) {
    const read = m.nodes.get('t:claude:kinds-0001:Read'), agent = m.nodes.get('a:claude:kinds-0001');
    assert.equal(read.status, 'failed');
    const want = { title: 'Failed calls (1)', items: ['00:00:01 UTC  ·  Read  ·  missing.js  ·  error  ·  7 ms'] };
    assert.deepEqual(Nav.describe(read, m).lists.find(l => l.title.startsWith('Failed')), want, 'on the tool');
    assert.deepEqual(Nav.describe(agent, m).lists.find(l => l.title.startsWith('Failed')), want, 'on the agent');
    assert.equal(Nav.describe(m.nodes.get('t:claude:kinds-0001:Bash'), m).lists.find(l => l.title.startsWith('Failed')), undefined, 'none on a tool that never failed');
  }
});
