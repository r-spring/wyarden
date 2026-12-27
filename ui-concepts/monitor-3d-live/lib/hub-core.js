// @ts-check
'use strict';
const crypto = require('node:crypto');
const C = require('./contract.js');
const { createAlertsState, initialAlertFields, DEFAULT_LONG_TURN_MS, FAIL_STREAK_MIN } = require('./hub-alerts-state.js');

const { ALL, ELSEWHERE, LIMITS, VERSION } = C;
const NO_WINDOW = 'no window', MAX_SESSIONS = 500, MAX_DUPES = 500, MAX_INSTRUCTIONS = 64, MAX_TAILS = 24, MAX_FOLDERS = 64, TITLE_MAX = 120;
const MAX_ENTOMATICA_TASKS = 1000, MAX_ENTOMATICA_PROCS = 2000, MAX_ENTOMATICA_CLASHES = 200;
const RANK = { 'sessions-file': 1, process: 1, 'gemini:record': 1, 'codex:app-server': 1, transcript: 2, hook: 3, entomatica: 4 };
const ENTOMATICA_DIRECT = new Set(['task.update', 'process.start', 'process.update', 'process.end', 'clash.update']);
const COUNTING = /^(session|turn|wait)\./, STATUSES = new Set(['busy', 'idle', 'waiting']);
const className = e => e?.constructor?.name || typeof e;
const keptCwd = cwd => (typeof cwd === 'string' && cwd.length <= C.MAX_PATH && C.isAbsolute(cwd) ? cwd : null);

function dupeKey(e) {
  const ev = e.ev, sec = () => String(Math.round(e.t / 1000));
  if (/^(tool|mcp)\./.test(ev)) return ev + '|' + e.call;
  if (ev === 'resource.touch') {
    const where = e.url != null ? e.url : typeof e.path === 'string' ? e.path : JSON.stringify(e.path || null);
    return `${ev}|${e.call || ''}|${e.kind}|${e.op}|${where}${e.server ? '|' + e.server : ''}`;
  }
  if (/^turn\./.test(ev)) return ev + '|' + (e.turn ? 'id:' + e.turn : 't:' + sec());
  if (/^subagent\./.test(ev)) return ev + '|' + e.sub;
  if (ev === 'wait.start') return `${ev}|${sec()}|${e.why || ''}|${e.tool || ''}|${e.hash || ''}`;
  return ev + '|' + sec();
}
function boundedKey(e) {
  const k = dupeKey(e);
  return k.length <= 200 ? k : 'h|' + crypto.createHash('sha256').update(k).digest('base64url');
}
function parseNodeId(id) {
  const m = /^([a-z]):([a-z]+):([^:]+)(?::([\s\S]*))?$/.exec(id);
  return m && C.AGENTS.includes(m[2]) && C.isSessionId(m[3]) ? { cls: m[1], key: m[2] + ':' + m[3], rest: m[4] } : null;
}

