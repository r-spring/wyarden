/* Wyarden 3D monitor: the Glasshouse look as the simulated mock-up draws it.
 *
 * From ui-concepts/monitor-3d/look-glasshouse.js in this repository, whose stepped chips and light
 * palette are adapted from Entridir (the Entridir repository, GPL v3), commit 63197c31,
 * nexus-3d/ui-concepts/nexus-worlds-29d4d1/modes-glass-synapse.js.
 * Kept from the mock-up, and what tells it from the live tab's Glasshouse: an agent is a teal stepped
 * tower with a mast and a subagent a blue two-step chip; every class has one colour and no provider
 * has one of its own; and a caption sits on a pale plate.
 *
 * A look is palette, meshes and caption style, and this one carries a space, "Glass cases": its own rule for
 * where a node stands, what is drawn between the nodes and how a call's line runs. See LOOKS.md, "Spaces".
 * Each session is a glass case in its column's bay: agent and subagents on its tray, tools on its left wall,
 * files, addresses and context on its back wall. The MCP servers have a case raised over the middle aisle.
 * Neighbouring sessions of one workspace stand in a larger glass shell with its name. Nothing moves on an event.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  // The space's constants (world units). P: slot pitch in a case; MP: in the MCP case; MY: the MCP case's tray.
  const DOCK = -1, P = 60, MP = 64, MY = 240, CAP = 96, PORT_CAP = 8, TAU = Math.PI * 2;
  const bayX = (p, open) => open ? (p >= 3 ? 380 + (p - 3) * 420 : -320 - (2 - p) * 420)
                                 : (p >= 3 ? 280 + (p - 3) * 300 : -280 - (2 - p) * 300);
  /** A session case's origin, the middle of its floor: by its column alone. Six bays in front, six on a raised step behind. */
  const caseAt = (col, open) => { const t = Math.floor(col / 6); return [bayX(col % 6, open), t * (open ? 160 : 120), t * (open ? 480 : 360)]; };

  /** Where slot `slot` of face `floor` stands in the case at (X, Y, Z), and which way up. */
  function slotPlace(floor, slot, C, O) {
    const [X, Y, Z] = C, c = slot % 3, r = Math.floor(slot / 3);
    if (floor === 'tool') return { at: [X - 98 - O, Y + 175 - r * P, Z + (c - 1) * P - 10], up: [1, 0, 0], forward: [0, 0, 1] };
    if (floor === 'resource') return { at: [X + (c - 1) * P + 10, Y + 175 - r * P, Z + 98 + O], up: [0, 0, -1], forward: [0, 1, 0] };
    return { at: [X + (c - 1) * P, Y, Z + (r - 1) * P] };
  }
  /** A server's slot: in the hall's raised case, or under Step in on the counter in front of the case at Ci. */
  function serverPlace(slot, Ci) {
    const c = slot % 3, r = Math.floor(slot / 3);
    return { at: Ci ? [Ci[0] + (c - 1) * MP, Ci[1], Ci[2] - 260 + (r - 1) * MP] : [(c - 1) * MP, MY, (r - 1) * MP] };
  }

  /** A box's edges as segments: the 7 behind (seen through the glass from the front right) and the 5 in front. */
  function edges(x0, x1, y0, y1, z0, z1) {
    const back = [
      [[x0, y0, z1], [x0, y1, z1]], [[x1, y0, z1], [x1, y1, z1]], [[x0, y0, z0], [x0, y1, z0]],
      [[x0, y0, z1], [x1, y0, z1]], [[x0, y1, z1], [x1, y1, z1]], [[x0, y0, z0], [x0, y0, z1]], [[x0, y1, z0], [x0, y1, z1]]];
    const front = [[[x1, y0, z0], [x1, y1, z0]], [[x0, y0, z0], [x1, y0, z0]], [[x0, y1, z0], [x1, y1, z0]], [[x1, y0, z0], [x1, y0, z1]], [[x1, y1, z0], [x1, y1, z1]]];
    return { back, front, all: back.concat(front) };
  }
  const ring = pts => pts.map((p, i) => [p, pts[(i + 1) % pts.length]]);
  const trayOf = C => [[C[0] - 95, C[1] + .5, C[2] - 95], [C[0] + 95, C[1] + .5, C[2] - 95], [C[0] + 95, C[1] + .5, C[2] + 95], [C[0] - 95, C[1] + .5, C[2] + 95]];
  const sideOf = (C, O) => { const x = C[0] - 99.5 - O; return [[x, C[1] + 20, C[2] - 95], [x, C[1] + 20, C[2] + 95], [x, C[1] + 205, C[2] + 95], [x, C[1] + 205, C[2] - 95]]; };
  const backOf = (C, O) => { const z = C[2] + 99.5 + O; return [[C[0] - 95, C[1] + 20, z], [C[0] + 95, C[1] + 20, z], [C[0] + 95, C[1] + 205, z], [C[0] - 95, C[1] + 205, z]]; };

  /** Where segment p-q enters and leaves the box [lo, hi] (the slab method): the points strictly inside the segment. */
  function pierce(p, q, lo, hi, out) {
    let t0 = -Infinity, t1 = Infinity;
    for (let i = 0; i < 3; i++) {
      const d = q[i] - p[i];
      if (Math.abs(d) < 1e-9) { if (p[i] < lo[i] || p[i] > hi[i]) return; continue; }
      let a = (lo[i] - p[i]) / d, b = (hi[i] - p[i]) / d;
      if (a > b) { const s = a; a = b; b = s; }
      if (a > t0) t0 = a; if (b < t1) t1 = b;
    }
    if (t0 > t1) return;
    for (const t of [t0, t1]) if (t > 1e-6 && t < 1 - 1e-6) out.push([0, 1, 2].map(i => p[i] + (q[i] - p[i]) * t));
  }

  const look = {
    id: 'glasshouse-mockup',
    name: 'Glasshouse mock-up',
    theme: 'light',
    // Five silhouettes and five colours, one for each class. No colour for a provider.
    claims: { classes: true },
    font: "'Segoe UI', system-ui, -apple-system, Arial, sans-serif",
    lineWidth: 1.35,
    glow: false,
    caption: text => text,
    palette: {
      bg: '#f1f4ee', panel: '#e6ece5', line: '#7f9c97', ink: '#12292e', caption: '#1f4046', muted: '#4f6b6a', accent: '#1f7480',
      cls: { agent: '#1f7480', subagent: '#2b5fd0', tool: '#2f7d46', resource: '#6c4bb0', mcp: '#b3541e' },
      state: { needs: '#b87700', failed: '#c8323f', working: '#12292e', unclear: '#6b7c7c', idle: '#6b7c7c', done: '#8d9d9a' },
      clash: '#c8323f',
      // captionBack .84: a caption sits on a plate of the background's colour, as in the mock-up; so it needs no halo.
      fill: .16, solid: .92, floorFill: .07, floorLine: .6, post: .5, captionBack: .84, captionHalo: 0
    },
    /** One silhouette for each class: a tower with a mast, a small step, a braced crate, a sheet, a globe on a plate, a triangle, a hexagon, a pile. */
    mesh(key) {
      switch (key) {
        case 'agent': return S.merge(S.box(40, 7, 32), S.box(28, 6, 22, 7), S.box(16, 6, 12, 13), S.path([[0, 19, 0], [0, 32, 0]]));
        case 'subagent': return S.merge(S.box(22, 5, 18), S.box(12, 5, 10, 5));
        case 'tool': return S.merge(S.box(26, 10, 20), S.path([[-13, 10, -10], [13, 10, 10]]), S.path([[13, 10, -10], [-13, 10, 10]]));
        case 'mcp': return S.merge(S.prism(6, 20, 6), S.prism(6, 11, 6, 6));
        case 'resource.file': return S.merge(S.box(24, 3, 30), S.path([[-7, 3, -8], [7, 3, -8]]), S.path([[-7, 3, -2], [7, 3, -2]]), S.path([[-7, 3, 4], [3, 3, 4]]));
        case 'resource.url': return S.merge(S.box(22, 2, 22), S.ring(10, 14, 'xy', 13), S.ring(10, 14, 'zy', 13));
        case 'resource.context': return S.merge(S.prism(3, 15, 4, 0, -Math.PI / 2), S.ring(6, 3, 'xz', 4));
        case 'stack': return S.merge(S.box(24, 2, 18), S.box(24, 2, 18, 5), S.box(24, 2, 18, 10), S.box(24, 2, 18, 15));
      }
      throw new Error('Glasshouse mock-up look: no mesh for "' + key + '"');
    }
  };

  /* The space: Glass cases. A place is a bay (the session's column), an inner face of its case (the class) and a square
     of that face's nine (the slot). It reads only addresses and the owner's Step in and Open cases: nothing moves on an event. */
  look.space = {
    id: 'cases',
    words: {
      isolate: { label: 'Step in', title: 'The selected session’s case alone, with its MCP servers on a counter in front' },
      separate: { label: 'Open cases', title: 'Every case opens out, its walls swung away from its floor, and the bays move apart' },
      help: 'Arrow keys move the selection: Left and Right along one class from case to case, Up and Down from a case’s ' +
        'floor to the MCP servers, its left wall, its back wall. Page Up and Page Down step through everything, Home and ' +
        'End jump to the ends. Enter steps into the selected session’s case, Escape steps out or clears the selection, ' +
        'Ctrl+Enter opens the selected file or address. A drag or Shift with an arrow walks round the front of the cases, ' +
        'Shift-drag pans, the wheel or plus and minus zoom, F frames everything, R goes back to the start.'
    },
    camera: {
      start: { yaw: -0.15, pitch: 0.40 },
      turn: [-1.45, -0.12], tilt: [0.12, 1.25],          // round the front of the hall, never behind the cases
      drag: 'turn', altDrag: 'pan', wheel: 'zoom', zoom: [260, 14000],
      select: 'none'                                     // selecting outlines the cases; the view stays
    },
    layout(input) {
      const { model, selected, separated } = input, open = !!separated, O = open ? 60 : 0;
      const iso = input.isolated == null ? null : input.isolated, Ci = iso == null ? null : caseAt(iso, open);
      const pal = input.palette || look.palette, cls = pal.cls;
      const places = new Map();

      // Places: walk the nodes, so a pile left in a column whose session has gone is placed too.
      const used = new Set();
      for (const n of model.nodes.values()) {
        if (n.folded) continue;
        if (n.col === DOCK) { places.set(n.id, serverPlace(n.slot, Ci)); continue; }
        used.add(n.col);
        if (iso != null && n.col !== iso) continue;
        places.set(n.id, slotPlace(n.floor, n.slot, caseAt(n.col, open), O));
      }
      model.columns.forEach((key, i) => { if (key != null) used.add(i); });
      const cols = [...used].sort((a, b) => a - b), shown = iso == null ? cols : [iso];

      // The agent of a column, with guards: a miss gives null and never throws.
      const agentOf = i => { const key = model.columns[i], s = key != null && model.sessions.get(key); return s ? model.nodes.get(s.agentId) || null : null; };
      const nameOf = i => { const ag = agentOf(i); return ag && typeof ag.space === 'string' ? ag.space.trim() : ''; };
      const opened = (col, floor) => {
        for (const n of model.nodes.values()) if (n.col === col && n.floor === floor && !n.folded && n.open > 0) return true;
        return false;
      };

      // The box to frame.
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      const grow = (a, b) => { for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], a[i]); hi[i] = Math.max(hi[i], b[i]); } };
      for (const col of shown) { const [X, Y, Z] = caseAt(col, open); grow([X - 120 - O, Y, Z - 120], [X + 120, Y + 360, Z + 120 + O]); }
      if (Ci) grow([Ci[0] - 120, Ci[1], Ci[2] - 380], [Ci[0] + 120, Ci[1] + 280, Ci[2] - 140]);
      else grow([-120, 0, -120], [120, 360, 120]);
      const box = { min: lo, max: hi };

      // The MCP case in the hall, or the counter under Step in, as [lo, hi].
      const mcpBox = Ci ? [[Ci[0] - 100, Ci[1], Ci[2] - 360], [Ci[0] + 100, Ci[1] + 100, Ci[2] - 160]] : [[-100, 240, -100], [100, 320, 100]];
      const mcpE = edges(mcpBox[0][0], mcpBox[1][0], mcpBox[0][1], mcpBox[1][1], mcpBox[0][2], mcpBox[1][2]);
      const caseE = C => edges(C[0] - 100, C[0] + 100, C[1], C[1] + 210, C[2] - 100, C[2] + 100);
      const caseBox = C => [[C[0] - 100, C[1], C[2] - 100], [C[0] + 100, C[1] + 210, C[2] + 100]];

      // Workspace shells: runs of neighbouring bays, one tier and one side of the aisle, with one name.
      const shells = [];
      if (iso == null) {
        for (const start of [0, 3, 6, 9]) {
          let run = null;
          for (let i = start; i < start + 3; i++) {
            const name = model.columns[i] != null ? nameOf(i) : '';
            if (name && run && run.name === name) { run.cols.push(i); continue; }
            if (run) shells.push(run);
            run = name ? { name, cols: [i] } : null;
          }
          if (run) shells.push(run);
        }
      } else if (nameOf(iso) && model.columns[iso] != null) shells.push({ name: nameOf(iso), cols: [iso] });
      for (const sh of shells) {
        const a = caseAt(sh.cols[0], open), b = caseAt(sh.cols[sh.cols.length - 1], open);
        sh.lo = [a[0] - 120 - O, a[1], a[2] - 120]; sh.hi = [b[0] + 120, a[1] + 230, a[2] + 120 + O];
        sh.e = edges(sh.lo[0], sh.hi[0], sh.lo[1], sh.hi[1], sh.lo[2], sh.hi[2]);
        sh.busy = sh.cols.some(i => { const ag = agentOf(i); return !!(ag && ag.open > 0); });
      }
      const shellOf = col => shells.find(sh => sh.cols.includes(col)) || null;

      // The scenery, in the order it is drawn.
      const trays = [], sides = [], backs = [], backE = [], frontE = [], trayL = [], sideL = [], backL = [], hinges = [], heavy = [];
      const foot = [], frame = [], slotDots = [];
      for (const col of shown) {
        const C = caseAt(col, open), ag = agentOf(col);
        const tr = trayOf(C), sd = sideOf(C, O), bk = backOf(C, O);
        trays.push(tr); sides.push(sd); backs.push(bk);
        trayL.push(...ring(tr)); sideL.push(...ring(sd)); backL.push(...ring(bk));
        if (!open) { const e = caseE(C); backE.push(...e.back); frontE.push(...e.front); }
        else {
          for (const s of [-1, 1]) {
            hinges.push([[C[0] - 100, C[1], C[2] + s * 95], [C[0] - 159.5, C[1] + 20, C[2] + s * 95]]);
            hinges.push([[C[0] + s * 95, C[1], C[2] + 100], [C[0] + s * 95, C[1] + 20, C[2] + 159.5]]);
          }
        }
        if (ag && ag.open > 0) { heavy.push(...ring(tr)); if (!open) heavy.push(...caseE(C).all); }
        if (opened(col, 'tool')) heavy.push(...ring(sd));
        if (opened(col, 'resource')) heavy.push(...ring(bk));
        for (const floor of ['agent', 'tool', 'resource']) {
          const cell = model.cells.get(col + '|' + floor);
          for (let i = 0; i < 9; i++) {
            if (floor === 'agent' && i === 4) continue;
            if (cell && cell.slots[i] != null) continue;
            const pl = slotPlace(floor, i, C, O);
            slotDots.push(floor === 'agent' ? pl.at : floor === 'tool' ? [pl.at[0] + 1, pl.at[1], pl.at[2]] : [pl.at[0], pl.at[1], pl.at[2] - 1]);
          }
        }
      }
      { const cell = model.cells.get(DOCK + '|mcp');
        for (let i = 0; i < 9; i++) if (!cell || cell.slots[i] == null) slotDots.push(serverPlace(i, Ci).at); }
      const mcpBusy = [...model.nodes.values()].some(n => n.col === DOCK && !n.folded && n.open > 0);
      if (mcpBusy) heavy.push(...mcpE.all);
      const mcpTray = Ci ? [[Ci[0] - 95, Ci[1] + .5, Ci[2] - 355], [Ci[0] + 95, Ci[1] + .5, Ci[2] - 355], [Ci[0] + 95, Ci[1] + .5, Ci[2] - 165], [Ci[0] - 95, Ci[1] + .5, Ci[2] - 165]]
                         : [[-95, MY + .5, -95], [95, MY + .5, -95], [95, MY + .5, 95], [-95, MY + .5, 95]];
      backE.push(...mcpE.back); frontE.push(...mcpE.front);
      const backRow = cols.some(c => c >= 6);
      if (iso == null) {
        // The empty bays' footprints, where the next sessions will stand; the back row's once it is in use.
        for (let i = 0; i < (backRow ? 12 : 6); i++) if (!used.has(i)) {
          const [X, Y, Z] = caseAt(i, open);
          foot.push([[X - 100, Y, Z - 100], [X + 100, Y, Z - 100], [X + 100, Y, Z + 100], [X - 100, Y, Z + 100], [X - 100, Y, Z - 100]]);
        }
        if (backRow) { const w = open ? 1340 : 1000; frame.push(...edges(-w, w, 0, open ? 160 : 120, open ? 360 : 240, open ? 660 : 480).all); }
        for (const x of [-100, 100]) for (const z of [-100, 100]) frame.push([[x, MY, z], [x, 0, z]]);
      }
      const shellBack = [], shellFront = [], shellHeavy = [];
      for (const sh of shells) { shellBack.push(...sh.e.back); shellFront.push(...sh.e.front); if (sh.busy) shellHeavy.push(...sh.e.all); }

      // What selecting lights: the node's compartment, its case and its shell; a server lights its case and its users' cases.
      const lit = [], chosen = selected ? model.nodes.get(selected) : null;
      if (chosen && places.has(chosen.id)) {
        const caseLines = col => { const C = caseAt(col, open); return open ? ring(trayOf(C)).concat(ring(sideOf(C, O)), ring(backOf(C, O))) : caseE(C).all; };
        if (chosen.col === DOCK) {
          lit.push(...mcpE.all);
          if (chosen.cls === 'mcp' && chosen.usedBy) for (const key of chosen.usedBy) {
            const s = model.sessions.get(key);
            if (s && s.col != null && s.col >= 0 && shown.includes(s.col)) lit.push(...caseLines(s.col));
          }
        } else {
          const C = caseAt(chosen.col, open);
          lit.push(...ring(chosen.floor === 'tool' ? sideOf(C, O) : chosen.floor === 'resource' ? backOf(C, O) : trayOf(C)));
          lit.push(...caseLines(chosen.col));
          const sh = shellOf(chosen.col);
          if (sh) lit.push(...sh.e.all);
        }
      }

      // Routes. One helper gives a line's points, for the engine's route and for the pierce dots, so a dot lies on the line.
      const zOf = node => caseAt(node.col, open);
      const legs = (item, a, b) => {
        if (item.kind === 'mcp') {
          const [X, Y, Z] = zOf(a.node), A = [X + 30, Y + 240, Z - 30], p = b.port || b.middle;
          return Ci ? [a.middle, A, p] : [a.middle, A, [p[0], MY + 60, p[2]], p];
        }
        if (item.kind === 'touch') {
          if (a.node.col !== DOCK) return null;
          const [, Y, Z] = zOf(b.node), s = a.middle, [rx, ry] = b.middle;
          return [s, [s[0], Ci ? Y + 240 : MY + 60, s[2]], [rx, Y + 240, Z + 48], [rx, ry, Z + 48], b.middle];
        }
        if (item.kind === 'clash') {
          const [, Ya, Za] = zOf(a.node), [, Yb, Zb] = zOf(b.node), top = Math.max(Ya, Yb) + 350;
          const [xa, ya] = a.middle, [xb, yb] = b.middle;
          return [a.middle, [xa, ya, Za + 48], [xa, top, Za + 48], [(xa + xb) / 2, top, (Za + Zb) / 2 + 48], [xb, top, Zb + 48], [xb, yb, Zb + 48], b.middle];
        }
        return null;
      };

      // The pierce dots: where each line passes a pane. Ends are built as the engine builds them.
      const panes = [mcpBox].concat(shells.map(sh => [sh.lo, sh.hi]), open ? [] : shown.map(col => caseBox(caseAt(col, open))));
      const endFor = (id, item, isB) => {
        const node = model.nodes.get(id), pl = places.get(id);
        if (!node || !pl) return null;
        const up = pl.up || [0, 1, 0], h = input.heightOf(id) / 2, middle = pl.at.map((v, i) => v + up[i] * h);
        let port = null;
        if (isB && item.kind === 'mcp' && node.cls === 'mcp' && node.ports) {
          const i = [...node.ports.keys()].indexOf(item.port);
          if (i >= 0 && i < PORT_CAP) { const t = -Math.PI / 2 + i / PORT_CAP * TAU; port = [pl.at[0] + 28 * Math.cos(t), pl.at[1] + h, pl.at[2] + 28 * Math.sin(t)]; }
        }
        return { node, middle, port };
      };
      const dots = { tool: [], mcp: [], touch: [], clash: [] };
      let count = 0;
      const pierceAll = (item, from, to) => {
        if (count >= CAP) return;
        const va = model.visibleId(from), vb = model.visibleId(to);
        if (va === vb) return;
        const a = endFor(va, item, false), b = endFor(vb, item, true);
        if (!a || !b) return;
        const pts = legs(item, a, b) || [a.middle, b.middle], found = [];
        for (let i = 1; i < pts.length; i++) for (const pane of panes) pierce(pts[i - 1], pts[i], pane[0], pane[1], found);
        const into = dots[item.kind];
        if (into) for (const p of found) if (count < CAP) { into.push(p); count++; }
      };
      for (const link of model.links.values()) pierceAll(link, link.from, link.to);
      for (const arc of model.arcs.values()) pierceAll({ id: arc.id, kind: 'clash', a: arc.a, b: arc.b }, arc.a, arc.b);

      const scenery = [];
      const put = item => { const list = item.lines || item.fill || item.dots; if (list && list.length) scenery.push(item); };
      put({ fill: trays, color: cls.agent, alpha: .07 });
      put({ fill: sides, color: cls.tool, alpha: .07 });
      put({ fill: backs, color: cls.resource, alpha: .07 });
      put({ fill: [mcpTray], color: cls.mcp, alpha: .07 });
      put({ lines: foot, color: pal.line, alpha: .25, width: 1, dash: [3, 5] });
      put({ lines: frame, color: pal.line, alpha: .35, width: 1 });
      put({ lines: shellBack, color: pal.line, alpha: .5, width: .8 });
      put({ lines: backE, color: pal.line, alpha: .6, width: 1 });
      put({ lines: trayL, color: cls.agent, alpha: .6, width: 1 });
      put({ lines: sideL, color: cls.tool, alpha: .6, width: 1 });
      put({ lines: backL, color: cls.resource, alpha: .6, width: 1 });
      put({ lines: ring(mcpTray), color: cls.mcp, alpha: .6, width: 1 });
      put({ lines: hinges, color: pal.line, alpha: .6, width: 1, dash: [3, 4] });
      put({ dots: slotDots, color: pal.line, alpha: .35, size: 1.6 });
      put({ lines: shellFront, color: pal.line, alpha: .35, width: .8 });
      put({ lines: frontE, color: pal.line, alpha: .45, width: .8 });
      put({ lines: heavy, color: pal.line, alpha: .95, width: 2.4 });
      put({ lines: shellHeavy, color: pal.line, alpha: .9, width: 1.8 });
      put({ lines: lit, color: pal.caption, alpha: 1, width: 2 });
      put({ dots: dots.tool, color: cls.tool, alpha: .9, size: 2.4 });
      put({ dots: dots.mcp, color: cls.mcp, alpha: .9, size: 2.4 });
      put({ dots: dots.touch, color: cls.resource, alpha: .9, size: 2.4 });
      put({ dots: dots.clash, color: pal.muted, alpha: .9, size: 2.4 });
      scenery.push({ label: 'MCP SERVERS', at: Ci ? [Ci[0] - 100, Ci[1] + 108, Ci[2] - 360] : [-100, 328, -100], kind: 'title', color: cls.mcp });
      for (const sh of shells) {
        const text = sh.name.length > 28 ? sh.name.slice(0, 27) + '…' : sh.name;
        scenery.push({ label: text, at: [sh.lo[0], sh.lo[1] + 236, sh.lo[2]], end: [sh.hi[0], sh.lo[1] + 236, sh.lo[2]], kind: 'name' });
      }

      return {
        places, box, scenery,
        route(item, a, b) { return legs(item, a, b); },
        view: iso != null ? { yaw: -0.785, pitch: 0.45 } : undefined
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
