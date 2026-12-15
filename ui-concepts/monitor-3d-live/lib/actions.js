// @ts-check
/* Wyarden 3D monitor, working mock-up: what a double-click does.
 *
 * The page never names a path, a command or a window: it sends a node's id. This file asks the hub
 * what that node stands for, checks the answer, and shows a terminal, or runs an ordinary VS Code
 * command. Nothing here starts, stops or changes a session, and nothing is written.
 *
 * `open` opens a file or an address, or reveals a folder. `focus` only shows a session that already
 * runs in this window: its terminal, Claude Code's chat panel, or a Codex chat tab. A Codex thread that
 * Codex's app server runs, with no tab open, is opened in Codex's own chat editor in the window that owns
 * its folder: Codex shows the thread it already has, and nothing new starts. For any other session it shows
 * one message and runs nothing, because the chat panel's command would start a second copy of it. When
 * only the folder's window can be brought forward, a message says why the session itself is not shown.
 *
 * `vscode` is passed in, so the checks below can be tested against a stand-in.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const C = require('./contract.js');

const CLASSES = ['agent', 'subagent', 'tool', 'resource', 'mcp', 'stack'];
const ACTIONS = ['open', 'focus'];
/** Claude Code's command that shows a chat panel session's tab. Given any other session id, it starts that session again. */
const PANEL_COMMAND = 'claude-vscode.editor.open';
/** How long the terminals' process ids are waited for. A terminal that is still starting may never answer. */
const TERMINAL_WAIT = 1500;
const DIGITS = /^\d+$/;
/** Two start times this far apart (in FILETIME's 100 ns units: 1 ms) are two processes, not one read twice. */
const SAME_START = 10000n;
/** A chain longer than this is not a process's ancestry (lib/procs.js stops at 16); the rest is not read. */
const MAX_CHAIN = 64;
/** Maximum characters kept for a session title passed to `showSessionCommand`. */
const TITLE_MAX = 120;
/** Unambiguous provider names in a terminal title, used only when no process-tree match exists. */
const PROVIDER_TERMINAL_NAME = Object.freeze({
  claude: /\bclaude\b/i,
  codex: /\bcodex\b/i,
  grok: /\bgrok\b/i,
  antigravity: /\b(?:antigravity|agy)\b/i,
  gemini: /\bgemini\b/i
});
/** Outcomes of `revealSession` where no process-tree proof placed the session elsewhere or declared it stale/headless. */
const FALLBACK_OUTCOMES = new Set(['no-process', 'unknown', 'unshown']);
/** Codex's chat editor (Codex extension 26.1201): it shows thread <id> at openai-codex://route/local/<id>. */
const CODEX_EDITOR = 'chatgpt.conversationEditor';
/** Bytes read from the start of a Codex record to find its first line's `source`; it comes before the long instructions. */
const CODEX_HEAD = 8192;
/** The name each tool goes by in a message. */
const LABELS = Object.freeze({ claude: 'Claude Code', codex: 'Codex', grok: 'Grok Build', antigravity: 'Antigravity', gemini: 'Gemini CLI' });

/** Read one property once without letting a throwing getter fail the caller. */
function readOnce(object, key) {
  try { return object && typeof object === 'object' ? object[key] : undefined; }
  catch { return undefined; }
}

/** A page message that asks for an action, or null when its shape is wrong. */
function checkAct(message) {
  if (!message || typeof message !== 'object' || !ACTIONS.includes(message.action)) return null;
  const target = message.target;
  if (!target || typeof target.id !== 'string' || !target.id || target.id.length > 1200 || !CLASSES.includes(target.class)) return null;
  const member = typeof message.member === 'string' && message.member.length <= C.LIMITS.path ? message.member : undefined;
  return { action: message.action, target: { class: target.class, id: target.id }, member };
}

