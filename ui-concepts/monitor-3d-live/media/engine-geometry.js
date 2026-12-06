/* Monitor 3D mock-up, the renderer's geometry: the numbers every part of the renderer shares, the projection, the
 * hull a node is picked by, the mesh pieces the looks build their shapes from, and the shape and colour of each kind
 * of tool call.
 *
 * Split from engine.js, which puts the renderer together; a look, the page and the tests read it there (MonitorEngine).
 * `project` and `arch` are adapted from the Entridir repository (GPL v3), as engine.js says.
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const TAU = Math.PI * 2, NO_DASH = [];
  const DATA_GAP = 100;        // ms between two frames caused by data: at most 10 a second
  const GLOW_MS = 600;         // how long an ended call stays visible as a thin trace
  const DOT_ROOM = 5;          // px round a travelling dot's centre that its paint may touch: its radius of 3, and the edge's smoothing
  const MIN_HIT = 8;           // px: a node smaller than this can still be clicked
  const MAX_GROWTH = .8;       // the most a resource grows: 1.8 times, which still fits its slot
  const CAMERA = { yaw: -0.42, pitch: 0.36, distance: 1800, target: [375, 250, 0] };
  /* A look's space (engine-space.js, "a look's space"): the most its scenery may hold, the box of a space with nothing in it,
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

  const api = { TAU, NO_DASH, DATA_GAP, GLOW_MS, DOT_ROOM, MIN_HIT, MAX_GROWTH, CAMERA, SCENERY, EMPTY_BOX, FLOORS, WORDS, PROVIDERS, TITLE_SHOWN, TITLE_RESTING, ZOOMED,
    modelName, project, projectSpace, frameProjection, arch, hull, inHull, overlap, shapes, TOOL_KINDS, toolKind, lookMesh, filled, trace, captionScale };
  if (inNode) module.exports = api; else root.MonitorEngineGeometry = api;
})(typeof window === 'undefined' ? globalThis : window);
