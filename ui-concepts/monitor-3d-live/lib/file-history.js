// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const C = require('./contract.js');
const { isLocal, scanRecords, claudeSubagentFolders, commandText } = require('./call-details.js');
const { displayText, fileDiff, replacements, textBlocks, toolKey } = require('./inspection.js');
const { shellPaths, commandLine } = require('./shell-paths.js');

const timestamp = value => {
  const ms = typeof value === 'string' ? Date.parse(value) : value;
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? ms : null;
};

function changedText(before, after) {
  const lines = (text, prefix) => typeof text === 'string' && text ? prefix + text.replace(/\n(?!$)/g, '\n' + prefix) : '';
  const removed = lines(before, '-'), added = lines(after, '+');
  return (removed && added && !removed.endsWith('\n') ? removed + '\n' : removed) + added;
}

function replacementDiff(input) {
  return replacements(input).map(({ before, after }) => changedText(before, after)).join('\n');
}

function fileMatch({ root, realRoot, file, cwd, outside }) {
  const flavour = C.flavour(file);
  const fold = value => flavour === path.win32 || process.platform === 'darwin' ? value?.toLowerCase() : value;
  const usable = value => typeof value === 'string' && !!value && value.length <= C.MAX_PATH && !value.endsWith(' [truncated]');
  const from = at => (C.isAbsolute(at) && C.flavour(at) === flavour ? at : C.isAbsolute(cwd) ? cwd : root);
  if (outside === true) {
    // A file outside the session's folder is the one the record names by the same whole path.
    const whole = fold(C.lexical(file));
    return (value, at) => {
      if (!usable(value)) return false;
      const base = from(at), named = C.isAbsolute(value) ? value : C.isAbsolute(base) ? flavour.join(base, value) : '';
      return C.isAbsolute(named) && C.flavour(named) === flavour && fold(C.lexical(named)) === whole;
    };
  }
  const relative = C.relativeIn(root, file);
  if (!relative || relative === '.') return () => false;
  return (value, at) => {
    if (!usable(value)) return false;
    const named = C.isAbsolute(value) ? value : flavour.join(from(at), value);
    return fold(C.relativeIn(root, named) ?? C.relativeIn(realRoot || root, named)) === fold(relative);
  };
}

/**
 * A shell command that changes the file, as an entry of its history, or null. What a command did to a file is not in
 * the record, so the command's own text stands where the diff would. This is a reading of that text
 * (lib/shell-paths.js): the command must name the file, and write to or remove what it names. `cwd` is the folder
 * the command ran in, `shell` its kind when the record says.
 */
function commandEdit(state, command, cwd, shell) {
  const shown = commandText(command), line = Array.isArray(command) ? commandLine(command, shell) : command;
  if (typeof shown !== 'string' || typeof line !== 'string' || !state.mentions(line) || state.commands.left-- <= 0) return null;
  const from = C.isAbsolute(cwd) ? cwd : C.isAbsolute(state.cwd) ? state.cwd : state.root;
  const changes = shellPaths(line, { cwd: from, root: state.root, shell })
    .some(hit => hit.kind === 'file' && hit.op === 'write' && state.matches(hit.path, from));
  return changes ? [{ label: 'Changed by a command', diff: shown }] : null;
}

const claudeTools = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const claudeShells = new Map([['bash', 'posix'], ['powershell', 'powershell']]);
function claudeEdits(row, state) {
  if ((row.sessionId ?? row.session_id) !== state.session || !Array.isArray(row.message?.content)) return;
  const blocks = row.message.content;
  if (row.type === 'assistant') {
    for (const block of blocks) {
      const input = block?.input;
      if (block?.type !== 'tool_use' || typeof block.id !== 'string') continue;
      if (claudeTools.has(block.name) && state.matches(input?.file_path ?? input?.notebook_path, row.cwd)) {
        state.pending.set(block.id, { input, name: block.name, at: row.timestamp });
      } else if (claudeShells.has(toolKey(block.name))) {
        const command = commandEdit(state, input?.command, row.cwd, claudeShells.get(toolKey(block.name)));
        if (command) state.pending.set(block.id, { command, at: row.timestamp });
      }
    }
  } else if (row.type === 'user') {
    const results = blocks.filter(block => block?.type === 'tool_result');
    const native = results.length === 1 ? row.toolUseResult : undefined;
    for (const block of results) {
      const id = block.tool_use_id, started = state.pending.get(id);
      state.pending.delete(id);
      if (block.is_error === true || typeof id !== 'string') continue;
      if (started?.command) { state.keep(id, started.command, row.timestamp ?? started.at); continue; }
      if (native?.filePath && !state.matches(native.filePath, row.cwd)) continue;
      if (!started && !(state.matches(native?.filePath, row.cwd) && Array.isArray(native?.structuredPatch))) continue;
      const input = started?.input;
      const content = native?.content ?? input?.content ?? input?.new_source;
      const label = native?.type === 'create' ? 'Created' : started?.name === 'Write' ? 'Written' : 'Edited';
      const diff = fileDiff(native?.structuredPatch) || replacementDiff(input) ||
        changedText(typeof content === 'string' ? native?.originalFile : undefined, content);
      state.keep(id, [{ label, diff }], row.timestamp ?? started?.at);
    }
  }
}

