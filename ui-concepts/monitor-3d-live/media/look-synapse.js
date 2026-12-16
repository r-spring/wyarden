/* Wyarden 3D monitor: Synapse look. Adapted from Entridir (GPL v3), commit 63197c31, modes-glass-synapse.js, world.js, worlds.css. */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes, K = E.spaceKit, TAU = Math.PI * 2;

  const O = { bg: '#100817', panel: '#1c1026', text: '#eddbf4', muted: '#a087b3', primary: '#e59be3', secondary: '#8be0cf', alert: '#ff8b9d' };
  const TRUNK = '#a78cc8', MONO = "Consolas, 'Liberation Mono', monospace", SERIF = "Georgia, 'Times New Roman', serif";
  const PX = 300, YB = 120, YC = 45, R0 = 84, DK = 60, W = 44, RTIP = R0 + 4 * DK, XD0 = 60, XDP = 80, LONG = 1.6;
  const BRANCHES = ['S', 'T', 'R'], LEAN = { S: -Math.PI / 3, T: 0, R: Math.PI / 3 }, PHASE = { S: .7, T: 2.1, R: 3.5 };
  const BRANCH = { agent: 'S', tool: 'T', resource: 'R' }, NAMED = { S: 'SUBAGENTS', T: 'TOOLS', R: 'RESOURCES' };

  function bead(r, el, y = 0) {
    const base = y + r * .9 * el, vertices = [[0, base + r * 1.5 * el, 0], [0, base - r * .9 * el, 0]], lines = [];
    for (let i = 0; i < 8; i++) {
      const a = i / 8 * TAU;
      vertices.push([Math.cos(a) * r, base + Math.sin(a * 2) * r * .13, Math.sin(a) * r]);
      lines.push([0, i + 2], [1, i + 2], [i + 2, 2 + (i + 1) % 8]);
    }
    return { vertices, lines };
  }
  function nerve(points, phase, n = 5) {
    const out = [];
    for (let s = 0; s < points.length - 1; s++) {
      const a = points[Math.max(0, s - 1)], b = points[s], c = points[s + 1], d = points[Math.min(points.length - 1, s + 2)];
      for (let st = s ? 1 : 0; st <= n; st++) {
        const t = st / n, t2 = t * t, t3 = t2 * t;
        const p = b.map((v, i) => .5 * (2 * v + (-a[i] + c[i]) * t + (2 * a[i] - 5 * v + 4 * c[i] - d[i]) * t2 + (-a[i] + 3 * v - 3 * c[i] + d[i]) * t3));
        const wave = Math.sin((s + t) * 4 + phase) * 3;
        out.push([p[0] + wave * Math.cos(phase), p[1], p[2] + wave * Math.sin(phase)]);
      }
    }
    return out;
  }

  const look = {
    id: 'synapse', name: 'Synapse', themeName: 'Synapse', themes: ['orbital', 'glasshouse'], theme: 'dark',
    claims: {}, font: MONO, lineWidth: 1, glow: true, caption: t => t.toUpperCase(),
    palette: {
      bg: O.bg, panel: O.panel, line: '#332039', ink: O.text, caption: O.text, muted: O.muted, accent: O.primary,
      cls: { agent: O.primary, subagent: O.secondary, tool: O.primary, mcp: O.primary, resource: O.secondary },
      floor: { agent: TRUNK, mcp: TRUNK, tool: TRUNK, resource: TRUNK },
      state: { needs: '#ffd48a', failed: O.alert, working: O.text, unclear: O.muted, idle: O.muted, done: TRUNK },
      clash: O.alert, ground: { shape: 'round', at: [.45, .5], stops: [[0, '#2f103b'], [.75, O.bg]] }, captionNode: true,
      decor: ['#d7a4eb', '#97b6ca', '#9f81b3', '#a88dcc', TRUNK],
      fill: .08, solid: .85, floorFill: 0, floorLine: .22, post: .16, captionBack: 0, captionHalo: .8
    },
    page: {
      ui: MONO, titleFont: SERIF, titleStyle: 'italic', titleWeight: '400', titleSize: '20px', titleSpacing: '0px',
      titleCase: 'none', titleColor: '#f1c9ee', headFont: SERIF, labelFont: MONO, labelSpacing: '1px', labelCase: 'uppercase', radius: '14px'
    },
    mesh(key) {
      switch (key) {
        case 'agent': return S.merge(bead(18, .85), S.ring(24, 16, 'xz', 18 * .9 * .85));
        case 'subagent': return bead(10, 1.25);
        case 'tool': return { vertices: [[0, 28, 0], [0, 10, 0], [-11, 2, 8], [10, 1, 6], [0, 0, -11]], lines: [[0, 1], [1, 2], [1, 3], [1, 4]], faces: [] };
        case 'mcp': return S.merge(S.ring(13, 12, 'xy', 13), bead(6, .8, 13 - 6 * .9 * .8));
        case 'resource.file':
        case 'resource.url': return { vertices: [[0, 0, 0], [-11, 23, -5], [0, 46, 0], [11, 23, 5], [0, 23, -10], [0, 23, 10]], lines: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [4, 2], [0, 5], [5, 2], [1, 3]] };
        case 'resource.context': return bead(12, .85);
        case 'stack': return S.merge(bead(7, .7), bead(7, .7, 12), bead(7, .7, 24));
      }
      throw new Error('Synapse look: no mesh for "' + key + '"');
    }
  };

  const HALF = Object.fromEntries(['agent', 'subagent', 'tool', 'mcp', 'resource.file', 'resource.url', 'resource.context', 'stack']
    .map(k => [k, Math.max(...look.mesh(k).vertices.map(v => v[1])) / 2]));
  const halfOf = n => HALF[n.cls === 'stack' ? 'stack' : n.cls === 'resource' ? 'resource.' + n.kind : n.cls] || 15;

  look.space = {
    id: 'nerve',
    words: {
      isolate: { label: 'One cell', title: 'The selected session\'s cell alone, turned toward you, with the MCP servers in the gap' },
      separate: { label: 'Long branches', title: 'Every branch grows longer, so the beads on it stand farther apart' },
      help: 'Arrow keys move the selection: Left and Right along one kind of thing, cell after cell, Up and Down ' +
        'through a cell\'s agent, the MCP servers, its tools and its files. Page Up and Page Down step through ' +
        'everything, Home and End jump to the ends, Escape clears the selection, Enter shows the selected cell alone, ' +
        'Ctrl+Enter opens the selected file or address. Shift with Left or Right slides the view, plus and minus zoom, ' +
        'F frames everything, and R goes back to the start.'
    },
    camera: { start: { yaw: -0.45, pitch: 0.10 }, turn: 'free', tilt: [-1.0, 1.0], drag: 'slide', altDrag: 'turn', wheel: 'zoom', zoom: [260, 14000], select: 'none' },
    layout({ model, selected, isolated, separated, palette: pal, heightOf }) {
      const grow = separated ? LONG : 1, STRAND = { S: pal.cls.subagent, T: E.decor(pal, 0), R: E.decor(pal, 1) };
      const places = new Map(), mids = new Map(), paths = new Map(), cells = new Map(), servers = [];
      const shown = n => isolated == null || n.col === isolated || n.col === -1;
      const cellOf = col => {
        let cell = cells.get(col);
        if (!cell) {
          const beta = col % 2 ? -1 : 1, X = PX * Math.floor(col / 2);
          cell = { col, beta, X, B: [X, beta * YB, 0], Tc: [X, beta * YC, 0], used: model.columns[col] != null, agent: null, ids: [], branch: {}, axon: null };
          for (const br of BRANCHES) cell.branch[br] = { d: [0, beta * Math.cos(LEAN[br]), Math.sin(LEAN[br])], p: [0, -beta * Math.sin(LEAN[br]), Math.cos(LEAN[br])], top: -1, pile: '', beads: [], axis: null, stub: null };
          cells.set(col, cell);
        }
        return cell;
      };
      const axonOf = cell => cell.axon || (cell.axon = nerve([cell.B, cell.Tc], (cell.col * 1.37 + 4.9) % TAU, 6));
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n)) continue;
        let M, side = 0, hangs = false;
        if (n.col < 0) { M = [XD0 + XDP * n.slot, 0, 0]; servers.push({ n, M }); }
        else {
          const cell = cellOf(n.col), b = cell.branch[BRANCH[n.floor] || 'T'];
          hangs = cell.beta < 0; cell.ids.push(n.id);
          if (n.cls === 'agent') { M = cell.B; cell.agent = n; }
          else if (n.cls === 'stack' || n.slot > 7) { M = K.add(cell.B, b.d, grow * RTIP); b.pile = n.id; }
          else {
            const j = Math.floor(n.slot / 2), e = n.slot % 2 ? 1 : -1, knot = K.add(cell.B, b.d, grow * (R0 + DK * j));
            M = j % 2 ? K.add(knot, b.p, W * e) : [knot[0] + W * e, knot[1], knot[2]];
            if (j % 2 === 0) side = e;
            b.top = Math.max(b.top, j); b.beads.push({ id: n.id, j, M });
          }
        }
        mids.set(n.id, M); paths.set(n.id, [M]);
        const h = (typeof heightOf === 'function' ? heightOf(n.id) / 2 : 0) || halfOf(n);
        places.set(n.id, hangs ? { at: [M[0], M[1] + h, M[2]], up: [0, -1, 0], forward: [0, 0, -1], side } : { at: [M[0], M[1] - h, M[2]], side });
      }
      for (const cell of cells.values()) for (const br of BRANCHES) {
        const b = cell.branch[br], phase = (cell.col * 1.37 + PHASE[br]) % TAU, last = b.pile ? 3 : b.top;
        if (last < 0) { if (cell.used) b.stub = nerve([cell.B, K.add(cell.B, b.d, 50)], phase, 4); continue; }
        const knots = [cell.B];
        for (let j = 0; j <= last; j++) knots.push(K.add(cell.B, b.d, grow * (R0 + DK * j)));
        if (b.pile) knots.push(K.add(cell.B, b.d, grow * RTIP));
        b.axis = nerve(knots, phase, 4);
        for (const bd of b.beads) paths.set(bd.id, [cell.B, ...b.axis.slice(1, 4 * (bd.j + 1) + 1), bd.M]);
        if (b.pile) paths.set(b.pile, [cell.B, ...b.axis.slice(1)]);
      }
      const span = xs => (xs.length ? [Math.min(...xs) - 100, Math.max(...xs) + 100] : [-100, 100]);
      const [xL, xR] = span([...cells.values()].map(c => c.X).concat(servers.map(s => s.M[0])));
      const sel = selected ? model.visibleId(selected) : null, chosen = sel && places.has(sel) ? model.nodes.get(sel) : null;
      const lit = [], lines = [];
      let style = null;
      if (chosen && chosen.col < 0) {
        if (chosen.cls === 'mcp') {
          lit.push(sel); style = { color: pal.accent, alpha: .6, width: 1, dash: [3, 4] };
          for (const key of chosen.usedBy) {
            const s = model.sessions.get(key), cell = s && cells.get(s.col);
            if (!cell || !cell.used) continue;
            lines.push(axonOf(cell), [cell.Tc, mids.get(sel)]);
            if (cell.agent) lit.push(cell.agent.id);
          }
        }
      } else if (chosen) {
        const cell = cells.get(chosen.col);
        if (chosen.cls === 'agent') {
          lit.push(...cell.ids); style = { color: pal.ink, alpha: .7, width: 1.5 };
          if (cell.used) lines.push(axonOf(cell));
          for (const br of BRANCHES) {
            const b = cell.branch[br];
            if (b.axis) lines.push(b.axis); else if (b.stub) lines.push(b.stub);
            for (const bd of b.beads) lines.push([b.axis[4 * (bd.j + 1)], bd.M]);
          }
        } else { lit.push(sel); style = { color: pal.ink, alpha: .9, width: 1.8 }; if (cell.agent) lit.push(cell.agent.id); lines.push(paths.get(sel)); }
      }
      const dots = [], axons = [], axes = { S: [], T: [], R: [] }, twigs = { S: [], T: [], R: [] };
      for (let x = xL; x <= xR + 1e-6; x += 24) dots.push([x, 38, 0], [x, -38, 0]);
      for (const cell of cells.values()) {
        if (cell.used) axons.push(axonOf(cell), E.strokes.ring(cell.Tc, 9, 6));
        for (const br of BRANCHES) {
          const b = cell.branch[br];
          if (b.axis) axes[br].push(b.axis); else if (b.stub) twigs[br].push(b.stub);
          for (const j of new Set(b.beads.map(bd => bd.j))) dots.push(b.axis[4 * (j + 1)]);
          for (const bd of b.beads) twigs[br].push([b.axis[4 * (bd.j + 1)], bd.M]);
        }
      }
      const scenery = [
        { fill: [[[xL, -YC, 0], [xR, -YC, 0], [xR, YC, 0], [xL, YC, 0]]], color: E.decor(pal, 4), alpha: .05 },
        { lines: [[[xL, YC, 0], [xR, YC, 0]], [[xL, -YC, 0], [xR, -YC, 0]]], color: E.decor(pal, 3), alpha: .35, width: .9 },
        { dots, color: E.decor(pal, 2), alpha: .5, size: 1.2 },
        ...K.nonEmpty([
          { lines: axons, color: E.decor(pal, 4), alpha: .43, width: 1.15 },
          ...BRANCHES.map(br => ({ lines: axes[br], color: STRAND[br], alpha: br === 'T' ? .45 : .42, width: 1.15 })),
          ...BRANCHES.map(br => ({ lines: twigs[br], color: STRAND[br], alpha: .22, width: .7 }))
        ])
      ];
      if (lines.length) scenery.push({ lines, ...style });
      scenery.push({ text: 'MCP SERVERS · THE GAP', at: [xL - 8, 0, 0], color: E.decor(pal, 2), alpha: .63, size: 8, align: 'right' });
      const named = [...cells.values()].filter(c => c.used).sort((a, b) => a.col - b.col);
      if (named.length) for (const br of BRANCHES) {
        const at = K.add(named[0].B, named[0].branch[br].d, 42 * grow);
        scenery.push({ text: NAMED[br], at: [at[0] - 26, at[1], at[2]], color: STRAND[br], alpha: .55, size: 8, align: 'right' });
      }
      for (const cell of named) {
        const name = cell.agent && typeof cell.agent.space === 'string' ? cell.agent.space.trim() : '';
        if (name) scenery.push({ label: name, kind: 'name', at: [cell.X + 14, cell.beta * 84, 0] });
      }
      const one = isolated != null, key = one ? model.columns[isolated] : null;
      const used = one ? servers.filter(s => key != null && s.n.usedBy && s.n.usedBy.has(key)) : servers;
      const [bL, bR] = one ? span([...cells.values()].map(c => c.X).concat(used.map(s => s.M[0]))) : [xL, xR];
      const fit = [[bL, -YC, 0], [bR, -YC, 0], [bL, YC, 0], [bR, YC, 0]];
      const hold = pts => { const b = K.box(pts, 60); for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) fit.push([x, y, z]); };
      for (const cell of cells.values()) hold([cell.B, ...BRANCHES.map(br => K.add(cell.B, cell.branch[br].d, 144 * grow)), ...cell.ids.map(id => mids.get(id))]);
      if (used.length) hold(used.map(s => s.M));
      return {
        places, scenery, box: K.box(fit), fit, lit,
        axis: { origin: [0, 0, 0], dir: [1, 0, 0], min: xL, max: xR, step: PX },
        view: one ? { yaw: -1.1, pitch: 0.10 } : undefined,
        route(item, a, b) {
          const Ma = mids.get(a.id), Mb = mids.get(b.id), ca = a.node.col, cb = b.node.col;
          if (!Ma || !Mb) return null;
          if (item.kind === 'clash') return K.quad(Ma, [(Ma[0] + Mb[0]) / 2, 0, 0], Mb, 14);
          if (item.kind === 'tool') return ca >= 0 && ca === cb ? paths.get(a.id).slice().reverse().concat(paths.get(b.id).slice(1)) : null;
          if (item.kind === 'mcp') return ca >= 0 && cb < 0 ? paths.get(a.id).slice().reverse().concat(axonOf(cells.get(ca)).slice(1), [b.port || Mb]) : null;
          if (item.kind !== 'touch' || cb < 0) return null;
          const cell = cells.get(cb);
          if (ca < 0) return [Ma, cell.Tc].concat(axonOf(cell).slice().reverse().slice(1), paths.get(b.id).slice(1));
          const mid = [0, 1, 2].map(k => (Ma[k] + Mb[k]) / 2), out = [0, 1, 2].map(k => mid[k] - cell.B[k]), far = Math.hypot(...out);
          return K.quad(Ma, far > 0 ? K.add(mid, out, 40 / far) : mid, Mb, 14);
        }
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
