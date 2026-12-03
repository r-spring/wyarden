'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readCall } = require('../lib/call-details.js');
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
  const edit = 'toolu_example_edit', web = 'toolu_example_web', ask = 'toolu_example_question', shell = 'toolu_example_shell';
  const question = 'Publish the draft or keep it private?';
  const search = 'harbour water quality report';
  const firstResult = { title: 'Sampling notes', url: 'https://example.invalid/report', snippet: 'Samples were collected on Tuesday.' };
  const filePatch = [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-hello <example>', '+The sampling report is ready.'] }];
  const use = (id, name, input) => claudeRecord('assistant', { type: 'tool_use', id, name, input });
  const result = (id, content, toolUseResult) => ({ ...claudeRecord('user', { type: 'tool_result', tool_use_id: id, content }), toolUseResult });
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
      use(claudeCall, 'Write', fileInput), result(claudeCall, 'File written.'),
      use(web, 'WebSearch', { query: search }),
      result(web, 'Links: ' + JSON.stringify([firstResult]) + '\n\nThe report describes a new sample.', { query: search, results: [firstResult] }),
      use(edit, 'Edit', { file_path: fileInput.file_path, description: 'Update the report summary',
        old_string: 'hello <example>', new_string: 'The sampling report is ready.' }),
      result(edit, 'File updated.', { filePath: fileInput.file_path, structuredPatch: filePatch }),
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
  const resource = [...model.nodes.values()].find(n => n.cls === 'resource' && n.kind === 'file');

  const h = await Harness.start(browser.path);
  t.after(() => h.close());
  await h.open();
  await h.deliver({ v: 1, type: 'records', scope: 'all', records: [{ ctl: 'snapshot', state: model.serialize() }] });
  await sleep(400);
  const view = new MonitorView({}, {}, {
    client: { resolve: async ({ id }) => id === 'a:codex:' + codex ? { kind: 'session', agent: 'codex', session: codex }
      : { kind: 'session', agent: 'claude', session: claude } },
    session: () => ({ transcript: files.claude }),
    record: async () => ({ file: files.codex })
  });
  view.ready = true;
  let reply, contentReady;
  t.after(() => view.thinking.stop());
  view.panel = { webview: { postMessage: message => {
    if (message.type === 'call-details') reply = message;
    if (message.type === 'session-content') contentReady?.(message);
  } } };
  const readSelection = async call => {
    const request = (await h.posted()).findLast(message => message.type === 'call-details');
    assert.equal(request?.call, call);
    await view.fromPage(request);
    assert.equal(reply.request, request.request);
    await h.deliver(reply);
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
  assert.doesNotMatch(await inspector(), /UTC|\d{2}:\d{2}:\d{2}|exec-[\da-f-]+|internal-execution-id|example-codex-session/);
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
  await readSelection(edit);
  await h.deliver(stale);
  assert.match(await inspector(), /Update the report summary[\s\S]*report\.txt[\s\S]*-hello <example>[\s\S]*\+The sampling report is ready\./);
  assert.doesNotMatch(await inspector(), /UTC|example-claude-session|toolu_example_|Access feed/);
  await snapshot('file-change');
  await earlier(claudeCall, [['File', fileInput.file_path], ['Written content', fileInput.content], ['Response', 'File written.']]);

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
  assert.doesNotMatch(JSON.stringify(await h.eval('window.__states')), /hello from Bash|literal output|File written/);
  assert.deepEqual(h.errors, []);
});