function codexChanges(changes, state) {
  if (!changes || typeof changes !== 'object') return [];
  const entries = Array.isArray(changes) ? changes.map(change => [change?.path, change]) : Object.entries(changes);
  return entries.flatMap(([file, change]) => {
    const move = change?.move_path ?? change?.movePath;
    if (!change || !(state.matches(file, state.cwd) || state.matches(move, state.cwd))) return [];
    const kind = change.type ?? change.kind?.type ?? change.kind;
    const label = move ? 'Renamed' : kind === 'add' ? 'Created' : kind === 'delete' ? 'Deleted' : 'Edited';
    const diff = change.unified_diff ?? change.diff ?? (kind === 'delete' ? changedText(change.content) : changedText(undefined, change.content));
    return [{ label, diff }];
  });
}

function codexPatch(input, state) {
  if (typeof input !== 'string' || !input.startsWith('*** Begin Patch')) return [];
  const edits = [];
  /** @type {{ file: string, label: string, lines: string[], move?: string } | undefined} */
  let entry;
  const finish = () => {
    if (entry && (state.matches(entry.file, state.cwd) || state.matches(entry.move, state.cwd))) {
      edits.push({ label: entry.move ? 'Renamed' : entry.label, diff: entry.lines.join('\n') });
    }
  };
  for (const line of input.split('\n').slice(1)) {
    const header = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+?)\r?$/.exec(line);
    if (header?.[1] === 'Move to' && entry) entry.move = header[2];
    else if (header) {
      finish();
      entry = { file: header[2], label: { 'Add File': 'Created', 'Update File': 'Edited', 'Delete File': 'Deleted' }[header[1]], lines: [] };
    } else if (line === '*** End Patch' || line === '*** End Patch\r') {
      finish();
      return edits;
    } else if (entry) entry.lines.push(line);
  }
  return [];
}

function codexEdits(row, state) {
  const event = row.payload, item = event?.item;
  if (!event || (event.thread_id && event.thread_id !== state.session)) return;
  if (row.type === 'session_meta' || row.type === 'turn_context') {
    const session = event.id ?? event.session_id;
    if (row.type === 'session_meta' && session && session !== state.session) throw new Error('Unexpected session record');
    if (C.isAbsolute(event.cwd)) state.cwd = event.cwd;
  } else if (row.type === 'event_msg') {
    if (event.type === 'item_completed' && item?.type === 'FileChange' &&
        (item.status === undefined || item.status === 'completed')) {
      state.keep(item.id, codexChanges(item.changes, state), row.timestamp, true);
    } else if (event.type === 'item_completed' && item?.type === 'CommandExecution' &&
        (item.status === undefined || item.status === 'completed')) {
      state.keep(item.id, commandEdit(state, item.command, item.cwd), row.timestamp);
    } else if (event.type === 'patch_apply_begin') {
      const edits = codexChanges(event.changes, state);
      if (edits.length) state.pending.set(event.call_id, edits);
    } else if (event.type === 'patch_apply_end') {
      const patch = state.pending.get(event.call_id);
      state.pending.delete(event.call_id);
      if (event.success === true) {
        const applied = codexChanges(event.changes, state);
        state.keep(event.call_id, applied.length ? applied : patch, row.timestamp, applied.length > 0);
      }
    }
  } else if (row.type === 'response_item') {
    if (event.type === 'custom_tool_call' && event.name === 'apply_patch' && typeof event.call_id === 'string') {
      const edits = codexPatch(event.input, state);
      if (edits.length) state.pending.set(event.call_id, edits);
    } else if (event.type === 'custom_tool_call_output' && state.pending.has(event.call_id)) {
      const edits = state.pending.get(event.call_id);
      state.pending.delete(event.call_id);
      const output = textBlocks(event.output);
      if (typeof output === 'string' && /^Success\. Updated the following files:/m.test(output)) {
        state.keep(event.call_id, edits, row.timestamp);
      }
    }
  }
}

