/* Wyarden 3D monitor: Loom look. Original warp-and-weft loom space. */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes, K = E.spaceKit, FLOOR = { agent: 0, tool: 1, resource: 2 }, LANE = { file: 1, url: 2, context: 3 }, SMALL = .6;
  const bandOf = n => (n.cls === 'agent' ? 3 : n.cls === 'subagent' ? 2 : n.cls === 'tool' ? 1 : n.cls === 'resource' ? 0 : 2 - (FLOOR[n.floor] || 0));

  const look = {
    id: 'loom', name: 'Loom', themeName: 'Loom', themes: ['paper', 'nexus'], theme: 'light',
    claims: { classes: true }, font: "'Palatino Linotype', Palatino, 'Liberation Serif', Georgia, serif",
    lineWidth: 1.25, glow: false, caption: t => t, captionSize: 12,
    palette: {
      bg: '#e6d7bc', panel: '#f3ead8', line: '#b7a48a', ink: '#1c2438', caption: '#243044', muted: '#5c6578', accent: '#1f4e8a',
      cls: { agent: '#1f4e8a', subagent: '#8a3a4a', tool: '#c4a15a', resource: '#2f6b4f', mcp: '#6b5344' },
      state: { needs: '#a15c12', failed: '#9a2438', working: '#1c2438', unclear: '#6e6458', idle: '#6e6458', done: '#8a7d6c' },
      clash: '#9a2438', outline: '#1c2438', decor: ['#c4b496', '#1f4e8a', '#8a3a4a'],
      ground: { shape: 'straight', from: [.5, 0], to: [.5, 1], stops: [[0, '#f3e6cf'], [1, '#dcc9aa']] },
      fill: .72, solid: 1, floorFill: 0, floorLine: .45, post: .3, captionBack: 0, captionHalo: .9
    },
    mesh(key) {
      switch (key) {
        case 'agent': return S.merge(S.box(8, 34, 8), S.ring(3.6, 8, 'xy', 15));
        case 'subagent': return S.merge(S.box(6, 22, 6), S.ring(2.6, 8, 'xy', 10));
        case 'tool': return S.box(22, 5, 6);
        case 'mcp': return S.merge(S.box(18, 24, 4), ...[-6, 0, 6].map(x => S.path([[x, 24, 0], [x, 30, 0]])));
        case 'resource.file': return S.prism(8, 7 * SMALL, 16 * SMALL);
        case 'resource.url': return S.ring(8 * SMALL, 10, 'zy', 8 * SMALL);
        case 'resource.context': return S.box(14 * SMALL, 3 * SMALL, 8 * SMALL);
        case 'stack': return S.merge(S.box(16, 3, 6), S.box(16, 3, 6, 5), S.box(16, 3, 6, 10));
      }
      throw new Error('Loom look: no mesh for "' + key + '"');
    },
    space: {
      id: 'loom',
      words: {
        isolate: { label: 'One warp', title: 'The selected session on its own thread, under the cloth beam' },
        separate: { label: 'Spread warp', title: 'More room between the threads' },
        help: 'Each session is a warp thread. Left and Right walk from thread to thread. Up and Down walk along a thread. ' +
          'Page Up and Page Down step through everything, Home and End jump to the ends, Escape clears the selection or leaves One warp, ' +
          'Enter shows one thread, Ctrl+Enter opens a file or address. Plus and minus zoom. ' +
          'Selecting an agent stands you behind that thread, looking through the cloth. F frames the loom, R returns to the start.'
      },
      camera: { start: { yaw: -0.55, pitch: 0.42 }, turn: 'free', tilt: [-0.15, 1.15], drag: 'pan', altDrag: 'turn', wheel: 'zoom', zoom: [240, 20000], flat: true, select: 'behind' },
      layout({ model, selected, isolated, separated, palette }) {
        const g = 78 * (separated ? 1.6 : 1), pitch = 330 * (separated ? 1.6 : 1), lane = .75 * g, one = isolated != null;
        const shown = n => !n.folded && (!one || n.col === isolated || n.col === -1);
        const places = new Map(), pts = [], threads = [], names = new Map(), lanes = new Map();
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
          places.set(n.id, { at }); pts.push(at);
          if (n.cls === 'agent') threads.push([[at[0], at[1], -g], [at[0], at[1], 11 * g]]);
        }
        const box = K.boxOr(pts, 80, { min: [-240, -80, -60], max: [240, 240, 200] }), mid = [0, 1, 2].map(i => (box.min[i] + box.max[i]) / 2);
        const beamY = 40 + 4 * g, xs = threads.map(th => th[0][0]);
        const minX = xs.length ? Math.min(...xs) : Infinity, maxX = xs.length ? Math.max(...xs) : -Infinity;
        const beam = threads.length ? [[[minX - 40, beamY, 0], [maxX + 40, beamY, 0]]] : [];
        const sheds = threads.length > 1 ? [0, 1, 2].map(band => [[minX, 40 + band * g, 0], [maxX, 40 + band * g, 0]]) : [];
        const texts = [{ text: 'cloth beam', at: [mid[0], beamY + 28, 0], color: palette.muted, alpha: 1, size: 11, align: 'center' }];
        for (const [col, name] of names) {
          if ((one && col !== isolated) || texts.length >= 16) continue;
          texts.push({ text: K.cut(name, 16), at: [80 + col * pitch, 40 + 3 * g, -1.4 * g], color: palette.caption, alpha: 1, size: 11, align: 'center' });
        }
        const scenery = K.nonEmpty([
          { lines: threads, color: E.decor(palette, 1), alpha: .45, width: 1.2 },
          { lines: beam, color: E.decor(palette, 0), alpha: .9, width: 2.2 },
          { lines: sheds, color: E.decor(palette, 2), alpha: .35, width: 1 },
          { lines: [...lanes].map(([x, far]) => [[x, 40, 0], [x, 40, far + g / 2]]), color: E.decor(palette, 1), alpha: .25, width: 1 }
        ]).concat(texts);
        const out = {
          places, box, scenery, center: [mid[0], mid[1], mid[2] + 560],
          route(item, a, b) {
            if (!a.middle || !b.middle) return null;
            const A = a.middle, B = b.middle, y = Math.min(A[1], B[1]);
            return K.dedupe([A, [A[0], y, A[2]], [B[0], y, B[2]], B]);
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
