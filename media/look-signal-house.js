/* Wyarden 3D monitor: Signal House look. Palette, typography & cards adapted from Entridir (GPL v3, 63197c31, signal-house). */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes, K = E.spaceKit;
  const C = { paper: '#f4f1e9', ink: '#192b32', muted: '#65726f', line: '#d8d9ce', orange: '#e55c36', green: '#396e56', blue: '#3756a0' };
  const ON_SLATE = { strong: '#ffffff', text: '#e5ece7', quiet: '#8ea49c', rule: '#405258', orange: '#fa9b79', box: '#70837e' };
  const ERROR = '#a53d29', SERIF = "Georgia, 'Times New Roman', serif", SANS = "'Inter', 'Segoe UI', Arial, sans-serif", MONO = "'SFMono-Regular', Consolas, 'Liberation Mono', monospace";

  function house() {
    const b = S.box(24, 12, 20);
    return { vertices: b.vertices.concat([[0, 21, -10], [0, 21, 10], [0, 21, 0], [0, 31, 0]]), lines: b.lines.concat([[3, 8], [2, 8], [7, 9], [6, 9], [8, 9], [10, 11]]) };
  }

  const look = {
    id: 'signal-house', name: 'Signal House', themeName: 'Signal House', themes: ['paper', 'paper-dark'], theme: 'light',
    claims: { classes: true }, font: MONO, lineWidth: 1.1, glow: false, caption: t => t.toUpperCase(),
    palette: {
      bg: C.paper, panel: C.ink, line: C.line, ink: C.ink, caption: C.ink, muted: C.muted, accent: C.orange,
      cls: { agent: C.orange, subagent: C.ink, tool: C.green, mcp: C.blue, resource: C.muted },
      state: { needs: C.orange, failed: ERROR, working: C.blue, unclear: C.muted, idle: C.muted, done: C.green },
      clash: ERROR, decor: [ON_SLATE.box, ON_SLATE.orange, '#b7c4b5'],
      fill: .42, solid: .96, floorFill: .03, floorLine: .45, post: .22, captionBack: 0, captionHalo: .9
    },
    page: {
      ui: SANS, titleFont: SERIF, titleStyle: 'italic', titleWeight: '400', titleSize: '20px', titleSpacing: '-0.5px', titleCase: 'none', titleColor: C.orange,
      headFont: SERIF, labelFont: MONO, labelSpacing: '1.7px', labelCase: 'uppercase', radius: '3px',
      panelInk: ON_SLATE.strong, panelText: ON_SLATE.text, panelMuted: ON_SLATE.quiet, panelLine: ON_SLATE.rule, panelAccent: ON_SLATE.orange
    },
    backdrop(scene) {
      const { min, max } = scene.bounds, a = scene.anchors || {}, pal = this.palette;
      const x0 = min[0] - 60, x1 = max[0] + 60, z0 = min[2] - 60, z1 = max[2] + 60, y = min[1] - 2, dots = [];
      for (let i = 0; i <= 26; i++) for (let j = 0; j <= 16; j++) dots.push([x0 + (x1 - x0) * i / 26, y, z0 + (z1 - z0) * j / 16]);
      const t = Array.isArray(a.title) ? a.title : [min[0] + 125, 0, min[2] + 5], k = 1.2, w = 35 * k, h = 43 * k, P = (u, v) => [t[0] + u, y, t[2] + v];
      const cx = w / 2, half = 12 * k, cz = 9 * k + half, lean = Math.tan(20 * Math.PI / 180) * half;
      const items = [
        { dots, color: E.decor(pal, 2), alpha: 1, size: 1.4 },
        { lines: [[[x0, y, z0], [x1, y, z0]], [[x0, y, z1], [x1, y, z1]]], color: pal.line, alpha: 1, width: 1 },
        { lines: [[P(0, 0), P(w, 0), P(w, h), P(0, h), P(0, 0)]], color: E.decor(pal, 0), alpha: 1, width: 1 },
        { lines: [[P(cx - lean, cz - half), P(cx + lean, cz + half)], [P(cx + lean, cz - half), P(cx - lean, cz + half)], [P(cx - 12.5 * k, cz + 3 * k), P(cx + 12.5 * k, cz + 3 * k)]], color: pal.accent, alpha: 1, width: 1.2 },
        { text: 'SIGNAL HOUSE', at: [t[0] + 55, y, t[2] + 35], color: pal.ink, alpha: 1, size: 20, align: 'left' },
        { text: 'YOUR WORK, IN VIEW', at: [t[0] + 55, y, t[2] + 9], color: pal.muted, alpha: 1, size: 10, align: 'left' }
      ];
      for (const [key, nm] of [['porch', 'PORCH'], ['hall', 'HALL'], ['workshop', 'WORKSHOP'], ['library', 'LIBRARY'], ['yard', 'YARD']])
        if (Array.isArray(a[key])) items.push({ text: nm, at: [a[key][0], y, a[key][2]], color: pal.muted, alpha: 1, size: 10, align: 'right' });
      return items;
    },
    mesh(key) {
      switch (key) {
        case 'agent': return S.merge(S.pyramid(4, 15, 50, 0, Math.PI / 4), S.ring(8, 4, 'xz', 23), S.box(4, 4, 4, 50));
        case 'subagent': return S.box(20, 24, 3);
        case 'tool': return S.merge(S.box(26, 3, 20), S.shift(S.box(3, 7, 20), -11.5));
        case 'mcp': return house();
        case 'resource.file': return S.merge(S.box(20, 2, 26), S.path([[4, 2, -13], [10, 2, -7]]));
        case 'resource.url': return S.merge(S.ring(12, 16, 'xz', 1), S.ring(6, 12, 'xz', 1), S.box(2, 2, 2));
        case 'resource.context': return S.prism(4, 13, 3);
        case 'stack': return S.merge(S.shift(S.box(24, 2, 18), -3), S.box(24, 2, 18, 5), S.shift(S.box(24, 2, 18, 10), 3));
      }
      throw new Error('Signal House look: no mesh for "' + key + '"');
    }
  };

  const BAY = 250, SX = 75, SLOT = 62, R = 250, DOOR_X = -60, QUEUE = 105, DOCK = -1, ROOM = { agent: 0, tool: 1, resource: 2, mcp: 3 };
  const PITCH = 1.05, ZOOM = [480, 5000], CW = 780, CH = 620;

  look.space = {
    id: 'house',
    words: {
      isolate: { label: 'One bay', title: 'The selected session’s bay alone, a one-bay house, with every MCP server in the yard' },
      separate: { label: 'Part rooms', title: 'Pull the porch, the rooms and the yard apart; each wall’s doorway becomes a corridor' },
      help: 'Arrow keys move the selection: Left and Right along a room, Down and Up through a session’s rooms in the order hall, yard, workshop, library. Page Up and Page Down step through everything, Home and End jump to the ends, Escape clears the selection, Enter shows the selected session’s bay alone, Ctrl+Enter opens the selected file or address. Shift with an arrow key pans. Plus and minus zoom. Selecting steps the view into its room, F frames the house, and R goes back to the start.'
    },
    camera: { start: { yaw: 0, pitch: PITCH }, turn: 'locked', tilt: 'locked', drag: 'ground', altDrag: 'ground', wheel: 'zoom', zoom: ZOOM, select: 'focus' },
    layout({ model, selected, isolated, separated, palette: pal }) {
      const iso = isolated != null, BOX = E.decor(pal, 0), SALMON = E.decor(pal, 1), G = separated ? 120 : 0, LANE = iso ? 90 : BAY;
      const shown = n => !iso || n.col === isolated || n.col === DOCK, bay = c => (iso ? 0 : c);
      const bx = c => BAY * c, px = c => BAY * c + BAY / 2, zf = r => r * (R + G), zB = zf(2) + R, zS = zB + G + 70;
      const cell = (c, r, sl) => [bx(c) + (sl % 3 - 1) * SX, 0, zf(r) + 152 + (Math.floor(sl / 3) - 1) * SLOT];
      const q = i => [DOOR_X + QUEUE * i, 0, -55 - G], desk = c => cell(c, 0, 4);
      const standing = []; let cMax = 0, sMax = -1;
      if (!iso) model.columns.forEach((k, i) => { if (k != null && i > cMax) cMax = i; });
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n)) continue;
        standing.push(n);
        if (n.col === DOCK) sMax = Math.max(sMax, n.slot); else if (!iso && n.col > cMax) cMax = n.col;
      }
      const bays = iso ? [0] : Array.from({ length: cMax + 1 }, (_, i) => i), east = bx(iso ? 0 : cMax) + BAY / 2 + 45;
      const doing = new Map(), waiting = [];
      for (const s of model.sessions.values()) {
        const a = model.nodes.get(s.agentId);
        if (!a || a.folded || !shown(a)) continue;
        if (a.status === 'needs') { waiting.push(a); doing.set(a.id, 'porch'); continue; }
        let k = null; for (const c of s.calls.values()) if (c.caller === s.agentId && model.nodes.has(c.target)) k = c;
        if (k && (k.kind === 'tool' || k.kind === 'mcp')) doing.set(a.id, k.kind);
      }
      const since = a => (a.wait && Number.isFinite(a.wait.since) ? a.wait.since : a.since || 0);
      waiting.sort((a, b) => since(a) - since(b) || bay(a.col) - bay(b.col));
      const rank = new Map(waiting.map((a, i) => [a.id, i])), places = new Map(), roomOf = new Map();
      for (const n of standing) {
        let at, room;
        if (n.col === DOCK) { at = [LANE * n.slot, 0, zS]; room = 3; }
        else {
          const c = bay(n.col); room = ROOM[n.floor]; if (room === undefined || room === 3) continue;
          at = cell(c, room, n.slot);
          if (n.cls === 'agent') {
            const d = doing.get(n.id);
            if (d === 'porch') { at = q(rank.get(n.id)); room = -1; }
            else if (d === 'tool') { at = [bx(c), 0, zf(1) + 35]; room = 1; }
            else if (d === 'mcp') { at = [px(c), 0, zB]; room = 2.5; }
            else at = desk(c);
          }
        }
        places.set(n.id, { at }); roomOf.set(n.id, { room, c: n.col === DOCK ? null : bay(n.col) });
      }
      const box = { min: [-230, 0, -190 - G], max: [Math.max(east, LANE * sMax + 31), 60, zB + G + 115] };
      for (const { at } of places.values()) for (const i of [0, 2]) { box.min[i] = Math.min(box.min[i], at[i] - 31); box.max[i] = Math.max(box.max[i], at[i] + 31); }
      const X0 = box.min[0], X1 = box.max[0];
      const sel = selected ? model.nodes.get(model.visibleId(selected)) || model.nodes.get(selected) : null;
      const selBay = sel && places.has(sel.id) && sel.col !== DOCK ? bay(sel.col) : null;
      const floors = [K.rectXZ(-105, zf(0), east, zf(0) + R), K.rectXZ(-105, zf(1), east, zf(1) + R), K.rectXZ(-105, zf(2), east, zB), K.rectXZ(-105, zB + G, X1, zB + G + 115)];
      const wall = (z, gaps) => {
        const out = []; let from = -105;
        for (const [g0, g1] of gaps.slice().sort((a, b) => a[0] - b[0])) { if (g0 > from) out.push([[from, 0, z], [g0, 0, z]]); from = g1; }
        if (east > from) out.push([[from, 0, z], [east, 0, z]]); return out;
      };
      const passages = bays.map(c => [px(c) - 22, px(c) + 22]), walls = wall(0, [[DOOR_X - 25, DOOR_X + 25]]);
      for (const zW of [zf(0) + R, zf(1) + R, zB]) {
        walls.push(...wall(zW, passages));
        if (G) { walls.push(...wall(zW + G, passages)); for (const [g0, g1] of passages) walls.push([[g0, 0, zW], [g0, 0, zW + G]], [[g1, 0, zW], [g1, 0, zW + G]]); }
      }
      if (G) walls.push([[DOOR_X - 25, 0, -G], [DOOR_X - 25, 0, 0]], [[DOOR_X + 25, 0, -G], [DOOR_X + 25, 0, 0]]);
      for (const r of [0, 1, 2]) walls.push([[-105, 0, zf(r)], [-105, 0, zf(r) + R]], [[east, 0, zf(r)], [east, 0, zf(r) + R]]);
      const furniture = [], lit = [], arc = (hx, hz, r, f, to, n) => Array.from({ length: n + 1 }, (_, i) => { const t = f + (to - f) * i / n; return [hx + r * Math.cos(t), 0, hz + r * Math.sin(t)]; });
      for (const c of bays) {
        const into = c === selBay ? lit : furniture, x0 = bx(c) - 110, x1 = bx(c) + 110;
        into.push(K.rectXZ(x0, zf(0) + 59, x1, zf(0) + 245, 0, true), K.rectXZ(x0, zf(1) + 59, x1, zf(1) + 245, 0, true), [[x0, 0, zf(2) + 123], [x1, 0, zf(2) + 123]], [[x0, 0, zf(2) + 185], [x1, 0, zf(2) + 185]]);
      }
      const swings = [[[DOOR_X - 25, 0, 0], [DOOR_X - 25, 0, 50]], arc(DOOR_X - 25, 0, 50, 0, Math.PI / 2, 8)];
      for (const c of bays) { const z = zB + G; swings.push([[px(c) - 22, 0, z], [px(c) - 22, 0, z + 22]], arc(px(c) - 22, z, 22, 0, Math.PI / 2, 6), [[px(c) + 22, 0, z], [px(c) + 22, 0, z + 22]], arc(px(c) + 22, z, 22, Math.PI, Math.PI / 2, 6)); }
      const chairs = [], list = [], spots = Array.from({ length: iso ? 1 : bays.length }, (_, i) => q(i));
      for (const n of standing) if (n.cls === 'agent' && n.col !== DOCK && doing.has(n.id)) {
        const [x, , z] = desk(bay(n.col)); chairs.push(K.rectXZ(x - 11, z - 11, x + 11, z + 11, 0, true));
        if (doing.get(n.id) === 'porch') { const p = places.get(n.id).at; list.push([[p[0], 2, p[2]], [DOOR_X, 2, -G], [DOOR_X, 2, 0], [x, 2, z]]); }
      }
      const porch = [[[-105, 0, -G], [-105, 0, -110 - G], [Math.max(east, q(spots.length - 1)[0] + 45), 0, -110 - G], [Math.max(east, q(spots.length - 1)[0] + 45), 0, -G]], [[-105, 0, zB + G + 115], [X1, 0, zB + G + 115]]];
      const scenery = K.nonEmpty([
        { fill: floors, color: pal.ink, alpha: .03 }, { fill: [K.rectXZ(DOOR_X - 25, -G - 20, DOOR_X + 25, -G)], color: SALMON, alpha: .15 },
        { lines: furniture, color: BOX, alpha: .45, width: .7 }, { lines: lit, color: BOX, alpha: 1, width: .7 }, { lines: walls, color: pal.ink, alpha: .8, width: 1.6 },
        { lines: swings, color: BOX, alpha: .7, width: .8 }, { lines: porch, color: pal.line, alpha: 1, width: 1 },
        { lines: chairs, color: SALMON, alpha: .5, width: 1 }, { lines: list, color: SALMON, alpha: .6, width: .8, dash: [1, 4] },
        { dots: spots, color: BOX, alpha: 1, size: 1.2 }
      ]).concat(waiting.map((_, i) => ({ text: String(i + 1), at: [q(i)[0] - 32, 0, q(i)[2]], color: pal.ink, alpha: 1, size: 10, align: 'center' })));
      for (const n of standing) if (n.cls === 'agent' && n.col !== DOCK && typeof n.space === 'string' && n.space.trim()) {
        const c = bay(n.col); scenery.push({ label: n.space.trim(), kind: 'name', at: [bx(c) - 110, 0, zf(0) + 22], end: [bx(c) + 110, 0, zf(0) + 22] });
      }
      const anchors = { title: [-105, 0, -185 - G], porch: [-135, 0, -55 - G], hall: [-135, 0, zf(0) + 125], workshop: [-135, 0, zf(1) + 125], library: [-135, 0, zf(2) + 125], yard: [-135, 0, zS] };
      const cosP = Math.cos(PITCH), sinP = Math.sin(PITCH), FL = Math.min(CW, CH) * 1.28;
      const rxLim = FL / (CW / 2 - 46), ryLim = FL / (CH / 2 - 46);
      const fitDist = (corners, target) => {
        let need = ZOOM[0];
        for (const p of corners) {
          const dx = p[0] - target[0], dy = p[1] - target[1], dz = p[2] - target[2];
          const zOff = -dy * sinP + dz * cosP;
          const minD = Math.max(20, Math.abs(dx) * rxLim, Math.abs(dy * cosP + dz * sinP) * ryLim);
          const req = minD - zOff;
          if (req > need) need = req;
        }
        return need >= ZOOM[1] ? ZOOM[1] : Math.min(ZOOM[1], need + 1e-6);
      };
      let focus;
      if (sel && places.has(sel.id)) {
        const at = places.get(sel.id).at, { room } = roomOf.get(sel.id), lo = room === 3 ? X0 : -105, hi = room === 3 ? X1 : east;
        const x0 = Math.max(lo, at[0] - 1.5 * BAY), x1 = Math.min(hi, at[0] + 1.5 * BAY);
        const span = room === -1 ? [-110 - G, -G] : room === 0 ? [zf(0), zf(0) + R] : room === 1 ? [zf(1), zf(1) + R] : room === 3 ? [zB + G, zB + G + 115] : [zf(2), zB];
        const target = [(x0 + x1) / 2, 30, (span[0] + span[1]) / 2], cs = [];
        for (const x of [x0, x1]) for (const y of [0, 60]) for (const z of span) cs.push([x, y, z]);
        focus = { target, distance: fitDist(cs, target) };
      }
      const fit = [[box.min[0], 0, box.min[2]], [box.max[0], 0, box.min[2]], [box.min[0], 0, box.max[2]], [box.max[0], 0, box.max[2]]];
      const aim = z => [(box.min[0] + box.max[0]) / 2, 0, z];
      let za = box.min[2], zb = box.max[2];
      for (let i = 0; i < 24; i++) {
        const m = (za + zb) / 2, dist = fitDist(fit, aim(m));
        const dzFar = box.max[2] - m, dzNear = box.min[2] - m, dFar = dzFar * cosP + dist, dNear = dzNear * cosP + dist;
        if (dFar >= 20 && dNear >= 20 && -(dzFar / dFar + dzNear / dNear) * sinP * FL > 0) zb = m; else za = m;
      }
      return {
        places, box, scenery, anchors, focus, view: { target: aim((za + zb) / 2) }, fit,
        route(item, a, b) {
          if (item.kind === 'clash') return null;
          const ra = roomOf.get(a.id), rb = roomOf.get(b.id); if (!ra || !rb) return null;
          const c = ra.c != null ? ra.c : rb.c; if (c == null) return null;
          const door = w => (w === 0 ? (G ? [[DOOR_X, 6, -G], [DOOR_X, 6, 0]] : [[DOOR_X, 6, 0]]) : (z => (G ? [[px(c), 6, z], [px(c), 6, z + G]] : [[px(c), 6, z]]))(w === 3 ? zB : zf(w - 1) + R));
          const from = ra.room === 2.5 ? 2 : ra.room, to = rb.room === 2.5 ? 2 : rb.room, pts = [];
          if (from < to) for (let w = from + 1; w <= to; w++) pts.push(...door(w));
          else for (let w = from; w > to; w--) pts.push(...door(w).reverse());
          const end = item.kind === 'mcp' && b.port ? b.port : b.middle;
          return [a.middle, ...pts.filter(p => !(Math.abs(p[0] - a.at[0]) < 1e-6 && Math.abs(p[2] - a.at[2]) < 1e-6) && !(Math.abs(p[0] - b.at[0]) < 1e-6 && Math.abs(p[2] - b.at[2]) < 1e-6)), end];
        }
      };
    }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else (root.MonitorLooks = root.MonitorLooks || {})[look.id] = look;
})(typeof window === 'undefined' ? globalThis : window);
