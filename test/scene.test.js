// What the scene draws, checked in Node with a canvas that only writes down what it is asked to draw: the two solids,
// colour by provider, captions without plates, task titles for repeated models and focused agents,
// and the workspace's name on the tile an agent stands on. Every name here is invented.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const M = require('../media/model.js');
const E = require('../media/engine.js');
const T = require('../media/themes.js');
const NEXUS = require('../media/look-nexus.js');
// The floors in their two themes: NEXUS's own colours, and Glasshouse's (which was a look of its own until 0.5.0).
const LOOKS = { nexus: NEXUS, glasshouse: T.apply(NEXUS, Object.assign({ id: 'glasshouse', page: {} }, T.OWN.glasshouse)) };

/** A canvas that draws nothing and remembers every text and every filled rectangle, with the colour and font in force. */
function fakeCanvas() {
  const drawn = { texts: [], rects: [], discs: [] };
  const state = { globalAlpha: 1, fillStyle: '', strokeStyle: '', font: '', lineWidth: 1 };
  const ctx = new Proxy(state, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'measureText') return text => ({ width: String(text).length * 6 });
      if (key === 'fillText') return (text, x, y) => { drawn.texts.push({ text, x, y, color: target.fillStyle, font: target.font, alpha: target.globalAlpha, how: 'fill' }); };
      if (key === 'strokeText') return (text, x, y) => { drawn.texts.push({ text, x, y, color: target.strokeStyle, font: target.font, alpha: target.globalAlpha, how: 'stroke' }); };
      if (key === 'fillRect') return (x, y, w, h) => { drawn.rects.push({ x, y, w, h, color: target.fillStyle, alpha: target.globalAlpha }); };
      if (key === 'arc') return (x, y, r) => { drawn.discs.push({ x, y, r, color: target.fillStyle, alpha: target.globalAlpha }); };
      return () => {};
    },
    set(target, key, value) { target[key] = value; return true; }
  });
  return { canvas: { getContext: () => ctx, width: 0, height: 0 }, drawn };
}
/** A view over a model, drawn once. `frame()` draws again after a change. */
function scene(model, look = LOOKS.nexus) {
  const { canvas, drawn } = fakeCanvas(), queue = [];
  let clock = 0;
  const view = new E.View(canvas, { model, look, env: { raf: fn => queue.push(fn), setTimeout: fn => { queue.push(fn); return 1; }, now: () => (clock += 200) } });
  const frame = () => { drawn.texts.length = 0; drawn.rects.length = 0; drawn.discs.length = 0; view.redraw.request('input'); while (queue.length) queue.shift()(); };
  view.setSize(1280, 720, 1);
  view.frame();
  frame();
  return { view, drawn, frame, filled: () => drawn.texts.filter(t => t.how === 'fill').map(t => t.text) };
}
const base = (session, agent = 'claude') => ({ v: 1, agent, session, ws: 'w1', grade: 'exact', src: 'hook:PreToolUse' });
/** One session with a tool call, a file and a subagent; its workspace, its tab's title, its model and effort as given. */
function session(model, id, { agent = 'claude', space, title, t = 1000, model: modelId, effort } = {}) {
  const b = base(id, agent), given = { space, title, model: modelId, effort };
  for (const k of Object.keys(given)) if (given[k] === undefined) delete given[k];
  model.apply({ ...b, t, ev: 'session.start', grade: 'derived', src: 'sessions-file', root: { name: 'c0ffee' }, ...given });
  model.apply({ ...b, t: t + 1, ev: 'turn.start', turn: 'p1' });
  model.apply({ ...b, t: t + 2, ev: 'tool.start', call: 'c1', tool: 'Read' });
  model.apply({ ...b, t: t + 3, ev: 'resource.touch', call: 'c1', kind: 'file', op: 'read', path: 'src/a.js' });
  model.apply({ ...b, t: t + 4, ev: 'subagent.start', sub: 'sub1', type: 'Explore' });
  return 'a:' + agent + ':' + id;
}

test('floor geometry follows live resource growth, camera changes and resizing while stationary nodes keep their hit areas', () => {
  const model = M.create(), agent = session(model, 'floor-fixture');
  const resource = [...model.nodes.values()].find(n => n.cls === 'resource').id;
  const { view, drawn, frame } = scene(model);
  const hullOf = id => view.hit.find(hit => hit.id === id).hull;
  const firstAgent = hullOf(agent), firstResource = hullOf(resource);
  model.apply({ ...base('floor-fixture'), t: 2000, ev: 'resource.touch', call: 'c1', kind: 'file', op: 'read', path: 'src/a.js' });
  model.apply({ ...base('floor-fixture'), t: 2001, ev: 'wait.start', why: 'permission' });
  frame();
  assert.strictEqual(hullOf(agent), firstAgent);
  assert.notDeepEqual(hullOf(resource), firstResource);
  const fresh = scene(model);
  assert.deepEqual(view.hit, fresh.view.hit);
  assert.deepEqual(drawn, fresh.drawn, 'the waiting agent draws the same marks and labels as a fresh view');

  view.setSpread(1.5);
  view.frame();
  fresh.view.setSpread(1.5);
  fresh.view.frame();
  frame(); fresh.frame();
  assert.notDeepEqual(hullOf(agent), firstAgent);
  assert.deepEqual(view.hit, fresh.view.hit);
  const spread = hullOf(agent);
  view.camera.yaw += .2;
  frame();
  assert.notDeepEqual(hullOf(agent), spread);
  const rotated = hullOf(agent);
  view.setSize(900, 560, 1);
  frame();
  assert.notDeepEqual(hullOf(agent), rotated);
  fresh.view.camera.yaw = view.camera.yaw;
  fresh.view.setSize(900, 560, 1);
  fresh.frame();
  assert.deepEqual(view.hit, fresh.view.hit);
});

test('a custom space reuses projected geometry until its model or camera moves', () => {
  const model = M.create(), id = session(model, 'space-fixture');
  const look = require('../media/look-skyline.js');
  const { view, frame } = scene(model, look);
  const hull = () => view.hit.find(node => node.id === id).hull;
  const first = hull();
  frame();
  assert.strictEqual(hull(), first);
  view.camera.yaw += .2;
  frame();
  assert.notDeepEqual(hull(), first);
  const turned = view.spaceGeometry;
  model.apply({ ...base('space-fixture'), t: 2000, ev: 'wait.start', why: 'permission' });
  frame();
  assert.notEqual(view.spaceGeometry, turned);
});

test('the two solids: an icosahedron has 12 corners and 30 edges, a dodecahedron 20 and 30, and each stands on its floor', () => {
  for (const [name, corners, degree] of [['icosahedron', 12, 5], ['dodecahedron', 20, 3]]) {
    const mesh = E.shapes[name](20);
    assert.equal(mesh.vertices.length, corners, name);
    assert.equal(mesh.lines.length, 30, name);
    const per = new Array(corners).fill(0);
    for (const [a, b] of mesh.lines) { per[a]++; per[b]++; }
    assert.ok(per.every(n => n === degree), name + ': every corner has ' + degree + ' edges');
    const ys = mesh.vertices.map(v => v[1]), middle = (Math.min(...ys) + Math.max(...ys)) / 2;
    assert.ok(Math.abs(Math.min(...ys)) < 1e-9, name + ' stands on y = 0');
    for (const v of mesh.vertices) assert.ok(Math.abs(Math.hypot(v[0], v[1] - middle, v[2]) - 20) < 1e-9, name + ': every corner is 20 from the centre');
    assert.ok(Math.abs(Math.min(...E.shapes[name](20, 7).vertices.map(v => v[1])) - 7) < 1e-9, name + ' can be set down higher');
  }
});

test('in both themes providers have distinct solids, with the original generic agent and subagent icons', () => {
  for (const look of Object.values(LOOKS)) {
    const { view } = scene(M.create(), look);
    const solids = M.AGENT_KINDS.map(kind => view.meshFor(view.visual({ cls: 'agent', kind }).mesh));
    assert.equal(new Set(solids.map(m => JSON.stringify(m.vertices))).size, M.AGENT_KINDS.length);
    for (const m of solids) {
      assert.equal(m.vertices.length - m.lines.length + m.facets.length, 2, 'a closed convex solid');
      assert.ok(m.height > look.mesh('agent').vertices.reduce((h, v) => Math.max(h, v[1]), 0) || m.plinthRadius > 28);
    }
    assert.equal(look.mesh('agent').vertices.length, 12, look.id);
    assert.equal(look.mesh('agent').lines.length, 30, look.id);
    assert.equal(look.mesh('subagent').vertices.length, 20, look.id);
    assert.equal(look.mesh('subagent').lines.length, 30, look.id);
    const size = mesh => Math.max(...mesh.vertices.map(v => v[1]));
    assert.ok(size(look.mesh('subagent')) < size(look.mesh('agent')) * .7, look.id + ': a subagent is clearly the smaller');
    assert.equal(look.mesh('tool').vertices.length >= 8, true);
    for (const key of ['tool', 'mcp', 'resource.file', 'resource.url', 'resource.context', 'stack']) assert.ok(look.mesh(key).lines.length > 0, look.id + ' ' + key);
  }
});

