// Gemini CLI: its hooks (lib/providers/gemini.js), its collector set-up (lib/providers/gemini-config.js), the bridge's
// answer to it (lib/hook-bridge.js), and the sessions found from its records. Every payload, path, prompt and file
// here is invented; the files are made in temporary folders.
'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const contract = require('../lib/contract.js');
const install = require('../lib/install.js');
const collectors = require('../lib/collectors.js');
const { createNormaliser } = require('../lib/normalise.js');
const { createAdapter, EVENTS, liveGeminiSessions, LIVE_MS } = require('../lib/providers/gemini.js');
const { configDirs, planConfig, status, NAME, TIMEOUT_MS } = require('../lib/providers/gemini-config.js');

const WORK = 'C:\\fixture\\birds';
const SID = '5e0c1d2a-3b4c-4d5e-8f60-718293a4b5c6';
const KEY = 'gemini:' + SID;
const START = 1800000000000;
const rootOf = cwd => ({ root: cwd, real: cwd, ws: contract.wsKey(cwd), name: contract.flavour(cwd).basename(cwd) });
const iso = ms => new Date(ms).toISOString();
const payload = (event, fields = {}, at = START) => ({
  session_id: SID, transcript_path: 'C:\\private\\chats\\session.jsonl', cwd: WORK, hook_event_name: event, timestamp: iso(at), ...fields
});
const read = (file = WORK + '\\list.csv') => ({ tool_name: 'read_file', tool_input: { file_path: file } });
const normalise = (adapters = [createAdapter()]) => createNormaliser({ adapters, rootInfo: rootOf });
const feed = (monitor, event, fields, at = START, route = 'gemini') => monitor.feed(payload(event, fields, at), { t: at, route, source: 'hook' });
const pick = (events, ...keys) => events.map(e => keys.map(k => e[k]));

