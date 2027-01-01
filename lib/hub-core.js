// @ts-check
/* Wyarden 3D monitor (Entomatica Add-on v2): pure per-board / per-scope MonitorModel state store.
 *
 * I/O-free state machine: holds one live `MonitorModel` for `all`, one for each active Entomatica
 * board, and one (`elsewhere`) for sessions not tied to a board. Consumes canonical Wyarden events
 * produced by `lib/ento-adapter.js` (zero hook-rank or collector-rank plumbing), drives alert
 * tracking across ALL scopes (`lib/hub-alerts-state.js`), resolves node targets back to
 * `(boardId, taskId, agent, sub, path, url)` for Entomatica RPCs, and broadcasts scoped snapshots
 * and live record deltas to attached UI viewers (Entomatica VS Code panel + browser tabs).
 */
'use strict';
const crypto = require('node:crypto');
const contract = require('./contract.js');
const { createAlertsState, initialAlertFields, DEFAULT_LONG_TURN_MS, FAIL_STREAK_MIN } = require('./hub-alerts-state.js');

const { ALL, ELSEWHERE, LIMITS, VERSION } = contract;
const MAX_SESSIONS = 500;
const MAX_DUPES = 500;
const COUNTING = /^(session|turn|wait)\./;
const TITLE_MAX = 120;

const className = error => (error && error.constructor && error.constructor.name) || typeof error;

/** Deduplication key for a canonical Wyarden event. */
function dupeKey(e) {
  const ev = e.ev;
  const sec = () => String(Math.round(e.t / 1000));
  if (/^(tool|mcp)\./.test(ev)) return ev + '|' + e.call;
  if (ev === 'resource.touch') {
    const where = e.url != null ? e.url : typeof e.path === 'string' ? e.path : JSON.stringify(e.path || null);
    return ev + '|' + (e.call || '') + '|' + e.kind + '|' + e.op + '|' + where + (e.server ? '|' + e.server : '');
  }
  if (/^turn\./.test(ev)) return ev + '|' + (e.turn ? 'id:' + e.turn : 't:' + sec());
  if (/^subagent\./.test(ev)) return ev + '|' + e.sub;
  if (ev === 'wait.start') return ev + '|' + sec() + '|' + (e.why || '') + '|' + (e.tool || '') + '|' + (e.hash || '');
  return ev + '|' + sec();
}

function boundedKey(e) {
  const key = dupeKey(e);
  return key.length <= 200 ? key : 'h|' + crypto.createHash('sha256').update(key).digest('base64url');
}

/** Parse `<class>:<agent>:<session>[:<rest>]` strictly. */
function parseNodeId(id) {
  const m = /^([a-z]):([a-z]+):([^:]+)(?::([\s\S]*))?$/.exec(id);
  if (!m || !contract.AGENTS.includes(m[2]) || !contract.isSessionId(m[3])) return null;
  return { cls: m[1], key: m[2] + ':' + m[3], rest: m[4] };
}

/**
 * Create the pure per-board Wyarden model store.
 * @param {{
 *   Model?: any,
 *   now?: () => number,
 *   schedule?: (fn: () => void, ms: number) => (() => void),
 *   log?: (level: string, msg: string) => void,
 *   epoch?: string,
 *   lingerMs?: number,
 *   silentMs?: number,
 *   longTurnMs?: number
 * }} [options]
 */