test('each look has one colour for each provider, and none of them is another class\'s or a state\'s', () => {
  for (const look of Object.values(LOOKS)) {
    const p = look.palette.provider;
    assert.deepEqual(Object.keys(p).sort(), M.AGENT_KINDS.slice().sort(), look.id);
    assert.deepEqual(Object.keys(E.PROVIDERS).sort(), M.AGENT_KINDS.slice().sort());
    const taken = [look.palette.cls.tool, look.palette.cls.resource, look.palette.cls.mcp, ...Object.values(look.palette.state), look.palette.clash, look.palette.bg];
    const all = Object.values(p).map(c => c.toLowerCase());
    assert.equal(new Set(all).size, M.AGENT_KINDS.length, look.id + ': a different colour for each provider');
    for (const c of all) { assert.match(c, /^#[0-9a-f]{6}$/); assert.ok(!taken.map(x => x.toLowerCase()).includes(c), look.id + ': ' + c + ' is used for something else'); }
    assert.equal(look.palette.captionBack, 0, look.id + ': no plate behind a caption');
    // The owner named the colours: Claude orange, Codex blue, Antigravity purple, Grok green. Each provider's colour
    // must be of that hue (in degrees round the colour wheel), in both looks.
    const hue = c => { const [r, g, b] = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255), max = Math.max(r, g, b), d = max - Math.min(r, g, b);
      const h = d === 0 ? 0 : max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4; return (h * 60 + 360) % 360; };
    for (const [kind, from, to, name] of [['claude', 15, 40, 'orange'], ['codex', 205, 235, 'blue'], ['antigravity', 265, 295, 'purple'], ['grok', 95, 135, 'green']])
      assert.ok(hue(p[kind]) >= from && hue(p[kind]) <= to, look.id + ': ' + kind + ' should be ' + name + ', and its hue is ' + hue(p[kind]).toFixed(0));
    // Not only different: far enough apart to be told at a glance (a distance in red, green and blue of 40 or more) from
    // each other, from the other classes, from the floor agents stand on, and from the two colours that call for action.
    const rgb = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)), apart = (a, b) => Math.hypot(...rgb(a).map((v, i) => v - rgb(b)[i]));
    const floor = look.palette.floor.agent;
    const others = { tool: look.palette.cls.tool, resource: look.palette.cls.resource, mcp: look.palette.cls.mcp, floor, needs: look.palette.state.needs, failed: look.palette.state.failed, background: look.palette.bg };
    for (const [kind, colour] of Object.entries(p)) {
      for (const [what, other] of Object.entries(others)) assert.ok(apart(colour, other) >= 40, look.id + ': ' + kind + ' is ' + apart(colour, other).toFixed(0) + ' from ' + what);
      for (const [kind2, colour2] of Object.entries(p)) if (kind2 !== kind) assert.ok(apart(colour, colour2) >= 60, look.id + ': ' + kind + ' is ' + apart(colour, colour2).toFixed(0) + ' from ' + kind2);
    }
  }
});

test('a state mark stands clear of its shape, so it never hides a small node', () => {
  const model = M.create();
  session(model, 'one-0001', { space: 'Example Shop' });
  const { view, drawn } = scene(model);
  // A mark is drawn on a disc of the background's colour. For every node that has a mark, that disc's centre is up and to
  // the right of the node's own box by most of the disc's radius, so at most a sliver of the node's corner lies under it.
  const backs = drawn.discs.filter(d => d.color === LOOKS.nexus.palette.bg && d.alpha > .9 && d.alpha < 1);
  const checked = [];
  for (const hit of view.hit) {
    const n = model.nodes.get(hit.id);
    if (!M.STATES[n.status].shape) continue;
    const maxX = Math.max(...hit.hull.map(q => q.x)), minY = Math.min(...hit.hull.map(q => q.y));
    const disc = backs.find(d => Math.abs(d.x - maxX - d.r * .72) < .01 && Math.abs(d.y - minY + d.r * .72) < .01);
    assert.ok(disc, 'the mark of ' + hit.id + ' stands out from its corner');
    assert.ok(disc.x - disc.r > maxX - disc.r * .3 && disc.y + disc.r < minY + disc.r * .3, hit.id + ': the disc covers no more than a sliver of the node');
    checked.push(n.cls);
  }
  assert.ok(checked.includes('agent') && checked.includes('subagent'), 'an agent\'s and a subagent\'s mark were checked: ' + checked.join());
});

test('an agent and its subagents take their provider\'s colour; a tool, a file and a server keep their class\'s', () => {
  const model = M.create();
  const claude = session(model, 'one-0001'), codex = session(model, 'two-0002', { agent: 'codex', t: 2000 });
  for (const look of Object.values(LOOKS)) {
    const { view } = scene(model, look), pal = look.palette, node = id => model.nodes.get(id);
    assert.equal(view.colorOf(node(claude)), pal.provider.claude);
    assert.equal(view.colorOf(node(codex)), pal.provider.codex);
    assert.equal(view.colorOf(node('s:claude:one-0001:sub1')), pal.provider.claude, 'a subagent has its agent\'s provider colour');
    assert.equal(view.colorOf(node('s:codex:two-0002:sub1')), pal.provider.codex);
    assert.equal(view.colorOf(node('t:claude:one-0001:Read')), pal.cls.tool);
    assert.equal(view.colorOf(node('r:claude:one-0001:file:src/a.js')), E.FILE_ACTIVITY.read.color, 'a read file takes its activity colour');
    assert.equal(view.colorOf({ cls: 'resource', kind: 'url', reads: 1, writes: 0, searches: 0 }), pal.cls.resource, 'a non-file resource keeps the class colour');
    assert.equal(view.visual(node(claude)).color, pal.provider.claude, 'the legend and the inspector draw with the same colour');
    // A subagent from a snapshot made before subagents carried their provider: its session's is used.
    const old = Object.assign({}, node('s:codex:two-0002:sub1')); delete old.kind;
    assert.equal(view.colorOf(old), pal.provider.codex);
    // A pile of folded subagents has the colour of its column's provider.
    assert.equal(view.colorOf({ cls: 'stack', of: 'subagent', col: model.sessions.get('codex:two-0002').col }), pal.provider.codex);
    assert.equal(view.colorOf({ cls: 'stack', of: 'tool', col: 0 }), pal.cls.tool);
    // A provider a look has no colour for falls back to the class's colour, and nothing throws.
    assert.equal(view.colorOf({ cls: 'agent', kind: 'toString', col: 5 }), pal.cls.agent);
  }
});

test('a caption has no plate behind it: the only filled rectangle is the background of the whole scene', () => {
  const model = M.create();
  const id = session(model, 'one-0001', { space: 'Example Shop', title: 'Fix the checkout total' });
  for (const look of Object.values(LOOKS)) {
    const { drawn, view, frame } = scene(model, look);
    view.hover = id; frame();
    assert.ok(view.labels.length >= 1, 'captions were drawn: ' + view.labels.length);
    assert.deepEqual(drawn.rects, [{ x: 0, y: 0, w: 1280, h: 720, color: look.palette.bg, alpha: 1 }], look.id);
    // Every caption's letters are filled once, over a thin outline in the background's colour.
    const outlines = drawn.texts.filter(t => t.how === 'stroke');
    assert.ok(outlines.length >= view.labels.length);
    assert.ok(outlines.every(t => t.color === look.palette.bg && t.alpha < 1));
  }
});

test('an agent is named only while pointed at, at any zoom and also when selected: by its model and effort, never its provider, with its title and state under that', () => {
  const model = M.create();
  const id = session(model, 'one-0001', { space: 'Example Shop', title: 'Fix the checkout total and the tax line', model: 'claude-opus-5-5', effort: 'xhigh' });
  const { view, drawn, frame, filled } = scene(model);
  const zoom = by => { view.camera.distance = start / by; frame(); }, start = view.camera.distance;
  const people = () => view.labels.filter(b => ['agent', 'subagent'].includes(model.nodes.get(b.id).cls)), sub = [...model.nodes.values()].find(n => n.cls === 'subagent').id;
  for (const by of [.5, 1.2, 3]) for (const chosen of ['', id, sub]) {
    view.setSelected(chosen); zoom(by);
    assert.deepEqual(people(), [], 'not pointed at: no agent or subagent is named, at zoom ' + by + ' with "' + chosen + '" selected');
    assert.ok(!filled().some(t => /Opus 5|Fix the checkout|EXPLORE/i.test(t)), filled().join(' | '));
  }
  view.setSelected(''); zoom(1);
  view.hover = sub; frame();
  assert.deepEqual(people().map(b => b.id), [sub], 'a subagent pointed at is named, and it alone');
  view.hover = id; zoom(.5);
  assert.deepEqual(people().map(b => b.lines.slice(0, 2)), [['Opus 5.5', 'XHIGH']], 'pointed at, zoomed out too: model and effort on separate lines');
  const farFont = drawn.texts.find(t => t.text === 'Opus 5.5').font;
  assert.match(farFont, /^bold 17px /);
  assert.ok(!filled().some(t => /CLAUDE|C0FFEE/i.test(t)), 'neither its provider nor its folder\'s code is in the scene');
  zoom(1.2);
  const texts = drawn.texts.filter(t => t.how === 'fill'), name = texts.find(t => t.text === 'Opus 5.5'), effort = texts.find(t => t.text === 'XHIGH');
  const whole = texts.find(t => t.text === 'Fix the checkout total and the tax line');
  assert.equal(name.font, farFont, 'the model stays the same size on screen');
  assert.ok(whole, 'and its title, as written');
  assert.equal(whole.x, name.x);
  assert.ok(name.y < effort.y && effort.y < whole.y, 'model, effort, then task');
  const state = drawn.texts.find(t => t.how === 'fill' && /^WORKING/.test(t.text));
  assert.ok(state.y > whole.y, 'and its state under the title');
  assert.equal(view.labels.find(b => b.id === id).title, 'Fix the checkout total and the tax line');
  // Before its model is known, the title is its header; with neither, it is a session.
  const plain = M.create();
  const titled = session(plain, 'two-0002', { title: 'Retry failed jobs once' }), bare = session(plain, 'three-0003', { t: 5000 });
  const p = scene(plain);
  p.view.hover = titled; p.frame();
  assert.ok(p.filled().includes('Retry failed jobs once'), 'as written: ' + p.filled().join(' | '));
  p.view.hover = bare; p.frame();
  assert.ok(p.filled().includes('SESSION'), 'in the look\'s letters: ' + p.filled().join(' | '));
  assert.equal(E.modelName('claude-haiku-4-5-20251001'), 'Haiku 4.5');
  assert.equal(E.modelName('gpt-6.2-astra'), 'GPT 6.2 Astra');
  assert.equal(E.modelName('gemini-4-carbon-high'), 'Gemini 4 Carbon High');
  assert.equal(E.modelName(''), '');
});

