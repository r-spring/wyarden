'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const C = require('../lib/contract.js');
const { createAlerts, sentence } = require('../lib/alerts.js');
const { presentation } = require('../lib/inspection.js');
const { createHubCore } = require('../lib/hub-core.js');
const { pidAlive } = require('../lib/discover.js');
const { createNormaliser } = require('../lib/normalise.js');
const { shellPaths, shellTouches, commandLine } = require('../lib/shell-paths.js');
const { readFileHistory } = require('../lib/file-history.js');
const geminiProvider = require('../lib/providers/gemini.js');
const { readThinking } = require('../lib/thinking.js');
const { readSession } = require('../lib/session-content.js');
const { buildBundle, parseReplayBundle, extractMarkers, defaultFilename } = require('../lib/replay-export.js');
const { readReplay } = require('../lib/replay.js');
const M = require('../media/model.js');
const L = require('../media/layout.js');
const N = require('../media/nav.js');
const TH = require('../media/themes.js');
const E = require('../media/engine.js');
const PageChips = require('../media/page-chips.js');
const lookLattice = require('../media/look-lattice.js');
const lookLoom = require('../media/look-loom.js');
const lookEditorTheme = require('../media/look-editor-theme.js');
const lookControlRoom = require('../media/look-control-room.js');
const lookPaper = require('../media/look-paper.js');
const lookElbows = require('../media/look-elbows.js');
const exportDemo = require('../tools/export-demo.js');
const liveCheck = require('../tools/live-check.js');
const pack = require('../tools/pack.js');

const isWin = process.platform === 'win32';
const baseEvt = (over = {}) => ({
  v: 1, t: 10000, agent: 'claude', session: 'sess-0001', ws: 'w1',
  ev: 'session.start', grade: 'exact', src: 'hook:SessionStart', ...over
});

test('contract.relativeIn slices using unfolded path length on case-folding roots', () => {
  if (!isWin) return;
  // Capital dotted I folds to two code units on toLowerCase(); relativeIn must keep the intact tail.
  const root = 'C:\\\u0130stanbul\\proj';
  const inside = 'C:\\\u0130stanbul\\proj\\src\\index.js';
  assert.equal(C.relativeIn(root, inside), 'src/index.js');
});

test('alerts handles prototype keys cleanly and treats clashes without waiting as alerts', () => {
  const next = createAlerts();
  next({ waiting: [], clashes: [] }, { own: 'w1', hub: false, waiting: true, clash: true });
  const out = next({
    waiting: [{ key: 'claude:s1', why: 'constructor', since: 50, owners: ['w1'] }],
    clashes: [{ id: 'a ~ b', sessions: ['claude:s1', 'codex:s2'], path: 'src/a.js', owners: ['w1'] }]
  }, { own: 'w1', hub: false, waiting: true, clash: true });
  assert.equal(out.length, 2);
  assert.ok(!sentence(out[0]).includes('function Object'));
  const clashOnly = createAlerts();
  clashOnly({ waiting: [], clashes: [] }, { own: 'w1', hub: false, waiting: true, clash: true });
  const cOut = clashOnly({
    clashes: [{ id: 'c ~ d', sessions: ['claude:s1', 'codex:s2'], path: 'src/b.js', owners: ['w1'] }]
  }, { own: 'w1', hub: false, waiting: true, clash: true });
  assert.equal(cOut.length, 1);
  assert.equal(cOut[0].kind, 'clash');
});

test('inspection ignores Object.prototype keys and preserves non-purpose fields with same value', () => {
  const protoPres = presentation({ input: { toString: 'ok' } }, 'custom_tool');
  assert.ok(protoPres && protoPres.sections.some(s => s.label === 'To String'));
  const pres = presentation({ input: { description: 'Run tests', command: 'Run tests' }, shell: true, command: 'Run tests' }, 'Bash');
  assert.ok(pres && pres.sections.some(s => s.label === 'Command' && s.text === 'Run tests'));
});

test('discover.pidAlive rejects PIDs above 32-bit signed max', () => {
  assert.equal(pidAlive(0x80000000), false);
  assert.equal(pidAlive(-1), false);
  assert.equal(pidAlive(process.pid), true);
});

