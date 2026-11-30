/* Wyarden 3D monitor: the "Event Horizon" look. Entridir's world 05, time as a tunnel of rings.
 *
 * Adapted from Entridir (the Entridir repository, GPL v3), commit 63197c31,
 * nexus-3d/ui-concepts/nexus-worlds-29d4d1/modes-horizon-terrain.js, world.js and worlds.css;
 * picture docs/monitor-3d/img/before/horizon.png.
 * Taken as they are: the palette (modes-horizon-terrain.js line 13), the one clock mesh for every node at its two radii
 * (clockMesh(), lines 5 to 9), which type takes the primary amber and which the secondary cyan (world.js line 16), the
 * tunnel's amber and grey-cyan rings, its eight long lines, the cyan ring of the present, the cyan streaks on the wall and
 * the words PRESENT, PAST and CONSEQUENCE (environment(), lines 23 to 34), each label in its node's colour (engine.js
 * line 75), and the page's colours and lettering and the viewport's light with its dark edges (worlds.css, the
 * .horizon rules and the base rules).
 * Changed: the original's twelve types are given to the monitor's five classes (agent the large amber clock, as its
 * workspace and orchestrator; subagent a small cyan clock; tool a small amber clock; MCP server a cyan clock, as its main
 * branch, drawn at 18 so it differs from a tool; resource a small cyan clock, as its context). The agent's clock is turned
 * edge-on so it reads as the tall diamond at the original's centre, which there came from the workspace's turning.
 * The tunnel stands still: the original scrolled it with the clock. "PRESENT / 034s" is only PRESENT: a look is never
 * told a time. The original coloured blocked and waiting nodes red and cyan: here those are only the colours of the marks.
 *
 * The look has a space of its own (LOOKS.md, "Spaces"): the tunnel, seen down its axis. A slice of the wall is a
 * session, depth is how much else has been used since, and the mouth is now. The view rolls and flies; it never tilts.
 * The amber rings, their grey twins, the long lines (now one seam between two sessions) and the cyan streaks are the
 * space's scenery, one ring for each band of the past in use; the backdrop keeps the still mouth: the lip, the cyan
 * ring of the present and the word PRESENT. On the floors (a space that was refused) the backdrop is the tunnel as it
 * was, its axis along the monitor's first view.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  /** clockMesh(): twelve corners on a circle facing the viewer, and two points on its axis joined to every third corner.
   *  Lifted by its radius so it stands on y = 0, and turned about the upright axis by `turn`. */
  function clock(r, turn) {
    const c = Math.cos(turn || 0), s = Math.sin(turn || 0), vertices = [], lines = [];
    const put = (x, y, z) => vertices.push([x * c - z * s, y + r, x * s + z * c]);
    for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6; put(Math.cos(a) * r, Math.sin(a) * r, 0); lines.push([i, (i + 1) % 12]); }
    put(0, 0, -r); put(0, 0, r);
    for (let i = 0; i < 12; i += 3) lines.push([i, 12], [i, 13]);
    return { vertices, lines };
  }
  const lift = (mesh, y) => ({ vertices: mesh.vertices.map(v => [v[0], v[1] + y, v[2]]), lines: mesh.lines });

  /* The tunnel's own numbers. Its axis is the world's -y: the mouth is the plane y = 0, and the past lies below it.
     A point at angle a round the axis, radius r, `depth` behind the mouth is [r cos a, -depth, r sin a]; seen from
     above the mouth, +x is 3 o'clock and +z is 12 o'clock. */
  const K = E.spaceKit, TAU = Math.PI * 2, DEG = Math.PI / 180;
  const RW = 528;             // the wall: the radius of the ring lines
  const RA = 600;             // an agent's foot, on the rim of the mouth
  const RM = 700;             // an MCP server's outer edge, outside the ring of the present
  const RF = 760;             // what the starting view frames
  const RN = 738;             // the workspaces' names: outside the servers' ports (710), and above the page's readout when at 6 o'clock
  const ZM = 150;             // ring 0 is this far behind the mouth
  const RAIL = { tool: 0, agent: 1, resource: 2 };      // by floor: a session's three rails; subagents and their pile are on the agents' floor
  const RANKED = new Set(['subagent', 'tool', 'resource', 'stack']);
  const NUMBERS = { 0: '0', 1: '1–2', 2: '3–6', 3: '7–14', 4: '15–30', 6: '63–126', 8: '255+' };      // how many other things were used since
  const on = (a, r, depth) => [r * Math.cos(a), -depth, r * Math.sin(a)];
  /** A place on the wall: its mesh stands up toward the axis, and its face (the mesh's -z side) looks up the tunnel at the viewer. */
  const wall = (a, r, depth) => ({ at: on(a, r, depth), up: [-Math.cos(a), 0, -Math.sin(a)], forward: [0, -1, 0] });

  const look = {
    id: 'event-horizon',
    name: 'Event Horizon',
    themeName: 'Event Horizon',                // its palette, as a theme any look can wear (themes.js)
    themes: ['orbital', 'paper'],    // with its own, the three themes it offers first
    theme: 'dark',
    // Neither rule: the original draws every node with the one clock mesh, in one of two colours.
    claims: {},
    // The original's labels are 8 px Consolas (engine.js); the page's text is --mono.
    font: "Consolas, 'Liberation Mono', monospace",
    lineWidth: 1,                                         // the original's edges: 1 px with a 3 px glow
    glow: true,
    caption: text => text.toUpperCase(),
    page: {
      ui: "Consolas, 'Liberation Mono', monospace",
      // The inspector's heading: .horizon .node-title, 22px --sans. The small labels stay the page's --mono (.panel-label, .node-type).
      headFont: "'Segoe UI', Arial, sans-serif",
      labelFont: "Consolas, 'Liberation Mono', monospace",
      // The world's title: .horizon .world-title h1, 300 38px --sans, uppercase, 7px apart. The bar holds 20 px at most:
      // the spacing is cut in the same proportion.
      titleFont: "'Segoe UI', Arial, sans-serif",
      titleWeight: '300',
      titleSize: '20px',
      titleSpacing: '4px',
      titleCase: 'uppercase',
      titleColor: '#e9dfcc',
      titleStyle: 'normal',
      // The small headings: .panel-label 1.3px, .kicker 1.6px, in capitals.
      labelSpacing: '1.4px',
      labelCase: 'uppercase',
      radius: '3px'
    },
    palette: {
      // Line 13: bg, panel, text, muted, primary. Borders: the panels' #454037 (worlds.css .horizon .directory).
      bg: '#080b12', panel: '#10151f', line: '#454037', ink: '#e9dfcc', caption: '#e9dfcc', muted: '#9b9386', accent: '#f6bf77',
      // world.js line 16: agent and tool primary, subagent and context secondary; MCP server as the main branch, secondary,
      // so the four floors go amber, cyan, amber, cyan from the top.
      cls: { agent: '#f6bf77', subagent: '#9de2e9', tool: '#f6bf77', resource: '#9de2e9', mcp: '#9de2e9' },
      // The marks only. failed: alert; needs: primary; working: text; unclear: secondary; idle: muted;
      // done: the darker amber of the time panel's border (.horizon .special, #726049).
      state: { needs: '#f6bf77', failed: '#ff6574', working: '#e9dfcc', unclear: '#9de2e9', idle: '#9b9386', done: '#726049' },
      clash: '#ff6574',
      // worlds.css .horizon .viewport: radial-gradient(ellipse at 50% 40%, #1a1a1d, #05080d 80%): a grey light above the
      // middle, dark edges.
      ground: { shape: 'round', at: [.5, .4], stops: [[0, '#1a1a1d'], [.8, '#05080d']] },
      // The original's engine.js line 75: a node's label is in the node's own colour (the selected one in the text colour).
      captionNode: true,
      // The tunnel's own colours, most used first: its amber rings, the brown of its long lines, seams and spokes, and
      // the grey-cyan of the rings' twins. Its cyan is the subagent's (cls.subagent) and its words the accent.
      decor: ['#c68f50', '#8e7551', '#5b8d99'],
      // Wireframe, as the original drew it. captionHalo: its labels had a shadow of the background (blur 4).
      fill: 0, solid: 0, floorFill: 0, floorLine: .35, post: .3, captionBack: 0, captionHalo: .8
    },
    /** One clock for every class: radius 26 for the agent (the original's workspace and orchestrator), 14 for the rest. */
    mesh(key) {
      switch (key) {
        case 'agent': return clock(26, -1);
        case 'subagent': return clock(14);
        case 'tool': return clock(14);
        case 'mcp': return clock(18);
        case 'resource.file':
        case 'resource.url':
        case 'resource.context': return clock(14);
        case 'stack': return S.merge(clock(10), lift(clock(10), 22), lift(clock(10), 44));
      }
      throw new Error('Event Horizon look: no mesh for "' + key + '"');
    },
    /** In the tunnel (the space names its mouth): the still mouth alone, the lip, the ring of the present and its words.
        On the floors: the tunnel of rings, standing still, its axis along the monitor's first view. */
    backdrop(scene) {
      const pal = this.palette, AMBER = E.decor(pal, 0), BROWN = E.decor(pal, 1), GREY = E.decor(pal, 2), CYAN = pal.cls.subagent;
      const mouth = scene.anchors && scene.anchors.mouth;
      if (Array.isArray(mouth) && mouth.length === 3 && mouth.every(Number.isFinite)) {
        const round = (r, n) => E.strokes.ring(mouth, r, n), at = z => [mouth[0], mouth[1], mouth[2] + z];      // 12 o'clock is +z
        return [
          { lines: [round(RW, 48)], color: AMBER, alpha: .34, width: .8 },
          { lines: [round(618, 72)], color: CYAN, alpha: .8, width: .8 },
          { lines: [round(626, 72)], color: CYAN, alpha: .16, width: .8 },
          { text: 'PRESENT', at: at(640), color: CYAN, alpha: .8, size: 11, align: 'center' },
          { text: 'USED SINCE', at: at(575), color: pal.accent, alpha: .7, size: 9, align: 'center' }
        ];
      }
      const { min, max } = scene.bounds;
      const c = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
      const cy = Math.cos(E.CAMERA.yaw), sy = Math.sin(E.CAMERA.yaw), cp = Math.cos(E.CAMERA.pitch), sp = Math.sin(E.CAMERA.pitch);
      const d = [sy * cp, -sp, cy * cp], u = [cy, 0, -sy], v = [sy * sp, cp, cy * sp];     // into the view, right, up
      // The floors' half-size across the view: the original's tunnel (285) stood round a scene some 300 from its centre.
      let half = 0;
      for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) {
        const p = [x - c[0], y - c[1], z - c[2]];
        half = Math.max(half, Math.abs(p[0] * u[0] + p[1] * u[1] + p[2] * u[2]), Math.abs(p[0] * v[0] + p[1] * v[1] + p[2] * v[2]));
      }
      const k = Math.max(1, half / 300);
      const at = (t, a, r) => [0, 1, 2].map(i => c[i] + (Math.cos(a) * u[i] + Math.sin(a) * v[i]) * r * k + d[i] * t * k);
      const ring = (t, r, n) => { const out = []; for (let i = 0; i <= n; i++) out.push(at(t, i / n * Math.PI * 2, r)); return out; };
      // The source's rings stand every 120 in z; here from 750 in front of the present to 1,050 behind it.
      const near = [], mid = [], far = [], grey = [], long = [], streaks = [];
      for (let i = -5; i <= 10; i++) {
        const z = i * 120 - 150, off = Math.abs(z);
        (off < 400 ? near : off < 800 ? mid : far).push(ring(z, 285, 44));
        if (i % 2 === 0) grey.push(ring(z + 5, 290, 36));
        if (i < 10) for (let j = 0; j < 8; j++) { const a = j * Math.PI / 4; long.push([at(z, a, 285), at(z + 120, a, 285)]); }
      }
      for (let i = 0; i < 24; i++) { const a = i * .71, z = (i * 97) % 1600 - 800; streaks.push([at(z, a, 286), at(z + 15, a + .018, 286)]); }
      return [
        { lines: far, color: AMBER, alpha: .1, width: .8 },
        { lines: mid, color: AMBER, alpha: .2, width: .8 },
        { lines: near, color: AMBER, alpha: .34, width: .8 },
        { lines: grey, color: GREY, alpha: .14, width: .8 },
        { lines: long, color: BROWN, alpha: .16, width: .7 },
        { lines: streaks, color: CYAN, alpha: .3, width: .5 },
        { lines: [ring(0, 299, 72)], color: CYAN, alpha: .8, width: .8 },
        { lines: [ring(0, 307, 72)], color: CYAN, alpha: .16, width: .8 },
        { text: 'PRESENT', at: at(0, Math.PI / 2, 280), color: CYAN, alpha: .8, size: 11, align: 'center' },
        { text: 'PAST ←', at: at(0, Math.PI, 325), color: pal.accent, alpha: .7, size: 10, align: 'right' },
        { text: '→ CONSEQUENCE', at: at(0, 0, 325), color: pal.accent, alpha: .7, size: 10, align: 'left' }
      ];
    }
  };

  /* ---------- the space: a tunnel, seen down its axis ----------
   * Angle is the session, depth is recency, and the mouth is now.
   *   - A session has one slice of the wall (a wedge), clockwise from 12 o'clock by its column. There are as many
   *     wedges as the highest column in use needs, and never fewer than four. Its agent stands on the rim of the mouth,
   *     in the middle of its wedge.
   *   - Behind the agent hang its subagents, tools and resources (and each "+N" pile), each at an angle of its own from
   *     its class and its slot: three rails of nine. So a thing only ever moves toward the viewer or away.
   *   - Its depth is a ring. Ring 0: a call is open on it, or it is the thing used last. Deeper: rank r among all the
   *     things by when they were last used stands on ring floor(log2(r + 1)), so each ring holds twice as many as the
   *     one before (1-2, 3-6, 7-14 ... other things used since). Using a thing brings it to the front.
   *   - The MCP servers stand round the mouth, outside the ring of the present, and face the viewer.
   * The camera looks straight down the axis and never tilts: a drag rolls the tunnel (the roll is the camera's turn),
   * the wheel flies along the axis, and the owner's selection turns its wedge to 3 o'clock. No clock, no memory: the
   * rank comes from the model's own `last` each time the space is asked.
   */
  look.space = {
    id: 'tunnel',
    words: {
      isolate: { label: 'Own tunnel', title: 'One session takes the whole wall, its depth counted against itself, with the MCP servers' },
      separate: { label: 'Rings apart', title: 'The rings of the past stand farther apart: 320 from ring to ring instead of 200' },
      help: 'Arrow keys move the selection: Left and Right through one kind of thing, slice after slice clockwise, Up ' +
        'and Down between a session\'s agent, the MCP servers, its tools and its files. Page Up and Page Down step ' +
        'through everything, Home and End jump to the ends, Escape clears the selection, Enter gives the session ' +
        'its own tunnel, Ctrl+Enter opens a file or address. Selecting turns its slice to the right. A drag, or ' +
        'Shift with Left or Right, rolls the tunnel; the wheel, plus and minus fly in and out. F goes back to the ' +
        'mouth, R to the start. The list beside the scene holds the same items as text.'
    },
    camera: {
      start: { yaw: 0, pitch: Math.PI / 2 },       // above the mouth, straight down the axis, roll 0
      turn: 'free', tilt: 'locked',                // the roll goes all the way round; the view never leaves the axis
      drag: 'roll', altDrag: 'none',               // a pan would take the view off the axis, and the roll would turn about the wrong line
      wheel: 'fly',                                // the wheel, + and - fly along layout.axis; Ctrl+wheel and the pinch zoom
      select: 'focus'                              // the owner's selection takes the view to layout.focus
    },

    layout(input) {
      const { model, selected, isolated, separated, palette } = input, one = isolated != null;
      const Z = separated ? 320 : 200, depthOf = ring => ZM + ring * Z;
      const AMBER = E.decor(palette, 0), BROWN = E.decor(palette, 1), GREY = E.decor(palette, 2), CYAN = palette.cls.subagent;      // the theme's
      const shown = n => !one || n.col === isolated || n.col === -1;
      let top = -1;
      for (const n of model.nodes.values()) if (!n.folded && n.col > top) top = n.col;
      const wedgeCount = one ? 1 : Math.max(4, top + 1), W = TAU / wedgeCount, STEP = W / 30;
      const middleOf = col => (one ? -Math.PI / 2 : Math.PI / 2 - (col + .5) * W);      // a wedge's middle; alone, the agent stands at 6 o'clock

      // The ring of every thing: by rank of when it was last used, among the things shown.
      const things = [], keys = new Map();
      for (const n of model.nodes.values()) {
        if (n.folded || n.col < 0 || !RANKED.has(n.cls) || !shown(n)) continue;
        let key = Number.isFinite(n.last) ? n.last : 0;
        if (n.cls === 'stack') {
          // A pile is as recent as the newest thing folded into it. model.cells is read as it is: model.cell() would make one.
          const cell = model.cells.get(n.col + '|' + n.floor);
          let newest = -Infinity;
          for (const id of cell ? cell.folded : []) { const f = model.nodes.get(id); if (f && Number.isFinite(f.last) && f.last > newest) newest = f.last; }
          if (newest > -Infinity) key = newest;
        }
        things.push(n); keys.set(n.id, key);
      }
      const order = things.map(n => keys.get(n.id)).sort((a, b) => b - a), rankOf = new Map();
      order.forEach((key, i) => { if (!rankOf.has(key)) rankOf.set(key, i); });      // things used by one event share a rank
      const ringOf = n => (n.open > 0 ? 0 : Math.min(8, Math.floor(Math.log2(rankOf.get(keys.get(n.id)) + 1))));

      const places = new Map(), spokes = [], wedges = [], names = [];
      let deepest = 4, chosenSpoke = null, chosenRing = -1;
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n)) continue;
        if (n.col < 0) {
          // An MCP server, or the dock's pile: outside the ring of the present, facing the viewer. Its `at` is its middle.
          const a = (70 - 40 * n.slot) * DEG, r = RM - input.heightOf(n.id) / 2;
          places.set(n.id, { at: on(a, r, 0), face: true });
        } else if (n.cls === 'agent') {
          places.set(n.id, wall(middleOf(n.col), RA, 0));
          wedges.push(n.col);
          const name = typeof n.space === 'string' ? look.caption(n.space.trim()) : '';
          if (name) names.push({ text: name.length > 48 ? name.slice(0, 47) + '…' : name, at: on(middleOf(n.col), RN, 0), color: palette.caption, alpha: 1, size: 10, align: 'center' });
        } else if (keys.has(n.id)) {
          const rail = RAIL[n.floor] === undefined ? 1 : RAIL[n.floor], ring = ringOf(n), depth = depthOf(ring);
          const a = middleOf(n.col) + W / 2 - (10 * rail + n.slot + 1) * STEP, place = wall(a, 520 - 40 * (n.slot % 3), depth);
          places.set(n.id, place);
          if (ring > deepest) deepest = ring;
          const spoke = [on(a, RW, depth), place.at];
          if (n.id === selected) { chosenSpoke = spoke; chosenRing = ring; } else spokes.push(spoke);
        } else places.set(n.id, wall(middleOf(n.col), RA - 60, 0));      // nothing the model makes today: a session node of another class, kept in view
      }

      // The tunnel: a ring line for each ring in use (five at least), their grey twins, a seam between two wedges,
      // each thing's spoke from the wall, the streaks, the rail marks, the rings' numbers and the workspaces' names.
      const round = (ring, r, n, off) => K.circle([0, -(depthOf(ring) + (off || 0)), 0], r, n);
      const near = [], mid = [], far = [], twins = [], seams = [], streaks = [], marks = [[], [], []], scenery = [];
      for (let b = 0; b <= deepest; b++) {
        (b < 2 ? near : b < 5 ? mid : far).push(round(b, RW, 48));
        if (b % 2 === 0) twins.push(round(b, 533, 36, 5));
      }
      const seam = a => { const line = [on(a, RW, 0)]; for (let b = 0; b <= deepest; b++) line.push(on(a, RW, depthOf(b))); return line; };
      if (!one) for (let c = 0; c < wedgeCount; c++) seams.push(seam(middleOf(c) + W / 2));
      const span = depthOf(deepest) - ZM + 1;
      for (let i = 0; i < 24; i++) { const a = i * .71, d = ZM + (i * 97) % span; streaks.push([on(a, 529, d), on(a, 529, d + 15)]); }
      for (const col of wedges) for (let rail = 0; rail < 3; rail++) for (let b = 0; b <= deepest; b++) marks[rail].push(on(middleOf(col) + W / 2 - (10 * rail + 5) * STEP, RW, depthOf(b)));
      const chosen = model.nodes.get(selected);
      scenery.push(
        { lines: near, color: AMBER, alpha: .34, width: .8 },
        { lines: mid, color: AMBER, alpha: .2, width: .8 },
        { lines: far, color: AMBER, alpha: .1, width: .8 },
        { lines: twins, color: GREY, alpha: .14, width: .8 },
        { lines: seams, color: BROWN, alpha: .16, width: .7 },
        { lines: spokes, color: BROWN, alpha: .22, width: .8 },
        { lines: chosenSpoke ? [chosenSpoke] : [], color: palette.ink, alpha: .8, width: .8 },
        { lines: streaks, color: CYAN, alpha: .3, width: .5 },
        // What selecting lights: the selected thing's ring, and the two seams of the selected session's wedge.
        { lines: chosenRing >= 0 ? [round(chosenRing, RW, 48)] : [], color: CYAN, alpha: .6, width: .8 },
        { lines: !one && chosen && !chosen.folded && chosen.col >= 0 ? [seam(middleOf(chosen.col) + W / 2), seam(middleOf(chosen.col) - W / 2)] : [], color: BROWN, alpha: .5, width: .7 },
        { dots: marks[0], color: palette.cls.tool, alpha: .35, size: 1.2 },
        { dots: marks[1], color: palette.cls.subagent, alpha: .35, size: 1.2 },
        { dots: marks[2], color: palette.cls.resource, alpha: .35, size: 1.2 });
      for (let b = 0; b <= deepest; b++) if (NUMBERS[b]) scenery.push({ text: NUMBERS[b], at: [0, -depthOf(b), RW + 6], color: palette.accent, alpha: .7, size: 9, align: 'center' });
      for (const name of names) scenery.push(name);

      return {
        places, scenery,
        // The mouth, whatever is shown: the tunnel behind it needs no room, since from the axis the deep is always inside the rim.
        box: { min: [-RF, 0, -RF], max: [RF, 0, RF] },
        anchors: { mouth: [0, 0, 0] },                 // for the still backdrop; it never changes, so the backdrop is asked once
        center: [0, 0, 0],
        // The wheel flies along the axis, half a ring a notch: from well in front of the mouth to past the last ring.
        axis: { origin: [0, 0, 0], dir: [0, -1, 0], min: -1100, max: ZM + 8 * Z + 1820, step: Z / 2 },
        view: one ? { yaw: 0 } : undefined,            // a session's own tunnel opens at roll 0
        // The owner's selection of a session's thing turns its wedge to 3 o'clock, where the rim is clear of the page's overlays.
        focus: !one && chosen && !chosen.folded && chosen.col >= 0 ? { yaw: -middleOf(chosen.col) } : undefined,
        // A clash crosses the tunnel through its axis, between the depths of its two ends; every call is the default
        // line: straight for a tool and a touch, the arch to its port for an MCP call (a chord across the mouth).
        route(item, a, b) {
          if (item.kind !== 'clash') return null;
          const c = [0, (a.middle[1] + b.middle[1]) / 2, 0], points = [];
          for (let i = 0; i <= 14; i++) { const t = i / 14; points.push([0, 1, 2].map(k => (1 - t) * (1 - t) * a.middle[k] + 2 * (1 - t) * t * c[k] + t * t * b.middle[k])); }
          return points;
        }
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
