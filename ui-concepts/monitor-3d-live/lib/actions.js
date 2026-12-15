// @ts-check
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const C = require('./contract.js');

const CLASSES = ['agent', 'subagent', 'tool', 'resource', 'mcp', 'stack'], ACTIONS = ['open', 'focus'];
const PANEL_COMMAND = 'claude-vscode.editor.open', TERMINAL_WAIT = 1500, DIGITS = /^\d+$/, SAME_START = 10000n;
const MAX_CHAIN = 64, TITLE_MAX = 120, CODEX_EDITOR = 'chatgpt.conversationEditor', CODEX_HEAD = 8192;
const FALLBACK_OUTCOMES = new Set(['no-process', 'unknown', 'unshown']);
const PROVIDER_TERMINAL_NAME = Object.freeze({ claude: /\bclaude\b/i, codex: /\bcodex\b/i, grok: /\bgrok\b/i, antigravity: /\b(?:antigravity|agy)\b/i, gemini: /\bgemini\b/i });
const LABELS = Object.freeze({ claude: 'Claude Code', codex: 'Codex', grok: 'Grok Build', antigravity: 'Antigravity', gemini: 'Gemini CLI' });
const local = C.isLocalPath;

function readOnce(obj, key) { try { return obj && typeof obj === 'object' ? obj[key] : undefined; } catch { return undefined; } }

function checkAct(msg) {
  if (!msg || typeof msg !== 'object' || !ACTIONS.includes(msg.action)) return null;
  const t = msg.target;
  if (!t || typeof t.id !== 'string' || !t.id || t.id.length > 1200 || !CLASSES.includes(t.class)) return null;
  return { action: msg.action, target: { class: t.class, id: t.id }, member: typeof msg.member === 'string' && msg.member.length <= C.LIMITS.path ? msg.member : undefined };
}

function localReal(file) {
  let target = path.normalize(file);
  for (let hop = 0; hop < C.MAX_CLIMB; hop++) {
    const drive = path.parse(target).root, parts = target.slice(drive.length).split(path.sep).filter(Boolean);
    let at = drive, redirected = false;
    for (const [i, part] of parts.entries()) {
      at = path.join(at, part);
      if (!fs.lstatSync(at).isSymbolicLink()) continue;
      const dest = path.resolve(path.dirname(at), fs.readlinkSync(at).replace(/^\\\\\?\\(?=[a-z]:\\)/i, ''));
      if (!local(dest)) return false;
      target = path.join(dest, ...parts.slice(i + 1));
      redirected = true;
      break;
    }
    if (!redirected) return fs.realpathSync.native(target);
  }
  return false;
}

function localCheck(file, kind, roots) {
  if (!local(file) || (roots && !roots.some(local))) return false;
  try {
    const resolved = localReal(file);
    if (!resolved || !local(resolved)) return false;
    if (roots) {
      const ok = roots.filter(local).some(base => { const r = localReal(base); return r && local(r) && C.isInside(r, resolved); });
      if (!ok) return false;
    }
    const entry = fs.lstatSync(resolved);
    return (kind === 'dir' ? entry.isDirectory() : entry.isFile()) ? resolved : null;
  } catch { return null; }
}

