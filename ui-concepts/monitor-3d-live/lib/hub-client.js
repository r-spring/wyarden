// @ts-check
/* Wyarden 3D monitor, working mock-up: one editor window's line to the hub.
 *
 * Every window's extension host makes one of these. It attaches to the hub on the port in
 * hub.json and keeps that connection open; the hub streams one JSON message per line. When nothing
 * listens on the port, this host starts the hub itself in a worker thread, so whichever window
 * binds first is the hub and the listening socket is the only lock. When the hub's window closes,
 * every other window tries again after a short random wait, and one of them becomes the new hub.
 *
 * No `vscode` here: the extension passes in its window's id, app, folders and a log function, and
 * gets states and messages back. The contract is docs/monitor-3d/05-working-mockup.md, section 7.3.
 */
'use strict';
const http = require('node:http');
const contract = require('./contract.js');

const TIMINGS = {
  retryMinMs: 50, retryMaxMs: 400,   // after a lost connection
  blockedMs: 10000,                  // another program holds the port: try again this often
  helloMs: 5000,                     // a 200 with no hello line in this time is not our hub
  workerCloseMs: 2000,               // a worker that does not close in this time is terminated
  requestMs: 5000,                   // update, resolve and status
  // A hub that hands over to a newer window: that window attaches again after takeoverMs and starts the new hub;
  // every other window waits handoverMs, so an older one does not start the old hub again first.
  takeoverMs: 150, handoverMs: 1500
};
const MAX_HANDOVERS = 3;             // asked for in HANDOVER_SPAN_MS; past that, the window stays a client of the older hub
const HANDOVER_SPAN_MS = 10 * 60 * 1000;
const MAX_LINE = 64 * 1024 * 1024;
const STATES = ['connecting', 'up', 'blocked', 'stopped'];
const className = error => (error && error.constructor && error.constructor.name) || typeof error;

// Node emits "continue" for a plain HTTP server too. Require our hub's signed
// early hint first, on this request, even on a reconnect or a one-off update.
function sendAfterProof(req, control, nonce, body) {
  let verified = false;
  req.on('information', info => {
    if (info.statusCode !== 103) return;
    const proof = info.headers['x-wyarden-proof'];
    verified = typeof proof === 'string' && contract.sameText(proof, contract.hubProof(control, nonce));
  });
  req.once('continue', () => {
    if (!verified) req.destroy(Object.assign(new Error('not our hub'), { code: 'EPROTO' }));
    else if (!req.destroyed) req.end(body);
  });
  req.flushHeaders();
}

