// @ts-check
/* Reusable zero-dependency Entomatica Add-on Bus v2 IPC client (Node.js).
 *
 * Designed as the clean JS SDK pattern for Wyarden, Ento-zen, BattleRoyale, and any
 * Node.js Entomatica v2 add-on:
 *   - Connects to Unix domain sockets (Linux/macOS) or Windows named pipes (`\\.\pipe\...`)
 *     discovered from `ENTOMATICA_ADDON_BUS` or `~/.entomatica/addons/bus.json`.
 *   - Strict NDJSON framing enforcing protocol v2 limits (256 KiB max frame, no prototype
 *     pollution keys, max 64 in-flight RPCs).
 *   - Full `hello` handshake, `grants.changed` / `gap` / `shutdown` / `health` handling,
 *     multi-board `snapshotAll` pagination, `subscribe` + `ack`, `ui.event` delivery,
 *     and exponential-backoff reconnect re-reading `bus.json` on host restarts.
 */
'use strict';
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const PROTOCOL = 2;
const MAX_FRAME_BYTES = 262_144;
const MAX_INFLIGHT = 64;
const MAX_BUS_FILE_BYTES = 16_384;
const HELLO_TIMEOUT_MS = 5_000;
const DEFAULT_RPC_TIMEOUT_MS = 15_000;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

class BusError extends Error {
  /**
   * @param {string} code
   * @param {string} detail
   * @param {boolean} [retryable]
   */
  constructor(code, detail, retryable = false) {
    super(detail || code);
    this.name = 'BusError';
    this.code = code;
    this.detail = detail || code;
    this.retryable = Boolean(retryable);
  }
}

/** Resolve Entomatica's data home directory (`ENTOMATICA_HOME` or `~/.entomatica`). */
function entomaticaHome(env = process.env) {
  if (env.ENTOMATICA_HOME && env.ENTOMATICA_HOME.trim()) return env.ENTOMATICA_HOME.trim();
  return path.join(os.homedir(), '.entomatica');
}

/** Default path to `~/.entomatica/addons/bus.json`. */
function defaultBusFile(env = process.env) {
  if (env.ENTOMATICA_ADDON_BUS && env.ENTOMATICA_ADDON_BUS.trim()) return env.ENTOMATICA_ADDON_BUS.trim();
  return path.join(entomaticaHome(env), 'addons', 'bus.json');
}

/**
 * Safely parse a JSON line, rejecting prototype pollution keys.
 * @param {string} line
 * @returns {any}
 */
function parseSafeJson(line) {
  return JSON.parse(line, (key, value) => {
    if (FORBIDDEN_KEYS.has(key)) throw new Error('forbidden JSON key: ' + key);
    return value;
  });
}

/**
 * Read and validate `bus.json` without following symlinks.
 * @param {string} [file]
 * @returns {{ v: number, endpoint: string, token: string, pid?: number } | null}
 */
function readBusDescriptor(file) {
  const target = file || defaultBusFile();
  try {
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_BUS_FILE_BYTES) return null;
    const raw = fs.readFileSync(target, 'utf8');
    const info = parseSafeJson(raw);
    if (!info || typeof info !== 'object') return null;
    if (typeof info.endpoint !== 'string' || !info.endpoint) return null;
    if (typeof info.token !== 'string' || info.token.length < 16) return null;
    return {
      v: typeof info.v === 'number' ? info.v : PROTOCOL,
      endpoint: info.endpoint,
      token: info.token,
      pid: typeof info.pid === 'number' ? info.pid : undefined
    };
  } catch {
    return null;
  }
}

/**
 * Create a live Entomatica Add-on Bus v2 client.
 *
 * Emits:
 * - `'connected'` (helloResult)
 * - `'disconnected'` ({ reason })
 * - `'event'` (params: `{ stream, seq, board_id, topic, op, revision, grant_epoch, record }`)
 * - `'ui.event'` (params: `{ source, panel_id?, slot_id?, event, payload }`)
 * - `'grants.changed'` (params: `{ grant_epoch, effective_grants, board_scope, reason }`)
 * - `'gap'` (params: `{ stream, topic, reason, lost_estimate }`)
 * - `'shutdown'` (params: `{ reason }`)
 * - `'error'` (error)
 *
 * @param {{
 *   addonId: string,
 *   version: string,
 *   mode?: 'bundle' | 'companion' | 'hybrid',
 *   busFile?: string,
 *   endpoint?: string,
 *   token?: string,
 *   reconnect?: boolean,
 *   backoffMinMs?: number,
 *   backoffMaxMs?: number,
 *   log?: (level: string, msg: string) => void
 * }} options
 */
