// @ts-check
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const C = require('./contract.js');
const { isLocal, scanRecords, claudeSubagentFolders, commandText } = require('./call-details.js');
const { displayText, fileDiff, replacements, textBlocks, toolKey } = require('./inspection.js');
const { shellPaths, commandLine } = require('./shell-paths.js');

const timestamp = v => { const ms = typeof v === 'string' ? Date.parse(v) : v; return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? ms : null; };
function changedText(before, after) {
  const lines = (text, p) => (typeof text === 'string' && text ? p + text.replace(/\n(?!$)/g, '\n' + p) : '');
  const rem = lines(before, '-'), add = lines(after, '+');
  return (rem && add && !rem.endsWith('\n') ? rem + '\n' : rem) + add;
}
const replacementDiff = input => replacements(input).map(({ before, after }) => changedText(before, after)).join('\n');

function fileMatch({ root, realRoot, file, cwd, outside }) {
  const flavour = C.flavour(file), fold = v => (flavour === path.win32 || process.platform === 'darwin' ? v?.toLowerCase() : v);
  const usable = v => typeof v === 'string' && !!v && v.length <= C.MAX_PATH && !v.endsWith(' [truncated]');
  const from = at => (C.isAbsolute(at) && C.flavour(at) === flavour ? at : C.isAbsolute(cwd) ? cwd : root);
  if (outside === true) {
    const whole = fold(C.lexical(file));
    return (v, at) => {
      if (!usable(v)) return false;
      const base = from(at), named = C.isAbsolute(v) ? v : C.isAbsolute(base) ? flavour.join(base, v) : '';
      return C.isAbsolute(named) && C.flavour(named) === flavour && fold(C.lexical(named)) === whole;
    };
  }
  const relative = C.relativeIn(root, file);
  if (!relative || relative === '.') return () => false;
  return (v, at) => {
    if (!usable(v)) return false;
    const named = C.isAbsolute(v) ? v : flavour.join(from(at), v);
    return fold(C.relativeIn(root, named) ?? C.relativeIn(realRoot || root, named)) === fold(relative);
  };
}

function commandEdit(state, command, cwd, shell) {
  const shown = commandText(command), line = Array.isArray(command) ? commandLine(command, shell) : command;
  if (typeof shown !== 'string' || typeof line !== 'string' || !state.mentions(line) || state.commands.left-- <= 0) return null;
  const from = C.isAbsolute(cwd) ? cwd : C.isAbsolute(state.cwd) ? state.cwd : state.root;
  return shellPaths(line, { cwd: from, root: state.root, shell }).some(h => h.kind === 'file' && h.op === 'write' && state.matches(h.path, from))
    ? [{ label: 'Changed by a command', diff: shown }] : null;
}

const claudeTools = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const claudeShells = new Map([['bash', 'posix'], ['powershell', 'powershell']]);
function claudeEdits(row, state) {
  if ((row.sessionId ?? row.session_id) !== state.session || !Array.isArray(row.message?.content)) return;
  const blocks = row.message.content;
  if (row.type === 'assistant') {
    for (const b of blocks) {
      if (b?.type !== 'tool_use' || typeof b.id !== 'string') continue;
      if (claudeTools.has(b.name) && state.matches(b.input?.file_path ?? b.input?.notebook_path, row.cwd)) state.pending.set(b.id, { input: b.input, name: b.name, at: row.timestamp });
      else if (claudeShells.has(toolKey(b.name))) {
        const cmd = commandEdit(state, b.input?.command, row.cwd, claudeShells.get(toolKey(b.name)));
        if (cmd) state.pending.set(b.id, { command: cmd, at: row.timestamp });
      }
    }
  } else if (row.type === 'user') {
    const results = blocks.filter(b => b?.type === 'tool_result'), native = results.length === 1 ? row.toolUseResult : undefined;
    for (const b of results) {
      const id = b.tool_use_id, started = state.pending.get(id);
      state.pending.delete(id);
      if (b.is_error === true || typeof id !== 'string') continue;
      if (started?.command) { state.keep(id, started.command, row.timestamp ?? started.at); continue; }
      if (native?.filePath && !state.matches(native.filePath, row.cwd)) continue;
      if (!started && !(state.matches(native?.filePath, row.cwd) && Array.isArray(native?.structuredPatch))) continue;
      const input = started?.input, content = native?.content ?? input?.content ?? input?.new_source;
      const label = native?.type === 'create' ? 'Created' : started?.name === 'Write' ? 'Written' : 'Edited';
      const diff = fileDiff(native?.structuredPatch) || replacementDiff(input) || changedText(typeof content === 'string' ? native?.originalFile : undefined, content);
      state.keep(id, [{ label, diff }], row.timestamp ?? started?.at);
    }
  }
}

