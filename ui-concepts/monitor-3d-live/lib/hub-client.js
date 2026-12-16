// @ts-check
'use strict';
const http = require('node:http');
const C = require('./contract.js');

const TIMINGS = { retryMinMs: 50, retryMaxMs: 400, blockedMs: 10000, helloMs: 5000, workerCloseMs: 2000, requestMs: 5000, takeoverMs: 150, handoverMs: 1500 };
const MAX_HANDOVERS = 3, HANDOVER_SPAN_MS = 10 * 60_000, MAX_LINE = 64 * 1024 * 1024;
const STATES = ['connecting', 'up', 'blocked', 'stopped'];
const className = e => e?.constructor?.name || typeof e;

function sendAfterProof(req, control, nonce, body) {
  let verified = false;
  req.on('information', info => {
    if (info.statusCode !== 103) return;
    const proof = info.headers['x-wyarden-proof'];
    verified = typeof proof === 'string' && C.sameText(proof, C.hubProof(control, nonce));
    if (!verified) req.destroy(Object.assign(new Error('not our hub'), { code: 'EPROTO' }));
  });
  req.once('continue', () => {
    if (!verified) req.destroy(Object.assign(new Error('not our hub'), { code: 'EPROTO' }));
    else if (!req.destroyed) req.end(body);
  });
  req.flushHeaders();
}

