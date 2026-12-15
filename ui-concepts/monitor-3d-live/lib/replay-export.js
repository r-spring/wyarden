// @ts-check
/* Wyarden 3D monitor: timeline markers and redacted `.wyarden-replay.json` bundle export/import.
 *
 * Enforces the strict privacy boundary of docs/monitor-3d/02-live-signals.md section 13:
 *   - Every event is validated through `media/model.js` `Model.validate` and rebuilt from an
 *     allowlist of redacted canonical fields (never raw prompts, command lines, tool outputs,
 *     thinking text, or absolute local paths).
 *   - On import (`parseReplayBundle`), non-object JSON, prototype pollution keys, oversized files
 *     (> 32 MiB), oversized event lists (> 20000), and invalid events are refused; any unknown
 *     fields are stripped.
 */
'use strict';

const contract = require('./contract.js');
const Model = require('../media/model.js');

const BUNDLE_VERSION = 1;
const BUNDLE_KIND = 'wyarden-replay';
const MAX_EVENTS = 20000;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_MARKERS = 200;
const TITLE_MAX = 80;
const WRITER_CAP = 2000;
const CALL_CAP = 2000;

const AGENTS = new Set(contract.AGENTS);
const EVENTS = new Set(Model.EVENTS);
const CLASSES = new Set(['read', 'edit', 'search', 'execute', 'fetch', 'agent', 'ask', 'mcp', 'other']);
const TOUCH_KINDS = new Set(Model.TOUCH_KINDS);
const OPS = new Set(Model.OPS);
const WHYS = new Set(Model.WHYS);
const ANSWERS = new Set(['unknown', 'refused', 'answered', 'allowed']);
const OUTCOMES = new Set(Model.OUTCOMES);
const ERRORS = new Set(['tool_error', 'interrupted', 'denied']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MARKER_PRIORITY = Object.freeze({ clash: 0, failed: 1, wait: 2, subagent: 3 });

const WS_RE = /^[A-Za-z0-9_-]{0,80}$/;
const HASH_RE = /^[0-9a-f]{8}$/;
const SCHEME_RE = /^[a-z][a-z0-9+.-]{0,31}$/;
const SRC_KIND_RE = /^[a-z]{2,20}$/;
const HOME_STAND_IN = '/home';

/** @param {unknown} value */
function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** @param {unknown} value */
function hasForbiddenOwnKeys(value) {
  if (!value || typeof value !== 'object') return false;
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
  }
  return false;
}

/**
 * Iterative bounded check for prototype-pollution keys anywhere in an in-memory value.
 * @param {unknown} root
 */
function hasForbiddenKeysDeep(root) {
  /** @type {unknown[]} */
  const stack = [root];
  const seen = new Set();
  let steps = 0;
  while (stack.length && steps++ < 100000) {
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object') continue;
    if (seen.has(cur)) continue;
    seen.add(cur);
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i++) {
        const val = cur[i];
        if (val !== null && typeof val === 'object') stack.push(val);
      }
      continue;
    }
    if (hasForbiddenOwnKeys(cur)) return true;
    for (const key of Object.keys(cur)) {
      const val = /** @type {Record<string, unknown>} */ (cur)[key];
      if (val !== null && typeof val === 'object') stack.push(val);
    }
  }
  return stack.length > 0;
}

/** @param {unknown} value */
function sanitizeSrc(value) {
  if (typeof value !== 'string' || !value || value.length > 100) return null;
  const cut = value.indexOf(':');
  if (cut < 1 || cut === value.length - 1) {
    return contract.safeName(value) === value ? value : null;
  }
  const kind = value.slice(0, cut);
  const rest = value.slice(cut + 1);
  if (!SRC_KIND_RE.test(kind)) return null;
  return contract.safeName(rest) === rest ? value : null;
}

