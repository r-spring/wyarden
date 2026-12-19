// @ts-check
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const L = inNode ? require('./layout.js') : root.MonitorLayout;
  const M = inNode ? require('./model.js') : root.MonitorModel;
  const E = inNode ? require('./engine.js') : root.MonitorEngine;

  const validTime = t => typeof t === 'number' && Number.isFinite(t) && Math.abs(t) <= 8.64e15;
  const clock = t => (validTime(t) ? new Date(t).toISOString().slice(11, 19) + ' UTC' : 'unknown time');
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const own = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);
  const stateOf = n => (own(M.STATES, n.status) ? M.STATES[n.status] : M.STATES.rest);
  const KIND_NAMES = { url: 'URLs on a host', context: 'context' };
  const STACK_NAMES = { subagent: 'subagent', tool: 'tool', resource: 'resource', mcp: 'MCP server' };
  const FIND_NAMES = { subagent: 'Subagent', tool: 'Tool', mcp: 'MCP server' };
  const kindName = n => (n.cls === 'resource' ? (n.kind === 'file' ? (n.file ? 'file' : 'folder') : (own(KIND_NAMES, n.kind) ? KIND_NAMES[n.kind] : '')) : '');
  const providerName = kind => (E && E.PROVIDERS && own(E.PROVIDERS, kind) ? E.PROVIDERS[kind] : String(kind || 'agent'));
  /** @param {any} n @param {any} [model] */
  const providerOf = (n, model) => (typeof n.kind === 'string' && n.cls !== 'resource' && n.kind ? n.kind : (model?.sessions.get(n.owner)?.kind || ''));
  const text = v => (typeof v === 'string' ? v.trim() : '');
  const agentName = n => [providerName(n.kind), text(n.root)].filter(Boolean).join(' ');
  const sessionName = n => text(n.title) || agentName(n);
  const modelLabel = n => [E.modelName(n.model), text(n.effort)].filter(Boolean).join(' · ');
  const subagentName = n => text(n.type) || 'Subagent';

  function cellNodes(model, col, floor) {
    const cell = model.cells.get(col + '|' + floor);
    if (!cell) return [];
    const slots = floor === 'agent' ? [L.AGENT_SLOT, 0, 1, 2, 3, 5, 6, 7, L.STACK_SLOT] : [0, 1, 2, 3, 4, 5, 6, 7, L.STACK_SLOT];
    return slots.map(s => cell.slots[s]).concat(cell.slots.slice(L.SLOTS)).filter(id => id != null && model.nodes.has(id));
  }
  function order(model) {
    const out = [];
    for (const col of model.columnsInUse()) for (const f of L.floorsOf(col)) out.push(...cellNodes(model, col, f));
    return out.concat(cellNodes(model, L.DOCK, 'mcp'));
  }
  const floorRow = (model, floor) => (floor === 'mcp' ? [L.DOCK] : model.columnsInUse()).flatMap(col => cellNodes(model, col, floor));

  /** @param {any} model @param {string} id @param {string} key @param {any} [memo] */
  function move(model, id, key, memo) {
    const all = order(model);
    if (!all.length) return '';
    const n = model.nodes.get(id), at = all.indexOf(id);
    if (!n || n.folded || at < 0) return ['End', 'PageUp', 'ArrowLeft', 'ArrowUp'].includes(key) ? all[all.length - 1] : all[0];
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
        return n.col === L.DOCK ? ids[0] : ids.slice().sort((a, b) => Math.abs(model.nodes.get(a).slot - n.slot) - Math.abs(model.nodes.get(b).slot - n.slot))[0];
      }
    }
    return id;
  }

  /** @param {any} n @param {any} [model] */
  function line(n, model) {
    const st = stateOf(n).name;
    if (n.cls === 'agent') {
      const wait = n.wait && n.wait.why !== 'idle' ? ` (${n.wait.why}${n.wait.tool ? ' for ' + n.wait.tool : ''})` : '';
      const t = text(n.title), sp = text(n.space);
      const model = modelLabel(n);
      return `Agent: ${providerName(n.kind)}${model ? ', ' + model : ''}${t ? `, “${t}”` : ''}${sp ? ', in ' + sp : text(n.root) ? ', folder ' + text(n.root) : ''}, ${st}${wait} since ${clock(n.since)}. ${plural(n.calls, 'call')}, ${n.open} open, ${n.failed} failed.`;
    }
    if (n.cls === 'subagent') return `Subagent of ${providerName(providerOf(n, model))}: ${n.label}. ${st}. ${plural(n.calls, 'call')}.`;
    if (n.cls === 'tool') return `Tool: ${n.label}. ${st}. ${plural(n.calls, 'call')}, ${n.open} open, ${n.failed} failed.`;
    if (n.cls === 'mcp') return `MCP server: ${n.label}. ${st}. ${plural(n.calls, 'call')}, ${n.open} open, ${plural(n.ports.size, 'tool')}.`;
    if (n.cls === 'resource' && n.drawer) return `Folder drawer: ${n.label}${n.drawerOpen ? ', expanded' : ', collapsed'}. ${plural(n.count || 0, 'file')}${n.editedCount ? ', ' + n.editedCount + ' edited' : ''}.`;
    if (n.cls === 'resource' && n.file) return `File: ${n.label}. Edit history.`;
    if (n.cls === 'resource') return `Resource, ${kindName(n)}: ${n.label}. ${n.open ? 'in use. ' : ''}read ${n.reads}, write ${n.writes}${n.searches ? ', search ' + n.searches : ''}${n.unknowns ? ', unknown ' + n.unknowns : ''}.`;
    return `Stack: ${plural(n.count, own(STACK_NAMES, n.of) ? STACK_NAMES[n.of] : 'item')} folded${n.open ? ', ' + n.open + ' in use' : ''}.`;
  }

  const FIND_RANK = { agent: 0, subagent: 1, tool: 2, resource: 3, mcp: 4 };
  const findText = n => (n.cls === 'agent' ? [providerName(n.kind), modelLabel(n), text(n.model), text(n.title), text(n.root), text(n.space), n.label].join(' ')
    : n.cls === 'resource' && !n.drawer ? [n.label, ...(n.members instanceof Map ? n.members.keys() : [])].join(' ') : String(n.label || ''));
  const findLabel = n => (n.cls === 'agent'
    ? [providerName(n.kind) + (text(n.title) ? ` “${text(n.title)}”` : ''), modelLabel(n), text(n.root)].filter(Boolean).join(' · ')
    : `${n.cls === 'resource' ? (n.drawer ? 'Folder' : n.file ? 'File' : 'Resource') : (own(FIND_NAMES, n.cls) ? FIND_NAMES[n.cls] : 'Node')}: ${n.label}`);

  function find(model, query, max = 8) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const hits = [];
    for (const n of model.nodes.values()) {
      if (!own(FIND_RANK, n.cls)) continue;
      const hay = findText(n).toLowerCase();
      if (!words.every(w => hay.includes(w))) continue;
      const label = String(n.label || '').toLowerCase(), id = n.folded ? (n.drawerId ? n.id : model.stackId(n.col, n.floor)) : n.id;
      if (!id) continue;
      hits.push({ id, node: n.id, text: findLabel(n) + (n.folded ? (n.drawerFolder ? ` (in ${n.drawerFolder})` : ' (in a stack)') : ''),
        first: label.startsWith(words[0]) || hay.startsWith(words[0]) ? 0 : 1, rank: FIND_RANK[n.cls], label });
    }
    hits.sort((a, b) => a.first - b.first || a.rank - b.rank || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
    return hits.slice(0, max).map(({ id, node, text: t }) => ({ id, node, text: t }));
  }

  const opens = n => !!n && n.cls === 'resource' && !n.drawer && (n.kind === 'file' || n.kind === 'url');
  /** @param {any} n @param {any} [model] */
  function act(n, model) {
    if (opens(n)) return { action: 'open', class: n.cls, id: n.id };
    if (!n) return null;
    if (n.cls === 'agent') return { action: 'focus', class: 'agent', id: n.id };
    if (n.cls !== 'subagent' || !model) return null;
    const s = model.sessions.get(n.owner);
    return s && model.nodes.has(s.agentId) ? { action: 'focus', class: 'agent', id: s.agentId } : null;
  }
  const sourceOf = n => (n.collector ? `exact, from ${n.kind === 'claude' ? "Claude Code's" : "the agent's"} hooks` : 'derived, read from the transcript; set up the collector for exact calls');
  const result = n => (n.lastOk == null ? (n.lastUnobservedCall ? 'end not observed' : 'none yet')
    : `${n.lastOk ? 'ok' : `failed (${n.lastError || 'failed'})`}${n.lastMs == null ? '' : `, ${n.lastMs} ms`}`);
  const kilo = v => (v >= 1000 ? Math.round(v / 1000) + 'k' : String(v));
  const contextOf = n => (!Number.isSafeInteger(n.context) || n.context <= 0 ? ''
    : !Number.isSafeInteger(n.contextMax) || n.contextMax <= 0 ? kilo(n.context) + ' tokens'
    : `${kilo(n.context)} of ${kilo(n.contextMax)} tokens (${Math.round(100 * n.context / n.contextMax)} %)`);
  const ownerLabel = (n, model) => { const a = n && model.nodes.get(model.sessions.get(n.owner)?.agentId); return a ? sessionName(a) : ''; };
  const callStatus = c => (c.ok == null ? 'end not observed' : c.ok ? 'ok' : c.error && c.error !== 'tool_error' ? 'failed: ' + c.error : 'failed');
  const duration = c => (c.ms == null ? '' : c.ms + ' ms');
  const newestFirst = (a, b) => b.t - a.t;
  const callRow = (s, call, caller, finished, label, info) => ({ key: JSON.stringify([s.key, call, info.access]), session: s.key, call, sub: caller?.sub, finished, label: label.filter(Boolean).join('  ·  '), ...info });

  function callLists(n, model, lists, expanded) {
    const sessions = n.cls === 'mcp' ? [...n.usedBy].map(k => model.sessions.get(k)) : [model.sessions.get(n.owner)];
    const open = [], recent = [], failed = [], matches = c => n.cls === 'agent' || c.target === n.id || c.caller === n.id;
    for (const s of sessions) {
      if (!s) continue;
      const actor = sessionName(model.nodes.get(s.agentId));
      for (const [id, c] of s.calls) if (matches(c)) {
        const tool = c.port || model.nodes.get(c.target)?.label || 'Tool';
        open.push({ t: c.t, row: callRow(s, id, model.nodes.get(c.caller), false, [tool, n.cls === 'mcp' && actor, 'open'], { tool, actor, state: 'open', at: c.t }) });
      }
      const failures = (s.failures || []).filter(matches);
      for (const c of [...s.history].reverse()) if (matches(c) && !failures.some(f => f.call === c.call && f.t === c.t)) {
        recent.push({ t: c.t, row: callRow(s, c.call, model.nodes.get(c.caller), c.ok != null, [c.what, n.cls === 'mcp' && actor, callStatus(c), duration(c)], { tool: c.what, actor, state: callStatus(c), at: c.t, ms: c.ms }) });
      }
      for (const c of failures) {
        const names = (c.touched || []).map(id => { const r = model.nodes.get(id), a = r?.access?.find(x => x.call === c.call); return a ? a.member || r.group : ''; }).filter(Boolean);
        const st = callStatus({ ...c, ok: false });
        failed.push({ t: c.t, row: callRow(s, c.call, model.nodes.get(c.caller), true, [c.what, n.cls === 'mcp' && actor, ...new Set(names), st, duration(c)], { tool: c.what, actor, member: names[0], state: st, at: c.t, ms: c.ms }) });
      }
    }
    if (open.length) lists.push({ title: 'Open calls', items: open.sort(newestFirst).map(c => c.row) });
    for (const sec of [
      { title: n.cls === 'agent' ? 'Last calls' : 'Recent observed calls', rows: recent.sort(newestFirst).slice(0, expanded ? M.HISTORY : 5) },
      { title: `Failed calls (${failed.length})`, rows: failed.sort(newestFirst) }
    ].filter(s => s.rows.length).sort((a, b) => newestFirst(a.rows[0], b.rows[0]))) lists.push({ title: sec.title, items: sec.rows.map(c => c.row) });
  }

  /** @param {any} n @param {any} model @param {boolean} [expanded] */
  function describe(n, model, expanded = false) {
    const state = stateOf(n);
    /** @type {{ cls: string, className: string, kindName: string, title: string, status: string, stateName: string, stateLine: string, facts: Array<[string, string]>, lists: Array<{ title: string, items: any[] }> }} */
    const out = { cls: n.cls, className: own(M.CLASS_NAME, n.cls) ? M.CLASS_NAME[n.cls] : String(n.cls || ''), kindName: kindName(n), title: n.label, status: n.status, stateName: state.name,
      stateLine: n.cls === 'stack' ? '' : state.name + (n.grade ? ` (${n.grade})` : ''), facts: [], lists: [] };
    const fact = (l, v) => { if (v !== '' && v != null) out.facts.push([l, String(v)]); };
    if (n.cls === 'agent') {
      const s = model.sessions.get(n.owner);
      out.title = agentName(n);
      fact('Provider', providerName(n.kind)); fact('Tab title', text(n.title)); fact('Workspace', text(n.space));
      fact('Folder', n.root || 'not reported yet'); fact('Calls', sourceOf(n)); fact('Model', n.model); fact('Context', contextOf(n)); fact('Column', n.col + 1);
      if (n.wait) fact('Waiting for', `${n.wait.why}${n.wait.tool ? ' for ' + n.wait.tool : ''} (${n.wait.grade})`);
      fact('Calls made', `${n.calls}, ${n.open} open, ${n.failed} failed`);
      fact('Subagents', s ? [...s.nodes].filter(id => model.nodes.get(id)?.cls === 'subagent').length : 0);
    } else if (n.cls === 'subagent') {
      out.title = subagentName(n);
      fact('Provider', providerName(providerOf(n, model))); fact('Type', n.type); fact('Agent', ownerLabel(n, model)); fact('Calls seen', n.calls);
      if (n.reported != null) fact('Reported at stop', plural(n.reported, 'call') + (n.ms == null ? '' : `, ${n.ms} ms`));
    } else if (n.cls === 'tool') {
      fact('Tool', n.tool); fact('Kind of call', n.toolClass); fact('Agent', ownerLabel(n, model));
      fact('Calls', `${n.calls}, ${n.open} open, ${n.failed} failed`); fact('Last call', result(n));
    } else if (n.cls === 'mcp') {
      fact('Server', n.server); fact('Configured in', n.source ? n.source + ' settings' : '');
      fact('Calls', `${n.calls}, ${n.open} open, ${n.failed} failed`); fact('Last call', result(n));
      fact('Used by', [...n.usedBy].map(k => { const a = model.nodes.get(model.sessions.get(k)?.agentId); return a ? sessionName(a) : ''; }).filter(Boolean).join(', '));
      out.lists.push({ title: `Tools (${n.ports.size + n.morePorts})`, items: [...n.ports.values()].map(p => `${p.name}  ${plural(p.calls, 'call')}${p.open ? `, ${p.open} open` : ''}${p.failed ? `, ${p.failed} failed` : ''}`) });
    } else if (n.cls === 'resource' && n.drawer) {
      out.className = 'Folder drawer'; out.title = n.folder === '.' ? 'root' : n.folder === '(other folders)' ? 'Other folders' : n.folder;
      fact('Files', plural(n.count || 0, 'file')); if (n.editedCount) fact('Edited', plural(n.editedCount, 'file'));
      fact('State', n.drawerOpen ? 'Expanded in 3D' : 'Collapsed'); fact('Agent', ownerLabel(n, model));
    } else if (n.cls === 'resource' && n.file) {
      out.className = 'File';
    } else if (n.cls === 'resource') {
      fact('Kind', kindName(n)); fact(n.kind === 'url' ? 'Host' : n.kind === 'file' ? 'Folder' : 'Item', n.group); fact('Agent', ownerLabel(n, model));
      fact('Touches', `${n.touches}: read ${n.reads}, write ${n.writes}, search ${n.searches}, unknown ${n.unknowns}`);
      const owner = model.sessions.get(n.owner), ws = model.nodes.get(owner?.agentId)?.ws, accesses = [];
      let touches = 0;
      for (const s of model.sessions.values()) {
        const ag = model.nodes.get(s.agentId);
        if (s !== owner && n.kind !== 'url' && !(n.kind === 'file' && ws && ag?.ws === ws && !n.outside)) continue;
        const r = model.nodes.get(`r:${s.key}:${n.outside ? 'outside' : n.kind}:${n.group}`);
        if (!r) continue;
        touches += r.touches;
        for (const a of r.access || []) accesses.push({ a, session: s, resource: r, agent: ag });
      }
      accesses.reverse().sort((l, r) => r.a.t - l.a.t);
      const rows = accesses.slice(0, M.HISTORY).map(({ a, session, resource, agent }) => {
        const caller = model.nodes.get(a.by), actor = caller?.cls === 'subagent' ? subagentName(caller) : sessionName(agent);
        const cur = session.calls.get(a.call), fin = session.history.findLast(c => c.call === a.call && (c.t === a.t || c.t > a.t && c.touched?.includes(resource.id)));
        const outcome = fin ? callStatus(fin) : cur && cur.t <= a.t ? 'open' : '', tool = a.tool || fin?.what, member = a.member || n.group;
        return callRow(session, a.call, caller, fin?.ok != null, [actor, tool, a.op, member, a.grade, outcome], { tool, actor, member, op: a.op, state: outcome, at: a.t, access: [a.t, a.member] });
      });
      out.lists.push({ title: 'Access feed', items: rows.length ? rows : ['Waiting for the next reported access.'] });
      if (touches > rows.length) fact('Earlier accesses', touches - rows.length);
      const members = [...n.members.entries()].sort((a, b) => b[1].last - a[1].last);
      if (members.length) {
        const vis = expanded ? members : members.slice(0, 8), total = members.length + n.more;
        const items = vis.map(([nm, m]) => `${nm}  read ${m.reads}, write ${m.writes}${m.searches ? ', search ' + m.searches : ''}${m.unknowns ? ', unknown ' + m.unknowns : ''}`);
        if (total > vis.length) items.push(`and ${total - vis.length} more`);
        out.lists.push({ title: `${n.kind === 'url' ? 'Pages' : n.kind === 'file' ? 'Files' : 'Parts'} (${total})`, items });
      }
      const clashes = [...model.arcs.values()].filter(a => a.a === n.id || a.b === n.id);
      if (clashes.length) out.lists.push({ title: 'Also written by', items: clashes.map(a => `${ownerLabel(model.nodes.get(a.a === n.id ? a.b : a.a), model)}: ${a.paths.join(', ')}`) });
    } else {
      const folded = model.foldedIn(n), cell = model.cell(n.col, n.floor);
      fact('Holds', plural(n.count, 'item') + ' with no slot'); fact('In use now', n.open || '');
      if (n.col !== L.DOCK) { const a = model.nodes.get('a:' + model.columns[n.col]); fact('Agent', a ? agentName(a) : ''); }
      const items = folded.slice(expanded ? 0 : -12).reverse().map(f => (f.cls === 'subagent' ? subagentName(f) : f.label));
      if (n.count > items.length) items.push(`and ${n.count - items.length} more${cell.dropped ? ` (${cell.dropped} no longer remembered)` : ''}`);
      out.lists.push({ title: 'Folded', items });
    }
    if (expanded && n.outcome) fact('Last turn outcome', n.outcome);
    if (n.cls !== 'stack' && n.cls !== 'resource') callLists(n, model, out.lists, expanded);
    return out;
  }

  const TIME_CHOICES = Object.freeze({ style: Object.freeze(['time-and-age', 'time', 'age', 'off']), clock: Object.freeze(['24-hour', '12-hour']), seconds: Object.freeze([true, false]), timeZone: Object.freeze(['local', 'utc']) });
  const TIME_DEFAULTS = /** @type {Readonly<{ style: string, clock: string, seconds: boolean, timeZone: string }>} */ (
    Object.freeze(Object.fromEntries(Object.entries(TIME_CHOICES).map(([k, list]) => [k, list[0]])))
  );
  /** @param {any} [value] @returns {{ style: string, clock: string, seconds: boolean, timeZone: string }} */
  function timeSettings(value) {
    /** @type {{ style: string, clock: string, seconds: boolean, timeZone: string, [key: string]: any }} */
    const out = { ...TIME_DEFAULTS };
    if (value && typeof value === 'object') for (const k of Object.keys(TIME_CHOICES)) if (own(value, k) && TIME_CHOICES[k].includes(value[k])) out[k] = value[k];
    return out;
  }
  function span(ms) {
    if (!(ms >= 0) || !Number.isFinite(ms)) return '';
    if (ms < 1000) return Math.round(ms) + ' ms';
    const s = Math.floor(ms / 1000);
    if (ms < 10000) return (ms / 1000).toFixed(1) + ' s';
    if (s < 60) return s + ' s';
    if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ' ' + (s % 60) + ' s' : ''}`;
    if (s < 172800) return `${Math.floor(s / 3600)} h${Math.floor(s / 60) % 60 ? ' ' + (Math.floor(s / 60) % 60) + ' min' : ''}`;
    return Math.floor(s / 86400) + ' d';
  }
  function ago(ms) {
    if (!Number.isFinite(ms)) return '';
    const s = Math.max(0, ms) / 1000;
    if (s < 5) return 'just now';
    if (s < 60) return Math.floor(s) + ' s ago';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    if (s < 86400 * 60) return Math.floor(s / 86400) + ' d ago';
    return s < 86400 * 730 ? Math.floor(s / (86400 * 30.44)) + ' mo ago' : Math.floor(s / (86400 * 365.25)) + ' yr ago';
  }
  const formats = new Map(), fmt = (k, opts) => (formats.has(k) ? formats.get(k) : (formats.set(k, new Intl.DateTimeFormat('en-US', opts)), formats.get(k)));
  const zoneOf = s => (s.timeZone === 'utc' ? 'UTC' : undefined);
  function clockTime(t, s, now) {
    const tz = zoneOf(s), tw = s.clock === '12-hour';
    const time = fmt(`t|${s.clock}|${s.seconds}|${s.timeZone}`, { hour: tw ? 'numeric' : '2-digit', minute: '2-digit', second: s.seconds ? '2-digit' : undefined, hourCycle: tw ? 'h12' : 'h23', timeZone: tz }).format(t);
    const day = fmt('d|' + s.timeZone, { year: 'numeric', month: 'short', day: 'numeric', timeZone: tz }), yr = fmt('y|' + s.timeZone, { year: 'numeric', timeZone: tz });
    const date = day.format(t) === day.format(now) ? '' : yr.format(t) === yr.format(now) ? fmt('m|' + s.timeZone, { month: 'short', day: 'numeric', timeZone: tz }).format(t) + ', ' : day.format(t) + ', ';
    return date + time + (tz ? ' UTC' : '');
  }
  function fullTime(t, s) {
    if (!validTime(t)) return '';
    return fmt(`f|${s.clock}|${s.timeZone}`, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
      hourCycle: s.clock === '12-hour' ? 'h12' : 'h23', timeZoneName: 'short', timeZone: zoneOf(s) }).format(t);
  }
  /** @param {number} at @param {{ style: string, clock: string, seconds: boolean, timeZone: string }} s @param {number} now @param {{ live?: string, end?: number, ms?: number, prefix?: string }} [options] */
  function when(at, s, now, { live, end, ms, prefix } = {}) {
    const tNow = validTime(now) ? now : Date.now();
    if (live) {
      if (!validTime(at) || s.style === 'off') return live;
      const lasted = span(Math.max(0, tNow - at));
      return live + (s.style === 'age' ? ' · for ' + lasted : ` · since ${clockTime(at, s, tNow)} (${lasted})`);
    }
    if (!validTime(at) || s.style === 'off') return '';
    const parts = prefix ? [prefix] : [];
    if (s.style !== 'age') parts.push(clockTime(at, s, tNow));
    if (s.style !== 'time') parts.push(ago(tNow - at));
    const took = validTime(end) && end >= at ? end - at : ms;
    if (typeof took === 'number' && took >= 0 && Number.isFinite(took)) parts.push('took ' + span(took));
    return parts.join(' · ');
  }

  const api = { order, move, line, find, describe, clock, opens, act, sourceOf, contextOf, providerName, providerOf, agentName,
    TIME_CHOICES, TIME_DEFAULTS, timeSettings, validTime, span, ago, when, fullTime };
  if (inNode) module.exports = api; else root.MonitorNav = api;
})(typeof window === 'undefined' ? globalThis : window);
