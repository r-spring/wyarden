/* Wyarden 3D monitor: the "Paper" look. The landing page, light: warm paper, brown-black ink, hairline rules,
 * a Palatino serif and a very large title of medium weight, set tight. No accent colour at all.
 *
 * Source: this repository, public/index.html (lines 14-15: paper #f3f0e8 and ink #1c1915; line 16: the serif
 * stack; line 28: the hairline rule in ink under the header; lines 30-34: the title, weight 500, -0.03em).
 * Changed:
 * - The page is flat, so it has no shapes. The shapes here are plain solids of this look's own, drawn as an
 *   engraving is: thin ink lines on paper, a hatched top on the cube, ruled lines on a sheet. One ink for every
 *   class, so the classes are told apart by shape alone (an obelisk, a small pyramid, a hatched cube, a drum, a
 *   ruled sheet, a globe, a pennant, a pile of sheets). It claims neither of the monitor's two rules.
 * - The page has no second text colour. The quiet text here is the ink at 62% on the paper (#6e6b65), worked out
 *   from those two, so the page's quiet lines stay readable.
 * - Every state mark, the clash arc, the focus ring and a pressed button are the ink: the page has no accent.
 * - The title is 20 px, the most the monitor's bar holds (4.6rem on the page). The page's title "Wyarden" and
 *   its hairline rule are drawn as a still backdrop at the head of the page, at 40 px.
 *
 * Its relatives: `paper-dark` is this page turned over; `signal-house` has colour and dark panels, this has
 * one ink and neither.
 *
 * A look is palette, meshes and caption style, and this one carries a space, "Score" (below): its own rule for
 * where a node stands, what is drawn between the nodes, how a call's line runs and what the camera does. Each
 * session is a staff on one sheet of music paper; left to right is the order in which its things first
 * appeared. See LOOKS.md, "Spaces".
 */
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  const PAPER = '#f3f0e8', INK = '#1c1915', QUIET = '#6e6b65';     // index.html lines 14-15; QUIET: see above
  const SERIF = "Palatino, 'Palatino Linotype', 'Iowan Old Style', Georgia, serif";   // index.html line 16

  /** Parallel strokes across the top of a box `w` by `d` at height `y`: an engraver's hatching. */
  function hatch(w, d, y, count) {
    const out = [];
    for (let i = 1; i <= count; i++) {
      const t = -w / 2 + (w * i) / (count + 1);
      out.push(S.path([[t, y, -d / 2], [t, y, d / 2]]));
    }
    return out;
  }

  const look = {
    id: 'paper',
    name: 'Score',
    themeName: 'Paper',                // its palette, as a theme any look can wear (themes.js)
    themes: ['paper-dark', 'signal-house'], // with its own, the three themes it offers first
    theme: 'light',
    // One ink for five classes: told apart by shape only, like an engraving.
    claims: {},
    font: SERIF,
    lineWidth: .8,
    glow: false,
    caption: text => text,             // the page sets its words as written: no capitals added
    palette: {
      bg: PAPER, panel: PAPER, line: INK, ink: INK, caption: INK, muted: QUIET, accent: INK,
      cls: { agent: INK, subagent: INK, tool: INK, resource: INK, mcp: INK },
      state: { needs: INK, failed: INK, working: INK, unclear: INK, idle: INK, done: INK },
      clash: INK,
      // Ink lines on paper: next to no tint, and the paper hides what stands behind a shape.
      fill: .04, solid: .92, floorFill: 0, floorLine: .5, post: .18, captionBack: 0, captionHalo: .9
    },
    page: {
      ui: SERIF, headFont: SERIF,
      titleFont: SERIF, titleStyle: 'normal', titleWeight: '500', titleSize: '20px', titleSpacing: '-0.03em',
      titleCase: 'none', titleColor: INK,
      labelSpacing: '0px', labelCase: 'none', radius: '0px'
    },
    /** The page's header: its title, very large and tight, over one hairline rule in ink. Still: it reads the box
        alone. On the score's page (scene.bounds is the space's box) it lies on the sheet at the head of the page,
        40 below the box's top; on the floors (a refused space, or the backdrop test) above the building's back. */
    backdrop(scene) {
      const { min, max } = scene.bounds, pal = this.palette;        // a theme's palette: the title in its ink, the rule in its line
      if (scene.floors && typeof scene.floors === 'object') {
        const top = Math.max(...['agent', 'mcp', 'tool', 'resource'].map(f => scene.floors[f]));
        const x0 = min[0] - 40, x1 = max[0] + 40, z = max[2] + 30, y = top + 105;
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
    mesh(key) {
      switch (key) {
        // An obelisk on its plinth.
        case 'agent': return S.merge(S.box(22, 4, 22), S.prism(4, 10, 40, 4, Math.PI / 4), S.pyramid(4, 10, 9, 44, Math.PI / 4));
        // A small pyramid.
        case 'subagent': return S.pyramid(4, 14, 20, 0, Math.PI / 4);
        // A cube with a hatched top.
        case 'tool': return S.merge(S.box(22, 22, 22), ...hatch(22, 22, 22, 4));
        // A drum: ten-sided, with its lid's rim.
        case 'mcp': return S.merge(S.prism(10, 17, 15), S.ring(11, 10, 'xz', 15));
        // A ruled sheet, as the page's own lines.
        case 'resource.file': return S.merge(S.box(22, 2, 28), S.path([[-7, 2, -9], [7, 2, -9]]), S.path([[-7, 2, -4], [7, 2, -4]]), S.path([[-7, 2, 1], [7, 2, 1]]), S.path([[-7, 2, 6], [2, 2, 6]]));
        // A globe: two meridians, the equator and one parallel.
        case 'resource.url': return S.merge(S.ring(11, 16, 'xy', 11), S.ring(11, 16, 'zy', 11), S.ring(11, 16, 'xz', 11), S.ring(8, 12, 'xz', 18.5));
        // A pennant laid flat, with a ruled line inside.
        case 'resource.context': return S.merge(S.prism(3, 14, 3, 0, -Math.PI / 2), S.path([[-4, 3, -6], [-4, 3, 6]]));
        // A pile of sheets.
        case 'stack': return S.merge(S.box(22, 1.5, 28), S.box(22, 1.5, 28, 4.5), S.box(22, 1.5, 28, 9), S.box(22, 1.5, 28, 13.5));
      }
      throw new Error('Paper look: no mesh for "' + key + '"');
    }
  };

  /* ---------- the space: a score ----------
   * One sheet of music paper, the plane y = 0, seen from in front at a fixed slant with no perspective; world +z
   * runs up the page. Each session is a staff of five ruled lines, the staves down the page by column. The agent is
   * the clef, at the head of its staff on the middle line. The five lines are its classes, top to bottom:
   * subagents, tools, files, addresses, context. Every other thing the session has had is a note on its class's
   * line, at its beat: its rank among the session's things in the order the model made them, folded things
   * counted. So a new thing is written at the right-hand end, a thing that folds leaves a rest in its own beat, and
   * it comes back to that beat. The "+N" piles stand in the key signature, between the clef and the first beat.
   * The MCP servers stand by dock slot on a one-line percussion staff at the head of the page, under the title.
   *
   * A place is worked out from the model's order and a node's address, and from the owner's Isolate and Separate:
   * the only thing that moves on an event is the model forgetting an old folded thing (past 200 in one cell), which
   * moves the later notes of that session one beat left.
   */
  const X0 = 128, PITCH = 176, Z_MCP = 220, WRAP = 12;          // beat 0's x; staff to staff; the percussion line; beats to a system
  const OFF = { subagent: 88, tool: 66, file: 44, url: 22, context: 0 };   // each class's line above the bottom line
  const KEY = { agent: [48, 88], tool: [80, 66], resource: [48, 22] };     // a pile's key place by floor: x, line
  const COUNTED = { subagent: true, tool: true, resource: true };
  const lineOf = n => (n.cls === 'resource' ? (OFF[n.kind] != null ? OFF[n.kind] : OFF.file) : OFF[n.cls]);
  const arched = (a, b, lift) => { const out = []; for (let i = 0; i <= 14; i++) out.push(E.arch(a, b, i / 14, lift)); return out; };
  const apart = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
  const cut = s => (s.length > 48 ? s.slice(0, 47) + '…' : s);

  look.space = {
    id: 'score',
    words: {
      isolate: { label: 'One staff', title: 'The selected session’s staff alone, wrapped down the page, under the MCP servers' },
      separate: { label: 'Wide beats', title: 'Twice the room between beats, so the notes and their names spread out' },
      help: 'Each session is a staff. Up and Down walk one kind of thing (agents and subagents, tools, or files, addresses ' +
        'and context), this staff’s and then the next’s. Left and Right change kind inside the session, by way of the ' +
        'MCP servers. Page Up and Page Down step through everything, Home and End go to the ends, Escape clears the ' +
        'selection or leaves One staff, Enter shows one staff, Ctrl+Enter opens the selected file or address. ' +
        'Plus and minus scroll the page. Shift and an arrow moves it a step. F frames all, R goes back to the start.'
    },
    // A flat page that starts tilted. Touch drags and the plus and minus keys move along it.
    camera: {
      start: { yaw: 0, pitch: 1.1 }, turn: 'locked', tilt: 'locked',
      drag: 'ground', altDrag: 'ground', wheel: 'scroll', zoom: [260, 14000], flat: true, select: 'none'
    },
    walk: 'swap',

    layout(input) {
      const { model, selected, isolated, separated } = input, QUIET = input.palette.muted;     // a theme's quiet text
      const BEAT = separated ? 88 : 44, MCP_STEP = separated ? 144 : 72, one = isolated != null;
      const shown = n => n.col < 0 || !one || n.col === isolated;

      // One pass in the model's order: each session thing's beat, folded things counted. K is a staff's beat count.
      const K = new Map(), notes = [];
      for (const n of model.nodes.values()) {
        if (!COUNTED[n.cls] || n.col < 0 || !shown(n)) continue;
        const b = K.get(n.col) || 0;
        K.set(n.col, b + 1); notes.push({ n, b });
      }
      // A beat's x and its staff's bottom line: the full score has one staff per column; One staff wraps into systems.
      const beatAt = (col, b) => (one ? [X0 + BEAT * (b % WRAP), -PITCH * Math.floor(b / WRAP)] : [X0 + BEAT * b, -PITCH * col]);
      const staffZ = col => (one ? 0 : -PITCH * col);

      const places = new Map(), bottom = new Map(), rests = new Map(), agents = new Map();
      let imax = -1;
      for (const n of model.nodes.values()) {
        if (n.folded || COUNTED[n.cls] || !shown(n)) continue;
        if (n.col < 0) { places.set(n.id, { at: [n.cls === 'mcp' ? X0 + MCP_STEP * n.slot : 48, 0, Z_MCP] }); continue; }
        const Z = staffZ(n.col), k = n.cls === 'agent' ? [0, 44] : KEY[n.floor] || KEY.tool;
        if (n.cls === 'agent') agents.set(n.col, n);
        places.set(n.id, { at: [k[0], 0, Z + k[1]] }); bottom.set(n.id, Z); imax = Math.max(imax, n.col);
      }
      for (const { n, b } of notes) {
        const [x, Z] = beatAt(n.col, b), z = Z + lineOf(n);
        if (n.folded) { if (!rests.has(n.col)) rests.set(n.col, []); rests.get(n.col).push([[x - 6, 0, z - 3], [x + 6, 0, z - 3]]); continue; }
        places.set(n.id, { at: [x, 0, z] }); bottom.set(n.id, Z); imax = Math.max(imax, n.col);
      }

      // The page's right edge, over the shown staves, with the current beat.
      let Kmax = 0;
      for (const [col, k] of K) if (one || col <= imax) Kmax = Math.max(Kmax, k);
      const S = one ? Math.max(1, Math.ceil((K.get(isolated) || 0) / WRAP)) : 0;
      const R = one ? Math.max(X0 + MCP_STEP * 7 + 64, X0 + BEAT * (WRAP - 1) + 64)
        : Math.max(X0 + MCP_STEP * 7 + 64, X0 + 64 + BEAT * (Kmax - 1));

      // Scenery: one item per stroke style, all ink on the sheet, then the words.
      const thin = [], thick = [], bars = [], clef = [], rest = [], tacet = [], play = [], texts = [];
      const staff = (Z, into) => {
        for (let l = 0; l <= 4; l++) into.push([[-20, 0, Z + 22 * l], [R, 0, Z + 22 * l]]);
        into.push([[-20, 0, Z], [-20, 0, Z + 88]]);
      };
      const finalBar = (z0, z1) => { thin.push([[R - 5, 0, z0], [R - 5, 0, z1]]); thick.push([[R, 0, z0], [R, 0, z1]]); };
      const barLines = (Z, beats) => { for (let m = 1; 4 * m <= beats - 1; m++) { const x = X0 + BEAT * 4 * m - BEAT / 2; bars.push([[x, 0, Z], [x, 0, Z + 88]]); } };
      const name = (col, Z) => {
        const a = agents.get(col), s = a && typeof a.space === 'string' ? a.space.trim() : '';
        if (s) texts.push({ text: cut(s), at: [-36, 0, Z + 44], color: input.palette.caption, alpha: 1, size: 11, align: 'right' });      // the caption's colour: in another theme the line's is a pale rule
      };
      // The percussion staff at the head: one line, its clef of two strokes, its double bar.
      thin.push([[-20, 0, Z_MCP], [R, 0, Z_MCP]]); finalBar(Z_MCP - 11, Z_MCP + 11);
      clef.push([[2, 0, Z_MCP - 11], [2, 0, Z_MCP + 11]], [[8, 0, Z_MCP - 11], [8, 0, Z_MCP + 11]]);
      texts.push({ text: 'MCP servers', at: [-36, 0, Z_MCP], color: input.palette.caption, alpha: 1, size: 11, align: 'right' });

      if (one) {
        // One staff: the part in systems of WRAP beats down the page; the double bar on the last system.
        const k = K.get(isolated) || 0;
        for (let j = 0; j < S; j++) {
          const Z = -PITCH * j;
          staff(Z, model.columns[isolated] != null ? thin : tacet); barLines(Z, Math.min(WRAP, k - WRAP * j));
          if (j > 0 && j <= 30) texts.push({ text: String(WRAP * j + 1), at: [-36, 0, Z + 44], color: QUIET, alpha: 1, size: 10, align: 'right' });
        }
        finalBar(-PITCH * (S - 1), -PITCH * (S - 1) + 88);
        name(isolated, 0);
      } else {
        // The full score: a staff per session's column, a faint "tacet" staff for a column with no session above the last.
        for (let i = 0; i <= imax; i++) {
          const Z = -PITCH * i;
          if (model.columns[i] == null) {
            staff(Z, tacet);
            texts.push({ text: 'tacet', at: [-36, 0, Z + 44], color: QUIET, alpha: 1, size: 10, align: 'right' });
            continue;
          }
          staff(Z, thin); finalBar(Z, Z + 88); barLines(Z, K.get(i) || 0); name(i, Z);
        }
      }
      // The rests, at most 600: past that each shown staff keeps its share, the right-most first.
      const shownRests = [...rests.entries()].filter(([col]) => one || col <= imax).map(([, r]) => r);
      let total = 0;
      for (const r of shownRests) total += r.length;
      const share = total > 600 ? Math.floor(600 / Math.max(1, shownRests.length)) : Infinity;
      for (const r of shownRests) rest.push(...(r.length > share ? r.slice(r.length - share) : r));
      // The playhead: a hairline through the selected note's beat, before and after in time.
      const sel = selected && places.has(selected) ? model.nodes.get(selected) : null;
      if (sel && COUNTED[sel.cls]) { const x = places.get(selected).at[0], Z = bottom.get(selected); play.push([[x, 0, Z - 14], [x, 0, Z + 102]]); }

      const scenery = [];
      const add = (lines, alpha, width) => { if (lines.length) scenery.push({ lines, alpha, width }); };
      add(thin, .5, .7); add(thick, .5, 2); add(bars, .36, .6); add(clef, 1, 2.5); add(rest, 1, 3.5);
      if (tacet.length) scenery.push({ lines: tacet, alpha: .2, width: .7 });
      add(play, .6, .7);
      scenery.push(...texts);

      const low = one ? -PITCH * (S - 1) - 40 : -PITCH * Math.max(imax, 0) - 40;
      return {
        places, scenery, box: { min: [-200, 0, low], max: [R, 60, 340] },
        // Calls are slurs over the staff (lifted along y, which shows as a bow upward); touches are ties drawn on the
        // paper, bowing down the page under the staff; a clash is a high arch between two staves.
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
          const Z = Math.min(za == null ? zb : za, zb == null ? za : zb);
          const c = [(A[0] + B[0]) / 2, 0, Z - 22 - Math.min(40, .05 * Math.abs(B[0] - A[0]))], out = [];
          for (let i = 0; i <= 14; i++) { const t = i / 14; out.push([0, 1, 2].map(k => (1 - t) * (1 - t) * A[k] + 2 * t * (1 - t) * c[k] + t * t * B[k])); }
          return out;
        }
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
