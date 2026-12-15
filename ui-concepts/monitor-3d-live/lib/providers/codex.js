// @ts-check
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const contract = require('../contract.js');
const { EVENTS, configDirs, planConfig, status } = require('./codex-config.js');
const { liveCodexSessions } = require('./codex-app-server.js');
const { shellPaths, commandLine } = require('../shell-paths.js');
const { mcpTouches } = require('../arg-paths.js');

const provider = 'codex';
const MAX_SESSIONS = 200;
const MAX_CALLS = 200;
const REVIEWER_CHUNK = 256 * 1024;
const REVIEWER_SCAN_CAP = 32 * 1024 * 1024;
const REVIEWER_CARRY_CAP = 256 * 1024;
const REVIEWER_MARKER = Buffer.from('"thread_settings_applied"');
const AUTO_REVIEWER = /^(?:auto[_-]review|guardian(?:_subagent)?)$/i;
const AUTO_PERMISSION_MODES = new Set(['dontAsk', 'bypassPermissions']);
const KNOWN_REVIEWERS = new Set(['user', 'auto_review', 'auto-review', 'guardian_subagent']);
const permissionModes = new Set(['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions']);
const own = (value, key) => value && typeof value === 'object' && Object.hasOwn(value, key) ? value[key] : undefined;
const hasText = value => typeof value === 'string' && value.length > 0;
const cwdOf = value => hasText(value) && value.length <= contract.MAX_PATH &&
  contract.isAbsolute(value) && value === contract.cleanText(value, contract.MAX_PATH) ? value : null;
const lifecycle = new Map([
  ['SessionStart', 'session.start'], ['SessionEnd', 'session.end'], ['UserPromptSubmit', 'turn.start'],
  ['Stop', 'turn.end'], ['Interrupt', 'turn.end'], ['SubagentStart', 'subagent.start'], ['SubagentStop', 'subagent.stop']
]);

function matches(payload, { source }) {
  const event = own(payload, 'hook_event_name');
  const transcript = own(payload, 'transcript_path');
  if (source !== 'hook' || !EVENTS.includes(event) || !cwdOf(own(payload, 'cwd')) ||
      !contract.isSessionId(own(payload, 'session_id')) || (transcript !== null && typeof transcript !== 'string')) return false;
  if (event === 'SessionEnd') return own(payload, 'reason') === 'other' && own(payload, 'model') === undefined && transcript === null;
  if (!hasText(own(payload, 'model')) || !permissionModes.has(own(payload, 'permission_mode'))) return false;
  if (event === 'SessionStart') {
    const model = own(payload, 'model');
    return ['startup', 'resume', 'clear', 'compact', 'fork'].includes(own(payload, 'source')) &&
      (transcript === null || (!/^claude-/i.test(model) && /(?:^|[\\/])rollout-/.test(transcript)));
  }
  if (!hasText(own(payload, 'turn_id'))) return false;
  if (['PreToolUse', 'PostToolUse', 'PermissionRequest'].includes(event) && !hasText(own(payload, 'tool_name'))) return false;
  if (event === 'PreToolUse' || event === 'PostToolUse') return hasText(own(payload, 'tool_use_id'));
  if (event === 'SubagentStart' || event === 'SubagentStop') return hasText(own(payload, 'agent_id'));
  return true;
}

function describe(name) {
  const tool = contract.safeName(name);
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) {
    const server = contract.safeName(mcp[1]), mcpTool = contract.safeName(mcp[2]);
    if (server && mcpTool) return { tool: mcpTool, server, class: 'mcp' };
  }
  return { tool, class: name === 'Bash' ? 'execute' : name === 'apply_patch' ? 'edit' : 'other' };
}

function resultOf(info, response) {
  if (info.server && own(response, 'isError') === true) return { ok: false, error: 'tool_error' };
  // Unified exec sends raw output. A PostToolUse receipt is tool completion, with no exit status.
  // Only an explicit numeric field can establish a command's exit status.
  const exitCode = info.class === 'execute' ? own(response, 'exit_code') : undefined;
  if (Number.isInteger(exitCode) && exitCode !== 0) return { ok: false, error: 'tool_error' };
  return { ok: true };
}

function patchPaths(input, root, cwd) {
  const text = own(input, 'command');
  if (typeof text !== 'string' || !text.startsWith('*** Begin Patch') || !root) return [];
  const paths = new Map();
  // At most 32 paths per patch are published, even when one patch edits hundreds of files.
  for (const match of text.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): ([^\r\n]+)$/gm)) {
    const file = contract.keptPath(root, cwd, match[1]);
    if (file) paths.set(JSON.stringify(file), file);
    if (paths.size === 32) break;
  }
  return [...paths.values()];
}