function createHubClient(options = {}) {
  const timings = Object.assign({}, TIMINGS, options.timings);
  const userLog = typeof options.log === 'function' ? options.log : () => {};
  const log = (level, message) => { try { userLog(level, message); } catch { /* never throws out */ } };
  const hubOptions = Object.assign({}, options.hubOptions);   // passed to the hub this host starts (tests)
  const win = Object.assign({ id: '', app: '', name: '', pid: process.pid, folders: [] }, options.window);
  let scope = options.scope === undefined ? null : options.scope;
  const build = typeof options.build === 'string' ? options.build : contract.BUILD;      // this extension's version (tests give their own)
  let handovers = [], takingOver = 0, handoverSeq = 0;      // when this window asked hubs to hand over; whether the last one said yes

  let state = null, stopped = false, started = false;
  let req = null, retryTimer = null, helloTimer = null;
  let worker = null, localHub = null, startPending = null, starting = false;
  let failures = 0, attachVersion = 0, version = 0;
  let queue = Promise.resolve();       // updates go out one after the other, in the order made
  let stopping = null;

  const client = {
    /** @type {(next: string) => void} */
    onState: () => {},
    /** @type {(message: any) => void} */
    onMessage: () => {},
    role: 'client',
    get state() { return state; }
  };
  const setState = next => {
    if (state === next || !STATES.includes(next)) return;
    state = next;
    try { client.onState(next); } catch (error) { log('warn', 'onState failed: ' + className(error)); }
  };
  const emit = message => { try { client.onMessage(message); } catch (error) { log('warn', 'onMessage failed: ' + className(error)); } };

  const clearTimers = () => {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    if (helloTimer) { clearTimeout(helloTimer); helloTimer = null; }
  };
  const later = (fn, ms) => {
    if (stopped) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { retryTimer = null; if (!stopped) fn(); }, ms);
  };
  const soon = () => later(attach, timings.retryMinMs + Math.random() * (timings.retryMaxMs - timings.retryMinMs));
  const blocked = why => {
    log('warn', 'the hub port is held by something else: ' + why);
    setState('blocked');
    later(attach, timings.blockedMs);
  };
  const hubFile = () => {
    try { return contract.ensureHubFile(options.home); } catch (error) { log('error', 'hub.json: ' + className(error)); return null; }
  };

  /* ---------- the hub, when this host runs it ---------- */

  function startLocalHub(hub) {
    if (starting || stopped) return;
    starting = true;
    const data = Object.assign({}, hubOptions, { wyardenHub: true, home: options.home, hub, build });
    let w;
    try {
      const { Worker } = require('node:worker_threads');
      w = new Worker(require.resolve('./hub-server.js'), { workerData: data });
    } catch (error) {
      log('warn', 'a worker cannot be made; the hub runs in this thread: ' + className(error));
      startInThread(hub);
      return;
    }
    worker = w;
    let listened = false, settled = false;
    w.on('message', message => {
      if (!message || typeof message !== 'object') return;
      if (message.type === 'log') { log(message.level, 'hub: ' + message.message); return; }
      // The hub closed (it handed over to a newer window): a timer or a watcher left in the worker must not keep it alive.
      if (message.type === 'closed') { void w.terminate(); return; }
      if (message.type === 'listening') {
        listened = true; settled = true; starting = false; client.role = 'hub';
        if (stopped) { closeWorker(w); return; }
        attach();
      } else if (message.type === 'error' && !settled) {
        settled = true; starting = false;
        if (message.code === 'EADDRINUSE') { if (worker === w) worker = null; soon(); }    // another window won
        else { log('warn', 'the hub worker failed: ' + message.code); if (worker === w) worker = null; startInThread(hub); }
      }
    });
    w.on('error', error => { log('error', 'the hub worker crashed: ' + className(error)); });
    w.on('exit', code => {
      if (worker === w) worker = null;
      if (listened) { if (client.role === 'hub' && !localHub) client.role = 'client'; return; }
      if (!settled) {
        settled = true; starting = false;
        log('warn', 'the hub worker exited before it listened (' + code + '); the hub runs in this thread');
        startInThread(hub);
      }
    });
  }
  function startInThread(hub) {
    if (stopped) { starting = false; return; }
    starting = true;
    let startHub;
    try { ({ startHub } = require('./hub-server.js')); } catch (error) { starting = false; log('error', 'the hub cannot load: ' + className(error)); later(attach, timings.blockedMs); return; }
    let mine = null;
    const handedOver = () => { if (localHub === mine) { localHub = null; client.role = 'client'; } };
    const pending = startHub(Object.assign({}, hubOptions, { home: options.home, hub, build, onHandover: handedOver, log: (level, message) => log(level, 'hub: ' + message) })).then(h => {
      mine = h;
      starting = false;
      if (startPending === pending) startPending = null;
      if (stopped) { return h.close().catch(() => {}); }
      localHub = h; client.role = 'hub';
      attach();
      return h;
    }, error => {
      starting = false;
      if (startPending === pending) startPending = null;
      if (error && error.code === 'EADDRINUSE') soon();
      else { log('error', 'the hub cannot start: ' + className(error)); later(attach, timings.blockedMs); }
      return null;
    });
    startPending = pending;
  }
  function closeWorker(w) {
    return new Promise(done => {
      let finished = false;
      const end = () => { if (finished) return; finished = true; clearTimeout(timer); w.terminate().then(done, done); };
      const timer = setTimeout(end, timings.workerCloseMs);
      w.on('message', m => { if (m && m.type === 'closed') end(); });
      w.once('exit', end);
      try { w.postMessage({ type: 'close' }); } catch { end(); }
    });
  }

  /* ---------- the connection ---------- */

  function attach() {
    if (stopped) return;
    clearTimers();
    setState(state === 'blocked' ? 'blocked' : 'connecting');
    const hub = hubFile();
    if (!hub) { later(attach, timings.blockedMs); return; }
    const sent = version;
    const body = JSON.stringify({ v: 1, window: { id: win.id, app: win.app, name: win.name, pid: win.pid, folders: win.folders, actions: true }, scope });
    let gotHello = false, buffer = '', ended = false;
    // Whatever answers on the port gets a signature, never the token; our hub answers with a proof.
    const nonce = contract.newNonce();
    const r = http.request({
      host: '127.0.0.1', port: hub.port, method: 'POST', path: '/v1/attach', agent: false,
      headers: { Expect: '100-continue', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Authorization: contract.signRequest(hub.control, 'POST', '/v1/attach', nonce) }
    });
    req = r;
    const lost = why => {
      if (ended) return;
      ended = true;
      if (helloTimer) { clearTimeout(helloTimer); helloTimer = null; }
      if (req === r) req = null;
      if (why !== 'bye') takingOver = 0;
      if (stopped) return;
      // Before the hello, a line that broke is tried again, a few times, as a refused connection is; one too long is no hub.
      // Without this a reset between the headers and the hello left the window "connecting" for good.
      if (!gotHello) {
        if (why === 'too long' || ++failures >= 3) { failures = 0; blocked(why); } else soon();
        return;
      }
      log('info', 'the hub connection ended: ' + why);
      setState('connecting');
      soon();
    };
    r.on('error', /** @param {NodeJS.ErrnoException} error */ error => {
      if (ended || stopped) { ended = true; return; }
      if (gotHello) { lost(className(error)); return; }
      ended = true;
      if (helloTimer) { clearTimeout(helloTimer); helloTimer = null; }
      if (req === r) req = null;
      if (error.code === 'ECONNREFUSED') { failures = 0; startLocalHub(hub); return; }
      if (error.code === 'EPROTO') { blocked('not our hub'); return; }
      // A port that takes the connection and then drops it: try a few times, then say it is held.
      if (++failures >= 3) { failures = 0; blocked(error.code || className(error)); } else soon();
    });
    r.on('response', res => {
      if (ended || stopped) { r.destroy(); return; }
      if (!r.writableEnded || res.statusCode !== 200 || !/^application\/x-ndjson/.test(res.headers['content-type'] || '')) {
        ended = true; res.resume(); r.destroy(); if (req === r) req = null;
        if (helloTimer) { clearTimeout(helloTimer); helloTimer = null; }
        if (res.statusCode === 404) { void upgradeOlderHub(); return; }
        blocked('status ' + res.statusCode);
        return;
      }
      res.setEncoding('utf8');
      res.on('data', chunk => {
        if (ended) return;
        buffer += chunk;
        if (buffer.length > MAX_LINE) { log('warn', 'a line from the hub is too long'); r.destroy(); lost('too long'); return; }
        // The buffer held no newline before this chunk: without one in the chunk, no line is complete.
        if (chunk.indexOf('\n') < 0) return;
        let cut;
        while ((cut = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, cut); buffer = buffer.slice(cut + 1);
          if (!line.trim()) continue;
          let message;
          try { message = JSON.parse(line); } catch { message = null; }
          if (!gotHello) {
            if (!message || message.type !== 'hello' || message.v !== 1 || typeof message.epoch !== 'string') {
              ended = true; if (helloTimer) { clearTimeout(helloTimer); helloTimer = null; } r.destroy(); if (req === r) req = null; blocked('not a hub'); return;
            }
            // Nothing from this connection is passed on unless the hello proves it holds our token.
            if (typeof message.proof !== 'string' || !contract.sameText(message.proof, contract.hubProof(hub.control, nonce))) {
              ended = true; if (helloTimer) { clearTimeout(helloTimer); helloTimer = null; } r.destroy(); if (req === r) req = null; blocked('not our hub'); return;
            }
            gotHello = true; failures = 0; attachVersion = sent; takingOver = 0;
            if (helloTimer) { clearTimeout(helloTimer); helloTimer = null; }
            setState('up');
            emit({ type: 'hello', v: 1, epoch: message.epoch, pid: message.pid, build: message.build });
            // Changes made while the attach was on its way go out now, in order.
            if (version !== attachVersion) send({ folders: win.folders, scope }, false);
            // A hub from an older build (after an update, in a window not yet reloaded) hands over to this one.
            if (contract.newerBuild(build, message.build)) askHandover(message.build);
            continue;
          }
          if (!message || typeof message !== 'object' || typeof message.type !== 'string') continue;
          if (message.type === 'bye') {
            r.destroy(); lost('bye');
            // A hub with no room for this window says so: asking again at once would only be refused again, several times a second.
            if (message.why === 'too-many-windows') later(attach, timings.blockedMs);
            // The window the hub handed over to starts the new hub; the others give it the time to.
            else if (message.why === 'handover') { later(attach, takingOver ? timings.takeoverMs : timings.handoverMs); takingOver = 0; }
            return;
          }
          emit(message);
        }
      });
      res.on('end', () => { if (!gotHello && !ended) { ended = true; if (helloTimer) { clearTimeout(helloTimer); helloTimer = null; } if (req === r) req = null; blocked('closed before hello'); } else lost('end'); });
      res.on('close', () => lost('close'));
      res.on('error', () => lost('error'));
    });
    helloTimer = setTimeout(() => {
      helloTimer = null;
      if (ended || stopped || gotHello) return;
      ended = true;
      r.destroy();
      if (req === r) req = null;
      blocked('no hub proof or hello');
    }, timings.helloMs);
    sendAfterProof(r, hub.control, nonce, body);
  }

  /* ---------- control requests ---------- */

  function request(method, path, value, timeout = timings.requestMs) {
    return new Promise(resolve => {
      const hub = contract.readHubFile(options.home);
      if (!hub) { resolve(null); return; }
      const body = value === undefined ? '' : JSON.stringify(value);
      const nonce = contract.newNonce();
      /** @type {import('node:http').OutgoingHttpHeaders} */
      const headers = { Authorization: contract.signRequest(hub.control, method, path, nonce) };
      if (value !== undefined) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(body); }
      // The sole compatibility message contains just our build number.
      const needsProof = value !== undefined && path !== '/v1/handover';
      if (needsProof) headers.Expect = '100-continue';
      let done = false;
      const finish = result => { if (!done) { done = true; resolve(result); } };
      const r = http.request({ host: '127.0.0.1', port: hub.port, method, path, agent: false, headers, timeout }, res => {
        if (!r.writableEnded) { r.destroy(); finish(null); return; }
        let text = '';
        res.setEncoding('utf8');
        res.on('data', c => { text += c; if (text.length > 16 * 1024 * 1024) { r.destroy(); finish(null); } });
        res.on('end', () => {
          if (res.statusCode !== 200) { finish(null); return; }
          // An answer that does not prove our token (a stranger on the port) is not used: no path from it is opened.
          const proof = res.headers['x-wyarden-proof'];
          if (typeof proof !== 'string' || !contract.sameText(proof, contract.hubProof(hub.control, nonce))) {
            log('warn', path + ' answered by something that is not our hub');
            finish(null); return;
          }
          try { finish(JSON.parse(text)); } catch { finish(null); }
        });
        res.on('close', () => finish(null));
        res.on('error', () => finish(null));
      });
      r.on('timeout', () => { r.destroy(); finish(null); });
      r.on('close', () => finish(null));
      r.on('error', /** @param {NodeJS.ErrnoException} error */ error => { log('warn', path + ' failed: ' + (error.code || className(error))); finish(null); });
      if (needsProof) sendAfterProof(r, hub.control, nonce, body);
      else r.end(body);
    });
  }
  // Earlier hubs answer 404 to Expect on attach. Authenticate their bodyless
  // status response and request handover without ever retrying a plain attach.
  async function upgradeOlderHub() {
    const status = await request('GET', '/v1/status');
    if (stopped) return;
    if (contract.newerBuild(build, status?.build) && await askHandover(status.build)) {
      takingOver = 0;
      later(attach, timings.takeoverMs);
    } else if (!stopped) blocked('hub proof unavailable; reload older Wyarden windows');
  }
  /** Ask an older hub to hand over: a few times in ten minutes at most, so two windows can never pass it back and forth for long. */
  async function askHandover(hubBuild) {
    const t = Date.now();
    handovers = handovers.filter(at => t - at < HANDOVER_SPAN_MS);
    if (handovers.length >= MAX_HANDOVERS || takingOver) return false;
    handovers.push(t);
    const attempt = ++handoverSeq;
    takingOver = attempt;                 // set first: the hub's bye can arrive before its answer
    const answer = await request('POST', '/v1/handover', { build });
    if (answer?.ok === true) {
      log('info', 'the hub, build ' + hubBuild + ', hands over to this window, build ' + build);
      return true;
    }
    if (takingOver === attempt) takingOver = 0;
    return false;
  }
  function send(change, remember) {
    const body = Object.assign({ window: win.id }, change);
    const sentVersion = version;
    queue = queue.then(() => (stopped ? null : request('POST', '/v1/update', body))).then(answer => {
      if (answer === null && remember && !stopped) log('warn', 'an update did not reach the hub; it goes with the next attach');
      if (answer !== null && sentVersion === version) attachVersion = version;
    });
    return queue;
  }

  client.start = function start() {
    if (started || stopped) return;
    started = true;
    attach();
  };
  /**
   * New folders or scope: kept, sent now when connected, and part of every later attach.
   * @param {{ folders?: any[], scope?: any, snapshot?: boolean }} [change]
   */
  client.update = function update(change = {}) {
    if (!change || typeof change !== 'object' || stopped) return Promise.resolve();
    const out = {};
    if (change.folders !== undefined) { win.folders = Array.isArray(change.folders) ? change.folders : []; out.folders = win.folders; }
    if (change.scope !== undefined) { scope = change.scope; out.scope = scope; }
    if (out.folders !== undefined || out.scope !== undefined) version++;
    // A fresh snapshot is for now only: an attach brings one anyway, so it is never replayed.
    if (change.snapshot === true) out.snapshot = true;
    if (!Object.keys(out).length) return Promise.resolve();
    if (state !== 'up') return Promise.resolve();
    return send(out, true);
  };
  client.resolve = async function resolve(target) {
    const answer = await request('POST', '/v1/resolve', { window: win.id, target });
    return answer && typeof answer === 'object' && typeof answer.kind === 'string' ? answer : { kind: 'none' };
  };
  const actionRequest = (value, timeout) => {
    const body = { window: win.id, ...value };
    return request('POST', contract.actionPath(JSON.stringify(body)), body, timeout);
  };
  client.act = async (action, target) => (await actionRequest({ action, target }, contract.ACTION_WAIT_MS + timings.requestMs))?.result;
  client.claim = async id => (await actionRequest({ id, claim: true }))?.granted === true;
  client.actionDone = (id, result) => actionRequest({ id, result });
  client.status = async function status() {
    const answer = await request('GET', '/v1/status');
    return answer && typeof answer === 'object' ? answer : null;
  };
  /** Close the connection, and the hub when this host runs it. Safe to call twice. */
  client.stop = function stop() {
    if (stopping) return stopping;
    stopped = true;
    clearTimers();
    if (req) { try { req.destroy(); } catch { /* gone already */ } req = null; }
    const waits = [];
    if (worker) { waits.push(closeWorker(worker)); worker = null; }
    if (localHub) { waits.push(localHub.close().catch(() => {})); localHub = null; }
    if (startPending) { waits.push(startPending.then(() => {}, () => {})); startPending = null; }
    client.role = 'client';
    setState('stopped');
    stopping = Promise.all(waits).then(() => {});
    return stopping;
  };
  return client;
}

module.exports = { createHubClient, TIMINGS };
