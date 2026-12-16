// @ts-check
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../contract.js');
const { EVENTS, geminiDir, configDirs, planConfig, status } = require('./gemini-config.js');
const { shellTouches, onDisk } = require('../shell-paths.js');
const { mcpTouches } = require('../arg-paths.js');

const provider = 'gemini', MAX_SESSIONS = 200, MAX_CALLS = 200, TOOL_EVENTS = new Set(['BeforeTool', 'AfterTool']);
const FOREIGN = ['hookEventName', 'sessionId', 'conversationId', 'workspacePaths', 'toolName', 'toolInput', 'toolCall',
  'permission_mode', 'turn_id', 'tool_use_id', 'prompt_id'];
const TOOLS = new Map([
  ['read_file', ['read', 'file', 'read', 'file_path']], ['read_many_files', ['read']],
  ['write_file', ['edit', 'file', 'write', 'file_path']], ['replace', ['edit', 'file', 'write', 'file_path']],
  ['list_directory', ['search', 'dir', 'search', 'dir_path']], ['glob', ['search', 'dir', 'search', 'dir_path']],
  ['grep_search', ['search', 'dir', 'search', 'dir_path']], ['google_web_search', ['search', 'search', 'search', 'query']],
  ['web_fetch', ['fetch']], ['run_shell_command', ['execute']], ['ask_user', ['ask']], ['invoke_agent', ['agent']]
]);
const hasText = v => typeof v === 'string' && v.length > 0;
const cwdOf = v => (C.cleanAbs(v) ? v : null);
const fieldsOf = info => (info.server ? { tool: info.tool, server: info.server } : { tool: info.tool, class: info.class });

function matches(payload, { source }) {
  if (source !== 'hook' || !C.isObject(payload)) return false;
  const ev = C.own(payload, 'hook_event_name');
  if (!EVENTS.includes(ev) || !C.isSessionId(C.own(payload, 'session_id')) || !cwdOf(C.own(payload, 'cwd')) ||
      !hasText(C.own(payload, 'timestamp')) || FOREIGN.some(k => Object.hasOwn(payload, k))) return false;
  return !TOOL_EVENTS.has(ev) || (hasText(C.own(payload, 'tool_name')) && C.isObject(C.own(payload, 'tool_input')));
}

function describe(name, mcp) {
  const server = C.safeName(C.own(mcp, 'server_name')), tool = C.safeName(C.own(mcp, 'tool_name'));
  if (server && tool) return { tool, server };
  const known = TOOLS.get(name);
  return { tool: C.safeName(name), class: known ? known[0] : name.startsWith('mcp_') ? 'mcp' : 'other' };
}

function touches(name, input, info, root, cwd) {
  if (!root || !cwd) return [];
  if (info.server) return mcpTouches(input, { root, cwd, server: info.server });
  if (name === 'run_shell_command') {
    const dir = C.own(input, 'dir_path');
    const validRel = hasText(dir) && dir.length <= C.MAX_PATH && !dir.includes('\0') && !C.isAbsolute(dir);
    return shellTouches(C.own(input, 'command'), root, cwdOf(dir) || (validRel ? C.flavour(cwd).join(cwd, dir) : cwd));
  }
  const [, kind, op, field] = TOOLS.get(name) || [];
  if (!kind) return [];
  const value = C.own(input, field);
  if (!hasText(value) || value !== C.cleanText(value, C.MAX_PATH)) return [];
  if (kind === 'search') return [{ kind, op }];
  const kept = C.keptPath(root, cwd, value);
  if (kept == null) return [];
  const whole = C.isAbsolute(value) ? value : C.flavour(cwd).join(cwd, value);
  return [{ kind: kind === 'dir' && cwdOf(whole) && onDisk(whole) === 'file' ? 'file' : kind, op, path: kept }];
}