test('a long title is cut to fit, and an agent with no title shows none', () => {
  const model = M.create();
  const long = session(model, 'one-0001', { space: 'Example Shop', title: 'A very long title that says in many words what this session is about and then some more', model: 'claude-opus-5-5' });
  const none = session(model, 'two-0002', { space: 'Example Shop', t: 5000 });
  const { view, frame, filled } = scene(model);
  view.hover = long; frame();
  const shown = filled().find(t => t.startsWith('A very long title'));
  assert.equal(shown.length, E.TITLE_SHOWN);
  assert.ok(shown.endsWith('…'));
  view.hover = none; frame();
  const box = view.labels.find(b => b.id === none);
  assert.equal(box.title, '');
  assert.deepEqual(box.lines, ['SESSION', 'WORKING / 1 OPEN', 'NOW: READ'], 'its name, its state and its call, and no empty line between');
  model.apply({ ...base('two-0002'), t: 5010, ev: 'tool.end', call: 'c1', tool: 'Read', ok: false }); frame();
  assert.equal(view.labels.find(b => b.id === none).lines.pop(), 'LAST: READ (FAILED)', 'done: its last call and how it ended');
});

test('the tile an agent stands on is labelled with its workspace\'s name, never a key or a folder\'s code', () => {
  const model = M.create();
  session(model, 'one-0001', { space: 'Example Shop' });
  session(model, 'two-0002', { space: 'Notes', t: 5000 });
  const { view, filled } = scene(model);
  assert.deepEqual(view.tileLabels.map(l => l.text), ['EXAMPLE SHOP', 'NOTES']);
  assert.ok(!filled().includes('AGENTS'), 'the floor\'s own title makes way for the names');
  assert.ok(filled().includes('TOOLS') && filled().includes('RESOURCES'), 'the other floors keep their titles');
  const [a, b] = view.tileLabels;
  assert.ok(a.x + a.w <= b.x, 'two neighbours\' names do not run into each other');
  // A session whose workspace changes its name is relabelled; one that loses it falls back to the floor's title.
  model.apply({ ...base('one-0001'), t: 9000, ev: 'session.info', grade: 'derived', src: 'sessions-file', space: 'Shop, Tools' });
  const again = scene(model);
  assert.deepEqual(again.view.tileLabels.map(l => l.text), ['SHOP, TOOLS', 'NOTES']);
});

test('a workspace\'s name that is too long for its tile is cut, and a scene whose hub names no workspace keeps "AGENTS"', () => {
  const model = M.create();
  session(model, 'one-0001', { space: 'A workspace with a remarkably long name indeed, longer than any tile is wide' });
  session(model, 'two-0002', { space: 'Another workspace whose name goes on and on, far past the edge of its tile', t: 5000 });
  const { view } = scene(model);
  assert.equal(view.tileLabels.length, 2);
  assert.ok(view.tileLabels.every(l => l.text.endsWith('…')), view.tileLabels.map(l => l.text).join(' | '));
  assert.ok(view.tileLabels[0].x + view.tileLabels[0].w <= view.tileLabels[1].x);
  const old = M.create();
  session(old, 'one-0001');                                   // as a hub of 0.1.0 sends it: no workspace name
  const before = scene(old);
  assert.deepEqual(before.view.tileLabels, []);
  assert.ok(before.filled().includes('AGENTS'));
});

test('the model: a session\'s title and workspace name come on its start or in session.info, and change nothing else', () => {
  const model = M.create(), b = base('one-0001');
  model.apply({ ...b, t: 1, ev: 'session.start', title: 'First title', space: 'Example Shop' });
  const agent = model.nodes.get('a:claude:one-0001');
  assert.equal(agent.title, 'First title');
  assert.equal(agent.space, 'Example Shop');
  model.apply({ ...b, t: 2, ev: 'wait.start', why: 'permission', tool: 'Bash' });
  assert.equal(agent.status, 'needs');
  model.takeChanges();
  model.apply({ ...b, t: 3, ev: 'session.info', grade: 'derived', src: 'sessions-file', title: 'Second title' });
  assert.equal(agent.title, 'Second title');
  assert.equal(agent.space, 'Example Shop', 'what an event does not name is left as it was');
  assert.equal(agent.status, 'needs', 'a name is not a state');
  assert.ok(model.takeChanges().ids.has(agent.id), 'the view hears of it');
  model.apply({ ...b, t: 4, ev: 'session.info', grade: 'derived', src: 'sessions-file', title: '' });
  assert.equal(agent.title, '', 'a title can go away');
  const copy = M.load(model.serialize()).nodes.get(agent.id);
  assert.equal(copy.space, 'Example Shop');
  for (const bad of [{ ev: 'session.info' }, { ev: 'session.info', title: 7 }, { ev: 'session.info', space: {} }, { ev: 'session.info', title: 'x'.repeat(M.TITLE_MAX + 1) }, { ev: 'session.start', title: ['a'] }])
    assert.throws(() => M.validate({ ...b, t: 5, ...bad }), /short text|nothing to say/, JSON.stringify(bad));
  // session.info for a session that has ended does not bring it back.
  model.apply({ ...b, t: 6, ev: 'session.end' });
  model.apply({ ...b, t: 7, ev: 'session.info', grade: 'derived', src: 'sessions-file', title: 'Late' });
  assert.equal(model.sessions.get('claude:one-0001').ended, true);
  // A subagent knows its provider, and a snapshot whose title is not a text is refused.
  const other = M.create();
  session(other, 'two-0002', { agent: 'grok' });
  assert.equal(other.nodes.get('s:grok:two-0002:sub1').kind, 'grok');
  const data = JSON.parse(other.serialize());
  data.state.nodes.$map.find(([, n]) => n.cls === 'agent')[1].title = { text: 'x' };
  assert.throws(() => M.load(JSON.stringify(data)), /wrong shape/);
});

test('the wheel zooms toward the pointer: the node under it stays under it, in a flat look and a deep one; with no pointer, round the middle', () => {
  for (const look of [require('../media/look-apiary.js'), require('../media/look-orbital.js'), NEXUS]) {
    const model = M.create();
    session(model, 'one-0001', { model: 'claude-opus-5-5' });
    session(model, 'two-0002', { model: 'gpt-6.2-astra', agent: 'codex', t: 5000 });
    const { view, frame } = scene(model, look);
    const at = id => view.hit.find(h => h.id === id);
    const far = view.hit.reduce((a, b) => (Math.hypot(b.x - 640, b.y - 360) > Math.hypot(a.x - 640, a.y - 360) ? b : a));
    const before = { x: far.x, y: far.y }, distance = view.camera.distance;
    view.zoomAt(Math.exp(-.4), before.x, before.y); frame();
    assert.ok(view.camera.distance < distance, look.id + ': it came nearer');
    const after = at(far.id);
    assert.ok(after && Math.hypot(after.x - before.x, after.y - before.y) < (look.space && look.space.camera && look.space.camera.flat ? .5 : 12), look.id + ': ' + far.id + ' moved from ' + JSON.stringify(before) + ' to ' + JSON.stringify(after && { x: after.x, y: after.y }));
    const target = view.camera.target.slice();
    view.zoomAt(Math.exp(.2)); frame();
    assert.deepEqual(view.camera.target, target, look.id + ': zoom without a pointer stays centred');
  }
});

/** A canvas recorder that counts every stroke, fill, gradient, text, rect, disc, and drawImage blit. */
function recordingCanvas() {
  const drawn = { texts: [], rects: [], discs: [], strokes: 0, fills: 0, gradients: 0, images: [], clears: 0 };
  const state = { globalAlpha: 1, fillStyle: '', strokeStyle: '', font: '', lineWidth: 1, textAlign: 'left', textBaseline: 'alphabetic' };
  const ctx = new Proxy(state, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'measureText') return text => ({ width: String(text).length * 6 });
      if (key === 'fillText') return (text, x, y) => { drawn.texts.push({ text, x, y, color: target.fillStyle, font: target.font, alpha: target.globalAlpha, how: 'fill' }); };
      if (key === 'strokeText') return (text, x, y) => { drawn.texts.push({ text, x, y, color: target.strokeStyle, font: target.font, alpha: target.globalAlpha, how: 'stroke' }); };
      if (key === 'fillRect') return (x, y, w, h) => { drawn.rects.push({ x, y, w, h, color: target.fillStyle, alpha: target.globalAlpha }); };
      if (key === 'clearRect') return () => { drawn.clears++; };
      if (key === 'arc') return (x, y, r) => { drawn.discs.push({ x, y, r, color: target.fillStyle, alpha: target.globalAlpha }); };
      if (key === 'stroke') return () => { drawn.strokes++; };
      if (key === 'fill') return () => { drawn.fills++; };
      if (key === 'drawImage') return (image, ...rest) => { drawn.images.push({ image, args: rest }); };
      if (key === 'getLineDash') return () => [];
      if (key === 'createRadialGradient' || key === 'createLinearGradient') return () => {
        drawn.gradients++;
        return { addColorStop() {} };
      };
      return () => {};
    },
    set(target, key, value) { target[key] = value; return true; }
  });
  return { canvas: { getContext: () => ctx, width: 0, height: 0 }, drawn };
}

function recordedScene(model, look) {
  const { canvas, drawn } = recordingCanvas(), queue = [];
  let clock = 0;
  const view = new E.View(canvas, { model, look, env: { raf: fn => queue.push(fn), setTimeout: fn => { queue.push(fn); return 1; }, now: () => (clock += 200) } });
  const reset = () => {
    drawn.texts.length = 0; drawn.rects.length = 0; drawn.discs.length = 0;
    drawn.strokes = 0; drawn.fills = 0; drawn.gradients = 0; drawn.images.length = 0; drawn.clears = 0;
  };
  const frame = () => { reset(); view.redraw.request('input'); while (queue.length) queue.shift()(); };
  view.setSize(1280, 720, 1);
  view.frame();
  frame();
  return { view, drawn, frame, reset };
}

