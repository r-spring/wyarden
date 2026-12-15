// @ts-check
/* Wyarden 3D monitor, working mock-up: everything about a node that is not drawing.
 *
 * - the reading order and the keyboard moves from node to node;
 * - the screen reader description of the selected node;
 * - the inspector's facts and lists.
 *
 * Copied from ui-concepts/monitor-3d/nav.js. Changed for live data: an agent shows its folder and
 * where its calls come from (Claude Code's hooks, exact, or the transcript, derived).
 * Changed again at the owner's word: an agent is named by its provider (the scene's caption says
 * "CLAUDE"), so the inspector names the provider, its tab's title and its workspace.
 * In the scene the title shows only under the pointer; here it is always written out.
 *
 * Pure functions of the model: no DOM here, so they can be tested in Node.
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const L = inNode ? require('./layout.js') : root.MonitorLayout;
  const M = inNode ? require('./model.js') : root.MonitorModel;
  const E = inNode ? require('./engine.js') : root.MonitorEngine;      // for the providers' names, which the scene's captions use

  // A clock time never needs a redraw as time passes. The model takes any finite t; one outside the Date range must not throw.
  const clock = t => (Number.isFinite(t) && Math.abs(t) <= 8.64e15 ? new Date(t).toISOString().slice(11, 19) + ' UTC' : 'unknown time');
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
  const stateOf = n => M.STATES[n.status] || M.STATES.rest;
  const kindName = n => (n.cls === 'resource' ? { file: n.file ? 'file' : 'folder', url: 'URLs on a host', context: 'context' }[n.kind] : '');
  const own = (object, key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(object, key);
  /** A provider's name as the scene writes it ("Claude"); an unknown one as it came. */
  const providerName = kind => (E && E.PROVIDERS && own(E.PROVIDERS, kind) ? E.PROVIDERS[kind] : String(kind || 'agent'));
  /** The provider of an agent or a subagent: its own, else its session's (a snapshot from before subagents carried one).
   * @param {any} n
   * @param {any} [model]
   */
  const providerOf = (n, model) => (typeof n.kind === 'string' && n.cls !== 'resource' && n.kind ? n.kind : ((model && model.sessions.get(n.owner)) || {}).kind || '');
  const text = value => (typeof value === 'string' ? value.trim() : '');
  /** An agent's heading: its provider and its folder ("Claude site-docs"). */
  const agentName = n => [providerName(n.kind), text(n.root)].filter(Boolean).join(' ');
  const sessionName = n => text(n.title) || agentName(n);
  const subagentName = n => text(n.type) || 'Subagent';

  /* ---------- order and keyboard ---------- */

  function cellNodes(model, col, floor) {
    const cell = model.cells.get(col + '|' + floor);
    if (!cell) return [];
    const slots = floor === 'agent' ? [L.AGENT_SLOT, 0, 1, 2, 3, 5, 6, 7, L.STACK_SLOT] : [0, 1, 2, 3, 4, 5, 6, 7, L.STACK_SLOT];
    return slots.map(slot => cell.slots[slot]).concat(cell.slots.slice(L.SLOTS)).filter(id => id != null && model.nodes.has(id));
  }
  /** Reading order: each session's column from the agent down to its resources, then the MCP servers. */
  function order(model) {
    const out = [];
    for (const col of model.columnsInUse()) for (const floor of L.floorsOf(col)) out.push(...cellNodes(model, col, floor));
    out.push(...cellNodes(model, L.DOCK, 'mcp'));
    return out;
  }
  function floorRow(model, floor) {
    const out = [];
    for (const col of floor === 'mcp' ? [L.DOCK] : model.columnsInUse()) out.push(...cellNodes(model, col, floor));
    return out;
  }
  /**
   * Where a key takes the selection. Left and Right walk along a floor, Up and Down change floor
   * inside a column (the MCP floor is the dock, and `memo` remembers which column to come back to),
   * Page Up and Page Down step through everything, Home and End jump to the ends.
   * @param {any} model
   * @param {string} id
   * @param {string} key
   * @param {any} [memo]
   */
  function move(model, id, key, memo) {
    const all = order(model);
    if (!all.length) return '';
    const n = model.nodes.get(id), at = all.indexOf(id);
    if (!n || n.folded || at < 0) return key === 'End' || key === 'PageUp' || key === 'ArrowLeft' || key === 'ArrowUp' ? all[all.length - 1] : all[0];
    if (key === 'Home') return all[0];
    if (key === 'End') return all[all.length - 1];
    if (key === 'PageDown') return all[(at + 1) % all.length];
    if (key === 'PageUp') return all[(at - 1 + all.length) % all.length];
    if (key === 'ArrowRight' || key === 'ArrowLeft') {
      const row = floorRow(model, n.floor), i = row.indexOf(id) + (key === 'ArrowRight' ? 1 : -1);
      return i >= 0 && i < row.length ? row[i] : id;
    }
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      const dir = key === 'ArrowDown' ? 1 : -1;
      if (memo && n.col !== L.DOCK) memo.col = n.col;
      const home = n.col !== L.DOCK ? n.col : memo && model.columns[memo.col] != null ? memo.col : model.columnsInUse()[0];
      for (let f = L.FLOORS.indexOf(n.floor) + dir; f >= 0 && f < L.FLOORS.length; f += dir) {
        const floor = L.FLOORS[f], ids = floor === 'mcp' ? cellNodes(model, L.DOCK, 'mcp') : home === undefined ? [] : cellNodes(model, home, floor);
        if (!ids.length) continue;
        if (n.col === L.DOCK) return ids[0];             // coming back from the dock: the agent, or the first of the floor
        return ids.slice().sort((a, b) => Math.abs(model.nodes.get(a).slot - n.slot) - Math.abs(model.nodes.get(b).slot - n.slot))[0];
      }
    }
    return id;
  }

  /* ---------- the screen reader description ---------- */

  /**
   * One line of text that says what a node is, its state in words, and its counts. An agent's first
   * sentence says, in this order: its provider, its tab's title in quotes, its workspace, its state.
   * @param {any} n
   * @param {any} [model]
   */
  function line(n, model) {
    const state = stateOf(n).name;
    if (n.cls === 'agent') {
      const wait = n.wait && n.wait.why !== 'idle' ? ' (' + n.wait.why + (n.wait.tool ? ' for ' + n.wait.tool : '') + ')' : '';
      const title = text(n.title), space = text(n.space);
      return 'Agent: ' + providerName(n.kind) + (title ? ', “' + title + '”' : '') + (space ? ', in ' + space : text(n.root) ? ', folder ' + text(n.root) : '') +
        ', ' + state + wait + ' since ' + clock(n.since) + '. ' + plural(n.calls, 'call') + ', ' + n.open + ' open, ' + n.failed + ' failed.';
    }
    if (n.cls === 'subagent') return 'Subagent of ' + providerName(providerOf(n, model)) + ': ' + n.label + '. ' + state + '. ' + plural(n.calls, 'call') + '.';
    if (n.cls === 'tool') return 'Tool: ' + n.label + '. ' + state + '. ' + plural(n.calls, 'call') + ', ' + n.open + ' open, ' + n.failed + ' failed.';
    if (n.cls === 'mcp') return 'MCP server: ' + n.label + '. ' + state + '. ' + plural(n.calls, 'call') + ', ' + n.open + ' open, ' + plural(n.ports.size, 'tool') + '.';
    if (n.cls === 'resource' && n.drawer) {
      return 'Folder drawer: ' + n.label + (n.drawerOpen ? ', expanded' : ', collapsed') + '. ' +
        plural(n.count || 0, 'file') + (n.editedCount ? ', ' + n.editedCount + ' edited' : '') + '.';
    }
    if (n.cls === 'resource' && n.file) return 'File: ' + n.label + '. Edit history.';
    if (n.cls === 'resource') return 'Resource, ' + kindName(n) + ': ' + n.label + '. ' + (n.open ? 'in use. ' : '') + 'read ' + n.reads + ', write ' + n.writes + (n.searches ? ', search ' + n.searches : '') + (n.unknowns ? ', unknown ' + n.unknowns : '') + '.';
    const what = { subagent: 'subagent', tool: 'tool', resource: 'resource', mcp: 'MCP server' }[n.of];
    return 'Stack: ' + plural(n.count, what) + ' folded' + (n.open ? ', ' + n.open + ' in use' : '') + '.';
  }
  /* ---------- find a node by name ---------- */

  const FIND_RANK = { agent: 0, subagent: 1, tool: 2, resource: 3, mcp: 4 };
  /** The words a node is found by: its label, and for an agent its provider, its tab's title and its folder. */
  function findText(n) {
    if (n.cls === 'agent') return [providerName(n.kind), text(n.title), text(n.root), text(n.space), n.label].join(' ');
    if (n.cls === 'resource') return n.drawer ? String(n.label || '') : [n.label, ...(n.members instanceof Map ? n.members.keys() : [])].join(' ');
    return String(n.label || '');
  }
  /** What a match says in the list. */
  function findLabel(n) {
    if (n.cls === 'agent') return providerName(n.kind) + (text(n.title) ? ' “' + text(n.title) + '”' : '') + (text(n.root) ? ' · ' + text(n.root) : '');
    const what = n.cls === 'resource' ? (n.drawer ? 'Folder' : n.file ? 'File' : 'Resource') : { subagent: 'Subagent', tool: 'Tool', mcp: 'MCP server' }[n.cls];
    return what + ': ' + n.label;
  }
  /**
   * The nodes whose name holds every word of `query`, case ignored, at most `max`: first those whose name starts
   * with the first word, then agents, subagents, tools, resources and MCP servers, then by name. A node folded into
   * a stack is found as that stack. [{ id, node, text }]: `id` is what to select, `node` the node found.
   */
  function find(model, query, max = 8) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const hits = [];
    for (const n of model.nodes.values()) {
      if (!(n.cls in FIND_RANK)) continue;                    // a stack has no name of its own
      const hay = findText(n).toLowerCase();
      if (!words.every(w => hay.includes(w))) continue;
      const label = String(n.label || '').toLowerCase();
      const id = n.folded ? (n.drawerId ? n.id : model.stackId(n.col, n.floor)) : n.id;
      if (!id) continue;
      const suffix = n.folded ? (n.drawerFolder ? ' (in ' + n.drawerFolder + ')' : ' (in a stack)') : '';
      hits.push({ id, node: n.id, text: findLabel(n) + suffix, first: label.startsWith(words[0]) || hay.startsWith(words[0]) ? 0 : 1, rank: FIND_RANK[n.cls], label });
    }
    hits.sort((a, b) => a.first - b.first || a.rank - b.rank || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
    return hits.slice(0, max).map(({ id, node, text }) => ({ id, node, text }));
  }

  /* ---------- the inspector ---------- */

  /** Whether a double-click or Ctrl+Enter on this node asks the host to open something. */
  const opens = n => !!n && n.cls === 'resource' && !n.drawer && (n.kind === 'file' || n.kind === 'url');
  /**
   * What a double-click or Ctrl+Enter on this node asks the host for, or null when it asks for nothing.
   * A file, directory or URL group is opened. An agent is shown (its terminal or chat panel), and a subagent
   * shows the agent of its own session: the host knows a session by its agent node, not by a subagent.
   * A subagent whose session or agent node is not in the model asks for nothing.
   * @param {any} n
   * @param {any} [model]
   */
  function act(n, model) {
    if (opens(n)) return { action: 'open', class: n.cls, id: n.id };
    if (!n) return null;
    if (n.cls === 'agent') return { action: 'focus', class: 'agent', id: n.id };
    if (n.cls !== 'subagent' || !model) return null;
    const s = model.sessions.get(n.owner);
    return s && model.nodes.has(s.agentId) ? { action: 'focus', class: 'agent', id: s.agentId } : null;
  }
  /** Where an agent's calls come from, in plain words. The grade is named, as everywhere else. */
  const sourceOf = n => (n.collector
    ? 'exact, from ' + (n.kind === 'claude' ? "Claude Code's" : "the agent's") + ' hooks'
    : 'derived, read from the transcript; set up the collector for exact calls');
  const result = n => {
    if (n.lastOk == null) return n.lastUnobservedCall ? 'end not observed' : 'none yet';
    const outcome = n.lastOk ? 'ok' : 'failed (' + (n.lastError || 'failed') + ')';
    return outcome + (n.lastMs == null ? '' : ', ' + n.lastMs + ' ms');
  };
  /** How full an agent's context is, as "48k tokens", or "48k of 258k tokens (19 %)" when its tool says the size. '' until known. */
  const kilo = v => (v >= 1000 ? Math.round(v / 1000) + 'k' : String(v));
  const contextOf = n => {
    if (!Number.isSafeInteger(n.context) || n.context <= 0) return '';
    if (!Number.isSafeInteger(n.contextMax) || n.contextMax <= 0) return kilo(n.context) + ' tokens';
    return kilo(n.context) + ' of ' + kilo(n.contextMax) + ' tokens (' + Math.round(100 * n.context / n.contextMax) + ' %)';
  };
  const ownerLabel = (n, model) => { if (!n) return ''; const s = model.sessions.get(n.owner); const a = s && model.nodes.get(s.agentId); return a ? sessionName(a) : ''; };

  const callStatus = c => c.ok == null ? 'end not observed' : c.ok ? 'ok' :
    c.error && c.error !== 'tool_error' ? 'failed: ' + c.error : 'failed';
  const duration = c => c.ms == null ? '' : c.ms + ' ms';
  const newestFirst = (a, b) => b.t - a.t;

  // The identifiers travel with the row for the host lookup.
  function callRow(session, call, caller, finished, label, info) {
    return { key: JSON.stringify([session.key, call, info.access]), session: session.key, call, sub: caller?.sub, finished,
      label: label.filter(Boolean).join('  ·  '), ...info };
  }

  function callLists(n, model, lists, expanded) {
    const sessions = n.cls === 'mcp' ? [...n.usedBy].map(key => model.sessions.get(key)) : [model.sessions.get(n.owner)];
    const open = [], recent = [], failed = [];
    const matches = c => n.cls === 'agent' || c.target === n.id || c.caller === n.id;
    for (const s of sessions) {
      if (!s) continue;
      const actor = sessionName(model.nodes.get(s.agentId));
      for (const [id, c] of s.calls) if (matches(c)) {
        const tool = c.port || model.nodes.get(c.target)?.label || 'Tool';
        const row = callRow(s, id, model.nodes.get(c.caller), false, [tool, n.cls === 'mcp' && actor, 'open'], { tool, actor, state: 'open', at: c.t });
        open.push({ t: c.t, row });
      }
      const failures = (s.failures || []).filter(matches);
      for (const c of [...s.history].reverse()) if (matches(c) && !failures.some(f => f.call === c.call && f.t === c.t)) {
        const row = callRow(s, c.call, model.nodes.get(c.caller), c.ok != null, [c.what, n.cls === 'mcp' && actor, callStatus(c), duration(c)],
          { tool: c.what, actor, state: callStatus(c), at: c.t, ms: c.ms });
        recent.push({ t: c.t, row });
      }
      for (const c of failures) {
        const names = (c.touched || []).map(id => {
          const res = model.nodes.get(id), a = res?.access?.find(x => x.call === c.call);
          return a ? a.member || res.group : '';
        }).filter(Boolean);
        const state = callStatus({ ...c, ok: false });
        const row = callRow(s, c.call, model.nodes.get(c.caller), true, [c.what, n.cls === 'mcp' && actor, ...new Set(names), state, duration(c)],
          { tool: c.what, actor, member: names[0], state, at: c.t, ms: c.ms });
        failed.push({ t: c.t, row });
      }
    }
    if (open.length) lists.push({ title: 'Open calls', items: open.sort(newestFirst).map(c => c.row) });
    const completed = [
      { title: n.cls === 'agent' ? 'Last calls' : 'Recent observed calls', rows: recent.sort(newestFirst).slice(0, expanded ? M.HISTORY : 5) },
      { title: 'Failed calls (' + failed.length + ')', rows: failed.sort(newestFirst) }
    ];
    for (const section of completed.filter(s => s.rows.length).sort((a, b) => newestFirst(a.rows[0], b.rows[0]))) {
      lists.push({ title: section.title, items: section.rows.map(c => c.row) });
    }
  }

  /**
   * Everything the inspector shows for a node: facts as label and value, and lists.
   * @param {any} n
   * @param {any} model
   * @param {boolean} [expanded]
   */
  function describe(n, model, expanded = false) {
    const state = stateOf(n);
    /** @type {{ cls: string, className: string, kindName: string, title: string, status: string, stateName: string, stateLine: string, facts: Array<[string, string]>, lists: Array<{ title: string, items: any[] }> }} */
    const out = {
      cls: n.cls, className: M.CLASS_NAME[n.cls], kindName: kindName(n), title: n.label, status: n.status, stateName: state.name,
      stateLine: n.cls === 'stack' ? '' : state.name + (n.grade ? ' (' + n.grade + ')' : ''),
      facts: [], lists: []
    };
    const fact = (label, value) => { if (value !== '' && value != null) out.facts.push([label, String(value)]); };
    if (n.cls === 'agent') {
      const s = model.sessions.get(n.owner);
      out.title = agentName(n);
      fact('Provider', providerName(n.kind)); fact('Tab title', text(n.title)); fact('Workspace', text(n.space));
      fact('Folder', n.root || 'not reported yet');
      fact('Calls', sourceOf(n));
      fact('Model', n.model); fact('Context', contextOf(n)); fact('Column', n.col + 1);
      if (n.wait) fact('Waiting for', n.wait.why + (n.wait.tool ? ' for ' + n.wait.tool : '') + ' (' + n.wait.grade + ')');
      fact('Calls made', n.calls + ', ' + n.open + ' open, ' + n.failed + ' failed');
      fact('Subagents', [...s.nodes].filter(id => (model.nodes.get(id) || {}).cls === 'subagent').length);
    } else if (n.cls === 'subagent') {
      out.title = subagentName(n);
      fact('Provider', providerName(providerOf(n, model))); fact('Type', n.type); fact('Agent', ownerLabel(n, model)); fact('Calls seen', n.calls);
      if (n.reported != null) fact('Reported at stop', plural(n.reported, 'call') + (n.ms == null ? '' : ', ' + n.ms + ' ms'));
    } else if (n.cls === 'tool') {
      fact('Tool', n.tool); fact('Kind of call', n.toolClass); fact('Agent', ownerLabel(n, model));
      fact('Calls', n.calls + ', ' + n.open + ' open, ' + n.failed + ' failed'); fact('Last call', result(n));
    } else if (n.cls === 'mcp') {
      fact('Server', n.server); fact('Configured in', n.source ? n.source + ' settings' : '');
      fact('Calls', n.calls + ', ' + n.open + ' open, ' + n.failed + ' failed'); fact('Last call', result(n));
      fact('Used by', [...n.usedBy].map(key => { const s = model.sessions.get(key), a = s && model.nodes.get(s.agentId); return a ? sessionName(a) : ''; }).filter(Boolean).join(', '));
      out.lists.push({ title: 'Tools (' + (n.ports.size + n.morePorts) + ')', items: [...n.ports.values()].map(p => p.name + '  ' + plural(p.calls, 'call') + (p.open ? ', ' + p.open + ' open' : '') + (p.failed ? ', ' + p.failed + ' failed' : '')) });
    } else if (n.cls === 'resource' && n.drawer) {
      out.className = 'Folder drawer';
      out.title = n.folder === '.' ? 'root' : n.folder === '(other folders)' ? 'Other folders' : n.folder;
      fact('Files', plural(n.count || 0, 'file'));
      if (n.editedCount) fact('Edited', plural(n.editedCount, 'file'));
      fact('State', n.drawerOpen ? 'Expanded in 3D' : 'Collapsed');
      fact('Agent', ownerLabel(n, model));
    } else if (n.cls === 'resource' && n.file) {
      out.className = 'File';
    } else if (n.cls === 'resource') {
      fact('Kind', kindName(n)); fact(n.kind === 'url' ? 'Host' : n.kind === 'file' ? 'Folder' : 'Item', n.group); fact('Agent', ownerLabel(n, model));
      fact('Touches', n.touches + ': read ' + n.reads + ', write ' + n.writes + ', search ' + n.searches + ', unknown ' + n.unknowns);
      const owner = model.sessions.get(n.owner), ws = model.nodes.get(owner?.agentId)?.ws;
      const accesses = [];
      let touches = 0;
      for (const session of model.sessions.values()) {
        const agent = model.nodes.get(session.agentId);
        // Paths are relative to a workspace. Outside paths and anonymous context items have no shared identity.
        if (session !== owner && n.kind !== 'url' && !(n.kind === 'file' && ws && agent?.ws === ws && !n.outside)) continue;
        const resource = model.nodes.get('r:' + session.key + ':' + (n.outside ? 'outside' : n.kind) + ':' + n.group);
        if (!resource) continue;
        touches += resource.touches;
        for (const a of resource.access || []) accesses.push({ a, session, resource, agent });
      }
      accesses.reverse().sort((left, right) => right.a.t - left.a.t);
      const rows = accesses.slice(0, M.HISTORY).map(({ a, session, resource, agent }) => {
        const caller = model.nodes.get(a.by);
        const actor = caller?.cls === 'subagent' ? subagentName(caller) : sessionName(agent);
        const current = session.calls.get(a.call);
        const finished = session.history.findLast(c => c.call === a.call && (c.t === a.t || c.t > a.t && c.touched?.includes(resource.id)));
        const outcome = finished ? callStatus(finished) : current && current.t <= a.t ? 'open' : '';
        const tool = a.tool || finished?.what, member = a.member || n.group;
        return callRow(session, a.call, caller, finished?.ok != null,
          [actor, tool, a.op, member, a.grade, outcome], { tool, actor, member, op: a.op, state: outcome, at: a.t, access: [a.t, a.member] });
      });
      out.lists.push({ title: 'Access feed', items: rows.length ? rows : ['Waiting for the next reported access.'] });
      if (touches > rows.length) fact('Earlier accesses', touches - rows.length);
      const members = [...n.members.entries()].sort((a, b) => b[1].last - a[1].last);
      if (members.length) {
        const visible = expanded ? members : members.slice(0, 8), total = members.length + n.more;
        const items = visible.map(([name, m]) => name + '  read ' + m.reads + ', write ' + m.writes +
          (m.searches ? ', search ' + m.searches : '') + (m.unknowns ? ', unknown ' + m.unknowns : ''));
        if (total > visible.length) items.push('and ' + (total - visible.length) + ' more');
        const label = n.kind === 'url' ? 'Pages' : n.kind === 'file' ? 'Files' : 'Parts';
        out.lists.push({ title: label + ' (' + total + ')', items });
      }
      const clashes = [...model.arcs.values()].filter(a => a.a === n.id || a.b === n.id);
      if (clashes.length) out.lists.push({ title: 'Also written by', items: clashes.map(a => ownerLabel(model.nodes.get(a.a === n.id ? a.b : a.a), model) + ': ' + a.paths.join(', ')) });
    } else {
      const folded = model.foldedIn(n), cell = model.cell(n.col, n.floor);
      fact('Holds', plural(n.count, 'item') + ' with no slot'); fact('In use now', n.open || '');
      if (n.col !== L.DOCK) { const a = model.nodes.get('a:' + model.columns[n.col]); fact('Agent', a ? agentName(a) : ''); }
      const items = folded.slice(expanded ? 0 : -12).reverse().map(f => f.cls === 'subagent' ? subagentName(f) : f.label);
      if (n.count > items.length) items.push('and ' + (n.count - items.length) + ' more' +
        (cell.dropped ? ' (' + cell.dropped + ' no longer remembered)' : ''));
      out.lists.push({ title: 'Folded', items });
    }
    if (expanded && n.outcome) fact('Last turn outcome', n.outcome);
    if (n.cls !== 'stack' && n.cls !== 'resource') callLists(n, model, out.lists, expanded);
    return out;
  }

  /* ---------- timestamps: what a <time> in the side panel says, by the owner's settings ---------- */

  /** Each timestamp setting and its choices, the first being the default. The host keeps them in wyardenMonitor.timestamps.*. */
  const TIME_CHOICES = Object.freeze({
    style: Object.freeze(['time-and-age', 'time', 'age', 'off']),
    clock: Object.freeze(['24-hour', '12-hour']),
    seconds: Object.freeze([true, false]),
    timeZone: Object.freeze(['local', 'utc'])
  });
  const TIME_DEFAULTS = /** @type {Readonly<{ style: string, clock: string, seconds: boolean, timeZone: string }>} */ (
    Object.freeze(Object.fromEntries(Object.entries(TIME_CHOICES).map(([key, list]) => [key, list[0]])))
  );
  /**
   * The settings: each value that is one of its choices, else that setting's default.
   * @param {any} [value]
   * @returns {{ style: string, clock: string, seconds: boolean, timeZone: string }}
   */
  function timeSettings(value) {
    /** @type {{ style: string, clock: string, seconds: boolean, timeZone: string, [key: string]: any }} */
    const out = Object.assign({}, TIME_DEFAULTS);
    if (value && typeof value === 'object') for (const key of Object.keys(TIME_CHOICES)) if (own(value, key) && TIME_CHOICES[key].includes(value[key])) out[key] = value[key];
    return out;
  }
  const validTime = t => typeof t === 'number' && Number.isFinite(t) && Math.abs(t) <= 8.64e15;
  /** A length of time: "340 ms", "4.2 s", "12 s", "3 min 5 s", "2 h 10 min", "3 d". */
  function span(ms) {
    if (!(ms >= 0) || !Number.isFinite(ms)) return '';
    if (ms < 1000) return Math.round(ms) + ' ms';
    const s = Math.floor(ms / 1000);
    if (ms < 10000) return (ms / 1000).toFixed(1) + ' s';
    if (s < 60) return s + ' s';
    if (s < 3600) return Math.floor(s / 60) + ' min' + (s % 60 ? ' ' + (s % 60) + ' s' : '');
    if (s < 172800) return Math.floor(s / 3600) + ' h' + (Math.floor(s / 60) % 60 ? ' ' + (Math.floor(s / 60) % 60) + ' min' : '');
    return Math.floor(s / 86400) + ' d';
  }
  /** How long ago: "just now", "12 s ago", "3 min ago", "2 h ago", "4 d ago", "5 mo ago", "2 yr ago". */
  function ago(ms) {
    const s = Math.max(0, ms) / 1000;
    if (s < 5) return 'just now';
    if (s < 60) return Math.floor(s) + ' s ago';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    if (s < 86400 * 60) return Math.floor(s / 86400) + ' d ago';
    if (s < 86400 * 730) return Math.floor(s / (86400 * 30.44)) + ' mo ago';
    return Math.floor(s / (86400 * 365.25)) + ' yr ago';
  }
  const formats = new Map();
  const formatter = (key, options) => { if (!formats.has(key)) formats.set(key, new Intl.DateTimeFormat('en-US', options)); return formats.get(key); };
  const zoneOf = s => (s.timeZone === 'utc' ? 'UTC' : undefined);
  /** The clock time, "14:03:22" or "2:03:22 PM"; with the day before it when it is not today ("Dec 3, 14:03:22"), and " UTC" after it in UTC. */
  function clockTime(t, s, now) {
    const zone = zoneOf(s), twelve = s.clock === '12-hour', key = [s.clock, s.seconds, s.timeZone].join('|');
    const time = formatter('t|' + key, { hour: twelve ? 'numeric' : '2-digit', minute: '2-digit', second: s.seconds ? '2-digit' : undefined, hourCycle: twelve ? 'h12' : 'h23', timeZone: zone }).format(t);
    const day = formatter('d|' + s.timeZone, { year: 'numeric', month: 'short', day: 'numeric', timeZone: zone });
    const year = formatter('y|' + s.timeZone, { year: 'numeric', timeZone: zone });
    const date = day.format(t) === day.format(now) ? '' : year.format(t) === year.format(now)
      ? formatter('m|' + s.timeZone, { month: 'short', day: 'numeric', timeZone: zone }).format(t) + ', ' : day.format(t) + ', ';
    return date + time + (zone ? ' UTC' : '');
  }
  /** The whole date and time, for a hover: "Friday, December 4, 2026 at 14:03:22 EST". */
  function fullTime(t, s) {
    if (!validTime(t)) return '';
    const twelve = s.clock === '12-hour';
    return formatter('f|' + s.clock + '|' + s.timeZone, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
      hourCycle: twelve ? 'h12' : 'h23', timeZoneName: 'short', timeZone: zoneOf(s) }).format(t);
  }
  /**
   * What a timestamp says. `at` is when the thing began. Options:
   *   live    what it is doing now ("Running now"): it is happening, so it says for how long instead of how long ago;
   *   end     when it ended, or `ms`, how long it took;
   *   prefix  a word before it ("Idle").
   * '' when the owner turned timestamps off and nothing is happening now.
   * @param {number} at
   * @param {{ style: string, clock: string, seconds: boolean, timeZone: string }} s
   * @param {number} now
   * @param {{ live?: string, end?: number, ms?: number, prefix?: string }} [options]
   */
  function when(at, s, now, { live, end, ms, prefix } = {}) {
    const style = s.style;
    if (live) {
      if (!validTime(at) || style === 'off') return live;
      const lasted = span(Math.max(0, now - at));
      return live + (style === 'age' ? ' · for ' + lasted : ' · since ' + clockTime(at, s, now) + ' (' + lasted + ')');
    }
    if (!validTime(at) || style === 'off') return '';
    const parts = prefix ? [prefix] : [];
    if (style !== 'age') parts.push(clockTime(at, s, now));
    if (style !== 'time') parts.push(ago(now - at));
    const took = validTime(end) && end >= at ? end - at : ms;
    if (typeof took === 'number' && took >= 0 && Number.isFinite(took)) parts.push('took ' + span(took));
    return parts.join(' · ');
  }

  const api = { order, move, line, find, describe, clock, opens, act, sourceOf, contextOf, providerName, providerOf, agentName,
    TIME_CHOICES, TIME_DEFAULTS, timeSettings, validTime, span, ago, when, fullTime };
  if (inNode) module.exports = api; else root.MonitorNav = api;
})(typeof window === 'undefined' ? globalThis : window);
