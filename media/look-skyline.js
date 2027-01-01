/* Wyarden 3D monitor: Skyline look. Palette, blocks & towers adapted from Entridir (GPL v3, 63197c31, skyline.gd). */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes, K = E.spaceKit;
  const O = { bg: '#f3f1ea', panel: '#f8f7f2', line: '#cfd2c8', text: '#16262a', title: '#0f3a40', muted: '#586b6c',
    teal: '#1f7a84', ink: '#1d2b2e', amber: '#eda100', red: '#e34948', blue: '#2a78d6', green: '#1baf7a', violet: '#7b61d9', idle: '#b5b4ac', clash: '#d03b3b' };
  const tower = (side, h, roof) => S.merge(S.box(side, h, side), S.pyramid(4, side / Math.SQRT2, roof, h, Math.PI / 4));
  const SANS = "'Segoe UI', Inter, 'Noto Sans', 'DejaVu Sans', sans-serif";

  const look = {
    id: 'skyline', name: 'Skyline', themeName: 'Skyline', themes: ['signal-house', 'control-room'], theme: 'light',
    claims: { classes: true }, font: SANS, lineWidth: 1.2, glow: false, caption: t => t, captionSize: 12,
    palette: {
      bg: O.bg, panel: O.panel, line: O.line, ink: O.text, caption: O.text, muted: O.muted, accent: O.teal,
      cls: { agent: O.amber, subagent: O.blue, tool: O.green, mcp: O.red, resource: O.idle },
      floor: { agent: O.ink, mcp: O.ink, tool: O.ink, resource: O.ink },
      state: { needs: O.violet, failed: O.ink, working: O.title, unclear: O.muted, idle: O.muted, done: O.muted },
      clash: O.clash, ground: { shape: 'round', at: [.5, .45], stops: [[0, '#fbfaf6'], [.95, '#e4e2d8']] },
      outline: O.ink, fill: .6, solid: 1, floorFill: 0, floorLine: .6, post: .35, captionBack: 0, captionHalo: .9
    },
    page: {
      ui: SANS, headFont: SANS, titleFont: "Bahnschrift, 'DIN Alternate', 'Segoe UI Semibold', 'DejaVu Sans Condensed', sans-serif",
      titleStyle: 'normal', titleWeight: '600', titleSize: '20px', titleSpacing: '0px', titleCase: 'none', titleColor: O.title,
      labelSpacing: '.6px', labelCase: 'uppercase', radius: '4px'
    },
    mesh(key) {
      switch (key) {
        case 'agent': return tower(28, 56, 22);
        case 'subagent': return tower(18, 28, 12);
        case 'mcp': return S.merge(S.prism(6, 15, 34), S.pyramid(6, 15, 14, 34));
        case 'tool': return S.box(26, 26, 26);
        case 'resource.file': return S.box(20, 9, 28);
        case 'resource.url': return S.prism(8, 13, 11);
        case 'resource.context': return S.merge(S.box(26, 6, 20), S.box(16, 6, 12, 6));
        case 'stack': return S.merge(...[0, 5, 10].map(y => S.box(26, 3, 20, y)));
      }
      throw new Error('Skyline look: no mesh for "' + key + '"');
    },
    backdrop(scene) {
      const { min, max } = scene.bounds, a = scene.anchors || {}, ink = this.palette.ink;
      const xw = a.west ? a.west[0] : min[0] - 44, xe = a.east ? a.east[0] : max[0] + 44, z0 = min[2], run = z => [[xw, 0, z], [xe, 0, z]];
      return [{ lines: [run(z0), run(z0 + 120)], color: ink, alpha: .22, width: 1 }, { lines: [run(z0 + 60)], color: ink, alpha: .14, width: 1, dash: [6, 6] }];
    }
  };

  const DOCK = -1, PORT_CAP = 8, P = { resource: 26, tool: 32, subagent: 46 }, HW = { resource: 34, tool: 26, subagent: 20 };
  const RZ = 80, YR = 110, Z_NEAR = -190, Z_FAR = 108, SECTIONS = ['resource', 'tool', 'subagent'], START = { yaw: -0.15, pitch: 0.14 };
  const FB = E.faceBasis(START);
  const dims = sep => sep
    ? { TP: 290, SX: 133, LW: 118, DX: { resource: -72, tool: 0, subagent: 72, agent: 72 }, ISO: 124 }
    : { TP: 200, SX: 88, LW: 46, DX: { resource: 0, tool: 0, subagent: 0, agent: 0 }, ISO: 80 };
  const sectionOf = n => (n.cls === 'agent' ? 'agent' : n.cls === 'stack' ? (n.floor === 'agent' ? 'subagent' : n.floor) : n.cls);
  const indexOf = n => (n.cls === 'subagent' ? (n.slot < 4 ? n.slot : n.slot - 1) : n.slot);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const hexXY = (cx, cy, cz, r) => Array.from({ length: 6 }, (_, i) => { const a = Math.PI / 6 + i * Math.PI / 3; return [cx + r * Math.cos(a), cy + r * Math.sin(a), cz]; });
  const closed = p => p.concat([p[0]]);

  look.space = {
    id: 'street',
    words: {
      isolate: { label: 'One tower', title: 'The selected session’s tower alone, with the MCP stations gathered beside it' },
      separate: { label: 'Split towers', title: 'Each tower’s resources, tools and subagents stand side by side on a wider lot' },
      help: 'Arrow keys move the selection: Left and Right through one kind of thing, storey by storey and on to the next tower; Up and Down between kinds in one tower (spire and subagents, the rail’s stations, tools, files). Page Up and Page Down step through everything, Home and End jump to the ends, Escape clears the selection, Enter shows the selected tower alone, Ctrl+Enter opens the selected file or address. Shift with an arrow key slides the view, and plus and minus zoom. Selecting centres it. F frames everything, R goes back to the start.'
    },
    camera: { start: { ...START }, turn: [-0.40, 0.10], tilt: [0.02, 0.40], drag: 'pan', altDrag: 'turn', wheel: 'zoom', zoom: [260, 6000], select: 'focus' },
    layout({ model, selected, isolated, separated, heightOf, palette: pal }) {
      const d = dims(!!separated), iso = isolated != null, shown = n => !iso || n.col === isolated || n.col === DOCK;
      const cols = new Map(), stations = [];
      const colOf = c => { if (!cols.has(c)) cols.set(c, { c, count: { resource: 0, tool: 0, subagent: 0 }, stack: {}, base: {}, h: {}, nodes: [] }); return cols.get(c); };
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n)) continue;
        if (n.col === DOCK) { stations.push(n); continue; }
        if (!(n.col >= 0)) continue;
        const t = colOf(n.col), b = sectionOf(n); t.nodes.push(n);
        if (n.cls === 'stack') t.stack[b] = true; else if (b !== 'agent') t.count[b] = Math.max(t.count[b], indexOf(n) + 1);
      }
      if (iso && isolated >= 0) colOf(isolated);
      for (const t of cols.values()) {
        for (const b of SECTIONS) t.h[b] = t.count[b] * P[b] + (t.stack[b] ? 18 : 0);
        const g = b => (t.h[b] > 0 ? 10 : 0);
        if (separated) t.base = { resource: 0, tool: 0, subagent: 0, agent: t.h.subagent };
        else { t.base.resource = 0; t.base.tool = t.h.resource + g('resource'); t.base.subagent = t.base.tool + t.h.tool + g('tool'); t.base.agent = t.base.subagent + t.h.subagent + g('subagent'); }
        t.x = d.TP * t.c;
      }
      const yOf = (t, n) => { const b = sectionOf(n); return b === 'agent' ? t.base.agent : t.base[b] + (n.cls === 'stack' ? t.count[b] : indexOf(n)) * P[b]; };
      const places = new Map(), stationX = new Map();
      let top = 0, xMin = Infinity, xMax = -Infinity;
      for (const t of cols.values()) {
        xMin = Math.min(xMin, t.x - d.LW); xMax = Math.max(xMax, t.x + d.LW);
        for (const n of t.nodes) { const y = yOf(t, n); places.set(n.id, { at: [t.x + d.DX[sectionOf(n)], y, 0] }); top = Math.max(top, y + heightOf(n.id)); }
      }
      for (const n of stations) {
        const x = iso ? d.TP * isolated + d.ISO + 64 * n.slot : d.TP * n.slot + d.SX, h = heightOf(n.id);
        stationX.set(n.id, x); places.set(n.id, { at: [x, YR + h / 2, RZ], face: true });
        top = Math.max(top, YR + h); xMin = Math.min(xMin, x - 40); xMax = Math.max(xMax, x + 40);
      }
      if (!places.size) return { places };
      const box = { min: [xMin, 0, Z_NEAR], max: [xMax, top + 64, Z_FAR] }, X0 = xMin - 44, X1 = xMax + 44, ink = pal.ink, accent = pal.accent;
      const lots = [], lotLines = [], shell = [], edges = [], kioskPosts = [], texts = [];
      const shellOf = (t, b, into) => {
        const x = t.x + d.DX[b], hw = HW[b], y0 = t.base[b], y1 = y0 + t.h[b];
        for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) into.push([[x + sx * hw, y0, sz * hw], [x + sx * hw, y1, sz * hw]]);
        into.push(K.rectXZ(x - hw, -hw, x + hw, hw, y1, true));
      };
      for (const t of cols.values()) {
        const lot = K.rectXZ(t.x - d.LW, -46, t.x + d.LW, 46, 0);
        lots.push(lot); lotLines.push(closed(lot));
        for (const b of SECTIONS) {
          if (!t.h[b]) continue;
          shellOf(t, b, shell);
          const x = t.x + d.DX[b], hw = HW[b], n = t.count[b] + (t.stack[b] ? 1 : 0);
          for (let i = 1; i < n; i++) { const y = t.base[b] + i * P[b]; edges.push([[x - hw, y, -hw], [x + hw, y, -hw]]); }
        }
        const key = model.columns[t.c], ag = key != null ? model.nodes.get('a:' + key) : null, sp = ag && typeof ag.space === 'string' ? ag.space.trim() : '';
        if (sp) {
          const kx = t.x - 30, hx = hexXY(kx, 30, -58, 8);
          kioskPosts.push([[kx, 0, -58], [kx, 22, -58]]); lots.push(hx); lotLines.push(closed(hx));
          texts.push({ text: K.cut(sp, 22, '...'), at: [t.x, 0, -100], color: pal.caption, alpha: .9, size: 10, align: 'center' });
        }
      }
      const ra = X0 + 40, rb = X1 - 40, ties = [];
      for (let x = ra; x <= rb && ties.length < 200; x += 25) ties.push([x, YR, RZ]);
      const lit = [];
      for (const [key, s] of model.sessions) {
        if (!cols.has(model.columns.indexOf(key))) continue;
        for (const [cid, c] of s.calls) { lit.push({ id: c.target, t: c.t, cid }); for (const r of c.touched) lit.push({ id: r, t: c.t, cid }); }
      }
      lit.sort((a, b) => b.t - a.t || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0));
      const litTool = [], litRes = [], taken = new Set();
      for (const l of lit) {
        if (taken.size >= 60) break;
        const v = model.visibleId(l.id), n = v && model.nodes.get(v), p = n && places.get(v);
        if (!p || taken.has(v) || n.col === DOCK) continue;
        const b = sectionOf(n);
        if (b !== 'tool' && b !== 'resource') continue;
        taken.add(v);
        (b === 'tool' ? litTool : litRes).push(K.rectXZ(p.at[0] - HW[b], -HW[b], p.at[0] + HW[b], HW[b], p.at[1], true));
      }
      const sv = selected ? model.visibleId(selected) : null, sel = sv ? model.nodes.get(sv) : null, selPlaced = !!(sel && places.has(sel.id));
      const ground = [], selLines = [], groundTo = sr => { for (const k of sr.usedBy || []) { const t = cols.get(model.columns.indexOf(k)); if (t) ground.push([[stationX.get(sr.id), 0, RZ], [t.x, 0, 46]]); } };
      if (selPlaced && sel.col !== DOCK) {
        const t = cols.get(sel.col), b = sectionOf(sel);
        for (const s of SECTIONS) if (t.h[s]) shellOf(t, s, selLines);
        if (b !== 'agent') { const p = places.get(sel.id).at; selLines.push(K.rectXZ(p[0] - HW[b], -HW[b], p[0] + HW[b], HW[b], p[1], true)); }
      } else if (selPlaced) groundTo(sel);
      if (iso) for (const n of stations) if (n.usedBy && model.columns[isolated] != null && n.usedBy.has(model.columns[isolated]) && !(selPlaced && sel.id === n.id)) groundTo(n);
      const scenery = K.nonEmpty([
        { fill: lots, color: pal.panel, alpha: .35 }, { lines: lotLines, color: ink, alpha: pal.floorLine, width: 1 },
        { lines: kioskPosts, color: ink, alpha: .35, width: 1 }, { lines: shell, color: ink, alpha: pal.post, width: .8 },
        { lines: edges, color: ink, alpha: .18, width: .6 },
        { lines: [[[ra, YR, RZ - 6], [rb, YR, RZ - 6]], [[ra, YR, RZ + 6], [rb, YR, RZ + 6]]], color: ink, alpha: .45, width: 1.2 },
        { lines: [ra, rb, ...stationX.values()].map(x => [[x, 0, RZ], [x, YR, RZ]]), color: ink, alpha: .3, width: .8 },
        { dots: ties, color: ink, alpha: .35, size: 1.2 }, { lines: litTool, color: pal.cls.tool, alpha: .85, width: 1.5 },
        { lines: litRes, color: pal.cls.resource, alpha: .85, width: 1.5 }, { lines: selLines, color: accent, alpha: .8, width: 1.4 },
        { lines: ground, color: accent, alpha: .6, width: 1 }
      ]).concat(texts);
      const first = [...cols.values()].sort((a, b) => a.c - b.c)[0];
      if (first) for (const [b, nm] of [['resource', 'RESOURCES'], ['tool', 'TOOLS'], ['subagent', 'SUBAGENTS']]) if (first.h[b])
        scenery.push({ text: nm, at: [first.x + d.DX[b] - HW[b] - 20, first.base[b] + 4, -HW[b]], color: pal.caption, alpha: .55, size: 9, align: 'right' });
      scenery.push({ text: 'MCP', at: [ra, YR + 14, RZ], color: pal.caption, alpha: .55, size: 9 });
      const bow = new Map();
      for (const s of model.sessions.values()) { let j = 0; for (const c of s.calls.values()) { for (const id of c.links) bow.set(id, j % 4); j++; } }
      let focus;
      if (selPlaced) {
        const p = places.get(sel.id), m = p.face ? p.at : [p.at[0], p.at[1] + heightOf(sel.id) / 2, p.at[2]];
        focus = { target: [clamp(m[0], box.min[0], box.max[0]), clamp(m[1], 0, box.max[1]), (box.min[2] + box.max[2]) / 2] };
      }
      return {
        places, box, scenery, focus, anchors: { west: [X0, 0, Z_NEAR + 60], east: [X1, 0, Z_NEAR + 60] },
        route(item, a, b) {
          const pm = a.middle, qm = b.middle, i = bow.get(item.id) || 0, ca = a.node.col, cb = b.node.col;
          if (item.kind === 'clash') return { points: K.quad(pm, [(pm[0] + qm[0]) / 2, 8 - (pm[1] + qm[1]) / 2, -260], qm, 14), weight: 1 };
          if (item.kind === 'tool' && ca >= 0) return K.quad(pm, separated ? [(pm[0] + qm[0]) / 2, Math.max(pm[1], qm[1]) + 30, -50 - 8 * i] : [d.TP * ca + 60 + 8 * i, (pm[1] + qm[1]) / 2, 0], qm, 14);
          if (item.kind === 'touch' && ca >= 0 && cb >= 0) return K.quad(pm, separated ? [(pm[0] + qm[0]) / 2, Math.min(pm[1], qm[1]), -90 - 8 * i] : [d.TP * cb - 60 - 8 * i, (pm[1] + qm[1]) / 2, 0], qm, 14);
          if (item.kind === 'touch' && ca === DOCK && cb >= 0) { const JL = d.TP * (cb - 1) + d.SX, j = [JL, YR + 4, RZ]; return [pm, [pm[0], YR + 4, RZ], j, ...K.quad(j, [JL, qm[1], 0], qm, 10).slice(1)]; }
          if (item.kind === 'mcp' && ca >= 0) {
            const J = d.TP * ca + d.SX; let tip = qm;
            if (b.node.cls === 'mcp' && b.node.ports) {
              const p = [...b.node.ports.keys()].indexOf(item.port);
              if (p >= 0 && p < PORT_CAP) { const t = -Math.PI / 2 + p * Math.PI / 4, x = 28 * Math.cos(t), y = 28 * Math.sin(t); tip = [0, 1, 2].map(k => qm[k] + x * FB.r[k] + y * FB.u[k]); }
            }
            return [...K.quad(pm, [J, pm[1], 0], [J, YR + 4, RZ], 10), [tip[0], YR + 4, RZ], tip];
          }
          return null;
        }
      };
    }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else (root.MonitorLooks = root.MonitorLooks || {})[look.id] = look;
})(typeof window === 'undefined' ? globalThis : window);
