// What the readers of a session's own record find (lib/call-details.js, lib/file-history.js, lib/session-content.js):
// Codex's later file changes, web searches and image views, Antigravity's edit_file, a Claude Code workflow agent's
// record, Grok Build's tools, and the shell commands that changed a file.
// Every record and file is made in a temporary folder; the names are invented.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { readCall, subagentRecord } = require('../lib/call-details.js');
const { readFileHistory } = require('../lib/file-history.js');
const { readSession } = require('../lib/session-content.js');

const top = fs.mkdtempSync(path.join(os.tmpdir(), 'wyarden-records-'));
const proj = path.join(top, 'proj');
const notes = path.join(proj, 'notes.md'), other = path.join(proj, 'src', 'new.txt'), picture = path.join(proj, 'shot.png');
fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
for (const file of [notes, other, picture]) fs.writeFileSync(file, 'x');
test.after(() => fs.rmSync(top, { recursive: true, force: true }));

const record = (rel, rows) => {
  const file = path.join(top, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  return file;
};
const at = '2026-12-01T04:05:06Z', later = '2026-12-01T04:10:11Z';
const sections = async (file, target) => {
  const shown = (await readCall(file, target)).presentation;
  return [shown?.type, ...(shown?.sections ?? []).map(section => [section.label, section.text])];
};
const listed = async (file, target) => (await readSession(file, target)).tools.map(tool => [tool.call, tool.tool, tool.title]).sort();
const history = (file, agent, session, target = notes) => readFileHistory(file, { agent, session, file: target, cwd: proj, root: proj });

test('Codex: a file change written as a table, a web search and an image view have details and a place in the tool list', async () => {
  const session = 'example-codex-session';
  const item = (fields, time = at) => ({ type: 'event_msg', timestamp: time, payload: { type: 'item_completed', thread_id: session, item: fields } });
  const file = record('codex.jsonl', [
    { type: 'session_meta', payload: { id: session, cwd: proj } },
    item({ type: 'FileChange', id: 'fc-1', status: 'completed', changes: {
      [notes]: { type: 'update', unified_diff: '-old\n+new', move_path: null }, [other]: { type: 'add', content: 'fresh text' }
    } }),
    item({ type: 'Extension', id: 'ws-1', kind: 'web.search', query: 'node test runner', action: { type: 'search', query: 'node test runner' } }),
    item({ type: 'ImageView', id: 'img-1', path: picture }),
    item({ type: 'CommandExecution', id: 'cmd-1', status: 'completed', command: ['bash', '-lc', 'echo done > notes.md'], cwd: proj, aggregated_output: '' }, later),
    item({ type: 'CommandExecution', id: 'cmd-2', status: 'completed', command: ['bash', '-lc', 'cat notes.md'], cwd: proj, aggregated_output: 'x' }, later)
  ]);
  const target = call => ({ agent: 'codex', session, call });
  assert.deepEqual(await sections(file, target('fc-1')), ['file',
    ['File', notes], ['Recorded changes', '-old\n+new'], ['File', other], ['Written content', 'fresh text']]);
  assert.deepEqual(await sections(file, target('ws-1')), ['search', ['Search query', 'node test runner']]);
  assert.deepEqual(await sections(file, target('img-1')), ['tool', ['Path', picture]]);
  assert.deepEqual(await listed(file, { agent: 'codex', session }), [
    ['fc-1', 'FileChange', notes], ['img-1', 'ImageView', picture], ['ws-1', 'WebSearch', 'node test runner']]);
  assert.deepEqual(await history(file, 'codex', session), [
    { at: Date.parse(later), label: 'Changed by a command', diff: 'echo done > notes.md' },
    { at: Date.parse(at), label: 'Edited', diff: '-old\n+new' }
  ], 'the command that wrote the file is in its history, the one that read it is not');
});

test('Antigravity: the CLI\'s edit_file is in a file\'s history and shows as a file change', async () => {
  const session = 'agy-session';
  const done = (step, fields = { content: 'ok' }) => ({ type: 'GENERIC', source: 'MODEL', step_index: step, created_at: at, ...fields });
  const file = record('agy.jsonl', [
    { type: 'PLANNER_RESPONSE', step_index: 3, tool_calls: [
      { name: 'edit_file', args: { Path: notes, Target: 'old line', Replacement: 'new line' } },
      { name: 'edit_file', args: { Path: notes, Edits: [{ Target: 'a', Replacement: 'b' }, { Target: 'c', Replacement: 'd' }] } },
      { name: 'run_command', args: { CommandLine: 'rm notes.md', Cwd: proj } },
      { name: 'edit_file', args: { Path: other, Target: 'e', Replacement: 'f' } },
      { name: 'list_dir', args: { DirectoryPath: proj } }
    ] },
    done(4), done(5), done(6), done(7), done(8)
  ]);
  assert.deepEqual(await history(file, 'antigravity', session), [
    { at: Date.parse(at), label: 'Changed by a command', diff: 'rm notes.md' },
    { at: Date.parse(at), label: 'Edited', diff: '-a\n+b\n-c\n+d' },
    { at: Date.parse(at), label: 'Edited', diff: '-old line\n+new line' }
  ]);
  assert.deepEqual(await sections(file, { agent: 'antigravity', session, call: 'step-4' }), ['file',
    ['File', notes], ['Before', 'old line'], ['After', 'new line'], ['Response', 'ok']]);
  assert.deepEqual((await listed(file, { agent: 'antigravity', session })).filter(tool => tool[1] === 'list_dir'), [['step-8', 'list_dir', proj]]);
});

test('Claude Code: a workflow agent\'s record is found, its edits are in a file\'s history, and so is a command that wrote the file', async () => {
  const session = 'example-claude-session', sub = 'a1b2c3d4e5f60718';
  const row = (type, block, more = {}) => ({ type, sessionId: session, cwd: proj, timestamp: at, message: { content: [block] }, ...more });
  const call = (id, name, input, more) => row('assistant', { type: 'tool_use', id, name, input }, more);
  const result = (id, more = {}, failed = false) => row('user', { type: 'tool_result', tool_use_id: id, is_error: failed }, more);
  const parent = record('claude/' + session + '.jsonl', [
    call('toolu_sh_write', 'Bash', { command: 'echo more >> notes.md' }), result('toolu_sh_write', { timestamp: later }),
    call('toolu_sh_read', 'Bash', { command: 'cat notes.md' }), result('toolu_sh_read'),
    call('toolu_sh_text', 'Bash', { command: 'git commit -m "update notes.md"' }), result('toolu_sh_text'),
    call('toolu_sh_failed', 'Bash', { command: 'rm notes.md' }), result('toolu_sh_failed', {}, true),
    call('toolu_search', 'Grep', { pattern: 'TODO', path: proj }), result('toolu_search')
  ]);
  const agent = { agentId: sub, isSidechain: true };
  record('claude/' + session + '/subagents/workflows/run-1/agent-' + sub + '.jsonl', [
    call('toolu_wf_edit', 'Edit', { file_path: notes, old_string: 'one', new_string: 'two' }, agent), result('toolu_wf_edit', agent)
  ]);

  const found = await subagentRecord({ agent: 'claude', session, sub }, parent);
  assert.equal(path.basename(path.dirname(found.file)), 'run-1', 'the record in the workflow\'s own folder');
  assert.equal(found.inline, undefined);
  assert.deepEqual(await listed(found.file, { agent: 'claude', session, sub }), [['toolu_wf_edit', 'Edit', notes]]);
  assert.deepEqual(await history(parent, 'claude', session), [
    { at: Date.parse(later), label: 'Changed by a command', diff: 'echo more >> notes.md' },
    { at: Date.parse(at), label: 'Edited', diff: '-one\n+two' }
  ], 'not the command that read it, the one that named it in a message, or the one that failed');
  assert.ok((await listed(parent, { agent: 'claude', session })).some(tool => tool[0] === 'toolu_search' && tool[2] === 'TODO'), 'a search is titled by its pattern');
});

test('Grok Build: the record\'s tools are listed under their own names, and a command that wrote a file is in its history', async () => {
  const session = 'grok-session';
  const update = fields => ({ method: 'session/update', timestamp: at, params: { sessionId: session, update: fields } });
  const tool = name => ({ 'x.ai/tool': { name } });
  const file = record('grok.jsonl', [
    update({ sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'Read notes.md', kind: 'read', _meta: tool('read_file'), rawInput: { target_file: notes } }),
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed' }),
    update({ sessionUpdate: 'tool_call', toolCallId: 'call-2', title: 'Open the page', _meta: tool('use_tool'),
      rawInput: { tool_name: 'playwright__browser_navigate', tool_input: { url: 'https://example.com/' } } }),
    update({ sessionUpdate: 'tool_call', toolCallId: 'call-3', title: 'Write a line', kind: 'execute', _meta: tool('run_terminal_command'), rawInput: { command: 'echo x > notes.md' } }),
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-3', status: 'completed', rawOutput: { exit_code: 0, stdout: '', stderr: '' } })
  ]);
  assert.deepEqual(await listed(file, { agent: 'grok', session }), [
    ['call-1', 'read_file', 'Read notes.md'], ['call-2', 'playwright__browser_navigate', 'Open the page'], ['call-3', 'run_terminal_command', 'Write a line']]);
  assert.deepEqual(await history(file, 'grok', session), [{ at: Date.parse(at), label: 'Changed by a command', diff: 'echo x > notes.md' }]);
});