test('hub-core marks workspaces dirty on file clashes and syncs open waits on late workspace windows', () => {
  const normaliser = createNormaliser();
  let t = 1000;
  const hub = createHubCore({ normaliser, now: () => t, schedule: () => () => {}, log: () => {}, epoch: 'test00' });
  const sent = [];
  hub.onSend = (id, msg) => sent.push({ id, msg });
  const ws = isWin ? 'C:\\work\\repo' : '/work/repo';
  const k = C.wsKey(ws);
  hub.attach({ id: 'win-1', app: 'vscode', name: 'repo', pid: 1, folders: [ws], scope: k });
  hub.ingest({ hook_event_name: 'PreToolUse', session_id: 's-1', cwd: ws, tool_name: 'Edit', tool_use_id: 'c1', tool_input: { file_path: path.join(ws, 'a.js') } }, { t: 1000, route: 'claude' });
  sent.length = 0;
  t = 1100;
  hub.ingest({ hook_event_name: 'PreToolUse', session_id: 's-2', cwd: ws, tool_name: 'Edit', tool_use_id: 'c2', tool_input: { file_path: path.join(ws, 'a.js') } }, { t: 1100, route: 'claude' });
  hub.flushWorkspaces();
  const wsMsg = sent.filter(x => x.id === 'win-1' && x.msg.type === 'workspaces').pop()?.msg;
  assert.ok(wsMsg && wsMsg.clashes.length === 1);
  assert.equal(wsMsg.clashes[0].path, 'a.js');
  assert.deepEqual(wsMsg.clashes[0].owners, [k]);

  // Late window opening after wait.start sees the session waiting in that workspace model.
  const ws2 = isWin ? 'C:\\work\\late' : '/work/late';
  const k2 = C.wsKey(ws2);
  t = 2000;
  hub.ingest({ hook_event_name: 'PermissionRequest', session_id: 's-late', cwd: ws2, tool_name: 'Bash' }, { t: 2000, route: 'claude' });
  hub.attach({ id: 'win-2', app: 'vscode', name: 'late', pid: 2, folders: [ws2], scope: k2 });
  const lateAgent = hub.models.get(k2)?.nodes.get('a:claude:s-late');
  assert.ok(lateAgent && lateAgent.status === 'needs');
});

test('shell-paths handles single-quoted commandLine, Windows executable quoting, and device paths after lexical folding', (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wy-sp-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'a.js'), 'const x = "foo";\n');
  const cl = commandLine(['bash', '-lc', "grep 'foo' src/a.js"], 'posix');
  assert.ok(cl.includes('grep'));
  const touches = shellPaths(cl, { cwd: root, root, shell: 'posix' });
  assert.ok(touches.some(x => x.path.endsWith(path.join('src', 'a.js'))));
  const devTouches = shellPaths(isWin ? 'type src\\..\\NUL' : 'cat src/../dev/null', { cwd: root, root });
  assert.deepEqual(devTouches, []);
  const psCl = commandLine(['C:\\Program Files\\PowerShell\\7\\pwsh.exe', '-Command', 'Get-Content a.txt'], 'powershell');
  assert.ok(psCl.startsWith('& '));
});

test('normalise does not treat Codex rollout paths as Claude payloads', () => {
  const n = createNormaliser();
  const res = n.feed({ transcript_path: '/home/u/.codex/sessions/rollout-2026-01-01-abc.jsonl', session_id: 'abc' }, { t: 1000, source: 'hook' });
  assert.equal(res, null);
});

test('session-content keeps Grok subagent transcripts and preserves whitespace streaming deltas', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wy-sc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'updates.jsonl');
  const t0 = Date.parse('2026-05-01T00:00:00Z');
  const upd = (sec, update) => ({ method: 'session/update', params: { sessionId: 'g-sub', _meta: { agentTimestampMs: t0 + sec * 1000 }, update } });
  const rows = [
    upd(1, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Inspect foo' } }),
    upd(2, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello' } }),
    upd(2, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' ' } }),
    upd(2, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world' } })
  ];
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const res = await readSession(file, { agent: 'grok', session: 'g-sub', sub: 'sub-1' });
  assert.equal(res.messages.length, 2);
  assert.equal(res.messages[0].text, 'Hello world');
});

