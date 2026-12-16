// @ts-check
'use strict';
const crypto = require('node:crypto');
const C = require('./contract.js');
const Model = require('../media/model.js');
const { shellTouches, onDisk } = require('./shell-paths.js');
const { argPaths } = require('./arg-paths.js');

const { isObject, own, remember, cleanUrl, keptPath, inputHash, isAbsolute, isSessionId, safeId, safeName } = C;

/* ---------- provider router & strict redaction boundary ---------- */

const SOURCES = new Set(['hook', 'transcript']);
const PROVIDERS = new Set(C.AGENTS);
const RECORD_KEYS = ['agent', 'session', 'key', 'cwd', 'root', 'source', 'events'];
const RECORD_SET = new Set(RECORD_KEYS);
const EVENT_KEYS = new Set([
  'v', 't', 'at', 'agent', 'session', 'ws', 'ev', 'grade', 'src', 'turn', 'by', 'call', 'tool', 'class', 'hash',
  'server', 'serverSource', 'ok', 'ms', 'msGrade', 'error', 'interrupted', 'kind', 'op', 'path', 'url', 'scheme',
  'sub', 'type', 'parentCall', 'why', 'answer', 'root', 'title', 'space', 'source', 'model', 'reason', 'chars', 'asks', 'outcome'
]);
const EVENT_REQ = ['v', 't', 'agent', 'session', 'ws', 'ev', 'grade', 'src'];
const ROOT_KEYS = new Set(['root', 'real', 'ws', 'name', 'commonRoot', 'commonNorm']);
const CONFIG_KEYS = ['dir', 'file', 'exists', 'before', 'after', 'changed', 'state', 'error', 'reformatted', 'added', 'replaced', 'collapsed', 'removed'];
const CONFIG_SET = new Set(CONFIG_KEYS);
const CONFIG_STATES = new Set(['missing', 'installed', 'partly', 'stale', 'unreadable']);
const OUTSIDE_KEYS = new Set(['outside', 'name', 'path']);
const ROOT_NAME_KEYS = new Set(['name']);
const ENUMS = {
  class: new Set(['read', 'edit', 'search', 'execute', 'fetch', 'agent', 'ask', 'mcp', 'other']),
  kind: new Set(['file', 'dir', 'url', 'search', 'mcp-resource']),
  op: new Set(['read', 'write', 'search', 'unknown']),
  why: new Set(['permission', 'question', 'idle']),
  answer: new Set(['unknown', 'refused', 'answered', 'allowed']),
  outcome: new Set(['done', 'failed', 'interrupted']),
  error: new Set(['tool_error', 'interrupted', 'denied'])
};
const MAX_EVENTS = 256, SHORT_TEXT_MAX = 120;

const ownKeys = v => { try { return Object.keys(v); } catch { return []; } };
const hasOnly = (v, set) => ownKeys(v).every(k => set.has(k));
const hasAll = (v, req) => { try { return req.every(k => Object.prototype.hasOwnProperty.call(v, k)); } catch { return false; } };
const cleanStr = (v, max) => typeof v === 'string' && v.length <= max && C.cleanText(v, max) === v;

function sourceTextIsSafe(v, source) {
  if (typeof v !== 'string' || v.length < 3 || v.length > 100) return false;
  const cut = v.indexOf(':');
  if (cut < 1 || cut === v.length - 1) return false;
  const kind = v.slice(0, cut), rest = v.slice(cut + 1);
  return (source === 'hook' ? kind === 'hook' || kind === 'args' : kind === 'transcript') && safeName(rest) === rest;
}

function pathIsSafe(v) {
  if (typeof v === 'string') return v === C.cleanText(v, C.LIMITS.path) && !isAbsolute(v) && !v.includes('\\') && !v.split('/').includes('..');
  if (!isObject(v) || own(v, 'outside') !== true || typeof own(v, 'name') !== 'string' ||
      C.cleanName(own(v, 'name')) !== own(v, 'name') || !hasOnly(v, OUTSIDE_KEYS)) return false;
  const whole = own(v, 'path');
  return whole === undefined || (typeof whole === 'string' && C.outsideAbs(whole, '/home') !== null && whole === C.cleanText(whole, C.LIMITS.path));
}

