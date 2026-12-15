/* Wyarden 3D monitor, the page: the workspace chips, scene filters and pinned sessions. A chip for each open editor
 * window's workspace, one for all of them, and one for the sessions in folders that no window has open. A chip asks the
 * host for a scope and nothing else; the scene changes when the hub's next snapshot comes. Beside the chips sit the
 * scene filter menu and a contextual Pin toggle for the selected session.
 *
 * Split from page.js, which calls MonitorPageChips once, where this section stood, with P, what the page's parts share;
 * it gives back what the page calls. Nothing here runs before that call.
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const L = inNode ? require('./layout.js') : root.MonitorLayout;
  const M = inNode ? require('./model.js') : root.MonitorModel;
  const G = inNode ? require('./engine-geometry.js') : root.MonitorEngineGeometry;

  const DRAWER_TRIGGER = 8;    // group a session's archive files into folder drawers once it exceeds 8 standing files
  const HOT_FILES = 6;         // active front row (rows 0-1, slots 0..5): newest / currently active files stay exposed
  const SINGLETON_COLLAPSE = 4; // collapse standalone 1-file archive folders into "other folders" once >= 4 accumulate

  const VALID_STATUS = ['all', 'active', 'attention'];
  const VALID_PROVIDERS = ['claude', 'codex', 'grok', 'antigravity', 'gemini'];
  const PROVIDER_LABEL = { claude: 'Claude', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity', gemini: 'Gemini' };
  function providerLabel(kind) {
    const engine = !inNode && root.MonitorEngine && root.MonitorEngine.PROVIDERS ? root.MonitorEngine.PROVIDERS[kind] : null;
    if (engine && typeof engine === 'object' && typeof engine.name === 'string' && engine.name) return engine.name;
    return PROVIDER_LABEL[kind] || kind || 'Agent';
  }

  function normalizeFilters(raw) {
    const f = raw && typeof raw === 'object' ? raw : {};
    const providers = Array.isArray(f.providers) ? f.providers.filter(p => VALID_PROVIDERS.includes(p)) : [];
    return {
      status: VALID_STATUS.includes(f.status) ? f.status : 'all',
      providers: [...new Set(providers)],
      collapseSubagents: f.collapseSubagents === true
    };
  }
  function normalizePinned(raw) {
    if (!Array.isArray(raw)) return [];
    return [...new Set(raw.filter(k => typeof k === 'string' && k.length > 0 && k.length <= 300))].slice(0, 500);
  }
  function activeFilterCount(filters) {
    const f = normalizeFilters(filters);
    return (f.status !== 'all' ? 1 : 0) + f.providers.length + (f.collapseSubagents ? 1 : 0);
  }
  function isSessionActive(s, model) {
    const agent = model.nodes.get(s.agentId);
    if (!agent || s.ended || agent.status === 'done') return false;
    return agent.status === 'working' || agent.status === 'needs' || !!s.turnOpen ||
      !!(s.calls && s.calls.size > 0) || !!(agent.wait && agent.wait.why !== 'idle');
  }
  function isSessionAttention(s, model) {
    const agent = model.nodes.get(s.agentId);
    if (agent && (agent.status === 'needs' || (agent.wait && agent.wait.why !== 'idle'))) return true;
    if (agent && (agent.status === 'failed' || (agent.failed || 0) > 0)) return true;
    if (Array.isArray(s.failures) && s.failures.length > 0) return true;
    if (s.nodes) {
      for (const id of s.nodes) {
        const n = model.nodes.get(id);
        if (n && (n.status === 'failed' || (n.failed || 0) > 0)) return true;
      }
    }
    return false;
  }
  function matchesSession(s, model, f) {
    const agent = model.nodes.get(s.agentId);
    const kind = s.kind || agent?.kind || '';
    if (f.providers.length && !f.providers.includes(kind)) return false;
    if (f.status === 'active' && !isSessionActive(s, model)) return false;
    if (f.status === 'attention' && !isSessionAttention(s, model)) return false;
    return true;
  }

  /**
   * Non-destructive scene projection: filters sessions/nodes and anchors pinned sessions first in column order
   * without mutating `sourceModel`. Returns `sourceModel` unchanged when no filter or pin reordering applies.
   */
  function filterModel(sourceModel, rawFilters, rawPinned) {
    if (!sourceModel) return sourceModel;
    const f = normalizeFilters(rawFilters);
    const pinnedList = normalizePinned(rawPinned);
    const filtered = f.status !== 'all' || f.providers.length > 0 || f.collapseSubagents;
    if (!filtered && !pinnedList.length) return sourceModel;
    const pinnedSet = new Set(pinnedList);
    const rawSessions = [...sourceModel.sessions.values()].sort((a, b) => a.col - b.col);
    const ordered = !pinnedList.length ? rawSessions : rawSessions.slice().sort((a, b) => {
      const pa = pinnedSet.has(a.key) ? 0 : 1, pb = pinnedSet.has(b.key) ? 0 : 1;
      return (pa - pb) || (a.col - b.col);
    });
    const reordered = ordered.some((s, i) => s !== rawSessions[i]);
    if (!filtered && !reordered) return sourceModel;

    const keptSessions = ordered.filter(s => matchesSession(s, sourceModel, f));
    const visibleKeys = new Set(keptSessions.map(s => s.key));
    const colOfKey = new Map();
    keptSessions.forEach((s, col) => colOfKey.set(s.key, col));

    const out = M.create();
    out.rev = sourceModel.rev;
    out.now = sourceModel.now;
    out.counts = { ...sourceModel.counts };
    out.leftOut = { ...sourceModel.leftOut };
    out.overflow = new Map(sourceModel.overflow);

    // Pre-scan links and resource sharing so shared resources and active MCP servers survive if a visible session touches them.
    const touchedByVisible = new Map(); // nodeId -> first visible session key
    for (const link of sourceModel.links.values()) {
      if (!link.session || !visibleKeys.has(link.session)) continue;
      if (!touchedByVisible.has(link.to)) touchedByVisible.set(link.to, link.session);
      if (!touchedByVisible.has(link.from)) touchedByVisible.set(link.from, link.session);
    }

    const extraBySession = new Map(); // sessionKey -> [node] for shared resources whose nominal owner was filtered out
    for (const n of sourceModel.nodes.values()) {
      if (n.cls === 'stack') continue;
      if (n.cls === 'mcp') {
        const used = n.usedBy instanceof Set ? [...n.usedBy].filter(k => visibleKeys.has(k)) : [];
        if (!used.length && !touchedByVisible.has(n.id)) continue;
        out.nodes.set(n.id, { ...n, usedBy: new Set(used) });
        continue;
      }
      if (n.cls === 'subagent') {
        if (f.collapseSubagents || !visibleKeys.has(n.owner)) continue;
        out.nodes.set(n.id, { ...n, col: colOfKey.get(n.owner) });
        continue;
      }
      if (n.cls === 'agent' || n.cls === 'tool') {
        if (!visibleKeys.has(n.owner)) continue;
        out.nodes.set(n.id, { ...n, col: colOfKey.get(n.owner) });
        continue;
      }
      if (n.cls === 'resource') {
        if (visibleKeys.has(n.owner)) {
          out.nodes.set(n.id, { ...n, col: colOfKey.get(n.owner) });
          continue;
        }
        const sharedKey = (n.usedBy instanceof Set && [...n.usedBy].find(k => visibleKeys.has(k))) || touchedByVisible.get(n.id);
        if (!sharedKey) continue;
        const clone = { ...n, owner: sharedKey, col: colOfKey.get(sharedKey) };
        if (n.usedBy instanceof Set) clone.usedBy = new Set([...n.usedBy].filter(k => visibleKeys.has(k)));
        out.nodes.set(n.id, clone);
        if (!extraBySession.has(sharedKey)) extraBySession.set(sharedKey, []);
        extraBySession.get(sharedKey).push(clone);
      }
    }

    keptSessions.forEach((s, newCol) => {
      out.columns[newCol] = s.key;
      const keptNodes = new Set();
      for (const id of s.nodes) if (out.nodes.has(id)) keptNodes.add(id);
      for (const extra of extraBySession.get(s.key) || []) keptNodes.add(extra.id);
      const calls = new Map();
      for (const [cid, c] of s.calls) {
        calls.set(cid, { ...c, links: c.links.slice(), touched: c.touched.filter(tid => out.nodes.has(tid)) });
      }
      out.sessions.set(s.key, {
        ...s,
        col: newCol,
        calls,
        history: s.history.slice(),
        ...(s.failures ? { failures: s.failures.slice() } : {}),
        nodes: keptNodes
      });

      for (const floor of L.floorsOf(newCol)) {
        const oldCell = sourceModel.cells.get(s.col + '|' + floor);
        const extras = floor === 'resource' ? (extraBySession.get(s.key) || []) : [];
        if (!oldCell && !extras.length) continue;
        const slots = oldCell ? oldCell.slots.map(id => (id != null && out.nodes.has(id) ? id : null)) : new Array(L.SLOTS).fill(null);
        slots[L.STACK_SLOT] = null;
        const folded = oldCell ? oldCell.folded.filter(id => out.nodes.has(id)) : [];
        const dropped = f.collapseSubagents && floor === 'agent' ? 0 : (oldCell ? oldCell.dropped : 0);
        const cell = { col: newCol, floor, slots, folded, dropped };
        for (const extra of extras) {
          extra.folded = false;
          const free = L.slotsFor('resource').find(slot => cell.slots[slot] == null);
          if (free !== undefined) { extra.slot = free; cell.slots[free] = extra.id; }
          else {
            const vacant = cell.slots.findIndex((id, i) => i >= L.SLOTS && id == null);
            if (vacant >= 0) { extra.slot = vacant; cell.slots[vacant] = extra.id; }
            else { extra.slot = cell.slots.length; cell.slots.push(extra.id); }
          }
        }
        if (cell.slots.some(id => id != null) || cell.folded.length || cell.dropped) {
          out.cells.set(newCol + '|' + floor, cell);
          out.syncStack(cell);
        }
      }
    });

    const oldDock = sourceModel.cells.get(L.DOCK + '|mcp');
    if (oldDock) {
      const slots = oldDock.slots.map(id => (id != null && out.nodes.has(id) ? id : null));
      slots[L.STACK_SLOT] = null;
      const folded = oldDock.folded.filter(id => out.nodes.has(id));
      const dropped = keptSessions.length === rawSessions.length ? oldDock.dropped : 0;
      if (slots.some(id => id != null) || folded.length || dropped) {
        const dockCell = { col: L.DOCK, floor: 'mcp', slots, folded, dropped };
        out.cells.set(L.DOCK + '|mcp', dockCell);
        out.syncStack(dockCell);
      }
    }

    for (const [id, link] of sourceModel.links) {
      if ((!link.session || visibleKeys.has(link.session)) && out.nodes.has(link.from) && out.nodes.has(link.to)) {
        out.links.set(id, { ...link });
      }
    }
    for (const [id, arc] of sourceModel.arcs) {
      if (out.nodes.has(arc.a) && out.nodes.has(arc.b)) out.arcs.set(id, { ...arc, paths: arc.paths.slice() });
    }
    for (const [pathKey, who] of sourceModel.writers) {
      const kept = new Map();
      for (const [k, resId] of who) if (visibleKeys.has(k) && out.nodes.has(resId)) kept.set(k, resId);
      if (kept.size) out.writers.set(pathKey, kept);
    }

    out.structure = sourceModel.structure;
    out.changed = new Set();
    out.closed = [];
    return out;
  }

  /**
   * Combo 1 (Active Front Row + Collapsible Folder Drawers):
   * Non-destructive scene projection for large multi-file jobs. When a column has more than `DRAWER_TRIGGER` standing
   * file resources, the hottest `HOT_FILES` stay individually in the front two rows (slots 0..5) while older files
   * collapse by folder into compact 3D Folder Drawers right behind them. Expanding a drawer fans its files out into a
   * dedicated folder shelf behind the drawer row without disturbing the drawer slots.
   * Collapsed files remain in `out.nodes` with `folded: true` and `drawerId` so `Ctrl+F`, call links, clash arcs, and
   * session summaries stay complete while `sourceModel` is never mutated.
   */
  function groupFileDrawers(sourceModel, openDrawers, options = {}) {
    if (!sourceModel || options.enabled === false) return sourceModel;
    const trigger = Number.isInteger(options.trigger) && options.trigger >= 2 ? options.trigger : DRAWER_TRIGGER;
    const hotLimit = Number.isInteger(options.hot) && options.hot >= 1 ? Math.min(options.hot, trigger) : HOT_FILES;
    const openSet = openDrawers instanceof Set ? openDrawers : new Set(Array.isArray(openDrawers) ? openDrawers : []);

    /** @type {Array<{ cellKey: string, cell: any, fileNodes: any[], otherNodes: any[] }>} */
    const groupedCols = [];
    for (const [cellKey, cell] of sourceModel.cells) {
      if (cell.floor !== 'resource') continue;
      const fileNodes = [], otherNodes = [];
      for (let i = 0; i < cell.slots.length; i++) {
        if (i === L.STACK_SLOT) continue;
        const id = cell.slots[i];
        if (id == null) continue;
        const n = sourceModel.nodes.get(id);
        if (!n || n.folded) continue;
        if (n.cls === 'resource' && n.kind === 'file' && !n.drawer) fileNodes.push(n);
        else otherNodes.push(n);
      }
      if (fileNodes.length > trigger) groupedCols.push({ cellKey, cell, fileNodes, otherNodes });
    }
    if (!groupedCols.length) return sourceModel;

    const out = Object.create(sourceModel);
    out.nodes = new Map(sourceModel.nodes);
    out.cells = new Map(sourceModel.cells);
    out.visibleId = id => {
      const n = out.nodes.get(id);
      return !n ? null : n.folded ? (n.drawerId || out.stackId(n.col, n.floor)) : id;
    };
    out.classCounts = () => {
      const counts = { agent: 0, subagent: 0, tool: 0, resource: 0, mcp: 0 };
      for (const n of out.nodes.values()) if (!n.drawer && n.cls in counts) counts[n.cls]++;
      return counts;
    };

    const folderOf = n => (G && typeof G.folderOf === 'function' ? G.folderOf(n) : '.');
    const folderColorOf = f => (G && typeof G.folderColorOf === 'function' ? G.folderColorOf(f) : '#57a0d3');
    const maxSlots = L.SLOTS + M.STACK_CAP;

    for (const { cellKey, cell, fileNodes, otherNodes } of groupedCols) {
      const col = cell.col;
      const sessionKey = sourceModel.columns[col] || ('col-' + col);

      // 1. Active Front Row: currently open files first, then most recently active files up to `hotLimit`.
      const hot = [];
      const hotSet = new Set();
      for (const n of fileNodes) {
        if (hot.length >= hotLimit) break;
        if (n.open > 0) { hot.push(n); hotSet.add(n.id); }
      }
      for (const n of fileNodes) {
        if (hot.length >= hotLimit) break;
        if (!hotSet.has(n.id)) { hot.push(n); hotSet.add(n.id); }
      }
      const archiveFiles = fileNodes.filter(n => !hotSet.has(n.id));

      // 2. Group archive files by folder in order of most recent folder activity.
      const byFolder = new Map();
      for (const n of archiveFiles) {
        const folder = folderOf(n) || '.';
        let list = byFolder.get(folder);
        if (!list) { list = []; byFolder.set(folder, list); }
        list.push(n);
      }

      const drawerSpecs = [];
      const singletons = [];
      for (const [folder, list] of byFolder) {
        if (list.length >= 2) drawerSpecs.push({ folder, list });
        else singletons.push(list[0]);
      }
      const standaloneSingletons = singletons.length >= SINGLETON_COLLAPSE ? [] : singletons;
      if (singletons.length >= SINGLETON_COLLAPSE) {
        drawerSpecs.push({ folder: '(other folders)', list: singletons });
      }

      // 3. Create Folder Drawer nodes and prepare open-shelf vs. collapsed children.
      const drawers = [];
      const expandedShelves = [];
      for (const { folder, list } of drawerSpecs) {
        const drawerKey = sessionKey + '|' + folder;
        const id = 'd:' + sessionKey + ':' + folder;
        const isOpen = openSet.has(drawerKey);
        let reads = 0, writes = 0, searches = 0, unknowns = 0, touches = 0, open = 0, editedCount = 0;
        let first = Infinity, last = 0, lastSeq = 0;
        const members = new Map();
        for (const item of list) {
          reads += item.reads || 0;
          writes += item.writes || 0;
          searches += item.searches || 0;
          unknowns += item.unknowns || 0;
          touches += item.touches || 0;
          open += item.open || 0;
          if ((item.writes || 0) > 0) editedCount++;
          if (item.first < first) first = item.first;
          if (item.last > last) last = item.last;
          if ((item.lastSeq || 0) > lastSeq) lastSeq = item.lastSeq || 0;
          members.set(item.short || item.label, {
            reads: item.reads || 0, writes: item.writes || 0, searches: item.searches || 0,
            unknowns: item.unknowns || 0, last: item.last || 0
          });
        }
        const fullFolder = folder === '.' ? 'root' : folder === '(other folders)' ? 'other folders' : folder;
        const shortFolder = fullFolder.length > 16 && fullFolder.includes('/')
          ? '…/' + fullFolder.slice(fullFolder.lastIndexOf('/') + 1)
          : fullFolder;
        const drawer = {
          id, cls: 'resource', kind: 'file', file: false, drawer: true,
          drawerKey, drawerOpen: isOpen, drawerItems: list.map(x => x.id),
          folder, folderColor: folderColorOf(folder),
          group: folder === '(other folders)' ? '(other folders)/' : folder + '/',
          label: fullFolder + ' (' + list.length + ')',
          short: shortFolder + ' (' + list.length + ')',
          count: list.length, editedCount,
          col, floor: 'resource', slot: 0, folded: false, owner: sessionKey,
          status: open > 0 ? 'working' : 'rest', open,
          reads, writes, searches, unknowns, touches,
          first: Number.isFinite(first) ? first : 0, last, lastSeq,
          members, more: 0
        };
        drawers.push(drawer);
        out.nodes.set(id, drawer);

        if (isOpen) {
          expandedShelves.push({ drawer, list });
        } else {
          for (const item of list) {
            out.nodes.set(item.id, { ...item, folded: true, slot: -1, drawerId: id, drawerKey, drawerFolder: fullFolder });
          }
        }
      }

      // 4. Assign slots: Active Front Row (0..5), Archive Dock (6, 7, 9..), then Expanded Shelf rows cleanly below.
      const nextSlots = new Array(L.SLOTS).fill(null);
      nextSlots[L.STACK_SLOT] = cell.slots[L.STACK_SLOT] || null;
      const placeAt = (node, slot) => {
        // Keep the source identity (and its cached geometry) for unchanged slots.
        const clone = node.drawer || (!node.folded && node.slot === slot) ? node : { ...node, folded: false, slot };
        if (node.drawer) node.slot = slot;
        out.nodes.set(clone.id, clone);
        while (nextSlots.length <= slot) nextSlots.push(null);
        nextSlots[slot] = clone.id;
      };
      const nextSlot = idx => (idx === L.STACK_SLOT ? idx + 1 : idx);

      let cursor = 0;
      for (const n of hot) {
        cursor = nextSlot(cursor);
        if (cursor >= maxSlots) break;
        placeAt(n, cursor);
        cursor++;
      }

      if (cursor < HOT_FILES) cursor = HOT_FILES; // starts at row 2 (slot 6) directly behind the Active Front Row
      for (const n of [...otherNodes, ...standaloneSingletons, ...drawers]) {
        cursor = nextSlot(cursor);
        if (cursor >= maxSlots) {
          if (n.drawer) {
            out.nodes.delete(n.id);
            for (const cid of n.drawerItems || []) {
              const child = out.nodes.get(cid);
              if (child && child.drawerId === n.id) out.nodes.set(cid, { ...child, drawerId: undefined, drawerKey: undefined, drawerFolder: undefined });
            }
          } else {
            out.nodes.set(n.id, { ...n, folded: true, slot: -1 });
          }
          continue;
        }
        placeAt(n, cursor);
        cursor++;
      }

      for (const { drawer, list } of expandedShelves) {
        // Align each open folder shelf cleanly to its own 3-wide row when space allows so its 3D frame never collides with drawers.
        const aligned = cursor <= L.SLOTS ? L.SLOTS : (cursor % 3 === 0 ? cursor : cursor + (3 - (cursor % 3)));
        if (aligned + list.length <= maxSlots) cursor = aligned;
        for (const item of list) {
          cursor = nextSlot(cursor);
          if (cursor >= maxSlots) {
            out.nodes.set(item.id, { ...item, folded: true, slot: -1, drawerId: drawer.id, drawerKey: drawer.drawerKey, drawerFolder: drawer.folder });
            continue;
          }
          const clone = { ...item, folded: false, slot: cursor, fromDrawerId: drawer.id, drawerKey: drawer.drawerKey, drawerFolder: drawer.folder };
          out.nodes.set(clone.id, clone);
          while (nextSlots.length <= cursor) nextSlots.push(null);
          nextSlots[cursor] = clone.id;
          cursor++;
        }
      }

      out.cells.set(cellKey, { ...cell, slots: nextSlots });
    }
    return out;
  }

  function MonitorPageChips(P) {
    const { el, plural, setText, state, feed, chips, ELSEWHERE } = P;
    const SWITCH_MS = 10000;          // how long a chip says "switching…" when the hub does not answer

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
      renderEnvBadge();
    }
    /* Subtle pill beside the workspace chips when the extension runs on a remote host (WSL, SSH, Container, etc.).
       Omitted completely on local windows so the bar stays unchanged. */
    let envBadge = null;
    function renderEnvBadge() {
      const hostEnv = state.hub && state.hub.hostEnv;
      const raw = hostEnv && typeof hostEnv.label === 'string' ? hostEnv.label.trim() : '';
      const label = raw.slice(0, 40);
      if (!label) {
        if (envBadge) { envBadge.remove(); envBadge = null; }
        return;
      }
      const parent = chips.parentElement;
      if (!envBadge) {
        envBadge = el('span', 'env-badge');
        envBadge.setAttribute('role', 'note');
      }
      if (parent) {
        if (envBadge.parentElement !== parent) parent.insertBefore(envBadge, chips.nextSibling);
      } else if (envBadge.parentElement !== chips) {
        chips.appendChild(envBadge);
      }
      const summaryAllowed = !(state.remote && state.remote.showHostSummary === false) &&
        state.showHostSummary !== false &&
        !(state.hub && state.hub.showHostSummary === false);
      const hs = summaryAllowed && state.hub && state.hub.hostSummary && typeof state.hub.hostSummary === 'object' ? state.hub.hostSummary : null;
      const hubHost = hs && typeof hs.hubHost === 'string' ? hs.hubHost.trim().slice(0, 64) : '';
      const remoteName = hs && typeof hs.remoteName === 'string' ? hs.remoteName.trim().slice(0, 24)
        : (hostEnv && typeof hostEnv.remote === 'string' ? hostEnv.remote.trim().slice(0, 24) : '');
      const role = hs && typeof hs.role === 'string' ? hs.role.trim().slice(0, 16) : '';
      const wsCount = hs && state.workspaces && Array.isArray(state.workspaces.list)
        ? state.workspaces.list.length
        : (hs && typeof hs.workspaces === 'number' && Number.isFinite(hs.workspaces) && hs.workspaces >= 0 ? hs.workspaces : null);
      const hostInfo = hs && typeof hs.hostInfo === 'string' ? hs.hostInfo.trim().slice(0, 48) : '';
      const badgeText = hs && hubHost ? (label + ' · ' + hubHost).slice(0, 64) : label;
      setText(envBadge, badgeText);
      const baseTip = 'Running in ' + label + ' — shows sessions on this remote host. Local editor windows use a separate hub.';
      const detailParts = [];
      if (hs) {
        if (hubHost) detailParts.push('host: ' + hubHost);
        if (remoteName) detailParts.push('remote: ' + remoteName);
        if (role) detailParts.push('role: ' + role);
        if (wsCount !== null) detailParts.push(wsCount + ' ' + (wsCount === 1 ? 'workspace' : 'workspaces'));
        if (hostInfo) detailParts.push(hostInfo);
      }
      const tip = detailParts.length ? baseTip + ' (' + detailParts.join(' · ') + ')' : baseTip;
      if (envBadge.title !== tip) envBadge.title = tip;
      if (envBadge.getAttribute('aria-label') !== tip) envBadge.setAttribute('aria-label', tip);
    }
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

    /* ---------- compact scene filters & pinned sessions ---------- */

    const scopeRow = chips.parentElement;
    const barGroup = typeof document.querySelector === 'function' ? document.querySelector('.bar .group') : null;
    const pinSelected = el('button', 'pin-btn');
    pinSelected.type = 'button'; pinSelected.id = 'pin-selected'; pinSelected.hidden = true;
    pinSelected.setAttribute('aria-pressed', 'false');
    setText(pinSelected, 'Pin');

    const filterToggle = el('button', 'filter-toggle');
    filterToggle.type = 'button'; filterToggle.id = 'filter-toggle';
    filterToggle.setAttribute('aria-expanded', 'false');
    filterToggle.setAttribute('aria-controls', 'filter-panel');
    const filterLabel = el('span', 'filter-label', 'Filter');
    const filterBadge = el('span', 'filter-badge');
    filterBadge.hidden = true;
    filterToggle.append(filterLabel, filterBadge);

    const actions = el('div', 'scopes-actions');
    actions.append(pinSelected);
    if (barGroup) {
      const motionBtn = P.$('motion') || barGroup.querySelector?.('#settings') || null;
      barGroup.insertBefore(filterToggle, motionBtn);
      actions.hidden = true;
    } else {
      actions.append(filterToggle);
    }
    if (scopeRow) scopeRow.appendChild(actions);

    const filterPanel = el('div', 'filter-panel');
    filterPanel.id = 'filter-panel';
    filterPanel.setAttribute('role', 'dialog');
    filterPanel.setAttribute('aria-label', 'Scene filters and pinned sessions');
    filterPanel.hidden = true;

    const head = el('div', 'filter-head');
    const title = el('h2', '', 'Scene filters');
    const resetBtn = el('button', 'filter-reset', 'Reset filters');
    resetBtn.type = 'button'; resetBtn.id = 'filter-reset'; resetBtn.hidden = true;
    head.append(title, resetBtn);

    const statusGroup = el('div', 'filter-group');
    statusGroup.setAttribute('role', 'group'); statusGroup.setAttribute('aria-label', 'Status');
    const statusSeg = el('span', 'seg');
    for (const [val, text] of [['all', 'All'], ['active', 'Active'], ['attention', 'Attention']]) {
      const b = el('button', '', text); b.type = 'button'; b.dataset.filterStatus = val;
      statusSeg.append(b);
    }
    statusGroup.append(el('span', 'group-name', 'Status'), statusSeg);

    const providerGroup = el('div', 'filter-group');
    providerGroup.setAttribute('role', 'group'); providerGroup.setAttribute('aria-label', 'Providers');
    const providerWrap = el('div', 'filter-providers');
    const allProvBtn = el('button', '', 'All providers');
    allProvBtn.type = 'button'; allProvBtn.dataset.filterProvider = 'all';
    providerWrap.append(allProvBtn);
    for (const kind of VALID_PROVIDERS) {
      const b = el('button', '', providerLabel(kind)); b.type = 'button'; b.dataset.filterProvider = kind;
      providerWrap.append(b);
    }
    providerGroup.append(el('span', 'group-name', 'Providers'), providerWrap);

    const subGroup = el('div', 'filter-group');
    subGroup.setAttribute('role', 'group'); subGroup.setAttribute('aria-label', 'Subagents');
    const subSeg = el('span', 'seg');
    for (const [val, text] of [['show', 'Show subagents'], ['collapse', 'Collapse subagents']]) {
      const b = el('button', '', text); b.type = 'button'; b.dataset.filterSubagents = val;
      subSeg.append(b);
    }
    subGroup.append(el('span', 'group-name', 'Subagents'), subSeg);

    const sessionsGroup = el('div', 'filter-group filter-sessions-group');
    sessionsGroup.setAttribute('role', 'group'); sessionsGroup.setAttribute('aria-label', 'Pinned sessions');
    const sessionsList = el('div', 'filter-sessions');
    sessionsList.id = 'filter-sessions';
    sessionsGroup.append(el('span', 'group-name', 'Sessions'), sessionsList);

    filterPanel.append(head, statusGroup, providerGroup, subGroup, sessionsGroup);
    const panelHost = document.body || scopeRow || document.documentElement;
    if (panelHost) panelHost.appendChild(filterPanel);

    function positionFilterPanel() {
      if (filterPanel.hidden || typeof filterToggle.getBoundingClientRect !== 'function') return;
      const r = filterToggle.getBoundingClientRect();
      const vw = window.innerWidth || 800;
      const panelW = filterPanel.offsetWidth || Math.min(340, vw - 16);
      const maxRight = Math.max(8, vw - panelW - 8);
      filterPanel.style.top = Math.round(r.bottom + 4) + 'px';
      filterPanel.style.right = Math.max(8, Math.min(maxRight, Math.round(vw - r.right))) + 'px';
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('resize', positionFilterPanel);
    function openFilters(open) {
      filterPanel.hidden = !open;
      filterToggle.setAttribute('aria-expanded', String(open));
      if (!open) return;
      renderFilters();
      positionFilterPanel();
      const first = statusSeg.querySelector('button[aria-pressed="true"]') || statusSeg.querySelector('button');
      if (first) first.focus();
    }
    function closeFilters(refocus) {
      if (filterPanel.hidden) return;
      openFilters(false);
      if (refocus) filterToggle.focus();
    }

    function selectedSessionKey() {
      const m = P.model || P.rawModel;
      const n = state.selected && m ? m.nodes.get(state.selected) : null;
      if (!n) return '';
      if (n.owner && P.rawModel?.sessions.has(n.owner)) return n.owner;
      if (n.cls === 'stack' && n.col !== L.DOCK && m.columns[n.col]) return m.columns[n.col];
      return '';
    }
    function updatePinSelected() {
      const key = selectedSessionKey();
      const pinnedSet = new Set(state.pinned || []);
      const on = !!key && pinnedSet.has(key);
      pinSelected.hidden = !key;
      if (barGroup) actions.hidden = !key;
      pinSelected.dataset.pinSession = key;
      pinSelected.setAttribute('aria-pressed', String(on));
      setText(pinSelected, on ? 'Pinned' : 'Pin');
      pinSelected.title = key ? (on ? 'Unpin session from front columns' : 'Pin session to front columns') : '';
    }
    function sessionDisplayName(s, raw) {
      const a = raw.nodes.get(s.agentId);
      const who = s.kind ? providerLabel(s.kind) : 'Agent';
      const detail = (a && (a.title || a.space || a.root)) || s.session;
      return who + ' · ' + detail;
    }
    function renderFilterSessions() {
      const raw = P.rawModel;
      if (!raw || !raw.sessions.size) {
        sessionsList.replaceChildren(el('p', 'hint', 'No live sessions.'));
        return;
      }
      const focusedKey = sessionsList.contains(document.activeElement) ? document.activeElement.dataset.pinSession || document.activeElement.dataset.selectSession || '' : '';
      const focusedPin = sessionsList.contains(document.activeElement) && document.activeElement.classList.contains('pin-btn');
      const pinnedSet = new Set(state.pinned || []);
      const list = [...raw.sessions.values()].sort((a, b) => {
        const pa = pinnedSet.has(a.key) ? 0 : 1, pb = pinnedSet.has(b.key) ? 0 : 1;
        return (pa - pb) || (a.col - b.col);
      });
      const rows = list.map(s => {
        const row = el('div', 'filter-session-row');
        const nameBtn = el('button', 'filter-session-name', sessionDisplayName(s, raw));
        nameBtn.type = 'button'; nameBtn.dataset.selectSession = s.key;
        const visible = P.model?.nodes.has(s.agentId);
        nameBtn.disabled = !visible;
        nameBtn.title = visible ? 'Select session in scene' : 'Hidden by active filters';
        nameBtn.addEventListener('click', () => {
          const target = P.model?.nodes.get(s.agentId);
          if (target) {
            if (P.view?.isolated != null && target.col !== L.DOCK && target.col !== P.view.isolated) P.setIsolated?.(false);
            P.select(s.agentId, 'scene');
            closeFilters(false);
          }
        });
        const pinBtn = el('button', 'pin-btn', pinnedSet.has(s.key) ? 'Pinned' : 'Pin');
        pinBtn.type = 'button'; pinBtn.dataset.pinSession = s.key;
        pinBtn.setAttribute('aria-pressed', String(pinnedSet.has(s.key)));
        pinBtn.addEventListener('click', () => P.togglePin?.(s.key));
        row.append(nameBtn, pinBtn);
        return row;
      });
      sessionsList.replaceChildren(...rows);
      if (focusedKey) {
        const esc = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(focusedKey) : focusedKey.replace(/["\\]/g, '\\$&');
        const sel = focusedPin ? `[data-pin-session="${esc}"]` : `[data-select-session="${esc}"]`;
        sessionsList.querySelector(sel)?.focus();
      }
    }
    function renderFilters() {
      const f = normalizeFilters(state.filters);
      const count = activeFilterCount(f);
      setText(filterBadge, count ? String(count) : '');
      filterBadge.hidden = !count;
      if (count) filterToggle.setAttribute('data-filtered', 'true'); else filterToggle.removeAttribute('data-filtered');
      filterToggle.setAttribute('aria-label', count ? 'Filter scene, ' + count + ' active' : 'Filter scene');
      resetBtn.hidden = !count;

      for (const b of statusSeg.querySelectorAll('button[data-filter-status]')) {
        b.setAttribute('aria-pressed', String(b.dataset.filterStatus === f.status));
      }
      allProvBtn.setAttribute('aria-pressed', String(f.providers.length === 0));
      for (const b of providerWrap.querySelectorAll('button[data-filter-provider]:not([data-filter-provider="all"])')) {
        b.setAttribute('aria-pressed', String(f.providers.includes(b.dataset.filterProvider)));
      }
      for (const b of subSeg.querySelectorAll('button[data-filter-subagents]')) {
        b.setAttribute('aria-pressed', String((b.dataset.filterSubagents === 'collapse') === f.collapseSubagents));
      }
      updatePinSelected();
      if (!filterPanel.hidden) renderFilterSessions();
    }

    pinSelected.addEventListener('click', () => {
      const key = selectedSessionKey();
      if (key) P.togglePin?.(key);
    });
    filterToggle.addEventListener('click', () => openFilters(filterPanel.hidden));
    filterToggle.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' && filterPanel.hidden) { e.preventDefault(); openFilters(true); }
      else if (e.key === 'Escape' && !filterPanel.hidden) { e.preventDefault(); closeFilters(true); }
    });
    resetBtn.addEventListener('click', () => {
      P.resetFilters?.();
      if (!filterPanel.hidden) statusSeg.querySelector('button[data-filter-status="all"]')?.focus();
    });
    statusSeg.addEventListener('click', e => {
      const b = e.target.closest ? e.target.closest('button[data-filter-status]') : null;
      if (!b) return;
      P.setFilters?.({ status: b.dataset.filterStatus });
    });
    providerWrap.addEventListener('click', e => {
      const b = e.target.closest ? e.target.closest('button[data-filter-provider]') : null;
      if (!b) return;
      const p = b.dataset.filterProvider;
      if (p === 'all') { P.setFilters?.({ providers: [] }); return; }
      const current = new Set(normalizeFilters(state.filters).providers);
      if (current.has(p)) current.delete(p); else current.add(p);
      const next = current.size === VALID_PROVIDERS.length ? [] : [...current];
      P.setFilters?.({ providers: next });
    });
    subSeg.addEventListener('click', e => {
      const b = e.target.closest ? e.target.closest('button[data-filter-subagents]') : null;
      if (!b) return;
      P.setFilters?.({ collapseSubagents: b.dataset.filterSubagents === 'collapse' });
    });

    if (typeof document.addEventListener === 'function') {
      document.addEventListener('pointerdown', e => {
        if (!filterPanel.hidden && !filterPanel.contains?.(e.target) && !filterToggle.contains?.(e.target)) closeFilters(false);
      }, true);
    }
    filterPanel.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFilters(true); }
    });
    filterPanel.addEventListener('focusout', e => {
      if (!filterPanel.hidden && e.relatedTarget && !filterPanel.contains(e.relatedTarget) && !filterToggle.contains(e.relatedTarget)) {
        closeFilters(false);
      }
    });

    return { renderChips, clearPending, workspaceList, renderEnvBadge, renderFilters, updatePinSelected, closeFilters };
  }

  MonitorPageChips.filterModel = filterModel;
  MonitorPageChips.groupFileDrawers = groupFileDrawers;
  MonitorPageChips.DRAWER_TRIGGER = DRAWER_TRIGGER;
  MonitorPageChips.HOT_FILES = HOT_FILES;
  MonitorPageChips.normalizeFilters = normalizeFilters;
  MonitorPageChips.normalizePinned = normalizePinned;
  MonitorPageChips.activeFilterCount = activeFilterCount;
  MonitorPageChips.VALID_PROVIDERS = VALID_PROVIDERS;
  if (inNode) module.exports = MonitorPageChips; else root.MonitorPageChips = MonitorPageChips;
})(typeof window === 'undefined' ? globalThis : window);