async function open(vscode, deps, request) {
  if (request.target.class !== 'resource') return 'nothing';
  let found;
  try { found = await deps.resolve({ id: request.target.id, member: request.member }); } catch { found = null; }
  if (!found || typeof found !== 'object') {
    if (!deps.claim) void vscode.window.showWarningMessage('3D Monitor: the hub did not answer.');
    return 'no-answer';
  }
  const inside = (base, file) => {
    if (C.isInside(base, file)) return true;
    if (!local(base) || !local(file)) return false;
    try { const a = localReal(base), b = localReal(file); return !!a && !!b && C.isInside(a, b); } catch { return false; }
  };
  const here = file => deps.folders().some(folder => inside(folder, file));
  const roots = file => [found.root, ...deps.folders()].filter(r => typeof r === 'string' && inside(r, file));
  const outside = found.outside === true;
  const verify = (file, kind, rootFor = file) => localCheck(file, kind, outside ? null : roots(rootFor));
  const forward = async member => {
    const res = await deps.elsewhere?.('open', { id: request.target.id, member });
    if (res === 'failed') throw new Error('the other editor window could not complete the action');
    return res;
  };

  if (found.kind === 'file') {
    const members = Array.isArray(found.members) ? found.members.filter(m => m && typeof m.path === 'string' && C.isAbsolute(m.path) && typeof m.name === 'string') : [];
    if (!members.length) { if (!deps.claim) void vscode.window.showInformationMessage('3D Monitor: no file is remembered for this group.'); return 'empty'; }
    let pick = members[0];
    if (deps.claim && (members.length !== 1 || request.member !== pick.name || !here(pick.path))) return 'nothing';
    if (members.length > 1) {
      const chosen = await vscode.window.showQuickPick(members.map(m => ({ label: m.name, description: typeof found.folder === 'string' ? found.folder : '', member: m })), { placeHolder: 'Open which file?' });
      if (!chosen) return 'cancelled';
      pick = chosen.member;
    }
    const verified = verify(pick.path, 'file');
    if (!verified) {
      if (!deps.claim) void vscode.window.showInformationMessage(verified !== false ? `3D Monitor: ${pick.name} is not on disk (any more).`
        : outside ? '3D Monitor: the selected path is not on this machine.' : '3D Monitor: the selected path is outside its local workspace.');
      return verified === false ? 'outside' : 'missing';
    }
    if (!here(pick.path) && await forward(pick.name) === 'opened') return 'opened';
    if (deps.claim && !await deps.claim()) return 'nothing';
    await deps.focusWindow?.();
    const current = verify(verified, 'file', pick.path);
    if (current !== verified) return 'outside';
    await vscode.window.showTextDocument(vscode.Uri.file(current), { preview: true, viewColumn: deps.viewColumn ?? vscode.ViewColumn.Beside });
    return 'opened';
  }

  if (found.kind === 'dir' && typeof found.path === 'string' && C.isAbsolute(found.path)) {
    const verified = verify(found.path, 'dir');
    if (!verified) return verified === false ? 'outside' : 'missing';
    const isLocal = here(found.path);
    if (deps.claim && (!isLocal || !await deps.claim())) return 'nothing';
    if (!isLocal && await forward() === 'revealed') return 'revealed';
    if (isLocal) await deps.focusWindow?.();
    if (verify(verified, 'dir', found.path) !== verified) return 'outside';
    await vscode.commands.executeCommand(isLocal ? 'revealInExplorer' : 'revealFileInOS', vscode.Uri.file(verified));
    return 'revealed';
  }

  if (deps.claim) return 'nothing';
  if (found.kind === 'url') {
    const urls = Array.isArray(found.urls) ? found.urls.filter(u => C.cleanUrl(u) === u) : [];
    if (!urls.length) return 'empty';
    const url = urls.length > 1 ? await vscode.window.showQuickPick(urls, { placeHolder: 'Open which address in the browser?' }) : urls[0];
    if (!url || await vscode.window.showWarningMessage('Open this address in the browser?', { modal: true, detail: url }, 'Open') !== 'Open') return 'cancelled';
    await vscode.env.openExternal(vscode.Uri.parse(url, true));
    return 'opened';
  }

  if (found.kind === 'outside') { void vscode.window.showInformationMessage("3D Monitor: that file is outside the session's folder, so only its name is kept."); return 'outside'; }
  void vscode.window.showInformationMessage('3D Monitor: there is nothing to open for this node.');
  return 'nothing';
}

async function runShowCommand(vscode, deps, { agent, session, cwd, title, pid }) {
  const command = await showCommand(vscode, deps);
  if (!command) return null;
  if (deps.claim && !await deps.claim()) return 'nothing';
  await deps.focusWindow?.();
  const payload = { agent, session, ...(cwd && { cwd }), ...(title && { title }), ...(pid && { pid }) };
  let shown;
  try { shown = await vscode.commands.executeCommand(command, payload); } catch { shown = false; }
  return shown === true ? 'panel' : 'workspace';
}