function codexChanges(changes, state) {
  if (!changes || typeof changes !== 'object') return [];
  const entries = Array.isArray(changes) ? changes.map(c => [c?.path, c]) : Object.entries(changes);
  return entries.flatMap(([file, c]) => {
    const move = c?.move_path ?? c?.movePath;
    if (!c || !(state.matches(file, state.cwd) || state.matches(move, state.cwd))) return [];
    const kind = c.type ?? c.kind?.type ?? c.kind;
    return [{ label: move ? 'Renamed' : kind === 'add' ? 'Created' : kind === 'delete' ? 'Deleted' : 'Edited',
      diff: c.unified_diff ?? c.diff ?? (kind === 'delete' ? changedText(c.content) : changedText(undefined, c.content)) }];
  });
}

function codexPatch(input, state) {
  if (typeof input !== 'string' || !input.startsWith('*** Begin Patch')) return [];
  const edits = [];
  /** @type {{ file: string, label: string, lines: string[], move?: string } | undefined} */
  let entry;
  const finish = () => { if (entry && (state.matches(entry.file, state.cwd) || state.matches(entry.move, state.cwd))) edits.push({ label: entry.move ? 'Renamed' : entry.label, diff: entry.lines.join('\n') }); };
  for (const line of input.split('\n').slice(1)) {
    const h = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+?)\r?$/.exec(line);
    if (h?.[1] === 'Move to' && entry) entry.move = h[2];
    else if (h) { finish(); entry = { file: h[2], label: { 'Add File': 'Created', 'Update File': 'Edited', 'Delete File': 'Deleted' }[h[1]], lines: [] }; }
    else if (line === '*** End Patch' || line === '*** End Patch\r') { finish(); return edits; }
    else if (entry) entry.lines.push(line);
  }
  return [];
}

function codexEdits(row, state) {
  const ev = row.payload, item = ev?.item;
  if (!ev || (ev.thread_id && ev.thread_id !== state.session)) return;
  if (row.type === 'session_meta' || row.type === 'turn_context') {
    const s = ev.id ?? ev.session_id;
    if (row.type === 'session_meta' && s && s !== state.session) throw new Error('Unexpected session record');
    if (C.isAbsolute(ev.cwd)) state.cwd = ev.cwd;
  } else if (row.type === 'event_msg') {
    if (ev.type === 'item_completed' && (item?.status === undefined || item?.status === 'completed')) {
      if (item.type === 'FileChange') state.keep(item.id, codexChanges(item.changes, state), row.timestamp, true);
      else if (item.type === 'CommandExecution') state.keep(item.id, commandEdit(state, item.command, item.cwd), row.timestamp);
    } else if (ev.type === 'patch_apply_begin') { const e = codexChanges(ev.changes, state); if (e.length) state.pending.set(ev.call_id, e); }
    else if (ev.type === 'patch_apply_end') {
      const patch = state.pending.get(ev.call_id); state.pending.delete(ev.call_id);
      if (ev.success === true) { const applied = codexChanges(ev.changes, state); state.keep(ev.call_id, applied.length ? applied : patch, row.timestamp, applied.length > 0); }
    }
  } else if (row.type === 'response_item') {
    if (ev.type === 'custom_tool_call' && ev.name === 'apply_patch' && typeof ev.call_id === 'string') { const e = codexPatch(ev.input, state); if (e.length) state.pending.set(ev.call_id, e); }
    else if (ev.type === 'custom_tool_call_output' && state.pending.has(ev.call_id)) {
      const e = state.pending.get(ev.call_id); state.pending.delete(ev.call_id);
      const out = textBlocks(ev.output);
      if (typeof out === 'string' && /^Success\. Updated the following files:/m.test(out)) state.keep(ev.call_id, e, row.timestamp);
    }
  }
}

function grokEdits(row, state) {
  const u = row.params?.update;
  if (row.method !== 'session/update' || row.params?.sessionId !== state.session || !['tool_call', 'tool_call_update'].includes(u?.sessionUpdate) || typeof u.toolCallId !== 'string') return;
  const id = u.toolCallId, input = u.rawInput;
  let edits = Array.isArray(u.content) ? u.content.filter(b => b?.type === 'diff' && state.matches(b.path)).map(b => ({
    label: b.newText === null ? 'Deleted' : b.oldText === null ? 'Created' : 'Edited', diff: changedText(b.oldText, b.newText)
  })) : [];
  if (!edits.length && u.kind === 'edit' && state.matches(input?.file_path)) edits.push({ label: typeof input.content === 'string' ? 'Written' : 'Edited', diff: replacementDiff(input) || changedText(undefined, input.content) });
  if (!edits.length && u.kind === 'execute' && !state.pending.has(id)) edits = commandEdit(state, input?.command) || [];
  if (u.status === 'completed') state.keep(id, edits.length ? edits : state.pending.get(id), row.timestamp ?? row.params?._meta?.agentTimestampMs, edits.length > 0);
  if (u.status === 'completed' || u.status === 'failed') state.pending.delete(id); else if (edits.length) state.pending.set(id, edits);
}

