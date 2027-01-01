/* Wyarden 3D monitor: Board (Editor theme) look. Skin adapted from Entomatical (GPL v3, 0a8c20c, board.css); meshes from Entridir (GPL v3, 63197c31). */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const E = inNode ? require('./engine.js') : root.MonitorEngine;
  const M = inNode ? require('./model.js') : root.MonitorModel;
  const S = E.shapes, K = E.spaceKit;

  const FALL = {
    dark: { bg: '#1e1e1e', fg: '#cccccc', ink: '#d4d4d4', muted: '#9d9d9d', disabled: '#8b8b8b', line: '#454545', surface: '#252526', focus: '#007fd4', error: '#f48771', font: "'Segoe WPC', 'Segoe UI', system-ui, sans-serif", blue: '#3794ff', orange: '#d18616', green: '#89d185', yellow: '#cca700', purple: '#b180d7', red: '#f14c4c' },
    light: { bg: '#ffffff', fg: '#616161', ink: '#3b3b3b', muted: '#717171', disabled: '#8b8b8b', line: '#c8c8c8', surface: '#f3f3f3', focus: '#0090f1', error: '#a1260d', font: "'Segoe WPC', 'Segoe UI', system-ui, sans-serif", blue: '#1a85ff', orange: '#d18616', green: '#388a34', yellow: '#bf8803', purple: '#652d90', red: '#e51400' }
  };
  const PROVIDER = {
    dark: { claude: '#d97757', codex: '#4fa8ff', grok: '#3fa95a', antigravity: '#b392f0', gemini: '#2ec4b6' },
    light: { claude: '#b5512a', codex: '#0069a8', grok: '#1a7f37', antigravity: '#7e4fc9', gemini: '#00838f' }
  };
  function lumOf(text) {
    const s = String(text || '').trim().toLowerCase();
    let rgb = null, m;
    if ((m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s))) { const h = m[1].length <= 4 ? m[1].split('').map(c => c + c).join('') : m[1]; rgb = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)); }
    else if ((m = /^rgba?\(\s*([\d.]+)(%?)[\s,]+([\d.]+)(%?)[\s,]+([\d.]+)(%?)/.exec(s))) rgb = [[m[1], m[2]], [m[3], m[4]], [m[5], m[6]]].map(([v, p]) => (p ? Number(v) * 2.55 : Number(v)));
    if (!rgb || !rgb.every(Number.isFinite)) return null;
    const lin = v => { const c = Math.min(255, v) / 255; return c <= .03928 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4); };
    return .2126 * lin(rgb[0]) + .7152 * lin(rgb[1]) + .0722 * lin(rgb[2]);
  }
  function isInvisible(text) {
    const s = String(text || '').trim().toLowerCase();
    if (!s || s === 'transparent') return true;
    const hex = /^#([0-9a-f]{4}|[0-9a-f]{8})$/.exec(s);
    if (hex) return parseInt(hex[1].length === 4 ? hex[1][3] + hex[1][3] : hex[1].slice(6, 8), 16) === 0;
    const fn = /^(?:rgba|hsla)\([^,]+,[^,]+,[^,]+,\s*([\d.]+)%?\s*\)$|^(?:rgba?|hsla?)\([^/]+\/\s*([\d.]+)%?\s*\)$/.exec(s);
    return !!fn && Number(fn[1] ?? fn[2]) === 0;
  }
  // Entomatica (--ea-*) first, then the editor (--vscode-*), then the built-in fall-backs.
  function build(read) {
    const bg = read('--ea-bg', read('--vscode-editor-background', FALL.dark.bg)), lum = lumOf(bg), eaKind = read('--ea-kind', '');
    const kind = eaKind === 'light' || eaKind === 'dark' ? eaKind : lum !== null && lum > .179 ? 'light' : 'dark', f = FALL[kind];
    const fg = read('--ea-fg', read('--ea-text', read('--vscode-foreground', f.fg))), muted = read('--ea-muted', read('--vscode-descriptionForeground', f.muted)), chart = k => read('--vscode-charts-' + k, f[k]);
    const line = ['--ea-border', '--vscode-widget-border', '--vscode-panel-border', '--vscode-contrastBorder'].map(n => read(n, '')).find(v => v && !isInvisible(v)) || f.line;
    const font = read('--ea-font', read('--vscode-font-family', f.font));
    return {
      theme: kind, font,
      palette: {
        bg, panel: read('--ea-surface', read('--vscode-editorWidget-background', f.surface)), line, ink: read('--ea-fg', read('--ea-text', read('--vscode-editor-foreground', f.ink))), caption: fg, muted,
        accent: read('--ea-accent', read('--vscode-focusBorder', f.focus)), cls: { agent: chart('blue'), subagent: chart('purple'), tool: chart('yellow'), resource: muted, mcp: chart('orange') },
        provider: { ...PROVIDER[kind] }, floor: { agent: fg },
        state: { needs: read('--ea-warn', chart('orange')), failed: read('--ea-err', chart('red')), working: read('--ea-accent', chart('blue')), unclear: muted, idle: read('--vscode-disabledForeground', f.disabled), done: read('--ea-ok', chart('green')) },
        clash: read('--ea-err', read('--vscode-errorForeground', f.error)), fill: .06, solid: .9, floorFill: 0, floorLine: .5, post: .4, captionBack: 0, captionHalo: .85
      },
      page: { ui: font, headFont: font, titleFont: font, titleStyle: 'normal', titleWeight: '600', titleSize: '13px', titleSpacing: '0px', titleCase: 'none', titleColor: fg, labelSpacing: '0px', labelCase: 'none', radius: '4px' }
    };
  }
  const start = build((_, fb) => fb);

  const look = {
    id: 'editor-theme', name: 'Board', themeName: 'Editor colours', themes: ['nexus', 'paper'],
    theme: start.theme, claims: { classes: true, providers: true }, font: start.font, lineWidth: 1, glow: false, captionSize: 11, caption: t => t,
    palette: start.palette, page: start.page, providerShapes: true,
    samples: {
      dark: { '--vscode-editor-background': '#1f1f1f', '--vscode-editor-foreground': '#cccccc', '--vscode-foreground': '#cccccc', '--vscode-descriptionForeground': '#9d9d9d', '--vscode-disabledForeground': '#cccccc80', '--vscode-widget-border': '#313131', '--vscode-panel-border': '#2b2b2b', '--vscode-editorWidget-background': '#202020', '--vscode-focusBorder': '#0078d4', '--vscode-errorForeground': '#f85149', '--vscode-font-family': '"Segoe WPC", "Segoe UI", sans-serif', '--vscode-charts-blue': '#3794ff', '--vscode-charts-orange': '#d18616', '--vscode-charts-green': '#89d185', '--vscode-charts-yellow': '#cca700', '--vscode-charts-purple': '#b180d7', '--vscode-charts-red': '#f14c4c' },
      light: { '--vscode-editor-background': '#ffffff', '--vscode-editor-foreground': '#3b3b3b', '--vscode-foreground': '#3b3b3b', '--vscode-descriptionForeground': '#3b3b3b', '--vscode-disabledForeground': '#8f8f8f', '--vscode-widget-border': '#e5e5e5', '--vscode-panel-border': '#e5e5e5', '--vscode-editorWidget-background': '#f8f8f8', '--vscode-focusBorder': '#005fb8', '--vscode-errorForeground': '#f85149', '--vscode-font-family': '"Segoe WPC", "Segoe UI", sans-serif', '--vscode-charts-blue': '#1a85ff', '--vscode-charts-orange': '#d18616', '--vscode-charts-green': '#388a34', '--vscode-charts-yellow': '#bf8803', '--vscode-charts-purple': '#652d90', '--vscode-charts-red': '#e51400' }
    },
    fromPage(read) { Object.assign(this, build(read)); },
    mesh: key => S.nexusMesh(key, 'Editor theme')
  };

  const SP = 64, B = 192, TD = 256, CT = 340, ZRAIL = 0, Z1 = 120, XMIN = -80, DOCK = -1, BLOCK = { agent: 0, tool: 1, resource: 2 };
  const LANES = Object.keys(M.STATES).filter(k => M.STATES[k].rank <= 5).sort((a, b) => M.STATES[a].rank - M.STATES[b].rank);
  const agentOf = (m, c) => (m.columns[c] != null ? m.nodes.get('a:' + m.columns[c]) || null : null);
  const laneOf = (m, c) => { const a = agentOf(m, c); if (!a) return 5; const st = M.STATES[a.status]; return st && st.rank <= 5 ? st.rank : 4; };
  const oct = (x0, z0, x1, z1, c) => [[x0 + c, 0, z0], [x1 - c, 0, z0], [x1, 0, z0 + c], [x1, 0, z1 - c], [x1 - c, 0, z1], [x0 + c, 0, z1], [x0, 0, z1 - c], [x0, 0, z0 + c]];
  const closed = p => p.concat([p[0]]);
  const titleOf = a => (a ? ['space', 'root'].map(k => (typeof a[k] === 'string' ? a[k].trim() : '')).find(Boolean) || '' : '');
  const mod4 = c => ((c % 4) + 4) % 4;

  look.space = {
    id: 'board', walk: 'swap',
    words: {
      isolate: { label: 'One tray', title: "The selected session's card alone, with the MCP servers in front of it" },
      separate: { label: 'Wide lanes', title: "Wider steps between the six state columns, and wider gaps between a card's three blocks" },
      help: "Arrows move the selection: Up and Down walk one kind of thing across the cards, Left and Right go along a card from its agent to the MCP servers, tools and resources. Page Up and Page Down step through everything, Home and End jump to the ends, Escape clears the selection, Enter shows the selected session's card alone. Choosing something pans to it. Shift with Left or Right moves one column, and Shift with Up or Down pans. Plus and minus zoom, F frames the table, R resets the view. The inspector beside the scene holds the selected item's details as text."
    },
    camera: { start: { yaw: 0, pitch: 0.95 }, turn: 'locked', tilt: [0.70, 1.40], drag: 'ground', altDrag: 'turn', wheel: 'zoom', zoom: [300, 9000], select: 'focus' },
    layout({ model, selected, isolated, separated, palette }) {
      const G = separated ? 64 : 16, TW = 640 + 2 * G, LP = separated ? 360 : 260, WIDTH = 5 * LP + TW, iso = isolated != null, pal = palette || look.palette;
      const shown = n => !iso || n.col === isolated || n.col === DOCK;
      const trayOf = col => (iso ? { X0: 0, Z0: Z1 } : { X0: laneOf(model, col) * LP, Z0: Z1 + CT * col });
      const serverX = q => (iso ? TW / 2 + 80 * (q - 4) : WIDTH * (q + 0.5) / 9), rideZ = c => ZRAIL + 48 + 4 * mod4(c), gutterX = (X0, c) => X0 - 28 - 4 * mod4(c);
      const spot = (X0, Z0, k, sl) => [X0 + 64 + k * (B + G) + SP * (sl % 3), 0, Z0 + 64 + SP * Math.floor(sl / 3)];
      const places = new Map(), trays = new Set(); let top = -1;
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n)) continue;
        if (n.col === DOCK) { places.set(n.id, { at: [serverX(n.slot), 0, ZRAIL] }); continue; }
        const k = BLOCK[n.floor]; if (k === undefined || !(n.col >= 0)) continue;
        const { X0, Z0 } = trayOf(n.col); places.set(n.id, { at: spot(X0, Z0, k, n.slot) }); trays.add(n.col); if (n.col > top) top = n.col;
      }
      if (iso && isolated >= 0) trays.add(isolated);
      const XMAX = WIDTH + 48, HZ = Z1 + CT * Math.max(4, top + 1) + 60;
      const box = iso ? { min: [-60, 0, ZRAIL - 100], max: [TW + 60, 80, Z1 + TD + 120] } : { min: [XMIN, 0, ZRAIL - 100], max: [XMAX, 80, HZ + 40] };
      const cols = [...trays].sort((a, b) => a - b), frame = [], tracks = [], fills = [], edges = [], rules = [], dots = [], byKind = new Map(), labels = [];
      const RZ0 = Z1 + TD + 24, RZ1 = RZ0 + 40;
      if (!iso) {
        const z0 = box.min[2], z1 = box.max[2], cards = cols.map(trayOf);
        frame.push(K.rectXZ(XMIN, z0, XMAX, z1, 0, true));
        for (let r = 1; r <= 5; r++) {
          const x = r * LP - 16, cuts = cards.filter(c => x >= c.X0 - 4 && x <= c.X0 + TW + 4).map(c => [c.Z0 - 4, c.Z0 + TD + 4]).sort((a, b) => a[0] - b[0]);
          let from = ZRAIL + 40; for (const [a, b] of cuts) { if (a > from) frame.push([[x, 0, from], [x, 0, a]]); from = Math.max(from, b); }
          if (z1 > from) frame.push([[x, 0, from], [x, 0, z1]]);
        }
        for (const z of [ZRAIL - 36, ZRAIL + 36]) frame.push([[XMIN, 0, z], [XMAX, 0, z]]);
        for (let q = 0; q <= 8; q++) frame.push([[serverX(q), 0, ZRAIL + 36], [serverX(q), 0, ZRAIL + 42]]);
      } else {
        for (const z of [ZRAIL - 36, ZRAIL + 36]) frame.push([[-40, 0, z], [TW + 40, 0, z]]);
        for (const z of [RZ0, RZ1]) frame.push([[0, 0, z], [TW, 0, z]]);
        for (let r = 0; r <= 6; r++) frame.push([[r * TW / 6, 0, RZ0], [r * TW / 6, 0, RZ1]]);
      }
      const trackOf = (X0, Z0) => [[[XMIN, 0, Z0 + 128], [X0 - 8, 0, Z0 + 128]], [[X0 + TW + 8, 0, Z0 + 128], [XMAX, 0, Z0 + 128]]];
      for (const col of cols) {
        const { X0, Z0 } = trayOf(col), o = oct(X0, Z0, X0 + TW, Z0 + TD, 4), ag = agentOf(model, col);
        if (!iso) tracks.push(...trackOf(X0, Z0));
        fills.push(o); edges.push(closed(o));
        if (ag && pal.provider?.[ag.kind]) { if (!byKind.has(ag.kind)) byKind.set(ag.kind, []); byKind.get(ag.kind).push([[X0 + 4, 0, Z0 + TD], [X0 + TW - 4, 0, Z0 + TD]]); }
        rules.push([[X0 + 12, 0, Z0 + 24], [X0 + 12, 0, Z0 + TD - 24]]);
        for (let k = 0; k < 3; k++) for (let s = 0; s < 9; s++) dots.push(spot(X0, Z0, k, s));
        const name = titleOf(ag); if (name) labels.push({ label: name, at: [X0 + 10, 0, Z0 - 6], end: [X0 + TW - 10, 0, Z0 - 6], kind: 'name' });
      }
      const scenery = K.nonEmpty([
        { lines: frame, color: pal.line, alpha: pal.floorLine, width: 1 }, { lines: tracks, color: pal.line, alpha: pal.post, width: .7, dash: [2, 6] },
        { fill: fills, color: pal.panel, alpha: .35 }, { lines: edges, color: pal.line, alpha: .9, width: 1 },
        ...[...byKind].map(([k, ls]) => ({ lines: ls, color: pal.provider[k], alpha: 1, width: 2 })),
        { lines: rules, color: pal.muted, alpha: .6, width: 2 }, { dots, color: pal.line, alpha: .6, size: 1 }
      ]);
      const sel = selected ? model.nodes.get(model.visibleId(selected)) || model.nodes.get(selected) : null;
      if (sel && places.has(sel.id)) {
        if (sel.col >= 0) { const { X0, Z0 } = trayOf(sel.col); scenery.push({ lines: [closed(oct(X0, Z0, X0 + TW, Z0 + TD, 4))], color: pal.ink, alpha: 1, width: 2 }); }
        else if (!iso && sel.cls === 'mcp' && sel.usedBy) {
          const used = []; for (const key of sel.usedBy) { const c = model.columns.indexOf(key); if (c >= 0 && trays.has(c)) { const { X0, Z0 } = trayOf(c); used.push(...trackOf(X0, Z0)); } }
          if (used.length) scenery.push({ lines: used, color: pal.cls.mcp, alpha: .6, width: 1.2 });
        }
      }
      if (iso && isolated >= 0) { const r = laneOf(model, isolated); scenery.push({ lines: [K.rectXZ(r * TW / 6, RZ0, (r + 1) * TW / 6, RZ1, 0, true)], color: pal.ink, alpha: 1, width: 1.5 }); }
      if (!iso) {
        const cnt = [0, 0, 0, 0, 0, 0]; model.columns.forEach((k, c) => { if (k != null && agentOf(model, c)) cnt[laneOf(model, c)]++; });
        LANES.forEach((s, r) => scenery.push({ label: look.caption(M.STATES[s].name) + ' ' + cnt[r], at: [r ? r * LP : XMIN + 8, 0, HZ], end: [r < 5 ? (r + 1) * LP - 16 : XMAX, 0, HZ], kind: 'title', color: pal.caption }));
        scenery.push({ label: 'MCP servers', at: [XMIN + 16, 0, ZRAIL - 46], kind: 'title', color: pal.caption });
      } else {
        LANES.forEach((s, r) => scenery.push({ text: look.caption(M.STATES[s].name), at: [r * TW / 6 + TW / 12, 0, (RZ0 + RZ1) / 2], color: pal.muted, alpha: 1, size: 9, align: 'center' }));
        scenery.push({ label: 'MCP servers', at: [-40, 0, ZRAIL - 46], kind: 'title', color: pal.caption });
      }
      scenery.push(...labels);
      let focus;
      if (sel && places.has(sel.id)) focus = sel.col === DOCK ? { target: [serverX(sel.slot), 40, ZRAIL] } : (({ X0, Z0 }) => ({ target: [X0 + TW / 2, 40, Z0 + 128] }))(trayOf(sel.col));
      return {
        places, box, scenery, focus, axis: { origin: [0, 40, 0], dir: [1, 0, 0], min: box.min[0], max: box.max[0], step: LP },
        route(item, a, b) {
          const pa = places.get(a.id), pb = places.get(b.id); if (!pa || !pb) return null;
          const [xa, , za] = pa.at, [xb, , zb] = pb.at, ca = a.node?.col, cb = b.node?.col;
          if (item.kind === 'clash') return { points: K.archAlong(a.middle, b.middle, 60 + 0.1 * Math.hypot(b.middle[0] - a.middle[0], b.middle[2] - a.middle[2]), [0, 1, 0]) };
          if ((item.kind === 'tool' || item.kind === 'touch') && ca >= 0 && ca === cb) { const yz = trayOf(ca).Z0 + (item.kind === 'tool' ? 24 : 232); return [a.middle, [xa + 32, 4, za], [xa + 32, 4, yz], [xb - 32, 4, yz], [xb - 32, 4, zb], b.middle]; }
          if (item.kind === 'touch' && ca === DOCK && cb >= 0) { const { X0, Z0 } = trayOf(cb), g = gutterX(X0, cb), rz = rideZ(cb); return [a.middle, [xa, 4, rz], [g, 4, rz], [g, 4, Z0 + 12], [xb + 32, 4, Z0 + 12], [xb + 32, 4, zb], b.middle]; }
          if (item.kind === 'mcp' && ca >= 0 && cb === DOCK) { const { X0, Z0 } = trayOf(ca), g = gutterX(X0, ca), rz = rideZ(ca), P = b.port || b.middle; return [a.middle, [xa - 32, 4, za], [xa - 32, 4, Z0 + 12], [g, 4, Z0 + 12], [g, 4, rz], [P[0], 4, rz], [P[0], 24, P[2]], P]; }
          return null;
        }
      };
    }
  };
  if (inNode) module.exports = look; else (root.MonitorLooks = root.MonitorLooks || {})[look.id] = look;
})(typeof window === 'undefined' ? globalThis : window);