test('backdrop cache hits on model-only updates, invalidates on camera/theme/resize changes, and handles OffscreenCanvas, <canvas>, and Node gracefully', () => {
  const makeLook = (bg = '#07111a', extra = {}) => Object.assign({}, LOOKS.nexus, {
    id: 'cached-floor',
    palette: Object.assign({}, LOOKS.nexus.palette, {
      bg,
      ground: { shape: 'round', at: [.5, .5], stops: [[0, '#123044'], [1, bg]] },
      decor: ['#246a88']
    }),
    backdrop: s => [{ lines: [[[s.bounds.min[0], 0, s.bounds.min[2]], [s.bounds.max[0], 0, s.bounds.max[2]]]], color: '#246a88', alpha: .5 }]
  }, extra);

  // 1. In Node without OffscreenCanvas or document: caching skips gracefully and paints directly.
  {
    const model = M.create();
    session(model, 'node-0001');
    const { view, drawn } = recordedScene(model, makeLook());
    assert.equal(view.backdropLayer, undefined);
    assert.equal(drawn.images.length, 0);
    assert.equal(drawn.gradients, 1);
    assert.ok(drawn.strokes > 0);
  }

  // 2. With OffscreenCanvas: cache hits on model/selection/hover updates and invalidates on camera, theme, and resize.
  const prevOffscreen = globalThis.OffscreenCanvas;
  const prevDocument = globalThis.document;
  try {
    const offCanvases = [];
    globalThis.OffscreenCanvas = class MockOffscreenCanvas {
      constructor(w, h) {
        const rec = recordingCanvas();
        this.width = w;
        this.height = h;
        this._ctx = rec.canvas.getContext('2d');
        this.drawn = rec.drawn;
        offCanvases.push(this);
      }
      getContext(type) { return type === '2d' ? this._ctx : null; }
      resetCounts() {
        this.drawn.texts.length = 0; this.drawn.rects.length = 0; this.drawn.discs.length = 0;
        this.drawn.strokes = 0; this.drawn.fills = 0; this.drawn.gradients = 0; this.drawn.clears = 0;
      }
    };

    for (const look of [makeLook(), require('../media/look-skyline.js')]) {
      offCanvases.length = 0;
      let backdropCalls = 0;
      const countedLook = Object.assign({}, look, {
        backdrop: s => { backdropCalls++; return look.backdrop.call(countedLook, s); }
      });
      const model = M.create();
      const agentId = session(model, 'cache-0001', { space: 'Cache Lab', title: 'Run cache tests' });
      const { view, drawn, frame, reset } = recordedScene(model, countedLook);
      assert.equal(offCanvases.length, 1, look.id + ': created one OffscreenCanvas');
      const off = offCanvases[0];
      const blits = () => drawn.images.filter(i => i.image === off);
      assert.equal(blits().length, 1, look.id + ': blits cached layer');
      assert.equal(drawn.gradients, 0, look.id + ': ground gradient runs offscreen, not on main ctx');
      assert.equal(backdropCalls, 1, look.id + ': backdrop invoked once');

      // Model-only updates (tool touch + status + selection + hover): cache HIT, 0 offscreen repaints!
      off.resetCounts();
      model.apply({ ...base('cache-0001'), t: 2000, ev: 'resource.touch', call: 'c1', kind: 'file', op: 'read', path: 'src/a.js' });
      model.apply({ ...base('cache-0001'), t: 2001, ev: 'wait.start', why: 'permission' });
      view.setSelected(agentId);
      view.hover = agentId;
      frame();
      assert.equal(off.drawn.gradients, 0, look.id + ': cache hit skips ground gradient');
      assert.equal(off.drawn.strokes, 0, look.id + ': cache hit skips backdrop strokes');
      assert.equal(blits().length, 1, look.id + ': cache hit blits once with drawImage');
      assert.equal(backdropCalls, 1, look.id + ': backdrop not re-asked on model/selection change');

      // Camera changes (yaw, pitch, zoom, panX, panY): each invalidates cleanly.
      for (const mutate of [
        () => { view.camera.yaw += 0.15; },
        () => { view.camera.pitch += 0.08; },
        () => { view.camera.distance *= 0.85; },
        () => { view.camera.target[0] += 45; },
        () => { view.camera.target[1] -= 20; }
      ]) {
        off.resetCounts();
        mutate();
        frame();
        assert.equal(off.drawn.gradients, 1, look.id + ': camera move invalidates ground');
        assert.ok(off.drawn.strokes >= 1, look.id + ': camera move invalidates backdrop');
        assert.equal(blits().length, 1);
      }

      // Theme/palette change invalidates cleanly.
      off.resetCounts();
      const rethemed = T.apply(countedLook, T.OWN['battle-neon']);
      rethemed.palette.ground = { shape: 'straight', stops: [[0, '#111122'], [1, '#050510']] };
      view.setLook(rethemed);
      frame();
      assert.equal(off.drawn.gradients, 1, look.id + ': theme change invalidates ground');
      assert.ok(off.drawn.strokes >= 1, look.id + ': theme change invalidates backdrop');

      // Resize and ratio change invalidate cleanly and resize OffscreenCanvas.
      off.resetCounts();
      view.setSize(900, 560, 1);
      frame();
      assert.equal(off.width, 900);
      assert.equal(off.height, 560);
      assert.equal(off.drawn.gradients, 1, look.id + ': resize invalidates ground');
      off.resetCounts();
      view.setSize(900, 560, 2);
      frame();
      assert.equal(off.width, 1800);
      assert.equal(off.height, 1120);
      assert.equal(off.drawn.gradients, 1, look.id + ': ratio change invalidates ground');
      reset();
    }

    // 3. Fallback to <canvas> when OffscreenCanvas is absent and document.createElement is available.
    globalThis.OffscreenCanvas = undefined;
    const domCanvases = [];
    globalThis.document = {
      createElement(tag) {
        assert.equal(tag, 'canvas');
        const rec = recordingCanvas();
        const el = { width: 0, height: 0, getContext: t => (t === '2d' ? rec.canvas.getContext('2d') : null), drawn: rec.drawn };
        domCanvases.push(el);
        return el;
      }
    };
    const model = M.create();
    session(model, 'dom-0001');
    const { view, drawn, frame } = recordedScene(model, makeLook());
    assert.equal(domCanvases.length, 1, '<canvas> fallback creates one backing canvas');
    const dom = domCanvases[0];
    assert.equal(drawn.images.filter(i => i.image === dom).length, 1);
    assert.equal(dom.drawn.gradients, 1);
    dom.drawn.gradients = 0; dom.drawn.strokes = 0;
    model.apply({ ...base('dom-0001'), t: 3000, ev: 'wait.start', why: 'permission' });
    frame();
    assert.equal(dom.drawn.gradients, 0, '<canvas> fallback hits cache on model update');
    assert.equal(dom.drawn.strokes, 0);
    assert.equal(drawn.images.filter(i => i.image === dom).length, 1);
    assert.ok(view.hit.length > 0);
  } finally {
    globalThis.OffscreenCanvas = prevOffscreen;
    globalThis.document = prevDocument;
  }
});