function eventIsSafe(e, provider, session, source) {
  try {
    if (!isObject(e) || !hasAll(e, EVENT_REQ) || !hasOnly(e, EVENT_KEYS)) return false;
    if (e.v !== 1 || e.agent !== provider || e.session !== session || typeof e.ws !== 'string' || !Number.isFinite(e.t)) return false;
    if (!/^[A-Za-z0-9_-]{0,80}$/.test(e.ws) || (e.grade !== 'exact' && e.grade !== 'derived') || !sourceTextIsSafe(e.src, source)) return false;
    for (const k of ['turn', 'by', 'call', 'sub', 'parentCall']) if (e[k] !== undefined && (typeof e[k] !== 'string' || safeId(e[k]) !== e[k])) return false;
    for (const k of ['tool', 'server', 'serverSource', 'type', 'source', 'model', 'reason']) if (e[k] !== undefined && (typeof e[k] !== 'string' || safeName(e[k]) !== e[k])) return false;
    for (const [k, set] of Object.entries(ENUMS)) if (e[k] !== undefined && !set.has(e[k])) return false;
    if (e.msGrade !== undefined && e.msGrade !== 'exact' && e.msGrade !== 'derived') return false;
    if (e.hash !== undefined && (typeof e.hash !== 'string' || !/^[0-9a-f]{8}$/.test(e.hash))) return false;
    if (e.scheme !== undefined && (typeof e.scheme !== 'string' || !/^[a-z][a-z0-9+.-]{0,31}$/.test(e.scheme))) return false;
    if ((e.title !== undefined && !cleanStr(e.title, SHORT_TEXT_MAX)) || (e.space !== undefined && !cleanStr(e.space, SHORT_TEXT_MAX))) return false;
    if (e.root !== undefined && (!isObject(e.root) || !hasAll(e.root, ['name']) || !hasOnly(e.root, ROOT_NAME_KEYS) || !cleanStr(e.root.name, C.LIMITS.name))) return false;
    if ((e.ok !== undefined && e.ok !== null && typeof e.ok !== 'boolean') ||
        (e.interrupted !== undefined && typeof e.interrupted !== 'boolean') ||
        (e.asks !== undefined && typeof e.asks !== 'boolean') ||
        (e.chars !== undefined && (!Number.isInteger(e.chars) || e.chars < 0)) ||
        (e.ms !== undefined && (!Number.isFinite(e.ms) || e.ms < 0)) ||
        (e.at !== undefined && !Number.isFinite(e.at)) ||
        (e.path !== undefined && !pathIsSafe(e.path)) ||
        (e.url !== undefined && cleanUrl(e.url) !== e.url)) return false;
    Model.validate(e);
    return true;
  } catch { return false; }
}

function rootIsSafe(root) {
  if (root == null) return true;
  if (!isObject(root) || !hasAll(root, ['root']) || !hasOnly(root, ROOT_KEYS) || !C.cleanAbs(root.root)) return false;
  for (const k of ['real', 'commonRoot', 'commonNorm']) if (root[k] !== undefined && !C.cleanAbs(root[k])) return false;
  for (const k of ['ws', 'name']) if (root[k] !== undefined && !cleanStr(root[k], C.LIMITS.name)) return false;
  return true;
}

function recordIsSafe(record, adapter, ctx) {
  try {
    if (!isObject(record) || !hasAll(record, RECORD_KEYS) || !hasOnly(record, RECORD_SET)) return null;
    const provider = adapter.provider, session = record.session;
    if (record.agent !== provider || !isSessionId(session) || record.key !== provider + ':' + session ||
        record.source !== ctx.source || !Array.isArray(record.events) || record.events.length > MAX_EVENTS) return null;
    if (record.cwd != null && !C.cleanAbs(record.cwd)) return null;
    if (!rootIsSafe(record.root) || !record.events.every(ev => eventIsSafe(ev, provider, session, ctx.source))) return null;
    const clean = {
      agent: provider, session, key: provider + ':' + session,
      cwd: record.cwd ?? null, root: record.root ? { ...record.root } : null,
      source: ctx.source,
      events: record.events.map(ev => ({
        ...ev,
        ...(ev.root !== undefined && { root: { name: ev.root.name } }),
        ...(isObject(ev.path) && { path: { ...ev.path } })
      }))
    };
    if (!clean.root && clean.cwd && typeof ctx.rootInfo === 'function') {
      try { const r = ctx.rootInfo(clean.cwd); if (rootIsSafe(r)) clean.root = r; } catch {}
    }
    return clean;
  } catch { return null; }
}

