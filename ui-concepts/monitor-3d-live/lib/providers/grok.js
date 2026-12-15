// @ts-check
'use strict';
const C = require('../contract.js');
const { configDirs, planConfig, status, apply } = require('./grok-config.js');
const { grokEventName } = require('../hook-bridge.js');
const { shellTouches, onDisk } = require('../shell-paths.js');
const { mcpTouches } = require('../arg-paths.js');

const aliased = (v, a, b) => C.own(v, a) ?? C.own(v, b);
const abs = v => (C.cleanAbs(v) ? v : null);
const classes = new Map([
  ['read_file', 'read'], ['list_dir', 'read'], ['search_replace', 'edit'], ['write', 'edit'], ['grep', 'search'],
  ['run_terminal_command', 'execute'], ['web_search', 'fetch'], ['web_fetch', 'fetch'], ['spawn_subagent', 'agent'], ['ask_user_question', 'ask']
]);
const resourceArgs = new Map([
  ['read_file', ['target_file', 'file', 'read']], ['search_replace', ['file_path', 'file', 'write']],
  ['write', ['file_path', 'file', 'write']], ['list_dir', ['target_directory', 'dir', 'read']],
  ['grep', ['path', 'dir', 'search']], ['web_fetch', ['url', 'url', 'read']]
]);
const namePattern = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$/;
const datePattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/;

function eventName(payload) {
  const native = C.own(payload, 'hookEventName'), compat = C.own(payload, 'hook_event_name');
  const name = grokEventName(native ?? compat);
  return native !== undefined && compat !== undefined && grokEventName(compat) !== name ? undefined : name;
}

function matches(payload, context) {
  const session = C.own(payload, 'sessionId'), alias = C.own(payload, 'session_id');
  return context.source === 'hook' && C.isSessionId(session) && (alias === undefined || alias === session) && !!eventName(payload);
}

function toolTarget(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  const label = namePattern.test(raw) ? C.safeName(raw) : 'unknown';
  const q = /^(?:mcp__)?([A-Za-z0-9_.-]+?)__([A-Za-z0-9_.-]+)$/.exec(label);
  return q ? { server: C.safeName(q[1]), tool: C.safeName(q[2]) } : { tool: label, class: classes.get(raw) || 'other' };
}

function resourceOf(tool, input, root, cwd) {
  if (tool === 'web_search') return { kind: 'search', op: 'search' };
  const rule = resourceArgs.get(tool);
  if (!rule) return null;
  const [field, kind, op] = rule;
  let target = C.own(input, field);
  if (kind === 'url') {
    const url = typeof target === 'string' && target.length <= C.MAX_PATH ? C.cleanUrl(target) : null;
    return url ? { kind, op, url } : null;
  }
  if (tool === 'grep' && (target === undefined || target === null || target === '')) target = cwd;
  if (typeof target !== 'string' || !target || target.length > C.MAX_PATH || target.endsWith(' [truncated]')) return null;
  const kept = C.keptPath(root, cwd, target);
  if (kept === null) return null;
  const whole = C.isAbsolute(target) ? target : cwd ? C.flavour(cwd).join(cwd, target) : '';
  return { kind: tool === 'grep' && whole && onDisk(whole) === 'file' ? 'file' : kind, op, path: kept };
}