/** @param {unknown} value @param {boolean} [rejectOutsidePath] */
function sanitizePath(value, rejectOutsidePath = false) {
  if (typeof value === 'string') {
    if (value !== contract.cleanText(value, contract.LIMITS.path)) return null;
    if (contract.isAbsolute(value) || value.includes('\\') || value.split('/').includes('..')) return null;
    return value;
  }
  if (!isPlainObject(value) || hasForbiddenOwnKeys(value)) return null;
  const obj = /** @type {Record<string, unknown>} */ (value);
  if (obj.outside !== true || typeof obj.name !== 'string') return null;
  const name = contract.cleanName(obj.name);
  if (!name || name !== obj.name) return null;
  if (rejectOutsidePath && obj.path !== undefined) return null;
  // Redacted bundles never carry absolute local or UNC paths for outside files; basename alone stands.
  return { outside: true, name };
}

/**
 * Validate and rebuild one canonical hub event, stripping any non-allowlisted or unredacted fields.
 * Returns `null` when the event fails `Model.validate` or violates core privacy invariants.
 * @param {unknown} raw
 * @param {{ strictOutside?: boolean }} [options]
 * @returns {Record<string, any> | null}
 */
function sanitizeEvent(raw, options) {
  if (!isPlainObject(raw) || hasForbiddenOwnKeys(raw)) return null;
  const e = /** @type {Record<string, any>} */ (raw);
  try {
    Model.validate(e);
  } catch {
    return null;
  }
  if (e.v !== BUNDLE_VERSION || !EVENTS.has(e.ev) || !Number.isFinite(e.t) || e.t < 0) return null;
  if (!AGENTS.has(e.agent) || !contract.isSessionId(e.session)) return null;
  if (e.grade !== 'exact' && e.grade !== 'derived') return null;
  if (e.ws !== undefined && (typeof e.ws !== 'string' || !WS_RE.test(e.ws))) return null;
  if (e.at !== undefined && !Number.isFinite(e.at)) return null;
  if (e.seq !== undefined && (!Number.isSafeInteger(e.seq) || e.seq < 0)) return null;

  /** @type {Record<string, any>} */
  const clean = {
    v: BUNDLE_VERSION,
    t: e.t,
    agent: e.agent,
    session: e.session,
    ws: typeof e.ws === 'string' ? e.ws : '',
    ev: e.ev,
    grade: e.grade
  };
  if (e.at !== undefined) clean.at = e.at;
  if (e.seq !== undefined) clean.seq = e.seq;
  if (e.src !== undefined) {
    const src = sanitizeSrc(e.src);
    if (!src) return null;
    clean.src = src;
  }

  for (const idField of ['turn', 'by', 'call', 'sub', 'parentCall']) {
    if (e[idField] !== undefined) {
      if (typeof e[idField] !== 'string') return null;
      if (!e[idField]) continue;
      if (idField === 'by' && e[idField] === '?') { clean.by = '?'; continue; }
      const safe = contract.safeId(e[idField]);
      if (!safe) return null;
      clean[idField] = safe;
    }
  }

  for (const nameField of ['tool', 'server', 'serverSource', 'type', 'source', 'model', 'reason', 'effort']) {
    if (e[nameField] !== undefined) {
      if (typeof e[nameField] !== 'string' || !e[nameField]) continue;
      if ((nameField === 'model' || nameField === 'effort') && e.ev !== 'session.start' && e.ev !== 'session.info') continue;
      const safe = contract.safeName(e[nameField]);
      if (safe) clean[nameField] = safe;
    }
  }

  if (e.class !== undefined && typeof e.class === 'string' && CLASSES.has(e.class)) clean.class = e.class;
  if (e.hash !== undefined && typeof e.hash === 'string' && HASH_RE.test(e.hash)) clean.hash = e.hash;

  if (e.ev === 'session.start' || e.ev === 'session.info') {
    if (e.ev === 'session.start' && e.root !== undefined) {
      if (!isPlainObject(e.root) || hasForbiddenOwnKeys(e.root) || typeof e.root.name !== 'string') return null;
      const name = contract.cleanName(e.root.name);
      if (name) {
        /** @type {{ name: string, card?: string }} */
        const root = { name };
        if (typeof e.root.card === 'string') {
          const card = contract.cleanText(e.root.card, TITLE_MAX);
          if (card) root.card = card;
        }
        clean.root = root;
      }
    }
    for (const textField of ['title', 'space']) {
      if (typeof e[textField] === 'string') {
        clean[textField] = contract.cleanText(e[textField], Model.TITLE_MAX);
      }
    }
    for (const countField of Model.COUNTS) {
      if (Number.isSafeInteger(e[countField]) && e[countField] > 0 && e[countField] < 1e9) {
        clean[countField] = e[countField];
      }
    }
    if (e.ev === 'session.info' && !['title', 'space', 'model', 'effort', ...Model.COUNTS].some(k => clean[k] !== undefined)) {
      return null;
    }
  }

  if (e.ev === 'turn.start' && Number.isInteger(e.chars) && e.chars >= 0) {
    clean.chars = e.chars;
  }
  if (e.ev === 'turn.end') {
    clean.outcome = e.outcome;
    if (typeof e.asks === 'boolean') clean.asks = e.asks;
  }
  if (e.ev === 'wait.start') {
    clean.why = e.why;
  }
  if (e.ev === 'wait.end') {
    if (typeof e.why === 'string' && WHYS.has(e.why)) clean.why = e.why;
    if (typeof e.answer === 'string' && ANSWERS.has(e.answer)) clean.answer = e.answer;
  }
  if (e.ev === 'tool.end' || e.ev === 'mcp.end') {
    clean.ok = e.ok;
    if (Number.isFinite(e.ms) && e.ms >= 0) clean.ms = Math.round(e.ms);
    if (e.msGrade === 'exact' || e.msGrade === 'derived') clean.msGrade = e.msGrade;
    if (e.error !== undefined) {
      if (typeof e.error === 'string' && ERRORS.has(e.error)) clean.error = e.error;
      else if (e.ok === false) clean.error = 'tool_error';
    }
    if (typeof e.interrupted === 'boolean') clean.interrupted = e.interrupted;
  }
  if (e.ev === 'subagent.stop') {
    if (Number.isSafeInteger(e.calls) && e.calls >= 0) clean.calls = e.calls;
    if (Number.isFinite(e.ms) && e.ms >= 0) clean.ms = Math.round(e.ms);
  }
  if (e.ev === 'resource.touch') {
    if (!TOUCH_KINDS.has(e.kind) || !OPS.has(e.op)) return null;
    clean.kind = e.kind;
    clean.op = e.op;
    if (e.path !== undefined) {
      const safePath = sanitizePath(e.path, Boolean(options?.strictOutside));
      if (!safePath) return null;
      clean.path = safePath;
    }
    if (e.url !== undefined) {
      const safeUrl = contract.cleanUrl(e.url);
      if (!safeUrl) return null;
      clean.url = safeUrl;
    }
    if (typeof e.scheme === 'string' && SCHEME_RE.test(e.scheme)) {
      clean.scheme = e.scheme;
    }
  }

  try {
    Model.validate(clean);
  } catch {
    return null;
  }
  return clean;
}

