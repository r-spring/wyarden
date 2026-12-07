'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readCall, scanRecords, subagentRecord } = require('../lib/call-details.js');
const { readFileHistory } = require('../lib/file-history.js');
const { readSession } = require('../lib/session-content.js');
const { createNormaliser } = require('../lib/normalise.js');
const antigravityProvider = require('../lib/providers/antigravity.js');
const geminiProvider = require('../lib/providers/gemini.js');
const contract = require('../lib/contract.js');
const { MonitorView } = require('../lib/view.js');
const M = require('../media/model.js');
const { findBrowser, Harness, sleep } = require('./page-harness.js');

const browser = findBrowser();
const codex = 'example-codex-session', claude = 'example-claude-session';
const prefix = 'exec-00000000-0000-4000-8000-00000000000';
const [complete, hidden, empty, missing, running] = ['1', '2', '3', '4', '5'].map(suffix => prefix + suffix);
const claudeCall = 'toolu_example_write';
const command = "printf '%s\\n' 'hello from Bash' '<literal output>'";
const expected = 'hello from Bash\n<literal output>\n';

const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
test('streaming skips an oversized record and reads the following valid record', async t => {
  const files = await fixtures(t, { large: [{ value: 'a'.repeat(5 * 1024 * 1024) }, { value: 'next' }] });
  const records = [];
  for await (const row of scanRecords(files.large, () => true)) records.push(row);
  assert.deepEqual(records, [{ value: 'next' }]);
});

async function fixtures(t, rows) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wyarden-calls-'));
  const files = {};
  for (const [name, records] of Object.entries(rows)) {
    const file = path.join(dir, name + '.jsonl');
    await fs.writeFile(file, jsonl(records));
    files[name] = file;
  }
  t.after(async () => {
    await Promise.all(Object.values(files).map(file => fs.unlink(file)));
    await fs.rmdir(dir);
  });
  return files;
}

function claudeRecord(type, block) {
  return { type, sessionId: claude, message: { content: [block] } };
}

test('call lookup reads provider inputs and results from the requested call only', async t => {
  const mcpInput = { url: 'https://example.invalid/demo', mode: 'plain' };
  const mcpOutput = { content: [{ type: 'text', text: 'example result' }] };
  const rows = {
    codex: [
      { type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'patch', input: '*** Begin Patch\n*** End Patch' } },
      { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'patch', output: 'patch result' } },
      { type: 'event_msg', payload: { thread_id: codex, type: 'item_completed', item: {
        type: 'McpToolCall', id: 'mcp-call', arguments: mcpInput, result: mcpOutput
      } } }
    ],
    grok: [
      { method: 'session/update', params: { sessionId: 'grok-session', update: {
        sessionUpdate: 'tool_call', toolCallId: 'grok-call', kind: 'execute', rawInput: { command: 'echo sample' }
      } } },
      { method: 'session/update', params: { sessionId: 'grok-session', update: {
        sessionUpdate: 'tool_call_update', toolCallId: 'grok-call', rawOutput: { exit_code: 1, stdout: 'sample\n', stderr: 'diagnostic\n' }
      } } }
    ],
    antigravity: [
      { type: 'PLANNER_RESPONSE', step_index: 7, content: 'unrelated answer', tool_calls: [
        { name: 'read_file' }, { name: 'read_url_content', args: { Url: mcpInput.url } }
      ] },
      { type: 'GENERIC', source: 'MODEL', step_index: 8, content: 'other result' },
      { type: 'GENERIC', source: 'MODEL', step_index: 9, content: 'web response' }
    ]
  };
  const files = await fixtures(t, rows);
  const pairOf = async (...args) => {
    const { presentation, ...pair } = await readCall(...args);
    return pair;
  };
  assert.deepEqual(await pairOf(files.codex, { agent: 'codex', session: codex, call: 'patch' }),
    { input: '*** Begin Patch\n*** End Patch', output: 'patch result' });
  assert.deepEqual(await pairOf(files.codex, { agent: 'codex', session: codex, call: 'mcp-call' }),
    { input: JSON.stringify(mcpInput, null, 2), output: JSON.stringify(mcpOutput, null, 2) });
  assert.deepEqual(await pairOf(files.grok, { agent: 'grok', session: 'grok-session', call: 'grok-call' }),
    { input: 'echo sample', output: 'sample\ndiagnostic\n' });
  assert.deepEqual(await pairOf(files.antigravity, { agent: 'antigravity', session: 'agy-session', call: 'step-9' }),
    { input: JSON.stringify({ Url: mcpInput.url }, null, 2), output: 'web response' });
  assert.deepEqual(await pairOf(files.antigravity, { agent: 'antigravity', session: 'agy-session', call: 'step-8' }),
    { output: 'other result' });
  assert.deepEqual(await readCall(files.antigravity, { agent: 'antigravity', session: 'agy-session', call: 'step-7' }), {});
});

test('file history reads the full record and isolates each applied change by file and session', async t => {
  const root = '/example', target = root + '/src/report.txt';
  const at = '2026-12-01T04:05:06Z', end = '2026-12-01T04:10:11Z';
  const apply = (id, changes, status = 'completed', thread_id = codex, time = at) => ({
    type: 'event_msg', timestamp: time, payload: { type: 'item_completed', thread_id, item: { type: 'FileChange', id, status, changes } }
  });
  const diff = (file, text) => ({ [file]: { type: 'update', unified_diff: text } });
  const edit = (id, file, before, after) => claudeRecord('assistant', { type: 'tool_use', id, name: 'Edit',
    input: { file_path: file, old_string: before, new_string: after } });
  const result = (id, failed = false) => ({ ...claudeRecord('user', { type: 'tool_result', tool_use_id: id, is_error: failed }), timestamp: at });
  const many = Array.from({ length: M.HISTORY + 2 }, (_, i) => [edit('edit-' + i, target, 'before ' + i, 'after ' + i), result('edit-' + i)]).flat();
  const patch = ['*** Begin Patch', '*** Update File: src/report.txt', '@@', '-version 1', '+version 2',
    '*** Add File: src/other.txt', '+other patch', '*** End Patch'].join('\n');
  const update = (u, sessionId = 'grok-session') => ({ method: 'session/update', timestamp: at,
    params: { sessionId, update: { toolCallId: 'grok-edit', sessionUpdate: 'tool_call_update', ...u } } });
  const grokDiff = (path, newText) => ({ type: 'diff', path, oldText: 'before', newText });
  const logs = await fixtures(t, {
    claude: [...many, edit('failed-edit', target, 'after', 'failed'), result('failed-edit', true),
      edit('same-name', '/another/report.txt', 'before', 'unrelated'), result('same-name'),
      claudeRecord('user', { type: 'text', text: 'x'.repeat(4 * 1024 * 1024) })],
    codex: [
      { type: 'session_meta', payload: { id: codex, cwd: root } },
      apply('first', { ...diff(target, '-before\n+after'), ...diff(root + '/src/other.txt', '+other file') }),
      apply('wrong-thread', diff(target, '+other session'), 'completed', 'other-session'),
      apply('failed', diff(target, '+failed patch'), 'failed'),
      apply('rename', { [target]: { type: 'update', move_path: root + '/src/renamed.txt', unified_diff: '+moved' } }, 'completed', codex, end),
      { type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'old-patch', name: 'apply_patch', input: patch } },
      { type: 'response_item', timestamp: at, payload: { type: 'custom_tool_call_output', call_id: 'old-patch', output: 'Success. Updated the following files:' } }
    ],
    grok: [update({ kind: 'edit', content: [grokDiff(target, 'pending')] }),
      update({ status: 'completed', content: [grokDiff(target, 'applied'), grokDiff(root + '/src/other.txt', 'other file')] })],
    antigravity: [
      { type: 'PLANNER_RESPONSE', step_index: 7, tool_calls: [
        { name: 'write_file', args: { Path: target, Content: 'file text' } },
        { name: 'write_file', args: { Path: target, Content: 'failed text' } }
      ] },
      { type: 'GENERIC', source: 'MODEL', step_index: 8, created_at: at, content: 'irrelevant response' },
      { type: 'GENERIC', source: 'MODEL', step_index: 9, created_at: end, error: 'failed' }
    ]
  });
  const read = (agent, session, file = target) => readFileHistory(logs[agent], { agent, session, file, cwd: root, root });
  const all = await read('claude', claude);
  assert.equal(all.length, M.HISTORY + 2);
  assert.equal(all.at(-1).diff, '-before 0\n+after 0');
  assert.deepEqual(await read('codex', codex), [
    { at: Date.parse(end), label: 'Renamed', diff: '+moved' },
    { at: Date.parse(at), label: 'Edited', diff: '@@\n-version 1\n+version 2' },
    { at: Date.parse(at), label: 'Edited', diff: '-before\n+after' }
  ]);
  assert.deepEqual(await read('codex', codex, root + '/src/renamed.txt'), [{ at: Date.parse(end), label: 'Renamed', diff: '+moved' }]);
  assert.deepEqual(await read('grok', 'grok-session'), [{ at: Date.parse(at), label: 'Edited', diff: '-before\n+applied' }]);
  assert.deepEqual(await read('antigravity', 'agy-session'), [{ at: Date.parse(at), label: 'Written', diff: '+file text' }]);
  // A file outside the session's folder is found by its whole path, and only that file.
  assert.deepEqual(await readFileHistory(logs.claude, { agent: 'claude', session: claude, file: '/another/report.txt', cwd: root, root, outside: true }),
    [{ at: Date.parse(at), label: 'Edited', diff: '-before\n+unrelated' }]);
  assert.deepEqual(await readFileHistory(logs.claude, { agent: 'claude', session: claude, file: '/another/report.txt', cwd: root, root }), [],
    'without the hub saying it is an outside file, a path beyond the root matches nothing');
});

