// @ts-check
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const C = require('./contract.js');
const collectors = require('./collectors.js');
const { createHubCore, MAX_TAILS } = require('./hub-core.js');

const { LIMITS } = C;
const HOST = '127.0.0.1', MAX_CONNECTIONS = 256, PROOF_HEADER = 'x-wyarden-proof', CONTROL_BODY = 1024 * 1024;
const STUCK_BYTES = 4 * 1024 * 1024, MAX_BACKLOG_BYTES = 32 * 1024 * 1024, WRITE_PIECE = 256 * 1024;
const TAIL_LOOKBACK = 2 * 1024 * 1024, TAIL_FALLBACK_MS = 2000, WATCH_DEBOUNCE_MS = 25, FACTS_WATCH_MS = 1000, NONCE_MS = 30_000;
const NOT_FOUND = 'Not found\n';
const TIMINGS = { discoveryMs: 3000, tailMs: 250, workspacesMs: 250, codexQuietMs: 30000, headersMs: 5000, requestMs: 10000, bodyMs: 10000, keepAliveMs: 5000, checkMs: 1000, stuckMs: 5000 };
const className = e => e?.constructor?.name || typeof e;
const pathOf = url => { const i = url.indexOf('?'); return i < 0 ? url : url.slice(0, i); };

function loadDeps(given) {
  const deps = { ...given }, off = [];
  for (const [name, file, exp] of [['createNormaliser', './normalise.js', 'createNormaliser'],
    ['claudeConfigDirs', './discover.js', 'claudeConfigDirs'], ['liveClaudeSessions', './discover.js', 'liveClaudeSessions'],
    ['createTail', './transcript.js', 'createTail']]) {
    if (typeof deps[name] === 'function') continue;
    if (deps[name] === null) { off.push(name); continue; }
    try { const fn = require(file)[exp]; if (typeof fn !== 'function') throw new TypeError(); deps[name] = fn; }
    catch { deps[name] = null; off.push(name); }
  }
  return { deps, off };
}

const judgeBacklog = (waiting, quietMs, limits, timings) =>
  (waiting > limits.maxBacklogBytes ? 'ceiling' : waiting <= limits.stuckBytes ? 'ok' : quietMs >= timings.stuckMs ? 'stuck' : 'waiting');