/** @param {unknown} value */
function cleanExportedAt(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 8.64e15) {
    return new Date(value).toISOString();
  }
  if (typeof value === 'string' && value.length > 0 && value.length <= 40) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && Math.abs(parsed) <= 8.64e15) return new Date(parsed).toISOString();
  }
  return null;
}

/**
 * Downsample markers down to `limit` while keeping higher-severity kinds (`clash`, `failed`, `wait`, `subagent`)
 * and preserving ascending chronological order.
 * @template {{ index: number, kind: 'failed' | 'wait' | 'clash' | 'subagent' }} T
 * @param {T[]} raw
 * @param {number} limit
 * @returns {T[]}
 */
function boundMarkers(raw, limit = MAX_MARKERS) {
  if (raw.length <= limit) return raw;
  /** @type {T[]} */
  const picked = [];
  for (const tier of ['clash', 'failed', 'wait', 'subagent']) {
    const bucket = raw.filter(m => m.kind === tier);
    const room = limit - picked.length;
    if (room <= 0) break;
    if (bucket.length <= room) {
      picked.push(...bucket);
    } else {
      for (let i = 0; i < room; i++) {
        picked.push(bucket[Math.floor((i * bucket.length) / room)]);
      }
      break;
    }
  }
  picked.sort((a, b) => a.index - b.index || (MARKER_PRIORITY[a.kind] - MARKER_PRIORITY[b.kind]));
  return picked;
}