function temp(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'wyarden-gemini-test-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/* ---------- the hooks ---------- */

test('a turn: the session, the prompt, a call paired with its end by its input, a permission wait, and the end of the turn', () => {
  const monitor = normalise();
  const start = feed(monitor, 'SessionStart', { source: 'startup' });
  assert.equal(start.key, KEY);
  assert.deepEqual(pick(start.events, 'ev', 'grade', 'src', 'source', 'at'), [['session.start', 'exact', 'hook:SessionStart', 'startup', START]]);
  assert.deepEqual(start.events[0].root, { name: 'birds' });
  const [turn] = feed(monitor, 'BeforeAgent', { prompt: 'An invented prompt about birds.' }, START + 10).events;
  assert.deepEqual([turn.ev, turn.chars], ['turn.start', 31]);
  assert.match(turn.turn, /^turn-/);

  const before = feed(monitor, 'BeforeTool', read(), START + 20).events;
  assert.deepEqual(pick(before, 'ev', 'grade', 'tool', 'class'), [['tool.start', 'exact', 'read_file', 'read'], ['resource.touch', 'derived', undefined, undefined]]);
  assert.match(before[0].call, /^call-/);
  assert.match(before[0].hash, /^[0-9a-f]{8}$/);
  assert.deepEqual([before[1].kind, before[1].op, before[1].path, before[1].call], ['file', 'read', 'list.csv', before[0].call]);
  const [wait] = feed(monitor, 'Notification', { notification_type: 'ToolPermission', message: 'Invented question.' }, START + 25).events;
  assert.deepEqual([wait.ev, wait.why, wait.tool], ['wait.start', 'permission', 'read_file']);
  // Another call of the same tool starts and ends first: each end finds its own start by its input.
  const other = feed(monitor, 'BeforeTool', read(WORK + '\\notes.md'), START + 30).events[0];
  const after = feed(monitor, 'AfterTool', { ...read(), tool_response: { llmContent: 'invented' } }, START + 60).events;
  assert.deepEqual(pick(after, 'ev', 'answer', 'call', 'ok', 'ms', 'grade'),
    [['wait.end', 'allowed', undefined, undefined, undefined, 'derived'], ['tool.end', undefined, before[0].call, true, 40, 'exact']]);
  const failed = feed(monitor, 'AfterTool', { ...read(WORK + '\\notes.md'), tool_response: { error: { message: 'invented' } } }, START + 70).events;
  assert.deepEqual(pick(failed, 'ev', 'call', 'ok', 'error'), [['tool.end', other.call, false, 'tool_error']]);
  // A shell call with no AfterTool (the user refused it) ends with the turn, its result unknown.
  const shell = feed(monitor, 'BeforeTool', { tool_name: 'run_shell_command', tool_input: { command: 'sort invented-list', dir_path: WORK } }, START + 80).events;
  assert.deepEqual(pick(shell, 'ev', 'class'), [['tool.start', 'execute']]);
  const end = feed(monitor, 'AfterAgent', { prompt: 'An invented prompt about birds.', prompt_response: 'Sorted. Anything else?' }, START + 90).events;
  assert.deepEqual(pick(end, 'ev', 'call', 'ok', 'outcome', 'asks', 'grade'),
    [['tool.end', shell[0].call, null, undefined, undefined, 'derived'], ['turn.end', undefined, undefined, 'done', true, 'exact']]);
  const all = JSON.stringify([start, turn, before, after, failed, shell, end]);
  assert.doesNotMatch(all, /invented prompt|Sorted|sort invented|private|Invented question/i, 'no prompt, answer, command or path of the payload is kept');
});

test('an end whose start was not seen, an end matched by its tool only, an MCP call, and the session end that closes what is open', () => {
  const monitor = normalise();
  const orphan = feed(monitor, 'AfterTool', { ...read(), tool_response: {} }).events;
  assert.deepEqual(pick(orphan, 'ev', 'ok', 'ms', 'grade'), [['tool.end', true, undefined, 'derived'], ['resource.touch', undefined, undefined, 'derived']]);
  const started = feed(monitor, 'BeforeTool', read(), START + 5).events[0];
  const changed = feed(monitor, 'AfterTool', { tool_name: 'read_file', tool_input: { file_path: WORK + '\\list.csv', offset: 10 }, tool_response: {} }, START + 9).events;
  assert.deepEqual(pick(changed, 'ev', 'call', 'grade'), [['tool.end', started.call, 'derived']], 'its input differs: matched by its tool, derived');
  const mcp = { tool_name: 'mcp_fixture_check', tool_input: { query: 'invented' }, mcp_context: { server_name: 'fixture_server', tool_name: 'check', command: 'private-server' } };
  const [mcpStart] = feed(monitor, 'BeforeTool', mcp, START + 20).events;
  assert.deepEqual([mcpStart.ev, mcpStart.server, mcpStart.tool, mcpStart.class], ['mcp.start', 'fixture_server', 'check', undefined]);
  const [plain] = feed(monitor, 'BeforeTool', { tool_name: 'mcp_unnamed_tool', tool_input: {} }, START + 21).events;
  assert.deepEqual([plain.ev, plain.class], ['tool.start', 'mcp'], 'an MCP tool with no context is a tool of class mcp');
  feed(monitor, 'BeforeAgent', {}, START + 22);
  const before = feed(monitor, 'BeforeTool', read(), START + 25).events[0];
  const bye = feed(monitor, 'SessionEnd', { reason: 'exit' }, START + 30).events;
  assert.deepEqual(pick(bye, 'ev', 'call', 'ok', 'outcome', 'reason'), [
    ['tool.end', before.call, null, undefined, undefined], ['turn.end', undefined, undefined, 'interrupted', undefined],
    ['session.end', undefined, undefined, undefined, 'exit']
  ], 'the calls BeforeAgent closed are not closed again');
  assert.equal(monitor.size(), 0, 'nothing of the session is kept after its end');
});

test('only Gemini CLI\'s own payloads, on its own route, are taken: Antigravity\'s, Codex\'s, Claude Code\'s and Grok Build\'s are refused', () => {
  const monitor = normalise(collectors.adapters());
  assert.equal(feed(monitor, 'SessionStart').key, KEY);
  const refused = [
    { hookEventName: 'SessionStart', conversationId: SID, workspacePaths: [WORK], cwd: WORK, modelName: 'fixture-model' },
    { hookEventName: 'PreToolUse', conversationId: SID, cwd: WORK, stepIdx: 1, toolCall: { name: 'read_file', args: { Path: WORK } } },
    { hook_event_name: 'SessionStart', session_id: SID, cwd: WORK, transcript_path: null, model: 'm', permission_mode: 'default', source: 'startup' },
    { hook_event_name: 'BeforeTool', session_id: SID, cwd: WORK, turn_id: 't', tool_name: 'read_file', tool_input: {}, timestamp: iso(START) },
    { hook_event_name: 'SessionStart', session_id: SID, cwd: WORK, transcript_path: 'C:\\x.jsonl', source: 'startup' },
    { hookEventName: 'SessionStart', hook_event_name: 'SessionStart', sessionId: SID, session_id: SID, cwd: WORK, timestamp: iso(START) },
    payload('PreCompress'), payload('BeforeTool'), payload('BeforeTool', { tool_name: 'read_file', tool_input: [] }),
    payload('SessionStart', { session_id: '../escape' }), payload('SessionStart', { cwd: 'relative\\folder' }), payload('SessionStart', { timestamp: '' }),
    null, [], 'SessionStart'
  ];
  for (const value of refused) assert.equal(monitor.feed(value, { t: START, route: 'gemini', source: 'hook' }), null, JSON.stringify(value));
  for (const route of ['antigravity', 'codex', 'grok']) assert.equal(feed(monitor, 'SessionStart', {}, START, route), null, route);
  assert.equal(monitor.feed(payload('SessionStart'), { t: START, route: 'gemini', source: 'transcript' }), null);
  assert.deepEqual(EVENTS, ['SessionStart', 'SessionEnd', 'BeforeAgent', 'AfterAgent', 'BeforeTool', 'AfterTool', 'Notification']);
});

/* ---------- the bridge's answer ---------- */

test('the bridge answers {} to every Gemini CLI event, with or without a hub: it never approves or denies a call', () => {
  const bridge = path.join(__dirname, '..', 'lib', 'hook-bridge.js');
  const run = (provider, event, body) => {
    const done = spawnSync(process.execPath, [bridge, provider, event], { input: JSON.stringify(body), encoding: 'utf8', timeout: 20000 });
    assert.equal(done.status, 0, done.stderr);
    return JSON.parse(done.stdout);
  };
  for (const event of EVENTS) assert.deepEqual(run('gemini', event, payload(event, read())), {}, event);
  assert.deepEqual(run('gemini', 'BeforeTool', payload('AfterTool', read())), {}, 'a payload of another event is dropped, and answered the same');
  assert.deepEqual(run('antigravity', 'PreToolUse', { conversationId: SID }), { decision: 'allow' }, 'the answer is the provider\'s own');
});

/* ---------- the collector's set-up ---------- */

test('set-up adds one command hook per event to settings.json, keeps the rest of it, and removal takes back only its own', t => {
  const home = temp(t), dir = path.join(home, '.gemini');
  fs.mkdirSync(path.join(dir, 'tmp'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'config'));
  const antigravity = '{"wyarden-monitor-antigravity":{"PreToolUse":[]},"other":"invented"}\n';
  fs.writeFileSync(path.join(dir, 'config', 'hooks.json'), antigravity);
  const original = { general: { vimMode: true }, hooks: { enabled: true, disabled: ['invented-hook'], notifications: false,
    BeforeTool: [{ matcher: 'write_file', hooks: [{ type: 'command', command: 'invented-guard' }] }] } };
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify(original, null, 2) + '\n');
  const commandFor = (provider, event) => "'node' '/fixture/collector-v2.js' " + provider + ' ' + event;

  assert.deepEqual(configDirs({ home, env: {} }), [dir]);
  assert.deepEqual(configDirs({ home: temp(t), env: {} }), [], 'no records folder and no gemini command: not offered');
  assert.deepEqual(configDirs({ home: temp(t), env: { GEMINI_CLI_HOME: home } }), [dir], 'GEMINI_CLI_HOME names the home');
  assert.equal(status([dir], null).state, 'missing');

  const add = install.planProvider('gemini', null, [dir], { mode: 'add', commandFor });
  assert.deepEqual(add.map(c => [c.file, c.changed, !c.error]), [[file, true, true]]);
  assert.deepEqual(install.apply(add).map(r => r.written), [true]);
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(after.general, original.general);
  assert.deepEqual([after.hooks.enabled, after.hooks.disabled, after.hooks.notifications], [true, ['invented-hook'], false], 'Gemini CLI\'s own hook settings stay');
  assert.deepEqual(after.hooks.BeforeTool[0], original.hooks.BeforeTool[0], 'the other hook stays, and first');
  for (const event of EVENTS) {
    const groups = after.hooks[event], ours = groups[groups.length - 1];
    assert.deepEqual(ours.hooks, [{ type: 'command', name: NAME, command: commandFor('gemini', event), timeout: TIMEOUT_MS }], event);
    assert.equal(ours.matcher, event === 'BeforeTool' || event === 'AfterTool' ? '*' : undefined, event);
  }
  assert.equal(status([dir], null, { commandFor }).state, 'installed');
  assert.equal(planConfig(null, { dirs: [dir], commandFor })[0].changed, false, 'a second set-up changes nothing');
  assert.equal(fs.readFileSync(path.join(dir, 'config', 'hooks.json'), 'utf8'), antigravity, 'Antigravity\'s hooks are not touched');

  const remove = install.planProvider('gemini', null, [dir], { mode: 'remove' });
  assert.deepEqual(install.apply(remove).map(r => r.written), [true]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), original);
  assert.equal(fs.readFileSync(path.join(dir, 'config', 'hooks.json'), 'utf8'), antigravity);
  assert.throws(() => planConfig(null, { dirs: [dir], mode: 'add' }), /command is needed/);
  fs.writeFileSync(file, '{ not json');
  assert.ok(planConfig(null, { dirs: [dir], commandFor })[0].error, 'a file that is not JSON is refused');
});