test('thinking.readThinking respects subagent opts instead of leaking parent thoughts', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wy-think-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sess.jsonl');
  const lines = [
    JSON.stringify({ type: 'assistant', timestamp: '2026-05-01T00:00:01Z', message: { content: [{ type: 'thinking', thinking: 'parent thought' }] } }),
    JSON.stringify({ type: 'assistant', isSidechain: true, agentId: 'sub-a', timestamp: '2026-05-01T00:00:02Z', message: { content: [{ type: 'thinking', thinking: 'subagent thought' }] } })
  ];
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const res = await readThinking(file, { format: 'claude', sub: 'sub-a', inline: true });
  assert.equal(res.thoughts.length, 1);
  assert.equal(res.thoughts[0].text, 'subagent thought');
});

test('replay-export strips outside.path, rejects forbidden keys, and avoids Windows reserved filenames', () => {
  const evs = [
    baseEvt({ t: 1000, ev: 'session.start' }),
    baseEvt({ t: 1100, ev: 'tool.start', call: 'c1', tool: 'Read', by: '?' }),
    baseEvt({ t: 1200, ev: 'resource.touch', call: 'c1', kind: 'file', op: 'read', path: { outside: true, name: 'secret.env', path: '/Users/alice/secret.env' } }),
    baseEvt({ t: 1300, ev: 'tool.end', call: 'c1', tool: 'Read', ok: true })
  ];
  const bundle = buildBundle(evs, { title: 'CON' });
  const touch = bundle.events.find(e => e.ev === 'resource.touch');
  assert.deepEqual(touch.path, { outside: true, name: 'secret.env' });
  assert.equal('path' in touch.path, false);
  const start = bundle.events.find(e => e.ev === 'tool.start');
  assert.equal(start.by, '?');
  assert.notEqual(defaultFilename(bundle).toLowerCase(), 'con.wyarden-replay.json');

  // parseReplayBundle must reject bundles that carry outside.path.
  const leaked = JSON.parse(JSON.stringify(bundle));
  leaked.events.find(e => e.ev === 'resource.touch').path.path = '/etc/passwd';
  assert.throws(() => parseReplayBundle(JSON.stringify(leaked)), /invalid event/);

  // extractMarkers requires truthy ws for workspace-relative clashes and normalizes ./ prefix.
  const noWs = [
    baseEvt({ t: 1000, session: 's1', ws: '', ev: 'resource.touch', kind: 'file', op: 'write', path: 'a.js' }),
    baseEvt({ t: 1100, session: 's2', ws: '', ev: 'resource.touch', kind: 'file', op: 'write', path: 'a.js' })
  ];
  assert.equal(extractMarkers(noWs).filter(m => m.kind === 'clash').length, 0);
  const normWs = [
    baseEvt({ t: 1000, session: 's1', ws: 'w1', ev: 'resource.touch', kind: 'file', op: 'write', path: './src/a.js' }),
    baseEvt({ t: 1100, session: 's2', ws: 'w1', ev: 'resource.touch', kind: 'file', op: 'write', path: 'src/a.js' })
  ];
  assert.equal(extractMarkers(normWs).filter(m => m.kind === 'clash').length, 1);
});

test('replay keeps in-progress Grok tool_call_update open until terminal output', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wy-grok-rep-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cwd = path.join(dir, 'repo');
  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'hi\n');
  const sessDir = path.join(dir, 'sessions', encodeURIComponent(cwd), 'grok-rep-001');
  fs.mkdirSync(sessDir, { recursive: true });
  fs.writeFileSync(path.join(sessDir, 'summary.json'), JSON.stringify({ cwd }));
  const file = path.join(sessDir, 'updates.jsonl');
  const t0 = Date.parse('2026-05-01T00:00:00Z');
  const upd = (sec, update) => ({ method: 'session/update', params: { sessionId: 'grok-rep-001', _meta: { agentTimestampMs: t0 + sec * 1000, promptId: 'p1' }, update } });
  const rows = [
    upd(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'read a.txt' } }),
    upd(1, { sessionUpdate: 'tool_call', toolCallId: 'tc1', kind: 'read', _meta: { 'x.ai/tool': { name: 'read_file' } }, rawInput: { target_file: path.join(cwd, 'a.txt') } }),
    upd(2, { sessionUpdate: 'tool_call_update', toolCallId: 'tc1', status: 'in_progress', rawOutput: null }),
    upd(5, { sessionUpdate: 'tool_call_update', toolCallId: 'tc1', status: 'completed', rawOutput: 'hi\n' })
  ];
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const rep = await readReplay(file, 'grok-rep-001', { agent: 'grok' });
  const ends = rep.events.filter(e => e.ev === 'tool.end' && e.call === 'tc1');
  assert.equal(ends.length, 1);
  assert.equal(ends[0].t, t0 + 5000);
});

