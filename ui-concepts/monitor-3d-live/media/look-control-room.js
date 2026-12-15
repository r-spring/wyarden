/* Wyarden 3D monitor: the "Control Room" look. A wall chart: black, flat heavy solid marks, large lettering,
 * thin grey rules, small capitals with a coloured bar.
 *
 * Adapted from Entridir (the Entridir repository, GPL v3), commit 63197c31,
 * godot/looks/control_room.gd (palette lines 39-66: the ground, panels, rules, text and the colours chosen to
 * stay apart for colour-blind eyes; draw() lines 158-181: thin grey rules round the chart and a 3 px bar of colour
 * under every heading; shape() lines 191-205: flat solid tokens, the workspace a hexagon; fonts lines 22-28);
 * picture docs/verification/godot-looks/looks.png, lower right quarter.
 * Kept: the hex values; flat, solid marks standing upright like the chart's; heavy edges; a large semibold
 * caption in white; the rules in #383835; a coloured bar under each heading; Segoe UI Semibold for the page, Segoe UI Black for the title, 2 px corners.
 * Changed:
 * - The original coloured a mark by its state (amber needs you, red stalled, blue working, green ready for review,
 *   grey unclear and idle, violet queued). Here those colours are the classes': an agent amber, a subagent violet,
 *   a tool green, an MCP server blue, a resource grey. A state is only the mark beside the shape and the word in
 *   the caption. The marks keep clear of those five: white for needs you and working, the original's red for failed,
 *   its dark grey for the quiet ones.
 * - The original's marks were state marks too (triangle, cross, disc, diamond, square, dot). The monitor's state
 *   marks are a pyramid, a cross, a globe, a diamond, an hourglass and a dot, so a class takes none of those: the
 *   agent the original's hexagon (its workspace marker), a subagent the same hexagon hollow, a tool the original's
 *   square, an MCP server a heading bar on its stem, a resource a page, a frame or lines of text.
 * - The arrangement is the look's own space, "Wall matrix" (look.space, below): one wall chart seen straight on, a
 *   column for each session and a row for each named thing, the MCP servers in a column of their own at the left.
 *   The original's state columns are not carried: a place never stands for a state. Its large figures over the
 *   columns were counts of a state, and its amber and red washes behind urgent columns stood for states; both are
 *   left out.
 * - The ruling, the bars, the word MCP, the row names and the column headings are the space's scenery, worked out
 *   again with the data. The backdrop is only the wall's outer frame, from the box it is told. Nothing moves at rest.
 *   Both take their colours from the palette they are handed, so a theme recolours them: the rules its line, a bar,
 *   tick or dot its class's colour (amber the agent's, green the tool's, grey the resource's, blue the MCP server's),
 *   the words its muted and caption colours.
 * - Flat marks stand in the xy plane, and the wall never turns, so every mark faces the viewer.
 *
 * A look is palette, meshes, lettering and its space. Where a node stands is said by look.space, from the model
 * and the owner's own input only. See LOOKS.md, "Spaces".
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  // control_room.gd, palette (lines 39-66).
  const O = {
    bg: '#0b0b0c', panel: '#121214', rule: '#383835', white: '#f0efec', title: '#ffffff', muted: '#a3a299',
    amber: '#fab219', red: '#e66767', blue: '#3987e5', green: '#0ca30c', grey: '#c3c2b7', violet: '#9d8cf0', idle: '#6e6d68',
    redText: '#f08a8a'
  };

  /** A flat polygon standing upright, facing the camera, in the xy plane: corners as [x, y]. */
  const flat = corners => S.polygon(corners.map(([x, y]) => [x, y, 0]));
  /** The same outline, hollow: two heavy strokes and no fill. */
  const hollow = corners => Object.assign(S.path(corners.map(([x, y]) => [x, y, 0]), true), { faces: [] });
  const hexagon = (r, cy) => Array.from({ length: 6 }, (_, i) => { const a = i / 6 * Math.PI * 2 + Math.PI / 6; return [Math.cos(a) * r, cy + Math.sin(a) * r]; });
  const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

  const look = {
    id: 'control-room',
    name: 'Control Room',
    themeName: 'Control Room',                // its palette, as a theme any look can wear (themes.js)
    themes: ['editor-theme', 'battle-neon'], // with its own, the three themes it offers first
    theme: 'dark',
    // Five colours, one for each class, and five silhouettes.
    claims: { classes: true },
    font: "'Segoe UI Semibold', 'Segoe UI', Inter, 'Noto Sans', sans-serif",
    lineWidth: 2.4,                                  // heavy marks
    glow: false,
    caption: text => text,
    captionSize: 14,                                 // large lettering: the original's selected caption, 14
    palette: {
      bg: O.bg, panel: O.panel, line: O.rule, ink: O.title, caption: O.white, muted: O.muted, accent: O.blue,
      cls: { agent: O.amber, subagent: O.violet, tool: O.green, mcp: O.blue, resource: O.grey },
      state: { needs: O.title, failed: O.red, working: O.white, unclear: O.idle, idle: O.idle, done: O.idle },
      clash: O.redText,
      fill: .95, solid: 1, floorFill: 0, floorLine: .45, post: .5, captionBack: 0, captionHalo: .9
    },
    page: {
      ui: "'Segoe UI Semibold', 'Segoe UI', Inter, 'Noto Sans', sans-serif",
      headFont: "'Segoe UI Semibold', 'Segoe UI', Inter, 'Noto Sans', sans-serif",
      titleFont: "'Segoe UI Black', 'Arial Black', 'Segoe UI', Inter, sans-serif",
      titleStyle: 'normal', titleWeight: '800', titleSize: '20px', titleSpacing: '.5px', titleCase: 'uppercase', titleColor: O.title,
      labelSpacing: '1px', labelCase: 'uppercase', radius: '2px'
    },
    /** Flat solid marks, upright like the wall chart's, none of them a state's mark. */
    mesh(key) {
      switch (key) {
        case 'agent': return flat(hexagon(21, 22));                                            // the original's hexagon
        case 'subagent': return hollow(hexagon(12, 13));                                       // the same, small and hollow
        case 'tool': return flat(rect(-12, 0, 12, 24));                                        // the original's square
        case 'mcp': return flat([[-22, 30], [22, 30], [22, 22], [5, 22], [5, 0], [-5, 0], [-5, 22], [-22, 22]]);   // a heading bar on its stem
        case 'resource.file': return flat([[-9, 0], [9, 0], [9, 18], [3, 24], [-9, 24]]);    // a page, its corner turned
        case 'resource.url': return hollow(rect(-10, 0, 10, 20));                              // a frame
        case 'resource.context': return S.merge(flat(rect(-12, 17, 12, 22)), flat(rect(-12, 9, 12, 14)), flat(rect(-12, 1, 4, 6)));   // lines of text
        case 'stack': return S.merge(flat(rect(-14, 0, 14, 3)), flat(rect(-14, 6, 14, 9)), flat(rect(-14, 12, 14, 15)));
      }
      throw new Error('Control Room look: no mesh for "' + key + '"');
    },
    /** The wall's outer frame: the four edges of the box it is told, at its near face. Still: it reads scene.bounds
        only (on the wall, the space's box; on the floors' scene, the floors' box). The ruling inside is scenery. */
    backdrop(scene) {
      const b = scene && scene.bounds;
      if (!b || !Array.isArray(b.min) || !Array.isArray(b.max)) return [];
      const [x0, y0, z] = b.min, [x1, y1] = b.max;
      return [{ lines: [[[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], [x0, y0, z]]], color: this.palette.line, alpha: .9, width: 1 }];
    }
  };

  /* ---------- the space: a wall matrix ----------
   * One flat wall chart, the plane z = 0, seen front-on with no perspective; x runs right and y up. A session's
   * column stands at x = 200 (col + 1), gaps kept, and the MCP servers' column at x = 0. At the head of a column
   * (y 0 to 190) stand its agent and subagents by slot, under its amber bar and its workspace's name. Under the
   * head, a FOLDED row (y -30 to 0) holds the column's "+N" piles. Below that, every row is one named thing: a tool
   * name, a folder (within one workspace), a host or a context item, shared by every session that has it standing,
   * in the order the model first made a node of that name. A row lives while one of its marks stands: a fold of its
   * last mark, or its session leaving, closes it, and the rows below rise; a mark that comes back reopens it where it
   * was. The servers stand by slot down their column, facing the viewer, their ports round them in the wall's plane.
   * A place is worked out from the model and from the owner's selection, Isolate and Separate, and from nothing else.
   */
  const NAME_L = -500, NAME_R = -114, WALL_TOP = 292, BAR_Y = 196, HEAD_Y = 210, FOLD_T = -30;
  const SUB = { 0: [-72, 80], 1: [-31, 80], 2: [31, 80], 3: [72, 80], 5: [-72, 24], 6: [-31, 24], 7: [31, 24] };
  const STACK_AT = { agent: [72, 24], tool: [30, -26], resource: [70, -26] };
  const PORT_CAP = 8, TEXTS = 40;
  const cut = (s, k) => (s.length > k ? s.slice(0, k - 1) + '…' : s);
  const tidy = points => points.filter((p, i) => i === 0 || p[0] !== points[i - 1][0] || p[1] !== points[i - 1][1]);

  look.space = {
    id: 'wall',
    words: {
      isolate: { label: 'One column', title: 'The selected session’s column alone, beside the row names and the MCP servers' },
      separate: { label: 'Spread rows', title: 'Every name row 1.6 times taller, so the marks beside each thing have room' },
      help: "Arrow keys move the selection: Left and Right to the same kind of thing in the next session's column, " +
        'Up and Down between a column\'s head, tools, files and the MCP servers. Page Up and Page Down step through ' +
        'everything, Home and End jump to the ends, Escape clears the selection, Enter shows the selected session\'s ' +
        'column alone, Ctrl+Enter opens the selected file or address. The selected row comes to the middle. ' +
        'Shift with an arrow key pans, and plus and minus zoom. F frames everything, R resets the view.'
    },
    // The wall starts straight on. Touch and the arrow shortcuts pan, and a selection centres its row.
    camera: {
      start: { yaw: 0, pitch: 0 }, turn: 'locked', tilt: 'locked',
      drag: 'pan', altDrag: 'pan', wheel: 'zoom', zoom: [260, 30000], flat: true, select: 'focus'
    },

    layout(input) {
      const { model, selected, isolated, separated, heightOf, palette: pal } = input;
      const s = separated ? 1.6 : 1, one = isolated != null;
      const Xof = col => (col < 0 ? 0 : one ? 200 : 200 * (col + 1));
      const shown = col => col < 0 || !one || col === isolated;

      // A column's workspace key and name, from its agent.
      const wsOf = new Map(), nameOf = new Map();
      for (const n of model.nodes.values()) if (n.cls === 'agent') { wsOf.set(n.col, n.ws || ''); nameOf.set(n.col, typeof n.space === 'string' ? n.space.trim() : ''); }
      const keyOf = n => (n.cls === 'tool' ? 'tool|' + n.tool
        : n.drawer ? 'drawer|' + n.group + '|' + (wsOf.get(n.col) || '')
        : n.kind === 'file' ? 'file|' + n.group + '|' + (wsOf.get(n.col) || '') : n.kind + '|' + n.group);

      // The rows, in the order the model first made a node of each name; a row is shown while a mark of it stands in a shown column.
      const rows = new Map(), rowOf = new Map();
      for (const n of model.nodes.values()) {
        if (n.cls !== 'tool' && n.cls !== 'resource') continue;
        const key = keyOf(n);
        let r = rows.get(key);
        if (!r) { r = { key, tool: n.cls === 'tool', text: n.cls === 'tool' ? String(n.tool) : String(n.drawer ? (n.label || n.group) : n.group), col: n.col, marks: [], folded: [] }; rows.set(key, r); }
        if (!shown(n.col)) continue;
        (n.folded ? r.folded : r.marks).push(n);
      }
      const wall = [...rows.values()].filter(r => r.marks.length);
      let T = FOLD_T;
      for (const r of wall) { r.T = T; r.B = T - (r.tool ? 36 : 52) * s; r.mid = (r.T + r.B) / 2; T = r.B; for (const n of r.marks) rowOf.set(n.id, r); }
      const foot = wall.length ? wall[wall.length - 1].B : FOLD_T;

      // Places.
      const places = new Map(), cols = new Set();
      let dockLow = FOLD_T;
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n.col)) continue;
        const X = Xof(n.col);
        let at = null;
        if (n.cls === 'mcp') {
          const base = 140 - 66 * n.slot;
          places.set(n.id, { at: [0, base + heightOf(n.id) / 2, 0], face: true, side: 1 });
          dockLow = Math.min(dockLow, base + 15 - 28);
          continue;
        }
        if (n.cls === 'agent') at = [X, 136];
        else if (n.cls === 'subagent') at = SUB[n.slot] ? [X + SUB[n.slot][0], SUB[n.slot][1]] : [X - 72, 80];
        else if (n.cls === 'stack') {
          if (n.col < 0) { at = [0, -388]; dockLow = Math.min(dockLow, -388); }
          else { const k = STACK_AT[n.floor] || STACK_AT.tool; at = [X + k[0], k[1]]; }
        } else { const r = rowOf.get(n.id); at = [X + 36, r.B + 6 * s]; }
        if (n.col >= 0) cols.add(n.col);
        places.set(n.id, { at: [at[0], at[1], 0], side: 1 });
      }
      const sessionCols = [...cols].sort((a, b) => a - b);
      const right = sessionCols.length ? Math.max(...sessionCols.map(Xof)) + 100 : 100;
      const bottom = Math.min(foot, dockLow);
      const box = { min: [NAME_L, bottom, 0], max: [right, WALL_TOP, 0] };

      // The selection: its node, row and column.
      const sel = selected && places.has(selected) ? model.nodes.get(selected) : null;
      const selRow = sel ? rowOf.get(sel.id) || null : null;

      /* Scenery: the ruling, the ticks and bars, the selection's rules, the dots, then the words. */
      const rules = [], toolTicks = [], resTicks = [], amber = [], blue = [], selLines = [], foldTool = [], foldRes = [], used = [], unnamed = [];
      const across = (y, into) => { into.push([[NAME_L, y, 0], [-100, y, 0]]); if (right > 100) into.push([[100, y, 0], [right, y, 0]]); };
      const edges = new Set([-100, 100]);
      for (const c of sessionCols) { edges.add(Xof(c) - 100); edges.add(Xof(c) + 100); }
      for (const x of edges) rules.push([[x, bottom, 0], [x, BAR_Y, 0]]);
      rules.push([[NAME_L, BAR_Y, 0], [right, BAR_Y, 0]]);
      across(0, rules); across(FOLD_T, rules);
      for (const r of wall) { across(r.B, rules); (r.tool ? toolTicks : resTicks).push([[-108, r.mid, 0], [-102, r.mid, 0]]); }
      for (const c of sessionCols) if (nameOf.has(c)) amber.push([[Xof(c) - 90, BAR_Y, 0], [Xof(c) + 90, BAR_Y, 0]]);
      blue.push([[-90, BAR_Y, 0], [90, BAR_Y, 0]]);
      if (sel) {
        const colEdges = x => selLines.push([[x - 100, bottom, 0], [x - 100, BAR_Y, 0]], [[x + 100, bottom, 0], [x + 100, BAR_Y, 0]]);
        colEdges(Xof(sel.col));
        if (selRow) { across(selRow.T, selLines); across(selRow.B, selLines); }
        else if (sel.cls === 'stack' && sel.col >= 0) { across(0, selLines); across(FOLD_T, selLines); }
      }
      let dots = 0;
      for (const r of wall) for (const n of r.folded) if (dots < 300 && cols.has(n.col)) { (r.tool ? foldTool : foldRes).push([Xof(n.col) + 36, r.mid, 0]); dots++; }
      if (sel && sel.cls === 'mcp' && sel.usedBy) for (const key of sel.usedBy) {
        const ss = model.sessions.get(key);
        if (ss && cols.has(ss.col)) used.push([Xof(ss.col), 188, 0]);
      }

      // The words: MCP and the headings, the FOLDED row, then row names by need, at most 40 texts in all.
      const texts = [{ text: 'MCP', at: [0, HEAD_Y, 0], color: pal.cls.mcp, alpha: 1, size: 11, align: 'center' }];
      for (const c of sessionCols) { const t = nameOf.get(c); if (t) texts.push({ text: cut(t, 12), at: [Xof(c), HEAD_Y, 0], color: pal.muted, alpha: 1, size: 11, align: 'center' }); }
      texts.push({ text: '+N FOLDED', at: [NAME_R, -15, 0], color: pal.muted, alpha: 1, size: 10, align: 'right' });
      const seen = new Map();
      for (const r of wall) seen.set(r.text, (seen.get(r.text) || 0) + 1);
      const label = r => {
        let t = r.text;
        if (seen.get(t) > 1 && nameOf.get(r.col)) t += ' · ' + nameOf.get(r.col);
        t = cut(t, 28);
        return r.marks.length > 1 ? t + ' ×' + r.marks.length : t;
      };
      // A row name is given only while the wall's starting fit leaves its row about 12 px (the 1280 x 720 canvas: 628 px of height).
      const S0 = 628 / Math.max(1, WALL_TOP - bottom);
      const order = [];
      if (selRow) order.push(selRow);
      for (const r of wall.filter(r => r.marks.length > 1).sort((a, b) => b.marks.length - a.marks.length)) if (r !== selRow) order.push(r);
      for (const r of wall) if (r.marks.length === 1 && r !== selRow && S0 >= 12 / (r.T - r.B)) order.push(r);
      const named = new Set();
      for (const r of order) {
        if (texts.length >= TEXTS) break;
        named.add(r);
        texts.push({ text: label(r), at: [NAME_R, r.mid, 0], color: r === selRow ? pal.caption : pal.muted, alpha: 1, size: 11, align: 'right' });
      }
      for (const r of wall) if (!named.has(r)) unnamed.push([-120, r.mid, 0]);

      const scenery = [];
      const lines = (l, color, alpha, width) => { if (l.length) scenery.push({ lines: l, color, alpha, width }); };
      const disc = (d, color, alpha, size) => { if (d.length) scenery.push({ dots: d, color, alpha, size }); };
      const C = pal.cls;
      lines(rules, pal.line, .9, 1); lines(toolTicks, C.tool, .95, 3); lines(resTicks, C.resource, .95, 3);
      lines(amber, C.agent, .95, 3); lines(blue, C.mcp, .95, 3); lines(selLines, pal.muted, 1, 1.6);
      disc(foldTool, C.tool, .45, 2.4); disc(foldRes, C.resource, .45, 2.4); disc(used, C.mcp, .9, 3); disc(unnamed, pal.muted, .7, 2);
      scenery.push(...texts);

      // Lit: the selected mark's row and column (a server's or the dock pile's: the dock column).
      let lit;
      if (sel) {
        const ids = new Set();
        for (const [id] of places) { const n = model.nodes.get(id); if (n.col === sel.col) ids.add(id); }
        if (selRow) for (const n of selRow.marks) if (places.has(n.id)) ids.add(n.id);
        lit = [...ids].slice(0, 200);
      }

      // The lane of a call: its index among its session's open calls, for the call's own line and its touches.
      const lane = new Map();
      for (const ss of model.sessions.values()) {
        let j = 0;
        if (ss.calls) for (const call of ss.calls.values()) { for (const id of call.links || []) lane.set(id, j); j++; }
      }
      const topOf = id => { const r = rowOf.get(id); return r ? r.T - 1.5 : -1.5; };
      const rise = (A, at, gutter, upper, lower) => (at[1] >= 130 ? [A, [gutter, A[1], 0]] : at[1] >= 80 ? [A, [A[0], upper, 0], [gutter, upper, 0]] : [A, [A[0], lower, 0], [gutter, lower, 0]]);

      const out = {
        places, box, scenery,
        route(item, a, b) {
          const A = a.middle, B = b.middle;
          if (item.kind === 'clash') {
            const ra = rowOf.get(a.id), rb = rowOf.get(b.id);
            if (!ra || !rb) return null;
            const y = ra.T - 1.5;
            if (ra === rb) return { points: tidy([a.top, [a.top[0], y, 0], [b.top[0], y, 0], b.top]), weight: 1 };
            const g = Xof(b.node.col) + 88;
            return { points: tidy([a.top, [a.top[0], y, 0], [g, y, 0], [g, B[1], 0], B]), weight: 1 };
          }
          if (a.node.col < 0 && item.kind === 'touch') {
            // From a server to the resource its call touched: out at x 80, along the row's top edge, down the gutter.
            const g = Xof(b.node.col) + 88, y = topOf(b.id);
            return tidy([A, [80, A[1], 0], [80, y, 0], [g, y, 0], [g, B[1], 0], B]);
          }
          const X = Xof(a.node.col), j = lane.get(item.id) || 0;
          if (item.kind === 'tool') {
            const L = X - 5 * (j % 4);
            return tidy([...rise(A, a.at, L, 64, 12), [L, B[1], 0], B]);
          }
          if (item.kind === 'touch') { const g = Xof(b.node.col) + 88; return tidy([A, [g, A[1], 0], [g, B[1], 0], B]); }
          if (item.kind === 'mcp') {
            // Up the left gutter, along a bus over the headings, down at x 80 and in to the port's tip.
            const bus = one ? 232 : 232 + 5 * Math.max(0, a.node.col);
            let tip = B;
            if (b.node.cls === 'mcp' && b.node.ports) {
              const q = [...b.node.ports.keys()].indexOf(item.port);
              if (q >= 0 && q < PORT_CAP) { const t = -Math.PI / 2 + q * Math.PI * 2 / PORT_CAP; tip = [B[0] + 28 * Math.cos(t), B[1] + 28 * Math.sin(t), 0]; }
            }
            return tidy([...rise(A, a.at, X - 92, 118, 64), [X - 92, bus, 0], [80, bus, 0], [80, tip[1], 0], tip]);
          }
          return null;
        }
      };
      if (lit) out.lit = lit;
      if (sel) {
        const p = places.get(sel.id);
        out.focus = { target: [Xof(sel.col), p.face ? p.at[1] : p.at[1] + heightOf(sel.id) / 2, 0] };
      }
      return out;
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
