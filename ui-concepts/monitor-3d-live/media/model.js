// @ts-check
/* Monitor 3D, working mock-up: the live model.
 *
 * It is fed one event at a time, in the vocabulary of docs/monitor-3d/02-live-signals.md section 11,
 * and changes in place: nothing is re-seeded or replayed. It holds five node classes (agent,
 * subagent, tool, resource, MCP server) and nothing else, because nothing else has a live signal.
 * A call is a link that exists from its start event to its end event.
 *
 * Copied from ui-concepts/monitor-3d/model.js. Added for live data (docs/monitor-3d/05-working-mockup.md):
 *   serialize() and load(): the hub sends its model as a snapshot, and the page carries on from it;
 *   drop(key): a session leaves at once (it ended, or its workspace is no longer open);
 *   an agent is named after its folder (session.start's `root.name`), and knows whether a
 *   collector reports for it (`collector`: an event whose `src` starts with "hook:" was seen);
 *   an agent carries the title of its session's tab (`title`), the name of the workspace it
 *   works in (`space`), and its model and effort (`model`, `effort`), all from session.start or
 *   the event `session.info`; a subagent carries
 *   its provider (`kind`), so agents and subagents can be coloured by provider.
 * The hub (Node) and the page load this one file, so the same events give the same slots.
 */