function createAdapter(options = {}) {
  const sessions = new Map(), salt = options.salt ?? crypto.randomBytes(16).toString('hex');
  let seq = 0;
  const nextId = kind => kind + '-' + (++seq).toString(36);

  function normalise(payload, { t, source, rootInfo = C.rootInfo }) {
    const ev = payload.hook_event_name, session = payload.session_id, key = provider + ':' + session, cwd = cwdOf(payload.cwd);
    const s = C.remember(sessions, key, sessions.get(key) || { calls: new Map(), turn: '', wait: null }, MAX_SESSIONS);
    const root = cwd ? rootInfo(cwd) : null, stamp = Date.parse(payload.timestamp), at = Number.isFinite(stamp) ? stamp : undefined;
    const events = [];
    const emit = (name, fields, grade = 'exact') => events.push({
      v: 1, t, ...(at !== undefined && { at }), agent: provider, session, ws: root?.ws || '', ev: name, grade, src: 'hook:' + ev,
      ...(s.turn && { turn: s.turn }), ...fields
    });
    const endWait = answer => { if (s.wait) { emit('wait.end', { why: 'permission', answer }, 'derived'); s.wait = null; } };
    const closeCalls = () => {
      for (const [call, open] of s.calls) {
        emit(open.info.server ? 'mcp.end' : 'tool.end', { call, ...fieldsOf(open.info), ok: null }, 'derived');
        if (open.sub) emit('subagent.stop', { sub: open.sub, type: open.subType || 'subagent' }, 'derived');
      }
      s.calls.clear();
    };
    const endTurn = outcome => { if (s.turn) { emit('turn.end', { outcome }, 'derived'); s.turn = ''; } };

    if (ev === 'SessionStart') {
      const from = C.safeName(C.own(payload, 'source'));
      emit('session.start', { ...(from && { source: from }), ...(root?.name && { root: { name: root.name } }) });
    } else if (ev === 'SessionEnd') {
      endWait('unknown'); closeCalls(); endTurn('interrupted');
      emit('session.end', { reason: C.safeName(C.own(payload, 'reason')) || 'other' });
      sessions.delete(key);
    } else if (ev === 'BeforeAgent') {
      endWait('unknown'); closeCalls(); endTurn('interrupted');
      s.turn = nextId('turn');
      const prompt = C.own(payload, 'prompt');
      emit('turn.start', typeof prompt === 'string' ? { chars: prompt.length } : {});
    } else if (ev === 'AfterAgent') {
      endWait('unknown'); closeCalls();
      const reply = C.own(payload, 'prompt_response');
      if (s.turn) { emit('turn.end', { outcome: 'done', asks: typeof reply === 'string' && reply.trimEnd().endsWith('?') }); s.turn = ''; }
    } else if (ev === 'Notification') {
      if (C.own(payload, 'notification_type') === 'ToolPermission' && !s.wait) {
        const last = [...s.calls.keys()].pop(), tool = last ? s.calls.get(last).info.tool : '';
        s.wait = { call: last || '' };
        emit('wait.start', { why: 'permission', ...(tool && { tool }) });
      }
    } else {
      const name = payload.tool_name, input = payload.tool_input, info = describe(name, C.own(payload, 'mcp_context'));
      const hash = C.inputHash(name, input, salt), payloadSub = C.own(payload, 'subagent_id') ?? C.own(payload, 'agent_id');
      const by = name !== 'invoke_agent' && hasText(payloadSub) && payloadSub !== session ? C.safeId(payloadSub) : '';
      const subagentOf = callId => {
        const isInvoke = name === 'invoke_agent';
        const inputSub = isInvoke ? (C.own(input, 'agent_id') ?? C.own(input, 'subagent_id')) : undefined;
        const resp = isInvoke ? C.own(payload, 'tool_response') : undefined;
        const respSub = C.own(resp, 'agent_id') ?? C.own(resp, 'subagent_id');
        const rawSub = hasText(inputSub) ? inputSub : hasText(payloadSub) ? payloadSub : hasText(respSub) ? respSub : '';
        if (!isInvoke && (!rawSub || rawSub === session)) return null;
        const rawName = (isInvoke ? (C.own(input, 'agent_name') ?? C.own(input, 'name')) : undefined) ?? C.own(payload, 'agent_name') ?? C.own(payload, 'agent_type');
        return { sub: rawSub && rawSub !== session ? C.safeId(rawSub) : callId, type: (hasText(rawName) ? C.safeName(rawName) : '') || 'subagent' };
      };
      if (ev === 'BeforeTool') {
        const call = nextId('call'), subInfo = subagentOf(call);
        C.remember(s.calls, call, { t, at, hash, name, info, ...(by && { by }), ...(subInfo && { sub: subInfo.sub, subType: subInfo.type }) }, MAX_CALLS);
        emit(info.server ? 'mcp.start' : 'tool.start', { call, ...fieldsOf(info), hash, ...(by && { by }) });
        if (subInfo) emit('subagent.start', { sub: subInfo.sub, type: subInfo.type, parentCall: call }, 'derived');
        for (const touch of touches(name, input, info, root, cwd)) emit('resource.touch', { call, ...touch, ...(by && { by }) }, 'derived');
      } else {
        let call = null, exact = true;
        for (const [id, open] of s.calls) if (open.hash === hash) { call = id; break; }
        if (!call) { exact = false; for (const [id, open] of s.calls) if (open.name === name) { call = id; break; } }
        const open = call ? s.calls.get(call) : null;
        if (call) s.calls.delete(call); else call = nextId('call');
        const actor = by || open?.by || '';
        if (s.wait && (s.wait.call === call || !s.wait.call)) endWait('allowed');
        const err = C.own(C.own(payload, 'tool_response'), 'error'), failed = err !== undefined && err !== null && err !== false;
        const ms = !open ? null : at !== undefined && open.at !== undefined ? at - open.at : t - open.t;
        const endInfo = open ? open.info : info;
        emit(endInfo.server ? 'mcp.end' : 'tool.end', {
          call, ...fieldsOf(endInfo), ok: !failed, ...(failed && { error: 'tool_error' }),
          ...(Number.isFinite(ms) && ms >= 0 && { ms, msGrade: 'derived' }), ...(actor && { by: actor })
        }, exact && open ? 'exact' : 'derived');
        const subInfo = subagentOf(call);
        if (open?.sub || subInfo) {
          emit('subagent.stop', { sub: open?.sub || subInfo.sub, type: open?.subType || subInfo.type, ...(Number.isFinite(ms) && ms >= 0 && { ms }) }, 'derived');
        }
        if (!open) for (const touch of touches(name, input, info, root, cwd)) emit('resource.touch', { call, ...touch, ...(actor && { by: actor }) }, 'derived');
      }
    }
    return { agent: provider, session, key, cwd, root, source, events };
  }

  return { provider, routes: [provider], matches, normalise, planConfig, forget: key => sessions.delete(key), size: () => sessions.size };
}

