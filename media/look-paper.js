/* Wyarden 3D monitor: Paper (Score) look. Light paper & ink engraving with musical-score space. */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes, K = E.spaceKit;

  const PAPER = '#f3f0e8', INK = '#1c1915', QUIET = '#6e6b65';
  const SERIF = "Palatino, 'Palatino Linotype', 'Iowan Old Style', Georgia, serif";
  const X0 = 128, PITCH = 176, Z_MCP = 220, WRAP = 12;
  const OFF = { subagent: 88, tool: 66, file: 44, url: 22, context: 0 };
  const KEY = { agent: [48, 88], tool: [80, 66], resource: [48, 22] };
  const COUNTED = { subagent: true, tool: true, resource: true };
  const lineOf = n => (n.cls === 'resource' ? (OFF[n.kind] ?? OFF.file) : OFF[n.cls]);
  const arched = (a, b, lift) => Array.from({ length: 15 }, (_, i) => E.arch(a, b, i / 14, lift));
  const apart = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);

  const look = {
    id: 'paper', name: 'Score', themeName: 'Paper', themes: ['paper-dark', 'signal-house'], theme: 'light',
    claims: {}, font: SERIF, lineWidth: .8, glow: false, caption: t => t,
    palette: {
      bg: PAPER, panel: PAPER, line: INK, ink: INK, caption: INK, muted: QUIET, accent: INK,
      cls: { agent: INK, subagent: INK, tool: INK, resource: INK, mcp: INK },
      state: { needs: INK, failed: INK, working: INK, unclear: INK, idle: INK, done: INK },
      clash: INK, fill: .04, solid: .92, floorFill: 0, floorLine: .5, post: .18, captionBack: 0, captionHalo: .9
    },
    page: {
      ui: SERIF, headFont: SERIF, titleFont: SERIF, titleStyle: 'normal', titleWeight: '500', titleSize: '20px',
      titleSpacing: '-0.03em', titleCase: 'none', titleColor: INK, labelSpacing: '0px', labelCase: 'none', radius: '0px'
    },
    backdrop(scene) {
      const { min, max } = scene.bounds, pal = this.palette;
      if (scene.floors && typeof scene.floors === 'object') {
        const y = Math.max(...['agent', 'mcp', 'tool', 'resource'].map(f => scene.floors[f])) + 105;
        const x0 = min[0] - 40, x1 = max[0] + 40, z = max[2] + 30;
        return [
          { text: 'Wyarden', at: [x0, y + 10, z], color: pal.ink, alpha: 1, size: 40, align: 'left' },
          { lines: [[[x0, y, z], [x1, y, z]]], color: pal.line, alpha: .9, width: .7 }
        ];
      }
      const x0 = min[0], x1 = max[0], z = max[2] - 40;
      return [
        { text: 'Wyarden', at: [x0, 0, z + 12], color: pal.ink, alpha: 1, size: 40, align: 'left' },
        { lines: [[[x0, 0, z], [x1, 0, z]]], color: pal.line, alpha: .9, width: .7 }
      ];
    },
    mesh: key => S.paperMesh(key, 'Paper'),
    space: {
      id: 'score', walk: 'swap',
      words: {
        isolate: { label: 'One staff', title: 'The selected session’s staff alone, wrapped down the page, under the MCP servers' },
        separate: { label: 'Wide beats', title: 'Twice the room between beats, so the notes and their names spread out' },
        help: 'Each session is a staff. Up and Down walk one kind of thing (agents and subagents, tools, or files, addresses ' +
          'and context), this staff’s and then the next’s. Left and Right change kind inside the session, by way of the ' +
          'MCP servers. Page Up and Page Down step through everything, Home and End go to the ends, Escape clears the ' +
          'selection or leaves One staff, Enter shows one staff, Ctrl+Enter opens the selected file or address. ' +
          'Plus and minus scroll the page. Shift and an arrow moves it a step. F frames all, R goes back to the start.'
      },
      camera: { start: { yaw: 0, pitch: 1.1 }, turn: 'locked', tilt: 'locked', drag: 'ground', altDrag: 'ground', wheel: 'scroll', zoom: [260, 14000], flat: true, select: 'none' },
      layout({ model, selected, isolated, separated, palette }) {
        const quiet = palette.muted, BEAT = separated ? 88 : 44, MCP_STEP = separated ? 144 : 72, one = isolated != null;
        const shown = n => n.col < 0 || !one || n.col === isolated;
        const counts = new Map(), notes = [];
        for (const n of model.nodes.values()) {
          if (!COUNTED[n.cls] || n.col < 0 || !shown(n)) continue;
          const b = counts.get(n.col) || 0;
          counts.set(n.col, b + 1); notes.push({ n, b });
        }
        const beatAt = (col, b) => (one ? [X0 + BEAT * (b % WRAP), -PITCH * Math.floor(b / WRAP)] : [X0 + BEAT * b, -PITCH * col]);
        const places = new Map(), bottom = new Map(), rests = new Map(), agents = new Map();
        let imax = -1;
        for (const n of model.nodes.values()) {
          if (n.folded || COUNTED[n.cls] || !shown(n)) continue;
          if (n.col < 0) { places.set(n.id, { at: [n.cls === 'mcp' ? X0 + MCP_STEP * n.slot : 48, 0, Z_MCP] }); continue; }
          const Z = one ? 0 : -PITCH * n.col, k = n.cls === 'agent' ? [0, 44] : KEY[n.floor] || KEY.tool;
          if (n.cls === 'agent') agents.set(n.col, n);
          places.set(n.id, { at: [k[0], 0, Z + k[1]] }); bottom.set(n.id, Z); imax = Math.max(imax, n.col);
        }
        for (const { n, b } of notes) {
          const [x, Z] = beatAt(n.col, b), z = Z + lineOf(n);
          if (n.folded) { if (!rests.has(n.col)) rests.set(n.col, []); rests.get(n.col).push([[x - 6, 0, z - 3], [x + 6, 0, z - 3]]); continue; }
          places.set(n.id, { at: [x, 0, z] }); bottom.set(n.id, Z); imax = Math.max(imax, n.col);
        }
        let kmax = 0;
        for (const [col, k] of counts) if (one || col <= imax) kmax = Math.max(kmax, k);
        const sys = one ? Math.max(1, Math.ceil((counts.get(isolated) || 0) / WRAP)) : 0;
        const R = Math.max(X0 + MCP_STEP * 7 + 64, X0 + 64 + BEAT * ((one ? WRAP : kmax) - 1));
        const thin = [], thick = [], bars = [], clef = [], rest = [], tacet = [], play = [], texts = [];
        const staff = (Z, into) => { for (let l = 0; l <= 4; l++) into.push([[-20, 0, Z + 22 * l], [R, 0, Z + 22 * l]]); into.push([[-20, 0, Z], [-20, 0, Z + 88]]); };
        const finalBar = (z0, z1) => { thin.push([[R - 5, 0, z0], [R - 5, 0, z1]]); thick.push([[R, 0, z0], [R, 0, z1]]); };
        const barLines = (Z, beats) => { for (let m = 1; 4 * m <= beats - 1; m++) { const x = X0 + BEAT * 4 * m - BEAT / 2; bars.push([[x, 0, Z], [x, 0, Z + 88]]); } };
        const name = (col, Z) => {
          const a = agents.get(col), s = a && typeof a.space === 'string' ? a.space.trim() : '';
          if (s) texts.push({ text: K.cut(s, 48), at: [-36, 0, Z + 44], color: palette.caption, alpha: 1, size: 11, align: 'right' });
        };
        thin.push([[-20, 0, Z_MCP], [R, 0, Z_MCP]]); finalBar(Z_MCP - 11, Z_MCP + 11);
        clef.push([[2, 0, Z_MCP - 11], [2, 0, Z_MCP + 11]], [[8, 0, Z_MCP - 11], [8, 0, Z_MCP + 11]]);
        texts.push({ text: 'MCP servers', at: [-36, 0, Z_MCP], color: palette.caption, alpha: 1, size: 11, align: 'right' });
        if (one) {
          const k = counts.get(isolated) || 0;
          for (let j = 0; j < sys; j++) {
            const Z = -PITCH * j;
            staff(Z, model.columns[isolated] != null ? thin : tacet); barLines(Z, Math.min(WRAP, k - WRAP * j));
            if (j > 0 && j <= 30) texts.push({ text: String(WRAP * j + 1), at: [-36, 0, Z + 44], color: quiet, alpha: 1, size: 10, align: 'right' });
          }
          finalBar(-PITCH * (sys - 1), -PITCH * (sys - 1) + 88); name(isolated, 0);
        } else {
          for (let i = 0; i <= imax; i++) {
            const Z = -PITCH * i;
            if (model.columns[i] == null) { staff(Z, tacet); texts.push({ text: 'tacet', at: [-36, 0, Z + 44], color: quiet, alpha: 1, size: 10, align: 'right' }); }
            else { staff(Z, thin); finalBar(Z, Z + 88); barLines(Z, counts.get(i) || 0); name(i, Z); }
          }
        }
        const shownRests = [...rests.entries()].filter(([col]) => one || col <= imax).map(([, r]) => r);
        const total = shownRests.reduce((a, r) => a + r.length, 0);
        const share = total > 600 ? Math.floor(600 / Math.max(1, shownRests.length)) : Infinity;
        for (const r of shownRests) rest.push(...(r.length > share ? r.slice(r.length - share) : r));
        const sel = selected && places.has(selected) ? model.nodes.get(selected) : null;
        if (sel && COUNTED[sel.cls]) { const x = places.get(selected).at[0], Z = bottom.get(selected); play.push([[x, 0, Z - 14], [x, 0, Z + 102]]); }
        const scenery = K.nonEmpty([
          { lines: thin, alpha: .5, width: .7 }, { lines: thick, alpha: .5, width: 2 }, { lines: bars, alpha: .36, width: .6 },
          { lines: clef, alpha: 1, width: 2.5 }, { lines: rest, alpha: 1, width: 3.5 },
          { lines: tacet, alpha: .2, width: .7 }, { lines: play, alpha: .6, width: .7 }
        ]).concat(texts);
        const low = -PITCH * (one ? sys - 1 : Math.max(imax, 0)) - 40;
        return {
          places, scenery, box: { min: [-200, 0, low], max: [R, 60, 340] },
          route(item, a, b) {
            const A = a.middle, B = b.middle;
            if (!A || !B) return null;
            if (item.kind === 'clash') return { points: arched(A, B, 58 + .1 * apart(A, B)), weight: 1 };
            if (item.kind === 'mcp') { const P = b.port || B; return arched(A, P, 20 + .1 * apart(A, P)); }
            if (item.kind === 'tool') return arched(A, B, 20 + .1 * apart(A, B));
            if (item.kind !== 'touch') return null;
            if (a.node.col < 0) return arched(A, B, 20 + .1 * apart(A, B));
            const za = bottom.get(a.id), zb = bottom.get(b.id);
            if (za == null && zb == null) return null;
            const Z = Math.min(za ?? zb, zb ?? za);
            return K.quad(A, [(A[0] + B[0]) / 2, 0, Z - 22 - Math.min(40, .05 * Math.abs(B[0] - A[0]))], B, 14);
          }
        };
      }
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
