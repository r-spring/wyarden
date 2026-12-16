// @ts-check
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const C = require('../contract.js');
const { detectStyle, serialize, MAX_BYTES } = require('../install.js');
const { EVENTS: COMMAND_EVENTS } = require('../hook-bridge.js');
const { inspectCodexHooks, liveCodexSessions } = require('./codex-app-server.js');
const { shellTouches } = require('../shell-paths.js');
const { mcpTouches } = require('../arg-paths.js');

const provider = 'codex', FILE = 'hooks.json', MARKER = 'Wyarden 3D Monitor', EVENTS = COMMAND_EVENTS.codex;
const MAX_SESSIONS = 200, MAX_CALLS = 200, REVIEWER_CHUNK = 256 * 1024, REVIEWER_SCAN_CAP = 32 * 1024 * 1024;
const REVIEWER_CARRY_CAP = 256 * 1024, REVIEWER_MARKER = Buffer.from('"thread_settings_applied"');
const AUTO_REVIEWER = /^(?:auto[_-]review|guardian(?:_subagent)?)$/i;
const AUTO_MODES = new Set(['dontAsk', 'bypassPermissions']);
const KNOWN_REVIEWERS = new Set(['user', 'auto_review', 'auto-review', 'guardian_subagent']);
const PERM_MODES = new Set(['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions']);
const LIFECYCLE = new Map([['SessionStart', 'session.start'], ['SessionEnd', 'session.end'], ['UserPromptSubmit', 'turn.start'],
  ['Stop', 'turn.end'], ['Interrupt', 'turn.end'], ['SubagentStart', 'subagent.start'], ['SubagentStop', 'subagent.stop']]);
const hasText = v => typeof v === 'string' && v.length > 0;
const cwdOf = v => (C.cleanAbs(v) ? v : null);
const marked = h => h?.type === 'command' && h.statusMessage === MARKER;
const nativeEvent = ev => ev[0].toLowerCase() + ev.slice(1);
const cleanFile = p => C.lexical(String(p).replace(/^\\\\\?\\([A-Za-z]:[\\/])/, '$1'));
const sameFile = (a, b) => (process.platform === 'win32' ? cleanFile(a).toLowerCase() === cleanFile(b).toLowerCase() : cleanFile(a) === cleanFile(b));
const bridgeCmd = (cmd, ev) => C.isBridgeCommand(cmd, provider, ev);
const jsonTokens = text => text.replace(/"(?:[^"\\]|\\.)*"|[ \t\r\n]+/g, t => (t[0] === '"' ? JSON.stringify(JSON.parse(t)) : ''));

function configDirs({ home = os.homedir(), env = process.env } = {}) {
  const dir = env.CODEX_HOME || path.join(home, '.codex');
  return path.isAbsolute(dir) && !C.isNetworkPath(dir) ? [path.normalize(dir)] : [];
}

function readConfig(dir, commandFor, strictBridge = false) {
  const c = { dir, file: path.join(dir, FILE), exists: false, before: '', after: '', changed: false,
    state: 'missing', error: null, reformatted: false, added: 0, replaced: 0, collapsed: 0, removed: 0 };
  try {
    const stat = fs.lstatSync(c.file);
    c.exists = true;
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('unsafe');
    const raw = fs.readFileSync(c.file);
    if (raw.length > MAX_BYTES) throw new Error('oversized');
    c.before = c.after = raw.toString('utf8');
    if (!Buffer.from(c.before).equals(raw)) throw new Error('utf8');
    const text = c.before.replace(/^\ufeff/, ''), doc = JSON.parse(text);
    if (!C.isObject(doc) || jsonTokens(text) !== JSON.stringify(doc) || (Object.hasOwn(doc, 'hooks') && !C.isObject(doc.hooks))) throw new Error('doc');
    const hooks = doc.hooks || {}, own = new Map();
    let stale = false;
    for (const ev of new Set([...EVENTS, ...Object.keys(hooks)])) {
      const groups = hooks[ev] || [];
      if ((Object.hasOwn(hooks, ev) && !Array.isArray(hooks[ev])) || groups.some(g => !C.isObject(g) || !Array.isArray(g.hooks))) {
        if (!EVENTS.includes(ev)) continue;
        throw new Error('groups');
      }
      const indices = [];
      groups.forEach((group, i) => {
        if (!group.hooks.some(marked)) return;
        const hook = group.hooks[0];
        if (group.hooks.length !== 1 || Object.keys(group).some(k => k !== 'hooks') ||
            Object.keys(hook).some(k => !['type', 'command', 'commandWindows', 'timeout', 'statusMessage'].includes(k))) throw new Error('marker');
        if (commandFor) {
          const cmd = commandFor(provider, ev);
          const current = !!cmd && hook.command === cmd && hook.timeout === 5 && !Object.hasOwn(hook, 'commandWindows');
          const earlier = !current && ((!!cmd && hook.command === cmd) || bridgeCmd(hook.command, ev)) &&
            (!Object.hasOwn(hook, 'commandWindows') || (!!cmd && hook.commandWindows === cmd) || bridgeCmd(hook.commandWindows, ev));
          if (!current && !earlier) throw new Error('marker');
          if (earlier) stale = true;
        } else if (strictBridge) {
          if (!bridgeCmd(hook.command, ev) || (Object.hasOwn(hook, 'commandWindows') && !bridgeCmd(hook.commandWindows, ev))) throw new Error('marker');
        }
        indices.push(i);
      });
      if (indices.length) own.set(ev, indices);
      if (indices.length > 1 || (indices.length && !EVENTS.includes(ev))) stale = true;
    }
    c.state = stale ? 'stale' : own.size === EVENTS.length ? 'installed' : own.size ? 'partly' : 'missing';
    return { c, doc, hooks, own };
  } catch (error) {
    if (error.code === 'ENOENT' && !c.exists) return { c, doc: {}, hooks: {}, own: new Map() };
    c.state = 'unreadable';
    c.error = 'Codex hooks.json could not be safely edited.';
    return { c };
  }
}