async function focus(vscode, deps, request) {
  const info = text => { if (!deps.claim) void vscode.window.showInformationMessage('3D Monitor: ' + text); };
  const forward = async () => {
    const res = await deps.elsewhere?.('focus', { id: request.target.id });
    if (res === 'failed') throw new Error('the other editor window could not show the session');
    return res === 'terminal' || res === 'panel' || res === 'workspace' ? res : null;
  };
  if (request.target.class !== 'agent') return 'nothing';

  let found;
  try { found = await deps.resolve({ id: request.target.id }); } catch { found = null; }
  if (!found || typeof found !== 'object') { if (!deps.claim) void vscode.window.showWarningMessage('3D Monitor: the hub did not answer.'); return 'no-answer'; }
  let kind, agent, session;
  try { kind = found.kind; agent = found.agent; session = found.session; } catch { kind = undefined; }
  if (kind !== 'session' || !C.AGENTS.includes(agent) || !C.isSessionId(session)) { info('this session is no longer live.'); return 'gone'; }

  const rawCwd = readOnce(found, 'cwd'), cwd = typeof rawCwd === 'string' && rawCwd.length <= C.MAX_PATH && C.isAbsolute(rawCwd) ? rawCwd : undefined;
  const rawTitle = readOnce(found, 'title'), title = (typeof rawTitle === 'string' ? C.cleanText(rawTitle, TITLE_MAX) : '') || undefined;
  const rawPid = readOnce(found, 'pid'), hubPid = Number.isInteger(rawPid) && rawPid > 0 ? rawPid : undefined;
  const ownsWorkspace = readOnce(found, 'ownsWorkspace');

  const showFallbackTerminal = async () => {
    const fallback = terminalByProvider(vscode, agent, cwd);
    if (!fallback) return null;
    if (deps.claim && !await deps.claim()) return 'nothing';
    await deps.focusWindow?.();
    fallback.show();
    return 'terminal';
  };

  if (typeof ownsWorkspace === 'boolean') {
    /** @type {{ pid?: number, title?: string }} */
    const detail = {};
    let localResult = '';
    if (ownsWorkspace) {
      if (!deps.workspaceOnly) {
        localResult = await revealSession(vscode, deps, agent, session, () => {}, async () => null, detail);
        if (localResult === 'terminal' || localResult === 'panel') return localResult;
        if (FALLBACK_OUTCOMES.has(localResult)) {
          const term = await showFallbackTerminal();
          if (term) return term;
          if (agent === 'codex' && hasCodexEditor(vscode) && await codexSource(deps, session) === 'vscode') {
            if (deps.claim && !await deps.claim()) return 'nothing';
            await deps.focusWindow?.();
            try { await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.parse('openai-codex://route/local/' + session, true), CODEX_EDITOR, { preview: false }); return 'panel'; }
            catch { return 'workspace'; }
          }
        }
        if (deps.claim && localResult !== 'elsewhere') {
          const res = await runShowCommand(vscode, deps, { agent, session, cwd, title: title || detail.title, pid: localResult === 'stale' ? undefined : (detail.pid ?? hubPid) });
          if (res) return res;
        }
      }
      if (deps.claim && !deps.workspaceOnly) return 'nothing';
    }
    if (!deps.claim) { const shown = await forward(); if (shown) return shown; }
    if (!ownsWorkspace && !deps.claim) {
      const localRes = await revealSession(vscode, deps, agent, session, () => {}, async () => null);
      if (localRes === 'terminal' || localRes === 'panel') return localRes;
    }
    if (ownsWorkspace && !deps.claim && !deps.workspaceOnly && localResult !== 'elsewhere') {
      const res = await runShowCommand(vscode, deps, { agent, session, cwd, title: title || detail.title, pid: localResult === 'stale' ? undefined : (detail.pid ?? hubPid) });
      if (res) return res;
    }
    if (ownsWorkspace && (!deps.claim || await deps.claim())) {
      await deps.focusWindow?.();
      void vscode.window.showInformationMessage(`3D Monitor: this ${LABELS[agent]} session has no terminal or chat to show. It runs in the background, or it has ended, so only its folder's window was brought forward.`);
      return 'workspace';
    }
    if (!deps.claim) {
      if (await deps.elsewhere?.('workspace', { id: request.target.id }) === 'workspace') return 'workspace';
      info('no connected window could show this workspace.');
    }
    return 'elsewhere';
  }

  const ownsHere = !!cwd && typeof deps.folders === 'function' && windowFolders(deps).some(f => C.isInside(f, cwd));
  if (!ownsHere) return revealSession(vscode, deps, agent, session, info, forward);
  let note = '';
  const result = await revealSession(vscode, deps, agent, session, text => { note = text; }, forward);
  if (FALLBACK_OUTCOMES.has(result)) { const term = await showFallbackTerminal(); if (term) return term; }
  if (note) info(note);
  return result;
}

