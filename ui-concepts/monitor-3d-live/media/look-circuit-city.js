/* Wyarden 3D monitor: the "Circuit City" look. Navy blueprint, cyan wireframe towers, amber blocks.
 *
 * Adapted from Entridir (the Entridir repository, GPL v3), commit 63197c31,
 * nexus-3d/ui-concepts/nexus-worlds-29d4d1/modes-city-orbit.js (worlds.city: palette, environment, shape)
 * and worlds.css (:root and the .city rules); picture docs/monitor-3d/img/before/city.png.
 * Kept: the palette's hex values; the tower with a line at every floor and a mast; the plain block; the
 * braced panel; the cube with a skirt; the blueprint street grid with a line every fourth street brighter,
 * the twin ring road and the district outlines with their labels, and the low skyline at the back, in the
 * source's own colours; its strengths too, except the minor streets (.16, not .11), the skyline (.2, not
 * .11 to .16) and the lines' width (.6 to .8, not .55 to .7), stronger to show at this scale; Consolas captions in capitals; a light, wide-spaced capital title.
 * Changed: the five classes take the nearest type's shape (agent a tall tower, subagent a short one, tool a
 * block, MCP server the braced "upstream" panel, resource the small blocks of tasks and accounts), scaled to
 * a slot; colours are the picture's (cyan for agents and resources, amber for the rest) and never a state's.
 * Left out: the road traffic and every other thing that moves, the downtown rings, and the viewport's scan
 * lines. Kept since the contract's second round: the viewport's radial glow (palette.ground), each node's
 * label in its own colour (palette.captionNode), and the panels' small labels in the page's Consolas under
 * Segoe UI headings (page.labelFont).
 *
 * A look is palette, meshes and lettering, and this one carries a space: "Street map" (below, and LOOKS.md,
 * "Spaces"). Each session is a block on one of twelve fixed lots round a central square, its lot fixed by
 * its column, so a block never moves; a class has its own street-side of the block, a slot its own shop; the
 * MCP servers stand on a plaza in the square. Districts are workspaces, fenced and named on the ground, not
 * the columns; the original's skybridges come back as the clash between two sessions. The view is a map
 * with no perspective, seen from a corner and turned a quarter at a time. The still backdrop is the city's
 * streets: the blueprint grid, the twin ring road, the street centre lines and a low skyline on all sides.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  // The source's palette (modes-city-orbit.js, worlds.city.palette), as it gives it.
  const C = { bg: '#050913', panel: '#081725', text: '#d6f5fa', muted: '#7d9cab', primary: '#58e6ff', secondary: '#fead55', alert: '#ff5478' };
  // worlds.css: --line is the primary at 19% over the panel; here worked out as a flat colour.
  const LINE = '#173e4f';

  /** The source's tower(): a box standing on y = 0, a ring of lines at every floor, a mast on top. */
  function tower(w, h, d, step, mast) {
    const parts = [S.box(w, h, d)], x = w / 2, z = d / 2;
    for (let y = step; y < h - 1; y += step) parts.push(S.path([[-x, y, -z], [x, y, -z], [x, y, z], [-x, y, z]], true));
    if (mast) parts.push(S.path([[0, h, 0], [0, h + mast, 0]]));
    return S.merge(...parts);
  }

  const look = {
    id: 'circuit-city',
    name: 'Circuit City',
    themeName: 'Circuit City',                // its palette, as a theme any look can wear (themes.js)
    themes: ['battle-neon', 'skyline'], // with its own, the three themes it offers first
    theme: 'dark',
    // Faithful to the original, which draws every node in one of two colours: it claims neither rule.
    claims: {},
    font: "Consolas, 'Liberation Mono', monospace",
    lineWidth: 1,                                   // the source strokes every edge 1 px wide
    glow: true,                                     // ... with a 3 px shadow in the node's colour
    caption: text => text.toUpperCase(),
    captionSize: 10,
    palette: {
      bg: C.bg, panel: C.panel, line: LINE, ink: C.text, caption: C.text, muted: C.muted, accent: C.primary,
      // Agents are the cyan towers and the accounts and small boxes cyan; subagents, tasks, worktrees and the
      // upstream panel are amber in the picture. A resource is cyan, after the accounts and small cyan boxes,
      // though its file and context shapes come from the task and the context, which the source draws amber.
      // The tool takes amber (the source's tool is cyan) and the MCP server amber (the source's "remote" is
      // cyan; the picture shows it amber because it is waiting): each after the picture's small blocks.
      cls: { agent: C.primary, subagent: C.secondary, tool: C.secondary, mcp: C.secondary, resource: C.primary },
      // The source's own: amber for "waiting", its alert for "blocked", its text and quiet text for the rest.
      state: { needs: C.secondary, failed: C.alert, working: C.text, unclear: C.muted, idle: C.muted, done: C.muted },
      clash: C.alert,
      // worlds.css .city .viewport: radial-gradient(ellipse at 50% 75%, #103143, var(--bg) 75%).
      ground: { shape: 'round', at: [.5, .75], stops: [[0, '#103143'], [.75, C.bg]] },
      // The source's engine.js line 75: a node's label is in the node's own colour (the selected one in the text colour).
      captionNode: true,
      // The streets' own colours, most used first: the kerbs, fences and district outlines; the blueprint grid, the
      // lanes and the empty shops' dots; the lettering on the ground; the twin ring road. The space and the backdrop
      // read them from the palette they are handed, so a theme recolours the streets too.
      decor: ['#40c4da', '#2f7d9c', '#5a9bac', '#54c8e1'],
      fill: .06, solid: .6, floorFill: .03, floorLine: .4, post: .35, captionBack: 0, captionHalo: .85
    },
    page: {
      ui: "Consolas, 'Liberation Mono', monospace",
      headFont: "'Segoe UI', Arial, sans-serif",
      labelFont: "Consolas, 'Liberation Mono', monospace",   // worlds.css .panel-label: the body's --mono, 7px, spaced 1.3px
      titleFont: "'Segoe UI', Arial, sans-serif", titleStyle: 'normal', titleWeight: '300', titleSize: '20px',
      titleSpacing: '3px', titleCase: 'uppercase', titleColor: C.text,
      labelSpacing: '1.3px', labelCase: 'uppercase', radius: '3px'
    },
    /** Towers for agents, braced panels for servers, blocks for the rest: the source's shape() scaled to a slot. */
    mesh(key) {
      switch (key) {
        case 'agent': return tower(29, 64, 32, 15, 16);                    // source: tower(29, 110, 32), mast 19
        case 'subagent': return tower(19, 42, 19, 14, 10);                 // source: tower(19, 58, 19)
        case 'tool': return S.box(25, 18, 26);                             // source: the plain block
        case 'mcp': return S.merge(S.box(40, 46, 8), S.path([[-20, 0, -4], [20, 46, 4]]), S.path([[20, 0, -4], [-20, 46, 4]]));   // source: "remote", a braced panel
        case 'resource.file': return S.box(16, 15, 24);                    // source: a task's long block
        case 'resource.url': return S.merge(S.box(14, 14, 14), S.path([[-12, 7, -12], [12, 7, -12], [12, 7, 12], [-12, 7, 12]], true));   // source: an account, a cube with a skirt
        case 'resource.context': return tower(16, 28, 22, 10, 0);          // source: a context's short tower
        case 'stack': return S.merge(S.box(26, 3, 18), S.box(26, 3, 18, 6), S.box(26, 3, 18, 12), S.path([[-13, 0, -9], [13, 15, -9]]));
      }
      throw new Error('Circuit City look: no mesh for "' + key + '"');
    },
    /** The city's still streets, sized from the space's corner anchor; on a scene without it (the floors' scene,
        or a space that was refused), the blueprint under the floors. The same every time. */
    backdrop(scene) {
      const corner = scene.anchors && scene.anchors.corner;
      return corner && Number.isFinite(corner[0]) && corner[0] > 0 ? streetsBackdrop(corner[0] / 2, this.palette) : floorsBackdrop(scene, this.palette);
    }
  };

  const rect = (ax, az, bx, bz, h) => [[ax, h, az], [bx, h, az], [bx, h, bz], [ax, h, bz], [ax, h, az]];

  /** The blueprint under the floors: a street grid, a twin ring road, an outline and a label round each
      column's district, and a low skyline at the back. Built from where the floors are, in the colours of `pal`. */
  function floorsBackdrop(scene, pal) {
    const { min, max } = scene.bounds, y = -4, step = 50, major = 200, margin = 160;
    const KERB = E.decor(pal, 0), PLAN = E.decor(pal, 1), PLATE = E.decor(pal, 2), ROAD = E.decor(pal, 3);
    const x0 = Math.floor((min[0] - margin) / step) * step, x1 = Math.ceil((max[0] + margin) / step) * step;
    const z0 = Math.floor((min[2] - margin) / step) * step, z1 = Math.ceil((max[2] + margin) / step) * step;
    const minor = [], strong = [];
    for (let x = x0; x <= x1; x += step) (x % major === 0 ? strong : minor).push([[x, y, z0], [x, y, z1]]);
    for (let z = z0; z <= z1; z += step) (z % major === 0 ? strong : minor).push([[x0, y, z], [x1, y, z]]);
    const items = [
      { lines: minor, color: PLAN, alpha: .16, width: .6 },
      { lines: strong, color: PLAN, alpha: .34, width: .6 },
      { lines: [rect(min[0] - 70, min[2] - 70, max[0] + 70, max[2] + 70, -2)], color: ROAD, alpha: .4, width: .8 },
      { lines: [rect(min[0] - 86, min[2] - 86, max[0] + 86, max[2] + 86, -2)], color: ROAD, alpha: .15, width: .8 }
    ];
    const districts = [];
    let n = 0;
    for (const col of scene.columns || []) {
      const h = col.half * 1.18;
      // Numbered by the column's own index, as the list's "Column N" is: a gap or an isolated column keeps its number.
      const number = Number.isInteger(col.col) && col.col >= 0 ? col.col + 1 : ++n;
      districts.push(rect(col.x - h, col.z - h, col.x + h, col.z + h, -1));
      if (!col.dock) items.push({ text: 'DISTRICT ' + String(number).padStart(2, '0'), at: [col.x + h, -1, col.z - h - 16], color: PLATE, alpha: .7, size: 8, align: 'right' });
    }
    if (districts.length) items.push({ lines: districts, color: KERB, alpha: .36, width: .8 });
    // The low skyline at the back: outlined blocks of varied height, as in the source.
    const sky = [], back = max[2] + 140, count = Math.max(8, Math.round((x1 - x0) / 80));
    for (let i = 0; i < count; i++) {
      const x = x0 + 40 + i * (x1 - x0 - 80) / Math.max(1, count - 1), height = 20 + (i * 19) % 51 * 1.6, w = 15, d = 18;
      sky.push(rect(x - w, back - d, x + w, back + d, height), [[x - w, y, back - d], [x - w, height, back - d]], [[x + w, y, back + d], [x + w, height, back + d]], [[x + w, y, back - d], [x + w, height, back - d]]);
    }
    items.push({ lines: sky, color: PLAN, alpha: .2, width: .6 });
    return items;
  }

  /* ---------- the space: a street map ----------
   * The city is a 4 x 4 grid of square lots with streets between them; the four middle lots are one central square.
   * The twelve lots round it are the twelve column addresses: column c always takes lot LOTS[c], so a session's block
   * never moves while it lives. A lot "faces" the square: its front street is the one toward it. Inside a block a
   * place is local (u, v): u along the front street (-210..210), v from the front kerb (0) to the back kerb (420).
   * The agent's tower stands mid-block with its subagents in two rows beside it, the tools in one shop-row on the
   * front street, the resources in two staggered rows on the back lots. The MCP servers stand on a 3 x 3 plaza in the
   * middle of the square. "Wide streets" widens every street (W 100 to 240): the lots move out, nothing in a lot or on
   * the plaza moves. A place is worked out from a node's address and from Separate and Isolate alone.
   */
  const LOT = 420, HALF = LOT / 2, DOCK = -1, STACK = 8;
  // [i, j] of the grid (i along +x, j along +z; j = 0 is the front, nearest the starting view) and the way to the square.
  const LOTS = [[0, 0, 'z+'], [1, 0, 'z+'], [2, 0, 'z+'], [3, 0, 'z+'], [0, 1, 'x+'], [3, 1, 'x-'], [0, 2, 'x+'], [3, 2, 'x-'],
    [0, 3, 'z-'], [1, 3, 'z-'], [2, 3, 'z-'], [3, 3, 'z-']];
  const SUB_K = [0, 1, 2, 3, 5, 6, 7, 8];          // a subagent's slot, as its place in the two rows beside the tower
  const Y_TRACE = 3, Y_BRIDGE = 130;
  const sign = v => (v > 0 ? 1 : v < 0 ? -1 : 0);
  const sumOf = text => { let n = 0; for (let i = 0; i < text.length; i++) n += text.charCodeAt(i); return n; };
  const lenOf = (p, q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);

  /** Street width, pitch and the square's half-size, for Separate off or on. */
  const metrics = separated => { const W = separated ? 240 : 100, P = LOT + W; return { W, P, SQ: P - W / 2 }; };
  /** Column c's lot at pitch P: its grid cell, centre and facing, and w(u, v): local to world [x, z]. */
  function lotOf(c, P) {
    const [i, j, face] = LOTS[c], cx = (i - 1.5) * P, cz = (j - 1.5) * P;
    const w = (u, v) => {
      const d = v - HALF;
      return face === 'z+' ? [cx + u, cz - d] : face === 'z-' ? [cx - u, cz + d] : face === 'x+' ? [cx - d, cz - u] : [cx + d, cz + u];
    };
    return { c, i, j, cx, cz, face, w };
  }
  /** A node's local place in its block, [u, v], by its class (a pile by what it holds) and its slot. */
  function localOf(cls, s) {
    if (cls === 'agent') return [0, HALF];
    if (cls === 'subagent') { const k = Math.max(0, SUB_K.indexOf(s)); return [k % 2 ? 64 : -64, 150 + 40 * Math.floor(k / 2)]; }
    if (cls === 'tool') return [(s - 3.5) * 42, 50];
    if (s <= 4) return [(s - 2) * 80, 330];          // a resource: the inner row, then the outer row, staggered
    return [(s - 6.5) * 80, 384];
  }
  const plazaOf = s => [(s % 3 - 1) * 160, (Math.floor(s / 3) - 1) * 160];
  /** A block's 27 places, for the dots that show an empty shop. */
  const PLACES = [[0, HALF]];
  for (const s of SUB_K) PLACES.push(localOf('subagent', s));
  for (let s = 0; s <= STACK; s++) PLACES.push(localOf('tool', s), localOf('resource', s));

  look.space = {
    id: 'streets',
    words: {
      isolate: { label: 'One block', title: "The selected session's block alone, with the MCP servers on the square" },
      separate: { label: 'Wide streets', title: 'Wider streets: every block moves out from the square; nothing inside a block moves' },
      help: "Arrow keys move the selection: Left and Right along one class across the sessions, Up and Down through a " +
        "session's classes. Page Up and Page Down step through everything, Home and End jump to the ends, Escape clears " +
        "the selection, Enter shows the selected session's block alone, Ctrl+Enter opens the selected file or address. " +
        "A drag pans the map; Shift-drag, right-drag or Shift with Left or Right turns it a quarter; Shift with Up or " +
        "Down pans; the wheel or plus and minus zoom. F frames everything, R goes back to the first corner. The list " +
        "next to the scene holds the same items as text."
    },
    // A map with no perspective, seen from the front-right corner (true isometric), turned only a quarter at a time.
    camera: {
      start: { yaw: -Math.PI / 4, pitch: Math.atan(Math.SQRT1_2) },
      turn: 'quarter', tilt: 'locked', drag: 'ground', altDrag: 'turn', wheel: 'zoom', zoom: [260, 14000], flat: true, select: 'none'
    },

    layout(input) {
      const { model, selected, isolated, separated, palette } = input, { W, P, SQ } = metrics(separated);
      const KERB = E.decor(palette, 0), PLAN = E.decor(palette, 1), PLATE = E.decor(palette, 2);      // the theme's (palette.decor)
      const shown = n => isolated == null || n.col === isolated || n.col === DOCK;
      const lots = LOTS.map((_, c) => lotOf(c, P));
      // A lot is drawn used when a session holds its column and "One block" does not hide it.
      const drawnUsed = c => model.columns[c] != null && (isolated == null || c === isolated);
      const places = new Map(), local = new Map();
      const box = { min: [Infinity, 0, Infinity], max: [-Infinity, 90, -Infinity] };
      const grow = (x, z, r) => {
        box.min[0] = Math.min(box.min[0], x - r); box.max[0] = Math.max(box.max[0], x + r);
        box.min[2] = Math.min(box.min[2], z - r); box.max[2] = Math.max(box.max[2], z + r);
      };
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n)) continue;
        if (n.col === DOCK) {
          const [x, z] = plazaOf(n.slot);
          places.set(n.id, { at: [x, 0, z] }); local.set(n.id, { dock: true, x, z }); grow(x, z, 40);
          continue;
        }
        const lot = lots[n.col];
        if (!lot) continue;
        const cls = n.cls === 'stack' ? n.of : n.cls, [u, v] = localOf(cls, n.slot), [x, z] = lot.w(u, v);
        places.set(n.id, { at: [x, 0, z] }); local.set(n.id, { lot, cls, u, v }); grow(x, z, 31);
      }
      if (!places.size) { box.min[0] = box.min[2] = -SQ; box.max[0] = box.max[2] = SQ; }

      // What the selection lights: its lot's kerb, or the plaza's paving for a server.
      const chosen = selected ? local.get(model.visibleId(selected)) : null;
      const litLot = chosen && chosen.lot ? chosen.lot.c : null, litPlaza = !!(chosen && chosen.dock);

      // The workspaces: one district for each trimmed agent.space; a session with none is a district of its own.
      const spaceOf = new Map();
      for (const s of model.sessions.values()) {
        if (s.col == null || s.col < 0 || model.columns[s.col] !== s.key) continue;
        const agent = model.nodes.get(s.agentId);
        spaceOf.set(s.col, agent && typeof agent.space === 'string' ? agent.space.trim() : '');
      }
      const districts = new Map();
      for (let c = 0; c < LOTS.length; c++) {
        if (!drawnUsed(c)) continue;
        const name = spaceOf.get(c) || '', key = name ? 'w:' + name : 'c:' + c;
        if (!districts.has(key)) districts.set(key, { name, cols: [] });
        districts.get(key).cols.push(c);
      }

      const G = -1, kerb = (lot, inset) => rect(lot.cx - HALF + inset, lot.cz - HALF + inset, lot.cx + HALF - inset, lot.cz + HALF - inset, G);
      const at = (lot, u, v, y) => { const [x, z] = lot.w(u, v); return [x, y, z]; };
      const vacant = [], used = [], lit = [], lanes = [], fences = [], avenues = [], dots = [], texts = [];
      for (const lot of lots) {
        const c = lot.c;
        if (c === litLot) lit.push(kerb(lot, 0)); else (drawnUsed(c) ? used : vacant).push(kerb(lot, 0));
        if (!drawnUsed(c)) continue;
        const lane = (p, q) => lanes.push([at(lot, p[0], p[1], G), at(lot, q[0], q[1], G)]);
        lane([-196, 100], [196, 100]); lane([-196, 300], [196, 300]); lane([0, 0], [0, 194]);
        lane([-32, 100], [-32, 270]); lane([32, 100], [32, 270]); lane([-196, 100], [-196, 300]); lane([196, 100], [196, 300]);
        fences.push(kerb(lot, 14));
        for (const [u, v] of PLACES) dots.push(at(lot, u, v, 0));
        texts.push({ text: 'LOT ' + String(c + 1).padStart(2, '0'), at: at(lot, 196, 412, G), color: PLATE, alpha: .5, size: 8, align: 'right' });
      }
      for (let s = 0; s <= STACK; s++) { const [x, z] = plazaOf(s); dots.push([x, 0, z]); }

      // Districts: two lots of one workspace that are neighbours are joined across the street by two lines between
      // their fences; any other two, in column order, by a dashed avenue round the square, the shorter way.
      const H = P - 30, RING = 8 * H, F = HALF - 14;
      const corners = [[-H, -H], [H, -H], [H, H], [-H, H]];            // by increasing angle, from -3/4 pi
      const sideOf = { 'z+': 0, 'x-': 1, 'z-': 2, 'x+': 3 };
      const tOf = (side, x, z) => (side === 0 ? x + H : side === 1 ? 3 * H + z : side === 2 ? 5 * H - x : 7 * H - z);
      const clampH = v => Math.max(-H, Math.min(H, v));
      const entry = lot => {
        const front = lot.w(0, 0), side = sideOf[lot.face];
        const onLine = side === 0 ? [front[0], -H] : side === 1 ? [H, front[1]] : side === 2 ? [front[0], H] : [-H, front[1]];
        const onRing = side % 2 ? [onLine[0], clampH(onLine[1])] : [clampH(onLine[0]), onLine[1]];
        return { front, onLine, onRing, t: tOf(side, onRing[0], onRing[1]) };
      };
      const mod = v => ((v % RING) + RING) % RING;
      const avenue = (A, B) => {
        const a = entry(A), b = entry(B), ahead = mod(b.t - a.t), up = ahead <= RING - ahead, span = up ? ahead : RING - ahead;
        const turns = [];
        for (let k = 0; k < 4; k++) {
          const d = up ? mod(2 * H * k - a.t) : mod(a.t - 2 * H * k);
          if (d > 1e-6 && d < span - 1e-6) turns.push([d, corners[k]]);
        }
        turns.sort((p, q) => p[0] - q[0]);
        const out = [];
        for (const p of [a.front, a.onLine, a.onRing, ...turns.map(t => t[1]), b.onRing, b.onLine, b.front]) {
          const last = out[out.length - 1];
          if (!last || Math.abs(last[0] - p[0]) > 1e-6 || Math.abs(last[2] - p[1]) > 1e-6) out.push([p[0], G, p[1]]);
        }
        return out;
      };
      for (const d of districts.values()) {
        for (let k = 0; k < d.cols.length; k++) for (let m = k + 1; m < d.cols.length; m++) {
          const A = lots[d.cols[k]], B = lots[d.cols[m]];
          if (Math.abs(A.i - B.i) + Math.abs(A.j - B.j) !== 1) continue;
          if (A.j === B.j) { const x0 = Math.min(A.cx, B.cx) + F, x1 = Math.max(A.cx, B.cx) - F; for (const e of [-F, F]) fences.push([[x0, G, A.cz + e], [x1, G, A.cz + e]]); }
          else { const z0 = Math.min(A.cz, B.cz) + F, z1 = Math.max(A.cz, B.cz) - F; for (const e of [-F, F]) fences.push([[A.cx + e, G, z0], [A.cx + e, G, z1]]); }
        }
        if (isolated == null) for (let k = 1; k < d.cols.length; k++) {
          const A = lots[d.cols[k - 1]], B = lots[d.cols[k]];
          if (Math.abs(A.i - B.i) + Math.abs(A.j - B.j) !== 1) avenues.push(avenue(A, B));
        }
        const name = d.name ? d.name.toUpperCase() : 'UNNAMED';
        texts.push({ text: name.length > 24 ? name.slice(0, 24) + '...' : name, at: at(lots[d.cols[0]], -196, 412, G), color: PLATE, alpha: .7, size: 8, align: 'left' });
      }

      const plaza = [rect(-240, -240, 240, 240, G), [[-80, G, -240], [-80, G, 240]], [[80, G, -240], [80, G, 240]], [[-240, G, -80], [240, G, -80]], [[-240, G, 80], [240, G, 80]]];
      const scenery = [];
      const push = item => { if ((item.lines || item.dots).length) scenery.push(item); };
      push({ lines: vacant, color: KERB, alpha: .12, width: .8 });
      push({ lines: used, color: KERB, alpha: .36, width: .8 });
      push({ lines: lit, color: KERB, alpha: .9, width: .8 });
      push({ lines: [rect(-SQ, -SQ, SQ, SQ, G)], color: KERB, alpha: .36, width: .8 });
      push({ lines: plaza, color: KERB, alpha: litPlaza ? .6 : .2, width: .8 });
      push({ lines: lanes, color: PLAN, alpha: .1, width: .6 });
      push({ lines: fences, color: KERB, alpha: .5, width: .8 });
      push({ lines: avenues, color: KERB, alpha: .45, width: 1.2, dash: [10, 8] });
      push({ dots, color: PLAN, alpha: .35, size: 1.2 });
      scenery.push({ text: 'MCP SQUARE', at: [0, G, -SQ + 24], color: PLATE, alpha: .7, size: 8, align: 'center' }, ...texts);

      // "One block" turns the map to the quarter that puts the block in front, with the square behind it.
      const lone = isolated != null && lots[isolated] ? lots[isolated] : null;
      const g = (lot, u, v) => { const [x, z] = lot.w(u, v); return [x, Y_TRACE, z]; };
      // From a caller in its block, down its own lanes, to the junction of the drive and the first lane.
      const outOf = A => {
        if (A.cls === 'agent') return [g(A.lot, 0, 100)];
        if (A.cls === 'subagent') { const s = sign(A.u) || 1; return [g(A.lot, s * 32, A.v), g(A.lot, s * 32, 100), g(A.lot, 0, 100)]; }
        return null;
      };
      // From the block's gate out on to the front street, along it, and across the square in the lane beside the server.
      const toServer = (lot, S) => {
        const zAxis = lot.face[0] === 'z', exit = lot.w(0, -W / 2), bExit = zAxis ? exit[0] : exit[1], aExit = zAxis ? exit[1] : exit[0];
        const bs = zAxis ? S.x : S.z, as = zAxis ? S.z : S.x, laneAt = bs - 80 * (sign(bs - bExit) || 1);
        const pt = (bv, av) => (zAxis ? [bv, Y_TRACE, av] : [av, Y_TRACE, bv]);
        return [g(lot, 0, 0), pt(bExit, aExit), pt(laneAt, aExit), pt(laneAt, as)];
      };
      // From the first lane round the side lane to the lane in front of the resources, and up to the resource's place.
      const toResource = (lot, from, R) => {
        const s = sign(R.u) || sign(from) || -1;
        return [g(lot, s * 196, 100), g(lot, s * 196, 300), g(lot, R.u, 300)];
      };

      return {
        places, box, scenery,
        anchors: { corner: [2 * P, 0, 2 * P] },
        view: lone ? { yaw: Math.atan2(-sign(lone.cx), -sign(lone.cz)) } : undefined,
        // A call is a trace on the ground that turns only at right angles: down the block's lanes, out of its gate, along
        // the streets. Parallel calls are kept apart by a small offset taken from the call's id; a clash is a skybridge.
        route(item, a, b) {
          const A = local.get(a.id), B = local.get(b.id);
          if (!A || !B) return null;
          if (item.kind === 'clash') {
            const pa = a.middle, pb = b.middle;
            return bridge([pa, [pa[0], Y_BRIDGE, pa[2]], [pb[0], Y_BRIDGE, pa[2]], [pb[0], Y_BRIDGE, pb[2]], pb]);
          }
          let call = typeof item.call === 'string' ? item.call : null;
          if (call == null) { try { const parts = JSON.parse(item.id); if (Array.isArray(parts) && typeof parts[1] === 'string') call = parts[1]; } catch (e) { call = null; } }
          const o = 3 * (sumOf(call == null ? String(item.id) : call) % 4 - 1.5);
          let mid = null, end = b.middle;
          if (item.kind === 'tool' && A.lot && A.lot === B.lot && B.cls === 'tool') {
            const out = outOf(A);
            if (!out) return null;
            mid = (A.cls === 'agent' ? out : out.slice(0, 2)).concat([g(B.lot, B.u, 100)]);
          } else if (item.kind === 'mcp' && A.lot && B.dock) {
            const out = outOf(A);
            if (!out) return null;
            const street = toServer(A.lot, B), rise = street[street.length - 1];
            end = b.port || b.middle;
            mid = out.concat(street, [[rise[0], end[1], rise[2]]]);
          } else if (item.kind === 'touch' && B.lot && B.cls === 'resource') {
            if (A.lot && A.lot === B.lot && A.cls === 'tool') mid = [g(A.lot, A.u, 100)].concat(toResource(B.lot, A.u, B));
            else if (A.dock) mid = toServer(B.lot, A).reverse().concat([g(B.lot, 0, 100)], toResource(B.lot, 0, B));
            else return null;
          } else return null;
          return [a.middle.slice()].concat(mid.map(p => [p[0] + o, p[1], p[2] + o]), [end.slice()]);
        }
      };
    }
  };

  /** A skybridge with its "!" at half its length: the half-length point is made a corner, and the shorter side is padded
      with the middle of its longest leg until that corner is the one the engine marks, index floor((n - 1) / 2). */
  function bridge(points) {
    let total = 0;
    for (let i = 1; i < points.length; i++) total += lenOf(points[i - 1], points[i]);
    const pts = [];
    let walked = 0, h = -1;
    for (let i = 0; i < points.length; i++) {
      pts.push(points[i].slice());
      if (i === points.length - 1) break;
      const p = points[i], q = points[i + 1], l = lenOf(p, q);
      if (h < 0 && l > 0 && walked + l >= total / 2) {
        const t = (total / 2 - walked) / l;
        if (t <= 1e-9) h = pts.length - 1;
        else if (t >= 1 - 1e-9) h = pts.length;
        else { pts.push([0, 1, 2].map(k => p[k] + (q[k] - p[k]) * t)); h = pts.length - 1; }
      }
      walked += l;
    }
    if (h < 0) return { points: pts, weight: 1 };
    const pad = (from, to) => {
      let best = from;
      for (let i = from; i < to; i++) if (lenOf(pts[i], pts[i + 1]) > lenOf(pts[best], pts[best + 1])) best = i;
      pts.splice(best + 1, 0, [0, 1, 2].map(k => (pts[best][k] + pts[best + 1][k]) / 2));
    };
    for (let guard = 0; guard < 16; guard++) {
      const want = Math.floor((pts.length - 1) / 2);
      if (h === want) break;
      if (h < want) { pad(0, h); h++; } else pad(h, pts.length - 1);
    }
    return { points: pts, weight: 1 };
  }

  /** The city's still streets at pitch P: the blueprint grid, the twin ring road, the street centre lines and the low
      skyline on all four sides, outside the ring road, in the colours of `pal`. Nothing in it follows the data. */
  function streetsBackdrop(P, pal) {
    const PLAN = E.decor(pal, 1), ROAD = E.decor(pal, 3);
    const W = P - LOT, R1 = 2 * P + W / 2, E0 = Math.ceil((R1 + 160) / 50) * 50, y = -4, minor = [], strong = [];
    for (let v = -E0; v <= E0; v += 50) {
      const into = v % 200 === 0 ? strong : minor;
      into.push([[v, y, -E0], [v, y, E0]], [[-E0, y, v], [E0, y, v]]);
    }
    const SQ = P - W / 2, dashes = [];
    for (let k = -2; k <= 2; k++) {
      const c = k * P;
      for (let t = -2 * P; t + 24 <= 2 * P + 1e-6; t += 80) {
        if (k === 0 && t + 24 > -SQ && t < SQ) continue;            // no dash inside the square
        dashes.push([[c, -2, t], [c, -2, t + 24]], [[t, -2, c], [t + 24, -2, c]]);
      }
    }
    const sky = [], out = R1 + 16 + 140;
    let i = 0;
    for (const [ax, az] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) for (let m = 0; m < 10; m++, i++) {
      const t = -2 * P + m * (4 * P) / 9, height = 20 + (i * 19) % 51 * 1.6;
      const x = ax ? ax * out : t, z = az ? az * out : t, w = ax ? 18 : 15, d = ax ? 15 : 18;
      sky.push(rect(x - w, z - d, x + w, z + d, height), [[x - w, y, z - d], [x - w, height, z - d]], [[x + w, y, z + d], [x + w, height, z + d]], [[x + w, y, z - d], [x + w, height, z - d]]);
    }
    return [
      { lines: minor, color: PLAN, alpha: .16, width: .6 },
      { lines: strong, color: PLAN, alpha: .34, width: .6 },
      { lines: [rect(-R1, -R1, R1, R1, -2)], color: ROAD, alpha: .4, width: .8 },
      { lines: [rect(-R1 - 16, -R1 - 16, R1 + 16, R1 + 16, -2)], color: ROAD, alpha: .15, width: .8 },
      { lines: dashes, color: PLAN, alpha: .3, width: .6 },
      { lines: sky, color: PLAN, alpha: .2, width: .6 }
    ];
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