function editConfig(dir, mode, commandFor) {
  const { c, doc, hooks, own } = readConfig(dir, commandFor, !commandFor);
  if (c.error) return c;
  const configured = new Map();
  if (mode === 'add') {
    for (const ev of EVENTS) {
      const cmd = typeof commandFor === 'function' ? commandFor(provider, ev) : null;
      if (typeof cmd !== 'string' || !cmd.trim() || /[\r\n\0]/.test(cmd)) { c.error = 'The stable Codex hook command is unavailable.'; return c; }
      configured.set(ev, { hooks: [{ type: 'command', command: cmd, timeout: 5, statusMessage: MARKER }] });
    }
  }
  for (const ev of new Set([...EVENTS, ...own.keys()])) {
    const indices = own.get(ev) || [];
    if (mode === 'remove' && !indices.length) continue;
    const groups = hooks[ev] || [];
    if (configured.has(ev)) {
      const wanted = configured.get(ev), first = indices.shift();
      if (first === undefined) { groups.push(wanted); c.added++; }
      else if (!isDeepStrictEqual(groups[first], wanted)) { groups[first] = wanted; c.replaced++; }
    }
    for (const i of indices.reverse()) {
      if (i === groups.length - 1) groups.pop();
      else groups[i] = { hooks: [] };
      c[mode === 'add' ? 'collapsed' : 'removed']++;
    }
    if (groups.length) hooks[ev] = groups; else delete hooks[ev];
  }
  if (c.added || c.replaced || c.collapsed || c.removed) {
    doc.hooks = hooks;
    c.after = serialize(doc, { ...detectStyle(c.before, !c.exists), final: !c.exists || c.before.endsWith('\n') });
    c.changed = c.after !== c.before;
    c.reformatted = c.changed && c.exists;
  }
  return c;
}

/** @param {any} _hub @param {{ dirs?: string[], mode?: string, commandFor?: (agent: string, event: string) => string }} [options] */
function planConfig(_hub, { dirs = configDirs(), mode = 'add', commandFor } = {}) {
  if (!['add', 'remove'].includes(mode)) throw new TypeError('Invalid Codex collector mode');
  return dirs.filter(d => typeof d === 'string' && path.isAbsolute(d)).map(d => editConfig(d, mode, commandFor));
}

const ASK_MS = 60_000, TRUST_MS = 10 * 60_000, asked = new Map();
const stampOf = file => { try { const s = fs.statSync(file); return s.size + ':' + s.mtimeMs; } catch { return ''; } };