function remember(map, key, value, limit) {
  map.delete(key);
  if (map.size >= limit) map.delete(map.keys().next().value);
  map.set(key, value);
}

function createAdapter(options = {}) {
  const sessions = new Map();
  const salt = options.salt ?? crypto.randomBytes(16).toString('hex');
  const reviewerOf = typeof options.reviewerOf === 'function' ? options.reviewerOf : null;

  function normalise(payload, { t, source, rootInfo = contract.rootInfo }) {
    const event = payload.hook_event_name;
    const session = payload.session_id;
    const key = provider + ':' + session;
    const eventCwd = cwdOf(payload.cwd);
    const s = sessions.get(key) || { cwd: eventCwd, calls: new Map(), wait: null, transcript: null, reviewerState: {} };
    if (event === 'SessionStart' || event === 'UserPromptSubmit') s.cwd = eventCwd;
    const transcript = own(payload, 'transcript_path');
    if (typeof transcript === 'string' && transcript) s.transcript = transcript;
    remember(sessions, key, s, MAX_SESSIONS);
    const root = rootInfo(s.cwd);
    const events = [];
    const turn = contract.safeId(own(payload, 'turn_id'));
    const by = contract.safeId(own(payload, 'agent_id'));
    const emit = (ev, fields, grade = 'exact') => events.push({
      v: 1, t, agent: provider, session, ws: root?.ws || '', ev, grade, src: 'hook:' + event,
      ...(turn && { turn }), ...fields
    });
    const endWait = (answer) => {
      if (!s.wait) return;
      emit('wait.end', { why: 'permission', answer }, 'derived');
      s.wait = null;
    };

    if (lifecycle.has(event)) {
      let fields = {};
      if (event === 'SessionStart') {
        fields = { source: payload.source, model: contract.safeName(payload.model) };
        if (root?.name) fields.root = { name: root.name };
      } else if (event === 'SessionEnd') {
        fields.reason = 'other';
        sessions.delete(key);
      } else if (event === 'Stop' || event === 'Interrupt') {
        if (!by) {
          if (s.wait?.turn === turn) endWait('unknown');
          fields.outcome = event === 'Stop' ? 'done' : 'interrupted';
        } else if (s.wait?.turn === turn && s.wait.by === by) {
          endWait('unknown');
        }
      } else if (event === 'UserPromptSubmit' && !by) {
        endWait('unknown');
      } else if (event === 'SubagentStart' || event === 'SubagentStop') {
        fields = { sub: by };
        const type = contract.safeName(own(payload, 'agent_type'));
        if (type) fields.type = type;
      }
      if (!by || !['UserPromptSubmit', 'Stop', 'Interrupt'].includes(event)) emit(lifecycle.get(event), fields);
    } else {
      if (event === 'PreToolUse' && own(payload, 'review_only') === true) {
        return { agent: provider, session, key, cwd: s.cwd, root, source, events };
      }
      const info = describe(payload.tool_name);
      if (!info.tool) return { agent: provider, session, key, cwd: s.cwd, root, source, events };
      const input = own(payload, 'tool_input');
      const hash = event !== 'PostToolUse' || s.wait ? contract.inputHash(payload.tool_name, input, salt) : undefined;
      const call = contract.safeId(own(payload, 'tool_use_id'));
      const details = info.server ? { tool: info.tool, server: info.server } : { tool: info.tool, class: info.class };
      if (event === 'PermissionRequest') {
        // Codex fires PermissionRequest hooks before routing to its automatic approval reviewer (Guardian).
        // Under auto_review, dontAsk, or bypassPermissions no human prompt is shown, so do not mark "needs you".
        const mode = own(payload, 'permission_mode');
        let reviewer = '';
        if (!AUTO_PERMISSION_MODES.has(mode) && reviewerOf) {
          try { reviewer = reviewerOf(s.transcript, session, s.reviewerState) || ''; } catch { reviewer = ''; }
        }
        if (!AUTO_PERMISSION_MODES.has(mode) && !AUTO_REVIEWER.test(reviewer)) {
          let exactCall, fallbackCall;
          for (const [id, open] of s.calls) {
            if (open.turn !== turn || open.by !== by || open.tool !== info.tool) continue;
            if (open.hash === hash) exactCall = id;
            fallbackCall = id;
          }
          s.wait = { turn, hash, by, tool: info.tool, call: exactCall ?? fallbackCall };
          emit('wait.start', { why: 'permission', tool: info.tool });
        }
      } else if (event === 'PreToolUse') {
        if (s.wait && s.wait.turn === turn && s.wait.by === by) {
          if (!s.wait.call && s.wait.tool === info.tool && s.wait.hash === hash) s.wait.call = call;
          else if (s.wait.call && !s.calls.has(s.wait.call)) endWait('unknown');
        }
        if (!s.calls.has(call)) remember(s.calls, call, { t, by, turn, tool: info.tool, hash }, MAX_CALLS);
        emit(info.server ? 'mcp.start' : 'tool.start', { call, ...details, hash, ...(by && { by }) }, info.server ? 'derived' : 'exact');
        // The command's text is not kept: only the files and folders it names that are on disk (lib/shell-paths.js).
        if (info.class === 'execute' && root && eventCwd) {
          for (const hit of shellPaths(commandLine(own(input, 'command')), { cwd: eventCwd, root: root.root })) {
            const path = contract.keptPath(root, eventCwd, hit.path);
            if (path) emit('resource.touch', { call, kind: hit.kind, op: hit.op, path, ...(by && { by }) }, 'derived');
          }
        }
        // An MCP call's arguments are not kept either: only the files, folders and addresses they name (lib/arg-paths.js).
        if (info.server && root && eventCwd) {
          for (const touch of mcpTouches(input, { root, cwd: eventCwd, server: info.server })) {
            emit('resource.touch', { call, ...touch, ...(by && { by }) }, 'derived');
          }
        }
      } else {
        const started = s.calls.get(call);
        s.calls.delete(call);
        const actor = by || started?.by || '';
        if (s.wait?.turn === turn && s.wait.by === actor && (s.wait.hash === hash || (s.wait.call && s.wait.call === call))) {
          endWait('allowed');
        }
        const result = resultOf(info, own(payload, 'tool_response'));
        const duration = started && t >= started.t ? { ms: t - started.t, msGrade: 'derived' } : {};
        if (info.class === 'edit' && result.ok) {
          for (const path of patchPaths(input, root, eventCwd)) {
            emit('resource.touch', { call, kind: 'file', op: 'write', path, ...(actor && { by: actor }) }, 'derived');
          }
        }
        emit(info.server ? 'mcp.end' : 'tool.end', { call, ...details, ...result, ...duration, ...(actor && { by: actor }) },
          info.server || info.class === 'execute' ? 'derived' : 'exact');
      }
    }
    return { agent: provider, session, key, cwd: s.cwd, root, source, events };
  }

  return { provider, routes: [provider], matches, normalise, planConfig,
    forget: key => sessions.delete(key), size: () => sessions.size };
}

