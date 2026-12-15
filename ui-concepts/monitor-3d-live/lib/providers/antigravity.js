// @ts-check
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const contract = require('../contract.js');
const { MAX_BYTES, detectStyle, serialize, rollUp } = require('../install.js');
const { EVENTS: COMMAND_EVENTS, tagHookPayload, hookAcknowledgement } = require('../hook-bridge.js');
const { shellPaths, commandLine, onDisk } = require('../shell-paths.js');
const { argPaths, NAMED } = require('../arg-paths.js');

const provider = 'antigravity';
const FILE = 'hooks.json';
const GROUP = 'wyarden-monitor-antigravity';
const EVENTS = COMMAND_EVENTS.antigravity;
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse']);
const TOOL_CLASSES = new Map([['call_mcp_tool', 'mcp'], ['run_command', 'execute'], ['read_url_content', 'fetch'],
  ['invoke_subagent', 'agent'], ['ask_question', 'ask']]);
/* The CLI (agy 1.5) names its file tools read_file, edit_file and write_file, each with `Path`; the other names are the IDE's. */
const TARGETS = new Map([
  ['read_file', ['file', 'read', 'Path']],
  ['view_file', ['file', 'read', 'AbsolutePath']],
  ['write_file', ['file', 'write', 'Path']],
  ['edit_file', ['file', 'write', 'Path']],
  ['write_to_file', ['file', 'write', 'TargetFile']],
  ['replace_file_content', ['file', 'write', 'TargetFile']],
  ['multi_replace_file_content', ['file', 'write', 'TargetFile']],
  ['list_dir', ['dir', 'search', 'DirectoryPath']],
  ['find_by_name', ['dir', 'search', 'SearchDirectory']],
  ['grep_search', ['dir', 'search', 'SearchPath']],
  ['read_url_content', ['url', 'read', 'Url']],
  ['search_web', ['search', 'search', 'query']]
]);
const index = value => Number.isSafeInteger(value) && value >= 0;
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
const validPath = value => contract.isAbsolute(value) && value === contract.cleanText(value, contract.MAX_PATH);
const eagerMcp = name => name.startsWith('mcp_');

function childSubagentId(payload, call, parentSession) {
  const containers = [
    payload,
    own(payload, 'toolOutput'),
    own(payload, 'toolResponse'),
    own(payload, 'toolResult'),
    own(payload, 'tool_response'),
    own(call, 'output'),
    own(call, 'result')
  ];
  for (const box of containers) {
    if (!isObject(box)) continue;
    const raw = box === payload
      ? (own(box, 'subagentConversationId') ?? own(box, 'subagentId'))
      : (own(box, 'conversationId') ?? own(box, 'subagentConversationId') ?? own(box, 'subagentId'));
    if (contract.isSessionId(raw) && raw !== parentSession) return contract.safeId(raw);
  }
  return '';
}

function subagentTypeOf(args, payload) {
  const raw = own(args, 'Role') ?? own(args, 'TypeName') ?? own(args, 'role') ?? own(args, 'type') ??
    own(payload, 'role') ?? own(payload, 'subagentRole') ?? own(payload, 'subagentType') ?? own(payload, 'agentType');
  return typeof raw === 'string' && raw ? contract.safeName(raw) : '';
}

function workspaceOf(payload) {
  const roots = payload.workspacePaths.filter(validPath);
  if (validPath(payload.cwd) && (!roots.length || roots.some(root => contract.isInside(root, payload.cwd)))) return payload.cwd;
  return roots[0] || null;
}

function toolFields(name, args) {
  if (name === 'call_mcp_tool') {
    const server = contract.safeName(args.ServerName), tool = contract.safeName(args.ToolName);
    if (server && tool) return { tool, server, serverSource: 'args' };
  }
  return { tool: name };
}