/** @param {string[]} dirs @param {any} _hub @param {{ executable?: string, commandFor?: (agent: string, event: string) => string, inspectHooks?: typeof inspectCodexHooks }} [options] */
async function status(dirs, _hub, { executable, commandFor, inspectHooks = inspectCodexHooks } = {}) {
  return Promise.all(dirs.map(async dir => {
    const { c, hooks, own } = readConfig(dir, commandFor);
    const result = { dir, file: c.file, state: c.state, error: c.error, approval: 'unavailable' };
    if (!own?.size || c.state === 'stale') return result;
    const trust = stampOf(path.join(dir, 'config.toml'));
    let last = asked.get(dir);
    if (last?.text !== c.before || last.trust !== trust || last.inspectHooks !== inspectHooks || last.executable !== executable ||
        Date.now() - last.at >= (last.answered ? TRUST_MS : ASK_MS)) {
      const entry = { text: c.before, trust, inspectHooks, executable, at: Date.now(), answered: false };
      entry.answer = Promise.resolve().then(() => inspectHooks(dir, { executable })).catch(() => null)
        .then(data => { entry.answered = Array.isArray(data?.data); return data; });
      asked.set(dir, last = entry);
    }
    const data = await last.answer;
    if (!Array.isArray(data?.data)) return { ...result, state: 'approval-unknown' };
    const hooksByEvent = data.data.flatMap(e => (Array.isArray(e?.hooks) ? e.hooks : []));
    const states = [];
    for (const [ev, indices] of own) {
      for (const i of indices) {
        const hook = hooks[ev][i].hooks[0];
        const expected = process.platform === 'win32' ? hook.commandWindows || hook.command : hook.command;
        const found = hooksByEvent.filter(x => x?.handlerType === 'command' && x.eventName === nativeEvent(ev) &&
          x.source === 'user' && typeof x.sourcePath === 'string' && sameFile(c.file, x.sourcePath) &&
          x.statusMessage === MARKER && x.command === expected);
        states.push(found.length === 1 ? found[0] : null);
      }
    }
    if (states.some(x => x?.enabled && ['untrusted', 'modified'].includes(x.trustStatus))) return { ...result, state: 'awaiting-approval', approval: 'awaiting-approval' };
    if (states.some(x => !x?.enabled)) return { ...result, state: 'inactive', approval: 'inactive' };
    return states.every(x => x.trustStatus === 'trusted') ? { ...result, approval: 'approved' } : { ...result, state: 'approval-unknown' };
  }));
}

function matches(payload, { source }) {
  const ev = C.own(payload, 'hook_event_name'), transcript = C.own(payload, 'transcript_path');
  if (source !== 'hook' || !EVENTS.includes(ev) || !cwdOf(C.own(payload, 'cwd')) ||
      !C.isSessionId(C.own(payload, 'session_id')) || (transcript !== null && typeof transcript !== 'string')) return false;
  if (ev === 'SessionEnd') return C.own(payload, 'reason') === 'other' && C.own(payload, 'model') === undefined && transcript === null;
  const model = C.own(payload, 'model');
  if (!hasText(model) || !PERM_MODES.has(C.own(payload, 'permission_mode'))) return false;
  if (ev === 'SessionStart') {
    return ['startup', 'resume', 'clear', 'compact', 'fork'].includes(C.own(payload, 'source')) &&
      (transcript === null || (!/^claude-/i.test(model) && /(?:^|[\\/])rollout-/.test(transcript)));
  }
  if (!hasText(C.own(payload, 'turn_id'))) return false;
  if (['PreToolUse', 'PostToolUse', 'PermissionRequest'].includes(ev) && !hasText(C.own(payload, 'tool_name'))) return false;
  if (ev === 'PreToolUse' || ev === 'PostToolUse') return hasText(C.own(payload, 'tool_use_id'));
  return ev === 'SubagentStart' || ev === 'SubagentStop' ? hasText(C.own(payload, 'agent_id')) : true;
}

function describe(name) {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) {
    const server = C.safeName(mcp[1]), tool = C.safeName(mcp[2]);
    if (server && tool) return { tool, server, class: 'mcp' };
  }
  return { tool: C.safeName(name), class: name === 'Bash' ? 'execute' : name === 'apply_patch' ? 'edit' : 'other' };
}

function resultOf(info, response) {
  if (info.server && C.own(response, 'isError') === true) return { ok: false, error: 'tool_error' };
  const exitCode = info.class === 'execute' ? C.own(response, 'exit_code') : undefined;
  return Number.isInteger(exitCode) && exitCode !== 0 ? { ok: false, error: 'tool_error' } : { ok: true };
}

