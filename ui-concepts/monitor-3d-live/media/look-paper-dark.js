/* Wyarden 3D monitor: the "Paper dark" look. The landing page turned over, as its dark colour scheme draws it:
 * a brown-black ground, cream ink, hairline rules in the ink, a Palatino serif and a very large title of
 * medium weight, set tight. No accent colour at all.
 *
 * Source: this repository, public/index.html (lines 19-22: in the dark scheme the ground is #1a1916, the text
 * #f3f0e8 and the rules #f3f0e8; line 16: the serif stack; lines 30-34: the title, weight 500, -0.03em).
 * Changed, as in `paper` (whose shapes it shares):
 * - The page is flat, so it has no shapes. The shapes are plain solids of the look's own, drawn as an
 *   engraving is: thin lines in the one ink, a hatched top on the cube, ruled lines on a sheet. The classes are
 *   told apart by shape alone (an obelisk, a small pyramid, a hatched cube, a drum, a ruled sheet, a globe, a
 *   pennant, a pile of sheets). It claims neither of the monitor's two rules.
 * - The page has no second text colour. The quiet text is the cream ink at 62% on the ground (#a19e98).
 * - Every state mark, the clash arc, the focus ring and a pressed button are the ink: the page has no accent.
 * - The title is 20 px, the most the monitor's bar holds (4.6rem on the page). The page's title "Wyarden" and
 *   its hairline rule head the star chart at 40 px (the space's scenery); on the floors, a still backdrop.
 * The shapes are written out here rather than read from `paper`, so this file does not depend on the order
 * the looks are loaded in.
 *
 * Its relatives: `paper` is the same page, light; `signal-house` has colour and dark panels beside a paper stage.
 *
 * The look has a space of its own (LOOKS.md, "Spaces"): the Star chart. You stand at the centre of a dark dome and
 * never move. Each session is a constellation in its own patch of sky, chosen by its column: the agent the brightest
 * star at the heart, its subagents a crown above, its tools two arms and its files, addresses and context the legs,
 * joined by faint figure lines. The MCP servers hang in an arc at the top of the chart. A drag looks round and the
 * wheel widens or narrows the view (a lens). A place comes from the node's address alone, so nothing moves on an event.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  const GROUND = '#1a1916', INK = '#f3f0e8', QUIET = '#a19e98';    // index.html lines 20-21; QUIET: see above
  const SERIF = "Palatino, 'Palatino Linotype', 'Iowan Old Style', Georgia, serif";   // index.html line 16

  /** Parallel strokes across the top of a box `w` by `d` at height `y`: an engraver's hatching. */
  function hatch(w, d, y, count) {
    const out = [];
    for (let i = 1; i <= count; i++) {
      const t = -w / 2 + (w * i) / (count + 1);
      out.push(S.path([[t, y, -d / 2], [t, y, d / 2]]));
    }
    return out;
  }

  const look = {
    id: 'paper-dark',
    name: 'Star Chart',
    themeName: 'Paper dark',                // its palette, as a theme any look can wear (themes.js)
    themes: ['orbital', 'event-horizon'], // with its own, the three themes it offers first
    theme: 'dark',
    // One ink for five classes: told apart by shape only, like an engraving.
    claims: {},
    font: SERIF,
    lineWidth: .8,
    glow: false,
    caption: text => text,             // the page sets its words as written: no capitals added
    palette: {
      bg: GROUND, panel: GROUND, line: INK, ink: INK, caption: INK, muted: QUIET, accent: INK,
      cls: { agent: INK, subagent: INK, tool: INK, resource: INK, mcp: INK },
      state: { needs: INK, failed: INK, working: INK, unclear: INK, idle: INK, done: INK },
      clash: INK,
      // Ink lines on the dark ground: next to no tint, and the ground hides what stands behind a shape.
      fill: .04, solid: .92, floorFill: 0, floorLine: .5, post: .18, captionBack: 0, captionHalo: .9
    },
    page: {
      ui: SERIF, headFont: SERIF,
      titleFont: SERIF, titleStyle: 'normal', titleWeight: '500', titleSize: '20px', titleSpacing: '-0.03em',
      titleCase: 'none', titleColor: INK,
      labelSpacing: '0px', labelCase: 'none', radius: '0px'
    },
    /** The page's header: its title, very large and tight, over one hairline rule in the ink, above the back of what
        is framed. In the star chart the plate draws its own head (scenery), so the backdrop draws nothing there. */
    backdrop(scene) {
      if (scene.anchors && scene.anchors.plate) return [];
      const { min, max } = scene.bounds, pal = this.palette;        // a theme's palette: the title in its ink, the rule in its line
      const x0 = min[0] - 40, x1 = max[0] + 40, z = max[2] + 30, y = max[1] + 45;
      return [
        { text: 'Wyarden', at: [x0, y + 10, z], color: pal.ink, alpha: 1, size: 40, align: 'left' },
        { lines: [[[x0, y, z], [x1, y, z]]], color: pal.line, alpha: .9, width: .7 }
      ];
    },
    mesh(key) {
      switch (key) {
        // An obelisk on its plinth.
        case 'agent': return S.merge(S.box(22, 4, 22), S.prism(4, 10, 40, 4, Math.PI / 4), S.pyramid(4, 10, 9, 44, Math.PI / 4));
        // A small pyramid.
        case 'subagent': return S.pyramid(4, 14, 20, 0, Math.PI / 4);
        // A cube with a hatched top.
        case 'tool': return S.merge(S.box(22, 22, 22), ...hatch(22, 22, 22, 4));
        // A drum: ten-sided, with its lid's rim.
        case 'mcp': return S.merge(S.prism(10, 17, 15), S.ring(11, 10, 'xz', 15));
        // A ruled sheet, as the page's own lines.
        case 'resource.file': return S.merge(S.box(22, 2, 28), S.path([[-7, 2, -9], [7, 2, -9]]), S.path([[-7, 2, -4], [7, 2, -4]]), S.path([[-7, 2, 1], [7, 2, 1]]), S.path([[-7, 2, 6], [2, 2, 6]]));
        // A globe: two meridians, the equator and one parallel.
        case 'resource.url': return S.merge(S.ring(11, 16, 'xy', 11), S.ring(11, 16, 'zy', 11), S.ring(11, 16, 'xz', 11), S.ring(8, 12, 'xz', 18.5));
        // A pennant laid flat, with a ruled line inside.
        case 'resource.context': return S.merge(S.prism(3, 14, 3, 0, -Math.PI / 2), S.path([[-4, 3, -6], [-4, 3, 6]]));
        // A pile of sheets.
        case 'stack': return S.merge(S.box(22, 1.5, 28), S.box(22, 1.5, 28, 4.5), S.box(22, 1.5, 28, 9), S.box(22, 1.5, 28, 13.5));
      }
      throw new Error('Paper dark look: no mesh for "' + key + '"');
    }
  };

  /* ---------- the space: a star chart, seen from the centre of its dome ----------
   * Chart units: one unit is one world unit along the dome at radius R. A chart point (X, Y) is longitude X / R and
   * latitude Y / R in the chart's own frame, which is tilted TILT up from the horizon; the eye stands at the origin.
   * Every place is worked out from the node's address (column, floor, slot), Separate and Isolate, and nothing else.
   */
  const R = 3000, TILT = .60, LEAN = .36, PU = 440, PV = 610, SPREAD = 1.4, DEG = Math.PI / 180;
  const MID = [-.5, .5, -1.5, 1.5, -2.5, 2.5];                 // a patch's centre across, by col % 6: the middle outward
  const CT = Math.cos(TILT), ST = Math.sin(TILT), CL = Math.cos(LEAN), SL = Math.sin(LEAN);
  /* The figure: where each slot of a patch stands (u east, v north), mirrored in an odd column. Slot 8 is the "+N" pile. */
  const FIGURE = {
    agent: [[-36, 112], [40, 120], [-112, 136], [114, 146], [0, 0], [-140, 214], [-66, 236], [10, 252], [86, 232]],
    tool: [[-72, 16], [74, 8], [-140, 44], [144, 36], [-106, -52], [110, -60], [-180, -24], [184, -30], [-176, 104]],
    resource: [[-38, -120], [40, -128], [-114, -140], [118, -150], [-74, -214], [4, -206], [82, -228], [-150, -232], [158, -252]]
  };
  /* Each slot's parent in the figure, on the same floor; 'a' is the agent (agent floor, slot 4). */
  const PARENT = {
    agent: { 0: 'a', 1: 'a', 2: 0, 3: 1, 5: 2, 6: 0, 7: 1, 8: 3 },
    tool: { 0: 'a', 1: 'a', 2: 0, 3: 1, 4: 0, 5: 1, 6: 4, 7: 5, 8: 2 },
    resource: { 0: 'a', 1: 'a', 2: 0, 3: 1, 4: 0, 5: 1, 6: 3, 7: 4, 8: 6 }
  };
  const BX = [-42, 42, -126, 126, -210, 210, -294, 294];         // the servers' arc, from the middle outward

  const rot = v => [v[0], v[1] * CT + v[2] * ST, -v[1] * ST + v[2] * CT];       // the chart's tilt
  const add = (p, v, k) => [p[0] + v[0] * k, p[1] + v[1] * k, p[2] + v[2] * k];
  const world = (X, Y) => { const a = X / R, b = Y / R; return rot([Math.sin(a) * Math.cos(b) * R, Math.sin(b) * R, Math.cos(a) * Math.cos(b) * R]); };
  /** At a chart point: east (screen-right when facing it), north (toward the chart's pole), and a mesh's up and forward,
      leaning LEAN toward the eye so a shape is seen from a little above its own ground, as on the floors. */
  function frameAt(X, Y) {
    const a = X / R, b = Y / R, sa = Math.sin(a), ca = Math.cos(a), sb = Math.sin(b), cb = Math.cos(b);
    const right = rot([ca, 0, -sa]), t = rot([-sa * sb, cb, -ca * sb]), n = rot([-sa * cb, -sb, -ca * cb]);
    return { right, t, up: [0, 1, 2].map(i => CL * t[i] + SL * n[i]), forward: [0, 1, 2].map(i => SL * t[i] - CL * n[i]) };
  }
  const patchCentre = (col, SEP) => [SEP * MID[col % 6] * PU, SEP * -PV * Math.floor(col / 6)];
  const sigma = col => (col % 2 === 1 ? -1 : 1);
  /** A node's chart point: in its patch's figure, or on the servers' arc shifted by (IX, IY) while a patch is isolated. */
  function chartOf(n, SEP, IX, IY) {
    if (n.col < 0) {
      if (n.slot >= 0 && n.slot < 8) { const x = BX[n.slot]; return [SEP * (x + IX), SEP * (370 - x * x / 2400 + IY)]; }
      return [SEP * IX, SEP * (440 + IY)];
    }
    const uv = (FIGURE[n.floor] || FIGURE.resource)[n.slot] || [0, -280], c = patchCentre(n.col, SEP);
    return [c[0] + SEP * sigma(n.col) * uv[0], c[1] + SEP * uv[1]];
  }
  function sideOf(n) {
    if (n.cls === 'agent') return 0;
    if (n.col < 0) return n.slot >= 0 && n.slot < 8 ? Math.sign(BX[n.slot]) : 0;
    const uv = (FIGURE[n.floor] || FIGURE.resource)[n.slot] || [0, 0], u = sigma(n.col) * uv[0];
    return u < -20 ? -1 : u > 20 ? 1 : 0;
  }
  /** What the view frames, in chart units: every column that stands (col 0 when none), or one patch with the arc above it. */
  function rectOf(cols, SEP, isolated) {
    if (isolated != null) { const c = patchCentre(isolated, SEP); return [c[0] - 322 * SEP, c[0] + 322 * SEP, c[1] - 310 * SEP, c[1] + 470 * SEP]; }
    let x0 = -322, x1 = 322, row = 0;
    for (const col of cols.length ? cols : [0]) { x0 = Math.min(x0, MID[col % 6] * PU - 220); x1 = Math.max(x1, MID[col % 6] * PU + 220); row = Math.max(row, Math.floor(col / 6)); }
    return [SEP * x0, SEP * x1, SEP * (-PV * row - 370), SEP * 590];
  }
  const aimAt = p => { const d = Math.hypot(p[0], p[1], p[2]); return { yaw: Math.atan2(p[0], p[2]), pitch: -Math.asin(p[1] / d) }; };
  const quad = (A, B, C, n) => { const out = []; for (let i = 0; i <= n; i++) { const t = i / n; out.push([0, 1, 2].map(j => (1 - t) * (1 - t) * A[j] + 2 * t * (1 - t) * C[j] + t * t * B[j])); } return out; };
  const halton = (i, base) => { let f = 1, r = 0; while (i > 0) { f /= base; r += f * (i % base); i = Math.floor(i / base); } return r; };
  /** A curve in chart units, sampled: f(s) gives [X, Y] for s from 0 to 1. */
  const chartLine = (f, steps) => { const out = []; for (let i = 0; i <= steps; i++) { const p = f(i / steps); out.push(world(p[0], p[1])); } return out; };
  /* The coordinate net and the horizon never change: worked out once. */
  const NET = [];
  for (let j = -9; j <= 9; j++) NET.push(chartLine(s => [j * 5 * DEG * R, (-35 + 60 * s) * DEG * R], 6));
  for (let i = -7; i <= 5; i++) NET.push(chartLine(s => [(-45 + 90 * s) * DEG * R, i * 5 * DEG * R], 18));
  const SKY = [E.spaceKit.circle([0, 0, 0], R, 72), [[-60, R, 0], [60, R, 0]], [[0, R, -60], [0, R, 60]]];
  const FIELD = [];
  for (let i = 1; i <= 120; i++) FIELD.push([(-45 + 90 * halton(i, 2)) * DEG * R, (-35 + 60 * halton(i, 3)) * DEG * R]);
  const nameOf = n => {
    const space = typeof n.space === 'string' ? n.space.trim() : '';
    if (space) return space;
    const ws = typeof n.ws === 'string' ? n.ws.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : '';
    return ws || String(n.kind || 'session');
  };

  look.space = {
    id: 'star-chart',
    words: {
      isolate: { label: 'Constellation', title: 'The selected star’s constellation alone, with the MCP servers brought above it' },
      separate: { label: 'Spread stars', title: 'Every constellation and the servers’ arc stand 1.4 times farther apart' },
      help: 'Drag to look round; the wheel, plus and minus widen or narrow the view, and you never move. Shift with an arrow ' +
        'key turns your head a step. Left and Right go through one class, constellation by constellation; Up and Down go ' +
        'from the agents and subagents to the MCP servers, the tools and the files. Selecting a star turns your head to it. ' +
        'Page Up and Page Down step through everything, Home and End go to the ends. Enter shows the constellation alone, ' +
        'Escape comes back. F fits the sky, R resets the view.'
    },
    camera: {
      start: { yaw: 0, pitch: -.6367 },     // the chart's centre; layout.view aims at what stands
      turn: 'free', tilt: [-1.40, .20],      // all the way round; from 11 degrees below the horizon to 80 up
      drag: 'look', altDrag: 'look',         // the eye stays: a drag turns your head
      wheel: 'widen', lens: [.30, 6],        // the wheel is a lens
      zoom: [0, 0],                          // the eye stands at the dome's centre
      select: 'focus'                        // the owner's selection turns the head to the star
    },
    layout({ model, selected, isolated, separated, heightOf, palette }) {
      // A theme's palette: the plate's lines and stars in its line, its words in its ink, the servers' name in its quiet text.
      const LINE = palette.line, INK = palette.ink, QUIET = palette.muted;
      const SEP = separated ? SPREAD : 1, iso = isolated != null;
      const IX = iso ? MID[isolated % 6] * PU : 0, IY = iso ? -PV * Math.floor(isolated / 6) : 0;
      const places = new Map(), chart = new Map(), mid = new Map(), slotOf = new Map(), agents = [], cols = new Set(), standing = new Set();
      for (const n of model.nodes.values()) {
        if (n.folded) continue;
        if (n.col >= 0) standing.add(n.col);
        if (iso && n.col !== isolated && n.col >= 0) continue;
        const [X, Y] = chartOf(n, SEP, IX, IY), f = frameAt(X, Y), at = world(X, Y);
        places.set(n.id, { at, up: f.up, forward: f.forward, side: sideOf(n) });
        chart.set(n.id, [X, Y]);
        mid.set(n.id, add(at, f.up, heightOf(n.id) / 2));
        if (n.col >= 0) { cols.add(n.col); slotOf.set(n.col + ':' + n.floor + ':' + n.slot, n.id); }
        if (n.cls === 'agent') agents.push(n);
      }
      // The frame: aim at the middle of the chart rectangle, and fit its corners and edge middles by the lens.
      const all = rectOf([...standing], SEP, null), rect = iso ? rectOf([], SEP, isolated) : all;
      const [x0, x1, y0, y1] = rect, xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
      const fit = [[x0, y0], [xm, y0], [x1, y0], [x0, ym], [x1, ym], [x0, y1], [xm, y1], [x1, y1]].map(p => world(p[0], p[1]));
      const centre = world(xm, ym), aim = aimAt(centre);

      // Scenery, in the order drawn: the net, the horizon and zenith, the borders, the figures, the rays, the arc, the head.
      const borders = [], figure = [], rays = [], field = [], names = [];
      const patches = [...cols].map(col => { const c = patchCentre(col, SEP); return [c[0] - 220 * SEP, c[0] + 220 * SEP, c[1] - 310 * SEP, c[1] + 300 * SEP]; });
      for (const [px0, px1, py0, py1] of patches) {
        borders.push(chartLine(s => [px0 + (px1 - px0) * s, py1], 4), chartLine(s => [px1, py1 + (py0 - py1) * s], 3),
          chartLine(s => [px1 + (px0 - px1) * s, py0], 4), chartLine(s => [px0, py0 + (py1 - py0) * s], 3));
      }
      // Each star but the agent is joined to its nearest standing ancestor in the figure (the parent table is a tree).
      for (const id of places.keys()) {
        const n = model.nodes.get(id), parents = PARENT[n.floor];
        if (n.col < 0 || n.cls === 'agent' || !parents) continue;
        let slot = n.slot, to;
        while (!to) {
          slot = parents[slot];
          if (slot === undefined) break;
          to = slotOf.get(n.col + ':' + (slot === 'a' ? 'agent:4' : n.floor + ':' + slot));
          if (slot === 'a') break;
        }
        if (to) figure.push([mid.get(id), mid.get(to)]);
      }
      for (const n of agents) {
        const [X, Y] = chart.get(n.id), f = frameAt(X, Y), m = mid.get(n.id);
        for (let k = 0; k < 8; k++) {
          const a = k * Math.PI / 4, long = k % 2 === 0, r0 = long ? 30 : 28, r1 = long ? 46 : 38;
          const d = [0, 1, 2].map(i => Math.cos(a) * f.t[i] + Math.sin(a) * f.right[i]);
          rays.push([add(m, d, r0), add(m, d, r1)]);
        }
        const c = patchCentre(n.col, SEP);
        names.push({ text: nameOf(n), at: world(c[0], c[1] - 296 * SEP), color: INK, alpha: .85, size: 11, align: 'center' });
      }
      const arc = chartLine(s => { const x = -322 + 644 * s; return [SEP * (x + IX), SEP * (370 - x * x / 2400 + IY)]; }, 12);
      const head = [SEP * 470, SEP * 580], band = [SEP * (-340 + IX), SEP * (340 + IX), SEP * (320 + IY), SEP * (470 + IY)];
      const inside = (p, r) => p[0] >= r[0] && p[0] <= r[1] && p[1] >= r[2] && p[1] <= r[3];
      for (const p of FIELD) {
        if (patches.some(r => inside(p, r)) || inside(p, band) || inside(p, [all[0] - 20, all[1] + 20, head[0], head[1]])) continue;
        field.push(world(p[0], p[1]));
      }
      const scenery = [
        { lines: NET, color: LINE, alpha: .10, width: .5 },
        { lines: SKY, color: LINE, alpha: .45, width: .7 },
        { lines: borders, color: LINE, alpha: .35, width: .6, dash: [3, 4] },
        { lines: figure, color: LINE, alpha: .30, width: .6 },
        { lines: rays, color: LINE, alpha: .85, width: .9 },
        { lines: [arc], color: LINE, alpha: .40, width: .6, dash: [2, 5] },
        { lines: [chartLine(s => [all[0] + (all[1] - all[0]) * s, SEP * 480], 8)], color: LINE, alpha: .90, width: .7 },
        { dots: field, color: LINE, alpha: .30, size: .6 },
        { text: 'Wyarden', at: world(all[0], SEP * 492), color: INK, alpha: 1, size: 40, align: 'left' },
        { text: 'MCP servers', at: world(SEP * (-340 + IX), SEP * (342 + IY)), color: QUIET, alpha: .9, size: 11, align: 'right' },
        ...names
      ].filter(item => !(item.lines && !item.lines.length) && !(item.dots && !item.dots.length));
      const chosen = selected && mid.get(selected);
      return {
        places, scenery, fit, box: E.spaceKit.box(fit), center: centre,
        anchors: { plate: world(all[0], SEP * 492) },
        lit: agents.map(n => n.id),
        view: { target: [0, 0, 0], distance: 0, yaw: aim.yaw, pitch: aim.pitch },
        focus: chosen ? aimAt(chosen) : undefined,
        route(item, a, b) {
          if (item.kind !== 'mcp' && item.kind !== 'clash') return null;      // a tool call and a touch: the straight chord
          const A = chart.get(a.id), B = chart.get(b.id);
          if (!A || !B) return null;
          const Xm = (A[0] + B[0]) / 2;
          if (item.kind === 'mcp') return quad(a.middle, b.port || b.middle, world(Xm, Math.max(A[1], B[1]) + 100 * SEP), 15);   // up to its server
          return quad(a.middle, b.middle, world(Xm, Math.min(A[1], B[1]) - 100 * SEP), 14);                                     // a clash dips below
        }
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
