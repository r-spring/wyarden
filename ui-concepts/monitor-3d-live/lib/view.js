// @ts-check
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const C = require('./contract.js');
const actions = require('./actions.js');
const { callRequest, readCall, subagentRecord } = require('./call-details.js');
const { readFileHistory } = require('./file-history.js');
const replay = require('./replay.js');
const replayExport = require('./replay-export.js');
const { readSession } = require('./session-content.js');
const thinking = require('./thinking.js');
const { checkThinking, createWatch } = require('./thinking-watch.js');

const LEGACY_VIEW_TYPE = 'wyardenMonitor.view', VIEW_TYPE = 'wyardenMonitor.window';
const DEMO_TYPE = 'wyardenMonitor.demo', REPLAY_TYPE = 'wyardenMonitor.replay', SCOPE_KEY = 'wyardenMonitor.scope';
const HUB_STATES = ['connecting', 'up', 'blocked', 'stopped'];
const THEMES_SETTING = 'wyardenMonitor.themes', THEME_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const RENAMED_THEMES = Object.freeze({ lcars: 'elbows' });
const TIME_SETTING = 'wyardenMonitor.timestamps';
const TIME_CHOICES = Object.freeze({ style: ['time-and-age', 'time', 'age', 'off'], clock: ['24-hour', '12-hour'], seconds: [true, false], timeZone: ['local', 'utc'] });
const ALERT_SETTING = 'wyardenMonitor.alerts';
const ALERT_CHOICES = Object.freeze({ waiting: [true, false], clash: [true, false], context: [true, false], failures: [true, false], done: [true, false] });
const REMOTE_SETTING = 'wyardenMonitor.remote';
const REMOTE_CHOICES = Object.freeze({ showHostSummary: [true, false] });
const PICKED = Object.freeze({
  bg: null, panel: null, line: null, ink: null, caption: null, muted: null, accent: null,
  cls: ['agent', 'subagent', 'tool', 'mcp', 'resource'], provider: ['claude', 'codex', 'grok', 'antigravity', 'gemini'], state: ['needs', 'failed', 'working', 'unclear', 'idle', 'done']
});
const HEX = /^#[0-9a-f]{6}$/i;
const REMOTE_LABELS = Object.freeze({ wsl: 'WSL', 'ssh-remote': 'SSH', 'dev-container': 'Container', 'attached-container': 'Container', codespaces: 'Codespaces', tunnel: 'Tunnel' });
const LABELS = Object.freeze({ claude: 'Claude Code', codex: 'Codex', grok: 'Grok Build', antigravity: 'Antigravity', gemini: 'Gemini CLI' });
const ENTOMATICA_TASK_STATES = new Set(['queued', 'starting', 'running', 'review', 'failed', 'done']);
const ENTOMATICA_ATTENTIONS = new Set(['working', 'idle', 'waiting']);
const MAX_ENTOMATICA_SESSIONS = 2048, MAX_ENTOMATICA_PROCS = 4096, MAX_ENTOMATICA_CLASHES = 256;
const known = (choices, key, value) => Object.hasOwn(choices, key) && choices[key].includes(value);
const validScope = scope => scope === C.ALL || scope === C.ELSEWHERE || (typeof scope === 'string' && /^[0-9a-f]{12}$/.test(scope));
const count = v => Number.isSafeInteger(v) && v >= 0;
const policy = nonce => `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'`;
const fillTemplate = (tpl, v) => tpl.split('{{csp}}').join(v.csp).split('{{nonce}}').join(v.nonce).split('{{base}}').join(v.base);

/** @param {any} ev @returns {Record<string, any> | null} */
function normalizeEntomaticaRecord(ev) {
  if (!ev || typeof ev !== 'object' || typeof ev.ev !== 'string') return null;
  const t = Number.isFinite(ev.t) ? ev.t : Date.now();
  const base = { ...ev, v: C.VERSION, src: 'entomatica', grade: 'exact', t };
  if (ev.ev === 'task.update' && ev.task && typeof ev.task === 'object') {
    const tk = ev.task;
    return {
      ...base,
      ...(typeof tk.title === 'string' && { title: tk.title.slice(0, 120) }),
      ...(typeof tk.model === 'string' && { model: tk.model.slice(0, 120) }),
      ...(typeof tk.effort === 'string' && { effort: tk.effort.slice(0, 120) }),
      ...(typeof tk.state === 'string' && ENTOMATICA_TASK_STATES.has(tk.state) && { taskState: tk.state }),
      ...(typeof tk.attention === 'string' && ENTOMATICA_ATTENTIONS.has(tk.attention) && { attention: tk.attention }),
      ...(typeof tk.line === 'string' && { line: tk.line.slice(0, 400) }),
      ...(typeof tk.branch === 'string' && { branch: tk.branch.slice(0, 200) }),
      ...(typeof tk.worktree === 'string' && { worktree: tk.worktree.slice(0, 400) }),
      ...(tk.parent !== undefined && tk.parent !== null && { parentTask: tk.parent }),
      ...(Array.isArray(tk.needs) && { needs: tk.needs.slice(0, 64) }),
      ...(typeof tk.grade === 'string' && { taskGrade: tk.grade.slice(0, 40) }),
      ...(tk.checks !== undefined && tk.checks !== null && { checks: tk.checks }),
      ...(tk.goal_mode !== undefined && { goalMode: Boolean(tk.goal_mode) }),
      ...(tk.swarm_mode !== undefined && { swarmMode: Boolean(tk.swarm_mode) })
    };
  }
  if ((ev.ev === 'process.start' || ev.ev === 'process.update' || ev.ev === 'process.end') && ev.proc && typeof ev.proc === 'object') {
    const p = ev.proc;
    if (typeof p.id !== 'string' || !p.id) return null;
    return {
      ...base,
      id: p.id.slice(0, 120),
      procKind: typeof p.kind === 'string' ? p.kind : 'other',
      pid: Number.isSafeInteger(p.pid) && p.pid >= 0 ? p.pid : null,
      program: typeof p.program === 'string' ? p.program.slice(0, 120) : '',
      doing: typeof p.doing === 'string' ? p.doing.slice(0, 400) : '',
      command: typeof p.command === 'string' ? p.command.slice(0, 1024) : '',
      shared: Boolean(p.shared),
      exit: Number.isSafeInteger(p.exit) ? p.exit : null
    };
  }
  if (ev.ev === 'clash.update') {
    const target = typeof ev.resourceTarget === 'string' ? ev.resourceTarget : typeof ev.resource_target === 'string' ? ev.resource_target : '';
    if (!target) return null;
    return {
      ...base,
      resource_target: target.slice(0, 400),
      ...(Array.isArray(ev.taskIds) && { task_ids: ev.taskIds.slice(0, 32) }),
      ...(ev.op === 'delete' && { resolved: true })
    };
  }
  return base;
}

function checkSetting({ key, value }) {
  return typeof key === 'string' && (known(TIME_CHOICES, key, value) || known(ALERT_CHOICES, key, value) || known(REMOTE_CHOICES, key, value)) ? { key, value } : null;
}