function patchPaths(input, root, cwd) {
  const text = C.own(input, 'command');
  if (typeof text !== 'string' || !text.startsWith('*** Begin Patch') || !root) return [];
  const paths = new Map();
  for (const m of text.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): ([^\r\n]+)$/gm)) {
    const file = C.keptPath(root, cwd, m[1]);
    if (file) paths.set(JSON.stringify(file), file);
    if (paths.size === 32) break;
  }
  return [...paths.values()];
}

function createAdapter(options = {}) {
  const sessions = new Map(), salt = options.salt ?? crypto.randomBytes(16).toString('hex');
  const reviewerOf = typeof options.reviewerOf === 'function' ? options.reviewerOf : null;

  function normalise(payload, { t, source, rootInfo = C.rootInfo }) {
    const ev = payload.hook_event_name, session = payload.session_id, key = provider + ':' + session, eventCwd = cwdOf(payload.cwd);
    const s = sessions.get(key) || { cwd: eventCwd, calls: new Map(), wait: null, transcript: null, reviewerState: {} };
    if (ev === 'SessionStart' || ev === 'UserPromptSubmit') s.cwd = eventCwd;
    const transcript = C.own(payload, 'transcript_path');
    if (typeof transcript === 'string' && transcript) s.transcript = transcript;
    C.remember(sessions, key, s, MAX_SESSIONS);
    const root = rootInfo(s.cwd), events = [];
    const turn = C.safeId(C.own(payload, 'turn_id')), by = C.safeId(C.own(payload, 'agent_id'));
    const emit = (name, fields, grade = 'exact') => events.push({
      v: 1, t, agent: provider, session, ws: root?.ws || '', ev: name, grade, src: 'hook:' + ev, ...(turn && { turn }), ...fields
    });
    const endWait = answer => { if (s.wait) { emit('wait.end', { why: 'permission', answer }, 'derived'); s.wait = null; } };

    if (LIFECYCLE.has(ev)) {
      let fields = {};
      if (ev === 'SessionStart') fields = { source: payload.source, model: C.safeName(payload.model), ...(root?.name && { root: { name: root.name } }) };
      else if (ev === 'SessionEnd') { fields.reason = 'other'; sessions.delete(key); }
      else if (ev === 'Stop' || ev === 'Interrupt') {
        if (!by) { if (s.wait?.turn === turn) endWait('unknown'); fields.outcome = ev === 'Stop' ? 'done' : 'interrupted'; }
        else if (s.wait?.turn === turn && s.wait.by === by) endWait('unknown');
      } else if (ev === 'UserPromptSubmit' && !by) endWait('unknown');
      else if (ev === 'SubagentStart' || ev === 'SubagentStop') {
        const type = C.safeName(C.own(payload, 'agent_type'));
        fields = { sub: by, ...(type && { type }) };
      }
      if (!by || !['UserPromptSubmit', 'Stop', 'Interrupt'].includes(ev)) emit(LIFECYCLE.get(ev), fields);
    } else if (!(ev === 'PreToolUse' && C.own(payload, 'review_only') === true)) {
      const info = describe(payload.tool_name);
      if (info.tool) {
        const input = C.own(payload, 'tool_input');
        const hash = ev !== 'PostToolUse' || s.wait ? C.inputHash(payload.tool_name, input, salt) : undefined;
        const call = C.safeId(C.own(payload, 'tool_use_id'));
        const details = info.server ? { tool: info.tool, server: info.server } : { tool: info.tool, class: info.class };
        if (ev === 'PermissionRequest') {
          const mode = C.own(payload, 'permission_mode');
          let reviewer = '';
          if (!AUTO_MODES.has(mode) && reviewerOf) { try { reviewer = reviewerOf(s.transcript, session, s.reviewerState) || ''; } catch {} }
          if (!AUTO_MODES.has(mode) && !AUTO_REVIEWER.test(reviewer)) {
            let exactCall, fallbackCall;
            for (const [id, open] of s.calls) {
              if (open.turn !== turn || open.by !== by || open.tool !== info.tool) continue;
              if (open.hash === hash) exactCall = id;
              fallbackCall = id;
            }
            s.wait = { turn, hash, by, tool: info.tool, call: exactCall ?? fallbackCall };
            emit('wait.start', { why: 'permission', tool: info.tool });
          }
        } else if (ev === 'PreToolUse') {
          if (s.wait?.turn === turn && s.wait.by === by) {
            if (!s.wait.call && s.wait.tool === info.tool && s.wait.hash === hash) s.wait.call = call;
            else if (s.wait.call && !s.calls.has(s.wait.call)) endWait('unknown');
          }
          if (!s.calls.has(call)) C.remember(s.calls, call, { t, by, turn, tool: info.tool, hash }, MAX_CALLS);
          emit(info.server ? 'mcp.start' : 'tool.start', { call, ...details, hash, ...(by && { by }) }, info.server ? 'derived' : 'exact');
          if (info.class === 'execute') {
            for (const touch of shellTouches(C.own(input, 'command'), root, eventCwd)) emit('resource.touch', { call, ...touch, ...(by && { by }) }, 'derived');
          }
          if (info.server && root && eventCwd) {
            for (const touch of mcpTouches(input, { root, cwd: eventCwd, server: info.server })) emit('resource.touch', { call, ...touch, ...(by && { by }) }, 'derived');
          }
        } else {
          const started = s.calls.get(call);
          s.calls.delete(call);
          const actor = by || started?.by || '';
          if (s.wait?.turn === turn && s.wait.by === actor && (s.wait.hash === hash || (s.wait.call && s.wait.call === call))) endWait('allowed');
          const result = resultOf(info, C.own(payload, 'tool_response'));
          const duration = started && t >= started.t ? { ms: t - started.t, msGrade: 'derived' } : {};
          if (info.class === 'edit' && result.ok) {
            for (const p of patchPaths(input, root, eventCwd)) emit('resource.touch', { call, kind: 'file', op: 'write', path: p, ...(actor && { by: actor }) }, 'derived');
          }
          emit(info.server ? 'mcp.end' : 'tool.end', { call, ...details, ...result, ...duration, ...(actor && { by: actor }) },
            info.server || info.class === 'execute' ? 'derived' : 'exact');
        }
      }
    }
    return { agent: provider, session, key, cwd: s.cwd, root, source, events };
  }

  return { provider, routes: [provider], matches, normalise, planConfig, forget: key => sessions.delete(key), size: () => sessions.size };
}