test('viewport frustum culling skips off-screen nodes, edges, and captions in floor and space layouts while preserving hit areas and visible nodes', () => {
  const L = require('../media/layout.js');
  const S = require('./fixtures/stream/streams.js');
  const standing = m => [...m.nodes.values()].filter(n => !n.folded);

  // 1. Floor layout: compare 1 off-screen node vs 10 off-screen nodes + open calls in the same column (col 5).
  const buildFloorModel = extraTools => {
    const m = M.create();
    session(m, 'vis-0', { agent: 'claude', model: 'claude-opus-5-5', title: 'Visible session' });
    // Columns 1..4 placeholders so session 'off-5' lands at column 5 (x = 1250), far off-screen when zoomed on col 0.
    for (let i = 1; i <= 4; i++) m.apply({ ...base('pad-' + i), t: 100 + i, ev: 'session.start', grade: 'exact' });
    m.apply({ ...base('off-5'), t: 500, ev: 'session.start', grade: 'exact', title: 'Offscreen session' });
    if (extraTools) {
      m.apply({ ...base('off-5'), t: 501, ev: 'turn.start', turn: 'p1' });
      m.apply({ ...base('off-5'), t: 502, ev: 'wait.start', why: 'permission' });
      m.apply({ ...base('off-5'), t: 503, ev: 'subagent.start', sub: 'sub-off', type: 'Explore' });
      for (let i = 0; i < 6; i++) {
        m.apply({ ...base('off-5'), t: 510 + i, ev: 'tool.start', call: 'c-off-' + i, tool: 'Tool' + i });
        m.apply({ ...base('off-5'), t: 520 + i, ev: 'resource.touch', call: 'c-off-' + i, kind: 'file', op: i % 2 ? 'write' : 'read', path: 'off/file' + i + '.js' });
      }
    }
    return m;
  };
  const mSmall = buildFloorModel(false), mLarge = buildFloorModel(true);
  const setupTightFloor = m => {
    const sc = recordedScene(m, LOOKS.nexus);
    sc.view.camera.yaw = 0; sc.view.camera.pitch = 0.2;
    sc.view.camera.target = [0, 250, 0]; sc.view.camera.distance = 600;
    sc.frame();
    return sc;
  };
  const aFloor = setupTightFloor(mSmall), bFloor = setupTightFloor(mLarge);
  assert.equal(bFloor.view.hit.length, aFloor.view.hit.length, 'off-screen nodes are excluded from hit testing too');
  assert.equal(bFloor.view.stats.nodes, standing(mLarge).length);
  assert.equal(bFloor.view.stats.links, mLarge.links.size);
  assert.ok(bFloor.view.stats.offscreen >= 12, 'offscreen nodes counted: ' + bFloor.view.stats.offscreen);
  assert.equal(bFloor.drawn.strokes, aFloor.drawn.strokes, 'off-screen nodes/edges add 0 strokes');
  assert.equal(bFloor.drawn.fills, aFloor.drawn.fills, 'off-screen nodes/edges add 0 fills');
  assert.equal(bFloor.drawn.texts.length, aFloor.drawn.texts.length, 'off-screen nodes add 0 captions');
  assert.equal(bFloor.drawn.rects.length, aFloor.drawn.rects.length, 'off-screen write nodes add 0 rects');
  assert.equal(bFloor.drawn.discs.length, aFloor.drawn.discs.length, 'off-screen badges/rings add 0 discs');
  assert.ok(aFloor.drawn.strokes > 10 && aFloor.drawn.texts.length >= 1, 'visible session draws normally');

  // 2. Margin boundary (CULL_MARGIN = 120): node inside 120px margin draws; outside 120px margin skips drawing.
  const marginModel = M.create();
  marginModel.apply({ ...base('m-0'), t: 1, ev: 'session.start', grade: 'exact' });
  const mSc = recordedScene(marginModel, LOOKS.nexus);
  mSc.view.camera.yaw = 0; mSc.view.camera.pitch = 0; mSc.view.camera.distance = 1280 * 1.28; // scale = 1280*1.28? height=720 -> lens=720*1.28, so distance=720*1.28 => scale = 1 px/world!
  mSc.view.camera.distance = 720 * 1.28;
  // Agent sits at [0, 510, 0] with radius ~20px. Target at [690, 530, 0] places agent center at x = 640 - 690 = -50 (offscreen, inside 120px margin!).
  mSc.view.camera.target = [690, 530, 0];
  mSc.frame();
  assert.equal(mSc.view.stats.offscreen, 1);
  const strokesInMargin = mSc.drawn.strokes;
  // Target at [820, 530, 0] places agent center at x = -180 (maxX ~ -160 < -120, outside margin!).
  mSc.view.camera.target = [820, 530, 0];
  mSc.view.setSelected('a:claude:m-0');
  mSc.frame();
  assert.equal(mSc.view.hit.length, 0, 'culled node is excluded from hit testing');
  assert.equal(mSc.view.selected, 'a:claude:m-0', 'culled node preserves selection');
  assert.ok(mSc.drawn.strokes < strokesInMargin, 'node inside 120px margin draws (' + strokesInMargin + '), beyond 120px skips (' + mSc.drawn.strokes + ')');

  // 3. Cross-viewport edge: an edge spanning from left off-screen to right off-screen still draws!
  const crossModel = M.create();
  crossModel.apply({ ...base('left'), t: 1, ev: 'session.start', grade: 'exact' });
  crossModel.apply({ ...base('left'), t: 5, ev: 'tool.start', call: 'c2', tool: 'Edit' });
  crossModel.apply({ ...base('left'), t: 6, ev: 'resource.touch', call: 'c2', kind: 'file', op: 'write', path: 'shared.js' });
  for (let i = 1; i <= 4; i++) crossModel.apply({ ...base('pad-' + i), t: 10 + i, ev: 'session.start', grade: 'exact' });
  crossModel.apply({ ...base('right'), t: 20, ev: 'session.start', grade: 'exact' });
  crossModel.apply({ ...base('right'), t: 21, ev: 'tool.start', call: 'c3', tool: 'Edit' });
  crossModel.apply({ ...base('right'), t: 22, ev: 'resource.touch', call: 'c3', kind: 'file', op: 'write', path: 'shared.js' });
  const crossSc = recordedScene(crossModel, LOOKS.nexus);
  crossSc.view.camera.yaw = 0; crossSc.view.camera.pitch = 0.2;
  // Target mid-row [625, 0, 0] at distance 600: col 0 (x~0) projects to x~-320 (< -120) and col 5 (x~1250) to x~1600 (> 1280+120).
  crossSc.view.camera.target = [625, 0, 0]; crossSc.view.camera.distance = 600;
  crossSc.frame();
  assert.equal(crossModel.arcs.size, 1);
  assert.equal(crossSc.view.drawnArcs.length, 1);
  assert.ok(crossSc.view.stats.offscreen >= 2, 'endpoints are off-screen');
  const strokesWithArc = crossSc.drawn.strokes;
  crossModel.arcs.clear();
  crossSc.frame();
  assert.ok(crossSc.drawn.strokes < strokesWithArc, 'cross-viewport clash arc drew when spanning screen');

  // 4. Custom space layout culling: off-screen nodes & routes skip draw calls while visible ones draw and preserve hits.
  const spaceLook = Object.assign({}, LOOKS.nexus, {
    id: 'cull-space',
    space: {
      id: 'cull-space',
      camera: { start: { yaw: 0, pitch: 0 }, flat: true, drag: 'pan', zoom: [100, 10000] },
      layout(input) {
        const places = new Map();
        for (const n of input.model.nodes.values()) {
          if (n.folded) continue;
          const x = n.col === 0 ? 0 : 4000;
          places.set(n.id, { at: [x, n.slot * 45, 0] });
        }
        return {
          places,
          box: { min: [-100, -50, -50], max: [4100, 400, 50] },
          route: (item, a, b) => [a.middle, [(a.middle[0] + b.middle[0]) / 2, a.middle[1] + 20, 0], b.middle]
        };
      }
    }
  });
  const spSmall = recordedScene(mSmall, spaceLook), spLarge = recordedScene(mLarge, spaceLook);
  for (const sc of [spSmall, spLarge]) {
    sc.view.camera.target = [0, 100, 0]; sc.view.camera.distance = 800;
    sc.frame();
  }
  assert.equal(spLarge.view.hit.length, spSmall.view.hit.length, 'space excludes off-screen nodes from hit testing too');
  assert.equal(spLarge.drawn.strokes, spSmall.drawn.strokes, 'space off-screen nodes/routes add 0 strokes');
  assert.equal(spLarge.drawn.fills, spSmall.drawn.fills, 'space off-screen nodes add 0 fills');
  assert.equal(spLarge.drawn.texts.length, spSmall.drawn.texts.length, 'space off-screen nodes add 0 captions');
  assert.ok(spSmall.drawn.strokes > 10, 'space visible nodes draw normally');

  // Also test real shipped space look (Skyline) with offscreen zoom/pan.
  const sky = recordedScene(mLarge, require('../media/look-skyline.js'));
  sky.view.camera.target = [0, 80, 0]; sky.view.camera.distance = 450;
  sky.frame();
  assert.ok(sky.view.hit.length > 0 && sky.view.hit.length < standing(mLarge).length, 'Skyline excludes off-screen nodes from hit testing');
  assert.ok(sky.view.stats.offscreen >= 10);

  // 5. Dense 12-session (~500-node) scene: panning so most columns are off-screen skips the majority of draw calls while keeping all hits.
  const dense = S.scene({ agents: 12, ms: 360000 }).model;
  const denseSc = recordedScene(dense, LOOKS.nexus);
  const fullStrokes = denseSc.drawn.strokes, fullFills = denseSc.drawn.fills;
  denseSc.view.camera.yaw = 0; denseSc.view.camera.pitch = 0;
  denseSc.view.camera.target = [-1150, 250, 0]; denseSc.view.camera.distance = 700;
  denseSc.frame();
  assert.ok(denseSc.view.hit.length > 0 && denseSc.view.hit.length < standing(dense).length * 0.4, '500-node scene excludes off-screen nodes from hit testing when culled');
  assert.ok(denseSc.view.stats.offscreen > 350, 'most of the 500 nodes are offscreen: ' + denseSc.view.stats.offscreen);
  assert.ok(denseSc.drawn.strokes < fullStrokes * 0.35, 'culling drops strokes from ' + fullStrokes + ' to ' + denseSc.drawn.strokes);
  assert.ok(denseSc.drawn.fills < fullFills * 0.35, 'culling drops fills from ' + fullFills + ' to ' + denseSc.drawn.fills);
});

/** A canvas recorder that captures every stroked path with its segments, color, alpha, width, and dash. */
function strokeScene(model, look = LOOKS.nexus) {
  const strokes = [], queue = [];
  const state = { globalAlpha: 1, fillStyle: '', strokeStyle: '', font: '', lineWidth: 1, dash: [] };
  let points = [], moves = 0, lines = 0, clock = 0;
  const ctx = new Proxy(state, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'measureText') return text => ({ width: String(text).length * 6 });
      if (key === 'beginPath') return () => { points = []; moves = 0; lines = 0; };
      if (key === 'moveTo') return (x, y) => { points.push([x, y]); moves++; };
      if (key === 'lineTo') return (x, y) => { points.push([x, y]); lines++; };
      if (key === 'setLineDash') return dash => { target.dash = dash; };
      if (key === 'getLineDash') return () => target.dash.slice();
      if (key === 'stroke') return () => {
        strokes.push({
          color: target.strokeStyle, alpha: target.globalAlpha, width: target.lineWidth,
          dash: target.dash.slice(), moves, lines, points: points.slice()
        });
      };
      if (key === 'createRadialGradient' || key === 'createLinearGradient') return () => ({ addColorStop() {} });
      return () => {};
    },
    set(target, key, value) { target[key] = value; return true; }
  });
  const canvas = { getContext: () => ctx, width: 0, height: 0 };
  const view = new E.View(canvas, { model, look, env: { raf: fn => queue.push(fn), setTimeout: fn => { queue.push(fn); return 1; }, now: () => (clock += 200) } });
  const frame = () => { strokes.length = 0; view.redraw.request('input'); while (queue.length) queue.shift()(); };
  view.setSize(1280, 720, 1);
  view.frame();
  frame();
  return { view, strokes, frame };
}

