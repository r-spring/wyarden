// @ts-check
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const PROTOCOL_VERSION = 2;
const EVENT_VERSION = 1;
const MAX_FRAME_BYTES = 262144;
const MAX_BUS_FILE_BYTES = 65536;
const MAX_IN_FLIGHT = 64;
const HELLO_TIMEOUT_MS = 5000;
const RPC_TIMEOUT_MS = 15000;
const DEFAULT_RECONNECT_MS = 2000;
const MAX_BACKOFF_MS = 30000;
const MAX_TOKENS = 1e9;
const MAX_TRACKED_TASKS = 4096;
const MAX_TRACKED_PROCS = 8192;

const AGENT_KINDS = new Set(['claude', 'codex', 'grok', 'antigravity', 'gemini']);
const PROC_KINDS = new Set([
  'asks', 'provider', 'test', 'build', 'server', 'git', 'install',
  'mcp', 'browser', 'search', 'script', 'shell', 'session', 'other'
]);
const TERMINAL_PROC_STATES = new Set(['ended', 'exited', 'stopped', 'killed', 'failed', 'terminated']);
const TERMINAL_AGENT_STATES = new Set(['completed', 'failed', 'interrupted']);
const ACTIVITY_VARIANTS = new Set(['agent', 'call', 'resource', 'clash', 'context']);
const RESOURCE_KIND_MAP = {
  file: 'file',
  dir: 'dir',
  url: 'url',
  mcp: 'mcp-resource',
  search: 'search',
  'mcp-resource': 'mcp-resource'
};
const RESOURCE_OP_MAP = {
  read: 'read',
  write: 'write',
  search: 'search',
  call: 'unknown',
  unknown: 'unknown'
};

/**
 * @param {string} [home]
 * @returns {string}
 */
function busFilePath(home) {
  return path.join(home || path.join(os.homedir(), '.entomatica'), 'addons', 'bus.json');
}

/**
 * @param {string} [file]
 * @returns {{ v: 2, endpoint: string, token: string }}
 */
function readBusInfo(file) {
  const target = file || busFilePath();
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error('entomatica bus: bus.json must be a regular file');
  }
  if (stat.size <= 0 || stat.size > MAX_BUS_FILE_BYTES) {
    throw new Error('entomatica bus: bus.json has invalid size');
  }
  const raw = fs.readFileSync(target, 'utf8');
  const info = JSON.parse(raw);
  if (!info || typeof info !== 'object' || Array.isArray(info)) {
    throw new Error('entomatica bus: bus.json must be an object');
  }
  if (info.v !== PROTOCOL_VERSION) {
    throw new Error('entomatica bus: unsupported bus.json version');
  }
  if (typeof info.endpoint !== 'string' || !info.endpoint || info.endpoint.includes('\0')) {
    throw new Error('entomatica bus: invalid endpoint in bus.json');
  }
  if (typeof info.token !== 'string' || !info.token || info.token.includes('\0')) {
    throw new Error('entomatica bus: invalid token in bus.json');
  }
  return { v: 2, endpoint: info.endpoint, token: info.token };
}

/**
 * @param {string} endpoint
 * @returns {string}
 */
function pipePath(endpoint) {
  if (typeof endpoint !== 'string' || !endpoint || endpoint.includes('\0')) {
    throw new Error('entomatica bus: invalid endpoint');
  }
  if (process.platform === 'win32') {
    if (/^\\\\\.\\pipe\\/i.test(endpoint)) return endpoint;
    if (!/[\\/]/.test(endpoint)) return '\\\\.\\pipe\\' + endpoint;
  }
  return endpoint;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function cleanSegment(value) {
  return String(value ?? '0').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 48) || '0';
}

/**
 * @param {string} boardId
 * @param {string | number} taskId
 * @returns {string}
 */
function sessionIdFor(boardId, taskId) {
  return `ent-${cleanSegment(boardId)}-${cleanSegment(taskId)}`.slice(0, 128);
}

/**
 * @param {unknown} value
 * @returns {number | undefined}
 */
function tokenCount(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < MAX_TOKENS
    ? value
    : undefined;
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function metricValue(value) {
  if (value && typeof value === 'object' && 'value' in value) {
    const v = /** @type {{ value?: unknown }} */ (value).value;
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
  }
  return null;
}

/**
 * @param {any} map
 * @param {string} key
 * @param {any} value
 * @param {number} max
 */
function setBounded(map, key, value, max) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
}