function latestStateDb(dir) {
  const latest = fs.readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isFile() && /^state_\d+\.sqlite$/.test(e.name))
    .map(e => e.name)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
  return latest ? path.join(dir, latest) : '';
}

function containedRollout(rawPath, dirs) {
  const file = typeof rawPath === 'string' && /^\\\\\?\\[A-Za-z]:\\/.test(rawPath) ? rawPath.slice(4) : rawPath;
  if (!C.isLocalAbs(file) || !path.isAbsolute(file)) return '';
  try {
    if (!fs.lstatSync(file).isFile()) return '';
    const realFile = C.localRealSync(file);
    if (!realFile) return '';
    for (const dir of dirs) {
      if (typeof dir !== 'string' || !dir || C.isNetworkPath(dir)) continue;
      const realSessions = C.localRealSync(path.join(dir, 'sessions'));
      if (!realSessions) continue;
      const rel = C.relativeIn(realSessions, realFile);
      if (rel !== null && rel !== '.') return realFile;
    }
  } catch {}
  return '';
}

function rolloutFromDb(session, dirs) {
  if (!C.isSessionId(session)) return '';
  for (const dir of dirs) {
    let db;
    try {
      const file = latestStateDb(dir);
      if (!file) continue;
      db = new (require('node:sqlite').DatabaseSync)(file, { readOnly: true });
      const row = db.prepare('SELECT rollout_path FROM threads WHERE id = ?').get(session);
      if (typeof row?.rollout_path === 'string' && row.rollout_path) return row.rollout_path;
    } catch {} finally { db?.close(); }
  }
  return '';
}

function scanRangeForReviewer(fd, from, to) {
  let end = to, carry = Buffer.alloc(0), scanned = 0, completeEnd = from;
  const parse = line => {
    if (!line.includes('"thread_settings_applied"')) return '';
    try {
      const rev = JSON.parse(line)?.payload?.thread_settings?.approvals_reviewer;
      return typeof rev === 'string' && KNOWN_REVIEWERS.has(rev.toLowerCase()) ? rev.toLowerCase() : '';
    } catch { return ''; }
  };
  while (end > from && scanned < REVIEWER_SCAN_CAP) {
    const start = Math.max(from, end - REVIEWER_CHUNK), len = end - start, buf = Buffer.allocUnsafe(len);
    const got = fs.readSync(fd, buf, 0, len, start), slice = got === len ? buf : buf.subarray(0, got);
    if (completeEnd === from) { const nl = slice.lastIndexOf(0x0a); if (nl >= 0) completeEnd = start + nl + 1; }
    const combined = carry.length ? Buffer.concat([slice, carry]) : slice;
    const firstNl = start > from ? combined.indexOf(0x0a) : -1;
    const body = firstNl >= 0 ? combined.subarray(firstNl + 1) : combined;
    carry = firstNl >= 0 && firstNl <= REVIEWER_CARRY_CAP ? combined.subarray(0, firstNl) : Buffer.alloc(0);
    if (body.includes(REVIEWER_MARKER)) {
      const lines = body.toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0; i--) { const rev = parse(lines[i]); if (rev) return { reviewer: rev, pos: completeEnd }; }
    }
    scanned += len;
    end = start;
  }
  return { reviewer: carry.length && carry.includes(REVIEWER_MARKER) ? parse(carry.toString('utf8')) : '', pos: completeEnd };
}

