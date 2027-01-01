/* Wyarden 3D monitor: Paper dark (Star Chart) look. Dark ground, cream ink, dome star-chart space. */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes, K = E.spaceKit;

  const GROUND = '#1a1916', INK = '#f3f0e8', QUIET = '#a19e98';
  const SERIF = "Palatino, 'Palatino Linotype', 'Iowan Old Style', Georgia, serif";
  const R = 3000, TILT = .60, LEAN = .36, PU = 440, PV = 610, SPREAD = 1.4, DEG = Math.PI / 180;
  const MID = [-.5, .5, -1.5, 1.5, -2.5, 2.5];
  const CT = Math.cos(TILT), ST = Math.sin(TILT), CL = Math.cos(LEAN), SL = Math.sin(LEAN);
  const FIGURE = {
    agent: [[-36, 112], [40, 120], [-112, 136], [114, 146], [0, 0], [-140, 214], [-66, 236], [10, 252], [86, 232]],
    tool: [[-72, 16], [74, 8], [-140, 44], [144, 36], [-106, -52], [110, -60], [-180, -24], [184, -30], [-176, 104]],
    resource: [[-38, -120], [40, -128], [-114, -140], [118, -150], [-74, -214], [4, -206], [82, -228], [-150, -232], [158, -252]]
  };
  const PARENT = {
    agent: { 0: 'a', 1: 'a', 2: 0, 3: 1, 5: 2, 6: 0, 7: 1, 8: 3 },
    tool: { 0: 'a', 1: 'a', 2: 0, 3: 1, 4: 0, 5: 1, 6: 4, 7: 5, 8: 2 },
    resource: { 0: 'a', 1: 'a', 2: 0, 3: 1, 4: 0, 5: 1, 6: 3, 7: 4, 8: 6 }
  };
  const BX = [-42, 42, -126, 126, -210, 210, -294, 294];

  const rot = v => [v[0], v[1] * CT + v[2] * ST, -v[1] * ST + v[2] * CT];
  const world = (X, Y) => { const a = X / R, b = Y / R; return rot([Math.sin(a) * Math.cos(b) * R, Math.sin(b) * R, Math.cos(a) * Math.cos(b) * R]); };
  function frameAt(X, Y) {
    const a = X / R, b = Y / R, sa = Math.sin(a), ca = Math.cos(a), sb = Math.sin(b), cb = Math.cos(b);
    const right = rot([ca, 0, -sa]), t = rot([-sa * sb, cb, -ca * sb]), n = rot([-sa * cb, -sb, -ca * cb]);
    return { right, t, up: [0, 1, 2].map(i => CL * t[i] + SL * n[i]), forward: [0, 1, 2].map(i => SL * t[i] - CL * n[i]) };
  }
  const patchCentre = (col, sep) => [sep * MID[col % 6] * PU, sep * -PV * Math.floor(col / 6)];
  const sigma = col => (col % 2 === 1 ? -1 : 1);
  function chartOf(n, sep, ix, iy) {
    if (n.col < 0) {
      if (n.slot >= 0 && n.slot < 8) { const x = BX[n.slot]; return [sep * (x + ix), sep * (370 - x * x / 2400 + iy)]; }
      return [sep * ix, sep * (440 + iy)];
    }
    const uv = (FIGURE[n.floor] || FIGURE.resource)[n.slot] || [0, -280], c = patchCentre(n.col, sep);
    return [c[0] + sep * sigma(n.col) * uv[0], c[1] + sep * uv[1]];
  }
  function sideOf(n) {
    if (n.cls === 'agent') return 0;
    if (n.col < 0) return n.slot >= 0 && n.slot < 8 ? Math.sign(BX[n.slot]) : 0;
    const u = sigma(n.col) * ((FIGURE[n.floor] || FIGURE.resource)[n.slot] || [0, 0])[0];
    return u < -20 ? -1 : u > 20 ? 1 : 0;
  }
  function rectOf(cols, sep, isolated) {
    if (isolated != null) { const c = patchCentre(isolated, sep); return [c[0] - 322 * sep, c[0] + 322 * sep, c[1] - 310 * sep, c[1] + 470 * sep]; }
    let x0 = -322, x1 = 322, row = 0;
    for (const col of cols.length ? cols : [0]) { x0 = Math.min(x0, MID[col % 6] * PU - 220); x1 = Math.max(x1, MID[col % 6] * PU + 220); row = Math.max(row, Math.floor(col / 6)); }
    return [sep * x0, sep * x1, sep * (-PV * row - 370), sep * 590];
  }
  const aimAt = p => { const d = Math.hypot(p[0], p[1], p[2]); return { yaw: Math.atan2(p[0], p[2]), pitch: -Math.asin(p[1] / d) }; };
  const halton = (i, base) => { let f = 1, r = 0; while (i > 0) { f /= base; r += f * (i % base); i = Math.floor(i / base); } return r; };
  const chartLine = (f, steps) => Array.from({ length: steps + 1 }, (_, i) => { const p = f(i / steps); return world(p[0], p[1]); });
  const NET = [];
  for (let j = -9; j <= 9; j++) NET.push(chartLine(s => [j * 5 * DEG * R, (-35 + 60 * s) * DEG * R], 6));
  for (let i = -7; i <= 5; i++) NET.push(chartLine(s => [(-45 + 90 * s) * DEG * R, i * 5 * DEG * R], 18));
  const SKY = [K.circle([0, 0, 0], R, 72), [[-60, R, 0], [60, R, 0]], [[0, R, -60], [0, R, 60]]];
  const FIELD = Array.from({ length: 120 }, (_, i) => [(-45 + 90 * halton(i + 1, 2)) * DEG * R, (-35 + 60 * halton(i + 1, 3)) * DEG * R]);
  const nameOf = n => (typeof n.space === 'string' && n.space.trim()) || (typeof n.ws === 'string' && n.ws.replace(/[\\/]+$/, '').split(/[\\/]/).pop()) || String(n.kind || 'session');

  const look = {
    id: 'paper-dark', name: 'Star Chart', themeName: 'Paper dark', themes: ['orbital', 'paper'], theme: 'dark',
    claims: {}, font: SERIF, lineWidth: .8, glow: false, caption: t => t,
    palette: {
      bg: GROUND, panel: GROUND, line: INK, ink: INK, caption: INK, muted: QUIET, accent: INK,
      cls: { agent: INK, subagent: INK, tool: INK, resource: INK, mcp: INK },
      state: { needs: INK, failed: INK, working: INK, unclear: INK, idle: INK, done: INK },
      clash: INK, fill: .04, solid: .92, floorFill: 0, floorLine: .5, post: .18, captionBack: 0, captionHalo: .9
    },
    page: {
      ui: SERIF, headFont: SERIF, titleFont: SERIF, titleStyle: 'normal', titleWeight: '500', titleSize: '20px',
      titleSpacing: '-0.03em', titleCase: 'none', titleColor: INK, labelSpacing: '0px', labelCase: 'none', radius: '0px'
    },
    backdrop(scene) {
      if (scene.anchors && scene.anchors.plate) return [];
      const { min, max } = scene.bounds, pal = this.palette, x0 = min[0] - 40, x1 = max[0] + 40, z = max[2] + 30, y = max[1] + 45;
      return [
        { text: 'Wyarden', at: [x0, y + 10, z], color: pal.ink, alpha: 1, size: 40, align: 'left' },
        { lines: [[[x0, y, z], [x1, y, z]]], color: pal.line, alpha: .9, width: .7 }
      ];
    },
    mesh: key => S.paperMesh(key, 'Paper dark'),
    space: {
      id: 'star-chart',
      words: {
        isolate: { label: 'Constellation', title: 'The selected star’s constellation alone, with the MCP servers brought above it' },
        separate: { label: 'Spread stars', title: 'Every constellation and the servers’ arc stand 1.4 times farther apart' },
        help: 'Plus and minus zoom. Shift with an arrow ' +
          'key turns your head a step. Left and Right go through one class, constellation by constellation; Up and Down go ' +
          'from the agents and subagents to the MCP servers, the tools and the files. Selecting a star turns your head to it. ' +
          'Page Up and Page Down step through everything, Home and End go to the ends. Enter shows the constellation alone, ' +
          'Escape comes back. F fits the sky, R resets the view.'
      },
      camera: { start: { yaw: 0, pitch: -.6367 }, turn: 'free', tilt: [-1.40, .20], drag: 'look', altDrag: 'look', wheel: 'widen', lens: [.30, 6], zoom: [0, 0], select: 'focus' },
      layout({ model, selected, isolated, separated, heightOf, palette }) {
        const LINE = palette.line, ink = palette.ink, quiet = palette.muted, SEP = separated ? SPREAD : 1, iso = isolated != null;
        const IX = iso ? MID[isolated % 6] * PU : 0, IY = iso ? -PV * Math.floor(isolated / 6) : 0;
        const places = new Map(), chart = new Map(), mid = new Map(), slotOf = new Map(), agents = [], cols = new Set(), standing = new Set();
        for (const n of model.nodes.values()) {
          if (n.folded) continue;
          if (n.col >= 0) standing.add(n.col);
          if (iso && n.col !== isolated && n.col >= 0) continue;
          const [X, Y] = chartOf(n, SEP, IX, IY), f = frameAt(X, Y), at = world(X, Y);
          places.set(n.id, { at, up: f.up, forward: f.forward, side: sideOf(n) });
          chart.set(n.id, [X, Y]); mid.set(n.id, K.add(at, f.up, heightOf(n.id) / 2));
          if (n.col >= 0) { cols.add(n.col); slotOf.set(n.col + ':' + n.floor + ':' + n.slot, n.id); }
          if (n.cls === 'agent') agents.push(n);
        }
        const all = rectOf([...standing], SEP, null), [x0, x1, y0, y1] = iso ? rectOf([], SEP, isolated) : all, xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
        const fit = [[x0, y0], [xm, y0], [x1, y0], [x0, ym], [x1, ym], [x0, y1], [xm, y1], [x1, y1]].map(p => world(p[0], p[1]));
        const centre = world(xm, ym), aim = aimAt(centre);
        const borders = [], figure = [], rays = [], field = [], names = [];
        const patches = [...cols].map(col => { const c = patchCentre(col, SEP); return [c[0] - 220 * SEP, c[0] + 220 * SEP, c[1] - 310 * SEP, c[1] + 300 * SEP]; });
        for (const [px0, px1, py0, py1] of patches) borders.push(
          chartLine(s => [px0 + (px1 - px0) * s, py1], 4), chartLine(s => [px1, py1 + (py0 - py1) * s], 3),
          chartLine(s => [px1 + (px0 - px1) * s, py0], 4), chartLine(s => [px0, py0 + (py1 - py0) * s], 3));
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
            const a = k * Math.PI / 4, r0 = k % 2 === 0 ? 30 : 28, r1 = k % 2 === 0 ? 46 : 38;
            const d = [0, 1, 2].map(i => Math.cos(a) * f.t[i] + Math.sin(a) * f.right[i]);
            rays.push([K.add(m, d, r0), K.add(m, d, r1)]);
          }
          const c = patchCentre(n.col, SEP);
          names.push({ text: nameOf(n), at: world(c[0], c[1] - 296 * SEP), color: ink, alpha: .85, size: 11, align: 'center' });
        }
        const arc = chartLine(s => { const x = -322 + 644 * s; return [SEP * (x + IX), SEP * (370 - x * x / 2400 + IY)]; }, 12);
        const head = [all[0] - 20, all[1] + 20, SEP * 470, SEP * 580], band = [SEP * (-340 + IX), SEP * (340 + IX), SEP * (320 + IY), SEP * (470 + IY)];
        const inside = (p, r) => p[0] >= r[0] && p[0] <= r[1] && p[1] >= r[2] && p[1] <= r[3];
        for (const p of FIELD) if (!patches.some(r => inside(p, r)) && !inside(p, band) && !inside(p, head)) field.push(world(p[0], p[1]));
        const scenery = K.nonEmpty([
          { lines: NET, color: LINE, alpha: .10, width: .5 }, { lines: SKY, color: LINE, alpha: .45, width: .7 },
          { lines: borders, color: LINE, alpha: .35, width: .6, dash: [3, 4] }, { lines: figure, color: LINE, alpha: .30, width: .6 },
          { lines: rays, color: LINE, alpha: .85, width: .9 }, { lines: [arc], color: LINE, alpha: .40, width: .6, dash: [2, 5] },
          { lines: [chartLine(s => [all[0] + (all[1] - all[0]) * s, SEP * 480], 8)], color: LINE, alpha: .90, width: .7 },
          { dots: field, color: LINE, alpha: .30, size: .6 },
          { text: 'Wyarden', at: world(all[0], SEP * 492), color: ink, alpha: 1, size: 40, align: 'left' },
          { text: 'MCP servers', at: world(SEP * (-340 + IX), SEP * (342 + IY)), color: quiet, alpha: .9, size: 11, align: 'right' },
          ...names
        ]);
        const chosen = selected && mid.get(selected);
        return {
          places, scenery, fit, box: K.box(fit), center: centre, anchors: { plate: world(all[0], SEP * 492) },
          lit: agents.map(n => n.id), view: { target: [0, 0, 0], distance: 0, yaw: aim.yaw, pitch: aim.pitch },
          focus: chosen ? aimAt(chosen) : undefined,
          route(item, a, b) {
            if (item.kind !== 'mcp' && item.kind !== 'clash') return null;
            const A = chart.get(a.id), B = chart.get(b.id);
            if (!A || !B) return null;
            const Xm = (A[0] + B[0]) / 2;
            if (item.kind === 'mcp') return K.quad(a.middle, world(Xm, Math.max(A[1], B[1]) + 100 * SEP), b.port || b.middle, 15);
            return K.quad(a.middle, world(Xm, Math.min(A[1], B[1]) - 100 * SEP), b.middle, 14);
          }
        };
      }
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