function grokEdits(row, state) {
  const update = row.params?.update;
  if (row.method !== 'session/update' || row.params?.sessionId !== state.session ||
      !['tool_call', 'tool_call_update'].includes(update?.sessionUpdate) || typeof update.toolCallId !== 'string') return;
  const id = update.toolCallId, input = update.rawInput;
  let edits = [];
  if (Array.isArray(update.content)) edits = update.content.filter(block => block?.type === 'diff' && state.matches(block.path)).map(block => ({
    label: block.newText === null ? 'Deleted' : block.oldText === null ? 'Created' : 'Edited',
    diff: changedText(block.oldText, block.newText)
  }));
  if (!edits.length && update.kind === 'edit' && state.matches(input?.file_path)) {
    edits.push({ label: typeof input.content === 'string' ? 'Written' : 'Edited',
      diff: replacementDiff(input) || changedText(undefined, input.content) });
  }
  if (!edits.length && update.kind === 'execute' && !state.pending.has(id)) edits = commandEdit(state, input?.command) || [];
  const at = row.timestamp ?? row.params?._meta?.agentTimestampMs;
  if (update.status === 'completed') state.keep(id, edits.length ? edits : state.pending.get(id), at, edits.length > 0);
  if (update.status === 'completed' || update.status === 'failed') state.pending.delete(id);
  else if (edits.length) state.pending.set(id, edits);
}

/* The CLI (agy 1.5) edits with edit_file and writes with write_file; the other names are the IDE's. */
const antigravityTools = new Set(['write_file', 'edit_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content']);
function antigravityEdits(row, state) {
  if (row.type === 'PLANNER_RESPONSE' && Number.isSafeInteger(row.step_index) && Array.isArray(row.tool_calls)) {
    row.tool_calls.forEach((tool, index) => {
      const input = tool?.args;
      if (antigravityTools.has(tool?.name) && state.matches(input?.TargetFile ?? input?.Path)) {
        state.pending.set(row.step_index + index + 1, [{ label: tool.name.startsWith('write_') ? 'Written' : 'Edited',
          diff: replacementDiff(input) || changedText(undefined, input.CodeContent ?? input.Content) }]);
      } else if (tool?.name === 'run_command') {
        const command = commandEdit(state, input?.CommandLine, input?.Cwd);
        if (command) state.pending.set(row.step_index + index + 1, command);
      }
    });
  } else if (row.type === 'GENERIC' && row.source === 'MODEL') {
    if (!row.error) state.keep(row.step_index, state.pending.get(row.step_index), row.created_at);
    state.pending.delete(row.step_index);
  }
}

/* Gemini CLI writes a file with write_file and edits one with replace (old_string, new_string), each naming file_path. A
   message's toolCalls are written again with the message each time it changes: each call is read once, when it succeeded. */
function geminiEdits(row, state) {
  const messages = Array.isArray(row.$set?.messages) ? row.$set.messages : [row];
  state.done ??= new Set();
  for (const message of messages) {
    if (message?.type !== 'gemini' || !Array.isArray(message.toolCalls)) continue;
    for (const call of message.toolCalls) {
      if (typeof call?.id !== 'string' || call.status !== 'success' || state.done.has(call.id)) continue;
      state.done.add(call.id);
      const input = call.args;
      let changes = null;
      if ((call.name === 'write_file' || call.name === 'replace') && state.matches(input?.file_path)) {
        changes = [{ label: call.name === 'write_file' ? 'Written' : 'Edited',
          diff: replacementDiff(input) || changedText(undefined, input.content) }];
      } else if (call.name === 'run_shell_command') changes = commandEdit(state, input?.command, input?.dir_path);
      state.keep(call.id, changes, call.timestamp ?? message.timestamp);
    }
  }
}

