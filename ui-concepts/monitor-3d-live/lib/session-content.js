// @ts-check
'use strict';

const { readRecords, scanRecords, commandText, shellOutput } = require('./call-details.js');
const { displayText, fileChanges, textBlocks, shellTools, toolKey } = require('./inspection.js');
const { claudeSessionRow } = require('./thinking-formats.js');
const { safeId, safeName } = require('./contract.js');
/* One read is one window of the record (lib/call-details.js readRecords), so its bytes bound what it gives; this only stops a
   window of very many small entries from making one message to the page very large. */
const MAX_ENTRIES = 1000;
const MAX_TEXT = 16000;
const clip = value => typeof value === 'string' && value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) + '\n[truncated]' : value;
/** A record's own time in ms: Claude Code's and Codex's `timestamp`, Grok Build's agentTimestampMs, Antigravity's created_at. */
function timeOf(row) {
  const value = row?.timestamp ?? row?.params?._meta?.agentTimestampMs ?? row?.created_at;
  const t = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(t) && Math.abs(t) <= 8.64e15 ? t : undefined;
}

function messageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(block => ['text', 'input_text', 'output_text'].includes(block?.type) && typeof block.text === 'string')
    .map(block => block.text).join('\n');
}

/** Gemini CLI's message content: a text, a part {text}, or a list of parts. A part the model marked as thought is left out. */
function geminiText(content) {
  if (typeof content === 'string') return content;
  const parts = Array.isArray(content) ? content : content && typeof content === 'object' ? [content] : [];
  return parts.filter(part => typeof part?.text === 'string' && part.thought !== true).map(part => part.text).join('');
}

/**
 * The user-visible conversation and tool traffic in the selected provider's local record.
 * A subagent's record is read whole. A session's is read one window at a time: the last 4 MiB, or with `end` the
 * 4 MiB before that place, or with `from` what follows that place (lib/call-details.js readRecords). The answer's
 * `start` is where its window began, which is the `end` of the window before it, and `more` says there is one.
 */
const SUBAGENT_FILTERS = Object.freeze(Object.assign(Object.create(null), {
  claude: line => /"(?:assistant|user)"/.test(line),
  codex: line => /"(?:response_item|event_msg)"/.test(line),
  grok: line => /"session\/update"/.test(line),
  antigravity: line => /"(?:USER_INPUT|PLANNER_RESPONSE|GENERIC)"/.test(line),
  gemini: line => /"(?:user|gemini|\$set)"/.test(line)
}));

