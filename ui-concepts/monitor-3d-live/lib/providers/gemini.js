// @ts-check
/* Wyarden 3D monitor: Gemini CLI, from its command hooks (exact events) and from its own record of each session.
 *
 * Hooks (Gemini CLI 0.62.0, docs/hooks/reference.md and its bundle): every payload has session_id, transcript_path,
 * cwd, hook_event_name and an ISO timestamp. BeforeTool adds tool_name and tool_input (and mcp_context for an MCP
 * tool: server_name, tool_name); AfterTool adds tool_response { llmContent, returnDisplay, error }; BeforeAgent the
 * prompt; AfterAgent the prompt and prompt_response; Notification a notification_type ("ToolPermission" while a call
 * waits for the user); SessionStart a source; SessionEnd a reason. No payload names its tool call, so a call is
 * given an id here: BeforeTool opens one, and AfterTool closes the open one with the same tool and input (a hash of
 * them, never the input itself), else the oldest open one of that tool. BeforeTool fires once per call (its
 * scheduler runs the tool with skipBeforeHook), before any permission prompt; a call the user refuses has no
 * AfterTool, and is closed with its result unknown when the turn or the session ends.
 *
 * Records (liveGeminiSessions): <Gemini home>/tmp/<project>/chats/session-<YYYY-MM-DDTHH-MM>-<first 8 of the session
 * id>.jsonl, written by Gemini CLI's ChatRecordingService. Its first line is the session's metadata ({ sessionId,
 * projectHash, startTime, lastUpdated, kind }); the project folder's .project_root holds the folder the session works
 * in. The session id is the one the hooks report (Config.sessionId names both). Gemini CLI holds no file open, so a
 * session is taken to be live while its record was written in the last LIVE_MS.
 *
 * Antigravity also lives under <home>/.gemini: its records are in antigravity*\/brain and its hooks in config/hooks.json
 * (lib/providers/antigravity.js). Nothing here reads either, and its payloads (camelCase) are refused here.
 */
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const contract = require('../contract.js');
const { EVENTS, geminiDir, configDirs, planConfig, status } = require('./gemini-config.js');
const { shellPaths, commandLine, onDisk } = require('../shell-paths.js');
const { mcpTouches } = require('../arg-paths.js');

const provider = 'gemini';
const MAX_SESSIONS = 200;
const MAX_CALLS = 200;
const TOOL_EVENTS = new Set(['BeforeTool', 'AfterTool']);
/* Fields of the other tools' payloads: one of them says the payload is not Gemini CLI's. */
const FOREIGN = ['hookEventName', 'sessionId', 'conversationId', 'workspacePaths', 'toolName', 'toolInput', 'toolCall',
  'permission_mode', 'turn_id', 'tool_use_id', 'prompt_id'];
/* Gemini CLI's own tools: [class, touch kind, op, the argument that names it] (its tool and parameter names). */
const TOOLS = new Map([
  ['read_file', ['read', 'file', 'read', 'file_path']],
  ['read_many_files', ['read']],
  ['write_file', ['edit', 'file', 'write', 'file_path']],
  ['replace', ['edit', 'file', 'write', 'file_path']],
  ['list_directory', ['search', 'dir', 'search', 'dir_path']],
  ['glob', ['search', 'dir', 'search', 'dir_path']],
  ['grep_search', ['search', 'dir', 'search', 'dir_path']],
  ['google_web_search', ['search', 'search', 'search', 'query']],
  ['web_fetch', ['fetch']],
  ['run_shell_command', ['execute']],
  ['ask_user', ['ask']],
  ['invoke_agent', ['agent']]
]);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
const hasText = value => typeof value === 'string' && value.length > 0;
const cwdOf = value => hasText(value) && value.length <= contract.MAX_PATH &&
  contract.isAbsolute(value) && value === contract.cleanText(value, contract.MAX_PATH) ? value : null;

function matches(payload, { source }) {
  if (source !== 'hook' || !isObject(payload)) return false;
  const event = own(payload, 'hook_event_name');
  if (!EVENTS.includes(event) || !contract.isSessionId(own(payload, 'session_id')) || !cwdOf(own(payload, 'cwd')) ||
      !hasText(own(payload, 'timestamp')) || FOREIGN.some(key => Object.hasOwn(payload, key))) return false;
  if (TOOL_EVENTS.has(event)) return hasText(own(payload, 'tool_name')) && isObject(own(payload, 'tool_input'));
  return true;
}

/** The tool's name and server (an MCP tool), and its class. */
function describe(name, mcp) {
  const server = contract.safeName(own(mcp, 'server_name')), tool = contract.safeName(own(mcp, 'tool_name'));
  if (server && tool) return { tool, server };
  const known = TOOLS.get(name);
  return { tool: contract.safeName(name), class: known ? known[0] : name.startsWith('mcp_') ? 'mcp' : 'other' };
}

