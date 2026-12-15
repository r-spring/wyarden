// @ts-check
/* Wyarden 3D monitor: the floating editor window.
 *
 * One webview panel per window. This file builds its HTML from media/page.html, sets the content
 * security policy, and carries messages both ways: records, workspaces and hub state to the page;
 * the chosen scope, a selection and a request to open something, or to show a session, from the page.
 * It also tells the page the editor's light or dark and the owner's setting wyardenMonitor.themes, keeps in that
 * setting a colour chosen in the page's pickers, and opens it when the page asks ("Open settings file…").
 * The selected session's thinking goes to this page only (lib/thinking-watch.js).
 *
 * A hidden tab has no page (VS Code destroys it), so while the tab is hidden the window asks the
 * hub for no scope and receives no records. When the page loads again it says "ready" and gets a
 * fresh snapshot.
 *
 * `vscode` is passed in, so this file can be loaded and tested without an editor.
 */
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

const LEGACY_VIEW_TYPE = 'wyardenMonitor.view';
const VIEW_TYPE = 'wyardenMonitor.window';
const DEMO_TYPE = 'wyardenMonitor.demo';
const REPLAY_TYPE = 'wyardenMonitor.replay';
const SCOPE_KEY = 'wyardenMonitor.scope';
const HUB_STATES = ['connecting', 'up', 'blocked', 'stopped'];
const THEMES_SETTING = 'wyardenMonitor.themes';
const THEME_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Ids a shipped theme had before, and the id it has now (media/themes.js RENAMED says the same to the page): the owner's
    colours under an old id are moved to the new one (renameOldThemes). */
const RENAMED_THEMES = Object.freeze({ lcars: 'elbows' });
/** How the page writes times: each setting under wyardenMonitor.timestamps and its choices (media/nav.js TIME_CHOICES). */
const TIME_SETTING = 'wyardenMonitor.timestamps';
const TIME_CHOICES = Object.freeze({ style: ['time-and-age', 'time', 'age', 'off'], clock: ['24-hour', '12-hour'], seconds: [true, false], timeZone: ['local', 'utc'] });
/** The editor's alerts (lib/alerts.js): each setting under wyardenMonitor.alerts, on or off. */
const ALERT_SETTING = 'wyardenMonitor.alerts';
const ALERT_CHOICES = Object.freeze({ waiting: [true, false], clash: [true, false], context: [true, false], failures: [true, false], done: [true, false] });
/** Remote / cross-host clarity settings under wyardenMonitor.remote. */
const REMOTE_SETTING = 'wyardenMonitor.remote';
const REMOTE_CHOICES = Object.freeze({ showHostSummary: [true, false] });
const known = (choices, key, value) => Object.prototype.hasOwnProperty.call(choices, key) && choices[key].includes(value);
/** A setting the page may change: { key, value } when both are known choices, else null. */
function checkSetting(message) {
  const { key, value } = message;
  return typeof key === 'string' && (known(TIME_CHOICES, key, value) || known(ALERT_CHOICES, key, value) || known(REMOTE_CHOICES, key, value)) ? { key, value } : null;
}

const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);
const HEX = /^#[0-9a-f]{6}$/i;
/** What a picker of the page may set (media/page.js PICKERS): a colour of the palette (null), or the colours of one of its groups. */
const PICKED = Object.freeze({
  bg: null, panel: null, line: null, ink: null, caption: null, muted: null, accent: null,
  cls: ['agent', 'subagent', 'tool', 'mcp', 'resource'], provider: ['claude', 'codex', 'grok', 'antigravity', 'gemini'], state: ['needs', 'failed', 'working', 'unclear', 'idle', 'done']
});
/**
 * A colour chosen in the page's pickers: { theme: an id, colours: { bg: '#rrggbb' } or { cls: { agent: '#rrggbb' } } },
 * or null. Only the keys that have a picker, and only six-digit hex colours: one thing wrong and nothing is taken.
 */
function checkThemeColours(message) {
  if (typeof message.theme !== 'string' || !THEME_ID.test(message.theme) || !plain(message.colours)) return null;
  const out = {};
  for (const [key, value] of Object.entries(message.colours)) {
    if (!Object.prototype.hasOwnProperty.call(PICKED, key)) return null;
    if (PICKED[key] === null) {
      if (typeof value !== 'string' || !HEX.test(value)) return null;
      out[key] = value.toLowerCase();
      continue;
    }
    if (!plain(value)) return null;
    out[key] = {};
    for (const [sub, colour] of Object.entries(value)) {
      if (!PICKED[key].includes(sub) || typeof colour !== 'string' || !HEX.test(colour)) return null;
      out[key][sub] = colour.toLowerCase();
    }
  }
  return Object.keys(out).length ? { theme: message.theme, colours: out } : null;
}

/**
 * "Open settings file…" from the page: { theme: an id, colours: plain data }, or null. The colours only seed the owner's own
 * setting, and the page checks every value again when it reads the setting back (media/themes.js withOwn).
 */
function checkThemeEdit(message) {
  if (typeof message.theme !== 'string' || !THEME_ID.test(message.theme)) return null;
  const colours = message.colours;
  if (!colours || typeof colours !== 'object' || Array.isArray(colours)) return null;
  let text;
  try { text = JSON.stringify(colours); } catch { return null; }
  return text.length <= 16384 ? { theme: message.theme, colours: JSON.parse(text) } : null;
}

/**
 * The page's policy: only the scripts and the stylesheet that carry this page's nonce, nothing from
 * the network, no inline code or style. The editor's own `cspSource` is not used: it allows a whole
 * family of hosts, and every file this page loads can carry the nonce instead.
 */
function policy(nonce) {
  return "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
}
/** media/page.html with its three placeholders filled. */
function fillTemplate(template, values) {
  return template.split('{{csp}}').join(values.csp).split('{{nonce}}').join(values.nonce).split('{{base}}').join(values.base);
}
/** A scope a page may ask for: "all", or a workspace key (12 hex characters). */
const validScope = scope => scope === C.ALL || scope === C.ELSEWHERE || (typeof scope === 'string' && /^[0-9a-f]{12}$/.test(scope));
const count = value => Number.isSafeInteger(value) && value >= 0;