test('model fixes: unobserved call without start, late failure dedupe, extended slots tidy, model clobber', () => {
  const m = M.create();
  m.apply(baseEvt({ t: 1000, ev: 'session.start', model: 'claude-opus-5-5' }));
  // Empty model on second session.start must not wipe existing model.
  m.apply(baseEvt({ t: 1010, ev: 'session.start', model: '' }));
  assert.equal(m.nodes.get('a:claude:sess-0001').model, 'claude-opus-5-5');

  // Unobserved end without prior start must not throw.
  assert.doesNotThrow(() => m.apply(baseEvt({ t: 1020, ev: 'tool.end', call: 'ghost', tool: 'Bash', ok: null })));

  // Late failure reconciliation must share timestamp with history entry so nav does not duplicate it.
  m.apply(baseEvt({ t: 2000, ev: 'tool.start', call: 'c-late', tool: 'Bash', turn: 't1' }));
  m.apply(baseEvt({ t: 2100, ev: 'tool.end', call: 'c-late', tool: 'Bash', turn: 't1', ok: null }));
  m.apply(baseEvt({ t: 2500, ev: 'tool.end', call: 'c-late', tool: 'Bash', turn: 't1', ok: false, error: 'tool_error' }));
  const desc = N.describe(m.nodes.get('a:claude:sess-0001'), m, true);
  const lastCalls = desc.lists.find(l => l.title === 'Last calls')?.items || [];
  const failedCalls = desc.lists.find(l => l.title.startsWith('Failed calls'))?.items || [];
  assert.equal(failedCalls.filter(x => x.call === 'c-late').length, 1);
  assert.equal(lastCalls.filter(x => x.call === 'c-late').length, 0);

  // tidy() compacts extended slots and trims trailing nulls cleanly.
  for (let i = 0; i < 12; i++) m.apply(baseEvt({ t: 3000 + i, ev: 'tool.start', call: 'tc-' + i, tool: 'Tool' + i }));
  for (let i = 0; i < 12; i++) m.apply(baseEvt({ t: 3100 + i, ev: 'tool.end', call: 'tc-' + i, tool: 'Tool' + i, ok: true }));
  m.tidy();
  assert.doesNotThrow(() => M.load(m.serialize()));
});

test('layout.bounds returns finite coordinates when cols is empty and withDock is false', () => {
  const b = L.bounds([], 1, false);
  assert.ok(b.min.every(Number.isFinite) && b.max.every(Number.isFinite));
});

test('nav.find matches resource members and nav.move handles unknown ids safely', () => {
  const m = M.create();
  m.apply(baseEvt({ t: 1000, ev: 'session.start' }));
  m.apply(baseEvt({ t: 1100, ev: 'resource.touch', kind: 'url', op: 'read', url: 'https://example.com/docs/guide' }));
  const hits = N.find(m, 'docs/guide');
  assert.equal(hits.length, 1);
  assert.ok(N.move(m, 'r:missing:id', 'PageDown'));
});

test('themes validates CSS colours strictly, drops subkeys cleanly, and respects fixedKind on editor-theme overrides', () => {
  assert.equal(TH.isColour('banana'), false);
  assert.equal(TH.isColour('rgb(---)'), false);
  assert.equal(TH.isColour('rebeccapurple'), true);
  assert.equal(TH.isColour('hsl(180deg 50% 40% / 50%)'), true);
  const r = TH.readEntry({ provider: { claude: null, codex: null, grok: null, antigravity: null, gemini: null } });
  assert.deepEqual(r.problems, []);
  const looks = { nexus: require('../media/look-nexus.js'), 'editor-theme': lookEditorTheme };
  const shipped = TH.shipped(looks);
  const { themes } = TH.withOwn(shipped, {
    nexus: { provider: { claude: null, codex: null, grok: null, antigravity: null, gemini: null } },
    'editor-theme': { kind: 'dark' }
  });
  assert.equal(TH.apply(looks.nexus, themes.get('nexus')).claims.providers, false);
  assert.equal(themes.get('editor-theme').fixedKind, true);
});

