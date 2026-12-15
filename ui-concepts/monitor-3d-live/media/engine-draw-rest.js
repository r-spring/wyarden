/* Monitor 3D mock-up, the renderer: steps 3 to 6 of a frame, one method for the floors and for a look's space. The
 * calls, the nodes with their state marks, the captions by level of detail, and what is left to do after the frame.
 * The view's own method (ViewDrawRest); engine.js makes it the view's. Steps 1 and 2 are engine-draw.js.
 *
 * Split from engine.js, which puts the renderer together (MonitorEngine).
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const M = inNode ? require('./model.js') : root.MonitorModel;
  const G = inNode ? require('./engine-geometry.js') : root.MonitorEngineGeometry;
  const Nodes = inNode ? require('./engine-nodes.js') : root.MonitorEngineNodes;
  const { TAU, NO_DASH, GLOW_MS, ZOOMED, TITLE_RESTING, FILE_ACTIVITY, arch, overlap, filled, trace, zoomLineWidth, glowStroke } = G;
  const { captionColor, nodeFill, badgeSize, badgeDiscRadius, BADGE_OUT, drawBadge, dotSprites, plinthRadiusOf, contextGauge } = Nodes;

  const CULL_MARGIN = 120;
  const boxInView = (minX, minY, maxX, maxY, w, h, m = CULL_MARGIN) =>
    maxX >= -m && minX <= w + m && maxY >= -m && minY <= h + m;
  const itemInView = (item, w, h, m = CULL_MARGIN) =>
    boxInView(item.minX, item.minY, item.maxX, item.maxY, w, h, m);
  function pointsInView(pts, w, h, m = CULL_MARGIN) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, any = false;
    for (const q of pts) {
      if (!q) continue;
      any = true;
      if (q.x < minX) minX = q.x;
      if (q.x > maxX) maxX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.y > maxY) maxY = q.y;
    }
    return any && boxInView(minX, minY, maxX, maxY, w, h, m);
  }

  /** Choose the plinth ring plane around an agent node, falling back to screen-facing when edge-on. */
  function gaugeBasis(item, camera, middle) {
    const rec = item.rec;
    const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw), cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
    const fbR = [cy, 0, -sy], fbU = [sy * sp, cp, cy * sp], fbF = [sy * cp, -sp, cy * cp];
    if (rec && rec.face) {
      if (rec.face === 'lie') return { center: item.base, right: fbR, forward: fbU, flat: false };
      return { center: middle(item), right: fbR, forward: fbU, flat: true };
    }
    const right = rec && rec.basis ? rec.basis.right : [1, 0, 0];
    const up = rec && rec.basis ? rec.basis.up : [0, 1, 0];
    const forward = rec && rec.basis ? rec.basis.forward : [0, 0, 1];
    const dotView = Math.abs(up[0] * fbF[0] + up[1] * fbF[1] + up[2] * fbF[2]);
    if (dotView < 0.08) return { center: middle(item), right: fbR, forward: fbU, flat: true };
    return { center: item.base, right, forward, flat: false };
  }

  /** Draw a clockwise context-pressure arc from 12 o'clock around the agent plinth / ring. */
  function drawContextGauge(ctx, P, item, gauge, camera, middle, stroke, ratio) {
    const r = (item.mesh.plinthRadius || plinthRadiusOf(item.mesh)) * item.k;
    const basis = gaugeBasis(item, camera, middle);
    const rx = r, ry = basis.flat ? Math.max(12, Math.min(r, item.mesh.height * item.k / 2 + 4.5)) : r;
    const sweep = gauge.sweepRatio * TAU;
    const steps = Math.max(12, Math.round(32 * gauge.sweepRatio));
    ctx.beginPath();
    let pen = false, segments = 0;
    for (let i = 0; i <= steps; i++) {
      const a = i === steps && gauge.sweepRatio >= 1 ? Math.PI / 2 : Math.PI / 2 - sweep * (i / steps);
      const u = Math.cos(a) * rx, v = Math.sin(a) * ry;
      const q = P([
        basis.center[0] + u * basis.right[0] + v * basis.forward[0],
        basis.center[1] + u * basis.right[1] + v * basis.forward[1],
        basis.center[2] + u * basis.right[2] + v * basis.forward[2]
      ]);
      if (!q) { pen = false; continue; }
      if (pen) { ctx.lineTo(q.x, q.y); segments++; }
      else { ctx.moveTo(q.x, q.y); pen = true; }
    }
    if (segments > 0) stroke(gauge.color, gauge.alpha, zoomLineWidth(gauge.width, item.c.scale, ratio, gauge.urgent ? 1.45 : 1.05), NO_DASH);
  }

  /** Draw a concentric 3D docking ring plinth around an MCP server base. */
  function drawMcpPlinth(ctx, P, item, camera, middle, stroke, color, active, lineWidth, ratio) {
    const r = (item.mesh.plinthRadius || plinthRadiusOf(item.mesh)) * item.k * .92;
    const basis = gaugeBasis(item, camera, middle);
    const rx = r, ry = basis.flat ? Math.max(12, Math.min(r, item.mesh.height * item.k / 2 + 4)) : r;
    const drawRing = (scale, alpha, width, dash) => {
      ctx.beginPath();
      let pen = false, segments = 0;
      const steps = 20;
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * TAU, u = Math.cos(a) * rx * scale, v = Math.sin(a) * ry * scale;
        const q = P([
          basis.center[0] + u * basis.right[0] + v * basis.forward[0],
          basis.center[1] + u * basis.right[1] + v * basis.forward[1],
          basis.center[2] + u * basis.right[2] + v * basis.forward[2]
        ]);
        if (!q) { pen = false; continue; }
        if (pen) { ctx.lineTo(q.x, q.y); segments++; }
        else { ctx.moveTo(q.x, q.y); pen = true; }
      }
      if (segments > 0) stroke(color, alpha, width, dash);
    };
    const s = item.c.scale, w = zoomLineWidth((lineWidth || 1) * .8, s, ratio, .9);
    const dashLen = Math.max(1.5, Math.min(4, 4 * s));
    drawRing(1, active ? .82 : .42, w, active ? NO_DASH : [dashLen, dashLen]);
    if (active && s >= .3) drawRing(.74, .55, zoomLineWidth(w * .8, s, ratio, .8), NO_DASH);
  }

  /** Draw four angular 3D corner bracket pads around a tool node base. */
  function drawToolBrackets(ctx, P, item, camera, middle, stroke, color, active, lineWidth, ratio) {
    const s = (item.mesh.plinthRadius || plinthRadiusOf(item.mesh)) * item.k * .72;
    const arm = s * .38;
    const basis = gaugeBasis(item, camera, middle);
    const sy = basis.flat ? Math.max(10, Math.min(s, item.mesh.height * item.k / 2 + 3)) : s;
    const army = sy * .38;
    const pt = (u, v) => P([
      basis.center[0] + u * basis.right[0] + v * basis.forward[0],
      basis.center[1] + u * basis.right[1] + v * basis.forward[1],
      basis.center[2] + u * basis.right[2] + v * basis.forward[2]
    ]);
    ctx.beginPath();
    let segments = 0;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const corner = pt(sx * s, sz * sy), a = pt(sx * (s - arm), sz * sy), b = pt(sx * s, sz * (sy - army));
        if (corner && a) { ctx.moveTo(a.x, a.y); ctx.lineTo(corner.x, corner.y); segments++; }
        if (corner && b) { ctx.moveTo(corner.x, corner.y); ctx.lineTo(b.x, b.y); segments++; }
      }
    }
    if (segments > 0) stroke(color, active ? .82 : .42, zoomLineWidth((lineWidth || 1) * .8, item.c.scale, ratio, .9), NO_DASH);
  }

  /** Draw viewfinder corner brackets around the double-clicked inspected 3D asset. */
  function drawInspectReticle(ctx, item, stroke, color, ratio) {
    const pad = 7, arm = Math.max(8, Math.min(16, (item.maxX - item.minX) * .3));
    const x0 = item.minX - pad, x1 = item.maxX + pad, y0 = item.minY - pad, y1 = item.maxY + pad;
    ctx.beginPath();
    ctx.moveTo(x0, y0 + arm); ctx.lineTo(x0, y0); ctx.lineTo(x0 + arm, y0);
    ctx.moveTo(x1 - arm, y0); ctx.lineTo(x1, y0); ctx.lineTo(x1, y0 + arm);
    ctx.moveTo(x0, y1 - arm); ctx.lineTo(x0, y1); ctx.lineTo(x0 + arm, y1);
    ctx.moveTo(x1 - arm, y1); ctx.lineTo(x1, y1); ctx.lineTo(x1, y1 - arm);
    stroke(color, .92, zoomLineWidth(1.8, item.c.scale, ratio, 1.4), NO_DASH);
  }

  class ViewDrawRest {
    /**
     * Steps 3 to 6 of a frame, for the floors (draw, S null) and for a space (drawSpace, S its kept build): calls,
     * nodes, captions and what is left to do. What differs between the two comes in `f`: the projection P, the nodes
     * on screen (vis), where a call meets a node (middle, portAt), the scale captions are read at (reference), the
     * nodes read first (near) and the side a caption tries first (third). The "space: n" marks are where S is used.
     */
    drawRest(reasons, S, f) {
      let ctx = this.ctx;          // the canvas, or with motion on the under layer until step 4 and the over layer from there
      const w = this.width, h = this.height, ratio = this.ratio, model = this.model, look = this.look, pal = look.palette;
      const { started, P, vis, offscreen, placed, k, px, middle, portAt } = f;
      const seg = (a, b) => { if (a && b) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); } };
      const stroke = (color, alpha, width, dash) => { ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash || NO_DASH); ctx.stroke(); };

      /* 3. Calls: a link exists only while its call is open. Clash arcs join two agents' copies of a file both wrote. */
      const busy = new Set(), now = started;
      this.frameNow = now;
      for (const link of model.takeClosed()) this.afterglow.push({ link, until: now + GLOW_MS });
      this.afterglow = this.afterglow.filter(g => g.until > now);
      let links = 0;
      this.drawnLinks = []; this.drawnArcs = [];
      const drawLink = (link, faded) => {
        const a = vis.get(model.visibleId(link.from)), b = vis.get(model.visibleId(link.to));
        if (!a || !b || a === b) return;
        const color = pal.cls[link.kind === 'touch' ? 'resource' : link.kind];
        const dash = faded ? [2, 6] : link.kind === 'touch' ? (link.op === 'read' ? [5, 4] : link.op === 'search' ? [1, 4] : link.op === 'unknown' ? [7, 3, 1, 3] : NO_DASH) : NO_DASH;
        const width = faded ? 1 : link.kind === 'touch' ? 1.5 : 1.9, linkScale = (a.c.scale + b.c.scale) / 2;
        const pulse = faded ? undefined : this.pulses.get(link.id), moving = pulse !== undefined && now - pulse < GLOW_MS;
        const route = S ? S.routeFor(link, a.rec, b.rec) : null;                              /* space: 6 */
        if (!faded) { links++; busy.add(a.n.id); busy.add(b.n.id); this.drawnLinks.push(link.id); }
        let mid = null, end, before, along = null;      // along(ms): where the pulse stands that long after it set out
        if (!route) {
          // The default: today's line, from the ends' middles; an MCP call arches to its port's tip.
          const curved = link.kind === 'mcp';
          if (!curved && !boxInView(Math.min(a.c.x, b.c.x), Math.min(a.c.y, b.c.y), Math.max(a.c.x, b.c.x), Math.max(a.c.y, b.c.y), w, h)) return;
          const from = middle(a);
          let to = middle(b);
          if (curved && b.n.cls === 'mcp') { const port = portAt(b, link.port); if (port) to = port[1]; }
          const steps = curved ? 14 : 1, lift = curved ? 46 : 0;
          const pts = [P(from)];
          for (let i = 1; i <= steps; i++) pts.push(P(curved ? arch(from, to, i / steps, lift) : to));
          if (!pointsInView(pts, w, h)) return;
          ctx.beginPath();
          for (let i = 1; i <= steps; i++) seg(pts[i - 1], pts[i]);
          const half = Math.ceil(steps / 2);
          mid = pts[half - 1] && pts[half] ? { x: (pts[half - 1].x + pts[half].x) / 2, y: (pts[half - 1].y + pts[half].y) / 2 } : null;
          stroke(color, faded ? .55 : .95, zoomLineWidth(width, linkScale, ratio, faded ? .85 : 1.1), dash);
          end = pts[steps]; before = pts[steps - 1];
          if (moving) along = ms => P(curved ? arch(from, to, ms / GLOW_MS, lift) : from.map((value, i) => value + (to[i] - value) * ms / GLOW_MS));
        } else {
          // The space's route: one path along its points. The marks stand at its middle; the pulse travels its length.
          const points = route.points, count = points.length, on = points.map(P), half = Math.ceil((count - 1) / 2);
          if (!pointsInView(on, w, h)) return;
          ctx.beginPath();
          for (let i = 1; i < count; i++) seg(on[i - 1], on[i]);
          if (on[half - 1] && on[half]) mid = { x: (on[half - 1].x + on[half].x) / 2, y: (on[half - 1].y + on[half].y) / 2 };
          stroke(color, faded ? .55 : .95, zoomLineWidth(width * route.weight, linkScale, ratio, faded ? .85 : Math.min(2, route.weight)), dash);
          end = on[count - 1]; before = on[count - 2];
          if (moving) {
            const far = (p, q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
            let whole = 0;
            for (let i = 1; i < count; i++) whole += far(points[i - 1], points[i]);
            along = ms => {
              let left = whole * ms / GLOW_MS, at = points[count - 1];
              for (let i = 1; i < count; i++) {
                const step = far(points[i - 1], points[i]);
                if (left <= step) { const t = step > 0 ? left / step : 0; at = points[i - 1].map((value, j) => value + (points[i][j] - value) * t); break; }
                left -= step;
              }
              return P(at);
            };
          }
        }
        if (!faded && link.kind === 'touch' && link.op === 'write' && end && before) {          // a write points at what it wrote
          const ang = Math.atan2(end.y - before.y, end.x - before.x), back = Math.min(14, Math.hypot(end.x - before.x, end.y - before.y) * .4);
          const head = Math.max(3.5, Math.min(7, 2.5 + linkScale * 6));
          const tip = { x: end.x - Math.cos(ang) * back, y: end.y - Math.sin(ang) * back };
          ctx.setLineDash(NO_DASH); ctx.fillStyle = color; ctx.globalAlpha = 1; ctx.beginPath();
          ctx.moveTo(tip.x, tip.y); ctx.lineTo(tip.x - Math.cos(ang - .5) * head, tip.y - Math.sin(ang - .5) * head); ctx.lineTo(tip.x - Math.cos(ang + .5) * head, tip.y - Math.sin(ang + .5) * head); ctx.closePath(); ctx.fill();
        }
        if (mid && faded && link.ok === false) drawBadge(ctx, 'cross', mid.x, mid.y, 4, pal.state.failed, pal.bg);
        if (mid && !faded && link.unclear) drawBadge(ctx, 'diamond', mid.x, mid.y, 4, pal.state.unclear, pal.bg);
        if (!faded && along) {
          // With motion's layers the dot is drawn between them, after this frame (draw); else here, over its call.
          const d = { at: along, pulse, color }; if (this.dots) this.dots.push(d); else this.paintDot(ctx, d, now);
        }
      };
      for (const [key, arc] of model.arcs) {
        const a = vis.get(model.visibleId(arc.a)), b = vis.get(model.visibleId(arc.b));
        if (!a || !b || a === b) continue;
        const id = arc.id !== undefined ? arc.id : key, route = S ? S.routeFor({ kind: 'clash', id, a: arc.a, b: arc.b }, a.rec, b.rec) : null;   /* space: 7 */
        this.drawnArcs.push(id);
        let on, weight = 1;
        if (!route) {
          const from = middle(a), to = middle(b);
          on = [P(from)];
          for (let i = 1; i <= 14; i++) on.push(P(arch(from, to, i / 14, 58)));
        } else {
          on = route.points.map(P);
          weight = route.weight;
        }
        if (!pointsInView(on, w, h)) continue;
        const arcScale = (a.c.scale + b.c.scale) / 2;
        ctx.beginPath();
        for (let i = 1; i < on.length; i++) seg(on[i - 1], on[i]);
        stroke(pal.clash, .8, zoomLineWidth(1.2 * weight, arcScale, ratio, .95), [6, 4]);
        const mid = route ? on[Math.floor((on.length - 1) / 2)] : on[7];
        if (mid) {
          const cr = Math.max(3.6, Math.min(5.5, 2.4 + arcScale * 5)), fontPx = Math.max(6.5, Math.round(cr * 1.65 * 2) / 2);
          ctx.setLineDash(NO_DASH); ctx.globalAlpha = 1; ctx.fillStyle = pal.bg; ctx.strokeStyle = pal.clash; ctx.lineWidth = zoomLineWidth(1.2, arcScale, ratio, .95);
          ctx.beginPath(); ctx.arc(mid.x, mid.y, cr, 0, TAU); ctx.fill(); ctx.stroke();
          ctx.fillStyle = pal.clash; ctx.font = 'bold ' + fontPx + 'px ' + look.font; ctx.textAlign = 'center'; ctx.fillText('!', mid.x, mid.y + cr * .58);
        }
      }
      if (this.motion) {
        for (const link of model.links.values()) if (!this.seenLinks.has(link.id)) { this.seenLinks.add(link.id); this.pulses.set(link.id, now); }
        for (const id of this.seenLinks) if (!model.links.has(id)) { this.seenLinks.delete(id); this.pulses.delete(id); }
      }
      for (const g of this.afterglow) drawLink(g.link, true);
      for (const link of model.links.values()) drawLink(link, false);

      /* 4. Nodes, far to near. The mesh and its colour come from the class; the state adds a mark beside it. */
      if (this.overCtx) {
        // Motion's over layer from here on, in the state the under layer has now, so it draws what the canvas would.
        const below = ctx;
        ctx = this.overCtx;
        ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
        for (const key of ['globalAlpha', 'fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'font', 'textAlign', 'textBaseline']) ctx[key] = below[key];
        ctx.setLineDash(below.getLineDash());
      }
      const order = f.order || [...vis.values()].sort((a, b) => b.c.depth - a.c.depth);
      if (this.quietDots?.palette !== pal || this.quietDots?.ratio !== this.ratio) this.quietDots = dotSprites(pal, this.ratio);
      const quietDots = this.quietDots;
      this.hit = [];
      for (const item of order) {
        const n = item.n, v = item.v;
        this.hit.push({ id: n.id, hull: item.hull, x: item.c.x, y: item.c.y, depth: item.c.depth, base: item.base, minX: item.minX, maxX: item.maxX, minY: item.minY, maxY: item.maxY, scale: item.c.scale });
        const cullMargin = (n.cls === 'agent' || n.cls === 'mcp' || n.cls === 'tool')
          ? Math.max(CULL_MARGIN, (item.mesh.plinthRadius || 32) * item.k * item.c.scale + 16) : CULL_MARGIN;
        if (!itemInView(item, w, h, cullMargin)) continue;
        const chosen = n.id === this.selected, hovered = n.id === this.hover, inspected = n.id === this.inspected, lit = !!S && S.lit.has(n.id);   /* space: 8 */
        const s = item.c.scale;
        if (n.cls === 'mcp') drawMcpPlinth(ctx, P, item, this.camera, middle, stroke, v.color, n.open > 0 || chosen || hovered || inspected, look.lineWidth, ratio);
        else if (n.cls === 'tool' && s > .24) drawToolBrackets(ctx, P, item, this.camera, middle, stroke, v.color, n.open > 0 || chosen || hovered || inspected, look.lineWidth, ratio);
        if (v.elevate > 0 && item.foot) {
          const fPt = P(item.foot), bPt = P(item.base);
          if (fPt && bPt) {
            ctx.beginPath(); seg(fPt, bPt);
            stroke(v.folderColor || v.color, .62, zoomLineWidth(1.1, s, ratio, .9), NO_DASH);
          }
        }
        const bold = chosen || hovered || lit || inspected || v.activity === 'edit';
        const opacity = Math.min(1, pal.fill * (bold ? 2 : 1));
        const faces = filled(item.mesh, item.pts, item.hull);
        if (faces.length && (pal.solid || opacity)) {
          trace(ctx, faces);
          const composite = nodeFill(pal, v.color, bold);
          if (composite) { ctx.globalAlpha = composite.alpha; ctx.fillStyle = composite.color; ctx.fill(); }
          else {
            if (pal.solid) { ctx.globalAlpha = pal.solid; ctx.fillStyle = pal.bg; ctx.fill(); }
            if (opacity) { ctx.globalAlpha = opacity; ctx.fillStyle = v.color; ctx.fill(); }
          }
        }
        if (chosen || hovered) {
          if (item.mesh.faces || (!pal.solid && !opacity)) trace(ctx, [item.hull]);
          const hoverDash = Math.max(1.5, Math.min(3, 3 * s));
          stroke(pal.ink, chosen ? 1 : .6, chosen ? zoomLineWidth(2.4, s, ratio, 1.8) : zoomLineWidth(1.4, s, ratio, 1.1), chosen ? NO_DASH : [hoverDash, hoverDash]);
        }
        const boxPx = Math.max(item.maxX - item.minX, item.maxY - item.minY);
        const simple = !chosen && !hovered && !inspected && !item.mesh.faces && ((n.file && boxPx * ratio < 10) || (item.mesh.lines.length >= 24 && boxPx * ratio < 11));
        if (simple) {
          // Interior edges merge when the shape spans fewer than ~10 physical pixels. Keep the outer outline until zoom or focus brings the detail back.
          if (!pal.solid && !opacity) trace(ctx, [item.hull]);
        } else {
          ctx.beginPath();
          for (const [a, b] of item.mesh.lines) seg(item.pts[a], item.pts[b]);
        }
        // The edges: the class's colour, or the look's one outline colour (palette.outline) over a fill in the class's colour.
        const dashUnit = Math.max(1.8, Math.min(4, 4 * s));
        const dash = v.outline === 'dashed' ? [dashUnit, dashUnit] : NO_DASH, edge = pal.outline || v.color;
        const focusEdge = chosen || lit || inspected;
        const edgeW = zoomLineWidth(look.lineWidth * (focusEdge ? 1.5 : 1), s, ratio, focusEdge ? 1.35 : 1);
        const glow = look.glow ? glowStroke(edgeW, s) : null;
        if (glow) stroke(v.color, glow.alpha, glow.width, dash);
        stroke(edge, 1, edgeW, dash);
        if (n.cls === 'resource' && v.folderColor && s > .24) {
          // Folder identity accent: crisp horizontal base bar + subtle left spine stripe at closer zoom.
          const barW = zoomLineWidth(2.2, s, ratio, 1.25), barY = item.maxY + Math.max(.8, Math.min(1.6, 2.5 * s));
          ctx.beginPath(); ctx.moveTo(item.minX + 1, barY); ctx.lineTo(item.maxX - 1, barY);
          stroke(v.folderColor, .88, barW, NO_DASH);
          if (s > .45 && item.maxY - item.minY >= 12) {
            ctx.beginPath(); ctx.moveTo(item.minX - 2, item.minY + 3); ctx.lineTo(item.minX - 2, item.maxY - 2);
            stroke(v.folderColor, .82, zoomLineWidth(1.8, s, ratio, 1.1), NO_DASH);
          }
          // Collapsed folder drawer containing edited files gets an amber top-lip accent so edits stand out.
          if (n.drawer && n.writes > 0 && !n.drawerOpen) {
            ctx.beginPath(); ctx.moveTo(item.minX + 2, item.minY - 2); ctx.lineTo(item.maxX - 2, item.minY - 2);
            stroke(FILE_ACTIVITY.edit.color, .95, zoomLineWidth(2, s, ratio, 1.2), NO_DASH);
          }
        }
        if (n.cls === 'mcp') {                              // the server's tools are ports on its rim
          for (const [name, port] of n.ports) {
            const at = portAt(item, name);
            if (!at) break;
            const a = P(at[0]), b = P(at[1]);
            if (!a || !b) continue;
            const portW = zoomLineWidth(look.lineWidth, b.scale, ratio);
            ctx.beginPath(); seg(a, b); stroke(edge, 1, portW);
            ctx.beginPath(); ctx.arc(b.x, b.y, Math.max(1, 2.8 * b.scale + .45), 0, TAU);
            ctx.globalAlpha = 1; ctx.fillStyle = port.open ? v.color : pal.bg; ctx.fill(); stroke(edge, 1, portW);
          }
        }
        if (n.cls === 'resource' && s > .22) {   // read: hollow ring left; search: dot centre; edit: solid diamond right
          const ms = Math.min(1, s / .72);
          const y = item.maxY + (v.folderColor ? Math.max(2.6, 6.5 * ms) : Math.max(2, 4.5 * ms)), r = Math.max(1, 2.5 * ms), dx = Math.max(2.5, 5.5 * ms);
          const isFile = n.kind === 'file';
          ctx.setLineDash(NO_DASH); ctx.globalAlpha = 1; ctx.lineWidth = zoomLineWidth(1.1, s, ratio, .9);
          if (n.reads) {
            ctx.strokeStyle = isFile ? FILE_ACTIVITY.read.color : v.color;
            ctx.beginPath(); ctx.arc(item.c.x - dx, y, r, 0, TAU); ctx.stroke();
          }
          if (n.searches) {
            ctx.fillStyle = isFile ? FILE_ACTIVITY.search.color : v.color;
            ctx.beginPath(); ctx.arc(item.c.x, y, Math.max(.8, 1.7 * ms), 0, TAU); ctx.fill();
          }
          if (n.writes) {
            const wx = item.c.x + dx, dr = r + Math.max(.2, .4 * ms);
            ctx.fillStyle = isFile ? FILE_ACTIVITY.edit.color : v.color;
            ctx.beginPath();
            ctx.moveTo(wx, y - dr); ctx.lineTo(wx + dr, y); ctx.lineTo(wx, y + dr); ctx.lineTo(wx - dr, y);
            ctx.closePath(); ctx.fill();
          }
        }
        if (inspected) drawInspectReticle(ctx, item, stroke, pal.ink, ratio);
        const gauge = contextGauge(n, pal, look.lineWidth);
        if (gauge) drawContextGauge(ctx, P, item, gauge, this.camera, middle, stroke, ratio);
        if (v.badge && n.status === 'failed' && (n.cls === 'tool' || n.cls === 'mcp')) {
          // A failed tool or server has its cross in its middle (owner, 2026-11-29), a little smaller than a mark beside.
          drawBadge(ctx, v.badge, (item.minX + item.maxX) / 2, (item.minY + item.maxY) / 2, badgeSize(s) * .8, pal.state.failed, pal.bg);
        } else if (v.badge) {
          // The mark stands clear of the shape, up and to the right. On the shape's corner its backdrop hid half of a small node.
          const bs = badgeSize(s), out = badgeDiscRadius(v.badge, bs) * BADGE_OUT;
          const x = item.maxX + out, y = item.minY - out, color = pal.state[n.status];
          if (v.badge !== 'dot' || !quietDots?.draw(ctx, x, y, bs, color)) drawBadge(ctx, v.badge, x, y, bs, color, pal.bg);
        }
      }

      /* 5. Captions by level of detail. They are placed in priority order, and one that would cover
            another (or one of the page's overlays) is left out: pointing at the shape shows it. */
      const reference = f.reference, cap = reference < .45 ? 18 : reference < 1 ? 34 : 64, wanted = [];
      for (const item of vis.values()) {
        if (!itemInView(item, w, h)) continue;
        const n = item.n, s = item.c.scale, rank = M.STATES[n.status].rank;
        let priority = -1;
        if (n.id === this.selected) priority = 0;
        else if (n.id === this.hover) priority = 1;
        else if (n.cls === 'agent') priority = 2 + rank / 10;
        else if (s < ZOOMED.names) priority = -1;                       // zoomed out: the sessions' headers alone
        else if (n.cls === 'stack') priority = 3;
        else if (n.status === 'needs' || n.status === 'failed') priority = 4;
        else if (busy.has(n.id)) priority = 5;
        else if (n.drawer) priority = 5.5;
        else if (n.cls === 'mcp') priority = 6;
        else if (f.near(n)) priority = 6.5;                                                      /* space: 9 */
        else priority = 7 + rank / 10;
        if (priority >= 0) wanted.push({ item, priority });
      }
      wanted.sort((a, b) => a.priority - b.priority || a.item.c.depth - b.item.c.depth || (a.item.n.id < b.item.n.id ? -1 : 1));
      this.labels = [];
      let resting = 0, skipped = 0;
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      for (const { item, priority } of wanted) {
        const n = item.n, focus = priority < 2, s = item.c.scale;
        if (!focus && resting >= cap) { skipped++; continue; }
        // Each line: its text, its font and its colour. The first names the node; the last gives its state.
        const lines = [{ text: this.captionOf(n, focus), font: (focus ? 'bold ' : '') + px(focus ? 11 : 10) + look.font, color: focus ? pal.ink : captionColor(pal, item.v.color) }];
        // The title of an agent's tab, under its model, as written: its start once zoomed in, more of it while pointed at.
        // Before the model is known the title is the header already.
        const pointed = n.id === this.hover;
        const title = n.cls !== 'agent' || !this.headerOf(n) ? '' : pointed ? this.titleOf(n) : s >= ZOOMED.title ? this.titleOf(n, TITLE_RESTING) : '';
        if (title) lines.push({ text: title, font: px(10) + look.font, color: n.id === this.hover ? pal.ink : pal.caption, title: true });
        if (n.cls !== 'stack' && (pointed || s >= (n.cls === 'agent' ? ZOOMED.detail : ZOOMED.nameDetail))) lines.push({ text: look.caption(this.detailOf(n)), font: px(9) + look.font, color: pal.muted });
        // And, still only while pointed at, the call it is making or the last one it made.
        const doing = n.id === this.hover ? this.doingOf(n) : '';
        if (doing) lines.push({ text: look.caption(doing), font: px(9) + look.font, color: pal.muted });
        const widths = lines.map(line => { ctx.font = line.font; return ctx.measureText(line.text).width; });
        const bw = Math.max(...widths) + 8, bh = lines.length * 12 * k + 3, marks = n.cls === 'resource' ? 9 : 3;
        // Four places to try, the side that f.third gives first (0 left, 2 right): a full cell, or a space's `side`, can be read.
        const at = (x, y) => ({ x, y, w: bw, h: bh, id: n.id });
        // A state mark takes room up and to the right of its shape (see where it is drawn): a caption there starts beyond it.
        const mark = item.v.badge ? badgeDiscRadius(item.v.badge, badgeSize(s)) * (1 + BADGE_OUT) : 0;
        const below = at(item.c.x - bw / 2, item.maxY + marks), above = at(item.c.x - bw / 2, item.minY - bh - (mark ? mark + 2 : 4));
        const right = at(item.maxX + (mark ? mark + 3 : 5), item.c.y - bh / 2), left = at(item.minX - bw - 5, item.c.y - bh / 2);
        const third = f.third(item), tries = third === 0 ? [left, below, above, right] : third === 2 ? [right, below, above, left] : [below, above, right, left];   /* space: 10 */
        const blocked = b => b.x < 0 || b.x + b.w > w || b.y < 0 || b.y + b.h > h || placed.some(other => overlap(other, b));
        let box = tries.find(b => !blocked(b));
        if (!box && n.cls === 'agent') {
          const secondRow = at(below.x, below.y + bh + 3);
          if (!blocked(secondRow)) box = secondRow;
        }
        if (!box) {
          if (!focus || placed.some(other => other.id && overlap(other, below))) { skipped++; continue; }
          box = below;                                     // the selected or pointed-at node is always named
        }
        box.lines = lines.map(line => line.text); box.title = title;
        placed.push(box); this.labels.push(box);
        if (!focus) resting++;
        // A caption is see-through: no plate behind it, so it never hides the shapes it lies over. A thin outline
        // in the background's colour, around the letters only, keeps it readable where a line runs through it.
        if (pal.captionBack > 0) { ctx.globalAlpha = pal.captionBack; ctx.fillStyle = pal.bg; ctx.fillRect(box.x, box.y, box.w, box.h); }
        lines.forEach((line, i) => {
          const x = box.x + bw / 2, y = box.y + (11 + i * 12) * k;
          ctx.font = line.font;
          if (pal.captionHalo > 0) { ctx.globalAlpha = pal.captionHalo; ctx.strokeStyle = pal.bg; ctx.lineWidth = 3; ctx.setLineDash(NO_DASH); ctx.strokeText(line.text, x, y); }
          ctx.globalAlpha = 1; ctx.fillStyle = line.color; ctx.fillText(line.text, x, y);
        });
      }
      ctx.globalAlpha = 1; ctx.setLineDash(NO_DASH);

      /* 6. What is left to do after this frame: one more frame when an ended call's trace runs out,
            and frames in a row only while a pulse is travelling (motion is off unless the owner turns it on). */
      this.armGlow();
      if (this.motion) {
        let moving = false;
        for (const [id, at] of this.pulses) { if (now - at < GLOW_MS) moving = true; else this.pulses.delete(id); }
        if (moving) this.redraw.request('motion');
      }
      if (S) this.spaceInfo.routeErrors = S.routeErrors;          // a route is asked when its line is first drawn, so its mistakes are known here
      this.stats = { frames: this.redraw.frames, ms: this.redraw.now() - started, nodes: vis.size, links, labels: this.labels.length, skipped, offscreen };
      if (this.onFrame && !this.overCtx) this.onFrame(this.stats, reasons || new Set());
    }
  }

  const api = { CULL_MARGIN, ViewDrawRest };
  if (inNode) module.exports = api; else root.MonitorEngineDrawRest = api;
})(typeof window === 'undefined' ? globalThis : window);
