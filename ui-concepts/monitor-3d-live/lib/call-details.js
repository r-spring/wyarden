'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const C = require('./contract.js');
const { LIMITS, readRange } = require('./thinking.js');
const { displayText, presentation, shellTools, toolKey } = require('./inspection.js');

const CALL = /^[A-Za-z0-9_.:-]{1,80}$/;
const SESSION = /^([a-z]+):([A-Za-z0-9_-]{1,128})$/;
const isLocal = file => typeof file === 'string' && file.length <= C.MAX_PATH && !file.includes('\0') &&
  path.isAbsolute(file) && C.isAbsolute(file) && !C.isNetworkPath(file) && C.flavour(file) === path;
const sameCall = (id, call) => C.safeId(id) === call;

function callRequest(message) {
  const target = typeof message.target === 'string' && SESSION.exec(message.target);
  if (!target || !C.AGENTS.includes(target[1]) || !Number.isSafeInteger(message.request) ||
      typeof message.call !== 'string' || !CALL.test(message.call)) return null;
  return { agent: target[1], session: target[2], call: message.call, request: message.request, finished: message.finished === true,
    tool: C.safeName(message.tool),
    ...(target[1] === 'claude' && C.isSessionId(message.sub) && { sub: message.sub }) };
}

/** Codex records argv. For a shell wrapper the command line is its script argument. */
function commandText(command) {
  if (Array.isArray(command) && command.length && command.every(arg => typeof arg === 'string')) {
    const [file, flag, source] = command;
    const shell = file.split(/[\\/]/).pop();
    const wrapped = command.length === 3 && (
      (/^(?:powershell|pwsh)(?:\.exe)?$/i.test(shell) && /^(?:-command|-c)$/i.test(flag)) ||
      (/^(?:bash|sh|zsh|dash|fish|ksh)(?:\.exe)?$/i.test(shell) && /^(?:-[a-z]*c[a-z]*|--command)$/i.test(flag)) ||
      (/^cmd(?:\.exe)?$/i.test(shell) && /^\/c$/i.test(flag))
    );
    return wrapped ? source : command.map(arg => !arg || /[\s"']/u.test(arg) ? JSON.stringify(arg) : arg).join(' ');
  }
  return typeof command === 'string' ? command : undefined;
}

function shellOutput(value) {
  if (typeof value?.output === 'string') return value.output;
  const streams = [value?.stdout, value?.stderr].filter(stream => typeof stream === 'string');
  if (streams.length) return streams.filter(Boolean).join(streams[0].endsWith('\n') ? '' : '\n');
  return undefined;
}

function claudeFields(row, session, call) {
  if ((row.sessionId ?? row.session_id) !== session || !Array.isArray(row.message?.content)) return {};
  const blocks = row.message.content;
  if (row.type === 'assistant') {
    const block = blocks.find(b => b?.type === 'tool_use' && sameCall(b.id, call));
    if (block) {
      const shell = shellTools.has(toolKey(block.name));
      return { input: shell ? commandText(block.input?.command) : block.input, purpose: shell ? block.input?.description : undefined,
        shell, tool: block.name };
    }
  } else if (row.type === 'user') {
    const block = blocks.find(b => b?.type === 'tool_result' && sameCall(b.tool_use_id, call));
    if (block) {
      const native = blocks.filter(b => b?.type === 'tool_result').length === 1 ? row.toolUseResult : undefined;
      return { output: block.content, native };
    }
  }
  return {};
}

function codexFields(row, session, call) {
  const event = row.payload;
  if (row.type === 'event_msg' && event?.thread_id === session && ['item_started', 'item_completed'].includes(event.type)) {
    const item = event.item;
    if (!sameCall(item?.id, call)) return {};
    if (item.type === 'CommandExecution') {
      return { tool: item.type, shell: true, input: commandText(item.command),
        output: event.type === 'item_completed' ? item.aggregated_output ?? shellOutput(item) : undefined };
    }
    if (item.type === 'McpToolCall') return { tool: item.tool, input: item.arguments, output: item.result ?? item.error };
    if (item.type === 'FileChange') return { tool: item.type, changes: item.changes, output: shellOutput(item) };
    if (item.type === 'WebSearch') return { tool: item.type, input: item.query || item.action?.queries || item.action?.query, output: item.results };
  }
  if (row.type !== 'response_item' || !sameCall(event?.call_id, call)) return {};
  if (event.type === 'function_call') {
    let input = event.arguments;
    try { input = JSON.parse(input); } catch { /* keep the provider's argument text */ }
    const shell = shellTools.has(toolKey(event.name));
    return { tool: event.name, shell, input: shell ? commandText(input?.cmd ?? input?.command) : input };
  }
  if (event.type === 'custom_tool_call') return { tool: event.name, input: event.input };
  if (['function_call_output', 'custom_tool_call_output'].includes(event.type)) return { output: event.output };
  return {};
}

function grokFields(row, session, call, fields) {
  if (row.method !== 'session/update' || row.params?.sessionId !== session) return {};
  const update = row.params.update;
  if (!['tool_call', 'tool_call_update'].includes(update?.sessionUpdate) || !sameCall(update.toolCallId, call)) return {};
  const input = update.rawInput;
  const shell = update.kind === 'execute' || fields.shell;
  const content = Array.isArray(update.content) ? update.content.filter(block => block?.type === 'content').map(block => block.content) : [];
  return { shell, input: shell ? commandText(input?.command) : input, purpose: shell ? input?.description : undefined,
    output: update.rawOutput ?? (content.length ? content : undefined) };
}

function antigravityFields(row, call, fields) {
  if (row.type === 'PLANNER_RESPONSE' && Number.isSafeInteger(row.step_index) && Array.isArray(row.tool_calls)) {
    // The calls in a planner response occupy the immediately following steps in order.
    const offset = Number(call.slice(5)) - row.step_index - 1;
    const tool = /^step-\d+$/.test(call) && offset >= 0 && row.tool_calls[offset];
    if (!tool) return {};
    fields.hasStep = true;
    const args = tool.args;
    return { tool: tool.name === 'call_mcp_tool' ? args?.ToolName : tool.name,
      purpose: tool.name === 'run_command' ? args?.Description : undefined,
      input: tool.name === 'run_command' ? commandText(args?.CommandLine) :
        tool.name === 'call_mcp_tool' ? args?.Arguments : args };
  }
  if (row.type === 'GENERIC' && row.source === 'MODEL' && call === 'step-' + row.step_index && fields.hasStep) {
    return { output: row.content ?? row.error };
  }
  return {};
}

async function readRecords(file, match = () => true) {
  if (!isLocal(file) || !isLocal(await fs.realpath(file))) return null;
  const stat = await fs.stat(file);
  if (!stat.isFile()) return null;
  // WARNING: read at most the last 4 MiB. An older record or a line larger than this may be unavailable.
  const start = Math.max(0, stat.size - LIMITS.lookback);
  const from = Math.max(0, start - 1);
  const lines = (await readRange(file, from, stat.size - from)).toString('utf8').split('\n');
  if (start) lines.shift();
  const records = [];
  for (const line of lines) {
    if (!line || !match(line)) continue;
    try {
      const row = JSON.parse(line);
      if (row && typeof row === 'object') records.push(row);
    } catch { /* skip an incomplete or invalid JSONL line */ }
  }
  return { records, whole: start === 0 };
}

async function readCall(file, { agent, session, call, sub, tool }) {
  if (!isLocal(file)) return {};
  // A Claude subagent has its own transcript beside the session's. Use the parent as a fallback
  // when its records are inlined.
  if (agent === 'claude' && sub) {
    const child = path.join(path.dirname(file), session, 'subagents', 'agent-' + sub + '.jsonl');
    const details = await readCall(child, { agent, session, call, tool });
    if (details.input !== undefined && details.output !== undefined) return details;
    return { ...await readCall(file, { agent, session, call, tool }), ...details };
  }

  const fields = {};
  try {
    const window = await readRecords(file, line => /tool_use|tool_result|tool_call|toolCallId|item_started|item_completed|function_call|"step_index"/.test(line));
    if (!window) return {};
    for (const row of window.records) {
      const next = agent === 'claude' ? claudeFields(row, session, call) :
        agent === 'codex' ? codexFields(row, session, call) :
        agent === 'grok' ? grokFields(row, session, call, fields) : antigravityFields(row, call, fields);
      for (const [name, value] of Object.entries(next)) if (value != null) fields[name] = value;
    }
    if (fields.shell) fields.output = shellOutput(fields.native) ?? shellOutput(fields.output) ?? fields.output;
    const result = {};
    for (const name of ['input', 'output']) if (fields[name] !== undefined) result[name] = displayText(fields[name]);
    if (Object.keys(fields).length) result.presentation = presentation(fields, tool);
    return result;
  } catch {
    return {};   // A missing or unreadable record has no display text.
  }
}

module.exports = { callRequest, readCall, readRecords, commandText, shellOutput, isLocal };
