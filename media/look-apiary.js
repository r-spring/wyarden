/* Wyarden 3D monitor: Apiary look. Original honeycomb hex-patch space. */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes, K = E.spaceKit, FLOOR = { agent: 0, tool: 1, resource: 2 };
  const hex = (q, r, size) => [size * (q + r / 2), size * r * Math.sqrt(3) / 2, 0];
  const hexRing = (at, rad) => Array.from({ length: 7 }, (_, i) => { const a = Math.PI / 3 * (i % 6) + Math.PI / 6; return [at[0] + Math.cos(a) * rad, at[1] + Math.sin(a) * rad, at[2]]; });

  const look = {
    id: 'apiary', name: 'Apiary', themeName: 'Apiary', themes: ['skyline', 'battle-neon'], theme: 'dark',
    claims: { classes: true }, font: "'Segoe UI', Inter, 'Noto Sans', 'DejaVu Sans', sans-serif",
    lineWidth: 1.15, glow: true, caption: t => t, captionSize: 11,
    palette: {
      bg: '#140e08', panel: '#1c140c', line: '#5c4630', ink: '#fff1d6', caption: '#f0ddb0', muted: '#a08868', accent: '#f0a020',
      cls: { agent: '#ffb000', subagent: '#e8d090', tool: '#c47820', resource: '#6a8f5a', mcp: '#8a5a3a' },
      state: { needs: '#ffe14d', failed: '#e85a4a', working: '#fff6e0', unclear: '#8a7868', idle: '#8a7868', done: '#6a5a48' },
      clash: '#e85a4a', decor: ['#3a2a16', '#e0b050', '#6a4a28'],
      ground: { shape: 'round', at: [.5, .42], stops: [[0, '#2a1c0c'], [.66, '#140e08'], [1, '#0c0804']] },
      fill: .58, solid: .86, floorFill: 0, floorLine: .35, post: .3, captionBack: 0, captionHalo: .8
    },
    mesh(key) {
      switch (key) {
        case 'agent': return S.prism(6, 14, 28);
        case 'subagent': return S.prism(6, 9, 16);
        case 'tool': return S.merge(S.prism(6, 11, 8), S.ring(6, 6, 'xz', 8));
        case 'mcp': return S.prism(6, 15, 12);
        case 'resource.file': return S.prism(6, 11, 3);
        case 'resource.url': return S.ring(8, 6, 'xy', 8);
        case 'resource.context': return S.pyramid(6, 9, 12);
        case 'stack': return S.merge(S.prism(6, 10, 3), S.prism(6, 10, 3, 5), S.prism(6, 10, 3, 10));
      }
      throw new Error('Apiary look: no mesh for "' + key + '"');
    },
    space: {
      id: 'apiary',
      words: {
        isolate: { label: 'One patch', title: 'The selected session as its own patch of comb, with the MCP servers' },
        separate: { label: 'Open comb', title: 'More room between the cells of every patch' },
        help: 'Each session is a patch of honeycomb. Left and Right walk from patch to patch. Up and Down walk the cells of a patch. ' +
          'Page Up and Page Down step through everything, Home and End jump to the ends, Escape clears the selection or leaves One patch, ' +
          'Enter shows one patch, Ctrl+Enter opens a file or address. Selecting brings that cell to the middle. F frames the comb, R returns to the start.'
      },
      camera: { start: { yaw: 0, pitch: 0 }, turn: 'free', tilt: [-0.6, 1.05], drag: 'turn', altDrag: 'pan', wheel: 'zoom', zoom: [200, 16000], flat: true, select: 'focus' },
      layout({ model, selected, isolated, separated, palette }) {
        const size = 88 * (separated ? 1.6 : 1), one = isolated != null;
        const shown = n => !n.folded && (!one || n.col === isolated || n.col === -1);
        const cellOf = n => (n.col < 0 ? [n.slot - 4, n.cls === 'stack' ? -5 : -3]
          : n.cls === 'agent' ? [n.col * 5, 0] : n.cls === 'subagent' ? [n.col * 5 + 1, n.slot]
          : n.cls === 'tool' ? [n.col * 5 + 2, n.slot] : n.cls === 'resource' ? [n.col * 5 + 3, n.slot] : [n.col * 5 + 4, FLOOR[n.floor] || 0]);
        const places = new Map(), pts = [], rings = [], hot = [], caps = [], names = new Map(), agentCells = [];
        for (const n of model.nodes.values()) {
          if (n.cls === 'agent' && typeof n.space === 'string' && n.space.trim()) names.set(n.col, n.space.trim());
          if (!shown(n)) continue;
          const [q, r] = cellOf(n), at = hex(q, r, size);
          places.set(n.id, { at }); pts.push(at);
          (n.id === selected ? hot : rings).push(hexRing(at, size * 0.34));
          if (n.cls === 'agent') {
            agentCells.push(hexRing(at, size * 0.3).slice(0, 6));
            if (names.has(n.col) && caps.length < 16) caps.push({ text: K.cut(names.get(n.col), 18), at: [at[0], at[1] + size * 0.72, 0], color: palette.caption, alpha: 1, size: 11, align: 'center' });
          }
        }
        if (places.size) caps.unshift({ text: 'MCP', at: hex(-4, -1.4, size), color: palette.cls.mcp, alpha: 1, size: 11, align: 'center' });
        const scenery = K.nonEmpty([
          { lines: rings, color: E.decor(palette, 1), alpha: .55, width: 1 },
          { lines: hot, color: palette.accent, alpha: .95, width: 1.8 },
          { fill: agentCells, color: palette.cls.agent, alpha: .14 }
        ]).concat(caps);
        const out = {
          places, box: K.boxOr(pts, 80, { min: [-240, -160, -60], max: [240, 200, 60] }), scenery,
          route: (item, a, b) => (a.middle && b.middle ? K.archAlong(a.middle, b.middle, 28, [0, 1, 0], 8) : null)
        };
        if (selected && places.has(selected)) {
          const at = places.get(selected).at;
          out.focus = { target: [at[0], at[1], 0] };
          out.lit = K.litCol(model, places, selected);
        }
        return out;
      }
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