function createHubCore(options = {}) {
  const Model = options.Model || require('../media/model.js');
  const COUNTS = require('../media/model.js').COUNTS;
  const normaliser = options.normaliser || { feed: () => null, forget() {} };
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const schedule = typeof options.schedule === 'function' ? options.schedule
    : (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t); };
  const log = typeof options.log === 'function' ? options.log : () => {};
  const rootInfo = typeof options.rootInfo === 'function' ? options.rootInfo : C.rootInfo;
  const epoch = typeof options.epoch === 'string' ? options.epoch : crypto.randomBytes(4).toString('hex');
  const lingerMs = Number.isFinite(options.lingerMs) ? options.lingerMs : LIMITS.lingerMs;
  const silentMs = Number.isFinite(options.silentMs) ? options.silentMs : LIMITS.silentMs;
  const longTurnMs = Number.isFinite(options.longTurnMs) && options.longTurnMs >= 0 ? options.longTurnMs : DEFAULT_LONG_TURN_MS;
  const goneAfter = Number.isInteger(options.goneAfter) && options.goneAfter > 0 ? options.goneAfter : 2;
  const QUIET_MS = LIMITS.quietMs, started = now();

  const snapshotModel = () => Model.create({ trackView: false });
  const sessions = new Map(), windows = new Map(), models = new Map([[ALL, snapshotModel()], [ELSEWHERE, snapshotModel()]]);
  const entomaticaTasks = new Map(), entomaticaProcesses = new Map(), entomaticaClashes = new Map();
  let workspaces = new Map(), byFolder = new Map();
  const counts = { received: 0, applied: 0, duplicates: 0, rejected: 0, tooLarge: 0, ignored: 0, replayed: 0 };
  const info = { role: 'thread', tails: 0, off: [] }, hookAt = {};
  let seq = 0, windowSeq = 0, lastHookAt = null, wsPending = false;

  const core = {
    /** @type {(id: string, message: object) => void} */ onSend: () => {},
    /** @type {() => void} */ onWorkspacesPending: () => {},
    /** @type {(scope: string) => void} */ onBeforeSnapshot: () => {},
    epoch
  };
  const send = (id, msg) => { try { core.onSend(id, msg); } catch (e) { log('warn', 'onSend failed: ' + className(e)); } };
  const markWorkspaces = () => {
    if (wsPending) return;
    wsPending = true;
    try { core.onWorkspacesPending(); } catch (e) { log('warn', 'onWorkspacesPending failed: ' + className(e)); }
  };
  const alerts = createAlertsState({ models, sessions, longTurnMs, markWorkspaces });

  /* ---------- sessions ---------- */

  const bestFolder = target => {
    let best = null;
    for (const norm of byFolder.keys()) if ((!best || norm.length > best.length) && C.isInside(norm, target)) best = norm;
    return best ? byFolder.get(best).slice() : null;
  };
  const ownersOf = s => (s.cwdNorm && (bestFolder(s.cwdNorm) || (typeof s.root?.commonNorm === 'string' && s.root.commonNorm && bestFolder(s.root.commonNorm)))) || [];
  const sameKeys = (a, b) => a.length === b.length && a.every((k, i) => k === b[i]);
  const scopesOf = s => (s.owners.length ? [ALL, ...s.owners] : [ALL, ELSEWHERE]);

  function setCwd(s, given, root) {
    const cwd = keptCwd(given);
    if (!cwd || cwd === s.cwd) return false;
    s.cwd = cwd;
    try { s.cwdNorm = C.normPath(cwd); } catch { s.cwdNorm = C.lexical(cwd); }
    if (typeof root?.root === 'string') s.root = root;
    else try { s.root = rootInfo(cwd) || s.root; } catch {}
    return true;
  }
  function migrateOwners(s, owners, t) {
    s.owners = owners;
    const wanted = scopesOf(s);
    for (const scope of [...s.in]) {
      if (wanted.includes(scope)) continue;
      if (workspaces.has(scope) || scope === ELSEWHERE) dropFrom(s, scope, 'workspace-closed');
      else s.in.delete(scope);
    }
    const fresh = putInto(s, t, 'hub:known');
    if (s.in.size) {
      const space = spaceOf(s);
      if (space && space !== s.space) {
        s.space = space;
        const told = [...s.in].filter(sc => !fresh.includes(sc));
        if (told.length) deliver(s, envelope(s, t, 'session.info', 'hub:known', { space }), told);
      }
    }
    markWorkspaces();
  }
  function syncOwners(s, t) {
    const owners = ownersOf(s);
    if (!sameKeys(owners, s.owners)) { if (s.in.size) migrateOwners(s, owners, t); else { s.owners = owners; markWorkspaces(); } }
  }
  function evictOne() {
    let victim = null;
    for (const s of sessions.values()) if (!s.owners.length && (!victim || s.lastAt < victim.lastAt)) victim = s;
    if (!victim) for (const s of sessions.values()) if (!victim || s.lastAt < victim.lastAt) victim = s;
    if (victim) forgetSession(victim, 'ended');
  }
  function makeSession(agent, session, key, t) {
    while (sessions.size >= MAX_SESSIONS) evictOne();
    const s = {
      key, agent, session, cwd: null, cwdNorm: null, root: null, pid: null, held: false, status: undefined, waitingFor: undefined,
      procStart: undefined, transcript: null, configDir: null, best: null, hookSeen: false, lastAt: t, owners: [], model: '', effort: '',
      context: 0, contextMax: 0, ...initialAlertFields(), in: new Set(), dupes: new Set(), ended: false, cancelDrop: null, misses: 0
    };
    sessions.set(key, s);
    markWorkspaces();
    return s;
  }
  const better = (s, source) => { if (RANK[source] && (!s.best || RANK[source] >= RANK[s.best])) s.best = source; };
  function seenBefore(s, e) {
    const k = boundedKey(e);
    if (s.dupes.has(k)) return true;
    s.dupes.add(k);
    if (s.dupes.size > MAX_DUPES) s.dupes.delete(s.dupes.values().next().value);
    return false;
  }

  /* ---------- models ---------- */

  const sendRecords = (scope, record) => {
    for (const w of windows.values()) if (w.ready && w.scope === scope) send(w.id, { type: 'records', scope, records: [record] });
  };
  const arcPathCount = m => { let n = 0; for (const a of m.arcs.values()) n += a.paths.length; return n; };

  function deliver(s, e, scopes) {
    try { Model.validate(e); } catch { counts.rejected++; return false; }
    e.seq = seq + 1;
    const allM = e.ev === 'resource.touch' && e.kind === 'file' && e.op === 'write' ? models.get(ALL) : null;
    const arcsBefore = allM ? allM.arcs.size : 0, pathsBefore = allM ? arcPathCount(allM) : 0;
    const applied = [], shared = e.ev === 'resource.touch' ? {} : null;
    // Some providers emit calls without a turn.start. Refresh only when availability changes.
    const caller = /^(tool|mcp)\./.test(e.ev) && models.get(ALL)?.nodes.get('a:' + s.key);
    const wasIdle = caller && Model.isIdleParent(caller);
    for (const scope of scopes) {
      const model = models.get(scope);
      if (!model) continue;
      try { model.apply(e, shared); applied.push(scope); s.in.add(scope); } catch (err) { log('warn', `a model refused ${e.ev}: ${className(err)}`); }
    }
    if (!applied.length) { delete e.seq; counts.rejected++; return false; }
    if (applied.length < scopes.length) counts.rejected++;
    seq = e.seq; counts.applied++;
    for (const scope of applied) sendRecords(scope, e);
    if (COUNTING.test(e.ev) || (caller && wasIdle !== Model.isIdleParent(caller)) ||
        (allM && (allM.arcs.size !== arcsBefore || arcPathCount(allM) !== pathsBefore))) markWorkspaces();
    return true;
  }
  const envelope = (s, t, ev, src, extra) => ({ v: VERSION, t, agent: s.agent, session: s.session, ws: s.root?.ws || '', ev, grade: 'derived', src, ...extra });
  function spaceOf(s) {
    const names = s.owners.map(k => workspaces.get(k)).filter(Boolean).map(ws => ws.name).sort();
    if (!s.owners.length) names.push([s.root && C.cleanName(s.root.name), NO_WINDOW].filter(Boolean).join(' · '));
    return C.cleanText(names.join(', '), TITLE_MAX);
  }
  const startFields = s => Object.assign(
    s.root?.name ? { root: { name: s.root.name } } : {}, typeof s.title === 'string' ? { title: s.title } : {},
    { space: spaceOf(s) }, s.status === 'present' && !s.hookSeen ? { source: 'process' } : {},
    s.model ? { model: s.model } : {}, s.effort ? { effort: s.effort } : {},
    ...COUNTS.filter(k => Number.isSafeInteger(s[k]) && s[k] > 0).map(k => ({ [k]: s[k] }))
  );
  const waitReason = w => (/permission/i.test(w || '') ? 'permission' : 'question');
  function statusEvents(s, t, src, from, to) {
    const out = [];
    if (from === 'waiting' && to !== 'waiting') out.push(envelope(s, t, 'wait.end', src, {}));
    if (to === 'busy') out.push(envelope(s, t, 'turn.start', src, {}));
    else if (to === 'idle' && from === 'present') out.push(envelope(s, t, 'session.start', src, startFields(s)));
    else if (to === 'idle' && from !== undefined) out.push(envelope(s, t, 'turn.end', src, { outcome: 'done', asks: false }));
    else if (to === 'waiting') out.push(envelope(s, t, 'wait.start', src, { why: waitReason(s.waitingFor) }));
    return out;
  }
  function putInto(s, t, src) {
    if (s.ended) return [];
    const missing = scopesOf(s).filter(scope => !s.in.has(scope));
    if (!missing.length) return [];
    if (!s.in.size) s.space = spaceOf(s);
    deliver(s, envelope(s, t, 'session.start', src, startFields(s)), missing);
    if (!s.hookSeen) {
      for (const e of statusEvents(s, t, src, undefined, s.status)) deliver(s, e, missing);
    } else {
      let srcM = null, srcNode = null;
      for (const sc of [ALL, ...s.in]) {
        const m = models.get(sc), n = m?.nodes.get('a:' + s.key);
        if (n) { srcM = m; srcNode = n; break; }
      }
      if (srcM?.sessions.get(s.key)?.turnOpen) deliver(s, envelope(s, t, 'turn.start', src, srcNode?.turn ? { turn: srcNode.turn } : {}), missing);
      if (srcNode?.status === 'needs' && srcNode.wait) {
        const w = srcNode.wait, why = ['permission', 'question', 'idle'].includes(w.why) ? w.why : 'question';
        deliver(s, envelope(s, Number.isFinite(w.since) && w.since >= 0 ? w.since : t, 'wait.start', src, { why, ...(w.tool && { tool: w.tool }) }), missing);
      }
    }
    return missing;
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
    try { normaliser.forget(s.key); } catch {}
    markWorkspaces();
  }
  function endSession(s, t) {
    s.ended = true; s.endedAt = t;
    s.cancelDrop?.();
    s.cancelDrop = schedule(() => { s.cancelDrop = null; if (sessions.get(s.key) === s) forgetSession(s, 'ended'); }, lingerMs);
    markWorkspaces();
  }
  function onEvent(s, e, t) {
    s.lastAt = t;
    const et = Number.isFinite(e.t) ? e.t : t;
    if (e.ev === 'session.start' || e.ev === 'session.info') {
      for (const k of ['model', 'effort']) if (typeof e[k] === 'string' && e[k]) s[k] = e[k];
      for (const k of COUNTS) if (Number.isSafeInteger(e[k])) s[k] = e[k];
      alerts.updateHighContext(s);
    }
    const failedToolName = alerts.resolveFailedTool(s, e);
    if (s.ended && e.ev !== 'session.end' && e.ev !== 'session.info') {
      s.ended = false;
      if (s.cancelDrop) { s.cancelDrop(); s.cancelDrop = null; }
      markWorkspaces();
    }
    if (e.ev !== 'session.start' && e.ev !== 'session.end') putInto(s, t, 'hub:known');
    if (e.ev === 'session.start') { s.space = spaceOf(s); e.space = s.space; }
    if (deliver(s, e, scopesOf(s))) alerts.onDelivered(s, e, et, failedToolName);
    if (e.ev === 'session.end' && !s.ended) endSession(s, t);
  }
  const hubEvent = (s, t, ev, src, extra) => onEvent(s, envelope(s, t, ev, src, extra), t);

  /* ---------- ingest ---------- */

  const putBounded = (map, key, val, cap) => { map.delete(key); map.set(key, val); while (map.size > cap) map.delete(map.keys().next().value); };
  const toModelEvent = (evt, t) => {
    const base = { ...evt, v: VERSION, src: 'entomatica', grade: 'exact', t };
    if (evt.ev === 'task.update' && evt.task && typeof evt.task === 'object') {
      const tk = evt.task;
      return {
        ...base,
        ...(typeof tk.title === 'string' && { title: tk.title.slice(0, TITLE_MAX) }),
        ...(typeof tk.model === 'string' && { model: tk.model.slice(0, TITLE_MAX) }),
        ...(typeof tk.effort === 'string' && { effort: tk.effort.slice(0, TITLE_MAX) }),
        ...(tk.state !== undefined && { taskState: tk.state }),
        ...(tk.attention !== undefined && { attention: tk.attention }),
        ...(tk.line !== undefined && { line: tk.line }),
        ...(tk.branch !== undefined && { branch: tk.branch }),
        ...(tk.worktree !== undefined && { worktree: tk.worktree }),
        ...(tk.parent !== undefined && { parentTask: tk.parent }),
        ...(tk.needs !== undefined && { needs: tk.needs }),
        ...(tk.grade !== undefined && { taskGrade: tk.grade }),
        ...(tk.checks !== undefined && { checks: tk.checks }),
        ...(tk.goal_mode !== undefined && { goalMode: Boolean(tk.goal_mode) }),
        ...(tk.swarm_mode !== undefined && { swarmMode: Boolean(tk.swarm_mode) })
      };
    }
    if ((evt.ev === 'process.start' || evt.ev === 'process.update' || evt.ev === 'process.end') && evt.proc && typeof evt.proc === 'object') {
      const p = evt.proc;
      return {
        ...base,
        id: p.id, procKind: p.kind || 'other', pid: p.pid ?? null,
        program: p.program || '', doing: p.doing || '', command: p.command || '',
        shared: Boolean(p.shared), exit: p.exit ?? null
      };
    }
    if (evt.ev === 'clash.update') {
      return {
        ...base,
        ...(typeof evt.resourceTarget === 'string' && { resource_target: evt.resourceTarget }),
        ...(Array.isArray(evt.taskIds) && { task_ids: evt.taskIds }),
        ...(evt.op === 'delete' && { resolved: true })
      };
    }
    return base;
  };
  const forwardEntomatica = (scopes, record) => {
    const out = { ...toModelEvent(record, record.t), seq: ++seq };
    counts.applied++;
    for (const scope of scopes) sendRecords(scope, out);
    return out;
  };
  core.ingestEntomatica = function ingestEntomatica(evt, opts = {}) {
    if (Array.isArray(evt)) { for (const item of evt) core.ingestEntomatica(item, opts); return; }
    if (!evt || typeof evt !== 'object' || typeof evt.ev !== 'string') { counts.rejected++; return; }
    const t = Number.isFinite(evt.t) ? evt.t : (Number.isFinite(opts.t) ? opts.t : now());
    counts.received++;
    if (evt.ev === 'clash.update') {
      const boardId = typeof evt.boardId === 'string' ? evt.boardId : 'default';
      const target = typeof evt.resourceTarget === 'string' ? evt.resourceTarget : '';
      if (!target) { counts.rejected++; return; }
      const ckey = `${boardId}:${target}`;
      if (evt.op === 'delete') entomaticaClashes.delete(ckey);
      else putBounded(entomaticaClashes, ckey, evt, MAX_ENTOMATICA_CLASHES);
      const scopes = new Set([ALL]);
      if (Array.isArray(evt.taskIds)) {
        for (const tid of evt.taskIds) {
          for (const s of sessions.values()) if (s.entomaticaTask?.id === tid) for (const sc of scopesOf(s)) scopes.add(sc);
        }
      }
      forwardEntomatica([...scopes], { ...evt, src: 'entomatica', grade: 'exact', t });
      markWorkspaces();
      return;
    }
    const agent = Model.AGENT_KINDS.includes(evt.agent) ? evt.agent : null;
    if (!agent || !C.isSessionId(evt.session)) { counts.rejected++; return; }
    const key = `${agent}:${evt.session}`;
    let s = sessions.get(key);
    if (!s) s = makeSession(agent, evt.session, key, t);
    s.lastAt = t;
    better(s, 'entomatica');
    if (evt.ev === 'task.update') {
      const boardId = typeof evt.boardId === 'string' ? evt.boardId : 'default';
      const task = evt.task && typeof evt.task === 'object' ? evt.task : { id: evt.taskId };
      const tkey = `${boardId}:${evt.taskId ?? task.id}`;
      if (evt.op === 'delete') entomaticaTasks.delete(tkey);
      else putBounded(entomaticaTasks, tkey, task, MAX_ENTOMATICA_TASKS);
      s.entomaticaTask = task;
      if (typeof task.worktree === 'string' && keptCwd(task.worktree)) {
        setCwd(s, task.worktree);
        if (s.cwdNorm) syncOwners(s, t);
      }
      const infoPatch = {};
      for (const k of ['title', 'model', 'effort']) {
        if (typeof task[k] === 'string' && task[k] && task[k].length <= TITLE_MAX && task[k] !== s[k]) {
          s[k] = task[k]; infoPatch[k] = task[k];
        }
      }
      putInto(s, t, 'entomatica');
      if (Object.keys(infoPatch).length && evt.op !== 'delete') hubEvent(s, t, 'session.info', 'entomatica', infoPatch);
      forwardEntomatica(scopesOf(s), { ...evt, src: 'entomatica', grade: 'exact', t });
      if (evt.op === 'delete' && !s.ended) hubEvent(s, t, 'session.end', 'entomatica', { reason: 'deleted' });
      markWorkspaces();
      return;
    }
    if (evt.ev === 'process.start' || evt.ev === 'process.update' || evt.ev === 'process.end') {
      const boardId = typeof evt.boardId === 'string' ? evt.boardId : 'default';
      const proc = evt.proc && typeof evt.proc === 'object' ? evt.proc : null;
      if (!proc || typeof proc.id !== 'string' || !proc.id) { counts.rejected++; return; }
      const pkey = `${boardId}:${evt.taskId ?? proc.task_id ?? ''}:${proc.id}`;
      if (evt.ev === 'process.end' || evt.op === 'delete') entomaticaProcesses.delete(pkey);
      else putBounded(entomaticaProcesses, pkey, proc, MAX_ENTOMATICA_PROCS);
      putInto(s, t, 'entomatica');
      forwardEntomatica(scopesOf(s), { ...evt, src: 'entomatica', grade: 'exact', t });
      return;
    }
    const modelEvt = { ...evt, v: VERSION, t, src: 'entomatica', grade: 'exact' };
    try { Model.validate(modelEvt); } catch { counts.rejected++; return; }
    if (seenBefore(s, modelEvt)) { counts.duplicates++; return; }
    onEvent(s, modelEvt, t);
  };

  core.ingest = function ingest(payload, opts = {}) {
    if (payload && typeof payload === 'object' && payload.src === 'entomatica' && ENTOMATICA_DIRECT.has(payload.ev)) {
      core.ingestEntomatica(payload, opts);
      return;
    }
    const t = Number.isFinite(opts.t) ? opts.t : now();
    counts.received++;
    let out;
    try { out = normaliser.feed(payload, { t, hint: opts.hint, route: opts.route, source: opts.source }); }
    catch (e) { counts.rejected++; log('warn', 'the normaliser failed: ' + className(e)); return; }
    if (!out || typeof out !== 'object' || !Model.AGENT_KINDS.includes(out.agent) || !C.isSessionId(out.session) ||
        out.key !== `${out.agent}:${out.session}` || (out.source !== 'hook' && out.source !== 'transcript')) { counts.rejected++; return; }
    let s = sessions.get(out.key);
    if (s && out.source === 'transcript' && s.hookSeen) { counts.ignored++; return; }
    if (payload?._wy?.replay === true) counts.replayed++;
    if (out.source === 'hook') { lastHookAt = t; hookAt[out.agent] = t; }
    if (!s) s = makeSession(out.agent, out.session, out.key, t);
    const moved = setCwd(s, out.cwd, out.root);
    if (out.source === 'hook' && !s.hookSeen) {
      if (s.status === 'waiting') s.handoffWaiting = true;
      s.hookSeen = true; markWorkspaces();
    }
    better(s, out.source);
    if ((moved || !s.owners.length) && s.cwdNorm) syncOwners(s, t);
    const incoming = Array.isArray(out.events) ? out.events : [];
    if (out.source === 'hook' && s.handoffWaiting) {
      const keepsOrClears = incoming.some(e => e && ['wait.start', 'wait.end', 'turn.start', 'session.end'].includes(e.ev));
      const hasProgress = incoming.some(e => e?.ev && e.ev !== 'session.info');
      if (keepsOrClears || hasProgress) {
        s.handoffWaiting = false; s.status = undefined; s.waitingFor = undefined;
        if (!keepsOrClears && hasProgress && s.in.size) hubEvent(s, t, 'wait.end', 'hub:hook-handoff', { answer: 'unknown' });
      }
    }
    for (const e of incoming) {
      if (!e || typeof e !== 'object' || `${e.agent}:${e.session}` !== s.key) { counts.rejected++; continue; }
      try { Model.validate(e); } catch { counts.rejected++; continue; }
      if (seenBefore(s, e)) { counts.duplicates++; continue; }
      if (e.ev === 'wait.start') s.dupes.delete('wait.end|' + Math.round(e.t / 1000));
      else if (e.ev === 'wait.end') {
        const prefix = `wait.start|${Math.round(e.t / 1000)}|`;
        for (const k of [...s.dupes]) if (k.startsWith(prefix)) s.dupes.delete(k);
      }
      onEvent(s, e, t);
      if (!sessions.has(s.key)) break;
    }
  };
  core.countBody = kind => { counts.received++; if (kind === 'tooLarge') counts.tooLarge++; else counts.rejected++; };

  /* ---------- live sessions, titles, facts, instructions, sweep ---------- */

  core.setLiveSessions = function setLiveSessions(list, time, provider, heldCodex) {
    if (!Array.isArray(list) && !Array.isArray(heldCodex)) return;
    const t = Number.isFinite(time) ? time : now(), byProcess = provider === 'grok' || provider === 'antigravity', byRecord = provider === 'gemini';
    const primary = provider === 'codex' ? 'codex:app-server' : byProcess ? 'process' : byRecord ? 'gemini:record' : 'sessions-file';
    const named = new Set();
    for (const item of (Array.isArray(list) ? list : []).concat(heldCodex || [])) {
      if (!item || typeof item !== 'object' || !C.isSessionId(item.session)) continue;
      const agent = typeof item.agent === 'string' ? item.agent : 'claude';
      if (!Model.AGENT_KINDS.includes(agent) || (provider && agent !== provider)) continue;
      const key = `${agent}:${item.session}`;
      if (provider === 'codex' && named.has(key)) continue;
      named.add(key);
      const localCodex = provider === 'codex' && item.source === 'process', source = localCodex ? 'process' : primary;
      const status = STATUSES.has(item.status) ? item.status : undefined;
      const title = typeof item.title === 'string' && item.title.length <= TITLE_MAX ? item.title : undefined;
      let s = sessions.get(key);
      const fresh = !s;
      if (fresh) s = makeSession(agent, item.session, key, t);
      const moved = !(s.hookSeen && s.cwd) && setCwd(s, item.cwd, item.root);
      if (Number.isInteger(item.pid) && item.pid > 0) s.pid = item.pid;
      if (byProcess && item.held === true) s.held = true;
      if (typeof item.procStart === 'string' && /^\d{1,40}$/.test(item.procStart)) s.procStart = item.procStart;
      if (keptCwd(item.transcript)) s.transcript = item.transcript;
      if (keptCwd(item.configDir)) s.configDir = item.configDir;
      s.misses = 0; better(s, source);
      const before = s.status, beforeReason = waitReason(s.waitingFor);
      if (!localCodex && status !== undefined) s.waitingFor = typeof item.waitingFor === 'string' ? item.waitingFor.slice(0, 200) : undefined;
      const discovered = (provider === 'codex' || byProcess || byRecord) && !s.hookSeen;
      if (discovered) s.lastAt = t;
      if (fresh || (discovered && s.ended)) {
        s.status = localCodex ? 'present' : status; s.title = title;
        const owners = ownersOf(s);
        if (s.in.size) { if (!sameKeys(owners, s.owners)) migrateOwners(s, owners, t); } else s.owners = owners;
        hubEvent(s, t, 'session.start', source, startFields(s));
        for (const e of statusEvents(s, t, source, undefined, status)) onEvent(s, e, t);
        continue;
      }
      if ((moved || !s.owners.length) && s.cwdNorm) syncOwners(s, t);
      if (title !== s.title) { s.title = title; hubEvent(s, t, 'session.info', source, { title: title === undefined ? '' : title }); }
      if (status === undefined) continue;
      s.status = status;
      if (s.hookSeen || s.ended || (status === before && !(status === 'waiting' && waitReason(s.waitingFor) !== beforeReason))) continue;
      for (const e of statusEvents(s, t, source, before, status)) onEvent(s, e, t);
    }
    for (const s of [...sessions.values()]) {
      if ((provider && s.agent !== provider) || s.ended || named.has(s.key)) continue;
      if (provider === 'codex') { if (s.hookSeen || !Array.isArray(s.best === 'process' ? heldCodex : list)) continue; }
      else if (byRecord) { if (s.hookSeen) continue; }
      else if (s.pid == null && !s.held) continue;
      if (++s.misses < goneAfter) continue;
      if (byProcess && s.hookSeen) { s.pid = null; s.held = false; continue; }
      hubEvent(s, t, 'session.end', 'hub:gone', { reason: 'gone' });
    }
  };
  core.setTitles = (agent, titles, time) => {
    const t = Number.isFinite(time) ? time : now();
    for (const s of [...sessions.values()]) {
      const title = s.agent === agent && !s.ended ? titles.get(s.session) : undefined;
      if (typeof title === 'string' && title && title.length <= TITLE_MAX && title !== s.title) {
        s.title = title; hubEvent(s, t, 'session.info', agent + ':session-index', { title });
      }
    }
  };
  core.factTargets = () => (!core.needsDiscovery() ? [] : [...sessions.values()].filter(s => !s.ended)
    .map(s => ({ key: s.key, agent: s.agent, session: s.session, transcript: typeof s.transcript === 'string' ? s.transcript : null })));
  core.setFacts = (key, facts, time) => {
    const s = sessions.get(key), t = Number.isFinite(time) ? time : now(), extra = {};
    if (!s || s.ended || !facts) return;
    for (const k of ['model', 'effort']) if (typeof facts[k] === 'string' && facts[k] && facts[k].length <= TITLE_MAX && facts[k] !== s[k]) extra[k] = facts[k];
    for (const k of COUNTS) if (Number.isSafeInteger(facts[k]) && facts[k] > 0 && facts[k] < 1e9 && facts[k] !== s[k]) extra[k] = facts[k];
    if (Object.keys(extra).length) hubEvent(s, t, 'session.info', s.agent + ':record', extra);
  };
  core.setInstructions = (key, files, time) => {
    const s = sessions.get(key), t = Number.isFinite(time) ? time : now();
    if (!s || s.ended || !Array.isArray(files)) return true;
    if (!s.root) return !files.length;
    const told = s.instructions ||= new Set();
    for (const f of files.slice(0, MAX_INSTRUCTIONS)) {
      const kept = typeof f?.path === 'string' ? C.keptPath(s.root, s.cwd, f.path) : null;
      if (kept == null) continue;
      const shown = typeof kept === 'string' ? kept : typeof kept.path === 'string' ? { outside: true, name: kept.name, path: kept.path } : { outside: true, name: kept.name };
      const id = JSON.stringify(shown);
      if (told.has(id) || told.size >= MAX_INSTRUCTIONS) continue;
      told.add(id);
      hubEvent(s, t, 'resource.touch', s.agent + ':record', { kind: 'file', op: 'read', path: shown, ...(Number.isFinite(f.at) && { at: f.at }) });
    }
    return true;
  };
  core.sweep = time => {
    const t = Number.isFinite(time) ? time : now();
    for (const s of [...sessions.values()]) if (!s.ended && s.pid == null && !s.held && t - s.lastAt >= silentMs) hubEvent(s, t, 'session.end', 'hub:silent', { reason: 'silent' });
  };

  /* ---------- windows & workspaces ---------- */

  function cleanFolders(folders) {
    const out = [];
    for (const f of Array.isArray(folders) ? folders.slice(0, MAX_FOLDERS) : []) {
      const p = f && typeof f === 'object' ? f.path : f;
      if (!keptCwd(p)) continue;
      let norm;
      try { norm = C.normPath(p); } catch { norm = C.lexical(p); }
      const base = C.isFsRoot(p) ? '' : C.flavour(p).basename(C.lexical(p));
      out.push({ key: C.wsKey(p), norm, name: C.cleanName((typeof f?.name === 'string' && f.name) || base) || '(root)' });
    }
    return out;
  }
  function scopeOf(scope, w) {
    if (scope == null) return null;
    if (scope === ALL || scope === ELSEWHERE || workspaces.has(scope)) return scope;
    const holders = [...workspaces.values()].filter(ws => ws.folders.some(f => f.key === scope));
    if (!holders.length) return ALL;
    if (w?.own && holders.some(ws => ws.key === w.own)) return w.own;
    holders.sort((a, b) => a.folders.length - b.folders.length || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return holders[0].key;
  }
  function sendSnapshot(w) {
    if (!models.get(w.scope)) return;
    w.ready = false;
    try { core.onBeforeSnapshot(w.scope); } catch (e) { log('warn', 'onBeforeSnapshot failed: ' + className(e)); }
    const model = models.get(w.scope);
    if (!model) return;
    w.ready = true;
    send(w.id, { type: 'records', scope: w.scope, records: [{ ctl: 'snapshot', epoch, seq, scope: w.scope, state: model.serialize() }] });
  }
  function refreshWorkspaces(t) {
    const next = new Map(), folderOwners = new Map(), ownBefore = new Map();
    for (const w of windows.values()) {
      ownBefore.set(w.id, w.own);
      w.own = C.windowKeyOf(w.folders.map(f => f.key));
      if (!w.own) continue;
      let ws = next.get(w.own);
      if (!ws) {
        const folders = [];
        for (const f of w.folders) if (!folders.some(x => x.key === f.key)) folders.push(f);
        ws = { key: w.own, name: C.windowName(w.name) || folders[0].name || '(root)', folders, windows: new Set(), apps: new Set() };
        next.set(w.own, ws);
        for (const f of folders) { const l = folderOwners.get(f.norm) || []; l.push(ws.key); folderOwners.set(f.norm, l); }
      }
      ws.windows.add(w.id);
      if (w.app) ws.apps.add(w.app);
    }
    for (const l of folderOwners.values()) l.sort();
    const before = workspaces;
    workspaces = next; byFolder = folderOwners;
    for (const k of next.keys()) if (!before.has(k)) models.set(k, snapshotModel());
    const startedNow = new Map();
    for (const s of sessions.values()) {
      const owners = ownersOf(s);
      if (sameKeys(owners, s.owners)) continue;
      s.owners = owners;
      const wanted = scopesOf(s);
      for (const scope of [...s.in]) {
        if (wanted.includes(scope)) continue;
        if (next.has(scope) || scope === ELSEWHERE) dropFrom(s, scope, 'workspace-closed'); else s.in.delete(scope);
      }
      startedNow.set(s.key, putInto(s, t, 'hub:known'));
    }
    for (const k of before.keys()) if (!next.has(k)) { models.delete(k); for (const s of sessions.values()) s.in.delete(k); }
    for (const s of sessions.values()) {
      if (!s.in.size) continue;
      const space = spaceOf(s);
      if (space === s.space || !space) continue;
      s.space = space;
      const fresh = startedNow.get(s.key) || [], told = [...s.in].filter(sc => !fresh.includes(sc));
      if (told.length) deliver(s, envelope(s, t, 'session.info', 'hub:known', { space }), told);
    }
    for (const w of windows.values()) {
      if (!w.scope || w.scope === ALL) continue;
      const prev = ownBefore.get(w.id);
      let scope = prev && w.scope === prev && w.own && w.own !== prev ? w.own : (w.scope !== ELSEWHERE && !workspaces.has(w.scope) ? ALL : w.scope);
      if (scope !== w.scope) { w.scope = scope; if (w.ready) sendSnapshot(w); }
    }
    markWorkspaces();
  }

  const bucket = () => ({ failing: 0, highContext: 0, maxContextPct: 0 });
  const addBucket = (b, fail, high, pct) => { if (fail) b.failing++; if (high) { b.highContext++; if (pct > b.maxContextPct) b.maxContextPct = pct; } };

  function workspaceList() {
    let total = 0, totalNeeds = 0, totalLongDone = 0;
    const idleByScope = { [ALL]: 0, [ELSEWHERE]: 0 };
    const per = new Map(), elsewhere = { sessions: 0, needs: 0 }, alertAll = bucket(), alertElsewhere = bucket(), alertPer = new Map();
    const alertBuild = alerts.beginBuild();
    for (const s of sessions.values()) {
      if (s.ended) continue;
      const parent = alerts.agentNodeOf(s), needs = parent?.status === 'needs', isFailing = s.failStreak >= FAIL_STREAK_MIN;
      // Count each live session once in All, even when several workspaces share it.
      if (Model.isIdleParent(parent)) {
        idleByScope[ALL]++;
        if (!s.owners.length) idleByScope[ELSEWHERE]++;
        for (const owner of s.owners) idleByScope[owner] = (idleByScope[owner] || 0) + 1;
      }
      const isHigh = Boolean(s.highContext && s.context > 0 && s.contextMax > 0), pct = isHigh ? Math.round(s.context * 100 / s.contextMax) : 0;
      total++; if (needs) totalNeeds++; if (s.lastLongDone) totalLongDone++;
      alertBuild.visit(s, needs);
      addBucket(alertAll, isFailing, isHigh, pct);
      if (!s.owners.length) { elsewhere.sessions++; if (needs) elsewhere.needs++; addBucket(alertElsewhere, isFailing, isHigh, pct); }
      for (const owner of s.owners) {
        const c = per.get(owner) || { sessions: 0, needs: 0 };
        c.sessions++; if (needs) c.needs++; per.set(owner, c);
        let a = alertPer.get(owner); if (!a) alertPer.set(owner, a = bucket());
        addBucket(a, isFailing, isHigh, pct);
      }
    }
    const list = [...workspaces.values()].map(ws => {
      const c = per.get(ws.key) || { sessions: 0, needs: 0 };
      return { key: ws.key, name: ws.name, apps: [...ws.apps].sort(), windows: ws.windows.size, sessions: c.sessions, needs: c.needs, folders: ws.folders.slice(0, 16).map(f => f.name) };
    }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const built = alertBuild.finish(), byWorkspace = {};
    for (const [k, a] of alertPer) if (a.failing || a.highContext) byWorkspace[k] = a;
    const alertCounts = { all: { ...alertAll, waiting: totalNeeds, clashes: models.get(ALL)?.arcs?.size || built.clashes.length, longDone: totalLongDone }, elsewhere: alertElsewhere, byWorkspace };
    return { list, total, totalNeeds, idleByScope, elsewhere, ...built, alertCounts };
  }
  function sendWorkspaces(w, b, watching = core.needsDiscovery(), baseJson = JSON.stringify(b)) {
    const key = `${w.scope ?? ''}|${w.own || ''}|${watching ? 1 : 0}|${baseJson}`;
    if (key === w.lastWorkspaces) return false;
    w.lastWorkspaces = key;
    const msg = { type: 'workspaces', list: b.list, hidden: 0, scope: w.scope, total: b.total, totalNeeds: b.totalNeeds,
      watching, own: w.own || '', canFocusWindow: true, idleByScope: b.idleByScope, elsewhere: b.elsewhere, waiting: b.waiting, clashes: b.clashes,
      highContext: b.highContext, failing: b.failing, longDone: b.longDone, alertCounts: b.alertCounts };
    send(w.id, msg);
    return true;
  }
  core.flushWorkspaces = () => {
    wsPending = false;
    const b = workspaceList(), watching = core.needsDiscovery(), baseJson = JSON.stringify(b);
    let sent = 0;
    for (const w of windows.values()) if (sendWorkspaces(w, b, watching, baseJson)) sent++;
    return sent;
  };
  core.workspacesPending = () => wsPending;

  /** @param {Record<string, any>} [win] */
  core.attach = (win = {}) => {
    if (!win || typeof win !== 'object') return null;
    const t = now(), id = C.safeId(win.id) || 'w' + (++windowSeq);
    if (!windows.has(id) && windows.size >= LIMITS.windows) return null;
    const w = { id, app: C.cleanName(win.app || ''), name: typeof win.name === 'string' ? win.name.slice(0, 1000) : '',
      pid: Number.isInteger(win.pid) ? win.pid : null, folders: cleanFolders(win.folders), scope: null, ready: false, lastWorkspaces: null, own: '' };
    windows.set(id, w);
    refreshWorkspaces(t);
    w.scope = scopeOf(win.scope, w);
    sendWorkspaces(w, workspaceList());
    if (w.scope) sendSnapshot(w);
    return id;
  };
  /** @param {Record<string, any>} [change] */
  core.update = (id, change = {}) => {
    const w = windows.get(C.safeId(id));
    if (!w || !change || typeof change !== 'object') return false;
    if (change.folders !== undefined) { w.folders = cleanFolders(change.folders); refreshWorkspaces(now()); }
    let snapshotSent = false;
    if (change.scope !== undefined) {
      const scope = scopeOf(change.scope, w);
      if (scope !== w.scope) { w.scope = scope; w.ready = false; if (scope) { sendSnapshot(w); snapshotSent = true; } markWorkspaces(); }
    }
    if (change.snapshot === true && w.scope && !snapshotSent) sendSnapshot(w);
    return true;
  };
  core.detach = id => { if (!windows.delete(C.safeId(id))) return false; refreshWorkspaces(now()); return true; };
  core.needsDiscovery = () => { for (const w of windows.values()) if (w.scope) return true; return false; };
  core.tailTargets = () => (!core.needsDiscovery() ? [] : [...sessions.values()]
    .filter(s => s.agent === 'claude' && !s.hookSeen && !s.ended && typeof s.transcript === 'string' && s.cwd)
    .sort((a, b) => b.lastAt - a.lastAt).slice(0, MAX_TAILS)
    .map(s => ({ key: s.key, session: s.session, cwd: s.cwd, transcript: s.transcript })));

  /* ---------- resolve, actionWindows, status ---------- */

  const nodeOf = (s, id) => { for (const sc of scopesOf(s)) { const n = models.get(sc)?.nodes.get(id); if (n) return n; } return null; };
  core.resolve = (target, windowId) => {
    const none = { kind: 'none' };
    if (!target || typeof target !== 'object' || typeof target.id !== 'string' || target.id.length > 2000) return none;
    const id = target.id, member = typeof target.member === 'string' ? target.member : undefined;
    const parsed = parseNodeId(id), s = parsed && sessions.get(parsed.key);
    if (!s) return none;
    const wid = C.safeId(windowId);
    if (parsed.cls === 'a') {
      return parsed.rest !== undefined ? none : { kind: 'session', agent: s.agent, session: s.session, cwd: s.cwd, root: s.root ? s.root.root : null, pid: s.pid,
        ...(wid && { ownsWorkspace: s.owners.includes(windows.get(wid)?.own) }) };
    }
    if (parsed.cls === 's' && target.class === 'subagent') {
      const n = models.get(windows.get(wid)?.scope)?.nodes.get(id);
      return n?.cls === 'subagent' && C.isSessionId(n.sub) ? { kind: 'subagent', agent: s.agent, session: s.session, sub: n.sub, cwd: s.cwd } : none;
    }
    if (parsed.cls !== 'r' || parsed.rest === undefined) return none;
    const rest = parsed.rest, history = target.class === 'file-history';
    const node = history ? models.get(windows.get(wid)?.scope)?.nodes.get(id) : nodeOf(s, id);
    if (!node || node.cls !== 'resource' || (history && !node.file)) return none;
    if (node.outside) {
      const abs = node.whole === true && typeof node.group === 'string' && rest === 'outside:' + node.group ? C.outsideAbs(node.group) : null;
      if (!abs) return history ? none : { kind: 'outside' };
      const root = typeof s.root?.root === 'string' ? s.root.root : null;
      if (!node.file) return member !== undefined ? none : { kind: 'dir', root, path: abs, outside: true };
      const f = C.flavour(abs), name = f.basename(abs);
      if (member !== undefined && member !== name && member !== node.short) return none;
      if (history) return { kind: 'file-history', agent: s.agent, session: s.session, cwd: s.cwd, root, realRoot: s.root?.real || root, file: abs, outside: true };
      return { kind: 'file', root, folder: f.dirname(abs), members: [{ name: typeof node.short === 'string' && node.short ? node.short : name, path: abs }], outside: true };
    }
    const table = node.members, names = [...(table instanceof Map ? table.keys() : [])];
    if (member !== undefined && !names.includes(member)) return none;
    const chosen = member !== undefined ? [member] : names;
    if (rest.startsWith('url:')) {
      const host = rest.slice(4);
      if (!/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host)) return none;
      const urls = [];
      for (const m of chosen) {
        if (typeof m !== 'string' || m[0] !== '/') continue;
        try { const u = new URL('https://' + host + m); if (u.host === host.toLowerCase()) urls.push(u.href); } catch {}
      }
      return urls.length ? { kind: 'url', urls } : none;
    }
    if (!rest.startsWith('file:') || typeof s.root?.root !== 'string') return none;
    const group = rest.slice(5), root = s.root.root, f = C.flavour(root);
    const dir = node.file ? group.slice(0, group.lastIndexOf('/') + 1) : group;
    const folder = C.lexical(f.join(root, ...dir.split('/').filter(Boolean)));
    if (!C.isInside(root, folder)) return { kind: 'outside' };
    if (!names.length) return member !== undefined ? none : { kind: 'dir', root, path: folder };
    const members = [];
    for (const m of chosen) {
      if (!m || /[\\/]/.test(m) || m === '.' || m === '..') continue;
      const p = C.lexical(f.join(folder, m)), rel = C.relativeIn(folder, p);
      if (rel !== null && rel !== '.' && C.isInside(root, p)) members.push({ name: m, path: p });
    }
    if (!members.length) return none;
    return history ? { kind: 'file-history', agent: s.agent, session: s.session, cwd: s.cwd, root, realRoot: s.root.real || root, file: members[0].path }
      : { kind: 'file', root, folder, members };
  };

  core.actionWindows = (origin, action, target) => {
    if (!windows.has(origin)) return [];
    if (action === 'focusWindow') return [...(workspaces.get(target?.id)?.windows || [])].filter(id => id !== origin);
    const parsed = typeof target?.id === 'string' && parseNodeId(target.id), s = parsed && sessions.get(parsed.key);
    if (!s) return [];
    const found = core.resolve(target), peers = [...windows.values()].filter(w => w.id !== origin);
    if (action === 'focus' || action === 'workspace') return found.kind === 'session' ? peers.filter(w => s.owners.includes(w.own)).map(w => w.id) : [];
    if (action !== 'open') return [];
    const file = found.kind === 'dir' ? found.path : found.kind === 'file' && typeof target.member === 'string' && found.members.length === 1 ? found.members[0].path : '';
    if (!file) return [];
    let fileNorm = file;
    if (C.isLocalPath(file)) { try { fileNorm = C.normPath(file); } catch { fileNorm = C.lexical(file); } }
    const depth = w => w.folders.reduce((best, f) => (C.isInside(f.norm, fileNorm) || C.isInside(f.norm, file) ? Math.max(best, f.norm.length) : best), 0);
    return peers.map(w => ({ id: w.id, depth: depth(w) })).filter(w => w.depth).sort((a, b) => b.depth - a.depth).map(w => w.id);
  };

  core.setInfo = more => { if (more && typeof more === 'object') Object.assign(info, more); };
  const SOURCE_KEY = { hook: 'hook', transcript: 'transcript', 'sessions-file': 'sessionsFile', 'codex:app-server': 'codexAppServer', 'gemini:record': 'geminiRecord', process: 'process', entomatica: 'entomatica' };
  core.status = () => {
    let shown = 0, elsewhere = 0, waiting = 0, failing = 0, highContext = 0, longDone = 0;
    const sources = { hook: 0, transcript: 0, sessionsFile: 0 }, t = now(), unheard = {};
    for (const s of sessions.values()) {
      if (!s.ended) {
        shown++; if (!s.owners.length) elsewhere++;
        if (alerts.needsOwner(s)) waiting++;
        if (s.failStreak >= FAIL_STREAK_MIN) failing++;
        if (s.highContext && s.context > 0 && s.contextMax > 0) highContext++;
        if (s.lastLongDone) longDone++;
      }
      if (!s.ended && !s.hookSeen && s.best === 'transcript' && t - started >= QUIET_MS && t - s.lastAt <= QUIET_MS) unheard[s.agent] = (unheard[s.agent] || 0) + 1;
      const sk = SOURCE_KEY[s.best];
      if (sk) sources[sk] = (sources[sk] || 0) + 1;
    }
    return {
      epoch, upMs: now() - started, role: info.role, windows: windows.size, workspaces: workspaces.size,
      sessions: { known: sessions.size, shown, hidden: 0, elsewhere },
      alerts: { waiting, clashes: models.get(ALL)?.arcs?.size || 0, highContext, failing, longDone },
      events: { ...counts }, sources, tails: info.tails, lastHookAt, hookAt: { ...hookAt }, unheard, off: info.off.slice(), seq,
      ...(info.build && { build: info.build })
    };
  };

  core.models = models;
  core.RANK = RANK;
  core.entomaticaState = () => ({ tasks: [...entomaticaTasks.values()], processes: [...entomaticaProcesses.values()], clashes: [...entomaticaClashes.values()] });
  core.session = key => sessions.get(key);
  return core;
}

module.exports = { createHubCore, MAX_SESSIONS, MAX_DUPES, MAX_TAILS, RANK };