const REMOTE_LABELS = Object.freeze({
  wsl: 'WSL',
  'ssh-remote': 'SSH',
  'dev-container': 'Container',
  'attached-container': 'Container',
  codespaces: 'Codespaces',
  tunnel: 'Tunnel'
});
const REMOTE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const HOST_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
/** Sanitize vscode.env.remoteName (alphanumeric/hyphen/underscore, max 24 chars); '' when local or invalid. */
function cleanRemoteName(remoteName) {
  if (typeof remoteName !== 'string') return '';
  const trimmed = remoteName.trim();
  if (!trimmed || !REMOTE_NAME.test(trimmed)) return '';
  return trimmed.slice(0, 24);
}
/** Concise human label for vscode.env.remoteName, or '' for a local editor window. */
function remoteLabel(remoteName) {
  const clean = cleanRemoteName(remoteName);
  if (!clean) return '';
  const lower = clean.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(REMOTE_LABELS, lower)) return REMOTE_LABELS[lower];
  return 'Remote (' + clean + ')';
}
/** Sanitize a host name (alphanumeric/dot/hyphen/underscore, max 64 chars); '' when missing or invalid. */
function cleanHostName(host) {
  if (typeof host !== 'string') return '';
  const trimmed = host.trim();
  if (!trimmed || !HOST_NAME.test(trimmed) || trimmed.includes('..')) return '';
  return trimmed.slice(0, 64);
}
/** Sanitize compact platform/host info string (e.g. 'linux/x64'); '' when missing or unsafe. */
function cleanHostInfo(info) {
  if (typeof info !== 'string') return '';
  const clean = C.cleanText(info, 48);
  return /^[a-zA-Z0-9._/+ -]+$/.test(clean) ? clean : '';
}

class MonitorView {
  /**
   * deps.client        the hub client of this window
   * deps.folders()     this window's folders: [{path, name}]
   * deps.collectors()  provider-keyed collector states for the status line
   * deps.log(message)
   * deps.session(key)   a live session's process entry by its provider-qualified key, or null
   * deps.ancestors(pid) a process and its ancestors (lib/procs.js)
   * deps.hostPid        this window's extension host
   * The last three are for a double-click on a session; without them no session is shown.
   * deps.session also gives the transcript of a selected session's thinking; deps.schedule(fn, ms), optional, is that watch's timer.
   * deps.record(agent, id, cwd) a session's local record for its thinking or tool calls, or null
   */
  constructor(vscode, context, deps) {
    this.vscode = vscode; this.context = context; this.deps = deps;
    this.panel = undefined; this.ready = false;
    this.workspaces = undefined;          // the hub's last "workspaces" message
    this.hubState = 'connecting';
    this.pendingScope = false;
    this.thinking = createWatch({
      resolve: target => this.deps.client.resolve(target),
      session: id => deps.session?.('claude:' + id),
      record: (agent, id) => deps.record?.(agent, id),
      claudeRecord: (id, cwd) => deps.record?.('claude', id, cwd),
      subagentRecord: target => this.findSubagentRecord(target),
      readContent: readSession,
      read: thinking.readThinking, post: m => this.post(m), schedule: deps.schedule
    });
  }

  /* ---------- the panel ---------- */

