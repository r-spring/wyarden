/* Wyarden 3D monitor: the page. It joins the host's feed, the model and the view,
 * and fills the workspace chips, the inspector, the legend and the screen reader status.
 *
 * Started from ui-concepts/monitor-3d/app.js. Changed (docs/monitor-3d/05-working-mockup.md 8.2):
 *   - the source is host-feed.js, not the simulator: a snapshot replaces the model, an event is
 *     applied to it, a drop removes one session; the simulated-feed buttons are gone;
 *   - the workspace chips and status announcements reflect what the host reports;
 *   - a double-click or Ctrl+Enter on a file or an address asks the host to open it, and on a session
 *     or one of its subagents asks the host to show that session's terminal or chat panel (only to show
 *     it: nothing is started or changed); a click tells the host what was selected, and on the agent of
 *     a Claude Code, Codex, Grok Build, Antigravity or Gemini CLI session also asks the host for that session's
 *     thinking; a click changes nothing, and gives the inspector's whole readout at once;
 *   - the camera, the look and each look's theme, the pressed view buttons and the selection survive a
 *     reload through the webview's state, because VS Code destroys a hidden tab's page;
 *   - a look is drawn in a theme (themes.js): the look's three themes, every other theme, and the owner's own from
 *     the setting wyardenMonitor.themes, which the host sends; "Edit colours" in the settings has a picker for each
 *     colour of the theme shown, and the host keeps a chosen colour in that setting;
 *   - a selected session's thinking, which this window's host reads from its transcript or record, is
 *     shown under the inspector as text, and is never saved, posted back or said aloud;
 *   - every message, command, call, thought and edit in the side panel carries its time, and what is
 *     happening now says "Running now". The gear in the top right corner opens the settings, which choose how a
 *     time is written; the host keeps them in the owner's settings (wyardenMonitor.timestamps.*). The same
 *     panel has the colour pickers of the theme shown, and "All settings…", which asks the host to open the
 *     editor's settings at this extension.
 *
 * Nothing here edits information: the chips choose what is shown, the other buttons change how it
 * is shown, and a click or a key selects. The page's own panels are
 * redrawn from a frame caused by data, so they change at most ten times a second and not at all when
 * nothing happens. The one timer is the side panel's clock: once a second, and only while a time on
 * the panel says how long ago or how long something has run. It changes text, never the scene.
 *
 * The page is in five files. This one starts it and joins the rest; four parts, loaded before it, each hold one of its
 * sections: page-find.js (the find box), page-inspector.js (the side panel: the inspector, its times and the
 * thinking), page-settings.js (the gear) and page-chips.js (the workspace chips). A part is one function, which this
 * file calls where its section stood, so the page starts in the same order as when it was one file.
 */
