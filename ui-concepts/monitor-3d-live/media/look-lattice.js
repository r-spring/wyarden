/* Wyarden 3D monitor: the "Lattice original" look. The NEXUS lattice as Entridir first drew it.
 *
 * Adapted from Entridir (the Entridir repository, GPL v3), commit 63197c31,
 * nexus-3d/ui-concepts/nexus-lattice-29d4d1/scene.js and style.css; picture docs/monitor-3d/img/before/lattice.png.
 * Taken as they are: the type colours (scene.js line 4), the octahedron, cube and ring meshes and their radii
 * (geometry() and nodeRadius()), the ground grid with every fourth line stronger, the three rings round the
 * centre and the four zone names lying on the ground (draw()), each label in its node's colour, and the page's colours
 * and lettering and the stage's glow with its dark edges (style.css).
 * Changed: the original's twelve types are given to the monitor's five classes (agent the control cyan octahedron,
 * subagent the pale-blue smaller octahedron, tool the mint cube, MCP server the amber ring of main and remote,
 * resource the violet ring of context); the second violet and the second amber colour the resource and MCP floors,
 * which the original did not have. The original coloured blocked and waiting nodes red and amber: here those are
 * only the colours of the marks. The workspace's turning, the pulses and the travelling dots are left out: nothing
 * moves by itself.
 *
 * The look has a space of its own (LOOKS.md, "Spaces"): the Disc, the original's hub grown into the whole floor. A
 * ring is a class (agents, tools, resources, and the MCP servers on the rim), a fixed 30° slice is a session, the first
 * ones nearest the viewer, and each slot is one point of a 3 x 3 patch in its slice and ring. Every thing hovers over
 * its own dot on a drop line. The view is a turntable: a drag turns the disc and never tilts, and the wheel leans in
 * over the near edge. The band edges, the rim, the slice edges, the cell arcs, the drop lines, the lattice dots and the
 * ring names are the space's scenery; the backdrop keeps the original's three still rings at the hub. On the floors
 * (a space that was refused) the backdrop is the ground grid as it was, drawn round the floors.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  /** The original's ring: sixteen sides standing upright, with two points on its axis joined to every fourth corner. */
  function lantern(radius) {
    const vertices = [], lines = [];
    for (let i = 0; i < 16; i++) { const a = i * Math.PI / 8; vertices.push([Math.cos(a) * radius, radius + Math.sin(a) * radius, 0]); lines.push([i, (i + 1) % 16]); }
    vertices.push([0, radius, -radius * .7], [0, radius, radius * .7]);
    for (let i = 0; i < 16; i += 4) lines.push([i, 16], [i, 17]);
    return { vertices, lines };
  }
  /** The original's cube: a node of radius 15 drawn with half-side 15 x 0.7. */
  const cube = (radius, y) => S.box(radius * 1.4, radius * 1.4, radius * 1.4, y);

  const look = {
    id: 'lattice',
    name: 'Lattice',
    themeName: 'Lattice',                // its palette, as a theme any look can wear (themes.js)
    themes: ['event-horizon', 'glasshouse'], // with its own, the three themes it offers first
    theme: 'dark',
    // Neither rule: as in the original, a subagent is the agent's octahedron made smaller, and an MCP server and a
    // resource share the ring, told apart by size and colour. Every class has its own colour; no provider has one.
    claims: {},
    // scene.js draws its labels in Consolas (lines 63, 77 and 78), so the scene's captions are Consolas first.
    font: "Consolas, 'Cascadia Code', 'SFMono-Regular', 'Liberation Mono', monospace",
    lineWidth: 1,                                         // the original's edges: 1 px with a 3 px glow
    glow: true,
    caption: text => text.toUpperCase(),
    page: {
      // style.css --mono, in its own order: the page is Cascadia Code where that is installed. It is wider than Consolas,
      // so at 800 x 600 the status line takes two lines of text and the scene is one line lower (LOOKS.md, the size rule).
      ui: "'Cascadia Code', 'SFMono-Regular', Consolas, 'Liberation Mono', monospace",
      headFont: "'Cascadia Code', 'SFMono-Regular', Consolas, 'Liberation Mono', monospace",
      // The masthead's NEXUS: Segoe UI 500, wide-spaced capitals in near-white (.brand).
      titleFont: "'Segoe UI', Arial, sans-serif",
      titleWeight: '500',
      titleSize: '18px',
      titleSpacing: '6px',
      titleCase: 'uppercase',
      titleColor: '#e3f9fd',
      titleStyle: 'normal',
      // The small headings: "01 / SYSTEM DIRECTORY" (.section-label, .eyebrow).
      labelSpacing: '1.25px',
      labelCase: 'uppercase',
      radius: '2px'
    },
    palette: {
      // style.css: the stage's ground (#06111c, the middle of its gradient), --panel, --line, the brand's white,
      // --white, --muted, --cyan.
      bg: '#06111c', panel: '#07121b', line: '#19313d', ink: '#e3f9fd', caption: '#cce6ec', muted: '#7697a8', accent: '#61e5f5',
      // scene.js line 4: agent cyan, subagent pale blue, tool mint, context violet, worktree / main / remote amber.
      cls: { agent: '#61e5f5', subagent: '#97d6ee', tool: '#7ee6ab', resource: '#a09aff', mcp: '#ffb36a' },
      // The second violet (account) and the second amber (check), on the floors of their families.
      floor: { resource: '#cf9bff', mcp: '#ffd48a' },
      // The marks only. needs: the original's waiting amber; failed: its blocked red (--red); working: its selected
      // label's white; the quiet ones: its grey-blue texts (#a6ccd4, --muted, .dim).
      state: { needs: '#ffce7b', failed: '#ff647f', working: '#e2fbff', unclear: '#a6ccd4', idle: '#7697a8', done: '#638493' },
      clash: '#ff647f',
      // style.css .stage: radial-gradient(ellipse at 50% 75%, #0b2630 0%, #06111c 45%, #030910 95%): a glow low in the
      // middle, dark edges.
      ground: { shape: 'round', at: [.5, .75], stops: [[0, '#0b2630'], [.45, '#06111c'], [.95, '#030910']] },
      // scene.js line 77: a node's label is in the node's own colour (the selected one in white).
      captionNode: true,
      // The disc's own colours, most used first: the ground grid's and the spokes' dark teal, the hub's outer ring, and
      // the names lying on the ground. The hub's two inner rings are the accent's cyan.
      decor: ['#174251', '#28566b', '#527e90'],
      // Wireframe through and through: nothing filled and nothing hidden, as the original drew it.
      // captionHalo: the original's labels had a dark shadow (#020910, blur 4) round their letters.
      fill: 0, solid: 0, floorFill: 0, floorLine: .4, post: .45, captionBack: 0, captionHalo: .8
    },
    /** The original's three geometries at its own radii: octahedron 22 and 12, cube 15, ring 22 and 15. */
    mesh(key) {
      switch (key) {
        case 'agent': return S.octahedron(22);
        case 'subagent': return S.octahedron(12);
        case 'tool': return cube(15);
        case 'mcp': return lantern(22);
        case 'resource.file':
        case 'resource.url':
        case 'resource.context': return lantern(15);
        case 'stack': return S.merge(cube(12), cube(12, 18), cube(12, 36));
      }
      throw new Error('Lattice look: no mesh for "' + key + '"');
    },
    /** On the disc (the space names its hub): the original's three rings at the hub, at their own radii, and nothing else.
        On the floors: a grid every 50 with every fourth line stronger, three rings round the centre, four zone names. */
    backdrop(scene) {
      const pal = this.palette, hub = scene.anchors && scene.anchors.hub;
      if (Array.isArray(hub) && hub.length === 3 && hub.every(Number.isFinite)) {
        const round = r => E.strokes.ring(hub, r, 64);
        return [
          { lines: [round(92)], color: pal.accent, alpha: .3, width: .7 },
          { lines: [round(100)], color: pal.accent, alpha: .12, width: .7 },
          { lines: [round(260)], color: E.decor(pal, 1), alpha: .18, width: .7 }
        ];
      }
      const { min, max } = scene.bounds, y = min[1] - 18;
      const cx = Math.round((min[0] + max[0]) / 2 / 50) * 50, cz = Math.round((min[2] + max[2]) / 2 / 50) * 50;
      const hx = Math.ceil(((max[0] - min[0]) / 2 + 300) / 200) * 200, hz = Math.ceil(((max[2] - min[2]) / 2 + 450) / 200) * 200;
      const faint = [], strong = [];
      for (let i = -hx; i <= hx; i += 50) (i % 200 === 0 ? strong : faint).push([[cx + i, y, cz - hz], [cx + i, y, cz + hz]]);
      for (let i = -hz; i <= hz; i += 50) (i % 200 === 0 ? strong : faint).push([[cx - hx, y, cz + i], [cx + hx, y, cz + i]]);
      // The original's rings are 92, 100 and 260 round a scene some 900 wide; here they grow with the floors.
      const k = Math.max(1, Math.min(2.2, (max[0] - min[0]) / 900)), at = [cx, y + 1, cz];
      const ring = r => E.strokes.ring(at, r * k, 64);
      const zone = (text, x, z, align) => ({ text, at: [x, y + 5, z], color: E.decor(pal, 2), alpha: .45, size: 9, align: align || 'center' });
      return [
        { lines: faint, color: E.decor(pal, 0), alpha: .18, width: .5 },
        { lines: strong, color: E.decor(pal, 0), alpha: .38, width: .5 },
        { lines: [ring(92)], color: pal.accent, alpha: .3, width: .7 },
        { lines: [ring(100)], color: pal.accent, alpha: .12, width: .7 },
        { lines: [ring(260)], color: E.decor(pal, 1), alpha: .18, width: .7 },
        zone('CONTEXT / INPUT', min[0] - 130, cz),
        zone('TOOLS / CAPABILITIES', min[0] + 230, min[2] - 70),
        zone('ISOLATED WORKTREES', max[0] + 30, cz - 40, 'right'),
        zone('INTEGRATION GATE', max[0] - 40, max[2] + 150, 'right')
      ];
    }
  };

  /* ---------- the space: one flat disc, a turntable ----------
   * A point at radius r, angle φ (degrees), height y is P(r, φ, y) = [r sin φ, y, -r cos φ]: φ 0 points at the viewer
   * of yaw 0, and at the starting yaw (30°) the slice nearest the viewer is at 330°.
   *   - A ring is a class: the agent band (agents, subagents and their pile) at 420, tools at 420 + 200 s, resources at
   *     420 + 400 s, the rim of MCP servers at 420 + 550 s; s is 1, or 1.6 under Widen rings.
   *   - A slice is a session: column c has the fixed slice φ = 15 + 30 ORDER[c], front first, so an arrival moves no one.
   *   - In its slice and ring a slot is one point of a 3 x 3 patch: its row (slot / 3) 62 apart along the radius, its
   *     column (slot % 3) 10° apart. The dock's servers stand on the rim by their slot, 45° apart.
   *   - Every thing hovers 36 above its dot. Under Open fan one session's slice opens into a fan of 120°, one rib per
   *     slot, and the servers stand on the fan's rim.
   * A place is worked out from the address and the owner's input alone: no clock, no memory, nothing on an event.
   */
  const K = E.spaceKit, DEG = Math.PI / 180, LIFT = 36, ROW = 62, HUB = 260, TOP = 96;
  const ORDER = [11, 10, 0, 9, 1, 8, 2, 7, 3, 6, 4, 5];
  const DOCKORDER = [0, 4, 2, 6, 1, 5, 3, 7];
  const RINGS = 150;                                                 // the spoke the ring names lie on: the back, filled last
  const P = (r, deg, y) => [r * Math.sin(deg * DEG), y, -r * Math.cos(deg * DEG)];
  const radii = s => ({ agent: 420, tool: 420 + 200 * s, resource: 420 + 400 * s, rim: 420 + 550 * s });
  const phiC = col => 15 + 30 * ORDER[((col % 12) + 12) % 12];
  /** The signed shorter angle from a to b, in degrees: -180 to 180. */
  const turnTo = (a, b) => ((((b - a) % 360) + 540) % 360) - 180;
  const sign = v => (v >= 0 ? 1 : -1);
  /** The points after P(r, from) along the ring r to P(r, to), the shorter way: one step per 2.5°, at most 24. */
  function arc(r, from, to, y) {
    const span = turnTo(from, to), n = Math.min(24, Math.max(1, Math.ceil(Math.abs(span) / 2.5))), out = [];
    for (let i = 1; i <= n; i++) out.push(P(r, from + span * i / n, y || 0));
    return out;
  }
  const BANDS = ['agent', 'tool', 'resource'];

  look.space = {
    id: 'disc',
    words: {
      isolate: { label: 'Open fan', title: 'The selected session’s slice opened into a fan, one rib per slot, with the MCP servers' },
      separate: { label: 'Widen rings', title: 'The rings of tools, resources and MCP servers stand farther apart' },
      help: 'Arrow keys move the selection: Left and Right along a ring, Up and Down between rings. Page Up and ' +
        'Page Down step through everything, Home and End jump to the ends, Escape clears the selection, Enter opens ' +
        'the selected session’s slice into a fan, Ctrl+Enter opens the selected file or address. A drag turns ' +
        'the disc like a turntable; it never tilts. Shift with Left or Right turns it a little. The wheel, plus and ' +
        'minus lean you in over the near edge. F frames the whole disc, R goes back to the starting view. The list ' +
        'next to the scene holds the same items as text.'
    },
    camera: {
      start: { yaw: Math.PI / 6, pitch: .80 },     // 30°, so the first four slices stand round the front; steeper than the original's .53, so the agents near the hub part
      turn: 'free', tilt: 'locked',                // a turntable: all the way round, and never tilted
      drag: 'turn', altDrag: 'turn',               // every drag turns; there is no pan
      wheel: 'lean',                               // zooming in carries the view out over the near edge (layout.lean)
      zoom: [800, 14000],
      select: 'none'                               // selecting lights a slice and moves nothing
    },

    layout(input) {
      const { model, selected, isolated, separated, palette } = input, one = isolated != null;
      const s = separated ? 1.6 : 1, R = radii(s), fanAt = one ? phiC(isolated) : 0;
      const ringOf = n => (n.col < 0 ? 'rim' : BANDS.includes(n.floor) ? n.floor : 'agent');
      /** Where a node's dot is: its radius and angle, by its address alone. */
      function spot(n) {
        const ring = ringOf(n);
        if (one) return { r: R[ring], phi: fanAt + (n.slot - 4) * 15, ring };
        if (n.col < 0) return { r: R.rim, phi: n.slot < 8 ? 45 * DOCKORDER[n.slot] : 337.5, ring };
        return { r: R[ring] + (Math.floor(n.slot / 3) - 1) * ROW, phi: phiC(n.col) + (n.slot % 3 - 1) * 10, ring };
      }

      const places = new Map(), at = new Map(), drops = [], cols = new Set();
      for (const n of model.nodes.values()) {
        if (n.folded || (one && n.col !== isolated && n.col !== -1)) continue;
        const d = spot(n);
        d.col = n.col; d.slot = n.slot;
        at.set(n.id, d);
        if (n.col >= 0) cols.add(n.col);
        if (n.cls === 'resource') places.set(n.id, { at: P(d.r, d.phi, LIFT + input.heightOf(n.id) / 2), face: true });
        else if (n.cls === 'mcp') {
          // The lantern's ring stands square to the radius, its face outward; its ports lie on a ring that does not turn with the view.
          const a = d.phi * DEG;
          places.set(n.id, { at: P(d.r, d.phi, LIFT), up: [0, 1, 0], forward: [-Math.sin(a), 0, Math.cos(a)] });
        } else places.set(n.id, { at: P(d.r, d.phi, LIFT) });
        drops.push([P(d.r, d.phi, LIFT), P(d.r, d.phi, 0)]);
      }

      // The disc: band edges, the rim, the slice edges (or the fan's ribs), each occupied slice's cell arcs, the drop
      // lines, a dot under every place there could be, the ring names, the workspaces' names and the selection's light.
      const band = { agent: palette.cls.agent, tool: palette.cls.tool, resource: (palette.floor && palette.floor.resource) || palette.cls.resource };
      const rimColor = (palette.floor && palette.floor.mcp) || palette.cls.mcp;
      const scenery = [], dots = [];
      const span = (r, from, to) => [P(r, from, 0), ...arc(r, from, to)];
      if (!one) {
        for (const key of BANDS) scenery.push({ lines: [K.circle([0, 0, 0], R[key] - 93, 64), K.circle([0, 0, 0], R[key] + 93, 64)], color: band[key], alpha: .4, width: .7 });
        scenery.push({ lines: [K.circle([0, 0, 0], R.rim, 96)], color: rimColor, alpha: .4, width: .7 });
        const spokes = [];
        for (let i = 0; i < 12; i++) spokes.push([P(HUB, i * 30, 0), P(R.rim, i * 30, 0)]);
        scenery.push({ lines: spokes, color: E.decor(palette, 0), alpha: .38, width: .5 });
        for (const key of BANDS) {
          const cells = [];
          for (const col of cols) { const c = phiC(col); cells.push(span(R[key] - 31, c - 15, c + 15), span(R[key] + 31, c - 15, c + 15)); }
          if (cells.length) scenery.push({ lines: cells, color: band[key], alpha: .12, width: .6 });
        }
        for (const col of cols) for (let slot = 0; slot < 9; slot++) for (const key of BANDS) dots.push(P(R[key] + (Math.floor(slot / 3) - 1) * ROW, phiC(col) + (slot % 3 - 1) * 10, 0));
        for (let slot = 0; slot < 9; slot++) dots.push(P(R.rim, slot < 8 ? 45 * DOCKORDER[slot] : 337.5, 0));
      } else {
        const ribs = [];
        for (let slot = 0; slot < 9; slot++) ribs.push([P(HUB, fanAt + (slot - 4) * 15, 0), P(R.rim, fanAt + (slot - 4) * 15, 0)]);
        scenery.push({ lines: ribs, color: E.decor(palette, 0), alpha: .38, width: .5 });
        for (const key of BANDS) scenery.push({ lines: [span(R[key], fanAt - 60, fanAt + 60)], color: band[key], alpha: .4, width: .7 });
        scenery.push({ lines: [span(R.rim, fanAt - 60, fanAt + 60)], color: rimColor, alpha: .4, width: .7 });
        for (let slot = 0; slot < 9; slot++) for (const key of [...BANDS, 'rim']) dots.push(P(R[key], fanAt + (slot - 4) * 15, 0));
      }
      scenery.push({ lines: drops, color: palette.line, alpha: .45, width: .7 });
      scenery.push({ dots, color: palette.muted, alpha: .35, size: 1.5 });
      // The ring names: on the back spoke of the disc, and on the fan's first rib beside it.
      const names = one ? fanAt - 68 : RINGS;
      for (const [text, r] of [['AGENTS', R.agent], ['TOOLS / CAPABILITIES', R.tool], ['RESOURCES / CONTEXT', R.resource], ['MCP SERVERS / BOUNDARY', R.rim - 50]]) {
        scenery.push({ text, at: P(r, names, 0), color: E.decor(palette, 2), alpha: .45, size: 9, align: 'center' });
      }
      for (const g of E.groups(model).sessions) {
        if (!g.space || !cols.has(g.col)) continue;
        scenery.push({ label: g.space, kind: 'name', at: P(300, one ? fanAt : phiC(g.col), 0) });
      }

      // What selecting lights: the slice's (or the fan's) two edges and its stretch of rim, and the original's two rings
      // under the node and round its dot. A selected server lights the slices of the sessions that used it.
      const chosen = model.nodes.get(selected), mine = chosen && at.get(chosen.id);
      if (mine) {
        const edges = [], rings = [];
        const slice = c => { edges.push([P(HUB, c - 15, 0), P(R.rim, c - 15, 0)], [P(HUB, c + 15, 0), P(R.rim, c + 15, 0)], span(R.rim, c - 15, c + 15)); };
        if (one) edges.push([P(HUB, fanAt - 60, 0), P(R.rim, fanAt - 60, 0)], [P(HUB, fanAt + 60, 0), P(R.rim, fanAt + 60, 0)], span(R.rim, fanAt - 60, fanAt + 60));
        else if (chosen.col >= 0) slice(phiC(chosen.col));
        else if (chosen.usedBy) for (const key of chosen.usedBy) { const sn = model.sessions.get(key); if (sn && sn.col >= 0) slice(phiC(sn.col)); }
        rings.push(K.circle(P(mine.r, mine.phi, LIFT), 18, 24), K.circle(P(mine.r, mine.phi, 0), 32, 24));
        scenery.push({ lines: edges, color: palette.accent, alpha: .6, width: 1 });
        scenery.push({ lines: rings, color: palette.accent, alpha: .5, width: .7 });
      }

      // What is framed: the whole disc whatever stands on it, or the fan and the hub. Its round edge is fitted, not its box.
      const fit = [];
      if (!one) {
        for (let i = 0; i < 48; i++) for (const y of [0, TOP]) fit.push(P(R.rim + 31, i * 7.5, y));
      } else {
        fit.push([0, 0, 0], [0, TOP, 0]);
        for (let i = 0; i <= 16; i++) for (const y of [0, TOP]) fit.push(P(R.rim + 31, fanAt + i * 7.5 - 60, y));
      }
      const edge = R.rim + 31;
      const box = one ? K.box(fit, 0) : { min: [-edge, 0, -edge], max: [edge, TOP, edge] };
      const center = one ? P((R.rim + 31) / 2, fanAt, 48) : [0, 0, 0];

      /* A call is traced on the disc: down the caller's drop line, along its row to a lane between two columns of the
         patch, out along the lane, round the target's row, up into the target. An MCP call runs out to the rim and round
         it to the server's port. A clash arches through the air over the hub. */
      const lane = (A, B) => {
        if (one) return B.phi + 7.5 * sign(turnTo(B.phi, A.phi) || 1);
        const c = phiC(B.col), col = B.slot % 3;
        return c + 5 * (col === 0 ? -1 : col === 2 ? 1 : A.slot % 3 === 2 ? 1 : -1);
      };
      /** The lane of a session's node N toward or from a server at ψ: beside its slice's middle (its rib, in the fan), on the server's side. */
      const rimLane = (N, psi) => (one ? N.phi + 7.5 * sign(turnTo(N.phi, psi) || 1) : phiC(N.col) + 5 * sign(turnTo(phiC(N.col), psi)));
      function route(item, a, b) {
        if (item.kind === 'clash') {
          const c = Math.hypot(a.at[0] - b.at[0], a.at[2] - b.at[2]);
          return { points: K.archAlong(a.middle, b.middle, Math.max(116, .3 * c), [0, 1, 0], 14), weight: 1 };
        }
        const A = at.get(a.id), B = at.get(b.id);
        if (!A || !B) return null;
        const out = [a.middle.slice(), P(A.r, A.phi, 0)];
        if (B.ring === 'rim' && A.ring !== 'rim') {
          // To a server: out along the caller's lane to the rim, and round it to stop short of the server, then up to the port.
          const lam = rimLane(A, B.phi), delta = 40 / R.rim / DEG;
          out.push(...arc(A.r, A.phi, lam), P(B.r, lam, 0), ...arc(B.r, lam, B.phi + delta * sign(turnTo(B.phi, lam))));
          out.push((b.port || b.middle).slice());
          return out;
        }
        const lam = A.ring === 'rim' ? rimLane(B, A.phi) : lane(A, B);
        out.push(...arc(A.r, A.phi, lam), P(B.r, lam, 0), ...arc(B.r, lam, B.phi), b.middle.slice());
        return out;
      }

      return {
        places, scenery, box, fit, center, route,
        anchors: { hub: [0, 0, 0] },                   // the backdrop's three rings
        lean: one ? 0 : R.resource,                    // leaned all the way in, the view stands over the near resource ring
        view: one ? { yaw: Math.PI - fanAt * DEG, pitch: .53, target: center } : { target: [0, 0, 0] }
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
