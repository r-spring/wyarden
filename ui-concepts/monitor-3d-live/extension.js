// @ts-check
/* Wyarden 3D monitor, working mock-up: the extension.
 *
 * In every window it does three small things:
 *   1. It tells the hub which folders this window has open, over one connection that stays open.
 *      That connection is how the hub knows the workspace is alive; when the window closes, it drops.
 *      If no hub is running, this window starts it (a worker thread; no new process).
 *   2. It offers a floating monitor ("Wyarden 3D Monitor: Open", or the item in the status bar). A double-click on
 *      a session checks this machine's process list to find the terminal or chat panel in its editor.
 *   3. It offers reviewed set-up and removal of provider collectors.
 *
 * It reads no workspace setting and runs nothing from a workspace, so it also works in a
 * restricted (untrusted) window. Only stable `vscode` API is used: VS Code, VSCodium and Code - OSS
 * run the same file, on Windows and Linux.
 */
'use strict';
const vscode = require('vscode');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('./lib/contract.js');
const { createHubClient } = require('./lib/hub-client.js');
const discover = require('./lib/discover.js');
const install = require('./lib/install.js');
const collectors = require('./lib/collectors.js');
const procs = require('./lib/procs.js');
const thinkingRecords = require('./lib/thinking-records.js');
const { MonitorView, VIEW_TYPE, LEGACY_VIEW_TYPE, THEMES_SETTING, TIME_SETTING, ALERT_SETTING, REMOTE_SETTING, remoteLabel } = require('./lib/view.js');
const alerts = require('./lib/alerts.js');
const actions = require('./lib/actions.js');

const DIFF_SCHEME = 'wyarden-monitor-change';

/** This window's folders that are on a disk. A virtual folder has no path an agent could work in. */
const folders = () => (vscode.workspace.workspaceFolders || []).filter(f => f.uri.scheme === 'file').map(f => ({ path: f.uri.fsPath, name: f.name }));
/**
 * This window's name as its title shows it: the workspace file's name when the window has one
 * ("Example Shop.code-workspace" is "Example Shop"), else the editor's name for it, else its folder.
 * The chip for this window carries this name, so the owner finds the window he is looking at.
 */
function windowName() {
  const file = vscode.workspace.workspaceFile;
  if (file && file.scheme === 'file') { const base = path.basename(file.fsPath).replace(/\.code-workspace$/i, ''); if (base) return C.windowName(base); }
  return C.windowName(vscode.workspace.name) || (folders()[0] && folders()[0].name) || 'no folder';
}