(function (root) {
  'use strict';
  const L = typeof module !== 'undefined' && module.exports ? require('./layout.js') : root.MonitorLayout;

  const VERSION = 1;
  const EVENTS = ['session.start', 'session.end', 'turn.start', 'turn.end', 'tool.start', 'tool.end', 'resource.touch',
    'mcp.start', 'mcp.end', 'subagent.start', 'subagent.stop', 'wait.start', 'wait.end', 'session.info'];
  const TITLE_MAX = 120;       // a session's title, as its tab shows it; and the name of the workspace it works in
  const INFO = ['title', 'space', 'model', 'effort'];   // what session.info, and session.start, may say about a session besides its state
  const COUNTS = ['context', 'contextMax'];             // and how full its context is, in tokens
  const AGENT_KINDS = ['claude', 'codex', 'grok', 'antigravity', 'gemini'];
  const CLASSES = ['agent', 'subagent', 'tool', 'resource', 'mcp'];
  const CLASS_NAME = { agent: 'Agent', subagent: 'Subagent', tool: 'Tool', resource: 'Resource', mcp: 'MCP server', stack: 'Stack' };
  const RESOURCE_KINDS = ['file', 'url', 'context'];
  const TOUCH_KINDS = ['file', 'dir', 'url', 'search', 'mcp-resource'];
  const OPS = ['read', 'write', 'search', 'unknown'];
  const WHYS = ['permission', 'question', 'idle'];
  const OUTCOMES = ['done', 'failed', 'interrupted'];
  /* One shape, one colour and one name for each state, most urgent first. The shapes are the ones
     the Godot looks use, so a state never borrows a class's silhouette. */
  const STATES = {
    needs: { name: 'needs you', shape: 'pyramid', rank: 0 },
    failed: { name: 'failed', shape: 'cross', rank: 1 },
    working: { name: 'working', shape: 'globe', rank: 2 },
    unclear: { name: 'unclear', shape: 'diamond', rank: 3 },
    idle: { name: 'idle', shape: 'hourglass', rank: 4 },
    done: { name: 'done', shape: 'dot', rank: 5 },
    rest: { name: 'at rest', shape: '', rank: 6 }
  };

  const HISTORY = 50;          // calls remembered for each session
  const UNOBSERVED_CAP = 200;  // Codex calls kept for late reconciliation, even after their history entry ages out
  const MEMBER_CAP = 40;       // pages or context parts remembered inside one resource
  const MORE_CAP = 1000;       // names past MEMBER_CAP kept only so a file is counted once
  const PORT_CAP = 8;          // ports drawn on one MCP server
  const PORT_MAX = 32;         // ports remembered on one MCP server
  const STACK_CAP = 200;       // folded items remembered in one stack; older ones become a bare count
  const ARC_CAP = 24;          // clash arcs drawn
  const WRITER_CAP = 2000;     // written paths remembered for clash arcs
  const CLOSED_CAP = 64;       // ended calls waiting for the view to take them
  const OPEN_CAP = 64;         // calls one session may have open at once; past it the oldest is closed unseen
  const STALE_MS = 30000;      // an idle node this old may give its slot to a folded node that woke up
  const OVERFLOW_CAP = 64;     // sessions left out past the last column; past it the one left out longest is forgotten

  const fail = message => { throw new Error('monitor model: ' + message); };
  const short = id => (id.length > 8 ? id.slice(0, 6) : id);
  const resourceOrder = (a, b) => (b.last - a.last) || ((b.lastSeq || 0) - (a.lastSeq || 0)) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const linkId = (session, call, resource) => JSON.stringify(resource === undefined ? [session, call] : [session, call, resource]);

  function validate(e) {
    if (!e || typeof e !== 'object') fail('an event must be an object');
    if (e.v !== VERSION) fail('unknown schema version ' + e.v);
    if (!EVENTS.includes(e.ev)) fail('unknown event "' + e.ev + '"');
    if (!Number.isFinite(e.t)) fail(e.ev + ': t must be a number');
    if (!AGENT_KINDS.includes(e.agent)) fail(e.ev + ': unknown agent "' + e.agent + '"');
    if (typeof e.session !== 'string' || !e.session) fail(e.ev + ': session is missing');
    if (e.grade !== 'exact' && e.grade !== 'derived') fail(e.ev + ': grade must be exact or derived');
    const need = (...keys) => { for (const k of keys) if (typeof e[k] !== 'string' || !e[k]) fail(e.ev + ': ' + k + ' is missing'); };
    if (e.ev === 'tool.start') need('call', 'tool');
    if (e.ev === 'tool.end') { need('call'); if (typeof e.ok !== 'boolean' && e.ok !== null) fail('tool.end: ok must be true, false or null (unknown)'); }
    if (e.ev === 'mcp.start') need('call', 'server', 'tool');
    if (e.ev === 'mcp.end') { need('call', 'server', 'tool'); if (typeof e.ok !== 'boolean' && e.ok !== null) fail('mcp.end: ok must be true, false or null (unknown)'); }
    if (e.ev === 'resource.touch') {
      if (!TOUCH_KINDS.includes(e.kind)) fail('resource.touch: unknown kind "' + e.kind + '"');
      if (!OPS.includes(e.op)) fail('resource.touch: unknown op "' + e.op + '"');
    }
    if (e.ev === 'subagent.start' || e.ev === 'subagent.stop') need('sub');
    if (e.ev === 'session.start' || e.ev === 'session.info') {
      for (const k of INFO) if (e[k] !== undefined && (typeof e[k] !== 'string' || e[k].length > TITLE_MAX)) fail(e.ev + ': ' + k + ' must be a short text');
      for (const k of COUNTS) if (e[k] !== undefined && !(Number.isSafeInteger(e[k]) && e[k] > 0 && e[k] < 1e9)) fail(e.ev + ': ' + k + ' must be a count of tokens');
      if (e.ev === 'session.info' && !INFO.some(k => typeof e[k] === 'string') && !COUNTS.some(k => e[k] !== undefined)) fail('session.info: nothing to say');
    }
    if (e.ev === 'wait.start' && !WHYS.includes(e.why)) fail('wait.start: unknown why "' + e.why + '"');
    if (e.ev === 'turn.end' && !OUTCOMES.includes(e.outcome)) fail('turn.end: unknown outcome "' + e.outcome + '"');
  }

  /**
   * Files have their own address, directory searches keep a trailing slash, and URLs share a host.
   * @param {any} e
   * @returns {{ kind: string, key: string, member: string, outside?: boolean, whole?: boolean }}
   */
  function groupOf(e) {
    if (e.kind === 'file' || e.kind === 'dir') {
      if (typeof e.path !== 'string') {
        // Outside the session's folder: its whole path when the hub kept it ("~/notes/a.txt", "C:/data/a.txt"), so two
        // files with one name stay apart and the host can open each; else its base name alone.
        const name = e.path?.name || '?', dir = e.kind === 'dir';
        const whole = typeof e.path?.path === 'string' && e.path.path ? e.path.path.replace(/\/+$/, '') : null;
        return { kind: 'file', key: (whole ?? '(outside the workspace)/' + name) + (dir ? '/' : ''),
          member: dir ? '' : name, outside: true, ...(whole !== null && { whole: true }) };
      }
      const path = e.path.replace(/\\/g, '/').replace(/^\.\//, '');
      if (e.kind === 'dir') return { kind: 'file', key: (path.replace(/\/+$/, '') || '.') + '/', member: '' };
      return { kind: 'file', key: path, member: path.slice(path.lastIndexOf('/') + 1) };
    }
    if (e.kind === 'url') {
      const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)([^?#]*)/i.exec(e.url || '');
      return { kind: 'url', key: m ? m[1] : '(unknown host)', member: m ? (m[2] || '/') : '?' };
    }
    if (e.kind === 'search') return { kind: 'context', key: 'web search', member: '' };
    return { kind: 'context', key: 'MCP resource / ' + (e.server || '?'), member: e.scheme ? e.scheme + ':' : '' };
  }

  // An in-workspace file has exactly one member, its basename. Its counts and
  // last access are identical to the file's. In snapshot-only models expose that
  // table on demand rather than keeping a second record and Map per file.
  /** @returns {[string, object]} */
  function fileMember(n) {
    return [n.short, { reads: n.reads, writes: n.writes, searches: n.searches, unknowns: n.unknowns, last: n.last }];
  }
  class SnapshotFile {
    constructor(id, col, group, short) {
      this.id = id; this.cls = 'resource'; this.col = col; this.kind = 'file';
      this.group = group; this.label = group;
      this.more = 0; this.reads = 0; this.writes = 0; this.searches = 0; this.unknowns = 0; this.touches = 0;
      this.file = true; this.short = short;
    }
    get members() { return new Map([fileMember(this)]); }
    toJSON() {
      // Preserve the v1 wire shape and key order, including optional node fields.
      const { id, cls, col, kind, group, label } = this;
      return Object.assign({ id, cls, col, kind, group, label, members: { $map: [fileMember(this)] } }, this);
    }
  }

  class Model {
    constructor({ trackView = true } = {}) {
      // Only a renderer drains takeChanges/takeClosed. The hub and replay builder
      // keep snapshots, so pending repaint IDs there would outlive their sessions.
      this.trackView = trackView;
      /** @type {Map<string, any>} */
      this.nodes = new Map();       // id -> node
      /** @type {Map<string, { col: number, floor: string, slots: Array<string | null>, folded: string[], dropped: number }>} */
      this.cells = new Map();       // "col|floor" -> { col, floor, slots[9], folded[], dropped }
      /** @type {Array<string | null>} */
      this.columns = [];            // column index -> session key, or null for a gap
      /** @type {Map<string, any>} */
      this.sessions = new Map();    // session key -> session record
      /** @type {Map<string, { start?: any, info?: any, wait?: any }>} */
      this.overflow = new Map();    // session with no column to stand in -> what it said that it will show when it stands
      /** @type {Map<string, any>} */
      this.links = new Map();       // link id -> open call, or a touch made by an open call
      /** @type {Map<string, any>} */
      this.arcs = new Map();        // clash arcs between two agents' copies of one written file
      /** @type {Map<string, Map<string, string>>} */
      this.writers = new Map();     // "ws|path" -> Map(session key -> resource node id)
      /** @type {any[]} */
      this.closed = [];             // calls that ended since the view last asked
      /** @type {Set<string>} */
      this.changed = new Set();     // node ids touched since the view last asked
      this.structure = false;       // true when a node appeared, left, folded or unfolded
      this.rev = 0;
      this.now = 0;
      this.counts = { events: 0, rejected: 0 };
      /** @type {{ events: number, arcs: number, calls?: number }} */
      this.leftOut = { events: 0, arcs: 0 };
    }

    /* ---------- cells, slots and stacks ---------- */

    markChanged(id) { if (this.trackView) this.changed.add(id); }
    cell(col, floor) {
      const key = col + '|' + floor;
      let cell = this.cells.get(key);
      if (!cell) { cell = { col, floor, slots: new Array(L.SLOTS).fill(null), folded: [], dropped: 0 }; this.cells.set(key, cell); }
      return cell;
    }
    stackId(col, floor) { return 'k:' + col + ':' + floor; }
    syncStack(cell) {
      const id = this.stackId(cell.col, cell.floor), count = cell.folded.length + cell.dropped;
      let stack = this.nodes.get(id);
      if (!count) {
        if (stack) { this.nodes.delete(id); cell.slots[L.STACK_SLOT] = null; this.structure = true; this.markChanged(id); }
        return;
      }
      if (!stack) {
        const of = cell.floor === 'agent' ? 'subagent' : cell.floor;
        stack = { id, cls: 'stack', of, col: cell.col, floor: cell.floor, slot: L.STACK_SLOT, folded: false, status: 'rest', open: 0, count: 0, first: this.now, last: this.now };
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
      for (const id of cell.slots) {
        const n = this.nodes.get(id);
        if (n && this.isIdle(n) && n.last < before && (!best || n.last < best.last)) best = n;
      }
      return best;
    }
    /**
     * Give a new node a slot. Nothing that already stands moves: the node takes the lowest free
     * slot, or the slot of the idle node that has been quiet longest (which folds into the stack),
     * or it is born folded when every slot is busy.
     * @param {any} node
     * @returns {any}
     */
    addNode(node) {
      if (!CLASSES.includes(node.cls)) fail('unknown node class "' + node.cls + '"');
      if (this.nodes.has(node.id)) fail('node "' + node.id + '" exists already');
      node.floor = L.FLOOR_OF[node.cls]; node.folded = false; node.open = node.open || 0;
      node.status = node.status || 'rest'; node.first = node.last = this.now;
      const cell = this.cell(node.col, node.floor);
      this.nodes.set(node.id, node); this.structure = true; this.markChanged(node.id);
      const free = L.slotsFor(node.cls).find(slot => cell.slots[slot] == null);
      if (free !== undefined) { node.slot = free; cell.slots[free] = node.id; return node; }
      if (node.cls === 'agent') fail('column ' + node.col + ' has an agent already');
      const vacant = cell.slots.findIndex((id, i) => i >= L.SLOTS && id == null);
      if (vacant >= 0 || cell.slots.length < L.SLOTS + STACK_CAP) {
        node.slot = vacant >= 0 ? vacant : cell.slots.length;
        cell.slots[node.slot] = node.id;
        return node;
      }
      const victim = this.oldestIdle(cell, node.cls, Infinity);
      if (victim) { const slot = victim.slot; this.fold(victim); node.slot = slot; cell.slots[slot] = node.id; }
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
        const index = cell.folded.findIndex(id => this.nodes.get(id).open === 0);
        if (index < 0) break;
        const gone = this.nodes.get(cell.folded.splice(index, 1)[0]);
        this.forget(gone); cell.dropped++;
      }
    }
    trimSlots(cell) {
      while (cell.slots.length > L.SLOTS && cell.slots[cell.slots.length - 1] == null) cell.slots.pop();
    }
    /** A folded node that is used again comes back when a slot is free, or when a node in its cell
        has been idle for STALE_MS. Otherwise it stays folded and its link goes to the stack. */
    surface(node) {
      if (!node.folded) return;
      const cell = this.cell(node.col, node.floor);
      let slot = L.slotsFor(node.cls).find(s => cell.slots[s] == null), victim = null;
      if (slot === undefined && node.cls !== 'agent') {
        const vacant = cell.slots.findIndex((id, i) => i >= L.SLOTS && id == null);
        if (vacant >= 0) slot = vacant;
        else if (cell.slots.length < L.SLOTS + STACK_CAP) slot = cell.slots.length;
      }
      if (slot === undefined) {
        victim = this.oldestIdle(cell, node.cls, this.now - STALE_MS);
        if (!victim) return;
        slot = victim.slot;
      }
      // Out of the stack before the victim folds: trimStack would otherwise forget this node (open is 0 here).
      cell.folded.splice(cell.folded.indexOf(node.id), 1);
      if (victim) this.fold(victim);
      node.folded = false; node.slot = slot; cell.slots[slot] = node.id;
      this.syncStack(cell); this.structure = true; this.markChanged(node.id);
    }
    forget(node) {
      this.nodes.delete(node.id); this.markChanged(node.id); this.structure = true;
      const s = node.owner && this.sessions.get(node.owner);
      if (s) s.nodes.delete(node.id);
      for (const [id, link] of this.links) if (link.from === node.id || link.to === node.id) this.links.delete(id);
      for (const [id, arc] of this.arcs) if (arc.a === node.id || arc.b === node.id) this.arcs.delete(id);
    }
    removeNode(node) {
      const cell = this.cell(node.col, node.floor);
      if (node.folded) cell.folded.splice(cell.folded.indexOf(node.id), 1);
      else { cell.slots[node.slot] = null; this.trimSlots(cell); }
      this.forget(node); this.syncStack(cell);
    }
    /** The node to draw for an id: itself, or the stack it is folded into. */
    visibleId(id) {
      const n = this.nodes.get(id);
      return !n ? null : n.folded ? this.stackId(n.col, n.floor) : id;
    }
    touch(node) { node.last = this.now; this.markChanged(node.id); }
    setStatus(node, status, e) {
      if (node.status !== status) { node.status = status; node.since = e.t; node.grade = e.grade; }
      this.markChanged(node.id);
    }

    /* ---------- sessions ---------- */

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
        status: e.ev === 'session.start' ? 'idle' : 'unclear', grade: e.grade, since: e.t, calls: 0, failed: 0, model: '', effort: '', turn: '', wait: null,
        root: '', card: '', collector: false, title: '', space: ''
      }));
      return s;
    }
    /** A session left out sends nothing more while it waits for its owner, so its start, its names and an open wait are kept for drop(). */
    keep(key, e) {
      /** @type {{ start?: any, info?: any, wait?: any }} */
      const kept = this.overflow.get(key) || {};
      if (e.ev === 'session.start') kept.start = e;
      else if (e.ev === 'session.info') kept.info = Object.assign({}, kept.info, e);
      else if (e.ev === 'wait.start' && e.why !== 'idle') kept.wait = e;
      else if (e.ev === 'wait.end' || e.ev === 'turn.start' || (e.ev === 'turn.end' && !e.asks)) delete kept.wait;
      if (!kept.start && !kept.info && !kept.wait) { this.overflow.delete(key); return; }
      this.overflow.set(key, kept);
      if (this.overflow.size > OVERFLOW_CAP) this.overflow.delete(this.overflow.keys().next().value);
    }
    /** Remove a session at once. Its column is freed and nothing else moves. True when it stood. */
    drop(key) {
      this.overflow.delete(key);
      const s = this.sessions.get(key);
      if (!s) return false;
      for (const id of [...s.calls.keys()]) this.closeCall(s, id, null);
      this.removeSession(s);
      for (const n of [...this.nodes.values()]) if (n.cls === 'mcp' && !n.usedBy.size && !n.open) this.removeNode(n);
      this.rev++;
      this.placeLeftOut();
      return true;
    }
    /** Freed columns go to the sessions left out longest, with what they said; that is not counted as new events. */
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
      for (const id of [...s.nodes]) { const n = this.nodes.get(id); if (n) this.removeNode(n); }
      for (const server of this.nodes.values()) if (server.cls === 'mcp') server.usedBy.delete(s.key);
      for (const [path, who] of this.writers) { who.delete(s.key); if (!who.size) this.writers.delete(path); }
      // The count of items no longer remembered was the session's too: without this its "+N" stack stays in the empty column.
      for (const floor of L.floorsOf(s.col)) {
        const cellKey = s.col + '|' + floor, cell = this.cells.get(cellKey);
        if (!cell) continue;
        if (cell.dropped) { cell.dropped = 0; this.syncStack(cell); }
        if (cell.slots.every(id => id == null) && !cell.folded.length && !cell.dropped) this.cells.delete(cellKey);
      }
      this.sessions.delete(s.key); this.columns[s.col] = null; this.structure = true;
    }
    agentOf(s) { return this.nodes.get(s.agentId); }
    subagent(s, sub, e) {
      const id = 's:' + s.key + ':' + sub;
      let n = this.nodes.get(id);
      if (!n) n = this.own(s, this.addNode({ id, cls: 'subagent', col: s.col, kind: s.kind, sub, type: '', label: 'subagent ' + short(sub), status: 'working', grade: e.grade, since: e.t, calls: 0, failed: 0 }));
      else if (e.ev !== 'subagent.stop') this.surface(n);
      return n;
    }
    callerOf(s, e) { return e.by && e.by !== '?' ? this.subagent(s, e.by, e) : this.agentOf(s); }
    tool(s, name, e) {
      const id = 't:' + s.key + ':' + name;
      let n = this.nodes.get(id);
      if (!n) n = this.own(s, this.addNode({ id, cls: 'tool', col: s.col, tool: name, label: name, toolClass: e.class || 'other', calls: 0, failed: 0, lastOk: null, lastMs: null, lastError: '' }));
      else this.surface(n);
      return n;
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
      if (!p) {
        if (server.ports.size >= PORT_MAX) { server.morePorts++; return null; }
        p = { name, calls: 0, open: 0, failed: 0 }; server.ports.set(name, p);
      }
      return p;
    }
    /**
     * Order standing resources in a cell by recency of activity (newest at slot 0), keeping the stack slot fixed.
     * @param {{ col: number, floor: string, slots: Array<string | null>, folded: string[], dropped: number } | undefined} cell
     * @param {any} [recent] the resource just touched, normally the newest
     */
    reorderResources(cell, recent) {
      if (!cell || cell.floor !== 'resource') return;
      // Most touches just move a single item to the front. Resolve each ID
      // once. Keep the full sort for backdated events, older snapshots and Tidy.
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
        const slot = i < L.STACK_SLOT ? i : i + 1;
        const n = nodes[i];
        if (n.slot !== slot) { n.slot = slot; this.markChanged(n.id); this.structure = true; }
        cell.slots[slot] = n.id;
      }
      for (let i = nodes.length; i < L.STACK_SLOT; i++) cell.slots[i] = null;
    }
    resource(s, e, shared) {
      // A hub event fans out to several scopes. Only immutable data from that
      // event can be shared. Slot, ownership, counts and history stay local.
      const g = shared?.group || groupOf(e);
      const id = shared?.id || 'r:' + s.key + ':' + (g.outside ? 'outside:' : g.kind + ':') + g.key;
      if (shared) { shared.group = g; shared.id = id; }
      let n = this.nodes.get(id);
      if (!n) {
        const compact = !this.trackView && e.kind === 'file' && !g.outside && g.member;
        n = this.own(s, this.addNode(compact ? new SnapshotFile(id, s.col, g.key, g.member) :
          { id, cls: 'resource', col: s.col, kind: g.kind, group: g.key, label: g.key,
          members: new Map(), more: 0, reads: 0, writes: 0, searches: 0, unknowns: 0, touches: 0,
          ...(e.kind === 'file' && { file: true, short: g.member }), ...(g.outside && { outside: true }), ...(g.whole && { whole: true }) }));
        if (n.outside && n.file && !n.whole) n.label = g.member + ' (outside the workspace)';
        if (e.kind === 'dir') n.short = g.key.slice(0, -1).split('/').pop() + '/';
      }
      else this.surface(n);
      const field = { read: 'reads', write: 'writes', search: 'searches', unknown: 'unknowns' }[e.op];
      n[field]++; n.touches++;
      if (n.file && e.op === 'write') n.writeRevision = (n.writeRevision || 0) + 1;
      const call = s.calls.get(e.call);
      // Most files have one access and most calls one target. Start these
      // histories at their actual size, growing them only on a second touch.
      const by = call?.caller || '', tool = call?.port || this.nodes.get(call?.target)?.label || '';
      let entry = shared?.entry;
      if (!entry || entry.by !== by || entry.tool !== tool) {
        entry = { t: e.t, op: e.op, member: g.member, call: e.call || '', by, tool, grade: e.grade };
        if (shared) shared.entry = entry;
      }
      if (!n.access) n.access = [entry];
      else {
        n.access.push(entry);
        if (n.access.length > HISTORY) n.access.shift();
      }
      if (g.member && !(n instanceof SnapshotFile)) {
        let member = n.members.get(g.member);
        if (!member && n.members.size >= MEMBER_CAP) {
          // Count a member past the cap once; past MORE_CAP names, count every touch.
          const seen = n.moreSeen instanceof Set ? n.moreSeen : (n.moreSeen = new Set());
          if (!seen.has(g.member)) { n.more++; if (seen.size < MORE_CAP) seen.add(g.member); }
        } else {
          if (!member) { member = { reads: 0, writes: 0, searches: 0, unknowns: 0, last: 0 }; n.members.set(g.member, member); }
          member[field]++; member.last = e.t;
        }
      }
      if (n.kind === 'url') {
        const count = n.members.size + n.more;
        n.label = count > 1 ? n.group + ' (' + count + ' pages)' : n.group;
      }
      this.touch(n);
      n.lastSeq = this.counts.events;
      if (!n.folded) this.reorderResources(this.cell(n.col, n.floor), n);
      return n;
    }

    /* ---------- calls ---------- */

    openCall(s, e, kind, target, port) {
      if (s.calls.has(e.call)) return;
      // An agent runs a handful of calls at once. Past OPEN_CAP the oldest open call is closed as "end not seen",
      // so starts that never end cannot pile up links without limit.
      if (s.calls.size >= OPEN_CAP) { this.closeCall(s, s.calls.keys().next().value, null); this.leftOut.calls = (this.leftOut.calls || 0) + 1; }
      const caller = this.callerOf(s, e), agent = this.agentOf(s);
      const link = { id: linkId(s.key, e.call), kind, from: caller.id, to: target.id, call: e.call, session: s.key, what: e.tool, port: port ? port.name : '', unclear: e.by === '?', t: e.t };
      this.links.set(link.id, link);
      s.calls.set(e.call, { kind, target: target.id, caller: caller.id, port: link.port, links: [link.id], touched: [], t: e.t,
        ...(e.turn && { turn: e.turn }) });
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
        const link = this.links.get(id);
        if (!link) continue;
        const resource = link.op === 'write' && this.nodes.get(link.to);
        if (resource?.file) resource.writeRevision++;
        this.links.delete(id);
        if (this.trackView) {
          this.closed.push(Object.assign({}, link, { ok: e && typeof e.ok === 'boolean' ? e.ok : null }));
          if (this.closed.length > CLOSED_CAP) this.closed.shift();
        }
      }
      const target = this.nodes.get(call.target), caller = this.nodes.get(call.caller), agent = this.agentOf(s);
      if (target) {
        target.open = Math.max(0, target.open - 1); this.markChanged(target.id);
        const port = call.port && target.ports && target.ports.get(call.port);
        if (port) port.open = Math.max(0, port.open - 1);
        this.syncFolded(target);
      }
      if (agent) { agent.open = s.calls.size; this.markChanged(agent.id); }
      if (caller && caller !== agent) { caller.open = Math.max(0, caller.open - 1); this.markChanged(caller.id); this.syncFolded(caller); }
      for (const id of call.touched) {
        const res = this.nodes.get(id);
        if (!res) continue;
        res.open = Math.max(0, res.open - 1); res.status = res.open ? 'working' : 'rest'; this.markChanged(id); this.syncFolded(res);
      }
      return call;
    }
    syncFolded(node) { if (node.folded) this.syncStack(this.cell(node.col, node.floor)); }
    endCall(s, e, kind) {
      const open = s.calls.get(e.call);
      const previous = s.unobserved?.get(e.call);
      // Codex posts can name a different collecting turn. Prefer a matching turn when one is known,
      // and never let an unresolved/resolved previous entry hijack an active open call with undefined turn.
      const late = e.ok !== null && previous && (!open || (!previous.resolved && previous.turn != null && previous.turn === e.turn && open.turn !== e.turn)) ? previous : null;
      if (late?.resolved) return;
      const call = late || this.closeCall(s, e.call, e);
      const target = call ? this.nodes.get(call.target) : kind === 'mcp' ? this.server(e.server, e) : this.tool(s, e.tool || 'unknown tool', e);
      const agent = this.agentOf(s), unseen = !call;
      if (unseen) { target.calls++; agent.calls++; }            // the start was never seen: still count the call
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
          if (e.ok === null) target.lastUnobservedCall = id;
          else delete target.lastUnobservedCall;
          this.setStatus(target, target.open ? 'working' : e.ok === false ? 'failed' : 'rest', e);
        }
        this.touch(target);
      }
      const msGrade = e.msGrade || '';
      // The target is gone when it was born folded into a full stack and forgotten at once (trimStack).
      const what = !target ? (kind === 'mcp' ? e.server + ' / ' : '') + (e.tool || 'unknown tool') : target.cls === 'mcp' ? target.server + ' / ' + e.tool : target.tool;
      const closedAt = late ? late.closedAt : e.t;
      if (e.ok === false) {
        // Failed calls are kept apart from the history, which forgets a failure after 50 more calls of any kind.
        const failures = s.failures ||= [];
        failures.push({ call: e.call, what, target: call?.target || target?.id, caller: call?.caller, touched: call?.touched, error, ms, t: closedAt });
        if (failures.length > HISTORY) failures.shift();
      }
      if (late) {
        late.resolved = true;
        const entry = s.history.find(c => c.call === e.call && c.t === late.closedAt && c.ok === null);
        if (entry) Object.assign(entry, { ok: e.ok, ms, msGrade, error });
      } else {
        if (e.ok === null) {
          s.unobserved ||= new Map();
          s.unobserved.set(e.call, { turn: call?.turn ?? e.turn, target: call?.target || target?.id, caller: call?.caller, touched: call?.touched,
            port: call?.port ?? (kind === 'mcp' ? e.tool : ''), closedAt: e.t });
          if (s.unobserved.size > UNOBSERVED_CAP) s.unobserved.delete(s.unobserved.keys().next().value);
        }
        s.history.push({ call: e.call, what, target: call?.target || target?.id, caller: call?.caller, touched: call?.touched,
          ok: e.ok, ms, msGrade, error, t: e.t });
        if (s.history.length > HISTORY) s.history.shift();
      }
    }
    clash(s, res, e) {
      if (!this.nodes.has(res.id)) return;
      // A file inside a workspace is the same file for every session of that workspace; one outside it, for every session that names its whole path.
      const rawPath = typeof e.path === 'string' ? e.path : typeof e.path?.path === 'string' ? e.path.path : '';
      if (!rawPath) return;
      const outside = typeof e.path !== 'string';
      if (!outside && !e.ws) return;
      const path = outside ? rawPath : rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
      const key = (outside ? '(outside)' : e.ws) + '|' + path;
      let who = this.writers.get(key);
      if (!who) {
        if (this.writers.size >= WRITER_CAP) this.writers.delete(this.writers.keys().next().value);
        who = new Map(); this.writers.set(key, who);
      }
      who.set(s.key, res.id);
      for (const [other, otherId] of who) {
        if (other === s.key || !this.nodes.has(otherId)) continue;
        const id = [res.id, otherId].sort().join(' ~ ');
        const arc = this.arcs.get(id);
        if (arc) { if (!arc.paths.includes(path) && arc.paths.length < 8) arc.paths.push(path); continue; }
        if (this.arcs.size >= ARC_CAP) { this.leftOut.arcs++; continue; }
        this.arcs.set(id, { id, a: res.id, b: otherId, paths: [path] });
      }
    }

    /* ---------- the one way in ---------- */

    /** Apply one event. Throws on anything outside the vocabulary. */
    apply(e, shared = null) {
      validate(e);
      this.counts.events++; this.rev++; this.now = e.t;
      const s = this.ensureSession(e);
      if (!s) { if (e.ev !== 'session.end') this.leftOut.events++; return; }
      const agent = this.agentOf(s);
      this.touch(agent);
      if (s.ended && e.ev !== 'session.end' && e.ev !== 'session.info') s.ended = false;      // a resumed session speaks again
      if (!agent.collector && typeof e.src === 'string' && e.src.indexOf('hook:') === 0) agent.collector = true;
      if (e.root && typeof e.root.name === 'string' && e.root.name && agent.root !== e.root.name) {
        agent.root = e.root.name; agent.card = typeof e.root.card === 'string' ? e.root.card : ''; agent.label = e.agent + ' ' + e.root.name;
      }
      // The title of the session's tab: on its start when it is known then, and in an event of its own when it changes.
      if (e.ev === 'session.start' || e.ev === 'session.info') for (const k of INFO) if (typeof e[k] === 'string' && (k !== 'model' || e[k] || e.ev === 'session.info')) agent[k] = e[k];
      if (e.ev === 'session.start' || e.ev === 'session.info') for (const k of COUNTS) if (Number.isSafeInteger(e[k])) agent[k] = e[k];
      switch (e.ev) {
        case 'session.info': break;                              // a name is not a state: nothing else changes
        case 'session.start':
          s.ended = false; agent.model = e.model || agent.model; agent.source = e.source || '';
          this.setStatus(agent, s.turnOpen ? 'working' : agent.source === 'process' ? 'unclear' : 'idle', e); break;
        case 'session.end':
          for (const id of [...s.calls.keys()]) this.closeCall(s, id, null);
          for (const id of s.nodes) { const n = this.nodes.get(id); if (n && n.cls === 'subagent' && n.status === 'working') this.setStatus(n, 'done', e); }
          s.turnOpen = false; s.ended = true; s.endedAt = e.t; agent.wait = null; agent.reason = e.reason || '';
          this.setStatus(agent, 'done', e); break;
        case 'turn.start':
          s.turnOpen = true; agent.turn = e.turn || ''; agent.wait = null; this.setStatus(agent, 'working', e); break;
        case 'turn.end':
          if (s.kind === 'codex' && e.turn) {
            for (const [id, call] of s.calls) {
              if (call.turn !== e.turn) continue;
              const tool = this.links.get(call.links[0])?.what || call.port;
              this.endCall(s, { ...e, call: id, tool, ok: null, grade: 'derived' }, call.kind);
            }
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
        case 'mcp.start': { const server = this.server(e.server, e); server.usedBy.add(s.key); this.openCall(s, e, 'mcp', server, this.port(server, e.tool)); break; }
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
          res.open++; this.setStatus(res, 'working', e); this.syncFolded(res);
          break;
        }
        case 'subagent.start': {
          const sub = this.subagent(s, e.sub, e);
          sub.type = e.type || sub.type; sub.parentCall = e.parentCall || ''; sub.label = (sub.type || 'subagent') + ' ' + short(e.sub);
          this.touch(sub); this.setStatus(sub, 'working', e); break;
        }
        case 'subagent.stop': {
          const sub = this.subagent(s, e.sub, e);
          sub.type = e.type || sub.type; sub.reported = Number.isFinite(e.calls) ? e.calls : null; sub.ms = Number.isFinite(e.ms) ? e.ms : null;
          this.touch(sub); this.setStatus(sub, 'done', e); break;
        }
      }
    }

    /* ---------- explicit commands ---------- */

    /** "Tidy": the only thing that moves a node that already stands. It drops ended sessions,
        closes the gaps between columns and inside cells, and unfolds stacks into the room made. */
    tidy() {
      for (const s of [...this.sessions.values()]) if (s.ended) this.removeSession(s);
      for (const n of [...this.nodes.values()]) {
        if (n.cls === 'stack') this.nodes.delete(n.id);
        else if (n.cls === 'mcp' && !n.usedBy.size && !n.open) this.removeNode(n);
      }
      const cells = new Map(), order = [...this.sessions.values()].sort((a, b) => a.col - b.col);
      const dock = this.cells.get(L.DOCK + '|mcp');
      if (dock) cells.set(L.DOCK + '|mcp', dock);
      this.columns = [];
      order.forEach((s, col) => {
        for (const floor of L.floorsOf(col)) {
          const cell = this.cells.get(s.col + '|' + floor);
          if (cell) { cell.col = col; cells.set(col + '|' + floor, cell); }
        }
        for (const id of s.nodes) this.nodes.get(id).col = col;
        s.col = col; this.columns[col] = s.key;
      });
      this.cells = cells;
      for (const cell of cells.values()) {
        const cls = cell.floor === 'agent' ? 'subagent' : cell.floor;
        const slots = L.slotsFor(cls);
        const agentSlot = cell.floor === 'agent' ? cell.slots[L.AGENT_SLOT] : null;
        const extra = [];
        for (let i = L.SLOTS; i < cell.slots.length; i++) if (cell.slots[i] != null) extra.push(cell.slots[i]);
        const standing = slots.map(slot => cell.slots[slot]).filter(id => id != null).concat(extra);
        cell.folded.sort((a, b) => this.nodes.get(b).last - this.nodes.get(a).last);
        while (standing.length < slots.length + STACK_CAP && cell.folded.length) standing.push(cell.folded.shift());
        cell.slots = new Array(L.SLOTS + Math.max(0, standing.length - slots.length)).fill(null);
        if (agentSlot != null) cell.slots[L.AGENT_SLOT] = agentSlot;
        standing.forEach((id, i) => {
          const slot = i < slots.length ? slots[i] : L.SLOTS + (i - slots.length);
          const n = this.nodes.get(id); n.slot = slot; n.folded = false; cell.slots[slot] = id;
        });
        this.syncStack(cell);
        if (cell.floor === 'resource') this.reorderResources(cell);
      }
      this.placeLeftOut();
      this.structure = true; this.rev++;
      if (this.trackView) for (const id of this.nodes.keys()) this.changed.add(id);
    }

    /* ---------- reading ---------- */

    columnsInUse() { const out = []; this.columns.forEach((key, col) => { if (key != null) out.push(col); }); return out; }
    standing() { const out = []; for (const n of this.nodes.values()) if (!n.folded) out.push(n); return out; }
    /** @param {number} [spread] */
    positions(spread) { const out = new Map(); for (const n of this.nodes.values()) if (!n.folded) out.set(n.id, L.position(n, spread, this)); return out; }
    classCounts() {
      const out = { agent: 0, subagent: 0, tool: 0, resource: 0, mcp: 0 };
      for (const n of this.nodes.values()) if (n.cls in out) out[n.cls]++;
      return out;
    }
    foldedIn(stack) { return this.cell(stack.col, stack.floor).folded.map(id => this.nodes.get(id)); }
    takeChanges() { const out = { ids: this.changed, structure: this.structure }; this.changed = new Set(); this.structure = false; return out; }
    takeClosed() { const out = this.closed; this.closed = []; return out; }

    /* ---------- snapshot ---------- */

    /** The whole live picture as one JSON text. What the view has not yet taken (changes, ended calls) is not part of it. */
    serialize() {
      const state = {};
      for (const key of SNAPSHOT) state[key] = this[key];
      return JSON.stringify({ v: VERSION, state }, (key, value) => (value instanceof Map ? { $map: [...value] } : value instanceof Set ? { $set: [...value] } : value));
    }
  }

  const SNAPSHOT = ['nodes', 'cells', 'columns', 'sessions', 'overflow', 'links', 'arcs', 'writers', 'rev', 'now', 'counts', 'leftOut'];
  const NODE_LIMIT = 100000;       // MAX_COLUMNS (500) sessions with stacks stay under this; more is not a picture of this model
  /**
   * Why a parsed snapshot cannot be a model, or '' when it can. The view draws whatever the model
   * holds, on every frame, so a part of the wrong kind must be refused here, once, and not found
   * by the drawing code. It checks kinds and ranges, not that the picture is a true one.
   */
  function unsound(s) {
    const isMap = v => v instanceof Map, isSet = v => v instanceof Set, int = Number.isInteger;
    const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v) && !isMap(v) && !isSet(v);
    const text = v => typeof v === 'string';
    if (!isMap(s.nodes) || !isMap(s.cells) || !isMap(s.sessions) || !isMap(s.links) || !isMap(s.arcs) || !isMap(s.writers)) return 'a table is not a table';
    if (!isMap(s.overflow) || s.overflow.size > OVERFLOW_CAP || !Array.isArray(s.columns) || s.columns.length > L.MAX_COLUMNS) return 'the columns or the overflow';
    if (!Number.isFinite(s.rev) || !Number.isFinite(s.now) || !obj(s.counts) || !obj(s.leftOut)) return 'the counters';
    for (const k of ['events', 'rejected']) if (!Number.isFinite(s.counts[k])) return 'the counters';
    for (const k of ['events', 'arcs']) if (!Number.isFinite(s.leftOut[k])) return 'the counters';
    if (s.nodes.size > NODE_LIMIT) return 'more nodes than a model can hold';
    for (const [id, n] of s.nodes) {
      if (!text(id) || !/^[astmrk]:/.test(id) || !obj(n) || n.id !== id) return 'a node id';
      if (n.cls !== 'stack' && !CLASSES.includes(n.cls)) return 'a node class';
      if (!int(n.col) || n.col < L.DOCK || n.col >= L.MAX_COLUMNS || !L.FLOORS.includes(n.floor)) return 'a node place';
      if (!int(n.slot) || n.slot < -1 || n.slot >= L.SLOTS + STACK_CAP || typeof n.folded !== 'boolean') return 'a node slot';
      if (!text(n.label) || !Object.prototype.hasOwnProperty.call(STATES, n.status) || !Number.isFinite(n.open)) return 'a node label, state or count';
      if (!Number.isFinite(n.first) || !Number.isFinite(n.last)) return 'a node time';
      if (n.cls === 'mcp' && (!isMap(n.ports) || !isSet(n.usedBy) || !text(n.server))) return 'an MCP server';
      if (n.cls === 'resource' && (!isMap(n.members) || !RESOURCE_KINDS.includes(n.kind) || !text(n.group))) return 'a resource';
      if (n.cls === 'tool' && !text(n.tool)) return 'a tool';
      if (n.cls === 'agent' && (!text(n.session) || !AGENT_KINDS.includes(n.kind))) return 'an agent';
      if (n.cls === 'agent') for (const k of INFO) if (n[k] !== undefined && (!text(n[k]) || n[k].length > TITLE_MAX)) return 'an agent\'s ' + k;
      if (n.cls === 'subagent' && n.kind !== undefined && !AGENT_KINDS.includes(n.kind)) return 'a subagent\'s provider';
    }
    for (const [key, x] of s.sessions) {
      if (!text(key) || !obj(x) || x.key !== key || !int(x.col) || x.col < 0 || x.col >= L.MAX_COLUMNS) return 'a session';
      if (!isMap(x.calls) || !isSet(x.nodes) || !Array.isArray(x.history) || !text(x.agentId) || !s.nodes.has(x.agentId)) return 'a session\'s parts';
      if (x.failures !== undefined && (!Array.isArray(x.failures) || x.failures.length > HISTORY)) return 'a session\'s failed calls';
      if (x.unobserved !== undefined && (!isMap(x.unobserved) || x.unobserved.size > UNOBSERVED_CAP)) return 'a session\'s unobserved calls';
      if (s.columns[x.col] !== key) return 'a session\'s column';
      for (const call of x.calls.values()) if (!obj(call) || !Array.isArray(call.links) || !Array.isArray(call.touched) || !text(call.target)) return 'an open call';
    }
    for (const col of s.columns) if (col != null && (!text(col) || !s.sessions.has(col))) return 'a column';
    for (const c of s.cells.values()) {
      if (!obj(c) || !Array.isArray(c.slots) || (c.slots.length < L.SLOTS || c.slots.length > L.SLOTS + STACK_CAP) || !Array.isArray(c.folded) || !Number.isFinite(c.dropped)) return 'a cell';
      for (const id of c.slots) if (id != null && !s.nodes.has(id)) return 'a cell\'s slot';
      for (const id of c.folded) if (!s.nodes.has(id)) return 'a cell\'s stack';
    }
    for (const l of s.links.values()) if (!obj(l) || !text(l.id) || !text(l.from) || !text(l.to) || !text(l.kind)) return 'a link';
    for (const a of s.arcs.values()) if (!obj(a) || !text(a.a) || !text(a.b) || !Array.isArray(a.paths)) return 'an arc';
    for (const w of s.writers.values()) if (!isMap(w)) return 'a writer';
    for (const [key, kept] of s.overflow) {
      if (!text(key) || !obj(kept)) return 'the overflow';
      for (const [k, ev] of [['start', 'session.start'], ['info', 'session.info'], ['wait', 'wait.start']]) {
        if (kept[k] === undefined) continue;
        try { validate(kept[k]); } catch { return 'the overflow'; }
        if (kept[k].ev !== ev || kept[k].agent + ':' + kept[k].session !== key) return 'the overflow';
      }
    }
    return '';
  }
  /** Version 1 snapshots originally keyed live links by the bare call id. */
  function scopeRestoredLinks(model) {
    for (const s of model.sessions.values()) {
      for (const [id, call] of s.calls) {
        if (call.links[0] !== id) continue;
        const old = model.links.get(id), scoped = linkId(s.key, id);
        const target = model.nodes.get(call.target);
        if (old?.session === s.key) {
          model.links.delete(id);
          model.links.set(scoped, { ...old, id: scoped });
        } else if (target && model.nodes.has(call.caller)) {
          // Another session may have overwritten the drawable link; the open call still has both ends.
          model.links.set(scoped, { id: scoped, kind: call.kind, from: call.caller, to: target.id,
            call: id, session: s.key, what: target.tool || call.port, port: call.port, t: call.t });
        }
        call.links[0] = scoped;
        for (let i = 1; i < call.links.length; i++) {
          const oldId = call.links[i], touch = model.links.get(oldId);
          if (touch?.session !== s.key) continue;
          const touchId = linkId(s.key, id, touch.to);
          model.links.delete(oldId);
          model.links.set(touchId, { ...touch, id: touchId });
          call.links[i] = touchId;
        }
      }
    }
  }
  // Keep JSON.parse on its native fast path. A reviver builds a parse record and
  // calls JS even for every timestamp, coordinate, string and counter. Only
  // containers can hold a tagged collection. Restore them bottom-up in place.
  function restoreCollections(value) {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const item = value[i];
        if (item && typeof item === 'object') value[i] = restoreCollections(item);
      }
    } else {
      for (const key in value) {
        const item = value[key];
        if (item && typeof item === 'object' && Object.hasOwn(value, key)) value[key] = restoreCollections(item);
      }
      if (Array.isArray(value.$map) && Object.hasOwn(value, '$map') && Object.keys(value).length === 1) return new Map(value.$map);
      if (Array.isArray(value.$set) && Object.hasOwn(value, '$set') && Object.keys(value).length === 1) return new Set(value.$set);
    }
    return value;
  }
  /**
   * A model that carries on from a serialize() text. Every node counts as changed, so the view redraws all of it.
   * @param {string} text
   * @returns {Model}
   */
  function load(text) {
    const data = JSON.parse(text);
    if (!data || data.v !== VERSION || !data.state) fail('a snapshot of another version');
    data.state = restoreCollections(data.state);
    const model = new Model();
    for (const key of SNAPSHOT) if (!(key in data.state)) fail('a snapshot without "' + key + '"');
    const wrong = unsound(data.state);
    if (wrong) fail('a snapshot of the wrong shape: ' + wrong);
    for (const key of SNAPSHOT) model[key] = data.state[key];
    scopeRestoredLinks(model);
    model.changed = new Set(model.nodes.keys()); model.structure = true;
    return model;
  }

  const api = {
    Model, create: (options = {}) => new Model(options), load, validate, groupOf,
    VERSION, EVENTS, AGENT_KINDS, CLASSES, CLASS_NAME, RESOURCE_KINDS, TOUCH_KINDS, OPS, WHYS, OUTCOMES, STATES,
    HISTORY, MEMBER_CAP, PORT_CAP, STACK_CAP, ARC_CAP, STALE_MS, TITLE_MAX, COUNTS, NODE_LIMIT
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MonitorModel = api;
})(typeof window === 'undefined' ? globalThis : window);