function stripExtendedDrive(file) {
  return typeof file === 'string' && /^\\\\\?\\[A-Za-z]:\\/.test(file) ? file.slice(4) : file;
}

function containedRollout(rawPath, dirs) {
  const file = stripExtendedDrive(rawPath);
  if (typeof file !== 'string' || !file || file.length > contract.MAX_PATH || file.includes('\0') ||
      !contract.isAbsolute(file) || contract.isNetworkPath(file) || !path.isAbsolute(file)) return '';
  try {
    if (!fs.lstatSync(file).isFile()) return '';
    const realFile = fs.realpathSync(file);
    for (const dir of dirs) {
      if (typeof dir !== 'string' || !dir || contract.isNetworkPath(dir)) continue;
      let realSessions;
      try { realSessions = fs.realpathSync(path.join(dir, 'sessions')); } catch { continue; }
      const rel = contract.relativeIn(realSessions, realFile);
      if (rel !== null && rel !== '.') return realFile;
    }
  } catch { /* missing or unreadable */ }
  return '';
}

function rolloutFromDb(session, dirs) {
  if (!contract.isSessionId(session)) return '';
  for (const dir of dirs) {
    let db;
    try {
      const latest = fs.readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.isFile() && /^state_\d+\.sqlite$/.test(entry.name))
        .map(entry => entry.name)
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
      if (!latest) continue;
      const { DatabaseSync } = require('node:sqlite');
      db = new DatabaseSync(path.join(dir, latest), { readOnly: true });
      const row = db.prepare('SELECT rollout_path FROM threads WHERE id = ?').get(session);
      if (typeof row?.rollout_path === 'string' && row.rollout_path) return row.rollout_path;
    } catch { /* no sqlite index or unavailable runtime */ }
    finally { if (db) db.close(); }
  }
  return '';
}

