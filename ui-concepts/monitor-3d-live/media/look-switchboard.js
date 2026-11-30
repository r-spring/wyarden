/* Wyarden 3D monitor: the Switchboard look. Original to this file: a telephone jack field.
 * Each session is one vertical strip. Its agent is the lamp at the top of the strip, tools and
 * subagents are plugs down the strip, and files hang on the right-hand pegs. A call is a patch cord
 * that droops between its jacks. The MCP servers are the row of sleeves under the bay.
 * Nothing is taken from Entridir.
 *
 * Drag slides up the bay. The wheel flies along it. Selecting aims the eye at that jack.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;
  const FLOOR = { agent: 0, tool: 1, resource: 2 };

  const look = {
    id: 'switchboard',
    name: 'Switchboard',
    themeName: 'Switchboard',
    themes: ['signal-house', 'control-room'],
    theme: 'dark',
    claims: { classes: true },
    font: "Consolas, 'Liberation Mono', monospace",
    lineWidth: 1.2,
    glow: true,
    caption: text => text.toUpperCase(),
    captionSize: 11,
    palette: {
      bg: '#071410', panel: '#0c1c18', line: '#1e4a3c', ink: '#e7f6ee', caption: '#c9e6d6', muted: '#7ea898', accent: '#e0b15a',
      cls: { agent: '#f0d48a', subagent: '#7ec8c3', tool: '#e07a5a', resource: '#d7c4a0', mcp: '#8eb8d4' },
      state: { needs: '#f0c14d', failed: '#ff6b6b', working: '#f4fff8', unclear: '#6e8a80', idle: '#6e8a80', done: '#4e6a60' },
      clash: '#ff6b6b',
      decor: ['#12352c', '#d4b36a', '#8a3030'],
      ground: { shape: 'straight', from: [0, .15], to: [1, .85], stops: [[0, '#0c221c'], [1, '#071410']] },
      fill: .8, solid: .9, floorFill: 0, floorLine: .4, post: .35, captionBack: 0, captionHalo: .75
    },
    mesh(key) {
      switch (key) {
        case 'agent': return S.merge(S.prism(10, 9, 8), S.prism(10, 5, 5, 8));
        case 'subagent': return S.prism(8, 7, 10);
        case 'tool': return S.pyramid(8, 8, 18);
        case 'mcp': return S.merge(S.prism(8, 14, 10), S.ring(8, 8, 'xz', 12));
        case 'resource.file': return S.polygon([[-7, 1, -5], [5, 1, -5], [7, 1, -2], [7, 1, 5], [-7, 1, 5]]);
        case 'resource.url': return S.ring(8, 10, 'xy', 8);
        case 'resource.context': return S.box(12, 3, 8);
        case 'stack': return S.merge(S.prism(8, 8, 3), S.prism(8, 8, 3, 5), S.prism(8, 8, 3, 10));
      }
      throw new Error('Switchboard look: no mesh for "' + key + '"');
    }
  };

  function jack(n, g) {
    if (n.col < 0) return [n.slot * g, -2.4 * g - (n.cls === 'stack' ? g : 0), 0];
    const lane = n.cls === 'resource' ? 1 : n.cls === 'subagent' ? -1 : 0;
    const row = n.cls === 'agent' ? 10 : n.cls === 'stack' ? 13 + (FLOOR[n.floor] || 0) : n.slot;
    return [n.col * 3.4 * g + lane * g, 40 + row * g, 0];
  }

  look.space = {
    id: 'switchboard',
    words: {
      isolate: { label: 'One strip', title: 'The selected session on its own strip of jacks, above the MCP sleeves' },
      separate: { label: 'Slack cords', title: 'More room between the jacks, and the cords hang lower' },
      help: 'Each session is a strip of jacks. Left and Right walk from strip to strip. Up and Down walk a strip. ' +
        'Page Up and Page Down step through everything, Home and End jump to the ends, Escape clears the selection or leaves One strip, ' +
        'Enter shows one strip, Ctrl+Enter opens a file or address. Drag slides up or down the bay. The wheel flies along it. ' +
        'Shift-drag tips the panel. Selecting aims the eye at that jack. A cord droops between the jacks it joins. F frames the bay, R returns to the start.'
    },
    camera: {
      start: { yaw: 0, pitch: 0 }, turn: 'locked', tilt: [-0.2, 0.85],
      drag: 'slide', altDrag: 'turn', wheel: 'fly', zoom: [240, 22000], flat: true, select: 'aim'
    },
    layout(input) {
      const { model, selected, isolated, separated, palette } = input;
      const g = 74 * (separated ? 1.6 : 1), slack = separated ? 1.8 : 1, one = isolated != null;
      const shown = n => !n.folded && (!one || n.col === isolated || n.col === -1);
      const places = new Map(), pts = [], strips = [], names = new Map();
      let left = Infinity, right = -Infinity;
      for (const n of model.nodes.values()) {
        if (n.cls === 'agent' && typeof n.space === 'string' && n.space.trim()) names.set(n.col, n.space.trim());
        if (!shown(n)) continue;
        const at = jack(n, g);
        places.set(n.id, { at: at });
        pts.push(at);
        if (n.col >= 0) { left = Math.min(left, at[0]); right = Math.max(right, at[0]); }
      }
      const rails = [], ticks = [];
      const cols = new Set();
      for (const n of model.nodes.values()) if (shown(n) && n.col >= 0 && n.cls === 'agent') cols.add(n.col);
      for (const col of cols) {
        const x = col * 3.4 * g;
        strips.push([[x, 20, 0], [x, 40 + 16 * g, 0]]);
        const name = names.get(col);
        if (name) ticks.push({ text: name.length > 12 ? name.slice(0, 11) + '\u2026' : name, at: [x, 40 + 16.6 * g, 0], color: palette.caption, alpha: 1, size: 11, align: 'center' });
      }
      if (Number.isFinite(left)) rails.push([[left - g, -1.2 * g, 0], [right + g, -1.2 * g, 0]]);
      ticks.push({ text: 'SLEEVES', at: [4 * g, -3.6 * g, 0], color: palette.cls.mcp, alpha: 1, size: 11, align: 'center' });
      const scenery = [];
      if (strips.length) scenery.push({ lines: strips, color: E.decor(palette, 0), alpha: .9, width: 2 });
      if (rails.length) scenery.push({ lines: rails, color: E.decor(palette, 1), alpha: .8, width: 1.6 });
      scenery.push(...ticks);
      const out = {
        places, box: bounds(pts, 80), scenery,
        axis: { origin: [0, 0, 0], dir: [0, 1, 0], min: -100000, max: 100000, step: g },
        route(item, a, b) {
          const A = a.middle, B = b.middle;
          if (!A || !B) return null;
          const span = Math.hypot(B[0] - A[0], B[1] - A[1]);
          const sag = slack * Math.min(90, 18 + span * 0.08);
          const n = 10, points = [];
          for (let i = 0; i <= n; i++) {
            const t = i / n;
            points.push([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t - sag * Math.sin(Math.PI * t), A[2] + (B[2] - A[2]) * t]);
          }
          return item.kind === 'clash' ? { points: points, weight: 2 } : points;
        }
      };
      const lit = litOf(model, places, selected);
      if (lit) out.lit = lit;
      return out;
    }
  };

  function bounds(pts, pad) {
    if (!pts.length) return { min: [-240, -200, -60], max: [240, 240, 60] };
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
