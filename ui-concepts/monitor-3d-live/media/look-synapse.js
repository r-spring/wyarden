/* Wyarden 3D monitor: the "Synapse" look. 04 Synapse as the original drew it: dark plum, pink ringed beads
 * and mint pointed diamonds, thin curved nerve strands, an italic serif title and pill-shaped buttons.
 *
 * Adapted from Entridir (the Entridir repository, GPL v3), commit 63197c31,
 * nexus-3d/ui-concepts/nexus-worlds-29d4d1/modes-glass-synapse.js (palette line 161, the bead line 136,
 * the nerve strand line 141, environment lines 198-227, shapes lines 228-237), world.js (line 16: which type
 * takes which of the two colours) and worlds.css (lines 1, 2 and 10: the page's lettering and panels).
 * Changed:
 * - Nothing moves. The strands no longer breathe: the original's wave is taken at time 0 and kept. The original
 *   also breathed active nodes (line 193) and its renderer pulsed a ring under them and ran dots along active
 *   calls; none of that is carried over.
 * - The strands run to the real nodes: the look carries a space (below, "the space: a nerve tree"), so each
 *   session is a nerve cell, its agent the body, and its things beads on three branches. The original grew
 *   its strands to each provider's agent, task and worktree. The still backdrop this look had while it stood
 *   on the floors (a trunk to "one shared outcome", a limb to each column, roots) is gone with the floors.
 * - The original coloured a blocked node and its strands in its alert colour. Here a state is only the
 *   mark beside the shape and the word in the caption; the classes keep the two colours.
 * - The original had no MCP server, URL, file or folded pile: an MCP server takes the original account's
 *   loop with a bead in it, a file and a URL the original worktree's mint diamond, a context the
 *   original's context bead, a pile three small beads.
 * - The title is 20 px, the most the bar holds (49 px in the original).
 * Kept since the contract's second round: the viewport's glow, lighter a little left of the middle
 * (palette.ground), and each node's label in its own colour (palette.captionNode).
 *
 * A look is palette, meshes and caption style, and this one carries a space: its own rule for where a node
 * stands, what is drawn between the nodes and how a call's line runs. See LOOKS.md, "Spaces".
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;
  const TAU = Math.PI * 2;

  // The original's palette (modes-glass-synapse.js line 161).
  const O = { bg: '#100817', panel: '#1c1026', text: '#eddbf4', muted: '#a087b3', primary: '#e59be3', secondary: '#8be0cf', alert: '#ff8b9d' };
  // The strands' colours (lines 201, 207, 222, 224-226). They are the palette's decor (the trunk last), and the space reads
  // them from the palette it is handed, so a theme recolours the tree too. The trunk is not read from a state's colour:
  // in another theme that would paint the tree in the colour of "done".
  const TRUNK = '#a78cc8', PINK = '#d7a4eb', ROOT = '#97b6ca', RING = '#a88dcc', LOW = '#9f81b3';

  /** The original's bead (line 136): a pointed top, a shorter point below, eight corners round its waist; set down on y. */
  function bead(radius, elongation, y) {
    const base = (y || 0) + radius * .9 * elongation;
    const vertices = [[0, base + radius * 1.5 * elongation, 0], [0, base - radius * .9 * elongation, 0]], lines = [];
    for (let i = 0; i < 8; i++) {
      const a = i / 8 * TAU;
      vertices.push([Math.cos(a) * radius, base + Math.sin(a * 2) * radius * .13, Math.sin(a) * radius]);
      lines.push([0, i + 2], [1, i + 2], [i + 2, 2 + (i + 1) % 8]);
    }
    return { vertices, lines };
  }
  /** The original's nerve (line 141): a Catmull-Rom strand through the knots, with its wave taken at time 0. One polyline. */
  function nerve(points, phase, steps) {
    const out = [], n = steps || 5;
    for (let segment = 0; segment < points.length - 1; segment++) {
      const a = points[Math.max(0, segment - 1)], b = points[segment], c = points[segment + 1], d = points[Math.min(points.length - 1, segment + 2)];
      for (let step = segment ? 1 : 0; step <= n; step++) {
        const t = step / n, t2 = t * t, t3 = t2 * t;
        const p = b.map((v, i) => .5 * ((2 * v) + (-a[i] + c[i]) * t + (2 * a[i] - 5 * v + 4 * c[i] - d[i]) * t2 + (-a[i] + 3 * v - 3 * c[i] + d[i]) * t3));
        const wave = Math.sin((segment + t) * 4 + phase) * 3;
        out.push([p[0] + wave * Math.cos(phase), p[1], p[2] + wave * Math.sin(phase)]);
      }
    }
    return out;
  }

  const look = {
    id: 'synapse',
    name: 'Synapse',
    themeName: 'Synapse',                // its palette, as a theme any look can wear (themes.js)
    themes: ['orbital', 'glasshouse'], // with its own, the three themes it offers first
    theme: 'dark',
    // Two colours for five classes, as in the original: it claims neither rule.
    claims: {},
    // The original page and its scene's labels are Consolas (worlds.css line 2; engine.js), labels in capitals.
    font: "Consolas, 'Liberation Mono', monospace",
    lineWidth: 1,
    glow: true,
    caption: text => text.toUpperCase(),
    palette: {
      bg: O.bg, panel: O.panel,
      line: '#332039',                    // worlds.css line 10: the borders of the inspector and the transport
      ink: O.text, caption: O.text, muted: O.muted, accent: O.primary,
      // world.js line 16: agent, tool, account and workspace in the first colour (pink); subagent, task, worktree and
      // context in the second (mint). An MCP server takes the account's loop and its pink; a resource the mint.
      cls: { agent: O.primary, subagent: O.secondary, tool: O.primary, mcp: O.primary, resource: O.secondary },
      // The original had no floors, and the space draws none. These colour the floors only if the space is refused.
      floor: { agent: TRUNK, mcp: TRUNK, tool: TRUNK, resource: TRUNK },
      // The marks. "Failed" and a clash take the original's alert; "needs you" the original NEXUS check amber
      // (engine.js line 4, #ffd48a); "done" the trunk's violet, quieter than idle's muted.
      state: { needs: '#ffd48a', failed: O.alert, working: O.text, unclear: O.muted, idle: O.muted, done: TRUNK },
      clash: O.alert,
      // worlds.css line 10, .synapse .viewport: radial-gradient(ellipse at 45% 50%, #2f103b, #100817 75%).
      ground: { shape: 'round', at: [.45, .5], stops: [[0, '#2f103b'], [.75, O.bg]] },
      // The original's engine.js line 75: a node's label is in the node's own colour (the selected one in the text colour).
      captionNode: true,
      // The tree's own colours, most used first: the tools' strands, the roots' blue strands, the vesicles and the gap's
      // words, and the gap's membranes. The subagents' strands are the subagent's mint, the axons the trunk's ("done").
      decor: [PINK, ROOT, LOW, RING, TRUNK],
      // Wireframe beads with a soft glow; the original's labels stood on a shadow of the ground: a halo.
      fill: .08, solid: .85, floorFill: 0, floorLine: .22, post: .16, captionBack: 0, captionHalo: .8
    },
    // worlds.css: the page is Consolas (line 2, body), the title italic Georgia in #f1c9ee (line 10, 49px), the
    // buttons and the list rows pills (line 10: radius 20px and 30px), the panels plum (line 10, #180d20).
    page: {
      ui: "Consolas, 'Liberation Mono', monospace",
      titleFont: "Georgia, 'Times New Roman', serif", titleStyle: 'italic', titleWeight: '400', titleSize: '20px',
      titleSpacing: '0px', titleCase: 'none', titleColor: '#f1c9ee',
      // The inspector's heading: .synapse .node-title, italic 26px Georgia (a heading here takes the family, not the
      // slant). The small labels: .panel-label, the page's --mono.
      headFont: "Georgia, 'Times New Roman', serif", labelFont: "Consolas, 'Liberation Mono', monospace",
      labelSpacing: '1px', labelCase: 'uppercase', radius: '14px'
    },
    /** The original's shapes (lines 231-237), set down on the floor: a ringed bead, a small bead, a root, a loop, a diamond. */
    mesh(key) {
      switch (key) {
        case 'agent': return S.merge(bead(18, .85), S.ring(24, 16, 'xz', 18 * .9 * .85));
        case 'subagent': return bead(10, 1.25);
        // The root-shaped glyph (line 235): a stem and three roots. Strokes only: its hull would be a blob.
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

  /* ---------- the space: a nerve tree ----------
   * Each session is a nerve cell. Its agent is the cell body. Three branches grow from the body at fixed angles:
   * the subagents' leans toward the viewer, the tools' points straight away from the gap, the resources' leans away
   * from the viewer. A branch carries its things as beads on four knots, a pair of opposite twigs at each knot, each
   * pair turned a quarter from the last; the "+N" pile is the branch's growing tip. The cells stand in two banks
   * across a flat gap (the synaptic cleft): even columns above it, odd columns hanging below it, a pair every PX
   * along x. Each cell sends an axon to the gap. The MCP servers are shared, so they sit at fixed points along the
   * middle of the gap.
   *
   * A place is worked out from a node's address (column, floor, slot) and from Separate alone: nothing moves when
   * work arrives. A new thing grows a new twig; the strands, the knots and the gap's length follow the data.
   */
  const PX = 300, YB = 120, YC = 45;         // a pair of cells every PX; a body YB from the gap's middle; a membrane YC from it
  const R0 = 84, DK = 60, W = 44;            // the first knot's distance from the body; knot to knot; a twig's length
  const RTIP = R0 + 4 * DK;                  // the tip, where a branch's pile stands
  const XD0 = 60, XDP = 80;                  // the first server's x in the gap, and server to server
  const LONG = 1.6;                          // "Long branches": every knot and tip this much farther from its body
  const BRANCHES = ['S', 'T', 'R'];
  const LEAN = { S: -Math.PI / 3, T: 0, R: Math.PI / 3 };      // a branch's lean from "straight away from the gap"
  const PHASE = { S: .7, T: 2.1, R: 3.5 };                     // each branch's own still wave
  const BRANCH = { agent: 'S', tool: 'T', resource: 'R' };     // by floor: subagents and their pile are on the agents' floor
  const NAMED = { S: 'SUBAGENTS', T: 'TOOLS', R: 'RESOURCES' };
  // Half of each mesh's height at rest, from the look's own meshes: a bead is hung by its middle. Not the height the
  // engine tells (heightOf), which grows with a resource's use: its foot would then move on every touch.
  const HALF = {};
  for (const key of ['agent', 'subagent', 'tool', 'mcp', 'resource.file', 'resource.url', 'resource.context', 'stack'])
    HALF[key] = Math.max(...look.mesh(key).vertices.map(v => v[1])) / 2;
  const halfOf = n => HALF[n.cls === 'stack' ? 'stack' : n.cls === 'resource' ? 'resource.' + n.kind : n.cls] || 15;
  const along = (p, d, by) => [p[0] + d[0] * by, p[1] + d[1] * by, p[2] + d[2] * by];
  /** A curve of 15 points from a to b, pulled toward `control`. */
  const curve = (a, b, control) => {
    const out = [];
    for (let i = 0; i <= 14; i++) { const t = i / 14; out.push([0, 1, 2].map(k => (1 - t) * (1 - t) * a[k] + 2 * (1 - t) * t * control[k] + t * t * b[k])); }
    return out;
  };

  look.space = {
    id: 'nerve',
    // The words on the page: the two view buttons' names and titles, and the scene's help.
    words: {
      isolate: { label: 'One cell', title: 'The selected session\'s cell alone, turned toward you, with the MCP servers in the gap' },
      separate: { label: 'Long branches', title: 'Every branch grows longer, so the beads on it stand farther apart' },
      help: 'Arrow keys move the selection: Left and Right along one kind of thing, cell after cell, Up and Down ' +
        'through a cell\'s agent, the MCP servers, its tools and its files. Page Up and Page Down step through ' +
        'everything, Home and End jump to the ends, Escape clears the selection, Enter shows the selected cell alone, ' +
        'Ctrl+Enter opens the selected file or address. A drag slides along the gap and tilts, Shift- or right-drag ' +
        'turns round the cells, Shift with Left or Right slides, plus and minus zoom, F frames everything, R goes ' +
        'back to the start. The list next to the scene holds the same items as text.'
    },
    // The camera's words. At the starting turn no two beads of a cell fall on one point of the screen. A drag slides
    // along the gap (layout.axis) and tilts, Shift- or right-drag turns round the cells, the wheel zooms, and
    // selecting lights a path and never moves the view.
    camera: {
      start: { yaw: -0.45, pitch: 0.10 },
      turn: 'free', tilt: [-1.0, 1.0], drag: 'slide', altDrag: 'turn', wheel: 'zoom', zoom: [260, 14000], select: 'none'
    },

    layout(input) {
      const { model, selected, isolated, separated, palette: pal } = input, grow = separated ? LONG : 1;
      const STRAND = { S: pal.cls.subagent, T: E.decor(pal, 0), R: E.decor(pal, 1) };      // in its own theme the roots keep the original's root blue
      const places = new Map(), mids = new Map(), paths = new Map(), cells = new Map(), servers = [];
      const shown = n => isolated == null || n.col === isolated || n.col === -1;
      const cellOf = col => {
        let cell = cells.get(col);
        if (!cell) {
          // beta: +1 above the gap, -1 hanging below it. A column with no session can still hold a pile left behind.
          const beta = col % 2 ? -1 : 1, X = PX * Math.floor(col / 2);
          cell = { col, beta, X, B: [X, beta * YB, 0], Tc: [X, beta * YC, 0], used: model.columns[col] != null, agent: null, ids: [], branch: {}, axon: null };
          for (const br of BRANCHES) cell.branch[br] = { d: [0, beta * Math.cos(LEAN[br]), Math.sin(LEAN[br])], p: [0, -beta * Math.sin(LEAN[br]), Math.cos(LEAN[br])], top: -1, pile: '', beads: [], axis: null, stub: null };
          cells.set(col, cell);
        }
        return cell;
      };
      const axonOf = cell => cell.axon || (cell.axon = nerve([cell.B, cell.Tc], (cell.col * 1.37 + 4.9) % TAU, 6));

      // Where each standing, shown node hangs: M is its middle. A lower cell's shapes hang (a half turn about x), so the
      // two banks read as a tree and its reflection, and a resource that grows grows away from the gap on both sides.
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n)) continue;
        let M, side = 0, hangs = false;
        if (n.col < 0) { M = [XD0 + XDP * n.slot, 0, 0]; servers.push({ n, M }); }
        else {
          const cell = cellOf(n.col), b = cell.branch[BRANCH[n.floor] || 'T'];
          hangs = cell.beta < 0; cell.ids.push(n.id);
          if (n.cls === 'agent') { M = cell.B; cell.agent = n; }
          else if (n.cls === 'stack' || n.slot > 7) { M = along(cell.B, b.d, grow * RTIP); b.pile = n.id; }
          else {
            // Knots 0 and 2 carry their pair left and right, knots 1 and 3 fore and aft in the branch's own plane.
            const j = Math.floor(n.slot / 2), e = n.slot % 2 ? 1 : -1, knot = along(cell.B, b.d, grow * (R0 + DK * j));
            M = j % 2 ? along(knot, b.p, W * e) : [knot[0] + W * e, knot[1], knot[2]];
            if (j % 2 === 0) side = e;
            b.top = Math.max(b.top, j); b.beads.push({ id: n.id, j, M });
          }
        }
        mids.set(n.id, M); paths.set(n.id, [M]);
        const h = halfOf(n);
        places.set(n.id, hangs ? { at: [M[0], M[1] + h, M[2]], up: [0, -1, 0], forward: [0, 0, -1], side } : { at: [M[0], M[1] - h, M[2]], side });
      }

      // The strands. A branch's axis runs from the body through its knots to the farthest one in use, or on to the tip
      // when its pile stands; knot j is point 4 (j + 1) of it. A path is the strand as drawn, from the body to the bead.
      for (const cell of cells.values()) for (const br of BRANCHES) {
        const b = cell.branch[br], phase = (cell.col * 1.37 + PHASE[br]) % TAU, last = b.pile ? 3 : b.top;
        if (last < 0) { if (cell.used) b.stub = nerve([cell.B, along(cell.B, b.d, 50)], phase, 4); continue; }
        const knots = [cell.B];
        for (let j = 0; j <= last; j++) knots.push(along(cell.B, b.d, grow * (R0 + DK * j)));
        if (b.pile) knots.push(along(cell.B, b.d, grow * RTIP));
        b.axis = nerve(knots, phase, 4);
        for (const bead of b.beads) paths.set(bead.id, [cell.B].concat(b.axis.slice(1, 4 * (bead.j + 1) + 1), [bead.M]));
        if (b.pile) paths.set(b.pile, [cell.B].concat(b.axis.slice(1)));
      }

      // The gap runs as far as what is shown: every shown cell and every standing server.
      const span = xs => (xs.length ? [Math.min(...xs) - 100, Math.max(...xs) + 100] : [-100, 100]);
      const [xL, xR] = span([...cells.values()].map(cell => cell.X).concat(servers.map(s => s.M[0])));

      // What selecting lights: a bead's or a pile's strand back to its body; an agent's whole cell; for a server, the
      // axon of every shown cell that has used it and a dashed line across the gap. A brightness, never a colour of a state.
      const sel = selected ? model.visibleId(selected) : null, chosen = sel && places.has(sel) ? model.nodes.get(sel) : null;
      const lit = [], lines = [];
      let style = null;
      if (chosen && chosen.col < 0) {
        if (chosen.cls === 'mcp') {
          lit.push(sel); style = { color: pal.accent, alpha: .6, width: 1, dash: [3, 4] };
          for (const key of chosen.usedBy) {
            const s = model.sessions.get(key), cell = s ? cells.get(s.col) : null;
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
            for (const bead of b.beads) lines.push([b.axis[4 * (bead.j + 1)], bead.M]);
          }
        } else {
          lit.push(sel); style = { color: pal.ink, alpha: .9, width: 1.8 };
          if (cell.agent) lit.push(cell.agent.id);
          lines.push(paths.get(sel));
        }
      }

      // Scenery, back to front: the gap, its membranes, vesicles and knots, the axons, the branches, the twigs, the lit path, the words.
      const scenery = [], dots = [], axons = [], axes = { S: [], T: [], R: [] }, twigs = { S: [], T: [], R: [] };
      for (let x = xL; x <= xR + 1e-6; x += 24) dots.push([x, 38, 0], [x, -38, 0]);
      for (const cell of cells.values()) {
        if (cell.used) axons.push(axonOf(cell), E.strokes.ring(cell.Tc, 9, 6));
        for (const br of BRANCHES) {
          const b = cell.branch[br];
          if (b.axis) axes[br].push(b.axis); else if (b.stub) twigs[br].push(b.stub);
          const knots = new Set(b.beads.map(bead => bead.j));
          for (const j of knots) dots.push(b.axis[4 * (j + 1)]);
          for (const bead of b.beads) twigs[br].push([b.axis[4 * (bead.j + 1)], bead.M]);
        }
      }
      scenery.push(
        { fill: [[[xL, -YC, 0], [xR, -YC, 0], [xR, YC, 0], [xL, YC, 0]]], color: E.decor(pal, 4), alpha: .05 },
        { lines: [[[xL, YC, 0], [xR, YC, 0]], [[xL, -YC, 0], [xR, -YC, 0]]], color: E.decor(pal, 3), alpha: .35, width: .9 },
        { dots, color: E.decor(pal, 2), alpha: .5, size: 1.2 });
      if (axons.length) scenery.push({ lines: axons, color: E.decor(pal, 4), alpha: .43, width: 1.15 });
      for (const br of BRANCHES) if (axes[br].length) scenery.push({ lines: axes[br], color: STRAND[br], alpha: br === 'T' ? .45 : .42, width: 1.15 });
      for (const br of BRANCHES) if (twigs[br].length) scenery.push({ lines: twigs[br], color: STRAND[br], alpha: .22, width: .7 });
      if (lines.length) scenery.push(Object.assign({ lines }, style));
      scenery.push({ text: 'MCP SERVERS · THE GAP', at: [xL - 8, 0, 0], color: E.decor(pal, 2), alpha: .63, size: 8, align: 'right' });
      // The branches are named once, on the cell of the lowest shown column; each cell is named by its workspace.
      const named = [...cells.values()].filter(cell => cell.used).sort((a, b) => a.col - b.col);
      if (named.length) for (const br of BRANCHES) {
        const at = along(named[0].B, named[0].branch[br].d, 42 * grow);
        scenery.push({ text: NAMED[br], at: [at[0] - 26, at[1], at[2]], color: STRAND[br], alpha: .55, size: 8, align: 'right' });
      }
      for (const cell of named) {
        const name = cell.agent && typeof cell.agent.space === 'string' ? cell.agent.space.trim() : '';
        if (name) scenery.push({ label: name, kind: 'name', at: [cell.X + 14, cell.beta * 84, 0] });
      }

      // The box to frame: every shown node's middle and 60 round it (a fully grown resource reaches 59.8), room for a new
      // cell's first beads, and the gap. Under "One cell": that cell, the servers it has used, and the gap between them.
      // What is fitted into the canvas is each cell's own box and the servers' (`fit`), not the corners of the one box
      // round them all: the two banks lean apart, and that box's corners stand in empty air.
      const one = isolated != null, key = one ? model.columns[isolated] : null;
      const used = one ? servers.filter(s => key != null && s.n.usedBy && s.n.usedBy.has(key)) : servers;
      const [bL, bR] = one ? span([...cells.values()].map(cell => cell.X).concat(used.map(s => s.M[0]))) : [xL, xR];
      const fit = [[bL, -YC, 0], [bR, -YC, 0], [bL, YC, 0], [bR, YC, 0]];
      const hold = points => {
        const b = E.spaceKit.box(points, 60);
        for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) fit.push([x, y, z]);
      };
      for (const cell of cells.values()) hold([cell.B].concat(BRANCHES.map(br => along(cell.B, cell.branch[br].d, 144 * grow)), cell.ids.map(id => mids.get(id))));
      if (used.length) hold(used.map(s => s.M));

      return {
        places, scenery, box: E.spaceKit.box(fit), fit, lit,
        // A call runs on the drawn strands, so it lights the strand it runs along. The ends are looked up by the ids
        // the engine hands in: a folded end is its branch's pile.
        route(item, a, b) {
          const Ma = mids.get(a.id), Mb = mids.get(b.id), ca = a.node.col, cb = b.node.col;
          if (!Ma || !Mb) return null;
          // A clash: the two cells that wrote one file meet in the gap.
          if (item.kind === 'clash') return curve(Ma, Mb, [(Ma[0] + Mb[0]) / 2, 0, 0]);
          // A tool call: from the caller back to the body and out along the tools' branch.
          if (item.kind === 'tool') return ca >= 0 && ca === cb ? paths.get(a.id).slice().reverse().concat(paths.get(b.id).slice(1)) : null;
          // An MCP call: back to the body, down the axon, then straight across the gap to the server's port.
          if (item.kind === 'mcp') return ca >= 0 && cb < 0 ? paths.get(a.id).slice().reverse().concat(axonOf(cells.get(ca)).slice(1), [b.port || Mb]) : null;
          if (item.kind !== 'touch' || cb < 0) return null;
          const cell = cells.get(cb);
          // A touch made by an MCP call comes over the gap and up the axon; any other bows outward beside the tree,
          // so its dash (read, search, write) is read apart from the call on the strand.
          if (ca < 0) return [Ma, cell.Tc].concat(axonOf(cell).slice().reverse().slice(1), paths.get(b.id).slice(1));
          const mid = [0, 1, 2].map(k => (Ma[k] + Mb[k]) / 2), out = [0, 1, 2].map(k => mid[k] - cell.B[k]), far = Math.hypot(out[0], out[1], out[2]);
          return curve(Ma, Mb, far > 0 ? along(mid, out, 40 / far) : mid);
        },
        // The line a drag slides the view along (the gap), and the turn "One cell" is seen at.
        axis: { origin: [0, 0, 0], dir: [1, 0, 0], min: xL, max: xR, step: PX },
        view: one ? { yaw: -1.1, pitch: 0.10 } : undefined
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
