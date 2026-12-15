/* Monitor 3D mock-up: the renderer, shared by every look.
 *
 * Adapted from the Entridir repository (GPL v3), commit 63197c31,
 * nexus-3d/ui-concepts/nexus-lattice-29d4d1/scene.js: the hand-written perspective projection
 * (`project`), the arched edge (`arch`) and the pointer, wheel and pinch handling in `bind`.
 * Changed: there is no frame loop. A frame is drawn when data, selection, hover, camera or size
 * changes, and never otherwise. Layout, picking, captions, state marks and the look contract are new.
 *
 * A look (look-*.js) supplies palette, meshes and caption style, and may add an outline colour, a
 * caption size and a still backdrop (LOOKS.md lists everything). A look may also carry a space
 * (LOOKS.md, "Spaces"): its own rule for where each node stands and what is drawn between the nodes.
 * A look without one is drawn on the floors of layout.js by `draw`, and is never asked where anything
 * goes; a look with one is drawn by `drawSpace`. No look is ever told a state or a time.
 *
 * The renderer is in nine files. page.html loads eight parts before this one, in this order: engine-geometry.js, the
 * numbers every part shares, the projection and the meshes; engine-backdrop.js, the backdrop and the ground; engine-nodes.js,
 * what a node looks like; engine-space.js, a look's space and the camera's words; engine-camera.js, the camera;
 * engine-draw.js and engine-draw-rest.js, one frame; engine-input.js, picking and input. This file puts them
 * together: the frames on change (Redraw), the view (View) with the methods of those files, and MonitorEngine, the
 * one name a look, the page and the tests read.
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const G = inNode ? require('./engine-geometry.js') : root.MonitorEngineGeometry;
  const B = inNode ? require('./engine-backdrop.js') : root.MonitorEngineBackdrop;
  const Nodes = inNode ? require('./engine-nodes.js') : root.MonitorEngineNodes;
  const Space = inNode ? require('./engine-space.js') : root.MonitorEngineSpace;
  const { ViewCamera } = inNode ? require('./engine-camera.js') : root.MonitorEngineCamera;
  const { ViewDraw } = inNode ? require('./engine-draw.js') : root.MonitorEngineDraw;
  const { ViewDrawRest } = inNode ? require('./engine-draw-rest.js') : root.MonitorEngineDrawRest;
  const { ViewInput } = inNode ? require('./engine-input.js') : root.MonitorEngineInput;
  const { DATA_GAP, GLOW_MS, MIN_HIT, MAX_GROWTH, CAMERA, SCENERY, EMPTY_BOX, FLOORS, WORDS, PROVIDERS, TITLE_SHOWN, TITLE_RESTING, ZOOMED, modelName,
    project, projectSpace, arch, hull, inHull, overlap, shapes, TOOL_KINDS, FILE_TYPES, FILE_ACTIVITY, FOLDER_COLORS, fileExtOf, fileTypeOf, fileActivityOf, folderOf, folderColorOf, hairlineWidth, zoomLineWidth, glowStroke } = G;
  const { BACKDROP, strokes, seeded, backdropScene, compileBackdrop, GROUND, groundProblem, paintGround, groundColors } = B;
  const { CAPTION_FLOOR, luminance, contrast, captionColor, drawBadge, ICON, iconCamera, drawIcon, ViewNodes } = Nodes;
  const { spaceOf, spaceId, within, wordsOf, askSpace, compileScenery, basis, faceBasis, groups, spaceKit } = Space;

  /* ---------- drawing on change ---------- */

  /** Draws only when asked, and never more than once per display frame. Frames caused by data
      (or by an ended call fading out) are at least DATA_GAP apart; frames caused by input are not held back. */
  class Redraw {
    constructor(draw, env) {
      env = env || {};
      this.drawFn = draw;
      this.raf = env.raf || (fn => root.requestAnimationFrame(fn));
      this.setTimeout = env.setTimeout || ((fn, ms) => setTimeout(fn, ms));
      this.now = env.now || (() => performance.now());
      this.gap = DATA_GAP;
      this.frames = 0; this.byReason = {};
      this.pending = false; this.reasons = new Set(); this.timer = null; this.lastData = -Infinity;
    }
    request(reason) {
      this.reasons.add(reason);
      if (this.pending) return;
      if (reason === 'data' || reason === 'decay') {
        const wait = this.lastData + this.gap - this.now();
        if (wait > 0) {
          const arm = ms => {
            this.timer = this.setTimeout(() => {
              this.timer = null;
              if (!this.reasons.size || this.pending) return;
              const slowOnly = [...this.reasons].every(r => r === 'data' || r === 'decay');
              const left = slowOnly ? this.lastData + this.gap - this.now() : 0;
              if (left > 0) { arm(left); return; }
              this.queue();
            }, ms);
          };
          if (this.timer === null) arm(wait);
          return;
        }
      }
      this.queue();
    }
    queue() {
      if (this.pending) return;
      this.pending = true;
      this.raf(() => {
        this.pending = false;
        const reasons = this.reasons;
        this.reasons = new Set();
        if (!reasons.size) return;
        const data = reasons.has('data') || reasons.has('decay');
        if (data) this.lastData = this.now();
        this.frames++;
        for (const r of reasons) this.byReason[r] = (this.byReason[r] || 0) + 1;
        this.drawFn(reasons);
        // Leave room for input on busy scenes. Slow frames back off to the old
        // 100 ms interval, while input still bypasses this timer altogether.
        if (data) this.gap = Math.max(DATA_GAP, Math.min(100, 2 * (this.now() - this.lastData)));
      });
    }
  }

  /* ---------- the view ---------- */

  class View {
    constructor(canvas, options) {
      this.canvas = canvas; this.ctx = canvas.getContext('2d');
      if (!this.ctx) throw new Error('A Canvas 2D context is required.');
      this.model = options.model; this.look = options.look;
      this.onSelect = options.onSelect; this.onHover = options.onHover; this.onFrame = options.onFrame; this.onKey = options.onKey;
      this.camera = { yaw: CAMERA.yaw, pitch: CAMERA.pitch, distance: CAMERA.distance, target: CAMERA.target.slice() };
      // A look with a space starts at its space's turn and tilt. What it was asked last, and how that went, is in spaceInfo.
      const space = spaceOf(options.look);
      if (space && space.camera && space.camera.start) { this.camera.yaw = space.camera.start.yaw; this.camera.pitch = space.camera.start.pitch; }
      // Only a space whose wheel widens the field of view gives its camera a lens: every other camera keeps its four fields.
      if (space) { const W = wordsOf(space); if (W.wheel === 'widen') this.camera.lens = within(1, W.lens); }
      // The unfinished part of a quarter turn, and the distance the last fit set
      // (the wheel word 'lean' measures from it). None of them is saved, and none is counted in time.
      this.rest = { turn: 0 }; this.fitDistance = null; this.savedFit = null;
      this.spaceKept = null; this.spaceGeometry = null; this.spaceBackdropKept = null; this.drawnLinks = []; this.drawnArcs = [];
      this.spaceInfo = { id: spaceId(options.look), asked: 0, ms: 0, places: 0, error: '', over: {}, routeErrors: 0 };
      this.width = 1; this.height = 1; this.ratio = 1;
      this.selected = ''; this.hover = ''; this.inspected = ''; this.spread = 1; this.motion = false; this.isolated = null; this.savedCamera = null;
      this.cameraAnim = null; this.inspectSavedCamera = null;
      this.keepClear = [];        // boxes, in canvas px, that no caption may cover (the page's overlays)
      this.hit = []; this.labels = []; this.tileLabels = []; this.afterglow = []; this.pulses = new Map(); this.seenLinks = new Set(); this.glowTimer = null;
      this.meshes = new Map();
      this.layers = null; this.noLayers = false; this.overCtx = null; this.dots = null; this.frameNow = 0;      // motion's two layers (draw)
      this.stats = { frames: 0, ms: 0, nodes: 0, links: 0, labels: 0, skipped: 0, offscreen: 0 };
      this.redraw = new Redraw(reasons => this.draw(reasons), options.env);
      if (typeof canvas.addEventListener === 'function') this.bind();
    }

    /* ----- what the page may ask for ----- */
    setModel(model) { this.cancelCameraAnimation(); this.inspected = ''; this.inspectSavedCamera = null; this.model = model; this.afterglow = []; this.pulses.clear(); this.seenLinks.clear(); this.isolated = null; this.spaceKept = null; this.spaceGeometry = null; this.redraw.request('data'); }
    /** Returns whether the look's space is another one than before. Then Isolate is released and Separate is off: the page
        goes to the new space's starting view. Between two looks of one space (NEXUS and Glasshouse) nothing else changes. */
    setLook(look) {
      this.cancelCameraAnimation();
      const changed = spaceId(look) !== spaceId(this.look);
      this.look = look; this.meshes.clear(); this.backdropKept = null; this.spaceKept = null; this.spaceGeometry = null; this.spaceBackdropKept = null;
      if (changed) { this.release(); this.inspected = ''; this.inspectSavedCamera = null; this.spread = 1; delete this.camera.lens; this.rest = { turn: 0 }; this.fitDistance = null; }
      this.spaceInfo = Object.assign({}, this.spaceInfo, { id: spaceId(look), error: '' });
      this.redraw.request('input');
      return changed;
    }
    /**
     * The look's space as it was last asked and built, or null for a look without one and for a space that was refused
     * (both are drawn on the floors). It is asked again only when the model (its object or its rev), the look, the
     * selection, Isolate or Separate differ from the last time: the key is compared here, each time it is read, because
     * the page writes some of those fields itself. The one clock read is the view's own, round the ask and outside it.
     */
    spaced() {
      const look = this.look;
      if (look.space === undefined) return null;
      const kept = this.spaceKept, model = this.model, separated = this.spread !== 1;
      if (kept && kept.model === model && kept.rev === model.rev && kept.look === look && kept.selected === this.selected && kept.isolated === this.isolated && kept.separated === separated) return kept.S;
      const t0 = this.redraw.now(), r = askSpace(look, model, { selected: this.selected, isolated: this.isolated, separated }, this), t1 = this.redraw.now();
      this.spaceKept = { model, rev: model.rev, look, selected: this.selected, isolated: this.isolated, separated, S: r.S };
      // id: the space this look is drawn in now, so 'floors' after a refusal; `error` then names the space and says why.
      this.spaceInfo = { id: r.S ? r.S.id : FLOORS.id, asked: this.spaceInfo.asked + 1, ms: t1 - t0, places: r.S ? r.S.nodes.size : 0, error: r.error, over: r.S ? r.S.over : {}, routeErrors: 0 };
      return r.S;
    }
    setSelected(id) { if (id === this.selected) return; this.selected = id || ''; this.redraw.request('input'); }
    setInspected(id) { if (id === this.inspected) return; this.inspected = id || ''; this.redraw.request('input'); }
    setSpread(spread) { this.spread = spread; this.redraw.request('input'); }
    setMotion(on) { this.motion = !!on; this.pulses.clear(); this.redraw.request('input'); }
    dataChanged() { this.redraw.request('data'); }
    setSize(width, height, ratio) {
      this.width = Math.max(1, width); this.height = Math.max(1, height); this.ratio = ratio || 1;
      // Even assigning the same dimensions clears and reallocates the backing store.
      const cw = Math.round(this.width * this.ratio), ch = Math.round(this.height * this.ratio);
      if (this.canvas.width !== cw) this.canvas.width = cw;
      if (this.canvas.height !== ch) this.canvas.height = ch;
      this.redraw.request('size');
    }
    resize() { const r = this.canvas.getBoundingClientRect(); this.setSize(r.width, r.height, Math.min(root.devicePixelRatio || 1, 3)); }
  }

  /* The view's other jobs, each in a file of its own: the camera (engine-camera.js), what a node looks like
     (engine-nodes.js), one frame (engine-draw.js and engine-draw-rest.js), and picking and input (engine-input.js).
     Their methods become the view's own, as if they were written in the class above: not enumerable, as a class's are. */
  for (const part of [ViewCamera, ViewNodes, ViewDraw, ViewDrawRest, ViewInput]) {
    for (const name of Object.getOwnPropertyNames(part.prototype)) if (name !== 'constructor') Object.defineProperty(View.prototype, name, Object.getOwnPropertyDescriptor(part.prototype, name));
  }

  /** A theme's scenery colour i (0 to 11): what a look draws its own rings, rules, streets and signs in (themes.js, `decor`).
      Where the theme has fewer, its accent, line, quiet text and caption colours stand in, in that order. */
  const decor = (pal, i) => (Array.isArray(pal.decor) && pal.decor[i]) || [pal.accent, pal.line, pal.muted, pal.caption][i % 4];

  const api = { View, Redraw, project, arch, hull, inHull, overlap, shapes, strokes, seeded, decor, BACKDROP, backdropScene, compileBackdrop, drawBadge, drawIcon,
    SCENERY, EMPTY_BOX, FLOORS, WORDS, spaceOf, spaceId, askSpace, compileScenery, basis, faceBasis, groups, spaceKit, projectSpace, wordsOf,
    GROUND, groundProblem, paintGround, groundColors, CAPTION_FLOOR, luminance, contrast, captionColor, ICON, iconCamera, DATA_GAP, GLOW_MS, MIN_HIT, MAX_GROWTH, CAMERA, PROVIDERS, TOOL_KINDS, FILE_TYPES, FILE_ACTIVITY, FOLDER_COLORS, fileExtOf, fileTypeOf, fileActivityOf, folderOf, folderColorOf, TITLE_SHOWN, TITLE_RESTING, ZOOMED, modelName, hairlineWidth, zoomLineWidth, glowStroke };
  if (inNode) module.exports = api; else root.MonitorEngine = api;
})(typeof window === 'undefined' ? globalThis : window);