/** @param {import('vscode').ExtensionContext} context */
function activate(context) {
  const out = vscode.window.createOutputChannel('Wyarden 3D Monitor');
  /** @param {string} level @param {string} [message] */
  const log = (level, message) => out.appendLine(new Date().toISOString().slice(11, 19) + ' ' + (message === undefined ? level : level + ': ' + message));
  context.subscriptions.push(out);

  let hub;
  try { hub = C.ensureHubFile(); }
  catch (error) { log('error', error.message); void vscode.window.showErrorMessage('Wyarden 3D Monitor: ' + error.message); return; }

  const client = createHubClient({
    window: { id: crypto.randomBytes(6).toString('hex'), app: vscode.env.appName, name: windowName(), pid: process.pid, folders: folders() },
    log
  });
  const bridge = collectors.bridgeFor(C.monitorHome());
  const providerIds = Object.keys(collectors.providers);
  /** @type {Record<string, any>} */
  let collectorsNow = {};
  let collectorProbe;
  // What the hub heard from each provider's collector: its last event, and how many of its sessions worked unheard.
  /** @type {{ at: number, hookAt: Record<string, number>, unheard: Record<string, number> }} */
  let heard = { at: 0, hookAt: {}, unheard: {} };
  const warnedSilent = new Set();
  let shownCollectors = '';
  function refreshCollectors() {
    collectorProbe ??= Promise.all([client.status().catch(() => null).then(s => {
      if (s && typeof s === 'object') heard = { at: Date.now(), hookAt: s.hookAt || {}, unheard: s.unheard || {} };
    }), ...providerIds.map(async provider => {
      const found = await collectors.status(provider, hub, bridge).catch(() => ({ state: 'unavailable' }));
      collectorsNow = { ...collectorsNow, [provider]: found };
    })]).then(() => {
      for (const provider of providerIds) {
        const c = collectorsNow[provider];
        if (!c || !collectors.silent(c, heard.hookAt[provider], heard.unheard[provider], heard.at, C.LIMITS.quietMs)) continue;
        collectorsNow = { ...collectorsNow, [provider]: { ...c, silent: true } };
        if (client.role === 'hub' && !warnedSilent.has(provider)) { warnedSilent.add(provider); void warnSilent(provider); }
      }
      if (JSON.stringify(collectorsNow) !== shownCollectors) { shownCollectors = JSON.stringify(collectorsNow); view.sendHub(); }
      return collectorsNow;
    }).finally(() => { collectorProbe = undefined; });
    return collectorProbe;
  }
  // Once per provider and window: the collector is set up, yet its sessions work and nothing of it arrives.
  async function warnSilent(provider) {
    const label = collectors.providers[provider].label;
    const answer = await vscode.window.showWarningMessage('Wyarden 3D Monitor: the ' + label + ' collector is set up, but no ' + label +
      ' event has arrived while a session was working. A session started before setup has to be restarted; otherwise open Status.', 'Open Status');
    if (answer === 'Open Status') await vscode.commands.executeCommand('wyardenMonitor.status');
  }
  const view = new MonitorView(vscode, context, {
    client, folders, collectors: () => collectorsNow,
    remoteName: typeof vscode.env.remoteName === 'string' ? vscode.env.remoteName : '',
    hubHost: os.hostname(),
    hostInfo: process.platform + '/' + process.arch,
    onScope: () => showBar(),
    onSettingChange: () => showBar(),
    log: message => log('view', message),
    // For a double-click on a session: its own file, then its process's ancestors, read only then.
    // Claude Code's own file names the process. The other tools have none: theirs is the process holding the session's file open.
    session: key => {
      if (key.startsWith('claude:')) return discover.liveClaudeSessions(discover.claudeConfigDirs()).find(s => s.key === key) || null;
      const at = key.indexOf(':'), pid = procs.holder(key.slice(0, at), key.slice(at + 1));
      return pid ? { pid } : null;
    },
    // The provider's session record for the selected agent's thinking or call details.
    record: (agent, id, cwd) => agent === 'claude' ? discover.claudeRecord(id, cwd) : thinkingRecords.recordOf(agent, id),
    ancestors: pid => procs.ancestors(pid),
    hostPid: process.pid,
    showCommand: () => vscode.workspace.getConfiguration('wyardenMonitor').get('showSessionCommand', ''),
    focusWindow: async () => {
      try { await vscode.commands.executeCommand('workbench.action.switchToMainWindow'); }
      catch { /* Older editors may have no auxiliary-window command. */ }
      try { await vscode.commands.executeCommand('workbench.action.focusWindow'); }
      catch { await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup'); }
    }
  });

  client.onState = state => { log('hub', state + (client.role ? ' (' + client.role + ')' : '')); view.setHubState(state); showBar(); };
  client.onMessage = message => {
    view.fromHub(message);
    if (message && message.type === 'hello') nextAlerts.hello();          // a new hub lists again what was there: not told twice
    if (message && message.type === 'workspaces') { showBar(); tell(message); }
  };
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => client.update({ folders: folders() })));
  context.subscriptions.push(vscode.window.onDidChangeActiveColorTheme(() => view.sendLook()));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
    if (e.affectsConfiguration(THEMES_SETTING)) view.sendThemes();
    if (e.affectsConfiguration(TIME_SETTING) || e.affectsConfiguration(ALERT_SETTING) || e.affectsConfiguration(REMOTE_SETTING)) view.sendSettings();
    if (e.affectsConfiguration(REMOTE_SETTING)) { view.sendHub(); showBar(); }
    else if (e.affectsConfiguration(ALERT_SETTING)) showBar();
  }));
  void view.changeThemes(() => view.renameOldThemes());        // the owner's colours for a renamed theme move to its new id, once

  /* ---------- the sidebar ---------- */

  // One row for each of the manifest's commands: a row runs its command, and a right-click on any row lists them all.
  const commands = require('./package.json').contributes.commands;
  const shortTitle = c => c.title.replace(/^Wyarden 3D Monitor: /, '');
  const rows = commands.map(c => {
    const row = new vscode.TreeItem(shortTitle(c));
    row.command = { command: c.command, title: c.title };
    if (c.icon) row.iconPath = new vscode.ThemeIcon(c.icon.replace(/^\$\(|\)$/g, ''));
    return row;
  });
  context.subscriptions.push(vscode.window.registerTreeDataProvider('wyardenMonitor.actions', { getTreeItem: row => row, getChildren: () => rows }));

  /* ---------- the status bar item ---------- */

  const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
  bar.command = 'wyardenMonitor.open';
  context.subscriptions.push(bar);
  // VS Code gives a status bar item no right-click menu, so its hover carries one: a link for each command.
  const menu = commands.map(c => '[' + c.icon + ' ' + shortTitle(c) + '](command:' + c.command + ')').join('  \n');
  let barText = '';
  function showBar() {
    const f = view.figures();
    const prefs = view.alertPreferences();
    const counters = view.alertCounters();
    const envLabel = remoteLabel(vscode.env.remoteName);
    const summary = view.hostSummary();
    // Sessions are counted only while a monitor is open somewhere: with none open the hub is not looking,
    // and "0 live sessions" would be a guess. So the count, and the bell, are shown only when it is a count.
    const counterParts = [];
    if (prefs.failures && counters.failing > 0) counterParts.push('$(error) ' + counters.failing + ' fail');
    if (prefs.context && counters.highContext > 0) {
      const pct = counters.maxContextPct > 0 ? counters.maxContextPct + '%' : '';
      counterParts.push('$(warning) ' + (counters.highContext === 1 && pct ? pct : pct ? counters.highContext + ' (' + pct + ')' : counters.highContext));
    }
    bar.text = '$(pulse) 3D Monitor' +
      (f.counted && f.needs ? ' $(bell) ' + f.needs : '') +
      (counterParts.length ? ' · ' + counterParts.join(' · ') : '');
    const alertNotes = [];
    if (prefs.failures && counters.failing > 0) {
      alertNotes.push(counters.failing + ' failing ' + (counters.failing === 1 ? 'session' : 'sessions'));
    }
    if (prefs.context && counters.highContext > 0) {
      alertNotes.push(counters.highContext + ' high-context ' + (counters.highContext === 1 ? 'session' : 'sessions') +
        (counters.maxContextPct > 0 ? ' (up to ' + counters.maxContextPct + '%)' : ''));
    }
    const baseText = view.hubState !== 'up' ? 'Wyarden 3D Monitor: the hub is ' + (view.hubState === 'blocked' ? 'blocked: another program holds its port' : 'starting')
      : 'Wyarden 3D Monitor: ' + f.windows + ' open workspace' + (f.windows === 1 ? '' : 's') +
        (f.counted ? ', ' + f.sessions + ' live session' + (f.sessions === 1 ? '' : 's') : '') +
        (alertNotes.length ? '; ' + alertNotes.join(', ') : '') + '. Click to open.';
    if (envLabel) {
      const hostParts = summary.enabled
        ? [summary.hubHost && 'host: ' + summary.hubHost, summary.remoteName && 'remote: ' + summary.remoteName, 'role: ' + summary.role, f.windows + ' workspace' + (f.windows === 1 ? '' : 's'), summary.hostInfo].filter(Boolean)
        : [];
      barText = '[' + envLabel + '] ' + baseText + ' — shows sessions on this remote host' + (hostParts.length ? ' (' + hostParts.join(', ') + ')' : '') + '.';
    } else {
      barText = baseText;
    }
    const tip = new vscode.MarkdownString(barText + '\n\n---\n\n' + menu, true);
    tip.isTrusted = { enabledCommands: commands.map(c => c.command) };   // only these links run, not any command:
    bar.tooltip = tip;
    bar.show();
  }
  showBar();

  /* ---------- alerts: waiting, clashes, high context, repeated failures, long turns (wyardenMonitor.alerts.*) ---------- */

  const nextAlerts = alerts.createAlerts();
  function tell(message) {
    // An editor without settings (as view.js allows): alerts are off.
    const told = nextAlerts(message, {
      own: message.own || view.own(), hub: client.role === 'hub',
      ...view.alertPreferences()
    });
    for (const alert of told) void show(alert);
  }
  async function show(alert) {
    const go = alert.kind === 'clash' ? 'Open Monitor' : 'Show';
    const method = alert.kind === 'waiting' || alert.kind === 'done' ? 'showInformationMessage' : 'showWarningMessage';
    const answer = await vscode.window[method]('Wyarden: ' + alerts.sentence(alert), go);
    if (answer !== go) return;
    if (alert.kind === 'clash') { await open(); return; }
    try { await actions.focus(vscode, view.actionDeps(), { action: 'focus', target: { class: 'agent', id: 'a:' + alert.key } }); }
    catch (error) { void vscode.window.showWarningMessage('3D Monitor: that could not be shown (' + error.message + ').'); }
  }

  // The hub client starts only now. Its first state ("connecting") arrives inside start(), and what hears it
  // sets the status bar item: started before the item was made, every start-up logged a ReferenceError.
  client.start();
  context.subscriptions.push({ dispose: () => client.stop() });
  const collectorTimer = setInterval(() => { if (view.ready) void refreshCollectors(); }, 8000);
  collectorTimer.unref();
  context.subscriptions.push({ dispose: () => clearInterval(collectorTimer) });

  /* ---------- the monitor ---------- */

  const open = () => { void refreshCollectors(); return view.show(); };
  context.subscriptions.push(vscode.commands.registerCommand('wyardenMonitor.open', open));
  context.subscriptions.push(vscode.commands.registerCommand('wyardenMonitor.demo', () => view.showDemo()));
  context.subscriptions.push(vscode.commands.registerCommand('wyardenMonitor.replay', () => view.pickReplay().catch(error => {
    void vscode.window.showWarningMessage('3D Monitor: the replay could not be opened (' + error.message + ').');
  })));
  context.subscriptions.push(vscode.commands.registerCommand('wyardenMonitor.importReplay', () => view.importReplay().catch(error => {
    void vscode.window.showWarningMessage('3D Monitor: the replay bundle could not be imported (' + error.message + ').');
  })));
  context.subscriptions.push(vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, {
    async deserializeWebviewPanel(panel) { void refreshCollectors(); view.restore(panel); }
  }));
  context.subscriptions.push(vscode.window.registerWebviewPanelSerializer(LEGACY_VIEW_TYPE, {
    async deserializeWebviewPanel(panel) { panel.dispose(); }
  }));

  context.subscriptions.push(vscode.commands.registerCommand('wyardenMonitor.chooseWorkspace', async () => {
    const list = (view.workspaces && view.workspaces.list) || [], mine = [view.own(), ...folders().map(f => C.wsKey(f.path))];
    const counted = view.figures().counted;
    const live = w => (counted ? (w.sessions || 0) + ' live' + (w.needs ? ', ' + w.needs + ' waiting for you' : '') : '');
    /** @type {Array<{ label: string, scope: string, description: string, detail?: string }>} */
    const items = [{ label: 'All', scope: C.ALL, description: 'every live session' }].concat(list.map(w => ({
      label: w.name, scope: w.key,
      description: [live(w), mine.includes(w.key) ? 'this window' : ''].filter(Boolean).join(' · '),
      detail: [Array.isArray(w.folders) && w.folders.length > 1 ? 'Folders: ' + w.folders.join(', ') : '', (w.apps || []).join(', ')].filter(Boolean).join(' · ')
    })));
    // The sessions that work in a folder no window has open: a hub of 0.6.9 counts them, and shows them here and in All.
    const elsewhere = view.workspaces && view.workspaces.elsewhere;
    if (elsewhere && elsewhere.sessions > 0) items.push({ label: 'Other folders', scope: C.ELSEWHERE, description: live(elsewhere), detail: 'Sessions in a folder that is open in no editor window' });
    const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Show which sessions in the 3D monitor? All, one editor window\'s, or those in folders no window has open.' });
    if (!pick) return;
    view.setScope(pick.scope);
    await open();
  }));

  /* ---------- collectors ---------- */

  const shown = new Map();      // a change's text, for the diff editor
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, { provideTextDocumentContent: uri => shown.get(uri.toString()) || '' }));
  /** Show one planned change as a diff, before anything is written. */
  async function showChange({ provider, change }, index, title, mode, reviewId) {
    const name = path.basename(change.file);
    const prefix = '/' + reviewId + '/' + index;
    const left = vscode.Uri.from({ scheme: DIFF_SCHEME, path: prefix + '/now/' + name });
    const right = vscode.Uri.from({ scheme: DIFF_SCHEME, path: prefix + '/after/' + name });
    const preview = collectors.preview(provider, change, mode, bridge);
    shown.set(left.toString(), preview.before); shown.set(right.toString(), preview.after);
    await vscode.commands.executeCommand('vscode.diff', left, right, title + ': ' + change.file, { preview: index === 0 });
  }
  async function changeCollectors(kind) {
    /** @type {Array<{ provider: string, change: any, blocked?: boolean }>} */
    const plan = [];
    /** @type {string[]} */
    const refused = [];
    for (const provider of providerIds) {
      const spec = collectors.providers[provider];
      try {
        const dirs = collectors.dirsFor(provider);
        plan.push(...collectors.plan(provider, dirs, hub, bridge, kind).map(change => ({ provider, change })));
      } catch { refused.push(spec.label + ' — the collector could not be planned.'); }
    }
    if (kind === 'add' && plan.some(({ provider, change }) => collectors.providers[provider].command && !change.error)) {
      const change = install.planBridge(bridge.dir, bridge.file);
      if (change.error) {
        refused.push(change.error);
        for (const item of plan) if (collectors.providers[item.provider].command && !item.change.error) item.blocked = true;
      } else if (change.changed) plan.push({ provider: 'bridge', change });
    }
    const todo = plan.filter(({ change, blocked }) => change.changed && !change.error && !blocked);
    for (const { provider, change } of plan) {
      if (change.error) refused.push(collectors.providers[provider].label + ' — ' + change.file + ' — ' + change.error);
    }
    if (!todo.length) {
      const message = plan.length ? 'No collector changes are needed.' : 'No supported provider profile was found. Start the provider once, then try again.';
      if (refused.length) void vscode.window.showWarningMessage('Wyarden 3D Monitor: ' + refused.join('\n'));
      else void vscode.window.showInformationMessage('Wyarden 3D Monitor: ' + message);
      void refreshCollectors();
      return;
    }
    const title = kind === 'add' ? 'Add Wyarden collectors' : 'Remove Wyarden collectors';
    shown.clear();
    const reviewId = crypto.randomBytes(8).toString('hex');
    await showChange(todo[0], 0, title, kind, reviewId);
    const n = todo.length, files = n === 1 ? '1 file' : n + ' files';
    const yes = kind === 'add' ? 'Add to ' + files : 'Remove from ' + files, all = 'Show every change';
    const selected = [...new Set(todo.map(item => item.provider).filter(provider => provider !== 'bridge'))];
    const steps = kind === 'add' ? selected.map(provider => collectors.providers[provider].restart).join('\n') :
      'Restart affected provider sessions to unload hooks that were already running.';
    const detail = 'The preview lists Wyarden entries and hides private settings and tokens.' +
      (kind === 'add' ? ' The collector command verifies the local monitor before sending events. Restart existing provider sessions to replace any older HTTP hooks they loaded.' : '') +
      '\n\n' + todo.map(({ provider, change }) => (collectors.providers[provider]?.label || 'Local command') + ' — ' + change.file).join('\n') +
      '\n\n' + steps + (refused.length ? '\n\nSkipped:\n' + refused.join('\n') : '');
    let answer = await vscode.window.showWarningMessage(title + '?', { modal: true, detail }, yes, ...(n > 1 ? [all] : []));
    if (answer === all) {
      for (let i = 1; i < todo.length; i++) await showChange(todo[i], i, title, kind, reviewId);
      answer = await vscode.window.showWarningMessage(title + '?', { modal: true, detail }, yes);
    }
    if (answer !== yes) return;
    const bridgeEdit = todo.find(item => item.provider === 'bridge');
    const prepared = bridgeEdit && install.apply([bridgeEdit.change])[0];
    const results = todo.map(({ provider, change }) => {
      if (provider === 'bridge') return prepared;
      if (kind === 'add' && collectors.providers[provider].command &&
          (prepared ? !prepared.written : install.planBridge(bridge.dir, bridge.file).error || !fs.existsSync(bridge.file))) {
        return { file: change.file, written: false, reason: 'the local collector command is unavailable' };
      }
      return install.apply([change])[0];
    });
    const failed = results.filter(r => !r.written);
    for (const r of failed) log('collectors', r.file + ': ' + r.reason);
    const done = results.length - failed.length;
    void vscode.window[failed.length || refused.length ? 'showWarningMessage' : 'showInformationMessage']('Wyarden 3D Monitor: ' +
      'Updated ' + done + ' of ' + results.length + ' files.' + (done && steps ? ' ' + steps.replaceAll('\n', ' ') : '') +
      (failed.length ? ' Open Status for write details.' : ''));
    await collectorProbe;
    await refreshCollectors();
  }
  /** @type {Promise<any> | undefined} */
  let changing;
  /** @param {'add' | 'remove'} mode */
  const reviewCollectors = mode => {
    changing ??= changeCollectors(mode).catch(() => vscode.window.showErrorMessage('Wyarden 3D Monitor: collector setup or removal could not be completed.'))
      .finally(() => { changing = undefined; });
    return changing;
  };
  context.subscriptions.push(vscode.commands.registerCommand('wyardenMonitor.setupCollectors', () => reviewCollectors('add')));
  context.subscriptions.push(vscode.commands.registerCommand('wyardenMonitor.removeCollectors', () => reviewCollectors('remove')));

  // Once for each version, the first window that runs it brings Wyarden's own collector entries and command file up to
  // date where they are already set up (collectors.planUpdate), so an update needs no Set Up Collectors….
  const UPDATED_FOR = 'collectorsUpdatedFor';
  async function updateCollectors() {
    const version = String(context.extension?.packageJSON?.version || '');
    if (!version || !context.globalState || context.globalState.get(UPDATED_FOR) === version) return;
    await context.globalState.update(UPDATED_FOR, version);
    if (!vscode.workspace.getConfiguration('wyardenMonitor').get('collectors.autoUpdate', true)) return;
    const todo = collectors.planUpdate(Object.fromEntries(providerIds.map(p => [p, collectors.dirsFor(p)])), hub, bridge);
    if (!todo.length) return;
    const bridgeEdit = todo.find(item => item.provider === 'bridge');
    const prepared = bridgeEdit && install.apply([bridgeEdit.change])[0];
    const results = todo.map(({ provider, change }) => {
      if (provider === 'bridge') return prepared;
      if (collectors.providers[provider].command && prepared && !prepared.written) {
        return { file: change.file, written: false, reason: 'the local collector command is unavailable' };
      }
      return install.apply([change])[0];
    });
    for (const r of results) log('collectors', (r.written ? 'updated ' : 'not updated ') + r.file + (r.written ? '' : ': ' + r.reason));
    const done = results.filter(r => r.written).length;
    await collectorProbe;
    await refreshCollectors();
    if (!done) return;
    const steps = [...new Set(todo.filter(item => item.provider !== 'bridge' && results[todo.indexOf(item)].written)
      .map(item => collectors.providers[item.provider].restart))].join(' ');
    // Not awaited: a set-up started while this notice is open must not wait for it.
    void Promise.resolve(vscode.window.showInformationMessage('Wyarden 3D Monitor ' + version + ' updated its collectors in ' + done +
      (done === 1 ? ' file.' : ' files.') + (steps ? ' ' + steps : '') + (done < results.length ? ' Some could not be updated: open Status.' : ''), 'Open Status'))
      .then(answer => { if (answer === 'Open Status') return vscode.commands.executeCommand('wyardenMonitor.status'); });
  }
  const updateTimer = setTimeout(() => {
    changing ??= updateCollectors().catch(error => log('collectors', 'update after install failed: ' + error.message))
      .finally(() => { changing = undefined; });
  }, 3000);
  context.subscriptions.push({ dispose: () => clearTimeout(updateTimer) });

  /* ---------- status: the figures, for the owner ---------- */

  context.subscriptions.push(vscode.commands.registerCommand('wyardenMonitor.status', async () => {
    const states = await refreshCollectors();
    const envLabel = remoteLabel(vscode.env.remoteName);
    const summary = view.hostSummary();
    out.appendLine('');
    out.appendLine('Editor: ' + vscode.env.appName + ' ' + vscode.version + ' on ' + process.platform + (vscode.env.remoteName ? ' (remote: ' + vscode.env.remoteName + ')' : ''));
    if (envLabel) {
      out.appendLine('Host environment: ' + envLabel + ' (' + vscode.env.remoteName.trim() + ')' + (summary.enabled ? ' — this monitor observes sessions inside this remote host\'s loopback hub; local editor windows run their own hub.' : ''));
    }
    if (summary.enabled) {
      const hostParts = [
        summary.hubHost && 'hubHost=' + summary.hubHost,
        'remote=' + (summary.remoteName || 'local') + (summary.label ? ' (' + summary.label + ')' : ''),
        'role=' + summary.role,
        'workspaces=' + summary.workspaces,
        summary.sessions !== null && 'sessions=' + summary.sessions,
        summary.hostInfo && 'host=' + summary.hostInfo
      ].filter(Boolean);
      out.appendLine('Host summary: ' + hostParts.join(', '));
    }
    out.appendLine('Hub: ' + view.hubState + (client.role ? ', this window is the ' + client.role : '') + ', port ' + hub.port);
    for (const provider of providerIds) {
      const c = states[provider];
      const at = heard.hookAt[provider];
      out.appendLine(collectors.providers[provider].label + ' collector: ' + c.state +
        (c.folders === undefined ? '' : ' (' + c.installed + ' of ' + c.folders + ' profiles)') +
        (Number.isFinite(at) ? ', last event ' + collectors.ago(Date.now() - at) + ' ago' : ', no event since the hub started') +
        (c.silent ? '. SILENT: its sessions work, but no event of theirs has arrived. Restart a session started before setup.' : ''));
    }
    out.appendLine('This window: ' + windowName() + ' (folders: ' + (folders().map(f => f.name).join(', ') || 'none') + ')');
    try { out.appendLine('Hub figures: ' + JSON.stringify(await client.status(), null, 2)); }
    catch (error) { out.appendLine('Hub figures: not available (' + error.message + ')'); }
    out.show(true);
  }));

}

function deactivate() { /* everything is disposed through context.subscriptions */ }

module.exports = { activate, deactivate };
