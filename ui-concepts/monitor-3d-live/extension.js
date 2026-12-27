// @ts-check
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
const folders = () => (vscode.workspace.workspaceFolders || []).filter(f => f.uri.scheme === 'file').map(f => ({ path: f.uri.fsPath, name: f.name }));

function windowName() {
  const file = vscode.workspace.workspaceFile;
  if (file?.scheme === 'file') {
    const base = path.basename(file.fsPath).replace(/\.code-workspace$/i, '');
    if (base) return C.windowName(base);
  }
  return C.windowName(vscode.workspace.name) || folders()[0]?.name || 'no folder';
}

/** @param {import('vscode').ExtensionContext} context */
function activate(context) {
  const out = vscode.window.createOutputChannel('Wyarden 3D Monitor');
  const log = (level, msg) => out.appendLine(new Date().toISOString().slice(11, 19) + ' ' + (msg === undefined ? level : level + ': ' + msg));
  const sub = (...items) => context.subscriptions.push(...items);
  sub(out);

  let hub;
  try { hub = C.ensureHubFile(); }
  catch (e) { log('error', e.message); void vscode.window.showErrorMessage('Wyarden 3D Monitor: ' + e.message); return; }

  const client = createHubClient({
    window: { id: crypto.randomBytes(6).toString('hex'), app: vscode.env.appName, name: windowName(), pid: process.pid, folders: folders() },
    log
  });
  const bridge = collectors.bridgeFor(C.monitorHome());
  const providerIds = Object.keys(collectors.providers);
  /** @type {Record<string, any>} */
  let collectorsNow = {}, collectorProbe, shownCollectors = '';
  /** @type {{ at: number, hookAt: Record<string, number>, unheard: Record<string, number> }} */
  let heard = { at: 0, hookAt: {}, unheard: {} };
  const warnedSilent = new Set();

  function refreshCollectors() {
    collectorProbe ??= Promise.all([
      client.status().catch(() => null).then(s => { if (s && typeof s === 'object') heard = { at: Date.now(), hookAt: s.hookAt || {}, unheard: s.unheard || {} }; }),
      Promise.all(providerIds.map(async p => [p, await collectors.status(p, hub, bridge).catch(() => ({ state: 'unavailable' }))]))
    ]).then(([, entries]) => {
      collectorsNow = Object.fromEntries(entries);
      for (const p of providerIds) {
        const c = collectorsNow[p];
        if (!c || !collectors.silent(c, heard.hookAt[p], heard.unheard[p], heard.at, C.LIMITS.quietMs)) continue;
        collectorsNow[p] = { ...c, silent: true };
        if (client.role === 'hub' && !warnedSilent.has(p)) {
          warnedSilent.add(p);
          const label = collectors.providers[p].label;
          void Promise.resolve(vscode.window.showWarningMessage(`Wyarden 3D Monitor: the ${label} collector is set up, but no ${label} event has arrived while a session was working. A session started before setup has to be restarted; otherwise open Status.`, 'Open Status'))
            .then(a => { if (a === 'Open Status') return vscode.commands.executeCommand('wyardenMonitor.status'); });
        }
      }
      const snap = JSON.stringify(collectorsNow);
      if (snap !== shownCollectors) { shownCollectors = snap; view.sendHub(); }
      return collectorsNow;
    }).finally(() => { collectorProbe = undefined; });
    return collectorProbe;
  }

  const cfg = typeof vscode.workspace?.getConfiguration === 'function' ? vscode.workspace.getConfiguration('wyardenMonitor') : null;
  const entomaticaEnabled = cfg ? /** @type {unknown} */ (cfg.get('entomatica.enabled', true)) !== false : true;
  /** @type {any} */
  let entomaticaAdapter = null;
  /** @type {MonitorView | null} */
  let viewRef = null;
  const ENTOMATICA_TOPICS = ['board.tasks', 'board.processes', 'board.activity', 'telemetry.usage'];
  if (entomaticaEnabled) {
    try {
      const ea = require('./lib/entomatica-adapter.js');
      const busFile = typeof ea.busFilePath === 'function' ? ea.busFilePath() : path.join(os.homedir(), '.entomatica', 'addons', 'bus.json');
      if (typeof busFile === 'string' && fs.existsSync(busFile) && typeof ea.createEntomaticaAdapter === 'function') {
        entomaticaAdapter = ea.createEntomaticaAdapter({
          busFile,
          onState: s => {
            log('entomatica', String(s));
            if (s === 'connected' && typeof entomaticaAdapter?.subscribe === 'function') {
              const grants = Array.isArray(entomaticaAdapter.effectiveGrants) ? entomaticaAdapter.effectiveGrants : [];
              const topics = grants.length ? ENTOMATICA_TOPICS.filter(t => grants.includes(t)) : ENTOMATICA_TOPICS.slice(0, 3);
              const boards = Array.isArray(entomaticaAdapter.boards) && entomaticaAdapter.boards.length
                ? entomaticaAdapter.boards
                : [{ board_id: 'default' }];
              if (topics.length) {
                for (const b of boards) {
                  const bid = typeof b?.board_id === 'string' && b.board_id ? b.board_id : 'default';
                  void Promise.resolve(entomaticaAdapter.subscribe(bid, topics)).catch(e => log('entomatica', 'subscribe: ' + (e instanceof Error ? e.message : String(e))));
                }
              }
              viewRef?.publishEntomaticaSlotsFromWorkspaces();
            }
          },
          onEvent: ev => { viewRef?.fromEntomaticaEvent(ev); }
        });
        sub({
          dispose: () => {
            try {
              if (typeof entomaticaAdapter.disconnect === 'function') entomaticaAdapter.disconnect();
              else if (typeof entomaticaAdapter.close === 'function') entomaticaAdapter.close();
              else if (typeof entomaticaAdapter.dispose === 'function') entomaticaAdapter.dispose();
            } catch {}
          }
        });
      }
    } catch (e) {
      log('entomatica', 'adapter unavailable: ' + (e instanceof Error ? e.message : String(e)));
    }
  }

  const view = new MonitorView(vscode, context, {
    client, folders, collectors: () => collectorsNow,
    ...(entomaticaAdapter && { entomatica: entomaticaAdapter }),
    remoteName: typeof vscode.env.remoteName === 'string' ? vscode.env.remoteName : '',
    hubHost: os.hostname(), hostInfo: process.platform + '/' + process.arch,
    onScope: () => showBar(), onSettingChange: () => showBar(),
    log: m => log('view', m),
    session: key => {
      if (key.startsWith('claude:')) return discover.liveClaudeSessions(discover.claudeConfigDirs()).find(s => s.key === key) || null;
      const at = key.indexOf(':'), pid = procs.holder(key.slice(0, at), key.slice(at + 1));
      return pid ? { pid } : null;
    },
    record: (agent, id, cwd) => (agent === 'claude' ? discover.claudeRecord(id, cwd) : thinkingRecords.recordOf(agent, id)),
    ancestors: pid => procs.ancestors(pid), hostPid: process.pid,
    showCommand: () => vscode.workspace.getConfiguration('wyardenMonitor').get('showSessionCommand', ''),
    focusWindow: async (windowOnly = false) => {
      // Run inside the target window. VS Code's FocusWindowAction forces foreground focus.
      // https://github.com/microsoft/vscode/blob/main/src/vs/workbench/electron-browser/actions/windowActions.ts#L365-L402
      if (windowOnly) {
        try { await vscode.commands.executeCommand('workbench.action.focusWindow'); }
        catch { await vscode.commands.executeCommand('workbench.action.switchToMainWindow'); }
        return;
      }
      try { await vscode.commands.executeCommand('workbench.action.switchToMainWindow'); } catch {}
      try { await vscode.commands.executeCommand('workbench.action.focusWindow'); }
      catch { await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup'); }
    }
  });
  viewRef = view;
  if (typeof entomaticaAdapter?.connect === 'function') {
    void Promise.resolve(entomaticaAdapter.connect()).catch(e => log('entomatica', e instanceof Error ? e.message : String(e)));
  }

  client.onState = state => { log('hub', state + (client.role ? ` (${client.role})` : '')); view.setHubState(state); showBar(); };
  client.onMessage = message => {
    view.fromHub(message);
    if (message?.type === 'hello') nextAlerts.hello();
    if (message?.type === 'workspaces') {
      showBar();
      for (const a of nextAlerts(message, { own: message.own || view.own(), hub: client.role === 'hub', ...view.alertPreferences() })) void showAlert(a);
    }
  };
  sub(
    vscode.workspace.onDidChangeWorkspaceFolders(() => client.update({ folders: folders() })),
    vscode.window.onDidChangeActiveColorTheme(() => view.sendLook()),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration(THEMES_SETTING)) view.sendThemes();
      if (e.affectsConfiguration(TIME_SETTING) || e.affectsConfiguration(ALERT_SETTING) || e.affectsConfiguration(REMOTE_SETTING)) view.sendSettings();
      if (e.affectsConfiguration(REMOTE_SETTING)) { view.sendHub(); showBar(); }
      else if (e.affectsConfiguration(ALERT_SETTING)) showBar();
    })
  );
  void view.changeThemes(() => view.renameOldThemes());

  const commands = require('./package.json').contributes.commands;
  const shortTitle = c => c.title.replace(/^Wyarden 3D Monitor: /, '');
  const rows = commands.map(c => {
    const row = new vscode.TreeItem(shortTitle(c));
    row.command = { command: c.command, title: c.title };
    if (c.icon) row.iconPath = new vscode.ThemeIcon(c.icon.replace(/^\$\(|\)$/g, ''));
    return row;
  });
  sub(vscode.window.registerTreeDataProvider('wyardenMonitor.actions', { getTreeItem: r => r, getChildren: () => rows }));

  const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
  bar.command = 'wyardenMonitor.open';
  sub(bar);
  const menu = commands.map(c => `[${c.icon} ${shortTitle(c)}](command:${c.command})`).join('  \n');
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  function showBar() {
    const f = view.figures(), prefs = view.alertPreferences(), c = view.alertCounters();
    const envLabel = remoteLabel(vscode.env.remoteName), summary = view.hostSummary();
    const counterParts = [], alertNotes = [];
    if (prefs.failures && c.failing > 0) {
      counterParts.push(`$(error) ${c.failing} fail`);
      alertNotes.push(plural(c.failing, 'failing session'));
    }
    if (prefs.context && c.highContext > 0) {
      const pct = c.maxContextPct > 0 ? c.maxContextPct + '%' : '';
      counterParts.push('$(warning) ' + (c.highContext === 1 && pct ? pct : pct ? `${c.highContext} (${pct})` : c.highContext));
      alertNotes.push(plural(c.highContext, 'high-context session') + (pct ? ` (up to ${pct})` : ''));
    }
    bar.text = '$(pulse) 3D Monitor' + (f.counted && f.needs ? ' $(bell) ' + f.needs : '') + (counterParts.length ? ' · ' + counterParts.join(' · ') : '');
    const baseText = view.hubState !== 'up'
      ? 'Wyarden 3D Monitor: the hub is ' + (view.hubState === 'blocked' ? 'blocked: another program holds its port' : 'starting')
      : `Wyarden 3D Monitor: ${plural(f.windows, 'open workspace')}${f.counted ? ', ' + plural(f.sessions, 'live session') : ''}${alertNotes.length ? '; ' + alertNotes.join(', ') : ''}. Click to open.`;
    const hostParts = envLabel && summary.enabled
      ? [summary.hubHost && 'host: ' + summary.hubHost, summary.remoteName && 'remote: ' + summary.remoteName, 'role: ' + summary.role, plural(f.windows, 'workspace'), summary.hostInfo].filter(Boolean)
      : [];
    const barText = envLabel
      ? `[${envLabel}] ${baseText} — shows sessions on this remote host${hostParts.length ? ` (${hostParts.join(', ')})` : ''}.`
      : baseText;
    const tip = new vscode.MarkdownString(barText + '\n\n---\n\n' + menu, true);
    tip.isTrusted = { enabledCommands: commands.map(x => x.command) };
    bar.tooltip = tip;
    bar.show();
  }
  showBar();

  const nextAlerts = alerts.createAlerts();
  async function showAlert(alert) {
    const go = alert.kind === 'clash' ? 'Open Monitor' : 'Show';
    const method = alert.kind === 'waiting' || alert.kind === 'done' ? 'showInformationMessage' : 'showWarningMessage';
    if (await vscode.window[method]('Wyarden: ' + alerts.sentence(alert), go) !== go) return;
    if (alert.kind === 'clash') return void open();
    try { await actions.focus(vscode, view.actionDeps(), { action: 'focus', target: { class: 'agent', id: 'a:' + alert.key } }); }
    catch (e) { void vscode.window.showWarningMessage(`3D Monitor: that could not be shown (${e.message}).`); }
  }

  client.start();
  const collectorTimer = setInterval(() => { if (view.ready) void refreshCollectors(); }, 8000);
  collectorTimer.unref();
  sub({ dispose: () => client.stop() }, { dispose: () => clearInterval(collectorTimer) });

  const open = () => { void refreshCollectors(); return view.show(); };
  const cmd = (id, fn) => sub(vscode.commands.registerCommand(id, fn));
  cmd('wyardenMonitor.open', open);
  cmd('wyardenMonitor.demo', () => view.showDemo());
  cmd('wyardenMonitor.replay', () => view.pickReplay().catch(e => void vscode.window.showWarningMessage(`3D Monitor: the replay could not be opened (${e.message}).`)));
  cmd('wyardenMonitor.importReplay', () => view.importReplay().catch(e => void vscode.window.showWarningMessage(`3D Monitor: the replay bundle could not be imported (${e.message}).`)));
  sub(
    vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, { async deserializeWebviewPanel(panel) { void refreshCollectors(); view.restore(panel); } }),
    vscode.window.registerWebviewPanelSerializer(LEGACY_VIEW_TYPE, { async deserializeWebviewPanel(panel) { panel.dispose(); } })
  );

  cmd('wyardenMonitor.chooseWorkspace', async () => {
    const list = view.workspaces?.list || [], mine = [view.own(), ...folders().map(f => C.wsKey(f.path))], counted = view.figures().counted;
    const live = w => (counted ? `${w.sessions || 0} live${w.needs ? `, ${w.needs} waiting for you` : ''}` : '');
    /** @type {Array<{ label: string, scope: string, description: string, detail?: string }>} */
    const items = [{ label: 'All', scope: C.ALL, description: 'every live session' }, ...list.map(w => ({
      label: w.name, scope: w.key,
      description: [live(w), mine.includes(w.key) ? 'this window' : ''].filter(Boolean).join(' · '),
      detail: [Array.isArray(w.folders) && w.folders.length > 1 ? 'Folders: ' + w.folders.join(', ') : '', (w.apps || []).join(', ')].filter(Boolean).join(' · ')
    }))];
    const elsewhere = view.workspaces?.elsewhere;
    if (elsewhere?.sessions > 0) items.push({ label: 'Other folders', scope: C.ELSEWHERE, description: live(elsewhere), detail: 'Sessions in a folder that is open in no editor window' });
    const pick = await vscode.window.showQuickPick(items, { placeHolder: "Show which sessions in the 3D monitor? All, one editor window's, or those in folders no window has open." });
    if (!pick) return;
    view.setScope(pick.scope);
    await open();
  });

  const shown = new Map();
  sub(vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, { provideTextDocumentContent: uri => shown.get(uri.toString()) || '' }));
  async function showChange({ provider, change }, index, title, mode, reviewId) {
    const name = path.basename(change.file), prefix = `/${reviewId}/${index}`;
    const left = vscode.Uri.from({ scheme: DIFF_SCHEME, path: `${prefix}/now/${name}` });
    const right = vscode.Uri.from({ scheme: DIFF_SCHEME, path: `${prefix}/after/${name}` });
    const preview = collectors.preview(provider, change, mode, bridge);
    shown.set(left.toString(), preview.before); shown.set(right.toString(), preview.after);
    await vscode.commands.executeCommand('vscode.diff', left, right, `${title}: ${change.file}`, { preview: index === 0 });
  }
  function applyTodo(todo, checkBridgeOnDisk) {
    const bridgeEdit = todo.find(i => i.provider === 'bridge'), prepared = bridgeEdit && install.apply([bridgeEdit.change])[0];
    return todo.map(({ provider, change }) => {
      if (provider === 'bridge') return prepared;
      const missingBridge = prepared ? !prepared.written : (checkBridgeOnDisk && (install.planBridge(bridge.dir, bridge.file).error || !fs.existsSync(bridge.file)));
      if (collectors.providers[provider].command && missingBridge) return { file: change.file, written: false, reason: 'the local collector command is unavailable' };
      return install.apply([change])[0];
    });
  }
  async function changeCollectors(kind) {
    /** @type {Array<{ provider: string, change: any, blocked?: boolean }>} */
    const plan = [], refused = [];
    for (const p of providerIds) {
      try { plan.push(...collectors.plan(p, collectors.dirsFor(p), hub, bridge, kind).map(change => ({ provider: p, change }))); }
      catch { refused.push(collectors.providers[p].label + ' — the collector could not be planned.'); }
    }
    if (kind === 'add' && plan.some(({ provider, change }) => collectors.providers[provider].command && !change.error)) {
      const change = install.planBridge(bridge.dir, bridge.file);
      if (change.error) {
        refused.push(change.error);
        for (const item of plan) if (collectors.providers[item.provider].command && !item.change.error) item.blocked = true;
      } else if (change.changed) plan.push({ provider: 'bridge', change });
    }
    const todo = plan.filter(({ change, blocked }) => change.changed && !change.error && !blocked);
    for (const { provider, change } of plan) if (change.error) refused.push(`${collectors.providers[provider].label} — ${change.file} — ${change.error}`);
    if (!todo.length) {
      const msg = plan.length ? 'No collector changes are needed.' : 'No supported provider profile was found. Start the provider once, then try again.';
      void vscode.window[refused.length ? 'showWarningMessage' : 'showInformationMessage']('Wyarden 3D Monitor: ' + (refused.length ? refused.join('\n') : msg));
      void refreshCollectors();
      return;
    }
    const title = kind === 'add' ? 'Add Wyarden collectors' : 'Remove Wyarden collectors';
    shown.clear();
    const reviewId = crypto.randomBytes(8).toString('hex');
    await showChange(todo[0], 0, title, kind, reviewId);
    const n = todo.length, files = plural(n, 'file'), yes = (kind === 'add' ? 'Add to ' : 'Remove from ') + files, all = 'Show every change';
    const selected = [...new Set(todo.map(i => i.provider).filter(p => p !== 'bridge'))];
    const steps = kind === 'add' ? selected.map(p => collectors.providers[p].restart).join('\n') : 'Restart affected provider sessions to unload hooks that were already running.';
    const detail = 'The preview lists Wyarden entries and hides private settings and tokens.' +
      (kind === 'add' ? ' The collector command verifies the local monitor before sending events. Restart existing provider sessions to replace any older HTTP hooks they loaded.' : '') +
      '\n\n' + todo.map(({ provider, change }) => `${collectors.providers[provider]?.label || 'Local command'} — ${change.file}`).join('\n') +
      '\n\n' + steps + (refused.length ? '\n\nSkipped:\n' + refused.join('\n') : '');
    let answer = await vscode.window.showWarningMessage(title + '?', { modal: true, detail }, yes, ...(n > 1 ? [all] : []));
    if (answer === all) {
      for (let i = 1; i < todo.length; i++) await showChange(todo[i], i, title, kind, reviewId);
      answer = await vscode.window.showWarningMessage(title + '?', { modal: true, detail }, yes);
    }
    if (answer !== yes) return;
    const results = applyTodo(todo, kind === 'add'), failed = results.filter(r => !r.written), done = results.length - failed.length;
    for (const r of failed) log('collectors', `${r.file}: ${r.reason}`);
    void vscode.window[failed.length || refused.length ? 'showWarningMessage' : 'showInformationMessage'](
      `Wyarden 3D Monitor: Updated ${done} of ${results.length} files.${done && steps ? ' ' + steps.replaceAll('\n', ' ') : ''}${failed.length ? ' Open Status for write details.' : ''}`
    );
    await collectorProbe;
    await refreshCollectors();
  }
  /** @type {Promise<any> | undefined} */
  let changing, autoUpdating;
  const reviewCollectors = mode => (changing ??= Promise.resolve(autoUpdating).catch(() => {})
    .then(() => changeCollectors(mode))
    .catch(() => vscode.window.showErrorMessage('Wyarden 3D Monitor: collector setup or removal could not be completed.'))
    .finally(() => { changing = undefined; }));
  cmd('wyardenMonitor.setupCollectors', () => reviewCollectors('add'));
  cmd('wyardenMonitor.removeCollectors', () => reviewCollectors('remove'));

  async function updateCollectors() {
    const extCfg = typeof vscode.workspace?.getConfiguration === 'function' ? vscode.workspace.getConfiguration('wyardenMonitor') : null;
    if (/** @type {unknown} */ (extCfg?.get('collectors.autoUpdate', false)) !== true) return;
    const version = String(context.extension?.packageJSON?.version || '');
    if (!version || !context.globalState || context.globalState.get('collectorsUpdatedFor') === version) return;
    await context.globalState.update('collectorsUpdatedFor', version);
    const todo = collectors.planUpdate(Object.fromEntries(providerIds.map(p => [p, collectors.dirsFor(p)])), hub, bridge);
    if (!todo.length) return;
    const results = applyTodo(todo, false);
    for (const r of results) log('collectors', (r.written ? 'updated ' : 'not updated ') + r.file + (r.written ? '' : ': ' + r.reason));
    const done = results.filter(r => r.written).length;
    await collectorProbe;
    await refreshCollectors();
    if (!done) return;
    const steps = [...new Set(todo.filter((item, i) => item.provider !== 'bridge' && results[i].written).map(i => collectors.providers[i.provider].restart))].join(' ');
    void Promise.resolve(vscode.window.showInformationMessage(
      `Wyarden 3D Monitor ${version} updated its collectors in ${plural(done, 'file')}.${steps ? ' ' + steps : ''}${done < results.length ? ' Some could not be updated: open Status.' : ''}`, 'Open Status'
    )).then(a => { if (a === 'Open Status') return vscode.commands.executeCommand('wyardenMonitor.status'); });
  }
  const updateTimer = setTimeout(() => {
    if (changing) return;
    const extCfg = typeof vscode.workspace?.getConfiguration === 'function' ? vscode.workspace.getConfiguration('wyardenMonitor') : null;
    if (/** @type {unknown} */ (extCfg?.get('collectors.autoUpdate', false)) !== true) return;
    autoUpdating ??= updateCollectors().catch(e => log('collectors', 'update after install failed: ' + e.message)).finally(() => { autoUpdating = undefined; });
  }, 3000);
  sub({ dispose: () => clearTimeout(updateTimer) });

  cmd('wyardenMonitor.status', async () => {
    const states = await refreshCollectors(), envLabel = remoteLabel(vscode.env.remoteName), s = view.hostSummary();
    out.appendLine('');
    out.appendLine(`Editor: ${vscode.env.appName} ${vscode.version} on ${process.platform}${vscode.env.remoteName ? ` (remote: ${vscode.env.remoteName})` : ''}`);
    if (envLabel) out.appendLine(`Host environment: ${envLabel} (${vscode.env.remoteName.trim()})${s.enabled ? " — this monitor observes sessions inside this remote host's loopback hub; local editor windows run their own hub." : ''}`);
    if (s.enabled) {
      out.appendLine('Host summary: ' + [
        s.hubHost && 'hubHost=' + s.hubHost, `remote=${s.remoteName || 'local'}${s.label ? ` (${s.label})` : ''}`,
        'role=' + s.role, 'workspaces=' + s.workspaces, s.sessions !== null && 'sessions=' + s.sessions, s.hostInfo && 'host=' + s.hostInfo
      ].filter(Boolean).join(', '));
    }
    out.appendLine(`Hub: ${view.hubState}${client.role ? `, this window is the ${client.role}` : ''}, port ${hub.port}`);
    for (const p of providerIds) {
      const c = states[p], at = heard.hookAt[p];
      out.appendLine(`${collectors.providers[p].label} collector: ${c.state}${c.folders === undefined ? '' : ` (${c.installed} of ${c.folders} profiles)`}` +
        (Number.isFinite(at) ? `, last event ${collectors.ago(Date.now() - at)} ago` : ', no event since the hub started') +
        (c.silent ? '. SILENT: its sessions work, but no event of theirs has arrived. Restart a session started before setup.' : ''));
    }
    out.appendLine(`This window: ${windowName()} (folders: ${folders().map(f => f.name).join(', ') || 'none'})`);
    try { out.appendLine('Hub figures: ' + JSON.stringify(await client.status(), null, 2)); }
    catch (e) { out.appendLine(`Hub figures: not available (${e.message})`); }
    out.show(true);
  });
}

function deactivate() {}

module.exports = { activate, deactivate };