function resource(kind, op, value, root, cwd, server) {
  if (typeof value !== 'string' || !value || value !== contract.cleanText(value, contract.MAX_PATH)) return null;
  if (kind === 'search') return { kind, op };
  if (kind === 'url' || kind === 'mcp-resource') {
    const url = contract.cleanUrl(value);
    if (url) return { kind: 'url', op, url };
    const scheme = /^([a-z][a-z0-9+.-]{0,31}):/i.exec(value)?.[1];
    return kind === 'mcp-resource' && scheme && !contract.isAbsolute(value)
      ? { kind, op, scheme: scheme.toLowerCase(), ...(server && { server }) } : null;
  }
  const kept = contract.keptPath(root, cwd, value);
  return kept == null ? null : { kind, op, path: kept };
}

function touches(name, args, fields, root, cwd) {
  const input = name === 'call_mcp_tool' ? args.Arguments : eagerMcp(name) ? args : null;
  if (isObject(input)) {
    // Of the other arguments, only one that is the whole path of a file or folder on this machine's disk (lib/arg-paths.js).
    const others = !root ? [] : argPaths(input, NAMED).flatMap(hit => {
      const kept = contract.keptPath(root, cwd, hit.path);
      return kept == null ? [] : [{ kind: hit.kind, op: 'unknown', path: kept }];
    });
    return [resource('file', 'unknown', input.path, root, cwd),
      resource('file', 'unknown', input.file_path, root, cwd),
      resource('url', 'unknown', input.url),
      resource('mcp-resource', 'unknown', input.uri, root, cwd, fields.server)].filter(Boolean).concat(others);
  }
  if (name === 'run_command') {
    // The command's text is not kept: only the files and folders it names that are on disk (lib/shell-paths.js).
    const from = validPath(args.Cwd) ? args.Cwd : cwd;
    if (!root || !from) return [];
    return shellPaths(commandLine(args.CommandLine), { cwd: from, root: root.root }).flatMap(hit => {
      const kept = contract.keptPath(root, from, hit.path);
      return kept == null ? [] : [{ kind: hit.kind, op: hit.op, path: kept }];
    });
  }
  const target = TARGETS.get(name);
  if (!target) return [];
  const [kind, op, field] = target;
  const touch = resource(kind, op, args[field], root, cwd);
  // A search of one file is a search of that file, not of a folder: what is on disk says which.
  if (touch && name === 'grep_search' && validPath(args[field]) && onDisk(args[field]) === 'file') touch.kind = 'file';
  return touch ? [touch] : [];
}

/*
 * Which conversation started a subagent's. Antigravity keeps parentConversationId out of what its hooks are sent
 * (agy names it an internal field), so each subagent came in as an agent of its own: on 8 December 2026 one panel
 * conversation and the five subagents it started showed as six agents. The subagent's own record names its caller:
 * its first step is the caller's message, "[Message] timestamp=<time> sender=<caller's conversation id> ...".
 * <home>/.gemini/<root>/brain/<id>/ is made about 0.4 s before the subagent's SessionStart hook runs, and its
 * transcript about 0.2 s after it, so the adapter holds that start (and a model call's events) until it can tell.
 * Only the id is kept; nothing else of the message.
 */
const BRAIN_ROOTS = ['antigravity', 'antigravity-cli', 'antigravity-ide'];
const RECORDS = ['transcript.jsonl', 'transcript_full.jsonl'];
const HEAD = 16 * 1024;                // transcript.jsonl cuts long strings near 4 KB: its first line fits
const SENDER = /(?:^|\n)\[Message\] timestamp=\S{1,64} sender=(\S{1,128}) /;
const RAW_SENDER = /(?:\\n|")\[Message\] timestamp=[^\s"\\]{1,64} sender=([^\s"\\]{1,128}) /;
const HOLD_MS = 10 * 1000;             // longest a conversation's first events wait for its record
const HOLDABLE = new Set(['SessionStart', 'PreInvocation', 'PostInvocation']);
const MAX_HELD = 8;                    // events held for one conversation
const MAX_WAITING = 64;                // conversations waiting at once
const MAX_LINKS = 1000;                // conversations whose caller (or none) is remembered

/** The record's first line; its first HEAD bytes when the line is longer; undefined while it is missing or still being written. */
function firstLine(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(HEAD);
    const read = fs.readSync(fd, head, 0, HEAD, 0);
    const text = head.subarray(0, read).toString('utf8');
    const cut = text.indexOf('\n');
    return cut >= 0 ? text.slice(0, cut) : read === HEAD ? text : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* closed already */ } }
  }
}

