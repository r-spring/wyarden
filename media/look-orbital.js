/* Wyarden 3D monitor: Orbital Mechanics look. Adapted from Entridir (GPL v3), commit 63197c31, modes-city-orbit.js & worlds.css. */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes, K = E.spaceKit, TAU = Math.PI * 2;

  const C = { bg: '#050514', panel: '#0c0b20', text: '#efe6ff', muted: '#a398c5', primary: '#c4a4ff', secondary: '#ffc88c', alert: '#ff719b' };
  const MONO = "Consolas, 'Liberation Mono', monospace", SERIF = "Georgia, 'Times New Roman', serif";
  const GA = 2.399963, OA = 500, OB = 120, TILT = [.24, .42, .32], PSI0 = .6, PSI1 = 2, Y0 = 40;
  const R1 = 70, R2 = 120, R3 = 175, RHO = 110, YAW0 = 1.2, PITCH0 = .7, WIDE = 1.6;
  const RIGHT = [Math.cos(YAW0), 0, -Math.sin(YAW0)], TOWARD = [-Math.sin(YAW0), 0, -Math.cos(YAW0)], TF = Math.atan2(TOWARD[2], TOWARD[0]);
  const K9 = [0, 1, -1, 2, -2, 3, -3, 4, -4], K8 = [0, -1, 1, -2, 2, -3, 3, 4], INNER = [0, 1, 2, 3, 5, 6, 7, 8];

  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const crossV = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unitV = a => { const d = Math.hypot(a[0], a[1], a[2]); return [a[0] / d, a[1] / d, a[2] / d]; };
  const wrap = a => { a = ((a + Math.PI) % TAU + TAU) % TAU - Math.PI; return a === -Math.PI ? Math.PI : a; };
  function sphere(r, segs, rings) {
    const vertices = [], lines = [];
    for (let ring = 0; ring < rings; ring++) for (let i = 0; i < segs; i++) {
      const lon = i / segs * TAU, lat = (ring + 1) / (rings + 1) * Math.PI - Math.PI / 2;
      vertices.push([Math.cos(lon) * Math.cos(lat) * r, Math.sin(lat) * r + r, Math.sin(lon) * Math.cos(lat) * r]);
      lines.push([ring * segs + i, ring * segs + (i + 1) % segs]);
      if (ring) lines.push([(ring - 1) * segs + i, ring * segs + i]);
    }
    return { vertices, lines };
  }
  function doubleRing(outer, inner, depth, count) {
    const vertices = [], lines = [];
    for (let i = 0; i < count; i++) {
      const a = i / count * TAU;
      vertices.push([Math.cos(a) * outer, Math.sin(a) * outer + outer, -depth / 2], [Math.cos(a) * inner, Math.sin(a) * inner + outer, depth / 2]);
      lines.push([i * 2, ((i + 1) % count) * 2], [i * 2 + 1, ((i + 1) % count) * 2 + 1], [i * 2, i * 2 + 1]);
    }
    return { vertices, lines };
  }
  const orbit = (c, r, tilt, turn, segs) => Array.from({ length: segs + 1 }, (_, i) => {
    const a = i / segs * TAU, x = Math.cos(a) * r, z = Math.sin(a) * r;
    return [c[0] + x * Math.cos(turn) - z * Math.cos(tilt) * Math.sin(turn), c[1] + z * Math.sin(tilt), c[2] + x * Math.sin(turn) + z * Math.cos(tilt) * Math.cos(turn)];
  });
  function stars(c, R, yOff, pal) {
    const dim = [], bright = [];
    for (let i = 0; i < 180; i++) {
      const a = i * GA, r = (1.05 + (i % 7) * .09) * R;
      (i % 5 === 0 ? bright : dim).push([c[0] + Math.cos(a) * r, c[1] - yOff + (i * 47) % 900, c[2] + Math.sin(a) * r]);
    }
    return [{ dots: dim, color: E.decor(pal, 1), alpha: .35, size: 1 }, { dots: bright, color: E.decor(pal, 1), alpha: .7, size: 1.4 }];
  }

  const SYS = Array.from({ length: 12 }, (_, c) => {
    const th = c * GA, D = OA + OB * c, y = Y0 * Math.sin(1.5 * th), al = TILT[c % 3], ps = PSI0 + PSI1 * c;
    const n = [Math.sin(al) * Math.cos(ps), Math.cos(al), Math.sin(al) * Math.sin(ps)];
    const u = unitV([1 - n[0] * n[0], -n[0] * n[1], -n[0] * n[2]]), v = crossV(n, u);
    return Object.freeze({ c, D, y, P: [D * Math.cos(th), y, D * Math.sin(th)], n, u, v, back: [-v[0], -v[1], -v[2]],
      phiR: Math.atan2(dot(RIGHT, v), dot(RIGHT, u)), phiF: Math.atan2(dot(TOWARD, v), dot(TOWARD, u)) });
  });
  const onRing = (s, r, phi, h = 0) => [0, 1, 2].map(i => s.P[i] + r * (Math.cos(phi) * s.u[i] + Math.sin(phi) * s.v[i]) + h * s.n[i]);
  const polar = (s, M) => { const d = [M[0] - s.P[0], M[1] - s.P[1], M[2] - s.P[2]], x = dot(d, s.u), y = dot(d, s.v); return { r: Math.hypot(x, y), phi: Math.atan2(y, x), h: dot(d, s.n) }; };
  const spiral = (s, a, b) => {
    const B = polar(s, b.middle), A = a.node.cls === 'agent' ? { r: 0, h: 0, phi: B.phi - Math.PI / 2 } : polar(s, a.middle);
    const turn = a.node.cls === 'agent' ? Math.PI / 2 : wrap(B.phi - A.phi);
    return Array.from({ length: 17 }, (_, i) => { const t = i / 16; return onRing(s, A.r + (B.r - A.r) * t, A.phi + turn * t, A.h + (B.h - A.h) * t); });
  };
  const fall = (Ma, Mb) => {
    const Ra = Math.hypot(Ma[0], Ma[2]), Rb = Math.hypot(Mb[0], Mb[2]), Ta = Math.atan2(Ma[2], Ma[0]), dT = wrap(Math.atan2(Mb[2], Mb[0]) - Ta);
    return Array.from({ length: 25 }, (_, i) => { const t = i / 24, R = Ra + (Rb - Ra) * t * t, T = Ta + dT * t; return [R * Math.cos(T), Ma[1] + (Mb[1] - Ma[1]) * t + 880 * t * (1 - t), R * Math.sin(T)]; });
  };

  const look = {
    id: 'orbital', name: 'Orbital', themeName: 'Orbital', themes: ['synapse', 'paper-dark'], theme: 'dark',
    claims: {}, font: MONO, lineWidth: 1, glow: true, caption: t => t.toUpperCase(), captionSize: 10,
    palette: {
      bg: C.bg, panel: C.panel, line: '#2f284a', ink: C.text, caption: C.text, muted: C.muted, accent: C.primary,
      cls: { agent: C.primary, subagent: C.secondary, tool: C.secondary, mcp: C.secondary, resource: C.secondary },
      state: { needs: C.secondary, failed: C.alert, working: C.text, unclear: C.muted, idle: C.muted, done: C.muted },
      clash: C.alert, ground: { shape: 'round', at: [.5, .5], stops: [[0, '#111e35'], [.75, '#02040c']] }, captionNode: true,
      decor: ['#caadff', '#8a82b5', '#887aa7', '#d1a782', '#bf9ffc', '#d3a274', '#a99ad0', '#638fa6', '#a786d9'],
      fill: .06, solid: .55, floorFill: .02, floorLine: .3, post: .25, captionBack: 0, captionHalo: .85
    },
    page: {
      ui: MONO, headFont: SERIF, labelFont: MONO, titleFont: SERIF, titleStyle: 'italic', titleWeight: '400', titleSize: '20px',
      titleSpacing: '-0.5px', titleCase: 'none', titleColor: C.text, labelSpacing: '1.3px', labelCase: 'uppercase', radius: '14px'
    },
    mesh(key) {
      switch (key) {
        case 'agent': return sphere(23, 12, 4);
        case 'subagent': return sphere(12, 10, 3);
        case 'tool': return { vertices: [[0, 24, 0], [14.4, 0, 0], [-8, 0, 12.8], [-8, 0, -12.8]], lines: [[0, 1], [0, 2], [0, 3], [1, 2], [2, 3], [3, 1]] };
        case 'mcp': return doubleRing(21, 17, 9, 20);
        case 'resource.file': return sphere(11, 8, 2);
        case 'resource.url': return S.merge(sphere(9, 8, 2), S.path([[0, 9, -16], [0, 9, 16]]));
        case 'resource.context': return sphere(15, 8, 2);
        case 'stack': return S.merge(...[0, 5, 10, 15].map(y => S.ring(13, 12, 'xz', y)));
      }
      throw new Error('Orbital Mechanics look: no mesh for "' + key + '"');
    },
    backdrop(scene) {
      const an = scene.anchors || {}, pal = this.palette;
      if (Array.isArray(an.star) && Array.isArray(an.rim)) {
        const s = an.star, R = Math.hypot(an.rim[0] - s[0], an.rim[1] - s[1], an.rim[2] - s[2]) || 380;
        const items = stars(s, R, 450, pal);
        if (Array.isArray(an.belt)) items.push({ text: 'OUTER BELT', at: an.belt.slice(), color: E.decor(pal, 2), alpha: .7, size: 8, align: 'center' });
        return items;
      }
      const { min, max } = scene.bounds, c = [0, 1, 2].map(i => (min[i] + max[i]) / 2);
      const R = Math.max(380, Math.hypot(max[0] - min[0], max[2] - min[2]) / 2 + 120), k = R / 390;
      const items = [[66, 1.05, 0, 0, .2], [105, .8, 0, 6, .15], [205, .12, .2, 4, .28], [215, .2, -.3, 8, .12], [316, .18, 0, 5, .2], [390, .18, 0, 3, .16]]
        .map(([r, tilt, turn, i, alpha]) => ({ lines: [orbit(c, r * k, tilt, turn, r < 150 ? 48 : 96)], color: E.decor(pal, i), alpha, width: .8 }));
      items.push({ lines: [orbit([c[0], c[1] - 55 * k, c[2]], 340 * k, .13, 0, 96)], color: E.decor(pal, 7), alpha: .2, width: .8 },
        ...stars(c, R, 260, pal), { text: 'OUTER BELT', at: [c[0], c[1] - 30 * k, c[2] - 390 * k], color: E.decor(pal, 2), alpha: .7, size: 8, align: 'center' });
      return items;
    },
    space: {
      id: 'systems',
      words: {
        isolate: { label: 'One system', title: 'The selected session’s system alone, with the star and every MCP server' },
        separate: { label: 'Wide rings', title: 'Every system’s rings 1.6 times wider; the planets, orbits and star stay' },
        help: 'Arrow keys move the selection: Left and Right along one class across the sessions, Up and Down through a ' +
          'session’s classes. Page Up and Page Down step through everything, Home and End jump to the ends, Escape ' +
          'clears the selection and turns back to the star, Enter shows the selected session’s system alone, Ctrl+Enter ' +
          'opens the selected file or address. Selecting turns the view onto it from where you stand. ' +
          'Shift and an arrow turn, plus and minus zoom, F frames everything, R resets the view. The inspector beside the scene holds the selected item’s details as text.'
      },
      camera: { start: { yaw: YAW0, pitch: PITCH0 }, turn: 'free', tilt: [-.3, 1.5], drag: 'turn', altDrag: 'pan', wheel: 'zoom', zoom: [160, 14000], select: 'aim' },
      layout({ model, selected, isolated, separated, heightOf, palette }) {
        const q = separated ? WIDE : 1, G = E.groups(model), places = new Map(), D = i => E.decor(palette, i);
        const held = G.sessions.map(g => g.col).filter(c => SYS[c]), framed = isolated == null ? held : held.includes(isolated) ? [isolated] : [];
        const put = (n, at, s) => places.set(n.id, s ? { at, up: s.n, forward: s.back } : { at });
        for (const n of G.servers) { const T = TF + (K9[n.slot] ?? n.slot) * TAU / 9; put(n, [RHO * Math.cos(T), -heightOf(n.id) / 2, RHO * Math.sin(T)], null); }
        for (const g of G.sessions) {
          const s = SYS[g.col]; if (!s || !framed.includes(g.col)) continue;
          for (const n of g.all) {
            const k9 = K9[n.slot] ?? n.slot;
            if (n.cls === 'agent') put(n, K.add(s.P, s.n, -heightOf(n.id) / 2), s);
            else if (n.floor === 'agent') put(n, onRing(s, R1 * q, s.phiR + Math.PI / 8 + K8[Math.max(0, INNER.indexOf(n.slot))] * Math.PI / 4), s);
            else if (n.floor === 'tool') put(n, onRing(s, R2 * q, s.phiR + k9 * TAU / 9), s);
            else put(n, onRing(s, R3 * q, s.phiR + Math.PI + k9 * TAU / 9), s);
          }
        }
        const shown = framed.map(c => SYS[c]);
        const scenery = [
          { lines: [[0, 0, 1], [1, 0, 0], [0, 1, 0]].map(up => K.circle([0, 0, 0], 34, 12, up)), color: D(0), alpha: .5, width: .8 },
          { lines: Array.from({ length: 8 }, (_, k) => { const a = k * Math.PI / 4; return [[42 * Math.cos(a), 0, 42 * Math.sin(a)], [60 * Math.cos(a), 0, 60 * Math.sin(a)]]; }), color: D(0), alpha: .35, width: .8 },
          { lines: [K.circle([0, 0, 0], RHO, 36)], color: D(3), alpha: .16, width: .8 }
        ];
        if (shown.length) scenery.push(
          { lines: shown.map(s => K.circle(s.P, R1 * q, 20, s.n)), color: D(0), alpha: .2, width: .8 },
          { lines: shown.map(s => K.circle(s.P, R2 * q, 28, s.n)), color: D(4), alpha: .28, width: .8 },
          { lines: shown.map(s => K.circle(s.P, R3 * q, 32, s.n)), color: D(5), alpha: .2, width: .8 },
          { lines: shown.map(s => [K.add(s.P, s.n, -60), K.add(s.P, s.n, 60)]), color: D(6), alpha: .15, width: .8 },
          { lines: shown.map(s => K.circle([0, s.y, 0], s.D, 24 + 2 * s.c)), color: D(7), alpha: .2, width: .8 });
        scenery.push({ text: 'MCP SERVERS', at: [0, 62, 0], color: D(2), alpha: .7, size: 8, align: 'center' });
        for (const g of G.sessions) {
          const s = SYS[g.col];
          if (s && framed.includes(g.col) && g.agent && g.space) scenery.push({ label: K.cut(g.space, 48), kind: 'name', at: K.add(onRing(s, R3 * q + 40, s.phiF), s.n, -10) });
        }
        const sel = selected ? model.visibleId(selected) : '', chosen = sel && places.has(sel) ? model.nodes.get(sel) : null;
        if (chosen && chosen.col >= 0 && SYS[chosen.col]) {
          const s = SYS[chosen.col];
          for (const [name, r] of [['SUBAGENTS', R1], ['TOOLS', R2], ['RESOURCES', R3]])
            scenery.push({ text: name, at: K.add(onRing(s, r * q, s.phiF + Math.PI), s.n, 8), color: D(2), alpha: .7, size: 7, align: 'center' });
        }
        const fit = [];
        for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; for (const h of [-45, 45]) fit.push([138 * Math.cos(a), h, 138 * Math.sin(a)]); }
        for (const s of shown) for (let k = 0; k < 8; k++) for (const h of [-45, 60]) fit.push(onRing(s, R3 * q + 31, k * Math.PI / 4, h));
        const last = held.length ? SYS[held[held.length - 1]] : null, anchors = { star: [0, 0, 0], rim: [last ? Math.max(380, last.D + R3 * q + 120) : 380, 0, 0] };
        if (last) anchors.belt = [last.D * Math.cos(TF + Math.PI), 14, last.D * Math.sin(TF + Math.PI)];
        return {
          places, scenery, fit, box: K.box(fit, 0), anchors, center: [0, 0, 0],
          view: { target: isolated != null && SYS[isolated] ? SYS[isolated].P.slice() : [0, 0, 0] },
          route(item, a, b) {
            const Ma = a.middle, Mb = b.middle;
            if (item.kind === 'clash') return K.quad(Ma, [(Ma[0] + Mb[0]) / 2, (Ma[1] + Mb[1]) / 2 + .35 * Math.hypot(Ma[0] - Mb[0], Ma[1] - Mb[1], Ma[2] - Mb[2]) + 80, (Ma[2] + Mb[2]) / 2], Mb, 20);
            if (item.kind === 'mcp') return fall(Ma, b.port || Mb);
            if (item.kind === 'touch' && a.node.col < 0) return fall(Mb, Ma).reverse();
            return (item.kind === 'tool' || item.kind === 'touch') && a.node.col >= 0 && a.node.col === b.node.col && SYS[a.node.col] ? spiral(SYS[a.node.col], a, b) : null;
          }
        };
      }
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