test('a call older than the read window is still found, in the whole record', async t => {
  const old = 'toolu_example_old', recent = 'toolu_example_recent';
  const files = await fixtures(t, { long: [
    claudeRecord('assistant', { type: 'tool_use', id: old, name: 'Read', input: { file_path: '/example/old.txt' } }),
    claudeRecord('user', { type: 'tool_result', tool_use_id: old, content: 'old result' }),
    ...Array.from({ length: 5 }, () => claudeRecord('user', { type: 'text', text: 'x'.repeat(1024 * 1024) })),
    claudeRecord('assistant', { type: 'tool_use', id: recent, name: 'Read', input: { file_path: '/example/recent.txt' } })
  ] });
  const found = await readCall(files.long, { agent: 'claude', session: claude, call: old, finished: true });
  assert.equal(found.output, 'old result');
  assert.match(found.input, /old\.txt/);
  const open = await readCall(files.long, { agent: 'claude', session: claude, call: recent });
  assert.match(open.input, /recent\.txt/);
  assert.equal(open.output, undefined, 'a call still running has no result yet');
});

test('a long session is read one part at a time, back to its start: each message and command once, and the newest part stays where it began', { timeout: 60000 }, async t => {
  const MiB = 1024 * 1024, firstWords = 'The first invented message';
  const say = n => claudeRecord('assistant', { type: 'text', text: 'Invented message ' + n + '. ' + 'x'.repeat(40000) });
  const run = (id, text) => claudeRecord('assistant', { type: 'tool_use', id, name: 'Bash', input: { command: text } });
  const ran = (id, text) => claudeRecord('user', { type: 'tool_result', tool_use_id: id, content: text });
  const head = [claudeRecord('user', { type: 'text', text: firstWords + '.' }), run('toolu_oldest', 'echo oldest'), ran('toolu_oldest', 'oldest-output'),
    ...Array.from({ length: 250 }, (_, n) => say(n)), run('toolu_boundary', 'echo boundary')];
  // The newest part is exactly the last 4 MiB, so it starts at the result of a command the part before it started.
  const tail = pad => [ran('toolu_boundary', 'boundary-output'), ...Array.from({ length: 90 }, (_, n) => say(250 + n)), { type: 'attachment', ignored: 'p'.repeat(pad) }];
  const files = await fixtures(t, { long: [...head, ...tail(4 * MiB - Buffer.byteLength(jsonl(tail(0))))] });
  const expected = [...Array.from({ length: 340 }, (_, n) => 'Invented message ' + (339 - n)), firstWords];

  const id = 'a:claude:' + claude, timers = [], waiting = [];
  const view = new MonitorView({}, {}, { client: { resolve: async () => ({ kind: 'session', agent: 'claude', session: claude }) },
    session: () => ({ transcript: files.long }), schedule: fn => { timers.push(fn); return () => {}; } });
  view.ready = true;
  t.after(() => view.thinking.stop());
  view.panel = { webview: { postMessage: message => { waiting.splice(0).forEach(tell => tell(message)); } } };
  const next = type => new Promise(resolve => { const tell = message => (message.type === type ? resolve(message) : waiting.push(tell)); waiting.push(tell); });
  const tick = async () => { while (!timers.length) await sleep(5); const got = next('session-content'); timers.shift()(); return got; };

  await view.fromPage({ v: 1, type: 'thinking', target: { class: 'agent', id }, content: true });
  const newest = await tick(), parts = [newest];
  assert.equal(newest.more, true);
  assert.equal(newest.start, Buffer.byteLength(jsonl(head)));
  while (parts.at(-1).more) {
    assert.ok(parts.length < 6, 'the record has an end');
    const got = next('session-older');
    await view.fromPage({ v: 1, type: 'session-older' });
    parts.push(await got);
  }
  assert.equal(parts.length, 4, 'three parts before the newest');
  assert.deepEqual(parts.flatMap(part => part.messages.map(message => message.text.split('.')[0])), expected, 'each message once, newest first');
  assert.deepEqual(parts.flatMap(part => part.commands.map(entry => [entry.command, entry.output])),
    [['echo boundary', 'boundary-output'], ['echo oldest', 'oldest-output']], 'a result past its part\'s end is still read');
  assert.deepEqual(parts.flatMap(part => part.tools.map(tool => tool.call)), ['toolu_boundary', 'toolu_oldest']);

  // The record grows: the newest part still starts where it did, so it meets the earlier parts the page holds.
  await fs.appendFile(files.long, jsonl([claudeRecord('assistant', { type: 'text', text: 'An appended invented message.' })]));
  const grown = await tick();
  assert.equal(grown.start, newest.start);
  assert.equal(grown.messages[0].text, 'An appended invented message.');
  assert.equal(grown.messages.length, newest.messages.length + 1);
});