test('contextGauge unit rules: thresholds, invalid inputs, clamping, facts fallback, and palette token fallbacks', () => {
  const Nodes = require('../media/engine.js');
  const pal = LOOKS.nexus.palette;

  // Below 75%, invalid/missing inputs, non-agent nodes, and ended sessions yield null.
  for (const node of [
    null,
    { cls: 'subagent', status: 'working', context: 190000, contextMax: 200000 },
    { cls: 'tool', status: 'working', context: 190000, contextMax: 200000 },
    { cls: 'agent', status: 'done', context: 190000, contextMax: 200000 },
    { cls: 'agent', status: 'working' },
    { cls: 'agent', status: 'working', context: 150000 },
    { cls: 'agent', status: 'working', context: 150000, contextMax: 0 },
    { cls: 'agent', status: 'working', context: 150000, contextMax: -100 },
    { cls: 'agent', status: 'working', context: 150000, contextMax: NaN },
    { cls: 'agent', status: 'working', context: 150000, contextMax: Infinity },
    { cls: 'agent', status: 'working', context: 150000, contextMax: '200000' },
    { cls: 'agent', status: 'working', context: -1, contextMax: 200000 },
    { cls: 'agent', status: 'working', context: NaN, contextMax: 200000 },
    { cls: 'agent', status: 'working', context: 0, contextMax: 200000 },
    { cls: 'agent', status: 'working', context: 149999, contextMax: 200000 }
  ]) {
    assert.equal(Nodes.contextGauge(node, pal, 1.15), null, JSON.stringify(node));
  }

  // Warm tier: 75% to < 85% uses state.working.
  const warm75 = Nodes.contextGauge({ cls: 'agent', status: 'working', context: 150000, contextMax: 200000 }, pal, 1.15);
  assert.equal(warm75.urgent, false);
  assert.equal(warm75.color, pal.state.working);
  assert.equal(warm75.sweepRatio, 0.75);

  const warm84 = Nodes.contextGauge({ cls: 'agent', status: 'idle', facts: { context: 168000, contextMax: 200000 } }, pal, 1.15);
  assert.equal(warm84.urgent, false);
  assert.equal(warm84.color, pal.state.working);
  assert.equal(warm84.sweepRatio, 0.84);

  // Urgent tier: >= 85% uses state.needs, stronger alpha/width than warm, and clamps sweepRatio at 1.
  const urgent85 = Nodes.contextGauge({ cls: 'agent', status: 'needs', context: 170000, contextMax: 200000 }, pal, 1.15);
  assert.equal(urgent85.urgent, true);
  assert.equal(urgent85.color, pal.state.needs);
  assert.equal(urgent85.sweepRatio, 0.85);
  assert.ok(urgent85.alpha > warm84.alpha && urgent85.width > warm84.width);

  const over100 = Nodes.contextGauge({ cls: 'agent', status: 'working', context: 260000, contextMax: 200000 }, pal, 1.15);
  assert.equal(over100.urgent, true);
  assert.equal(over100.sweepRatio, 1);

  // Mock palettes omitting state tokens fall back cleanly without hardcoded warning colors.
  assert.equal(
    Nodes.contextGauge({ cls: 'agent', status: 'working', context: 180000, contextMax: 200000 }, { state: { working: '#11aa22', failed: '#cc3344' } }).color,
    '#cc3344'
  );
  assert.equal(
    Nodes.contextGauge({ cls: 'agent', status: 'working', context: 160000, contextMax: 200000 }, { accent: '#3388ff', state: {} }).color,
    '#3388ff'
  );
  assert.equal(
    Nodes.contextGauge({ cls: 'agent', status: 'working', context: 180000, contextMax: 200000 }, { ink: '#eeeeee' }).color,
    '#eeeeee'
  );
});

test('in-scene context gauge draws 0 clutter below 75 %, warm at 75-84 %, urgent >= 85 % clamped at 100 %, across looks/themes and respects culling', () => {
  const gaugeStrokes = (sc, color) => sc.strokes.filter(s => s.color === color && s.dash.length === 0 && s.moves === 1 && s.lines >= 12);
  const noLabelOverlaps = labels => {
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) {
        assert.equal(E.overlap(labels[i], labels[j]), false, 'labels must not overlap');
      }
    }
  };

  // 1. Compare baseline vs < 75% and invalid contextMax: identical draw calls (0 clutter).
  const baseModel = M.create();
  session(baseModel, 'ctx-base', { model: 'claude-opus-5-5', title: 'Context check' });
  const belowModel = M.create();
  const agentId = session(belowModel, 'ctx-base', { model: 'claude-opus-5-5', title: 'Context check' });
  belowModel.apply({ ...base('ctx-base'), t: 1010, ev: 'session.info', grade: 'derived', src: 'sessions-file', context: 149999, contextMax: 200000 });

  const baseSc = strokeScene(baseModel);
  const belowSc = strokeScene(belowModel);
  assert.deepEqual(belowSc.strokes, baseSc.strokes, '74.9995% draws 0 extra strokes');

  const agentNode = belowModel.nodes.get(agentId);
  agentNode.contextMax = 0;
  belowSc.frame();
  assert.deepEqual(belowSc.strokes, baseSc.strokes, 'contextMax <= 0 draws 0 extra strokes');
  delete agentNode.contextMax;
  belowSc.frame();
  assert.deepEqual(belowSc.strokes, baseSc.strokes, 'missing contextMax draws 0 extra strokes');

  // 2. Warm tier at 75% and 84% (uses state.working, sweeps proportionally, zero label overlaps).
  belowModel.apply({ ...base('ctx-base'), t: 1020, ev: 'session.info', grade: 'derived', src: 'sessions-file', context: 150000, contextMax: 200000 });
  belowSc.frame();
  const warm75 = gaugeStrokes(belowSc, LOOKS.nexus.palette.state.working);
  assert.equal(warm75.length, 1, 'exactly one warm arc at 75%');
  assert.equal(warm75[0].lines, 24);
  noLabelOverlaps(belowSc.view.labels);

  belowModel.apply({ ...base('ctx-base'), t: 1030, ev: 'session.info', grade: 'derived', src: 'sessions-file', context: 168000, contextMax: 200000 });
  belowSc.frame();
  const warm84 = gaugeStrokes(belowSc, LOOKS.nexus.palette.state.working);
  assert.equal(warm84.length, 1, 'exactly one warm arc at 84%');
  assert.equal(warm84[0].lines, 27);

  // 3. Urgent tier at 85%, 100%, and > 100% clamped cleanly (uses state.needs, stronger than warm).
  belowModel.apply({ ...base('ctx-base'), t: 1040, ev: 'session.info', grade: 'derived', src: 'sessions-file', context: 170000, contextMax: 200000 });
  belowSc.frame();
  assert.equal(gaugeStrokes(belowSc, LOOKS.nexus.palette.state.working).length, 0);
  const urgent85 = gaugeStrokes(belowSc, LOOKS.nexus.palette.state.needs);
  assert.equal(urgent85.length, 1, 'exactly one urgent arc at 85%');
  assert.equal(urgent85[0].lines, 27);
  assert.ok(urgent85[0].alpha > warm84[0].alpha && urgent85[0].width > warm84[0].width, 'urgent arc is stronger than warm arc');

  belowModel.apply({ ...base('ctx-base'), t: 1050, ev: 'session.info', grade: 'derived', src: 'sessions-file', context: 200000, contextMax: 200000 });
  belowSc.frame();
  const full100 = gaugeStrokes(belowSc, LOOKS.nexus.palette.state.needs);
  assert.equal(full100.length, 1);
  assert.equal(full100[0].lines, 32);
  assert.deepEqual(full100[0].points[0], full100[0].points[full100[0].points.length - 1], '100% ring closes cleanly');

  agentNode.context = 280000;
  belowSc.frame();
  const clampedOver = gaugeStrokes(belowSc, LOOKS.nexus.palette.state.needs);
  assert.deepEqual(clampedOver, full100, '> 100% clamps identically to 100%');

  // Ended session clears active context pressure arc.
  belowModel.apply({ ...base('ctx-base'), t: 1060, ev: 'session.end' });
  belowSc.frame();
  assert.equal(gaugeStrokes(belowSc, LOOKS.nexus.palette.state.needs).length, 0, 'ended session draws no context arc');

  // 4. Respects active look/theme palettes and renders non-degenerate 2D arcs across all 17 looks + themes.
  const allLooks = [
    LOOKS.glasshouse,
    T.apply(LOOKS.nexus, Object.assign({ id: 'battle-neon', page: {} }, T.OWN['battle-neon'])),
    ...require('../media/looks.js').ids().map(id => require('../media/look-' + id + '.js'))
  ];
  const offBaseline = M.create();
  session(offBaseline, 'ctx-theme', { model: 'claude-opus-5-5', title: 'Theme & space check' });
  const themedModel = M.create();
  session(themedModel, 'ctx-theme', { model: 'claude-opus-5-5', title: 'Theme & space check' });

  const newGaugeStrokes = (look, color) => {
    const baseKeys = new Set(strokeScene(offBaseline, look).strokes.map(s => JSON.stringify(s)));
    const sc = strokeScene(themedModel, look);
    noLabelOverlaps(sc.view.labels);
    return sc.strokes.filter(s => !baseKeys.has(JSON.stringify(s)) && s.color === color && s.dash.length === 0 && s.moves === 1 && s.lines >= 12);
  };

  themedModel.apply({ ...base('ctx-theme'), t: 2010, ev: 'session.info', grade: 'derived', src: 'sessions-file', context: 156000, contextMax: 200000 }); // 78%
  for (const look of allLooks) {
    const warm = newGaugeStrokes(look, look.palette.state.working);
    assert.equal(warm.length, 1, look.id + ': warm arc uses look palette state.working');
    const xs = warm[0].points.map(p => p[0]), ys = warm[0].points.map(p => p[1]);
    assert.ok(Math.max(...xs) - Math.min(...xs) > 4 && Math.max(...ys) - Math.min(...ys) > 2, look.id + ': warm arc has non-degenerate 2D span');
  }

  themedModel.apply({ ...base('ctx-theme'), t: 2020, ev: 'session.info', grade: 'derived', src: 'sessions-file', context: 184000, contextMax: 200000 }); // 92%
  for (const look of allLooks) {
    const urgent = newGaugeStrokes(look, look.palette.state.needs);
    assert.equal(urgent.length, 1, look.id + ': urgent arc uses look palette state.needs');
    const xs = urgent[0].points.map(p => p[0]), ys = urgent[0].points.map(p => p[1]);
    assert.ok(Math.max(...xs) - Math.min(...xs) > 4 && Math.max(...ys) - Math.min(...ys) > 2, look.id + ': urgent arc has non-degenerate 2D span');
  }

  // Live theme switch on the same View re-skins the gauge arc immediately.
  const liveSc = strokeScene(themedModel, LOOKS.nexus);
  assert.equal(gaugeStrokes(liveSc, LOOKS.nexus.palette.state.needs).length, 1);
  liveSc.view.setLook(LOOKS.glasshouse);
  liveSc.frame();
  assert.equal(gaugeStrokes(liveSc, LOOKS.glasshouse.palette.state.needs).length, 1);

  // 5. Off-screen high-context agent is skipped by viewport frustum culling.
  const offModel = M.create();
  offModel.apply({ ...base('vis'), t: 1, ev: 'session.start', grade: 'exact' });
  for (let i = 1; i <= 4; i++) offModel.apply({ ...base('pad-' + i), t: 10 + i, ev: 'session.start', grade: 'exact' });
  offModel.apply({ ...base('far'), t: 20, ev: 'session.start', grade: 'exact', context: 190000, contextMax: 200000 });
  const offSc = strokeScene(offModel);
  offSc.view.camera.yaw = 0; offSc.view.camera.pitch = 0.2;
  offSc.view.camera.target = [0, 250, 0]; offSc.view.camera.distance = 600;
  offSc.frame();
  assert.equal(gaugeStrokes(offSc, LOOKS.nexus.palette.state.needs).length, 0, 'culled off-screen high-context agent draws 0 gauge strokes');
});

