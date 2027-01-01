// The looks (LOOKS.md): the list of 17, the switcher, and what every built look must keep to; and the themes (themes.js),
// which any look can wear.
//
// A look that is still a stub is reported as a test marked "to do", so the suite passes while stubs
// remain and its summary line counts them. A look counts as built when its file no longer says
// `stub`: from then on it is held to everything below, with nothing to switch on.
//
// The first half runs in Node alone. The second half needs Edge or Chrome, as page.test.js does, and
// is skipped with a reason when there is none. Pictures go to .scratch/looks/ beside this extension,
// a folder git ignores; nothing else is written. The server's port, the browser's port and its
// profile are the harness's own (a free port, a temporary folder), so worktrees can run this at once.
'use strict';
const test = require('node:test');
const { describe, it, before, after } = test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const MEDIA = path.join(ROOT, 'media');
const R = require('../media/looks.js');
const TH = require('../media/themes.js');
const E = require('../media/engine.js');
const M = require('../media/model.js');
const L = require('../media/layout.js');
const FIXED = require('./fixtures/looks/scene.js');
const KNOBS = require('./fixtures/looks/look-every-knob.js');
const KNOBS_SOURCE = fs.readFileSync(path.join(__dirname, 'fixtures', 'looks', 'look-every-knob.js'), 'utf8');
const { findBrowser, Harness, Socket, Cdp, PROBE, sleep } = require('./page-harness.js');
const S = require('./fixtures/stream/streams.js');
/** The sets of editor variables a look asks to be drawn under: [[name, {variable: value}], ...]. A set of another shape is an error. */
function samplesOf(look) {
  if (look.samples === undefined) return [];
  if (!look.samples || typeof look.samples !== 'object') throw new Error(look.id + ': samples must be an object');
  return Object.entries(look.samples).map(([name, vars]) => {
    if (!/^[a-z0-9]{1,16}$/.test(name)) throw new Error(look.id + ': a sample\'s name is lower-case letters and digits, and "' + name + '" is not');
    if (!vars || typeof vars !== 'object') throw new Error(look.id + ': sample "' + name + '" must be an object of variables');
    for (const [key, value] of Object.entries(vars)) if (!/^--vscode-[A-Za-z0-9-]+$/.test(key) || typeof value !== 'string' || !value.trim()) throw new Error(look.id + ': sample "' + name + '" may only set --vscode-… variables to a text, and has "' + key + '"');
    return [name, vars];
  });
}

/* The allowance for stubs. The acceptance run deletes it (sets it to false): from then on a look that is not built fails the suite. */
const STUBS_ALLOWED = true;
/* The allowance for looks that have no space of their own yet (run 28578f). While it is true such a look is reported as
   "to do"; the run sets it to false at its end, and from then on a look without a space fails the suite. */
const SPACES_PENDING = false;

const IDS = ['nexus', 'skyline', 'circuit-city', 'signal-house', 'editor-theme', 'control-room', 'paper',
  'signal-terrain', 'lattice', 'orbital', 'event-horizon', 'synapse', 'paper-dark', 'apiary', 'loom', 'switchboard', 'elbows'];
const LOOKS = {};
for (const id of IDS) LOOKS[id] = require('../media/look-' + id + '.js');
const BUILT = IDS.filter(id => !LOOKS[id].stub), STUBS = IDS.filter(id => LOOKS[id].stub);
const SHOTS = path.join(ROOT, '.scratch', 'looks');
const MESH_KEYS = ['agent', 'subagent', 'tool', 'mcp', 'resource.file', 'resource.url', 'resource.context', 'stack'];

/* ---------- helpers ---------- */

/** A canvas that draws nothing and writes down every stroke, fill and text with the style in force. */
function fakeCanvas() {
  const drawn = { strokes: [], fills: [], texts: [], rects: [], gradients: [] };
  const state = { globalAlpha: 1, fillStyle: '', strokeStyle: '', font: '', lineWidth: 1, dash: [] };
  let moves = 0, lines = 0, arcs = 0, under = null;      // under: the translate and scale in force between save() and restore()
  const ctx = new Proxy(state, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'measureText') return text => ({ width: String(text).length * 6 });
      if (key === 'beginPath') return () => { moves = 0; lines = 0; arcs = 0; };
      if (key === 'moveTo') return () => { moves++; };
      if (key === 'lineTo') return () => { lines++; };
      if (key === 'arc') return () => { arcs++; };
      if (key === 'setLineDash') return dash => { target.dash = dash; };
      if (key === 'stroke') return () => { drawn.strokes.push({ color: target.strokeStyle, alpha: target.globalAlpha, width: target.lineWidth, dash: target.dash.slice(), moves, lines }); };
      if (key === 'fill') return () => { drawn.fills.push({ color: target.fillStyle, alpha: target.globalAlpha, moves, lines, arcs }); };
      if (key === 'fillText') return (text, x, y) => { drawn.texts.push({ text, x, y, color: target.fillStyle, font: target.font, alpha: target.globalAlpha }); };
      if (key === 'fillRect') return (x, y, w, h) => { drawn.rects.push({ x, y, w, h, color: target.fillStyle, alpha: target.globalAlpha, under: under && Object.assign({}, under) }); };
      // A gradient is written down with its kind, its geometry and its stops; a rectangle filled with it has it as its colour.
      if (key === 'createRadialGradient' || key === 'createLinearGradient') return (...args) => {
        const gradient = { kind: key === 'createRadialGradient' ? 'round' : 'straight', args, stops: [], addColorStop(offset, color) { this.stops.push([offset, color]); } };
        drawn.gradients.push(gradient);
        return gradient;
      };
      if (key === 'save') return () => { under = { x: 0, y: 0, sx: 1, sy: 1 }; };
      if (key === 'restore') return () => { under = null; };
      if (key === 'translate') return (x, y) => { if (under) { under.x = x; under.y = y; } };
      if (key === 'scale') return (sx, sy) => { if (under) { under.sx = sx; under.sy = sy; } };
      return () => {};
    },
    set(target, key, value) { target[key] = value; return true; }
  });
  return { canvas: { getContext: () => ctx, width: 0, height: 0 }, drawn };
}
/** A view over the fixed scene in one look, drawn once at 1280 x 720. */
function sceneIn(look, model = FIXED.model()) {
  model.takeClosed();          // no trace of an ended call: with one, the view asks for a second frame when the trace runs out
  const { canvas, drawn } = fakeCanvas(), queue = [];
  let clock = 0;
  const view = new E.View(canvas, { model, look, env: { raf: fn => queue.push(fn), setTimeout: fn => { queue.push(fn); return 1; }, now: () => (clock += 200) } });
  const frame = () => { for (const list of Object.values(drawn)) list.length = 0; view.redraw.request('input'); while (queue.length) queue.shift()(); };
  view.setSize(1280, 720, 1);
  view.frame();
  frame();
  return { view, drawn, frame, model };
}
/* A look's space (LOOKS.md, "Spaces"): the models it is asked on, and how its answer is compared. */
const BIG = () => S.scene({ agents: 12, ms: 900000 }).model;                       // 12 sessions with hundreds of file nodes
const standingOf = m => [...m.nodes.values()].filter(n => !n.folded);
/** The five inputs a space is asked with: none, a selection, Separate, Isolate, Isolate with Separate. */
const inputsFor = m => {
  const agent = standingOf(m).find(n => n.cls === 'agent'), base = { selected: '', isolated: null, separated: false };
  if (!agent) return [base];                                                       // the empty model
  return [{}, { selected: agent.id }, { separated: true }, { isolated: agent.col }, { isolated: agent.col, separated: true }]
    .map(i => Object.assign({}, base, i));
};
/** A space's answer as text: every place, the box, the scenery, the backdrop's scene, near, lit, the camera's fields
    and every route, so two answers can be compared. */
function answerOf(B, m) {
  const items = [...m.links.values(), ...[...m.arcs.values()].map(a => ({ kind: 'clash', id: a.id, a: a.a, b: a.b }))];
  return JSON.stringify([[...B.nodes].map(([id, r]) => [id, r.at, r.verts || null, r.side, r.face]), B.box, B.fit, B.sceneJSON,
    B.ops.map(o => [o.kind, o.color, o.alpha, Array.from(o.xyz || [])]), B.labels, [...B.near].sort(), [...B.lit].sort(),
    B.center, B.axis || null, B.view || null, items.map(item => B.routeOf(item))]);
}
/** A place is pure: asked with the clock, Math.random and the model's draining reads forbidden, twice with another model
    asked in between, a space gives the same answer and leaves the model as it found it. */
function askPure(look, m, input) {
  const other = FIXED.model(), real = { now: Date.now, perf: performance.now, random: Math.random, changes: m.takeChanges, closed: m.takeClosed };
  const before = [m.serialize(), m.rev, m.changed.size, m.structure, m.closed.length], answers = [];
  try {
    Date.now = performance.now = () => { throw new Error('a space may not read the clock'); };
    Math.random = () => { throw new Error('a space may not use Math.random'); };
    m.takeChanges = m.takeClosed = () => { throw new Error('a space may not drain the model'); };
    for (const model of [m, other, m]) {
      const asked = E.askSpace(look, model, input);
      assert.equal(asked.error, '', look.id + ' ' + JSON.stringify(input) + ': ' + asked.error);
      if (model === m) answers.push(answerOf(asked.S, m));
    }
  } finally {
    Date.now = real.now; performance.now = real.perf; Math.random = real.random; m.takeChanges = real.changes; m.takeClosed = real.closed;
  }
  assert.equal(answers[1], answers[0], look.id + ' ' + JSON.stringify(input) + ': asked twice, it says the same');
  assert.deepEqual([m.serialize(), m.rev, m.changed.size, m.structure, m.closed.length], before, look.id + ': the model is untouched');
}
const isColor = value => typeof value === 'string' && value.trim().length > 2;
const between = (value, low, high) => typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;
const meshSignature = mesh => JSON.stringify([mesh.vertices.map(v => v.map(n => Math.round(n * 100) / 100)), mesh.lines]);

/* ---------- the list ---------- */