/* ---------- sessions found from their records ---------- */

test('a session whose record was written lately is found, with the folder its project works in; old, foreign and subagent records are not', t => {
  const home = temp(t), work = path.join(home, 'birds');
  fs.mkdirSync(work);
  const project = (name, root = work) => {
    const folder = path.join(home, '.gemini', 'tmp', name);
    fs.mkdirSync(path.join(folder, 'chats'), { recursive: true });
    fs.writeFileSync(path.join(folder, '.project_root'), root);
    return path.join(folder, 'chats');
  };
  const recordIn = (chats, id, head = {}, name = 'session-2026-12-01T04-05-' + id.slice(0, 8) + '.jsonl') => {
    const file = path.join(chats, name);
    fs.writeFileSync(file, JSON.stringify({ sessionId: id, projectHash: 'invented-hash', startTime: iso(START), lastUpdated: iso(START), kind: 'main', ...head }) +
      '\n' + JSON.stringify({ id: 'm1', type: 'user', content: [{ text: 'Invented.' }] }) + '\n');
    return file;
  };
  const chats = project('project-a'), others = project('project-c');
  const live = recordIn(chats, SID);
  const old = recordIn(chats, 'aaaaaaaa-1111-4222-8333-444444444444');
  const past = (Date.now() - LIVE_MS - 60000) / 1000;
  fs.utimesSync(old, past, past);
  recordIn(others, 'bbbbbbbb-1111-4222-8333-444444444444', { kind: 'subagent' });
  recordIn(others, 'cccccccc-1111-4222-8333-444444444444', {}, 'session-2026-12-01T04-05-dddddddd.jsonl');
  recordIn(others, 'eeeeeeee-1111-4222-8333-444444444444', { projectHash: undefined });
  recordIn(project('project-b', 'relative\\root'), 'ffffffff-1111-4222-8333-444444444444');
  const brain = path.join(home, '.gemini', 'antigravity', 'brain', SID);
  fs.mkdirSync(brain, { recursive: true });
  fs.writeFileSync(path.join(brain, 'transcript_full.jsonl'), '{}\n');

  assert.deepEqual(liveGeminiSessions({ home, env: {} }), [{ agent: 'gemini', session: SID, cwd: work, transcript: live }]);
  assert.deepEqual(liveGeminiSessions({ home, env: {}, now: Date.now() + 2 * LIVE_MS }), [], 'not written for LIVE_MS: not live');
  assert.deepEqual(liveGeminiSessions({ home: temp(t), env: {} }), [], 'no records folder');
  assert.deepEqual(liveGeminiSessions({ home: temp(t), env: { GEMINI_CLI_HOME: home } }).map(s => s.session), [SID]);
  assert.deepEqual(liveGeminiSessions({ home: 'relative', env: {} }), []);
});

