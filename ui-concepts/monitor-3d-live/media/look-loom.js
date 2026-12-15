/* Wyarden 3D monitor: the Loom look. Original to this file: a warp on a loom.
 * Each session is one warp thread running back through the cloth. Its agent is the heddle at the
 * top, and its tools, files and addresses are the heddles on the bands below, stepped back along
 * the thread. A call is a weft shot across the cloth. The MCP servers sit on the cloth beam above
 * the warp. Nothing is taken from Entridir.
 *
 * Its files, addresses and context lie on lanes of their own beside its thread, one lane for each kind, and
 * are drawn at 60 % of the other heddles' size (the owner, 30 November 2026), so their names have room.
 *
 * Selecting an agent puts the eye behind that thread, looking through the cloth.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;
  const FLOOR = { agent: 0, tool: 1, resource: 2 };
  const LANE = { file: 1, url: 2, context: 3 };          // a resource's lane beside its thread, by kind
  const SMALL = .6;

  const look = {
    id: 'loom',
    name: 'Loom',
    themeName: 'Loom',
    themes: ['paper', 'nexus'],
    theme: 'light',
    claims: { classes: true },
    font: "'Palatino Linotype', Palatino, 'Liberation Serif', Georgia, serif",
    lineWidth: 1.25,
    glow: false,
    caption: text => text,
    captionSize: 12,
    palette: {
      bg: '#e6d7bc', panel: '#f3ead8', line: '#b7a48a', ink: '#1c2438', caption: '#243044', muted: '#5c6578', accent: '#1f4e8a',
      cls: { agent: '#1f4e8a', subagent: '#8a3a4a', tool: '#c4a15a', resource: '#2f6b4f', mcp: '#6b5344' },
      state: { needs: '#a15c12', failed: '#9a2438', working: '#1c2438', unclear: '#6e6458', idle: '#6e6458', done: '#8a7d6c' },
      clash: '#9a2438',
      outline: '#1c2438',
      decor: ['#c4b496', '#1f4e8a', '#8a3a4a'],
      ground: { shape: 'straight', from: [.5, 0], to: [.5, 1], stops: [[0, '#f3e6cf'], [1, '#dcc9aa']] },
      fill: .72, solid: 1, floorFill: 0, floorLine: .45, post: .3, captionBack: 0, captionHalo: .9
    },
    mesh(key) {
      switch (key) {
        case 'agent': return S.merge(S.box(8, 34, 8), S.ring(3.6, 8, 'xy', 15));
        case 'subagent': return S.merge(S.box(6, 22, 6), S.ring(2.6, 8, 'xy', 10));
        case 'tool': return S.box(22, 5, 6);
        case 'mcp': return S.merge(S.box(18, 24, 4), S.path([[-6, 24, 0], [-6, 30, 0]]), S.path([[0, 24, 0], [0, 30, 0]]), S.path([[6, 24, 0], [6, 30, 0]]));
        case 'resource.file': return S.prism(8, 7 * SMALL, 16 * SMALL);
        case 'resource.url': return S.ring(8 * SMALL, 10, 'zy', 8 * SMALL);
        case 'resource.context': return S.box(14 * SMALL, 3 * SMALL, 8 * SMALL);
        case 'stack': return S.merge(S.box(16, 3, 6), S.box(16, 3, 6, 5), S.box(16, 3, 6, 10));
      }
      throw new Error('Loom look: no mesh for "' + key + '"');
    }
  };

  /* Three bands of heddles, one class each. A slot steps back along the warp, so a long
   * session stays a short cloth: the fitted view stays near enough for captions. */
  function bandOf(n) {
    if (n.cls === 'agent') return 3;
    if (n.cls === 'subagent') return 2;
    if (n.cls === 'tool') return 1;
    if (n.cls === 'resource') return 0;
    return 2 - (FLOOR[n.floor] || 0);
  }

  look.space = {
    id: 'loom',
    words: {
      isolate: { label: 'One warp', title: 'The selected session on its own thread, under the cloth beam' },
      separate: { label: 'Spread warp', title: 'More room between the threads' },
      help: 'Each session is a warp thread. Left and Right walk from thread to thread. Up and Down walk along a thread. ' +
        'Page Up and Page Down step through everything, Home and End jump to the ends, Escape clears the selection or leaves One warp, ' +
        'Enter shows one thread, Ctrl+Enter opens a file or address. Plus and minus zoom. ' +
        'Selecting an agent stands you behind that thread, looking through the cloth. F frames the loom, R returns to the start.'
    },
    camera: {
      start: { yaw: -0.55, pitch: 0.42 }, turn: 'free', tilt: [-0.15, 1.15],
      drag: 'pan', altDrag: 'turn', wheel: 'zoom', zoom: [240, 20000], flat: true, select: 'behind'
    },
    layout(input) {
      const { model, selected, isolated, separated, palette } = input;
      const g = 78 * (separated ? 1.6 : 1), pitch = 330 * (separated ? 1.6 : 1), lane = .75 * g, one = isolated != null;
      const shown = n => !n.folded && (!one || n.col === isolated || n.col === -1);
      const places = new Map(), pts = [], threads = [], sheds = [], names = new Map(), lanes = new Map();
      for (const n of model.nodes.values()) {
        if (n.cls === 'agent' && typeof n.space === 'string' && n.space.trim()) names.set(n.col, n.space.trim());
        if (!shown(n)) continue;
        let at;
        if (n.col < 0) at = [(n.slot - 4) * g, 40 + 4 * g + (n.cls === 'stack' ? g : 0), 0];
        else {
          const along = n.cls === 'agent' ? 0 : n.cls === 'stack' ? 10 : n.slot + 1, side = n.cls === 'resource' ? (LANE[n.kind] || 1) * lane : 0;
          at = [80 + n.col * pitch + side, 40 + bandOf(n) * g, along * g];
          if (side) lanes.set(at[0], Math.max(lanes.get(at[0]) || 0, at[2]));
        }
        places.set(n.id, { at: at });
        pts.push(at);
        if (n.cls === 'agent') threads.push([[at[0], at[1], -g], [at[0], at[1], 11 * g]]);
      }
      const box = bounds(pts, 80);
      const mid = [0, 1, 2].map(i => (box.min[i] + box.max[i]) / 2);
      const beamY = 40 + 4 * g;
      let minX = Infinity, maxX = -Infinity;
      for (const th of threads) { const tx = th[0][0]; if (tx < minX) minX = tx; if (tx > maxX) maxX = tx; }
      const beam = threads.length ? [[[minX - 40, beamY, 0], [maxX + 40, beamY, 0]]] : [];
      if (threads.length > 1) {
        for (const band of [0, 1, 2]) {
          sheds.push([[minX, 40 + band * g, 0], [maxX, 40 + band * g, 0]]);
        }
      }
      const texts = [{ text: 'cloth beam', at: [mid[0], beamY + 28, 0], color: palette.muted, alpha: 1, size: 11, align: 'center' }];
      for (const [col, name] of names) {
        if (one && col !== isolated) continue;
        if (texts.length >= 16) break;
        texts.push({ text: name.length > 16 ? name.slice(0, 15) + '\u2026' : name, at: [80 + col * pitch, 40 + 3 * g, -1.4 * g], color: palette.caption, alpha: 1, size: 11, align: 'center' });
      }
      const scenery = [];
      if (threads.length) scenery.push({ lines: threads, color: E.decor(palette, 1), alpha: .45, width: 1.2 });
      if (beam.length) scenery.push({ lines: beam, color: E.decor(palette, 0), alpha: .9, width: 2.2 });
      if (sheds.length) scenery.push({ lines: sheds, color: E.decor(palette, 2), alpha: .35, width: 1 });
      if (lanes.size) scenery.push({ lines: [...lanes].map(([x, far]) => [[x, 40, 0], [x, 40, far + g / 2]]), color: E.decor(palette, 1), alpha: .25, width: 1 });
      scenery.push(...texts);
      const out = {
        places, box, scenery, center: [mid[0], mid[1], mid[2] + 560],
        route(item, a, b) {
          const A = a.middle, B = b.middle;
          if (!A || !B) return null;
          const y = Math.min(A[1], B[1]);
          return dedupe([A, [A[0], y, A[2]], [B[0], y, B[2]], B]);
        }
      };
      const lit = litOf(model, places, selected);
      if (lit) out.lit = lit;
      return out;
    }
  };

  function dedupe(points) {
    const out = [];
    for (const p of points) {
      const prev = out[out.length - 1];
      if (!prev || prev[0] !== p[0] || prev[1] !== p[1] || prev[2] !== p[2]) out.push(p);
    }
    return out.length >= 2 ? out : null;
  }
  function bounds(pts, pad) {
    if (!pts.length) return { min: [-240, -80, -60], max: [240, 240, 200] };
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const p of pts) for (let i = 0; i < 3; i++) { if (p[i] < min[i]) min[i] = p[i]; if (p[i] > max[i]) max[i] = p[i]; }
    return { min: min.map(v => v - pad), max: max.map(v => v + pad) };
  }
  function litOf(model, places, selected) {
    if (!selected || !places.has(selected)) return null;
    const col = model.nodes.get(selected).col, ids = [];
    for (const id of places.keys()) if (model.nodes.get(id).col === col) ids.push(id);
    return ids.slice(0, 200);
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