function configChangeIsSafe(c) {
  try {
    return isObject(c) && hasAll(c, CONFIG_KEYS) && hasOnly(c, CONFIG_SET) &&
      ['dir', 'file', 'before', 'after'].every(k => typeof c[k] === 'string') &&
      ['exists', 'changed', 'reformatted'].every(k => typeof c[k] === 'boolean') &&
      CONFIG_STATES.has(c.state) && (c.error === null || typeof c.error === 'string') &&
      ['added', 'replaced', 'collapsed', 'removed'].every(k => Number.isInteger(c[k]) && c[k] >= 0);
  } catch { return false; }
}

function checkedAdapter(v) {
  if (!isObject(v) || typeof v.provider !== 'string' || !PROVIDERS.has(v.provider) ||
      !Array.isArray(v.routes) || !v.routes.length || typeof v.matches !== 'function' || typeof v.normalise !== 'function') {
    throw new TypeError('provider adapter shape is invalid');
  }
  const routes = new Set(v.routes);
  if ([...routes].some(r => !PROVIDERS.has(r))) throw new TypeError('provider adapter route is invalid');
  if (v.planConfig !== undefined && typeof v.planConfig !== 'function') throw new TypeError('provider config planner is invalid');
  return Object.freeze({
    provider: v.provider, routes, matches: v.matches, normalise: v.normalise,
    forget: typeof v.forget === 'function' ? v.forget : () => {},
    size: typeof v.size === 'function' ? v.size : () => 0, planConfig: v.planConfig
  });
}

function createProviderRouter(adapters, options = {}) {
  const list = (Array.isArray(adapters) ? adapters : []).map(checkedAdapter);
  const byProvider = new Map();
  for (const a of list) {
    if (byProvider.has(a.provider)) throw new TypeError('duplicate provider adapter');
    byProvider.set(a.provider, a);
  }
  const rootInfo = typeof options.rootInfo === 'function' ? options.rootInfo : undefined;
  return {
    feed(payload, opts) {
      const explicit = isObject(opts) ? opts.source : undefined;
      const source = explicit !== undefined ? (SOURCES.has(explicit) ? explicit : '') : (own(own(payload, '_wy'), 'src') === 'transcript' ? 'transcript' : 'hook');
      if (!SOURCES.has(source)) return null;
      const rawRoute = isObject(opts) ? (opts.route === undefined ? opts.hint : opts.route) : undefined;
      const route = rawRoute === 'transcript' ? undefined : rawRoute;
      if (route !== undefined && !PROVIDERS.has(route)) return null;
      const ctx = { t: isObject(opts) && Number.isFinite(opts.t) ? opts.t : Date.now(), route, source, rootInfo };
      const matched = [];
      for (const a of list) {
        if (route !== undefined && !a.routes.has(route)) continue;
        try { if (a.matches(payload, ctx) === true) matched.push(a); } catch {}
      }
      if (matched.length !== 1) return null;
      try { return recordIsSafe(matched[0].normalise(payload, ctx), matched[0], ctx); } catch { return null; }
    },
    forget(key) {
      if (typeof key !== 'string') return;
      const cut = key.indexOf(':'), a = byProvider.get(cut < 0 ? 'claude' : key.slice(0, cut));
      if (a) try { a.forget(key); } catch {}
    },
    size() {
      let total = 0;
      for (const a of list) try { const n = a.size(); if (Number.isFinite(n)) total += n; } catch {}
      return total;
    },
    planConfig(provider, ...args) {
      const a = byProvider.get(provider);
      if (!a || !a.planConfig) return null;
      try {
        const changes = a.planConfig(...args);
        return Array.isArray(changes) && changes.every(configChangeIsSafe) ? { provider, changes } : null;
      } catch { return null; }
    }
  };
}

/* ---------- Claude Code normaliser ---------- */

