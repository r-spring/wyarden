/* Monitor 3D mock-up, the renderer: what a node looks like. Its mesh, colour and size, the words of its caption and
 * the caption's colour, its fill, its state mark, and its icon in the legend. The view's own methods for these are
 * here (ViewNodes); engine.js makes them the view's.
 *
 * Split from engine.js, which puts the renderer together (MonitorEngine).
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const M = inNode ? require('./model.js') : root.MonitorModel;
  const G = inNode ? require('./engine-geometry.js') : root.MonitorEngineGeometry;
  const B = inNode ? require('./engine-backdrop.js') : root.MonitorEngineBackdrop;
  const { TAU, NO_DASH, MAX_GROWTH, PROVIDERS, TITLE_SHOWN, TITLE_RESTING, modelName, project, hull, TOOL_KINDS, toolKind, FILE_ACTIVITY, fileExtOf, fileTypeOf, fileActivityOf, folderOf, folderColorOf, lookMesh, filled, trace } = G;
  const { groundColors } = B;

  /* ---------- a caption in its node's colour ----------
   * palette.captionNode: true asks for the first line of a resting caption in its node's colour (its class's, or its
   * provider's). The selected and the pointed-at caption keep palette.ink, and the second line keeps palette.muted.
   * A caption must stay readable, so the colour is used only where its contrast is CAPTION_FLOOR to 1 or more against
   * every colour of the ground (WCAG 2's ratio; 4.5 is its floor for small text). Below the floor, and for a colour
   * that is not written as #rgb, #rrggbb or rgb(r, g, b), that caption keeps palette.caption. Never a state's colour.
   */
  const CAPTION_FLOOR = 4.5;
  const lumKept = new Map();
  function rgbOf(color) {
    const text = typeof color === 'string' ? color.trim().toLowerCase() : '';
    let rgb = null, m;
    if ((m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text))) rgb = [m[1] + m[1], m[2] + m[2], m[3] + m[3]].map(v => parseInt(v, 16));
    else if ((m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(text))) rgb = [m[1], m[2], m[3]].map(v => parseInt(v, 16));
    else if ((m = /^rgb\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*\)$/.exec(text))) rgb = [m[1], m[2], m[3]].map(Number);
    return rgb && rgb.every(v => v <= 255) ? rgb : null;
  }
  /** The relative luminance of a colour written as #rgb, #rrggbb or rgb(r, g, b); null for any other text. */
  function luminance(color) {
    if (lumKept.has(color)) return lumKept.get(color);
    const rgb = rgbOf(color);
    let out = null;
    if (rgb) {
      const [r, g, b] = rgb.map(v => { const c = v / 255; return c <= .03928 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4); });
      out = .2126 * r + .7152 * g + .0722 * b;
    }
    if (lumKept.size > 400) lumKept.clear();
    lumKept.set(color, out);
    return out;
  }
  /** The contrast of two colours, from 1 to 21; 0 when either cannot be read. */
  function contrast(a, b) {
    const la = luminance(a), lb = luminance(b);
    return la === null || lb === null ? 0 : (Math.max(la, lb) + .05) / (Math.min(la, lb) + .05);
  }
  /** The colour of the first line of a resting caption of a node whose colour is `color`. */
  function captionColor(pal, color) {
    if (pal.captionNode !== true) return pal.caption;
    for (const ground of groundColors(pal)) if (contrast(color, ground) < CAPTION_FLOOR) return pal.caption;
    return color;
  }

  const nodeFillByPalette = new WeakMap();
  function nodeFill(pal, color, highlighted) {
    let byColor = nodeFillByPalette.get(pal);
    if (!byColor) { byColor = new Map(); nodeFillByPalette.set(pal, byColor); }
    let pair = byColor.get(color);
    if (!pair) {
      const bg = rgbOf(pal.bg), ink = rgbOf(color);
      // A mesh needs one canvas fill when its backing and tint can be composed in advance.
      pair = [1, 2].map(multiplier => {
        const tint = Math.min(1, pal.fill * multiplier);
        if (!(bg && ink && pal.solid && tint)) return null;
        const backing = pal.solid * (1 - tint), alpha = tint + backing;
        const channels = ink.map((value, i) => Math.round((value * tint + bg[i] * backing) / alpha));
        return { alpha, color: 'rgb(' + channels.join(',') + ')' };
      });
      byColor.set(color, pair);
    }
    return pair[highlighted ? 1 : 0];
  }

  /** How big a state mark is drawn beside a node at this scale, its backdrop disc radius, and how far out from the node's corner its centre stands (in disc radii). */
  const BADGE_MIN = 2.5;
  const badgeSize = scale => Math.max(2.6, Math.min(8, 1.5 + scale * 8.5));
  const badgeDiscRadius = (shape, s) => (shape === 'dot'
    ? s * .42 + Math.max(.9, Math.min(1.6, s * .28))
    : s + Math.max(1, Math.min(2.5, s * .42)));
  const BADGE_OUT = .72;
  function drawBadge(ctx, shape, x, y, s, color, backdrop) {
    if (!shape) return;
    ctx.setLineDash(NO_DASH); ctx.globalAlpha = .92; ctx.fillStyle = backdrop;
    ctx.beginPath(); ctx.arc(x, y, badgeDiscRadius(shape, s), 0, TAU); ctx.fill();
    ctx.globalAlpha = 1; ctx.fillStyle = color; ctx.strokeStyle = color; ctx.lineWidth = Math.max(.75, s * .24);
    ctx.beginPath();
    if (shape === 'pyramid') { ctx.moveTo(x, y - s); ctx.lineTo(x + s, y + s * .8); ctx.lineTo(x - s, y + s * .8); ctx.closePath(); ctx.fill(); }
    else if (shape === 'cross') { ctx.moveTo(x - s * .8, y - s * .8); ctx.lineTo(x + s * .8, y + s * .8); ctx.moveTo(x + s * .8, y - s * .8); ctx.lineTo(x - s * .8, y + s * .8); ctx.lineWidth = Math.max(1.1, s * .36); ctx.stroke(); }
    else if (shape === 'globe') { ctx.arc(x, y, s * .9, 0, TAU); ctx.moveTo(x - s * .9, y); ctx.lineTo(x + s * .9, y); ctx.moveTo(x + s * .4, y); ctx.ellipse(x, y, s * .4, s * .9, 0, 0, TAU); ctx.stroke(); }
    else if (shape === 'diamond') { ctx.moveTo(x, y - s); ctx.lineTo(x + s * .8, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s * .8, y); ctx.closePath(); ctx.fill(); }
    else if (shape === 'hourglass') { ctx.moveTo(x - s * .7, y - s * .9); ctx.lineTo(x + s * .7, y - s * .9); ctx.lineTo(x - s * .7, y + s * .9); ctx.lineTo(x + s * .7, y + s * .9); ctx.closePath(); ctx.stroke(); }
    else if (shape === 'dot') { ctx.arc(x, y, s * .42, 0, TAU); ctx.fill(); }
  }
  function dotSprites(palette, ratio) {
    if (typeof root.OffscreenCanvas !== 'function' || !(ratio > 0 && ratio <= 4)) return null;
    // The quiet mark repeats on most nodes. Round radii to eighths of a CSS pixel in one strip per colour.
    const cell = Math.ceil(14 * ratio), width = cell / ratio, count = 45;
    const strips = new Map();
    return { palette, ratio, draw(ctx, x, y, radius, color) {
      let strip = strips.get(color);
      if (!strip) {
        const canvas = new root.OffscreenCanvas(cell * count, cell), source = canvas.getContext('2d');
        if (!source) return false;
        strip = { canvas, source, ready: new Uint8Array(count) };
        strips.set(color, strip);
      }
      const slot = Math.max(0, Math.min(count - 1, Math.round((radius - BADGE_MIN) * 8))), offset = slot * cell;
      if (!strip.ready[slot]) {
        strip.source.setTransform(ratio, 0, 0, ratio, offset, 0);
        drawBadge(strip.source, 'dot', width / 2, width / 2, BADGE_MIN + slot / 8, color, palette.bg);
        strip.ready[slot] = 1;
      }
      ctx.globalAlpha = 1;
      ctx.drawImage(strip.canvas, offset, 0, cell, cell, x - width / 2, y - width / 2, width, width);
      return true;
    } };
  }
  /**
   * The camera of an icon of `size` px. A mesh that fits the icon as it always was drawn (from 84 away, looking at 11
   * above the floor) keeps exactly that camera, and so does one whose tip leaves the icon by no more than ICON.slack of
   * its size: the NEXUS mock-up's agent does, by 4.7 %, and its icon stays as it was. Any other mesh (a mesh may be 80
   * tall, and that camera shows about 45) is looked at in its middle, from as far back as it takes to show all of it a
   * stroke's width inside the edge.
   */
  const ICON = { yaw: -0.5, pitch: 0.42, distance: 84, target: [0, 11, 0], slack: .06, pad: 1.5, far: 1200 };
  function iconCamera(mesh, size) {
    const usual = { yaw: ICON.yaw, pitch: ICON.pitch, distance: ICON.distance, target: ICON.target.slice() };
    const fits = (camera, pad) => mesh.vertices.every(v => { const q = project(v, camera, size, size); return q && q.x >= pad && q.x <= size - pad && q.y >= pad && q.y <= size - pad; });
    if (fits(usual, -size * ICON.slack)) return usual;
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    for (const v of mesh.vertices) for (let i = 0; i < 3; i++) { if (v[i] < low[i]) low[i] = v[i]; if (v[i] > high[i]) high[i] = v[i]; }
    const camera = { yaw: ICON.yaw, pitch: ICON.pitch, distance: ICON.far, target: [0, 1, 2].map(i => (low[i] + high[i]) / 2) };
    let near = ICON.distance, far = ICON.far;
    for (let i = 0; i < 22; i++) { camera.distance = (near + far) / 2; if (fits(camera, ICON.pad)) far = camera.distance; else near = camera.distance; }
    camera.distance = far;
    return camera;
  }
  /** One class's mesh on a small canvas, for the legend. */
  function drawIcon(ctx, look, key, color, size) {
    const mesh = lookMesh(look, key), camera = iconCamera(mesh, size);
    const pts = mesh.vertices.map(v => project(v, camera, size, size));
    ctx.clearRect(0, 0, size, size);
    ctx.globalAlpha = Math.min(1, look.palette.fill * 1.6); ctx.fillStyle = color;
    trace(ctx, filled(mesh, pts, hull(pts))); ctx.fill();
    ctx.globalAlpha = 1; ctx.strokeStyle = look.palette.outline || color; ctx.lineWidth = 1.2; ctx.lineJoin = 'round'; ctx.setLineDash(NO_DASH); ctx.beginPath();
    for (const [a, b] of mesh.lines) { ctx.moveTo(pts[a].x, pts[a].y); ctx.lineTo(pts[b].x, pts[b].y); }
    ctx.stroke();
  }

  const CONTEXT_WARN = 0.75;
  const CONTEXT_URGENT = 0.85;
  const PLINTH_MIN = 16;
  const PLINTH_MAX = 32;
  const PLINTH_PAD = 4.5;

  const pickColor = (...vals) => vals.find(v => typeof v === 'string' && v.trim()) || '#ffffff';

  /** Horizontal plinth ring radius in world units for a node mesh. */
  function plinthRadiusOf(mesh) {
    let maxR = 0;
    for (const v of mesh.vertices) {
      const r = Math.hypot(v[0], v[2]);
      if (r > maxR) maxR = r;
    }
    return Math.max(PLINTH_MIN, Math.min(PLINTH_MAX, maxR + PLINTH_PAD));
  }

  /** Context-pressure arc spec for an active/known agent node at >= 75% usage, else null. */
  function contextGauge(n, pal, lineWidth) {
    if (!n || n.cls !== 'agent' || n.status === 'done') return null;
    const context = n.context !== undefined ? n.context : n.facts?.context;
    const contextMax = n.contextMax !== undefined ? n.contextMax : n.facts?.contextMax;
    if (!Number.isFinite(context) || context < 0 || !Number.isFinite(contextMax) || contextMax <= 0) return null;
    const ratio = context / contextMax;
    if (!Number.isFinite(ratio) || ratio < CONTEXT_WARN) return null;
    const sweepRatio = Math.min(1, Math.max(CONTEXT_WARN, ratio));
    const urgent = ratio >= CONTEXT_URGENT;
    const state = pal && pal.state;
    const baseWidth = Number.isFinite(lineWidth) && lineWidth > 0 ? lineWidth : 1;
    const color = urgent
      ? pickColor(state?.needs, state?.failed, pal?.clash, pal?.accent, pal?.ink)
      : pickColor(state?.working, pal?.accent, pal?.ink);
    return {
      ratio,
      sweepRatio,
      urgent,
      color,
      alpha: urgent ? 0.92 : 0.58,
      width: urgent ? Math.max(1.8, baseWidth * 1.65) : Math.max(1.2, baseWidth * 1.15)
    };
  }

  /* The view's methods for what a node looks like (engine.js makes them the view's own). */
  class ViewNodes {
    /* ----- what a node looks like: class decides mesh and colour, state decides only the mark ----- */
    /** The provider of an agent, a subagent, or a stack of subagents: its own, else its session's. */
    providerOf(n) {
      if (n.cls !== 'stack' && typeof n.kind === 'string' && Object.prototype.hasOwnProperty.call(PROVIDERS, n.kind)) return n.kind;
      const key = n.owner || this.model.columns[n.col] || '';
      return String(key).split(':')[0];
    }
    /** An agent and its subagents are coloured by provider; tools by kind, folder drawers by folder, files by activity, others by class. */
    colorOf(n) {
      const pal = this.look.palette, cls = n.cls === 'stack' ? n.of : n.cls;
      if (toolKind(n)) return TOOL_KINDS[n.toolClass].color;
      if (n.drawer) return n.folderColor || folderColorOf(n.folder) || pal.cls.resource;
      const act = fileActivityOf(n);
      if (act) return FILE_ACTIVITY[act].color;
      if (cls !== 'agent' && cls !== 'subagent') return pal.cls[cls];
      const kind = this.providerOf(n);
      return (pal.provider && Object.prototype.hasOwnProperty.call(pal.provider, kind) && pal.provider[kind]) || pal.cls[cls];
    }
    visual(n) {
      if (n.drawer) {
        const folder = n.folder || '.';
        const folderColor = n.folderColor || folderColorOf(folder);
        const activity = n.writes > 0 ? 'edit' : n.searches > 0 && !n.reads ? 'search' : n.reads > 0 ? 'read' : '';
        return {
          mesh: n.drawerOpen ? 'file.drawer-open' : 'file.drawer',
          color: folderColor,
          badge: M.STATES[n.status] ? M.STATES[n.status].shape : '',
          outline: 'solid',
          size: 1 + Math.min(.45, Math.log2(1 + (n.count || 1)) * .12),
          fileType: 'dir',
          activity,
          folder,
          folderColor,
          ext: 'dir',
          elevate: n.writes > 0 ? 4 : 0,
          drawer: true,
          drawerOpen: !!n.drawerOpen
        };
      }
      const isFile = n.cls === 'resource' && n.kind === 'file';
      const fileType = isFile ? fileTypeOf(n) : '';
      const activity = isFile ? fileActivityOf(n) : '';
      const folder = isFile ? folderOf(n) : '';
      return {
        mesh: n.cls === 'stack' ? 'stack' : fileType ? 'file.' + fileType : n.cls === 'resource' ? 'resource.' + n.kind : toolKind(n) ? 'tool.' + n.toolClass : n.cls,
        color: this.colorOf(n),
        badge: M.STATES[n.status] ? M.STATES[n.status].shape : '',
        outline: n.cls === 'agent' && n.status === 'done' ? 'dashed' : 'solid',
        size: n.cls === 'resource' ? 1 + Math.min(MAX_GROWTH, Math.log2(1 + n.touches) * .16) : 1,      // a resource grows with its touch count
        fileType,
        activity,
        folder,
        folderColor: folder ? folderColorOf(folder) : '',
        ext: isFile ? fileExtOf(n) : '',
        elevate: activity === 'edit' ? 5 : 0
      };
    }
    meshFor(key) {
      let mesh = this.meshes.get(key);
      if (!mesh) {
        mesh = lookMesh(this.look, key);
        mesh.height = Math.max(...mesh.vertices.map(v => v[1]));
        mesh.plinthRadius = plinthRadiusOf(mesh);
        this.meshes.set(key, mesh);
      }
      return mesh;
    }
    contextGaugeOf(n) {
      return contextGauge(n, this.look && this.look.palette, this.look && this.look.lineWidth);
    }
    captionOf(n, full) {
      // An agent is named by its model and effort, never its provider. Until its model is known, by its tab's title, else
      // "session" (its folder's name is a code more often than a word). The title shows under the model once zoomed in.
      const header = n.cls === 'agent' ? this.headerOf(n) || (this.titleOf(n) ? '' : 'session') : '';
      const rawName = n.drawer ? (n.drawerOpen ? '▾ ' : '▸ ') + (full ? n.label : n.short || n.label) : full ? n.label : n.short || n.label;
      const name = n.cls === 'agent' ? header : rawName;
      const text = n.cls === 'agent' && !header ? this.titleOf(n, TITLE_RESTING) : this.look.caption(name || ''), max = full ? 64 : n.cls === 'agent' ? 40 : 22;
      return text.length > max ? text.slice(0, max - 1) + '…' : text;
    }
    /** An agent's model and effort, as "Opus 5.5 · xhigh". '' while its model is not known. */
    headerOf(n) {
      const model = modelName(n.model), effort = typeof n.effort === 'string' ? n.effort.trim() : '';
      return model ? model + (effort ? ' · ' + effort : '') : '';
    }
    /** The title of an agent's tab, as written, cut to `max` characters. '' when there is none. */
    titleOf(n, max = TITLE_SHOWN) {
      const text = n.cls === 'agent' && typeof n.title === 'string' ? n.title.trim() : '';
      return text.length > max ? text.slice(0, max - 1) + '…' : text;
    }
    /** What an agent is at: its newest open call, or else its last call and whether it failed. '' before its first call. */
    doingOf(n) {
      const s = n.cls === 'agent' && this.model.sessions ? this.model.sessions.get(n.owner) : null;
      if (!s) return '';
      const open = [...s.calls.values()].pop(), target = open && this.model.nodes.get(open.target);
      const last = s.history[s.history.length - 1];
      const text = target ? 'now: ' + (target.cls === 'mcp' ? [target.server, open.port].filter(Boolean).join(' / ') : target.label)
        : last ? 'last: ' + last.what + (last.ok === false ? ' (failed)' : '') : '';
      return text.length > TITLE_SHOWN ? text.slice(0, TITLE_SHOWN - 1) + '…' : text;
    }
    detailOf(n) {
      const state = M.STATES[n.status].name;
      if (n.cls === 'agent') return state + (n.open ? ' / ' + n.open + ' open' : '');
      if (n.cls === 'subagent') return state;
      if (n.cls === 'tool') return n.calls + (n.calls === 1 ? ' call' : ' calls') + (n.status === 'rest' ? '' : ' / ' + state);
      if (n.cls === 'mcp') return n.calls + (n.calls === 1 ? ' call' : ' calls') + ' / ' + n.ports.size + (n.ports.size === 1 ? ' tool' : ' tools') + (n.status === 'rest' ? '' : ' / ' + state);
      if (n.cls === 'resource') {
        if (n.drawer) {
          const parts = [];
          if (n.editedCount) parts.push(n.editedCount + ' edited');
          const readOnly = Math.max(0, (n.count || 0) - (n.editedCount || 0));
          if (readOnly) parts.push(readOnly + ' read');
          parts.push(n.drawerOpen ? 'click to collapse' : 'click to open');
          return parts.join(' · ');
        }
        if (n.kind === 'file') {
          const folder = folderOf(n), act = fileActivityOf(n), parts = [];
          if (folder && folder !== '.') parts.push(folder.length > 22 ? '…' + folder.slice(-21) : folder);
          const counts = [];
          if (n.writes) counts.push(n.writes + 'w');
          if (n.reads) counts.push(n.reads + 'r');
          if (n.searches) counts.push(n.searches + 's');
          const verb = act === 'edit' ? 'edited' : act === 'search' ? 'searched' : act === 'read' ? 'read' : 'touched';
          parts.push(counts.length ? verb + ' (' + counts.join(', ') + ')' : verb);
          return parts.join(' · ');
        }
        return 'read ' + n.reads + ' / write ' + n.writes + (n.searches ? ' / search ' + n.searches : '');
      }
      return 'folded' + (n.open ? ' / ' + n.open + ' in use' : '');
    }
  }

  const api = { CAPTION_FLOOR, CONTEXT_WARN, CONTEXT_URGENT, rgbOf, luminance, contrast, captionColor, nodeFill, badgeSize, badgeDiscRadius, BADGE_OUT, drawBadge, dotSprites, ICON, iconCamera, drawIcon, plinthRadiusOf, contextGauge, ViewNodes };
  if (inNode) module.exports = api; else root.MonitorEngineNodes = api;
})(typeof window === 'undefined' ? globalThis : window);
