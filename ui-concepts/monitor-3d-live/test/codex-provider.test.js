'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const contract = require('../lib/contract.js');
const { createNormaliser } = require('../lib/normalise.js');
const { startHub } = require('../lib/hub-server.js');
const { createAdapter, configDirs, liveCodexSessions, codexTitles, planConfig, status, approvalsReviewer, EVENTS } = require('../lib/providers/codex.js');
const { inspectCodexHooks } = require('../lib/providers/codex-app-server.js');

const cwd = '/work/codex-fixture';
const session = '01900000-0000-7000-8000-000000000001';
const turn = '01900000-0000-7000-8000-000000000002';
const root = { root: cwd, real: cwd, ws: contract.wsKey(cwd), name: 'codex-fixture' };
const privateMarker = 'PRIVATE_FIXTURE_CONTENT';
const normaliser = () => createNormaliser({ rootInfo: () => root, adapters: [createAdapter({ salt: 'fixture' })] });

function native(event, fields = {}) {
  const shared = { hook_event_name: event, session_id: session, cwd, transcript_path: null };
  if (event === 'SessionEnd') return { ...shared, reason: 'other', ...fields };
  const common = { ...shared, model: 'fixture-model', permission_mode: 'default' };
  if (event === 'SessionStart') return { ...common, source: 'startup', ...fields };
  return { ...common, turn_id: turn, ...fields };
}

function tool(event, name, id, fields = {}) {
  return native(event, { tool_name: name, tool_use_id: id, tool_input: { command: privateMarker }, ...fields });
}

const feed = (n, payload, t) => n.feed(payload, { route: 'codex', source: 'hook', t });

test('Codex command hooks pair shell execution by native call id across working directories and turns', () => {
  const n = normaliser();
  const start = feed(n, native('SessionStart'), 100);
  assert.equal(start.key, 'codex:' + session);
  assert.equal(start.events[0].ev, 'session.start');
  const before = feed(n, tool('PreToolUse', 'Bash', 'call-shell', { cwd: cwd + '/client' }), 200);
  const after = feed(n, tool('PostToolUse', 'Bash', 'call-shell', { turn_id: 'collecting-turn',
    cwd: cwd + '/client', tool_response: 'Process exited with code 91\n' + privateMarker }), 500);
  assert.deepEqual([before.cwd, after.cwd], [cwd, cwd]);
  assert.deepEqual(before.events.map(e => [e.ev, e.call, e.turn, e.class]), [['tool.start', 'call-shell', turn, 'execute']]);
  const [end] = after.events;
  assert.deepEqual([end.ev, end.call, end.turn, end.ok, end.ms, end.grade], ['tool.end', 'call-shell', 'collecting-turn', true, 300, 'derived']);
  assert.equal(end.error, undefined, 'stdout cannot prove an exit status');
  const knownFailure = feed(n, tool('PostToolUse', 'Bash', 'another-call', { tool_response: { exit_code: 5 } }), 600);
  assert.deepEqual(knownFailure.events.map(e => [e.ok, e.error]), [[false, 'tool_error']]);
  assert.equal(JSON.stringify([start, before, after, knownFailure]).includes(privateMarker), false);
  assert.equal(feed(n, native('SessionEnd'), 700).events[0].ev, 'session.end');
  assert.equal(n.size(), 0);
});

test('Codex patch post yields only redacted resource touches and native subagent attribution', () => {
  const n = normaliser();
  feed(n, native('SessionStart'), 1);
  const patch = ['*** Begin Patch', '*** Update File: src/old.txt', '*** Move to: src/new.txt', '@@',
    '-' + privateMarker, '+' + privateMarker, '*** Delete File: /work/private/old.txt', '*** End Patch'].join('\n');
  const fields = { agent_id: 'sub-1', tool_input: { command: patch } };
  const before = feed(n, tool('PreToolUse', 'apply_patch', 'patch', fields), 2);
  const after = feed(n, tool('PostToolUse', 'apply_patch', 'patch', { ...fields, tool_response: privateMarker }), 3);
  assert.deepEqual(before.events.map(e => [e.ev, e.by]), [['tool.start', 'sub-1']]);
  assert.deepEqual(after.events.map(e => [e.ev, e.by, e.path]), [
    ['resource.touch', 'sub-1', 'src/old.txt'],
    ['resource.touch', 'sub-1', 'src/new.txt'],
    ['resource.touch', 'sub-1', { outside: true, name: 'old.txt', path: '/work/private/old.txt' }],
    ['tool.end', 'sub-1', undefined]
  ]);
  // The patch's text is never kept; the path of the file outside the folder is, in that touch alone.
  assert.doesNotMatch(JSON.stringify([before, after]), /PRIVATE_FIXTURE_CONTENT/);
  assert.equal(JSON.stringify([before, after]).split('/work/private').length, 2);
});