const LIVE_MS = 10 * 60_000, NEWEST = 4, MAX_PROJECTS = 128, MAX_STATS = 256, HEAD_BYTES = 16 * 1024, MAX_CACHED = 1024;
const RECORD = /^session-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-([A-Za-z0-9_-]{1,8})\.jsonl$/;
const heads = new Map(), roots = new Map(), listings = new Map();

function headOf(file, suffix) {
  if (heads.has(file)) return heads.get(file);
  let id = '';
  try {
    const buf = C.readRangeSync(file, 0, HEAD_BYTES), text = buf.toString('utf8'), end = text.indexOf('\n');
    if (end < 0 && buf.length < HEAD_BYTES) return '';
    if (end > 0) {
      let meta = null;
      try { meta = JSON.parse(text.slice(0, end)); } catch {}
      const sid = C.own(meta, 'sessionId');
      if (C.isSessionId(sid) && hasText(C.own(meta, 'projectHash')) && sid.startsWith(suffix) &&
          (C.own(meta, 'kind') === undefined || C.own(meta, 'kind') === 'main')) id = sid;
    }
  } catch { return ''; }
  return C.remember(heads, file, id, MAX_CACHED);
}

function rootOf(project) {
  if (roots.has(project)) return roots.get(project);
  let cwd = '';
  try {
    const rootFile = path.join(project, '.project_root'), st = fs.lstatSync(rootFile);
    if (st.isFile() && st.size <= C.MAX_PATH) {
      const raw = fs.readFileSync(rootFile);
      if (raw.length <= C.MAX_PATH) cwd = cwdOf(raw.toString('utf8').replace(/\r?\n$/, '')) || '';
    }
  } catch { return ''; }
  return C.remember(roots, project, cwd, MAX_CACHED);
}

function newestIn(chats) {
  const st = fs.lstatSync(chats);
  if (!st.isDirectory()) return [];
  const kept = listings.get(chats);
  if (kept && kept.mtimeMs === st.mtimeMs) return kept.names;
  const names = fs.readdirSync(chats, { withFileTypes: true }).filter(e => e.isFile() && RECORD.test(e.name)).map(e => e.name).sort().reverse();
  return C.remember(listings, chats, { mtimeMs: st.mtimeMs, names: names.slice(0, NEWEST) }, MAX_CACHED).names;
}

/** @param {{ home?: string, env?: NodeJS.ProcessEnv, now?: number }} [options] */
function liveGeminiSessions({ home, env = process.env, now = Date.now() } = {}) {
  try {
    const dir = geminiDir({ home, env });
    if (!dir) return [];
    const tmp = path.join(dir, 'tmp');
    let projects;
    try {
      if (!fs.lstatSync(tmp).isDirectory() || !C.localRealSync(tmp)) return [];
      projects = fs.readdirSync(tmp, { withFileTypes: true });
    } catch (e) { return e.code === 'ENOENT' ? [] : null; }
    const found = new Map();
    let stats = MAX_STATS;
    for (const project of projects.filter(e => e.isDirectory()).slice(0, MAX_PROJECTS)) {
      const folder = path.join(tmp, project.name), chats = path.join(folder, 'chats');
      let names;
      try { names = newestIn(chats); } catch { continue; }
      for (const name of names) {
        if (stats-- <= 0) break;
        const file = path.join(chats, name);
        let st;
        try { st = fs.lstatSync(file); } catch { continue; }
        if (!st.isFile() || now - st.mtimeMs > LIVE_MS) continue;
        const session = headOf(file, RECORD.exec(name)[1]), cwd = session && rootOf(folder);
        if (!session || !cwd || found.get(session)?.mtimeMs >= st.mtimeMs) continue;
        found.set(session, { mtimeMs: st.mtimeMs, item: { agent: provider, session, cwd, transcript: file } });
      }
    }
    return [...found.values()].map(x => x.item);
  } catch { return null; }
}

module.exports = { createAdapter, configDirs, planConfig, status, liveGeminiSessions, EVENTS, LIVE_MS };
