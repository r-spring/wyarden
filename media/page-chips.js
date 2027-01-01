/* Wyarden 3D monitor, the page: workspace chips, scene filters, pinned sessions, and folder-drawer projection. */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const L = inNode ? require('./layout.js') : root.MonitorLayout;
  const M = inNode ? require('./model.js') : root.MonitorModel;
  const G = inNode ? require('./engine.js') : (root.MonitorEngine || root.MonitorEngineGeometry);

  const DRAWER_TRIGGER = 8, HOT_FILES = 6, SINGLETON_COLLAPSE = 4;
  const VALID_STATUS = ['all', 'active', 'attention'], VALID_PROVIDERS = ['claude', 'codex', 'grok', 'antigravity', 'gemini'];
  const PROVIDER_LABEL = { claude: 'Claude', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity', gemini: 'Gemini' };
  const providerLabel = kind => {
    const e = !inNode && root.MonitorEngine?.PROVIDERS?.[kind];
    if (typeof e === 'string' && e) return e;
    return (e && typeof e === 'object' && typeof e.name === 'string' && e.name) || PROVIDER_LABEL[kind] || kind || 'Agent';
  };
  const normalizeFilters = raw => {
    const f = raw && typeof raw === 'object' ? raw : {};
    return { status: VALID_STATUS.includes(f.status) ? f.status : 'all', providers: [...new Set(Array.isArray(f.providers) ? f.providers.filter(p => VALID_PROVIDERS.includes(p)) : [])], collapseSubagents: f.collapseSubagents === true };
  };
  const normalizePinned = raw => (Array.isArray(raw) ? [...new Set(raw.filter(k => typeof k === 'string' && k.length > 0 && k.length <= 300))].slice(0, 500) : []);
  const activeFilterCount = filters => { const f = normalizeFilters(filters); return (f.status !== 'all' ? 1 : 0) + f.providers.length + (f.collapseSubagents ? 1 : 0); };

  function isSessionActive(s, model) {
    const a = model.nodes.get(s.agentId);
    if (!a || s.ended || a.status === 'done') return false;
    return a.status === 'working' || a.status === 'needs' || !!s.turnOpen || !!(s.calls?.size > 0) || !!(a.wait && a.wait.why !== 'idle');
  }
  function isSessionAttention(s, model) {
    const a = model.nodes.get(s.agentId);
    if (a && (a.status === 'needs' || a.status === 'failed' || (a.failed || 0) > 0 || (a.wait && a.wait.why !== 'idle'))) return true;
    if (Array.isArray(s.failures) && s.failures.length > 0) return true;
    for (const id of s.nodes || []) { const n = model.nodes.get(id); if (n && (n.status === 'failed' || (n.failed || 0) > 0)) return true; }
    return false;
  }
  function matchesSession(s, model, f) {
    const kind = s.kind || model.nodes.get(s.agentId)?.kind || '';
    if (f.providers.length && !f.providers.includes(kind)) return false;
    if (f.status === 'active' && !isSessionActive(s, model)) return false;
    return f.status !== 'attention' || isSessionAttention(s, model);
  }

  function filterModel(sourceModel, rawFilters, rawPinned) {
    if (!sourceModel) return sourceModel;
    const f = normalizeFilters(rawFilters), pinnedList = normalizePinned(rawPinned);
    const filtered = f.status !== 'all' || f.providers.length > 0 || f.collapseSubagents;
    if (!filtered && !pinnedList.length) return sourceModel;
    const pinnedSet = new Set(pinnedList);
    const rawSessions = [...sourceModel.sessions.values()].sort((a, b) => a.col - b.col);
    const ordered = !pinnedList.length ? rawSessions : rawSessions.slice().sort((a, b) => (pinnedSet.has(a.key) ? 0 : 1) - (pinnedSet.has(b.key) ? 0 : 1) || a.col - b.col);
    if (!filtered && !ordered.some((s, i) => s !== rawSessions[i])) return sourceModel;

    const keptSessions = ordered.filter(s => matchesSession(s, sourceModel, f));
    const visibleKeys = new Set(keptSessions.map(s => s.key)), colOfKey = new Map(keptSessions.map((s, col) => [s.key, col]));
    const out = Object.assign(M.create(), {
      rev: sourceModel.rev, now: sourceModel.now, counts: { ...sourceModel.counts },
      leftOut: { ...sourceModel.leftOut }, overflow: new Map(sourceModel.overflow)
    });
    const touchedByVisible = new Map();
    for (const l of sourceModel.links.values()) {
      if (!l.session || !visibleKeys.has(l.session)) continue;
      if (!touchedByVisible.has(l.to)) touchedByVisible.set(l.to, l.session);
      if (!touchedByVisible.has(l.from)) touchedByVisible.set(l.from, l.session);
    }
    const extraBySession = new Map();
    for (const n of sourceModel.nodes.values()) {
      if (n.cls === 'stack') continue;
      if (n.cls === 'mcp') {
        const used = n.usedBy instanceof Set ? [...n.usedBy].filter(k => visibleKeys.has(k)) : [];
        if (used.length || touchedByVisible.has(n.id)) out.nodes.set(n.id, { ...n, usedBy: new Set(used) });
      } else if (n.cls === 'subagent') {
        if (!f.collapseSubagents && visibleKeys.has(n.owner)) out.nodes.set(n.id, { ...n, col: colOfKey.get(n.owner) });
      } else if (n.cls === 'agent' || n.cls === 'tool') {
        if (visibleKeys.has(n.owner)) out.nodes.set(n.id, { ...n, col: colOfKey.get(n.owner) });
      } else if (n.cls === 'resource') {
        if (visibleKeys.has(n.owner)) { out.nodes.set(n.id, { ...n, col: colOfKey.get(n.owner) }); continue; }
        const sharedKey = (n.usedBy instanceof Set && [...n.usedBy].find(k => visibleKeys.has(k))) || touchedByVisible.get(n.id);
        if (!sharedKey) continue;
        const clone = { ...n, owner: sharedKey, col: colOfKey.get(sharedKey), ...(n.usedBy instanceof Set ? { usedBy: new Set([...n.usedBy].filter(k => visibleKeys.has(k))) } : {}) };
        out.nodes.set(n.id, clone);
        if (!extraBySession.has(sharedKey)) extraBySession.set(sharedKey, []);
        extraBySession.get(sharedKey).push(clone);
      }
    }
    keptSessions.forEach((s, newCol) => {
      out.columns[newCol] = s.key;
      const keptNodes = new Set([...s.nodes].filter(id => out.nodes.has(id)).concat((extraBySession.get(s.key) || []).map(x => x.id)));
      const calls = new Map([...s.calls].map(([cid, c]) => [cid, { ...c, links: c.links.slice(), touched: c.touched.filter(tid => out.nodes.has(tid)) }]));
      out.sessions.set(s.key, { ...s, col: newCol, calls, history: s.history.slice(), ...(s.failures ? { failures: s.failures.slice() } : {}),
        ...(s.unobserved instanceof Map ? { unobserved: new Map([...s.unobserved].map(([k, v]) => [k, { ...v }])) } : {}), nodes: keptNodes });
      for (const floor of L.floorsOf(newCol)) {
        const oldCell = sourceModel.cells.get(s.col + '|' + floor), extras = floor === 'resource' ? (extraBySession.get(s.key) || []) : [];
        if (!oldCell && !extras.length) continue;
        const slots = oldCell ? oldCell.slots.map(id => (id != null && out.nodes.has(id) ? id : null)) : new Array(L.SLOTS).fill(null);
        slots[L.STACK_SLOT] = null;
        const cell = { col: newCol, floor, slots, folded: oldCell ? oldCell.folded.filter(id => out.nodes.has(id)) : [], dropped: f.collapseSubagents && floor === 'agent' ? 0 : (oldCell ? oldCell.dropped : 0) };
        for (const extra of extras) {
          extra.folded = false;
          const free = L.slotsFor('resource').find(sl => cell.slots[sl] == null);
          const idx = free !== undefined ? free : cell.slots.findIndex((id, i) => i >= L.SLOTS && id == null);
          extra.slot = idx >= 0 ? idx : cell.slots.length;
          if (idx >= 0) cell.slots[idx] = extra.id; else cell.slots.push(extra.id);
        }
        if (cell.slots.some(id => id != null) || cell.folded.length || cell.dropped) { out.cells.set(newCol + '|' + floor, cell); out.syncStack(cell); }
      }
    });
    const oldDock = sourceModel.cells.get(L.DOCK + '|mcp');
    if (oldDock) {
      const slots = oldDock.slots.map(id => (id != null && out.nodes.has(id) ? id : null));
      slots[L.STACK_SLOT] = null;
      const folded = oldDock.folded.filter(id => out.nodes.has(id)), dropped = keptSessions.length === rawSessions.length ? oldDock.dropped : 0;
      if (slots.some(id => id != null) || folded.length || dropped) {
        const dockCell = { col: L.DOCK, floor: 'mcp', slots, folded, dropped };
        out.cells.set(L.DOCK + '|mcp', dockCell); out.syncStack(dockCell);
      }
    }
    for (const [id, l] of sourceModel.links) if ((!l.session || visibleKeys.has(l.session)) && out.nodes.has(l.from) && out.nodes.has(l.to)) out.links.set(id, { ...l });
    for (const [id, a] of sourceModel.arcs) if (out.nodes.has(a.a) && out.nodes.has(a.b)) out.arcs.set(id, { ...a, paths: a.paths.slice() });
    for (const [pk, who] of sourceModel.writers) {
      const kept = new Map([...who].filter(([k, rid]) => visibleKeys.has(k) && out.nodes.has(rid)));
      if (kept.size) out.writers.set(pk, kept);
    }
    out.structure = sourceModel.structure; out.changed.clear(); out.closed = [];
    return out;
  }

  function groupFileDrawers(sourceModel, openDrawers, options = {}) {
    if (!sourceModel || options.enabled === false) return sourceModel;
    const trigger = Number.isInteger(options.trigger) && options.trigger >= 2 ? options.trigger : DRAWER_TRIGGER;
    const hotLimit = Number.isInteger(options.hot) && options.hot >= 1 ? Math.min(options.hot, trigger) : HOT_FILES;
    const openSet = openDrawers instanceof Set ? openDrawers : new Set(Array.isArray(openDrawers) ? openDrawers : []);
    const groupedCols = [];
    for (const [cellKey, cell] of sourceModel.cells) {
      if (cell.floor !== 'resource') continue;
      const fileNodes = [], otherNodes = [];
      for (let i = 0; i < cell.slots.length; i++) {
        if (i === L.STACK_SLOT || cell.slots[i] == null) continue;
        const n = sourceModel.nodes.get(cell.slots[i]);
        if (!n || n.folded) continue;
        (n.cls === 'resource' && n.kind === 'file' && !n.drawer ? fileNodes : otherNodes).push(n);
      }
      if (fileNodes.length > trigger) groupedCols.push({ cellKey, cell, fileNodes, otherNodes });
    }
    if (!groupedCols.length) return sourceModel;

    const out = Object.create(sourceModel);
    out.nodes = new Map(sourceModel.nodes); out.cells = new Map(sourceModel.cells);
    out.visibleId = id => { const n = out.nodes.get(id); return !n ? null : n.folded ? (n.drawerId || out.stackId(n.col, n.floor)) : id; };
    out.classCounts = () => {
      const counts = { agent: 0, subagent: 0, tool: 0, resource: 0, mcp: 0 };
      for (const n of out.nodes.values()) if (!n.drawer && n.cls in counts) counts[n.cls]++;
      return counts;
    };
    const folderOf = n => (typeof G?.folderOf === 'function' ? G.folderOf(n) : '.');
    const folderColorOf = f => (typeof G?.folderColorOf === 'function' ? G.folderColorOf(f) : '#57a0d3');
    const maxSlots = L.SLOTS + M.STACK_CAP;

    for (const { cellKey, cell, fileNodes, otherNodes } of groupedCols) {
      const col = cell.col, sessionKey = sourceModel.columns[col] || ('col-' + col);
      const hot = [...fileNodes.filter(n => n.open > 0), ...fileNodes.filter(n => !(n.open > 0))].slice(0, hotLimit);
      const hotSet = new Set(hot.map(n => n.id)), byFolder = new Map();
      for (const n of fileNodes) {
        if (hotSet.has(n.id)) continue;
        const f = folderOf(n) || '.';
        if (!byFolder.has(f)) byFolder.set(f, []);
        byFolder.get(f).push(n);
      }
      const drawerSpecs = [], singletons = [];
      for (const [folder, list] of byFolder) if (list.length >= 2) drawerSpecs.push({ folder, list }); else singletons.push(list[0]);
      const standaloneSingletons = singletons.length >= SINGLETON_COLLAPSE ? [] : singletons;
      if (singletons.length >= SINGLETON_COLLAPSE) drawerSpecs.push({ folder: '(other folders)', list: singletons });

      const drawers = [], expandedShelves = [];
      for (const { folder, list } of drawerSpecs) {
        const drawerKey = sessionKey + '|' + folder, id = 'd:' + sessionKey + ':' + folder, isOpen = openSet.has(drawerKey);
        let reads = 0, writes = 0, searches = 0, unknowns = 0, touches = 0, open = 0, editedCount = 0, first = Infinity, last = 0, lastSeq = 0;
        const members = new Map();
        for (const it of list) {
          reads += it.reads || 0; writes += it.writes || 0; searches += it.searches || 0; unknowns += it.unknowns || 0;
          touches += it.touches || 0; open += it.open || 0; if ((it.writes || 0) > 0) editedCount++;
          if (it.first < first) first = it.first; if (it.last > last) last = it.last; if ((it.lastSeq || 0) > lastSeq) lastSeq = it.lastSeq || 0;
          members.set(it.short || it.label, { reads: it.reads || 0, writes: it.writes || 0, searches: it.searches || 0, unknowns: it.unknowns || 0, last: it.last || 0 });
        }
        const fullFolder = folder === '.' ? 'root' : folder === '(other folders)' ? 'other folders' : folder;
        const shortFolder = fullFolder.length > 16 && fullFolder.includes('/') ? '…/' + fullFolder.slice(fullFolder.lastIndexOf('/') + 1) : fullFolder;
        const drawer = {
          id, cls: 'resource', kind: 'file', file: false, drawer: true, drawerKey, drawerOpen: isOpen, drawerItems: list.map(x => x.id),
          folder, folderColor: folderColorOf(folder), group: folder === '(other folders)' ? '(other folders)/' : folder + '/',
          label: fullFolder + ' (' + list.length + ')', short: shortFolder + ' (' + list.length + ')', count: list.length, editedCount,
          col, floor: 'resource', slot: 0, folded: false, owner: sessionKey, status: open > 0 ? 'working' : 'rest', open,
          reads, writes, searches, unknowns, touches, first: Number.isFinite(first) ? first : 0, last, lastSeq, members, more: 0
        };
        drawers.push(drawer); out.nodes.set(id, drawer);
        if (isOpen) expandedShelves.push({ drawer, list });
        else for (const it of list) out.nodes.set(it.id, { ...it, folded: true, slot: -1, drawerId: id, drawerKey, drawerFolder: fullFolder });
      }
      const nextSlots = new Array(L.SLOTS).fill(null);
      nextSlots[L.STACK_SLOT] = cell.slots[L.STACK_SLOT] || null;
      const placeAt = (node, slot, extra) => {
        const clone = node.drawer ? Object.assign(node, { folded: false, slot })
          : !extra && !node.folded && node.slot === slot ? node : { ...node, ...extra, folded: false, slot };
        out.nodes.set(clone.id, clone);
        while (nextSlots.length <= slot) nextSlots.push(null);
        nextSlots[slot] = clone.id;
      };
      const stepSlot = idx => (idx === L.STACK_SLOT ? idx + 1 : idx);
      let cursor = 0;
      for (const n of hot) { cursor = stepSlot(cursor); if (cursor >= maxSlots) break; placeAt(n, cursor++); }
      if (cursor < HOT_FILES) cursor = HOT_FILES;
      for (const n of [...otherNodes, ...standaloneSingletons, ...drawers]) {
        cursor = stepSlot(cursor);
        if (cursor >= maxSlots) {
          if (n.drawer) {
            out.nodes.delete(n.id);
            for (const cid of n.drawerItems || []) { const ch = out.nodes.get(cid); if (ch?.drawerId === n.id) out.nodes.set(cid, { ...ch, drawerId: undefined, drawerKey: undefined, drawerFolder: undefined }); }
          } else out.nodes.set(n.id, { ...n, folded: true, slot: -1 });
          continue;
        }
        placeAt(n, cursor++);
      }
      for (const { drawer, list } of expandedShelves) {
        const aligned = cursor <= L.SLOTS ? L.SLOTS : cursor % 3 === 0 ? cursor : cursor + (3 - cursor % 3);
        if (aligned + list.length <= maxSlots) cursor = aligned;
        for (const it of list) {
          cursor = stepSlot(cursor);
          if (cursor >= maxSlots) { out.nodes.set(it.id, { ...it, folded: true, slot: -1, drawerId: drawer.id, drawerKey: drawer.drawerKey, drawerFolder: drawer.folder }); continue; }
          placeAt(it, cursor++, { fromDrawerId: drawer.id, drawerKey: drawer.drawerKey, drawerFolder: drawer.folder });
        }
      }
      out.cells.set(cellKey, { ...cell, slots: nextSlots });
    }
    return out;
  }

  function MonitorPageChips(P) {
    const { el, plural, setText, state, feed, chips, ELSEWHERE } = P;
    const chipOf = new Map(), countOrNull = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
    function workspaceList() {
      const m = state.workspaces, here = new Set(Array.isArray(m?.here) ? m.here : []), own = typeof m?.own === 'string' ? m.own : '';
      const mine = k => (own ? k === own : here.has(k)), name = w => (typeof w.name === 'string' && w.name ? w.name : w.key);
      return (m ? m.list.filter(w => w && typeof w.key === 'string' && w.key) : [])
        .sort((a, b) => (mine(b.key) - mine(a.key)) || name(a).localeCompare(name(b), undefined, { sensitivity: 'base' }) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        .map(w => ({ key: w.key, name: name(w), here: mine(w.key), sessions: Number(w.sessions) || 0, needs: Number(w.needs) || 0, windows: Number(w.windows) || 0,
          apps: Array.isArray(w.apps) ? w.apps.filter(a => typeof a === 'string' && a) : [], folders: Array.isArray(w.folders) ? w.folders.filter(f => typeof f === 'string' && f) : [] }));
    }
    function chipTitle(w) {
      if (w.key === 'all') return 'Every live session across your Entomatica boards, each counted once';
      if (w.key === ELSEWHERE) return 'Sessions running outside tracked Entomatica boards';
      const lines = [w.name];
      if (w.folders.length > 1 || (w.folders.length === 1 && w.folders[0] !== w.name)) lines.push('Folders: ' + w.folders.join(', ') + '.');
      lines.push(w.apps.length ? 'Open in ' + w.apps.join(', ') + (w.here ? ' (this window).' : '.') : w.here ? 'Active Entomatica board.' : 'Entomatica board.');
      if (state.workspaces?.canFocusWindow) lines.push('Click to filter. Double-click or press Alt+Enter to focus the open window.');
      return lines.join('\n');
    }
    function renderChips() {
      const list = workspaceList(), m = state.workspaces || {}, total = countOrNull(m.total), totalNeeds = countOrNull(m.totalNeeds);
      const entries = [{ key: 'all', name: 'All boards', here: false, apps: [], folders: [], windows: 0,
        sessions: total ?? list.reduce((s, w) => s + w.sessions, 0), needs: totalNeeds ?? list.reduce((s, w) => s + w.needs, 0) }, ...list];
      const ew = m.elsewhere && typeof m.elsewhere === 'object' ? { sessions: countOrNull(m.elsewhere.sessions) || 0, needs: countOrNull(m.elsewhere.needs) || 0 } : null;
      if (ew && (ew.sessions > 0 || m.scope === ELSEWHERE)) entries.push({ key: ELSEWHERE, name: 'Other', here: false, apps: [], folders: [], windows: 0, ...ew });
      const sig = JSON.stringify([m.canFocusWindow, entries.map(w => [w.key, w.name, w.here])]);
      if (sig !== state.chipsSignature) {
        const focused = chips.contains(document.activeElement) ? document.activeElement.dataset.scope : undefined;
        state.chipsSignature = sig; chipOf.clear();
        chips.replaceChildren(...entries.map(w => {
          const button = el('button', 'chip'), count = el('span', 'chip-count'), needs = el('span', 'chip-needs'), note = el('span', 'chip-note');
          const idle = el('span', 'chip-idle');
          button.type = 'button'; button.dataset.scope = w.key; button.append(el('span', 'chip-name', w.name), count, idle, needs, note);
          button.addEventListener('click', e => { if (!(e.detail > 1)) chooseScope(w.key); });
          if (m.canFocusWindow && w.key !== 'all' && w.key !== ELSEWHERE) {
            button.setAttribute('aria-keyshortcuts', 'Alt+Enter');
            const focus = () => feed.post({ type: 'focusWorkspace', scope: w.key });
            button.addEventListener('dblclick', focus);
            button.addEventListener('keydown', e => {
              if (e.altKey && e.key === 'Enter') { e.preventDefault(); if (!e.repeat) focus(); }
            });
          }
          chipOf.set(w.key, { button, count, idle, needs, note }); return button;
        }));
        if (focused && chipOf.has(focused)) chipOf.get(focused).button.focus();
      }
      const shown = typeof state.workspaces?.scope === 'string' ? state.workspaces.scope : state.scope, known = !!state.workspaces;
      for (const w of entries) {
        const chip = chipOf.get(w.key), switching = state.pending === w.key;
        setText(chip.count, known ? String(w.sessions) : ''); chip.count.hidden = !known;
        const idle = countOrNull(m.idleByScope?.[w.key]) || 0;
        setText(chip.idle, idle ? idle + ' idle' : ''); chip.idle.hidden = !idle;
        setText(chip.needs, w.needs ? '▲ ' + (w.needs === 1 ? 'needs you' : w.needs + ' need you') : ''); chip.needs.hidden = !w.needs;
        setText(chip.note, switching ? 'switching…' : ''); chip.note.hidden = !switching;
        chip.button.setAttribute('aria-pressed', String(shown === w.key));
        if (switching) chip.button.setAttribute('aria-busy', 'true'); else chip.button.removeAttribute('aria-busy');
        const label = w.name + (known ? ', ' + plural(w.sessions, 'live session', 'live sessions') : '') +
          (idle ? ', ' + plural(idle, 'idle parent agent', 'idle parent agents') : '') +
          (w.needs ? ', ' + w.needs + ' waiting for you' : '') + (switching ? ', switching' : '');
        if (chip.button.getAttribute('aria-label') !== label) chip.button.setAttribute('aria-label', label);
        const title = chipTitle(w); if (chip.button.title !== title) chip.button.title = title;
      }
      rovingTabs(); renderEnvBadge();
    }
    let envBadge = null;
    function renderEnvBadge() {
      const allow = state.remote?.showHostSummary !== false && state.showHostSummary !== false && state.hub?.showHostSummary !== false;
      const hostEnv = state.hub?.hostEnv, summary = allow ? state.hub?.hostSummary : null;
      const rawLabel = typeof hostEnv?.label === 'string' ? hostEnv.label.trim() : '', strSummary = typeof summary === 'string' ? summary.trim().slice(0, 64) : '';
      const label = (rawLabel || strSummary).slice(0, 40);
      if (!label) { if (envBadge) { envBadge.remove(); envBadge = null; } return; }
      const parent = chips.parentElement;
      if (!envBadge) { envBadge = el('span', 'env-badge'); envBadge.setAttribute('role', 'note'); }
      if (parent) { if (envBadge.parentElement !== parent) parent.insertBefore(envBadge, chips.nextSibling); }
      else if (envBadge.parentElement !== chips) chips.appendChild(envBadge);
      const hs = summary && typeof summary === 'object' ? summary : null;
      const trim = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
      const hubHost = trim(hs?.hubHost, 64), remoteName = trim(hs?.remoteName, 24) || trim(hostEnv?.remote, 24), role = trim(hs?.role, 16), hostInfo = trim(hs?.hostInfo, 48);
      const wsCount = hs && Array.isArray(state.workspaces?.list) ? state.workspaces.list.length : (hs ? countOrNull(hs.workspaces) : null);
      const text = hs && hubHost ? (label + ' · ' + hubHost).slice(0, 64) : rawLabel ? label : strSummary;
      setText(envBadge, text);
      const details = hs ? [hubHost && 'host: ' + hubHost, remoteName && 'remote: ' + remoteName, role && 'role: ' + role,
        wsCount !== null && wsCount + (wsCount === 1 ? ' board' : ' boards'), hostInfo].filter(Boolean) : [];
      const tip = (rawLabel ? 'Running in ' + label + ' — shows Entomatica sessions on this host.' : 'Entomatica host: ' + text) + (details.length ? ' (' + details.join(' · ') + ')' : '');
      if (envBadge.title !== tip) envBadge.title = tip;
      if (envBadge.getAttribute('aria-label') !== tip) envBadge.setAttribute('aria-label', tip);
    }
    function rovingTabs() {
      const buttons = [...chips.querySelectorAll('.chip')];
      const cur = buttons.find(b => b === document.activeElement) || buttons.find(b => b.getAttribute('aria-pressed') === 'true') || buttons[0];
      for (const b of buttons) { const want = b === cur ? '0' : '-1'; if (b.getAttribute('tabindex') !== want) b.setAttribute('tabindex', want); }
    }
    chips.addEventListener('keydown', e => {
      const buttons = [...chips.querySelectorAll('.chip')], at = buttons.indexOf(document.activeElement);
      if (at < 0) return;
      const to = { ArrowRight: (at + 1) % buttons.length, ArrowLeft: (at - 1 + buttons.length) % buttons.length, Home: 0, End: buttons.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault(); buttons[to].focus(); rovingTabs();
    });
    chips.addEventListener('focusin', rovingTabs);
    function chooseScope(key) {
      const shown = typeof state.workspaces?.scope === 'string' ? state.workspaces.scope : state.scope;
      if (key === shown && !state.pending) return;
      feed.post({ type: 'scope', scope: key }); clearPending(); state.pending = key;
      state.pendingTimer = setTimeout(() => { state.pendingTimer = null; state.pending = ''; renderChips(); }, 10000);
      renderChips();
    }
    function clearPending() { if (state.pendingTimer !== null) clearTimeout(state.pendingTimer); state.pendingTimer = null; state.pending = ''; }

    /* ---------- scene filters & pinned sessions ---------- */

    const scopeRow = chips.parentElement, barGroup = typeof document.querySelector === 'function' ? document.querySelector('.bar .group') : null;
    const mkBtn = (cls, text, id) => { const b = el('button', cls, text); b.type = 'button'; if (id) b.id = id; return b; };
    const pinSelected = mkBtn('pin-btn', 'Pin', 'pin-selected');
    pinSelected.hidden = true; pinSelected.setAttribute('aria-pressed', 'false');
    const filterToggle = mkBtn('filter-toggle', '', 'filter-toggle'), filterBadge = el('span', 'filter-badge');
    filterToggle.setAttribute('aria-expanded', 'false'); filterToggle.setAttribute('aria-controls', 'filter-panel');
    filterBadge.hidden = true; filterToggle.append(el('span', 'filter-label', 'Filter'), filterBadge);
    const actions = el('div', 'scopes-actions'); actions.append(pinSelected);
    if (barGroup) { barGroup.insertBefore(filterToggle, P.$('motion') || barGroup.querySelector?.('#settings') || null); actions.hidden = true; }
    else actions.append(filterToggle);
    if (scopeRow) scopeRow.appendChild(actions);

    const filterPanel = el('div', 'filter-panel');
    filterPanel.id = 'filter-panel'; filterPanel.setAttribute('role', 'dialog'); filterPanel.setAttribute('aria-label', 'Scene filters and pinned sessions'); filterPanel.hidden = true;
    const head = el('div', 'filter-head'), resetBtn = mkBtn('filter-reset', 'Reset filters', 'filter-reset');
    resetBtn.hidden = true; head.append(el('h2', '', 'Scene filters'), resetBtn);
    const mkGroup = (label, cls, inner, title = label) => { const g = el('div', 'filter-group' + (cls ? ' ' + cls : '')); g.setAttribute('role', 'group'); g.setAttribute('aria-label', label); g.append(el('span', 'group-name', title), inner); return g; };
    const statusSeg = el('span', 'seg');
    for (const [val, text] of [['all', 'All'], ['active', 'Active'], ['attention', 'Attention']]) { const b = mkBtn('', text); b.dataset.filterStatus = val; statusSeg.append(b); }
    const providerWrap = el('div', 'filter-providers'), allProvBtn = mkBtn('', 'All providers');
    allProvBtn.dataset.filterProvider = 'all'; providerWrap.append(allProvBtn);
    for (const kind of VALID_PROVIDERS) { const b = mkBtn('', providerLabel(kind)); b.dataset.filterProvider = kind; providerWrap.append(b); }
    const subSeg = el('span', 'seg');
    for (const [val, text] of [['show', 'Show subagents'], ['collapse', 'Collapse subagents']]) { const b = mkBtn('', text); b.dataset.filterSubagents = val; subSeg.append(b); }
    const sessionsList = el('div', 'filter-sessions'); sessionsList.id = 'filter-sessions';
    const sessionsGroup = mkGroup('Pinned sessions', 'filter-sessions-group', sessionsList, 'Sessions');
    filterPanel.append(head, mkGroup('Status', '', statusSeg), mkGroup('Providers', '', providerWrap), mkGroup('Subagents', '', subSeg), sessionsGroup);
    (document.body || scopeRow || document.documentElement)?.appendChild(filterPanel);

    function positionFilterPanel() {
      if (filterPanel.hidden || typeof filterToggle.getBoundingClientRect !== 'function') return;
      const r = filterToggle.getBoundingClientRect(), vw = window.innerWidth || 800, pw = filterPanel.offsetWidth || Math.min(340, vw - 16);
      filterPanel.style.top = Math.round(r.bottom + 4) + 'px';
      filterPanel.style.right = Math.max(8, Math.min(Math.max(8, vw - pw - 8), Math.round(vw - r.right))) + 'px';
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('resize', positionFilterPanel);
    function openFilters(open) {
      filterPanel.hidden = !open; filterToggle.setAttribute('aria-expanded', String(open));
      if (!open) return;
      renderFilters(); positionFilterPanel();
      (statusSeg.querySelector('button[aria-pressed="true"]') || statusSeg.querySelector('button'))?.focus();
    }
    const closeFilters = refocus => { if (!filterPanel.hidden) { openFilters(false); if (refocus) filterToggle.focus(); } };
    function selectedSessionKey() {
      const m = P.model || P.rawModel, n = state.selected && m ? m.nodes.get(state.selected) : null;
      if (!n) return '';
      if (n.owner && P.rawModel?.sessions.has(n.owner)) return n.owner;
      return n.cls === 'stack' && n.col !== L.DOCK && m.columns[n.col] ? m.columns[n.col] : '';
    }
    function updatePinSelected() {
      const key = selectedSessionKey(), on = !!key && new Set(state.pinned || []).has(key);
      pinSelected.hidden = !key; if (barGroup) actions.hidden = !key;
      pinSelected.dataset.pinSession = key; pinSelected.setAttribute('aria-pressed', String(on));
      setText(pinSelected, on ? 'Pinned' : 'Pin');
      pinSelected.title = key ? (on ? 'Unpin session from front columns' : 'Pin session to front columns') : '';
    }
    let sessionSignature = '';
    function renderFilterSessions() {
      if (filterPanel.hidden) return;
      const raw = P.rawModel;
      const signature = JSON.stringify([state.pinned, [...(raw?.sessions.values() || [])].map(s => {
        const a = raw.nodes.get(s.agentId);
        return [s.key, s.col, s.kind, a?.title || a?.space || a?.root || s.session, M.isIdleParent(a), P.model?.nodes.has(s.agentId)];
      })]);
      if (signature === sessionSignature) return;
      sessionSignature = signature;
      if (!raw || !raw.sessions.size) { sessionsList.replaceChildren(el('p', 'hint', 'No live sessions.')); return; }
      const focusedKey = sessionsList.contains(document.activeElement) ? document.activeElement.dataset.pinSession || document.activeElement.dataset.selectSession || '' : '';
      const focusedPin = sessionsList.contains(document.activeElement) && document.activeElement.classList.contains('pin-btn');
      const pinnedSet = new Set(state.pinned || []);
      const list = [...raw.sessions.values()].sort((a, b) => (pinnedSet.has(a.key) ? 0 : 1) - (pinnedSet.has(b.key) ? 0 : 1) || a.col - b.col);
      sessionsList.replaceChildren(...list.map(s => {
        const row = el('div', 'filter-session-row'), a = raw.nodes.get(s.agentId);
        const nameBtn = mkBtn('filter-session-name', (s.kind ? providerLabel(s.kind) : 'Agent') + ' · ' + ((a && (a.title || a.space || a.root)) || s.session));
        nameBtn.dataset.selectSession = s.key;
        if (M.isIdleParent(a)) nameBtn.prepend(el('span', 'chip-idle', 'Idle'), ' ');
        const visible = P.model?.nodes.has(s.agentId);
        nameBtn.disabled = !visible; nameBtn.title = visible ? 'Select session in scene' : 'Hidden by active filters';
        nameBtn.addEventListener('click', () => {
          const t = P.model?.nodes.get(s.agentId);
          if (!t) return;
          if (P.view?.isolated != null && t.col !== L.DOCK && t.col !== P.view.isolated) P.setIsolated?.(false);
          P.select(s.agentId, 'scene'); closeFilters(false);
        });
        const pinBtn = mkBtn('pin-btn', pinnedSet.has(s.key) ? 'Pinned' : 'Pin');
        pinBtn.dataset.pinSession = s.key; pinBtn.setAttribute('aria-pressed', String(pinnedSet.has(s.key)));
        pinBtn.addEventListener('click', () => P.togglePin?.(s.key));
        row.append(nameBtn, pinBtn); return row;
      }));
      if (focusedKey) {
        const esc = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(focusedKey) : focusedKey.replace(/["\\]/g, '\\$&');
        sessionsList.querySelector(focusedPin ? `[data-pin-session="${esc}"]` : `[data-select-session="${esc}"]`)?.focus();
      }
    }
    function renderFilters() {
      const f = normalizeFilters(state.filters), count = activeFilterCount(f);
      setText(filterBadge, count ? String(count) : ''); filterBadge.hidden = !count;
      if (count) filterToggle.setAttribute('data-filtered', 'true'); else filterToggle.removeAttribute('data-filtered');
      filterToggle.setAttribute('aria-label', count ? 'Filter scene, ' + count + ' active' : 'Filter scene');
      resetBtn.hidden = !count;
      for (const b of statusSeg.querySelectorAll('button[data-filter-status]')) b.setAttribute('aria-pressed', String(b.dataset.filterStatus === f.status));
      allProvBtn.setAttribute('aria-pressed', String(!f.providers.length));
      for (const b of providerWrap.querySelectorAll('button[data-filter-provider]:not([data-filter-provider="all"])')) b.setAttribute('aria-pressed', String(f.providers.includes(b.dataset.filterProvider)));
      for (const b of subSeg.querySelectorAll('button[data-filter-subagents]')) b.setAttribute('aria-pressed', String((b.dataset.filterSubagents === 'collapse') === f.collapseSubagents));
      updatePinSelected(); renderFilterSessions();
    }
    pinSelected.addEventListener('click', () => { const k = selectedSessionKey(); if (k) P.togglePin?.(k); });
    filterToggle.addEventListener('click', () => openFilters(filterPanel.hidden));
    filterToggle.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' && filterPanel.hidden) { e.preventDefault(); openFilters(true); }
      else if (e.key === 'Escape' && !filterPanel.hidden) { e.preventDefault(); closeFilters(true); }
    });
    resetBtn.addEventListener('click', () => { P.resetFilters?.(); if (!filterPanel.hidden) statusSeg.querySelector('button[data-filter-status="all"]')?.focus(); });
    statusSeg.addEventListener('click', e => { const b = e.target.closest?.('button[data-filter-status]'); if (b) P.setFilters?.({ status: b.dataset.filterStatus }); });
    providerWrap.addEventListener('click', e => {
      const b = e.target.closest?.('button[data-filter-provider]'); if (!b) return;
      const p = b.dataset.filterProvider;
      if (p === 'all') { P.setFilters?.({ providers: [] }); return; }
      const cur = new Set(normalizeFilters(state.filters).providers);
      if (cur.has(p)) cur.delete(p); else cur.add(p);
      P.setFilters?.({ providers: cur.size === VALID_PROVIDERS.length ? [] : [...cur] });
    });
    subSeg.addEventListener('click', e => { const b = e.target.closest?.('button[data-filter-subagents]'); if (b) P.setFilters?.({ collapseSubagents: b.dataset.filterSubagents === 'collapse' }); });
    document.addEventListener?.('pointerdown', e => { if (!filterPanel.hidden && !filterPanel.contains?.(e.target) && !filterToggle.contains?.(e.target)) closeFilters(false); }, true);
    filterPanel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFilters(true); } });
    filterPanel.addEventListener('focusout', e => { if (!filterPanel.hidden && e.relatedTarget && !filterPanel.contains(e.relatedTarget) && !filterToggle.contains(e.relatedTarget)) closeFilters(false); });
    return { renderChips, clearPending, workspaceList, renderEnvBadge, renderFilters, renderFilterSessions, updatePinSelected, closeFilters };
  }

  Object.assign(MonitorPageChips, { filterModel, groupFileDrawers, DRAWER_TRIGGER, HOT_FILES, normalizeFilters, normalizePinned, activeFilterCount, VALID_PROVIDERS });
  if (inNode) module.exports = MonitorPageChips; else root.MonitorPageChips = MonitorPageChips;
})(typeof window === 'undefined' ? globalThis : window);