const MAX_SESSIONS = 200, MAX_CALLS = 200, BIG = 1 << 20;
const FOREIGN = ['hookEventName', 'sessionId', 'toolName', 'toolInput', 'toolUseId', 'conversationId', 'toolCall', 'turn_id', 'mcp_context', 'prompt_response', 'timestamp'];
const GEMINI_EVENTS = new Set(['BeforeTool', 'AfterTool', 'BeforeAgent', 'AfterAgent']);
const CLASS_OF = new Map([
  ['Read', 'read'], ['Write', 'edit'], ['Edit', 'edit'], ['MultiEdit', 'edit'], ['NotebookEdit', 'edit'],
  ['Grep', 'search'], ['Glob', 'search'], ['Bash', 'execute'], ['PowerShell', 'execute'],
  ['WebFetch', 'fetch'], ['WebSearch', 'fetch'], ['Agent', 'agent'], ['Task', 'agent'],
  ['AskUserQuestion', 'ask'], ['ReadMcpResourceTool', 'mcp'], ['ListMcpResourcesTool', 'mcp']
]);
const KNOWN = new Set(['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'Stop', 'StopFailure', 'PreToolUse', 'PostToolUse',
  'PostToolUseFailure', 'PermissionRequest', 'PermissionDenied', 'Notification', 'SubagentStart', 'SubagentStop']);
const NOTICE_WHY = new Map([['permission_prompt', 'permission'], ['idle_prompt', 'idle'], ['elicitation_dialog', 'question'], ['agent_needs_input', 'question']]);
const MCP_TARGETS = ['path', 'file_path', 'url', 'uri'];

const hasOwn = (o, k) => { try { return isObject(o) && Object.prototype.hasOwnProperty.call(o, k); } catch { return false; } };
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = v => (typeof v === 'string' ? v : '');
const target = v => (typeof v === 'string' && v.length < BIG ? v : '');
const schemeOf = uri => { const cut = uri.indexOf(':'); const s = cut > 0 ? uri.slice(0, cut).toLowerCase() : ''; return /^[a-z][a-z0-9+.-]{0,31}$/.test(s) ? s : ''; };

function isClaudePayload(p) {
  if (!isObject(p)) return false;
  try {
    if (FOREIGN.some(k => hasOwn(p, k))) return false;
    const tp = own(p, 'transcript_path'), event = own(p, 'hook_event_name');
    if (tp === null || (typeof tp === 'string' && /(?:^|[\\/])rollout-/.test(tp)) || GEMINI_EVENTS.has(event)) return false;
    return typeof event === 'string' && !!event && isSessionId(own(p, 'session_id'));
  } catch { return false; }
}

function describe(rawName, payload) {
  const full = safeName(rawName);
  if (!full) return null;
  if (rawName.startsWith('mcp__')) {
    const box = own(payload, 'mcp_server'), given = str(own(box, 'name')).trim(), source = safeName(own(box, 'source'));
    const rest = rawName.slice(5), cut = rest.indexOf('__');
    let server = '', tool = '', exact = false;
    if (given) { server = given; exact = true; tool = rest.startsWith(given + '__') ? rest.slice(given.length + 2) : cut > 0 ? rest.slice(cut + 2) : ''; }
    else if (cut > 0) { server = rest.slice(0, cut); tool = rest.slice(cut + 2); }
    server = safeName(server); tool = safeName(tool);
    return server && tool ? { mcp: true, full, server, tool, source, exact, cls: 'mcp' } : { mcp: false, full, tool: full, cls: 'mcp' };
  }
  return { mcp: false, full, tool: full, cls: CLASS_OF.get(rawName) || 'other' };
}