test('the 17 looks: the registry, the page\'s script tags and the look files name the same ids in the same order', () => {
  assert.deepEqual(R.ids(), IDS, 'media/looks.js');
  assert.equal(new Set(R.LIST.map(e => e.name)).size, IDS.length, 'no two looks share a name');
  // The groups are runs: the switcher shows each once, in the list's order.
  assert.deepEqual([...new Set(R.LIST.map(e => e.group))], R.GROUPS);
  assert.deepEqual(R.GROUPS.flatMap(g => R.LIST.filter(e => e.group === g).map(e => e.id)), IDS, 'grouping does not reorder the list');
  // One script tag for each look, in the list's order, after looks.js and the engine and before the page's own script.
  const html = fs.readFileSync(path.join(ROOT, 'ui', 'page.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const files = (html.match(/<script\b[^>]*>/g) || []).map(tag => (/src="\.\.\/media\/([a-z-]+\.js)"/.exec(tag) || [])[1]);
  assert.deepEqual(files.filter(f => /^look-/.test(f)), IDS.map(id => 'look-' + id + '.js'));
  assert.ok(files.indexOf('engine.js') < files.indexOf('looks.js') && files.indexOf('looks.js') < files.indexOf('look-nexus.js'), 'engine.js, then looks.js, then the looks');
  assert.ok(files.indexOf('look-' + IDS[IDS.length - 1] + '.js') < files.indexOf('themes.js') && files.indexOf('themes.js') < files.indexOf('entomatica-host.js') && files.indexOf('entomatica-host.js') < files.indexOf('page.js'), 'every look, then themes.js, then entomatica-host.js, then page.js');
  // A look file for each id and no other, and each gives a look of that id.
  const onDisk = fs.readdirSync(MEDIA).filter(f => /^look-.*\.js$/.test(f)).sort();
  assert.deepEqual(onDisk, IDS.map(id => 'look-' + id + '.js').sort());
  for (const id of IDS) assert.equal(LOOKS[id].id, id, 'media/look-' + id + '.js');
  assert.equal(R.entry('toString'), null);
  assert.equal(typeof R.stub, 'undefined', 'unused stub() helper removed');
  // Retired looks resolve to kept replacements, while kept or prototype keys pass through unchanged.
  assert.deepEqual(R.RETIRED, { 'glasshouse-original': 'nexus', 'battle-neon': 'control-room', abacus: 'loom' });
  for (const [oldId, keptId] of Object.entries(R.RETIRED)) {
    assert.equal(R.entry(oldId), null, oldId + ' is retired');
    assert.ok(R.entry(keptId), keptId + ' is a kept look');
    assert.equal(R.fallback(oldId), keptId);
  }
  assert.equal(R.fallback('nexus'), 'nexus');
  assert.equal(R.fallback('toString'), 'toString');
  assert.equal(R.fallback('__proto__'), '__proto__');
  assert.equal(R.fallback(null), null);
});

test('ui/page.html references every look under ../media/ with strict CSP and no template placeholders', () => {
  const html = fs.readFileSync(path.join(ROOT, 'ui', 'page.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none';/);
  const tags = html.match(/<script\b[^>]*>/g) || [];
  for (const id of IDS) {
    const tag = tags.find(t => t.includes('src="../media/look-' + id + '.js"'));
    assert.ok(tag, 'a script tag for ' + id);
  }
  assert.ok(!html.includes('{{'), 'no template placeholder is left');
});

test('built and not built: ' + BUILT.length + ' looks are built, ' + STUBS.length + ' are stubs', () => {
  assert.ok(BUILT.includes('nexus'), 'nexus is built');
  if (!STUBS_ALLOWED) assert.deepEqual(STUBS, [], 'stubs are no longer allowed: every look must be built');
});

/* A stub is a look that is not built. It is reported as "to do"; the check itself only says the stub is a sound one. */
for (const id of STUBS) {
  test('look ' + id + ': to do, it is a stub', { todo: STUBS_ALLOWED ? 'not built yet: drawn like NEXUS' : false }, () => {
    const look = LOOKS[id];
    assert.equal(look.stub, true);
    assert.equal(look.name, R.entry(id).name);
    assert.equal(look.palette, LOOKS.nexus.palette, 'a stub is drawn like NEXUS');
    assert.equal(look.mesh, LOOKS.nexus.mesh);
    if (!STUBS_ALLOWED) assert.fail(id + ' is a stub: it must be built');
  });
}

/* A look whose space is missing passes every test below, because the floors show every node. So each look but NEXUS,
   which stands on the floors, is listed here, and is reported as "to do" until it has one. */
for (const id of IDS.filter(id => id !== 'nexus')) {
  const missing = E.spaceId(LOOKS[id]) === 'floors';
  test('look ' + id + ': it has a space of its own', { todo: SPACES_PENDING && missing ? 'no space yet: drawn on the floors' : false }, () => {
    assert.notEqual(E.spaceId(LOOKS[id]), 'floors', id + ' has no space of its own (look.space, LOOKS.md "Spaces")');
  });
}

/* ---------- the fixed scene ---------- */

test('the fixed scene holds every class and every state, a growing tool array, open calls, a failed call and a clash', () => {
  const m = FIXED.model(), nodes = [...m.nodes.values()];
  assert.equal(m.counts.rejected, 0);
  assert.deepEqual([...m.sessions.values()].map(s => s.kind).sort(), M.AGENT_KINDS.slice().sort(), 'one session for each provider');
  for (const cls of ['agent', 'subagent', 'tool', 'mcp', 'resource']) assert.ok(nodes.some(n => n.cls === cls), 'a ' + cls);
  for (const kind of M.RESOURCE_KINDS) assert.ok(nodes.some(n => n.cls === 'resource' && n.kind === kind), 'a resource of kind ' + kind);
  for (const status of Object.keys(M.STATES)) assert.ok(nodes.some(n => n.status === status && !n.folded), 'a standing node that is "' + status + '"');
  assert.equal(m.nodes.get(FIXED.SELECTED).status, 'needs', 'the selected agent needs its owner');
  assert.ok(nodes.some(n => n.slot >= 9), 'tools occupy the extended array');
  const links = [...m.links.values()];
  assert.ok(links.some(l => l.kind === 'tool') && links.some(l => l.kind === 'mcp' && l.port) && links.some(l => l.kind === 'touch' && l.op === 'write') && links.some(l => l.kind === 'touch' && l.op === 'search'), 'open calls of each kind');
  assert.ok(nodes.some(n => n.cls === 'tool' && n.status === 'failed' && n.failed === 1), 'a failed call');
  assert.ok(nodes.some(n => n.cls === 'mcp' && n.ports.size >= 3 && [...n.ports.values()].some(p => p.open)), 'an MCP server with ports, one in use');
  assert.equal(m.arcs.size, 1, 'one clash');
  assert.equal(FIXED.message().records[0].state, FIXED.message().records[0].state, 'the snapshot is the same text every time');
  assert.deepEqual(M.load(FIXED.message().records[0].state).nodes.size, m.nodes.size);
});

/* ---------- every built look, in Node ---------- */

/** Everything a look must be to be drawn by the engine and the page. Returns the list of what is wrong. */
function problems(look) {
  const out = [], bad = text => out.push(text), pal = look.palette || {};
  if (typeof look.name !== 'string' || !look.name) bad('name');
  if (look.theme !== 'dark' && look.theme !== 'light') bad('theme must be "dark" or "light"');
  if (typeof look.font !== 'string' || !look.font) bad('font');
  if (!between(look.lineWidth, .5, 4)) bad('lineWidth must be from 0.5 to 4');
  if (typeof look.glow !== 'boolean') bad('glow must be true or false');
  if (typeof look.caption !== 'function' || typeof look.caption('Read') !== 'string' || !look.caption('Read')) bad('caption(text) must return a text');
  if (look.captionSize !== undefined && !between(look.captionSize, 10, 20)) bad('captionSize must be from 10 to 20');
  if (!look.claims || typeof look.claims !== 'object') bad('claims must be an object (it may be empty)');
  for (const key of ['bg', 'panel', 'line', 'ink', 'caption', 'muted', 'accent', 'clash']) if (!isColor(pal[key])) bad('palette.' + key);
  for (const cls of M.CLASSES) if (!pal.cls || !isColor(pal.cls[cls])) bad('palette.cls.' + cls);
  for (const state of Object.keys(M.STATES)) if (state !== 'rest' && (!pal.state || !isColor(pal.state[state]))) bad('palette.state.' + state);
  for (const key of ['fill', 'solid', 'floorFill', 'floorLine', 'post', 'captionBack', 'captionHalo']) if (!between(pal[key], 0, 1)) bad('palette.' + key + ' must be from 0 to 1');
  if (pal.outline !== undefined && !isColor(pal.outline)) bad('palette.outline');
  if (pal.floor !== undefined) for (const floor of Object.keys(pal.floor)) if (!L.FLOORS.includes(floor) || !isColor(pal.floor[floor])) bad('palette.floor.' + floor);
  if (pal.provider !== undefined) for (const kind of M.AGENT_KINDS) if (!isColor(pal.provider[kind])) bad('palette.provider.' + kind);
  // A ground that is not flat: round or straight, 2 to 6 stops. The engine's own check, so the two can never disagree.
  if (pal.ground !== undefined) { const wrong = E.groundProblem(pal.ground); if (wrong) bad('palette.' + wrong); else if (!pal.ground.stops.every(stop => isColor(stop[1]))) bad('palette.ground.stops: a colour'); }
  // A caption in its node's colour: the contrast is worked out from the colours as written, so they must be ones the engine reads.
  if (pal.captionNode !== undefined && typeof pal.captionNode !== 'boolean') bad('palette.captionNode must be true or false');
  if (pal.captionNode === true) {
    const named = [['bg', pal.bg], ...((pal.ground && Array.isArray(pal.ground.stops) ? pal.ground.stops : []).map((stop, i) => ['ground.stops[' + i + ']', stop && stop[1]])),
      ...Object.entries(pal.cls || {}).map(([k, v]) => ['cls.' + k, v]), ...Object.entries(pal.provider || {}).map(([k, v]) => ['provider.' + k, v])];
    for (const [name, color] of named) if (E.luminance(color) === null) bad('palette.' + name + ' must be written as #rgb, #rrggbb or rgb(r, g, b) in a look with captionNode: "' + color + '"');
  }
  if (look.page !== undefined) {
    if (!look.page || typeof look.page !== 'object') bad('page must be an object');
    else for (const [key, value] of Object.entries(look.page)) {
      if (!Object.prototype.hasOwnProperty.call(R.PAGE, key)) bad('page.' + key + ' is not one of: ' + Object.keys(R.PAGE).join(', '));
      else if (typeof value !== 'string' || !value.trim() || /[;{}]|url\(|@import/i.test(value)) bad('page.' + key + ' must be a plain CSS value');
    }
    const size = look.page && /^(\d+(?:\.\d+)?)px$/.exec(look.page.titleSize || '14px');
    if (!size || +size[1] < 10 || +size[1] > 20) bad('page.titleSize must be from 10px to 20px: the bar keeps its height');
  }
  for (const key of ['fromPage', 'backdrop']) if (look[key] !== undefined && typeof look[key] !== 'function') bad(key + ' must be a function');
  if (look.samples !== undefined) {
    if (typeof look.fromPage !== 'function') bad('samples are for a look that has fromPage');
    try { samplesOf(look); } catch (error) { bad(error.message); }
  }
  for (const key of MESH_KEYS) {
    let mesh;
    try { mesh = look.mesh(key); } catch (error) { bad('mesh("' + key + '") throws: ' + error.message); continue; }
    const vs = mesh && mesh.vertices, ls = mesh && mesh.lines;
    if (!Array.isArray(vs) || !vs.length || !vs.every(v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) { bad('mesh("' + key + '").vertices'); continue; }
    if (!Array.isArray(ls) || !ls.length || !ls.every(l => Array.isArray(l) && l.length === 2 && l.every(i => Number.isInteger(i) && i >= 0 && i < vs.length))) { bad('mesh("' + key + '").lines'); continue; }
    if (mesh.faces !== undefined && !(Array.isArray(mesh.faces) && mesh.faces.every(f => Array.isArray(f) && f.length >= 3 && f.every(i => Number.isInteger(i) && i >= 0 && i < vs.length)))) bad('mesh("' + key + '").faces');
    // The engine's frame budget is for meshes of this size, and a mesh must stay in its own slot: it cannot move a node.
    if (vs.length > 120 || ls.length > 120) bad('mesh("' + key + '") has ' + vs.length + ' corners and ' + ls.length + ' lines: at most 120 of each');
    const xs = vs.map(v => v[0]), ys = vs.map(v => v[1]), zs = vs.map(v => v[2]), reach = key.startsWith('resource.') ? 17 : 31;
    if (Math.min(...ys) < -1e-6) bad('mesh("' + key + '") goes under its floor (y < 0)');
    if (Math.max(...ys) > 80) bad('mesh("' + key + '") is taller than 80');
    if (Math.max(...xs.map(Math.abs), ...zs.map(Math.abs)) > reach) bad('mesh("' + key + '") reaches past ' + reach + ' from its slot\'s centre');
    if (Math.abs(Math.min(...xs) + Math.max(...xs)) > 12 || Math.abs(Math.min(...zs) + Math.max(...zs)) > 12) bad('mesh("' + key + '") is not centred on its slot');
  }
  return out;
}

for (const id of BUILT) {
  test('look ' + id + ': it is a complete look, and it keeps what it claims', () => {
    const look = LOOKS[id], pal = look.palette, claims = look.claims || {};
    assert.equal(look.stub, undefined);
    assert.deepEqual(problems(look), []);
    assert.equal(!!claims.providers, !!pal.provider, 'a look gives the providers colours exactly when it claims to (claims.providers)');
    if (claims.classes) {
      // Five silhouettes and five colours, one for each class.
      const colours = M.CLASSES.map(cls => pal.cls[cls].toLowerCase());
      assert.equal(new Set(colours).size, 5, id + ' claims a colour for each class: ' + colours.join(' '));
      const shapes = ['agent', 'subagent', 'tool', 'mcp', 'resource.file'].map(key => meshSignature(look.mesh(key)));
      assert.equal(new Set(shapes).size, 5, id + ' claims a silhouette for each class');
    }
    if (claims.providers) {
      // One hue for each provider, and none of them another class's, a state's, the clash colour or the background.
      const own = M.AGENT_KINDS.map(kind => pal.provider[kind].toLowerCase());
      assert.equal(new Set(own).size, M.AGENT_KINDS.length, id + ' claims a colour for each provider');
      const taken = [pal.cls.tool, pal.cls.resource, pal.cls.mcp, ...Object.values(pal.state), pal.clash, pal.bg].map(c => c.toLowerCase());
      for (const c of own) assert.ok(!taken.includes(c), id + ': the provider colour ' + c + ' is used for something else');
    }
  });

  test('look ' + id + ': a state is a mark and a word, never a colour or a shape; and it shows every node, open call and clash that NEXUS shows', () => {
    const look = LOOKS[id], { view, drawn, model, frame } = sceneIn(look), base = sceneIn(LOOKS.nexus);
    assert.ok(view.stats.nodes > 20, 'the scene is drawn: ' + view.stats.nodes + ' nodes');
    // An agent is named only while pointed at.
    const agents = [...model.nodes.values()].filter(n => n.cls === 'agent').map(n => n.id), named = () => view.labels.map(l => l.id).filter(l => agents.includes(l));
    assert.ok(agents.length >= 4);
    assert.deepEqual(named(), [], id + ': no agent is named at rest');
    for (const agent of agents) { view.hover = agent; frame(); assert.deepEqual(named(), [agent], id + ': the agent pointed at is named, and it alone'); }
    view.hover = ''; frame();
    // Same class (and for an agent the same provider), any state: the same mesh and the same colour.
    const seen = new Map();
    for (const n of model.nodes.values()) {
      if (n.folded) continue;
      const v = view.visual(n), key = v.mesh + (n.cls === 'agent' || n.cls === 'subagent' ? ' ' + view.providerOf(n) : n.cls === 'resource' && v.activity ? ' ' + v.activity : '');
      if (!seen.has(key)) seen.set(key, { mesh: v.mesh, color: v.color, states: new Set() });
      const first = seen.get(key);
      assert.equal(v.color, first.color, id + ': ' + n.id + ' (' + n.status + ') has another colour than its class');
      first.states.add(n.status);
      assert.equal(v.badge, M.STATES[n.status].shape, 'the mark is the state\'s');
    }
    assert.ok([...seen.values()].some(s => s.states.size >= 3), 'a class was seen in three states');
    // Where a node stands is the look's own (its space), or the floors'. Whatever the arrangement, the look shows what
    // NEXUS shows: every node, every open call and every clash. A look with a space is really drawn through it, its
    // space is pure, and its words fit the page.
    for (const m of [FIXED.model(), BIG(), M.create()]) {          // M.create(): what a page draws before its first snapshot
      const here = sceneIn(look, m), there = sceneIn(LOOKS.nexus, m), info = here.view.spaceInfo, sp = E.spaceOf(look);
      assert.deepEqual([info.error, info.over, info.routeErrors], ['', {}, 0], id + ': its space was refused, over its limits or its route failed');
      assert.equal(info.id, E.spaceId(look), id + ': it was drawn in the space it declares, not on the floors as a fall-back');
      const shown = new Set(there.view.hit.map(h => h.id));
      assert.deepEqual(here.view.hit.map(h => h.id).sort(), [...shown].sort(), id + ': the nodes NEXUS shows');
      assert.equal(here.view.stats.links, there.view.stats.links, id + ': the open calls NEXUS shows');
      if (!sp) continue;
      const both = (x, y) => { const a = m.visibleId(x), b = m.visibleId(y); return shown.has(a) && shown.has(b) && a !== b; };
      assert.deepEqual(here.view.drawnLinks.slice().sort(), [...m.links.values()].filter(l => both(l.from, l.to)).map(l => l.id).sort(), id + ': the same open calls');
      assert.deepEqual(here.view.drawnArcs.slice().sort(), [...m.arcs.values()].filter(a => both(a.a, a.b)).map(a => a.id).sort(), id + ': the same clashes');
      for (const input of inputsFor(m)) askPure(look, m, input);
      const w = sp.words || {};
      for (const key of ['isolate', 'separate']) if (w[key] !== undefined) {
        assert.ok(typeof w[key].label === 'string' && w[key].label.length >= 1 && w[key].label.length <= E.WORDS.label, id + ': words.' + key + '.label');
        assert.ok(w[key].title === undefined || (typeof w[key].title === 'string' && w[key].title.length <= E.WORDS.title), id + ': words.' + key + '.title');
      }
      if (w.help !== undefined) assert.ok(typeof w.help === 'string' && w.help.length >= 1 && w.help.length <= E.WORDS.help, id + ': words.help');
    }
    // Once, on NEXUS: a space that throws or says nonsense is refused, the floors stand in, and the mistake is written down.
    if (id === 'nexus') {
      const bases = new Map(base.view.hit.map(h => [h.id, h.base.join(' ')]));
      const every = (i, place) => new Map([...i.model.nodes.values()].map((n, j) => [n.id, place(j)]));
      for (const [why, layout] of [
        ['throws', () => { throw new Error('planted'); }], ['not an object', () => 7], ['not a Map', () => ({ places: {} })],
        ['a node with no place', () => ({ places: new Map() })], ['a NaN place', i => ({ places: every(i, () => ({ at: [NaN, 0, 0] })) })],
        ['a zero up', i => ({ places: every(i, j => ({ at: [j * 100, 0, 0], up: [0, 0, 0] })) })],
        ['a NaN box', i => ({ places: every(i, j => ({ at: [j * 100, 0, 0] })), box: { min: [0, 0, 0], max: [NaN, 1, 1] } })],
        ['lit not a list', i => ({ places: every(i, j => ({ at: [j * 100, 0, 0] })), lit: 'a:x' })]]) {
        const broken = Object.assign({}, LOOKS.nexus, { id: 'broken', space: { id: 'broken', layout } }), { view: fallen } = sceneIn(broken);
        assert.match(fallen.spaceInfo.error, /^broken: /, why);
        assert.equal(fallen.spaceInfo.id, 'floors', why + ': it says it is drawn on the floors');
        assert.equal(fallen.stats.nodes, base.view.stats.nodes, why + ': the scene is drawn');
        for (const h of fallen.hit) assert.equal(h.base.join(' '), bases.get(h.id), why + ': on the floors');
      }
    }
    assert.ok(drawn.strokes.length > 50);
    // The state's name is a word in the caption of the node pointed at, at any zoom (and in the inspector, for the selected one).
    view.hover = FIXED.SELECTED; frame();
    const word = look.caption(M.STATES.needs.name);
    assert.ok(drawn.texts.some(t => String(t.text).startsWith(word)), id + ': the pointed-at agent\'s caption says "' + word + '"');
    view.hover = ''; frame();
  });

  test('look ' + id + ': its backdrop is still, inside the limits, and asks for no clock; its colours have fixed fall-backs', () => {
    const look = LOOKS[id];
    if (typeof look.fromPage === 'function') {
      for (const [name, vars] of samplesOf(look)) {
        look.fromPage((key, fallback) => (Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : fallback));
        assert.deepEqual(problems(look), [], 'after fromPage under its sample "' + name + '"');
      }
      look.fromPage((name, fallback) => fallback);        // a page with none of the variables: the fall-backs
      assert.deepEqual(problems(look), [], 'after fromPage with nothing to read');
    }
    if (typeof look.backdrop !== 'function') return;
    const cols = [L.DOCK, 0, 1, 2, 3];
    const real = { now: Date.now, random: Math.random, perf: performance.now };
    let first;
    try {
      Date.now = () => { throw new Error('a backdrop may not read the clock'); };
      Math.random = () => { throw new Error('a backdrop may not use Math.random: use MonitorEngine.seeded'); };
      performance.now = () => { throw new Error('a backdrop may not read the clock'); };
      first = look.backdrop(E.backdropScene(cols, 1));
    } finally { Date.now = real.now; Math.random = real.random; performance.now = real.perf; }
    assert.deepEqual(look.backdrop(E.backdropScene(cols, 1)), first, 'asked twice, it gives the same items');
    for (const spread of [1, L.SPREAD]) for (const shown of [cols, [L.DOCK], [L.DOCK, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]]) {
      const kept = E.compileBackdrop(look.backdrop(E.backdropScene(shown, spread)), look.palette);
      assert.deepEqual(kept.over, {}, id + ': over the backdrop\'s limits with ' + shown.length + ' columns: ' + JSON.stringify(kept.count));
    }
    const { view } = sceneIn(look);
    assert.equal(view.backdropInfo.error, '', 'the backdrop throws');
  });

  test('look ' + id + ': its background is one fill, flat or its ground; a caption has its node\'s colour only where the look asks and it can be read', () => {
    const look = LOOKS[id], pal = look.palette, { view, drawn, model, frame } = sceneIn(look);
    // The background: the first thing drawn, and the only fill of the whole scene.
    const first = drawn.rects[0];
    assert.equal(drawn.rects.filter(r => r.w * (r.under ? r.under.sx : 1) >= 1280).length, 1, 'one fill of the whole scene in a frame');
    assert.equal(view.groundError, '', id + ': its ground cannot be drawn');
    if (pal.ground === undefined) {
      // A look without a ground draws what it drew before there was one: the flat background, and no gradient is made.
      assert.deepEqual([first.x, first.y, first.w, first.h, first.color, first.alpha, first.under], [0, 0, 1280, 720, pal.bg, 1, null]);
      assert.equal(drawn.gradients.length, 0);
    } else {
      assert.equal(drawn.gradients.length, 1, 'one gradient');
      assert.equal(first.color, drawn.gradients[0], 'the scene is filled with it');
      assert.deepEqual([drawn.gradients[0].kind, drawn.gradients[0].stops, first.alpha], [pal.ground.shape, pal.ground.stops, 1]);
      assert.ok(covers(first, 1280, 720), 'the fill covers the scene: ' + JSON.stringify(first));
    }
    // The captions: the pointed-at agent's, then those at rest at the zooms where tools, files and servers are named.
    view.hover = FIXED.SELECTED; frame();
    assert.equal(firstLines(view, drawn).find(line => line.id === FIXED.SELECTED).color, pal.ink, 'the pointed-at caption keeps the ink');
    const lines = [3, 4, 6, 8, 12].flatMap(by => { const s = sceneIn(look); s.view.zoomAt(1 / by, 640, 360); s.frame(); return firstLines(s.view, s.drawn); });
    assert.ok(lines.length >= 4 && lines.every(line => typeof line.color === 'string'), 'every caption\'s first line was found: ' + JSON.stringify(lines.filter(line => !line.color)));
    let own = 0;
    for (const line of lines) {
      const n = model.nodes.get(line.id), color = view.visual(n).color;
      if (pal.captionNode !== true) { assert.equal(line.color, pal.caption, id + ': ' + line.id + ' has a caption in another colour than palette.caption'); continue; }
      // In its node's colour where that reaches the floor against every colour of the ground; else in palette.caption. Whatever its state.
      const least = Math.min(...E.groundColors(pal).map(ground => E.contrast(color, ground)));
      assert.equal(line.color, least >= E.CAPTION_FLOOR ? color : pal.caption, id + ': ' + line.id + ' (' + n.status + '), whose colour ' + color + ' has ' + least.toFixed(2) + ' to 1 on the ground');
      if (line.color === color) own++;
    }
    if (pal.captionNode === true) assert.ok(own > 0, id + ' asks for captions in the nodes\' colours, and none of its colours reaches ' + E.CAPTION_FLOOR + ' to 1 on its ground: leave captionNode out');
  });
}

test('every look draws and isolates the thirteenth session and its growing resource array', () => {
  const model = M.create();
  for (let i = 0; i < 13; i++) {
    for (let j = 0; j < 14; j++) model.apply({ v: 1, t: i * 100 + j, agent: 'codex', session: 'growth-' + i,
      grade: 'exact', ev: 'resource.touch', kind: 'file', op: 'read', path: 'folder-' + j + '/test.txt' });
  }
  const copy = M.load(model.serialize()), last = copy.sessions.get('codex:growth-12');
  assert.equal(copy.overflow.size, 0);
  for (const id of BUILT) {
    const { view, frame } = sceneIn(LOOKS[id], copy);
    for (const isolate of [false, true]) {
      if (isolate) { view.isolate(last.col); frame(); }
      const shown = new Set(view.hit.map(h => h.id));
      assert.equal(view.spaceInfo.error, '', id);
      for (const node of last.nodes) assert.ok(shown.has(node), id + ' missing ' + node);
      assert.equal(view.stats.offscreen, 0, id + ' after framing');
    }
  }
});

/* Every built look, with a space of its own or on the floors: what is shown can be seen, and no two things stand on one spot. */
for (const id of BUILT) test('look ' + id + ': in its starting view every standing node is in front of the camera and on screen, also just after it was switched to; turning asks nothing', () => {
  const look = LOOKS[id];
  for (const m of [FIXED.model(), BIG()]) {
    const cols = m.columnsInUse(), built = sceneIn(look, m), switched = sceneIn(LOOKS.nexus, m);
    // As the owner leaves NEXUS: isolated, separated, turned. Then the change of look as the page makes it (applyLook, newSpace).
    switched.view.isolate(cols[1]); switched.view.setSpread(L.SPREAD); switched.view.orbit(1, .4); switched.frame();
    const changed = switched.view.setLook(look);
    assert.equal(changed, E.spaceId(look) !== 'floors', id + ': a change of space is told');
    if (changed) {
      assert.deepEqual([switched.view.isolated, switched.view.spread], [null, 1], id + ': Isolate released and Separate off');
      switched.view.resetCamera(cols.length ? cols : [0]);                             // newSpace() -> frameAll(true)
    }
    switched.frame();
    for (const [how, s] of changed ? [['chosen', built], ['switched to', switched]] : [['chosen', built]]) {
      const v = s.view;
      // stats.nodes counts a node only when its middle and every corner pass the near cut; project() gives an object
      // for NaN, so the numbers are checked too.
      assert.equal(v.stats.nodes, standingOf(m).length, id + ' ' + how + ': every standing node is drawn');
      assert.equal(v.stats.offscreen, 0, id + ' ' + how + ': every node on screen');
      assert.ok(v.hit.every(h => [h.x, h.y, h.depth].every(Number.isFinite)), id + ' ' + how + ': a node is drawn at no number');
    }
    if (E.spaceOf(look)) {                                                              // a space is asked only on a change
      const v = built.view, asked = v.spaceInfo.asked, agent = standingOf(m).find(n => n.cls === 'agent');
      v.orbit(.3, .1); built.frame(); v.zoom(.9); built.frame(); v.pan(30, 10); built.frame(); v.dataChanged(); built.frame();
      assert.equal(v.spaceInfo.asked, asked, id + ': turning, zooming, panning or a frame with the same data asked the space');
      v.setSelected(agent.id); built.frame();
      assert.equal(v.spaceInfo.asked, asked + 1, id + ': a selection asks once');
    }
  }
});

for (const id of BUILT) test('look ' + id + ': no two nodes stand on one spot, also separated and isolated; Isolate shows its session and the servers', () => {
  for (const m of [FIXED.model(), BIG()]) {
    const col = m.columnsInUse()[1];
    for (const [name, set] of [['as chosen', () => {}], ['separated', v => v.setSpread(L.SPREAD)], ['isolated', v => v.isolate(col)],
      ['isolated and separated', v => { v.setSpread(L.SPREAD); v.isolate(col); }]]) {
      const s = sceneIn(LOOKS[id], m); set(s.view); s.frame();
      const hit = s.view.hit;
      for (let i = 0; i < hit.length; i++) for (let j = i + 1; j < hit.length; j++) {
        const a = hit[i], b = hit[j];
        assert.ok(Math.hypot(a.base[0] - b.base[0], a.base[1] - b.base[1], a.base[2] - b.base[2]) >= 8, id + ' ' + name + ': ' + a.id + ' and ' + b.id + ' stand on one spot');
      }
      if (name.startsWith('isolated')) {
        const ids = new Set(hit.map(h => h.id));
        for (const n of standingOf(m)) if (n.col === col || n.col === L.DOCK) assert.ok(ids.has(n.id), id + ' ' + name + ': ' + n.id + ' is not shown');
      }
    }
  }
});

/* The camera's words (LOOKS.md, "The camera's words"). First every built look: its camera stays inside what its space
   says, moving it asks the space nothing, and only the owner moves it. A look on the floors moves as it always did. */
for (const id of BUILT) test('look ' + id + ': its camera keeps its words, moving it asks nothing, and only the owner moves it', () => {
  const look = LOOKS[id], sp = E.spaceOf(look), { view, frame, model } = sceneIn(look), cam = () => JSON.stringify(view.camera);
  if (!sp) {                                         // a floors look: the new entry points are today's calls, number for number
    const twin = sceneIn(look).view;
    view.dragBy(40, 25, false); twin.orbit(40 * .006, 25 * .005); view.dragBy(40, 25, true); twin.pan(40, 25);
    view.keyStep('+'); twin.zoom(.88); view.keyStep('-'); twin.zoom(1.14);
    view.keyStep('ArrowLeft'); twin.orbit(-.1, 0); view.keyStep('ArrowUp'); twin.orbit(0, .08);
    view.focus(FIXED.SELECTED);
    assert.equal(cam(), JSON.stringify(twin.camera), id + ': a floors camera moved otherwise than today');
    assert.deepEqual(Object.keys(view.camera), ['yaw', 'pitch', 'distance', 'target'], id + ': a floors camera has its four fields');
    return;
  }
  const W = E.wordsOf(sp), S0 = view.spaced(), start = JSON.parse(cam()), n0 = view.spaceInfo.asked;
  const pose = Object.assign({ yaw: W.start.yaw, pitch: W.start.pitch }, S0.view || {});
  assert.ok(Math.abs(start.yaw - pose.yaw) < 1e-9 && Math.abs(start.pitch - pose.pitch) < 1e-9, id + ': the starting turn and tilt');
  const within = (x, r) => x >= r[0] - 1e-9 && x <= r[1] + 1e-9;
  for (const move of [() => view.dragBy(300, 200, false), () => view.dragBy(-900, -40, true), () => view.keyStep('-'),
    () => view.keyStep('+'), () => view.keyStep('ArrowLeft'), () => view.keyStep('ArrowUp'), () => view.orbit(9, 9)]) {
    move(); frame();
    const c = view.camera;
    if (W.turn === 'locked') assert.equal(c.yaw, start.yaw, id + ': the turn is locked');
    if (W.turn === 'quarter') { const q = (c.yaw - start.yaw) / (Math.PI / 2); assert.ok(Math.abs(q - Math.round(q)) < 1e-9, id + ': quarter turns'); }
    if (Array.isArray(W.turn)) assert.ok(within(c.yaw, W.turn), id + ': the turn ' + c.yaw);
    if (W.tilt === 'locked') assert.equal(c.pitch, start.pitch, id + ': the tilt is locked');
    if (Array.isArray(W.tilt)) assert.ok(within(c.pitch, W.tilt), id + ': the tilt ' + c.pitch);
    assert.ok(within(c.distance, W.zoom), id + ': the distance ' + c.distance);
    if (W.wheel === 'widen') assert.ok(within(c.lens, W.lens), id + ': the lens ' + c.lens); else assert.equal(c.lens, undefined, id + ': only a view that widens has a lens');
    const ax = view.spaced().axis;
    if (ax && (W.wheel === 'fly' || W.wheel === 'step' || W.drag === 'slide' || W.altDrag === 'slide'))
      assert.ok(within(c.target.reduce((s, v, i) => s + (v - ax.origin[i]) * ax.dir[i], 0), [ax.min, ax.max]), id + ': the target left its axis');
  }
  assert.equal(view.spaceInfo.asked, n0, id + ': moving the camera asked the space');
  if (W.flat) { const p = E.projectSpace([0, 0, 0], view.camera, 1280, 720, true), q = E.projectSpace([0, 0, 500], view.camera, 1280, 720, true); assert.equal(p.scale, q.scale, id + ': no perspective'); }
  // R: back to the starting view.
  view.resetCamera(); frame();
  for (const key of ['yaw', 'pitch', 'distance']) assert.ok(Math.abs(view.camera[key] - start[key]) < 1e-6, id + ': R gives back ' + key);
  assert.ok(view.camera.target.every((v, i) => Math.abs(v - start.target[i]) < 1e-6), id + ': R gives back the target');
  // Data, and a selection the model makes, never move the camera. The event is written here: no fixture changes.
  const last = FIXED.events().slice(-1)[0], before = cam();
  model.apply(Object.assign({}, last, { ev: 'tool.start', call: 'call_looks_extra', tool: 'Read', server: undefined, seq: last.seq + 1, t: last.t + 250 }));
  view.dataChanged(); frame(); view.setSelected(FIXED.SELECTED); frame();
  assert.equal(cam(), before, id + ': data or the model\'s selection moved the camera');
  assert.ok(view.spaceInfo.asked >= n0 + 2, id + ': the new data and the selection were asked');
  // The owner's own selection: what `select` says.
  view.focus(FIXED.SELECTED); frame();
  if (W.select === 'none') assert.equal(cam(), before, id + ': select none moved the camera');
  else {
    assert.notEqual(cam(), before, id + ': selecting did not ' + W.select);
    assert.ok(view.hit.some(h => h.id === FIXED.SELECTED), id + ': the selected agent left the view');
  }
});

/* The shared 3D controls ignore a look's orientation limits. The expected directions are written out here; they are not read
   back from faceBasis, which is what freeFly and freePan use. */
test('free move: every look can turn, tilt, slide and fly in 3D, and a locked drag still locks', () => {
  const near = (v, want, id) => assert.ok(Math.abs(v - want) < 1e-6, id + ': ' + v + ' expected ' + want);
  const pose = (view, yaw, pitch) => { view.camera.yaw = yaw; view.camera.pitch = pitch; view.camera.distance = 1000; view.camera.target = [0, 0, 0]; };
  for (const id of BUILT) {
    const { view } = sceneIn(LOOKS[id]), asked = view.spaceInfo.asked, W = view.activeWords();
    const yaw0 = view.camera.yaw, pitch0 = view.camera.pitch, target0 = view.camera.target.slice();
    view.freeOrbit(0.2, 0.15);
    near(view.camera.yaw, yaw0 + 0.2, id + ' yaw');
    near(view.camera.pitch, Math.max(-1.55, Math.min(1.55, pitch0 + 0.15)), id + ' pitch');
    assert.deepEqual(view.camera.target, target0, id + ': looking around does not slide the target');
    assert.equal(view.spaceInfo.asked, asked, id + ': free move asked the space');
    if (W && W.turn === 'locked' && W.tilt === 'locked') {
      const yaw = view.camera.yaw, pitch = view.camera.pitch;
      view.dragBy(80, 40, false);
      near(view.camera.yaw, yaw, id + ' locked yaw');
      near(view.camera.pitch, pitch, id + ' locked pitch');
    }
  }
  const { view } = sceneIn(LOOKS.paper);
  pose(view, 0, 0);
  view.freeFly(0, 0, 1); near(view.camera.target[0], 0, 'W x'); near(view.camera.target[1], 0, 'W y'); near(view.camera.target[2], 80, 'W looks along +z');
  pose(view, 0, 0); view.freeFly(1, 0, 0); near(view.camera.target[0], 80, 'D is +x'); near(view.camera.target[2], 0, 'D z');
  pose(view, 0, 0); view.freeFly(0, 1, 0); near(view.camera.target[1], 80, 'E is world up');
  pose(view, Math.PI / 2, 0); view.freeFly(0, 0, 1); near(view.camera.target[0], 80, 'facing +x, W is +x'); near(view.camera.target[2], 0, 'facing +x, W z');
  pose(view, Math.PI / 2, 0); view.freeFly(1, 0, 0); near(view.camera.target[2], -80, 'facing +x, D is -z');
  pose(view, 0, 0.5); view.freeFly(0, 0, 1);
  assert.ok(view.camera.target[1] < -30, 'pitched down, W descends');
  assert.ok(view.camera.target[2] > 50, 'pitched down, W still goes forward');
  pose(view, 0, 0); view.camera.target = [10, 20, 30];
  const before = E.project([0, 0, 0], view.camera, 1280, 720);
  view.freePan(40, 0);
  const after = E.project([0, 0, 0], view.camera, 1280, 720);
  assert.ok(after.x > before.x + 20, 'a drag to the right carries the scene right');
  near(view.camera.target[1], 20, 'level pan keeps height');
  pose(view, 0, Math.PI / 2); view.freePan(0, 30);
  assert.ok(view.camera.target[2] > 0, 'looking down, a drag down slides along +z');
  near(view.camera.target[1], 0, 'looking down, a drag down is not world up');
  view.camera.distance = 260; view.freeZoom(0.5); near(view.camera.distance, 130, 'dolly goes closer than a look\'s own zoom');
  view.freeOrbit(0, 9); near(view.camera.pitch, 1.55, 'pitch stops short of straight down');
});

test('free move: W flies and Alt-drag looks around, through the canvas listeners', () => {
  const listeners = {};
  const canvas = {
    width: 1280, height: 720,
    getContext: () => new Proxy({}, { get: () => () => {} }),
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
    setPointerCapture() {}, classList: { add() {}, remove() {}, toggle() {} },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 })
  };
  const model = FIXED.model(); model.takeClosed();
  const view = new E.View(canvas, { model, look: LOOKS.paper, env: { raf() {}, setTimeout() { return 1; }, now: () => 0 } });
  view.setSize(1280, 720, 1);
  view.camera.yaw = 0; view.camera.pitch = 0; view.camera.distance = 1000; view.camera.target = [0, 0, 0];
  listeners.keydown[0]({ key: 'w', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault() {} });
  assert.ok(Math.abs(view.camera.target[2] - 80) < 1e-6, 'W through the listener flies along +z');
  const yaw = view.camera.yaw;
  listeners.pointerdown[0]({ clientX: 0, clientY: 0, pointerId: 1, altKey: true, button: 0, shiftKey: false, preventDefault() {} });
  listeners.pointermove[0]({ clientX: 50, clientY: 0, pointerId: 1 });
  assert.ok(Math.abs(view.camera.yaw - yaw - 50 * .006) < 1e-9, 'Alt-drag turns even though Paper locks the turn');
});

/* Then the words themselves, on a look made for the test: NEXUS with a space that stands every node where the floors do. */
test('the camera\'s words: drag and zoom key actions, view limits, and selection', () => {
  const AXIS = { origin: [0, 0, 0], dir: [1, 0, 0], min: -3000, max: 5000, step: 150 };
  const worded = (camera, more) => sceneIn(Object.assign({}, LOOKS.nexus, { id: 'worded', space: { id: 'worded', camera,
    layout: i => Object.assign({ places: new Map(standingOf(i.model).map(n => [n.id, { at: L.position(n, 1) }])) }, more) } }));
  /** The camera's fields that `act` changed, by name. */
  const moved = (view, act) => {
    const a = JSON.parse(JSON.stringify(view.camera)); act();
    const b = view.camera;
    return ['yaw', 'pitch', 'distance', 'lens'].filter(k => a[k] !== b[k]).concat(a.target.some((v, i) => v !== b.target[i]) ? ['target'] : []).sort().join(' ');
  };
  const copy = view => JSON.parse(JSON.stringify(view.camera));

  // A drag: the plain one does its word; the other one (Shift, the right button) is said apart.
  for (const [drag, more, wanted] of [['turn', {}, 'pitch yaw'], ['roll', {}, 'yaw'], ['look', {}, 'pitch yaw'], ['pan', {}, 'target'], ['ground', {}, 'target'],
    ['slide', { axis: AXIS }, 'pitch target'], ['none', {}, '']]) {
    const { view } = worded({ drag, altDrag: 'none' }, more), a = copy(view), frames = view.redraw.reasons.size;
    assert.equal(view.spaceInfo.error, '', drag);
    assert.equal(moved(view, () => view.dragBy(60, 30, false)), wanted, 'drag ' + drag);
    const b = view.camera;
    if (drag === 'turn') assert.deepEqual([b.yaw, b.pitch], [a.yaw + 60 * .006, a.pitch + 30 * .005], 'turn: today\'s rate');
    if (drag === 'roll') assert.equal(b.yaw, a.yaw + 60 * .006, 'roll: the turn alone');
    if (drag === 'look') assert.ok(b.yaw < a.yaw && b.pitch < a.pitch, 'look: the sky follows the hand');
    if (drag === 'ground') assert.equal(b.target[1], a.target[1], 'ground: the target keeps its height');
    if (drag === 'slide') assert.deepEqual([b.target[1], b.target[2], b.target[0] < a.target[0]], [a.target[1], a.target[2], true], 'slide: along the axis alone, the land following the hand');
    if (drag === 'none') assert.equal(view.redraw.reasons.size, frames, 'none: no frame is asked for');
    assert.equal(moved(view, () => view.dragBy(60, 30, true)), '', 'drag ' + drag + ': the other drag is none');
  }
  { const { view } = worded({ drag: 'none', altDrag: 'roll' }); assert.equal(moved(view, () => view.dragBy(60, 30, true)), 'yaw', 'the other drag has its own word'); }

  // Plus and minus follow the camera's wheel word. A touch pinch always zooms.
  for (const [wheel, more, wanted, zoomed] of [['zoom', {}, 'distance', 'distance'], ['fly', { axis: AXIS }, 'target', 'distance'], ['scroll', {}, 'target', 'distance'],
    ['step', { axis: Object.assign({}, AXIS, { stops: [-2500, 4500], distance: 700 }) }, 'distance target', 'distance'], ['lean', { lean: 200 }, 'distance target', 'distance target'], ['widen', {}, 'lens', 'lens']]) {
    // (Leaning out past the fitted distance leaves the target on the centre, so - is not asked of 'lean'.)
    for (const key of wheel === 'lean' ? ['+'] : ['+', '-']) {
      const { view } = worded({ wheel }, more);
      assert.equal(view.spaceInfo.error, '', wheel);
      assert.equal(moved(view, () => view.keyStep(key)), wanted, wheel + ': ' + key);
    }
    const { view } = worded({ wheel }, more), a = copy(view);
    assert.equal(moved(view, () => view.zoom(.9)), zoomed, wheel + ': touch pinch zoom');
    if (wheel === 'widen') assert.ok(view.camera.lens > a.lens, 'widen: nearer is a larger lens'); else assert.equal(view.camera.lens, undefined, wheel + ': no lens');
  }
  { // Fly moves one axis step, and step goes to the next stop and applies its distance.
    const fly = worded({ wheel: 'fly' }, { axis: AXIS }).view, x = fly.camera.target[0];
    fly.keyStep('+'); assert.ok(Math.abs(fly.camera.target[0] - (x + 150)) < 1e-9, 'fly: one step in');
    const step = worded({ wheel: 'step' }, { axis: Object.assign({}, AXIS, { stops: [-2500, 4500], distance: 700 }) }).view;
    step.keyStep('+'); assert.ok(Math.abs(step.camera.target[0] - 4500) < 1e-9 && step.camera.distance === 700, 'step: lands on the stop, at its distance');
    step.keyStep('-'); assert.ok(Math.abs(step.camera.target[0] + 2500) < 1e-9, 'step: back one stop');
  }

  // The limits of the turn and the tilt.
  { const { view } = worded({ turn: 'locked', tilt: 'locked' }); assert.equal(moved(view, () => { view.dragBy(60, 30, false); view.orbit(3, 3); view.keyStep('ArrowLeft'); }), '', 'locked: nothing turns'); }
  { const { view } = worded({ turn: [-.5, 0], tilt: [.2, .5] }); view.orbit(9, 9); assert.deepEqual([view.camera.yaw, view.camera.pitch], [0, .5], 'a range holds'); }
  { const { view } = worded({ tilt: 'free' }); view.orbit(0, 9); assert.ok(view.camera.pitch > 9, 'a free tilt goes over the top'); }
  { const { view } = worded({ turn: 'quarter' }), yaw = view.camera.yaw;
    view.dragBy(40, 0, false); assert.equal(view.camera.yaw, yaw, 'quarter: less than a quarter\'s worth turns nothing');
    view.dragBy(60, 0, false); assert.equal(view.camera.yaw, yaw + Math.PI / 2, 'quarter: counted in the drag\'s distance');
    view.keyStep('ArrowLeft'); assert.ok(Math.abs(view.camera.yaw - yaw) < 1e-12, 'quarter: a key is one quarter'); }
  { // No perspective: far things are not smaller, and nothing is cut for being near.
    const { view } = worded({ flat: true }), p = E.projectSpace([0, 0, 0], view.camera, 1280, 720, true), q = E.projectSpace([0, 0, 900], view.camera, 1280, 720, true);
    assert.equal(p.scale, q.scale); assert.equal(view.stats.nodes, standingOf(FIXED.model()).length, 'flat: every node is drawn');
    assert.ok(E.projectSpace([0, 0, -1e6], view.camera, 1280, 720, true), 'flat: no near cut'); }
  { // A word that is not one takes its default, and a space that says nothing has the floors' camera.
    const W = E.wordsOf({ camera: { turn: 'sideways', tilt: [1, 0], drag: 7, wheel: 'spin', zoom: [5], select: 'explode' } }), plain = worded(undefined).view, floors = sceneIn(LOOKS.nexus).view;
    assert.deepEqual([W.turn, W.tilt, W.drag, W.altDrag, W.wheel, W.zoom, W.flat, W.select], ['free', [-.1, 1.5], 'turn', 'pan', 'zoom', [260, 14000], false, 'none']);
    for (const v of [plain, floors]) { v.resetCamera(); v.dragBy(40, 25, false); v.dragBy(-30, 12, true); v.keyStep('ArrowRight'); v.keyStep('-'); }
    for (const key of ['yaw', 'pitch']) assert.equal(plain.camera[key], floors.camera[key], 'a space with no camera turns as the floors do: ' + key);
    assert.deepEqual(Object.keys(plain.camera), ['yaw', 'pitch', 'distance', 'target'], 'and its camera has the four fields'); }

  // A selection: the model's own never moves the view; the owner's does what the word says.
  const agent = FIXED.SELECTED;
  for (const [select, more, wanted] of [['none', {}, ''], ['pivot', {}, 'target'], ['face', {}, 'pitch yaw'], ['behind', {}, 'distance pitch yaw'], ['aim', {}, 'distance pitch target yaw'],
    ['focus', { focus: { yaw: 1, distance: 900 } }, 'distance yaw'], ['focus', {}, '']]) {
    const { view, frame } = worded({ select }, more);
    const eyeOf = c => [c.target[0] - c.distance * Math.cos(c.pitch) * Math.sin(c.yaw), c.target[1] + c.distance * Math.sin(c.pitch), c.target[2] - c.distance * Math.cos(c.pitch) * Math.cos(c.yaw)];
    assert.equal(moved(view, () => { view.setSelected(agent); frame(); view.dataChanged(); frame(); }), '', select + ': the model\'s selection and data move nothing');
    const from = eyeOf(view.camera);
    assert.equal(moved(view, () => view.focus(agent)), wanted, 'select ' + select);
    const mid = view.spaced().nodes.get(agent).mid, now = view.camera;
    if (select === 'pivot' || select === 'aim') assert.deepEqual(now.target, mid, select + ': it looks at the node');
    if (select === 'aim') assert.ok(eyeOf(now).every((v, i) => Math.abs(v - from[i]) < 1e-6), 'aim: the eye stays where it is');
    if (wanted) {
      frame();
      if (select === 'behind') assert.ok(E.projectSpace(mid, view.camera, 1280, 720, false), 'behind: the selected agent is in front of the camera');
      else assert.ok(view.hit.some(h => h.id === agent), select + ': the selected agent is in view');
    }
  }
});

/** Whether a filled rectangle, under the translate and scale it was drawn with, covers a scene of w x h. */
function covers(rect, w, h) {
  const u = rect.under || { x: 0, y: 0, sx: 1, sy: 1 }, left = u.x + rect.x * u.sx, top = u.y + rect.y * u.sy;
  return left <= 1e-6 && top <= 1e-6 && left + rect.w * u.sx >= w - 1e-6 && top + rect.h * u.sy >= h - 1e-6;
}
/** Captions beside a solid align to the leader. Above or below, they are centred. */
function firstLines(view, drawn) {
  return view.labels.map(box => {
    const text = drawn.texts.find(t => t.text === box.lines[0] && t.x >= box.x && t.x <= box.x + box.w && t.y >= box.y && t.y <= box.y + box.h);
    return { id: box.id, color: text ? text.color : null };
  });
}

/* ---------- the contract itself, on a look made for the tests ---------- */

test('the contract: a look that uses every knob is a complete look', () => {
  const look = Object.assign({}, KNOBS, { page: Object.assign({}, KNOBS.page) });
  delete look.page.notAKey;
  assert.deepEqual(problems(look), []);
  assert.deepEqual(problems(KNOBS), ['page.notAKey is not one of: ' + Object.keys(R.PAGE).join(', ')], 'a key outside the list is reported');
  assert.deepEqual(Object.keys(look.page).sort(), Object.keys(R.PAGE).sort(), 'the test look sets every page variable');
});

test('the contract: every page variable is one CSS custom property that style.css uses with a fall-back', () => {
  const css = fs.readFileSync(path.join(MEDIA, 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const names = Object.values(R.PAGE);
  assert.equal(new Set(names).size, names.length);
  for (const name of names) {
    assert.match(name, /^--[a-z-]+$/);
    if (name === '--ui') { assert.ok(/:root\s*\{[^}]*--ui:/.test(css), '--ui has its value in :root'); continue; }
    assert.ok(css.includes('var(' + name + ', '), name + ' is used with a fall-back');
    assert.ok(!new RegExp(name + '\\s*:').test(css), name + ' is set by a look only, never by the stylesheet');
  }
  // applyPage sets what a look gives and clears what it does not; a key outside the list is never set.
  const set = new Map(), style = { setProperty: (k, v) => set.set(k, v), removeProperty: k => set.delete(k) };
  R.applyPage(KNOBS, style);
  assert.deepEqual([...set.keys()].sort(), names.slice().sort());
  assert.equal(set.get('--radius'), '11px');
  R.applyPage(LOOKS.nexus, style);
  assert.equal(set.size, 0, 'a look that sets none clears them all');
  assert.equal(R.swatchBack(KNOBS), KNOBS.palette.bg, 'panels with their own ink: a swatch stands on the stage\'s colour');
  assert.equal(R.swatchBack(LOOKS.nexus), '');
  // Two fonts in the panels: the small spaced headings have their own variable, and fall back on the headings' font.
  assert.equal(R.PAGE.labelFont, '--label-font');
  assert.ok(css.includes('var(--label-font, var(--head-font, var(--ui)))'), 'the small headings: the label font, else the headings\' font, else the page\'s');
  assert.equal((css.match(/--label-font/g) || []).length, 1, 'only the small headings (.side h3) use the label font');
});

/* ---------- the size rule ---------- */

/* What the page's rows measure in one look at one window size (run in the page). */
const ROWS = `(() => {
  const height = selector => document.querySelector(selector).getBoundingClientRect().height;
  return { width: Monitor3D.view.width, height: Monitor3D.view.height, bar: height(".bar"), chips: height(".scopes"), work: height(".work") };
})()`;

const SIZES = [{ width: 1280, height: 720 }, { width: 800, height: 600 }, { width: 560, height: 600 }];
const SIZE_LABELS = { width: "scene width", height: "scene height", bar: "top bar height", chips: "workspace chips height", work: "main area height" };
function sizeProblems(id, rows, baseId, base, at) {
  return Object.entries(SIZE_LABELS).filter(([key]) => Math.abs(rows[key] - base[key]) >= .05)
    .map(([key, label]) => id + " at " + at + ": " + label + " is " + rows[key] + " px, and " + base[key] + " px in " + baseId);
}

test("the size rule names the look and each changed dimension", () => {
  const base = { width: 556, height: 503, bar: 39, chips: 35, work: 503 };
  assert.deepEqual(sizeProblems("lattice", base, "nexus", base, "800 x 600"), []);
  const changed = { ...base, height: 502, chips: 36 };
  assert.deepEqual(sizeProblems("lattice", changed, "nexus", base, "800 x 600"), [
    "lattice at 800 x 600: scene height is 502 px, and 503 px in nexus",
    "lattice at 800 x 600: workspace chips height is 36 px, and 35 px in nexus"
  ]);
});

function meshFillOf(palette, color, emphasis = 1) {
  const channels = value => {
    const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value)?.[1];
    if (hex) return (hex.length === 3 ? [...hex].map(n => n + n) : hex.match(/../g)).map(n => parseInt(n, 16));
    return /^rgb\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*\)$/i.exec(value)?.slice(1).map(Number);
  };
  const ink = channels(color), backing = channels(palette.bg), opacity = Math.min(palette.fill * emphasis, 1);
  if (!ink || !backing || !palette.solid || !opacity) return { color, alpha: opacity };
  const weight = palette.solid * (1 - opacity), alpha = opacity + weight;
  const result = backing.map((value, i) => Math.round((value * weight + ink[i] * opacity) / alpha));
  return { color: 'rgb(' + result.join(',') + ')', alpha };
}

test('the contract: an outline colour apart from the fill, faces, and a caption size', () => {
  const { view, drawn, frame } = sceneIn(KNOBS), pal = KNOBS.palette;
  // Every mesh edge is stroked in the outline colour; the class's colour is the fill.
  const edges = drawn.strokes.filter(s => s.color === pal.outline && s.alpha === 1 && s.width > 0 && s.width <= KNOBS.lineWidth);
  assert.ok(edges.length >= view.stats.nodes, 'each node\'s edges are in the outline colour: ' + edges.length);
  assert.ok(!drawn.strokes.some(s => s.width > 0 && s.width <= KNOBS.lineWidth && Object.values(pal.cls).includes(s.color) && s.alpha === 1 && s.dash.length === 0 && s.lines > 2), 'no mesh is outlined in its class\'s colour');
  const hasFill = cls => {
    const paint = meshFillOf(pal, pal.cls[cls]);
    return f => f.color === paint.color && f.alpha === paint.alpha;
  };
  for (const cls of ['agent', 'resource', 'mcp']) assert.ok(drawn.fills.some(hasFill(cls)), cls + ' is filled in its class\'s colour');
  // A mesh with `faces: []` (the cross) is only stroked. A pile of folded tools is a box, and is filled.
  const piles = [...FIXED.model().nodes.values()].filter(n => n.cls === 'stack' && n.of === 'tool').length;
  const toolFills = drawn.fills.filter(hasFill('tool'));
  assert.equal(toolFills.length, piles, 'only a tool pile gets a fill');
  assert.ok(toolFills.every(f => f.moves > 0));
  // A flat polygon is filled as drawn: one face, as many corners as the mesh.
  assert.ok(drawn.fills.filter(hasFill('agent')).some(f => f.moves === 1 && f.lines === 2), 'the triangle is filled by its one face');
  // Model names carry more weight than the effort row. Both scale with the look.
  view.hover = FIXED.SELECTED; frame();
  const sizes = new Set(drawn.texts.map(t => /(\d+(?:\.\d+)?)px/.exec(t.font)[1]));
  assert.ok(sizes.has('18') && sizes.has('15'), [...sizes].join(' '));
  assert.ok(!sizes.has('10') && !sizes.has('11'), 'no caption is left at the default size: ' + [...sizes].join(' '));
  // The same model with the same number of visible lines.
  const pointed = look => { const s = sceneIn(look); s.view.hover = FIXED.SELECTED; s.frame(); return s.view.labels.find(b => b.id === FIXED.SELECTED); };
  const usual = pointed(LOOKS.nexus), tall = pointed(KNOBS);
  assert.ok(usual.lines.length >= 2 && tall.lines.length === usual.lines.length);
  assert.ok(tall.h > usual.h);
  // merge carries faces, and a mesh of the looks before this contract has none.
  assert.equal(E.shapes.merge(E.shapes.box(2, 2, 2), E.shapes.box(2, 2, 2, 2)).faces, undefined);
  const mixed = E.shapes.merge(E.shapes.box(2, 2, 2), E.shapes.polygon([[0, 0, 0], [1, 0, 0], [0, 1, 0]]));
  assert.deepEqual(mixed.faces, [[8, 9, 10]]);
  assert.deepEqual(mixed.lines.slice(-3), [[8, 9], [9, 10], [10, 8]]);
});

test('the contract: an icon shows the whole of any mesh the contract allows, and an icon that always fitted is drawn as it was', () => {
  const S = E.shapes, usual = { yaw: -0.5, pitch: 0.42, distance: 84, target: [0, 11, 0] };
  const SIZES_PX = [18, 22, 40];        // the legend's 22, the inspector's 40, and a smaller one
  /** How far the mesh's corners leave an icon of `size` px under a camera, in px; 0 or less when all of it is inside by `pad`. */
  const over = (mesh, camera, size, pad) => Math.max(...mesh.vertices.map(v => { const q = E.project(v, camera, size, size); return q ? Math.max(pad - q.x, q.x - (size - pad), pad - q.y, q.y - (size - pad)) : Infinity; }));      // no point: too near the camera to be drawn at all
  // Meshes at the contract's limits: 80 tall and 31 from the slot's centre; a bare mast of 80; a resource's 17.
  const limits = { 'a block 62 x 80 x 62': S.box(62, 80, 62), 'a mast 80 tall': S.merge(S.box(20, 10, 20), S.path([[0, 10, 0], [0, 80, 0]])), 'a tower 34 x 80 x 34': S.box(34, 80, 34), 'a slab 62 x 4 x 62': S.box(62, 4, 62) };
  for (const [name, mesh] of Object.entries(limits)) for (const size of SIZES_PX) {
    const camera = E.iconCamera(mesh, size);
    assert.ok(over(mesh, camera, size, E.ICON.pad) <= 1e-6, name + ' at ' + size + ' px leaves its icon by ' + over(mesh, camera, size, 0).toFixed(2) + ' px');
    assert.deepEqual([camera.yaw, camera.pitch], [usual.yaw, usual.pitch], 'seen from the same side as every icon');
    assert.ok(camera.distance >= usual.distance && camera.distance < E.ICON.far, name + ': from ' + camera.distance.toFixed(1) + ' away');
  }
  // The camera the icon always had cut the tall ones off: that is what this repairs.
  assert.ok(over(limits['a mast 80 tall'], usual, 22, 0) > 15 && over(limits['a block 62 x 80 x 62'], usual, 40, 0) > 30);
  // It is no farther back than it must be: a little nearer, the tall block no longer fits.
  const fitted = E.iconCamera(limits['a block 62 x 80 x 62'], 40);
  assert.ok(over(limits['a block 62 x 80 x 62'], Object.assign({}, fitted, { distance: fitted.distance - 1 }), 40, E.ICON.pad) > 0);
  // drawIcon draws with that camera: every point it is asked to draw lies inside the icon.
  const points = [], rec = { clearRect() {}, beginPath() {}, closePath() {}, fill() {}, stroke() {}, setLineDash() {}, moveTo(x, y) { points.push([x, y]); }, lineTo(x, y) { points.push([x, y]); } };
  E.drawIcon(rec, { mesh: () => limits['a mast 80 tall'], palette: { fill: .1 } }, 'agent', '#fff', 22);
  assert.ok(points.length > 20 && points.every(p => p[0] >= 0 && p[0] <= 22 && p[1] >= 0 && p[1] <= 22), 'drawn inside the icon: ' + points.length + ' points');
  // The looks that must not change: every one of their meshes keeps the camera the icon always had, exactly.
  for (const key of MESH_KEYS) for (const size of SIZES_PX)
    assert.deepEqual(E.iconCamera(LOOKS.nexus.mesh(key), size), usual, 'nexus: the icon of ' + key + ' at ' + size + ' px');
  // The slack: a mesh about 44 tall (the NEXUS mock-up's octahedron agent, a look until 0.5.0) leaves its icon by its tip,
  // 4.7 % of the icon's size, and keeps the camera it had.
  const tall = S.octahedron(22);
  assert.ok(over(tall, usual, 22, 0) > 1 && over(tall, usual, 22, 0) < 22 * E.ICON.slack);
  // Every built look: no icon leaves its box by more than that slack.
  for (const id of BUILT) for (const key of MESH_KEYS) for (const size of SIZES_PX) {
    const mesh = LOOKS[id].mesh(key), out = over(mesh, E.iconCamera(mesh, size), size, 0);
    assert.ok(out <= size * E.ICON.slack + 1e-9, id + ': the icon of ' + key + ' at ' + size + ' px is cut off by ' + out.toFixed(2) + ' px');
  }
});

test('the contract: a ground that is not flat is one still gradient, round or straight, in place of the flat fill; a look without one draws as before', () => {
  const pal = (ground, more) => Object.assign({}, LOOKS.nexus.palette, ground === undefined ? {} : { ground }, more);
  const paint = (palette, w = 1280, h = 720) => { const { canvas, drawn } = fakeCanvas(), ctx = canvas.getContext('2d'); return { error: E.paintGround(ctx, palette, w, h), drawn, ctx }; };
  // No ground: the flat background, exactly the three steps the engine took before, and nothing else.
  const flat = paint(pal());
  assert.deepEqual([flat.error, flat.drawn.gradients.length, flat.drawn.rects], ['', 0, [{ x: 0, y: 0, w: 1280, h: 720, color: LOOKS.nexus.palette.bg, alpha: 1, under: null }]]);
  assert.equal(flat.ctx.fillStyle, LOOKS.nexus.palette.bg);
  // Round: a circle of radius 1 stretched to the ellipse through the farthest corner (CSS's own default), round `at`.
  const stops = [[0, '#0b2630'], [.45, '#06111c'], [.95, '#030910']];
  const round = paint(pal({ shape: 'round', at: [.5, .75], stops }));
  assert.equal(round.error, '');
  assert.deepEqual([round.drawn.gradients.length, round.drawn.gradients[0].kind, round.drawn.gradients[0].args, round.drawn.gradients[0].stops], [1, 'round', [0, 0, 0, 0, 0, 1], stops]);
  assert.equal(round.drawn.rects.length, 1, 'one fill');
  const fill = round.drawn.rects[0];
  assert.equal(fill.color, round.drawn.gradients[0]);
  assert.deepEqual([fill.under.x, fill.under.y], [640, 540], 'centred at 50 % and 75 % of the scene');
  assert.ok(Math.abs(fill.under.sx - 640 * Math.SQRT2) < 1e-9 && Math.abs(fill.under.sy - 540 * Math.SQRT2) < 1e-9, 'out to the farthest corner: ' + JSON.stringify(fill.under));
  assert.ok(covers(fill, 1280, 720), 'the fill covers the scene');
  // The farthest corner (the top left one here) lies on the ellipse's rim, where the last stop is.
  assert.ok(Math.abs(Math.hypot((0 - 640) / fill.under.sx, (0 - 540) / fill.under.sy) - 1) < 1e-9);
  // `at` absent: the middle.
  assert.deepEqual((u => [u.x, u.y])(paint(pal({ shape: 'round', stops })).drawn.rects[0].under), [640, 360]);
  // Straight: from the top to the bottom unless told otherwise; no stretch.
  const down = paint(pal({ shape: 'straight', stops: [[0, '#f5f7f1'], [1, '#e5ede4']] }));
  assert.deepEqual([down.error, down.drawn.gradients[0].kind, down.drawn.gradients[0].args, down.drawn.rects[0].under], ['', 'straight', [640, 0, 640, 720], null]);
  assert.deepEqual(paint(pal({ shape: 'straight', from: [0, 0], to: [1, .5], stops })).drawn.gradients[0].args, [0, 0, 1280, 360]);
  // What is not a ground: the flat background is drawn, and the reason is given.
  const o = (extra) => Object.assign({ shape: 'round', stops }, extra);
  for (const [ground, reason] of [[7, /must be an object/], [null, /must be an object/], [o({ shape: 'spiral' }), /"round" or "straight"/], [o({ at: [.5] }), /ground\.at must be \[x, y\]/], [o({ at: [.5, 1.2] }), /ground\.at/],
    [o({ shape: 'straight', from: [.2, .2], to: [.2, .2] }), /must differ/], [o({ shape: 'straight', to: 'down' }), /ground\.to/], [o({ stops: [[0, '#000']] }), /2 to 6 stops/],
    [o({ stops: new Array(7).fill([.5, '#000']) }), /2 to 6 stops/], [o({ stops: [[.6, '#000'], [.2, '#111']] }), /never falling/], [o({ stops: [[0, '#000'], [1.5, '#111']] }), /from 0 to 1/], [o({ stops: [[0, '#000'], [1, 7]] }), /\[offset, colour\]/]]) {
    assert.match(E.groundProblem(ground), reason, JSON.stringify(ground));
    const bad = paint(pal(ground));
    assert.match(bad.error, reason);
    assert.deepEqual([bad.drawn.gradients.length, bad.drawn.rects.map(r => r.color)], [0, [LOOKS.nexus.palette.bg]], 'the flat background instead');
  }
  assert.equal(E.groundProblem({ shape: 'round', stops }), '');
  assert.equal(E.GROUND.stops, 6);
  // A canvas that refuses a colour (a real one throws), and one that makes no gradient (another test's stand-in): flat, with the reason, and no throw.
  const refusing = { createRadialGradient: () => ({ addColorStop() { throw new Error('not a colour'); } }), calls: [], set fillStyle(v) { this.calls.push(v); }, fillRect(...a) { this.calls.push(a); } };
  assert.equal(E.paintGround(refusing, pal({ shape: 'round', stops }), 100, 50), 'not a colour');
  assert.deepEqual(refusing.calls, [LOOKS.nexus.palette.bg, [0, 0, 100, 50]]);
  const none = { createRadialGradient: () => undefined, calls: [], set fillStyle(v) { this.calls.push(v); }, fillRect(...a) { this.calls.push(a); } };
  assert.ok(E.paintGround(none, pal({ shape: 'round', stops }), 100, 50).length > 0);
  assert.deepEqual(none.calls, [LOOKS.nexus.palette.bg, [0, 0, 100, 50]]);
  // In a view: the ground is the first thing drawn in every frame, one fill, and a look whose ground is wrong is still drawn.
  const { view, drawn, frame } = sceneIn(KNOBS);
  assert.deepEqual([view.groundError, drawn.gradients.length, drawn.rects[0].color === drawn.gradients[0], drawn.gradients[0].stops], ['', 1, true, KNOBS.palette.ground.stops]);
  view.orbit(.2, .1); frame(); view.setSelected(FIXED.SELECTED); frame();
  assert.deepEqual([drawn.gradients.length, drawn.rects.filter(r => r.color === drawn.gradients[0]).length], [1, 1], 'one gradient and one fill in a frame, whatever caused it');
  const broken = sceneIn(Object.assign({}, LOOKS.nexus, { palette: pal({ shape: 'round', stops: [] }) }));
  assert.match(broken.view.groundError, /2 to 6 stops/);
  assert.ok(broken.view.stats.nodes > 20 && broken.drawn.rects[0].color === LOOKS.nexus.palette.bg, 'the scene is drawn on the flat background');
  // Every colour of a ground: the background and each stop. A gradient is never lighter or darker than its stops.
  assert.deepEqual(E.groundColors(pal({ shape: 'round', stops })), [LOOKS.nexus.palette.bg, '#0b2630', '#06111c', '#030910']);
  assert.deepEqual(E.groundColors(pal()), [LOOKS.nexus.palette.bg]);
  assert.deepEqual(E.groundColors(pal('no')), [LOOKS.nexus.palette.bg]);
  // The look's signature covers both additions, so a look that changes them is applied again.
  const plain = Object.assign({}, KNOBS, { palette: Object.assign({}, KNOBS.palette) }), before = R.signature(plain);
  plain.palette.ground = { shape: 'straight', stops };
  const other = R.signature(plain);
  assert.notEqual(other, before);
  plain.palette.captionNode = false;
  assert.notEqual(R.signature(plain), other);
});

test('the contract: a caption in its node\'s colour: the first line at rest, never a state\'s colour, and only where it has 4.5 to 1 against the whole ground', () => {
  // The contrast is WCAG 2's ratio, from the colours as written.
  assert.equal(E.CAPTION_FLOOR, 4.5);
  const about = (a, b) => Math.abs(a - b) < .005;
  assert.ok(about(E.contrast('#000000', '#ffffff'), 21) && about(E.contrast('#fff', 'rgb(0, 0, 0)'), 21), 'black on white is 21 to 1, however it is written');
  assert.ok(about(E.contrast('#777777', '#FFFFFF'), 4.48) && about(E.contrast('#767676', '#ffffff'), 4.54), 'the two greys either side of 4.5 on white');
  assert.ok(about(E.luminance('rgb(255 255 255)'), 1) && E.luminance(' #000 ') === 0);
  for (const unread of ['teal', 'rgba(0, 0, 0, .5)', '#12345', 'rgb(300, 0, 0)', 'color-mix(in srgb, red, blue)', '', null, 7]) assert.equal(E.luminance(unread), null, String(unread));
  assert.equal(E.contrast('teal', '#ffffff'), 0, 'a colour that cannot be read has no contrast');
  // captionColor: palette.caption unless the look asks; then the node's colour where it reaches the floor on every colour of the ground.
  const dark = { bg: '#050913', caption: '#d6f5fa', captionNode: true };
  assert.equal(E.captionColor(Object.assign({}, dark, { captionNode: undefined }), '#58e6ff'), '#d6f5fa', 'not asked for');
  assert.equal(E.captionColor(Object.assign({}, dark, { captionNode: 'yes' }), '#58e6ff'), '#d6f5fa', 'only true asks for it');
  assert.equal(E.captionColor(dark, '#58e6ff'), '#58e6ff');
  assert.equal(E.captionColor(dark, '#3a4a5a'), '#d6f5fa', 'under the floor on the background');
  assert.equal(E.captionColor(dark, 'cyan'), '#d6f5fa', 'a colour the engine cannot read');
  // A ground counts with every stop: a colour that passes on the background and fails on the lightest stop is not used.
  const grey = '#8a8a8a', lit = Object.assign({}, dark, { ground: { shape: 'round', stops: [[0, '#4a4a4a'], [1, '#050913']] } });
  assert.ok(E.contrast(grey, dark.bg) >= 4.5 && E.contrast(grey, '#4a4a4a') < 4.5);
  assert.deepEqual([E.captionColor(dark, grey), E.captionColor(lit, grey), E.captionColor(lit, '#58e6ff')], [grey, '#d6f5fa', '#58e6ff']);
  // In a scene. The test look asks for it; its tool amber is under the floor on its ground, its other colours are over it.
  const pal = KNOBS.palette, { view, drawn, model, frame } = sceneIn(KNOBS);
  const least = color => Math.min(...E.groundColors(pal).map(ground => E.contrast(color, ground)));
  assert.ok(least(pal.cls.tool) < 4.5 && least(pal.cls.agent) >= 4.5 && least(pal.cls.resource) >= 4.5 && least(pal.cls.mcp) >= 4.5, M.CLASSES.map(cls => cls + ' ' + least(pal.cls[cls]).toFixed(2)).join(', '));
  view.zoomAt(1 / 3, 640, 360); frame();                  // close enough that tools are named (E.ZOOMED)
  const lines = firstLines(view, drawn), by = {};
  for (const line of lines) {
    const n = model.nodes.get(line.id), cls = n.cls === 'stack' ? n.of : n.cls;
    (by[cls] = by[cls] || { colors: new Set(), states: new Set() }).colors.add(line.color);
    by[cls].states.add(n.status);
  }
  assert.equal(by.agent, undefined, 'an agent is not named at rest');
  assert.ok(by.tool.states.size >= 2, 'tools in ' + by.tool.states.size + ' states have the one colour: a state never colours a caption');
  assert.deepEqual([...by.tool.colors], [pal.caption], 'a tool\'s amber is under the floor: its caption keeps palette.caption');
  if (by.mcp) assert.deepEqual([...by.mcp.colors], [pal.cls.mcp]);
  for (const line of lines) {
    const n = model.nodes.get(line.id);
    if (n && n.cls === 'resource' && line.id !== FIXED.SELECTED) {
      assert.equal(line.color, E.captionColor(pal, view.colorOf(n)), line.id + ' caption matches contrast-checked node colour');
    }
  }
  // The second line (the state's word) keeps palette.muted, and the workspace names on the tiles keep palette.caption.
  assert.ok(drawn.texts.some(t => t.color === pal.muted), 'a second line in palette.muted');
  for (const tile of view.tileLabels) assert.equal(drawn.texts.find(t => t.text === tile.text && Math.abs(t.x - (tile.x + 2)) < .01).color, pal.caption, 'a tile\'s name');
  // Pointed at or selected, a caption has the ink.
  const other = lines.find(line => model.nodes.get(line.id).cls === 'resource'), colorOfOther = () => firstLines(view, drawn).find(line => line.id === other.id).color;
  view.hover = other.id; frame();
  assert.equal(colorOfOther(), pal.ink, 'the pointed-at caption keeps the ink');
  view.hover = ''; view.setSelected(other.id); frame();
  assert.equal(colorOfOther(), pal.ink, 'the selected caption keeps the ink');
  // And NEXUS itself, which does not ask: every caption at rest in palette.caption.
  const n = sceneIn(LOOKS.nexus);
  n.view.zoomAt(1 / 3, 640, 360); n.frame();
  assert.deepEqual([...new Set(firstLines(n.view, n.drawn).map(line => line.color))], [LOOKS.nexus.palette.caption]);
});

test('the contract: a backdrop at the limits is one path for each item, is kept between frames, and is behind everything', () => {
  let asked = 0;
  const look = Object.assign({}, KNOBS, { backdrop: scene => { asked++; return KNOBS.backdrop(scene); } });
  const { view, drawn, frame } = sceneIn(look), B = E.BACKDROP;
  assert.deepEqual(view.backdropInfo, { segments: B.segments, dots: B.dots, texts: B.texts, styles: B.styles, over: {}, error: '' });
  assert.ok(B.segments >= 1000 && B.styles <= 16, 'the limits: ' + JSON.stringify(B));
  // The first things drawn after the background: 10 strokes for 1,500 segments, then 2 fills for 500 dots.
  const first = drawn.strokes.slice(0, B.styles - 2);
  assert.equal(first.reduce((n, s) => n + s.lines, 0), B.segments, 'every segment is in one of the first ' + first.length + ' strokes');
  assert.ok(first.every(s => s.lines === B.segments / (B.styles - 2) && s.alpha === .35), 'one stroke for each item, whatever it holds');
  assert.deepEqual(first.map(s => s.dash.length), [0, 2, 0, 2, 0, 2, 0, 2, 0, 2], 'a dash is the item\'s own');
  assert.deepEqual(drawn.fills.slice(0, 2).map(f => f.arcs), [B.dots / 2, B.dots / 2], 'one fill for each item of dots');
  assert.equal(drawn.texts.filter(t => /^DISTRICT \d+$/.test(t.text)).length, B.texts);
  assert.equal(drawn.texts.findIndex(t => /^DISTRICT/.test(t.text)), 0, 'the backdrop\'s text is drawn before any floor title or caption');
  // The look is asked once: a second frame, a selection and a turn of the camera only project what was kept.
  assert.equal(asked, 1);
  frame(); view.setSelected(FIXED.SELECTED); frame(); view.orbit(.2, .1); frame();
  assert.equal(asked, 1, 'the backdrop is not asked for again');
  // It is asked again when the floors change (spread, or the columns shown), and when the look is applied again.
  view.setSpread(L.SPREAD); frame();
  assert.equal(asked, 2);
  view.isolate(1); frame();
  assert.equal(asked, 3);
  view.setLook(look); frame();
  assert.equal(asked, 4);
  // What a backdrop is told: the floors, and nothing of the model.
  const scene = E.backdropScene([L.DOCK, 0, 1], 1);
  assert.deepEqual(Object.keys(scene).sort(), ['bounds', 'cell', 'columns', 'floors', 'pitch', 'rowPitch']);
  assert.deepEqual(scene.columns.map(c => [c.dock, c.x, c.z, Object.keys(c.tiles).join()]), [[true, -L.PITCH, 0, 'mcp'], [false, 0, 0, 'agent,tool,resource'], [false, L.PITCH, 0, 'agent,tool,resource']]);
  assert.deepEqual(scene.columns[1].tiles.agent, L.tile(0, 'agent', 1));
  assert.deepEqual(scene.floors, { agent: 510, mcp: 340, tool: 170, resource: 0 });
});

test('the contract: what is over a backdrop\'s limits is not drawn and is counted; a backdrop that throws does not stop the scene', () => {
  const B = E.BACKDROP, line = [[0, 0, 0], [10, 0, 0]];
  const many = { lines: new Array(B.segments + 25).fill(line) }, dots = { dots: new Array(B.dots + 7).fill([0, 0, 0]) };
  const kept = E.compileBackdrop([many, dots, ...new Array(B.texts + 3).fill({ text: 'x', at: [0, 0, 0] }), ...new Array(B.styles).fill({ dots: [[1, 1, 1]] })], LOOKS.nexus.palette);
  assert.deepEqual(kept.count, { segments: B.segments, dots: B.dots, texts: B.texts, styles: 2 });
  assert.deepEqual(kept.over, { segments: 25, dots: B.styles + 7, texts: 3 });
  assert.deepEqual(E.compileBackdrop(new Array(B.styles + 2).fill({ lines: [line] }), LOOKS.nexus.palette).over, { styles: 2 });
  // Things that are not items are left out, and nothing throws.
  const odd = E.compileBackdrop([null, 7, 'x', {}, { lines: 'no' }, { lines: [[[0, 0, 0]]] }, { lines: [[[0, 0, NaN], [1, 1, 1]]] }, { dots: [[1, 2]] }, { text: '', at: [0, 0, 0] }, { text: 'a', at: [0, 0] }], LOOKS.nexus.palette);
  assert.deepEqual(odd.ops, []);
  assert.equal(E.compileBackdrop(undefined, LOOKS.nexus.palette).ops.length, 0);
  // Out-of-range styles are brought inside: alpha 0 to 1, width 0.25 to 6, dot size 0.4 to 6, text 6 to 48 px.
  const tamed = E.compileBackdrop([{ lines: [line], alpha: 9, width: 400 }, { dots: [[0, 0, 0]], size: 90 }, { text: 'big', at: [0, 0, 0], size: 900 }], LOOKS.nexus.palette).ops;
  assert.deepEqual([tamed[0].alpha, tamed[0].width, tamed[1].size, tamed[2].size, tamed[0].color], [1, 6, 6, 48, LOOKS.nexus.palette.line]);
  const broken = Object.assign({}, LOOKS.nexus, { backdrop: () => { throw new Error('boom'); } });
  const { view } = sceneIn(broken);
  assert.equal(view.backdropInfo.error, 'boom');
  assert.ok(view.stats.nodes > 20, 'the scene is still drawn');
  // The helpers: a ring closes on itself and is still; the same seed gives the same scatter.
  const ring = E.strokes.ring([5, 6, 7], 10, 12, .4, .2);
  assert.equal(ring.length, 13);
  assert.deepEqual(ring[0], ring[12]);
  assert.deepEqual(E.strokes.ring([5, 6, 7], 10, 12, .4, .2), ring);
  assert.equal(E.strokes.grid(0, 0, 200, 100, 0, 100).length, 3 + 2);
  const a = E.seeded(3), b = E.seeded(3), c = E.seeded(4);
  const run = f => [f(), f(), f()];
  assert.deepEqual(run(a), run(b));
  assert.notDeepEqual(run(E.seeded(3)), run(c));
  assert.ok(run(E.seeded(9)).every(n => n >= 0 && n < 1));
});

test('the contract: colours read from the page, with fixed fall-backs, and a signature that changes only when they do', () => {
  const look = Object.assign({}, KNOBS, { palette: Object.assign({}, KNOBS.palette) });
  const style = { '--vscode-editor-background': ' #102030 ' };
  const doc = { documentElement: {}, defaultView: { getComputedStyle: () => ({ getPropertyValue: name => style[name] || '' }) } };
  const before = R.signature(look);
  R.refresh(look, doc);
  assert.equal(look.palette.bg, '#102030', 'read from the page, trimmed');
  assert.equal(look.palette.ink, '#1b1b1b', 'absent: the fixed fall-back');
  assert.notEqual(R.signature(look), before);
  const again = R.signature(look);
  assert.equal(R.signature(R.refresh(look, doc)), again, 'nothing changed: the same signature');
  assert.equal(R.refresh(LOOKS.nexus, doc), LOOKS.nexus, 'a look without fromPage is left as it is');
});

test('a look\'s samples are sets of the editor\'s variables', () => {
  assert.deepEqual(samplesOf(LOOKS.nexus), []);
  assert.deepEqual(samplesOf(KNOBS), [['dark', KNOBS.samples.dark]]);
  for (const samples of [7, { Dark: {} }, { 'a/b': {} }, { dark: null }, { dark: { '--bg': '#000' } }, { dark: { '--vscode-editor-background': 7 } }])
    assert.throws(() => samplesOf({ id: 'x', samples }), /^Error: x: /, JSON.stringify(samples));
  // A look's sample changes what fromPage reads, and the look is still a complete look under it.
  const look = Object.assign({}, KNOBS, { palette: Object.assign({}, KNOBS.palette), page: undefined });
  look.fromPage((key, fallback) => KNOBS.samples.dark[key] || fallback);
  assert.equal(look.palette.bg, '#1e1e1e');
  assert.deepEqual(problems(look), []);
});

/* ---------- the themes (themes.js): colours any look can wear ---------- */

const THEMES = TH.shipped(LOOKS);
/** Every colour a palette and its page variables hold, lower case, with the engine's own tool colours and each decor slot. */
function coloursOf(look) {
  const out = new Set(), add = v => { if (typeof v === 'string') out.add(v.toLowerCase()); else if (v && typeof v === 'object') for (const x of Object.values(v)) add(x); };
  for (const key of TH.COLOURS) add(look.palette[key]);
  for (const key of TH.PAGE_COLOURS) add(look.page && look.page[key]);
  for (const kind of Object.values(E.TOOL_KINDS)) add(kind.color);
  for (const act of Object.values(E.FILE_ACTIVITY)) add(act.color);
  add(E.IDLE_MARK);
  for (const c of E.FOLDER_COLORS) add(c);
  for (let i = 0; i < 12; i++) add(E.decor(look.palette, i));
  return out;
}
/** Colours drawn outside path fills, which can use a blended colour. */
const drawnColours = drawn => [...drawn.strokes, ...drawn.texts, ...drawn.rects].map(d => d.color)
  .concat(drawn.gradients.flatMap(g => g.stops.map(stop => stop[1]))).filter(c => typeof c === 'string').map(c => c.toLowerCase());

test('the idle mark is one readable green, in the scene as on the chips, for an idle parent agent alone', () => {
  assert.ok(E.contrast(E.IDLE_MARK.ink, E.IDLE_MARK.back) >= 4.5);
  const css = fs.readFileSync(path.join(__dirname, '..', 'media', 'style.css'), 'utf8');
  assert.ok(css.includes('background: ' + E.IDLE_MARK.back + '; color: ' + E.IDLE_MARK.ink), 'the chips have the same two colours');
  const marks = model => sceneIn(LOOKS.nexus, model).drawn.fills.filter(f => f.color === E.IDLE_MARK.back).length;
  const idle = M.create(), event = { v: 1, agent: 'claude', session: 'idle-0001', ws: 'w1', grade: 'exact', src: 'hook:test' };
  idle.apply({ ...event, t: 1, ev: 'session.start' });
  assert.equal(marks(idle), 1);
  idle.apply({ ...event, t: 2, ev: 'turn.start', turn: 't1' });
  assert.equal(marks(idle), 0);
});

test('the themes: each look\'s own colours and the standalone themes, in the list\'s order, each named, light or dark, and all hex', () => {
  assert.equal(THEMES.size, 21, 'all 21 shipped themes are preserved');
  assert.deepEqual(Object.keys(TH.OWN).sort(), ['abacus', 'battle-neon', 'glasshouse', 'glasshouse-original'], 'the four standalone themes');
  assert.deepEqual([...THEMES.keys()], TH.ORDER, 'themes.js ORDER names every shipped theme once');
  assert.deepEqual([...THEMES.keys()].sort(), IDS.concat(Object.keys(TH.OWN)).sort(), 'one theme for each look, and the standalone themes');
  const names = [...THEMES.values()].map(t => t.name);
  assert.equal(new Set(names).size, names.length, 'no two themes share a name: ' + names.join(', '));
  for (const t of THEMES.values()) {
    assert.ok(t.kind === 'dark' || t.kind === 'light', t.id);
    assert.ok(t.name && t.name.length <= 14, t.id + ': a short name for the bar: ' + t.name);
    // "Edit colours…" writes these into settings.json, where the manifest offers a colour picker for each: hex only.
    const seed = TH.seed(t), hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
    const walk = (v, at) => { if (typeof v === 'string') assert.match(v, hex, t.id + ': ' + at); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, at + '.' + k); };
    for (const [key, value] of Object.entries(seed)) if (!['name', 'kind', 'captionNode', 'titleShadow', 'ground'].includes(key)) walk(value, key);
  }
});

test('Elbow Room dresses the page too: every look that wears it is told so, a theme made from it keeps the dress, and its agents keep their providers\' hues', () => {
  assert.deepEqual(TH.CHROMES, ['elbows']);
  assert.deepEqual([...THEMES.values()].filter(t => t.chrome).map(t => [t.id, t.chrome]), [['elbows', 'elbows']], 'no other shipped theme dresses the page');
  const elbows = THEMES.get('elbows');
  for (const id of IDS) assert.equal(TH.apply(LOOKS[id], elbows).chrome, 'elbows', id);
  assert.equal(TH.apply(LOOKS.nexus, THEMES.get('nexus')).chrome, '');
  assert.equal(TH.apply(LOOKS.nexus, Object.assign({}, elbows, { chrome: 'no-such-dress' })).chrome, '', 'a dress the page has no stylesheet for is none');
  assert.notEqual(R.signature(TH.apply(LOOKS.nexus, elbows)), R.signature(TH.apply(LOOKS.nexus, Object.assign({}, elbows, { chrome: '' }))), 'the page is told when only the dress changes');
  // The owner's colours for it, and a theme of the owner's made from it: dressed the same. One made from another theme: not.
  const { themes, problems: wrong } = TH.withOwn(THEMES, { elbows: { accent: '#00ffcc' }, 'my-room': { name: 'Room', base: 'elbows' }, 'my-dusk': { base: 'paper' } });
  assert.deepEqual(wrong, []);
  assert.deepEqual(['elbows', 'my-room', 'my-dusk'].map(id => TH.apply(LOOKS.nexus, themes.get(id)).chrome), ['elbows', 'elbows', '']);
  // Its old id (themes.js RENAMED): an entry under it is this theme's,
  // unless one is under the new id too, and a theme made from it is made from this one.
  assert.deepEqual(TH.RENAMED, { lcars: 'elbows' });
  const old = TH.withOwn(THEMES, { lcars: { accent: '#00ffcc' }, 'my-old': { base: 'lcars' } });
  assert.deepEqual(old.problems, []);
  assert.deepEqual([old.themes.has('lcars'), old.themes.get('elbows').edited, old.themes.get('elbows').palette.accent, old.themes.get('my-old').chrome], [false, true, '#00ffcc', 'elbows']);
  assert.equal(TH.withOwn(THEMES, { lcars: { accent: '#00ffcc' }, elbows: { accent: '#123456' } }).themes.get('elbows').palette.accent, '#123456');
  // An agent is told apart by its provider's colour, as in NEXUS: the same four hues (orange, blue, purple, green), within 20 degrees.
  const hue = hex => {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255), max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    return (60 * (max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) + 360) % 360;
  };
  const ours = THEMES.get('nexus').palette.provider, theirs = elbows.palette.provider;
  assert.deepEqual(Object.keys(theirs).sort(), Object.keys(ours).sort());
  for (const [provider, colour] of Object.entries(theirs)) {
    const apart = Math.abs(hue(colour) - hue(ours[provider]));
    assert.ok(Math.min(apart, 360 - apart) <= 20, provider + ': ' + colour + ' is not the hue of ' + ours[provider]);
  }
  // The dress is one stylesheet on the page, and every rule in it is keyed on the dress: under another theme it does nothing.
  const media = path.join(__dirname, '..', 'media');
  assert.match(fs.readFileSync(path.join(ROOT, 'ui', 'page.html'), 'utf8'), /<link rel="stylesheet" href="\.\.\/media\/chrome-elbows\.css">/);
  const css = fs.readFileSync(path.join(media, 'chrome-elbows.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/(?:^|[{}])\s*([^{}@]+?)\s*\{/g)].map(m => m[1]).filter(s => !/^(from|to|[\d.%,\s]+)$/.test(s)).flatMap(s => s.split(/,\s*(?=:where)/));
  assert.ok(selectors.length > 100, 'the rules were read: ' + selectors.length);
  assert.deepEqual(selectors.filter(s => !/^:where\(\[data-chrome="elbows"\](\[data-motion="on"\])?\)/.test(s.trim())), [], 'every rule starts with :where([data-chrome="elbows"])');
});

for (const id of IDS) {
  test('look ' + id + ': its three themes exist and differ, its own first; in its own theme it draws exactly what it always drew', () => {
    const look = LOOKS[id];
    assert.ok(typeof look.themeName === 'string' && look.themeName.trim(), id + ': themeName');
    assert.ok(Array.isArray(look.themes) && look.themes.length === 2, id + ': look.themes names two more themes');
    for (const t of look.themes) assert.ok(THEMES.has(t) && t !== id, id + ': ' + t);
    assert.deepEqual(TH.presets(look, THEMES), [id, ...look.themes]);
    assert.equal(new Set(TH.presets(look, THEMES)).size, 3);
    const own = TH.apply(look, THEMES.get(id));
    assert.equal(JSON.stringify(sceneIn(own).drawn), JSON.stringify(sceneIn(look).drawn), id + ' in its own theme');      // JSON: a gradient carries a function
  });

  test('look ' + id + ': every theme makes a complete look, and every colour it draws comes from that theme', () => {
    for (const theme of THEMES.values()) {
      const look = TH.apply(LOOKS[id], theme), what = id + ' in ' + theme.id;
      assert.deepEqual(problems(look), [], what);
      assert.equal(look.claims.providers, !!look.palette.provider, what + ': claims.providers');
      if (look.claims.classes) assert.equal(new Set(M.CLASSES.map(c => look.palette.cls[c].toLowerCase())).size, 5, what + ': claims a colour for each class');
      assert.equal(look.glow, !!LOOKS[id].glow && theme.kind === 'dark', what + ': a glow on a dark theme only');
      const allowed = coloursOf(look), out = new Set();
      const tintColours = [...Object.values(look.palette.cls), ...Object.values(look.palette.provider || {}),
        ...Object.values(E.TOOL_KINDS).map(kind => kind.color),
        ...Object.values(E.FILE_ACTIVITY).map(act => act.color)];
      const blended = new Set(tintColours.flatMap(color => [1, 2].map(emphasis => {
        const fill = meshFillOf(look.palette, color, emphasis);
        return fill.color.toLowerCase() + '|' + fill.alpha;
      })));
      for (const selected of ['', FIXED.SELECTED]) {
        const { view, drawn, frame } = sceneIn(look);
        if (selected) { view.setSelected(selected); frame(); }
        for (const c of drawnColours(drawn)) if (!allowed.has(c)) out.add(c);
        for (const fill of drawn.fills) {
          const color = fill.color?.toLowerCase();
          if (color && !allowed.has(color) && !blended.has(color + '|' + fill.alpha)) out.add(color);
        }
        // Drawn through its own space: a space that throws on a theme's colours is refused, and the look falls to the floors.
        assert.deepEqual([view.spaceInfo.id, view.spaceInfo.error], [E.spaceId(LOOKS[id]), ''], what + (selected ? ', selected' : ''));
      }
      assert.deepEqual([...out], [], what + ': drawn in colours the theme does not hold');
    }
  });
}

test('a look wears the owner\'s pick for it, else the first of its three that suits the editor, else its first', () => {
  const pick = (id, picked, kind) => TH.chosen(LOOKS[id], THEMES, picked, kind);
  assert.deepEqual([pick('nexus', undefined, 'dark'), pick('nexus', undefined, 'light')], ['nexus', 'glasshouse'], 'NEXUS as the host\'s rule always had it');
  assert.equal(pick('nexus', 'paper', 'dark'), 'paper', 'the owner\'s pick, also one not among the three');
  assert.equal(pick('nexus', 'no-such-theme', 'light'), 'glasshouse');
  assert.equal(pick('nexus', '__proto__', 'dark'), 'nexus');
  assert.equal(pick('editor-theme', undefined, 'light'), 'editor-theme', 'a theme that reads the editor suits either');
  assert.equal(pick('orbital', undefined, 'light'), 'orbital', 'none of the three is light: the first');
  for (const id of IDS) for (const kind of ['dark', 'light']) assert.ok(TH.presets(LOOKS[id], THEMES).includes(pick(id, undefined, kind)), id + ' ' + kind);
});

test('the owner\'s setting: a shipped theme changed, a new one from a base, null takes a key away, and anything else is left out and named', () => {
  assert.equal(TH.withOwn(THEMES, null).themes.size, THEMES.size);
  assert.deepEqual(TH.withOwn(THEMES, [1]).problems, ['wyardenMonitor.themes must be an object of themes']);
  const { themes, problems: wrong } = TH.withOwn(THEMES, {
    nexus: { accent: '#ff0000', cls: { tool: '#00ff00' }, provider: null, titleColor: '#123456' },
    'my-dusk': { name: 'Dusk', base: 'paper', kind: 'dark', bg: '#101010', decor: ['#202020'] },
    'no-base': { base: 'no-such-theme', ink: 'rgb(1, 2, 3)' },
    'Bad Id': { bg: '#000' }, broken: 'red',
    paper: { bg: 'url(x)', fill: .5, cls: { tool: '#fff', robot: '#fff' }, decor: new Array(13).fill('#fff'), ground: { shape: 'spiral' }, kind: 'grey', titleShadow: '0 0 4px red; x: y' }
  });
  const nexus = themes.get('nexus');
  assert.deepEqual([nexus.name, nexus.edited, nexus.own, nexus.palette.accent, nexus.palette.cls.tool, nexus.palette.cls.agent, nexus.palette.provider, nexus.page.titleColor],
    ['NEXUS', true, false, '#ff0000', '#00ff00', THEMES.get('nexus').palette.cls.agent, undefined, '#123456']);
  assert.equal(TH.apply(LOOKS.nexus, nexus).claims.providers, false, 'without provider colours the agents take their class\'s');
  const dusk = themes.get('my-dusk'), paper = THEMES.get('paper');
  assert.deepEqual([dusk.name, dusk.own, dusk.kind, dusk.palette.bg, dusk.palette.ink, dusk.palette.decor], ['Dusk', true, 'dark', '#101010', paper.palette.ink, ['#202020']]);
  assert.deepEqual([themes.get('no-base').name, themes.get('no-base').palette.ink, themes.get('no-base').palette.bg], ['no-base', 'rgb(1, 2, 3)', THEMES.get('nexus').palette.bg], 'an unknown base is NEXUS');
  assert.ok(!themes.has('Bad Id') && !themes.has('broken'));
  assert.deepEqual(themes.get('paper').palette, Object.assign({}, paper.palette, { cls: Object.assign({}, paper.palette.cls, { tool: '#fff' }) }), 'only the one valid colour is taken');
  for (const said of ['"Bad Id"', 'broken: must be an object', 'paper: bg must be a colour', 'paper: fill is not a theme key', 'paper: cls.robot', 'paper: decor must be 1 to 12 colours', 'paper: ground', 'paper: kind', 'paper: titleShadow'])
    assert.ok(wrong.some(p => p.includes(said)), 'named: ' + said + ' in ' + JSON.stringify(wrong));
  // Each changed theme still makes a complete look.
  for (const t of themes.values()) assert.deepEqual(problems(TH.apply(LOOKS.lattice, t)), [], t.id);
  // The editor's colours first, then the owner's over them.
  const editor = TH.withOwn(THEMES, { 'editor-theme': { accent: '#abcdef' } }).themes.get('editor-theme');
  const read = (name, fallback) => (name === '--vscode-editor-background' ? '#ffffff' : fallback);
  const worn = TH.apply(LOOKS.nexus, editor, read);
  assert.deepEqual([worn.theme, worn.palette.bg, worn.palette.accent], ['light', '#ffffff', '#abcdef']);
});

test('"Edit colours…" seeds the setting with a theme\'s colours, and the setting gives that theme back unchanged', () => {
  for (const t of THEMES.values()) {
    const seed = JSON.parse(JSON.stringify(TH.seed(t))), back = TH.withOwn(THEMES, { [t.id]: seed });
    assert.deepEqual(back.problems, [], t.id);
    if (typeof t.fromPage === 'function') { assert.deepEqual(seed, {}, t.id + ': a theme that reads the editor keeps doing so'); continue; }
    const again = back.themes.get(t.id);
    assert.deepEqual([again.name, again.kind, again.palette, again.page], [t.name, t.kind, t.palette, t.page], t.id);
  }
  const pkg = require('../package.json');
  const schema = pkg.contributes?.configuration?.properties?.['wyardenMonitor.themes'];
  if (schema) {
    assert.equal(schema.scope, 'application', 'a workspace cannot set it');
    assert.deepEqual(Object.keys(schema.additionalProperties.properties).sort(), ['name', 'base', 'kind', ...TH.COLOURS, ...TH.PAGE_COLOURS].sort());
    for (const [group, keys] of Object.entries(TH.GROUP_KEYS)) assert.deepEqual(Object.keys(schema.additionalProperties.properties[group].properties), keys, group);
  }
});

/* ---------- in the browser ---------- */

const browser = findBrowser();
const skip = browser.path ? false : 'NO BROWSER: ' + browser.why + '; the looks were not checked in a page';
if (skip) console.log(skip);
const T = { timeout: 120000, skip };
const measured = {};

/** The scene canvas's pixels as one number, how much of it is not the background, and the size the view has.
    The background is the engine's own fill on a second canvas of the same size: the flat colour, or the look's ground. A pixel of
    a ground counts as background when it is within 2 of it in every channel: a browser may rasterise a gradient a shade apart
    on a canvas that was read back. A flat background is compared exactly, as it always was. */
const PICTURE = `(() => {
  const v = Monitor3D.view, c = v.canvas, ctx = c.getContext('2d'), bytes = ctx.getImageData(0, 0, c.width, c.height).data, d = new Uint32Array(bytes.buffer);
  const probe = document.createElement('canvas'); probe.width = c.width; probe.height = c.height;
  const p = probe.getContext('2d'); p.setTransform(v.ratio, 0, 0, v.ratio, 0, 0);
  const groundError = MonitorEngine.paintGround(p, v.look.palette, v.width, v.height);
  const g = p.getImageData(0, 0, c.width, c.height).data, slack = v.look.palette.ground === undefined ? 0 : 2;
  let h = 2166136261, other = 0;
  for (let i = 0; i < d.length; i++) {
    h ^= d[i]; h = Math.imul(h, 16777619);
    const at = i * 4;
    if (Math.abs(bytes[at] - g[at]) > slack || Math.abs(bytes[at + 1] - g[at + 1]) > slack || Math.abs(bytes[at + 2] - g[at + 2]) > slack || bytes[at + 3] !== g[at + 3]) other++;
  }
  return { hash: (h >>> 0).toString(16), drawn: other / d.length, width: v.width, height: v.height, nodes: v.stats.nodes, agentsNamed: v.labels.filter(l => ['agent', 'subagent'].includes(Monitor3D.model.nodes.get(l.id).cls)).length, backdrop: v.backdropInfo, ground: [v.groundError, groundError] };
})()`;
/* A ground on a real canvas of 400 x 200: the pixel at each named place, as [r, g, b]. */
const GROUND_PIXELS = `(palette => {
  const c = document.createElement('canvas'); c.width = 400; c.height = 200;
  const ctx = c.getContext('2d', { willReadFrequently: true }), error = MonitorEngine.paintGround(ctx, palette, 400, 200);
  const at = (x, y) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3);
  return { error, middle: at(200, 100), corner: at(0, 0), far: at(399, 199), top: at(200, 0), bottom: at(200, 199), left: at(0, 100), halfRight: at(300, 100), halfDown: at(200, 150), alpha: ctx.globalAlpha };
})`;
/* One frame as a number made of everything it asks the canvas to draw, with the style in force; then the same frame a minute
   later by the page's clocks, with Math.random forbidden. Pixels are not compared here: a browser may rasterise the same
   commands differently after the canvas has been read back, and what must not differ is what the look asks for. */
const DRAWN_TWICE = `(() => {
  const v = Monitor3D.view, ctx = v.ctx, P = CanvasRenderingContext2D.prototype;
  const names = ['beginPath', 'moveTo', 'lineTo', 'arc', 'ellipse', 'closePath', 'fill', 'stroke', 'fillRect', 'clearRect', 'fillText', 'strokeText', 'setLineDash'];
  const inked = new Set(['fill', 'stroke', 'fillRect', 'fillText', 'strokeText']);
  const run = () => {
    let h = 2166136261, calls = 0;
    const add = text => { for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); } };
    for (const name of names) ctx[name] = function (...args) {
      calls++;
      add(name + '(' + args.map(a => (typeof a === 'number' ? a.toFixed(3) : JSON.stringify(a))).join(',') + ')');
      if (inked.has(name)) add([ctx.fillStyle, ctx.strokeStyle, ctx.globalAlpha, ctx.lineWidth, ctx.font, ctx.textAlign].join('|'));
      return P[name].apply(this, args);
    };
    try { v.draw(new Set(['input'])); } finally { for (const name of names) delete ctx[name]; }
    return (h >>> 0).toString(16) + ' in ' + calls + ' calls';
  };
  const first = run(), real = { now: performance.now.bind(performance), date: Date.now, random: Math.random };
  performance.now = () => real.now() + 60000; Date.now = () => real.date() + 60000;
  Math.random = () => { throw new Error('a look may not use Math.random when it draws'); };
  try { return [first, run()]; } finally { delete performance.now; Date.now = real.date; Math.random = real.random; }
})()`;
const centre = selector => `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
  return { x, y, w: r.width, h: r.height, inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, onTop: e.contains(document.elementFromPoint(x, y)) }; })()`;
const LOOK_STATE = `({ look: document.documentElement.dataset.look, state: Monitor3D.state.look, theme: document.documentElement.dataset.theme, themeName: document.querySelector('#theme-name .look-label').textContent, pressed: [...document.querySelectorAll('button[data-look][aria-pressed="true"]')].map(b => b.dataset.look),
  name: document.querySelector('#look-name .look-label').textContent, tag: !document.querySelector('#look-name .look-tag').hidden, open: !document.getElementById('look-panel').hidden, focus: document.activeElement && (document.activeElement.id || document.activeElement.dataset.look || document.activeElement.tagName) })`;
const FRAME_MS = `(() => { const v = Monitor3D.view, out = []; for (let i = 0; i < 5; i++) v.draw(new Set(['input'])); for (let i = 0; i < 41; i++) { v.draw(new Set(['input'])); out.push(v.stats.ms); } return out; })()`;
const median = list => { const s = list.slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

describe('the looks in a headless browser', () => {
  let h;
  const pictures = new Map();
  const LOOK_CONCURRENCY = 4;
  before(async () => { if (!skip) { h = await Harness.start(browser.path); fs.mkdirSync(SHOTS, { recursive: true }); } });
  after(async () => {
    if (h) await h.close();
    if (!skip) console.log('MEASURED looks ' + JSON.stringify(measured));
  });
  /** Open an isolated browser window/page on the shared Harness browser & server; always pair with page.close(). */
  async function openBrowserPage(harness) {
    const port = Number(fs.readFileSync(path.join(harness.profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
    const { targetId } = await harness.browserCdp.send('Target.createTarget', { url: 'about:blank', newWindow: true });
    const cdp = new Cdp(await Socket.open('ws://127.0.0.1:' + port + '/devtools/page/' + targetId));
    const page = {
      errors: [],
      cdp,
      async open({ width = 1280, height = 720 } = {}) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        page.errors = [];
        const loaded = new Promise(resolve => cdp.once('Page.loadEventFired', resolve));
        await cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + harness.server.address().port + '/page.html' });
        await Promise.race([loaded, sleep(10000)]);
        for (let i = 0; i < 80; i++) {
          if (await page.eval('!!(window.Monitor3D && Monitor3D.view.redraw.frames > 0)').catch(() => false)) break;
          await sleep(50);
        }
        await sleep(150);
      },
      eval(expression) { return cdp.eval(expression); },
      deliver(message) {
        return page.eval(`new Promise(resolve => {
          const marker = 'harness-' + Math.random();
          const done = e => { if (e.data === marker) { window.removeEventListener('message', done); resolve(true); } };
          window.addEventListener('message', done);
          window.postMessage(${JSON.stringify(message).replace(/</g, '\\u003c')}, '*');
          window.postMessage(marker, '*');
        })`);
      },
      counters() { return page.eval('[Monitor3D.view.redraw.frames, __m.raf, __m.strokes]'); },
      async mouse(type, x, y, clickCount, modifiers) {
        await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: clickCount || 0, modifiers: modifiers || 0 });
      },
      async click(x, y) { await page.mouse('mouseMoved', x, y); await page.mouse('mousePressed', x, y, 1); await page.mouse('mouseReleased', x, y, 1); },
      async screenshot(file) {
        const png = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(file, Buffer.from(png.data, 'base64'));
        return file;
      },
      async close() {
        try { await Promise.race([harness.browserCdp.send('Target.closeTarget', { targetId }), sleep(2000)]); } catch { /* gone */ }
        try { cdp.ws.close(); } catch { /* gone */ }
      }
    };
    cdp.on('Runtime.consoleAPICalled', p => { if (p.type === 'error' || p.type === 'assert') page.errors.push('console: ' + p.args.map(a => a.value !== undefined ? a.value : a.description).join(' ')); });
    cdp.on('Runtime.exceptionThrown', p => page.errors.push('exception: ' + ((p.exceptionDetails.exception || {}).description || p.exceptionDetails.text)));
    cdp.on('Log.entryAdded', p => { if (p.entry.level === 'error') page.errors.push('log: ' + p.entry.text + (p.entry.url ? ' ' + p.entry.url : '')); });
    try {
      for (const domain of ['Page', 'Runtime', 'Log']) await cdp.send(domain + '.enable');
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE });
    } catch (error) {
      await page.close();
      throw error;
    }
    return page;
  }
  /** A page showing the fixed scene, as a tab does: the hub's state, the chips, one snapshot. */
  async function openScene(size, state, page = h) {
    await page.open(Object.assign({}, size, { state: state || null }));
    for (const message of FIXED.around()) await page.deliver(message);
    await page.deliver(FIXED.message());
    await sleep(500);
  }
  async function clickOn(selector, page = h) {
    const at = await page.eval(centre(selector));
    assert.ok(at, selector + ' is in the page');
    assert.ok(at.w > 0 && at.h > 0 && at.inView, selector + ' is in view: ' + JSON.stringify(at));
    assert.ok(at.onTop, selector + ' is not covered');
    await page.click(at.x, at.y);
    await sleep(120);
  }
  /** A key that also types, as a real key does: Enter and Space press the button that has the focus. */
  async function type(key, code, keyCode, text) {
    await h.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, text });
    await h.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
    await sleep(150);
  }
  const enter = () => type('Enter', 'Enter', 13, '\r'), space = () => type(' ', 'Space', 32, ' ');
  const noErrors = async (what, page = h) => {
    assert.deepEqual(page.errors, [], what);
    assert.deepEqual(await page.eval('__m.errors'), [], what);
    assert.deepEqual(await page.eval('__m.csp'), [], what + ': the policy');
  };

  it('universal mouse controls in every look', T, async () => {
    await openScene({ width: 1280, height: 720 }, { v: 1, look: IDS[0], selected: FIXED.SELECTED });
    const pose = () => h.eval('Monitor3D.view.camera');
    const zoomScale = c => (c.lens || 1) / (c.distance || 1);
    const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);

    for (const [index, id] of IDS.entries()) {
      if (index) await clickOn('#look-next');
      assert.equal((await h.eval(LOOK_STATE)).look, id);
      assert.match(await h.eval('document.getElementById("scene-help").textContent'),
        /Left-drag rotates.*mouse wheel to zoom.*Right-drag or Shift-drag pans/);

      const { x, y, onTop } = await h.eval(centre('#scene'));
      assert.ok(onTop, id + ': scene receives mouse input');
      const mouse = (type, x, y, button, buttons) =>
        h.cdp.send('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount: 1 });
      async function drag(button, dx, dy) {
        const buttons = button === 'right' ? 2 : 1;
        await mouse('mouseMoved', x, y, 'none', 0);
        await mouse('mousePressed', x, y, button, buttons);
        if (dx || dy) await mouse('mouseMoved', x + dx, y + dy, 'none', buttons);
        await mouse('mouseReleased', x + dx, y + dy, button, 0);
      }
      async function wheel(deltaY) {
        await h.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
        return pose();
      }

      const start = await pose();
      const closer = await wheel(-100);
      const farther = await wheel(100);
      assert.ok(zoomScale(closer) > zoomScale(start), id + ': wheel zooms in');
      assert.ok(zoomScale(farther) < zoomScale(closer), id + ': wheel zooms out');
      assert.ok(farther.target.every((value, i) => Math.abs(value - start.target[i]) < 1e-8),
        id + ': centred zoom keeps the pan position');

      await drag('left', 48, -36);
      const turned = await pose();
      assert.ok(turned.yaw > farther.yaw && turned.pitch < farther.pitch, id + ': left-drag turns and tilts');
      assert.deepEqual(turned.target, farther.target, id + ': rotation keeps its pivot');

      const { r, u, f } = E.faceBasis(turned);
      for (const [dx, dy, along, across, sign] of [[40, 0, r, u, -1], [0, 40, u, r, 1]]) {
        const before = await pose();
        await drag('right', dx, dy);
        const after = await pose();
        const shift = after.target.map((value, i) => value - before.target[i]);
        assert.ok(sign * dot(shift, along) > 0, id + ': right-drag follows the pointer');
        assert.ok(Math.abs(dot(shift, across)) < 1e-8 && Math.abs(dot(shift, f)) < 1e-8,
          id + ': panning stays on its screen axis');
        assert.deepEqual([after.yaw, after.pitch, after.distance, after.lens],
          [before.yaw, before.pitch, before.distance, before.lens], id + ': pan keeps rotation and zoom');
      }
      await drag('right', 0, 0);
      assert.equal(await h.eval('Monitor3D.state.selected'), FIXED.SELECTED, id + ': dragging and right-click keep the selection');
      if (id === 'paper-dark') {
        const beforeFlight = await pose();
        await h.eval('document.getElementById("scene").focus()');
        await h.key('w', 'KeyW', 87);
        assert.notDeepEqual((await pose()).target, beforeFlight.target, 'Star Chart can fly from the interior view');
      }
    }
    await noErrors('mouse controls across all looks');
  });

  it('the switcher is built from the list: a button for each look in order, grouped, stubs marked "not built", and buttons only', T, async () => {
    await openScene();
    const page = await h.eval(`({
      registered: Object.keys(MonitorLooks),
      buttons: [...document.querySelectorAll('#look-panel button[data-look]')].map(b => ({ id: b.dataset.look, text: b.querySelector('.look-label').textContent, tag: (b.querySelector('.look-tag') || {}).textContent || '', stub: b.dataset.stub === 'true', pressed: b.getAttribute('aria-pressed'), label: b.getAttribute('aria-label') || '', disabled: b.disabled })),
      groups: [...document.querySelectorAll('#look-panel .look-group')].map(g => ({ name: g.getAttribute('aria-label'), role: g.getAttribute('role'), shown: g.querySelector('.group-name').textContent, ids: [...g.querySelectorAll('button[data-look]')].map(b => b.dataset.look) })),
      elsewhere: document.querySelectorAll('button[data-look]').length - document.querySelectorAll('#look-panel button[data-look]').length,
      editing: document.querySelectorAll('select, input:not([type=color]):not(#find-input), textarea, form, [contenteditable]').length,
      prev: document.getElementById('look-prev').getAttribute('aria-label'), next: document.getElementById('look-next').getAttribute('aria-label'),
      nameTag: document.getElementById('look-name').tagName, expanded: document.getElementById('look-name').getAttribute('aria-expanded'), hidden: document.getElementById('look-panel').hidden
    })`);
    assert.deepEqual(page.registered, IDS, 'the looks the page registered');
    assert.deepEqual(page.buttons.map(b => b.id), IDS, 'the buttons');
    assert.deepEqual(page.buttons.map(b => b.text), R.LIST.map(e => e.name));
    assert.deepEqual(page.groups.map(g => g.name), R.GROUPS);
    assert.ok(page.groups.every(g => g.role === 'group' && g.shown === g.name));
    assert.deepEqual(page.groups.flatMap(g => g.ids), IDS);
    for (const b of page.buttons) {
      assert.equal(b.stub, STUBS.includes(b.id), b.id);
      assert.equal(b.tag, b.stub ? 'not built' : '', b.id + ': a stub is plainly marked, a built look is not');
      if (b.stub) assert.equal(b.label, b.text + ', not built');
      assert.equal(b.disabled, false);
      assert.equal(b.pressed, String(b.id === 'nexus'), b.id);
    }
    assert.equal(page.elsewhere, 0, 'no look button outside the list');
    assert.equal(page.editing, 0, 'no select, textarea, form or contenteditable, and no input but the colour pickers under the gear and the find box');
    assert.deepEqual([page.prev, page.next, page.nameTag, page.expanded, page.hidden], ['Previous look', 'Next look', 'BUTTON', 'false', true]);
    await noErrors('at load');
  });

  const rawPictures = new Map();
  const rawDrawn = new Map();
  describe('built looks quiet-frame checks', { concurrency: LOOK_CONCURRENCY, skip }, () => {
    before(() => {
      if (!skip && h) {
        h.server.nextState = null;
        h.server.nextReplay = null;
      }
    });
    after(() => {
      for (const id of BUILT) {
        if (rawPictures.has(id)) pictures.set(id, rawPictures.get(id));
        if (rawDrawn.has(id)) (measured.drawn = measured.drawn || {})[id] = rawDrawn.get(id);
      }
    });
    for (const id of BUILT) {
      it('look ' + id + ': a click on its button shows it, the scene is drawn, and no frame is drawn in the 3 seconds after', T, async () => {
        const page = await openBrowserPage(h);
        try {
          await openScene(undefined, undefined, page);
          await clickOn('#look-name', page);
          assert.equal((await page.eval(LOOK_STATE)).open, true, 'the list is open');
          await clickOn('#look-panel button[data-look="' + id + '"]', page);
          await page.eval(`Monitor3D.select(${JSON.stringify(FIXED.SELECTED)}, 'model')`);
          await sleep(500);
          const s = await page.eval(LOOK_STATE);
          assert.equal(s.look, id, 'document.documentElement.dataset.look');
          assert.deepEqual(s.pressed, [id], 'its button alone is pressed');
          assert.deepEqual([s.state, s.name, s.tag, s.open], [id, R.entry(id).name, false, false]);
          assert.equal(s.theme, TH.chosen(LOOKS[id], THEMES, undefined, 'dark'), id + ': in its theme for a dark editor');
          const a = await page.counters(); await sleep(3000); const b = await page.counters();
          assert.equal(b[0] - a[0], 0, 'frames drawn at rest');
          assert.equal(b[1] - a[1], 0, 'animation frames asked for at rest');
          assert.equal(b[2] - a[2], 0, 'strokes at rest');
          const picture = await page.eval(PICTURE);
          assert.equal(picture.nodes, [...FIXED.model().nodes.values()].filter(n => !n.folded).length, 'every standing node is drawn');
          assert.deepEqual(picture.ground, ['', ''], 'the background is drawn without an error');
          // Apiary, the thinnest look, draws 1.5 %: the lines scale down with the zoom and no agent is named at rest. An empty scene is 0.
          assert.ok(picture.drawn > .01, 'more than the background is drawn: ' + (picture.drawn * 100).toFixed(1) + ' % of the canvas');
          // Under a ground the comparison is with the gradient: were it not the one drawn, every pixel would count as drawn over it.
          if (LOOKS[id].palette.ground !== undefined) assert.ok(picture.drawn < .6, 'the ground is still most of the picture: ' + (picture.drawn * 100).toFixed(1) + ' % of the canvas is drawn over it');
          rawDrawn.set(id, +(picture.drawn * 100).toFixed(1));
          assert.equal(picture.agentsNamed, 0, 'no agent is named until it is pointed at');
          if (picture.backdrop) assert.deepEqual([picture.backdrop.over, picture.backdrop.error], [{}, ''], 'the backdrop is inside its limits');
          // Drawn again a minute later with nothing changed, it is the same drawing: nothing in a look depends on when it is drawn.
          const twice = await page.eval(DRAWN_TWICE);
          assert.equal(twice[1], twice[0], 'the same scene is drawn differently a minute later');
          assert.ok(parseInt(twice[0].split(' in ')[1], 10) > 500, 'the frame was recorded: ' + twice[0]);
          rawPictures.set(id, picture);
          await page.screenshot(path.join(SHOTS, id + '.png'));
          await noErrors(id, page);
        } finally {
          await page.close();
        }
      });
    }
  });

  it('no two built looks draw the same picture of the same scene, and every look preserves the scene size at each viewport', T, async () => {
    assert.deepEqual([...pictures.keys()], BUILT, 'every built look was photographed');
    const by = new Map();
    for (const [id, p] of pictures) { assert.ok(!by.has(p.hash), id + ' draws the same picture as ' + by.get(p.hash)); by.set(p.hash, id); }
    const first = pictures.get(BUILT[0]);
    for (const size of SIZES) {
      await openScene(size);
      const rows = {}, at = size.width + ' x ' + size.height;
      for (const id of BUILT) { await h.eval(`Monitor3D.chooseLook(${JSON.stringify(id)})`); await sleep(150); rows[id] = await h.eval(ROWS); }
      const wrong = BUILT.flatMap(id => sizeProblems(id, rows[id], BUILT[0], rows[BUILT[0]], at));
      assert.deepEqual(wrong, [], wrong.join('\n'));
    }
    for (const [id, p] of pictures) assert.deepEqual([p.width, p.height], [first.width, first.height], id + ' at 1280 x 720: the scene as it was photographed has another size than in ' + BUILT[0]);
    measured.pictures = Object.fromEntries([...pictures].map(([id, p]) => [id, p.hash]));
    measured.scene = [first.width, first.height];
  });

  for (const size of [{ width: 800, height: 600 }, { width: 560, height: 600 }]) {
    it('the switcher at ' + size.width + ' x ' + size.height + ': every look can be reached by pointer, the name is always shown in full, previous and next go round', T, async () => {
      await openScene(size);
      // The name of the current look is in the bar, in view, whether the list is open or not; and so are the two arrows.
      for (const selector of ['#look-name', '#look-prev', '#look-next']) { const at = await h.eval(centre(selector)); assert.ok(at.inView && at.onTop && at.w >= 20 && at.h >= 24, selector + ': ' + JSON.stringify(at)); }
      // Each look in turn by a real click in the list. The list scrolls when it must; it never leaves the window.
      for (const id of IDS) {
        await clickOn('#look-name');
        const panel = await h.eval(`(() => { const r = document.getElementById('look-panel').getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`);
        assert.ok(panel.left >= 0 && panel.right <= size.width && panel.top >= 0 && panel.bottom <= size.height, 'the list is inside the window: ' + JSON.stringify(panel));
        await clickOn('#look-panel button[data-look="' + id + '"]');
        const s = await h.eval(LOOK_STATE);
        assert.deepEqual([s.look, s.pressed, s.open, s.name, s.tag], [id, [id], false, R.entry(id).name, STUBS.includes(id)], id);
        const fits = await h.eval(`(() => { const l = document.querySelector('#look-name .look-label'), b = document.getElementById('look-name').getBoundingClientRect(); return { cut: l.scrollWidth > l.clientWidth, left: b.left, right: b.right }; })()`);
        assert.equal(fits.cut, false, id + ': its name is cut short in the bar');
        assert.ok(fits.left >= 0 && fits.right <= size.width);
      }
      assert.equal(await h.eval('document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight'), true, 'the page does not scroll');
      // Next from the last look is the first; previous from the first is the last; a step for each look comes back.
      await clickOn('#look-next');
      assert.equal((await h.eval(LOOK_STATE)).look, IDS[0]);
      await clickOn('#look-prev');
      assert.equal((await h.eval(LOOK_STATE)).look, IDS[IDS.length - 1]);
      const seen = [];
      for (let i = 0; i < IDS.length; i++) { await clickOn('#look-next'); seen.push((await h.eval(LOOK_STATE)).look); }
      assert.deepEqual(seen, IDS, 'next goes through the list in order');
      // A press outside the open list closes it, and chooses nothing.
      // The press is at a corner the list does not cover: at 560 wide, with wider fonts, the brand has no width left to press.
      await clickOn('#look-name');
      const outside = await h.eval(`(() => { const rects = ['look-panel', 'look-name'].map(id => document.getElementById(id).getBoundingClientRect());
        const free = ([x, y]) => rects.every(r => x < r.left || x > r.right || y < r.top || y > r.bottom);
        return [[4, innerHeight - 4], [innerWidth - 4, innerHeight - 4], [4, 4]].find(free) || null; })()`);
      assert.ok(outside, 'a corner of the window is outside the open list');
      await h.click(outside[0], outside[1]);
      await sleep(120);
      assert.deepEqual([(await h.eval(LOOK_STATE)).open, (await h.eval(LOOK_STATE)).look], [false, IDS[IDS.length - 1]]);
      if (process.env.WYARDEN_PAGE_SHOTS || size.width === 800) { await clickOn('#look-name'); await h.screenshot(path.join(SHOTS, 'switcher-' + size.width + 'x' + size.height + '.png')); }
      await noErrors('the switcher at ' + size.width);
    });
  }

  it('the switcher by keyboard: Enter opens the list on the current look, arrows move, Enter chooses, Escape closes', T, async () => {
    await openScene({ width: 800, height: 600 });
    await h.eval('document.getElementById("look-name").focus()');
    await enter();
    await sleep(120);
    let s = await h.eval(LOOK_STATE);
    assert.deepEqual([s.open, s.focus], [true, 'nexus'], 'the list opens with the focus on the current look');
    assert.equal(await h.eval('document.querySelectorAll("#look-panel button[tabindex=\\"0\\"]").length'), 1, 'one tab stop in the list');
    await h.key('ArrowRight', 'ArrowRight', 39); await h.key('ArrowRight', 'ArrowRight', 39); await h.key('ArrowDown', 'ArrowDown', 40);
    assert.equal((await h.eval(LOOK_STATE)).focus, IDS[3]);
    await h.key('ArrowLeft', 'ArrowLeft', 37);
    assert.equal((await h.eval(LOOK_STATE)).focus, IDS[2]);
    await h.key('End', 'End', 35);
    assert.equal((await h.eval(LOOK_STATE)).focus, IDS[IDS.length - 1]);
    await h.key('Home', 'Home', 36); await h.key('ArrowLeft', 'ArrowLeft', 37);
    assert.equal((await h.eval(LOOK_STATE)).focus, IDS[IDS.length - 1], 'the arrows go round');
    assert.equal((await h.eval(LOOK_STATE)).look, 'nexus', 'moving the focus chooses nothing');
    await h.key('Home', 'Home', 36); await h.key('ArrowRight', 'ArrowRight', 39); await h.key('ArrowRight', 'ArrowRight', 39);
    await enter();
    await sleep(150);
    s = await h.eval(LOOK_STATE);
    assert.deepEqual([s.look, s.pressed, s.open, s.focus], [IDS[2], [IDS[2]], false, 'look-name'], 'Enter chooses, closes the list and puts the focus back on the name');
    // Escape closes without choosing; the arrows beside the name are ordinary buttons.
    await h.key('ArrowDown', 'ArrowDown', 40);
    await sleep(100);
    assert.deepEqual([(await h.eval(LOOK_STATE)).open, (await h.eval(LOOK_STATE)).focus], [true, IDS[2]], 'Down on the name opens the list too');
    await h.key('ArrowRight', 'ArrowRight', 39);
    await h.key('Escape', 'Escape', 27);
    await sleep(100);
    s = await h.eval(LOOK_STATE);
    assert.deepEqual([s.look, s.open, s.focus], [IDS[2], false, 'look-name']);
    await h.eval('document.getElementById("look-next").focus()');
    await enter();
    await sleep(120);
    await space();
    await sleep(120);
    s = await h.eval(LOOK_STATE);
    assert.deepEqual([s.look, s.focus], [IDS[4], 'look-next'], 'Enter and Space on "next look" step twice, and the focus stays');
    // A stub, and only a stub, is marked beside its name in the bar, and said to be not built.
    const stubbed = STUBS.includes(IDS[4]), named = R.entry(IDS[4]).name;
    assert.equal(s.tag, stubbed, IDS[4] + (stubbed ? ' is a stub: it is marked' : ' is built: it is not marked'));
    assert.equal(await h.eval('document.getElementById("look-name").getAttribute("aria-label")'), 'Look: ' + named + (stubbed ? ', not built' : '') + '. Choose a look');
    assert.equal(await h.eval('document.getElementById("live").textContent'), 'Look: ' + named + (stubbed ? ', not built yet' : '') + ', in ' + THEMES.get(s.theme).name + '.');
    await noErrors('the switcher by keyboard');
  });

  it('the theme switcher: the look\'s three first, then the rest; a pick is the look\'s own, saved, and outlives the editor\'s light or dark', T, async () => {
    await openScene({ width: 800, height: 600 });
    const panel = `({ groups: [...document.querySelectorAll('#theme-panel .look-group')].map(g => ({ name: g.getAttribute('aria-label'), ids: [...g.querySelectorAll('button[data-theme]')].map(b => b.dataset.theme) })),
      swatches: [...document.querySelectorAll('#theme-panel button[data-theme] .swatch')].map(x => x.children.length), edit: !!document.getElementById('theme-edit'),
      problems: (document.querySelector('#theme-panel .theme-problems') || {}).textContent || '' })`;
    let p = await h.eval(panel);
    assert.deepEqual(p.groups.map(g => g.name), ['For NEXUS', 'More themes'], 'no group of the owner\'s own while there are none');
    assert.deepEqual(p.groups[0].ids, TH.presets(LOOKS.nexus, THEMES));
    assert.deepEqual(p.groups.flatMap(g => g.ids).sort(), [...THEMES.keys()].sort(), 'every theme, once');
    assert.ok(p.swatches.length === THEMES.size && p.swatches.every(n => n === 5) && p.edit, 'a strip of colours on each, and "Edit colours…"');
    // The editor's light or dark picks among the look's three until the owner picks.
    await h.deliver({ v: 1, type: 'look', kind: 'light' });
    assert.deepEqual([(await h.eval(LOOK_STATE)).theme, (await h.eval(LOOK_STATE)).themeName], ['glasshouse', 'Glasshouse']);
    assert.equal(await h.eval('Monitor3D.view.look.palette.bg'), THEMES.get('glasshouse').palette.bg, 'the scene is drawn in it');
    await h.deliver({ v: 1, type: 'look', kind: 'dark' });
    assert.equal((await h.eval(LOOK_STATE)).theme, 'nexus');
    // A pick by pointer, a theme that is not among the three.
    await clickOn('#theme-name');
    await clickOn('#theme-panel button[data-theme="battle-neon"]');
    let s = await h.eval(LOOK_STATE);
    assert.deepEqual([s.look, s.theme, s.themeName], ['nexus', 'battle-neon', 'Battle neon']);
    assert.equal(await h.eval('Monitor3D.view.look.palette.bg'), THEMES.get('battle-neon').palette.bg);
    assert.equal(await h.eval('getComputedStyle(document.body).backgroundColor'), 'rgb(11, 11, 20)', 'the page round the scene too');
    assert.equal(await h.eval('document.getElementById("live").textContent'), 'Theme: Battle neon.');
    await h.deliver({ v: 1, type: 'look', kind: 'light' });
    assert.equal((await h.eval(LOOK_STATE)).theme, 'battle-neon', 'the owner\'s pick wins over the editor');
    // Another look comes in its own theme; back on NEXUS the pick is still there. Previous and next go through the list.
    await clickOn('#look-next');
    s = await h.eval(LOOK_STATE);
    assert.deepEqual([s.look, s.theme], [IDS[1], TH.chosen(LOOKS[IDS[1]], THEMES, undefined, 'light')]);
    p = await h.eval(panel);
    assert.equal(p.groups[0].name, 'For ' + R.entry(IDS[1]).name, 'the first group follows the look');
    await clickOn('#theme-next');
    const order = p.groups.flatMap(g => g.ids);
    assert.equal((await h.eval(LOOK_STATE)).theme, order[(order.indexOf(s.theme) + 1) % order.length], 'next is the next in the list');
    await clickOn('#look-prev');
    assert.deepEqual([(await h.eval(LOOK_STATE)).look, (await h.eval(LOOK_STATE)).theme], ['nexus', 'battle-neon']);
    const saved = (await h.eval('window.__states')).pop();
    assert.deepEqual([saved.look, saved.themes.nexus, saved.kind], ['nexus', 'battle-neon', 'light']);
    await openScene(undefined, saved);
    s = await h.eval(LOOK_STATE);
    assert.deepEqual([s.look, s.theme, s.pressed], ['nexus', 'battle-neon', ['nexus']], 'after a reload');
    assert.equal(await h.eval('document.querySelector("#theme-panel [data-theme=battle-neon]").getAttribute("aria-pressed")'), 'true');
    // Every look of the list comes back from the saved state, a stub as well as a built one.
    for (const id of [IDS[IDS.length - 1], STUBS[0], BUILT[BUILT.length - 1]].filter(Boolean)) {
      await openScene(undefined, { v: 1, look: id });
      assert.deepEqual([(await h.eval(LOOK_STATE)).look, (await h.eval(LOOK_STATE)).tag], [id, STUBS.includes(id)], id + ' from the saved state');
    }
    // A retired look saved in state migrates cleanly to its kept replacement, while standalone retired themes stay selectable.
    for (const [oldId, keptId] of Object.entries(R.RETIRED)) {
      await openScene(undefined, { v: 1, look: oldId, themes: { [keptId]: oldId }, camera: { yaw: 1.2, pitch: 0.4, distance: 900, target: [10, 20, 30] } });
      const migrated = await h.eval(LOOK_STATE);
      assert.deepEqual([migrated.look, migrated.theme], [keptId, oldId], oldId + ' migrates to ' + keptId + ' with its standalone theme intact');
    }
    await noErrors('the theme switcher');
  });

  it('the owner\'s own themes: the host\'s setting adds and changes themes at once; "Edit colours…" opens its colour pickers', T, async () => {
    await openScene({ width: 800, height: 600 });
    await h.deliver({ v: 1, type: 'themes', themes: { nexus: { bg: '#102030' }, 'my-dusk': { name: 'Dusk', base: 'paper', bg: '#101010', kind: 'dark' }, 'Bad Id': {}, paper: { bg: 'url(x)' } } });
    await sleep(200);
    assert.equal(await h.eval('Monitor3D.view.look.palette.bg'), '#102030', 'the theme shown is changed at once');
    await clickOn('#theme-name');
    const groups = await h.eval(`[...document.querySelectorAll('#theme-panel .look-group')].map(g => [g.getAttribute('aria-label'), [...g.querySelectorAll('button[data-theme]')].map(b => b.dataset.theme + (b.querySelector('.look-tag') ? ':' + b.querySelector('.look-tag').textContent : ''))])`);
    assert.deepEqual(groups.map(g => g[0]), ['For NEXUS', 'More themes', 'Your themes']);
    assert.equal(groups[0][1][0], 'nexus:edited', 'a changed shipped theme is marked');
    assert.deepEqual(groups[2][1], ['my-dusk']);
    const problems = await h.eval(`document.querySelector('#theme-panel .theme-problems').textContent`);
    assert.match(problems, /^Left out of your themes setting: "Bad Id": .*paper: bg must be a colour\.$/);
    await clickOn('#theme-panel button[data-theme="my-dusk"]');
    assert.deepEqual([(await h.eval(LOOK_STATE)).theme, (await h.eval(LOOK_STATE)).themeName, await h.eval('Monitor3D.view.look.palette.bg')], ['my-dusk', 'Dusk', '#101010']);
    // "Edit colours…": the list closes and the settings open at the theme's colour pickers. From there "Open settings
    // file…" sends the theme's colours; the host writes them only where the setting has none.
    await clickOn('#theme-name');
    await clickOn('#theme-edit');
    assert.deepEqual(await h.eval(`[document.getElementById('theme-panel').hidden, document.getElementById('settings-panel').hidden, document.getElementById('theme-colours').hidden, document.querySelector('#theme-colours input[data-colour=bg]').value, document.activeElement.dataset.colour]`),
      [true, false, false, '#101010', 'bg'], 'the pickers show the theme\'s colours, and the first has the focus');
    await clickOn('#theme-file');
    const sent = (await h.posted()).filter(m => m.type === 'theme-edit');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].theme, 'my-dusk');
    assert.deepEqual([sent[0].colours.name, sent[0].colours.bg, sent[0].colours.kind], ['Dusk', '#101010', 'dark']);
    assert.equal((await h.eval(LOOK_STATE)).open, false, 'the list closes');
    // The setting is emptied: the owner's theme is gone, so the look falls back on its three.
    await h.deliver({ v: 1, type: 'themes', themes: null });
    await sleep(200);
    assert.deepEqual([(await h.eval(LOOK_STATE)).theme, await h.eval('Monitor3D.view.look.palette.bg')], ['nexus', THEMES.get('nexus').palette.bg]);
    await noErrors('the owner\'s themes');
  });

  it('every theme\'s name is shown in full in the bar, at 800 and at 560 wide', T, async () => {
    for (const width of [800, 560]) {
      await openScene({ width, height: 600 });
      for (const id of THEMES.keys()) {
        await h.eval(`Monitor3D.chooseTheme(${JSON.stringify(id)})`);
        const fits = await h.eval(`(() => { const l = document.querySelector('#theme-name .look-label'), b = document.getElementById('theme-name').getBoundingClientRect(); return { cut: l.scrollWidth > l.clientWidth, right: b.right, bar: document.querySelector('.bar').getBoundingClientRect().height }; })()`);
        assert.ok(!fits.cut && fits.right <= width, id + ' at ' + width + ': ' + JSON.stringify(fits));
      }
      assert.equal(await h.eval('document.documentElement.scrollWidth <= innerWidth'), true, 'the page does not scroll sideways at ' + width);
    }
    await noErrors('theme names');
  });

  it('the Elbow Room theme puts its dress on the page and another theme takes it off; the rows keep their heights in it, and Motion is told to the page', T, async () => {
    const dress = `(() => { const root = document.documentElement, before = q => getComputedStyle(document.querySelector(q), '::before').content !== 'none';
      return { chrome: root.dataset.chrome || '', elbow: before('.bar'), rail: before('.scopes'), decor: !!root.style.getPropertyValue('--decor-0'), ground: getComputedStyle(document.querySelector('.bar')).backgroundColor }; })()`;
    const wear = async id => { await h.eval(`Monitor3D.chooseTheme(${JSON.stringify(id)})`); await sleep(150); };
    for (const size of [{ width: 1280, height: 720 }, { width: 800, height: 600 }]) {
      await openScene(size);
      const at = size.width + ' x ' + size.height, plain = await h.eval(ROWS);
      const bare = await h.eval(dress);
      assert.deepEqual([bare.chrome, bare.elbow, bare.rail, bare.decor], ['', false, false, false], 'NEXUS in its own theme at ' + at);
      await wear('elbows');
      assert.deepEqual(await h.eval(dress), { chrome: 'elbows', elbow: true, rail: true, decor: true, ground: 'rgb(10, 14, 20)' }, 'in Elbow Room at ' + at);
      assert.deepEqual(sizeProblems('NEXUS in Elbow Room', await h.eval(ROWS), 'its own theme', plain, at), []);
      // Another look in the same dress, and the dress comes off with the theme.
      await h.eval(`Monitor3D.chooseLook('lattice')`); await sleep(150);
      await wear('elbows');
      assert.equal((await h.eval(dress)).chrome, 'elbows');
      assert.deepEqual(sizeProblems('Lattice in Elbow Room', await h.eval(ROWS), 'NEXUS', plain, at), []);
      await wear('lattice');
      assert.deepEqual([(await h.eval(dress)).chrome, (await h.eval(dress)).elbow, (await h.eval(dress)).decor], ['', false, false], 'off again at ' + at);
      assert.equal(await h.eval('document.documentElement.scrollWidth <= innerWidth'), true, 'the page does not scroll sideways at ' + at);
    }
    // A narrow tab: the same chips on one line as in NEXUS, and the bar is one line of blocks (in NEXUS "Motion off" wraps there).
    await openScene({ width: 560, height: 600 });
    const plain = await h.eval(ROWS);
    await wear('elbows');
    const narrow = await h.eval(ROWS);
    assert.equal(narrow.chips, plain.chips, 'the chips row at 560');
    assert.ok(narrow.bar <= plain.bar && narrow.bar >= 34, 'the bar at 560 is one line: ' + narrow.bar + ' px, and ' + plain.bar + ' px in NEXUS');
    assert.equal(await h.eval('document.documentElement.scrollWidth <= innerWidth'), true, 'the page does not scroll sideways at 560');
    // Motion: what keeps moving in the dress is there only while Motion is on.
    await h.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    try {
      // A look and its theme saved under their old id: read as Elbow Room.
      await openScene({ width: 1280, height: 720 }, { v: 1, look: 'lcars', themes: { lcars: 'lcars' } });
      assert.deepEqual(await h.eval('[Monitor3D.state.look, document.documentElement.dataset.theme, document.documentElement.dataset.chrome]'), ['elbows', 'elbows', 'elbows']);
      const moving = `[document.documentElement.dataset.motion || 'off', getComputedStyle(document.querySelector('.stage'), '::after').content !== 'none', getComputedStyle(document.querySelector('.work'), '::before').animationName]`;
      assert.deepEqual(await h.eval(moving), ['off', false, 'none']);
      await clickOn('#motion');
      assert.deepEqual(await h.eval(moving), ['on', true, 'eb-sweep']);
      await clickOn('#motion');
      assert.deepEqual(await h.eval(moving), ['off', false, 'none']);
    } finally { await h.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: '' }] }); }
    await noErrors('Elbow Room');
  });

  it('a look\'s lettering and panel variables are set while it is shown and cleared when another is; the scene keeps its size', T, async () => {
    await openScene();
    const style = `(() => { const cs = (s, p) => getComputedStyle(document.querySelector(s)).getPropertyValue(p), root = document.documentElement.style;
      return { set: ${JSON.stringify(Object.values(R.PAGE))}.filter(n => root.getPropertyValue(n) !== ''), size: [Monitor3D.view.width, Monitor3D.view.height], bar: document.querySelector('.bar').getBoundingClientRect().height,
        title: [cs('.brand strong', 'font-style'), cs('.brand strong', 'font-size'), cs('.brand strong', 'text-transform'), cs('.brand strong', 'color'), cs('.brand strong', 'letter-spacing'), cs('.brand strong', 'font-weight')],
        titleFont: cs('.brand strong', 'font-family'), body: cs('body', 'font-family'), head: cs('.side h2', 'font-family'), label: [cs('.side h3', 'text-transform'), cs('.side h3', 'letter-spacing')],
        labelFont: cs('.side h3', 'font-family'), summary: cs('#legend summary', 'font-family'),
        radius: [cs('#motion', 'border-radius'), cs('#tidy', 'border-radius'), cs('#frame', 'border-radius')], shadow: cs('.brand strong', 'text-shadow') !== 'none',
        panel: [cs('.side h2', 'color'), cs('.hint', 'color'), cs('.bar', 'border-bottom-color'), cs('#motion', 'color'), cs('#frame', 'color')], stageInk: cs('.stage', '--ink').trim(),
        swatch: getComputedStyle(document.querySelector('#legend-body canvas')).backgroundColor, text: document.querySelector('.brand strong').textContent };
    })()`;
    const plain = await h.eval(style);
    assert.deepEqual(plain.set, [], 'NEXUS sets no lettering variable');
    assert.deepEqual(plain.title, ['normal', '14px', 'uppercase', 'rgb(232, 252, 255)', '3px', '600'], 'the title as it was before there were variables');
    assert.deepEqual([plain.label, plain.radius, plain.shadow, plain.swatch], [['uppercase', '0.6px'], ['3px', '3px', '3px'], false, 'rgba(0, 0, 0, 0)']);
    assert.equal(plain.text, 'Monitor 3D');
    assert.deepEqual([plain.labelFont, plain.head, plain.summary], [plain.body, plain.body, plain.body], 'NEXUS: the headings and the small headings are in the page\'s font, as before');
    await h.eval(KNOBS_SOURCE);
    await h.eval('Monitor3D.chooseLook("every-knob")');
    await sleep(300);
    const set = await h.eval(style);
    assert.deepEqual(set.set, Object.values(R.PAGE), 'every variable of the list is set');
    assert.deepEqual(set.title, ['italic', '19px', 'none', 'rgb(245, 158, 11)', '1px', '400']);
    for (const family of [set.titleFont, set.body, set.head, set.summary]) assert.match(family, /^Georgia/);
    // Two fonts in the panels: the small spaced headings have their own (page.labelFont), the headings keep headFont.
    assert.match(set.labelFont, /^Consolas/, 'the small headings are in the label font');
    // Without a label font the small headings have the headings' font, as they had before there was such a key.
    await h.eval('document.documentElement.style.removeProperty("--label-font")');
    assert.match(await h.eval('getComputedStyle(document.querySelector(".side h3")).fontFamily'), /^Georgia/, 'no labelFont: the small headings fall back on headFont');
    await h.eval('Monitor3D.chooseLook("every-knob")');
    await sleep(200);
    assert.deepEqual(await h.eval(style), set, 'applied again, the look sets the label font again');
    assert.deepEqual([set.label, set.radius, set.shadow], [['none', '2px'], ['11px', '11px', '11px'], true]);
    // The panels have their own ink (light on dark) and the stage keeps the palette's (dark on light).
    assert.deepEqual(set.panel, ['rgb(248, 250, 252)', 'rgb(154, 164, 178)', 'rgb(71, 85, 105)', 'rgb(215, 221, 229)', 'rgb(215, 221, 229)']);
    assert.equal(set.stageInk, '#1b1b1b');
    assert.equal(set.swatch, 'rgb(244, 239, 230)', 'a swatch on a dark panel stands on the stage\'s colour');
    assert.deepEqual([set.size, set.bar], [plain.size, plain.bar], 'the bar and the scene keep their size under other lettering');
    assert.equal((await h.eval(LOOK_STATE)).name, 'every-knob', 'a look outside the list is named by its id');
    await h.eval('Monitor3D.chooseLook("nexus")');
    await sleep(300);
    assert.deepEqual(await h.eval(style), plain, 'back in NEXUS everything is as it was: every variable is cleared');
    await noErrors('lettering');
  });

  it('a look that reads its colours from the page reads them again when the editor\'s theme changes, also after the owner chose it; nothing else redraws', T, async () => {
    await openScene();
    await h.eval(KNOBS_SOURCE);
    await h.eval('Monitor3D.chooseLook("every-knob")');
    await sleep(300);
    const read = '[Monitor3D.view.look.palette.bg, document.documentElement.style.getPropertyValue("--bg"), Monitor3D.view.look.palette.ink, document.documentElement.style.getPropertyValue("--ink"), Monitor3D.state.look]';
    assert.deepEqual(await h.eval(read), ['#f4efe6', '#f4efe6', '#1b1b1b', '#1b1b1b', 'every-knob'], 'no editor variables: the fixed fall-backs');
    const corner = `(() => { const d = Monitor3D.view.ctx.getImageData(2, 2, 1, 1).data; return [d[0], d[1], d[2]]; })()`;
    assert.deepEqual(await h.eval(corner), [0xf4, 0xef, 0xe6]);
    // The editor changes its theme: VS Code rewrites the variables on <html>. The page notices by itself.
    let before = await h.counters();
    await h.eval('document.documentElement.style.setProperty("--vscode-editor-background", "#123456"); document.documentElement.style.setProperty("--vscode-editor-foreground", "#fedcba")');
    await sleep(400);
    assert.deepEqual(await h.eval(read), ['#123456', '#123456', '#fedcba', '#fedcba', 'every-knob']);
    assert.deepEqual(await h.eval(corner), [0x12, 0x34, 0x56], 'the scene is drawn again in the new colour');
    let after = await h.counters();
    assert.ok(after[0] - before[0] >= 1 && after[0] - before[0] <= 2, 'one frame for the change (two at most): ' + (after[0] - before[0]));
    // The host's own word that the theme changed does the same, and never changes the look the owner chose.
    await h.eval('window.__probe = MonitorLooks["every-knob"].fromPage; MonitorLooks["every-knob"].fromPage = function (read) { window.__reads = (window.__reads || 0) + 1; return window.__probe.call(this, read); }');
    await h.deliver({ v: 1, type: 'look', kind: 'light' });
    assert.ok(await h.eval('window.__reads') >= 1, 'a "look" message makes the look read the page again');
    assert.equal((await h.eval(LOOK_STATE)).look, 'every-knob');
    // At rest nothing reads and nothing draws: not the page's own writes to <html>, not a class on <body>.
    before = await h.counters();
    await h.eval('document.body.classList.toggle("look-probe"); document.documentElement.style.setProperty("--probe-height", "77px"); document.body.setAttribute("data-vscode-theme-kind", "vscode-dark")');
    await sleep(2000);
    after = await h.counters();
    assert.equal(after[0] - before[0], 0, 'frames after changes that are not the look\'s colours');
    assert.equal(after[1] - before[1], 0, 'animation frames asked for');
    assert.ok(await h.eval('window.__reads') >= 2, 'the look did look at the page, and found the same colours');
    // In a look and a theme that do not read the page, a change of the editor's theme costs nothing at all.
    await h.eval('Monitor3D.chooseLook("nexus"); Monitor3D.chooseTheme("nexus")');
    await sleep(300);
    before = await h.counters();
    await h.eval('document.documentElement.style.setProperty("--vscode-editor-background", "#abcdef"); document.body.className = "vscode-light"');
    await h.deliver({ v: 1, type: 'look', kind: 'light' });
    await sleep(1000);
    after = await h.counters();
    assert.deepEqual([after[0] - before[0], after[1] - before[1], (await h.eval(LOOK_STATE)).look], [0, 0, 'nexus']);
    await noErrors('colours from the page');
  });

  it('a ground on a real canvas: round to the farthest corner, straight from top to bottom, and a colour the canvas refuses leaves the flat background', T, async () => {
    await h.open();
    const shade = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 2);
    const paint = palette => h.eval(GROUND_PIXELS + '(' + JSON.stringify(palette) + ')');
    // Round, from red in the middle to blue at the rim: the rim runs through the corners, as CSS's "farthest-corner" does.
    const round = await paint({ bg: '#00ff00', ground: { shape: 'round', stops: [[0, '#ff0000'], [1, '#0000ff']] } });
    assert.equal(round.error, '');
    assert.ok(shade(round.middle, [255, 0, 0]) && shade(round.corner, [0, 0, 255]) && shade(round.far, [0, 0, 255]), JSON.stringify(round));
    // An ellipse and not a circle: half way to the right edge and half way to the bottom edge are the same shade, though one is 100 px out and the other 50.
    assert.ok(shade(round.halfRight, round.halfDown) && round.halfRight[0] > 100 && round.halfRight[2] > 60, JSON.stringify([round.halfRight, round.halfDown]));
    assert.ok(shade(round.top, round.left), 'the middle of each side is as far along: ' + JSON.stringify([round.top, round.left]));
    // Off centre: the ellipse still reaches the farthest corner (here the top ones), and is redder near its centre.
    const low = await paint({ bg: '#00ff00', ground: { shape: 'round', at: [.5, .75], stops: [[0, '#ff0000'], [1, '#0000ff']] } });
    assert.ok(shade(low.corner, [0, 0, 255]) && low.bottom[0] > low.top[0] + 60 && low.halfDown[0] > 240, JSON.stringify(low));
    // Straight: top to bottom unless told otherwise; the same along a row.
    const down = await paint({ bg: '#00ff00', ground: { shape: 'straight', stops: [[0, '#ffffff'], [1, '#000000']] } });
    assert.ok(down.error === '' && down.top[0] > 250 && down.bottom[0] < 5 && shade(down.left, down.halfRight) && Math.abs(down.middle[0] - 127) < 4, JSON.stringify(down));
    const across = await paint({ bg: '#00ff00', ground: { shape: 'straight', from: [0, .5], to: [1, .5], stops: [[0, '#ffffff'], [1, '#000000']] } });
    assert.ok(across.left[0] > 250 && shade(across.top, across.bottom) && across.halfRight[0] < 70, JSON.stringify(across));
    // A colour the canvas refuses: the flat background everywhere, the reason given, and no throw.
    const refused = await paint({ bg: '#00ff00', ground: { shape: 'round', stops: [[0, 'not-a-colour'], [1, '#0000ff']] } });
    assert.ok(refused.error.length > 0, 'the canvas\'s own reason');
    assert.deepEqual([refused.middle, refused.corner, refused.far], [[0, 255, 0], [0, 255, 0], [0, 255, 0]]);
    // No ground: the flat background, exactly.
    const flat = await paint({ bg: '#123456' });
    assert.deepEqual([flat.error, flat.middle, flat.corner, flat.far, flat.alpha], ['', [0x12, 0x34, 0x56], [0x12, 0x34, 0x56], [0x12, 0x34, 0x56], 1]);
    // The test look's ground in the page: lighter in the middle of the scene's background than at its corner, which is the background's own colour.
    await h.eval(KNOBS_SOURCE);
    const knobs = await h.eval(GROUND_PIXELS + '(MonitorLooks["every-knob"].palette)');
    assert.deepEqual([knobs.error, knobs.corner], ['', [0xf4, 0xef, 0xe6]]);
    assert.ok(shade(knobs.middle, [0xff, 0xfa, 0xf0]), 'the middle: ' + JSON.stringify(knobs.middle));
    await noErrors('a ground on a real canvas');
  });

  it('every built look draws a frame at about 500 nodes inside the plan\'s budget, including a backdrop at the engine\'s limits', T, async () => {
    await h.open();
    await h.eval('Monitor3D.setDrawerGrouping(false)');
    await h.deliver(S.scene({ agents: 12, ms: 360000 }).message);
    await sleep(600);
    await h.eval(KNOBS_SOURCE);
    // NEXUS's own meshes behind the test look's backdrop: 1,500 segments in 10 paths, 500 dots, 40 texts.
    await h.eval('MonitorLooks["nexus-backdrop"] = Object.assign({}, MonitorLooks.nexus, { id: "nexus-backdrop", backdrop: MonitorLooks["every-knob"].backdrop })');
    measured.frame200 = {};
    for (const id of BUILT.concat(['every-knob', 'nexus-backdrop'])) {
      await h.eval(`Monitor3D.chooseLook(${JSON.stringify(id)})`);
      await sleep(200);
      const still = await h.eval(FRAME_MS), nodes = await h.eval('Monitor3D.view.stats.nodes');
      // The camera turning: a backdrop is projected again in every frame, so this is what it costs at its worst.
      const turning = await h.eval(FRAME_MS.replace('v.draw(new Set([\'input\'])); out.push', 'v.camera.yaw += .01; v.draw(new Set([\'input\'])); out.push'));
      const budget = nodes <= 200 ? 8 : 8 + (Math.min(nodes, 500) - 200) * (16 - 8) / 300;
      measured.frame200[id] = { nodes, medianMs: +median(still).toFixed(2), turningMs: +median(turning).toFixed(2), budgetMs: +budget.toFixed(2) };
      assert.ok(nodes >= 450 && nodes <= 500, id + ': about 500 nodes: ' + nodes);
      assert.ok(median(still) < budget, id + ': median frame ' + median(still).toFixed(2) + ' ms at ' + nodes + ' nodes, budget ' + budget.toFixed(2) + ' ms');
      assert.ok(median(turning) < budget, id + ': median frame while the camera turns ' + median(turning).toFixed(2) + ' ms, budget ' + budget.toFixed(2) + ' ms');
    }
    const info = await h.eval('Monitor3D.view.backdropInfo');
    assert.deepEqual([info.segments, info.dots, info.texts, info.styles, info.over], [E.BACKDROP.segments, E.BACKDROP.dots, E.BACKDROP.texts, E.BACKDROP.styles, {}]);
    await noErrors('the frame budget');
  });
});
