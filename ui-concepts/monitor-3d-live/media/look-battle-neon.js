/* Wyarden 3D monitor: the "Battle neon" look. Battle Royale's neon (F105): near-black, four neons with a glow, a poster face.
 *
 * Adapted from the Entomatical repository (GPL v3, the same owner), media/board.css as it stood in this repository at
 * commit 0a8c20c (git show 0a8c20c:media/board.css): lines 23 to 31 (the four neons, the poster face, the light-theme
 * shades) and lines 297 to 348 (the neon cards, the button and the popup).
 * The meshes are the plain wireframes of look-nexus.js, which adapts them from Entridir (GPL v3), commit 63197c31,
 * nexus-3d/ui-concepts/nexus-lattice-29d4d1/scene.js.
 *
 * Taken as they are: the near-black #0b0b14 (the button and the popup); the four neons, one for each provider (line 25),
 * so agents and subagents take them as a battle card's 4 px top edge does; the poster face (line 26) in capitals; the
 * popup's colours for the page: neon orange text and borders, electric blue for its quieter text and its No button, the
 * title in orange with the button's blue text-shadow, 3 px corners; a glow under every edge (the cards' box-shadow).
 * Changed: a flat page gives no shapes, so the shapes are NEXUS's wireframes, drawn thick (the cards' 2 to 4 px neon
 * borders). The other classes take the popup's colours, but not a neon itself, so that a provider's colour stays its own:
 * a tool the popup's lighter orange (the danger button's hover, #ff8a33, line 336), a resource the darker blue of the Codex neon's
 * light-theme shade (#0069a8, line 31), an MCP server the red the popup's border falls back to (#f14c4c). The battle
 * look had no state colours: the marks take the board's status colours (lines 17 to 21, the dark fall-backs) and, for
 * idle and unclear, a pale grey of this look's own. The backdrop is the popup's border redrawn round the arena's box, flat
 * under it: a 3 px orange line with its orange and blue glow (the box-shadow of lines 330 to 331), standing still.
 * Not possible here: the slant. A caption in the scene is drawn in the look's font family only, so it is heavy capitals
 * but upright; the title above the scene is slanted.
 * For now: the page's running text starts the face's list at its second font (see TEXT below), because with Impact the
 * scene changes size at 560 x 600. The title, the panels' headings and the captions keep Impact.
 *
 * Its space, "Camps" (look.space, below; LOOKS.md "Spaces"), says where each node stands: an arena seen from above, one
 * corner for each provider of the model's AGENT_KINDS, its sessions in a wedge of berths by arrival, each a formation of
 * ranks facing the middle (agent, then subagents, tools, resources; a node's file in its rank is its slot), the MCP
 * servers in a pit at the middle, and a ring of ropes whose corner posts are as tall as their providers' calls.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const M = typeof module !== 'undefined' && module.exports ? require('./model.js') : root.MonitorModel;
  const S = E.shapes;

  // Gemini CLI's neon, an aqua, is this look's own: the board had four.
  const NEON = { claude: '#ff6a00', codex: '#00b3ff', grok: '#39ff14', antigravity: '#ff2bd6', gemini: '#00ffd5' };
  const FACE = "Impact, Haettenschweiler, 'Arial Narrow Bold', 'DejaVu Sans Condensed', sans-serif";
  // The page's running text: the same list from its second font. Impact there sets the status line under the scene on
  // one line where every other look takes two, so the scene grows at 560 x 600 and the looks test's size check fails.
  // A finishing pass is to give the page its first font back once that check allows it (card 5a6363).
  const TEXT = "Haettenschweiler, 'Arial Narrow Bold', 'DejaVu Sans Condensed', sans-serif";

  const look = {
    id: 'battle-neon',
    name: 'Arena',
    themeName: 'Battle neon',                // its palette, as a theme any look can wear (themes.js)
    themes: ['circuit-city', 'control-room'], // with its own, the three themes it offers first
    theme: 'dark',
    // One neon for each provider. Not the classes rule: a tool's lighter orange cannot be told from Claude's neon at a glance.
    claims: { providers: true },
    font: FACE,
    lineWidth: 2.4,
    glow: true,
    captionSize: 12,
    caption: text => text.toUpperCase(),
    palette: {
      bg: '#0b0b14', panel: '#0b0b14', line: NEON.claude, ink: NEON.claude, caption: NEON.claude, muted: NEON.codex, accent: NEON.codex,
      // agent and subagent are only for a provider the look does not know: every agent and subagent takes its neon.
      cls: { agent: NEON.claude, subagent: NEON.codex, tool: '#ff8a33', resource: '#0069a8', mcp: '#f14c4c' },
      provider: Object.assign({}, NEON),
      // The floor agents stand on: the popup's quieter blue would be Codex's, so the pale grey of the idle marks.
      floor: { agent: '#c8c8d8' },
      state: { needs: '#d18616', failed: '#f14c4c', working: '#3794ff', unclear: '#c8c8d8', idle: '#c8c8d8', done: '#89d185' },
      clash: '#f14c4c',
      fill: .12, solid: .9, floorFill: .03, floorLine: .6, post: .5, captionBack: 0, captionHalo: .85
    },
    page: {
      ui: TEXT, headFont: FACE, titleFont: FACE, titleStyle: 'italic', titleWeight: '900', titleSize: '20px',
      titleSpacing: '0.04em', titleCase: 'uppercase', titleColor: NEON.claude, titleShadow: '0 0 6px rgba(0, 179, 255, 0.8)',
      labelSpacing: '0.04em', labelCase: 'uppercase', radius: '3px'
    },
    /** The popup's border round the scene's box (the arena's, or the floors' in the backdrop test), flat under it: its glow
        (orange 14 px, blue 28 px) and its 3 px orange line. It reads scene.bounds only; scene.anchors is not needed. The
        orange is the palette's line and the blue its accent, read from the look it is called on, so a theme recolours it. */
    backdrop(scene) {
      const { min, max } = scene.bounds, pad = 60, y = min[1] - 6, pal = this.palette;
      const x0 = min[0] - pad, x1 = max[0] + pad, z0 = min[2] - pad, z1 = max[2] + pad;
      const frame = [[[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], [x0, y, z0]]];
      return [
        { lines: frame, color: pal.accent, alpha: .14, width: 6 },
        { lines: frame, color: pal.line, alpha: .3, width: 5 },
        { lines: frame, color: pal.line, alpha: .95, width: 2.2 }
      ];
    },
    /** NEXUS's silhouettes: twenty-sided, small twelve-sided, cube, hexagon, flat sheet, three rings, flat triangle, pile. */
    mesh(key) {
      switch (key) {
        case 'agent': return S.icosahedron(23);
        case 'subagent': return S.dodecahedron(12);
        case 'tool': return S.box(24, 24, 24);
        case 'mcp': return S.merge(S.prism(6, 19, 14), S.ring(9, 6, 'xz', 14));
        case 'resource.file': return S.merge(S.box(24, 3, 30), S.path([[-7, 3, -8], [7, 3, -8]]), S.path([[-7, 3, -2], [7, 3, -2]]), S.path([[-7, 3, 4], [3, 3, 4]]));
        case 'resource.url': return S.merge(S.ring(11, 14, 'xy', 11), S.ring(11, 14, 'zy', 11), S.ring(11, 14, 'xz', 11));
        case 'resource.context': return S.merge(S.prism(3, 15, 4, 0, -Math.PI / 2), S.ring(6, 3, 'xz', 4));
        case 'stack': return S.merge(S.box(24, 2, 18), S.box(24, 2, 18, 5), S.box(24, 2, 18, 10), S.box(24, 2, 18, 15));
      }
      throw new Error('Battle neon look: no mesh for "' + key + '"');
    }
  };

  /* ---------- the space: Camps, an arena seen from above ----------
     One corner for each entry of M.AGENT_KINDS, spread evenly from 225 degrees (claude, codex, grok, antigravity, gemini:
     225, 297, 9, 81 and 153), so a corner never moves whether its provider is present or not. A provider's sessions take the berths of its wedge in the
     order they arrived among its sessions (model.sessions keeps insertion order); a session that leaves lets the later ones
     of its camp move up one berth, in one frame. Each session is a formation facing the middle: its agent in front, then
     staggered ranks of subagents, tools and resources, a node's file in its rank its slot (slot 8, the "+N" pile, at the
     right-hand end). The MCP servers stand in the pit at the middle. A place is worked out from the model and from Solo
     and Fall back only: no clock, no chance, nothing kept between two asks. */
  const K = E.spaceKit, TAU = Math.PI * 2, DEG = Math.PI / 180, DOCK = -1, STACK = 8;
  const LINE = 450, RING = 110, PIT = 160, STALE = 190;
  const BERTH = [[0, 0], [1, -264], [1, 264], [2, 0], [2, -528], [2, 528],               // (line, lateral) of berth 0..11
                 [3, -264], [3, 264], [3, -792], [3, 792], [4, -528], [4, 528]];
  const RANK = { agent: 1, tool: 2, resource: 3 };            // a non-agent node's floor: its rank behind the agent
  const notches = C => Math.min(9, Math.floor(Math.log2(1 + C)));
  const postHeight = C => Math.min(528, 96 + 48 * Math.log2(1 + C));
  /** A quadratic arch from a to b whose control point stands `lift` over the higher end: steps + 1 points. */
  const arch = (a, b, lift, steps) => {
    const m = [(a[0] + b[0]) / 2, Math.max(a[1], b[1]) + lift, (a[2] + b[2]) / 2], out = [];
    for (let i = 0; i <= steps; i++) { const t = i / steps; out.push([0, 1, 2].map(k => (1 - t) * (1 - t) * a[k] + 2 * (1 - t) * t * m[k] + t * t * b[k])); }
    return out;
  };
  const across = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
  const shotOf = (a, b) => arch(a, b, Math.max(46, .15 * across(a, b)), 14);           // a call into the pit, or out of it
  const clashOf = (a, b) => arch(a, b, Math.min(.6 * across(a, b), 720), 20);          // two sessions wrote one file

  look.space = {
    id: 'arena',
    words: {
      isolate: { label: 'Solo', title: 'The selected session alone in its corner, with the MCP servers in the pit' },
      separate: { label: 'Fall back', title: 'Every camp moves farther out from the ring, so the shots and arcs have room' },
      help: 'Arrow keys move the selection: Left and Right along one class across the sessions, Up and Down through a ' +
        'session’s classes. Page Up and Page Down step through everything, Home and End jump to the ends, Escape clears ' +
        'the selection, Enter shows the selected session alone, Ctrl+Enter opens the selected file or address. Selecting ' +
        'takes you to the corner behind that session’s agent. Plus and minus zoom, Shift with an arrow turns or tilts. ' +
        'F frames everything, R resets the view. The list next to ' +
        'the scene holds the same items as text.'
    },
    camera: {
      start: { yaw: 0, pitch: .75 },
      turn: 'free', tilt: [.35, 1.35],
      drag: 'turn', altDrag: 'pan', wheel: 'zoom', zoom: [400, 9000],
      flat: false, select: 'focus'
    },

    layout(input) {
      const { model, selected, isolated, separated, palette: pal, heightOf } = input;
      // A provider's post in its provider's colour; a theme with no provider colours gives every post the agents' colour.
      const neonOf = p => (pal.provider && pal.provider[KINDS[p]]) || pal.cls.agent;
      const KINDS = M.AGENT_KINDS, N = KINDS.length, R = separated ? 640 : 400, POST_R = R - 70;
      const U = [], Sd = [], O = [0, 0, 0];
      for (let p = 0; p < N; p++) {                                            // out toward the corner, and its right hand
        const f = 5 * Math.PI / 4 + p * TAU / N;
        U.push([Math.cos(f), 0, Math.sin(f)]); Sd.push([-Math.sin(f), 0, Math.cos(f)]);
      }
      const on = (p, from, b, l, y = 0) => [from[0] + b * U[p][0] + l * Sd[p][0], y, from[2] + b * U[p][2] + l * Sd[p][2]];

      // 1. Camps. A berth is the session's rank among its provider's sessions in model.sessions order, counted over every
      //    present session whatever Solo shows, so Solo moves no one. C[p] is the provider's calls, the whole camp's.
      const camps = new Map(), used = new Array(N).fill(0), C = new Array(N).fill(0);
      for (const s of model.sessions.values()) {
        const p = KINDS.indexOf(s.kind);
        if (p < 0 || used[p] >= BERTH.length) continue;
        const [L, q] = BERTH[used[p]++], agent = model.nodes.get(s.agentId);
        if (agent && Number.isFinite(agent.calls)) C[p] += agent.calls;
        camps.set(s.key, { s, p, q, A: on(p, O, R + LINE * L, q), agent });
      }
      const campOf = col => (col === DOCK ? null : camps.get(model.columns[col]) || null);   // a pile has no owner
      const shown = col => isolated == null || col === isolated || col === DOCK;

      // 2. Places. Everything stands up +y on the one floor.
      const places = new Map();
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n.col)) continue;
        let at;
        if (n.col === DOCK) {                                                  // the pit
          const t = (22.5 + 45 * n.slot) * DEG;
          at = n.slot === STACK ? [0, 0, 0] : [RING * Math.cos(t), 0, RING * Math.sin(t)];
        } else {
          const c = campOf(n.col), j = RANK[n.floor] || 1;
          if (!c) { const t = (15 + 30 * n.col) * DEG; at = [STALE * Math.cos(t), 30 * (j - 1), STALE * Math.sin(t)]; }   // a pile whose session has gone
          else if (n.cls === 'agent') at = c.A;
          else at = on(c.p, c.A, 80 + 104 * (j - 1) + 48 * (n.slot % 2), (n.slot - 4) * (34 + 6 * j));
        }
        places.set(n.id, { at });
      }

      // 3. Scenery, in drawing order: ring floor, ropes, posts, pit, formation marks, rank lines, empty corners, the
      //    clash's glow, then the texts. The popup's frame stays the backdrop.
      const iso = isolated == null ? null : campOf(isolated);
      const posts = [];
      for (let p = 0; p < N; p++) if (isolated == null || (iso && iso.p === p)) posts.push(p);
      const postAt = p => [POST_R * U[p][0], 0, POST_R * U[p][2]];
      const ring = [], ropes = [];
      for (let p = 0; p < N; p++) {
        const a = postAt(p), b = postAt((p + 1) % N); ring.push(a);
        for (const y of [24, 48, 72]) ropes.push([[a[0], y, a[2]], [b[0], y, b[2]]]);
      }
      ring.push(ring[0]);
      const scenery = [
        { lines: [ring], color: pal.line, alpha: pal.floorLine, width: 1 },
        { lines: ropes, color: pal.line, alpha: pal.post, width: 1 }
      ];
      for (const p of posts) {                                                 // a 40 x 40 post, notches 48 x 48 at each doubling
        const c = postAt(p), h = postHeight(C[p]), neon = neonOf(p);
        const sq = (half, y) => [[c[0] - half, y, c[2] - half], [c[0] + half, y, c[2] - half], [c[0] + half, y, c[2] + half], [c[0] - half, y, c[2] + half], [c[0] - half, y, c[2] - half]];
        const lines = [sq(20, 0), sq(20, h)];
        for (const [dx, dz] of [[-20, -20], [20, -20], [20, 20], [-20, 20]]) lines.push([[c[0] + dx, 0, c[2] + dz], [c[0] + dx, h, c[2] + dz]]);
        for (let k = 1; k <= notches(C[p]); k++) lines.push(sq(24, 96 + 48 * k));
        scenery.push({ lines, color: neon, alpha: .16, width: 6 },             // the glow: a wider, fainter line under it
                     { lines, color: neon, alpha: .95, width: 2.4 });
      }
      scenery.push({ lines: [K.circle(O, PIT, 48)], color: pal.line, alpha: .45, width: 1 });   // no state's colour: the ring's
      const marks = new Map(), rankLines = [];
      for (const c of camps.values()) {
        if (!shown(c.s.col)) continue;
        const tr = [[50, -180], [50, 180], [380, 250], [380, -250], [50, -180]].map(([b, l]) => on(c.p, c.A, b, l));
        if (!marks.has(c.p)) marks.set(c.p, []);
        marks.get(c.p).push(tr);
        for (let j = 1; j <= 3; j++) {
          const zig = [];
          for (let s = 0; s <= STACK; s++) zig.push(on(c.p, c.A, 80 + 104 * (j - 1) + 48 * (s % 2), (s - 4) * (34 + 6 * j)));
          rankLines.push(zig);
        }
      }
      for (const [p, lines] of marks) scenery.push({ lines, color: neonOf(p), alpha: .35, width: 1 });
      if (rankLines.length) scenery.push({ lines: rankLines, color: pal.muted, alpha: .18, width: .8 });   // no state's colour: the quieter blue
      if (isolated == null) for (let p = 0; p < N; p++)
        if (!used[p]) scenery.push({ dots: [on(p, O, R, 0)], color: neonOf(p), alpha: .5, size: 3 });
      const middle = id => { const a = places.get(id).at; return [a[0], a[1] + heightOf(id) / 2, a[2]]; };
      const glow = [];
      for (const arc of model.arcs.values()) {
        const a = model.visibleId(arc.a), b = model.visibleId(arc.b);
        if (a && b && a !== b && places.has(a) && places.has(b)) glow.push(clashOf(middle(a), middle(b)));
      }
      if (glow.length) scenery.push({ lines: glow, color: pal.clash, alpha: .16, width: 6 });
      for (const p of posts) {
        const c = postAt(p);
        scenery.push({ text: KINDS[p].toUpperCase() + ' ' + C[p], at: [c[0], postHeight(C[p]) + 14, c[2]],
          color: neonOf(p), alpha: .95, size: 12, align: 'center' });
      }
      scenery.push({ text: 'MCP SERVERS', at: [0, 0, -178], color: pal.cls.mcp, size: 10, align: 'center' });
      for (const c of camps.values()) {                                        // the workspace's name behind each fan
        const name = c.agent && typeof c.agent.space === 'string' ? c.agent.space.trim() : '';
        if (name && shown(c.s.col)) scenery.push({ label: name, kind: 'name', at: on(c.p, c.A, 395, -160), end: on(c.p, c.A, 395, 160) });
      }

      // 4. The box: nodes +-31 in x and z, the shown posts +-24, empty corners' first berths, the pit +-138; y from 0 to
      //    the higher of 380 (the highest clash arc) and the tallest shown post + 24.
      const min = [Infinity, 0, Infinity], max = [-Infinity, 380, -Infinity];
      const add = (q, pad) => { min[0] = Math.min(min[0], q[0] - pad); max[0] = Math.max(max[0], q[0] + pad); min[2] = Math.min(min[2], q[2] - pad); max[2] = Math.max(max[2], q[2] + pad); };
      for (const pl of places.values()) add(pl.at, 31);
      for (const p of posts) { add(postAt(p), 24); max[1] = Math.max(max[1], postHeight(C[p]) + 24); }
      if (isolated == null) for (let p = 0; p < N; p++) if (!used[p]) add(on(p, O, R, 0), 0);
      add(O, 138);

      // 5. Selecting anything of a session stands the view in its corner: over its agent's outer shoulder, looking at the
      //    middle of the arena. Nothing for an MCP server, the dock's pile, a pile whose session has gone, or no selection.
      let focus;
      const sel = selected ? model.nodes.get(selected) : null, own = sel ? campOf(sel.col) : null;
      if (own) {
        const a = own.A, r = Math.hypot(a[0], a[2]), e = [a[0] / r, a[2] / r], et = [-e[1], e[0]];
        const al = (own.q < 0 ? -1 : 1) * 25 * DEG;
        const ex = a[0] + 1100 * (Math.cos(al) * e[0] + Math.sin(al) * et[0]);
        const ez = a[2] + 1100 * (Math.cos(al) * e[1] + Math.sin(al) * et[1]);
        focus = { target: [0, 0, 0], yaw: Math.atan2(-ex, -ez), pitch: .41, distance: Math.hypot(ex, ez) / Math.cos(.41) };
      }

      return {
        places, box: { min, max }, scenery, focus,
        route(item, a, b) {
          if (item.kind === 'clash') return { points: clashOf(a.middle, b.middle), weight: 3.2 / 1.2 };   // the heaviest line
          if (item.kind === 'mcp') return shotOf(a.middle, b.port || b.middle);                         // a shot into the pit
          if (item.kind === 'touch' && a.node.col === DOCK) return shotOf(a.middle, b.middle);          // out of the pit
          return [a.middle, b.middle];                                         // inside one formation: straight
        }
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