test('engine geometry rejects NaN depth and look fixes handle edge layouts cleanly', () => {
  assert.equal(E.project([NaN, 0, 0], E.CAMERA, 800, 600), null);
  assert.equal(E.projectSpace([NaN, 0, 0], E.CAMERA, 800, 600, true), null);

  // editor-theme skips transparent border variable and uses WCAG 0.179 luminance cutoff.
  const mid = TH.apply(lookEditorTheme, TH.fromLook(lookEditorTheme), (name, fb) => {
    if (name === '--vscode-editor-background') return '#999999';
    if (name === '--vscode-widget-border') return 'transparent';
    if (name === '--vscode-panel-border') return 'rgba(0, 0, 0, 0)';
    if (name === '--vscode-contrastBorder') return '#334455';
    return fb;
  });
  assert.equal(mid.theme, 'light');
  assert.equal(mid.palette.line, '#334455');

  // look-loom, look-control-room, look-paper, look-elbows layout cleanly without throwing.
  const m = M.create();
  m.apply(baseEvt({ t: 1000, ev: 'session.start' }));
  for (const look of [lookLoom, lookControlRoom, lookPaper, lookElbows]) {
    const out = look.space.layout({ model: m, selected: '', isolated: null, separated: false, palette: look.palette, heightOf: () => 20 });
    assert.ok(out.places.has('a:claude:sess-0001'), look.id);
  }
});

test('tools fixes: export-demo handles single-quoted refs and unsafe assetPrefix, live-check parses --within= and --help, pack lowercases ext', () => {
  assert.throws(() => exportDemo.buildDemoHtml({ assetPrefix: '..\\evil' }), /Unsafe assetPrefix/);
  assert.deepEqual(exportDemo.extractReferences("<script src='a.js'></script><link href='b.css'>"), {
    scripts: ['a.js'], links: ['b.css'], inlineScripts: []
  });
  assert.equal(liveCheck.parseArgs(['--within=45']).within, 45);
  assert.equal(liveCheck.parseArgs(['--help']).help, true);
  assert.equal(pack.packageBytes('README.MD', Buffer.from('a\r\nb')).toString('utf8'), 'a\nb');
});

test('pack.zip writes DOS_DATE to Central Directory offset 14 (not mod-time offset 12)', () => {
  const buf = pack.zip([{ name: 'a.txt', data: Buffer.from('hi') }]);
  const cd = buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(cd > 0, 'Central Directory Header must be present');
  assert.equal(buf.readUInt16LE(10), 0, 'Local Header mod-time should be 0');
  assert.equal(buf.readUInt16LE(cd + 12), 0, 'CDH mod-time (offset 12) should be 0');
  assert.equal(buf.readUInt16LE(cd + 14), buf.readUInt16LE(12), 'CDH mod-date (offset 14) must match Local Header mod-date');
  assert.notEqual(buf.readUInt16LE(cd + 14), 0, 'CDH mod-date must be non-zero');
});