test('MCP results carry isError, while arguments, content, metadata and transcript paths stay private', () => {
  const n = normaliser();
  const fields = { tool_input: { secret: privateMarker }, transcript_path: '/logs/' + privateMarker };
  const before = feed(n, tool('PreToolUse', 'mcp__fixture__check', 'mcp-1', fields), 100);
  const after = feed(n, tool('PostToolUse', 'mcp__fixture__check', 'mcp-1', {
    ...fields, tool_response: { content: [{ type: 'text', text: privateMarker }], isError: true,
      structuredContent: { secret: privateMarker }, _meta: { credential: privateMarker } }
  }), 104);
  assert.deepEqual(before.events.map(e => [e.ev, e.server, e.tool, e.call, e.turn]), [['mcp.start', 'fixture', 'check', 'mcp-1', turn]]);
  assert.deepEqual(after.events.map(e => [e.ev, e.error, e.ok, e.call, e.ms]), [['mcp.end', 'tool_error', false, 'mcp-1', 4]]);
  const prompt = feed(n, native('UserPromptSubmit', { prompt: privateMarker }), 105);
  const stop = feed(n, native('Stop', { last_assistant_message: privateMarker }), 106);
  assert.doesNotMatch(JSON.stringify([before, after, prompt, stop]), /PRIVATE_FIXTURE_CONTENT|transcript_path|structuredContent|credential/);
});

test('permission waiting closes only on matching tool evidence or a turn boundary', () => {
  const n = normaliser();
  const waiting = feed(n, native('PermissionRequest', { tool_name: 'Bash', tool_input: { command: privateMarker } }), 1);
  const another = feed(n, tool('PostToolUse', 'Bash', 'another', { tool_input: { command: 'else' }, tool_response: '' }), 2);
  const allowed = feed(n, tool('PostToolUse', 'Bash', 'original', { tool_response: '' }), 3);
  assert.deepEqual(waiting.events.map(e => [e.ev, e.why]), [['wait.start', 'permission']]);
  assert.deepEqual(another.events.map(e => e.ev), ['tool.end']);
  assert.deepEqual(allowed.events.map(e => [e.ev, e.answer]), [['wait.end', 'allowed'], ['tool.end', undefined]]);
  feed(n, native('PermissionRequest', { tool_name: 'Bash', tool_input: { command: privateMarker } }), 4);
  const interrupted = feed(n, native('Interrupt'), 5);
  assert.deepEqual(interrupted.events.map(e => [e.ev, e.answer, e.outcome]), [
    ['wait.end', 'unknown', undefined], ['turn.end', undefined, 'interrupted']
  ]);
});

test('the Codex route alone cannot authenticate an unrelated payload or a malformed Codex call', () => {
  const n = normaliser();
  const valid = tool('PreToolUse', 'Bash', 'call-shell');
  for (const fields of [{ turn_id: undefined }, { tool_use_id: '' }, { transcript_path: undefined },
    { session_id: '../fixture' }, { cwd: 'relative' }, { hook_event_name: 'Unsupported' }]) {
    assert.equal(feed(n, { ...valid, ...fields }, 100), null);
  }
  assert.equal(feed(n, { hook_event_name: 'PreToolUse', session_id: session, cwd, tool_name: 'Read' }, 100), null);
  assert.equal(n.feed(valid, { source: 'transcript', route: 'codex' }), null);
  assert.equal(n.feed(valid, { route: 'claude', source: 'hook' }), null, 'Codex payload is rejected on the Claude route');
  assert.equal(n.feed(valid)?.agent, 'codex', 'Codex payload resolves unambiguously without a route');
  n.forget('codex:' + session);
  assert.equal(n.size(), 0);
});

function temporaryHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyarden-codex-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }));
  return home;
}

const commandFor = (provider, event) => `wyarden-collector ${provider} ${event}`;
const existing = { matcher: 'Bash', hooks: [{ type: 'command', command: 'existing-hook' }] };

test('temporary Codex setup is repeatable and removal preserves unrelated hook approval positions', t => {
  const home = temporaryHome(t);
  const dirs = configDirs({ home, env: { CODEX_HOME: home } });
  assert.deepEqual(dirs, [home]);
  assert.deepEqual(configDirs({ home, env: {} }), [path.join(home, '.codex')]);
  const file = path.join(home, 'hooks.json');
  const prior = { hooks: { PreToolUse: [existing], PreCompact: [existing] } };
  fs.writeFileSync(file, JSON.stringify(prior, null, 2));
  const n = normaliser();
  const plan = mode => n.planConfig('codex', {}, { dirs, mode, commandFor }).changes[0];
  const add = plan('add');
  assert.equal(add.added, EVENTS.length);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), prior, 'planning does not write');
  fs.writeFileSync(file, add.after);
  const repeat = plan('add');
  assert.deepEqual([repeat.changed, repeat.added, repeat.replaced], [false, 0, 0]);
  const installed = JSON.parse(repeat.after);
  assert.deepEqual(installed.hooks.PreToolUse[0], existing);
  assert.deepEqual(installed.hooks.PreCompact, [existing]);
  for (const event of EVENTS) assert.equal(installed.hooks[event].at(-1).hooks[0].command, commandFor('codex', event));
  const later = { hooks: [{ type: 'command', command: 'another-collector' }] };
  installed.hooks.PreToolUse.push(later);
  installed.hooks.Stop = [];
  fs.writeFileSync(file, JSON.stringify(installed, null, 2));
  const remove = plan('remove');
  assert.equal(remove.removed, EVENTS.length - 1);
  assert.deepEqual(JSON.parse(remove.after).hooks, { PreToolUse: [existing, { hooks: [] }, later], PreCompact: [existing], Stop: [] });
  fs.writeFileSync(file, remove.after);
  assert.equal(plan('remove').changed, false);
});

test('Codex planner refuses ambiguous JSON without altering the hooks file', t => {
  const dir = temporaryHome(t);
  const file = path.join(dir, 'hooks.json');
  const n = normaliser();
  for (const raw of ['{"hooks":{},"hooks":{}}', '{"hooks":{"Stop":null}}', '{"hooks":{},"value":9223372036854775807}']) {
    fs.writeFileSync(file, raw);
    const { changes: [change] } = n.planConfig('codex', {}, { dirs: [dir], commandFor });
    assert.deepEqual([change.state, change.changed, change.after], ['unreadable', false, raw]);
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
  }
});

test('an install made with another event list is updated by setup and taken out by removal', async t => {
  const dir = temporaryHome(t);
  const file = path.join(dir, 'hooks.json');
  const bridge = event => "'/fixture/node' '/fixture/collector-v1.js' codex " + event;
  const bridgeFor = (_provider, event) => EVENTS.includes(event) ? bridge(event) : null;
  const plan = mode => planConfig({}, { dirs: [dir], mode, commandFor: bridgeFor })[0];
  const installed = JSON.parse(plan('add').after);
  // An event an earlier version registered and this one no longer does.
  const retired = { hooks: [{ type: 'command', command: bridge('Retired'), timeout: 5, statusMessage: 'Wyarden 3D Monitor' }] };
  fs.writeFileSync(file, JSON.stringify({ hooks: { ...installed.hooks, Retired: [retired] } }, null, 2));
  assert.equal((await status([dir], {}, { commandFor: bridgeFor, inspectHooks: () => assert.fail('stale') }))[0].state, 'stale');
  const update = plan('add');
  assert.deepEqual([update.state, update.added, update.collapsed], ['stale', 0, 1]);
  assert.deepEqual(JSON.parse(update.after), installed);
  const remove = plan('remove');
  assert.equal(remove.removed, EVENTS.length + 1);
  assert.deepEqual(JSON.parse(remove.after), { hooks: {} });
  const { Stop, ...fewer } = installed.hooks;
  fs.writeFileSync(file, JSON.stringify({ hooks: fewer }, null, 2));
  assert.deepEqual([plan('add').state, plan('add').added], ['partly', 1]);
});