function startHub(options = {}) {
  return new Promise((resolve, reject) => {
    let hub;
    try { hub = options.hub || C.readHubFile(options.home) || C.ensureHubFile(options.home); } catch (e) { return reject(e); }
    const log = typeof options.log === 'function' ? (l, m) => { try { options.log(l, m); } catch {} } : () => {};
    const timings = { ...TIMINGS, ...options.timings };
    const explicitTailMs = Number.isFinite(options.timings?.tailMs);
    const fallbackTailMs = explicitTailMs ? timings.tailMs : Math.max(timings.tailMs, TAIL_FALLBACK_MS);
    const limits = { body: LIMITS.body, stuckBytes: STUCK_BYTES, maxBacklogBytes: MAX_BACKLOG_BYTES, ...options.limits };
    const userHome = typeof options.userHome === 'string' ? options.userHome : os.homedir();
    const env = options.env && typeof options.env === 'object' ? options.env : process.env;
    const { deps, off } = loadDeps(options.deps);
    const watchFn = deps.watch === null ? null : typeof deps.watch === 'function' ? deps.watch : fs.watch;
    if (deps.claudeConfigDirs === null || deps.liveClaudeSessions === null) {
      for (const k of ['claudeConfigDirs', 'liveClaudeSessions']) if (!off.includes(k)) off.push(k);
    }
    const discoveryOn = !!(deps.claudeConfigDirs && deps.liveClaudeSessions);
    const optDep = (name, load) => {
      if (options.deps) return options.deps[name];
      try { return load(); } catch { off.push(name); return undefined; }
    };
    const heldSessions = optDep('heldSessions', () => require('./procs.js').heldSessions);
    const geminiSessions = optDep('geminiSessions', () => require('./providers/gemini.js').liveGeminiSessions);
    const factReaders = optDep('factReaders', () => {
      const facts = require('./session-facts.js');
      return { readFacts: facts.readFacts, readInstructions: facts.readInstructions, recordOf: require('./thinking-records.js').recordOf };
    });
    const schedule = (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); };

    let normaliser = null;
    if (deps.createNormaliser) {
      try { normaliser = deps.createNormaliser({ rootInfo: C.rootInfo, adapters: Array.isArray(options.providerAdapters) ? options.providerAdapters : collectors.adapters({ live: true }) }); }
      catch (e) { log('error', 'the normaliser cannot start: ' + className(e)); }
    }
    if (!normaliser && !off.includes('createNormaliser')) off.push('createNormaliser');
    const epoch = crypto.randomBytes(4).toString('hex'), build = typeof options.build === 'string' ? options.build : C.BUILD;
    const core = createHubCore({ normaliser: normaliser || undefined, now: Date.now, schedule, log, epoch, rootInfo: C.rootInfo,
      lingerMs: options.lingerMs, silentMs: options.silentMs, goneAfter: options.goneAfter });
    core.setInfo({ role: options.role === 'worker' ? 'worker' : 'thread', off, build });

    const seen = new Map(), conns = new Map(), actions = new Map(), sockets = new Set(), tails = new Map();
    const firstUse = (nonce, t) => {
      if (!C.nonceFresh(nonce, t, NONCE_MS) || seen.has(nonce)) return false;
      for (const [n, at] of seen) { if (Math.abs(t - at) <= 2 * NONCE_MS) break; seen.delete(n); }
      while (seen.size >= 10000) seen.delete(seen.keys().next().value);
      seen.set(nonce, t); return true;
    };
    let flushQueued = false, closing = false, handingOver = false, discoveryTimer = null, tailTimer = null, tailTimerMs = 0;
    let api = null, byeWhy, wsCancel = null, lastWsFlush = 0, stuckTimer = null;

    /* ---------- batched window messages ---------- */

    const dropWindow = (conn, why) => { log('warn', `a window ${why}; its connection is closed`); conn.pending = []; conn.res.destroy(); };
    const checkBacklogs = () => {
      const t = Date.now();
      let backlog = false;
      for (const conn of conns.values()) {
        if (conn.res.destroyed) continue;
        const v = judgeBacklog(conn.res.writableLength, t - conn.progressAt, limits, timings);
        if (v === 'ceiling') dropWindow(conn, 'has too much waiting');
        else if (v === 'stuck') dropWindow(conn, 'stopped reading');
        else if (v === 'waiting') backlog = true;
      }
      if (backlog && !stuckTimer) { stuckTimer = setInterval(checkBacklogs, Math.max(20, Math.min(1000, Math.floor(timings.stuckMs / 4)))); stuckTimer.unref(); }
      else if (!backlog && stuckTimer) { clearInterval(stuckTimer); stuckTimer = null; }
    };
    const flushAll = () => {
      flushQueued = false;
      for (const conn of conns.values()) {
        if (!conn.pending.length || conn.res.destroyed) continue;
        const bytes = Buffer.from(conn.pending.map(m => JSON.stringify(m) + '\n').join(''), 'utf8');
        conn.pending = [];
        if (conn.res.writableLength === 0) conn.progressAt = Date.now();
        const done = () => { conn.progressAt = Date.now(); };
        for (let at = 0; at < bytes.length; at += WRITE_PIECE) conn.res.write(bytes.subarray(at, at + WRITE_PIECE), done);
      }
      checkBacklogs();
    };
    core.onSend = (id, msg) => {
      const conn = conns.get(id);
      if (!conn) return;
      if (msg.type === 'records') {
        if (msg.records[0]?.ctl === 'snapshot') conn.pending = conn.pending.filter(m => m.type !== 'records');
        const last = conn.pending[conn.pending.length - 1];
        if (last?.type === 'records' && last.scope === msg.scope) for (const r of msg.records) last.records.push(r);
        else conn.pending.push({ type: 'records', scope: msg.scope, records: msg.records.slice() });
      } else if (msg.type === 'workspaces') {
        conn.pending = conn.pending.filter(m => m.type !== 'workspaces');
        conn.pending.push(msg);
      } else conn.pending.push(msg);
      if (!flushQueued) { flushQueued = true; setImmediate(flushAll); }
    };
    core.onWorkspacesPending = () => {
      if (wsCancel || closing) return;
      wsCancel = schedule(() => { wsCancel = null; lastWsFlush = Date.now(); try { core.flushWorkspaces(); } catch (e) { log('warn', 'workspaces failed: ' + className(e)); } },
        Math.max(0, lastWsFlush + timings.workspacesMs - Date.now()));
    };

    /* ---------- discovery, facts & transcript tails ---------- */

    let codexLookup, watchingGeneration = 0;
    const codexEveryMs = Number.isFinite(timings.codexMs) ? timings.codexMs : Math.max(timings.discoveryMs, 3000);
    const codexQuietMs = Math.max(codexEveryMs, Number.isFinite(timings.codexQuietMs) ? timings.codexQuietMs : 0);
    let nextCodexLookup = 0, codexWaitMs = codexEveryMs, codexWake = 0, codexIndexSeen, codexHookAt = -Infinity;
    const codexAwake = () => { codexWake++; codexWaitMs = codexEveryMs; nextCodexLookup = 0; };
    const codexHook = now => { if (now - codexHookAt >= codexQuietMs) { codexHookAt = now; codexWake++; nextCodexLookup = 0; } };
    const attachRoots = list => {
      for (const x of Array.isArray(list) ? list : []) if (typeof x?.cwd === 'string' && !x.root) try { x.root = C.rootInfo(x.cwd); } catch {}
      return list;
    };

    const discoverOnce = () => {
      if (closing) return;
      const t = Date.now();
      if (discoveryOn) {
        try { core.setLiveSessions(attachRoots(deps.liveClaudeSessions(deps.claudeConfigDirs({ home: userHome, env }), {})), t, 'claude'); }
        catch (e) { log('warn', 'discovery failed: ' + className(e)); }
      }
      let held;
      if (typeof heldSessions === 'function') {
        try {
          held = heldSessions(undefined, { later: true, home: userHome });
          if (Array.isArray(held)) for (const p of ['grok', 'antigravity']) core.setLiveSessions(attachRoots(held.filter(x => x?.agent === p)), t, p);
        } catch (e) { log('warn', 'the process list failed: ' + className(e)); }
      }
      if (typeof geminiSessions === 'function') {
        try { core.setLiveSessions(attachRoots(geminiSessions({ home: userHome, env, now: t })), t, 'gemini'); }
        catch (e) { log('warn', 'Gemini CLI discovery failed: ' + className(e)); }
      }
      if (!Array.isArray(options.providerAdapters) && !codexLookup) {
        const codexDirs = collectors.dirsFor('codex', { home: userHome, env });
        let titles = new Map();
        try { titles = collectors.providers.codex.codexTitles(codexDirs); if (core.needsDiscovery()) core.setTitles('codex', titles, t); }
        catch (e) { log('warn', 'codex titles failed: ' + className(e)); }
        const indexReads = collectors.providers.codex.codexIndexReads?.() || 0;
        if (codexIndexSeen !== undefined && indexReads !== codexIndexSeen) codexAwake();
        codexIndexSeen = indexReads;
        const local = /** @type {Array<{ session: string, cwd?: string, title?: string, root?: any }> | null} */ (collectors.providers.codex.heldCodexSessions(held, codexDirs[0]));
        const enrichCodex = list => { attachRoots(list); for (const x of list || []) if (x.title === undefined) x.title = titles.get(x.session); };
        if (Array.isArray(local) && local.length) codexAwake();
        if (t >= nextCodexLookup) {
          const executable = codexDirs.length > 0 && collectors.executable('codex', env), gen = watchingGeneration, wake = codexWake;
          nextCodexLookup = t + codexWaitMs;
          const shared = executable ? collectors.providers.codex.liveCodexSessions(/** @type {any} */ ({ executable, env, retainOnFailure: true })) : Promise.resolve(null);
          codexLookup = shared.catch(() => null).then(list => {
            if (wake === codexWake) { codexWaitMs = Array.isArray(list) ? codexEveryMs : Math.min(codexQuietMs, codexWaitMs * 2); nextCodexLookup = t + codexWaitMs; }
            if (closing || gen !== watchingGeneration || !core.needsDiscovery()) return;
            enrichCodex([...(list || []), ...(local || [])]);
            core.setLiveSessions(list, Date.now(), 'codex', local);
          }).catch(e => log('warn', 'Codex discovery failed: ' + className(e))).finally(() => { codexLookup = null; });
        } else if (Array.isArray(local) && core.needsDiscovery()) {
          enrichCodex(local); core.setLiveSessions(null, t, 'codex', local);
        }
      }
      try { core.sweep(t); } catch (e) { log('warn', 'the silence rule failed: ' + className(e)); }
      if (core.needsDiscovery()) {
        for (const entry of openTails(reconcileTails())) drain(entry.tail, entry);
        syncTailCadence(); core.setInfo({ tails: tails.size });
      }
      triggerFacts(t, true);
    };

    const FACTS_EVERY_MS = 10000, RECORD_AGAIN_MS = 60000, records = new Map();
    let factsRunning = false, nextFacts = 0, lastWatchFactsAt = -Infinity;
    const readFactsOnce = async () => {
      const targets = core.factTargets(), live = new Set(targets.map(x => x.key));
      for (const k of [...records.keys()]) if (!live.has(k)) records.delete(k);
      if (!targets.length) { nextFacts = 0; lastWatchFactsAt = -Infinity; }
      for (const x of targets) {
        if (closing) return;
        let r = records.get(x.key);
        if (x.transcript) { if (!r || r.file !== x.transcript) records.set(x.key, r = { file: x.transcript, at: Date.now(), stamp: '' }); }
        else if (!r || (!r.file && Date.now() - r.at >= RECORD_AGAIN_MS)) {
          const found = await factReaders.recordOf(x.agent, x.session);
          records.set(x.key, r = { file: found?.file, at: Date.now(), stamp: '' });
        }
        if (!r.file) continue;
        let stamp;
        try { const st = await fs.promises.stat(r.file); stamp = `${st.size}:${st.mtimeMs}`; } catch { r.file = null; continue; }
        if (stamp === r.stamp) continue;
        r.stamp = stamp;
        core.setFacts(x.key, await factReaders.readFacts(r.file, x.agent), Date.now());
        if (typeof factReaders.readInstructions !== 'function' || closing) continue;
        const loaded = await factReaders.readInstructions(r.file, x.agent, r.loaded ||= {});
        if (!core.setInstructions(x.key, loaded, Date.now())) r.loaded = null;
      }
    };
    const triggerFacts = (t, periodic) => {
      if (closing || !factReaders || factsRunning) return;
      if (periodic ? t < nextFacts : t - lastWatchFactsAt < FACTS_WATCH_MS) return;
      if (!periodic) lastWatchFactsAt = t;
      nextFacts = t + FACTS_EVERY_MS; factsRunning = true;
      readFactsOnce().catch(() => {}).finally(() => { factsRunning = false; });
    };

    const targetsNow = () => { try { return core.tailTargets(); } catch (e) { log('warn', 'tail targets failed: ' + className(e)); return []; } };
    const desiredTailMs = () => (explicitTailMs || !tails.size || [...tails.values()].some(e => !e.watched) ? timings.tailMs : fallbackTailMs);
    const syncTailCadence = () => {
      if (closing || !discoveryTimer) return;
      const wantMs = desiredTailMs();
      if (tailTimer && tailTimerMs === wantMs) return;
      if (tailTimer) clearInterval(tailTimer);
      tailTimerMs = wantMs; tailTimer = setInterval(pollTails, wantMs); tailTimer.unref();
    };
    const closeEntry = e => {
      if (!e) return;
      if (e.debounce) { clearTimeout(e.debounce); e.debounce = null; }
      if (e.watcher) { const w = e.watcher; e.watcher = null; try { w.close(); } catch {} }
      e.watched = false;
      try { e.tail?.close(); } catch {}
    };
    const reconcileTails = () => {
      const targets = targetsNow(), byKey = new Map(targets.map(x => [x.key, x]));
      for (const [k, e] of [...tails]) if (byKey.get(k)?.transcript !== e.file) { tails.delete(k); closeEntry(e); }
      return targets;
    };
    const attachWatch = e => {
      if (e.watched || e.watchFailed || !watchFn || !C.isLocalAbs(e.file)) return;
      try {
        const w = watchFn(e.file, () => {
          if (closing || tails.get(e.key) !== e) return;
          if (e.debounce) clearTimeout(e.debounce);
          e.debounce = setTimeout(() => { e.debounce = null; if (!closing && tails.get(e.key) === e) { drain(e.tail, e); triggerFacts(Date.now(), false); } }, WATCH_DEBOUNCE_MS);
          e.debounce.unref?.();
        });
        if (typeof w?.close !== 'function') { e.watchFailed = true; return; }
        e.watcher = w; e.watched = true; e.watchRetry = false; w.unref?.();
        w.on?.('error', () => {
          if (e.watcher !== w) return;
          if (e.debounce) { clearTimeout(e.debounce); e.debounce = null; }
          e.watcher = null; e.watched = false; e.watchFailed = true;
          try { w.close(); } catch {}
          syncTailCadence();
        });
      } catch (err) {
        e.watcher = null; e.watched = false;
        if (err?.code === 'ENOENT') e.watchRetry = true; else e.watchFailed = true;
      }
    };
    const openTails = targets => {
      const fresh = [];
      if (!deps.createTail) return fresh;
      for (const t of targets) {
        if (tails.has(t.key) || tails.size >= MAX_TAILS) continue;
        try {
          const entry = { key: t.key, file: t.transcript, tail: deps.createTail(t.transcript, { session: t.session, cwd: t.cwd, lookback: TAIL_LOOKBACK }),
            watcher: null, debounce: null, watched: false, watchRetry: false, watchFailed: false, lastPollAt: 0 };
          tails.set(t.key, entry); attachWatch(entry); fresh.push(entry);
        } catch (e) { log('warn', 'a transcript tail cannot start: ' + className(e)); }
      }
      return fresh;
    };
    const drain = (tail, entry) => {
      let payloads = [];
      try { payloads = tail.poll() || []; } catch (e) { log('warn', 'a transcript poll failed: ' + className(e)); }
      if (entry) entry.lastPollAt = Date.now();
      for (const p of payloads) try { core.ingest(p, { source: 'transcript', t: Date.now() }); } catch (e) { log('warn', 'a transcript payload failed: ' + className(e)); }
    };
    const pollTails = () => {
      if (closing) return;
      openTails(reconcileTails());
      const now = Date.now();
      for (const e of [...tails.values()]) {
        if (e.watchRetry && !e.watched && !e.watchFailed) try { if (fs.statSync(e.file, { throwIfNoEntry: false })?.isFile()) attachWatch(e); } catch {}
        if (e.watched && !explicitTailMs && tailTimerMs < fallbackTailMs && now - e.lastPollAt < fallbackTailMs - 50) continue;
        drain(e.tail, e);
      }
      syncTailCadence(); core.setInfo({ tails: tails.size });
    };
    core.onBeforeSnapshot = () => {
      if (closing) return;
      for (const e of openTails(targetsNow())) drain(e.tail, e);
      syncTailCadence(); core.setInfo({ tails: tails.size });
    };
    const closeTails = () => { const all = [...tails.values()]; tails.clear(); for (const e of all) closeEntry(e); core.setInfo({ tails: 0 }); };
    const syncTimers = () => {
      const need = !closing && core.needsDiscovery();
      if (need && !discoveryTimer) { discoveryTimer = setInterval(discoverOnce, timings.discoveryMs); discoveryTimer.unref(); syncTailCadence(); }
      else if (!need && discoveryTimer) { watchingGeneration++; clearInterval(discoveryTimer); clearInterval(tailTimer); discoveryTimer = tailTimer = null; tailTimerMs = 0; closeTails(); }
    };
    const beforeScope = scope => { if (scope != null && !core.needsDiscovery()) discoverOnce(); };

    /* ---------- HTTP handlers ---------- */

    const notFound = res => {
      if (res.destroyed || res.closed || res.writableEnded) return;
      if (res.headersSent) return void res.destroy();
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(NOT_FOUND), Connection: 'close' });
      res.end(NOT_FOUND);
    };
    const json = (res, status, value, nonce) => {
      if (res.destroyed || res.closed || res.writableEnded) return;
      const text = JSON.stringify(value);
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(text),
        ...(nonce && { [PROOF_HEADER]: C.hubProof(hub.control, nonce) }) });
      res.end(text);
    };
    const readBody = (req, max, done) => {
      let chunks = [], size = 0, over = false;
      const timer = setTimeout(() => { if (!over) { over = true; chunks = []; log('warn', `a request body stopped arriving after ${size} bytes; dropped`); req.socket?.destroy(); } }, timings.bodyMs);
      timer.unref();
      req.on('data', c => {
        if (over) return;
        if ((size += c.length) > max) { over = true; clearTimeout(timer); chunks = []; req.pause(); done(null, size); return; }
        chunks.push(c);
      });
      req.on('end', () => { clearTimeout(timer); if (!over) { over = true; const b = Buffer.concat(chunks, size); chunks = []; done(b, size); } });
      req.on('error', () => { clearTimeout(timer); chunks = []; over = true; });
      req.on('close', () => { clearTimeout(timer); over = true; chunks = []; });
    };
    const parse = buf => { try { return JSON.parse(buf.toString('utf8')); } catch { return undefined; } };

    const ingest = (req, res, agent) => readBody(req, limits.body, (buf, size) => {
      if (!buf) {
        core.countBody('tooLarge'); log('warn', `a hook body over the limit was dropped: ${size}+ bytes`);
        if (!res.destroyed && !res.closed && !res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 2, Connection: 'close' });
          res.end('{}', () => { req.socket?.end(); setTimeout(() => req.socket?.destroy(), 1000).unref(); });
        }
        return;
      }
      if (!res.destroyed && !res.closed && !res.writableEnded) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 2 }); res.end('{}');
      }
      setImmediate(() => {
        let payload, ev = '?';
        try {
          payload = parse(buf);
          if (payload === undefined) { core.countBody('rejected'); log('warn', `a hook body is not JSON: ${size} bytes`); return; }
          if (typeof payload?.hook_event_name === 'string' && /^[A-Za-z]{1,40}$/.test(payload.hook_event_name)) ev = payload.hook_event_name;
          if (agent === 'codex') codexHook(Date.now());
          core.ingest(payload, { route: agent, source: 'hook', t: Date.now() });
        } catch (e) { log('warn', `a hook payload failed: event ${ev}, ${size} bytes, ${className(e)}`); }
        finally { payload = null; buf = null; }
      });
    });

    const attach = (req, res, nonce) => readBody(req, CONTROL_BODY, buf => {
      const body = buf && parse(buf);
      if (!body || typeof body !== 'object' || !body.window || typeof body.window !== 'object') return json(res, 400, {});
      if (closing || res.destroyed || res.closed) return void (!res.destroyed && !res.closed && notFound(res));
      const win = body.window, scope = body.scope === undefined ? null : body.scope;
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.flushHeaders(); req.socket?.setNoDelay(true); req.socket?.setTimeout(0);
      res.write(JSON.stringify({ type: 'hello', v: 1, epoch, pid: process.pid, build, proof: C.hubProof(hub.control, nonce) }) + '\n');
      const id = C.safeId(win.id) || 'w-' + crypto.randomBytes(4).toString('hex'), old = conns.get(id);
      const conn = { id, res, pending: [], progressAt: Date.now(), actions: win.actions === true };
      conns.set(id, conn); old?.res.end();
      beforeScope(scope);
      if (core.attach({ id, app: win.app, name: win.name, pid: win.pid, folders: win.folders, scope }) === null) {
        conns.delete(id); return void res.end(JSON.stringify({ type: 'bye', why: 'too-many-windows' }) + '\n');
      }
      syncTimers();
      const gone = () => {
        for (const a of actions.values()) {
          if (a.origin === conn || a.claimed === conn) a.finish(a.claimed ? 'failed' : undefined);
          else if (a.peers.delete(conn) && !a.peers.size) a.finish();
        }
        if (conns.get(id) !== conn) return;
        conns.delete(id); core.detach(id); syncTimers();
      };
      res.on('close', gone);
      if (res.destroyed || res.closed) gone();
    });

    const control = (req, res, nonce, fn) => readBody(req, CONTROL_BODY, buf => {
      const body = buf && parse(buf);
      if (!body || typeof body !== 'object') return json(res, 400, {}, nonce);
      let ans;
      try { ans = fn(body); } catch (e) { log('warn', 'a control request failed: ' + className(e)); ans = {}; }
      json(res, 200, ans, nonce);
    });

    const relay = (req, res, nonce, pathname) => readBody(req, CONTROL_BODY, buf => {
      if (!buf || pathname !== C.actionPath(buf)) return notFound(res);
      const body = parse(buf), conn = conns.get(C.safeId(body?.window));
      if (!conn?.actions || closing) return json(res, 200, {}, nonce);
      if (typeof body.id === 'string') {
        const pending = actions.get(body.id);
        if (!pending?.peers.has(conn)) return json(res, 200, {}, nonce);
        if (body.claim === true) { const granted = !pending.claimed; if (granted) pending.claimed = conn; return json(res, 200, { granted }, nonce); }
        pending.peers.delete(conn);
        if (pending.claimed === conn) {
          const ok = ['workspace', 'focusWindow'].includes(pending.action) ? ['workspace'] : pending.action === 'focus' ? ['terminal', 'panel', 'workspace'] : ['opened', 'revealed'];
          pending.finish(ok.includes(body.result) ? body.result : 'failed');
        } else if (!pending.peers.size) pending.finish();
        return json(res, 200, {}, nonce);
      }
      const { action, target } = body;
      if (!target || typeof target.id !== 'string' || target.id.length > 1200 || (target.member !== undefined && (typeof target.member !== 'string' || target.member.length > LIMITS.path))) {
        return json(res, 400, {}, nonce);
      }
      if (actions.size >= 32) return json(res, 200, { result: 'failed' }, nonce);
      const peers = core.actionWindows(conn.id, action, target).map(id => conns.get(id)).filter(p => p?.actions && !p.res.destroyed);
      if (!peers.length) return json(res, 200, {}, nonce);
      if (action !== 'focus') peers.length = 1;
      const id = C.newNonce(), finish = result => { if (actions.delete(id)) { clearTimeout(timer); if (!res.destroyed && !res.closed && !res.writableEnded) json(res, 200, { result }, nonce); } };
      const pending = { origin: conn, action, peers: new Set(peers), claimed: null, finish };
      const timer = setTimeout(() => finish(pending.claimed ? 'failed' : undefined), C.ACTION_WAIT_MS); timer.unref();
      actions.set(id, pending); res.on('close', () => finish());
      const node = { class: action === 'open' ? 'resource' : 'agent', id: target.id };
      for (const peer of peers) core.onSend(peer.id, { type: 'action', id, action, target: node, member: target.member });
    });

    const ingestPrefix = '/' + C.MARK + '/h/';
    const localRequest = req => req.headers.origin === undefined && req.headers['sec-fetch-site'] === undefined && req.headers.host === HOST + ':' + port;
    const handleRequest = (req, res, expect = false) => {
      try {
        if (!localRequest(req)) return notFound(res);
        const url = req.url || '';
        if (!expect && url.startsWith(ingestPrefix)) {
          const m = /^([A-Za-z0-9_-]+)\/([a-z]+)$/.exec(url.slice(ingestPrefix.length));
          return req.method === 'POST' && m && C.AGENTS.includes(m[2]) && C.sameText(m[1], hub.ingest) ? ingest(req, res, m[2]) : notFound(res);
        }
        const pathname = pathOf(url);
        const nonce = pathname.startsWith('/v1/') ? C.checkRequest(hub.control, req.method, pathname, req.headers.authorization) : null;
        if (!nonce || !firstUse(nonce, Date.now())) return notFound(res);
        const action = /^\/v1\/action\/[0-9a-f]{64}$/.test(pathname);
        if (expect) {
          if (req.method !== 'POST' || pathname !== url) return notFound(res);
          const col = /^\/v1\/collect\/([a-z]+)$/.exec(pathname);
          if (col ? !C.AGENTS.includes(col[1]) : !action && !['/v1/attach', '/v1/update', '/v1/resolve'].includes(pathname)) return notFound(res);
          res.writeEarlyHints({ link: '</v1/status>; rel="related"', [PROOF_HEADER]: C.hubProof(hub.control, nonce) });
          res.writeContinue();
          if (col) return ingest(req, res, col[1]);
        }
        if (req.method === 'POST' && action) return relay(req, res, nonce, pathname);
        if (req.method === 'POST' && pathname === '/v1/attach') return attach(req, res, nonce);
        if (req.method === 'POST' && pathname === '/v1/update') {
          return control(req, res, nonce, body => {
            const change = {};
            for (const k of ['folders', 'scope', 'snapshot']) if (body[k] !== undefined) change[k] = body[k];
            if (change.scope !== undefined) beforeScope(change.scope);
            core.update(body.window, change); syncTimers();
            return {};
          });
        }
        if (req.method === 'POST' && pathname === '/v1/resolve') return control(req, res, nonce, b => core.resolve(b.target, b.window));
        if (req.method === 'POST' && pathname === '/v1/handover') {
          return control(req, res, nonce, body => {
            if (closing || handingOver || !api || !C.newerBuild(body.build, build)) return { ok: false };
            handingOver = true; log('info', `a window with build ${body.build} takes over the hub from build ${build}`);
            let startedClose = false;
            const doClose = () => { if (!startedClose) { startedClose = true; byeWhy = 'handover'; api.close().then(() => options.onHandover?.()); } };
            res.once('finish', doClose); res.once('close', doClose);
            return { ok: true };
          });
        }
        if (req.method === 'GET' && pathname === '/v1/status') return json(res, 200, core.status(), nonce);
        return notFound(res);
      } catch (e) { log('error', 'a request failed: ' + className(e)); try { notFound(res); } catch {} }
    };
    const server = http.createServer({ connectionsCheckingInterval: timings.checkMs }, handleRequest);
    server.headersTimeout = timings.headersMs; server.requestTimeout = timings.requestMs;
    server.keepAliveTimeout = timings.keepAliveMs; server.maxConnections = MAX_CONNECTIONS;
    server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    server.on('clientError', (_e, s) => s.destroy());
    server.on('checkExpectation', (_req, res) => notFound(res));
    server.on('checkContinue', (req, res) => handleRequest(req, res, true));

    let port = hub.port, listening = false;
    server.once('error', e => { if (!listening) reject(e); });
    server.listen({ port, host: HOST, exclusive: true }, () => {
      listening = true;
      const addr = server.address();
      if (!addr || typeof addr !== 'object' || addr.address !== HOST) {
        server.close(); return reject(Object.assign(new Error('the hub is not bound to ' + HOST), { code: 'ENOTLOOPBACK' }));
      }
      port = addr.port;
      server.on('error', e => log('error', 'the listener failed: ' + className(e)));
      log('info', `the hub listens on port ${port}${off.length ? '; off: ' + off.join(', ') : ''}`);
      let closed = null;
      resolve(api = {
        port, core, epoch, build, address: { address: addr.address, family: addr.family, port: addr.port },
        settings: { headersTimeout: server.headersTimeout, requestTimeout: server.requestTimeout, keepAliveTimeout: server.keepAliveTimeout, maxConnections: server.maxConnections },
        close() {
          if (closed) return closed;
          closing = true;
          if (discoveryTimer) { clearInterval(discoveryTimer); discoveryTimer = null; }
          if (tailTimer) { clearInterval(tailTimer); tailTimer = null; tailTimerMs = 0; }
          if (wsCancel) { wsCancel(); wsCancel = null; }
          if (stuckTimer) { clearInterval(stuckTimer); stuckTimer = null; }
          closeTails();
          for (const a of actions.values()) a.finish(a.claimed ? 'failed' : undefined);
          return (closed = new Promise(done => {
            server.close(() => done());
            for (const c of [...conns.values()]) {
              conns.delete(c.id);
              try { c.res.end(c.pending.map(m => JSON.stringify(m) + '\n').join('') + JSON.stringify(byeWhy ? { type: 'bye', why: byeWhy } : { type: 'bye' }) + '\n'); } catch {}
            }
            for (const s of sockets) s.end();
            setTimeout(() => { for (const s of sockets) s.destroy(); }, 300).unref();
          }));
        }
      });
    });
  });
}