/** The caller a record's first line names, or '' for a conversation of its own. */
function senderOf(line, id) {
  let row = null;
  try { row = JSON.parse(line); } catch { /* a line longer than HEAD: read as text */ }
  const match = row ? (isObject(row) && row.step_index === 0 && row.type === 'SYSTEM_MESSAGE' && typeof row.content === 'string'
    ? SENDER.exec(row.content) : null)
    : /"step_index":0[,}]/.test(line) && line.includes('"SYSTEM_MESSAGE"') ? RAW_SENDER.exec(line) : null;
  const sender = match ? match[1] : '';
  return contract.isSessionId(sender) && sender !== id ? sender : '';
}

/**
 * The conversation that started conversation `id` as its subagent: its id, '' when none did (or no record of it is
 * on this machine), undefined while its record is not written yet. Reads at most one file's first 16 KB.
 * @param {string} id @param {{ home?: string, env?: NodeJS.ProcessEnv }} [options]
 */
function recordParent(id, { home, env = process.env } = {}) {
  if (!contract.isSessionId(id)) return '';
  const base = path.join(home || (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir(), '.gemini');
  let known = false;
  for (const root of BRAIN_ROOTS) {
    const dir = path.join(base, root, 'brain', id);
    try { if (!fs.statSync(dir).isDirectory()) continue; } catch { continue; }
    known = true;
    for (const name of RECORDS) {
      const line = firstLine(path.join(dir, '.system_generated', 'logs', name));
      if (line !== undefined) return senderOf(line, id);
    }
  }
  return known ? undefined : '';
}

/** @param {{ linkOf?: (id: string) => string | undefined }} [options] linkOf: recordParent for the live hub; left out, no record is read */
function createAdapter(options = {}) {
  const sessions = new Map();
  const linkOf = typeof options.linkOf === 'function' ? options.linkOf : null;
  const links = new Map();             // conversation -> the conversation that started it, or ''
  const waiting = new Map();           // conversation -> { since, held: [[payload, context]] }
  const remember = (id, parent) => {
    links.delete(id);
    links.set(id, parent);
    if (links.size > MAX_LINKS) links.delete(links.keys().next().value);
  };
  const linkFor = id => {
    let parent = links.get(id);
    if (parent === undefined) {
      try { parent = linkOf(id); } catch { parent = ''; }
      if (parent !== undefined) remember(id, parent);
    }
    return parent;
  };
  /** The top of the chain of callers above `parent` (a subagent's own subagent shows under the first conversation). */
  const topOf = (id, parent) => {
    let at = parent;
    for (let i = 0; i < 4; i++) {
      const up = linkFor(at);
      if (!up || up === id || up === at) break;
      at = up;
    }
    return at;
  };
  return {
    provider,
    routes: [provider],
    matches(payload, { source }) {
      return source === 'hook' && isObject(payload) && contract.isSessionId(payload.conversationId) &&
        Array.isArray(payload.workspacePaths) && EVENTS.includes(payload.hookEventName);
    },
    normalise(payload, context) {
      const id = payload.conversationId;
      if (!linkOf || contract.isSessionId(own(payload, 'parentConversationId'))) return normaliseOne(payload, context, '');
      let parent = linkFor(id);
      if (parent === undefined) {
        // Its record is not written yet. A start and a model call wait for it (null: nothing reaches the hub yet);
        // a tool call, a stop or the end of the wait goes on as a conversation of its own, as before.
        const w = waiting.get(id) || { since: context.t, held: [] };
        if (HOLDABLE.has(payload.hookEventName) && context.t - w.since < HOLD_MS && w.held.length < MAX_HELD) {
          w.held.push([payload, context]);
          if (!waiting.has(id)) {
            waiting.set(id, w);
            if (waiting.size > MAX_WAITING) waiting.delete(waiting.keys().next().value);
          }
          return null;
        }
        parent = '';
        remember(id, parent);
      }
      const top = parent ? topOf(id, parent) : '';
      const held = waiting.get(id)?.held || [];
      waiting.delete(id);
      let out = null;
      const events = [];
      for (const [p, c] of [...held, [payload, context]]) {
        const one = normaliseOne(p, c, top);
        if (one) { out = one; events.push(...one.events); }
      }
      return out && { ...out, events };
    },
    planConfig,
    forget: key => sessions.delete(key),
    size: () => sessions.size
  };

  function normaliseOne(payload, { t, source, rootInfo }, linked) {
      const event = payload.hookEventName;
      const rawParent = own(payload, 'parentConversationId');
      const parentSession = contract.isSessionId(rawParent) && rawParent !== payload.conversationId ? rawParent :
        linked && linked !== payload.conversationId ? linked : '';
      const session = parentSession || payload.conversationId;
      const childBy = parentSession ? contract.safeId(payload.conversationId) : '';
      const key = provider + ':' + session;
      const toolEvent = TOOL_EVENTS.has(event), stop = event === 'Stop';
      const invocation = event === 'PreInvocation' || event === 'PostInvocation';
      const call = payload.toolCall;
      const toolName = toolEvent && isObject(call) ? contract.safeName(call.name) : '';
      if (toolEvent && (!index(payload.stepIdx) || !toolName ||
          (call.args !== undefined && !isObject(call.args)))) return null;
      if (invocation && (!index(payload.invocationNum) || !index(payload.initialNumSteps))) return null;
      if (stop && (!index(payload.executionNum) || typeof payload.fullyIdle !== 'boolean')) return null;
      if ((stop || event === 'PostToolUse') && payload.error !== undefined && typeof payload.error !== 'string') return null;

      const cwd = workspaceOf(payload);
      const root = cwd && rootInfo ? rootInfo(cwd) : null;
      const base = { v: 1, t, agent: provider, session, ws: root?.ws || '', grade: 'exact', src: 'hook:' + event };
      const events = [];
      const state = sessions.get(key) || { calls: new Map(), turn: '' };
      sessions.delete(key);
      sessions.set(key, state);
      if (sessions.size > 500) sessions.delete(sessions.keys().next().value);

      if (childBy) {
        if (event === 'SessionStart') {
          const type = subagentTypeOf(null, payload);
          events.push({ ...base, ev: 'subagent.start', sub: childBy, ...(type && { type }) });
        } else if (stop && payload.fullyIdle) {
          const type = subagentTypeOf(null, payload);
          events.push({ ...base, ev: 'subagent.stop', sub: childBy, ...(type && { type }) });
        } else if (toolEvent) {
          const id = 'step-' + payload.stepIdx;
          const callKey = contract.safeId(childBy + ':' + id);
          const start = event === 'PreToolUse';
          const args = call.args || {};
          const open = state.calls.get(callKey);
          const named = toolFields(toolName, args);
          const fields = open?.fields || named;
          // Each subagent numbers its own steps from 0, as its caller does: the call names the subagent too, or
          // two subagents' step-5 would be one call in the caller's session (lib/call-details.js takes it off again).
          const tool = { ...base, ...fields, call: callKey, by: childBy,
            ev: (fields.server ? 'mcp.' : 'tool.') + (start ? 'start' : 'end') };
          if (fields.server) tool.grade = 'derived';
          if (state.turn) tool.turn = state.turn;
          if (start) {
            const op = TARGETS.get(call.name)?.[1];
            const type = TOOL_CLASSES.get(toolName) || (op === 'write' ? 'edit' : op);
            if (!fields.server) tool.class = eagerMcp(toolName) ? 'mcp' : type || 'other';
            if (!open) state.calls.set(callKey, { t, fields });
            if (state.calls.size > 256) state.calls.delete(state.calls.keys().next().value);
          } else {
            tool.ok = !payload.error;
            if (!tool.ok) tool.error = 'tool_error';
            if (open && t >= open.t) {
              open.ms ??= t - open.t;
              tool.ms = open.ms;
              tool.msGrade = 'derived';
            }
          }
          events.push(tool);
          if (start || !open) {
            for (const touch of touches(toolName, args, fields, root, cwd)) {
              events.push({ ...base, ...touch, ev: 'resource.touch', call: callKey, by: childBy, grade: 'derived', src: 'args:' + toolName });
            }
          }
        }
        return { agent: provider, session, key, cwd, root, source, events };
      }

      if (event === 'SessionStart') {
        const model = contract.safeName(payload.modelName);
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
      } else if (toolEvent) {
        const id = 'step-' + payload.stepIdx;
        const start = event === 'PreToolUse';
        const args = call.args || {};
        const open = state.calls.get(id);
        const named = toolFields(toolName, args);
        const fields = open?.fields || named;
        const isAgentTool = !fields.server && TOOL_CLASSES.get(toolName) === 'agent';
        const tool = { ...base, ...fields, call: id,
          ev: (fields.server ? 'mcp.' : 'tool.') + (start ? 'start' : 'end') };
        if (fields.server) tool.grade = 'derived';
        if (state.turn) tool.turn = state.turn;
        let subId = '';
        let subType = '';
        if (start) {
          const op = TARGETS.get(call.name)?.[1];
          const type = TOOL_CLASSES.get(toolName) || (op === 'write' ? 'edit' : op);
          if (!fields.server) tool.class = eagerMcp(toolName) ? 'mcp' : type || 'other';
          if (isAgentTool) {
            subType = subagentTypeOf(args, payload);
            subId = childSubagentId(payload, call, session);
          }
          if (!open) state.calls.set(id, { t, fields, ...(subType && { subType }), ...(subId && { sub: subId, subStarted: true }) });
          if (state.calls.size > 256) state.calls.delete(state.calls.keys().next().value);
        } else {
          tool.ok = !payload.error;
          if (!tool.ok) tool.error = 'tool_error';
          if (open && t >= open.t) {
            open.ms ??= t - open.t;
            tool.ms = open.ms;
            tool.msGrade = 'derived';
          }
          if (isAgentTool || open?.sub || open?.subType) {
            subId = childSubagentId(payload, call, session) || open?.sub || '';
            subType = open?.subType || subagentTypeOf(args, payload);
          }
        }
        events.push(tool);
        if (start && isAgentTool && subId) {
          events.push({ ...base, ev: 'subagent.start', grade: 'derived', sub: subId, parentCall: id,
            ...(state.turn && { turn: state.turn }), ...(subType && { type: subType }) });
        } else if (!start && subId) {
          if (!open?.subStarted && !payload.error) {
            events.push({ ...base, ev: 'subagent.start', grade: 'derived', sub: subId, parentCall: id,
              ...(state.turn && { turn: state.turn }), ...(subType && { type: subType }) });
          } else if (open?.subStarted && payload.error) {
            events.push({ ...base, ev: 'subagent.stop', grade: 'derived', sub: subId,
              ...(state.turn && { turn: state.turn }), ...(subType && { type: subType }),
              ...(Number.isFinite(tool.ms) && { ms: tool.ms }) });
          }
        }
        if (start || !open) {
          for (const touch of touches(toolName, args, fields, root, cwd)) {
            events.push({ ...base, ...touch, ev: 'resource.touch', call: id, grade: 'derived', src: 'args:' + toolName });
          }
        }
      }
      // PostInvocation and non-idle Stop are observations of an execution that can still be running.
      return { agent: provider, session, key, cwd, root, source, events };
  }
}

/** @param {{ home?: string, env?: NodeJS.ProcessEnv }} [options] */
function configDirs({ home, env = process.env } = {}) {
  return [path.join(home || (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir(), '.gemini', 'config')];
}

const handlersFor = (event, command) => {
  const handler = { type: 'command', command, timeout: 5 };
  return TOOL_EVENTS.has(event) ? [{ matcher: '*', hooks: [handler] }] : [handler];
};

function desiredGroup(commandFor) {
  return Object.fromEntries(EVENTS.map(event => {
    const command = commandFor(provider, event);
    if (typeof command !== 'string' || !command.trim() || /[\r\n\0]/.test(command)) throw new TypeError('invalid Antigravity hook command');
    return [event, handlersFor(event, command)];
  }));
}

const bridgeCommand = (command, event) => contract.isBridgeCommand(command, provider, event);

// 'current' when the handlers are the wanted ones, 'earlier' for an earlier bridge command, else not ours.
function ownership(event, handlers, wanted) {
  if (wanted && Object.hasOwn(wanted, event) && isDeepStrictEqual(handlers, wanted[event])) return 'current';
  // Any event name, so an event a later version dropped is still found: bridgeCommand only matches a command for this one.
  if (!Array.isArray(handlers)) return '';
  const command = (TOOL_EVENTS.has(event) ? handlers[0]?.hooks?.[0] : handlers[0])?.command;
  return bridgeCommand(command, event) && isDeepStrictEqual(handlers, handlersFor(event, command)) ? 'earlier' : '';
}

// The parsed file is valid JSON. Find top-level delimiters to preserve every unrelated value byte for byte.
function boundaries(text) {
  const edges = [];
  let depth = 0;
  for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\],]/g)) {
    const token = match[0];
    if ((depth === 0 && token === '{') || (depth === 1 && (token === ',' || token === '}'))) edges.push(match.index);
    if (token === '{' || token === '[') depth++;
    if (token === '}' || token === ']') depth--;
  }
  return edges;
}

