// The whole extension, activated against a stand-in for `vscode`, with a real hub on a loopback port:
// a hook payload posted to the hub must reach the tab as a record, a double-click must open the file,
// a double-click on a session with no session file must run nothing,
// and "Set Up Collectors" and "Remove Collectors" must leave a settings file as it was.
// The home folder is a temporary one, so no real Claude folder and no real session is read. Every name is invented.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { exec, execFile } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');

const C = require('../lib/contract.js');
const ROOT = path.join(__dirname, '..');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(what, test, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = test();
    if (value) return value;
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await wait(25);
  }
}

/** As much of `vscode` as extension.js, view.js and actions.js touch. */
function fakeVscode(folders, answer, workspaceFile) {
  const uri = (scheme, p) => ({ scheme, path: p, fsPath: p, toString: () => scheme + ':' + p });
  class TabInputWebview { constructor(viewType) { this.viewType = viewType; } }
  const main = { viewColumn: 1, tabs: [] }, floating = { viewColumn: 2, tabs: [] };
  const tabGroups = { activeTabGroup: main, all: [main, floating] };
  const v = {
    TabInputWebview,
    commands_: new Map(), panels: [], calls: [], bars: [], trees: new Map(), output: [], providers: new Map(), modals: [],
    version: '0.0.0-test',
    ExtensionMode: { Production: 1, Development: 2, Test: 3 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    TreeItem: class { constructor(label) { this.label = label; } },
    ThemeIcon: class { constructor(id) { this.id = id; } },
    MarkdownString: class { constructor(value, supportThemeIcons) { this.value = value; this.supportThemeIcons = supportThemeIcons; } },
    ViewColumn: { Active: -1, Beside: -2, One: 1 },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    Uri: {
      file: p => uri('file', p),
      from: parts => uri(parts.scheme, parts.path),
      parse: text => uri('web', text),
      joinPath: (base, ...parts) => uri(base.scheme, [base.path, ...parts].join('/'))
    },
    env: { appName: 'Example Editor', remoteName: undefined, openExternal: async u => { v.calls.push(['openExternal', u.path]); return true; } },
    workspace: {
      // As an editor reports a window that has a workspace file: the file's name, and a suffix the window's title does not show.
      name: workspaceFile ? path.basename(workspaceFile).replace(/\.code-workspace$/, '') + ' (Workspace)' : path.basename(folders[0] || 'no-folder'),
      workspaceFile: workspaceFile ? uri('file', workspaceFile) : undefined,
      workspaceFolders: folders.map(f => ({ uri: uri('file', f), name: path.basename(f) })),
      onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
      registerTextDocumentContentProvider: (scheme, provider) => { v.providers.set(scheme, provider); return { dispose() {} }; }
    },
    window: {
      tabGroups,
      activeColorTheme: { kind: 2 },
      activeTextEditor: undefined,
      onDidChangeActiveColorTheme: () => ({ dispose() {} }),
      createOutputChannel: () => ({ appendLine: line => v.output.push(line), show() {}, dispose() {} }),
      createStatusBarItem: () => { const bar = { text: '', tooltip: '', command: '', shown: false, show() { bar.shown = true; }, dispose() {} }; v.bars.push(bar); return bar; },
      registerWebviewPanelSerializer: () => ({ dispose() {} }),
      registerTreeDataProvider: (id, provider) => { v.trees.set(id, provider); return { dispose() {} }; },
      createWebviewPanel(type, title, column, options) {
        const panel = {
          type, title, options, visible: true, posted: [], handlers: {},
          webview: {
            cspSource: 'https://example.invalid', html: '', options: undefined,
            asWebviewUri: u => uri('https', '//example.invalid' + u.path),
            postMessage: m => { panel.posted.push(m); return Promise.resolve(true); },
            onDidReceiveMessage: fn => { panel.handlers.message = fn; }
          },
          reveal() {}, onDidChangeViewState: fn => { panel.handlers.state = fn; }, onDidDispose: fn => { panel.handlers.dispose = fn; }
        };
        v.panels.push(panel);
        main.activeTab = { input: new TabInputWebview(type) };
        main.tabs = [main.activeTab];
        return panel;
      },
      terminals: [],
      showTextDocument: async u => { v.calls.push(['showTextDocument', u.path]); },
      showQuickPick: async items => items[0],
      showInformationMessage: async text => { v.calls.push(['info', text]); },
      showErrorMessage: async text => { v.calls.push(['error', text]); },
      showWarningMessage: async (text, options, ...buttons) => {
        if (options && options.modal) { v.modals.push({ text, detail: options.detail, buttons }); return answer(buttons); }
        v.calls.push(['warning', text]);
      }
    },
    commands: {
      registerCommand: (name, fn) => { v.commands_.set(name, fn); return { dispose() {} }; },
      executeCommand: async (name, ...args) => {
        if (name === 'workbench.action.moveEditorToNewWindow') {
          floating.tabs = main.tabs; floating.activeTab = main.activeTab;
          main.tabs = []; main.activeTab = undefined; tabGroups.activeTabGroup = floating;
        }
        v.calls.push(['command', name, ...args.map(a => a?.fsPath || a).filter(a => typeof a === 'string')]);
      },
      // Claude Code's own command is listed, so nothing but the checks before it keeps it from running.
      getCommands: async () => [...v.commands_.keys(), 'claude-vscode.editor.open']
    }
  };
  return v;
}

// The status bar item's hover text above its menu of links.
const barText = v => ((v.bars[0] && v.bars[0].tooltip && v.bars[0].tooltip.value) || '').split('\n\n---\n\n')[0];

function post(port, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } }, res => {
      res.resume(); res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(data);
  });
}