/* ---------- live-check --dir ergonomics ---------- */

test('live-check --dir validates an existing folder and never deletes the user\'s directory or pre-existing files', t => {
  const { parseArgs, prepareWorkDir, runsFor } = require('../tools/live-check.js');
  const trusted = temp(t);
  const file = path.join(trusted, 'existing.txt');
  fs.writeFileSync(file, 'keep me\n');

  const parsed = parseArgs(['--run', '--dir', trusted, '--within', '45', 'gemini']);
  assert.deepEqual(parsed, { within: 45, run: true, dir: path.resolve(trusted), asked: ['gemini'], error: null });
  assert.equal(parseArgs(['--dir=' + trusted]).dir, path.resolve(trusted));
  assert.match(parseArgs(['--dir', path.join(trusted, 'missing')]).error, /Not an existing folder/);
  assert.match(parseArgs(['--dir', file]).error, /Not an existing folder/);
  assert.match(parseArgs(['--dir']).error, /--dir needs a folder path/);
  assert.match(parseArgs(['--dir=']).error, /--dir needs a folder path/);
  assert.match(parseArgs(['--bogus']).error, /Unknown option/);

  // Empty trusted folder (no README.md): creates only wyarden-live-check-README.md and removes only that file.
  const created = prepareWorkDir(trusted);
  assert.equal(created.dir, trusted);
  assert.equal(created.fileName, 'wyarden-live-check-README.md');
  assert.equal(created.ownedDir, false);
  const tempReadme = path.join(trusted, 'wyarden-live-check-README.md');
  assert.ok(fs.existsSync(tempReadme));
  assert.match(runsFor(created.fileName).gemini[1][1], /wyarden-live-check-README\.md/);
  created.cleanup();
  assert.ok(fs.existsSync(trusted), 'the user\'s folder is never removed');
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep me\n');
  assert.ok(!fs.existsSync(tempReadme), 'only the file we created is removed');

  // Pre-existing wyarden-live-check-README.md: never overwritten and never deleted.
  fs.writeFileSync(tempReadme, 'user file\n');
  const existingDisposable = prepareWorkDir(trusted);
  assert.equal(fs.readFileSync(tempReadme, 'utf8'), 'user file\n');
  existingDisposable.cleanup();
  assert.equal(fs.readFileSync(tempReadme, 'utf8'), 'user file\n');

  // Folder with an existing README.md: uses README.md without creating or removing anything.
  const readme = path.join(trusted, 'README.md');
  fs.writeFileSync(readme, 'Project readme\n');
  const reused = prepareWorkDir(trusted);
  assert.equal(reused.fileName, 'README.md');
  assert.equal(reused.ownedDir, false);
  reused.cleanup();
  assert.equal(fs.readFileSync(readme, 'utf8'), 'Project readme\n');

  // Without --dir: creates and removes its own temporary folder.
  const fresh = prepareWorkDir(null);
  assert.equal(fresh.ownedDir, true);
  assert.ok(fs.existsSync(path.join(fresh.dir, 'README.md')));
  fresh.cleanup();
  assert.ok(!fs.existsSync(fresh.dir));
});

