/* Wyarden 3D monitor: Event Horizon look. Adapted from Entridir (GPL v3), commit 63197c31, modes-horizon-terrain.js, world.js, worlds.css. */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes, K = E.spaceKit, TAU = Math.PI * 2, DEG = Math.PI / 180;

  const MONO = "Consolas, 'Liberation Mono', monospace", SANS = "'Segoe UI', Arial, sans-serif";
  const RW = 528, RA = 600, RM = 700, RF = 760, RN = 738, ZM = 150;
  const RAIL = { tool: 0, agent: 1, resource: 2 }, RANKED = new Set(['subagent', 'tool', 'resource', 'stack']);
  const NUMBERS = { 0: '0', 1: '1–2', 2: '3–6', 3: '7–14', 4: '15–30', 6: '63–126', 8: '255+' };
  const on = (a, r, depth) => [r * Math.cos(a), -depth, r * Math.sin(a)];
  const wall = (a, r, depth) => ({ at: on(a, r, depth), up: [-Math.cos(a), 0, -Math.sin(a)], forward: [0, -1, 0] });

  function clock(r, turn = 0) {
    const c = Math.cos(turn), s = Math.sin(turn), vertices = [], lines = [];
    const put = (x, y, z) => vertices.push([x * c - z * s, y + r, x * s + z * c]);
    for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6; put(Math.cos(a) * r, Math.sin(a) * r, 0); lines.push([i, (i + 1) % 12]); }
    put(0, 0, -r); put(0, 0, r);
    for (let i = 0; i < 12; i += 3) lines.push([i, 12], [i, 13]);
    return { vertices, lines };
  }

  const look = {
    id: 'event-horizon', name: 'Event Horizon', themeName: 'Event Horizon', themes: ['orbital', 'paper'], theme: 'dark',
    claims: {}, font: MONO, lineWidth: 1, glow: true, caption: t => t.toUpperCase(),
    page: {
      ui: MONO, headFont: SANS, labelFont: MONO, titleFont: SANS, titleWeight: '300', titleSize: '20px',
      titleSpacing: '4px', titleCase: 'uppercase', titleColor: '#e9dfcc', titleStyle: 'normal', labelSpacing: '1.4px', labelCase: 'uppercase', radius: '3px'
    },
    palette: {
      bg: '#080b12', panel: '#10151f', line: '#454037', ink: '#e9dfcc', caption: '#e9dfcc', muted: '#9b9386', accent: '#f6bf77',
      cls: { agent: '#f6bf77', subagent: '#9de2e9', tool: '#f6bf77', resource: '#9de2e9', mcp: '#9de2e9' },
      state: { needs: '#f6bf77', failed: '#ff6574', working: '#e9dfcc', unclear: '#9de2e9', idle: '#9b9386', done: '#726049' },
      clash: '#ff6574', ground: { shape: 'round', at: [.5, .4], stops: [[0, '#1a1a1d'], [.8, '#05080d']] },
      captionNode: true, decor: ['#c68f50', '#8e7551', '#5b8d99'],
      fill: 0, solid: 0, floorFill: 0, floorLine: .35, post: .3, captionBack: 0, captionHalo: .8
    },
    mesh(key) {
      if (key === 'agent') return clock(26, -1);
      if (key === 'mcp') return clock(18);
      if (key === 'stack') return S.merge(clock(10), S.shift(clock(10), 0, 22), S.shift(clock(10), 0, 44));
      if (['subagent', 'tool', 'resource.file', 'resource.url', 'resource.context'].includes(key)) return clock(14);
      throw new Error('Event Horizon look: no mesh for "' + key + '"');
    },
    backdrop(scene) {
      const pal = this.palette, AMBER = E.decor(pal, 0), BROWN = E.decor(pal, 1), GREY = E.decor(pal, 2), CYAN = pal.cls.subagent;
      const mouth = scene.anchors && scene.anchors.mouth;
      if (Array.isArray(mouth) && mouth.length === 3 && mouth.every(Number.isFinite)) {
        const round = (r, n) => E.strokes.ring(mouth, r, n), at = z => [mouth[0], mouth[1], mouth[2] + z];
        return [
          { lines: [round(RW, 48)], color: AMBER, alpha: .34, width: .8 },
          { lines: [round(618, 72)], color: CYAN, alpha: .8, width: .8 }, { lines: [round(626, 72)], color: CYAN, alpha: .16, width: .8 },
          { text: 'PRESENT', at: at(640), color: CYAN, alpha: .8, size: 11, align: 'center' },
          { text: 'USED SINCE', at: at(575), color: pal.accent, alpha: .7, size: 9, align: 'center' }
        ];
      }
      const { min, max } = scene.bounds, c = [0, 1, 2].map(i => (min[i] + max[i]) / 2);
      const { r: u, u: v, f: d } = E.faceBasis(E.CAMERA);
      let half = 0;
      for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) {
        const p = [x - c[0], y - c[1], z - c[2]];
        half = Math.max(half, Math.abs(p[0] * u[0] + p[1] * u[1] + p[2] * u[2]), Math.abs(p[0] * v[0] + p[1] * v[1] + p[2] * v[2]));
      }
      const k = Math.max(1, half / 300);
      const at = (t, a, r) => [0, 1, 2].map(i => c[i] + (Math.cos(a) * u[i] + Math.sin(a) * v[i]) * r * k + d[i] * t * k);
      const ring = (t, r, n) => Array.from({ length: n + 1 }, (_, i) => at(t, i / n * TAU, r));
      const near = [], mid = [], far = [], grey = [], long = [], streaks = [];
      for (let i = -5; i <= 10; i++) {
        const z = i * 120 - 150, off = Math.abs(z);
        (off < 400 ? near : off < 800 ? mid : far).push(ring(z, 285, 44));
        if (i % 2 === 0) grey.push(ring(z + 5, 290, 36));
        if (i < 10) for (let j = 0; j < 8; j++) { const a = j * Math.PI / 4; long.push([at(z, a, 285), at(z + 120, a, 285)]); }
      }
      for (let i = 0; i < 24; i++) { const a = i * .71, z = (i * 97) % 1600 - 800; streaks.push([at(z, a, 286), at(z + 15, a + .018, 286)]); }
      return [
        { lines: far, color: AMBER, alpha: .1, width: .8 }, { lines: mid, color: AMBER, alpha: .2, width: .8 },
        { lines: near, color: AMBER, alpha: .34, width: .8 }, { lines: grey, color: GREY, alpha: .14, width: .8 },
        { lines: long, color: BROWN, alpha: .16, width: .7 }, { lines: streaks, color: CYAN, alpha: .3, width: .5 },
        { lines: [ring(0, 299, 72)], color: CYAN, alpha: .8, width: .8 }, { lines: [ring(0, 307, 72)], color: CYAN, alpha: .16, width: .8 },
        { text: 'PRESENT', at: at(0, Math.PI / 2, 280), color: CYAN, alpha: .8, size: 11, align: 'center' },
        { text: 'PAST ←', at: at(0, Math.PI, 325), color: pal.accent, alpha: .7, size: 10, align: 'right' },
        { text: '→ CONSEQUENCE', at: at(0, 0, 325), color: pal.accent, alpha: .7, size: 10, align: 'left' }
      ];
    },
    space: {
      id: 'tunnel',
      words: {
        isolate: { label: 'Own tunnel', title: 'One session takes the whole wall, its depth counted against itself, with the MCP servers' },
        separate: { label: 'Rings apart', title: 'The rings of the past stand farther apart: 320 from ring to ring instead of 200' },
        help: 'Left and Right move through one kind of thing, slice after slice clockwise; Up and Down between a ' +
          'session\'s agent, the MCP servers, its tools and its files. Page Up and Page Down step through everything, ' +
          'Home and End jump to the ends, Escape clears the selection, Enter gives the session its own tunnel, ' +
          'Ctrl+Enter opens a file or address. Selecting turns its slice to the right. F goes back to the mouth, R to the start.'
      },
      camera: { start: { yaw: 0, pitch: Math.PI / 2 }, turn: 'free', tilt: [0.2, Math.PI / 2], drag: 'turn', altDrag: 'pan', wheel: 'zoom', zoom: [120, 16000], select: 'focus' },
      layout({ model, selected, isolated, separated, palette, heightOf }) {
        const one = isolated != null, Z = separated ? 320 : 200, depthOf = ring => ZM + ring * Z;
        const AMBER = E.decor(palette, 0), BROWN = E.decor(palette, 1), GREY = E.decor(palette, 2), CYAN = palette.cls.subagent;
        const shown = n => !one || n.col === isolated || n.col === -1;
        let top = -1;
        for (const n of model.nodes.values()) if (!n.folded && n.col > top) top = n.col;
        const wedgeCount = one ? 1 : Math.max(4, top + 1), W = TAU / wedgeCount, STEP = W / 30;
        const middleOf = col => (one ? -Math.PI / 2 : Math.PI / 2 - (col + .5) * W);
        const things = [], keys = new Map();
        for (const n of model.nodes.values()) {
          if (n.folded || n.col < 0 || !RANKED.has(n.cls) || !shown(n)) continue;
          let key = Number.isFinite(n.last) ? n.last : 0;
          if (n.cls === 'stack') {
            const cell = model.cells.get(n.col + '|' + n.floor);
            let newest = -Infinity;
            for (const id of cell ? cell.folded : []) { const f = model.nodes.get(id); if (f && Number.isFinite(f.last) && f.last > newest) newest = f.last; }
            if (newest > -Infinity) key = newest;
          }
          things.push(n); keys.set(n.id, key);
        }
        const rankOf = new Map();
        things.map(n => keys.get(n.id)).sort((a, b) => b - a).forEach((k, i) => { if (!rankOf.has(k)) rankOf.set(k, i); });
        const ringOf = n => (n.open > 0 ? 0 : Math.min(8, Math.floor(Math.log2(rankOf.get(keys.get(n.id)) + 1))));
        const places = new Map(), spokes = [], wedges = [], names = [];
        let deepest = 4, chosenSpoke = null, chosenRing = -1;
        for (const n of model.nodes.values()) {
          if (n.folded || !shown(n)) continue;
          if (n.col < 0) places.set(n.id, { at: on((70 - 40 * n.slot) * DEG, RM - heightOf(n.id) / 2, 0), face: true });
          else if (n.cls === 'agent') {
            places.set(n.id, wall(middleOf(n.col), RA, 0)); wedges.push(n.col);
            const name = typeof n.space === 'string' ? look.caption(n.space.trim()) : '';
            if (name) names.push({ text: K.cut(name, 48), at: on(middleOf(n.col), RN, 0), color: palette.caption, alpha: 1, size: 10, align: 'center' });
          } else if (keys.has(n.id)) {
            const rail = RAIL[n.floor] ?? 1, ring = ringOf(n), depth = depthOf(ring);
            const a = middleOf(n.col) + W / 2 - (10 * rail + n.slot + 1) * STEP, place = wall(a, 520 - 40 * (n.slot % 3), depth);
            places.set(n.id, place); deepest = Math.max(deepest, ring);
            const spoke = [on(a, RW, depth), place.at];
            if (n.id === selected) { chosenSpoke = spoke; chosenRing = ring; } else spokes.push(spoke);
          } else places.set(n.id, wall(middleOf(n.col), RA - 60, 0));
        }
        const round = (ring, r, n, off = 0) => K.circle([0, -(depthOf(ring) + off), 0], r, n);
        const near = [], mid = [], far = [], twins = [], seams = [], streaks = [], marks = [[], [], []];
        for (let b = 0; b <= deepest; b++) { (b < 2 ? near : b < 5 ? mid : far).push(round(b, RW, 48)); if (b % 2 === 0) twins.push(round(b, 533, 36, 5)); }
        const seam = a => [on(a, RW, 0), ...Array.from({ length: deepest + 1 }, (_, b) => on(a, RW, depthOf(b)))];
        if (!one) for (let c = 0; c < wedgeCount; c++) seams.push(seam(middleOf(c) + W / 2));
        const span = depthOf(deepest) - ZM + 1;
        for (let i = 0; i < 24; i++) { const a = i * .71, d = ZM + (i * 97) % span; streaks.push([on(a, 529, d), on(a, 529, d + 15)]); }
        for (const col of wedges) for (let rail = 0; rail < 3; rail++) for (let b = 0; b <= deepest; b++) marks[rail].push(on(middleOf(col) + W / 2 - (10 * rail + 5) * STEP, RW, depthOf(b)));
        const chosen = model.nodes.get(selected), scenery = [
          { lines: near, color: AMBER, alpha: .34, width: .8 }, { lines: mid, color: AMBER, alpha: .2, width: .8 },
          { lines: far, color: AMBER, alpha: .1, width: .8 }, { lines: twins, color: GREY, alpha: .14, width: .8 },
          { lines: seams, color: BROWN, alpha: .16, width: .7 }, { lines: spokes, color: BROWN, alpha: .22, width: .8 },
          { lines: chosenSpoke ? [chosenSpoke] : [], color: palette.ink, alpha: .8, width: .8 }, { lines: streaks, color: CYAN, alpha: .3, width: .5 },
          { lines: chosenRing >= 0 ? [round(chosenRing, RW, 48)] : [], color: CYAN, alpha: .6, width: .8 },
          { lines: !one && chosen && !chosen.folded && chosen.col >= 0 ? [seam(middleOf(chosen.col) + W / 2), seam(middleOf(chosen.col) - W / 2)] : [], color: BROWN, alpha: .5, width: .7 },
          { dots: marks[0], color: palette.cls.tool, alpha: .35, size: 1.2 },
          { dots: marks[1], color: palette.cls.subagent, alpha: .35, size: 1.2 },
          { dots: marks[2], color: palette.cls.resource, alpha: .35, size: 1.2 }
        ];
        for (let b = 0; b <= deepest; b++) if (NUMBERS[b]) scenery.push({ text: NUMBERS[b], at: [0, -depthOf(b), RW + 6], color: palette.accent, alpha: .7, size: 9, align: 'center' });
        scenery.push(...names);
        return {
          places, scenery, box: { min: [-RF, 0, -RF], max: [RF, 0, RF] }, anchors: { mouth: [0, 0, 0] }, center: [0, 0, 0],
          axis: { origin: [0, 0, 0], dir: [0, -1, 0], min: -1100, max: ZM + 8 * Z + 1820, step: Z / 2 },
          view: one ? { yaw: 0 } : undefined,
          focus: !one && chosen && !chosen.folded && chosen.col >= 0 ? { yaw: -middleOf(chosen.col) } : undefined,
          route: (item, a, b) => (item.kind === 'clash' ? K.quad(a.middle, [0, (a.middle[1] + b.middle[1]) / 2, 0], b.middle, 14) : null)
        };
      }
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