function createNormaliser(options) {
  const rootInfo = typeof options?.rootInfo === 'function' ? options.rootInfo : C.rootInfo;
  const home = typeof options?.home === 'string' ? options.home : C.HOME;
  const salt = typeof options?.salt === 'string' && options.salt ? options.salt : crypto.randomBytes(16).toString('hex');
  const hashOf = (tool, input) => inputHash(tool, input, salt);
  const sessions = new Map();

  const rememberCall = (s, call, open) => {
    s.calls.set(call, open);
    while (s.calls.size > MAX_CALLS) {
      let gone = null;
      for (const [id, c] of s.calls) if (c.end) { gone = id; break; }
      s.calls.delete(gone ?? s.calls.keys().next().value);
    }
  };
  const safeRoot = cwd => { try { const r = rootInfo(cwd); return isObject(r) && typeof r.root === 'string' ? r : null; } catch { return null; } };
  const parentOf = s => {
    let latest = '';
    for (const [id, open] of s.calls) {
      if (open.info.cls !== 'agent' || open.end) continue;
      if (!open.claimed) return id;
      latest = id;
    }
    return latest;
  };

  function touches(info, input, s) {
    /** @type {any[]} */
    const out = [], cwd = s.cwd, root = s.root;
    const file = (raw, op) => { const kept = keptPath(root, cwd, target(raw), home); if (kept != null) out.push({ kind: 'file', op, path: kept }); };
    const dir = raw => { const kept = keptPath(root, cwd, target(raw) || cwd, home); if (kept != null) out.push({ kind: 'dir', op: 'search', path: kept }); };
    const url = (raw, op) => { const kept = cleanUrl(target(raw)); if (kept) { out.push({ kind: 'url', op, url: kept }); return true; } return false; };
    const whole = raw => (isAbsolute(raw) ? raw : C.flavour(root.root).join(cwd || root.root, raw));
    const search = raw => { const g = target(raw); if (g && root && onDisk(whole(g)) === 'file') file(g, 'search'); else dir(g); };
    const globbed = (pattern, base) => {
      const p = target(pattern), from = target(base);
      if (!p || !root) return from;
      const star = p.search(/[*?[\]{}]/), lead = star < 0 ? p : p.slice(0, Math.max(p.lastIndexOf('/', star), p.lastIndexOf('\\', star), 0));
      if (!lead) return from;
      const at = isAbsolute(lead) ? lead : C.flavour(root.root).join(from ? whole(from) : cwd || root.root, lead);
      return onDisk(at) ? at : from;
    };
    const named = skip => {
      if (!root) return;
      for (const hit of argPaths(input, skip)) {
        const kept = keptPath(root, cwd, hit.path, home);
        if (kept != null) out.push({ kind: hit.kind, op: 'unknown', path: kept });
      }
    };
    if (info.mcp) {
      for (const k of MCP_TARGETS) {
        const raw = target(own(input, k));
        if (!raw) continue;
        if (k === 'path' || k === 'file_path') file(raw, 'unknown');
        else if (!url(raw, 'unknown') && k === 'uri') {
          const scheme = schemeOf(raw);
          if (scheme && !isAbsolute(raw)) out.push({ kind: 'mcp-resource', op: 'unknown', server: info.server, scheme });
        }
      }
      named(MCP_TARGETS);
      return out;
    }
    switch (info.full) {
      case 'Read': file(own(input, 'file_path'), 'read'); break;
      case 'Write': case 'Edit': case 'MultiEdit': file(own(input, 'file_path'), 'write'); break;
      case 'NotebookEdit': file(own(input, 'notebook_path'), 'write'); break;
      case 'Grep': search(own(input, 'path')); break;
      case 'Glob': search(globbed(own(input, 'pattern'), own(input, 'path'))); break;
      case 'Bash': out.push(...shellTouches(target(own(input, 'command')), root, cwd, { shell: 'posix', home })); break;
      case 'PowerShell': out.push(...shellTouches(target(own(input, 'command')), root, cwd, { shell: 'powershell', home })); break;
      case 'WebFetch': url(own(input, 'url'), 'read'); break;
      case 'WebSearch': out.push({ kind: 'search', op: 'search' }); break;
      case 'ReadMcpResourceTool': {
        const server = safeName(own(input, 'server')), scheme = schemeOf(target(own(input, 'uri')));
        out.push({ kind: 'mcp-resource', op: 'read', ...(server && { server }), ...(scheme && { scheme }) });
        break;
      }
      default: named([]); break;
    }
    return out;
  }

  function feedUnsafe(payload, opts) {
    const event = str(own(payload, 'hook_event_name')), session = own(payload, 'session_id');
    const t = num(own(opts, 't')) ?? Date.now(), wy = own(payload, '_wy'), explicit = own(opts, 'source');
    const fromTranscript = explicit === 'transcript' || (explicit !== 'hook' && own(wy, 'src') === 'transcript');
    const at = fromTranscript ? num(own(wy, 'at')) : undefined, key = 'claude:' + session;
    const s = remember(sessions, key, sessions.get(key) || { cwd: null, root: null, turn: '', calls: new Map(), subs: new Map(), wait: null }, MAX_SESSIONS);
    const cwdGiven = target(own(payload, 'cwd'));
    if (C.cleanAbs(cwdGiven) && cwdGiven !== s.cwd) { s.cwd = cwdGiven; s.root = safeRoot(cwdGiven); }
    const ws = typeof s.root?.ws === 'string' ? s.root.ws : '';
    const promptId = safeId(own(payload, 'prompt_id')), turnBefore = s.turn;
    if (promptId) s.turn = promptId; else if (event === 'UserPromptSubmit') s.turn = '';
    const turn = s.turn, by = safeId(own(payload, 'agent_id'));
    const grade = fromTranscript ? 'derived' : 'exact';
    const src = KNOWN.has(event) ? (fromTranscript ? 'transcript:' : 'hook:') + event : '';

    const base = (ev, g, from, withBy, turnId = turn) => ({
      v: 1, t, agent: 'claude', session, ws, ev, grade: g, src: from,
      ...(at !== undefined && { at }), ...(turnId && { turn: turnId }), ...(withBy && by && { by })
    });
    const endWait = (call, withTurn) => {
      const w = s.wait;
      if (!w || (w.call && !['UserPromptSubmit', 'Stop', 'StopFailure'].includes(event) && call !== w.call)) return null;
      s.wait = null;
      const answer = event === 'PermissionDenied' ? 'refused'
        : w.why === 'question' && (event === 'PostToolUse' || event === 'UserPromptSubmit') ? 'answered'
        : w.why === 'permission' && event === 'PostToolUse' ? 'allowed' : 'unknown';
      return Object.assign(base('wait.end', 'derived', src, false, withTurn), { why: w.why, answer });
    };

    const events = [], tool = own(payload, 'tool_name');
    switch (event) {
      case 'SessionStart': {
        const source = safeName(own(payload, 'source')), model = own(payload, 'model');
        const modelName = safeName(typeof model === 'string' ? model : own(model, 'id'));
        events.push(Object.assign(base('session.start', grade, src, false),
          source && { source }, modelName && { model: modelName },
          typeof s.root?.name === 'string' && s.root.name && { root: { name: C.cleanName(s.root.name) } }));
        break;
      }
      case 'SessionEnd': {
        const reason = safeName(own(payload, 'reason'));
        events.push(Object.assign(base('session.end', grade, src, false), reason && { reason }));
        sessions.delete(key);
        break;
      }
      case 'UserPromptSubmit': {
        const done = endWait('', turnBefore); if (done) events.push(done);
        const prompt = own(payload, 'prompt');
        events.push(Object.assign(base('turn.start', grade, src, false), typeof prompt === 'string' && { chars: prompt.length }));
        break;
      }
      case 'Stop':
      case 'StopFailure': {
        if (s.wait) {
          if (s.wait.why === 'idle') s.wait = null;
          else { const done = endWait('', turn); if (done) events.push(done); }
        }
        const reply = own(payload, 'last_assistant_message');
        events.push(Object.assign(base('turn.end', grade, src, false), { outcome: event === 'Stop' ? 'done' : 'failed', asks: typeof reply === 'string' && reply.trimEnd().endsWith('?') }));
        s.turn = '';
        break;
      }
      case 'PreToolUse': {
        const call = safeId(own(payload, 'tool_use_id')), info = typeof tool === 'string' ? describe(tool, payload) : null;
        if (!call || !info) break;
        const input = own(payload, 'tool_input'), hash = hashOf(info.full, input);
        const g = info.mcp && !info.exact ? 'derived' : grade;
        events.push(Object.assign(base(info.mcp ? 'mcp.start' : 'tool.start', g, src, true),
          { call, tool: info.tool, hash },
          info.mcp ? { server: info.server, ...(info.source && { serverSource: info.source }) } : { class: info.cls }));
        if (!s.calls.has(call)) rememberCall(s, call, { t, at, info, hash, claimed: false, end: null });
        for (const touch of touches(info, isObject(input) ? input : {}, s)) {
          events.push(Object.assign(base('resource.touch', 'derived', fromTranscript ? src : 'args:' + info.full, true), { call }, touch));
        }
        if (!info.mcp && info.full === 'AskUserQuestion') {
          events.push(Object.assign(base('wait.start', 'derived', src, false), { why: 'question', tool: info.full }));
          s.wait = { why: 'question', call };
        }
        break;
      }
      case 'PostToolUse':
      case 'PostToolUseFailure':
      case 'PermissionDenied': {
        const call = safeId(own(payload, 'tool_use_id')), open = call ? s.calls.get(call) : undefined;
        const done = endWait(call); if (done) events.push(done);
        if (!call) break;
        let info = typeof tool === 'string' ? describe(tool, payload) : null;
        if (open && (!info || (open.info.mcp && !(info.mcp && info.exact)))) info = open.info;
        const g = info?.mcp && !info.exact ? 'derived' : grade;
        /** @type {any} */
        const e = Object.assign(base(info?.mcp ? 'mcp.end' : 'tool.end', g, src, true), {
          call, ok: fromTranscript && own(wy, 'lost') === true ? null : event === 'PostToolUse'
        });
        if (info?.mcp) { e.server = info.server; e.tool = info.tool; if (info.source) e.serverSource = info.source; }
        else if (info) e.tool = info.tool;
        const duration = num(own(payload, 'duration_ms'));
        if (duration !== undefined && duration >= 0) { e.ms = Math.round(duration); e.msGrade = 'exact'; }
        else if (open?.end) { if (open.end.msGrade) { e.ms = open.end.ms; e.msGrade = open.end.msGrade; } }
        else if (open) {
          const ms = at !== undefined && open.at !== undefined ? at - open.at : t - open.t;
          if (ms >= 0) { e.ms = Math.round(ms); e.msGrade = 'derived'; }
        }
        if (open && !open.end) open.end = { ms: e.ms, msGrade: e.msGrade };
        if (event === 'PostToolUseFailure') {
          const interrupted = own(payload, 'is_interrupt') === true;
          e.error = interrupted ? 'interrupted' : 'tool_error'; e.interrupted = interrupted;
        } else if (event === 'PermissionDenied') { e.error = 'denied'; e.interrupted = false; }
        events.push(e);
        break;
      }
      case 'PermissionRequest': {
        const info = typeof tool === 'string' ? describe(tool, payload) : null;
        /** @type {any} */
        const e = Object.assign(base('wait.start', grade, src, false), { why: 'permission' });
        let tied = '';
        if (info) {
          e.tool = info.full;
          e.hash = hashOf(info.full, own(payload, 'tool_input'));
          for (const [id, open] of s.calls) if (!open.end && open.hash === e.hash && open.info.full === info.full) tied = id;
        }
        events.push(e);
        s.wait = { why: 'permission', call: tied };
        break;
      }
      case 'Notification': {
        const why = NOTICE_WHY.get(str(own(payload, 'notification_type')));
        if (!why) break;
        events.push(Object.assign(base('wait.start', grade, src, false), { why }));
        if (!s.wait || s.wait.why !== why) s.wait = { why, call: '' };
        break;
      }
      case 'SubagentStart':
      case 'SubagentStop': {
        if (!by) break;
        const type = safeName(own(payload, 'agent_type'));
        /** @type {any} */
        const e = Object.assign(base(event === 'SubagentStart' ? 'subagent.start' : 'subagent.stop', grade, src, false), { sub: by }, type && { type });
        if (event === 'SubagentStart') {
          let parent = s.subs.get(by);
          if (parent === undefined) {
            const named = fromTranscript ? safeId(own(wy, 'parent')) : '';
            const call = named ? s.calls.get(named) : undefined;
            parent = named ? (call && call.info.cls === 'agent' ? named : '') : parentOf(s);
            if (parent) s.calls.get(parent).claimed = true;
            remember(s.subs, by, parent, MAX_CALLS);
          }
          if (parent) e.parentCall = parent;
        }
        events.push(e);
        break;
      }
    }
    return { agent: 'claude', session, key, cwd: s.cwd, root: s.root, source: fromTranscript ? 'transcript' : 'hook', events };
  }

  const claude = {
    provider: 'claude', routes: ['claude'], matches: isClaudePayload,
    normalise: (p, ctx) => feedUnsafe(p, ctx),
    forget: key => { if (typeof key === 'string') sessions.delete(key.startsWith('claude:') ? key : 'claude:' + key); },
    size: () => sessions.size
  };
  const router = createProviderRouter([claude, ...(Array.isArray(options?.adapters) ? options.adapters : [])], { rootInfo });
  return {
    feed: (payload, opts) => { try { return router.feed(payload, opts); } catch { return null; } },
    forget: key => router.forget(key),
    size: () => router.size(),
    planConfig: (provider, ...args) => router.planConfig(provider, ...args)
  };
}

module.exports = { createNormaliser, createProviderRouter, MAX_SESSIONS, MAX_CALLS, MAX_EVENTS };