test('selecting a subagent shows only its own conversation, terminal and tools', { timeout: 35000, skip: !browser.path && browser.why }, async t => {
  const noRecord = 'unrelated-thread', codexChild = 'codex-child', claudeChild = 'claude-child';
  const claudeRow = (type, block, agentId = claudeChild) => ({ ...claudeRecord(type, block), isSidechain: true, agentId });
  const claudeReply = claudeRow('assistant', { type: 'text', text: 'The report looks good.' });
  const codexMessage = (role, message) => ({ type: 'response_item', payload: { type: 'message', role,
    content: [{ type: 'input_text', text: '<environment_context>PRIVATE CONTEXT</environment_context>' }, { type: 'output_text', text: message }] } });
  const codexMeta = (id, parent_thread_id) => ({ type: 'session_meta', payload: { id,
    source: { subagent: { thread_spawn: { parent_thread_id } } } } });
  const files = await fixtures(t, {
    codex: [codexMeta(codexChild, codex), codexMessage('user', 'Check the notes.'), codexMessage('assistant', 'The notes are ready.'),
      { type: 'event_msg', payload: { type: 'item_completed', thread_id: codexChild, item: { type: 'CommandExecution', id: complete,
        command: 'echo codex-child-output', aggregated_output: 'codex-child-output\n' } } },
      { type: 'response_item', payload: { type: 'function_call', name: 'WebSearch', call_id: 'child-search', arguments: '{"query":"field notes"}' } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'child-search', output: 'Search returned a sample.' } }],
    unrelated: [codexMeta(noRecord, 'different-parent'), codexMessage('assistant', 'Unrelated thread message')]
  });
  const project = await fs.mkdtemp(path.join(os.tmpdir(), 'wyarden-subagents-'));
  const parentFile = path.join(project, claude + '.jsonl');
  const parentFolder = path.join(project, claude);
  const childFolder = path.join(parentFolder, 'subagents');
  const childFile = path.join(childFolder, 'agent-' + claudeChild + '.jsonl');
  await fs.mkdir(childFolder, { recursive: true });
  t.after(async () => {
    await fs.unlink(childFile);
    await fs.rmdir(childFolder);
    await fs.rmdir(parentFolder);
    await fs.unlink(parentFile);
    await fs.rmdir(project);
  });
  await fs.writeFile(parentFile, jsonl([claudeRecord('assistant', { type: 'text', text: 'Parent-only message' })]));
  await fs.writeFile(childFile, jsonl([
    claudeRow('user', { type: 'text', text: 'Read the sample report.' }),
    claudeRow('assistant', { type: 'tool_use', id: 'child-bash', name: 'Bash', input: { command: 'echo child-output' } }),
    claudeRow('user', { type: 'tool_result', tool_use_id: 'child-bash', content: 'child-output\n' }),
    { type: 'attachment', ignored: 'x'.repeat(4 * 1024 * 1024) },
    { ...claudeReply, uuid: 'first-reply' },
    { ...claudeReply, uuid: 'second-reply' },
    { ...claudeReply, uuid: 'second-reply' },
    claudeRow('assistant', { type: 'text', text: 'Sibling-only message' }, 'sibling')
  ]));

  const model = M.create(), targets = new Map();
  for (const [agent, parent, sub] of [['claude', claude, claudeChild], ['codex', codex, codexChild], ['codex', codex, noRecord]]) {
    const event = { v: 1, agent, session: parent, ws: 'example', t: Date.now(), grade: 'exact', src: 'hook:Example' };
    model.apply({ ...event, ev: 'session.start' });
    model.apply({ ...event, ev: 'subagent.start', sub, type: 'Reviewer' });
    targets.set('s:' + agent + ':' + parent + ':' + sub, { kind: 'subagent', agent, session: parent, sub });
  }
  const h = await Harness.start(browser.path);
  t.after(() => h.close());
  await h.open();
  await h.deliver({ v: 1, type: 'records', scope: 'all', records: [{ ctl: 'snapshot', state: model.serialize() }] });
  let codexLookups = 0;
  const view = new MonitorView({}, {}, {
    client: { resolve: async target => target.class === 'subagent' ? targets.get(target.id) : null },
    session: () => ({ transcript: parentFile }),
    record: async (agent, id) => {
      if (id === codexChild) codexLookups++;
      return { format: agent, file: id === codexChild ? files.codex : files.unrelated };
    }
  });
  view.ready = true;
  let notify, response;
  t.after(() => view.thinking.stop());
  view.panel = { webview: { postMessage: message => {
    if (message.type === 'call-details') response = message;
    notify?.(message);
  } } };
  const inspector = () => h.eval("document.getElementById('inspector').innerText");
  const waitForInspector = value => h.eval(`new Promise(resolve => {
    const node = document.getElementById('inspector');
    const marker = ${JSON.stringify(value)};
    if (node.innerText.includes(marker)) return resolve(true);
    const finish = found => { clearTimeout(timeout); observer.disconnect(); resolve(found); };
    const observer = new MutationObserver(() => { if (node.innerText.includes(marker)) finish(true); });
    observer.observe(node, { childList: true, subtree: true });
    const timeout = setTimeout(() => finish(false), 3000);
  })`);
  const press = key => h.eval(`document.querySelector('[data-inspector-control="${key}"]').click()`);
  const select = async (id, type = 'session-content') => {
    await h.clearPosted();
    await h.eval(`Monitor3D.select(${JSON.stringify(id)}, 'scene')`);
    const watch = (await h.posted()).findLast(m => m.type === 'thinking');
    assert.deepEqual(watch?.target, { class: 'subagent', id });
    assert.equal(watch.immediate, true);
    const next = new Promise(resolve => { notify = message => { if (message.type === type) resolve(message); }; });
    await view.fromPage(watch);
    const message = await next;
    await h.deliver(message);
    return message;
  };
  const tool = async id => {
    await press('tools');
    const request = (await h.posted()).findLast(m => m.type === 'call-details');
    assert.equal(request.call, id);
    await view.fromPage(request);
    assert.equal(response.request, request.request);
    await h.deliver(response);
  };

  const claudeContent = await select('s:claude:' + claude + ':' + claudeChild);
  assert.match(await inspector(), /The report looks good\.[\s\S]*Read the sample report\./);
  assert.equal((await inspector()).match(/The report looks good\./g)?.length, 2, 'each reply appears once, even when its wording repeats');
  assert.doesNotMatch(await inspector(), /Parent-only|Sibling-only|most recent part/);
  await h.eval("window.selectedReadout = document.querySelector('.activity-session')");
  await h.deliver({ v: 1, type: 'records', scope: 'all', records: [{ v: 1, agent: 'claude', session: claude,
    sub: claudeChild, ws: 'example', ev: 'subagent.stop', t: Date.now() + 100, grade: 'exact', src: 'hook:Example' }] });
  assert.equal(await waitForInspector('Subagent · Claude · done'), true);
  assert.equal(await h.eval("window.selectedReadout === document.querySelector('.activity-session')"), true);
  await h.deliver({ v: 1, type: 'records', scope: 'all', records: [{ v: 1, agent: 'claude', session: claude,
    sub: claudeChild, ws: 'example', ev: 'subagent.start', type: 'Auditor', t: Date.now() + 200, grade: 'exact', src: 'hook:Example' }] });
  assert.equal(await waitForInspector('Auditor'), true);
  assert.match(await inspector(), /Auditor\s+The report looks good\./);
  await press('terminal');
  assert.match(await inspector(), /echo child-output[\s\S]*Output\s+child-output/);
  await tool('child-bash');
  assert.match(await inspector(), /echo child-output[\s\S]*Output\s+child-output/);

  await select('s:codex:' + codex + ':' + codexChild);
  await h.deliver(claudeContent);
  assert.match(await inspector(), /The notes are ready\.[\s\S]*Check the notes\./);
  assert.doesNotMatch(await inspector(), /PRIVATE CONTEXT|report/);
  await press('terminal');
  assert.match(await inspector(), /echo codex-child-output[\s\S]*Output\s+codex-child-output/);
  await tool('child-search');
  assert.match(await inspector(), /field notes[\s\S]*Search returned a sample/);
  assert.equal(codexLookups, 1, 'the selected subagent record also serves its tool details');

  await select('s:codex:' + codex + ':' + noRecord, 'thinking');
  assert.match(await inspector(), /No separate session record is available/);
  assert.doesNotMatch(await inspector(), /Unrelated thread message|The notes are ready/);
  assert.doesNotMatch(JSON.stringify(await h.eval('window.__states')), /Read the sample report|codex-child-output|field notes/);
  assert.deepEqual(h.errors, []);
});