/**
 * @param {any} record
 * @returns {string | null}
 */
function detectActivityVariant(record) {
  if (!record || typeof record !== 'object') return null;
  const tag = record.variant || record.type || record.event;
  if (typeof tag === 'string' && ACTIVITY_VARIANTS.has(tag)) return tag;
  const body = record.data && typeof record.data === 'object' ? record.data : record;
  if (Array.isArray(body.task_ids) && body.resource_target) return 'clash';
  if (body.used_tokens !== undefined && body.limit_tokens !== undefined) return 'context';
  if (body.phase !== undefined && body.call_id !== undefined) return 'call';
  if (body.target !== undefined && body.op !== undefined) return 'resource';
  if (body.role !== undefined || (body.parent !== undefined && body.steps !== undefined)) return 'agent';
  return null;
}

/**
 * @param {any} value
 * @param {string} fallback
 * @returns {string}
 */
function normalizeAgent(value, fallback) {
  if (typeof value === 'string' && AGENT_KINDS.has(value)) return value;
  return AGENT_KINDS.has(fallback) ? fallback : 'claude';
}

/**
 * @typedef {{
 *   now?: () => number,
 *   providerOf?: (boardId: string, taskId: string | number) => string | undefined,
 *   rememberProvider?: (boardId: string, taskId: string | number, provider: string) => void,
 *   seenProcesses?: Set<string>
 * }} TranslateContext
 */

/**
 * Translate a single Entomatica Bus v2 `event` notification payload into normalized Wyarden events.
 * @param {any} params
 * @param {TranslateContext} [ctx]
 * @returns {Array<Record<string, any>>}
 */