function configChange(dir, mode, wanted) {
  const c = { dir, file: path.join(dir, FILE), exists: false, before: '', after: '', changed: false,
    state: 'missing', error: null, reformatted: false, added: 0, replaced: 0, collapsed: 0, removed: 0 };
  const refuse = message => ({ ...c, after: c.before, state: 'unreadable', error: message });
  try {
    const stat = fs.lstatSync(c.file);
    c.exists = true;
    if (!stat.isFile() || stat.size > MAX_BYTES) return refuse('Expected a regular Antigravity hooks JSON file within the size limit.');
    const raw = fs.readFileSync(c.file);
    if (raw.length > MAX_BYTES) return refuse('The Antigravity hooks exceed the configuration size limit.');
    c.before = c.after = raw.toString('utf8');
    if (!Buffer.from(c.before).equals(raw)) return refuse('Antigravity hooks are not UTF-8.');
  } catch (error) {
    if (error.code !== 'ENOENT' || c.exists) return refuse('Could not read Antigravity hooks (' + (error.code || 'error') + ').');
  }
  // Removal identifies an earlier bridge command without a current one (no Node on PATH).
  if (!wanted && mode !== 'remove') return refuse('A stable Wyarden command is required to identify Antigravity hooks.');
  const text = c.exists ? c.before : '{}\n';
  let json;
  try { json = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return refuse('Antigravity hooks are not valid JSON.'); }
  if (!isObject(json)) return refuse('Antigravity hooks must be a JSON object.');

  const edges = boundaries(text);
  const positions = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const name = /^\s*("(?:[^"\\]|\\.)*")\s*:/.exec(text.slice(edges[i] + 1, edges[i + 1]));
    if (name && JSON.parse(name[1]) === GROUP) positions.push(i);
  }
  if (positions.length > 1) return refuse('The Wyarden Antigravity hook group is ambiguous.');
  const at = positions[0];
  const group = at === undefined ? null : json[GROUP];
  let count = 0, earlier = 0;
  if (at !== undefined) {
    const collision = 'The reserved Antigravity hook group contains a command or setting Wyarden does not own.';
    if (!isObject(group)) return refuse(collision);
    for (const [event, handlers] of Object.entries(group)) {
      const owner = event === 'enabled' ? typeof handlers === 'boolean' && 'current' : ownership(event, handlers, wanted);
      if (!owner) return refuse(collision);
      if (owner === 'earlier') earlier++;
    }
    const member = text.slice(edges[at] + 1, edges[at + 1]);
    const compact = member.replace(/"(?:[^"\\]|\\.)*"|\s+/g, token => token.startsWith('"')
      ? JSON.stringify(JSON.parse(token)) : '');
    // Comparing the member with the parsed form also detects shadowed duplicate keys within it.
    if (compact !== JSON.stringify({ [GROUP]: group }).slice(1, -1)) return refuse(collision);
    count = Object.keys(group).filter(event => event !== 'enabled').length;
    if (!count) return refuse('The reserved Antigravity hook group contains no Wyarden commands.');
    c.state = group.enabled === false || earlier ? 'stale' : count === EVENTS.length ? 'installed' : 'partly';
  }

  if (mode === 'remove') {
    if (at === undefined) return c;
    const last = at === edges.length - 2;
    const end = last ? text.slice(0, edges[at + 1]).trimEnd().length : edges[at + 1] + 1;
    const start = last && at > 0 ? edges[at] : edges[at] + 1;
    c.after = text.slice(0, start) + text.slice(end);
    c.removed = count;
  } else {
    if (c.state === 'installed') return c;
    const style = detectStyle(text, !Object.keys(json).length);
    const addition = serialize({ [GROUP]: wanted }, { ...style, bom: '' }).slice(1, -1).trimEnd();
    if (at === undefined) {
      const point = text.slice(0, edges.at(-1)).trimEnd().length;
      const separator = Object.keys(json).length ? ',' : '';
      c.after = text.slice(0, point) + separator + addition + text.slice(point);
      if (!c.exists) c.after = serialize({ [GROUP]: wanted }, { ...style, final: true });
    } else {
      c.after = text.slice(0, edges[at] + 1) + addition + text.slice(edges[at + 1]);
    }
    if (Buffer.byteLength(c.after) > MAX_BYTES) return refuse('The planned Antigravity hooks exceed the configuration size limit.');
    c.added = EVENTS.filter(event => !Object.hasOwn(group || {}, event)).length;
    if (group?.enabled === false) c.replaced = count;
    else if (earlier) c.replaced = earlier;
  }
  c.changed = true;
  return c;
}

/** @param {any} _hub @param {{ dirs?: Iterable<string>, mode?: string, commandFor?: (agent: string, event: string) => string }} [options] */
function planConfig(_hub, { dirs = configDirs(), mode = 'add', commandFor } = {}) {
  if (mode !== 'add' && mode !== 'remove') throw new TypeError('invalid Antigravity configuration mode');
  // Without Node the bridge has no current command; removal still finds an earlier one.
  const absent = mode === 'remove' && (typeof commandFor !== 'function' || !commandFor(provider, EVENTS[0]));
  const wanted = typeof commandFor === 'function' && !absent ? desiredGroup(commandFor) : null;
  return Array.from(dirs, dir => configChange(dir, mode, wanted));
}

function status(dirs, hub, options = {}) {
  return rollUp(planConfig(hub, { ...options, dirs, mode: 'remove' }));
}

module.exports = { createAdapter, configDirs, status, recordParent, EVENTS, hookAcknowledgement, tagHookPayload };
