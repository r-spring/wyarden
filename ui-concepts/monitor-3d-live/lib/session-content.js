// @ts-check
'use strict';
const { readRecords, scanRecords, commandText, shellOutput } = require('./call-details.js');
const { displayText, fileChanges, textBlocks, shellTools, toolKey } = require('./inspection.js');
const { claudeSessionRow } = require('./thinking-formats.js');
const { safeId, safeName } = require('./contract.js');

const MAX_ENTRIES = 1000, MAX_TEXT = 16000;
const clip = v => (typeof v === 'string' && v.length > MAX_TEXT ? v.slice(0, MAX_TEXT) + '\n[truncated]' : v);
const timeOf = row => {
  const v = row?.timestamp ?? row?.params?._meta?.agentTimestampMs ?? row?.created_at;
  const t = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) && Math.abs(t) <= 8.64e15 ? t : undefined;
};
const messageText = c => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter(b => ['text', 'input_text', 'output_text'].includes(b?.type) && typeof b.text === 'string').map(b => b.text).join('\n') : '');
const geminiText = c => (typeof c === 'string' ? c : (Array.isArray(c) ? c : c && typeof c === 'object' ? [c] : []).filter(p => typeof p?.text === 'string' && p.thought !== true).map(p => p.text).join(''));
const SUBAGENT_FILTERS = Object.freeze(Object.assign(Object.create(null), {
  claude: l => /"(?:assistant|user)"/.test(l), codex: l => /"(?:response_item|event_msg)"/.test(l),
  grok: l => /"session\/update"/.test(l), antigravity: l => /"(?:USER_INPUT|PLANNER_RESPONSE|GENERIC)"/.test(l),
  gemini: l => /"(?:user|gemini|\$set)"/.test(l)
}));

