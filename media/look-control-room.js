/* Wyarden 3D monitor: Control Room look. Palette, wall chart & flat tokens adapted from Entridir (GPL v3, 63197c31, control_room.gd). */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes, K = E.spaceKit;
  const O = { bg: '#0b0b0c', panel: '#121214', rule: '#383835', white: '#f0efec', title: '#ffffff', muted: '#a3a299', amber: '#fab219', red: '#e66767', blue: '#3987e5', green: '#0ca30c', grey: '#c3c2b7', violet: '#9d8cf0', idle: '#6e6d68', redText: '#f08a8a' };
  const FONT = "'Segoe UI Semibold', 'Segoe UI', Inter, 'Noto Sans', sans-serif";
  const flat = cs => S.polygon(cs.map(([x, y]) => [x, y, 0]));
  const hollow = cs => Object.assign(S.path(cs.map(([x, y]) => [x, y, 0]), true), { faces: [] });
  const hex = (r, cy) => Array.from({ length: 6 }, (_, i) => { const a = i / 6 * Math.PI * 2 + Math.PI / 6; return [Math.cos(a) * r, cy + Math.sin(a) * r]; });
  const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

  const look = {
    id: 'control-room', name: 'Control Room', themeName: 'Control Room', themes: ['editor-theme', 'battle-neon'], theme: 'dark',
    claims: { classes: true }, font: FONT, lineWidth: 2.4, glow: false, caption: t => t, captionSize: 14,
    palette: {
      bg: O.bg, panel: O.panel, line: O.rule, ink: O.title, caption: O.white, muted: O.muted, accent: O.blue,
      cls: { agent: O.amber, subagent: O.violet, tool: O.green, mcp: O.blue, resource: O.grey },
      state: { needs: O.title, failed: O.red, working: O.white, unclear: O.idle, idle: O.idle, done: O.idle },
      clash: O.redText, fill: .95, solid: 1, floorFill: 0, floorLine: .45, post: .5, captionBack: 0, captionHalo: .9
    },
    page: { ui: FONT, headFont: FONT, titleFont: "'Segoe UI Black', 'Arial Black', 'Segoe UI', Inter, sans-serif", titleStyle: 'normal', titleWeight: '800', titleSize: '20px', titleSpacing: '.5px', titleCase: 'uppercase', titleColor: O.title, labelSpacing: '1px', labelCase: 'uppercase', radius: '2px' },
    mesh(key) {
      switch (key) {
        case 'agent': return flat(hex(21, 22));
        case 'subagent': return hollow(hex(12, 13));
        case 'tool': return flat(rect(-12, 0, 12, 24));
        case 'mcp': return flat([[-22, 30], [22, 30], [22, 22], [5, 22], [5, 0], [-5, 0], [-5, 22], [-22, 22]]);
        case 'resource.file': return flat([[-9, 0], [9, 0], [9, 18], [3, 24], [-9, 24]]);
        case 'resource.url': return hollow(rect(-10, 0, 10, 20));
        case 'resource.context': return S.merge(flat(rect(-12, 17, 12, 22)), flat(rect(-12, 9, 12, 14)), flat(rect(-12, 1, 4, 6)));
        case 'stack': return S.merge(...[0, 6, 12].map(y => flat(rect(-14, y, 14, y + 3))));
      }
      throw new Error('Control Room look: no mesh for "' + key + '"');
    },
    backdrop(scene) {
      const b = scene?.bounds; if (!b || !Array.isArray(b.min) || !Array.isArray(b.max)) return [];
      const [x0, y0, z] = b.min, [x1, y1] = b.max;
      return [{ lines: [[[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], [x0, y0, z]]], color: this.palette.line, alpha: .9, width: 1 }];
    }
  };

  const NAME_L = -500, NAME_R = -114, WALL_TOP = 292, BAR_Y = 196, HEAD_Y = 210, FOLD_T = -30, PORT_CAP = 8, TEXTS = 40;
  const SUB = { 0: [-72, 80], 1: [-31, 80], 2: [31, 80], 3: [72, 80], 5: [-72, 24], 6: [-31, 24], 7: [31, 24] };
  const STACK_AT = { agent: [72, 24], tool: [30, -26], resource: [70, -26] };
  const tidy = pts => pts.filter((p, i) => !i || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);

  look.space = {
    id: 'wall',
    words: {
      isolate: { label: 'One column', title: 'The selected session’s column alone, beside the row names and the MCP servers' },
      separate: { label: 'Spread rows', title: 'Every name row 1.6 times taller, so the marks beside each thing have room' },
      help: "Arrow keys move the selection: Left and Right to the same kind of thing in the next session's column, Up and Down between a column's head, tools, files and the MCP servers. Page Up and Page Down step through everything, Home and End jump to the ends, Escape clears the selection, Enter shows the selected session's column alone, Ctrl+Enter opens the selected file or address. The selected row comes to the middle. Shift with an arrow key pans, and plus and minus zoom. F frames everything, R resets the view."
    },
    camera: { start: { yaw: 0, pitch: 0 }, turn: 'locked', tilt: 'locked', drag: 'pan', altDrag: 'pan', wheel: 'zoom', zoom: [260, 30000], flat: true, select: 'focus' },
    layout({ model, selected, isolated, separated, heightOf, palette: pal }) {
      const s = separated ? 1.6 : 1, one = isolated != null, Xof = c => (c < 0 ? 0 : one ? 200 : 200 * (c + 1)), shown = c => c < 0 || !one || c === isolated;
      const wsOf = new Map(), nameOf = new Map();
      for (const n of model.nodes.values()) if (n.cls === 'agent') { wsOf.set(n.col, n.ws || ''); nameOf.set(n.col, typeof n.space === 'string' ? n.space.trim() : ''); }
      const keyOf = n => (n.cls === 'tool' ? 'tool|' + n.tool : n.drawer ? `drawer|${n.group}|${wsOf.get(n.col) || ''}` : n.kind === 'file' ? `file|${n.group}|${wsOf.get(n.col) || ''}` : `${n.kind}|${n.group}`);
      const rows = new Map(), rowOf = new Map();
      for (const n of model.nodes.values()) {
        if (n.cls !== 'tool' && n.cls !== 'resource') continue;
        const k = keyOf(n); let r = rows.get(k);
        if (!r) rows.set(k, r = { key: k, tool: n.cls === 'tool', text: n.cls === 'tool' ? String(n.tool) : String(n.drawer ? (n.label || n.group) : n.group), col: n.col, marks: [], folded: [] });
        if (shown(n.col)) (n.folded ? r.folded : r.marks).push(n);
      }
      const wall = [...rows.values()].filter(r => r.marks.length);
      let T = FOLD_T;
      for (const r of wall) { r.T = T; r.B = T - (r.tool ? 36 : 52) * s; r.mid = (r.T + r.B) / 2; T = r.B; for (const n of r.marks) rowOf.set(n.id, r); }
      const foot = wall.length ? wall[wall.length - 1].B : FOLD_T, places = new Map(), cols = new Set(); let dockLow = FOLD_T;
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n.col)) continue;
        const X = Xof(n.col);
        if (n.cls === 'mcp') { const base = 140 - 66 * n.slot; places.set(n.id, { at: [0, base + heightOf(n.id) / 2, 0], face: true, side: 1 }); dockLow = Math.min(dockLow, base - 13); continue; }
        let at;
        if (n.cls === 'agent') at = [X, 136];
        else if (n.cls === 'subagent') at = SUB[n.slot] ? [X + SUB[n.slot][0], SUB[n.slot][1]] : [X - 72, 80];
        else if (n.cls === 'stack') { if (n.col < 0) { at = [0, -388]; dockLow = Math.min(dockLow, -388); } else { const k = STACK_AT[n.floor] || STACK_AT.tool; at = [X + k[0], k[1]]; } }
        else at = [X + 36, rowOf.get(n.id).B + 6 * s];
        if (n.col >= 0) cols.add(n.col);
        places.set(n.id, { at: [at[0], at[1], 0], side: 1 });
      }
      const sessionCols = [...cols].sort((a, b) => a - b), right = sessionCols.length ? Math.max(...sessionCols.map(Xof)) + 100 : 100, bottom = Math.min(foot, dockLow);
      const box = { min: [NAME_L, bottom, 0], max: [right, WALL_TOP, 0] };
      const sel = selected && places.has(selected) ? model.nodes.get(selected) : null, selRow = sel ? rowOf.get(sel.id) || null : null;
      const rules = [], toolTicks = [], resTicks = [], amber = [], selLines = [], foldTool = [], foldRes = [], used = [], unnamed = [];
      const across = (y, into) => { into.push([[NAME_L, y, 0], [-100, y, 0]]); if (right > 100) into.push([[100, y, 0], [right, y, 0]]); };
      const edges = new Set([-100, 100, ...sessionCols.flatMap(c => [Xof(c) - 100, Xof(c) + 100])]);
      for (const x of edges) rules.push([[x, bottom, 0], [x, BAR_Y, 0]]);
      rules.push([[NAME_L, BAR_Y, 0], [right, BAR_Y, 0]]); across(0, rules); across(FOLD_T, rules);
      for (const r of wall) { across(r.B, rules); (r.tool ? toolTicks : resTicks).push([[-108, r.mid, 0], [-102, r.mid, 0]]); }
      for (const c of sessionCols) if (nameOf.has(c)) amber.push([[Xof(c) - 90, BAR_Y, 0], [Xof(c) + 90, BAR_Y, 0]]);
      if (sel) {
        const sx = Xof(sel.col); selLines.push([[sx - 100, bottom, 0], [sx - 100, BAR_Y, 0]], [[sx + 100, bottom, 0], [sx + 100, BAR_Y, 0]]);
        if (selRow) { across(selRow.T, selLines); across(selRow.B, selLines); } else if (sel.cls === 'stack' && sel.col >= 0) { across(0, selLines); across(FOLD_T, selLines); }
      }
      let dots = 0;
      for (const r of wall) for (const n of r.folded) if (dots < 300 && cols.has(n.col)) { (r.tool ? foldTool : foldRes).push([Xof(n.col) + 36, r.mid, 0]); dots++; }
      if (sel?.cls === 'mcp' && sel.usedBy) for (const key of sel.usedBy) { const ss = model.sessions.get(key); if (ss && cols.has(ss.col)) used.push([Xof(ss.col), 188, 0]); }
      const texts = [{ text: 'MCP', at: [0, HEAD_Y, 0], color: pal.cls.mcp, alpha: 1, size: 11, align: 'center' }];
      for (const c of sessionCols) { const t = nameOf.get(c); if (t) texts.push({ text: K.cut(t, 12), at: [Xof(c), HEAD_Y, 0], color: pal.muted, alpha: 1, size: 11, align: 'center' }); }
      texts.push({ text: '+N FOLDED', at: [NAME_R, -15, 0], color: pal.muted, alpha: 1, size: 10, align: 'right' });
      const seen = new Map(); for (const r of wall) seen.set(r.text, (seen.get(r.text) || 0) + 1);
      const label = r => { let t = r.text; if (seen.get(t) > 1 && nameOf.get(r.col)) t += ' · ' + nameOf.get(r.col); t = K.cut(t, 28); return r.marks.length > 1 ? t + ' ×' + r.marks.length : t; };
      const S0 = 628 / Math.max(1, WALL_TOP - bottom), order = [];
      if (selRow) order.push(selRow);
      for (const r of wall.filter(r => r.marks.length > 1).sort((a, b) => b.marks.length - a.marks.length)) if (r !== selRow) order.push(r);
      for (const r of wall) if (r.marks.length === 1 && r !== selRow && S0 >= 12 / (r.T - r.B)) order.push(r);
      const named = new Set();
      for (const r of order) { if (texts.length >= TEXTS) break; named.add(r); texts.push({ text: label(r), at: [NAME_R, r.mid, 0], color: r === selRow ? pal.caption : pal.muted, alpha: 1, size: 11, align: 'right' }); }
      for (const r of wall) if (!named.has(r)) unnamed.push([-120, r.mid, 0]);
      const C = pal.cls;
      const scenery = K.nonEmpty([
        { lines: rules, color: pal.line, alpha: .9, width: 1 }, { lines: toolTicks, color: C.tool, alpha: .95, width: 3 }, { lines: resTicks, color: C.resource, alpha: .95, width: 3 },
        { lines: amber, color: C.agent, alpha: .95, width: 3 }, { lines: [[[-90, BAR_Y, 0], [90, BAR_Y, 0]]], color: C.mcp, alpha: .95, width: 3 }, { lines: selLines, color: pal.muted, alpha: 1, width: 1.6 },
        { dots: foldTool, color: C.tool, alpha: .45, size: 2.4 }, { dots: foldRes, color: C.resource, alpha: .45, size: 2.4 }, { dots: used, color: C.mcp, alpha: .9, size: 3 }, { dots: unnamed, color: pal.muted, alpha: .7, size: 2 }
      ]).concat(texts);
      let lit;
      if (sel) {
        const ids = new Set([...places.keys()].filter(id => model.nodes.get(id).col === sel.col));
        if (selRow) for (const n of selRow.marks) if (places.has(n.id)) ids.add(n.id);
        lit = [...ids].slice(0, 200);
      }
      const lane = new Map();
      for (const ss of model.sessions.values()) { let j = 0; if (ss.calls) for (const c of ss.calls.values()) { for (const id of c.links || []) lane.set(id, j); j++; } }
      const topOf = id => { const r = rowOf.get(id); return r ? r.T - 1.5 : -1.5; };
      const rise = (A, at, g, u, lo) => (at[1] >= 130 ? [A, [g, A[1], 0]] : at[1] >= 80 ? [A, [A[0], u, 0], [g, u, 0]] : [A, [A[0], lo, 0], [g, lo, 0]]);
      const out = {
        places, box, scenery,
        route(item, a, b) {
          const A = a.middle, B = b.middle;
          if (item.kind === 'clash') {
            const ra = rowOf.get(a.id), rb = rowOf.get(b.id); if (!ra || !rb) return null;
            const y = ra.T - 1.5;
            return { points: tidy(ra === rb ? [a.top, [a.top[0], y, 0], [b.top[0], y, 0], b.top] : [a.top, [a.top[0], y, 0], [Xof(b.node.col) + 88, y, 0], [Xof(b.node.col) + 88, B[1], 0], B]), weight: 1 };
          }
          if (a.node.col < 0 && item.kind === 'touch') { const g = Xof(b.node.col) + 88, y = topOf(b.id); return tidy([A, [80, A[1], 0], [80, y, 0], [g, y, 0], [g, B[1], 0], B]); }
          const X = Xof(a.node.col), j = lane.get(item.id) || 0;
          if (item.kind === 'tool') { const L = X - 5 * (j % 4); return tidy([...rise(A, a.at, L, 64, 12), [L, B[1], 0], B]); }
          if (item.kind === 'touch') { const g = Xof(b.node.col) + 88; return tidy([A, [g, A[1], 0], [g, B[1], 0], B]); }
          if (item.kind === 'mcp') {
            const bus = one ? 232 : 232 + 5 * Math.max(0, a.node.col); let tip = B;
            if (b.node.cls === 'mcp' && b.node.ports) { const q = [...b.node.ports.keys()].indexOf(item.port); if (q >= 0 && q < PORT_CAP) { const t = -Math.PI / 2 + q * Math.PI * 2 / PORT_CAP; tip = [B[0] + 28 * Math.cos(t), B[1] + 28 * Math.sin(t), 0]; } }
            return tidy([...rise(A, a.at, X - 92, 118, 64), [X - 92, bus, 0], [80, bus, 0], [80, tip[1], 0], tip]);
          }
          return null;
        }
      };
      if (lit) out.lit = lit;
      if (sel) { const p = places.get(sel.id); out.focus = { target: [Xof(sel.col), p.face ? p.at[1] : p.at[1] + heightOf(sel.id) / 2, 0] }; }
      return out;
    }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else (root.MonitorLooks = root.MonitorLooks || {})[look.id] = look;
})(typeof window === 'undefined' ? globalThis : window);
