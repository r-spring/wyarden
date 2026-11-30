/* Wyarden 3D monitor: the "Skyline" look. Light, a little warm; solid blocks and towers outlined in dark ink.
 *
 * Adapted from Entridir (the Entridir repository, GPL v3), commit 63197c31,
 * godot/looks/skyline.gd (palette lines 41-71: ground, panels, ink, captions, the four colours; draw() lines
 * 156-172: the white blocks outlined in ink with faint plot lines; shape() lines 182-208: towers with roofs, every
 * edge in ink; the kiosk, a hexagon) and its fonts (lines 24-30); picture docs/verification/godot-looks/looks.png,
 * lower left quarter.
 * Kept: the hex values; every shape solid in its colour and outlined in the ink #1d2b2e; towers with pointed
 * roofs in amber, red and blue; a field of teal-green glass blocks; low grey blocks; the floors outlined in ink with
 * faint plot lines; dark ink captions at 12 px on a pale halo; Segoe UI for the page, Bahnschrift 600 for the title,
 * 4 px corners.
 * Changed:
 * - The original coloured a tower by its state (amber needs you, red stalled, blue working, green ready for
 *   review, grey idle). Here those colours are the classes': an agent is the tall amber tower, an MCP server the red
 *   hexagonal one (the original's kiosk is a hexagon), a subagent the shorter blue tower, a tool the teal-green
 *   block, a resource a low pale grey block (the original's idle grey). A state is only the mark beside the shape
 *   and the word in the caption; the marks keep clear of the five class colours: the original's violet for needs you,
 *   its ink for failed, its dark title teal for working, its slate for the quiet ones.
 * - The arrangement is the street's, not the original's (see the space below). A tower's height and roof no longer
 *   follow its state; each class has one.
 * - The original's slabs are white over the ground; a floor here has one colour for its tint and its outline, so
 *   the slab is the ground's colour with an ink outline. A shape has one
 *   fill, so the original's solid roof over tinted glass walls is one even tint, at .6.
 * - The backdrop is the street in front of the lots: two kerbs and the dashed centre line, in faint ink. Nothing moves.
 * - Scenery is drawn in the palette's ink (the page ink #16262a), not its outline (the outline ink #1d2b2e), which is
 *   also the mark of failed. Both it and the backdrop read the palette they are handed, so a theme recolours them.
 *
 * The look has a space of its own (LOOKS.md, "Spaces"): "Skyline", one street seen side-on. Each session is a tower
 * on its own lot, built of its things a storey each: resources at the foot, tools above, subagents above them, and the
 * agent as the spire on top; the MCP servers are stations on a raised rail behind the lots. A place comes from a node's
 * address and the owner's Isolate and Separate only.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  // skyline.gd, palette (lines 41-71).
  const O = {
    bg: '#f3f1ea', panel: '#f8f7f2', line: '#cfd2c8', text: '#16262a', title: '#0f3a40', muted: '#586b6c',
    teal: '#1f7a84', ink: '#1d2b2e',
    amber: '#eda100', red: '#e34948', blue: '#2a78d6', green: '#1baf7a', violet: '#7b61d9', idle: '#b5b4ac', clash: '#d03b3b'
  };

  /** A square tower with a pointed roof: the original's tower with its pyramid roof. */
  const tower = (side, h, roof) => S.merge(S.box(side, h, side), S.pyramid(4, side / Math.SQRT2, roof, h, Math.PI / 4));

  const look = {
    id: 'skyline',
    name: 'Skyline',
    themeName: 'Skyline',                // its palette, as a theme any look can wear (themes.js)
    themes: ['signal-house', 'control-room'], // with its own, the three themes it offers first
    theme: 'light',
    // Five colours, one for each class, and five silhouettes.
    claims: { classes: true },
    font: "'Segoe UI', Inter, 'Noto Sans', 'DejaVu Sans', sans-serif",
    lineWidth: 1.2,                                  // the original's outline: 1.0 on walls, 1.2 round a roof
    glow: false,
    caption: text => text,                           // the original writes names as they are
    captionSize: 12,                                 // caption_size 12
    palette: {
      bg: O.bg, panel: O.panel, line: O.line, ink: O.text, caption: O.text, muted: O.muted, accent: O.teal,
      cls: { agent: O.amber, subagent: O.blue, tool: O.green, mcp: O.red, resource: O.idle },
      // Every floor in ink: the outline of the original's blocks (draw(), 0.55 ink).
      floor: { agent: O.ink, mcp: O.ink, tool: O.ink, resource: O.ink },
      // The marks: colours no class has. Needs you the original's violet, failed its ink, working its title teal.
      state: { needs: O.violet, failed: O.ink, working: O.title, unclear: O.muted, idle: O.muted, done: O.muted },
      clash: O.clash,
      // skyline.gd line 44: stage_inner #fbfaf6 to stage_outer #e4e2d8 round stage_center (0.5, 0.45), stage_reach 0.95.
      // The reach is taken as the place of the outer colour, as synapse.gd's 0.75 is the 75% of its page's own gradient.
      ground: { shape: 'round', at: [.5, .45], stops: [[0, '#fbfaf6'], [.95, '#e4e2d8']] },
      outline: O.ink,
      fill: .6, solid: 1, floorFill: 0, floorLine: .6, post: .35, captionBack: 0, captionHalo: .9
    },
    page: {
      ui: "'Segoe UI', Inter, 'Noto Sans', 'DejaVu Sans', sans-serif",
      headFont: "'Segoe UI', Inter, 'Noto Sans', 'DejaVu Sans', sans-serif",
      titleFont: "Bahnschrift, 'DIN Alternate', 'Segoe UI Semibold', 'DejaVu Sans Condensed', sans-serif",
      titleStyle: 'normal', titleWeight: '600', titleSize: '20px', titleSpacing: '0px', titleCase: 'none', titleColor: O.title,
      labelSpacing: '.6px', labelCase: 'uppercase', radius: '4px'
    },
    /** Towers for agents, subagents and MCP servers; the glass block for a tool; low blocks for resources. */
    mesh(key) {
      switch (key) {
        case 'agent': return tower(28, 56, 22);                                                // the tall amber tower, 78 high
        case 'subagent': return tower(18, 28, 12);                                             // a shorter tower
        case 'mcp': return S.merge(S.prism(6, 15, 34), S.pyramid(6, 15, 14, 34));              // the kiosk's hexagon, as a tower
        case 'tool': return S.box(26, 26, 26);                                                 // the glass block
        case 'resource.file': return S.box(20, 9, 28);                                         // the low grey block
        case 'resource.url': return S.prism(8, 13, 11);
        case 'resource.context': return S.merge(S.box(26, 6, 20), S.box(16, 6, 12, 6));
        case 'stack': return S.merge(S.box(26, 3, 20), S.box(26, 3, 20, 5), S.box(26, 3, 20, 10));
      }
      throw new Error('Skyline look: no mesh for "' + key + '"');
    },
    /** The street in front of the lots, from the space's box (and its two ends when the space gives them): two kerbs
     *  and the dashed centre line, in the ink of the look it is called on (not the outline: that is failed's mark).
     *  Still: it reads nothing but `scene` and its palette. */
    backdrop(scene) {
      const { min, max } = scene.bounds, a = scene.anchors || {}, ink = this.palette.ink;
      const xw = a.west ? a.west[0] : min[0] - 44, xe = a.east ? a.east[0] : max[0] + 44, z0 = min[2];
      const run = z => [[xw, 0, z], [xe, 0, z]];
      return [
        { lines: [run(z0), run(z0 + 120)], color: ink, alpha: .22, width: 1 },
        { lines: [run(z0 + 60)], color: ink, alpha: .14, width: 1, dash: [6, 6] }
      ];
    }
  };

  /* ---------- the space: Skyline ----------
   * One street seen side-on from the pavement opposite. World y is up; the viewer stands at -z. Each session is a
   * tower on its own lot at x = TP * col, z = 0, built of its things a storey each: the resources are the podium at
   * the foot, the tools the shaft above, the subagents the crown above that, and the agent stands on top as the spire.
   * In a section a thing's storey is its slot (a subagent's slot past the agent's 4 is one lower), the "+N" pile is
   * the section's top storey, and a section has a 10-unit setback above it when it has a storey. So a session that has
   * used more is taller, and a new thing raises only what stands above it in its own tower. The MCP servers are
   * stations on a raised rail behind the lots (y 110, z 80), each in the gap right of the tower of its slot, ports
   * facing the viewer. Split towers stands each tower's three sections side by side on a wider lot. */
  const DOCK = -1, PORT_CAP = 8;
  const P = { resource: 26, tool: 32, subagent: 46 }, P_STACK = 18, GAP = 10;
  const HW = { resource: 34, tool: 26, subagent: 20 };
  const RZ = 80, YR = 110, Z_NEAR = -190, Z_FAR = 108;
  const SECTIONS = ['resource', 'tool', 'subagent'];
  const START = { yaw: -0.15, pitch: 0.14 };
  /** The lot pitch, the station's offset in the gap, the lot's half-width, and the sections' x offsets. The pitch is
   *  200 (290 split), not the rule's 150 (260): at 150 the fixed scene stood in the middle half of the canvas. A station
   *  stands at the gap's middle less 80 x tan 0.15, so it falls in the gap at the starting turn. */
  const dims = sep => sep
    ? { TP: 290, SX: 133, LW: 118, DX: { resource: -72, tool: 0, subagent: 72, agent: 72 }, ISO: 124 }
    : { TP: 200, SX: 88, LW: 46, DX: { resource: 0, tool: 0, subagent: 0, agent: 0 }, ISO: 80 };
  /** Which section a node stands in: a pile in the agent's cell is the crown's. */
  const sectionOf = n => n.cls === 'agent' ? 'agent' : n.cls === 'stack' ? (n.floor === 'agent' ? 'subagent' : n.floor) : n.cls;
  const indexOf = n => n.cls === 'subagent' ? (n.slot < 4 ? n.slot : n.slot - 1) : n.slot;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  /** A quadratic Bezier from p through control c to q, as steps + 1 points. */
  const bez = (p, c, q, steps) => {
    const out = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, u = 1 - t;
      out.push([0, 1, 2].map(k => u * u * p[k] + 2 * u * t * c[k] + t * t * q[k]));
    }
    return out;
  };
  /** The screen's right and up at the starting view: where a facing station's port tips stand then. */
  const FB = E.faceBasis(START);
  const hexagon = (cx, cy, cz, r) => { const out = []; for (let i = 0; i < 6; i++) { const a = Math.PI / 6 + i * Math.PI / 3; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a), cz]); } return out; };
  const closed = poly => poly.concat([poly[0]]);
  const square = (x, y, z, hx, hz) => [[x - hx, y, z - hz], [x + hx, y, z - hz], [x + hx, y, z + hz], [x - hx, y, z + hz]];
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 3) + '...' : s);

  look.space = {
    id: 'street',
    words: {
      isolate: { label: 'One tower', title: 'The selected session’s tower alone, with the MCP stations gathered beside it' },
      separate: { label: 'Split towers', title: 'Each tower’s resources, tools and subagents stand side by side on a wider lot' },
      help: 'Arrow keys move the selection: Left and Right through one kind of thing, storey by storey and on to the ' +
        'next tower; Up and Down between kinds in one tower (spire and subagents, the rail’s stations, tools, files). ' +
        'Page Up and Page Down step through everything, Home and End jump to the ends, Escape clears the selection, ' +
        'Enter shows the selected tower alone, Ctrl+Enter opens the selected file or address. A drag slides along the ' +
        'street and climbs, Shift-drag turns a little, Shift with an arrow key slides, plus and minus zoom. Selecting ' +
        'centres it. F frames everything, R goes back to the start.'
    },
    camera: {
      start: { yaw: START.yaw, pitch: START.pitch },
      turn: [-0.40, 0.10], tilt: [0.02, 0.40],
      drag: 'pan', altDrag: 'turn',
      wheel: 'zoom', zoom: [260, 6000],
      select: 'focus'
    },

    layout(input) {
      const { model, selected, isolated, separated, heightOf, palette: pal } = input;
      const d = dims(!!separated), iso = isolated != null;
      const shown = n => !iso || n.col === isolated || n.col === DOCK;

      // Each shown column's sections: how many storeys, whether its pile stands, and so its bases.
      const cols = new Map();
      const colOf = c => { if (!cols.has(c)) cols.set(c, { c, count: { resource: 0, tool: 0, subagent: 0 }, stack: {}, base: {}, h: {}, nodes: [] }); return cols.get(c); };
      const stations = [];
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n)) continue;
        if (n.col === DOCK) { stations.push(n); continue; }
        if (!(n.col >= 0)) continue;
        const t = colOf(n.col), b = sectionOf(n);
        t.nodes.push(n);
        if (n.cls === 'stack') t.stack[b] = true;
        else if (b !== 'agent') t.count[b] = Math.max(t.count[b], indexOf(n) + 1);
      }
      if (iso && isolated >= 0) colOf(isolated);
      for (const t of cols.values()) {
        for (const b of SECTIONS) t.h[b] = t.count[b] * P[b] + (t.stack[b] ? P_STACK : 0);
        const g = b => (t.h[b] > 0 ? GAP : 0);
        if (separated) { t.base = { resource: 0, tool: 0, subagent: 0, agent: t.h.subagent }; }
        else {
          t.base.resource = 0;
          t.base.tool = t.h.resource + g('resource');
          t.base.subagent = t.base.tool + t.h.tool + g('tool');
          t.base.agent = t.base.subagent + t.h.subagent + g('subagent');
        }
        t.x = d.TP * t.c;
      }
      const yOf = (t, n) => {
        const b = sectionOf(n);
        if (b === 'agent') return t.base.agent;
        return t.base[b] + (n.cls === 'stack' ? t.count[b] : indexOf(n)) * P[b];
      };

      // Places.
      const places = new Map(), stationX = new Map();
      let top = 0, xMin = Infinity, xMax = -Infinity;
      for (const t of cols.values()) {
        xMin = Math.min(xMin, t.x - d.LW); xMax = Math.max(xMax, t.x + d.LW);
        for (const n of t.nodes) {
          const y = yOf(t, n);
          places.set(n.id, { at: [t.x + d.DX[sectionOf(n)], y, 0] });
          top = Math.max(top, y + heightOf(n.id));
        }
      }
      for (const n of stations) {
        const x = iso ? d.TP * isolated + d.ISO + 64 * n.slot : d.TP * n.slot + d.SX, h = heightOf(n.id);
        stationX.set(n.id, x);
        places.set(n.id, { at: [x, YR + h / 2, RZ], face: true });
        top = Math.max(top, YR + h);
        xMin = Math.min(xMin, x - 40); xMax = Math.max(xMax, x + 40);
      }
      if (!places.size) return { places };
      const box = { min: [xMin, 0, Z_NEAR], max: [xMax, top + 64, Z_FAR] };
      const X0 = xMin - 44, X1 = xMax + 44;

      // Scenery.
      const ink = pal.ink, accent = pal.accent;
      const lots = [], lotLines = [], posts = [], shell = [], edges = [], kioskPosts = [], texts = [];
      const shellOf = (t, b, into) => {
        const x = t.x + d.DX[b], hw = HW[b], y0 = t.base[b], y1 = y0 + t.h[b];
        for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) into.push([[x + sx * hw, y0, sz * hw], [x + sx * hw, y1, sz * hw]]);
        into.push(closed(square(x, y1, 0, hw, hw)));
      };
      for (const t of cols.values()) {
        const lot = square(t.x, 0, 0, d.LW, 46);
        lots.push(lot); lotLines.push(closed(lot));
        for (const b of SECTIONS) {
          if (!t.h[b]) continue;
          shellOf(t, b, shell);
          const x = t.x + d.DX[b], hw = HW[b], n = t.count[b] + (t.stack[b] ? 1 : 0);
          for (let i = 1; i < n; i++) { const y = t.base[b] + i * P[b]; edges.push([[x - hw, y, -hw], [x + hw, y, -hw]]); }
        }
        const key = model.columns[t.c], agent = key != null ? model.nodes.get('a:' + key) : null;
        const space = agent && typeof agent.space === 'string' ? agent.space.trim() : '';
        if (space) {
          const kx = t.x - 30;
          kioskPosts.push([[kx, 0, -58], [kx, 22, -58]]);
          lots.push(hexagon(kx, 30, -58, 8)); lotLines.push(closed(hexagon(kx, 30, -58, 8)));
          texts.push({ text: cut(space, 22), at: [t.x, 0, -100], color: pal.caption, alpha: .9, size: 10, align: 'center' });
        }
      }
      const scenery = [];
      const push = item => { const list = item.lines || item.fill || item.dots; if (list.length) scenery.push(item); };
      push({ fill: lots, color: pal.panel, alpha: .35 });
      push({ lines: lotLines, color: ink, alpha: pal.floorLine, width: 1 });
      push({ lines: kioskPosts, color: ink, alpha: .35, width: 1 });
      push({ lines: shell, color: ink, alpha: pal.post, width: .8 });
      push({ lines: edges, color: ink, alpha: .18, width: .6 });
      // The rail, its pylons and its ties.
      const ra = X0 + 40, rb = X1 - 40;
      push({ lines: [[[ra, YR, RZ - 6], [rb, YR, RZ - 6]], [[ra, YR, RZ + 6], [rb, YR, RZ + 6]]], color: ink, alpha: .45, width: 1.2 });
      push({ lines: [ra, rb, ...stationX.values()].map(x => [[x, 0, RZ], [x, YR, RZ]]), color: ink, alpha: .3, width: .8 });
      const ties = [];
      for (let x = ra; x <= rb && ties.length < 200; x += 25) ties.push([x, YR, RZ]);
      push({ dots: ties, color: ink, alpha: .35, size: 1.2 });

      // Lit storeys: the storey of every open call's tool, and of every resource it touched; the 60 newest.
      const lit = [];
      for (const [key, s] of model.sessions) {
        const col = model.columns.indexOf(key);
        if (!cols.has(col)) continue;
        for (const [cid, call] of s.calls) {
          lit.push({ id: call.target, t: call.t, cid });
          for (const r of call.touched) lit.push({ id: r, t: call.t, cid });
        }
      }
      lit.sort((a, b) => b.t - a.t || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0));
      const litTool = [], litRes = [], taken = new Set();
      for (const l of lit) {
        if (taken.size >= 60) break;
        const v = model.visibleId(l.id), n = v && model.nodes.get(v), p = n && places.get(v);
        if (!p || taken.has(v) || n.col === DOCK) continue;
        const b = sectionOf(n);
        if (b !== 'tool' && b !== 'resource') continue;
        taken.add(v);
        (b === 'tool' ? litTool : litRes).push(closed(square(p.at[0], p.at[1], 0, HW[b], HW[b])));
      }
      push({ lines: litTool, color: pal.cls.tool, alpha: .85, width: 1.5 });
      push({ lines: litRes, color: pal.cls.resource, alpha: .85, width: 1.5 });

      // The selection: its tower's shell again in the accent, and its own storey; a station, its ground lines.
      const sv = selected ? model.visibleId(selected) : null, sel = sv ? model.nodes.get(sv) : null;
      const selPlaced = !!(sel && places.has(sel.id));
      const ground = [], selLines = [];
      const groundTo = server => {
        for (const key of server.usedBy || []) {
          const t = cols.get(model.columns.indexOf(key));
          if (t) ground.push([[stationX.get(server.id), 0, RZ], [t.x, 0, 46]]);
        }
      };
      if (selPlaced && sel.col !== DOCK) {
        const t = cols.get(sel.col);
        for (const b of SECTIONS) if (t.h[b]) shellOf(t, b, selLines);
        const b = sectionOf(sel);
        if (b !== 'agent') { const p = places.get(sel.id).at; selLines.push(closed(square(p[0], p[1], 0, HW[b], HW[b]))); }
      } else if (selPlaced) groundTo(sel);
      if (iso) for (const n of stations) if (n.usedBy && model.columns[isolated] != null && n.usedBy.has(model.columns[isolated]) && !(selPlaced && sel.id === n.id)) groundTo(n);
      push({ lines: selLines, color: accent, alpha: .8, width: 1.4 });
      push({ lines: ground, color: accent, alpha: .6, width: 1 });

      // Words: the workspace names under the lots, the sections' names on the leftmost tower, and the rail's name.
      scenery.push(...texts);
      const first = [...cols.values()].sort((a, b) => a.c - b.c)[0];
      if (first) {
        const names = { resource: 'RESOURCES', tool: 'TOOLS', subagent: 'SUBAGENTS' };
        for (const b of SECTIONS) if (first.h[b]) {
          const x = first.x + d.DX[b] - HW[b] - 20;
          scenery.push({ text: names[b], at: [x, first.base[b] + 4, -HW[b]], color: pal.caption, alpha: .55, size: 9, align: 'right' });
        }
      }
      scenery.push({ text: 'MCP', at: [ra, YR + 14, RZ], color: pal.caption, alpha: .55, size: 9 });

      // The route's bow index: a call's place among its session's open calls, mod 4.
      const bow = new Map();
      for (const s of model.sessions.values()) { let j = 0; for (const call of s.calls.values()) { for (const id of call.links) bow.set(id, j % 4); j++; } }

      // Selecting slides the view to the node's middle; turn, tilt and distance stay.
      let focus;
      if (selPlaced) {
        const p = places.get(sel.id), m = p.face ? p.at : [p.at[0], p.at[1] + heightOf(sel.id) / 2, p.at[2]];
        focus = { target: [clamp(m[0], box.min[0], box.max[0]), clamp(m[1], 0, box.max[1]), (box.min[2] + box.max[2]) / 2] };
      }

      return {
        places, box, scenery, focus,
        anchors: { west: [X0, 0, Z_NEAR + 60], east: [X1, 0, Z_NEAR + 60] },
        route(item, a, b) {
          const pm = a.middle, qm = b.middle, i = bow.get(item.id) || 0;
          if (item.kind === 'clash') return { points: bez(pm, [(pm[0] + qm[0]) / 2, 8 - (pm[1] + qm[1]) / 2, -260], qm, 14), weight: 1 };
          const ca = a.node.col, cb = b.node.col;
          if (item.kind === 'tool' && ca >= 0) {
            if (separated) return bez(pm, [(pm[0] + qm[0]) / 2, Math.max(pm[1], qm[1]) + 30, -50 - 8 * i], qm, 14);
            return bez(pm, [d.TP * ca + 60 + 8 * i, (pm[1] + qm[1]) / 2, 0], qm, 14);
          }
          if (item.kind === 'touch' && ca >= 0 && cb >= 0) {
            if (separated) return bez(pm, [(pm[0] + qm[0]) / 2, Math.min(pm[1], qm[1]), -90 - 8 * i], qm, 14);
            return bez(pm, [d.TP * cb - 60 - 8 * i, (pm[1] + qm[1]) / 2, 0], qm, 14);
          }
          if (item.kind === 'touch' && ca === DOCK && cb >= 0) {
            const JL = d.TP * (cb - 1) + d.SX, j = [JL, YR + 4, RZ];
            return [pm, [pm[0], YR + 4, RZ], j, ...bez(j, [JL, qm[1], 0], qm, 10).slice(1)];
          }
          if (item.kind === 'mcp' && ca >= 0) {
            const J = d.TP * ca + d.SX;
            let tip = qm;
            if (b.node.cls === 'mcp' && b.node.ports) {
              const p = [...b.node.ports.keys()].indexOf(item.port);
              if (p >= 0 && p < PORT_CAP) {
                const t = -Math.PI / 2 + p * Math.PI / 4, x = 28 * Math.cos(t), y = 28 * Math.sin(t);
                tip = [0, 1, 2].map(k => qm[k] + x * FB.r[k] + y * FB.u[k]);
              }
            }
            return [...bez(pm, [J, pm[1], 0], [J, YR + 4, RZ], 10), [tip[0], YR + 4, RZ], tip];
          }
          return null;
        }
      };
    }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