test('replay-export does not leak outside.path in clash markers, preserves strictOutside, and rejects traversal names', () => {
  const evs = [
    baseEvt({ t: 1000, session: 's1', ev: 'resource.touch', kind: 'file', op: 'write', path: { outside: true, name: 'env.txt', path: 'C:\\Users\\alice\\secret\\env.txt' } }),
    baseEvt({ t: 1100, session: 's2', ev: 'resource.touch', kind: 'file', op: 'write', path: { outside: true, name: 'env.txt', path: 'C:\\Users\\alice\\secret\\env.txt' } })
  ];
  const clashes = extractMarkers(evs).filter(m => m.kind === 'clash');
  assert.equal(clashes.length, 1);
  assert.ok(clashes[0].label.includes('env.txt'));
  assert.ok(!clashes[0].label.includes('alice') && !clashes[0].label.includes('secret'));

  const strict = buildBundle([baseEvt({ t: 1000, ev: 'resource.touch', kind: 'file', op: 'read', path: { outside: true, name: 'a.txt', path: '/secret/a.txt' } })], {}, { strictOutside: true });
  assert.equal(strict.events.filter(e => e.ev === 'resource.touch').length, 0, 'strictOutside rejects outside objects carrying raw path');

  for (const bad of ['~/secret', 'C:relative.txt', { outside: true, name: '../etc/passwd' }, { outside: true, name: 'dir/file' }, { outside: true, name: 'C:foo' }]) {
    const b = buildBundle([baseEvt({ t: 1000, ev: 'session.start' }), baseEvt({ t: 1100, ev: 'resource.touch', kind: 'file', op: 'read', path: bad })]);
    assert.equal(b.events.filter(e => e.ev === 'resource.touch').length, 0, 'must drop unsafe path ' + JSON.stringify(bad));
  }
});

test('file-history handles Codex item_completed with null item without throwing', async (t) => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wy-fh-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'rollout.jsonl');
  const target = path.join(dir, 'src.js');
  const rows = [
    { timestamp: '2026-05-01T00:00:01Z', type: 'session_meta', payload: { id: 'codex-s1', cwd: dir } },
    { timestamp: '2026-05-01T00:00:02Z', type: 'event_msg', payload: { type: 'item_completed', item: null } },
    { timestamp: '2026-05-01T00:00:03Z', type: 'event_msg', payload: { type: 'item_completed', item: { id: 'it1', type: 'FileChange', status: 'completed', changes: [{ path: target, kind: 'update', diff: '@@ -1 +1 @@\n-a\n+b' }] } } }
  ];
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const out = await readFileHistory(file, { agent: 'codex', session: 'codex-s1', cwd: dir, root: dir, file: target });
  assert.ok(Array.isArray(out) && out.length === 1);
});

test('shell-paths handles null opts, empty home, and uppercase grep/sed flags (-E/-F/-e)', (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wy-sp2-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'a.js'), 'TODO\n');
  const info = C.rootInfo(root);
  assert.ok(shellTouches('cat src/a.js', info, root, null).length === 1);
  assert.ok(shellTouches('cat src/a.js', info, root, { home: '' }).length === 1);
  for (const cmd of ['grep -E "TODO" src/a.js', 'grep -F "TODO" src/a.js', 'grep -e "TODO" src/a.js']) {
    const out = shellPaths(cmd, { cwd: root, root, shell: 'posix' });
    assert.ok(out.some(x => x.path.endsWith(path.join('src', 'a.js'))), cmd);
  }
});

test('gemini adapter ignores agent_id equal to session on non-invoke tools and replay anchors sibling tool calls', async (t) => {
  const adapter = geminiProvider.createAdapter();
  const rec = adapter.normalise({ hook_event_name: 'BeforeTool', session_id: 'gem-s1', agent_id: 'gem-s1', cwd: isWin ? 'C:\\repo' : '/repo', tool_name: 'read_file', tool_input: {} }, { t: 1000, route: 'gemini' });
  assert.ok(rec && !rec.events.some(e => e.ev === 'subagent.start'));

  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wy-gem-rep-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'session-gem-rep-1.jsonl');
  const t0 = Date.parse('2026-05-01T00:00:00Z');
  const rows = [
    { sessionId: 'gem-rep-1', startTime: '2026-05-01T00:00:00Z' },
    {
      id: 'm1', timestamp: '2026-05-01T00:00:10Z', type: 'gemini',
      toolCalls: [
        { id: 'c1', name: 'read_file', timestamp: '2026-05-01T00:00:25Z', args: {}, status: 'success' },
        { id: 'c2', name: 'read_file', args: {}, status: 'success' }
      ]
    }
  ];
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const rep = await readReplay(file, 'gem-rep-1', { agent: 'gemini' });
  const starts = rep.events.filter(e => e.ev === 'tool.start').map(e => e.t);
  assert.deepEqual(starts, [t0 + 25000, t0 + 10000]);
});