function translateBusEvent(params, ctx = {}) {
  if (!params || typeof params !== 'object') return [];
  const topic = typeof params.topic === 'string' ? params.topic : '';
  const op = params.op === 'delete' ? 'delete' : 'upsert';
  const boardId = typeof params.board_id === 'string' && params.board_id ? params.board_id : 'default';
  const record = params.record && typeof params.record === 'object' ? params.record : null;
  if (!record) return [];

  const now = typeof ctx.now === 'function' ? ctx.now() : Date.now();
  const baseTime = typeof record.at === 'number' && Number.isFinite(record.at)
    ? record.at
    : typeof record.updated === 'number' && Number.isFinite(record.updated)
      ? (record.updated < 1e12 ? record.updated * 1000 : record.updated)
      : now;

  if (topic === 'board.tasks') {
    const taskId = record.id ?? record.task_id;
    if (taskId === undefined || taskId === null || taskId === '') return [];
    const provider = typeof record.provider === 'string' && AGENT_KINDS.has(record.provider)
      ? record.provider
      : normalizeAgent(ctx.providerOf?.(boardId, taskId), 'claude');
    if (typeof record.provider === 'string' && AGENT_KINDS.has(record.provider)) {
      ctx.rememberProvider?.(boardId, taskId, record.provider);
    }
    const task = {
      id: taskId,
      ...(record.title !== undefined && { title: String(record.title).slice(0, 120) }),
      ...(record.state !== undefined && { state: String(record.state) }),
      ...(record.attempt !== undefined && { attempt: record.attempt }),
      ...(record.parent !== undefined && { parent: record.parent }),
      ...(Array.isArray(record.needs) && { needs: record.needs }),
      provider,
      ...(record.model !== undefined && { model: String(record.model).slice(0, 120) }),
      ...(record.effort !== undefined && { effort: String(record.effort).slice(0, 120) }),
      ...(record.place !== undefined && { place: record.place }),
      ...(record.attention !== undefined && { attention: record.attention }),
      ...(record.line !== undefined && { line: String(record.line).slice(0, 240) }),
      ...(record.worktree !== undefined && { worktree: record.worktree }),
      ...(record.branch !== undefined && { branch: record.branch }),
      ...(record.flag !== undefined && { flag: record.flag }),
      ...(record.created !== undefined && { created: record.created }),
      ...(record.began !== undefined && { began: record.began }),
      ...(record.updated !== undefined && { updated: record.updated }),
      ...(record.turned !== undefined && { turned: record.turned }),
      ...(record.grade !== undefined && { grade: record.grade }),
      ...(record.has_checks !== undefined && { has_checks: Boolean(record.has_checks) }),
      ...(record.checks !== undefined && { checks: record.checks }),
      ...(record.goal_mode !== undefined && { goal_mode: Boolean(record.goal_mode) }),
      ...(record.swarm_mode !== undefined && { swarm_mode: Boolean(record.swarm_mode) })
    };
    return [{
      v: EVENT_VERSION,
      t: baseTime,
      ev: 'task.update',
      src: 'entomatica',
      grade: 'exact',
      op,
      boardId,
      taskId,
      agent: provider,
      session: sessionIdFor(boardId, taskId),
      task
    }];
  }

  if (topic === 'board.processes') {
    const taskId = record.task_id;
    const procId = record.id;
    if (taskId === undefined || taskId === null || typeof procId !== 'string' || !procId) return [];
    const agent = normalizeAgent(ctx.providerOf?.(boardId, taskId), record.provider);
    const kind = typeof record.kind === 'string' && PROC_KINDS.has(record.kind) ? record.kind : 'other';
    const procKey = `${boardId}:${taskId}:${procId}`;
    const ended = op === 'delete' || record.ended != null || TERMINAL_PROC_STATES.has(String(record.state || ''));
    let ev = 'process.start';
    if (ended) {
      ev = 'process.end';
      ctx.seenProcesses?.delete(procKey);
    } else if (ctx.seenProcesses?.has(procKey) || record.phase === 'update') {
      ev = 'process.update';
    } else if (ctx.seenProcesses) {
      ctx.seenProcesses.add(procKey);
      if (ctx.seenProcesses.size > MAX_TRACKED_PROCS) {
        ctx.seenProcesses.delete(ctx.seenProcesses.values().next().value);
      }
    }
    const t = ev === 'process.end' && Number.isFinite(record.ended)
      ? record.ended
      : Number.isFinite(record.started)
        ? record.started
        : baseTime;
    const proc = {
      id: procId,
      parent: typeof record.parent === 'string' ? record.parent : null,
      pid: Number.isInteger(record.pid) ? record.pid : null,
      program: typeof record.program === 'string' ? record.program.slice(0, 120) : '',
      kind,
      doing: typeof record.doing === 'string' ? record.doing.slice(0, 240) : '',
      command: typeof record.command === 'string' ? record.command.slice(0, 400) : '',
      state: ended ? (typeof record.state === 'string' && record.state !== 'running' ? record.state : 'ended') : (typeof record.state === 'string' ? record.state : 'running'),
      started: Number.isFinite(record.started) ? record.started : null,
      ended: Number.isFinite(record.ended) ? record.ended : null,
      exit: record.exit ?? null,
      task_id: taskId,
      attempt: record.attempt ?? 1,
      watched: Boolean(record.watched),
      shared: Boolean(record.shared)
    };
    return [{
      v: EVENT_VERSION,
      t,
      ev,
      src: 'entomatica',
      grade: 'exact',
      op,
      boardId,
      taskId,
      agent,
      session: sessionIdFor(boardId, taskId),
      proc
    }];
  }

  if (topic === 'board.activity') {
    const variant = detectActivityVariant(record);
    if (!variant) return [];
    const payload = record.data && typeof record.data === 'object' ? record.data : record;

    if (variant === 'clash') {
      const target = typeof payload.resource_target === 'string' ? payload.resource_target : '';
      const taskIds = Array.isArray(payload.task_ids) ? payload.task_ids : [];
      if (!target) return [];
      const primaryTask = taskIds.length ? taskIds[0] : 'board';
      const agent = normalizeAgent(ctx.providerOf?.(boardId, primaryTask), 'claude');
      const t = Number.isFinite(payload.last_at) ? payload.last_at : Number.isFinite(payload.first_at) ? payload.first_at : baseTime;
      return [{
        v: EVENT_VERSION,
        t,
        ev: 'clash.update',
        src: 'entomatica',
        grade: 'exact',
        op,
        boardId,
        resourceTarget: target,
        taskIds,
        clashOp: typeof payload.op === 'string' ? payload.op : 'write',
        firstAt: Number.isFinite(payload.first_at) ? payload.first_at : null,
        lastAt: Number.isFinite(payload.last_at) ? payload.last_at : null,
        agent,
        session: sessionIdFor(boardId, primaryTask)
      }];
    }

    const taskId = payload.task_id ?? record.task_id;
    if (taskId === undefined || taskId === null || taskId === '') return [];
    const agent = normalizeAgent(payload.provider, ctx.providerOf?.(boardId, taskId) || 'claude');
    const session = sessionIdFor(boardId, taskId);

    if (variant === 'agent') {
      if (typeof payload.id !== 'string' || !payload.id) return [];
      const state = typeof payload.state === 'string' ? payload.state : 'running';
      const stopping = op === 'delete' || TERMINAL_AGENT_STATES.has(state);
      const t = stopping && Number.isFinite(payload.ended)
        ? payload.ended
        : Number.isFinite(payload.updated)
          ? payload.updated
          : Number.isFinite(payload.started)
            ? payload.started
            : baseTime;
      if (stopping) {
        const ms = Number.isFinite(payload.ended) && Number.isFinite(payload.started)
          ? Math.max(0, payload.ended - payload.started)
          : undefined;
        return [{
          v: EVENT_VERSION,
          t,
          ev: 'subagent.stop',
          src: 'entomatica',
          grade: 'exact',
          agent,
          session,
          sub: payload.id,
          ...(typeof payload.role === 'string' && { type: payload.role }),
          ...(Number.isFinite(payload.steps) && { calls: payload.steps }),
          ...(ms !== undefined && { ms }),
          ok: state === 'completed' ? true : state === 'failed' ? false : null,
          state
        }];
      }
      return [{
        v: EVENT_VERSION,
        t,
        ev: 'subagent.start',
        src: 'entomatica',
        grade: 'exact',
        agent,
        session,
        sub: payload.id,
        ...(typeof payload.role === 'string' && { type: payload.role }),
        ...(typeof payload.parent === 'string' && payload.parent && { parentCall: payload.parent }),
        ...(typeof payload.model === 'string' && payload.model && { model: payload.model }),
        ...(typeof payload.effort === 'string' && payload.effort && { effort: payload.effort }),
        ...(typeof payload.title === 'string' && payload.title && { title: payload.title.slice(0, 120) }),
        ...(typeof payload.doing === 'string' && payload.doing && { doing: payload.doing.slice(0, 240) }),
        ...(Number.isFinite(payload.depth) && { depth: payload.depth }),
        ...(Number.isFinite(payload.steps) && { steps: payload.steps }),
        state
      }];
    }

    if (variant === 'call') {
      if (typeof payload.call_id !== 'string' || !payload.call_id) return [];
      const phase = payload.phase === 'end' || payload.phase === 'error' ? payload.phase : 'start';
      const isMcp = payload.kind === 'mcp' || (typeof payload.server === 'string' && payload.server.length > 0);
      const toolName = typeof payload.name === 'string' && payload.name ? payload.name : 'unknown';
      const serverName = typeof payload.server === 'string' && payload.server ? payload.server : 'mcp';
      const t = Number.isFinite(payload.at) ? payload.at : baseTime;
      const by = typeof payload.agent_id === 'string' && payload.agent_id ? payload.agent_id : undefined;
      if (phase === 'start') {
        return [{
          v: EVENT_VERSION,
          t,
          ev: isMcp ? 'mcp.start' : 'tool.start',
          src: 'entomatica',
          grade: 'exact',
          agent,
          session,
          call: payload.call_id,
          ...(isMcp ? { server: serverName, tool: toolName } : { tool: toolName }),
          ...(by && { by })
        }];
      }
      const ok = phase !== 'error';
      return [{
        v: EVENT_VERSION,
        t,
        ev: isMcp ? 'mcp.end' : 'tool.end',
        src: 'entomatica',
        grade: 'exact',
        agent,
        session,
        call: payload.call_id,
        ...(isMcp ? { server: serverName, tool: toolName } : { tool: toolName }),
        ok,
        ...(Number.isFinite(payload.duration_ms) && { ms: payload.duration_ms }),
        ...(phase === 'error' && { error: typeof payload.summary === 'string' && payload.summary ? payload.summary.slice(0, 200) : 'failed' }),
        ...(by && { by })
      }];
    }

    if (variant === 'resource') {
      const kind = RESOURCE_KIND_MAP[String(payload.kind || '')];
      if (!kind) return [];
      const resOp = RESOURCE_OP_MAP[String(payload.op || '')] || 'unknown';
      const target = typeof payload.target === 'string' ? payload.target : '';
      const t = Number.isFinite(payload.at) ? payload.at : baseTime;
      /** @type {Record<string, any>} */
      const evt = {
        v: EVENT_VERSION,
        t,
        ev: 'resource.touch',
        src: 'entomatica',
        grade: 'exact',
        agent,
        session,
        kind,
        op: resOp,
        ...(typeof payload.call_id === 'string' && payload.call_id && { call: payload.call_id })
      };
      if (kind === 'url') {
        evt.url = target;
      } else if (kind === 'file' || kind === 'dir') {
        if (payload.outside_workspace) {
          evt.path = {
            outside: true,
            name: path.posix.basename(target.replace(/\\/g, '/')) || '?',
            ...(target && { path: target })
          };
        } else {
          evt.path = target;
        }
      } else if (kind === 'mcp-resource') {
        evt.server = target || 'mcp';
      }
      return [evt];
    }

    if (variant === 'context') {
      const context = tokenCount(payload.used_tokens);
      const contextMax = tokenCount(payload.limit_tokens);
      if (context === undefined && contextMax === undefined) return [];
      return [{
        v: EVENT_VERSION,
        t: baseTime,
        ev: 'session.info',
        src: 'entomatica',
        grade: 'exact',
        agent,
        session,
        ...(context !== undefined && { context }),
        ...(contextMax !== undefined && { contextMax }),
        ...(typeof payload.percent === 'number' && Number.isFinite(payload.percent) && { percent: payload.percent }),
        ...(typeof payload.cue === 'string' && { cue: payload.cue })
      }];
    }
  }

  if (topic === 'telemetry.usage') {
    const inner = record.record && typeof record.record === 'object' ? record.record : record;
    const taskId = record.task_id ?? inner.task_id;
    if (taskId === undefined || taskId === null || taskId === '') return [];
    const input = metricValue(inner.input);
    const cacheRead = metricValue(inner.cache_read);
    const cacheWrite = metricValue(inner.cache_write);
    const output = metricValue(inner.output);
    const reasoning = metricValue(inner.reasoning);
    const contextRaw = input !== null ? Math.round(input) : null;
    const context = tokenCount(contextRaw);
    if (context === undefined) return [];
    const agent = normalizeAgent(ctx.providerOf?.(boardId, taskId), 'claude');
    return [{
      v: EVENT_VERSION,
      t: baseTime,
      ev: 'session.info',
      src: 'entomatica',
      grade: 'exact',
      agent,
      session: sessionIdFor(boardId, taskId),
      context,
      usage: {
        input,
        cache_read: cacheRead,
        cache_write: cacheWrite,
        output,
        reasoning,
        reasoning_ms: metricValue(inner.reasoning_ms),
        elapsed_ms: metricValue(inner.elapsed_ms),
        tool_wait_ms: metricValue(inner.tool_wait_ms)
      }
    }];
  }

  return [];
}