/**
 * Open what a resource node stands for.
 *   deps.resolve(target) -> the hub's answer (docs/monitor-3d/05-working-mockup.md, section 7.4)
 *   deps.folders()       -> this window's folder paths
 */
async function open(vscode, deps, request) {
  if (request.target.class !== 'resource') return 'nothing';
  let found;
  try { found = await deps.resolve({ id: request.target.id, member: request.member }); }
  catch { found = null; }
  if (!found || typeof found !== 'object') {
    if (!deps.claim) void vscode.window.showWarningMessage('3D Monitor: the hub did not answer.');
    return 'no-answer';
  }
  const inside = (base, file) => {
    if (C.isInside(base, file)) return true;
    if (!local(base) || !local(file)) return false;
    try {
      const a = localReal(base), b = localReal(file);
      return !!a && !!b && C.isInside(a, b);
    } catch { return false; }
  };
  const here = file => deps.folders().some(folder => inside(folder, file));
  const roots = file => [found.root, ...deps.folders()].filter(root => typeof root === 'string' && inside(root, file));
  // A file the session touched outside its own folder has no folder to stay inside: it must be on this machine, and be there.
  const outside = found.outside === true;
  const verify = (file, kind) => (outside ? localEntry(file, kind) : localTarget(file, roots(file), kind));
  const forward = async member => {
    const result = await deps.elsewhere?.('open', { id: request.target.id, member });
    if (result === 'failed') throw new Error('the other editor window could not complete the action');
    return result;
  };

  if (found.kind === 'file') {
    const members = Array.isArray(found.members) ? found.members.filter(m => m && typeof m.path === 'string' && C.isAbsolute(m.path) && typeof m.name === 'string') : [];
    if (!members.length) {
      if (!deps.claim) void vscode.window.showInformationMessage('3D Monitor: no file is remembered for this group.');
      return 'empty';
    }
    let pick = members[0];
    if (deps.claim && (members.length !== 1 || request.member !== pick.name || !here(pick.path))) return 'nothing';
    if (members.length > 1) {
      const chosen = await vscode.window.showQuickPick(
        members.map(m => ({ label: m.name, description: typeof found.folder === 'string' ? found.folder : '', member: m })),
        { placeHolder: 'Open which file?' });
      if (!chosen) return 'cancelled';
      pick = chosen.member;
    }
    const verified = verify(pick.path, 'file');
    if (!verified) {
      if (!deps.claim) void vscode.window.showInformationMessage(verified !== false ? '3D Monitor: ' + pick.name + ' is not on disk (any more).'
        : outside ? '3D Monitor: the selected path is not on this machine.' : '3D Monitor: the selected path is outside its local workspace.');
      return verified === false ? 'outside' : 'missing';
    }
    if (!here(pick.path) && await forward(pick.name) === 'opened') return 'opened';
    if (deps.claim && !await deps.claim()) return 'nothing';
    await deps.focusWindow?.();
    const current = outside ? localEntry(verified, 'file') : localTarget(verified, roots(pick.path), 'file');
    if (current !== verified) return 'outside';
    await vscode.window.showTextDocument(vscode.Uri.file(current), { preview: true, viewColumn: deps.viewColumn ?? vscode.ViewColumn.Beside });
    return 'opened';
  }

  if (found.kind === 'dir' && typeof found.path === 'string' && C.isAbsolute(found.path)) {
    const verified = verify(found.path, 'dir');
    if (!verified) return verified === false ? 'outside' : 'missing';
    const uri = vscode.Uri.file(verified);
    const local = here(found.path);
    if (deps.claim && (!local || !await deps.claim())) return 'nothing';
    if (!local && await forward() === 'revealed') return 'revealed';
    if (local) await deps.focusWindow?.();
    if ((outside ? localEntry(verified, 'dir') : localTarget(verified, roots(found.path), 'dir')) !== verified) return 'outside';
    await vscode.commands.executeCommand(local ? 'revealInExplorer' : 'revealFileInOS', uri);
    return 'revealed';
  }

  if (deps.claim) return 'nothing';                 // URLs are confirmed and opened in the requesting window.
  if (found.kind === 'url') {
    const urls = Array.isArray(found.urls) ? found.urls.filter(u => C.cleanUrl(u) === u) : [];
    if (!urls.length) return 'empty';
    let url = urls[0];
    if (urls.length > 1) {
      url = await vscode.window.showQuickPick(urls, { placeHolder: 'Open which address in the browser?' });
      if (!url) return 'cancelled';
    }
    const go = await vscode.window.showWarningMessage('Open this address in the browser?', { modal: true, detail: url }, 'Open');
    if (go !== 'Open') return 'cancelled';
    await vscode.env.openExternal(vscode.Uri.parse(url, true));
    return 'opened';
  }

  if (found.kind === 'outside') { void vscode.window.showInformationMessage('3D Monitor: that file is outside the session\'s folder, so only its name is kept.'); return 'outside'; }
  void vscode.window.showInformationMessage('3D Monitor: there is nothing to open for this node.');
  return 'nothing';
}
const local = C.isLocalPath;