  async show() {
    if (this.panel) { this.panel.reveal(undefined, false); return; }
    const vscode = this.vscode;
    const column = vscode.ViewColumn.One;
    const panel = vscode.window.createWebviewPanel(VIEW_TYPE, '3D Monitor', column, this.options());
    this.adopt(panel);
    const monitorTab = tab => tab?.input instanceof vscode.TabInputWebview &&
      [VIEW_TYPE, 'mainThreadWebview-' + VIEW_TYPE].includes(tab.input.viewType);
    const tabs = vscode.window.tabGroups;
    try {
      // Creation crosses the extension-host boundary. Wait for the monitor itself before moving the active editor.
      const active = () => this.panel === panel && tabs.activeTabGroup?.viewColumn === column && monitorTab(tabs.activeTabGroup.activeTab);
      if (!await this.waitForTab(panel, active) || !active()) throw new Error('the monitor editor could not be selected');
      await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
      if (!await this.waitForTab(panel, () => tabs.all.some(group => group.viewColumn !== column && group.tabs.some(monitorTab)))) {
        throw new Error('the editor did not move the monitor into a floating window');
      }
    } catch (error) {
      if (this.panel !== panel) return;
      panel.dispose();
      void vscode.window.showWarningMessage('3D Monitor: ' + error.message + '.');
    }
  }
  waitForTab(panel, check) {
    if (check()) return Promise.resolve(true);
    return new Promise(resolve => {
      const finish = value => { clearTimeout(timer); tabs.dispose(); groups.dispose(); closed.dispose(); resolve(value); };
      const changed = () => { if (check()) finish(true); };
      const tabs = this.vscode.window.tabGroups.onDidChangeTabs(changed);
      const groups = this.vscode.window.tabGroups.onDidChangeTabGroups(changed);
      const closed = panel.onDidDispose(() => finish(false));
      const timer = setTimeout(() => finish(false), 3000);
    });
  }
  options() {
    return { enableScripts: true, retainContextWhenHidden: false, localResourceRoots: [this.vscode.Uri.joinPath(this.context.extensionUri, 'media')] };
  }
  /**
   * A tab the editor kept from the last session. It is restored late, when it is first shown, so
   * the owner may have opened a new tab meanwhile: there is one live tab per window, and a second
   * would sit there with no feed. The restored one is closed then, and the live one is shown.
   */
  restore(panel) {
    if (this.panel && this.panel !== panel) { panel.dispose(); this.panel.reveal(undefined, false); return; }
    this.adopt(panel);
  }
  /** Take a panel: a new one, or one VS Code restored after a restart. */
  adopt(panel) {
    this.panel = panel; this.ready = false; this.callRead?.abort();
    panel.webview.options = this.options();
    panel.webview.html = this.html(panel.webview);
    panel.webview.onDidReceiveMessage(message => { try { this.fromPage(message); } catch (error) { this.deps.log('page message: ' + error.message); } });
    panel.onDidChangeViewState(() => { if (!panel.visible) this.pause(); });
    panel.onDidDispose(() => { if (this.panel === panel) { this.panel = undefined; this.pause(); } });
  }
  /**
   * The page: the live monitor's; with demo true, the demo's; with { replay }, a replay's (media/replay-host.js), its events in the page as data.
   * @param {any} webview
   * @param {boolean | { replay?: any }} [demo]
   */
  html(webview, demo = false) {
    const media = this.vscode.Uri.joinPath(this.context.extensionUri, 'media');
    const template = fs.readFileSync(path.join(this.context.extensionPath, 'media', 'page.html'), 'utf8');
    const nonce = crypto.randomBytes(18).toString('base64url'), base = webview.asWebviewUri(media).toString().replace(/\/+$/, '');
    const page = fillTemplate(template, { csp: policy(nonce), nonce, base });
    if (!demo) return page;
    if (demo && typeof demo === 'object' && demo.replay) {
      const script = '<script nonce="' + nonce + '" src="' + base + '/page.js"></script>';
      if (!page.includes(script)) throw new Error('the replay page cannot be made');
      // A data block is not run. Every "<" is written as <, so no text in it can end the block.
      const data = JSON.stringify(demo.replay).replace(/</g, '\\u003c');
      return page.replace(script, () => '<script type="application/json" id="replay-data">' + data + '</script>\n' +
        '<script nonce="' + nonce + '" src="' + base + '/replay-host.js"></script>\n' + script);
    }
    // The demo plays its story through demo-host.js, which stands where the extension stands, ahead of page.js.
    // lib/inspection.js, the inspector's own presentation rules, is CommonJS: it is wrapped, not changed.
    const inspection = fs.readFileSync(path.join(this.context.extensionPath, 'lib', 'inspection.js'), 'utf8');
    const pageScript = '<script nonce="' + nonce + '" src="' + base + '/page.js"></script>';
    if (!page.includes(pageScript) || /<\/script/i.test(inspection)) throw new Error('the demo page cannot be made');
    return page.replace(pageScript, () => '<script nonce="' + nonce + '">window.WyInspection = (function () { const module = { exports: {} };\n' + inspection + '\nreturn module.exports; })();</script>\n' +
      '<script nonce="' + nonce + '" src="' + base + '/demo-scenario.js"></script>\n<script nonce="' + nonce + '" src="' + base + '/demo-host.js"></script>\n' + pageScript);
  }
  /**
   * The demo: a tab of its own, apart from the monitor's. Its page answers itself (media/demo-host.js), so nothing
   * it says reaches this extension or the hub; nothing is posted to it either.
   */
  showDemo() {
    if (this.demoPanel) { this.demoPanel.reveal(undefined, false); return; }
    const panel = this.vscode.window.createWebviewPanel(DEMO_TYPE, '3D Monitor: Demo', this.vscode.ViewColumn.Active, this.options());
    this.demoPanel = panel;
    panel.webview.html = this.html(panel.webview, true);
    panel.onDidDispose(() => { if (this.demoPanel === panel) this.demoPanel = undefined; });
  }
  /**
   * Replay a Recent Session…: sessions across all providers that have ended, newest first, from their records on disk
   * (lib/replay.js). The one chosen opens in a tab of its own, which answers itself as the demo's does.
   */
  async pickReplay() {
    const vscode = this.vscode;
    const labels = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok Build', antigravity: 'Antigravity', gemini: 'Gemini CLI' };
    const providerLabel = agent => labels[agent] || 'Session';
    const live = typeof replay.liveSessionKeys === 'function' ? replay.liveSessionKeys() : new Set();
    if (this.workspaces) {
      for (const w of Array.isArray(this.workspaces.waiting) ? this.workspaces.waiting : []) {
        if (typeof w?.key === 'string') live.add(w.key);
      }
      for (const c of Array.isArray(this.workspaces.clashes) ? this.workspaces.clashes : []) {
        for (const key of Array.isArray(c?.sessions) ? c.sessions : []) if (typeof key === 'string') live.add(key);
      }
    }
    const recent = await replay.listRecent({ live });
    if (!recent.length) { void vscode.window.showInformationMessage('3D Monitor: no ended session was found to replay.'); return; }
    const time = at => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    const items = recent.map(r => {
      const provider = providerLabel(r.agent);
      return {
        label: r.title || r.folder || provider + ' session',
        description: [provider, r.title && r.folder, 'ended ' + time(r.at)].filter(Boolean).join(' · '),
        entry: r
      };
    });
    const pick = await vscode.window.showQuickPick(items, { title: 'Replay a recent session', placeHolder: 'Ended sessions across providers, newest first', matchOnDescription: true });
    if (!pick) return;
    let read;
    try { read = await replay.readReplay(pick.entry.file, pick.entry.session, { agent: pick.entry.agent }); } catch (error) {
      void vscode.window.showWarningMessage('3D Monitor: the session could not be read (' + error.message + ').');
      return;
    }
    if (!read.events.length) { void vscode.window.showInformationMessage('3D Monitor: that session made no tool calls to replay.'); return; }
    this.showReplay(pick.label, { ...read, agent: pick.entry.agent });
  }
  /** Import a redacted `.wyarden-replay.json` bundle from disk and open it in a replay tab. */
  async importReplay() {
    const vscode = this.vscode;
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      canSelectFiles: true,
      canSelectFolders: false,
      title: 'Import Redacted Wyarden Replay',
      openLabel: 'Import Replay',
      filters: { 'Wyarden Replay': ['json', 'wyarden-replay.json'] }
    });
    if (!Array.isArray(picked) || !picked.length) return;
    const uri = picked[0];
    const file = uri && typeof uri.fsPath === 'string' ? uri.fsPath : '';
    if (!uri || (uri.scheme !== undefined && uri.scheme !== 'file') || !file || C.isNetworkPath(file) || !C.isLocalPath(file)) {
      void vscode.window.showWarningMessage('3D Monitor: only local replay files can be imported.');
      return;
    }
    let bundle;
    try {
      const st = await fs.promises.lstat(file);
      if (!st.isFile()) throw new Error('not a regular file');
      if (st.size > replayExport.MAX_BYTES) throw new Error('replay file exceeds 32 MiB limit');
      const real = await fs.promises.realpath(file);
      if (!C.isLocalPath(real)) throw new Error('not a local file');
      const text = await fs.promises.readFile(real, 'utf8');
      bundle = replayExport.parseReplayBundle(text);
    } catch (error) {
      void vscode.window.showWarningMessage('3D Monitor: that replay file could not be imported (' + (error instanceof Error ? error.message : String(error)) + ').');
      return;
    }
    if (!bundle.events.length) {
      void vscode.window.showInformationMessage('3D Monitor: that replay file contains no events.');
      return;
    }
    const fallbackTitle = path.basename(file).replace(/\.wyarden-replay\.json$/i, '').replace(/\.json$/i, '') || 'Imported replay';
    const title = bundle.title || fallbackTitle;
    return this.showReplay(title, { events: bundle.events, cut: Boolean(bundle.cut), ...(bundle.agent ? { agent: bundle.agent } : {}) });
  }
  /** Export a sanitized replay bundle from a replay tab via the editor's save dialog. */
  async exportReplay(defaults, message) {
    const hasCustomBundle = message && message.bundle !== undefined;
    if (hasCustomBundle) {
      if (!message.bundle || typeof message.bundle !== 'object' || Array.isArray(message.bundle) || replayExport.hasForbiddenKeysDeep(message.bundle)) {
        throw new Error('invalid replay bundle payload');
      }
    }
    const src = hasCustomBundle ? message.bundle : null;
    const rawEvents = src && Array.isArray(src.events) ? src.events : defaults.events;
    const meta = {
      title: typeof src?.title === 'string' ? src.title : defaults.title,
      cut: typeof src?.cut === 'boolean' ? src.cut : defaults.cut,
      ...(typeof src?.agent === 'string' ? { agent: src.agent } : defaults.agent ? { agent: defaults.agent } : {})
    };
    const bundle = replayExport.buildBundle(rawEvents, meta);
    const filename = replayExport.defaultFilename(bundle);
    const folders = typeof this.deps?.folders === 'function' ? this.deps.folders() : [];
    const baseDir = Array.isArray(folders) && folders[0] && typeof folders[0].path === 'string' ? folders[0].path : '';
    const saveDir = baseDir || (C.isAbsolute(C.HOME) ? C.HOME : '');
    const uriHelper = this.vscode.Uri;
    const defaultUri = saveDir && uriHelper && typeof uriHelper.file === 'function'
      ? uriHelper.file(path.join(saveDir, filename))
      : undefined;
    const target = await this.vscode.window.showSaveDialog({
      ...(defaultUri ? { defaultUri } : {}),
      saveLabel: 'Export Redacted Replay',
      title: 'Export Redacted Wyarden Replay',
      filters: { 'Wyarden Replay': ['wyarden-replay.json', 'json'] }
    });
    if (!target) return null;
    if ((target.scheme !== undefined && target.scheme !== 'file') || typeof target.fsPath !== 'string' || !target.fsPath || C.isNetworkPath(target.fsPath)) {
      throw new Error('only local replay files can be saved');
    }
    let existing = null;
    try { existing = await fs.promises.lstat(target.fsPath); } catch (err) { if (/** @type {any} */ (err)?.code !== 'ENOENT') throw err; }
    if (existing && !existing.isFile()) throw new Error('target is not a regular file');
    await fs.promises.writeFile(target.fsPath, JSON.stringify(bundle, null, 2) + '\n', 'utf8');
    if (typeof this.vscode.window.showInformationMessage === 'function') {
      void this.vscode.window.showInformationMessage('3D Monitor: exported redacted replay (' + bundle.events.length + ' events).');
    }
    return target.fsPath;
  }
  /** A replay in a tab of its own: nothing it says reaches this extension or the hub, and nothing is posted to it. */
  showReplay(title, read) {
    const kind = this.vscode.window.activeColorTheme.kind, K = this.vscode.ColorThemeKind;
    const config = this.vscode.workspace && typeof this.vscode.workspace.getConfiguration === 'function' ? this.vscode.workspace.getConfiguration() : null;
    const panel = this.vscode.window.createWebviewPanel(REPLAY_TYPE, '3D Monitor: Replay · ' + C.cleanText(title, 40), this.vscode.ViewColumn.Active, this.options());
    const cleanTitle = C.cleanText(title, 80);
    const agent = typeof read?.agent === 'string' && C.AGENTS.includes(read.agent) ? read.agent : undefined;
    const events = Array.isArray(read?.events) ? read.events : [];
    const cut = Boolean(read?.cut);
    panel.webview.html = this.html(panel.webview, { replay: {
      title: cleanTitle, events, cut, ...(agent ? { agent } : {}),
      kind: kind === K.Light || kind === K.HighContrastLight ? 'light' : 'dark', themes: config ? config.get(THEMES_SETTING, null) : null
    } });
    if (typeof panel.webview.onDidReceiveMessage === 'function') {
      panel.webview.onDidReceiveMessage(message => {
        if (!message || typeof message !== 'object') return;
        if (message.v !== undefined && message.v !== C.VERSION) return;
        if (message.type === 'exportReplay') {
          void this.exportReplay({ title: cleanTitle, cut, agent, events }, message).catch(error => {
            void this.vscode.window.showWarningMessage('3D Monitor: the replay could not be exported (' + (error instanceof Error ? error.message : String(error)) + ').');
          });
        }
      });
    }
    return panel;
  }
  /** No page is there to draw: ask the hub for nothing. */
  pause() {
    this.callRead?.abort();
    this.fileHistory?.abort();
    this.thinking.stop();                 // a hidden or closed tab has no page to show it to
    if (!this.ready) return;
    this.ready = false;
    this.deps.client.update({ scope: null });
  }
  post(message) {
    if (this.panel && this.ready) void this.panel.webview.postMessage(Object.assign({ v: C.VERSION }, message));
  }

  /* ---------- which workspace ---------- */

  /** The key of this window's own workspace: everything the window has open, as one. '' for a window with no folder. */
  own() { return C.windowKey(this.deps.folders().map(f => f.path)); }
  /** The owner's last filter, or all open workspaces. */
  wanted() {
    const saved = this.context.workspaceState.get(SCOPE_KEY);
    return validScope(saved) ? saved : C.ALL;
  }
  setScope(scope) {
    if (!validScope(scope)) return;
    this.callRead?.abort();
    this.fileHistory?.abort();
    this.thinking.stop();
    this.pendingScope = true;
    void this.context.workspaceState.update(SCOPE_KEY, scope);
    if (this.ready) this.deps.client.update({ scope });
    this.deps.onScope?.(scope);
  }
  /** The workspace scope currently in effect for this window ('all', 'elsewhere', or a 12-hex workspace key). */
  currentScope() {
    const m = this.workspaces;
    if (!this.pendingScope && m && validScope(m.scope)) return m.scope;
    return this.wanted();
  }

  /* ---------- from the page ---------- */

  fromPage(message) {
    if (!message || typeof message !== 'object' || message.v !== C.VERSION) return;
    if (message.type === 'ready') {
      this.callRead?.abort();
      this.fileHistory?.abort();
      this.thinking.stop();               // a page that loaded again asks again for what it selects
      this.ready = true;
      this.sendLook(); this.sendThemes(); this.sendSettings(); this.sendHub(); this.sendWorkspaces();
      this.deps.client.update({ scope: this.wanted(), snapshot: true });
    } else if (message.type === 'demo') {
      this.showDemo();
    } else if (message.type === 'theme-edit') {
      const request = checkThemeEdit(message);
      if (request) this.editTheme(request).catch(error => {
        void this.vscode.window.showWarningMessage('3D Monitor: the theme setting could not be opened (' + error.message + ').');
      });
    } else if (message.type === 'theme-colours') {
      const request = checkThemeColours(message);
      if (request) return this.changeThemes(() => this.setThemeColours(request));
    } else if (message.type === 'theme-reset') {
      if (typeof message.theme === 'string' && THEME_ID.test(message.theme)) return this.changeThemes(() => this.resetTheme(message.theme));
    } else if (message.type === 'setting') {
      const request = checkSetting(message);
      if (request) this.saveSetting(request).then(() => {
        if (request.key === 'showHostSummary') {
          this.sendSettings();
          this.sendHub();
          this.deps.onSettingChange?.(request);
        }
      }).catch(error => {
        void this.vscode.window.showWarningMessage('3D Monitor: the setting could not be saved (' + error.message + ').');
      });
    } else if (message.type === 'settings-open') {
      this.openSettings().catch(error => {
        void this.vscode.window.showWarningMessage('3D Monitor: the settings could not be opened (' + error.message + ').');
      });
    } else if (message.type === 'scope') {
      this.setScope(message.scope);
    } else if (message.type === 'call-details') {
      const request = callRequest(message);
      this.callRead?.abort();
      if (request && this.ready) {
        this.callRead = new AbortController();
        return this.showCall(request, this.callRead.signal);
      }
    } else if (message.type === 'file-history') {
      this.fileHistory?.abort();
      if (this.ready && typeof message.target === 'string' && message.target.startsWith('r:') &&
          message.target.length <= 1200 && Number.isSafeInteger(message.request)) {
        this.fileHistory = new AbortController();
        return this.showFileHistory(message.target, message.request, this.fileHistory.signal);
      }
    } else if (message.type === 'thinking') {
      // The page names a node, never a path; the answer goes to this page only. checkThinking and the watch never throw.
      const request = checkThinking(message);
      if (!request) return;
      if (request.target && this.ready) this.thinking.watch(request.target.id, message.content === true, message.immediate === true);
      else this.thinking.stop();
    } else if (message.type === 'session-older') {
      // The part of the watched session's record before what the page has. The page names nothing: it is the session being watched.
      if (this.ready) void this.thinking.older();
    } else if (message.type === 'act') {
      const request = actions.checkAct(message);
      if (!request) return;
      if (request.action === 'focus') {
        const running = actions.focus(this.vscode, this.actionDeps(), request);
        running.catch(error => {
          void this.vscode.window.showWarningMessage('3D Monitor: that could not be shown (' + error.message + ').');
        });
        // Reading the process list can take a second or more; with nothing on screen a double-click looks broken.
        // The message goes when the look is over, however it ended: the thenable it is given never rejects.
        if (typeof this.vscode.window.setStatusBarMessage === 'function') {
          this.vscode.window.setStatusBarMessage('$(sync~spin) 3D Monitor: looking for the session…', running.then(() => undefined, () => undefined));
        }
        return;
      }
      actions.open(this.vscode, this.actionDeps(), request).catch(error => {
        void this.vscode.window.showWarningMessage('3D Monitor: that could not be opened (' + error.message + ').');
      });
    }
    // "select" itself needs nothing from the host: the selection lives in the page. An agent of Claude Code, Codex, Grok Build, Antigravity or Gemini CLI also sends "thinking", above.
  }

  async showCall(request, signal) {
    let details = {};
    try {
      const { agent, session, sub } = request, key = agent + ':' + session;
      const id = sub ? 's:' + key + ':' + sub : 'a:' + key;
      const target = await this.deps.client.resolve({ class: sub ? 'subagent' : 'agent', id });
      if (signal.aborted) return;
      if (target?.kind === (sub ? 'subagent' : 'session') && target.agent === agent && target.session === session && target.sub === sub) {
        const watched = sub && this.thinking.childRecord(id);
        let record = watched || (sub ? await this.findSubagentRecord(target) : { file: await this.findSessionFile(target) });
        if (record?.file && !signal.aborted) {
          details = await readCall(record.file, { ...request, ...record }, signal);
          // Tool hooks can arrive just before the provider appends its transcript line.
          if (!signal.aborted && (details.input === undefined || (request.finished && details.output === undefined))) {
            await delay(400, undefined, { signal });
            if (watched) record = await this.findSubagentRecord(target) || watched;
            if (!signal.aborted) details = { ...details, ...await readCall(record.file, { ...request, ...record }, signal) };
          }
        }
      }
    } catch { /* a lookup failure has no display text */ }
    if (!signal.aborted) this.post({ type: 'call-details', request: request.request, ...details });
  }

  async findSessionFile({ agent, session, cwd }) {
    const transcript = agent === 'claude' ? this.deps.session?.('claude:' + session)?.transcript : undefined;
    return transcript || (await this.deps.record?.(agent, session, cwd))?.file;
  }

  async findSubagentRecord(target) {
    const parent = target.agent === 'claude' ? await this.findSessionFile(target) : undefined;
    return subagentRecord(target, parent, (agent, id) => this.deps.record?.(agent, id));
  }

  async showFileHistory(id, request, signal) {
    let edits = null;
    try {
      // Hook delivery can precede the provider's write to its local session record.
      await delay(400, undefined, { signal });
      const target = await this.deps.client.resolve({ class: 'file-history', id });
      if (!signal.aborted && target?.kind === 'file-history') {
        const key = target.agent + ':' + target.session;
        const transcript = target.agent === 'claude' ? this.deps.session?.(key)?.transcript : undefined;
        const file = transcript || (await this.deps.record?.(target.agent, target.session, target.cwd))?.file;
        if (file && !signal.aborted) edits = await readFileHistory(file, target, signal);
      }
    } catch { /* a missing or unreadable record has no edit history */ }
    if (!signal.aborted) this.post({ type: 'file-history', request, edits });
  }

  actionDeps() {
    const { client, folders, session, ancestors, hostPid, focusWindow, showCommand, record } = this.deps;
    return {
      resolve: target => client.resolve(target), folders: () => folders().map(f => f.path),
      session: session || (() => null), ancestors, hostPid, focusWindow, showCommand, record,
      viewColumn: this.vscode.ViewColumn.One,
      elsewhere: client.act && ((action, target) => client.act(action, target))
    };
  }

  async fromPeer(message) {
    const { client } = this.deps;
    let result;
    try {
      const workspaceOnly = message.action === 'workspace';
      const request = actions.checkAct(workspaceOnly ? { ...message, action: 'focus' } : message);
      if (request) {
        const deps = this.actionDeps();
        deps.elsewhere = undefined;
        deps.workspaceOnly = workspaceOnly;
        deps.claim = () => client.claim(message.id);
        result = await actions[request.action](this.vscode, deps, request);
      }
    } catch {
      result = 'failed';
    }
    await client.actionDone(message.id, result);
  }

  /* ---------- to the page ---------- */

  fromHub(message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'records') this.post({ type: 'records', scope: message.scope, records: message.records });
    else if (message.type === 'workspaces') {
      this.workspaces = message;
      const wanted = this.wanted();
      const listed = wanted === C.ALL || wanted === C.ELSEWHERE ||
        (Array.isArray(message.list) && message.list.some(w => w && w.key === wanted));
      if (message.scope === null || message.scope === wanted || !listed) this.pendingScope = false;
      this.sendWorkspaces();
    }
    else if (message.type === 'action') void this.fromPeer(message);
  }
  setHubState(state) {
    this.hubState = HUB_STATES.includes(state) ? state : 'connecting';
    if (this.hubState !== 'up') this.workspaces = undefined;      // the list belongs to a hub that is gone
    this.sendHub();
    // A hub that came (back) up has an empty picture for this window: ask again for what the page shows.
    if (this.hubState === 'up' && this.ready) this.deps.client.update({ scope: this.wanted(), snapshot: true });
  }
  sendWorkspaces() {
    const m = this.workspaces;
    if (!m) return;
    // `here`: this window's own workspace, and each of its folders' keys too, which is what a hub of
    // version 0.1.0 lists (windows are reloaded one at a time, so the hub may still be the older one).
    const here = [...new Set([this.own(), ...this.deps.folders().map(f => C.wsKey(f.path))].filter(Boolean))];
    const message = { type: 'workspaces', list: m.list, hidden: m.hidden, scope: m.scope, here };
    // Added by a hub of 0.1.1; passed on only when the hub sent them, with the kind each must have.
    if (Number.isFinite(m.total)) message.total = m.total;
    if (Number.isFinite(m.totalNeeds)) message.totalNeeds = m.totalNeeds;
    if (typeof m.watching === 'boolean') message.watching = m.watching;
    if (validScope(m.own) && m.own !== C.ALL && m.own !== C.ELSEWHERE) message.own = m.own;
    // Added by a hub of 0.6.9: the sessions that work in a folder no window has open, which it shows too.
    if (m.elsewhere && typeof m.elsewhere === 'object' && count(m.elsewhere.sessions) && count(m.elsewhere.needs)) {
      message.elsewhere = { sessions: m.elsewhere.sessions, needs: m.elsewhere.needs };
    }
    this.post(message);
  }
  /** What is known about live sessions now, for the status bar. `counted` is false while the hub is not looking. */
  figures() {
    const m = this.workspaces, list = (m && Array.isArray(m.list) ? m.list : []);
    const sum = key => list.reduce((n, w) => n + (Number.isFinite(w[key]) ? w[key] : 0), 0);
    return {
      windows: list.length,
      sessions: m && Number.isFinite(m.total) ? m.total : sum('sessions'),
      needs: m && Number.isFinite(m.totalNeeds) ? m.totalNeeds : sum('needs'),
      // An older hub does not say whether it is looking; it looks only while some tab is open, and this window's is the one known here.
      counted: !!m && (typeof m.watching === 'boolean' ? m.watching : this.ready)
    };
  }
  /** Read a boolean setting under `section`, supporting mocks that ignore `getConfiguration(section)`. */
  readBooleanSetting(section, key, fallback) {
    const ws = this.vscode && this.vscode.workspace;
    if (!ws || typeof ws.getConfiguration !== 'function') return fallback;
    const sec = ws.getConfiguration(section);
    const direct = sec && typeof sec.get === 'function' ? sec.get(key) : undefined;
    if (typeof direct === 'boolean') return direct;
    const root = ws.getConfiguration();
    const full = root && typeof root.get === 'function' ? root.get(section + '.' + key) : undefined;
    return typeof full === 'boolean' ? full : fallback;
  }
  /** Enabled alert flags read from wyardenMonitor.alerts.* (each defaults to false). */
  alertPreferences() {
    const on = key => this.readBooleanSetting(ALERT_SETTING, key, false);
    return { waiting: on('waiting'), clash: on('clash'), context: on('context'), failures: on('failures'), done: on('done') };
  }
  /** Whether wyardenMonitor.remote.showHostSummary is enabled (defaults to true). */
  showHostSummary() {
    if (typeof this.deps?.showHostSummary === 'function') return this.deps.showHostSummary() !== false;
    return this.readBooleanSetting(REMOTE_SETTING, 'showHostSummary', true);
  }
  /**
   * Active opt-in alert counters (`failing`, `highContext`, `maxContextPct`) for the current workspace scope
   * (or `scopeOverride` when supplied). Uses hub-computed `alertCounts` when present, falling back to
   * filtering `failing` and `highContext` entries by `owners`.
   * @param {string} [scopeOverride]
   */
  alertCounters(scopeOverride) {
    const scope = validScope(scopeOverride) ? scopeOverride : this.currentScope();
    const m = this.workspaces;
    if (!m) return { scope, failing: 0, highContext: 0, maxContextPct: 0 };
    const ac = m.alertCounts;
    if (ac && typeof ac === 'object') {
      const bucket = scope === C.ALL ? ac.all
        : scope === C.ELSEWHERE ? ac.elsewhere
        : (ac.byWorkspace && typeof ac.byWorkspace === 'object' ? ac.byWorkspace[scope] : null);
      if (bucket && typeof bucket === 'object') {
        return {
          scope,
          failing: count(bucket.failing) ? bucket.failing : 0,
          highContext: count(bucket.highContext) ? bucket.highContext : 0,
          maxContextPct: count(bucket.maxContextPct) ? bucket.maxContextPct : 0
        };
      }
      if (scope !== C.ALL && scope !== C.ELSEWHERE && ac.byWorkspace && typeof ac.byWorkspace === 'object') {
        return { scope, failing: 0, highContext: 0, maxContextPct: 0 };
      }
    }
    const inScope = entry => {
      if (!entry || typeof entry !== 'object') return false;
      if (scope === C.ALL) return true;
      const owners = Array.isArray(entry.owners) ? entry.owners : [];
      if (scope === C.ELSEWHERE) return owners.length === 0;
      return owners.includes(scope);
    };
    const failingList = Array.isArray(m.failing) ? m.failing.filter(inScope) : [];
    const highList = Array.isArray(m.highContext) ? m.highContext.filter(inScope) : [];
    let maxContextPct = 0;
    for (const h of highList) {
      const pct = Number.isFinite(h.pct) ? Math.round(h.pct)
        : (Number.isFinite(h.context) && Number.isFinite(h.contextMax) && h.contextMax > 0 ? Math.round(h.context * 100 / h.contextMax) : 0);
      if (pct > maxContextPct) maxContextPct = pct;
    }
    return { scope, failing: failingList.length, highContext: highList.length, maxContextPct };
  }
  /** Structured compact host summary details for Status, remote status tooltip, and the webview badge. */
  hostSummary() {
    const enabled = this.showHostSummary();
    const remoteName = cleanRemoteName(this.deps?.remoteName);
    const label = remoteName ? remoteLabel(remoteName) : '';
    const hubHost = cleanHostName(this.deps?.hubHost);
    const hostInfo = cleanHostInfo(this.deps?.hostInfo);
    const role = this.deps?.client?.role === 'hub' ? 'hub' : 'client';
    const f = this.figures();
    return {
      enabled,
      hubHost,
      remoteName,
      label,
      role,
      workspaces: f.windows,
      sessions: f.counted ? f.sessions : null,
      hostInfo
    };
  }
  sendHub() {
    const message = { type: 'hub', state: this.hubState, role: this.deps.client.role || 'client', collectors: this.deps.collectors() };
    const remote = cleanRemoteName(this.deps.remoteName);
    const label = remote ? remoteLabel(remote) : '';
    if (label) message.hostEnv = { remote, label };
    const summary = this.hostSummary();
    if (summary.enabled && (summary.hubHost || summary.hostInfo)) {
      /** @type {Record<string, any>} */
      const hostSummary = { role: summary.role, workspaces: summary.workspaces };
      if (summary.hubHost) hostSummary.hubHost = summary.hubHost;
      if (summary.remoteName) hostSummary.remoteName = summary.remoteName;
      if (summary.label) hostSummary.label = summary.label;
      if (summary.hostInfo) hostSummary.hostInfo = summary.hostInfo;
      message.hostSummary = hostSummary;
    }
    this.post(message);
  }
  /** The editor's light or dark: until the owner picks a theme for a look, it picks among the look's three. */
  sendLook() {
    const kind = this.vscode.window.activeColorTheme.kind, K = this.vscode.ColorThemeKind;
    this.post({ type: 'look', kind: kind === K.Light || kind === K.HighContrastLight ? 'light' : 'dark' });
  }
  /** The owner's own themes (the user setting; the manifest keeps it out of a workspace's settings). */
  sendThemes() {
    const config = this.vscode.workspace && typeof this.vscode.workspace.getConfiguration === 'function' ? this.vscode.workspace.getConfiguration() : null;
    this.post({ type: 'themes', themes: config ? config.get(THEMES_SETTING, null) : null });
  }
  /** The owner's timestamp, alert, and remote clarity settings: each one that is a known choice. The page fills in the rest with its defaults. */
  sendSettings() {
    const config = this.vscode.workspace && typeof this.vscode.workspace.getConfiguration === 'function' ? this.vscode.workspace.getConfiguration() : null;
    const read = (setting, choices) => {
      const out = {};
      for (const [key, among] of Object.entries(choices)) {
        const value = config ? config.get(setting + '.' + key) : undefined;
        if (among.includes(value)) out[key] = value;
      }
      return out;
    };
    const remote = read(REMOTE_SETTING, REMOTE_CHOICES);
    /** @type {Record<string, any>} */
    const message = { type: 'settings', timestamps: read(TIME_SETTING, TIME_CHOICES), alerts: read(ALERT_SETTING, ALERT_CHOICES) };
    if (Object.keys(remote).length) message.remote = remote;
    this.post(message);
  }
  /** A choice made in the page's settings, kept in the user's settings. Changing it sends the settings back (extension.js). */
  async saveSetting({ key, value }) {
    const setting = Object.prototype.hasOwnProperty.call(ALERT_CHOICES, key) ? ALERT_SETTING
      : Object.prototype.hasOwnProperty.call(REMOTE_CHOICES, key) ? REMOTE_SETTING
      : TIME_SETTING;
    await this.vscode.workspace.getConfiguration().update(setting + '.' + key, value, this.vscode.ConfigurationTarget.Global);
  }
  /** "All settings…" in the page's settings: the editor's settings, at this extension's own. */
  async openSettings() {
    const id = (this.context.extension && this.context.extension.id) || 'r-spring.wyarden-monitor-3d';
    await this.vscode.commands.executeCommand('workbench.action.openSettings', '@ext:' + id);
  }
  /** The owner's own themes as the user's settings have them now: an object, whatever is there. */
  ownThemes() {
    const mine = (this.vscode.workspace.getConfiguration().inspect(THEMES_SETTING) || {}).globalValue;
    return plain(mine) ? mine : {};
  }
  /** One change to the themes setting after another, so that each reads what the one before it wrote. A change that
      fails is said, and the page is sent the setting as it is. */
  changeThemes(change) {
    this.themeChange = (this.themeChange || Promise.resolve()).then(change).catch(error => {
      void this.vscode.window.showWarningMessage('3D Monitor: the theme could not be saved (' + error.message + ').');
      this.sendThemes();
    });
    return this.themeChange;
  }
  /** A colour chosen in the page's pickers, laid over the owner's entry for that theme: nothing else of it is touched. */
  async setThemeColours({ theme, colours }) {
    const all = this.ownThemes(), had = Object.prototype.hasOwnProperty.call(all, theme) && plain(all[theme]) ? all[theme] : {};
    const entry = Object.assign({}, had);
    for (const [key, value] of Object.entries(colours)) entry[key] = typeof value === 'string' ? value : Object.assign({}, plain(had[key]) ? had[key] : {}, value);
    await this.vscode.workspace.getConfiguration().update(THEMES_SETTING, Object.assign({}, all, { [theme]: entry }), this.vscode.ConfigurationTarget.Global);
  }
  /** The owner's colours under a theme's old id (RENAMED_THEMES) move to its new id, in the same place, and a theme of
      theirs made from an old id is made from the new one. Run once at start. Nothing is written when there is nothing to
      move; an entry already under the new id wins, and the old one is left where it is. */
  async renameOldThemes() {
    const config = this.vscode.workspace && typeof this.vscode.workspace.getConfiguration === 'function' ? this.vscode.workspace.getConfiguration() : null;
    if (!config || typeof config.inspect !== 'function') return;
    const all = this.ownThemes(), own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
    let moved = false;
    const out = Object.entries(all).map(([id, entry]) => {
      const now = own(RENAMED_THEMES, id) && !own(all, RENAMED_THEMES[id]) ? RENAMED_THEMES[id] : id;
      const base = plain(entry) && typeof entry.base === 'string' && own(RENAMED_THEMES, entry.base) ? RENAMED_THEMES[entry.base] : null;
      if (now !== id || base) moved = true;
      return [now, base ? Object.assign({}, entry, { base }) : entry];
    });
    if (moved) await config.update(THEMES_SETTING, Object.fromEntries(out), this.vscode.ConfigurationTarget.Global);
  }
  /** "Reset colours…": the owner's entry for a theme leaves the settings, once they have said yes. The last one out takes the setting with it. */
  async resetTheme(theme) {
    if (!Object.prototype.hasOwnProperty.call(this.ownThemes(), theme)) return;
    const go = await this.vscode.window.showWarningMessage('Reset this theme to the colours it came with?', { modal: true, detail: 'Your colours for "' + theme + '" are taken out of your settings.' }, 'Reset');
    if (go !== 'Reset') return;
    const rest = Object.assign({}, this.ownThemes());       // read again: the question may have waited a while
    delete rest[theme];
    await this.vscode.workspace.getConfiguration().update(THEMES_SETTING, Object.keys(rest).length ? rest : undefined, this.vscode.ConfigurationTarget.Global);
  }
  /** Put a theme's colours into the setting when it has no entry for that theme yet, then open the settings file there. */
  async editTheme({ theme, colours }) {
    const prev = this.themeChange || Promise.resolve();
    const seed = prev.then(async () => {
      const config = this.vscode.workspace.getConfiguration();
      const all = this.ownThemes();
      if (!Object.prototype.hasOwnProperty.call(all, theme)) {
        await config.update(THEMES_SETTING, Object.assign({}, all, { [theme]: colours }), this.vscode.ConfigurationTarget.Global);
      }
    });
    this.themeChange = seed.catch(() => {});
    await seed;
    try { await this.vscode.commands.executeCommand('workbench.action.openSettingsJson', { revealSetting: { key: THEMES_SETTING, edit: true } }); }
    catch { await this.vscode.commands.executeCommand('workbench.action.openSettingsJson'); }      // an editor that takes no argument
  }
}

module.exports = {
  MonitorView, VIEW_TYPE, LEGACY_VIEW_TYPE, SCOPE_KEY, THEMES_SETTING, RENAMED_THEMES,
  TIME_SETTING, TIME_CHOICES, ALERT_SETTING, ALERT_CHOICES, REMOTE_SETTING, REMOTE_CHOICES,
  policy, fillTemplate, validScope, checkThemeEdit, checkThemeColours, checkSetting,
  remoteLabel, cleanHostName, cleanHostInfo
};
