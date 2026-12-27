// @ts-check
(function (root) {
  'use strict';
  const L = typeof module !== 'undefined' && module.exports ? require('./layout.js') : root.MonitorLayout;

  const VERSION = 1, TITLE_MAX = 120, HISTORY = 50, UNOBSERVED_CAP = 200, MEMBER_CAP = 40, MORE_CAP = 1000;
  const PORT_CAP = 8, PORT_MAX = 32, STACK_CAP = 200, ARC_CAP = 24, WRITER_CAP = 2000, CLOSED_CAP = 64, OPEN_CAP = 64;
  const STALE_MS = 30000, OVERFLOW_CAP = 64, NODE_LIMIT = 100000;
  const EVENTS = ['session.start', 'session.end', 'turn.start', 'turn.end', 'tool.start', 'tool.end', 'resource.touch',
    'mcp.start', 'mcp.end', 'subagent.start', 'subagent.stop', 'wait.start', 'wait.end', 'session.info',
    'task.update', 'process.start', 'process.update', 'process.end', 'clash.update'];
  const INFO = ['title', 'space', 'model', 'effort'], COUNTS = ['context', 'contextMax'];
  const AGENT_KINDS = ['claude', 'codex', 'grok', 'antigravity', 'gemini'];
  const CLASSES = ['agent', 'subagent', 'tool', 'resource', 'mcp'];
  const PROC_KINDS = ['asks', 'provider', 'test', 'build', 'server', 'git', 'install', 'mcp', 'browser', 'search', 'script', 'shell', 'session', 'other'];
  const TASK_STATES = ['queued', 'starting', 'running', 'review', 'failed', 'done'];
  const ATTENTIONS = ['working', 'idle', 'waiting'];
  const TASK_STATUS_MAP = { queued: 'idle', starting: 'working', running: 'working', review: 'needs', failed: 'failed', done: 'done' };
  const CLASS_NAME = { agent: 'Agent', subagent: 'Subagent', tool: 'Tool', resource: 'Resource', mcp: 'MCP server', stack: 'Stack' };
  const RESOURCE_KINDS = ['file', 'url', 'context'], TOUCH_KINDS = ['file', 'dir', 'url', 'search', 'mcp-resource'];
  const OPS = ['read', 'write', 'search', 'unknown'], WHYS = ['permission', 'question', 'idle'], OUTCOMES = ['done', 'failed', 'interrupted'];
  const STATES = {
    needs: { name: 'needs you', shape: 'pyramid', rank: 0 }, failed: { name: 'failed', shape: 'cross', rank: 1 },
    working: { name: 'working', shape: 'ring', rank: 2 }, unclear: { name: 'unclear', shape: 'diamond', rank: 3 },
    idle: { name: 'idle', shape: 'hourglass', rank: 4 }, done: { name: 'done', shape: 'dot', rank: 5 },
    rest: { name: 'at rest', shape: '', rank: 6 }
  };
  const SNAPSHOT = ['nodes', 'cells', 'columns', 'sessions', 'overflow', 'links', 'arcs', 'writers', 'rev', 'now', 'counts', 'leftOut'];

  const fail = msg => { throw new Error('monitor model: ' + msg); };
  const short = id => (id.length > 8 ? id.slice(0, 6) : id);
  const resourceOrder = (a, b) => (b.last - a.last) || ((b.lastSeq || 0) - (a.lastSeq || 0)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const linkId = (session, call, resource) => JSON.stringify(resource === undefined ? [session, call] : [session, call, resource]);

  function validate(e) {
    if (!e || typeof e !== 'object') fail('an event must be an object');
    if (e.v !== VERSION) fail('unknown schema version ' + e.v);
    if (!EVENTS.includes(e.ev)) fail('unknown event "' + e.ev + '"');
    if (!Number.isFinite(e.t)) fail(e.ev + ': t must be a number');
    if (!AGENT_KINDS.includes(e.agent)) fail(e.ev + ': unknown agent "' + e.agent + '"');
    if (typeof e.session !== 'string' || !e.session) fail(e.ev + ': session is missing');
    if (e.grade !== 'exact' && e.grade !== 'derived') fail(e.ev + ': grade must be exact or derived');
    const need = (...ks) => { for (const k of ks) if (typeof e[k] !== 'string' || !e[k]) fail(`${e.ev}: ${k} is missing`); };
    if (e.ev === 'tool.start') need('call', 'tool');
    else if (e.ev === 'tool.end') { need('call'); if (typeof e.ok !== 'boolean' && e.ok !== null) fail('tool.end: ok must be true, false or null (unknown)'); }
    else if (e.ev === 'mcp.start') need('call', 'server', 'tool');
    else if (e.ev === 'mcp.end') { need('call', 'server', 'tool'); if (typeof e.ok !== 'boolean' && e.ok !== null) fail('mcp.end: ok must be true, false or null (unknown)'); }
    else if (e.ev === 'resource.touch') {
      if (!TOUCH_KINDS.includes(e.kind)) fail(`resource.touch: unknown kind "${e.kind}"`);
      if (!OPS.includes(e.op)) fail(`resource.touch: unknown op "${e.op}"`);
    } else if (e.ev === 'subagent.start' || e.ev === 'subagent.stop') need('sub');
    else if (e.ev === 'session.start' || e.ev === 'session.info') {
      for (const k of INFO) if (e[k] !== undefined && (typeof e[k] !== 'string' || e[k].length > TITLE_MAX)) fail(`${e.ev}: ${k} must be a short text`);
      for (const k of COUNTS) if (e[k] !== undefined && !(Number.isSafeInteger(e[k]) && e[k] > 0 && e[k] < 1e9)) fail(`${e.ev}: ${k} must be a count of tokens`);
      if (e.ev === 'session.info' && !INFO.some(k => typeof e[k] === 'string') && !COUNTS.some(k => e[k] !== undefined)) fail('session.info: nothing to say');
    } else if (e.ev === 'wait.start' && !WHYS.includes(e.why)) fail(`wait.start: unknown why "${e.why}"`);
    else if (e.ev === 'turn.end' && !OUTCOMES.includes(e.outcome)) fail(`turn.end: unknown outcome "${e.outcome}"`);
    else if (e.ev === 'process.start' || e.ev === 'process.update' || e.ev === 'process.end') {
      need('id');
      if (e.id.length > 120) fail(`${e.ev}: id is too long`);
      if (e.pid !== undefined && e.pid !== null && !(Number.isSafeInteger(e.pid) && e.pid >= 0 && e.pid < 1e9)) fail(`${e.ev}: pid must be a non-negative integer`);
      if (e.exit !== undefined && e.exit !== null && !Number.isSafeInteger(e.exit)) fail(`${e.ev}: exit must be an integer or null`);
      if (e.program !== undefined && e.program !== null && (typeof e.program !== 'string' || e.program.length > TITLE_MAX)) fail(`${e.ev}: program must be a short text`);
      if (e.doing !== undefined && e.doing !== null && (typeof e.doing !== 'string' || e.doing.length > 400)) fail(`${e.ev}: doing must be a short text`);
      if (e.command !== undefined && e.command !== null && (typeof e.command !== 'string' || e.command.length > 1024)) fail(`${e.ev}: command must be a short text`);
      if (e.procKind !== undefined && e.procKind !== null && typeof e.procKind !== 'string') fail(`${e.ev}: procKind must be a string`);
      if (e.shared !== undefined && typeof e.shared !== 'boolean') fail(`${e.ev}: shared must be a boolean`);
    } else if (e.ev === 'task.update') {
      const okId = v => (typeof v === 'string' && v.length <= 64) || (Number.isSafeInteger(v) && v >= 0 && v < 1e9);
      for (const k of INFO) if (e[k] !== undefined && (typeof e[k] !== 'string' || e[k].length > TITLE_MAX)) fail(`task.update: ${k} must be a short text`);
      if (e.taskId !== undefined && e.taskId !== null && !okId(e.taskId)) fail('task.update: taskId must be a short id');
      if (e.taskState !== undefined && e.taskState !== null && !TASK_STATES.includes(e.taskState)) fail(`task.update: unknown taskState "${e.taskState}"`);
      if (e.attention !== undefined && e.attention !== null && !ATTENTIONS.includes(e.attention)) fail(`task.update: unknown attention "${e.attention}"`);
      if (e.line !== undefined && e.line !== null && (typeof e.line !== 'string' || e.line.length > 400)) fail('task.update: line must be a short text');
      if (e.branch !== undefined && e.branch !== null && (typeof e.branch !== 'string' || e.branch.length > 200)) fail('task.update: branch must be a short text');
      if (e.worktree !== undefined && e.worktree !== null && (typeof e.worktree !== 'string' || e.worktree.length > 400)) fail('task.update: worktree must be a short text');
      if (e.parentTask !== undefined && e.parentTask !== null && !okId(e.parentTask)) fail('task.update: parentTask must be a short id or null');
      if (e.needs !== undefined && (!Array.isArray(e.needs) || e.needs.length > 64 || !e.needs.every(okId))) fail('task.update: needs must be a bounded list of ids');
      if (e.checks !== undefined && e.checks !== null && !['string', 'boolean', 'number', 'object'].includes(typeof e.checks)) fail('task.update: invalid checks');
      if (typeof e.checks === 'string' && e.checks.length > 120) fail('task.update: checks text is too long');
      if (Array.isArray(e.checks) && e.checks.length > 32) fail('task.update: checks list is too long');
      if (e.taskGrade !== undefined && e.taskGrade !== null && (typeof e.taskGrade !== 'string' || e.taskGrade.length > 40)) fail('task.update: taskGrade must be a short text');
      if (e.goalMode !== undefined && e.goalMode !== null && typeof e.goalMode !== 'boolean' && (typeof e.goalMode !== 'string' || e.goalMode.length > 40)) fail('task.update: invalid goalMode');
      if (e.swarmMode !== undefined && e.swarmMode !== null && typeof e.swarmMode !== 'boolean' && (typeof e.swarmMode !== 'string' || e.swarmMode.length > 40)) fail('task.update: invalid swarmMode');
    } else if (e.ev === 'clash.update') {
      const target = e.resource_target ?? e.path;
      if (typeof target !== 'string' || !target || target.length > 400) fail('clash.update: resource_target is missing');
      for (const k of ['task_ids', 'tasks', 'sessions']) {
        if (e[k] !== undefined && (!Array.isArray(e[k]) || e[k].length > 32 || !e[k].every(v => (typeof v === 'string' && v.length > 0 && v.length <= 120) || (Number.isSafeInteger(v) && v >= 0)))) {
          fail(`clash.update: ${k} must be a bounded list of task or session ids`);
        }
      }
    }
  }

  /** @param {any} e @returns {{ kind: string, key: string, member: string, outside?: boolean, whole?: boolean }} */
  function groupOf(e) {
    if (e.kind === 'file' || e.kind === 'dir') {
      if (typeof e.path !== 'string') {
        const name = e.path?.name || '?', dir = e.kind === 'dir';
        const whole = typeof e.path?.path === 'string' && e.path.path ? e.path.path.replace(/\/+$/, '') : null;
        return { kind: 'file', key: (whole ?? '(outside the workspace)/' + name) + (dir ? '/' : ''), member: dir ? '' : name, outside: true, ...(whole !== null && { whole: true }) };
      }
      const p = e.path.replace(/\\/g, '/').replace(/^\.\//, '');
      return e.kind === 'dir' ? { kind: 'file', key: (p.replace(/\/+$/, '') || '.') + '/', member: '' }
        : { kind: 'file', key: p, member: p.slice(p.lastIndexOf('/') + 1) };
    }
    if (e.kind === 'url') {
      const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)([^?#]*)/i.exec(e.url || '');
      return { kind: 'url', key: m ? m[1] : '(unknown host)', member: m ? (m[2] || '/') : '?' };
    }
    return e.kind === 'search' ? { kind: 'context', key: 'web search', member: '' }
      : { kind: 'context', key: 'MCP resource / ' + (e.server || '?'), member: e.scheme ? e.scheme + ':' : '' };
  }

  /** @returns {[string, object]} */
  function fileMember(n) { return [n.short, { reads: n.reads, writes: n.writes, searches: n.searches, unknowns: n.unknowns, last: n.last }]; }
  class SnapshotFile {
    constructor(id, col, group, shortName) {
      this.id = id; this.cls = 'resource'; this.col = col; this.kind = 'file'; this.group = group; this.label = group;
      this.more = 0; this.reads = 0; this.writes = 0; this.searches = 0; this.unknowns = 0; this.touches = 0;
      this.file = true; this.short = shortName;
    }
    get members() { return new Map([fileMember(this)]); }
    toJSON() {
      const { id, cls, col, kind, group, label } = this;
      return Object.assign({ id, cls, col, kind, group, label, members: { $map: [fileMember(this)] } }, this);
    }
  }

  class Model {
    constructor({ trackView = true } = {}) {
      this.trackView = trackView;
      /** @type {Map<string, any>} */ this.nodes = new Map();
      /** @type {Map<string, { col: number, floor: string, slots: Array<string | null>, folded: string[], dropped: number }>} */ this.cells = new Map();
      /** @type {Array<string | null>} */ this.columns = [];
      /** @type {Map<string, any>} */ this.sessions = new Map();
      /** @type {Map<string, { start?: any, info?: any, wait?: any }>} */ this.overflow = new Map();
      /** @type {Map<string, any>} */ this.links = new Map();
      /** @type {Map<string, any>} */ this.arcs = new Map();
      /** @type {Map<string, Map<string, string>>} */ this.writers = new Map();
      /** @type {any[]} */ this.closed = [];
      /** @type {Set<string>} */ this.changed = new Set();
      this.structure = false; this.rev = 0; this.now = 0;
      this.counts = { events: 0, rejected: 0 };
      /** @type {{ events: number, arcs: number, calls?: number }} */ this.leftOut = { events: 0, arcs: 0 };
    }

    markChanged(id) { if (this.trackView) this.changed.add(id); }
    cell(col, floor) {
      const k = col + '|' + floor;
      let c = this.cells.get(k);
      if (!c) this.cells.set(k, c = { col, floor, slots: new Array(L.SLOTS).fill(null), folded: [], dropped: 0 });
      return c;
    }
    stackId(col, floor) { return `k:${col}:${floor}`; }
    syncStack(cell) {
      const id = this.stackId(cell.col, cell.floor), count = cell.folded.length + cell.dropped;
      let stack = this.nodes.get(id);
      if (!count) { if (stack) { this.nodes.delete(id); cell.slots[L.STACK_SLOT] = null; this.structure = true; this.markChanged(id); } return; }
      if (!stack) {
        stack = { id, cls: 'stack', of: cell.floor === 'agent' ? 'subagent' : cell.floor, col: cell.col, floor: cell.floor, slot: L.STACK_SLOT, folded: false, status: 'rest', open: 0, count: 0, first: this.now, last: this.now };
        this.nodes.set(id, stack); cell.slots[L.STACK_SLOT] = id; this.structure = true;
      }
      let open = 0;
      for (const fid of cell.folded) open += this.nodes.get(fid).open;
      if (stack.count !== count || stack.open !== open) {
        stack.count = count; stack.open = open; stack.label = '+' + count; stack.status = open ? 'working' : 'rest'; this.markChanged(id);
      }
    }
    isIdle(n) { return n.cls !== 'agent' && n.cls !== 'stack' && n.open === 0 && n.status !== 'working' && n.status !== 'needs'; }
    oldestIdle(cell, cls, before) {
      let best = null;
      for (const id of cell.slots) { const n = this.nodes.get(id); if (n && this.isIdle(n) && n.last < before && (!best || n.last < best.last)) best = n; }
      return best;
    }
    /** @param {any} node @returns {any} */
    addNode(node) {
      if (!CLASSES.includes(node.cls)) fail(`unknown node class "${node.cls}"`);
      if (this.nodes.has(node.id)) fail(`node "${node.id}" exists already`);
      node.floor = L.FLOOR_OF[node.cls]; node.folded = false; node.open = node.open || 0;
      node.status = node.status || 'rest'; node.first = node.last = this.now;
      const cell = this.cell(node.col, node.floor);
      this.nodes.set(node.id, node); this.structure = true; this.markChanged(node.id);
      const free = L.slotsFor(node.cls).find(s => cell.slots[s] == null);
      if (free !== undefined) { node.slot = free; cell.slots[free] = node.id; return node; }
      if (node.cls === 'agent') fail(`column ${node.col} has an agent already`);
      const vacant = cell.slots.findIndex((id, i) => i >= L.SLOTS && id == null);
      if (vacant >= 0 || cell.slots.length < L.SLOTS + STACK_CAP) { node.slot = vacant >= 0 ? vacant : cell.slots.length; cell.slots[node.slot] = node.id; return node; }
      const victim = this.oldestIdle(cell, node.cls, Infinity);
      if (victim) { const s = victim.slot; this.fold(victim); node.slot = s; cell.slots[s] = node.id; }
      else { node.slot = -1; node.folded = true; cell.folded.push(node.id); this.trimStack(cell); this.syncStack(cell); }
      return node;
    }
    fold(node) {
      const cell = this.cell(node.col, node.floor);
      cell.slots[node.slot] = null; node.slot = -1; node.folded = true; cell.folded.push(node.id);
      this.trimStack(cell); this.syncStack(cell); this.structure = true; this.markChanged(node.id);
    }
    trimStack(cell) {
      while (cell.folded.length > Math.max(0, STACK_CAP - (cell.slots.length - L.SLOTS))) {
        const i = cell.folded.findIndex(id => this.nodes.get(id).open === 0);
        if (i < 0) break;
        this.forget(this.nodes.get(cell.folded.splice(i, 1)[0])); cell.dropped++;
      }
    }
    trimSlots(cell) { while (cell.slots.length > L.SLOTS && cell.slots[cell.slots.length - 1] == null) cell.slots.pop(); }
    surface(node) {
      if (!node.folded) return;
      const cell = this.cell(node.col, node.floor);
      let slot = L.slotsFor(node.cls).find(s => cell.slots[s] == null), victim = null;
      if (slot === undefined && node.cls !== 'agent') {
        const vacant = cell.slots.findIndex((id, i) => i >= L.SLOTS && id == null);
        if (vacant >= 0) slot = vacant; else if (cell.slots.length < L.SLOTS + STACK_CAP) slot = cell.slots.length;
      }
      if (slot === undefined) { victim = this.oldestIdle(cell, node.cls, this.now - STALE_MS); if (!victim) return; slot = victim.slot; }
      const fi = cell.folded.indexOf(node.id);
      if (fi >= 0) cell.folded.splice(fi, 1);
      if (victim) this.fold(victim);
      node.folded = false; node.slot = slot; cell.slots[slot] = node.id;
      this.syncStack(cell); this.structure = true; this.markChanged(node.id);
    }
    forget(node) {
      this.nodes.delete(node.id); this.markChanged(node.id); this.structure = true;
      this.sessions.get(node.owner)?.nodes.delete(node.id);
      for (const [id, l] of this.links) if (l.from === node.id || l.to === node.id) this.links.delete(id);
      for (const [id, a] of this.arcs) if (a.a === node.id || a.b === node.id) this.arcs.delete(id);
    }
    removeNode(node) {
      const cell = this.cell(node.col, node.floor);
      if (node.folded) { const fi = cell.folded.indexOf(node.id); if (fi >= 0) cell.folded.splice(fi, 1); }
      else { cell.slots[node.slot] = null; this.trimSlots(cell); }
      this.forget(node); this.syncStack(cell);
    }
    visibleId(id) { const n = this.nodes.get(id); return !n ? null : n.folded ? this.stackId(n.col, n.floor) : id; }
    touch(n) { n.last = this.now; this.markChanged(n.id); }
    setStatus(n, status, e) { if (n.status !== status) { n.status = status; n.since = e.t; n.grade = e.grade; } this.markChanged(n.id); }

    ensureSession(e) {
      const key = e.agent + ':' + e.session;
      let s = this.sessions.get(key);
      if (s) return s;
      if (e.ev === 'session.end') { this.overflow.delete(key); return null; }
      let col = -1;
      for (let i = 0; i < L.MAX_COLUMNS && col < 0; i++) if (this.columns[i] == null) col = i;
      if (col < 0) {
        const ended = [...this.sessions.values()].filter(x => x.ended).sort((a, b) => a.endedAt - b.endedAt)[0];
        if (ended) { col = ended.col; this.removeSession(ended); }
      }
      if (col < 0) { this.keep(key, e); return null; }
      this.overflow.delete(key);
      s = { key, col, kind: e.agent, session: e.session, agentId: 'a:' + key, turnOpen: false, ended: false, endedAt: 0, calls: new Map(), history: [], nodes: new Set() };
      this.sessions.set(key, s); this.columns[col] = key;
      this.own(s, this.addNode({
        id: s.agentId, cls: 'agent', col, kind: e.agent, label: e.agent + ' ' + short(e.session), session: e.session, ws: e.ws || '',
        status: e.ev === 'session.start' ? 'idle' : 'unclear', grade: e.grade, since: e.t, calls: 0, failed: 0,
        model: '', effort: '', turn: '', wait: null, root: '', card: '', collector: false, title: '', space: ''
      }));
      return s;
    }
    keep(key, e) {
      /** @type {{ start?: any, info?: any, wait?: any }} */
      const kept = this.overflow.get(key) || {};
      if (e.ev === 'session.start') kept.start = e;
      else if (e.ev === 'session.info') kept.info = { ...kept.info, ...e };
      else if (e.ev === 'wait.start' && e.why !== 'idle') kept.wait = e;
      else if (e.ev === 'wait.end' || e.ev === 'turn.start' || (e.ev === 'turn.end' && !e.asks)) delete kept.wait;
      if (!kept.start && !kept.info && !kept.wait) { this.overflow.delete(key); return; }
      this.overflow.set(key, kept);
      if (this.overflow.size > OVERFLOW_CAP) this.overflow.delete(this.overflow.keys().next().value);
    }
    drop(key) {
      this.overflow.delete(key);
      const s = this.sessions.get(key);
      if (!s) return false;
      for (const id of [...s.calls.keys()]) this.closeCall(s, id, null);
      this.removeSession(s);
      for (const n of [...this.nodes.values()]) if (n.cls === 'mcp' && !n.usedBy.size && !n.open) this.removeNode(n);
      this.rev++; this.placeLeftOut();
      return true;
    }
    placeLeftOut() {
      const now = this.now, events = this.counts.events;
      for (const [key, kept] of [...this.overflow.entries()]) {
        const list = [kept.start, kept.info, kept.wait].filter(Boolean);
        if (!list.length) { this.overflow.delete(key); continue; }
        if (this.sessions.size >= L.MAX_COLUMNS) break;
        for (const e of list) this.apply(e);
      }
      this.now = now; this.counts.events = events;
    }
    own(s, node) { node.owner = s.key; if (this.nodes.has(node.id)) s.nodes.add(node.id); return node; }
    removeSession(s) {
      const dead = s.nodes;
      for (const id of dead) { this.nodes.delete(id); this.markChanged(id); }
      for (const [id, l] of this.links) if (dead.has(l.from) || dead.has(l.to)) this.links.delete(id);
      for (const [id, a] of this.arcs) if (dead.has(a.a) || dead.has(a.b)) this.arcs.delete(id);
      for (const sv of this.nodes.values()) if (sv.cls === 'mcp') sv.usedBy.delete(s.key);
      for (const [p, who] of this.writers) { who.delete(s.key); if (!who.size) this.writers.delete(p); }
      for (const floor of L.floorsOf(s.col)) {
        const k = s.col + '|' + floor, stackId = this.stackId(s.col, floor);
        if (this.nodes.delete(stackId)) this.markChanged(stackId);
        this.cells.delete(k);
      }
      dead.clear();
      this.sessions.delete(s.key); this.columns[s.col] = null; this.structure = true;
    }
    agentOf(s) { return this.nodes.get(s.agentId); }
    subagent(s, sub, e) {
      const id = `s:${s.key}:${sub}`;
      let n = this.nodes.get(id);
      if (!n) n = this.own(s, this.addNode({ id, cls: 'subagent', col: s.col, kind: s.kind, sub, type: '', label: 'subagent ' + short(sub), status: 'working', grade: e.grade, since: e.t, calls: 0, failed: 0 }));
      else if (e.ev !== 'subagent.stop') this.surface(n);
      return n;
    }
    callerOf(s, e) { return e.by && e.by !== '?' ? this.subagent(s, e.by, e) : this.agentOf(s); }
    tool(s, name, e) {
      const id = `t:${s.key}:${name}`;
      let n = this.nodes.get(id);
      if (!n) n = this.own(s, this.addNode({ id, cls: 'tool', col: s.col, tool: name, label: name, toolClass: e.class || 'other', calls: 0, failed: 0, lastOk: null, lastMs: null, lastError: '' }));
      else this.surface(n);
      return n;
    }
    /** @param {any} s @param {any} e */
    processNode(s, e) {
      const id = `p:${s.key}:${e.id}`;
      const rawKind = typeof e.procKind === 'string' ? e.procKind : typeof e.kind === 'string' ? e.kind : '';
      const procKind = PROC_KINDS.includes(rawKind) ? rawKind : 'other';
      let n = this.nodes.get(id);
      if (!n) {
        const program = typeof e.program === 'string' ? e.program : '';
        const doing = typeof e.doing === 'string' ? e.doing : '';
        const tool = program || procKind;
        n = this.own(s, this.addNode({
          id, cls: 'tool', col: s.col, tool, label: program || doing || (procKind + ' ' + short(e.id)),
          toolClass: 'other', isProcess: true, processId: e.id, procKind,
          pid: e.pid ?? null, program, doing, command: typeof e.command === 'string' ? e.command : '',
          shared: !!e.shared, exit: null, ended: false, calls: 1, open: 1, failed: 0,
          status: 'working', grade: e.grade, since: e.t, lastOk: null, lastMs: null, lastError: ''
        }));
      } else {
        if (e.ev !== 'process.end') this.surface(n);
        if (rawKind) n.procKind = procKind;
        if (e.pid !== undefined) n.pid = e.pid;
        if (typeof e.program === 'string') { n.program = e.program; n.tool = e.program || n.procKind || n.tool; }
        if (typeof e.doing === 'string') n.doing = e.doing;
        if (typeof e.command === 'string') n.command = e.command;
        if (typeof e.shared === 'boolean') n.shared = e.shared;
        n.label = n.program || n.doing || (n.procKind + ' ' + short(e.id));
      }
      return n;
    }
    /** @param {any} s @param {any} raw @returns {string} */
    resolveTaskNodeId(s, raw) {
      const want = String(raw);
      if (this.nodes.has(want)) return want;
      for (const n of this.nodes.values()) {
        if (n.cls === 'agent' && (String(n.taskId ?? '') === want || n.session === want || n.owner === want)) return n.id;
      }
      return want.includes(':') ? 'a:' + want : 'a:' + s.kind + ':' + want;
    }
    /** @param {any} s @param {any} e */
    applyClashUpdate(s, e) {
      const target = e.resource_target ?? e.path;
      const peers = [];
      const pushPeer = id => { if (id && id !== s.agentId && !peers.includes(id)) peers.push(id); };
      if (typeof e.b === 'string' && e.b) pushPeer(this.resolveTaskNodeId(s, e.b));
      if (typeof e.otherSession === 'string' && e.otherSession) pushPeer(this.resolveTaskNodeId(s, e.otherSession));
      const list = Array.isArray(e.task_ids) ? e.task_ids : Array.isArray(e.tasks) ? e.tasks : Array.isArray(e.sessions) ? e.sessions : null;
      if (list) for (const item of list) pushPeer(this.resolveTaskNodeId(s, item));
      const aId = typeof e.a === 'string' && e.a ? this.resolveTaskNodeId(s, e.a) : s.agentId;
      for (const bId of peers) {
        if (bId === aId) continue;
        const id = [aId, bId].sort().join(' ~ '), arc = this.arcs.get(id);
        if (e.active === false || e.resolved === true) {
          if (!arc) continue;
          const idx = arc.paths.indexOf(target);
          if (idx >= 0) arc.paths.splice(idx, 1);
          if (!arc.paths.length) this.arcs.delete(id);
          continue;
        }
        if (arc) { if (!arc.paths.includes(target) && arc.paths.length < 8) arc.paths.push(target); continue; }
        if (this.arcs.size >= ARC_CAP) { this.leftOut.arcs++; continue; }
        this.arcs.set(id, { id, a: aId, b: bId, paths: [target] });
      }
    }
    server(name, e) {
      const id = 'm:' + name;
      let n = this.nodes.get(id);
      if (!n) n = this.addNode({ id, cls: 'mcp', col: L.DOCK, server: name, label: name, source: e.serverSource || '', calls: 0, failed: 0, lastOk: null, lastMs: null, ports: new Map(), morePorts: 0, usedBy: new Set() });
      else this.surface(n);
      return n;
    }
    port(server, name) {
      let p = server.ports.get(name);
      if (!p) { if (server.ports.size >= PORT_MAX) { server.morePorts++; return null; } server.ports.set(name, p = { name, calls: 0, open: 0, failed: 0 }); }
      return p;
    }
    /** @param {{ col: number, floor: string, slots: Array<string | null>, folded: string[], dropped: number } | undefined} cell @param {any} [recent] */
    reorderResources(cell, recent) {
      if (!cell || cell.floor !== 'resource') return;
      const nodes = recent ? [recent] : [];
      let ordered = true;
      for (let i = 0; i < cell.slots.length; i++) {
        if (i === L.STACK_SLOT) continue;
        const id = cell.slots[i];
        if (id == null || id === recent?.id) continue;
        const node = this.nodes.get(id);
        if (!node) continue;
        if (ordered && nodes.length && resourceOrder(nodes[nodes.length - 1], node) > 0) ordered = false;
        nodes.push(node);
      }
      if (!nodes.length) return;
      if (!ordered) nodes.sort(resourceOrder);
      const len = nodes.length > L.STACK_SLOT ? nodes.length + 1 : L.SLOTS;
      if (cell.slots.length !== len) { cell.slots.length = len; this.structure = true; }
      for (let i = 0; i < nodes.length; i++) {
        const sl = i < L.STACK_SLOT ? i : i + 1, n = nodes[i];
        if (n.slot !== sl) { n.slot = sl; this.markChanged(n.id); this.structure = true; }
        cell.slots[sl] = n.id;
      }
      for (let i = nodes.length; i < L.STACK_SLOT; i++) cell.slots[i] = null;
    }
    resource(s, e, shared) {
      const g = shared?.group || groupOf(e), id = shared?.id || `r:${s.key}:${g.outside ? 'outside:' : g.kind + ':'}${g.key}`;
      if (shared) { shared.group = g; shared.id = id; }
      let n = this.nodes.get(id);
      if (!n) {
        const compact = !this.trackView && e.kind === 'file' && !g.outside && g.member;
        n = this.own(s, this.addNode(compact ? new SnapshotFile(id, s.col, g.key, g.member) : { id, cls: 'resource', col: s.col, kind: g.kind, group: g.key, label: g.key,
          members: new Map(), more: 0, reads: 0, writes: 0, searches: 0, unknowns: 0, touches: 0,
          ...(e.kind === 'file' && { file: true, short: g.member }), ...(g.outside && { outside: true }), ...(g.whole && { whole: true }) }));
        if (n.outside && n.file && !n.whole) n.label = g.member + ' (outside the workspace)';
        if (e.kind === 'dir') n.short = g.key.slice(0, -1).split('/').pop() + '/';
      } else this.surface(n);
      const field = { read: 'reads', write: 'writes', search: 'searches', unknown: 'unknowns' }[e.op];
      n[field]++; n.touches++;
      if (n.file && e.op === 'write') n.writeRevision = (n.writeRevision || 0) + 1;
      const call = s.calls.get(e.call), by = call?.caller || '', tool = call?.port || this.nodes.get(call?.target)?.label || '';
      let entry = shared?.entry;
      if (!entry || entry.by !== by || entry.tool !== tool) {
        entry = { t: e.t, op: e.op, member: g.member, call: e.call || '', by, tool, grade: e.grade };
        if (shared) shared.entry = entry;
      }
      if (!n.access) n.access = [entry];
      else { n.access.push(entry); if (n.access.length > HISTORY) n.access.shift(); }
      if (g.member && !(n instanceof SnapshotFile)) {
        let m = n.members.get(g.member);
        if (!m && n.members.size >= MEMBER_CAP) {
          const seen = n.moreSeen instanceof Set ? n.moreSeen : (n.moreSeen = new Set());
          if (!seen.has(g.member)) { n.more++; if (seen.size < MORE_CAP) seen.add(g.member); }
        } else {
          if (!m) n.members.set(g.member, m = { reads: 0, writes: 0, searches: 0, unknowns: 0, last: 0 });
          m[field]++; m.last = e.t;
        }
      }
      if (n.kind === 'url') { const cnt = n.members.size + n.more; n.label = cnt > 1 ? `${n.group} (${cnt} pages)` : n.group; }
      this.touch(n); n.lastSeq = this.counts.events;
      if (!n.folded) this.reorderResources(this.cell(n.col, n.floor), n);
      return n;
    }

    openCall(s, e, kind, target, port) {
      if (s.calls.has(e.call)) return;
      if (s.calls.size >= OPEN_CAP) { this.closeCall(s, s.calls.keys().next().value, null); this.leftOut.calls = (this.leftOut.calls || 0) + 1; }
      const caller = this.callerOf(s, e), agent = this.agentOf(s);
      const link = { id: linkId(s.key, e.call), kind, from: caller.id, to: target.id, call: e.call, session: s.key, what: e.tool, port: port ? port.name : '', unclear: e.by === '?', t: e.t };
      this.links.set(link.id, link);
      s.calls.set(e.call, { kind, target: target.id, caller: caller.id, port: link.port, links: [link.id], touched: [], t: e.t, ...(e.turn && { turn: e.turn }) });
      target.calls++; target.open++; this.touch(target); this.setStatus(target, 'working', e);
      if (port) { port.calls++; port.open++; }
      agent.calls++; agent.open = s.calls.size; this.touch(agent);
      if (caller !== agent) { caller.calls++; caller.open++; this.touch(caller); this.syncFolded(caller); }
      this.syncFolded(target);
    }
    closeCall(s, callId, e) {
      const call = s.calls.get(callId);
      if (!call) return null;
      s.calls.delete(callId);
      for (const id of call.links) {
        const l = this.links.get(id);
        if (!l) continue;
        const res = l.op === 'write' && this.nodes.get(l.to);
        if (res?.file) res.writeRevision = (res.writeRevision || 0) + 1;
        this.links.delete(id);
        if (this.trackView) { this.closed.push({ ...l, ok: e && typeof e.ok === 'boolean' ? e.ok : null }); if (this.closed.length > CLOSED_CAP) this.closed.shift(); }
      }
      const target = this.nodes.get(call.target), caller = this.nodes.get(call.caller), agent = this.agentOf(s);
      if (target) {
        target.open = Math.max(0, target.open - 1); this.markChanged(target.id);
        const port = call.port && target.ports?.get(call.port);
        if (port) port.open = Math.max(0, port.open - 1);
        this.syncFolded(target);
      }
      if (agent) { agent.open = s.calls.size; this.markChanged(agent.id); }
      if (caller && caller !== agent) { caller.open = Math.max(0, caller.open - 1); this.markChanged(caller.id); this.syncFolded(caller); }
      for (const id of call.touched) {
        const res = this.nodes.get(id);
        if (res) { res.open = Math.max(0, res.open - 1); res.status = res.open ? 'working' : 'rest'; this.markChanged(id); this.syncFolded(res); }
      }
      return call;
    }
    syncFolded(n) { if (n.folded) this.syncStack(this.cell(n.col, n.floor)); }
    endCall(s, e, kind) {
      const open = s.calls.get(e.call), prev = s.unobserved?.get(e.call);
      const late = e.ok !== null && prev && (!open || (!prev.resolved && prev.turn != null && prev.turn === e.turn && open.turn !== e.turn)) ? prev : null;
      if (late?.resolved) return;
      const call = late || this.closeCall(s, e.call, e);
      const target = call ? this.nodes.get(call.target) : kind === 'mcp' ? this.server(e.server, e) : this.tool(s, e.tool || 'unknown tool', e);
      const agent = this.agentOf(s), unseen = !call;
      if (unseen) { target.calls++; agent.calls++; }
      const ms = Number.isFinite(e.ms) ? e.ms : null, error = e.ok === false ? (e.error || 'failed') : '';
      if (e.ok === false) agent.failed++;
      if (target) {
        if (target.cls === 'mcp') {
          target.usedBy.add(s.key);
          const port = call ? target.ports.get(call.port) : this.port(target, e.tool);
          if (port && unseen) port.calls++;
          if (port && e.ok === false) port.failed++;
        }
        if (e.ok === false) target.failed++;
        const id = linkId(s.key, e.call);
        if (!late || target.lastUnobservedCall === id) {
          target.lastOk = e.ok; target.lastMs = ms; target.lastError = error;
          if (e.ok === null) target.lastUnobservedCall = id; else delete target.lastUnobservedCall;
          this.setStatus(target, target.open ? 'working' : e.ok === false ? 'failed' : 'rest', e);
        }
        this.touch(target);
      }
      const msGrade = e.msGrade || '';
      const what = !target ? (kind === 'mcp' ? e.server + ' / ' : '') + (e.tool || 'unknown tool') : target.cls === 'mcp' ? `${target.server} / ${e.tool}` : target.tool;
      if (e.ok === false) {
        const failures = s.failures ||= [];
        failures.push({ call: e.call, what, target: call?.target || target?.id, caller: call?.caller, touched: call?.touched, error, ms, t: late ? late.closedAt : e.t });
        if (failures.length > HISTORY) failures.shift();
      }
      if (late) {
        late.resolved = true;
        const entry = s.history.find(c => c.call === e.call && c.t === late.closedAt && c.ok === null);
        if (entry) { entry.ok = e.ok; entry.ms = ms; entry.msGrade = msGrade; entry.error = error; }
      } else {
        if (e.ok === null) {
          (s.unobserved ||= new Map()).set(e.call, { turn: call?.turn ?? e.turn, target: call?.target || target?.id, caller: call?.caller, touched: call?.touched, port: call?.port ?? (kind === 'mcp' ? e.tool : ''), closedAt: e.t });
          if (s.unobserved.size > UNOBSERVED_CAP) s.unobserved.delete(s.unobserved.keys().next().value);
        }
        s.history.push({ call: e.call, what, target: call?.target || target?.id, caller: call?.caller, touched: call?.touched, ok: e.ok, ms, msGrade, error, t: e.t });
        if (s.history.length > HISTORY) s.history.shift();
      }
    }
    clash(s, res, e) {
      if (!this.nodes.has(res.id)) return;
      const raw = typeof e.path === 'string' ? e.path : typeof e.path?.path === 'string' ? e.path.path : '';
      const outside = typeof e.path !== 'string';
      if (!raw || (!outside && !e.ws)) return;
      const p = outside ? raw : raw.replace(/\\/g, '/').replace(/^\.\//, ''), key = (outside ? '(outside)' : e.ws) + '|' + p;
      let who = this.writers.get(key);
      if (!who) { if (this.writers.size >= WRITER_CAP) this.writers.delete(this.writers.keys().next().value); this.writers.set(key, who = new Map()); }
      who.set(s.key, res.id);
      for (const [other, otherId] of who) {
        if (other === s.key || !this.nodes.has(otherId)) continue;
        const id = [res.id, otherId].sort().join(' ~ '), arc = this.arcs.get(id);
        if (arc) { if (!arc.paths.includes(p) && arc.paths.length < 8) arc.paths.push(p); continue; }
        if (this.arcs.size >= ARC_CAP) { this.leftOut.arcs++; continue; }
        this.arcs.set(id, { id, a: res.id, b: otherId, paths: [p] });
      }
    }

    apply(e, shared = null) {
      validate(e);
      this.counts.events++; this.rev++; this.now = e.t;
      const s = this.ensureSession(e);
      if (!s) { if (e.ev !== 'session.end') this.leftOut.events++; return; }
      const agent = this.agentOf(s);
      this.touch(agent);
      if (s.ended && e.ev !== 'session.end' && e.ev !== 'session.info') s.ended = false;
      if (!agent.collector && typeof e.src === 'string' && e.src.startsWith('hook:')) agent.collector = true;
      if (e.root && typeof e.root.name === 'string' && e.root.name && agent.root !== e.root.name) {
        agent.root = e.root.name; agent.card = typeof e.root.card === 'string' ? e.root.card : ''; agent.label = e.agent + ' ' + e.root.name;
      }
      if (e.ev === 'session.start' || e.ev === 'session.info') {
        for (const k of INFO) if (typeof e[k] === 'string' && (k !== 'model' || e[k] || e.ev === 'session.info')) agent[k] = e[k];
        for (const k of COUNTS) if (Number.isSafeInteger(e[k])) agent[k] = e[k];
      }
      switch (e.ev) {
        case 'session.info': break;
        case 'session.start': s.ended = false; agent.model = e.model || agent.model; agent.source = e.source || ''; this.setStatus(agent, s.turnOpen ? 'working' : agent.source === 'process' ? 'unclear' : 'idle', e); break;
        case 'session.end':
          for (const id of [...s.calls.keys()]) this.closeCall(s, id, null);
          for (const id of s.nodes) { const n = this.nodes.get(id); if (n?.cls === 'subagent' && n.status === 'working') this.setStatus(n, 'done', e); }
          s.turnOpen = false; s.ended = true; s.endedAt = e.t; agent.wait = null; agent.reason = e.reason || ''; this.setStatus(agent, 'done', e); break;
        case 'turn.start': s.turnOpen = true; agent.turn = e.turn || ''; agent.wait = null; this.setStatus(agent, 'working', e); break;
        case 'turn.end':
          if (s.kind === 'codex' && e.turn) {
            for (const [id, c] of s.calls) if (c.turn === e.turn) this.endCall(s, { ...e, call: id, tool: this.links.get(c.links[0])?.what || c.port, ok: null, grade: 'derived' }, c.kind);
            if (s.turnOpen && agent.turn && agent.turn !== e.turn) break;
          }
          s.turnOpen = false; agent.outcome = e.outcome; agent.wait = null;
          if (e.outcome === 'failed') this.setStatus(agent, 'failed', e);
          else if (e.outcome === 'interrupted') this.setStatus(agent, 'unclear', e);
          else if (e.asks) { agent.wait = { why: 'question', tool: '', since: e.t, grade: 'derived' }; this.setStatus(agent, 'needs', e); }
          else this.setStatus(agent, 'idle', e);
          break;
        case 'wait.start':
          if (e.why === 'idle') { if (agent.status === 'working') this.setStatus(agent, 'idle', e); if (!agent.wait) agent.wait = { why: 'idle', tool: '', since: e.t, grade: e.grade }; }
          else { agent.wait = { why: e.why, tool: e.tool || '', since: e.t, grade: e.grade }; this.setStatus(agent, 'needs', e); }
          break;
        case 'wait.end':
          agent.wait = null; agent.answer = e.answer || '';
          if (s.turnOpen || s.calls.size > 0) this.setStatus(agent, 'working', e); else if (agent.status === 'needs') this.setStatus(agent, 'idle', e);
          break;
        case 'tool.start': this.openCall(s, e, 'tool', this.tool(s, e.tool, e)); break;
        case 'tool.end': this.endCall(s, e, 'tool'); break;
        case 'mcp.start': { const sv = this.server(e.server, e); sv.usedBy.add(s.key); this.openCall(s, e, 'mcp', sv, this.port(sv, e.tool)); break; }
        case 'mcp.end': this.endCall(s, e, 'mcp'); break;
        case 'resource.touch': {
          const res = this.resource(s, e, shared), call = e.call && s.calls.get(e.call);
          if (e.kind === 'file' && e.op === 'write') this.clash(s, res, e);
          if (!call) break;
          const id = linkId(s.key, e.call, res.id);
          if (this.links.has(id)) break;
          this.links.set(id, { id, kind: 'touch', from: call.target, to: res.id, call: e.call, session: s.key, op: e.op, what: res.label, t: e.t });
          call.links.push(id);
          if (!call.touched.length) call.touched = [res.id]; else call.touched.push(res.id);
          res.open++; this.setStatus(res, 'working', e); this.syncFolded(res); break;
        }
        case 'subagent.start': { const sub = this.subagent(s, e.sub, e); sub.type = e.type || sub.type; sub.parentCall = e.parentCall || ''; sub.label = (sub.type || 'subagent') + ' ' + short(e.sub); this.touch(sub); this.setStatus(sub, 'working', e); break; }
        case 'subagent.stop': { const sub = this.subagent(s, e.sub, e); sub.type = e.type || sub.type; sub.reported = Number.isFinite(e.calls) ? e.calls : null; sub.ms = Number.isFinite(e.ms) ? e.ms : null; this.touch(sub); this.setStatus(sub, 'done', e); break; }
        case 'process.start': {
          const pn = this.processNode(s, e);
          pn.ended = false; pn.exit = null; pn.open = 1; pn.lastOk = null; pn.lastError = '';
          this.touch(pn); this.setStatus(pn, 'working', e); this.syncFolded(pn); break;
        }
        case 'process.update': {
          const pn = this.processNode(s, e);
          if (!pn.ended) { pn.open = 1; this.setStatus(pn, 'working', e); }
          this.touch(pn); this.syncFolded(pn); break;
        }
        case 'process.end': {
          const pn = this.processNode(s, e);
          const exit = e.exit === undefined ? null : e.exit;
          pn.exit = exit; pn.ended = true; pn.endedAt = e.t; pn.open = 0;
          pn.lastOk = exit === 0 ? true : exit == null ? null : false;
          if (pn.lastOk === false) { pn.failed = (pn.failed || 0) + 1; pn.lastError = 'exit ' + exit; }
          this.touch(pn); this.setStatus(pn, exit === 0 ? 'done' : exit == null ? 'rest' : 'failed', e); this.syncFolded(pn); break;
        }
        case 'task.update': {
          for (const k of INFO) if (typeof e[k] === 'string') agent[k] = e[k];
          for (const k of ['taskId', 'taskState', 'attention', 'line', 'branch', 'worktree', 'parentTask', 'goalMode', 'swarmMode']) {
            if (e[k] !== undefined) agent[k] = k === 'taskId' && e[k] !== null ? String(e[k]) : e[k];
          }
          if (e.needs !== undefined) agent.needs = e.needs.map(v => String(v));
          if (e.checks !== undefined) agent.checks = e.checks && typeof e.checks === 'object' ? (Array.isArray(e.checks) ? e.checks.slice() : { ...e.checks }) : e.checks;
          if (e.taskGrade !== undefined) agent.taskGrade = e.taskGrade;
          const nextState = e.taskState;
          if (nextState === 'done') { s.turnOpen = false; agent.wait = null; this.setStatus(agent, 'done', e); }
          else if (nextState === 'failed') { s.turnOpen = false; agent.wait = null; this.setStatus(agent, 'failed', e); }
          else if (e.attention === 'waiting' || nextState === 'review') {
            if (!agent.wait) agent.wait = { why: 'question', tool: '', since: e.t, grade: e.grade };
            this.setStatus(agent, 'needs', e);
          } else if (e.attention === 'idle') {
            s.turnOpen = false;
            this.setStatus(agent, 'idle', e);
          } else if (e.attention === 'working' || (nextState && TASK_STATUS_MAP[nextState] === 'working')) {
            s.turnOpen = true; agent.wait = null; this.setStatus(agent, 'working', e);
          } else if (nextState && TASK_STATUS_MAP[nextState]) {
            this.setStatus(agent, TASK_STATUS_MAP[nextState], e);
          }
          this.markChanged(agent.id); break;
        }
        case 'clash.update': this.applyClashUpdate(s, e); break;
      }
    }

    tidy() {
      for (const s of [...this.sessions.values()]) if (s.ended) this.removeSession(s);
      for (const n of [...this.nodes.values()]) {
        if (n.cls === 'stack') this.nodes.delete(n.id);
        else if (n.cls === 'mcp' && !n.usedBy.size && !n.open) this.removeNode(n);
      }
      const cells = new Map(), order = [...this.sessions.values()].sort((a, b) => a.col - b.col), dock = this.cells.get(L.DOCK + '|mcp');
      if (dock) cells.set(L.DOCK + '|mcp', dock);
      this.columns = [];
      order.forEach((s, col) => {
        for (const f of L.floorsOf(col)) { const c = this.cells.get(s.col + '|' + f); if (c) { c.col = col; cells.set(col + '|' + f, c); } }
        for (const id of s.nodes) this.nodes.get(id).col = col;
        s.col = col; this.columns[col] = s.key;
      });
      this.cells = cells;
      for (const cell of cells.values()) {
        const slots = L.slotsFor(cell.floor === 'agent' ? 'subagent' : cell.floor), ag = cell.floor === 'agent' ? cell.slots[L.AGENT_SLOT] : null;
        const standing = slots.map(sl => cell.slots[sl]).filter(id => id != null).concat(cell.slots.slice(L.SLOTS).filter(id => id != null));
        cell.folded.sort((a, b) => this.nodes.get(b).last - this.nodes.get(a).last);
        while (standing.length < slots.length + STACK_CAP && cell.folded.length) standing.push(cell.folded.shift());
        cell.slots = new Array(L.SLOTS + Math.max(0, standing.length - slots.length)).fill(null);
        if (ag != null) cell.slots[L.AGENT_SLOT] = ag;
        standing.forEach((id, i) => { const sl = i < slots.length ? slots[i] : L.SLOTS + (i - slots.length), n = this.nodes.get(id); n.slot = sl; n.folded = false; cell.slots[sl] = id; });
        this.syncStack(cell);
        if (cell.floor === 'resource') this.reorderResources(cell);
      }
      this.placeLeftOut(); this.structure = true; this.rev++;
      if (this.trackView) for (const id of this.nodes.keys()) this.changed.add(id);
    }

    columnsInUse() { const out = []; this.columns.forEach((k, c) => { if (k != null) out.push(c); }); return out; }
    standing() { return [...this.nodes.values()].filter(n => !n.folded); }
    /** @param {number} [spread] */
    positions(spread) { const out = new Map(); for (const n of this.nodes.values()) if (!n.folded) out.set(n.id, L.position(n, spread, this)); return out; }
    classCounts() { const o = { agent: 0, subagent: 0, tool: 0, resource: 0, mcp: 0 }; for (const n of this.nodes.values()) if (n.cls in o) o[n.cls]++; return o; }
    foldedIn(stack) { return this.cell(stack.col, stack.floor).folded.map(id => this.nodes.get(id)); }
    takeChanges() { const out = { ids: this.changed, structure: this.structure }; this.changed = new Set(); this.structure = false; return out; }
    takeClosed() { const out = this.closed; this.closed = []; return out; }
    serialize() {
      const state = {}; for (const k of SNAPSHOT) state[k] = this[k];
      return JSON.stringify({ v: VERSION, state }, (_, v) => (v instanceof Map ? { $map: [...v] } : v instanceof Set ? { $set: [...v] } : v));
    }
  }

  function unsound(s) {
    const isM = v => v instanceof Map, isS = v => v instanceof Set, int = Number.isInteger, txt = v => typeof v === 'string';
    const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v) && !isM(v) && !isS(v);
    if (![s.nodes, s.cells, s.sessions, s.links, s.arcs, s.writers].every(isM)) return 'a table is not a table';
    if (!isM(s.overflow) || s.overflow.size > OVERFLOW_CAP || !Array.isArray(s.columns) || s.columns.length > L.MAX_COLUMNS) return 'the columns or the overflow';
    if (!Number.isFinite(s.rev) || !Number.isFinite(s.now) || !obj(s.counts) || !obj(s.leftOut)) return 'the counters';
    if (!Number.isFinite(s.counts.events) || !Number.isFinite(s.counts.rejected) || !Number.isFinite(s.leftOut.events) || !Number.isFinite(s.leftOut.arcs)) return 'the counters';
    if (s.nodes.size > NODE_LIMIT) return 'more nodes than a model can hold';
    for (const [id, n] of s.nodes) {
      if (!txt(id) || !/^[astmrkp]:/.test(id) || !obj(n) || n.id !== id) return 'a node id';
      if (n.cls !== 'stack' && !CLASSES.includes(n.cls)) return 'a node class';
      if (!int(n.col) || n.col < L.DOCK || n.col >= L.MAX_COLUMNS || !L.FLOORS.includes(n.floor)) return 'a node place';
      if (!int(n.slot) || n.slot < -1 || n.slot >= L.SLOTS + STACK_CAP || typeof n.folded !== 'boolean') return 'a node slot';
      if (!txt(n.label) || !Object.prototype.hasOwnProperty.call(STATES, n.status) || !Number.isFinite(n.open)) return 'a node label, state or count';
      if (!Number.isFinite(n.first) || !Number.isFinite(n.last)) return 'a node time';
      if (n.cls === 'stack' && (!['subagent', 'tool', 'resource', 'mcp'].includes(n.of) || !Number.isFinite(n.count))) return 'a stack';
      if (n.cls === 'mcp') {
        if (!isM(n.ports) || !isS(n.usedBy) || !txt(n.server)) return 'an MCP server';
        for (const p of n.ports.values()) if (!obj(p)) return 'an MCP server';
      }
      if (n.cls === 'resource') {
        if (!isM(n.members) || !RESOURCE_KINDS.includes(n.kind) || !txt(n.group) || !Number.isFinite(n.touches)) return 'a resource';
        if (n.access !== undefined && (!Array.isArray(n.access) || !n.access.every(obj))) return 'a resource';
        for (const m of n.members.values()) if (!obj(m)) return 'a resource';
      }
      if (n.cls === 'tool' && !txt(n.tool)) return 'a tool';
      if (n.cls === 'agent') {
        if (!txt(n.session) || !AGENT_KINDS.includes(n.kind)) return 'an agent';
        for (const k of INFO) if (n[k] !== undefined && (!txt(n[k]) || n[k].length > TITLE_MAX)) return "an agent's " + k;
      }
      if (n.cls === 'subagent' && n.kind !== undefined && !AGENT_KINDS.includes(n.kind)) return "a subagent's provider";
    }
    for (const [key, x] of s.sessions) {
      if (!txt(key) || !obj(x) || x.key !== key || !int(x.col) || x.col < 0 || x.col >= L.MAX_COLUMNS) return 'a session';
      const ag = txt(x.agentId) ? s.nodes.get(x.agentId) : null;
      if (!isM(x.calls) || !isS(x.nodes) || !Array.isArray(x.history) || !x.history.every(obj) || !ag || ag.cls !== 'agent' || ag.owner !== key) return "a session's parts";
      for (const nid of x.nodes) if (!txt(nid) || !s.nodes.has(nid)) return "a session's parts";
      if (x.failures !== undefined && (!Array.isArray(x.failures) || x.failures.length > HISTORY || !x.failures.every(obj))) return "a session's failed calls";
      if (x.unobserved !== undefined && (!isM(x.unobserved) || x.unobserved.size > UNOBSERVED_CAP)) return "a session's unobserved calls";
      if (s.columns[x.col] !== key) return "a session's column";
      for (const c of x.calls.values()) if (!obj(c) || !Array.isArray(c.links) || !Array.isArray(c.touched) || !txt(c.target)) return 'an open call';
    }
    for (const col of s.columns) if (col != null && (!txt(col) || !s.sessions.has(col))) return 'a column';
    for (const [ck, c] of s.cells) {
      if (!obj(c) || !int(c.col) || c.col < L.DOCK || c.col >= L.MAX_COLUMNS || !L.FLOORS.includes(c.floor) || ck !== c.col + '|' + c.floor) return 'a cell';
      if (!Array.isArray(c.slots) || c.slots.length < L.SLOTS || c.slots.length > L.SLOTS + STACK_CAP || !Array.isArray(c.folded) || !Number.isFinite(c.dropped)) return 'a cell';
      for (const id of c.slots) if (id != null && !s.nodes.has(id)) return "a cell's slot";
      for (const id of c.folded) if (!s.nodes.has(id)) return "a cell's stack";
    }
    for (const l of s.links.values()) if (!obj(l) || !txt(l.id) || !txt(l.from) || !txt(l.to) || !txt(l.kind)) return 'a link';
    for (const a of s.arcs.values()) if (!obj(a) || !txt(a.a) || !txt(a.b) || !Array.isArray(a.paths)) return 'an arc';
    for (const w of s.writers.values()) if (!isM(w)) return 'a writer';
    for (const [key, kept] of s.overflow) {
      if (!txt(key) || !obj(kept)) return 'the overflow';
      for (const [k, ev] of [['start', 'session.start'], ['info', 'session.info'], ['wait', 'wait.start']]) {
        if (kept[k] === undefined) continue;
        try { validate(kept[k]); } catch { return 'the overflow'; }
        if (kept[k].ev !== ev || kept[k].agent + ':' + kept[k].session !== key) return 'the overflow';
      }
    }
    return '';
  }

  function scopeRestoredLinks(model) {
    for (const s of model.sessions.values()) {
      for (const [id, call] of s.calls) {
        if (call.links[0] !== id) continue;
        const old = model.links.get(id), scoped = linkId(s.key, id), target = model.nodes.get(call.target);
        if (old?.session === s.key) { model.links.delete(id); model.links.set(scoped, { ...old, id: scoped }); }
        else if (target && model.nodes.has(call.caller)) model.links.set(scoped, { id: scoped, kind: call.kind, from: call.caller, to: target.id, call: id, session: s.key, what: target.tool || call.port, port: call.port, t: call.t });
        call.links[0] = scoped;
        for (let i = 1; i < call.links.length; i++) {
          const oldId = call.links[i], touch = model.links.get(oldId);
          if (touch?.session !== s.key) continue;
          const tid = linkId(s.key, id, touch.to);
          model.links.delete(oldId); model.links.set(tid, { ...touch, id: tid }); call.links[i] = tid;
        }
      }
    }
  }

  function restoreCollections(value) {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) { const it = value[i]; if (it && typeof it === 'object') value[i] = restoreCollections(it); }
    } else {
      for (const k in value) { const it = value[k]; if (it && typeof it === 'object' && Object.hasOwn(value, k)) value[k] = restoreCollections(it); }
      if (Array.isArray(value.$map) && Object.hasOwn(value, '$map') && Object.keys(value).length === 1) {
        if (!value.$map.every(e => Array.isArray(e) && e.length === 2)) fail('a snapshot of the wrong shape: a map entry');
        return new Map(value.$map);
      }
      if (Array.isArray(value.$set) && Object.hasOwn(value, '$set') && Object.keys(value).length === 1) return new Set(value.$set);
    }
    return value;
  }

  /** @param {string} text @returns {Model} */
  function load(text) {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || data.v !== VERSION || !data.state || typeof data.state !== 'object' || Array.isArray(data.state)) fail('a snapshot of another version');
    data.state = restoreCollections(data.state);
    const model = new Model();
    for (const k of SNAPSHOT) if (!Object.hasOwn(data.state, k)) fail(`a snapshot without "${k}"`);
    const wrong = unsound(data.state);
    if (wrong) fail('a snapshot of the wrong shape: ' + wrong);
    for (const k of SNAPSHOT) model[k] = data.state[k];
    scopeRestoredLinks(model);
    model.changed = new Set(model.nodes.keys()); model.structure = true;
    return model;
  }

  const isIdleParent = node => node?.cls === 'agent' && node.status === 'idle' && !node.open;
  const api = {
    isIdleParent,
    Model, create: (options = {}) => new Model(options), load, validate, groupOf, VERSION, EVENTS, AGENT_KINDS, CLASSES, CLASS_NAME,
    PROC_KINDS, TASK_STATES, ATTENTIONS,
    RESOURCE_KINDS, TOUCH_KINDS, OPS, WHYS, OUTCOMES, STATES, HISTORY, MEMBER_CAP, PORT_CAP, STACK_CAP, ARC_CAP, STALE_MS, TITLE_MAX, COUNTS, NODE_LIMIT
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MonitorModel = api;
})(typeof window === 'undefined' ? globalThis : window);