/** Read link destinations before following them so an explicit network target is never accessed. */
function localReal(file) {
  let target = path.normalize(file);
  for (let hop = 0; hop < C.MAX_CLIMB; hop++) {
    const drive = path.parse(target).root;
    const parts = target.slice(drive.length).split(path.sep).filter(Boolean);
    let at = drive, redirected = false;
    for (const [index, part] of parts.entries()) {
      at = path.join(at, part);
      if (!fs.lstatSync(at).isSymbolicLink()) continue;
      const link = fs.readlinkSync(at).replace(/^\\\\\?\\(?=[a-z]:\\)/i, '');
      const destination = path.resolve(path.dirname(at), link);
      if (!local(destination)) return false;
      target = path.join(destination, ...parts.slice(index + 1));
      redirected = true;
      break;
    }
    if (!redirected) return fs.realpathSync.native(target);
  }
  return false;
}

function localTarget(file, roots, kind) {
  if (!local(file) || !roots.some(local)) return false;
  try {
    const resolved = localReal(file);
    if (!resolved || !local(resolved)) return false;
    for (const base of roots.filter(local)) {
      const root = localReal(base);
      if (root && local(root) && C.isInside(root, resolved)) {
        const entry = fs.lstatSync(resolved);
        return (kind === 'dir' ? entry.isDirectory() : entry.isFile()) ? resolved : null;
      }
    }
    return false;
  } catch { return null; }
}

/**
 * A file or folder a session touched outside its own folder, as it is on disk: its real path, null when it is
 * not there (or is of the other kind), false when it, or a link on the way to it, is not on this machine.
 */
function localEntry(file, kind) {
  if (!local(file)) return false;
  try {
    const resolved = localReal(file);
    if (!resolved || !local(resolved)) return false;
    const entry = fs.lstatSync(resolved);
    return (kind === 'dir' ? entry.isDirectory() : entry.isFile()) ? resolved : null;
  } catch { return null; }
}

/**
 * Show a session that runs in this window: its terminal, or its Claude Code chat panel.
 *   deps.resolve(target)    -> the hub's answer; for an agent node {kind: 'session', agent, session, cwd, root, pid}
 *   deps.session(agentSessionKey) -> that session's process entry, or null
 *   deps.ancestors(pid)     -> {chain, known, start, unit} (lib/procs.js)
 *   deps.hostPid            -> this window's extension host
 * The steps are in the order of docs/monitor-3d/05-working-mockup.md; the first that fits ends it.
 *
 * Every value an answer gives is read once and then only that copy is checked and used: a getter that
 * answered one thing to the check could answer another to the use.
 */
