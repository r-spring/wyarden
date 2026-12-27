// Tests for v2 process satellites (all 14 Proc.kind), task.update, clash.update, entomaticaSyncTheme, and ui/page.html.
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const M = require('../media/model.js');
const E = require('../media/engine.js');
const T = require('../media/themes.js');
const nexus = require('../media/look-nexus.js');
const paper = require('../media/look-paper.js');
const lookRegistry = require('../media/looks.js');

const EXPECTED_PROC_KINDS = [
  'asks', 'provider', 'test', 'build', 'server', 'git', 'install',
  'mcp', 'browser', 'search', 'script', 'shell', 'session', 'other'
];

function ev(fields) {
  return { v: M.VERSION, t: 1000, agent: 'claude', session: 's1', grade: 'exact', ...fields };
}

function makeMockCtx() {
  const ops = [];
  return {
    ops,
    globalAlpha: 1,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    setTransform() {},
    save() {},
    restore() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc(...args) { ops.push(['arc', ...args]); },
    rect(...args) { ops.push(['rect', ...args]); },
    fill() { ops.push(['fill']); },
    stroke() { ops.push(['stroke']); },
    fillText() {},
    strokeText() {},
    measureText(s) { return { width: String(s).length * 6 }; },
    setLineDash() {},
    getLineDash() { return []; },
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; },
    drawImage() {}
  };
}

function makeMockCanvas(w = 900, h = 600) {
  const ctx = makeMockCtx();
  return {
    width: w,
    height: h,
    style: {},
    ctx,
    getContext() { return ctx; },
    getBoundingClientRect() { return { width: w, height: h, left: 0, top: 0 }; },
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {}
  };
}

