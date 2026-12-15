// The files and folders a shell command names (lib/shell-paths.js): which words become paths, which never do,
// and that a provider's shell call carries them without carrying its command.
// Everything is made in a temporary folder; the names and the "secret" below are invented.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { shellPaths, commandLine, MAX_TOUCHES } = require('../lib/shell-paths.js');
const { createNormaliser } = require('../lib/normalise.js');

const WIN = process.platform === 'win32';
const top = fs.mkdtempSync(path.join(os.tmpdir(), 'wyarden-shell-'));
const proj = path.join(top, 'proj');
const put = (rel, text = 'x') => {
  const file = path.join(top, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
for (const rel of ['proj/src/a.js', 'proj/src/b.txt', 'proj/src/deep/c.md', 'proj/notes.md', 'proj/My Folder/c d.txt', 'away/x.log']) put(rel);
fs.mkdirSync(path.join(proj, 'build'));
fs.mkdirSync(path.join(proj, '.git'));          // so the session's root is this folder, wherever the temporary folder is
test.after(() => fs.rmSync(top, { recursive: true, force: true }));

/** What a command names, as [path from the project with forward slashes, kind, op], sorted. */
const named = (command, options = {}) => shellPaths(command, { cwd: proj, root: proj, shell: 'posix', home: top, ...options })
  .map(hit => [path.relative(proj, hit.path).split(path.sep).join('/'), hit.kind, hit.op])
  .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

test('a command that reads: its files, the folder it searches, quoted and escaped names, a pattern', () => {
  assert.deepEqual(named('cat src/a.js'), [['src/a.js', 'file', 'read']]);
  assert.deepEqual(named('head -n 5 notes.md && tail -3 src/b.txt'), [['notes.md', 'file', 'read'], ['src/b.txt', 'file', 'read']]);
  assert.deepEqual(named('grep -rn "TODO" src'), [['src', 'dir', 'search']], 'the first word is what to look for');
  assert.deepEqual(named('rg foo src/a.js notes.md'), [['notes.md', 'file', 'read'], ['src/a.js', 'file', 'read']]);
  assert.deepEqual(named('cat "My Folder/c d.txt"'), [['My Folder/c d.txt', 'file', 'read']]);
  assert.deepEqual(named('cat My\\ Folder/c\\ d.txt'), [['My Folder/c d.txt', 'file', 'read']]);
  assert.deepEqual(named('ls src/*.js'), [['src', 'dir', 'search']], 'a pattern names the folder it is in');
  assert.deepEqual(named('if [ -f notes.md ]; then cat notes.md; fi'), [['notes.md', 'file', 'read']]);
});

test('a command that writes: redirects, removals, new folders, copies and moves', () => {
  assert.deepEqual(named('cat src/a.js | grep -n "x" > out.txt'), [['out.txt', 'file', 'write'], ['src/a.js', 'file', 'read']]);
  assert.deepEqual(named('echo hi >> notes.md 2>&1'), [['notes.md', 'file', 'write']]);
  assert.deepEqual(named('rm -rf build src/b.txt'), [['build', 'dir', 'write'], ['src/b.txt', 'file', 'write']]);
  assert.deepEqual(named('rm gone.txt'), [['gone.txt', 'file', 'write']], 'a removed file is gone by the time a transcript is read');
  assert.deepEqual(named('mkdir -p new/deep && touch new/deep/x.txt'), [['new/deep', 'dir', 'write']], 'a file in a folder that is not there yet is not guessed');
  assert.deepEqual(named('cp src/a.js build/'), [['build/a.js', 'file', 'write'], ['src/a.js', 'file', 'read']]);
  assert.deepEqual(named('mv notes.md docs.md'), [['docs.md', 'file', 'write'], ['notes.md', 'file', 'write']]);
  assert.deepEqual(named('sed -i "s/a/b/" notes.md'), [['notes.md', 'file', 'write']]);
  assert.deepEqual(named('cat notes.md > notes.md'), [['notes.md', 'file', 'write']], 'one file, its strongest use');
  assert.deepEqual(named("cat <<'EOF' > made.txt\nsrc/a.js is text here\nEOF\ncat notes.md"),
    [['made.txt', 'file', 'write'], ['notes.md', 'file', 'read']], 'the lines of a here-document are text');
  assert.deepEqual(named('git commit -m "$(cat <<\'EOF\'\nDon\'t rm notes.md (yet)\nEOF\n)" && cat src/a.js'),
    [['src/a.js', 'file', 'read']], 'a message in a here-document is text, its apostrophes and brackets too');
});

test('what never becomes a path: text, option values, variables, addresses, other machines, what is not there', () => {
  for (const command of [
    'curl -H "Authorization: Bearer sk-secret/abc.def" https://example.com/src/a.js',
    'echo src/a.js',
    'git commit -m "touch src/a.js"',
    'git checkout main',
    'npm run build',
    'cat missing.txt',
    'cat $FILE "$DIR/src/a.js" `pwd`/notes.md',
    'node -e "require(\'./src/a.js\')"',
    'rm "$TARGET"',
    'cat //server/share/notes.md',
    'scp host:notes.md user@host:src/a.js',
    'touch -d "2 days ago"',
    'chmod 755',
    'ls .',
    ''
  ]) assert.deepEqual(named(command), [], command);
  assert.deepEqual(named('cat notes.md', { cwd: path.join(top, 'not-there') }), [], 'a folder that is not there has nothing in it');
  assert.deepEqual(named('cat notes.md', { cwd: WIN ? '\\\\server\\share\\proj' : '//server/share/proj' }), [], 'a folder on another machine is not looked at');
  for (const junk of [null, undefined, 7, {}, [], 'cat "src/a.js', "cat 'src/a.js", 'cat $(', 'x'.repeat(100000), '>', '<<', '| | ;;', '{}{}']) {
    assert.ok(Array.isArray(shellPaths(junk, { cwd: proj })), 'never throws');
  }
  assert.deepEqual(shellPaths('cat notes.md'), [], 'no folder given');
});

test('the folder a command runs in: cd, git -C, a command inside a command, a program that is a project file', () => {
  assert.deepEqual(named('cd src && cat a.js'), [['src/a.js', 'file', 'read']]);
  assert.deepEqual(named('cd nowhere && cat notes.md'), [], 'after a folder that cannot be worked out, a relative word has no meaning');
  assert.deepEqual(named('cd src/deep; cat ../b.txt'), [['src/b.txt', 'file', 'read']]);
  assert.deepEqual(named('git -C src diff a.js'), [['src/a.js', 'file', 'read']]);
  assert.deepEqual(named('git rm src/b.txt'), [['src/b.txt', 'file', 'write']]);
  assert.deepEqual(named('bash -lc "cat src/a.js"'), [['src/a.js', 'file', 'read']]);
  assert.deepEqual(named('cat "$(ls src/*.js)"'), [['src', 'dir', 'search']]);
  assert.deepEqual(named('node src/a.js --out=build/o.json notes.md'), [['build/o.json', 'file', 'write'], ['notes.md', 'file', 'read'], ['src/a.js', 'file', 'read']]);
  assert.deepEqual(named('prettier --write src/a.js'), [['src/a.js', 'file', 'unknown']], 'a command with no table: what it does is not known');
  assert.deepEqual(named('./src/a.js build'), [['src/a.js', 'file', 'read']]);
  assert.deepEqual(named('pandoc notes.md -o out.pdf'), [['notes.md', 'file', 'unknown'], ['out.pdf', 'file', 'write']]);
  assert.deepEqual(named('sudo env A=1 time cat notes.md'), [['notes.md', 'file', 'read']]);
});

test('outside the project: the home folder, the folder above, and no more than the limit', () => {
  assert.deepEqual(named('cat ~/away/x.log'), [['../away/x.log', 'file', 'read']]);
  assert.deepEqual(named('cat "$HOME/away/x.log" ../away/x.log'), [['../away/x.log', 'file', 'read']]);
  assert.deepEqual(named('cat ~other/away/x.log'), [], 'another account\'s home is not known');
  const many = Array.from({ length: 30 }, (_, i) => 'made-' + i + '.txt');
  assert.equal(named('touch ' + many.join(' ')).length, MAX_TOUCHES);
});

test('a path held in a name: one the command sets, a loop\'s, the folders the environment names', () => {
  assert.deepEqual(named('OUT=build/o.txt; cat src/a.js > "$OUT"'), [['build/o.txt', 'file', 'write'], ['src/a.js', 'file', 'read']]);
  assert.deepEqual(named('export DIR=src && cat "$DIR/a.js" ${DIR}/b.txt'), [['src/a.js', 'file', 'read'], ['src/b.txt', 'file', 'read']]);
  assert.deepEqual(named('for f in notes.md src/b.txt; do cat "$f"; done'), [['notes.md', 'file', 'read'], ['src/b.txt', 'file', 'read']]);
  assert.deepEqual(named('for f in src/*.js; do cat "$f"; done'), [['src', 'dir', 'search']], 'the files a pattern finds are not known: its folder is searched');
  assert.deepEqual(named('cat "$PWD/notes.md"; cd src && cat $PWD/a.js'), [['notes.md', 'file', 'read'], ['src/a.js', 'file', 'read']]);
  assert.deepEqual(named('cat "$TMP/x.log"', { env: { TMP: path.join(top, 'away') } }), [['../away/x.log', 'file', 'read']]);
  for (const command of [
    'F=$(mktemp); cat "$F"',                     // worked out when the command runs
    "F=notes.md; cat '$F'",                      // in single quotes it is text
    'F=notes.md; cat "\\$F"',
    'F=notes.md; F=$OTHER; cat $F',              // given a second value that is not known
    "F=notes.md bash -c 'cat $F'",               // another shell has its own names
    'F=notes.md cat $F',                         // set for the command only, after its words were read
    'cat ${F:-notes.md}',
    'cat "$SECRET_DIR/notes.md" $GITHUB_TOKEN'   // the environment is not looked in for any other name
  ]) assert.deepEqual(named(command), [], command);
});

test('PowerShell names: a text, a list, Join-Path, foreach, and what a pipe hands on', () => {
  const ps = command => named(command, { shell: 'powershell', env: { TEMP: path.join(top, 'away') } });
  assert.deepEqual(ps("$p = 'notes.md'; Get-Content $p"), [['notes.md', 'file', 'read']]);
  assert.deepEqual(ps('$dir = "src"; Remove-Item "$dir/b.txt"; Get-Content ${dir}/a.js'), [['src/a.js', 'file', 'read'], ['src/b.txt', 'file', 'write']]);
  assert.deepEqual(ps("$p = Join-Path src 'a.js'; Get-Content $p"), [['src/a.js', 'file', 'read']]);
  assert.deepEqual(ps("$p = Join-Path -Path $env:TEMP -ChildPath 'x.log'; Get-Content $p"), [['../away/x.log', 'file', 'read']]);
  assert.deepEqual(ps('Get-Content "$env:TEMP/x.log"'), [['../away/x.log', 'file', 'read']]);
  assert.deepEqual(ps("foreach ($f in 'notes.md', 'src/b.txt') { Get-Content $f }"), [['notes.md', 'file', 'read'], ['src/b.txt', 'file', 'read']]);
  assert.deepEqual(ps("$files = @('notes.md', 'src/b.txt'); foreach ($f in $files) { Remove-Item $f }"),
    [['notes.md', 'file', 'write'], ['src/b.txt', 'file', 'write']]);
  assert.deepEqual(ps("'notes.md', 'src/b.txt' | ForEach-Object { Get-Content $_ }"), [['notes.md', 'file', 'read'], ['src/b.txt', 'file', 'read']]);
  assert.deepEqual(ps("'a', 'b' | ForEach-Object { Get-Content \"src/$_.js\" }"), [['src/a.js', 'file', 'read']], 'src/b.js is not there');
  assert.deepEqual(ps("'notes.md', 'src/b.txt' | Set-Content out.txt"), [['out.txt', 'file', 'write']], 'a list that is piped is text, not files');
  assert.deepEqual(ps("& './src/a.js' build"), [['src/a.js', 'file', 'read']], 'after & a quoted text is a program');
  for (const command of [
    '$p = Get-Date; Get-Content $p',
    "$p = 'notes.md'; Get-Content '$p'",
    "$p = 'notes.md'; $p = Get-Date; Get-Content $p",
    "$item = 'notes.md'; Remove-Item $item.Name",                                        // a property is worked out when it runs
    "'notes.md' | ForEach-Object { $_ } | ForEach-Object { Remove-Item $_ }",            // what a block hands on is not known
    "$list = 'notes.md', 'src/b.txt' | Sort-Object; foreach ($f in $list) { Remove-Item $f }",
    'Get-Content $temp/x.log'                                                           // its own name, not the environment's
  ]) assert.deepEqual(ps(command), [], command);
});

test('PowerShell: named parameters, lists, assignments, here-strings', () => {
  const ps = command => named(command, { shell: 'powershell' });
  assert.deepEqual(ps('Get-Content -Path src/a.js -TotalCount 5'), [['src/a.js', 'file', 'read']]);
  assert.deepEqual(ps('Remove-Item src/b.txt, notes.md -Force'), [['notes.md', 'file', 'write'], ['src/b.txt', 'file', 'write']]);
  assert.deepEqual(ps('New-Item -ItemType Directory -Path made/sub -Force'), [['made/sub', 'dir', 'write']]);
  assert.deepEqual(ps('Copy-Item -Path src/a.js -Destination build'), [['build/a.js', 'file', 'write'], ['src/a.js', 'file', 'read']]);
  assert.deepEqual(ps('$text = Get-Content notes.md; $text | Out-File out.txt -Encoding utf8'), [['notes.md', 'file', 'read'], ['out.txt', 'file', 'write']]);
  assert.deepEqual(ps('Set-Content -Path made.txt -Value "src/a.js"'), [['made.txt', 'file', 'write']], 'a value is text');
  assert.deepEqual(ps('Select-String -Pattern "x" -Path src/*.js'), [['src', 'dir', 'search']]);
  assert.deepEqual(ps('Rename-Item -Path src/b.txt -NewName c.txt'), [['src/b.txt', 'file', 'write'], ['src/c.txt', 'file', 'write']], 'the new name is beside the old one');
  assert.deepEqual(ps("@'\nsrc/a.js\n'@ | Set-Content made.txt"), [['made.txt', 'file', 'write']]);
  assert.deepEqual(ps('pwsh -NoProfile -Command "Get-Content notes.md"'), [['notes.md', 'file', 'read']]);
  assert.deepEqual(ps('if (Test-Path notes.md) { Remove-Item notes.md }'), [['notes.md', 'file', 'write']]);
});

test('Windows spellings: backslashes, a drive written as a folder, the profile variable', { skip: !WIN }, () => {
  const ps = command => named(command, { shell: 'powershell' });
  assert.deepEqual(ps('Get-Content .\\src\\a.js; type "My Folder\\c d.txt"'), [['My Folder/c d.txt', 'file', 'read'], ['src/a.js', 'file', 'read']]);
  assert.deepEqual(ps('Get-Content "$env:USERPROFILE\\away\\x.log"'), [['../away/x.log', 'file', 'read']]);
  assert.deepEqual(ps('Get-Content "' + path.join(proj, 'notes.md') + '"'), [['notes.md', 'file', 'read']]);
  const drive = proj[0].toLowerCase(), asFolder = '/' + drive + proj.slice(2).split('\\').join('/');
  assert.deepEqual(named('cat "' + asFolder + '/notes.md" "' + proj + '\\src\\a.js"'), [['notes.md', 'file', 'read'], ['src/a.js', 'file', 'read']], 'Git Bash');
  assert.deepEqual(named('cat /tmp/notes.md nul > NUL'), [], 'another system\'s path, and a device');
});

test('a command given as a list is read as the same words', () => {
  assert.equal(commandLine('cat notes.md'), 'cat notes.md');
  assert.deepEqual(named(commandLine(['bash', '-lc', 'cat src/a.js'])), [['src/a.js', 'file', 'read']]);
  assert.deepEqual(named(commandLine(['cat', 'My Folder/c d.txt'])), [['My Folder/c d.txt', 'file', 'read']]);
  assert.ok(commandLine(['cat', "it's.txt"]).includes('it'));
  for (const other of [null, 7, {}, [], ['cat', 7]]) assert.equal(commandLine(other), '');
});

test('a Claude Code shell call carries the paths its command names, and none of the command', () => {
  const normaliser = createNormaliser({ home: '' });
  const feed = (tool, call, command) => normaliser.feed({
    hook_event_name: 'PreToolUse', session_id: 'shell-session-01', cwd: proj, tool_name: tool, tool_use_id: call, tool_input: { command }
  }, { t: 1000, route: 'claude', source: 'hook' });
  const touches = out => out.events.filter(e => e.ev === 'resource.touch')
    .map(e => [e.kind, e.op, typeof e.path === 'string' ? e.path : e.path.name + ' (outside)', e.src, e.call]);

  const bash = feed('Bash', 'toolu_sh1', 'cat src/a.js ../away/x.log | grep sk-PRIVATE-9 > out.txt');
  assert.ok(bash, 'the record passes the provider router');
  assert.deepEqual(touches(bash), [
    ['file', 'read', 'src/a.js', 'args:Bash', 'toolu_sh1'],
    ['file', 'read', 'x.log (outside)', 'args:Bash', 'toolu_sh1'],
    ['file', 'write', 'out.txt', 'args:Bash', 'toolu_sh1']
  ]);
  const outside = bash.events.find(e => e.ev === 'resource.touch' && typeof e.path === 'object');
  assert.equal(outside.path.outside, true);
  assert.ok(outside.path.path.endsWith('/away/x.log'), 'a file outside the root keeps its whole path');
  const text = JSON.stringify(bash.events);
  for (const word of ['sk-PRIVATE-9', 'cat ']) assert.equal(text.includes(word), false, 'no "' + word + '" in the events');

  const ps = feed('PowerShell', 'toolu_sh2', 'Remove-Item notes.md -Force');
  assert.deepEqual(touches(ps), [['file', 'write', 'notes.md', 'args:PowerShell', 'toolu_sh2']]);
});

test('Codex, Grok Build and Antigravity shell calls carry the same paths, and none of the command', () => {
  const touches = out => out.events.filter(e => e.ev === 'resource.touch').map(e => [e.kind, e.op, e.path, e.call]);
  const MARK = 'MARK_SHELL_77';

  const codex = createNormaliser({ adapters: [require('../lib/providers/codex.js').createAdapter({ salt: 'fixture' })] });
  const thread = { session_id: '01900000-0000-7000-8000-000000000009', cwd: proj, transcript_path: null, model: 'fixture-model', permission_mode: 'default' };
  codex.feed({ ...thread, hook_event_name: 'SessionStart', source: 'startup' }, { route: 'codex', source: 'hook', t: 1 });
  const fromCodex = codex.feed({ ...thread, hook_event_name: 'PreToolUse', turn_id: 'turn-1', tool_name: 'Bash', tool_use_id: 'call-1',
    tool_input: { command: 'cat src/a.js --token ' + MARK + ' > out.txt' } }, { route: 'codex', source: 'hook', t: 2 });
  assert.deepEqual(touches(fromCodex), [['file', 'write', 'out.txt', 'call-1'], ['file', 'read', 'src/a.js', 'call-1']]);

  const grok = createNormaliser({ adapters: [require('../lib/providers/grok.js').createAdapter()] });
  const fromGrok = grok.feed({ hookEventName: 'pre_tool_use', hook_event_name: 'PreToolUse', sessionId: 'grok-shell-01', session_id: 'grok-shell-01',
    cwd: proj, workspaceRoot: proj, timestamp: '2026-11-28T00:00:00.123Z', toolName: 'run_terminal_command', toolUseId: 'g-1',
    toolInput: { command: 'rm src/b.txt; echo ' + MARK } }, { route: 'grok', source: 'hook', t: 3 });
  assert.deepEqual(touches(fromGrok), [['file', 'write', 'src/b.txt', 'g-1']]);

  const agy = createNormaliser({ adapters: [require('../lib/providers/antigravity.js').createAdapter()] });
  const fromAgy = agy.feed({ hookEventName: 'PreToolUse', conversationId: '33c64cec-7651-4f4c-87a0-66883b3b263a', workspacePaths: [proj], cwd: proj, stepIdx: 1,
    toolCall: { name: 'run_command', args: { CommandLine: 'cat a.js ../notes.md "' + MARK + '"', Cwd: path.join(proj, 'src') } } }, { route: 'antigravity', source: 'hook', t: 4 });
  assert.deepEqual(touches(fromAgy), [['file', 'read', 'src/a.js', 'step-1'], ['file', 'read', 'notes.md', 'step-1']]);

  assert.equal(JSON.stringify([fromCodex.events, fromGrok.events, fromAgy.events]).includes(MARK), false, 'a word that names nothing on disk is not kept');
});