function scanRangeForReviewer(fd, from, to) {
  let end = to;
  let carry = Buffer.alloc(0);
  let scanned = 0;
  let completeEnd = from;
  const parseLine = line => {
    if (!line.includes('"thread_settings_applied"')) return '';
    try {
      const row = JSON.parse(line);
      const rev = row?.payload?.thread_settings?.approvals_reviewer;
      return typeof rev === 'string' && KNOWN_REVIEWERS.has(rev.toLowerCase()) ? rev.toLowerCase() : '';
    } catch { return ''; }
  };
  while (end > from && scanned < REVIEWER_SCAN_CAP) {
    const start = Math.max(from, end - REVIEWER_CHUNK);
    const len = end - start;
    const buf = Buffer.allocUnsafe(len);
    const got = fs.readSync(fd, buf, 0, len, start);
    const slice = got === len ? buf : buf.subarray(0, got);
    if (completeEnd === from) {
      const lastNl = slice.lastIndexOf(0x0a);
      if (lastNl >= 0) completeEnd = start + lastNl + 1;
    }
    const combined = carry.length ? Buffer.concat([slice, carry]) : slice;
    const firstNl = start > from ? combined.indexOf(0x0a) : -1;
    const body = firstNl >= 0 ? combined.subarray(firstNl + 1) : combined;
    carry = firstNl >= 0 && firstNl <= REVIEWER_CARRY_CAP ? combined.subarray(0, firstNl) : Buffer.alloc(0);
    if (body.includes(REVIEWER_MARKER)) {
      const lines = body.toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        const rev = parseLine(lines[i]);
        if (rev) return { reviewer: rev, pos: completeEnd };
      }
    }
    scanned += len;
    end = start;
  }
  if (carry.length && carry.includes(REVIEWER_MARKER)) return { reviewer: parseLine(carry.toString('utf8')), pos: completeEnd };
  return { reviewer: '', pos: completeEnd };
}

/**
 * The active approvals reviewer ('user', 'auto_review', 'auto-review', 'guardian_subagent', or '')
 * from a Codex session's rollout file (`thread_settings_applied`). Bounded, incremental, and only
 * reads regular files contained inside `<codex home>/sessions`. Never throws.
 * @param {string | null | undefined} transcriptPath
 * @param {string} session
 * @param {any} [state]
 * @param {{ dirs?: string[] }} [options]
 */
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
    const from = incremental ? state.pos : 0;
    const fd = fs.openSync(file, 'r');
    let scanned = { reviewer: '', pos: from };
    try { scanned = scanRangeForReviewer(fd, from, st.size); }
    finally { fs.closeSync(fd); }
    state.file = file;
    state.pos = scanned.pos;
    state.size = st.size;
    state.mtimeMs = st.mtimeMs;
    if (scanned.reviewer) state.reviewer = scanned.reviewer;
    else if (!incremental) state.reviewer = '';
    return state.reviewer || '';
  } catch { return ''; }
}

// Codex names each thread's tab in session_index.jsonl, appending a line when the name changes.
const INDEX_READ = 8 * 1024 * 1024;   // only the newest part of a larger index is read
const indexes = new Map();            // file -> { mtimeMs, size, titles }
let indexReads = 0;                   // how many times an index was (re)read: it changes when Codex wrote one

function readIndex(file, size) {
  const titles = new Map();
  const length = Math.min(size, INDEX_READ);
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(file, 'r');
  let got = 0;
  try {
    while (got < length) {
      const n = fs.readSync(fd, buffer, got, length - got, size - length + got);
      if (n === 0) break;
      got += n;
    }
  } finally { fs.closeSync(fd); }
  const lines = buffer.subarray(0, got).toString('utf8').split('\n');
  if (size > length) lines.shift();   // cut mid-line
  for (const line of lines) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const title = typeof row?.thread_name === 'string' ? contract.cleanText(row.thread_name, 80) : '';
    if (title && contract.isSessionId(row.id)) titles.set(row.id, title);   // a later line wins
  }
  return titles;
}

/** Each thread's tab title, by thread id, from the profiles' indexes. A file is read again only when it changes. */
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
    } catch { /* no index in this profile */ }
  }
  return titles;
}

/** A desktop app-server can hold several threads from one cwd. Resolve only the open IDs in Codex's workspace index. */
function heldCodexSessions(held, dir) {
  if (!Array.isArray(held)) return null;
  const threads = held.filter(item => item?.agent === provider && contract.isSessionId(item.session));
  if (!threads.length) return [];
  let db;
  try {
    const indexes = fs.readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.isFile() && /^state_\d+\.sqlite$/.test(entry.name))
      .map(entry => entry.name);
    const latest = indexes.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
    if (!latest) return null;
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(path.join(dir, latest), { readOnly: true });
    const lookup = db.prepare('SELECT cwd FROM threads WHERE id = ?');
    return threads.flatMap(({ session }) => {
      const cwd = cwdOf(lookup.get(session)?.cwd);
      return cwd ? [{ agent: provider, session, cwd, source: 'process' }] : [];
    });
  } catch { return null; } // The runtime or profile may lack a readable index. That is not a closed session.
  finally { if (db) db.close(); }
}

/** A number that changes each time codexTitles reads an index again: Codex wrote to it. */
const codexIndexReads = () => indexReads;

module.exports = { createAdapter, configDirs, planConfig, status, liveCodexSessions, heldCodexSessions, codexTitles, codexIndexReads, approvalsReviewer, EVENTS };
