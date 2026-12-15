// @ts-check
/* Wyarden 3D monitor, working mock-up: the hub's listener, its timers, and its worker entry.
 *
 * One hub per machine. It listens on 127.0.0.1 only, on the port written once in hub.json, and
 * does four things: takes hook payloads from providers (and answers at once, because a hook
 * holds the agent until it is answered), keeps one open line-per-message connection to each
 * editor window, reads the CLI's session list and the transcripts while some window shows the
 * view, and answers resolve and status for holders of the control token. Everything it decides is
 * in hub-core.js; this file is the I/O around it.
 *
 * It runs as a worker thread inside one window's extension host (so a frozen host never makes an
 * agent wait), or in the host's own thread when a worker cannot be made. The contract is
 * docs/monitor-3d/05-working-mockup.md, section 7.2; the security rules are 04, section 4.5.
 */
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const contract = require('./contract.js');
const collectors = require('./collectors.js');
const { createHubCore, MAX_TAILS } = require('./hub-core.js');

const { LIMITS } = contract;
const HOST = '127.0.0.1';
const TIMINGS = {
  discoveryMs: 3000, tailMs: 250, workspacesMs: 250,
  codexQuietMs: 30000,      // the longest wait between two Codex lookups that Codex did not answer (codexMs, the first
                            // pace, is the discovery pace but at least 3 s when not given)
  headersMs: 5000,          // a request's headers must arrive in this time
  requestMs: 10000,         // and the whole request (headers and body) in this; an attach RESPONSE is not timed
  bodyMs: 10000,            // a body that stops arriving is dropped after this, and its memory freed
  keepAliveMs: 5000,
  checkMs: 1000,            // how often Node looks for requests past their time
  stuckMs: 5000             // a window with a backlog that writes nothing for this long is closed
};
const MAX_CONNECTIONS = 256;
const PROOF_HEADER = 'x-wyarden-proof';
const CONTROL_BODY = 1024 * 1024;
const STUCK_BYTES = 4 * 1024 * 1024;        // a window this far behind that makes no progress for stuckMs is closed
const MAX_BACKLOG_BYTES = 32 * 1024 * 1024; // a window this far behind is closed at once: the hub's memory
const WRITE_PIECE = 256 * 1024;
const TAIL_LOOKBACK = 2 * 1024 * 1024;
const TAIL_FALLBACK_MS = 2000;
const WATCH_DEBOUNCE_MS = 25;
const FACTS_WATCH_MS = 1000;
const NONCE_MS = 30 * 1000;           // how far a control request's own time may be from the hub's
const NOT_FOUND = 'Not found\n';
const className = error => (error && error.constructor && error.constructor.name) || typeof error;
const localFile = file => typeof file === 'string' && file.length > 0 && file.length <= contract.MAX_PATH &&
  !file.includes('\0') && contract.isAbsolute(file) && !contract.isNetworkPath(file);

/** The real module for each source, or null when it is missing or fails to load: that source is then off. */
function loadDeps(given) {
  const deps = Object.assign({}, given);
  const off = [];
  const want = (name, file, exportName) => {
    if (typeof deps[name] === 'function') return;
    if (deps[name] === null) { off.push(name); return; }        // a test's way to say "this module is missing"
    try {
      const fn = require(file)[exportName];
      if (typeof fn !== 'function') throw new TypeError(exportName + ' is not a function');
      deps[name] = fn;
    } catch { deps[name] = null; off.push(name); }
  };
  want('createNormaliser', './normalise.js', 'createNormaliser');
  want('claudeConfigDirs', './discover.js', 'claudeConfigDirs');
  want('liveClaudeSessions', './discover.js', 'liveClaudeSessions');
  want('createTail', './transcript.js', 'createTail');
  return { deps, off };
}

/**
 * The rule for one window's backlog: 'ceiling' (close at once), 'stuck' (close: a backlog and no
 * progress for stuckMs), 'waiting' (a backlog, still moving: look again soon) or 'ok'.
 * Note: on Windows the kernel takes a loopback write whole even when the reader reads nothing
 * (200 MB was measured), so there the backlog stays near zero and only Linux-like systems ever
 * reach 'stuck' or 'ceiling'.
 */
function judgeBacklog(waiting, quietMs, limits, timings) {
  if (waiting > limits.maxBacklogBytes) return 'ceiling';
  if (waiting <= limits.stuckBytes) return 'ok';
  return quietMs >= timings.stuckMs ? 'stuck' : 'waiting';
}
/** The path of a request, with no query: what a control request's signature covers. */
const pathOf = url => { const cut = url.indexOf('?'); return cut < 0 ? url : url.slice(0, cut); };

/**
 * Start the hub. Resolves with {port, core, close()} once it listens; rejects with the listen
 * error (error.code 'EADDRINUSE' when another hub has the port).
 */