/** @param {string | null | undefined} transcriptPath @param {string} session @param {any} [state] @param {{ dirs?: string[] }} [options] */
function approvalsReviewer(transcriptPath, session, state = {}, options = {}) {
  try {
    const dirs = Array.isArray(options.dirs) ? options.dirs : configDirs();
    let candidate = typeof transcriptPath === 'string' && transcriptPath ? transcriptPath : state.rawPath || '';
    if (!candidate && !state.lookedUp) {
      state.lookedUp = true;
      candidate = rolloutFromDb(session, dirs);
      if (candidate) state.rawPath = candidate;
    }
    const file = state.file && state.rawInput === candidate ? state.file : containedRollout(candidate, dirs);
    if (!file) return '';
    state.rawInput = candidate;
    const st = fs.statSync(file);
    if (!st.isFile()) return '';
    if (state.file === file && state.size === st.size && state.mtimeMs === st.mtimeMs) return state.reviewer || '';
    const incremental = state.file === file && Number.isSafeInteger(state.pos) && state.pos > 0 && st.size > state.pos;
    const fd = fs.openSync(file, 'r');
    let scanned;
    try { scanned = scanRangeForReviewer(fd, incremental ? state.pos : 0, st.size); } finally { fs.closeSync(fd); }
    Object.assign(state, { file, pos: scanned.pos, size: st.size, mtimeMs: st.mtimeMs });
    if (scanned.reviewer) state.reviewer = scanned.reviewer;
    else if (!incremental) state.reviewer = '';
    return state.reviewer || '';
  } catch { return ''; }
}

const INDEX_READ = 8 * 1024 * 1024, indexes = new Map();
let indexReads = 0;

function readIndex(file, size) {
  const titles = new Map(), length = Math.min(size, INDEX_READ);
  const lines = C.readRangeSync(file, size - length, length).toString('utf8').split('\n');
  if (size > length) lines.shift();
  for (const line of lines) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const title = typeof row?.thread_name === 'string' ? C.cleanText(row.thread_name, 80) : '';
    if (title && C.isSessionId(row.id)) titles.set(row.id, title);
  }
  return titles;
}

function codexTitles(dirs = configDirs()) {
  const titles = new Map();
  for (const dir of dirs) {
    const file = path.join(dir, 'session_index.jsonl');
    try {
      const stat = fs.statSync(file);
      let kept = indexes.get(file);
      if (!kept || kept.mtimeMs !== stat.mtimeMs || kept.size !== stat.size) {
        kept = { mtimeMs: stat.mtimeMs, size: stat.size, titles: readIndex(file, stat.size) };
        indexes.set(file, kept);
        indexReads++;
      }
      for (const [id, title] of kept.titles) titles.set(id, title);
    } catch {}
  }
  return titles;
}

function heldCodexSessions(held, dir) {
  if (!Array.isArray(held)) return null;
  const threads = held.filter(item => item?.agent === provider && C.isSessionId(item.session));
  if (!threads.length) return [];
  let db;
  try {
    const file = latestStateDb(dir);
    if (!file) return null;
    db = new (require('node:sqlite').DatabaseSync)(file, { readOnly: true });
    const lookup = db.prepare('SELECT cwd FROM threads WHERE id = ?');
    return threads.flatMap(({ session }) => {
      const cwd = cwdOf(lookup.get(session)?.cwd);
      return cwd ? [{ agent: provider, session, cwd, source: 'process' }] : [];
    });
  } catch { return null; } finally { db?.close(); }
}

const codexIndexReads = () => indexReads;

module.exports = { createAdapter, configDirs, planConfig, status, liveCodexSessions, heldCodexSessions, codexTitles, codexIndexReads, approvalsReviewer, EVENTS, MARKER };