async function revealSession(vscode, deps, agent, session, info, forward, detail = undefined) {
  const tab = agent === 'codex' ? codexTab(vscode, session) : null;
  if (tab) {
    if (deps.claim && !await deps.claim()) return 'nothing';
    await deps.focusWindow?.();
    await vscode.commands.executeCommand('vscode.openWith', tab.uri, tab.viewType, { viewColumn: tab.viewColumn, preview: false });
    return 'panel';
  }
  let file = null;
  try {
    const e = await deps.session(agent + ':' + session);
    if (e && typeof e === 'object') {
      const rawTitle = readOnce(e, 'title');
      file = { pid: e.pid, entry: e.entry, procStart: e.procStart, title: (typeof rawTitle === 'string' ? C.cleanText(rawTitle, TITLE_MAX) : '') || undefined };
    }
  } catch {}
  if (detail && file) { if (Number.isInteger(file.pid) && file.pid > 0) detail.pid = file.pid; if (file.title) detail.title = file.title; }
  if (!file || !Number.isInteger(file.pid) || file.pid <= 0) { info('no running process is known for this session, so its terminal or chat panel cannot be found.'); return 'no-process'; }

  const tree = await processTree(deps, file.pid);
  if (!tree) { info("the process list could not be read, so this session's terminal or chat panel cannot be found."); return 'unknown'; }
  const holds = pid => Number.isInteger(pid) && pid > 0 && tree.chain.includes(pid);
  const same = sameProcess(tree.unit, file.procStart, tree.start);
  if (same === false) { info('this session has ended. Another program now runs under its process id.'); return 'stale'; }

  const terminal = await terminalOf(vscode, holds);
  if (terminal) {
    if (deps.claim && !await deps.claim()) return 'nothing';
    await deps.focusWindow?.();
    terminal.show();
    return 'terminal';
  }
  if (agent === 'claude' && file.entry === 'claude-vscode') {
    if (!holds(deps.hostPid)) { const shown = await forward(); if (shown) return shown; info("this session's chat panel is in another window."); return 'elsewhere'; }
    if (same !== true) { info("this session's own process could not be confirmed, so its chat panel was not opened."); return 'unconfirmed'; }
    const cmds = await vscode.commands.getCommands(true);
    if (!Array.isArray(cmds) || !cmds.includes(PANEL_COMMAND)) { info("this session runs in Claude Code's chat panel, but Claude Code's command to show it is not available in this window."); return 'no-panel-command'; }
    if (deps.claim && !await deps.claim()) return 'nothing';
    await deps.focusWindow?.();
    await vscode.commands.executeCommand(PANEL_COMMAND, session);
    return 'panel';
  }
  if (file.entry === 'sdk-cli') { info('this session runs in the background. It has no terminal or chat panel to show.'); return 'headless'; }
  const shown = await forward();
  if (shown) return shown;
  if (holds(deps.hostPid)) { info('this session runs in this window, but not in a terminal or chat panel that can be shown from here.'); return 'unshown'; }
  info("this session's terminal is not in this window. It runs in another window, or outside the editor.");
  return 'elsewhere';
}

async function showCommand(vscode, deps) {
  let name = '';
  try { name = deps.showCommand?.(); } catch {}
  if (typeof name !== 'string' || !/^[A-Za-z0-9._-]{1,100}$/.test(name)) return '';
  const cmds = await vscode.commands.getCommands(true);
  return Array.isArray(cmds) && cmds.includes(name) ? name : '';
}

function codexTab(vscode, session) {
  try {
    for (const g of vscode.window.tabGroups?.all ?? []) {
      for (const tab of g.tabs) {
        const uri = tab.input?.uri, viewType = tab.input?.viewType;
        if (uri && typeof viewType === 'string' && uri.scheme === 'openai-codex' && uri.path === '/local/' + session) return { uri, viewType, viewColumn: g.viewColumn };
      }
    }
  } catch {}
  return null;
}

function hasCodexEditor(vscode) {
  try { return (vscode.extensions?.all ?? []).some(ext => Array.isArray(ext?.packageJSON?.contributes?.customEditors) && ext.packageJSON.contributes.customEditors.some(e => e?.viewType === CODEX_EDITOR)); }
  catch { return false; }
}

