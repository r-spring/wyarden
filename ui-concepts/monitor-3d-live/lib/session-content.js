'use strict';

const { readRecords, commandText, shellOutput } = require('./call-details.js');
const { displayText, textBlocks, shellTools, toolKey } = require('./inspection.js');
const { safeId, safeName } = require('./contract.js');

function messageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(block => ['text', 'input_text', 'output_text'].includes(block?.type) && typeof block.text === 'string')
    .map(block => block.text).join('\n');
}

/** The user-visible conversation and tool traffic in the selected provider's local record. */
async function readSession(file, { agent, session }) {
  const window = await readRecords(file);
  if (!window) return null;
  const messages = [], tools = new Map(), commands = new Map(), seen = new Set();
  const addMessage = (role, value, key, chunk = false) => {
    if (typeof value !== 'string' || !value.trim() || (key && seen.has(key) && !chunk)) return;
    if (key && !chunk) seen.add(key);
    const last = messages[messages.length - 1];
    if (chunk && last?.chunk && last.role === role && last.key === key) last.value += value;
    else if (last?.value !== value || last?.role !== role) messages.push({ role, value, key, chunk });
  };
  const addTool = (id, tool, title) => {
    const call = safeId(id);
    if (call && typeof tool === 'string' && tool) tools.set(call, { call, tool: safeName(tool), title: displayText(title) || '' });
  };
  const addCommand = (id, command, output) => {
    if (typeof id !== 'string' || !id) return;
    const entry = commands.get(id) || {};
    if (command !== undefined) entry.command = command;
    if (output != null) entry.output = output;
    commands.set(id, entry);
  };

  for (const row of window.records) {
    if (agent === 'claude') {
      if ((row.sessionId ?? row.session_id) !== session || row.isSidechain === true || !['assistant', 'user'].includes(row.type)) continue;
      if (!row.isMeta && !row.isVisibleInTranscriptOnly) addMessage(row.type, messageText(row.message?.content), row.uuid);
      for (const block of Array.isArray(row.message?.content) ? row.message.content : []) {
        if (row.type === 'assistant' && block?.type === 'tool_use') {
          const args = block.input;
          addTool(block.id, block.name, args?.file_path ?? args?.query ?? args?.url ?? args?.description);
          if (shellTools.has(toolKey(block.name))) addCommand(block.id, commandText(args?.command));
        } else if (row.type === 'user' && block?.type === 'tool_result' && commands.has(block.tool_use_id)) {
          const one = row.message.content.filter(item => item?.type === 'tool_result').length === 1;
          addCommand(block.tool_use_id, undefined, (one ? shellOutput(row.toolUseResult) : undefined) ?? block.content);
        }
      }
    } else if (agent === 'codex') {
      const event = row.payload, item = event?.item;
      if (row.type === 'response_item' && event?.type === 'message' && ['assistant', 'user'].includes(event.role)) {
        const content = messageText(event.content);
        if (!/^\s*(?:<environment_context>|# AGENTS\.md instructions)/i.test(content)) addMessage(event.role, content, event.id);
      } else if (row.type === 'event_msg' && event?.thread_id === session && ['item_started', 'item_completed'].includes(event.type)) {
        if (item?.type === 'CommandExecution') addCommand(item.id, commandText(item.command),
          event.type === 'item_completed' ? item.aggregated_output ?? shellOutput(item) : undefined);
        if (item?.type === 'WebSearch') addTool(item.id, 'WebSearch', item.query);
        if (item?.type === 'FileChange') addTool(item.id, 'FileChange', item.changes?.[0]?.path);
        if (item?.type === 'McpToolCall') addTool(item.id, item.tool, item.arguments?.url ?? item.arguments?.path);
      }
    } else if (agent === 'grok') {
      if (row.method !== 'session/update' || row.params?.sessionId !== session) continue;
      const u = row.params.update;
      if (u?.sessionUpdate === 'user_message_chunk' || u?.sessionUpdate === 'agent_message_chunk') {
        addMessage(u.sessionUpdate.startsWith('user') ? 'user' : 'assistant', u.content?.text, row.params._meta?.promptId, true);
      } else if (u?.sessionUpdate === 'tool_call' || u?.sessionUpdate === 'tool_call_update') {
        if (messages.length) messages[messages.length - 1].chunk = false;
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
          else addTool(id, tool?.name, tool?.args?.Path ?? tool?.args?.TargetFile ?? tool?.args?.query ?? tool?.args?.Url);
        });
      } else if (row.type === 'GENERIC' && row.source === 'MODEL' && commands.has('step-' + row.step_index)) {
        addCommand('step-' + row.step_index, undefined, row.content ?? row.error);
      }
    }
  }

  return {
    whole: window.whole,
    messages: messages.reverse().map(message => ({ role: message.role, text: displayText(message.value) })),
    commands: [...commands.values()].reverse().map(entry => ({ command: displayText(entry.command), output: displayText(textBlocks(entry.output)) })),
    tools: [...tools.values()].reverse()
  };
}

module.exports = { readSession };