/**
 * Scan replay events and return bounded timeline markers `{ index, t, kind, label }`:
 * - `failed`: `tool.end` or `mcp.end` with `ok === false`
 * - `wait`: `wait.start`
 * - `clash`: `resource.touch` file write by a second distinct session on a previously written path (or `clash`)
 * - `subagent`: `subagent.start`
 *
 * `index` is the 1-based replay step (`1..events.length`) so `seek(marker.index)` lands with that event applied.
 * @param {unknown[]} events
 * @param {{ maxMarkers?: number }} [options]
 * @returns {Array<{ index: number, t: number, kind: 'failed' | 'wait' | 'clash' | 'subagent', label: string }>}
 */
function extractMarkers(events, options = {}) {
  if (!Array.isArray(events) || !events.length) return [];
  const maxMarkers = Number.isSafeInteger(options?.maxMarkers) && /** @type {number} */ (options.maxMarkers) > 0
    ? /** @type {number} */ (options.maxMarkers)
    : MAX_MARKERS;

  /** @type {Array<{ index: number, t: number, kind: 'failed' | 'wait' | 'clash' | 'subagent', label: string }>} */
  const raw = [];
  /** @type {Map<string, { tool: string, server: string }>} */
  const openCalls = new Map();
  /** @type {Map<string, Set<string>>} */
  const writers = new Map();

  for (let i = 0; i < events.length; i++) {
    const e = /** @type {Record<string, any>} */ (events[i]);
    if (!e || typeof e !== 'object' || typeof e.ev !== 'string') continue;
    const t = Number.isFinite(e.t) ? e.t : 0;
    const sessionKey = (typeof e.agent === 'string' ? e.agent : '') + ':' + (typeof e.session === 'string' ? e.session : '');
    const index = i + 1;

    if ((e.ev === 'tool.start' || e.ev === 'mcp.start') && typeof e.call === 'string' && e.call) {
      if (openCalls.size >= CALL_CAP) openCalls.delete(openCalls.keys().next().value);
      openCalls.set(sessionKey + '\0' + e.call, {
        tool: typeof e.tool === 'string' ? e.tool : '',
        server: typeof e.server === 'string' ? e.server : ''
      });
      continue;
    }

    if ((e.ev === 'tool.end' || e.ev === 'mcp.end')) {
      const callKey = typeof e.call === 'string' && e.call ? sessionKey + '\0' + e.call : '';
      const started = callKey ? openCalls.get(callKey) : undefined;
      if (callKey) openCalls.delete(callKey);
      if (e.ok === false) {
        const tool = (typeof e.tool === 'string' && e.tool) || started?.tool || 'tool';
        const server = (typeof e.server === 'string' && e.server) || started?.server || '';
        const name = e.ev === 'mcp.end' && server ? server + ' / ' + tool : tool;
        raw.push({
          index,
          t,
          kind: 'failed',
          label: contract.cleanText('Failed: ' + name, TITLE_MAX)
        });
      }
      continue;
    }

    if (e.ev === 'wait.start') {
      const tool = typeof e.tool === 'string' && e.tool ? ': ' + e.tool : '';
      const label = e.why === 'permission'
        ? 'Waiting for permission' + tool
        : e.why === 'question'
          ? 'Waiting for answer' + tool
          : 'Waiting (idle)';
      raw.push({
        index,
        t,
        kind: 'wait',
        label: contract.cleanText(label, TITLE_MAX)
      });
      continue;
    }

    if (e.ev === 'subagent.start') {
      const name = (typeof e.type === 'string' && e.type) || (typeof e.sub === 'string' && e.sub) || 'subagent';
      raw.push({
        index,
        t,
        kind: 'subagent',
        label: contract.cleanText('Subagent: ' + name, TITLE_MAX)
      });
      continue;
    }

    if (e.ev === 'resource.touch' && e.kind === 'file' && e.op === 'write') {
      const rawPath = typeof e.path === 'string' ? e.path : '';
      const filePath = rawPath ? rawPath.replace(/\\/g, '/').replace(/^\.\//, '') : '';
      if (!filePath || !e.ws) continue;
      const clashKey = e.ws + '|' + filePath;
      let who = writers.get(clashKey);
      if (!who) {
        if (writers.size >= WRITER_CAP) writers.delete(writers.keys().next().value);
        who = new Set();
        writers.set(clashKey, who);
      }
      if (who.size > 0 && !who.has(sessionKey)) {
        const shortPath = filePath.length > 60 ? '...' + filePath.slice(-57) : filePath;
        raw.push({
          index,
          t,
          kind: 'clash',
          label: contract.cleanText('File clash: ' + shortPath, TITLE_MAX)
        });
      }
      who.add(sessionKey);
      continue;
    }

    if (e.ev === 'clash') {
      const filePath = typeof e.path === 'string' ? e.path : 'file';
      raw.push({
        index,
        t,
        kind: 'clash',
        label: contract.cleanText('File clash: ' + filePath, TITLE_MAX)
      });
    }
  }

  return boundMarkers(raw, maxMarkers);
}

/**
 * Build a sanitized, redacted `.wyarden-replay.json` bundle.
 * Drops invalid events, caps event count to `MAX_EVENTS` (20000), validates metadata,
 * and strips all unvalidated/raw fields.
 * @param {unknown[]} events
 * @param {{ exportedAt?: string | number, agent?: string, title?: string, cut?: boolean }} [meta]
 */
function buildBundle(events, meta = {}) {
  if (!Array.isArray(events)) throw new TypeError('replay events must be an array');
  if (meta != null && (!isPlainObject(meta) || hasForbiddenOwnKeys(meta))) {
    throw new TypeError('replay metadata must be a plain object');
  }

  /** @type {Record<string, any>[]} */
  const cleanEvents = [];
  for (const raw of events) {
    const clean = sanitizeEvent(raw);
    if (clean) cleanEvents.push(clean);
  }
  const truncated = cleanEvents.length > MAX_EVENTS;
  const bounded = truncated ? cleanEvents.slice(-MAX_EVENTS) : cleanEvents;

  const exportedAt = cleanExportedAt(meta?.exportedAt) || new Date().toISOString();
  /** @type {string | undefined} */
  let agent;
  if (meta?.agent !== undefined) {
    if (typeof meta.agent !== 'string' || !AGENTS.has(meta.agent)) {
      throw new Error('unknown agent "' + String(meta.agent) + '"');
    }
    agent = meta.agent;
  } else if (bounded.length > 0) {
    const first = bounded[0].agent;
    if (bounded.every(e => e.agent === first)) agent = first;
  }

  const title = typeof meta?.title === 'string' ? contract.cleanText(meta.title, TITLE_MAX) : '';
  const hasCut = typeof meta?.cut === 'boolean' || truncated;
  const cut = Boolean(meta?.cut) || truncated;

  /** @type {{ v: number, kind: string, exportedAt: string, agent?: string, title?: string, cut?: boolean, events: Record<string, any>[] }} */
  const bundle = {
    v: BUNDLE_VERSION,
    kind: BUNDLE_KIND,
    exportedAt,
    ...(agent ? { agent } : {}),
    ...(title ? { title } : {}),
    ...(hasCut ? { cut } : {}),
    events: bounded
  };
  return bundle;
}

/**
 * Parse and strictly validate an imported `.wyarden-replay.json` text.
 * Rejects oversized payloads, non-object JSON, prototype pollution keys, bad headers,
 * oversized event arrays, and invalid events; strips any unvalidated extra fields.
 * @param {string} text
 * @param {{ maxBytes?: number, maxEvents?: number }} [options]
 */
function parseReplayBundle(text, options = {}) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('replay bundle is empty');
  }
  const maxBytes = Number.isSafeInteger(options?.maxBytes) && /** @type {number} */ (options.maxBytes) > 0
    ? Math.min(/** @type {number} */ (options.maxBytes), MAX_BYTES)
    : MAX_BYTES;
  const maxEvents = Number.isSafeInteger(options?.maxEvents) && /** @type {number} */ (options.maxEvents) > 0
    ? Math.min(/** @type {number} */ (options.maxEvents), MAX_EVENTS)
    : MAX_EVENTS;

  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error('replay bundle exceeds ' + maxBytes + ' bytes');
  }

  let parsed;
  try {
    parsed = JSON.parse(text, (key, value) => {
      if (FORBIDDEN_KEYS.has(key)) throw new Error('forbidden property "' + key + '" in replay bundle');
      return value;
    });
  } catch (error) {
    throw new Error('invalid replay JSON: ' + (error instanceof Error ? error.message : String(error)));
  }

  if (!isPlainObject(parsed) || hasForbiddenKeysDeep(parsed)) {
    throw new Error('replay bundle must be a plain JSON object');
  }
  if (parsed.v !== BUNDLE_VERSION || parsed.kind !== BUNDLE_KIND) {
    throw new Error('unsupported replay bundle format');
  }

  const exportedAt = cleanExportedAt(parsed.exportedAt);
  if (!exportedAt) {
    throw new Error('replay bundle is missing a valid exportedAt timestamp');
  }

  /** @type {string | undefined} */
  let agent;
  if (parsed.agent !== undefined) {
    if (typeof parsed.agent !== 'string' || !AGENTS.has(parsed.agent)) {
      throw new Error('replay bundle names an unknown agent');
    }
    agent = parsed.agent;
  }

  /** @type {string | undefined} */
  let title;
  if (parsed.title !== undefined) {
    if (typeof parsed.title !== 'string') throw new Error('replay bundle title must be text');
    const cleaned = contract.cleanText(parsed.title, TITLE_MAX);
    if (cleaned) title = cleaned;
  }

  /** @type {boolean | undefined} */
  let cut;
  if (parsed.cut !== undefined) {
    if (typeof parsed.cut !== 'boolean') throw new Error('replay bundle cut flag must be boolean');
    cut = parsed.cut;
  }

  if (!Array.isArray(parsed.events)) {
    throw new Error('replay bundle events must be an array');
  }
  if (parsed.events.length > maxEvents) {
    throw new Error('replay bundle exceeds ' + maxEvents + ' events');
  }

  /** @type {Record<string, any>[]} */
  const cleanEvents = [];
  for (let i = 0; i < parsed.events.length; i++) {
    const clean = sanitizeEvent(parsed.events[i], { strictOutside: true });
    if (!clean) throw new Error('invalid event at index ' + i);
    cleanEvents.push(clean);
  }

  /** @type {{ v: number, kind: string, exportedAt: string, agent?: string, title?: string, cut?: boolean, events: Record<string, any>[] }} */
  const out = {
    v: BUNDLE_VERSION,
    kind: BUNDLE_KIND,
    exportedAt,
    ...(agent ? { agent } : {}),
    ...(title ? { title } : {}),
    ...(cut !== undefined ? { cut } : {}),
    events: cleanEvents
  };
  return out;
}

/**
 * Default safe filename for an exported replay bundle.
 * @param {{ title?: string, agent?: string }} bundle
 */
function defaultFilename(bundle) {
  const base = (bundle && typeof bundle.title === 'string' && bundle.title) ||
    (bundle && typeof bundle.agent === 'string' && bundle.agent) ||
    'session';
  const slug = base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'session';
  const safeSlug = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(slug) ? 'session-' + slug : slug;
  return safeSlug + '.wyarden-replay.json';
}

module.exports = {
  BUNDLE_VERSION,
  BUNDLE_KIND,
  MAX_EVENTS,
  MAX_BYTES,
  MAX_MARKERS,
  TITLE_MAX,
  sanitizeEvent,
  extractMarkers,
  buildBundle,
  parseReplayBundle,
  defaultFilename,
  hasForbiddenKeysDeep
};