function createHubCore(options = {}) {
  const Model = options.Model || require('../media/model.js');
  const COUNTS = require('../media/model.js').COUNTS;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const schedule = typeof options.schedule === 'function' ? options.schedule
    : (fn, ms) => { const timer = setTimeout(fn, ms); if (timer.unref) timer.unref(); return () => clearTimeout(timer); };
  const log = typeof options.log === 'function' ? options.log : () => {};
  const epoch = typeof options.epoch === 'string' ? options.epoch : crypto.randomBytes(4).toString('hex');
  const lingerMs = Number.isFinite(options.lingerMs) ? options.lingerMs : LIMITS.lingerMs;
  const silentMs = Number.isFinite(options.silentMs) ? options.silentMs : LIMITS.silentMs;
  const longTurnMs = Number.isFinite(options.longTurnMs) && options.longTurnMs >= 0 ? options.longTurnMs : DEFAULT_LONG_TURN_MS;
  const started = now();

  /** @type {Map<string, any>} */
  const sessions = new Map();
  /** @type {Map<string, { id: string, scope: string, ready: boolean, lastWorkspaces: string | null }>} */
  const viewers = new Map();
  /** @type {Map<string, { key: string, name: string, path: string, pathLabel: string, active: boolean, trusted: boolean }>} */
  let boards = new Map();
  // No view reads these models, so they keep no redraw queues.
  const snapshotModel = () => Model.create({ trackView: false });
  /** @type {Map<string, any>} */
  const models = new Map([[ALL, snapshotModel()], [ELSEWHERE, snapshotModel()]]);
  const counts = { received: 0, applied: 0, duplicates: 0, rejected: 0 };
  let seq = 0;
  let viewerSeq = 0;
  let wsPending = false;

  const core = {
    /** @type {(viewerId: string, message: object) => void} */
    onSend: () => {},
    /** @type {() => void} */
    onWorkspacesPending: () => {},
    epoch
  };

  const send = (id, message) => {
    try { core.onSend(id, message); } catch (error) { log('warn', 'onSend failed: ' + className(error)); }
  };

  const markWorkspaces = () => {
    if (wsPending) return;
    wsPending = true;
    try { core.onWorkspacesPending(); } catch (error) { log('warn', 'onWorkspacesPending failed: ' + className(error)); }
  };

  const alerts = createAlertsState({ models, sessions, longTurnMs, markWorkspaces });

  const scopesOf = s => (s.owners.length ? [ALL, ...s.owners] : [ALL, ELSEWHERE]);

  function sendRecords(scope, record) {
    for (const v of viewers.values()) {
      if (v.ready && v.scope === scope) send(v.id, { v: VERSION, type: 'records', scope, records: [record] });
    }
  }

  /** How many files two sessions both wrote, over these scopes: a change of it changes the alerts. */
  function arcPaths(scopes) {
    let n = 0;
    for (const scope of scopes) for (const arc of models.get(scope)?.arcs.values() || []) n += arc.paths.length;
    return n;
  }

  function deliver(s, e, scopes) {
    try { Model.validate(e); } catch { counts.rejected++; return false; }
    e.seq = seq + 1;
    const applied = [], shared = e.ev === 'resource.touch' ? {} : null;
    const write = e.ev === 'resource.touch' && e.kind === 'file' && e.op === 'write', pathsBefore = write ? arcPaths(scopes) : 0;
    // Some providers emit calls without a turn.start. Refresh only when availability changes.
    const caller = /^(tool|mcp)\./.test(e.ev) ? alerts.agentNodeOf(s) : null, wasIdle = Model.isIdleParent(caller);
    for (const scope of scopes) {
      const model = models.get(scope);
      if (!model) continue;
      try {
        model.apply(e, shared);
        applied.push(scope);
        s.in.add(scope);
      } catch (error) {
        log('warn', 'model refused ' + e.ev + ': ' + className(error));
      }
    }
    if (!applied.length) { delete e.seq; counts.rejected++; return false; }
    if (applied.length < scopes.length) counts.rejected++;
    seq = e.seq;
    counts.applied++;
    for (const scope of applied) sendRecords(scope, e);
    if (COUNTING.test(e.ev) || (caller && wasIdle !== Model.isIdleParent(caller)) || (write && arcPaths(scopes) !== pathsBefore)) markWorkspaces();
    return true;
  }

  function spaceOf(s) {
    if (s.boardId && boards.has(s.boardId)) return contract.cleanText(boards.get(s.boardId).name, TITLE_MAX);
    return contract.cleanText((s.root && s.root.name) || 'Other', TITLE_MAX);
  }

  function evictOne() {
    let victim = null;
    for (const s of sessions.values()) if (!s.owners.length && (!victim || s.lastAt < victim.lastAt)) victim = s;
    if (!victim) for (const s of sessions.values()) if (!victim || s.lastAt < victim.lastAt) victim = s;
    if (victim) forgetSession(victim, 'evicted');
  }

  function makeSession(agent, session, key, boardId, meta, t) {
    while (sessions.size >= MAX_SESSIONS) evictOne();
    const owners = boardId && boards.has(boardId) ? [boardId] : [];
    const s = {
      key,
      agent,
      session,
      boardId: boardId || '',
      taskId: meta && Number.isInteger(meta.taskId) ? meta.taskId : null,
      rawSession: (meta && typeof meta.rawSession === 'string') ? meta.rawSession : '',
      cwd: (meta && typeof meta.cwd === 'string') ? meta.cwd : null,
      root: (meta && meta.root) ? meta.root : null,
      pid: (meta && Number.isInteger(meta.pid)) ? meta.pid : null,
      title: (meta && typeof meta.title === 'string') ? meta.title : undefined,
      space: '',
      status: undefined,
      wait: null,
      model: '',
      effort: '',
      context: 0,
      contextMax: 0,
      owners,
      /** @type {Map<string, string>} safeSub -> rawAgentId */
      subagentIds: new Map(),
      /** @type {Map<string, string>} safeCallId -> rawCallId */
      callIds: new Map(),
      ...initialAlertFields(),
      in: new Set(),
      dupes: new Set(),
      ended: false,
      endedAt: 0,
      cancelDrop: null,
      lastAt: t
    };
    sessions.set(key, s);
    markWorkspaces();
    return s;
  }

  function seenBefore(s, e) {
    const k = boundedKey(e);
    if (s.dupes.has(k)) return true;
    s.dupes.add(k);
    if (s.dupes.size > MAX_DUPES) s.dupes.delete(s.dupes.values().next().value);
    return false;
  }

  function dropFrom(s, scope, why) {
    const model = models.get(scope);
    s.in.delete(scope);
    if (!model) return;
    model.drop(s.key);
    sendRecords(scope, { ctl: 'drop', key: s.key, why, seq });
  }

  function forgetSession(s, why) {
    if (s.cancelDrop) { s.cancelDrop(); s.cancelDrop = null; }
    for (const scope of [...s.in]) dropFrom(s, scope, why);
    sessions.delete(s.key);
    alerts.pruneSessionClashes(s.key);
    markWorkspaces();
  }

  function endSession(s, t) {
    s.ended = true;
    s.endedAt = t;
    if (s.cancelDrop) s.cancelDrop();
    s.cancelDrop = schedule(() => {
      s.cancelDrop = null;
      if (sessions.get(s.key) === s) forgetSession(s, 'ended');
    }, lingerMs);
    markWorkspaces();
  }

  function putInto(s, t, src) {
    if (s.ended) return [];
    const missing = scopesOf(s).filter(scope => !s.in.has(scope));
    if (!missing.length) return [];
    s.space = spaceOf(s);
    const startEv = {
      v: VERSION,
      t,
      agent: s.agent,
      session: s.session,
      ws: s.boardId || (s.root && s.root.ws) || '',
      ev: 'session.start',
      grade: 'derived',
      src,
      ...(s.root && s.root.name ? { root: { name: s.root.name } } : {}),
      ...(typeof s.title === 'string' && s.title ? { title: s.title } : {}),
      ...(s.space ? { space: s.space } : {}),
      ...(s.model ? { model: s.model } : {}),
      ...(s.effort ? { effort: s.effort } : {}),
      ...(Number.isSafeInteger(s.context) && s.context > 0 ? { context: s.context } : {}),
      ...(Number.isSafeInteger(s.contextMax) && s.contextMax > 0 ? { contextMax: s.contextMax } : {})
    };
    deliver(s, startEv, missing);
    // A scope joined in mid-turn is told of the open turn and the open wait, as another scope's model has them.
    const from = [...s.in].filter(scope => !missing.includes(scope)).map(scope => models.get(scope)).find(m => m?.nodes.has('a:' + s.key));
    const node = from?.nodes.get('a:' + s.key);
    const tell = (at, ev, extra) => deliver(s, { v: VERSION, t: at, agent: s.agent, session: s.session, ws: startEv.ws, ev, grade: 'derived', src, ...extra }, missing);
    if (from?.sessions.get(s.key)?.turnOpen) tell(t, 'turn.start', node.turn ? { turn: node.turn } : {});
    if (node?.status === 'needs' && node.wait) tell(node.wait.since, 'wait.start', { why: node.wait.why, ...(node.wait.tool && { tool: node.wait.tool }) });
    return missing;
  }

  /* ---------- boards (Entomatica workspaces) ---------- */

  /**
   * Register or update the set of Entomatica boards. Each board gets its own scoped `MonitorModel`.
   * @param {Array<{ board_id: string, name?: string, path?: string, path_label?: string, active?: boolean, trusted?: boolean }>} boardList
   */
  core.setBoards = function setBoards(boardList) {
    const t = now();
    const next = new Map();
    for (const b of Array.isArray(boardList) ? boardList : []) {
      if (!b || typeof b.board_id !== 'string' || !b.board_id) continue;
      const key = b.board_id;
      const name = contract.cleanName(b.name || b.path_label || key) || key;
      next.set(key, {
        key,
        name,
        path: typeof b.path === 'string' ? b.path : '',
        pathLabel: typeof b.path_label === 'string' ? b.path_label : name,
        active: Boolean(b.active),
        trusted: b.trusted !== false
      });
    }
    const before = boards;
    boards = next;
    for (const key of next.keys()) {
      if (!models.has(key)) models.set(key, snapshotModel());
    }
    for (const s of sessions.values()) {
      const nextOwners = s.boardId && next.has(s.boardId) ? [s.boardId] : [];
      const same = nextOwners.length === s.owners.length && nextOwners.every((k, i) => k === s.owners[i]);
      if (!same) {
        s.owners = nextOwners;
        const wanted = scopesOf(s);
        for (const scope of [...s.in]) {
          if (!wanted.includes(scope)) dropFrom(s, scope, 'board-closed');
        }
        putInto(s, t, 'entomatica:board');
      }
      const nextSpace = spaceOf(s);
      if (s.in.size && nextSpace && nextSpace !== s.space) {
        s.space = nextSpace;
        deliver(s, {
          v: VERSION, t, agent: s.agent, session: s.session, ws: s.boardId || '',
          ev: 'session.info', grade: 'derived', src: 'entomatica:board', space: nextSpace
        }, [...s.in]);
      }
    }
    for (const key of before.keys()) {
      if (!next.has(key)) {
        models.delete(key);
        alerts.clearBoardClashes(key);
        for (const s of sessions.values()) s.in.delete(key);
      }
    }
    for (const v of viewers.values()) {
      if (v.scope !== ALL && v.scope !== ELSEWHERE && !next.has(v.scope)) {
        v.scope = ALL;
        if (v.ready) sendSnapshot(v);
      }
    }
    markWorkspaces();
  };

  /* ---------- canonical event ingestion ---------- */

  /**
   * Ingest one canonical Wyarden event produced from Entomatica bus data.
   * @param {string} boardId
   * @param {Record<string, any>} rawEvent
   * @param {{ taskId?: number, rawSession?: string, cwd?: string, root?: any, pid?: number, title?: string, rawSubId?: string, rawCallId?: string, dedupe?: boolean }} [meta]
   */
  core.ingestEvent = function ingestEvent(boardId, rawEvent, meta = {}) {
    counts.received++;
    if (!rawEvent || typeof rawEvent !== 'object') { counts.rejected++; return false; }
    const e = { ...rawEvent };
    const t = Number.isFinite(e.t) ? e.t : now();
    e.t = t;
    if (!Model.AGENT_KINDS.includes(e.agent) || !contract.isSessionId(e.session)) {
      counts.rejected++;
      return false;
    }
    try { Model.validate(e); } catch { counts.rejected++; return false; }

    const key = e.agent + ':' + e.session;
    let s = sessions.get(key);
    if (!s) {
      if (boardId && !boards.has(boardId)) {
        boards.set(boardId, {
          key: boardId,
          name: contract.cleanName((meta && meta.root && meta.root.name) || boardId) || boardId,
          path: '',
          pathLabel: boardId,
          active: true,
          trusted: true
        });
        models.set(boardId, snapshotModel());
      }
      s = makeSession(e.agent, e.session, key, boardId, meta, t);
    } else {
      if (boardId && !s.boardId) {
        s.boardId = boardId;
        if (boards.has(boardId)) s.owners = [boardId];
      }
      if (meta && Number.isInteger(meta.taskId)) s.taskId = meta.taskId;
      if (meta && typeof meta.rawSession === 'string' && meta.rawSession) s.rawSession = meta.rawSession;
      if (meta && typeof meta.cwd === 'string' && meta.cwd) s.cwd = meta.cwd;
      if (meta && meta.root) s.root = meta.root;
      if (meta && Number.isInteger(meta.pid)) s.pid = meta.pid;
      if (meta && typeof meta.title === 'string' && meta.title) s.title = meta.title;
    }

    if (meta && typeof meta.rawSubId === 'string' && typeof e.sub === 'string' && e.sub) {
      s.subagentIds.set(e.sub, meta.rawSubId);
    }
    if (meta && typeof meta.rawCallId === 'string' && typeof e.call === 'string' && e.call) {
      s.callIds.set(e.call, meta.rawCallId);
    }

    if (meta.dedupe !== false && seenBefore(s, e)) {
      counts.duplicates++;
      return false;
    }
    // A wait that opens and closes within one second can open or close again in that second.
    if (e.ev === 'wait.start') s.dupes.delete('wait.end|' + Math.round(t / 1000));
    else if (e.ev === 'wait.end') { const open = 'wait.start|' + Math.round(t / 1000) + '|'; for (const k of s.dupes) if (k.startsWith(open)) s.dupes.delete(k); }

    s.lastAt = t;
    if (e.ev === 'session.start' || e.ev === 'session.info') {
      for (const k of ['model', 'effort', 'title']) {
        if (typeof e[k] === 'string' && e[k]) s[k] = e[k];
      }
      for (const k of COUNTS) if (Number.isSafeInteger(e[k])) s[k] = e[k];
      alerts.updateHighContext(s);
    }
    if (e.ev === 'wait.start') {
      s.status = 'waiting';
      s.wait = { why: e.why, tool: e.tool || '', since: t };
    } else if (e.ev === 'wait.end') {
      s.status = 'busy';
      s.wait = null;
    } else if (e.ev === 'turn.start') {
      s.status = 'busy';
    } else if (e.ev === 'turn.end') {
      s.status = 'idle';
    }

    const failedToolName = alerts.resolveFailedTool(s, e);
    if (s.ended && e.ev !== 'session.end' && e.ev !== 'session.info') {
      s.ended = false;
      if (s.cancelDrop) { s.cancelDrop(); s.cancelDrop = null; }
      markWorkspaces();
    }
    if (e.ev !== 'session.start' && e.ev !== 'session.end') putInto(s, t, 'entomatica:known');
    if (e.ev === 'session.start') {
      s.space = spaceOf(s);
      e.space = s.space;
    }
    const delivered = deliver(s, e, scopesOf(s));
    if (delivered) alerts.onDelivered(s, e, t, failedToolName);
    if (e.ev === 'session.end' && !s.ended) endSession(s, t);
    return delivered;
  };

  /** Record an explicit Entomatica clash (`board.activity` type `"clash"`). */
  core.recordClash = function recordClash(clash) {
    alerts.recordEngineClash(clash);
  };

  /** Remove an explicit Entomatica clash (`board.activity` type `"clash"`, op `"delete"`). */
  core.removeClash = function removeClash(clash) {
    alerts.removeEngineClash(clash);
  };

  /** Drop a session immediately (e.g. task deleted or board revoked). */
  core.dropSession = function dropSession(key, why = 'ended') {
    const s = sessions.get(key);
    if (!s) return false;
    forgetSession(s, why);
    return true;
  };

  /** Drop all sessions on a board (e.g. on grant revocation or full board resync). */
  core.clearBoard = function clearBoard(boardId, why = 'resync') {
    for (const s of [...sessions.values()]) {
      if (s.boardId === boardId) forgetSession(s, why);
    }
    alerts.clearBoardClashes(boardId);
    markWorkspaces();
  };

  /** Clear all state (e.g. full disconnect/revocation). */
  core.reset = function reset(why = 'reset') {
    for (const s of [...sessions.values()]) forgetSession(s, why);
    for (const [k, m] of models) {
      if (k !== ALL && k !== ELSEWHERE) models.delete(k);
      else models.set(k, snapshotModel());
    }
    boards = new Map();
    markWorkspaces();
  };

  /** Silence sweep for stale sessions without an explicit end event. */
  core.sweep = function sweep(time) {
    const t = Number.isFinite(time) ? time : now();
    for (const s of [...sessions.values()]) {
      if (s.ended || t - s.lastAt < silentMs) continue;
      core.ingestEvent(s.boardId, {
        v: VERSION, t, agent: s.agent, session: s.session, ws: s.boardId || '',
        ev: 'session.end', grade: 'derived', src: 'entomatica:silent', reason: 'silent'
      }, { dedupe: false });
    }
  };

  /* ---------- viewers, snapshots & workspaces ---------- */

  function scopeOf(scope) {
    if (scope === ALL || scope === ELSEWHERE || boards.has(scope)) return scope;
    return ALL;
  }

  function snapshotRecord(scope) {
    const resolved = scopeOf(scope);
    const model = models.get(resolved) || models.get(ALL);
    return { ctl: 'snapshot', epoch, seq, scope: resolved, state: model.serialize() };
  }

  function sendSnapshot(v) {
    const resolved = scopeOf(v.scope);
    v.scope = resolved;
    v.ready = true;
    send(v.id, { v: VERSION, type: 'records', scope: resolved, records: [snapshotRecord(resolved)] });
  }

  function emptyAlertBucket() { return { failing: 0, highContext: 0, maxContextPct: 0 }; }
  function recordAlertBucket(bucket, isFailing, isHighContext, pct) {
    if (isFailing) bucket.failing++;
    if (isHighContext) {
      bucket.highContext++;
      if (pct > bucket.maxContextPct) bucket.maxContextPct = pct;
    }
  }

  function buildWorkspaces() {
    const list = [];
    let total = 0, totalNeeds = 0, totalLongDone = 0;
    const per = new Map();
    const elsewhere = { sessions: 0, needs: 0 };
    const alertAll = emptyAlertBucket();
    const alertElsewhere = emptyAlertBucket();
    /** @type {Map<string, { failing: number, highContext: number, maxContextPct: number }>} */
    const alertPer = new Map();
    const alertBuild = alerts.beginBuild();
    /** @type {Record<string, number>} */
    const idleByScope = { [ALL]: 0, [ELSEWHERE]: 0 };

    for (const s of sessions.values()) {
      if (s.ended) continue;
      const needs = alerts.needsOwner(s);
      if (Model.isIdleParent(alerts.agentNodeOf(s))) for (const scope of scopesOf(s)) idleByScope[scope] = (idleByScope[scope] || 0) + 1;
      total++;
      if (needs) totalNeeds++;
      alertBuild.visit(s, needs);
      const isFailing = s.failStreak >= FAIL_STREAK_MIN;
      const isHighContext = Boolean(s.highContext && s.context > 0 && s.contextMax > 0);
      const ctxPct = isHighContext ? Math.round(s.context * 100 / s.contextMax) : 0;
      if (s.lastLongDone) totalLongDone++;
      recordAlertBucket(alertAll, isFailing, isHighContext, ctxPct);
      if (!s.owners.length) {
        elsewhere.sessions++;
        if (needs) elsewhere.needs++;
        recordAlertBucket(alertElsewhere, isFailing, isHighContext, ctxPct);
      }
      for (const owner of s.owners) {
        const c = per.get(owner) || { sessions: 0, needs: 0 };
        c.sessions++;
        if (needs) c.needs++;
        per.set(owner, c);
        let a = alertPer.get(owner);
        if (!a) { a = emptyAlertBucket(); alertPer.set(owner, a); }
        recordAlertBucket(a, isFailing, isHighContext, ctxPct);
      }
    }

    for (const b of boards.values()) {
      const c = per.get(b.key) || { sessions: 0, needs: 0 };
      list.push({
        key: b.key,
        name: b.name,
        apps: ['Entomatica'],
        windows: 1,
        sessions: c.sessions,
        needs: c.needs,
        folders: [b.pathLabel || b.name]
      });
    }
    list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const builtAlerts = alertBuild.finish();
    /** @type {Record<string, { failing: number, highContext: number, maxContextPct: number }>} */
    const byWorkspace = {};
    for (const [key, a] of alertPer) {
      if (a.failing || a.highContext) byWorkspace[key] = a;
    }
    const alertCounts = {
      all: { ...alertAll, waiting: totalNeeds, clashes: builtAlerts.totalClashes, longDone: totalLongDone },
      elsewhere: alertElsewhere,
      byWorkspace
    };
    return {
      list,
      total,
      totalNeeds,
      idleByScope,
      elsewhere,
      waiting: builtAlerts.waiting,
      clashes: builtAlerts.clashes,
      highContext: builtAlerts.highContext,
      failing: builtAlerts.failing,
      longDone: builtAlerts.longDone,
      alertCounts
    };
  }

  function workspacesMessage(scope, built) {
    return {
      v: VERSION,
      type: 'workspaces',
      list: built.list,
      hidden: 0,
      scope,
      total: built.total,
      totalNeeds: built.totalNeeds,
      watching: true,
      own: '',
      idleByScope: built.idleByScope,
      elsewhere: built.elsewhere,
      waiting: built.waiting,
      clashes: built.clashes,
      highContext: built.highContext,
      failing: built.failing,
      longDone: built.longDone,
      alertCounts: built.alertCounts
    };
  }

  function sendWorkspaces(v, built) {
    const message = workspacesMessage(v.scope, built);
    const text = JSON.stringify(message);
    if (text === v.lastWorkspaces) return false;
    v.lastWorkspaces = text;
    send(v.id, message);
    return true;
  }

  core.workspacesSnapshot = function workspacesSnapshot(scope = ALL) {
    return workspacesMessage(scopeOf(scope), buildWorkspaces());
  };

  core.flushWorkspaces = function flushWorkspaces() {
    wsPending = false;
    const built = buildWorkspaces();
    let sent = 0;
    for (const v of viewers.values()) if (sendWorkspaces(v, built)) sent++;
    return { sent, built };
  };

  core.workspacesPending = () => wsPending;

  core.attachViewer = function attachViewer(id, scope = ALL) {
    const vid = contract.safeId(id) || 'v' + (++viewerSeq);
    const v = { id: vid, scope: scopeOf(scope), ready: false, lastWorkspaces: null };
    viewers.set(vid, v);
    sendWorkspaces(v, buildWorkspaces());
    sendSnapshot(v);
    return vid;
  };

  core.setViewerScope = function setViewerScope(id, scope) {
    const v = viewers.get(contract.safeId(id));
    if (!v) return false;
    const next = scopeOf(scope);
    v.scope = next;
    sendWorkspaces(v, buildWorkspaces());
    sendSnapshot(v);
    return true;
  };

  core.sendViewerSnapshot = function sendViewerSnapshot(id) {
    const v = viewers.get(contract.safeId(id));
    if (!v) return false;
    sendWorkspaces(v, buildWorkspaces());
    sendSnapshot(v);
    return true;
  };

  core.detachViewer = function detachViewer(id) {
    return viewers.delete(contract.safeId(id));
  };

  core.snapshotRecord = snapshotRecord;

  /* ---------- node target resolution ---------- */

  function nodeOf(s, id, preferredScope) {
    const scopes = preferredScope ? [preferredScope, ...scopesOf(s)] : scopesOf(s);
    for (const scope of scopes) {
      const model = models.get(scope);
      const node = model && model.nodes.get(id);
      if (node) return node;
    }
    return null;
  }

  /**
   * Resolve a Wyarden UI node target (`a:...`, `s:...`, `r:...`) into Entomatica RPC coordinates.
   * @param {{ id?: string, class?: string, member?: string }} target
   * @param {string} [scope]
   */
  core.resolve = function resolve(target, scope) {
    const none = { kind: 'none' };
    if (!target || typeof target !== 'object' || typeof target.id !== 'string') return none;
    const id = target.id;
    const member = typeof target.member === 'string' ? target.member : undefined;
    if (id.length > 2000) return none;
    const parsed = parseNodeId(id);
    const s = parsed && sessions.get(parsed.key);
    if (!s) return none;

    if (parsed.cls === 'a') {
      if (parsed.rest !== undefined) return none;
      return {
        kind: 'session',
        boardId: s.boardId,
        taskId: s.taskId,
        agent: s.agent,
        session: s.session,
        rawSession: s.rawSession,
        cwd: s.cwd,
        root: s.root ? s.root.root : null,
        pid: s.pid
      };
    }

    if (parsed.cls === 's') {
      const node = nodeOf(s, id, scope);
      const sub = (node && node.cls === 'subagent' && typeof node.sub === 'string' && node.sub) || parsed.rest || '';
      if (!sub) return none;
      return {
        kind: 'subagent',
        boardId: s.boardId,
        taskId: s.taskId,
        agent: s.agent,
        session: s.session,
        sub,
        rawSubId: s.subagentIds.get(sub) || sub,
        cwd: s.cwd
      };
    }

    if (parsed.cls !== 'r' || parsed.rest === undefined) return none;
    const rest = parsed.rest;
    const history = target.class === 'file-history';
    const node = nodeOf(s, id, scope);
    if (!node || node.cls !== 'resource') return none;
    if (history && !node.file) return none;

    if (node.outside) {
      const shown = node.whole === true && typeof node.group === 'string' && rest === 'outside:' + node.group ? node.group : null;
      const abs = shown ? contract.outsideAbs(shown) : null;
      if (!abs || !shown) return history ? none : { kind: 'outside' };
      if (!node.file) {
        return member !== undefined ? none : { kind: 'dir', boardId: s.boardId, taskId: s.taskId, path: abs, shown, outside: true };
      }
      if (history) {
        return { kind: 'file-history', boardId: s.boardId, taskId: s.taskId, agent: s.agent, session: s.session, path: shown, absPath: abs, outside: true };
      }
      return {
        kind: 'file',
        boardId: s.boardId,
        taskId: s.taskId,
        path: shown,
        absPath: abs,
        members: [{ name: typeof node.short === 'string' && node.short ? node.short : shown, path: abs, rel: shown }],
        outside: true
      };
    }

    const names = [...(node.members instanceof Map ? node.members.keys() : [])];
    if (member !== undefined && !names.includes(member)) return none;
    const chosen = member !== undefined ? [member] : names;

    if (rest.startsWith('url:')) {
      const host = rest.slice(4);
      if (!/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host)) return none;
      const urls = [];
      for (const m of chosen) {
        if (typeof m !== 'string' || m.charAt(0) !== '/') continue;
        try {
          const u = new URL('https://' + host + m);
          if (u.host === host.toLowerCase()) urls.push(u.href);
        } catch { /* invalid */ }
      }
      return urls.length ? { kind: 'url', boardId: s.boardId, urls } : none;
    }

    if (!rest.startsWith('file:')) return none;
    const group = rest.slice(5);
    const directory = node.file ? group.slice(0, group.lastIndexOf('/') + 1) : group;
    if (!names.length) {
      return member !== undefined ? none : { kind: 'dir', boardId: s.boardId, taskId: s.taskId, path: directory || '.', outside: false };
    }
    const members = [];
    for (const m of chosen) {
      if (!m || /[\\/]/.test(m) || m === '.' || m === '..') continue;
      const rel = directory ? directory.replace(/\/+$/, '') + '/' + m : m;
      members.push({ name: m, rel, path: rel });
    }
    if (!members.length) return none;
    if (history) {
      return { kind: 'file-history', boardId: s.boardId, taskId: s.taskId, agent: s.agent, session: s.session, path: members[0].rel, outside: false };
    }
    return { kind: 'file', boardId: s.boardId, taskId: s.taskId, path: members[0].rel, members, outside: false };
  };

  core.status = function status() {
    let shown = 0, elsewhere = 0;
    let waitingCount = 0, failingCount = 0, highContextCount = 0, longDoneCount = 0;
    for (const s of sessions.values()) {
      if (s.ended) continue;
      shown++;
      if (!s.owners.length) elsewhere++;
      if (alerts.needsOwner(s)) waitingCount++;
      if (s.failStreak >= FAIL_STREAK_MIN) failingCount++;
      if (s.highContext && s.context > 0 && s.contextMax > 0) highContextCount++;
      if (s.lastLongDone) longDoneCount++;
    }
    return {
      epoch,
      upMs: now() - started,
      viewers: viewers.size,
      boards: boards.size,
      sessions: { known: sessions.size, shown, elsewhere },
      alerts: {
        waiting: waitingCount,
        clashes: alerts.clashCount(),
        highContext: highContextCount,
        failing: failingCount,
        longDone: longDoneCount
      },
      events: { ...counts },
      seq
    };
  };

  core.models = models;
  core.sessions = sessions;
  core.boards = () => boards;
  core.alerts = alerts;
  core.session = key => sessions.get(key);
  return core;
}

module.exports = { createHubCore, MAX_SESSIONS, MAX_DUPES, parseNodeId };
