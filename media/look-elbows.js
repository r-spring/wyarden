/* Wyarden 3D monitor: Elbow Room look. Chamfered console panels with chrome-elbows.css dress. */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes, K = E.spaceKit;

  const FONT = "'Bahnschrift', 'DIN Condensed', 'Roboto Condensed', 'Arial Narrow', 'Liberation Sans Narrow', sans-serif";
  const PY = 42, SIDE = 62, PER_ROW = 3, BAND = 16, CAP = 12, MIN_ROWS = 3, PITCH_DIAL = 70, DIAL_Y = -190, BUS_Y = -96;
  const round = v => Math.round(v * 100) / 100;
  const arc = (cx, cy, r, from, to, steps) => Array.from({ length: steps + 1 }, (_, i) => {
    const a = (from + (to - from) * i / steps) * Math.PI / 180;
    return [round(cx + Math.cos(a) * r), round(cy + Math.sin(a) * r)];
  });
  function slab(outline, depth) {
    const n = outline.length, z = depth / 2, vertices = [], lines = [], step = Math.max(1, Math.floor(n / 4));
    for (const s of [-z, z]) for (const [x, y] of outline) vertices.push([x, y, s]);
    for (let i = 0; i < n; i++) lines.push([i, (i + 1) % n], [n + i, n + (i + 1) % n]);
    for (let i = 0; i < n; i += step) lines.push([i, n + i]);
    return { vertices, lines };
  }
  const bar = y => S.polygon([[-18, y, 0], [18, y, 0], [18, y + 6, 0], [-18, y + 6, 0]]);
  const sideRow = slot => (slot === 4 ? 0 : slot < 4 ? slot + 1 : slot);
  const metrics = sep => { const s = sep ? 1.5 : 1, pt = 40 * s, pf = 28 * s, g1 = 24 * s, g2 = 20 * s, files = SIDE + g1 + 3 * pt + g2; return { pt, pf, tools: SIDE + g1, files, width: files + 9 * pf, gapX: 76 * s, gapY: 100 }; };
  const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const cutOf = (y0, y1) => (y1 - y0) * 3 / 4;
  const capped = (x0, y0, x1, y1) => { const c = cutOf(y0, y1); return [[x0, y0], [x1 - c, y0], [x1, y0 + c], [x1, y1], [x0, y1]]; };

  const look = {
    id: 'elbows', name: 'Elbow Room', themeName: 'Elbow Room', themes: ['nexus', 'battle-neon'], theme: 'dark',
    chrome: 'elbows', claims: { classes: true, providers: true }, font: FONT, lineWidth: 1, glow: false,
    caption: t => t.toUpperCase(), captionSize: 11,
    palette: {
      bg: '#0a0e14', panel: '#0a0e14', line: '#4a6878', ink: '#f2f7f8', caption: '#d6e4e8', muted: '#6f9fb8', accent: '#3ee6c8',
      cls: { agent: '#8fd3f4', subagent: '#8aa2ff', tool: '#7fe0b0', resource: '#b7a4f5', mcp: '#f2c46b' },
      provider: { claude: '#ff8800', codex: '#5599ff', antigravity: '#bb66ff', grok: '#44dd66', gemini: '#33cccc' },
      floor: { agent: '#5f7f8f' },
      state: { needs: '#ffff66', failed: '#ff4455', working: '#ffffff', unclear: '#b4c6cf', idle: '#7f9aa8', done: '#6c7f89' },
      clash: '#ff4455', captionNode: true,
      decor: ['#6f9fb8', '#c9b98f', '#5a88d0', '#d6e4e8', '#e0715c', '#d9b45a', '#9dd3e6', '#26404a'],
      fill: .92, solid: .95, floorFill: 0, floorLine: .4, post: .3, captionBack: 0, captionHalo: .8
    },
    page: { titleFont: FONT, headFont: FONT, labelFont: FONT, titleCase: 'uppercase', titleWeight: '600', titleColor: '#3ee6c8', radius: '2px' },
    mesh(key) {
      switch (key) {
        case 'agent': return slab([[31, 0], [31, 34], [-31, 34], [-31, 20], [-11, 0]], 8);
        case 'subagent': return slab([[-31, 0], [31, 0], [31, 26], [-31, 26]], 8);
        case 'tool': return slab([[-18, 0], [12, 0], [18, 6], [18, 20], [-12, 20], [-18, 14]], 6);
        case 'mcp': return S.prism(8, 15, 6, 0, Math.PI / 8);
        case 'resource.file': return slab([[-9, 0], [9, 0], [9, 17], [3, 24], [-9, 24]], 4);
        case 'resource.url': return slab(arc(0, 9, 9, 22.5, 337.5, 7), 4);
        case 'resource.context': return slab([[9, 0], [9, 18], [-3, 18], [-9, 12], [-9, 6], [-3, 0]], 4);
        case 'stack': return S.merge(bar(0), bar(10), bar(20));
      }
      throw new Error('Elbow Room look: no mesh for "' + key + '"');
    },
    space: {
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
      camera: { start: { yaw: 0, pitch: 0 }, turn: [-0.7, 0.7], tilt: [-0.5, 0.7], drag: 'pan', altDrag: 'turn', wheel: 'zoom', zoom: [240, 24000], flat: true, select: 'none' },
      layout({ model, selected, isolated, separated, palette: pal }) {
        const m = metrics(separated), one = isolated != null, shown = n => !n.folded && (!one || n.col === isolated || n.col === -1);
        const panels = new Map(), servers = [];
        for (const n of model.nodes.values()) {
          if (!shown(n)) continue;
          if (n.col < 0) { servers.push(n); continue; }
          let p = panels.get(n.col);
          if (!p) panels.set(n.col, p = { col: n.col, agent: null, name: '', rows: MIN_ROWS, counts: { agent: 0, tool: 0, resource: 0 }, maxRow: { agent: 0, tool: 0, resource: 0 } });
          if (n.cls === 'agent') { p.agent = n; p.name = typeof n.space === 'string' ? n.space.trim() : ''; }
          const row = n.floor === 'agent' ? sideRow(n.slot) : n.floor === 'tool' ? Math.floor(n.slot / 3) + 1 : 1;
          if (n.floor in p.counts) { p.counts[n.floor]++; p.maxRow[n.floor] = Math.max(p.maxRow[n.floor], row); }
          p.rows = Math.max(p.rows, row);
        }
        for (const p of panels.values()) for (const floor of ['agent', 'tool', 'resource']) {
          const cell = model.cells.get(p.col + '|' + floor), more = Math.max(0, (Array.isArray(cell?.slots) ? cell.slots.length : 0) - 9);
          if (more) p.rows = Math.max(p.rows, (p.maxRow[floor] || (floor === 'resource' ? 1 : floor === 'tool' ? 3 : 8)) + Math.ceil(more / Math.max(1, p.counts[floor])));
        }
        const topOf = rows => PY * (rows + 1) + 6 + CAP, heights = [];
        for (const p of panels.values()) { p.site = one ? 0 : p.col % 12; p.row = Math.floor(p.site / PER_ROW); heights[p.row] = Math.max(heights[p.row] || 0, topOf(p.rows)); }
        const base = [0];
        for (let r = 0; r < heights.length; r++) base.push(base[r] + Math.max(heights[r] || 0, topOf(MIN_ROWS)) + m.gapY);
        for (const p of panels.values()) { p.x0 = (p.site % PER_ROW) * (m.width + m.gapX); p.y0 = base[p.row]; p.top = p.y0 + topOf(p.rows); }
        const places = new Map();
        for (const n of model.nodes.values()) {
          if (!shown(n) || n.col < 0) continue;
          const p = panels.get(n.col);
          const at = n.floor === 'agent' ? [p.x0 + SIDE / 2, p.y0 + PY * sideRow(n.slot), 0]
            : n.floor === 'tool' ? [p.x0 + m.tools + (n.slot % 3 + .5) * m.pt, p.y0 + PY * (Math.floor(n.slot / 3) + 1), 0]
            : [p.x0 + m.files + (n.slot + .5) * m.pf, p.y0 + PY, 0];
          places.set(n.id, { at, side: n.floor === 'agent' && n.cls !== 'agent' ? -1 : 0 });
        }
        const dialX = slot => SIDE + 34 + slot * PITCH_DIAL;
        for (const n of servers) {
          const x = dialX(n.slot);
          places.set(n.id, n.cls === 'stack' ? { at: [x, DIAL_Y - 13, 0], side: 0 } : { at: [x, DIAL_Y, 0], up: [0, 0, -1], forward: [0, 1, 0], side: 0 });
        }
        const C = { steel: E.decor(pal, 0), sand: E.decor(pal, 1), cobalt: E.decor(pal, 2), frost: E.decor(pal, 3) };
        const fills = new Map(), strokes = new Map(), words = [], labels = [];
        const add = (map, color, pts, dx, dy) => { if (!map.has(color)) map.set(color, []); map.get(color).push(pts.map(q => [q[0] + dx, q[1] + dy, 0])); };
        const right = m.width, split = m.files - (m.files - m.tools - 3 * m.pt) / 2;
        for (const p of panels.values()) {
          const own = p.agent ? (pal.provider && pal.provider[p.agent.kind]) || pal.cls.agent : pal.cls.agent;
          const yb = topOf(p.rows) - CAP, yt = yb + CAP, x = p.x0, y = p.y0;
          add(fills, own, [[SIDE + 4, 0], [SIDE + 22, 0], [SIDE + 22, BAND], [SIDE + 14, BAND], [SIDE + 4, BAND + 10]], x, y);
          add(fills, C.frost, rect(SIDE + 26, 0, split - 2, BAND), x, y);
          add(fills, C.sand, capped(split + 2, 0, right, BAND), x, y);
          add(strokes, C.frost, [[SIDE + 26, BAND], [split - 2, BAND]], x, y);
          add(strokes, C.sand, [[split + 2, BAND], [right, BAND]], x, y);
          add(fills, C.steel, rect(0, 38, SIDE, yb - 34), x, y);
          add(fills, C.frost, [[0, yb - 30], [0, yt - 22], [22, yt], [96, yt], [96, yb], [SIDE + 10, yb], [SIDE, yb - 10], [SIDE, yb - 30]], x, y);
          add(fills, C.steel, rect(100, yb, split - 2, yt), x, y);
          add(fills, C.cobalt, capped(split + 2, yb, right, yt), x, y);
          add(strokes, C.frost, [[SIDE, yb - 30], [SIDE, yb - 10], [SIDE + 10, yb], [96, yb]], x, y);
          add(strokes, C.steel, [[100, yb], [split - 2, yb]], x, y);
          add(strokes, C.cobalt, [[split + 2, yb], [right - cutOf(yb, yt), yb]], x, y);
          if (p.name) labels.push({ label: p.name, at: [x + 100, y + yt + 18, 0], end: [x + right - 70, y + yt + 18, 0] });
          labels.push({ label: 'TOOLS', kind: 'title', at: [x + m.tools + 4, y + yb - 2, 0], color: C.frost }, { label: 'RESOURCES', kind: 'title', at: [x + m.files + 4, y + yb - 2, 0], color: C.sand });
          if (p.agent) words.push({ text: String(p.col + 1).padStart(2, '0') + '-' + String(Math.min(9999, p.agent.calls || 0)).padStart(4, '0'), at: [x + right, y + yt + 6, 0], color: C.frost, alpha: 1, size: 12, align: 'right' });
        }
        const railLeft = dialX(0) - 44, railRight = dialX(8) + 44, r0 = DIAL_Y - 56, r1 = r0 + CAP, xl = railLeft - 100, arm = railLeft - 4, head = DIAL_Y + 30;
        if (servers.length) {
          add(fills, pal.cls.mcp, [[xl, head], [xl, r0 + 22], [xl + 22, r0], [arm, r0], [arm, r1], [xl + 62, r1], [xl + 52, r1 + 10], [xl + 52, head]], 0, 0);
          add(fills, C.steel, capped(railLeft, r0, railRight, r1), 0, 0);
          add(strokes, pal.cls.mcp, [[xl + 52, head], [xl + 52, r1 + 10], [xl + 62, r1], [arm, r1]], 0, 0);
          add(strokes, C.steel, [[railLeft, r1], [railRight, r1]], 0, 0);
          labels.push({ label: 'MCP SERVERS', kind: 'title', at: [railLeft + 4, r0 - 2, 0], color: pal.cls.mcp });
        }
        const scenery = [...[...fills].map(([color, fill]) => ({ fill, color, alpha: .35 })), ...[...strokes].map(([color, lines]) => ({ lines, color, alpha: .95, width: 2 })), ...words, ...labels];
        const corners = [];
        for (const p of panels.values()) corners.push([p.x0 - 30, p.y0 - 70, -20], [p.x0 + m.width + 30, p.top + 40, 20]);
        if (servers.length) corners.push([xl - 30, r0 - 40, -20], [railRight + 30, DIAL_Y + 40, 20]);
        const out = {
          places, scenery,
          box: K.boxOr(corners, 0, { min: [-60, -90, -20], max: [m.width + 60, topOf(MIN_ROWS) + 40, 20] }),
          route(item, a, b) {
            if (item.kind !== 'mcp' || !a.node || !b.node || !a.middle || !b.middle) return null;
            const near = a.node.col >= 0 && b.node.col < 0 ? a : b.node.col >= 0 && a.node.col < 0 ? b : null, far = near === a ? b : a;
            const p = near && panels.get(near.node.col);
            if (!p || near.node.floor !== 'agent') return null;
            const P = near.middle, gutter = p.x0 - m.gapX / 2, D = far.port || far.middle;
            const beside = far.middle[0] + (D[0] < far.middle[0] ? -36 : 36);
            const down = D[1] >= far.middle[1] ? [[D[0], BUS_Y, 0], D] : [[beside, BUS_Y, 0], [beside, D[1], 0], D];
            const pts = [P, [gutter, P[1], 0], [gutter, BUS_Y, 0], ...down].filter((q, i, all) => !i || q[0] !== all[i - 1][0] || q[1] !== all[i - 1][1]);
            return near === a ? pts : pts.reverse();
          }
        };
        const lit = K.litCol(model, places, selected);
        if (lit) out.lit = lit;
        return out;
      }
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