test('the inspector shows commands, file changes, searches, questions and conversation from provider records', { timeout: 35000, skip: !browser.path && browser.why }, async t => {
  const bash = process.env.WYARDEN_TEST_BASH || (process.platform === 'win32'
    ? path.join(process.env.ProgramFiles || '', 'Git', 'bin', 'bash.exe') : '/bin/bash');
  const ranBash = path.isAbsolute(bash) && existsSync(bash);
  const output = ranBash ? execFileSync(bash, ['-c', command], { encoding: 'utf8', timeout: 5000, windowsHide: true }) : expected;
  assert.equal(output, expected);

  const codexItem = (id, fields, type = 'item_completed', thread = codex) => ({ type: 'event_msg', payload: {
    type, thread_id: thread, item: { type: 'CommandExecution', id, ...fields }
  } });
  const fileInput = { file_path: '/example/src/report.txt', content: 'hello <example>\n' };
  const otherFile = { file_path: '/example/src/notes.txt', content: 'notes in another file' };
  const writtenAt = '2026-12-01T04:05:08.000Z', editedAt = '2026-12-01T04:05:12.000Z';
  const edit = 'toolu_example_edit', web = 'toolu_example_web', ask = 'toolu_example_question', shell = 'toolu_example_shell';
  const question = 'Publish the draft or keep it private?';
  const search = 'harbour water quality report';
  const firstResult = { title: 'Sampling notes', url: 'https://example.invalid/report', snippet: 'Samples were collected on Tuesday.' };
  const filePatch = [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-hello <example>', '+The sampling report is ready.'] }];
  const use = (id, name, input) => claudeRecord('assistant', { type: 'tool_use', id, name, input });
  const result = (id, content, toolUseResult, timestamp) => ({ ...claudeRecord('user', { type: 'tool_result', tool_use_id: id, content }), toolUseResult, timestamp });
  const files = await fixtures(t, {
    codex: [
      codexItem(complete, { command: [bash, '-c', command] }, 'item_started'),
      codexItem(complete, { aggregated_output: output, process_id: 'internal-execution-id' }),
      codexItem(complete, { command: 'unrelated thread', aggregated_output: 'wrong' }, 'item_completed', 'different-session'),
      codexItem(hidden, { command: ['/bin/bash', '-lc', 'curl --token FIXTURE-SECRET'], aggregated_output: 'Authorization: Bearer FIXTURE-SECRET' }),
      codexItem(empty, { command: ['/bin/bash', '-lc', 'true'], aggregated_output: '' })
    ],
    claude: [
      claudeRecord('user', { type: 'text', text: 'Find the report and update the draft.' }),
      use(claudeCall, 'Write', fileInput), result(claudeCall, 'File written.', undefined, writtenAt),
      use('other-write', 'Write', otherFile), result('other-write', 'Notes written.', undefined, writtenAt),
      use(web, 'WebSearch', { query: search }),
      result(web, 'Links: ' + JSON.stringify([firstResult]) + '\n\nThe report describes a new sample.', { query: search, results: [firstResult] }),
      use(edit, 'Edit', { file_path: fileInput.file_path, description: 'Update the report summary',
        old_string: 'hello <example>', new_string: 'The sampling report is ready.' }),
      result(edit, 'File updated.', { filePath: fileInput.file_path, structuredPatch: filePatch }, editedAt),
      use(ask, 'AskUserQuestion', { questions: [{ question, options: [{ label: 'Keep it private' }, { label: 'Publish' }] }] }),
      result(ask, 'The user chose an option.', { answers: { [question]: 'Keep it private' } }),
      use(shell, 'Bash', { command }), result(shell, output, { stdout: output, stderr: '' }),
      claudeRecord('assistant', { type: 'text', text: 'I updated the draft and kept it private.' })
    ]
  });

  const model = M.create();
  let t0 = Date.parse('2026-12-01T04:05:06Z');
  const event = (agent, session, ev, fields) => ({ v: 1, agent, session, ws: 'example',
    ev, t: ++t0, grade: 'exact', src: 'hook:Example', ...fields });
  const bashEvent = (ev, fields) => event('codex', codex, ev, { tool: 'Bash', class: 'execute', ...fields });
  model.apply(event('codex', codex, 'session.start', { root: { name: 'example' }, title: 'Bash sample' }));
  for (const [call, ok, ms] of [[hidden, false, 5], [empty, true, 16], [missing, false, 10], [complete, true, 2790]]) {
    model.apply(bashEvent('tool.end', { call, ok, ms, ...(!ok && { error: 'tool_error' }) }));
  }
  model.apply(event('claude', claude, 'session.start', { root: { name: 'example' }, title: 'Write a report' }));
  model.apply(event('claude', claude, 'tool.start', { call: claudeCall, tool: 'Write', class: 'edit' }));
  model.apply(event('claude', claude, 'resource.touch', { call: claudeCall, kind: 'file', op: 'write', path: 'src/report.txt' }));
  model.apply(event('claude', claude, 'tool.end', { call: claudeCall, tool: 'Write', ok: true }));
  for (const [call, tool, cls, touch] of [
    [edit, 'Edit', 'edit', { kind: 'file', op: 'write', path: 'src/report.txt' }],
    [web, 'WebSearch', 'fetch', { kind: 'search', op: 'search' }],
    [ask, 'AskUserQuestion', 'ask']
  ]) {
    model.apply(event('claude', claude, 'tool.start', { call, tool, class: cls }));
    if (touch) model.apply(event('claude', claude, 'resource.touch', { call, ...touch }));
    model.apply(event('claude', claude, 'tool.end', { call, tool, ok: true }));
  }
  model.apply(event('claude', claude, 'resource.touch', { call: 'other-write', kind: 'file', op: 'write', path: 'src/notes.txt' }));
  const resource = model.nodes.get('r:claude:' + claude + ':file:src/report.txt');
  const notes = model.nodes.get('r:claude:' + claude + ':file:src/notes.txt');

  const h = await Harness.start(browser.path);
  t.after(() => h.close());
  await h.open();
  await h.deliver({ v: 1, type: 'records', scope: 'all', records: [{ ctl: 'snapshot', state: model.serialize() }] });
  await sleep(400);
  const view = new MonitorView({}, {}, {
    client: { resolve: async ({ id, class: cls }) => cls === 'file-history' ? { kind: 'file-history', agent: 'claude', session: claude,
      root: '/example', cwd: '/example', file: id === resource.id ? fileInput.file_path : otherFile.file_path }
      : id === 'a:codex:' + codex ? { kind: 'session', agent: 'codex', session: codex } : { kind: 'session', agent: 'claude', session: claude } },
    session: () => ({ transcript: files.claude }),
    record: async () => ({ file: files.codex })
  });
  view.ready = true;
  let reply, contentReady;
  t.after(() => view.thinking.stop());
  view.panel = { webview: { postMessage: message => {
    if (message.type === 'call-details' || message.type === 'file-history') reply = message;
    if (message.type === 'session-content') contentReady?.(message);
  } } };
  const readSelection = async call => {
    const request = (await h.posted()).findLast(message => message.type === 'call-details');
    assert.equal(request?.call, call);
    await view.fromPage(request);
    assert.equal(reply.request, request.request);
    await h.deliver(reply);
  };
  const readHistory = async file => {
    const request = (await h.posted()).findLast(message => message.type === 'file-history');
    assert.equal(request?.target, file.id);
    await view.fromPage(request);
    assert.equal(reply.request, request.request);
    await h.deliver(reply);
    return reply;
  };
  const inspector = () => h.eval("document.getElementById('inspector').innerText");
  const readout = () => h.eval("[...document.querySelectorAll('#inspector .activity-field')].map(el => [...el.children].map(n => n.textContent))");
  const pair = (input, output) => [['Command', input], ['Output', output]];
  const snapshot = name => process.env.WYARDEN_INSPECTOR_EVIDENCE
    ? h.screenshot(path.join(process.env.WYARDEN_INSPECTOR_EVIDENCE, name + '.png')) : undefined;
  const selectNode = id => h.eval(`Monitor3D.select(${JSON.stringify(id)}, 'scene')`);
  const press = key => h.eval(`document.querySelector('[data-inspector-control="${key}"]').click()`);
  async function clickNode(id) {
    const point = await h.eval(`(() => {
      const v = Monitor3D.view, rect = v.canvas.getBoundingClientRect();
      const hit = v.hit.find(row => row.id === ${JSON.stringify(id)});
      if (!hit || v.pick(hit.x, hit.y) !== hit.id) return null;
      return { x: rect.left + hit.x, y: rect.top + hit.y };
    })()`);
    assert.ok(point, 'the node can be clicked');
    await h.click(point.x, point.y);
    assert.equal(await h.eval('Monitor3D.state.selected'), id);
  }

  await clickNode('t:codex:' + codex + ':Bash');
  await readSelection(complete);
  assert.deepEqual(await readout(), pair(command, output));
  assert.doesNotMatch(await inspector(), /UTC|exec-[\da-f-]+|internal-execution-id|example-codex-session/);
  assert.equal(await h.eval("document.querySelectorAll('#inspector pre a, #inspector pre script').length"), 0);
  await snapshot('terminal-command');
  t.diagnostic(ranBash ? 'Executed Bash and checked the command and stdout after a headless 3D node click.'
    : 'Bash unavailable. The browser used synthetic stdout.');

  async function earlier(id, wanted) {
    await press('earlier');
    await readSelection(id);
    assert.deepEqual(await readout(), wanted);
    assert.doesNotMatch(await inspector(), /UTC|exec-[\da-f-]+|FIXTURE-SECRET/);
  }
  await earlier(missing, [['Input', 'Input not recorded.'], ['Result', 'Result not recorded.']]);
  await earlier(empty, pair('true', 'No output.'));
  await earlier(hidden, pair('Hidden because it may contain credentials.', 'Hidden because it may contain credentials.'));

  const start = bashEvent('tool.start', { call: running });
  const end = bashEvent('tool.end', { call: running, ok: true });
  await fs.appendFile(files.codex, jsonl([codexItem(running, { command: ['/bin/bash', '-lc', 'echo new'] }, 'item_started')]));
  await h.deliver({ v: 1, type: 'records', scope: 'all', records: [start] });
  // A clicked older row stays selected. Selecting the node again from another node follows the open call.
  await h.eval("Monitor3D.select('', 'model')");
  await h.eval(`Monitor3D.select(${JSON.stringify('t:codex:' + codex + ':Bash')}, 'model')`);
  await readSelection(running);
  assert.deepEqual(await readout(), [['Command', 'echo new'], ['Result', 'Result not recorded.']]);
  await fs.appendFile(files.codex, jsonl([codexItem(running, { aggregated_output: 'new\n' })]));
  await h.deliver({ v: 1, type: 'records', scope: 'all', records: [end] });
  await sleep(200);
  await readSelection(running);
  assert.deepEqual(await readout(), pair('echo new', 'new\n'));

  const stale = reply;
  await clickNode(resource.id);
  const staleFile = await readHistory(resource);
  await h.deliver(stale);
  assert.match(await inspector(), /report\.txt[\s\S]*Edit history[\s\S]*-hello <example>\s*\+The sampling report is ready\.[\s\S]*\+hello <example>/i);
  assert.deepEqual(await h.eval("[...document.querySelectorAll('#inspector time')].map(time => time.dateTime)"), [editedAt, writtenAt]);
  assert.doesNotMatch(await inspector(), /Update the report summary|File updated|File written|notes in another file|toolu_example_|Access feed|Earlier|Later/);
  await snapshot('file-change');
  await selectNode(notes.id);
  await readHistory(notes);
  await h.deliver(staleFile);
  assert.match(await inspector(), /notes\.txt[\s\S]*\+notes in another file/);
  assert.doesNotMatch(await inspector(), /report\.txt|The sampling report/);

  const liveAt = '2026-12-01T04:05:17.000Z';
  await h.clearPosted();
  await fs.appendFile(files.claude, jsonl([use('live-edit', 'Edit', { file_path: otherFile.file_path,
    old_string: otherFile.content, new_string: 'another edit' }), result('live-edit', 'Done', undefined, liveAt)]));
  await h.deliver({ v: 1, type: 'records', scope: 'all', records: [
    event('claude', claude, 'resource.touch', { call: 'live-edit', kind: 'file', op: 'write', path: 'src/notes.txt' })
  ] });
  await sleep(200);
  await readHistory(notes);
  assert.match(await inspector(), /\+another edit[\s\S]*Written[\s\S]*\+notes in another file/);
  assert.equal((await h.posted()).some(message => message.type === 'call-details'), false);

  await selectNode([...model.nodes.values()].find(n => n.cls === 'resource' && n.kind === 'context').id);
  await readSelection(web);
  assert.match(await inspector(), /Search query[\s\S]*harbour water quality report[\s\S]*The report describes a new sample/);
  assert.match(await inspector(), /Returned URLs[\s\S]*Sampling notes[\s\S]*https:\/\/example\.invalid\/report[\s\S]*Samples were collected on Tuesday/);
  assert.equal(await h.eval("document.querySelectorAll('#inspector .activity-url').length"), 1);
  await snapshot('web-search');

  await selectNode('t:claude:' + claude + ':AskUserQuestion');
  await readSelection(ask);
  assert.deepEqual(await readout(), [['Question', question], ['Answer', 'Keep it private']]);

  await selectNode('a:claude:' + claude);
  const watch = (await h.posted()).findLast(message => message.type === 'thinking');
  const sessionContent = new Promise(resolve => { contentReady = resolve; });
  view.fromPage(watch);
  await h.deliver(await sessionContent);
  assert.match(await inspector(), /I updated the draft and kept it private\.[\s\S]*Find the report and update the draft\./);
  await snapshot('conversation');
  await press('terminal');
  assert.deepEqual(await readout(), pair(command, output));
  assert.doesNotMatch(await inspector(), /UTC|exec-[\da-f-]+|toolu_example_/);
  assert.doesNotMatch(JSON.stringify(await h.eval('window.__states')), /hello from Bash|literal output|The sampling report is ready|another edit/);
  assert.deepEqual(h.errors, []);
});

test('subagentRecord resolves Gemini CLI, Antigravity, and Grok Build subagents and reads their conversation, terminal, and tools', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wyarden-subparity-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const writeJsonl = async (file, rows) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, jsonl(rows));
    return file;
  };

  // --- Gemini CLI: beside parentFile (<chats>/<parentId>/<subId>.jsonl and <chats>/<subId>.jsonl) + fallback ---
  const gemParent = '11111111-2222-4333-8444-555555555555';
  const gemSub = 'gem-sub-0001';
  const gemFlatSub = 'gem-sub-flat';
  const gemChats = path.join(root, '.gemini', 'tmp', 'proj-alpha', 'chats');
  const gemParentFile = await writeJsonl(path.join(gemChats, 'session-2026-12-01T10-00-11111111.jsonl'), [
    { id: 'p1', type: 'user', content: [{ text: 'Parent task' }] }
  ]);
  const gemSubFile = await writeJsonl(path.join(gemChats, gemParent, gemSub + '.jsonl'), [
    { id: 'm1', type: 'user', timestamp: '2026-12-01T10:01:00Z', content: [{ text: 'Inspect Gemini child files.' }] },
    { id: 'm2', type: 'gemini', timestamp: '2026-12-01T10:01:05Z', content: [{ text: 'Found two files.' }], toolCalls: [
      { id: 'gem-sh-1', name: 'run_shell_command', args: { command: 'echo gem-child-out', description: 'List' }, status: 'success', resultDisplay: 'gem-child-out\n' },
      { id: 'gem-rd-1', name: 'read_file', args: { file_path: '/example/child.txt' }, status: 'success', resultDisplay: 'child contents' }
    ] }
  ]);
  const gemFlatFile = await writeJsonl(path.join(gemChats, gemFlatSub + '.jsonl'), [
    { id: 'f1', type: 'gemini', content: [{ text: 'Flat sibling subagent.' }] }
  ]);

  const gemDirect = await subagentRecord(gemParentFile, 'gemini', gemSub, { parentSession: gemParent, home: root, env: {} });
  assert.deepEqual(gemDirect, { file: gemSubFile, session: gemSub, sub: gemSub, format: 'gemini' });
  const gemFlat = await subagentRecord(gemParentFile, 'gemini', gemFlatSub, { parentSession: gemParent, home: root, env: {} });
  assert.deepEqual(gemFlat, { file: gemFlatFile, session: gemFlatSub, sub: gemFlatSub, format: 'gemini' });
  const gemFallback = await subagentRecord({ agent: 'gemini', session: gemParent, sub: gemSub }, undefined, undefined, { home: root, env: {} });
  assert.deepEqual(gemFallback, { file: gemSubFile, session: gemSub, sub: gemSub, format: 'gemini' });

  const gemContent = await readSession(gemDirect.file, { agent: 'gemini', session: gemDirect.session });
  assert.deepEqual(gemContent.messages.map(m => m.text), ['Found two files.', 'Inspect Gemini child files.']);
  assert.deepEqual(gemContent.commands.map(c => [c.command, c.output]), [['echo gem-child-out', 'gem-child-out\n']]);
  assert.deepEqual(gemContent.tools.map(x => [x.call, x.tool]), [['gem-rd-1', 'read_file']]);
  const gemCall = await readCall(gemDirect.file, { agent: 'gemini', session: gemDirect.session, sub: gemDirect.sub, call: 'gem-rd-1' });
  assert.equal(gemCall.output, 'child contents');
  assert.match(gemCall.input, /child\.txt/);

  // --- Antigravity: sibling under same brain root + fallback ---
  const agyParent = '22222222-3333-4444-8555-666666666666';
  const agySub = '33333333-4444-4555-8666-777777777777';
  const agyBrain = path.join(root, '.gemini', 'antigravity-cli', 'brain');
  const agyParentFile = await writeJsonl(path.join(agyBrain, agyParent, '.system_generated', 'logs', 'transcript_full.jsonl'), [
    { type: 'USER_INPUT', step_index: 0, content: 'Parent prompt' }
  ]);
  await writeJsonl(path.join(agyBrain, agySub, '.system_generated', 'logs', 'transcript.jsonl'), [
    { type: 'USER_INPUT', step_index: 0, content: 'Truncated copy' }
  ]);
  const agySubFile = await writeJsonl(path.join(agyBrain, agySub, '.system_generated', 'logs', 'transcript_full.jsonl'), [
    { type: 'USER_INPUT', step_index: 0, created_at: '2026-12-01T10:02:00Z', content: 'Audit Antigravity child.' },
    { type: 'PLANNER_RESPONSE', step_index: 1, created_at: '2026-12-01T10:02:05Z', content: 'Audit complete.', tool_calls: [
      { name: 'run_command', args: { CommandLine: 'echo agy-child-out', Description: 'Check' } },
      { name: 'read_file', args: { Path: '/example/agy.txt' } }
    ] },
    { type: 'GENERIC', source: 'MODEL', step_index: 2, content: 'agy-child-out\n' },
    { type: 'GENERIC', source: 'MODEL', step_index: 3, content: 'agy file body' }
  ]);

  const agySibling = await subagentRecord(agyParentFile, 'antigravity', agySub, { home: root, env: {} });
  assert.deepEqual(agySibling, { file: agySubFile, session: agySub, sub: agySub, format: 'antigravity' });
  const agyFallback = await subagentRecord(null, 'antigravity', agySub, { parentSession: agyParent, home: root, env: {} });
  assert.deepEqual(agyFallback, { file: agySubFile, session: agySub, sub: agySub, format: 'antigravity' });

  const agyContent = await readSession(agySibling.file, { agent: 'antigravity', session: agySibling.session });
  assert.deepEqual(agyContent.messages.map(m => m.text), ['Audit complete.', 'Audit Antigravity child.']);
  assert.deepEqual(agyContent.commands.map(c => [c.command, c.output]), [['echo agy-child-out', 'agy-child-out\n']]);
  assert.deepEqual(agyContent.tools.map(x => [x.call, x.tool]), [['step-3', 'read_file']]);
  const agyCall = await readCall(agySibling.file, { agent: 'antigravity', session: agySibling.session, sub: agySibling.sub, call: 'step-3' });
  assert.equal(agyCall.output, 'agy file body');
  assert.match(agyCall.input, /agy\.txt/);

  // --- Grok Build: sibling under same sessions root + fallback ---
  const grokParent = '44444444-5555-4666-8777-888888888888';
  const grokSub = '55555555-6666-4777-8888-999999999999';
  const grokSessions = path.join(root, '.grok', 'sessions');
  const grokParentFile = await writeJsonl(path.join(grokSessions, 'proj-a', grokParent, 'updates.jsonl'), [
    { method: 'session/update', params: { sessionId: grokParent, update: { sessionUpdate: 'user_message_chunk', content: { text: 'Parent Grok' } } } }
  ]);
  const grokSubFile = await writeJsonl(path.join(grokSessions, 'proj-a', grokSub, 'updates.jsonl'), [
    { method: 'session/update', params: { sessionId: grokSub, _meta: { promptId: 'p1', agentTimestampMs: 1700000001000 },
      update: { sessionUpdate: 'user_message_chunk', content: { text: 'Inspect Grok child.' } } } },
    { method: 'session/update', params: { sessionId: grokSub, _meta: { promptId: 'p1', agentTimestampMs: 1700000002000 },
      update: { sessionUpdate: 'agent_message_chunk', content: { text: 'Grok child ready.' } } } },
    { method: 'session/update', params: { sessionId: grokSub, update: {
      sessionUpdate: 'tool_call', toolCallId: 'grok-sh-1', kind: 'execute', _meta: { 'x.ai/tool': { name: 'run_terminal_command' } },
      title: 'Run check', rawInput: { command: 'echo grok-child-out' }
    } } },
    { method: 'session/update', params: { sessionId: grokSub, update: {
      sessionUpdate: 'tool_call_update', toolCallId: 'grok-sh-1', rawOutput: { stdout: 'grok-child-out\n' }
    } } }
  ]);

  const grokSibling = await subagentRecord(grokParentFile, 'grok', grokSub, { home: root, env: {} });
  assert.deepEqual(grokSibling, { file: grokSubFile, session: grokSub, sub: grokSub, format: 'grok' });
  const grokFallback = await subagentRecord({ agent: 'grok', session: grokParent, sub: grokSub }, undefined, undefined, { home: root, env: {} });
  assert.deepEqual(grokFallback, { file: grokSubFile, session: grokSub, sub: grokSub, format: 'grok' });

  const grokContent = await readSession(grokSibling.file, { agent: 'grok', session: grokSibling.session });
  assert.deepEqual(grokContent.messages.map(m => m.text), ['Grok child ready.', 'Inspect Grok child.']);
  assert.deepEqual(grokContent.commands.map(c => [c.command, c.output]), [['echo grok-child-out', 'grok-child-out\n']]);
  const grokCall = await readCall(grokSibling.file, { agent: 'grok', session: grokSibling.session, sub: grokSibling.sub, call: 'grok-sh-1' });
  assert.equal(grokCall.input, 'echo grok-child-out');
  assert.equal(grokCall.output, 'grok-child-out\n');
});

