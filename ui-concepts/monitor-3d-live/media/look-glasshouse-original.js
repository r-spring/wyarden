/* Wyarden 3D monitor: the "Glasshouse original" look. 03 Glasshouse as the original drew it: pale daylight,
 * stacked glass floors with lift shafts, flat stepped chips in two colours only, a serif title.
 *
 * Adapted from Entridir (the Entridir repository, GPL v3), commit 63197c31,
 * nexus-3d/ui-concepts/nexus-worlds-29d4d1/modes-glass-synapse.js (palette line 64, floors lines 43-50,
 * environment lines 83-106, shapes lines 107-119), world.js (line 16: which type takes which of the two
 * colours) and worlds.css (lines 1 and 8: the page's lettering and panels).
 * Changed:
 * - The floors are the monitor's four (agents, MCP servers, tools, resources), not the original's six; each
 *   takes the colour of the original floor it stands for, and the lowest is the original's salmon.
 * - Nothing moves. The lift cars no longer circle: each stands still at its own height. The original also lifted
 *   an active agent (line 78) and its renderer turned the workspace, pulsed a ring under active nodes and ran
 *   dots along active calls; none of that is carried over.
 * - The original coloured a blocked node in its alert colour and a waiting one in its second colour. Here a
 *   state is only the mark beside the shape and the word in the caption; the classes keep the two colours.
 * - The original had no MCP server, URL or folded pile: an MCP server takes the original's integration slab
 *   (main / remote), a URL a smaller one, a file and a context the original's context chip, a pile the
 *   original's worktree plates.
 * - The title is 20 px, the most the bar holds (46 px in the original).
 * - The original lettered each node in its own colour. Here every caption keeps the page's dark teal: on this pale
 *   ground the original's two colours have a contrast of 4.1 and 2.2 to 1, under the 4.5 a caption must have
 *   (LOOKS.md), so palette.captionNode would change nothing and is left out.
 *
 * Shown as "Glass Tower"; its colours are the theme "Daylight" (themes.js), apart from the Glasshouse theme: two colours
 * only, and the salmon floor. The look keeps the original's flat chips (an agent is a three-step chip), lift shafts,
 * monospaced captions and a serif title.
 *
 * The look has a space of its own (LOOKS.md, "Spaces"): One tower. A storey is a session, counted from the bottom by
 * arrival; across a storey the resources' wing (left), the lift lobby with the agent and its subagents, and the tools'
 * wing (right). The MCP servers stand in the plant room underneath. A call runs under its storey's ceiling, an MCP call
 * down a lift shaft. A drag walks round the tower and the wheel rides the lift a storey at a time. The slabs, shafts,
 * cars, ticks and signs are the space's scenery; the backdrop keeps the still frame: the corner mullions, the plumb
 * line and the building's name. When a session is removed, the storeys above it come down one.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  // The original's palette (modes-glass-synapse.js line 64).
  const O = { bg: '#f1f4ee', panel: '#e7ede6', text: '#214c52', muted: '#6d8987', primary: '#287c83', secondary: '#83a99a', alert: '#cb735c' };
  // The original's floors (lines 44-49), bottom up, as the monitor's four: integration under the resources (salmon),
  // evidence + tools under the tools, coordination under the MCP servers, reasoning under the agents.
  const FLOOR = { resource: '#c56e53', tool: '#558e86', mcp: '#567e89', agent: '#287984' };
  const SHAFT = '#83a49f', CAR = '#4c9b91', PLUMB = '#87a5a2', SIGN = '#507b7c';      // lines 97-105
  // The scenery draws only in the palette it is handed (a theme may recolour it): these four are palette.decor, the
  // floors palette.floor, the mullions palette.line.

  const look = {
    id: 'glasshouse-original',
    name: 'Glass Tower',
    themeName: 'Daylight',                // its palette, as a theme any look can wear (themes.js)
    themes: ['glasshouse', 'nexus'], // with its own, the three themes it offers first
    theme: 'light',
    // Two colours for five classes, as in the original, and a tool and a task share one box: it claims neither rule.
    claims: {},
    // The original scene's labels (engine.js: Consolas, monospace), in capitals as its labels were.
    font: "Consolas, 'Liberation Mono', monospace",
    lineWidth: 1,
    glow: false,
    caption: text => text.toUpperCase(),
    palette: {
      bg: O.bg, panel: O.panel,
      line: '#c7d9ce',                    // worlds.css line 8: the borders of the glass page's buttons
      ink: O.text, caption: O.text, muted: O.muted, accent: O.primary,
      // world.js line 16: agent, tool, workspace and remote in the first colour; subagent, task, context and main in
      // the second. An MCP server is an integration and takes the first; a resource is context and takes the second.
      cls: { agent: O.primary, subagent: O.secondary, tool: O.primary, mcp: O.primary, resource: O.secondary },
      floor: FLOOR,
      // The marks. "Failed" and a clash take the original's alert; "needs you" an amber that the original did not
      // have (it had one alert colour, and the two marks must be told apart by more than shape on a pale floor).
      state: { needs: '#b87700', failed: O.alert, working: O.text, unclear: O.muted, idle: O.muted, done: O.secondary },
      clash: O.alert,
      // worlds.css line 8, .glass .viewport: linear-gradient(#f5f7f1, #e5ede4): daylight from above.
      ground: { shape: 'straight', from: [.5, 0], to: [.5, 1], stops: [[0, '#f5f7f1'], [1, '#e5ede4']] },
      // The scenery's own colours, most used first: the shafts, slab edges and doors; the signs, ticks and unlit
      // buttons; the cars and lit buttons; the plumb line.
      decor: [SHAFT, SIGN, CAR, PLUMB],
      // Flat chips over clear glass. The original's labels stood on a soft shadow of the background: a halo.
      fill: .24, solid: .9, floorFill: .035, floorLine: .42, post: .3, captionBack: 0, captionHalo: .9
    },
    // worlds.css: the page is Segoe UI (line 1, --sans; line 8, .glass), the title Georgia (line 8, 46px, #214c52),
    // the small headings Consolas 8px with .8px spacing (line 8, .glass .panel-label), corners of 3px (line 2).
    page: {
      ui: "'Segoe UI', Arial, sans-serif",
      titleFont: "Georgia, 'Times New Roman', serif", titleStyle: 'normal', titleWeight: '400', titleSize: '20px',
      titleSpacing: '0px', titleCase: 'none', titleColor: O.text,
      // The inspector's heading: .glass .node-title, 29px Georgia. The small labels: .glass .panel-label, 8px --mono.
      headFont: "Georgia, 'Times New Roman', serif", labelFont: "Consolas, 'Liberation Mono', monospace",
      labelSpacing: '.8px', labelCase: 'uppercase', radius: '3px'
    },
    /**
     * The tower's still frame (lines 84-105): the four corner mullions of the curtain wall, the plumb line at the east
     * facade and the building's name above the roof. From `scene.anchors` (the tower's foot, roof and front corner)
     * when the space gives them, else from `scene.bounds` alone. Each upright is cut into eight, so the near cut drops
     * a piece and not the whole edge.
     */
    backdrop(scene) {
      const { min, max } = scene.bounds, A = scene.anchors || {}, pal = this.palette;
      const ok = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
      const foot = ok(A.foot) ? A.foot : [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2];
      const corner = ok(A.corner) ? A.corner : [max[0], foot[1], max[2]];
      const cx = Math.abs(corner[0] - foot[0]), cz = Math.abs(corner[2] - foot[2]);
      const low = foot[1], high = ok(A.roof) ? A.roof[1] : max[1];
      const upright = (x, z) => { const out = []; for (let i = 0; i < 8; i++) out.push([[x, low + (high - low) * i / 8, z], [x, low + (high - low) * (i + 1) / 8, z]]); return out; };
      const mullions = [];
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) mullions.push(...upright(foot[0] + sx * cx, foot[2] + sz * cz));
      return [
        { lines: mullions, color: pal.line, alpha: pal.post, width: 1 },
        { lines: upright(foot[0] + cx + 30, foot[2]), color: E.decor(pal, 3), alpha: .24, width: .8 },
        // The building's name, above the back left of the roof (the original set it over the facade).
        { text: 'THE GLASSHOUSE', at: [foot[0] - cx - 10, high + 30, foot[2] + cz], color: E.decor(pal, 1), alpha: .7, size: 11, align: 'right' }
      ];
    },
    /** The original's chips (lines 112-118), set down on the floor: a three-step chip, a two-step chip, a flat box, a slab with a ring, plates. */
    mesh(key) {
      switch (key) {
        case 'agent': return S.merge(S.box(36, 6, 28), S.box(28, 3, 20, 9.5), S.box(16, 2, 12, 16));
        case 'subagent': return S.merge(S.box(22, 3, 18), S.box(13, 2, 10, 5.5));
        case 'tool': return S.box(26, 4, 20);
        case 'mcp': return S.merge(S.box(46, 4, 35), S.ring(14, 12, 'xz', 8));
        case 'resource.file': return S.merge(S.box(24, 2, 30), S.box(18, 1, 23, 3.5));
        case 'resource.url': return S.merge(S.box(30, 3, 24), S.ring(9, 12, 'xz', 6));
        case 'resource.context': return S.merge(S.box(24, 2, 30), S.box(18, 1, 23, 3.5));
        case 'stack': return S.merge(S.box(29, 1.5, 22), S.box(29, 1.5, 22, 5), S.box(29, 1.5, 22, 10));
      }
      throw new Error('Glasshouse original look: no mesh for "' + key + '"');
    }
  };

  /* ---------- the space: One tower ----------
   * World units, +y up, +z away from the starting camera. A storey is a session: its y is (rank + 1) * G * s, where
   * rank is the session's place in arrival order (model.sessions) among the sessions present, and s is 1.6 under
   * Separate. A column whose session has gone but which still holds a pile stands above every present storey. The
   * plant room is at y 0 and never rises. Across a storey: resources x <= -186 (left), the lobby |x| <= 62, tools
   * x >= 186 (right); three rows at z -62, 0, 62. The MCP servers stand in two rows of four in the plant room.
   * Slide out (Isolate) brings the storey forward by OUT and down to the first storey's height, beside the plant room.
   */
  const G = 120, BAY = 62, OUT = 360, SX = 124, CALL = 34, TOUCH = 26, PLANT_RUN = 30, FACADE = -380, X0 = -360, X1 = 360, Z0 = -100, Z1 = 100;
  const PLANT = [[-62, -62], [62, -62], [-62, 62], [62, 62], [-186, -62], [186, -62], [-186, 62], [186, 62], [0, 0]];
  const WINGS = [['resource', X0, -155], ['agent', -155, 155], ['tool', 155, X1]];
  const rect = (x0, x1, y, z0, z1) => [[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], [x0, y, z0]];
  /** Where a session's node stands across its storey, from its floor and slot (each wing mirrored about the lobby). */
  function across(n) {
    const slot = Math.max(0, Math.min(8, n.slot | 0)), b = slot % 3, r = Math.floor(slot / 3);
    if (n.floor === 'agent') return slot === 4 ? [0, 0] : slot === 8 ? [BAY, BAY] : [BAY * (b - 1), BAY * (r - 1)];
    const x = slot === 8 ? 5 * BAY : BAY * (3 + b), z = slot === 8 ? BAY : BAY * (r - 1);
    return n.floor === 'resource' ? [-x, z] : [x, z];
  }

  look.space = {
    id: 'tower',
    words: {
      isolate: { label: 'Slide out', title: 'Slide the selected session’s storey out of the tower' },
      separate: { label: 'Taller storeys', title: 'Raise the gap between storeys' },
      help: 'Arrow keys move the selection: Up and Down from storey to storey, Left and Right through a session’s ' +
        'agent, MCP servers, tools and resources. Page Up and Page Down step through everything, Home and End jump to ' +
        'the ends, Escape clears the selection, Enter slides the selected storey out, Ctrl+Enter opens the selected ' +
        'file or address. Drag to walk round the tower; Shift-drag rides the lift by hand. The wheel or plus and minus ' +
        'ride the lift a storey at a time; Ctrl+wheel or a pinch zooms. F frames everything, R goes back to the start. ' +
        'The list beside the scene holds the same items as text.'
    },
    camera: {
      start: { yaw: -0.50, pitch: 0.30 },          // a three-quarter view from the south-east: the tools' face and the front
      turn: 'free', tilt: [0.08, 1.10],            // below 0.08 the slabs collapse into lines; above 1.10 the storeys stack up
      drag: 'turn',                                // walks round the tower
      altDrag: 'slide',                            // rides the lift by hand, along layout.axis (upright on screen)
      wheel: 'step',                               // rides the lift from stop to stop; Ctrl+wheel and the pinch zoom
      select: 'focus'                              // the owner's selection takes the lift to its storey
    },
    walk: 'swap',                                  // the sessions lie one above another

    layout(input) {
      const { model, selected, isolated, separated, palette } = input, one = isolated != null, s = separated ? 1.6 : 1;
      // A floor's colour as the engine draws the floors (a theme may give none): palette.floor, else the class's.
      const FLOOR = {};
      for (const f of ['resource', 'tool', 'mcp', 'agent']) FLOOR[f] = (palette.floor && palette.floor[f]) || palette.cls[f];
      const SHAFT = E.decor(palette, 0), SIGN = E.decor(palette, 1), CAR = E.decor(palette, 2);

      // The storeys: present sessions by arrival, then any column that still holds a pile without its session.
      const rank = new Map();
      for (const [key, ses] of model.sessions) if (ses && model.columns[ses.col] === key && !rank.has(ses.col)) rank.set(ses.col, rank.size);
      const leftover = new Set();
      for (const n of model.nodes.values()) if (!n.folded && n.col >= 0 && !rank.has(n.col)) leftover.add(n.col);
      for (const c of [...leftover].sort((a, b) => a - b)) rank.set(c, rank.size);
      const storeyY = c => (rank.get(c) + 1) * G * s, storeys = [...rank.keys()].sort((a, b) => rank.get(a) - rank.get(b));
      const H = Math.max(1, rank.size) * G * s;
      const lift = one && rank.has(isolated) ? [0, G * s - storeyY(isolated), -OUT] : [0, 0, 0];     // the slid storey's move
      const shownCol = c => !one || c === isolated;

      // Places.
      const places = new Map();
      for (const n of model.nodes.values()) {
        if (n.folded) continue;
        if (n.col < 0) { const p = PLANT[Math.max(0, Math.min(8, n.slot | 0))]; places.set(n.id, { at: [p[0], 0, p[1]] }); continue; }
        if (!shownCol(n.col)) continue;
        const [x, z] = across(n);
        places.set(n.id, { at: [x + lift[0], storeyY(n.col) + lift[1], z + lift[2]] });
      }

      // Scenery. A level is a slab drawn in full: every shown storey (the slid one moved) and the plant room.
      const levels = [{ col: -1, y: 0, dz: 0 }];
      for (const c of storeys) if (shownCol(c)) levels.push({ col: c, y: storeyY(c) + lift[1], dz: lift[2] });
      const wing = { resource: [], agent: [], tool: [] }, under = [], grid = [], doors = [], unlit = [], lit = [], ticks = [];
      for (const L of levels) {
        const { y, dz } = L, z0 = Z0 + dz, z1 = Z1 + dz;
        if (L.col < 0) continue;
        for (const [w, x0, x1] of WINGS) wing[w].push(rect(x0, x1, y, z0, z1));
        wing.resource.push([[X0 - 20, y, z0], [X0 - 10, y, z0]], [[X0 - 15, y - 5, z0], [X0 - 15, y + 5, z0]]);
      }
      for (const L of levels) {
        const { y, dz } = L, z0 = Z0 + dz, z1 = Z1 + dz;
        under.push(rect(X0, X1, y - 3, z0, z1));
        for (const x of [-295, -205, -115, -25, 65, 155, 245, 335]) grid.push([[x, y, z0], [x, y, z1]]);
        for (const z of [-45, 45]) grid.push([[X0, y, z + dz], [X1, y, z + dz]]);
        for (const sx of [-SX, SX]) doors.push(rect(sx - 10, sx + 10, y, dz - 10, dz + 10));
      }
      // Open MCP calls: which shaft each runs down (by its server's side), the storey it comes from, and so where the
      // two cars stand (at the highest calling storey, else in the plant room) and which call buttons are lit.
      const shaftOf = id => { const p = places.get(model.visibleId(id)); return p && p.at[0] < 0 ? 0 : 1; };
      const car = [0, 0], calling = new Set();
      for (const link of model.links.values()) {
        if (!link || link.kind !== 'mcp') continue;
        const ses = model.sessions.get(link.session);
        if (!ses || !rank.has(ses.col) || !shownCol(ses.col)) continue;
        const k = shaftOf(link.to), y = storeyY(ses.col) + lift[1];
        if (y > car[k]) car[k] = y;
        calling.add(ses.col + '|' + k);
      }
      for (const L of levels) for (const k of [0, 1]) (L.col >= 0 && calling.has(L.col + '|' + k) ? lit : unlit).push([k ? 108 : -108, L.y + 10, L.dz - 10]);
      // Two shafts in the lobby, each doubled, cut per level so the near cut drops a piece, not the whole shaft.
      const shaft = [], shaft2 = [], towerLevels = [0, ...storeys.map(storeyY)];
      const cuts = [-3, ...towerLevels, H + 14];
      for (const sx of [-SX, SX]) for (let i = 0; i + 1 < cuts.length; i++) {
        shaft.push([[sx, cuts[i], 0], [sx, cuts[i + 1], 0]]);
        shaft2.push([[sx + 5, cuts[i], 5], [sx + 5, cuts[i + 1], 5]]);
      }
      if (one) for (const sx of [-SX, SX]) shaft.push([[sx, G * s + 14, -OUT], [sx, -3, -OUT]], [[sx, -3, -OUT], [sx, -3, Z0]]);
      for (const y of towerLevels) ticks.push([[X1 + 22, y, 0], [X1 + 38, y, 0]]);
      const cars = [];
      for (const k of [0, 1]) {
        const sx = k ? SX : -SX, y = car[k], dz = one && y > 0 ? -OUT : 0;
        cars.push(rect(sx - 8, sx + 8, y, dz - 8, dz + 8), rect(sx - 8, sx + 8, y + 12, dz - 8, dz + 8));
        for (const [ax, az] of [[-8, -8], [8, -8], [8, 8], [-8, 8]]) cars.push([[sx + ax, y, dz + az], [sx + ax, y + 12, dz + az]]);
      }

      // What selecting lights: the selected node's storey, or for a server every storey that called it and the plant room.
      const chosen = selected ? model.nodes.get(model.visibleId(selected)) || model.nodes.get(selected) : null;
      const light = { resource: [], agent: [], tool: [] }, lightUsed = { resource: [], agent: [], tool: [] }, plantLit = [];
      const lightStorey = (c, into) => {
        if (!rank.has(c) || !shownCol(c)) return;
        const y = storeyY(c) + lift[1], dz = lift[2];
        for (const [w, x0, x1] of WINGS) into[w].push(rect(x0, x1, y, Z0 + dz, Z1 + dz));
      };
      if (chosen && !chosen.folded && places.has(chosen.id)) {
        if (chosen.col >= 0) lightStorey(chosen.col, light);
        else {
          plantLit.push(rect(X0, X1, 0, Z0, Z1));
          if (chosen.usedBy && typeof chosen.usedBy.forEach === 'function') chosen.usedBy.forEach(key => { const ses = model.sessions.get(key); if (ses) lightStorey(ses.col, lightUsed); });
        }
      }
      // Under Slide out: the storeys not shown stay as a faint ghost tower; the one slid out is marked OUT.
      const ghost = [], vacated = [];
      if (one) for (const c of storeys) (c === isolated ? vacated : ghost).push(rect(X0, X1, storeyY(c), Z0, Z1));

      const scenery = [
        { lines: [rect(X0, X1, 0, Z0, Z1), [[X0 - 20, 0, Z0], [X0 - 10, 0, Z0]], [[X0 - 15, -5, Z0], [X0 - 15, 5, Z0]]], color: FLOOR.mcp, alpha: .42, width: 1.1 },
        { lines: wing.resource, color: FLOOR.resource, alpha: .42, width: 1.1 },
        { lines: wing.agent, color: FLOOR.agent, alpha: .42, width: 1.1 },
        { lines: wing.tool, color: FLOOR.tool, alpha: .42, width: 1.1 },
        { lines: under.concat(vacated), color: SHAFT, alpha: .14, width: .6 },
        { lines: ghost, color: SHAFT, alpha: .06, width: .6 },
        { lines: grid, color: FLOOR.tool, alpha: .1, width: .6 },
        { lines: doors, color: SHAFT, alpha: .4, width: .6 },
        { lines: shaft, color: SHAFT, alpha: .22, width: .7 },
        { lines: shaft2, color: SHAFT, alpha: .1, width: .6 },
        { lines: ticks, color: SIGN, alpha: .6, width: 1 },
        { lines: cars, color: CAR, alpha: .52, width: 1 },
        { lines: light.resource, color: FLOOR.resource, alpha: .8, width: 1.6 },
        { lines: light.agent, color: FLOOR.agent, alpha: .8, width: 1.6 },
        { lines: light.tool, color: FLOOR.tool, alpha: .8, width: 1.6 },
        { lines: lightUsed.resource, color: FLOOR.resource, alpha: .6, width: 1.6 },
        { lines: lightUsed.agent, color: FLOOR.agent, alpha: .6, width: 1.6 },
        { lines: lightUsed.tool, color: FLOOR.tool, alpha: .6, width: 1.6 },
        { lines: plantLit, color: FLOOR.mcp, alpha: .8, width: 1.6 },
        { dots: unlit, color: SIGN, alpha: .5, size: 1.5 },
        { dots: lit, color: CAR, alpha: 1, size: 1.5 }
      ];
      // The wing names along the back of the top storey shown, the plant room's name, and each storey's sign.
      const topY = levels.reduce((m, L) => Math.max(m, L.y), 0), topZ = levels.find(L => L.y === topY).dz + Z1;
      if (levels.length > 1) for (const [text, x] of [['RESOURCES', -257], ['LIFTS', 0], ['TOOLS', 257]]) scenery.push({ text, at: [x, topY, topZ], color: SIGN, alpha: .7, size: 9, align: 'center' });
      scenery.push({ text: look.caption('Plant room  MCP servers'), at: [X0, 0, Z0], color: FLOOR.mcp, alpha: 1, size: 10, align: 'left' });
      if (one && rank.has(isolated)) scenery.push({ text: 'OUT', at: [X0, storeyY(isolated), Z0], color: palette.muted, alpha: 1, size: 10, align: 'left' });
      for (const L of levels) {
        if (L.col < 0) continue;
        const key = model.columns[L.col], agent = key != null ? model.nodes.get('a:' + key) : null;
        const space = agent && typeof agent.space === 'string' ? agent.space.trim() : '', n = rank.get(L.col) + 1;
        const words = space ? n + '  ' + space : 'Storey ' + n;
        scenery.push({ label: words.length > 40 ? words.slice(0, 39) + '…' : words, at: [X0, L.y, Z0 + L.dz], end: [X1, L.y, Z0 + L.dz], kind: 'name' });
      }

      const chosenY = chosen && places.has(chosen.id) ? places.get(chosen.id).at[1] : null;
      return {
        places, scenery,
        box: one ? { min: [X0, -3, Z0 - OUT], max: [X1, G * s + 40, Z1] } : { min: [X0, -3, Z0], max: [X1, H + 40, Z1] },
        anchors: { foot: [0, 0, 0], roof: [0, H, 0], corner: [X1, 0, Z1] },
        // The lift: its stops are the plant room and every storey (the drawer under Slide out); landing on one comes close.
        axis: one
          ? { origin: [0, 20, -180], dir: [0, 1, 0], min: 0, max: G * s, step: G * s, stops: [0, G * s], distance: 700 }
          : { origin: [0, 20, 0], dir: [0, 1, 0], min: 0, max: H, step: G * s, stops: [0, ...storeys.map(storeyY)], distance: 700 },
        // The owner's selection takes the lift to its storey (the plant room for a server); turn, tilt and distance stay.
        focus: !one && chosenY != null ? { target: [0, chosenY + 20, 0] } : undefined,
        route(item, a, b) {
          const run = (e, h) => [e.at[0], h, e.at[2]], sz = one ? -OUT : 0;
          if (item.kind === 'clash') {
            return { points: [a.middle, [FACADE, a.middle[1], a.at[2]], [FACADE, (a.middle[1] + b.middle[1]) / 2, (a.at[2] + b.at[2]) / 2], [FACADE, b.middle[1], b.at[2]], b.middle], weight: 1 };
          }
          if (item.kind === 'tool') return [a.middle, run(a, a.at[1] + CALL), run(b, a.at[1] + CALL), b.middle];
          if (item.kind === 'mcp') {
            const sx = b.at[0] < 0 ? -SX : SX, p = b.port || b.middle, y = a.at[1] + CALL;
            return [a.middle, run(a, y), [sx, y, sz], [sx, PLANT_RUN, sz], ...(one ? [[sx, PLANT_RUN, Z0]] : []), [p[0], PLANT_RUN, p[2]], p];
          }
          if (a.node && a.node.col < 0) {
            // A touch from a server: up its shaft to the storey of the resource.
            const sx = a.at[0] < 0 ? -SX : SX, y = b.at[1] + TOUCH;
            return [a.middle, run(a, PLANT_RUN), ...(one ? [[sx, PLANT_RUN, Z0]] : []), [sx, PLANT_RUN, sz], [sx, y, sz], run(b, y), b.middle];
          }
          return [a.middle, run(a, a.at[1] + TOUCH), run(b, a.at[1] + TOUCH), b.middle];
        }
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
