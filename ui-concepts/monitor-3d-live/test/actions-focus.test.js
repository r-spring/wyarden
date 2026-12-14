// Unit tests for actions.focus: unambiguous name+cwd terminal fallback for providers without
// open-file PIDs (Gemini CLI, Grok Build, Antigravity, Codex, Claude), ambiguity refusal,
// PID precedence, and the enriched wyardenMonitor.showSessionCommand payload.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const actions = require('../lib/actions.js');

const SID = '00000000-0000-4000-8000-00000000f0c5';
const PID = 4300, SHELL = 4200, HOST = 4100;
const START = '133774000000000000';
const CWD = '/home/example/proj';

/** Minimal vscode stand-in supporting terminal creationOptions, showSessionCommand, and call ordering. */
function makeVscode({ terminals = [], commands = [], commandHandler } = {}) {
  const calls = [];
  const main = { viewColumn: 1, tabs: [] };
  return {
    calls,
    window: {
      tabGroups: { activeTabGroup: main, all: [main] },
      showInformationMessage: async text => { calls.push(['info', text]); },
      showWarningMessage: async text => { calls.push(['warn', text]); },
      terminals: terminals.map(spec => ({
        name: spec.name,
        creationOptions: spec.creationOptions,
        processId: typeof spec.pid === 'number' ? Promise.resolve(spec.pid) : spec.pid,
        show: () => {
          calls.push(['terminal.show', spec.name]);
          if (spec.fails) throw new Error('invented');
        }
      }))
    },
    commands: {
      getCommands: async filter => { calls.push(['getCommands', filter]); return commands; },
      executeCommand: async (name, ...args) => {
        calls.push(['executeCommand', name, ...args]);
        return commandHandler ? commandHandler(name, ...args) : undefined;
      }
    }
  };
}

function makeDeps(over = {}) {
  const order = [];
  const answer = {
    kind: 'session',
    agent: over.agent || 'gemini',
    session: SID,
    cwd: 'cwd' in over ? over.cwd : CWD,
    root: 'root' in over ? over.root : CWD,
    pid: 'hubPid' in over ? over.hubPid : null,
    ...('title' in over ? { title: over.title } : {}),
    ...('ownsWorkspace' in over ? { ownsWorkspace: over.ownsWorkspace } : { ownsWorkspace: true })
  };
  const deps = {
    order,
    resolve: async () => ('answer' in over ? over.answer : answer),
    session: async () => ('entry' in over ? over.entry : null),
    ancestors: async () => ('tree' in over ? over.tree : { chain: [], known: false }),
    hostPid: 'hostPid' in over ? over.hostPid : HOST,
    focusWindow: async () => { order.push('window'); },
    showCommand: () => ('showCommand' in over ? over.showCommand : ''),
    ...('folders' in over ? { folders: over.folders } : {}),
    ...('elsewhere' in over ? { elsewhere: over.elsewhere } : {})
  };
  if ('claim' in over) {
    deps.claim = async () => { order.push('claim'); return over.claim; };
  }
  return deps;
}

const focusRequest = (agent = 'gemini', session = SID) => ({
  action: 'focus',
  target: { class: 'agent', id: 'a:' + agent + ':' + session },
  member: undefined
});

/** The message the owning window shows when only it, and not the session, could be brought forward. */
const windowOnly = label => ['info', '3D Monitor: this ' + label + ' session has no terminal or chat to show. ' +
  'It runs in the background, or it has ended, so only its folder\'s window was brought forward.'];

/* ---------- unambiguous single-terminal fallback ---------- */

test('focus fallback: matches a single unambiguous provider terminal with matching cwd for Gemini CLI, Grok Build, Antigravity, Codex, and Claude', async () => {
  const cases = [
    ['gemini', 'Gemini CLI'],
    ['gemini', 'gemini'],
    ['grok', 'Grok Build'],
    ['antigravity', 'Antigravity'],
    ['antigravity', 'agy'],
    ['codex', 'Codex'],
    ['claude', 'Claude Code']
  ];
  for (const [agent, termName] of cases) {
    const vscode = makeVscode({
      terminals: [
        { name: 'bash', creationOptions: { cwd: CWD } },
        { name: termName, creationOptions: { cwd: CWD } },
        { name: termName, creationOptions: { cwd: '/home/example/other' } }
      ]
    });
    const deps = makeDeps({ agent });
    const outcome = await actions.focus(vscode, deps, focusRequest(agent));
    assert.equal(outcome, 'terminal', agent + ' / ' + termName);
    assert.deepEqual(vscode.calls, [['terminal.show', termName]], agent + ' / ' + termName);
    assert.deepEqual(deps.order, ['window'], agent + ': focuses window before showing terminal');
  }
});