/**
 * @typedef {{
 *   addonId?: string,
 *   version?: string,
 *   mode?: 'bundle' | 'companion' | 'hybrid',
 *   busFile?: string,
 *   endpoint?: string,
 *   token?: string,
 *   onEvent?: (event: Record<string, any>, raw: any) => void,
 *   onState?: (state: string, detail?: any) => void,
 *   onGrantsChanged?: (params: any) => void,
 *   onGap?: (params: any) => void,
 *   onSlotEvent?: (params: any) => void,
 *   onPanelMessage?: (params: any) => void,
 *   reconnectMs?: number
 * }} AdapterOptions
 */

/**
 * Create a zero-dependency Entomatica Bus v2 client over named pipe (Windows) or Unix socket (POSIX).
 * @param {AdapterOptions} [options]
 */
function createEntomaticaAdapter(options = {}) {
  const addonId = options.addonId || 'wyarden.monitor-3d';
  const version = options.version || '2.0.0';
  const mode = options.mode || 'companion';
  const reconnectBaseMs = options.reconnectMs === 0
    ? 0
    : Number.isFinite(options.reconnectMs) && /** @type {number} */ (options.reconnectMs) > 0
      ? /** @type {number} */ (options.reconnectMs)
      : DEFAULT_RECONNECT_MS;

  /** @type {net.Socket | null} */
  let socket = null;
  /** @type {Buffer} */
  let buf = Buffer.alloc(0);
  /** @type {Map<string, { resolve: (value: any) => void, reject: (err: Error) => void, timer: ReturnType<typeof setTimeout> }>} */
  const pending = new Map();
  let nextId = 1;
  let state = 'disconnected';
  let closed = false;
  let revoked = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let reconnectTimer = null;
  let backoffMs = reconnectBaseMs;

  let accepted = 0;
  let dropped = 0;
  let lastError = '';
  let grantEpoch = 0;
  /** @type {string[]} */
  let effectiveGrants = [];
  /** @type {any} */
  let boardScope = null;
  /** @type {any[]} */
  let boards = [];
  /** @type {any} */
  let uiHost = null;
  let hostVersion = '';

  const taskProviders = new Map();
  /** @type {Set<string>} */
  const seenProcesses = new Set();

  /** @type {TranslateContext} */
  const translateCtx = {
    providerOf: (boardId, taskId) => taskProviders.get(`${boardId}:${taskId}`),
    rememberProvider: (boardId, taskId, provider) => setBounded(taskProviders, `${boardId}:${taskId}`, provider, MAX_TRACKED_TASKS),
    seenProcesses
  };

  /**
   * @param {string} next
   * @param {any} [detail]
   */
  function setState(next, detail) {
    if (state === next) return;
    state = next;
    safeCall(() => options.onState?.(next, detail));
  }

  /** @param {() => void} fn */
  function safeCall(fn) {
    try {
      fn();
    } catch (err) {
      dropped++;
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  /** @param {Error} err */
  function rejectAllPending(err) {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(err);
    }
  }

  function clearReconnect() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function scheduleReconnect() {
    if (closed || revoked || reconnectBaseMs <= 0 || reconnectTimer) return;
    const delay = Math.min(backoffMs, MAX_BACKOFF_MS);
    backoffMs = Math.min(delay * 2, MAX_BACKOFF_MS);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (closed || revoked) return;
      adapter.connect().catch(err => {
        lastError = err instanceof Error ? err.message : String(err);
        scheduleReconnect();
      });
    }, delay);
    reconnectTimer.unref?.();
  }

  /** @param {Record<string, any>} obj */
  function sendRaw(obj) {
    if (!socket || socket.destroyed) {
      throw new Error('entomatica bus: not connected');
    }
    const line = JSON.stringify(obj) + '\n';
    if (Buffer.byteLength(line, 'utf8') > MAX_FRAME_BYTES) {
      throw new Error(`entomatica bus: outbound frame exceeds ${MAX_FRAME_BYTES} bytes`);
    }
    socket.write(line, 'utf8');
  }

  /**
   * @param {string} method
   * @param {Record<string, any>} params
   * @param {number} [timeoutMs]
   * @returns {Promise<any>}
   */
  function request(method, params, timeoutMs = RPC_TIMEOUT_MS) {
    if (closed) return Promise.reject(new Error('entomatica bus: adapter is closed'));
    if (!socket || socket.destroyed) return Promise.reject(new Error('entomatica bus: not connected'));
    if (pending.size >= MAX_IN_FLIGHT) return Promise.reject(new Error('entomatica bus: too many in-flight requests'));
    const id = 'r' + (nextId++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`entomatica bus: ${method} timed out`));
      }, timeoutMs);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer });
      try {
        sendRaw({ id, method, params });
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  function healthReport() {
    return {
      state: revoked ? 'stale' : state === 'connected' ? 'active' : 'paused',
      lag: 0,
      accepted,
      dropped,
      last_error: lastError || null
    };
  }

  /** @param {any} msg */
  function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      dropped++;
      lastError = 'invalid message envelope';
      return;
    }

    if (msg.id !== undefined) {
      if (msg.method === 'health') {
        try {
          sendRaw({ id: msg.id, result: healthReport() });
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }
        return;
      }
      if (msg.method === 'shutdown') {
        try {
          sendRaw({ id: msg.id, result: {} });
        } catch {}
        adapter.close();
        return;
      }
      const key = String(msg.id);
      const entry = pending.get(key);
      if (!entry) return;
      pending.delete(key);
      clearTimeout(entry.timer);
      if (msg.error && typeof msg.error === 'object') {
        /** @type {Error & { code?: string, retryable?: boolean, detail?: string }} */
        const err = new Error(String(msg.error.detail || msg.error.code || 'rpc error'));
        err.code = typeof msg.error.code === 'string' ? msg.error.code : 'unknown';
        err.retryable = Boolean(msg.error.retryable);
        if (typeof msg.error.detail === 'string') err.detail = msg.error.detail;
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    const method = msg.method;
    const params = msg.params;
    if (typeof method !== 'string') return;

    if (method === 'event') {
      accepted++;
      const translated = translateBusEvent(params, translateCtx);
      for (const evt of translated) {
        safeCall(() => options.onEvent?.(evt, params));
      }
      return;
    }

    if (method === 'grants.changed') {
      if (params && typeof params === 'object') {
        if (Number.isInteger(params.grant_epoch)) grantEpoch = params.grant_epoch;
        if (Array.isArray(params.effective_grants)) effectiveGrants = params.effective_grants.slice();
        if (params.board_scope !== undefined) boardScope = params.board_scope;
        if (params.reason === 'revoked') {
          revoked = true;
          seenProcesses.clear();
          clearReconnect();
          setState('revoked', params);
        }
      }
      safeCall(() => options.onGrantsChanged?.(params));
      return;
    }

    if (method === 'gap') {
      safeCall(() => options.onGap?.(params));
      return;
    }

    if (method === 'shutdown') {
      adapter.close();
      return;
    }

    if (method === 'ui.event' && params && typeof params === 'object') {
      if (params.source_type === 'slot') {
        safeCall(() => options.onSlotEvent?.(params));
      } else if (params.source_type === 'panel') {
        safeCall(() => options.onPanelMessage?.(params));
      }
    }
  }

  /** @param {Buffer} chunk */
  function onData(chunk) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (true) {
      const nl = buf.indexOf(0x0a);
      if (nl === -1) break;
      const frameLen = nl + 1;
      const lineBuf = buf.subarray(0, nl);
      buf = buf.subarray(frameLen);
      if (frameLen > MAX_FRAME_BYTES) {
        dropped++;
        lastError = `frame exceeds ${MAX_FRAME_BYTES} bytes`;
        socket?.destroy(new Error(`entomatica bus: ${lastError}`));
        return;
      }
      const trimmedLen = lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === 0x0d
        ? lineBuf.length - 1
        : lineBuf.length;
      if (trimmedLen === 0) continue;
      let parsed;
      try {
        parsed = JSON.parse(lineBuf.subarray(0, trimmedLen).toString('utf8'));
      } catch {
        dropped++;
        lastError = 'invalid JSON frame';
        continue;
      }
      handleMessage(parsed);
    }
    if (buf.length >= MAX_FRAME_BYTES) {
      dropped++;
      lastError = `frame exceeds ${MAX_FRAME_BYTES} bytes`;
      socket?.destroy(new Error(`entomatica bus: ${lastError}`));
    }
  }

  function disconnectSocket(err) {
    const active = socket;
    socket = null;
    buf = Buffer.alloc(0);
    if (active && !active.destroyed) active.destroy();
    rejectAllPending(err || new Error('entomatica bus: disconnected'));
  }

  const adapter = {
    get state() { return state; },
    get grantEpoch() { return grantEpoch; },
    get effectiveGrants() { return effectiveGrants.slice(); },
    get boardScope() { return boardScope; },
    get boards() { return boards.slice(); },
    get uiHost() { return uiHost; },
    get hostVersion() { return hostVersion; },
    health: healthReport,
    request,

    /** @returns {Promise<any>} */
    async connect() {
      if (closed) throw new Error('entomatica bus: adapter is closed');
      if (revoked) throw new Error('entomatica bus: grants revoked');
      if (state === 'connected' && socket && !socket.destroyed) return null;

      clearReconnect();
      const info = options.endpoint && options.token
        ? { endpoint: options.endpoint, token: options.token }
        : readBusInfo(options.busFile);
      const target = pipePath(info.endpoint);

      disconnectSocket(new Error('entomatica bus: reconnecting'));
      setState('connecting');

      const sock = net.createConnection(target);
      socket = sock;
      buf = Buffer.alloc(0);

      await new Promise((resolve, reject) => {
        const onConnect = () => {
          sock.removeListener('error', onInitialError);
          resolve(undefined);
        };
        /** @param {Error} err */
        const onInitialError = err => {
          sock.removeListener('connect', onConnect);
          if (socket === sock) socket = null;
          setState('disconnected', err.message);
          reject(err);
        };
        sock.once('connect', onConnect);
        sock.once('error', onInitialError);
      });

      sock.on('data', onData);
      sock.on('error', err => {
        lastError = err.message;
      });
      sock.on('close', () => {
        if (socket !== sock) return;
        socket = null;
        buf = Buffer.alloc(0);
        rejectAllPending(new Error('entomatica bus: connection closed'));
        if (!closed && !revoked) {
          setState('disconnected');
          scheduleReconnect();
        }
      });

      const nonce = crypto.randomBytes(16).toString('hex');
      let result;
      try {
        result = await request('hello', {
          protocol: PROTOCOL_VERSION,
          token: info.token,
          addon_id: addonId,
          version,
          mode,
          nonce
        }, HELLO_TIMEOUT_MS);
      } catch (err) {
        disconnectSocket(err instanceof Error ? err : new Error(String(err)));
        if (!closed && !revoked) {
          setState('disconnected');
          scheduleReconnect();
        }
        throw err;
      }

      const expected = Buffer.from(nonce, 'utf8');
      const got = typeof result?.nonce === 'string' ? Buffer.from(result.nonce, 'utf8') : Buffer.alloc(0);
      if (result?.protocol !== PROTOCOL_VERSION || got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) {
        const err = new Error('entomatica bus: invalid hello nonce echo');
        disconnectSocket(err);
        if (!closed && !revoked) setState('disconnected');
        throw err;
      }

      grantEpoch = Number.isInteger(result.grant_epoch) ? result.grant_epoch : 0;
      effectiveGrants = Array.isArray(result.effective_grants) ? result.effective_grants.slice() : [];
      boardScope = result.board_scope ?? null;
      boards = Array.isArray(result.boards) ? result.boards.slice() : [];
      uiHost = result.ui_host ?? null;
      hostVersion = typeof result.host_version === 'string' ? result.host_version : '';
      backoffMs = reconnectBaseMs;
      setState('connected', result);
      return result;
    },

    boardsList: () => request('boards.list', {}),
    /**
     * @param {string} boardId
     * @param {string[]} topics
     * @param {string} [cursor]
     */
    subscribe: (boardId, topics, cursor) => request(
      'subscribe',
      cursor !== undefined ? { board_id: boardId, topics, cursor } : { board_id: boardId, topics }
    ),
    /** @param {string} stream */
    unsubscribe: stream => request('unsubscribe', { stream }),
    /**
     * @param {string} boardId
     * @param {string} topic
     * @param {{ page?: string, limit?: number }} [opts]
     */
    snapshot: (boardId, topic, opts = {}) => request('snapshot', {
      board_id: boardId,
      topic,
      ...(opts.page !== undefined && { page: opts.page }),
      ...(opts.limit !== undefined && { limit: opts.limit })
    }),
    /**
     * @param {string} stream
     * @param {number} seq
     */
    ack: (stream, seq) => request('ack', { stream, seq }),
    /** @param {Record<string, any>} params */
    inspectConversation: params => request('inspect.conversation', params),
    /** @param {Record<string, any>} params */
    inspectTerminal: params => request('inspect.terminal', params),
    /** @param {Record<string, any>} params */
    inspectTool: params => request('inspect.tool', params),
    /** @param {Record<string, any>} params */
    inspectFileDiff: params => request('inspect.file_diff', params),
    /** @param {Record<string, any>} params */
    focusSession: params => request('focus.session', params),
    /** @param {Record<string, any>} params */
    focusFile: params => request('focus.file', params),
    /**
     * @param {string} slotId
     * @param {Record<string, any>} descriptor
     */
    updateSlot: (slotId, descriptor) => request('ui.slot.update', { slot_id: slotId, descriptor }),
    /**
     * @param {string} panelId
     * @param {Record<string, any>} message
     */
    postPanel: (panelId, message) => request('ui.panel.post', { panel_id: panelId, message }),

    close() {
      if (closed) return;
      closed = true;
      clearReconnect();
      disconnectSocket(new Error('entomatica bus: adapter closed'));
      setState('closed');
    }
  };

  return adapter;
}

module.exports = {
  createEntomaticaAdapter,
  busFilePath,
  readBusInfo,
  pipePath,
  translateBusEvent,
  MAX_FRAME_BYTES
};