function startHub(options = {}) {
  return new Promise((resolve, reject) => {
    let hub;
    try { hub = options.hub || contract.readHubFile(options.home) || contract.ensureHubFile(options.home); }
    catch (error) { reject(error); return; }
    const log = typeof options.log === 'function'
      ? (level, message) => { try { options.log(level, message); } catch { /* a logger never stops the hub */ } }
      : () => {};
    const timings = Object.assign({}, TIMINGS, options.timings);
    const explicitTailMs = !!(options.timings && Number.isFinite(options.timings.tailMs));
    const fallbackTailMs = explicitTailMs ? timings.tailMs : Math.max(timings.tailMs, TAIL_FALLBACK_MS);
    const limits = Object.assign({ body: LIMITS.body, stuckBytes: STUCK_BYTES, maxBacklogBytes: MAX_BACKLOG_BYTES }, options.limits);
    const userHome = typeof options.userHome === 'string' ? options.userHome : os.homedir();
    const env = options.env && typeof options.env === 'object' ? options.env : process.env;
    const { deps, off } = loadDeps(options.deps);
    const watchFn = deps.watch === null ? null : typeof deps.watch === 'function' ? deps.watch : fs.watch;
    if (deps.claudeConfigDirs === null || deps.liveClaudeSessions === null) {
      for (const k of ['claudeConfigDirs', 'liveClaudeSessions']) if (!off.includes(k)) off.push(k);
    }
    const discoveryOn = !!(deps.claudeConfigDirs && deps.liveClaudeSessions);
    // The process list is this machine's own, and no option points it elsewhere: a hub that is given its
    // sources (a test) reads it only when given a reader too.
    let heldSessions = options.deps ? options.deps.heldSessions : undefined;
    if (!options.deps) { try { heldSessions = require('./procs.js').heldSessions; } catch { off.push('heldSessions'); } }
    // Gemini CLI's sessions, from the records it writes (no process holds one open): the same rule as the process list.
    let geminiSessions = options.deps ? options.deps.geminiSessions : undefined;
    if (!options.deps) { try { geminiSessions = require('./providers/gemini.js').liveGeminiSessions; } catch { off.push('geminiSessions'); } }
    // Each session's model and effort, and the instruction files it loaded, from the tool's own record of it.
    // Like the process list, a test's hub reads them only when given readers.
    let factReaders = options.deps ? options.deps.factReaders : undefined;
    if (!options.deps) {
      try {
        const facts = require('./session-facts.js');
        factReaders = { readFacts: facts.readFacts, readInstructions: facts.readInstructions, recordOf: require('./thinking-records.js').recordOf };
      } catch { off.push('factReaders'); }
    }
    const schedule = (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref(); return () => clearTimeout(timer); };

    let normaliser = null;
    if (deps.createNormaliser) {
      try {
        normaliser = deps.createNormaliser({ rootInfo: contract.rootInfo,
          adapters: Array.isArray(options.providerAdapters) ? options.providerAdapters : collectors.adapters({ live: true }) });
      } catch (error) { log('error', 'the normaliser cannot start: ' + className(error)); }
    }
    if (!normaliser && !off.includes('createNormaliser')) off.push('createNormaliser');
    const epoch = crypto.randomBytes(4).toString('hex');
    const build = typeof options.build === 'string' ? options.build : contract.BUILD;      // the extension's version (tests give their own)
    const core = createHubCore({ normaliser: normaliser || undefined, now: Date.now, schedule, log, epoch, rootInfo: contract.rootInfo,
      lingerMs: options.lingerMs, silentMs: options.silentMs, goneAfter: options.goneAfter });
    core.setInfo({ role: options.role === 'worker' ? 'worker' : 'thread', off, build });

    // A signed header is good once, and only near its own time: a header another program recorded is no use later.
    const seen = new Map();          // nonce -> when it was used, oldest first
    const firstUse = (nonce, t) => {
      if (!contract.nonceFresh(nonce, t, NONCE_MS) || seen.has(nonce)) return false;
      for (const [n, at] of seen) { if (t - at <= 2 * NONCE_MS) break; seen.delete(n); }
      seen.set(nonce, t);
      return true;
    };
    const conns = new Map();         // window id -> {res, pending, id}
    const actions = new Map();       // relay id -> request and its candidate editor connections
    const sockets = new Set();
    const tails = new Map();         // session key -> { key, file, tail, watcher, debounce, watched, watchRetry, watchFailed, lastPollAt }
    let flushQueued = false, closing = false, handingOver = false, discoveryTimer = null, tailTimer = null, tailTimerMs = 0;
    let api = null, byeWhy;          // what startHub gives back, once it listens; why the windows are told bye
    let wsCancel = null, lastWsFlush = 0;

    /* ---------- messages to windows: batched per turn of the event loop ---------- */

    /* A window is judged by progress, not by size: a snapshot followed at once by events can leave
       megabytes waiting for a window that reads perfectly well. It is closed when more than
       `maxBacklogBytes` waits (the hub's memory), or when more than `stuckBytes` waits and nothing
       of it has been written for `stuckMs`. A closed window attaches again and gets a snapshot. */
    let stuckTimer = null;
    const dropWindow = (conn, why) => {
      log('warn', 'a window ' + why + '; its connection is closed');
      conn.pending = [];
      conn.res.destroy();
    };
    const checkBacklogs = () => {
      const t = Date.now();
      let backlog = false;
      for (const conn of conns.values()) {
        if (conn.res.destroyed) continue;
        const verdict = judgeBacklog(conn.res.writableLength, t - conn.progressAt, limits, timings);
        if (verdict === 'ceiling') dropWindow(conn, 'has too much waiting');
        else if (verdict === 'stuck') dropWindow(conn, 'stopped reading');
        else if (verdict === 'waiting') backlog = true;
      }
      // The timer runs only while some window has a backlog, so a window that never gets another message is still judged.
      if (backlog && !stuckTimer) { stuckTimer = setInterval(checkBacklogs, Math.max(20, Math.min(1000, Math.floor(timings.stuckMs / 4)))); stuckTimer.unref(); }
      else if (!backlog && stuckTimer) { clearInterval(stuckTimer); stuckTimer = null; }
    };
    const flushAll = () => {
      flushQueued = false;
      for (const conn of conns.values()) {
        if (!conn.pending.length || conn.res.destroyed) continue;
        const bytes = Buffer.from(conn.pending.map(m => JSON.stringify(m) + '\n').join(''), 'utf8');
        conn.pending = [];
        // A write into an empty queue starts a new wait; each piece that reaches the socket is
        // progress. Pieces, so a large message that is being read shows progress before its end.
        if (conn.res.writableLength === 0) conn.progressAt = Date.now();
        const done = () => { conn.progressAt = Date.now(); };
        for (let at = 0; at < bytes.length; at += WRITE_PIECE) conn.res.write(bytes.subarray(at, at + WRITE_PIECE), done);
      }
      checkBacklogs();
    };
    core.onSend = (id, message) => {
      const conn = conns.get(id);
      if (!conn) return;
      const p = conn.pending;
      if (message.type === 'records') {
        const first = message.records[0];
        // A snapshot is the whole picture: records still waiting to go out are part of it already.
        if (first && first.ctl === 'snapshot') conn.pending = p.filter(m => m.type !== 'records');
        const last = conn.pending[conn.pending.length - 1];
        if (last && last.type === 'records' && last.scope === message.scope) {
          // The queue owns its array. Grow it in place instead of copying the whole burst on each event.
          for (const record of message.records) last.records.push(record);
        } else conn.pending.push({ type: 'records', scope: message.scope, records: message.records.slice() });
      } else if (message.type === 'workspaces') {
        conn.pending = p.filter(m => m.type !== 'workspaces');
        conn.pending.push(message);
      } else p.push(message);
      if (!flushQueued) { flushQueued = true; setImmediate(flushAll); }
    };
    // At most four `workspaces` rounds a second, through the same unref'd timers as everything else.
    core.onWorkspacesPending = () => {
      if (wsCancel || closing) return;
      const wait = Math.max(0, lastWsFlush + timings.workspacesMs - Date.now());
      wsCancel = schedule(() => { wsCancel = null; lastWsFlush = Date.now(); try { core.flushWorkspaces(); } catch (error) { log('warn', 'workspaces failed: ' + className(error)); } }, wait);
    };

    /* ---------- discovery and transcripts: only while some window shows a scope ---------- */

    let codexLookup;
    let watchingGeneration = 0;
    const codexEveryMs = Number.isFinite(timings.codexMs) ? timings.codexMs : Math.max(timings.discoveryMs, 3000);
    // Each lookup starts a Codex process, and on Windows about one start in eight costs the hub seconds of CPU. A lookup
    // that Codex does not answer (no shared daemon) is tried again later and later, up to codexQuietMs. An answer, a
    // thread a Codex process holds open, or a change to Codex's session index asks again at the next pass, at the first
    // pace. A Codex hook asks at the next pass too, but at most once in codexQuietMs and without the first pace: a Codex
    // CLI session sends hooks every few seconds and needs no shared daemon, so its hooks alone say little of one.
    const codexQuietMs = Math.max(codexEveryMs, Number.isFinite(timings.codexQuietMs) ? timings.codexQuietMs : 0);
    let nextCodexLookup = 0, codexWaitMs = codexEveryMs, codexWake = 0, codexIndexSeen, codexHookAt = -Infinity;
    const codexAwake = () => { codexWake++; codexWaitMs = codexEveryMs; nextCodexLookup = 0; };
    const codexHook = now => {
      if (now - codexHookAt < codexQuietMs) return;
      codexHookAt = now; codexWake++; nextCodexLookup = 0;
    };
    const discoverOnce = () => {
      if (closing) return;
      const t = Date.now();
      if (discoveryOn) {
        try {
          const dirs = deps.claudeConfigDirs({ home: userHome, env });
          const list = deps.liveClaudeSessions(dirs, {});
          for (const item of Array.isArray(list) ? list : []) {
            if (item && typeof item.cwd === 'string' && !item.root) { try { item.root = contract.rootInfo(item.cwd); } catch { /* no root */ } }
          }
          core.setLiveSessions(list, t, 'claude');
        } catch (error) { log('warn', 'discovery failed: ' + className(error)); }
      }
      let held;
      if (typeof heldSessions === 'function') {
        try {
          held = heldSessions(undefined, { later: true, home: userHome });     // on a Mac, the last answer: the hub never waits for lsof
          if (Array.isArray(held)) {
            for (const provider of ['grok', 'antigravity']) {
              const list = held.filter(item => item && item.agent === provider);
              for (const item of list) if (typeof item.cwd === 'string' && !item.root) { try { item.root = contract.rootInfo(item.cwd); } catch { /* no root */ } }
              core.setLiveSessions(list, t, provider);
            }
          }
        } catch (error) { log('warn', 'the process list failed: ' + className(error)); }
      }
      if (typeof geminiSessions === 'function') {
        try {
          const list = geminiSessions({ home: userHome, env, now: t });
          for (const item of Array.isArray(list) ? list : []) if (item && typeof item.cwd === 'string' && !item.root) { try { item.root = contract.rootInfo(item.cwd); } catch { /* no root */ } }
          core.setLiveSessions(list, t, 'gemini');
        } catch (error) { log('warn', 'Gemini CLI discovery failed: ' + className(error)); }
      }
      if (!Array.isArray(options.providerAdapters) && !codexLookup) {
        const codexDirs = collectors.dirsFor('codex', { home: userHome, env });
        // Hook-only sessions get their tab's title from Codex's index; a live list without a name takes it too. Read
        // every pass, as before the lookups waited: the index is read again only when it changed.
        let titles = new Map();
        try {
          titles = collectors.providers.codex.codexTitles(codexDirs);
          if (core.needsDiscovery()) core.setTitles('codex', titles, t);
        } catch (error) { log('warn', 'codex titles failed: ' + className(error)); }
        const indexReads = typeof collectors.providers.codex.codexIndexReads === 'function' ? collectors.providers.codex.codexIndexReads() : 0;
        if (codexIndexSeen !== undefined && indexReads !== codexIndexSeen) codexAwake();
        codexIndexSeen = indexReads;
        // Each held session gets its title and worktree root below.
        const local = /** @type {Array<{ session: string, cwd?: string, title?: string, root?: any }> | null} */ (collectors.providers.codex.heldCodexSessions(held, codexDirs[0]));
        /** @param {{ session: string, cwd?: string, title?: string, root?: any }} item */
        const enrichCodex = item => {
          if (item.title === undefined) item.title = titles.get(item.session);
          if (item && typeof item.cwd === 'string' && !item.root) { try { item.root = contract.rootInfo(item.cwd); } catch { /* no root */ } }
        };
        if (Array.isArray(local) && local.length) codexAwake();
        if (t >= nextCodexLookup) {
          const executable = codexDirs.length > 0 && collectors.executable('codex', env);
          const generation = watchingGeneration, wake = codexWake;
          nextCodexLookup = t + codexWaitMs;
          // The type tsc infers for liveCodexSessions' options leaves out `executable`, which it takes; hence the cast.
          const shared = executable
            ? collectors.providers.codex.liveCodexSessions(/** @type {any} */ ({ executable, env, retainOnFailure: true }))
            : Promise.resolve(null);
          codexLookup = shared.catch(() => null).then(list => {
            // Not answered (or no Codex to ask): the next lookup waits twice as long, up to codexQuietMs. A sign of
            // Codex that came while this one ran has asked for the next pass already, and stands.
            if (wake === codexWake) {
              codexWaitMs = Array.isArray(list) ? codexEveryMs : Math.min(codexQuietMs, codexWaitMs * 2);
              nextCodexLookup = t + codexWaitMs;
            }
            if (closing || generation !== watchingGeneration || !core.needsDiscovery()) return;
            for (const item of [...(list || []), ...(local || [])]) enrichCodex(item);
            core.setLiveSessions(list, Date.now(), 'codex', local);
          }).catch(error => log('warn', 'Codex discovery failed: ' + className(error)))
            .finally(() => { codexLookup = null; });
        } else if (Array.isArray(local) && core.needsDiscovery()) {
          // Between lookups the threads Codex processes hold open are still surveyed every pass, so one that closed ends on time.
          for (const item of local) enrichCodex(item);
          core.setLiveSessions(null, t, 'codex', local);
        }
      }
      try { core.sweep(t); } catch (error) { log('warn', 'the silence rule failed: ' + className(error)); }
      if (core.needsDiscovery()) {
        for (const entry of openTails(reconcileTails())) drain(entry.tail, entry);
        syncTailCadence();
        core.setInfo({ tails: tails.size });
      }
      triggerFacts(t, true);
    };
    /* ---------- each session's model and effort: one record at a time, read again only when it changed ---------- */
    const FACTS_EVERY_MS = 10000, RECORD_AGAIN_MS = 60000;
    const records = new Map();              // session key -> { file, at (when it was looked for), stamp (size and time last read) }
    let factsRunning = false, nextFacts = 0, lastWatchFactsAt = -Infinity;
    const readFactsOnce = async () => {
      const targets = core.factTargets(), live = new Set(targets.map(x => x.key));
      for (const key of [...records.keys()]) if (!live.has(key)) records.delete(key);
      // The pass before a window's first snapshot has no target yet: the next pass looks, not the one ten seconds on.
      if (!targets.length) { nextFacts = 0; lastWatchFactsAt = -Infinity; }
      for (const x of targets) {
        if (closing) return;
        let r = records.get(x.key);
        if (x.transcript) { if (!r || r.file !== x.transcript) records.set(x.key, r = { file: x.transcript, at: Date.now(), stamp: '' }); }
        else if (!r || (!r.file && Date.now() - r.at >= RECORD_AGAIN_MS)) {
          const found = await factReaders.recordOf(x.agent, x.session);
          records.set(x.key, r = { file: found && found.file, at: Date.now(), stamp: '' });
        }
        if (!r.file) continue;
        let stamp;
        try { const st = await fs.promises.stat(r.file); stamp = st.size + ':' + st.mtimeMs; } catch { r.file = null; continue; }
        if (stamp === r.stamp) continue;
        r.stamp = stamp;
        core.setFacts(x.key, await factReaders.readFacts(r.file, x.agent), Date.now());
        // The instruction files it loaded, from the same record. What was read is remembered with the record, so only what is new is read.
        if (typeof factReaders.readInstructions !== 'function' || closing) continue;
        const loaded = await factReaders.readInstructions(r.file, x.agent, r.loaded || (r.loaded = {}));
        if (!core.setInstructions(x.key, loaded, Date.now())) r.loaded = null;   // no root to write a path from yet: read again when the record changes
      }
    };
    const triggerFacts = (t, periodic) => {
      if (closing || !factReaders || factsRunning) return;
      if (periodic) { if (t < nextFacts) return; }
      else {
        if (t - lastWatchFactsAt < FACTS_WATCH_MS) return;
        lastWatchFactsAt = t;
      }
      nextFacts = t + FACTS_EVERY_MS; factsRunning = true;
      readFactsOnce().catch(() => { /* looked at again next time */ }).finally(() => { factsRunning = false; });
    };
    const targetsNow = () => {
      try { return core.tailTargets(); } catch (error) { log('warn', 'tail targets failed: ' + className(error)); return []; }
    };
    const desiredTailMs = () => {
      if (explicitTailMs || !tails.size) return timings.tailMs;
      for (const entry of tails.values()) if (!entry.watched) return timings.tailMs;
      return fallbackTailMs;
    };
    const syncTailCadence = () => {
      if (closing || !discoveryTimer) return;
      const wantMs = desiredTailMs();
      if (tailTimer && tailTimerMs === wantMs) return;
      if (tailTimer) clearInterval(tailTimer);
      tailTimerMs = wantMs;
      tailTimer = setInterval(pollTails, wantMs);
      tailTimer.unref();
    };
    const closeEntry = entry => {
      if (!entry) return;
      if (entry.debounce) { clearTimeout(entry.debounce); entry.debounce = null; }
      if (entry.watcher) {
        const watcher = entry.watcher;
        entry.watcher = null;
        try { watcher.close(); } catch { /* gone already */ }
      }
      entry.watched = false;
      if (entry.tail) { try { entry.tail.close(); } catch { /* gone already */ } }
    };
    const reconcileTails = () => {
      const targets = targetsNow();
      const byKey = new Map(targets.map(x => [x.key, x]));
      for (const [key, entry] of [...tails]) {
        const target = byKey.get(key);
        if (!target || target.transcript !== entry.file) { tails.delete(key); closeEntry(entry); }
      }
      return targets;
    };
    const attachWatch = entry => {
      if (entry.watched || entry.watchFailed || !watchFn || !localFile(entry.file)) return;
      try {
        const watcher = watchFn(entry.file, () => {
          if (closing || tails.get(entry.key) !== entry) return;
          if (entry.debounce) clearTimeout(entry.debounce);
          entry.debounce = setTimeout(() => {
            entry.debounce = null;
            if (closing || tails.get(entry.key) !== entry) return;
            drain(entry.tail, entry);
            triggerFacts(Date.now(), false);
          }, WATCH_DEBOUNCE_MS);
          entry.debounce.unref?.();
        });
        if (!watcher || typeof watcher.close !== 'function') { entry.watchFailed = true; return; }
        entry.watcher = watcher;
        entry.watched = true;
        entry.watchRetry = false;
        watcher.unref?.();
        if (typeof watcher.on === 'function') {
          watcher.on('error', () => {
            if (entry.watcher !== watcher) return;
            if (entry.debounce) { clearTimeout(entry.debounce); entry.debounce = null; }
            entry.watcher = null;
            entry.watched = false;
            entry.watchFailed = true;
            try { watcher.close(); } catch { /* gone already */ }
            syncTailCadence();
          });
        }
      } catch (error) {
        entry.watcher = null;
        entry.watched = false;
        if (error && error.code === 'ENOENT') entry.watchRetry = true;
        else entry.watchFailed = true;
      }
    };
    /** A tail for each target that has none, within the cap. Returns the new ones. */
    const openTails = targets => {
      const fresh = [];
      if (!deps.createTail) return fresh;
      for (const target of targets) {
        if (tails.has(target.key) || tails.size >= MAX_TAILS) continue;
        // Real transcripts hold large request lines: 256 KB reached back only a few calls.
        try {
          const tail = deps.createTail(target.transcript, { session: target.session, cwd: target.cwd, lookback: TAIL_LOOKBACK });
          const entry = { key: target.key, file: target.transcript, tail, watcher: null, debounce: null, watched: false, watchRetry: false, watchFailed: false, lastPollAt: 0 };
          tails.set(target.key, entry);
          attachWatch(entry);
          fresh.push(entry);
        } catch (error) { log('warn', 'a transcript tail cannot start: ' + className(error)); }
      }
      return fresh;
    };
    const drain = (tail, entry) => {
      let payloads = [];
      try { payloads = tail.poll() || []; } catch (error) { log('warn', 'a transcript poll failed: ' + className(error)); }
      if (entry) entry.lastPollAt = Date.now();
      for (const payload of payloads) {
        try { core.ingest(payload, { source: 'transcript', t: Date.now() }); } catch (error) { log('warn', 'a transcript payload failed: ' + className(error)); }
      }
    };
    const pollTails = () => {
      if (closing) return;
      const targets = reconcileTails();
      // A tail opened here (a session discovery found while a scope is shown) gives its replay on
      // this first poll, and the replay goes out as live records. Accepted: a session that just
      // started has little history, and the snapshots already made cannot hold it.
      openTails(targets);
      const now = Date.now();
      for (const entry of [...tails.values()]) {
        if (entry.watchRetry && !entry.watched && !entry.watchFailed) {
          try { if (fs.statSync(entry.file, { throwIfNoEntry: false })?.isFile()) attachWatch(entry); } catch { /* stay on poll */ }
        }
        if (entry.watched && !explicitTailMs && tailTimerMs < fallbackTailMs && now - entry.lastPollAt < fallbackTailMs - 50) continue;
        drain(entry.tail, entry);
      }
      syncTailCadence();
      core.setInfo({ tails: tails.size });
    };
    /* Just before a snapshot: new tails are opened and polled once, so the recent calls their first
       poll replays are inside the snapshot instead of following it as motion. Tails that exist are
       left to their timer. */
    core.onBeforeSnapshot = () => {
      if (closing) return;
      for (const entry of openTails(targetsNow())) drain(entry.tail, entry);
      syncTailCadence();
      core.setInfo({ tails: tails.size });
    };
    const closeTails = () => {
      const entries = [...tails.values()];
      tails.clear();
      for (const entry of entries) closeEntry(entry);
      core.setInfo({ tails: 0 });
    };
    const syncTimers = () => {
      const need = !closing && core.needsDiscovery();
      if (need && !discoveryTimer) {
        discoveryTimer = setInterval(discoverOnce, timings.discoveryMs); discoveryTimer.unref();
        syncTailCadence();
      } else if (!need && discoveryTimer) {
        watchingGeneration++;
        clearInterval(discoveryTimer); clearInterval(tailTimer); discoveryTimer = tailTimer = null; tailTimerMs = 0;
        closeTails();
      }
    };
    /** The first window to ask for a scope gets the live sessions in its snapshot, not 3 s later. */
    const beforeScope = scope => { if (scope != null && !core.needsDiscovery()) discoverOnce(); };

    /* ---------- requests ---------- */

    const notFound = res => {
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(NOT_FOUND), Connection: 'close' });
      res.end(NOT_FOUND);
    };
    /** A JSON answer. With `nonce`, it carries the hub's proof, so the window can tell its hub from a stranger. */
    const json = (res, status, value, nonce) => {
      const text = JSON.stringify(value);
      const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(text) };
      if (nonce) headers[PROOF_HEADER] = contract.hubProof(hub.control, nonce);
      res.writeHead(status, headers);
      res.end(text);
    };
    /** Read a body up to `max` bytes. `done(buffer)`, or `done(null)` when it was larger.
        A body that stops arriving is dropped after `bodyMs`: the socket is destroyed and the chunks let go. */
    const readBody = (req, max, done) => {
      let chunks = [];
      let size = 0, over = false;
      const timer = setTimeout(() => {
        if (over) return;
        over = true; chunks = [];
        log('warn', 'a request body stopped arriving after ' + size + ' bytes; dropped');
        req.socket.destroy();
      }, timings.bodyMs);
      timer.unref();
      req.on('data', chunk => {
        if (over) return;
        size += chunk.length;
        if (size > max) { over = true; clearTimeout(timer); chunks = []; req.pause(); done(null, size); return; }
        chunks.push(chunk);
      });
      req.on('end', () => { clearTimeout(timer); if (!over) { over = true; const body = Buffer.concat(chunks, size); chunks = []; done(body, size); } });
      req.on('error', () => { clearTimeout(timer); chunks = []; over = true; });
      req.on('close', () => { clearTimeout(timer); if (!over) { over = true; chunks = []; } });
    };
    const parse = buffer => { try { return JSON.parse(buffer.toString('utf8')); } catch { return undefined; } };

    const ingest = (req, res, agent) => {
      readBody(req, limits.body, (buffer, size) => {
        if (!buffer) {
          core.countBody('tooLarge');
          log('warn', 'a hook body over the limit was dropped: ' + size + '+ bytes');
          res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 2, Connection: 'close' });
          res.end('{}', () => { req.socket.end(); const t = setTimeout(() => req.socket.destroy(), 1000); t.unref(); });
          return;
        }
        // Answer first: the agent waits for this answer and nothing below concerns it.
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 2 });
        res.end('{}');
        setImmediate(() => {
          let payload, event = '?';
          try {
            payload = parse(buffer);
            if (payload === undefined) { core.countBody('rejected'); log('warn', 'a hook body is not JSON: ' + size + ' bytes'); return; }
            if (payload && typeof payload.hook_event_name === 'string' && /^[A-Za-z]{1,40}$/.test(payload.hook_event_name)) event = payload.hook_event_name;
            if (agent === 'codex') codexHook(Date.now());
            core.ingest(payload, { route: agent, source: 'hook', t: Date.now() });
          } catch (error) {
            log('warn', 'a hook payload failed: event ' + event + ', ' + size + ' bytes, ' + className(error));
          } finally { payload = null; buffer = null; }
        });
      });
    };

    const attach = (req, res, nonce) => {
      readBody(req, CONTROL_BODY, buffer => {
        const body = buffer && parse(buffer);
        if (!body || typeof body !== 'object' || !body.window || typeof body.window !== 'object') { json(res, 400, {}); return; }
        if (closing || res.destroyed || res.closed) { if (!res.destroyed && !res.closed) notFound(res); return; }
        const win = body.window;
        const scope = body.scope === undefined ? null : body.scope;
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.flushHeaders();
        req.socket.setNoDelay(true);
        req.socket.setTimeout(0);
        // The proof answers this request's nonce: only a holder of the control token can make it.
        res.write(JSON.stringify({ type: 'hello', v: 1, epoch, pid: process.pid, build, proof: contract.hubProof(hub.control, nonce) }) + '\n');
        const id = contract.safeId(win.id) || 'w-' + crypto.randomBytes(4).toString('hex');
        const old = conns.get(id);
        const conn = { id, res, pending: [], progressAt: Date.now(), actions: win.actions === true };
        conns.set(id, conn);
        if (old) old.res.end();                       // the same window again: the old line is done
        beforeScope(scope);
        const got = core.attach({ id, app: win.app, name: win.name, pid: win.pid, folders: win.folders, scope });
        if (got === null) { conns.delete(id); res.end(JSON.stringify({ type: 'bye', why: 'too-many-windows' }) + '\n'); return; }
        syncTimers();
        const gone = () => {
          for (const action of actions.values()) {
            if (action.origin === conn || action.claimed === conn) action.finish(action.claimed ? 'failed' : undefined);
            else if (action.peers.delete(conn) && !action.peers.size) action.finish();
          }
          if (conns.get(id) !== conn) return;
          conns.delete(id);
          core.detach(id);
          syncTimers();
        };
        res.on('close', gone);
        if (res.destroyed || res.closed) gone();
      });
    };
    const control = (req, res, nonce, fn) => {
      readBody(req, CONTROL_BODY, buffer => {
        const body = buffer && parse(buffer);
        if (!body || typeof body !== 'object') { json(res, 400, {}, nonce); return; }
        let answer;
        try { answer = fn(body); } catch (error) { log('warn', 'a control request failed: ' + className(error)); answer = {}; }
        json(res, 200, answer, nonce);
      });
    };

    const relay = (req, res, nonce, pathname) => {
      readBody(req, CONTROL_BODY, buffer => {
        if (!buffer || pathname !== contract.actionPath(buffer)) return notFound(res);
        const body = parse(buffer);
        const conn = conns.get(contract.safeId(body?.window));
        if (!conn?.actions || closing) return json(res, 200, {}, nonce);
        if (typeof body.id === 'string') {
          const pending = actions.get(body.id);
          if (!pending?.peers.has(conn)) return json(res, 200, {}, nonce);
          if (body.claim === true) {
            const granted = !pending.claimed;
            if (granted) pending.claimed = conn;
            return json(res, 200, { granted }, nonce);
          }
          pending.peers.delete(conn);
          if (pending.claimed === conn) {
            const expected = pending.action === 'workspace' ? ['workspace'] : pending.action === 'focus' ? ['terminal', 'panel', 'workspace'] : ['opened', 'revealed'];
            pending.finish(expected.includes(body.result) ? body.result : 'failed');
          } else if (!pending.peers.size) pending.finish();
          return json(res, 200, {}, nonce);
        }

        const { action, target } = body;
        if (!target || typeof target.id !== 'string' || target.id.length > 1200 ||
            (target.member !== undefined && (typeof target.member !== 'string' || target.member.length > LIMITS.path))) {
          return json(res, 400, {}, nonce);
        }
        if (actions.size >= 32) return json(res, 200, { result: 'failed' }, nonce);
        const peers = core.actionWindows(conn.id, action, target).map(id => conns.get(id)).filter(peer => peer?.actions && !peer.res.destroyed);
        if (!peers.length) return json(res, 200, {}, nonce);
        // The first workspace holding a file is the most specific. A session's terminals are tested in parallel.
        if (action !== 'focus') peers.length = 1;
        const id = contract.newNonce();
        const pending = { origin: conn, action, peers: new Set(peers), claimed: null, finish };
        const timer = setTimeout(() => finish(pending.claimed ? 'failed' : undefined), contract.ACTION_WAIT_MS);
        timer.unref();
        actions.set(id, pending);
        res.on('close', () => finish());
        function finish(result) {
          if (!actions.delete(id)) return;
          clearTimeout(timer);
          if (!res.destroyed) json(res, 200, { result }, nonce);
        }
        const node = { class: action === 'open' ? 'resource' : 'agent', id: target.id };
        for (const peer of peers) core.onSend(peer.id, { type: 'action', id, action, target: node, member: target.member });
      });
    };

    const ingestPrefix = '/' + contract.MARK + '/h/';
    const localRequest = req => req.headers.origin === undefined && req.headers['sec-fetch-site'] === undefined &&
      req.headers.host === HOST + ':' + port;
    // Older windows send a signed request directly. New windows (like the collector)
    // wait for proof on this very socket before writing any workspace data.
    const handleRequest = (req, res, expect = false) => {
      try {
        // These checks come first, and every refusal is the same 404: a wrong token reads as a wrong path.
        if (!localRequest(req)) return notFound(res);
        const url = req.url || '';
        if (!expect && url.startsWith(ingestPrefix)) {
          const m = /^([A-Za-z0-9_-]+)\/([a-z]+)$/.exec(url.slice(ingestPrefix.length));
          if (req.method !== 'POST' || !m || !contract.AGENTS.includes(m[2]) || !contract.sameText(m[1], hub.ingest)) return notFound(res);
          return ingest(req, res, m[2]);
        }
        // A control request is signed for its method and path with a fresh nonce; the token itself never travels.
        const pathname = pathOf(url);
        const nonce = pathname.startsWith('/v1/') ? contract.checkRequest(hub.control, req.method, pathname, req.headers.authorization) : null;
        if (!nonce || !firstUse(nonce, Date.now())) return notFound(res);
        const action = /^\/v1\/action\/[0-9a-f]{64}$/.test(pathname);
        if (expect) {
          if (req.method !== 'POST' || pathname !== url) return notFound(res);
          const collector = /^\/v1\/collect\/([a-z]+)$/.exec(pathname);
          if (collector ? !contract.AGENTS.includes(collector[1]) :
            !action && !['/v1/attach', '/v1/update', '/v1/resolve'].includes(pathname)) return notFound(res);
          res.writeEarlyHints({ link: '</v1/status>; rel="related"', [PROOF_HEADER]: contract.hubProof(hub.control, nonce) });
          res.writeContinue();
          if (collector) return ingest(req, res, collector[1]);
        }
        if (req.method === 'POST' && action) return relay(req, res, nonce, pathname);
        if (req.method === 'POST' && pathname === '/v1/attach') return attach(req, res, nonce);
        if (req.method === 'POST' && pathname === '/v1/update') {
          return control(req, res, nonce, body => {
            const change = {};
            for (const k of ['folders', 'scope', 'snapshot']) if (body[k] !== undefined) change[k] = body[k];
            if (change.scope !== undefined) beforeScope(change.scope);
            core.update(body.window, change);
            syncTimers();
            return {};
          });
        }
        if (req.method === 'POST' && pathname === '/v1/resolve') return control(req, res, nonce, body => core.resolve(body.target, body.window));
        // A window with a newer build: this hub closes, after its answer has gone, and that window starts the hub.
        if (req.method === 'POST' && pathname === '/v1/handover') {
          return control(req, res, nonce, body => {
            if (closing || handingOver || !api || !contract.newerBuild(body.build, build)) return { ok: false };
            handingOver = true;
            log('info', 'a window with build ' + body.build + ' takes over the hub from build ' + build);
            let startedClose = false;
            const doClose = () => {
              if (startedClose) return;
              startedClose = true;
              byeWhy = 'handover';
              api.close().then(() => { if (typeof options.onHandover === 'function') options.onHandover(); });
            };
            res.once('finish', doClose);
            res.once('close', doClose);
            return { ok: true };
          });
        }
        if (req.method === 'GET' && pathname === '/v1/status') return json(res, 200, core.status(), nonce);
        return notFound(res);
      } catch (error) {
        log('error', 'a request failed: ' + className(error));
        try { notFound(res); } catch { /* the socket is gone */ }
      }
    };
    const server = http.createServer({ connectionsCheckingInterval: timings.checkMs }, handleRequest);
    // requestTimeout covers the arrival of a request, not the life of its response: an attach line
    // stays open for as long as its window does (a test holds one open past these times).
    server.headersTimeout = timings.headersMs;
    server.requestTimeout = timings.requestMs;
    server.keepAliveTimeout = timings.keepAliveMs;
    server.maxConnections = MAX_CONNECTIONS;
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
    // A broken or timed-out request gets no page at all (not Node's own 400 or 408): the socket goes.
    server.on('clientError', (error, socket) => { socket.destroy(); });
    // An `Expect:` header Node does not know would get its own 417 page; it gets the same 404 as the rest.
    server.on('checkExpectation', (req, res) => notFound(res));
    server.on('checkContinue', (req, res) => handleRequest(req, res, true));

    let port = hub.port;
    let listening = false;
    server.once('error', error => { if (!listening) reject(error); });
    server.listen({ port, host: HOST, exclusive: true }, () => {
      listening = true;
      const address = server.address();
      if (!address || typeof address !== 'object' || address.address !== HOST) {
        server.close();
        reject(Object.assign(new Error('the hub is not bound to ' + HOST), { code: 'ENOTLOOPBACK' }));
        return;
      }
      port = address.port;
      server.on('error', error => log('error', 'the listener failed: ' + className(error)));
      log('info', 'the hub listens on port ' + port + (off.length ? '; off: ' + off.join(', ') : ''));
      let closed = null;
      resolve(api = {
        port, core, epoch, build, address: { address: address.address, family: address.family, port: address.port },
        settings: { headersTimeout: server.headersTimeout, requestTimeout: server.requestTimeout, keepAliveTimeout: server.keepAliveTimeout, maxConnections: server.maxConnections },
        /** Stop timers and tails, say bye on every window's line, and free the port. */
        close() {
          if (closed) return closed;
          closing = true;
          if (discoveryTimer) { clearInterval(discoveryTimer); discoveryTimer = null; }
          if (tailTimer) { clearInterval(tailTimer); tailTimer = null; tailTimerMs = 0; }
          if (wsCancel) { wsCancel(); wsCancel = null; }
          if (stuckTimer) { clearInterval(stuckTimer); stuckTimer = null; }
          closeTails();
          for (const action of actions.values()) action.finish(action.claimed ? 'failed' : undefined);
          closed = new Promise(done => {
            server.close(() => done());
            for (const conn of [...conns.values()]) {
              conns.delete(conn.id);
              try {
                const rest = conn.pending.map(m => JSON.stringify(m) + '\n').join('');
                conn.res.end(rest + JSON.stringify(byeWhy ? { type: 'bye', why: byeWhy } : { type: 'bye' }) + '\n');
              } catch { /* gone already */ }
            }
            for (const socket of sockets) socket.end();
            const t = setTimeout(() => { for (const socket of sockets) socket.destroy(); }, 300);
            t.unref();
          });
          return closed;
        }
      });
    });
  });
}