async function focus(vscode, deps, request) {
  const info = text => { if (!deps.claim) void vscode.window.showInformationMessage('3D Monitor: ' + text); };
  const forward = async () => {
    const result = await deps.elsewhere?.('focus', { id: request.target.id });
    if (result === 'failed') throw new Error('the other editor window could not show the session');
    return result === 'terminal' || result === 'panel' || result === 'workspace' ? result : null;
  };
  if (request.target.class !== 'agent') return 'nothing';

  let found;
  try { found = await deps.resolve({ id: request.target.id }); }
  catch { found = null; }
  if (!found || typeof found !== 'object') {
    if (!deps.claim) void vscode.window.showWarningMessage('3D Monitor: the hub did not answer.');
    return 'no-answer';
  }
  let kind, agent, session;
  try { kind = found.kind; agent = found.agent; session = found.session; } catch { kind = undefined; }
  if (kind !== 'session' || !C.AGENTS.includes(agent) || !C.isSessionId(session)) { info('this session is no longer live.'); return 'gone'; }
  const rawCwd = readOnce(found, 'cwd');
  const cwd = typeof rawCwd === 'string' && rawCwd.length <= C.MAX_PATH && C.isAbsolute(rawCwd) ? rawCwd : undefined;
  const rawTitle = readOnce(found, 'title');
  const cleanTitle = typeof rawTitle === 'string' ? C.cleanText(rawTitle, TITLE_MAX) : '';
  const title = cleanTitle || undefined;
  const rawHubPid = readOnce(found, 'pid');
  const hubPid = Number.isInteger(rawHubPid) && rawHubPid > 0 ? rawHubPid : undefined;
  const ownsWorkspace = readOnce(found, 'ownsWorkspace');

  if (typeof ownsWorkspace === 'boolean') {
    /** @type {{ pid?: number, title?: string }} */
    const detail = {};
    let localResult = '';
    if (ownsWorkspace) {
      if (!deps.workspaceOnly) {
        const result = await revealSession(vscode, deps, agent, session, () => {}, async () => null, detail);
        localResult = result;
        if (result === 'terminal' || result === 'panel') return result;
        if (FALLBACK_OUTCOMES.has(result)) {
          const fallback = terminalByProvider(vscode, agent, cwd);
          if (fallback) {
            if (deps.claim && !await deps.claim()) return 'nothing';
            await deps.focusWindow?.();
            fallback.show();
            return 'terminal';
          }
          // A thread Codex's app server runs (its record's source is "vscode") is opened in Codex's own chat
          // editor: Codex shows the thread it has, and starts nothing. A CLI or `codex exec` run is not.
          if (agent === 'codex' && hasCodexEditor(vscode) && await codexSource(deps, session) === 'vscode') {
            if (deps.claim && !await deps.claim()) return 'nothing';
            await deps.focusWindow?.();
            try {
              await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.parse('openai-codex://route/local/' + session, true), CODEX_EDITOR, { preview: false });
              return 'panel';
            } catch {
              return 'workspace';                     // the window is in front either way
            }
          }
        }
        // On a peer window asked by another, run showSessionCommand only if process proof did not place it elsewhere.
        if (deps.claim && result !== 'elsewhere') {
          const command = await showCommand(vscode, deps);
          if (command) {
            if (!await deps.claim()) return 'nothing';
            await deps.focusWindow?.();
            const showTitle = title || detail.title;
            const showPid = result === 'stale' ? undefined : (detail.pid ?? hubPid);
            const payload = {
              agent,
              session,
              ...(cwd ? { cwd } : {}),
              ...(showTitle ? { title: showTitle } : {}),
              ...(showPid ? { pid: showPid } : {})
            };
            let shown;
            try { shown = await vscode.commands.executeCommand(command, payload); }
            catch { shown = false; }
            return shown === true ? 'panel' : 'workspace';   // the window is in front either way
          }
        }
      }
      if (deps.claim && !deps.workspaceOnly) return 'nothing';
    }
    if (!deps.claim) {
      const shown = await forward();
      if (shown) return shown;
    }
    if (!ownsWorkspace && !deps.claim) {
      // An empty window or an "elsewhere" session may still live in this window's own terminal or panel.
      const local = await revealSession(vscode, deps, agent, session, () => {}, async () => null);
      if (local === 'terminal' || local === 'panel') return local;
    }
    if (ownsWorkspace && !deps.claim && !deps.workspaceOnly && localResult !== 'elsewhere') {
      // Another extension of this window may know how to show it (a board that runs the session on a card).
      const command = await showCommand(vscode, deps);
      if (command) {
        await deps.focusWindow?.();
        const showTitle = title || detail.title;
        const showPid = localResult === 'stale' ? undefined : (detail.pid ?? hubPid);
        const payload = {
          agent,
          session,
          ...(cwd ? { cwd } : {}),
          ...(showTitle ? { title: showTitle } : {}),
          ...(showPid ? { pid: showPid } : {})
        };
        let shown;
        try { shown = await vscode.commands.executeCommand(command, payload); }
        catch { shown = false; }
        return shown === true ? 'panel' : 'workspace';   // the window is in front either way
      }
    }
    if (ownsWorkspace && (!deps.claim || await deps.claim())) {
      await deps.focusWindow?.();
      // Said in the window that comes forward: here only this window acts (a claim is granted once), so it is said once.
      void vscode.window.showInformationMessage('3D Monitor: this ' + LABELS[agent] + ' session has no terminal or chat to show. ' +
        'It runs in the background, or it has ended, so only its folder\'s window was brought forward.');
      return 'workspace';
    }
    if (!deps.claim) {
      const result = await deps.elsewhere?.('workspace', { id: request.target.id });
      if (result === 'workspace') return result;
      info('no connected window could show this workspace.');
    }
    return 'elsewhere';
  }
  const ownsHere = !!cwd && typeof deps.folders === 'function' && windowFolders(deps).some(folder => C.isInside(folder, cwd));
  if (!ownsHere) return revealSession(vscode, deps, agent, session, info, forward);
  let note = '';
  const result = await revealSession(vscode, deps, agent, session, text => { note = text; }, forward);
  if (FALLBACK_OUTCOMES.has(result)) {
    const fallback = terminalByProvider(vscode, agent, cwd);
    if (fallback) {
      if (deps.claim && !await deps.claim()) return 'nothing';
      await deps.focusWindow?.();
      fallback.show();
      return 'terminal';
    }
  }
  if (note) info(note);
  return result;
}

