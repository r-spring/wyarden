// @ts-check
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const C = require('../contract.js');
const { MAX_BYTES, detectStyle, serialize, rollUp } = require('../install.js');
const { EVENTS: COMMAND_EVENTS, tagHookPayload, hookAcknowledgement } = require('../hook-bridge.js');
const { shellTouches, onDisk } = require('../shell-paths.js');
const { argPaths, NAMED } = require('../arg-paths.js');

const provider = 'antigravity', FILE = 'hooks.json', GROUP = 'wyarden-monitor-antigravity';
const EVENTS = COMMAND_EVENTS.antigravity, TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse']);
const TOOL_CLASSES = new Map([['call_mcp_tool', 'mcp'], ['run_command', 'execute'], ['read_url_content', 'fetch'], ['invoke_subagent', 'agent'], ['ask_question', 'ask']]);
const TARGETS = new Map([
  ['read_file', ['file', 'read', 'Path']], ['view_file', ['file', 'read', 'AbsolutePath']],
  ['write_file', ['file', 'write', 'Path']], ['edit_file', ['file', 'write', 'Path']],
  ['write_to_file', ['file', 'write', 'TargetFile']], ['replace_file_content', ['file', 'write', 'TargetFile']],
  ['multi_replace_file_content', ['file', 'write', 'TargetFile']], ['list_dir', ['dir', 'search', 'DirectoryPath']],
  ['find_by_name', ['dir', 'search', 'SearchDirectory']], ['grep_search', ['dir', 'search', 'SearchPath']],
  ['read_url_content', ['url', 'read', 'Url']], ['search_web', ['search', 'search', 'query']]
]);
const index = v => Number.isSafeInteger(v) && v >= 0;
const validPath = v => C.cleanAbs(v);
const eagerMcp = name => name.startsWith('mcp_');

function childSubagentId(payload, call, parentSession) {
  for (const box of [payload, C.own(payload, 'toolOutput'), C.own(payload, 'toolResponse'), C.own(payload, 'toolResult'),
      C.own(payload, 'tool_response'), C.own(call, 'output'), C.own(call, 'result')]) {
    if (!C.isObject(box)) continue;
    const raw = box === payload ? (C.own(box, 'subagentConversationId') ?? C.own(box, 'subagentId'))
      : (C.own(box, 'conversationId') ?? C.own(box, 'subagentConversationId') ?? C.own(box, 'subagentId'));
    if (C.isSessionId(raw) && raw !== parentSession) return C.safeId(raw);
  }
  return '';
}

function subagentTypeOf(args, payload) {
  const raw = C.own(args, 'Role') ?? C.own(args, 'TypeName') ?? C.own(args, 'role') ?? C.own(args, 'type') ??
    C.own(payload, 'role') ?? C.own(payload, 'subagentRole') ?? C.own(payload, 'subagentType') ?? C.own(payload, 'agentType');
  return typeof raw === 'string' && raw ? C.safeName(raw) : '';
}

function workspaceOf(payload) {
  const roots = payload.workspacePaths.filter(validPath);
  return validPath(payload.cwd) && (!roots.length || roots.some(r => C.isInside(r, payload.cwd))) ? payload.cwd : roots[0] || null;
}

function toolFields(name, args) {
  if (name === 'call_mcp_tool') {
    const server = C.safeName(args.ServerName), tool = C.safeName(args.ToolName);
    if (server && tool) return { tool, server, serverSource: 'args' };
  }
  return { tool: name };
}

function resource(kind, op, value, root, cwd, server) {
  if (typeof value !== 'string' || !value || value !== C.cleanText(value, C.MAX_PATH)) return null;
  if (kind === 'search') return { kind, op };
  if (kind === 'url' || kind === 'mcp-resource') {
    const url = C.cleanUrl(value);
    if (url) return { kind: 'url', op, url };
    const scheme = /^([a-z][a-z0-9+.-]{0,31}):/i.exec(value)?.[1];
    return kind === 'mcp-resource' && scheme && !C.isAbsolute(value) ? { kind, op, scheme: scheme.toLowerCase(), ...(server && { server }) } : null;
  }
  const kept = C.keptPath(root, cwd, value);
  return kept == null ? null : { kind, op, path: kept };
}

