/* Monitor 3D mock-up, the renderer: one frame, steps 1 and 2. The ground, the floors or a look's space, the backdrop,
 * the scenery and the labels, and where every node is on screen; and motion's two layers with their travelling dots.
 * Steps 3 to 6 (calls, nodes, captions) are engine-draw-rest.js. The view's own methods (ViewDraw); engine.js makes
 * them the view's.
 *
 * Split from engine.js, which puts the renderer together (MonitorEngine).
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const L = inNode ? require('./layout.js') : root.MonitorLayout;
  const M = inNode ? require('./model.js') : root.MonitorModel;
  const G = inNode ? require('./engine-geometry.js') : root.MonitorEngineGeometry;
  const B = inNode ? require('./engine-backdrop.js') : root.MonitorEngineBackdrop;
  const Space = inNode ? require('./engine-space.js') : root.MonitorEngineSpace;
  const { TAU, NO_DASH, GLOW_MS, DOT_ROOM, ZOOMED, project, projectSpace, frameProjection, hull, overlap, captionScale, zoomLineWidth } = G;
  const { backdropScene, compileBackdrop, paintGround, layerEnv, createLayer, backdropCacheKey } = B;
  const { faceBasis } = Space;

  class ViewDraw {
    /* ----- one frame -----
     * With motion off, the scene is drawn on the canvas. With motion on, the scene is drawn in two kept layers, `under`
     * (the ground to the calls) and `over` (the nodes and the captions), and the canvas is the two put together with the
     * travelling dots between them, where a call's own frame drew its dot. A frame asked for by motion alone then mends
     * only the small squares round each dot, where it was and where it is now: the same picture at the display's rate,
     * without drawing the whole scene again for every display frame.
     */
    draw(reasons) {
      // Only travelling dots need two full-resolution surfaces. A long-open
      // call stays visible on the main canvas after its pulse finishes.
      const layers = this.motion && this.needsMotionLayers() ? this.motionLayers() : null;
      if (!layers && this.layers) this.releaseMotionLayers();
      if (!layers) return this.drawScene(reasons);
      if (layers.fresh && reasons && reasons.size === 1 && reasons.has('motion')) return this.drawDots(reasons, layers);
      const main = this.ctx, under = layers.under, over = layers.over;
      layers.fresh = false;
      over.ctx.setTransform(1, 0, 0, 1, 0, 0); over.ctx.clearRect(0, 0, over.canvas.width, over.canvas.height);
      this.ctx = under.ctx; this.overCtx = over.ctx; this.dots = [];
      let dots;
      try { this.drawScene(reasons); }
      finally { dots = this.dots; this.ctx = main; this.overCtx = null; this.dots = null; }
      main.setTransform(1, 0, 0, 1, 0, 0); main.globalAlpha = 1;
      main.drawImage(under.canvas, 0, 0);
      main.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
      layers.shown = [];
      for (const d of dots) { const q = this.paintDot(main, d, this.frameNow); if (q) layers.shown.push(q); }
      main.setTransform(1, 0, 0, 1, 0, 0); main.globalAlpha = 1;
      main.drawImage(over.canvas, 0, 0);
      layers.dots = dots; layers.fresh = true;
      if (!this.pulses.size) this.releaseMotionLayers();
      if (this.onFrame) this.onFrame(this.stats, reasons || new Set());
    }
    needsMotionLayers() {
      if (this.pulses.size) return true;  // includes the final frame that erases the last dot
      for (const id of this.model.links.keys()) if (!this.seenLinks.has(id)) return true;
      return false;
    }
    releaseMotionLayers() {
      this.layers.under.canvas.width = 0;
      this.layers.over.canvas.width = 0;
      this.layers = null;
    }
    /** Full-size motion layers, reused while dots travel. Without a backing canvas every frame draws the scene. */
    motionLayers() {
      const cw = this.canvas.width, ch = this.canvas.height;
      let L = this.layers;
      if (!L) {
        if (this.noLayers) return null;
        const under = createLayer(cw, ch), over = under && createLayer(cw, ch);
        if (!over) { this.noLayers = true; return null; }
        L = this.layers = { under, over, dots: [], shown: [], fresh: false };
      }
      if (L.under.canvas.width !== cw || L.under.canvas.height !== ch) {
        for (const layer of [L.under, L.over]) { layer.canvas.width = cw; layer.canvas.height = ch; }
        L.fresh = false;
      }
      return L;
    }
    /** One travelling dot, at `now`, in the canvas's current transform. Returns where it stands, or null when it does not. */
    paintDot(ctx, d, now) {
      const q = d.at(now - d.pulse);
      if (!q) return null;
      ctx.globalAlpha = 1; ctx.fillStyle = d.color; ctx.beginPath(); ctx.arc(q.x, q.y, 3, 0, TAU); ctx.fill();
      return q;
    }
    /** A frame of motion alone: each square round a dot, where it was and where it is now, is the under layer, the dots, and the over layer again. */
    drawDots(reasons, layers) {
      const started = this.redraw.now(), now = started, ctx = this.ctx, r = this.ratio, cw = this.canvas.width, ch = this.canvas.height;
      const live = layers.dots.filter(d => now - d.pulse < GLOW_MS);
      const squares = [];
      for (const q of layers.shown.concat(live.map(d => d.at(now - d.pulse)))) {
        if (!q) continue;
        const x = Math.max(0, Math.floor((q.x - DOT_ROOM) * r)), y = Math.max(0, Math.floor((q.y - DOT_ROOM) * r));
        const w = Math.min(cw, Math.ceil((q.x + DOT_ROOM) * r)) - x, h = Math.min(ch, Math.ceil((q.y + DOT_ROOM) * r)) - y;
        if (w > 0 && h > 0) squares.push([x, y, w, h]);
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
      for (const [x, y, w, h] of squares) ctx.drawImage(layers.under.canvas, x, y, w, h, x, y, w, h);
      ctx.setTransform(r, 0, 0, r, 0, 0);
      layers.shown = [];
      for (const d of live) { const q = this.paintDot(ctx, d, now); if (q) layers.shown.push(q); }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
      for (const [x, y, w, h] of squares) ctx.drawImage(layers.over.canvas, x, y, w, h, x, y, w, h);
      layers.dots = live;
      // Step 6 of a frame, for the pulses: frames in a row only while one is travelling.
      let moving = false;
      for (const [id, at] of this.pulses) { if (now - at < GLOW_MS) moving = true; else this.pulses.delete(id); }
      if (moving) this.redraw.request('motion');
      else this.releaseMotionLayers();
      this.stats = Object.assign({}, this.stats, { frames: this.redraw.frames, ms: this.redraw.now() - started });
      if (this.onFrame) this.onFrame(this.stats, reasons);
    }
    drawScene(reasons) {
      if (this.look.space !== undefined) { const S = this.spaced(); if (S) return this.drawSpace(reasons, S); }      // a look with a space: drawSpace, below
      const started = this.redraw.now(), ctx = this.ctx, w = this.width, h = this.height, model = this.model, look = this.look, pal = look.palette, spread = this.spread;
      const ratio = this.ratio, reference = Math.min(w, h) * 1.28 / this.camera.distance;
      const P = frameProjection(this.camera, w, h);
      const seg = (a, b) => { if (a && b) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); } };
      const stroke = (color, alpha, width, dash) => { ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash || NO_DASH); ctx.stroke(); };
      const shown = col => this.isolated == null || col === this.isolated || col === L.DOCK;

      /* 1. Floors: one tile for each column on each floor it has. A tile never changes place or height. */
      const cols = [L.DOCK].concat(model.columnsInUse()).filter(shown), placed = this.keepClear.map(b => Object.assign({}, b)), titles = [];
      const origins = new Map(cols.map(col => [col, L.columnOrigin(col, model)]));
      const kept = this.prepareBackdrop(cols);
      this.paintStaticBackdrop(kept, false, false, 'floors', kept ? kept.key : '');
      for (const floor of L.FLOORS) {
        // A floor has its class's colour, except the agents' floor: agents are coloured by provider, so their floor is a
        // neutral one that no provider's colour runs into.
        const color = (pal.floor && pal.floor[floor]) || pal.cls[floor], tiles = cols.filter(col => L.floorsOf(col).includes(floor)).map(col => L.tile(col, floor, spread, model).map(P));
        if (pal.floorFill) {
          ctx.globalAlpha = pal.floorFill; ctx.fillStyle = color; ctx.beginPath();
          for (const t of tiles) if (t.every(Boolean)) { ctx.moveTo(t[0].x, t[0].y); for (let i = 1; i < 4; i++) ctx.lineTo(t[i].x, t[i].y); ctx.closePath(); }
          ctx.fill();
        }
        ctx.beginPath();
        for (const t of tiles) for (let i = 0; i < 4; i++) seg(t[i], t[(i + 1) % 4]);
        stroke(color, pal.floorLine, zoomLineWidth(1, reference, ratio));
        if (floor === 'mcp') {
          // Outer dashed boundary frame distinguishes the MCP dock from session floors.
          ctx.beginPath();
          for (const col of cols) {
            if (!L.floorsOf(col).includes(floor)) continue;
            const world = L.tile(col, floor, spread, model), pad = 7;
            const ring = [
              [world[0][0] - pad, world[0][1], world[0][2] - pad],
              [world[1][0] + pad, world[1][1], world[1][2] - pad],
              [world[2][0] + pad, world[2][1], world[2][2] + pad],
              [world[3][0] - pad, world[3][1], world[3][2] + pad]
            ].map(P);
            for (let i = 0; i < 4; i++) seg(ring[i], ring[(i + 1) % 4]);
          }
          stroke(color, pal.floorLine * .7, zoomLineWidth(.95, reference, ratio), [5, 4]);
        } else if (floor === 'tool') {
          // Corner-bracket ticks mark the Tool workbench floor.
          ctx.beginPath();
          for (const col of cols) {
            if (!L.floorsOf(col).includes(floor)) continue;
            const world = L.tile(col, floor, spread, model), arm = 18;
            for (let i = 0; i < 4; i++) {
              const a = world[i], prev = world[(i + 3) % 4], next = world[(i + 1) % 4];
              const step = (from, to) => {
                const dx = to[0] - from[0], dz = to[2] - from[2], d = Math.hypot(dx, dz) || 1;
                return [from[0] + dx / d * arm, from[1], from[2] + dz / d * arm];
              };
              const p0 = P(a);
              seg(p0, P(step(a, prev)));
              seg(p0, P(step(a, next)));
            }
          }
          stroke(color, Math.min(1, pal.floorLine * 1.4), zoomLineWidth(1.25, reference, ratio));
        }
        ctx.beginPath();                                   // the slot grid, faint
        for (const col of cols) {
          if (!L.floorsOf(col).includes(floor)) continue;
          const o = origins.get(col), y = L.floorY(floor, spread, model), half = L.CELL / 2;
          for (const k of [-L.SLOT_PITCH / 2, L.SLOT_PITCH / 2]) { seg(P([o[0] + k, y, o[1] - half]), P([o[0] + k, y, o[1] + half])); seg(P([o[0] - half, y, o[1] + k]), P([o[0] + half, y, o[1] + k])); }
        }
        stroke(color, pal.floorLine * .3, zoomLineWidth(.6, reference, ratio, .85));
        const first = cols.find(col => L.floorsOf(col).includes(floor));
        let named = 0;
        if (floor === 'agent') {
          // The tile an agent stands on is labelled with the workspace it works in: the window's title, never a key.
          for (const col of cols) {
            if (col === L.DOCK) continue;
            const agent = model.nodes.get('a:' + model.columns[col]), name = agent && typeof agent.space === 'string' ? agent.space.trim() : '';
            if (!name) continue;
            const tile = L.tile(col, floor, spread, model), at = P(tile[0]), end = P(tile[1]);
            // Room: the tile's front edge and the gap to the next column, so two neighbours' names never run into each other.
            titles.push({ floor, color, at, text: look.caption(name), room: at && end ? Math.max(24, Math.abs(end.x - at.x) * (L.PITCH / L.CELL) - 8) : 0 });
            named++;
          }
        }
        // A hub that names no workspace (version 0.1.0) leaves the floor its own title.
        if (!named && first !== undefined) titles.push({ floor, color, at: P(L.tile(first, floor, spread, model)[0]) });
      }
      ctx.beginPath();                                     // the posts that make a column read as one thing
      for (const col of cols) {
        if (col === L.DOCK) continue;
        const top = L.tile(col, 'agent', spread, model), bottom = L.tile(col, 'resource', spread, model);
        for (let i = 0; i < 4; i++) seg(P(top[i]), P(bottom[i]));
      }
      stroke(pal.line, pal.post, zoomLineWidth(.7, reference, ratio, .85));
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      const k = captionScale(look), px = size => size * k + 'px ';      // a look may raise the captions' size; everything of a caption grows with it
      const fit = (text, room) => {
        if (!(room > 0) || ctx.measureText(text).width <= room) return text;
        let cut = text;
        while (cut.length > 3 && ctx.measureText(cut + '…').width > room) cut = cut.slice(0, -1);
        return cut.length < text.length ? cut + '…' : text;
      };
      this.tileLabels = [];
      for (const t of titles) {
        if (!t.at) continue;
        ctx.font = px(t.text ? 10 : 9) + look.font;
        const text = t.text ? fit(t.text, t.room) : L.FLOOR_TITLE[t.floor], box = { x: t.at.x - 2, y: t.at.y + 4, w: ctx.measureText(text).width + 4, h: 12 * k };
        if (placed.some(b => overlap(b, box))) continue;
        // A workspace's name is a label to be read, so it has the captions' colour; a floor's own title has the floor's.
        ctx.globalAlpha = t.text ? 1 : .85; ctx.fillStyle = t.text ? pal.caption : t.color; ctx.fillText(text, box.x + 2, box.y + 9.5 * k);
        placed.push(box);
        if (t.text) this.tileLabels.push({ text, x: box.x, y: box.y, w: box.w, h: box.h });
      }

      /* 2. Where every standing node is on screen. */
      const vis = new Map();
      const camera = this.camera;
      const pose = [w, h, camera.yaw, camera.pitch, camera.distance, ...camera.target].join('|');
      if (pose !== this.floorPose) { this.floorPose = pose; this.floorGeometry = new WeakMap(); }
      let offscreen = 0;
      for (const n of model.nodes.values()) {
        if (n.folded || !shown(n.col)) continue;
        const v = this.visual(n), mesh = this.meshFor(v.mesh), foot = L.position(n, spread, model, origins.get(n.col)), k = v.size;
        const base = v.elevate ? [foot[0], foot[1] + v.elevate, foot[2]] : foot;
        // A live update often moves just one node. Keep the projected corners and hit area of its stationary neighbours.
        let item = this.floorGeometry.get(n);
        if (!item || item.mesh !== mesh || item.k !== k || base.some((coordinate, axis) => coordinate !== item.base[axis])) {
          const pts = mesh.vertices.map(q => P([base[0] + q[0] * k, base[1] + q[1] * k, base[2] + q[2] * k]));
          const c = P([base[0], base[1] + mesh.height * k / 2, base[2]]);
          if (!c || pts.some(q => !q)) continue;
          let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
          for (const q of pts) { if (q.x < minX) minX = q.x; if (q.x > maxX) maxX = q.x; if (q.y < minY) minY = q.y; if (q.y > maxY) maxY = q.y; }
          item = { n, mesh, base, foot, k, pts, c, hull: hull(pts), minX, maxX, minY, maxY };
          this.floorGeometry.set(n, item);
        }
        item.v = v;
        if (item.c.x < 0 || item.c.x > w || item.c.y < 0 || item.c.y > h) offscreen++;
        vis.set(n.id, item);
      }
      // Active Front Row vs. Archive Folder Drawers divider + expanded folder shelf frames on the resource floor.
      const railMargin = 120;
      const resY = L.floorY('resource', spread);
      const resColor = (pal.floor && pal.floor.resource) || pal.cls.resource;
      const openShelves = new Map();
      const drawerCols = new Set();
      for (const item of vis.values()) {
        if (item.n.drawer) drawerCols.add(item.n.col);
        if (item.n.fromDrawerId) {
          let list = openShelves.get(item.n.fromDrawerId);
          if (!list) { list = []; openShelves.set(item.n.fromDrawerId, list); }
          list.push(item);
        }
      }
      if (drawerCols.size) {
        ctx.beginPath();
        let anyDiv = false;
        for (const col of drawerCols) {
          const o = origins.get(col);
          if (!o) continue;
          const zSplit = o[1] + L.SLOT_PITCH / 2, half = L.CELL / 2 - 4;
          const a = P([o[0] - half, resY, zSplit]), b = P([o[0] + half, resY, zSplit]);
          if (a && b && Math.max(a.x, b.x) >= -railMargin && Math.min(a.x, b.x) <= w + railMargin && Math.max(a.y, b.y) >= -railMargin && Math.min(a.y, b.y) <= h + railMargin) {
            seg(a, b); anyDiv = true;
          }
        }
        if (anyDiv) stroke(resColor, Math.min(1, pal.floorLine * 1.45), zoomLineWidth(1.3, reference, ratio), [6, 3]);
      }
      for (const [drawerId, items] of openShelves) {
        const drawerItem = vis.get(drawerId);
        const shelfColor = drawerItem?.v.folderColor || items[0]?.v.folderColor || resColor;
        let wx0 = Infinity, wx1 = -Infinity, wz0 = Infinity, wz1 = -Infinity;
        for (const it of items) {
          const f = it.foot || it.base;
          if (f[0] < wx0) wx0 = f[0]; if (f[0] > wx1) wx1 = f[0];
          if (f[2] < wz0) wz0 = f[2]; if (f[2] > wz1) wz1 = f[2];
        }
        const pad = 26;
        const corners = [
          P([wx0 - pad, resY, wz0 - pad]), P([wx1 + pad, resY, wz0 - pad]),
          P([wx1 + pad, resY, wz1 + pad]), P([wx0 - pad, resY, wz1 + pad])
        ];
        if (!corners.every(Boolean)) continue;
        const xs = corners.map(q => q.x), ys = corners.map(q => q.y);
        if (Math.max(...xs) < -railMargin || Math.min(...xs) > w + railMargin || Math.max(...ys) < -railMargin || Math.min(...ys) > h + railMargin) continue;
        ctx.beginPath();
        ctx.moveTo(corners[0].x, corners[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(corners[i].x, corners[i].y);
        ctx.closePath();
        ctx.globalAlpha = .09; ctx.fillStyle = shelfColor; ctx.fill();
        stroke(shelfColor, .75, zoomLineWidth(1.4, reference, ratio), [5, 3]);
        // Tether the open drawer header directly to its fanned-out shelf tray.
        if (drawerItem) {
          const from = P(drawerItem.foot || drawerItem.base), to = P([(wx0 + wx1) / 2, resY, wz0 - pad]);
          if (from && to) { ctx.beginPath(); seg(from, to); stroke(shelfColor, .7, zoomLineWidth(1.4, reference, ratio), NO_DASH); }
        }
      }
      // Folder connecting rails on the resource floor: join sibling files (and their folder drawer) by recency order.
      const folderGroups = new Map();
      for (const item of vis.values()) {
        if (item.n.cls !== 'resource' || !item.v.folder || !item.v.folderColor) continue;
        const key = item.n.col + '|' + item.v.folder;
        let list = folderGroups.get(key);
        if (!list) { list = []; folderGroups.set(key, list); }
        list.push(item);
      }
      for (const list of folderGroups.values()) {
        if (list.length < 2) continue;
        list.sort((a, b) => a.n.slot - b.n.slot);
        const railPts = list.map(it => P(it.foot || it.base));
        let rMinX = Infinity, rMaxX = -Infinity, rMinY = Infinity, rMaxY = -Infinity, any = false;
        for (const q of railPts) {
          if (!q) continue;
          any = true;
          if (q.x < rMinX) rMinX = q.x; if (q.x > rMaxX) rMaxX = q.x;
          if (q.y < rMinY) rMinY = q.y; if (q.y > rMaxY) rMaxY = q.y;
        }
        if (!any || rMaxX < -railMargin || rMinX > w + railMargin || rMaxY < -railMargin || rMinY > h + railMargin) continue;
        ctx.beginPath();
        let pen = false;
        for (const q of railPts) {
          if (!q) { pen = false; continue; }
          if (pen) ctx.lineTo(q.x, q.y); else { ctx.moveTo(q.x, q.y); pen = true; }
        }
        stroke(list[0].v.folderColor, .5, zoomLineWidth(1.2, reference, ratio, .9), [4, 3]);
      }
      const middle = item => [item.base[0], item.base[1] + item.mesh.height * item.k / 2, item.base[2]];
      const portAt = (item, name) => {
        const index = [...item.n.ports.keys()].indexOf(name);
        if (index < 0 || index >= M.PORT_CAP) return null;
        const a = -Math.PI / 2 + index / M.PORT_CAP * TAU, y = item.base[1] + item.mesh.height / 2;
        return [[item.base[0] + Math.cos(a) * 19, y, item.base[2] + Math.sin(a) * 19], [item.base[0] + Math.cos(a) * 28, y, item.base[2] + Math.sin(a) * 28]];
      };

      /* 3 to 6: calls, nodes, captions and what is left to do (drawRest). The selected node's column is read first. */
      const chosen = model.nodes.get(this.selected), near = chosen && chosen.col !== L.DOCK ? chosen.col : null;
      this.drawRest(reasons, null, { started, P, vis, offscreen, placed, k, px, middle, portAt, reference,
        near: n => n.col === near, third: item => (item.n.cls === 'agent' ? 1 : item.n.slot % 3) });
    }

    /** Ask for one frame when the oldest trace of an ended call is due to go, and only if it is still on screen then. */
    armGlow() {
      if (this.glowTimer !== null || !this.afterglow.length) return;
      const wait = Math.min(...this.afterglow.map(g => g.until)) - this.redraw.now() + 4;
      this.glowTimer = this.redraw.setTimeout(() => {
        this.glowTimer = null;
        const now = this.redraw.now();
        if (this.afterglow.some(g => g.until <= now)) this.redraw.request('decay'); else this.armGlow();
      }, Math.max(1, wait));
    }

    /**
     * Compile and retain the look's backdrop for these columns and floor spacing. Returns the compiled record or null.
     */
    prepareBackdrop(cols) {
      const look = this.look;
      if (typeof look.backdrop !== 'function') { this.backdropKept = null; this.backdropInfo = null; return null; }
      const key = cols.join(',') + '|' + this.spread;
      let kept = this.backdropKept;
      if (!kept || kept.look !== look || kept.key !== key) {
        let items = [], error = '';
        try { items = look.backdrop(backdropScene(cols, this.spread)); } catch (e) { error = String(e && e.message || e); }      // a look's mistake must not stop the scene
        kept = this.backdropKept = Object.assign(compileBackdrop(items, look.palette), { look, key });
        this.backdropInfo = Object.assign({}, kept.count, { over: kept.over, error });
      }
      return kept;
    }

    /**
     * Paint static ground + backdrop onto `this.ctx`, reusing a cached offscreen layer when ground/backdrop and
     * camera/theme/viewport are unchanged. Skips offscreen allocation in Node/mock contexts without canvas creation,
     * and draws flat solid grounds directly without an extra blit.
     */
    paintStaticBackdrop(kept, isSpace, flat, mode, extraKey) {
      const ctx = this.ctx, w = this.width, h = this.height, look = this.look, pal = look.palette;
      const paintDirect = target => {
        target.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
        target.lineCap = 'round'; target.lineJoin = 'round';
        const error = paintGround(target, pal, w, h);      // the flat palette.bg, or the look's ground (a still gradient)
        if (kept && kept.ops.length) {
          if (isSpace) this.drawOps(kept.ops, flat, target);
          else this.drawBackdropOps(target, kept.ops);
        }
        return error;
      };
      // A solid or a gradient takes one fill. Reserve a full-size bitmap for
      // actual backdrop geometry, and release it on switching to a simple look.
      const hasStaticWork = kept && kept.ops.length > 0;
      const env = hasStaticWork ? layerEnv() : null;
      if (!env) {
        if (this.backdropLayer) {
          this.backdropLayer.canvas.width = 0;
          this.backdropLayer = null;
        }
        this.groundError = paintDirect(ctx);
        return;
      }
      if (this.backdropLayerEnv !== env) {
        this.backdropLayer = null;
        this.backdropLayerEnv = env;
        this.noBackdropLayer = false;
      }
      if (this.noBackdropLayer) {
        this.groundError = paintDirect(ctx);
        return;
      }
      const cw = Math.max(1, this.canvas.width || Math.round(w * this.ratio));
      const ch = Math.max(1, this.canvas.height || Math.round(h * this.ratio));
      let layer = this.backdropLayer;
      if (!layer) {
        layer = createLayer(cw, ch);
        if (!layer) { this.noBackdropLayer = true; this.groundError = paintDirect(ctx); return; }
        this.backdropLayer = layer;
      }
      const key = backdropCacheKey(w, h, this.ratio, cw, ch, look, this.camera, mode, extraKey);
      const hit = layer.key === key && layer.look === look && layer.kept === kept && layer.backdropFn === look.backdrop
        && layer.canvas.width === cw && layer.canvas.height === ch;
      if (!hit) {
        if (layer.canvas.width !== cw) layer.canvas.width = cw;
        if (layer.canvas.height !== ch) layer.canvas.height = ch;
        layer.ctx.setTransform(1, 0, 0, 1, 0, 0);
        layer.ctx.clearRect(0, 0, cw, ch);
        layer.ctx.globalAlpha = 1;
        layer.ctx.setLineDash(NO_DASH);
        layer.groundError = paintDirect(layer.ctx);
        layer.key = key; layer.look = look; layer.kept = kept; layer.backdropFn = look.backdrop;
      }
      this.groundError = layer.groundError;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.drawImage(layer.canvas, 0, 0);
      ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.setLineDash(NO_DASH);
    }

    /**
     * The look's backdrop, behind the floors. The look is asked for it once for these columns and this floor spacing; after
     * that a frame only projects what was kept: one path for each item, whatever the number of segments in it.
     */
    drawBackdrop(cols) {
      const kept = this.prepareBackdrop(cols);
      if (kept) this.drawBackdropOps(this.ctx, kept.ops);
    }

    /** Project and draw compiled floor-backdrop items onto `ctx`. */
    drawBackdropOps(ctx, ops) {
      const look = this.look, c = this.camera, w = this.width, h = this.height, hw = w / 2, hh = h / 2, lens = Math.min(w, h) * 1.28;
      const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch), tx = c.target[0], ty = c.target[1], tz = c.target[2], far = c.distance;
      const ref = lens / Math.max(1, far), ratio = this.ratio;
      for (const op of ops) {
        if (op.kind === 'text') {
          const q = project(op.at, c, w, h);
          if (!q) continue;
          ctx.globalAlpha = op.alpha; ctx.fillStyle = op.color; ctx.font = op.size + 'px ' + look.font; ctx.textAlign = op.align; ctx.textBaseline = 'alphabetic';
          ctx.fillText(op.text, q.x, q.y);
          continue;
        }
        const xyz = op.xyz;
        ctx.beginPath();
        if (op.kind === 'lines') {
          let at = 0;
          for (const points of op.runs) {
            let pen = false;
            for (let i = 0; i < points; i++, at += 3) {
              const x = xyz[at] - tx, y = xyz[at + 1] - ty, z = xyz[at + 2] - tz, rx = x * cy - z * sy, rz = x * sy + z * cy, depth = -y * sp + rz * cp + far;
              if (!(depth >= 20)) { pen = false; continue; }
              const scale = lens / depth, sx = hw + rx * scale, sy2 = hh - (y * cp + rz * sp) * scale;
              if (pen) ctx.lineTo(sx, sy2); else { ctx.moveTo(sx, sy2); pen = true; }
            }
          }
          ctx.globalAlpha = op.alpha; ctx.strokeStyle = op.color; ctx.lineWidth = zoomLineWidth(op.width, ref, ratio, .85); ctx.setLineDash(op.dash); ctx.stroke();
        } else {
          for (let at = 0; at < xyz.length; at += 3) {
            const x = xyz[at] - tx, y = xyz[at + 1] - ty, z = xyz[at + 2] - tz, rx = x * cy - z * sy, rz = x * sy + z * cy, depth = -y * sp + rz * cp + far;
            if (!(depth >= 20)) continue;
            const scale = lens / depth, sx = hw + rx * scale, sy2 = hh - (y * cp + rz * sp) * scale;
            ctx.moveTo(sx + op.size, sy2); ctx.arc(sx, sy2, op.size, 0, TAU);
          }
          ctx.globalAlpha = op.alpha; ctx.fillStyle = op.color; ctx.fill();
        }
      }
      ctx.globalAlpha = 1; ctx.setLineDash(NO_DASH);
    }

    /* ----- one frame of a look that has a space -----
     * The twin of `draw`: the same steps in the same order, with the same names, and steps 3 to 6 are the same
     * method (drawRest). It differs only where a mark "space: n" stands, so the two can be read side by side. `S` is
     * the kept build (askSpace): a frame asks the look nothing and only projects.
     */
    drawSpace(reasons, S) {
      const started = this.redraw.now(), ctx = this.ctx, w = this.width, h = this.height, look = this.look, pal = look.palette;
      const flat = S.camera.flat, P = frameProjection(this.camera, w, h, flat, this.camera.lens || 1);
      const seg = (a, b) => { if (a && b) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); } };
      const stroke = (color, alpha, width, dash) => { ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash || NO_DASH); ctx.stroke(); };

      /* 1. No floors: the look's still backdrop, then the space's scenery, then its labels.            space: 2 */
      const placed = this.keepClear.map(b => Object.assign({}, b));
      const kept = this.prepareSpaceBackdrop(S);
      this.paintStaticBackdrop(kept, true, flat, 'space:' + S.id + ':' + (flat ? 1 : 0), kept ? kept.key : '');
      this.drawOps(S.ops, flat);
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      const k = captionScale(look), px = size => size * k + 'px ';      // a look may raise the captions' size; everything of a caption grows with it
      const fit = (text, room) => {
        if (!(room > 0) || ctx.measureText(text).width <= room) return text;
        let cut = text;
        while (cut.length > 3 && ctx.measureText(cut + '…').width > room) cut = cut.slice(0, -1);
        return cut.length < text.length ? cut + '…' : text;
      };
      this.tileLabels = [];
      this.drawLabels(S, placed, k, px, fit, P);

      /* 2. Where every placed node is on screen: its world corners were worked out when the space was asked.   space: 3 */
      const fb = S.faces ? faceBasis(this.camera) : null, camera = this.camera;
      const pose = [w, h, camera.yaw, camera.pitch, camera.distance, camera.lens, ...camera.target].join('|');
      if (this.spaceGeometry?.S !== S || this.spaceGeometry.pose !== pose) {
        this.spaceGeometry = { S, pose, ...this.projectSpaceNodes(S, P, fb) };
      }
      const { vis, offscreen, order } = this.spaceGeometry;
      const middle = item => item.rec.mid;                                                    /* space: 4 */
      const portAt = (item, name) => {                                                        /* space: 5 */
        const index = [...item.n.ports.keys()].indexOf(name);
        if (index < 0 || index >= M.PORT_CAP) return null;
        if (item.rec.ports) return item.rec.ports[index];
        if (!item.rec.face) return null;
        // A mark that faces the viewer has its ports round it on the screen, port 0 at the bottom.
        const a = -Math.PI / 2 + index / M.PORT_CAP * TAU, x = Math.cos(a), y = Math.sin(a), at = item.rec.at;
        return [19, 28].map(r => [at[0] + r * (x * fb.r[0] + y * fb.u[0]), at[1] + r * (x * fb.r[1] + y * fb.u[1]), at[2] + r * (x * fb.r[2] + y * fb.u[2])]);
      };

      /* 3 to 6: drawRest, as for the floors. The scale at what the view looks at: an eye that stands at its target
         (distance 0) reads the scale at the space's centre.                                                   space: 11 */
      const far = flat || this.camera.distance >= 1 ? this.camera.distance : (P(S.center) || { depth: 1 }).depth;
      this.drawRest(reasons, S, { started, P, vis, offscreen, order, placed, k, px, middle, portAt, reference: Math.min(w, h) * 1.28 * (this.camera.lens || 1) / Math.max(1, far),
        near: n => S.near.has(n.id), third: item => item.rec.side + 1 });                     /* space: 9, 10 */
    }

    projectSpaceNodes(S, P, fb) {
      const vis = new Map(), w = this.width, h = this.height;
      let offscreen = 0;
      for (const n of this.model.nodes.values()) {
        const rec = S.nodes.get(n.id);
        if (!rec) continue;
        const mesh = rec.mesh, at = rec.at, size = rec.k;
        let pts;
        if (rec.face === 'lie') pts = mesh.vertices.map(q => P([at[0] + size * (q[0] * fb.r[0] - q[1] * fb.f[0] + q[2] * fb.u[0]), at[1] + size * (q[0] * fb.r[1] - q[1] * fb.f[1] + q[2] * fb.u[1]), at[2] + size * (q[0] * fb.r[2] - q[1] * fb.f[2] + q[2] * fb.u[2])]));
        else if (rec.face) { const half = mesh.height / 2; pts = mesh.vertices.map(q => P([at[0] + size * (q[0] * fb.r[0] + (q[1] - half) * fb.u[0] + q[2] * fb.f[0]), at[1] + size * (q[0] * fb.r[1] + (q[1] - half) * fb.u[1] + q[2] * fb.f[1]), at[2] + size * (q[0] * fb.r[2] + (q[1] - half) * fb.u[2] + q[2] * fb.f[2])])); }
        else pts = rec.verts.map(P);
        const c = P(rec.mid);
        if (!c || pts.some(q => !q)) continue;
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const q of pts) { if (q.x < minX) minX = q.x; if (q.x > maxX) maxX = q.x; if (q.y < minY) minY = q.y; if (q.y > maxY) maxY = q.y; }
        if (c.x < 0 || c.x > w || c.y < 0 || c.y > h) offscreen++;
        vis.set(n.id, { n, v: rec.v, mesh, base: at, k: size, rec, pts, c, hull: hull(pts), minX, maxX, minY, maxY });
      }
      return { vis, offscreen, order: [...vis.values()].sort((a, b) => b.c.depth - a.c.depth) };
    }

    /** Compile and retain a spaced look's backdrop for `S.sceneJSON`. Returns the compiled record or null. */
    prepareSpaceBackdrop(S) {
      const look = this.look;
      if (typeof look.backdrop !== 'function') { this.spaceBackdropKept = null; this.backdropInfo = null; return null; }
      let kept = this.spaceBackdropKept;
      if (!kept || kept.look !== look || kept.key !== S.sceneJSON) {
        let items = [], error = '';
        try { items = look.backdrop(JSON.parse(S.sceneJSON)); } catch (e) { error = String(e && e.message || e); }      // a look's mistake must not stop the scene
        kept = this.spaceBackdropKept = Object.assign(compileBackdrop(items, look.palette), { look, key: S.sceneJSON });
        this.backdropInfo = Object.assign({}, kept.count, { over: kept.over, error });
      }
      return kept;
    }

    /**
     * A spaced look's still backdrop, behind its scenery. It is told the space's box and its named points,
     * scene = { bounds, anchors }, and is asked again only when those change: a selection, a turn or new data that
     * leave them as they were ask nothing. It is cut to the backdrop's own limits (BACKDROP).
     */
    drawSpaceBackdrop(S) {
      const kept = this.prepareSpaceBackdrop(S);
      if (kept) this.drawOps(kept.ops, S.camera.flat, this.ctx);
    }

    /** Project and draw compiled items (a backdrop's, or a space's scenery): one path for each, whatever it holds.
        The same arithmetic as drawBackdrop and projectSpace (the camera's lens; `flat`: one scale and no near cut), with one
        more kind: a `fill` of polygons, each traced only when every corner is in front. */
    drawOps(ops, flat, ctx = this.ctx) {
      const look = this.look, c = this.camera, w = this.width, h = this.height, hw = w / 2, hh = h / 2, lens = Math.min(w, h) * 1.28 * (c.lens || 1);
      const cut = flat ? -Infinity : 20, still = lens / Math.max(1, c.distance);
      const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch), tx = c.target[0], ty = c.target[1], tz = c.target[2], far = c.distance;
      const ref = still, ratio = this.ratio;
      const corner = new Float64Array(48);
      for (const op of ops) {
        if (op.kind === 'text') {
          const q = projectSpace(op.at, c, w, h, flat);
          if (!q || q.scale < ZOOMED.title) continue;                 // a look's words come in with the titles
          ctx.globalAlpha = op.alpha; ctx.fillStyle = op.color; ctx.font = op.size + 'px ' + look.font; ctx.textAlign = op.align; ctx.textBaseline = 'alphabetic';
          ctx.fillText(op.text, q.x, q.y);
          continue;
        }
        const xyz = op.xyz;
        ctx.beginPath();
        if (op.kind === 'lines') {
          let at = 0;
          for (const points of op.runs) {
            let pen = false;
            for (let i = 0; i < points; i++, at += 3) {
              const x = xyz[at] - tx, y = xyz[at + 1] - ty, z = xyz[at + 2] - tz, rx = x * cy - z * sy, rz = x * sy + z * cy, depth = -y * sp + rz * cp + far;
              if (flat ? !Number.isFinite(depth) : !(depth >= cut)) { pen = false; continue; }
              const scale = flat ? still : lens / depth, sx = hw + rx * scale, sy2 = hh - (y * cp + rz * sp) * scale;
              if (pen) ctx.lineTo(sx, sy2); else { ctx.moveTo(sx, sy2); pen = true; }
            }
          }
          ctx.globalAlpha = op.alpha; ctx.strokeStyle = op.color; ctx.lineWidth = zoomLineWidth(op.width, ref, ratio, .85); ctx.setLineDash(op.dash); ctx.stroke();
        } else if (op.kind === 'fill') {
          let at = 0;
          for (const points of op.runs) {
            let whole = true;
            for (let i = 0; i < points; i++, at += 3) {
              const x = xyz[at] - tx, y = xyz[at + 1] - ty, z = xyz[at + 2] - tz, rx = x * cy - z * sy, rz = x * sy + z * cy, depth = -y * sp + rz * cp + far;
              if (flat ? !Number.isFinite(depth) : !(depth >= cut)) { whole = false; continue; }
              const scale = flat ? still : lens / depth;
              corner[i * 2] = hw + rx * scale; corner[i * 2 + 1] = hh - (y * cp + rz * sp) * scale;
            }
            if (!whole) continue;
            ctx.moveTo(corner[0], corner[1]);
            for (let i = 1; i < points; i++) ctx.lineTo(corner[i * 2], corner[i * 2 + 1]);
            ctx.closePath();
          }
          ctx.globalAlpha = op.alpha; ctx.fillStyle = op.color; ctx.fill();
        } else {
          for (let at = 0; at < xyz.length; at += 3) {
            const x = xyz[at] - tx, y = xyz[at + 1] - ty, z = xyz[at + 2] - tz, rx = x * cy - z * sy, rz = x * sy + z * cy, depth = -y * sp + rz * cp + far;
            if (flat ? !Number.isFinite(depth) : !(depth >= cut)) continue;
            const scale = flat ? still : lens / depth, sx = hw + rx * scale, sy2 = hh - (y * cp + rz * sp) * scale;
            ctx.moveTo(sx + op.size, sy2); ctx.arc(sx, sy2, op.size, 0, TAU);
          }
          ctx.globalAlpha = op.alpha; ctx.fillStyle = op.color; ctx.fill();
        }
      }
      ctx.globalAlpha = 1; ctx.setLineDash(NO_DASH);
    }

    /** A space's labels, by the floors' title rules: left-aligned under its point, left out where it meets one of the
        page's overlays or an earlier label, and standing in `placed` before any caption. A name is listed in tileLabels. */
    drawLabels(S, placed, k, px, fit, P) {
      const ctx = this.ctx, look = this.look;
      for (const t of S.labels) {
        const at = P(t.at), name = t.kind === 'name';
        if (!at || at.scale < ZOOMED.title) continue;
        ctx.font = px(name ? 10 : 9) + look.font;
        let text = t.text;
        if (t.end) { const end = P(t.end); text = fit(text, end ? Math.max(24, Math.abs(end.x - at.x) - 8) : 0); }
        const box = { x: at.x - 2, y: at.y + 4, w: ctx.measureText(text).width + 4, h: 12 * k };
        if (placed.some(b => overlap(b, box))) continue;
        ctx.globalAlpha = name ? 1 : .85; ctx.fillStyle = t.color; ctx.fillText(text, box.x + 2, box.y + 9.5 * k);
        placed.push(box);
        if (name) this.tileLabels.push({ text, x: box.x, y: box.y, w: box.w, h: box.h });
      }
    }
  }

  const api = { ViewDraw };
  if (inNode) module.exports = api; else root.MonitorEngineDraw = api;
})(typeof window === 'undefined' ? globalThis : window);