/** The files, folders and addresses a call names, as resource.touch fields. Nothing of the input is kept but these. */
function touches(name, input, info, root, cwd) {
  if (!root || !cwd) return [];
  if (info.server) return mcpTouches(input, { root, cwd, server: info.server });
  if (name === 'run_shell_command') {
    // The command's text is not kept: only the files and folders it names that are on disk (lib/shell-paths.js).
    const dir = own(input, 'dir_path');
    const validRel = hasText(dir) && dir.length <= contract.MAX_PATH && !dir.includes('\0') && !contract.isAbsolute(dir);
    const from = cwdOf(dir) || (validRel ? contract.flavour(cwd).join(cwd, dir) : cwd);
    return shellPaths(commandLine(own(input, 'command')), { cwd: from, root: root.root }).flatMap(hit => {
      const kept = contract.keptPath(root, from, hit.path);
      return kept == null ? [] : [{ kind: hit.kind, op: hit.op, path: kept }];
    });
  }
  const [, kind, op, field] = TOOLS.get(name) || [];
  if (!kind) return [];
  const value = own(input, field);
  if (!hasText(value) || value !== contract.cleanText(value, contract.MAX_PATH)) return [];
  if (kind === 'search') return [{ kind, op }];
  const kept = contract.keptPath(root, cwd, value);
  if (kept == null) return [];
  // A search of one file is a search of that file, not of a folder: what is on disk says which.
  const whole = contract.isAbsolute(value) ? value : contract.flavour(cwd).join(cwd, value);
  const file = kind === 'dir' && cwdOf(whole) && onDisk(whole) === 'file';
  return [{ kind: file ? 'file' : kind, op, path: kept }];
}

function remember(map, key, value, limit) {
  map.delete(key);
  if (map.size >= limit) map.delete(map.keys().next().value);
  map.set(key, value);
}

