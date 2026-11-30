/* Wyarden 3D monitor: the "Signal House" look. A paper stage beside dark slate panels whose text is paper-coloured;
 * slate ink with vermilion, sage green and blue; serif headings with an italic flourish; small spaced capitals in a
 * monospace for labels; flat cards with a coloured edge on a dotted planning canvas.
 *
 * Adapted from Entridir (the Entridir repository, GPL v3), commit 63197c31,
 * nexus-3d/ui-concepts/signal-house-29d4d1/style.css: line 2 (:root, every colour and the three font stacks);
 * line 3 (.sidebar #e5ece7 on --nav; .brand-symbol, its box #70837e and its vermilion cross and bar;
 * .workspace-label #8ea49c; .nav button.active #fff and its number #fa9b79; .sidebar-foot rule #405258;
 * .eyebrow 10px mono, 1.7px spacing, capitals; .page-heading h1 em, the vermilion italic serif word; .button.primary,
 * vermilion; .attention-card, a white card with a 3px coloured left edge; .plan-canvas, the dotted ground
 * #b7c4b5 every 15px; .error-text #a53d29) and index.html.
 * Changed:
 * - The page is flat, so it has no 3D shapes. The shapes here are this look's own, drawn as the page draws its
 *   cards: flat, filled, with a coloured edge and no glow. An agent is a signal mast (the brand's mark stood up), a
 *   subagent a card on edge, a tool a flat card with its left edge raised, an MCP server a house, a file a sheet
 *   with a turned corner, an address two rings, a context a flat diamond, a folded pile three cards.
 * - The classes take the page's colours: agent vermilion (its main button), subagent slate (its ink and dark
 *   button), tool sage (what is ready), MCP server blue, resource the page's muted grey-green. Five colours and
 *   five silhouettes, so it claims the classes rule.
 * - The page shows a tint for each provider (.provider-mark: #a65136, #31634c, #3a5490, #81598d). They are not
 *   used: three of them are the hues of a class here (vermilion, sage, blue), and colour would then say neither
 *   class nor provider. It does not claim the providers rule.
 * - The marks: "needs you" in vermilion, "failed" and a clash in the page's error red, "working" in blue (its
 *   focus ring), "done" in sage, "unclear" and "idle" in muted. A mark is all a state colours.
 * - The heading's one vermilion italic word cannot be drawn: the bar's title takes one style. "Monitor 3D" is set
 *   whole in the flourish's manner, Georgia italic in vermilion, on the slate bar. The scene's own text can only be
 *   in the look's font, so the backdrop's name is in the monospaced capitals of the page's labels.
 * - The bar, the list, the inspector and the boxes over the scene are slate with paper-coloured text, as the
 *   page's side panel; the stage is paper. The page's 52 px heading is 20 px, the most the bar holds.
 *
 * Its relatives: `paper` and `paper-dark` have one ink, no accent and no dark panels; this has colour and both.
 *
 * The look has a space of its own (LOOKS.md, "Spaces"): "House", the floor plan of one house seen from above. A
 * room is a class (hall: agents and subagents; workshop: tools; library: files, addresses, searches; yard, behind
 * the back wall: MCP servers), a bay through every room is a session. Only the agent leaves its slot: at its bench
 * while a tool call of its own is open, in its gateway while an MCP call of its own is open, on the porch, numbered
 * by its wait, when it needs you, else at its desk. Calls run through the doorways. The plan never turns.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  // style.css line 2, :root.
  const C = { paper: '#f4f1e9', white: '#fffdf8', ink: '#192b32', muted: '#65726f', line: '#d8d9ce', orange: '#e55c36',
    green: '#396e56', blue: '#3756a0', soft: '#eae9df' };
  // style.css line 3: on the slate side panel, and the page's other named colours.
  const ON_SLATE = { strong: '#ffffff', text: '#e5ece7', quiet: '#8ea49c', rule: '#405258', orange: '#fa9b79', box: '#70837e' };
  const ERROR = '#a53d29', DOTS = '#b7c4b5';
  // The plan draws only in the palette it is handed (a theme may recolour it): the page's colours by their roles, and
  // the slate box, the salmon and the dots as palette.decor.
  const SERIF = "Georgia, 'Times New Roman', serif";
  const SANS = "'Inter', 'Segoe UI', Arial, sans-serif";
  const MONO = "'SFMono-Regular', Consolas, 'Liberation Mono', monospace";

  /** A house: walls and a gabled roof along z, with a short mast on the ridge. */
  function house() {
    const b = S.box(24, 12, 20);
    const vertices = b.vertices.concat([[0, 21, -10], [0, 21, 10], [0, 21, 0], [0, 31, 0]]);
    const lines = b.lines.concat([[3, 8], [2, 8], [7, 9], [6, 9], [8, 9], [10, 11]]);
    return { vertices, lines };
  }

  const look = {
    id: 'signal-house',
    name: 'Signal House',
    themeName: 'Signal House',                // its palette, as a theme any look can wear (themes.js)
    themes: ['paper', 'paper-dark'],    // with its own, the three themes it offers first
    theme: 'light',
    claims: { classes: true },
    font: MONO,                         // .eyebrow, .label, .badge: the page's labels are monospaced
    lineWidth: 1.1,
    glow: false,
    caption: text => text.toUpperCase(),// .eyebrow: small spaced capitals
    palette: {
      bg: C.paper, panel: C.ink, line: C.line, ink: C.ink, caption: C.ink, muted: C.muted, accent: C.orange,
      cls: { agent: C.orange, subagent: C.ink, tool: C.green, mcp: C.blue, resource: C.muted },
      state: { needs: C.orange, failed: ERROR, working: C.blue, unclear: C.muted, idle: C.muted, done: C.green },
      clash: ERROR,
      // The plan's own colours, most used first: the brand's box (furniture, door swings, the porch's spots, the
      // mark's frame), the slate panel's salmon (the mat, the empty chairs, the line back to the desk), the dots.
      decor: [ON_SLATE.box, ON_SLATE.orange, DOTS],
      // Flat cards: filled in the class's colour over the white of the page's cards, edges in the same colour.
      fill: .42, solid: .96, floorFill: .03, floorLine: .45, post: .22, captionBack: 0, captionHalo: .9
    },
    page: {
      ui: SANS,
      titleFont: SERIF, titleStyle: 'italic', titleWeight: '400', titleSize: '20px', titleSpacing: '-0.5px',
      titleCase: 'none', titleColor: C.orange,
      // Serif headings (.panel h2, .sheet-head h2, .attention-card h3: --serif) over small spaced monospaced capitals
      // (.eyebrow, .detail-block h3: --mono, uppercase).
      headFont: SERIF, labelFont: MONO, labelSpacing: '1.7px', labelCase: 'uppercase', radius: '3px',
      panelInk: ON_SLATE.strong, panelText: ON_SLATE.text, panelMuted: ON_SLATE.quiet, panelLine: ON_SLATE.rule,
      panelAccent: ON_SLATE.orange
    },
    /**
     * The planning canvas: a dotted ground under the plan (.plan-canvas, dots #b7c4b5), with the stats strip's two
     * hairline rules (.stats, --line) across its front and back; the brand's mark and name laid flat in front of the
     * porch as the plan's title block; the rooms' names outside the west wall. Read from `scene.bounds` and, when
     * given, `scene.anchors` alone, so it is still and the same on the floors' scene (where it has no room names).
     */
    backdrop(scene) {
      const { min, max } = scene.bounds, a = scene.anchors || {}, m = 60, pal = this.palette;
      const x0 = min[0] - m, x1 = max[0] + m, z0 = min[2] - m, z1 = max[2] + m, y = min[1] - 2;
      // A fixed number of dots whatever the plan's size: 27 by 17, so never over the limit.
      const dots = [], NX = 26, NZ = 16;
      for (let i = 0; i <= NX; i++) for (let j = 0; j <= NZ; j++) dots.push([x0 + (x1 - x0) * i / NX, y, z0 + (z1 - z0) * j / NZ]);
      // The brand's mark (.brand-symbol), laid flat with its up along +z: a box, a narrow vermilion cross and a bar.
      // Its proportions are the original's (35 by 43 px; the cross 24 high, 9 up, leaning 20 degrees; the bar 25 wide).
      const t = Array.isArray(a.title) ? a.title : [min[0] + 125, 0, min[2] + 5];
      const k = 1.2, bx = t[0], bz = t[2], w = 35 * k, h = 43 * k, P = (u, v) => [bx + u, y, bz + v];
      const frame = [P(0, 0), P(w, 0), P(w, h), P(0, h), P(0, 0)];
      const cx = w / 2, half = 12 * k, cz = 9 * k + half, lean = Math.tan(20 * Math.PI / 180) * half;
      const cross = [[P(cx - lean, cz - half), P(cx + lean, cz + half)], [P(cx + lean, cz - half), P(cx - lean, cz + half)],
        [P(cx - 12.5 * k, cz + 3 * k), P(cx + 12.5 * k, cz + 3 * k)]];
      const items = [
        { dots, color: E.decor(pal, 2), alpha: 1, size: 1.4 },
        { lines: [[[x0, y, z0], [x1, y, z0]], [[x0, y, z1], [x1, y, z1]]], color: pal.line, alpha: 1, width: 1 },
        { lines: [frame], color: E.decor(pal, 0), alpha: 1, width: 1 },
        { lines: cross, color: pal.accent, alpha: 1, width: 1.2 },
        { text: 'SIGNAL HOUSE', at: [bx + 55, y, bz + 35], color: pal.ink, alpha: 1, size: 20, align: 'left' },
        { text: 'YOUR WORK, IN VIEW', at: [bx + 55, y, bz + 9], color: pal.muted, alpha: 1, size: 10, align: 'left' }
      ];
      // The rooms' names, right-aligned outside the west wall, each only where the space names its room.
      for (const [key, name] of [['porch', 'PORCH'], ['hall', 'HALL'], ['workshop', 'WORKSHOP'], ['library', 'LIBRARY'], ['yard', 'YARD']])
        if (Array.isArray(a[key])) items.push({ text: name, at: [a[key][0], y, a[key][2]], color: pal.muted, alpha: 1, size: 10, align: 'right' });
      return items;
    },
    mesh(key) {
      switch (key) {
        // A signal mast: the brand's narrow cross stood up as a tapering square frame, with a bar half way.
        case 'agent': return S.merge(S.pyramid(4, 15, 50, 0, Math.PI / 4), S.ring(8, 4, 'xz', 23), S.box(4, 4, 4, 50));
        // A card on edge.
        case 'subagent': return S.box(20, 24, 3);
        // A flat card with its left edge raised: .attention-card's coloured border.
        case 'tool': return S.merge(S.box(26, 3, 20), shiftX(S.box(3, 7, 20), -11.5));
        // A house.
        case 'mcp': return house();
        // A sheet with a turned corner.
        case 'resource.file': return S.merge(S.box(20, 2, 26), S.path([[4, 2, -13], [10, 2, -7]]));
        // An address: two rings, one inside the other.
        case 'resource.url': return S.merge(S.ring(12, 16, 'xz', 1), S.ring(6, 12, 'xz', 1), S.box(2, 2, 2));
        // A flat diamond.
        case 'resource.context': return S.prism(4, 13, 3);
        // A pile of three cards, each a little off the one below.
        case 'stack': return S.merge(shiftX(S.box(24, 2, 18), -3), S.box(24, 2, 18, 5), shiftX(S.box(24, 2, 18, 10), 3));
      }
      throw new Error('Signal House look: no mesh for "' + key + '"');
    }
  };

  /** The same mesh moved along x. */
  function shiftX(mesh, dx) { return { vertices: mesh.vertices.map(([x, y, z]) => [x + dx, y, z]), lines: mesh.lines }; }

  /* ---------- the space: House ----------
   * World x to the right, y up, z away from the viewer, who stands at the porch. Bay c (the session's column) spans x
   * bx - 125 .. bx + 125 with bx = 250 c; its passage, a 44-wide doorway in every inner wall and its gateway in the
   * back wall, is at px = bx + 125. A slot's three places across a bay are 75 apart, its three rows 62 apart. The rooms run back from the front wall at z 0: hall, workshop, library, each 250
   * deep, then the back wall, then the yard with the servers in a lane. Separate puts a gap G between every two rooms
   * and nothing moves in x. Inside a room a node keeps its slot of the floors' 3 x 3 cell, row 0 at the front. */
  const BAY = 250, SX = 75, SLOT = 62, R = 250, DOOR_X = -60, QUEUE = 105, DOCK = -1;
  const ROOM = { agent: 0, tool: 1, resource: 2, mcp: 3 };          // a node's floor is its room; a pile's too
  const PITCH = 1.05, ZOOM = [480, 5000], CW = 780, CH = 620;

  look.space = {
    id: 'house',
    words: {
      isolate: { label: 'One bay', title: 'The selected session’s bay alone, a one-bay house, with every MCP server in the yard' },
      separate: { label: 'Part rooms', title: 'Pull the porch, the rooms and the yard apart; each wall’s doorway becomes a corridor' },
      help: 'Arrow keys move the selection: Left and Right along a room, Down and Up through a session’s rooms in the ' +
        'order hall, yard, workshop, library. Page Up and Page Down step through everything, Home and End jump to the ' +
        'ends, Escape clears the selection, Enter shows the selected session’s bay alone, Ctrl+Enter opens the ' +
        'selected file or address. A drag or Shift with an arrow key pans, the wheel or plus and minus zoom, and the ' +
        'plan never turns. Selecting steps the view into its room; F frames the house, R goes back to the start. The ' +
        'list next to the scene holds the same items as text.'
    },
    camera: {
      start: { yaw: 0, pitch: PITCH },  // the porch at the foot of the stage, the yard at the top
      turn: 'locked', tilt: 'locked',   // a plan: it never turns
      drag: 'ground', altDrag: 'ground',
      wheel: 'zoom', zoom: ZOOM,
      select: 'focus'                   // the owner's selection steps the view into the selected thing's room
    },

    layout(input) {
      const { model, selected, isolated, separated } = input, iso = isolated != null, pal = input.palette;
      const BOX = E.decor(pal, 0), SALMON = E.decor(pal, 1);
      const G = separated ? 120 : 0, LANE = iso ? 90 : BAY;
      const shown = n => !iso || n.col === isolated || n.col === DOCK;
      const bay = col => (iso ? 0 : col);
      const bx = c => BAY * c, px = c => BAY * c + BAY / 2, zf = r => r * (R + G), zB = zf(2) + R, zS = zB + G + 70;
      const cell = (c, r, slot) => [bx(c) + (slot % 3 - 1) * SX, 0, zf(r) + 152 + (Math.floor(slot / 3) - 1) * SLOT];
      const q = i => [DOOR_X + QUEUE * i, 0, -55 - G];
      const desk = c => cell(c, 0, 4), bench = c => [bx(c), 0, zf(1) + 35], gateway = c => [px(c), 0, zB];

      // The standing nodes shown, and how wide the house is: as far as the highest column in use or standing.
      const standing = [];
      let cMax = 0, sMax = -1;
      if (!iso) model.columns.forEach((key, i) => { if (key != null && i > cMax) cMax = i; });
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n)) continue;
        standing.push(n);
        if (n.col === DOCK) sMax = Math.max(sMax, n.slot); else if (!iso && n.col > cMax) cMax = n.col;
      }
      const bays = iso ? [0] : Array.from({ length: cMax + 1 }, (_, i) => i);
      const east = bx(iso ? 0 : cMax) + BAY / 2 + 45;     // the last passage clear of the east wall

      // The agents: where each one's own attention is. Porch rank by the start of its wait, then by bay.
      const doing = new Map();                         // agent id -> 'porch' | 'tool' | 'mcp'
      const waiting = [];
      for (const s of model.sessions.values()) {
        const a = model.nodes.get(s.agentId);
        if (!a || a.folded || !shown(a)) continue;
        if (a.status === 'needs') { waiting.push(a); doing.set(a.id, 'porch'); continue; }
        let k = null;
        for (const call of s.calls.values()) if (call.caller === s.agentId && model.nodes.has(call.target)) k = call;
        if (k && (k.kind === 'tool' || k.kind === 'mcp')) doing.set(a.id, k.kind);
      }
      const since = a => (a.wait && Number.isFinite(a.wait.since) ? a.wait.since : a.since || 0);
      waiting.sort((a, b) => since(a) - since(b) || bay(a.col) - bay(b.col));
      const rank = new Map(waiting.map((a, i) => [a.id, i]));

      // Places, and each place's room (porch -1, hall 0, workshop 1, library 2, the gateway 2.5, yard 3) and bay.
      const places = new Map(), roomOf = new Map();
      for (const n of standing) {
        let at, room;
        if (n.col === DOCK) { at = [LANE * n.slot, 0, zS]; room = 3; }
        else {
          const c = bay(n.col);
          room = ROOM[n.floor];
          if (room === undefined || room === 3) continue;
          at = cell(c, room, n.slot);
          if (n.cls === 'agent') {
            const d = doing.get(n.id);
            if (d === 'porch') { at = q(rank.get(n.id)); room = -1; }
            else if (d === 'tool') { at = bench(c); room = 1; }
            else if (d === 'mcp') { at = gateway(c); room = 2.5; }
            else at = desk(c);
          }
        }
        places.set(n.id, { at });
        roomOf.set(n.id, { room, c: n.col === DOCK ? null : bay(n.col) });
      }

      // The box to frame: the title block in front, the room names at the west, the agent's mast above.
      const box = { min: [-230, 0, -190 - G], max: [Math.max(east, LANE * sMax + 31), 60, zB + G + 115] };
      for (const { at } of places.values()) for (const i of [0, 2]) {
        box.min[i] = Math.min(box.min[i], at[i] - 31); box.max[i] = Math.max(box.max[i], at[i] + 31);
      }
      const X0 = box.min[0], X1 = box.max[0];

      // Scenery, in drawing order.
      const sel = selected ? model.nodes.get(model.visibleId(selected)) || model.nodes.get(selected) : null;
      const selBay = sel && places.has(sel.id) && sel.col !== DOCK ? bay(sel.col) : null;
      const rect = (x0, z0, x1, z1) => [[x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1]];
      const loop = (x0, z0, x1, z1) => { const r = rect(x0, z0, x1, z1); return r.concat([r[0]]); };
      const floors = [rect(-105, zf(0), east, zf(0) + R), rect(-105, zf(1), east, zf(1) + R), rect(-105, zf(2), east, zB),
        rect(-105, zB + G, X1, zB + G + 115)];
      // A wall from -105 to east at z, with a gap at each given opening [x0, x1].
      const wall = (z, gaps) => {
        const out = []; let from = -105;
        for (const [g0, g1] of gaps.slice().sort((a, b) => a[0] - b[0])) { if (g0 > from) out.push([[from, 0, z], [g0, 0, z]]); from = g1; }
        if (east > from) out.push([[from, 0, z], [east, 0, z]]);
        return out;
      };
      const passages = bays.map(c => [px(c) - 22, px(c) + 22]);
      const walls = [];
      walls.push(...wall(0, [[DOOR_X - 25, DOOR_X + 25]]));
      // Each inner wall: with no gap one wall between two rooms; with a gap the two rooms' own walls and a corridor.
      for (const zWall of [zf(0) + R, zf(1) + R, zB]) {
        walls.push(...wall(zWall, passages));
        if (G) {
          walls.push(...wall(zWall + G, passages));
          for (const [g0, g1] of passages) walls.push([[g0, 0, zWall], [g0, 0, zWall + G]], [[g1, 0, zWall], [g1, 0, zWall + G]]);
        }
      }
      if (G) walls.push([[DOOR_X - 25, 0, -G], [DOOR_X - 25, 0, 0]], [[DOOR_X + 25, 0, -G], [DOOR_X + 25, 0, 0]]);
      for (const r of [0, 1, 2]) walls.push([[-105, 0, zf(r)], [-105, 0, zf(r) + R]], [[east, 0, zf(r)], [east, 0, zf(r) + R]]);

      // Bay furniture: a rug round the desk area, a bench in the workshop, two shelves in the library.
      const furniture = [], lit = [];
      for (const c of bays) {
        const into = c === selBay ? lit : furniture, x0 = bx(c) - 110, x1 = bx(c) + 110;
        into.push(loop(x0, zf(0) + 59, x1, zf(0) + 245), loop(x0, zf(1) + 59, x1, zf(1) + 245),
          [[x0, 0, zf(2) + 123], [x1, 0, zf(2) + 123]], [[x0, 0, zf(2) + 185], [x1, 0, zf(2) + 185]]);
      }
      // Door swings, the plan's door symbol: the front door's leaf and quarter arc, each gateway's pair of leaves.
      const arc = (hx, hz, r, from, to, n) => Array.from({ length: n + 1 }, (_, i) => {
        const t = from + (to - from) * i / n; return [hx + r * Math.cos(t), 0, hz + r * Math.sin(t)];
      });
      const swings = [[[DOOR_X - 25, 0, 0], [DOOR_X - 25, 0, 50]], arc(DOOR_X - 25, 0, 50, 0, Math.PI / 2, 8)];
      for (const c of bays) {
        const z = zB + G;
        swings.push([[px(c) - 22, 0, z], [px(c) - 22, 0, z + 22]], arc(px(c) - 22, z, 22, 0, Math.PI / 2, 6),
          [[px(c) + 22, 0, z], [px(c) + 22, 0, z + 22]], arc(px(c) + 22, z, 22, Math.PI, Math.PI / 2, 6));
      }
      // The empty chair at each desk whose agent is away, and the dotted line from a waiting agent back to it.
      const chairs = [], list = [], spots = [], ranks = [];
      for (const n of standing) {
        if (n.cls !== 'agent' || n.col === DOCK || !doing.has(n.id)) continue;
        const [x, , z] = desk(bay(n.col));
        chairs.push(loop(x - 11, z - 11, x + 11, z + 11));
        if (doing.get(n.id) === 'porch') {
          const p = places.get(n.id).at;
          list.push([[p[0], 2, p[2]], [DOOR_X, 2, -G], [DOOR_X, 2, 0], [x, 2, z]]);
        }
      }
      for (let i = 0; i < (iso ? 1 : bays.length); i++) spots.push(q(i));
      waiting.forEach((_, i) => ranks.push({ text: String(i + 1), at: [q(i)[0] - 32, 0, q(i)[2]], color: pal.ink, alpha: 1, size: 10, align: 'center' }));
      const porch = [[[-105, 0, -G], [-105, 0, -110 - G], [Math.max(east, q(spots.length - 1)[0] + 45), 0, -110 - G], [Math.max(east, q(spots.length - 1)[0] + 45), 0, -G]],
        [[-105, 0, zB + G + 115], [X1, 0, zB + G + 115]]];
      const mat = [rect(DOOR_X - 25, -G - 20, DOOR_X + 25, -G)];

      const scenery = [];
      const push = item => { if ((item.lines || item.fill || item.dots).length) scenery.push(item); };
      push({ fill: floors, color: pal.ink, alpha: .03 });
      push({ fill: mat, color: SALMON, alpha: .15 });
      push({ lines: furniture, color: BOX, alpha: .45, width: .7 });
      push({ lines: lit, color: BOX, alpha: 1, width: .7 });
      push({ lines: walls, color: pal.ink, alpha: .8, width: 1.6 });
      push({ lines: swings, color: BOX, alpha: .7, width: .8 });
      push({ lines: porch, color: pal.line, alpha: 1, width: 1 });
      push({ lines: chairs, color: SALMON, alpha: .5, width: 1 });
      push({ lines: list, color: SALMON, alpha: .6, width: .8, dash: [1, 4] });
      push({ dots: spots, color: BOX, alpha: 1, size: 1.2 });
      scenery.push(...ranks);
      // The bay names: each session's workspace over its rug, cut to the bay.
      for (const n of standing) if (n.cls === 'agent' && n.col !== DOCK && typeof n.space === 'string' && n.space.trim()) {
        const c = bay(n.col);
        scenery.push({ label: n.space.trim(), kind: 'name', at: [bx(c) - 110, 0, zf(0) + 22], end: [bx(c) + 110, 0, zf(0) + 22] });
      }

      const anchors = { title: [-105, 0, -185 - G], porch: [-135, 0, -55 - G], hall: [-135, 0, zf(0) + 125],
        workshop: [-135, 0, zf(1) + 125], library: [-135, 0, zf(2) + 125], yard: [-135, 0, zS] };

      // The owner's selection steps the view into its room, three bays wide. Distances are the engine's own fit
      // (a bisection in the zoom range, 46 px in from each edge), worked out for the scene's canvas at 1280 x 720,
      // about 780 x 620 between the panels: `layout` is never told the canvas.
      const fitDistance = (corners, target) => {
        const fits = d => corners.every(p => { const s = E.projectSpace(p, { yaw: 0, pitch: PITCH, distance: d, target }, CW, CH, false);
          return s && s.x >= 46 && s.x <= CW - 46 && s.y >= 46 && s.y <= CH - 46; });
        let a = ZOOM[0], b = ZOOM[1];
        for (let i = 0; i < 26; i++) { const m = (a + b) / 2; if (fits(m)) b = m; else a = m; }
        return b;
      };
      let focus;
      if (sel && places.has(sel.id)) {
        const at = places.get(sel.id).at, { room } = roomOf.get(sel.id);
        const lo = room === 3 ? X0 : -105, hi = room === 3 ? X1 : east;
        const x0 = Math.max(lo, at[0] - 1.5 * BAY), x1 = Math.min(hi, at[0] + 1.5 * BAY);
        const span = room === -1 ? [-110 - G, -G] : room === 0 ? [zf(0), zf(0) + R] : room === 1 ? [zf(1), zf(1) + R]
          : room === 3 ? [zB + G, zB + G + 115] : [zf(2), zB];
        const target = [(x0 + x1) / 2, 30, (span[0] + span[1]) / 2], corners = [];
        for (const x of [x0, x1]) for (const y of [0, 60]) for (const z of span) corners.push([x, y, z]);
        focus = { target, distance: fitDistance(corners, target) };
      }
      // The start, F and R aim where the plan's near and far edges stand equally far in from the canvas's edges: seen
      // from above at a tilt, the near half of the plan is the larger on screen, so the box's middle would sit low.
      const fit = [[box.min[0], 0, box.min[2]], [box.max[0], 0, box.min[2]], [box.min[0], 0, box.max[2]], [box.max[0], 0, box.max[2]]];
      const aim = z => [(box.min[0] + box.max[0]) / 2, 0, z];
      const tilt = z => {                              // > 0: more room above the plan than below it
        const target = aim(z), camera = { yaw: 0, pitch: PITCH, distance: fitDistance(fit, target), target };
        const far = E.projectSpace(fit[2], camera, CW, CH, false), near = E.projectSpace(fit[0], camera, CW, CH, false);
        return far && near ? far.y - (CH - near.y) : 0;
      };
      let za = box.min[2], zb = box.max[2];
      for (let i = 0; i < 24; i++) { const m = (za + zb) / 2; if (tilt(m) > 0) zb = m; else za = m; }
      const view = { target: aim((za + zb) / 2) };

      return {
        places, box, scenery, anchors, focus, view, fit,
        // Fitted on the plan's four ground corners: the masts and roofs at the back stand lower on screen than its edge.
        // A call runs from its start through the doorways of every wall between the two rooms, at y 6 on the floor.
        route(item, a, b) {
          if (item.kind === 'clash') return null;
          const ra = roomOf.get(a.id), rb = roomOf.get(b.id);
          if (!ra || !rb) return null;
          const c = ra.c != null ? ra.c : rb.c;
          if (c == null) return null;
          // Wall w lies between room w - 1 and room w; its door point on the front side, then on the back side.
          const door = w => {
            if (w === 0) return G ? [[DOOR_X, 6, -G], [DOOR_X, 6, 0]] : [[DOOR_X, 6, 0]];
            const z = w === 3 ? zB : zf(w - 1) + R;
            return G ? [[px(c), 6, z], [px(c), 6, z + G]] : [[px(c), 6, z]];
          };
          const from = ra.room === 2.5 ? 2 : ra.room, to = rb.room === 2.5 ? 2 : rb.room, pts = [];
          if (from < to) for (let w = from + 1; w <= to; w++) pts.push(...door(w));
          else for (let w = from; w > to; w--) pts.push(...door(w).reverse());
          const start = a.at, end = item.kind === 'mcp' && b.port ? b.port : b.middle;
          const kept = pts.filter(p => !(Math.abs(p[0] - start[0]) < 1e-6 && Math.abs(p[2] - start[2]) < 1e-6)
            && !(Math.abs(p[0] - b.at[0]) < 1e-6 && Math.abs(p[2] - b.at[2]) < 1e-6));
          return [a.middle, ...kept, end];
        }
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