test('approval status reads native Codex results for Wyarden hooks only', async t => {
  const dir = temporaryHome(t);
  const n = normaliser();
  const [change] = n.planConfig('codex', {}, { dirs: [dir], commandFor }).changes;
  fs.writeFileSync(change.file, change.after);
  const metadata = EVENTS.map(event => ({ eventName: event[0].toLowerCase() + event.slice(1), source: 'user',
    sourcePath: change.file, handlerType: 'command', enabled: true, trustStatus: 'trusted',
    command: commandFor('codex', event), statusMessage: 'Wyarden 3D Monitor' }));
  const read = async hooks => (await status([dir], {}, { inspectHooks: () => ({ data: [{ hooks }] }) }))[0];
  const unrelated = { ...metadata[0], source: 'project', command: 'entomatical-hook', trustStatus: 'untrusted' };
  const approved = await read([...metadata, unrelated]);
  assert.deepEqual([approved.state, approved.approval], ['installed', 'approved']);
  const pending = await read([{ ...metadata[0], trustStatus: 'untrusted' }, ...metadata.slice(1)]);
  assert.deepEqual([pending.state, pending.approval], ['awaiting-approval', 'awaiting-approval']);
  assert.equal((await read([{ ...metadata[0], enabled: false }, ...metadata.slice(1)])).state, 'inactive');
  assert.equal((await status([dir], {}, { inspectHooks: () => null }))[0].state, 'approval-unknown');
});

test('approval status asks Codex once a minute per profile, and again at once after the hooks file changes', async t => {
  const dir = temporaryHome(t);
  const [change] = planConfig({}, { dirs: [dir], commandFor });
  fs.writeFileSync(change.file, change.after);
  let asked = 0;
  const inspectHooks = async () => { asked++; return null; };
  await status([dir], {}, { inspectHooks });
  await status([dir], {}, { inspectHooks });
  assert.equal(asked, 1, 'a second status within the minute reuses the answer');
  fs.writeFileSync(change.file, change.after.replace(/\n$/, ''));
  await status([dir], {}, { inspectHooks });
  assert.equal(asked, 2, 'a changed hooks file is asked about again');
  // Codex writes an approval made in /hooks to the profile's config.toml: that is asked about again at once too.
  fs.writeFileSync(path.join(dir, 'config.toml'), '[hooks.state]\n');
  await status([dir], {}, { inspectHooks });
  assert.equal(asked, 3, 'a changed config.toml is asked about again');
});

test('app-server fallback requests only loaded thread metadata and redacts editor session content', async () => {
  const requests = [];
  const rows = await liveCodexSessions({ run: (_args, _options, read) => read(async (method, params) => {
    requests.push({ method, params });
    if (method === 'thread/loaded/list') return { data: [session, '../unsafe', session, 'unloaded'] };
    const loaded = params.threadId === session;
    return { thread: { id: params.threadId, cwd, source: 'vscode', name: ' Fix the\ncheckout ', preview: privateMarker, turns: [privateMarker],
      status: loaded ? { type: 'active', activeFlags: ['waitingOnApproval'] } : { type: 'notLoaded' } } };
  }) });
  assert.deepEqual(requests, [
    { method: 'thread/loaded/list', params: { limit: 64 } },
    { method: 'thread/read', params: { threadId: session, includeTurns: false } },
    { method: 'thread/read', params: { threadId: 'unloaded', includeTurns: false } }
  ]);
  // The thread's name is its tab's title, as for Claude Code; its first message and turns are not kept.
  assert.deepEqual(rows, [{ agent: 'codex', session, cwd, title: 'Fix the checkout', status: 'waiting', waitingFor: 'permission' }]);
  assert.deepEqual(await liveCodexSessions({ run: () => null }), []);
});