test('resource differentiation: recency ordering, distinct file-type meshes within slot bounds, folder stripes/rails, and edit vs. read visuals', () => {
  const model = M.create(), b = base('diff-0001');
  model.apply({ ...b, t: 1000, ev: 'session.start' });
  model.apply({ ...b, t: 1001, ev: 'tool.start', call: 'c1', tool: 'Read', class: 'read' });
  model.apply({ ...b, t: 1002, ev: 'resource.touch', call: 'c1', kind: 'file', op: 'read', path: 'src/app.js' });
  model.apply({ ...b, t: 1003, ev: 'resource.touch', call: 'c1', kind: 'file', op: 'read', path: 'test/app.test.js' });
  model.apply({ ...b, t: 1004, ev: 'resource.touch', call: 'c1', kind: 'file', op: 'read', path: 'package.json' });
  model.apply({ ...b, t: 1005, ev: 'resource.touch', call: 'c1', kind: 'file', op: 'read', path: 'docs/README.md' });
  model.apply({ ...b, t: 1006, ev: 'resource.touch', call: 'c1', kind: 'file', op: 'read', path: 'src/style.css' });
  model.apply({ ...b, t: 1007, ev: 'resource.touch', call: 'c1', kind: 'file', op: 'read', path: 'assets/logo.png' });
  model.apply({ ...b, t: 1008, ev: 'resource.touch', call: 'c1', kind: 'dir', op: 'search', path: 'src/' });
  model.apply({ ...b, t: 1009, ev: 'tool.end', call: 'c1', ok: true });

  // Most recent touch stands at slot 0; re-touching an older file promotes it to slot 0 deterministically.
  const idOf = path => 'r:claude:diff-0001:file:' + path;
  assert.equal(model.nodes.get(idOf('src/')).slot, 0, 'newest resource starts at slot 0');
  model.apply({ ...b, t: 2000, ev: 'tool.start', call: 'c2', tool: 'Edit', class: 'edit' });
  model.apply({ ...b, t: 2001, ev: 'resource.touch', call: 'c2', kind: 'file', op: 'write', path: 'src/app.js' });
  model.apply({ ...b, t: 2002, ev: 'tool.end', call: 'c2', ok: true });
  assert.equal(model.nodes.get(idOf('src/app.js')).slot, 0, 'edited file promotes to slot 0');
  assert.equal(model.nodes.get(idOf('src/')).slot, 1, 'previous newest shifts to slot 1');
  assert.equal(M.load(model.serialize()).nodes.get(idOf('src/app.js')).slot, 0, 'recency slot survives snapshot');

  // All 7 file-type silhouettes are distinct and fit resource slot bounds (|x|,|z| <= 17, y in [0, 80]).
  const { view } = scene(model);
  const expectedTypes = [
    ['src/app.js', 'code', 'edit', 'src'],
    ['test/app.test.js', 'test', 'read', 'test'],
    ['package.json', 'config', 'read', '.'],
    ['docs/README.md', 'doc', 'read', 'docs'],
    ['src/style.css', 'style', 'read', 'src'],
    ['assets/logo.png', 'media', 'read', 'assets'],
    ['src/', 'dir', 'search', 'src']
  ];
  const shapesSeen = new Set();
  for (const [path, fileType, activity, folder] of expectedTypes) {
    const n = model.nodes.get(idOf(path)), v = view.visual(n);
    assert.equal(v.fileType, fileType, path + ' fileType');
    assert.equal(v.mesh, 'file.' + fileType, path + ' mesh');
    assert.equal(v.activity, activity, path + ' activity');
    assert.equal(v.color, E.FILE_ACTIVITY[activity].color, path + ' activity colour');
    assert.equal(v.folder, folder, path + ' folder');
    assert.ok(E.FOLDER_COLORS.includes(v.folderColor), path + ' folderColor');
    assert.equal(v.elevate, activity === 'edit' ? 5 : 0, path + ' edit elevation');
    const mesh = view.meshFor(v.mesh);
    assert.ok(mesh.vertices.length <= 120 && mesh.lines.length <= 120, fileType + ' complexity');
    const xs = mesh.vertices.map(p => p[0]), ys = mesh.vertices.map(p => p[1]), zs = mesh.vertices.map(p => p[2]);
    assert.ok(Math.min(...ys) >= 0 && Math.max(...ys) <= 80, fileType + ' height');
    assert.ok(Math.max(...xs.map(Math.abs), ...zs.map(Math.abs)) <= 17, fileType + ' radius');
    assert.ok(Math.abs(Math.min(...xs) + Math.max(...xs)) <= 12 && Math.abs(Math.min(...zs) + Math.max(...zs)) <= 12, fileType + ' centred');
    shapesSeen.add(JSON.stringify(mesh.vertices));
  }
  assert.equal(shapesSeen.size, 7, 'all 7 file types have distinct silhouettes');
  assert.equal(view.visual(model.nodes.get(idOf('src/app.js'))).folderColor, view.visual(model.nodes.get(idOf('src/style.css'))).folderColor, 'same folder shares folder colour');
  assert.match(view.detailOf(model.nodes.get(idOf('src/app.js'))), /src · edited \(1w, 1r\)/);

  // Sibling files in the same folder draw a folder-colored connecting rail on the resource floor.
  const railSc = strokeScene(model);
  const srcColor = E.folderColorOf('src');
  assert.ok(railSc.strokes.some(s => s.color === srcColor && s.dash.length === 2), 'folder connecting rail strokes sibling files in src');
});

test('camera zoomToNode and zoomOut glide smoothly across floors, flat spaces and widen domes, stop with 0 idle frames, and cancel on manual input', () => {
  const model = M.create();
  session(model, 'zoom-0001');
  const fileId = 'r:claude:zoom-0001:file:src/a.js';

  for (const look of [LOOKS.nexus, require('../media/look-apiary.js'), require('../media/look-paper-dark.js')]) {
    const { canvas } = fakeCanvas(), queue = [];
    let clock = 0;
    const view = new E.View(canvas, { model, look, env: { raf: fn => queue.push(fn), setTimeout: fn => { queue.push(fn); return 1; }, now: () => (clock += 100) } });
    view.setSize(1280, 720, 1);
    view.frame();
    while (queue.length) queue.shift()();

    const before = view.cameraPose();
    assert.equal(view.zoomToNode(fileId, { duration: 250 }), true, look.id + ': zoomToNode starts');
    assert.equal(view.inspected, fileId);
    let ticks = 0;
    while (queue.length && ticks < 20) { queue.shift()(); ticks++; }
    assert.equal(view.cameraAnim, null, look.id + ': animation finished');
    assert.equal(queue.length, 0, look.id + ': 0 idle frames after zoom-in');
    if (look.space?.camera?.wheel === 'widen') {
      assert.ok(view.camera.lens > (before.lens || 1), look.id + ': widen lens zoomed in');
    } else {
      assert.ok(view.camera.distance < before.distance, look.id + ': camera zoomed closer');
    }

    assert.equal(view.zoomOut({ duration: 200 }), true, look.id + ': zoomOut restores');
    while (queue.length && ticks < 40) { queue.shift()(); ticks++; }
    assert.equal(view.inspected, '');
    assert.equal(queue.length, 0, look.id + ': 0 idle frames after zoom-out');
    assert.ok(Math.abs(view.camera.distance - before.distance) < 1e-6, look.id + ': distance restored');
    assert.ok(Math.abs(view.camera.yaw - before.yaw) < 1e-6, look.id + ': yaw restored');

    // Manual camera input immediately cancels an in-flight zoom animation.
    view.zoomToNode(fileId, { duration: 400 });
    assert.ok(view.cameraAnim !== null);
    view.orbit(.15, 0);
    assert.equal(view.cameraAnim, null, look.id + ': manual orbit cancels zoom animation');
  }
});