(function () {
  'use strict';
  const L = window.MonitorLayout, M = window.MonitorModel, E = window.MonitorEngine, N = window.MonitorNav, LOOKS = window.MonitorLooks, H = window.MonitorHostFeed;
  const K = window.MonitorLookRegistry;      // looks.js: the list of looks, what a look may set on the page, the switchers
  const T = window.MonitorThemes;            // themes.js: the colours a look is drawn in
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }
  /** A look this page has, by its own name: "toString" or "__proto__" is found on every object, and is not a look. */
  const isLook = name => typeof name === 'string' && Object.prototype.hasOwnProperty.call(LOOKS, name);

  const api = window.acquireVsCodeApi();
  const saved = readSaved(api.getState());
  const state = {
    look: saved.look || 'nexus',
    themes: saved.themes,                                               // the owner's theme for each look, by look id
    kind: saved.kind || 'dark',                                         // the editor's light or dark, from the host: picks a look's theme until the owner does
    own: null, problems: [],                                            // the owner's setting wyardenMonitor.themes, and what was left out of it
    selected: '', expanded: '', owner: '', memo: {}, attention: '',
    scope: null, snapshots: 0,                                          // the scope the scene shows, from the last snapshot
    workspaces: null, hub: null, pending: '', pendingTimer: null,
    chipsSignature: '', announced: '',
    filters: saved.filters, pinned: saved.pinned,
    openDrawers: new Set(), groupDrawers: true
  };
  let lastOpenedDrawer = { key: '', at: 0 };
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let times = N.timeSettings(null);           // how a time is written: the owner's settings, from the host (wyardenMonitor.timestamps.*)

  let model = M.create();
  let shownModel = model;
  let shownChanged = false;
  let isolatedKey = '';                      // the session key of the isolated column (setIsolated), so Isolate follows the session
  const feed = H.create(api);
  const ELSEWHERE = 'elsewhere';           // lib/contract.js ELSEWHERE: the scope of the sessions that work in a folder no window has open
  const canvas = $('scene'), chips = $('chips');
  const SHIPPED = T.shipped(LOOKS);
  let themes = SHIPPED;                      // the shipped themes with the owner's laid over them
  /** The id of the theme the look `id` is drawn in now. A look registered after the page loaded (the tests' own) brings its theme then. */
  const themeOf = id => {
    if (!SHIPPED.has(id) && !LOOKS[id].stub) { SHIPPED.set(id, T.fromLook(LOOKS[id])); themes = T.withOwn(SHIPPED, state.own).themes; }
    return T.chosen(LOOKS[id], themes, state.themes[id], state.kind);
  };
  /** The look `id` in its theme, with the page's variables read: what the view draws and the panels show. */
  const dressed = id => { const theme = themeOf(id); return T.apply(LOOKS[id], themes.get(theme), K.reader(document)); };      // themeOf first: it may add a theme
  let applied = dressed(state.look);
  const view = new E.View(canvas, { model: shownModel, look: applied, onSelect: id => select(id, 'scene'), onFrame, onKey });
  const filterModel = window.MonitorPageChips.filterModel;
  const groupFileDrawers = window.MonitorPageChips.groupFileDrawers;
  const normalizeFilters = window.MonitorPageChips.normalizeFilters;
  const normalizePinned = window.MonitorPageChips.normalizePinned;
  const isFiltered = () => window.MonitorPageChips.activeFilterCount(state.filters) > 0;
  function buildShownModel(source = model) {
    const filtered = filterModel(source, state.filters, state.pinned);
    const next = state.groupDrawers ? groupFileDrawers(filtered, state.openDrawers) : filtered;
    if (next !== source) {
      next.takeClosed = () => source.takeClosed().filter(link => (!link.session || next.sessions.has(link.session)) && next.nodes.has(link.from) && next.nodes.has(link.to));
    }
    return next;
  }
  function toggleDrawer(drawerKey, opts = {}) {
    if (typeof drawerKey !== 'string' || !drawerKey) return false;
    const isOpen = state.openDrawers.has(drawerKey);
    const want = typeof opts.force === 'boolean' ? opts.force : !isOpen;
    if (want === isOpen) return isOpen;
    if (want) {
      // Accordion per session column: keep at most one expanded folder shelf per column unless multi is requested.
      if (!opts.multi) {
        const prefix = drawerKey.slice(0, drawerKey.indexOf('|') + 1);
        for (const k of [...state.openDrawers]) if (prefix && k.startsWith(prefix)) state.openDrawers.delete(k);
      }
      state.openDrawers.add(drawerKey);
      lastOpenedDrawer = { key: drawerKey, at: Date.now() };
    } else {
      state.openDrawers.delete(drawerKey);
    }
    syncShownModel();
    view.redraw.request('input');
    renderInspector();
    refreshFind();
    return want;
  }
  function setDrawerGrouping(on) {
    const want = !!on;
    if (state.groupDrawers === want) return;
    state.groupDrawers = want;
    syncShownModel();
    keepSelection(false);
    view.redraw.request('input');
    countLegend(); renderInspector(); refreshFind();
  }
  function applyFilterView() {
    const iso = view.isolated, back = view.savedCamera;
    const insp = view.inspected, inspBack = view.inspectSavedCamera;
    const wasFollowing = view.isolated == null && cameraKey() === framed.key;
    shownModel = buildShownModel();
    view.setModel(shownModel);
    const col = iso != null && isolatedKey ? shownModel.columns.indexOf(isolatedKey) : -1;
    if (col >= 0) { view.isolated = col; view.savedCamera = back; if (col !== iso) view.frame([col]); }
    else if (iso != null && back) { view.camera = back; view.savedCamera = null; }
    const inspNode = insp ? shownModel.nodes.get(insp) : null;
    if (inspNode && !inspNode.folded && isAssetSurfaceOpen()) {
      view.setInspected(insp);
      view.inspectSavedCamera = inspBack;
    } else if (insp && inspBack) {
      view.inspectSavedCamera = inspBack;
      closeAssetSurface({ zoomOut: true, instant: reducedMotion });
    }
    if (wasFollowing && !view.inspected) frameAll(false);
    $('isolate').setAttribute('aria-pressed', String(view.isolated != null));
    keepSelection(false);
    const sel = shownModel.nodes.get(state.selected);
    $('isolate').disabled = view.isolated == null && !(sel && sel.col !== L.DOCK);
    countLegend(); renderEmpty(); renderStatus(); renderFilters(); refreshFind();
    save();
  }
  function setFilters(patch) {
    const next = normalizeFilters(Object.assign({}, state.filters, patch));
    if (JSON.stringify(next) === JSON.stringify(state.filters)) return;
    state.filters = next;
    applyFilterView();
  }
  function resetFilters() {
    setFilters({ status: 'all', providers: [], collapseSubagents: false });
  }
  function togglePin(key) {
    if (typeof key !== 'string' || !key) return;
    const list = normalizePinned(state.pinned);
    const idx = list.indexOf(key);
    if (idx >= 0) list.splice(idx, 1); else list.push(key);
    state.pinned = list;
    applyFilterView();
    const s = model.sessions.get(key), a = s ? model.nodes.get(s.agentId) : null;
    if (a) $('live').textContent = (idx >= 0 ? 'Unpinned ' : 'Pinned ') + N.agentName(a) + '.';
  }
  /* What the page's parts share (page-find.js, page-inspector.js, page-settings.js, page-chips.js). Each part is called
     once below, where its section stood, and what it gives back is added to P. A value this file sets again later (the
     model, the look applied, the themes, the timestamp settings) is read through P each time, so no part keeps an old one. */
  const P = { $, el, plural, setText, state, feed, view, canvas, chips, SHIPPED, ELSEWHERE, select, inspect, act, toggleDrawer, reducedMotion, setIsolated, collectorStep, refreshLook, editThemeFile,
    togglePin, setFilters, resetFilters, isFiltered,
    get rawModel() { return model; },
    get model() { return shownModel; }, get applied() { return applied; },
    get times() { return times; }, set times(value) { times = value; },
    get themes() { return themes; }, set themes(value) { themes = value; } };

  /* ---------- the one way in: the host's records ---------- */

  let pendingProjection = false;
  feed.onSnapshot = (text, scope, record) => {
    let next;
    try { next = M.load(text); } catch (error) { model.counts.rejected++; view.dataChanged(); return; }
    const first = state.snapshots === 0, changed = scope !== state.scope;
    const iso = view.isolated, back = view.savedCamera;
    const insp = changed ? '' : view.inspected, inspBack = changed ? null : view.inspectSavedCamera;
    if (changed && isAssetSurfaceOpen()) closeAssetSurface({ zoomOut: false });
    // The "needs you" memory is kept: a reconnect's snapshot must not announce every agent that was already waiting.
    model = next; state.scope = scope; state.snapshots++; state.memo = {};
    pendingProjection = false;   // the snapshot supersedes earlier records in this message
    shownModel = buildShownModel();
    view.setModel(shownModel);
    // A snapshot of the scope already shown keeps the camera, and the isolated session while it stands (by its key:
    // the hub's column numbers need not be the ones this page had after a Tidy).
    const col = iso != null && isolatedKey ? shownModel.columns.indexOf(isolatedKey) : -1;
    if (!changed && col >= 0) { view.isolated = col; view.savedCamera = back; if (col !== iso) view.frame([col]); }
    else if (iso != null && back) { view.camera = back; view.savedCamera = null; }
    const inspNode = insp ? shownModel.nodes.get(insp) : null;
    if (!changed && inspNode && !inspNode.folded && isAssetSurfaceOpen()) {
      view.setInspected(insp);
      view.inspectSavedCamera = inspBack;
    } else if (!changed && insp && inspBack) {
      view.inspectSavedCamera = inspBack;
      closeAssetSurface({ zoomOut: true, instant: reducedMotion });
    }
    if (first && restoreView()) { /* the camera came back from the saved state */ }
    else if (first || changed) frameAll(true);
    else if (!view.inspected) followNew();
    $('isolate').setAttribute('aria-pressed', String(view.isolated != null));
    if (state.pending && state.pending === scope) clearPending();
    keepSelection(true);
    countLegend(); renderEmpty(); renderChips(); renderStatus(); renderFilters(); refreshFind();
    save();
  };
  function syncShownModel() {
    const prev = shownModel;
    shownModel = buildShownModel();
    if (shownModel !== prev) {
      view.model = shownModel;
      view.spaceKept = null;
      view.spaceGeometry = null;
      shownChanged = true;
    }
  }
  feed.subscribe((event, scope) => {
    if (!state.snapshots || scope !== state.scope) return;        // an event belongs to the model of its scope
    try { model.apply(event); } catch (error) { model.counts.rejected++; }
    pendingProjection = true;
  });
  feed.onDrop = (key, why, scope) => {
    if (!state.snapshots || scope !== state.scope) return;
    model.drop(key);
    pendingProjection = true;
  };
  // No frame or user input can interleave with these synchronous records.
  // Preserve all model transitions, but lay out drawers and fit the camera once.
  feed.onRecordsEnd = () => {
    if (!pendingProjection) return;
    pendingProjection = false;
    syncShownModel();
    keepIsolated();
    followNew();
    view.dataChanged();
  };

  /* ---------- keeping every session in view ----------
   * Data never moves a node, and never moves a camera the owner has moved. But while the camera still stands exactly
   * where the page itself last framed it, a NEW column is framed in: a session that starts must not start off screen.
   * A column that leaves changes nothing, so what stays on screen stays where it was. */
  let framed = { key: '', cols: [] };
  function cameraKey() { const c = view.camera; return [c.yaw, c.pitch, c.distance, c.target[0], c.target[1], c.target[2]].concat(c.lens === undefined ? [] : [c.lens]).map(v => v.toFixed(2)).join(' '); }
  /** Frame the columns in use; an empty scene is framed as if its first column stood, so the first session lands in view. */
  function frameAll(reset) {
    const cols = shownModel.columnsInUse(), wanted = cols.length ? cols : [0];
    if (reset) view.resetCamera(wanted); else view.frame(wanted);
    framed = { key: cameraKey(), cols, slots: extraSlots() };
  }
  function extraSlots() {
    let count = 0;
    for (const cell of shownModel.cells.values()) count += cell.slots.length - L.SLOTS;
    return count;
  }
  function followNew() {
    const cols = shownModel.columnsInUse(), fresh = cols.some(col => !framed.cols.includes(col)) || (shownModel.structure && extraSlots() > (framed.slots || 0));
    if (!fresh) { framed.cols = framed.cols.filter(col => cols.includes(col)); return; }
    if (view.isolated != null || cameraKey() !== framed.key) return;        // the camera is the owner's now
    frameAll(false);
  }
  feed.onWorkspaces = message => { state.workspaces = message; renderChips(); renderStatus(); renderEmpty(); };
  feed.onHub = message => {
    const selected = shownModel.nodes.get(state.selected);
    const told = () => { const c = collectorState(selected?.kind); return (c?.state || '') + (c?.silent ? ' silent' : ''); };
    const last = told();
    state.hub = message;
    renderEnvBadge();
    renderStatus();
    if (selected?.cls === 'agent' && told() !== last) renderInspector();
  };
  // The host says this when the page loads and when the editor's theme changes: light or dark. Until the owner picks a
  // theme for a look, it picks among that look's three; a theme that reads the editor's colours reads them again.
  feed.onKind = kind => { state.kind = kind; save(); refreshLook(); };
  // The owner's setting wyardenMonitor.themes, when the page loads and each time it changes.
  feed.onThemes = setting => {
    const own = T.withOwn(SHIPPED, setting);
    themes = own.themes; state.own = setting; state.problems = own.problems;
    themeSwitcher.rebuild(); refreshLook();
  };

  /* ---------- selection ---------- */

  function select(id, from, opts = {}) {
    let n = id ? shownModel.nodes.get(id) : null;
    const before = state.selected;
    // Selecting a file tucked inside a collapsed folder drawer automatically expands its drawer so the file appears in 3D.
    if (n && n.folded && n.drawerKey && (from === 'scene' || from === 'keys')) {
      toggleDrawer(n.drawerKey, { force: true });
      n = shownModel.nodes.get(id);
    }
    // Single-clicking a folder drawer toggles its 3D shelf open/closed (skipping rapid click 2 of a double-click).
    if (n && n.drawer && from === 'scene' && !opts.noToggle) {
      const justOpened = lastOpenedDrawer.key === n.drawerKey && (Date.now() - lastOpenedDrawer.at) < 450;
      if (!n.drawerOpen) {
        toggleDrawer(n.drawerKey, { force: true });
        n = shownModel.nodes.get(id);
      } else if (!justOpened) {
        toggleDrawer(n.drawerKey, { force: false });
        n = shownModel.nodes.get(id);
      }
    }
    state.selected = n ? id : '';
    if (isAssetSurfaceOpen() && state.selected !== view.inspected) {
      if (from === 'scene' && !state.selected) closeAssetSurface({ zoomOut: true, instant: reducedMotion });
      else closeAssetSurface({ zoomOut: false, keepSaved: from === 'scene' });
    }
    // A click in the scene gives the whole readout at once.
    if (state.selected !== before) state.expanded = from === 'scene' ? state.selected : '';
    state.owner = n ? (n.owner || '') : '';
    view.setSelected(state.selected);
    // The owner's own selection may move the view, as the look's space says
    // (LOOKS.md, `select`). One that comes from data never does: data never moves the camera.
    if (state.selected !== before && (from === 'scene' || from === 'keys')) view.focus(state.selected);
    renderInspector();
    updatePinSelected();
    $('isolate').disabled = view.isolated == null && !(n && n.col !== L.DOCK);
    if (from === 'scene' || from === 'keys') $('live').textContent = n ? 'Selected. ' + N.line(n, shownModel) : 'Nothing selected.';
    // The owner's own selection is told to the host; synthetic folder drawers stay local to the view.
    if (n && !n.drawer && state.selected !== before && (from === 'scene' || from === 'keys')) feed.post({ type: 'select', target: { class: n.cls, id: n.id } });
    if (state.selected !== before) save();
    followThinking(from);
  }
  /** The selection is kept by id. A selected node that folds becomes its drawer or stack; one that leaves becomes its agent.
      After a snapshot (`fresh`), a node that is gone clears the selection. */
  function keepSelection(fresh) {
    const wanted = state.selected || (fresh && state.snapshots === 1 ? saved.selected : '');
    if (!wanted) { if (fresh) select('', 'model'); return; }
    const n = shownModel.nodes.get(wanted);
    if (n && !n.folded) { if (wanted !== state.selected || fresh) select(wanted, 'model'); return; }
    if (fresh && !n) { select('', 'model'); return; }
    const next = n ? (n.drawerId || shownModel.stackId(n.col, n.floor)) : shownModel.nodes.has('a:' + state.owner) ? 'a:' + state.owner : '';
    select(next, 'model');
  }
  /** A double-click or Ctrl+Enter: a file, folder or URL is opened, a session (or a subagent's
      session) is shown. nav.js decides which. */
  function act(id) {
    const a = N.act(shownModel.nodes.get(id), shownModel);
    if (!a) return false;
    feed.post({ type: 'act', action: a.action, target: { class: a.class, id: a.id } });
    return true;
  }
  function inspect(id, from) {
    const node = shownModel.nodes.get(id);
    if (!node) return;
    select(id, from, { noToggle: true });
    state.expanded = id;
    renderInspector();
    $('inspector').scrollIntoView({ block: 'nearest' });
    if (node.cls === 'agent' || node.cls === 'subagent') {
      if (isAssetSurfaceOpen()) closeAssetSurface({ zoomOut: false });
      act(id);
      return;
    }
    const fresh = shownModel.nodes.get(id) || node;
    view.zoomToNode(id, { instant: reducedMotion });
    openAssetSurface(id);
    $('live').textContent = 'Inspecting ' + N.line(fresh, shownModel) + '. Press Escape to zoom back out.';
  }
  function onKey(e) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) { if (state.selected) act(state.selected); return true; }
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) && e.shiftKey) return false;        // Shift and an arrow turn the camera
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) {
      // A space whose sessions lie one above another exchanges the two pairs (walk: 'swap'): Up and Down then walk
      // across the sessions, Left and Right through one session's classes. nav.js walks by address, as ever.
      const space = E.spaceOf(view.look), swap = space && space.walk === 'swap' && view.spaceInfo.id === space.id;
      // While a column is isolated the keys walk that column and the dock alone: a hidden node is never selected.
      const iso = view.isolated, shown = iso == null ? shownModel : Object.assign(Object.create(shownModel), {
        columns: shownModel.columns.map((key, col) => (col === iso ? key : null)), columnsInUse: () => (shownModel.columns[iso] != null ? [iso] : [])
      });
      select(N.move(shown, state.selected, swap && WALK_SWAP[e.key] || e.key, state.memo), 'keys');
      return true;
    }
    if (e.key.toLowerCase() === 'i' && state.selected) { inspect(state.selected, 'keys'); return true; }
    if (e.key === 'Escape') {
      if (isAssetSurfaceOpen()) { closeAssetSurface({ zoomOut: true, instant: reducedMotion }); return true; }
      if (view.isolated != null) setIsolated(false); else select('', 'keys');
      return true;
    }
    if (e.key === 'Enter') { setIsolated(view.isolated == null); return true; }
    // F and R hand the camera back to the page, as Frame all does, so new sessions are framed in again.
    // Either case: with Caps Lock on the key is "F" or "R".
    if (e.key.toLowerCase() === 'f') { if (view.isolated == null) frameAll(false); else view.frame([view.isolated]); return true; }
    if (e.key.toLowerCase() === 'r') { if (view.isolated == null) frameAll(true); else view.resetCamera([view.isolated]); return true; }
    return false;
  }
  canvas.addEventListener('dblclick', e => {
    const r = canvas.getBoundingClientRect(), id = view.pick(e.clientX - r.left, e.clientY - r.top);
    if (id) inspect(id, 'scene');
    else if (isAssetSurfaceOpen()) closeAssetSurface({ zoomOut: true, instant: reducedMotion });
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented || !isAssetSurfaceOpen()) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
    if (document.querySelector('#find:not([hidden]), .settings-panel:not([hidden]), .look-panel:not([hidden]), .filter-panel:not([hidden])')) return;
    e.preventDefault();
    closeAssetSurface({ zoomOut: true, instant: reducedMotion });
    canvas.focus();
  });

  /* ---------- find a node by name: Ctrl+F, or / outside a text box (page-find.js) ---------- */

  const { refreshFind } = Object.assign(P, window.MonitorPageFind(P));

  /* ---------- the side panel: the inspector, its times and the selected session's thinking (page-inspector.js) ---------- */

  const { renderInspector, followThinking, buildThinking, icon, badge, backed, toolName, openAssetSurface, closeAssetSurface, positionAssetSurface, isAssetSurfaceOpen } = Object.assign(P, window.MonitorPageInspector(P));

  /* ---------- the settings: the gear in the top right corner, after Motion (page-settings.js) ---------- */

  const { openSettings, openColours, showColours, settingsPanel, coloursBox } = Object.assign(P, window.MonitorPageSettings(P));

  /* ---------- the legend: shape, colour and name ---------- */

  const countOf = {};
  function sample(draw) {
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3);
    const c = el('canvas'); c.width = Math.round(34 * dpr); c.height = Math.round(14 * dpr); c.style.width = '34px'; c.style.height = '14px'; c.setAttribute('aria-hidden', 'true');
    const ctx = c.getContext('2d'); ctx.scale(dpr, dpr); ctx.lineCap = 'round'; draw(ctx);
    return backed(c);
  }
  function buildLegend() {
    const look = applied, pal = look.palette, body = $('legend-body');
    const item = (mark, name, key) => { const row = el('div', 'legend-item'), text = el('span', '', name); if (key) { countOf[key] = el('i', '', ''); text.append(' ', countOf[key]); } row.append(mark, text); return row; };
    const line = (color, dash, extra) => sample(ctx => { ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1.6; ctx.setLineDash(dash); ctx.beginPath(); ctx.moveTo(2, 7); ctx.lineTo(32, 7); ctx.stroke(); ctx.setLineDash([]); if (extra) extra(ctx); });
    // An agent's and a subagent's colour is its provider's, so their shapes are shown here in a neutral colour,
    // and the providers get a group of their own. A look with no provider colours still draws a legend.
    // A look that gives no provider a colour of its own (palette.provider is absent) shows the two in their class's colour,
    // and has no group of providers.
    const byProvider = !!pal.provider, neutral = pal.muted || pal.caption, agentColor = byProvider ? neutral : pal.cls.agent;
    const classes = el('div', 'legend-grid'), agentMark = icon('agent', agentColor, 22);
    agentMark.dataset.color = agentColor;         // the colour each swatch was drawn in, for the tests
    classes.append(
      item(agentMark, 'Agent', 'agent'), item(icon('subagent', byProvider ? neutral : pal.cls.subagent, 22), 'Subagent', 'subagent'),
      item(icon('tool', pal.cls.tool, 22), 'Tool', 'tool'), item(icon('mcp', pal.cls.mcp, 22), 'MCP server', 'mcp'),
      item(icon('resource.file', pal.cls.resource, 22), 'Files', 'file'), item(icon('resource.url', pal.cls.resource, 22), 'URLs', 'url'),
      item(icon('resource.context', pal.cls.resource, 22), 'Context', 'context'), item(icon('stack', neutral, 22), '+N idle, folded'));
    const providers = el('div', 'legend-grid');
    for (const kind of byProvider ? Object.keys(E.PROVIDERS || {}) : []) {
      const color = pal.provider && Object.prototype.hasOwnProperty.call(pal.provider, kind) ? pal.provider[kind] : pal.cls.agent;
      const mark = icon('agent', color, 22);
      mark.dataset.color = color;
      providers.append(item(mark, E.PROVIDERS[kind], 'provider:' + kind));
    }
    const tools = el('div', 'legend-grid');
    for (const [kind, k] of Object.entries(E.TOOL_KINDS)) tools.append(item(icon('tool.' + kind, k.color, 22), k.name));
    tools.append(item(icon('tool', pal.cls.tool, 22), 'Any other tool'));
    const files = el('div', 'legend-grid');
    for (const [act, a] of Object.entries(E.FILE_ACTIVITY || {})) files.append(item(icon('file.code', a.color, 22), a.name));
    for (const [type, f] of Object.entries(E.FILE_TYPES || {})) files.append(item(icon('file.' + type, neutral, 22), f.name));
    files.append(item(icon('file.drawer', neutral, 22), 'Folder drawer (click to expand)'));
    const states = el('div', 'legend-grid');
    for (const key of Object.keys(M.STATES)) if (M.STATES[key].shape) states.append(item(badge(key, 18), M.STATES[key].name));
    const calls = el('div', 'legend-grid legend-wide');
    calls.append(
      item(line(pal.cls.tool, []), 'Tool call, while it is open'),
      item(line(pal.cls.mcp, [], ctx => { ctx.beginPath(); ctx.arc(31, 7, 2.5, 0, 7); ctx.fill(); }), 'MCP call, to the tool’s port on the server'),
      item(line(pal.cls.resource, [5, 4], ctx => { ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(4, 7, 2.6, 0, 7); ctx.fillStyle = K.swatchBack(look) || pal.panel; ctx.fill(); ctx.stroke(); }), 'Read (dashed); a ring marks a resource that was read'),
      item(line(pal.cls.resource, [], ctx => { ctx.beginPath(); ctx.moveTo(33, 7); ctx.lineTo(26, 3.5); ctx.lineTo(26, 10.5); ctx.closePath(); ctx.fill(); ctx.beginPath(); ctx.moveTo(4, 4); ctx.lineTo(7, 7); ctx.lineTo(4, 10); ctx.lineTo(1, 7); ctx.closePath(); ctx.fill(); }), 'Write (solid, with a head); a diamond marks a file that was edited'),
      item(line(pal.cls.resource, [1, 4]), 'Search (dotted)'),
      item(line(pal.cls.tool, [2, 6]), 'A call that has just ended; a cross if it failed'),
      item(line(pal.clash, [6, 4], ctx => { ctx.font = 'bold 9px sans-serif'; ctx.fillText('!', 15, 6); }), 'Two agents wrote the same file'));
    body.replaceChildren(el('h3', '', 'Classes (files, URLs and context are resources)'), classes,
      ...(byProvider ? [el('h3', '', 'Providers (the colour of an agent and its subagents)'), providers] : []),
      el('h3', '', 'Tools (a shape and a colour for each kind of call)'), tools,
      el('h3', '', 'Files (shape by type, colour by activity, stripe by folder)'), files,
      el('h3', '', 'States (a mark beside the shape; a failed tool has its cross inside)'), states, el('h3', '', 'Calls'), calls,
      el('p', 'hint', 'Newest files stand in the front row; older files collapse into folder drawers (click to fan out). Double-click any resource to zoom in and inspect its diff or command on the asset (Esc zooms back out). A resource grows with the number of times it was touched.'));
    countLegend();
  }
  function countLegend() {
    const counts = Object.assign(shownModel.classCounts(), { file: 0, url: 0, context: 0 });
    for (const kind of Object.keys(E.PROVIDERS || {})) counts['provider:' + kind] = 0;
    for (const n of shownModel.nodes.values()) {
      if (n.drawer) continue;
      if (n.cls === 'resource') counts[n.kind]++;
      else if (n.cls === 'agent' && ('provider:' + view.providerOf(n)) in counts) counts['provider:' + view.providerOf(n)]++;
    }
    for (const key of Object.keys(countOf)) countOf[key].textContent = '(' + (counts[key] || 0) + ')';
  }

  /* ---------- workspace chips: a filter on what is shown, chosen by the hub's next snapshot (page-chips.js) ---------- */

  const { renderChips, clearPending, workspaceList, renderEnvBadge, renderFilters, updatePinSelected } = Object.assign(P, window.MonitorPageChips(P));

  /* ---------- the status line and the empty scene: text only, from the host's messages ---------- */

  const COMMAND = '“Wyarden 3D Monitor: Set Up Collectors…”';
  const RESTART = { codex: 'Restart Codex and open /hooks to review Wyarden.', grok: 'Restart Grok Build.', antigravity: 'Restart Antigravity.',
    gemini: 'Restart Gemini CLI. It runs hooks only in folders it trusts.' };
  const collectorState = provider => state.hub?.collectors?.[provider];
  function collectorStep(provider) {
    const c = collectorState(provider);
    if (c?.state === 'awaiting-approval') return 'Awaiting hook approval. In Codex, open /hooks and review the Wyarden commands.';
    if (c?.state === 'approval-unknown') return 'Hook approval could not be read. ' + RESTART[provider];
    if (c?.state === 'inactive') return 'Hooks are inactive. ' + RESTART[provider];
    if (c?.state === 'runtime-unavailable') return 'Install Node.js and reopen the editor before setting up this collector.';
    if (c?.state === 'bridge-unavailable') return 'The local collector command is unavailable. Run ' + COMMAND + '.';
    if (c?.state === 'installed' && c.silent) return 'The collector is set up, but nothing has arrived from it while sessions worked. Restart a session started before setup; otherwise open Status.';
    if (c?.state === 'installed') return 'Live calls appear on the next hook event. ' + RESTART[provider];
    if (c?.state === 'unreadable' || c?.state === 'unavailable') return 'Collector status unavailable. Open Status for details.';
    if (c?.folders === 0) return 'Start the provider once, then run ' + COMMAND + '.';
    return 'Run ' + COMMAND + '. ' + RESTART[provider];
  }
  function hubSentence() {
    const h = state.hub;
    if (!h) return 'Hub: starting…';
    if (h.state === 'up') return h.role === 'hub' ? 'Hub: running in this window.' : 'Hub: connected.';
    if (h.state === 'blocked') return 'Hub: another program holds its port.';
    if (h.state === 'stopped') return 'Hub: stopped.';
    return 'Hub: starting…';
  }
  function collectorSentence() {
    const c = state.hub && state.hub.collectors && state.hub.collectors.claude;
    if (!c || typeof c !== 'object') return '';
    const folders = Number(c.folders) || 0, installed = Number(c.installed) || 0;
    const install = ' To install: run ' + COMMAND + ' from the Command Palette.';
    if (!folders) return 'Claude Code collector: no Claude Code account folder was found.';
    if (c.state === 'installed' && c.silent) return 'Claude Code collector: installed, but nothing has arrived from it while sessions worked. Restart a session started before setup; otherwise open Status.';
    if (c.state === 'installed') return 'Claude Code collector: installed in ' + installed + ' of ' + plural(folders, 'account folder', 'account folders') + ' (exact calls).';
    if (c.state === 'partly') return 'Claude Code collector: installed in ' + installed + ' of ' + plural(folders, 'account folder', 'account folders') + ' (exact calls there; derived elsewhere).' + install;
    return 'Claude Code collector: not installed. Calls are read from transcripts (derived).' + install;
  }
  function nativeCollectorSentences() {
    return Object.keys(RESTART).flatMap(provider => {
      const c = collectorState(provider);
      if (!c) return [];
      const label = toolName(provider) + ' collector: ';
      if (c.state === 'installed' && c.silent) return [label + 'installed, but nothing has arrived from it while sessions worked.'];
      if (c.state === 'installed') return [label + 'installed.'];
      if (c.state === 'awaiting-approval') return [label + 'awaiting hook approval in /hooks.'];
      if (c.state === 'approval-unknown') return [label + 'approval unknown. Check /hooks.'];
      if (c.state === 'inactive') return [label + 'inactive. ' + RESTART[provider]];
      if (c.state === 'partly') return [label + 'partially configured.'];
      if (c.state === 'runtime-unavailable') return [label + 'command runtime unavailable.'];
      if (c.state === 'bridge-unavailable') return [label + 'local command unavailable.'];
      if (c.state === 'unreadable' || c.state === 'unavailable') return [label + 'status unavailable.'];
      return [label + (c.folders ? 'setup needed.' : 'no profile found.')];
    });
  }
  function renderStatus() {
    const parts = [hubSentence()];
    if (state.snapshots) {
      parts.push(isFiltered() && shownModel.sessions.size !== model.sessions.size
        ? 'Showing ' + shownModel.sessions.size + ' of ' + plural(model.sessions.size, 'session', 'sessions') + '.'
        : 'Showing ' + plural(shownModel.sessions.size, 'session', 'sessions') + '.');
    }
    // Only a hub before 0.6.9 hides a session: a window is reloaded one at a time, so the hub can be the older one.
    const hidden = state.workspaces ? Number(state.workspaces.hidden) || 0 : 0;
    if (hidden > 0) parts.push(hidden === 1 ? '1 more is live in a folder that is open in no window.' : hidden + ' more are live in folders that are open in no window.');
    const collector = collectorSentence();
    const collectors = [collector, ...nativeCollectorSentences()].filter(Boolean);
    parts.push(...collectors);
    setText($('status'), parts.join(' '));
    // Said aloud only when the hub or the collector changes, never for a count.
    const spoken = [hubSentence(), ...collectors].join(' ');
    if (spoken !== state.announced) { state.announced = spoken; setText($('status-live'), spoken); }
  }
  function scopeName(key) {
    const w = workspaceList().find(x => x.key === key);
    return w ? w.name : 'this workspace';
  }
  function renderEmpty() {
    const box = $('empty');
    let text = '';
    if (!state.snapshots) text = 'Waiting for the hub…';
    else if (!model.sessions.size && !model.overflow.size) text = state.scope === 'all' ? 'No live agent session.'
      : state.scope === ELSEWHERE ? 'No live agent session in a folder that no window has open.' : 'No live agent session in ' + scopeName(state.scope) + '.';
    else if (!shownModel.sessions.size && isFiltered()) text = 'No sessions match the active filters.';
    setText(box, text);
    box.hidden = !text;
    // With no session anywhere, the demo is one click away (not inside the demo itself).
    $('demo-offer').hidden = !(state.snapshots && state.scope === 'all' && !model.sessions.size && !model.overflow.size) || document.documentElement.dataset.demo === 'on' || document.documentElement.dataset.replay === 'on';
  }
  $('demo-offer').addEventListener('click', () => feed.post({ type: 'demo' }));

  /* ---------- once per frame ---------- */

  function onFrame(stats, reasons) {
    if (reasons.has('data')) syncPanels();
    if (isAssetSurfaceOpen()) positionAssetSurface();
    if (!view.cameraAnim && (reasons.has('input') || reasons.has('size'))) save();        // the camera moves only by input
  }
  /** Bring the inspector, the legend and the status announcements up to date. */
  function syncPanels() {
    const changes = model.takeChanges();
    const layoutChanged = shownChanged;
    shownChanged = false;
    keepSelection(false);
    const waiting = [];
    for (const session of model.sessions.values()) {
      const agent = model.nodes.get(session.agentId);
      if (agent?.status === 'needs') waiting.push(agent);
    }
    waiting.sort((a, b) => a.since - b.since);
    const attention = waiting.map(n => n.id).join(' ');
    if (changes.structure || layoutChanged || attention !== state.attention) { countLegend(); renderEmpty(); renderStatus(); renderFilters(); refreshFind(); }
    if (attention !== state.attention) {
      const before = state.attention.split(' '), fresh = waiting.filter(n => !before.includes(n.id));
      if (fresh.length) $('live').textContent = fresh.map(n => N.agentName(n) + (typeof n.title === 'string' && n.title.trim() ? ', “' + n.title.trim() + '”,' : '') + ' needs you' + (n.wait ? ': ' + n.wait.why : '')).join('. ') + '.';
      state.attention = attention;
    }
    if (state.selected && (changes.ids.has(state.selected) || ((state.expanded || shownModel.nodes.get(state.selected)?.cls === 'resource') && changes.ids.size))) renderInspector();
  }

  /* ---------- the view buttons: how the scene is shown, never the information ---------- */

  /* The words of the two view buttons and of the scene's help. A look's space may give its own (LOOKS.md, `words`);
     the floors' are the page's own markup, read here once, so they cannot drift from a second copy. */
  const WALK_SWAP = { ArrowUp: 'ArrowLeft', ArrowDown: 'ArrowRight', ArrowLeft: 'ArrowUp', ArrowRight: 'ArrowDown' };
  const FLOORS_WORDS = { isolate: $('isolate').textContent, separate: $('spread').textContent, help: $('scene-help').textContent };
  function applyWords(words) {
    const said = (value, most) => typeof value === 'string' && value.length >= 1 && value.length <= most;
    for (const [key, id] of [['isolate', 'isolate'], ['separate', 'spread']]) {
      const word = words && words[key], button = $(id);
      button.textContent = word && said(word.label, E.WORDS.label) ? word.label : FLOORS_WORDS[key];
      if (word && said(word.label, E.WORDS.label) && said(word.title, E.WORDS.title)) button.title = word.title; else button.removeAttribute('title');
    }
    const mouseHelp = ' Left-drag rotates the scene. Scroll the mouse wheel to zoom in or out. Right-drag or Shift-drag pans horizontally and vertically. W, A, S, D, Q and E move through the scene.';
    $('scene-help').textContent = (words && said(words.help, E.WORDS.help) ? words.help : FLOORS_WORDS.help) + mouseHelp;
    keepClear();        // a longer name makes the overlay wider, and no ResizeObserver sees that
  }
  function press(selector, test) { for (const b of document.querySelectorAll(selector)) b.setAttribute('aria-pressed', String(test(b))); }
  /** Show the look state.look in its theme. `look` is that, already worked out (refreshLook), or absent. */
  function applyLook(look = dressed(state.look)) {
    applied = look;
    const pal = look.palette, root = document.documentElement.style;
    for (const [name, value] of [['--bg', pal.bg], ['--panel', pal.panel], ['--line', pal.line], ['--ink', pal.ink], ['--text', pal.caption], ['--muted', pal.muted], ['--accent', pal.accent], ['--needs', pal.state.needs], ['--font', look.font]]) root.setProperty(name, value);
    K.applyPage(look, root);                // the look's lettering and panel variables; those it does not set are cleared
    document.documentElement.style.colorScheme = look.theme;
    document.documentElement.dataset.look = state.look;
    document.documentElement.dataset.theme = look.themeId;
    // A theme may dress the page too (themes.js, `chrome`): its stylesheet is keyed on data-chrome, and draws its frame in
    // the theme's decor colours. Every other theme leaves neither the attribute nor the variables.
    if (look.chrome) document.documentElement.dataset.chrome = look.chrome; else delete document.documentElement.dataset.chrome;
    for (let i = 0; i < 8; i++) { if (look.chrome) root.setProperty('--decor-' + i, E.decor(pal, i)); else root.removeProperty('--decor-' + i); }
    press('button[data-look]', b => b.dataset.look === state.look);      // buttons only: <html> carries data-look too
    switcher.show(state.look);
    themeSwitcher.rebuild(); themeSwitcher.show(look.themeId);
    state.lookSignature = K.signature(look);
    const changed = view.setLook(look); buildLegend(); renderInspector();
    // The space's own words, when the look is drawn through its space; a look without one, or one whose space was refused, has the floors'.
    const space = E.spaceOf(look);
    applyWords(space && view.spaced() !== null ? space.words : null);
    if (changed) newSpace();
  }
  /** The look that was just applied arranges the scene otherwise than the one before (its space is another, LOOKS.md):
      the view has released Isolate and switched Separate off, and the camera goes to the new space's starting view.
      Not at start and not on a theme refresh (the look is the same one), nor between two looks of one space. */
  function newSpace() {
    if (isAssetSurfaceOpen()) closeAssetSurface({ zoomOut: false });
    setSpread(false);
    $('isolate').setAttribute('aria-pressed', 'false');
    const n = shownModel.nodes.get(state.selected);
    $('isolate').disabled = !(n && n.col !== L.DOCK);
    // What was saved belongs to the space that was left: the first snapshot must not put its camera back.
    saved.camera = null; saved.savedCamera = null; saved.isolated = null; saved.isolatedKey = '';
    frameAll(true);
  }
  /** The owner chose a look: a button of the list, or "previous" or "next". It comes in its theme: the one the owner
      picked for it before, else the one of its three that suits the editor. */
  function chooseLook(id) {
    if (!isLook(id)) return;
    state.look = id;
    applyLook(); save();
    $('live').textContent = 'Look: ' + (K.entry(id) || LOOKS[id]).name + (LOOKS[id].stub ? ', not built yet' : '') + ', in ' + applied.themeName + '.';
  }
  /** The owner chose a theme for the look shown: it stays that look's theme, whatever the editor's theme does. */
  function chooseTheme(id) {
    if (!themes.has(id)) return;
    state.themes[state.look] = id;
    applyLook(); save();
    $('live').textContent = 'Theme: ' + applied.themeName + '.';
  }
  /** "Edit colours…" in the theme list: the settings open at the pickers of the theme shown. */
  function editTheme() {
    themeSwitcher.close();
    openSettings(true); openColours(true);
    const first = coloursBox.querySelector('.colour:not([hidden]) input');
    if (first) first.focus();
    $('live').textContent = 'The colours of ' + applied.themeName + '.';
  }
  /** "Open settings file…": the host puts this theme's colours into the setting, when it has none for it yet, and opens it. */
  function editThemeFile() {
    const t = themes.get(applied.themeId);
    feed.post({ type: 'theme-edit', theme: t.id, colours: T.seed(t) });
    $('live').textContent = 'Opening your settings for ' + t.name + '.';
  }
  /** The editor's theme or the owner's setting changed: the look is worked out again, and applied only when it differs
      (another theme, or other colours or lettering). Otherwise nothing is applied and no frame is drawn. */
  function refreshLook() {
    const next = dressed(state.look);
    if (next.themeId !== applied.themeId || K.signature(next) !== state.lookSignature) applyLook(next);
    if (!settingsPanel.hidden) showColours();        // the open settings show this theme's colours
  }
  function setIsolated(on) {
    const n = shownModel.nodes.get(state.selected);
    if (on && n && n.col !== L.DOCK) { view.isolate(n.col); isolatedKey = shownModel.columns[n.col] || ''; } else view.release();
    $('isolate').setAttribute('aria-pressed', String(view.isolated != null));
    $('isolate').disabled = view.isolated == null && !(n && n.col !== L.DOCK);
    save();
  }
  /** Isolate follows its session, not a column number: it is released when the session leaves (or its column goes to
      another session), and it follows the session when Tidy renumbers the columns. */
  function keepIsolated() {
    if (view.isolated == null) return;
    const col = isolatedKey ? shownModel.columns.indexOf(isolatedKey) : -1;
    if (col < 0) setIsolated(false);
    else if (col !== view.isolated) { view.isolated = col; view.frame([col]); save(); }
  }
  function setSpread(on) {
    view.setSpread(on ? L.SPREAD : 1); $('spread').setAttribute('aria-pressed', String(on));
  }
  function setMotion(on) {
    view.setMotion(on); $('motion').textContent = view.motion ? 'Motion on' : 'Motion off'; $('motion').setAttribute('aria-pressed', String(view.motion));
    document.documentElement.dataset.motion = view.motion ? 'on' : 'off';      // a page dress (chrome-*.css) moves only while this says "on"
  }
  function keepClear() {
    const base = canvas.getBoundingClientRect();
    view.keepClear = [$('view-buttons')].map(box => { const r = box.getBoundingClientRect(); return { x: r.left - base.left - 4, y: r.top - base.top - 4, w: r.width + 8, h: r.height + 8 }; });
  }

  const switcher = K.switcher(document, { looks: LOOKS, current: () => state.look, choose: chooseLook });      // one button for each look, built from the list
  const themeSwitcher = K.themeSwitcher(document, {
    themes: () => themes, presets: () => T.presets(LOOKS[state.look], themes), lookName: () => (K.entry(state.look) || LOOKS[state.look]).name,
    problems: () => state.problems, current: () => applied.themeId, choose: chooseTheme, edit: editTheme
  });
  $('motion').addEventListener('click', () => { setMotion(!view.motion); save(); });
  // The words stay as short as ever, so a narrow bar keeps the look's and the theme's names in full; the reason is in the tooltip.
  if (reducedMotion) { $('motion').disabled = true; $('motion').textContent = 'Motion off'; $('motion').title = 'Motion is off: the system asks for reduced motion'; }
  $('frame').addEventListener('click', () => { if (view.isolated == null) frameAll(false); else view.frame([view.isolated]); });
  $('spread').addEventListener('click', () => {
    setSpread(view.spread === 1);
    if (view.isolated == null) frameAll(false); else view.frame([view.isolated]);
    save();
  });
  $('isolate').addEventListener('click', () => setIsolated(view.isolated == null));
  $('tidy').addEventListener('click', () => { model.tidy(); syncShownModel(); keepIsolated(); view.dataChanged(); });

  /* ---------- state across reloads: VS Code destroys a hidden tab's page ---------- */

  function readSaved(s) {
    const out = { look: '', themes: {}, kind: '', camera: null, savedCamera: null, isolated: null, isolatedKey: '', spread: false, motion: false, selected: '', scope: null, follow: false,
      filters: { status: 'all', providers: [], collapseSubagents: false }, pinned: [] };
    if (!s || typeof s !== 'object' || s.v !== 1) return out;
    const camera = c => (c && Number.isFinite(c.yaw) && Number.isFinite(c.pitch) && Number.isFinite(c.distance) && Array.isArray(c.target) && c.target.length === 3 && c.target.every(Number.isFinite)
      ? Object.assign({ yaw: c.yaw, pitch: c.pitch, distance: c.distance, target: c.target.slice() }, Number.isFinite(c.lens) && c.lens > 0 ? { lens: c.lens } : {}) : null);
    const now = T.renamed;              // a look or theme saved under the id it had before (themes.js RENAMED) is read as its id now
    const rawLook = now(s.look), resolvedLook = K.fallback(rawLook), retired = resolvedLook !== rawLook;
    if (isLook(resolvedLook)) out.look = resolvedLook;
    // A theme by look: only for a look this page has, and a theme id of the right form (the owner's own come later).
    if (s.themes && typeof s.themes === 'object') for (const [look, theme] of Object.entries(s.themes)) if (isLook(now(look)) && typeof theme === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(theme)) out.themes[now(look)] = now(theme);
    if (s.kind === 'dark' || s.kind === 'light') out.kind = s.kind;
    if (!retired) { out.camera = camera(s.camera); out.savedCamera = camera(s.savedCamera); }
    out.isolated = Number.isInteger(s.isolated) ? s.isolated : null;
    out.isolatedKey = out.isolated != null && typeof s.isolatedKey === 'string' && s.isolatedKey.length <= 300 ? s.isolatedKey : '';
    out.spread = s.spread === true; out.motion = s.motion === true;
    out.selected = typeof s.selected === 'string' ? s.selected : '';
    out.scope = typeof s.scope === 'string' ? s.scope : null;
    out.follow = s.follow === true;
    if (window.MonitorPageChips) {
      out.filters = window.MonitorPageChips.normalizeFilters(s.filters);
      out.pinned = window.MonitorPageChips.normalizePinned(s.pinned);
    }
    return out;
  }
  let lastSaved = '';
  function save() {
    const c = view.inspectSavedCamera || view.camera, b = view.savedCamera;
    // The camera's fields, by hand: its four, and a lens only where a space gave it one (an optional field of v 1).
    const kept = cam => Object.assign({ yaw: cam.yaw, pitch: cam.pitch, distance: cam.distance, target: cam.target.slice() }, cam.lens === undefined ? {} : { lens: cam.lens });
    // Until the first snapshot the page has no selection or isolated column of its own: what was saved stands, so a
    // second reload before the hub answers loses nothing.
    const early = !state.snapshots;
    const s = {
      v: 1, look: state.look, themes: state.themes, kind: state.kind,
      camera: kept(c),
      savedCamera: early ? (saved.savedCamera ? kept(saved.savedCamera) : null) : b ? kept(b) : null,
      isolated: early ? saved.isolated : view.isolated, isolatedKey: early ? saved.isolatedKey : view.isolated != null ? isolatedKey : '', spread: view.spread !== 1, motion: view.motion,
      selected: early ? saved.selected : state.selected, scope: early ? saved.scope : state.scope,
      follow: early ? saved.follow : view.isolated == null && cameraKey() === framed.key,        // the camera still stands where the page framed it
      filters: normalizeFilters(state.filters),
      pinned: normalizePinned(state.pinned)
    };
    const text = JSON.stringify(s);
    if (text === lastSaved) return;
    lastSaved = text;
    try { api.setState(s); } catch (error) { /* the state is a convenience; the page works without it */ }
  }
  /** On the first snapshot of the scope that was shown before the reload, put the camera back as it was. */
  function restoreView() {
    if (!saved.camera || saved.scope !== state.scope) return false;
    view.camera = saved.camera;
    // The isolated session by its key when one was saved (a Tidy may have numbered this page's columns otherwise than the hub's).
    const isoCol = saved.isolatedKey ? shownModel.columns.indexOf(saved.isolatedKey) : saved.isolated != null && shownModel.columns[saved.isolated] != null ? saved.isolated : -1;
    if (saved.isolated != null && isoCol >= 0 && saved.savedCamera) { view.isolated = isoCol; view.savedCamera = saved.savedCamera; isolatedKey = shownModel.columns[isoCol]; if (isoCol !== saved.isolated) view.frame([isoCol]); }
    else if (saved.isolated != null && saved.savedCamera) view.camera = saved.savedCamera;
    // A camera the page had framed itself goes on following new sessions; one the owner had moved stays theirs.
    framed = saved.follow && view.isolated == null ? { key: cameraKey(), cols: [] } : { key: '', cols: shownModel.columnsInUse() };
    if (saved.follow) followNew();
    view.redraw.request('input');
    return true;
  }

  /* ---------- start ---------- */

  buildThinking();
  view.resize();
  applyLook();
  if (saved.spread) setSpread(true);
  if (saved.motion && !reducedMotion) setMotion(true);
  if (saved.camera) view.camera = saved.camera;          // shown over the empty floors until the first snapshot decides
  countLegend(); renderInspector(); renderEmpty(); renderChips(); renderStatus(); renderFilters();
  keepClear();
  new ResizeObserver(() => { view.resize(); keepClear(); }).observe(canvas.parentElement);
  // Moving between displays or zooming the editor can change devicePixelRatio without changing CSS size.
  if (typeof window.matchMedia === 'function') {
    const watchDpr = () => {
      const mq = window.matchMedia('(resolution: ' + (window.devicePixelRatio || 1) + 'dppx)');
      const onChange = () => { view.resize(); keepClear(); watchDpr(); };
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange, { once: true });
    };
    watchDpr();
  }
  const clear = new ResizeObserver(keepClear);
  clear.observe(document.querySelector('.scopes'));
  clear.observe($('view-buttons'));        // its buttons can change width without a resize: a look's font that loads late
  K.watchTheme(document, refreshLook);
  feed.start();

  window.Monitor3D = {
    view, feed, state, select, inspect, toggleDrawer, setDrawerGrouping, openAssetSurface, closeAssetSurface, chooseLook, chooseTheme, togglePin, setFilters, resetFilters,
    filteredModel: (m = model, f = state.filters, p = state.pinned) => filterModel(m, f, p),
    get themes() { return themes; }, get model() { return shownModel; }, get rawModel() { return model; }, get times() { return times; }
  };      // for the measuring script and the tests
})();
