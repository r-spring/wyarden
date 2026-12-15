/* Monitor 3D mock-up, the renderer: picking and the owner's input. The node under the pointer, and the pointer, wheel,
 * pinch and key handling on the canvas. The view's own methods (ViewInput); engine.js makes them the view's.
 *
 * The pointer, wheel and pinch handling in `bind` is adapted from the Entridir repository (GPL v3), as engine.js says.
 * Split from engine.js, which puts the renderer together (MonitorEngine).
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const G = inNode ? require('./engine-geometry.js') : root.MonitorEngineGeometry;
  const { MIN_HIT, inHull } = G;

  class ViewInput {
    /* ----- picking: the node whose outline holds the pointer; ties go to the nearest centre, then the nearest in depth ----- */
    pick(x, y) {
      let best = null;
      for (const h of this.hit) {
        const d = Math.hypot(h.x - x, h.y - y);
        if (d > MIN_HIT && !inHull(h.hull, x, y)) continue;
        if (!best || d < best.d - .5 || (Math.abs(d - best.d) <= .5 && h.depth < best.depth)) best = { id: h.id, d, depth: h.depth };
      }
      return best ? best.id : null;
    }

    bind() {
      if (this._inputAbort) this._inputAbort.abort();
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      this._inputAbort = ac;
      const opt = ac ? { signal: ac.signal } : undefined;
      const wheelOpt = ac ? { passive: false, signal: ac.signal } : { passive: false };
      const canvas = this.canvas, pointers = new Map();
      let drag = null, pinch = null;
      const local = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
      canvas.addEventListener('contextmenu', e => e.preventDefault(), opt);
      canvas.addEventListener('auxclick', e => { if (e.button === 1) e.preventDefault(); }, opt);
      canvas.addEventListener('pointerdown', e => {
        if (e.button > 2) return;
        try { canvas.setPointerCapture(e.pointerId); } catch {}
        pointers.set(e.pointerId, [e.clientX, e.clientY]);
        const alternate = e.altKey || e.button === 1;
        if (alternate) e.preventDefault();
        if (pointers.size === 1) {
          drag = {
            id: e.pointerId, x: e.clientX, y: e.clientY, total: 0, pan: e.shiftKey || e.button === 2,
            free: e.pointerType === 'mouse' || e.button === 2 || alternate,
            select: e.button === 0 && !e.altKey && !e.shiftKey
          };
        } else {
          if (drag) { drag.select = false; drag.total = 99; }
          if (pointers.size === 2) { const p = [...pointers.values()]; pinch = Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]); }
          else pinch = null;
        }
      }, opt);
      canvas.addEventListener('pointermove', e => {
        if (pointers.has(e.pointerId)) pointers.set(e.pointerId, [e.clientX, e.clientY]);
        if (pointers.size === 2) {
          const p = [...pointers.values()], d = Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]);
          if (pinch && d > 0) this.zoom(pinch / d);
          pinch = d; if (drag) { drag.total = 99; drag.select = false; }
          return;
        }
        if (drag && pointers.size === 1 && drag.id === e.pointerId) {
          const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
          drag.total += Math.abs(dx) + Math.abs(dy); drag.x = e.clientX; drag.y = e.clientY;
          if (drag.total >= 4) {
            canvas.classList.add('dragging');
            if (drag.free) { if (drag.pan) this.freePan(dx, dy); else this.freeOrbit(dx * .006, dy * .005); }
            else this.dragBy(dx, dy, drag.pan);
          }
          return;
        }
        if (pointers.size) return;
        const at = local(e), id = this.pick(at[0], at[1]) || '';
        if (id !== this.hover) { this.hover = id; canvas.classList.toggle('pointing', !!id); this.redraw.request('input'); if (this.onHover) this.onHover(id); }
      }, opt);
      const dropPointer = (e, allowSelect) => {
        if (!pointers.delete(e.pointerId)) return;
        if (allowSelect && drag && drag.id === e.pointerId && drag.total < 4 && drag.select && !pointers.size) {
          const at = local(e); if (this.onSelect) this.onSelect(this.pick(at[0], at[1]) || '');
        }
        if (!pointers.size) { drag = null; pinch = null; canvas.classList.remove('dragging'); }
        else if (pointers.size === 1) {
          const [id, p] = [...pointers.entries()][0];
          drag = { id, x: p[0], y: p[1], total: 99, pan: false, free: false, select: false };
          pinch = null;
        } else {
          const p = [...pointers.values()];
          pinch = pointers.size === 2 ? Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) : null;
        }
      };
      canvas.addEventListener('pointerup', e => dropPointer(e, true), opt);
      canvas.addEventListener('pointercancel', e => dropPointer(e, false), opt);
      canvas.addEventListener('lostpointercapture', e => dropPointer(e, false), opt);
      canvas.addEventListener('pointerleave', () => { if (this.hover) { this.hover = ''; canvas.classList.remove('pointing'); this.redraw.request('input'); if (this.onHover) this.onHover(''); } }, opt);
      canvas.addEventListener('wheel', e => {
        e.preventDefault();
        if (!e.deltaY) return;
        const factor = Math.exp(Math.max(-100, Math.min(100, e.deltaY)) * .002);
        if (e.altKey) this.freeZoom(factor);
        else this.zoomAt(factor, ...local(e));
      }, wheelOpt);
      canvas.addEventListener('keydown', e => {
        if (this.onKey && this.onKey(e)) { e.preventDefault(); return; }
        if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
          const fly = { w: [0, 0, 1], s: [0, 0, -1], a: [-1, 0, 0], d: [1, 0, 0], q: [0, -1, 0], e: [0, 1, 0] }[e.key.toLowerCase()];      // Caps Lock too
          if (fly) { e.preventDefault(); this.freeFly(fly[0], fly[1], fly[2]); return; }
        }
        if (e.altKey && !e.ctrlKey && !e.metaKey) {
          const side = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
          const climb = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
          if (side || climb) { e.preventDefault(); this.freeOrbit(side * .1, climb * .08); return; }
        }
        const keys = {
          ArrowLeft: () => this.keyStep('ArrowLeft'), ArrowRight: () => this.keyStep('ArrowRight'), ArrowUp: () => this.keyStep('ArrowUp'), ArrowDown: () => this.keyStep('ArrowDown'),
          '+': () => this.keyStep('+'), '=': () => this.keyStep('='), '-': () => this.keyStep('-'), f: () => this.frame(this.isolated == null ? undefined : [this.isolated]), r: () => this.resetCamera()
        };
        const key = e.shiftKey || !e.key.startsWith('Arrow') ? (e.key.length === 1 ? e.key.toLowerCase() : e.key) : '';
        if (keys[key] && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); keys[key](); }
      }, opt);
    }
    destroy() {
      if (this._inputAbort) { this._inputAbort.abort(); this._inputAbort = null; }
    }
  }

  const api = { ViewInput };
  if (inNode) module.exports = api; else root.MonitorEngineInput = api;
})(typeof window === 'undefined' ? globalThis : window);