test('subagentRecord refuses path traversal, invalid ids, same parent/sub, non-local paths, and symlink escapes', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wyarden-subsec-'));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'wyarden-subout-'));
  t.after(() => Promise.all([
    fs.rm(root, { recursive: true, force: true }),
    fs.rm(outside, { recursive: true, force: true })
  ]));

  const parentId = '11111111-2222-4333-8444-555555555555';
  const escapeSub = '99999999-8888-4777-8666-555555555555';
  const gemChats = path.join(root, '.gemini', 'tmp', 'proj', 'chats');
  const gemParentFile = path.join(gemChats, 'session-2026-12-01T10-00-11111111.jsonl');
  const agyBrain = path.join(root, '.gemini', 'antigravity-cli', 'brain');
  const agyParentFile = path.join(agyBrain, parentId, '.system_generated', 'logs', 'transcript_full.jsonl');
  const grokSessions = path.join(root, '.grok', 'sessions');
  const grokParentFile = path.join(grokSessions, 'proj', parentId, 'updates.jsonl');
  for (const f of [gemParentFile, agyParentFile, grokParentFile]) {
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f, '{}\n');
  }

  for (const bad of ['../escape', '..', '.', 'a/b', 'a\\b', 'bad.id', 'bad id', '', null, undefined]) {
    for (const [agent, pFile] of [['gemini', gemParentFile], ['antigravity', agyParentFile], ['grok', grokParentFile]]) {
      assert.equal(await subagentRecord(pFile, agent, bad, { parentSession: parentId, home: root, env: {} }), null, agent + ' bad sub ' + bad);
      assert.equal(await subagentRecord(pFile, agent, escapeSub, { parentSession: bad, home: root, env: {} }), null, agent + ' bad parent ' + bad);
    }
  }
  assert.equal(await subagentRecord(gemParentFile, 'gemini', parentId, { parentSession: parentId, home: root, env: {} }), null);
  assert.equal(await subagentRecord(agyParentFile, 'antigravity', parentId, { home: root, env: {} }), null);
  assert.equal(await subagentRecord(grokParentFile, 'grok', parentId, { home: root, env: {} }), null);
  assert.equal(await subagentRecord('\\\\server\\share\\session.jsonl', 'gemini', escapeSub, { home: root, env: {} }), null);
  assert.equal(await subagentRecord('relative/session.jsonl', 'gemini', escapeSub, { home: root, env: {} }), null);

  // Symlink / junction escape attempts.
  await fs.mkdir(path.join(outside, '.system_generated', 'logs'), { recursive: true });
  await fs.writeFile(path.join(outside, '.system_generated', 'logs', 'transcript_full.jsonl'), '{}\n');
  await fs.writeFile(path.join(outside, 'updates.jsonl'), '{}\n');
  await fs.writeFile(path.join(outside, escapeSub + '.jsonl'), '{}\n');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  let linked = true;
  try {
    await fs.symlink(outside, path.join(gemChats, parentId), linkType);
    await fs.symlink(outside, path.join(agyBrain, escapeSub), linkType);
    await fs.symlink(outside, path.join(grokSessions, 'proj', escapeSub), linkType);
  } catch { linked = false; }
  if (linked) {
    assert.equal(await subagentRecord(gemParentFile, 'gemini', escapeSub, { parentSession: parentId, home: root, env: {} }), null);
    assert.equal(await subagentRecord(agyParentFile, 'antigravity', escapeSub, { parentSession: parentId, home: root, env: {} }), null);
    assert.equal(await subagentRecord(grokParentFile, 'grok', escapeSub, { parentSession: parentId, home: root, env: {} }), null);
  }
});