function touches(name, args, fields, root, cwd) {
  const input = name === 'call_mcp_tool' ? args.Arguments : eagerMcp(name) ? args : null;
  if (C.isObject(input)) {
    const others = !root ? [] : argPaths(input, NAMED).flatMap(h => {
      const kept = C.keptPath(root, cwd, h.path);
      return kept == null ? [] : [{ kind: h.kind, op: 'unknown', path: kept }];
    });
    return [resource('file', 'unknown', input.path, root, cwd), resource('file', 'unknown', input.file_path, root, cwd),
      resource('url', 'unknown', input.url), resource('mcp-resource', 'unknown', input.uri, root, cwd, fields.server)].filter(Boolean).concat(others);
  }
  if (name === 'run_command') return shellTouches(args.CommandLine, root, validPath(args.Cwd) ? args.Cwd : cwd);
  const target = TARGETS.get(name);
  if (!target) return [];
  const [kind, op, field] = target, touch = resource(kind, op, args[field], root, cwd);
  if (touch && name === 'grep_search' && typeof args[field] === 'string' && args[field]) {
    const abs = validPath(args[field]) ? args[field] : (cwd && validPath(cwd) ? C.flavour(cwd).join(cwd, args[field]) : '');
    if (abs && onDisk(abs) === 'file') touch.kind = 'file';
  }
  return touch ? [touch] : [];
}

