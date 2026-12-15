/* Monitor 3D mock-up, the renderer: a look's space (LOOKS.md, "Spaces"). Where each node stands and what is drawn
 * between the nodes: asking a look's space, checking its whole answer and building what a frame projects; and the
 * camera's words, which say how a space's view moves.
 *
 * Split from engine.js, which puts the renderer together (MonitorEngine).
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const L = inNode ? require('./layout.js') : root.MonitorLayout;
  const M = inNode ? require('./model.js') : root.MonitorModel;
  const G = inNode ? require('./engine-geometry.js') : root.MonitorEngineGeometry;
  const B = inNode ? require('./engine-backdrop.js') : root.MonitorEngineBackdrop;
  const Nodes = inNode ? require('./engine-nodes.js') : root.MonitorEngineNodes;
  const { TAU, NO_DASH, CAMERA, SCENERY, EMPTY_BOX, FLOORS, MAX_GROWTH, arch, toolKind, fileTypeOf, lookMesh } = G;
  const { isPoint, unit } = B;
  const { ViewNodes } = Nodes;

  /* ---------- a look's space: where each node stands, and what is drawn between the nodes ----------
   * look.space = { id, layout(input), words, camera } (LOOKS.md, "Spaces", lists every member). A look without one
   * is drawn on the floors by `draw`, untouched. A look with one is asked through `askSpace`, and only there: when
   * the model, the look, the selection, Isolate or Separate changes, never for a frame, a turn of the camera or a
   * pointer. The answer is checked whole and kept as a build (world points in doubles); each frame only projects it.
   * A space that throws or says nonsense is refused as a whole: the look is then drawn on the floors, and
   * view.spaceInfo.error says why. A space is given no clock, and may not use Math.random.
   */
  const SPACE_ID = /^[a-z][a-z0-9-]{0,31}$/;
  const isVec = p => isPoint(p) && Math.abs(p[0]) <= 100000 && Math.abs(p[1]) <= 100000 && Math.abs(p[2]) <= 100000;
  const told = e => String(e && e.message || e);
  /** What is wrong with a look's space as it is written, or '' when it can be asked. */
  function spaceProblem(look) {
    const sp = look && look.space;
    if (!sp || typeof sp !== 'object') return 'space must be an object';
    if (typeof sp.id !== 'string' || !SPACE_ID.test(sp.id) || sp.id === FLOORS.id) return 'space.id must be a short name in lower case, and not "floors"';
    if (typeof sp.layout !== 'function') return 'space.layout must be a function';
    if (sp.camera !== undefined) {
      if (!sp.camera || typeof sp.camera !== 'object') return 'space.camera must be an object';
      const start = sp.camera.start;
      if (start !== undefined && !(start && Number.isFinite(start.yaw) && Number.isFinite(start.pitch) && Math.abs(start.pitch) <= Math.PI / 2)) return 'space.camera.start must be { yaw, pitch }, the pitch from -PI/2 to PI/2';
    }
    return '';
  }
  /** A look's space when it can be asked, else null. */
  const spaceOf = look => (look && look.space !== undefined && !spaceProblem(look) ? look.space : null);
  /** The id of the space a look is drawn in: its own, or 'floors'. Two looks with one id share a space. */
  const spaceId = look => { const sp = spaceOf(look); return sp ? sp.id : FLOORS.id; };

  /* ---------- the camera's words: how a space's view moves ----------
   * space.camera is plain data (LOOKS.md, "The camera's words"). `wordsOf` gives every word over its default, and a
   * word that is not as written takes its default: a space that says nothing has the floors' camera. The words are
   * read when the owner moves the view; reading them asks the space nothing.
   */
  const DRAGS = ['turn', 'roll', 'look', 'pan', 'ground', 'slide', 'none'];
  const WHEELS = ['zoom', 'fly', 'scroll', 'step', 'lean', 'widen'];
  const SELECTS = ['none', 'pivot', 'face', 'behind', 'aim', 'focus'];
  const isRange = (r, low) => Array.isArray(r) && r.length === 2 && Number.isFinite(r[0]) && Number.isFinite(r[1]) && r[0] >= low && r[0] <= r[1];
  const within = (value, range) => Math.max(range[0], Math.min(range[1], value));
  function wordsOf(space) {
    const c = space && space.camera && typeof space.camera === 'object' ? space.camera : {}, s = c.start, flat = c.flat === true;
    const one = (word, list) => (list.includes(word) ? word : list[0]);
    return {
      start: s && Number.isFinite(s.yaw) && Number.isFinite(s.pitch) && Math.abs(s.pitch) <= Math.PI / 2 ? { yaw: s.yaw, pitch: s.pitch } : { yaw: CAMERA.yaw, pitch: CAMERA.pitch },
      turn: c.turn === 'locked' || c.turn === 'quarter' ? c.turn : isRange(c.turn, -Infinity) ? c.turn.slice() : 'free',
      tilt: c.tilt === 'locked' || c.tilt === 'free' ? c.tilt : isRange(c.tilt, -Infinity) ? c.tilt.slice() : [-.1, 1.5],
      drag: one(c.drag, DRAGS), altDrag: DRAGS.includes(c.altDrag) ? c.altDrag : 'pan', wheel: one(c.wheel, WHEELS),
      zoom: isRange(c.zoom, flat ? 1 : 0) ? c.zoom.slice() : [260, 14000],      // a view with no perspective has no eye to stand at its target
      lens: isRange(c.lens, .001) ? c.lens.slice() : [.25, 4],
      flat, select: one(c.select, SELECTS)
    };
  }

  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const normal = v => { const d = Math.hypot(v[0], v[1], v[2]); return d > 0 ? [v[0] / d, v[1] / d, v[2] / d] : null; };
  /**
   * The three directions of a node that stands along `up`: its mesh's +y runs along `up`, its +z along `forward` made
   * square to `up` (world +Z when none is given, or where the given one runs along `up`; cross([1, 0, 0], up) where
   * +Z does too), and its +x along cross(up, forward). Always a turn, never a mirror: up +Y and forward +Z change nothing.
   */
  function basis(up, forward) {
    const U = normal(up || [0, 1, 0]) || [0, 1, 0];
    const square = v => { const d = v[0] * U[0] + v[1] * U[1] + v[2] * U[2]; return [v[0] - d * U[0], v[1] - d * U[1], v[2] - d * U[2]]; };
    const enough = v => Math.hypot(v[0], v[1], v[2]) >= .1;
    let F = isPoint(forward) ? square(forward) : [0, 0, 0];
    if (!enough(F)) F = square([0, 0, 1]);
    if (!enough(F)) F = cross([1, 0, 0], U);
    F = normal(F);
    return { right: cross(U, F), up: U, forward: F };
  }
  /** The screen's own directions in the world, from the camera alone: right, up, and into the screen (as `project` turns a point). */
  function faceBasis(camera) {
    const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw), cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
    return { r: [cy, 0, -sy], u: [sy * sp, cp, cy * sp], f: [sy * cp, -sp, cy * cp] };
  }
  /* A node's mesh key and its size: the same two expressions as View.visual, for a height asked without a view. */
  const meshKeyOf = n => (n.cls === 'stack' ? 'stack' : n.drawer ? (n.drawerOpen ? 'file.drawer-open' : 'file.drawer') : n.cls === 'resource' ? (n.kind === 'file' ? 'file.' + fileTypeOf(n) : 'resource.' + n.kind) : toolKind(n) ? 'tool.' + n.toolClass : n.cls);
  const sizeOf = n => (n.drawer ? 1 + Math.min(.45, Math.log2(1 + (n.count || 1)) * .12) : n.cls === 'resource' ? 1 + Math.min(MAX_GROWTH, Math.log2(1 + n.touches) * .16) : 1);

  /**
   * A space's scenery as flat arrays of doubles, cut to SCENERY's limits. Five kinds of item:
   *   { lines: [[p, p, ...], ...], color, alpha, width, dash }    polylines, ONE path and one stroke
   *   { fill: [[p, p, p, ...], ...], color, alpha }               closed polygons of 3 to 24 corners, ONE path and one fill; alpha at most .35
   *   { dots: [p, ...], color, alpha, size }                      discs of `size` px, ONE path
   *   { text: 'short', at: p, color, alpha, size, align }         one line, drawn where it falls
   *   { label: 'name', at: p, end: p, kind: 'name' | 'title', color }   placed as the floors' titles are: left out where it meets another
   * `items` counts the paths (lines, fill, dots). What is over a limit is not drawn and is counted in `over`; so is
   * whatever is not an item, and each point that is not three finite numbers (`over.bad`).
   */
  function compileScenery(items, pal, caption) {
    const ops = [], labels = [], count = { segments: 0, corners: 0, dots: 0, texts: 0, labels: 0, items: 0 }, over = {};
    const more = (key, n) => { if (n > 0) over[key] = (over[key] || 0) + n; };
    const room = () => { if (count.items < SCENERY.items) return true; more('items', 1); return false; };
    if (items !== undefined && !Array.isArray(items)) more('bad', 1);
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || typeof item !== 'object') { more('bad', 1); continue; }
      const color = typeof item.color === 'string' && item.color ? item.color : pal.line;
      if (Array.isArray(item.lines)) {
        if (!room()) continue;
        const xyz = [], runs = [];
        for (const line of item.lines) {
          const all = Array.isArray(line) ? line : [], points = all.filter(isVec);
          more('bad', all.length - points.length);
          if (points.length < 2) continue;
          const take = Math.min(points.length - 1, SCENERY.segments - count.segments);
          more('segments', points.length - 1 - take);
          if (take < 1) continue;
          for (let i = 0; i <= take; i++) xyz.push(points[i][0], points[i][1], points[i][2]);
          runs.push(take + 1); count.segments += take;
        }
        if (!runs.length) continue;
        count.items++;
        ops.push({ kind: 'lines', color, alpha: unit(item.alpha, .5), width: Number.isFinite(item.width) ? Math.max(.25, Math.min(6, item.width)) : 1,
          dash: Array.isArray(item.dash) && item.dash.every(Number.isFinite) ? item.dash.slice(0, 6) : NO_DASH, xyz: new Float64Array(xyz), runs });
      } else if (Array.isArray(item.fill)) {
        if (!room()) continue;
        const xyz = [], runs = [];
        for (const poly of item.fill) {
          if (!Array.isArray(poly) || poly.length < 3 || poly.length > 24 || !poly.every(isVec)) { more('bad', 1); continue; }
          if (count.corners + poly.length > SCENERY.corners) { more('corners', poly.length); continue; }
          for (const p of poly) xyz.push(p[0], p[1], p[2]);
          runs.push(poly.length); count.corners += poly.length;
        }
        if (!runs.length) continue;
        count.items++;
        ops.push({ kind: 'fill', color, alpha: Math.min(.35, unit(item.alpha, .08)), xyz: new Float64Array(xyz), runs });
      } else if (Array.isArray(item.dots)) {
        if (!room()) continue;
        const points = item.dots.filter(isVec), take = Math.min(points.length, SCENERY.dots - count.dots), xyz = [];
        more('bad', item.dots.length - points.length); more('dots', points.length - take);
        if (take < 1) continue;
        for (let i = 0; i < take; i++) xyz.push(points[i][0], points[i][1], points[i][2]);
        count.dots += take; count.items++;
        ops.push({ kind: 'dots', color, alpha: unit(item.alpha, .7), size: Number.isFinite(item.size) ? Math.max(.4, Math.min(6, item.size)) : 1.2, xyz: new Float64Array(xyz) });
      } else if (typeof item.text === 'string' && item.text && isVec(item.at)) {
        if (count.texts >= SCENERY.texts) { more('texts', 1); continue; }
        count.texts++;
        ops.push({ kind: 'text', color, alpha: unit(item.alpha, .7), text: item.text.slice(0, 48), at: item.at.slice(), size: Number.isFinite(item.size) ? Math.max(6, Math.min(48, item.size)) : 10,
          align: item.align === 'center' || item.align === 'right' ? item.align : 'left' });
      } else if (typeof item.label === 'string' && item.label && isVec(item.at)) {
        if (count.labels >= SCENERY.labels) { more('labels', 1); continue; }
        if (item.end !== undefined && !isVec(item.end)) { more('bad', 1); continue; }
        count.labels++;
        const name = item.kind !== 'title';
        // A name passes through the look's caption here, when the space is asked: a frame runs nothing of the look's.
        labels.push({ kind: name ? 'name' : 'title', text: String(name && caption ? caption(item.label) : item.label), at: item.at.slice(), end: item.end ? item.end.slice() : null,
          color: name ? pal.caption : typeof item.color === 'string' && item.color ? item.color : pal.muted });
      } else more('bad', 1);
    }
    return { ops, labels, count, over };
  }

  /** Helpers for a space's layout. All pure: points in, points out. */
  const spaceKit = {
    /** The box round `points`, `pad` wider on every side. */
    box(points, pad) {
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity], by = pad || 0;
      for (const p of points) for (let i = 0; i < 3; i++) { if (p[i] < min[i]) min[i] = p[i]; if (p[i] > max[i]) max[i] = p[i]; }
      return { min: min.map(v => v - by), max: max.map(v => v + by) };
    },
    /** A closed ring round `center`, square to `up` (world +Y when absent). One polyline of segments + 1 points. */
    circle(center, radius, segments, up) {
      const n = Math.max(3, Math.min(96, Math.round(segments || 48))), B = basis(up || [0, 1, 0]), out = [];
      for (let i = 0; i <= n; i++) {
        const a = (i % n) / n * TAU, x = Math.cos(a) * radius, z = Math.sin(a) * radius;
        out.push([0, 1, 2].map(j => center[j] + x * B.right[j] + z * B.forward[j]));
      }
      return out;
    },
    /** An arch from a to b, lifted along `up` (world +Y when absent): its control point is the middle, `lift` along up. steps + 1 points. */
    archAlong(a, b, lift, up, steps) {
      const U = normal(up || [0, 1, 0]) || [0, 1, 0], n = Math.max(2, Math.min(63, Math.round(steps || 14))), out = [];
      const mid = [0, 1, 2].map(i => (a[i] + b[i]) / 2 + (lift || 0) * U[i]);
      for (let s = 0; s <= n; s++) { const t = s / n; out.push([0, 1, 2].map(i => (1 - t) * (1 - t) * a[i] + 2 * (1 - t) * t * mid[i] + t * t * b[i])); }
      return out;
    },
    /** A right-angled route from a to b: along each axis in turn, in `order` ('xz': x, then z, then what is left). Corners that fall on one spot are left out. */
    elbow(a, b, order) {
      const axes = [], out = [a.slice()], at = a.slice();
      for (const ch of String(order || 'xz') + 'xyz') { const i = 'xyz'.indexOf(ch); if (i >= 0 && !axes.includes(i)) axes.push(i); }
      for (const i of axes) { if (at[i] === b[i]) continue; at[i] = b[i]; out.push(at.slice()); }
      if (out.length < 2) out.push(b.slice());
      return out;
    }
  };

  /**
   * The standing nodes by session, in column order, each session's by class in the model's own order; and the dock's.
   * A stack is matched to its session by its column (it has no owner), so a column whose session has gone can still
   * hold one: its group has key ''. Every standing node is in exactly one group's `all`, or in `servers`.
   */
  function groups(model) {
    const by = new Map(), servers = [];
    for (const n of model.nodes.values()) {
      if (n.folded) continue;
      if (n.col === L.DOCK) { servers.push(n); continue; }
      let g = by.get(n.col);
      if (!g) {
        const key = model.columns[n.col] || '', s = key ? model.sessions.get(key) : null, a = s ? model.nodes.get(s.agentId) : null;
        g = { col: n.col, key, kind: s ? s.kind : '', ws: a && typeof a.ws === 'string' ? a.ws : '', space: a && typeof a.space === 'string' ? a.space.trim() : '',
          agent: null, subagents: [], tools: [], resources: [], stacks: [], all: [] };
        by.set(n.col, g);
      }
      g.all.push(n);
      if (n.cls === 'agent') g.agent = n; else if (n.cls === 'subagent') g.subagents.push(n); else if (n.cls === 'tool') g.tools.push(n);
      else if (n.cls === 'resource') g.resources.push(n); else if (n.cls === 'stack') g.stacks.push(n);
    }
    return { sessions: [...by.values()].sort((a, b) => a.col - b.col), servers };
  }

  /**
   * Ask a look's space where everything stands, check the whole answer, and build what a frame projects.
   * `input` = { selected, isolated, separated }. Returns { S, error }: S is the build, or null with the reason in
   * `error` ('<space id>: <reason>') when the space cannot be asked, throws, or says nonsense. This is the only place
   * a space is called, and it reads no clock: the view times it from outside.
   */
  function askSpace(look, model, input, view) {
    const sp = look && look.space, name = sp && typeof sp === 'object' && typeof sp.id === 'string' && sp.id ? sp.id : 'space';
    const refuse = why => ({ S: null, error: name + ': ' + why });
    const problem = spaceProblem(look);
    if (problem) return refuse(problem);
    input = input || {};
    const pal = look.palette, own = new Map();
    const meshOf = key => {
      if (view) return view.meshFor(key);
      let mesh = own.get(key);
      if (!mesh) { mesh = lookMesh(look, key); mesh.height = Math.max(...mesh.vertices.map(v => v[1])); own.set(key, mesh); }
      return mesh;
    };
    const selected = typeof input.selected === 'string' ? input.selected : '', isolated = Number.isInteger(input.isolated) ? input.isolated : null, separated = input.separated === true;
    // Authored looks place their first eight slots. Continue full groups in rows beside that layout.
    const extra = [...model.nodes.values()].filter(n => (n.slot >= L.SLOTS || n.col >= 12) && !n.folded);
    const base = extra.length ? Object.create(model) : model;
    if (extra.length) {
      base.nodes = new Map(model.nodes);
      base.columns = model.columns.slice(0, 12);
      base.sessions = new Map([...model.sessions].filter(([, s]) => s.col < 12));
      for (const n of extra) base.nodes.delete(n.id);
      // The cells as the space sees them: only the first twelve columns' and the dock's, and no slot that names a node left out.
      base.cells = new Map();
      for (const [key, cell] of model.cells) if (cell.col < 12) base.cells.set(key, Object.assign({}, cell, { slots: cell.slots.map(id => (id != null && base.nodes.has(id) ? id : null)) }));
    }
    let out;
    try {
      out = sp.layout(Object.freeze({ model: base, selected: base.nodes.has(selected) ? selected : '', isolated, separated, palette: pal,
        heightOf(id) { const n = model.nodes.get(id); return n ? meshOf(meshKeyOf(n)).height * sizeOf(n) : 0; } }));
      if (extra.length) extendGroups(out, model, extra, isolated, selected, wordsOf(sp));
    } catch (e) { return refuse('layout throws: ' + told(e)); }
    try { return { S: buildSpace(sp, out, look, model, { selected, isolated, separated }, view, meshOf), error: '' }; }
    catch (e) { return refuse(e && e.refused ? e.refused : 'its answer cannot be drawn: ' + told(e)); }
  }
  // Continue each authored array at its own slots. Orient the extra rows in the
  // look's initial screen plane, including looks viewed from inside a sphere.
  function extendGroups(out, model, extra, isolated, selected, camera) {
    if (!out || !(out.places instanceof Map)) return;
    const yaw = out.view?.yaw ?? camera.start.yaw, pitch = out.view?.pitch ?? camera.start.pitch;
    const { r: right, u: up } = faceBasis({ yaw, pitch });
    const occupied = [...out.places.values()].map(p => p?.at).filter(isVec);
    const original = [...out.places];
    const cells = new Map();
    for (const [id, place] of original) {
      const n = model.nodes.get(id);
      if (!n || !isVec(place?.at)) continue;
      const key = n.col + '|' + n.floor;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(place);
    }
    const fallbackAt = isVec(out.center) ? out.center : [0, 0, 0];
    const counts = new Map(), fit = [];
    for (const n of extra) {
      if (isolated !== null && n.col !== isolated && n.col !== L.DOCK) continue;
      const key = n.col + '|' + n.floor;
      const anchors = cells.get(key) || cells.get((n.col % 12) + '|' + n.floor) || [];
      const index = counts.get(key) || 0;
      counts.set(key, index + 1);
      const anchor = anchors[index % anchors.length] || { at: fallbackAt };
      let row = 1 + Math.floor(index / Math.max(1, anchors.length));
      const col = Math.floor(Math.max(0, n.col) / 12);
      let at;
      do {
        at = anchor.at.map((v, i) => v + 42 * (row * up[i] + col * right[i]));
        row++;
      } while (occupied.some(p => Math.abs(at[0] - p[0]) < 24 && Math.abs(at[1] - p[1]) < 24 && Math.abs(at[2] - p[2]) < 24));
      occupied.push(at);
      out.places.set(n.id, { ...anchor, at });
      fit.push(at);
      if (selected === n.id) {
        if (camera.wheel === 'widen') {
          const eye = isVec(out.view?.target) ? out.view.target : [0, 0, 0];
          const dx = at[0] - eye[0], dy = at[1] - eye[1], dz = at[2] - eye[2], horiz = Math.hypot(dx, dz);
          if (horiz > 1e-6 || Math.abs(dy) > 1e-6) out.focus = { yaw: Math.atan2(dx, dz), pitch: -Math.atan2(dy, horiz) };
        } else {
          out.focus = { target: at };
        }
      }
    }
    if (!fit.length) return;
    if (out.box && (!isVec(out.box.min) || !isVec(out.box.max))) return;
    const box = spaceKit.box(fit, 35);
    if (out.box) out.box = spaceKit.box([out.box.min, out.box.max, box.min, box.max]);
    if (out.fit && out.fit.length <= 510) out.fit = [...out.fit, box.min, box.max];
    const route = out.route;
    if (route) {
      const added = new Set(extra.map(n => n.id));
      out.route = (item, a, b) => added.has(a.id) || added.has(b.id) ? null : route(item, a, b);
    }
  }
  /** The checks and the build of askSpace. Throws { refused: why } for an answer that is not as LOOKS.md says. */
  function buildSpace(sp, out, look, model, input, view, meshOf) {
    const no = why => { throw { refused: why }; };
    const pal = look.palette, isolated = input.isolated;
    if (!out || typeof out !== 'object') no('layout did not return an object');
    if (!(out.places instanceof Map)) no('places is not a Map');
    if (out.route != null && typeof out.route !== 'function') no('route is not a function');
    // What a node looks like is the view's to say; without a view (a test, a tool) the same three methods are borrowed (engine-nodes.js).
    const eye = view || { look, model, providerOf: ViewNodes.prototype.providerOf, colorOf: ViewNodes.prototype.colorOf, visual: ViewNodes.prototype.visual };
    const nodes = new Map(), low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    const grow = p => { for (let i = 0; i < 3; i++) { if (p[i] < low[i]) low[i] = p[i]; if (p[i] > high[i]) high[i] = p[i]; } };
    let missing = 0, first = '', faces = false;
    for (const n of model.nodes.values()) {
      if (n.folded) continue;
      const place = out.places.get(n.id);
      if (place === undefined) {
        if (isolated === null || n.col === isolated || n.col === L.DOCK) { missing++; if (!first) first = n.id; }
        continue;
      }
      if (!place || typeof place !== 'object') no('the place of ' + n.id + ' is not an object');
      if (!isVec(place.at)) no('the place of ' + n.id + ': at is not three finite numbers within 100000');
      const face = place.face === undefined || place.face === false ? false : place.face;
      if (face !== false && face !== true && face !== 'lie') no('the place of ' + n.id + ': face must be true or "lie"');
      if (face && (place.up !== undefined || place.forward !== undefined)) no('the place of ' + n.id + ': face excludes up and forward');
      if (place.up !== undefined && (!isPoint(place.up) || !normal(place.up))) no('the place of ' + n.id + ': up is not three finite numbers, or is zero');
      if (place.forward !== undefined && !isPoint(place.forward)) no('the place of ' + n.id + ': forward is not three finite numbers');
      if (place.side !== undefined && place.side !== -1 && place.side !== 0 && place.side !== 1) no('the place of ' + n.id + ': side must be -1, 0 or 1');
      const v = eye.visual(n), mesh = meshOf(v.mesh), k = v.size, at = place.at.slice(), H = mesh.height;
      // side: where the caption tries first. The default is the floors' own (an agent below, any other by its slot's third).
      const rec = { n, v, mesh, k, at, basis: null, face, side: place.side !== undefined ? place.side : n.cls === 'agent' ? 0 : n.slot % 3 - 1, verts: null, mid: null, top: null, ports: null };
      if (face) {
        // A mark that faces the viewer has its corners only in a frame: here it has its middle, and a box that holds it however it is turned.
        faces = true; rec.mid = at; rec.top = [at[0], at[1] + H * k / 2, at[2]];
        const reach = H * k / 2 + 31 * k;
        grow([at[0] - reach, at[1] - reach, at[2] - reach]); grow([at[0] + reach, at[1] + reach, at[2] + reach]);
      } else if (place.up === undefined && place.forward === undefined) {
        // No way up is said: the floors' own arithmetic, number for number (draw, step 2).
        rec.verts = mesh.vertices.map(q => [at[0] + q[0] * k, at[1] + q[1] * k, at[2] + q[2] * k]);
        rec.mid = [at[0], at[1] + H * k / 2, at[2]]; rec.top = [at[0], at[1] + H * k, at[2]];
        if (n.cls === 'mcp') {
          rec.ports = [];
          for (let i = 0; i < M.PORT_CAP; i++) {
            const a = -Math.PI / 2 + i / M.PORT_CAP * TAU, y = at[1] + H / 2;
            rec.ports.push([[at[0] + Math.cos(a) * 19, y, at[2] + Math.sin(a) * 19], [at[0] + Math.cos(a) * 28, y, at[2] + Math.sin(a) * 28]]);
          }
        }
      } else {
        const B = rec.basis = basis(place.up, place.forward), R = B.right, U = B.up, F = B.forward;
        rec.verts = mesh.vertices.map(q => [at[0] + k * (q[0] * R[0] + q[1] * U[0] + q[2] * F[0]), at[1] + k * (q[0] * R[1] + q[1] * U[1] + q[2] * F[1]), at[2] + k * (q[0] * R[2] + q[1] * U[2] + q[2] * F[2])]);
        rec.mid = [at[0] + U[0] * H * k / 2, at[1] + U[1] * H * k / 2, at[2] + U[2] * H * k / 2];
        rec.top = [at[0] + U[0] * H * k, at[1] + U[1] * H * k, at[2] + U[2] * H * k];
        if (n.cls === 'mcp') {
          rec.ports = [];
          const c = [at[0] + U[0] * H / 2, at[1] + U[1] * H / 2, at[2] + U[2] * H / 2];
          for (let i = 0; i < M.PORT_CAP; i++) {
            const a = -Math.PI / 2 + i / M.PORT_CAP * TAU, x = Math.cos(a), z = Math.sin(a);
            rec.ports.push([19, 28].map(r => [c[0] + r * (x * R[0] + z * F[0]), c[1] + r * (x * R[1] + z * F[1]), c[2] + r * (x * R[2] + z * F[2])]));
          }
        }
      }
      if (rec.verts) for (const p of rec.verts) grow(p);
      nodes.set(n.id, rec);
    }
    if (missing) no(first + ' has no place' + (missing > 1 ? ', nor have ' + (missing - 1) + ' more' : ''));

    const isBox = b => b && typeof b === 'object' && isVec(b.min) && isVec(b.max) && b.min.every((v, i) => v <= b.max[i]);
    if (out.box !== undefined && !isBox(out.box)) no('box must be { min, max }, finite, min at most max on each axis');
    const box = out.box !== undefined ? { min: out.box.min.slice(), max: out.box.max.slice() } : nodes.size ? { min: low, max: high } : { min: EMPTY_BOX.min.slice(), max: EMPTY_BOX.max.slice() };
    if (out.fit !== undefined && !(Array.isArray(out.fit) && out.fit.length >= 1 && out.fit.length <= 512 && out.fit.every(isVec))) no('fit must be 1 to 512 finite points');
    if (out.center !== undefined && !isVec(out.center)) no('center is not three finite numbers');
    for (const key of ['near', 'lit']) if (out[key] !== undefined && !(Array.isArray(out[key]) && out[key].every(id => typeof id === 'string'))) no(key + ' is not a list of ids');
    const anchors = {};
    if (out.anchors !== undefined) {
      const keys = out.anchors && typeof out.anchors === 'object' && !Array.isArray(out.anchors) ? Object.keys(out.anchors) : null;
      if (!keys || keys.length > 16 || !keys.every(key => isVec(out.anchors[key]))) no('anchors must be an object of at most 16 finite points');
      for (const key of keys) anchors[key] = out.anchors[key].slice();
    }
    // What the camera's words act on: the line the view moves along, the pose the fit takes, the pose the owner's
    // selection takes, and how far the wheel leans in. All are checked here, when the space is asked.
    let axis;
    if (out.axis !== undefined) {
      const a = out.axis, dir = a && isPoint(a.dir) ? normal(a.dir) : null;
      if (!a || typeof a !== 'object' || !isVec(a.origin) || !dir || !Number.isFinite(a.min) || !Number.isFinite(a.max) || a.min > a.max || !(Number.isFinite(a.step) && a.step > 0)
        || (a.stops !== undefined && !(Array.isArray(a.stops) && a.stops.every(s => Number.isFinite(s) && s >= a.min && s <= a.max)))
        || (a.distance !== undefined && !(Number.isFinite(a.distance) && a.distance >= 0))) no('axis must be { origin, dir, min, max, step, stops, distance }');
      axis = { origin: a.origin.slice(), dir, min: a.min, max: a.max, step: a.step, stops: a.stops ? a.stops.slice().sort((x, y) => x - y) : undefined, distance: a.distance };
    }
    const poseOf = key => {
      const p = out[key];
      if (p === undefined) return undefined;
      if (!p || typeof p !== 'object' || (p.target !== undefined && !isVec(p.target)) || (p.distance !== undefined && !(Number.isFinite(p.distance) && p.distance >= 0))
        || (p.yaw !== undefined && !Number.isFinite(p.yaw)) || (p.pitch !== undefined && !Number.isFinite(p.pitch))) no(key + ' must be { target, distance, yaw, pitch }');
      const pose = {};
      for (const field of ['yaw', 'pitch', 'distance']) if (p[field] !== undefined) pose[field] = p[field];
      if (p.target !== undefined) pose.target = p.target.slice();
      return pose;
    };
    const pose = poseOf('view'), focus = poseOf('focus');
    if (out.lean !== undefined && !(Number.isFinite(out.lean) && out.lean >= 0)) no('lean must be a distance, 0 or more');

    const scenery = compileScenery(out.scenery, pal, text => look.caption(text));
    const scene = { bounds: box, anchors }, chosen = model.nodes.get(input.selected), col = chosen && chosen.col !== L.DOCK ? chosen.col : null;
    // Read first: what the space says, else the floors' own rule: the placed nodes of the selected node's column, unless that is the dock.
    const near = new Set(out.near !== undefined ? out.near : col === null ? [] : [...nodes.values()].filter(rec => rec.n.col === col).map(rec => rec.n.id));
    const S = {
      id: sp.id, nodes, faces, box, fit: out.fit ? out.fit.map(p => p.slice()) : null,
      ops: scenery.ops, labels: scenery.labels, count: scenery.count, over: scenery.over,
      anchors, scene, sceneJSON: JSON.stringify(scene),
      near, lit: new Set((out.lit || []).slice(0, 200)),
      center: out.center ? out.center.slice() : [0, 1, 2].map(i => (box.min[i] + box.max[i]) / 2),
      axis, view: pose, focus, lean: out.lean || 0, words: sp.words && typeof sp.words === 'object' ? sp.words : {}, camera: wordsOf(sp), routeErrors: 0
    };

    /* A call's line and a clash's arc. The space is asked once for each, when it is first drawn, and its answer is kept with the build. */
    const memo = new Map(), U0 = [0, 1, 0];
    const tipOf = (rec, item) => {
      if (item.kind !== 'mcp' || rec.n.cls !== 'mcp' || !rec.ports) return null;
      const index = [...rec.n.ports.keys()].indexOf(item.port);
      return index < 0 || index >= M.PORT_CAP ? null : rec.ports[index][1];
    };
    const endOf = (rec, port) => ({ id: rec.n.id, node: rec.n, at: rec.at.slice(), up: (rec.basis ? rec.basis.up : U0).slice(), middle: rec.mid.slice(), top: rec.top.slice(), port: port ? port.slice() : null });
    /** The space's own route for `item` between two placed nodes as { points, weight }, or null when the default line is to be drawn. */
    S.routeFor = (item, a, b) => {
      if (typeof out.route !== 'function') return null;
      const key = (item.kind === 'clash' ? 'c|' : 'l|') + item.id;
      if (memo.has(key)) return memo.get(key);
      let got = null;
      try {
        const r = out.route(item, endOf(a, null), endOf(b, tipOf(b, item)));
        if (r != null) {
          const points = Array.isArray(r) ? r : r && r.points;
          if (Array.isArray(points) && points.length >= 2 && points.length <= 64 && points.every(isVec)) got = { points: points.map(p => p.slice()), weight: Number.isFinite(r.weight) ? Math.max(1, Math.min(3, r.weight)) : 1 };
          else S.routeErrors++;
        }
      } catch (e) { S.routeErrors++; }
      memo.set(key, got);
      return got;
    };
    /** The polyline drawn for `item` (a model link, or { kind: 'clash', id, a, b }): the space's, else the default's points; null when an end is not placed. */
    S.routeOf = item => {
      const clash = item.kind === 'clash', a = nodes.get(model.visibleId(clash ? item.a : item.from)), b = nodes.get(model.visibleId(clash ? item.b : item.to));
      if (!a || !b || a === b) return null;
      const own = S.routeFor(item, a, b);
      if (own) return own.points;
      const to = clash ? b.mid : tipOf(b, item) || b.mid, lift = clash ? 58 : item.kind === 'mcp' ? 46 : 0, points = [];
      if (!lift) return [a.mid.slice(), to.slice()];
      for (let i = 0; i <= 14; i++) points.push(arch(a.mid, to, i / 14, lift));
      return points;
    };
    return S;
  }

  const api = { spaceOf, spaceId, within, wordsOf, normal, basis, faceBasis, compileScenery, spaceKit, groups, askSpace };
  if (inNode) module.exports = api; else root.MonitorEngineSpace = api;
})(typeof window === 'undefined' ? globalThis : window);