test('focus fallback: supports subdir sessions, Uri creationOptions.cwd, and Windows path normalisation', async () => {
  // Session in a subdirectory of the terminal's starting cwd.
  let vscode = makeVscode({
    terminals: [{ name: 'gemini-cli', creationOptions: { cwd: '/home/example/proj' } }]
  });
  let deps = makeDeps({ agent: 'gemini', cwd: '/home/example/proj/packages/api' });
  assert.equal(await actions.focus(vscode, deps, focusRequest('gemini')), 'terminal');
  assert.deepEqual(vscode.calls, [['terminal.show', 'gemini-cli']]);

  // creationOptions.cwd supplied as a file Uri.
  vscode = makeVscode({
    terminals: [{ name: 'Gemini', creationOptions: { cwd: { scheme: 'file', fsPath: '/home/example/proj/' } } }]
  });
  deps = makeDeps({ agent: 'gemini', cwd: '/home/example/proj' });
  assert.equal(await actions.focus(vscode, deps, focusRequest('gemini')), 'terminal');
  assert.deepEqual(vscode.calls, [['terminal.show', 'Gemini']]);

  // Windows path casing and slash normalisation.
  vscode = makeVscode({
    terminals: [{ name: 'Grok', creationOptions: { cwd: 'C:\\Work\\Repo\\' } }]
  });
  deps = makeDeps({ agent: 'grok', cwd: 'c:/work/repo/src' });
  assert.equal(await actions.focus(vscode, deps, focusRequest('grok')), 'terminal');
  assert.deepEqual(vscode.calls, [['terminal.show', 'Grok']]);
});

test('focus fallback: ignores non-matching provider words, non-file Uri schemes, filesystem roots, network paths, and broken terminals', async () => {
  const vscode = makeVscode({
    terminals: [
      { name: 'strategy', creationOptions: { cwd: CWD } },                          // must NOT match \bagy\b
      { name: 'Antigravity', creationOptions: { cwd: { scheme: 'vscode-remote', fsPath: CWD } } },
      { name: 'agy', creationOptions: { cwd: '/' } },                               // fs root must not match subfolder
      { name: 'agy', creationOptions: { cwd: '\\\\server\\share\\proj' } },         // UNC network path refused
      { name: 'agy', creationOptions: { cwd: '/home/example/proj2' } },             // prefix trap
      { name: 'agy' }                                                               // no creationOptions.cwd
    ]
  });
  vscode.window.terminals.push(null, { get name() { throw new Error('boom'); }, show() { throw new Error('nope'); } });
  const deps = makeDeps({ agent: 'antigravity', cwd: CWD });
  assert.equal(await actions.focus(vscode, deps, focusRequest('antigravity')), 'workspace');
  assert.deepEqual(vscode.calls, [windowOnly('Antigravity')], 'no terminal is shown, and the window says why');
});

test('focus fallback: respects claim protocol and never runs when another window owns the workspace', async () => {
  // Claim granted vs denied.
  for (const granted of [true, false]) {
    const vscode = makeVscode({
      terminals: [{ name: 'gemini', creationOptions: { cwd: CWD } }]
    });
    const deps = makeDeps({ agent: 'gemini', claim: granted });
    assert.equal(await actions.focus(vscode, deps, focusRequest('gemini')), granted ? 'terminal' : 'nothing');
    assert.deepEqual(deps.order, granted ? ['claim', 'window'] : ['claim']);
    assert.deepEqual(vscode.calls, granted ? [['terminal.show', 'gemini']] : []);
  }

  // ownsWorkspace: false forwards instead of showing a local terminal.
  const forwarded = [];
  const vscode = makeVscode({
    terminals: [{ name: 'gemini', creationOptions: { cwd: CWD } }]
  });
  const deps = makeDeps({
    agent: 'gemini',
    ownsWorkspace: false,
    elsewhere: async (action, target) => { forwarded.push([action, target]); return 'terminal'; }
  });
  assert.equal(await actions.focus(vscode, deps, focusRequest('gemini')), 'terminal');
  assert.deepEqual(forwarded, [['focus', { id: 'a:gemini:' + SID }]]);
  assert.deepEqual(vscode.calls, [], 'local terminal was not shown when another window owns the workspace');
});