function checkThemeColours(message) {
  if (typeof message.theme !== 'string' || !THEME_ID.test(message.theme) || !C.isObject(message.colours)) return null;
  const out = {};
  for (const [key, value] of Object.entries(message.colours)) {
    if (!Object.hasOwn(PICKED, key)) return null;
    if (PICKED[key] === null) {
      if (typeof value !== 'string' || !HEX.test(value)) return null;
      out[key] = value.toLowerCase();
    } else {
      if (!C.isObject(value)) return null;
      out[key] = {};
      for (const [sub, colour] of Object.entries(value)) {
        if (!PICKED[key].includes(sub) || typeof colour !== 'string' || !HEX.test(colour)) return null;
        out[key][sub] = colour.toLowerCase();
      }
    }
  }
  return Object.keys(out).length ? { theme: message.theme, colours: out } : null;
}

function checkThemeEdit(message) {
  if (typeof message.theme !== 'string' || !THEME_ID.test(message.theme) || !C.isObject(message.colours)) return null;
  let text;
  try { text = JSON.stringify(message.colours); } catch { return null; }
  return text.length <= 16384 ? { theme: message.theme, colours: JSON.parse(text) } : null;
}

function cleanRemoteName(name) {
  const t = typeof name === 'string' ? name.trim() : '';
  return t && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(t) ? t.slice(0, 24) : '';
}
function remoteLabel(name) {
  const clean = cleanRemoteName(name), lower = clean.toLowerCase();
  return !clean ? '' : Object.hasOwn(REMOTE_LABELS, lower) ? REMOTE_LABELS[lower] : `Remote (${clean})`;
}
function cleanHostName(host) {
  const t = typeof host === 'string' ? host.trim() : '';
  return t && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(t) && !t.includes('..') ? t.slice(0, 64) : '';
}
function cleanHostInfo(info) {
  const clean = typeof info === 'string' ? C.cleanText(info, 48) : '';
  return /^[a-zA-Z0-9._/+ -]+$/.test(clean) ? clean : '';
}

class MonitorView {
  constructor(vscode, context, deps) {
    this.vscode = vscode; this.context = context; this.deps = deps;
    this.entomatica = deps?.entomatica || null;
    /** @type {Map<string, { boardId: string, taskId: string | number }>} */
    this.entomaticaSessions = new Map();
    /** @type {Set<string>} */
    this.entomaticaProcs = new Set();
    /** @type {Map<string, Array<string | number>>} */
    this.entomaticaClashes = new Map();
    this.panel = undefined; this.ready = false; this.workspaces = undefined; this.hubState = 'connecting'; this.pendingScope = false;
    this.thinking = createWatch({
      resolve: target => this.deps.client.resolve(target),
      session: id => deps.session?.('claude:' + id),
      record: (agent, id) => deps.record?.(agent, id),
      claudeRecord: (id, cwd) => deps.record?.('claude', id, cwd),
      subagentRecord: target => this.findSubagentRecord(target),
      readContent: readSession, read: thinking.readThinking, post: m => this.post(m), schedule: deps.schedule
    });
  }

  config(section) { return typeof this.vscode.workspace?.getConfiguration === 'function' ? this.vscode.workspace.getConfiguration(section) : null; }
  stopLookups() { this.callRead?.abort(); this.fileHistory?.abort(); this.thinking.stop(); }
  options() { return { enableScripts: true, retainContextWhenHidden: false, localResourceRoots: [this.vscode.Uri.joinPath(this.context.extensionUri, 'media')] }; }