async function revealSession(vscode, deps, agent, session, info, forward, detail = undefined) {
  // Codex's chat tab names its thread, so an open one is found without the process. Showing it starts nothing.
  const tab = agent === 'codex' ? codexTab(vscode, session) : null;
  if (tab) {
    if (deps.claim && !await deps.claim()) return 'nothing';
    await deps.focusWindow?.();
    // In the tab's own group, so the open tab is shown and no second one is made.
    await vscode.commands.executeCommand('vscode.openWith', tab.uri, tab.viewType, { viewColumn: tab.viewColumn, preview: false });
    return 'panel';
  }
  // The session's own file names its process. The hub's pid is not used: only the file also says where the
  // session runs and when its process started, and those must describe the same process as the pid.
  let file;
  try {
    const entry = await deps.session(agent + ':' + session);
    if (entry && typeof entry === 'object') {
      const pid = entry.pid, kind = entry.entry, procStart = entry.procStart;
      const rawTitle = readOnce(entry, 'title');
      const cleanTitle = typeof rawTitle === 'string' ? C.cleanText(rawTitle, TITLE_MAX) : '';
      file = { pid, entry: kind, procStart, title: cleanTitle || undefined };
    } else {
      file = null;
    }
  } catch { file = null; }
  if (detail && file) {
    if (Number.isInteger(file.pid) && file.pid > 0) detail.pid = file.pid;
    if (file.title) detail.title = file.title;
  }
  if (!file || !Number.isInteger(file.pid) || file.pid <= 0) {
    info('no running process is known for this session, so its terminal or chat panel cannot be found.');
    return 'no-process';
  }

  const tree = await processTree(deps, file.pid);
  if (!tree) {
    info('the process list could not be read, so this session\'s terminal or chat panel cannot be found.');
    return 'unknown';
  }
  const chain = tree.chain;
  const holds = pid => Number.isInteger(pid) && pid > 0 && chain.includes(pid);

  // A process id is reused once its process ends. `same` is true only when the start times prove the file's
  // process is the system's, false only when they prove it is another, and undefined when nothing is proved.
  const same = sameProcess(tree.unit, file.procStart, tree.start);
  if (same === false) { info('this session has ended. Another program now runs under its process id.'); return 'stale'; }

  // Showing a terminal starts nothing, so a terminal is shown also when `same` is not known.
  const terminal = await terminalOf(vscode, holds);
  if (terminal) {
    if (deps.claim && !await deps.claim()) return 'nothing';
    await deps.focusWindow?.();
    terminal.show();
    return 'terminal';
  }

  if (agent === 'claude' && file.entry === 'claude-vscode') {
    // The command only reveals a session this window's Claude Code already runs; for any other it starts one.
    // So it is run only for a session whose process is under this extension host and is proved to be the
    // file's own: a leftover file whose pid another program here now holds must not start anything.
    if (!holds(deps.hostPid)) {
      const shown = await forward();
      if (shown) return shown;
      info('this session\'s chat panel is in another window.');
      return 'elsewhere';
    }
    if (same !== true) { info('this session\'s own process could not be confirmed, so its chat panel was not opened.'); return 'unconfirmed'; }
    const commands = await vscode.commands.getCommands(true);
    if (!Array.isArray(commands) || !commands.includes(PANEL_COMMAND)) {
      info('this session runs in Claude Code\'s chat panel, but Claude Code\'s command to show it is not available in this window.');
      return 'no-panel-command';
    }
    if (deps.claim && !await deps.claim()) return 'nothing';
    await deps.focusWindow?.();
    await vscode.commands.executeCommand(PANEL_COMMAND, session);
    return 'panel';
  }
  if (file.entry === 'sdk-cli') { info('this session runs in the background. It has no terminal or chat panel to show.'); return 'headless'; }
  const shown = await forward();
  if (shown) return shown;
  if (holds(deps.hostPid)) { info('this session runs in this window, but not in a terminal or chat panel that can be shown from here.'); return 'unshown'; }
  info('this session\'s terminal is not in this window. It runs in another window, or outside the editor.');
  return 'elsewhere';
}

