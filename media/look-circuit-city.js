/* Wyarden 3D monitor: Circuit City look. Palette, towers & blueprint adapted from Entridir (GPL v3, 63197c31, worlds.city). */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes, K = E.spaceKit;
  const C = { bg: '#050913', panel: '#081725', text: '#d6f5fa', muted: '#7d9cab', primary: '#58e6ff', secondary: '#fead55', alert: '#ff5478' };
  const MONO = "Consolas, 'Liberation Mono', monospace", SANS = "'Segoe UI', Arial, sans-serif";
  function tower(w, h, d, step, mast) {
    const parts = [S.box(w, h, d)], x = w / 2, z = d / 2;
    for (let y = step; y < h - 1; y += step) parts.push(S.path([[-x, y, -z], [x, y, -z], [x, y, z], [-x, y, z]], true));
    if (mast) parts.push(S.path([[0, h, 0], [0, h + mast, 0]]));
    return S.merge(...parts);
  }
  const rect = (ax, az, bx, bz, h) => K.rectXZ(ax, az, bx, bz, h, true);

  const look = {
    id: 'circuit-city', name: 'Circuit City', themeName: 'Circuit City', themes: ['battle-neon', 'skyline'], theme: 'dark',
    claims: {}, font: MONO, lineWidth: 1, glow: true, caption: t => t.toUpperCase(), captionSize: 10,
    palette: {
      bg: C.bg, panel: C.panel, line: '#173e4f', ink: C.text, caption: C.text, muted: C.muted, accent: C.primary,
      cls: { agent: C.primary, subagent: C.secondary, tool: C.secondary, mcp: C.secondary, resource: C.primary },
      state: { needs: C.secondary, failed: C.alert, working: C.text, unclear: C.muted, idle: C.muted, done: C.muted },
      clash: C.alert, ground: { shape: 'round', at: [.5, .75], stops: [[0, '#103143'], [.75, C.bg]] },
      captionNode: true, decor: ['#40c4da', '#2f7d9c', '#5a9bac', '#54c8e1'],
      fill: .06, solid: .6, floorFill: .03, floorLine: .4, post: .35, captionBack: 0, captionHalo: .85
    },
    page: { ui: MONO, headFont: SANS, labelFont: MONO, titleFont: SANS, titleStyle: 'normal', titleWeight: '300', titleSize: '20px', titleSpacing: '3px', titleCase: 'uppercase', titleColor: C.text, labelSpacing: '1.3px', labelCase: 'uppercase', radius: '3px' },
    mesh(key) {
      switch (key) {
        case 'agent': return tower(29, 64, 32, 15, 16);
        case 'subagent': return tower(19, 42, 19, 14, 10);
        case 'tool': return S.box(25, 18, 26);
        case 'mcp': return S.merge(S.box(40, 46, 8), S.path([[-20, 0, -4], [20, 46, 4]]), S.path([[20, 0, -4], [-20, 46, 4]]));
        case 'resource.file': return S.box(16, 15, 24);
        case 'resource.url': return S.merge(S.box(14, 14, 14), S.path([[-12, 7, -12], [12, 7, -12], [12, 7, 12], [-12, 7, 12]], true));
        case 'resource.context': return tower(16, 28, 22, 10, 0);
        case 'stack': return S.merge(...[0, 6, 12].map(y => S.box(26, 3, 18, y)), S.path([[-13, 0, -9], [13, 15, -9]]));
      }
      throw new Error('Circuit City look: no mesh for "' + key + '"');
    },
    backdrop(scene) {
      const c = scene.anchors && scene.anchors.corner;
      return c && Number.isFinite(c[0]) && c[0] > 0 ? streetsBackdrop(c[0] / 2, this.palette) : floorsBackdrop(scene, this.palette);
    }
  };

  const skyBlock = (sky, x, z, w, d, y, h) => sky.push(rect(x - w, z - d, x + w, z + d, h), [[x - w, y, z - d], [x - w, h, z - d]], [[x + w, y, z + d], [x + w, h, z + d]], [[x + w, y, z - d], [x + w, h, z - d]]);
  function floorsBackdrop(scene, pal) {
    const { min, max } = scene.bounds, y = -4, KERB = E.decor(pal, 0), PLAN = E.decor(pal, 1), PLATE = E.decor(pal, 2), ROAD = E.decor(pal, 3);
    const x0 = Math.floor((min[0] - 160) / 50) * 50, x1 = Math.ceil((max[0] + 160) / 50) * 50;
    const z0 = Math.floor((min[2] - 160) / 50) * 50, z1 = Math.ceil((max[2] + 160) / 50) * 50;
    const minor = [], strong = [], districts = [], sky = [];
    for (let x = x0; x <= x1; x += 50) (x % 200 === 0 ? strong : minor).push([[x, y, z0], [x, y, z1]]);
    for (let z = z0; z <= z1; z += 50) (z % 200 === 0 ? strong : minor).push([[x0, y, z], [x1, y, z]]);
    const items = [
      { lines: minor, color: PLAN, alpha: .16, width: .6 }, { lines: strong, color: PLAN, alpha: .34, width: .6 },
      { lines: [rect(min[0] - 70, min[2] - 70, max[0] + 70, max[2] + 70, -2)], color: ROAD, alpha: .4, width: .8 },
      { lines: [rect(min[0] - 86, min[2] - 86, max[0] + 86, max[2] + 86, -2)], color: ROAD, alpha: .15, width: .8 }
    ];
    let n = 0;
    for (const col of scene.columns || []) {
      const h = col.half * 1.18, num = Number.isInteger(col.col) && col.col >= 0 ? col.col + 1 : ++n;
      districts.push(rect(col.x - h, col.z - h, col.x + h, col.z + h, -1));
      if (!col.dock) items.push({ text: 'DISTRICT ' + String(num).padStart(2, '0'), at: [col.x + h, -1, col.z - h - 16], color: PLATE, alpha: .7, size: 8, align: 'right' });
    }
    if (districts.length) items.push({ lines: districts, color: KERB, alpha: .36, width: .8 });
    const back = max[2] + 140, cnt = Math.max(8, Math.round((x1 - x0) / 80));
    for (let i = 0; i < cnt; i++) skyBlock(sky, x0 + 40 + i * (x1 - x0 - 80) / Math.max(1, cnt - 1), back, 15, 18, y, 20 + (i * 19) % 51 * 1.6);
    items.push({ lines: sky, color: PLAN, alpha: .2, width: .6 });
    return items;
  }

  const LOT = 420, HALF = 210, DOCK = -1, STACK = 8, Y_TRACE = 3, Y_BRIDGE = 130;
  const LOTS = [[0, 0, 'z+'], [1, 0, 'z+'], [2, 0, 'z+'], [3, 0, 'z+'], [0, 1, 'x+'], [3, 1, 'x-'], [0, 2, 'x+'], [3, 2, 'x-'], [0, 3, 'z-'], [1, 3, 'z-'], [2, 3, 'z-'], [3, 3, 'z-']];
  const SUB_K = [0, 1, 2, 3, 5, 6, 7, 8];
  const sign = v => (v > 0 ? 1 : v < 0 ? -1 : 0);
  const sumOf = t => { let n = 0; for (let i = 0; i < t.length; i++) n += t.charCodeAt(i); return n; };
  const lenOf = (p, q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
  const lotOf = (c, P) => {
    const [i, j, face] = LOTS[c], cx = (i - 1.5) * P, cz = (j - 1.5) * P;
    const w = (u, v) => { const d = v - HALF; return face === 'z+' ? [cx + u, cz - d] : face === 'z-' ? [cx - u, cz + d] : face === 'x+' ? [cx - d, cz - u] : [cx + d, cz + u]; };
    return { c, i, j, cx, cz, face, w };
  };
  const localOf = (cls, s) => cls === 'agent' ? [0, HALF]
    : cls === 'subagent' ? [Math.max(0, SUB_K.indexOf(s)) % 2 ? 64 : -64, 150 + 40 * Math.floor(Math.max(0, SUB_K.indexOf(s)) / 2)]
    : cls === 'tool' ? [(s - 3.5) * 42, 50] : s <= 4 ? [(s - 2) * 80, 330] : [(s - 6.5) * 80, 384];
  const plazaOf = s => [(s % 3 - 1) * 160, (Math.floor(s / 3) - 1) * 160];
  const PLACES = [[0, HALF], ...SUB_K.map(s => localOf('subagent', s)), ...Array.from({ length: 9 }, (_, s) => [localOf('tool', s), localOf('resource', s)]).flat()];

  look.space = {
    id: 'streets',
    words: {
      isolate: { label: 'One block', title: "The selected session's block alone, with the MCP servers on the square" },
      separate: { label: 'Wide streets', title: 'Wider streets: every block moves out from the square; nothing inside a block moves' },
      help: "Arrow keys move the selection: Left and Right along one class across the sessions, Up and Down through a session's classes. Page Up and Page Down step through everything, Home and End jump to the ends, Escape clears the selection, Enter shows the selected session's block alone, Ctrl+Enter opens the selected file or address. Shift with Left or Right turns the map a quarter. Shift with Up or Down pans. Plus and minus zoom. F frames everything, R goes back to the first corner. The inspector next to the scene holds the selected item's details as text."
    },
    camera: { start: { yaw: -Math.PI / 4, pitch: Math.atan(Math.SQRT1_2) }, turn: 'quarter', tilt: 'locked', drag: 'ground', altDrag: 'turn', wheel: 'zoom', zoom: [260, 14000], flat: true, select: 'none' },
    layout({ model, selected, isolated, separated, palette }) {
      const W = separated ? 240 : 100, P = LOT + W, SQ = P - W / 2, KERB = E.decor(palette, 0), PLAN = E.decor(palette, 1), PLATE = E.decor(palette, 2);
      const shown = n => isolated == null || n.col === isolated || n.col === DOCK, lots = LOTS.map((_, c) => lotOf(c, P));
      const drawnUsed = c => model.columns[c] != null && (isolated == null || c === isolated);
      const places = new Map(), local = new Map(), box = { min: [Infinity, 0, Infinity], max: [-Infinity, 90, -Infinity] };
      const grow = (x, z, r) => { box.min[0] = Math.min(box.min[0], x - r); box.max[0] = Math.max(box.max[0], x + r); box.min[2] = Math.min(box.min[2], z - r); box.max[2] = Math.max(box.max[2], z + r); };
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n)) continue;
        if (n.col === DOCK) { const [x, z] = plazaOf(n.slot); places.set(n.id, { at: [x, 0, z] }); local.set(n.id, { dock: true, x, z }); grow(x, z, 40); continue; }
        const lot = lots[n.col]; if (!lot) continue;
        const cls = n.cls === 'stack' ? n.of : n.cls, [u, v] = localOf(cls, n.slot), [x, z] = lot.w(u, v);
        places.set(n.id, { at: [x, 0, z] }); local.set(n.id, { lot, cls, u, v }); grow(x, z, 31);
      }
      if (!places.size) { box.min[0] = box.min[2] = -SQ; box.max[0] = box.max[2] = SQ; }
      const chosen = selected ? local.get(model.visibleId(selected)) : null, litLot = chosen?.lot ? chosen.lot.c : null, litPlaza = !!chosen?.dock;
      const spaceOf = new Map(), districts = new Map();
      for (const s of model.sessions.values()) if (s.col != null && s.col >= 0 && model.columns[s.col] === s.key) {
        const ag = model.nodes.get(s.agentId); spaceOf.set(s.col, ag && typeof ag.space === 'string' ? ag.space.trim() : '');
      }
      for (let c = 0; c < LOTS.length; c++) if (drawnUsed(c)) {
        const name = spaceOf.get(c) || '', k = name ? 'w:' + name : 'c:' + c;
        if (!districts.has(k)) districts.set(k, { name, cols: [] }); districts.get(k).cols.push(c);
      }
      const G = -1, kerb = (l, ins) => rect(l.cx - HALF + ins, l.cz - HALF + ins, l.cx + HALF - ins, l.cz + HALF - ins, G);
      const at = (l, u, v, y) => { const [x, z] = l.w(u, v); return [x, y, z]; };
      const vacant = [], used = [], lit = [], lanes = [], fences = [], avenues = [], dots = [], texts = [];
      for (const lot of lots) {
        if (lot.c === litLot) lit.push(kerb(lot, 0)); else (drawnUsed(lot.c) ? used : vacant).push(kerb(lot, 0));
        if (!drawnUsed(lot.c)) continue;
        for (const [p, q] of [[[-196, 100], [196, 100]], [[-196, 300], [196, 300]], [[0, 0], [0, 194]], [[-32, 100], [-32, 270]], [[32, 100], [32, 270]], [[-196, 100], [-196, 300]], [[196, 100], [196, 300]]])
          lanes.push([at(lot, p[0], p[1], G), at(lot, q[0], q[1], G)]);
        fences.push(kerb(lot, 14));
        for (const [u, v] of PLACES) dots.push(at(lot, u, v, 0));
        texts.push({ text: 'LOT ' + String(lot.c + 1).padStart(2, '0'), at: at(lot, 196, 412, G), color: PLATE, alpha: .5, size: 8, align: 'right' });
      }
      for (let s = 0; s <= STACK; s++) { const [x, z] = plazaOf(s); dots.push([x, 0, z]); }
      const H = P - 30, RING = 8 * H, F = HALF - 14, corners = [[-H, -H], [H, -H], [H, H], [-H, H]], sideOf = { 'z+': 0, 'x-': 1, 'z-': 2, 'x+': 3 };
      const tOf = (sd, x, z) => (sd === 0 ? x + H : sd === 1 ? 3 * H + z : sd === 2 ? 5 * H - x : 7 * H - z), clampH = v => Math.max(-H, Math.min(H, v));
      const entry = l => {
        const front = l.w(0, 0), sd = sideOf[l.face];
        const onL = sd === 0 ? [front[0], -H] : sd === 1 ? [H, front[1]] : sd === 2 ? [front[0], H] : [-H, front[1]];
        const onR = sd % 2 ? [onL[0], clampH(onL[1])] : [clampH(onL[0]), onL[1]];
        return { front, onL, onR, t: tOf(sd, onR[0], onR[1]) };
      };
      const mod = v => ((v % RING) + RING) % RING;
      const avenue = (A, B) => {
        const a = entry(A), b = entry(B), ahead = mod(b.t - a.t), up = ahead <= RING - ahead, span = up ? ahead : RING - ahead, turns = [];
        for (let k = 0; k < 4; k++) { const d = up ? mod(2 * H * k - a.t) : mod(a.t - 2 * H * k); if (d > 1e-6 && d < span - 1e-6) turns.push([d, corners[k]]); }
        turns.sort((p, q) => p[0] - q[0]);
        const out = [];
        for (const p of [a.front, a.onL, a.onR, ...turns.map(t => t[1]), b.onR, b.onL, b.front]) {
          const last = out[out.length - 1];
          if (!last || Math.abs(last[0] - p[0]) > 1e-6 || Math.abs(last[2] - p[1]) > 1e-6) out.push([p[0], G, p[1]]);
        }
        return out;
      };
      for (const d of districts.values()) {
        for (let k = 0; k < d.cols.length; k++) for (let m = k + 1; m < d.cols.length; m++) {
          const A = lots[d.cols[k]], B = lots[d.cols[m]];
          if (Math.abs(A.i - B.i) + Math.abs(A.j - B.j) !== 1) continue;
          if (A.j === B.j) { const x0 = Math.min(A.cx, B.cx) + F, x1 = Math.max(A.cx, B.cx) - F; for (const e of [-F, F]) fences.push([[x0, G, A.cz + e], [x1, G, A.cz + e]]); }
          else { const z0 = Math.min(A.cz, B.cz) + F, z1 = Math.max(A.cz, B.cz) - F; for (const e of [-F, F]) fences.push([[A.cx + e, G, z0], [A.cx + e, G, z1]]); }
        }
        if (isolated == null) for (let k = 1; k < d.cols.length; k++) {
          const A = lots[d.cols[k - 1]], B = lots[d.cols[k]];
          if (Math.abs(A.i - B.i) + Math.abs(A.j - B.j) !== 1) avenues.push(avenue(A, B));
        }
        const name = d.name ? d.name.toUpperCase() : 'UNNAMED';
        texts.push({ text: name.length > 24 ? name.slice(0, 24) + '...' : name, at: at(lots[d.cols[0]], -196, 412, G), color: PLATE, alpha: .7, size: 8, align: 'left' });
      }
      const plaza = [rect(-240, -240, 240, 240, G), [[-80, G, -240], [-80, G, 240]], [[80, G, -240], [80, G, 240]], [[-240, G, -80], [240, G, -80]], [[-240, G, 80], [240, G, 80]]];
      const scenery = K.nonEmpty([
        { lines: vacant, color: KERB, alpha: .12, width: .8 }, { lines: used, color: KERB, alpha: .36, width: .8 }, { lines: lit, color: KERB, alpha: .9, width: .8 },
        { lines: [rect(-SQ, -SQ, SQ, SQ, G)], color: KERB, alpha: .36, width: .8 }, { lines: plaza, color: KERB, alpha: litPlaza ? .6 : .2, width: .8 },
        { lines: lanes, color: PLAN, alpha: .1, width: .6 }, { lines: fences, color: KERB, alpha: .5, width: .8 },
        { lines: avenues, color: KERB, alpha: .45, width: 1.2, dash: [10, 8] }, { dots, color: PLAN, alpha: .35, size: 1.2 }
      ]).concat({ text: 'MCP SQUARE', at: [0, G, -SQ + 24], color: PLATE, alpha: .7, size: 8, align: 'center' }, texts);

      const lone = isolated != null && lots[isolated] ? lots[isolated] : null, g = (l, u, v) => at(l, u, v, Y_TRACE);
      const outOf = A => (A.cls === 'agent' ? [g(A.lot, 0, 100)] : A.cls === 'subagent' ? [g(A.lot, (sign(A.u) || 1) * 32, A.v), g(A.lot, (sign(A.u) || 1) * 32, 100), g(A.lot, 0, 100)] : null);
      const toServer = (l, sr) => {
        const zA = l.face[0] === 'z', ex = l.w(0, -W / 2), bE = zA ? ex[0] : ex[1], aE = zA ? ex[1] : ex[0];
        const bs = zA ? sr.x : sr.z, as = zA ? sr.z : sr.x, la = bs - 80 * (sign(bs - bE) || 1), pt = (bv, av) => (zA ? [bv, Y_TRACE, av] : [av, Y_TRACE, bv]);
        return [g(l, 0, 0), pt(bE, aE), pt(la, aE), pt(la, as)];
      };
      const toRes = (l, from, R) => { const s = sign(R.u) || sign(from) || -1; return [g(l, s * 196, 100), g(l, s * 196, 300), g(l, R.u, 300)]; };
      return {
        places, box, scenery, anchors: { corner: [2 * P, 0, 2 * P] },
        view: lone ? { yaw: Math.atan2(-sign(lone.cx), -sign(lone.cz)) } : undefined,
        route(item, a, b) {
          const A = local.get(a.id), B = local.get(b.id); if (!A || !B) return null;
          if (item.kind === 'clash') return bridge([a.middle, [a.middle[0], Y_BRIDGE, a.middle[2]], [b.middle[0], Y_BRIDGE, a.middle[2]], [b.middle[0], Y_BRIDGE, b.middle[2]], b.middle]);
          let call = typeof item.call === 'string' ? item.call : null;
          if (call == null) { try { const ps = JSON.parse(item.id); if (Array.isArray(ps) && typeof ps[1] === 'string') call = ps[1]; } catch {} }
          const o = 3 * (sumOf(call == null ? String(item.id) : call) % 4 - 1.5);
          let mid = null, end = b.middle;
          if (item.kind === 'tool' && A.lot && A.lot === B.lot && B.cls === 'tool') { const out = outOf(A); if (!out) return null; mid = (A.cls === 'agent' ? out : out.slice(0, 2)).concat([g(B.lot, B.u, 100)]); }
          else if (item.kind === 'mcp' && A.lot && B.dock) { const out = outOf(A); if (!out) return null; const st = toServer(A.lot, B), rise = st[st.length - 1]; end = b.port || b.middle; mid = out.concat(st, [[rise[0], end[1], rise[2]]]); }
          else if (item.kind === 'touch' && B.lot && B.cls === 'resource') {
            if (A.lot && A.lot === B.lot && A.cls === 'tool') mid = [g(A.lot, A.u, 100), ...toRes(B.lot, A.u, B)];
            else if (A.dock) mid = [...toServer(B.lot, A).reverse(), g(B.lot, 0, 100), ...toRes(B.lot, 0, B)];
            else return null;
          } else return null;
          return [a.middle.slice(), ...mid.map(p => [p[0] + o, p[1], p[2] + o]), end.slice()];
        }
      };
    }
  };

  function bridge(points) {
    let total = 0, walked = 0, h = -1;
    for (let i = 1; i < points.length; i++) total += lenOf(points[i - 1], points[i]);
    const pts = [];
    for (let i = 0; i < points.length; i++) {
      pts.push(points[i].slice());
      if (i === points.length - 1) break;
      const p = points[i], q = points[i + 1], l = lenOf(p, q);
      if (h < 0 && l > 0 && walked + l >= total / 2) {
        const t = (total / 2 - walked) / l;
        if (t <= 1e-9) h = pts.length - 1; else if (t >= 1 - 1e-9) h = pts.length;
        else { pts.push([0, 1, 2].map(k => p[k] + (q[k] - p[k]) * t)); h = pts.length - 1; }
      }
      walked += l;
    }
    if (h < 0) return { points: pts, weight: 1 };
    const pad = (from, to) => {
      let best = from;
      for (let i = from; i < to; i++) if (lenOf(pts[i], pts[i + 1]) > lenOf(pts[best], pts[best + 1])) best = i;
      pts.splice(best + 1, 0, [0, 1, 2].map(k => (pts[best][k] + pts[best + 1][k]) / 2));
    };
    for (let g = 0; g < 16; g++) { const want = Math.floor((pts.length - 1) / 2); if (h === want) break; if (h < want) { pad(0, h); h++; } else pad(h, pts.length - 1); }
    return { points: pts, weight: 1 };
  }

  function streetsBackdrop(P, pal) {
    const PLAN = E.decor(pal, 1), ROAD = E.decor(pal, 3), W = P - LOT, R1 = 2 * P + W / 2, E0 = Math.ceil((R1 + 160) / 50) * 50, SQ = P - W / 2;
    const minor = [], strong = [], dashes = [], sky = [];
    for (let v = -E0; v <= E0; v += 50) (v % 200 === 0 ? strong : minor).push([[v, -4, -E0], [v, -4, E0]], [[-E0, -4, v], [E0, -4, v]]);
    for (let k = -2; k <= 2; k++) for (let t = -2 * P; t + 24 <= 2 * P + 1e-6; t += 80) {
      if (k === 0 && t + 24 > -SQ && t < SQ) continue;
      dashes.push([[k * P, -2, t], [k * P, -2, t + 24]], [[t, -2, k * P], [t + 24, -2, k * P]]);
    }
    const out = R1 + 156;
    let i = 0;
    for (const [ax, az] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) for (let m = 0; m < 10; m++, i++) {
      const t = -2 * P + m * (4 * P) / 9;
      skyBlock(sky, ax ? ax * out : t, az ? az * out : t, ax ? 18 : 15, ax ? 15 : 18, -4, 20 + (i * 19) % 51 * 1.6);
    }
    return [
      { lines: minor, color: PLAN, alpha: .16, width: .6 }, { lines: strong, color: PLAN, alpha: .34, width: .6 },
      { lines: [rect(-R1, -R1, R1, R1, -2)], color: ROAD, alpha: .4, width: .8 },
      { lines: [rect(-R1 - 16, -R1 - 16, R1 + 16, R1 + 16, -2)], color: ROAD, alpha: .15, width: .8 },
      { lines: dashes, color: PLAN, alpha: .3, width: .6 }, { lines: sky, color: PLAN, alpha: .2, width: .6 }
    ];
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else (root.MonitorLooks = root.MonitorLooks || {})[look.id] = look;
})(typeof window === 'undefined' ? globalThis : window);