function createHubClient(options = {}) {
  const timings = { ...TIMINGS, ...options.timings };
  const userLog = typeof options.log === 'function' ? options.log : () => {};
  const log = (level, msg) => { try { userLog(level, msg); } catch {} };
  const hubOptions = { ...options.hubOptions };
  const win = { id: '', app: '', name: '', pid: process.pid, folders: [], ...options.window };
  let scope = options.scope === undefined ? null : options.scope;
  const build = typeof options.build === 'string' ? options.build : C.BUILD;
  let handovers = [], takingOver = 0, handoverSeq = 0;
  let state = null, stopped = false, started = false, req = null, retryTimer = null, helloTimer = null;
  let worker = null, localHub = null, startPending = null, starting = false;
  let failures = 0, attachVersion = 0, version = 0, queue = Promise.resolve(), stopping = null;

  const client = {
    /** @type {(next: string) => void} */ onState: () => {},
    /** @type {(message: any) => void} */ onMessage: () => {},
    role: 'client',
    get state() { return state; }
  };
  const setState = next => {
    if (state === next || !STATES.includes(next)) return;
    state = next;
    try { client.onState(next); } catch (e) { log('warn', 'onState failed: ' + className(e)); }
  };
  const emit = m => { try { client.onMessage(m); } catch (e) { log('warn', 'onMessage failed: ' + className(e)); } };
  const clearHello = () => { if (helloTimer) { clearTimeout(helloTimer); helloTimer = null; } };
  const clearTimers = () => { if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } clearHello(); };
  const later = (fn, ms) => { if (stopped) return; if (retryTimer) clearTimeout(retryTimer); retryTimer = setTimeout(() => { retryTimer = null; if (!stopped) fn(); }, ms); };
  const soon = () => later(attach, timings.retryMinMs + Math.random() * (timings.retryMaxMs - timings.retryMinMs));
  const blocked = why => { log('warn', 'the hub port is held by something else: ' + why); setState('blocked'); later(attach, timings.blockedMs); };
  const hubFile = () => { try { return C.ensureHubFile(options.home); } catch (e) { log('error', 'hub.json: ' + className(e)); return null; } };

  function startLocalHub(hub) {
    if (starting || stopped) return;
    starting = true;
    const data = { ...hubOptions, wyardenHub: true, home: options.home, hub, build };
    let w;
    try { w = new (require('node:worker_threads').Worker)(require.resolve('./hub-server.js'), { workerData: data }); }
    catch (e) { log('warn', 'a worker cannot be made; the hub runs in this thread: ' + className(e)); return startInThread(hub); }
    worker = w;
    let listened = false, settled = false;
    w.on('message', m => {
      if (!m || typeof m !== 'object') return;
      if (m.type === 'log') return log(m.level, 'hub: ' + m.message);
      if (m.type === 'closed') return void w.terminate();
      if (m.type === 'listening') {
        listened = true; settled = true; starting = false;
        if (stopped) return void closeWorker(w);
        client.role = 'hub'; attach();
      } else if (m.type === 'error' && !settled) {
        settled = true; starting = false;
        if (worker === w) worker = null;
        if (m.code === 'EADDRINUSE') soon();
        else { log('warn', 'the hub worker failed: ' + m.code); startInThread(hub); }
      }
    });
    w.on('error', e => log('error', 'the hub worker crashed: ' + className(e)));
    w.on('exit', code => {
      if (worker === w) worker = null;
      if (listened) { if (client.role === 'hub' && !localHub) client.role = 'client'; return; }
      if (!settled) { settled = true; starting = false; log('warn', `the hub worker exited before it listened (${code}); the hub runs in this thread`); startInThread(hub); }
    });
  }

  function startInThread(hub) {
    if (stopped) { starting = false; return; }
    starting = true;
    let startHub;
    try { ({ startHub } = require('./hub-server.js')); } catch (e) { starting = false; log('error', 'the hub cannot load: ' + className(e)); later(attach, timings.blockedMs); return; }
    let mine = null;
    const pending = startHub({ ...hubOptions, home: options.home, hub, build, onHandover: () => { if (localHub === mine) { localHub = null; client.role = 'client'; } },
      log: (l, m) => log(l, 'hub: ' + m) }).then(h => {
      mine = h; starting = false;
      if (startPending === pending) startPending = null;
      if (stopped) return h.close().catch(() => {});
      localHub = h; client.role = 'hub'; attach();
      return h;
    }, e => {
      starting = false;
      if (startPending === pending) startPending = null;
      if (e?.code === 'EADDRINUSE') soon(); else { log('error', 'the hub cannot start: ' + className(e)); later(attach, timings.blockedMs); }
      return null;
    });
    startPending = pending;
  }

  function closeWorker(w) {
    return new Promise(done => {
      let finished = false;
      const end = () => { if (!finished) { finished = true; clearTimeout(timer); w.terminate().then(done, done); } };
      const timer = setTimeout(end, timings.workerCloseMs);
      w.on('message', m => { if (m?.type === 'closed') end(); });
      w.once('exit', end);
      try { w.postMessage({ type: 'close' }); } catch { end(); }
    });
  }

  function attach() {
    if (stopped) return;
    clearTimers();
    setState(state === 'blocked' ? 'blocked' : 'connecting');
    const hub = hubFile();
    if (!hub) return later(attach, timings.blockedMs);
    const sent = version, nonce = C.newNonce();
    const body = JSON.stringify({ v: 1, window: { id: win.id, app: win.app, name: win.name, pid: win.pid, folders: win.folders, actions: true }, scope });
    let gotHello = false, buffer = '', ended = false;
    const r = http.request({
      host: '127.0.0.1', port: hub.port, method: 'POST', path: '/v1/attach', agent: false,
      headers: { Expect: '100-continue', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Authorization: C.signRequest(hub.control, 'POST', '/v1/attach', nonce) }
    });
    req = r;
    const failBeforeHello = why => { ended = true; clearHello(); r.destroy(); if (req === r) req = null; blocked(why); };
    const lost = why => {
      if (ended) return;
      ended = true; clearHello(); if (req === r) req = null;
      if (why !== 'bye') takingOver = 0;
      if (stopped) return;
      if (!gotHello) { if (why === 'too long' || ++failures >= 3) { failures = 0; blocked(why); } else soon(); return; }
      log('info', 'the hub connection ended: ' + why);
      setState('connecting'); soon();
    };
    r.on('error', /** @param {NodeJS.ErrnoException} e */ e => {
      if (ended || stopped) { ended = true; return; }
      if (gotHello) return lost(className(e));
      ended = true; clearHello(); if (req === r) req = null;
      if (e.code === 'ECONNREFUSED') { failures = 0; return startLocalHub(hub); }
      if (e.code === 'EPROTO') return blocked('not our hub');
      if (++failures >= 3) { failures = 0; blocked(e.code || className(e)); } else soon();
    });
    r.on('response', res => {
      if (ended || stopped) return void r.destroy();
      if (!r.writableEnded || res.statusCode !== 200 || !/^application\/x-ndjson/.test(res.headers['content-type'] || '')) {
        ended = true; res.resume(); r.destroy(); if (req === r) req = null; clearHello();
        if (res.statusCode === 404) {
          if (r.writableEnded) return soon();
          return void upgradeOlderHub();
        }
        return blocked('status ' + res.statusCode);
      }
      res.setEncoding('utf8');
      res.on('data', chunk => {
        if (ended || stopped) return;
        buffer += chunk;
        if (buffer.length > MAX_LINE) { log('warn', 'a line from the hub is too long'); r.destroy(); return lost('too long'); }
        if (chunk.indexOf('\n') < 0) return;
        for (let cut; (cut = buffer.indexOf('\n')) >= 0;) {
          if (ended || stopped) return;
          const line = buffer.slice(0, cut); buffer = buffer.slice(cut + 1);
          if (!line.trim()) continue;
          let msg = null;
          try { msg = JSON.parse(line); } catch {}
          if (!gotHello) {
            if (!msg || msg.type !== 'hello' || msg.v !== 1 || typeof msg.epoch !== 'string') return failBeforeHello('not a hub');
            if (typeof msg.proof !== 'string' || !C.sameText(msg.proof, C.hubProof(hub.control, nonce))) return failBeforeHello('not our hub');
            gotHello = true; failures = 0; attachVersion = sent; takingOver = 0; clearHello();
            setState('up');
            emit({ type: 'hello', v: 1, epoch: msg.epoch, pid: msg.pid, build: msg.build });
            if (ended || stopped) return;
            if (version !== attachVersion) send({ folders: win.folders, scope }, false);
            if (C.newerBuild(build, msg.build)) askHandover(msg.build);
            continue;
          }
          if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') continue;
          if (msg.type === 'bye') {
            r.destroy(); lost('bye');
            if (msg.why === 'too-many-windows') later(attach, timings.blockedMs);
            else if (msg.why === 'handover') { later(attach, takingOver ? timings.takeoverMs : timings.handoverMs); takingOver = 0; }
            return;
          }
          emit(msg);
        }
      });
      res.on('end', () => { if (!gotHello && !ended) failBeforeHello('closed before hello'); else lost('end'); });
      res.on('close', () => lost('close'));
      res.on('error', () => lost('error'));
    });
    helloTimer = setTimeout(() => { helloTimer = null; if (!ended && !stopped && !gotHello) failBeforeHello('no hub proof or hello'); }, timings.helloMs);
    sendAfterProof(r, hub.control, nonce, body);
  }

  function request(method, reqPath, value, timeout = timings.requestMs) {
    return new Promise(resolve => {
      const hub = C.readHubFile(options.home);
      if (!hub) return resolve(null);
      const body = value === undefined ? '' : JSON.stringify(value), nonce = C.newNonce();
      const needsProof = value !== undefined && reqPath !== '/v1/handover';
      /** @type {import('node:http').OutgoingHttpHeaders} */
      const headers = { Authorization: C.signRequest(hub.control, method, reqPath, nonce),
        ...(value !== undefined && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }),
        ...(needsProof && { Expect: '100-continue' }) };
      let done = false;
      let wallTimer = null;
      const finish = res => { if (!done) { done = true; if (wallTimer) { clearTimeout(wallTimer); wallTimer = null; } resolve(res); } };
      const r = http.request({ host: '127.0.0.1', port: hub.port, method, path: reqPath, agent: false, headers, timeout }, res => {
        if (!r.writableEnded) { r.destroy(); return finish(null); }
        let text = '';
        res.setEncoding('utf8');
        res.on('data', c => { text += c; if (text.length > 16 * 1024 * 1024) { r.destroy(); finish(null); } });
        res.on('end', () => {
          if (res.statusCode !== 200) return finish(null);
          const proof = res.headers['x-wyarden-proof'];
          if (typeof proof !== 'string' || !C.sameText(proof, C.hubProof(hub.control, nonce))) { log('warn', reqPath + ' answered by something that is not our hub'); return finish(null); }
          try { finish(JSON.parse(text)); } catch { finish(null); }
        });
        res.on('close', () => finish(null)); res.on('error', () => finish(null));
      });
      if (Number.isFinite(timeout) && timeout > 0) {
        wallTimer = setTimeout(() => { r.destroy(); finish(null); }, timeout);
        wallTimer.unref?.();
      }
      r.on('timeout', () => { r.destroy(); finish(null); });
      r.on('close', () => finish(null));
      r.on('error', /** @param {NodeJS.ErrnoException} e */ e => { log('warn', `${reqPath} failed: ${e.code || className(e)}`); finish(null); });
      if (needsProof) sendAfterProof(r, hub.control, nonce, body); else r.end(body);
    });
  }

  async function upgradeOlderHub() {
    const status = await request('GET', '/v1/status');
    if (stopped) return;
    if (C.newerBuild(build, status?.build) && await askHandover(status.build)) { takingOver = 0; later(attach, timings.takeoverMs); }
    else if (!stopped) blocked('hub proof unavailable; reload older Wyarden windows');
  }
  async function askHandover(hubBuild) {
    const t = Date.now();
    handovers = handovers.filter(at => t - at < HANDOVER_SPAN_MS);
    if (handovers.length >= MAX_HANDOVERS || takingOver) return false;
    handovers.push(t);
    const attempt = ++handoverSeq;
    takingOver = attempt;
    const a = await request('POST', '/v1/handover', { build });
    if (a?.ok === true) { log('info', `the hub, build ${hubBuild}, hands over to this window, build ${build}`); return true; }
    if (takingOver === attempt) takingOver = 0;
    return false;
  }
  function send(change, remember) {
    const sentVersion = version;
    queue = queue.then(() => (stopped ? null : request('POST', '/v1/update', { window: win.id, ...change }))).then(a => {
      if (a === null && remember && !stopped) log('warn', 'an update did not reach the hub; it goes with the next attach');
      if (a !== null && sentVersion === version) attachVersion = version;
    });
    return queue;
  }

  client.start = () => { if (!started && !stopped) { started = true; attach(); } };
  /** @param {{ folders?: any[], scope?: any, snapshot?: boolean }} [change] */
  client.update = (change = {}) => {
    if (!change || typeof change !== 'object' || stopped) return Promise.resolve();
    const out = {};
    if (change.folders !== undefined) { win.folders = Array.isArray(change.folders) ? change.folders : []; out.folders = win.folders; }
    if (change.scope !== undefined) { scope = change.scope; out.scope = scope; }
    if (out.folders !== undefined || out.scope !== undefined) version++;
    if (change.snapshot === true) out.snapshot = true;
    return !Object.keys(out).length || state !== 'up' ? Promise.resolve() : send(out, true);
  };
  client.resolve = async target => { const a = await request('POST', '/v1/resolve', { window: win.id, target }); return typeof a?.kind === 'string' ? a : { kind: 'none' }; };
  const actionRequest = (value, timeout) => { const body = { window: win.id, ...value }; return request('POST', C.actionPath(JSON.stringify(body)), body, timeout); };
  client.act = async (action, target) => (await actionRequest({ action, target }, C.ACTION_WAIT_MS + timings.requestMs))?.result;
  client.claim = async id => (await actionRequest({ id, claim: true }))?.granted === true;
  client.actionDone = (id, result) => actionRequest({ id, result });
  client.status = async () => { const a = await request('GET', '/v1/status'); return a && typeof a === 'object' ? a : null; };
  client.stop = () => {
    if (stopping) return stopping;
    stopped = true; clearTimers();
    if (req) { try { req.destroy(); } catch {} req = null; }
    const waits = [];
    if (worker) { waits.push(closeWorker(worker)); worker = null; }
    if (localHub) { waits.push(localHub.close().catch(() => {})); localHub = null; }
    if (startPending) { waits.push(startPending.then(() => {}, () => {})); startPending = null; }
    client.role = 'client'; setState('stopped');
    return (stopping = Promise.all(waits).then(() => {}));
  };
  return client;
}

module.exports = { createHubClient, TIMINGS };