/**
 * The command the owner named to show a session (the setting wyardenMonitor.showSessionCommand), when it has
 * a command's shape and this window has it; else ''. It is called with {agent, session, cwd?, title?, pid?}
 * and answers true when it showed that session.
 */
async function showCommand(vscode, deps) {
  let name;
  try { name = deps.showCommand?.(); } catch { name = ''; }
  if (typeof name !== 'string' || !/^[A-Za-z0-9._-]{1,100}$/.test(name)) return '';
  const commands = await vscode.commands.getCommands(true);
  return Array.isArray(commands) && commands.includes(name) ? name : '';
}

/**
 * This window's open Codex chat tab for thread `session`: {uri, viewType, viewColumn}, or null. Codex's
 * editor is a custom editor at `openai-codex://route/local/<thread id>` (Codex extension 26.51120).
 */
function codexTab(vscode, session) {
  try {
    for (const group of vscode.window.tabGroups?.all ?? []) {
      for (const tab of group.tabs) {
        const uri = tab.input?.uri, viewType = tab.input?.viewType;
        if (uri && typeof viewType === 'string' && uri.scheme === 'openai-codex' && uri.path === '/local/' + session) return { uri, viewType, viewColumn: group.viewColumn };
      }
    }
  } catch { /* a window with no tab list has no such tab */ }
  return null;
}