test('Combo 1 (Active Front Row + Collapsible Folder Drawers): compacts large file lists, expands shelves cleanly, routes links/search, and fits both floors and custom spaces', () => {
  const Chips = require('../media/page-chips.js');
  const Nav = require('../media/nav.js');
  const model = M.create(), b = base('combo-0001');
  model.apply({ ...b, t: 1000, ev: 'session.start' });
  model.apply({ ...b, t: 1001, ev: 'tool.start', call: 'c1', tool: 'Edit', class: 'edit' });
  let t = 1010;
  // Touch 24 files across 4 folders (older first, newest last).
  const paths = [
    ...Array.from({ length: 6 }, (_, i) => ['docs/guide-' + i + '.md', 'read']),
    ...Array.from({ length: 6 }, (_, i) => ['test/unit-' + i + '.test.js', i === 0 ? 'write' : 'read']),
    ...Array.from({ length: 6 }, (_, i) => ['src/api/route-' + i + '.js', i < 2 ? 'write' : 'read']),
    ...Array.from({ length: 6 }, (_, i) => ['src/ui/view-' + i + '.tsx', 'write'])
  ];
  for (const [p, op] of paths) {
    model.apply({ ...b, t: t++, ev: 'resource.touch', call: 'c1', kind: 'file', op, path: p });
  }
  model.apply({ ...b, t: t++, ev: 'tool.end', call: 'c1', ok: true });
  // Open call touching an archived file routes cleanly to its collapsed drawer.
  model.apply({ ...b, t: t++, ev: 'tool.start', call: 'c-live', tool: 'Read', class: 'read' });
  model.apply({ ...b, t: t++, ev: 'resource.touch', call: 'c-live', kind: 'file', op: 'read', path: 'docs/guide-0.md' });

  // Small model (<= 8 files) is returned untouched.
  const small = M.create();
  session(small, 'small-0001');
  assert.strictEqual(Chips.groupFileDrawers(small, new Set()), small, 'small job stays flat');

  const grouped = Chips.groupFileDrawers(model, new Set());
  assert.notStrictEqual(grouped, model);
  assert.equal(model.standing().filter(n => n.cls === 'resource').length, 24, 'source model is never mutated');
  assert.equal(grouped.classCounts().resource, 24, 'classCounts keeps true file count without double-counting drawers');

  const standingRes = grouped.standing().filter(n => n.cls === 'resource');
  const hotFiles = standingRes.filter(n => n.file && n.slot < 6);
  const drawers = standingRes.filter(n => n.drawer);
  assert.equal(hotFiles.length, 6, '6 hottest files stand in the Active Front Row');
  assert.ok(hotFiles.some(n => n.label === 'docs/guide-0.md'), 'actively open file is promoted into Active Front Row');
  assert.equal(drawers.length, 3, 'remaining 3 multi-file archive folders collapse into 3 drawers: ' + drawers.map(d => d.label).join(', '));
  assert.equal(standingRes.length, 10, '24 sprawling files compacted into 10 standing nodes (6 hot + 1 src/ui singleton + 3 drawers)');

  // Collapsed files remain searchable via Ctrl+F (Nav.find) and visibleId routes to their drawer.
  const apiDrawer = drawers.find(d => d.folder === 'src/api');
  assert.ok(apiDrawer && apiDrawer.count === 6 && apiDrawer.editedCount === 2, 'src/api drawer aggregates counts and edits');
  const collapsedId = 'r:claude:combo-0001:file:src/api/route-0.js';
  assert.equal(grouped.visibleId(collapsedId), apiDrawer.id, 'collapsed file visibleId resolves to its folder drawer');
  const hits = Nav.find(grouped, 'route-0.js');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, collapsedId, 'Ctrl+F still finds collapsed files by name');

  // Drawer meshes fit resource slot bounds and render cleanly on both floors and custom spaces.
  for (const look of [LOOKS.nexus, require('../media/look-skyline.js')]) {
    const sc = scene(grouped, look);
    for (const key of ['file.drawer', 'file.drawer-open']) {
      const mesh = sc.view.meshFor(key);
      assert.ok(mesh.vertices.length <= 120 && mesh.lines.length <= 120, key + ' complexity');
      const xs = mesh.vertices.map(p => p[0]), ys = mesh.vertices.map(p => p[1]), zs = mesh.vertices.map(p => p[2]);
      assert.ok(Math.min(...ys) >= 0 && Math.max(...ys) <= 80 && Math.max(...xs.map(Math.abs), ...zs.map(Math.abs)) <= 17, key + ' bounds');
    }
    assert.ok(sc.view.hit.some(h => h.id === apiDrawer.id), look.id + ': collapsed drawer is pickable');
    assert.ok(!sc.view.hit.some(h => h.id === collapsedId), look.id + ': collapsed file is hidden');
  }

  // Opening a drawer fans its files out into a clean folder shelf without mutating drawer slots.
  const expanded = Chips.groupFileDrawers(model, new Set([apiDrawer.drawerKey]));
  const openDrawer = expanded.nodes.get(apiDrawer.id);
  assert.equal(openDrawer.drawerOpen, true);
  assert.equal(openDrawer.slot, apiDrawer.slot, 'drawer header stays in the same slot when expanded');
  const fanned = expanded.standing().filter(n => n.fromDrawerId === apiDrawer.id);
  assert.equal(fanned.length, 6, 'all 6 archived src/api files fan out into the shelf');
  const shelfSc = scene(expanded, LOOKS.nexus);
  assert.ok(shelfSc.view.hit.some(h => h.id === collapsedId), 'expanded file is pickable in 3D');
  assert.equal(shelfSc.drawn.rects.filter(r => r.w !== 1280 || r.h !== 720).length, 0, 'expanded shelf draws zero non-background fillRect plates');
});

test('visual acuity: lines thin cleanly with zoom and high-DPI ratio, glow fades when zoomed out, and resize tracks up to 3x DPR', () => {
  // Hairline and zoom-aware stroke sizing helpers.
  assert.ok(E.hairlineWidth(2) < E.hairlineWidth(1), '2x display allows a finer CSS hairline than 1x');
  assert.ok(E.hairlineWidth(3) < E.hairlineWidth(2), '3x display allows a finer CSS hairline than 2x');
  assert.ok(E.hairlineWidth(2) * 2 >= 1 && E.hairlineWidth(3) * 3 >= 1, 'HiDPI hairlines stay at least 1 physical pixel');
  assert.equal(E.zoomLineWidth(1.15, 1.2, 2), 1.15, 'zoomed in keeps the look lineWidth');
  assert.ok(E.zoomLineWidth(1.15, 0.25, 2) < 0.6, 'zoomed out thins edges on 2x displays');
  assert.ok(E.zoomLineWidth(1.15, 0.25, 3) < E.zoomLineWidth(1.15, 0.25, 2), '3x renders thinner zoomed-out CSS lines than 2x');
  assert.equal(E.glowStroke(0.55, 0.4), null, 'glow turns off when zoomed out to prevent color bleed');
  const nearGlow = E.glowStroke(1.15, 1.1);
  assert.ok(nearGlow && nearGlow.alpha > 0 && nearGlow.width > 1.15, 'glow remains present when zoomed in');

  // Rendered scene: zooming out thins mesh edge strokes and drops glow halos; higher DPR produces even finer lines.
  const model = M.create();
  session(model, 'acuity-0001', { model: 'claude-opus-5-5', title: 'Acuity check' });
  const sc = strokeScene(model, LOOKS.nexus);
  const agentColor = LOOKS.nexus.palette.provider.claude;
  const agentEdges = () => sc.strokes.filter(s => s.color === agentColor && s.alpha === 1 && s.lines >= 3);
  const agentGlows = () => sc.strokes.filter(s => s.color === agentColor && s.alpha > 0 && s.alpha < .2 && s.lines >= 3);

  sc.view.setSize(1280, 720, 2);
  sc.view.camera.distance = 650;
  sc.frame();
  const nearW = agentEdges()[0].width;
  assert.ok(sc.strokes.some(s => s.color === agentColor && s.lines === 12), 'zooming in reveals the octahedron wireframe');
  assert.ok(agentGlows().length >= 1, 'zoomed-in NEXUS agent keeps its edge glow');

  sc.view.camera.distance = 3600;
  sc.frame();
  const farW2x = agentEdges()[0].width;
  assert.ok(agentEdges().every(s => s.lines < 12), 'the distant solid has no back edges');
  assert.ok(farW2x < nearW * 0.6, 'zoomed-out agent edges thin sharply (' + farW2x + ' vs ' + nearW + ')');
  assert.equal(agentGlows().length, 0, 'zoomed-out NEXUS drops glow halos so colors do not bleed');

  sc.view.setSize(1280, 720, 3);
  sc.frame();
  const farW3x = agentEdges()[0].width;
  assert.ok(farW3x < farW2x, '3x HiDPI renders thinner zoomed-out lines than 2x (' + farW3x + ' vs ' + farW2x + ')');

  // resize() supports up to 3x native DPR instead of capping at 2x.
  const prevDpr = globalThis.devicePixelRatio;
  try {
    globalThis.devicePixelRatio = 2.5;
    sc.view.canvas.getBoundingClientRect = () => ({ width: 1000, height: 600 });
    sc.view.resize();
    assert.equal(sc.view.ratio, 2.5);
    assert.equal(sc.view.canvas.width, 2500);
    globalThis.devicePixelRatio = 4;
    sc.view.resize();
    assert.equal(sc.view.ratio, 3);
  } finally {
    if (prevDpr === undefined) delete globalThis.devicePixelRatio;
    else globalThis.devicePixelRatio = prevDpr;
  }
});
