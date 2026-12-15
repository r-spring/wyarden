// @ts-check
'use strict';

const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const C = require('./contract.js');
const { LIMITS, readRange } = require('./thinking.js');
const thinkingRecords = require('./thinking-records.js');
const { claudeSessionRow } = require('./thinking-formats.js');
const { displayText, presentation, shellTools, toolKey } = require('./inspection.js');

const CALL = /^[A-Za-z0-9_.:-]{1,80}$/;
const SESSION = /^([a-z]+):([A-Za-z0-9_-]{1,128})$/;
const isLocal = C.isLocalPath;
const sameCall = (id, call) => C.safeId(id) === call;

function callRequest(message) {
  if (!message || typeof message !== 'object') return null;
  const target = typeof message.target === 'string' && SESSION.exec(message.target);
  if (!target || !C.AGENTS.includes(target[1]) || !Number.isSafeInteger(message.request) ||
      typeof message.call !== 'string' || !CALL.test(message.call)) return null;
  return { agent: target[1], session: target[2], call: message.call, request: message.request, finished: message.finished === true,
    tool: C.safeName(message.tool),
    ...(C.isSessionId(message.sub) && { sub: message.sub }) };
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

function claudeFields(row, target, call) {
  if (!claudeSessionRow(row, target) || !Array.isArray(row.message?.content)) return {};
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
  if (event?.thread_id && event.thread_id !== session) return {};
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
    // Later records (0.172) write a web search as an Extension item of kind "web.search", and name an image it looked at.
    if (item.type === 'Extension' && /^web\./.test(item.kind)) {
      return { tool: 'WebSearch', input: item.query || item.action?.queries || item.action?.query || item.action?.url, output: item.results };
    }
    if (item.type === 'ImageView') return { tool: item.type, input: { path: item.path } };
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

/**
 * Gemini CLI: the toolCalls entry with this id in a message of type "gemini" (or in a `$set` of every message), written
 * again whole each time the message changes: its name and arguments, and its result once it has one. The ids are
 * Gemini CLI's own; its hooks name no call, so a call the monitor saw only from them is not found here.
 */
function geminiFields(row, call) {
  const messages = Array.isArray(row.$set?.messages) ? row.$set.messages : [row];
  for (const message of messages) {
    if (message?.type !== 'gemini' || !Array.isArray(message.toolCalls)) continue;
    const found = message.toolCalls.find(entry => sameCall(entry?.id, call));
    if (!found) continue;
    const shell = found.name === 'run_shell_command', args = found.args;
    return { tool: found.name, shell, input: shell ? commandText(args?.command) : args, purpose: shell ? args?.description : undefined,
      output: found.resultDisplay ?? found.result };
  }
  return {};
}

/** Past its window's end, this much is read for the results of calls the window started. */
const AFTER = 1024 * 1024;
/** A window that starts at a set place may grow to this before it goes back to the last 4 MiB. */
const MAX_HELD = 2 * LIMITS.lookback;
const NEWLINE = 0x0a;

/**
 * One window of a local record, in file order: the lines that START in [start, end). So windows side by side share
 * no line and miss none, whatever byte they meet at.
 *   no range     the last 4 MiB
 *   range.end    an older window: the 4 MiB before that place
 *   range.from   the window starts at that place, so a watched record's window stays put while the record grows;
 *                past MAX_HELD it is the last 4 MiB again, and `reset` says so
 * Gives { records, after, whole, start, end, reset }: `after` is the lines of the next AFTER bytes, which can hold
 * the result of a call the window started; `whole` is true when the window starts at the record's first byte.
 * @param {string} file
 * @param {(line: string) => boolean} [match]
 * @param {{ end?: number, from?: number }} [range]
 */
/**
 * @param {string} file
 * @param {(line: string) => boolean} [match]
 * @param {{ end?: number, from?: number }} [range]
 */
async function readRecords(file, match = () => true, range = {}) {
  if (!isLocal(file) || !isLocal(await fs.realpath(file))) return null;
  const stat = await fs.stat(file);
  if (!stat.isFile()) return null;
  const end = Number.isSafeInteger(range.end) && range.end >= 0 && range.end < stat.size ? range.end : stat.size;
  // WARNING: read at most 4 MiB for one window. A line larger than this may be unavailable.
  let start = Math.max(0, end - LIMITS.lookback), reset = false;
  if (Number.isSafeInteger(range.from) && range.from >= 0) {
    if (range.from <= end && end - range.from <= MAX_HELD) start = range.from; else reset = true;
  }
  const from = Math.max(0, start - 1);
  let body = await readRange(file, from, end - from);
  // The window's last line may end past `end`: the next bytes finish it, and what follows them is `after`.
  let ahead = end < stat.size ? await readRange(file, end, Math.min(stat.size - end, AFTER)) : Buffer.alloc(0);
  if (ahead.length && body.length && body[body.length - 1] !== NEWLINE) {
    const cut = ahead.indexOf(NEWLINE);
    body = Buffer.concat([body, cut < 0 ? ahead : ahead.subarray(0, cut)]);
    ahead = cut < 0 ? ahead.subarray(ahead.length) : ahead.subarray(cut + 1);
  }
  const parse = lines => {
    const records = [];
    for (const line of lines) {
      if (!line || !match(line)) continue;
      try {
        const row = JSON.parse(line);
        if (row && typeof row === 'object') records.push(row);
      } catch { /* skip an incomplete or invalid JSONL line */ }
    }
    return records;
  };
  const lines = body.toString('utf8').split('\n');
  if (start) lines.shift();
  return { records: parse(lines), after: parse(ahead.toString('utf8').split('\n')), whole: start === 0, start, end, reset };
}

/** Read a whole local record in file order, without retaining raw rows. */
async function* scanRecords(file, match, signal) {
  signal?.throwIfAborted();
  const safe = await resolvedFile(file);
  if (!safe) return;
  const stat = await fs.stat(safe);
  if (!stat.isFile() || !stat.size) return;
  function parse(line) {
    if (!match(line)) return null;
    try { return JSON.parse(line); } catch { return null; }
  }
  let tail = '';
  let skipping = false;
  for await (const chunk of createReadStream(safe, { encoding: 'utf8', end: stat.size - 1, highWaterMark: 256 * 1024, signal })) {
    const lines = chunk.split('\n');
    const remainder = lines.pop();
    for (const piece of lines) {
      const row = skipping || tail.length + piece.length > LIMITS.lookback ? null : parse(tail + piece);
      tail = '';
      skipping = false;
      if (row && typeof row === 'object') yield row;
    }
    if (!skipping && tail.length + remainder.length <= LIMITS.lookback) tail += remainder;
    else { tail = ''; skipping = true; } // Resume at the next newline after an oversized record.
  }
  const row = skipping ? null : parse(tail);
  if (row && typeof row === 'object') yield row;
}

/** Workflow runs of one session that are looked in for its agents' records. */
const MAX_WORKFLOWS = 500;
/**
 * The folders that hold a Claude Code session's subagent records: `subagents` itself (agent-<id>.jsonl), and one
 * folder for each workflow the session ran, `subagents/workflows/<run>` (seen in Claude Code 2.1). Real folders
 * only: a link is not entered.
 */
async function claudeSubagentFolders(subagents) {
  let subSt;
  try { subSt = await fs.lstat(subagents); } catch { return []; }
  if (!subSt || !subSt.isDirectory()) return [];
  const folders = [subagents], runs = path.join(subagents, 'workflows');
  let runsSt;
  try { runsSt = await fs.lstat(runs); } catch { return folders; }
  if (!runsSt || !runsSt.isDirectory()) return folders;
  const entries = await fs.readdir(runs, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (folders.length > MAX_WORKFLOWS) break;
    if (entry.isDirectory() && /^[A-Za-z0-9_.-]{1,128}$/.test(entry.name)) folders.push(path.join(runs, entry.name));
  }
  return folders;
}

const ANTIGRAVITY_FILES = ['transcript_full.jsonl', 'transcript.jsonl'];

async function within(root, file) {
  try {
    const realRoot = await fs.realpath(root);
    const realFile = await fs.realpath(file);
    if (!isLocal(realRoot) || !isLocal(realFile)) return false;
    const rel = C.relativeIn(realRoot, realFile);
    return rel !== null && rel !== '.';
  } catch {
    return false;
  }
}

async function fileAt(root, from, parts) {
  if (!isLocal(root) || !isLocal(from)) return null;
  let at = from;
  for (let i = 0; i < parts.length; i++) {
    at = path.join(at, parts[i]);
    if (at.length > C.MAX_PATH) return null;
    let st;
    try { st = await fs.lstat(at); } catch { return null; }
    if (!st || typeof st !== 'object') return null;
    const last = i === parts.length - 1;
    if (!(last ? st.isFile() : st.isDirectory())) return null;
  }
  return (await within(root, at)) ? at : null;
}

async function resolvedFile(file) {
  if (!isLocal(file)) return null;
  try {
    const st = await fs.lstat(file);
    if (!st?.isFile()) return null;
    const actual = await fs.realpath(file);
    if (!isLocal(actual)) return null;
    return C.relativeIn(file, actual) === '.' ? file : actual;
  } catch {
    return null;
  }
}

async function subagentRecord(first, second, third, fourth) {
  try {
    let agent, session, sub, parentFile, record, options;
    if (first && typeof first === 'object' && !Array.isArray(first)) {
      ({ agent, session, sub } = first);
      parentFile = second;
      if (typeof third === 'function') {
        record = third;
        options = fourth && typeof fourth === 'object' ? fourth : {};
      } else {
        const opt = third && typeof third === 'object' ? third : fourth;
        options = opt && typeof opt === 'object' ? opt : {};
        record = typeof options.record === 'function' ? options.record : undefined;
      }
    } else {
      parentFile = first;
      agent = second;
      sub = third;
      options = fourth && typeof fourth === 'object' ? fourth : {};
      session = options.parentSession ?? options.session ?? options.parentId;
      record = typeof options.record === 'function' ? options.record : undefined;
    }

    if (!C.isSessionId(sub)) return null;
    if (session !== undefined && session !== null && session !== '') {
      if (!C.isSessionId(session) || sub === session) return null;
    } else {
      session = undefined;
    }

    if (agent === 'claude') {
      if (!session || !isLocal(parentFile)) return null;
      const dir = await fs.realpath(path.dirname(parentFile));
      if (!isLocal(dir)) return null;
      for (const folder of await claudeSubagentFolders(path.join(dir, session, 'subagents'))) {
        const file = path.join(folder, 'agent-' + sub + '.jsonl');
        const actual = await fs.realpath(file).catch(() => '');
        if (isLocal(actual) && C.relativeIn(file, actual) === '.' && (await fs.stat(actual)).isFile()) {
          return { file: actual, session, sub };
        }
      }
      const parent = path.join(dir, path.basename(parentFile));
      if (C.relativeIn(parent, await fs.realpath(parent).catch(() => '')) === '.') {
        return { file: parent, session, sub, inline: true };
      }
    } else if (agent === 'codex') {
      if (!session || typeof record !== 'function') return null;
      const found = await record(agent, sub);
      const safe = found?.format === agent ? await resolvedFile(found.file) : null;
      if (!safe) return null;
      const stat = await fs.stat(safe);
      if (!stat.isFile() || !stat.size) return null;
      // WARNING: read at most 256 KiB for the first metadata line. A larger or incomplete header is unavailable.
      const header = await readRange(safe, 0, Math.min(stat.size, 256 * 1024));
      const newline = header.indexOf(10);
      if (newline < 0) return null;
      let row;
      try { row = JSON.parse(header.subarray(0, newline).toString('utf8')); } catch { return null; }
      if (row?.type === 'session_meta' && row.payload?.id === sub && row.payload.source?.subagent?.thread_spawn?.parent_thread_id === session) {
        return { file: safe, session: sub, sub, format: agent };
      }
    } else if (agent === 'gemini') {
      const fileName = sub + '.jsonl';
      if (isLocal(parentFile)) {
        const chatsDir = path.dirname(parentFile);
        let found = null;
        if (session) {
          found = await fileAt(chatsDir, chatsDir, [session, fileName]);
          if (!found && session.length > 8) found = await fileAt(chatsDir, chatsDir, [session.slice(0, 8), fileName]);
        }
        if (!found && path.basename(parentFile) !== fileName) {
          found = await fileAt(chatsDir, chatsDir, [fileName]);
        }
        const safe = found && await resolvedFile(found);
        if (safe) return { file: safe, session: sub, sub, format: agent };
      }
      if (session) {
        const fallback = await thinkingRecords.subagentRecordOf(agent, session, sub, options);
        const safe = fallback?.format === agent && await resolvedFile(fallback.file);
        if (safe) return { file: safe, session: sub, sub, format: agent };
      }
    } else if (agent === 'antigravity') {
      let inferredParent;
      if (isLocal(parentFile)) {
        const logsDir = path.dirname(parentFile);
        const sysDir = path.dirname(logsDir);
        const convDir = path.dirname(sysDir);
        const brainRoot = path.dirname(convDir);
        if (path.basename(logsDir) === 'logs' && path.basename(sysDir) === '.system_generated' && path.basename(brainRoot) === 'brain') {
          inferredParent = path.basename(convDir);
          if (sub === inferredParent) return null;
          for (const name of ANTIGRAVITY_FILES) {
            const found = await fileAt(brainRoot, brainRoot, [sub, '.system_generated', 'logs', name]);
            const safe = found && await resolvedFile(found);
            if (safe) return { file: safe, session: sub, sub, format: agent };
          }
        }
      }
      const parentId = session || (C.isSessionId(inferredParent) ? inferredParent : undefined);
      if (parentId && parentId !== sub) {
        const fallback = await thinkingRecords.subagentRecordOf(agent, parentId, sub, options);
        const safe = fallback?.format === agent && await resolvedFile(fallback.file);
        if (safe) return { file: safe, session: sub, sub, format: agent };
      }
      if (typeof record === 'function') {
        const found = await record(agent, sub);
        if (found?.format === agent && isLocal(found.file)) {
          const safe = await resolvedFile(found.file);
          if (safe) {
            return { file: safe, session: sub, sub, format: agent };
          }
        }
      }
    } else if (agent === 'grok') {
      let inferredParent;
      if (isLocal(parentFile)) {
        const convDir = path.dirname(parentFile);
        const projectDir = path.dirname(convDir);
        const sessionsRoot = path.dirname(projectDir);
        if (path.basename(parentFile) === 'updates.jsonl' && path.basename(sessionsRoot) === 'sessions') {
          inferredParent = path.basename(convDir);
          if (sub === inferredParent) return null;
          const projectName = path.basename(projectDir);
          let found = await fileAt(sessionsRoot, sessionsRoot, [projectName, sub, 'updates.jsonl']);
          if (!found) {
            const entries = await fs.readdir(sessionsRoot, { withFileTypes: true }).catch(() => []);
            const projects = entries.filter(e => e && typeof e.name === 'string' && e.isDirectory() && e.name !== projectName).map(e => e.name).sort();
            const cap = Math.min(projects.length, thinkingRecords.MAX_GROK_PARENTS);
            for (let i = 0; i < cap && !found; i++) {
              found = await fileAt(sessionsRoot, sessionsRoot, [projects[i], sub, 'updates.jsonl']);
            }
          }
          const safe = found && await resolvedFile(found);
          if (safe) return { file: safe, session: sub, sub, format: agent };
        }
      }
      const parentId = session || (C.isSessionId(inferredParent) ? inferredParent : undefined);
      if (parentId && parentId !== sub) {
        const fallback = await thinkingRecords.subagentRecordOf(agent, parentId, sub, options);
        const safe = fallback?.format === agent && await resolvedFile(fallback.file);
        if (safe) return { file: safe, session: sub, sub, format: agent };
      }
      if (typeof record === 'function') {
        const found = await record(agent, sub);
        if (found?.format === agent && isLocal(found.file)) {
          const safe = await resolvedFile(found.file);
          if (safe) {
            return { file: safe, session: sub, sub, format: agent };
          }
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function readCall(file, { agent, session, call, sub, inline, tool, finished }, signal) {
  if (!isLocal(file)) return {};
  // An Antigravity subagent's call is named `<subagent>:step-N` in its caller's session; its own record says step-N.
  if (agent === 'antigravity' && sub && call.startsWith(sub + ':')) call = call.slice(sub.length + 1);
  /** @type {Record<string, any>} */
  let fields = {};
  try {
    const match = line => /tool_use|tool_result|tool_call|toolCallId|toolCalls|item_started|item_completed|function_call|"step_index"/.test(line);
    // An id made from a hash is not in the record's text, and Antigravity numbers its calls by step: every call line is read then.
    const named = line => (call.startsWith('id-') || agent === 'antigravity' || line.includes(call)) && match(line);
    const collect = async records => {
      for await (const row of records) {
        const next = agent === 'claude' ? claudeFields(row, { session, sub, inline }, call) :
          agent === 'codex' ? codexFields(row, session, call) :
          agent === 'grok' ? grokFields(row, session, call, fields) :
          agent === 'antigravity' ? antigravityFields(row, call, fields) :
          agent === 'gemini' ? geminiFields(row, call) : {};
        for (const [name, value] of Object.entries(next)) if (value != null) fields[name] = value;
      }
    };
    if (sub) await collect(scanRecords(file, named, signal));
    else {
      const recent = await readRecords(file, match);
      await collect(recent?.records ?? []);
      // A call older than the last 4 MiB is still in the record: read the whole record for it, keeping only its own lines.
      const started = fields.input !== undefined || fields.tool !== undefined || fields.changes !== undefined;
      if (recent && !recent.whole && (!started || (finished && fields.output === undefined))) {
        fields = {};
        await collect(scanRecords(file, named, signal));
      }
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

module.exports = { callRequest, readCall, readRecords, scanRecords, subagentRecord, claudeSubagentFolders, commandText, shellOutput, isLocal };