// These markers let us pass over attachments, reasoning and chat text before JSON parsing.
const readers = {
  claude: { read: claudeEdits, marker: /"(?:tool_use|tool_result)"/ },
  codex: { read: codexEdits, marker: /"(?:session_meta|turn_context|FileChange|CommandExecution|patch_apply_begin|patch_apply_end|apply_patch|custom_tool_call_output)"/ },
  grok: { read: grokEdits, marker: /"tool_call(?:_update)?"/ },
  antigravity: { read: antigravityEdits, marker: /"(?:PLANNER_RESPONSE|GENERIC)"/ },
  gemini: { read: geminiEdits, marker: /"toolCalls"/ }
};
const MAX_EDITS = 100;
const MAX_SUBAGENT_RECORDS = 1000;   // subagent and workflow agent records of one session that are read for a file's edits
const MAX_COMMANDS = 200;            // shell commands naming the file whose words are looked up on disk, in one reading
const MAX_DIFF = 16000;
const MAX_PENDING_BYTES = 8 * 1024 * 1024;
const shortChanges = changes => changes.slice(-10).map(({ label, diff }) => {
  const safe = displayText(diff || undefined);
  return { label, diff: typeof safe === 'string' && safe.length > MAX_DIFF ? safe.slice(0, MAX_DIFF) + '\n[truncated]' : safe };
});

function pendingEdits() {
  const records = new Map();
  let bytes = 0;
  const remove = id => {
    const record = records.get(id);
    if (record) { bytes -= record.bytes; records.delete(id); }
  };
  return {
    has: id => records.has(id),
    get: id => records.get(id)?.value,
    delete: remove,
    set(id, value) {
      const size = Buffer.byteLength(JSON.stringify([id, value]));
      remove(id);
      if (size > MAX_PENDING_BYTES) return;
      while (records.size >= MAX_EDITS || bytes + size > MAX_PENDING_BYTES) remove(records.keys().next().value);
      records.set(id, { value, bytes: size });
      bytes += size;
    }
  };
}

async function readFileHistory(record, target, signal) {
  const reader = Object.hasOwn(readers, target.agent) ? readers[target.agent] : null;
  if (!reader || !C.isSessionId(target.session) || !(target.outside === true || C.isAbsolute(target.root)) || !C.isAbsolute(target.file) || !isLocal(record)) return null;
  const real = await fs.promises.realpath(record);
  if (!isLocal(real) || !(await fs.promises.stat(real)).isFile()) return null;
  const edits = new Map(), matches = fileMatch(target);
  const keep = (id, changes, at, native = false) => {
    if (id == null || !changes?.length || edits.get(id)?.native) return;
    edits.set(id, { at: timestamp(at), native, changes: shortChanges(changes) });
    if (edits.size > MAX_EDITS) edits.delete(edits.keys().next().value);
  };
  // A command is read only when its text holds the file's name (the longest part of it that has no space, since a
  // shell may write a space escaped), and no more than MAX_COMMANDS of them in one reading.
  const word = C.flavour(target.file).basename(target.file).split(/\s+/).sort((a, b) => b.length - a.length)[0].toLowerCase();
  const mentions = text => !!word && text.toLowerCase().includes(word);
  const commands = { left: MAX_COMMANDS };
  const read = async file => {
    const state = { session: target.session, cwd: target.cwd, root: target.root, matches, mentions, commands, keep, pending: pendingEdits() };
    for await (const row of scanRecords(file, line => reader.marker.test(line), signal)) reader.read(row, state);
  };
  await read(real);
  if (target.agent === 'claude') {
    const folder = path.join(path.dirname(real), target.session, 'subagents');
    // Subagent records belong to this transcript. Do not follow links into another session's folder.
    const actual = await fs.promises.realpath(folder).catch(() => '');
    if (isLocal(actual) && C.relativeIn(folder, actual) === '.') {
      // A workflow's agents keep their records one folder down (subagents/workflows/<run>): their edits count too.
      let files = 0;
      for (const sub of await claudeSubagentFolders(actual)) {
        const children = await fs.promises.readdir(sub, { withFileTypes: true }).catch(() => []);
        for (const child of children) if (child.isFile() && /^agent-[A-Za-z0-9_-]+\.jsonl$/.test(child.name)) {
          if (++files > MAX_SUBAGENT_RECORDS) break;
          signal?.throwIfAborted();
          await read(path.join(sub, child.name));
        }
      }
    }
  }
  return [...edits.values()].reverse().sort((a, b) => (b.at ?? -8.64e15) - (a.at ?? -8.64e15))
    .flatMap(({ at, changes }) => changes.map(({ label, diff }) => ({ at, label, diff })));
}

module.exports = { readFileHistory };