/** Whether an extension of this window gives Codex's chat editor (the Codex extension does). */
function hasCodexEditor(vscode) {
  try {
    for (const extension of vscode.extensions?.all ?? []) {
      const editors = extension?.packageJSON?.contributes?.customEditors;
      if (Array.isArray(editors) && editors.some(e => e && e.viewType === CODEX_EDITOR)) return true;
    }
  } catch { /* an extension list that cannot be read gives no editor */ }
  return false;
}

/**
 * The `source` the first line of Codex's record of thread `session` names ("vscode" for a thread an app server
 * runs, "cli", "exec"), or undefined. Only the record's first CODEX_HEAD bytes are read, and only up to its
 * instructions: the instructions' own text is never taken for the field.
 */
async function codexSource(deps, session) {
  let handle;
  try {
    const found = await deps.record?.('codex', session);
    const file = found && typeof found === 'object' ? found.file : undefined;
    if (typeof file !== 'string' || !C.isAbsolute(file) || !local(file)) return undefined;
    handle = await fs.promises.open(file, 'r');
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(CODEX_HEAD), 0, CODEX_HEAD, 0);
    let head = buffer.toString('utf8', 0, bytesRead).split('\n', 1)[0];
    if (!head.includes('"type":"session_meta"')) return undefined;
    const cut = head.indexOf('"base_instructions"');
    if (cut >= 0) head = head.slice(0, cut);
    const match = /"source":"([a-z_]{1,20})"/.exec(head);
    return match ? match[1] : undefined;
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * The process list's answer for `pid`, copied: {chain, start, unit}, or null when it could not be read.
 * Each field is read once. The chain becomes a new plain array, read by index, of at most MAX_CHAIN
 * positive whole numbers: no method of the answer's own array is called, so its own `includes` (or a
 * Proxy round it) cannot say yes to a pid it does not hold.
 */
async function processTree(deps, pid) {
  try {
    const tree = await deps.ancestors(pid);
    if (!tree || typeof tree !== 'object') return null;
    const known = tree.known, raw = tree.chain, start = tree.start, unit = tree.unit;
    if (known !== true || !Array.isArray(raw)) return null;
    const length = raw.length, chain = [];
    for (let i = 0; i < Math.min(Number.isInteger(length) ? length : 0, MAX_CHAIN); i++) {
      const p = raw[i];
      if (Number.isInteger(p) && p > 0) chain.push(p);
    }
    return { chain, start, unit };
  } catch {
    return null;                                     // the list, or a getter on its answer, failed
  }
}

/**
 * Whether the file's process is the one the system has under that pid. FILETIME values read twice differ
 * by less than 1 ms. On Linux Claude Code writes field 22 of /proc/<pid>/stat as it reads it, and compares
 * it as written, so tick counts that differ prove another process now has the pid.
 */
function sameProcess(unit, mine, theirs) {
  if (typeof mine !== 'string' || !DIGITS.test(mine) || typeof theirs !== 'string' || !DIGITS.test(theirs)) return undefined;
  if (unit === 'filetime') {
    const gap = BigInt(mine) - BigInt(theirs);
    return gap < SAME_START && -gap < SAME_START;
  }
  if (unit === 'ticks') return mine === theirs;
  return undefined;
}

/**
 * The first of this window's terminals, in the list's order, whose process is one `holds` names.
 * A terminal's process id comes as a thenable. They are asked for together, and waited for at most
 * TERMINAL_WAIT: one that fails, or has not answered by then, counts as a terminal with no id.
 */