function createAdapter(options = {}) {
  const sessions = new Map();
  const salt = options.salt ?? crypto.randomBytes(16).toString('hex');
  let seq = 0;                                   // ids made here are new for as long as the hub runs
  const nextId = kind => kind + '-' + (++seq).toString(36);

  function normalise(payload, { t, source, rootInfo = contract.rootInfo }) {
    const event = payload.hook_event_name, session = payload.session_id, key = provider + ':' + session;
    const cwd = cwdOf(payload.cwd);
    const s = sessions.get(key) || { calls: new Map(), turn: '', wait: null };
    remember(sessions, key, s, MAX_SESSIONS);
    const root = cwd ? rootInfo(cwd) : null;
    const stamp = Date.parse(payload.timestamp);
    const at = Number.isFinite(stamp) ? stamp : undefined;
    const events = [];
    const emit = (ev, fields, grade = 'exact') => events.push({
      v: 1, t, ...(at !== undefined && { at }), agent: provider, session, ws: root?.ws || '', ev, grade, src: 'hook:' + event,
      ...(s.turn && { turn: s.turn }), ...fields
    });
    const endWait = answer => {
      if (!s.wait) return;
      emit('wait.end', { why: 'permission', answer }, 'derived');
      s.wait = null;
    };
    // A call with no AfterTool (refused, cancelled) ends with the turn or the session: its result is not known.
    const closeCalls = () => {
      for (const [call, open] of s.calls) {
        emit(open.info.server ? 'mcp.end' : 'tool.end', { call, ...fieldsOf(open.info), ok: null }, 'derived');
        if (open.sub) emit('subagent.stop', { sub: open.sub, type: open.subType || 'subagent' }, 'derived');
      }
      s.calls.clear();
    };
    const endTurn = outcome => {
      if (!s.turn) return;
      emit('turn.end', { outcome }, 'derived');
      s.turn = '';
    };

    if (event === 'SessionStart') {
      const from = contract.safeName(own(payload, 'source'));
      emit('session.start', { ...(from && { source: from }), ...(root?.name && { root: { name: root.name } }) });
    } else if (event === 'SessionEnd') {
      endWait('unknown');
      closeCalls();
      endTurn('interrupted');
      emit('session.end', { reason: contract.safeName(own(payload, 'reason')) || 'other' });
      sessions.delete(key);                      // a resumed session starts its memory again
    } else if (event === 'BeforeAgent') {
      endWait('unknown');
      closeCalls();
      endTurn('interrupted');                    // no AfterAgent came for the turn before: it was stopped
      s.turn = nextId('turn');
      const prompt = own(payload, 'prompt');
      emit('turn.start', typeof prompt === 'string' ? { chars: prompt.length } : {});
    } else if (event === 'AfterAgent') {
      endWait('unknown');
      closeCalls();
      const reply = own(payload, 'prompt_response');
      if (s.turn) {
        emit('turn.end', { outcome: 'done', asks: typeof reply === 'string' && reply.trimEnd().endsWith('?') });
        s.turn = '';
      }
    } else if (event === 'Notification') {
      if (own(payload, 'notification_type') === 'ToolPermission' && !s.wait) {
        // The prompt is for the call that started last: BeforeTool fires before the scheduler asks.
        const last = [...s.calls.keys()].pop();
        const tool = last ? s.calls.get(last).info.tool : '';
        s.wait = { call: last || '' };
        emit('wait.start', { why: 'permission', ...(tool && { tool }) });
      }
    } else {
      const name = payload.tool_name, input = payload.tool_input;
      const info = describe(name, own(payload, 'mcp_context'));
      const hash = contract.inputHash(name, input, salt);
      const payloadSub = own(payload, 'subagent_id') ?? own(payload, 'agent_id');
      const by = name !== 'invoke_agent' && hasText(payloadSub) && payloadSub !== session ? contract.safeId(payloadSub) : '';
      const subagentOf = callId => {
        const isInvoke = name === 'invoke_agent';
        const inputSub = isInvoke ? (own(input, 'agent_id') ?? own(input, 'subagent_id')) : undefined;
        const response = isInvoke ? own(payload, 'tool_response') : undefined;
        const responseSub = own(response, 'agent_id') ?? own(response, 'subagent_id');
        const rawSub = hasText(inputSub) ? inputSub : hasText(payloadSub) ? payloadSub : hasText(responseSub) ? responseSub : '';
        if (!isInvoke && !rawSub) return null;
        const sub = rawSub && rawSub !== session ? contract.safeId(rawSub) : callId;
        const rawName = isInvoke
          ? (own(input, 'agent_name') ?? own(input, 'name') ?? own(payload, 'agent_name') ?? own(payload, 'agent_type'))
          : (own(payload, 'agent_name') ?? own(payload, 'agent_type'));
        const type = (hasText(rawName) ? contract.safeName(rawName) : '') || 'subagent';
        return { sub, type };
      };
      if (event === 'BeforeTool') {
        const call = nextId('call');
        const subInfo = subagentOf(call);
        remember(s.calls, call, { t, at, hash, name, info, ...(by && { by }), ...(subInfo && { sub: subInfo.sub, subType: subInfo.type }) }, MAX_CALLS);
        emit(info.server ? 'mcp.start' : 'tool.start', { call, ...fieldsOf(info), hash, ...(by && { by }) });
        if (subInfo) emit('subagent.start', { sub: subInfo.sub, type: subInfo.type, parentCall: call }, 'derived');
        for (const touch of touches(name, input, info, root, cwd)) emit('resource.touch', { call, ...touch, ...(by && { by }) }, 'derived');
      } else {
        let call = null, exact = true;
        for (const [id, open] of s.calls) if (open.hash === hash) { call = id; break; }
        if (!call) { exact = false; for (const [id, open] of s.calls) if (open.name === name) { call = id; break; } }
        const open = call ? s.calls.get(call) : null;
        if (call) s.calls.delete(call);
        else call = nextId('call');
        const actor = by || open?.by || '';
        if (s.wait && (s.wait.call === call || !s.wait.call)) endWait('allowed');
        const error = own(own(payload, 'tool_response'), 'error');
        const failed = error !== undefined && error !== null && error !== false;
        const ms = !open ? null : at !== undefined && open.at !== undefined ? at - open.at : t - open.t;
        const endInfo = open ? open.info : info;
        emit(endInfo.server ? 'mcp.end' : 'tool.end', {
          call, ...fieldsOf(endInfo), ok: !failed, ...(failed && { error: 'tool_error' }),
          ...(Number.isFinite(ms) && ms >= 0 && { ms, msGrade: 'derived' }),
          ...(actor && { by: actor })
        }, exact && open ? 'exact' : 'derived');
        const subInfo = subagentOf(call);
        if (open?.sub || subInfo) {
          const sub = open?.sub || subInfo.sub;
          const type = open?.subType || subInfo.type;
          emit('subagent.stop', {
            sub, type,
            ...(Number.isFinite(ms) && ms >= 0 && { ms })
          }, 'derived');
        }
        // A call whose start was not seen (the hub started after it): what it names, from its end.
        if (!open) for (const touch of touches(name, input, info, root, cwd)) emit('resource.touch', { call, ...touch, ...(actor && { by: actor }) }, 'derived');
      }
    }
    return { agent: provider, session, key, cwd, root, source, events };
  }

  return { provider, routes: [provider], matches, normalise, planConfig,
    forget: key => sessions.delete(key), size: () => sessions.size };
}

const fieldsOf = info => info.server ? { tool: info.tool, server: info.server } : { tool: info.tool, class: info.class };

/* ---------- the sessions whose record was written lately ---------- */