test('Antigravity invoke_subagent and parentConversationId emit clean subagent events without leaking prompts', () => {
  const WORK = 'C:\\fixture\\workspace';
  const PARENT = '33c64cec-7651-4f4c-87a0-66883b3b263a';
  const CHILD = '99c64cec-7651-4f4c-87a0-66883b3b263b';
  const CHILD2 = '88c64cec-7651-4f4c-87a0-66883b3b263c';
  const SECRET = 'SUPER_SECRET_SUBAGENT_PROMPT_9911';
  const rootOf = cwd => ({ root: cwd, real: cwd, ws: contract.wsKey(cwd), name: contract.flavour(cwd).basename(cwd) });
  const monitor = createNormaliser({ adapters: [antigravityProvider.createAdapter()], rootInfo: rootOf });
  const model = M.create();
  const base = (hookEventName, extra = {}) => ({
    hookEventName, conversationId: PARENT, workspacePaths: [WORK], cwd: WORK,
    lastUserInput: SECRET, ...extra
  });
  const feed = (payload, t) => {
    const out = monitor.feed(payload, { t, route: 'antigravity', source: 'hook' });
    assert.ok(out, 'router accepted ' + payload.hookEventName);
    for (const e of out.events) model.apply(e);
    return out;
  };

  feed(base('SessionStart', { modelName: 'fixture-model' }), 1000);
  const pre = feed(base('PreToolUse', {
    stepIdx: 4,
    toolCall: { name: 'invoke_subagent', args: { Role: 'Codebase Researcher', TypeName: 'research', Prompt: SECRET } }
  }), 1010);
  assert.deepEqual(pre.events.map(e => [e.ev, e.class]), [['tool.start', 'agent']]);

  const post = feed(base('PostToolUse', {
    stepIdx: 4,
    toolCall: { name: 'invoke_subagent' },
    toolOutput: { conversationId: CHILD, text: SECRET }
  }), 1020);
  assert.deepEqual(post.events.map(e => [e.ev, e.sub, e.type, e.parentCall]), [
    ['tool.end', undefined, undefined, undefined],
    ['subagent.start', CHILD, 'Codebase Researcher', 'step-4']
  ]);

  // toolResponse.conversationId with unsafe role (path) hashes role safely; invalid child id emits no subagent event.
  const post2 = feed(base('PostToolUse', {
    stepIdx: 5,
    toolCall: { name: 'invoke_subagent', args: { Role: 'C:\\secret\\' + SECRET, Prompt: SECRET } },
    toolResponse: { conversationId: CHILD2 }
  }), 1025);
  const sub2 = post2.events.find(e => e.ev === 'subagent.start');
  assert.equal(sub2.sub, CHILD2);
  assert.match(sub2.type, /^unnamed-[0-9a-f]{6}$/);

  const badChild = feed(base('PostToolUse', {
    stepIdx: 6,
    toolCall: { name: 'invoke_subagent' },
    subagentConversationId: '../escape'
  }), 1028);
  assert.equal(badChild.events.some(e => e.ev.startsWith('subagent.')), false);

  // Child conversation hooks carrying parentConversationId route under parent session.
  const childStart = feed(base('SessionStart', { conversationId: CHILD, parentConversationId: PARENT, role: 'Auditor' }), 1030);
  assert.equal(childStart.session, PARENT);
  assert.deepEqual(childStart.events.map(e => [e.ev, e.sub, e.type]), [['subagent.start', CHILD, 'Auditor']]);

  const childTool = feed(base('PreToolUse', {
    conversationId: CHILD, parentConversationId: PARENT, stepIdx: 1,
    toolCall: { name: 'read_file', args: { Path: WORK + '\\a.txt' } }
  }), 1035);
  assert.equal(childTool.events[0].by, CHILD);

  const childStop = feed(base('Stop', {
    conversationId: CHILD, parentConversationId: PARENT, executionNum: 0, fullyIdle: true, terminationReason: 'model_stop'
  }), 1050);
  assert.equal(childStop.session, PARENT);
  assert.deepEqual(childStop.events.map(e => [e.ev, e.sub]), [['subagent.stop', CHILD]]);
  assert.equal(model.nodes.get('s:antigravity:' + PARENT + ':' + CHILD).status, 'done');

  const dumped = JSON.stringify([pre, post, post2, badChild, childStart, childTool, childStop]);
  assert.ok(!dumped.includes(SECRET), 'prompt or private output must never leak');
});

