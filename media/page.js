/* Wyarden 3D monitor: main webview page controller (feed, model, view, find, legend, status, state). */
(function () {
  'use strict';
  const L = window.MonitorLayout, M = window.MonitorModel, E = window.MonitorEngine, N = window.MonitorNav;
  const LOOKS = window.MonitorLooks, H = window.MonitorHostFeed, K = window.MonitorLookRegistry, T = window.MonitorThemes;
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const isLook = name => typeof name === 'string' && Object.prototype.hasOwnProperty.call(LOOKS, name);
  const ELSEWHERE = 'elsewhere';

  const api = typeof window.WyardenHost?.acquireApi === 'function' ? window.WyardenHost.acquireApi() : window.acquireVsCodeApi();
  const saved = readSaved(api.getState());
  const state = {
    look: saved.look || 'nexus', themes: saved.themes, kind: saved.kind || 'dark', own: null, problems: [],
    selected: '', expanded: '', owner: '', memo: {}, attention: '', scope: null, snapshots: 0,
    workspaces: null, hub: null, remote: { showHostSummary: true }, pending: '', pendingTimer: null, chipsSignature: '', announced: '',
    filters: saved.filters, pinned: saved.pinned, openDrawers: new Set(), groupDrawers: true,
    sideW: saved.sideW, sideH: saved.sideH       // the side panel's share of the window in percent, beside and under the scene: null until the owner moves the divider
  };
  let lastOpenedDrawer = { key: '', at: 0 };
  const reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  let times = N.timeSettings(null), model = M.create(), shownModel = model, shownChanged = false, isolatedKey = '';
  const feed = H.create(api), canvas = $('scene'), chips = $('chips');
  const SHIPPED = T.shipped(LOOKS);
  let themes = SHIPPED;
  const themeOf = id => {
    if (!SHIPPED.has(id) && !LOOKS[id].stub) { SHIPPED.set(id, T.fromLook(LOOKS[id])); themes = T.withOwn(SHIPPED, state.own).themes; }
    return T.chosen(LOOKS[id], themes, state.themes[id], state.kind);
  };
  const dressed = id => { const tid = themeOf(id); return T.apply(LOOKS[id], themes.get(tid), K.reader(document)); };
  let applied = dressed(state.look);
  const view = new E.View(canvas, { model: shownModel, look: applied, onSelect: id => { beforeDataFrame(); select(id, 'scene'); }, beforeDataFrame, onFrame, onKey });
  const { filterModel, groupFileDrawers, normalizeFilters, normalizePinned, activeFilterCount } = window.MonitorPageChips;
  const isFiltered = () => activeFilterCount(state.filters) > 0;

  function buildShownModel(source = model) {
    const filtered = filterModel(source, state.filters, state.pinned);
    const next = state.groupDrawers ? groupFileDrawers(filtered, state.openDrawers) : filtered;
    if (next !== source) {
      next.takeClosed = () => source.takeClosed().filter(l => (!l.session || next.sessions.has(l.session)) && next.nodes.has(l.from) && next.nodes.has(l.to));
    }
    return next;
  }
  function syncShownModel() {
    const prev = shownModel;
    shownModel = buildShownModel();
    if (shownModel !== prev) {
      view.model = shownModel; view.spaceKept = null; view.spaceGeometry = null;
      // Drawer projections replace the maps even when the visible sessions are unchanged.
      if (prev.nodes.size !== shownModel.nodes.size || prev.columns.length !== shownModel.columns.length ||
          prev.columns.some((key, i) => key !== shownModel.columns[i])) shownChanged = true;
    }
  }
  function toggleDrawer(drawerKey, opts = {}) {
    if (typeof drawerKey !== 'string' || !drawerKey) return false;
    const isOpen = state.openDrawers.has(drawerKey), want = typeof opts.force === 'boolean' ? opts.force : !isOpen;
    if (want === isOpen) return isOpen;
    if (want) {
      if (!opts.multi) {
        const prefix = drawerKey.slice(0, drawerKey.indexOf('|') + 1);
        for (const k of [...state.openDrawers]) if (prefix && k.startsWith(prefix)) state.openDrawers.delete(k);
      }
      state.openDrawers.add(drawerKey); lastOpenedDrawer = { key: drawerKey, at: Date.now() };
    } else state.openDrawers.delete(drawerKey);
    syncShownModel(); view.redraw.request('input'); renderInspector(); refreshFind();
    return want;
  }
  function setDrawerGrouping(on) {
    const want = !!on;
    if (state.groupDrawers === want) return;
    state.groupDrawers = want; syncShownModel(); keepSelection(false); view.redraw.request('input');
    countLegend(); renderInspector(); refreshFind();
  }
  function restoreIsoAndInspect(iso, back, insp, inspBack, sameScope) {
    const col = iso != null && isolatedKey ? shownModel.columns.indexOf(isolatedKey) : -1;
    if (sameScope && col >= 0) { view.isolated = col; view.savedCamera = back; if (col !== iso) view.frame([col]); }
    else if (iso != null && back) { view.camera = back; view.savedCamera = null; }
    const inspNode = insp ? shownModel.nodes.get(insp) : null;
    if (sameScope && inspNode && !inspNode.folded && isAssetSurfaceOpen()) { view.setInspected(insp); view.inspectSavedCamera = inspBack; }
    else if (sameScope && insp && inspBack) { view.inspectSavedCamera = inspBack; closeAssetSurface({ zoomOut: true, instant: reducedMotion }); }
  }
  function applyFilterView() {
    const iso = view.isolated, back = view.savedCamera, insp = view.inspected, inspBack = view.inspectSavedCamera;
    const wasFollowing = view.isolated == null && cameraKey() === framed.key;
    shownModel = buildShownModel(); view.setModel(shownModel);
    restoreIsoAndInspect(iso, back, insp, inspBack, true);
    if (wasFollowing && !view.inspected) frameAll(false);
    $('isolate').setAttribute('aria-pressed', String(view.isolated != null));
    keepSelection(false);
    const sel = shownModel.nodes.get(state.selected);
    $('isolate').disabled = view.isolated == null && !(sel && sel.col !== L.DOCK);
    countLegend(); renderEmpty(); renderStatus(); renderFilters(); refreshFind(); save();
  }
  function setFilters(patch) {
    const next = normalizeFilters({ ...state.filters, ...patch });
    if (JSON.stringify(next) === JSON.stringify(state.filters)) return;
    state.filters = next; applyFilterView();
  }
  const resetFilters = () => setFilters({ status: 'all', providers: [], collapseSubagents: false });
  function togglePin(key) {
    if (typeof key !== 'string' || !key) return;
    const list = normalizePinned(state.pinned), idx = list.indexOf(key);
    if (idx >= 0) list.splice(idx, 1); else list.push(key);
    state.pinned = list; applyFilterView();
    const s = model.sessions.get(key), a = s ? model.nodes.get(s.agentId) : null;
    if (a) $('live').textContent = (idx >= 0 ? 'Unpinned ' : 'Pinned ') + N.agentName(a) + '.';
  }

  const P = {
    $, el, plural, setText, state, feed, view, canvas, chips, SHIPPED, ELSEWHERE, select, inspect, act, toggleDrawer,
    reducedMotion, setIsolated, refreshLook, editThemeFile, togglePin, setFilters, resetFilters, isFiltered,
    get rawModel() { return model; }, get model() { return shownModel; }, get applied() { return applied; },
    get times() { return times; }, set times(v) { times = v; }, get themes() { return themes; }, set themes(v) { themes = v; }
  };

  /* ---------- feed ---------- */

  let pendingProjection = false;
  feed.onSnapshot = (text, scope) => {
    let next;
    try { next = M.load(text); } catch { model.counts.rejected++; view.dataChanged(); return; }
    const first = state.snapshots === 0, changed = scope !== state.scope;
    const iso = view.isolated, back = view.savedCamera, insp = changed ? '' : view.inspected, inspBack = changed ? null : view.inspectSavedCamera;
    if (changed && isAssetSurfaceOpen()) closeAssetSurface({ zoomOut: false });
    if (changed) state.openDrawers.clear();
    else for (const k of [...state.openDrawers]) { const sk = k.slice(0, k.indexOf('|')); if (!sk || !next.sessions.has(sk)) state.openDrawers.delete(k); }
    model = next; state.scope = scope; state.snapshots++; state.memo = {}; pendingProjection = false;
    shownModel = buildShownModel(); view.setModel(shownModel);
    restoreIsoAndInspect(iso, back, insp, inspBack, !changed);
    if (first && restoreView()) { /* restored */ } else if (first || changed) frameAll(true); else if (!view.inspected) followNew();
    $('isolate').setAttribute('aria-pressed', String(view.isolated != null));
    if (state.pending && state.pending === scope) clearPending();
    keepSelection(true); countLegend(); renderEmpty(); renderChips(); renderStatus(); renderFilters(); refreshFind(); save();
  };
  feed.subscribe((event, scope) => {
    if (!state.snapshots || scope !== state.scope) return;
    try { model.apply(event); } catch { model.counts.rejected++; }
    pendingProjection = true;
  });
  feed.onDrop = (key, why, scope) => {
    if (!state.snapshots || scope !== state.scope) return;
    model.drop(key); pendingProjection = true;
  };
  // Apply every record in order, but project only the final state visible at paint.
  feed.onRecordsEnd = () => { if (pendingProjection) view.dataChanged(); };
  function beforeDataFrame() {
    if (!pendingProjection) return;
    pendingProjection = false;
    syncShownModel(); keepIsolated(); followNew();
  }

  let framed = { key: '', cols: [], slots: 0 };
  const cameraKey = () => { const c = view.camera; return [c.yaw, c.pitch, c.distance, ...c.target, ...(c.lens === undefined ? [] : [c.lens])].map(v => v.toFixed(2)).join(' '); };
  const extraSlots = () => [...shownModel.cells.values()].reduce((n, cell) => n + cell.slots.length - L.SLOTS, 0);
  function frameAll(reset) {
    const cols = shownModel.columnsInUse(), wanted = cols.length ? cols : [0];
    if (reset) view.resetCamera(wanted); else view.frame(wanted);
    framed = { key: cameraKey(), cols, slots: extraSlots() };
  }
  function followNew() {
    const cols = shownModel.columnsInUse(), fresh = cols.some(c => !framed.cols.includes(c)) || (shownModel.structure && extraSlots() > (framed.slots || 0));
    if (!fresh) { framed.cols = framed.cols.filter(c => cols.includes(c)); return; }
    if (view.isolated == null && cameraKey() === framed.key) frameAll(false);
  }
  feed.onWorkspaces = message => { state.workspaces = message; renderChips(); renderStatus(); renderEmpty(); };
  feed.onHub = message => {
    const missing = () => JSON.stringify(state.hub?.missingCapabilities || []), last = missing();
    state.hub = message; renderEnvBadge(); renderEnginePill(); renderStatus(); renderEmpty();
    if (state.selected && missing() !== last) renderInspector();
  };
  feed.onKind = kind => { state.kind = kind; save(); refreshLook(); };
  // Entomatica theme variables pushed live (--ea-bg, --ea-surface, --ea-fg, --ea-muted, --ea-border, --ea-accent, --ea-ok, --ea-warn, --ea-err, --ea-kind).
  const EA_VAR_RE = /^--ea-[a-z0-9-]{1,40}$/;
  const SAFE_CSS_VAL_RE = /^[#A-Za-z0-9(),.%/_"'+\s-]{1,160}$/;
  feed.onThemeVars = vars => {
    if (!vars || typeof vars !== 'object') return;
    const root = document.documentElement.style;
    let changed = false;
    for (const [name, raw] of Object.entries(vars)) {
      if (!EA_VAR_RE.test(name) || typeof raw !== 'string') continue;
      const value = raw.trim();
      if (!value || !SAFE_CSS_VAL_RE.test(value)) continue;
      if (root.getPropertyValue(name).trim() !== value) { root.setProperty(name, value); changed = true; }
      if (name === '--ea-kind' && (value === 'light' || value === 'dark')) {
        document.documentElement.dataset.eaKind = value;
        if (state.kind !== value) { state.kind = value; save(); changed = true; }
      }
    }
    if (changed) refreshLook();
  };
  feed.onThemes = setting => {
    const own = T.withOwn(SHIPPED, setting);
    themes = own.themes; state.own = setting; state.problems = own.problems;
    themeSwitcher.rebuild(); refreshLook();
  };

  /* ---------- selection & keyboard ---------- */

  function select(id, from, opts = {}) {
    let n = id ? shownModel.nodes.get(id) : null;
    const before = state.selected;
    if (n && n.folded && n.drawerKey && (from === 'scene' || from === 'keys')) { toggleDrawer(n.drawerKey, { force: true }); n = shownModel.nodes.get(id); }
    if (n && n.drawer && from === 'scene' && !opts.noToggle) {
      const justOpened = lastOpenedDrawer.key === n.drawerKey && Date.now() - lastOpenedDrawer.at < 450;
      if (!n.drawerOpen) { toggleDrawer(n.drawerKey, { force: true }); n = shownModel.nodes.get(id); }
      else if (!justOpened) { toggleDrawer(n.drawerKey, { force: false }); n = shownModel.nodes.get(id); }
    }
    state.selected = n ? id : '';
    if (isAssetSurfaceOpen() && state.selected !== view.inspected) {
      if (from === 'scene' && !state.selected) closeAssetSurface({ zoomOut: true, instant: reducedMotion });
      else closeAssetSurface({ zoomOut: false, keepSaved: !!opts.inspecting });
    }
    if (state.selected !== before) state.expanded = from === 'scene' ? state.selected : '';
    state.owner = n ? (n.owner || '') : '';
    view.setSelected(state.selected);
    if (state.selected !== before && (from === 'scene' || from === 'keys')) view.focus(state.selected);
    renderInspector(); updatePinSelected();
    $('isolate').disabled = view.isolated == null && !(n && n.col !== L.DOCK);
    if (from === 'scene' || from === 'keys') $('live').textContent = n ? 'Selected. ' + N.line(n, shownModel) : 'Nothing selected.';
    if (state.selected !== before) save();
    followThinking(from);
  }
  function keepSelection(fresh) {
    const wanted = state.selected || (fresh && state.snapshots === 1 ? saved.selected : '');
    if (!wanted) { if (fresh) select('', 'model'); return; }
    const n = shownModel.nodes.get(wanted);
    if (n && !n.folded) { if (wanted !== state.selected || fresh) select(wanted, 'model'); return; }
    if (fresh && !n) { select('', 'model'); return; }
    select(n ? (n.drawerId || shownModel.stackId(n.col, n.floor)) : shownModel.nodes.has('a:' + state.owner) ? 'a:' + state.owner : '', 'model');
  }
  function act(id, options) {
    beforeDataFrame();
    const a = N.act(shownModel.nodes.get(id), shownModel);
    if (!a) return false;
    feed.post({ type: 'act', action: a.action, target: { class: a.class, id: a.id }, ...(options?.diff === true && { mode: 'diff', diff: true }) });
    return true;
  }
  function inspect(id, from) {
    beforeDataFrame();
    const node = shownModel.nodes.get(id);
    if (!node) return;
    const isAgent = node.cls === 'agent' || node.cls === 'subagent';
    select(id, from, { noToggle: true, inspecting: !isAgent }); state.expanded = id; renderInspector();
    $('inspector').scrollIntoView({ block: 'nearest' });
    if (isAgent) { if (isAssetSurfaceOpen()) closeAssetSurface({ zoomOut: false }); act(id); return; }
    const fresh = shownModel.nodes.get(id) || node;
    if (!openAssetSurface(id)) return;
    view.zoomToNode(id, { instant: reducedMotion });
    $('live').textContent = 'Inspecting ' + N.line(fresh, shownModel) + '. Press Escape to zoom back out.';
  }
  const WALK_SWAP = { ArrowUp: 'ArrowLeft', ArrowDown: 'ArrowRight', ArrowLeft: 'ArrowUp', ArrowRight: 'ArrowDown' };
  function onKey(e) {
    beforeDataFrame();
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) { if (state.selected) act(state.selected); return true; }
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) && e.shiftKey) return false;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) {
      const space = E.spaceOf(view.look), swap = space && space.walk === 'swap' && view.spaceInfo.id === space.id, iso = view.isolated;
      const shown = iso == null ? shownModel : Object.assign(Object.create(shownModel), {
        columns: shownModel.columns.map((k, col) => (col === iso ? k : null)), columnsInUse: () => (shownModel.columns[iso] != null ? [iso] : [])
      });
      select(N.move(shown, state.selected, (swap && WALK_SWAP[e.key]) || e.key, state.memo), 'keys');
      return true;
    }
    if (e.key.toLowerCase() === 'i' && state.selected) { inspect(state.selected, 'keys'); return true; }
    if (e.key === 'Escape') {
      if (isAssetSurfaceOpen()) closeAssetSurface({ zoomOut: true, instant: reducedMotion });
      else if (view.isolated != null) setIsolated(false); else select('', 'keys');
      return true;
    }
    if (e.key === 'Enter') { setIsolated(view.isolated == null); return true; }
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
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName) || e.target?.isContentEditable) return;
    if (document.querySelector('#find:not([hidden]), .settings-panel:not([hidden]), .look-panel:not([hidden]), .filter-panel:not([hidden])')) return;
    e.preventDefault(); closeAssetSurface({ zoomOut: true, instant: reducedMotion }); canvas.focus();
  });

  /* ---------- find (Ctrl+F or /) ---------- */

  const findBox = $('find'), findInput = $('find-input'), findList = $('find-list');
  let findHits = [], findAt = 0;
  function openFind() { P.closeFilters?.(false); findBox.hidden = false; findInput.value = ''; findAt = 0; renderFind(); findInput.focus(); }
  function closeFind(back) {
    if (findBox.hidden) return;
    findBox.hidden = true; findHits = []; findList.textContent = '';
    findInput.setAttribute('aria-expanded', 'false'); findInput.removeAttribute('aria-activedescendant');
    if (back) canvas.focus();
  }
  function renderFind(refresh = false) {
    const hits = N.find(P.model, findInput.value, 8);
    if (refresh && hits.length === findHits.length && hits.every((hit, i) => hit.id === findHits[i].id && hit.text === findHits[i].text)) return;
    findHits = hits;
    findAt = Math.max(0, Math.min(findAt, findHits.length - 1));
    findList.textContent = '';
    findHits.forEach((hit, i) => {
      const li = el('li', '', hit.text);
      li.id = 'find-' + i; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(i === findAt));
      li.addEventListener('mousedown', e => { e.preventDefault(); chooseFind(i); });
      findList.appendChild(li);
    });
    if (!findHits.length && findInput.value.trim()) findList.appendChild(el('li', 'none', 'No node has that name.'));
    findInput.setAttribute('aria-expanded', String(findHits.length > 0));
    if (findHits.length) findInput.setAttribute('aria-activedescendant', 'find-' + findAt); else findInput.removeAttribute('aria-activedescendant');
  }
  function chooseFind(i) {
    const hit = findHits[i];
    if (!hit) return;
    const n = P.model.nodes.get(hit.id);
    if (view.isolated != null && n && n.col !== L.DOCK && n.col !== view.isolated) setIsolated(false);
    closeFind(true); select(hit.id, 'keys');
  }
  findInput.addEventListener('input', () => { findAt = 0; renderFind(); });
  findInput.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (findHits.length) { findAt = (findAt + (e.key === 'ArrowDown' ? 1 : findHits.length - 1)) % findHits.length; renderFind(); } }
    else if (e.key === 'Enter') { e.preventDefault(); chooseFind(findAt); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFind(true); }
  });
  findInput.addEventListener('blur', () => closeFind(false));
  document.addEventListener('keydown', e => {
    const t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    if (((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') || (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey)) { e.preventDefault(); openFind(); }
  });
  const refreshFind = () => { if (!findBox.hidden) renderFind(true); };
  P.refreshFind = refreshFind;

  const { renderInspector, followThinking, buildThinking, icon, badge, backed, toolName, openAssetSurface, closeAssetSurface, positionAssetSurface, isAssetSurfaceOpen } = Object.assign(P, window.MonitorPageInspector(P));
  const { openSettings, openColours, showColours, settingsPanel, coloursBox } = Object.assign(P, window.MonitorPageSettings(P));

  /* ---------- legend ---------- */

  const countOf = {};
  function sample(draw) {
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3), c = el('canvas');
    c.width = Math.round(34 * dpr); c.height = Math.round(14 * dpr); c.style.width = '34px'; c.style.height = '14px'; c.setAttribute('aria-hidden', 'true');
    const ctx = c.getContext('2d'); ctx.scale(dpr, dpr); ctx.lineCap = 'round'; draw(ctx);
    return backed(c);
  }
  function buildLegend() {
    for (const k of Object.keys(countOf)) delete countOf[k];
    const look = applied, pal = look.palette, body = $('legend-body'), byProvider = !!pal.provider, neutral = pal.muted || pal.caption, agentColor = byProvider ? neutral : pal.cls.agent;
    const item = (mark, name, key) => { const row = el('div', 'legend-item'), text = el('span', '', name); if (key) { countOf[key] = el('i', '', ''); text.append(' ', countOf[key]); } row.append(mark, text); return row; };
    const line = (color, dash, extra) => sample(ctx => { ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1.6; ctx.setLineDash(dash); ctx.beginPath(); ctx.moveTo(2, 7); ctx.lineTo(32, 7); ctx.stroke(); ctx.setLineDash([]); if (extra) extra(ctx); });
    const classes = el('div', 'legend-grid'), agentMark = icon('agent', agentColor, 22);
    agentMark.dataset.color = agentColor;
    classes.append(
      item(agentMark, 'Agent', 'agent'), item(icon('subagent', byProvider ? neutral : pal.cls.subagent, 22), 'Subagent', 'subagent'),
      item(icon('tool', pal.cls.tool, 22), 'Tool', 'tool'), item(icon('mcp', pal.cls.mcp, 22), 'MCP server', 'mcp'),
      item(icon('resource.file', pal.cls.resource, 22), 'Files', 'file'), item(icon('resource.url', pal.cls.resource, 22), 'URLs', 'url'),
      item(icon('resource.context', pal.cls.resource, 22), 'Context', 'context'), item(icon('stack', neutral, 22), '+N idle, folded'));
    const providers = el('div', 'legend-grid');
    for (const kind of byProvider ? Object.keys(E.PROVIDERS || {}) : []) {
      const color = Object.prototype.hasOwnProperty.call(pal.provider, kind) ? pal.provider[kind] : pal.cls.agent, mark = icon(E.agentMesh(look, kind), color, 22);
      mark.dataset.color = color; providers.append(item(mark, E.PROVIDERS[kind], 'provider:' + kind));
    }
    const tools = el('div', 'legend-grid');
    for (const [kind, k] of Object.entries(E.TOOL_KINDS)) tools.append(item(icon('tool.' + kind, k.color, 22), k.name));
    tools.append(item(icon('tool', pal.cls.tool, 22), 'Any other tool'));
    const files = el('div', 'legend-grid');
    for (const [, a] of Object.entries(E.FILE_ACTIVITY || {})) files.append(item(icon('file.code', a.color, 22), a.name));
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
      el('p', 'hint', 'Point to a node or select it to highlight its connections. Zoom in for names and activity. Click a folder drawer to see its files. Double-click a resource to inspect it and press Esc to zoom back out. A resource grows with use. Streamed live from Entomatica.'));
    countLegend();
  }
  function countLegend() {
    const counts = { ...shownModel.classCounts(), file: 0, url: 0, context: 0 };
    for (const kind of Object.keys(E.PROVIDERS || {})) counts['provider:' + kind] = 0;
    for (const n of shownModel.nodes.values()) {
      if (n.drawer) continue;
      if (n.cls === 'resource') counts[n.kind]++;
      else if (n.cls === 'agent' && ('provider:' + view.providerOf(n)) in counts) counts['provider:' + view.providerOf(n)]++;
    }
    for (const key of Object.keys(countOf)) setText(countOf[key], '(' + (counts[key] || 0) + ')');
  }

  const { renderChips, clearPending, workspaceList, renderEnvBadge, renderFilters, updatePinSelected } = Object.assign(P, window.MonitorPageChips(P));

  /* ---------- status & empty ---------- */

  function engineInfo() {
    const h = state.hub;
    if (!h || typeof h !== 'object') return { status: 'connecting', missing: [], boardsCount: null, mode: '' };
    const missing = Array.isArray(h.missingCapabilities) ? h.missingCapabilities.filter(c => typeof c === 'string' && c) : [];
    const boardsCount = Number.isInteger(h.boardsCount) && h.boardsCount >= 0 ? h.boardsCount : null;
    if (typeof h.status === 'string') return { status: h.status, missing, boardsCount, mode: h.mode || 'entomatica' };
    if (h.state === 'up') return { status: 'connected', missing, boardsCount, mode: h.mode || '' };
    if (h.state === 'stopped' || h.state === 'blocked') return { status: 'disconnected', missing, boardsCount, mode: h.mode || '' };
    return { status: 'connecting', missing, boardsCount, mode: h.mode || '' };
  }
  function engineSentence() {
    const info = engineInfo();
    if (info.status === 'permission_needed') {
      return 'Permission needed in Entomatica: ' + (info.missing.length ? info.missing.join(', ') : 'required add-on capabilities') + '.';
    }
    if (info.status === 'disconnected') return 'Disconnected from Entomatica. Reconnecting…';
    if (info.status === 'connected') {
      const base = info.boardsCount !== null
        ? 'Connected to Entomatica (' + plural(info.boardsCount, 'board', 'boards') + ').'
        : 'Connected to Entomatica.';
      return info.missing.length ? base + ' Permission needed: ' + info.missing.join(', ') + '.' : base;
    }
    return 'Connecting to Entomatica…';
  }
  function renderEnginePill() {
    const pill = $('engine-pill');
    if (!pill) return;
    if (document.documentElement.dataset.demo === 'on' || document.documentElement.dataset.replay === 'on') {
      pill.hidden = true;
      return;
    }
    const info = engineInfo();
    if (!state.hub) {
      pill.hidden = true;
      return;
    }
    let text = '', tip = '', tone = 'ok';
    if (info.status === 'permission_needed' || (info.status === 'connected' && info.missing.length)) {
      tone = 'warn';
      text = 'Permission needed: ' + (info.missing.length ? info.missing.join(', ') : 'add-on');
      tip = 'Enable ' + (info.missing.length ? info.missing.join(', ') : 'the requested permissions') + ' in Entomatica Settings → Add-ons.';
    } else if (info.status === 'disconnected') {
      tone = 'err';
      text = 'Disconnected';
      tip = 'Disconnected from Entomatica — reconnecting…';
    } else if (info.status === 'connecting') {
      tone = 'connecting';
      text = 'Connecting…';
      tip = 'Connecting to Entomatica…';
    } else if (info.mode === 'entomatica') {
      tone = 'ok';
      text = 'Entomatica';
      tip = 'Connected to Entomatica' + (info.boardsCount !== null ? ' · ' + plural(info.boardsCount, 'board', 'boards') : '');
    } else {
      pill.hidden = true;
      return;
    }
    pill.hidden = false;
    pill.dataset.status = tone;
    setText(pill, text);
    if (pill.title !== tip) pill.title = tip;
    if (pill.getAttribute('aria-label') !== tip) pill.setAttribute('aria-label', tip);
  }
  function renderStatus() {
    const sentence = engineSentence(), parts = [sentence];
    if (state.snapshots) {
      parts.push(isFiltered() && shownModel.sessions.size !== model.sessions.size
        ? 'Showing ' + shownModel.sessions.size + ' of ' + plural(model.sessions.size, 'session', 'sessions') + '.'
        : 'Showing ' + plural(shownModel.sessions.size, 'session', 'sessions') + '.');
    }
    const hidden = state.workspaces ? Number(state.workspaces.hidden) || 0 : 0;
    if (hidden > 0) parts.push(hidden === 1 ? '1 more session is live outside tracked boards.' : hidden + ' more sessions are live outside tracked boards.');
    setText($('status'), parts.join(' '));
    // Said aloud only when the connection or its permissions change, never for a count.
    if (sentence !== state.announced) { state.announced = sentence; setText($('status-live'), sentence); }
  }
  function renderEmpty() {
    const box = $('empty'), ws = workspaceList().find(x => x.key === state.scope);
    let text = '';
    const info = engineInfo();
    if (!state.snapshots) text = info.status === 'disconnected' ? 'Disconnected from Entomatica — reconnecting…'
      : info.status === 'permission_needed' ? 'Permission needed in Entomatica: ' + (info.missing.length ? info.missing.join(', ') : 'board.tasks') + '.' : 'Connecting to Entomatica…';
    else if (!model.sessions.size && !model.overflow.size) text = state.scope === 'all' ? 'No live agent session.'
      : state.scope === ELSEWHERE ? 'No live agent session outside tracked boards.' : 'No live agent session on ' + (ws ? ws.name : 'this board') + '.';
    else if (!shownModel.sessions.size && isFiltered()) text = 'No sessions match the active filters.';
    setText(box, text); box.hidden = !text;
    $('demo-offer').hidden = !(state.snapshots && state.scope === 'all' && !model.sessions.size && !model.overflow.size) || document.documentElement.dataset.demo === 'on' || document.documentElement.dataset.replay === 'on';
  }
  $('demo-offer').addEventListener('click', () => feed.post({ type: 'demo' }));

  /* ---------- frame & view controls ---------- */

  function onFrame(stats, reasons) {
    if (reasons.has('data')) syncPanels();
    if (isAssetSurfaceOpen() && !(reasons.size === 1 && reasons.has('motion'))) positionAssetSurface();
    if (!view.cameraAnim && (reasons.has('input') || reasons.has('size'))) save();
  }
  function syncPanels() {
    const changes = model.takeChanges(), layoutChanged = shownChanged;
    shownChanged = false; keepSelection(false);
    const waiting = [...model.sessions.values()].map(s => model.nodes.get(s.agentId)).filter(a => a?.status === 'needs').sort((a, b) => a.since - b.since);
    const attention = waiting.map(n => n.id).join(' ');
    if (changes.structure || layoutChanged || attention !== state.attention) { countLegend(); renderEmpty(); renderStatus(); renderFilters(); }
    else P.renderFilterSessions();
    refreshFind();
    if (attention !== state.attention) {
      const before = state.attention.split(' '), fresh = waiting.filter(n => !before.includes(n.id));
      if (fresh.length) $('live').textContent = fresh.map(n => N.agentName(n) + (typeof n.title === 'string' && n.title.trim() ? ', “' + n.title.trim() + '”,' : '') + ' needs you' + (n.wait ? ': ' + n.wait.why : '')).join('. ') + '.';
      state.attention = attention;
    }
    const selected = shownModel.nodes.get(state.selected);
    if (selected && inspectorChanged(selected, changes, layoutChanged)) renderInspector();
  }
  function inspectorChanged(n, changes, layoutChanged) {
    const ids = changes.ids;
    if (ids.has(n.id)) return true;
    // The model touches the owning agent for every session event. Shared
    // resources and servers can also depend on writers in other sessions.
    if (n.cls === 'agent') return false;
    if (n.cls === 'resource' && !n.drawer) {
      if (changes.structure || layoutChanged) return true;
      for (const id of ids) {
        const other = model.nodes.get(id);
        if (other?.cls === 'resource' && other.kind === n.kind && other.group === n.group) return true;
        if (other?.cls === 'agent' && (other.owner === n.owner || n.usedBy?.has(other.owner))) return true;
      }
      return false;
    }
    if (n.cls === 'mcp') return changes.structure || layoutChanged || [...n.usedBy].some(key => ids.has('a:' + key));
    const owner = n.owner || shownModel.columns[n.col];
    return owner ? ids.has('a:' + owner) : changes.structure;
  }

  const FLOORS_WORDS = { isolate: $('isolate').textContent, separate: $('spread').textContent, help: $('scene-help').textContent };
  function applyWords(words) {
    const said = (v, m) => typeof v === 'string' && v.length >= 1 && v.length <= m;
    for (const [key, id] of [['isolate', 'isolate'], ['separate', 'spread']]) {
      const w = words && words[key], b = $(id);
      b.textContent = w && said(w.label, E.WORDS.label) ? w.label : FLOORS_WORDS[key];
      if (w && said(w.label, E.WORDS.label) && said(w.title, E.WORDS.title)) b.title = w.title; else b.removeAttribute('title');
    }
    $('scene-help').textContent = (words && said(words.help, E.WORDS.help) ? words.help : FLOORS_WORDS.help) +
      ' Left-drag rotates the scene. Scroll the mouse wheel to zoom in or out. Right-drag or Shift-drag pans horizontally and vertically. W, A, S, D, Q and E move through the scene.';
    keepClear();
  }
  function applyLook(look = dressed(state.look)) {
    applied = look;
    const pal = look.palette, doc = document.documentElement, root = doc.style;
    for (const [name, value] of [['--bg', pal.bg], ['--panel', pal.panel], ['--line', pal.line], ['--ink', pal.ink], ['--text', pal.caption], ['--muted', pal.muted], ['--accent', pal.accent], ['--needs', pal.state.needs], ['--font', look.font]]) root.setProperty(name, value);
    K.applyPage(look, root); doc.style.colorScheme = look.theme; doc.dataset.look = state.look; doc.dataset.theme = look.themeId;
    if (look.chrome) doc.dataset.chrome = look.chrome; else delete doc.dataset.chrome;
    for (let i = 0; i < 8; i++) { if (look.chrome) root.setProperty('--decor-' + i, E.decor(pal, i)); else root.removeProperty('--decor-' + i); }
    for (const b of document.querySelectorAll('button[data-look]')) b.setAttribute('aria-pressed', String(b.dataset.look === state.look));
    switcher.show(state.look); themeSwitcher.rebuild(); themeSwitcher.show(look.themeId);
    state.lookSignature = K.signature(look);
    const changed = view.setLook(look); buildLegend(); renderInspector();
    const space = E.spaceOf(look);
    applyWords(space && view.spaced() !== null ? space.words : null);
    if (changed) newSpace();
  }
  function newSpace() {
    if (isAssetSurfaceOpen()) closeAssetSurface({ zoomOut: false });
    setSpread(false); $('isolate').setAttribute('aria-pressed', 'false');
    const n = shownModel.nodes.get(state.selected);
    $('isolate').disabled = !(n && n.col !== L.DOCK);
    saved.camera = null; saved.savedCamera = null; saved.isolated = null; saved.isolatedKey = '';
    frameAll(true);
  }
  function chooseLook(id) {
    if (!isLook(id)) return;
    state.look = id; applyLook(); save();
    $('live').textContent = 'Look: ' + (K.entry(id) || LOOKS[id]).name + (LOOKS[id].stub ? ', not built yet' : '') + ', in ' + applied.themeName + '.';
  }
  function chooseTheme(id) {
    if (!themes.has(id)) return;
    state.themes[state.look] = id; applyLook(); save();
    $('live').textContent = 'Theme: ' + applied.themeName + '.';
  }
  function editTheme() {
    themeSwitcher.close(); openSettings(true); openColours(true);
    coloursBox.querySelector('.colour:not([hidden]) input')?.focus();
    $('live').textContent = 'The colours of ' + applied.themeName + '.';
  }
  function editThemeFile() {
    const t = themes.get(applied.themeId);
    feed.post({ type: 'theme-edit', theme: t.id, colours: T.seed(t) });
    $('live').textContent = 'Opening theme settings for ' + t.name + '.';
  }
  function refreshLook() {
    const next = dressed(state.look);
    if (next.themeId !== applied.themeId || K.signature(next) !== state.lookSignature) applyLook(next);
    if (!settingsPanel.hidden) showColours();
  }
  function setIsolated(on) {
    const n = shownModel.nodes.get(state.selected);
    if (on && n && n.col !== L.DOCK) { view.isolate(n.col); isolatedKey = shownModel.columns[n.col] || ''; } else view.release();
    $('isolate').setAttribute('aria-pressed', String(view.isolated != null));
    $('isolate').disabled = view.isolated == null && !(n && n.col !== L.DOCK);
    save();
  }
  function keepIsolated() {
    if (view.isolated == null) return;
    const col = isolatedKey ? shownModel.columns.indexOf(isolatedKey) : -1;
    if (col < 0) setIsolated(false); else if (col !== view.isolated) { view.isolated = col; view.frame([col]); save(); }
  }
  function setSpread(on) { view.setSpread(on ? L.SPREAD : 1); $('spread').setAttribute('aria-pressed', String(on)); }
  function setMotion(on) {
    view.setMotion(on); $('motion').textContent = view.motion ? 'Motion on' : 'Motion off';
    $('motion').setAttribute('aria-pressed', String(view.motion)); document.documentElement.dataset.motion = view.motion ? 'on' : 'off';
  }
  function keepClear() {
    const base = canvas.getBoundingClientRect(), r = $('view-buttons').getBoundingClientRect();
    view.keepClear = [{ x: r.left - base.left - 4, y: r.top - base.top - 4, w: r.width + 8, h: r.height + 8 }];
  }

  const switcher = K.switcher(document, { looks: LOOKS, current: () => state.look, choose: chooseLook });
  const themeSwitcher = K.themeSwitcher(document, {
    themes: () => themes, presets: () => T.presets(LOOKS[state.look], themes),
    lookName: () => (K.entry(state.look) || LOOKS[state.look]).name, problems: () => state.problems,
    current: () => applied.themeId, choose: chooseTheme, edit: editTheme
  });
  $('motion').addEventListener('click', () => { setMotion(!view.motion); save(); });
  if (reducedMotion) { $('motion').disabled = true; $('motion').textContent = 'Motion off'; $('motion').title = 'Motion is off: the system asks for reduced motion'; }
  $('frame').addEventListener('click', () => { if (view.isolated == null) frameAll(false); else view.frame([view.isolated]); });
  $('spread').addEventListener('click', () => { setSpread(view.spread === 1); if (view.isolated == null) frameAll(false); else view.frame([view.isolated]); save(); });
  $('isolate').addEventListener('click', () => setIsolated(view.isolated == null));
  $('tidy').addEventListener('click', () => { model.tidy(); syncShownModel(); keepIsolated(); view.dataChanged(); });

  /* ---------- the divider: how much of the window the side panel has ---------- */

  const split = $('split'), work = split.parentElement, side = split.nextElementSibling;
  const stacked = window.matchMedia('(max-width: 640px)');      // as in style.css: the panel is under the scene, not beside it
  const along = () => (stacked.matches ? { key: 'sideH', name: '--side-h', size: side.offsetHeight, whole: work.clientHeight } : { key: 'sideW', name: '--side-w', size: side.offsetWidth, whole: work.clientWidth });
  /** Give the panel `px` of the window, or the page's own size for null. What is kept is the share style.css let it have. */
  function sizePanel(px) {
    const { key, name, whole } = along();
    if (px == null) work.style.removeProperty(name); else work.style.setProperty(name, Math.max(0, px / whole * 100) + '%');
    state[key] = px == null ? null : along().size / whole * 100;
  }
  function showSplit() {
    const { size, whole } = along();
    split.setAttribute('aria-orientation', stacked.matches ? 'horizontal' : 'vertical');
    split.setAttribute('aria-valuenow', String(Math.round(size / whole * 100)));
  }
  let grabbed = 0;                           // the panel's size plus where the pointer took hold: less the pointer, its new size
  const pointerAt = e => (stacked.matches ? e.clientY : e.clientX);
  split.addEventListener('pointerdown', e => { if (e.button === 0) { grabbed = along().size + pointerAt(e); split.setPointerCapture(e.pointerId); } });
  split.addEventListener('pointermove', e => { if (split.hasPointerCapture(e.pointerId)) sizePanel(grabbed - pointerAt(e)); });
  split.addEventListener('lostpointercapture', save);
  split.addEventListener('dblclick', () => { sizePanel(null); save(); });
  split.addEventListener('keydown', e => {
    const step = (stacked.matches ? { ArrowUp: 24, ArrowDown: -24 } : { ArrowLeft: 24, ArrowRight: -24 })[e.key];
    if (!step && e.key !== 'Enter') return;
    e.preventDefault();
    sizePanel(step ? along().size + step : null); save();
  });

  /* ---------- persisted state ---------- */

  function readSaved(s) {
    const out = { look: '', themes: {}, kind: '', camera: null, savedCamera: null, isolated: null, isolatedKey: '', spread: false, motion: false, selected: '', scope: null, follow: false, sideW: null, sideH: null,
      filters: { status: 'all', providers: [], collapseSubagents: false }, pinned: [] };
    if (!s || typeof s !== 'object' || s.v !== 1) return out;
    const cam = c => (c && Number.isFinite(c.yaw) && Number.isFinite(c.pitch) && Number.isFinite(c.distance) && Array.isArray(c.target) && c.target.length === 3 && c.target.every(Number.isFinite)
      ? { yaw: c.yaw, pitch: c.pitch, distance: c.distance, target: c.target.slice(), ...(Number.isFinite(c.lens) && c.lens > 0 ? { lens: c.lens } : {}) } : null);
    const now = T.renamed, rawLook = now(s.look), resolved = K.fallback(rawLook);
    if (isLook(resolved)) out.look = resolved;
    if (s.themes && typeof s.themes === 'object') for (const [lk, th] of Object.entries(s.themes)) if (isLook(now(lk)) && typeof th === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(th)) out.themes[now(lk)] = now(th);
    if (s.kind === 'dark' || s.kind === 'light') out.kind = s.kind;
    if (resolved === rawLook) { out.camera = cam(s.camera); out.savedCamera = cam(s.savedCamera); }
    out.isolated = Number.isInteger(s.isolated) ? s.isolated : null;
    out.isolatedKey = out.isolated != null && typeof s.isolatedKey === 'string' && s.isolatedKey.length <= 300 ? s.isolatedKey : '';
    out.spread = s.spread === true; out.motion = s.motion === true; out.selected = typeof s.selected === 'string' ? s.selected : '';
    for (const key of ['sideW', 'sideH']) if (s[key] > 0 && s[key] <= 100) out[key] = Number(s[key]);
    out.scope = typeof s.scope === 'string' ? s.scope : null; out.follow = s.follow === true;
    if (window.MonitorPageChips) { out.filters = window.MonitorPageChips.normalizeFilters(s.filters); out.pinned = window.MonitorPageChips.normalizePinned(s.pinned); }
    return out;
  }
  let lastSaved = '';
  function save() {
    const c = view.inspectSavedCamera || view.camera, b = view.savedCamera, early = !state.snapshots;
    const kept = cam => ({ yaw: cam.yaw, pitch: cam.pitch, distance: cam.distance, target: cam.target.slice(), ...(cam.lens === undefined ? {} : { lens: cam.lens }) });
    const s = {
      v: 1, look: state.look, themes: state.themes, kind: state.kind, camera: kept(c),
      savedCamera: early ? (saved.savedCamera ? kept(saved.savedCamera) : null) : b ? kept(b) : null,
      isolated: early ? saved.isolated : view.isolated, isolatedKey: early ? saved.isolatedKey : view.isolated != null ? isolatedKey : '',
      spread: view.spread !== 1, motion: view.motion, selected: early ? saved.selected : state.selected, scope: early ? saved.scope : state.scope,
      follow: early ? saved.follow : view.isolated == null && cameraKey() === framed.key,
      filters: normalizeFilters(state.filters), pinned: normalizePinned(state.pinned),
      sideW: state.sideW, sideH: state.sideH
    };
    const text = JSON.stringify(s);
    if (text === lastSaved) return;
    lastSaved = text;
    try { api.setState(s); } catch {}
  }
  function restoreView() {
    if (!saved.camera || saved.scope !== state.scope) return false;
    view.camera = saved.camera;
    const isoCol = saved.isolatedKey ? shownModel.columns.indexOf(saved.isolatedKey) : saved.isolated != null && shownModel.columns[saved.isolated] != null ? saved.isolated : -1;
    if (saved.isolated != null && isoCol >= 0 && saved.savedCamera) { view.isolated = isoCol; view.savedCamera = saved.savedCamera; isolatedKey = shownModel.columns[isoCol]; if (isoCol !== saved.isolated) view.frame([isoCol]); }
    else if (saved.isolated != null && saved.savedCamera) view.camera = saved.savedCamera;
    framed = saved.follow && view.isolated == null ? { key: cameraKey(), cols: [], slots: 0 } : { key: '', cols: shownModel.columnsInUse(), slots: extraSlots() };
    if (saved.follow) followNew();
    view.redraw.request('input');
    return true;
  }

  /* ---------- start ---------- */

  if (state.sideW) work.style.setProperty('--side-w', state.sideW + '%');
  if (state.sideH) work.style.setProperty('--side-h', state.sideH + '%');
  buildThinking(); view.resize(); applyLook();
  if (saved.spread) setSpread(true);
  if (saved.motion && !reducedMotion) setMotion(true);
  if (saved.camera) view.camera = saved.camera;
  countLegend(); renderInspector(); renderEmpty(); renderChips(); renderEnginePill(); renderStatus(); renderFilters(); keepClear();
  // A new size clears the canvas, so it is drawn before this frame shows: a drag of the divider never blanks the scene.
  new ResizeObserver(() => { view.resize(); keepClear(); showSplit(); view.redraw.flush(); }).observe(canvas.parentElement);
  if (typeof window.matchMedia === 'function') {
    const watchDpr = () => { window.matchMedia('(resolution: ' + (window.devicePixelRatio || 1) + 'dppx)').addEventListener?.('change', () => { view.resize(); keepClear(); watchDpr(); }, { once: true }); };
    watchDpr();
  }
  const clear = new ResizeObserver(keepClear);
  clear.observe(document.querySelector('.scopes')); clear.observe($('view-buttons'));
  K.watchTheme(document, refreshLook); feed.start();

  window.Monitor3D = {
    view, feed, state, select, inspect, toggleDrawer, setDrawerGrouping, openAssetSurface, closeAssetSurface, chooseLook, chooseTheme, togglePin, setFilters, resetFilters,
    filteredModel: (m = model, f = state.filters, p = state.pinned) => filterModel(m, f, p),
    get themes() { return themes; }, get model() { return shownModel; }, get rawModel() { return model; }, get times() { return times; }
  };
})();
