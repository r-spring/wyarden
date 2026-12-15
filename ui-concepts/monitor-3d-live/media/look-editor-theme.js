/* Wyarden 3D monitor: the "Editor theme" look. The Entomatical board's own skin (F52): no colours of its own.
 *
 * Adapted from the Entomatical repository (GPL v3, the same owner), media/board.css as it stood in this repository at
 * commit 0a8c20c (git show 0a8c20c:media/board.css): lines 1 to 33 (the tokens, the status colours, the provider colours
 * and their light-theme shades), lines 132 to 147 (a card's status stripe and provider edge) and lines 275 to 283 (chips).
 * The meshes are the plain wireframes of look-nexus.js, which adapts them from Entridir (GPL v3), commit 63197c31,
 * nexus-3d/ui-concepts/nexus-lattice-29d4d1/scene.js.
 *
 * Taken as they are: every colour is the editor's theme variable that board.css reads (--vscode-foreground for text,
 * --vscode-descriptionForeground for quiet text, --vscode-widget-border then --vscode-panel-border for lines,
 * --vscode-editorWidget-background for a card's surface, --vscode-font-family for the lettering, the --vscode-charts-*
 * colours for status), with board.css's own fall-backs (#3794ff, #d18616, #89d185); the four provider colours and their
 * light-theme shades (lines 22 and 29); 4 px corners (--radius); no glow; thin lines.
 * Changed: a flat page gives no shapes, so the shapes are NEXUS's wireframes. The board coloured cards by status: here
 * the status colours are the marks' colours (running blue for working, needs input orange for needs, queued's quiet
 * text for unclear, done's disabled text for idle, review green for done), and the classes take the other --vscode-charts-* colours: agent blue, subagent purple,
 * tool yellow, MCP server orange, resource the quiet text colour (as the board's queued cards and chips). Agents and
 * subagents take their provider's colour, as a card's 2 px top edge does. Light or dark is worked out from the editor's
 * background, because a look reads variables only, not the body's vscode-light class. The lines' last fall-back is a
 * real grey instead of board.css's `transparent`, so the table's lines still show. The editor background is the
 * backdrop: the look has no backdrop of its own. Fall-backs that board.css does not name are VS Code's default dark
 * and light theme values, from memory.
 *
 * The look has a space of its own (LOOKS.md, "Spaces"): "Board", the board's status columns laid on a table seen from
 * its near edge. Six lane columns cross the table left to right in the model's state order (needs you, failed, working,
 * unclear, idle, done). Each session is a card on its own track in depth, fixed by its column; the lane column it
 * stands in is its agent's state, so a card jumps sideways when that state changes, and nothing else moves. In the card
 * the agent's cell, the tools and the resources lie side by side, each the model's own 3 x 3 slots. The MCP servers
 * stand on a rail along the far edge. Places come from a node's address and its agent's state only.
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  /** The fixed fall-backs: board.css's own where it names one, else VS Code's default dark and light themes. */
  const FALL = {
    dark: {
      bg: '#1e1e1e', fg: '#cccccc', ink: '#d4d4d4', muted: '#9d9d9d', disabled: '#8b8b8b', line: '#454545', surface: '#252526',
      focus: '#007fd4', error: '#f48771', font: "'Segoe WPC', 'Segoe UI', system-ui, sans-serif",
      blue: '#3794ff', orange: '#d18616', green: '#89d185', yellow: '#cca700', purple: '#b180d7', red: '#f14c4c'
    },
    light: {
      bg: '#ffffff', fg: '#616161', ink: '#3b3b3b', muted: '#717171', disabled: '#8b8b8b', line: '#c8c8c8', surface: '#f3f3f3',
      focus: '#0090f1', error: '#a1260d', font: "'Segoe WPC', 'Segoe UI', system-ui, sans-serif",
      blue: '#1a85ff', orange: '#d18616', green: '#388a34', yellow: '#bf8803', purple: '#652d90', red: '#e51400'
    }
  };
  /** board.css lines 22 and 29: the provider colours, and their darker shades on light themes. */
  const PROVIDER = {
    dark: { claude: '#d97757', codex: '#4fa8ff', grok: '#3fa95a', antigravity: '#b392f0', gemini: '#2ec4b6' },
    light: { claude: '#b5512a', codex: '#0069a8', grok: '#1a7f37', antigravity: '#7e4fc9', gemini: '#00838f' }
  };

  /** Relative luminance of a CSS colour (#rgb, #rgba, #rrggbb, #rrggbbaa, rgb(), rgba()), or null when it cannot be read. */
  function luminance(text) {
    const s = String(text || '').trim().toLowerCase();
    let rgb = null, m;
    if ((m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s))) {
      const h = m[1].length <= 4 ? m[1].split('').map(c => c + c).join('') : m[1];
      rgb = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
    } else if ((m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(s))) rgb = [m[1], m[2], m[3]].map(Number);
    if (!rgb || !rgb.every(Number.isFinite)) return null;
    const lin = v => { const c = Math.min(255, v) / 255; return c <= .03928 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4); };
    return .2126 * lin(rgb[0]) + .7152 * lin(rgb[1]) + .0722 * lin(rgb[2]);
  }

  function isInvisible(text) {
    const s = String(text || '').trim().toLowerCase();
    if (!s || s === 'transparent') return true;
    const hex = /^#([0-9a-f]{4}|[0-9a-f]{8})$/.exec(s);
    if (hex) {
      const a = hex[1].length === 4 ? parseInt(hex[1][3] + hex[1][3], 16) : parseInt(hex[1].slice(6, 8), 16);
      return a === 0;
    }
    const fn = /^(?:rgba|hsla)\([^,]+,[^,]+,[^,]+,\s*([\d.]+)%?\s*\)$|^(?:rgb|hsl)\([^/]+\/\s*([\d.]+)%?\s*\)$/.exec(s);
    if (fn) return Number(fn[1] ?? fn[2]) === 0;
    return false;
  }

  /** The whole look from the editor's variables: every value from `read` and the constants, never from what was there before. */
  function build(read) {
    const bg = read('--vscode-editor-background', FALL.dark.bg), lum = luminance(bg);
    const kind = lum !== null && lum > .179 ? 'light' : 'dark', f = FALL[kind];
    const fg = read('--vscode-foreground', f.fg), muted = read('--vscode-descriptionForeground', f.muted);
    const chart = name => read('--vscode-charts-' + name, f[name]);
    const pickVisible = (...names) => {
      for (const name of names) {
        const v = read(name, '');
        if (v && !isInvisible(v)) return v;
      }
      return f.line;
    };
    const line = pickVisible('--vscode-widget-border', '--vscode-panel-border', '--vscode-contrastBorder');
    const font = read('--vscode-font-family', f.font);
    return {
      theme: kind,
      font,
      palette: {
        bg, panel: read('--vscode-editorWidget-background', f.surface), line,
        ink: read('--vscode-editor-foreground', f.ink), caption: fg, muted, accent: read('--vscode-focusBorder', f.focus),
        cls: { agent: chart('blue'), subagent: chart('purple'), tool: chart('yellow'), resource: muted, mcp: chart('orange') },
        provider: Object.assign({}, PROVIDER[kind]),
        // The floor agents stand on: the text colour, so that no provider's colour runs into it.
        floor: { agent: fg },
        // board.css lines 17 to 21: running blue, needs input orange, queued the quiet text, done the disabled text, review green.
        state: {
          needs: chart('orange'), failed: chart('red'), working: chart('blue'),
          unclear: muted, idle: read('--vscode-disabledForeground', f.disabled), done: chart('green')
        },
        clash: read('--vscode-errorForeground', f.error),
        fill: .06, solid: .9, floorFill: 0, floorLine: .5, post: .4, captionBack: 0, captionHalo: .85
      },
      page: {
        ui: font, headFont: font, titleFont: font, titleStyle: 'normal', titleWeight: '600', titleSize: '13px',
        titleSpacing: '0px', titleCase: 'none', titleColor: fg, labelSpacing: '0px', labelCase: 'none', radius: '4px'
      }
    };
  }
  const start = build((name, fallback) => fallback);

  const look = {
    id: 'editor-theme',
    name: 'Board',
    themeName: 'Editor colours',                // its palette, as a theme any look can wear (themes.js)
    themes: ['nexus', 'paper'],      // with its own, the three themes it offers first
    theme: start.theme,
    // Five classes in five chart colours with NEXUS's five silhouettes; the board's four provider colours.
    claims: { classes: true, providers: true },
    font: start.font,
    lineWidth: 1,                        // the board's 1 px borders
    glow: false,
    captionSize: 11,                     // --fs-small
    caption: text => text,               // the board keeps the text's own case
    palette: start.palette,
    page: start.page,
    // Sets of the editor's variables, from memory: VS Code's Dark Modern and Light Modern themes.
    samples: {
      dark: {
        '--vscode-editor-background': '#1f1f1f', '--vscode-editor-foreground': '#cccccc', '--vscode-foreground': '#cccccc',
        '--vscode-descriptionForeground': '#9d9d9d', '--vscode-disabledForeground': '#cccccc80', '--vscode-widget-border': '#313131',
        '--vscode-panel-border': '#2b2b2b', '--vscode-editorWidget-background': '#202020', '--vscode-focusBorder': '#0078d4',
        '--vscode-errorForeground': '#f85149', '--vscode-font-family': '"Segoe WPC", "Segoe UI", sans-serif',
        '--vscode-charts-blue': '#3794ff', '--vscode-charts-orange': '#d18616', '--vscode-charts-green': '#89d185',
        '--vscode-charts-yellow': '#cca700', '--vscode-charts-purple': '#b180d7', '--vscode-charts-red': '#f14c4c'
      },
      light: {
        '--vscode-editor-background': '#ffffff', '--vscode-editor-foreground': '#3b3b3b', '--vscode-foreground': '#3b3b3b',
        '--vscode-descriptionForeground': '#3b3b3b', '--vscode-disabledForeground': '#8f8f8f', '--vscode-widget-border': '#e5e5e5',
        '--vscode-panel-border': '#e5e5e5', '--vscode-editorWidget-background': '#f8f8f8', '--vscode-focusBorder': '#005fb8',
        '--vscode-errorForeground': '#f85149', '--vscode-font-family': '"Segoe WPC", "Segoe UI", sans-serif',
        '--vscode-charts-blue': '#1a85ff', '--vscode-charts-orange': '#d18616', '--vscode-charts-green': '#388a34',
        '--vscode-charts-yellow': '#bf8803', '--vscode-charts-purple': '#652d90', '--vscode-charts-red': '#e51400'
      }
    },
    /** The editor's colours and font, each time the look is applied and when the editor's theme changes. */
    fromPage(read) {
      const now = build(read);
      this.theme = now.theme; this.font = now.font; this.palette = now.palette; this.page = now.page;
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
      throw new Error('Editor theme look: no mesh for "' + key + '"');
    }
  };

  /* ---------- the space: Board ----------
   * World y is up, the viewer stands at -z looking along +z. Lane r's line is at x = r * LP - 16, and a card in lane r
   * has its left edge at X0 = r * LP: lanes are steps, not containers, so a card's body runs on over the lanes to its
   * right. Two cards never meet, because each session has a track of its own in depth: Z0 = Z1 + CT * c for column c,
   * column 0 nearest the viewer, later columns farther back. The MCP servers stand on a rail along the near edge, in front
   * of column 0, so a session that arrives moves neither the rail nor another card; the lane headings stand along the far
   * edge. Inside a card the blocks k = 0 (agent floor), 1 (tools), 2 (resources) lie side by side in x; a slot's row 0
   * is nearest the viewer. A lane a full card wide would make the table about 4,400 units wide, and every node too small
   * at the start for the engine's captions. */
  const M = typeof module !== 'undefined' && module.exports ? require('./model.js') : root.MonitorModel;
  const K = E.spaceKit;
  const SP = 64, B = 192, TD = 256, CT = 340, ZRAIL = 0, Z1 = 120, XMIN = -80, DOCK = -1;
  const dims = separated => { const G = separated ? 64 : 16, TW = 640 + 2 * G, LP = separated ? 360 : 260; return { G, TW, LP, WIDTH: 5 * LP + TW }; };
  const BLOCK = { agent: 0, tool: 1, resource: 2 };
  const LANES = Object.keys(M.STATES).filter(k => M.STATES[k].rank <= 5).sort((a, b) => M.STATES[a].rank - M.STATES[b].rank);
  const agentOf = (model, col) => { const key = model.columns[col]; return key != null ? model.nodes.get('a:' + key) || null : null; };
  /** A column's lane: its agent's state rank; a column with no agent (a leftover pile) is done, a state outside the six idle. */
  const laneOf = (model, col) => {
    const a = agentOf(model, col);
    if (!a) return 5;
    const st = M.STATES[a.status];
    return st && st.rank <= 5 ? st.rank : 4;
  };
  /** A card's outline: the rectangle with its corners cut by c (board.css's 4 px radius), one closed polyline. */
  const octagon = (x0, z0, x1, z1, c) => [[x0 + c, 0, z0], [x1 - c, 0, z0], [x1, 0, z0 + c], [x1, 0, z1 - c], [x1 - c, 0, z1],
    [x0 + c, 0, z1], [x0, 0, z1 - c], [x0, 0, z0 + c]];
  const closed = poly => poly.concat([poly[0]]);
  const titleOf = a => { if (!a) return ''; for (const k of ['space', 'title', 'root']) if (typeof a[k] === 'string' && a[k].trim()) return a[k].trim(); return ''; };
  const mod4 = c => ((c % 4) + 4) % 4;

  look.space = {
    id: 'board',
    walk: 'swap',                       // the sessions lie one behind another: Up and Down walk across the cards
    words: {
      isolate: { label: 'One tray', title: "The selected session's card alone, with the MCP servers in front of it" },
      separate: { label: 'Wide lanes', title: "Wider steps between the six state columns, and wider gaps between a card's three blocks" },
      help: "Arrows move the selection: Up and Down walk one kind of thing across the cards, Left and Right go along a card " +
        "from its agent to the MCP servers, tools and resources. Page Up and Page Down step through everything, Home and End " +
        "jump to the ends, Escape clears the selection, Enter shows the selected session's card alone. " +
        "Choosing something pans to it. Shift with Left or Right moves one column, and Shift with Up or Down pans. " +
        "Plus and minus zoom, F frames the table, R resets the view. The list beside the scene holds the " +
        "same items as text."
    },
    camera: {
      start: { yaw: 0, pitch: 0.95 },   // square to the table, from its near edge
      turn: 'locked', tilt: [0.70, 1.40],
      drag: 'ground', altDrag: 'turn',  // the alternate touch or pen drag tilts
      wheel: 'zoom', zoom: [300, 9000],
      select: 'focus'                   // the owner's selection pans to the card's middle; turn, tilt and distance kept
    },

    layout(input) {
      const { model, selected, isolated, separated } = input, d = dims(separated), iso = isolated != null;
      const pal = input.palette || look.palette;
      const shown = n => !iso || n.col === isolated || n.col === DOCK;
      const trayOf = col => (iso ? { X0: 0, Z0: Z1 } : { X0: laneOf(model, col) * d.LP, Z0: Z1 + CT * col });
      const serverX = q => (iso ? d.TW / 2 + 80 * (q - 4) : d.WIDTH * (q + 0.5) / 9);
      const rideZ = col => ZRAIL + 48 + 4 * mod4(col);
      const gutterX = (X0, col) => X0 - 28 - 4 * mod4(col);
      const spot = (X0, Z0, k, slot) => [X0 + 64 + k * (B + d.G) + SP * (slot % 3), 0, Z0 + 64 + SP * Math.floor(slot / 3)];

      // Places: walk the nodes, so a leftover pile in a freed column is placed too.
      const places = new Map(), trays = new Set();
      let top = -1;
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n)) continue;
        if (n.col === DOCK) { places.set(n.id, { at: [serverX(n.slot), 0, ZRAIL] }); continue; }
        const k = BLOCK[n.floor];
        if (k === undefined || !(n.col >= 0)) continue;
        const { X0, Z0 } = trayOf(n.col);
        places.set(n.id, { at: spot(X0, Z0, k, n.slot) });
        trays.add(n.col); if (n.col > top) top = n.col;
      }
      if (iso && isolated >= 0) trays.add(isolated);
      const nT = Math.max(4, top + 1), XMAX = d.WIDTH + 48, HZ = Z1 + CT * nT + 60;
      const box = iso ? { min: [-60, 0, ZRAIL - 100], max: [d.TW + 60, 80, Z1 + TD + 120] }
        : { min: [XMIN, 0, ZRAIL - 100], max: [XMAX, 80, HZ + 40] };

      // Scenery, in drawing order.
      const scenery = [], cols = [...trays].sort((a, b) => a - b);
      const frame = [], tracks = [], fills = [], edges = [], rules = [], dots = [], byKind = new Map(), labels = [];
      const RZ0 = Z1 + TD + 24, RZ1 = RZ0 + 40;                         // Isolate's lane ruler, behind the card
      if (!iso) {
        const z0 = box.min[2], z1 = box.max[2], cards = cols.map(trayOf);
        frame.push(closed([[XMIN, 0, z0], [XMAX, 0, z0], [XMAX, 0, z1], [XMIN, 0, z1]]));
        // The lane lines, broken where a card lies over them (a card is a step that runs on over the lanes to its right).
        for (let r = 1; r <= 5; r++) {
          const x = r * d.LP - 16, cuts = cards.filter(c => x >= c.X0 - 4 && x <= c.X0 + d.TW + 4).map(c => [c.Z0 - 4, c.Z0 + TD + 4]).sort((a, b) => a[0] - b[0]);
          let from = ZRAIL + 40;
          for (const [a, b] of cuts) { if (a > from) frame.push([[x, 0, from], [x, 0, a]]); from = Math.max(from, b); }
          if (z1 > from) frame.push([[x, 0, from], [x, 0, z1]]);
        }
        for (const z of [ZRAIL - 36, ZRAIL + 36]) frame.push([[XMIN, 0, z], [XMAX, 0, z]]);
        for (let q = 0; q <= 8; q++) frame.push([[serverX(q), 0, ZRAIL + 36], [serverX(q), 0, ZRAIL + 42]]);
      } else {
        for (const z of [ZRAIL - 36, ZRAIL + 36]) frame.push([[-40, 0, z], [d.TW + 40, 0, z]]);
        for (const z of [RZ0, RZ1]) frame.push([[0, 0, z], [d.TW, 0, z]]);
        for (let r = 0; r <= 6; r++) frame.push([[r * d.TW / 6, 0, RZ0], [r * d.TW / 6, 0, RZ1]]);
      }
      const trackOf = (X0, Z0) => [[[XMIN, 0, Z0 + 128], [X0 - 8, 0, Z0 + 128]], [[X0 + d.TW + 8, 0, Z0 + 128], [XMAX, 0, Z0 + 128]]];
      for (const col of cols) {
        const { X0, Z0 } = trayOf(col), oct = octagon(X0, Z0, X0 + d.TW, Z0 + TD, 4), agent = agentOf(model, col);
        if (!iso) tracks.push(...trackOf(X0, Z0));
        fills.push(oct); edges.push(closed(oct));
        if (agent && pal.provider && pal.provider[agent.kind]) {
          if (!byKind.has(agent.kind)) byKind.set(agent.kind, []);
          byKind.get(agent.kind).push([[X0 + 4, 0, Z0 + TD], [X0 + d.TW - 4, 0, Z0 + TD]]);
        }
        rules.push([[X0 + 12, 0, Z0 + 24], [X0 + 12, 0, Z0 + TD - 24]]);
        for (let k = 0; k < 3; k++) for (let s = 0; s < 9; s++) dots.push(spot(X0, Z0, k, s));
        const name = titleOf(agent);
        if (name) labels.push({ label: name, at: [X0 + 10, 0, Z0 - 6], end: [X0 + d.TW - 10, 0, Z0 - 6], kind: 'name' });
      }
      const push = item => { if ((item.lines || item.fill || item.dots).length) scenery.push(item); };
      push({ lines: frame, color: pal.line, alpha: pal.floorLine, width: 1 });
      push({ lines: tracks, color: pal.line, alpha: pal.post, width: .7, dash: [2, 6] });
      push({ fill: fills, color: pal.panel, alpha: .35 });
      push({ lines: edges, color: pal.line, alpha: .9, width: 1 });
      for (const [kind, lines] of byKind) push({ lines, color: pal.provider[kind], alpha: 1, width: 2 });
      push({ lines: rules, color: pal.muted, alpha: .6, width: 2 });
      push({ dots, color: pal.line, alpha: .6, size: 1 });

      // The selection: its card outlined again; for a server, the tracks of the sessions that use it.
      const sel = selected ? model.nodes.get(model.visibleId(selected)) || model.nodes.get(selected) : null;
      if (sel && places.has(sel.id)) {
        if (sel.col >= 0) {
          const { X0, Z0 } = trayOf(sel.col);
          push({ lines: [closed(octagon(X0, Z0, X0 + d.TW, Z0 + TD, 4))], color: pal.ink, alpha: 1, width: 2 });
        } else if (!iso && sel.cls === 'mcp' && sel.usedBy) {
          const used = [];
          for (const key of sel.usedBy) {
            const col = model.columns.indexOf(key);
            if (col >= 0 && trays.has(col)) { const { X0, Z0 } = trayOf(col); used.push(...trackOf(X0, Z0)); }
          }
          push({ lines: used, color: pal.cls.mcp, alpha: .6, width: 1.2 });
        }
      }
      if (iso && isolated >= 0) {
        const r = laneOf(model, isolated), xa = r * d.TW / 6, xb = (r + 1) * d.TW / 6;
        push({ lines: [closed([[xa, 0, RZ0], [xb, 0, RZ0], [xb, 0, RZ1], [xa, 0, RZ1]])], color: pal.ink, alpha: 1, width: 1.5 });
      }

      // Words: the lane headings with their counts (or the ruler's words), the rail's title, the cards' titles. Headings
      // and the rail's title are labels, so the captions keep clear of them; a heading carries its count, as board.css's.
      const cap = text => look.caption(text);
      if (!iso) {
        const count = [0, 0, 0, 0, 0, 0];
        model.columns.forEach((key, col) => { if (key != null && agentOf(model, col)) count[laneOf(model, col)]++; });
        LANES.forEach((s, r) => scenery.push({ label: cap(M.STATES[s].name) + ' ' + count[r], at: [r ? r * d.LP : XMIN + 8, 0, HZ],
          end: [r < 5 ? (r + 1) * d.LP - 16 : XMAX, 0, HZ], kind: 'title', color: pal.caption }));
        scenery.push({ label: 'MCP servers', at: [XMIN + 16, 0, ZRAIL - 46], kind: 'title', color: pal.caption });
      } else {
        LANES.forEach((s, r) => scenery.push({ text: cap(M.STATES[s].name), at: [r * d.TW / 6 + d.TW / 12, 0, (RZ0 + RZ1) / 2], color: pal.muted, alpha: 1, size: 9, align: 'center' }));
        scenery.push({ label: 'MCP servers', at: [-40, 0, ZRAIL - 46], kind: 'title', color: pal.caption });
      }
      scenery.push(...labels);

      // The owner's selection pans the view to the selected card's middle, or to the server on the rail.
      let focus;
      if (sel && places.has(sel.id)) {
        if (sel.col === DOCK) focus = { target: [serverX(sel.slot), 40, ZRAIL] };
        else { const { X0, Z0 } = trayOf(sel.col); focus = { target: [X0 + d.TW / 2, 40, Z0 + 128] }; }
      }

      return {
        places, box, scenery, focus,
        // Shift+Left and Shift+Right move the view one lane column.
        axis: { origin: [0, 40, 0], dir: [1, 0, 0], min: box.min[0], max: box.max[0], step: d.LP },
        // A call runs at y 4 under the meshes, at right angles: a tool call by the card's front gutter, a touch by its back
        // gutter, an MCP call out of the card's front, down the gutter left of the card and along the rail to the port.
        // A clash is an arch lifted by its length.
        route(item, a, b) {
          const pa = places.get(a.id), pb = places.get(b.id);
          if (!pa || !pb) return null;
          const xa = pa.at[0], za = pa.at[2], xb = pb.at[0], zb = pb.at[2], ca = a.node && a.node.col, cb = b.node && b.node.col;
          if (item.kind === 'clash') {
            const lift = 60 + 0.1 * Math.hypot(b.middle[0] - a.middle[0], b.middle[2] - a.middle[2]);
            return { points: K.archAlong(a.middle, b.middle, lift, [0, 1, 0]) };
          }
          if (item.kind === 'tool' && ca >= 0 && ca === cb) {
            const { Z0 } = trayOf(ca);
            return [a.middle, [xa + 32, 4, za], [xa + 32, 4, Z0 + 24], [xb - 32, 4, Z0 + 24], [xb - 32, 4, zb], b.middle];
          }
          if (item.kind === 'touch' && ca >= 0 && ca === cb) {
            const { Z0 } = trayOf(ca);
            return [a.middle, [xa + 32, 4, za], [xa + 32, 4, Z0 + 232], [xb - 32, 4, Z0 + 232], [xb - 32, 4, zb], b.middle];
          }
          if (item.kind === 'touch' && ca === DOCK && cb >= 0) {
            const { X0, Z0 } = trayOf(cb), g = gutterX(X0, cb), rz = rideZ(cb);
            return [a.middle, [xa, 4, rz], [g, 4, rz], [g, 4, Z0 + 12], [xb + 32, 4, Z0 + 12], [xb + 32, 4, zb], b.middle];
          }
          if (item.kind === 'mcp' && ca >= 0 && cb === DOCK) {
            const { X0, Z0 } = trayOf(ca), g = gutterX(X0, ca), rz = rideZ(ca), P = b.port || b.middle;
            return [a.middle, [xa - 32, 4, za], [xa - 32, 4, Z0 + 12], [g, 4, Z0 + 12], [g, 4, rz], [P[0], 4, rz], [P[0], 24, P[2]], P];
          }
          return null;
        }
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