test('the session index gives each thread\'s tab title, the newest line winning, and a changed file is read again', t => {
  const dir = temporaryHome(t), file = path.join(dir, 'session_index.jsonl');
  const other = '01900000-0000-7000-8000-000000000009';
  fs.writeFileSync(file, [
    JSON.stringify({ id: session, thread_name: 'First name', updated_at: '2026-11-29T22:38:11Z' }),
    'not json', JSON.stringify({ id: '../unsafe', thread_name: 'Bad id' }), JSON.stringify({ id: other, thread_name: 42 }),
    JSON.stringify({ id: session, thread_name: 'Run\nsleep command' }), ''].join('\n'));
  assert.deepEqual([...codexTitles([dir, path.join(dir, 'missing')])], [[session, 'Run sleep command']]);
  fs.appendFileSync(file, JSON.stringify({ id: other, thread_name: 'Image Attachment Review' }) + '\n');
  assert.deepEqual(Object.fromEntries(codexTitles([dir])), { [session]: 'Run sleep command', [other]: 'Image Attachment Review' });
});

test('the app-server client settles when a wrapper leaves a child holding its output open', { skip: process.platform === 'win32' }, async t => {
  const dir = temporaryHome(t);
  const wrapper = path.join(dir, 'codex');
  // A wrapper that starts the real program without exec and then ends, as some PATH shims do.
  fs.writeFileSync(wrapper, '#!/bin/sh\nsleep 3 &\n', { mode: 0o755 });
  const started = Date.now();
  assert.equal(await inspectCodexHooks(dir, { executable: wrapper }), null);
  assert.ok(Date.now() - started < 2000, 'waited for the leftover child');
});

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('a loopback hub delivers native Codex session and paired tool activity to the matching workspace', async t => {
  const home = temporaryHome(t);
  const hub = { v: 1, port: await freePort(), ingest: contract.token(), control: contract.token(), created: 1 };
  fs.writeFileSync(path.join(home, 'hub.json'), JSON.stringify(hub));
  const started = await startHub({ home, hub, providerAdapters: [createAdapter()], deps: {
    claudeConfigDirs: () => [], liveClaudeSessions: () => [], createTail: () => null
  } });
  t.after(() => started.close());
  const scope = contract.wsKey(cwd);
  started.core.attach({ id: 'codex-window', app: 'Code', name: 'Codex fixture', pid: 1, scope, folders: [{ path: cwd }] });
  const post = payload => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: hub.port, method: 'POST',
      path: contract.hookPath(hub.ingest, 'codex'), headers: { 'Content-Type': 'application/json' } }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.once('error', reject);
    req.end(JSON.stringify(payload));
  });
  assert.equal(await post(native('SessionStart')), 200);
  assert.equal(await post(tool('PreToolUse', 'mcp__fixture__check', 'loopback')), 200);
  const model = started.core.models.get(scope);
  assert.deepEqual(started.core.session('codex:' + session).owners, [scope]);
  assert.equal(model.nodes.get('a:codex:' + session).kind, 'codex');
  const agent = model.sessions.get('codex:' + session);
  assert.equal(agent.calls.size, 1);
  assert.equal(await post(tool('PostToolUse', 'mcp__fixture__check', 'loopback', { tool_response: { isError: true } })), 200);
  assert.equal(agent.calls.size, 0);
  assert.equal(model.nodes.get('a:codex:' + session).failed, 1);
});

test('the setup preview says when Codex rewrites the rest of hooks.json in one indent style', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyarden-codex-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const collectors = require('../lib/collectors.js');
  const bridge = { node: '/usr/bin/node', file: '/x/collector-v1.js', commandFor };
  fs.writeFileSync(path.join(dir, 'hooks.json'), '{"hooks": {"Other": [ {"hooks": [{"type": "command", "command": "other-tool"}]} ]}}\n');
  const [change] = planConfig({}, { dirs: [dir], mode: 'add', commandFor });
  assert.equal(change.reformatted, true);
  assert.match(collectors.preview('codex', change, 'add', bridge).after, /rewrites the rest of the file/);
  change.reformatted = false;
  assert.doesNotMatch(collectors.preview('codex', change, 'add', bridge).after, /rewrites/, 'and only then');
});