describe('v2 invariants and PROC_KINDS', () => {
  it('preserves 21 shipped themes, 5 model classes, and exports exact 14 PROC_KINDS', () => {
    assert.equal(T.ORDER.length, 21);
    assert.equal(T.ORDER.includes('entomatica-sync'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(T.OWN, 'entomatica-sync'), false);
    assert.equal(M.CLASSES.length, 5);
    assert.deepEqual(M.CLASSES, ['agent', 'subagent', 'tool', 'resource', 'mcp']);
    assert.deepEqual(M.PROC_KINDS, EXPECTED_PROC_KINDS);
    assert.deepEqual(T.PROC_KINDS, EXPECTED_PROC_KINDS);

    const looks = {};
    for (const id of lookRegistry.ids()) looks[id] = require(`../media/look-${id}.js`);
    assert.equal(T.shipped(looks).size, 21);
  });
});

describe('model v2 process satellites', () => {
  it('handles start -> update -> end for all 14 Proc.kind values and snapshot round-trip', () => {
    const model = M.create();
    model.apply(ev({ ev: 'session.start', t: 100 }));

    EXPECTED_PROC_KINDS.forEach((kind, idx) => {
      const id = `proc-${kind}`;
      const pid = 1000 + idx;
      model.apply(ev({
        ev: 'process.start', t: 200 + idx, id, procKind: kind,
        pid, program: `prog-${kind}`, doing: `running ${kind}`, command: `cmd ${kind}`, shared: idx % 3 === 0
      }));
      const nodeId = `p:claude:s1:${id}`;
      const n = model.nodes.get(nodeId);
      assert.ok(n, `missing node for ${kind}`);
      assert.equal(n.cls, 'tool');
      assert.equal(n.floor, 'tool');
      assert.equal(n.isProcess, true);
      assert.equal(n.procKind, kind);
      assert.equal(n.pid, pid);
      assert.equal(n.program, `prog-${kind}`);
      assert.equal(n.doing, `running ${kind}`);
      assert.equal(n.command, `cmd ${kind}`);
      assert.equal(n.shared, idx % 3 === 0);
      assert.equal(n.status, 'working');
      assert.equal(n.open, 1);

      model.apply(ev({
        ev: 'process.update', t: 300 + idx, id, procKind: kind, doing: `updating ${kind}`, pid: pid + 100
      }));
      assert.equal(n.doing, `updating ${kind}`);
      assert.equal(n.pid, pid + 100);
      assert.equal(n.status, 'working');
    });

    // Verify serialize + load accepts p: node ids
    const restored = M.load(model.serialize());
    assert.equal(restored.nodes.size, model.nodes.size);
    for (const kind of EXPECTED_PROC_KINDS) {
      assert.equal(restored.nodes.get(`p:claude:s1:proc-${kind}`).procKind, kind);
    }

    // End with exit 0 -> done, non-zero -> failed, null -> rest
    model.apply(ev({ ev: 'process.end', t: 500, id: 'proc-test', exit: 0 }));
    model.apply(ev({ ev: 'process.end', t: 501, id: 'proc-build', exit: 2 }));
    model.apply(ev({ ev: 'process.end', t: 502, id: 'proc-server', exit: null }));
    assert.equal(model.nodes.get('p:claude:s1:proc-test').status, 'done');
    assert.equal(model.nodes.get('p:claude:s1:proc-test').open, 0);
    assert.equal(model.nodes.get('p:claude:s1:proc-build').status, 'failed');
    assert.equal(model.nodes.get('p:claude:s1:proc-build').open, 0);
    assert.equal(model.nodes.get('p:claude:s1:proc-server').status, 'rest');
    assert.equal(model.nodes.get('p:claude:s1:proc-server').open, 0);
  });

  it('falls back unknown procKind to other and rejects missing id on process.*', () => {
    const model = M.create();
    model.apply(ev({ ev: 'session.start', t: 10 }));
    model.apply(ev({ ev: 'process.start', t: 20, id: 'p-unk', procKind: 'nonexistent-kind' }));
    assert.equal(model.nodes.get('p:claude:s1:p-unk').procKind, 'other');

    assert.throws(() => model.apply(ev({ ev: 'process.start', t: 30, procKind: 'shell' })), /id is missing/);
    assert.throws(() => model.apply(ev({ ev: 'process.update', t: 31, doing: 'x' })), /id is missing/);
    assert.throws(() => model.apply(ev({ ev: 'process.end', t: 32, exit: 0 })), /id is missing/);
  });
});

describe('model v2 task.update and clash.update', () => {
  it('updates task metadata and preserves isIdleParent compatibility', () => {
    const model = M.create();
    model.apply(ev({ ev: 'session.start', t: 10 }));
    const agent = model.nodes.get('a:claude:s1');

    model.apply(ev({
      ev: 'task.update', t: 20, taskId: 42, taskState: 'running', attention: 'idle',
      line: 'Waiting for follow-up', branch: 'feat/v2', worktree: 'wt-v2',
      parentTask: 10, needs: [11, 12], checks: 'pass', taskGrade: 'A',
      goalMode: true, swarmMode: 'coordinator'
    }));
    assert.equal(agent.taskId, '42');
    assert.equal(agent.taskState, 'running');
    assert.equal(agent.attention, 'idle');
    assert.equal(agent.line, 'Waiting for follow-up');
    assert.equal(agent.branch, 'feat/v2');
    assert.equal(agent.worktree, 'wt-v2');
    assert.equal(agent.parentTask, 10);
    assert.deepEqual(agent.needs, ['11', '12']);
    assert.equal(agent.checks, 'pass');
    assert.equal(agent.taskGrade, 'A');
    assert.equal(agent.goalMode, true);
    assert.equal(agent.swarmMode, 'coordinator');
    assert.equal(agent.status, 'idle');
    assert.equal(M.isIdleParent(agent), true);

    model.apply(ev({ ev: 'task.update', t: 25, attention: 'waiting', taskState: 'review' }));
    assert.equal(agent.status, 'needs');
    assert.equal(M.isIdleParent(agent), false);

    model.apply(ev({ ev: 'task.update', t: 30, taskState: 'failed' }));
    assert.equal(agent.status, 'failed');
    model.apply(ev({ ev: 'task.update', t: 35, taskState: 'done' }));
    assert.equal(agent.status, 'done');
  });

  it('creates, updates, and resolves clash arcs via clash.update', () => {
    const model = M.create();
    model.apply(ev({ ev: 'session.start', t: 10, session: 's1' }));
    model.apply(ev({ ev: 'task.update', t: 11, session: 's1', taskId: '101' }));
    model.apply(ev({ ev: 'session.start', t: 12, agent: 'codex', session: 's2' }));
    model.apply(ev({ ev: 'task.update', t: 13, agent: 'codex', session: 's2', taskId: '202' }));

    model.apply(ev({ ev: 'clash.update', t: 20, session: 's1', task_ids: ['101', '202'], resource_target: 'media/model.js' }));
    assert.equal(model.arcs.size, 1);
    const arc = [...model.arcs.values()][0];
    assert.deepEqual([arc.a, arc.b].sort(), ['a:claude:s1', 'a:codex:s2']);
    assert.deepEqual(arc.paths, ['media/model.js']);

    model.apply(ev({ ev: 'clash.update', t: 21, session: 's1', task_ids: ['101', '202'], resource_target: 'media/themes.js' }));
    assert.deepEqual(arc.paths, ['media/model.js', 'media/themes.js']);

    model.apply(ev({ ev: 'clash.update', t: 22, session: 's1', task_ids: ['101', '202'], resource_target: 'media/model.js', active: false }));
    assert.deepEqual(arc.paths, ['media/themes.js']);
    model.apply(ev({ ev: 'clash.update', t: 23, session: 's1', task_ids: ['101', '202'], resource_target: 'media/themes.js', resolved: true }));
    assert.equal(model.arcs.size, 0);
  });
});

describe('engine v2 process silhouettes and task pips', () => {
  it('defines distinct valid meshes for all 14 Proc.kind values and renders on dark & light looks', () => {
    const signatures = new Set();
    for (const kind of EXPECTED_PROC_KINDS) {
      const def = E.PROC_SHAPES[kind];
      assert.ok(def && typeof def.mesh === 'function', `missing PROC_SHAPES.${kind}`);
      const m = def.mesh();
      assert.ok(Array.isArray(m.vertices) && m.vertices.length >= 4, `${kind}: vertices`);
      assert.ok(Array.isArray(m.lines) && m.lines.length >= 3, `${kind}: lines`);
      for (const v of m.vertices) assert.ok(v.length === 3 && v.every(Number.isFinite), `${kind}: finite vertex`);
      for (const [a, b] of m.lines) assert.ok(m.vertices[a] && m.vertices[b], `${kind}: valid line`);
      assert.ok(Math.max(...m.vertices.map(v => v[1])) > 0, `${kind}: positive height`);
      signatures.add(`${m.vertices.length}:${m.lines.length}:${m.vertices.map(v => v.map(x => x.toFixed(1)).join(',')).join('|')}`);
    }
    assert.equal(signatures.size, 14, 'every Proc.kind should produce a distinct 3D mesh');

    const model = M.create();
    model.apply(ev({ ev: 'session.start', t: 10 }));
    model.apply(ev({ ev: 'task.update', t: 11, taskState: 'running', goalMode: true, swarmMode: true, checks: 'pass' }));
    EXPECTED_PROC_KINDS.forEach((kind, i) => {
      model.apply(ev({ ev: 'process.start', t: 20 + i, id: `p${i}`, procKind: kind, pid: 100 + i, program: kind }));
    });

    for (const look of [nexus, paper]) {
      const canvas = makeMockCanvas(1024, 768);
      const view = new E.View(canvas, { model, look, env: { raf: () => 0, setTimeout: () => 0, clearTimeout: () => {}, now: () => 0 } });
      view.setSize(1024, 768, 1);
      view.draw(new Set(['data']));
      assert.ok(canvas.ctx.ops.length > 0, `${look.id}: drew canvas ops`);
      const pipCount = E.drawTaskPips(canvas.ctx, model.nodes.get('a:claude:s1'),
        { c: { x: 400 }, maxY: 200 }, look.palette, 1, 1);
      assert.equal(pipCount, 4);
      view.destroy();
    }
  });
});

describe('themes.entomaticaSyncTheme', () => {
  it('resolves dark and light --ea-* palettes and falls back cleanly on missing/invalid vars', () => {
    const darkVars = {
      '--ea-bg': '#10141c', '--ea-panel': '#181e29', '--ea-border': '#2f3a4f',
      '--ea-fg': '#e6edf7', '--ea-muted': '#8f9db5', '--ea-accent': '#56b6ff',
      '--ea-ok': '#4cc38a', '--ea-warn': '#e5b84b', '--ea-err': '#ff6379'
    };
    const dark = T.entomaticaSyncTheme(k => darkVars[k] || '');
    assert.equal(dark.id, 'entomatica-sync');
    assert.equal(dark.name, 'Entomatica Sync');
    assert.equal(dark.kind, 'dark');
    assert.equal(dark.palette.bg, '#10141c');
    assert.equal(dark.palette.panel, '#181e29');
    assert.equal(dark.palette.line, '#2f3a4f');
    assert.equal(dark.palette.ink, '#e6edf7');
    assert.equal(dark.palette.muted, '#8f9db5');
    assert.equal(dark.palette.accent, '#56b6ff');
    assert.equal(dark.palette.state.done, '#4cc38a');
    assert.equal(dark.palette.state.needs, '#e5b84b');
    assert.equal(dark.palette.state.failed, '#ff6379');
    assert.equal(dark.palette.clash, '#ff6379');
    assert.deepEqual(dark.page, {});
    const appliedDark = T.apply(nexus, dark);
    assert.equal(appliedDark.themeId, 'entomatica-sync');
    assert.equal(appliedDark.theme, 'dark');

    const lightVars = {
      '--ea-bg': '#f7f8f5', '--ea-panel': '#edf0ea', '--ea-border': '#cbd3c7',
      '--ea-fg': '#1a2421', '--ea-muted': '#5b6b66', '--ea-accent': '#0d6b78',
      '--ea-ok': '#1f7a4c', '--ea-warn': '#9e6700', '--ea-err': '#b5283a'
    };
    const light = T.entomaticaSyncTheme(k => lightVars[k] || '');
    assert.equal(light.kind, 'light');
    assert.equal(light.palette.bg, '#f7f8f5');
    assert.equal(light.palette.ink, '#1a2421');
    assert.equal(light.palette.clash, '#b5283a');

    // Missing / invalid values fall back safely to nexus (dark) or glasshouse (light)
    const empty = T.entomaticaSyncTheme(() => 'not-a-color');
    assert.equal(empty.kind, 'dark');
    assert.equal(empty.palette.bg, '#040b12');
    const partialLight = T.entomaticaSyncTheme(k => (k === '--ea-bg' ? '#f1f4ee' : ''));
    assert.equal(partialLight.kind, 'light');
    assert.equal(partialLight.palette.panel, T.OWN.glasshouse.palette.panel);
    assert.equal(partialLight.palette.clash, T.OWN.glasshouse.palette.clash);

    // Explicit resolution without adding entomatica-sync to shipped ORDER
    const shipped = T.shipped({ nexus, paper });
    assert.equal(T.chosen(nexus, shipped, 'entomatica-sync', 'dark'), 'entomatica-sync');
    assert.equal(T.resolveTheme(shipped, 'entomatica-sync', k => darkVars[k] || '').palette.bg, '#10141c');
  });
});

describe('ui/page.html embedded panel entry', () => {
  it('is CSP-safe with no connect-src, no inline scripts, and loads embedded-bridge.js + 17 looks', () => {
    const html = fs.readFileSync(path.join(ROOT, 'ui', 'page.html'), 'utf8');
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/i.exec(html);
    assert.ok(csp, 'CSP meta tag required');
    assert.doesNotMatch(csp[1], /connect-src|unsafe-inline|unsafe-eval/i);
    assert.doesNotMatch(html, /https?:\/\//i);
    assert.ok(html.includes('src="../lib/embedded-bridge.js"'));
    assert.ok(html.includes('id="scene"'));
    assert.ok(html.includes('id="fallback-list"'));
    const lookScripts = [...html.matchAll(/src="\.\.\/media\/look-[^"]+\.js"/g)];
    assert.equal(lookScripts.length, 17);
    const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/gi)];
    assert.equal(inlineScripts.length, 0);
  });
});