/* ---------- the worker entry ---------- */

function runWorker(workerThreads) {
  const { parentPort, workerData } = workerThreads;
  const post = message => { try { parentPort.postMessage(message); } catch { /* the parent is gone */ } };
  let hub = null, closing = false;
  const finish = () => { post({ type: 'closed' }); parentPort.close(); };
  parentPort.on('message', message => {
    if (!message || message.type !== 'close' || closing) return;
    closing = true;
    if (hub) hub.close().then(finish, finish);         // else the start below sees `closing`
  });
  startHub({
    home: workerData.home, hub: workerData.hub, role: 'worker', timings: workerData.timings, limits: workerData.limits,
    userHome: workerData.userHome, env: workerData.env, lingerMs: workerData.lingerMs, build: workerData.build,
    log: (level, message) => post({ type: 'log', level, message }),
    onHandover: () => { closing = true; finish(); }          // the hub closed for a newer window's: this worker ends
  }).then(started => {
    hub = started;
    if (closing) { hub.close().then(finish, finish); return; }
    post({ type: 'listening', port: started.port });
  }, error => {
    // The code and the class only: an error's message can hold a path.
    const code = error && typeof error.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : 'ERROR';
    post({ type: 'error', code, message: className(error) });
    if (closing) finish(); else parentPort.close();
  });
}

const workerThreads = require('node:worker_threads');
if (!workerThreads.isMainThread && workerThreads.workerData && workerThreads.workerData.wyardenHub) runWorker(workerThreads);

module.exports = { startHub, judgeBacklog, TIMINGS, STUCK_BYTES, MAX_BACKLOG_BYTES };