const BRAIN_ROOTS = ['antigravity', 'antigravity-cli', 'antigravity-ide'], RECORDS = ['transcript.jsonl', 'transcript_full.jsonl'];
const HEAD = 16 * 1024, HOLD_MS = 10_000, MAX_HELD = 8, MAX_WAITING = 64, MAX_LINKS = 1000;
const SENDER = /(?:^|\n)\[Message\] timestamp=\S{1,64} sender=(\S{1,128}) /;
const RAW_SENDER = /(?:\\n|")\[Message\] timestamp=[^\s"\\]{1,64} sender=([^\s"\\]{1,128}) /;
const HOLDABLE = new Set(['SessionStart', 'PreInvocation', 'PostInvocation']);

function firstLine(file) {
  try {
    const head = C.readRangeSync(file, 0, HEAD), text = head.toString('utf8'), cut = text.indexOf('\n');
    return cut >= 0 ? text.slice(0, cut) : head.length === HEAD ? text : undefined;
  } catch { return undefined; }
}

function senderOf(line, id) {
  let row = null;
  try { row = JSON.parse(line); } catch {}
  const match = row ? (C.isObject(row) && row.step_index === 0 && row.type === 'SYSTEM_MESSAGE' && typeof row.content === 'string' ? SENDER.exec(row.content) : null)
    : /"step_index":0[,}]/.test(line) && line.includes('"SYSTEM_MESSAGE"') ? RAW_SENDER.exec(line) : null;
  const sender = match ? match[1] : '';
  return C.isSessionId(sender) && sender !== id ? sender : '';
}

/** @param {string} id @param {{ home?: string, env?: NodeJS.ProcessEnv }} [options] */
function recordParent(id, { home, env = process.env } = {}) {
  if (!C.isSessionId(id)) return '';
  const homeDir = home || (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir();
  if (typeof homeDir !== 'string' || !path.isAbsolute(homeDir) || C.isNetworkPath(homeDir)) return '';
  const base = path.join(homeDir, '.gemini'), realBase = C.localRealSync(base);
  if (!realBase) return '';
  let known = false;
  for (const root of BRAIN_ROOTS) {
    const dir = path.join(base, root, 'brain', id);
    try { if (!fs.lstatSync(dir).isDirectory()) continue; } catch { continue; }
    const realDir = C.localRealSync(dir);
    if (!realDir || C.relativeIn(realBase, realDir) === null) continue;
    known = true;
    for (const name of RECORDS) {
      const rec = path.join(realDir, '.system_generated', 'logs', name);
      try { if (!fs.lstatSync(rec).isFile()) continue; } catch { continue; }
      const realRec = C.localRealSync(rec);
      if (!realRec || C.relativeIn(realDir, realRec) === null) continue;
      const line = firstLine(realRec);
      if (line !== undefined) return senderOf(line, id);
    }
  }
  return known ? undefined : '';
}

/** @param {{ linkOf?: (id: string) => string | undefined }} [options] */
function createAdapter(options = {}) {
  const sessions = new Map(), links = new Map(), waiting = new Map();
  const linkOf = typeof options.linkOf === 'function' ? options.linkOf : null;
  const linkFor = id => {
    let parent = links.get(id);
    if (parent === undefined) {
      try { parent = linkOf(id); } catch { parent = ''; }
      if (parent !== undefined) C.remember(links, id, parent, MAX_LINKS);
    }
    return parent;
  };
  const topOf = (id, parent) => {
    let at = parent;
    for (let i = 0; i < 4; i++) { const up = linkFor(at); if (!up || up === id || up === at) break; at = up; }
    return at;
  };

  function normaliseOne(payload, { t, source, rootInfo }, linked) {
    const event = payload.hookEventName, rawParent = C.own(payload, 'parentConversationId');
    const parentSession = C.isSessionId(rawParent) && rawParent !== payload.conversationId ? rawParent : linked && linked !== payload.conversationId ? linked : '';
    const session = parentSession || payload.conversationId, childBy = parentSession ? C.safeId(payload.conversationId) : '';
    const key = provider + ':' + session, toolEvent = TOOL_EVENTS.has(event), stop = event === 'Stop';
    const invocation = event === 'PreInvocation' || event === 'PostInvocation', call = payload.toolCall;
    const toolName = toolEvent && C.isObject(call) ? C.safeName(call.name) : '';
    if (toolEvent && (!index(payload.stepIdx) || !toolName || (call.args !== undefined && !C.isObject(call.args)))) return null;
    if (invocation && (!index(payload.invocationNum) || !index(payload.initialNumSteps))) return null;
    if (stop && (!index(payload.executionNum) || typeof payload.fullyIdle !== 'boolean')) return null;
    if ((stop || event === 'PostToolUse') && payload.error !== undefined && typeof payload.error !== 'string') return null;

    const cwd = workspaceOf(payload), root = cwd && rootInfo ? rootInfo(cwd) : null;
    const base = { v: 1, t, agent: provider, session, ws: root?.ws || '', grade: 'exact', src: 'hook:' + event };
    const events = [], state = C.remember(sessions, key, sessions.get(key) || { calls: new Map(), turn: '' }, 500);

    if (toolEvent) {
      const id = 'step-' + payload.stepIdx, callKey = childBy ? C.safeId(childBy + ':' + id) : id;
      const start = event === 'PreToolUse', args = call.args || {}, open = state.calls.get(callKey);
      const fields = open?.fields || toolFields(toolName, args);
      const isAgentTool = !childBy && !fields.server && TOOL_CLASSES.get(toolName) === 'agent';
      const tool = { ...base, ...fields, call: callKey, ...(childBy && { by: childBy }),
        ev: (fields.server ? 'mcp.' : 'tool.') + (start ? 'start' : 'end') };
      if (fields.server) tool.grade = 'derived';
      if (state.turn) tool.turn = state.turn;
      let subId = '', subType = '';
      if (start) {
        const op = TARGETS.get(call.name)?.[1], type = TOOL_CLASSES.get(toolName) || (op === 'write' ? 'edit' : op);
        if (!fields.server) tool.class = eagerMcp(toolName) ? 'mcp' : type || 'other';
        if (isAgentTool) { subType = subagentTypeOf(args, payload); subId = childSubagentId(payload, call, session); }
        if (!open) state.calls.set(callKey, { t, fields, ...(subType && { subType }), ...(subId && { sub: subId, subStarted: true }) });
        if (state.calls.size > 256) state.calls.delete(state.calls.keys().next().value);
      } else {
        tool.ok = !payload.error;
        if (!tool.ok) tool.error = 'tool_error';
        if (open && t >= open.t) { open.ms ??= t - open.t; tool.ms = open.ms; tool.msGrade = 'derived'; }
        if (!childBy && (isAgentTool || open?.sub || open?.subType)) {
          subId = childSubagentId(payload, call, session) || open?.sub || '';
          subType = open?.subType || subagentTypeOf(args, payload);
        }
      }
      events.push(tool);
      if (!childBy && subId) {
        if ((start && isAgentTool) || (!start && !open?.subStarted && !payload.error)) {
          events.push({ ...base, ev: 'subagent.start', grade: 'derived', sub: subId, parentCall: id, ...(state.turn && { turn: state.turn }), ...(subType && { type: subType }) });
        } else if (!start && open?.subStarted && payload.error) {
          events.push({ ...base, ev: 'subagent.stop', grade: 'derived', sub: subId, ...(state.turn && { turn: state.turn }), ...(subType && { type: subType }), ...(Number.isFinite(tool.ms) && { ms: tool.ms }) });
        }
      }
      if (start || !open) {
        for (const touch of touches(toolName, args, fields, root, cwd)) {
          events.push({ ...base, ...touch, ev: 'resource.touch', call: callKey, ...(childBy && { by: childBy }), grade: 'derived', src: 'args:' + toolName });
        }
      }
    } else if (childBy) {
      const type = subagentTypeOf(null, payload);
      if (event === 'SessionStart') events.push({ ...base, ev: 'subagent.start', sub: childBy, ...(type && { type }) });
      else if (stop && payload.fullyIdle) events.push({ ...base, ev: 'subagent.stop', sub: childBy, ...(type && { type }) });
    } else if (event === 'SessionStart') {
      const model = C.safeName(payload.modelName);
      events.push({ ...base, ev: 'session.start', ...(model && { model }) });
    } else if (event === 'PreInvocation' && (!state.turn || payload.invocationNum === 0)) {
      state.turn = 'invocation-' + payload.initialNumSteps + '-' + payload.invocationNum;
      events.push({ ...base, ev: 'turn.start', turn: state.turn, grade: 'derived' });
    } else if (stop && payload.fullyIdle) {
      const failed = Boolean(payload.error) || /^(?:error|max_steps_exceeded)$/i.test(payload.terminationReason);
      const interrupted = /^(?:cancel(?:led|ed)?|interrupt(?:ed)?)$/i.test(payload.terminationReason);
      events.push({ ...base, ev: 'turn.end', grade: 'derived', ...(state.turn && { turn: state.turn }),
        outcome: interrupted ? 'interrupted' : failed ? 'failed' : 'done' });
      state.turn = '';
    }
    return { agent: provider, session, key, cwd, root, source, events };
  }

  return {
    provider, routes: [provider],
    matches: (payload, { source }) => source === 'hook' && C.isObject(payload) && C.isSessionId(payload.conversationId) &&
      Array.isArray(payload.workspacePaths) && EVENTS.includes(payload.hookEventName),
    normalise(payload, context) {
      const id = payload.conversationId;
      if (!linkOf || C.isSessionId(C.own(payload, 'parentConversationId'))) return normaliseOne(payload, context, '');
      let parent = linkFor(id);
      if (parent === undefined) {
        const w = waiting.get(id) || { since: context.t, held: [] };
        if (HOLDABLE.has(payload.hookEventName) && context.t - w.since < HOLD_MS && w.held.length < MAX_HELD) {
          w.held.push([payload, context]);
          if (!waiting.has(id)) C.remember(waiting, id, w, MAX_WAITING);
          return null;
        }
        parent = '';
        C.remember(links, id, parent, MAX_LINKS);
      }
      const top = parent ? topOf(id, parent) : '', held = waiting.get(id)?.held || [];
      waiting.delete(id);
      let out = null;
      const events = [];
      for (const [p, c] of [...held, [payload, context]]) { const one = normaliseOne(p, c, top); if (one) { out = one; events.push(...one.events); } }
      return out && { ...out, events };
    },
    planConfig, forget: key => sessions.delete(key), size: () => sessions.size
  };
}

/** @param {{ home?: string, env?: NodeJS.ProcessEnv }} [options] */
function configDirs({ home, env = process.env } = {}) {
  return [path.join(home || (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir(), '.gemini', 'config')];
}

const handlersFor = (ev, command) => {
  const h = { type: 'command', command, timeout: 5 };
  return TOOL_EVENTS.has(ev) ? [{ matcher: '*', hooks: [h] }] : [h];
};

function desiredGroup(commandFor) {
  return Object.fromEntries(EVENTS.map(ev => {
    const cmd = commandFor(provider, ev);
    if (typeof cmd !== 'string' || !cmd.trim() || /[\r\n\0]/.test(cmd)) throw new TypeError('invalid Antigravity hook command');
    return [ev, handlersFor(ev, cmd)];
  }));
}

function ownership(ev, handlers, wanted) {
  if (wanted && Object.hasOwn(wanted, ev) && isDeepStrictEqual(handlers, wanted[ev])) return 'current';
  if (!Array.isArray(handlers)) return '';
  const cmd = (TOOL_EVENTS.has(ev) ? handlers[0]?.hooks?.[0] : handlers[0])?.command;
  return C.isBridgeCommand(cmd, provider, ev) && isDeepStrictEqual(handlers, handlersFor(ev, cmd)) ? 'earlier' : '';
}

function boundaries(text) {
  const edges = [];
  let depth = 0;
  for (const m of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\],]/g)) {
    const t = m[0];
    if ((depth === 0 && t === '{') || (depth === 1 && (t === ',' || t === '}'))) edges.push(m.index);
    if (t === '{' || t === '[') depth++;
    if (t === '}' || t === ']') depth--;
  }
  return edges;
}