test('Codex PermissionRequest under auto_review, dontAsk, or bypassPermissions does not mark needs you', () => {
  const auto = createNormaliser({ rootInfo: () => root, adapters: [createAdapter({ salt: 'fixture', reviewerOf: () => 'auto_review' })] });
  assert.deepEqual(feed(auto, native('PermissionRequest', { tool_name: 'Bash', tool_input: { command: privateMarker } }), 1).events, []);
  const user = createNormaliser({ rootInfo: () => root, adapters: [createAdapter({ salt: 'fixture', reviewerOf: () => 'user' })] });
  assert.deepEqual(feed(user, native('PermissionRequest', { tool_name: 'Bash', tool_input: { command: privateMarker } }), 2).events.map(e => [e.ev, e.why]), [['wait.start', 'permission']]);
  for (const mode of ['dontAsk', 'bypassPermissions']) {
    const n = normaliser();
    assert.deepEqual(feed(n, native('PermissionRequest', { permission_mode: mode, tool_name: 'Bash', tool_input: { command: privateMarker } }), 3).events, []);
  }
});

test('Codex PermissionRequest clears on its open call PostToolUse even when tool_input differs, and review_only PreToolUse is ignored', () => {
  const n = normaliser();
  const reviewOnly = feed(n, tool('PreToolUse', 'Bash', 'review-1', { review_only: true }), 1);
  assert.deepEqual(reviewOnly.events, []);
  feed(n, tool('PreToolUse', 'Bash', 'exec-1', { tool_input: { command: 'raw-cmd' } }), 2);
  const wait = feed(n, native('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'wrapped-cmd', workdir: cwd } }), 3);
  assert.deepEqual(wait.events.map(e => [e.ev, e.why]), [['wait.start', 'permission']]);
  const post = feed(n, tool('PostToolUse', 'Bash', 'exec-1', { tool_input: { command: 'raw-cmd' }, tool_response: '' }), 4);
  assert.deepEqual(post.events.map(e => [e.ev, e.answer]), [['wait.end', 'allowed'], ['tool.end', undefined]]);
});

test('approvalsReviewer reads thread_settings_applied incrementally and stays inside Codex sessions', t => {
  const home = temporaryHome(t);
  const day = path.join(home, 'sessions', '2026', '12', '14');
  fs.mkdirSync(day, { recursive: true });
  const rollout = path.join(day, 'rollout-2026-12-14T00-00-00-' + session + '.jsonl');
  const outside = path.join(home, 'outside.jsonl');
  const setting = reviewer => JSON.stringify({ type: 'event_msg', payload: { type: 'thread_settings_applied', thread_settings: { approvals_reviewer: reviewer } } }) + '\n';
  fs.writeFileSync(outside, setting('auto_review'));
  fs.writeFileSync(rollout, setting('auto_review') + JSON.stringify({ type: 'event_msg', payload: { type: 'token_count' } }) + '\n');
  const state = {};
  assert.equal(approvalsReviewer(outside, session, {}, { dirs: [home] }), '', 'files outside sessions are never read');
  assert.equal(approvalsReviewer(rollout, session, state, { dirs: [home] }), 'auto_review');
  assert.equal(approvalsReviewer(rollout, session, state, { dirs: [home] }), 'auto_review');
  fs.appendFileSync(rollout, setting('user'));
  assert.equal(approvalsReviewer(rollout, session, state, { dirs: [home] }), 'user');
  fs.appendFileSync(rollout, JSON.stringify({ type: 'response_item', payload: { type: 'reasoning' } }) + '\n');
  assert.equal(approvalsReviewer(rollout, session, state, { dirs: [home] }), 'user');
  fs.appendFileSync(rollout, setting('guardian_subagent'));
  assert.equal(approvalsReviewer(rollout, session, state, { dirs: [home] }), 'guardian_subagent');
});

test('app-server fallback ignores stale activeFlags on idle threads', async () => {
  const rows = await liveCodexSessions({ run: (_args, _options, read) => read(async (method, params) => {
    if (method === 'thread/loaded/list') return { data: [session] };
    return { thread: { id: params.threadId, cwd, status: { type: 'idle', activeFlags: ['waitingOnApproval'] } } };
  }) });
  assert.deepEqual(rows, [{ agent: 'codex', session, cwd, status: 'idle' }]);
});