test('isGeminiFolderTrusted evaluates trustedFolders.json rules with Windows/POSIX normalization and DO_NOT_TRUST precedence', t => {
  const { isGeminiFolderTrusted, describeSetupState } = require('../tools/live-check.js');
  const writeTrusted = rules => {
    const geminiHome = temp(t);
    fs.writeFileSync(path.join(geminiHome, 'trustedFolders.json'), typeof rules === 'string' ? rules : JSON.stringify(rules, null, 2));
    return geminiHome;
  };

  // Exact TRUST_FOLDER, descendant match, Windows case/slash/trailing-slash normalization, and no prefix bleed.
  const winHome = writeTrusted({
    'C:/Fixture/Birds/': 'TRUST_FOLDER',
    'C:\\Fixture\\Parent\\Anchor': 'TRUST_PARENT',
    'C:/Fixture/Parent/Blocked': 'DO_NOT_TRUST',
    'C:/Fixture/BlockedParent': 'DO_NOT_TRUST',
    'C:/Fixture/BlockedParent/AllowedChild': 'TRUST_FOLDER',
    'C:/Fixture/Invalid': 'MAYBE'
  });
  assert.equal(isGeminiFolderTrusted('c:\\fixture\\birds', winHome), true, 'exact TRUST_FOLDER with different case and slashes');
  assert.equal(isGeminiFolderTrusted('C:\\FIXTURE\\BIRDS\\nested\\dir', winHome), true, 'descendant of TRUST_FOLDER');
  assert.equal(isGeminiFolderTrusted('C:\\Fixture\\Birds2', winHome), false, 'shared path prefix is not trusted');
  assert.equal(isGeminiFolderTrusted('C:\\Fixture\\Parent', winHome), true, 'TRUST_PARENT trusts the parent folder itself');
  assert.equal(isGeminiFolderTrusted('C:\\Fixture\\Parent\\Sibling\\Sub', winHome), true, 'TRUST_PARENT trusts siblings and their subfolders');
  assert.equal(isGeminiFolderTrusted('C:\\Fixture\\Parent2\\Sibling', winHome), false, 'TRUST_PARENT does not bleed across prefix');
  assert.equal(isGeminiFolderTrusted('C:\\Fixture\\Parent\\Blocked', winHome), false, 'child DO_NOT_TRUST overrides ancestor TRUST_PARENT');
  assert.equal(isGeminiFolderTrusted('C:\\Fixture\\Parent\\Blocked\\Deep', winHome), false, 'descendant of DO_NOT_TRUST stays untrusted');
  assert.equal(isGeminiFolderTrusted('C:\\Fixture\\BlockedParent\\Other', winHome), false, 'ancestor DO_NOT_TRUST blocks children');
  assert.equal(isGeminiFolderTrusted('C:\\Fixture\\BlockedParent\\AllowedChild\\Sub', winHome), true, 'more specific TRUST_FOLDER overrides ancestor DO_NOT_TRUST');
  assert.equal(isGeminiFolderTrusted('C:\\Fixture\\Invalid', winHome), false, 'unknown trust levels are ignored');

  // Same effective path: DO_NOT_TRUST wins regardless of key order or TRUST_PARENT sibling length.
  const tieHome = writeTrusted({
    'C:/Fixture/Tie/VeryLongSiblingNameForParentRule': 'TRUST_PARENT',
    'c:\\fixture\\tie': 'DO_NOT_TRUST',
    'C:/Fixture/Exact': 'TRUST_FOLDER',
    'c:\\fixture\\exact\\': 'DO_NOT_TRUST'
  });
  assert.equal(isGeminiFolderTrusted('C:\\Fixture\\Tie\\Child', tieHome), false, 'DO_NOT_TRUST beats TRUST_PARENT at the same effective path');
  assert.equal(isGeminiFolderTrusted('C:\\Fixture\\Exact', tieHome), false, 'DO_NOT_TRUST beats TRUST_FOLDER at the same effective path');

  // POSIX rules and UTF-8 BOM.
  const posixHome = writeTrusted('\ufeff' + JSON.stringify({
    '/fixture/work': 'TRUST_FOLDER',
    '/fixture/work/secret': 'DO_NOT_TRUST',
    '/fixture/org/repo': 'TRUST_PARENT'
  }));
  assert.equal(isGeminiFolderTrusted('/fixture/work', posixHome), true);
  assert.equal(isGeminiFolderTrusted('/fixture/work/app', posixHome), true);
  assert.equal(isGeminiFolderTrusted('/fixture/work2', posixHome), false);
  assert.equal(isGeminiFolderTrusted('/fixture/work/secret/sub', posixHome), false);
  assert.equal(isGeminiFolderTrusted('/fixture/org/other', posixHome), true);
  assert.equal(isGeminiFolderTrusted('C:\\fixture\\work', posixHome), false, 'different path flavour never matches');

  // Real directory on disk (handles realpath / 8.3 short paths on Windows).
  const realDir = temp(t);
  const realHome = writeTrusted({ [realDir.replace(/\\/g, '/')]: 'TRUST_FOLDER' });
  assert.equal(isGeminiFolderTrusted(realDir, realHome), true);

  // Missing, unreadable, malformed, or non-object trustedFolders.json, and missing arguments.
  assert.equal(isGeminiFolderTrusted(WORK, temp(t)), false, 'missing trustedFolders.json');
  assert.equal(isGeminiFolderTrusted(WORK, writeTrusted('{ bad json')), false, 'malformed JSON');
  assert.equal(isGeminiFolderTrusted(WORK, writeTrusted('[]')), false, 'array JSON');
  assert.equal(isGeminiFolderTrusted(WORK, writeTrusted('null')), false, 'null JSON');
  assert.equal(isGeminiFolderTrusted('', winHome), false);
  assert.equal(isGeminiFolderTrusted(WORK, null), false);

  // Diagnostic state descriptions for live-check output.
  assert.match(describeSetupState('missing', null), /hooks not installed.*Set Up Collectors/);
  assert.match(describeSetupState('bridge-unavailable', { exists: false, changed: true }), /collector-v2\.js is missing/);
  assert.match(describeSetupState('bridge-unavailable', { exists: true, changed: true }), /earlier build/);
  assert.match(describeSetupState('bridge-unavailable', { error: 'ACL failed' }), /ACL failed/);
  assert.equal(describeSetupState('installed', null), 'installed');
});
