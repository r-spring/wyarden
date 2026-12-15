/* Monitor 3D mock-up, the renderer: what is drawn behind the scene. A look's still backdrop, asked for once for a set
 * of columns and then only projected, and a look's ground, the scene's background as one still gradient.
 *
 * Split from engine.js, which puts the renderer together (MonitorEngine).
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const L = inNode ? require('./layout.js') : root.MonitorLayout;
  const G = inNode ? require('./engine-geometry.js') : root.MonitorEngineGeometry;
  const { TAU, NO_DASH } = G;

  /* ---------- a look's backdrop: still, behind the floors ----------
   * look.backdrop(scene) returns a list of items in the scene's own coordinates:
   *   { lines: [[[x, y, z], [x, y, z], ...], ...], color, alpha, width, dash }   polylines, drawn as ONE path
   *   { dots: [[x, y, z], ...], color, alpha, size }                             discs of `size` px, ONE path
   *   { text: 'short', at: [x, y, z], color, alpha, size, align }                one line in the look's font
   * It is asked once for a set of columns and a floor spacing, never for a frame: it gets no clock, no
   * model and no state. The result is kept; each frame only projects it. The cost is bounded here, for
   * every look: at most BACKDROP.segments line segments, .dots dots, .texts texts and .styles paths.
   * What is over a limit is not drawn and is counted in view.backdropInfo.over, which the looks test refuses.
   */
  const BACKDROP = { segments: 1500, dots: 500, texts: 40, styles: 12 };
  const isPoint = p => Array.isArray(p) && p.length === 3 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]);
  const unit = (value, otherwise) => (Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : otherwise);
  const strokes = {
    /** A closed ring round `center`, flat in XZ, then tilted about the X axis and about the Z axis (radians). One polyline. */
    ring(center, radius, segments, tiltX, tiltZ) {
      const n = Math.max(3, Math.min(96, Math.round(segments || 48))), cx = Math.cos(tiltX || 0), sx = Math.sin(tiltX || 0), cz = Math.cos(tiltZ || 0), sz = Math.sin(tiltZ || 0), out = [];
      for (let i = 0; i <= n; i++) {
        const a = (i % n) / n * TAU, x = Math.cos(a) * radius, z0 = Math.sin(a) * radius, y1 = -z0 * sx, z = z0 * cx;
        out.push([center[0] + x * cz - y1 * sz, center[1] + x * sz + y1 * cz, center[2] + z]);
      }
      return out;
    },
    /** A flat grid at height y from (x0, z0) to (x1, z1), a line every `step`. A list of two-point polylines. */
    grid(x0, z0, x1, z1, y, step) {
      const out = [], d = Math.max(1, step || 100);
      for (let x = x0; x <= x1 + 1e-6; x += d) out.push([[x, y, z0], [x, y, z1]]);
      for (let z = z0; z <= z1 + 1e-6; z += d) out.push([[x0, y, z], [x1, y, z]]);
      return out;
    }
  };
  /** A fixed sequence of numbers from 0 up to 1 for a seed: where a backdrop wants scatter (stars), it is the same every time. */
  function seeded(seed) {
    let a = (seed >>> 0) || 1;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  /** What a backdrop is told: where the floors of the shown columns are. Nothing about nodes, states or time. */
  function backdropScene(cols, spread) {
    const sessions = cols.filter(col => col !== L.DOCK), floors = {};
    for (const floor of L.FLOORS) floors[floor] = L.floorY(floor, spread);
    return {
      bounds: L.bounds(sessions.length ? sessions : [0], spread, true),      // the box round every floor; an empty scene has its first column's
      floors, cell: L.CELL, pitch: L.PITCH, rowPitch: L.ROW_PITCH,
      columns: cols.map(col => {
        const origin = L.columnOrigin(col), tiles = {};
        for (const floor of L.floorsOf(col)) tiles[floor] = L.tile(col, floor, spread);
        return { dock: col === L.DOCK, col, x: origin[0], z: origin[1], half: L.CELL / 2, tiles };      // col: the column's own index (the dock's is L.DOCK)
      })
    };
  }
  /** A backdrop's items as flat arrays, cut to the limits. Anything that is not of the shapes above is left out. */
  function compileBackdrop(items, pal) {
    const ops = [], count = { segments: 0, dots: 0, texts: 0, styles: 0 }, over = {};
    const more = (key, n) => { over[key] = (over[key] || 0) + n; };
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || typeof item !== 'object') continue;
      const color = typeof item.color === 'string' && item.color ? item.color : pal.line;
      if (Array.isArray(item.lines)) {
        if (count.styles >= BACKDROP.styles) { more('styles', 1); continue; }
        const xyz = [], runs = [];
        for (const line of item.lines) {
          const points = Array.isArray(line) ? line.filter(isPoint) : [];
          if (points.length < 2) continue;
          const room = BACKDROP.segments - count.segments, take = Math.min(points.length - 1, room);
          if (take < points.length - 1) more('segments', points.length - 1 - take);
          if (take < 1) continue;
          for (let i = 0; i <= take; i++) xyz.push(points[i][0], points[i][1], points[i][2]);
          runs.push(take + 1); count.segments += take;
        }
        if (!runs.length) continue;
        count.styles++;
        ops.push({ kind: 'lines', color, alpha: unit(item.alpha, .5), width: Number.isFinite(item.width) ? Math.max(.25, Math.min(6, item.width)) : 1,
          dash: Array.isArray(item.dash) && item.dash.every(Number.isFinite) ? item.dash.slice(0, 6) : NO_DASH, xyz: new Float32Array(xyz), runs });
      } else if (Array.isArray(item.dots)) {
        if (count.styles >= BACKDROP.styles) { more('styles', 1); continue; }
        const points = item.dots.filter(isPoint), take = Math.min(points.length, BACKDROP.dots - count.dots), xyz = [];
        if (take < points.length) more('dots', points.length - take);
        if (take < 1) continue;
        for (let i = 0; i < take; i++) xyz.push(points[i][0], points[i][1], points[i][2]);
        count.dots += take; count.styles++;
        ops.push({ kind: 'dots', color, alpha: unit(item.alpha, .7), size: Number.isFinite(item.size) ? Math.max(.4, Math.min(6, item.size)) : 1.2, xyz: new Float32Array(xyz) });
      } else if (typeof item.text === 'string' && item.text && isPoint(item.at)) {
        if (count.texts >= BACKDROP.texts) { more('texts', 1); continue; }
        count.texts++;
        ops.push({ kind: 'text', color, alpha: unit(item.alpha, .7), text: item.text.slice(0, 48), at: item.at.slice(), size: Number.isFinite(item.size) ? Math.max(6, Math.min(48, item.size)) : 10,
          align: item.align === 'center' || item.align === 'right' ? item.align : 'left' });
      }
    }
    return { ops, count, over };
  }

  /* ---------- a look's ground: the scene's background as one still gradient ----------
   * palette.ground is optional. Without it the scene's background is the flat palette.bg, drawn exactly as before.
   *   { shape: 'round', at: [x, y], stops: [[offset, colour], ...] }                 an ellipse round `at`, out to the farthest corner
   *   { shape: 'straight', from: [x, y], to: [x, y], stops: [[offset, colour], ...] }  from one point to the other
   * A position is a fraction of the scene: [0, 0] is its top left corner and [1, 1] its bottom right one. `at` is the
   * middle when absent; `from` and `to` are the top and the bottom. Two to GROUND.stops stops, offsets from 0 to 1.
   * It is the one fill that begins every frame, in place of the flat one: nothing more is drawn, and nothing at rest.
   * The stage round the scene, what a shape hides, a mark's disc and a caption's halo keep palette.bg.
   */
  const GROUND = { stops: 6 };
  /** What is wrong with a ground, or '' when it can be drawn. */
  function groundProblem(ground) {
    if (!ground || typeof ground !== 'object') return 'ground must be an object';
    if (ground.shape !== 'round' && ground.shape !== 'straight') return 'ground.shape must be "round" or "straight"';
    const spot = p => Array.isArray(p) && p.length === 2 && p.every(v => Number.isFinite(v) && v >= 0 && v <= 1);
    for (const key of ground.shape === 'round' ? ['at'] : ['from', 'to']) if (ground[key] !== undefined && !spot(ground[key])) return 'ground.' + key + ' must be [x, y], each from 0 to 1';
    if (ground.shape === 'straight') { const a = ground.from || [.5, 0], b = ground.to || [.5, 1]; if (a[0] === b[0] && a[1] === b[1]) return 'ground.from and ground.to must differ'; }
    const stops = ground.stops;
    if (!Array.isArray(stops) || stops.length < 2 || stops.length > GROUND.stops) return 'ground.stops must hold 2 to ' + GROUND.stops + ' stops';
    let last = 0;
    for (const stop of stops) {
      if (!Array.isArray(stop) || stop.length !== 2 || !Number.isFinite(stop[0]) || stop[0] < last || stop[0] > 1 || typeof stop[1] !== 'string' || !stop[1].trim()) return 'ground.stops: each is [offset, colour], the offsets from 0 to 1 and never falling';
      last = stop[0];
    }
    return '';
  }
  /**
   * Fill the scene's background: the look's ground, else the flat palette.bg. One fill. Returns '' or, when the ground
   * could not be drawn (a wrong shape, a colour the canvas refuses), what was wrong; the flat colour is drawn then.
   */
  function paintGround(ctx, pal, w, h) {
    let error = '';
    if (pal.ground !== undefined) {
      error = groundProblem(pal.ground);
      if (!error) {
        try {
          const ground = pal.ground, round = ground.shape === 'round';
          let fill, cx = 0, cy = 0, rx = 1, ry = 1;
          if (round) {
            // CSS's own default size, "farthest-corner": the ellipse through the corner farthest from its centre.
            const at = ground.at || [.5, .5];
            cx = at[0] * w; cy = at[1] * h; rx = Math.max(cx, w - cx) * Math.SQRT2; ry = Math.max(cy, h - cy) * Math.SQRT2;
            fill = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
          } else {
            const a = ground.from || [.5, 0], b = ground.to || [.5, 1];
            fill = ctx.createLinearGradient(a[0] * w, a[1] * h, b[0] * w, b[1] * h);
          }
          for (const [offset, color] of ground.stops) fill.addColorStop(offset, color);
          ctx.globalAlpha = 1; ctx.fillStyle = fill;
          // A circle of radius 1, stretched to the ellipse: the rectangle is the scene (and a pixel more), seen from inside the stretch.
          if (round) {
            ctx.save();
            try { ctx.translate(cx, cy); ctx.scale(rx, ry); ctx.fillRect((-cx - 1) / rx, (-cy - 1) / ry, (w + 2) / rx, (h + 2) / ry); }
            finally { ctx.restore(); }
          } else ctx.fillRect(0, 0, w, h);
          return '';
        } catch (e) { error = String(e && e.message || e); }      // a look's mistake must not stop the scene
      }
    }
    ctx.globalAlpha = 1; ctx.fillStyle = pal.bg; ctx.fillRect(0, 0, w, h);
    return error;
  }
  /** Every colour the ground has: palette.bg, and each stop of palette.ground. A gradient is never lighter or darker than its stops. */
  function groundColors(pal) {
    const stops = pal.ground && !groundProblem(pal.ground) ? pal.ground.stops.map(stop => stop[1]) : [];
    return [pal.bg].concat(stops);
  }

  /** Current canvas-creation capability (`OffscreenCanvas` or `document`), or null in headless/Node mocks without either. */
  function layerEnv() {
    if (typeof root.OffscreenCanvas === 'function') return root.OffscreenCanvas;
    if (root.document && typeof root.document.createElement === 'function') return root.document;
    return null;
  }
  /** Create an offscreen 2D canvas layer of `cw` x `ch` px (`OffscreenCanvas`, else `<canvas>`), or null when unavailable. */
  function createLayer(cw, ch) {
    try {
      const canvas = typeof root.OffscreenCanvas === 'function' ? new root.OffscreenCanvas(cw, ch)
        : root.document && typeof root.document.createElement === 'function'
          ? Object.assign(root.document.createElement('canvas'), { width: cw, height: ch })
          : null;
      const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
      return ctx ? { canvas, ctx } : null;
    } catch { return null; }
  }
  /** Cache key for the static ground + backdrop layer at this viewport, theme/look, and camera pose. */
  function backdropCacheKey(w, h, ratio, cw, ch, look, camera, mode, extraKey) {
    const pal = look.palette;
    let groundKey = '';
    if (pal.ground !== undefined) {
      try { groundKey = JSON.stringify(pal.ground); } catch { groundKey = String(pal.ground); }
    }
    return [
      w, h, ratio, cw, ch, mode,
      look.id || '', look.themeId || '', look.theme || '', look.font || '',
      pal.bg, pal.line, pal.ink, pal.caption, pal.muted, pal.accent, pal.panel,
      pal.cls ? Object.values(pal.cls).join(',') : '',
      groundKey, Array.isArray(pal.decor) ? pal.decor.join(',') : '',
      camera.yaw, camera.pitch, camera.distance, camera.lens || 1,
      camera.target[0], camera.target[1], camera.target[2],
      extraKey || ''
    ].join('|');
  }

  const api = { BACKDROP, isPoint, unit, strokes, seeded, backdropScene, compileBackdrop, GROUND, groundProblem, paintGround, groundColors, layerEnv, createLayer, backdropCacheKey };
  if (inNode) module.exports = api; else root.MonitorEngineBackdrop = api;
})(typeof window === 'undefined' ? globalThis : window);