function createBusClient(options) {
  const addonId = options.addonId;
  const version = options.version || '0.0.0';
  const mode = options.mode || 'hybrid';
  const busFile = options.busFile;
  const fixedEndpoint = options.endpoint;
  const fixedToken = options.token;
  const shouldReconnect = options.reconnect !== false;
  const backoffMinMs = Number.isFinite(options.backoffMinMs) ? /** @type {number} */ (options.backoffMinMs) : 500;
  const backoffMaxMs = Number.isFinite(options.backoffMaxMs) ? /** @type {number} */ (options.backoffMaxMs) : 10_000;
  const log = typeof options.log === 'function' ? options.log : () => {};

  const emitter = new EventEmitter();

  /** @type {net.Socket | null} */
  let socket = null;
  /** @type {Buffer} */
  let recvBuf = Buffer.alloc(0);
  let reqSeq = 0;
  let connected = false;
  let closed = false;
  let reconnectAttempts = 0;
  /** @type {NodeJS.Timeout | null} */
  let reconnectTimer = null;
  /** @type {Map<string, { resolve: (v: any) => void, reject: (e: Error) => void, timer: NodeJS.Timeout }>} */
  const inflight = new Map();

  let grantEpoch = 0;
  /** @type {Set<string>} */
  let effectiveGrants = new Set();
  /** @type {any} */
  let boardScope = null;
  let hostVersion = '';
  let dataDir = '';
  let acceptedCount = 0;
  let droppedCount = 0;
  /** @type {string | null} */
  let lastError = null;

  function clearReconnect() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function rejectAllInflight(reason) {
    const err = new BusError('unavailable', reason, true);
    for (const [, pending] of inflight) {
      clearTimeout(pending.timer);
      pending.reject(err);
    }
    inflight.clear();
  }

  function sendFrame(obj) {
    if (!socket || socket.destroyed) {
      throw new BusError('unavailable', 'Bus socket is not connected', true);
    }
    const text = JSON.stringify(obj) + '\n';
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > MAX_FRAME_BYTES) {
      throw new BusError('overflow', 'Outbound frame exceeds 256 KiB (' + bytes + ' bytes)', false);
    }
    socket.write(text, 'utf8');
  }

  function scheduleReconnect(reason) {
    if (closed || !shouldReconnect) return;
    clearReconnect();
    const delay = Math.min(backoffMaxMs, Math.round(backoffMinMs * Math.pow(1.8, Math.min(reconnectAttempts, 10))));
    reconnectAttempts++;
    log('info', 'Bus disconnected (' + reason + '); reconnecting in ' + delay + 'ms');
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!closed) connectOnce().catch(err => {
        lastError = err instanceof Error ? err.message : String(err);
        scheduleReconnect(lastError);
      });
    }, delay);
    if (reconnectTimer.unref) reconnectTimer.unref();
  }

  function handleIncomingLine(line) {
    if (!line.trim()) return;
    let msg;
    try {
      msg = parseSafeJson(line);
    } catch (error) {
      droppedCount++;
      lastError = 'Invalid JSON frame from bus: ' + (error instanceof Error ? error.message : String(error));
      log('warn', lastError);
      return;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      droppedCount++;
      return;
    }

    // Response to one of our RPC requests
    if (msg.id !== undefined && msg.method === undefined) {
      const idKey = String(msg.id);
      const pending = inflight.get(idKey);
      if (!pending) return;
      inflight.delete(idKey);
      clearTimeout(pending.timer);
      if (msg.error && typeof msg.error === 'object') {
        const err = new BusError(
          String(msg.error.code || 'error'),
          String(msg.error.detail || msg.error.message || msg.error.code || 'Bus error'),
          Boolean(msg.error.retryable)
        );
        lastError = err.message;
        pending.reject(err);
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // Host-initiated request or notification
    const method = typeof msg.method === 'string' ? msg.method : '';
    const params = (msg.params && typeof msg.params === 'object') ? msg.params : {};

    if (method === 'health') {
      if (msg.id !== undefined) {
        try {
          sendFrame({
            id: msg.id,
            result: {
              state: 'active',
              lag: 0,
              accepted: acceptedCount,
              dropped: droppedCount,
              last_error: lastError
            }
          });
        } catch { /* ignore write errors during close */ }
      }
      return;
    }

    if (method === 'shutdown') {
      if (msg.id !== undefined) {
        try { sendFrame({ id: msg.id, result: {} }); } catch { /* closing */ }
      }
      closed = true;
      clearReconnect();
      emitter.emit('shutdown', params);
      if (socket && !socket.destroyed) socket.end();
      return;
    }

    if (method === 'grants.changed') {
      if (typeof params.grant_epoch === 'number') grantEpoch = params.grant_epoch;
      if (Array.isArray(params.effective_grants)) {
        effectiveGrants = new Set(params.effective_grants.filter(g => typeof g === 'string'));
      }
      if (params.board_scope !== undefined) boardScope = params.board_scope;
      emitter.emit('grants.changed', params);
      return;
    }

    if (method === 'event') {
      acceptedCount++;
      emitter.emit('event', params);
      return;
    }

    if (method === 'ui.event') {
      emitter.emit('ui.event', params);
      return;
    }

    if (method === 'gap') {
      emitter.emit('gap', params);
      return;
    }

    if (method) {
      emitter.emit('notification', { method, params });
    }
  }

  /**
   * Send a JSON-RPC request and await its result.
   * @param {string} method
   * @param {Record<string, any>} [params]
   * @param {number} [timeoutMs]
   * @returns {Promise<any>}
   */
  function call(method, params = {}, timeoutMs = DEFAULT_RPC_TIMEOUT_MS) {
    if (!connected && method !== 'hello') {
      return Promise.reject(new BusError('unavailable', 'Not connected to Entomatica bus', true));
    }
    if (inflight.size >= MAX_INFLIGHT) {
      return Promise.reject(new BusError('busy', 'Too many in-flight bus requests', true));
    }
    const id = (method === 'hello' ? 'h' : 'r') + (++reqSeq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        inflight.delete(id);
        reject(new BusError('unavailable', method + ' timed out after ' + timeoutMs + 'ms', true));
      }, timeoutMs);
      if (timer.unref) timer.unref();
      inflight.set(id, { resolve, reject, timer });
      try {
        sendFrame({ id, method, params });
      } catch (err) {
        inflight.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  function resolveDescriptor() {
    if (fixedEndpoint && fixedToken) {
      return { v: PROTOCOL, endpoint: fixedEndpoint, token: fixedToken };
    }
    return readBusDescriptor(busFile);
  }

  async function connectOnce() {
    if (closed) return null;
    const desc = resolveDescriptor();
    if (!desc) {
      throw new BusError('unavailable', 'Entomatica bus.json not found or invalid', true);
    }

    const sock = net.createConnection(desc.endpoint);
    socket = sock;
    recvBuf = Buffer.alloc(0);

    await new Promise((resolve, reject) => {
      const onError = err => {
        sock.removeListener('connect', onConnect);
        reject(err);
      };
      const onConnect = () => {
        sock.removeListener('error', onError);
        resolve(undefined);
      };
      sock.once('error', onError);
      sock.once('connect', onConnect);
    });

    sock.on('data', chunk => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      recvBuf = recvBuf.length ? Buffer.concat([recvBuf, buf]) : buf;
      let nl;
      while ((nl = recvBuf.indexOf(0x0a)) !== -1) {
        const lineBuf = recvBuf.subarray(0, nl);
        recvBuf = recvBuf.subarray(nl + 1);
        if (lineBuf.length + 1 > MAX_FRAME_BYTES) {
          droppedCount++;
          lastError = 'Inbound bus frame exceeded 256 KiB';
          log('warn', lastError);
          sock.destroy();
          return;
        }
        handleIncomingLine(lineBuf.toString('utf8'));
      }
      if (recvBuf.length > MAX_FRAME_BYTES) {
        droppedCount++;
        lastError = 'Inbound bus frame buffer exceeded 256 KiB without newline';
        log('warn', lastError);
        sock.destroy();
      }
    });

    sock.on('error', err => {
      lastError = err.message;
      log('warn', 'Bus socket error: ' + err.message);
    });

    sock.on('close', () => {
      const wasConnected = connected;
      connected = false;
      if (socket === sock) socket = null;
      rejectAllInflight('Bus socket closed');
      if (wasConnected) emitter.emit('disconnected', { reason: lastError || 'closed' });
      scheduleReconnect(lastError || 'closed');
    });

    const nonce = crypto.randomBytes(12).toString('hex');
    const helloResult = await call('hello', {
      protocol: PROTOCOL,
      token: desc.token,
      addon_id: addonId,
      version,
      mode,
      nonce
    }, HELLO_TIMEOUT_MS);

    if (!helloResult || helloResult.protocol !== PROTOCOL || helloResult.nonce !== nonce) {
      sock.destroy();
      throw new BusError('unauthorized', 'Invalid bus hello reply', false);
    }

    connected = true;
    reconnectAttempts = 0;
    lastError = null;
    grantEpoch = typeof helloResult.grant_epoch === 'number' ? helloResult.grant_epoch : 0;
    effectiveGrants = new Set(Array.isArray(helloResult.effective_grants)
      ? helloResult.effective_grants.filter(g => typeof g === 'string') : []);
    boardScope = helloResult.board_scope ?? null;
    hostVersion = typeof helloResult.host_version === 'string' ? helloResult.host_version : '';
    dataDir = typeof helloResult.data_dir === 'string' ? helloResult.data_dir : '';

    emitter.emit('connected', helloResult);
    return helloResult;
  }

  /**
   * Start connecting to the Entomatica bus (retrying with backoff if `reconnect !== false`).
   * Resolves with the initial `hello` result once connected (or `null` if `waitForConnect: false`).
   * @param {{ waitForConnect?: boolean }} [opts]
   */
  async function start(opts = {}) {
    closed = false;
    try {
      return await connectOnce();
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (shouldReconnect && opts.waitForConnect === false) {
        scheduleReconnect(lastError);
        return null;
      }
      if (!shouldReconnect) throw err;
      scheduleReconnect(lastError);
      return null;
    }
  }

  /** Gracefully disconnect and stop reconnecting. */
  function close() {
    closed = true;
    connected = false;
    clearReconnect();
    rejectAllInflight('Client closed');
    if (socket && !socket.destroyed) {
      socket.end();
      socket.destroy();
    }
    socket = null;
  }

  /**
   * Fetch all pages of a topic snapshot for `boardId` (supports `"*"` when `board.multi` granted).
   * @param {string} boardId
   * @param {string} topic
   * @param {{ limit?: number, maxPages?: number }} [opts]
   */
  async function snapshotAll(boardId, topic, opts = {}) {
    const limit = Math.max(1, Math.min(200, opts.limit || 200));
    const maxPages = Math.max(1, opts.maxPages || 50);
    /** @type {any[]} */
    const records = [];
    /** @type {string | undefined} */
    let page;
    let cutCursor = '';
    let epoch = grantEpoch;
    for (let i = 0; i < maxPages; i++) {
      const params = { board_id: boardId, topic, limit, ...(page ? { page } : {}) };
      const res = await call('snapshot', params);
      if (Array.isArray(res?.records)) records.push(...res.records);
      if (typeof res?.cut_cursor === 'string') cutCursor = res.cut_cursor;
      if (typeof res?.grant_epoch === 'number') epoch = res.grant_epoch;
      if (!res || !res.next) break;
      page = String(res.next);
    }
    return { records, cut_cursor: cutCursor, grant_epoch: epoch };
  }

  return Object.assign(emitter, {
    start,
    close,
    call,
    snapshotAll,
    isConnected: () => connected,
    hasGrant: cap => effectiveGrants.has(cap),
    grants: () => [...effectiveGrants],
    grantEpoch: () => grantEpoch,
    boardScope: () => boardScope,
    hostVersion: () => hostVersion,
    dataDir: () => dataDir,
    stats: () => ({ accepted: acceptedCount, dropped: droppedCount, lastError }),

    // Typed Add-on Protocol v2 helpers
    boardsList: () => call('boards.list', {}),
    snapshot: (boardId, topic, opts = {}) => call('snapshot', { board_id: boardId, topic, ...opts }),
    subscribe: (boardId, topics, cursor) => call('subscribe', {
      board_id: boardId,
      topics,
      ...(cursor ? { cursor } : {})
    }),
    unsubscribe: stream => call('unsubscribe', { stream }),
    ack: (stream, seq) => call('ack', { stream, seq }),
    health: () => call('health', {}),
    announceSurface: webUrl => call('control.announce_surface', { web_url: webUrl }),

    // On-demand inspection (`inspect.ondemand`)
    inspectConversation: params => call('inspect.conversation', params),
    inspectTerminal: params => call('inspect.terminal', params),
    inspectTool: params => call('inspect.tool', params),
    inspectFileDiff: params => call('inspect.file_diff', params),
    inspectFileHistory: params => call('inspect.file_history', params),
    inspectActivityReplay: params => call('inspect.activity_replay', params),

    // Actions (`action.focus`)
    focusSession: params => call('focus.session', params),
    focusFile: params => call('focus.file', params),
    openUrl: params => call('open.url', params),

    // UI surfaces (`ui.slots`, `ui.panel`)
    uiSlotUpdate: params => call('ui.slot.update', params),
    uiPanelPost: params => call('ui.panel.post', params)
  });
}

module.exports = {
  createBusClient,
  readBusDescriptor,
  defaultBusFile,
  entomaticaHome,
  parseSafeJson,
  BusError,
  PROTOCOL,
  MAX_FRAME_BYTES,
  MAX_INFLIGHT
};