function runWorker({ parentPort, workerData: wd }) {
  const post = m => { try { parentPort.postMessage(m); } catch {} };
  let hub = null, closing = false;
  const finish = () => { post({ type: 'closed' }); parentPort.close(); };
  parentPort.on('message', m => { if (m?.type === 'close' && !closing) { closing = true; hub?.close().then(finish, finish); } });
  startHub({
    home: wd.home, hub: wd.hub, role: 'worker', timings: wd.timings, limits: wd.limits, userHome: wd.userHome, env: wd.env, lingerMs: wd.lingerMs, build: wd.build,
    log: (level, message) => post({ type: 'log', level, message }),
    onHandover: () => { closing = true; finish(); }
  }).then(started => {
    hub = started;
    if (closing) return hub.close().then(finish, finish);
    post({ type: 'listening', port: started.port });
  }, e => {
    const code = typeof e?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(e.code) ? e.code : 'ERROR';
    post({ type: 'error', code, message: className(e) });
    if (closing) finish(); else parentPort.close();
  });
}

const workerThreads = require('node:worker_threads');
if (!workerThreads.isMainThread && workerThreads.workerData?.wyardenHub) runWorker(workerThreads);

module.exports = { startHub, judgeBacklog, TIMINGS, STUCK_BYTES, MAX_BACKLOG_BYTES };