  async show() {
    if (this.panel) return void this.panel.reveal(undefined, false);
    const vscode = this.vscode, column = vscode.ViewColumn.One;
    const panel = vscode.window.createWebviewPanel(VIEW_TYPE, '3D Monitor', column, this.options());
    this.adopt(panel);
    const monitorTab = tab => tab?.input instanceof vscode.TabInputWebview && [VIEW_TYPE, 'mainThreadWebview-' + VIEW_TYPE].includes(tab.input.viewType);
    const tabs = vscode.window.tabGroups;
    try {
      const active = () => this.panel === panel && tabs.activeTabGroup?.viewColumn === column && monitorTab(tabs.activeTabGroup.activeTab);
      if (!await this.waitForTab(panel, active) || !active()) throw new Error('the monitor editor could not be selected');
      await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
      if (!await this.waitForTab(panel, () => tabs.all.some(g => g.viewColumn !== column && g.tabs.some(monitorTab)))) {
        throw new Error('the editor did not move the monitor into a floating window');
      }
    } catch (e) {
      if (this.panel !== panel) return;
      panel.dispose();
      void vscode.window.showWarningMessage(`3D Monitor: ${e.message}.`);
    }
  }
  waitForTab(panel, check) {
    if (check()) return Promise.resolve(true);
    return new Promise(resolve => {
      const finish = v => { clearTimeout(timer); tabs.dispose(); groups.dispose(); closed.dispose(); resolve(v); };
      const changed = () => { if (check()) finish(true); };
      const tabs = this.vscode.window.tabGroups.onDidChangeTabs(changed);
      const groups = this.vscode.window.tabGroups.onDidChangeTabGroups(changed);
      const closed = panel.onDidDispose(() => finish(false));
      const timer = setTimeout(() => finish(false), 3000);
    });
  }
  restore(panel) {
    if (this.panel && this.panel !== panel) { panel.dispose(); this.panel.reveal(undefined, false); return; }
    this.adopt(panel);
  }
  adopt(panel) {
    this.panel = panel; this.ready = false; this.stopLookups();
    panel.webview.options = this.options();
    panel.webview.html = this.html(panel.webview);
    panel.webview.onDidReceiveMessage(m => { try { this.fromPage(m); } catch (e) { this.deps.log('page message: ' + e.message); } });
    panel.onDidChangeViewState(() => { if (!panel.visible) this.pause(); });
    panel.onDidDispose(() => { if (this.panel === panel) { this.panel = undefined; this.pause(); } });
  }
  /** @param {any} webview @param {boolean | { replay?: any }} [demo] */
  html(webview, demo = false) {
    const media = this.vscode.Uri.joinPath(this.context.extensionUri, 'media');
    const template = fs.readFileSync(path.join(this.context.extensionPath, 'media', 'page.html'), 'utf8');
    const nonce = crypto.randomBytes(18).toString('base64url'), base = webview.asWebviewUri(media).toString().replace(/\/+$/, '');
    const page = fillTemplate(template, { csp: policy(nonce), nonce, base });
    if (!demo) return page;
    const anchor = `<script nonce="${nonce}" src="${base}/page.js"></script>`;
    if (typeof demo === 'object' && demo.replay) {
      if (!page.includes(anchor)) throw new Error('the replay page cannot be made');
      const data = JSON.stringify(demo.replay).replace(/</g, '\\u003c');
      return page.replace(anchor, () => `<script type="application/json" id="replay-data">${data}</script>\n<script nonce="${nonce}" src="${base}/replay-host.js"></script>\n${anchor}`);
    }
    const inspection = fs.readFileSync(path.join(this.context.extensionPath, 'lib', 'inspection.js'), 'utf8');
    if (!page.includes(anchor) || /<\/script/i.test(inspection)) throw new Error('the demo page cannot be made');
    return page.replace(anchor, () => `<script nonce="${nonce}">window.WyInspection = (function () { const module = { exports: {} };\n${inspection}\nreturn module.exports; })();</script>\n` +
      `<script nonce="${nonce}" src="${base}/demo-scenario.js"></script>\n<script nonce="${nonce}" src="${base}/demo-host.js"></script>\n${anchor}`);
  }
  showDemo() {
    if (this.demoPanel) return void this.demoPanel.reveal(undefined, false);
    const panel = this.vscode.window.createWebviewPanel(DEMO_TYPE, '3D Monitor: Demo', this.vscode.ViewColumn.Active, this.options());
    this.demoPanel = panel;
    panel.webview.html = this.html(panel.webview, true);
    panel.onDidDispose(() => { if (this.demoPanel === panel) this.demoPanel = undefined; });
  }
  async pickReplay() {
    const vscode = this.vscode, live = typeof replay.liveSessionKeys === 'function' ? replay.liveSessionKeys() : new Set();
    for (const w of Array.isArray(this.workspaces?.waiting) ? this.workspaces.waiting : []) if (typeof w?.key === 'string') live.add(w.key);
    for (const c of Array.isArray(this.workspaces?.clashes) ? this.workspaces.clashes : []) {
      for (const k of Array.isArray(c?.sessions) ? c.sessions : []) if (typeof k === 'string') live.add(k);
    }
    const recent = await replay.listRecent({ live });
    if (!recent.length) return void vscode.window.showInformationMessage('3D Monitor: no ended session was found to replay.');
    const time = at => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    const items = recent.map(r => {
      const p = LABELS[r.agent] || 'Session';
      return { label: r.title || r.folder || p + ' session', description: [p, r.title && r.folder, 'ended ' + time(r.at)].filter(Boolean).join(' · '), entry: r };
    });
    const pick = await vscode.window.showQuickPick(items, { title: 'Replay a recent session', placeHolder: 'Ended sessions across providers, newest first', matchOnDescription: true });
    if (!pick) return;
    let read;
    try { read = await replay.readReplay(pick.entry.file, pick.entry.session, { agent: pick.entry.agent }); }
    catch (e) { return void vscode.window.showWarningMessage(`3D Monitor: the session could not be read (${e.message}).`); }
    if (!read.events.length) return void vscode.window.showInformationMessage('3D Monitor: that session made no tool calls to replay.');
    this.showReplay(pick.label, { ...read, agent: pick.entry.agent });
  }
  async importReplay() {
    const vscode = this.vscode;
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false, canSelectFiles: true, canSelectFolders: false,
      title: 'Import Redacted Wyarden Replay', openLabel: 'Import Replay', filters: { 'Wyarden Replay': ['json', 'wyarden-replay.json'] }
    });
    if (!Array.isArray(picked) || !picked.length) return;
    const uri = picked[0], file = typeof uri?.fsPath === 'string' ? uri.fsPath : '';
    if (!uri || (uri.scheme !== undefined && uri.scheme !== 'file') || !C.isLocalPath(file)) {
      return void vscode.window.showWarningMessage('3D Monitor: only local replay files can be imported.');
    }
    let bundle;
    try {
      const st = await fs.promises.lstat(file);
      if (!st.isFile()) throw new Error('not a regular file');
      if (st.size > replayExport.MAX_BYTES) throw new Error('replay file exceeds 32 MiB limit');
      const real = await C.localReal(file);
      if (!real) throw new Error('not a local file');
      bundle = replayExport.parseReplayBundle(await fs.promises.readFile(real, 'utf8'));
    } catch (e) {
      return void vscode.window.showWarningMessage(`3D Monitor: that replay file could not be imported (${e instanceof Error ? e.message : String(e)}).`);
    }
    if (!bundle.events.length) return void vscode.window.showInformationMessage('3D Monitor: that replay file contains no events.');
    const fallback = path.basename(file).replace(/\.wyarden-replay\.json$/i, '').replace(/\.json$/i, '') || 'Imported replay';
    return this.showReplay(bundle.title || fallback, { events: bundle.events, cut: Boolean(bundle.cut), ...(bundle.agent && { agent: bundle.agent }) });
  }
  async exportReplay(defaults, message) {
    const src = message?.bundle !== undefined ? message.bundle : null;
    if (message?.bundle !== undefined && (!C.isObject(src) || replayExport.hasForbiddenKeysDeep(src))) throw new Error('invalid replay bundle payload');
    const bundle = replayExport.buildBundle(Array.isArray(src?.events) ? src.events : defaults.events, {
      title: typeof src?.title === 'string' ? src.title : defaults.title,
      cut: typeof src?.cut === 'boolean' ? src.cut : defaults.cut,
      ...(typeof src?.agent === 'string' ? { agent: src.agent } : defaults.agent && { agent: defaults.agent })
    });
    const folders = typeof this.deps?.folders === 'function' ? this.deps.folders() : [];
    const saveDir = (typeof folders?.[0]?.path === 'string' && folders[0].path) || (C.isAbsolute(C.HOME) ? C.HOME : '');
    const defaultUri = saveDir && typeof this.vscode.Uri?.file === 'function' ? this.vscode.Uri.file(path.join(saveDir, replayExport.defaultFilename(bundle))) : undefined;
    const target = await this.vscode.window.showSaveDialog({
      ...(defaultUri && { defaultUri }), saveLabel: 'Export Redacted Replay', title: 'Export Redacted Wyarden Replay',
      filters: { 'Wyarden Replay': ['wyarden-replay.json', 'json'] }
    });
    if (!target) return null;
    if ((target.scheme !== undefined && target.scheme !== 'file') || typeof target.fsPath !== 'string' || !C.isLocalPath(target.fsPath) || await C.hasNetworkLink(target.fsPath)) {
      throw new Error('only local replay files can be saved');
    }
    let existing = null;
    try { existing = await fs.promises.lstat(target.fsPath); } catch (e) { if (/** @type {any} */ (e)?.code !== 'ENOENT') throw e; }
    if (existing && !existing.isFile()) throw new Error('target is not a regular file');
    await fs.promises.writeFile(target.fsPath, JSON.stringify(bundle, null, 2) + '\n', 'utf8');
    void this.vscode.window.showInformationMessage?.(`3D Monitor: exported redacted replay (${bundle.events.length} events).`);
    return target.fsPath;
  }
  showReplay(title, read) {
    const kind = this.vscode.window.activeColorTheme.kind, K = this.vscode.ColorThemeKind, config = this.config();
    const panel = this.vscode.window.createWebviewPanel(REPLAY_TYPE, '3D Monitor: Replay · ' + C.cleanText(title, 40), this.vscode.ViewColumn.Active, this.options());
    const cleanTitle = C.cleanText(title, 80), agent = typeof read?.agent === 'string' && C.AGENTS.includes(read.agent) ? read.agent : undefined;
    const events = Array.isArray(read?.events) ? read.events : [], cut = Boolean(read?.cut);
    panel.webview.html = this.html(panel.webview, { replay: {
      title: cleanTitle, events, cut, ...(agent && { agent }),
      kind: kind === K.Light || kind === K.HighContrastLight ? 'light' : 'dark', themes: config ? config.get(THEMES_SETTING, null) : null
    } });
    panel.webview.onDidReceiveMessage?.(m => {
      if (m && typeof m === 'object' && (m.v === undefined || m.v === C.VERSION) && m.type === 'exportReplay') {
        void this.exportReplay({ title: cleanTitle, cut, agent, events }, m).catch(e =>
          void this.vscode.window.showWarningMessage(`3D Monitor: the replay could not be exported (${e instanceof Error ? e.message : String(e)}).`));
      }
    });
    return panel;
  }
  pause() { this.stopLookups(); if (!this.ready) return; this.ready = false; this.deps.client.update({ scope: null }); }
  post(message) { if (this.panel && this.ready) void this.panel.webview.postMessage({ v: C.VERSION, ...message }); }
  own() { return C.windowKey(this.deps.folders().map(f => f.path)); }
  async focusWorkspace(key) {
    if (!validScope(key) || key === C.ALL || key === C.ELSEWHERE) return;
    if (this.workspaces?.list?.some(w => w.key === key)) {
      if (this.own() === key) return this.deps.focusWindow(true);
      if (await this.deps.client.act('focusWindow', { id: key }) === 'workspace') return;
    }
    throw new Error('the window closed or its monitor did not respond');
  }
  wanted() { const s = this.context.workspaceState.get(SCOPE_KEY); return validScope(s) ? s : C.ALL; }
  setScope(scope) {
    if (!validScope(scope)) return;
    this.stopLookups(); this.pendingScope = true;
    void this.context.workspaceState.update(SCOPE_KEY, scope);
    if (this.ready) this.deps.client.update({ scope });
    this.deps.onScope?.(scope);
  }
  currentScope() { const m = this.workspaces; return !this.pendingScope && m && validScope(m.scope) ? m.scope : this.wanted(); }

  fromPage(message) {
    if (!message || typeof message !== 'object' || message.v !== C.VERSION) return;
    const warn = (label, e) => void this.vscode.window.showWarningMessage(`3D Monitor: ${label} (${e.message}).`);
    if (message.type === 'ready') {
      this.stopLookups(); this.ready = true;
      this.sendLook(); this.sendThemes(); this.sendSettings(); this.sendHub(); this.sendWorkspaces();
      this.deps.client.update({ scope: this.wanted(), snapshot: true });
    } else if (message.type === 'demo') this.showDemo();
    else if (message.type === 'theme-edit') { const r = checkThemeEdit(message); if (r) this.editTheme(r).catch(e => warn('the theme setting could not be opened', e)); }
    else if (message.type === 'theme-colours') { const r = checkThemeColours(message); if (r) return this.changeThemes(() => this.setThemeColours(r)); }
    else if (message.type === 'theme-reset') { if (typeof message.theme === 'string' && THEME_ID.test(message.theme)) return this.changeThemes(() => this.resetTheme(message.theme)); }
    else if (message.type === 'setting') {
      const r = checkSetting(message);
      if (r) this.saveSetting(r).then(() => { if (r.key === 'showHostSummary') { this.sendSettings(); this.sendHub(); this.deps.onSettingChange?.(r); } })
        .catch(e => warn('the setting could not be saved', e));
    } else if (message.type === 'settings-open') this.openSettings().catch(e => warn('the settings could not be opened', e));
    else if (message.type === 'scope') this.setScope(message.scope);
    else if (message.type === 'focusWorkspace' && this.ready) {
      return this.focusWorkspace(message.scope).catch(e => warn('could not focus the workspace', e));
    }
    else if (message.type === 'call-details') {
      const r = callRequest(message); this.callRead?.abort();
      if (r && this.ready) { this.callRead = new AbortController(); return this.showCall(r, this.callRead.signal); }
    } else if (message.type === 'file-history') {
      this.fileHistory?.abort();
      if (this.ready && typeof message.target === 'string' && message.target.startsWith('r:') && message.target.length <= 1200 && Number.isSafeInteger(message.request)) {
        this.fileHistory = new AbortController();
        return this.showFileHistory(message.target, message.request, this.fileHistory.signal);
      }
    } else if (message.type === 'thinking') {
      const r = checkThinking(message);
      if (!r) return;
      if (r.target && this.ready) this.thinking.watch(r.target.id, message.content === true, message.immediate === true); else this.thinking.stop();
    } else if (message.type === 'session-older') { if (this.ready) void this.thinking.older(); }
    else if (message.type === 'act') {
      const r = actions.checkAct(message);
      if (!r) return;
      if (r.action === 'focus') {
        const running = this.runFocusAction(r);
        running.catch(e => warn('that could not be shown', e));
        if (typeof this.vscode.window.setStatusBarMessage === 'function') {
          this.vscode.window.setStatusBarMessage('$(sync~spin) 3D Monitor: looking for the session…', running.then(() => undefined, () => undefined));
        }
      } else this.runOpenAction(r).catch(e => warn('that could not be opened', e));
    }
  }

  isEntomaticaConnected() {
    const adapter = this.deps?.entomatica || this.entomatica;
    if (!adapter) return false;
    return adapter.state === undefined || adapter.state === 'connected';
  }
  /**
   * Extract Entomatica board/task/agent/file metadata from a monitor node id.
   * @param {string} id
   * @returns {{ boardId: string, taskId: string | number, agentId?: string, filePath?: string } | null}
   */
  entomaticaTargetOf(id) {
    if (typeof id !== 'string') return null;
    const m = /^([asr]):([a-z]+):([^:]+)(?::([\s\S]*))?$/.exec(id);
    if (!m) return null;
    const [, prefix, , session, rest = ''] = m;
    let mapped = this.entomaticaSessions.get(session) || null;
    if (!mapped && session.startsWith('ent-')) {
      const body = session.slice(4), dash = body.lastIndexOf('-');
      if (dash > 0 && dash < body.length - 1) {
        const rawTask = body.slice(dash + 1);
        mapped = { boardId: body.slice(0, dash), taskId: /^\d+$/.test(rawTask) ? Number(rawTask) : rawTask };
      }
    }
    if (!mapped) return null;
    if (prefix === 'a') return { boardId: mapped.boardId, taskId: mapped.taskId };
    if (prefix === 's') return { boardId: mapped.boardId, taskId: mapped.taskId, ...(rest && { agentId: rest }) };
    if (prefix === 'r') {
      if (rest.startsWith('file:') && rest.length > 5) return { boardId: mapped.boardId, taskId: mapped.taskId, filePath: rest.slice(5) };
      if (rest.startsWith('outside:') && rest.length > 8) return { boardId: mapped.boardId, taskId: mapped.taskId, filePath: rest.slice(8) };
    }
    return null;
  }
  async runFocusAction(r) {
    if (this.isEntomaticaConnected()) {
      const ent = this.entomaticaTargetOf(r.target.id);
      if (ent && !ent.filePath) {
        const adapter = this.deps?.entomatica || this.entomatica;
        if (adapter && typeof adapter.focusSession === 'function') {
          try {
            const res = typeof adapter.request === 'function'
              ? await adapter.focusSession({ board_id: ent.boardId, task_id: ent.taskId, ...(ent.agentId && { agent_id: ent.agentId }) })
              : await adapter.focusSession(ent.boardId, ent.taskId, ent.agentId);
            if (res !== false && res?.ok !== false && res?.focused !== false) return res;
          } catch (e) {
            this.deps?.log?.('entomatica focusSession: ' + (e instanceof Error ? e.message : String(e)));
          }
        }
      }
    }
    return actions.focus(this.vscode, this.actionDeps(), r);
  }
  async runOpenAction(r) {
    if (this.isEntomaticaConnected()) {
      const ent = this.entomaticaTargetOf(r.target.id);
      if (ent && ent.filePath) {
        const filePath = r.member && ent.filePath.endsWith('/') ? ent.filePath + r.member : ent.filePath;
        try {
          const res = await this.focusEntomaticaFile(ent.boardId, ent.taskId, filePath, 'open');
          if (res && res !== false && res.ok !== false && res.focused !== false) return res;
        } catch (e) {
          this.deps?.log?.('entomatica focusFile: ' + (e instanceof Error ? e.message : String(e)));
        }
      }
    }
    return actions.open(this.vscode, this.actionDeps(), r);
  }
  /**
   * Translate and forward live Entomatica Bus v2 events into the monitor webview.
   * @param {any} input
   */
  fromEntomaticaEvent(input) {
    const items = Array.isArray(input) ? input : [input];
    const records = [];
    let slotDirty = false;
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      if (typeof raw.session === 'string' && raw.session && typeof raw.boardId === 'string' && raw.boardId && raw.taskId !== undefined && raw.taskId !== null) {
        this.entomaticaSessions.delete(raw.session);
        this.entomaticaSessions.set(raw.session, { boardId: raw.boardId, taskId: raw.taskId });
        while (this.entomaticaSessions.size > MAX_ENTOMATICA_SESSIONS) {
          this.entomaticaSessions.delete(this.entomaticaSessions.keys().next().value);
        }
      }
      if (raw.ev === 'process.start' || raw.ev === 'process.update' || raw.ev === 'process.end') {
        const pid = raw.proc?.id ?? raw.id;
        if (typeof pid === 'string' && pid) {
          const pk = `${raw.boardId || 'default'}:${raw.taskId ?? ''}:${pid}`;
          if (raw.ev === 'process.end' || raw.op === 'delete') {
            if (this.entomaticaProcs.delete(pk)) slotDirty = true;
          } else if (!this.entomaticaProcs.has(pk)) {
            this.entomaticaProcs.add(pk);
            while (this.entomaticaProcs.size > MAX_ENTOMATICA_PROCS) {
              this.entomaticaProcs.delete(this.entomaticaProcs.values().next().value);
            }
            slotDirty = true;
          }
        }
      } else if (raw.ev === 'clash.update') {
        const target = typeof raw.resourceTarget === 'string' ? raw.resourceTarget : typeof raw.resource_target === 'string' ? raw.resource_target : '';
        if (target) {
          const ck = `${raw.boardId || 'default'}:${target}`;
          if (raw.op === 'delete' || raw.resolved === true) this.entomaticaClashes.delete(ck);
          else {
            const ids = Array.isArray(raw.taskIds) ? raw.taskIds : Array.isArray(raw.task_ids) ? raw.task_ids : [];
            this.entomaticaClashes.delete(ck);
            this.entomaticaClashes.set(ck, ids.slice(0, 32));
            while (this.entomaticaClashes.size > MAX_ENTOMATICA_CLASHES) {
              this.entomaticaClashes.delete(this.entomaticaClashes.keys().next().value);
            }
          }
          slotDirty = true;
        }
      }
      const rec = normalizeEntomaticaRecord(raw);
      if (rec) records.push(rec);
    }
    if (records.length) this.fromHub({ type: 'records', scope: this.currentScope(), records });
    if (slotDirty && this.isEntomaticaConnected()) this.publishEntomaticaSlotsFromWorkspaces();
  }

  async showCall(request, signal) {
    let details = {};
    try {
      const { agent, session, sub } = request, key = `${agent}:${session}`, id = sub ? `s:${key}:${sub}` : `a:${key}`;
      if (this.isEntomaticaConnected()) {
        const ent = this.entomaticaTargetOf(id);
        if (ent) {
          try {
            const res = await this.inspectEntomatica('tool', { boardId: ent.boardId, taskId: ent.taskId, callId: request.call });
            if (signal.aborted) return;
            if (res && typeof res === 'object') {
              const out = {
                ...(res.input !== undefined && { input: res.input }),
                ...(res.output !== undefined && { output: res.output }),
                ...(typeof res.diff === 'string' && { diff: res.diff }),
                ...(typeof res.summary === 'string' && res.output === undefined && { output: res.summary })
              };
              if (Object.keys(out).length) {
                this.post({ type: 'call-details', request: request.request, ...out });
                return;
              }
            }
          } catch {}
        }
      }
      const target = await this.deps.client.resolve({ class: sub ? 'subagent' : 'agent', id });
      if (signal.aborted) return;
      if (target?.kind === (sub ? 'subagent' : 'session') && target.agent === agent && target.session === session && target.sub === sub) {
        const watched = sub && this.thinking.childRecord(id);
        let record = watched || (sub ? await this.findSubagentRecord(target) : { file: await this.findSessionFile(target) });
        if (record?.file && !signal.aborted) {
          details = await readCall(record.file, { ...request, ...record }, signal);
          if (!signal.aborted && (details.input === undefined || (request.finished && details.output === undefined))) {
            await delay(400, undefined, { signal });
            if (watched) record = await this.findSubagentRecord(target) || watched;
            if (!signal.aborted) details = { ...details, ...await readCall(record.file, { ...request, ...record }, signal) };
          }
        }
      }
    } catch {}
    if (!signal.aborted) this.post({ type: 'call-details', request: request.request, ...details });
  }
  async findSessionFile({ agent, session, cwd }) {
    const t = agent === 'claude' ? this.deps.session?.('claude:' + session)?.transcript : undefined;
    return t || (await this.deps.record?.(agent, session, cwd))?.file;
  }
  async findSubagentRecord(target) {
    return subagentRecord(target, target.agent === 'claude' ? await this.findSessionFile(target) : undefined, (a, id) => this.deps.record?.(a, id));
  }
  async showFileHistory(id, request, signal) {
    let edits = null;
    try {
      if (this.isEntomaticaConnected()) {
        const ent = this.entomaticaTargetOf(id);
        if (ent && ent.filePath) {
          try {
            const res = await this.inspectEntomatica('file-diff', { boardId: ent.boardId, taskId: ent.taskId, path: ent.filePath });
            if (signal.aborted) return;
            if (res && typeof res === 'object') {
              if (Array.isArray(res.edits)) edits = res.edits;
              else if (typeof res.diff === 'string' && res.diff) {
                edits = [{ label: 'Diff', diff: res.diff, ...(Number.isFinite(res.at) && { at: res.at }) }];
              }
              if (edits !== null) {
                this.post({ type: 'file-history', request, edits });
                return;
              }
            }
          } catch {}
        }
      }
      await delay(400, undefined, { signal });
      const target = await this.deps.client.resolve({ class: 'file-history', id });
      if (!signal.aborted && target?.kind === 'file-history') {
        const file = await this.findSessionFile(target);
        if (file && !signal.aborted) edits = await readFileHistory(file, target, signal);
      }
    } catch {}
    if (!signal.aborted) this.post({ type: 'file-history', request, edits });
  }

  actionDeps() {
    const { client, folders, session, ancestors, hostPid, focusWindow, showCommand, record } = this.deps;
    return {
      resolve: t => client.resolve(t), folders: () => folders().map(f => f.path),
      session: session || (() => null), ancestors, hostPid, focusWindow, showCommand, record,
      viewColumn: this.vscode.ViewColumn.One, elsewhere: client.act && ((action, target) => client.act(action, target))
    };
  }
  async fromPeer(message) {
    const { client } = this.deps;
    let result;
    try {
      if (message.action === 'focusWindow') {
        const key = message.target?.id;
        if (key && key === this.own() && await client.claim(message.id) && key === this.own()) {
          await this.deps.focusWindow(true);
          result = 'workspace';
        }
      } else {
        const wsOnly = message.action === 'workspace';
        const request = actions.checkAct(wsOnly ? { ...message, action: 'focus' } : message);
        if (request) {
          const deps = Object.assign(this.actionDeps(), { elsewhere: undefined, workspaceOnly: wsOnly, claim: () => client.claim(message.id) });
          result = await actions[request.action](this.vscode, deps, request);
        }
      }
    } catch { result = 'failed'; }
    await client.actionDone(message.id, result);
  }

  fromHub(message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'records') this.post({ type: 'records', scope: message.scope, records: message.records });
    else if (message.type === 'workspaces') {
      this.workspaces = message;
      const wanted = this.wanted(), listed = wanted === C.ALL || wanted === C.ELSEWHERE || (Array.isArray(message.list) && message.list.some(w => w?.key === wanted));
      if (message.scope === null || message.scope === wanted || !listed) this.pendingScope = false;
      this.sendWorkspaces();
      if (this.isEntomaticaConnected()) this.publishEntomaticaSlotsFromWorkspaces();
    } else if (message.type === 'action') void this.fromPeer(message);
  }
  setHubState(state) {
    this.hubState = HUB_STATES.includes(state) ? state : 'connecting';
    if (this.hubState !== 'up') this.workspaces = undefined;
    this.sendHub();
    if (this.hubState === 'up' && this.ready) this.deps.client.update({ scope: this.wanted(), snapshot: true });
  }
  sendWorkspaces() {
    const m = this.workspaces;
    if (!m) return;
    const here = [...new Set([this.own(), ...this.deps.folders().map(f => C.wsKey(f.path))].filter(Boolean))];
    const msg = {
      type: 'workspaces', list: m.list, hidden: m.hidden, scope: m.scope, here,
      ...(m.canFocusWindow === true && { canFocusWindow: true }),
      ...(m.idleByScope && { idleByScope: Object.fromEntries(Object.entries(m.idleByScope).filter(([k, v]) => validScope(k) && count(v))) }),
      ...(Number.isFinite(m.total) && { total: m.total }), ...(Number.isFinite(m.totalNeeds) && { totalNeeds: m.totalNeeds }),
      ...(typeof m.watching === 'boolean' && { watching: m.watching }),
      ...(validScope(m.own) && m.own !== C.ALL && m.own !== C.ELSEWHERE && { own: m.own }),
      ...(m.elsewhere && typeof m.elsewhere === 'object' && count(m.elsewhere.sessions) && count(m.elsewhere.needs) && { elsewhere: { sessions: m.elsewhere.sessions, needs: m.elsewhere.needs } })
    };
    this.post(msg);
  }
  figures() {
    const m = this.workspaces, list = Array.isArray(m?.list) ? m.list : [];
    const sum = k => list.reduce((n, w) => n + (Number.isFinite(w[k]) ? w[k] : 0), 0);
    return {
      windows: list.length,
      sessions: Number.isFinite(m?.total) ? m.total : sum('sessions'),
      needs: Number.isFinite(m?.totalNeeds) ? m.totalNeeds : sum('needs'),
      counted: !!m && (typeof m.watching === 'boolean' ? m.watching : this.ready)
    };
  }
  readBooleanSetting(section, key, fallback) {
    const getCfg = this.vscode?.workspace?.getConfiguration;
    if (typeof getCfg !== 'function') return fallback;
    const direct = getCfg.call(this.vscode.workspace, section)?.get?.(key);
    if (typeof direct === 'boolean') return direct;
    const full = getCfg.call(this.vscode.workspace)?.get?.(`${section}.${key}`);
    return typeof full === 'boolean' ? full : fallback;
  }
  alertPreferences() {
    return Object.fromEntries(Object.keys(ALERT_CHOICES).map(k => [k, MonitorView.prototype.readBooleanSetting.call(this, ALERT_SETTING, k, false)]));
  }
  showHostSummary() {
    return typeof this.deps?.showHostSummary === 'function' ? this.deps.showHostSummary() !== false : MonitorView.prototype.readBooleanSetting.call(this, REMOTE_SETTING, 'showHostSummary', true);
  }
  /** @param {string} [scopeOverride] */
  alertCounters(scopeOverride) {
    const scope = validScope(scopeOverride) ? scopeOverride : this.currentScope(), m = this.workspaces;
    if (!m) return { scope, failing: 0, highContext: 0, maxContextPct: 0 };
    const ac = m.alertCounts;
    if (ac && typeof ac === 'object') {
      const bucket = scope === C.ALL ? ac.all : scope === C.ELSEWHERE ? ac.elsewhere : ac.byWorkspace?.[scope];
      if (bucket && typeof bucket === 'object') {
        return { scope, failing: count(bucket.failing) ? bucket.failing : 0, highContext: count(bucket.highContext) ? bucket.highContext : 0, maxContextPct: count(bucket.maxContextPct) ? bucket.maxContextPct : 0 };
      }
      if (scope !== C.ALL && scope !== C.ELSEWHERE && ac.byWorkspace && typeof ac.byWorkspace === 'object') return { scope, failing: 0, highContext: 0, maxContextPct: 0 };
    }
    const inScope = e => !!e && typeof e === 'object' && (scope === C.ALL || (scope === C.ELSEWHERE ? !(Array.isArray(e.owners) && e.owners.length) : Array.isArray(e.owners) && e.owners.includes(scope)));
    const failing = Array.isArray(m.failing) ? m.failing.filter(inScope).length : 0;
    const highList = Array.isArray(m.highContext) ? m.highContext.filter(inScope) : [];
    const maxContextPct = highList.reduce((best, h) => Math.max(best, Number.isFinite(h.pct) ? Math.round(h.pct) : (Number.isFinite(h.context) && Number.isFinite(h.contextMax) && h.contextMax > 0 ? Math.round(h.context * 100 / h.contextMax) : 0)), 0);
    return { scope, failing, highContext: highList.length, maxContextPct };
  }
  hostSummary() {
    const remoteName = cleanRemoteName(this.deps?.remoteName), f = this.figures();
    return {
      enabled: this.showHostSummary(), hubHost: cleanHostName(this.deps?.hubHost), remoteName,
      label: remoteName ? remoteLabel(remoteName) : '', role: this.deps?.client?.role === 'hub' ? 'hub' : 'client',
      workspaces: f.windows, sessions: f.counted ? f.sessions : null, hostInfo: cleanHostInfo(this.deps?.hostInfo)
    };
  }
  sendHub() {
    const remote = cleanRemoteName(this.deps.remoteName), label = remote ? remoteLabel(remote) : '', s = this.hostSummary();
    const hostSummary = s.enabled && (s.hubHost || s.hostInfo) ? {
      role: s.role, workspaces: s.workspaces, ...(s.hubHost && { hubHost: s.hubHost }),
      ...(s.remoteName && { remoteName: s.remoteName }), ...(s.label && { label: s.label }), ...(s.hostInfo && { hostInfo: s.hostInfo })
    } : null;
    this.post({ type: 'hub', state: this.hubState, role: this.deps.client.role || 'client', collectors: this.deps.collectors(),
      ...(label && { hostEnv: { remote, label } }), ...(hostSummary && { hostSummary }) });
  }
  sendLook() {
    const kind = this.vscode.window.activeColorTheme.kind, K = this.vscode.ColorThemeKind;
    this.post({ type: 'look', kind: kind === K.Light || kind === K.HighContrastLight ? 'light' : 'dark' });
  }
  sendThemes() {
    const themes = this.vscode?.workspace?.getConfiguration?.()?.get(THEMES_SETTING, null) ?? null;
    const adapter = this.deps?.entomatica || this.entomatica;
    let entomaticaTokens = null;
    if (adapter && typeof adapter.themeTokens === 'function') {
      try { const v = adapter.themeTokens(); if (C.isObject(v)) entomaticaTokens = v; } catch {}
    }
    this.post({ type: 'themes', themes, ...(entomaticaTokens && { entomaticaTokens }) });
  }
  /**
   * Focus a session via Entomatica Bus v2 first; fall back to actions.js only if unavailable.
   * @param {string} boardId
   * @param {string | number} taskId
   * @param {string} [agentId]
   */
  async focusEntomaticaSession(boardId, taskId, agentId) {
    const adapter = this.deps?.entomatica || this.entomatica;
    if (adapter && typeof adapter.focusSession === 'function') {
      try {
        const res = typeof adapter.request === 'function'
          ? await adapter.focusSession({ board_id: boardId, task_id: taskId, ...(agentId && { agent_id: agentId }) })
          : await adapter.focusSession(boardId, taskId, agentId);
        if (res !== false && res?.ok !== false && res?.focused !== false) return { source: 'entomatica', result: res };
      } catch (e) {
        this.deps?.log?.('entomatica focusSession: ' + (e instanceof Error ? e.message : String(e)));
      }
    }
    const rawId = typeof taskId === 'string' || typeof taskId === 'number' ? String(taskId) : '';
    if (!rawId) return { source: 'unavailable', result: null };
    const id = rawId.startsWith('a:') || rawId.startsWith('s:') ? rawId : (agentId ? `s:${rawId}:${agentId}` : `a:${rawId}`);
    const cls = id.startsWith('s:') ? 'subagent' : 'agent';
    const request = actions.checkAct({ action: 'focus', target: { class: cls, id } });
    if (!request) return { source: 'unavailable', result: null };
    const result = await actions.focus(this.vscode, this.actionDeps(), request);
    return { source: 'actions', result };
  }
  /**
   * Focus a file or diff via Entomatica Bus v2 when available.
   * @param {string} boardId
   * @param {string | number} taskId
   * @param {string} filePath
   * @param {'diff' | 'open'} [mode]
   */
  async focusEntomaticaFile(boardId, taskId, filePath, mode) {
    const adapter = this.deps?.entomatica || this.entomatica;
    if (!adapter || typeof adapter.focusFile !== 'function') return null;
    const safeMode = mode === 'diff' ? 'diff' : 'open';
    return typeof adapter.request === 'function'
      ? adapter.focusFile({ board_id: boardId, task_id: taskId, path: filePath, mode: safeMode })
      : adapter.focusFile(boardId, taskId, filePath, safeMode);
  }
  /**
   * Pull-only on-demand inspector dispatch via Entomatica Bus v2 (never caches transcripts).
   * @param {'conversation' | 'terminal' | 'tool' | 'file-diff' | 'fileDiff' | 'file_diff'} kind
   * @param {Record<string, any>} [params]
   */
  async inspectEntomatica(kind, params = {}) {
    const adapter = this.deps?.entomatica || this.entomatica;
    if (!adapter) return null;
    const p = C.isObject(params) ? params : {};
    const busStyle = typeof adapter.request === 'function';
    if (kind === 'conversation' && typeof adapter.inspectConversation === 'function') {
      return busStyle
        ? adapter.inspectConversation({ board_id: p.boardId, task_id: p.taskId, ...(p.agentId && { agent_id: p.agentId }), ...(p.cursor !== undefined && { cursor: p.cursor }), ...(p.limit !== undefined && { limit: p.limit }) })
        : adapter.inspectConversation(p.boardId, p.taskId, p.agentId, p.cursor, p.limit);
    }
    if (kind === 'terminal' && typeof adapter.inspectTerminal === 'function') {
      return busStyle
        ? adapter.inspectTerminal({ board_id: p.boardId, task_id: p.taskId, ...(p.lines !== undefined && { lines: p.lines }) })
        : adapter.inspectTerminal(p.boardId, p.taskId, p.lines);
    }
    if (kind === 'tool' && typeof adapter.inspectTool === 'function') {
      return busStyle
        ? adapter.inspectTool({ board_id: p.boardId, task_id: p.taskId, call_id: p.callId })
        : adapter.inspectTool(p.boardId, p.taskId, p.callId);
    }
    if ((kind === 'file-diff' || kind === 'fileDiff' || kind === 'file_diff') && typeof adapter.inspectFileDiff === 'function') {
      return busStyle
        ? adapter.inspectFileDiff({ board_id: p.boardId, task_id: p.taskId, path: p.path })
        : adapter.inspectFileDiff(p.boardId, p.taskId, p.path);
    }
    return null;
  }
  publishEntomaticaSlotsFromWorkspaces() {
    const m = this.workspaces;
    const idle = count(m?.idleByScope?.[C.ALL]) ? m.idleByScope[C.ALL] : 0;
    const wait = count(m?.totalNeeds) ? m.totalNeeds : (Array.isArray(m?.waiting) ? m.waiting.length : 0);
    const hubClashes = count(m?.alertCounts?.all?.clashes) ? m.alertCounts.all.clashes : (Array.isArray(m?.clashes) ? m.clashes.length : 0);
    const clash = Math.max(hubClashes, this.entomaticaClashes.size);
    const seen = new Set();
    /** @type {Array<{ taskId: string, label: string, kind: string }>} */
    const cardBadges = [];
    const addClashBadge = rawTaskId => {
      const tid = String(rawTaskId ?? '').trim();
      if (!tid || seen.has(tid)) return;
      seen.add(tid);
      cardBadges.push({ taskId: tid, label: 'clash', kind: 'clash' });
    };
    for (const ids of this.entomaticaClashes.values()) for (const tid of ids) addClashBadge(tid);
    for (const c of Array.isArray(m?.clashes) ? m.clashes : []) {
      for (const sk of Array.isArray(c?.sessions) ? c.sessions : []) {
        const ent = this.entomaticaTargetOf('a:' + sk);
        if (ent) addClashBadge(ent.taskId);
      }
    }
    return this.publishEntomaticaSlots({ idle, wait, clash, procs: this.entomaticaProcs.size, cardBadges });
  }
  /**
   * Publish declarative bar.pill (status-pill) and card.badge (clash-badge) slot payloads.
   * @param {{ idle?: number, wait?: number, waiting?: number, clash?: number, clashes?: number, procs?: number, cardBadges?: Array<{ taskId: string, label: string, kind?: string }> }} [summary]
   */
  publishEntomaticaSlots(summary) {
    const adapter = this.deps?.entomatica || this.entomatica;
    if (!adapter || typeof adapter.updateSlot !== 'function') return false;
    const s = C.isObject(summary) ? summary : {};
    const num = v => (count(v) ? v : 0);
    const cleanSlotText = (v, max) => C.cleanText(typeof v === 'string' ? v.replace(/[<>]/g, '') : '', max);
    const idle = num(s.idle), wait = num(s.wait ?? s.waiting), clash = num(s.clash ?? s.clashes), procs = num(s.procs);
    const parts = ['3D'];
    if (idle > 0) parts.push(`${idle} idle`);
    if (wait > 0) parts.push(`${wait} wait`);
    if (clash > 0) parts.push(`${clash} clash`);
    if (procs > 0) parts.push(`${procs} procs`);
    void Promise.resolve(adapter.updateSlot('status-pill', {
      mount: 'bar.pill', text: cleanSlotText(parts.join(' · '), 120), idle, wait, clash, procs
    })).catch(() => {});
    const badges = [];
    for (const b of Array.isArray(s.cardBadges) ? s.cardBadges : []) {
      if (!C.isObject(b) || typeof b.taskId !== 'string' || !b.taskId) continue;
      const label = cleanSlotText(b.label, 48);
      if (!label) continue;
      const kind = typeof b.kind === 'string' && /^[a-z0-9-]{1,24}$/.test(b.kind) ? b.kind : 'info';
      badges.push({ taskId: cleanSlotText(b.taskId, 128), label, kind });
      if (badges.length >= 64) break;
    }
    void Promise.resolve(adapter.updateSlot('clash-badge', {
      mount: 'card.badge', clash, badges
    })).catch(() => {});
    return true;
  }
  sendSettings() {
    const cfg = typeof this.vscode?.workspace?.getConfiguration === 'function' ? this.vscode.workspace.getConfiguration() : null;
    const read = (sec, choices) => Object.fromEntries(Object.entries(choices).flatMap(([k, among]) => { const v = cfg?.get(`${sec}.${k}`); return among.includes(v) ? [[k, v]] : []; }));
    const remote = read(REMOTE_SETTING, REMOTE_CHOICES);
    this.post({ type: 'settings', timestamps: read(TIME_SETTING, TIME_CHOICES), alerts: read(ALERT_SETTING, ALERT_CHOICES), ...(Object.keys(remote).length && { remote }) });
  }
  async saveSetting({ key, value }) {
    const sec = Object.hasOwn(ALERT_CHOICES, key) ? ALERT_SETTING : Object.hasOwn(REMOTE_CHOICES, key) ? REMOTE_SETTING : TIME_SETTING;
    await this.vscode.workspace.getConfiguration().update(`${sec}.${key}`, value, this.vscode.ConfigurationTarget.Global);
  }
  async openSettings() {
    await this.vscode.commands.executeCommand('workbench.action.openSettings', '@ext:' + (this.context.extension?.id || 'r-spring.wyarden-monitor-3d'));
  }
  ownThemes() { const m = this.vscode.workspace.getConfiguration().inspect(THEMES_SETTING)?.globalValue; return C.isObject(m) ? m : {}; }
  changeThemes(change) {
    this.themeChange = (this.themeChange || Promise.resolve()).then(change).catch(e => {
      void this.vscode.window.showWarningMessage(`3D Monitor: the theme could not be saved (${e.message}).`);
      this.sendThemes();
    });
    return this.themeChange;
  }
  async setThemeColours({ theme, colours }) {
    const all = this.ownThemes(), had = Object.hasOwn(all, theme) && C.isObject(all[theme]) ? all[theme] : {}, entry = { ...had };
    for (const [k, v] of Object.entries(colours)) entry[k] = typeof v === 'string' ? v : { ...(C.isObject(had[k]) ? had[k] : {}), ...v };
    await this.vscode.workspace.getConfiguration().update(THEMES_SETTING, { ...all, [theme]: entry }, this.vscode.ConfigurationTarget.Global);
  }
  async renameOldThemes() {
    const cfg = this.config();
    if (!cfg || typeof cfg.inspect !== 'function') return;
    const all = this.ownThemes();
    let moved = false;
    const out = Object.entries(all).map(([id, entry]) => {
      const now = Object.hasOwn(RENAMED_THEMES, id) && !Object.hasOwn(all, RENAMED_THEMES[id]) ? RENAMED_THEMES[id] : id;
      const base = C.isObject(entry) && typeof entry.base === 'string' && Object.hasOwn(RENAMED_THEMES, entry.base) ? RENAMED_THEMES[entry.base] : null;
      if (now !== id || base) moved = true;
      return [now, base ? { ...entry, base } : entry];
    });
    if (moved) await cfg.update(THEMES_SETTING, Object.fromEntries(out), this.vscode.ConfigurationTarget.Global);
  }
  async resetTheme(theme) {
    if (!Object.hasOwn(this.ownThemes(), theme)) return;
    const go = await this.vscode.window.showWarningMessage('Reset this theme to the colours it came with?', { modal: true, detail: `Your colours for "${theme}" are taken out of your settings.` }, 'Reset');
    if (go !== 'Reset') return;
    const rest = { ...this.ownThemes() };
    delete rest[theme];
    await this.vscode.workspace.getConfiguration().update(THEMES_SETTING, Object.keys(rest).length ? rest : undefined, this.vscode.ConfigurationTarget.Global);
  }
  async editTheme({ theme, colours }) {
    const seed = (this.themeChange || Promise.resolve()).then(async () => {
      const cfg = this.vscode.workspace.getConfiguration(), all = this.ownThemes();
      if (!Object.hasOwn(all, theme)) await cfg.update(THEMES_SETTING, { ...all, [theme]: colours }, this.vscode.ConfigurationTarget.Global);
    });
    this.themeChange = seed.catch(() => {});
    await seed;
    try { await this.vscode.commands.executeCommand('workbench.action.openSettingsJson', { revealSetting: { key: THEMES_SETTING, edit: true } }); }
    catch { await this.vscode.commands.executeCommand('workbench.action.openSettingsJson'); }
  }
}

module.exports = {
  MonitorView, VIEW_TYPE, LEGACY_VIEW_TYPE, SCOPE_KEY, THEMES_SETTING, RENAMED_THEMES,
  TIME_SETTING, TIME_CHOICES, ALERT_SETTING, ALERT_CHOICES, REMOTE_SETTING, REMOTE_CHOICES,
  policy, fillTemplate, validScope, checkThemeEdit, checkThemeColours, checkSetting,
  remoteLabel, cleanHostName, cleanHostInfo
};