async function readSession(file, { agent, session, sub, inline, from, end }, signal) {
  const win = sub ? { whole: true, records: scanRecords(file, SUBAGENT_FILTERS[agent] || (() => true), signal) } : await readRecords(file, undefined, { from, end });
  if (!win) return null;
  const messages = [], tools = new Map(), commands = new Map(), seen = new Set();
  let whole = win.whole, at, closing = false;
  const recent = (map, k, v) => { map.set(k, v); if (map.size > MAX_ENTRIES) { map.delete(map.keys().next().value); whole = false; } };
  const addMessage = (role, value, key, chunk = false) => {
    if (typeof key === 'string' && key.length > 256) key = '';
    const last = messages[messages.length - 1], append = chunk && last?.chunk && last.role === role && last.key === key;
    if (closing || typeof value !== 'string' || !value || (!append && !value.trim()) || (key && seen.has(key) && !chunk)) return;
    if (key && !chunk) { seen.add(key); if (seen.size > MAX_ENTRIES) seen.delete(seen.values().next().value); }
    value = clip(displayText(value));
    if (append) last.value = value === null || last.value === null ? null : clip(displayText(last.value + value));
    else if (sub || last?.value !== value || last?.role !== role) messages.push({ role, value, key, chunk, at });
    if (messages.length > MAX_ENTRIES) { messages.shift(); whole = false; }
  };
  const addTool = (id, tool, title, finished) => {
    const call = safeId(id);
    if ((closing && !tools.has(call)) || !call || typeof tool !== 'string' || !tool) return;
    const started = tools.get(call)?.at ?? at;
    recent(tools, call, { call, tool: safeName(tool), title: clip(displayText(title)) || '', ...(started !== undefined && { at: started }), ...(sub && finished && { finished: true }) });
  };
  const finishTool = id => { const t = sub && tools.get(safeId(id)); if (t) t.finished = true; };
  const addCommand = (id, command, output) => {
    if (typeof id !== 'string' || !id || id.length > 256 || (closing && !commands.has(id))) return;
    const e = commands.get(id) || { call: safeId(id) };
    if (e.at === undefined && at !== undefined) e.at = at;
    if (command !== undefined) e.command = clip(displayText(command));
    if (output != null) { e.output = clip(displayText(textBlocks(output))); if (at !== undefined) e.end = at; }
    recent(commands, id, e);
  };

  async function* rows() { yield* win.records; closing = true; yield* win.after || []; }
  for await (const row of rows()) {
    at = timeOf(row);
    if (agent === 'claude') {
      if (!['assistant', 'user'].includes(row.type) || !claudeSessionRow(row, { session, sub, inline })) continue;
      if (!row.isMeta && !row.isVisibleInTranscriptOnly) addMessage(row.type, messageText(row.message?.content), row.uuid);
      for (const b of Array.isArray(row.message?.content) ? row.message.content : []) {
        if (row.type === 'assistant' && b?.type === 'tool_use') {
          const a = b.input;
          addTool(b.id, b.name, a?.file_path ?? a?.notebook_path ?? a?.query ?? a?.url ?? a?.description ?? a?.pattern ?? a?.path ?? a?.skill);
          if (shellTools.has(toolKey(b.name))) addCommand(b.id, commandText(a?.command));
        } else if (row.type === 'user' && b?.type === 'tool_result') {
          finishTool(b.tool_use_id);
          if (commands.has(b.tool_use_id)) {
            const one = row.message.content.filter(x => x?.type === 'tool_result').length === 1;
            addCommand(b.tool_use_id, undefined, (one ? shellOutput(row.toolUseResult) : undefined) ?? b.content);
          }
        }
      }
    } else if (agent === 'codex') {
      const ev = row.payload, item = ev?.item;
      if (ev?.thread_id && ev.thread_id !== session) continue;
      if (row.type === 'response_item' && ev?.type === 'message' && ['assistant', 'user'].includes(ev.role)) {
        const ctx = /^\s*(?:<environment_context>|# AGENTS\.md instructions)/i;
        const content = messageText(Array.isArray(ev.content) ? ev.content.filter(b => !ctx.test(b?.text)) : ev.content);
        if (!ctx.test(content)) addMessage(ev.role, content, ev.id);
      } else if (sub && row.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(ev?.type)) {
        if (ev.name !== 'exec') addTool(ev.call_id, ev.name);
      } else if (sub && row.type === 'response_item' && ['function_call_output', 'custom_tool_call_output'].includes(ev?.type)) {
        finishTool(ev.call_id);
      } else if (row.type === 'event_msg' && ev?.thread_id === session && ['item_started', 'item_completed'].includes(ev.type)) {
        const done = ev.type === 'item_completed';
        if (item?.type === 'CommandExecution') { addCommand(item.id, commandText(item.command), done ? item.aggregated_output ?? shellOutput(item) : undefined); if (sub) addTool(item.id, 'CommandExecution', undefined, done); }
        else if (item?.type === 'WebSearch') addTool(item.id, 'WebSearch', item.query, done);
        else if (item?.type === 'Extension' && /^web\./.test(item.kind)) addTool(item.id, 'WebSearch', item.query ?? item.action?.query, done);
        else if (item?.type === 'ImageView') addTool(item.id, 'ImageView', item.path, done);
        else if (item?.type === 'FileChange') addTool(item.id, 'FileChange', fileChanges(item.changes)[0]?.[0], done);
        else if (item?.type === 'McpToolCall') addTool(item.id, item.tool, item.arguments?.url ?? item.arguments?.path, done);
      }
    } else if (agent === 'grok') {
      if (row.method !== 'session/update' || row.params?.sessionId !== session) continue;
      const u = row.params.update;
      if (u?.sessionUpdate === 'user_message_chunk' || u?.sessionUpdate === 'agent_message_chunk') {
        addMessage(u.sessionUpdate.startsWith('user') ? 'user' : 'assistant', u.content?.text, row.params._meta?.promptId, true);
      } else if (u?.sessionUpdate === 'tool_call' || u?.sessionUpdate === 'tool_call_update') {
        if (messages.length) messages[messages.length - 1].chunk = false;
        const named = u._meta?.['x.ai/tool']?.name, inner = u.rawInput?.tool_name, name = named === 'use_tool' && typeof inner === 'string' ? inner : named;
        const had = tools.get(safeId(u.toolCallId)), done = u.status === 'completed' || u.status === 'failed';
        if (typeof name === 'string' && (!had || (!had.title && u.title))) addTool(u.toolCallId, name, u.title ?? had?.title, done);
        else if (done) finishTool(u.toolCallId);
        if (u.kind === 'execute' || commands.has(u.toolCallId)) addCommand(u.toolCallId, commandText(u.rawInput?.command), shellOutput(u.rawOutput) ?? u.rawOutput);
      }
    } else if (agent === 'antigravity') {
      if (row.type === 'USER_INPUT') addMessage('user', row.content, row.step_index);
      else if (row.type === 'PLANNER_RESPONSE') {
        addMessage('assistant', row.content, row.step_index);
        if (Number.isSafeInteger(row.step_index) && Array.isArray(row.tool_calls)) {
          row.tool_calls.forEach((tool, i) => {
            const id = 'step-' + (row.step_index + 1 + i), a = tool?.args;
            if (tool?.name === 'run_command') addCommand(id, commandText(a?.CommandLine));
            else addTool(id, tool?.name, a?.Path ?? a?.TargetFile ?? a?.AbsolutePath ?? a?.DirectoryPath ?? a?.SearchPath ?? a?.SearchDirectory ?? a?.query ?? a?.Query ?? a?.Url ?? a?.toolSummary);
          });
        }
      } else if (row.type === 'GENERIC' && row.source === 'MODEL') {
        const stepId = 'step-' + row.step_index;
        finishTool(stepId);
        if (commands.has(stepId)) addCommand(stepId, undefined, row.content ?? row.error);
      }
    } else if (agent === 'gemini') {
      for (const m of Array.isArray(row.$set?.messages) ? row.$set.messages : [row]) {
        if (m?.type !== 'user' && m?.type !== 'gemini') continue;
        at = timeOf(m);
        const role = m.type === 'user' ? 'user' : 'assistant', key = typeof m.id === 'string' ? 'g:' + m.id : undefined;
        const text = geminiText(m.type === 'user' && m.displayContent !== undefined ? m.displayContent : m.content);
        const had = key && !closing ? messages.findLast(x => x.key === key) : undefined;
        if (had) { if (text.trim()) had.value = clip(displayText(text)); } else addMessage(role, text, key);
        for (const tc of m.type === 'gemini' && Array.isArray(m.toolCalls) ? m.toolCalls : []) {
          const a = tc?.args, done = tc?.status === 'success' || tc?.status === 'error';
          if (tc?.name === 'run_shell_command') addCommand(tc.id, commandText(a?.command), done ? tc.resultDisplay ?? '' : undefined);
          else addTool(tc?.id, tc?.name, a?.file_path ?? a?.dir_path ?? a?.pattern ?? a?.query ?? a?.url ?? a?.prompt, done);
        }
      }
    }
  }
  return {
    whole,
    ...(Number.isSafeInteger(win.start) && { start: win.start, more: win.start > 0, ...(win.reset && { reset: true }) }),
    messages: messages.reverse().map(m => ({ role: m.role, text: m.value, at: m.at })),
    commands: [...commands.values()].reverse().map(e => ({ command: e.command, output: e.output, at: e.at, end: e.end, call: e.call })),
    tools: [...tools.values()].reverse()
  };
}

module.exports = { readSession };
