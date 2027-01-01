/* Wyarden 3D monitor: Signal Terrain look. Adapted from Entridir (GPL v3), commit 63197c31, modes-horizon-terrain.js, world.js, worlds.css. */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes, K = E.spaceKit;

  const MONO = "Consolas, 'Liberation Mono', monospace", SERIF = "Georgia, 'Times New Roman', serif";
  const G = 64, SPUR = 288, SOUTH = 144, D0 = 96, PASS_X = -288, STEP = 20, LEVELS = 12;
  const BAND = { agent: 0, tool: 1, resource: 2 }, INTERVALS = [1, 2, 3, 4, 6, 12];

  function beacon(h, dx = 0) {
    const q = 1.25, r = 7 * q, top = h + 12, ring = top - 10 * q;
    return {
      vertices: [[dx, 0, 0], [dx, top, 0], [dx - r, ring, 0], [dx + r, ring, 0], [dx, ring, -r], [dx, ring, r], [dx, top + 9 * q, 0]],
      lines: [[0, 1], [2, 4], [4, 3], [3, 5], [5, 2], [2, 6], [3, 6], [4, 6], [5, 6]]
    };
  }
  const height = (x, z) => 90 * Math.exp(-((x + 60) ** 2 + (z + 80) ** 2) / 55000)
    + 55 * Math.exp(-((x - 290) ** 2 + (z + 40) ** 2) / 24000) + 19 * Math.sin(x * .009 + z * .004) + 12 * Math.cos(z * .013) - 42 + Math.sin(x * .003) * 3;
  const GRID_STEP = 45, GRID_MIN = -495, GRID_N = 23;
  const GRID_H = Array.from({ length: GRID_N }, (_, i) => Array.from({ length: GRID_N }, (_, j) => height(GRID_MIN + i * GRID_STEP, GRID_MIN + j * GRID_STEP)));
  function useOf(model, n) {
    if (n.cls === 'stack') {
      const cell = model.cells.get(n.col + '|' + n.floor);
      let sum = 0;
      for (const id of cell ? cell.folded : []) { const f = model.nodes.get(id); if (f && f.cls !== 'stack') sum += useOf(model, f); }
      return sum;
    }
    const u = n.cls === 'resource' ? n.touches : n.calls;
    return Number.isFinite(u) && u > 0 ? u : 0;
  }
  function cross(p, level, out) {
    const below = p.map(q => q[1] < level), cut = [];
    for (let e = 0; e < 4; e++) {
      const a = p[e], b = p[(e + 1) % 4];
      if (below[e] === below[(e + 1) % 4]) { cut.push(null); continue; }
      const t = (level - a[1]) / (b[1] - a[1]);
      cut.push([a[0] + (b[0] - a[0]) * t, level + .3, a[2] + (b[2] - a[2]) * t]);
    }
    const hits = cut.filter(Boolean);
    if (hits.length === 2) { out.push(hits); return; }
    if (hits.length !== 4) return;
    const high = (p[0][1] + p[1][1] + p[2][1] + p[3][1]) / 4 >= level;
    for (let k = 0; k < 4; k++) if (below[k] === high) out.push([cut[(k + 3) % 4], cut[k]]);
  }

  const look = {
    id: 'signal-terrain', name: 'Signal Terrain', themeName: 'Signal Terrain', themes: ['paper', 'event-horizon'], theme: 'dark',
    claims: {}, font: MONO, lineWidth: 1, glow: true, caption: t => t.toUpperCase(),
    page: {
      ui: MONO, headFont: SERIF, labelFont: MONO, titleFont: SERIF, titleStyle: 'italic', titleWeight: '400',
      titleSize: '20px', titleSpacing: '-0.5px', titleCase: 'none', titleColor: '#e3d5a9', labelSpacing: '1.4px', labelCase: 'uppercase', radius: '3px'
    },
    palette: {
      bg: '#07191a', panel: '#0b2423', line: '#344b38', ink: '#e7dbb8', caption: '#e7dbb8', muted: '#94a58b', accent: '#bacf88',
      cls: { agent: '#bacf88', subagent: '#e0b96e', tool: '#bacf88', resource: '#e0b96e', mcp: '#e0b96e' },
      state: { needs: '#e0b96e', failed: '#ff785e', working: '#e7dbb8', unclear: '#a3bc89', idle: '#94a58b', done: '#6b7b4d' },
      clash: '#ff785e', ground: { shape: 'round', at: [.5, .6], stops: [[0, '#133c32'], [.8, '#07191a']] },
      decor: ['#4c7c70', '#d4c88e', '#a6bc7e', '#d9bc78', '#a3bc89'],
      captionNode: true, fill: 0, solid: 0, floorFill: 0, floorLine: .35, post: .3, captionBack: 0, captionHalo: .8
    },
    mesh(key) {
      if (key === 'agent') return beacon(42);
      if (key === 'stack') return S.merge(beacon(14, -18), beacon(20), beacon(14, 18));
      if (['subagent', 'tool', 'mcp', 'resource.file', 'resource.url', 'resource.context'].includes(key)) return beacon(25);
      throw new Error('Signal Terrain look: no mesh for "' + key + '"');
    },
    backdrop(scene) {
      if (scene.anchors && scene.anchors.pass) return [];
      const pal = this.palette, LOW = E.decor(pal, 0), CONTOUR = E.decor(pal, 1), MID = E.decor(pal, 2), HIGH = E.decor(pal, 3);
      const GOLD = pal.cls.subagent, GREEN = E.decor(pal, 4), { min, max } = scene.bounds, cx = (min[0] + max[0]) / 2, cz = (min[2] + max[2]) / 2;
      const k = Math.max(1, (Math.max(max[0] - min[0], max[2] - min[2]) + 400) / 990), base = min[1] - 30 - 80 * k;
      const P = (x, z, y) => [cx + x * k, base + (y ?? height(x, z)) * k, cz + z * k];
      const high = [], mid = [], low = [], contours = [];
      for (let i = 0; i < GRID_N - 1; i++) {
        const x = GRID_MIN + i * GRID_STEP, x1 = x + GRID_STEP;
        for (let j = 0; j < GRID_N - 1; j++) {
          const z = GRID_MIN + j * GRID_STEP, z1 = z + GRID_STEP, y = GRID_H[i][j], p0 = P(x, z, y);
          (y > 35 ? high : y > 0 ? mid : low).push([p0, P(x1, z, GRID_H[i + 1][j])], [p0, P(x, z1, GRID_H[i][j + 1])]);
        }
      }
      for (const level of [-25, 0, 25, 50, 75]) for (let i = 1; i < GRID_N - 2; i++) {
        const x = GRID_MIN + i * GRID_STEP, x1 = x + GRID_STEP;
        for (let j = 1; j < GRID_N - 2; j++) {
          const z = GRID_MIN + j * GRID_STEP, z1 = z + GRID_STEP;
          const h0 = GRID_H[i][j], h1 = GRID_H[i + 1][j], h2 = GRID_H[i + 1][j + 1], h3 = GRID_H[i][j + 1];
          if (Math.min(h0, h1, h2, h3) >= level || Math.max(h0, h1, h2, h3) < level) continue;
          const cx = [x, x1, x1, x], cz = [z, z, z1, z1], ch = [h0, h1, h2, h3], pts = [];
          for (let e = 0; e < 4; e++) {
            const n = (e + 1) % 4, ha = ch[e], hb = ch[n];
            if ((ha < level && hb >= level) || (hb < level && ha >= level)) {
              const t = (level - ha) / (hb - ha);
              pts.push(P(cx[e] + (cx[n] - cx[e]) * t, cz[e] + (cz[n] - cz[e]) * t, level + .3));
            }
          }
          if (pts.length === 2) contours.push(pts);
        }
      }
      const name = (text, x, z, lift, color, alpha) => ({ text, at: P(x, z, height(x, z) + lift), color, alpha, size: 10, align: 'center' });
      const ax = -400, az = -180, tip = P(ax, az - 25, 0);
      return [
        { lines: low, color: LOW, alpha: .24, width: .65 }, { lines: mid, color: MID, alpha: .24, width: .65 },
        { lines: high, color: HIGH, alpha: .24, width: .65 }, { lines: contours, color: CONTOUR, alpha: .28, width: .9 },
        { lines: [[P(ax, az + 25, 0), tip], [P(ax - 8, az - 10, 0), tip, P(ax + 8, az - 10, 0)]], color: GOLD, alpha: .8, width: 1 },
        { text: 'N', at: P(ax, az - 45, 8), color: GOLD, alpha: .8, size: 12, align: 'center' },
        name('CONTEXT RESERVE', -300, -260, 10, GREEN, .75), name('DELIVERY RIDGE', 305, 10, 8, GOLD, .7), name('CAPABILITY BASIN', -10, 340, 9, GREEN, .7)
      ];
    },
    space: {
      id: 'terrain',
      words: {
        isolate: { label: 'Survey region', title: 'The selected session’s ridge alone, brought up beside the pass with every MCP server' },
        separate: { label: 'Raise relief', title: 'Every height two and a half times taller; nothing moves sideways' },
        help: 'Arrow keys move the selection: Left and Right across the sessions, Up and Down through a session’s ' +
          'classes and the MCP servers. Page Up and Page Down step through everything, Home and End jump to the ends, ' +
          'Escape clears the selection, Enter surveys the selected session alone, Ctrl+Enter opens the selected file or ' +
          'address. Selecting walks the view to its ridge. Shift with an arrow walks a step. Plus and minus zoom, ' +
          'F frames everything, R goes back to the pass. The inspector beside the scene holds the selected item’s details as text.'
      },
      camera: { start: { yaw: 1.40, pitch: 0.85 }, turn: [0.5, 2.3], tilt: [0.2, 0.9], drag: 'ground', altDrag: 'turn', wheel: 'zoom', zoom: [300, 9000], select: 'focus' },
      layout({ model, selected, isolated, separated, palette, heightOf }) {
        const R = separated ? 2.5 : 1, one = isolated != null, shown = col => col === -1 || !one || col === isolated;
        const spur = col => { const south = col % 2 !== 0, k = col === isolated ? 0 : Math.floor(col / 2); return { s: south ? -1 : 1, xs: SPUR * k + (south ? SOUTH : 0) }; };
        const LOW = E.decor(palette, 0), CONTOUR = E.decor(palette, 1), MID = E.decor(palette, 2), HIGH = E.decor(palette, 3);
        const places = new Map(), regions = new Map(), dock = new Array(9).fill(null);
        const regionOf = col => {
          let r = regions.get(col);
          if (!r) { const { s, xs } = spur(col); regions.set(col, r = { col, s, xs, spots: [], agent: null, top: 0 }); }
          return r;
        };
        for (const [c, key] of model.columns.entries()) if (key != null && shown(c)) regionOf(c);
        let top = -Infinity;
        for (const n of model.nodes.values()) {
          if (n.folded || !shown(n.col)) continue;
          const y = STEP * R * Math.min(LEVELS, Math.log2(1 + useOf(model, n)));
          let at;
          if (n.col < 0) { at = [PASS_X, y, G * (n.slot - 4)]; if (n.slot >= 0 && n.slot < 9) dock[n.slot] = y; }
          else {
            const r = regionOf(n.col), l = n.slot % 3 - 1, j = 3 * (BAND[n.floor] || 0) + Math.floor(n.slot / 3);
            at = [r.xs + G * l, y, r.s * (D0 + G * j)];
            r.spots.push({ i: l, j, y }); r.top = Math.max(r.top, y);
            if (n.cls === 'agent') r.agent = n;
          }
          places.set(n.id, { at }); top = Math.max(top, y + heightOf(n.id));
        }
        if (top === -Infinity) top = 50;
        const shownRegions = [...regions.values()].sort((a, b) => a.col - b.col);
        for (const r of shownRegions) {
          const at = new Map(r.spots.map(p => [p.i + ',' + p.j, p.y]));
          r.h = [];
          for (let j = -1; j <= 9; j++) {
            const row = [];
            for (let i = -2; i <= 2; i++) {
              let h = 0;
              if (Math.abs(i) <= 1 && j >= 0 && j <= 8) {
                if (at.has(i + ',' + j)) h = at.get(i + ',' + j);
                else {
                  let sum = 0, cnt = 0;
                  for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) if ((di || dj) && at.has((i + di) + ',' + (j + dj))) { sum += at.get((i + di) + ',' + (j + dj)); cnt++; }
                  h = cnt ? .75 * sum / cnt : 0;
                }
              }
              row.push(h);
            }
            r.h.push(row);
          }
          r.P = (i, j) => [r.xs + G * i, r.h[j + 1][i + 2], r.s * (D0 + G * j)];
        }
        const passH = Array.from({ length: 11 }, (_, idx) => {
          const i = idx - 5;
          if (Math.abs(i) > 4) return 0;
          if (dock[i + 4] != null) return dock[i + 4];
          const near = [dock[i + 3], dock[i + 5]].filter(v => v != null);
          return near.length ? .75 * near.reduce((a, b) => a + b, 0) / near.length : 0;
        });
        const passP = (row, i) => [PASS_X + G * (row - 1), row === 1 ? passH[i + 5] : 0, G * i], passGrid = passH.map(h => [0, h, 0]);
        const bilinear = (grid, u, v) => {
          const i = Math.min(Math.floor(u), grid[0].length - 2), j = Math.min(Math.floor(v), grid.length - 2), fu = u - i, fv = v - j;
          return (grid[j][i] * (1 - fu) + grid[j][i + 1] * fu) * (1 - fv) + (grid[j + 1][i] * (1 - fu) + grid[j + 1][i + 1] * fu) * fv;
        };
        const ground = (x, z) => {
          let g = 0;
          for (const r of shownRegions) { const u = (x - r.xs) / G + 2, v = (r.s * z - D0) / G + 1; if (u >= 0 && u <= 4 && v >= 0 && v <= 10) g = Math.max(g, bilinear(r.h, u, v)); }
          const u = (x - PASS_X) / G + 1, v = z / G + 5;
          return u >= 0 && u <= 2 && v >= 0 && v <= 10 ? Math.max(g, bilinear(passGrid, u, v)) : g;
        };
        const bands = [[], [], []], feet = [], litFeet = [], cells = [];
        const seg = (a, b) => { const h = (a[1] + b[1]) / 2 / R; bands[h < 20 ? 0 : h < 60 ? 1 : 2].push([a, b]); };
        const chosen = selected ? model.nodes.get(selected) : null, chosenPlace = chosen && places.get(chosen.id);
        for (const r of shownRegions) {
          for (let j = 0; j <= 8; j++) for (let i = -2; i < 2; i++) seg(r.P(i, j), r.P(i + 1, j));
          for (let i = -1; i <= 1; i++) for (let j = -1; j < 9; j++) seg(r.P(i, j), r.P(i, j + 1));
          (chosenPlace && chosen.col === r.col ? litFeet : feet).push(K.rectXZ(r.xs - 128, r.s * 32, r.xs + 128, r.s * 672, 0, true));
          for (let j = -1; j < 9; j++) for (let i = -2; i < 2; i++) cells.push([r.P(i, j), r.P(i + 1, j), r.P(i + 1, j + 1), r.P(i, j + 1)]);
        }
        for (let i = -5; i < 5; i++) seg(passP(1, i), passP(1, i + 1));
        for (let i = -4; i <= 4; i++) { seg(passP(0, i), passP(1, i)); seg(passP(1, i), passP(2, i)); }
        feet.push(K.rectXZ(-352, -320, -224, 320, 0, true));
        for (let row = 0; row < 2; row++) for (let i = -5; i < 5; i++) cells.push([passP(row, i), passP(row + 1, i), passP(row + 1, i + 1), passP(row, i + 1)]);
        let contours = [];
        const cellLo = new Float64Array(cells.length), cellHi = new Float64Array(cells.length);
        for (let ci = 0; ci < cells.length; ci++) {
          const c = cells[ci];
          cellLo[ci] = Math.min(c[0][1], c[1][1], c[2][1], c[3][1]);
          cellHi[ci] = Math.max(c[0][1], c[1][1], c[2][1], c[3][1]);
        }
        for (const d of INTERVALS) {
          const out = [];
          for (let L = d; L <= LEVELS && out.length <= 560; L += d) {
            const level = STEP * R * L;
            for (let ci = 0; ci < cells.length; ci++) {
              if (cellLo[ci] < level && cellHi[ci] >= level) {
                cross(cells[ci], level, out);
                if (out.length > 560) break;
              }
            }
          }
          if (out.length <= 560) { contours = out; break; }
        }
        const sideTop = s => shownRegions.reduce((h, r) => (r.s === s && r.top > h ? r.top : h), -1);
        const shoulders = [1, -1].map(s => { const H = sideTop(s) < 0 ? STEP * R : sideTop(s); return [320, 437, 555, 672].map((z, k) => [PASS_X, H * k / 3, s * z]); });
        const valley = shownRegions.length ? [[[-224, 0, 0], [Math.max(...shownRegions.map(r => r.xs)) + 128, 0, 0]]] : [];
        const box = { min: [-320, 0, -288], max: [-256, top + 10, 288] };
        for (const r of shownRegions) {
          box.min[0] = Math.min(box.min[0], r.xs - 96); box.max[0] = Math.max(box.max[0], r.xs + 96);
          box.min[2] = Math.min(box.min[2], r.s < 0 ? -704 : 64); box.max[2] = Math.max(box.max[2], r.s < 0 ? -64 : 704);
        }
        const dots = [], inFoot = (x, z) => (x >= -352 && x <= -224 && Math.abs(z) <= 320) || shownRegions.some(r => Math.abs(x - r.xs) <= 128 && r.s * z >= 32 && r.s * z <= 672);
        for (let x = box.min[0] - 192; x <= box.max[0] + 192 && dots.length < 590; x += 96) for (let z = -864; z <= 864 && dots.length < 590; z += 96) if (!inFoot(x, z)) dots.push([x, 0, z]);
        const staff = [], texts = [];
        if (chosenPlace) {
          const [x, y, z] = chosenPlace.at, u = useOf(model, chosen);
          if (y > 0) staff.push([[x, 0, z], [x, y, z]]);
          for (let L = 1; L <= LEVELS && STEP * R * L <= y + 1e-9; L++) staff.push([[x, STEP * R * L, z - 10], [x, STEP * R * L, z + 10]]);
          const word = chosen.cls === 'stack' ? (u === 1 ? ' USE FOLDED' : ' USES FOLDED') : chosen.cls === 'resource' ? (u === 1 ? ' TOUCH' : ' TOUCHES') : (u === 1 ? ' CALL' : ' CALLS');
          const s = chosen.col >= 0 && chosen.col % 2 !== 0 ? -1 : 1;
          texts.push({ text: u + word, at: [x, y, z - s * 18], color: palette.accent, alpha: .8, size: 9, align: s > 0 ? 'left' : 'right' });
        }
        for (const r of shownRegions) {
          if (!r.agent) continue;
          const a = r.agent, calls = Number.isFinite(a.calls) ? a.calls : 0, tail = ' · ' + calls + (calls === 1 ? ' CALL' : ' CALLS');
          let name = String((typeof a.space === 'string' && a.space.trim()) || (typeof a.root === 'string' && a.root.trim()) || '').toUpperCase();
          if (name.length + tail.length > 48) name = name.slice(0, 47 - tail.length) + '…';
          texts.push({ text: name ? name + tail : tail.slice(3), at: [r.xs, 0, r.s * 672], color: MID, alpha: .75, size: 10, align: r.s > 0 ? 'right' : 'left' });
        }
        for (const s of [1, -1]) if (shownRegions.some(r => r.s === s)) [['AGENTS', 160], ['TOOLS', 352], ['RESOURCES', 544]].forEach(([text, z]) => texts.push({ text, at: [-160, 0, s * z], color: MID, alpha: .7, size: 9, align: 'center' }));
        const tip = [-420, 0, -120];
        texts.push({ text: 'MCP PASS', at: [-368, 0, 0], color: HIGH, alpha: .7, size: 10, align: 'center' }, { text: 'N', at: [-420, 8, -90], color: HIGH, alpha: .8, size: 12, align: 'center' });
        const scenery = K.nonEmpty([
          { dots, color: LOW, alpha: .3, size: 1 }, { lines: bands[0], color: LOW, alpha: .24, width: .65 },
          { lines: bands[1], color: MID, alpha: .24, width: .65 }, { lines: bands[2], color: HIGH, alpha: .24, width: .65 },
          { lines: feet, color: palette.line, alpha: .35, width: .7 }, { lines: litFeet, color: palette.accent, alpha: .8, width: 1 },
          { lines: contours, color: CONTOUR, alpha: .28, width: .9 }, { lines: shoulders, color: MID, alpha: .24, width: .65 },
          { lines: valley, color: LOW, alpha: .35, width: .65 }, { lines: staff, color: palette.accent, alpha: .8, width: 1 },
          { lines: [[[-420, 0, -200], tip], [[-428, 0, -135], tip, [-412, 0, -135]]], color: HIGH, alpha: .8, width: 1 }
        ]).concat(texts);
        const focusX = chosenPlace ? (chosen.col < 0 ? PASS_X : spur(chosen.col).xs) : null;
        return {
          places, box, scenery, anchors: { pass: [PASS_X, 0, 0] },
          focus: focusX === null ? undefined : { target: [focusX, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2] },
          route(item, a, b) {
            const A = a.top, B = item.kind === 'clash' ? b.top : (b.port || b.top);
            let c = 0;
            for (let i = 1; i <= 11; i++) {
              const t = i / 12;
              c = Math.max(c, (ground(A[0] + (B[0] - A[0]) * t, A[2] + (B[2] - A[2]) * t) + 12 - (A[1] + (B[1] - A[1]) * t)) / (4 * t * (1 - t)));
            }
            if (item.kind === 'clash') c = Math.max(c, .2 * Math.hypot(B[0] - A[0], B[2] - A[2]));
            return c > 0 ? K.archAlong(A, B, 2 * c, [0, 1, 0], 14) : [A.slice(), B.slice()];
          }
        };
      }
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