async function terminalOf(vscode, holds) {
  const terminals = Array.isArray(vscode.window.terminals) ? vscode.window.terminals : [];
  if (!terminals.length) return null;
  const ids = new Array(terminals.length).fill(undefined);
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(resolve, TERMINAL_WAIT); });
  // Promise.resolve takes a thenable as it is; a getter or a `then` that throws becomes a failure here.
  const asked = terminals.map((t, i) => Promise.resolve().then(() => t.processId).then(id => { ids[i] = id; }, () => {}));
  try { await Promise.race([Promise.all(asked), late]); }
  finally { clearTimeout(timer); }
  const at = ids.findIndex(holds);
  return at < 0 ? null : terminals[at];
}

/** Absolute folder paths open in this window, safely copied from `deps.folders()`. */
function windowFolders(deps) {
  try {
    const list = deps.folders?.();
    return Array.isArray(list) ? list.filter(f => typeof f === 'string' && f.length <= C.MAX_PATH && C.isAbsolute(f)) : [];
  } catch {
    return [];
  }
}

/** A terminal's starting folder from `creationOptions.cwd` (string or file Uri), or '' when absent or unusable. */
function terminalCwd(terminal) {
  try {
    const opts = terminal && terminal.creationOptions;
    if (!opts || typeof opts !== 'object') return '';
    const raw = opts.cwd;
    if (typeof raw === 'string') return C.isAbsolute(raw) && raw.length <= C.MAX_PATH && !C.isNetworkPath(raw) ? raw : '';
    if (raw && typeof raw === 'object') {
      const scheme = raw.scheme, fsPath = raw.fsPath;
      if ((scheme === undefined || scheme === 'file') && typeof fsPath === 'string' &&
          C.isAbsolute(fsPath) && fsPath.length <= C.MAX_PATH && !C.isNetworkPath(fsPath)) return fsPath;
    }
  } catch { /* a terminal whose options throw has no usable cwd */ }
  return '';
}

/**
 * Whether a terminal's starting folder (`termCwd`) matches a session's `cwd`: same normalised path,
 * or `sessionCwd` inside `termCwd`. A filesystem root (`/`, `C:\`) only matches itself.
 */
function cwdMatches(termCwd, sessionCwd) {
  if (!termCwd || !sessionCwd) return false;
  const fits = (a, b) => (C.isFsRoot(a) ? C.relativeIn(a, b) === '.' : C.isInside(a, b));
  if (fits(termCwd, sessionCwd)) return true;
  if (C.flavour(termCwd) !== C.flavour(sessionCwd)) return false;
  try {
    const a = C.normPath(termCwd), b = C.normPath(sessionCwd);
    return a === b || fits(a, b);
  } catch {
    return false;
  }
}

/**
 * Safe secondary terminal matcher for sessions without a process-tree match (e.g. Gemini CLI, or providers on
 * Windows where open-file PID lookup is unavailable). Returns the terminal ONLY when exactly ONE terminal in
 * this window has both a provider-identifying name and a `creationOptions.cwd` matching `cwd`.
 */
function terminalByProvider(vscode, agent, cwd) {
  const pattern = Object.prototype.hasOwnProperty.call(PROVIDER_TERMINAL_NAME, agent) ? PROVIDER_TERMINAL_NAME[agent] : null;
  if (!pattern || !cwd || !C.isAbsolute(cwd) || cwd.length > C.MAX_PATH || C.isNetworkPath(cwd)) return null;
  const terminals = Array.isArray(vscode.window.terminals) ? vscode.window.terminals : [];
  let match = null;
  for (const terminal of terminals) {
    if (!terminal || typeof terminal !== 'object') continue;
    const name = readOnce(terminal, 'name');
    if (typeof name !== 'string' || !name || name.length > 200 || !pattern.test(name)) continue;
    const termCwd = terminalCwd(terminal);
    if (!termCwd || !cwdMatches(termCwd, cwd)) continue;
    if (match) return null;            // 2+ matching terminals: ambiguous — never guess
    match = terminal;
  }
  return match;
}

module.exports = { checkAct, open, focus, ACTIONS, CLASSES, PANEL_COMMAND };