async function readSession(file, { agent, session, sub, inline, from, end }, signal) {
  const match = SUBAGENT_FILTERS[agent] || (() => true);
  const window = sub ? { whole: true, records: scanRecords(file, match, signal) }
    : await readRecords(file, undefined, { from, end });
  if (!window) return null;
  const messages = [], tools = new Map(), commands = new Map(), seen = new Set();
  let whole = window.whole;
  const recent = (map, key, value) => {
    map.set(key, value);
    if (map.size > MAX_ENTRIES) { map.delete(map.keys().next().value); whole = false; }
  };
  let at;              // the time of the record being read
  let closing = false; // reading the lines after the window: they only finish what the window started
  const addMessage = (role, value, key, chunk = false) => {
    const last = messages[messages.length - 1];
    const append = chunk && last?.chunk && last.role === role && last.key === key;
    if (closing || typeof value !== 'string' || !value || (!append && !value.trim()) || (key && seen.has(key) && !chunk)) return;
    if (typeof key === 'string' && key.length > 256) key = '';
    if (key && !chunk) {
      seen.add(key);
      if (seen.size > MAX_ENTRIES) seen.delete(seen.values().next().value);
    }
    value = clip(displayText(value));
    if (append) {
      last.value = value === null || last.value === null ? null : clip(displayText(last.value + value));
    }
    // Keep distinct subagent records even when a reply repeats the previous wording.
    else if (sub || last?.value !== value || last?.role !== role) messages.push({ role, value, key, chunk, at });
    if (messages.length > MAX_ENTRIES) { messages.shift(); whole = false; }
  };
  const addTool = (id, tool, title, finished) => {
    const call = safeId(id);
    if (closing && !tools.has(call)) return;
    const started = tools.get(call)?.at ?? at;
    if (call && typeof tool === 'string' && tool) recent(tools, call, {
      call, tool: safeName(tool), title: clip(displayText(title)) || '', ...(started !== undefined && { at: started }), ...(sub && finished && { finished: true })
    });
  };
  const finishTool = id => {
    const tool = sub && tools.get(safeId(id));
    if (tool) tool.finished = true;
  };
  const addCommand = (id, command, output) => {
    if (typeof id !== 'string' || !id || id.length > 256 || (closing && !commands.has(id))) return;
    const entry = commands.get(id) || { call: safeId(id) };
    if (entry.at === undefined && at !== undefined) entry.at = at;
    if (command !== undefined) entry.command = clip(displayText(command));
    if (output != null) {
      entry.output = clip(displayText(textBlocks(output)));
      if (at !== undefined) entry.end = at;
    }
    recent(commands, id, entry);
  };

  async function* rows() {
    yield* window.records;
    closing = true;
    yield* window.after || [];
  }
  for await (const row of rows()) {
    at = timeOf(row);
    if (agent === 'claude') {
      if (!['assistant', 'user'].includes(row.type) || !claudeSessionRow(row, { session, sub, inline })) continue;
      if (!row.isMeta && !row.isVisibleInTranscriptOnly) addMessage(row.type, messageText(row.message?.content), row.uuid);
      for (const block of Array.isArray(row.message?.content) ? row.message.content : []) {
        if (row.type === 'assistant' && block?.type === 'tool_use') {
          const args = block.input;
          // What the call was about, under whichever name its tool gives it: a search's pattern, a notebook, a skill.
          addTool(block.id, block.name, args?.file_path ?? args?.notebook_path ?? args?.query ?? args?.url ?? args?.description ??
            args?.pattern ?? args?.path ?? args?.skill);
          if (shellTools.has(toolKey(block.name))) addCommand(block.id, commandText(args?.command));
        } else if (row.type === 'user' && block?.type === 'tool_result') {
          finishTool(block.tool_use_id);
          if (commands.has(block.tool_use_id)) {
            const one = row.message.content.filter(item => item?.type === 'tool_result').length === 1;
            addCommand(block.tool_use_id, undefined, (one ? shellOutput(row.toolUseResult) : undefined) ?? block.content);
          }
        }
      }
    } else if (agent === 'codex') {
      const event = row.payload, item = event?.item;
      if (event?.thread_id && event.thread_id !== session) continue;
      if (row.type === 'response_item' && event?.type === 'message' && ['assistant', 'user'].includes(event.role)) {
        const context = /^\s*(?:<environment_context>|# AGENTS\.md instructions)/i;
        const content = messageText(Array.isArray(event.content) ? event.content.filter(block => !context.test(block?.text)) : event.content);
        if (!context.test(content)) addMessage(event.role, content, event.id);
      } else if (sub && row.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(event?.type)) {
        // The modern exec wrapper emits its individual commands as CommandExecution items.
        if (event.name !== 'exec') addTool(event.call_id, event.name);
      } else if (sub && row.type === 'response_item' && ['function_call_output', 'custom_tool_call_output'].includes(event?.type)) {
        finishTool(event.call_id);
      } else if (row.type === 'event_msg' && event?.thread_id === session && ['item_started', 'item_completed'].includes(event.type)) {
        const completed = event.type === 'item_completed';
        if (item?.type === 'CommandExecution') {
          addCommand(item.id, commandText(item.command), completed ? item.aggregated_output ?? shellOutput(item) : undefined);
          if (sub) addTool(item.id, 'CommandExecution', undefined, completed);
        }
        if (item?.type === 'WebSearch') addTool(item.id, 'WebSearch', item.query, completed);
        // Later records (0.172): a web search is an Extension item, an image looked at is an ImageView, and a file
        // change's `changes` is a table from each path to its change.
        if (item?.type === 'Extension' && /^web\./.test(item.kind)) addTool(item.id, 'WebSearch', item.query ?? item.action?.query, completed);
        if (item?.type === 'ImageView') addTool(item.id, 'ImageView', item.path, completed);
        if (item?.type === 'FileChange') addTool(item.id, 'FileChange', fileChanges(item.changes)[0]?.[0], completed);
        if (item?.type === 'McpToolCall') addTool(item.id, item.tool, item.arguments?.url ?? item.arguments?.path, completed);
      }
    } else if (agent === 'grok') {
      if (row.method !== 'session/update' || row.params?.sessionId !== session) continue;
      const u = row.params.update;
      if (u?.sessionUpdate === 'user_message_chunk' || u?.sessionUpdate === 'agent_message_chunk') {
        addMessage(u.sessionUpdate.startsWith('user') ? 'user' : 'assistant', u.content?.text, row.params._meta?.promptId, true);
      } else if (u?.sessionUpdate === 'tool_call' || u?.sessionUpdate === 'tool_call_update') {
        if (messages.length) messages[messages.length - 1].chunk = false;
        // The call under its tool's own name (an MCP call is wrapped, and names its tool inside) and the title Grok gave it.
        // The name comes with the call's first lines only; a later line must not take the title away.
        const named = u._meta?.['x.ai/tool']?.name, inner = u.rawInput?.tool_name;
        const name = named === 'use_tool' && typeof inner === 'string' ? inner : named;
        const had = tools.get(safeId(u.toolCallId));
        if (typeof name === 'string' && (!had || (!had.title && u.title))) addTool(u.toolCallId, name, u.title ?? had?.title);
        if (u.kind === 'execute' || commands.has(u.toolCallId)) {
          addCommand(u.toolCallId, commandText(u.rawInput?.command), shellOutput(u.rawOutput) ?? u.rawOutput);
        }
      }
    } else if (agent === 'antigravity') {
      if (row.type === 'USER_INPUT') addMessage('user', row.content, row.step_index);
      if (row.type === 'PLANNER_RESPONSE') {
        addMessage('assistant', row.content, row.step_index);
        if (!Number.isSafeInteger(row.step_index) || !Array.isArray(row.tool_calls)) continue;
        row.tool_calls.forEach((tool, index) => {
          const id = 'step-' + (row.step_index + 1 + index);
          if (tool?.name === 'run_command') addCommand(id, commandText(tool.args?.CommandLine));
          else {
            const a = tool?.args;
            addTool(id, tool?.name, a?.Path ?? a?.TargetFile ?? a?.AbsolutePath ?? a?.DirectoryPath ?? a?.SearchPath ?? a?.SearchDirectory ??
              a?.query ?? a?.Query ?? a?.Url ?? a?.toolSummary);
          }
        });
      } else if (row.type === 'GENERIC' && row.source === 'MODEL' && commands.has('step-' + row.step_index)) {
        addCommand('step-' + row.step_index, undefined, row.content ?? row.error);
      }
    } else if (agent === 'gemini') {
      // Gemini CLI 0.62.0 (lib/thinking-formats.js): a message is appended again whole, with the same id, each time it
      // changes, and {$set: {messages}} writes every message again. A message already shown takes its newest text.
      for (const m of Array.isArray(row.$set?.messages) ? row.$set.messages : [row]) {
        if (m?.type !== 'user' && m?.type !== 'gemini') continue;
        at = timeOf(m);
        const role = m.type === 'user' ? 'user' : 'assistant', key = typeof m.id === 'string' ? 'g:' + m.id : undefined;
        const text = geminiText(m.type === 'user' && m.displayContent !== undefined ? m.displayContent : m.content);
        const had = key && !closing ? messages.findLast(message => message.key === key) : undefined;
        if (had) { if (text.trim()) had.value = clip(displayText(text)); }
        else addMessage(role, text, key);
        for (const tc of m.type === 'gemini' && Array.isArray(m.toolCalls) ? m.toolCalls : []) {
          const args = tc?.args, done = tc?.status === 'success' || tc?.status === 'error';
          if (tc?.name === 'run_shell_command') addCommand(tc.id, commandText(args?.command), done ? tc.resultDisplay ?? '' : undefined);
          else addTool(tc?.id, tc?.name, args?.file_path ?? args?.dir_path ?? args?.pattern ?? args?.query ?? args?.url ?? args?.prompt, done);
        }
      }
    }
  }

  return {
    whole,
    // A session's window: where it began, whether the record holds an earlier one, and whether a held window was let go.
    ...(Number.isSafeInteger(window.start) && { start: window.start, more: window.start > 0, ...(window.reset && { reset: true }) }),
    messages: messages.reverse().map(message => ({ role: message.role, text: message.value, at: message.at })),
    commands: [...commands.values()].reverse().map(entry => ({ command: entry.command, output: entry.output, at: entry.at, end: entry.end, call: entry.call })),
    tools: [...tools.values()].reverse()
  };
}

module.exports = { readSession };
