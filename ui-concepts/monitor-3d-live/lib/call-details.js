'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const C = require('./contract.js');
const { LIMITS, readRange } = require('./thinking.js');

const CALL = /^[A-Za-z0-9_.:-]{1,80}$/;
const SESSION = /^([a-z]+):([A-Za-z0-9_-]{1,128})$/;
const secretArgument = /(?:\b[\w-]*(?:password|token|secret|api[_-]?key)\s*=|(?:^|\s)--?[\w-]*(?:password|token|secret|api[_-]?key)\s+|["'](?:password|access[_-]?token|token|client[_-]?secret|secret|api[_-]?key|authorization)["']\s*:|\bauthorization:\s*(?:basic|bearer)\s+|:\/\/[^\s/@]+:[^\s/@]+@|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;
const isLocal = file => typeof file === 'string' && file.length <= C.MAX_PATH && !file.includes('\0') &&
  path.isAbsolute(file) && C.isAbsolute(file) && !C.isNetworkPath(file) && C.flavour(file) === path;
const sameCall = (id, call) => C.safeId(id) === call;

function callRequest(message) {
  const target = typeof message.target === 'string' && SESSION.exec(message.target);
  if (!target || !C.AGENTS.includes(target[1]) || !Number.isSafeInteger(message.request) ||
      typeof message.call !== 'string' || !CALL.test(message.call)) return null;
  return { agent: target[1], session: target[2], call: message.call, request: message.request, finished: message.finished === true,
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

function displayText(value) {
  if (value == null) return undefined;
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  if (secretArgument.test(text)) return null;
  return text;
}

function claudeFields(row, session, call) {
  if ((row.sessionId ?? row.session_id) !== session || !Array.isArray(row.message?.content)) return {};
  const blocks = row.message.content;
  if (row.type === 'assistant') {
    const block = blocks.find(b => b?.type === 'tool_use' && sameCall(b.id, call));
    if (block) return { input: ['Bash', 'PowerShell'].includes(block.name) ? commandText(block.input?.command) : block.input };
  } else if (row.type === 'user') {
    const block = blocks.find(b => b?.type === 'tool_result' && sameCall(b.tool_use_id, call));
    if (block) return { output: block.content };
  }
  return {};
}

function codexFields(row, session, call) {
  const event = row.payload;
  if (row.type === 'event_msg' && event?.thread_id === session && ['item_started', 'item_completed'].includes(event.type)) {
    const item = event.item;
    if (!sameCall(item?.id, call)) return {};
    if (item.type === 'CommandExecution') {
      return { input: commandText(item.command), output: event.type === 'item_completed' ? item.aggregated_output ?? shellOutput(item) : undefined };
    }
    if (item.type === 'McpToolCall') return { input: item.arguments, output: item.result };
    if (item.type === 'FileChange') return { output: shellOutput(item) };
    if (item.type === 'WebSearch') return { input: item.query, output: item.results };
  }
  if (row.type !== 'response_item' || !sameCall(event?.call_id, call)) return {};
  if (event.type === 'function_call') {
    let input = event.arguments;
    try { input = JSON.parse(input); } catch { /* keep the provider's argument text */ }
    return { input: ['exec_command', 'shell_command', 'shell', 'Bash'].includes(event.name) ? commandText(input?.cmd ?? input?.command) : input };
  }
  if (event.type === 'custom_tool_call') return { input: event.input };
  if (['function_call_output', 'custom_tool_call_output'].includes(event.type)) return { output: event.output };
  return {};
}

function grokFields(row, session, call, fields) {
  if (row.method !== 'session/update' || row.params?.sessionId !== session) return {};
  const update = row.params.update;
  if (!['tool_call', 'tool_call_update'].includes(update?.sessionUpdate) || !sameCall(update.toolCallId, call)) return {};
  const input = update.rawInput;
  const shell = update.kind === 'execute' || fields.shell;
  if (shell) fields.shell = true;
  return { input: shell ? commandText(input?.command) : input, output: update.rawOutput };
}

function antigravityFields(row, call, fields) {
  if (row.type === 'PLANNER_RESPONSE' && Number.isSafeInteger(row.step_index) && Array.isArray(row.tool_calls)) {
    // The calls in a planner response occupy the immediately following steps in order.
    const offset = Number(call.slice(5)) - row.step_index - 1;
    const tool = /^step-\d+$/.test(call) && offset >= 0 && row.tool_calls[offset];
    if (!tool) return {};
    fields.hasStep = true;
    const args = tool.args;
    return { input: tool.name === 'run_command' ? commandText(args?.CommandLine) :
      tool.name === 'call_mcp_tool' ? args?.Arguments : args };
  }
  if (row.type === 'GENERIC' && row.source === 'MODEL' && call === 'step-' + row.step_index && fields.hasStep) {
    return { output: row.content ?? row.error };
  }
  return {};
}

async function readCall(file, { agent, session, call, sub }) {
  if (!isLocal(file)) return {};
  // A Claude subagent has its own transcript beside the session's. Use the parent as a fallback
  // when its records are inlined.
  if (agent === 'claude' && sub) {
    const child = path.join(path.dirname(file), session, 'subagents', 'agent-' + sub + '.jsonl');
    const details = await readCall(child, { agent, session, call });
    if (details.input !== undefined && details.output !== undefined) return details;
    return { ...await readCall(file, { agent, session, call }), ...details };
  }

  const fields = {};
  try {
    if (!isLocal(await fs.realpath(file))) return {};
    const stat = await fs.stat(file);
    if (!stat.isFile()) return {};
    // Only complete lines in the last 4 MiB are eligible. Older or larger records won't appear here.
    const start = Math.max(0, stat.size - LIMITS.lookback);
    const from = Math.max(0, start - 1);
    const lines = (await readRange(file, from, stat.size - from)).toString('utf8').split('\n');
    if (start) lines.shift();
    for (const line of lines) {
      if (!/tool_use|tool_result|tool_call|toolCallId|item_started|item_completed|function_call|"step_index"/.test(line)) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (!row || typeof row !== 'object') continue;
      const next = agent === 'claude' ? claudeFields(row, session, call) :
        agent === 'codex' ? codexFields(row, session, call) :
        agent === 'grok' ? grokFields(row, session, call, fields) : antigravityFields(row, call, fields);
      for (const name of ['input', 'output']) if (next[name] != null) fields[name] = next[name];
    }
    if (fields.shell) fields.output = shellOutput(fields.output) ?? fields.output;
    const result = {};
    for (const name of ['input', 'output']) if (fields[name] !== undefined) result[name] = displayText(fields[name]);
    return result;
  } catch {
    return {};   // A missing or unreadable record has no display text.
  }
}

module.exports = { callRequest, readCall };