function createAdapter(_options = {}) {
  const waiting = new Set();

  function normalise(payload, { t, rootInfo }) {
    const session = C.own(payload, 'sessionId'), ev = eventName(payload), key = 'grok:' + session;
    const toolCwd = abs(C.own(payload, 'cwd')), ws = abs(C.own(payload, 'workspaceRoot'));
    const cwd = toolCwd && (!ws || C.isInside(ws, toolCwd)) ? toolCwd : ws;
    const root = cwd && rootInfo ? rootInfo(cwd) : null, source = 'hook', src = source + ':' + ev;
    const turn = C.safeId(C.own(payload, 'promptId')), ts = C.own(payload, 'timestamp');
    const at = typeof ts === 'string' && datePattern.test(ts) ? Date.parse(ts) : NaN;
    const events = [];
    const add = (name, fields = {}, grade = 'exact', from = src) => {
      /** @type {Record<string, any>} */
      const entry = { v: 1, t, agent: 'grok', session, ws: root?.ws || '', ev: name, grade, src: from, ...fields };
      if (Number.isFinite(at)) entry.at = at;
      if (turn) entry.turn = turn;
      events.push(entry);
    };
    const clearPermission = (answer = 'unknown') => { if (waiting.delete(key)) add('wait.end', { why: 'permission', answer }, 'derived'); };

    switch (ev) {
      case 'SessionStart': {
        waiting.delete(key);
        const start = C.own(payload, 'source');
        add('session.start', { ...(['new', 'load'].includes(start) && { source: start }), ...(root?.name && { root: { name: root.name } }) });
        break;
      }
      case 'SessionEnd': {
        waiting.delete(key);
        const reason = C.own(payload, 'reason');
        add('session.end', ['shutdown', 'channel_closed'].includes(reason) ? { reason } : {});
        break;
      }
      case 'UserPromptSubmit': waiting.delete(key); add('turn.start'); break;
      case 'Stop': case 'StopFailure': case 'StopCancelled':
        if (ev === 'Stop' && C.own(payload, 'reason') !== 'end_turn') break;
        clearPermission();
        add('turn.end', { outcome: ev === 'Stop' ? 'done' : ev === 'StopFailure' ? 'failed' : 'interrupted' });
        break;
      case 'Notification': {
        const type = aliased(payload, 'notificationType', 'notification_type');
        if (type === 'permission_prompt' && !waiting.has(key)) {
          waiting.add(key);
          if (waiting.size > 200) waiting.delete(waiting.values().next().value);
          add('wait.start', { why: 'permission' });
        } else if (type === 'idle_prompt') add('wait.start', { why: 'idle' });
        break;
      }
      default: {
        const rawTool = aliased(payload, 'toolName', 'tool_name');
        const call = C.safeId(aliased(payload, 'toolUseId', 'tool_use_id')), target = toolTarget(rawTool);
        if (ev === 'PreToolUse') {
          if (!call || !target) break;
          add(target.server ? 'mcp.start' : 'tool.start', { call, ...target }, target.server ? 'derived' : 'exact');
          const input = aliased(payload, 'toolInput', 'tool_input'), from = toolCwd || cwd;
          const res = resourceOf(rawTool, input, root, from);
          if (res) add('resource.touch', { call, ...res }, 'derived', 'args:' + target.tool);
          if (rawTool === 'run_terminal_command') {
            for (const touch of shellTouches(C.own(input, 'command'), root, from)) add('resource.touch', { call, ...touch }, 'derived', 'args:' + target.tool);
          }
          if (target.server && root) {
            const inner = C.own(input, 'tool_input');
            const args = inner && typeof inner === 'object' && typeof C.own(input, 'tool_name') === 'string' ? inner : input;
            for (const touch of mcpTouches(args, { root, cwd: from, server: target.server })) add('resource.touch', { call, ...touch }, 'derived', 'args:' + target.tool);
          }
          break;
        }
        clearPermission(ev === 'PermissionDenied' ? 'refused' : 'allowed');
        if (!call) break;
        const result = aliased(payload, 'toolResult', 'tool_response');
        const ok = ev === 'PostToolUse' && !(rawTool === 'read_file' && C.own(result, 'FileNotFound') !== undefined);
        const duration = aliased(payload, 'durationMs', 'duration_ms');
        const fields = { call, ok, ...(target && { tool: target.tool }), ...(target?.server && { server: target.server }),
          ...(Number.isFinite(duration) && duration >= 0 && { ms: duration, msGrade: 'exact' }),
          ...(!ok && { error: ev === 'PermissionDenied' ? 'denied' : 'tool_error' }) };
        add(target?.server ? 'mcp.end' : 'tool.end', fields, target?.server ? 'derived' : 'exact');
      }
    }
    return { agent: 'grok', session, key, cwd, root, source, events };
  }

  return { provider: 'grok', routes: ['grok', 'claude'], matches, normalise, planConfig, forget: key => waiting.delete(key), size: () => waiting.size };
}

module.exports = { createAdapter, configDirs, planConfig, status, apply };
