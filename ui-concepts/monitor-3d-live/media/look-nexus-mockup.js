/* Wyarden 3D monitor: the NEXUS lattice look as the simulated mock-up draws it.
 *
 * From ui-concepts/monitor-3d/look-nexus.js in this repository, whose palette and octahedron, cube
 * and ring meshes are adapted from Entridir (the Entridir repository, GPL v3), commit 63197c31,
 * nexus-3d/ui-concepts/nexus-lattice-29d4d1/scene.js and style.css.
 * Kept from the mock-up, and what tells it from the live tab's NEXUS: an agent is a cyan octahedron
 * and a subagent a blue pyramid; every class has one colour and no provider has one of its own; and a
 * caption sits on a dark plate.
 *
 * A look is palette, meshes and caption style, and this one carries a space: "Burst", its own rule for where a
 * node stands, what is drawn between the nodes and how a call's line runs (below; LOOKS.md, "Spaces"). The
 * mock-up's hub stays a hub: the MCP servers are a core, and each session is a spoke out of it in a direction
 * of its own. The look has no backdrop: everything it draws is the space's scenery.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  const look = {
    id: 'nexus-mockup',
    name: 'NEXUS mock-up',
    theme: 'dark',
    // Five silhouettes and five colours, one for each class. No colour for a provider.
    claims: { classes: true },
    font: "Consolas, 'Cascadia Code', 'SFMono-Regular', 'Liberation Mono', monospace",
    lineWidth: 1.15,
    glow: true,
    caption: text => text.toUpperCase(),
    palette: {
      bg: '#040b12', panel: '#07121b', line: '#28566b', ink: '#e8fcff', caption: '#c3dde4', muted: '#86a7b6', accent: '#61e5f5',
      cls: { agent: '#61e5f5', subagent: '#6a95ff', tool: '#7ee6ab', resource: '#b9a2ff', mcp: '#ffb36a' },
      state: { needs: '#ffe14d', failed: '#ff647f', working: '#f4feff', unclear: '#b8c4cc', idle: '#9db4bf', done: '#7b919d' },
      clash: '#ff647f',
      // captionBack .78: a caption sits on a plate of the background's colour, as in the mock-up; so it needs no halo.
      fill: .1, solid: .88, floorFill: 0, floorLine: .5, post: .55, captionBack: .78, captionHalo: 0
    },
    /** One silhouette for each class: pointed, small pointed, square, flat sheet, round, flat triangle, hexagon, pile. */
    mesh(key) {
      switch (key) {
        case 'agent': return S.octahedron(22);
        case 'subagent': return S.pyramid(4, 14, 20, 0, Math.PI / 4);
        case 'tool': return S.box(24, 24, 24);
        case 'mcp': return S.merge(S.prism(6, 19, 14), S.ring(9, 6, 'xz', 14));
        case 'resource.file': return S.merge(S.box(24, 3, 30), S.path([[-7, 3, -8], [7, 3, -8]]), S.path([[-7, 3, -2], [7, 3, -2]]), S.path([[-7, 3, 4], [3, 3, 4]]));
        case 'resource.url': return S.merge(S.ring(11, 14, 'xy', 11), S.ring(11, 14, 'zy', 11), S.ring(11, 14, 'xz', 11));
        case 'resource.context': return S.merge(S.prism(3, 15, 4, 0, -Math.PI / 2), S.ring(6, 3, 'xz', 4));
        case 'stack': return S.merge(S.box(24, 2, 18), S.box(24, 2, 18, 5), S.box(24, 2, 18, 10), S.box(24, 2, 18, 15));
      }
      throw new Error('NEXUS mock-up look: no mesh for "' + key + '"');
    }
  };

  /* ---------- the space: Burst ----------
   * The MCP servers are a small core at the origin, in a wire icosahedron. Each session is a straight spoke out of
   * the core along one of that icosahedron's 12 vertex directions, chosen by its column: direction from the core is
   * the session, distance out is the class. Along a spoke: the agent on the axis, then a ring of subagents, a ring of
   * tools and a ring of resources round the axis; a slot is an angle on its ring, and a ring's "+N" pile sits at its
   * centre. Separate ("Open burst") opens the whole burst 1.6 times about the origin; Isolate ("One spoke") keeps
   * one spoke and the core and turns it toward the viewer. A place comes from the address (column, floor, slot) and
   * from Separate alone, so nothing moves when work arrives.
   */
  const V = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    len: a => Math.hypot(a[0], a[1], a[2]),
    unit: a => { const l = Math.hypot(a[0], a[1], a[2]); return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : null; }
  };
  const R0 = 100, RC = 62, DA = 150, LANE = 30, DTIP = 700, PAD = 31, OPEN = 1.6;
  const RING = { agent: { d: 230, r: 60 }, tool: { d: 380, r: 84 }, resource: { d: 600, r: 100 } };   // subagents ride the agent floor
  const FLOORS = ['agent', 'tool', 'resource'];
  const COLOR = { agent: 'subagent', tool: 'tool', resource: 'resource' };      // a ring's class colour
  const TITLE = { agent: 'SUBAGENTS', tool: 'TOOLS', resource: 'RESOURCES' };
  const theta = slot => (slot + .5) * Math.PI / 4;
  const COS45 = Math.SQRT1_2;

  // The 12 spoke directions: an icosahedron with a five-fold axis on the starting line of sight. "U a" leans toward
  // the starting eye, "L a" away from it, a being the screen angle in the starting view (0 right, 90 up).
  const SB = 2 / Math.sqrt(5), CB = 1 / Math.sqrt(5);
  const dir = (a, toward) => { const r = a * Math.PI / 180; return [SB * Math.cos(r), SB * Math.sin(r), toward ? -CB : CB]; };
  const U = [dir(144, 1), dir(36, 0), dir(180, 0), dir(288, 1), dir(252, 0), dir(324, 0), dir(216, 1), dir(0, 1), dir(108, 0), dir(72, 1), [0, 0, -1], [0, 0, 1]];
  // Each spoke's frame: e1 lies across the starting screen at right angles to the spoke, e2 = u x e1.
  const SPOKE = U.map(u => {
    const flat = Math.hypot(u[0], u[1]);
    const e1 = flat > 1e-6 ? [u[1] / flat, -u[0] / flat, 0] : V.unit(V.cross([0, 1, 0], u));
    const e2 = V.cross(u, e1), w = V.add(V.mul(u, COS45), V.mul(e2, COS45));
    // The face view: the eye 45 degrees off the spoke toward +e2, the side the starting eye is on.
    return { u, e1, e2, fwd: V.cross(e1, u), face: { yaw: Math.atan2(-w[0], -w[2]), pitch: Math.asin(w[1]) } };
  });
  // The MCP servers: eight of the icosahedron's face centres, a cube; slots 0-1, 2-3, 4-5 and 6-7 are opposite pairs.
  const C = [[-0.794654, 0.577350, 0.187592], [0.794654, -0.577350, -0.187592], [0.303531, 0.934172, 0.187592], [-0.303531, -0.934172, -0.187592],
    [-0.491123, -0.356822, 0.794654], [0.491123, 0.356822, -0.794654], [-0.607062, 0, -0.794654], [0.607062, 0, 0.794654]].map(V.unit);
  const SERVER = C.map(c => {
    const flat = Math.hypot(c[0], c[1]), right = [c[1] / flat, -c[0] / flat, 0], e2 = V.cross(c, right);
    const w = V.add(V.mul(c, COS45), V.mul(e2, COS45));
    return { c, fwd: V.cross(right, c), face: { yaw: Math.atan2(-w[0], -w[2]), pitch: Math.asin(w[1]) } };
  });
  // The core's 30 edges: two vertices share one where u(i) . u(j) = 1/sqrt 5.
  const EDGES = [];
  for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) if (Math.abs(V.dot(U[i], U[j]) - CB) < 1e-6) EDGES.push([i, j]);

  look.space = {
    id: 'burst',
    words: {
      isolate: { label: 'One spoke', title: 'The selected session’s spoke alone, turned toward you, with the MCP core' },
      separate: { label: 'Open burst', title: 'Open the whole burst outward: every gap grows, the shapes keep their size' },
      help: 'Arrow keys move the selection: Left and Right along one class across the sessions, Up and Down through a ' +
        'session’s classes; selecting turns its spoke toward you. Page Up and Page Down step through everything, Home and ' +
        'End jump to the ends, Escape clears the selection, Enter shows the selected spoke alone with the core, Ctrl+Enter ' +
        'opens the selected file or address. A drag tumbles the burst, over the top too; Shift-drag pans; Shift with an ' +
        'arrow key tumbles; the wheel, plus and minus zoom. F frames everything, R goes back to the start.'
    },
    // A free tilt: the drag tumbles the burst over the top. Selecting takes the view to layout.focus.
    camera: { start: { yaw: 0, pitch: 0.30 }, turn: 'free', tilt: 'free', drag: 'turn', altDrag: 'pan', wheel: 'zoom', zoom: [300, 9000], select: 'focus' },

    layout(input) {
      const { model, selected, isolated, separated } = input, s = separated ? OPEN : 1, one = isolated != null;
      const places = new Map(), mids = [], cols = new Set(), taken = new Set(), servers = [];
      const shown = n => !one || n.col === isolated || n.col === -1;
      const used = c => model.columns[c] != null;
      const ringAt = (c, floor) => V.mul(SPOKE[c].u, s * RING[floor].d);
      const ringPoint = (c, floor, slot) => {
        const k = SPOKE[c], a = theta(slot), r = s * RING[floor].r;
        return V.add(ringAt(c, floor), V.add(V.mul(k.e1, r * Math.cos(a)), V.mul(k.e2, r * Math.sin(a))));
      };

      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n)) continue;
        let place;
        if (n.col < 0) {
          if (n.cls === 'stack') place = { at: [0, 0, 0], face: 'lie' };                                 // the heart of the core
          else { const k = SERVER[((n.slot % 8) + 8) % 8]; place = { at: V.mul(k.c, s * RC), up: k.c, forward: k.fwd }; servers.push(n); }
        } else {
          const c = n.col % 12, k = SPOKE[c], floor = RING[n.floor] ? n.floor : 'tool';
          cols.add(c);
          if (n.cls === 'agent') place = { at: V.mul(k.u, s * DA), up: k.u, forward: k.fwd };
          else if (n.cls === 'stack' || n.slot > 7) { place = { at: ringAt(c, floor), face: 'lie' }; taken.add(c + '|' + floor + '|c'); }
          else {
            const at = ringPoint(c, floor, n.slot);
            taken.add(c + '|' + floor + '|' + n.slot);
            // A sheet and a context mark are drawn flat: they lie facing the viewer in every frame. The rest stand along the spoke.
            place = n.cls === 'resource' && n.kind !== 'url' ? { at, face: 'lie' } : { at, up: k.u, forward: k.fwd };
          }
        }
        places.set(n.id, place);
        const h = place.face ? 0 : input.heightOf(n.id) / 2;
        mids.push(place.up ? V.add(place.at, V.mul(place.up, h)) : place.at);
      }
      // A spoke is drawn for each shown column in use, and for one that still holds a node after its session went.
      if (one) { if (isolated >= 0 && isolated < 12 && used(isolated)) cols.add(isolated); }
      else for (let c = 0; c < 12; c++) if (used(c)) cols.add(c);
      const spokes = [...cols].sort((a, b) => a - b);

      // The lit spoke: the selected node's column. The title spoke: that one, or else the isolated one.
      const sel = selected ? model.visibleId(selected) : '', chosen = sel && places.has(sel) ? model.nodes.get(sel) : null;
      const lit = chosen && chosen.col >= 0 ? chosen.col % 12 : null;
      const titled = lit != null ? lit : one && cols.has(isolated) ? isolated : null;

      /* Scenery, back to front. */
      const scenery = [], push = item => { if ((item.lines && item.lines.length) || (item.dots && item.dots.length)) scenery.push(item); };
      const pal = look.palette, cls = pal.cls;
      push({ lines: EDGES.map(([i, j]) => [V.mul(U[i], s * R0), V.mul(U[j], s * R0)]), color: cls.mcp, alpha: .3, width: .7 });
      // Ties: a dotted line from each server to the socket of every session that has called it.
      const ties = [];
      for (const n of servers) for (const key of n.usedBy || []) {
        const sess = model.sessions.get(key), agent = sess ? model.nodes.get(sess.agentId) : null, c = agent ? agent.col : -1;
        if (c < 0 || c > 11 || !cols.has(c)) continue;
        ties.push([places.get(n.id).at, V.mul(U[c], s * R0)]);
      }
      push({ lines: ties, color: pal.line, alpha: .25, width: .5, dash: [1, 4] });
      const axis = c => [V.mul(U[c], s * R0), ringAt(c, 'agent'), ringAt(c, 'tool'), ringAt(c, 'resource')];
      push({ lines: spokes.filter(c => c !== lit).map(axis), color: pal.line, alpha: .55, width: .7 });
      if (lit != null && cols.has(lit)) push({ lines: [axis(lit)], color: pal.line, alpha: .88, width: .7 });
      for (const bright of [false, true]) for (const floor of FLOORS) {
        const rings = spokes.filter(c => (c === lit) === bright).map(c => E.spaceKit.circle(ringAt(c, floor), s * RING[floor].r, 24, U[c]));
        push({ lines: rings, color: cls[COLOR[floor]], alpha: bright ? .8 : .5, width: 1 });
      }
      // Spars: a ring as a little wheel, from its centre to each thing standing on it.
      for (const bright of [false, true]) for (const floor of FLOORS) {
        const spars = [];
        for (const n of model.nodes.values()) {
          if (n.folded || n.col < 0 || n.cls === 'agent' || n.cls === 'stack' || n.slot > 7 || n.floor !== floor || !places.has(n.id)) continue;
          const c = n.col % 12;
          if ((c === lit) === bright) spars.push([ringAt(c, floor), places.get(n.id).at]);
        }
        push({ lines: spars, color: cls[COLOR[floor]], alpha: bright ? .24 : .15, width: .6 });
      }
      if (!one) {
        const sockets = [];
        for (let c = 0; c < 12; c++) if (!used(c)) sockets.push(V.mul(U[c], s * R0));
        if (![...model.nodes.values()].some(n => n.col === -1 && n.cls === 'stack' && !n.folded)) sockets.push([0, 0, 0]);
        push({ dots: sockets, color: cls.mcp, alpha: .3, size: 1.5 });
      }
      // Empty places: each ring angle with nothing standing on it, and each ring centre with no pile.
      for (const floor of FLOORS) {
        const dots = [];
        for (const c of spokes) {
          for (let slot = 0; slot < 8; slot++) if (!(floor === 'agent' && slot === 4) && !taken.has(c + '|' + floor + '|' + slot)) dots.push(ringPoint(c, floor, slot));
          if (!taken.has(c + '|' + floor + '|c')) dots.push(ringAt(c, floor));
        }
        push({ dots, color: cls[COLOR[floor]], alpha: .35, size: 1.5 });
      }
      // Words: each spoke's workspace at its tip, the core's title, and the rings' titles on the lit or isolated spoke.
      for (const c of spokes) {
        const key = model.columns[c], sess = key != null ? model.sessions.get(key) : null, agent = sess ? model.nodes.get(sess.agentId) : null;
        const name = agent && typeof agent.space === 'string' ? agent.space.trim() : '';
        if (name) scenery.push({ label: name, at: V.mul(U[c], s * DTIP), kind: 'name' });
      }
      if (!one) scenery.push({ label: 'MCP SERVERS', at: [-.45 * R0 * s, (R0 + 60) * s, 0], kind: 'title', color: cls.mcp });
      if (titled != null) for (const floor of FLOORS)
        scenery.push({ label: TITLE[floor], at: V.add(ringAt(titled, floor), V.mul(SPOKE[titled].e1, s * (RING[floor].r + 22))), kind: 'title', color: cls[COLOR[floor]] });

      /* The box to frame, and the points fitted into the canvas: what is shown, the core, and each spoke's tip. */
      const fit = mids.slice();
      for (const c of spokes) fit.push(V.mul(U[c], s * DTIP));
      const box = E.spaceKit.box(mids.length ? mids : [[0, 0, 0]], PAD);
      for (let i = 0; i < 3; i++) { box.min[i] = Math.min(box.min[i], -115 * s); box.max[i] = Math.max(box.max[i], 115 * s); }
      for (const c of spokes) for (let i = 0; i < 3; i++) { const v = U[c][i] * s * DTIP; box.min[i] = Math.min(box.min[i], v); box.max[i] = Math.max(box.max[i], v); }

      // Selecting turns the spoke 45 degrees toward the viewer, round the core. Under One spoke the view stays.
      let focus;
      if (!one && chosen) {
        if (chosen.col >= 0) focus = Object.assign({ target: [0, 0, 0] }, SPOKE[chosen.col % 12].face);
        else if (chosen.cls === 'mcp') focus = Object.assign({ target: [0, 0, 0] }, SERVER[((chosen.slot % 8) + 8) % 8].face);
      }

      /* A call runs on a lane beside the spoke; an MCP call runs inward into the core to the port; a clash bows outward. */
      const lane = (d, c, w) => V.add(V.mul(U[c], d), V.mul(w, s * LANE));
      const side = (c, end) => { const a = end.node.cls === 'stack' ? 0 : theta(end.node.slot), k = SPOKE[c]; return V.add(V.mul(k.e1, Math.cos(a)), V.mul(k.e2, Math.sin(a))); };
      const along = (c, end) => V.dot(end.middle, U[c]);
      const route = (item, a, b) => {
        const ca = a.node.col, cb = b.node.col;
        if (item.kind === 'clash') {
          const A = a.middle, B = b.middle, Rm = (V.len(A) + V.len(B)) / 2;
          let m = V.unit(V.add(A, B));
          if (!m || V.len(V.add(A, B)) < .2 * Rm) {
            const Ah = V.unit(A) || [1, 0, 0];
            m = V.unit(V.sub([0, 1, 0], V.mul(Ah, Ah[1]))) || (ca >= 0 ? SPOKE[ca % 12].e2 : [0, 1, 0]);
          }
          const M = V.mul(m, .75 * Rm), points = [];
          for (let i = 0; i <= 14; i++) { const t = i / 14; points.push([0, 1, 2].map(j => (1 - t) * (1 - t) * A[j] + 2 * (1 - t) * t * M[j] + t * t * B[j])); }
          return { points, weight: 1 };
        }
        if (item.kind === 'tool' && ca >= 0 && ca === cb) {
          const c = ca % 12, w = side(c, b);
          return [a.middle, lane(along(c, a), c, w), lane(along(c, b), c, w), b.middle];
        }
        if (item.kind === 'mcp' && ca >= 0 && cb < 0) {
          const c = ca % 12, k = SPOKE[c];
          let w = k.e1;
          if (b.node.cls === 'mcp') { const q = SERVER[((b.node.slot % 8) + 8) % 8].c; w = V.unit(V.sub(q, V.mul(k.u, V.dot(q, k.u)))) || k.e1; }
          return [a.middle, lane(along(c, a), c, w), lane(s * R0, c, w), b.port || b.middle];
        }
        if (item.kind === 'touch' && cb >= 0) {
          const c = cb % 12, w = side(c, b);
          if (ca < 0) return [a.middle, lane(s * R0, c, w), lane(along(c, b), c, w), b.middle];
          if (ca === cb) return [a.middle, lane(along(c, a), c, w), lane(along(c, b), c, w), b.middle];
        }
        return null;
      };

      return {
        places, scenery, box, fit: fit.length ? fit.slice(0, 512) : undefined, route, center: [0, 0, 0], focus,
        view: one && isolated >= 0 && isolated < 12 ? Object.assign({}, SPOKE[isolated].face) : undefined
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
