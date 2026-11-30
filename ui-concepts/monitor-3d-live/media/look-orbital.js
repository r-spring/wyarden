/* Wyarden 3D monitor: the "Orbital Mechanics" look. Indigo sky, lilac latticed globes, peach rings and pyramids.
 *
 * Adapted from Entridir (the Entridir repository, GPL v3), commit 63197c31,
 * nexus-3d/ui-concepts/nexus-worlds-29d4d1/modes-city-orbit.js (worlds.orbit: palette, environment, shape,
 * sphere() and inclinedOrbit()) and worlds.css (:root and the .orbit rules); picture docs/monitor-3d/img/before/orbit.png.
 * Kept: the palette's hex values; the latticed globe (rings of latitude joined along meridians), the small
 * drum, the double ring and the three-sided pyramid; the tilted orbit rings in the source's colours and
 * strengths (.8 wide, not .65) and its golden-angle star field (180 dots at .35 and .7, not 62 dashes at
 * .22 and .5: stronger, to show at this scale); Consolas captions in capitals; an italic Georgia title, serif
 * headings, round corners and pill buttons.
 * Changed: the five classes take the nearest type's shape (agent a large globe, subagent the orchestrator's
 * small globe, tool the pyramid, MCP server the ring of "main" and "remote", resource the drums of tasks,
 * contexts and accounts), scaled to a slot and standing on it; colours are the picture's (lilac globes for
 * agents, peach for the rest) and never a state's. The look carries a space, "Systems" (below): each session
 * is a planet on its own orbit round a star of MCP servers, with its subagents, tools and resources on three
 * rings of its own, tilted its own way. The rings, orbits and the star are scenery and stand still: nothing
 * orbits by itself. Left out: the moving planets, and separate corner radii for panels (16 px) and buttons
 * (pills): one radius serves both. Kept since the contract's second round: the viewport's radial glow
 * (palette.ground), each node's label in its own colour (palette.captionNode), and the panels' small labels
 * in the page's Consolas under Georgia headings (page.labelFont).
 *
 * A look is palette, meshes, lettering and a still backdrop, and this one carries a space: its own rule for
 * where a node stands, what is drawn between the nodes and how a call's line runs. See LOOKS.md, "Spaces".
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  // The source's palette (modes-city-orbit.js, worlds.orbit.palette), as it gives it.
  const C = { bg: '#050514', panel: '#0c0b20', text: '#efe6ff', muted: '#a398c5', primary: '#c4a4ff', secondary: '#ffc88c', alert: '#ff719b' };
  // worlds.css: --line is the primary at 19% over the panel; here worked out as a flat colour.
  const LINE = '#2f284a';

  /** The source's sphere(): `rings` circles of latitude of `segments` corners, joined along the meridians; set on y = 0. */
  function sphere(radius, segments, rings) {
    const vertices = [], lines = [];
    for (let ring = 0; ring < rings; ring++) for (let i = 0; i < segments; i++) {
      const lon = i / segments * Math.PI * 2, lat = (ring + 1) / (rings + 1) * Math.PI - Math.PI / 2;
      vertices.push([Math.cos(lon) * Math.cos(lat) * radius, Math.sin(lat) * radius + radius, Math.sin(lon) * Math.cos(lat) * radius]);
      lines.push([ring * segments + i, ring * segments + (i + 1) % segments]);
      if (ring) lines.push([(ring - 1) * segments + i, ring * segments + i]);
    }
    return { vertices, lines };
  }
  /** The source's ring for "main" and "remote": two circles, the inner one set back, joined by spokes; upright. */
  function doubleRing(outer, inner, depth, count) {
    const vertices = [], lines = [];
    for (let i = 0; i < count; i++) {
      const a = i / count * Math.PI * 2;
      vertices.push([Math.cos(a) * outer, Math.sin(a) * outer + outer, -depth / 2], [Math.cos(a) * inner, Math.sin(a) * inner + outer, depth / 2]);
      lines.push([i * 2, ((i + 1) % count) * 2], [i * 2 + 1, ((i + 1) % count) * 2 + 1], [i * 2, i * 2 + 1]);
    }
    return { vertices, lines };
  }
  /** The source's inclinedOrbit(): a ring of `radius` round `c`, tilted by `tilt` and turned by `turn`. One polyline. */
  function orbit(c, radius, tilt, turn, segments) {
    const out = [];
    for (let i = 0; i <= segments; i++) {
      const a = i / segments * Math.PI * 2, x = Math.cos(a) * radius, z = Math.sin(a) * radius;
      out.push([c[0] + x * Math.cos(turn) - z * Math.cos(tilt) * Math.sin(turn), c[1] + z * Math.sin(tilt), c[2] + x * Math.sin(turn) + z * Math.cos(tilt) * Math.cos(turn)]);
    }
    return out;
  }

  const look = {
    id: 'orbital',
    name: 'Orbital',
    themeName: 'Orbital',                // its palette, as a theme any look can wear (themes.js)
    themes: ['synapse', 'paper-dark'],   // with its own, the three themes it offers first
    theme: 'dark',
    // Faithful to the original, which draws every node in one of two colours: it claims neither rule.
    claims: {},
    font: "Consolas, 'Liberation Mono', monospace",
    lineWidth: 1,                                   // the source strokes every edge 1 px wide
    glow: true,                                     // ... with a 3 px shadow in the node's colour
    caption: text => text.toUpperCase(),
    captionSize: 10,
    palette: {
      bg: C.bg, panel: C.panel, line: LINE, ink: C.text, caption: C.text, muted: C.muted, accent: C.primary,
      // Lilac globes for agents; peach for the subagents' small globes, the pyramids, the rings and the drums.
      // The source gives a tool its lilac primary; the tool takes peach after the picture's outer-belt pyramids.
      cls: { agent: C.primary, subagent: C.secondary, tool: C.secondary, mcp: C.secondary, resource: C.secondary },
      // The source's own: peach for "waiting", its alert for "blocked", its text and quiet text for the rest.
      state: { needs: C.secondary, failed: C.alert, working: C.text, unclear: C.muted, idle: C.muted, done: C.muted },
      clash: C.alert,
      // worlds.css .orbit .viewport: radial-gradient(ellipse at center, #111e35, #02040c 75%).
      ground: { shape: 'round', at: [.5, .5], stops: [[0, '#111e35'], [.75, '#02040c']] },
      // The source's engine.js line 75: a node's label is in the node's own colour (the selected one in the text colour).
      captionNode: true,
      // The scenery's own colours (the source's environment()), most used first; the scenery reads them from the palette
      // it is handed, so a theme recolours them: 0 the star, its rays and the inner rings; 1 the star field; 2 the
      // names; 3 the corona's path and the outer belt; 4 the middle rings; 5 the outer rings; 6 the spin axes and the
      // second belt; 7 the orbit paths; 8 the floors' fourth ring.
      decor: ['#caadff', '#8a82b5', '#887aa7', '#d1a782', '#bf9ffc', '#d3a274', '#a99ad0', '#638fa6', '#a786d9'],
      fill: .06, solid: .55, floorFill: .02, floorLine: .3, post: .25, captionBack: 0, captionHalo: .85
    },
    page: {
      ui: "Consolas, 'Liberation Mono', monospace",
      headFont: "Georgia, 'Times New Roman', serif",
      labelFont: "Consolas, 'Liberation Mono', monospace",   // worlds.css .panel-label: the body's --mono, 7px, spaced 1.3px
      titleFont: "Georgia, 'Times New Roman', serif", titleStyle: 'italic', titleWeight: '400', titleSize: '20px',
      titleSpacing: '-0.5px', titleCase: 'none', titleColor: C.text,
      labelSpacing: '1.3px', labelCase: 'uppercase', radius: '14px'
    },
    /** Globes for agents, a pyramid for a tool, a ring for a server, drums for resources: the source's shape() scaled to a slot. */
    mesh(key) {
      switch (key) {
        case 'agent': return sphere(23, 12, 4);                            // source: sphere(20, 12, 4)
        case 'subagent': return sphere(12, 10, 3);                         // source: the orchestrator's sphere(12, 10, 3)
        case 'tool': return { vertices: [[0, 24, 0], [14.4, 0, 0], [-8, 0, 12.8], [-8, 0, -12.8]], lines: [[0, 1], [0, 2], [0, 3], [1, 2], [2, 3], [3, 1]] };   // source's pyramid, x 1.6
        case 'mcp': return doubleRing(21, 17, 9, 20);                      // source: "main" and "remote"
        case 'resource.file': return sphere(11, 8, 2);                     // source: a task's drum, sphere(9, 8, 2)
        case 'resource.url': return S.merge(sphere(9, 8, 2), S.path([[0, 9, -16], [0, 9, 16]]));   // source: an account, a drum on an axis
        case 'resource.context': return sphere(15, 8, 2);                  // source: a context's wider drum, sphere(12, 8, 2)
        case 'stack': return S.merge(S.ring(13, 12, 'xz', 0), S.ring(13, 12, 'xz', 5), S.ring(13, 12, 'xz', 10), S.ring(13, 12, 'xz', 15));
      }
      throw new Error('Orbital Mechanics look: no mesh for "' + key + '"');
    },
    /**
     * Still decoration. In the space's scene (anchors star and rim): the source's star field round the star, and
     * "OUTER BELT" on the outermost orbit. On the floors (no anchors: the backdrop test, or a refused space): tilted
     * orbit rings round the middle of the floors and the same star field, as in the source.
     */
    backdrop(scene) {
      const an = scene.anchors || {}, pal = this.palette;
      if (Array.isArray(an.star) && Array.isArray(an.rim)) {
        const s = an.star, R = Math.hypot(an.rim[0] - s[0], an.rim[1] - s[1], an.rim[2] - s[2]) || 380, dim = [], bright = [];
        for (let i = 0; i < 180; i++) {
          const a = i * 2.399963, r = (1.05 + (i % 7) * .09) * R, y = s[1] - 450 + (i * 47) % 900;
          (i % 5 === 0 ? bright : dim).push([s[0] + Math.cos(a) * r, y, s[2] + Math.sin(a) * r]);
        }
        const items = [{ dots: dim, color: E.decor(pal, 1), alpha: .35, size: 1 }, { dots: bright, color: E.decor(pal, 1), alpha: .7, size: 1.4 }];
        if (Array.isArray(an.belt)) items.push({ text: 'OUTER BELT', at: an.belt.slice(), color: E.decor(pal, 2), alpha: .7, size: 8, align: 'center' });
        return items;
      }
      const { min, max } = scene.bounds;
      const c = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
      const R = Math.max(380, Math.hypot(max[0] - min[0], max[2] - min[2]) / 2 + 120), k = R / 390;   // the source's outer belt is 390
      const low = [c[0], c[1] - 55 * k, c[2]];
      const items = [
        // [radius, tilt, turn, decor colour, alpha] from the source's environment(), radii in its units.
        [66, 1.05, 0, 0, .2], [105, .8, 0, 6, .15], [205, .12, .2, 4, .28], [215, .2, -.3, 8, .12],
        [316, .18, 0, 5, .2], [390, .18, 0, 3, .16]
      ].map(([r, tilt, turn, i, alpha]) => ({ lines: [orbit(c, r * k, tilt, turn, r < 150 ? 48 : 96)], color: E.decor(pal, i), alpha, width: .8 }));
      items.push({ lines: [orbit(low, 340 * k, .13, 0, 96)], color: E.decor(pal, 7), alpha: .2, width: .8 });
      // The source's star field: golden-angle scatter outside the rings, each fifth star brighter.
      const dim = [], bright = [];
      for (let i = 0; i < 180; i++) {
        const a = i * 2.399963, r = (1.05 + (i % 7) * .09) * R, y = c[1] - 260 + (i * 47) % 900;
        (i % 5 === 0 ? bright : dim).push([c[0] + Math.cos(a) * r, y, c[2] + Math.sin(a) * r]);
      }
      items.push({ dots: dim, color: E.decor(pal, 1), alpha: .35, size: 1 }, { dots: bright, color: E.decor(pal, 1), alpha: .7, size: 1.4 });
      items.push({ text: 'OUTER BELT', at: [c[0], c[1] - 30 * k, c[2] - 390 * k], color: E.decor(pal, 2), alpha: .7, size: 8, align: 'center' });
      return items;
    }
  };

  /* ---------- the space: Systems ----------
   * A solar system. The MCP servers ring a drawn star at the world origin (the corona). Each session is a planet:
   * its agent's globe on its own orbit, column 0 innermost and each later column 120 farther out, a golden angle on
   * from the one before. Round each planet three rings of its own, in a plane tilted its own way: subagents inner,
   * tools middle, resources outer, each ring's "+N" pile its last place. A place comes from the node's address
   * (column, floor, slot) and from Separate alone ("Wide rings": the rings 1.6 times wider), so nothing moves when
   * work arrives: a new thing appears at its slot's place, and a planet keeps its orbit until Tidy renumbers it.
   * A tool call spirals out in the system's plane; an MCP call rises and falls onto its server's port; a clash lobs
   * high between two systems. The camera starts on the star; the owner's selection re-aims from the same eye.
   */
  const K = E.spaceKit, TAU = Math.PI * 2;
  const GA = 2.399963, OA = 500, OB = 120, TILT = [.24, .42, .32], PSI0 = .6, PSI1 = 2, Y0 = 40;
  const R1 = 70, R2 = 120, R3 = 175, RHO = 110, YAW0 = 1.2, PITCH0 = .7, WIDE = 1.6;   // 1.6 is L.SPREAD
  const RIGHT = [Math.cos(YAW0), 0, -Math.sin(YAW0)], TOWARD = [-Math.sin(YAW0), 0, -Math.cos(YAW0)];
  const TF = Math.atan2(TOWARD[2], TOWARD[0]);                     // the corona's front: the place nearest the starting eye
  const K9 = [0, 1, -1, 2, -2, 3, -3, 4, -4], K8 = [0, -1, 1, -2, 2, -3, 3, 4], INNER = [0, 1, 2, 3, 5, 6, 7, 8];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const crossV = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unitV = a => { const d = Math.hypot(a[0], a[1], a[2]); return [a[0] / d, a[1] / d, a[2] / d]; };
  const add = (p, d, by) => [p[0] + d[0] * by, p[1] + d[1] * by, p[2] + d[2] * by];
  const wrap = a => { a = ((a + Math.PI) % TAU + TAU) % TAU - Math.PI; return a === -Math.PI ? Math.PI : a; };
  /* Each column's system, worked once when the file loads: a table of constants, not something kept between asks. */
  const SYS = [];
  for (let c = 0; c < 12; c++) {
    const th = c * GA, D = OA + OB * c, y = Y0 * Math.sin(1.5 * th), al = TILT[c % 3], ps = PSI0 + PSI1 * c;
    const n = [Math.sin(al) * Math.cos(ps), Math.cos(al), Math.sin(al) * Math.sin(ps)];
    const u = unitV([1 - n[0] * n[0], -n[0] * n[1], -n[0] * n[2]]), v = crossV(n, u);
    SYS.push(Object.freeze({ c, D, y, P: [D * Math.cos(th), y, D * Math.sin(th)], n, u, v, back: [-v[0], -v[1], -v[2]],
      phiR: Math.atan2(dot(RIGHT, v), dot(RIGHT, u)), phiF: Math.atan2(dot(TOWARD, v), dot(TOWARD, u)) }));
  }
  /** The point of ring radius r at angle phi in system s, h along its up. */
  const onRing = (s, r, phi, h) => [0, 1, 2].map(i => s.P[i] + r * (Math.cos(phi) * s.u[i] + Math.sin(phi) * s.v[i]) + (h || 0) * s.n[i]);
  /** A point M in system s's polar form: radius, angle and height. */
  const polar = (s, M) => { const d = [M[0] - s.P[0], M[1] - s.P[1], M[2] - s.P[2]], x = dot(d, s.u), y = dot(d, s.v); return { r: Math.hypot(x, y), phi: Math.atan2(y, x), h: dot(d, s.n) }; };
  /** A tool call or a touch: a transfer spiral in the system's plane, 16 segments. From the planet it leaves prograde, a quarter turn. */
  const spiral = (s, a, b) => {
    const B = polar(s, b.middle), A = a.node.cls === 'agent' ? { r: 0, h: 0, phi: B.phi - Math.PI / 2 } : polar(s, a.middle);
    const turn = a.node.cls === 'agent' ? Math.PI / 2 : wrap(B.phi - A.phi), out = [];
    for (let i = 0; i <= 16; i++) { const t = i / 16; out.push(onRing(s, A.r + (B.r - A.r) * t, A.phi + turn * t, A.h + (B.h - A.h) * t)); }
    return out;
  };
  /** An MCP call: round the star at its own distance, up, and falling steeply onto the server. 24 segments. */
  const fall = (Ma, Mb) => {
    const Ra = Math.hypot(Ma[0], Ma[2]), Rb = Math.hypot(Mb[0], Mb[2]), Ta = Math.atan2(Ma[2], Ma[0]), dT = wrap(Math.atan2(Mb[2], Mb[0]) - Ta), out = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24, R = Ra + (Rb - Ra) * t * t, T = Ta + dT * t;
      out.push([R * Math.cos(T), Ma[1] + (Mb[1] - Ma[1]) * t + 880 * t * (1 - t), R * Math.sin(T)]);
    }
    return out;
  };
  /** A clash: a high lob between two systems, 20 segments. */
  const lob = (Ma, Mb) => {
    const lift = .35 * Math.hypot(Ma[0] - Mb[0], Ma[1] - Mb[1], Ma[2] - Mb[2]) + 80, C = [(Ma[0] + Mb[0]) / 2, (Ma[1] + Mb[1]) / 2 + lift, (Ma[2] + Mb[2]) / 2], out = [];
    for (let i = 0; i <= 20; i++) { const t = i / 20; out.push([0, 1, 2].map(k => (1 - t) * (1 - t) * Ma[k] + 2 * (1 - t) * t * C[k] + t * t * Mb[k])); }
    return out;
  };
  const cut48 = text => (text.length > 48 ? text.slice(0, 47) + '…' : text);

  look.space = {
    id: 'systems',
    words: {
      isolate: { label: 'One system', title: 'The selected session’s system alone, with the star and every MCP server' },
      separate: { label: 'Wide rings', title: 'Every system’s rings 1.6 times wider; the planets, orbits and star stay' },
      help: 'Arrow keys move the selection: Left and Right along one class across the sessions, Up and Down through a ' +
        'session’s classes. Page Up and Page Down step through everything, Home and End jump to the ends, Escape ' +
        'clears the selection and turns back to the star, Enter shows the selected session’s system alone, Ctrl+Enter ' +
        'opens the selected file or address. Selecting turns the view onto it from where you stand. A drag orbits, ' +
        'Shift-drag pans, Shift and an arrow turn, the wheel, plus and minus zoom, F frames everything, R resets the view. ' +
        'The list beside the scene holds the same items as text.'
    },
    // The view starts on the star; a drag orbits what it looks at, a little below the plane too; the owner's own
    // selection re-aims from the same eye at the node (and, cleared, at the star), which the drag then orbits.
    camera: { start: { yaw: YAW0, pitch: PITCH0 }, turn: 'free', tilt: [-.3, 1.5], drag: 'turn', altDrag: 'pan', wheel: 'zoom', zoom: [160, 14000], select: 'aim' },

    layout(input) {
      const { model, selected, isolated, separated, heightOf } = input, q = separated ? WIDE : 1;
      const G = E.groups(model), places = new Map(), D = i => E.decor(input.palette, i);     // the scenery's colours: see palette.decor
      // Every column that holds a standing node (a column left with only a stale "+N" pile too), and what is framed.
      const held = G.sessions.map(g => g.col).filter(c => SYS[c]);
      const framed = isolated == null ? held : held.includes(isolated) ? [isolated] : [];
      const put = (n, at, s) => places.set(n.id, s ? { at, up: s.n, forward: s.back } : { at });
      for (const n of G.servers) {
        const T = TF + (K9[n.slot] !== undefined ? K9[n.slot] : n.slot) * TAU / 9;
        put(n, [RHO * Math.cos(T), -heightOf(n.id) / 2, RHO * Math.sin(T)], null);
      }
      for (const g of G.sessions) {
        const s = SYS[g.col];
        if (!s || !framed.includes(g.col)) continue;
        for (const n of g.all) {
          const k9 = K9[n.slot] !== undefined ? K9[n.slot] : n.slot;
          if (n.cls === 'agent') put(n, add(s.P, s.n, -heightOf(n.id) / 2), s);
          else if (n.floor === 'agent') put(n, onRing(s, R1 * q, s.phiR + Math.PI / 8 + K8[Math.max(0, INNER.indexOf(n.slot))] * Math.PI / 4), s);
          else if (n.floor === 'tool') put(n, onRing(s, R2 * q, s.phiR + k9 * TAU / 9), s);
          else put(n, onRing(s, R3 * q, s.phiR + Math.PI + k9 * TAU / 9), s);
        }
      }

      // Scenery: the star, its rays, the corona's path and its name; each shown system's three rings, spin axis and orbit
      // path; each system's workspace name; the ring titles on the selected node's system. One item for each style.
      const shown = framed.map(c => SYS[c]), up3 = [[0, 0, 1], [1, 0, 0], [0, 1, 0]];
      const rays = [];
      for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; rays.push([[42 * Math.cos(a), 0, 42 * Math.sin(a)], [60 * Math.cos(a), 0, 60 * Math.sin(a)]]); }
      const scenery = [
        { lines: up3.map(up => K.circle([0, 0, 0], 34, 12, up)), color: D(0), alpha: .5, width: .8 },
        { lines: rays, color: D(0), alpha: .35, width: .8 },
        { lines: [K.circle([0, 0, 0], RHO, 36)], color: D(3), alpha: .16, width: .8 }
      ];
      if (shown.length) scenery.push(
        { lines: shown.map(s => K.circle(s.P, R1 * q, 20, s.n)), color: D(0), alpha: .2, width: .8 },
        { lines: shown.map(s => K.circle(s.P, R2 * q, 28, s.n)), color: D(4), alpha: .28, width: .8 },
        { lines: shown.map(s => K.circle(s.P, R3 * q, 32, s.n)), color: D(5), alpha: .2, width: .8 },
        { lines: shown.map(s => [add(s.P, s.n, -60), add(s.P, s.n, 60)]), color: D(6), alpha: .15, width: .8 },
        { lines: shown.map(s => K.circle([0, s.y, 0], s.D, 24 + 2 * s.c)), color: D(7), alpha: .2, width: .8 });
      scenery.push({ text: 'MCP SERVERS', at: [0, 62, 0], color: D(2), alpha: .7, size: 8, align: 'center' });
      for (const g of G.sessions) {
        const s = SYS[g.col];
        if (!s || !framed.includes(g.col) || !g.agent || !g.space) continue;
        const at = add(onRing(s, R3 * q + 40, s.phiF), s.n, -10);
        // A name label: the captions keep clear of it, and it passes through the look's caption (capitals).
        scenery.push({ label: cut48(g.space), kind: 'name', at });
      }
      const sel = selected ? model.visibleId(selected) : '', chosen = sel && places.has(sel) ? model.nodes.get(sel) : null;
      if (chosen && chosen.col >= 0 && SYS[chosen.col]) {
        const s = SYS[chosen.col];
        [['SUBAGENTS', R1], ['TOOLS', R2], ['RESOURCES', R3]].forEach(([name, r]) =>
          scenery.push({ text: name, at: add(onRing(s, r * q, s.phiF + Math.PI), s.n, 8), color: D(2), alpha: .7, size: 7, align: 'center' }));
      }

      // What is framed: the corona and every shown system's outer ring edge, above and below its plane, fitted point by
      // point (the box of a disc of tilted systems has its corners in empty air). The view looks at the star, or at the
      // planet under "One system".
      const fit = [];
      for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; for (const h of [-45, 45]) fit.push([138 * Math.cos(a), h, 138 * Math.sin(a)]); }
      for (const s of shown) for (let k = 0; k < 8; k++) for (const h of [-45, 60]) fit.push(onRing(s, R3 * q + 31, k * Math.PI / 4, h));

      // For the backdrop: the star, how far its field reaches, and where the outermost orbit in use says "OUTER BELT".
      // From the columns in use, not only those shown, so "One system" moves no star.
      const last = held.length ? SYS[held[held.length - 1]] : null, anchors = { star: [0, 0, 0], rim: [last ? Math.max(380, last.D + R3 * q + 120) : 380, 0, 0] };
      if (last) anchors.belt = [last.D * Math.cos(TF + Math.PI), 14, last.D * Math.sin(TF + Math.PI)];

      return {
        places, scenery, fit, box: K.box(fit, 0), anchors, center: [0, 0, 0],
        view: { target: isolated != null && SYS[isolated] ? SYS[isolated].P.slice() : [0, 0, 0] },
        route(item, a, b) {
          const Ma = a.middle, Mb = b.middle;
          if (item.kind === 'clash') return lob(Ma, Mb);
          if (item.kind === 'mcp') return fall(Ma, b.port || Mb);
          if (item.kind === 'touch' && a.node.col < 0) return fall(Mb, Ma).reverse();
          if ((item.kind === 'tool' || item.kind === 'touch') && a.node.col >= 0 && a.node.col === b.node.col && SYS[a.node.col]) return spiral(SYS[a.node.col], a, b);
          return null;
        }
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