const LIVE_MS = 10 * 60 * 1000;  // a record written this lately is a live session's
const NEWEST = 4;                 // records looked at in each project's chats folder, newest name first
const MAX_PROJECTS = 128;         // project folders looked in on one pass
const MAX_STATS = 256;            // records looked at on one pass
const HEAD_BYTES = 16 * 1024;     // the most of a record's first line that is read
const MAX_CACHED = 1024;
const RECORD = /^session-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-([A-Za-z0-9_-]{1,8})\.jsonl$/;
const heads = new Map();          // record -> its session id, '' for none: the first line is written once
const roots = new Map();          // project folder -> the folder its sessions work in, '' for none
const listings = new Map();       // chats folder -> { mtimeMs, names }: the newest record names

function cache(map, key, value) { remember(map, key, value, MAX_CACHED); return value; }

/** The session id in a record's first line, its metadata; '' when it has none of the right shape. */
function headOf(file, suffix) {
  if (heads.has(file)) return heads.get(file);
  let id = '';
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(HEAD_BYTES);
      const n = fs.readSync(fd, buffer, 0, HEAD_BYTES, 0);
      const text = buffer.subarray(0, n).toString('utf8');
      const end = text.indexOf('\n');
      if (end < 0 && n < HEAD_BYTES) return '';  // its first line is not all written yet: looked at again next time
      if (end > 0) {
        let meta = null;
        try { meta = JSON.parse(text.slice(0, end)); } catch { /* a record with no metadata line: no session */ }
        const sessionId = own(meta, 'sessionId');
        if (contract.isSessionId(sessionId) && hasText(own(meta, 'projectHash')) && sessionId.startsWith(suffix) &&
            (own(meta, 'kind') === undefined || own(meta, 'kind') === 'main')) id = sessionId;
      }
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
  return cache(heads, file, id);
}

/** The folder a project's sessions work in, from its .project_root; '' when it cannot be told. */
function rootOf(project) {
  if (roots.has(project)) return roots.get(project);
  let cwd = '';
  try {
    const raw = fs.readFileSync(path.join(project, '.project_root'));
    if (raw.length <= contract.MAX_PATH) cwd = cwdOf(raw.toString('utf8').replace(/\r?\n$/, '')) || '';
  } catch { return ''; }
  return cache(roots, project, cwd);
}

/** The newest record names in a chats folder, listed again only when the folder changed (a record was added). */
function newestIn(chats) {
  const st = fs.statSync(chats);
  if (!st.isDirectory()) return [];
  const kept = listings.get(chats);
  if (kept && kept.mtimeMs === st.mtimeMs) return kept.names;
  const names = [];
  for (const entry of fs.readdirSync(chats, { withFileTypes: true })) if (entry.isFile() && RECORD.test(entry.name)) names.push(entry.name);
  names.sort().reverse();
  return cache(listings, chats, { mtimeMs: st.mtimeMs, names: names.slice(0, NEWEST) }).names;
}

/**
 * Gemini CLI's live sessions: [{ agent, session, cwd, transcript }], one per session, from the records written in
 * the last LIVE_MS. [] when there is no records folder; null when it could not be read (nothing is known then).
 * Bounded: MAX_PROJECTS folders, NEWEST records in each and MAX_STATS records in all. Never throws.
 * @param {{ home?: string, env?: NodeJS.ProcessEnv, now?: number }} [options]
 */
function liveGeminiSessions({ home, env = process.env, now = Date.now() } = {}) {
  try {
    const dir = geminiDir({ home, env });
    if (!dir) return [];
    const tmp = path.join(dir, 'tmp');
    let projects;
    try { projects = fs.readdirSync(tmp, { withFileTypes: true }); } catch (error) { return error.code === 'ENOENT' ? [] : null; }
    const found = new Map();
    let stats = MAX_STATS;
    for (const project of projects.filter(entry => entry.isDirectory()).slice(0, MAX_PROJECTS)) {
      const folder = path.join(tmp, project.name), chats = path.join(folder, 'chats');
      let names;
      try { names = newestIn(chats); } catch { continue; }
      for (const name of names) {
        if (stats-- <= 0) break;
        const file = path.join(chats, name);
        let st;
        try { st = fs.statSync(file); } catch { continue; }
        if (!st.isFile() || now - st.mtimeMs > LIVE_MS) continue;
        const session = headOf(file, RECORD.exec(name)[1]);
        const cwd = session && rootOf(folder);
        if (!session || !cwd || (found.has(session) && found.get(session).mtimeMs >= st.mtimeMs)) continue;
        found.set(session, { mtimeMs: st.mtimeMs, item: { agent: provider, session, cwd, transcript: file } });
      }
    }
    return [...found.values()].map(x => x.item);
  } catch { return null; }
}

module.exports = { createAdapter, configDirs, planConfig, status, liveGeminiSessions, EVENTS, LIVE_MS };