test('focus fallback: works with deps.folders() when ownsWorkspace is absent (older hub)', async () => {
  const vscode = makeVscode({
    terminals: [{ name: 'Gemini CLI', creationOptions: { cwd: CWD } }]
  });
  const deps = makeDeps({
    agent: 'gemini',
    answer: { kind: 'session', agent: 'gemini', session: SID, cwd: CWD, root: CWD, pid: null },
    folders: () => [CWD]
  });
  assert.equal(await actions.focus(vscode, deps, focusRequest('gemini')), 'terminal');
  assert.deepEqual(vscode.calls, [['terminal.show', 'Gemini CLI']]);
});

/* ---------- ambiguity refusal ---------- */

test('focus fallback: refuses to guess when 2 or more terminals match and falls through safely', async () => {
  // Without showSessionCommand -> falls through to workspace focus without touching either terminal.
  let vscode = makeVscode({
    terminals: [
      { name: 'Gemini 1', creationOptions: { cwd: CWD } },
      { name: 'Gemini 2', creationOptions: { cwd: CWD } }
    ]
  });
  let deps = makeDeps({ agent: 'gemini' });
  assert.equal(await actions.focus(vscode, deps, focusRequest('gemini')), 'workspace');
  assert.deepEqual(vscode.calls, [windowOnly('Gemini CLI')], 'neither ambiguous terminal is shown, and the window says why');
  assert.deepEqual(deps.order, ['window']);

  // Root + subdir terminals both matching session cwd are also ambiguous -> fall through to showSessionCommand.
  vscode = makeVscode({
    terminals: [
      { name: 'Grok root', creationOptions: { cwd: '/home/example/proj' } },
      { name: 'Grok sub', creationOptions: { cwd: '/home/example/proj/pkg' } }
    ],
    commands: ['board.showSession'],
    commandHandler: () => true
  });
  deps = makeDeps({
    agent: 'grok',
    cwd: '/home/example/proj/pkg',
    title: 'Fix tests',
    showCommand: 'board.showSession'
  });
  assert.equal(await actions.focus(vscode, deps, focusRequest('grok')), 'panel');
  assert.equal(vscode.calls.filter(c => c[0] === 'terminal.show').length, 0);
  assert.deepEqual(vscode.calls.find(c => c[0] === 'executeCommand'), [
    'executeCommand',
    'board.showSession',
    { agent: 'grok', session: SID, cwd: '/home/example/proj/pkg', title: 'Fix tests' }
  ]);
});

/* ---------- stale, headless, and elsewhere safety ---------- */

test('focus fallback: does not guess a terminal when process is proven stale, headless, or under another window', async () => {
  const terminals = [{ name: 'Claude Code', creationOptions: { cwd: CWD } }];

  // Stale process (PID reused by another program).
  let vscode = makeVscode({ terminals });
  let deps = makeDeps({
    agent: 'claude',
    entry: { pid: PID, entry: 'cli', procStart: START },
    tree: { chain: [PID, SHELL, HOST, 1], known: true, start: '133774000000010000', unit: 'filetime' }
  });
  assert.equal(await actions.focus(vscode, deps, focusRequest('claude')), 'workspace');
  assert.deepEqual(vscode.calls, [windowOnly('Claude Code')], 'stale: no terminal is shown, and the window says why');

  // Headless sdk-cli session.
  vscode = makeVscode({ terminals });
  deps = makeDeps({
    agent: 'claude',
    entry: { pid: PID, entry: 'sdk-cli', procStart: START },
    tree: { chain: [PID, SHELL, HOST, 1], known: true, start: START, unit: 'filetime' }
  });
  assert.equal(await actions.focus(vscode, deps, focusRequest('claude')), 'workspace');
  assert.deepEqual(vscode.calls, [windowOnly('Claude Code')], 'headless: no terminal is shown, and the window says why');

  // Live CLI session whose process tree proves it runs under a different host PID.
  const forwarded = [];
  vscode = makeVscode({ terminals });
  deps = makeDeps({
    agent: 'claude',
    entry: { pid: PID, entry: 'cli', procStart: START },
    tree: { chain: [PID, SHELL, 9001, 1], known: true, start: START, unit: 'filetime' },
    elsewhere: async (action, target) => { forwarded.push([action, target]); return 'terminal'; }
  });
  assert.equal(await actions.focus(vscode, deps, focusRequest('claude')), 'terminal');
  assert.deepEqual(forwarded, [['focus', { id: 'a:claude:' + SID }]]);
  assert.deepEqual(vscode.calls, [], 'must forward rather than grab a same-named terminal in this window');
});

/* ---------- PID-based matching precedence ---------- */

