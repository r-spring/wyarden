/* Monitor 3D mock-up, the renderer: the view's camera, moved by the owner only, never by data. Turn, zoom, pan, frame
 * and isolate; the camera's words of a look's space; free movement in every look; and where the owner's selection
 * moves the view. The view's own methods (ViewCamera); engine.js makes them the view's. The pointer, the wheel and the
 * keys that call them are in engine-input.js.
 *
 * Split from engine.js, which puts the renderer together (MonitorEngine).
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const L = inNode ? require('./layout.js') : root.MonitorLayout;
  const G = inNode ? require('./engine-geometry.js') : root.MonitorEngineGeometry;
  const Space = inNode ? require('./engine-space.js') : root.MonitorEngineSpace;
  const { CAMERA, project, projectSpace } = G;
  const { within, spaceOf, wordsOf, faceBasis, normal } = Space;

  class ViewCamera {
    /* ----- camera: moved by the owner only, never by data ----- */
    cameraPose(cam = this.camera) {
      const pose = { yaw: cam.yaw, pitch: cam.pitch, distance: cam.distance, target: cam.target.slice() };
      if (cam.lens !== undefined) pose.lens = cam.lens;
      return pose;
    }
    cancelCameraAnimation() {
      this.cameraAnim = null;
    }
    animateCamera(to, opts = {}) {
      this.cancelCameraAnimation();
      const duration = opts.instant ? 0 : (Number.isFinite(opts.duration) ? Math.max(0, opts.duration) : 260);
      const applyPose = pose => {
        this.camera.yaw = pose.yaw;
        this.camera.pitch = pose.pitch;
        this.camera.distance = pose.distance;
        this.camera.target = pose.target.slice();
        if (pose.lens !== undefined) this.camera.lens = pose.lens;
        else delete this.camera.lens;
      };
      if (duration <= 0) {
        applyPose(to);
        this.redraw.request('input');
        if (typeof opts.onDone === 'function') opts.onDone();
        return;
      }
      const from = this.cameraPose();
      const start = this.redraw.now();
      const dYaw = ((to.yaw - from.yaw) % (Math.PI * 2) + Math.PI * 3) % (Math.PI * 2) - Math.PI;
      const dPitch = to.pitch - from.pitch;
      const logDist = from.distance > 0 && to.distance > 0;
      const logFromD = logDist ? Math.log(from.distance) : 0, logToD = logDist ? Math.log(to.distance) : 0;
      const hasLens = from.lens !== undefined && to.lens !== undefined && from.lens > 0 && to.lens > 0;
      const logFromL = hasLens ? Math.log(from.lens) : 0, logToL = hasLens ? Math.log(to.lens) : 0;
      const token = {};
      this.cameraAnim = token;
      const step = () => {
        if (this.cameraAnim !== token) return;
        const t = Math.min(1, Math.max(0, (this.redraw.now() - start) / duration));
        const ease = 1 - Math.pow(1 - t, 3);
        this.camera.yaw = from.yaw + dYaw * ease;
        this.camera.pitch = from.pitch + dPitch * ease;
        this.camera.distance = logDist ? Math.exp(logFromD + (logToD - logFromD) * ease) : from.distance + (to.distance - from.distance) * ease;
        this.camera.target = [
          from.target[0] + (to.target[0] - from.target[0]) * ease,
          from.target[1] + (to.target[1] - from.target[1]) * ease,
          from.target[2] + (to.target[2] - from.target[2]) * ease
        ];
        if (hasLens) this.camera.lens = Math.exp(logFromL + (logToL - logFromL) * ease);
        else if (to.lens !== undefined) this.camera.lens = to.lens;
        if (t >= 1) {
          applyPose(to);
          this.cameraAnim = null;
          this.redraw.request('input');
          if (typeof opts.onDone === 'function') opts.onDone();
          return;
        }
        this.redraw.request('input');
        this.redraw.raf(step);
      };
      this.redraw.raf(step);
    }
    /** Screen-space box and centre of a currently projected node, or null if not drawn. */
    nodeScreenBox(id) {
      const h = this.hit.find(item => item.id === id);
      if (!h) return null;
      return { x: h.x, y: h.y, minX: h.minX, maxX: h.maxX, minY: h.minY, maxY: h.maxY, scale: h.scale };
    }
    /** World-space centre, height and radius of a standing node (floors or custom space), or null. */
    nodeWorldCenter(id) {
      const visId = this.model && typeof this.model.visibleId === 'function' ? this.model.visibleId(id) : id;
      const n = visId ? this.model.nodes.get(visId) : null;
      if (!n || n.folded) return null;
      if (this.look.space !== undefined) {
        const S = this.builtNow() || this.spaced();
        if (S) {
          const rec = S.nodes.get(n.id);
          if (!rec) return null;
          return { mid: rec.mid.slice(), height: rec.mesh.height * rec.k, radius: (rec.mesh.plinthRadius || 20) * rec.k, S };
        }
      }
      const v = this.visual(n), mesh = this.meshFor(v.mesh), foot = L.position(n, this.spread, this.model);
      const baseY = foot[1] + (v.elevate || 0), height = mesh.height * v.size, radius = (mesh.plinthRadius || 20) * v.size;
      return { mid: [foot[0], baseY + height / 2, foot[2]], height, radius, S: null };
    }
    /** Close-up camera pose aimed directly at `id` for on-asset inspection. */
    nodeFocusPose(id) {
      const info = this.nodeWorldCenter(id);
      if (!info) return null;
      const c = this.camera, S = info.S, W = S ? S.camera : null;
      if (W && W.wheel === 'widen') {
        const dx = info.mid[0] - c.target[0], dy = info.mid[1] - c.target[1], dz = info.mid[2] - c.target[2];
        const horiz = Math.hypot(dx, dz);
        let yaw = horiz > 1e-6 ? Math.atan2(dx, dz) : c.yaw;
        let pitch = (horiz > 1e-6 || Math.abs(dy) > 1e-6) ? Math.atan2(-dy, horiz) : c.pitch;
        if (W.turn === 'locked') yaw = c.yaw;
        else if (Array.isArray(W.turn)) yaw = within(yaw, W.turn);
        if (W.tilt === 'locked') pitch = c.pitch;
        else if (Array.isArray(W.tilt)) pitch = within(pitch, W.tilt);
        const lens = within(Math.max(c.lens || 1, 2.8), W.lens);
        return { yaw, pitch, distance: c.distance, target: c.target.slice(), lens };
      }
      const yaw = c.yaw;
      const pitch = W ? c.pitch : Math.max(.18, Math.min(.55, c.pitch));
      const baseDist = Math.max(185, Math.min(240, Math.max(info.height, info.radius * 2) * 5.2));
      const distance = W && W.flat ? Math.max(240, Math.min(320, baseDist * 1.25)) : baseDist;
      const pose = { yaw, pitch, distance, target: info.mid.slice() };
      if (c.lens !== undefined) pose.lens = c.lens;
      return pose;
    }
    /** Smoothly zoom right in on a node for on-asset inspection, saving the overview pose once. */
    zoomToNode(id, opts = {}) {
      const pose = this.nodeFocusPose(id);
      if (!pose) return false;
      if (!this.inspectSavedCamera) this.inspectSavedCamera = this.cameraPose();
      this.inspected = id;
      this.animateCamera(pose, { duration: opts.instant ? 0 : (opts.duration ?? 260), instant: opts.instant, onDone: opts.onDone });
      return true;
    }
    /** Smoothly zoom back out to the pre-inspection camera pose. */
    zoomOut(opts = {}) {
      const back = this.inspectSavedCamera;
      this.inspected = '';
      this.inspectSavedCamera = null;
      if (!back) {
        this.cancelCameraAnimation();
        this.redraw.request('input');
        if (typeof opts.onDone === 'function') opts.onDone();
        return false;
      }
      this.animateCamera(back, { duration: opts.instant ? 0 : (opts.duration ?? 240), instant: opts.instant, onDone: opts.onDone });
      return true;
    }

    orbit(yaw, pitch) {
      this.cancelCameraAnimation();
      const W = this.activeWords(); if (W) return this.orbitBy(W, yaw, pitch);      // a space says how far its view turns
      this.camera.yaw += yaw; this.camera.pitch = Math.max(-.1, Math.min(1.5, this.camera.pitch + pitch)); this.redraw.request('input');
    }
    zoom(factor) {
      this.cancelCameraAnimation();
      const W = this.activeWords(); if (W) return this.zoomBy(W, factor);           // and how near it comes
      this.camera.distance = Math.max(260, Math.min(14000, this.camera.distance * factor)); this.redraw.request('input');
    }
    /** Zoom toward the point under the pointer, as a map does (the owner, 30 November 2026): the picture grows round
        (x, y), so zooming in is also a way to reach any part of the scene. With no point, round the middle. */
    zoomAt(factor, x, y) {
      this.cancelCameraAnimation();
      const c = this.camera, W = this.activeWords(), lensBefore = c.lens || 1, before = this.navigationDepth() / lensBefore;
      // An eye inside a scene zooms with its lens. The other views dolly without changing the orbit target.
      if (W?.wheel === 'widen') this.zoom(factor);
      else this.freeZoom(factor);
      const lensAfter = c.lens || 1, grew = before / (this.navigationDepth() / lensAfter);
      if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(grew - 1) < 1e-9) return;
      if (W?.wheel === 'widen' && c.distance < 1) {
        // Keep the eye at the dome centre; steer yaw and pitch so the ray under the pointer stays under it.
        const focal = Math.min(this.width, this.height) * 1.28;
        const f0 = focal * lensBefore, f1 = focal * lensAfter;
        const dx = x - this.width / 2, dy = y - this.height / 2;
        const dYaw = (Math.atan2(dx, f0) - Math.atan2(dx, f1)) / Math.max(.25, Math.abs(Math.cos(c.pitch)));
        const dPitch = Math.atan2(dy, f0) - Math.atan2(dy, f1);
        this.turnBy(W, dYaw, dPitch);
        this.redraw.request('input');
        return;
      }
      // Shift the target in the screen's own plane, so what was under the pointer stays under it.
      this.freePan((x - this.width / 2) * (1 - grew), (y - this.height / 2) * (1 - grew));
    }
    pan(dx, dy) {
      this.cancelCameraAnimation();
      const W = this.activeWords(); if (W) return this.panBy(W, dx, dy);            // and its lens
      const c = this.camera, b = faceBasis(c), k = c.distance / (Math.min(this.width, this.height) * 1.28);
      for (let i = 0; i < 3; i++) c.target[i] += k * (-dx * b.r[i] + dy * b.u[i]);
      this.redraw.request('input');
    }
    /** Fit the floors of the given columns (default: the columns in use) and the dock into the canvas. */
    frame(cols, withDock) {
      this.cancelCameraAnimation();
      if (this.look.space !== undefined) { const S = this.spaced(); if (S) return this.fitSpace(S); }      // a space says its own box
      const b = L.bounds(cols || this.model.columnsInUse(), this.spread, withDock, this.model), c = this.camera;
      const padX = Math.min(46, this.width * .06), padY = Math.min(46, this.height * .06);
      c.target = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
      const corners = [];
      for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) corners.push([x, y, z]);
      let lo = 260, hi = 14000;
      for (let i = 0; i < 26; i++) {
        const mid = (lo + hi) / 2;
        const fits = corners.every(p => { const q = project(p, { yaw: c.yaw, pitch: c.pitch, distance: mid, target: c.target }, this.width, this.height); return q && q.x >= padX && q.x <= this.width - padX && q.y >= padY && q.y <= this.height - padY; });
        if (fits) hi = mid; else lo = mid;
      }
      c.distance = hi;
      this.redraw.request('input');
    }
    resetCamera(cols) {
      this.cancelCameraAnimation();
      if (this.look.space !== undefined) {
        const S = this.spaced();
        if (S) {
          const W = S.camera;
          this.camera.yaw = W.start.yaw; this.camera.pitch = W.start.pitch;
          if (W.wheel === 'widen') this.camera.lens = within(1, W.lens);
          this.rest = { turn: 0 };
          return this.fitSpace(S);
        }
      }
      this.camera.yaw = CAMERA.yaw; this.camera.pitch = CAMERA.pitch; this.frame(cols);
    }
    /**
     * Fit a space's box into the canvas: the floors' own search (frame), on the box's corners, or on the points the
     * space gives to be fitted (layout.fit: a round or tilted arrangement fills the canvas). The space's set pose
     * (layout.view) is taken first: its turn, its tilt and what it looks at; a distance it gives is set and not
     * searched. The search runs in the space's zoom range; a space whose wheel widens the view is fitted by its lens.
     */
    fitSpace(S) {
      const W = S.camera, b = S.box, c = this.camera, v = S.view || {}, w = this.width, h = this.height, padX = Math.min(46, w * .06), padY = Math.min(46, h * .06);
      if (v.yaw !== undefined) c.yaw = v.yaw;
      if (v.pitch !== undefined) c.pitch = v.pitch;
      c.target = v.target ? v.target.slice() : W.wheel === 'lean' ? S.center.slice() : [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
      let corners = S.fit;
      if (!corners) { corners = []; for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) corners.push([x, y, z]); }
      const trial = Object.assign({}, c);
      const fits = () => corners.every(p => { const q = projectSpace(p, trial, w, h, W.flat); return q && q.x >= padX && q.x <= w - padX && q.y >= padY && q.y <= h - padY; });
      if (W.wheel === 'widen') {
        // The eye stays where it is: the lens is searched instead. A larger lens is a narrower field, so the largest that fits.
        c.distance = trial.distance = within(v.distance !== undefined ? v.distance : c.distance, W.zoom);
        let lo = W.lens[0], hi = W.lens[1];
        for (let i = 0; i < 26; i++) { trial.lens = (lo + hi) / 2; if (fits()) lo = trial.lens; else hi = trial.lens; }
        c.lens = lo;
      } else if (v.distance !== undefined) c.distance = within(v.distance, W.zoom);
      else {
        let lo = W.zoom[0], hi = W.zoom[1];
        for (let i = 0; i < 26; i++) { trial.distance = (lo + hi) / 2; if (fits()) hi = trial.distance; else lo = trial.distance; }
        c.distance = hi;
      }
      this.fitDistance = c.distance;
      this.redraw.request('input');
    }
    /** Show one session's column and the dock alone, framed on the column; `release` goes back to the camera as it was. */
    isolate(col) {
      this.cancelCameraAnimation();
      if (this.isolated == null) {
        this.savedCamera = { yaw: this.camera.yaw, pitch: this.camera.pitch, distance: this.camera.distance, target: this.camera.target.slice() };
        if (this.camera.lens !== undefined) this.savedCamera.lens = this.camera.lens;
        this.savedFit = this.fitDistance;
      }
      this.isolated = col; this.frame([col], false);
    }
    release() {
      this.cancelCameraAnimation();
      if (this.isolated == null) return false;
      this.isolated = null; this.camera = this.savedCamera; this.savedCamera = null; this.fitDistance = this.savedFit; this.redraw.request('input');
      return true;
    }

    /* ----- the camera's words: a space says how its view moves (LOOKS.md, "The camera's words") -----
     * Every move here is the owner's: a touch gesture, a key, or a selection the owner made. Each is one frame.
     * None asks the space: they read the words and the build as it was last kept.
     */
    /** The words in force: null for a look without a space, and for a space that was refused (both have the floors' camera). */
    activeWords() {
      const look = this.look;
      if (look.space === undefined) return null;
      const kept = this.spaceKept;
      if (kept && kept.look === look) return kept.S ? kept.S.camera : null;
      const space = spaceOf(look);
      return space ? wordsOf(space) : null;
    }
    /** The build as it was last kept (its axis, its centre), or null. */
    builtNow() { const kept = this.spaceKept; return kept && kept.look === this.look ? kept.S : null; }
    /** Turn and tilt by so much, inside the words' limits. */
    turnBy(W, yaw, pitch) {
      const c = this.camera;
      // A free tilt can stand the view on its head: a sideways turn then goes the other way, so the picture follows the hand.
      if (W.tilt === 'free' && Math.cos(c.pitch) < 0) yaw = -yaw;
      if (pitch && W.tilt !== 'locked') c.pitch = W.tilt === 'free' ? c.pitch + pitch : within(c.pitch + pitch, W.tilt);
      if (!yaw || W.turn === 'locked') return;
      if (W.turn === 'quarter') {
        // Counted in the input's distance, never in time: each half radian of turning asked for is one quarter turn.
        this.rest.turn += yaw;
        const n = Math.trunc(this.rest.turn / .5 + (this.rest.turn < 0 ? -1e-9 : 1e-9));
        if (n) { c.yaw += n * Math.PI / 2; this.rest.turn -= n * .5; }
      } else c.yaw = W.turn === 'free' ? c.yaw + yaw : within(c.yaw + yaw, W.turn);
    }
    orbitBy(W, yaw, pitch) { this.turnBy(W, yaw, pitch); this.leanIn(this.builtNow()); this.redraw.request('input'); }
    zoomBy(W, factor) {
      const c = this.camera;
      if (W.wheel === 'widen') c.lens = within((c.lens || 1) / factor, W.lens);      // nearer is a larger lens: a narrower field
      else c.distance = within(c.distance * factor, W.zoom);
      this.leanIn(this.builtNow()); this.redraw.request('input');
    }
    panBy(W, dx, dy) {
      const c = this.camera, b = faceBasis(c), k = c.distance / (Math.min(this.width, this.height) * 1.28 * (c.lens || 1));
      for (let i = 0; i < 3; i++) c.target[i] += k * (-dx * b.r[i] + dy * b.u[i]);
      this.redraw.request('input');
    }
    /** Wheel word 'lean': the nearer the view is than the last fit, the farther its target stands from the centre toward the viewer. */
    leanIn(S) {
      if (!S || S.camera.wheel !== 'lean' || this.fitDistance == null) return;
      const c = this.camera, near = S.camera.zoom[0], fit = this.fitDistance;
      const by = fit > near ? Math.max(0, Math.min(1, (fit - c.distance) / (fit - near))) * S.lean : 0;
      c.target = [S.center[0] - Math.sin(c.yaw) * by, S.center[1], S.center[2] - Math.cos(c.yaw) * by];
    }
    /** Move the target `by` along the space's axis, its distance along the axis kept inside the axis's ends. */
    alongAxis(S, by) {
      const ax = S && S.axis;
      if (!ax) return false;
      const t = this.camera.target, o = ax.origin, d = ax.dir;
      const s = (t[0] - o[0]) * d[0] + (t[1] - o[1]) * d[1] + (t[2] - o[2]) * d[2], to = within(s + by, [ax.min, ax.max]);
      for (let i = 0; i < 3; i++) t[i] += (to - s) * d[i];
      return true;
    }
    /** How the axis reads on the screen now: across it or upright, and how many screen units one unit of it is (signed, never below a quarter). */
    axisReads(ax) {
      const c = this.camera, cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch), d = ax.dir;
      const x = d[0] * cy - d[2] * sy, y = d[0] * sy * sp + d[1] * cp + d[2] * cy * sp, size = v => (v < 0 ? -1 : 1) * Math.max(.25, Math.abs(v));
      if (Math.abs(x) < 1e-6 && Math.abs(y) < 1e-6) return { upright: false, by: 1 };      // seen end-on: sideways counts
      return Math.abs(x) >= Math.abs(y) ? { upright: false, by: size(x) } : { upright: true, by: size(y) };
    }
    /** One move of a drag word by (dx, dy) pixels. */
    moveBy(W, word, dx, dy) {
      const c = this.camera, S = this.builtNow(), lens = Math.min(this.width, this.height) * 1.28 * (c.lens || 1), k = c.distance / lens;
      if (word === 'pan') return this.panBy(W, dx, dy);
      if (word === 'turn') this.turnBy(W, dx * .006, dy * .005);
      else if (word === 'roll') this.turnBy(W, dx * .006, 0);
      else if (word === 'look') this.turnBy(W, -dx / lens, -dy / lens);      // the eye stays; what is under the pointer stays under it, at every lens
      else if (word === 'ground') {
        // The land follows the hand, and the target keeps its height.
        const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), deep = dy * k / Math.max(.25, Math.sin(c.pitch));
        c.target[0] += -dx * k * cy + deep * sy; c.target[2] += dx * k * sy + deep * cy;
      } else if (word === 'slide' && S && S.axis) {
        // The part of the drag along the axis slides; where the axis lies across the screen, the up-and-down part tilts.
        const reads = this.axisReads(S.axis);
        if (reads.upright) this.alongAxis(S, dy * k / reads.by);
        else { this.alongAxis(S, -dx * k / reads.by); this.turnBy(W, 0, dy * .005); }
      } else return;
      this.leanIn(S); this.redraw.request('input');
    }
    /** A non-mouse drag of (dx, dy) pixels, with the look's alternate action when Shift is held. */
    dragBy(dx, dy, alt) {
      this.cancelCameraAnimation();
      const W = this.activeWords();
      if (!W) { if (alt) this.pan(dx, dy); else this.orbit(dx * .006, dy * .005); return; }
      this.moveBy(W, alt ? W.altDrag : W.drag, dx, dy);
    }
    /** The 'scroll' key action moves the view `px` pixels up the screen, over the ground for a ground drag. */
    scrollBy(W, px) {
      const c = this.camera, k = c.distance / (Math.min(this.width, this.height) * 1.28 * (c.lens || 1));
      const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch);
      if (W.drag === 'ground') { const deep = px * k / Math.max(.25, sp); c.target[0] += deep * sy; c.target[2] += deep * cy; }
      else { c.target[0] += px * k * sy * sp; c.target[1] += px * k * cp; c.target[2] += px * k * cy * sp; }
    }
    /** Wheel word 'step': `n` stops along the axis (a storey at a time), or `n` of its steps when it names no stops. */
    stepBy(S, n) {
      const ax = S.axis, c = this.camera, o = ax.origin, d = ax.dir, way = n < 0 ? -1 : 1;
      for (let i = 0; i < Math.abs(n); i++) {
        if (!ax.stops || !ax.stops.length) { this.alongAxis(S, way * ax.step); continue; }
        const s = (c.target[0] - o[0]) * d[0] + (c.target[1] - o[1]) * d[1] + (c.target[2] - o[2]) * d[2];
        const next = way > 0 ? ax.stops.find(v => v > s + 1e-6) : ax.stops.slice().reverse().find(v => v < s - 1e-6);
        if (next === undefined) {
          if (way > 0 && ax.distance !== undefined) this.fitSpace(S);      // past the highest stop: the whole space again, as F shows it
          break;
        }
        this.alongAxis(S, next - s);
        if (ax.distance !== undefined) c.distance = within(ax.distance, S.camera.zoom);
      }
    }
    /** A camera key: Shift with an arrow, or + = -. With no words, today's keys to the digit. */
    keyStep(key) {
      this.cancelCameraAnimation();
      const W = this.activeWords();
      if (!W) {
        if (key === 'ArrowLeft') this.orbit(-.1, 0); else if (key === 'ArrowRight') this.orbit(.1, 0); else if (key === 'ArrowUp') this.orbit(0, .08); else if (key === 'ArrowDown') this.orbit(0, -.08);
        else if (key === '+' || key === '=') this.zoom(.88); else if (key === '-') this.zoom(1.14);
        return;
      }
      const S = this.builtNow(), c = this.camera;
      if (key === '+' || key === '=' || key === '-') {
        // The camera's wheel word still defines the keyboard action for +, = and -.
        const way = key === '-' ? -1 : 1, lined = S && S.axis;
        if (W.wheel === 'fly' && lined) this.alongAxis(S, way * S.axis.step);
        else if (W.wheel === 'step' && lined) this.stepBy(S, way);
        else if (W.wheel === 'scroll') this.scrollBy(W, way * 60);
        else return this.zoom(way > 0 ? .88 : 1.14);
        this.redraw.request('input');
        return;
      }
      const side = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0, up = key === 'ArrowUp' ? 1 : key === 'ArrowDown' ? -1 : 0, word = W.drag;
      if (!side && !up) return;
      if (side && W.turn === 'quarter') { c.yaw += side * Math.PI / 2; this.leanIn(S); this.redraw.request('input'); return; }
      if (word === 'turn') return this.orbitBy(W, side * .1, up * .08);
      if (word === 'roll') { if (side) this.orbitBy(W, side * .1, 0); return; }
      if (word === 'look') {
        // The head turns the way the arrow points, 60 px sideways and 40 px up or down, at the lens in force.
        const lens = Math.min(this.width, this.height) * 1.28 * (c.lens || 1);
        this.turnBy(W, side * 60 / lens, -up * 40 / lens); this.redraw.request('input');
        return;
      }
      if (word !== 'pan' && word !== 'ground' && word !== 'slide') return;
      // The view moves the way the arrow points: one step of the space's axis where the axis runs that way, else 40 px.
      const reads = S && S.axis ? this.axisReads(S.axis) : null;
      if (reads && (reads.upright ? up : side)) { this.alongAxis(S, (reads.upright ? up : side) * (reads.by < 0 ? -1 : 1) * S.axis.step); this.redraw.request('input'); }
      else if (word === 'slide') { if (up && reads && !reads.upright) this.orbitBy(W, 0, up * .08); }
      else this.moveBy(W, word, -side * 40, up * 40);
    }
    /**
     * Free 3D movement, in every look. These ignore the space's camera words (a locked turn, a flat plan, a tunnel)
     * and they do not lean the target back. Pitch stays short of straight up or down, so the picture never flips.
     * Right and forward are the screen's own directions (`faceBasis`); up is world up.
     */
    freeOrbit(yaw, pitch) {
      this.cancelCameraAnimation();
      const c = this.camera;
      c.yaw += yaw;
      c.pitch = Math.max(-1.55, Math.min(1.55, c.pitch + pitch));
      this.redraw.request('input');
    }
    /** A view inside a scene uses the scene centre for its pan and zoom scale. */
    navigationDepth() {
      const c = this.camera, S = this.builtNow();
      if (c.distance >= 1 || !S) return Math.max(1, c.distance);
      const centre = projectSpace(S.center, c, this.width, this.height, false);
      return centre?.depth ?? Math.max(20, Math.hypot(...S.center.map((value, i) => value - c.target[i])));
    }
    freePan(dx, dy) {
      this.cancelCameraAnimation();
      const c = this.camera, b = faceBasis(c), t = c.target;
      const k = this.navigationDepth() / (Math.min(this.width, this.height) * 1.28 * (c.lens || 1));
      for (let i = 0; i < 3; i++) t[i] += k * (-dx * b.r[i] + dy * b.u[i]);
      this.redraw.request('input');
    }
    freeZoom(factor) {
      this.cancelCameraAnimation();
      this.camera.distance = Math.max(20, Math.min(100000, this.camera.distance * factor));
      this.redraw.request('input');
    }
    freeFly(right, up, forward) {
      this.cancelCameraAnimation();
      const c = this.camera, b = faceBasis(c), k = this.navigationDepth() * 0.08, t = c.target;
      for (let i = 0; i < 3; i++) t[i] += k * (right * b.r[i] + forward * b.f[i]);
      t[1] += k * up;
      this.redraw.request('input');
    }
    /**
     * The owner selected `id` (or nothing, ''): the view does what the space's `select` word says, in one frame. The
     * page calls this after setSelected, and only for a selection the owner made (in the scene, by keys, in the
     * list): never for one that comes from data. A look without a space, and the word 'none', move nothing.
     */
    focus(id) {
      this.cancelCameraAnimation();
      if (this.look.space === undefined) return;
      const S = this.spaced();
      if (!S || S.camera.select === 'none') return;
      const W = S.camera, c = this.camera, word = W.select, rec = id ? S.nodes.get(id) : null, mid = rec ? rec.mid : null, center = S.center;
      // A turn and a tilt as the words allow them: a locked one stays, a range holds.
      const aim = (yaw, pitch) => {
        if (W.turn !== 'locked') c.yaw = Array.isArray(W.turn) ? within(yaw, W.turn) : yaw;
        if (W.tilt !== 'locked') c.pitch = Array.isArray(W.tilt) ? within(pitch, W.tilt) : pitch;
      };
      if (word === 'pivot') c.target = (mid || center).slice();                 // the view turns round it; the eye moves with it
      else if (word === 'face') {
        // The scene turns so that the node is on the viewer's side of the centre.
        const d = mid && normal([mid[0] - center[0], mid[1] - center[1], mid[2] - center[2]]);
        if (!d) return;
        aim(Math.atan2(-d[0], -d[2]), Math.asin(d[1])); c.target = center.slice();
      } else if (word === 'behind') {
        // For an agent: the eye stands behind it, looking past it at the centre.
        if (!rec || rec.n.cls !== 'agent') return;
        const x = mid[0] - center[0], z = mid[2] - center[2], far = Math.hypot(x, z);
        if (!(far > 0)) return;
        aim(Math.atan2(-x, -z), .3); c.target = center.slice(); c.distance = within(far + 260, W.zoom);
      } else if (word === 'aim') {
        // The eye stays: the view turns to the node (or to the centre), which becomes what it looks at.
        const to = mid || center, cp = Math.cos(c.pitch);
        const eye = [c.target[0] - c.distance * cp * Math.sin(c.yaw), c.target[1] + c.distance * Math.sin(c.pitch), c.target[2] - c.distance * cp * Math.cos(c.yaw)];
        const v = [to[0] - eye[0], to[1] - eye[1], to[2] - eye[2]], far = Math.hypot(v[0], v[1], v[2]);
        if (!(far > 1e-6)) return;
        aim(Math.atan2(v[0], v[2]), Math.asin(-v[1] / far)); c.target = to.slice(); c.distance = within(far, W.zoom);
      } else {
        // 'focus': the pose the space worked out for this selection (layout.focus). The fields it gives; the others stay.
        const p = S.focus;
        if (!p) return;
        aim(p.yaw !== undefined ? p.yaw : c.yaw, p.pitch !== undefined ? p.pitch : c.pitch);
        if (p.target) c.target = p.target.slice();
        if (p.distance !== undefined) c.distance = within(p.distance, W.zoom);
      }
      this.leanIn(S); this.redraw.request('input');
    }
  }

  const api = { ViewCamera };
  if (inNode) module.exports = api; else root.MonitorEngineCamera = api;
})(typeof window === 'undefined' ? globalThis : window);