function configChange(dir, mode, wanted) {
  const c = { dir, file: path.join(dir, FILE), exists: false, before: '', after: '', changed: false,
    state: 'missing', error: null, reformatted: false, added: 0, replaced: 0, collapsed: 0, removed: 0 };
  const refuse = error => ({ ...c, after: c.before, state: 'unreadable', error });
  try {
    const stat = fs.lstatSync(c.file);
    c.exists = true;
    if (!stat.isFile() || stat.size > MAX_BYTES) return refuse('Expected a regular Antigravity hooks JSON file within the size limit.');
    const raw = fs.readFileSync(c.file);
    if (raw.length > MAX_BYTES) return refuse('The Antigravity hooks exceed the configuration size limit.');
    c.before = c.after = raw.toString('utf8');
    if (!Buffer.from(c.before).equals(raw)) return refuse('Antigravity hooks are not UTF-8.');
  } catch (e) { if (e.code !== 'ENOENT' || c.exists) return refuse('Could not read Antigravity hooks (' + (e.code || 'error') + ').'); }
  if (!wanted && mode !== 'remove') return refuse('A stable Wyarden command is required to identify Antigravity hooks.');
  const text = c.exists ? c.before : '{}\n';
  let json;
  try { json = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return refuse('Antigravity hooks are not valid JSON.'); }
  if (!C.isObject(json)) return refuse('Antigravity hooks must be a JSON object.');

  const edges = boundaries(text), positions = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const name = /^\s*("(?:[^"\\]|\\.)*")\s*:/.exec(text.slice(edges[i] + 1, edges[i + 1]));
    if (name && JSON.parse(name[1]) === GROUP) positions.push(i);
  }
  if (positions.length > 1) return refuse('The Wyarden Antigravity hook group is ambiguous.');
  const at = positions[0], group = at === undefined ? null : json[GROUP];
  let count = 0, earlier = 0;
  if (at !== undefined) {
    const collision = 'The reserved Antigravity hook group contains a command or setting Wyarden does not own.';
    if (!C.isObject(group)) return refuse(collision);
    for (const [ev, handlers] of Object.entries(group)) {
      const owner = ev === 'enabled' ? typeof handlers === 'boolean' && 'current' : ownership(ev, handlers, wanted);
      if (!owner) return refuse(collision);
      if (owner === 'earlier') earlier++;
    }
    const compact = text.slice(edges[at] + 1, edges[at + 1]).replace(/"(?:[^"\\]|\\.)*"|\s+/g, t => (t.startsWith('"') ? JSON.stringify(JSON.parse(t)) : ''));
    if (compact !== JSON.stringify({ [GROUP]: group }).slice(1, -1)) return refuse(collision);
    count = Object.keys(group).filter(ev => ev !== 'enabled').length;
    if (!count) return refuse('The reserved Antigravity hook group contains no Wyarden commands.');
    c.state = group.enabled === false || earlier ? 'stale' : count === EVENTS.length ? 'installed' : 'partly';
  }
  if (mode === 'remove') {
    if (at === undefined) return c;
    const last = at === edges.length - 2, end = last ? text.slice(0, edges[at + 1]).trimEnd().length : edges[at + 1] + 1;
    c.after = text.slice(0, last && at > 0 ? edges[at] : edges[at] + 1) + text.slice(end);
    c.removed = count;
  } else {
    if (c.state === 'installed') return c;
    const style = detectStyle(text, !Object.keys(json).length);
    const addition = serialize({ [GROUP]: wanted }, { ...style, bom: '' }).slice(1, -1).trimEnd();
    if (at === undefined) {
      const point = text.slice(0, edges.at(-1)).trimEnd().length;
      c.after = c.exists ? text.slice(0, point) + (Object.keys(json).length ? ',' : '') + addition + text.slice(point) : serialize({ [GROUP]: wanted }, { ...style, final: true });
    } else c.after = text.slice(0, edges[at] + 1) + addition + text.slice(edges[at + 1]);
    if (Buffer.byteLength(c.after) > MAX_BYTES) return refuse('The planned Antigravity hooks exceed the configuration size limit.');
    c.added = EVENTS.filter(ev => !Object.hasOwn(group || {}, ev)).length;
    if (group?.enabled === false) c.replaced = count; else if (earlier) c.replaced = earlier;
  }
  c.changed = true;
  return c;
}

/** @param {any} _hub @param {{ dirs?: Iterable<string>, mode?: string, commandFor?: (agent: string, event: string) => string }} [options] */
function planConfig(_hub, { dirs = configDirs(), mode = 'add', commandFor } = {}) {
  if (mode !== 'add' && mode !== 'remove') throw new TypeError('invalid Antigravity configuration mode');
  const absent = mode === 'remove' && (typeof commandFor !== 'function' || !commandFor(provider, EVENTS[0]));
  const wanted = typeof commandFor === 'function' && !absent ? desiredGroup(commandFor) : null;
  return Array.from(dirs, dir => configChange(dir, mode, wanted));
}

const status = (dirs, hub, options = {}) => rollUp(planConfig(hub, { ...options, dirs, mode: 'remove' }));

module.exports = { createAdapter, configDirs, status, recordParent, EVENTS, hookAcknowledgement, tagHookPayload };
