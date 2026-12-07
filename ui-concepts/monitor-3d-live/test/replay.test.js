// lib/replay.js: the ended sessions on disk across all 5 providers, named by their records' titles;
// and each replayed as the hub's events under the same strict privacy boundary.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const replay = require('../lib/replay.js');
const { listRecent, readReplay } = replay;
const { MonitorView } = require('../lib/view.js');
const M = require('../media/model.js');
const fx = require('./fixtures/replay-record.js');

const jsonl = rows => rows.map(r => JSON.stringify(r)).join('\n') + '\n';

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function validateModel(events) {
  const model = M.create();
  for (const e of events) {
    M.validate(e);
    model.apply(e);
  }
  return model;
}

test('the recent list: newest first, named by the record\'s title or else its folder, never its prompt; a live session is left out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyr-'));
  try {
    const a = fx.write(dir);
    const other = '11111111-2222-4333-8444-555555555555';
    const b = fx.write(dir, other, 'second');
    fs.writeFileSync(b.file, fs.readFileSync(b.file, 'utf8').replace(/\{"type":"ai-title".*\n$/, '') + JSON.stringify({ type: 'custom-title', customTitle: 'Renamed by its owner', sessionId: other }) + '\n');
    fs.utimesSync(a.file, new Date(a.t1 + 60000), new Date(a.t1 + 60000));
    fs.utimesSync(b.file, new Date(a.t1 + 120000), new Date(a.t1 + 120000));
    fs.writeFileSync(path.join(path.dirname(a.file), 'not-a-session.jsonl'), '{}\n');
    const list = await listRecent({ dirs: [a.config], live: new Set() });
    assert.deepEqual(list.map(r => [r.session, r.title, r.folder, r.started]), [[other, 'Renamed by its owner', 'second', a.t1], [a.session, 'Fix the invented bug', 'proj', a.t1]]);
    assert.ok(!JSON.stringify(list).includes('invented prompt'));
    assert.deepEqual((await listRecent({ dirs: [a.config], live: new Set([other]) })).map(r => r.session), [a.session], 'a live session is not offered');
    assert.deepEqual(await listRecent({ dirs: [path.join(dir, 'missing')], live: new Set() }), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a replay: the hub\'s own events with the record\'s times, the model it names, a failed call, and no result text', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyr-'));
  try {
    const { file, session, t1 } = fx.write(dir);
    const { events, cut } = await readReplay(file, session);
    assert.equal(cut, false);
    const starts = events.filter(e => e.ev === 'tool.start'), ends = events.filter(e => e.ev === 'tool.end');
    assert.deepEqual(starts.map(e => [e.tool, e.t]), [['Read', t1 + 1000], ['Bash', t1 + 4000]]);
    assert.deepEqual(ends.map(e => [e.tool, e.ok, e.t]), [['Read', true, t1 + 2000], ['Bash', false, t1 + 9000]]);
    assert.ok(events.some(e => e.ev === 'session.info' && e.model === 'claude-opus-5-5'), 'the model the record names');
    assert.ok(events.every(e => e.agent === 'claude' && e.session === session && e.grade === 'derived'));
    assert.ok(!JSON.stringify(events).includes('SECRET'), 'no result text');
    await assert.rejects(readReplay('relative.jsonl', session));
    await assert.rejects(readReplay(file, 'not a session id'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Claude Code replay merges sibling subagent transcripts chronologically with parent events', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyr-sub-'));
  try {
    const cwd = path.join(dir, 'proj');
    const noteFile = path.join(cwd, 'notes.txt');
    const subFile = path.join(cwd, 'sub.txt');
    writeFile(noteFile, 'notes');
    writeFile(subFile, 'sub');
    const session = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const subId = 'sub01';
    const wfSubId = 'wf02';
    const t0 = Date.parse('2026-06-01T10:00:00.000Z');
    const at = s => new Date(t0 + s * 1000).toISOString();
    const row = (s, type, blocks, extra = {}) => Object.assign({ sessionId: session, cwd, timestamp: at(s), type, message: { content: blocks } }, extra);

    const parentFile = path.join(dir, 'config', 'projects', 'proj', session + '.jsonl');
    writeFile(parentFile, jsonl([
      row(1, 'assistant', [{ type: 'tool_use', id: 'toolu_agent', name: 'Agent', input: { description: 'SECRET_AGENT_DESC', prompt: 'SECRET_AGENT_PROMPT' } }]),
      row(10, 'user', [{ type: 'tool_result', tool_use_id: 'toolu_agent', content: 'SECRET_AGENT_RESULT' }]),
      row(12, 'assistant', [{ type: 'tool_use', id: 'toolu_after', name: 'Read', input: { file_path: noteFile } }]),
      row(13, 'user', [{ type: 'tool_result', tool_use_id: 'toolu_after', content: 'SECRET_AFTER_RESULT' }])
    ]));

    const subDir = path.join(path.dirname(parentFile), session, 'subagents');
    writeFile(path.join(subDir, 'agent-' + subId + '.meta.json'), JSON.stringify({ agentType: 'Explore', toolUseId: 'toolu_agent', finished: true }));
    writeFile(path.join(subDir, 'agent-' + subId + '.jsonl'), jsonl([
      row(3, 'assistant', [{ type: 'tool_use', id: 'toolu_s1', name: 'Read', input: { file_path: subFile } }], { isSidechain: true, agentId: subId }),
      row(4, 'user', [{ type: 'tool_result', tool_use_id: 'toolu_s1', content: 'SECRET_SUB_RESULT' }], { isSidechain: true, agentId: subId }),
      row(5, 'assistant', [{ type: 'tool_use', id: 'toolu_s2', name: 'mcp__docs__lookup', input: { path: noteFile, secret: 'SECRET_SUB_MCP' } }], { isSidechain: true, agentId: subId }),
      row(6, 'user', [{ type: 'tool_result', tool_use_id: 'toolu_s2', content: 'SECRET_MCP_OUT' }], { isSidechain: true, agentId: subId })
    ]));

    // Also test a workflow subagent under subagents/workflows/<run>/agent-*.jsonl
    const wfDir = path.join(subDir, 'workflows', 'run-1');
    writeFile(path.join(wfDir, 'agent-' + wfSubId + '.meta.json'), JSON.stringify({ agentType: 'Reviewer', finished: true }));
    writeFile(path.join(wfDir, 'agent-' + wfSubId + '.jsonl'), jsonl([
      row(7, 'assistant', [{ type: 'tool_use', id: 'toolu_w1', name: 'Read', input: { file_path: noteFile } }], { isSidechain: true, agentId: wfSubId }),
      row(8, 'user', [{ type: 'tool_result', tool_use_id: 'toolu_w1', content: 'SECRET_WF_OUT' }], { isSidechain: true, agentId: wfSubId })
    ]));

    const { events, cut } = await readReplay(parentFile, session);
    assert.equal(cut, false);
    validateModel(events);

    // Check chronological ordering (non-decreasing timestamps)
    for (let i = 1; i < events.length; i++) {
      assert.ok(events[i].t >= events[i - 1].t, 'events are in chronological order at index ' + i);
    }

    const subStart = events.find(e => e.ev === 'subagent.start' && e.sub === subId);
    const subStop = events.find(e => e.ev === 'subagent.stop' && e.sub === subId);
    assert.ok(subStart, 'emits subagent.start for direct subagent');
    assert.equal(subStart.type, 'Explore');
    assert.equal(subStart.parentCall, 'toolu_agent', 'links subagent to parent Agent call');
    assert.equal(subStart.t, t0 + 3000);
    assert.ok(subStop, 'emits subagent.stop for direct subagent');
    assert.equal(subStop.t, t0 + 6000);

    const subRead = events.find(e => e.ev === 'tool.start' && e.call === 'toolu_s1');
    const subTouch = events.find(e => e.ev === 'resource.touch' && e.call === 'toolu_s1');
    const subMcp = events.find(e => e.ev === 'mcp.start' && e.call === 'toolu_s2');
    assert.equal(subRead?.by, subId, 'subagent tool.start is attributed to subagent');
    assert.equal(subTouch?.by, subId, 'subagent resource.touch is attributed to subagent');
    assert.equal(subTouch?.path, 'sub.txt');
    assert.equal(subMcp?.by, subId, 'subagent mcp.start is attributed to subagent');
    assert.equal(subMcp?.server, 'docs');
    assert.equal(subMcp?.tool, 'lookup');

    // Workflow subagent merged too
    assert.ok(events.some(e => e.ev === 'subagent.start' && e.sub === wfSubId && e.type === 'Reviewer'));
    assert.ok(events.some(e => e.ev === 'tool.start' && e.call === 'toolu_w1' && e.by === wfSubId));
    assert.ok(events.some(e => e.ev === 'subagent.stop' && e.sub === wfSubId));

    // Parent Agent start came before subagent start, and subagent stop came before parent Agent end
    const idxAgentStart = events.findIndex(e => e.ev === 'tool.start' && e.call === 'toolu_agent');
    const idxSubStart = events.indexOf(subStart);
    const idxSubStop = events.indexOf(subStop);
    const idxAgentEnd = events.findIndex(e => e.ev === 'tool.end' && e.call === 'toolu_agent');
    assert.ok(idxAgentStart < idxSubStart && idxSubStart < idxSubStop && idxSubStop < idxAgentEnd);

    // No secret text leaked from parent or subagents
    assert.ok(!JSON.stringify(events).includes('SECRET_'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('multi-provider listRecent discovers Claude, Codex, Grok Build, Antigravity, and Gemini CLI newest first with live filtering', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyr-multi-list-'));
  try {
    const t0 = Date.parse('2026-07-01T12:00:00.000Z');
    const proj = path.join(dir, 'workspace', 'demo-app');
    fs.mkdirSync(proj, { recursive: true });

    // 1. Claude
    const claudeFx = fx.write(path.join(dir, 'claude-root'), '11111111-1111-4111-8111-111111111111', 'claude-proj');
    fs.utimesSync(claudeFx.file, new Date(t0 + 10000), new Date(t0 + 10000));

    // 2. Codex
    const codexHome = path.join(dir, 'codex');
    const codexId = '22222222-2222-4222-8222-222222222222';
    const codexFile = writeFile(
      path.join(codexHome, 'sessions', '2026', '07', '01', 'rollout-2026-07-01T12-00-00-' + codexId + '.jsonl'),
      jsonl([
        { type: 'session_meta', timestamp: new Date(t0 + 2000).toISOString(), payload: { id: codexId, cwd: proj } },
        { type: 'response_item', timestamp: new Date(t0 + 3000).toISOString(), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'CODEX_PROMPT_SECRET' }] } }
      ])
    );
    writeFile(path.join(codexHome, 'session_index.jsonl'), jsonl([{ id: codexId, thread_name: 'Refactor Codex parser' }]));
    fs.utimesSync(codexFile, new Date(t0 + 20000), new Date(t0 + 20000));

    // 3. Grok Build
    const grokHome = path.join(dir, 'grok');
    const grokId = 'grok-sess-3333';
    const grokDir = path.join(grokHome, 'sessions', encodeURIComponent(proj), grokId);
    const grokFile = writeFile(
      path.join(grokDir, 'updates.jsonl'),
      jsonl([
        { method: 'session/update', params: { sessionId: grokId, _meta: { agentTimestampMs: t0 + 3000 }, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'GROK_PROMPT_SECRET' } } } }
      ])
    );
    writeFile(path.join(grokDir, 'summary.json'), JSON.stringify({ title: 'Audit Grok hooks', cwd: proj, current_model_id: 'grok-code-1' }));
    fs.utimesSync(grokFile, new Date(t0 + 30000), new Date(t0 + 30000));

    // 4. Antigravity
    const agyHome = path.join(dir, 'agy', '.gemini');
    const agyId = 'agy-conv-4444';
    const agyFile = writeFile(
      path.join(agyHome, 'antigravity-cli', 'brain', agyId, '.system_generated', 'logs', 'transcript_full.jsonl'),
      jsonl([
        { type: 'USER_INPUT', step_index: 0, created_at: new Date(t0 + 4000).toISOString(), content: 'AGY_PROMPT_SECRET', cwd: proj },
        { type: 'PLANNER_RESPONSE', step_index: 1, created_at: new Date(t0 + 4500).toISOString(), model: 'gemini-3-pro', tool_calls: [] }
      ])
    );
    fs.utimesSync(agyFile, new Date(t0 + 40000), new Date(t0 + 40000));

    // 5. Gemini CLI
    const geminiHome = path.join(dir, 'gemini', '.gemini');
    const geminiId = '55555555-aaaa-4bbb-8ccc-dddddddddddd';
    const geminiProj = path.join(geminiHome, 'tmp', 'hash-demo');
    writeFile(path.join(geminiProj, '.project_root'), proj + '\n');
    const geminiFile = writeFile(
      path.join(geminiProj, 'chats', 'session-2026-07-01T12-00-55555555.jsonl'),
      jsonl([
        { sessionId: geminiId, projectHash: 'hash-demo', startTime: new Date(t0 + 5000).toISOString(), kind: 'main' },
        { id: 'u1', type: 'user', timestamp: new Date(t0 + 5100).toISOString(), content: 'GEMINI_PROMPT_SECRET' }
      ])
    );
    fs.utimesSync(geminiFile, new Date(t0 + 50000), new Date(t0 + 50000));

    const opts = { dirs: [claudeFx.config], codexHome, grokHome, antigravityHome: agyHome, geminiHome, live: new Set() };
    const all = await listRecent(opts);

    assert.deepEqual(all.map(r => r.agent), ['gemini', 'antigravity', 'grok', 'codex', 'claude'], 'sorted newest first across all 5 providers');
    assert.deepEqual(all.map(r => [r.agent, r.session, r.title, r.folder]), [
      ['gemini', geminiId, undefined, 'demo-app'],
      ['antigravity', agyId, undefined, 'demo-app'],
      ['grok', grokId, 'Audit Grok hooks', 'demo-app'],
      ['codex', codexId, 'Refactor Codex parser', 'demo-app'],
      ['claude', claudeFx.session, 'Fix the invented bug', 'claude-proj']
    ]);
    assert.equal(all[0].started, t0 + 5000);
    assert.equal(all[1].started, t0 + 4000);
    assert.equal(all[2].started, t0 + 3000);
    assert.equal(all[3].started, t0 + 2000);

    // Never leaks prompts into list entries
    const listText = JSON.stringify(all);
    for (const secret of ['CODEX_PROMPT_SECRET', 'GROK_PROMPT_SECRET', 'AGY_PROMPT_SECRET', 'GEMINI_PROMPT_SECRET', 'invented prompt']) {
      assert.ok(!listText.includes(secret), 'prompt leaked into listRecent: ' + secret);
    }

    // Live filtering works with both agent:session keys and raw session ids
    const filtered = await listRecent({ ...opts, live: new Set(['grok:' + grokId, codexId]) });
    assert.deepEqual(filtered.map(r => r.agent), ['gemini', 'antigravity', 'claude']);

    // Agents filter works
    const onlyTwo = await listRecent({ ...opts, agents: ['codex', 'gemini'] });
    assert.deepEqual(onlyTwo.map(r => r.agent), ['gemini', 'codex']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Codex readReplay translates turns, shell, file changes, MCP, web search, and facts safely', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyr-codex-'));
  try {
    const cwd = path.join(dir, 'repo');
    const aFile = path.join(cwd, 'src', 'app.js');
    const bFile = path.join(cwd, 'README.md');
    writeFile(aFile, 'console.log(1);\n');
    writeFile(bFile, '# readme\n');
    const session = 'codex-replay-0001';
    const t0 = Date.parse('2026-07-02T08:00:00.000Z');
    const at = s => new Date(t0 + s * 1000).toISOString();

    const file = writeFile(path.join(dir, 'rollout-2026-07-02T08-00-00-' + session + '.jsonl'), jsonl([
      { type: 'session_meta', timestamp: at(0), payload: { id: session, cwd } },
      { type: 'turn_context', timestamp: at(1), payload: { cwd, model: 'gpt-5-codex', effort: 'high' } },
      { type: 'event_msg', timestamp: at(2), payload: { type: 'task_started', thread_id: session, turn_id: 'turn-a' } },
      { type: 'response_item', timestamp: at(2), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'SECRET_CODEX_PROMPT' }] } },
      { type: 'event_msg', timestamp: at(3), payload: { type: 'item_started', thread_id: session, item: { type: 'CommandExecution', id: 'cmd-1', command: ['bash', '-lc', 'cat src/app.js && echo SECRET_SHELL_TOKEN'], cwd } } },
      { type: 'event_msg', timestamp: at(5), payload: { type: 'item_completed', thread_id: session, item: { type: 'CommandExecution', id: 'cmd-1', status: 'completed', exit_code: 0, command: ['bash', '-lc', 'cat src/app.js && echo SECRET_SHELL_TOKEN'], cwd, aggregated_output: 'SECRET_CMD_OUT' } } },
      { type: 'response_item', timestamp: at(6), payload: { type: 'custom_tool_call', call_id: 'patch-1', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: README.md\n@@\n-SECRET_OLD_DIFF\n+SECRET_NEW_DIFF\n*** End Patch' } },
      { type: 'response_item', timestamp: at(7), payload: { type: 'custom_tool_call_output', call_id: 'patch-1', output: 'Success SECRET_PATCH_OUT' } },
      { type: 'event_msg', timestamp: at(8), payload: { type: 'item_completed', thread_id: session, item: { type: 'McpToolCall', id: 'mcp-1', server: 'github', tool: 'get_issue', arguments: { path: aFile, token: 'SECRET_MCP_ARG' }, result: 'SECRET_MCP_RES' } } },
      { type: 'response_item', timestamp: at(9), payload: { type: 'local_shell_call', call_id: 'lsc-1', status: 'completed', action: { command: ['cat', 'README.md'], working_directory: cwd } } },
      { type: 'response_item', timestamp: at(10), payload: { type: 'web_search_call', call_id: 'ws-1', status: 'completed', action: { query: 'SECRET_SEARCH_QUERY' } } },
      { type: 'response_item', timestamp: at(11), payload: { type: 'function_call', call_id: 'fc-fail', name: 'shell_command', arguments: JSON.stringify({ command: 'false SECRET_FAIL_CMD' }) } },
      { type: 'response_item', timestamp: at(12), payload: { type: 'function_call_output', call_id: 'fc-fail', output: JSON.stringify({ output: 'SECRET_ERR_OUT', metadata: { exit_code: 2 } }) } },
      { type: 'event_msg', timestamp: at(13), payload: { type: 'token_count', thread_id: session, info: { last_token_usage: { total_tokens: 4200 }, model_context_window: 128000 } } },
      { type: 'event_msg', timestamp: at(14), payload: { type: 'task_complete', thread_id: session } }
    ]));

    const { events, cut } = await readReplay(file, session, { agent: 'codex' });
    assert.equal(cut, false);
    validateModel(events);

    assert.ok(events.every(e => e.agent === 'codex' && e.session === session));
    assert.ok(events.some(e => e.ev === 'session.start' && e.model === 'gpt-5-codex'));
    assert.ok(events.some(e => e.ev === 'turn.start'));
    assert.ok(events.some(e => e.ev === 'turn.end' && e.outcome === 'done'));
    assert.ok(events.some(e => e.ev === 'tool.start' && e.call === 'cmd-1' && e.tool === 'Bash' && e.t === t0 + 3000));
    assert.ok(events.some(e => e.ev === 'tool.end' && e.call === 'cmd-1' && e.ok === true && e.t === t0 + 5000));
    assert.ok(events.some(e => e.ev === 'resource.touch' && e.call === 'cmd-1' && e.path === 'src/app.js'));
    assert.ok(events.some(e => e.ev === 'resource.touch' && e.call === 'patch-1' && e.path === 'README.md' && e.op === 'write'));
    assert.ok(events.some(e => e.ev === 'mcp.start' && e.call === 'mcp-1' && e.server === 'github' && e.tool === 'get_issue'));
    assert.ok(events.some(e => e.ev === 'resource.touch' && e.call === 'mcp-1' && e.path === 'src/app.js'));
    assert.ok(events.some(e => e.ev === 'tool.start' && e.call === 'lsc-1' && e.tool === 'Bash'));
    assert.ok(events.some(e => e.ev === 'tool.start' && e.call === 'ws-1' && e.tool === 'WebSearch'));
    assert.ok(events.some(e => e.ev === 'tool.end' && e.call === 'fc-fail' && e.ok === false));
    assert.ok(events.some(e => e.ev === 'session.info' && e.effort === 'high'));
    assert.ok(events.some(e => e.ev === 'session.info' && e.context === 4200 && e.contextMax === 128000));

    assert.ok(!JSON.stringify(events).includes('SECRET_'), 'no secret text leaks from Codex replay');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Grok Build readReplay translates turns, tool calls, MCP, shell touches, failures, and summary facts safely', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyr-grok-'));
  try {
    const cwd = path.join(dir, 'repo');
    const noteFile = path.join(cwd, 'notes.md');
    writeFile(noteFile, 'hello\n');
    const session = 'grok-replay-0001';
    const t0 = Date.parse('2026-07-02T09:00:00.000Z');
    const sessDir = path.join(dir, 'sessions', encodeURIComponent(cwd), session);
    writeFile(path.join(sessDir, 'summary.json'), JSON.stringify({ cwd, current_model_id: 'grok-4-code', reasoning_effort: 'medium' }));
    const update = (sec, u, meta = {}) => ({ method: 'session/update', params: { sessionId: session, _meta: { agentTimestampMs: t0 + sec * 1000, promptId: 'p1', ...meta }, update: u } });
    const file = writeFile(path.join(sessDir, 'updates.jsonl'), jsonl([
      update(1, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'SECRET_GROK_PROMPT' } }),
      update(2, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'SECRET_GROK_THOUGHT' } }),
      update(3, { sessionUpdate: 'tool_call', toolCallId: 'g-read', kind: 'read', _meta: { 'x.ai/tool': { name: 'read_file' } }, rawInput: { target_file: noteFile, extra: 'SECRET_READ_ARG' } }),
      update(4, { sessionUpdate: 'tool_call_update', toolCallId: 'g-read', status: 'completed', rawOutput: 'SECRET_FILE_BODY' }),
      update(5, { sessionUpdate: 'tool_call', toolCallId: 'g-sh', kind: 'execute', _meta: { 'x.ai/tool': { name: 'run_terminal_command' } }, rawInput: { command: 'cat notes.md && echo SECRET_GROK_CMD' } }),
      update(7, { sessionUpdate: 'tool_call_update', toolCallId: 'g-sh', status: 'failed', rawOutput: { exit_code: 1, stdout: 'SECRET_STDOUT', stderr: 'SECRET_STDERR' } }),
      update(8, { sessionUpdate: 'tool_call', toolCallId: 'g-mcp', _meta: { 'x.ai/tool': { name: 'use_tool' } }, rawInput: { tool_name: 'docs__fetch', tool_input: { url: 'https://user:SECRET_PASS@docs.example.com/api?token=SECRET_Q', note: 'SECRET_MCP_ARG' } } }, { totalTokens: 1500 }),
      update(9, { sessionUpdate: 'tool_call_update', toolCallId: 'g-mcp', status: 'completed', rawOutput: { text: 'SECRET_MCP_OUT' } }),
      update(10, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'SECRET_GROK_REPLY' } })
    ]));

    const { events, cut } = await readReplay(file, session, { agent: 'grok' });
    assert.equal(cut, false);
    validateModel(events);

    assert.ok(events.every(e => e.agent === 'grok' && e.session === session));
    assert.ok(events.some(e => e.ev === 'turn.start'));
    assert.ok(events.some(e => e.ev === 'turn.end' && e.outcome === 'done'));
    assert.ok(events.some(e => e.ev === 'tool.start' && e.call === 'g-read' && e.tool === 'read_file' && e.t === t0 + 3000));
    assert.ok(events.some(e => e.ev === 'resource.touch' && e.call === 'g-read' && e.path === 'notes.md' && e.op === 'read'));
    assert.ok(events.some(e => e.ev === 'tool.end' && e.call === 'g-sh' && e.ok === false && e.ms === 2000));
    assert.ok(events.some(e => e.ev === 'resource.touch' && e.call === 'g-sh' && e.path === 'notes.md'));
    assert.ok(events.some(e => e.ev === 'mcp.start' && e.call === 'g-mcp' && e.server === 'docs' && e.tool === 'fetch'));
    assert.ok(events.some(e => e.ev === 'resource.touch' && e.call === 'g-mcp' && e.url === 'https://docs.example.com/api'));
    assert.ok(events.some(e => e.ev === 'session.info' && e.model === 'grok-4-code' && e.effort === 'medium'));
    assert.ok(events.some(e => e.ev === 'session.info' && e.context === 1500));

    assert.ok(!JSON.stringify(events).includes('SECRET_'), 'no secret text leaks from Grok replay');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Antigravity readReplay translates planner tool calls, file touches, shell touches, MCP, errors, and facts safely', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyr-agy-'));
  try {
    const cwd = path.join(dir, 'repo');
    const noteFile = path.join(cwd, 'notes.md');
    const outFile = path.join(cwd, 'out.txt');
    writeFile(noteFile, 'hello\n');
    const session = 'agy-replay-0001';
    const t0 = Date.parse('2026-07-02T10:00:00.000Z');
    const at = s => new Date(t0 + s * 1000).toISOString();

    const file = writeFile(path.join(dir, 'transcript_full.jsonl'), jsonl([
      { type: 'USER_INPUT', step_index: 0, created_at: at(1), cwd, content: 'SECRET_AGY_PROMPT' },
      { type: 'PLANNER_RESPONSE', step_index: 1, created_at: at(2), model: 'gemini-3-pro-high', input_tokens: 800, cache_read_tokens: 200, output_tokens: 150,
        content: 'SECRET_AGY_REPLY', thinking: 'SECRET_AGY_THINKING',
        tool_calls: [
          { name: 'read_file', args: { Path: noteFile } },
          { name: 'edit_file', args: { Path: noteFile, Target: 'SECRET_OLD', Replacement: 'SECRET_NEW' } },
          { name: 'write_file', args: { Path: outFile, Content: 'SECRET_WRITE_CONTENT' } },
          { name: 'run_command', args: { CommandLine: 'cat notes.md && echo SECRET_AGY_CMD', Cwd: cwd } },
          { name: 'call_mcp_tool', args: { ServerName: 'kb', ToolName: 'search', Arguments: { query: 'SECRET_MCP_Q', path: noteFile } } }
        ] },
      { type: 'GENERIC', source: 'MODEL', step_index: 2, created_at: at(3), content: 'SECRET_READ_OUT' },
      { type: 'GENERIC', source: 'MODEL', step_index: 3, created_at: at(4), content: 'ok' },
      { type: 'GENERIC', source: 'MODEL', step_index: 4, created_at: at(5), error: 'SECRET_WRITE_ERROR' },
      { type: 'GENERIC', source: 'MODEL', step_index: 5, created_at: at(6), content: 'SECRET_CMD_OUT' },
      { type: 'GENERIC', source: 'MODEL', step_index: 6, created_at: at(7), content: 'SECRET_MCP_OUT' }
    ]));

    const { events, cut } = await readReplay(file, session, { agent: 'antigravity' });
    assert.equal(cut, false);
    validateModel(events);

    assert.ok(events.every(e => e.agent === 'antigravity' && e.session === session));
    assert.ok(events.some(e => e.ev === 'session.start' && e.model === 'gemini-3-pro-high'));
    assert.ok(events.some(e => e.ev === 'turn.start'));
    assert.ok(events.some(e => e.ev === 'turn.end' && e.outcome === 'done'));
    assert.ok(events.some(e => e.ev === 'tool.start' && e.call === 'step-2' && e.tool === 'read_file'));
    assert.ok(events.some(e => e.ev === 'resource.touch' && e.call === 'step-3' && e.path === 'notes.md' && e.op === 'write'));
    assert.ok(events.some(e => e.ev === 'resource.touch' && e.call === 'step-4' && e.path === 'out.txt' && e.op === 'write'));
    assert.ok(events.some(e => e.ev === 'tool.end' && e.call === 'step-4' && e.ok === false));
    assert.ok(events.some(e => e.ev === 'resource.touch' && e.call === 'step-5' && e.path === 'notes.md'));
    assert.ok(events.some(e => e.ev === 'mcp.start' && e.call === 'step-6' && e.server === 'kb' && e.tool === 'search'));
    assert.ok(events.some(e => e.ev === 'session.info' && e.context === 1150));

    assert.ok(!JSON.stringify(events).includes('SECRET_'), 'no secret text leaks from Antigravity replay');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Gemini CLI readReplay deduplicates rewritten messages and translates toolCalls, shell touches, MCP, and facts safely', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyr-gemini-'));
  try {
    const cwd = path.join(dir, 'repo');
    const noteFile = path.join(cwd, 'notes.md');
    writeFile(noteFile, 'hello\n');
    const session = '66666666-7777-4888-8999-aaaaaaaaaaaa';
    const t0 = Date.parse('2026-07-02T11:00:00.000Z');
    const at = s => new Date(t0 + s * 1000).toISOString();

    const projDir = path.join(dir, '.gemini', 'tmp', 'proj-hash');
    writeFile(path.join(projDir, '.project_root'), cwd + '\n');
    const tcRead = { id: 'tc-1', name: 'read_file', args: { file_path: noteFile }, status: 'success', timestamp: at(2), resultDisplay: 'SECRET_READ_RES' };
    const tcShell = { id: 'tc-2', name: 'run_shell_command', args: { command: 'cat notes.md && echo SECRET_GEMINI_CMD', dir_path: cwd }, status: 'error', timestamp: at(4), resultDisplay: 'SECRET_SHELL_ERR' };
    const tcMcp = { id: 'tc-3', name: 'lookup', serverName: 'wiki', args: { path: noteFile, apiKey: 'SECRET_MCP_KEY' }, status: 'success', timestamp: at(5), resultDisplay: 'SECRET_MCP_RES' };

    const file = writeFile(path.join(projDir, 'chats', 'session-2026-07-02T11-00-66666666.jsonl'), jsonl([
      { sessionId: session, projectHash: 'proj-hash', startTime: at(0), kind: 'main' },
      { id: 'u1', type: 'user', timestamp: at(1), content: [{ text: 'SECRET_GEMINI_PROMPT' }] },
      { id: 'g1', type: 'gemini', timestamp: at(2), model: 'gemini-3.0-pro', content: 'SECRET_DRAFT', toolCalls: [{ ...tcRead, status: 'executing' }] },
      // Appended again whole when completed + more tools added: must not duplicate tc-1 start
      { id: 'g1', type: 'gemini', timestamp: at(5), model: 'gemini-3.0-pro', tokens: { input: 500, output: 120, cached: 80 },
        content: 'SECRET_FINAL_REPLY', thoughts: [{ subject: 'SECRET_THOUGHT_SUB', description: 'SECRET_THOUGHT_DESC' }],
        toolCalls: [tcRead, tcShell, tcMcp] }
    ]));

    const { events, cut } = await readReplay(file, session, { agent: 'gemini' });
    assert.equal(cut, false);
    validateModel(events);

    assert.ok(events.every(e => e.agent === 'gemini' && e.session === session));
    assert.ok(events.some(e => e.ev === 'session.start'));
    assert.equal(events.filter(e => e.ev === 'turn.start').length, 1);
    assert.equal(events.filter(e => e.ev === 'tool.start' && e.tool === 'read_file').length, 1, 'rewritten message does not duplicate tool.start');
    assert.equal(events.filter(e => e.ev === 'tool.end' && e.tool === 'read_file' && e.ok === true).length, 1);
    assert.ok(events.some(e => e.ev === 'resource.touch' && e.path === 'notes.md' && e.op === 'read'));
    assert.ok(events.some(e => e.ev === 'tool.end' && e.tool === 'run_shell_command' && e.ok === false));
    assert.ok(events.some(e => e.ev === 'mcp.start' && e.server === 'wiki' && e.tool === 'lookup'));
    assert.ok(events.some(e => e.ev === 'session.info' && e.model === 'gemini-3.0-pro'));
    assert.ok(events.some(e => e.ev === 'session.info' && e.context === 700));

    assert.ok(!JSON.stringify(events).includes('SECRET_'), 'no secret text leaks from Gemini CLI replay');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('readReplay enforces local-only path safety, regular-file checks, and valid provider names', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyr-safe-'));
  try {
    const target = writeFile(path.join(dir, 'real.jsonl'), '{}\n');
    const session = '0f1e2d3c-4b5a-4968-8776-655443322110';
    await assert.rejects(readReplay('\\\\server.invalid\\share\\rec.jsonl', session));
    await assert.rejects(readReplay('//server.invalid/share/rec.jsonl', session));
    await assert.rejects(readReplay(dir, session));
    await assert.rejects(readReplay(target, session, { agent: 'unknown' }));
    const link = path.join(dir, 'link.jsonl');
    let linked = false;
    try { fs.symlinkSync(target, link); linked = true; } catch { /* symlinks restricted on this Windows account */ }
    if (linked) await assert.rejects(readReplay(link, session), 'symlinks are refused');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('MonitorView.pickReplay shows provider labels, passes agent to readReplay, and excludes live sessions', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyr-view-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const media = path.join(dir, 'media');
  writeFile(path.join(media, 'page.html'), '<script nonce="{{nonce}}" src="{{base}}/page.js"></script>');

  const seenQuickPick = [];
  const readCalls = [];
  const panels = [];
  const liveSeen = [];

  const origList = replay.listRecent;
  const origRead = replay.readReplay;
  const origLive = replay.liveSessionKeys;
  t.after(() => {
    replay.listRecent = origList;
    replay.readReplay = origRead;
    replay.liveSessionKeys = origLive;
  });

  replay.liveSessionKeys = () => new Set(['codex:live-1']);
  replay.listRecent = async opts => {
    liveSeen.push(opts?.live);
    return [
      { agent: 'codex', session: 'c-1', file: path.join(dir, 'c.jsonl'), size: 10, at: 1700000000000, title: 'Fix bug', folder: 'repo' },
      { agent: 'grok', session: 'g-1', file: path.join(dir, 'g.jsonl'), size: 10, at: 1700000000000, folder: 'app' },
      { agent: 'antigravity', session: 'a-1', file: path.join(dir, 'a.jsonl'), size: 10, at: 1700000000000 },
      { agent: 'gemini', session: 'gm-1', file: path.join(dir, 'gm.jsonl'), size: 10, at: 1700000000000, folder: 'cli' }
    ];
  };
  replay.readReplay = async (file, session, opts) => {
    readCalls.push({ file, session, opts });
    return { events: [{ v: 1, t: 1000, agent: opts.agent, session, ws: '', ev: 'session.start', grade: 'derived', src: 'hook:SessionStart' }], cut: false, skipped: 0 };
  };

  const uri = v => ({ value: v, fsPath: v, toString: () => v });
  const vscode = {
    Uri: { joinPath: (base, ...parts) => uri([base.value, ...parts].join('/')) },
    ViewColumn: { Active: -1, One: 1 },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    window: {
      activeColorTheme: { kind: 2 },
      showInformationMessage: async () => {},
      showWarningMessage: async () => {},
      showQuickPick: async (items, opts) => { seenQuickPick.push({ items, opts }); return items[0]; },
      createWebviewPanel: (type, title) => {
        const panel = { type, title, webview: { html: '', asWebviewUri: u => uri('https://example.invalid/' + u.value + '/') } };
        panels.push(panel);
        return panel;
      }
    }
  };
  const context = { extensionPath: dir, extensionUri: uri('ext'), workspaceState: { get: () => undefined, update: async () => {} } };
  const view = new MonitorView(vscode, context, { client: { role: 'hub', update() {}, resolve: async () => ({ kind: 'none' }) }, folders: () => [], collectors: () => ({}), log: () => {} });
  view.workspaces = { waiting: [{ key: 'grok:live-2' }], clashes: [{ sessions: ['gemini:live-3'] }] };

  await view.pickReplay();

  assert.equal(liveSeen.length, 1);
  assert.ok(liveSeen[0].has('codex:live-1') && liveSeen[0].has('grok:live-2') && liveSeen[0].has('gemini:live-3'), 'live exclusion set spans all providers');
  assert.equal(seenQuickPick.length, 1);
  const descs = seenQuickPick[0].items.map(i => i.description);
  assert.ok(descs[0].startsWith('Codex · repo · '), descs[0]);
  assert.ok(descs[1].startsWith('Grok Build · '), descs[1]);
  assert.ok(descs[2].startsWith('Antigravity · '), descs[2]);
  assert.ok(descs[3].startsWith('Gemini CLI · '), descs[3]);
  assert.equal(seenQuickPick[0].items[2].label, 'Antigravity session');
  assert.deepEqual(readCalls, [{ file: path.join(dir, 'c.jsonl'), session: 'c-1', opts: { agent: 'codex' } }]);
  assert.equal(panels.length, 1);
  assert.ok(panels[0].webview.html.includes('id="replay-data"'));
});

test('module boundary: replay-providers exposes all five providers and replay keeps its public API', () => {
  const providers = require('../lib/replay-providers.js');
  const { AGENTS } = require('../lib/contract.js');
  assert.deepEqual(Object.keys(providers.PROVIDERS).sort(), [...AGENTS].sort());
  for (const agent of AGENTS) {
    assert.equal(typeof providers.PROVIDERS[agent].scan, 'function', agent + ' scan');
    assert.equal(typeof providers.PROVIDERS[agent].read, 'function', agent + ' read');
  }
  assert.equal(typeof providers.describeEntries, 'function');
  for (const fn of ['listRecent', 'readReplay', 'liveSessionKeys']) assert.equal(typeof replay[fn], 'function', fn);
  for (const n of ['LIST_MAX', 'RECORD_CAP', 'EVENTS_MAX', 'MAX_SUBS']) assert.ok(Number.isSafeInteger(replay[n]) && replay[n] > 0, n);
});
