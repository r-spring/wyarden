/* Monitor 3D mock-up: the renderer, shared by every look.
 *
 * Adapted from the Entridir repository (GPL v3), commit 63197c31,
 * nexus-3d/ui-concepts/nexus-lattice-29d4d1/scene.js: the hand-written perspective projection
 * (`project`), the arched edge (`arch`) and the pointer, wheel and pinch handling in `bind`.
 * Changed: there is no frame loop. A frame is drawn when data, selection, hover, camera or size
 * changes, and never otherwise. Layout, picking, captions, state marks and the look contract are new.
 *
 * A look (look-*.js) supplies palette, meshes and caption style, and may add an outline colour, a
 * caption size and a still backdrop (LOOKS.md lists everything). A look may also carry a space
 * (LOOKS.md, "Spaces"): its own rule for where each node stands and what is drawn between the nodes.
 * A look without one is drawn on the floors of layout.js by `draw`, and is never asked where anything
 * goes; a look with one is drawn by `drawSpace`. No look is ever told a state or a time.
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const L = inNode ? require('./layout.js') : root.MonitorLayout;
  const M = inNode ? require('./model.js') : root.MonitorModel;
  const TAU = Math.PI * 2, NO_DASH = [];
  const DATA_GAP = 100;        // ms between two frames caused by data: at most 10 a second
  const GLOW_MS = 600;         // how long an ended call stays visible as a thin trace
  const DOT_ROOM = 5;          // px round a travelling dot's centre that its paint may touch: its radius of 3, and the edge's smoothing
  const MIN_HIT = 8;           // px: a node smaller than this can still be clicked
  const MAX_GROWTH = .8;       // the most a resource grows: 1.8 times, which still fits its slot
  const CAMERA = { yaw: -0.42, pitch: 0.36, distance: 1800, target: [375, 250, 0] };
  /* A look's space (below, "a look's space"): the most its scenery may hold, the box of a space with nothing in it,
     the name of the space a look without one has, and the longest words a space may put on the page. */
  const SCENERY = Object.freeze({ segments: 3000, corners: 1600, dots: 600, texts: 40, labels: 48, items: 40 });
  const EMPTY_BOX = Object.freeze({ min: Object.freeze([-300, -60, -300]), max: Object.freeze([300, 160, 300]) });
  const FLOORS = Object.freeze({ id: 'floors', camera: Object.freeze({ start: Object.freeze({ yaw: CAMERA.yaw, pitch: CAMERA.pitch }) }) });
  const WORDS = Object.freeze({ label: 18, title: 90, help: 600 });
  const PHI = (1 + Math.sqrt(5)) / 2;
  /* What each provider is called in the legend and the inspector. An agent and its subagents take their provider's
     colour (the look's palette.provider); in the scene an agent is named by its model, which says the same in words. */
  const PROVIDERS = { claude: 'Claude', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity', gemini: 'Gemini' };
  const TITLE_SHOWN = 56;      // characters of a session's title shown under its agent when it is pointed at
  const TITLE_RESTING = 30;    // characters of it shown once zoomed in to ZOOMED.title
  /* Captions by zoom (the owner, 30 November 2026): how large a node is drawn (its scale, px per unit) decides how much
     is written. Zoomed out, each session's header alone (its model and effort); a little closer, its title under that;
     closer still, its state, and the names of tools, files and servers. A look's own words (scenery text, a space's
     labels) come in with the titles. The selected node is always named, in bold; the pointed-at one is written in full.
     The inspector holds the rest. */
  const ZOOMED = Object.freeze({ title: .8, detail: 1.3, names: 1.3, nameDetail: 2 });

  /** A model id as people say it: "claude-opus-5-5" is "Opus 5.5", "claude-haiku-4-5-20251001" "Haiku 4.5", "gpt-6.2-astra"
      "GPT 6.2 Astra", "gemini-4-carbon-high" "Gemini 4 Carbon High". '' for no id. The vendor's prefix goes only where
      the model's own name follows it (claude-), since "GPT" and "Grok" are the model's name. */
  function modelName(id) {
    if (typeof id !== 'string' || !id.trim()) return '';
    const words = id.trim().replace(/^claude-/i, '').replace(/-\d{8}$/, '').replace(/(\d)-(?=\d)/g, '$1.').split(/[-_\s]+/);
    return words.filter(Boolean).map(w => (/^gpt$/i.test(w) ? 'GPT' : w[0].toUpperCase() + w.slice(1))).join(' ');
  }

  /* ---------- geometry ---------- */

  function project(point, camera, width, height) {
    const x = point[0] - camera.target[0], y = point[1] - camera.target[1], z = point[2] - camera.target[2];
    const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw), cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
    const rx = x * cy - z * sy, rz = x * sy + z * cy;
    const ry = y * cp + rz * sp, depth = -y * sp + rz * cp + camera.distance;
    if (depth < 20) return null;
    const scale = Math.min(width, height) * 1.28 / depth;
    return { x: width / 2 + rx * scale, y: height / 2 - ry * scale, depth, scale };
  }
  /** `project` for a look with a space: the same turn, with the camera's lens (a factor on 1.28, 1 when it has none)
      and, when `flat`, no perspective: every point at the scale of the target, and none cut for being near. */
  function projectSpace(point, camera, width, height, flat) {
    const x = point[0] - camera.target[0], y = point[1] - camera.target[1], z = point[2] - camera.target[2];
    const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw), cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
    const rx = x * cy - z * sy, rz = x * sy + z * cy;
    const ry = y * cp + rz * sp, depth = -y * sp + rz * cp + camera.distance;
    if (!flat && depth < 20) return null;
    const scale = Math.min(width, height) * 1.28 * (camera.lens || 1) / (flat ? Math.max(1, camera.distance) : depth);
    return { x: width / 2 + rx * scale, y: height / 2 - ry * scale, depth, scale };
  }
  function frameProjection(camera, width, height, flat = false, zoom = 1) {
    const [tx, ty, tz] = camera.target, distance = camera.distance;
    const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw), cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
    const lens = Math.min(width, height) * 1.28 * zoom, hw = width / 2, hh = height / 2;
    const flatScale = flat ? lens / Math.max(1, distance) : 0;
    return point => {
      const x = point[0] - tx, y = point[1] - ty, z = point[2] - tz;
      const rx = x * cy - z * sy, rz = x * sy + z * cy;
      const depth = -y * sp + rz * cp + distance;
      if (!flat && depth < 20) return null;
      const scale = flat ? flatScale : lens / depth;
      return { x: hw + rx * scale, y: hh - (y * cp + rz * sp) * scale, depth, scale };
    };
  }
  function arch(a, b, t, lift) {
    const mid = [(a[0] + b[0]) / 2, Math.max(a[1], b[1]) + lift, (a[2] + b[2]) / 2];
    return [0, 1, 2].map(i => (1 - t) * (1 - t) * a[i] + 2 * (1 - t) * t * mid[i] + t * t * b[i]);
  }
  /** Convex hull of 2D points (monotone chain). */
  function hull(points) {
    const p = points.slice().sort((a, b) => a.x - b.x || a.y - b.y);
    if (p.length < 3) return p;
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lower = [], upper = [];
    for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
    for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
    lower.pop(); upper.pop();
    return lower.concat(upper);
  }
  function inHull(poly, x, y) {
    if (poly.length < 3) return false;
    let sign = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], c = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
      if (c === 0) continue;
      if (sign && Math.sign(c) !== sign) return false;
      sign = Math.sign(c);
    }
    return true;
  }
  const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  /* Mesh pieces for the looks. Every mesh stands on y = 0, so it sits on its floor. */
  const shapes = {
    box(w, h, d, y) {
      const x = w / 2, z = d / 2, y0 = y || 0, y1 = y0 + h;
      return { vertices: [[-x, y0, -z], [x, y0, -z], [x, y1, -z], [-x, y1, -z], [-x, y0, z], [x, y0, z], [x, y1, z], [-x, y1, z]],
        lines: [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]] };
    },
    prism(sides, radius, h, y, turn) {
      const vertices = [], lines = [], y0 = y || 0;
      for (let i = 0; i < sides; i++) { const a = (turn || 0) + i / sides * TAU; vertices.push([Math.cos(a) * radius, y0, Math.sin(a) * radius], [Math.cos(a) * radius, y0 + h, Math.sin(a) * radius]); }
      for (let i = 0; i < sides; i++) { const j = (i + 1) % sides; lines.push([i * 2, j * 2], [i * 2 + 1, j * 2 + 1], [i * 2, i * 2 + 1]); }
      return { vertices, lines };
    },
    octahedron(radius, y) {
      const c = (y || 0) + radius;
      return { vertices: [[0, c + radius, 0], [radius, c, 0], [0, c, radius], [-radius, c, 0], [0, c, -radius], [0, c - radius, 0]],
        lines: [[0, 1], [0, 2], [0, 3], [0, 4], [5, 1], [5, 2], [5, 3], [5, 4], [1, 2], [2, 3], [3, 4], [4, 1]] };
    },
    /** A regular solid from its corners: scaled so every corner is `radius` from the centre, its edges found as the
        shortest distance between two corners, and set down on y. */
    solid(corners, radius, y) {
      const size = Math.hypot(...corners[0]), k = radius / size;
      const points = corners.map(p => p.map(v => v * k)), lines = [];
      let edge = Infinity;
      for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) edge = Math.min(edge, Math.hypot(points[i][0] - points[j][0], points[i][1] - points[j][1], points[i][2] - points[j][2]));
      for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) if (Math.hypot(points[i][0] - points[j][0], points[i][1] - points[j][1], points[i][2] - points[j][2]) < edge * 1.01) lines.push([i, j]);
      const low = Math.min(...points.map(p => p[1])), y0 = y || 0;
      return { vertices: points.map(p => [p[0], p[1] - low + y0, p[2]]), lines };
    },
    /** Twenty triangles: 12 corners, 30 edges. */
    icosahedron(radius, y) {
      const corners = [];
      for (const a of [-1, 1]) for (const b of [-PHI, PHI]) corners.push([0, a, b], [a, b, 0], [b, 0, a]);
      return shapes.solid(corners, radius, y);
    },
    /** Twelve pentagons: 20 corners, 30 edges. */
    dodecahedron(radius, y) {
      const corners = [], inv = 1 / PHI;
      for (const a of [-1, 1]) for (const b of [-1, 1]) {
        for (const c of [-1, 1]) corners.push([a, b, c]);
        corners.push([0, a * inv, b * PHI], [a * inv, b * PHI, 0], [a * PHI, 0, b * inv]);
      }
      return shapes.solid(corners, radius, y);
    },
    pyramid(sides, radius, h, y, turn) {
      const vertices = [], lines = [], y0 = y || 0;
      for (let i = 0; i < sides; i++) { const a = (turn || 0) + i / sides * TAU; vertices.push([Math.cos(a) * radius, y0, Math.sin(a) * radius]); lines.push([i, (i + 1) % sides], [i, sides]); }
      vertices.push([0, y0 + h, 0]);
      return { vertices, lines };
    },
    ring(radius, count, plane, y) {
      const vertices = [], lines = [], c = y || 0;
      for (let i = 0; i < count; i++) {
        const a = i / count * TAU, u = Math.cos(a) * radius, v = Math.sin(a) * radius;
        vertices.push(plane === 'xy' ? [u, c + v, 0] : plane === 'zy' ? [0, c + v, u] : [u, c, v]);
        lines.push([i, (i + 1) % count]);
      }
      return { vertices, lines };
    },
    path(vertices, closed) {
      const lines = [];
      for (let i = 0; i + 1 < vertices.length; i++) lines.push([i, i + 1]);
      if (closed) lines.push([vertices.length - 1, 0]);
      return { vertices, lines };
    },
    /** A flat filled shape: its corners in order. It is outlined, and filled as drawn (not as its hull), so it may be a cross or a star. */
    polygon(vertices) {
      return { vertices, lines: vertices.map((v, i) => [i, (i + 1) % vertices.length]), faces: [vertices.map((v, i) => i)] };
    },
    /** Several meshes as one. When any of them has `faces`, the result is filled by the faces alone: a part without faces is lines only. */
    merge(...meshes) {
      const vertices = [], lines = [], faces = [];
      let own = false;
      for (const mesh of meshes) {
        const offset = vertices.length; vertices.push(...mesh.vertices); lines.push(...mesh.lines.map(([a, b]) => [a + offset, b + offset]));
        if (mesh.faces) { own = true; faces.push(...mesh.faces.map(face => face.map(i => i + offset))); }
      }
      return own ? { vertices, lines, faces } : { vertices, lines };
    }
  };

  /* The kinds of tool call (a tool node's toolClass) and each one's shape and colour, the same in every look (owner,
     2026-11-29). A kind not here ('other', or a word a provider sends) keeps the look's own tool mesh and colour. The
     colours are mid-tones, so they read on a light page and a dark one; none is red, the colour of a failure's cross. */
  const S0 = shapes, flip = m => { const top = Math.max(...m.vertices.map(v => v[1])); return { ...m, vertices: m.vertices.map(([x, y, z]) => [x, top - y, z]) }; };
  const TOOL_KINDS = {
    read: { name: 'Read', color: '#4e79a7', mesh: () => S0.octahedron(14) },                                                  // a diamond
    edit: { name: 'Edit', color: '#f28e2b', mesh: () => S0.pyramid(4, 15, 30, 0, Math.PI / 4) },                             // a pencil's point
    search: { name: 'Search', color: '#76b7b2', mesh: () => S0.merge(S0.ring(9, 14, 'xy', 21), S0.path([[6.4, 14.6, 0], [15, 0, 0]])) },  // a lens on its handle
    execute: { name: 'Run a command', color: '#59a14f', mesh: () => S0.prism(3, 16, 24, 0, -Math.PI / 2) },                  // a three-sided column
    fetch: { name: 'Web fetch or search', color: '#b07aa1', mesh: () => flip(S0.pyramid(4, 15, 28, 0, Math.PI / 4)) },       // a funnel, point down
    agent: { name: 'Start a subagent', color: '#edc948', mesh: () => S0.merge(S0.box(26, 8, 8, 9), S0.box(8, 26, 8), S0.box(8, 8, 26, 9)) },  // a jack
    ask: { name: 'Ask you', color: '#ff9da7', mesh: () => S0.merge(S0.icosahedron(9, 14), S0.path([[0, 0, 0], [0, 14, 0]])) },             // a pin
    mcp: { name: 'MCP resource', color: '#9c755f', mesh: () => S0.merge(S0.box(16, 14, 12), S0.path([[-4, 14, 0], [-4, 24, 0]]), S0.path([[4, 14, 0], [4, 24, 0]])) }  // a plug
  };
  const toolKind = n => (n.cls === 'tool' && Object.prototype.hasOwnProperty.call(TOOL_KINDS, n.toolClass) ? n.toolClass : '');
  /** A look's mesh for a key. A tool kind's ('tool.read') is the engine's own; a look is never asked for one. */
  const lookMesh = (look, key) => {
    const kind = key.startsWith('tool.') ? key.slice(5) : '';
    return kind && Object.prototype.hasOwnProperty.call(TOOL_KINDS, kind) ? TOOL_KINDS[kind].mesh() : look.mesh(key);
  };

  /* What a mesh is filled by: its own faces when it has them (`faces: []` fills nothing), else the hull of its outline. */
  const filled = (mesh, pts, outline) => (mesh.faces ? mesh.faces.map(face => face.map(i => pts[i])).filter(face => face.every(Boolean)) : [outline]);
  function trace(ctx, polygons) {
    ctx.beginPath();
    for (const poly of polygons) { poly.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.closePath(); }
  }
  /* How much larger than 10 px a look's captions are: look.captionSize is the resting caption's size, from 10 to 20. */
  const captionScale = look => Math.max(1, Math.min(2, (Number(look.captionSize) || 10) / 10));

  /* ---------- a look's backdrop: still, behind the floors ----------
   * look.backdrop(scene) returns a list of items in the scene's own coordinates:
   *   { lines: [[[x, y, z], [x, y, z], ...], ...], color, alpha, width, dash }   polylines, drawn as ONE path
   *   { dots: [[x, y, z], ...], color, alpha, size }                             discs of `size` px, ONE path
   *   { text: 'short', at: [x, y, z], color, alpha, size, align }                one line in the look's font
   * It is asked once for a set of columns and a floor spacing, never for a frame: it gets no clock, no
   * model and no state. The result is kept; each frame only projects it. The cost is bounded here, for
   * every look: at most BACKDROP.segments line segments, .dots dots, .texts texts and .styles paths.
   * What is over a limit is not drawn and is counted in view.backdropInfo.over, which the looks test refuses.
   */
  const BACKDROP = { segments: 1500, dots: 500, texts: 40, styles: 12 };
  const isPoint = p => Array.isArray(p) && p.length === 3 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]);
  const unit = (value, otherwise) => (Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : otherwise);
  const strokes = {
    /** A closed ring round `center`, flat in XZ, then tilted about the X axis and about the Z axis (radians). One polyline. */
    ring(center, radius, segments, tiltX, tiltZ) {
      const n = Math.max(3, Math.min(96, Math.round(segments || 48))), cx = Math.cos(tiltX || 0), sx = Math.sin(tiltX || 0), cz = Math.cos(tiltZ || 0), sz = Math.sin(tiltZ || 0), out = [];
      for (let i = 0; i <= n; i++) {
        const a = (i % n) / n * TAU, x = Math.cos(a) * radius, z0 = Math.sin(a) * radius, y1 = -z0 * sx, z = z0 * cx;
        out.push([center[0] + x * cz - y1 * sz, center[1] + x * sz + y1 * cz, center[2] + z]);
      }
      return out;
    },
    /** A flat grid at height y from (x0, z0) to (x1, z1), a line every `step`. A list of two-point polylines. */
    grid(x0, z0, x1, z1, y, step) {
      const out = [], d = Math.max(1, step || 100);
      for (let x = x0; x <= x1 + 1e-6; x += d) out.push([[x, y, z0], [x, y, z1]]);
      for (let z = z0; z <= z1 + 1e-6; z += d) out.push([[x0, y, z], [x1, y, z]]);
      return out;
    }
  };
  /** A fixed sequence of numbers from 0 up to 1 for a seed: where a backdrop wants scatter (stars), it is the same every time. */
  function seeded(seed) {
    let a = (seed >>> 0) || 1;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  /** What a backdrop is told: where the floors of the shown columns are. Nothing about nodes, states or time. */
  function backdropScene(cols, spread) {
    const sessions = cols.filter(col => col !== L.DOCK), floors = {};
    for (const floor of L.FLOORS) floors[floor] = L.floorY(floor, spread);
    return {
      bounds: L.bounds(sessions.length ? sessions : [0], spread, true),      // the box round every floor; an empty scene has its first column's
      floors, cell: L.CELL, pitch: L.PITCH, rowPitch: L.ROW_PITCH,
      columns: cols.map(col => {
        const origin = L.columnOrigin(col), tiles = {};
        for (const floor of L.floorsOf(col)) tiles[floor] = L.tile(col, floor, spread);
        return { dock: col === L.DOCK, col, x: origin[0], z: origin[1], half: L.CELL / 2, tiles };      // col: the column's own index (the dock's is L.DOCK)
      })
    };
  }
  /** A backdrop's items as flat arrays, cut to the limits. Anything that is not of the shapes above is left out. */
  function compileBackdrop(items, pal) {
    const ops = [], count = { segments: 0, dots: 0, texts: 0, styles: 0 }, over = {};
    const more = (key, n) => { over[key] = (over[key] || 0) + n; };
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || typeof item !== 'object') continue;
      const color = typeof item.color === 'string' && item.color ? item.color : pal.line;
      if (Array.isArray(item.lines)) {
        if (count.styles >= BACKDROP.styles) { more('styles', 1); continue; }
        const xyz = [], runs = [];
        for (const line of item.lines) {
          const points = Array.isArray(line) ? line.filter(isPoint) : [];
          if (points.length < 2) continue;
          const room = BACKDROP.segments - count.segments, take = Math.min(points.length - 1, room);
          if (take < points.length - 1) more('segments', points.length - 1 - take);
          if (take < 1) continue;
          for (let i = 0; i <= take; i++) xyz.push(points[i][0], points[i][1], points[i][2]);
          runs.push(take + 1); count.segments += take;
        }
        if (!runs.length) continue;
        count.styles++;
        ops.push({ kind: 'lines', color, alpha: unit(item.alpha, .5), width: Number.isFinite(item.width) ? Math.max(.25, Math.min(6, item.width)) : 1,
          dash: Array.isArray(item.dash) && item.dash.every(Number.isFinite) ? item.dash.slice(0, 6) : NO_DASH, xyz: new Float32Array(xyz), runs });
      } else if (Array.isArray(item.dots)) {
        if (count.styles >= BACKDROP.styles) { more('styles', 1); continue; }
        const points = item.dots.filter(isPoint), take = Math.min(points.length, BACKDROP.dots - count.dots), xyz = [];
        if (take < points.length) more('dots', points.length - take);
        if (take < 1) continue;
        for (let i = 0; i < take; i++) xyz.push(points[i][0], points[i][1], points[i][2]);
        count.dots += take; count.styles++;
        ops.push({ kind: 'dots', color, alpha: unit(item.alpha, .7), size: Number.isFinite(item.size) ? Math.max(.4, Math.min(6, item.size)) : 1.2, xyz: new Float32Array(xyz) });
      } else if (typeof item.text === 'string' && item.text && isPoint(item.at)) {
        if (count.texts >= BACKDROP.texts) { more('texts', 1); continue; }
        count.texts++;
        ops.push({ kind: 'text', color, alpha: unit(item.alpha, .7), text: item.text.slice(0, 48), at: item.at.slice(), size: Number.isFinite(item.size) ? Math.max(6, Math.min(48, item.size)) : 10,
          align: item.align === 'center' || item.align === 'right' ? item.align : 'left' });
      }
    }
    return { ops, count, over };
  }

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
  const meshKeyOf = n => (n.cls === 'stack' ? 'stack' : n.cls === 'resource' ? 'resource.' + n.kind : n.cls);
  const sizeOf = n => (n.cls === 'resource' ? 1 + Math.min(MAX_GROWTH, Math.log2(1 + n.touches) * .16) : 1);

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
    const yaw = out.view?.yaw ?? camera.start.yaw, pitch = out.view?.pitch ?? camera.start.pitch;
    const right = [Math.cos(yaw), 0, -Math.sin(yaw)];
    const up = [-Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), -Math.cos(yaw) * Math.sin(pitch)];
    const occupied = [...out.places.values()].map(p => p.at);
    const original = [...out.places];
    const cells = new Map();
    for (const [id, place] of original) {
      const n = model.nodes.get(id), key = n.col + '|' + n.floor;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(place);
    }
    const counts = new Map(), fit = [];
    for (const n of extra) {
      if (isolated !== null && n.col !== isolated && n.col !== L.DOCK) continue;
      const key = n.col + '|' + n.floor;
      const anchors = cells.get(key) || cells.get((n.col % 12) + '|' + n.floor) || [];
      const index = counts.get(key) || 0;
      counts.set(key, index + 1);
      const anchor = anchors[index % anchors.length] || { at: out.center || [0, 0, 0] };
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
      if (selected === n.id) out.focus = { target: at };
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
    // What a node looks like is the view's to say; without a view (a test, a tool) the same three methods are borrowed.
    const eye = view || { look, model, providerOf: View.prototype.providerOf, colorOf: View.prototype.colorOf, visual: View.prototype.visual };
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

  /* ---------- a look's ground: the scene's background as one still gradient ----------
   * palette.ground is optional. Without it the scene's background is the flat palette.bg, drawn exactly as before.
   *   { shape: 'round', at: [x, y], stops: [[offset, colour], ...] }                 an ellipse round `at`, out to the farthest corner
   *   { shape: 'straight', from: [x, y], to: [x, y], stops: [[offset, colour], ...] }  from one point to the other
   * A position is a fraction of the scene: [0, 0] is its top left corner and [1, 1] its bottom right one. `at` is the
   * middle when absent; `from` and `to` are the top and the bottom. Two to GROUND.stops stops, offsets from 0 to 1.
   * It is the one fill that begins every frame, in place of the flat one: nothing more is drawn, and nothing at rest.
   * The stage round the scene, what a shape hides, a mark's disc and a caption's halo keep palette.bg.
   */
  const GROUND = { stops: 6 };
  /** What is wrong with a ground, or '' when it can be drawn. */
  function groundProblem(ground) {
    if (!ground || typeof ground !== 'object') return 'ground must be an object';
    if (ground.shape !== 'round' && ground.shape !== 'straight') return 'ground.shape must be "round" or "straight"';
    const spot = p => Array.isArray(p) && p.length === 2 && p.every(v => Number.isFinite(v) && v >= 0 && v <= 1);
    for (const key of ground.shape === 'round' ? ['at'] : ['from', 'to']) if (ground[key] !== undefined && !spot(ground[key])) return 'ground.' + key + ' must be [x, y], each from 0 to 1';
    if (ground.shape === 'straight') { const a = ground.from || [.5, 0], b = ground.to || [.5, 1]; if (a[0] === b[0] && a[1] === b[1]) return 'ground.from and ground.to must differ'; }
    const stops = ground.stops;
    if (!Array.isArray(stops) || stops.length < 2 || stops.length > GROUND.stops) return 'ground.stops must hold 2 to ' + GROUND.stops + ' stops';
    let last = 0;
    for (const stop of stops) {
      if (!Array.isArray(stop) || stop.length !== 2 || !Number.isFinite(stop[0]) || stop[0] < last || stop[0] > 1 || typeof stop[1] !== 'string' || !stop[1].trim()) return 'ground.stops: each is [offset, colour], the offsets from 0 to 1 and never falling';
      last = stop[0];
    }
    return '';
  }
  /**
   * Fill the scene's background: the look's ground, else the flat palette.bg. One fill. Returns '' or, when the ground
   * could not be drawn (a wrong shape, a colour the canvas refuses), what was wrong; the flat colour is drawn then.
   */
  function paintGround(ctx, pal, w, h) {
    let error = '';
    if (pal.ground !== undefined) {
      error = groundProblem(pal.ground);
      if (!error) {
        try {
          const ground = pal.ground, round = ground.shape === 'round';
          let fill, cx = 0, cy = 0, rx = 1, ry = 1;
          if (round) {
            // CSS's own default size, "farthest-corner": the ellipse through the corner farthest from its centre.
            const at = ground.at || [.5, .5];
            cx = at[0] * w; cy = at[1] * h; rx = Math.max(cx, w - cx) * Math.SQRT2; ry = Math.max(cy, h - cy) * Math.SQRT2;
            fill = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
          } else {
            const a = ground.from || [.5, 0], b = ground.to || [.5, 1];
            fill = ctx.createLinearGradient(a[0] * w, a[1] * h, b[0] * w, b[1] * h);
          }
          for (const [offset, color] of ground.stops) fill.addColorStop(offset, color);
          ctx.globalAlpha = 1; ctx.fillStyle = fill;
          // A circle of radius 1, stretched to the ellipse: the rectangle is the scene (and a pixel more), seen from inside the stretch.
          if (round) { ctx.save(); ctx.translate(cx, cy); ctx.scale(rx, ry); ctx.fillRect((-cx - 1) / rx, (-cy - 1) / ry, (w + 2) / rx, (h + 2) / ry); ctx.restore(); }
          else ctx.fillRect(0, 0, w, h);
          return '';
        } catch (e) { error = String(e && e.message || e); }      // a look's mistake must not stop the scene
      }
    }
    ctx.globalAlpha = 1; ctx.fillStyle = pal.bg; ctx.fillRect(0, 0, w, h);
    return error;
  }
  /** Every colour the ground has: palette.bg, and each stop of palette.ground. A gradient is never lighter or darker than its stops. */
  function groundColors(pal) {
    const stops = pal.ground && !groundProblem(pal.ground) ? pal.ground.stops.map(stop => stop[1]) : [];
    return [pal.bg].concat(stops);
  }

  /* ---------- a caption in its node's colour ----------
   * palette.captionNode: true asks for the first line of a resting caption in its node's colour (its class's, or its
   * provider's). The selected and the pointed-at caption keep palette.ink, and the second line keeps palette.muted.
   * A caption must stay readable, so the colour is used only where its contrast is CAPTION_FLOOR to 1 or more against
   * every colour of the ground (WCAG 2's ratio; 4.5 is its floor for small text). Below the floor, and for a colour
   * that is not written as #rgb, #rrggbb or rgb(r, g, b), that caption keeps palette.caption. Never a state's colour.
   */
  const CAPTION_FLOOR = 4.5;
  const lumKept = new Map();
  function rgbOf(color) {
    const text = typeof color === 'string' ? color.trim().toLowerCase() : '';
    let rgb = null, m;
    if ((m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text))) rgb = [m[1] + m[1], m[2] + m[2], m[3] + m[3]].map(v => parseInt(v, 16));
    else if ((m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(text))) rgb = [m[1], m[2], m[3]].map(v => parseInt(v, 16));
    else if ((m = /^rgb\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*\)$/.exec(text))) rgb = [m[1], m[2], m[3]].map(Number);
    return rgb && rgb.every(v => v <= 255) ? rgb : null;
  }
  /** The relative luminance of a colour written as #rgb, #rrggbb or rgb(r, g, b); null for any other text. */
  function luminance(color) {
    if (lumKept.has(color)) return lumKept.get(color);
    const rgb = rgbOf(color);
    let out = null;
    if (rgb) {
      const [r, g, b] = rgb.map(v => { const c = v / 255; return c <= .03928 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4); });
      out = .2126 * r + .7152 * g + .0722 * b;
    }
    if (lumKept.size > 400) lumKept.clear();
    lumKept.set(color, out);
    return out;
  }
  /** The contrast of two colours, from 1 to 21; 0 when either cannot be read. */
  function contrast(a, b) {
    const la = luminance(a), lb = luminance(b);
    return la === null || lb === null ? 0 : (Math.max(la, lb) + .05) / (Math.min(la, lb) + .05);
  }
  /** The colour of the first line of a resting caption of a node whose colour is `color`. */
  function captionColor(pal, color) {
    if (pal.captionNode !== true) return pal.caption;
    for (const ground of groundColors(pal)) if (contrast(color, ground) < CAPTION_FLOOR) return pal.caption;
    return color;
  }

  const nodeFillByPalette = new WeakMap();
  function nodeFill(pal, color, highlighted) {
    let byColor = nodeFillByPalette.get(pal);
    if (!byColor) { byColor = new Map(); nodeFillByPalette.set(pal, byColor); }
    let pair = byColor.get(color);
    if (!pair) {
      const bg = rgbOf(pal.bg), ink = rgbOf(color);
      // A mesh needs one canvas fill when its backing and tint can be composed in advance.
      pair = [1, 2].map(multiplier => {
        const tint = Math.min(1, pal.fill * multiplier);
        if (!(bg && ink && pal.solid && tint)) return null;
        const backing = pal.solid * (1 - tint), alpha = tint + backing;
        const channels = ink.map((value, i) => Math.round((value * tint + bg[i] * backing) / alpha));
        return { alpha, color: 'rgb(' + channels.join(',') + ')' };
      });
      byColor.set(color, pair);
    }
    return pair[highlighted ? 1 : 0];
  }

  /* ---------- drawing on change ---------- */

  /** Draws only when asked, and never more than once per display frame. Frames caused by data
      (or by an ended call fading out) are at least DATA_GAP apart; frames caused by input are not held back. */
  class Redraw {
    constructor(draw, env) {
      env = env || {};
      this.drawFn = draw;
      this.raf = env.raf || (fn => root.requestAnimationFrame(fn));
      this.setTimeout = env.setTimeout || ((fn, ms) => setTimeout(fn, ms));
      this.now = env.now || (() => performance.now());
      this.gap = DATA_GAP;
      this.frames = 0; this.byReason = {};
      this.pending = false; this.reasons = new Set(); this.timer = null; this.lastData = -Infinity;
    }
    request(reason) {
      this.reasons.add(reason);
      if (this.pending) return;
      if (reason === 'data' || reason === 'decay') {
        const wait = this.lastData + this.gap - this.now();
        if (wait > 0) {
          if (this.timer === null) this.timer = this.setTimeout(() => { this.timer = null; if (this.reasons.size) this.queue(); }, wait);
          return;
        }
      }
      this.queue();
    }
    queue() {
      if (this.pending) return;
      this.pending = true;
      this.raf(() => {
        this.pending = false;
        const reasons = this.reasons;
        this.reasons = new Set();
        if (!reasons.size) return;
        if (reasons.has('data') || reasons.has('decay')) this.lastData = this.now();
        this.frames++;
        for (const r of reasons) this.byReason[r] = (this.byReason[r] || 0) + 1;
        this.drawFn(reasons);
      });
    }
  }

  /** How big a state mark is drawn beside a node at this scale, and how far out from the node's corner its centre stands (in mark radii). */
  const badgeSize = scale => Math.max(4.5, Math.min(8, 3.5 + scale * 5));
  const BADGE_OUT = .72;
  function drawBadge(ctx, shape, x, y, s, color, backdrop) {
    if (!shape) return;
    ctx.setLineDash(NO_DASH); ctx.globalAlpha = .92; ctx.fillStyle = backdrop;
    ctx.beginPath(); ctx.arc(x, y, s + 2.5, 0, TAU); ctx.fill();
    ctx.globalAlpha = 1; ctx.fillStyle = color; ctx.strokeStyle = color; ctx.lineWidth = Math.max(1.4, s * .28);
    ctx.beginPath();
    if (shape === 'pyramid') { ctx.moveTo(x, y - s); ctx.lineTo(x + s, y + s * .8); ctx.lineTo(x - s, y + s * .8); ctx.closePath(); ctx.fill(); }
    else if (shape === 'cross') { ctx.moveTo(x - s * .8, y - s * .8); ctx.lineTo(x + s * .8, y + s * .8); ctx.moveTo(x + s * .8, y - s * .8); ctx.lineTo(x - s * .8, y + s * .8); ctx.lineWidth = Math.max(2, s * .42); ctx.stroke(); }
    else if (shape === 'globe') { ctx.arc(x, y, s * .9, 0, TAU); ctx.moveTo(x - s * .9, y); ctx.lineTo(x + s * .9, y); ctx.moveTo(x + s * .4, y); ctx.ellipse(x, y, s * .4, s * .9, 0, 0, TAU); ctx.stroke(); }
    else if (shape === 'diamond') { ctx.moveTo(x, y - s); ctx.lineTo(x + s * .8, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s * .8, y); ctx.closePath(); ctx.fill(); }
    else if (shape === 'hourglass') { ctx.moveTo(x - s * .7, y - s * .9); ctx.lineTo(x + s * .7, y - s * .9); ctx.lineTo(x - s * .7, y + s * .9); ctx.lineTo(x + s * .7, y + s * .9); ctx.closePath(); ctx.stroke(); }
    else if (shape === 'dot') { ctx.arc(x, y, s * .42, 0, TAU); ctx.fill(); }
  }
  function dotSprites(palette, ratio) {
    if (typeof root.OffscreenCanvas !== 'function' || !(ratio > 0 && ratio <= 3)) return null;
    // The quiet mark repeats on most nodes. Round radii to eighths of a CSS pixel in one strip per colour.
    const cell = Math.ceil(24 * ratio), width = cell / ratio, count = 29;
    const strips = new Map();
    return { palette, ratio, draw(ctx, x, y, radius, color) {
      let strip = strips.get(color);
      if (!strip) {
        const canvas = new root.OffscreenCanvas(cell * count, cell), source = canvas.getContext('2d');
        if (!source) return false;
        strip = { canvas, source, ready: new Uint8Array(count) };
        strips.set(color, strip);
      }
      const slot = Math.round((radius - 4.5) * 8), offset = slot * cell;
      if (!strip.ready[slot]) {
        strip.source.setTransform(ratio, 0, 0, ratio, offset, 0);
        drawBadge(strip.source, 'dot', width / 2, width / 2, 4.5 + slot / 8, color, palette.bg);
        strip.ready[slot] = 1;
      }
      ctx.globalAlpha = 1;
      ctx.drawImage(strip.canvas, offset, 0, cell, cell, x - width / 2, y - width / 2, width, width);
      return true;
    } };
  }
  /**
   * The camera of an icon of `size` px. A mesh that fits the icon as it always was drawn (from 84 away, looking at 11
   * above the floor) keeps exactly that camera, and so does one whose tip leaves the icon by no more than ICON.slack of
   * its size: the NEXUS mock-up's agent does, by 4.7 %, and its icon stays as it was. Any other mesh (a mesh may be 80
   * tall, and that camera shows about 45) is looked at in its middle, from as far back as it takes to show all of it a
   * stroke's width inside the edge.
   */
  const ICON = { yaw: -0.5, pitch: 0.42, distance: 84, target: [0, 11, 0], slack: .06, pad: 1.5, far: 1200 };
  function iconCamera(mesh, size) {
    const usual = { yaw: ICON.yaw, pitch: ICON.pitch, distance: ICON.distance, target: ICON.target.slice() };
    const fits = (camera, pad) => mesh.vertices.every(v => { const q = project(v, camera, size, size); return q && q.x >= pad && q.x <= size - pad && q.y >= pad && q.y <= size - pad; });
    if (fits(usual, -size * ICON.slack)) return usual;
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    for (const v of mesh.vertices) for (let i = 0; i < 3; i++) { if (v[i] < low[i]) low[i] = v[i]; if (v[i] > high[i]) high[i] = v[i]; }
    const camera = { yaw: ICON.yaw, pitch: ICON.pitch, distance: ICON.far, target: [0, 1, 2].map(i => (low[i] + high[i]) / 2) };
    let near = ICON.distance, far = ICON.far;
    for (let i = 0; i < 22; i++) { camera.distance = (near + far) / 2; if (fits(camera, ICON.pad)) far = camera.distance; else near = camera.distance; }
    camera.distance = far;
    return camera;
  }
  /** One class's mesh on a small canvas, for the legend. */
  function drawIcon(ctx, look, key, color, size) {
    const mesh = lookMesh(look, key), camera = iconCamera(mesh, size);
    const pts = mesh.vertices.map(v => project(v, camera, size, size));
    ctx.clearRect(0, 0, size, size);
    ctx.globalAlpha = Math.min(1, look.palette.fill * 1.6); ctx.fillStyle = color;
    trace(ctx, filled(mesh, pts, hull(pts))); ctx.fill();
    ctx.globalAlpha = 1; ctx.strokeStyle = look.palette.outline || color; ctx.lineWidth = 1.2; ctx.lineJoin = 'round'; ctx.setLineDash(NO_DASH); ctx.beginPath();
    for (const [a, b] of mesh.lines) { ctx.moveTo(pts[a].x, pts[a].y); ctx.lineTo(pts[b].x, pts[b].y); }
    ctx.stroke();
  }

  /* ---------- the view ---------- */

  class View {
    constructor(canvas, options) {
      this.canvas = canvas; this.ctx = canvas.getContext('2d');
      if (!this.ctx) throw new Error('A Canvas 2D context is required.');
      this.model = options.model; this.look = options.look;
      this.onSelect = options.onSelect; this.onHover = options.onHover; this.onFrame = options.onFrame; this.onKey = options.onKey;
      this.camera = { yaw: CAMERA.yaw, pitch: CAMERA.pitch, distance: CAMERA.distance, target: CAMERA.target.slice() };
      // A look with a space starts at its space's turn and tilt. What it was asked last, and how that went, is in spaceInfo.
      const space = spaceOf(options.look);
      if (space && space.camera && space.camera.start) { this.camera.yaw = space.camera.start.yaw; this.camera.pitch = space.camera.start.pitch; }
      // Only a space whose wheel widens the field of view gives its camera a lens: every other camera keeps its four fields.
      if (space) { const W = wordsOf(space); if (W.wheel === 'widen') this.camera.lens = within(1, W.lens); }
      // The unfinished part of a quarter turn, and the distance the last fit set
      // (the wheel word 'lean' measures from it). None of them is saved, and none is counted in time.
      this.rest = { turn: 0 }; this.fitDistance = null; this.savedFit = null;
      this.spaceKept = null; this.spaceGeometry = null; this.spaceBackdropKept = null; this.drawnLinks = []; this.drawnArcs = [];
      this.spaceInfo = { id: spaceId(options.look), asked: 0, ms: 0, places: 0, error: '', over: {}, routeErrors: 0 };
      this.width = 1; this.height = 1; this.ratio = 1;
      this.selected = ''; this.hover = ''; this.spread = 1; this.motion = false; this.isolated = null; this.savedCamera = null;
      this.keepClear = [];        // boxes, in canvas px, that no caption may cover (the page's overlays)
      this.hit = []; this.labels = []; this.tileLabels = []; this.afterglow = []; this.pulses = new Map(); this.seenLinks = new Set(); this.glowTimer = null;
      this.meshes = new Map();
      this.layers = null; this.noLayers = false; this.overCtx = null; this.dots = null; this.frameNow = 0;      // motion's two layers (draw)
      this.stats = { frames: 0, ms: 0, nodes: 0, links: 0, labels: 0, skipped: 0, offscreen: 0 };
      this.redraw = new Redraw(reasons => this.draw(reasons), options.env);
      if (typeof canvas.addEventListener === 'function') this.bind();
    }

    /* ----- what the page may ask for ----- */
    setModel(model) { this.model = model; this.afterglow = []; this.pulses.clear(); this.seenLinks.clear(); this.isolated = null; this.spaceKept = null; this.spaceGeometry = null; this.redraw.request('data'); }
    /** Returns whether the look's space is another one than before. Then Isolate is released and Separate is off: the page
        goes to the new space's starting view. Between two looks of one space (NEXUS and Glasshouse) nothing else changes. */
    setLook(look) {
      const changed = spaceId(look) !== spaceId(this.look);
      this.look = look; this.meshes.clear(); this.backdropKept = null; this.spaceKept = null; this.spaceGeometry = null; this.spaceBackdropKept = null;
      if (changed) { this.release(); this.spread = 1; delete this.camera.lens; this.rest = { turn: 0 }; this.fitDistance = null; }
      this.spaceInfo = Object.assign({}, this.spaceInfo, { id: spaceId(look), error: '' });
      this.redraw.request('input');
      return changed;
    }
    /**
     * The look's space as it was last asked and built, or null for a look without one and for a space that was refused
     * (both are drawn on the floors). It is asked again only when the model (its object or its rev), the look, the
     * selection, Isolate or Separate differ from the last time: the key is compared here, each time it is read, because
     * the page writes some of those fields itself. The one clock read is the view's own, round the ask and outside it.
     */
    spaced() {
      const look = this.look;
      if (look.space === undefined) return null;
      const kept = this.spaceKept, model = this.model, separated = this.spread !== 1;
      if (kept && kept.model === model && kept.rev === model.rev && kept.look === look && kept.selected === this.selected && kept.isolated === this.isolated && kept.separated === separated) return kept.S;
      const t0 = this.redraw.now(), r = askSpace(look, model, { selected: this.selected, isolated: this.isolated, separated }, this), t1 = this.redraw.now();
      this.spaceKept = { model, rev: model.rev, look, selected: this.selected, isolated: this.isolated, separated, S: r.S };
      // id: the space this look is drawn in now, so 'floors' after a refusal; `error` then names the space and says why.
      this.spaceInfo = { id: r.S ? r.S.id : FLOORS.id, asked: this.spaceInfo.asked + 1, ms: t1 - t0, places: r.S ? r.S.nodes.size : 0, error: r.error, over: r.S ? r.S.over : {}, routeErrors: 0 };
      return r.S;
    }
    setSelected(id) { if (id === this.selected) return; this.selected = id || ''; this.redraw.request('input'); }
    setSpread(spread) { this.spread = spread; this.redraw.request('input'); }
    setMotion(on) { this.motion = !!on; this.pulses.clear(); this.redraw.request('input'); }
    dataChanged() { this.redraw.request('data'); }
    setSize(width, height, ratio) {
      this.width = Math.max(1, width); this.height = Math.max(1, height); this.ratio = ratio || 1;
      this.canvas.width = Math.round(this.width * this.ratio); this.canvas.height = Math.round(this.height * this.ratio);
      this.redraw.request('size');
    }
    resize() { const r = this.canvas.getBoundingClientRect(); this.setSize(r.width, r.height, Math.min(root.devicePixelRatio || 1, 2)); }

    /* ----- camera: moved by the owner only, never by data ----- */
    orbit(yaw, pitch) {
      const W = this.activeWords(); if (W) return this.orbitBy(W, yaw, pitch);      // a space says how far its view turns
      this.camera.yaw += yaw; this.camera.pitch = Math.max(-.1, Math.min(1.5, this.camera.pitch + pitch)); this.redraw.request('input');
    }
    zoom(factor) {
      const W = this.activeWords(); if (W) return this.zoomBy(W, factor);           // and how near it comes
      this.camera.distance = Math.max(260, Math.min(14000, this.camera.distance * factor)); this.redraw.request('input');
    }
    /** Zoom toward the point under the pointer, as a map does (the owner, 30 November 2026): the picture grows round
        (x, y), so zooming in is also a way to reach any part of the scene. With no point, round the middle. */
    zoomAt(factor, x, y) {
      const c = this.camera, before = this.navigationDepth() / (c.lens || 1);
      // An eye inside a scene zooms with its lens. The other views dolly without changing the orbit target.
      if (this.activeWords()?.wheel === 'widen') this.zoom(factor);
      else this.freeZoom(factor);
      const grew = before / (this.navigationDepth() / (c.lens || 1));
      if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(grew - 1) < 1e-9) return;
      // Shift the target in the screen's own plane, so what was under the pointer stays under it.
      this.freePan((x - this.width / 2) * (1 - grew), (y - this.height / 2) * (1 - grew));
    }
    pan(dx, dy) {
      const W = this.activeWords(); if (W) return this.panBy(W, dx, dy);            // and its lens
      const k = this.camera.distance / (Math.min(this.width, this.height) * 1.28), c = this.camera;
      c.target[0] -= dx * k * Math.cos(c.yaw); c.target[2] += dx * k * Math.sin(c.yaw); c.target[1] += dy * k;
      this.redraw.request('input');
    }
    /** Fit the floors of the given columns (default: the columns in use) and the dock into the canvas. */
    frame(cols, withDock) {
      if (this.look.space !== undefined) { const S = this.spaced(); if (S) return this.fitSpace(S); }      // a space says its own box
      const b = L.bounds(cols || this.model.columnsInUse(), this.spread, withDock, this.model), c = this.camera, pad = Math.min(46, this.width * .06);
      c.target = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
      const corners = [];
      for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) corners.push([x, y, z]);
      let lo = 260, hi = 14000;
      for (let i = 0; i < 26; i++) {
        const mid = (lo + hi) / 2;
        const fits = corners.every(p => { const q = project(p, { yaw: c.yaw, pitch: c.pitch, distance: mid, target: c.target }, this.width, this.height); return q && q.x >= pad && q.x <= this.width - pad && q.y >= pad && q.y <= this.height - pad; });
        if (fits) hi = mid; else lo = mid;
      }
      c.distance = hi;
      this.redraw.request('input');
    }
    resetCamera(cols) {
      if (this.look.space !== undefined) {
        const S = this.spaced();
        if (S) {
          const W = S.camera;
          this.camera.yaw = W.start.yaw; this.camera.pitch = W.start.pitch;
          if (W.wheel === 'widen') this.camera.lens = within(1, W.lens);
          this.rest = { turn: 0 };
          return this.fitSpace(S);
        }
      }
      this.camera.yaw = CAMERA.yaw; this.camera.pitch = CAMERA.pitch; this.frame(cols);
    }
    /**
     * Fit a space's box into the canvas: the floors' own search (frame), on the box's corners, or on the points the
     * space gives to be fitted (layout.fit: a round or tilted arrangement fills the canvas). The space's set pose
     * (layout.view) is taken first: its turn, its tilt and what it looks at; a distance it gives is set and not
     * searched. The search runs in the space's zoom range; a space whose wheel widens the view is fitted by its lens.
     */
    fitSpace(S) {
      const W = S.camera, b = S.box, c = this.camera, v = S.view || {}, w = this.width, h = this.height, pad = Math.min(46, w * .06);
      if (v.yaw !== undefined) c.yaw = v.yaw;
      if (v.pitch !== undefined) c.pitch = v.pitch;
      c.target = v.target ? v.target.slice() : W.wheel === 'lean' ? S.center.slice() : [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
      let corners = S.fit;
      if (!corners) { corners = []; for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) corners.push([x, y, z]); }
      const trial = Object.assign({}, c);
      const fits = () => corners.every(p => { const q = projectSpace(p, trial, w, h, W.flat); return q && q.x >= pad && q.x <= w - pad && q.y >= pad && q.y <= h - pad; });
      if (W.wheel === 'widen') {
        // The eye stays where it is: the lens is searched instead. A larger lens is a narrower field, so the largest that fits.
        c.distance = trial.distance = within(v.distance !== undefined ? v.distance : c.distance, W.zoom);
        let lo = W.lens[0], hi = W.lens[1];
        for (let i = 0; i < 26; i++) { trial.lens = (lo + hi) / 2; if (fits()) lo = trial.lens; else hi = trial.lens; }
        c.lens = lo;
      } else if (v.distance !== undefined) c.distance = within(v.distance, W.zoom);
      else {
        let lo = W.zoom[0], hi = W.zoom[1];
        for (let i = 0; i < 26; i++) { trial.distance = (lo + hi) / 2; if (fits()) hi = trial.distance; else lo = trial.distance; }
        c.distance = hi;
      }
      this.fitDistance = c.distance;
      this.redraw.request('input');
    }
    /** Show one session's column and the dock alone, framed on the column; `release` goes back to the camera as it was. */
    isolate(col) {
      if (this.isolated == null) {
        this.savedCamera = { yaw: this.camera.yaw, pitch: this.camera.pitch, distance: this.camera.distance, target: this.camera.target.slice() };
        if (this.camera.lens !== undefined) this.savedCamera.lens = this.camera.lens;
        this.savedFit = this.fitDistance;
      }
      this.isolated = col; this.frame([col], false);
    }
    release() {
      if (this.isolated == null) return false;
      this.isolated = null; this.camera = this.savedCamera; this.savedCamera = null; this.fitDistance = this.savedFit; this.redraw.request('input');
      return true;
    }

    /* ----- the camera's words: a space says how its view moves (LOOKS.md, "The camera's words") -----
     * Every move here is the owner's: a touch gesture, a key, or a selection the owner made. Each is one frame.
     * None asks the space: they read the words and the build as it was last kept.
     */
    /** The words in force: null for a look without a space, and for a space that was refused (both have the floors' camera). */
    activeWords() {
      const look = this.look;
      if (look.space === undefined) return null;
      const kept = this.spaceKept;
      if (kept && kept.look === look) return kept.S ? kept.S.camera : null;
      const space = spaceOf(look);
      return space ? wordsOf(space) : null;
    }
    /** The build as it was last kept (its axis, its centre), or null. */
    builtNow() { const kept = this.spaceKept; return kept && kept.look === this.look ? kept.S : null; }
    /** Turn and tilt by so much, inside the words' limits. */
    turnBy(W, yaw, pitch) {
      const c = this.camera;
      // A free tilt can stand the view on its head: a sideways turn then goes the other way, so the picture follows the hand.
      if (W.tilt === 'free' && Math.cos(c.pitch) < 0) yaw = -yaw;
      if (pitch && W.tilt !== 'locked') c.pitch = W.tilt === 'free' ? c.pitch + pitch : within(c.pitch + pitch, W.tilt);
      if (!yaw || W.turn === 'locked') return;
      if (W.turn === 'quarter') {
        // Counted in the input's distance, never in time: each half radian of turning asked for is one quarter turn.
        this.rest.turn += yaw;
        const n = Math.trunc(this.rest.turn / .5 + (this.rest.turn < 0 ? -1e-9 : 1e-9));
        if (n) { c.yaw += n * Math.PI / 2; this.rest.turn -= n * .5; }
      } else c.yaw = W.turn === 'free' ? c.yaw + yaw : within(c.yaw + yaw, W.turn);
    }
    orbitBy(W, yaw, pitch) { this.turnBy(W, yaw, pitch); this.leanIn(this.builtNow()); this.redraw.request('input'); }
    zoomBy(W, factor) {
      const c = this.camera;
      if (W.wheel === 'widen') c.lens = within((c.lens || 1) / factor, W.lens);      // nearer is a larger lens: a narrower field
      else c.distance = within(c.distance * factor, W.zoom);
      this.leanIn(this.builtNow()); this.redraw.request('input');
    }
    panBy(W, dx, dy) {
      const c = this.camera, k = c.distance / (Math.min(this.width, this.height) * 1.28 * (c.lens || 1));
      c.target[0] -= dx * k * Math.cos(c.yaw); c.target[2] += dx * k * Math.sin(c.yaw); c.target[1] += dy * k;
      this.redraw.request('input');
    }
    /** Wheel word 'lean': the nearer the view is than the last fit, the farther its target stands from the centre toward the viewer. */
    leanIn(S) {
      if (!S || S.camera.wheel !== 'lean' || this.fitDistance == null) return;
      const c = this.camera, near = S.camera.zoom[0], fit = this.fitDistance;
      const by = fit > near ? Math.max(0, Math.min(1, (fit - c.distance) / (fit - near))) * S.lean : 0;
      c.target = [S.center[0] - Math.sin(c.yaw) * by, S.center[1], S.center[2] - Math.cos(c.yaw) * by];
    }
    /** Move the target `by` along the space's axis, its distance along the axis kept inside the axis's ends. */
    alongAxis(S, by) {
      const ax = S && S.axis;
      if (!ax) return false;
      const t = this.camera.target, o = ax.origin, d = ax.dir;
      const s = (t[0] - o[0]) * d[0] + (t[1] - o[1]) * d[1] + (t[2] - o[2]) * d[2], to = within(s + by, [ax.min, ax.max]);
      for (let i = 0; i < 3; i++) t[i] += (to - s) * d[i];
      return true;
    }
    /** How the axis reads on the screen now: across it or upright, and how many screen units one unit of it is (signed, never below a quarter). */
    axisReads(ax) {
      const c = this.camera, cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch), d = ax.dir;
      const x = d[0] * cy - d[2] * sy, y = d[0] * sy * sp + d[1] * cp + d[2] * cy * sp, size = v => (v < 0 ? -1 : 1) * Math.max(.25, Math.abs(v));
      if (Math.abs(x) < 1e-6 && Math.abs(y) < 1e-6) return { upright: false, by: 1 };      // seen end-on: sideways counts
      return Math.abs(x) >= Math.abs(y) ? { upright: false, by: size(x) } : { upright: true, by: size(y) };
    }
    /** One move of a drag word by (dx, dy) pixels. */
    moveBy(W, word, dx, dy) {
      const c = this.camera, S = this.builtNow(), lens = Math.min(this.width, this.height) * 1.28 * (c.lens || 1), k = c.distance / lens;
      if (word === 'pan') return this.panBy(W, dx, dy);
      if (word === 'turn') this.turnBy(W, dx * .006, dy * .005);
      else if (word === 'roll') this.turnBy(W, dx * .006, 0);
      else if (word === 'look') this.turnBy(W, -dx / lens, -dy / lens);      // the eye stays; what is under the pointer stays under it, at every lens
      else if (word === 'ground') {
        // The land follows the hand, and the target keeps its height.
        const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), deep = dy * k / Math.max(.25, Math.sin(c.pitch));
        c.target[0] += -dx * k * cy + deep * sy; c.target[2] += dx * k * sy + deep * cy;
      } else if (word === 'slide' && S && S.axis) {
        // The part of the drag along the axis slides; where the axis lies across the screen, the up-and-down part tilts.
        const reads = this.axisReads(S.axis);
        if (reads.upright) this.alongAxis(S, dy * k / reads.by);
        else { this.alongAxis(S, -dx * k / reads.by); this.turnBy(W, 0, dy * .005); }
      } else return;
      this.leanIn(S); this.redraw.request('input');
    }
    /** A non-mouse drag of (dx, dy) pixels, with the look's alternate action when Shift is held. */
    dragBy(dx, dy, alt) {
      const W = this.activeWords();
      if (!W) { if (alt) this.pan(dx, dy); else this.orbit(dx * .006, dy * .005); return; }
      this.moveBy(W, alt ? W.altDrag : W.drag, dx, dy);
    }
    /** The 'scroll' key action moves the view `px` pixels up the screen, over the ground for a ground drag. */
    scrollBy(W, px) {
      const c = this.camera, k = c.distance / (Math.min(this.width, this.height) * 1.28 * (c.lens || 1));
      const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch);
      if (W.drag === 'ground') { const deep = px * k / Math.max(.25, sp); c.target[0] += deep * sy; c.target[2] += deep * cy; }
      else { c.target[0] += px * k * sy * sp; c.target[1] += px * k * cp; c.target[2] += px * k * cy * sp; }
    }
    /** Wheel word 'step': `n` stops along the axis (a storey at a time), or `n` of its steps when it names no stops. */
    stepBy(S, n) {
      const ax = S.axis, c = this.camera, o = ax.origin, d = ax.dir, way = n < 0 ? -1 : 1;
      for (let i = 0; i < Math.abs(n); i++) {
        if (!ax.stops || !ax.stops.length) { this.alongAxis(S, way * ax.step); continue; }
        const s = (c.target[0] - o[0]) * d[0] + (c.target[1] - o[1]) * d[1] + (c.target[2] - o[2]) * d[2];
        const next = way > 0 ? ax.stops.find(v => v > s + 1e-6) : ax.stops.slice().reverse().find(v => v < s - 1e-6);
        if (next === undefined) {
          if (way > 0 && ax.distance !== undefined) this.fitSpace(S);      // past the highest stop: the whole space again, as F shows it
          break;
        }
        this.alongAxis(S, next - s);
        if (ax.distance !== undefined) c.distance = within(ax.distance, S.camera.zoom);
      }
    }
    /** A camera key: Shift with an arrow, or + = -. With no words, today's keys to the digit. */
    keyStep(key) {
      const W = this.activeWords();
      if (!W) {
        if (key === 'ArrowLeft') this.orbit(-.1, 0); else if (key === 'ArrowRight') this.orbit(.1, 0); else if (key === 'ArrowUp') this.orbit(0, .08); else if (key === 'ArrowDown') this.orbit(0, -.08);
        else if (key === '+' || key === '=') this.zoom(.88); else if (key === '-') this.zoom(1.14);
        return;
      }
      const S = this.builtNow(), c = this.camera;
      if (key === '+' || key === '=' || key === '-') {
        // The camera's wheel word still defines the keyboard action for +, = and -.
        const way = key === '-' ? -1 : 1, lined = S && S.axis;
        if (W.wheel === 'fly' && lined) this.alongAxis(S, way * S.axis.step);
        else if (W.wheel === 'step' && lined) this.stepBy(S, way);
        else if (W.wheel === 'scroll') this.scrollBy(W, way * 60);
        else return this.zoom(way > 0 ? .88 : 1.14);
        this.redraw.request('input');
        return;
      }
      const side = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0, up = key === 'ArrowUp' ? 1 : key === 'ArrowDown' ? -1 : 0, word = W.drag;
      if (!side && !up) return;
      if (side && W.turn === 'quarter') { c.yaw += side * Math.PI / 2; this.leanIn(S); this.redraw.request('input'); return; }
      if (word === 'turn') return this.orbitBy(W, side * .1, up * .08);
      if (word === 'roll') { if (side) this.orbitBy(W, side * .1, 0); return; }
      if (word === 'look') {
        // The head turns the way the arrow points, 60 px sideways and 40 px up or down, at the lens in force.
        const lens = Math.min(this.width, this.height) * 1.28 * (c.lens || 1);
        this.turnBy(W, side * 60 / lens, -up * 40 / lens); this.redraw.request('input');
        return;
      }
      if (word !== 'pan' && word !== 'ground' && word !== 'slide') return;
      // The view moves the way the arrow points: one step of the space's axis where the axis runs that way, else 40 px.
      const reads = S && S.axis ? this.axisReads(S.axis) : null;
      if (reads && (reads.upright ? up : side)) { this.alongAxis(S, (reads.upright ? up : side) * (reads.by < 0 ? -1 : 1) * S.axis.step); this.redraw.request('input'); }
      else if (word === 'slide') { if (up && reads && !reads.upright) this.orbitBy(W, 0, up * .08); }
      else this.moveBy(W, word, -side * 40, up * 40);
    }
    /**
     * Free 3D movement, in every look. These ignore the space's camera words (a locked turn, a flat plan, a tunnel)
     * and they do not lean the target back. Pitch stays short of straight up or down, so the picture never flips.
     * Right and forward are the screen's own directions (`faceBasis`); up is world up.
     */
    freeOrbit(yaw, pitch) {
      const c = this.camera;
      c.yaw += yaw;
      c.pitch = Math.max(-1.55, Math.min(1.55, c.pitch + pitch));
      this.redraw.request('input');
    }
    /** A view inside a scene uses the scene centre for its pan and zoom scale. */
    navigationDepth() {
      const c = this.camera, S = this.builtNow();
      if (c.distance >= 1 || !S) return Math.max(1, c.distance);
      const centre = projectSpace(S.center, c, this.width, this.height, false);
      return centre?.depth ?? Math.max(20, Math.hypot(...S.center.map((value, i) => value - c.target[i])));
    }
    freePan(dx, dy) {
      const c = this.camera, b = faceBasis(c), t = c.target;
      const k = this.navigationDepth() / (Math.min(this.width, this.height) * 1.28 * (c.lens || 1));
      for (let i = 0; i < 3; i++) t[i] += k * (-dx * b.r[i] + dy * b.u[i]);
      this.redraw.request('input');
    }
    freeZoom(factor) {
      this.camera.distance = Math.max(20, Math.min(100000, this.camera.distance * factor));
      this.redraw.request('input');
    }
    freeFly(right, up, forward) {
      const c = this.camera, b = faceBasis(c), k = this.navigationDepth() * 0.08, t = c.target;
      for (let i = 0; i < 3; i++) t[i] += k * (right * b.r[i] + forward * b.f[i]);
      t[1] += k * up;
      this.redraw.request('input');
    }
    /**
     * The owner selected `id` (or nothing, ''): the view does what the space's `select` word says, in one frame. The
     * page calls this after setSelected, and only for a selection the owner made (in the scene, by keys, in the
     * list): never for one that comes from data. A look without a space, and the word 'none', move nothing.
     */
    focus(id) {
      if (this.look.space === undefined) return;
      const S = this.spaced();
      if (!S || S.camera.select === 'none') return;
      const W = S.camera, c = this.camera, word = W.select, rec = id ? S.nodes.get(id) : null, mid = rec ? rec.mid : null, center = S.center;
      // A turn and a tilt as the words allow them: a locked one stays, a range holds.
      const aim = (yaw, pitch) => {
        if (W.turn !== 'locked') c.yaw = Array.isArray(W.turn) ? within(yaw, W.turn) : yaw;
        if (W.tilt !== 'locked') c.pitch = Array.isArray(W.tilt) ? within(pitch, W.tilt) : pitch;
      };
      if (word === 'pivot') c.target = (mid || center).slice();                 // the view turns round it; the eye moves with it
      else if (word === 'face') {
        // The scene turns so that the node is on the viewer's side of the centre.
        const d = mid && normal([mid[0] - center[0], mid[1] - center[1], mid[2] - center[2]]);
        if (!d) return;
        aim(Math.atan2(-d[0], -d[2]), Math.asin(d[1])); c.target = center.slice();
      } else if (word === 'behind') {
        // For an agent: the eye stands behind it, looking past it at the centre.
        if (!rec || rec.n.cls !== 'agent') return;
        const x = mid[0] - center[0], z = mid[2] - center[2], far = Math.hypot(x, z);
        if (!(far > 0)) return;
        aim(Math.atan2(-x, -z), .3); c.target = center.slice(); c.distance = within(far + 260, W.zoom);
      } else if (word === 'aim') {
        // The eye stays: the view turns to the node (or to the centre), which becomes what it looks at.
        const to = mid || center, cp = Math.cos(c.pitch);
        const eye = [c.target[0] - c.distance * cp * Math.sin(c.yaw), c.target[1] + c.distance * Math.sin(c.pitch), c.target[2] - c.distance * cp * Math.cos(c.yaw)];
        const v = [to[0] - eye[0], to[1] - eye[1], to[2] - eye[2]], far = Math.hypot(v[0], v[1], v[2]);
        if (!(far > 1e-6)) return;
        aim(Math.atan2(v[0], v[2]), Math.asin(-v[1] / far)); c.target = to.slice(); c.distance = within(far, W.zoom);
      } else {
        // 'focus': the pose the space worked out for this selection (layout.focus). The fields it gives; the others stay.
        const p = S.focus;
        if (!p) return;
        aim(p.yaw !== undefined ? p.yaw : c.yaw, p.pitch !== undefined ? p.pitch : c.pitch);
        if (p.target) c.target = p.target.slice();
        if (p.distance !== undefined) c.distance = within(p.distance, W.zoom);
      }
      this.leanIn(S); this.redraw.request('input');
    }

    /* ----- what a node looks like: class decides mesh and colour, state decides only the mark ----- */
    /** The provider of an agent, a subagent, or a stack of subagents: its own, else its session's. */
    providerOf(n) {
      if (n.cls !== 'stack' && typeof n.kind === 'string' && Object.prototype.hasOwnProperty.call(PROVIDERS, n.kind)) return n.kind;
      const key = n.owner || this.model.columns[n.col] || '';
      return String(key).split(':')[0];
    }
    /** An agent and its subagents are coloured by provider; every other class has its own colour. */
    colorOf(n) {
      const pal = this.look.palette, cls = n.cls === 'stack' ? n.of : n.cls;
      if (toolKind(n)) return TOOL_KINDS[n.toolClass].color;
      if (cls !== 'agent' && cls !== 'subagent') return pal.cls[cls];
      const kind = this.providerOf(n);
      return (pal.provider && Object.prototype.hasOwnProperty.call(pal.provider, kind) && pal.provider[kind]) || pal.cls[cls];
    }
    visual(n) {
      return {
        mesh: n.cls === 'stack' ? 'stack' : n.cls === 'resource' ? 'resource.' + n.kind : toolKind(n) ? 'tool.' + n.toolClass : n.cls,
        color: this.colorOf(n),
        badge: M.STATES[n.status] ? M.STATES[n.status].shape : '',
        outline: n.cls === 'agent' && n.status === 'done' ? 'dashed' : 'solid',
        size: n.cls === 'resource' ? 1 + Math.min(MAX_GROWTH, Math.log2(1 + n.touches) * .16) : 1      // a resource grows with its touch count
      };
    }
    meshFor(key) {
      let mesh = this.meshes.get(key);
      if (!mesh) {
        mesh = lookMesh(this.look, key);
        mesh.height = Math.max(...mesh.vertices.map(v => v[1]));
        this.meshes.set(key, mesh);
      }
      return mesh;
    }
    captionOf(n, full) {
      // An agent is named by its model and effort, never its provider. Until its model is known, by its tab's title, else
      // "session" (its folder's name is a code more often than a word). The title shows under the model once zoomed in.
      const header = n.cls === 'agent' ? this.headerOf(n) || (this.titleOf(n) ? '' : 'session') : '';
      const name = n.cls === 'agent' ? header : full ? n.label : n.short || n.label;
      const text = n.cls === 'agent' && !header ? this.titleOf(n, TITLE_RESTING) : this.look.caption(name || ''), max = full ? 64 : n.cls === 'agent' ? 40 : 22;
      return text.length > max ? text.slice(0, max - 1) + '…' : text;
    }
    /** An agent's model and effort, as "Opus 5.5 · xhigh". '' while its model is not known. */
    headerOf(n) {
      const model = modelName(n.model), effort = typeof n.effort === 'string' ? n.effort.trim() : '';
      return model ? model + (effort ? ' · ' + effort : '') : '';
    }
    /** The title of an agent's tab, as written, cut to `max` characters. '' when there is none. */
    titleOf(n, max = TITLE_SHOWN) {
      const text = n.cls === 'agent' && typeof n.title === 'string' ? n.title.trim() : '';
      return text.length > max ? text.slice(0, max - 1) + '…' : text;
    }
    /** What an agent is at: its newest open call, or else its last call and whether it failed. '' before its first call. */
    doingOf(n) {
      const s = n.cls === 'agent' && this.model.sessions ? this.model.sessions.get(n.owner) : null;
      if (!s) return '';
      const open = [...s.calls.values()].pop(), target = open && this.model.nodes.get(open.target);
      const last = s.history[s.history.length - 1];
      const text = target ? 'now: ' + (target.cls === 'mcp' ? [target.server, open.port].filter(Boolean).join(' / ') : target.label)
        : last ? 'last: ' + last.what + (last.ok === false ? ' (failed)' : '') : '';
      return text.length > TITLE_SHOWN ? text.slice(0, TITLE_SHOWN - 1) + '…' : text;
    }
    detailOf(n) {
      const state = M.STATES[n.status].name;
      if (n.cls === 'agent') return state + (n.open ? ' / ' + n.open + ' open' : '');
      if (n.cls === 'subagent') return state;
      if (n.cls === 'tool') return n.calls + (n.calls === 1 ? ' call' : ' calls') + (n.status === 'rest' ? '' : ' / ' + state);
      if (n.cls === 'mcp') return n.calls + (n.calls === 1 ? ' call' : ' calls') + ' / ' + n.ports.size + (n.ports.size === 1 ? ' tool' : ' tools') + (n.status === 'rest' ? '' : ' / ' + state);
      if (n.cls === 'resource') return 'read ' + n.reads + ' / write ' + n.writes + (n.searches ? ' / search ' + n.searches : '');
      return 'folded' + (n.open ? ' / ' + n.open + ' in use' : '');
    }

    /* ----- one frame -----
     * With motion off, the scene is drawn on the canvas. With motion on, the scene is drawn in two kept layers, `under`
     * (the ground to the calls) and `over` (the nodes and the captions), and the canvas is the two put together with the
     * travelling dots between them, where a call's own frame drew its dot. A frame asked for by motion alone then mends
     * only the small squares round each dot, where it was and where it is now: the same picture at the display's rate,
     * without drawing the whole scene again for every display frame.
     */
    draw(reasons) {
      const layers = this.motion ? this.motionLayers() : (this.layers = null);
      if (!layers) return this.drawScene(reasons);
      if (layers.fresh && reasons && reasons.size === 1 && reasons.has('motion')) return this.drawDots(reasons, layers);
      const main = this.ctx, under = layers.under, over = layers.over;
      over.ctx.setTransform(1, 0, 0, 1, 0, 0); over.ctx.clearRect(0, 0, over.canvas.width, over.canvas.height);
      this.ctx = under.ctx; this.overCtx = over.ctx; this.dots = [];
      let dots;
      try { this.drawScene(reasons); }
      finally { dots = this.dots; this.ctx = main; this.overCtx = null; this.dots = null; }
      main.setTransform(1, 0, 0, 1, 0, 0); main.globalAlpha = 1;
      main.drawImage(under.canvas, 0, 0);
      main.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
      layers.shown = [];
      for (const d of dots) { const q = this.paintDot(main, d, this.frameNow); if (q) layers.shown.push(q); }
      main.setTransform(1, 0, 0, 1, 0, 0); main.globalAlpha = 1;
      main.drawImage(over.canvas, 0, 0);
      layers.dots = dots; layers.fresh = true;
    }
    /** The two layers of motion, the canvas's size, made once while motion is on. Null where a canvas cannot be made: then every frame draws the scene. */
    motionLayers() {
      const cw = this.canvas.width, ch = this.canvas.height;
      let L = this.layers;
      if (!L) {
        if (this.noLayers) return null;
        const make = () => {
          try {
            const canvas = typeof root.OffscreenCanvas === 'function' ? new root.OffscreenCanvas(cw, ch)
              : root.document && typeof root.document.createElement === 'function' ? Object.assign(root.document.createElement('canvas'), { width: cw, height: ch }) : null;
            const ctx = canvas && canvas.getContext('2d');
            return ctx ? { canvas, ctx } : null;
          } catch { return null; }
        };
        const under = make(), over = under && make();
        if (!over) { this.noLayers = true; return null; }
        L = this.layers = { under, over, dots: [], shown: [], fresh: false };
      }
      if (L.under.canvas.width !== cw || L.under.canvas.height !== ch) {
        for (const layer of [L.under, L.over]) { layer.canvas.width = cw; layer.canvas.height = ch; }
        L.fresh = false;
      }
      return L;
    }
    /** One travelling dot, at `now`, in the canvas's current transform. Returns where it stands, or null when it does not. */
    paintDot(ctx, d, now) {
      const q = d.at(now - d.pulse);
      if (!q) return null;
      ctx.globalAlpha = 1; ctx.fillStyle = d.color; ctx.beginPath(); ctx.arc(q.x, q.y, 3, 0, TAU); ctx.fill();
      return q;
    }
    /** A frame of motion alone: each square round a dot, where it was and where it is now, is the under layer, the dots, and the over layer again. */
    drawDots(reasons, layers) {
      const started = this.redraw.now(), now = started, ctx = this.ctx, r = this.ratio, cw = this.canvas.width, ch = this.canvas.height;
      const live = layers.dots.filter(d => now - d.pulse < GLOW_MS);
      const squares = [];
      for (const q of layers.shown.concat(live.map(d => d.at(now - d.pulse)))) {
        if (!q) continue;
        const x = Math.max(0, Math.floor((q.x - DOT_ROOM) * r)), y = Math.max(0, Math.floor((q.y - DOT_ROOM) * r));
        const w = Math.min(cw, Math.ceil((q.x + DOT_ROOM) * r)) - x, h = Math.min(ch, Math.ceil((q.y + DOT_ROOM) * r)) - y;
        if (w > 0 && h > 0) squares.push([x, y, w, h]);
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
      for (const [x, y, w, h] of squares) ctx.drawImage(layers.under.canvas, x, y, w, h, x, y, w, h);
      ctx.setTransform(r, 0, 0, r, 0, 0);
      layers.shown = [];
      for (const d of live) { const q = this.paintDot(ctx, d, now); if (q) layers.shown.push(q); }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
      for (const [x, y, w, h] of squares) ctx.drawImage(layers.over.canvas, x, y, w, h, x, y, w, h);
      layers.dots = live;
      // Step 6 of a frame, for the pulses: frames in a row only while one is travelling.
      let moving = false;
      for (const [id, at] of this.pulses) { if (now - at < GLOW_MS) moving = true; else this.pulses.delete(id); }
      if (moving) this.redraw.request('motion');
      this.stats = Object.assign({}, this.stats, { frames: this.redraw.frames, ms: this.redraw.now() - started });
      if (this.onFrame) this.onFrame(this.stats, reasons);
    }
    drawScene(reasons) {
      if (this.look.space !== undefined) { const S = this.spaced(); if (S) return this.drawSpace(reasons, S); }      // a look with a space: drawSpace, below
      const started = this.redraw.now(), ctx = this.ctx, w = this.width, h = this.height, model = this.model, look = this.look, pal = look.palette, spread = this.spread;
      const P = frameProjection(this.camera, w, h);
      const seg = (a, b) => { if (a && b) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); } };
      const stroke = (color, alpha, width, dash) => { ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash || NO_DASH); ctx.stroke(); };
      const shown = col => this.isolated == null || col === this.isolated || col === L.DOCK;

      ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
      this.groundError = paintGround(ctx, pal, w, h);      // the flat palette.bg, or the look's ground (a still gradient)
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';

      /* 1. Floors: one tile for each column on each floor it has. A tile never changes place or height. */
      const cols = [L.DOCK].concat(model.columnsInUse()).filter(shown), placed = this.keepClear.map(b => Object.assign({}, b)), titles = [];
      const origins = new Map(cols.map(col => [col, L.columnOrigin(col, model)]));
      this.drawBackdrop(cols);                             // the look's still backdrop, behind everything
      for (const floor of L.FLOORS) {
        // A floor has its class's colour, except the agents' floor: agents are coloured by provider, so their floor is a
        // neutral one that no provider's colour runs into.
        const color = (pal.floor && pal.floor[floor]) || pal.cls[floor], tiles = cols.filter(col => L.floorsOf(col).includes(floor)).map(col => L.tile(col, floor, spread, model).map(P));
        if (pal.floorFill) {
          ctx.globalAlpha = pal.floorFill; ctx.fillStyle = color; ctx.beginPath();
          for (const t of tiles) if (t.every(Boolean)) { ctx.moveTo(t[0].x, t[0].y); for (let i = 1; i < 4; i++) ctx.lineTo(t[i].x, t[i].y); ctx.closePath(); }
          ctx.fill();
        }
        ctx.beginPath();
        for (const t of tiles) for (let i = 0; i < 4; i++) seg(t[i], t[(i + 1) % 4]);
        stroke(color, pal.floorLine, 1);
        ctx.beginPath();                                   // the slot grid, faint
        for (const col of cols) {
          if (!L.floorsOf(col).includes(floor)) continue;
          const o = origins.get(col), y = L.floorY(floor, spread, model), half = L.CELL / 2;
          for (const k of [-L.SLOT_PITCH / 2, L.SLOT_PITCH / 2]) { seg(P([o[0] + k, y, o[1] - half]), P([o[0] + k, y, o[1] + half])); seg(P([o[0] - half, y, o[1] + k]), P([o[0] + half, y, o[1] + k])); }
        }
        stroke(color, pal.floorLine * .3, .6);
        const first = cols.find(col => L.floorsOf(col).includes(floor));
        let named = 0;
        if (floor === 'agent') {
          // The tile an agent stands on is labelled with the workspace it works in: the window's title, never a key.
          for (const col of cols) {
            if (col === L.DOCK) continue;
            const agent = model.nodes.get('a:' + model.columns[col]), name = agent && typeof agent.space === 'string' ? agent.space.trim() : '';
            if (!name) continue;
            const tile = L.tile(col, floor, spread, model), at = P(tile[0]), end = P(tile[1]);
            // Room: the tile's front edge and the gap to the next column, so two neighbours' names never run into each other.
            titles.push({ floor, color, at, text: look.caption(name), room: at && end ? Math.max(24, (end.x - at.x) * (L.PITCH / L.CELL) - 8) : 0 });
            named++;
          }
        }
        // A hub that names no workspace (version 0.1.0) leaves the floor its own title.
        if (!named && first !== undefined) titles.push({ floor, color, at: P(L.tile(first, floor, spread, model)[0]) });
      }
      ctx.beginPath();                                     // the posts that make a column read as one thing
      for (const col of cols) {
        if (col === L.DOCK) continue;
        const top = L.tile(col, 'agent', spread, model), bottom = L.tile(col, 'resource', spread, model);
        for (let i = 0; i < 4; i++) seg(P(top[i]), P(bottom[i]));
      }
      stroke(pal.line, pal.post, .7);
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      const k = captionScale(look), px = size => size * k + 'px ';      // a look may raise the captions' size; everything of a caption grows with it
      const fit = (text, room) => {
        if (ctx.measureText(text).width <= room) return text;
        let cut = text;
        while (cut.length > 3 && ctx.measureText(cut + '…').width > room) cut = cut.slice(0, -1);
        return cut + '…';
      };
      this.tileLabels = [];
      for (const t of titles) {
        if (!t.at) continue;
        ctx.font = px(t.text ? 10 : 9) + look.font;
        const text = t.text ? fit(t.text, t.room) : L.FLOOR_TITLE[t.floor], box = { x: t.at.x - 2, y: t.at.y + 4, w: ctx.measureText(text).width + 4, h: 12 * k };
        if (placed.some(b => overlap(b, box))) continue;
        // A workspace's name is a label to be read, so it has the captions' colour; a floor's own title has the floor's.
        ctx.globalAlpha = t.text ? 1 : .85; ctx.fillStyle = t.text ? pal.caption : t.color; ctx.fillText(text, box.x + 2, box.y + 9.5 * k);
        placed.push(box);
        if (t.text) this.tileLabels.push({ text, x: box.x, y: box.y, w: box.w, h: box.h });
      }

      /* 2. Where every standing node is on screen. */
      const vis = new Map();
      const camera = this.camera;
      const pose = [w, h, camera.yaw, camera.pitch, camera.distance, ...camera.target].join('|');
      if (pose !== this.floorPose) { this.floorPose = pose; this.floorGeometry = new WeakMap(); }
      let offscreen = 0;
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n.col)) continue;
        const v = this.visual(n), mesh = this.meshFor(v.mesh), base = L.position(n, spread, model, origins.get(n.col)), k = v.size;
        // A live update often moves just one node. Keep the projected corners and hit area of its stationary neighbours.
        let item = this.floorGeometry.get(n);
        if (!item || item.mesh !== mesh || item.k !== k || base.some((coordinate, axis) => coordinate !== item.base[axis])) {
          const pts = mesh.vertices.map(q => P([base[0] + q[0] * k, base[1] + q[1] * k, base[2] + q[2] * k]));
          const c = P([base[0], base[1] + mesh.height * k / 2, base[2]]);
          if (!c || pts.some(q => !q)) continue;
          let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
          for (const q of pts) { if (q.x < minX) minX = q.x; if (q.x > maxX) maxX = q.x; if (q.y < minY) minY = q.y; if (q.y > maxY) maxY = q.y; }
          item = { n, mesh, base, k, pts, c, hull: hull(pts), minX, maxX, minY, maxY };
          this.floorGeometry.set(n, item);
        }
        item.v = v;
        if (item.c.x < 0 || item.c.x > w || item.c.y < 0 || item.c.y > h) offscreen++;
        vis.set(n.id, item);
      }
      const middle = item => [item.base[0], item.base[1] + item.mesh.height * item.k / 2, item.base[2]];
      const portAt = (item, name) => {
        const index = [...item.n.ports.keys()].indexOf(name);
        if (index < 0 || index >= M.PORT_CAP) return null;
        const a = -Math.PI / 2 + index / M.PORT_CAP * TAU, y = item.base[1] + item.mesh.height / 2;
        return [[item.base[0] + Math.cos(a) * 19, y, item.base[2] + Math.sin(a) * 19], [item.base[0] + Math.cos(a) * 28, y, item.base[2] + Math.sin(a) * 28]];
      };

      /* 3 to 6: calls, nodes, captions and what is left to do (drawRest). The selected node's column is read first. */
      const chosen = model.nodes.get(this.selected), near = chosen && chosen.col !== L.DOCK ? chosen.col : null;
      this.drawRest(reasons, null, { started, P, vis, offscreen, placed, k, px, middle, portAt, reference: Math.min(w, h) * 1.28 / this.camera.distance,
        near: n => n.col === near, third: item => (item.n.cls === 'agent' ? 1 : item.n.slot % 3) });
    }

    /** Ask for one frame when the oldest trace of an ended call is due to go, and only if it is still on screen then. */
    armGlow() {
      if (this.glowTimer !== null || !this.afterglow.length) return;
      const wait = Math.min(...this.afterglow.map(g => g.until)) - this.redraw.now() + 4;
      this.glowTimer = this.redraw.setTimeout(() => {
        this.glowTimer = null;
        const now = this.redraw.now();
        if (this.afterglow.some(g => g.until <= now)) this.redraw.request('decay'); else this.armGlow();
      }, Math.max(1, wait));
    }

    /**
     * The look's backdrop, behind the floors. The look is asked for it once for these columns and this floor spacing; after
     * that a frame only projects what was kept: one path for each item, whatever the number of segments in it.
     */
    drawBackdrop(cols) {
      const look = this.look;
      if (typeof look.backdrop !== 'function') { this.backdropKept = null; this.backdropInfo = null; return; }
      const key = cols.join(',') + '|' + this.spread;
      let kept = this.backdropKept;
      if (!kept || kept.look !== look || kept.key !== key) {
        let items = [], error = '';
        try { items = look.backdrop(backdropScene(cols, this.spread)); } catch (e) { error = String(e && e.message || e); }      // a look's mistake must not stop the scene
        kept = this.backdropKept = Object.assign(compileBackdrop(items, look.palette), { look, key });
        this.backdropInfo = Object.assign({}, kept.count, { over: kept.over, error });
      }
      const ctx = this.ctx, c = this.camera, w = this.width, h = this.height, hw = w / 2, hh = h / 2, lens = Math.min(w, h) * 1.28;
      const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch), tx = c.target[0], ty = c.target[1], tz = c.target[2], far = c.distance;
      for (const op of kept.ops) {
        if (op.kind === 'text') {
          const q = project(op.at, c, w, h);
          if (!q) continue;
          ctx.globalAlpha = op.alpha; ctx.fillStyle = op.color; ctx.font = op.size + 'px ' + look.font; ctx.textAlign = op.align; ctx.textBaseline = 'alphabetic';
          ctx.fillText(op.text, q.x, q.y);
          continue;
        }
        const xyz = op.xyz;
        ctx.beginPath();
        if (op.kind === 'lines') {
          let at = 0;
          for (const points of op.runs) {
            let pen = false;
            for (let i = 0; i < points; i++, at += 3) {
              const x = xyz[at] - tx, y = xyz[at + 1] - ty, z = xyz[at + 2] - tz, rx = x * cy - z * sy, rz = x * sy + z * cy, depth = -y * sp + rz * cp + far;
              if (depth < 20) { pen = false; continue; }
              const scale = lens / depth, sx = hw + rx * scale, sy2 = hh - (y * cp + rz * sp) * scale;
              if (pen) ctx.lineTo(sx, sy2); else { ctx.moveTo(sx, sy2); pen = true; }
            }
          }
          ctx.globalAlpha = op.alpha; ctx.strokeStyle = op.color; ctx.lineWidth = op.width; ctx.setLineDash(op.dash); ctx.stroke();
        } else {
          for (let at = 0; at < xyz.length; at += 3) {
            const x = xyz[at] - tx, y = xyz[at + 1] - ty, z = xyz[at + 2] - tz, rx = x * cy - z * sy, rz = x * sy + z * cy, depth = -y * sp + rz * cp + far;
            if (depth < 20) continue;
            const scale = lens / depth, sx = hw + rx * scale, sy2 = hh - (y * cp + rz * sp) * scale;
            ctx.moveTo(sx + op.size, sy2); ctx.arc(sx, sy2, op.size, 0, TAU);
          }
          ctx.globalAlpha = op.alpha; ctx.fillStyle = op.color; ctx.fill();
        }
      }
      ctx.globalAlpha = 1; ctx.setLineDash(NO_DASH);
    }

    /* ----- one frame of a look that has a space -----
     * The twin of `draw`: the same steps in the same order, with the same names, and steps 3 to 6 are the same
     * method (drawRest). It differs only where a mark "space: n" stands, so the two can be read side by side. `S` is
     * the kept build (askSpace): a frame asks the look nothing and only projects.
     */
    drawSpace(reasons, S) {
      const started = this.redraw.now(), ctx = this.ctx, w = this.width, h = this.height, look = this.look, pal = look.palette;
      const flat = S.camera.flat, P = frameProjection(this.camera, w, h, flat, this.camera.lens || 1);
      const seg = (a, b) => { if (a && b) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); } };
      const stroke = (color, alpha, width, dash) => { ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash || NO_DASH); ctx.stroke(); };

      ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
      this.groundError = paintGround(ctx, pal, w, h);      // the flat palette.bg, or the look's ground (a still gradient)
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';

      /* 1. No floors: the look's still backdrop, then the space's scenery, then its labels.            space: 2 */
      const placed = this.keepClear.map(b => Object.assign({}, b));
      this.drawSpaceBackdrop(S);
      this.drawOps(S.ops, flat);
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      const k = captionScale(look), px = size => size * k + 'px ';      // a look may raise the captions' size; everything of a caption grows with it
      const fit = (text, room) => {
        if (ctx.measureText(text).width <= room) return text;
        let cut = text;
        while (cut.length > 3 && ctx.measureText(cut + '…').width > room) cut = cut.slice(0, -1);
        return cut + '…';
      };
      this.tileLabels = [];
      this.drawLabels(S, placed, k, px, fit, P);

      /* 2. Where every placed node is on screen: its world corners were worked out when the space was asked.   space: 3 */
      const fb = S.faces ? faceBasis(this.camera) : null, camera = this.camera;
      const pose = [w, h, camera.yaw, camera.pitch, camera.distance, camera.lens, ...camera.target].join('|');
      if (this.spaceGeometry?.S !== S || this.spaceGeometry.pose !== pose) {
        this.spaceGeometry = { S, pose, ...this.projectSpaceNodes(S, P, fb) };
      }
      const { vis, offscreen, order } = this.spaceGeometry;
      const middle = item => item.rec.mid;                                                    /* space: 4 */
      const portAt = (item, name) => {                                                        /* space: 5 */
        const index = [...item.n.ports.keys()].indexOf(name);
        if (index < 0 || index >= M.PORT_CAP) return null;
        if (item.rec.ports) return item.rec.ports[index];
        if (!item.rec.face) return null;
        // A mark that faces the viewer has its ports round it on the screen, port 0 at the bottom.
        const a = -Math.PI / 2 + index / M.PORT_CAP * TAU, x = Math.cos(a), y = Math.sin(a), at = item.rec.at;
        return [19, 28].map(r => [at[0] + r * (x * fb.r[0] + y * fb.u[0]), at[1] + r * (x * fb.r[1] + y * fb.u[1]), at[2] + r * (x * fb.r[2] + y * fb.u[2])]);
      };

      /* 3 to 6: drawRest, as for the floors. The scale at what the view looks at: an eye that stands at its target
         (distance 0) reads the scale at the space's centre.                                                   space: 11 */
      const far = flat || this.camera.distance >= 1 ? this.camera.distance : (P(S.center) || { depth: 1 }).depth;
      this.drawRest(reasons, S, { started, P, vis, offscreen, order, placed, k, px, middle, portAt, reference: Math.min(w, h) * 1.28 * (this.camera.lens || 1) / Math.max(1, far),
        near: n => S.near.has(n.id), third: item => item.rec.side + 1 });                     /* space: 9, 10 */
    }

    projectSpaceNodes(S, P, fb) {
      const vis = new Map(), w = this.width, h = this.height;
      let offscreen = 0;
      for (const n of this.model.nodes.values()) {
        const rec = S.nodes.get(n.id);
        if (!rec) continue;
        const mesh = rec.mesh, at = rec.at, size = rec.k;
        let pts;
        if (rec.face === 'lie') pts = mesh.vertices.map(q => P([at[0] + size * (q[0] * fb.r[0] - q[1] * fb.f[0] + q[2] * fb.u[0]), at[1] + size * (q[0] * fb.r[1] - q[1] * fb.f[1] + q[2] * fb.u[1]), at[2] + size * (q[0] * fb.r[2] - q[1] * fb.f[2] + q[2] * fb.u[2])]));
        else if (rec.face) { const half = mesh.height / 2; pts = mesh.vertices.map(q => P([at[0] + size * (q[0] * fb.r[0] + (q[1] - half) * fb.u[0] + q[2] * fb.f[0]), at[1] + size * (q[0] * fb.r[1] + (q[1] - half) * fb.u[1] + q[2] * fb.f[1]), at[2] + size * (q[0] * fb.r[2] + (q[1] - half) * fb.u[2] + q[2] * fb.f[2])])); }
        else pts = rec.verts.map(P);
        const c = P(rec.mid);
        if (!c || pts.some(q => !q)) continue;
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const q of pts) { if (q.x < minX) minX = q.x; if (q.x > maxX) maxX = q.x; if (q.y < minY) minY = q.y; if (q.y > maxY) maxY = q.y; }
        if (c.x < 0 || c.x > w || c.y < 0 || c.y > h) offscreen++;
        vis.set(n.id, { n, v: rec.v, mesh, base: at, k: size, rec, pts, c, hull: hull(pts), minX, maxX, minY, maxY });
      }
      return { vis, offscreen, order: [...vis.values()].sort((a, b) => b.c.depth - a.c.depth) };
    }

    /**
     * Steps 3 to 6 of a frame, for the floors (draw, S null) and for a space (drawSpace, S its kept build): calls,
     * nodes, captions and what is left to do. What differs between the two comes in `f`: the projection P, the nodes
     * on screen (vis), where a call meets a node (middle, portAt), the scale captions are read at (reference), the
     * nodes read first (near) and the side a caption tries first (third). The "space: n" marks are where S is used.
     */
    drawRest(reasons, S, f) {
      let ctx = this.ctx;          // the canvas, or with motion on the under layer until step 4 and the over layer from there
      const w = this.width, h = this.height, model = this.model, look = this.look, pal = look.palette;
      const { started, P, vis, offscreen, placed, k, px, middle, portAt } = f;
      const seg = (a, b) => { if (a && b) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); } };
      const stroke = (color, alpha, width, dash) => { ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash || NO_DASH); ctx.stroke(); };

      /* 3. Calls: a link exists only while its call is open. Clash arcs join two agents' copies of a file both wrote. */
      const busy = new Set(), now = started;
      this.frameNow = now;
      for (const link of model.takeClosed()) this.afterglow.push({ link, until: now + GLOW_MS });
      this.afterglow = this.afterglow.filter(g => g.until > now);
      let links = 0;
      this.drawnLinks = []; this.drawnArcs = [];
      const drawLink = (link, faded) => {
        const a = vis.get(model.visibleId(link.from)), b = vis.get(model.visibleId(link.to));
        if (!a || !b || a === b) return;
        const color = pal.cls[link.kind === 'touch' ? 'resource' : link.kind];
        const dash = faded ? [2, 6] : link.kind === 'touch' ? (link.op === 'read' ? [5, 4] : link.op === 'search' ? [1, 4] : link.op === 'unknown' ? [7, 3, 1, 3] : NO_DASH) : NO_DASH;
        const width = faded ? 1 : link.kind === 'touch' ? 1.5 : 1.9, pulse = faded ? undefined : this.pulses.get(link.id), moving = pulse !== undefined && now - pulse < GLOW_MS;
        const route = S ? S.routeFor(link, a.rec, b.rec) : null;                              /* space: 6 */
        let mid = null, end, before, along = null;      // along(ms): where the pulse stands that long after it set out
        if (!route) {
          // The default: today's line, from the ends' middles; an MCP call arches to its port's tip.
          const from = middle(a);
          let to = middle(b);
          if (link.kind === 'mcp' && b.n.cls === 'mcp') { const port = portAt(b, link.port); if (port) to = port[1]; }
          const curved = link.kind === 'mcp', steps = curved ? 14 : 1, lift = curved ? 46 : 0;
          ctx.beginPath();
          let prev = P(from);
          for (let i = 1; i <= steps; i++) { const next = P(curved ? arch(from, to, i / steps, lift) : to); seg(prev, next); if (i === Math.ceil(steps / 2)) mid = prev && next ? { x: (prev.x + next.x) / 2, y: (prev.y + next.y) / 2 } : null; prev = next; }
          stroke(color, faded ? .55 : .95, width, dash);
          end = P(to); before = P(curved ? arch(from, to, 1 - 1 / steps, lift) : from);
          if (moving) along = ms => P(curved ? arch(from, to, ms / GLOW_MS, lift) : from.map((value, i) => value + (to[i] - value) * ms / GLOW_MS));
        } else {
          // The space's route: one path along its points. The marks stand at its middle; the pulse travels its length.
          const points = route.points, count = points.length, on = points.map(P), half = Math.ceil((count - 1) / 2);
          ctx.beginPath();
          for (let i = 1; i < count; i++) seg(on[i - 1], on[i]);
          if (on[half - 1] && on[half]) mid = { x: (on[half - 1].x + on[half].x) / 2, y: (on[half - 1].y + on[half].y) / 2 };
          stroke(color, faded ? .55 : .95, width * route.weight, dash);
          end = on[count - 1]; before = on[count - 2];
          if (moving) {
            const far = (p, q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
            let whole = 0;
            for (let i = 1; i < count; i++) whole += far(points[i - 1], points[i]);
            along = ms => {
              let left = whole * ms / GLOW_MS, at = points[count - 1];
              for (let i = 1; i < count; i++) {
                const step = far(points[i - 1], points[i]);
                if (left <= step) { const t = step > 0 ? left / step : 0; at = points[i - 1].map((value, j) => value + (points[i][j] - value) * t); break; }
                left -= step;
              }
              return P(at);
            };
          }
        }
        if (!faded && link.kind === 'touch' && link.op === 'write' && end && before) {          // a write points at what it wrote
          const ang = Math.atan2(end.y - before.y, end.x - before.x), back = Math.min(14, Math.hypot(end.x - before.x, end.y - before.y) * .4);
          const tip = { x: end.x - Math.cos(ang) * back, y: end.y - Math.sin(ang) * back };
          ctx.setLineDash(NO_DASH); ctx.fillStyle = color; ctx.globalAlpha = 1; ctx.beginPath();
          ctx.moveTo(tip.x, tip.y); ctx.lineTo(tip.x - Math.cos(ang - .5) * 7, tip.y - Math.sin(ang - .5) * 7); ctx.lineTo(tip.x - Math.cos(ang + .5) * 7, tip.y - Math.sin(ang + .5) * 7); ctx.closePath(); ctx.fill();
        }
        if (mid && faded && link.ok === false) drawBadge(ctx, 'cross', mid.x, mid.y, 4, pal.state.failed, pal.bg);
        if (mid && !faded && link.unclear) drawBadge(ctx, 'diamond', mid.x, mid.y, 4, pal.state.unclear, pal.bg);
        if (!faded) {
          links++; busy.add(a.n.id); busy.add(b.n.id); this.drawnLinks.push(link.id);
          // With motion's layers the dot is drawn between them, after this frame (draw); else here, over its call.
          if (along) { const d = { at: along, pulse, color }; if (this.dots) this.dots.push(d); else this.paintDot(ctx, d, now); }
        }
      };
      for (const [key, arc] of model.arcs) {
        const a = vis.get(model.visibleId(arc.a)), b = vis.get(model.visibleId(arc.b));
        if (!a || !b || a === b) continue;
        const id = arc.id !== undefined ? arc.id : key, route = S ? S.routeFor({ kind: 'clash', id, a: arc.a, b: arc.b }, a.rec, b.rec) : null;   /* space: 7 */
        ctx.beginPath();
        let mid = null;
        if (!route) {
          const from = middle(a), to = middle(b);
          let prev = P(from);
          for (let i = 1; i <= 14; i++) { const next = P(arch(from, to, i / 14, 58)); seg(prev, next); if (i === 7) mid = next; prev = next; }
          stroke(pal.clash, .8, 1.2, [6, 4]);
        } else {
          const on = route.points.map(P);
          for (let i = 1; i < on.length; i++) seg(on[i - 1], on[i]);
          mid = on[Math.floor((on.length - 1) / 2)];
          stroke(pal.clash, .8, 1.2 * route.weight, [6, 4]);
        }
        this.drawnArcs.push(id);
        if (mid) {
          ctx.setLineDash(NO_DASH); ctx.globalAlpha = 1; ctx.fillStyle = pal.bg; ctx.strokeStyle = pal.clash; ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.arc(mid.x, mid.y, 5.5, 0, TAU); ctx.fill(); ctx.stroke();
          ctx.fillStyle = pal.clash; ctx.font = 'bold 9px ' + look.font; ctx.textAlign = 'center'; ctx.fillText('!', mid.x, mid.y + 3.2);
        }
      }
      if (this.motion) {
        for (const link of model.links.values()) if (!this.seenLinks.has(link.id)) { this.seenLinks.add(link.id); this.pulses.set(link.id, now); }
        for (const id of this.seenLinks) if (!model.links.has(id)) { this.seenLinks.delete(id); this.pulses.delete(id); }
      }
      for (const g of this.afterglow) drawLink(g.link, true);
      for (const link of model.links.values()) drawLink(link, false);

      /* 4. Nodes, far to near. The mesh and its colour come from the class; the state adds a mark beside it. */
      if (this.overCtx) {
        // Motion's over layer from here on, in the state the under layer has now, so it draws what the canvas would.
        const below = ctx;
        ctx = this.overCtx;
        ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
        for (const key of ['globalAlpha', 'fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'font', 'textAlign', 'textBaseline']) ctx[key] = below[key];
        ctx.setLineDash(below.getLineDash());
      }
      const order = f.order || [...vis.values()].sort((a, b) => b.c.depth - a.c.depth);
      if (this.quietDots?.palette !== pal || this.quietDots?.ratio !== this.ratio) this.quietDots = dotSprites(pal, this.ratio);
      const quietDots = this.quietDots;
      this.hit = [];
      for (const item of order) {
        const n = item.n, v = item.v, chosen = n.id === this.selected, hovered = n.id === this.hover, lit = !!S && S.lit.has(n.id);   /* space: 8 */
        const opacity = Math.min(1, pal.fill * (chosen || hovered || lit ? 2 : 1));
        const faces = filled(item.mesh, item.pts, item.hull);
        if (faces.length && (pal.solid || opacity)) {
          trace(ctx, faces);
          const composite = nodeFill(pal, v.color, chosen || hovered || lit);
          if (composite) { ctx.globalAlpha = composite.alpha; ctx.fillStyle = composite.color; ctx.fill(); }
          else {
            if (pal.solid) { ctx.globalAlpha = pal.solid; ctx.fillStyle = pal.bg; ctx.fill(); }
            if (opacity) { ctx.globalAlpha = opacity; ctx.fillStyle = v.color; ctx.fill(); }
          }
        }
        if (chosen || hovered) {
          if (item.mesh.faces || (!pal.solid && !opacity)) trace(ctx, [item.hull]);
          stroke(pal.ink, chosen ? 1 : .6, chosen ? 2.6 : 1.4, chosen ? NO_DASH : [3, 3]);
        }
        if (n.file && !chosen && !hovered && !item.mesh.faces && Math.max(item.maxX - item.minX, item.maxY - item.minY) < 10) {
          // Interior edges merge at this size. Keep the hit area and the outer edge until zoom or focus brings the detail back.
          if (!pal.solid && !opacity) trace(ctx, [item.hull]);
        } else {
          ctx.beginPath();
          for (const [a, b] of item.mesh.lines) seg(item.pts[a], item.pts[b]);
        }
        // The edges: the class's colour, or the look's one outline colour (palette.outline) over a fill in the class's colour.
        const dash = v.outline === 'dashed' ? [4, 4] : NO_DASH, edge = pal.outline || v.color;
        if (look.glow) stroke(v.color, .16, look.lineWidth * 3.4, dash);
        stroke(edge, 1, look.lineWidth * (chosen || lit ? 1.5 : 1), dash);
        if (n.cls === 'mcp') {                              // the server's tools are ports on its rim
          for (const [name, port] of n.ports) {
            const at = portAt(item, name);
            if (!at) break;
            const a = P(at[0]), b = P(at[1]);
            if (!a || !b) continue;
            ctx.beginPath(); seg(a, b); stroke(edge, 1, look.lineWidth);
            ctx.beginPath(); ctx.arc(b.x, b.y, Math.max(2, 3.2 * b.scale + 1.2), 0, TAU);
            ctx.globalAlpha = 1; ctx.fillStyle = port.open ? v.color : pal.bg; ctx.fill(); stroke(edge, 1, look.lineWidth);
          }
        }
        if (n.cls === 'resource' && item.c.scale > .22) {   // read: a hollow ring on the left; write: a solid square on the right
          const y = item.maxY + 4.5, r = 2.6;
          ctx.setLineDash(NO_DASH); ctx.globalAlpha = 1; ctx.lineWidth = 1.2; ctx.strokeStyle = v.color; ctx.fillStyle = v.color;
          if (n.reads) { ctx.beginPath(); ctx.arc(item.c.x - 5, y, r, 0, TAU); ctx.stroke(); }
          if (n.writes) ctx.fillRect(item.c.x + 5 - r, y - r, r * 2, r * 2);
        }
        if (v.badge && n.status === 'failed' && (n.cls === 'tool' || n.cls === 'mcp')) {
          // A failed tool or server has its cross in its middle (owner, 2026-11-29), a little smaller than a mark beside.
          drawBadge(ctx, v.badge, (item.minX + item.maxX) / 2, (item.minY + item.maxY) / 2, badgeSize(item.c.scale) * .8, pal.state.failed, pal.bg);
        } else if (v.badge) {
          // The mark stands clear of the shape, up and to the right. On the shape's corner its backdrop hid half of a small node.
          const s = badgeSize(item.c.scale), out = (s + 2.5) * BADGE_OUT;
          const x = item.maxX + out, y = item.minY - out, color = pal.state[n.status];
          if (v.badge !== 'dot' || !quietDots?.draw(ctx, x, y, s, color)) drawBadge(ctx, v.badge, x, y, s, color, pal.bg);
        }
        this.hit.push({ id: n.id, hull: item.hull, x: item.c.x, y: item.c.y, depth: item.c.depth, base: item.base });
      }

      /* 5. Captions by level of detail. They are placed in priority order, and one that would cover
            another (or one of the page's overlays) is left out: pointing at the shape shows it. */
      const reference = f.reference, cap = reference < .45 ? 18 : reference < 1 ? 34 : 64, wanted = [];
      for (const item of vis.values()) {
        const n = item.n, s = item.c.scale, rank = M.STATES[n.status].rank;
        let priority = -1;
        if (n.id === this.selected) priority = 0;
        else if (n.id === this.hover) priority = 1;
        else if (n.cls === 'agent') priority = 2 + rank / 10;
        else if (s < ZOOMED.names) priority = -1;                       // zoomed out: the sessions' headers alone
        else if (n.cls === 'stack') priority = 3;
        else if (n.status === 'needs' || n.status === 'failed') priority = 4;
        else if (busy.has(n.id)) priority = 5;
        else if (n.cls === 'mcp') priority = 6;
        else if (f.near(n)) priority = 6.5;                                                      /* space: 9 */
        else priority = 7 + rank / 10;
        if (priority >= 0) wanted.push({ item, priority });
      }
      wanted.sort((a, b) => a.priority - b.priority || a.item.c.depth - b.item.c.depth || (a.item.n.id < b.item.n.id ? -1 : 1));
      this.labels = [];
      let resting = 0, skipped = 0;
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      for (const { item, priority } of wanted) {
        const n = item.n, focus = priority < 2, s = item.c.scale;
        if (!focus && resting >= cap) { skipped++; continue; }
        // Each line: its text, its font and its colour. The first names the node; the last gives its state.
        const lines = [{ text: this.captionOf(n, focus), font: (focus ? 'bold ' : '') + px(focus ? 11 : 10) + look.font, color: focus ? pal.ink : captionColor(pal, item.v.color) }];
        // The title of an agent's tab, under its model, as written: its start once zoomed in, more of it while pointed at.
        // Before the model is known the title is the header already.
        const pointed = n.id === this.hover;
        const title = n.cls !== 'agent' || !this.headerOf(n) ? '' : pointed ? this.titleOf(n) : s >= ZOOMED.title ? this.titleOf(n, TITLE_RESTING) : '';
        if (title) lines.push({ text: title, font: px(10) + look.font, color: n.id === this.hover ? pal.ink : pal.caption, title: true });
        if (n.cls !== 'stack' && (pointed || s >= (n.cls === 'agent' ? ZOOMED.detail : ZOOMED.nameDetail))) lines.push({ text: look.caption(this.detailOf(n)), font: px(9) + look.font, color: pal.muted });
        // And, still only while pointed at, the call it is making or the last one it made.
        const doing = n.id === this.hover ? this.doingOf(n) : '';
        if (doing) lines.push({ text: look.caption(doing), font: px(9) + look.font, color: pal.muted });
        const widths = lines.map(line => { ctx.font = line.font; return ctx.measureText(line.text).width; });
        const bw = Math.max(...widths) + 8, bh = lines.length * 12 * k + 3, marks = n.cls === 'resource' ? 9 : 3;
        // Four places to try, the side that f.third gives first (0 left, 2 right): a full cell, or a space's `side`, can be read.
        const at = (x, y) => ({ x, y, w: bw, h: bh, id: n.id });
        // A state mark takes room up and to the right of its shape (see where it is drawn): a caption there starts beyond it.
        const mark = item.v.badge ? (badgeSize(s) + 2.5) * (1 + BADGE_OUT) : 0;
        const below = at(item.c.x - bw / 2, item.maxY + marks), above = at(item.c.x - bw / 2, item.minY - bh - (mark ? mark + 2 : 4));
        const right = at(item.maxX + (mark ? mark + 3 : 5), item.c.y - bh / 2), left = at(item.minX - bw - 5, item.c.y - bh / 2);
        const third = f.third(item), tries = third === 0 ? [left, below, above, right] : third === 2 ? [right, below, above, left] : [below, above, right, left];   /* space: 10 */
        const blocked = b => b.x < 0 || b.x + b.w > w || b.y < 0 || b.y + b.h > h || placed.some(other => overlap(other, b));
        let box = tries.find(b => !blocked(b));
        if (!box && n.cls === 'agent') {
          const secondRow = at(below.x, below.y + bh + 3);
          if (!blocked(secondRow)) box = secondRow;
        }
        if (!box) {
          if (!focus || placed.some(other => other.id && overlap(other, below))) { skipped++; continue; }
          box = below;                                     // the selected or pointed-at node is always named
        }
        box.lines = lines.map(line => line.text); box.title = title;
        placed.push(box); this.labels.push(box);
        if (!focus) resting++;
        // A caption is see-through: no plate behind it, so it never hides the shapes it lies over. A thin outline
        // in the background's colour, around the letters only, keeps it readable where a line runs through it.
        if (pal.captionBack > 0) { ctx.globalAlpha = pal.captionBack; ctx.fillStyle = pal.bg; ctx.fillRect(box.x, box.y, box.w, box.h); }
        lines.forEach((line, i) => {
          const x = box.x + bw / 2, y = box.y + (11 + i * 12) * k;
          ctx.font = line.font;
          if (pal.captionHalo > 0) { ctx.globalAlpha = pal.captionHalo; ctx.strokeStyle = pal.bg; ctx.lineWidth = 3; ctx.setLineDash(NO_DASH); ctx.strokeText(line.text, x, y); }
          ctx.globalAlpha = 1; ctx.fillStyle = line.color; ctx.fillText(line.text, x, y);
        });
      }
      ctx.globalAlpha = 1; ctx.setLineDash(NO_DASH);

      /* 6. What is left to do after this frame: one more frame when an ended call's trace runs out,
            and frames in a row only while a pulse is travelling (motion is off unless the owner turns it on). */
      this.armGlow();
      if (this.motion) {
        let moving = false;
        for (const [id, at] of this.pulses) { if (now - at < GLOW_MS) moving = true; else this.pulses.delete(id); }
        if (moving) this.redraw.request('motion');
      }
      if (S) this.spaceInfo.routeErrors = S.routeErrors;          // a route is asked when its line is first drawn, so its mistakes are known here
      this.stats = { frames: this.redraw.frames, ms: this.redraw.now() - started, nodes: vis.size, links, labels: this.labels.length, skipped, offscreen };
      if (this.onFrame) this.onFrame(this.stats, reasons || new Set());
    }

    /**
     * A spaced look's still backdrop, behind its scenery. It is told the space's box and its named points,
     * scene = { bounds, anchors }, and is asked again only when those change: a selection, a turn or new data that
     * leave them as they were ask nothing. It is cut to the backdrop's own limits (BACKDROP).
     */
    drawSpaceBackdrop(S) {
      const look = this.look;
      if (typeof look.backdrop !== 'function') { this.spaceBackdropKept = null; this.backdropInfo = null; return; }
      let kept = this.spaceBackdropKept;
      if (!kept || kept.look !== look || kept.key !== S.sceneJSON) {
        let items = [], error = '';
        try { items = look.backdrop(JSON.parse(S.sceneJSON)); } catch (e) { error = String(e && e.message || e); }      // a look's mistake must not stop the scene
        kept = this.spaceBackdropKept = Object.assign(compileBackdrop(items, look.palette), { look, key: S.sceneJSON });
        this.backdropInfo = Object.assign({}, kept.count, { over: kept.over, error });
      }
      this.drawOps(kept.ops, S.camera.flat);
    }

    /** Project and draw compiled items (a backdrop's, or a space's scenery): one path for each, whatever it holds.
        The same arithmetic as drawBackdrop and projectSpace (the camera's lens; `flat`: one scale and no near cut), with one
        more kind: a `fill` of polygons, each traced only when every corner is in front. */
    drawOps(ops, flat) {
      const look = this.look, ctx = this.ctx, c = this.camera, w = this.width, h = this.height, hw = w / 2, hh = h / 2, lens = Math.min(w, h) * 1.28 * (c.lens || 1);
      const cut = flat ? -Infinity : 20, still = lens / Math.max(1, c.distance);
      const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch), tx = c.target[0], ty = c.target[1], tz = c.target[2], far = c.distance;
      const corner = new Float64Array(48);
      for (const op of ops) {
        if (op.kind === 'text') {
          const q = projectSpace(op.at, c, w, h, flat);
          if (!q || q.scale < ZOOMED.title) continue;                 // a look's words come in with the titles
          ctx.globalAlpha = op.alpha; ctx.fillStyle = op.color; ctx.font = op.size + 'px ' + look.font; ctx.textAlign = op.align; ctx.textBaseline = 'alphabetic';
          ctx.fillText(op.text, q.x, q.y);
          continue;
        }
        const xyz = op.xyz;
        ctx.beginPath();
        if (op.kind === 'lines') {
          let at = 0;
          for (const points of op.runs) {
            let pen = false;
            for (let i = 0; i < points; i++, at += 3) {
              const x = xyz[at] - tx, y = xyz[at + 1] - ty, z = xyz[at + 2] - tz, rx = x * cy - z * sy, rz = x * sy + z * cy, depth = -y * sp + rz * cp + far;
              if (depth < cut) { pen = false; continue; }
              const scale = flat ? still : lens / depth, sx = hw + rx * scale, sy2 = hh - (y * cp + rz * sp) * scale;
              if (pen) ctx.lineTo(sx, sy2); else { ctx.moveTo(sx, sy2); pen = true; }
            }
          }
          ctx.globalAlpha = op.alpha; ctx.strokeStyle = op.color; ctx.lineWidth = op.width; ctx.setLineDash(op.dash); ctx.stroke();
        } else if (op.kind === 'fill') {
          let at = 0;
          for (const points of op.runs) {
            let whole = true;
            for (let i = 0; i < points; i++, at += 3) {
              const x = xyz[at] - tx, y = xyz[at + 1] - ty, z = xyz[at + 2] - tz, rx = x * cy - z * sy, rz = x * sy + z * cy, depth = -y * sp + rz * cp + far;
              if (depth < cut) { whole = false; continue; }
              const scale = flat ? still : lens / depth;
              corner[i * 2] = hw + rx * scale; corner[i * 2 + 1] = hh - (y * cp + rz * sp) * scale;
            }
            if (!whole) continue;
            ctx.moveTo(corner[0], corner[1]);
            for (let i = 1; i < points; i++) ctx.lineTo(corner[i * 2], corner[i * 2 + 1]);
            ctx.closePath();
          }
          ctx.globalAlpha = op.alpha; ctx.fillStyle = op.color; ctx.fill();
        } else {
          for (let at = 0; at < xyz.length; at += 3) {
            const x = xyz[at] - tx, y = xyz[at + 1] - ty, z = xyz[at + 2] - tz, rx = x * cy - z * sy, rz = x * sy + z * cy, depth = -y * sp + rz * cp + far;
            if (depth < cut) continue;
            const scale = flat ? still : lens / depth, sx = hw + rx * scale, sy2 = hh - (y * cp + rz * sp) * scale;
            ctx.moveTo(sx + op.size, sy2); ctx.arc(sx, sy2, op.size, 0, TAU);
          }
          ctx.globalAlpha = op.alpha; ctx.fillStyle = op.color; ctx.fill();
        }
      }
      ctx.globalAlpha = 1; ctx.setLineDash(NO_DASH);
    }

    /** A space's labels, by the floors' title rules: left-aligned under its point, left out where it meets one of the
        page's overlays or an earlier label, and standing in `placed` before any caption. A name is listed in tileLabels. */
    drawLabels(S, placed, k, px, fit, P) {
      const ctx = this.ctx, look = this.look;
      for (const t of S.labels) {
        const at = P(t.at), name = t.kind === 'name';
        if (!at || at.scale < ZOOMED.title) continue;
        ctx.font = px(name ? 10 : 9) + look.font;
        let text = t.text;
        if (t.end) { const end = P(t.end); text = fit(text, end ? Math.max(24, Math.abs(end.x - at.x) - 8) : 0); }
        const box = { x: at.x - 2, y: at.y + 4, w: ctx.measureText(text).width + 4, h: 12 * k };
        if (placed.some(b => overlap(b, box))) continue;
        ctx.globalAlpha = name ? 1 : .85; ctx.fillStyle = t.color; ctx.fillText(text, box.x + 2, box.y + 9.5 * k);
        placed.push(box);
        if (name) this.tileLabels.push({ text, x: box.x, y: box.y, w: box.w, h: box.h });
      }
    }

    /* ----- picking: the node whose outline holds the pointer; ties go to the nearest centre, then the nearest in depth ----- */
    pick(x, y) {
      let best = null;
      for (const h of this.hit) {
        const d = Math.hypot(h.x - x, h.y - y);
        if (d > MIN_HIT && !inHull(h.hull, x, y)) continue;
        if (!best || d < best.d - .5 || (Math.abs(d - best.d) <= .5 && h.depth < best.depth)) best = { id: h.id, d, depth: h.depth };
      }
      return best ? best.id : null;
    }

    bind() {
      const canvas = this.canvas, pointers = new Map();
      let drag = null, pinch = null;
      const local = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
      canvas.addEventListener('contextmenu', e => e.preventDefault());
      canvas.addEventListener('auxclick', e => { if (e.button === 1) e.preventDefault(); });
      canvas.addEventListener('pointerdown', e => {
        if (e.button > 2) return;
        canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, [e.clientX, e.clientY]);
        const alternate = e.altKey || e.button === 1;
        if (alternate) e.preventDefault();
        drag = {
          x: e.clientX, y: e.clientY, total: 0, pan: e.shiftKey || e.button === 2,
          free: e.pointerType === 'mouse' || e.button === 2 || alternate,
          select: e.button === 0 && !e.altKey && !e.shiftKey
        };
        if (pointers.size === 2) { const p = [...pointers.values()]; pinch = Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]); }
      });
      canvas.addEventListener('pointermove', e => {
        if (pointers.has(e.pointerId)) pointers.set(e.pointerId, [e.clientX, e.clientY]);
        if (pointers.size === 2) {
          const p = [...pointers.values()], d = Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]);
          if (pinch && d > 0) this.zoom(pinch / d);
          pinch = d; if (drag) drag.total = 99;
          return;
        }
        if (drag && pointers.size) {
          const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
          drag.total += Math.abs(dx) + Math.abs(dy); drag.x = e.clientX; drag.y = e.clientY;
          if (drag.total >= 4) {
            canvas.classList.add('dragging');
            if (drag.free) { if (drag.pan) this.freePan(dx, dy); else this.freeOrbit(dx * .006, dy * .005); }
            else this.dragBy(dx, dy, drag.pan);
          }
          return;
        }
        const at = local(e), id = this.pick(at[0], at[1]) || '';
        if (id !== this.hover) { this.hover = id; canvas.classList.toggle('pointing', !!id); this.redraw.request('input'); if (this.onHover) this.onHover(id); }
      });
      const release = e => {
        if (!pointers.delete(e.pointerId)) return;
        if (drag && drag.total < 4 && drag.select) { const at = local(e); if (this.onSelect) this.onSelect(this.pick(at[0], at[1]) || ''); }
        if (!pointers.size) { drag = null; pinch = null; canvas.classList.remove('dragging'); }
        else if (pointers.size === 1) { const p = [...pointers.values()][0]; drag = { x: p[0], y: p[1], total: 99, pan: false }; pinch = null; }
      };
      canvas.addEventListener('pointerup', release);
      canvas.addEventListener('pointercancel', e => { pointers.delete(e.pointerId); drag = null; pinch = null; canvas.classList.remove('dragging'); });
      canvas.addEventListener('pointerleave', () => { if (this.hover) { this.hover = ''; canvas.classList.remove('pointing'); this.redraw.request('input'); if (this.onHover) this.onHover(''); } });
      canvas.addEventListener('wheel', e => {
        e.preventDefault();
        if (!e.deltaY) return;
        const factor = Math.exp(Math.max(-100, Math.min(100, e.deltaY)) * .002);
        if (e.altKey) this.freeZoom(factor);
        else this.zoomAt(factor, ...local(e));
      }, { passive: false });
      canvas.addEventListener('keydown', e => {
        if (this.onKey && this.onKey(e)) { e.preventDefault(); return; }
        if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
          const fly = { w: [0, 0, 1], s: [0, 0, -1], a: [-1, 0, 0], d: [1, 0, 0], q: [0, -1, 0], e: [0, 1, 0] }[e.key.toLowerCase()];      // Caps Lock too
          if (fly) { e.preventDefault(); this.freeFly(fly[0], fly[1], fly[2]); return; }
        }
        if (e.altKey && !e.ctrlKey && !e.metaKey) {
          const side = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
          const climb = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
          if (side || climb) { e.preventDefault(); this.freeOrbit(side * .1, climb * .08); return; }
        }
        const keys = {
          ArrowLeft: () => this.keyStep('ArrowLeft'), ArrowRight: () => this.keyStep('ArrowRight'), ArrowUp: () => this.keyStep('ArrowUp'), ArrowDown: () => this.keyStep('ArrowDown'),
          '+': () => this.keyStep('+'), '=': () => this.keyStep('='), '-': () => this.keyStep('-'), f: () => this.frame(this.isolated == null ? undefined : [this.isolated]), r: () => this.resetCamera()
        };
        const key = e.shiftKey || !e.key.startsWith('Arrow') ? e.key : '';
        if (keys[key] && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); keys[key](); }
      });
    }
  }

  /** A theme's scenery colour i (0 to 11): what a look draws its own rings, rules, streets and signs in (themes.js, `decor`).
      Where the theme has fewer, its accent, line, quiet text and caption colours stand in, in that order. */
  const decor = (pal, i) => (Array.isArray(pal.decor) && pal.decor[i]) || [pal.accent, pal.line, pal.muted, pal.caption][i % 4];

  const api = { View, Redraw, project, arch, hull, inHull, overlap, shapes, strokes, seeded, decor, BACKDROP, backdropScene, compileBackdrop, drawBadge, drawIcon,
    SCENERY, EMPTY_BOX, FLOORS, WORDS, spaceOf, spaceId, askSpace, compileScenery, basis, faceBasis, groups, spaceKit, projectSpace, wordsOf,
    GROUND, groundProblem, paintGround, groundColors, CAPTION_FLOOR, luminance, contrast, captionColor, ICON, iconCamera, DATA_GAP, GLOW_MS, MIN_HIT, MAX_GROWTH, CAMERA, PROVIDERS, TOOL_KINDS, TITLE_SHOWN, TITLE_RESTING, ZOOMED, modelName };
  if (inNode) module.exports = api; else root.MonitorEngine = api;
})(typeof window === 'undefined' ? globalThis : window);
