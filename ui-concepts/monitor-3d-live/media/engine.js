/* Wyarden 3D monitor renderer. Perspective projection (`project`), `arch`, and pointer/wheel/pinch
 * handling in `bind` adapted from Entridir (GPL v3), commit 63197c31, nexus-lattice-29d4d1/scene.js.
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const L = inNode ? require('./layout.js') : root.MonitorLayout;
  const M = inNode ? require('./model.js') : root.MonitorModel;

  const TAU = Math.PI * 2, NO_DASH = [], DATA_GAP = 32, GLOW_MS = 600, DOT_ROOM = 5, MIN_HIT = 8, MAX_GROWTH = .8;
  const CAMERA = { yaw: -0.42, pitch: 0.36, distance: 1800, target: [375, 250, 0] };
  const SCENERY = Object.freeze({ segments: 3000, corners: 1600, dots: 600, texts: 40, labels: 48, items: 40 });
  const EMPTY_BOX = Object.freeze({ min: Object.freeze([-300, -60, -300]), max: Object.freeze([300, 160, 300]) });
  const FLOORS = Object.freeze({ id: 'floors', camera: Object.freeze({ start: Object.freeze({ yaw: CAMERA.yaw, pitch: CAMERA.pitch }) }) });
  const WORDS = Object.freeze({ label: 18, title: 90, help: 600 });
  const BACKDROP = { segments: 1500, dots: 500, texts: 40, styles: 12 }, GROUND = { stops: 6 };
  const PHI = (1 + Math.sqrt(5)) / 2, CAPTION_FLOOR = 4.5, CULL_MARGIN = 120;
  const PROVIDERS = { claude: 'Claude', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity', gemini: 'Gemini' };
  const TITLE_SHOWN = 56, TITLE_RESTING = 30;
  const ZOOMED = Object.freeze({ title: .8, detail: 1.3, names: 1.3, nameDetail: 2 });
  const ICON = { yaw: -0.5, pitch: 0.42, distance: 84, target: [0, 11, 0], slack: .06, pad: 1.5, far: 1200 };
  const CONTEXT_WARN = 0.75, CONTEXT_URGENT = 0.85, BADGE_MIN = 2.5, BADGE_OUT = .72;

  const hasOwn = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const unit = (v, fb) => (Number.isFinite(v) ? clamp(v, 0, 1) : fb);
  const isPoint = p => Array.isArray(p) && p.length === 3 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]);
  const isVec = p => isPoint(p) && Math.abs(p[0]) <= 1e5 && Math.abs(p[1]) <= 1e5 && Math.abs(p[2]) <= 1e5;
  const within = (v, r) => clamp(v, r[0], r[1]);
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const normal = v => { const d = Math.hypot(v[0], v[1], v[2]); return d > 0 ? [v[0] / d, v[1] / d, v[2] / d] : null; };
  const told = e => String(e && e.message || e);

  function modelName(id) {
    if (typeof id !== 'string' || !id.trim()) return '';
    return id.trim().replace(/^claude-/i, '').replace(/-\d{8}$/, '').replace(/(\d)-(?=\d)/g, '$1.').split(/[-_\s]+/)
      .filter(Boolean).map(w => (/^gpt$/i.test(w) ? 'GPT' : w[0].toUpperCase() + w.slice(1))).join(' ');
  }

  /* ---------- projection & 2D geometry ---------- */

  function projectWith(point, camera, w, h, flat, zoom) {
    const x = point[0] - camera.target[0], y = point[1] - camera.target[1], z = point[2] - camera.target[2];
    const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw), cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
    const rx = x * cy - z * sy, rz = x * sy + z * cy, depth = -y * sp + rz * cp + camera.distance;
    if (flat ? !Number.isFinite(depth) : !(depth >= 20)) return null;
    const scale = Math.min(w, h) * 1.28 * zoom / (flat ? Math.max(1, camera.distance) : depth);
    return { x: w / 2 + rx * scale, y: h / 2 - (y * cp + rz * sp) * scale, depth, scale };
  }
  const project = (p, c, w, h) => projectWith(p, c, w, h, false, 1);
  const projectSpace = (p, c, w, h, flat) => projectWith(p, c, w, h, !!flat, c.lens || 1);

  function frameProjection(camera, w, h, flat = false, zoom = 1) {
    const [tx, ty, tz] = camera.target, dist = camera.distance;
    const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw), cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
    const lens = Math.min(w, h) * 1.28 * zoom, hw = w / 2, hh = h / 2, flatScale = flat ? lens / Math.max(1, dist) : 0;
    return p => {
      const x = p[0] - tx, y = p[1] - ty, z = p[2] - tz, rx = x * cy - z * sy, rz = x * sy + z * cy, depth = -y * sp + rz * cp + dist;
      if (flat ? !Number.isFinite(depth) : !(depth >= 20)) return null;
      const scale = flat ? flatScale : lens / depth;
      return { x: hw + rx * scale, y: hh - (y * cp + rz * sp) * scale, depth, scale };
    };
  }

  function arch(a, b, t, lift) {
    const mx = (a[0] + b[0]) / 2, my = Math.max(a[1], b[1]) + lift, mz = (a[2] + b[2]) / 2;
    const u = 1 - t, u2 = u * u, ut = 2 * u * t, t2 = t * t;
    return [u2 * a[0] + ut * mx + t2 * b[0], u2 * a[1] + ut * my + t2 * b[1], u2 * a[2] + ut * mz + t2 * b[2]];
  }

  function hull(points) {
    const p = points.slice().sort((a, b) => a.x - b.x || a.y - b.y);
    if (p.length < 3) return p;
    const cross2 = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lower = [], upper = [];
    for (const q of p) { while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
    for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
    lower.pop(); upper.pop();
    return lower.concat(upper);
  }

  function inHull(poly, x, y) {
    if (poly.length < 3) return false;
    let sign = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], c = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
      if (!c) continue;
      if (sign && Math.sign(c) !== sign) return false;
      sign = Math.sign(c);
    }
    return true;
  }

  const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const boxInView = (x0, y0, x1, y1, w, h, m = CULL_MARGIN) => x1 >= -m && x0 <= w + m && y1 >= -m && y0 <= h + m;
  const itemInView = (it, w, h, m = CULL_MARGIN) => boxInView(it.minX, it.minY, it.maxX, it.maxY, w, h, m);
  function bounds2D(pts) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, any = false;
    for (const q of pts) {
      if (!q) continue;
      any = true;
      if (q.x < minX) minX = q.x; if (q.x > maxX) maxX = q.x;
      if (q.y < minY) minY = q.y; if (q.y > maxY) maxY = q.y;
    }
    return { minX, maxX, minY, maxY, any };
  }
  const pointsInView = (pts, w, h, m = CULL_MARGIN) => { const b = bounds2D(pts); return b.any && boxInView(b.minX, b.minY, b.maxX, b.maxY, w, h, m); };

  /* ---------- meshes, tool kinds & file types ---------- */

  // A provider keeps its silhouette through status changes and camera moves.
  const agentMesh = (look, kind) => look.providerShapes && hasOwn(PROVIDERS, kind) ? 'agent.' + kind : 'agent';
  function providerSolid(kind) {
    let mesh;
    const faces = [];
    if (kind === 'grok' || kind === 'gemini') {
      const count = kind === 'grok' ? 4 : 6;
      mesh = shapes.prism(count, 29, count === 4 ? 42 : 33, 0, Math.PI / count);
      const base = Array.from({ length: count }, (_, i) => i * 2);
      faces.push(base, base.map(i => i + 1));
      for (const i of base) {
        const j = (i + 2) % (2 * count);
        faces.push([i, j, j + 1, i + 1]);
      }
    } else {
      mesh = kind === 'claude' ? shapes.octahedron(30) : kind === 'antigravity' ? shapes.pyramid(5, 31, 54) : shapes.icosahedron(30);
      if (kind === 'antigravity') faces.push([0, 1, 2, 3, 4]);
      // The other faces are triangles. Find each once, when the mesh is cached.
      const neighbours = mesh.vertices.map(() => new Set());
      for (const [i, j] of mesh.lines) { neighbours[i].add(j); neighbours[j].add(i); }
      for (const [i, adj] of neighbours.entries()) for (const j of adj) if (j > i) {
        for (const k of adj) if (k > j && neighbours[j].has(k)) faces.push([i, j, k]);
      }
    }
    // Wind the faces outwards so the projection can skip the back of the solid.
    const mid = Math.max(...mesh.vertices.map(v => v[1])) / 2;
    for (const face of faces) {
      const [a, b, c] = face.map(i => mesh.vertices[i]);
      const n = cross(b.map((v, i) => v - a[i]), c.map((v, i) => v - a[i]));
      if (n[0] * a[0] + n[1] * (a[1] - mid) + n[2] * a[2] < 0) face.reverse();
    }
    return { ...mesh, facets: faces };
  }

  const shapes = {
    box(w, h, d, y = 0) {
      const x = w / 2, z = d / 2, y1 = y + h;
      return { vertices: [[-x, y, -z], [x, y, -z], [x, y1, -z], [-x, y1, -z], [-x, y, z], [x, y, z], [x, y1, z], [-x, y1, z]],
        lines: [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]] };
    },
    prism(sides, r, h, y = 0, turn = 0) {
      const vertices = [], lines = [];
      for (let i = 0; i < sides; i++) {
        const a = turn + i / sides * TAU, c = Math.cos(a) * r, s = Math.sin(a) * r, j = (i + 1) % sides;
        vertices.push([c, y, s], [c, y + h, s]);
        lines.push([i * 2, j * 2], [i * 2 + 1, j * 2 + 1], [i * 2, i * 2 + 1]);
      }
      return { vertices, lines };
    },
    octahedron(r, y = 0) {
      const c = y + r;
      return { vertices: [[0, c + r, 0], [r, c, 0], [0, c, r], [-r, c, 0], [0, c, -r], [0, c - r, 0]],
        lines: [[0, 1], [0, 2], [0, 3], [0, 4], [5, 1], [5, 2], [5, 3], [5, 4], [1, 2], [2, 3], [3, 4], [4, 1]] };
    },
    solid(corners, r, y = 0) {
      const k = r / Math.hypot(...corners[0]), pts = corners.map(p => p.map(v => v * k)), lines = [];
      let edge = Infinity;
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) edge = Math.min(edge, Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1], pts[i][2] - pts[j][2]));
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) if (Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1], pts[i][2] - pts[j][2]) < edge * 1.01) lines.push([i, j]);
      const low = Math.min(...pts.map(p => p[1]));
      return { vertices: pts.map(p => [p[0], p[1] - low + y, p[2]]), lines };
    },
    icosahedron(r, y) {
      const c = [];
      for (const a of [-1, 1]) for (const b of [-PHI, PHI]) c.push([0, a, b], [a, b, 0], [b, 0, a]);
      return shapes.solid(c, r, y);
    },
    dodecahedron(r, y) {
      const c = [], inv = 1 / PHI;
      for (const a of [-1, 1]) for (const b of [-1, 1]) {
        for (const d of [-1, 1]) c.push([a, b, d]);
        c.push([0, a * inv, b * PHI], [a * inv, b * PHI, 0], [a * PHI, 0, b * inv]);
      }
      return shapes.solid(c, r, y);
    },
    pyramid(sides, r, h, y = 0, turn = 0) {
      const vertices = [], lines = [];
      for (let i = 0; i < sides; i++) {
        const a = turn + i / sides * TAU;
        vertices.push([Math.cos(a) * r, y, Math.sin(a) * r]);
        lines.push([i, (i + 1) % sides], [i, sides]);
      }
      vertices.push([0, y + h, 0]);
      return { vertices, lines };
    },
    ring(r, count, plane, y = 0) {
      const vertices = [], lines = [];
      for (let i = 0; i < count; i++) {
        const a = i / count * TAU, u = Math.cos(a) * r, v = Math.sin(a) * r;
        vertices.push(plane === 'xy' ? [u, y + v, 0] : plane === 'zy' ? [0, y + v, u] : [u, y, v]);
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
    polygon(vertices) {
      return { vertices, lines: vertices.map((_, i) => [i, (i + 1) % vertices.length]), faces: [vertices.map((_, i) => i)] };
    },
    shift(m, dx = 0, dy = 0, dz = 0) {
      return { ...m, vertices: m.vertices.map(([x, y, z]) => [x + dx, y + dy, z + dz]) };
    },
    merge(...meshes) {
      const vertices = [], lines = [], faces = [];
      let own = false;
      for (const m of meshes) {
        const o = vertices.length;
        vertices.push(...m.vertices);
        lines.push(...m.lines.map(([a, b]) => [a + o, b + o]));
        if (m.faces) { own = true; faces.push(...m.faces.map(f => f.map(i => i + o))); }
      }
      return own ? { vertices, lines, faces } : { vertices, lines };
    },
    nexusMesh(key, owner = 'NEXUS') {
      const S = shapes;
      switch (key) {
        case 'agent': return S.icosahedron(23);
        case 'subagent': return S.dodecahedron(12);
        case 'tool': return S.box(24, 24, 24);
        case 'mcp': return S.merge(S.prism(6, 19, 14), S.ring(9, 6, 'xz', 14));
        case 'resource.file': return S.merge(S.box(24, 3, 30), S.path([[-7, 3, -8], [7, 3, -8]]), S.path([[-7, 3, -2], [7, 3, -2]]), S.path([[-7, 3, 4], [3, 3, 4]]));
        case 'resource.url': return S.merge(S.ring(11, 14, 'xy', 11), S.ring(11, 14, 'zy', 11), S.ring(11, 14, 'xz', 11));
        case 'resource.context': return S.merge(S.prism(3, 15, 4, 0, -Math.PI / 2), S.ring(6, 3, 'xz', 4));
        case 'stack': return S.merge(...[0, 5, 10, 15].map(y => S.box(24, 2, 18, y)));
      }
      throw new Error(owner + ' look: no mesh for "' + key + '"');
    },
    paperMesh(key, owner = 'Paper') {
      const S = shapes;
      switch (key) {
        case 'agent': return S.merge(S.box(22, 4, 22), S.prism(4, 10, 40, 4, Math.PI / 4), S.pyramid(4, 10, 9, 44, Math.PI / 4));
        case 'subagent': return S.pyramid(4, 14, 20, 0, Math.PI / 4);
        case 'tool': return S.merge(S.box(22, 22, 22), ...[1, 2, 3, 4].map(i => { const t = -11 + 22 * i / 5; return S.path([[t, 22, -11], [t, 22, 11]]); }));
        case 'mcp': return S.merge(S.prism(10, 17, 15), S.ring(11, 10, 'xz', 15));
        case 'resource.file': return S.merge(S.box(22, 2, 28), S.path([[-7, 2, -9], [7, 2, -9]]), S.path([[-7, 2, -4], [7, 2, -4]]), S.path([[-7, 2, 1], [7, 2, 1]]), S.path([[-7, 2, 6], [2, 2, 6]]));
        case 'resource.url': return S.merge(S.ring(11, 16, 'xy', 11), S.ring(11, 16, 'zy', 11), S.ring(11, 16, 'xz', 11), S.ring(8, 12, 'xz', 18.5));
        case 'resource.context': return S.merge(S.prism(3, 14, 3, 0, -Math.PI / 2), S.path([[-4, 3, -6], [-4, 3, 6]]));
        case 'stack': return S.merge(...[0, 4.5, 9, 13.5].map(y => S.box(22, 1.5, 28, y)));
      }
      throw new Error(owner + ' look: no mesh for "' + key + '"');
    }
  };

  const flip = m => { const top = Math.max(...m.vertices.map(v => v[1])); return { ...m, vertices: m.vertices.map(([x, y, z]) => [x, top - y, z]) }; };
  const TOOL_KINDS = {
    read: { name: 'Read', color: '#4e79a7', mesh: () => shapes.octahedron(14) },
    edit: { name: 'Edit', color: '#f28e2b', mesh: () => shapes.pyramid(4, 15, 30, 0, Math.PI / 4) },
    search: { name: 'Search', color: '#76b7b2', mesh: () => shapes.merge(shapes.ring(9, 14, 'xy', 21), shapes.path([[6.4, 14.6, 0], [15, 0, 0]])) },
    execute: { name: 'Run a command', color: '#59a14f', mesh: () => shapes.prism(3, 16, 24, 0, -Math.PI / 2) },
    fetch: { name: 'Web fetch or search', color: '#b07aa1', mesh: () => flip(shapes.pyramid(4, 15, 28, 0, Math.PI / 4)) },
    agent: { name: 'Start a subagent', color: '#edc948', mesh: () => shapes.merge(shapes.box(26, 8, 8, 9), shapes.box(8, 26, 8), shapes.box(8, 8, 26, 9)) },
    ask: { name: 'Ask you', color: '#ff9da7', mesh: () => shapes.merge(shapes.icosahedron(9, 14), shapes.path([[0, 0, 0], [0, 14, 0]])) },
    mcp: { name: 'MCP resource', color: '#9c755f', mesh: () => shapes.merge(shapes.box(16, 14, 12), shapes.path([[-4, 14, 0], [-4, 24, 0]]), shapes.path([[4, 14, 0], [4, 24, 0]])) }
  };
  const toolKind = n => (n.cls === 'tool' && hasOwn(TOOL_KINDS, n.toolClass) ? n.toolClass : '');
  const PROC_KINDS = Array.isArray(M.PROC_KINDS) ? M.PROC_KINDS : ['asks', 'provider', 'test', 'build', 'server', 'git', 'install', 'mcp', 'browser', 'search', 'script', 'shell', 'session', 'other'];
  const PROC_SHAPES = {
    // Execution
    test: { group: 'execution', name: 'Test process', color: '#45b36b', mesh: () => shapes.merge(shapes.prism(6, 11, 10, 0), shapes.prism(6, 5, 11, 10), shapes.path([[-4, 15, -6], [-1, 12, -6], [5, 20, -6]])) },
    build: { group: 'execution', name: 'Build process', color: '#59a14f', mesh: () => shapes.merge(shapes.box(22, 8, 16, 0), shapes.box(14, 10, 12, 8), shapes.box(20, 6, 8, 18)) },
    server: { group: 'execution', name: 'Server process', color: '#39a99d', mesh: () => shapes.merge(shapes.box(16, 28, 14, 0), shapes.path([[-5, 8, -7.2], [5, 8, -7.2]]), shapes.path([[-5, 15, -7.2], [5, 15, -7.2]]), shapes.path([[-5, 22, -7.2], [5, 22, -7.2]])) },
    script: { group: 'execution', name: 'Script process', color: '#6dbf67', mesh: () => shapes.merge(shapes.box(16, 24, 6, 0), shapes.ring(5, 8, 'xy', 24), shapes.path([[-4, 14, -3.2], [1, 11, -3.2], [-4, 8, -3.2]])) },
    shell: { group: 'execution', name: 'Shell process', color: '#4e9a78', mesh: () => shapes.merge(shapes.box(22, 18, 10, 2), shapes.path([[-7, 13, -5.2], [-3, 10, -5.2], [-7, 7, -5.2]]), shapes.path([[-1, 7, -5.2], [6, 7, -5.2]])) },
    // Tools & IO
    git: { group: 'tools', name: 'Git process', color: '#e07a5f', mesh: () => shapes.merge(shapes.path([[0, 0, 0], [0, 16, 0], [-8, 24, 0]]), shapes.path([[0, 12, 0], [8, 20, 0]]), shapes.ring(3.5, 8, 'xy', 3.5), shapes.shift(shapes.ring(3.5, 8, 'xy', 24), -8), shapes.shift(shapes.ring(3.5, 8, 'xy', 20), 8)) },
    install: { group: 'tools', name: 'Install process', color: '#d9913b', mesh: () => shapes.merge(shapes.box(20, 14, 16, 0), shapes.path([[0, 28, 0], [0, 16, 0]]), shapes.path([[-6, 21, 0], [0, 15, 0], [6, 21, 0]])) },
    mcp: { group: 'tools', name: 'MCP process', color: '#9c755f', mesh: () => shapes.merge(shapes.box(16, 12, 12, 0), shapes.ring(9, 10, 'xz', 12), shapes.path([[-4, 12, 0], [-4, 24, 0]]), shapes.path([[4, 12, 0], [4, 24, 0]])) },
    browser: { group: 'tools', name: 'Browser process', color: '#5b8fd9', mesh: () => shapes.merge(shapes.box(24, 18, 6, 2), shapes.path([[-12, 15, -3.2], [12, 15, -3.2]]), shapes.ring(5, 10, 'xy', 8.5)) },
    search: { group: 'tools', name: 'Search process', color: '#64b5b0', mesh: () => shapes.merge(shapes.ring(9, 12, 'xy', 19), shapes.path([[6.4, 12.6, 0], [14, 0, 0]]), shapes.path([[-4, 19, 0], [4, 19, 0]]), shapes.path([[0, 15, 0], [0, 23, 0]])) },
    // Agents
    asks: { group: 'agents', name: 'Ask process', color: '#f28482', mesh: () => shapes.merge(shapes.pyramid(4, 10, 12, 14, Math.PI / 4), flip(shapes.pyramid(4, 10, 10, 4, Math.PI / 4)), shapes.path([[0, 0, 0], [0, 4, 0]])) },
    provider: { group: 'agents', name: 'Provider process', color: '#e6b84c', mesh: () => shapes.merge(shapes.octahedron(11, 4), shapes.ring(15, 14, 'xz', 15)) },
    session: { group: 'agents', name: 'Session process', color: '#9e84d9', mesh: () => shapes.merge(shapes.prism(5, 13, 22, 0), shapes.prism(5, 6, 12, 5, Math.PI / 5)) },
    // Fallback
    other: { group: 'other', name: 'Process', color: '#8d99ae', mesh: () => shapes.merge(shapes.prism(6, 12, 16, 2), shapes.ring(7, 8, 'xz', 20)) }
  };
  const procKindOf = n => (n && n.isProcess && hasOwn(PROC_SHAPES, n.procKind) ? n.procKind : 'other');

  const FILE_TYPES = {
    code: { name: 'Code file', mesh: () => shapes.merge(shapes.box(16, 26, 6), shapes.path([[-1.5, 17, -3.2], [-5.2, 13, -3.2], [-1.5, 9, -3.2]]), shapes.path([[1.5, 17, -3.2], [5.2, 13, -3.2], [1.5, 9, -3.2]])) },
    test: { name: 'Test file', mesh: () => shapes.merge(shapes.box(16, 24, 6), shapes.box(10, 3, 4, 24), shapes.path([[-4.8, 12.5, -3.2], [-1.2, 8.5, -3.2], [5.2, 17.5, -3.2]])) },
    config: { name: 'Config / data', mesh: () => shapes.merge(shapes.prism(6, 11, 18), shapes.box(10, 5, 10, 18)) },
    doc: { name: 'Document / notes', mesh: () => shapes.merge(
      shapes.path([[0, 0, 2.5], [-10, 0, -2.5], [-10, 24, -2.5], [0, 24, 2.5]], true),
      shapes.path([[0, 0, 2.5], [10, 0, -2.5], [10, 24, -2.5], [0, 24, 2.5]], true),
      shapes.path([[-2, 17, 1.5], [-8, 17, -1.5]]), shapes.path([[-2, 11, 1.5], [-8, 11, -1.5]]),
      shapes.path([[2, 17, 1.5], [8, 17, -1.5]]), shapes.path([[2, 11, 1.5], [8, 11, -1.5]])) },
    style: { name: 'UI / style', mesh: () => shapes.merge(shapes.box(18, 20, 4), shapes.path([[0, 15, -2.2], [4.5, 10, -2.2], [0, 5, -2.2], [-4.5, 10, -2.2]], true)) },
    media: { name: 'Media / binary', mesh: () => shapes.merge(shapes.box(20, 16, 5), shapes.path([[-7, 4, -2.7], [-2.5, 11, -2.7], [1, 7, -2.7], [4.5, 12.5, -2.7], [7.5, 4, -2.7]])) },
    dir: { name: 'Folder', mesh: () => shapes.merge(shapes.box(20, 15, 8), shapes.shift(shapes.box(9, 4, 6, 15), -5)) }
  };
  const DRAWER_MESHES = {
    drawer: () => shapes.merge(shapes.box(22, 12, 14), shapes.shift(shapes.box(18, 4, 2, 12), 0, 0, -3.5), shapes.box(18, 6, 2, 12), shapes.shift(shapes.box(18, 8, 2, 12), 0, 0, 3.5), shapes.shift(shapes.box(9, 4, 2, 20), -4.5, 0, 3.5)),
    'drawer-open': () => shapes.merge(shapes.shift(shapes.box(22, 10, 10), 0, 0, 2), shapes.shift(shapes.box(20, 7, 8), 0, 0, -6), shapes.path([[-4, 4, -10.3], [4, 4, -10.3]]), shapes.shift(shapes.box(9, 4, 2, 10), -4.5, 0, 5))
  };
  const FILE_ACTIVITY = { edit: { name: 'Edited file', color: '#f28e2b' }, read: { name: 'Read file', color: '#4e79a7' }, search: { name: 'Searched file', color: '#76b7b2' } };
  const FOLDER_COLORS = ['#57a0d3', '#66bb6a', '#ab7fd6', '#e6b84c', '#4db6ac', '#e88d67', '#7986cb', '#a3b85b'];
  const CODE_EXT = new Set('js jsx ts tsx mjs cjs py pyi rs go java kt kts c cc cpp cxx h hh hpp cs rb php swift sh bash zsh ps1 psm1 bat cmd sql lua zig vue svelte dart ex exs r scala ml mli hs clj erl nim v sol'.split(' '));
  const CONFIG_EXT = new Set('json jsonc json5 yaml yml toml ini cfg conf env lock xml plist properties editorconfig gitignore gitattributes dockerignore npmrc nvmrc'.split(' '));
  const DOC_EXT = new Set('md mdx txt rst adoc pdf doc docx rtf org tex csv tsv log'.split(' '));
  const STYLE_EXT = new Set('css scss sass less styl html htm xhtml svg xaml'.split(' '));
  const MEDIA_EXT = new Set('png jpg jpeg gif webp ico bmp avif tif tiff mp4 mov webm mkv mp3 wav ogg flac woff woff2 ttf otf eot glb gltf obj fbx stl bin wasm zip tar gz tgz 7z rar vsix exe dll so dylib'.split(' '));
  const CONFIG_NAME = /^(dockerfile|makefile|justfile|rakefile|gemfile|procfile|brewfile|cmakelists\.txt|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|\.env(\..+)?|\.[a-z0-9-]+rc(\.(js|cjs|mjs|json|yaml|yml))?)$/i;
  const DOC_NAME = /^(readme|license|licence|changelog|contributing|authors|notice|todo|notes)(\..+)?$/i;
  const TEST_BASE = /(^|[._-])(test|spec|e2e)([._-]|$)/i, TEST_DIR = /(^|\/)(__tests__|tests?|specs?|e2e)\//i;

  function fileExtOf(n) {
    if (!n || n.cls !== 'resource' || n.kind !== 'file') return '';
    const raw = String(n.group || '').replace(/\\/g, '/');
    if (!n.file || raw.endsWith('/')) return 'dir';
    const base = String(n.short || raw.slice(raw.lastIndexOf('/') + 1)), dot = base.lastIndexOf('.');
    return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : '';
  }
  function fileTypeOf(n) {
    if (!n || n.cls !== 'resource' || n.kind !== 'file') return '';
    const raw = String(n.group || '').replace(/\\/g, '/');
    if (!n.file || raw.endsWith('/')) return 'dir';
    const base = String(n.short || raw.slice(raw.lastIndexOf('/') + 1)), ext = fileExtOf(n);
    if (TEST_BASE.test(base) || (TEST_DIR.test(raw) && CODE_EXT.has(ext))) return 'test';
    if (CONFIG_NAME.test(base) || CONFIG_EXT.has(ext)) return 'config';
    if (DOC_NAME.test(base) || DOC_EXT.has(ext)) return 'doc';
    if (STYLE_EXT.has(ext)) return 'style';
    return MEDIA_EXT.has(ext) ? 'media' : 'code';
  }
  function fileActivityOf(n) {
    if (!n || n.cls !== 'resource' || n.kind !== 'file') return '';
    return n.writes > 0 ? 'edit' : n.searches > 0 && !n.reads ? 'search' : n.reads > 0 ? 'read' : '';
  }
  function folderOf(n) {
    if (!n || n.cls !== 'resource' || n.kind !== 'file') return '';
    if (n.outside && !n.whole) return '(outside)';
    const raw = String(n.group || '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (!raw) return '.';
    if (!n.file || raw.endsWith('/')) return raw.replace(/\/+$/, '') || '.';
    const slash = raw.lastIndexOf('/');
    return slash > 0 ? raw.slice(0, slash) : '.';
  }
  function folderColorOf(folder) {
    if (!folder) return '';
    let h = 2166136261;
    for (let i = 0; i < folder.length; i++) { h ^= folder.charCodeAt(i); h = Math.imul(h, 16777619); }
    return FOLDER_COLORS[(h >>> 0) % FOLDER_COLORS.length];
  }
  function lookMesh(look, key) {
    if (key.startsWith('agent.') && look.providerShapes) return providerSolid(key.slice(6));
    if (key.startsWith('proc.') && hasOwn(PROC_SHAPES, key.slice(5))) return PROC_SHAPES[key.slice(5)].mesh();
    if (key.startsWith('tool.') && hasOwn(TOOL_KINDS, key.slice(5))) return TOOL_KINDS[key.slice(5)].mesh();
    if (key.startsWith('file.')) {
      const t = key.slice(5);
      if (hasOwn(FILE_TYPES, t)) return FILE_TYPES[t].mesh();
      if (hasOwn(DRAWER_MESHES, t)) return DRAWER_MESHES[t]();
    }
    return look.mesh(key);
  }
  const filled = (mesh, pts, outline) => (mesh.faces ? mesh.faces.map(f => f.map(i => pts[i])).filter(f => f.every(Boolean)) : [outline]);
  function trace(ctx, polygons) {
    ctx.beginPath();
    for (const poly of polygons) { poly.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.closePath(); }
  }
  // Light the visible facets from the upper left. Use the projected normal so
  // the light stays fixed as the user orbits. At close range reveal the wires.
  function paintFacets(ctx, mesh, pts, color, alpha, pal) {
    const dark = luminance(pal.bg) < luminance(pal.ink);
    for (const face of mesh.facets) {
      const a = pts[face[0]], b = pts[face[1]], c = pts[face[2]];
      const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - a.x, vy = c.y - a.y;
      const nz = ux * vy - uy * vx;
      if (nz <= 0) continue;
      const uz = (b.depth - a.depth) * a.scale, vz = (c.depth - a.depth) * a.scale;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz;
      const light = (.48 * nx + .72 * ny + .5 * nz) / Math.hypot(nx, ny, nz);
      ctx.beginPath(); ctx.moveTo(a.x, a.y);
      for (let j = 1; j < face.length; j++) { const p = pts[face[j]]; ctx.lineTo(p.x, p.y); }
      ctx.closePath(); ctx.fillStyle = color; ctx.globalAlpha = alpha; ctx.fill();
      ctx.fillStyle = (light > .58) === dark ? pal.ink : pal.bg;
      ctx.globalAlpha = alpha * (light > .58 ? (light - .58) * .56 : (.58 - light) * .34);
      ctx.fill();
    }
  }
  const captionScale = look => clamp(Number(look.captionSize) || 10, 10, 20) / 10;
  const hairlineWidth = ratio => clamp(1.05 / Math.max(1, Number(ratio) || 1), 0.35, 0.65);
  function zoomLineWidth(base, scale, ratio, floorScale = 1) {
    const w = Number.isFinite(base) && base > 0 ? base : 1, s = Number.isFinite(scale) && scale > 0 ? Math.min(1, scale) : 1;
    return Math.max(Math.min(w, hairlineWidth(ratio) * floorScale), w * s);
  }
  function glowStroke(edgeWidth, scale) {
    const t = clamp(((Number.isFinite(scale) ? scale : 0) - 0.52) / 0.55, 0, 1);
    return t > 0 ? { alpha: 0.14 * t, width: edgeWidth * (1.8 + 1.1 * t) } : null;
  }

  /* ---------- backdrop, ground & offscreen layers ---------- */

  const strokes = {
    ring(center, radius, segments, tiltX = 0, tiltZ = 0) {
      const n = clamp(Math.round(segments || 48), 3, 96), cx = Math.cos(tiltX), sx = Math.sin(tiltX), cz = Math.cos(tiltZ), sz = Math.sin(tiltZ), out = [];
      for (let i = 0; i <= n; i++) {
        const a = (i % n) / n * TAU, x = Math.cos(a) * radius, z0 = Math.sin(a) * radius, y1 = -z0 * sx;
        out.push([center[0] + x * cz - y1 * sz, center[1] + x * sz + y1 * cz, center[2] + z0 * cx]);
      }
      return out;
    },
    grid(x0, z0, x1, z1, y, step) {
      const out = [], d = Math.max(1, step || 100);
      for (let x = x0; x <= x1 + 1e-6; x += d) out.push([[x, y, z0], [x, y, z1]]);
      for (let z = z0; z <= z1 + 1e-6; z += d) out.push([[x0, y, z], [x1, y, z]]);
      return out;
    }
  };
  function seeded(seed) {
    let a = (seed >>> 0) || 1;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  function backdropScene(cols, spread) {
    const sessions = cols.filter(c => c !== L.DOCK), floors = {};
    for (const f of L.FLOORS) floors[f] = L.floorY(f, spread);
    return {
      bounds: L.bounds(sessions.length ? sessions : [0], spread, true), floors, cell: L.CELL, pitch: L.PITCH, rowPitch: L.ROW_PITCH,
      columns: cols.map(col => {
        const o = L.columnOrigin(col), tiles = {};
        for (const f of L.floorsOf(col)) tiles[f] = L.tile(col, f, spread);
        return { dock: col === L.DOCK, col, x: o[0], z: o[1], half: L.CELL / 2, tiles };
      })
    };
  }
  function compileItems(items, pal, isSpace, caption) {
    const ops = [], labels = [], lim = isSpace ? SCENERY : BACKDROP, ptOk = isSpace ? isVec : isPoint;
    const count = isSpace ? { segments: 0, corners: 0, dots: 0, texts: 0, labels: 0, items: 0 } : { segments: 0, dots: 0, texts: 0, styles: 0 };
    const over = {}, Arr = isSpace ? Float64Array : Float32Array;
    const more = (k, n) => { if (n > 0) over[k] = (over[k] || 0) + n; };
    const slotKey = isSpace ? 'items' : 'styles', room = () => { if (count[slotKey] < lim[slotKey]) return true; more(slotKey, 1); return false; };
    if (isSpace && items !== undefined && !Array.isArray(items)) more('bad', 1);
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || typeof item !== 'object') { if (isSpace) more('bad', 1); continue; }
      const color = typeof item.color === 'string' && item.color ? item.color : pal.line;
      if (Array.isArray(item.lines)) {
        if (!room()) continue;
        const xyz = [], runs = [];
        for (const line of item.lines) {
          const all = Array.isArray(line) ? line : [], pts = all.filter(ptOk);
          if (isSpace) more('bad', all.length - pts.length);
          if (pts.length < 2) continue;
          const take = Math.min(pts.length - 1, lim.segments - count.segments);
          more('segments', pts.length - 1 - take);
          if (take < 1) continue;
          for (let i = 0; i <= take; i++) xyz.push(pts[i][0], pts[i][1], pts[i][2]);
          runs.push(take + 1); count.segments += take;
        }
        if (!runs.length) continue;
        count[slotKey]++;
        ops.push({ kind: 'lines', color, alpha: unit(item.alpha, .5), width: Number.isFinite(item.width) ? clamp(item.width, .25, 6) : 1,
          dash: Array.isArray(item.dash) && item.dash.every(Number.isFinite) ? item.dash.slice(0, 6) : NO_DASH, xyz: new Arr(xyz), runs });
      } else if (isSpace && Array.isArray(item.fill)) {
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
        const pts = item.dots.filter(ptOk), take = Math.min(pts.length, lim.dots - count.dots), xyz = [];
        if (isSpace) more('bad', item.dots.length - pts.length);
        more('dots', pts.length - take);
        if (take < 1) continue;
        for (let i = 0; i < take; i++) xyz.push(pts[i][0], pts[i][1], pts[i][2]);
        count.dots += take; count[slotKey]++;
        ops.push({ kind: 'dots', color, alpha: unit(item.alpha, .7), size: Number.isFinite(item.size) ? clamp(item.size, .4, 6) : 1.2, xyz: new Arr(xyz) });
      } else if (typeof item.text === 'string' && item.text && ptOk(item.at)) {
        if (count.texts >= lim.texts) { more('texts', 1); continue; }
        count.texts++;
        ops.push({ kind: 'text', color, alpha: unit(item.alpha, .7), text: item.text.slice(0, 48), at: item.at.slice(),
          size: Number.isFinite(item.size) ? clamp(item.size, 6, 48) : 10, align: item.align === 'center' || item.align === 'right' ? item.align : 'left' });
      } else if (isSpace && typeof item.label === 'string' && item.label && isVec(item.at)) {
        if (count.labels >= SCENERY.labels) { more('labels', 1); continue; }
        if (item.end !== undefined && !isVec(item.end)) { more('bad', 1); continue; }
        count.labels++;
        const name = item.kind !== 'title';
        labels.push({ kind: name ? 'name' : 'title', text: String(name && caption ? caption(item.label) : item.label), at: item.at.slice(), end: item.end ? item.end.slice() : null,
          color: name ? pal.caption : typeof item.color === 'string' && item.color ? item.color : pal.muted });
      } else if (isSpace) more('bad', 1);
    }
    return isSpace ? { ops, labels, count, over } : { ops, count, over };
  }
  const compileBackdrop = (items, pal) => compileItems(items, pal, false);
  const compileScenery = (items, pal, caption) => compileItems(items, pal, true, caption);

  function groundProblem(g) {
    if (!g || typeof g !== 'object') return 'ground must be an object';
    if (g.shape !== 'round' && g.shape !== 'straight') return 'ground.shape must be "round" or "straight"';
    const spot = p => Array.isArray(p) && p.length === 2 && p.every(v => Number.isFinite(v) && v >= 0 && v <= 1);
    for (const k of g.shape === 'round' ? ['at'] : ['from', 'to']) if (g[k] !== undefined && !spot(g[k])) return 'ground.' + k + ' must be [x, y], each from 0 to 1';
    if (g.shape === 'straight') { const a = g.from || [.5, 0], b = g.to || [.5, 1]; if (a[0] === b[0] && a[1] === b[1]) return 'ground.from and ground.to must differ'; }
    if (!Array.isArray(g.stops) || g.stops.length < 2 || g.stops.length > GROUND.stops) return 'ground.stops must hold 2 to ' + GROUND.stops + ' stops';
    let last = 0;
    for (const s of g.stops) {
      if (!Array.isArray(s) || s.length !== 2 || !Number.isFinite(s[0]) || s[0] < last || s[0] > 1 || typeof s[1] !== 'string' || !s[1].trim()) return 'ground.stops: each is [offset, colour], the offsets from 0 to 1 and never falling';
      last = s[0];
    }
    return '';
  }
  function paintGround(ctx, pal, w, h) {
    let err = '';
    if (pal.ground !== undefined && !(err = groundProblem(pal.ground))) {
      try {
        const g = pal.ground, round = g.shape === 'round';
        let fill, cx = 0, cy = 0, rx = 1, ry = 1;
        if (round) {
          const at = g.at || [.5, .5];
          cx = at[0] * w; cy = at[1] * h; rx = Math.max(cx, w - cx) * Math.SQRT2; ry = Math.max(cy, h - cy) * Math.SQRT2;
          fill = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
        } else {
          const a = g.from || [.5, 0], b = g.to || [.5, 1];
          fill = ctx.createLinearGradient(a[0] * w, a[1] * h, b[0] * w, b[1] * h);
        }
        for (const [o, c] of g.stops) fill.addColorStop(o, c);
        ctx.globalAlpha = 1; ctx.fillStyle = fill;
        if (round) { ctx.save(); try { ctx.translate(cx, cy); ctx.scale(rx, ry); ctx.fillRect((-cx - 1) / rx, (-cy - 1) / ry, (w + 2) / rx, (h + 2) / ry); } finally { ctx.restore(); } }
        else ctx.fillRect(0, 0, w, h);
        return '';
      } catch (e) { err = told(e); }
    }
    ctx.globalAlpha = 1; ctx.fillStyle = pal.bg; ctx.fillRect(0, 0, w, h);
    return err;
  }
  const groundColors = pal => [pal.bg].concat(pal.ground && !groundProblem(pal.ground) ? pal.ground.stops.map(s => s[1]) : []);

  const layerEnv = () => (typeof root.OffscreenCanvas === 'function' ? root.OffscreenCanvas : root.document && typeof root.document.createElement === 'function' ? root.document : null);
  function createLayer(cw, ch) {
    try {
      const canvas = typeof root.OffscreenCanvas === 'function' ? new root.OffscreenCanvas(cw, ch)
        : root.document && typeof root.document.createElement === 'function' ? Object.assign(root.document.createElement('canvas'), { width: cw, height: ch }) : null;
      const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
      return ctx ? { canvas, ctx } : null;
    } catch { return null; }
  }
  function backdropCacheKey(w, h, ratio, cw, ch, look, cam, mode, extra) {
    const pal = look.palette;
    let gk = '';
    if (pal.ground !== undefined) { try { gk = JSON.stringify(pal.ground); } catch { gk = String(pal.ground); } }
    return [w, h, ratio, cw, ch, mode, look.id || '', look.themeId || '', look.theme || '', look.font || '',
      pal.bg, pal.line, pal.ink, pal.caption, pal.muted, pal.accent, pal.panel,
      pal.cls ? Object.values(pal.cls).join(',') : '', gk, Array.isArray(pal.decor) ? pal.decor.join(',') : '',
      cam.yaw, cam.pitch, cam.distance, cam.lens || 1, ...cam.target, extra || ''].join('|');
  }

  /* ---------- colours, badges, icons & gauges ---------- */

  const lumKept = new Map(), nodeFillByPalette = new WeakMap();
  function rgbOf(color) {
    const t = typeof color === 'string' ? color.trim().toLowerCase() : '';
    let rgb = null, m;
    if ((m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(t))) rgb = [m[1] + m[1], m[2] + m[2], m[3] + m[3]].map(v => parseInt(v, 16));
    else if ((m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(t))) rgb = [m[1], m[2], m[3]].map(v => parseInt(v, 16));
    else if ((m = /^rgb\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*\)$/.exec(t))) rgb = [m[1], m[2], m[3]].map(Number);
    return rgb && rgb.every(v => v <= 255) ? rgb : null;
  }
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
  function contrast(a, b) {
    const la = luminance(a), lb = luminance(b);
    return la === null || lb === null ? 0 : (Math.max(la, lb) + .05) / (Math.min(la, lb) + .05);
  }
  function captionColor(pal, color) {
    if (pal.captionNode !== true) return pal.caption;
    for (const g of groundColors(pal)) if (contrast(color, g) < CAPTION_FLOOR) return pal.caption;
    return color;
  }
  function nodeFill(pal, color, highlighted) {
    let by = nodeFillByPalette.get(pal);
    if (!by) nodeFillByPalette.set(pal, by = new Map());
    let pair = by.get(color);
    if (!pair) {
      const bg = rgbOf(pal.bg), ink = rgbOf(color);
      pair = [1, 2].map(m => {
        const tint = Math.min(1, pal.fill * m);
        if (!(bg && ink && pal.solid && tint)) return null;
        const backing = pal.solid * (1 - tint), alpha = tint + backing;
        return { alpha, color: 'rgb(' + ink.map((v, i) => Math.round((v * tint + bg[i] * backing) / alpha)).join(',') + ')' };
      });
      by.set(color, pair);
    }
    return pair[highlighted ? 1 : 0];
  }

  const badgeSize = s => clamp(1.5 + s * 8.5, 2.6, 8);
  const badgeDiscRadius = (shape, s) => (shape === 'dot' || shape === 'ring' ? s * .42 + clamp(s * .28, .9, 1.6) : s + clamp(s * .42, 1, 2.5));
  function drawBadge(ctx, shape, x, y, s, color, backdrop, idleParent = false) {
    if (!shape) return;
    if (idleParent) { backdrop = '#5ee59c'; color = '#092c20'; }
    ctx.setLineDash(NO_DASH); ctx.globalAlpha = .92; ctx.fillStyle = backdrop;
    ctx.beginPath(); ctx.arc(x, y, badgeDiscRadius(shape, s), 0, TAU); ctx.fill();
    ctx.globalAlpha = 1; ctx.fillStyle = color; ctx.strokeStyle = color; ctx.lineWidth = Math.max(.75, s * .24);
    ctx.beginPath();
    if (shape === 'pyramid') { ctx.moveTo(x, y - s); ctx.lineTo(x + s, y + s * .8); ctx.lineTo(x - s, y + s * .8); ctx.closePath(); ctx.fill(); }
    else if (shape === 'cross') { ctx.moveTo(x - s * .8, y - s * .8); ctx.lineTo(x + s * .8, y + s * .8); ctx.moveTo(x + s * .8, y - s * .8); ctx.lineTo(x - s * .8, y + s * .8); ctx.lineWidth = Math.max(1.1, s * .36); ctx.stroke(); }
    else if (shape === 'ring') { ctx.arc(x, y, s * .42, 0, TAU); ctx.lineWidth = clamp(s * .17, 1, 1.35); ctx.stroke(); }
    else if (shape === 'diamond') { ctx.moveTo(x, y - s); ctx.lineTo(x + s * .8, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s * .8, y); ctx.closePath(); ctx.fill(); }
    else if (shape === 'hourglass') { ctx.moveTo(x - s * .7, y - s * .9); ctx.lineTo(x + s * .7, y - s * .9); ctx.lineTo(x - s * .7, y + s * .9); ctx.lineTo(x + s * .7, y + s * .9); ctx.closePath(); ctx.stroke(); }
    else if (shape === 'dot') { ctx.arc(x, y, s * .42, 0, TAU); ctx.fill(); }
  }
  function dotSprites(palette, ratio) {
    if (typeof root.OffscreenCanvas !== 'function' || !(ratio > 0 && ratio <= 4)) return null;
    const cell = Math.ceil(14 * ratio), width = cell / ratio, count = 45, strips = new Map();
    return { palette, ratio, draw(ctx, x, y, radius, color) {
      let strip = strips.get(color);
      if (!strip) {
        const canvas = new root.OffscreenCanvas(cell * count, cell), source = canvas.getContext('2d');
        if (!source) return false;
        strips.set(color, strip = { canvas, source, ready: new Uint8Array(count) });
      }
      const slot = clamp(Math.round((radius - BADGE_MIN) * 8), 0, count - 1), offset = slot * cell;
      if (!strip.ready[slot]) {
        strip.source.setTransform(ratio, 0, 0, ratio, offset, 0);
        drawBadge(strip.source, 'dot', width / 2, width / 2, BADGE_MIN + slot / 8, color, palette.bg);
        strip.ready[slot] = 1;
      }
      ctx.globalAlpha = 1;
      ctx.drawImage(strip.canvas, offset, 0, cell, cell, x - width / 2, y - width / 2, width, width);
      return true;
    } };
  }
  function iconCamera(mesh, size) {
    const usual = { yaw: ICON.yaw, pitch: ICON.pitch, distance: ICON.distance, target: ICON.target.slice() };
    const fits = (cam, pad) => mesh.vertices.every(v => { const q = project(v, cam, size, size); return q && q.x >= pad && q.x <= size - pad && q.y >= pad && q.y <= size - pad; });
    if (fits(usual, -size * ICON.slack)) return usual;
    const b = spaceKit.box(mesh.vertices, 0);
    const cam = { yaw: ICON.yaw, pitch: ICON.pitch, distance: ICON.far, target: [0, 1, 2].map(i => (b.min[i] + b.max[i]) / 2) };
    let near = ICON.distance, far = ICON.far;
    for (let i = 0; i < 22; i++) { cam.distance = (near + far) / 2; if (fits(cam, ICON.pad)) far = cam.distance; else near = cam.distance; }
    cam.distance = far;
    return cam;
  }
  function drawIcon(ctx, look, key, color, size) {
    const mesh = lookMesh(look, key), camera = iconCamera(mesh, size), pts = mesh.vertices.map(v => project(v, camera, size, size));
    ctx.clearRect(0, 0, size, size);
    if (mesh.facets) { paintFacets(ctx, mesh, pts, color, 1, look.palette); ctx.globalAlpha = 1; return; }
    ctx.globalAlpha = Math.min(1, look.palette.fill * 1.6); ctx.fillStyle = color;
    trace(ctx, filled(mesh, pts, hull(pts))); ctx.fill();
    ctx.globalAlpha = 1; ctx.strokeStyle = look.palette.outline || color; ctx.lineWidth = 1.2; ctx.lineJoin = 'round'; ctx.setLineDash(NO_DASH); ctx.beginPath();
    for (const [a, b] of mesh.lines) { ctx.moveTo(pts[a].x, pts[a].y); ctx.lineTo(pts[b].x, pts[b].y); }
    ctx.stroke();
  }
  function plinthRadiusOf(mesh) {
    let r = 0;
    for (const v of mesh.vertices) r = Math.max(r, Math.hypot(v[0], v[2]));
    return clamp(r + 4.5, 16, 32);
  }
  function contextGauge(n, pal, lineWidth) {
    if (!n || n.cls !== 'agent' || n.status === 'done') return null;
    const context = n.context !== undefined ? n.context : n.facts?.context;
    const contextMax = n.contextMax !== undefined ? n.contextMax : n.facts?.contextMax;
    if (!Number.isFinite(context) || context < 0 || !Number.isFinite(contextMax) || contextMax <= 0) return null;
    const ratio = context / contextMax;
    if (!Number.isFinite(ratio) || ratio < CONTEXT_WARN) return null;
    const urgent = ratio >= CONTEXT_URGENT, st = pal && pal.state, bw = Number.isFinite(lineWidth) && lineWidth > 0 ? lineWidth : 1;
    const pick = (...vals) => vals.find(v => typeof v === 'string' && v.trim()) || '#ffffff';
    return {
      ratio, sweepRatio: clamp(ratio, CONTEXT_WARN, 1), urgent,
      color: urgent ? pick(st?.needs, st?.failed, pal?.clash, pal?.accent, pal?.ink) : pick(st?.working, pal?.accent, pal?.ink),
      alpha: urgent ? 0.92 : 0.58, width: urgent ? Math.max(1.8, bw * 1.65) : Math.max(1.2, bw * 1.15)
    };
  }

  /* ---------- spaces & camera words ---------- */

  const SPACE_ID = /^[a-z][a-z0-9-]{0,31}$/;
  const DRAGS = ['turn', 'roll', 'look', 'pan', 'ground', 'slide', 'none'];
  const WHEELS = ['zoom', 'fly', 'scroll', 'step', 'lean', 'widen'];
  const SELECTS = ['none', 'pivot', 'face', 'behind', 'aim', 'focus'];
  const isRange = (r, low) => Array.isArray(r) && r.length === 2 && Number.isFinite(r[0]) && Number.isFinite(r[1]) && r[0] >= low && r[0] <= r[1];

  function spaceProblem(look) {
    const sp = look && look.space;
    if (!sp || typeof sp !== 'object') return 'space must be an object';
    if (typeof sp.id !== 'string' || !SPACE_ID.test(sp.id) || sp.id === FLOORS.id) return 'space.id must be a short name in lower case, and not "floors"';
    if (typeof sp.layout !== 'function') return 'space.layout must be a function';
    if (sp.camera !== undefined) {
      if (!sp.camera || typeof sp.camera !== 'object') return 'space.camera must be an object';
      const s = sp.camera.start;
      if (s !== undefined && !(s && Number.isFinite(s.yaw) && Number.isFinite(s.pitch) && Math.abs(s.pitch) <= Math.PI / 2)) return 'space.camera.start must be { yaw, pitch }, the pitch from -PI/2 to PI/2';
    }
    return '';
  }
  const spaceOf = look => (look && look.space !== undefined && !spaceProblem(look) ? look.space : null);
  const spaceId = look => { const sp = spaceOf(look); return sp ? sp.id : FLOORS.id; };

  function wordsOf(space) {
    const c = space && space.camera && typeof space.camera === 'object' ? space.camera : {}, s = c.start, flat = c.flat === true;
    const one = (w, list) => (list.includes(w) ? w : list[0]);
    return {
      start: s && Number.isFinite(s.yaw) && Number.isFinite(s.pitch) && Math.abs(s.pitch) <= Math.PI / 2 ? { yaw: s.yaw, pitch: s.pitch } : { yaw: CAMERA.yaw, pitch: CAMERA.pitch },
      turn: c.turn === 'locked' || c.turn === 'quarter' ? c.turn : isRange(c.turn, -Infinity) ? c.turn.slice() : 'free',
      tilt: c.tilt === 'locked' || c.tilt === 'free' ? c.tilt : isRange(c.tilt, -Infinity) ? c.tilt.slice() : [-.1, 1.5],
      drag: one(c.drag, DRAGS), altDrag: DRAGS.includes(c.altDrag) ? c.altDrag : 'pan', wheel: one(c.wheel, WHEELS),
      zoom: isRange(c.zoom, flat ? 1 : 0) ? c.zoom.slice() : [260, 14000],
      lens: isRange(c.lens, .001) ? c.lens.slice() : [.25, 4], flat, select: one(c.select, SELECTS)
    };
  }
  function basis(up, forward) {
    const U = normal(up || [0, 1, 0]) || [0, 1, 0];
    const sq = v => { const d = v[0] * U[0] + v[1] * U[1] + v[2] * U[2]; return [v[0] - d * U[0], v[1] - d * U[1], v[2] - d * U[2]]; };
    let F = isPoint(forward) ? sq(forward) : [0, 0, 0];
    if (Math.hypot(...F) < .1) F = sq([0, 0, 1]);
    if (Math.hypot(...F) < .1) F = cross([1, 0, 0], U);
    F = normal(F);
    return { right: cross(U, F), up: U, forward: F };
  }
  function faceBasis(cam) {
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    return { r: [cy, 0, -sy], u: [sy * sp, cp, cy * sp], f: [sy * cp, -sp, cy * cp] };
  }

  const spaceKit = {
    box(points, pad = 0) {
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (const p of points) for (let i = 0; i < 3; i++) { if (p[i] < min[i]) min[i] = p[i]; if (p[i] > max[i]) max[i] = p[i]; }
      return { min: min.map(v => v - pad), max: max.map(v => v + pad) };
    },
    boxOr(points, pad, empty) { return points.length ? spaceKit.box(points, pad) : empty; },
    circle(center, radius, segments, up) {
      const n = clamp(Math.round(segments || 48), 3, 96), B = basis(up || [0, 1, 0]), out = [];
      for (let i = 0; i <= n; i++) {
        const a = (i % n) / n * TAU, x = Math.cos(a) * radius, z = Math.sin(a) * radius;
        out.push([0, 1, 2].map(j => center[j] + x * B.right[j] + z * B.forward[j]));
      }
      return out;
    },
    quad(a, c, b, steps = 14) {
      const n = clamp(Math.round(steps), 2, 63), out = [];
      for (let s = 0; s <= n; s++) { const t = s / n, u = 1 - t; out.push([0, 1, 2].map(i => u * u * a[i] + 2 * u * t * c[i] + t * t * b[i])); }
      return out;
    },
    archAlong(a, b, lift, up, steps) {
      const U = normal(up || [0, 1, 0]) || [0, 1, 0];
      return spaceKit.quad(a, [0, 1, 2].map(i => (a[i] + b[i]) / 2 + (lift || 0) * U[i]), b, steps || 14);
    },
    elbow(a, b, order) {
      const axes = [], out = [a.slice()], at = a.slice();
      for (const ch of String(order || 'xz') + 'xyz') { const i = 'xyz'.indexOf(ch); if (i >= 0 && !axes.includes(i)) axes.push(i); }
      for (const i of axes) { if (at[i] !== b[i]) { at[i] = b[i]; out.push(at.slice()); } }
      if (out.length < 2) out.push(b.slice());
      return out;
    },
    add(p, d, by) { return [p[0] + d[0] * by, p[1] + d[1] * by, p[2] + d[2] * by]; },
    cut(s, n, mark = '\u2026') { return s.length > n ? s.slice(0, n - mark.length) + mark : s; },
    dedupe(points, minLen = 2) {
      const out = [];
      for (const p of points) {
        const prev = out[out.length - 1];
        if (!prev || prev[0] !== p[0] || prev[1] !== p[1] || prev[2] !== p[2]) out.push(p);
      }
      return out.length >= minLen ? out : null;
    },
    litCol(model, places, selected) {
      if (!selected || !places.has(selected)) return null;
      const col = model.nodes.get(selected).col, ids = [];
      for (const id of places.keys()) if (model.nodes.get(id).col === col) ids.push(id);
      return ids.slice(0, 200);
    },
    rectXZ(x0, z0, x1, z1, y = 0, closed = false) {
      const r = [[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]];
      return closed ? r.concat([r[0]]) : r;
    },
    nonEmpty(items) { return items.filter(it => !((it.lines && !it.lines.length) || (it.fill && !it.fill.length) || (it.dots && !it.dots.length))); }
  };

  function groups(model) {
    const by = new Map(), servers = [];
    for (const n of model.nodes.values()) {
      if (n.folded) continue;
      if (n.col === L.DOCK) { servers.push(n); continue; }
      let g = by.get(n.col);
      if (!g) {
        const key = model.columns[n.col] || '', s = key ? model.sessions.get(key) : null, a = s ? model.nodes.get(s.agentId) : null;
        by.set(n.col, g = { col: n.col, key, kind: s ? s.kind : '', ws: a && typeof a.ws === 'string' ? a.ws : '',
          space: a && typeof a.space === 'string' ? a.space.trim() : '', agent: null, subagents: [], tools: [], resources: [], stacks: [], all: [] });
      }
      g.all.push(n);
      if (n.cls === 'agent') g.agent = n; else if (n.cls === 'subagent') g.subagents.push(n); else if (n.cls === 'tool') g.tools.push(n);
      else if (n.cls === 'resource') g.resources.push(n); else if (n.cls === 'stack') g.stacks.push(n);
    }
    return { sessions: [...by.values()].sort((a, b) => a.col - b.col), servers };
  }

  const meshKeyOf = (n, look, fileType) => (n.cls === 'agent' ? agentMesh(look, n.kind) : n.drawer ? (n.drawerOpen ? 'file.drawer-open' : 'file.drawer')
    : n.cls === 'resource' ? (n.kind === 'file' ? 'file.' + (fileType || fileTypeOf(n)) : 'resource.' + n.kind)
    : n.isProcess ? 'proc.' + procKindOf(n) : toolKind(n) ? 'tool.' + n.toolClass : n.cls);
  const sizeOf = n => (n.drawer ? 1 + Math.min(.45, Math.log2(1 + (n.count || 1)) * .12) : n.cls === 'resource' ? 1 + Math.min(MAX_GROWTH, Math.log2(1 + n.touches) * .16) : 1);

  function askSpace(look, model, input, view) {
    const sp = look && look.space, name = sp && typeof sp === 'object' && typeof sp.id === 'string' && sp.id ? sp.id : 'space';
    const refuse = why => ({ S: null, error: name + ': ' + why }), problem = spaceProblem(look);
    if (problem) return refuse(problem);
    input = input || {};
    const pal = look.palette, own = new Map();
    const meshOf = key => {
      if (view) return view.meshFor(key);
      let m = own.get(key);
      if (!m) { m = lookMesh(look, key); m.height = Math.max(...m.vertices.map(v => v[1])); own.set(key, m); }
      return m;
    };
    const selected = typeof input.selected === 'string' ? input.selected : '', isolated = Number.isInteger(input.isolated) ? input.isolated : null, separated = input.separated === true;
    const extra = [...model.nodes.values()].filter(n => (n.slot >= L.SLOTS || n.col >= 12) && !n.folded);
    const base = extra.length ? Object.create(model) : model;
    if (extra.length) {
      base.nodes = new Map(model.nodes); base.columns = model.columns.slice(0, 12);
      base.sessions = new Map([...model.sessions].filter(([, s]) => s.col < 12));
      for (const n of extra) base.nodes.delete(n.id);
      base.cells = new Map();
      for (const [k, cell] of model.cells) if (cell.col < 12) base.cells.set(k, { ...cell, slots: cell.slots.map(id => (id != null && base.nodes.has(id) ? id : null)) });
    }
    let out;
    try {
      out = sp.layout(Object.freeze({ model: base, selected: base.nodes.has(selected) ? selected : '', isolated, separated, palette: pal,
        heightOf: id => { const n = model.nodes.get(id); return n ? meshOf(meshKeyOf(n, look)).height * sizeOf(n) : 0; } }));
      if (extra.length) extendGroups(out, model, extra, isolated, selected, wordsOf(sp));
    } catch (e) { return refuse('layout throws: ' + told(e)); }
    try { return { S: buildSpace(sp, out, look, model, { selected, isolated, separated }, view, meshOf), error: '' }; }
    catch (e) { return refuse(e && e.refused ? e.refused : 'its answer cannot be drawn: ' + told(e)); }
  }

  function extendGroups(out, model, extra, isolated, selected, camera) {
    if (!out || !(out.places instanceof Map)) return;
    const { r: right, u: up } = faceBasis({ yaw: out.view?.yaw ?? camera.start.yaw, pitch: out.view?.pitch ?? camera.start.pitch });
    const occupied = [...out.places.values()].map(p => p?.at).filter(isVec), cells = new Map();
    for (const [id, place] of [...out.places]) {
      const n = model.nodes.get(id);
      if (!n || !isVec(place?.at)) continue;
      const k = n.col + '|' + n.floor;
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push(place);
    }
    const fallbackAt = isVec(out.center) ? out.center : [0, 0, 0], counts = new Map(), fit = [];
    for (const n of extra) {
      if (isolated !== null && n.col !== isolated && n.col !== L.DOCK) continue;
      const k = n.col + '|' + n.floor, anchors = cells.get(k) || cells.get((n.col % 12) + '|' + n.floor) || [];
      const idx = counts.get(k) || 0;
      counts.set(k, idx + 1);
      const anchor = anchors[idx % anchors.length] || { at: fallbackAt }, col = Math.floor(Math.max(0, n.col) / 12);
      let row = 1 + Math.floor(idx / Math.max(1, anchors.length)), at;
      do { at = anchor.at.map((v, i) => v + 42 * (row * up[i] + col * right[i])); row++; }
      while (occupied.some(p => Math.abs(at[0] - p[0]) < 24 && Math.abs(at[1] - p[1]) < 24 && Math.abs(at[2] - p[2]) < 24));
      occupied.push(at); out.places.set(n.id, { ...anchor, at }); fit.push(at);
      if (selected === n.id) {
        if (camera.wheel === 'widen') {
          const eye = isVec(out.view?.target) ? out.view.target : [0, 0, 0], dx = at[0] - eye[0], dy = at[1] - eye[1], dz = at[2] - eye[2], hz = Math.hypot(dx, dz);
          if (hz > 1e-6 || Math.abs(dy) > 1e-6) out.focus = { yaw: Math.atan2(dx, dz), pitch: -Math.atan2(dy, hz) };
        } else out.focus = { target: at };
      }
    }
    if (!fit.length || (out.box && (!isVec(out.box.min) || !isVec(out.box.max)))) return;
    const box = spaceKit.box(fit, 35);
    if (out.box) out.box = spaceKit.box([out.box.min, out.box.max, box.min, box.max]);
    if (out.fit && out.fit.length <= 510) out.fit = [...out.fit, box.min, box.max];
    if (out.route) { const route = out.route, added = new Set(extra.map(n => n.id)); out.route = (item, a, b) => (added.has(a.id) || added.has(b.id) ? null : route(item, a, b)); }
  }

  function buildSpace(sp, out, look, model, input, view, meshOf) {
    const no = why => { throw { refused: why }; }, pal = look.palette, isolated = input.isolated;
    if (!out || typeof out !== 'object') no('layout did not return an object');
    if (!(out.places instanceof Map)) no('places is not a Map');
    if (out.route != null && typeof out.route !== 'function') no('route is not a function');
    const eye = view || { look, model, providerOf: View.prototype.providerOf, colorOf: View.prototype.colorOf, visual: View.prototype.visual };
    const nodes = new Map(), low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    const grow = p => { for (let i = 0; i < 3; i++) { if (p[i] < low[i]) low[i] = p[i]; if (p[i] > high[i]) high[i] = p[i]; } };
    let missing = 0, first = '', faces = false;
    for (const n of model.nodes.values()) {
      if (n.folded) continue;
      const place = out.places.get(n.id);
      if (place === undefined) { if (isolated === null || n.col === isolated || n.col === L.DOCK) { missing++; if (!first) first = n.id; } continue; }
      if (!place || typeof place !== 'object') no('the place of ' + n.id + ' is not an object');
      if (!isVec(place.at)) no('the place of ' + n.id + ': at is not three finite numbers within 100000');
      const face = place.face === undefined || place.face === false ? false : place.face;
      if (face !== false && face !== true && face !== 'lie') no('the place of ' + n.id + ': face must be true or "lie"');
      if (face && (place.up !== undefined || place.forward !== undefined)) no('the place of ' + n.id + ': face excludes up and forward');
      if (place.up !== undefined && (!isPoint(place.up) || !normal(place.up))) no('the place of ' + n.id + ': up is not three finite numbers, or is zero');
      if (place.forward !== undefined && !isPoint(place.forward)) no('the place of ' + n.id + ': forward is not three finite numbers');
      if (place.side !== undefined && place.side !== -1 && place.side !== 0 && place.side !== 1) no('the place of ' + n.id + ': side must be -1, 0 or 1');
      const v = eye.visual(n), mesh = meshOf(v.mesh), k = v.size, at = place.at.slice(), H = mesh.height;
      const rec = { n, v, mesh, k, at, basis: null, face, side: place.side !== undefined ? place.side : n.cls === 'agent' ? 0 : n.slot % 3 - 1, verts: null, mid: null, top: null, ports: null };
      if (face) {
        faces = true; rec.mid = at; rec.top = [at[0], at[1] + H * k / 2, at[2]];
        const reach = H * k / 2 + 31 * k;
        grow([at[0] - reach, at[1] - reach, at[2] - reach]); grow([at[0] + reach, at[1] + reach, at[2] + reach]);
      } else if (place.up === undefined && place.forward === undefined) {
        rec.verts = mesh.vertices.map(q => [at[0] + q[0] * k, at[1] + q[1] * k, at[2] + q[2] * k]);
        rec.mid = [at[0], at[1] + H * k / 2, at[2]]; rec.top = [at[0], at[1] + H * k, at[2]];
        if (n.cls === 'mcp') rec.ports = Array.from({ length: M.PORT_CAP }, (_, i) => {
          const a = -Math.PI / 2 + i / M.PORT_CAP * TAU, y = at[1] + H / 2;
          return [19, 28].map(r => [at[0] + Math.cos(a) * r, y, at[2] + Math.sin(a) * r]);
        });
      } else {
        const B = rec.basis = basis(place.up, place.forward), { right: R, up: U, forward: F } = B;
        rec.verts = mesh.vertices.map(q => [0, 1, 2].map(i => at[i] + k * (q[0] * R[i] + q[1] * U[i] + q[2] * F[i])));
        rec.mid = spaceKit.add(at, U, H * k / 2); rec.top = spaceKit.add(at, U, H * k);
        if (n.cls === 'mcp') {
          const c = spaceKit.add(at, U, H / 2);
          rec.ports = Array.from({ length: M.PORT_CAP }, (_, i) => {
            const a = -Math.PI / 2 + i / M.PORT_CAP * TAU, x = Math.cos(a), z = Math.sin(a);
            return [19, 28].map(r => [0, 1, 2].map(j => c[j] + r * (x * R[j] + z * F[j])));
          });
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
    for (const k of ['near', 'lit']) if (out[k] !== undefined && !(Array.isArray(out[k]) && out[k].every(id => typeof id === 'string'))) no(k + ' is not a list of ids');
    const anchors = {};
    if (out.anchors !== undefined) {
      const keys = out.anchors && typeof out.anchors === 'object' && !Array.isArray(out.anchors) ? Object.keys(out.anchors) : null;
      if (!keys || keys.length > 16 || !keys.every(k => isVec(out.anchors[k]))) no('anchors must be an object of at most 16 finite points');
      for (const k of keys) anchors[k] = out.anchors[k].slice();
    }
    let axis;
    if (out.axis !== undefined) {
      const a = out.axis, dir = a && isPoint(a.dir) ? normal(a.dir) : null;
      if (!a || typeof a !== 'object' || !isVec(a.origin) || !dir || !Number.isFinite(a.min) || !Number.isFinite(a.max) || a.min > a.max || !(Number.isFinite(a.step) && a.step > 0)
        || (a.stops !== undefined && !(Array.isArray(a.stops) && a.stops.every(s => Number.isFinite(s) && s >= a.min && s <= a.max)))
        || (a.distance !== undefined && !(Number.isFinite(a.distance) && a.distance >= 0))) no('axis must be { origin, dir, min, max, step, stops, distance }');
      axis = { origin: a.origin.slice(), dir, min: a.min, max: a.max, step: a.step, stops: a.stops ? a.stops.slice().sort((x, y) => x - y) : undefined, distance: a.distance };
    }
    const poseOf = k => {
      const p = out[k];
      if (p === undefined) return undefined;
      if (!p || typeof p !== 'object' || (p.target !== undefined && !isVec(p.target)) || (p.distance !== undefined && !(Number.isFinite(p.distance) && p.distance >= 0))
        || (p.yaw !== undefined && !Number.isFinite(p.yaw)) || (p.pitch !== undefined && !Number.isFinite(p.pitch))) no(k + ' must be { target, distance, yaw, pitch }');
      const pose = {};
      for (const f of ['yaw', 'pitch', 'distance']) if (p[f] !== undefined) pose[f] = p[f];
      if (p.target !== undefined) pose.target = p.target.slice();
      return pose;
    };
    const pose = poseOf('view'), focus = poseOf('focus');
    if (out.lean !== undefined && !(Number.isFinite(out.lean) && out.lean >= 0)) no('lean must be a distance, 0 or more');

    const scenery = compileScenery(out.scenery, pal, t => look.caption(t));
    const scene = { bounds: box, anchors }, chosen = model.nodes.get(input.selected), col = chosen && chosen.col !== L.DOCK ? chosen.col : null;
    const near = new Set(out.near !== undefined ? out.near : col === null ? [] : [...nodes.values()].filter(r => r.n.col === col).map(r => r.n.id));
    const S = {
      id: sp.id, nodes, faces, box, fit: out.fit ? out.fit.map(p => p.slice()) : null,
      ops: scenery.ops, labels: scenery.labels, count: scenery.count, over: scenery.over, anchors, scene, sceneJSON: JSON.stringify(scene),
      near, lit: new Set((out.lit || []).slice(0, 200)), center: out.center ? out.center.slice() : [0, 1, 2].map(i => (box.min[i] + box.max[i]) / 2),
      axis, view: pose, focus, lean: out.lean || 0, words: sp.words && typeof sp.words === 'object' ? sp.words : {}, camera: wordsOf(sp), routeErrors: 0
    };
    const memo = new Map(), U0 = [0, 1, 0];
    const tipOf = (rec, item) => {
      if (item.kind !== 'mcp' || rec.n.cls !== 'mcp' || !rec.ports) return null;
      const idx = [...rec.n.ports.keys()].indexOf(item.port);
      return idx < 0 || idx >= M.PORT_CAP ? null : rec.ports[idx][1];
    };
    const endOf = (rec, port) => ({ id: rec.n.id, node: rec.n, at: rec.at.slice(), up: (rec.basis ? rec.basis.up : U0).slice(), middle: rec.mid.slice(), top: rec.top.slice(), port: port ? port.slice() : null });
    S.routeFor = (item, a, b) => {
      if (typeof out.route !== 'function') return null;
      const key = (item.kind === 'clash' ? 'c|' : 'l|') + item.id;
      if (memo.has(key)) return memo.get(key);
      let got = null;
      try {
        const r = out.route(item, endOf(a, null), endOf(b, tipOf(b, item)));
        if (r != null) {
          const pts = Array.isArray(r) ? r : r && r.points;
          if (Array.isArray(pts) && pts.length >= 2 && pts.length <= 64 && pts.every(isVec)) got = { points: pts.map(p => p.slice()), weight: Number.isFinite(r.weight) ? clamp(r.weight, 1, 3) : 1 };
          else S.routeErrors++;
        }
      } catch { S.routeErrors++; }
      memo.set(key, got);
      return got;
    };
    S.routeOf = item => {
      const clash = item.kind === 'clash', a = nodes.get(model.visibleId(clash ? item.a : item.from)), b = nodes.get(model.visibleId(clash ? item.b : item.to));
      if (!a || !b || a === b) return null;
      const own = S.routeFor(item, a, b);
      if (own) return own.points;
      const to = clash ? b.mid : tipOf(b, item) || b.mid, lift = clash ? 58 : item.kind === 'mcp' ? 46 : 0;
      return lift ? Array.from({ length: 15 }, (_, i) => arch(a.mid, to, i / 14, lift)) : [a.mid.slice(), to.slice()];
    };
    return S;
  }

  /* ---------- plinth, gauge & reticle helpers ---------- */

  function gaugeBasis(item, cam, middle) {
    const rec = item.rec, fb = faceBasis(cam);
    if (rec && rec.face) return { center: rec.face === 'lie' ? item.base : middle(item), right: fb.r, forward: fb.u, flat: rec.face !== 'lie' };
    const right = rec?.basis?.right || [1, 0, 0], up = rec?.basis?.up || [0, 1, 0], forward = rec?.basis?.forward || [0, 0, 1];
    if (Math.abs(up[0] * fb.f[0] + up[1] * fb.f[1] + up[2] * fb.f[2]) < 0.08) return { center: middle(item), right: fb.r, forward: fb.u, flat: true };
    return { center: item.base, right, forward, flat: false };
  }
  function strokeEllipse(ctx, P, b, rx, ry, steps, angleAt, stroke, color, alpha, width, dash) {
    const bc = b.center, br = b.right, bf = b.forward;
    ctx.beginPath();
    let pen = false, segs = 0;
    for (let i = 0; i <= steps; i++) {
      const a = angleAt(i), u = Math.cos(a) * rx, v = Math.sin(a) * ry;
      const q = P([bc[0] + u * br[0] + v * bf[0], bc[1] + u * br[1] + v * bf[1], bc[2] + u * br[2] + v * bf[2]]);
      if (!q) { pen = false; continue; }
      if (pen) { ctx.lineTo(q.x, q.y); segs++; } else { ctx.moveTo(q.x, q.y); pen = true; }
    }
    if (segs > 0) stroke(color, alpha, width, dash);
  }
  function drawContextGauge(ctx, P, item, gauge, cam, middle, stroke, ratio) {
    const r = (item.mesh.plinthRadius || plinthRadiusOf(item.mesh)) * item.k, b = gaugeBasis(item, cam, middle);
    const ry = b.flat ? clamp(item.mesh.height * item.k / 2 + 4.5, 12, r) : r, sweep = gauge.sweepRatio * TAU, steps = Math.max(12, Math.round(32 * gauge.sweepRatio));
    strokeEllipse(ctx, P, b, r, ry, steps, i => (i === steps && gauge.sweepRatio >= 1 ? Math.PI / 2 : Math.PI / 2 - sweep * (i / steps)),
      stroke, gauge.color, gauge.alpha, zoomLineWidth(gauge.width, item.c.scale, ratio, gauge.urgent ? 1.45 : 1.05), NO_DASH);
  }
  function drawMcpPlinth(ctx, P, item, cam, middle, stroke, color, active, lw, ratio) {
    const r = (item.mesh.plinthRadius || plinthRadiusOf(item.mesh)) * item.k * .92, b = gaugeBasis(item, cam, middle);
    const ry = b.flat ? clamp(item.mesh.height * item.k / 2 + 4, 12, r) : r, s = item.c.scale, w = zoomLineWidth((lw || 1) * .8, s, ratio, .9), dl = clamp(4 * s, 1.5, 4);
    strokeEllipse(ctx, P, b, r, ry, 20, i => i / 20 * TAU, stroke, color, active ? .82 : .42, w, active ? NO_DASH : [dl, dl]);
    if (active && s >= .3) strokeEllipse(ctx, P, b, r * .74, ry * .74, 20, i => i / 20 * TAU, stroke, color, .55, zoomLineWidth(w * .8, s, ratio, .8), NO_DASH);
  }
  function drawProcessRing(ctx, P, item, cam, middle, stroke, color, active, lw, ratio) {
    const r = (item.mesh.plinthRadius || plinthRadiusOf(item.mesh)) * item.k * .86, b = gaugeBasis(item, cam, middle);
    const ry = b.flat ? clamp(item.mesh.height * item.k / 2 + 3, 10, r) : r, s = item.c.scale, dl = clamp(3 * s, 1.5, 3.5);
    strokeEllipse(ctx, P, b, r, ry, 18, i => i / 18 * TAU, stroke, color, active ? .82 : .42, zoomLineWidth((lw || 1) * .8, s, ratio, .9), active ? NO_DASH : [dl, dl]);
  }
  function checkPipColor(checks, pal) {
    if (checks === undefined || checks === null || checks === false) return '';
    if (checks === true) return pal.state.done;
    if (typeof checks === 'string') {
      const v = checks.toLowerCase();
      if (/fail|err|red/.test(v)) return pal.state.failed;
      if (/pass|ok|green|done/.test(v)) return pal.state.done;
      if (/run|pend|wait|warn/.test(v)) return pal.state.needs;
      return pal.muted;
    }
    if (typeof checks === 'number') return checks > 0 ? pal.state.done : pal.muted;
    if (typeof checks === 'object') {
      if (checks.ok === false || (checks.failed || 0) > 0) return pal.state.failed;
      if ((checks.pending || 0) > 0 || checks.status === 'running') return pal.state.needs;
      if (checks.ok === true || (checks.passed || 0) > 0) return pal.state.done;
      return pal.muted;
    }
    return '';
  }
  function drawTaskPips(ctx, n, item, pal, s, ratio) {
    if (!n || n.cls !== 'agent' || !(s > .22)) return 0;
    const pips = [];
    if (typeof n.taskState === 'string' && n.taskState) {
      const map = { queued: pal.state.idle, starting: pal.accent, running: pal.state.working, review: pal.state.needs, failed: pal.state.failed, done: pal.state.done };
      pips.push({ kind: 'state', color: map[n.taskState] || pal.accent });
    }
    if (n.goalMode) pips.push({ kind: 'goal', color: pal.accent });
    if (n.swarmMode) pips.push({ kind: 'swarm', color: pal.cls.subagent || pal.accent });
    const chk = checkPipColor(n.checks, pal);
    if (chk) pips.push({ kind: 'check', color: chk });
    if (!pips.length) return 0;
    const r = clamp(2.2 + s * 2.2, 2.4, 4.4), gap = r * 2.5 + 2.5;
    const x0 = item.c.x - ((pips.length - 1) * gap) / 2, y = item.maxY + r + 3;
    const ringCol = contrast(pal.bg, pal.ink) >= 3 ? pal.ink : pal.line;
    ctx.setLineDash(NO_DASH);
    for (let i = 0; i < pips.length; i++) {
      const p = pips[i], px = x0 + i * gap;
      ctx.globalAlpha = .92; ctx.fillStyle = pal.bg;
      ctx.beginPath(); ctx.arc(px, y, r + 1.1, 0, TAU); ctx.fill();
      ctx.strokeStyle = ringCol; ctx.lineWidth = zoomLineWidth(.75, s, ratio, .7); ctx.stroke();
      ctx.globalAlpha = 1; ctx.fillStyle = p.color; ctx.strokeStyle = p.color;
      if (p.kind === 'goal') {
        ctx.beginPath(); ctx.moveTo(px, y - r); ctx.lineTo(px + r, y); ctx.lineTo(px, y + r); ctx.lineTo(px - r, y); ctx.closePath(); ctx.fill();
      } else if (p.kind === 'swarm') {
        const sr = Math.max(1.1, r * .46);
        ctx.beginPath(); ctx.arc(px - sr * .9, y - sr * .4, sr, 0, TAU); ctx.arc(px + sr * .9, y - sr * .4, sr, 0, TAU); ctx.arc(px, y + sr * .9, sr, 0, TAU); ctx.fill();
      } else if (p.kind === 'check') {
        ctx.beginPath(); ctx.rect(px - r * .72, y - r * .72, r * 1.44, r * 1.44); ctx.fill();
      } else {
        ctx.beginPath(); ctx.arc(px, y, r * .78, 0, TAU); ctx.fill();
      }
    }
    return pips.length;
  }
  function drawToolBrackets(ctx, P, item, cam, middle, stroke, color, active, lw, ratio) {
    const s = (item.mesh.plinthRadius || plinthRadiusOf(item.mesh)) * item.k * .72, b = gaugeBasis(item, cam, middle);
    const sy = b.flat ? clamp(item.mesh.height * item.k / 2 + 3, 10, s) : s, arm = s * .38, army = sy * .38;
    const bc = b.center, br = b.right, bf = b.forward;
    const pt = (u, v) => P([bc[0] + u * br[0] + v * bf[0], bc[1] + u * br[1] + v * bf[1], bc[2] + u * br[2] + v * bf[2]]);
    ctx.beginPath();
    let segs = 0;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const c = pt(sx * s, sz * sy), a = pt(sx * (s - arm), sz * sy), d = pt(sx * s, sz * (sy - army));
      if (c && a) { ctx.moveTo(a.x, a.y); ctx.lineTo(c.x, c.y); segs++; }
      if (c && d) { ctx.moveTo(c.x, c.y); ctx.lineTo(d.x, d.y); segs++; }
    }
    if (segs > 0) stroke(color, active ? .82 : .42, zoomLineWidth((lw || 1) * .8, item.c.scale, ratio, .9), NO_DASH);
  }
  function drawInspectReticle(ctx, item, stroke, color, ratio) {
    const pad = 7, arm = clamp((item.maxX - item.minX) * .3, 8, 16);
    const x0 = item.minX - pad, x1 = item.maxX + pad, y0 = item.minY - pad, y1 = item.maxY + pad;
    ctx.beginPath();
    ctx.moveTo(x0, y0 + arm); ctx.lineTo(x0, y0); ctx.lineTo(x0 + arm, y0);
    ctx.moveTo(x1 - arm, y0); ctx.lineTo(x1, y0); ctx.lineTo(x1, y0 + arm);
    ctx.moveTo(x0, y1 - arm); ctx.lineTo(x0, y1); ctx.lineTo(x0 + arm, y1);
    ctx.moveTo(x1 - arm, y1); ctx.lineTo(x1, y1); ctx.lineTo(x1, y1 - arm);
    stroke(color, .92, zoomLineWidth(1.8, item.c.scale, ratio, 1.4), NO_DASH);
  }
  function fitText(ctx, text, room) {
    if (!(room > 0) || text.length <= 3 || ctx.measureText(text).width <= room) return text;
    let lo = 3, hi = text.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(text.slice(0, mid) + '…').width <= room) lo = mid; else hi = mid - 1;
    }
    return text.slice(0, lo) + '…';
  }

  // End-on views project the sessions into a vertical stack. Line up their
  // names outside the stack, clearing the workspace titles on the tile edges.
  function captionColumn(agents, tiles, width) {
    if (agents.length < 2) return null;
    const left = Math.min(...agents.map(a => a.minX)), right = Math.max(...agents.map(a => a.maxX));
    const top = Math.min(...agents.map(a => a.minY)), bottom = Math.max(...agents.map(a => a.maxY));
    if (right - left > Math.min(220, width / 4, bottom - top)) return null;
    let start = left, end = right;
    for (const t of tiles) {
      if (t.x > right + 90 || t.x + t.w < left - 90 || t.y < top - 80 || t.y > bottom + 80) continue;
      start = Math.min(start, t.x); end = Math.max(end, t.x + t.w);
    }
    return { left: Math.floor(start) - 24, right: Math.ceil(end) + 24 };
  }

  // Captions stay in screen pixels. Give a session a short leader into free
  // space beside it, falling back to rows above or below in a horizontal run.
  function placeCaption(item, bw, bh, third, w, h, placed, obstacles, focus, column) {
    const { n, c, minX, minY, maxX, maxY } = item, agent = n.cls === 'agent';
    const mark = item.v.badge ? badgeDiscRadius(item.v.badge, badgeSize(c.scale)) * (1 + BADGE_OUT) : 0;
    const at = (x, y, side = 0) => ({ x, y, w: bw, h: bh, id: n.id, side });
    const cx = clamp(c.x - bw / 2, 0, w - bw), cy = clamp(c.y - bh / 2, 0, h - bh);
    const below = at(cx, maxY + (agent ? 10 : n.cls === 'resource' ? 9 : 3)), above = at(cx, minY - bh - Math.max(mark + 2, 6));
    const gap = agent ? Math.max(24, mark + 4) : 5;
    const right = at(maxX + (agent ? gap : mark + gap), cy, 1), left = at(minX - bw - gap, cy, -1);
    const tries = agent ? [right, left, below, above] : third === 0 ? [left, below, above, right]
      : third === 2 ? [right, below, above, left] : [below, above, right, left];
    if (agent) {
      if (column) tries.unshift(at(column.right, cy, 1), at(column.left - bw, cy, -1));
      for (const dy of [bh + 4, -bh - 4]) {
        tries.push(at(right.x, cy + dy, 1), at(left.x, cy + dy, -1), dy > 0 ? at(cx, below.y + dy) : at(cx, above.y + dy));
      }
    }
    const fits = b => b.x >= 0 && b.x + bw <= w && b.y >= 0 && b.y + bh <= h && !placed.some(o => overlap(o, b));
    const box = tries.find(b => fits(b) && !obstacles.some(o => overlap(o, b)));
    if (box || !focus) return box;
    // Keep the focused caption on screen even on a narrow panel.
    return tries.find(fits) || [at(cx, clamp(below.y, 0, h - bh)), at(cx, clamp(above.y, 0, h - bh))].find(fits);
  }

  /* ---------- drawing on change ---------- */

  class Redraw {
    constructor(draw, env = {}, beforeDataFrame = null) {
      this.drawFn = draw;
      this.beforeDataFrame = beforeDataFrame;
      this.raf = env.raf || (fn => root.requestAnimationFrame(fn));
      this.setTimeout = env.setTimeout || ((fn, ms) => setTimeout(fn, ms));
      this.clearTimeout = env.clearTimeout || (id => clearTimeout(id));
      this.now = env.now || (() => performance.now());
      this.gap = DATA_GAP; this.frames = 0; this.byReason = {};
      this.pending = false; this.reasons = new Set(); this.timer = null; this.lastData = -Infinity; this.destroyed = false;
    }
    request(reason) {
      if (this.destroyed) return;
      this.reasons.add(reason);
      if (this.pending) return;
      if (reason === 'data' || reason === 'decay') {
        const wait = this.lastData + this.gap - this.now();
        if (wait > 0) {
          const arm = ms => {
            this.timer = this.setTimeout(() => {
              this.timer = null;
              if (this.destroyed || !this.reasons.size || this.pending) return;
              const slow = [...this.reasons].every(r => r === 'data' || r === 'decay'), left = slow ? this.lastData + this.gap - this.now() : 0;
              if (left > 0) arm(left); else this.queue();
            }, ms);
          };
          if (this.timer === null) arm(wait);
          return;
        }
      }
      this.queue();
    }
    queue() {
      if (this.pending || this.destroyed) return;
      this.pending = true;
      this.raf(() => {
        let reasons = this.reasons;
        this.pending = false;
        if (this.destroyed || !reasons.size) { this.reasons = new Set(); return; }
        // A moving dot needs the next frame, but must not drag a full scene
        // rebuild along on every animation tick. Input still bypasses the gap.
        if (reasons.has('motion') && reasons.size > 1 && this.now() < this.lastData + this.gap &&
            [...reasons].every(r => r === 'motion' || r === 'data' || r === 'decay')) {
          reasons.delete('motion');
          this.request(reasons.has('data') ? 'data' : 'decay');
          reasons = new Set(['motion']);
        }
        const data = reasons.has('data') || reasons.has('decay');
        if (data) this.lastData = this.now();
        if (reasons.has('data') && this.beforeDataFrame) {
          // Camera fitting during projection belongs to this same frame.
          this.pending = true;
          try { this.beforeDataFrame(); } finally { this.pending = false; }
        }
        if (reasons === this.reasons) this.reasons = new Set();
        this.frames++;
        for (const r of reasons) this.byReason[r] = (this.byReason[r] || 0) + 1;
        this.drawFn(reasons);
        if (data) this.gap = Math.max(DATA_GAP, Math.min(100, 2 * (this.now() - this.lastData)));
      });
    }
    cancel() {
      this.destroyed = true; this.pending = false; this.reasons.clear();
      if (this.timer !== null) { this.clearTimeout(this.timer); this.timer = null; }
    }
  }

  /* ---------- the view ---------- */

  class View {
    constructor(canvas, options) {
      this.canvas = canvas; this.ctx = canvas.getContext('2d');
      if (!this.ctx) throw new Error('A Canvas 2D context is required.');
      this.model = options.model; this.look = options.look;
      this.onSelect = options.onSelect; this.onHover = options.onHover; this.onFrame = options.onFrame; this.onKey = options.onKey;
      this.camera = { yaw: CAMERA.yaw, pitch: CAMERA.pitch, distance: CAMERA.distance, target: CAMERA.target.slice() };
      const space = spaceOf(options.look);
      if (space?.camera?.start) { this.camera.yaw = space.camera.start.yaw; this.camera.pitch = space.camera.start.pitch; }
      if (space) { const W = wordsOf(space); if (W.wheel === 'widen') this.camera.lens = within(1, W.lens); }
      this.rest = { turn: 0 }; this.fitDistance = null; this.savedFit = null;
      this.spaceKept = null; this.spaceGeometry = null; this.spaceBackdropKept = null; this.drawnLinks = []; this.drawnArcs = [];
      this.spaceInfo = { id: spaceId(options.look), asked: 0, ms: 0, places: 0, error: '', over: {}, routeErrors: 0 };
      this.width = 1; this.height = 1; this.ratio = 1;
      this.selected = ''; this.hover = ''; this.inspected = ''; this.spread = 1; this.motion = false; this.isolated = null;
      this.savedCamera = null; this.cameraAnim = null; this.inspectSavedCamera = null; this.keepClear = [];
      this.hit = []; this.labels = []; this.tileLabels = []; this.afterglow = []; this.pulses = new Map(); this.seenLinks = new Set(); this.glowTimer = null;
      this.meshes = new Map(); this.layers = null; this.noLayers = false; this.overCtx = null; this.dots = null; this.frameNow = 0;
      this.stats = { frames: 0, ms: 0, nodes: 0, links: 0, labels: 0, skipped: 0, offscreen: 0 };
      this.redraw = new Redraw(reasons => this.draw(reasons), options.env, options.beforeDataFrame);
      if (typeof canvas.addEventListener === 'function') this.bind();
    }

    setModel(model) { this.cancelCameraAnimation(); this.inspected = ''; this.inspectSavedCamera = null; this.model = model; this.afterglow = []; this.pulses.clear(); this.seenLinks.clear(); this.isolated = null; this.spaceKept = null; this.spaceGeometry = null; this.redraw.request('data'); }
    setLook(look) {
      this.cancelCameraAnimation();
      const changed = spaceId(look) !== spaceId(this.look);
      this.look = look; this.meshes.clear(); this.backdropKept = null; this.spaceKept = null; this.spaceGeometry = null; this.spaceBackdropKept = null;
      if (changed) { this.release(); this.inspected = ''; this.inspectSavedCamera = null; this.spread = 1; delete this.camera.lens; this.rest = { turn: 0 }; this.fitDistance = null; }
      this.spaceInfo = { ...this.spaceInfo, id: spaceId(look), error: '' };
      this.redraw.request('input');
      return changed;
    }
    spaced() {
      const look = this.look;
      if (look.space === undefined) return null;
      const kept = this.spaceKept, model = this.model, separated = this.spread !== 1;
      if (kept && kept.model === model && kept.rev === model.rev && kept.look === look && kept.selected === this.selected && kept.isolated === this.isolated && kept.separated === separated) return kept.S;
      const t0 = this.redraw.now(), r = askSpace(look, model, { selected: this.selected, isolated: this.isolated, separated }, this), t1 = this.redraw.now();
      this.spaceKept = { model, rev: model.rev, look, selected: this.selected, isolated: this.isolated, separated, S: r.S };
      this.spaceInfo = { id: r.S ? r.S.id : FLOORS.id, asked: this.spaceInfo.asked + 1, ms: t1 - t0, places: r.S ? r.S.nodes.size : 0, error: r.error, over: r.S ? r.S.over : {}, routeErrors: 0 };
      return r.S;
    }
    setSelected(id) { if (id === this.selected) return; this.selected = id || ''; this.redraw.request('input'); }
    setInspected(id) { if (id === this.inspected) return; this.inspected = id || ''; this.redraw.request('input'); }
    setSpread(spread) { this.spread = spread; this.redraw.request('input'); }
    setMotion(on) { this.motion = !!on; this.pulses.clear(); this.redraw.request('input'); }
    dataChanged() { this.redraw.request('data'); }
    setSize(w, h, ratio) {
      this.width = Math.max(1, w); this.height = Math.max(1, h); this.ratio = ratio || 1;
      const cw = Math.round(this.width * this.ratio), ch = Math.round(this.height * this.ratio);
      if (this.canvas.width !== cw) this.canvas.width = cw;
      if (this.canvas.height !== ch) this.canvas.height = ch;
      this.redraw.request('size');
    }
    resize() { const r = this.canvas.getBoundingClientRect(); this.setSize(r.width, r.height, Math.min(root.devicePixelRatio || 1, 3)); }

    /* ----- node visuals & captions ----- */

    providerOf(n) {
      if (n.cls !== 'stack' && typeof n.kind === 'string' && hasOwn(PROVIDERS, n.kind)) return n.kind;
      return String(n.owner || this.model.columns[n.col] || '').split(':')[0];
    }
    colorOf(n) {
      const pal = this.look.palette, cls = n.cls === 'stack' ? n.of : n.cls;
      if (n.isProcess) return PROC_SHAPES[procKindOf(n)].color;
      if (toolKind(n)) return TOOL_KINDS[n.toolClass].color;
      if (n.drawer) return n.folderColor || folderColorOf(n.folder) || pal.cls.resource;
      const act = fileActivityOf(n);
      if (act) return FILE_ACTIVITY[act].color;
      if (cls !== 'agent' && cls !== 'subagent') return pal.cls[cls];
      const kind = this.providerOf(n);
      return (pal.provider && hasOwn(pal.provider, kind) && pal.provider[kind]) || pal.cls[cls];
    }
    visual(n) {
      if (n.drawer) {
        const folder = n.folder || '.', folderColor = n.folderColor || folderColorOf(folder);
        const activity = n.writes > 0 ? 'edit' : n.searches > 0 && !n.reads ? 'search' : n.reads > 0 ? 'read' : '';
        return { mesh: n.drawerOpen ? 'file.drawer-open' : 'file.drawer', color: folderColor, badge: M.STATES[n.status] ? M.STATES[n.status].shape : '',
          outline: 'solid', size: 1 + Math.min(.45, Math.log2(1 + (n.count || 1)) * .12), fileType: 'dir', activity, folder, folderColor, ext: 'dir',
          elevate: n.writes > 0 ? 4 : 0, drawer: true, drawerOpen: !!n.drawerOpen };
      }
      const isFile = n.cls === 'resource' && n.kind === 'file', fileType = isFile ? fileTypeOf(n) : '', activity = isFile ? fileActivityOf(n) : '', folder = isFile ? folderOf(n) : '';
      return { mesh: meshKeyOf(n, this.look, fileType),
        color: this.colorOf(n), badge: M.STATES[n.status] ? M.STATES[n.status].shape : '', outline: n.cls === 'agent' && n.status === 'done' ? 'dashed' : 'solid',
        size: n.cls === 'resource' ? 1 + Math.min(MAX_GROWTH, Math.log2(1 + n.touches) * .16) : 1,
        fileType, activity, folder, folderColor: folder ? folderColorOf(folder) : '', ext: isFile ? fileExtOf(n) : '', elevate: activity === 'edit' ? 5 : 0 };
    }
    meshFor(key) {
      let m = this.meshes.get(key);
      if (!m) { m = lookMesh(this.look, key); m.height = Math.max(...m.vertices.map(v => v[1])); m.plinthRadius = plinthRadiusOf(m); this.meshes.set(key, m); }
      return m;
    }
    contextGaugeOf(n) { return contextGauge(n, this.look?.palette, this.look?.lineWidth); }
    captionOf(n, full, name = modelName(n.model)) {
      if (n.cls === 'agent') {
        return name ? (this.look.providerShapes ? name : this.look.caption(name))
          : this.titleOf(n, full ? TITLE_SHOWN : TITLE_RESTING) || this.look.caption('session');
      }
      const raw = n.drawer ? (n.drawerOpen ? '▾ ' : '▸ ') + (full ? n.label : n.short || n.label) : full ? n.label : n.short || n.label;
      return spaceKit.cut(this.look.caption(raw || ''), full ? 64 : 22);
    }
    titleOf(n, max = TITLE_SHOWN) { return spaceKit.cut(n.cls === 'agent' && typeof n.title === 'string' ? n.title.trim() : '', max); }
    doingOf(n) {
      const s = n.cls === 'agent' && this.model.sessions ? this.model.sessions.get(n.owner) : null;
      if (!s) return '';
      const open = [...s.calls.values()].pop(), target = open && this.model.nodes.get(open.target), last = s.history[s.history.length - 1];
      const text = target ? 'now: ' + (target.cls === 'mcp' ? [target.server, open.port].filter(Boolean).join(' / ') : target.label)
        : last ? 'last: ' + last.what + (last.ok === false ? ' (failed)' : '') : '';
      return spaceKit.cut(text, TITLE_SHOWN);
    }
    detailOf(n) {
      const st = M.STATES[n.status].name, sfx = n.status === 'rest' ? '' : ' / ' + st;
      if (n.cls === 'agent') return st + (n.open ? ' / ' + n.open + ' open' : '');
      if (n.cls === 'subagent') return st;
      if (n.cls === 'tool') {
        if (n.isProcess) {
          const parts = [procKindOf(n)];
          if (n.pid != null) parts.push('pid ' + n.pid);
          if (n.shared) parts.push('shared');
          if (n.exit != null) parts.push('exit ' + n.exit);
          if (n.doing) parts.push(n.doing);
          else if (n.status !== 'rest') parts.push(st);
          return parts.join(' · ');
        }
        return n.calls + (n.calls === 1 ? ' call' : ' calls') + sfx;
      }
      if (n.cls === 'mcp') return n.calls + (n.calls === 1 ? ' call' : ' calls') + ' / ' + n.ports.size + (n.ports.size === 1 ? ' tool' : ' tools') + sfx;
      if (n.cls === 'resource') {
        if (n.drawer) {
          const parts = [], ro = Math.max(0, (n.count || 0) - (n.editedCount || 0));
          if (n.editedCount) parts.push(n.editedCount + ' edited');
          if (ro) parts.push(ro + ' read');
          parts.push(n.drawerOpen ? 'click to collapse' : 'click to open');
          return parts.join(' · ');
        }
        if (n.kind === 'file') {
          const folder = folderOf(n), act = fileActivityOf(n), parts = [], counts = [];
          if (folder && folder !== '.') parts.push(folder.length > 22 ? '…' + folder.slice(-21) : folder);
          if (n.writes) counts.push(n.writes + 'w'); if (n.reads) counts.push(n.reads + 'r'); if (n.searches) counts.push(n.searches + 's');
          const verb = act === 'edit' ? 'edited' : act === 'search' ? 'searched' : act === 'read' ? 'read' : 'touched';
          parts.push(counts.length ? `${verb} (${counts.join(', ')})` : verb);
          return parts.join(' · ');
        }
        return `read ${n.reads} / write ${n.writes}${n.searches ? ' / search ' + n.searches : ''}`;
      }
      return 'folded' + (n.open ? ' / ' + n.open + ' in use' : '');
    }

    /* ----- camera ----- */

    cameraPose(c = this.camera) {
      const p = { yaw: c.yaw, pitch: c.pitch, distance: c.distance, target: c.target.slice() };
      if (c.lens !== undefined) p.lens = c.lens;
      return p;
    }
    cancelCameraAnimation() { this.cameraAnim = null; }
    animateCamera(to, opts = {}) {
      this.cancelCameraAnimation();
      const duration = opts.instant ? 0 : (Number.isFinite(opts.duration) ? Math.max(0, opts.duration) : 260);
      const apply = p => {
        this.camera.yaw = p.yaw; this.camera.pitch = p.pitch; this.camera.distance = p.distance; this.camera.target = p.target.slice();
        if (p.lens !== undefined) this.camera.lens = p.lens; else delete this.camera.lens;
      };
      if (duration <= 0) { apply(to); this.redraw.request('input'); if (typeof opts.onDone === 'function') opts.onDone(); return; }
      const from = this.cameraPose(), start = this.redraw.now(), dYaw = ((to.yaw - from.yaw) % TAU + Math.PI * 3) % TAU - Math.PI;
      const dPitch = to.pitch - from.pitch, logD = from.distance > 0 && to.distance > 0, ld0 = logD ? Math.log(from.distance) : 0, ld1 = logD ? Math.log(to.distance) : 0;
      const hasL = from.lens > 0 && to.lens > 0, ll0 = hasL ? Math.log(from.lens) : 0, ll1 = hasL ? Math.log(to.lens) : 0;
      const token = this.cameraAnim = {};
      const step = () => {
        if (this.cameraAnim !== token) return;
        const t = clamp((this.redraw.now() - start) / duration, 0, 1), e = 1 - Math.pow(1 - t, 3);
        this.camera.yaw = from.yaw + dYaw * e; this.camera.pitch = from.pitch + dPitch * e;
        this.camera.distance = logD ? Math.exp(ld0 + (ld1 - ld0) * e) : from.distance + (to.distance - from.distance) * e;
        this.camera.target = [0, 1, 2].map(i => from.target[i] + (to.target[i] - from.target[i]) * e);
        if (hasL) this.camera.lens = Math.exp(ll0 + (ll1 - ll0) * e); else if (to.lens !== undefined) this.camera.lens = to.lens;
        if (t >= 1) { apply(to); this.cameraAnim = null; this.redraw.request('input'); if (typeof opts.onDone === 'function') opts.onDone(); return; }
        this.redraw.request('input'); this.redraw.raf(step);
      };
      this.redraw.raf(step);
    }
    nodeScreenBox(id) {
      const h = this.hit.find(it => it.id === id);
      return h ? { x: h.x, y: h.y, minX: h.minX, maxX: h.maxX, minY: h.minY, maxY: h.maxY, scale: h.scale } : null;
    }
    nodeWorldCenter(id) {
      const visId = this.model && typeof this.model.visibleId === 'function' ? this.model.visibleId(id) : id;
      const n = visId ? this.model.nodes.get(visId) : null;
      if (!n || n.folded) return null;
      if (this.look.space !== undefined) {
        const S = this.builtNow() || this.spaced();
        if (S) { const r = S.nodes.get(n.id); return r ? { mid: r.mid.slice(), height: r.mesh.height * r.k, radius: (r.mesh.plinthRadius || 20) * r.k, S } : null; }
      }
      const v = this.visual(n), mesh = this.meshFor(v.mesh), foot = L.position(n, this.spread, this.model);
      const height = mesh.height * v.size;
      return { mid: [foot[0], foot[1] + (v.elevate || 0) + height / 2, foot[2]], height, radius: (mesh.plinthRadius || 20) * v.size, S: null };
    }
    nodeFocusPose(id) {
      const info = this.nodeWorldCenter(id);
      if (!info) return null;
      const c = this.camera, W = info.S ? info.S.camera : null;
      if (W?.wheel === 'widen') {
        const dx = info.mid[0] - c.target[0], dy = info.mid[1] - c.target[1], dz = info.mid[2] - c.target[2], hz = Math.hypot(dx, dz);
        let yaw = hz > 1e-6 ? Math.atan2(dx, dz) : c.yaw, pitch = hz > 1e-6 || Math.abs(dy) > 1e-6 ? Math.atan2(-dy, hz) : c.pitch;
        if (W.turn === 'locked') yaw = c.yaw; else if (Array.isArray(W.turn)) yaw = within(yaw, W.turn);
        if (W.tilt === 'locked') pitch = c.pitch; else if (Array.isArray(W.tilt)) pitch = within(pitch, W.tilt);
        return { yaw, pitch, distance: c.distance, target: c.target.slice(), lens: within(Math.max(c.lens || 1, 2.8), W.lens) };
      }
      const baseDist = clamp(Math.max(info.height, info.radius * 2) * 5.2, 185, 240);
      const pose = { yaw: c.yaw, pitch: W ? c.pitch : clamp(c.pitch, .18, .55), distance: W?.flat ? clamp(baseDist * 1.25, 240, 320) : baseDist, target: info.mid.slice() };
      if (c.lens !== undefined) pose.lens = c.lens;
      return pose;
    }
    zoomToNode(id, opts = {}) {
      const pose = this.nodeFocusPose(id);
      if (!pose) return false;
      if (!this.inspectSavedCamera) this.inspectSavedCamera = this.cameraPose();
      this.inspected = id;
      this.animateCamera(pose, { duration: opts.instant ? 0 : (opts.duration ?? 260), instant: opts.instant, onDone: opts.onDone });
      return true;
    }
    zoomOut(opts = {}) {
      const back = this.inspectSavedCamera;
      this.inspected = ''; this.inspectSavedCamera = null;
      if (!back) { this.cancelCameraAnimation(); this.redraw.request('input'); if (typeof opts.onDone === 'function') opts.onDone(); return false; }
      this.animateCamera(back, { duration: opts.instant ? 0 : (opts.duration ?? 240), instant: opts.instant, onDone: opts.onDone });
      return true;
    }
    orbit(yaw, pitch) {
      this.cancelCameraAnimation();
      const W = this.activeWords(); if (W) return this.orbitBy(W, yaw, pitch);
      this.camera.yaw += yaw; this.camera.pitch = clamp(this.camera.pitch + pitch, -.1, 1.5); this.redraw.request('input');
    }
    zoom(factor) {
      this.cancelCameraAnimation();
      const W = this.activeWords(); if (W) return this.zoomBy(W, factor);
      this.camera.distance = clamp(this.camera.distance * factor, 260, 14000); this.redraw.request('input');
    }
    zoomAt(factor, x, y) {
      this.cancelCameraAnimation();
      const c = this.camera, W = this.activeWords(), lb = c.lens || 1, before = this.navigationDepth() / lb;
      if (W?.wheel === 'widen') this.zoom(factor); else this.freeZoom(factor);
      const la = c.lens || 1, grew = before / (this.navigationDepth() / la);
      if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(grew - 1) < 1e-9) return;
      if (W?.wheel === 'widen' && c.distance < 1) {
        const focal = Math.min(this.width, this.height) * 1.28, dx = x - this.width / 2, dy = y - this.height / 2;
        this.turnBy(W, (Math.atan2(dx, focal * lb) - Math.atan2(dx, focal * la)) / Math.max(.25, Math.abs(Math.cos(c.pitch))), Math.atan2(dy, focal * lb) - Math.atan2(dy, focal * la));
        this.redraw.request('input');
        return;
      }
      this.freePan((x - this.width / 2) * (1 - grew), (y - this.height / 2) * (1 - grew));
    }
    pan(dx, dy) {
      this.cancelCameraAnimation();
      const W = this.activeWords(); if (W) return this.panBy(W, dx, dy);
      const c = this.camera, b = faceBasis(c), k = c.distance / (Math.min(this.width, this.height) * 1.28);
      for (let i = 0; i < 3; i++) c.target[i] += k * (-dx * b.r[i] + dy * b.u[i]);
      this.redraw.request('input');
    }
    frame(cols, withDock) {
      this.cancelCameraAnimation();
      if (this.look.space !== undefined) { const S = this.spaced(); if (S) return this.fitSpace(S); }
      const b = L.bounds(cols || this.model.columnsInUse(), this.spread, withDock, this.model), c = this.camera;
      const padX = Math.min(46, this.width * .06), padY = Math.min(46, this.height * .06), corners = [];
      c.target = [0, 1, 2].map(i => (b.min[i] + b.max[i]) / 2);
      for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) corners.push([x, y, z]);
      let lo = 260, hi = 14000;
      for (let i = 0; i < 26; i++) {
        const mid = (lo + hi) / 2;
        if (corners.every(p => { const q = project(p, { yaw: c.yaw, pitch: c.pitch, distance: mid, target: c.target }, this.width, this.height); return q && q.x >= padX && q.x <= this.width - padX && q.y >= padY && q.y <= this.height - padY; })) hi = mid; else lo = mid;
      }
      c.distance = hi; this.redraw.request('input');
    }
    resetCamera(cols) {
      this.cancelCameraAnimation();
      if (this.look.space !== undefined) {
        const S = this.spaced();
        if (S) {
          const W = S.camera; this.camera.yaw = W.start.yaw; this.camera.pitch = W.start.pitch;
          if (W.wheel === 'widen') this.camera.lens = within(1, W.lens);
          this.rest = { turn: 0 }; return this.fitSpace(S);
        }
      }
      this.camera.yaw = CAMERA.yaw; this.camera.pitch = CAMERA.pitch; this.frame(cols);
    }
    fitSpace(S) {
      const W = S.camera, b = S.box, c = this.camera, v = S.view || {}, w = this.width, h = this.height, padX = Math.min(46, w * .06), padY = Math.min(46, h * .06);
      if (v.yaw !== undefined) c.yaw = v.yaw;
      if (v.pitch !== undefined) c.pitch = v.pitch;
      c.target = v.target ? v.target.slice() : W.wheel === 'lean' ? S.center.slice() : [0, 1, 2].map(i => (b.min[i] + b.max[i]) / 2);
      let corners = S.fit;
      if (!corners) { corners = []; for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) corners.push([x, y, z]); }
      const trial = { ...c }, fits = () => corners.every(p => { const q = projectSpace(p, trial, w, h, W.flat); return q && q.x >= padX && q.x <= w - padX && q.y >= padY && q.y <= h - padY; });
      if (W.wheel === 'widen') {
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
      this.fitDistance = c.distance; this.redraw.request('input');
    }
    isolate(col) {
      this.cancelCameraAnimation();
      if (this.isolated == null) { this.savedCamera = this.cameraPose(); this.savedFit = this.fitDistance; }
      this.isolated = col; this.frame([col], false);
    }
    release() {
      this.cancelCameraAnimation();
      if (this.isolated == null) return false;
      this.isolated = null; this.camera = this.savedCamera; this.savedCamera = null; this.fitDistance = this.savedFit; this.redraw.request('input');
      return true;
    }
    activeWords() {
      const look = this.look;
      if (look.space === undefined) return null;
      if (this.spaceKept && this.spaceKept.look === look) return this.spaceKept.S ? this.spaceKept.S.camera : null;
      const sp = spaceOf(look); return sp ? wordsOf(sp) : null;
    }
    builtNow() { return this.spaceKept && this.spaceKept.look === this.look ? this.spaceKept.S : null; }
    turnBy(W, yaw, pitch) {
      const c = this.camera;
      if (W.tilt === 'free' && Math.cos(c.pitch) < 0) yaw = -yaw;
      if (pitch && W.tilt !== 'locked') c.pitch = W.tilt === 'free' ? c.pitch + pitch : within(c.pitch + pitch, W.tilt);
      if (!yaw || W.turn === 'locked') return;
      if (W.turn === 'quarter') {
        this.rest.turn += yaw;
        const n = Math.trunc(this.rest.turn / .5 + (this.rest.turn < 0 ? -1e-9 : 1e-9));
        if (n) { c.yaw += n * Math.PI / 2; this.rest.turn -= n * .5; }
      } else c.yaw = W.turn === 'free' ? c.yaw + yaw : within(c.yaw + yaw, W.turn);
    }
    orbitBy(W, yaw, pitch) { this.turnBy(W, yaw, pitch); this.leanIn(this.builtNow()); this.redraw.request('input'); }
    zoomBy(W, factor) {
      const c = this.camera;
      if (W.wheel === 'widen') c.lens = within((c.lens || 1) / factor, W.lens); else c.distance = within(c.distance * factor, W.zoom);
      this.leanIn(this.builtNow()); this.redraw.request('input');
    }
    panBy(W, dx, dy) {
      const c = this.camera, b = faceBasis(c), k = c.distance / (Math.min(this.width, this.height) * 1.28 * (c.lens || 1));
      for (let i = 0; i < 3; i++) c.target[i] += k * (-dx * b.r[i] + dy * b.u[i]);
      this.redraw.request('input');
    }
    leanIn(S) {
      if (!S || S.camera.wheel !== 'lean' || this.fitDistance == null) return;
      const c = this.camera, near = S.camera.zoom[0], fit = this.fitDistance;
      const by = fit > near ? clamp((fit - c.distance) / (fit - near), 0, 1) * S.lean : 0;
      c.target = [S.center[0] - Math.sin(c.yaw) * by, S.center[1], S.center[2] - Math.cos(c.yaw) * by];
    }
    alongAxis(S, by) {
      const ax = S && S.axis;
      if (!ax) return false;
      const t = this.camera.target, o = ax.origin, d = ax.dir;
      const s = (t[0] - o[0]) * d[0] + (t[1] - o[1]) * d[1] + (t[2] - o[2]) * d[2], to = within(s + by, [ax.min, ax.max]);
      for (let i = 0; i < 3; i++) t[i] += (to - s) * d[i];
      return true;
    }
    axisReads(ax) {
      const c = this.camera, cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch), d = ax.dir;
      const x = d[0] * cy - d[2] * sy, y = d[0] * sy * sp + d[1] * cp + d[2] * cy * sp, sz = v => (v < 0 ? -1 : 1) * Math.max(.25, Math.abs(v));
      if (Math.abs(x) < 1e-6 && Math.abs(y) < 1e-6) return { upright: false, by: 1 };
      return Math.abs(x) >= Math.abs(y) ? { upright: false, by: sz(x) } : { upright: true, by: sz(y) };
    }
    moveBy(W, word, dx, dy) {
      const c = this.camera, S = this.builtNow(), lens = Math.min(this.width, this.height) * 1.28 * (c.lens || 1), k = c.distance / lens;
      if (word === 'pan') return this.panBy(W, dx, dy);
      if (word === 'turn') this.turnBy(W, dx * .006, dy * .005);
      else if (word === 'roll') this.turnBy(W, dx * .006, 0);
      else if (word === 'look') this.turnBy(W, -dx / lens, -dy / lens);
      else if (word === 'ground') {
        const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), deep = dy * k / Math.max(.25, Math.sin(c.pitch));
        c.target[0] += -dx * k * cy + deep * sy; c.target[2] += dx * k * sy + deep * cy;
      } else if (word === 'slide' && S?.axis) {
        const reads = this.axisReads(S.axis);
        if (reads.upright) this.alongAxis(S, dy * k / reads.by);
        else { this.alongAxis(S, -dx * k / reads.by); this.turnBy(W, 0, dy * .005); }
      } else return;
      this.leanIn(S); this.redraw.request('input');
    }
    dragBy(dx, dy, alt) {
      this.cancelCameraAnimation();
      const W = this.activeWords();
      if (!W) { if (alt) this.pan(dx, dy); else this.orbit(dx * .006, dy * .005); return; }
      this.moveBy(W, alt ? W.altDrag : W.drag, dx, dy);
    }
    scrollBy(W, px) {
      const c = this.camera, k = c.distance / (Math.min(this.width, this.height) * 1.28 * (c.lens || 1));
      const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch);
      if (W.drag === 'ground') { const deep = px * k / Math.max(.25, sp); c.target[0] += deep * sy; c.target[2] += deep * cy; }
      else { c.target[0] += px * k * sy * sp; c.target[1] += px * k * cp; c.target[2] += px * k * cy * sp; }
    }
    stepBy(S, n) {
      const ax = S.axis, c = this.camera, o = ax.origin, d = ax.dir, way = n < 0 ? -1 : 1;
      for (let i = 0; i < Math.abs(n); i++) {
        if (!ax.stops || !ax.stops.length) { this.alongAxis(S, way * ax.step); continue; }
        const s = (c.target[0] - o[0]) * d[0] + (c.target[1] - o[1]) * d[1] + (c.target[2] - o[2]) * d[2];
        const next = way > 0 ? ax.stops.find(v => v > s + 1e-6) : ax.stops.slice().reverse().find(v => v < s - 1e-6);
        if (next === undefined) { if (way > 0 && ax.distance !== undefined) this.fitSpace(S); break; }
        this.alongAxis(S, next - s);
        if (ax.distance !== undefined) c.distance = within(ax.distance, S.camera.zoom);
      }
    }
    keyStep(key) {
      this.cancelCameraAnimation();
      const W = this.activeWords();
      if (!W) {
        if (key === 'ArrowLeft') this.orbit(-.1, 0); else if (key === 'ArrowRight') this.orbit(.1, 0);
        else if (key === 'ArrowUp') this.orbit(0, .08); else if (key === 'ArrowDown') this.orbit(0, -.08);
        else if (key === '+' || key === '=') this.zoom(.88); else if (key === '-') this.zoom(1.14);
        return;
      }
      const S = this.builtNow(), c = this.camera;
      if (key === '+' || key === '=' || key === '-') {
        const way = key === '-' ? -1 : 1, lined = S && S.axis;
        if (W.wheel === 'fly' && lined) this.alongAxis(S, way * S.axis.step);
        else if (W.wheel === 'step' && lined) this.stepBy(S, way);
        else if (W.wheel === 'scroll') this.scrollBy(W, way * 60);
        else return this.zoom(way > 0 ? .88 : 1.14);
        this.redraw.request('input'); return;
      }
      const side = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0, up = key === 'ArrowUp' ? 1 : key === 'ArrowDown' ? -1 : 0, word = W.drag;
      if (!side && !up) return;
      if (side && W.turn === 'quarter') { c.yaw += side * Math.PI / 2; this.leanIn(S); this.redraw.request('input'); return; }
      if (word === 'turn') return this.orbitBy(W, side * .1, up * .08);
      if (word === 'roll') { if (side) this.orbitBy(W, side * .1, 0); return; }
      if (word === 'look') { const l = Math.min(this.width, this.height) * 1.28 * (c.lens || 1); this.turnBy(W, side * 60 / l, -up * 40 / l); this.redraw.request('input'); return; }
      if (word !== 'pan' && word !== 'ground' && word !== 'slide') return;
      const reads = S?.axis ? this.axisReads(S.axis) : null;
      if (reads && (reads.upright ? up : side)) { this.alongAxis(S, (reads.upright ? up : side) * (reads.by < 0 ? -1 : 1) * S.axis.step); this.redraw.request('input'); }
      else if (word === 'slide') { if (up && reads && !reads.upright) this.orbitBy(W, 0, up * .08); }
      else this.moveBy(W, word, -side * 40, up * 40);
    }
    freeOrbit(yaw, pitch) { this.cancelCameraAnimation(); this.camera.yaw += yaw; this.camera.pitch = clamp(this.camera.pitch + pitch, -1.55, 1.55); this.redraw.request('input'); }
    navigationDepth() {
      const c = this.camera, S = this.builtNow();
      if (c.distance >= 1 || !S) return Math.max(1, c.distance);
      return projectSpace(S.center, c, this.width, this.height, false)?.depth ?? Math.max(20, Math.hypot(...S.center.map((v, i) => v - c.target[i])));
    }
    freePan(dx, dy) {
      this.cancelCameraAnimation();
      const c = this.camera, b = faceBasis(c), k = this.navigationDepth() / (Math.min(this.width, this.height) * 1.28 * (c.lens || 1));
      for (let i = 0; i < 3; i++) c.target[i] += k * (-dx * b.r[i] + dy * b.u[i]);
      this.redraw.request('input');
    }
    freeZoom(factor) { this.cancelCameraAnimation(); this.camera.distance = clamp(this.camera.distance * factor, 20, 100000); this.redraw.request('input'); }
    freeFly(right, up, forward) {
      this.cancelCameraAnimation();
      const c = this.camera, b = faceBasis(c), k = this.navigationDepth() * 0.08;
      for (let i = 0; i < 3; i++) c.target[i] += k * (right * b.r[i] + forward * b.f[i]);
      c.target[1] += k * up; this.redraw.request('input');
    }
    focus(id) {
      this.cancelCameraAnimation();
      if (this.look.space === undefined) return;
      const S = this.spaced();
      if (!S || S.camera.select === 'none') return;
      const W = S.camera, c = this.camera, word = W.select, rec = id ? S.nodes.get(id) : null, mid = rec ? rec.mid : null, center = S.center;
      const aim = (yaw, pitch) => {
        if (W.turn !== 'locked') c.yaw = Array.isArray(W.turn) ? within(yaw, W.turn) : yaw;
        if (W.tilt !== 'locked') c.pitch = Array.isArray(W.tilt) ? within(pitch, W.tilt) : pitch;
      };
      if (word === 'pivot') c.target = (mid || center).slice();
      else if (word === 'face') {
        const d = mid && normal([mid[0] - center[0], mid[1] - center[1], mid[2] - center[2]]);
        if (!d) return;
        aim(Math.atan2(-d[0], -d[2]), Math.asin(clamp(d[1], -1, 1))); c.target = center.slice();
      } else if (word === 'behind') {
        if (!rec || rec.n.cls !== 'agent') return;
        const x = mid[0] - center[0], z = mid[2] - center[2], far = Math.hypot(x, z);
        if (!(far > 0)) return;
        aim(Math.atan2(-x, -z), .3); c.target = center.slice(); c.distance = within(far + 260, W.zoom);
      } else if (word === 'aim') {
        const to = mid || center, cp = Math.cos(c.pitch);
        const eye = [c.target[0] - c.distance * cp * Math.sin(c.yaw), c.target[1] + c.distance * Math.sin(c.pitch), c.target[2] - c.distance * cp * Math.cos(c.yaw)];
        const v = [to[0] - eye[0], to[1] - eye[1], to[2] - eye[2]], far = Math.hypot(...v);
        if (!(far > 1e-6)) return;
        aim(Math.atan2(v[0], v[2]), Math.asin(clamp(-v[1] / far, -1, 1))); c.target = to.slice(); c.distance = within(far, W.zoom);
      } else {
        const p = S.focus; if (!p) return;
        aim(p.yaw !== undefined ? p.yaw : c.yaw, p.pitch !== undefined ? p.pitch : c.pitch);
        if (p.target) c.target = p.target.slice();
        if (p.distance !== undefined) c.distance = within(p.distance, W.zoom);
      }
      this.leanIn(S); this.redraw.request('input');
    }

    /* ----- drawing ----- */

    draw(reasons) {
      const layers = this.motion && this.needsMotionLayers() ? this.motionLayers() : null;
      if (!layers && this.layers) this.releaseMotionLayers();
      if (!layers) return this.drawScene(reasons);
      if (layers.fresh && reasons && reasons.size === 1 && reasons.has('motion')) return this.drawDots(reasons, layers);
      const main = this.ctx, { under, over } = layers;
      layers.fresh = false;
      over.ctx.setTransform(1, 0, 0, 1, 0, 0); over.ctx.clearRect(0, 0, over.canvas.width, over.canvas.height);
      this.ctx = under.ctx; this.overCtx = over.ctx; this.dots = [];
      let dots;
      try { this.drawScene(reasons); } finally { dots = this.dots; this.ctx = main; this.overCtx = null; this.dots = null; }
      main.setTransform(1, 0, 0, 1, 0, 0); main.globalAlpha = 1; main.drawImage(under.canvas, 0, 0);
      main.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
      layers.shown = [];
      for (const d of dots) { const q = this.paintDot(main, d, this.frameNow); if (q) layers.shown.push(q); }
      main.setTransform(1, 0, 0, 1, 0, 0); main.globalAlpha = 1; main.drawImage(over.canvas, 0, 0);
      layers.dots = dots; layers.fresh = true;
      if (!this.pulses.size || (!dots.length && !layers.shown.length)) this.releaseMotionLayers();
      if (this.onFrame) this.onFrame(this.stats, reasons || new Set());
    }
    needsMotionLayers() {
      if (this.pulses.size) return true;
      for (const id of this.model.links.keys()) if (!this.seenLinks.has(id)) return true;
      return false;
    }
    releaseMotionLayers() { if (!this.layers) return; this.layers.under.canvas.width = 0; this.layers.over.canvas.width = 0; this.layers = null; }
    motionLayers() {
      const cw = this.canvas.width, ch = this.canvas.height;
      if (!(cw > 0 && ch > 0)) return null;
      let Ly = this.layers;
      if (!Ly) {
        if (this.noLayers) return null;
        const under = createLayer(cw, ch), over = under && createLayer(cw, ch);
        if (!over) { this.noLayers = true; return null; }
        Ly = this.layers = { under, over, dots: [], shown: [], fresh: false };
      }
      if (Ly.under.canvas.width !== cw || Ly.under.canvas.height !== ch) {
        for (const l of [Ly.under, Ly.over]) { l.canvas.width = cw; l.canvas.height = ch; }
        Ly.fresh = false;
      }
      return Ly;
    }
    paintDot(ctx, d, now) {
      const q = d.at(now - d.pulse);
      if (!q) return null;
      ctx.globalAlpha = d.alpha; ctx.fillStyle = d.color; ctx.beginPath(); ctx.arc(q.x, q.y, 3, 0, TAU); ctx.fill();
      return q;
    }
    drawDots(reasons, layers) {
      const started = this.redraw.now(), ctx = this.ctx, r = this.ratio, cw = this.canvas.width, ch = this.canvas.height;
      const live = layers.dots.filter(d => started - d.pulse < GLOW_MS), squares = [];
      for (const q of layers.shown.concat(live.map(d => d.at(started - d.pulse)))) {
        if (!q) continue;
        const x = Math.max(0, Math.floor((q.x - DOT_ROOM) * r)), y = Math.max(0, Math.floor((q.y - DOT_ROOM) * r));
        const w = Math.min(cw, Math.ceil((q.x + DOT_ROOM) * r)) - x, h = Math.min(ch, Math.ceil((q.y + DOT_ROOM) * r)) - y;
        if (w > 0 && h > 0) squares.push([x, y, w, h]);
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
      for (const [x, y, w, h] of squares) ctx.drawImage(layers.under.canvas, x, y, w, h, x, y, w, h);
      ctx.setTransform(r, 0, 0, r, 0, 0);
      layers.shown = [];
      for (const d of live) { const q = this.paintDot(ctx, d, started); if (q) layers.shown.push(q); }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
      for (const [x, y, w, h] of squares) ctx.drawImage(layers.over.canvas, x, y, w, h, x, y, w, h);
      layers.dots = live;
      let moving = false;
      for (const [id, at] of this.pulses) { if (started - at < GLOW_MS) moving = true; else this.pulses.delete(id); }
      if (moving && (layers.dots.length || layers.shown.length)) this.redraw.request('motion');
      else this.releaseMotionLayers();
      this.stats = { ...this.stats, frames: this.redraw.frames, ms: this.redraw.now() - started };
      if (this.onFrame) this.onFrame(this.stats, reasons);
    }
    compileLookBackdrop(slot, key, makeScene) {
      const look = this.look;
      if (typeof look.backdrop !== 'function') { this[slot] = null; this.backdropInfo = null; return null; }
      let kept = this[slot];
      if (!kept || kept.look !== look || kept.key !== key) {
        let items = [], error = '';
        try { items = look.backdrop(makeScene()); } catch (e) { error = told(e); }
        kept = this[slot] = Object.assign(compileBackdrop(items, look.palette), { look, key });
        this.backdropInfo = { ...kept.count, over: kept.over, error };
      }
      return kept;
    }
    prepareBackdrop(cols) { return this.compileLookBackdrop('backdropKept', cols.join(',') + '|' + this.spread, () => backdropScene(cols, this.spread)); }
    prepareSpaceBackdrop(S) { return this.compileLookBackdrop('spaceBackdropKept', S.sceneJSON, () => JSON.parse(S.sceneJSON)); }
    drawBackdrop(cols) { const k = this.prepareBackdrop(cols); if (k) this.drawOps(k.ops, false, this.ctx, false); }
    drawSpaceBackdrop(S) { const k = this.prepareSpaceBackdrop(S); if (k) this.drawOps(k.ops, S.camera.flat, this.ctx, true); }
    paintStaticBackdrop(kept, isSpace, flat, mode, extraKey) {
      const ctx = this.ctx, w = this.width, h = this.height, look = this.look, pal = look.palette;
      const paintDirect = target => {
        target.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
        target.lineCap = 'round'; target.lineJoin = 'round';
        const err = paintGround(target, pal, w, h);
        if (kept && kept.ops.length) this.drawOps(kept.ops, flat, target, isSpace);
        return err;
      };
      const env = kept && kept.ops.length > 0 ? layerEnv() : null;
      if (!env) { if (this.backdropLayer) { this.backdropLayer.canvas.width = 0; this.backdropLayer = null; } this.groundError = paintDirect(ctx); return; }
      if (this.backdropLayerEnv !== env) { this.backdropLayer = null; this.backdropLayerEnv = env; this.noBackdropLayer = false; }
      if (this.noBackdropLayer) { this.groundError = paintDirect(ctx); return; }
      const cw = Math.max(1, this.canvas.width || Math.round(w * this.ratio)), ch = Math.max(1, this.canvas.height || Math.round(h * this.ratio));
      let layer = this.backdropLayer;
      if (!layer) {
        layer = createLayer(cw, ch);
        if (!layer) { this.noBackdropLayer = true; this.groundError = paintDirect(ctx); return; }
        this.backdropLayer = layer;
      }
      const key = backdropCacheKey(w, h, this.ratio, cw, ch, look, this.camera, mode, extraKey);
      if (!(layer.key === key && layer.look === look && layer.kept === kept && layer.backdropFn === look.backdrop && layer.canvas.width === cw && layer.canvas.height === ch)) {
        if (layer.canvas.width !== cw) layer.canvas.width = cw;
        if (layer.canvas.height !== ch) layer.canvas.height = ch;
        layer.ctx.setTransform(1, 0, 0, 1, 0, 0); layer.ctx.clearRect(0, 0, cw, ch);
        layer.ctx.globalAlpha = 1; layer.ctx.setLineDash(NO_DASH);
        layer.groundError = paintDirect(layer.ctx);
        layer.key = key; layer.look = look; layer.kept = kept; layer.backdropFn = look.backdrop;
      }
      this.groundError = layer.groundError;
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.drawImage(layer.canvas, 0, 0);
      ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0); ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.setLineDash(NO_DASH);
    }
    drawOps(ops, flat, ctx = this.ctx, cullText = true) {
      const look = this.look, c = this.camera, w = this.width, h = this.height, hw = w / 2, hh = h / 2;
      const lens = Math.min(w, h) * 1.28 * (cullText ? (c.lens || 1) : 1), still = lens / Math.max(1, c.distance);
      const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch), [tx, ty, tz] = c.target, far = c.distance;
      const corner = new Float64Array(48);
      for (const op of ops) {
        if (op.kind === 'text') {
          const q = cullText ? projectSpace(op.at, c, w, h, flat) : project(op.at, c, w, h);
          if (!q || (cullText && q.scale < ZOOMED.title)) continue;
          ctx.globalAlpha = op.alpha; ctx.fillStyle = op.color; ctx.font = op.size + 'px ' + look.font; ctx.textAlign = op.align; ctx.textBaseline = 'alphabetic';
          ctx.fillText(op.text, q.x, q.y);
          continue;
        }
        const xyz = op.xyz;
        ctx.beginPath();
        if (op.kind === 'lines') {
          let at = 0;
          for (const pts of op.runs) {
            let pen = false;
            for (let i = 0; i < pts; i++, at += 3) {
              const x = xyz[at] - tx, y = xyz[at + 1] - ty, z = xyz[at + 2] - tz, rx = x * cy - z * sy, rz = x * sy + z * cy, d = -y * sp + rz * cp + far;
              if (flat ? !Number.isFinite(d) : !(d >= 20)) { pen = false; continue; }
              const sc = flat ? still : lens / d, sx = hw + rx * sc, sy2 = hh - (y * cp + rz * sp) * sc;
              if (pen) ctx.lineTo(sx, sy2); else { ctx.moveTo(sx, sy2); pen = true; }
            }
          }
          ctx.globalAlpha = op.alpha; ctx.strokeStyle = op.color; ctx.lineWidth = zoomLineWidth(op.width, still, this.ratio, .85); ctx.setLineDash(op.dash); ctx.stroke();
        } else if (op.kind === 'fill') {
          let at = 0;
          for (const pts of op.runs) {
            let whole = true;
            for (let i = 0; i < pts; i++, at += 3) {
              const x = xyz[at] - tx, y = xyz[at + 1] - ty, z = xyz[at + 2] - tz, rx = x * cy - z * sy, rz = x * sy + z * cy, d = -y * sp + rz * cp + far;
              if (flat ? !Number.isFinite(d) : !(d >= 20)) { whole = false; continue; }
              const sc = flat ? still : lens / d;
              corner[i * 2] = hw + rx * sc; corner[i * 2 + 1] = hh - (y * cp + rz * sp) * sc;
            }
            if (!whole) continue;
            ctx.moveTo(corner[0], corner[1]);
            for (let i = 1; i < pts; i++) ctx.lineTo(corner[i * 2], corner[i * 2 + 1]);
            ctx.closePath();
          }
          ctx.globalAlpha = op.alpha; ctx.fillStyle = op.color; ctx.fill();
        } else {
          for (let at = 0; at < xyz.length; at += 3) {
            const x = xyz[at] - tx, y = xyz[at + 1] - ty, z = xyz[at + 2] - tz, rx = x * cy - z * sy, rz = x * sy + z * cy, d = -y * sp + rz * cp + far;
            if (flat ? !Number.isFinite(d) : !(d >= 20)) continue;
            const sc = flat ? still : lens / d, sx = hw + rx * sc, sy2 = hh - (y * cp + rz * sp) * sc;
            ctx.moveTo(sx + op.size, sy2); ctx.arc(sx, sy2, op.size, 0, TAU);
          }
          ctx.globalAlpha = op.alpha; ctx.fillStyle = op.color; ctx.fill();
        }
      }
      ctx.globalAlpha = 1; ctx.setLineDash(NO_DASH);
    }

    drawScene(reasons) {
      if (this.look.space !== undefined) { const S = this.spaced(); if (S) return this.drawSpace(reasons, S); }
      const started = this.redraw.now(), ctx = this.ctx, w = this.width, h = this.height, model = this.model, look = this.look, pal = look.palette, spread = this.spread, ratio = this.ratio;
      const ref = Math.min(w, h) * 1.28 / this.camera.distance, P = frameProjection(this.camera, w, h);
      const seg = (a, b) => { if (a && b) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); } };
      const stroke = (c, a, lw, dash) => { ctx.globalAlpha = a; ctx.strokeStyle = c; ctx.lineWidth = lw; ctx.setLineDash(dash || NO_DASH); ctx.stroke(); };
      const shown = col => this.isolated == null || col === this.isolated || col === L.DOCK;
      const cols = [L.DOCK].concat(model.columnsInUse()).filter(shown), placed = this.keepClear.map(b => ({ ...b })), titles = [];
      const origins = new Map(cols.map(col => [col, L.columnOrigin(col, model)])), kept = this.prepareBackdrop(cols);
      this.paintStaticBackdrop(kept, false, false, 'floors', kept ? kept.key : '');
      for (const floor of L.FLOORS) {
        const color = (pal.floor && pal.floor[floor]) || pal.cls[floor], floorCols = cols.filter(c => L.floorsOf(c).includes(floor));
        const tiles = floorCols.map(c => L.tile(c, floor, spread, model, origins.get(c)).map(P));
        if (pal.floorFill) {
          ctx.globalAlpha = pal.floorFill; ctx.fillStyle = color; ctx.beginPath();
          for (const t of tiles) if (t.every(Boolean)) { ctx.moveTo(t[0].x, t[0].y); for (let i = 1; i < 4; i++) ctx.lineTo(t[i].x, t[i].y); ctx.closePath(); }
          ctx.fill();
        }
        ctx.beginPath(); for (const t of tiles) for (let i = 0; i < 4; i++) seg(t[i], t[(i + 1) % 4]);
        stroke(color, pal.floorLine, zoomLineWidth(1, ref, ratio));
        if (floor === 'mcp') {
          ctx.beginPath();
          for (const col of floorCols) {
            const wd = L.tile(col, floor, spread, model, origins.get(col)), p = 7;
            const ring = [[wd[0][0] - p, wd[0][1], wd[0][2] - p], [wd[1][0] + p, wd[1][1], wd[1][2] - p], [wd[2][0] + p, wd[2][1], wd[2][2] + p], [wd[3][0] - p, wd[3][1], wd[3][2] + p]].map(P);
            for (let i = 0; i < 4; i++) seg(ring[i], ring[(i + 1) % 4]);
          }
          stroke(color, pal.floorLine * .7, zoomLineWidth(.95, ref, ratio), [5, 4]);
        } else if (floor === 'tool') {
          ctx.beginPath();
          for (const col of floorCols) {
            const wd = L.tile(col, floor, spread, model, origins.get(col));
            for (let i = 0; i < 4; i++) {
              const a = wd[i], p0 = P(a);
              const step = to => { const dx = to[0] - a[0], dz = to[2] - a[2], d = Math.hypot(dx, dz) || 1; return [a[0] + dx / d * 18, a[1], a[2] + dz / d * 18]; };
              seg(p0, P(step(wd[(i + 3) % 4]))); seg(p0, P(step(wd[(i + 1) % 4])));
            }
          }
          stroke(color, Math.min(1, pal.floorLine * 1.4), zoomLineWidth(1.25, ref, ratio));
        }
        ctx.beginPath();
        for (const col of floorCols) {
          const o = origins.get(col), y = L.floorY(floor, spread, model), half = L.CELL / 2;
          for (const k of [-L.SLOT_PITCH / 2, L.SLOT_PITCH / 2]) { seg(P([o[0] + k, y, o[1] - half]), P([o[0] + k, y, o[1] + half])); seg(P([o[0] - half, y, o[1] + k]), P([o[0] + half, y, o[1] + k])); }
        }
        stroke(color, pal.floorLine * .3, zoomLineWidth(.6, ref, ratio, .85));
        let named = 0;
        if (floor === 'agent') {
          for (const col of floorCols) {
            if (col === L.DOCK) continue;
            const ag = model.nodes.get('a:' + model.columns[col]), name = ag && typeof ag.space === 'string' ? ag.space.trim() : '';
            if (!name) continue;
            const tile = L.tile(col, floor, spread, model, origins.get(col)), at = P(tile[0]), end = P(tile[1]);
            titles.push({ floor, color, at, text: look.caption(name), room: at && end ? Math.max(24, Math.abs(end.x - at.x) * (L.PITCH / L.CELL) - 8) : 0 });
            named++;
          }
        }
        if (!named && floorCols.length) titles.push({ floor, color, at: P(L.tile(floorCols[0], floor, spread, model, origins.get(floorCols[0]))[0]) });
      }
      ctx.beginPath();
      for (const col of cols) if (col !== L.DOCK) {
        const o = origins.get(col), top = L.tile(col, 'agent', spread, model, o), bot = L.tile(col, 'resource', spread, model, o);
        for (let i = 0; i < 4; i++) seg(P(top[i]), P(bot[i]));
      }
      stroke(pal.line, pal.post, zoomLineWidth(.7, ref, ratio, .85));
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      const k = captionScale(look), px = sz => sz * k + 'px ';
      this.tileLabels = [];
      for (const t of titles) {
        if (!t.at) continue;
        ctx.font = px(t.text ? 10 : 9) + look.font;
        const text = t.text ? fitText(ctx, t.text, t.room) : L.FLOOR_TITLE[t.floor], box = { x: t.at.x - 2, y: t.at.y + 4, w: ctx.measureText(text).width + 4, h: 12 * k };
        if (placed.some(b => overlap(b, box))) continue;
        ctx.globalAlpha = t.text ? 1 : .85; ctx.fillStyle = t.text ? pal.caption : t.color; ctx.fillText(text, box.x + 2, box.y + 9.5 * k);
        placed.push(box); if (t.text) this.tileLabels.push({ text, ...box });
      }

      const vis = new Map(), cam = this.camera, pose = [w, h, cam.yaw, cam.pitch, cam.distance, ...cam.target].join('|');
      if (pose !== this.floorPose) { this.floorPose = pose; this.floorGeometry = new WeakMap(); }
      let offscreen = 0;
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n.col)) continue;
        const v = this.visual(n), mesh = this.meshFor(v.mesh), foot = L.position(n, spread, model, origins.get(n.col)), sz = v.size;
        const base = v.elevate ? [foot[0], foot[1] + v.elevate, foot[2]] : foot;
        let item = this.floorGeometry.get(n);
        if (!item || item.mesh !== mesh || item.k !== sz || base.some((val, i) => val !== item.base[i])) {
          const pts = mesh.vertices.map(q => P([base[0] + q[0] * sz, base[1] + q[1] * sz, base[2] + q[2] * sz]));
          const c = P([base[0], base[1] + mesh.height * sz / 2, base[2]]);
          if (!c || pts.some(q => !q)) continue;
          const b = bounds2D(pts);
          this.floorGeometry.set(n, item = { n, mesh, base, foot, k: sz, pts, c, hull: hull(pts), minX: b.minX, maxX: b.maxX, minY: b.minY, maxY: b.maxY });
        }
        item.v = v;
        if (item.c.x < 0 || item.c.x > w || item.c.y < 0 || item.c.y > h) offscreen++;
        vis.set(n.id, item);
      }

      const resY = L.floorY('resource', spread), resColor = (pal.floor && pal.floor.resource) || pal.cls.resource;
      const openShelves = new Map(), drawerCols = new Set(), folderGroups = new Map();
      for (const it of vis.values()) {
        if (it.n.drawer) drawerCols.add(it.n.col);
        if (it.n.fromDrawerId) { if (!openShelves.has(it.n.fromDrawerId)) openShelves.set(it.n.fromDrawerId, []); openShelves.get(it.n.fromDrawerId).push(it); }
        if (it.n.cls === 'resource' && it.v.folder && it.v.folderColor) {
          const fk = it.n.col + '|' + it.v.folder;
          if (!folderGroups.has(fk)) folderGroups.set(fk, []); folderGroups.get(fk).push(it);
        }
      }
      if (drawerCols.size) {
        ctx.beginPath(); let anyDiv = false;
        for (const col of drawerCols) {
          const o = origins.get(col); if (!o) continue;
          const zSplit = o[1] + L.SLOT_PITCH / 2, half = L.CELL / 2 - 4, a = P([o[0] - half, resY, zSplit]), b = P([o[0] + half, resY, zSplit]);
          if (a && b && boxInView(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y), w, h)) { seg(a, b); anyDiv = true; }
        }
        if (anyDiv) stroke(resColor, Math.min(1, pal.floorLine * 1.45), zoomLineWidth(1.3, ref, ratio), [6, 3]);
      }
      for (const [drawerId, items] of openShelves) {
        const dIt = vis.get(drawerId), sc = dIt?.v.folderColor || items[0]?.v.folderColor || resColor;
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (const it of items) { const f = it.foot || it.base; x0 = Math.min(x0, f[0]); x1 = Math.max(x1, f[0]); z0 = Math.min(z0, f[2]); z1 = Math.max(z1, f[2]); }
        const pad = 26, corners = [[x0 - pad, resY, z0 - pad], [x1 + pad, resY, z0 - pad], [x1 + pad, resY, z1 + pad], [x0 - pad, resY, z1 + pad]].map(P);
        if (!corners.every(Boolean) || !pointsInView(corners, w, h)) continue;
        ctx.beginPath(); ctx.moveTo(corners[0].x, corners[0].y); for (let i = 1; i < 4; i++) ctx.lineTo(corners[i].x, corners[i].y); ctx.closePath();
        ctx.globalAlpha = .09; ctx.fillStyle = sc; ctx.fill();
        stroke(sc, .75, zoomLineWidth(1.4, ref, ratio), [5, 3]);
        if (dIt) { const a = P(dIt.foot || dIt.base), b = P([(x0 + x1) / 2, resY, z0 - pad]); if (a && b) { ctx.beginPath(); seg(a, b); stroke(sc, .7, zoomLineWidth(1.4, ref, ratio), NO_DASH); } }
      }
      for (const list of folderGroups.values()) {
        if (list.length < 2) continue;
        list.sort((a, b) => a.n.slot - b.n.slot);
        const pts = list.map(it => P(it.foot || it.base));
        if (!pointsInView(pts, w, h)) continue;
        ctx.beginPath(); let pen = false;
        for (const q of pts) { if (!q) { pen = false; continue; } if (pen) ctx.lineTo(q.x, q.y); else { ctx.moveTo(q.x, q.y); pen = true; } }
        stroke(list[0].v.folderColor, .5, zoomLineWidth(1.2, ref, ratio, .9), [4, 3]);
      }

      const middle = it => [it.base[0], it.base[1] + it.mesh.height * it.k / 2, it.base[2]];
      const portAt = (it, name) => {
        const idx = [...it.n.ports.keys()].indexOf(name);
        if (idx < 0 || idx >= M.PORT_CAP) return null;
        const a = -Math.PI / 2 + idx / M.PORT_CAP * TAU, y = it.base[1] + it.mesh.height / 2;
        return [19, 28].map(r => [it.base[0] + Math.cos(a) * r, y, it.base[2] + Math.sin(a) * r]);
      };
      const chosen = model.nodes.get(this.selected), near = chosen && chosen.col !== L.DOCK ? chosen.col : null;
      this.drawRest(reasons, null, { started, P, vis, offscreen, placed, k, px, middle, portAt, reference: ref,
        near: n => n.col === near, third: it => (it.n.cls === 'agent' ? 1 : it.n.slot % 3) });
    }

    drawSpace(reasons, S) {
      const started = this.redraw.now(), ctx = this.ctx, w = this.width, h = this.height, look = this.look, flat = S.camera.flat;
      const P = frameProjection(this.camera, w, h, flat, this.camera.lens || 1), placed = this.keepClear.map(b => ({ ...b })), kept = this.prepareSpaceBackdrop(S);
      this.paintStaticBackdrop(kept, true, flat, 'space:' + S.id + ':' + (flat ? 1 : 0), kept ? kept.key : '');
      this.drawOps(S.ops, flat);
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      const k = captionScale(look), px = sz => sz * k + 'px ';
      this.tileLabels = [];
      for (const t of S.labels) {
        const at = P(t.at), name = t.kind === 'name';
        if (!at || at.scale < ZOOMED.title) continue;
        ctx.font = px(name ? 10 : 9) + look.font;
        const end = t.end ? P(t.end) : null;
        const text = t.end ? fitText(ctx, t.text, end ? Math.max(24, Math.abs(end.x - at.x) - 8) : 0) : t.text;
        const box = { x: at.x - 2, y: at.y + 4, w: ctx.measureText(text).width + 4, h: 12 * k };
        if (placed.some(b => overlap(b, box))) continue;
        ctx.globalAlpha = name ? 1 : .85; ctx.fillStyle = t.color; ctx.fillText(text, box.x + 2, box.y + 9.5 * k);
        placed.push(box); if (name) this.tileLabels.push({ text, ...box });
      }
      const fb = S.faces ? faceBasis(this.camera) : null, cam = this.camera;
      const pose = [w, h, cam.yaw, cam.pitch, cam.distance, cam.lens, ...cam.target].join('|');
      if (this.spaceGeometry?.S !== S || this.spaceGeometry.pose !== pose) this.spaceGeometry = { S, pose, ...this.projectSpaceNodes(S, P, fb) };
      const { vis, offscreen, order } = this.spaceGeometry;
      const portAt = (it, name) => {
        const idx = [...it.n.ports.keys()].indexOf(name);
        if (idx < 0 || idx >= M.PORT_CAP) return null;
        if (it.rec.ports) return it.rec.ports[idx];
        if (!it.rec.face) return null;
        const a = -Math.PI / 2 + idx / M.PORT_CAP * TAU, x = Math.cos(a), y = Math.sin(a), at = it.rec.at;
        return [19, 28].map(r => [0, 1, 2].map(j => at[j] + r * (x * fb.r[j] + y * fb.u[j])));
      };
      const far = flat || cam.distance >= 1 ? cam.distance : (P(S.center) || { depth: 1 }).depth;
      this.drawRest(reasons, S, { started, P, vis, offscreen, order, placed, k, px, middle: it => it.rec.mid, portAt,
        reference: Math.min(w, h) * 1.28 * (cam.lens || 1) / Math.max(1, far), near: n => S.near.has(n.id), third: it => it.rec.side + 1 });
    }

    projectSpaceNodes(S, P, fb) {
      const vis = new Map(), w = this.width, h = this.height;
      let offscreen = 0;
      for (const n of this.model.nodes.values()) {
        const rec = S.nodes.get(n.id);
        if (!rec) continue;
        const mesh = rec.mesh, at = rec.at, sz = rec.k;
        const pts = rec.face === 'lie' ? mesh.vertices.map(q => P([
          at[0] + sz * (q[0] * fb.r[0] - q[1] * fb.f[0] + q[2] * fb.u[0]),
          at[1] + sz * (q[0] * fb.r[1] - q[1] * fb.f[1] + q[2] * fb.u[1]),
          at[2] + sz * (q[0] * fb.r[2] - q[1] * fb.f[2] + q[2] * fb.u[2])
        ]))
          : rec.face ? mesh.vertices.map(q => {
            const qy = q[1] - mesh.height / 2;
            return P([
              at[0] + sz * (q[0] * fb.r[0] + qy * fb.u[0] + q[2] * fb.f[0]),
              at[1] + sz * (q[0] * fb.r[1] + qy * fb.u[1] + q[2] * fb.f[1]),
              at[2] + sz * (q[0] * fb.r[2] + qy * fb.u[2] + q[2] * fb.f[2])
            ]);
          })
          : rec.verts.map(P);
        const c = P(rec.mid);
        if (!c || pts.some(q => !q)) continue;
        const b = bounds2D(pts);
        if (c.x < 0 || c.x > w || c.y < 0 || c.y > h) offscreen++;
        vis.set(n.id, { n, v: rec.v, mesh, base: at, k: sz, rec, pts, c, hull: hull(pts), minX: b.minX, maxX: b.maxX, minY: b.minY, maxY: b.maxY });
      }
      return { vis, offscreen, order: [...vis.values()].sort((a, b) => b.c.depth - a.c.depth) };
    }

    armGlow() {
      if (this.glowTimer !== null || !this.afterglow.length) return;
      const wait = Math.min(...this.afterglow.map(g => g.until)) - this.redraw.now() + 4;
      this.glowTimer = this.redraw.setTimeout(() => {
        this.glowTimer = null;
        const now = this.redraw.now();
        if (this.afterglow.some(g => g.until <= now)) this.redraw.request('decay'); else this.armGlow();
      }, Math.max(1, wait));
    }

    drawRest(reasons, S, f) {
      let ctx = this.ctx;
      const w = this.width, h = this.height, ratio = this.ratio, model = this.model, look = this.look, pal = look.palette;
      const { started, P, vis, offscreen, placed, k, px, middle, portAt } = f;
      const seg = (a, b) => { if (a && b) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); } };
      const stroke = (c, a, lw, dash) => { ctx.globalAlpha = a; ctx.strokeStyle = c; ctx.lineWidth = lw; ctx.setLineDash(dash || NO_DASH); ctx.stroke(); };

      const busy = new Set(), now = this.frameNow = started;
      // Hover previews a route without changing the selection. A selected parent
      // also reveals the second leg of each call, from the tool to its resources.
      const focused = id => id === this.hover || id === this.selected || id === this.inspected;
      const parent = id => { const n = vis.get(id)?.n; return n?.cls === 'agent' ? n.owner : null; };
      const hoverOwner = parent(this.hover), selectedOwner = parent(this.selected);
      const hasFocus = vis.has(this.hover) || vis.has(this.selected) || vis.has(this.inspected);
      for (const link of model.takeClosed()) this.afterglow.push({ link, until: now + GLOW_MS });
      this.afterglow = this.afterglow.filter(g => g.until > now);
      let links = 0; this.drawnLinks = []; this.drawnArcs = [];
      const drawLink = (link, faded) => {
        const a = vis.get(model.visibleId(link.from)), b = vis.get(model.visibleId(link.to));
        if (!a || !b || a === b) { if (!faded) this.pulses.delete(link.id); return; }
        const color = pal.cls[link.kind === 'touch' ? 'resource' : link.kind];
        const dash = faded ? [2, 6] : link.kind === 'touch' ? (link.op === 'read' ? [5, 4] : link.op === 'search' ? [1, 4] : link.op === 'unknown' ? [7, 3, 1, 3] : NO_DASH) : NO_DASH;
        const width = faded ? 1 : link.kind === 'touch' ? 1.5 : 1.9, ls = (a.c.scale + b.c.scale) / 2;
        const direct = focused(a.n.id) || focused(b.n.id);
        const related = link.session && (link.session === hoverOwner || link.session === selectedOwner);
        const strength = direct ? .96 : related ? .6 : hasFocus ? .09 : .21 + .28 * clamp(ls - .8, 0, 1);
        const alpha = faded ? strength * .55 : strength;
        const pulse = faded ? undefined : this.pulses.get(link.id), moving = pulse !== undefined && now - pulse < GLOW_MS;
        const route = S ? S.routeFor(link, a.rec, b.rec) : null;
        if (!faded) { links++; busy.add(a.n.id); busy.add(b.n.id); this.drawnLinks.push(link.id); }
        let mid = null, end, before, along = null;
        if (!route) {
          const curved = link.kind === 'mcp';
          if (!curved && !boxInView(Math.min(a.c.x, b.c.x), Math.min(a.c.y, b.c.y), Math.max(a.c.x, b.c.x), Math.max(a.c.y, b.c.y), w, h)) { if (!faded) this.pulses.delete(link.id); return; }
          const from = middle(a); let to = middle(b);
          if (curved && b.n.cls === 'mcp') { const pt = portAt(b, link.port); if (pt) to = pt[1]; }
          const steps = curved ? 14 : 1, lift = curved ? 46 : 0, pts = [P(from)];
          for (let i = 1; i <= steps; i++) pts.push(P(curved ? arch(from, to, i / steps, lift) : to));
          if (!pointsInView(pts, w, h)) { if (!faded) this.pulses.delete(link.id); return; }
          ctx.beginPath(); for (let i = 1; i <= steps; i++) seg(pts[i - 1], pts[i]);
          const half = Math.ceil(steps / 2);
          if (pts[half - 1] && pts[half]) mid = { x: (pts[half - 1].x + pts[half].x) / 2, y: (pts[half - 1].y + pts[half].y) / 2 };
          stroke(color, alpha, zoomLineWidth(width, ls, ratio, faded ? .85 : 1.1), dash);
          end = pts[steps]; before = pts[steps - 1];
          if (moving) along = ms => P(curved ? arch(from, to, ms / GLOW_MS, lift) : from.map((v, i) => v + (to[i] - v) * ms / GLOW_MS));
        } else {
          const pts = route.points, cnt = pts.length, on = pts.map(P), half = Math.ceil((cnt - 1) / 2);
          if (!pointsInView(on, w, h)) { if (!faded) this.pulses.delete(link.id); return; }
          ctx.beginPath(); for (let i = 1; i < cnt; i++) seg(on[i - 1], on[i]);
          if (on[half - 1] && on[half]) mid = { x: (on[half - 1].x + on[half].x) / 2, y: (on[half - 1].y + on[half].y) / 2 };
          stroke(color, alpha, zoomLineWidth(width * route.weight, ls, ratio, faded ? .85 : Math.min(2, route.weight)), dash);
          end = on[cnt - 1]; before = on[cnt - 2];
          if (moving) {
            const far = (p, q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
            let whole = 0; for (let i = 1; i < cnt; i++) whole += far(pts[i - 1], pts[i]);
            along = ms => {
              let left = whole * ms / GLOW_MS, at = pts[cnt - 1];
              for (let i = 1; i < cnt; i++) {
                const st = far(pts[i - 1], pts[i]);
                if (left <= st) { const t = st > 0 ? left / st : 0; at = pts[i - 1].map((v, j) => v + (pts[i][j] - v) * t); break; }
                left -= st;
              }
              return P(at);
            };
          }
        }
        if (!faded && link.kind === 'touch' && link.op === 'write' && end && before) {
          const ang = Math.atan2(end.y - before.y, end.x - before.x), back = Math.min(14, Math.hypot(end.x - before.x, end.y - before.y) * .4);
          const head = clamp(2.5 + ls * 6, 3.5, 7), tip = { x: end.x - Math.cos(ang) * back, y: end.y - Math.sin(ang) * back };
          ctx.setLineDash(NO_DASH); ctx.fillStyle = color; ctx.globalAlpha = alpha; ctx.beginPath();
          ctx.moveTo(tip.x, tip.y); ctx.lineTo(tip.x - Math.cos(ang - .5) * head, tip.y - Math.sin(ang - .5) * head); ctx.lineTo(tip.x - Math.cos(ang + .5) * head, tip.y - Math.sin(ang + .5) * head); ctx.closePath(); ctx.fill();
        }
        if (mid && faded && link.ok === false) drawBadge(ctx, 'cross', mid.x, mid.y, 4, pal.state.failed, pal.bg);
        if (mid && !faded && link.unclear) drawBadge(ctx, 'diamond', mid.x, mid.y, 4, pal.state.unclear, pal.bg);
        if (!faded && along) { const d = { at: along, pulse, color, alpha: Math.min(1, alpha * 2) }; if (this.dots) this.dots.push(d); else this.paintDot(ctx, d, now); }
      };
      for (const [key, arc] of model.arcs) {
        const a = vis.get(model.visibleId(arc.a)), b = vis.get(model.visibleId(arc.b));
        if (!a || !b || a === b) continue;
        const id = arc.id !== undefined ? arc.id : key, route = S ? S.routeFor({ kind: 'clash', id, a: arc.a, b: arc.b }, a.rec, b.rec) : null;
        this.drawnArcs.push(id);
        let on;
        if (route) on = route.points.map(P);
        else { const from = middle(a), to = middle(b); on = Array.from({ length: 15 }, (_, i) => P(i ? arch(from, to, i / 14, 58) : from)); }
        if (!pointsInView(on, w, h)) continue;
        const as = (a.c.scale + b.c.scale) / 2;
        ctx.beginPath(); for (let i = 1; i < on.length; i++) seg(on[i - 1], on[i]);
        stroke(pal.clash, .8, zoomLineWidth(1.2 * (route ? route.weight : 1), as, ratio, .95), [6, 4]);
        const mid = route ? on[Math.floor((on.length - 1) / 2)] : on[7];
        if (mid) {
          const cr = clamp(2.4 + as * 5, 3.6, 5.5), fp = Math.max(6.5, Math.round(cr * 1.65 * 2) / 2);
          ctx.setLineDash(NO_DASH); ctx.globalAlpha = 1; ctx.fillStyle = pal.bg; ctx.strokeStyle = pal.clash; ctx.lineWidth = zoomLineWidth(1.2, as, ratio, .95);
          ctx.beginPath(); ctx.arc(mid.x, mid.y, cr, 0, TAU); ctx.fill(); ctx.stroke();
          ctx.fillStyle = pal.clash; ctx.font = 'bold ' + fp + 'px ' + look.font; ctx.textAlign = 'center'; ctx.fillText('!', mid.x, mid.y + cr * .58);
        }
      }
      if (this.motion) {
        for (const link of model.links.values()) if (!this.seenLinks.has(link.id)) { this.seenLinks.add(link.id); this.pulses.set(link.id, now); }
        for (const id of this.seenLinks) if (!model.links.has(id)) { this.seenLinks.delete(id); this.pulses.delete(id); }
      }
      for (const g of this.afterglow) drawLink(g.link, true);
      for (const link of model.links.values()) drawLink(link, false);

      if (this.overCtx) {
        const below = ctx; ctx = this.overCtx; ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        for (const prop of ['globalAlpha', 'fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'font', 'textAlign', 'textBaseline']) ctx[prop] = below[prop];
        ctx.setLineDash(below.getLineDash());
      }
      const order = f.order || [...vis.values()].sort((a, b) => b.c.depth - a.c.depth);
      if (this.quietDots?.palette !== pal || this.quietDots?.ratio !== ratio) this.quietDots = dotSprites(pal, ratio);
      const quietDots = this.quietDots;
      this.hit = [];
      for (const item of order) {
        const n = item.n, v = item.v, s = item.c.scale;
        this.hit.push({ id: n.id, hull: item.hull, x: item.c.x, y: item.c.y, depth: item.c.depth, base: item.base, minX: item.minX, maxX: item.maxX, minY: item.minY, maxY: item.maxY, scale: s });
        const cm = (n.cls === 'agent' || n.cls === 'mcp' || n.cls === 'tool') ? Math.max(CULL_MARGIN, (item.mesh.plinthRadius || 32) * item.k * s + 16) : CULL_MARGIN;
        if (!itemInView(item, w, h, cm)) continue;
        const chosen = n.id === this.selected, hovered = n.id === this.hover, inspected = n.id === this.inspected, lit = !!S && S.lit.has(n.id);
        const detail = clamp((s - .85) / .65, 0, 1);
        const quiet = n.cls !== 'agent' && !focused(n.id) && !lit && n.status !== 'failed' && n.status !== 'needs';
        const edgeAlpha = quiet && !pal.outline ? .56 + .44 * detail : 1;
        if (n.cls === 'mcp') drawMcpPlinth(ctx, P, item, this.camera, middle, stroke, v.color, n.open > 0 || chosen || hovered || inspected, look.lineWidth, ratio);
        else if (n.isProcess && s > .24) drawProcessRing(ctx, P, item, this.camera, middle, stroke, v.color, n.open > 0 || chosen || hovered || inspected, look.lineWidth, ratio);
        else if (n.cls === 'tool' && s > .24) drawToolBrackets(ctx, P, item, this.camera, middle, stroke, v.color, n.open > 0 || chosen || hovered || inspected, look.lineWidth, ratio);
        if (v.elevate > 0 && item.foot) { const a = P(item.foot), b = P(item.base); if (a && b) { ctx.beginPath(); seg(a, b); stroke(v.folderColor || v.color, .62, zoomLineWidth(1.1, s, ratio, .9), NO_DASH); } }
        const bold = chosen || hovered || lit || inspected || v.activity === 'edit', opacity = Math.min(1, pal.fill * (bold ? 2 : 1));
        const faces = filled(item.mesh, item.pts, item.hull);
        if (faces.length && (pal.solid || opacity)) {
          trace(ctx, faces);
          const comp = nodeFill(pal, v.color, bold);
          if (comp) { ctx.globalAlpha = comp.alpha; ctx.fillStyle = comp.color; ctx.fill(); }
          else { if (pal.solid) { ctx.globalAlpha = pal.solid; ctx.fillStyle = pal.bg; ctx.fill(); } if (opacity) { ctx.globalAlpha = opacity; ctx.fillStyle = v.color; ctx.fill(); } }
        }
        const solid = item.mesh.facets;
        if (solid) paintFacets(ctx, item.mesh, item.pts, v.color, 1 - .75 * detail, pal);
        if (chosen || hovered) {
          if (solid) {
            const radius = Math.max(...item.hull.map(q => Math.hypot(q.x - item.c.x, q.y - item.c.y)));
            ctx.beginPath(); ctx.arc(item.c.x, item.c.y, radius + 5, 0, TAU);
          } else if (item.mesh.faces || (!pal.solid && !opacity)) trace(ctx, [item.hull]);
          const hd = clamp(3 * s, 1.5, 3);
          stroke(pal.ink, chosen ? 1 : .6, chosen ? zoomLineWidth(2.4, s, ratio, 1.8) : zoomLineWidth(1.4, s, ratio, 1.1), chosen ? NO_DASH : [hd, hd]);
        }
        const boxPx = Math.max(item.maxX - item.minX, item.maxY - item.minY);
        const simple = quiet && !item.mesh.faces && ((n.cls === 'subagent' && boxPx < 25) || (n.file && boxPx * ratio < 10) || (item.mesh.lines.length >= 24 && boxPx * ratio < 11));
        if (solid || simple) trace(ctx, [item.hull]);
        else { ctx.beginPath(); for (const [a, b] of item.mesh.lines) seg(item.pts[a], item.pts[b]); }
        const du = clamp(4 * s, 1.8, 4), dash = v.outline === 'dashed' ? [du, du] : NO_DASH, edge = pal.outline || v.color, fe = chosen || lit || inspected;
        const ew = zoomLineWidth(look.lineWidth * (fe ? 1.5 : 1), s, ratio, fe ? 1.35 : 1), gl = look.glow ? glowStroke(ew, s) : null;
        if (gl) stroke(v.color, gl.alpha, gl.width, dash);
        stroke(edge, edgeAlpha, ew, dash);
        if (solid && detail > 0) {
          ctx.beginPath();
          for (const [a, b] of item.mesh.lines) seg(item.pts[a], item.pts[b]);
          if (gl) stroke(v.color, gl.alpha * detail, gl.width, dash);
          stroke(edge, detail, ew, dash);
        }
        if (n.cls === 'resource' && v.folderColor && s > .24) {
          const barY = item.maxY + clamp(2.5 * s, .8, 1.6);
          ctx.beginPath(); ctx.moveTo(item.minX + 1, barY); ctx.lineTo(item.maxX - 1, barY);
          stroke(v.folderColor, .88, zoomLineWidth(2.2, s, ratio, 1.25), NO_DASH);
          if (s > .45 && item.maxY - item.minY >= 12) { ctx.beginPath(); ctx.moveTo(item.minX - 2, item.minY + 3); ctx.lineTo(item.minX - 2, item.maxY - 2); stroke(v.folderColor, .82, zoomLineWidth(1.8, s, ratio, 1.1), NO_DASH); }
          if (n.drawer && n.writes > 0 && !n.drawerOpen) { ctx.beginPath(); ctx.moveTo(item.minX + 2, item.minY - 2); ctx.lineTo(item.maxX - 2, item.minY - 2); stroke(FILE_ACTIVITY.edit.color, .95, zoomLineWidth(2, s, ratio, 1.2), NO_DASH); }
        }
        if (n.cls === 'mcp') {
          for (const [name, port] of n.ports) {
            const at = portAt(item, name); if (!at) break;
            const a = P(at[0]), b = P(at[1]); if (!a || !b) continue;
            const pw = zoomLineWidth(look.lineWidth, b.scale, ratio);
            ctx.beginPath(); seg(a, b); stroke(edge, 1, pw);
            ctx.beginPath(); ctx.arc(b.x, b.y, Math.max(1, 2.8 * b.scale + .45), 0, TAU);
            ctx.globalAlpha = 1; ctx.fillStyle = port.open ? v.color : pal.bg; ctx.fill(); stroke(edge, 1, pw);
          }
        }
        if (n.cls === 'resource' && s > .22) {
          const ms = Math.min(1, s / .72), y = item.maxY + (v.folderColor ? Math.max(2.6, 6.5 * ms) : Math.max(2, 4.5 * ms)), r = Math.max(1, 2.5 * ms), dx = Math.max(2.5, 5.5 * ms), isF = n.kind === 'file';
          ctx.setLineDash(NO_DASH); ctx.globalAlpha = 1; ctx.lineWidth = zoomLineWidth(1.1, s, ratio, .9);
          if (n.reads) { ctx.strokeStyle = isF ? FILE_ACTIVITY.read.color : v.color; ctx.beginPath(); ctx.arc(item.c.x - dx, y, r, 0, TAU); ctx.stroke(); }
          if (n.searches) { ctx.fillStyle = isF ? FILE_ACTIVITY.search.color : v.color; ctx.beginPath(); ctx.arc(item.c.x, y, Math.max(.8, 1.7 * ms), 0, TAU); ctx.fill(); }
          if (n.writes) { const wx = item.c.x + dx, dr = r + Math.max(.2, .4 * ms); ctx.fillStyle = isF ? FILE_ACTIVITY.edit.color : v.color; ctx.beginPath(); ctx.moveTo(wx, y - dr); ctx.lineTo(wx + dr, y); ctx.lineTo(wx, y + dr); ctx.lineTo(wx - dr, y); ctx.closePath(); ctx.fill(); }
        }
        if (inspected) drawInspectReticle(ctx, item, stroke, pal.ink, ratio);
        const gauge = contextGauge(n, pal, look.lineWidth);
        if (gauge) drawContextGauge(ctx, P, item, gauge, this.camera, middle, stroke, ratio);
        if (v.badge && n.status === 'failed' && (n.cls === 'tool' || n.cls === 'mcp')) {
          drawBadge(ctx, v.badge, (item.minX + item.maxX) / 2, (item.minY + item.maxY) / 2, badgeSize(s) * .8, pal.state.failed, pal.bg);
        } else if (v.badge) {
          const bs = badgeSize(s), out = badgeDiscRadius(v.badge, bs) * BADGE_OUT, x = item.maxX + out, y = item.minY - out, col = pal.state[n.status];
          if (v.badge !== 'dot' || !quietDots?.draw(ctx, x, y, bs, col)) drawBadge(ctx, v.badge, x, y, bs, col, pal.bg, M.isIdleParent(n));
        }
        if (n.cls === 'agent') drawTaskPips(ctx, n, item, pal, s, ratio);
      }

      const cap = f.reference < .45 ? 18 : f.reference < 1 ? 34 : 64, wanted = [], obstacles = [];
      const counts = new Map(), tasks = new Map(), agents = [];
      for (const item of vis.values()) {
        if (!itemInView(item, w, h, 0)) continue;
        const n = item.n, s = item.c.scale, rank = M.STATES[n.status].rank;
        if (n.cls === 'agent') agents.push(item);
        if (n.cls === 'agent' || rank < 2 || focused(n.id)) {
          const mark = item.v.badge ? badgeDiscRadius(item.v.badge, badgeSize(s)) * (1 + BADGE_OUT) : 0;
          obstacles.push({ x: item.minX - 3, y: item.minY - mark - 2, w: item.maxX - item.minX + mark + 6, h: item.maxY - item.minY + mark + 5 });
        }
        const prio = n.id === this.selected ? 0 : n.id === this.hover ? 1 : n.cls === 'agent' ? 2 + rank / 10 : s < ZOOMED.names ? -1
          : n.cls === 'stack' ? 3 : (n.status === 'needs' || n.status === 'failed') ? 4 : busy.has(n.id) ? 5 : n.drawer ? 5.5
          : n.cls === 'mcp' ? 6 : f.near(n) ? 6.5 : 7 + rank / 10;
        if (prio < 0) continue;
        const name = n.cls === 'agent' ? modelName(n.model) : '';
        const modelKey = name.toLowerCase(), shortTitle = name ? this.titleOf(n, TITLE_RESTING) : '';
        const taskKey = modelKey + '\n' + shortTitle;
        if (name) {
          counts.set(modelKey, (counts.get(modelKey) || 0) + 1);
          tasks.set(taskKey, (tasks.get(taskKey) || 0) + 1);
        }
        wanted.push({ item, priority: prio, name, modelKey, shortTitle, taskKey });
      }
      wanted.sort((a, b) => a.priority - b.priority || a.item.c.depth - b.item.c.depth || (a.item.n.id < b.item.n.id ? -1 : 1));
      const column = captionColumn(agents, this.tileLabels, w);
      this.labels = [];
      let resting = 0, skipped = 0;
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      for (const { item, priority, name, modelKey, shortTitle, taskKey } of wanted) {
        const n = item.n, focus = priority < 2, s = item.c.scale, pointed = n.id === this.hover, agent = n.cls === 'agent';
        if (!focus && resting >= cap) { skipped++; continue; }
        const mainFont = look.providerShapes ? '"Segoe UI", system-ui, sans-serif' : look.font;
        const nameSize = Math.max(17, 12 * k), bodySize = Math.max(12, 10 * k);
        const lines = [{ text: this.captionOf(n, focus, name), font: agent ? 'bold ' + nameSize + 'px ' + mainFont : (focus ? 'bold ' : '') + px(focus ? 11 : 10) + look.font,
          color: focus ? pal.ink : captionColor(pal, item.v.color), height: agent ? nameSize + 4 : 12 * k }];
        const repeated = modelKey && counts.get(modelKey) > 1;
        const effort = agent && typeof n.effort === 'string' ? n.effort.trim() : '';
        if (effort) lines.push({ text: effort.toUpperCase(), font: 'bold ' + bodySize + 'px ' + look.font, color: pal.muted });
        if (modelKey && (focus || repeated || s >= ZOOMED.title)) {
          const task = focus ? this.titleOf(n) : shortTitle;
          const title = tasks.get(taskKey) > 1 ? '#' + (n.col + 1) + '  ' + (task || n.space || 'Session') : task || (repeated ? 'Session ' + (n.col + 1) : '');
          if (title) lines.push({ text: title, font: bodySize + 'px ' + mainFont, color: focus ? pal.ink : pal.caption, title: true });
        }
        if (n.cls !== 'stack' && (pointed || s >= (agent ? ZOOMED.detail : ZOOMED.nameDetail))) lines.push({ text: look.caption(this.detailOf(n)), font: px(9) + look.font, color: pal.muted });
        const doing = pointed ? this.doingOf(n) : '';
        if (doing) lines.push({ text: look.caption(doing), font: px(9) + look.font, color: pal.muted });
        let bw = 0, bh = 3;
        for (const line of lines) {
          ctx.font = line.font;
          const room = Math.min(w - 12, agent && !focus ? 210 : 480);
          let width = ctx.measureText(line.text).width;
          if (width > room) { line.text = fitText(ctx, line.text, room); width = ctx.measureText(line.text).width; }
          bw = Math.max(bw, width + 8);
          bh += line.height || (agent ? bodySize + 3 : 12 * k);
          line.y = bh - (agent ? 5 : 3 + k);
        }
        const box = placeCaption(item, bw, bh, f.third(item), w, h, placed, obstacles, focus, column);
        if (!box) { skipped++; continue; }
        box.lines = lines.map(l => l.text); box.title = lines.find(l => l.title)?.text || ''; placed.push(box); this.labels.push(box);
        if (!focus) resting++;
        const side = agent && box.side;
        if (side) {
          ctx.beginPath();
          ctx.moveTo(side > 0 ? item.maxX + 8 : item.minX - 8, item.c.y);
          ctx.lineTo(side > 0 ? box.x : box.x + bw, box.y + bh / 2);
          stroke(focus ? pal.ink : pal.caption, focus ? .95 : .6, 1);
        }
        ctx.textAlign = !side ? 'center' : side > 0 ? 'left' : 'right';
        if (pal.captionBack > 0) { ctx.globalAlpha = pal.captionBack; ctx.fillStyle = pal.bg; ctx.fillRect(box.x, box.y, box.w, box.h); }
        lines.forEach(l => {
          const x = box.x + (!side ? bw / 2 : side > 0 ? 4 : bw - 4), y = box.y + l.y; ctx.font = l.font;
          if (pal.captionHalo > 0) { ctx.globalAlpha = pal.captionHalo; ctx.strokeStyle = pal.bg; ctx.lineWidth = 3; ctx.setLineDash(NO_DASH); ctx.strokeText(l.text, x, y); }
          ctx.globalAlpha = 1; ctx.fillStyle = l.color; ctx.fillText(l.text, x, y);
        });
      }
      ctx.globalAlpha = 1; ctx.setLineDash(NO_DASH);
      this.armGlow();
      if (this.motion) {
        let moving = false;
        for (const [id, at] of this.pulses) { if (now - at < GLOW_MS) moving = true; else this.pulses.delete(id); }
        if (moving) this.redraw.request('motion');
      }
      if (S) this.spaceInfo.routeErrors = S.routeErrors;
      this.stats = { frames: this.redraw.frames, ms: this.redraw.now() - started, nodes: vis.size, links, labels: this.labels.length, skipped, offscreen };
      if (this.onFrame && !this.overCtx) this.onFrame(this.stats, reasons || new Set());
    }

    /* ----- picking & input ----- */

    pick(x, y) {
      let best = null;
      for (const h of this.hit) {
        if ((x < h.minX || x > h.maxX || y < h.minY || y > h.maxY) && (Math.abs(h.x - x) > MIN_HIT || Math.abs(h.y - y) > MIN_HIT)) continue;
        const d = Math.hypot(h.x - x, h.y - y);
        if (d > MIN_HIT && !inHull(h.hull, x, y)) continue;
        if (!best || d < best.d - .5 || (Math.abs(d - best.d) <= .5 && h.depth < best.depth)) best = { id: h.id, d, depth: h.depth };
      }
      return best ? best.id : null;
    }
    bind() {
      if (this._inputAbort) this._inputAbort.abort();
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      this._inputAbort = ac;
      const opt = ac ? { signal: ac.signal } : undefined, wheelOpt = ac ? { passive: false, signal: ac.signal } : { passive: false };
      const canvas = this.canvas, pointers = new Map();
      let drag = null, pinch = null;
      const local = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
      const dist2 = () => { const p = [...pointers.values()]; return Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]); };
      canvas.addEventListener('contextmenu', e => e.preventDefault(), opt);
      canvas.addEventListener('auxclick', e => { if (e.button === 1) e.preventDefault(); }, opt);
      canvas.addEventListener('pointerdown', e => {
        if (e.button > 2) return;
        try { canvas.setPointerCapture(e.pointerId); } catch {}
        pointers.set(e.pointerId, [e.clientX, e.clientY]);
        const alt = e.altKey || e.button === 1;
        if (alt) e.preventDefault();
        if (pointers.size === 1) drag = { id: e.pointerId, x: e.clientX, y: e.clientY, total: 0, pan: e.shiftKey || e.button === 2, free: e.pointerType === 'mouse' || e.button === 2 || alt, select: e.button === 0 && !e.altKey && !e.shiftKey };
        else { if (drag) { drag.select = false; drag.total = 99; } pinch = pointers.size === 2 ? dist2() : null; }
      }, opt);
      canvas.addEventListener('pointermove', e => {
        if (pointers.has(e.pointerId)) pointers.set(e.pointerId, [e.clientX, e.clientY]);
        if (pointers.size === 2) { const d = dist2(); if (pinch && d > 0) this.zoom(pinch / d); pinch = d; if (drag) { drag.total = 99; drag.select = false; } return; }
        if (drag && pointers.size === 1 && drag.id === e.pointerId) {
          const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
          drag.total += Math.abs(dx) + Math.abs(dy); drag.x = e.clientX; drag.y = e.clientY;
          if (drag.total >= 4) {
            canvas.classList.add('dragging');
            if (drag.free) { if (drag.pan) this.freePan(dx, dy); else this.freeOrbit(dx * .006, dy * .005); } else this.dragBy(dx, dy, drag.pan);
          }
          return;
        }
        if (pointers.size) return;
        const id = this.pick(...local(e)) || '';
        if (id !== this.hover) { this.hover = id; canvas.classList.toggle('pointing', !!id); this.redraw.request('input'); if (this.onHover) this.onHover(id); }
      }, opt);
      const drop = (e, allow) => {
        if (!pointers.delete(e.pointerId)) return;
        if (allow && drag && drag.id === e.pointerId && drag.total < 4 && drag.select && !pointers.size && this.onSelect) this.onSelect(this.pick(...local(e)) || '');
        if (!pointers.size) { drag = null; pinch = null; canvas.classList.remove('dragging'); }
        else if (pointers.size === 1) { const [id, p] = [...pointers.entries()][0]; drag = { id, x: p[0], y: p[1], total: 99, pan: false, free: false, select: false }; pinch = null; }
        else pinch = pointers.size === 2 ? dist2() : null;
      };
      canvas.addEventListener('pointerup', e => drop(e, true), opt);
      canvas.addEventListener('pointercancel', e => drop(e, false), opt);
      canvas.addEventListener('lostpointercapture', e => drop(e, false), opt);
      canvas.addEventListener('pointerleave', () => { if (this.hover) { this.hover = ''; canvas.classList.remove('pointing'); this.redraw.request('input'); if (this.onHover) this.onHover(''); } }, opt);
      canvas.addEventListener('wheel', e => {
        e.preventDefault(); if (!e.deltaY) return;
        const f = Math.exp(clamp(e.deltaY, -100, 100) * .002);
        if (e.altKey) this.freeZoom(f); else this.zoomAt(f, ...local(e));
      }, wheelOpt);
      canvas.addEventListener('keydown', e => {
        if (this.onKey && this.onKey(e)) { e.preventDefault(); return; }
        if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
          const fly = { w: [0, 0, 1], s: [0, 0, -1], a: [-1, 0, 0], d: [1, 0, 0], q: [0, -1, 0], e: [0, 1, 0] }[e.key.toLowerCase()];
          if (fly) { e.preventDefault(); this.freeFly(...fly); return; }
        }
        if (e.altKey && !e.ctrlKey && !e.metaKey) {
          const side = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0, climb = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
          if (side || climb) { e.preventDefault(); this.freeOrbit(side * .1, climb * .08); return; }
        }
        const key = e.shiftKey || !e.key.startsWith('Arrow') ? (e.key.length === 1 ? e.key.toLowerCase() : e.key) : '';
        if (e.ctrlKey || e.metaKey || e.altKey || !key) return;
        if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '=', '-'].includes(key)) { e.preventDefault(); this.keyStep(key); }
        else if (key === 'f') { e.preventDefault(); this.frame(this.isolated == null ? undefined : [this.isolated]); }
        else if (key === 'r') { e.preventDefault(); this.resetCamera(); }
      }, opt);
    }
    destroy() {
      this.cancelCameraAnimation();
      if (this.glowTimer !== null) { this.redraw.clearTimeout(this.glowTimer); this.glowTimer = null; }
      this.redraw.cancel();
      this.releaseMotionLayers();
      if (this.backdropLayer) { this.backdropLayer.canvas.width = 0; this.backdropLayer = null; }
      this.quietDots = null;
      if (this._inputAbort) { this._inputAbort.abort(); this._inputAbort = null; }
    }
  }

  const decor = (pal, i) => (Array.isArray(pal.decor) && pal.decor[i]) || [pal.accent, pal.line, pal.muted, pal.caption][i % 4];
  const api = {
    View, Redraw, ViewNodes: View, project, projectSpace, arch, hull, inHull, overlap, shapes, strokes, seeded, decor,
    BACKDROP, backdropScene, compileBackdrop, drawBadge, drawIcon, SCENERY, EMPTY_BOX, FLOORS, WORDS,
    spaceOf, spaceId, askSpace, compileScenery, basis, faceBasis, groups, spaceKit, wordsOf,
    GROUND, groundProblem, paintGround, groundColors, CAPTION_FLOOR, CONTEXT_WARN, CONTEXT_URGENT,
    rgbOf, luminance, contrast, captionColor, nodeFill, badgeSize, badgeDiscRadius, BADGE_OUT, dotSprites,
    ICON, iconCamera, plinthRadiusOf, contextGauge, DATA_GAP, GLOW_MS, MIN_HIT, MAX_GROWTH, CAMERA,
    PROVIDERS, agentMesh, TOOL_KINDS, PROC_KINDS, PROC_SHAPES, procKindOf, drawTaskPips, FILE_TYPES, FILE_ACTIVITY, FOLDER_COLORS, fileExtOf, fileTypeOf, fileActivityOf, folderOf, folderColorOf,
    TITLE_SHOWN, TITLE_RESTING, ZOOMED, modelName, hairlineWidth, zoomLineWidth, glowStroke
  };
  if (inNode) module.exports = api; else root.MonitorEngine = api;
})(typeof window === 'undefined' ? globalThis : window);
