/* Wyarden 3D monitor: Lattice look. Adapted from Entridir (GPL v3), commit 63197c31, nexus-lattice-29d4d1/scene.js & style.css. */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes, K = E.spaceKit;

  const DEG = Math.PI / 180, LIFT = 36, ROW = 62, HUB = 260, TOP = 96, RINGS = 150;
  const ORDER = [11, 10, 0, 9, 1, 8, 2, 7, 3, 6, 4, 5], DOCKORDER = [0, 4, 2, 6, 1, 5, 3, 7], BANDS = ['agent', 'tool', 'resource'];
  const UI_FONT = "'Cascadia Code', 'SFMono-Regular', Consolas, 'Liberation Mono', monospace";
  const P = (r, deg, y) => [r * Math.sin(deg * DEG), y, -r * Math.cos(deg * DEG)];
  const phiC = col => 15 + 30 * ORDER[((col % 12) + 12) % 12];
  const turnTo = (a, b) => ((((b - a) % 360) + 540) % 360) - 180;
  const sign = v => (v >= 0 ? 1 : -1);
  const arc = (r, from, to, y = 0) => {
    const span = turnTo(from, to), n = Math.min(24, Math.max(1, Math.ceil(Math.abs(span) / 2.5)));
    return Array.from({ length: n }, (_, i) => P(r, from + span * (i + 1) / n, y));
  };
  function lantern(r) {
    const vertices = [], lines = [];
    for (let i = 0; i < 16; i++) { const a = i * Math.PI / 8; vertices.push([Math.cos(a) * r, r + Math.sin(a) * r, 0]); lines.push([i, (i + 1) % 16]); }
    vertices.push([0, r, -r * .7], [0, r, r * .7]);
    for (let i = 0; i < 16; i += 4) lines.push([i, 16], [i, 17]);
    return { vertices, lines };
  }
  const cube = (r, y) => S.box(r * 1.4, r * 1.4, r * 1.4, y);

  const look = {
    id: 'lattice', name: 'Lattice', themeName: 'Lattice', themes: ['orbital', 'glasshouse'], theme: 'dark',
    claims: {}, font: "Consolas, 'Cascadia Code', 'SFMono-Regular', 'Liberation Mono', monospace",
    lineWidth: 1, glow: true, caption: t => t.toUpperCase(),
    page: {
      ui: UI_FONT, headFont: UI_FONT, titleFont: "'Segoe UI', Arial, sans-serif", titleWeight: '500', titleSize: '18px',
      titleSpacing: '6px', titleCase: 'uppercase', titleColor: '#e3f9fd', titleStyle: 'normal', labelSpacing: '1.25px', labelCase: 'uppercase', radius: '2px'
    },
    palette: {
      bg: '#06111c', panel: '#07121b', line: '#19313d', ink: '#e3f9fd', caption: '#cce6ec', muted: '#7697a8', accent: '#61e5f5',
      cls: { agent: '#61e5f5', subagent: '#97d6ee', tool: '#7ee6ab', resource: '#a09aff', mcp: '#ffb36a' },
      floor: { resource: '#cf9bff', mcp: '#ffd48a' },
      state: { needs: '#ffce7b', failed: '#ff647f', working: '#e2fbff', unclear: '#a6ccd4', idle: '#7697a8', done: '#638493' },
      clash: '#ff647f', ground: { shape: 'round', at: [.5, .75], stops: [[0, '#0b2630'], [.45, '#06111c'], [.95, '#030910']] },
      captionNode: true, decor: ['#174251', '#28566b', '#527e90'],
      fill: 0, solid: 0, floorFill: 0, floorLine: .4, post: .45, captionBack: 0, captionHalo: .8
    },
    mesh(key) {
      if (key === 'agent') return S.octahedron(22);
      if (key === 'subagent') return S.octahedron(12);
      if (key === 'tool') return cube(15);
      if (key === 'mcp') return lantern(22);
      if (key === 'stack') return S.merge(cube(12), cube(12, 18), cube(12, 36));
      if (key === 'resource.file' || key === 'resource.url' || key === 'resource.context') return lantern(15);
      throw new Error('Lattice look: no mesh for "' + key + '"');
    },
    backdrop(scene) {
      const pal = this.palette, hub = scene.anchors && scene.anchors.hub;
      const rings = (at, k = 1) => [
        { lines: [E.strokes.ring(at, 92 * k, 64)], color: pal.accent, alpha: .3, width: .7 },
        { lines: [E.strokes.ring(at, 100 * k, 64)], color: pal.accent, alpha: .12, width: .7 },
        { lines: [E.strokes.ring(at, 260 * k, 64)], color: E.decor(pal, 1), alpha: .18, width: .7 }
      ];
      if (Array.isArray(hub) && hub.length === 3 && hub.every(Number.isFinite)) return rings(hub);
      const { min, max } = scene.bounds, y = min[1] - 18;
      const cx = Math.round((min[0] + max[0]) / 2 / 50) * 50, cz = Math.round((min[2] + max[2]) / 2 / 50) * 50;
      const hx = Math.ceil(((max[0] - min[0]) / 2 + 300) / 200) * 200, hz = Math.ceil(((max[2] - min[2]) / 2 + 450) / 200) * 200;
      const faint = [], strong = [];
      for (let i = -hx; i <= hx; i += 50) (i % 200 === 0 ? strong : faint).push([[cx + i, y, cz - hz], [cx + i, y, cz + hz]]);
      for (let i = -hz; i <= hz; i += 50) (i % 200 === 0 ? strong : faint).push([[cx - hx, y, cz + i], [cx + hx, y, cz + i]]);
      const zone = (text, x, z, align = 'center') => ({ text, at: [x, y + 5, z], color: E.decor(pal, 2), alpha: .45, size: 9, align });
      return [
        { lines: faint, color: E.decor(pal, 0), alpha: .18, width: .5 }, { lines: strong, color: E.decor(pal, 0), alpha: .38, width: .5 },
        ...rings([cx, y + 1, cz], Math.max(1, Math.min(2.2, (max[0] - min[0]) / 900))),
        zone('CONTEXT / INPUT', min[0] - 130, cz), zone('TOOLS / CAPABILITIES', min[0] + 230, min[2] - 70),
        zone('ISOLATED WORKTREES', max[0] + 30, cz - 40, 'right'), zone('INTEGRATION GATE', max[0] - 40, max[2] + 150, 'right')
      ];
    },
    space: {
      id: 'disc',
      words: {
        isolate: { label: 'Open fan', title: 'The selected session’s slice opened into a fan, one rib per slot, with the MCP servers' },
        separate: { label: 'Widen rings', title: 'The rings of tools, resources and MCP servers stand farther apart' },
        help: 'Arrow keys move the selection: Left and Right along a ring, Up and Down between rings. Page Up and ' +
          'Page Down step through everything, Home and End jump to the ends, Escape clears the selection, Enter opens ' +
          'the selected session’s slice into a fan, Ctrl+Enter opens the selected file or address. ' +
          'Shift with Left or Right turns the disc a little. Plus and minus lean you in or out. ' +
          'F frames the whole disc, R goes back to the starting view. The inspector next to the scene holds the selected item’s details as text.'
      },
      camera: { start: { yaw: Math.PI / 6, pitch: .80 }, turn: 'free', tilt: 'locked', drag: 'turn', altDrag: 'turn', wheel: 'lean', zoom: [800, 14000], select: 'none' },
      layout({ model, selected, isolated, separated, palette, heightOf }) {
        const one = isolated != null, s = separated ? 1.6 : 1, R = { agent: 420, tool: 420 + 200 * s, resource: 420 + 400 * s, rim: 420 + 550 * s };
        const fanAt = one ? phiC(isolated) : 0, ringOf = n => (n.col < 0 ? 'rim' : BANDS.includes(n.floor) ? n.floor : 'agent');
        const spot = n => {
          const ring = ringOf(n);
          if (one) return { r: R[ring], phi: fanAt + (n.slot - 4) * 15, ring, col: n.col, slot: n.slot };
          if (n.col < 0) return { r: R.rim, phi: n.slot < 8 ? 45 * DOCKORDER[n.slot] : 337.5, ring, col: n.col, slot: n.slot };
          return { r: R[ring] + (Math.floor(n.slot / 3) - 1) * ROW, phi: phiC(n.col) + (n.slot % 3 - 1) * 10, ring, col: n.col, slot: n.slot };
        };
        const places = new Map(), at = new Map(), drops = [], cols = new Set();
        for (const n of model.nodes.values()) {
          if (n.folded || (one && n.col !== isolated && n.col !== -1)) continue;
          const d = spot(n);
          at.set(n.id, d); if (n.col >= 0) cols.add(n.col);
          if (n.cls === 'resource') places.set(n.id, { at: P(d.r, d.phi, LIFT + heightOf(n.id) / 2), face: true });
          else if (n.cls === 'mcp') { const a = d.phi * DEG; places.set(n.id, { at: P(d.r, d.phi, LIFT), up: [0, 1, 0], forward: [-Math.sin(a), 0, Math.cos(a)] }); }
          else places.set(n.id, { at: P(d.r, d.phi, LIFT) });
          drops.push([P(d.r, d.phi, LIFT), P(d.r, d.phi, 0)]);
        }
        const band = { agent: palette.cls.agent, tool: palette.cls.tool, resource: palette.floor?.resource || palette.cls.resource };
        const rimColor = palette.floor?.mcp || palette.cls.mcp, scenery = [], dots = [];
        const span = (r, from, to) => [P(r, from, 0), ...arc(r, from, to)];
        if (!one) {
          for (const key of BANDS) scenery.push({ lines: [K.circle([0, 0, 0], R[key] - 93, 64), K.circle([0, 0, 0], R[key] + 93, 64)], color: band[key], alpha: .4, width: .7 });
          scenery.push({ lines: [K.circle([0, 0, 0], R.rim, 96)], color: rimColor, alpha: .4, width: .7 },
            { lines: Array.from({ length: 12 }, (_, i) => [P(HUB, i * 30, 0), P(R.rim, i * 30, 0)]), color: E.decor(palette, 0), alpha: .38, width: .5 });
          for (const key of BANDS) {
            const cells = [];
            for (const col of cols) { const c = phiC(col); cells.push(span(R[key] - 31, c - 15, c + 15), span(R[key] + 31, c - 15, c + 15)); }
            if (cells.length) scenery.push({ lines: cells, color: band[key], alpha: .12, width: .6 });
          }
          for (const col of cols) for (let slot = 0; slot < 9; slot++) for (const key of BANDS) dots.push(P(R[key] + (Math.floor(slot / 3) - 1) * ROW, phiC(col) + (slot % 3 - 1) * 10, 0));
          for (let slot = 0; slot < 9; slot++) dots.push(P(R.rim, slot < 8 ? 45 * DOCKORDER[slot] : 337.5, 0));
        } else {
          scenery.push({ lines: Array.from({ length: 9 }, (_, slot) => [P(HUB, fanAt + (slot - 4) * 15, 0), P(R.rim, fanAt + (slot - 4) * 15, 0)]), color: E.decor(palette, 0), alpha: .38, width: .5 });
          for (const key of BANDS) scenery.push({ lines: [span(R[key], fanAt - 60, fanAt + 60)], color: band[key], alpha: .4, width: .7 });
          scenery.push({ lines: [span(R.rim, fanAt - 60, fanAt + 60)], color: rimColor, alpha: .4, width: .7 });
          for (let slot = 0; slot < 9; slot++) for (const key of [...BANDS, 'rim']) dots.push(P(R[key], fanAt + (slot - 4) * 15, 0));
        }
        scenery.push({ lines: drops, color: palette.line, alpha: .45, width: .7 }, { dots, color: palette.muted, alpha: .35, size: 1.5 });
        const names = one ? fanAt - 68 : RINGS;
        for (const [text, r] of [['AGENTS', R.agent], ['TOOLS / CAPABILITIES', R.tool], ['RESOURCES / CONTEXT', R.resource], ['MCP SERVERS / BOUNDARY', R.rim - 50]])
          scenery.push({ text, at: P(r, names, 0), color: E.decor(palette, 2), alpha: .45, size: 9, align: 'center' });
        for (const g of E.groups(model).sessions) if (g.space && cols.has(g.col)) scenery.push({ label: g.space, kind: 'name', at: P(300, one ? fanAt : phiC(g.col), 0) });
        const chosen = model.nodes.get(selected), mine = chosen && at.get(chosen.id);
        if (mine) {
          const edges = [], slice = (c, w = 15) => edges.push([P(HUB, c - w, 0), P(R.rim, c - w, 0)], [P(HUB, c + w, 0), P(R.rim, c + w, 0)], span(R.rim, c - w, c + w));
          if (one) slice(fanAt, 60);
          else if (chosen.col >= 0) slice(phiC(chosen.col));
          else if (chosen.usedBy) for (const key of chosen.usedBy) { const sn = model.sessions.get(key); if (sn && sn.col >= 0) slice(phiC(sn.col)); }
          scenery.push({ lines: edges, color: palette.accent, alpha: .6, width: 1 },
            { lines: [K.circle(P(mine.r, mine.phi, LIFT), 18, 24), K.circle(P(mine.r, mine.phi, 0), 32, 24)], color: palette.accent, alpha: .5, width: .7 });
        }
        const fit = [], edge = R.rim + 31;
        if (!one) for (let i = 0; i < 48; i++) for (const y of [0, TOP]) fit.push(P(edge, i * 7.5, y));
        else { fit.push([0, 0, 0], [0, TOP, 0]); for (let i = 0; i <= 16; i++) for (const y of [0, TOP]) fit.push(P(edge, fanAt + i * 7.5 - 60, y)); }
        const center = one ? P(edge / 2, fanAt, 48) : [0, 0, 0];
        const lane = (A, B) => (one ? B.phi + 7.5 * sign(turnTo(B.phi, A.phi) || 1) : phiC(B.col) + 5 * (B.slot % 3 === 0 ? -1 : B.slot % 3 === 2 ? 1 : A.slot % 3 === 2 ? 1 : -1));
        const rimLane = (N, psi) => (one ? N.phi + 7.5 * sign(turnTo(N.phi, psi) || 1) : phiC(N.col) + 5 * sign(turnTo(phiC(N.col), psi)));
        return {
          places, scenery, fit, center, box: one ? K.box(fit, 0) : { min: [-edge, 0, -edge], max: [edge, TOP, edge] },
          anchors: { hub: [0, 0, 0] }, lean: one ? 0 : R.resource,
          view: one ? { yaw: Math.PI - fanAt * DEG, pitch: .53, target: center } : { target: [0, 0, 0] },
          route(item, a, b) {
            if (item.kind === 'clash') return { points: K.archAlong(a.middle, b.middle, Math.max(116, .3 * Math.hypot(a.at[0] - b.at[0], a.at[2] - b.at[2])), [0, 1, 0], 14), weight: 1 };
            const A = at.get(a.id), B = at.get(b.id);
            if (!A || !B) return null;
            const out = [a.middle.slice(), P(A.r, A.phi, 0)];
            if (B.ring === 'rim' && A.ring !== 'rim') {
              const lam = rimLane(A, B.phi), delta = 40 / R.rim / DEG;
              return out.concat(arc(A.r, A.phi, lam), [P(B.r, lam, 0)], arc(B.r, lam, B.phi + delta * sign(turnTo(B.phi, lam))), [(b.port || b.middle).slice()]);
            }
            const lam = A.ring === 'rim' ? rimLane(B, A.phi) : lane(A, B);
            return out.concat(arc(A.r, A.phi, lam), [P(B.r, lam, 0)], arc(B.r, lam, B.phi), [b.middle.slice()]);
          }
        };
      }
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
