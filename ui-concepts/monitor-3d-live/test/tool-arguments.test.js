// The files a call's arguments name (lib/arg-paths.js), and what each agent's calls say they touch because of it:
// an MCP tool's file under any argument name, a search of one file, a pattern's folder, an address that is fetched.
// Everything is made in a temporary folder; the names and the "secret" below are invented.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { argPaths, mcpTouches, MAX_FOUND } = require('../lib/arg-paths.js');
const contract = require('../lib/contract.js');
const { createNormaliser } = require('../lib/normalise.js');

const WIN = process.platform === 'win32';
const MARK = 'MARK_ARGS_41';
const top = fs.mkdtempSync(path.join(os.tmpdir(), 'wyarden-args-'));
const proj = path.join(top, 'proj');
const at = (...parts) => path.join(top, ...parts);
const put = (rel, text = 'x') => {
  const file = path.join(top, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
for (const rel of ['proj/src/a.js', 'proj/src/b.txt', 'proj/src/deep/c.md', 'proj/notes.md', 'away/x.log']) put(rel);
fs.mkdirSync(path.join(proj, '.git'));          // so the session's root is this folder, wherever the temporary folder is
test.after(() => fs.rmSync(top, { recursive: true, force: true }));

/** What a call's events say it touches: [kind, op, where], a file outside the project by its name. */
const touches = out => out.events.filter(e => e.ev === 'resource.touch')
  .map(e => [e.kind, e.op, e.url ?? (typeof e.path === 'string' ? e.path : e.path ? e.path.name + ' (outside)' : e.scheme)]);
const unmarked = (out, why) => assert.equal(JSON.stringify(out.events).includes(MARK), false, why || 'no argument text in the events');

test('an argument is a path only when it is, whole, the path of something on this machine\'s disk', () => {
  const names = (input, skip) => argPaths(input, skip).map(hit => [path.relative(top, hit.path).split(path.sep).join('/'), hit.kind]);
  assert.deepEqual(names({ local_path: at('away', 'x.log'), note: 'read src/a.js please', query: 'notes.md', count: 3, flag: true }),
    [['away/x.log', 'file']]);
  assert.deepEqual(names({ folder: at('proj', 'src') }), [['proj/src', 'dir']]);
  assert.deepEqual(names({ files: [{ as: 'index.html', path: at('proj', 'notes.md') }, { as: 'gone', path: at('proj', 'missing.md') }] }),
    [['proj/notes.md', 'file']], 'a list of files, and one that is not there');
  assert.deepEqual(names({ a: at('proj', 'notes.md'), b: [at('proj', 'notes.md')] }), [['proj/notes.md', 'file']], 'one file, once');
  assert.deepEqual(names({ a: { b: { c: { d: at('proj', 'notes.md') } } } }), [], 'no deeper than a field of a list\'s item');
  assert.deepEqual(names({ path: at('proj', 'notes.md'), other: at('proj', 'src', 'a.js') }, ['path']), [['proj/src/a.js', 'file']],
    'an argument its caller reads by name is left to the caller');
  assert.deepEqual(names({
    relative: 'src/a.js', text: 'see ' + at('proj', 'notes.md'), secret: 'sk-' + MARK, address: 'https://example.com/a.js',
    drive: path.parse(top).root, home: os.homedir(), share: WIN ? '\\\\server\\share\\notes.md' : '//server/share/notes.md'
  }), [], 'a relative name, a sentence, a secret, an address, the top of a drive, the home folder, another machine');
  const many = Array.from({ length: MAX_FOUND + 4 }, (_, i) => { put('proj/many/f' + i + '.txt'); return at('proj', 'many', 'f' + i + '.txt'); });
  assert.equal(argPaths({ many }).length, MAX_FOUND);
  for (const junk of [null, undefined, 7, 'text', [], [at('proj', 'notes.md')], { a: null }, { a: 'x'.repeat(100000) }]) {
    assert.deepEqual(argPaths(junk), [], 'never throws, and reads an object of arguments only');
  }
});

test('an MCP call names its file whole, an address without its query, and nothing relative', () => {
  const root = contract.rootInfo(proj);
  const got = input => mcpTouches(input, { root, cwd: proj, server: 'files' })
    .map(t => [t.kind, t.op, t.url ?? (typeof t.path === 'string' ? t.path : t.path ? t.path.name + ' (outside)' : t.scheme)]);
  assert.deepEqual(got({ path: at('proj', 'notes.md') }), [['file', 'unknown', 'notes.md']]);
  assert.deepEqual(got({ path: at('proj', 'src') }), [['dir', 'unknown', 'src']], 'a folder that is there is a folder');
  assert.deepEqual(got({ path: 'notes.md', file_path: 'src/a.js' }), [], 'only the server knows what a relative path is relative to');
  assert.deepEqual(got({ url: 'https://example.com/docs/page?token=' + MARK + '#part' }), [['url', 'unknown', 'https://example.com/docs/page']]);
  assert.deepEqual(got({ uri: 'notes://private/' + MARK }), [['mcp-resource', 'unknown', 'notes']]);
  assert.deepEqual(got({ target_file: at('away', 'x.log'), comment: MARK }), [['file', 'unknown', 'x.log (outside)']]);
  assert.deepEqual(mcpTouches({ path: at('proj', 'notes.md') }, {}), [], 'no session folder, nothing kept');
  assert.deepEqual(mcpTouches(null, { root, cwd: proj }), []);
});

test('Claude Code: an MCP tool\'s file under any name, a tool with no table, a search of one file, a pattern\'s folder', () => {
  const normaliser = createNormaliser({ home: '' });
  let n = 0;
  const feed = (tool, input) => normaliser.feed({
    hook_event_name: 'PreToolUse', session_id: 'args-session-01', cwd: proj, tool_name: tool, tool_use_id: 'toolu_arg' + (++n), tool_input: input
  }, { t: 1000 + n, route: 'claude', source: 'hook' });

  const upload = feed('mcp__files__upload', { local_path: at('away', 'x.log'), caption: MARK + ' words', files: [{ as: 'a', path: at('proj', 'src', 'a.js') }] });
  assert.ok(upload, 'the record passes the provider router');
  assert.deepEqual(touches(upload), [['file', 'unknown', 'x.log (outside)'], ['file', 'unknown', 'src/a.js']]);
  unmarked(upload);
  const outside = upload.events.find(e => e.ev === 'resource.touch' && typeof e.path === 'object');
  assert.ok(outside.path.path.endsWith('/away/x.log'), 'a file outside the root keeps its whole path');

  const unknown = feed('LSP', { operation: 'hover', filePath: at('proj', 'src', 'a.js'), symbol: MARK });
  assert.deepEqual(touches(unknown), [['file', 'unknown', 'src/a.js']], 'a tool the monitor has no table for');
  unmarked(unknown);

  assert.deepEqual(touches(feed('Grep', { pattern: MARK, path: at('proj', 'src', 'a.js') })), [['file', 'search', 'src/a.js']], 'a search of one file');
  assert.deepEqual(touches(feed('Grep', { pattern: MARK, path: 'src' })), [['dir', 'search', 'src']]);
  assert.deepEqual(touches(feed('Glob', { pattern: 'src/**/*.js' })), [['dir', 'search', 'src']], 'the folder a pattern starts in');
  assert.deepEqual(touches(feed('Glob', { pattern: 'deep/*.md', path: 'src' })), [['dir', 'search', 'src/deep']]);
  assert.deepEqual(touches(feed('Glob', { pattern: 'gone/*.md', path: 'src' })), [['dir', 'search', 'src']], 'a folder that is not there is not guessed');
  const everywhere = touches(feed('Glob', { pattern: '**/*.md' }));
  assert.deepEqual(everywhere.map(t => t.slice(0, 2)), [['dir', 'search']], 'a pattern with no folder searches where the call runs');
});

test('Codex: an MCP call carries the file and the address its arguments name', () => {
  const codex = createNormaliser({ adapters: [require('../lib/providers/codex.js').createAdapter({ salt: 'fixture' })] });
  const thread = { session_id: '01900000-0000-7000-8000-000000000041', cwd: proj, transcript_path: null, model: 'fixture-model', permission_mode: 'default' };
  codex.feed({ ...thread, hook_event_name: 'SessionStart', source: 'startup' }, { route: 'codex', source: 'hook', t: 1 });
  let n = 0;
  const feed = input => codex.feed({ ...thread, hook_event_name: 'PreToolUse', turn_id: 'turn-1', tool_name: 'mcp__files__read', tool_use_id: 'call-m' + (++n),
    tool_input: input }, { route: 'codex', source: 'hook', t: 2 + n });

  const whole = feed({ path: at('proj', 'notes.md'), note: MARK });
  assert.ok(whole, 'the record passes the provider router');
  assert.deepEqual(touches(whole), [['file', 'unknown', 'notes.md']]);
  assert.deepEqual(touches(feed({ path: 'notes.md', note: MARK })), [], 'a relative path is the server\'s to place');
  const mixed = feed({ url: 'https://example.com/docs/page?key=' + MARK, save_to: at('proj', 'src', 'b.txt') });
  assert.deepEqual(touches(mixed), [['url', 'unknown', 'https://example.com/docs/page'], ['file', 'unknown', 'src/b.txt']]);
  unmarked(whole); unmarked(mixed);
});

test('Grok Build: a fetched address, a search of one file or of no named folder, an MCP call plain and wrapped', () => {
  const grok = createNormaliser({ adapters: [require('../lib/providers/grok.js').createAdapter()] });
  let n = 0;
  const feed = (toolName, toolInput) => grok.feed({ hookEventName: 'pre_tool_use', hook_event_name: 'PreToolUse', sessionId: 'grok-args-01', session_id: 'grok-args-01',
    cwd: proj, workspaceRoot: proj, timestamp: '2026-11-28T00:00:00.123Z', toolName, toolUseId: 'g-' + (++n), toolInput }, { route: 'grok', source: 'hook', t: 3 + n });

  const fetched = feed('web_fetch', { url: 'https://example.com/docs/page?key=' + MARK + '#part' });
  assert.ok(fetched, 'the record passes the provider router');
  assert.deepEqual(touches(fetched), [['url', 'read', 'https://example.com/docs/page']]);
  unmarked(fetched);
  assert.deepEqual(touches(feed('grep', { pattern: MARK, path: at('proj', 'src', 'a.js') })), [['file', 'search', 'src/a.js']]);
  assert.deepEqual(touches(feed('grep', { pattern: MARK, path: at('proj', 'src') })), [['dir', 'search', 'src']]);
  assert.deepEqual(touches(feed('grep', { pattern: MARK })).map(t => t.slice(0, 2)), [['dir', 'search']], 'no folder named: the one the call runs in');

  const plain = feed('playwright__browser_navigate', { url: 'https://example.com/a?b=' + MARK });
  assert.deepEqual(plain.events.map(e => e.ev), ['mcp.start', 'resource.touch']);
  assert.deepEqual(touches(plain), [['url', 'unknown', 'https://example.com/a']]);
  const wrapped = feed('files__upload', { tool_name: 'upload', tool_input: { local_path: at('away', 'x.log'), caption: MARK } });
  assert.deepEqual(touches(wrapped), [['file', 'unknown', 'x.log (outside)']]);
  unmarked(plain); unmarked(wrapped);
});

test('Antigravity: the CLI\'s edit_file is a write, its subagent and question calls have their class, an MCP tool names its file', () => {
  const agy = createNormaliser({ adapters: [require('../lib/providers/antigravity.js').createAdapter()] });
  let step = 0;
  const feed = (name, args) => agy.feed({ hookEventName: 'PreToolUse', conversationId: '33c64cec-7651-4f4c-87a0-66883b3b263a', workspacePaths: [proj], cwd: proj,
    stepIdx: ++step, toolCall: { name, args } }, { route: 'antigravity', source: 'hook', t: 10 + step });

  const edit = feed('edit_file', { Path: at('proj', 'notes.md'), Target: MARK, Replacement: MARK + ' new' });
  assert.ok(edit, 'the record passes the provider router');
  assert.equal(edit.events[0].class, 'edit');
  assert.deepEqual(touches(edit), [['file', 'write', 'notes.md']]);
  unmarked(edit);
  assert.equal(feed('invoke_subagent', { Prompt: MARK }).events[0].class, 'agent');
  assert.equal(feed('ask_question', { Question: MARK }).events[0].class, 'ask');
  assert.deepEqual(touches(feed('grep_search', { SearchPath: at('proj', 'src', 'a.js'), Query: MARK })), [['file', 'search', 'src/a.js']]);
  assert.deepEqual(touches(feed('grep_search', { SearchPath: at('proj', 'src'), Query: MARK })), [['dir', 'search', 'src']]);
  const mcp = feed('mcp_files_upload', { local_path: at('away', 'x.log'), text: MARK });
  assert.deepEqual(touches(mcp), [['file', 'unknown', 'x.log (outside)']]);
  unmarked(mcp);
});
