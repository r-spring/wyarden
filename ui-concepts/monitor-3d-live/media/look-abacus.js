/* Wyarden 3D monitor: the Abacus look. Original to this file: a counting frame.
 * Each session is one rod. The agent and its subagents sit above the beam, tools on the beam,
 * files and addresses below it, and the MCP servers on the left post. Nothing is taken from Entridir.
 *
 * Drag slides from rod to rod. The wheel steps to the next rod. Selecting centres that bead.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;
  const ROW = { agent: 1, subagent: 1, tool: 0, resource: -1 };
  const FLOOR = { agent: 1, tool: 0, resource: -1 };

  const look = {
    id: 'abacus',
    name: 'Abacus',
    themeName: 'Abacus',
    themes: ['paper', 'nexus'],
    theme: 'dark',
    claims: { classes: true },
    font: "Georgia, 'Liberation Serif', 'Times New Roman', serif",
    lineWidth: 1.35,
    glow: true,
    caption: text => text.toUpperCase(),
    captionSize: 12,
    palette: {
      bg: '#1a120c', panel: '#24180f', line: '#6b4a2e', ink: '#f3e6d0', caption: '#e7d3b0', muted: '#a08060', accent: '#e24b3a',
      cls: { agent: '#f0d8a8', subagent: '#e7b15a', tool: '#d4533a', resource: '#7d9a78', mcp: '#c9843a' },
      state: { needs: '#f0c14d', failed: '#ff5d6c', working: '#f7f1e4', unclear: '#8d7a68', idle: '#8d7a68', done: '#6e5a48' },
      clash: '#ff5d6c',
      decor: ['#3d2918', '#b08948', '#e7d7b8'],
      ground: { shape: 'round', at: [.5, .58], stops: [[0, '#2a1c12'], [.72, '#1a120c'], [1, '#100c08']] },
      fill: .84, solid: .92, floorFill: 0, floorLine: .4, post: .3, captionBack: 0, captionHalo: .8
    },
    mesh(key) {
      switch (key) {
        case 'agent': return S.octahedron(15);
        case 'subagent': return S.octahedron(10);
        case 'tool': return S.box(16, 14, 16);
        case 'mcp': return S.merge(S.prism(6, 13, 10), S.ring(8, 8, 'xz', 12));
        case 'resource.file': return S.prism(8, 11, 5);
        case 'resource.url': return S.ring(10, 12, 'xz', 8);
        case 'resource.context': return S.pyramid(3, 10, 12);
        case 'stack': return S.merge(S.octahedron(7), S.octahedron(7, 10), S.octahedron(7, 20));
      }
      throw new Error('Abacus look: no mesh for "' + key + '"');
    }
  };

  look.space = {
    id: 'abacus',
    walk: 'swap',
    words: {
      isolate: { label: 'One rod', title: 'The selected session on its own rod, beside the MCP servers' },
      separate: { label: 'Wide beads', title: 'More room between the beads on every rod' },
      help: 'Each session is one rod of an abacus. Up and Down walk from rod to rod. Left and Right walk the beads on a rod. ' +
        'Page Up and Page Down step through everything, Home and End jump to the ends, Escape clears the selection or leaves One rod, ' +
        'Enter shows one rod, Ctrl+Enter opens a file or address. Drag up or down to slide from rod to rod. The wheel, plus and minus ' +
        'step to the next rod. Shift-drag pans. Selecting centres that bead. F frames every rod, R returns to the start.'
    },
    camera: {
      start: { yaw: 0, pitch: 0 }, turn: 'locked', tilt: 'locked',
      drag: 'slide', altDrag: 'pan', wheel: 'step', zoom: [280, 18000], flat: true, select: 'pivot'
    },
    layout(input) {
      const { model, selected, isolated, separated, palette } = input;
      const g = 76 * (separated ? 1.6 : 1), one = isolated != null;
      const shown = n => !n.folded && (!one || n.col === isolated || n.col === -1);
      const rodOf = col => (col < 0 ? -3 * g : 120 + col * 4 * g);
      const places = new Map(), pts = [], rods = new Map();
      for (const n of model.nodes.values()) {
        if (!shown(n)) continue;
        const y = rodOf(n.col);
        rods.set(n.col, y);
        let at;
        if (n.col < 0) at = [n.slot * g, y - (n.cls === 'stack' ? g : 0), 0];
        else if (n.cls === 'agent') at = [-1.5 * g, y + g, 0];
        else if (n.cls === 'stack') at = [10 * g, y + (FLOOR[n.floor] || 0) * g, 0];
        else at = [n.slot * g, y + (ROW[n.cls] || 0) * g, 0];
        places.set(n.id, { at: at });
        pts.push(at);
      }
      const box = bounds(pts, 70);
      const wires = [], posts = [], names = namesOf(model);
      const texts = [];
      for (const [col, y] of rods) {
        if (col < 0) {
          posts.push([[-0.6 * g, y - 2 * g, 0], [-0.6 * g, y + g, 0]]);
          texts.push({ text: 'MCP', at: [-0.6 * g, y + 1.4 * g, 0], color: palette.cls.mcp, alpha: 1, size: 11, align: 'center' });
          continue;
        }
        for (const lift of [1, 0, -1]) wires.push([[-2 * g, y + lift * g, 0], [10.6 * g, y + lift * g, 0]]);
        posts.push([[-2 * g, y - 1.4 * g, 0], [-2 * g, y + 1.4 * g, 0]], [[10.6 * g, y - 1.4 * g, 0], [10.6 * g, y + 1.4 * g, 0]]);
        const name = names.get(col);
        if (name && texts.length < 36) texts.push({ text: cut(name, 18), at: [-2.3 * g, y, 0], color: palette.caption, alpha: 1, size: 11, align: 'right' });
      }
      const scenery = [];
      if (posts.length) scenery.push({ lines: posts, color: E.decor(palette, 0), alpha: .9, width: 2.4 });
      if (wires.length) scenery.push({ lines: wires, color: E.decor(palette, 1), alpha: .85, width: 1.3 });
      scenery.push(...texts);
      const out = {
        places, box, scenery,
        axis: { origin: [0, 0, 0], dir: [0, 1, 0], min: -100000, max: 100000, step: 4 * g, stops: [...rods.values()] },
        route(item, a, b) {
          const A = a.middle, B = b.middle;
          if (!A || !B) return null;
          return E.spaceKit.elbow(A, B, 'xy');
        }
      };
      const lit = litOf(model, places, selected);
      if (lit) out.lit = lit;
      return out;
    }
  };

  function bounds(pts, pad) {
    if (!pts.length) return { min: [-240, -160, -60], max: [240, 200, 60] };
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const p of pts) for (let i = 0; i < 3; i++) { if (p[i] < min[i]) min[i] = p[i]; if (p[i] > max[i]) max[i] = p[i]; }
    return { min: min.map(v => v - pad), max: max.map(v => v + pad) };
  }
  function namesOf(model) {
    const out = new Map();
    for (const n of model.nodes.values()) if (n.cls === 'agent' && typeof n.space === 'string' && n.space.trim()) out.set(n.col, n.space.trim());
    return out;
  }
  function litOf(model, places, selected) {
    if (!selected || !places.has(selected)) return null;
    const col = model.nodes.get(selected).col, ids = [];
    for (const id of places.keys()) if (model.nodes.get(id).col === col) ids.push(id);
    return ids.slice(0, 200);
  }
  function cut(text, n) { return text.length > n ? text.slice(0, n - 1) + '\u2026' : text; }

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