test('model validates snapshot invariants strictly and cleans up removeSession cleanly', () => {
  const m = M.create();
  m.apply(baseEvt({ t: 1000, ev: 'session.start' }));
  m.apply(baseEvt({ t: 1010, ev: 'tool.start', call: 'c1', tool: 'Edit' }));
  m.apply(baseEvt({ t: 1020, ev: 'resource.touch', call: 'c1', kind: 'file', op: 'write', path: 'a.js' }));
  m.apply(baseEvt({ t: 1030, session: 'sess-0002', ev: 'session.start' }));
  m.apply(baseEvt({ t: 1040, session: 'sess-0002', ev: 'tool.start', call: 'c2', tool: 'Edit' }));
  m.apply(baseEvt({ t: 1050, session: 'sess-0002', ev: 'resource.touch', call: 'c2', kind: 'file', op: 'write', path: 'a.js' }));
  assert.equal(m.arcs.size, 1);

  const snap = m.serialize();
  const badMap = JSON.parse(snap);
  badMap.state.nodes = { $map: [['only-key']] };
  assert.throws(() => M.load(JSON.stringify(badMap)));

  const badState = JSON.parse(snap);
  badState.state = [];
  assert.throws(() => M.load(JSON.stringify(badState)));

  m.apply(baseEvt({ t: 1060, ev: 'session.end' }));
  m.tidy();
  assert.equal(m.arcs.size, 0);
  assert.equal(m.sessions.has('claude:sess-0001'), false);
  assert.doesNotThrow(() => M.load(m.serialize()));
});

test('page-chips.filterModel preserves structure and clears changed/closed even with folded stacks', () => {
  const m = M.create();
  m.apply(baseEvt({ t: 1000, ev: 'session.start' }));
  for (let i = 0; i < 11; i++) m.apply(baseEvt({ t: 1100 + i, ev: 'tool.start', call: 't' + i, tool: 'Tool' + i }));
  const filtered = PageChips.filterModel(m, { status: 'all', providers: ['claude'], collapseSubagents: false });
  assert.equal(filtered.changed.size, 0);
  assert.equal(filtered.closed.length, 0);
  assert.equal(filtered.structure, m.structure);
});

test('engine Redraw isolates throttled data from motion frames and View.destroy cleans up timers', () => {
  let now = 0;
  const frames = [], timers = new Map();
  let nextTimer = 1, cleared = 0, drawn = [];
  const redraw = new E.Redraw(r => { drawn.push([...r].sort()); now += 4; }, {
    now: () => now,
    raf: fn => frames.push(fn),
    setTimeout: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => { if (timers.delete(id)) cleared++; }
  });
  redraw.request('data');
  frames.shift()();
  now = 10;
  redraw.request('motion');
  redraw.request('data');
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.deepEqual(drawn[1], ['motion'], 'motion frame must not pull in throttled data');
  assert.equal(timers.size, 1);
  assert.equal(redraw.reasons.has('data'), true, 'deferred data remains visible in reasons');
  now = 40;
  const [tid, tObj] = [...timers.entries()][0];
  timers.delete(tid);
  tObj.fn();
  frames.shift()();
  assert.deepEqual(drawn[2], ['data'], 'deferred data flushes after gap');

  redraw.request('data');
  assert.equal(timers.size, 1);
  redraw.cancel();
  assert.equal(cleared, 1);
});

test('look-lattice rejects bogus resource keys, look-editor-theme handles % RGB and rgba slash alpha, themes validates page colours', () => {
  assert.throws(() => lookLattice.mesh('resource.bogus'));
  const ed = TH.apply(lookEditorTheme, TH.fromLook(lookEditorTheme), (name, fb) => {
    if (name === '--vscode-editor-background') return 'rgb(100% 100% 100%)';
    if (name === '--vscode-widget-border') return 'rgba(0 0 0 / 0)';
    if (name === '--vscode-panel-border') return 'hsla(0 0% 0% / 0%)';
    if (name === '--vscode-contrastBorder') return '#223344';
    return fb;
  });
  assert.equal(ed.theme, 'light');
  assert.equal(ed.palette.line, '#223344');
  assert.ok(TH.readEntry({ titleColor: 'not-a-color' }).problems.length > 0);
  assert.deepEqual(TH.readEntry({ titleShadow: '0 0 8px #fff' }).problems, []);
});
