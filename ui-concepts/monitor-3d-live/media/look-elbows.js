/* Wyarden 3D monitor: the Elbow Room look. A wall of console panels: flat blocks on a blue black, a frame of bands
 * and elbows whose corners are cut at 45 degrees, lettering in condensed capitals.
 *
 * Each session is one panel. Its agent is the block in the panel's bottom left corner, where the side column meets
 * the band along the foot; its subagents are the blocks up that column. Its tools stand in a grid over the band,
 * three wide, and its files, addresses and context in a grid nine wide; both grow upward, as a level meter does. A
 * band with an elbow closes the panel over its tallest grid. The MCP servers are a row of dials on a rail under the
 * first row of panels, and a call to one runs down the gap beside its panel and along a lane to its dial.
 *
 * The panels are in twelve fixed sites, three to a row, the first row lowest. A row is as tall as its tallest panel,
 * so a session that starts or ends moves no other, and only a grid that outgrows its row lifts the rows above it.
 *
 * Its palette is the Elbow Room theme (themes.js lists it; chrome-elbows.css dresses the page in it). The frame here is
 * scenery, which the engine draws faintly: what is bright in the scene is always a node.
 *
 * Its shapes keep one rule, as the page's dress does: where a frame turns or a block ends, the corner is cut straight
 * at 45 degrees, never rounded.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  /* The system's own condensed faces: no font file can load. */
  const FONT = "'Bahnschrift', 'DIN Condensed', 'Roboto Condensed', 'Arial Narrow', 'Liberation Sans Narrow', sans-serif";

  /* ---------- shapes: an outline in x and y, given a little depth ---------- */

  const round = v => Math.round(v * 100) / 100;
  /** Points on a circle round (cx, cy), from one angle to another in degrees, both ends included: with few steps, a polygon. */
  function arc(cx, cy, r, from, to, steps) {
    const out = [];
    for (let i = 0; i <= steps; i++) { const a = (from + (to - from) * i / steps) * Math.PI / 180; out.push([round(cx + Math.cos(a) * r), round(cy + Math.sin(a) * r)]); }
    return out;
  }
  /** An outline as a slab `depth` thick: the outline at the front and at the back, joined at four of its corners. */
  function slab(outline, depth) {
    const n = outline.length, z = depth / 2, vertices = [], lines = [], step = Math.max(1, Math.floor(n / 4));
    for (const side of [-z, z]) for (const [x, y] of outline) vertices.push([x, y, side]);
    for (let i = 0; i < n; i++) lines.push([i, (i + 1) % n], [n + i, n + (i + 1) % n]);
    for (let i = 0; i < n; i += step) lines.push([i, n + i]);
    return { vertices, lines };
  }
  const bar = y => S.polygon([[-18, y, 0], [18, y, 0], [18, y + 6, 0], [-18, y + 6, 0]]);

  const look = {
    id: 'elbows',
    name: 'Elbow Room',
    themeName: 'Elbow Room',
    themes: ['nexus', 'battle-neon'],
    theme: 'dark',
    chrome: 'elbows',                    // its theme dresses the page too: chrome-elbows.css (themes.js, CHROMES)
    claims: { classes: true, providers: true },
    font: FONT,
    lineWidth: 1,
    glow: false,
    caption: text => text.toUpperCase(),
    captionSize: 11,
    palette: {
      bg: '#0a0e14', panel: '#0a0e14', line: '#4a6878', ink: '#f2f7f8', caption: '#d6e4e8', muted: '#6f9fb8', accent: '#3ee6c8',
      // The classes keep the hues they have in NEXUS, in this palette's shades: an agent sky blue, a subagent
      // cornflower, a tool mint, a resource violet, an MCP server amber.
      cls: { agent: '#8fd3f4', subagent: '#8aa2ff', tool: '#7fe0b0', resource: '#b7a4f5', mcp: '#f2c46b' },
      // One colour for each provider, as the owner named them and as every other theme has them: Claude orange,
      // Codex blue, Antigravity purple, Grok green, and Gemini CLI teal. Each is a full shade, well away from the pastel
      // class that shares its hue, so among agents the colour still says whose.
      provider: { claude: '#ff8800', codex: '#5599ff', antigravity: '#bb66ff', grok: '#44dd66', gemini: '#33cccc' },
      floor: { agent: '#5f7f8f' },          // a quiet slate, so that no provider's colour runs into it
      state: { needs: '#ffff66', failed: '#ff4455', working: '#ffffff', unclear: '#b4c6cf', idle: '#7f9aa8', done: '#6c7f89' },
      clash: '#ff4455',
      captionNode: true,
      // The frame's own blocks, on the page and in any look's scenery: steel, sand, cobalt, frost, coral, brass, sky, deep slate.
      decor: ['#6f9fb8', '#c9b98f', '#5a88d0', '#d6e4e8', '#e0715c', '#d9b45a', '#9dd3e6', '#26404a'],
      fill: .92, solid: .95, floorFill: 0, floorLine: .4, post: .3, captionBack: 0, captionHalo: .8
    },
    page: { titleFont: FONT, headFont: FONT, labelFont: FONT, titleCase: 'uppercase', titleWeight: '600', titleColor: '#3ee6c8', radius: '2px' },
    mesh(key) {
      switch (key) {
        // The corner block of a panel: square but for its outer corner, which is cut off wide.
        case 'agent': return slab([[31, 0], [31, 34], [-31, 34], [-31, 20], [-11, 0]], 8);
        // A block of the side column.
        case 'subagent': return slab([[-31, 0], [31, 0], [31, 26], [-31, 26]], 8);
        // A button: its top left and bottom right corners cut.
        case 'tool': return slab([[-18, 0], [12, 0], [18, 6], [18, 20], [-12, 20], [-18, 14]], 6);
        // A dial, seen from its face: an octagon. The space turns it to the viewer, and its ports stand round it.
        case 'mcp': return S.prism(8, 15, 6, 0, Math.PI / 8);
        // A sheet with one corner cut, an octagonal button, and a tab cut to a point at one end. Small: a resource grows with use.
        case 'resource.file': return slab([[-9, 0], [9, 0], [9, 17], [3, 24], [-9, 24]], 4);
        case 'resource.url': return slab(arc(0, 9, 9, 22.5, 337.5, 7), 4);
        case 'resource.context': return slab([[9, 0], [9, 18], [-3, 18], [-9, 12], [-9, 6], [-3, 0]], 4);
        case 'stack': return S.merge(bar(0), bar(10), bar(20));
      }
      throw new Error('Elbow Room look: no mesh for "' + key + '"');
    }
  };

  /* ---------- the space: a wall of panels ---------- */

  const PY = 42;                 // row to row. The engine continues a full cell in rows 42 apart, so a grid goes on unbroken.
  const SIDE = 62;               // the side column: as wide as an agent's and a subagent's block
  const PER_ROW = 3;             // panels to a row
  const BAND = 16;               // the band along a panel's foot
  const CAP = 12;                // the band that closes a panel
  const MIN_ROWS = 3;            // a panel is never lower than three rows of its grids
  const PITCH_DIAL = 70;         // dial to dial: a dial's ports reach 28 from its middle
  const DIAL_Y = -190;           // the dials' middles, under the first row of panels
  const BUS_Y = -96;             // the lane a call to a server runs along, between the panels and the dials
  const TOWARD = [0, 0, -1], SKY = [0, 1, 0];

  /** The row of the side column an agent floor's slot stands in: the agent (slot 4) at the foot, then the others in order. */
  const sideRow = slot => (slot === 4 ? 0 : slot < 4 ? slot + 1 : slot);

  /** A panel's measures across: the tools' three columns and the resources' nine, and the gaps. Wider while Separate is on. */
  function metrics(separated) {
    const s = separated ? 1.5 : 1, pt = 40 * s, pf = 28 * s, g1 = 24 * s, g2 = 20 * s, files = SIDE + g1 + 3 * pt + g2;
    return { pt, pf, tools: SIDE + g1, files, width: files + 9 * pf, gapX: 76 * s, gapY: 100 };
  }
  const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  /** How far a band's cut end reaches along its edges: three quarters of its height. */
  const cutOf = (y0, y1) => (y1 - y0) * 3 / 4;
  /** A block from x0 to x1 whose right end is cut: its bottom right corner, at 45 degrees. */
  const capped = (x0, y0, x1, y1) => { const c = cutOf(y0, y1); return [[x0, y0], [x1 - c, y0], [x1, y0 + c], [x1, y1], [x0, y1]]; };

  look.space = {
    id: 'elbows',
    words: {
      isolate: { label: 'One panel', title: 'The selected session\'s panel alone, over the MCP servers' },
      separate: { label: 'Wide panels', title: 'More room between the columns of every panel' },
      help: 'Each session is a panel. Its agent is the block in the bottom left corner, its subagents stand up the side column, ' +
        'and its tools and files stand in two grids that grow upward. The MCP servers are the dials under the panels. ' +
        'Left and Right walk along a row, Up and Down between the agents, the tools and the files. Page Up and Page Down step through everything, ' +
        'Home and End jump to the ends, Escape clears the selection or leaves One panel, Enter shows one panel, Ctrl+Enter opens a file or address. ' +
        'Plus and minus zoom. F frames every panel, R returns to the start.'
    },
    camera: {
      start: { yaw: 0, pitch: 0 }, turn: [-0.7, 0.7], tilt: [-0.5, 0.7],
      drag: 'pan', altDrag: 'turn', wheel: 'zoom', zoom: [240, 24000], flat: true, select: 'none'
    },
    layout(input) {
      const { model, selected, isolated, separated, palette: pal } = input;
      const m = metrics(separated), one = isolated != null;
      const shown = n => !n.folded && (!one || n.col === isolated || n.col === -1);
      const slotsOf = (col, floor) => { const cell = model.cells.get(col + '|' + floor); return cell && Array.isArray(cell.slots) ? cell.slots.length : 0; };

      // The panels there are, and how many rows each needs: its standing nodes', and those of a cell the engine continues.
      const panels = new Map(), servers = [];
      for (const n of model.nodes.values()) {
        if (!shown(n)) continue;
        if (n.col < 0) { servers.push(n); continue; }
        let p = panels.get(n.col);
        if (!p) {
          p = { col: n.col, agent: null, name: '', rows: MIN_ROWS, counts: { agent: 0, tool: 0, resource: 0 }, maxRow: { agent: 0, tool: 0, resource: 0 } };
          panels.set(n.col, p);
        }
        if (n.cls === 'agent') { p.agent = n; p.name = typeof n.space === 'string' ? n.space.trim() : ''; }
        const row = n.floor === 'agent' ? sideRow(n.slot) : n.floor === 'tool' ? Math.floor(n.slot / 3) + 1 : 1;
        if (n.floor in p.counts) {
          p.counts[n.floor]++;
          p.maxRow[n.floor] = Math.max(p.maxRow[n.floor], row);
        }
        p.rows = Math.max(p.rows, row);
      }
      for (const p of panels.values()) {
        for (const floor of ['agent', 'tool', 'resource']) {
          const more = Math.max(0, slotsOf(p.col, floor) - 9);
          if (!more) continue;
          const anchors = Math.max(1, p.counts[floor]);
          const baseRow = p.maxRow[floor] || (floor === 'resource' ? 1 : floor === 'tool' ? 3 : 8);
          p.rows = Math.max(p.rows, baseRow + Math.ceil(more / anchors));
        }
      }
      // Its site: three to a row, the first row lowest. A row is as tall as its tallest panel, and never lower than an empty one.
      const topOf = rows => PY * (rows + 1) + 6 + CAP, heights = [];
      for (const p of panels.values()) {
        p.site = one ? 0 : p.col % 12; p.row = Math.floor(p.site / PER_ROW);
        heights[p.row] = Math.max(heights[p.row] || 0, topOf(p.rows));
      }
      const base = [0];
      for (let r = 0; r < heights.length; r++) base.push(base[r] + Math.max(heights[r] || 0, topOf(MIN_ROWS)) + m.gapY);
      for (const p of panels.values()) { p.x0 = (p.site % PER_ROW) * (m.width + m.gapX); p.y0 = base[p.row]; p.top = p.y0 + topOf(p.rows); }

      const places = new Map(), pts = [];
      for (const n of model.nodes.values()) {
        if (!shown(n) || n.col < 0) continue;
        const p = panels.get(n.col);
        let at, side = 0;
        if (n.floor === 'agent') { at = [p.x0 + SIDE / 2, p.y0 + PY * sideRow(n.slot), 0]; side = n.cls === 'agent' ? 0 : -1; }
        else if (n.floor === 'tool') at = [p.x0 + m.tools + (n.slot % 3 + .5) * m.pt, p.y0 + PY * (Math.floor(n.slot / 3) + 1), 0];
        else at = [p.x0 + m.files + (n.slot + .5) * m.pf, p.y0 + PY, 0];
        places.set(n.id, { at, side });
        pts.push(at);
      }
      // The servers: dials in a row, turned to the viewer so that their ports stand round them. A pile of them stands as a pile does.
      const dialX = slot => SIDE + 34 + slot * PITCH_DIAL;
      for (const n of servers) {
        const x = dialX(n.slot);
        if (n.cls === 'stack') places.set(n.id, { at: [x, DIAL_Y - 13, 0], side: 0 });
        else places.set(n.id, { at: [x, DIAL_Y, 0], up: TOWARD, forward: SKY, side: 0 });
        pts.push([x, DIAL_Y, 0]);
      }

      /* The frame. Every colour is the palette's: its scenery colours, a class's, a provider's. */
      const C = { steel: E.decor(pal, 0), sand: E.decor(pal, 1), cobalt: E.decor(pal, 2), frost: E.decor(pal, 3) };
      const fills = new Map(), strokes = new Map(), words = [], labels = [];
      const flat = (points, dx, dy) => points.map(q => [q[0] + dx, q[1] + dy, 0]);
      const fill = (color, points, dx, dy) => { if (!fills.has(color)) fills.set(color, []); fills.get(color).push(flat(points, dx, dy)); };
      const stroke = (color, points, dx, dy) => { if (!strokes.has(color)) strokes.set(color, []); strokes.get(color).push(flat(points, dx, dy)); };
      const right = m.width, split = m.files - (m.files - m.tools - 3 * m.pt) / 2;          // where the tools' part of a band ends and the resources' begins
      for (const p of panels.values()) {
        const own = p.agent ? (pal.provider && pal.provider[p.agent.kind]) || pal.cls.agent : pal.cls.agent;
        const yb = topOf(p.rows) - CAP, yt = yb + CAP, x = p.x0, y = p.y0;
        // Along the foot, from the agent's block: a short block in the agent's own colour with the corner's inner cut, then one under each grid.
        fill(own, [[SIDE + 4, 0], [SIDE + 22, 0], [SIDE + 22, BAND], [SIDE + 14, BAND], [SIDE + 4, BAND + 10]], x, y);
        fill(C.frost, rect(SIDE + 26, 0, split - 2, BAND), x, y);
        fill(C.sand, capped(split + 2, 0, right, BAND), x, y);
        stroke(C.frost, [[SIDE + 26, BAND], [split - 2, BAND]], x, y);
        stroke(C.sand, [[split + 2, BAND], [right, BAND]], x, y);
        // The side column over the agent's block, up to the elbow.
        fill(C.steel, rect(0, 38, SIDE, yb - 34), x, y);
        // The elbow, its outer corner cut wide and its inner corner cut short, and the band that closes the panel.
        fill(C.frost, [[0, yb - 30], [0, yt - 22], [22, yt], [96, yt], [96, yb], [SIDE + 10, yb], [SIDE, yb - 10], [SIDE, yb - 30]], x, y);
        fill(C.steel, rect(100, yb, split - 2, yt), x, y);
        fill(C.cobalt, capped(split + 2, yb, right, yt), x, y);
        stroke(C.frost, [[SIDE, yb - 30], [SIDE, yb - 10], [SIDE + 10, yb], [96, yb]], x, y);
        stroke(C.steel, [[100, yb], [split - 2, yb]], x, y);
        stroke(C.cobalt, [[split + 2, yb], [right - cutOf(yb, yt), yb]], x, y);
        // Its words, read when the view is near: the session's place, each grid's name, and the agent's calls so far.
        if (p.name) labels.push({ label: p.name, at: [x + 100, y + yt + 18, 0], end: [x + right - 70, y + yt + 18, 0] });
        labels.push({ label: 'TOOLS', kind: 'title', at: [x + m.tools + 4, y + yb - 2, 0], color: C.frost });
        labels.push({ label: 'RESOURCES', kind: 'title', at: [x + m.files + 4, y + yb - 2, 0], color: C.sand });
        if (p.agent) words.push({ text: String(p.col + 1).padStart(2, '0') + '-' + String(Math.min(9999, p.agent.calls || 0)).padStart(4, '0'), at: [x + right, y + yt + 6, 0], color: C.frost, alpha: 1, size: 12, align: 'right' });
      }
      // The servers' rail: an elbow at its left, its corners cut as a panel's are, and the rail under the dials.
      const railLeft = dialX(0) - 44, railRight = dialX(8) + 44, r0 = DIAL_Y - 56, r1 = r0 + CAP, xl = railLeft - 100, arm = railLeft - 4, head = DIAL_Y + 30;
      if (servers.length) {
        fill(pal.cls.mcp, [[xl, head], [xl, r0 + 22], [xl + 22, r0], [arm, r0], [arm, r1], [xl + 62, r1], [xl + 52, r1 + 10], [xl + 52, head]], 0, 0);
        fill(C.steel, capped(railLeft, r0, railRight, r1), 0, 0);
        stroke(pal.cls.mcp, [[xl + 52, head], [xl + 52, r1 + 10], [xl + 62, r1], [arm, r1]], 0, 0);
        stroke(C.steel, [[railLeft, r1], [railRight, r1]], 0, 0);
        labels.push({ label: 'MCP SERVERS', kind: 'title', at: [railLeft + 4, r0 - 2, 0], color: pal.cls.mcp });
      }
      const scenery = [];
      for (const [color, polygons] of fills) scenery.push({ fill: polygons, color, alpha: .35 });
      for (const [color, lines] of strokes) scenery.push({ lines, color, alpha: .95, width: 2 });
      scenery.push(...words, ...labels);

      // What is framed: every panel with the room under it for its agent's caption, and the servers' rail.
      const corners = [];
      for (const p of panels.values()) corners.push([p.x0 - 30, p.y0 - 70, -20], [p.x0 + m.width + 30, p.top + 40, 20]);
      if (servers.length) corners.push([xl - 30, r0 - 40, -20], [railRight + 30, DIAL_Y + 40, 20]);
      const out = {
        places, scenery,
        box: corners.length ? E.spaceKit.box(corners, 0) : { min: [-60, -90, -20], max: [m.width + 60, topOf(MIN_ROWS) + 40, 20] },
        /* A call to a server runs square: out of the side column to the left, down the gap beside its panel, along the
           lane over the dials, and to its port from the side the port is on. Every other call is the engine's straight
           line, as it is for a node of a cell the engine continues. */
        route(item, a, b) {
          if (item.kind !== 'mcp' || !a.node || !b.node || !a.middle || !b.middle) return null;
          const near = a.node.col >= 0 && b.node.col < 0 ? a : b.node.col >= 0 && a.node.col < 0 ? b : null, far = near === a ? b : a;
          const p = near && panels.get(near.node.col);
          if (!p || near.node.floor !== 'agent') return null;
          const P = near.middle, gutter = p.x0 - m.gapX / 2, D = far.port || far.middle;
          const beside = far.middle[0] + (D[0] < far.middle[0] ? -36 : 36);
          const down = D[1] >= far.middle[1] ? [[D[0], BUS_Y, 0], D] : [[beside, BUS_Y, 0], [beside, D[1], 0], D];
          const points = [P, [gutter, P[1], 0], [gutter, BUS_Y, 0], ...down].filter((q, i, all) => !i || q[0] !== all[i - 1][0] || q[1] !== all[i - 1][1]);
          return near === a ? points : points.reverse();
        }
      };
      if (selected && places.has(selected)) {
        const col = model.nodes.get(selected).col, lit = [];
        for (const id of places.keys()) if (model.nodes.get(id).col === col) lit.push(id);
        out.lit = lit.slice(0, 200);
      }
      return out;
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