const antigravityTools = new Set(['write_file', 'edit_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content']);
function antigravityEdits(row, state) {
  if (row.type === 'PLANNER_RESPONSE' && Number.isSafeInteger(row.step_index) && Array.isArray(row.tool_calls)) {
    row.tool_calls.forEach((tool, i) => {
      const inp = tool?.args;
      if (antigravityTools.has(tool?.name) && state.matches(inp?.TargetFile ?? inp?.Path)) {
        state.pending.set(row.step_index + i + 1, [{ label: tool.name.startsWith('write_') ? 'Written' : 'Edited', diff: replacementDiff(inp) || changedText(undefined, inp.CodeContent ?? inp.Content) }]);
      } else if (tool?.name === 'run_command') { const c = commandEdit(state, inp?.CommandLine, inp?.Cwd); if (c) state.pending.set(row.step_index + i + 1, c); }
    });
  } else if (row.type === 'GENERIC' && row.source === 'MODEL') {
    if (!row.error) state.keep(row.step_index, state.pending.get(row.step_index), row.created_at);
    state.pending.delete(row.step_index);
  }
}

function geminiEdits(row, state) {
  state.done ??= new Set();
  for (const m of Array.isArray(row.$set?.messages) ? row.$set.messages : [row]) {
    if (m?.type !== 'gemini' || !Array.isArray(m.toolCalls)) continue;
    for (const c of m.toolCalls) {
      if (typeof c?.id !== 'string' || c.status !== 'success' || state.done.has(c.id)) continue;
      state.done.add(c.id);
      const inp = c.args;
      const changes = (c.name === 'write_file' || c.name === 'replace') && state.matches(inp?.file_path)
        ? [{ label: c.name === 'write_file' ? 'Written' : 'Edited', diff: replacementDiff(inp) || changedText(undefined, inp.content) }]
        : c.name === 'run_shell_command' ? commandEdit(state, inp?.command, inp?.dir_path) : null;
      state.keep(c.id, changes, c.timestamp ?? m.timestamp);
    }
  }
}

const readers = {
  claude: { read: claudeEdits, marker: /"(?:tool_use|tool_result)"/ },
  codex: { read: codexEdits, marker: /"(?:session_meta|turn_context|FileChange|CommandExecution|patch_apply_begin|patch_apply_end|apply_patch|custom_tool_call_output)"/ },
  grok: { read: grokEdits, marker: /"tool_call(?:_update)?"/ },
  antigravity: { read: antigravityEdits, marker: /"(?:PLANNER_RESPONSE|GENERIC)"/ },
  gemini: { read: geminiEdits, marker: /"toolCalls"/ }
};
const MAX_EDITS = 100, MAX_SUBAGENT_RECORDS = 1000, MAX_COMMANDS = 200, MAX_DIFF = 16000, MAX_PENDING_BYTES = 8 * 1024 * 1024;
const shortChanges = list => list.slice(-10).map(({ label, diff }) => {
  const safe = displayText(diff || undefined);
  return { label, diff: typeof safe === 'string' && safe.length > MAX_DIFF ? safe.slice(0, MAX_DIFF) + '\n[truncated]' : safe };
});

function pendingEdits() {
  const records = new Map();
  let bytes = 0;
  const remove = id => { const r = records.get(id); if (r) { bytes -= r.bytes; records.delete(id); } };
  return {
    has: id => records.has(id), get: id => records.get(id)?.value, delete: remove,
    set(id, value) {
      const size = Buffer.byteLength(JSON.stringify([id, value]));
      remove(id);
      if (size > MAX_PENDING_BYTES) return;
      while (records.size >= MAX_EDITS || bytes + size > MAX_PENDING_BYTES) remove(records.keys().next().value);
      records.set(id, { value, bytes: size }); bytes += size;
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
    C.remember(edits, id, { at: timestamp(at), native, changes: shortChanges(changes) }, MAX_EDITS);
  };
  const word = C.flavour(target.file).basename(target.file).split(/\s+/).sort((a, b) => b.length - a.length)[0].toLowerCase();
  const mentions = text => !!word && text.toLowerCase().includes(word), commands = { left: MAX_COMMANDS };
  const read = async file => {
    const state = { session: target.session, cwd: target.cwd, root: target.root, matches, mentions, commands, keep, pending: pendingEdits() };
    for await (const row of scanRecords(file, line => reader.marker.test(line), signal)) reader.read(row, state);
  };
  await read(real);
  if (target.agent === 'claude') {
    const folder = path.join(path.dirname(real), target.session, 'subagents'), actual = await fs.promises.realpath(folder).catch(() => '');
    if (isLocal(actual) && C.relativeIn(folder, actual) === '.') {
      let files = 0;
      for (const sub of await claudeSubagentFolders(actual)) {
        for (const child of await fs.promises.readdir(sub, { withFileTypes: true }).catch(() => [])) {
          if (child.isFile() && /^agent-[A-Za-z0-9_-]+\.jsonl$/.test(child.name)) {
            if (++files > MAX_SUBAGENT_RECORDS) break;
            signal?.throwIfAborted();
            await read(path.join(sub, child.name));
          }
        }
      }
    }
  }
  return [...edits.values()].reverse().sort((a, b) => (b.at ?? -8.64e15) - (a.at ?? -8.64e15))
    .flatMap(({ at, changes }) => changes.map(({ label, diff }) => ({ at, label, diff })));
}

module.exports = { readFileHistory };