/** Runs a hook as its provider would: a command line through a shell, or an entry with `args` as the program itself. */
function invokeHook(hook, payload, shell) {
  return new Promise((resolve, reject) => {
    const done = (error, stdout, stderr) => {
      if (error) { reject(new Error('fixture hook command failed: ' + error.code)); return; }
      assert.equal(stderr, '');
      resolve(JSON.parse(stdout));
    };
    const child = typeof hook === 'string'
      ? exec(hook, { windowsHide: true, shell, timeout: 5000 }, done)
      : execFile(hook.command, hook.args, { windowsHide: true, timeout: 5000 }, done);
    child.stdin.end(JSON.stringify(payload));
  });
}

test('the floating monitor opens local and peer resources, shows a peer terminal, and manages the collector', async t => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wym profiles-')));
  const home = path.join(base, 'home'), monitor = path.join(base, 'monitor'), project = path.join(base, 'example-project'), tools = path.join(base, 'example-tools');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.mkdirSync(path.join(project, '.git'));
  fs.mkdirSync(tools);                                           // the window's second folder: one window, one workspace
  fs.writeFileSync(path.join(project, 'src', 'a.js'), '// invented\n');
  const settingsFile = path.join(home, '.claude', 'settings.json');
  const original = JSON.stringify({ permissions: { allow: ['Read'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'example-notify' }] }] } }, null, 2) + '\n';
  fs.writeFileSync(settingsFile, original);

  // The extension, the hub's worker and discovery all read these; set before anything loads.
  const saved = {};
  const codexDir = path.join(home, 'codex'), grokDir = path.join(home, 'grok'), antiDir = path.join(home, '.gemini', 'config');
  const geminiRecords = path.join(home, '.gemini', 'tmp');   // Gemini CLI's own folder in the Gemini home Antigravity shares
  for (const [key, value] of Object.entries({ WYARDEN_MONITOR_HOME: monitor, USERPROFILE: home, HOME: home, CLAUDE_CONFIG_DIR: undefined,
    CODEX_HOME: codexDir, GROK_HOME: grokDir, GEMINI_CLI_HOME: undefined, PATH: path.dirname(process.execPath) })) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  let pressed = buttons => buttons[0];
  const vscode = fakeVscode([project, tools], buttons => pressed(buttons), path.join(base, 'Example Shop.code-workspace'));
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : realLoad.call(this, request, ...rest); };
  const subscriptions = [];
  t.after(async () => {
    for (const s of subscriptions.reverse()) { try { await s.dispose(); } catch { /* closing anyway */ } }
    Module._load = realLoad;
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await wait(300);            // the hub's worker lets go of the folder
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const state = new Map();
  const context = {
    subscriptions, extensionPath: ROOT, extensionUri: vscode.Uri.file(ROOT), extensionMode: vscode.ExtensionMode.Production,
    workspaceState: { get: key => state.get(key), update: async (key, value) => { state.set(key, value); } }
  };
  delete require.cache[require.resolve('../extension.js')];
  require('../extension.js').activate(context);

  for (const name of ['wyardenMonitor.open', 'wyardenMonitor.chooseWorkspace', 'wyardenMonitor.setupCollectors', 'wyardenMonitor.removeCollectors', 'wyardenMonitor.status'])
    assert.ok(vscode.commands_.has(name), name + ' is registered');
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(manifest.contributes.commands.map(c => c.command).sort(), [...vscode.commands_.keys()].sort(), 'the manifest and the code name the same commands');
  assert.equal(vscode.bars[0].command, 'wyardenMonitor.open');
  assert.equal(vscode.bars[0].shown, true);

  // The sidebar: its one view has a row for each command, and its menus name only commands the code registers.
  const [container] = manifest.contributes.viewsContainers.activitybar, [view] = manifest.contributes.views[container.id];
  assert.ok(fs.existsSync(path.join(ROOT, container.icon)), 'the sidebar icon ships');
  const rows = vscode.trees.get(view.id).getChildren();
  assert.deepEqual(rows.map(r => r.command.command), manifest.contributes.commands.map(c => c.command), 'a row for each command, in order');
  assert.deepEqual(rows.map(r => r.label), ['Open', 'Show Demo', 'Replay a Recent Session…', 'Import Redacted Replay…', 'Choose Workspace', 'Set Up Collectors…', 'Remove Collectors', 'Status']);
  assert.ok(rows.every(r => r.iconPath && /^[a-z-]+$/.test(r.iconPath.id)), 'each row has its icon');
  for (const [where, items] of Object.entries(manifest.contributes.menus)) {
    for (const item of items) {
      assert.ok(vscode.commands_.has(item.command), where + ' names ' + item.command);
      assert.equal(item.when, 'view == ' + view.id, where + ' shows only in the sidebar view');
    }
  }
  assert.deepEqual(manifest.contributes.menus['view/item/context'].map(i => i.command), manifest.contributes.commands.map(c => c.command), 'a right-click lists every command');

  // The status bar item's hover is its menu: a link for each command, and only those links are trusted to run.
  const tip = vscode.bars[0].tooltip, ids = manifest.contributes.commands.map(c => c.command);
  assert.deepEqual([...tip.value.matchAll(/\]\(command:([\w.]+)\)/g)].map(m => m[1]), ids, 'a hover link for each command, in order');
  assert.deepEqual(tip.isTrusted, { enabledCommands: ids });
  assert.equal(tip.supportThemeIcons, true);
  for (const id of ids) assert.ok(vscode.commands_.has(id), 'the hover links ' + id + ', which is registered');

  // Before any tab is open the hub is not looking for sessions, so the status bar gives no count: not "0 live sessions".
  const hub = C.readHubFile(monitor);
  assert.ok(hub, 'the hub file was made in the folder the test named');
  await until('the status bar to hear from the hub', () => /1 open workspace\b/.test(barText(vscode)));
  assert.equal(barText(vscode), 'Wyarden 3D Monitor: 1 open workspace. Click to open.');

  // The tab: its page says it is ready, and gets the look, the hub state, the workspaces and a snapshot.
  await vscode.commands_.get('wyardenMonitor.open')();
  const panel = vscode.panels[0];
  assert.ok(panel.webview.html.includes('page.js') && !panel.webview.html.includes('{{'), 'the real page.html, filled');
  panel.handlers.message({ v: 1, type: 'ready' });
  const types = () => panel.posted.map(m => m.type);
  await until('the first snapshot', () => panel.posted.some(m => m.type === 'records' && m.records.some(r => r.ctl === 'snapshot')));
  assert.ok(types().includes('look') && types().includes('hub') && types().includes('workspaces'));
  const hubUp = await until('the hub to be up', () => [...panel.posted].reverse().find(m => m.type === 'hub' && m.state === 'up'));
  assert.equal(hubUp.role, 'hub', 'the only window runs the hub');
  assert.deepEqual(hubUp.collectors.claude, { state: 'missing', folders: 1, installed: 0 });
  // One window with two folders is ONE workspace, named as the window's title names it (the workspace file's name).
  const own = C.windowKey([project, tools]);
  const spaces = await until('the list with the hub looking', () => [...panel.posted].reverse().find(m => m.type === 'workspaces' && m.watching === true));
  assert.deepEqual(spaces.list.map(w => [w.key, w.name, w.windows, w.apps, w.folders]), [[own, 'Example Shop', 1, ['Example Editor'], ['example-project', 'example-tools']]]);
  assert.deepEqual(spaces.here, [own, C.wsKey(project), C.wsKey(tools)]);
  assert.equal(spaces.own, own);
  assert.equal(spaces.scope, 'all', 'a new monitor shows all workspaces first');
  assert.equal(barText(vscode), 'Wyarden 3D Monitor: 1 open workspace, 0 live sessions. Click to open.', 'with a tab open the hub has looked: now 0 is a count');

  // A hook payload, posted the way Claude Code posts it.
  const session = '11111111-2222-4333-8444-555555555555';
  const common = { session_id: session, cwd: project, transcript_path: path.join(home, 'x.jsonl'), prompt_id: 'p-1', permission_mode: 'default' };
  const file = path.join(project, 'src', 'a.js');
  assert.equal(await post(hub.port, C.hookPath(hub.ingest, 'claude'), { ...common, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: file }, tool_use_id: 'toolu_example0001' }), 200);
  const events = () => panel.posted.filter(m => m.type === 'records').flatMap(m => m.records).filter(r => r.ev);
  const start = await until('the tool.start record', () => events().find(r => r.ev === 'tool.start'));
  assert.equal(start.tool, 'Read'); assert.equal(start.src, 'hook:PreToolUse'); assert.equal(start.grade, 'exact');
  const touch = await until('the resource.touch record', () => events().find(r => r.ev === 'resource.touch'));
  assert.equal(touch.path, 'src/a.js');
  assert.equal(await post(hub.port, C.hookPath(hub.ingest, 'claude'), { ...common, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: file }, tool_use_id: 'toolu_example0001', tool_response: { type: 'text' }, duration_ms: 12 }), 200);
  const end = await until('the tool.end record', () => events().find(r => r.ev === 'tool.end'));
  assert.equal(end.ok, true); assert.equal(end.ms, 12);
  const everything = JSON.stringify(panel.posted);
  assert.ok(!everything.includes(base) && !everything.includes(base.replace(/\\/g, '\\\\')) && !everything.includes(base.replace(/\\/g, '/')), 'no absolute path reaches the page');
  assert.ok(!everything.includes(hub.ingest) && !everything.includes(hub.control), 'no token reaches the page');
  assert.equal(await post(hub.port, '/wyarden-monitor/h/' + 'x'.repeat(43) + '/claude', { ...common, hook_event_name: 'PreToolUse' }), 404, 'a wrong token is refused');

  // A double-click on the file's node.
  panel.handlers.message({ v: 1, type: 'act', action: 'open', target: { class: 'resource', id: 'r:claude:' + session + ':file:src/a.js' } });
  const opened = await until('the editor to open', () => vscode.calls.find(c => c[0] === 'showTextDocument'));
  assert.equal(C.relativeIn(project, opened[1]), 'src/a.js');

  // A double-click on the session. The hub knows it from the hook, but no session file in this home names it,
  // so no process is known: the window comes forward and says why, nothing runs, and the process list is never read.
  const procs = require('../lib/procs.js'), realAncestors = procs.ancestors;
  let listed = 0;
  procs.ancestors = async () => { listed++; return { chain: [], known: false }; };
  t.after(() => { procs.ancestors = realAncestors; });
  let before = vscode.calls.length;
  panel.handlers.message({ v: 1, type: 'act', action: 'focus', target: { class: 'agent', id: 'a:claude:' + session } });
  const activateWindow = [['command', 'workbench.action.switchToMainWindow'], ['command', 'workbench.action.focusWindow']];
  // Only the window comes forward, and it says why the session itself is not shown.
  const windowOnly = label => [...activateWindow, ['info', '3D Monitor: this ' + label + ' session has no terminal or chat to show. ' +
    'It runs in the background, or it has ended, so only its folder\'s window was brought forward.']];
  await until('activate the local workspace', () => vscode.calls.length >= before + windowOnly('Claude Code').length);
  assert.deepEqual(vscode.calls.slice(before), windowOnly('Claude Code'));
  assert.equal(listed, 0, 'the process list was not read');
  // A session the hub does not know.
  before = vscode.calls.length;
  panel.handlers.message({ v: 1, type: 'act', action: 'focus', target: { class: 'agent', id: 'a:claude:99999999-2222-4333-8444-555555555555' } });
  await until('the no-longer-live message', () => vscode.calls.length > before);
  assert.deepEqual(vscode.calls.slice(before), [['info', '3D Monitor: this session is no longer live.']]);
  // A session file in this home names the session, with this test's own process as its pid: the extension reads
  // the file, walks that pid (a stand-in here), and finds this window's host in the chain. The file says terminal,
  // and no terminal is open, so it is "in this window, not shown", and still nothing runs.
  const sessionsDir = path.join(home, '.claude', 'sessions'), sessionPath = path.join(sessionsDir, process.pid + '.json');
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.writeFileSync(sessionPath, JSON.stringify({ pid: process.pid, sessionId: session, cwd: project, entrypoint: 'cli', status: 'idle' }));
  const walked = [];
  procs.ancestors = async pid => { walked.push(pid); return { chain: [pid], known: true }; };
  before = vscode.calls.length;
  panel.handlers.message({ v: 1, type: 'act', action: 'focus', target: { class: 'agent', id: 'a:claude:' + session } });
  await until('the in-this-window message', () => vscode.calls.length > before);
  await wait(50);
  assert.deepEqual(vscode.calls.slice(before), windowOnly('Claude Code'));
  assert.deepEqual(walked, [process.pid], 'the pid from the session file');
  fs.rmSync(sessionPath);
  procs.ancestors = realAncestors;

  // A second editor participates through its hub connection even with no monitor open of its own.
  const other = path.join(base, 'other-workspace'), remoteFile = path.join(other, 'src', 'other.js');
  fs.mkdirSync(path.join(other, 'src'), { recursive: true });
  fs.mkdirSync(path.join(other, '.git'));
  fs.writeFileSync(remoteFile, '// second workspace\n');
  const peer = fakeVscode([other], () => undefined);
  const peerState = new Map();
  Module._load = function (request, ...rest) { return request === 'vscode' ? peer : realLoad.call(this, request, ...rest); };
  delete require.cache[require.resolve('../extension.js')];
  require('../extension.js').activate({ ...context, extensionUri: peer.Uri.file(ROOT), workspaceState: {
    get: key => peerState.get(key), update: async (key, value) => { peerState.set(key, value); }
  } });
  await until('the second workspace', () => barText(vscode).includes('2 open workspaces'));
  const remoteSession = '99999999-2222-4333-8444-555555555555';
  const remote = { ...common, session_id: remoteSession, cwd: other };
  await post(hub.port, C.hookPath(hub.ingest, 'claude'), { ...remote, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: remoteFile }, tool_use_id: 'toolu_remote0001' });
  await until('the second workspace file', () => events().some(e => e.session === remoteSession && e.ev === 'resource.touch'));
  const act = (action, cls, id) => panel.handlers.message({ v: 1, type: 'act', action, target: { class: cls, id } });
  act('open', 'resource', 'r:claude:' + remoteSession + ':file:src/other.js');
  await until('the peer to open the file', () => peer.calls.some(c => c[0] === 'showTextDocument' && c[1] === remoteFile));
  assert.ok(!vscode.calls.some(c => c[0] === 'showTextDocument' && c[1] === remoteFile));

  const searched = path.join(other, 'separate-folder');
  fs.mkdirSync(searched);
  await post(hub.port, C.hookPath(hub.ingest, 'claude'), { ...remote, hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_input: { path: searched, pattern: 'example' }, tool_use_id: 'toolu_remote0002' });
  await until('the second workspace folder', () => events().some(e => e.session === remoteSession && e.kind === 'dir'));
  act('open', 'resource', 'r:claude:' + remoteSession + ':file:separate-folder/');
  await until('the peer to reveal the folder', () => peer.calls.some(c => c[1] === 'revealInExplorer' && c[2] === searched));

  fs.writeFileSync(sessionPath, JSON.stringify({ pid: process.pid, sessionId: remoteSession, cwd: other, entrypoint: 'cli', status: 'idle' }));
  const terminalPid = process.pid + 100000;
  procs.ancestors = async pid => ({ chain: [pid, terminalPid], known: true });
  peer.window.terminals.push({ processId: Promise.resolve(terminalPid), show: () => peer.calls.push(['terminal.show']) });
  act('focus', 'agent', 'a:claude:' + remoteSession);
  await until('the peer terminal to show', () => peer.calls.some(c => c[0] === 'terminal.show'));
  assert.equal(peer.panels.length, 0);
  fs.rmSync(sessionPath);
  procs.ancestors = realAncestors;

  // Set-up: shown as a diff first, then written after one confirmation; removal puts the file back.
  await vscode.commands_.get('wyardenMonitor.setupCollectors')();
  assert.ok(vscode.calls.some(c => c[0] === 'command' && c[1] === 'vscode.diff'), 'the change is shown as a diff');
  assert.equal(vscode.modals.length, 1);
  assert.ok(vscode.modals[0].detail.includes(settingsFile), 'the question names the file');
  const after = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  assert.deepEqual(after.permissions, { allow: ['Read'] });
  assert.equal(after.hooks.Stop[0].hooks[0].command, 'example-notify', 'the other hook is still there, and first');
  const claudeHook = after.hooks.PreToolUse[0].hooks[0];
  assert.equal(claudeHook.type, 'command');
  assert.ok(C.isBridgeHook(claudeHook, 'claude', 'PreToolUse'));
  // On Windows Claude Code's shell is Git Bash, which drops the backslashes of an unquoted path: no shell may read the entry.
  assert.equal(Array.isArray(claudeHook.args), process.platform === 'win32');
  assert.deepEqual(await invokeHook(claudeHook.args ? claudeHook : claudeHook.command, { ...common, hook_event_name: 'PreToolUse', tool_name: 'Read',
    tool_input: { file_path: file }, tool_use_id: 'toolu_authenticated' }), {});
  await until('authenticated Claude hook event', () => events().find(e => e.call === 'toolu_authenticated'));
  assert.equal(after.hooks.SessionStart, undefined); assert.equal(after.hooks.SessionEnd, undefined);
  const told = await until('the page to hear the collector is installed', () => [...panel.posted].reverse().find(m => m.type === 'hub' && m.collectors.claude.state === 'installed'));
  assert.deepEqual(told.collectors.claude, { state: 'installed', folders: 1, installed: 1 });

  await vscode.commands_.get('wyardenMonitor.setupCollectors')();
  assert.equal(vscode.modals.length, 1, 'a second set-up finds nothing to do and asks nothing');

  pressed = () => undefined;                                    // the owner closes the question
  await vscode.commands_.get('wyardenMonitor.removeCollectors')();
  assert.equal(vscode.modals.length, 2);
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')), after, 'nothing was removed without a yes');
  pressed = buttons => buttons[0];
  await vscode.commands_.get('wyardenMonitor.removeCollectors')();
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), original, 'after removal the file is byte for byte what it was');

  // Same production commands, with four more profiles present and existing native hooks to preserve.
  for (const dir of [codexDir, grokDir, antiDir, geminiRecords]) fs.mkdirSync(dir, { recursive: true });
  const codexFile = path.join(codexDir, 'hooks.json'), antiFile = path.join(antiDir, 'hooks.json');
  const grokFile = path.join(grokDir, 'hooks', 'wyarden-monitor.json'), bridgeFile = path.join(monitor, 'collector-v2.js');
  const geminiFile = path.join(home, '.gemini', 'settings.json');
  const secret = 'synthetic-private-command-value';
  const codexOriginal = { hooks: { Stop: [{ hooks: [{ type: 'command', command: secret }] }] } };
  const antiOriginal = '{"unrelated":{"enabled":false,"value":"' + secret + '"}}\n';
  const geminiOriginal = { general: { value: secret }, hooks: { enabled: true, AfterAgent: [{ hooks: [{ type: 'command', command: secret }] }] } };
  fs.writeFileSync(codexFile, JSON.stringify(codexOriginal, null, 2) + '\n');
  fs.writeFileSync(antiFile, antiOriginal);
  fs.writeFileSync(geminiFile, JSON.stringify(geminiOriginal, null, 2) + '\n');
  const grokOther = path.join(grokDir, 'hooks', 'other.json');
  fs.mkdirSync(path.dirname(grokOther));
  fs.writeFileSync(grokOther, secret);
  const beforeCancel = [settingsFile, codexFile, antiFile, geminiFile].map(file => fs.readFileSync(file, 'utf8'));
  pressed = buttons => buttons[1]; // review all, then close the final confirmation
  await vscode.commands_.get('wyardenMonitor.setupCollectors')();
  assert.deepEqual([settingsFile, codexFile, antiFile, geminiFile].map(file => fs.readFileSync(file, 'utf8')), beforeCancel);
  assert.equal(fs.existsSync(grokFile), false);
  assert.equal(fs.existsSync(bridgeFile), true, 'Claude has already installed the shared bridge');
  const diffs = vscode.calls.filter(c => c[0] === 'command' && c[1] === 'vscode.diff').slice(-5);
  assert.equal(diffs.length, 5);
  const contents = vscode.providers.get('wyarden-monitor-change');
  const previews = diffs.flatMap(call => call.slice(2, 4).map(file => contents.provideTextDocumentContent(vscode.Uri.from({ scheme: 'wyarden-monitor-change', path: file }))));
  assert.equal(previews.filter(Boolean).length, 10, 'all redacted previews');
  for (const value of [secret, 'example-notify', hub.ingest, hub.control]) assert.ok(previews.every(p => !p.includes(value)));
  assert.ok(previews.some(p => p.includes('collector-v2.js')));

  pressed = buttons => buttons[0];
  await vscode.commands_.get('wyardenMonitor.setupCollectors')();
  const cfg = JSON.parse(fs.readFileSync(codexFile, 'utf8')).hooks;
  const agy = JSON.parse(fs.readFileSync(antiFile, 'utf8'))['wyarden-monitor-antigravity'];
  const grok = JSON.parse(fs.readFileSync(grokFile, 'utf8')).hooks;
  const gem = JSON.parse(fs.readFileSync(geminiFile, 'utf8'));
  assert.deepEqual([gem.general, gem.hooks.enabled, gem.hooks.AfterAgent[0].hooks[0]], [geminiOriginal.general, true, geminiOriginal.hooks.AfterAgent[0].hooks[0]],
    'the other hook is still there, and first');
  assert.ok(!('wyarden-monitor-antigravity' in gem) && !fs.readFileSync(antiFile, 'utf8').includes('BeforeTool'), 'neither file names the other provider');
  assert.deepEqual(cfg.Stop[0], codexOriginal.hooks.Stop[0]);
  assert.equal(fs.readFileSync(grokOther, 'utf8'), secret);
  assert.ok(fs.existsSync(bridgeFile));
  const added = [...panel.posted].reverse().find(m => m.type === 'hub');
  assert.deepEqual(Object.fromEntries(Object.entries(added.collectors).map(([k, v]) => [k, v.state])),
    { claude: 'installed', codex: 'approval-unknown', grok: 'installed', antigravity: 'installed', gemini: 'installed' });
  const modalCount = vscode.modals.length;
  await vscode.commands_.get('wyardenMonitor.setupCollectors')();
  assert.equal(vscode.modals.length, modalCount, 'repeat setup is a no-op for every provider');

  const codexPayload = { session_id: session, cwd: project, transcript_path: null, model: 'fixture-model', permission_mode: 'default' };
  assert.deepEqual(await invokeHook(cfg.SessionStart[0].hooks[0].command, { ...codexPayload, source: 'startup' }), {});
  const codexTool = { ...codexPayload, turn_id: 'fixture-turn', tool_name: 'Bash', tool_use_id: 'fixture-call', tool_input: { command: secret } };
  const shell = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : undefined;
  assert.deepEqual(await invokeHook(cfg.PreToolUse[0].hooks[0].command, codexTool, shell), {});
  assert.deepEqual(await invokeHook(cfg.PostToolUse[0].hooks[0].command, { ...codexTool, hook_event_name: 'Stop' }), {}, 'mismatched event is acknowledged and dropped');
  assert.deepEqual(await invokeHook(cfg.PostToolUse[0].hooks[0].command, { ...codexTool, tool_response: 'fixture' }), {});

  const agyPayload = { conversationId: session, workspacePaths: [other], cwd: other, modelName: 'fixture-model' };
  assert.deepEqual(await invokeHook(agy.SessionStart[0].command, agyPayload), {});
  const agyTool = { ...agyPayload, stepIdx: 1, toolCall: { name: 'read_file', args: { Path: remoteFile } } };
  assert.deepEqual(await invokeHook(agy.PreToolUse[0].hooks[0].command, agyTool), { decision: 'allow' });
  assert.deepEqual(await invokeHook(agy.PostToolUse[0].hooks[0].command, agyTool), {});

  const grokBase = { sessionId: session, session_id: session, cwd: other, workspaceRoot: other, timestamp: '2026-11-28T00:00:00Z' };
  const grokTool = { ...grokBase, toolName: 'read_file', toolUseId: 'fixture-grok', toolInput: { target_file: remoteFile } };
  const grokPost = (event, snake, payload) => invokeHook(grok[event][0].hooks[0].command,
    { ...payload, hook_event_name: event, hookEventName: snake });
  assert.deepEqual(await grokPost('SessionStart', 'session_start', { ...grokBase, source: 'new' }), {});
  assert.deepEqual(await grokPost('PreToolUse', 'pre_tool_use', grokTool), { decision: 'allow' });
  assert.deepEqual(await grokPost('PostToolUse', 'post_tool_use', { ...grokTool, toolResult: { status: 'success' } }), {});
  // Gemini CLI: every answer is {}, which sets no decision, so its own policy decides each call (lib/hook-bridge.js).
  const geminiBase = { session_id: session, transcript_path: '', cwd: other, timestamp: '2026-11-28T00:00:00.000Z' };
  const geminiTool = { ...geminiBase, tool_name: 'read_file', tool_input: { file_path: remoteFile } };
  const geminiPost = (event, payload) => invokeHook(gem.hooks[event][gem.hooks[event].length - 1].hooks[0].command, { ...payload, hook_event_name: event });
  assert.deepEqual(await geminiPost('SessionStart', { ...geminiBase, source: 'startup' }), {});
  assert.deepEqual(await geminiPost('BeforeTool', geminiTool), {});
  assert.deepEqual(await geminiPost('AfterTool', { ...geminiTool, tool_response: { llmContent: 'invented' } }), {});
  for (const provider of ['codex', 'grok', 'antigravity', 'gemini']) {
    const start = await until(provider + ' native tool start', () => events().find(e => e.agent === provider && e.ev === 'tool.start'));
    assert.deepEqual([start.session, start.grade, start.src], [session, 'exact', provider === 'gemini' ? 'hook:BeforeTool' : 'hook:PreToolUse']);
    await until(provider + ' native tool end', () => events().find(e => e.agent === provider && e.ev === 'tool.end'));
  }
  assert.equal(events().filter(e => e.agent === 'codex' && e.ev === 'tool.end').length, 1);
  assert.ok(!JSON.stringify(panel.posted).includes(secret));

  const scopeTo = scope => panel.handlers.message({ v: 1, type: 'scope', scope });
  async function shownKeys(scope) {
    scopeTo(scope);
    const snapshot = await until('snapshot for ' + scope, () => [...panel.posted].reverse().find(m => m.type === 'records' && m.scope === scope && m.records[0]?.ctl === 'snapshot'));
    const state = JSON.parse(snapshot.records[0].state).state;
    return state.sessions.$map.map(([key]) => key).sort();
  }
  assert.deepEqual(await shownKeys(own), ['claude:' + session, 'codex:' + session]);
  assert.deepEqual(await shownKeys(C.windowKey([other])), ['antigravity:' + session, 'claude:' + remoteSession, 'gemini:' + session, 'grok:' + session]);

  fs.writeFileSync(sessionPath, JSON.stringify({ pid: process.pid, sessionId: session, cwd: project, entrypoint: 'cli' }));
  let lookups = 0;
  procs.ancestors = async pid => { lookups++; return { chain: [pid, terminalPid], known: true }; };
  for (const provider of ['antigravity', 'codex', 'grok']) {
    const owner = provider === 'codex' ? vscode : peer;
    const otherWindow = provider === 'codex' ? peer : vscode;
    const before = owner.calls.length, otherBefore = otherWindow.calls.length;
    const expected = windowOnly({ antigravity: 'Antigravity', codex: 'Codex', grok: 'Grok Build' }[provider]);
    act('focus', 'agent', 'a:' + provider + ':' + session);
    await until('provider workspace activation', () => owner.calls.length >= before + expected.length);
    assert.deepEqual(owner.calls.slice(before), expected);
    assert.equal(otherWindow.calls.length, otherBefore);

  }
  assert.equal(lookups, 0, 'a different provider never resolves the same-ID Claude terminal');
  fs.unlinkSync(sessionPath);
  procs.ancestors = realAncestors;

  await vscode.commands_.get('wyardenMonitor.removeCollectors')();
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), original);
  assert.deepEqual(JSON.parse(fs.readFileSync(codexFile, 'utf8')), codexOriginal);
  assert.equal(fs.readFileSync(antiFile, 'utf8'), antiOriginal);
  assert.deepEqual(JSON.parse(fs.readFileSync(geminiFile, 'utf8')), geminiOriginal);
  assert.equal(fs.existsSync(grokFile), false);
  assert.equal(fs.readFileSync(grokOther, 'utf8'), secret);

  // Status prints figures and no token.
  await vscode.commands_.get('wyardenMonitor.status')();
  const printed = vscode.output.join('\n');
  assert.match(printed, /Hub: up/);
  for (const name of ['Claude Code', 'Codex', 'Grok Build', 'Antigravity', 'Gemini CLI']) assert.ok(printed.includes(name + ' collector: missing'));
  assert.ok(!printed.includes(hub.ingest) && !printed.includes(hub.control), 'no token in the output channel');
  // The hub client catches what its listeners throw and logs it. Up to 0.1.3 the first state arrived before the
  // status bar item was made, so every start-up logged "onState failed: ReferenceError".
  assert.deepEqual(vscode.output.filter(line => /onState failed|onMessage failed/.test(line)), [], 'no listener of the hub client throws');
});
