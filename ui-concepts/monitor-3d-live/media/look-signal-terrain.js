/* Wyarden 3D monitor: the "Signal Terrain" look. Entridir's world 06, the system read as a landscape.
 *
 * Adapted from Entridir (the Entridir repository, GPL v3), commit 63197c31,
 * nexus-3d/ui-concepts/nexus-worlds-29d4d1/modes-horizon-terrain.js, world.js and worlds.css;
 * picture docs/monitor-3d/img/before/terrain.png.
 * Taken as they are: the panel, text, muted, primary, secondary and alert colours (modes-horizon-terrain.js line 45), the
 * one beacon mesh for every node (beacon(), line 41), which type takes the primary olive and which the secondary gold (world.js line 16), the height field
 * (height(), line 37) drawn as a wire grid every 45 in its three height colours, its contour lines at -25, 0, 25, 50 and 75,
 * the three region names and the north arrow (environment(), lines 53 to 64), and the page's colours and lettering
 * (worlds.css, the .terrain rules and the base rules).
 * Changed: the original's twelve types are given to the monitor's five classes (agent the tall olive beacon, as its
 * workspace, orchestrator and agent; subagent a short gold beacon; tool a short olive beacon; MCP server a short gold
 * beacon, as its main branch, so the floors go olive, gold, olive, gold; resource a short gold beacon, as its context).
 * The beacon's head is drawn a quarter larger. Each label is in its node's colour (engine.js line 75), and the stage
 * has its own gradient (#133c32 to #07191a). The red rings round blocked nodes are left out: a look is never told a
 * state, and a state is only a mark. The original coloured blocked and waiting nodes red and gold: here those are only
 * the colours of the marks.
 *
 * The look has a space of its own (LOOKS.md, "Spaces"): the terrain. A valley runs east; each session is a ridge off it,
 * north and south in turn by its column, with its agent nearest the valley, its tools behind and its resources at the far
 * end; the MCP servers stand in a row across the pass at the valley's head. A thing stands on the ground at a height that
 * is how much it has been used, 20 for every doubling of its calls or touches, and the ground is drawn through the
 * things, so a busy session is a high ridge. Data moves a thing only up; x and z come from its address alone. The camera
 * stands low behind the pass and looks down the valley; a drag walks the land. The land is the space's scenery, worked
 * out again only when the model, the selection, Isolate or Separate changes; the original's clock is gone.
 * On the floors (a space that was refused) the backdrop is the original's fixed landscape, still, under the lowest floor.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  /** beacon(): a stem, a square of four points round it, and a tip. Lifted by 12 so its foot stands on y = 0. The head
   *  is drawn a quarter larger: at the monitor's distance the original's 7 wide head was a dot. */
  function beacon(h, dx) {
    const q = 1.25, r = 7 * q, x = dx || 0, top = h + 12, ring = top - 10 * q;
    return {
      vertices: [[x, 0, 0], [x, top, 0], [x - r, ring, 0], [x + r, ring, 0], [x, ring, -r], [x, ring, r], [x, top + 9 * q, 0]],
      lines: [[0, 1], [2, 4], [4, 3], [3, 5], [5, 2], [2, 6], [3, 6], [4, 6], [5, 6]]
    };
  }
  /** height(): a mountain, a ridge and a long swell, at time 0. */
  function height(x, z) {
    const mountain = 90 * Math.exp(-((x + 60) ** 2 + (z + 80) ** 2) / 55000), ridge = 55 * Math.exp(-((x - 290) ** 2 + (z + 40) ** 2) / 24000);
    return mountain + ridge + 19 * Math.sin(x * .009 + z * .004) + 12 * Math.cos(z * .013) - 42 + Math.sin(x * .003) * 3;
  }
  // The land's own colours: the height field's low, middle and high ground and its contours. They are palette.decor, and
  // the scenery and the backdrop read them back from the palette they are handed, so a theme recolours the land.
  const LOW = '#4c7c70', MID = '#a6bc7e', HIGH = '#d9bc78', CONTOUR = '#d4c88e';

  const look = {
    id: 'signal-terrain',
    name: 'Signal Terrain',
    themeName: 'Signal Terrain',                // its palette, as a theme any look can wear (themes.js)
    themes: ['paper', 'event-horizon'], // with its own, the three themes it offers first
    theme: 'dark',
    // Neither rule: the original draws every node with the one beacon, in one of two colours.
    claims: {},
    // The original's labels are 8 px Consolas (engine.js); the page's text is --mono.
    font: "Consolas, 'Liberation Mono', monospace",
    lineWidth: 1,                                         // the original's edges: 1 px with a 3 px glow
    glow: true,
    caption: text => text.toUpperCase(),
    page: {
      ui: "Consolas, 'Liberation Mono', monospace",
      // The inspector's heading: .terrain .node-title, 25px Georgia. The small labels stay the page's --mono (.panel-label, .node-type).
      headFont: "Georgia, 'Times New Roman', serif",
      labelFont: "Consolas, 'Liberation Mono', monospace",
      // The world's title: .terrain .world-title h1, italic 42px Georgia, -1px apart, in cream. The bar holds 20 px at most.
      titleFont: "Georgia, 'Times New Roman', serif",
      titleStyle: 'italic',
      titleWeight: '400',
      titleSize: '20px',
      titleSpacing: '-0.5px',
      titleCase: 'none',
      titleColor: '#e3d5a9',
      // The small headings: .panel-label 1.3px, .kicker 1.6px, in capitals.
      labelSpacing: '1.4px',
      labelCase: 'uppercase',
      radius: '3px'
    },
    palette: {
      // Line 45 gives bg, panel, text, muted and primary. Borders: the panels' #344b38 (worlds.css .terrain .directory).
      bg: '#07191a', panel: '#0b2423', line: '#344b38', ink: '#e7dbb8', caption: '#e7dbb8', muted: '#94a58b', accent: '#bacf88',
      // world.js line 16: agent and tool primary, subagent and context secondary; MCP server as the main branch, secondary,
      // so the four floors go olive, gold, olive, gold from the top.
      cls: { agent: '#bacf88', subagent: '#e0b96e', tool: '#bacf88', resource: '#e0b96e', mcp: '#e0b96e' },
      // The marks only. failed: alert; needs: secondary; working: text; unclear: the region names' green (#a3bc89);
      // idle: muted; done: the pressed lens button's border (.terrain .lens-row, #6b7b4d).
      state: { needs: '#e0b96e', failed: '#ff785e', working: '#e7dbb8', unclear: '#a3bc89', idle: '#94a58b', done: '#6b7b4d' },
      clash: '#ff785e',
      // worlds.css .terrain .viewport: radial-gradient(ellipse at 50% 60%, #133c32, #07191a 80%).
      ground: { shape: 'round', at: [.5, .6], stops: [[0, '#133c32'], [.8, '#07191a']] },
      // The land's colours, most used first: the low ground and the plain, the contours, the middle ground and the words
      // on the land, the high ground and the pass's words.
      decor: [LOW, CONTOUR, MID, HIGH, '#a3bc89'],          // the last: the region names' green
      // The original's engine.js line 75: a node's label is in the node's own colour (the selected one in the text colour).
      captionNode: true,
      // Wireframe, as the original drew it. captionHalo: its labels had a shadow of the background (blur 4).
      fill: 0, solid: 0, floorFill: 0, floorLine: .35, post: .3, captionBack: 0, captionHalo: .8
    },
    /** One beacon for every class: tall for the agent (the original's workspace, orchestrator and agent: 42), 25 for the rest. */
    mesh(key) {
      switch (key) {
        case 'agent': return beacon(42);
        case 'subagent':
        case 'tool':
        case 'mcp':
        case 'resource.file':
        case 'resource.url':
        case 'resource.context': return beacon(25);
        case 'stack': return S.merge(beacon(14, -18), beacon(20), beacon(14, 18));
      }
      throw new Error('Signal Terrain look: no mesh for "' + key + '"');
    },
    /** On the terrain (the space names its pass) the land is the space's own scenery, and nothing is drawn here.
        On the floors: the fixed landscape, the height field as a wire grid in three colours, its contours, three
        landform names and a north arrow, still, under the lowest floor and growing with the floors. Its colours come from
        the look it is called on: the land's from decor, the original's gold as the secondary class colour (a subagent's)
        and its region green as decor 4: never a state's colour, which in another theme would make the land say a state. */
    backdrop(scene) {
      if (scene.anchors && scene.anchors.pass) return [];
      const pal = this.palette, LOW = E.decor(pal, 0), CONTOUR = E.decor(pal, 1), MID = E.decor(pal, 2), HIGH = E.decor(pal, 3);
      const GOLD = pal.cls.subagent, GREEN = E.decor(pal, 4);
      const { min, max } = scene.bounds, cx = (min[0] + max[0]) / 2, cz = (min[2] + max[2]) / 2;
      // The source's field is 990 square round a scene some 600 across; here it grows with the floors.
      const k = Math.max(1, (Math.max(max[0] - min[0], max[2] - min[2]) + 400) / 990);
      const base = min[1] - 30 - 80 * k;                    // its highest point (about 80) stays under the lowest floor
      const P = (x, z, y) => [cx + x * k, base + (y == null ? height(x, z) : y) * k, cz + z * k];
      const step = 45, lo = -495, hi = 495, high = [], mid = [], low = [], contours = [];
      for (let x = lo; x < hi; x += step) for (let z = lo; z < hi; z += step) {
        const y = height(x, z), list = y > 35 ? high : y > 0 ? mid : low;
        list.push([P(x, z), P(x + step, z)], [P(x, z), P(x, z + step)]);
      }
      // Contour crossings: where a level cuts a cell's sides, a line across the cell.
      for (const level of [-25, 0, 25, 50, 75]) for (let x = -450; x < 450; x += step) for (let z = -450; z < 450; z += step) {
        const corners = [[x, z], [x + step, z], [x + step, z + step], [x, z + step]], cross = [];
        for (let i = 0; i < 4; i++) {
          const a = corners[i], b = corners[(i + 1) % 4], ha = height(a[0], a[1]), hb = height(b[0], b[1]);
          if ((ha < level && hb >= level) || (hb < level && ha >= level)) { const t = (level - ha) / (hb - ha); cross.push(P(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, level + .3)); }
        }
        if (cross.length === 2) contours.push(cross);
      }
      const name = (text, x, z, lift, color, alpha) => ({ text, at: P(x, z, height(x, z) + lift), color, alpha, size: 10, align: 'center' });
      // The north arrow, moved in from the field's corner (-450, -400) so it stays on the monitor's stage.
      const ax = -400, az = -180, tip = P(ax, az - 25, 0);
      return [
        { lines: low, color: LOW, alpha: .24, width: .65 },
        { lines: mid, color: MID, alpha: .24, width: .65 },
        { lines: high, color: HIGH, alpha: .24, width: .65 },
        { lines: contours, color: CONTOUR, alpha: .28, width: .9 },
        { lines: [[P(ax, az + 25, 0), tip], [P(ax - 8, az - 10, 0), tip, P(ax + 8, az - 10, 0)]], color: GOLD, alpha: .8, width: 1 },
        { text: 'N', at: P(ax, az - 45, 8), color: GOLD, alpha: .8, size: 12, align: 'center' },
        name('CONTEXT RESERVE', -300, -260, 10, GREEN, .75),
        name('DELIVERY RIDGE', 305, 10, 8, GOLD, .7),
        name('CAPABILITY BASIN', -10, 340, 9, GREEN, .7)
      ];
    }
  };

  /* ---------- the space: a valley seen from the hill above its pass ----------
   * A session's ridge (a spur) is chosen by its column: even columns north (+z), odd south, k = floor(col / 2) along the
   * valley, xs = 288 k (+144 south). Inside it a 3 x 9 lattice at 64: the band (agents, tools, resources) and the row
   * count outward from the valley, the lateral is slot % 3. The dock's servers stand across the pass at x = -288.
   * y = 20 R min(12, log2(1 + use)), where use is calls (an agent's is its session's total), touches for a resource, and
   * the folded nodes' sum for a "+N". R is 2.5 under Separate. Isolate brings the one session's ridge to k = 0.
   */
  const G = 64, SPUR = 288, SOUTH = 144, D0 = 96, PASS_X = -288, STEP = 20, LEVELS = 12;
  const BAND = { agent: 0, tool: 1, resource: 2 };
  const CONTOUR_BUDGET = 560, INTERVALS = [1, 2, 3, 4, 6, 12];

  /** How much a node was used. A pile's is the sum over what is folded into it, read from model.cells as it is. */
  function useOf(model, n) {
    if (n.cls === 'stack') {
      const cell = model.cells.get(n.col + '|' + n.floor);
      let sum = 0;
      for (const id of cell ? cell.folded : []) { const f = model.nodes.get(id); if (f && f.cls !== 'stack') sum += useOf(model, f); }
      return sum;
    }
    const u = n.cls === 'resource' ? n.touches : n.calls;
    return Number.isFinite(u) && u > 0 ? u : 0;
  }
  const levelOf = u => Math.min(LEVELS, Math.log2(1 + u));
  const bandColor = (h, R) => (h / R < 20 ? 0 : h / R < 60 ? 1 : 2);

  /** Marching squares on one cell (corners p in order round it, each [x, y, z]) at one level: 0, 1 or 2 segments. */
  function cross(p, level, out) {
    const below = p.map(q => q[1] < level), cut = [];
    for (let e = 0; e < 4; e++) {
      const a = p[e], b = p[(e + 1) % 4];
      if (below[e] === below[(e + 1) % 4]) { cut.push(null); continue; }
      const t = (level - a[1]) / (b[1] - a[1]);
      cut.push([a[0] + (b[0] - a[0]) * t, level + .3, a[2] + (b[2] - a[2]) * t]);
    }
    const hits = cut.filter(Boolean);
    if (hits.length === 2) { out.push(hits); return; }
    if (hits.length !== 4) return;
    // A saddle: the centre (the mean of the corners) says which pair of corners stays joined; the other two are cut off.
    const high = (p[0][1] + p[1][1] + p[2][1] + p[3][1]) / 4 >= level;
    for (let k = 0; k < 4; k++) if (below[k] === high) out.push([cut[(k + 3) % 4], cut[k]]);
  }

  look.space = {
    id: 'terrain',
    words: {
      isolate: { label: 'Survey region', title: 'The selected session’s ridge alone, brought up beside the pass with every MCP server' },
      separate: { label: 'Raise relief', title: 'Every height two and a half times taller; nothing moves sideways' },
      help: 'Arrow keys move the selection: Left and Right across the sessions, Up and Down through a session’s ' +
        'classes and the MCP servers. Page Up and Page Down step through everything, Home and End jump to the ends, ' +
        'Escape clears the selection, Enter surveys the selected session alone, Ctrl+Enter opens the selected file or ' +
        'address. Selecting walks the view to its ridge. A drag walks the land, Shift-drag turns, Shift with an arrow ' +
        'walks a step, the wheel and plus and minus zoom, F frames everything, R goes back to the pass. The list beside ' +
        'the scene holds the same items as text.'
    },
    camera: {
      start: { yaw: 1.40, pitch: 0.85 },       // behind and above the pass, looking east down the valley; north is to the left
      turn: [0.5, 2.3], tilt: [0.2, 0.9],      // across the valley from either shoulder; never from overhead, never level
      drag: 'ground', altDrag: 'turn',         // a drag walks the land; Shift-drag and the right button turn and tilt
      wheel: 'zoom', zoom: [300, 9000],
      select: 'focus'                          // the owner's selection walks the view along the valley to the node's ridge
    },

    layout(input) {
      const { model, selected, isolated, separated, palette, heightOf } = input, R = separated ? 2.5 : 1, one = isolated != null;
      const shown = col => col === -1 || !one || col === isolated;
      const spur = col => { const south = col % 2 !== 0, k = col === isolated ? 0 : Math.floor(col / 2); return { s: south ? -1 : 1, xs: SPUR * k + (south ? SOUTH : 0) }; };
      const heightFor = n => STEP * R * levelOf(useOf(model, n));
      // The land's colours, from the palette handed in (its decor). The original's gold and region green are, as written,
      // two of the marks' colours: the scenery takes the nearest colours of the land itself, so no scenery colour is a state's.
      const LOW = E.decor(palette, 0), CONTOUR = E.decor(palette, 1), MID = E.decor(palette, 2), HIGH = E.decor(palette, 3);
      const GOLD = HIGH, NAME = MID;

      // Places, and each region's lattice of spot heights.
      const places = new Map(), regions = new Map(), dock = new Array(9).fill(null);
      const regionOf = col => {
        let r = regions.get(col);
        if (!r) { const { s, xs } = spur(col); r = { col, s, xs, spots: [], agent: null, top: 0 }; regions.set(col, r); }
        return r;
      };
      for (const [c, key] of model.columns.entries()) if (key != null && shown(c)) regionOf(c);
      let top = -Infinity;
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n.col)) continue;
        const y = heightFor(n);
        let at;
        if (n.col < 0) {
          at = [PASS_X, y, G * (n.slot - 4)];
          if (n.slot >= 0 && n.slot < 9) dock[n.slot] = y;
        } else {
          const r = regionOf(n.col), b = BAND[n.floor] || 0, row = Math.floor(n.slot / 3), l = n.slot % 3 - 1, j = 3 * b + row;
          at = [r.xs + G * l, y, r.s * (D0 + G * j)];
          r.spots.push({ i: l, j, y });
          if (y > r.top) r.top = y;
          if (n.cls === 'agent') r.agent = n;
        }
        places.set(n.id, { at });
        top = Math.max(top, y + heightOf(n.id));
      }
      if (top === -Infinity) top = 50;
      const shownRegions = [...regions.values()].sort((a, b) => a.col - b.col);

      // The drape of a region: V(i, j), i = -2..2 across, j = -1..9 along. An empty lattice spot takes 0.75 of the mean of
      // the things standing round it; the margin is the plain.
      for (const r of shownRegions) {
        const at = new Map();
        for (const p of r.spots) at.set(p.i + ',' + p.j, p.y);
        r.h = [];
        for (let j = -1; j <= 9; j++) {
          const row = [];
          for (let i = -2; i <= 2; i++) {
            let h = 0;
            if (Math.abs(i) <= 1 && j >= 0 && j <= 8) {
              if (at.has(i + ',' + j)) h = at.get(i + ',' + j);
              else {
                let sum = 0, count = 0;
                for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
                  const key = (i + di) + ',' + (j + dj);
                  if ((di || dj) && at.has(key)) { sum += at.get(key); count++; }
                }
                h = count ? .75 * sum / count : 0;
              }
            }
            row.push(h);
          }
          r.h.push(row);
        }
        r.P = (i, j) => [r.xs + G * i, r.h[j + 1][i + 2], r.s * (D0 + G * j)];
      }
      // The pass: rows x = -352, -288, -224; z = 64 i, i = -5..5. The middle row carries the servers' heights.
      const passH = [];
      for (let i = -5; i <= 5; i++) {
        let h = 0;
        if (Math.abs(i) <= 4) {
          const own = dock[i + 4];
          if (own != null) h = own;
          else { const near = [dock[i + 3], dock[i + 5]].filter(v => v != null); h = near.length ? .75 * near.reduce((a, b) => a + b, 0) / near.length : 0; }
        }
        passH.push(h);
      }
      const passP = (row, i) => [PASS_X + G * (row - 1), row === 1 ? passH[i + 5] : 0, G * i];

      // Ground(x, z): bilinear in the drape or pass cell that holds the point, else the plain.
      const bilinear = (grid, u, v) => {
        const i = Math.min(Math.floor(u), grid[0].length - 2), j = Math.min(Math.floor(v), grid.length - 2), fu = u - i, fv = v - j;
        return (grid[j][i] * (1 - fu) + grid[j][i + 1] * fu) * (1 - fv) + (grid[j + 1][i] * (1 - fu) + grid[j + 1][i + 1] * fu) * fv;
      };
      const passGrid = passH.map(h => [0, h, 0]);      // rows by z, columns by x
      const ground = (x, z) => {
        let g = 0;
        for (const r of shownRegions) {
          const u = (x - r.xs) / G + 2, v = (r.s * z - D0) / G + 1;
          if (u >= 0 && u <= 4 && v >= 0 && v <= 10) g = Math.max(g, bilinear(r.h, u, v));
        }
        const u = (x - PASS_X) / G + 1, v = z / G + 5;
        if (u >= 0 && u <= 2 && v >= 0 && v <= 10) g = Math.max(g, bilinear(passGrid, u, v));
        return g;
      };

      // The profiles, in three bands of use; the feet; the contours.
      const bands = [[], [], []], feet = [], litFeet = [], cells = [];
      const seg = (a, b) => bands[bandColor((a[1] + b[1]) / 2, R)].push([a, b]);
      const chosen = selected ? model.nodes.get(selected) : null, chosenPlace = chosen && places.get(chosen.id);
      for (const r of shownRegions) {
        for (let j = 0; j <= 8; j++) for (let i = -2; i < 2; i++) seg(r.P(i, j), r.P(i + 1, j));
        for (let i = -1; i <= 1; i++) for (let j = -1; j < 9; j++) seg(r.P(i, j), r.P(i, j + 1));
        const a = r.s * 32, b = r.s * 672, foot = [[r.xs - 128, 0, a], [r.xs + 128, 0, a], [r.xs + 128, 0, b], [r.xs - 128, 0, b], [r.xs - 128, 0, a]];
        (chosenPlace && chosen.col === r.col ? litFeet : feet).push(foot);
        for (let j = -1; j < 9; j++) for (let i = -2; i < 2; i++) cells.push([r.P(i, j), r.P(i + 1, j), r.P(i + 1, j + 1), r.P(i, j + 1)]);
      }
      for (let i = -5; i < 5; i++) seg(passP(1, i), passP(1, i + 1));
      for (let i = -4; i <= 4; i++) { seg(passP(0, i), passP(1, i)); seg(passP(1, i), passP(2, i)); }
      feet.push([[-352, 0, -320], [-224, 0, -320], [-224, 0, 320], [-352, 0, 320], [-352, 0, -320]]);
      for (let row = 0; row < 2; row++) for (let i = -5; i < 5; i++) cells.push([passP(row, i), passP(row + 1, i), passP(row + 1, i + 1), passP(row, i + 1)]);
      let contours = [];
      for (const d of INTERVALS) {
        const out = [];
        for (let L = d; L <= LEVELS; L += d) for (const c of cells) cross(c, STEP * R * L, out);
        if (out.length <= CONTOUR_BUDGET) { contours = out; break; }
      }

      // The two shoulders of the pass, rising to the highest thing on their side; the valley line.
      const sideTop = s => { let h = -1; for (const r of shownRegions) if (r.s === s && r.top > h) h = r.top; return h < 0 ? STEP * R : h; };
      const shoulders = [1, -1].map(s => { const H = sideTop(s); return [320, 437, 555, 672].map((z, k) => [PASS_X, H * k / 3, s * z]); });
      const valley = shownRegions.length ? [[[-224, 0, 0], [Math.max(...shownRegions.map(r => r.xs)) + 128, 0, 0]]] : [];

      // The box: x and z from the addresses, so a thing that arrives later lands inside it; y from the tallest tip.
      const box = { min: [-320, 0, -288], max: [-256, top + 10, 288] };
      for (const r of shownRegions) {
        box.min[0] = Math.min(box.min[0], r.xs - 96); box.max[0] = Math.max(box.max[0], r.xs + 96);
        box.min[2] = Math.min(box.min[2], r.s < 0 ? -704 : 64); box.max[2] = Math.max(box.max[2], r.s < 0 ? -64 : 704);
      }

      // The plain: a dot every 96 on the ground, outside every foot.
      const dots = [], inFoot = (x, z) => (x >= -352 && x <= -224 && Math.abs(z) <= 320) ||
        shownRegions.some(r => Math.abs(x - r.xs) <= 128 && r.s * z >= 32 && r.s * z <= 672);
      for (let x = box.min[0] - 192; x <= box.max[0] + 192 && dots.length < 590; x += 96) for (let z = -864; z <= 864 && dots.length < 590; z += 96) if (!inFoot(x, z)) dots.push([x, 0, z]);

      // The survey staff on the selected thing: a rod from the ground, a tick for each doubling, its use in words.
      const staff = [], texts = [];
      if (chosenPlace) {
        const [x, y, z] = chosenPlace.at, u = useOf(model, chosen);
        if (y > 0) staff.push([[x, 0, z], [x, y, z]]);
        // Ticks run along z: from the starting view x is nearly the line of sight.
        for (let L = 1; L <= LEVELS && STEP * R * L <= y + 1e-9; L++) staff.push([[x, STEP * R * L, z - 10], [x, STEP * R * L, z + 10]]);
        const word = chosen.cls === 'stack' ? (u === 1 ? ' USE FOLDED' : ' USES FOLDED') : chosen.cls === 'resource' ? (u === 1 ? ' TOUCH' : ' TOUCHES') : (u === 1 ? ' CALL' : ' CALLS');
        // Read off at the top of the staff, beside the beacon's foot on the valley's side: at the staff's foot it fell on
        // the node's own caption, and above the tip on its mark and the next ridge's captions.
        const s = chosen.col >= 0 && chosen.col % 2 !== 0 ? -1 : 1;
        texts.push({ text: u + word, at: [x, y, z - s * 18], color: palette.accent, alpha: .8, size: 9, align: s > 0 ? 'left' : 'right' });
      }
      // The words on the land: each ridge's workspace and its calls, the bands on each side, the pass, north.
      for (const r of shownRegions) {
        if (!r.agent) continue;
        const a = r.agent, calls = Number.isFinite(a.calls) ? a.calls : 0, tail = ' · ' + calls + (calls === 1 ? ' CALL' : ' CALLS');
        let name = String((typeof a.space === 'string' && a.space.trim()) || (typeof a.root === 'string' && a.root.trim()) || '').toUpperCase();
        if (name.length + tail.length > 48) name = name.slice(0, 47 - tail.length) + '…';
        // At the ridge's far end, running outward (north to the left of the screen, south to the right), clear of the
        // resources' captions.
        texts.push({ text: name ? name + tail : tail.slice(3), at: [r.xs, 0, r.s * 672], color: NAME, alpha: .75, size: 10, align: r.s > 0 ? 'right' : 'left' });
      }
      for (const s of [1, -1]) if (shownRegions.some(r => r.s === s)) {
        [['AGENTS', 160], ['TOOLS', 352], ['RESOURCES', 544]].forEach(([text, z]) => texts.push({ text, at: [-160, 0, s * z], color: NAME, alpha: .7, size: 9, align: 'center' }));
      }
      texts.push({ text: 'MCP PASS', at: [-368, 0, 0], color: GOLD, alpha: .7, size: 10, align: 'center' });
      const tip = [-420, 0, -120];
      texts.push({ text: 'N', at: [-420, 8, -90], color: GOLD, alpha: .8, size: 12, align: 'center' });

      const scenery = [
        { dots, color: LOW, alpha: .3, size: 1 },
        { lines: bands[0], color: LOW, alpha: .24, width: .65 },
        { lines: bands[1], color: MID, alpha: .24, width: .65 },
        { lines: bands[2], color: HIGH, alpha: .24, width: .65 },
        { lines: feet, color: palette.line, alpha: .35, width: .7 },
        { lines: litFeet, color: palette.accent, alpha: .8, width: 1 },
        { lines: contours, color: CONTOUR, alpha: .28, width: .9 },
        { lines: shoulders, color: MID, alpha: .24, width: .65 },
        { lines: valley, color: LOW, alpha: .35, width: .65 },
        { lines: staff, color: palette.accent, alpha: .8, width: 1 },
        { lines: [[[-420, 0, -200], tip], [[-428, 0, -135], tip, [-412, 0, -135]]], color: GOLD, alpha: .8, width: 1 }
      ].filter(item => (item.lines || item.dots).length).concat(texts);

      // A call is a sight line from tip to tip: straight, unless the ground stands in the way, then lifted just enough to
      // clear it by 12 everywhere it is sampled.
      const clear = (A, B) => {
        let c = 0;
        for (let i = 1; i <= 11; i++) {
          const t = i / 12, x = A[0] + (B[0] - A[0]) * t, y = A[1] + (B[1] - A[1]) * t, z = A[2] + (B[2] - A[2]) * t;
          c = Math.max(c, (ground(x, z) + 12 - y) / (4 * t * (1 - t)));
        }
        return c;
      };
      const arc = (A, B, c) => { const out = []; for (let i = 0; i <= 14; i++) { const t = i / 14; out.push([0, 1, 2].map(k => A[k] + (B[k] - A[k]) * t + (k === 1 ? 4 * t * (1 - t) * c : 0))); } return out; };

      const focusX = chosenPlace ? (chosen.col < 0 ? PASS_X : spur(chosen.col).xs) : null;
      return {
        places, box, scenery,
        anchors: { pass: [PASS_X, 0, 0] },
        focus: focusX === null ? undefined : { target: [focusX, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2] },
        route(item, a, b) {
          const A = a.top, B = item.kind === 'clash' ? b.top : (b.port || b.top);
          let c = clear(A, B);
          if (item.kind === 'clash') c = Math.max(c, .2 * Math.hypot(B[0] - A[0], B[2] - A[2]));
          return c > 0 ? arc(A, B, c) : [A.slice(), B.slice()];
        }
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