test('focus precedence: PID-based terminal matching takes precedence over name/cwd fallback', async () => {
  // Even when a terminal named "Codex" matches cwd, the terminal whose PID is in the process chain wins.
  let vscode = makeVscode({
    terminals: [
      { name: 'Codex', pid: 9999, creationOptions: { cwd: CWD } },
      { name: 'pwsh', pid: SHELL }
    ]
  });
  let deps = makeDeps({
    agent: 'codex',
    entry: { pid: PID },
    tree: { chain: [PID, SHELL, HOST, 1], known: true }
  });
  assert.equal(await actions.focus(vscode, deps, focusRequest('codex')), 'terminal');
  assert.deepEqual(vscode.calls, [['terminal.show', 'pwsh']]);

  // Even when 2 terminals match by name/cwd, PID still uniquely selects the right one.
  vscode = makeVscode({
    terminals: [
      { name: 'Grok 1', pid: 7777, creationOptions: { cwd: CWD } },
      { name: 'Grok 2', pid: SHELL, creationOptions: { cwd: CWD } }
    ]
  });
  deps = makeDeps({
    agent: 'grok',
    entry: { pid: PID },
    tree: { chain: [PID, SHELL, HOST, 1], known: true }
  });
  assert.equal(await actions.focus(vscode, deps, focusRequest('grok')), 'terminal');
  assert.deepEqual(vscode.calls, [['terminal.show', 'Grok 2']]);
});

/* ---------- enriched showSessionCommand payload ---------- */

test('showSessionCommand: passes enriched { agent, session, cwd, title, pid } when known and omits absent optional fields', async () => {
  // Both title and pid from hub resolution.
  let received = [];
  let vscode = makeVscode({
    commands: ['example.show'],
    commandHandler: (_name, payload) => { received.push(payload); return true; }
  });
  let deps = makeDeps({
    agent: 'gemini',
    cwd: CWD,
    title: 'Audit auth\nflow',
    hubPid: 5511,
    showCommand: 'example.show'
  });
  assert.equal(await actions.focus(vscode, deps, focusRequest('gemini')), 'panel');
  assert.deepEqual(received, [{ agent: 'gemini', session: SID, cwd: CWD, title: 'Audit auth flow', pid: 5511 }]);

  // Title and pid from local session entry (preferring local session entry pid over hub pid).
  received = [];
  vscode = makeVscode({
    commands: ['example.show'],
    commandHandler: (_name, payload) => { received.push(payload); return true; }
  });
  deps = makeDeps({
    agent: 'claude',
    cwd: CWD,
    hubPid: 9999,
    entry: { pid: PID, entry: 'sdk-cli', procStart: START, title: 'Refactor parser' },
    tree: { chain: [PID, SHELL, HOST, 1], known: true, start: START, unit: 'filetime' },
    showCommand: 'example.show'
  });
  assert.equal(await actions.focus(vscode, deps, focusRequest('claude')), 'panel');
  assert.deepEqual(received, [{ agent: 'claude', session: SID, cwd: CWD, title: 'Refactor parser', pid: PID }]);

  // Absent / empty optional fields are omitted cleanly (no undefined keys).
  received = [];
  vscode = makeVscode({
    commands: ['example.show'],
    commandHandler: (_name, payload) => { received.push(payload); return true; }
  });
  deps = makeDeps({
    agent: 'grok',
    cwd: null,
    title: '   ',
    hubPid: null,
    showCommand: 'example.show'
  });
  assert.equal(await actions.focus(vscode, deps, focusRequest('grok')), 'panel');
  assert.deepEqual(received, [{ agent: 'grok', session: SID }]);
  assert.deepEqual(Object.keys(received[0]).sort(), ['agent', 'session']);

  // Stale PID is NOT forwarded to showSessionCommand.
  received = [];
  vscode = makeVscode({
    commands: ['example.show'],
    commandHandler: (_name, payload) => { received.push(payload); return true; }
  });
  deps = makeDeps({
    agent: 'claude',
    cwd: CWD,
    hubPid: 9999,
    entry: { pid: PID, entry: 'cli', procStart: START, title: 'Old run' },
    tree: { chain: [PID, SHELL, HOST, 1], known: true, start: '133774000000010000', unit: 'filetime' },
    showCommand: 'example.show'
  });
  assert.equal(await actions.focus(vscode, deps, focusRequest('claude')), 'panel');
  assert.deepEqual(received, [{ agent: 'claude', session: SID, cwd: CWD, title: 'Old run' }]);
  assert.equal('pid' in received[0], false);
});