test('Gemini CLI invoke_agent and subagent_id emit clean subagent.start and subagent.stop without leaking prompts', () => {
  const WORK = 'C:\\fixture\\birds';
  const SID = '5e0c1d2a-3b4c-4d5e-8f60-718293a4b5c6';
  const SUB = 'sub-gemini-42';
  const SECRET = 'SECRET_GEMINI_SUBAGENT_PROMPT_8822';
  const START = 1800000000000;
  const iso = ms => new Date(ms).toISOString();
  const rootOf = cwd => ({ root: cwd, real: cwd, ws: contract.wsKey(cwd), name: contract.flavour(cwd).basename(cwd) });
  const monitor = createNormaliser({ adapters: [geminiProvider.createAdapter()], rootInfo: rootOf });
  const model = M.create();
  const feed = (event, fields, at) => {
    const out = monitor.feed({
      session_id: SID, transcript_path: 'C:\\private\\session.jsonl', cwd: WORK,
      hook_event_name: event, timestamp: iso(at), ...fields
    }, { t: at, route: 'gemini', source: 'hook' });
    assert.ok(out, 'router accepted ' + event);
    for (const e of out.events) model.apply(e);
    return out;
  };

  feed('SessionStart', { source: 'startup' }, START);
  feed('BeforeAgent', { prompt: SECRET }, START + 10);

  // invoke_agent with explicit agent_id and agent_name
  const before = feed('BeforeTool', {
    tool_name: 'invoke_agent',
    tool_input: { agent_id: SUB, agent_name: 'Code Auditor', prompt: SECRET }
  }, START + 20);
  const startEv = before.events.find(e => e.ev === 'subagent.start');
  assert.equal(startEv.sub, SUB);
  assert.equal(startEv.type, 'Code Auditor');
  assert.equal(startEv.parentCall, before.events[0].call);
  assert.equal(model.nodes.get('s:gemini:' + SID + ':' + SUB).status, 'working');

  const after = feed('AfterTool', {
    tool_name: 'invoke_agent',
    tool_input: { agent_id: SUB, agent_name: 'Code Auditor', prompt: SECRET },
    tool_response: { llmContent: SECRET }
  }, START + 95);
  const stopEv = after.events.find(e => e.ev === 'subagent.stop');
  assert.deepEqual([stopEv.sub, stopEv.type, stopEv.ms], [SUB, 'Code Auditor', 75]);
  assert.equal(model.nodes.get('s:gemini:' + SID + ':' + SUB).status, 'done');

  // invoke_agent with no id falls back to callId, unsafe name is hashed, and no prompt leaks.
  const fallbackBefore = feed('BeforeTool', {
    tool_name: 'invoke_agent',
    tool_input: { name: 'C:\\private\\' + SECRET, prompt: SECRET }
  }, START + 100);
  const fbStart = fallbackBefore.events.find(e => e.ev === 'subagent.start');
  assert.equal(fbStart.sub, fallbackBefore.events[0].call);
  assert.match(fbStart.type, /^unnamed-[0-9a-f]{6}$/);

  const fallbackAfter = feed('AfterTool', {
    tool_name: 'invoke_agent',
    tool_input: { name: 'C:\\private\\' + SECRET, prompt: SECRET },
    tool_response: {}
  }, START + 140);
  const fbStop = fallbackAfter.events.find(e => e.ev === 'subagent.stop');
  assert.equal(fbStop.sub, fbStart.sub);
  assert.equal(fbStop.ms, 40);

  // Payload carrying subagent_id on a tool also emits subagent.start / subagent.stop cleanly.
  const taggedBefore = feed('BeforeTool', {
    subagent_id: 'sub-tagged-7',
    tool_name: 'read_file',
    tool_input: { file_path: WORK + '\\notes.md' }
  }, START + 150);
  assert.equal(taggedBefore.events.find(e => e.ev === 'subagent.start').sub, 'sub-tagged-7');
  const taggedAfter = feed('AfterTool', {
    subagent_id: 'sub-tagged-7',
    tool_name: 'read_file',
    tool_input: { file_path: WORK + '\\notes.md' },
    tool_response: {}
  }, START + 170);
  assert.equal(taggedAfter.events.find(e => e.ev === 'subagent.stop').sub, 'sub-tagged-7');

  const dumped = JSON.stringify([before, after, fallbackBefore, fallbackAfter, taggedBefore, taggedAfter]);
  assert.ok(!dumped.includes(SECRET), 'prompt or response text must never leak');
});