async function codexSource(deps, session) {
  try {
    const file = (await deps.record?.('codex', session))?.file;
    if (typeof file !== 'string' || !local(file)) return undefined;
    let head = (await C.readRange(file, 0, CODEX_HEAD)).toString('utf8').split('\n', 1)[0];
    if (!head.includes('"type":"session_meta"')) return undefined;
    const cut = head.indexOf('"base_instructions"');
    if (cut >= 0) head = head.slice(0, cut);
    return /"source":"([a-z_]{1,20})"/.exec(head)?.[1];
  } catch { return undefined; }
}

async function processTree(deps, pid) {
  try {
    const tree = await deps.ancestors(pid);
    if (!tree || typeof tree !== 'object') return null;
    const { known, chain: raw, start, unit } = tree;
    if (known !== true || !Array.isArray(raw)) return null;
    const len = Number.isInteger(raw.length) ? Math.min(raw.length, MAX_CHAIN) : 0, chain = [];
    for (let i = 0; i < len; i++) { const p = raw[i]; if (Number.isInteger(p) && p > 0) chain.push(p); }
    return { chain, start, unit };
  } catch { return null; }
}

function sameProcess(unit, mine, theirs) {
  if (typeof mine !== 'string' || !DIGITS.test(mine) || typeof theirs !== 'string' || !DIGITS.test(theirs)) return undefined;
  if (unit === 'filetime') { const gap = BigInt(mine) - BigInt(theirs); return gap < SAME_START && -gap < SAME_START; }
  return unit === 'ticks' ? mine === theirs : undefined;
}

async function terminalOf(vscode, holds) {
  const terminals = Array.isArray(vscode.window.terminals) ? vscode.window.terminals : [];
  if (!terminals.length) return null;
  const ids = new Array(terminals.length);
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(resolve, TERMINAL_WAIT); });
  try { await Promise.race([Promise.all(terminals.map((t, i) => Promise.resolve().then(() => t.processId).then(id => { ids[i] = id; }, () => {}))), late]); }
  finally { clearTimeout(timer); }
  const at = ids.findIndex(holds);
  return at < 0 ? null : terminals[at];
}

function windowFolders(deps) {
  try { const list = deps.folders?.(); return Array.isArray(list) ? list.filter(f => typeof f === 'string' && f.length <= C.MAX_PATH && C.isAbsolute(f)) : []; }
  catch { return []; }
}

function terminalCwd(terminal) {
  try {
    const raw = terminal?.creationOptions?.cwd;
    const p = typeof raw === 'string' ? raw : (raw && typeof raw === 'object' && (raw.scheme === undefined || raw.scheme === 'file') ? raw.fsPath : '');
    return typeof p === 'string' && C.isAbsolute(p) && p.length <= C.MAX_PATH && !C.isNetworkPath(p) ? p : '';
  } catch { return ''; }
}

function cwdMatches(termCwd, sessionCwd) {
  if (!termCwd || !sessionCwd) return false;
  const fits = (a, b) => (C.isFsRoot(a) ? C.relativeIn(a, b) === '.' : C.isInside(a, b));
  if (fits(termCwd, sessionCwd)) return true;
  if (C.flavour(termCwd) !== C.flavour(sessionCwd)) return false;
  try { const a = C.normPath(termCwd), b = C.normPath(sessionCwd); return a === b || fits(a, b); } catch { return false; }
}

function terminalByProvider(vscode, agent, cwd) {
  const pattern = Object.hasOwn(PROVIDER_TERMINAL_NAME, agent) ? PROVIDER_TERMINAL_NAME[agent] : null;
  if (!pattern || !cwd || !C.isAbsolute(cwd) || cwd.length > C.MAX_PATH || C.isNetworkPath(cwd)) return null;
  let match = null;
  for (const terminal of Array.isArray(vscode.window.terminals) ? vscode.window.terminals : []) {
    if (!terminal || typeof terminal !== 'object') continue;
    const name = readOnce(terminal, 'name');
    if (typeof name !== 'string' || !name || name.length > 200 || !pattern.test(name)) continue;
    const tCwd = terminalCwd(terminal);
    if (!tCwd || !cwdMatches(tCwd, cwd)) continue;
    if (match) return null;
    match = terminal;
  }
  return match;
}

module.exports = { checkAct, open, focus, ACTIONS, CLASSES, PANEL_COMMAND };
