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
 */
(function () {
  'use strict';
  const L = window.MonitorLayout, M = window.MonitorModel, E = window.MonitorEngine, N = window.MonitorNav, LOOKS = window.MonitorLooks, H = window.MonitorHostFeed;
  const K = window.MonitorLookRegistry;      // looks.js: the list of looks, what a look may set on the page, the switchers
  const T = window.MonitorThemes;            // themes.js: the colours a look is drawn in
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  /** A look this page has, by its own name: "toString" or "__proto__" is found on every object, and is not a look. */
  const isLook = name => typeof name === 'string' && Object.prototype.hasOwnProperty.call(LOOKS, name);
  const SWITCH_MS = 10000;          // how long a chip says "switching…" when the hub does not answer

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
    chipsSignature: '', announced: ''
  };
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let times = N.timeSettings(null);           // how a time is written: the owner's settings, from the host (wyardenMonitor.timestamps.*)
  let ticker = null;                          // the side panel's clock (keepTicking)

  let model = M.create();
  let isolatedKey = '';                      // the session key of the isolated column (setIsolated), so Isolate follows the session
  const feed = H.create(api);
  const callReadout = { context: '', choice: '', key: '', request: 0, pending: false, details: {} };
  const fileReadout = { context: '', revision: 0, request: 0, panel: null };
  const SESSION_PAGE = 30;                 // show older recorded entries on request, keeping live redraws small
  const ELSEWHERE = 'elsewhere';           // lib/contract.js ELSEWHERE: the scope of the sessions that work in a folder no window has open
  /* `content` is the newest part of the session's record, which the host keeps current. `earlier` is the parts before it,
     read one at a time when the owner asks: {messages, commands, tools, more}, where `more` says the record has yet another. */
  const sessionReadout = { context: '', mode: 'conversation', content: null, loading: true, visible: SESSION_PAGE, panel: null,
    earlier: null, olderPending: false, lists: null, step: '' };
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
  const view = new E.View(canvas, { model, look: applied, onSelect: id => select(id, 'scene'), onFrame, onKey });

  /* ---------- the one way in: the host's records ---------- */

  feed.onSnapshot = (text, scope, record) => {
    let next;
    try { next = M.load(text); } catch (error) { model.counts.rejected++; view.dataChanged(); return; }
    const first = state.snapshots === 0, changed = scope !== state.scope;
    const iso = view.isolated, back = view.savedCamera;
    // The "needs you" memory is kept: a reconnect's snapshot must not announce every agent that was already waiting.
    model = next; state.scope = scope; state.snapshots++; state.memo = {};
    view.setModel(model);
    // A snapshot of the scope already shown keeps the camera, and the isolated session while it stands (by its key:
    // the hub's column numbers need not be the ones this page had after a Tidy).
    const col = iso != null && isolatedKey ? model.columns.indexOf(isolatedKey) : -1;
    if (!changed && col >= 0) { view.isolated = col; view.savedCamera = back; if (col !== iso) view.frame([col]); }
    else if (iso != null && back) { view.camera = back; view.savedCamera = null; }
    if (first && restoreView()) { /* the camera came back from the saved state */ }
    else if (first || changed) frameAll(true);
    else followNew();
    $('isolate').setAttribute('aria-pressed', String(view.isolated != null));
    if (state.pending && state.pending === scope) clearPending();
    keepSelection(true);
    countLegend(); renderEmpty(); renderChips(); renderStatus();
    save();
  };
  feed.subscribe((event, scope) => {
    if (!state.snapshots || scope !== state.scope) return;        // an event belongs to the model of its scope
    try { model.apply(event); } catch (error) { model.counts.rejected++; }
    keepIsolated();
    followNew();
    view.dataChanged();
  });
  feed.onDrop = (key, why, scope) => {
    if (!state.snapshots || scope !== state.scope) return;
    model.drop(key);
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
    const cols = model.columnsInUse(), wanted = cols.length ? cols : [0];
    if (reset) view.resetCamera(wanted); else view.frame(wanted);
    framed = { key: cameraKey(), cols, slots: extraSlots() };
  }
  function extraSlots() {
    let count = 0;
    for (const cell of model.cells.values()) count += cell.slots.length - L.SLOTS;
    return count;
  }
  function followNew() {
    const cols = model.columnsInUse(), fresh = cols.some(col => !framed.cols.includes(col)) || (model.structure && extraSlots() > (framed.slots || 0));
    if (!fresh) { framed.cols = framed.cols.filter(col => cols.includes(col)); return; }
    if (view.isolated != null || cameraKey() !== framed.key) return;        // the camera is the owner's now
    frameAll(false);
  }
  feed.onWorkspaces = message => { state.workspaces = message; renderChips(); renderStatus(); renderEmpty(); };
  feed.onHub = message => {
    const selected = model.nodes.get(state.selected);
    const told = () => { const c = collectorState(selected?.kind); return (c?.state || '') + (c?.silent ? ' silent' : ''); };
    const last = told();
    state.hub = message;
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

  function select(id, from) {
    const n = id ? model.nodes.get(id) : null, before = state.selected;
    state.selected = n ? id : '';
    // A click in the scene gives the whole readout at once.
    if (state.selected !== before) state.expanded = from === 'scene' ? state.selected : '';
    state.owner = n ? (n.owner || '') : '';
    view.setSelected(state.selected);
    // The owner's own selection may move the view, as the look's space says
    // (LOOKS.md, `select`). One that comes from data never does: data never moves the camera.
    if (state.selected !== before && (from === 'scene' || from === 'keys')) view.focus(state.selected);
    renderInspector();
    $('isolate').disabled = view.isolated == null && !(n && n.col !== L.DOCK);
    if (from === 'scene' || from === 'keys') $('live').textContent = n ? 'Selected. ' + N.line(n, model) : 'Nothing selected.';
    // The owner's own selection is told to the host; one the model made (a node left) is not.
    if (n && state.selected !== before && (from === 'scene' || from === 'keys')) feed.post({ type: 'select', target: { class: n.cls, id: n.id } });
    if (state.selected !== before) save();
    followThinking(from);
  }
  /** The selection is kept by id. A selected node that folds becomes its stack; one that leaves becomes its agent.
      After a snapshot (`fresh`), a node that is gone clears the selection. */
  function keepSelection(fresh) {
    const wanted = state.selected || (fresh && state.snapshots === 1 ? saved.selected : '');
    if (!wanted) { if (fresh) select('', 'model'); return; }
    const n = model.nodes.get(wanted);
    if (n && !n.folded) { if (wanted !== state.selected || fresh) select(wanted, 'model'); return; }
    if (fresh && !n) { select('', 'model'); return; }
    const next = n ? model.stackId(n.col, n.floor) : model.nodes.has('a:' + state.owner) ? 'a:' + state.owner : '';
    select(next, 'model');
  }
  /** A double-click or Ctrl+Enter: a file, folder or URL is opened, a session (or a subagent's
      session) is shown. nav.js decides which. */
  function act(id) {
    const a = N.act(model.nodes.get(id), model);
    if (!a) return false;
    feed.post({ type: 'act', action: a.action, target: { class: a.class, id: a.id } });
    return true;
  }
  function inspect(id, from) {
    const node = model.nodes.get(id);
    if (!node) return;
    select(id, from);
    state.expanded = id;
    renderInspector();
    $('inspector').scrollIntoView({ block: 'nearest' });
    if (node.cls === 'agent' || node.cls === 'subagent') act(id);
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
      const iso = view.isolated, shown = iso == null ? model : Object.assign(Object.create(model), {
        columns: model.columns.map((key, col) => (col === iso ? key : null)), columnsInUse: () => (model.columns[iso] != null ? [iso] : [])
      });
      select(N.move(shown, state.selected, swap && WALK_SWAP[e.key] || e.key, state.memo), 'keys');
      return true;
    }
    if (e.key.toLowerCase() === 'i' && state.selected) { inspect(state.selected, 'keys'); return true; }
    if (e.key === 'Escape') { if (view.isolated != null) setIsolated(false); else select('', 'keys'); return true; }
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
  });

  /* ---------- find a node by name: Ctrl+F, or / outside a text box ---------- */

  const findBox = $('find'), findInput = $('find-input'), findList = $('find-list');
  let findHits = [], findAt = 0;
  function openFind() {
    findBox.hidden = false; findInput.value = ''; findAt = 0;
    renderFind(); findInput.focus();
  }
  function closeFind(back) {
    if (findBox.hidden) return;
    findBox.hidden = true; findHits = []; findList.textContent = ''; findInput.setAttribute('aria-expanded', 'false');
    if (back) canvas.focus();
  }
  function renderFind() {
    findHits = N.find(model, findInput.value, 8);
    findAt = Math.max(0, Math.min(findAt, findHits.length - 1));
    findList.textContent = '';
    findHits.forEach((hit, i) => {
      const li = el('li', '', hit.text);
      li.id = 'find-' + i; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(i === findAt));
      li.addEventListener('mousedown', e => { e.preventDefault(); chooseFind(i); });         // before the input loses the focus
      findList.appendChild(li);
    });
    if (!findHits.length && findInput.value.trim()) findList.appendChild(el('li', 'none', 'No node has that name.'));
    findInput.setAttribute('aria-expanded', String(findHits.length > 0));
    if (findHits.length) findInput.setAttribute('aria-activedescendant', 'find-' + findAt); else findInput.removeAttribute('aria-activedescendant');
  }
  /** The match is selected, and the view moves to it as a selection by keys does; an isolated column that hides it is let go. */
  function chooseFind(i) {
    const hit = findHits[i];
    if (!hit) return;
    const n = model.nodes.get(hit.id);
    if (view.isolated != null && n && n.col !== L.DOCK && n.col !== view.isolated) setIsolated(false);
    closeFind(true);
    select(hit.id, 'keys');
  }
  findInput.addEventListener('input', () => { findAt = 0; renderFind(); });
  findInput.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (findHits.length) { findAt = (findAt + (e.key === 'ArrowDown' ? 1 : findHits.length - 1)) % findHits.length; renderFind(); }
    } else if (e.key === 'Enter') { e.preventDefault(); chooseFind(findAt); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFind(true); }
  });
  findInput.addEventListener('blur', () => closeFind(false));
  document.addEventListener('keydown', e => {
    const t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    const ctrlF = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f';
    if (ctrlF || (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey)) { e.preventDefault(); openFind(); }
  });

  /* ---------- the inspector ---------- */

  function icon(key, color, size) {
    const c = el('canvas'); c.width = c.height = size * 2; c.style.width = c.style.height = size + 'px';
    const ctx = c.getContext('2d'); ctx.scale(2, 2);
    E.drawIcon(ctx, applied, key, color, size);
    c.setAttribute('aria-hidden', 'true');
    return backed(c);
  }
  /** A swatch on a panel. Where the look's panels have their own ink, it stands on the stage's colour (looks.js, swatchBack). */
  function backed(c) {
    const back = K.swatchBack(applied);
    if (back) { c.style.background = back; c.style.borderRadius = '3px'; }
    return c;
  }
  function badge(status, size) {
    const c = el('canvas'), look = applied; c.width = c.height = size * 2; c.style.width = c.style.height = size + 'px';
    const ctx = c.getContext('2d'); ctx.scale(2, 2);
    E.drawBadge(ctx, M.STATES[status].shape, size / 2, size / 2, size * .3, look.palette.state[status], K.swatchBack(look) || look.palette.panel);
    c.setAttribute('aria-hidden', 'true');
    return backed(c);
  }
  function followCall(node, rows) {
    const context = node ? JSON.stringify([state.scope, node.id]) : '';
    if (context !== callReadout.context) {
      callReadout.context = context;
      callReadout.choice = '';
    }
    const row = rows.find(item => item.key === callReadout.choice) || rows[0];
    const key = row?.call ? JSON.stringify([context, row.session, row.call, row.sub, row.finished]) : '';
    if (key !== callReadout.key) {
      callReadout.key = key;
      callReadout.request++;
      callReadout.pending = !!key;
      callReadout.details = {};
      feed.post(key
        ? { type: 'call-details', request: callReadout.request, target: row.session, call: row.call, sub: row.sub,
          finished: row.finished, tool: row.tool?.split(' / ').pop() }
        : { type: 'call-details', target: null });
    }
    return row;
  }

  feed.onCallDetails = message => {
    if (message.request !== callReadout.request || !callReadout.pending) return;
    const { input, output, presentation } = message;
    callReadout.details = { input, output, presentation };
    callReadout.pending = false;
    renderInspector();
  };

  function activityField(label, text, kind, missing = 'Not recorded.') {
    const section = el('section', 'activity-field');
    if (label) section.append(el('h4', '', label));
    if (typeof text !== 'string' || !text) {
      section.append(el('p', 'empty', text === null ? 'Hidden because it may contain credentials.' : text === '' ? 'No output.' : missing));
    } else if (kind === 'diff') {
      const diff = el('pre', 'activity-text activity-diff');
      // WARNING: large patches keep their exact text without per-line DOM highlighting.
      if (text.length > 65536) diff.textContent = text;
      else for (const line of text.split(/(?<=\n)/)) {
        diff.append(el('span', line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : '', line));
      }
      section.append(diff);
    } else if (['code', 'add', 'remove'].includes(kind)) {
      section.append(el('pre', 'activity-text' + (kind === 'add' ? ' added' : kind === 'remove' ? ' removed' : ''), text));
    } else {
      section.append(el('div', 'activity-text', text));
    }
    return section;
  }

  function inspectorButton(label, key, action, active) {
    const button = el('button', 'activity-button', label);
    button.type = 'button'; button.dataset.inspectorControl = key;
    if (active !== undefined) button.setAttribute('aria-pressed', String(active));
    button.addEventListener('click', action);
    return button;
  }

  function renderFileHistory(edits, outside = false) {
    const panel = el('div', 'activity-operation file-history');
    panel.append(el('h3', '', 'Edit history'));
    if (!edits?.length) {
      panel.append(el('p', 'empty', outside ? 'The file is outside the workspace, and its path could not be kept. Only its name was recorded.' :
        edits === undefined ? 'Reading edits…' : edits === null ? 'The session record is unavailable.' : 'No edits were recorded for this file.'));
      return panel;
    }
    for (const edit of edits) {
      const article = el('article', 'activity-card');
      const heading = el('header', 'file-edit-heading');
      heading.append(el('h4', '', edit.label));
      if (N.validTime(edit.at)) heading.append(stamp(edit.at));
      article.append(heading, activityField('', edit.diff, 'diff', 'Diff not recorded.'));
      panel.append(article);
    }
    return panel;
  }

  function followFile(node) {
    const context = node ? JSON.stringify([state.scope, node.id]) : '';
    const revision = node?.writeRevision || 0;
    const changed = fileReadout.context !== context;
    if (!changed && revision === fileReadout.revision) return;
    fileReadout.context = context;
    fileReadout.revision = revision;
    // A file outside the workspace has its edit history too, when the hub kept its whole path (node.whole).
    const nameOnly = !!node?.outside && !node.whole;
    if (changed) fileReadout.panel = node ? renderFileHistory(undefined, nameOnly) : null;
    const request = ++fileReadout.request;
    feed.post(node && !nameOnly ? { type: 'file-history', target: node.id, request } : { type: 'file-history', target: null });
  }

  feed.onFileHistory = message => {
    if (!fileReadout.context || message.request !== fileReadout.request ||
        (message.edits !== null && !Array.isArray(message.edits))) return;
    fileReadout.panel = renderFileHistory(message.edits);
    renderInspector();
  };

  /** A session's recorded lists, newest first: the part the host keeps current, then the earlier parts that were loaded. */
  function sessionLists() {
    const { content, earlier, lists } = sessionReadout;
    if (lists && lists.content === content && lists.earlier === earlier) return lists;
    const join = kind => {
      const live = Array.isArray(content?.[kind]) ? content[kind] : [], old = earlier?.[kind];
      if (!old?.length) return live;
      const seen = new Set(live.map(item => item?.call).filter(Boolean));     // a call that two parts both tell of is shown once
      return live.concat(old.filter(item => !item?.call || !seen.has(item.call)));
    };
    return (sessionReadout.lists = { content, earlier, messages: join('messages'), commands: join('commands'), tools: join('tools') });
  }
  /** Whether the session's record has a part before what is loaded. */
  const sessionMore = () => (sessionReadout.earlier ? sessionReadout.earlier.more === true : sessionReadout.content?.more === true);
  /** Ask the host for the part of the record before what is loaded. The page names nothing: it is the session being watched. */
  function loadEarlier() {
    if (sessionReadout.olderPending || !sessionMore()) return;
    sessionReadout.olderPending = true;
    feed.post({ type: 'session-older' });
    renderInspector();
  }

  function renderOperation(n, d) {
    const panel = el('div', 'activity-operation');
    const observed = d.lists.flatMap(list => list.items).filter(item => typeof item !== 'string');
    const native = isSession(n) ? sessionLists().tools : [];
    const more = isSession(n) && sessionMore(), reading = sessionReadout.olderPending;
    const known = new Set(observed.map(row => row.call));
    const rows = observed.sort((a, b) => b.at - a.at).concat(native.filter(item => item?.call && !known.has(item.call)).map(item => ({
      key: 'recorded:' + item.call, session: n.owner, sub: n.sub, call: item.call, tool: item.tool, member: item.title, finished: item.finished,
      at: N.validTime(item.at) ? item.at : undefined
    })));
    // "Load earlier" was pressed on the oldest call shown: when the earlier part is in, step on to the call before it.
    if (sessionReadout.step && !reading) {
      const before = rows[rows.findIndex(row => row.key === sessionReadout.step) + 1];
      if (before && callReadout.context === JSON.stringify([state.scope, n.id])) callReadout.choice = before.key;
      sessionReadout.step = '';
    }
    const active = followCall(n, rows);
    const earlierButton = key => {
      const button = inspectorButton(reading ? 'Reading the session record…' : 'Load earlier', 'earlier', () => { sessionReadout.step = key; loadEarlier(); });
      button.disabled = reading;
      return button;
    };
    if (!active) {
      const source = n.cls === 'agent' && n.kind !== 'claude' && !n.collector
        ? (n.kind === 'codex' ? 'Session activity can be discovered through the Codex app server. ' : '') + collectorStep(n.kind)
        : 'No tool activity was recorded for this selection.';
      panel.append(el('p', 'empty', source));
      if (more) panel.append(earlierButton(''));
      return panel;
    }
    const navigation = el('div', 'activity-controls');
    const index = rows.indexOf(active);
    for (const [key, label, neighbor] of [['earlier', 'Earlier', rows[index + 1]], ['later', 'Later', rows[index - 1]]]) {
      if (rows.length < 2 && !more) break;
      // Past the oldest call that is loaded, "Earlier" reads the part of the record before it.
      if (key === 'earlier' && !neighbor && more) { navigation.append(earlierButton(active.key)); continue; }
      const button = inspectorButton(label, key, () => { if (neighbor) { callReadout.choice = neighbor.key; renderInspector(); } });
      button.disabled = !neighbor;
      navigation.append(button);
    }
    if (navigation.childNodes.length) panel.append(navigation);

    const content = el('article', 'activity-card');
    const { input, output, presentation } = callReadout.details;
    const attempted = active.state === 'open' || active.state?.startsWith('failed') || active.state === 'end not observed';
    const title = ({ file: attempted ? 'Requested file change' : 'File change', search: 'Web search',
      question: 'Question and answer', terminal: 'Shell command' })[presentation?.type]
      || active.tool || ({ read: 'Read', write: 'File change', search: 'Search' })[active.op] || 'Resource activity';
    content.append(el('h3', '', title));
    const detail = [active.member !== d.title ? active.member : '', !isSession(n) ? active.actor : ''].filter(Boolean).join('  ·  ');
    if (detail) content.append(el('p', 'activity-context', detail));
    // When it ran: an open call says for how long it has been running; a finished one, when it started and how long it took
    // (a finished row's time is its end, so its start is that less its length).
    const open = active.state === 'open', took = Number.isFinite(active.ms) ? active.ms : undefined;
    if (open || N.validTime(active.at)) {
      const line = el('p', 'activity-when');
      line.append(open ? stamp(active.at, { live: 'Running now' }) : stamp(took === undefined ? active.at : active.at - took, { ms: took }));
      content.append(line);
    }
    if (!open && (active.state?.startsWith('failed') || active.state === 'end not observed')) content.append(el('p', 'activity-outcome', active.state));
    if (callReadout.pending) content.append(el('p', 'empty', 'Reading the session record…'));
    else {
      for (const section of presentation?.sections || []) {
        content.append(activityField(section.label, section.text, section.kind));
      }
      if (Array.isArray(presentation?.links) && presentation.links.length) {
        const links = el('section', 'activity-field activity-results');
        links.append(el('h4', '', 'Returned URLs'));
        for (const result of presentation.links) {
          const item = el('div', 'activity-result');
          if (result.title) item.append(el('strong', '', result.title));
          item.append(el('div', 'activity-url', result.url));
          if (result.snippet) item.append(el('p', '', result.snippet));
          links.append(item);
        }
        content.append(links);
      }
      if (input === undefined && !presentation?.sections?.some(s => ['File', 'Search query', 'Question'].includes(s.label))) {
        content.append(activityField('Input', undefined, 'text', 'Input not recorded.'));
      }
      if (output === undefined && !presentation?.links?.length && !presentation?.sections?.some(s => s.label === 'Recorded changes')) {
        content.append(activityField('Result', undefined, 'text', 'Result not recorded.'));
      }
      if (!presentation && input !== undefined) content.append(activityField('Input', input, 'code'));
      if (!presentation && output !== undefined) content.append(activityField('Result', output, 'code'));
    }
    panel.append(content);
    return panel;
  }

  const isSession = n => n?.cls === 'agent' || n?.cls === 'subagent';

  function renderSession(n, d) {
    const { mode, content, visible, loading, earlier, olderPending: reading, panel: cached } = sessionReadout;
    const lists = sessionLists(), more = sessionMore();
    const waiting = n.wait?.why === 'question' ? 'Waiting for your answer' :
      n.wait?.why === 'permission' ? 'Waiting for approval' : '';
    const speaker = n.sub ? d.title : N.providerName(n.kind);
    // A command is running when the hub has its call open, or, when the hub does not know it, when it is the newest
    // command of a working session and has no output or end yet. Which ones run is part of what the panel shows.
    const calls = model.sessions.get(n.owner)?.calls;
    const isLive = (item, index) => item.output === undefined && !N.validTime(item.end) &&
      (typeof item.call === 'string' && !!calls?.has(item.call) || (index === 0 && n.status === 'working'));
    const running = mode === 'terminal' ? lists.commands.slice(0, visible).map((item, i) => (isLive(item, i) ? 1 : 0)).join('') : '';
    if (mode !== 'tools' && cached?.mode === mode && cached.content === content && cached.visible === visible &&
        cached.earlier === earlier && cached.reading === reading &&
        cached.loading === loading && cached.waiting === waiting && cached.speaker === speaker && cached.running === running) return cached.node;
    const panel = el('div', 'activity-session');
    sessionReadout.panel = mode === 'tools' ? null : { mode, content, visible, earlier, reading, loading, waiting, speaker, running, node: panel };
    const controls = el('div', 'activity-controls');
    for (const [mode, name] of [['conversation', 'Conversation'], ['terminal', 'Terminal'], ['tools', 'Tool activity']]) {
      controls.append(inspectorButton(name, mode, () => { sessionReadout.mode = mode; renderInspector(); }, sessionReadout.mode === mode));
    }
    panel.append(controls);
    if (waiting) panel.append(el('p', 'activity-outcome', waiting));
    if (mode === 'tools') {
      panel.append(renderOperation(n, d));
      return panel;
    }
    followCall(null, []);
    const terminal = mode === 'terminal';
    const items = terminal ? lists.commands : lists.messages;
    // Past what is loaded, the record's earlier part is read when the owner asks for it, back to the session's start.
    const earlierPart = () => (reading ? el('p', 'empty', 'Reading the session record…') :
      inspectorButton(terminal ? 'Load earlier commands' : 'Load earlier messages', 'show-older', loadEarlier));
    if (!items.length) {
      panel.append(el('p', 'empty', loading ? 'Reading the session record…' :
        !content && n.cls === 'subagent' ? 'No separate session record is available for this subagent.' :
          more ? (terminal ? 'No shell commands' : 'No conversation') + ' in the part of the session read so far.' :
            terminal ? 'No shell commands were recorded.' : 'No conversation was recorded.'));
      if (more && !loading) panel.append(earlierPart());
      return panel;
    }
    for (const [index, item] of items.slice(0, visible).entries()) {
      const article = el('article', 'activity-card'), live = terminal && isLive(item, index);
      if (live || N.validTime(item.at)) { article.classList.add('stamped'); article.append(stamp(item.at, live ? { live: 'Running now' } : { end: item.end })); }
      if (terminal) article.append(activityField('Command', item.command, 'code', 'Command not recorded.'),
        activityField('Output', item.output, 'code', live ? 'No output yet.' : 'Output not recorded.'));
      else article.append(activityField(item.role === 'user' ? (n.sub ? 'Prompt' : 'You') : speaker, item.text, 'text'));
      panel.append(article);
    }
    if (items.length > visible) {
      panel.append(inspectorButton(terminal ? 'Show older commands' : 'Show older messages', 'show-older', () => {
        sessionReadout.visible += SESSION_PAGE; renderInspector();
      }));
    } else if (more) panel.append(earlierPart());
    else if (content?.whole === false && !earlier) panel.append(el('p', 'empty', 'Showing the most recent part of this session.'));
    return panel;
  }

  const sessionMessage = message => message.id === watched && message.id === state.selected &&
    Array.isArray(message.messages) && Array.isArray(message.commands) && Array.isArray(message.tools);
  feed.onSessionContent = message => {
    if (!sessionMessage(message)) return;
    const first = sessionReadout.loading;
    sessionReadout.content = message;
    sessionReadout.loading = false;
    // The host let go of the place its newest part started at, so the earlier parts no longer meet it: they are asked for again.
    if (message.reset === true) { sessionReadout.earlier = null; sessionReadout.olderPending = false; sessionReadout.step = ''; }
    if (first && thinkingBox && (message.messages.length || message.commands.length)) thinkingBox.open = false;
    renderInspector();
  };
  /** The part of the record before what is loaded, which loadEarlier asked for: it goes after what is there. */
  feed.onSessionOlder = message => {
    if (!sessionMessage(message) || !sessionReadout.olderPending) return;
    const had = sessionReadout.earlier || { messages: [], commands: [], tools: [] };
    sessionReadout.earlier = { messages: had.messages.concat(message.messages), commands: had.commands.concat(message.commands),
      tools: had.tools.concat(message.tools), more: message.more === true };
    sessionReadout.olderPending = false;
    if (sessionReadout.mode !== 'tools') sessionReadout.visible += SESSION_PAGE;
    renderInspector();
  };

  /** The inspector, then its times brought up to the second. */
  function renderInspector() { drawInspector(); tick(); }
  /** What an agent or subagent is doing and since when, under its name: "Working now · since 14:02:10 (3 min)". */
  const NOW_WORDS = { working: 'Working now', needs: 'Waiting for you' };
  function sessionWhen(n) {
    if (!N.validTime(n.since)) return null;
    const line = el('p', 'insp-when'), name = (M.STATES[n.status] || M.STATES.rest).name;
    line.append(stamp(n.since, NOW_WORDS[n.status] ? { live: NOW_WORDS[n.status] } : { prefix: name.charAt(0).toUpperCase() + name.slice(1) }));
    return line;
  }
  function drawInspector() {
    const box = $('inspector'), n = model.nodes.get(state.selected);
    followFile(n?.cls === 'resource' && n.file ? n : null);
    const focused = box.contains(document.activeElement) ? document.activeElement.dataset.inspectorControl : '';
    const sessionContext = isSession(n) ? JSON.stringify([state.scope, n.id]) : '';
    if (sessionContext !== sessionReadout.context) {
      sessionReadout.context = sessionContext;
      sessionReadout.content = null; sessionReadout.loading = true; sessionReadout.visible = SESSION_PAGE;
      sessionReadout.panel = null; sessionReadout.lists = null;
      sessionReadout.earlier = null; sessionReadout.olderPending = false; sessionReadout.step = '';
      sessionReadout.mode = n?.wait?.why === 'question' ? 'tools' : 'conversation';
    }
    if (!n) {
      followCall(null, []);
      box.replaceChildren(el('h2', '', 'Inspector'), el('p', 'empty', 'Select a node to see what happened.'));
      return;
    }
    const d = N.describe(n, model, state.expanded === n.id), v = view.visual(n), head = el('div', 'insp-head'), names = el('div');
    const caption = n.cls === 'agent' ? [N.providerName(n.kind), n.space || n.root].filter(Boolean).join(' · ') :
      n.cls === 'subagent' ? [d.className, N.providerName(N.providerOf(n, model)), d.stateName].join(' · ') : d.className;
    names.append(el('p', 'insp-class', caption), el('h2', '', (n.cls === 'agent' && n.title) || d.title));
    const since = isSession(n) ? sessionWhen(n) : null;
    if (since) names.append(since);
    head.append(icon(v.mesh, v.color, 34), names);
    if (n.cls === 'resource' && n.file) {
      followCall(null, []);
      if (box.lastChild === fileReadout.panel) box.firstChild.replaceWith(head);
      else box.replaceChildren(head, fileReadout.panel);
      return;
    }
    const body = isSession(n) ? renderSession(n, d) : renderOperation(n, d);
    if (box.lastChild === body) box.firstChild.replaceWith(head);
    else box.replaceChildren(head, body);
    if (focused) [...box.querySelectorAll('[data-inspector-control]')].find(el => el.dataset.inspectorControl === focused)?.focus({ preventScroll: true });
  }

  /* ---------- timestamps: a <time> for each message, command, call, thought and edit ----------
   * A stamp keeps its facts in data attributes (when it began, when it ended or how long it took, what it is doing now),
   * so a change of setting or of the clock only writes its text again (paint). The page never parses the text back. */

  /** A <time> for `at`, written by the owner's settings. extra: { live, end, ms, prefix }, as N.when takes them. */
  function stamp(at, extra = {}) {
    const t = el('time', 'stamp');
    if (N.validTime(at)) { t.dataset.at = String(at); t.dateTime = new Date(at).toISOString(); }
    if (N.validTime(extra.end)) t.dataset.end = String(extra.end);
    if (Number.isFinite(extra.ms) && extra.ms >= 0) t.dataset.ms = String(extra.ms);
    if (extra.live) t.dataset.live = extra.live;
    if (extra.prefix) t.dataset.prefix = extra.prefix;
    paint(t, Date.now());
    return t;
  }
  const numberOf = value => (value === undefined ? undefined : Number(value));
  function paint(t, now) {
    const d = t.dataset, at = numberOf(d.at);
    const text = N.when(at, times, now, { live: d.live, end: numberOf(d.end), ms: numberOf(d.ms), prefix: d.prefix });
    if (t.textContent !== text) t.textContent = text;
    t.hidden = !text;
    const title = N.fullTime(at, times);
    if (t.title !== title) t.title = title;
  }
  /** Write every time on the side panel again, then run the clock only while one of them changes by itself. */
  function tick() {
    const now = Date.now(), all = document.querySelectorAll('.side time.stamp');
    for (const t of all) paint(t, now);
    const moving = [...all].some(t => t.dataset.live || (t.dataset.at !== undefined && (times.style === 'age' || times.style === 'time-and-age')));
    if (moving && ticker === null) ticker = setInterval(tick, 1000);
    else if (!moving && ticker !== null) { clearInterval(ticker); ticker = null; }
  }

  /* ---------- the settings: the gear in the top right corner, after Motion ---------- */

  const gear = $('settings'), settingsPanel = $('settings-panel');
  const coloursButton = $('settings-theme-edit'), coloursBox = $('theme-colours');
  // The editor's alerts (wyardenMonitor.alerts.*): the host tells them; the page only shows and changes the choice.
  const ALERTS = ['waiting', 'clash'];
  let alerts = { waiting: false, clash: false };
  const valueOf = b => (b.dataset.setting === 'seconds' || ALERTS.includes(b.dataset.setting) ? b.dataset.value === 'true' : b.dataset.value);
  const chosen = key => (ALERTS.includes(key) ? alerts[key] : times[key]);
  function showSettings() {
    for (const b of settingsPanel.querySelectorAll('button[data-setting]')) b.setAttribute('aria-pressed', String(chosen(b.dataset.setting) === valueOf(b)));
    showColours();
    const now = Date.now();
    setText($('settings-example'), times.style === 'off' ? 'Times are hidden. Work that is happening now still says “Running now”.'
      : 'For example: ' + N.when(now - 125000, times, now, { ms: 3200 }) + ', and while it runs: ' + N.when(now - 12000, times, now, { live: 'Running now' }) + '.');
  }
  function openSettings(open) {
    settingsPanel.hidden = !open;
    gear.setAttribute('aria-expanded', String(open));
    if (!open) return;
    showSettings();
    (settingsPanel.querySelector('button[aria-pressed="true"]') || settingsPanel.querySelector('button')).focus();
  }
  gear.addEventListener('click', () => openSettings(settingsPanel.hidden));
  document.addEventListener('pointerdown', e => { if (!settingsPanel.hidden && !settingsPanel.contains(e.target) && !gear.contains(e.target)) openSettings(false); }, true);
  settingsPanel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); openSettings(false); gear.focus(); } });
  settingsPanel.addEventListener('focusout', e => { if (e.relatedTarget && !settingsPanel.contains(e.relatedTarget) && !gear.contains(e.relatedTarget)) openSettings(false); });
  // A choice shows at once, and goes to the host, which keeps it in the owner's settings and sends it back.
  settingsPanel.addEventListener('click', e => {
    const b = e.target.closest ? e.target.closest('button[data-setting]') : null;
    if (!b) return;
    const key = b.dataset.setting, value = valueOf(b);
    if (chosen(key) === value) return;
    if (ALERTS.includes(key)) alerts = Object.assign({}, alerts, { [key]: value });
    else times = N.timeSettings(Object.assign({}, times, { [key]: value }));
    feed.post({ type: 'setting', key, value });
    showSettings(); tick();
    const group = b.closest('.setting')?.querySelector('.group-name')?.textContent;
    $('live').textContent = (ALERTS.includes(key) ? group + ': ' : 'Timestamps: ') + b.textContent + '.';
  });
  feed.onSettings = (value, told) => {
    times = N.timeSettings(value);
    alerts = { waiting: told?.waiting === true, clash: told?.clash === true };
    showSettings(); tick();
  };
  // Every setting of the extension, in the editor's own settings.
  $('settings-all').addEventListener('click', () => { openSettings(false); gear.focus(); feed.post({ type: 'settings-open' }); $('live').textContent = 'Opening your settings for Wyarden 3D Monitor.'; });

  /* The colours of the theme shown, a picker each, under "Edit colours". A colour shows while it is being chosen, on
     this page only; once it is chosen the host keeps it in the owner's setting wyardenMonitor.themes, as a change to
     that theme, and sends the setting back. What has no picker (a floor's own colour, the ground, the scenery, the
     title) is set in the settings file: "Open settings file…". Each row: the palette's key, the key inside its
     group or '', and the picker's name. */
  const sentence = text => text.charAt(0).toUpperCase() + text.slice(1);
  const PICKERS = [
    ['Page', [['bg', '', 'Background'], ['panel', '', 'Panels'], ['line', '', 'Lines'], ['ink', '', 'Strong text'], ['caption', '', 'Text'], ['muted', '', 'Quiet text'], ['accent', '', 'Accent']]],
    ['Classes', [['cls', 'agent', 'Agent'], ['cls', 'subagent', 'Subagent'], ['cls', 'tool', 'Tool'], ['cls', 'mcp', 'MCP server'], ['cls', 'resource', 'Resource']]],
    ['Providers', T.GROUP_KEYS.provider.map(key => ['provider', key, (E.PROVIDERS || {})[key] || sentence(key)])],
    ['States', T.GROUP_KEYS.state.map(key => ['state', key, sentence(M.STATES[key] ? M.STATES[key].name : key)])]
  ];
  for (const [name, list] of PICKERS) {
    const group = el('div', 'colour-group'), grid = el('div', 'colour-grid');
    group.setAttribute('role', 'group'); group.setAttribute('aria-label', name);
    for (const [key, sub, label] of list) {
      const row = el('label', 'colour'), input = document.createElement('input');
      input.type = 'color'; input.dataset.colour = key;
      if (sub) input.dataset.sub = sub;
      row.append(input, el('span', '', label));
      grid.append(row);
    }
    group.append(el('span', 'group-name', name), grid);
    $('theme-pickers').append(group);
  }
  const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const hexContext = document.createElement('canvas').getContext('2d');
  /** A colour as a picker takes it: #rrggbb. A see-through colour is shown solid, and what is no colour is black. */
  function hexOf(colour) {
    if (!hexContext) return /^#[0-9a-f]{6}$/i.test(colour) ? colour.toLowerCase() : '#000000';
    hexContext.fillStyle = '#000000'; hexContext.fillStyle = String(colour);
    const text = hexContext.fillStyle, m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(text);
    return m ? '#' + [m[1], m[2], m[3]].map(v => Number(v).toString(16).padStart(2, '0')).join('') : text;
  }
  /** Each picker at its colour in the theme shown. A colour the theme does not have (a look without providers' colours) has no picker. */
  function showColours() {
    const theme = themes.get(applied.themeId), pal = applied.palette, edited = !!(theme && theme.edited);
    setText($('setting-theme'), 'Theme: ' + applied.themeName + (edited ? ', edited' : ''));
    for (const input of coloursBox.querySelectorAll('input[data-colour]')) {
      const group = pal[input.dataset.colour], colour = input.dataset.sub ? plain(group) && group[input.dataset.sub] : group;
      input.parentNode.hidden = typeof colour !== 'string';
      if (typeof colour !== 'string') continue;
      const hex = hexOf(colour);
      if (input.value !== hex) input.value = hex;
    }
    for (const group of coloursBox.querySelectorAll('.colour-group')) group.hidden = !group.querySelector('.colour:not([hidden])');
    $('theme-reset').hidden = !edited;        // only a shipped theme the owner changed has colours to go back to
  }
  function openColours(open) {
    coloursBox.hidden = !open;
    coloursButton.setAttribute('aria-expanded', String(open));
    setText(coloursButton, open ? 'Hide colours' : 'Edit colours');
    if (open) showColours();
  }
  /** The owner's setting with one colour of one theme changed: what the host will write, worked out here to show it at once. */
  function withColour(setting, id, key, sub, value) {
    const all = plain(setting) ? setting : {}, had = Object.prototype.hasOwnProperty.call(all, id) && plain(all[id]) ? all[id] : {};
    return Object.assign({}, all, { [id]: Object.assign({}, had, { [key]: sub ? Object.assign({}, plain(had[key]) ? had[key] : {}, { [sub]: value }) : value }) });
  }
  /** A picker moved (`chosen` false: shown here only) or closed on a colour (`chosen`: the host keeps it). */
  function pickColour(input, chosen) {
    const id = applied.themeId, key = input.dataset.colour, sub = input.dataset.sub || '', value = input.value;
    if (!/^#[0-9a-f]{6}$/.test(value)) return;
    const setting = withColour(state.own, id, key, sub, value), own = T.withOwn(SHIPPED, setting);
    themes = own.themes; state.own = setting; state.problems = own.problems;
    refreshLook();
    if (!chosen) return;
    feed.post({ type: 'theme-colours', theme: id, colours: sub ? { [key]: { [sub]: value } } : { [key]: value } });
    $('live').textContent = 'Theme colour set: ' + input.parentNode.textContent + '.';
  }
  const picker = e => (e.target && e.target.matches && e.target.matches('input[data-colour]') ? e.target : null);
  coloursBox.addEventListener('input', e => { if (picker(e)) pickColour(picker(e), false); });
  coloursBox.addEventListener('change', e => { if (picker(e)) pickColour(picker(e), true); });
  coloursButton.addEventListener('click', () => openColours(coloursBox.hidden));
  $('theme-reset').addEventListener('click', () => { feed.post({ type: 'theme-reset', theme: applied.themeId }); $('live').textContent = 'Asking before ' + applied.themeName + ' is reset.'; });
  $('theme-file').addEventListener('click', () => { openSettings(false); gear.focus(); editThemeFile(); });

  /* ---------- thinking: the selected session's own, read by this window's host ----------
   * The page sends only the agent node's id (to start) or null (to stop); the host finds and reads the transcript
   * (lib/thinking-watch.js) and answers this page alone. The text reaches the DOM as textContent only.
   * It is never saved, never posted back, never written to #live, and it leaves the DOM when the
   * selection leaves the agent. Nothing here asks for a frame or starts a timer: the host polls. */
  const THINKING_STATES = ['recorded', 'unrecorded', 'none', 'not-yet', 'ended', 'gone', 'unreadable'];
  const AGENT_ID = /^a:[a-z]+:[A-Za-z0-9_-]{1,128}$/;     // what the host takes (lib/thinking-watch.js checkThinking)
  const SUBAGENT_ID = /^s:(?:claude|codex|grok|antigravity):[A-Za-z0-9_-]{1,128}:[A-Za-z0-9_-]{1,128}$/;
  const THOUGHTS_MAX = 40, THOUGHT_MAX = 12000;            // lib/thinking.js LIMITS: a message past them is not the host's
  const DATE_MAX = 8.64e15;                                // the latest time a Date holds; a later one would make N.clock throw
  /** The tools whose thinking the host reads: Claude Code's transcript, and the others' own records. */
  const THINKING_KINDS = ['claude', 'codex', 'grok', 'antigravity', 'gemini'];
  let thinkingBox = null, thinkingStatus = null, thinkingList = null;
  let watched = '';                                         // the agent whose thinking is asked for, or ''
  let watchedScope = null;
  let watchedKind = '';                                     // its tool, for the status line's words; never sent
  /** The section, after #inspector and not in it, so renderInspector's replaceChildren never touches it. */
  function buildThinking() {
    const box = el('details');
    box.id = 'thinking'; box.open = true; box.hidden = true; box.setAttribute('aria-label', 'Thinking');
    thinkingStatus = el('p', 'hint');
    thinkingList = el('ol', 'thoughts');
    box.append(el('summary', '', 'Thinking'), thinkingStatus, thinkingList);
    $('inspector').after(box);
    thinkingBox = box;
  }
  /**
   * Start, move or stop the watch to match the selection: one message for each change, none when nothing changed.
   * Only agent and subagent selections have session records.
   */
  function followThinking(from) {
    if (!thinkingBox) return;
    const n = state.selected ? model.nodes.get(state.selected) : null;
    const kind = isSession(n) ? N.providerOf(n, model) : '';
    const pattern = n?.cls === 'subagent' ? SUBAGENT_ID : AGENT_ID;
    const want = THINKING_KINDS.includes(kind) && typeof n.id === 'string' && pattern.test(n.id) ? n.id : '';
    if (want === watched && (!want || watchedScope === state.scope)) return;
    watched = want;
    watchedScope = state.scope;
    watchedKind = want ? kind : '';
    thinkingList.replaceChildren();
    if (want) {
      feed.post({ type: 'thinking', target: { class: n.cls, id: want }, content: true,
        ...(n.cls === 'subagent' && from === 'scene' && { immediate: true }) });
      setText(thinkingStatus, watchedKind === 'claude' ? 'Reading this session\'s transcript…' : 'Reading this session\'s record…');
      thinkingBox.hidden = false;
    } else {
      feed.post({ type: 'thinking', target: null });
      setText(thinkingStatus, '');
      thinkingBox.hidden = true;
    }
  }
  /**
   * The host's message, copied when every part has the kind and size the host sends, else null. A
   * message that does not fit is ignored whole: nothing in rendering it can then throw, so no error,
   * which could carry some of it, reaches feed.lastError or the console.
   */
  function cleanThinking(m) {
    if (!m || typeof m !== 'object' || typeof m.id !== 'string' || !THINKING_STATES.includes(m.state)) return null;
    const count = v => (Number.isSafeInteger(v) && v >= 0 ? v : -1);
    const recorded = count(m.recorded), unrecorded = count(m.unrecorded), more = count(m.more);
    if (recorded < 0 || unrecorded < 0 || more < 0 || typeof m.whole !== 'boolean') return null;
    if (!Array.isArray(m.thoughts) || m.thoughts.length > THOUGHTS_MAX) return null;
    const thoughts = [];
    for (let i = 0; i < m.thoughts.length; i++) {
      const x = m.thoughts[i];
      if (!x || typeof x !== 'object' || Array.isArray(x) || typeof x.text !== 'string' || !x.text || x.text.length > THOUGHT_MAX) return null;
      const at = x.at;
      if (at !== null && !(typeof at === 'number' && Number.isFinite(at) && Math.abs(at) <= DATE_MAX)) return null;
      thoughts.push({ at, text: x.text });
    }
    return { id: m.id, state: m.state, recorded, unrecorded, more, whole: m.whole, thoughts };
  }
  /**
   * The status line: counts and states only, never any of the text. Its words follow the watched agent's
   * tool: Claude Code keeps a transcript; Codex, Grok Build, Antigravity and Gemini CLI keep records of their own,
   * and the records of Grok Build, Antigravity and Gemini CLI cannot show reasoning that left no text.
   */
  function thinkingLine(m, kind) {
    const claude = kind === 'claude', codex = kind === 'codex';
    const endOnly = m.whole ? '' : claude ? ' Only the end of the transcript was read.' : ' Only the end of the record was read.';
    if (m.state === 'recorded') {
      let line = plural(m.recorded, 'thought', 'thoughts') + ' recorded.';
      if (m.more > 0) line += m.thoughts.length === 1 ? ' Only the newest is shown.' : ' The newest ' + m.thoughts.length + ' are shown.';
      if (m.unrecorded > 0) line += ' ' + m.unrecorded + ' more left no text.';
      return line + endOnly;
    }
    if (m.state === 'unrecorded') {
      if (claude) return 'Claude thought ' + plural(m.unrecorded, 'time', 'times') + ' here, and Claude Code recorded no text for it. It records the text for a session started with --thinking-display summarized.' + endOnly;
      if (codex) return 'Codex reasoned ' + plural(m.unrecorded, 'time', 'times') + ' here and kept no readable text for it. It keeps a summary only when its reasoning summaries are on (model_reasoning_summary), and not for every step.' + endOnly;
      // Grok Build, Antigravity and Gemini CLI never send this state: their records cannot tell it. Should one come, no setting is named.
      return toolName(kind) + ' reasoned ' + plural(m.unrecorded, 'time', 'times') + ' here and kept no readable text for it.' + endOnly;
    }
    // Thinking further back than the part that was read is not "none": the line says only the end was read.
    if (m.state === 'none') {
      if (claude) return m.whole ? 'No thinking in this session yet.' : 'No thinking in the last part of the transcript. Only its end was read.';
      if (codex) return m.whole ? 'No reasoning in this session yet.' : 'No reasoning in the last part of the record. Only its end was read.';
      // A record that cannot show reasoning without text cannot say there was no thinking: only that none left text.
      return m.whole ? 'No thinking text in this session\'s record yet.' : 'No thinking text in the last part of the record. Only its end was read.';
    }
    if (m.state === 'not-yet') return claude ? 'This session\'s transcript is not written yet.' : 'This session\'s record was not found on disk. It is looked for again.';
    if (m.state === 'ended') return 'This session has ended.';
    if (m.state === 'unreadable') return claude ? 'This session\'s transcript could not be read. It is tried again.' : 'This session\'s record could not be read. It is tried again.';
    return 'The hub names no session for this node. It is asked again.';
  }
  /** A tool's name as the status line says it: Grok's tool is Grok Build and Gemini's is Gemini CLI, as the collector line says. */
  const toolName = kind => (kind === 'grok' ? 'Grok Build' : kind === 'gemini' ? 'Gemini CLI' : N.providerName(kind));
  /** The thoughts, newest first, as the host sends them. Rebuilt only when what is shown differs, so an identical answer changes no node. */
  function showThoughts(thoughts) {
    const items = thinkingList.children;
    const same = items.length === thoughts.length && thoughts.every((x, i) => {
      const time = items[i].querySelector('time'), text = items[i].querySelector('.thought-text');
      return (time ? time.dataset.at : '') === (x.at === null ? '' : String(x.at)) && !!text && text.textContent === x.text;
    });
    if (same) return;
    thinkingList.replaceChildren(...thoughts.map(x => {
      const li = el('li');
      if (x.at !== null) li.append(stamp(x.at));
      li.append(el('p', 'thought-text', x.text));
      return li;
    }));
    tick();
  }
  feed.onThinking = message => {
    try {
      const m = cleanThinking(message);
      if (!m || !watched || m.id !== watched) return;          // an answer for an earlier selection, or none asked for
      setText(thinkingStatus, thinkingLine(m, watchedKind));
      showThoughts(m.state === 'recorded' ? m.thoughts : []);
      if (sessionReadout.loading) { sessionReadout.loading = false; renderInspector(); }
    } catch (error) { /* not counted with its message: feed.lastError and the console must never hold any of it */ }
  };

  /* ---------- the legend: shape, colour and name ---------- */

  const countOf = {};
  function sample(draw) {
    const c = el('canvas'); c.width = 68; c.height = 28; c.style.width = '34px'; c.style.height = '14px'; c.setAttribute('aria-hidden', 'true');
    const ctx = c.getContext('2d'); ctx.scale(2, 2); ctx.lineCap = 'round'; draw(ctx);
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
    const states = el('div', 'legend-grid');
    for (const key of Object.keys(M.STATES)) if (M.STATES[key].shape) states.append(item(badge(key, 18), M.STATES[key].name));
    const calls = el('div', 'legend-grid legend-wide');
    calls.append(
      item(line(pal.cls.tool, []), 'Tool call, while it is open'),
      item(line(pal.cls.mcp, [], ctx => { ctx.beginPath(); ctx.arc(31, 7, 2.5, 0, 7); ctx.fill(); }), 'MCP call, to the tool’s port on the server'),
      item(line(pal.cls.resource, [5, 4], ctx => { ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(4, 7, 2.6, 0, 7); ctx.fillStyle = K.swatchBack(look) || pal.panel; ctx.fill(); ctx.stroke(); }), 'Read (dashed); a ring marks a resource that was read'),
      item(line(pal.cls.resource, [], ctx => { ctx.beginPath(); ctx.moveTo(33, 7); ctx.lineTo(26, 3.5); ctx.lineTo(26, 10.5); ctx.closePath(); ctx.fill(); ctx.fillRect(1.4, 4.4, 5.2, 5.2); }), 'Write (solid, with a head); a square marks a resource that was written'),
      item(line(pal.cls.resource, [1, 4]), 'Search (dotted)'),
      item(line(pal.cls.tool, [2, 6]), 'A call that has just ended; a cross if it failed'),
      item(line(pal.clash, [6, 4], ctx => { ctx.font = 'bold 9px sans-serif'; ctx.fillText('!', 15, 6); }), 'Two agents wrote the same file'));
    body.replaceChildren(el('h3', '', 'Classes (files, URLs and context are resources)'), classes,
      ...(byProvider ? [el('h3', '', 'Providers (the colour of an agent and its subagents)'), providers] : []),
      el('h3', '', 'Tools (a shape and a colour for each kind of call)'), tools,
      el('h3', '', 'States (a mark beside the shape; a failed tool has its cross inside)'), states, el('h3', '', 'Calls'), calls,
      el('p', 'hint', 'A resource grows with the number of times it was touched. A dashed agent is a session that has ended; it leaves 20 seconds later. "exact" came from a hook; "derived" was read from a transcript or a session file.'));
    countLegend();
  }
  function countLegend() {
    const counts = Object.assign(model.classCounts(), { file: 0, url: 0, context: 0 });
    for (const kind of Object.keys(E.PROVIDERS || {})) counts['provider:' + kind] = 0;
    for (const n of model.nodes.values()) {
      if (n.cls === 'resource') counts[n.kind]++;
      else if (n.cls === 'agent' && ('provider:' + view.providerOf(n)) in counts) counts['provider:' + view.providerOf(n)]++;
    }
    for (const key of Object.keys(countOf)) countOf[key].textContent = '(' + (counts[key] || 0) + ')';
  }

  /* ---------- workspace chips: a filter on what is shown, chosen by the hub's next snapshot ---------- */

  /* A chip stands for one open editor window's workspace (0.1.1); a 0.1.0 hub listed one per folder.
     Every field the 0.1.1 hub added (folders, total, totalNeeds, own, watching) may be missing. */
  const chipOf = new Map();     // scope -> { button, count, needs, note }
  const countOrNull = value => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
  function workspaceList() {
    const m = state.workspaces, here = new Set(m && Array.isArray(m.here) ? m.here : []);
    const own = m && typeof m.own === 'string' ? m.own : '';
    // This window's own workspace: `own` alone when the hub names it (0.1.1); else `here`, which is what a 0.1.0 hub needs.
    const mine = key => (own ? key === own : here.has(key));
    const list = m ? m.list.filter(w => w && typeof w.key === 'string' && w.key) : [];
    const name = w => (typeof w.name === 'string' && w.name ? w.name : w.key);
    return list.slice().sort((a, b) => (mine(b.key) - mine(a.key)) || name(a).localeCompare(name(b), undefined, { sensitivity: 'base' }) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map(w => ({ key: w.key, name: name(w), here: mine(w.key), sessions: Number(w.sessions) || 0, needs: Number(w.needs) || 0, windows: Number(w.windows) || 0,
        apps: Array.isArray(w.apps) ? w.apps.filter(a => typeof a === 'string' && a) : [], folders: Array.isArray(w.folders) ? w.folders.filter(f => typeof f === 'string' && f) : [] }));
  }
  /** The hover text: the full name; the folders when they say more than the name; the editors that have it open. */
  function chipTitle(w) {
    if (w.key === 'all') return 'Every live session, each counted once';
    if (w.key === ELSEWHERE) return 'Sessions that work in a folder no editor window has open';
    const lines = [w.name];
    if (w.folders.length > 1 || (w.folders.length === 1 && w.folders[0] !== w.name)) lines.push('Folders: ' + w.folders.join(', ') + '.');
    lines.push('Open in ' + (w.apps.length ? w.apps.join(', ') : 'a window') + (w.here ? ' (this window).' : '.'));
    return lines.join('\n');
  }
  function renderChips() {
    const list = workspaceList(), m = state.workspaces || {};
    // A session can belong to two windows, so the hub's own totals win over the sums when it sends them.
    const total = countOrNull(m.total), totalNeeds = countOrNull(m.totalNeeds);
    const all = { key: 'all', name: 'All', here: false, apps: [], folders: [], windows: 0,
      sessions: total !== null ? total : list.reduce((s, w) => s + w.sessions, 0), needs: totalNeeds !== null ? totalNeeds : list.reduce((s, w) => s + w.needs, 0) };
    const entries = [all].concat(list);
    // The sessions no window owns (a hub of 0.6.9 shows them): a chip of their own, last, while there is one or it is the scope shown.
    const elsewhere = m.elsewhere && typeof m.elsewhere === 'object' ? { sessions: countOrNull(m.elsewhere.sessions) || 0, needs: countOrNull(m.elsewhere.needs) || 0 } : null;
    if (elsewhere && (elsewhere.sessions > 0 || m.scope === ELSEWHERE)) {
      entries.push({ key: ELSEWHERE, name: 'Other folders', here: false, apps: [], folders: [], windows: 0, sessions: elsewhere.sessions, needs: elsewhere.needs });
    }
    // Rebuilt only when the chips themselves change (key, name, order), so a count, a hover text or
    // `watching` that moves never takes the focus away.
    const signature = JSON.stringify(entries.map(w => [w.key, w.name, w.here]));
    if (signature !== state.chipsSignature) {
      const focused = chips.contains(document.activeElement) ? document.activeElement.dataset.scope : undefined;
      state.chipsSignature = signature; chipOf.clear();
      const buttons = entries.map(w => {
        const button = el('button', 'chip'); button.type = 'button'; button.dataset.scope = w.key;
        const name = el('span', 'chip-name', w.name), count = el('span', 'chip-count'), needs = el('span', 'chip-needs'), note = el('span', 'chip-note');
        button.append(name, count, needs, note);
        button.addEventListener('click', () => chooseScope(w.key));
        chipOf.set(w.key, { button, count, needs, note });
        return button;
      });
      chips.replaceChildren(...buttons);
      if (focused && chipOf.has(focused)) chipOf.get(focused).button.focus();
    }
    const shown = state.workspaces && typeof state.workspaces.scope === 'string' ? state.workspaces.scope : state.scope;
    for (const w of entries) {
      const chip = chipOf.get(w.key), known = !!state.workspaces;
      setText(chip.count, known ? String(w.sessions) : '');
      chip.count.hidden = !known;
      setText(chip.needs, w.needs ? '▲ ' + (w.needs === 1 ? 'needs you' : w.needs + ' need you') : '');
      chip.needs.hidden = !w.needs;
      const switching = state.pending === w.key;
      setText(chip.note, switching ? 'switching…' : '');
      chip.note.hidden = !switching;
      chip.button.setAttribute('aria-pressed', String(shown === w.key));
      if (switching) chip.button.setAttribute('aria-busy', 'true'); else chip.button.removeAttribute('aria-busy');
      const label = w.name + (known ? ', ' + plural(w.sessions, 'live session', 'live sessions') : '') + (w.needs ? ', ' + w.needs + ' waiting for you' : '') + (switching ? ', switching' : '');
      if (chip.button.getAttribute('aria-label') !== label) chip.button.setAttribute('aria-label', label);
      const title = chipTitle(w);
      if (chip.button.title !== title) chip.button.title = title;
    }
    rovingTabs();
  }
  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }
  /** One tab stop for the whole toolbar: the chip shown, else the first. Arrow keys move between chips. */
  function rovingTabs() {
    const buttons = [...chips.querySelectorAll('.chip')];
    const current = buttons.find(b => b === document.activeElement) || buttons.find(b => b.getAttribute('aria-pressed') === 'true') || buttons[0];
    for (const b of buttons) { const want = b === current ? '0' : '-1'; if (b.getAttribute('tabindex') !== want) b.setAttribute('tabindex', want); }
  }
  chips.addEventListener('keydown', e => {
    const buttons = [...chips.querySelectorAll('.chip')], at = buttons.indexOf(document.activeElement);
    if (at < 0) return;
    const to = { ArrowRight: (at + 1) % buttons.length, ArrowLeft: (at - 1 + buttons.length) % buttons.length, Home: 0, End: buttons.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault(); buttons[to].focus(); rovingTabs();
  });
  chips.addEventListener('focusin', rovingTabs);
  /** A chip asks the host for a scope and nothing else. The scene changes when the hub's snapshot comes. */
  function chooseScope(key) {
    const shown = state.workspaces && typeof state.workspaces.scope === 'string' ? state.workspaces.scope : state.scope;
    if (key === shown && !state.pending) return;
    feed.post({ type: 'scope', scope: key });
    clearPending();
    state.pending = key;
    state.pendingTimer = setTimeout(() => { state.pendingTimer = null; state.pending = ''; renderChips(); }, SWITCH_MS);
    renderChips();
  }
  function clearPending() {
    if (state.pendingTimer !== null) clearTimeout(state.pendingTimer);
    state.pendingTimer = null; state.pending = '';
  }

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
    if (state.snapshots) parts.push('Showing ' + plural(model.sessions.size, 'session', 'sessions') + '.');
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
    setText(box, text);
    box.hidden = !text;
    // With no session anywhere, the demo is one click away (not inside the demo itself).
    $('demo-offer').hidden = !(state.snapshots && state.scope === 'all' && !model.sessions.size && !model.overflow.size) || document.documentElement.dataset.demo === 'on' || document.documentElement.dataset.replay === 'on';
  }
  $('demo-offer').addEventListener('click', () => feed.post({ type: 'demo' }));

  /* ---------- once per frame ---------- */

  function onFrame(stats, reasons) {
    if (reasons.has('data')) syncPanels();
    if (reasons.has('input') || reasons.has('size')) save();        // the camera moves only by input
  }
  /** Bring the inspector, the legend and the status announcements up to date. */
  function syncPanels() {
    const changes = model.takeChanges();
    keepSelection(false);
    const waiting = [];
    for (const session of model.sessions.values()) {
      const agent = model.nodes.get(session.agentId);
      if (agent?.status === 'needs') waiting.push(agent);
    }
    waiting.sort((a, b) => a.since - b.since);
    const attention = waiting.map(n => n.id).join(' ');
    if (changes.structure || attention !== state.attention) { countLegend(); renderEmpty(); renderStatus(); }
    if (attention !== state.attention) {
      const before = state.attention.split(' '), fresh = waiting.filter(n => !before.includes(n.id));
      if (fresh.length) $('live').textContent = fresh.map(n => N.agentName(n) + (typeof n.title === 'string' && n.title.trim() ? ', “' + n.title.trim() + '”,' : '') + ' needs you' + (n.wait ? ': ' + n.wait.why : '')).join('. ') + '.';
      state.attention = attention;
    }
    if (state.selected && (changes.ids.has(state.selected) || ((state.expanded || model.nodes.get(state.selected)?.cls === 'resource') && changes.ids.size))) renderInspector();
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
    setSpread(false);
    $('isolate').setAttribute('aria-pressed', 'false');
    const n = model.nodes.get(state.selected);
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
    const n = model.nodes.get(state.selected);
    if (on && n && n.col !== L.DOCK) { view.isolate(n.col); isolatedKey = model.columns[n.col] || ''; } else view.release();
    $('isolate').setAttribute('aria-pressed', String(view.isolated != null));
    $('isolate').disabled = view.isolated == null && !(n && n.col !== L.DOCK);
    save();
  }
  /** Isolate follows its session, not a column number: it is released when the session leaves (or its column goes to
      another session), and it follows the session when Tidy renumbers the columns. */
  function keepIsolated() {
    if (view.isolated == null) return;
    const col = isolatedKey ? model.columns.indexOf(isolatedKey) : -1;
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
  $('tidy').addEventListener('click', () => { model.tidy(); keepIsolated(); view.dataChanged(); });

  /* ---------- state across reloads: VS Code destroys a hidden tab's page ---------- */

  function readSaved(s) {
    const out = { look: '', themes: {}, kind: '', camera: null, savedCamera: null, isolated: null, isolatedKey: '', spread: false, motion: false, selected: '', scope: null, follow: false };
    if (!s || typeof s !== 'object' || s.v !== 1) return out;
    const camera = c => (c && Number.isFinite(c.yaw) && Number.isFinite(c.pitch) && Number.isFinite(c.distance) && Array.isArray(c.target) && c.target.length === 3 && c.target.every(Number.isFinite)
      ? Object.assign({ yaw: c.yaw, pitch: c.pitch, distance: c.distance, target: c.target.slice() }, Number.isFinite(c.lens) && c.lens > 0 ? { lens: c.lens } : {}) : null);
    if (isLook(s.look)) out.look = s.look;
    // A theme by look: only for a look this page has, and a theme id of the right form (the owner's own come later).
    if (s.themes && typeof s.themes === 'object') for (const [look, theme] of Object.entries(s.themes)) if (isLook(look) && typeof theme === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(theme)) out.themes[look] = theme;
    if (s.kind === 'dark' || s.kind === 'light') out.kind = s.kind;
    out.camera = camera(s.camera); out.savedCamera = camera(s.savedCamera);
    out.isolated = Number.isInteger(s.isolated) ? s.isolated : null;
    out.isolatedKey = out.isolated != null && typeof s.isolatedKey === 'string' && s.isolatedKey.length <= 300 ? s.isolatedKey : '';
    out.spread = s.spread === true; out.motion = s.motion === true;
    out.selected = typeof s.selected === 'string' ? s.selected : '';
    out.scope = typeof s.scope === 'string' ? s.scope : null;
    out.follow = s.follow === true;
    return out;
  }
  let lastSaved = '';
  function save() {
    const c = view.camera, b = view.savedCamera;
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
      follow: early ? saved.follow : view.isolated == null && cameraKey() === framed.key        // the camera still stands where the page framed it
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
    const isoCol = saved.isolatedKey ? model.columns.indexOf(saved.isolatedKey) : saved.isolated != null && model.columns[saved.isolated] != null ? saved.isolated : -1;
    if (saved.isolated != null && isoCol >= 0 && saved.savedCamera) { view.isolated = isoCol; view.savedCamera = saved.savedCamera; isolatedKey = model.columns[isoCol]; if (isoCol !== saved.isolated) view.frame([isoCol]); }
    else if (saved.isolated != null && saved.savedCamera) view.camera = saved.savedCamera;
    // A camera the page had framed itself goes on following new sessions; one the owner had moved stays theirs.
    framed = saved.follow && view.isolated == null ? { key: cameraKey(), cols: [] } : { key: '', cols: model.columnsInUse() };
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
  countLegend(); renderInspector(); renderEmpty(); renderChips(); renderStatus();
  keepClear();
  new ResizeObserver(() => { view.resize(); keepClear(); }).observe(canvas.parentElement);
  const clear = new ResizeObserver(keepClear);
  clear.observe(document.querySelector('.scopes'));
  clear.observe($('view-buttons'));        // its buttons can change width without a resize: a look's font that loads late
  K.watchTheme(document, refreshLook);
  feed.start();

  window.Monitor3D = { view, feed, state, select, chooseLook, chooseTheme, get themes() { return themes; }, get model() { return model; }, get times() { return times; } };      // for the measuring script and the tests
})();
