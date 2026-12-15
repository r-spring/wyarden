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

const CALL = /^[A-Za-z0-9_.:-]{1,80}$/, SESSION = /^([a-z]+):([A-Za-z0-9_-]{1,128})$/;
const isLocal = C.isLocalPath, sameCall = (id, call) => C.safeId(id) === call;
const AFTER = 1024 * 1024, MAX_HELD = 2 * LIMITS.lookback, MAX_WORKFLOWS = 500;
const ANTIGRAVITY_FILES = ['transcript_full.jsonl', 'transcript.jsonl'];

function callRequest(m) {
  if (!m || typeof m !== 'object') return null;
  const t = typeof m.target === 'string' && SESSION.exec(m.target);
  if (!t || !C.AGENTS.includes(t[1]) || !Number.isSafeInteger(m.request) || typeof m.call !== 'string' || !CALL.test(m.call)) return null;
  return { agent: t[1], session: t[2], call: m.call, request: m.request, finished: m.finished === true,
    tool: C.safeName(m.tool), ...(C.isSessionId(m.sub) && { sub: m.sub }) };
}

function commandText(command) {
  if (Array.isArray(command) && command.length && command.every(a => typeof a === 'string')) {
    const [file, flag, source] = command, shell = file.split(/[\\/]/).pop();
    const wrapped = command.length === 3 && (
      (/^(?:powershell|pwsh)(?:\.exe)?$/i.test(shell) && /^(?:-command|-c)$/i.test(flag)) ||
      (/^(?:bash|sh|zsh|dash|fish|ksh)(?:\.exe)?$/i.test(shell) && /^(?:-[a-z]*c[a-z]*|--command)$/i.test(flag)) ||
      (/^cmd(?:\.exe)?$/i.test(shell) && /^\/c$/i.test(flag))
    );
    return wrapped ? source : command.map(a => (!a || /[\s"']/u.test(a) ? JSON.stringify(a) : a)).join(' ');
  }
  return typeof command === 'string' ? command : undefined;
}

function shellOutput(v) {
  if (typeof v?.output === 'string') return v.output;
  const streams = [v?.stdout, v?.stderr].filter(s => typeof s === 'string');
  return streams.length ? streams.filter(Boolean).join(streams[0].endsWith('\n') ? '' : '\n') : undefined;
}

function claudeFields(row, target, call) {
  if (!claudeSessionRow(row, target) || !Array.isArray(row.message?.content)) return {};
  const blocks = row.message.content;
  if (row.type === 'assistant') {
    const b = blocks.find(x => x?.type === 'tool_use' && sameCall(x.id, call));
    if (!b) return {};
    const shell = shellTools.has(toolKey(b.name));
    return { input: shell ? commandText(b.input?.command) : b.input, purpose: shell ? b.input?.description : undefined, shell, tool: b.name };
  }
  if (row.type === 'user') {
    const b = blocks.find(x => x?.type === 'tool_result' && sameCall(x.tool_use_id, call));
    if (b) return { output: b.content, native: blocks.filter(x => x?.type === 'tool_result').length === 1 ? row.toolUseResult : undefined };
  }
  return {};
}

function codexFields(row, session, call) {
  const ev = row.payload;
  if (ev?.thread_id && ev.thread_id !== session) return {};
  if (row.type === 'event_msg' && ev?.thread_id === session && ['item_started', 'item_completed'].includes(ev.type)) {
    const item = ev.item;
    if (!sameCall(item?.id, call)) return {};
    if (item.type === 'CommandExecution') return { tool: item.type, shell: true, input: commandText(item.command), output: ev.type === 'item_completed' ? item.aggregated_output ?? shellOutput(item) : undefined };
    if (item.type === 'McpToolCall') return { tool: item.tool, input: item.arguments, output: item.result ?? item.error };
    if (item.type === 'FileChange') return { tool: item.type, changes: item.changes, output: shellOutput(item) };
    if (item.type === 'WebSearch' || (item.type === 'Extension' && /^web\./.test(item.kind))) {
      return { tool: 'WebSearch', input: item.query || item.action?.queries || item.action?.query || (item.type === 'Extension' ? item.action?.url : undefined), output: item.results };
    }
    if (item.type === 'ImageView') return { tool: item.type, input: { path: item.path } };
  }
  if (row.type !== 'response_item' || !sameCall(ev?.call_id, call)) return {};
  if (ev.type === 'function_call') {
    let input = ev.arguments;
    try { input = JSON.parse(input); } catch {}
    const shell = shellTools.has(toolKey(ev.name));
    return { tool: ev.name, shell, input: shell ? commandText(input?.cmd ?? input?.command) : input };
  }
  if (ev.type === 'custom_tool_call') return { tool: ev.name, input: ev.input };
  if (ev.type === 'function_call_output' || ev.type === 'custom_tool_call_output') return { output: ev.output };
  return {};
}

function grokFields(row, session, call, fields) {
  const u = row.params?.update;
  if (row.method !== 'session/update' || row.params?.sessionId !== session ||
      !['tool_call', 'tool_call_update'].includes(u?.sessionUpdate) || !sameCall(u.toolCallId, call)) return {};
  const input = u.rawInput, shell = u.kind === 'execute' || fields.shell;
  const content = Array.isArray(u.content) ? u.content.filter(b => b?.type === 'content').map(b => b.content) : [];
  return { shell, input: shell ? commandText(input?.command) : input, purpose: shell ? input?.description : undefined, output: u.rawOutput ?? (content.length ? content : undefined) };
}

function antigravityFields(row, call, fields) {
  if (row.type === 'PLANNER_RESPONSE' && Number.isSafeInteger(row.step_index) && Array.isArray(row.tool_calls)) {
    const offset = Number(call.slice(5)) - row.step_index - 1, tool = /^step-\d+$/.test(call) && offset >= 0 && row.tool_calls[offset];
    if (!tool) return {};
    fields.hasStep = true;
    const args = tool.args;
    return { tool: tool.name === 'call_mcp_tool' ? args?.ToolName : tool.name, purpose: tool.name === 'run_command' ? args?.Description : undefined,
      input: tool.name === 'run_command' ? commandText(args?.CommandLine) : tool.name === 'call_mcp_tool' ? args?.Arguments : args };
  }
  return row.type === 'GENERIC' && row.source === 'MODEL' && call === 'step-' + row.step_index && fields.hasStep ? { output: row.content ?? row.error } : {};
}

function geminiFields(row, call) {
  for (const m of Array.isArray(row.$set?.messages) ? row.$set.messages : [row]) {
    if (m?.type !== 'gemini' || !Array.isArray(m.toolCalls)) continue;
    const found = m.toolCalls.find(e => sameCall(e?.id, call));
    if (!found) continue;
    const shell = found.name === 'run_shell_command', args = found.args;
    return { tool: found.name, shell, input: shell ? commandText(args?.command) : args, purpose: shell ? args?.description : undefined, output: found.resultDisplay ?? found.result };
  }
  return {};
}

/** @param {string} file @param {(line: string) => boolean} [match] @param {{ end?: number, from?: number }} [range] */
async function readRecords(file, match = () => true, range = {}) {
  if (!isLocal(file) || !isLocal(await fs.realpath(file))) return null;
  const stat = await fs.stat(file);
  if (!stat.isFile()) return null;
  const end = Number.isSafeInteger(range.end) && range.end >= 0 && range.end < stat.size ? range.end : stat.size;
  let start = Math.max(0, end - LIMITS.lookback), reset = false;
  if (Number.isSafeInteger(range.from) && range.from >= 0) { if (range.from <= end && end - range.from <= MAX_HELD) start = range.from; else reset = true; }
  const from = Math.max(0, start - 1);
  let body = await readRange(file, from, end - from);
  let ahead = end < stat.size ? await readRange(file, end, Math.min(stat.size - end, AFTER)) : Buffer.alloc(0);
  if (ahead.length && body.length && body[body.length - 1] !== 0x0a) {
    const cut = ahead.indexOf(0x0a);
    body = Buffer.concat([body, cut < 0 ? ahead : ahead.subarray(0, cut)]);
    ahead = cut < 0 ? ahead.subarray(ahead.length) : ahead.subarray(cut + 1);
  }
  const parse = lines => lines.flatMap(l => { if (!l || !match(l)) return []; try { const r = JSON.parse(l); return r && typeof r === 'object' ? [r] : []; } catch { return []; } });
  const lines = body.toString('utf8').split('\n');
  if (start) lines.shift();
  return { records: parse(lines), after: parse(ahead.toString('utf8').split('\n')), whole: start === 0, start, end, reset };
}

async function resolvedFile(file) {
  if (!isLocal(file)) return null;
  try {
    if (!(await fs.lstat(file))?.isFile()) return null;
    const actual = await fs.realpath(file);
    return isLocal(actual) ? (C.relativeIn(file, actual) === '.' ? file : actual) : null;
  } catch { return null; }
}

async function* scanRecords(file, match, signal) {
  signal?.throwIfAborted();
  const safe = await resolvedFile(file);
  if (!safe) return;
  const stat = await fs.stat(safe);
  if (!stat.isFile() || !stat.size) return;
  const parse = line => { if (!match(line)) return null; try { return JSON.parse(line); } catch { return null; } };
  let tail = '', skipping = false;
  for await (const chunk of createReadStream(safe, { encoding: 'utf8', end: stat.size - 1, highWaterMark: 256 * 1024, signal })) {
    const lines = chunk.split('\n'), remainder = lines.pop();
    for (const piece of lines) {
      const row = skipping || tail.length + piece.length > LIMITS.lookback ? null : parse(tail + piece);
      tail = ''; skipping = false;
      if (row && typeof row === 'object') yield row;
    }
    if (!skipping && tail.length + remainder.length <= LIMITS.lookback) tail += remainder;
    else { tail = ''; skipping = true; }
  }
  const row = skipping ? null : parse(tail);
  if (row && typeof row === 'object') yield row;
}

async function claudeSubagentFolders(subagents) {
  if (!(await fs.lstat(subagents).catch(() => null))?.isDirectory()) return [];
  const folders = [subagents], runs = path.join(subagents, 'workflows');
  if (!(await fs.lstat(runs).catch(() => null))?.isDirectory()) return folders;
  for (const e of await fs.readdir(runs, { withFileTypes: true }).catch(() => [])) {
    if (folders.length > MAX_WORKFLOWS) break;
    if (e.isDirectory() && /^[A-Za-z0-9_.-]{1,128}$/.test(e.name)) folders.push(path.join(runs, e.name));
  }
  return folders;
}

async function fileAt(root, from, parts) {
  if (!isLocal(root) || !isLocal(from)) return null;
  let at = from;
  for (let i = 0; i < parts.length; i++) {
    at = path.join(at, parts[i]);
    if (at.length > C.MAX_PATH) return null;
    const st = await fs.lstat(at).catch(() => null);
    if (!st || !(i === parts.length - 1 ? st.isFile() : st.isDirectory())) return null;
  }
  return (await C.within(root, at)) ? at : null;
}

async function subagentRecord(first, second, third, fourth) {
  try {
    let agent, session, sub, parentFile, record, options;
    if (C.isObject(first)) {
      ({ agent, session, sub } = first); parentFile = second;
      if (typeof third === 'function') { record = third; options = C.isObject(fourth) ? fourth : {}; }
      else { options = C.isObject(third) ? third : C.isObject(fourth) ? fourth : {}; record = typeof options.record === 'function' ? options.record : undefined; }
    } else {
      parentFile = first; agent = second; sub = third; options = C.isObject(fourth) ? fourth : {};
      session = options.parentSession ?? options.session ?? options.parentId;
      record = typeof options.record === 'function' ? options.record : undefined;
    }
    if (!C.isSessionId(sub)) return null;
    if (session !== undefined && session !== null && session !== '') { if (!C.isSessionId(session) || sub === session) return null; }
    else session = undefined;

    const wrap = async file => { const safe = file && await resolvedFile(file); return safe ? { file: safe, session: sub, sub, format: agent } : null; };
    const fallbackByRecord = async (parentId, allowDirect) => {
      if (parentId && parentId !== sub) {
        const fb = await thinkingRecords.subagentRecordOf(agent, parentId, sub, options);
        const hit = fb?.format === agent && await wrap(fb.file);
        if (hit) return hit;
      }
      if (allowDirect && typeof record === 'function') {
        const found = await record(agent, sub);
        if (found?.format === agent && isLocal(found.file)) return wrap(found.file);
      }
      return null;
    };

    if (agent === 'claude') {
      if (!session || !isLocal(parentFile)) return null;
      const dir = await fs.realpath(path.dirname(parentFile));
      if (!isLocal(dir)) return null;
      for (const folder of await claudeSubagentFolders(path.join(dir, session, 'subagents'))) {
        const file = path.join(folder, `agent-${sub}.jsonl`), actual = await fs.realpath(file).catch(() => '');
        if (isLocal(actual) && C.relativeIn(file, actual) === '.' && (await fs.stat(actual)).isFile()) return { file: actual, session, sub };
      }
      const parent = path.join(dir, path.basename(parentFile));
      if (C.relativeIn(parent, await fs.realpath(parent).catch(() => '')) === '.') return { file: parent, session, sub, inline: true };
    } else if (agent === 'codex') {
      if (!session || typeof record !== 'function') return null;
      const found = await record(agent, sub), safe = found?.format === agent ? await resolvedFile(found.file) : null;
      if (!safe) return null;
      const stat = await fs.stat(safe);
      if (!stat.isFile() || !stat.size) return null;
      const header = await readRange(safe, 0, Math.min(stat.size, 256 * 1024)), nl = header.indexOf(10);
      if (nl < 0) return null;
      const row = JSON.parse(header.subarray(0, nl).toString('utf8'));
      if (row?.type === 'session_meta' && row.payload?.id === sub && row.payload.source?.subagent?.thread_spawn?.parent_thread_id === session) return { file: safe, session: sub, sub, format: agent };
    } else if (agent === 'gemini') {
      const fileName = sub + '.jsonl';
      if (isLocal(parentFile)) {
        const chats = path.dirname(parentFile);
        let found = session ? (await fileAt(chats, chats, [session, fileName]) || (session.length > 8 ? await fileAt(chats, chats, [session.slice(0, 8), fileName]) : null)) : null;
        if (!found && path.basename(parentFile) !== fileName) found = await fileAt(chats, chats, [fileName]);
        const hit = await wrap(found);
        if (hit) return hit;
      }
      return fallbackByRecord(session, false);
    } else if (agent === 'antigravity') {
      let inferred;
      if (isLocal(parentFile)) {
        const logsDir = path.dirname(parentFile), sysDir = path.dirname(logsDir), convDir = path.dirname(sysDir), brainRoot = path.dirname(convDir);
        if (path.basename(logsDir) === 'logs' && path.basename(sysDir) === '.system_generated' && path.basename(brainRoot) === 'brain') {
          inferred = path.basename(convDir);
          if (sub === inferred) return null;
          for (const name of ANTIGRAVITY_FILES) { const hit = await wrap(await fileAt(brainRoot, brainRoot, [sub, '.system_generated', 'logs', name])); if (hit) return hit; }
        }
      }
      return fallbackByRecord(session || (C.isSessionId(inferred) ? inferred : undefined), true);
    } else if (agent === 'grok') {
      let inferred;
      if (isLocal(parentFile)) {
        const convDir = path.dirname(parentFile), projectDir = path.dirname(convDir), sessionsRoot = path.dirname(projectDir);
        if (path.basename(parentFile) === 'updates.jsonl' && path.basename(sessionsRoot) === 'sessions') {
          inferred = path.basename(convDir);
          if (sub === inferred) return null;
          const projectName = path.basename(projectDir);
          let found = await fileAt(sessionsRoot, sessionsRoot, [projectName, sub, 'updates.jsonl']);
          if (!found) {
            const entries = await fs.readdir(sessionsRoot, { withFileTypes: true }).catch(() => []);
            const projects = entries.filter(e => typeof e?.name === 'string' && e.isDirectory() && e.name !== projectName).map(e => e.name).sort();
            for (let i = 0; i < Math.min(projects.length, thinkingRecords.MAX_GROK_PARENTS) && !found; i++) found = await fileAt(sessionsRoot, sessionsRoot, [projects[i], sub, 'updates.jsonl']);
          }
          const hit = await wrap(found);
          if (hit) return hit;
        }
      }
      return fallbackByRecord(session || (C.isSessionId(inferred) ? inferred : undefined), true);
    }
    return null;
  } catch { return null; }
}

async function readCall(file, { agent, session, call, sub, inline, tool, finished }, signal) {
  if (!isLocal(file)) return {};
  if (agent === 'antigravity' && sub && call.startsWith(sub + ':')) call = call.slice(sub.length + 1);
  /** @type {Record<string, any>} */
  let fields = {};
  try {
    const match = line => /tool_use|tool_result|tool_call|toolCallId|toolCalls|item_started|item_completed|function_call|"step_index"/.test(line);
    const named = line => (call.startsWith('id-') || agent === 'antigravity' || line.includes(call)) && match(line);
    const collect = async records => {
      for await (const row of records) {
        const next = agent === 'claude' ? claudeFields(row, { session, sub, inline }, call)
          : agent === 'codex' ? codexFields(row, session, call)
          : agent === 'grok' ? grokFields(row, session, call, fields)
          : agent === 'antigravity' ? antigravityFields(row, call, fields)
          : agent === 'gemini' ? geminiFields(row, call) : {};
        for (const [k, v] of Object.entries(next)) if (v != null) fields[k] = v;
      }
    };
    if (sub) await collect(scanRecords(file, named, signal));
    else {
      const recent = await readRecords(file, match);
      await collect(recent?.records ?? []);
      const started = fields.input !== undefined || fields.tool !== undefined || fields.changes !== undefined;
      if (recent && !recent.whole && (!started || (finished && fields.output === undefined))) { fields = {}; await collect(scanRecords(file, named, signal)); }
    }
    if (fields.shell) fields.output = shellOutput(fields.native) ?? shellOutput(fields.output) ?? fields.output;
    const result = {};
    for (const k of ['input', 'output']) if (fields[k] !== undefined) result[k] = displayText(fields[k]);
    if (Object.keys(fields).length) result.presentation = presentation(fields, tool);
    return result;
  } catch { return {}; }
}

module.exports = { callRequest, readCall, readRecords, scanRecords, subagentRecord, claudeSubagentFolders, commandText, shellOutput, isLocal };
